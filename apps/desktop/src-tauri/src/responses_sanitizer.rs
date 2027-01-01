//! Pre-send Responses protocol sanitizer, post-compact/snapshot integrity validator,
//! Codex session JSONL repairer, 4xx tiered error classifier, and strictly redacted
//! diagnostic metadata builder.
//!
//! Design invariant:
//! - NEVER store, log, or emit user prompt text, tool output text, raw tool arguments,
//!   or raw `call_id` values in any warn log, diagnostic row, or UI incident payload.
//! - Healthy paired `*_call` / `item_reference` <-> `*_call_output` / `tool_search_output`
//!   items pass through byte-for-byte semantically untouched.

use crate::agent_registry::expand_path;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use uuid::Uuid;
use walkdir::WalkDir;

/// Known context/system/page injection tool names that Codex Desktop may emit as
/// `function_call_output` without a `call_id` over HTTP `/v1/responses`.
const KNOWN_INJECTION_EXACT_NAMES: &[&str] = &[
    "untrusted_context",
    "untrusted_content",
    "browser_info",
    "goal_objective",
    "ide_context",
    "proposed_plan",
    "codex_apps_open_page",
    "automation_update",
    "create_thread",
    "send_message_to_thread",
];

const KNOWN_INJECTION_PREFIXES: &[&str] = &["codex_apps_selected_page_part_"];

const MAX_META_IDENT_LEN: usize = 64;
const MAX_KEYS_RECORDED: usize = 24;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SanitizedItemMeta {
    pub action: String, // "converted_to_user_message" | "dropped_orphan_output" | "snapshot_rollback" | "model_case_normalized"
    pub item_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub namespace: Option<String>,
    pub keys: Vec<String>,
    pub call_id_kind: String, // "missing" | "null" | "empty" | "whitespace" | "non_string" | "valid_orphan" | "na"
    pub output_type: String,  // "string" | "array" | "object" | "number" | "boolean" | "null" | "missing"
    pub output_len: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtocolDiagnosticEvent {
    pub id: String,
    pub ts: i64,
    pub event_kind: String, // "sanitizer_hit" | "snapshot_repair" | "snapshot_rollback" | "http_400_breaker" | "model_case_normalized" | "history_repaired"
    pub app_version: String,
    pub agent_id: String,
    pub client_ua: String,
    pub input_len: usize,
    pub body_bytes: usize,
    pub just_compacted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_kind: Option<String>,
    pub retry_count: u32,
    pub items_meta: Vec<SanitizedItemMeta>,
    pub summary_zh: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SanitizeOutcome {
    pub modified: bool,
    pub converted_count: usize,
    pub dropped_count: usize,
    pub model_normalized: Option<(String, String)>,
    pub input_len: usize,
    pub body_bytes: usize,
    pub items_meta: Vec<SanitizedItemMeta>,
    pub warn_lines: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotIntegrityResult {
    pub valid: bool,
    pub action: String, // "clean" | "rolled_back" | "repaired"
    pub violation_count: usize,
    pub items: Vec<Value>,
    pub items_meta: Vec<SanitizedItemMeta>,
    pub warn_lines: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtocolErrorClassification {
    pub should_circuit_break: bool,
    pub retry_allowed: bool,
    pub error_kind: String, // "missing_call_id" | "model_not_found" | "invalid_request" | "other"
    pub title_zh: String,
    pub message_zh: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexSessionIntegrityFile {
    pub path: String,
    pub file_name: String,
    pub total_lines: usize,
    pub injection_without_call_id: usize,
    pub orphan_or_invalid_outputs: usize,
    pub healthy_paired_outputs: usize,
    pub items_meta: Vec<SanitizedItemMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexSessionRepairReport {
    pub scanned_files: usize,
    pub repaired_files: usize,
    pub converted_injections: usize,
    pub removed_orphans: usize,
    pub backup_paths: Vec<String>,
    pub remaining_violations: usize,
    pub items_meta: Vec<SanitizedItemMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanSessionHandoffResult {
    pub source_path: Option<String>,
    pub title: String,
    pub summary_prompt: String,
    pub kept_turns: usize,
    pub skipped_corrupt_items: usize,
}

/// Sanitize a short protocol identifier (like `type`, `name`, `namespace`) so no user text
/// or arbitrary long payload can ever leak into diagnostics or warn logs.
fn safe_ident(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.len() > MAX_META_IDENT_LEN
        || trimmed.contains('\n')
        || trimmed.contains('\r')
        || trimmed.contains(' ')
    {
        return Some("<redacted_ident>".to_string());
    }
    if trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | ':' | '/'))
    {
        Some(trimmed.to_string())
    } else {
        Some("<redacted_ident>".to_string())
    }
}

/// Extract only product/version tokens from User-Agent (stripping any email/token/extra args).
pub fn sanitize_user_agent(raw: Option<&str>) -> String {
    let Some(ua) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return "unknown".to_string();
    };
    let clean: String = ua
        .chars()
        .take(96)
        .filter(|c| c.is_ascii_graphic() || *c == ' ')
        .collect();
    let trimmed = clean.trim();
    if trimmed.is_empty() {
        "unknown".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn is_output_item_type(item_type: &str) -> bool {
    let t = item_type.trim().to_ascii_lowercase();
    t.ends_with("_call_output") || t == "tool_search_output"
}

pub fn is_call_item_type(item_type: &str) -> bool {
    let t = item_type.trim().to_ascii_lowercase();
    t.ends_with("_call") && !t.ends_with("_call_output")
}

pub fn is_known_context_injection_name(name: Option<&str>) -> bool {
    let Some(raw) = name.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    let lower = raw.to_ascii_lowercase();
    let tail = lower
        .rsplit(['.', ':'])
        .next()
        .unwrap_or(lower.as_str());

    for candidate in [lower.as_str(), tail] {
        if KNOWN_INJECTION_EXACT_NAMES.contains(&candidate) {
            return true;
        }
        if KNOWN_INJECTION_PREFIXES.iter().any(|p| candidate.starts_with(p)) {
            return true;
        }
    }
    false
}

/// Returns `(call_id_kind, Option<valid_trimmed_call_id>)` without ever exposing the raw value
/// in diagnostics.
pub fn classify_call_id(item: &Value) -> (&'static str, Option<String>) {
    match item.get("call_id") {
        None => ("missing", None),
        Some(Value::Null) => ("null", None),
        Some(Value::String(s)) => {
            if s.is_empty() {
                ("empty", None)
            } else {
                let trimmed = s.trim();
                if trimmed.is_empty() {
                    ("whitespace", None)
                } else {
                    ("valid", Some(trimmed.to_string()))
                }
            }
        }
        Some(_) => ("non_string", None),
    }
}

fn describe_output_field(item: &Value) -> (&'static str, usize) {
    match item.get("output") {
        None => ("missing", 0),
        Some(Value::Null) => ("null", 0),
        Some(Value::String(s)) => ("string", s.len()),
        Some(Value::Array(arr)) => {
            let bytes = serde_json::to_string(arr).map(|s| s.len()).unwrap_or(0);
            ("array", bytes)
        }
        Some(Value::Object(map)) => {
            let bytes = serde_json::to_string(map).map(|s| s.len()).unwrap_or(0);
            ("object", bytes)
        }
        Some(Value::Number(n)) => ("number", n.to_string().len()),
        Some(Value::Bool(b)) => ("boolean", if *b { 4 } else { 5 }),
    }
}

fn sorted_item_keys(item: &Value) -> Vec<String> {
    let Some(obj) = item.as_object() else {
        return Vec::new();
    };
    let mut keys: Vec<String> = obj
        .keys()
        .take(MAX_KEYS_RECORDED)
        .map(|k| safe_ident(Some(k)).unwrap_or_else(|| "<key>".into()))
        .collect();
    keys.sort();
    keys
}

pub fn build_item_meta(item: &Value, action: &str, call_id_kind: &str) -> SanitizedItemMeta {
    let item_type = safe_ident(item.get("type").and_then(|v| v.as_str()))
        .unwrap_or_else(|| "unknown".into());
    let name = safe_ident(
        item.get("name")
            .or_else(|| item.get("tool_name"))
            .and_then(|v| v.as_str()),
    );
    let namespace = safe_ident(item.get("namespace").and_then(|v| v.as_str()));
    let (output_type, output_len) = describe_output_field(item);

    SanitizedItemMeta {
        action: action.to_string(),
        item_type,
        name,
        namespace,
        keys: sorted_item_keys(item),
        call_id_kind: call_id_kind.to_string(),
        output_type: output_type.to_string(),
        output_len,
    }
}

fn format_redacted_warn(meta: &SanitizedItemMeta) -> String {
    let keys_joined = meta.keys.join(",");
    format!(
        "[responses-sanitizer] action={} type={} name={} namespace={} keys=[{}] call_id_kind={} output_type={} output_len={}",
        meta.action,
        meta.item_type,
        meta.name.as_deref().unwrap_or("-"),
        meta.namespace.as_deref().unwrap_or("-"),
        keys_joined,
        meta.call_id_kind,
        meta.output_type,
        meta.output_len
    )
}

/// Extract text payload from a context-injection `*_call_output` item safely.
fn extract_injection_text(item: &Value) -> String {
    let raw_name = item
        .get("name")
        .or_else(|| item.get("tool_name"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let body = match item.get("output") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(parts)) => {
            let mut lines = Vec::new();
            for p in parts {
                if let Some(s) = p.as_str() {
                    lines.push(s.to_string());
                } else if let Some(t) = p
                    .get("text")
                    .or_else(|| p.get("output_text"))
                    .or_else(|| p.get("input_text"))
                    .and_then(|v| v.as_str())
                {
                    lines.push(t.to_string());
                } else {
                    lines.push(serde_json::to_string(p).unwrap_or_default());
                }
            }
            lines.join("\n")
        }
        Some(other) => serde_json::to_string(other).unwrap_or_default(),
    };

    match (raw_name, body.is_empty()) {
        (Some(name), false) => format!("[{name}]\n{body}"),
        (Some(name), true) => format!("[{name}]"),
        (None, _) => body,
    }
}

pub fn convert_injection_to_user_message(item: &Value) -> Value {
    let text = extract_injection_text(item);
    json!({
        "type": "message",
        "role": "user",
        "content": [{
            "type": "input_text",
            "text": text
        }]
    })
}

/// Collect valid call IDs declared by `*_call` items and `item_reference` items in `input`.
pub fn collect_known_call_ids(items: &[Value]) -> HashSet<String> {
    let mut ids = HashSet::new();
    for item in items {
        let Some(t) = item.get("type").and_then(|v| v.as_str()) else {
            continue;
        };
        if is_call_item_type(t) {
            if let Some(cid) = item
                .get("call_id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                ids.insert(cid.to_string());
            }
            if let Some(id) = item
                .get("id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                ids.insert(id.to_string());
            }
        } else if t.eq_ignore_ascii_case("item_reference") {
            if let Some(id) = item
                .get("id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                ids.insert(id.to_string());
            }
            if let Some(cid) = item
                .get("call_id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                ids.insert(cid.to_string());
            }
        }
    }
    ids
}

pub fn has_non_empty_previous_response_id(req: &Value) -> bool {
    req.get("previous_response_id")
        .and_then(|v| v.as_str())
        .is_some_and(|s| !s.trim().is_empty())
}

/// Normalize a model ID against a canonical `/v1/models` lookup map (`lowercase -> exact canonical`).
/// Returns `Some(canonical_id)` ONLY when there is a case-insensitive match whose exact casing differs.
pub fn normalize_model_case(
    model: &str,
    canonical_map: &HashMap<String, String>,
) -> Option<String> {
    let trimmed = model.trim();
    if trimmed.is_empty() || canonical_map.is_empty() {
        return None;
    }
    let key = trimmed.to_ascii_lowercase();
    let canonical = canonical_map.get(&key)?;
    if canonical != trimmed {
        Some(canonical.clone())
    } else {
        None
    }
}

/// Core pre-send sanitizer for HTTP `POST /v1/responses`.
///
/// Mutates `req` in-place (caller passes its outbound request copy, never raw user storage):
/// 1. Normalizes `model` casing against `canonical_models` (from `/v1/models`).
/// 2. When `previous_response_id` is absent/empty/blank and `input` is an array:
///    - Converts known context-injection `*_call_output` / `tool_search_output` items without
///      a valid `call_id` into standard user `input_text` messages.
///    - Drops any other corrupt or orphan `*_call_output` / `tool_search_output` items whose
///      `call_id` is missing/null/empty/whitespace/non-string or has no paired `*_call` /
///      `item_reference` inside `input`.
///    - Preserves all legitimately paired tool calls/outputs untouched.
pub fn sanitize_responses_request(
    req: &mut Value,
    canonical_models: &HashMap<String, String>,
    raw_body_bytes: usize,
) -> SanitizeOutcome {
    let mut items_meta = Vec::new();
    let mut warn_lines = Vec::new();
    let mut converted_count = 0usize;
    let mut dropped_count = 0usize;
    let mut model_normalized = None;
    let mut modified = false;

    // 1. Model ID case normalization (always safe against canonical /v1/models list)
    if let Some(m) = req.get("model").and_then(|v| v.as_str()).map(str::to_string) {
        if let Some(canonical) = normalize_model_case(&m, canonical_models) {
            let mut meta = SanitizedItemMeta {
                action: "model_case_normalized".into(),
                item_type: "model".into(),
                name: safe_ident(Some(&canonical)),
                namespace: None,
                keys: vec!["model".into()],
                call_id_kind: "na".into(),
                output_type: "string".into(),
                output_len: canonical.len(),
            };
            if m.trim() != canonical {
                meta.namespace = safe_ident(Some(&m));
            }
            warn_lines.push(format_redacted_warn(&meta));
            items_meta.push(meta);
            req["model"] = Value::String(canonical.clone());
            model_normalized = Some((m, canonical));
            modified = true;
        }
    }

    let orig_input_len = req
        .get("input")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);

    // 2. HTTP Responses without `previous_response_id`: enforce tool call/output pairing
    if !has_non_empty_previous_response_id(req) {
        if let Some(arr) = req.get("input").and_then(|v| v.as_array()).cloned() {
            let known_ids = collect_known_call_ids(&arr);
            let mut next_input = Vec::with_capacity(arr.len());

            for item in arr {
                let item_type = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
                if !is_output_item_type(item_type) {
                    next_input.push(item);
                    continue;
                }

                let (cid_kind, valid_cid) = classify_call_id(&item);
                let item_name = item
                    .get("name")
                    .or_else(|| item.get("tool_name"))
                    .and_then(|v| v.as_str());

                match valid_cid {
                    Some(cid) if known_ids.contains(&cid) => {
                        // Healthy paired output — pass through untouched!
                        next_input.push(item);
                    }
                    Some(_) => {
                        // Valid string `call_id`, but NO matching `*_call` / `item_reference` in `input`
                        let meta = build_item_meta(&item, "dropped_orphan_output", "valid_orphan");
                        warn_lines.push(format_redacted_warn(&meta));
                        items_meta.push(meta);
                        dropped_count += 1;
                        modified = true;
                    }
                    None => {
                        // Missing / null / empty / whitespace / non_string `call_id`
                        if is_known_context_injection_name(item_name) {
                            let meta = build_item_meta(&item, "converted_to_user_message", cid_kind);
                            warn_lines.push(format_redacted_warn(&meta));
                            items_meta.push(meta);
                            next_input.push(convert_injection_to_user_message(&item));
                            converted_count += 1;
                            modified = true;
                        } else {
                            let meta = build_item_meta(&item, "dropped_orphan_output", cid_kind);
                            warn_lines.push(format_redacted_warn(&meta));
                            items_meta.push(meta);
                            dropped_count += 1;
                            modified = true;
                        }
                    }
                }
            }

            if converted_count > 0 || dropped_count > 0 {
                req["input"] = Value::Array(next_input);
            }
        }
    }

    SanitizeOutcome {
        modified,
        converted_count,
        dropped_count,
        model_normalized,
        input_len: orig_input_len,
        body_bytes: raw_body_bytes,
        items_meta,
        warn_lines,
    }
}

/// Pure invariant check for a Responses history/snapshot array.
pub fn find_pairing_violations(items: &[Value]) -> Vec<SanitizedItemMeta> {
    let known_ids = collect_known_call_ids(items);
    let mut violations = Vec::new();
    for item in items {
        let item_type = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if !is_output_item_type(item_type) {
            continue;
        }
        let (cid_kind, valid_cid) = classify_call_id(item);
        let item_name = item
            .get("name")
            .or_else(|| item.get("tool_name"))
            .and_then(|v| v.as_str());
        match valid_cid {
            Some(cid) if known_ids.contains(&cid) => {}
            Some(_) => {
                violations.push(build_item_meta(item, "dropped_orphan_output", "valid_orphan"));
            }
            None => {
                let act = if is_known_context_injection_name(item_name) {
                    "converted_to_user_message"
                } else {
                    "dropped_orphan_output"
                };
                violations.push(build_item_meta(item, act, cid_kind));
            }
        }
    }
    violations
}

/// Post-compact / thread-resume / branch-switch snapshot integrity validator.
///
/// If `candidate` violates the tool call/output pairing invariant:
/// - Rolls back to `last_healthy_snapshot` if supplied and itself passes the invariant.
/// - Otherwise safely repairs `candidate` (converts known context injections without `call_id`
///   to user messages and strips orphan/corrupt tool outputs) so corrupted state is never persisted.
pub fn validate_and_repair_history_snapshot(
    candidate: &[Value],
    last_healthy_snapshot: Option<&[Value]>,
) -> SnapshotIntegrityResult {
    let violations = find_pairing_violations(candidate);
    if violations.is_empty() {
        return SnapshotIntegrityResult {
            valid: true,
            action: "clean".into(),
            violation_count: 0,
            items: candidate.to_vec(),
            items_meta: Vec::new(),
            warn_lines: Vec::new(),
        };
    }

    if let Some(healthy) = last_healthy_snapshot {
        if find_pairing_violations(healthy).is_empty() {
            let mut warn_lines = Vec::new();
            let items_meta: Vec<SanitizedItemMeta> = violations
                .into_iter()
                .map(|mut m| {
                    m.action = "snapshot_rollback".into();
                    warn_lines.push(format_redacted_warn(&m));
                    m
                })
                .collect();
            return SnapshotIntegrityResult {
                valid: false,
                action: "rolled_back".into(),
                violation_count: items_meta.len(),
                items: healthy.to_vec(),
                items_meta,
                warn_lines,
            };
        }
    }

    // No valid rollback snapshot available -> repair in-place cleanly
    let mut dummy = json!({ "input": candidate });
    let outcome = sanitize_responses_request(&mut dummy, &HashMap::new(), 0);
    let repaired = dummy
        .get("input")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    SnapshotIntegrityResult {
        valid: false,
        action: "repaired".into(),
        violation_count: outcome.converted_count + outcome.dropped_count,
        items: repaired,
        items_meta: outcome.items_meta,
        warn_lines: outcome.warn_lines,
    }
}

/// Classify upstream HTTP 4xx errors for tiered circuit breaking (NO blind retries!).
pub fn classify_protocol_error(status: u16, model: &str, raw_body: &str) -> ProtocolErrorClassification {
    let lower = raw_body.to_ascii_lowercase();
    if status == 400
        && (lower.contains("function_call_output")
            || lower.contains("call_id")
            || lower.contains("previous_response_id")
            || lower.contains("tool_search_output"))
    {
        return ProtocolErrorClassification {
            should_circuit_break: true,
            retry_allowed: false,
            error_kind: "missing_call_id".into(),
            title_zh: "会话历史存在异常工具输出，已停止自动重试".into(),
            message_zh: "当前对话上下文中包含缺少或无法配对 call_id 的工具输出记录（常见于上下文压缩或恢复后）。为避免反复失败，已拦截自动重试。您可以一键清理异常历史并重试，或保留摘要新开会话。".into(),
        };
    }

    if (status == 400 || status == 404)
        && (lower.contains("model_not_found")
            || lower.contains("is not supported by any configured account")
            || (lower.contains("model") && lower.contains("does not exist"))
            || (lower.contains("unknown model")))
    {
        return ProtocolErrorClassification {
            should_circuit_break: true,
            retry_allowed: false,
            error_kind: "model_not_found".into(),
            title_zh: "请求的模型名不可用或大小写不匹配，已停止自动重试".into(),
            message_zh: format!(
                "上游未识别模型「{model}」（可能因大小写漂移、旧别名或当前密钥未开通该模型）。已停止自动重试，请确认模型列表与密钥权限或新开会话选择规范型号。"
            ),
        };
    }

    if status == 400 && lower.contains("invalid_request_error") {
        return ProtocolErrorClassification {
            should_circuit_break: true,
            retry_allowed: false,
            error_kind: "invalid_request".into(),
            title_zh: "请求参数不符合接口协议，已停止自动重试".into(),
            message_zh: "当前会话请求被接口拒绝（400 参数校验失败），已停止自动循环重试。建议清理异常历史或保留摘要新开会话。".into(),
        };
    }

    ProtocolErrorClassification {
        should_circuit_break: false,
        retry_allowed: status >= 500 || status == 429,
        error_kind: "other".into(),
        title_zh: format!("请求未成功（HTTP {status}）"),
        message_zh: crate::agent_registry::translate_http_error(status, model, raw_body),
    }
}

/// Extract the Responses protocol item from a Codex JSONL line (either wrapped under
/// `{"type":"response_item","payload":{...}}` or stored directly at top level).
fn extract_codex_jsonl_item<'a>(line_val: &'a Value) -> Option<(&'a Value, bool)> {
    if line_val.get("type").and_then(|v| v.as_str()) == Some("response_item") {
        if let Some(p) = line_val.get("payload") {
            if p.get("type").and_then(|v| v.as_str()).is_some() {
                return Some((p, true));
            }
        }
    }
    if let Some(t) = line_val.get("type").and_then(|v| v.as_str()) {
        if is_output_item_type(t) || is_call_item_type(t) || t.eq_ignore_ascii_case("item_reference") {
            return Some((line_val, false));
        }
    }
    None
}

fn scan_single_codex_jsonl(path: &Path) -> Option<CodexSessionIntegrityFile> {
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file);
    let mut parsed_lines: Vec<Value> = Vec::new();
    let mut total_lines = 0usize;

    for line_res in reader.lines() {
        let Ok(line) = line_res else {
            continue;
        };
        total_lines += 1;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
            parsed_lines.push(v);
        }
    }

    let items: Vec<Value> = parsed_lines
        .iter()
        .filter_map(|v| extract_codex_jsonl_item(v).map(|(item, _)| item.clone()))
        .collect();
    let known_ids = collect_known_call_ids(&items);

    let mut injections = 0usize;
    let mut orphans = 0usize;
    let mut healthy = 0usize;
    let mut items_meta = Vec::new();

    for item in &items {
        let item_type = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if !is_output_item_type(item_type) {
            continue;
        }
        let (cid_kind, valid_cid) = classify_call_id(item);
        let item_name = item
            .get("name")
            .or_else(|| item.get("tool_name"))
            .and_then(|v| v.as_str());

        match valid_cid {
            Some(cid) if known_ids.contains(&cid) => healthy += 1,
            Some(_) => {
                orphans += 1;
                if items_meta.len() < 30 {
                    items_meta.push(build_item_meta(item, "dropped_orphan_output", "valid_orphan"));
                }
            }
            None => {
                if is_known_context_injection_name(item_name) {
                    injections += 1;
                    if items_meta.len() < 30 {
                        items_meta.push(build_item_meta(item, "converted_to_user_message", cid_kind));
                    }
                } else {
                    orphans += 1;
                    if items_meta.len() < 30 {
                        items_meta.push(build_item_meta(item, "dropped_orphan_output", cid_kind));
                    }
                }
            }
        }
    }

    if injections == 0 && orphans == 0 {
        return None;
    }

    Some(CodexSessionIntegrityFile {
        path: path.to_string_lossy().to_string(),
        file_name: path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("session.jsonl")
            .to_string(),
        total_lines,
        injection_without_call_id: injections,
        orphan_or_invalid_outputs: orphans,
        healthy_paired_outputs: healthy,
        items_meta,
    })
}

pub fn scan_codex_sessions_integrity() -> Vec<CodexSessionIntegrityFile> {
    let root = expand_path("~/.codex/sessions");
    scan_codex_sessions_integrity_at(&root)
}

pub fn scan_codex_sessions_integrity_at(root: &Path) -> Vec<CodexSessionIntegrityFile> {
    if !root.exists() {
        return Vec::new();
    }
    let mut results = Vec::new();
    for entry in WalkDir::new(root)
        .max_depth(5)
        .into_iter()
        .filter_map(|e| e.ok())
    {
        if entry.path().extension().and_then(|s| s.to_str()) != Some("jsonl") {
            continue;
        }
        if let Some(info) = scan_single_codex_jsonl(entry.path()) {
            results.push(info);
        }
    }
    results.sort_by(|a, b| {
        (b.orphan_or_invalid_outputs + b.injection_without_call_id)
            .cmp(&(a.orphan_or_invalid_outputs + a.injection_without_call_id))
    });
    results
}

fn repair_single_codex_jsonl(path: &Path) -> Result<Option<(usize, usize, PathBuf, Vec<SanitizedItemMeta>)>, String> {
    let raw_content = std::fs::read_to_string(path).map_err(|e| format!("读取会话文件失败: {e}"))?;
    let mut raw_lines: Vec<String> = Vec::new();
    let mut parsed_items: Vec<Value> = Vec::new();
    let mut line_item_map: Vec<Option<(usize, bool)>> = Vec::new();

    for line in raw_content.lines() {
        raw_lines.push(line.to_string());
        let trimmed = line.trim();
        if trimmed.is_empty() {
            line_item_map.push(None);
            continue;
        }
        if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
            if let Some((item, wrapped)) = extract_codex_jsonl_item(&v) {
                let idx = parsed_items.len();
                parsed_items.push(item.clone());
                line_item_map.push(Some((idx, wrapped)));
                continue;
            }
        }
        line_item_map.push(None);
    }

    let known_ids = collect_known_call_ids(&parsed_items);
    let mut converted = 0usize;
    let mut removed = 0usize;
    let mut meta_out = Vec::new();
    let mut output_lines: Vec<String> = Vec::with_capacity(raw_lines.len());

    for (line_idx, raw_line) in raw_lines.into_iter().enumerate() {
        let Some((item_idx, is_wrapped)) = line_item_map[line_idx] else {
            output_lines.push(raw_line);
            continue;
        };
        let item = &parsed_items[item_idx];
        let item_type = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if !is_output_item_type(item_type) {
            output_lines.push(raw_line);
            continue;
        }

        let (cid_kind, valid_cid) = classify_call_id(item);
        let item_name = item
            .get("name")
            .or_else(|| item.get("tool_name"))
            .and_then(|v| v.as_str());

        match valid_cid {
            Some(cid) if known_ids.contains(&cid) => {
                output_lines.push(raw_line);
            }
            Some(_) => {
                if meta_out.len() < 40 {
                    meta_out.push(build_item_meta(item, "dropped_orphan_output", "valid_orphan"));
                }
                removed += 1;
            }
            None => {
                if is_known_context_injection_name(item_name) {
                    if meta_out.len() < 40 {
                        meta_out.push(build_item_meta(item, "converted_to_user_message", cid_kind));
                    }
                    let converted_msg = convert_injection_to_user_message(item);
                    let final_obj = if is_wrapped {
                        let mut env = serde_json::from_str::<Value>(&raw_line).unwrap_or_else(|_| json!({ "type": "response_item" }));
                        env["payload"] = converted_msg;
                        env
                    } else {
                        converted_msg
                    };
                    output_lines.push(serde_json::to_string(&final_obj).unwrap_or(raw_line));
                    converted += 1;
                } else {
                    if meta_out.len() < 40 {
                        meta_out.push(build_item_meta(item, "dropped_orphan_output", cid_kind));
                    }
                    removed += 1;
                }
            }
        }
    }

    if converted == 0 && removed == 0 {
        return Ok(None);
    }

    // Create timestamped backup before touching the original file
    let stamp = Utc::now().format("%Y%m%d%H%M%S");
    let backup_path = path.with_extension(format!("jsonl.bak-codedeck-{stamp}"));
    std::fs::copy(path, &backup_path).map_err(|e| format!("备份会话文件失败: {e}"))?;

    // Atomic temp-file write + rename
    let tmp_path = path.with_extension(format!("jsonl.tmp-{}", Uuid::new_v4().simple()));
    {
        let mut f = File::create(&tmp_path).map_err(|e| format!("创建临时修复文件失败: {e}"))?;
        let joined = if raw_content.ends_with('\n') {
            format!("{}\n", output_lines.join("\n"))
        } else {
            output_lines.join("\n")
        };
        f.write_all(joined.as_bytes())
            .map_err(|e| format!("写入修复文件失败: {e}"))?;
        f.sync_all().ok();
    }
    std::fs::rename(&tmp_path, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp_path);
        format!("替换会话文件失败: {e}")
    })?;

    Ok(Some((converted, removed, backup_path, meta_out)))
}

pub fn repair_codex_sessions(target_path: Option<&str>) -> Result<CodexSessionRepairReport, String> {
    if let Some(p) = target_path.map(str::trim).filter(|s| !s.is_empty()) {
        return repair_codex_single_or_dir(Path::new(p));
    }
    let root = expand_path("~/.codex/sessions");
    repair_codex_single_or_dir(&root)
}

pub fn repair_codex_single_or_dir(target: &Path) -> Result<CodexSessionRepairReport, String> {
    let mut files = Vec::new();
    if target.is_file() {
        files.push(target.to_path_buf());
    } else if target.is_dir() {
        for entry in WalkDir::new(target)
            .max_depth(5)
            .into_iter()
            .filter_map(|e| e.ok())
        {
            if entry.path().extension().and_then(|s| s.to_str()) == Some("jsonl") {
                files.push(entry.path().to_path_buf());
            }
        }
    }

    let mut report = CodexSessionRepairReport {
        scanned_files: files.len(),
        repaired_files: 0,
        converted_injections: 0,
        removed_orphans: 0,
        backup_paths: Vec::new(),
        remaining_violations: 0,
        items_meta: Vec::new(),
    };

    for f in &files {
        if let Some((conv, rem, bak, metas)) = repair_single_codex_jsonl(f)? {
            report.repaired_files += 1;
            report.converted_injections += conv;
            report.removed_orphans += rem;
            report.backup_paths.push(bak.to_string_lossy().to_string());
            for m in metas {
                if report.items_meta.len() < 40 {
                    report.items_meta.push(m);
                }
            }
        }
        // Post-repair invariant check
        if let Some(left) = scan_single_codex_jsonl(f) {
            report.remaining_violations += left.injection_without_call_id + left.orphan_or_invalid_outputs;
        }
    }

    Ok(report)
}

/// Build a clean summary handoff prompt from the most recent (or specified) Codex JSONL file,
/// keeping only user/assistant dialogue text and discarding any broken `*_call_output` protocol items.
pub fn build_clean_codex_handoff(target_path: Option<&str>) -> CleanSessionHandoffResult {
    let candidate_path: Option<PathBuf> = if let Some(p) = target_path.map(str::trim).filter(|s| !s.is_empty()) {
        let pb = PathBuf::from(p);
        if pb.is_file() { Some(pb) } else { None }
    } else {
        let root = expand_path("~/.codex/sessions");
        let mut all: Vec<(std::time::SystemTime, PathBuf)> = WalkDir::new(&root)
            .max_depth(5)
            .into_iter()
            .filter_map(|e| e.ok())
            .filter(|e| e.path().extension().and_then(|s| s.to_str()) == Some("jsonl"))
            .filter_map(|e| {
                let m = e.metadata().ok()?.modified().ok()?;
                Some((m, e.path().to_path_buf()))
            })
            .collect();
        all.sort_by(|a, b| b.0.cmp(&a.0));
        all.into_iter().next().map(|(_, p)| p)
    };

    let Some(path) = candidate_path else {
        return CleanSessionHandoffResult {
            source_path: None,
            title: "新开干净会话".into(),
            summary_prompt: "原会话已因异常工具输出停止重试，请在此干净会话继续当前任务。".into(),
            kept_turns: 0,
            skipped_corrupt_items: 0,
        };
    };

    let mut turns: Vec<(String, String)> = Vec::new();
    let mut skipped_corrupt = 0usize;
    let mut seen_keys: BTreeSet<usize> = BTreeSet::new();

    if let Ok(file) = File::open(&path) {
        let reader = BufReader::new(file);
        for (idx, line_res) in reader.lines().enumerate() {
            let Ok(line) = line_res else { continue };
            let Ok(v) = serde_json::from_str::<Value>(line.trim()) else { continue };
            if let Some((item, _)) = extract_codex_jsonl_item(&v) {
                let t = item.get("type").and_then(|x| x.as_str()).unwrap_or("");
                if is_output_item_type(t) {
                    let (_, cid) = classify_call_id(item);
                    if cid.is_none() {
                        skipped_corrupt += 1;
                    }
                    continue;
                }
                let role = item.get("role").and_then(|x| x.as_str()).unwrap_or("");
                if matches!(role, "user" | "assistant") {
                    let txt = extract_plain_text(item.get("content"));
                    if !txt.is_empty() && seen_keys.insert(idx) {
                        turns.push((role.to_string(), txt.chars().take(420).collect()));
                    }
                }
            } else {
                let role = v
                    .pointer("/message/role")
                    .or_else(|| v.get("role"))
                    .and_then(|x| x.as_str())
                    .unwrap_or("");
                if matches!(role, "user" | "assistant") {
                    let txt = extract_plain_text(v.pointer("/message/content").or_else(|| v.get("content")));
                    if !txt.is_empty() {
                        turns.push((role.to_string(), txt.chars().take(420).collect()));
                    }
                }
            }
        }
    }

    let kept: Vec<(String, String)> = turns.into_iter().rev().take(6).collect::<Vec<_>>().into_iter().rev().collect();
    let title = kept
        .iter()
        .find(|(r, _)| r == "user")
        .map(|(_, t)| t.lines().next().unwrap_or("续接会话").chars().take(48).collect::<String>())
        .unwrap_or_else(|| "续接会话摘要".into());

    let mut prompt = String::from("原会话因存在异常工具输出已停止自动重试，以下是清理后的最近对话摘要（不含异常协议项），请基于此继续完成任务：\n\n");
    for (role, text) in &kept {
        let label = if role == "user" { "用户" } else { "助手" };
        prompt.push_str(&format!("- **{label}**：{text}\n"));
    }

    CleanSessionHandoffResult {
        source_path: Some(path.to_string_lossy().to_string()),
        title,
        summary_prompt: prompt,
        kept_turns: kept.len(),
        skipped_corrupt_items: skipped_corrupt,
    }
}

fn extract_plain_text(node: Option<&Value>) -> String {
    match node {
        None => String::new(),
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Array(arr)) => arr
            .iter()
            .filter_map(|p| {
                p.as_str()
                    .or_else(|| p.get("text").and_then(|v| v.as_str()))
                    .or_else(|| p.get("input_text").and_then(|v| v.as_str()))
                    .or_else(|| p.get("output_text").and_then(|v| v.as_str()))
            })
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .to_string(),
        _ => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn converts_all_known_context_injections_without_call_id_to_user_messages() {
        let injection_names = [
            "untrusted_context",
            "untrusted_content",
            "browser_info",
            "goal_objective",
            "ide_context",
            "proposed_plan",
            "codex_apps_open_page",
            "codex_apps_selected_page_part_0",
            "codex_apps_selected_page_part_12",
            "automation_update",
            "create_thread",
            "send_message_to_thread",
        ];

        let mut input = Vec::new();
        for name in injection_names {
            input.push(json!({
                "type": "function_call_output",
                "name": name,
                "output": format!("SECRET_PROMPT_CANARY_9988 for {name}")
            }));
        }

        let mut req = json!({
            "model": "gpt-6.3-astra",
            "input": input
        });
        let raw_len = req.to_string().len();
        let outcome = sanitize_responses_request(&mut req, &HashMap::new(), raw_len);

        assert!(outcome.modified);
        assert_eq!(outcome.converted_count, injection_names.len());
        assert_eq!(outcome.dropped_count, 0);

        let out_arr = req["input"].as_array().unwrap();
        assert_eq!(out_arr.len(), injection_names.len());
        for (i, item) in out_arr.iter().enumerate() {
            assert_eq!(item["type"], "message");
            assert_eq!(item["role"], "user");
            assert_eq!(item["content"][0]["type"], "input_text");
            let txt = item["content"][0]["text"].as_str().unwrap();
            assert!(txt.contains(injection_names[i]));
        }

        // Acceptance #6: ZERO sensitive body leakage in warns or metadata!
        let serialized_meta = serde_json::to_string(&outcome.items_meta).unwrap();
        let serialized_warns = outcome.warn_lines.join("\n");
        assert!(!serialized_meta.contains("SECRET_PROMPT_CANARY_9988"));
        assert!(!serialized_warns.contains("SECRET_PROMPT_CANARY_9988"));
    }

    #[test]
    fn drops_null_empty_whitespace_nonstring_and_orphan_outputs_including_tool_search_output() {
        let mut req = json!({
            "model": "GPT-6.3-Astra",
            "input": [
                { "type": "function_call_output", "call_id": null, "output": "SECRET_TOOL_OUTPUT_CANARY_7766_a" },
                { "type": "function_call_output", "call_id": "", "output": "SECRET_TOOL_OUTPUT_CANARY_7766_b" },
                { "type": "function_call_output", "call_id": "   ", "output": "SECRET_TOOL_OUTPUT_CANARY_7766_c" },
                { "type": "function_call_output", "call_id": 12345, "output": "SECRET_TOOL_OUTPUT_CANARY_7766_d" },
                { "type": "function_call_output", "call_id": "SECRET_CALL_ID_CANARY_5544", "output": "SECRET_TOOL_OUTPUT_CANARY_7766_e" },
                { "type": "tool_search_output", "call_id": "   ", "output": "SECRET_TOOL_OUTPUT_CANARY_7766_f" },
                { "type": "tool_search_output", "call_id": "orphan_search_99", "output": "SECRET_TOOL_OUTPUT_CANARY_7766_g" },
                { "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "hello" }] }
            ]
        });

        let mut canonical = HashMap::new();
        canonical.insert("gpt-6.3-astra".into(), "gpt-6.3-astra".into());

        let outcome = sanitize_responses_request(&mut req, &canonical, 1024);
        assert!(outcome.modified);
        assert_eq!(outcome.dropped_count, 7);
        assert_eq!(req["model"], "gpt-6.3-astra");
        assert_eq!(
            outcome.model_normalized,
            Some(("GPT-6.3-Astra".into(), "gpt-6.3-astra".into()))
        );
        let out_arr = req["input"].as_array().unwrap();
        assert_eq!(out_arr.len(), 1);
        assert_eq!(out_arr[0]["type"], "message");

        // Zero leakage of output bodies OR raw call_id values
        let diag_str = format!(
            "{}\n{}",
            serde_json::to_string(&outcome.items_meta).unwrap(),
            outcome.warn_lines.join("\n")
        );
        assert!(!diag_str.contains("SECRET_TOOL_OUTPUT_CANARY_7766"));
        assert!(!diag_str.contains("SECRET_CALL_ID_CANARY_5544"));
    }

    #[test]
    fn preserves_valid_paired_function_call_and_item_reference_outputs() {
        let mut req = json!({
            "model": "gpt-6.3-astra",
            "input": [
                { "type": "function_call", "call_id": "call_ok_1", "name": "read_file", "arguments": "{}" },
                { "type": "function_call_output", "call_id": "call_ok_1", "output": "file contents" },
                { "type": "item_reference", "id": "ref_ok_2" },
                { "type": "tool_search_output", "call_id": "ref_ok_2", "output": ["tool_a"] }
            ]
        });

        let before = req.clone();
        let outcome = sanitize_responses_request(&mut req, &HashMap::new(), 512);
        assert!(!outcome.modified);
        assert_eq!(outcome.converted_count, 0);
        assert_eq!(outcome.dropped_count, 0);
        assert_eq!(req, before);
    }

    #[test]
    fn post_compact_validator_rolls_back_or_repairs_and_jsonl_repair_creates_backup() {
        let healthy = vec![
            json!({ "type": "function_call", "call_id": "c1", "name": "ls", "arguments": "{}" }),
            json!({ "type": "function_call_output", "call_id": "c1", "output": "ok" }),
        ];
        let mut corrupted_after_compact = healthy.clone();
        corrupted_after_compact.push(json!({
            "type": "function_call_output",
            "call_id": "orphan_after_compact",
            "output": "SECRET_COMPACT_CANARY_1122"
        }));

        // Case A: rollback to last healthy snapshot
        let rolled = validate_and_repair_history_snapshot(&corrupted_after_compact, Some(&healthy));
        assert!(!rolled.valid);
        assert_eq!(rolled.action, "rolled_back");
        assert_eq!(rolled.items.len(), 2);
        assert!(!serde_json::to_string(&rolled.items_meta)
            .unwrap()
            .contains("SECRET_COMPACT_CANARY_1122"));

        // Case B: no healthy snapshot -> safe repair strips orphan & preserves valid pair
        let repaired = validate_and_repair_history_snapshot(&corrupted_after_compact, None);
        assert!(!repaired.valid);
        assert_eq!(repaired.action, "repaired");
        assert_eq!(repaired.items.len(), 2);

        // Case C: real Codex JSONL file scan + backup + repair + clean handoff
        let dir = tempdir().unwrap();
        let sess_path = dir.path().join("rollout-test.jsonl");
        let lines = vec![
            json!({ "type": "session_meta", "payload": { "id": "t1" } }).to_string(),
            json!({ "type": "response_item", "payload": { "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "Fix auth bug" }] } }).to_string(),
            json!({ "type": "response_item", "payload": { "type": "function_call", "call_id": "good1", "name": "read", "arguments": "{}" } }).to_string(),
            json!({ "type": "response_item", "payload": { "type": "function_call_output", "call_id": "good1", "output": "ok" } }).to_string(),
            json!({ "type": "response_item", "payload": { "type": "function_call_output", "name": "ide_context", "output": "SECRET_IDE_CANARY_3344" } }).to_string(),
            json!({ "type": "response_item", "payload": { "type": "function_call_output", "call_id": "orphan_xyz", "output": "SECRET_ORPHAN_CANARY_5566" } }).to_string(),
        ];
        std::fs::write(&sess_path, lines.join("\n") + "\n").unwrap();

        let scanned = scan_codex_sessions_integrity_at(dir.path());
        assert_eq!(scanned.len(), 1);
        assert_eq!(scanned[0].injection_without_call_id, 1);
        assert_eq!(scanned[0].orphan_or_invalid_outputs, 1);
        assert_eq!(scanned[0].healthy_paired_outputs, 1);

        let handoff = build_clean_codex_handoff(Some(&sess_path.to_string_lossy()));
        assert_eq!(handoff.kept_turns, 1);
        assert_eq!(handoff.skipped_corrupt_items, 1);

        let rep = repair_codex_single_or_dir(&sess_path).unwrap();
        assert_eq!(rep.repaired_files, 1);
        assert_eq!(rep.converted_injections, 1);
        assert_eq!(rep.removed_orphans, 1);
        assert_eq!(rep.remaining_violations, 0);
        assert_eq!(rep.backup_paths.len(), 1);
        assert!(Path::new(&rep.backup_paths[0]).exists());
        assert!(scan_codex_sessions_integrity_at(dir.path()).is_empty());

        let rep_meta_str = serde_json::to_string(&rep.items_meta).unwrap();
        assert!(!rep_meta_str.contains("SECRET_IDE_CANARY_3344"));
        assert!(!rep_meta_str.contains("SECRET_ORPHAN_CANARY_5566"));
    }

    #[test]
    fn classifies_400_missing_call_id_and_model_not_found_as_no_retry_breaker() {
        let c1 = classify_protocol_error(
            400,
            "gpt-6.3-astra",
            r#"{"error":{"type":"invalid_request_error","message":"function_call_output requires call_id on HTTP requests; continuation via previous_response_id is only supported on Responses WebSocket v2"}}"#,
        );
        assert!(c1.should_circuit_break);
        assert!(!c1.retry_allowed);
        assert_eq!(c1.error_kind, "missing_call_id");
        assert!(c1.title_zh.contains("已停止自动重试"));

        let c2 = classify_protocol_error(
            400,
            "GPT-6.3-Astra",
            r#"{"error":{"type":"invalid_request_error","code":"model_not_found","message":"The model `GPT-6.3-Astra` does not exist"}}"#,
        );
        assert!(c2.should_circuit_break);
        assert!(!c2.retry_allowed);
        assert_eq!(c2.error_kind, "model_not_found");
    }
}
