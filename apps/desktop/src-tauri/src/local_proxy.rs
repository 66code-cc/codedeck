use crate::account_vault::{AccountVault, CODEDECK_UA};
use crate::agent_registry::{apply_agent_config, restore_config_snapshot, translate_http_error};
use crate::db::{Database, ProxyLogRow, RoutingRuleRow};
use axum::body::Body;
use axum::extract::{Path as AxumPath, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get};
use axum::{Json, Router};
use chrono::Utc;
use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyBudgetConfig {
    pub daily_warn_yuan: f64,
    pub daily_hard_limit_yuan: f64,
    pub session_hard_limit_yuan: f64,
    pub hard_stop_action: String, // "pause-confirm" | "downgrade-lite" | "warn-only"
    pub lite_fallback_model: String,
}

impl Default for ProxyBudgetConfig {
    fn default() -> Self {
        Self {
            daily_warn_yuan: 20.0,
            daily_hard_limit_yuan: 50.0,
            session_hard_limit_yuan: 15.0,
            hard_stop_action: "pause-confirm".into(),
            lite_fallback_model: "claude-sonnet-5-轻享".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRouteBinding {
    pub token: String,
    pub agent_id: String,
    pub provider_id: String,
    pub base_url: String,
    pub api_key: String,
    pub default_model: Option<String>,
    pub routing_enabled: bool,
    pub session_spend_yuan: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyStatusView {
    pub running: bool,
    pub port: u16,
    pub base_url: String,
    pub global_takeover_enabled: bool,
    pub today_spend_yuan: f64,
    pub today_requests: i64,
    pub today_saved_yuan: f64,
    pub active_sessions: usize,
    pub budget_paused: bool,
}

struct ProviderCircuit {
    consecutive_failures: u32,
    cooldown_until: i64,
}

pub struct LocalProxyState {
    pub db: Arc<Database>,
    pub vault: Arc<AccountVault>,
    pub port: Mutex<u16>,
    pub running: Mutex<bool>,
    pub global_takeover: Mutex<bool>,
    pub global_restore_snapshots: Mutex<Vec<String>>,
    pub sessions: Mutex<HashMap<String, SessionRouteBinding>>,
    pub budget: Mutex<ProxyBudgetConfig>,
    pub budget_paused: Mutex<bool>,
    pub today_saved_yuan: Mutex<f64>,
    circuits: Mutex<HashMap<String, ProviderCircuit>>,
}

impl LocalProxyState {
    pub fn new(db: Arc<Database>, vault: Arc<AccountVault>) -> Self {
        let saved_budget = db
            .get_setting("proxy_budget_config")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str::<ProxyBudgetConfig>(&s).ok())
            .unwrap_or_default();

        Self {
            db,
            vault,
            port: Mutex::new(16660),
            running: Mutex::new(false),
            global_takeover: Mutex::new(false),
            global_restore_snapshots: Mutex::new(Vec::new()),
            sessions: Mutex::new(HashMap::new()),
            budget: Mutex::new(saved_budget),
            budget_paused: Mutex::new(false),
            today_saved_yuan: Mutex::new(0.0),
            circuits: Mutex::new(HashMap::new()),
        }
    }

    pub fn register_session(&self, mut binding: SessionRouteBinding) -> SessionRouteBinding {
        if binding.token.is_empty() {
            binding.token = Uuid::new_v4().to_string().replace('-', "");
        }
        if let Ok(mut map) = self.sessions.lock() {
            map.insert(binding.token.clone(), binding.clone());
        }
        binding
    }

    pub fn unregister_session(&self, token: &str) {
        if let Ok(mut map) = self.sessions.lock() {
            map.remove(token);
        }
    }

    pub fn status(&self) -> ProxyStatusView {
        let port = *self.port.lock().unwrap();
        let running = *self.running.lock().unwrap();
        let global_takeover_enabled = *self.global_takeover.lock().unwrap();
        let (today_spend_yuan, today_requests) = self.db.today_proxy_totals().unwrap_or((0.0, 0));
        let today_saved_yuan = *self.today_saved_yuan.lock().unwrap();
        let active_sessions = self.sessions.lock().map(|m| m.len()).unwrap_or(0);
        let budget_paused = *self.budget_paused.lock().unwrap();

        ProxyStatusView {
            running,
            port,
            base_url: format!("http://127.0.0.1:{port}"),
            global_takeover_enabled,
            today_spend_yuan,
            today_requests,
            today_saved_yuan,
            active_sessions,
            budget_paused,
        }
    }

    pub fn update_budget(&self, cfg: ProxyBudgetConfig) -> Result<(), String> {
        let serialized = serde_json::to_string(&cfg).map_err(|e| e.to_string())?;
        self.db.set_setting("proxy_budget_config", &serialized)?;
        *self.budget.lock().unwrap() = cfg;
        Ok(())
    }

    pub fn resume_budget_pause(&self) {
        *self.budget_paused.lock().unwrap() = false;
    }

    /// Toggles global proxy takeover for core CLI agents while saving snapshots for guaranteed restore on exit.
    pub fn set_global_takeover(
        &self,
        enabled: bool,
        agent_ids: &[String],
    ) -> Result<ProxyStatusView, String> {
        if enabled {
            let port = *self.port.lock().unwrap();
            let proxy_base = format!("http://127.0.0.1:{port}");
            let mut snap_ids = Vec::new();
            for aid in agent_ids {
                if let Ok(res) = apply_agent_config(
                    &self.db,
                    aid,
                    &proxy_base,
                    "codedeck-local-proxy",
                    None,
                    "global-proxy-takeover",
                ) {
                    snap_ids.push(res.snapshot.id);
                }
            }
            *self.global_restore_snapshots.lock().unwrap() = snap_ids.clone();
            let _ = self.db.set_setting(
                "global_proxy_restore_snapshots",
                &serde_json::to_string(&snap_ids).unwrap_or_else(|_| "[]".into()),
            );
            *self.global_takeover.lock().unwrap() = true;
        } else {
            self.restore_direct_on_exit();
        }
        Ok(self.status())
    }

    /// Restores direct configs safely on exit or recovery so users NEVER lose CLI connectivity.
    pub fn restore_direct_on_exit(&self) {
        let mut ids = self
            .global_restore_snapshots
            .lock()
            .map(|mut v| std::mem::take(&mut *v))
            .unwrap_or_default();

        if ids.is_empty() {
            if let Ok(Some(raw)) = self.db.get_setting("global_proxy_restore_snapshots") {
                ids = serde_json::from_str(&raw).unwrap_or_default();
            }
        }

        for snap_id in ids {
            let _ = restore_config_snapshot(&self.db, &snap_id);
        }
        let _ = self.db.set_setting("global_proxy_restore_snapshots", "[]");
        if let Ok(mut g) = self.global_takeover.lock() {
            *g = false;
        }
    }

    fn is_circuit_open(&self, provider_id: &str) -> bool {
        let now = Utc::now().timestamp();
        self.circuits
            .lock()
            .ok()
            .and_then(|m| m.get(provider_id).map(|c| c.cooldown_until > now))
            .unwrap_or(false)
    }

    fn record_failure(&self, provider_id: &str) {
        if let Ok(mut m) = self.circuits.lock() {
            let entry = m.entry(provider_id.to_string()).or_insert(ProviderCircuit {
                consecutive_failures: 0,
                cooldown_until: 0,
            });
            entry.consecutive_failures += 1;
            if entry.consecutive_failures >= 3 {
                entry.cooldown_until = Utc::now().timestamp() + 60;
            }
        }
    }

    fn record_success(&self, provider_id: &str) {
        if let Ok(mut m) = self.circuits.lock() {
            m.remove(provider_id);
        }
    }
}

pub async fn start_local_proxy(state: Arc<LocalProxyState>) -> Result<u16, String> {
    // Recover any stale global takeover snapshots from an unclean previous exit
    state.restore_direct_on_exit();

    let preferred_port = *state.port.lock().unwrap();
    let listener = match TcpListener::bind(("127.0.0.1", preferred_port)).await {
        Ok(l) => l,
        Err(_) => TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|e| format!("bind local proxy: {e}"))?,
    };
    let actual_port = listener.local_addr().map_err(|e| e.to_string())?.port();
    *state.port.lock().unwrap() = actual_port;
    *state.running.lock().unwrap() = true;

    let router = build_proxy_router(Arc::clone(&state));
    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });

    Ok(actual_port)
}

pub fn build_proxy_router(state: Arc<LocalProxyState>) -> Router {
    Router::new()
        .route("/health", get(handle_health))
        .route("/s/{session_token}/{*rest}", any(handle_session_proxy))
        .route("/{*rest}", any(handle_global_proxy))
        .with_state(state)
}

async fn handle_health(State(state): State<Arc<LocalProxyState>>) -> Json<ProxyStatusView> {
    Json(state.status())
}

async fn handle_session_proxy(
    State(state): State<Arc<LocalProxyState>>,
    AxumPath((session_token, rest)): AxumPath<(String, String)>,
    method: Method,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let binding = state
        .sessions
        .lock()
        .ok()
        .and_then(|m| m.get(&session_token).cloned());
    proxy_forward(state, binding, Some(session_token), &rest, method, headers, body).await
}

async fn handle_global_proxy(
    State(state): State<Arc<LocalProxyState>>,
    AxumPath(rest): AxumPath<String>,
    method: Method,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    proxy_forward(state, None, None, &rest, method, headers, body).await
}

async fn proxy_forward(
    state: Arc<LocalProxyState>,
    binding: Option<SessionRouteBinding>,
    session_token: Option<String>,
    rest_path: &str,
    method: Method,
    incoming_headers: HeaderMap,
    body_bytes: axum::body::Bytes,
) -> Response {
    let started = std::time::Instant::now();
    let agent_id = binding
        .as_ref()
        .map(|b| b.agent_id.clone())
        .unwrap_or_else(|| "global".into());

    // Budget circuit breaker check
    let budget = state.budget.lock().unwrap().clone();
    let (today_spend, _) = state.db.today_proxy_totals().unwrap_or((0.0, 0));
    let session_spend = binding.as_ref().map(|b| b.session_spend_yuan).unwrap_or(0.0);
    let mut force_lite = false;

    if *state.budget_paused.lock().unwrap()
        || (budget.daily_hard_limit_yuan > 0.0 && today_spend >= budget.daily_hard_limit_yuan)
        || (budget.session_hard_limit_yuan > 0.0 && session_spend >= budget.session_hard_limit_yuan)
    {
        match budget.hard_stop_action.as_str() {
            "pause-confirm" => {
                *state.budget_paused.lock().unwrap() = true;
                return (
                    StatusCode::PAYMENT_REQUIRED,
                    Json(json!({
                        "error": {
                            "type": "budget_circuit_breaker",
                            "message": format!("CodeDeck 预算熔断已触发（今日已用 ¥{:.2} / 限额 ¥{:.2}），请在 CodeDeck 路由页确认恢复或切换轻享档。", today_spend, budget.daily_hard_limit_yuan)
                        }
                    })),
                )
                    .into_response();
            }
            "downgrade-lite" => {
                force_lite = true;
            }
            _ => {}
        }
    }

    // Resolve upstream provider (with health-aware failover)
    let (provider_id, upstream_base, upstream_key) = resolve_upstream(&state, binding.as_ref());
    if upstream_key.is_empty() {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({
                "error": {
                    "type": "missing_api_key",
                    "message": "CodeDeck 本地代理尚未绑定可用 API Key，请先在 66code 账户页登录选 Key 或配置 BYOK 供应商。"
                }
            })),
        )
            .into_response();
    }

    // Parse & optionally rewrite model via smart tier-saving router
    let mut requested_model = String::new();
    let mut routed_model = String::new();
    let mut route_reason = "direct".to_string();
    let mut est_savings_pct = 0.0f64;
    let mut forward_body = body_bytes.to_vec();

    if !body_bytes.is_empty() {
        if let Ok(mut json_val) = serde_json::from_slice::<Value>(&body_bytes) {
            if let Some(m) = json_val.get("model").and_then(|v| v.as_str()) {
                requested_model = m.to_string();
                routed_model = m.to_string();

                let routing_on = binding.as_ref().map(|b| b.routing_enabled).unwrap_or(true);
                if force_lite {
                    routed_model = budget.lite_fallback_model.clone();
                    route_reason = "budget-downgrade-lite".into();
                    est_savings_pct = 70.0;
                } else if routing_on {
                    let rules = state.db.list_routing_rules().unwrap_or_default();
                    let intent = classify_request_intent(&json_val, &requested_model);
                    if let Some(rule) = match_routing_rule(&rules, &intent, &requested_model) {
                        routed_model = rule.target_model.clone();
                        route_reason = format!("rule:{}", rule.match_intent);
                        est_savings_pct = rule.estimated_savings_pct;
                    }
                }

                if routed_model != requested_model {
                    json_val["model"] = Value::String(routed_model.clone());
                    if let Ok(rewritten) = serde_json::to_vec(&json_val) {
                        forward_body = rewritten;
                    }
                }
            }
        }
    }

    // Build target upstream URL (cleanly avoid /v1/v1)
    let clean_base = upstream_base.trim_end_matches('/').trim_end_matches("/v1");
    let clean_rest = rest_path.trim_start_matches('/');
    let target_url = format!("{clean_base}/{clean_rest}");

    let mut req_builder = state.vault.http.request(method.clone(), &target_url);
    req_builder = req_builder.header("User-Agent", CODEDECK_UA);

    // Forward safe client headers except host / content-length / auth
    for (name, value) in &incoming_headers {
        let lower = name.as_str().to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "host" | "content-length" | "authorization" | "x-api-key" | "user-agent" | "connection"
        ) {
            continue;
        }
        req_builder = req_builder.header(name, value);
    }

    // Attach both Anthropic & Bearer auth headers so both protocols succeed seamlessly
    req_builder = req_builder.header("Authorization", format!("Bearer {upstream_key}"));
    req_builder = req_builder.header("x-api-key", &upstream_key);

    if !forward_body.is_empty() {
        req_builder = req_builder.body(forward_body.clone());
    }

    let upstream_resp = match req_builder.send().await {
        Ok(r) => r,
        Err(e) => {
            state.record_failure(&provider_id);
            let _ = state.db.insert_proxy_log(&ProxyLogRow {
                id: Uuid::new_v4().to_string(),
                ts: Utc::now().timestamp(),
                session_token,
                agent_id,
                requested_model,
                routed_model,
                provider_id,
                status_code: 502,
                ttft_ms: started.elapsed().as_millis() as i64,
                duration_ms: started.elapsed().as_millis() as i64,
                input_tokens: 0,
                output_tokens: 0,
                estimated_cost_yuan: 0.0,
                route_reason,
                error_hint: Some(format!("上游网络错误: {e}")),
            });
            return (
                StatusCode::BAD_GATEWAY,
                Json(json!({ "error": { "message": format!("CodeDeck 上游连接异常: {e}") } })),
            )
                .into_response();
        }
    };

    let status_u16 = upstream_resp.status().as_u16();
    let ttft_ms = started.elapsed().as_millis() as i64;

    // Special 66code resilience: fallback count_tokens 404 locally!
    if status_u16 == 404 && clean_rest.contains("count_tokens") {
        let est_tokens = estimate_tokens_rough(&forward_body);
        let _ = state.db.insert_proxy_log(&ProxyLogRow {
            id: Uuid::new_v4().to_string(),
            ts: Utc::now().timestamp(),
            session_token,
            agent_id,
            requested_model,
            routed_model,
            provider_id,
            status_code: 200,
            ttft_ms,
            duration_ms: ttft_ms,
            input_tokens: est_tokens,
            output_tokens: 0,
            estimated_cost_yuan: 0.0,
            route_reason: "local-count-tokens-fallback".into(),
            error_hint: None,
        });
        return (StatusCode::OK, Json(json!({ "input_tokens": est_tokens }))).into_response();
    }

    if status_u16 >= 500 {
        state.record_failure(&provider_id);
    } else if (200..400).contains(&status_u16) {
        state.record_success(&provider_id);
    }

    // Estimate rough token cost for real-time dashboard & circuit breaker
    let est_in = estimate_tokens_rough(&forward_body);
    let est_cost = estimate_request_cost_yuan(&routed_model, est_in, 200);
    if est_savings_pct > 0.0 {
        let saved = est_cost * (est_savings_pct / (100.0 - est_savings_pct).max(10.0));
        if let Ok(mut s) = state.today_saved_yuan.lock() {
            *s += saved;
        }
    }
    if let Some(ref tok) = session_token {
        if let Ok(mut map) = state.sessions.lock() {
            if let Some(b) = map.get_mut(tok) {
                b.session_spend_yuan += est_cost;
            }
        }
    }

    let is_error = status_u16 >= 400;
    let resp_headers = upstream_resp.headers().clone();

    if is_error {
        let err_text = upstream_resp.text().await.unwrap_or_default();
        let hint = translate_http_error(status_u16, &routed_model, &err_text);
        let _ = state.db.insert_proxy_log(&ProxyLogRow {
            id: Uuid::new_v4().to_string(),
            ts: Utc::now().timestamp(),
            session_token,
            agent_id,
            requested_model,
            routed_model,
            provider_id,
            status_code: status_u16 as i32,
            ttft_ms,
            duration_ms: started.elapsed().as_millis() as i64,
            input_tokens: est_in,
            output_tokens: 0,
            estimated_cost_yuan: 0.0,
            route_reason,
            error_hint: Some(hint.clone()),
        });
        let mut resp = Response::builder()
            .status(StatusCode::from_u16(status_u16).unwrap_or(StatusCode::BAD_GATEWAY));
        if let Some(ct) = resp_headers.get("content-type") {
            resp = resp.header("content-type", ct);
        }
        if let Ok(hv) = HeaderValue::from_str(&urlencoding::encode(&hint)) {
            resp = resp.header(HeaderName::from_static("x-codedeck-hint"), hv);
        }
        return resp
            .body(Body::from(err_text))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    let _ = state.db.insert_proxy_log(&ProxyLogRow {
        id: Uuid::new_v4().to_string(),
        ts: Utc::now().timestamp(),
        session_token,
        agent_id,
        requested_model,
        routed_model: routed_model.clone(),
        provider_id,
        status_code: status_u16 as i32,
        ttft_ms,
        duration_ms: ttft_ms,
        input_tokens: est_in,
        output_tokens: 0,
        estimated_cost_yuan: est_cost,
        route_reason: route_reason.clone(),
        error_hint: None,
    });

    // Zero-buffer streaming passthrough for SSE / chunked responses
    let stream = upstream_resp
        .bytes_stream()
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e));
    let mut builder = Response::builder()
        .status(StatusCode::from_u16(status_u16).unwrap_or(StatusCode::OK));
    for (k, v) in &resp_headers {
        let lower = k.as_str().to_ascii_lowercase();
        if matches!(lower.as_str(), "transfer-encoding" | "connection" | "content-length") {
            continue;
        }
        builder = builder.header(k, v);
    }
    if let Ok(hv) = HeaderValue::from_str(&routed_model) {
        builder = builder.header(HeaderName::from_static("x-codedeck-routed-model"), hv);
    }
    builder
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn resolve_upstream(
    state: &LocalProxyState,
    binding: Option<&SessionRouteBinding>,
) -> (String, String, String) {
    if let Some(b) = binding {
        if !state.is_circuit_open(&b.provider_id) && !b.api_key.is_empty() {
            return (b.provider_id.clone(), b.base_url.clone(), b.api_key.clone());
        }
    }

    let providers = state.db.list_providers().unwrap_or_default();
    for p in providers.into_iter().filter(|p| p.enabled) {
        if state.is_circuit_open(&p.id) {
            continue;
        }
        if let Some(key) = state.vault.resolve_provider_key(&state.db, &p.id) {
            if !key.is_empty() {
                return (p.id, p.base_url, key);
            }
        }
    }

    // Last resort: use binding even if circuit was cooling down
    if let Some(b) = binding {
        return (b.provider_id.clone(), b.base_url.clone(), b.api_key.clone());
    }
    ("66code-official".into(), "https://api.66code.cc".into(), String::new())
}

pub fn classify_request_intent(body: &Value, model: &str) -> String {
    let raw = body.to_string().to_ascii_lowercase();
    if raw.contains("summarize the conversation")
        || raw.contains("compact")
        || raw.contains("conversation summary")
    {
        return "compact".into();
    }
    if raw.contains("subagent")
        || raw.contains("explore agent")
        || raw.contains("file search")
        || body.get("max_tokens").and_then(|v| v.as_u64()).unwrap_or(4096) <= 512
    {
        return "subagent".into();
    }
    if model.to_ascii_lowercase().contains("haiku") || model.to_ascii_lowercase().contains("mini") {
        return "fast".into();
    }
    "default".into()
}

pub fn match_routing_rule<'a>(
    rules: &'a [RoutingRuleRow],
    intent: &str,
    model: &str,
) -> Option<&'a RoutingRuleRow> {
    for r in rules.iter().filter(|r| r.enabled) {
        let intent_ok = r.match_intent == "model-alias" || r.match_intent == intent;
        if intent_ok && wildcard_match(&r.source_pattern, model) {
            return Some(r);
        }
    }
    None
}

fn wildcard_match(pattern: &str, text: &str) -> bool {
    if pattern == "*" {
        return true;
    }
    if let Some(prefix) = pattern.strip_suffix('*') {
        return text.starts_with(prefix);
    }
    pattern == text
}

fn estimate_tokens_rough(body: &[u8]) -> i64 {
    ((body.len() as f64) / 3.6).ceil().max(1.0) as i64
}

fn estimate_request_cost_yuan(model: &str, input_tokens: i64, output_tokens: i64) -> f64 {
    let m = model.to_ascii_lowercase();
    let (in_per_m, out_per_m) = if m.contains("轻享") {
        (0.8, 4.0)
    } else if m.contains("opus") {
        (7.2, 36.0)
    } else if m.contains("sonnet") {
        (3.6, 18.0)
    } else if m.contains("deepseek") || m.contains("terra") {
        (0.3, 1.5)
    } else {
        (1.0, 4.0)
    };
    (input_tokens as f64 / 1_000_000.0) * in_per_m + (output_tokens as f64 / 1_000_000.0) * out_per_m
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[tokio::test]
    async fn local_proxy_rewrites_models_and_handles_count_tokens_404() {
        // Spin up a mock upstream server
        let mock_app = Router::new()
            .route(
                "/v1/messages",
                axum::routing::post(|headers: HeaderMap, body: axum::body::Bytes| async move {
                    let ua = headers
                        .get("user-agent")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    assert!(ua.contains("CodeDeck/"));
                    let v: Value = serde_json::from_slice(&body).unwrap();
                    Json(json!({ "echo_model": v["model"], "ok": true }))
                }),
            )
            .route(
                "/v1/messages/count_tokens",
                axum::routing::post(|| async { StatusCode::NOT_FOUND }),
            );

        let mock_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mock_port = mock_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(mock_listener, mock_app).await;
        });

        let dir = tempdir().unwrap();
        let db = Arc::new(Database::open_at(&dir.path().join("proxy.db")).unwrap());
        let vault = Arc::new(AccountVault::new().unwrap());
        let state = Arc::new(LocalProxyState::new(db, vault));

        let binding = state.register_session(SessionRouteBinding {
            token: "testsession".into(),
            agent_id: "claude-code".into(),
            provider_id: "mock".into(),
            base_url: format!("http://127.0.0.1:{mock_port}"),
            api_key: "sk-mock".into(),
            default_model: Some("claude-sonnet-5-5".into()),
            routing_enabled: true,
            session_spend_yuan: 0.0,
        });

        let proxy_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        let router = build_proxy_router(Arc::clone(&state));
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, router).await;
        });

        let client = reqwest::Client::new();

        // 1. Test subagent auto-route to -轻享
        let resp: Value = client
            .post(format!("http://127.0.0.1:{proxy_port}/s/{}/v1/messages", binding.token))
            .json(&json!({
                "model": "claude-sonnet-5-5",
                "max_tokens": 256,
                "messages": [{"role": "user", "content": "quick file search"}]
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(resp["echo_model"], "claude-sonnet-5-轻享");

        // 2. Test count_tokens 404 local fallback
        let ct: Value = client
            .post(format!("http://127.0.0.1:{proxy_port}/s/{}/v1/messages/count_tokens", binding.token))
            .json(&json!({ "model": "claude-sonnet-5-5", "messages": [{"role":"user","content":"hello world"}] }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(ct["input_tokens"].as_i64().unwrap() > 0);
    }
}
