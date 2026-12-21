use futures_util::{Stream, StreamExt};
use serde_json::{json, Value};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

#[derive(Debug, Clone, Default)]
pub struct TokenUsage {
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
}

impl TokenUsage {
    pub fn merge(&mut self, other: &TokenUsage) {
        if other.input_tokens > 0 {
            self.input_tokens = other.input_tokens;
        }
        if other.output_tokens > 0 {
            self.output_tokens = other.output_tokens;
        }
        if other.cache_read_tokens > 0 {
            self.cache_read_tokens = other.cache_read_tokens;
        }
        if other.cache_write_tokens > 0 {
            self.cache_write_tokens = other.cache_write_tokens;
        }
    }

    pub fn has_any(&self) -> bool {
        self.input_tokens > 0 || self.output_tokens > 0
    }
}

/// Extract real token usage from any Anthropic / OpenAI Chat / OpenAI Responses JSON payload.
pub fn extract_usage_from_json(v: &Value) -> TokenUsage {
    let mut out = TokenUsage::default();
    let usage = v
        .get("usage")
        .or_else(|| v.pointer("/message/usage"))
        .or_else(|| v.pointer("/response/usage"));

    if let Some(u) = usage {
        out.input_tokens = u
            .get("input_tokens")
            .or_else(|| u.get("prompt_tokens"))
            .and_then(|x| x.as_i64())
            .unwrap_or(0);
        out.output_tokens = u
            .get("output_tokens")
            .or_else(|| u.get("completion_tokens"))
            .and_then(|x| x.as_i64())
            .unwrap_or(0);
        out.cache_read_tokens = u
            .get("cache_read_input_tokens")
            .or_else(|| u.pointer("/prompt_tokens_details/cached_tokens"))
            .or_else(|| u.pointer("/input_tokens_details/cached_tokens"))
            .and_then(|x| x.as_i64())
            .unwrap_or(0);
        out.cache_write_tokens = u
            .get("cache_creation_input_tokens")
            .and_then(|x| x.as_i64())
            .unwrap_or(0);
    }
    out
}

/// Parse one or more SSE lines and merge any usage metadata found into `acc`.
pub fn parse_sse_lines_for_usage(text: &str, acc: &mut TokenUsage) {
    for line in text.lines() {
        let trimmed = line.trim();
        let Some(data) = trimmed.strip_prefix("data:") else {
            continue;
        };
        let payload = data.trim();
        if payload.is_empty() || payload == "[DONE]" {
            continue;
        }
        if let Ok(v) = serde_json::from_str::<Value>(payload) {
            let u = extract_usage_from_json(&v);
            acc.merge(&u);
        }
    }
}

/// Converts an Anthropic `/v1/messages` request JSON into an OpenAI `/v1/chat/completions` request JSON.
pub fn anthropic_to_openai_request(req: &Value) -> Value {
    let mut messages: Vec<Value> = Vec::new();

    // 1. System prompt (string or array of content blocks)
    if let Some(sys) = req.get("system") {
        let sys_text = if let Some(s) = sys.as_str() {
            s.to_string()
        } else if let Some(arr) = sys.as_array() {
            arr.iter()
                .filter_map(|b| b.get("text").and_then(|t| t.as_str()))
                .collect::<Vec<_>>()
                .join("\n")
        } else {
            String::new()
        };
        if !sys_text.trim().is_empty() {
            messages.push(json!({ "role": "system", "content": sys_text }));
        }
    }

    // 2. Conversation turns (handling text, tool_use, tool_result, image)
    if let Some(arr) = req.get("messages").and_then(|m| m.as_array()) {
        for msg in arr {
            let role = msg.get("role").and_then(|r| r.as_str()).unwrap_or("user");
            match msg.get("content") {
                Some(Value::String(s)) => {
                    messages.push(json!({ "role": role, "content": s }));
                }
                Some(Value::Array(parts)) => {
                    let mut text_buf = Vec::new();
                    let mut tool_calls = Vec::new();
                    let mut tool_results = Vec::new();

                    for p in parts {
                        let ptype = p.get("type").and_then(|t| t.as_str()).unwrap_or("");
                        match ptype {
                            "text" => {
                                if let Some(t) = p.get("text").and_then(|v| v.as_str()) {
                                    text_buf.push(t.to_string());
                                }
                            }
                            "tool_use" => {
                                let id = p
                                    .get("id")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("call_0");
                                let name = p
                                    .get("name")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("tool");
                                let input = p.get("input").cloned().unwrap_or_else(|| json!({}));
                                let args_str = serde_json::to_string(&input).unwrap_or_else(|_| "{}".into());
                                tool_calls.push(json!({
                                    "id": id,
                                    "type": "function",
                                    "function": {
                                        "name": name,
                                        "arguments": args_str
                                    }
                                }));
                            }
                            "tool_result" => {
                                let call_id = p
                                    .get("tool_use_id")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("call_0");
                                let content_str = match p.get("content") {
                                    Some(Value::String(s)) => s.clone(),
                                    Some(Value::Array(sub)) => sub
                                        .iter()
                                        .filter_map(|x| x.get("text").and_then(|t| t.as_str()))
                                        .collect::<Vec<_>>()
                                        .join("\n"),
                                    Some(other) => other.to_string(),
                                    None => String::new(),
                                };
                                tool_results.push(json!({
                                    "role": "tool",
                                    "tool_call_id": call_id,
                                    "content": content_str
                                }));
                            }
                            _ => {}
                        }
                    }

                    if !tool_results.is_empty() {
                        for tr in tool_results {
                            messages.push(tr);
                        }
                        if !text_buf.is_empty() {
                            messages.push(json!({ "role": role, "content": text_buf.join("\n") }));
                        }
                    } else if !tool_calls.is_empty() {
                        let mut obj = json!({
                            "role": "assistant",
                            "tool_calls": tool_calls
                        });
                        if !text_buf.is_empty() {
                            obj["content"] = Value::String(text_buf.join("\n"));
                        } else {
                            obj["content"] = Value::Null;
                        }
                        messages.push(obj);
                    } else {
                        messages.push(json!({ "role": role, "content": text_buf.join("\n") }));
                    }
                }
                _ => {}
            }
        }
    }

    let model = req
        .get("model")
        .and_then(|m| m.as_str())
        .unwrap_or("gpt-4o");
    let stream = req.get("stream").and_then(|v| v.as_bool()).unwrap_or(false);

    let mut out = json!({
        "model": model,
        "messages": messages,
        "stream": stream
    });

    if stream {
        out["stream_options"] = json!({ "include_usage": true });
    }
    if let Some(mt) = req.get("max_tokens").and_then(|v| v.as_u64()) {
        out["max_tokens"] = json!(mt);
    }
    if let Some(t) = req.get("temperature").and_then(|v| v.as_f64()) {
        out["temperature"] = json!(t);
    }
    if let Some(tp) = req.get("top_p").and_then(|v| v.as_f64()) {
        out["top_p"] = json!(tp);
    }
    if let Some(stops) = req.get("stop_sequences") {
        out["stop"] = stops.clone();
    }

    // 3. Tools mapping
    if let Some(tools) = req.get("tools").and_then(|t| t.as_array()) {
        let mapped: Vec<Value> = tools
            .iter()
            .filter_map(|t| {
                let name = t.get("name")?.as_str()?;
                let desc = t.get("description").and_then(|d| d.as_str()).unwrap_or("");
                let params = t
                    .get("input_schema")
                    .cloned()
                    .unwrap_or_else(|| json!({ "type": "object", "properties": {} }));
                Some(json!({
                    "type": "function",
                    "function": {
                        "name": name,
                        "description": desc,
                        "parameters": params
                    }
                }))
            })
            .collect();
        if !mapped.is_empty() {
            out["tools"] = Value::Array(mapped);
        }
    }

    out
}

/// Converts a non-streaming OpenAI `/v1/chat/completions` JSON response into an Anthropic `/v1/messages` response.
pub fn openai_to_anthropic_response(resp: &Value, fallback_model: &str) -> Value {
    let id = resp
        .get("id")
        .and_then(|v| v.as_str())
        .map(|s| format!("msg_{}", s.trim_start_matches("chatcmpl-")))
        .unwrap_or_else(|| format!("msg_{}", Uuid::new_v4().simple()));
    let model = resp
        .get("model")
        .and_then(|v| v.as_str())
        .unwrap_or(fallback_model);

    let choice = resp.pointer("/choices/0");
    let msg = choice.and_then(|c| c.get("message"));
    let finish_reason = choice
        .and_then(|c| c.get("finish_reason"))
        .and_then(|v| v.as_str())
        .unwrap_or("stop");

    let mut content: Vec<Value> = Vec::new();
    if let Some(reasoning) = msg
        .and_then(|m| m.get("reasoning_content"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    {
        content.push(json!({ "type": "thinking", "thinking": reasoning }));
    }
    if let Some(text) = msg
        .and_then(|m| m.get("content"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    {
        content.push(json!({ "type": "text", "text": text }));
    }
    if let Some(tcs) = msg.and_then(|m| m.get("tool_calls")).and_then(|v| v.as_array()) {
        for tc in tcs {
            let tid = tc.get("id").and_then(|v| v.as_str()).unwrap_or("toolu_0");
            let name = tc
                .pointer("/function/name")
                .and_then(|v| v.as_str())
                .unwrap_or("tool");
            let args_raw = tc
                .pointer("/function/arguments")
                .and_then(|v| v.as_str())
                .unwrap_or("{}");
            let input: Value = serde_json::from_str(args_raw).unwrap_or_else(|_| json!({}));
            content.push(json!({
                "type": "tool_use",
                "id": tid,
                "name": name,
                "input": input
            }));
        }
    }
    if content.is_empty() {
        content.push(json!({ "type": "text", "text": "" }));
    }

    let stop_reason = match finish_reason {
        "tool_calls" => "tool_use",
        "length" => "max_tokens",
        _ => "end_turn",
    };

    let usage = extract_usage_from_json(resp);
    json!({
        "id": id,
        "type": "message",
        "role": "assistant",
        "model": model,
        "content": content,
        "stop_reason": stop_reason,
        "stop_sequence": null,
        "usage": {
            "input_tokens": usage.input_tokens,
            "output_tokens": usage.output_tokens,
            "cache_read_input_tokens": usage.cache_read_tokens
        }
    })
}

/// Converts an OpenAI `/v1/chat/completions` request JSON into an Anthropic `/v1/messages` request JSON.
pub fn openai_to_anthropic_request(req: &Value) -> Value {
    let mut system_parts = Vec::new();
    let mut messages = Vec::new();

    if let Some(arr) = req.get("messages").and_then(|m| m.as_array()) {
        for msg in arr {
            let role = msg.get("role").and_then(|v| v.as_str()).unwrap_or("user");
            let content_text = match msg.get("content") {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Array(parts)) => parts
                    .iter()
                    .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
                    .collect::<Vec<_>>()
                    .join("\n"),
                _ => String::new(),
            };
            if role == "system" || role == "developer" {
                if !content_text.is_empty() {
                    system_parts.push(content_text);
                }
            } else if role == "tool" {
                let call_id = msg
                    .get("tool_call_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("call_0");
                messages.push(json!({
                    "role": "user",
                    "content": [{
                        "type": "tool_result",
                        "tool_use_id": call_id,
                        "content": content_text
                    }]
                }));
            } else {
                let anth_role = if role == "assistant" { "assistant" } else { "user" };
                messages.push(json!({ "role": anth_role, "content": content_text }));
            }
        }
    }

    let model = req
        .get("model")
        .and_then(|v| v.as_str())
        .unwrap_or("claude-sonnet-5-5");
    let max_tokens = req
        .get("max_tokens")
        .or_else(|| req.get("max_completion_tokens"))
        .and_then(|v| v.as_u64())
        .unwrap_or(4096);
    let stream = req.get("stream").and_then(|v| v.as_bool()).unwrap_or(false);

    let mut out = json!({
        "model": model,
        "max_tokens": max_tokens,
        "messages": messages,
        "stream": stream
    });
    if !system_parts.is_empty() {
        out["system"] = Value::String(system_parts.join("\n\n"));
    }
    if let Some(t) = req.get("temperature").and_then(|v| v.as_f64()) {
        out["temperature"] = json!(t);
    }
    if let Some(tools) = req.get("tools").and_then(|t| t.as_array()) {
        let mapped: Vec<Value> = tools
            .iter()
            .filter_map(|t| {
                let f = t.get("function")?;
                let name = f.get("name")?.as_str()?;
                let desc = f.get("description").and_then(|d| d.as_str()).unwrap_or("");
                let schema = f
                    .get("parameters")
                    .cloned()
                    .unwrap_or_else(|| json!({ "type": "object", "properties": {} }));
                Some(json!({
                    "name": name,
                    "description": desc,
                    "input_schema": schema
                }))
            })
            .collect();
        if !mapped.is_empty() {
            out["tools"] = Value::Array(mapped);
        }
    }
    out
}

/// Converts a non-streaming Anthropic `/v1/messages` JSON response into an OpenAI `/v1/chat/completions` JSON response.
pub fn anthropic_to_openai_response(resp: &Value, fallback_model: &str) -> Value {
    let id = resp
        .get("id")
        .and_then(|v| v.as_str())
        .map(|s| format!("chatcmpl-{}", s.trim_start_matches("msg_")))
        .unwrap_or_else(|| format!("chatcmpl-{}", Uuid::new_v4().simple()));
    let model = resp
        .get("model")
        .and_then(|v| v.as_str())
        .unwrap_or(fallback_model);

    let mut texts = Vec::new();
    let mut tool_calls = Vec::new();

    if let Some(blocks) = resp.get("content").and_then(|c| c.as_array()) {
        for b in blocks {
            match b.get("type").and_then(|v| v.as_str()).unwrap_or("") {
                "text" => {
                    if let Some(t) = b.get("text").and_then(|v| v.as_str()) {
                        texts.push(t.to_string());
                    }
                }
                "tool_use" => {
                    let tid = b.get("id").and_then(|v| v.as_str()).unwrap_or("call_0");
                    let name = b.get("name").and_then(|v| v.as_str()).unwrap_or("tool");
                    let input = b.get("input").cloned().unwrap_or_else(|| json!({}));
                    tool_calls.push(json!({
                        "id": tid,
                        "type": "function",
                        "function": {
                            "name": name,
                            "arguments": serde_json::to_string(&input).unwrap_or_else(|_| "{}".into())
                        }
                    }));
                }
                _ => {}
            }
        }
    }

    let finish_reason = match resp.get("stop_reason").and_then(|v| v.as_str()).unwrap_or("end_turn") {
        "tool_use" => "tool_calls",
        "max_tokens" => "length",
        _ => "stop",
    };

    let mut message = json!({
        "role": "assistant",
        "content": if texts.is_empty() && !tool_calls.is_empty() { Value::Null } else { Value::String(texts.join("")) }
    });
    if !tool_calls.is_empty() {
        message["tool_calls"] = Value::Array(tool_calls);
    }

    let usage = extract_usage_from_json(resp);
    json!({
        "id": id,
        "object": "chat.completion",
        "created": chrono::Utc::now().timestamp(),
        "model": model,
        "choices": [{
            "index": 0,
            "message": message,
            "finish_reason": finish_reason
        }],
        "usage": {
            "prompt_tokens": usage.input_tokens,
            "completion_tokens": usage.output_tokens,
            "total_tokens": usage.input_tokens + usage.output_tokens
        }
    })
}

struct OpenAiToAnthropicSseState {
    msg_id: String,
    model: String,
    started: bool,
    text_block_open: bool,
    next_block_index: usize,
    tool_index_map: std::collections::HashMap<usize, usize>,
    line_buf: String,
    stop_reason: String,
    finished: bool,
}

/// Translates an OpenAI Chat Completions SSE byte stream into an Anthropic Messages SSE byte stream
/// while capturing real token usage and firing `on_done` when the stream completes.
pub fn openai_sse_to_anthropic_sse_stream<S, F>(
    upstream: S,
    model: String,
    usage_acc: Arc<Mutex<TokenUsage>>,
    on_done: F,
) -> Pin<Box<dyn Stream<Item = Result<bytes::Bytes, std::io::Error>> + Send>>
where
    S: Stream<Item = Result<bytes::Bytes, reqwest::Error>> + Send + 'static,
    F: FnOnce(TokenUsage) + Send + 'static,
{
    let state = Arc::new(Mutex::new(OpenAiToAnthropicSseState {
        msg_id: format!("msg_{}", Uuid::new_v4().simple()),
        model,
        started: false,
        text_block_open: false,
        next_block_index: 0,
        tool_index_map: std::collections::HashMap::new(),
        line_buf: String::new(),
        stop_reason: "end_turn".into(),
        finished: false,
    }));
    let on_done_cell = Arc::new(Mutex::new(Some(on_done)));

    let mapped = upstream.map(move |item| {
        match item {
            Ok(chunk) => {
                let text = String::from_utf8_lossy(&chunk);
                let mut st = state.lock().unwrap();
                st.line_buf.push_str(&text);
                let mut out = String::new();

                while let Some(pos) = st.line_buf.find('\n') {
                    let line = st.line_buf[..pos].trim().to_string();
                    st.line_buf.drain(..=pos);
                    let Some(data) = line.strip_prefix("data:") else {
                        continue;
                    };
                    let payload = data.trim();
                    if payload.is_empty() {
                        continue;
                    }
                    if payload == "[DONE]" {
                        emit_anthropic_finish(&mut st, &usage_acc, &mut out);
                        if let Some(cb) = on_done_cell.lock().unwrap().take() {
                            let u = usage_acc.lock().unwrap().clone();
                            cb(u);
                        }
                        continue;
                    }
                    let Ok(v) = serde_json::from_str::<Value>(payload) else {
                        continue;
                    };

                    // Capture usage if included
                    let u = extract_usage_from_json(&v);
                    if u.has_any() {
                        usage_acc.lock().unwrap().merge(&u);
                    }

                    if !st.started {
                        st.started = true;
                        let start_ev = json!({
                            "type": "message_start",
                            "message": {
                                "id": st.msg_id,
                                "type": "message",
                                "role": "assistant",
                                "model": st.model,
                                "content": [],
                                "stop_reason": null,
                                "stop_sequence": null,
                                "usage": { "input_tokens": 0, "output_tokens": 0 }
                            }
                        });
                        out.push_str(&format!("event: message_start\ndata: {start_ev}\n\n"));
                    }

                    if let Some(choice) = v.pointer("/choices/0") {
                        if let Some(fr) = choice.get("finish_reason").and_then(|x| x.as_str()) {
                            st.stop_reason = match fr {
                                "tool_calls" => "tool_use".into(),
                                "length" => "max_tokens".into(),
                                _ => "end_turn".into(),
                            };
                        }
                        if let Some(delta) = choice.get("delta") {
                            if let Some(txt) = delta.get("content").and_then(|x| x.as_str()) {
                                if !txt.is_empty() {
                                    if !st.text_block_open {
                                        let idx = st.next_block_index;
                                        st.next_block_index += 1;
                                        st.text_block_open = true;
                                        let ev = json!({
                                            "type": "content_block_start",
                                            "index": idx,
                                            "content_block": { "type": "text", "text": "" }
                                        });
                                        out.push_str(&format!("event: content_block_start\ndata: {ev}\n\n"));
                                    }
                                    let ev = json!({
                                        "type": "content_block_delta",
                                        "index": 0,
                                        "delta": { "type": "text_delta", "text": txt }
                                    });
                                    out.push_str(&format!("event: content_block_delta\ndata: {ev}\n\n"));
                                }
                            }
                            if let Some(tcs) = delta.get("tool_calls").and_then(|x| x.as_array()) {
                                for tc in tcs {
                                    let oa_idx = tc.get("index").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
                                    let anth_idx = if let Some(&existing) = st.tool_index_map.get(&oa_idx) {
                                        existing
                                    } else {
                                        if st.text_block_open {
                                            st.text_block_open = false;
                                            out.push_str("event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n");
                                        }
                                        let idx = st.next_block_index;
                                        st.next_block_index += 1;
                                        st.tool_index_map.insert(oa_idx, idx);
                                        let tid = tc.get("id").and_then(|x| x.as_str()).unwrap_or("toolu_0");
                                        let name = tc.pointer("/function/name").and_then(|x| x.as_str()).unwrap_or("tool");
                                        let ev = json!({
                                            "type": "content_block_start",
                                            "index": idx,
                                            "content_block": { "type": "tool_use", "id": tid, "name": name, "input": {} }
                                        });
                                        out.push_str(&format!("event: content_block_start\ndata: {ev}\n\n"));
                                        idx
                                    };
                                    if let Some(args) = tc.pointer("/function/arguments").and_then(|x| x.as_str()) {
                                        if !args.is_empty() {
                                            let ev = json!({
                                                "type": "content_block_delta",
                                                "index": anth_idx,
                                                "delta": { "type": "input_json_delta", "partial_json": args }
                                            });
                                            out.push_str(&format!("event: content_block_delta\ndata: {ev}\n\n"));
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                Ok(bytes::Bytes::from(out))
            }
            Err(e) => Err(std::io::Error::new(std::io::ErrorKind::Other, e)),
        }
    });

    Box::pin(mapped)
}

fn emit_anthropic_finish(
    st: &mut OpenAiToAnthropicSseState,
    usage_acc: &Arc<Mutex<TokenUsage>>,
    out: &mut String,
) {
    if st.finished {
        return;
    }
    st.finished = true;
    if st.text_block_open {
        st.text_block_open = false;
        out.push_str("event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n");
    }
    let tool_indices: Vec<usize> = st.tool_index_map.values().copied().collect();
    for idx in tool_indices {
        let ev = json!({ "type": "content_block_stop", "index": idx });
        out.push_str(&format!("event: content_block_stop\ndata: {ev}\n\n"));
    }
    let u = usage_acc.lock().unwrap().clone();
    let delta_ev = json!({
        "type": "message_delta",
        "delta": { "stop_reason": st.stop_reason, "stop_sequence": null },
        "usage": { "output_tokens": u.output_tokens, "input_tokens": u.input_tokens }
    });
    out.push_str(&format!("event: message_delta\ndata: {delta_ev}\n\n"));
    out.push_str("event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n");
}

/// Translates an Anthropic Messages SSE stream into an OpenAI Chat Completions SSE stream.
pub fn anthropic_sse_to_openai_sse_stream<S, F>(
    upstream: S,
    model: String,
    usage_acc: Arc<Mutex<TokenUsage>>,
    on_done: F,
) -> Pin<Box<dyn Stream<Item = Result<bytes::Bytes, std::io::Error>> + Send>>
where
    S: Stream<Item = Result<bytes::Bytes, reqwest::Error>> + Send + 'static,
    F: FnOnce(TokenUsage) + Send + 'static,
{
    let id = format!("chatcmpl-{}", Uuid::new_v4().simple());
    let line_buf = Arc::new(Mutex::new(String::new()));
    let on_done_cell = Arc::new(Mutex::new(Some(on_done)));

    let mapped = upstream.map(move |item| match item {
        Ok(chunk) => {
            let text = String::from_utf8_lossy(&chunk);
            let mut buf = line_buf.lock().unwrap();
            buf.push_str(&text);
            let mut out = String::new();

            while let Some(pos) = buf.find('\n') {
                let line = buf[..pos].trim().to_string();
                buf.drain(..=pos);
                let Some(data) = line.strip_prefix("data:") else {
                    continue;
                };
                let payload = data.trim();
                let Ok(v) = serde_json::from_str::<Value>(payload) else {
                    continue;
                };
                let u = extract_usage_from_json(&v);
                if u.has_any() {
                    usage_acc.lock().unwrap().merge(&u);
                }
                match v.get("type").and_then(|t| t.as_str()).unwrap_or("") {
                    "content_block_delta" => {
                        if let Some(txt) = v.pointer("/delta/text").and_then(|x| x.as_str()) {
                            let ev = json!({
                                "id": id,
                                "object": "chat.completion.chunk",
                                "model": model,
                                "choices": [{ "index": 0, "delta": { "content": txt }, "finish_reason": null }]
                            });
                            out.push_str(&format!("data: {ev}\n\n"));
                        }
                    }
                    "message_stop" => {
                        let u = usage_acc.lock().unwrap().clone();
                        let ev = json!({
                            "id": id,
                            "object": "chat.completion.chunk",
                            "model": model,
                            "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }],
                            "usage": {
                                "prompt_tokens": u.input_tokens,
                                "completion_tokens": u.output_tokens,
                                "total_tokens": u.input_tokens + u.output_tokens
                            }
                        });
                        out.push_str(&format!("data: {ev}\n\ndata: [DONE]\n\n"));
                        if let Some(cb) = on_done_cell.lock().unwrap().take() {
                            cb(u);
                        }
                    }
                    _ => {}
                }
            }
            Ok(bytes::Bytes::from(out))
        }
        Err(e) => Err(std::io::Error::new(std::io::ErrorKind::Other, e)),
    });

    Box::pin(mapped)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_anthropic_to_openai_and_back_with_tools() {
        let anth_req = json!({
            "model": "claude-sonnet-5-5",
            "system": "Be concise",
            "max_tokens": 1024,
            "stream": true,
            "messages": [
                { "role": "user", "content": "Read main.rs" }
            ],
            "tools": [{
                "name": "read_file",
                "description": "Read a file",
                "input_schema": { "type": "object", "properties": { "path": { "type": "string" } } }
            }]
        });

        let oa_req = anthropic_to_openai_request(&anth_req);
        assert_eq!(oa_req["messages"][0]["role"], "system");
        assert_eq!(oa_req["messages"][1]["content"], "Read main.rs");
        assert_eq!(oa_req["stream_options"]["include_usage"], true);
        assert_eq!(oa_req["tools"][0]["function"]["name"], "read_file");

        let oa_resp = json!({
            "id": "chatcmpl-123",
            "model": "deepseek-chat",
            "choices": [{
                "finish_reason": "tool_calls",
                "message": {
                    "role": "assistant",
                    "content": "Checking file",
                    "tool_calls": [{
                        "id": "call_1",
                        "type": "function",
                        "function": { "name": "read_file", "arguments": "{\"path\":\"main.rs\"}" }
                    }]
                }
            }],
            "usage": { "prompt_tokens": 120, "completion_tokens": 45 }
        });

        let anth_resp = openai_to_anthropic_response(&oa_resp, "deepseek-chat");
        assert_eq!(anth_resp["stop_reason"], "tool_use");
        assert_eq!(anth_resp["content"][0]["text"], "Checking file");
        assert_eq!(anth_resp["content"][1]["type"], "tool_use");
        assert_eq!(anth_resp["content"][1]["input"]["path"], "main.rs");
        assert_eq!(anth_resp["usage"]["input_tokens"], 120);
        assert_eq!(anth_resp["usage"]["output_tokens"], 45);
    }

    #[test]
    fn parses_real_sse_usage_from_both_protocols() {
        let mut acc = TokenUsage::default();
        parse_sse_lines_for_usage(
            "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":512,\"cache_read_input_tokens\":128}}}\n\nevent: message_delta\ndata: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":99}}\n",
            &mut acc,
        );
        assert_eq!(acc.input_tokens, 512);
        assert_eq!(acc.output_tokens, 99);
        assert_eq!(acc.cache_read_tokens, 128);
    }
}
