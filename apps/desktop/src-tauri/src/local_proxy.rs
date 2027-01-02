use crate::account_vault::{AccountVault, CODEDECK_UA};
use crate::agent_registry::{restore_config_snapshot, translate_http_error};
use crate::db::{Database, ProxyLogRow, RoutingRuleRow};
use crate::protocol_bridge::{
    anthropic_sse_to_openai_sse_stream, anthropic_to_openai_request, anthropic_to_openai_response,
    extract_usage_from_json, openai_sse_to_anthropic_sse_stream, openai_to_anthropic_request,
    openai_to_anthropic_response, parse_sse_lines_for_usage, TokenUsage,
};
use crate::responses_sanitizer::{
    classify_protocol_error, normalize_model_case, sanitize_responses_request,
    sanitize_user_agent, ProtocolDiagnosticEvent, SanitizedItemMeta,
};
use sha2::{Digest, Sha256};
use tauri::Emitter;
use axum::body::Body;
use axum::extract::{Path as AxumPath, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get};
use axum::{Json, Router};
use chrono::Utc;
use futures_util::StreamExt;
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
    #[serde(default)]
    pub session_bonus_yuan: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PausedSessionView {
    pub token: String,
    pub agent_id: String,
    pub spend_yuan: f64,
    pub effective_limit_yuan: f64,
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
    #[serde(default)]
    pub today_bonus_yuan: f64,
    #[serde(default)]
    pub paused_sessions: Vec<PausedSessionView>,
    #[serde(default)]
    pub takeover_warnings: Vec<String>,
}

struct ProviderCircuit {
    consecutive_failures: u32,
    cooldown_until: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DailyBonusRecord {
    pub date: String,
    pub yuan: f64,
}

fn today_local_date_str() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

pub struct LocalProxyState {
    pub db: Arc<Database>,
    pub vault: Arc<AccountVault>,
    pub port: Mutex<u16>,
    pub running: Mutex<bool>,
    pub global_takeover: Mutex<bool>,
    /// P0-3: Map `agent_id -> first_pre_takeover_snapshot_id` so repeated enable NEVER overwrites original backup!
    pub global_restore_snapshots: Mutex<HashMap<String, String>>,
    pub takeover_warnings: Mutex<Vec<String>>,
    pub sessions: Mutex<HashMap<String, SessionRouteBinding>>,
    pub budget: Mutex<ProxyBudgetConfig>,
    pub budget_paused: Mutex<bool>,
    /// P1-4: Date-scoped temporary daily budget bonus (expires automatically next day without mutating permanent limit!)
    pub daily_bonus: Mutex<DailyBonusRecord>,
    pub today_saved_yuan: Mutex<f64>,
    /// Live per-1M token prices in CNY: model_lowercase -> (input_yuan_per_1m, output_yuan_per_1m)
    pub pricing_cache: Mutex<HashMap<String, (f64, f64)>>,
    /// Dedicated streaming HTTP client (connect timeout only; NO 30s total cap so long reasoning streams succeed!)
    pub stream_http: reqwest::Client,
    /// Canonical model casing table per provider from `/v1/models`: provider_id -> (lower -> exact canonical)
    pub canonical_models: Mutex<HashMap<String, HashMap<String, String>>>,
    /// Per-route last successful request payload metadata: route_key -> (body_bytes, ts_sec)
    last_ok_request_meta: Mutex<HashMap<String, (usize, i64)>>,
    /// Fatal 4xx breaker cache keyed by SHA-256 fingerprint (never stores raw request body!)
    fatal_4xx_breakers: Mutex<HashMap<String, (u16, String, String, String, i64)>>,
    /// Optional Tauri handle for emitting real-time sanitized `protocol:incident` notifications
    pub app_handle: Mutex<Option<tauri::AppHandle>>,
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

        let saved_bonus = db
            .get_setting("proxy_daily_bonus_json")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str::<DailyBonusRecord>(&s).ok())
            .filter(|b| b.date == today_local_date_str())
            .unwrap_or_default();

        let stream_http = reqwest::Client::builder()
            .user_agent(CODEDECK_UA)
            .connect_timeout(std::time::Duration::from_secs(20))
            .build()
            .unwrap_or_else(|_| vault.http.clone());

        Self {
            db,
            vault,
            port: Mutex::new(16660),
            running: Mutex::new(false),
            global_takeover: Mutex::new(false),
            global_restore_snapshots: Mutex::new(HashMap::new()),
            takeover_warnings: Mutex::new(Vec::new()),
            sessions: Mutex::new(HashMap::new()),
            budget: Mutex::new(saved_budget),
            budget_paused: Mutex::new(false),
            daily_bonus: Mutex::new(saved_bonus),
            today_saved_yuan: Mutex::new(0.0),
            pricing_cache: Mutex::new(HashMap::new()),
            stream_http,
            canonical_models: Mutex::new(HashMap::new()),
            last_ok_request_meta: Mutex::new(HashMap::new()),
            fatal_4xx_breakers: Mutex::new(HashMap::new()),
            app_handle: Mutex::new(None),
            circuits: Mutex::new(HashMap::new()),
        }
    }

    pub fn attach_app_handle(&self, handle: tauri::AppHandle) {
        if let Ok(mut g) = self.app_handle.lock() {
            *g = Some(handle);
        }
    }

    pub fn set_canonical_models(&self, provider_id: &str, ids: &[String]) {
        if ids.is_empty() {
            return;
        }
        let mut map = HashMap::with_capacity(ids.len());
        for raw in ids {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                map.insert(trimmed.to_ascii_lowercase(), trimmed.to_string());
            }
        }
        if !map.is_empty() {
            if let Ok(mut guard) = self.canonical_models.lock() {
                guard.insert(provider_id.to_string(), map);
            }
        }
    }

    pub fn get_canonical_models_for(&self, provider_id: &str) -> HashMap<String, String> {
        self.canonical_models
            .lock()
            .ok()
            .and_then(|m| m.get(provider_id).cloned())
            .unwrap_or_default()
    }

    pub async fn refresh_canonical_models(
        &self,
        provider_id: &str,
        base_url: &str,
        api_key: &str,
        api_format: Option<&str>,
    ) {
        if api_key.trim().is_empty() {
            return;
        }
        if let Ok(probed) = crate::model_catalog::probe_provider_models(
            &self.vault.http,
            base_url,
            api_key,
            api_format,
            true,
        )
        .await
        {
            let ids: Vec<String> = probed.into_iter().map(|m| m.id).collect();
            self.set_canonical_models(provider_id, &ids);
        }
    }

    pub fn clear_fatal_4xx_breakers(&self) {
        if let Ok(mut g) = self.fatal_4xx_breakers.lock() {
            g.clear();
        }
    }

    pub fn record_protocol_event(&self, ev: ProtocolDiagnosticEvent) {
        let _ = self.db.insert_protocol_diagnostic(&ev);
        if let Ok(handle_opt) = self.app_handle.lock() {
            if let Some(ref handle) = *handle_opt {
                let _ = handle.emit("protocol:incident", &ev);
            }
        }
    }

    pub fn emit_usage_updated(&self) {
        if let Ok(handle_opt) = self.app_handle.lock() {
            if let Some(ref handle) = *handle_opt {
                let _ = handle.emit(
                    "proxy:usage-updated",
                    json!({ "ts": Utc::now().timestamp() }),
                );
            }
        }
    }

    fn is_just_compacted(&self, route_key: &str, body_bytes: usize, intent: &str) -> bool {
        if intent == "compact" {
            return true;
        }
        let now = Utc::now().timestamp();
        self.last_ok_request_meta
            .lock()
            .ok()
            .and_then(|m| m.get(route_key).copied())
            .is_some_and(|(prev_bytes, prev_ts)| {
                prev_bytes >= 100_000
                    && (now - prev_ts).abs() <= 30
                    && body_bytes > 0
                    && body_bytes.saturating_mul(100) <= prev_bytes.saturating_mul(60)
            })
    }

    fn record_ok_request_size(&self, route_key: &str, body_bytes: usize) {
        if body_bytes == 0 {
            return;
        }
        if let Ok(mut m) = self.last_ok_request_meta.lock() {
            m.insert(route_key.to_string(), (body_bytes, Utc::now().timestamp()));
        }
    }

    /// Warm up local model pricing table from live 66code public pricing API for accurate ¥ cost tracking.
    pub async fn refresh_pricing_cache(&self) {
        let Ok(val) = self
            .vault
            .api_request(&self.db, reqwest::Method::GET, "/pricing/models", None, false)
            .await
        else {
            return;
        };
        let Some(models) = val.get("models").and_then(|v| v.as_array()) else {
            return;
        };
        let mut next = HashMap::new();
        for m in models {
            let Some(name) = m.get("model").and_then(|v| v.as_str()) else {
                continue;
            };
            let inp = m.get("input_price").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let outp = m.get("output_price").and_then(|v| v.as_f64()).unwrap_or(0.0);
            if inp > 0.0 || outp > 0.0 {
                next.insert(name.to_ascii_lowercase(), (inp, outp));
            }
        }
        if !next.is_empty() {
            if let Ok(mut guard) = self.pricing_cache.lock() {
                *guard = next;
            }
        }
    }

    pub fn calculate_cost_yuan(
        &self,
        model: &str,
        input_tokens: i64,
        output_tokens: i64,
        cache_read_tokens: i64,
    ) -> f64 {
        let key = model.to_ascii_lowercase();
        let cached_price = self
            .pricing_cache
            .lock()
            .ok()
            .and_then(|m| m.get(&key).copied());

        let (in_per_m, out_per_m) = cached_price.unwrap_or_else(|| {
            if key.contains("轻享") {
                (0.8, 4.0)
            } else if key.contains("opus") {
                (7.2, 36.0)
            } else if key.contains("sonnet") {
                (3.6, 18.0)
            } else if key.contains("deepseek") || key.contains("terra") || key.contains("flash") {
                (0.3, 1.5)
            } else if key.contains("gpt") || key.contains("codex") {
                (2.5, 10.0)
            } else {
                (1.2, 4.8)
            }
        });

        let billable_in = (input_tokens - cache_read_tokens).max(0) as f64;
        let cached_in = cache_read_tokens.max(0) as f64;
        (billable_in / 1_000_000.0) * in_per_m
            + (cached_in / 1_000_000.0) * (in_per_m * 0.1)
            + (output_tokens.max(0) as f64 / 1_000_000.0) * out_per_m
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

    pub fn invalidate_provider_sessions(&self, provider_id: &str) {
        if let Ok(mut map) = self.sessions.lock() {
            map.retain(|_, b| b.provider_id != provider_id);
        }
    }

    pub fn current_today_bonus(&self) -> f64 {
        let today = today_local_date_str();
        let b = self.daily_bonus.lock().unwrap();
        if b.date == today {
            b.yuan
        } else {
            0.0
        }
    }

    pub fn status(&self) -> ProxyStatusView {
        let port = *self.port.lock().unwrap();
        let running = *self.running.lock().unwrap();
        let global_takeover_enabled = *self.global_takeover.lock().unwrap();
        let (today_spend_yuan, today_requests) = self.db.today_proxy_totals().unwrap_or((0.0, 0));
        let today_saved_yuan = *self.today_saved_yuan.lock().unwrap();
        let budget = self.budget.lock().unwrap().clone();
        let today_bonus_yuan = self.current_today_bonus();
        let effective_daily_limit = if budget.daily_hard_limit_yuan > 0.0 {
            budget.daily_hard_limit_yuan + today_bonus_yuan
        } else {
            0.0
        };
        let budget_paused = *self.budget_paused.lock().unwrap()
            || (effective_daily_limit > 0.0 && today_spend_yuan >= effective_daily_limit);

        let (active_sessions, paused_sessions) = match self.sessions.lock() {
            Ok(map) => {
                let mut paused = Vec::new();
                for b in map.values() {
                    if budget.session_hard_limit_yuan > 0.0 {
                        let eff_lim = budget.session_hard_limit_yuan + b.session_bonus_yuan;
                        if b.session_spend_yuan >= eff_lim {
                            paused.push(PausedSessionView {
                                token: b.token.clone(),
                                agent_id: b.agent_id.clone(),
                                spend_yuan: b.session_spend_yuan,
                                effective_limit_yuan: eff_lim,
                            });
                        }
                    }
                }
                (map.len(), paused)
            }
            Err(_) => (0, Vec::new()),
        };
        let takeover_warnings = self.takeover_warnings.lock().unwrap().clone();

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
            today_bonus_yuan,
            paused_sessions,
            takeover_warnings,
        }
    }

    pub fn update_budget(&self, cfg: ProxyBudgetConfig) -> Result<(), String> {
        let serialized = serde_json::to_string(&cfg).map_err(|e| e.to_string())?;
        self.db.set_setting("proxy_budget_config", &serialized)?;
        *self.budget.lock().unwrap() = cfg;
        Ok(())
    }

    /// P1-4 & P1-5: Temporary daily/session headroom that NEVER overwrites permanent `daily_hard_limit_yuan`
    /// and NEVER erases actual recorded session spend!
    pub fn resume_budget_pause(
        &self,
        extra_yuan: Option<f64>,
        session_token: Option<&str>,
    ) -> Result<ProxyBudgetConfig, String> {
        let bump = extra_yuan.filter(|v| *v > 0.0).unwrap_or(20.0);
        let cfg = self.budget.lock().unwrap().clone();

        if let Some(target_tok) = session_token.map(str::trim).filter(|s| !s.is_empty()) {
            if let Ok(mut map) = self.sessions.lock() {
                if let Some(b) = map.get_mut(target_tok) {
                    let needed = (b.session_spend_yuan - (cfg.session_hard_limit_yuan + b.session_bonus_yuan)).max(0.0);
                    b.session_bonus_yuan = ((b.session_bonus_yuan + needed + bump) * 100.0).round() / 100.0;
                }
            }
            return Ok(cfg);
        }

        // Global/daily resume: add date-scoped temporary bonus for today ONLY (permanent cfg unchanged!)
        *self.budget_paused.lock().unwrap() = false;
        let (today_spend, _) = self.db.today_proxy_totals().unwrap_or((0.0, 0));
        let today = today_local_date_str();
        {
            let mut bonus = self.daily_bonus.lock().unwrap();
            if bonus.date != today {
                bonus.date = today.clone();
                bonus.yuan = 0.0;
            }
            if cfg.daily_hard_limit_yuan > 0.0
                && today_spend >= (cfg.daily_hard_limit_yuan + bonus.yuan)
            {
                let needed = (today_spend - (cfg.daily_hard_limit_yuan + bonus.yuan)).max(0.0);
                bonus.yuan = ((bonus.yuan + needed + bump) * 100.0).round() / 100.0;
                let _ = self.db.set_setting(
                    "proxy_daily_bonus_json",
                    &serde_json::to_string(&*bonus).unwrap_or_default(),
                );
            }
        }

        // Also grant headroom to any currently tripped sessions without wiping their spend history
        if let Ok(mut map) = self.sessions.lock() {
            if cfg.session_hard_limit_yuan > 0.0 {
                for b in map.values_mut() {
                    let eff = cfg.session_hard_limit_yuan + b.session_bonus_yuan;
                    if b.session_spend_yuan >= eff {
                        let needed = (b.session_spend_yuan - eff).max(0.0);
                        b.session_bonus_yuan =
                            ((b.session_bonus_yuan + needed + bump) * 100.0).round() / 100.0;
                    }
                }
            }
        }

        Ok(cfg)
    }

    fn load_persisted_restore_map(&self) -> HashMap<String, String> {
        let mut map = self.global_restore_snapshots.lock().unwrap().clone();
        if map.is_empty() {
            if let Ok(Some(raw)) = self.db.get_setting("global_proxy_restore_snapshots") {
                if let Ok(parsed_map) = serde_json::from_str::<HashMap<String, String>>(&raw) {
                    map = parsed_map;
                } else if let Ok(legacy_vec) = serde_json::from_str::<Vec<String>>(&raw) {
                    for (idx, sid) in legacy_vec.into_iter().enumerate() {
                        map.insert(format!("legacy-{idx}"), sid);
                    }
                }
            }
        }
        map
    }

    pub fn set_global_takeover(
        &self,
        enabled: bool,
        agent_ids: &[String],
    ) -> Result<ProxyStatusView, String> {
        if enabled {
            let port = *self.port.lock().unwrap();
            let proxy_base = format!("http://127.0.0.1:{port}");
            let mut active_map = self.load_persisted_restore_map();
            let mut succeeded_count = active_map.len();
            let mut failed: Vec<String> = Vec::new();

            let active_scope = self
                .db
                .get_setting("active_provider_id")
                .ok()
                .flatten()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "66code-official".into());

            for aid in agent_ids {
                // P0-3: If this agent already has an active pre-takeover snapshot, NEVER overwrite it!
                if active_map.contains_key(aid) {
                    continue;
                }
                match crate::agent_registry::apply_agent_config_with_catalog(
                    &self.db,
                    aid,
                    &proxy_base,
                    "codedeck-local-proxy",
                    None,
                    "global-proxy-takeover",
                    Some(active_scope.as_str()),
                ) {
                    Ok(res) => {
                        active_map.insert(aid.clone(), res.snapshot.id);
                        succeeded_count += 1;
                    }
                    Err(e) => failed.push(format!("{aid}: {e}")),
                }
            }

            *self.takeover_warnings.lock().unwrap() = failed.clone();
            if active_map.is_empty() || succeeded_count == 0 {
                return Err(format!(
                    "未能接管任何工具配置：{}",
                    if failed.is_empty() {
                        "未指定工具".into()
                    } else {
                        failed.join("；")
                    }
                ));
            }
            *self.global_restore_snapshots.lock().unwrap() = active_map.clone();
            let _ = self.db.set_setting(
                "global_proxy_restore_snapshots",
                &serde_json::to_string(&active_map).unwrap_or_else(|_| "{}".into()),
            );
            *self.global_takeover.lock().unwrap() = true;
        } else {
            let remaining = self.restore_direct_on_exit();
            *self.takeover_warnings.lock().unwrap() = remaining.clone();
            if !remaining.is_empty() {
                return Err(format!(
                    "部分工具配置未能还原（请检查目录写入权限，将在下次启动重试）：{}",
                    remaining.join("；")
                ));
            }
        }
        Ok(self.status())
    }

    pub fn restore_direct_on_exit(&self) -> Vec<String> {
        let existing_map = self.load_persisted_restore_map();
        if let Ok(mut m) = self.global_restore_snapshots.lock() {
            m.clear();
        }

        let mut failed_map: HashMap<String, String> = HashMap::new();
        let mut failed_msgs = Vec::new();
        for (aid, snap_id) in existing_map {
            // External-config protection: if another tool (e.g. Cockpit Tools / CC Switch)
            // already switched Codex's `model_provider` away from CodeDeck, NEVER clobber
            // their config with an old whole-file snapshot — only clean CodeDeck residuals!
            if matches!(aid.as_str(), "codex" | "chatgpt-app") {
                let status = crate::agent_registry::inspect_codex_config_ownership(&self.db);
                if status.ownership == "external" {
                    let _ = crate::agent_registry::release_codex_takeover(&self.db, true);
                    continue;
                }
            }
            if let Err(e) = restore_config_snapshot(&self.db, &snap_id) {
                failed_map.insert(aid, snap_id);
                failed_msgs.push(e);
            }
        }

        if let Ok(mut pending) = self.global_restore_snapshots.lock() {
            *pending = failed_map.clone();
        }
        let _ = self.db.set_setting(
            "global_proxy_restore_snapshots",
            &serde_json::to_string(&failed_map).unwrap_or_else(|_| "{}".into()),
        );
        if let Ok(mut g) = self.global_takeover.lock() {
            *g = !failed_map.is_empty();
        }
        failed_msgs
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

    // Warm up live pricing table & canonical `/v1/models` casing map asynchronously
    let state_for_pricing = Arc::clone(&state);
    tokio::spawn(async move {
        state_for_pricing.refresh_pricing_cache().await;
        let (pid, _kind, fmt, base, key) = resolve_upstream(&state_for_pricing, None, None);
        if !key.is_empty() {
            let fmt_opt = if fmt != "auto" { Some(fmt.as_str()) } else { None };
            state_for_pricing
                .refresh_canonical_models(&pid, &base, &key, fmt_opt)
                .await;
        }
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BridgeMode {
    PassThrough,
    AnthropicToOpenAi,
    OpenAiToAnthropic,
}

fn decide_bridge_mode(rest_path: &str, provider_kind: &str, provider_api_format: &str) -> BridgeMode {
    let clean = rest_path.trim_start_matches('/');
    let is_anth_in = clean == "v1/messages" || clean == "messages";
    let is_oa_in = clean == "v1/chat/completions" || clean == "chat/completions";

    if is_anth_in {
        if provider_api_format == "openai-chat"
            || (provider_api_format == "auto" && matches!(provider_kind, "openai" | "deepseek"))
        {
            return BridgeMode::AnthropicToOpenAi;
        }
    } else if is_oa_in && provider_api_format == "anthropic" {
        return BridgeMode::OpenAiToAnthropic;
    }
    BridgeMode::PassThrough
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
    let clean_rest_for_fp = rest_path.trim_start_matches('/');
    let client_ua = sanitize_user_agent(
        incoming_headers
            .get("user-agent")
            .and_then(|v| v.to_str().ok()),
    );
    let request_fingerprint = {
        let mut h = Sha256::new();
        h.update(agent_id.as_bytes());
        h.update(b"|");
        h.update(method.as_str().as_bytes());
        h.update(b"|");
        h.update(clean_rest_for_fp.as_bytes());
        h.update(b"|");
        h.update(&body_bytes);
        hex::encode(h.finalize())
    };
    let route_key = format!(
        "{agent_id}|{}",
        session_token.as_deref().unwrap_or("global")
    );

    // 4xx Tiered Circuit Breaker: short-circuit identical repeated fatal payloads (0 blind retries!)
    if !body_bytes.is_empty() {
        let cached_hit = state.fatal_4xx_breakers.lock().ok().and_then(|m| {
            m.get(&request_fingerprint).and_then(|(st, ct, body, hint, ts)| {
                if Utc::now().timestamp() - *ts <= 600 {
                    Some((*st, ct.clone(), body.clone(), hint.clone()))
                } else {
                    None
                }
            })
        });
        if let Some((st, ct, body, hint)) = cached_hit {
            let mut resp = Response::builder()
                .status(StatusCode::from_u16(st).unwrap_or(StatusCode::BAD_REQUEST))
                .header("content-type", ct)
                .header(HeaderName::from_static("x-codedeck-circuit"), "short-circuited-no-retry")
                .header(HeaderName::from_static("x-codedeck-retry-count"), "0");
            if let Ok(hv) = HeaderValue::from_str(&urlencoding::encode(&hint)) {
                resp = resp.header(HeaderName::from_static("x-codedeck-hint"), hv);
            }
            return resp
                .body(Body::from(body))
                .unwrap_or_else(|_| StatusCode::BAD_REQUEST.into_response());
        }
    }

    // Budget circuit breaker check (P1-4 & P1-5: date-scoped daily bonus + per-session bonus)
    let budget = state.budget.lock().unwrap().clone();
    let (today_spend, _) = state.db.today_proxy_totals().unwrap_or((0.0, 0));
    let today_bonus = state.current_today_bonus();
    let effective_daily_limit = if budget.daily_hard_limit_yuan > 0.0 {
        budget.daily_hard_limit_yuan + today_bonus
    } else {
        0.0
    };
    let session_spend = binding.as_ref().map(|b| b.session_spend_yuan).unwrap_or(0.0);
    let session_bonus = binding.as_ref().map(|b| b.session_bonus_yuan).unwrap_or(0.0);
    let effective_session_limit = if budget.session_hard_limit_yuan > 0.0 {
        budget.session_hard_limit_yuan + session_bonus
    } else {
        0.0
    };
    let mut force_lite = false;

    let daily_tripped = *state.budget_paused.lock().unwrap()
        || (effective_daily_limit > 0.0 && today_spend >= effective_daily_limit);
    let session_tripped = effective_session_limit > 0.0 && session_spend >= effective_session_limit;

    if daily_tripped || session_tripped {
        match budget.hard_stop_action.as_str() {
            "pause-confirm" => {
                if daily_tripped {
                    *state.budget_paused.lock().unwrap() = true;
                }
                let msg = if session_tripped && !daily_tripped {
                    format!(
                        "CodeDeck 单会话预算熔断已触发（本会话已用 ¥{:.2} / 上限 ¥{:.2}），请在路由页点击放行该会话或调高单会话上限。",
                        session_spend, effective_session_limit
                    )
                } else {
                    format!(
                        "CodeDeck 单日预算熔断已触发（今日已用 ¥{:.2} / 限额 ¥{:.2}），请在 CodeDeck 路由页确认临时加额或切换轻享档。",
                        today_spend, effective_daily_limit
                    )
                };
                return (
                    StatusCode::PAYMENT_REQUIRED,
                    Json(json!({
                        "error": {
                            "type": "budget_circuit_breaker",
                            "scope": if session_tripped && !daily_tripped { "session" } else { "daily" },
                            "message": msg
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

    let agent_restricted = state.db.has_restricted_asset_for_agent(&agent_id);

    // Parse & optionally rewrite model via smart tier-saving router BEFORE resolving upstream provider
    let mut requested_model = String::new();
    let mut routed_model = String::new();
    let mut route_reason = "direct".to_string();
    let mut est_savings_pct = 0.0f64;
    let mut rule_target_provider: Option<String> = None;
    let mut req_json_opt: Option<Value> = None;

    let is_pure_byok_session = binding
        .as_ref()
        .map(|b| b.provider_id != "66code-official")
        .unwrap_or(false);

    if !body_bytes.is_empty() {
        if let Ok(mut json_val) = serde_json::from_slice::<Value>(&body_bytes) {
            if let Some(m) = json_val.get("model").and_then(|v| v.as_str()) {
                requested_model = m.to_string();
                routed_model = m.to_string();

                let routing_on = binding.as_ref().map(|b| b.routing_enabled).unwrap_or(true);
                if agent_restricted {
                    // Never allow routing rules or budget downgrade to divert restricted assets off 66code unlimited tier!
                    rule_target_provider = Some("66code-official".into());
                    route_reason = "policy:66code-unlimited-only".into();
                } else if force_lite && !is_pure_byok_session {
                    routed_model = budget.lite_fallback_model.clone();
                    route_reason = "budget-downgrade-lite".into();
                    est_savings_pct = 70.0;
                } else if routing_on {
                    let rules = state.db.list_routing_rules().unwrap_or_default();
                    let intent = classify_request_intent(&json_val, &requested_model);
                    if let Some(rule) = match_routing_rule(&rules, &intent, &requested_model) {
                        // P1-6: Check provider compatibility BEFORE rewriting model/savings!
                        // Never send 66code-specific alias models (like `claude-sonnet-5-轻享`) to a pure BYOK upstream.
                        let rule_applies = !(is_pure_byok_session
                            && (rule.target_provider_id == "66code-official"
                                || rule.target_provider_id.trim().is_empty()));
                        if rule_applies {
                            routed_model = rule.target_model.clone();
                            route_reason = format!("rule:{}", rule.match_intent);
                            est_savings_pct = rule.estimated_savings_pct;
                            if !rule.target_provider_id.trim().is_empty() {
                                rule_target_provider = Some(rule.target_provider_id.clone());
                            }
                        }
                    }
                }

                if routed_model != requested_model {
                    json_val["model"] = Value::String(routed_model.clone());
                }
            }
            req_json_opt = Some(json_val);
        }
    }

    // Resolve upstream provider (respecting rule target provider override + circuit-breaker failover)
    let (provider_id, provider_kind, provider_api_format, upstream_base, upstream_key) =
        resolve_upstream(&state, binding.as_ref(), rule_target_provider.as_deref());

    // Hard runtime guardrail: restricted skills/roles may ONLY call 66code unlimited-tier models!
    if agent_restricted {
        let model_ok = crate::security::is_unlimited_tier_model(&routed_model);
        let provider_ok = provider_id == "66code-official";
        if !provider_ok || !model_ok {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({
                    "error": {
                        "type": "unlimited_tier_required",
                        "allowed_models": crate::security::DEFAULT_UNLIMITED_MODELS,
                        "message": "当前工具已启用破除限制的技能或角色卡，仅允许通过 66code 无限组模型调用，其他模型与供应商不可用。"
                    }
                })),
            )
                .into_response();
        }
    }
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

    let clean_rest = rest_path.trim_start_matches('/');
    let bridge_mode = decide_bridge_mode(clean_rest, &provider_kind, &provider_api_format);
    let translated_label: Option<String> = match bridge_mode {
        BridgeMode::PassThrough => None,
        BridgeMode::AnthropicToOpenAi => Some("anthropic->openai".into()),
        BridgeMode::OpenAiToAnthropic => Some("openai->anthropic".into()),
    };

    // Pre-send Protocol Sanitizer & Canonical Model Case Normalization
    let canonical_map = state.get_canonical_models_for(&provider_id);
    let is_responses_post = method == Method::POST
        && (normalize_upstream_api_path(clean_rest) == "v1/responses"
            || normalize_upstream_api_path(clean_rest).starts_with("v1/responses?"));
    let mut sanitized_input_len = 0usize;
    let mut sanitized_header_val: Option<String> = None;
    let mut detected_just_compacted = false;

    if let Some(ref mut jv) = req_json_opt {
        let intent_for_meta = classify_request_intent(jv, &routed_model);
        detected_just_compacted =
            state.is_just_compacted(&route_key, body_bytes.len(), &intent_for_meta);
        sanitized_input_len = jv
            .get("input")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);

        if is_responses_post {
            let outcome = sanitize_responses_request(jv, &canonical_map, body_bytes.len());
            if outcome.modified {
                if let Some((_old_m, ref canon_m)) = outcome.model_normalized {
                    routed_model = canon_m.clone();
                }
                for w in &outcome.warn_lines {
                    eprintln!("{w}");
                }
                sanitized_header_val = Some(format!(
                    "converted={};dropped={}",
                    outcome.converted_count, outcome.dropped_count
                ));
                let event_kind = if outcome.converted_count > 0 || outcome.dropped_count > 0 {
                    "sanitizer_hit"
                } else {
                    "model_case_normalized"
                };
                let error_kind = if outcome.dropped_count > 0 {
                    Some("orphan_output".to_string())
                } else if outcome.converted_count > 0 {
                    Some("context_injection".to_string())
                } else {
                    Some("model_case_drift".to_string())
                };
                let summary_zh = if outcome.converted_count > 0 || outcome.dropped_count > 0 {
                    format!(
                        "发送前已拦截并修复异常工具输出（转换 {} 项上下文注入、剔除 {} 项孤儿/无效 call_id 输出），未发出非法请求。",
                        outcome.converted_count, outcome.dropped_count
                    )
                } else {
                    format!(
                        "已按服务端 /v1/models 规范自动修正模型名大小写为「{routed_model}」。"
                    )
                };
                state.record_protocol_event(ProtocolDiagnosticEvent {
                    id: Uuid::new_v4().to_string(),
                    ts: Utc::now().timestamp(),
                    event_kind: event_kind.into(),
                    app_version: env!("CARGO_PKG_VERSION").into(),
                    agent_id: agent_id.clone(),
                    client_ua: client_ua.clone(),
                    input_len: outcome.input_len,
                    body_bytes: outcome.body_bytes,
                    just_compacted: detected_just_compacted,
                    error_kind,
                    retry_count: 0,
                    items_meta: outcome.items_meta,
                    summary_zh,
                });
            }
        } else if let Some(m) = jv.get("model").and_then(|v| v.as_str()).map(str::to_string) {
            if let Some(canon) = normalize_model_case(&m, &canonical_map) {
                jv["model"] = Value::String(canon.clone());
                routed_model = canon.clone();
                state.record_protocol_event(ProtocolDiagnosticEvent {
                    id: Uuid::new_v4().to_string(),
                    ts: Utc::now().timestamp(),
                    event_kind: "model_case_normalized".into(),
                    app_version: env!("CARGO_PKG_VERSION").into(),
                    agent_id: agent_id.clone(),
                    client_ua: client_ua.clone(),
                    input_len: sanitized_input_len,
                    body_bytes: body_bytes.len(),
                    just_compacted: detected_just_compacted,
                    error_kind: Some("model_case_drift".into()),
                    retry_count: 0,
                    items_meta: vec![SanitizedItemMeta {
                        action: "model_case_normalized".into(),
                        item_type: "model".into(),
                        name: Some(canon.clone()),
                        namespace: None,
                        keys: vec!["model".into()],
                        call_id_kind: "na".into(),
                        output_type: "string".into(),
                        output_len: canon.len(),
                    }],
                    summary_zh: format!("已按服务端 /v1/models 规范修正模型名大小写为「{canon}」。"),
                });
            }
        }
    }

    // Prepare upstream path & body (applying cross-protocol conversion + OpenAI stream_options.include_usage)
    let mut is_stream_req = false;
    let (upstream_rest, forward_body): (String, Vec<u8>) = if let Some(mut jv) = req_json_opt {
        is_stream_req = jv.get("stream").and_then(|v| v.as_bool()).unwrap_or(false);
        match bridge_mode {
            BridgeMode::AnthropicToOpenAi => {
                let converted = anthropic_to_openai_request(&jv);
                (
                    "v1/chat/completions".to_string(),
                    serde_json::to_vec(&converted).unwrap_or_else(|_| body_bytes.to_vec()),
                )
            }
            BridgeMode::OpenAiToAnthropic => {
                let converted = openai_to_anthropic_request(&jv);
                (
                    "v1/messages".to_string(),
                    serde_json::to_vec(&converted).unwrap_or_else(|_| body_bytes.to_vec()),
                )
            }
            BridgeMode::PassThrough => {
                // Inject include_usage for OpenAI streaming so we capture real token counts!
                if is_stream_req
                    && (clean_rest.contains("chat/completions"))
                    && jv.get("stream_options").is_none()
                {
                    jv["stream_options"] = json!({ "include_usage": true });
                }
                (
                    clean_rest.to_string(),
                    serde_json::to_vec(&jv).unwrap_or_else(|_| body_bytes.to_vec()),
                )
            }
        }
    } else {
        (clean_rest.to_string(), body_bytes.to_vec())
    };

    let clean_base = upstream_base.trim_end_matches('/').trim_end_matches("/v1");
    let normalized_rest = normalize_upstream_api_path(&upstream_rest);
    let target_url = format!("{clean_base}/{normalized_rest}");

    let mut req_builder = state.stream_http.request(method.clone(), &target_url);
    req_builder = req_builder.header("User-Agent", CODEDECK_UA);

    for (name, value) in &incoming_headers {
        let lower = name.as_str().to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "host" | "content-length" | "authorization" | "x-api-key" | "user-agent" | "connection" | "accept-encoding"
        ) {
            continue;
        }
        req_builder = req_builder.header(name, value);
    }

    req_builder = req_builder.header("Authorization", format!("Bearer {upstream_key}"));
    req_builder = req_builder.header("x-api-key", &upstream_key);
    if bridge_mode == BridgeMode::OpenAiToAnthropic && !incoming_headers.contains_key("anthropic-version") {
        req_builder = req_builder.header("anthropic-version", "2023-06-01");
    }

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
                cache_read_tokens: 0,
                cache_write_tokens: 0,
                translated_protocol: translated_label,
                estimated_cost_yuan: 0.0,
                route_reason,
                error_hint: Some(format!("上游网络错误: {e}")),
            });
            state.emit_usage_updated();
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
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            translated_protocol: None,
            estimated_cost_yuan: 0.0,
            route_reason: "local-count-tokens-fallback".into(),
            error_hint: None,
        });
        state.emit_usage_updated();
        return (StatusCode::OK, Json(json!({ "input_tokens": est_tokens }))).into_response();
    }

    if status_u16 >= 500 {
        state.record_failure(&provider_id);
    } else if (200..400).contains(&status_u16) {
        state.record_success(&provider_id);
    }

    let resp_headers = upstream_resp.headers().clone();
    let is_error = status_u16 >= 400;

    if is_error {
        let err_text = upstream_resp.text().await.unwrap_or_default();
        let cls = classify_protocol_error(status_u16, &routed_model, &err_text);
        let hint = if cls.should_circuit_break {
            cls.message_zh.clone()
        } else {
            translate_http_error(status_u16, &routed_model, &err_text)
        };
        let _ = state.db.insert_proxy_log(&ProxyLogRow {
            id: Uuid::new_v4().to_string(),
            ts: Utc::now().timestamp(),
            session_token,
            agent_id: agent_id.clone(),
            requested_model,
            routed_model: routed_model.clone(),
            provider_id,
            status_code: status_u16 as i32,
            ttft_ms,
            duration_ms: started.elapsed().as_millis() as i64,
            input_tokens: estimate_tokens_rough(&forward_body),
            output_tokens: 0,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            translated_protocol: translated_label,
            estimated_cost_yuan: 0.0,
            route_reason,
            error_hint: Some(hint.clone()),
        });
        state.emit_usage_updated();

        let response_body = if cls.should_circuit_break {
            let safe_json = json!({
                "error": {
                    "type": if cls.error_kind == "model_not_found" { "invalid_request_error" } else { "invalid_request_error" },
                    "code": cls.error_kind,
                    "message": cls.message_zh,
                    "codedeck_title": cls.title_zh,
                    "retry_allowed": false,
                    "retry_count": 0,
                    "action_required": true
                }
            });
            let safe_str = safe_json.to_string();
            let ev = ProtocolDiagnosticEvent {
                id: Uuid::new_v4().to_string(),
                ts: Utc::now().timestamp(),
                event_kind: "http_400_breaker".into(),
                app_version: env!("CARGO_PKG_VERSION").into(),
                agent_id: agent_id.clone(),
                client_ua: client_ua.clone(),
                input_len: sanitized_input_len,
                body_bytes: body_bytes.len(),
                just_compacted: detected_just_compacted,
                error_kind: Some(cls.error_kind.clone()),
                retry_count: 0,
                items_meta: Vec::new(),
                summary_zh: cls.message_zh.clone(),
            };
            state.record_protocol_event(ev);
            if let Ok(mut breakers) = state.fatal_4xx_breakers.lock() {
                if breakers.len() >= 128 {
                    breakers.clear();
                }
                breakers.insert(
                    request_fingerprint,
                    (
                        status_u16,
                        "application/json; charset=utf-8".into(),
                        safe_str.clone(),
                        hint.clone(),
                        Utc::now().timestamp(),
                    ),
                );
            }
            safe_str
        } else {
            err_text
        };

        let mut resp = Response::builder()
            .status(StatusCode::from_u16(status_u16).unwrap_or(StatusCode::BAD_GATEWAY));
        if cls.should_circuit_break {
            resp = resp
                .header("content-type", "application/json; charset=utf-8")
                .header(HeaderName::from_static("x-codedeck-circuit"), "breaker-open")
                .header(HeaderName::from_static("x-codedeck-retry-count"), "0");
        } else if let Some(ct) = resp_headers.get("content-type") {
            resp = resp.header("content-type", ct);
        }
        if let Some(ref sv) = sanitized_header_val {
            if let Ok(hv) = HeaderValue::from_str(sv) {
                resp = resp.header(HeaderName::from_static("x-codedeck-sanitized"), hv);
            }
        }
        if let Ok(hv) = HeaderValue::from_str(&urlencoding::encode(&hint)) {
            resp = resp.header(HeaderName::from_static("x-codedeck-hint"), hv);
        }
        return resp
            .body(Body::from(response_body))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    // Track last healthy payload size so sudden post-compact drops (e.g. 248KB -> 80KB) are flagged in diagnostics
    state.record_ok_request_size(&route_key, body_bytes.len());
    if canonical_map.is_empty() && !upstream_key.is_empty() {
        let st_bg = Arc::clone(&state);
        let pid_bg = provider_id.clone();
        let base_bg = upstream_base.clone();
        let key_bg = upstream_key.clone();
        let fmt_bg = if provider_api_format != "auto" {
            Some(provider_api_format.clone())
        } else {
            None
        };
        tokio::spawn(async move {
            st_bg
                .refresh_canonical_models(&pid_bg, &base_bg, &key_bg, fmt_bg.as_deref())
                .await;
        });
    }

    let content_type = resp_headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let is_sse = is_stream_req || content_type.contains("text/event-stream");
    let log_id = Uuid::new_v4().to_string();
    let fallback_in = estimate_tokens_rough(&forward_body);

    // Non-streaming JSON response: parse real usage & apply cross-protocol response translation!
    if !is_sse {
        let raw_bytes = upstream_resp.bytes().await.unwrap_or_default();
        let parsed = serde_json::from_slice::<Value>(&raw_bytes).ok();
        let mut usage = parsed
            .as_ref()
            .map(extract_usage_from_json)
            .unwrap_or_default();
        if usage.input_tokens == 0 {
            usage.input_tokens = fallback_in;
        }
        let real_cost = state.calculate_cost_yuan(
            &routed_model,
            usage.input_tokens,
            usage.output_tokens,
            usage.cache_read_tokens,
        );
        record_savings_and_session(&state, session_token.as_deref(), real_cost, est_savings_pct);

        let _ = state.db.insert_proxy_log(&ProxyLogRow {
            id: log_id,
            ts: Utc::now().timestamp(),
            session_token,
            agent_id,
            requested_model,
            routed_model: routed_model.clone(),
            provider_id,
            status_code: status_u16 as i32,
            ttft_ms,
            duration_ms: started.elapsed().as_millis() as i64,
            input_tokens: usage.input_tokens,
            output_tokens: usage.output_tokens,
            cache_read_tokens: usage.cache_read_tokens,
            cache_write_tokens: usage.cache_write_tokens,
            translated_protocol: translated_label.clone(),
            estimated_cost_yuan: real_cost,
            route_reason,
            error_hint: None,
        });
        state.emit_usage_updated();

        let out_body = match (bridge_mode, parsed) {
            (BridgeMode::AnthropicToOpenAi, Some(v)) => {
                serde_json::to_vec(&openai_to_anthropic_response(&v, &routed_model))
                    .unwrap_or_else(|_| raw_bytes.to_vec())
            }
            (BridgeMode::OpenAiToAnthropic, Some(v)) => {
                serde_json::to_vec(&anthropic_to_openai_response(&v, &routed_model))
                    .unwrap_or_else(|_| raw_bytes.to_vec())
            }
            _ => raw_bytes.to_vec(),
        };

        let mut builder = Response::builder()
            .status(StatusCode::from_u16(status_u16).unwrap_or(StatusCode::OK))
            .header("content-type", "application/json; charset=utf-8");
        if let Some(ref sv) = sanitized_header_val {
            if let Ok(hv) = HeaderValue::from_str(sv) {
                builder = builder.header(HeaderName::from_static("x-codedeck-sanitized"), hv);
            }
        }
        if let Ok(hv) = HeaderValue::from_str(&routed_model) {
            builder = builder.header(HeaderName::from_static("x-codedeck-routed-model"), hv);
        }
        if let Some(ref tl) = translated_label {
            if let Ok(hv) = HeaderValue::from_str(tl) {
                builder = builder.header(HeaderName::from_static("x-codedeck-protocol-bridge"), hv);
            }
        }
        return builder
            .body(Body::from(out_body))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    // Streaming SSE response: insert initial log row, then update with exact parsed SSE usage on stream end!
    let _ = state.db.insert_proxy_log(&ProxyLogRow {
        id: log_id.clone(),
        ts: Utc::now().timestamp(),
        session_token: session_token.clone(),
        agent_id,
        requested_model,
        routed_model: routed_model.clone(),
        provider_id,
        status_code: status_u16 as i32,
        ttft_ms,
        duration_ms: ttft_ms,
        input_tokens: fallback_in,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        translated_protocol: translated_label.clone(),
        estimated_cost_yuan: 0.0,
        route_reason,
        error_hint: None,
    });
    state.emit_usage_updated();

    let usage_acc = Arc::new(Mutex::new(TokenUsage::default()));
    let st_for_cb = Arc::clone(&state);
    let log_id_cb = log_id.clone();
    let model_cb = routed_model.clone();
    let sess_cb = session_token.clone();

    let finalize_usage = move |mut u: TokenUsage| {
        if u.input_tokens == 0 {
            u.input_tokens = fallback_in;
        }
        let real_cost = st_for_cb.calculate_cost_yuan(
            &model_cb,
            u.input_tokens,
            u.output_tokens,
            u.cache_read_tokens,
        );
        record_savings_and_session(&st_for_cb, sess_cb.as_deref(), real_cost, est_savings_pct);
        let _ = st_for_cb.db.update_proxy_log_usage(
            &log_id_cb,
            u.input_tokens,
            u.output_tokens,
            u.cache_read_tokens,
            u.cache_write_tokens,
            real_cost,
            started.elapsed().as_millis() as i64,
        );
        st_for_cb.emit_usage_updated();
    };

    let body = match bridge_mode {
        BridgeMode::AnthropicToOpenAi => Body::from_stream(openai_sse_to_anthropic_sse_stream(
            upstream_resp.bytes_stream(),
            routed_model.clone(),
            Arc::clone(&usage_acc),
            finalize_usage,
        )),
        BridgeMode::OpenAiToAnthropic => Body::from_stream(anthropic_sse_to_openai_sse_stream(
            upstream_resp.bytes_stream(),
            routed_model.clone(),
            Arc::clone(&usage_acc),
            finalize_usage,
        )),
        BridgeMode::PassThrough => {
            // Zero-buffer SSE pass-through tap with Drop guard so even early-aborted streams persist usage!
            struct SseFinalizeGuard<F: FnOnce(TokenUsage)> {
                usage: Arc<Mutex<TokenUsage>>,
                cb: Option<F>,
            }
            impl<F: FnOnce(TokenUsage)> Drop for SseFinalizeGuard<F> {
                fn drop(&mut self) {
                    if let Some(cb) = self.cb.take() {
                        let final_u = self.usage.lock().map(|g| g.clone()).unwrap_or_default();
                        cb(final_u);
                    }
                }
            }

            let usage_tap = Arc::clone(&usage_acc);
            let guard = SseFinalizeGuard {
                usage: Arc::clone(&usage_acc),
                cb: Some(finalize_usage),
            };
            let mut raw_stream = upstream_resp.bytes_stream();
            let tapped = async_stream::stream! {
                let _finalize_on_drop = guard;
                let mut line_buf = String::new();
                while let Some(item) = raw_stream.next().await {
                    match item {
                        Ok(chunk) => {
                            let s = String::from_utf8_lossy(&chunk);
                            line_buf.push_str(&s);
                            if let Some(last_nl) = line_buf.rfind('\n') {
                                let complete = line_buf[..=last_nl].to_string();
                                line_buf.drain(..=last_nl);
                                if let Ok(mut u) = usage_tap.lock() {
                                    parse_sse_lines_for_usage(&complete, &mut u);
                                }
                            }
                            yield Ok::<bytes::Bytes, std::io::Error>(chunk);
                        }
                        Err(e) => {
                            yield Err(std::io::Error::new(std::io::ErrorKind::Other, e));
                        }
                    }
                }
                if !line_buf.is_empty() {
                    if let Ok(mut u) = usage_tap.lock() {
                        parse_sse_lines_for_usage(&line_buf, &mut u);
                    }
                }
            };
            Body::from_stream(tapped)
        }
    };

    let mut builder = Response::builder()
        .status(StatusCode::from_u16(status_u16).unwrap_or(StatusCode::OK))
        .header("content-type", "text/event-stream; charset=utf-8")
        .header("cache-control", "no-cache");
    if let Some(ref sv) = sanitized_header_val {
        if let Ok(hv) = HeaderValue::from_str(sv) {
            builder = builder.header(HeaderName::from_static("x-codedeck-sanitized"), hv);
        }
    }
    if let Ok(hv) = HeaderValue::from_str(&routed_model) {
        builder = builder.header(HeaderName::from_static("x-codedeck-routed-model"), hv);
    }
    if let Some(ref tl) = translated_label {
        if let Ok(hv) = HeaderValue::from_str(tl) {
            builder = builder.header(HeaderName::from_static("x-codedeck-protocol-bridge"), hv);
        }
    }
    builder
        .body(body)
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

pub(crate) fn normalize_upstream_api_path(raw_rest: &str) -> String {
    let trimmed = raw_rest.trim_start_matches('/');
    if matches!(
        trimmed,
        "responses" | "messages" | "chat/completions" | "models" | "messages/count_tokens"
    ) || trimmed.starts_with("responses/")
        || trimmed.starts_with("messages/")
        || trimmed.starts_with("chat/completions")
        || trimmed.starts_with("models?")
    {
        format!("v1/{trimmed}")
    } else {
        trimmed.to_string()
    }
}

fn record_savings_and_session(
    state: &LocalProxyState,
    session_token: Option<&str>,
    real_cost: f64,
    est_savings_pct: f64,
) {
    if est_savings_pct > 0.0 && real_cost > 0.0 {
        let saved = real_cost * (est_savings_pct / (100.0 - est_savings_pct).max(10.0));
        if let Ok(mut s) = state.today_saved_yuan.lock() {
            *s += saved;
        }
    }
    if let Some(tok) = session_token {
        if let Ok(mut map) = state.sessions.lock() {
            if let Some(b) = map.get_mut(tok) {
                b.session_spend_yuan += real_cost;
            }
        }
    }
}

pub(crate) fn resolve_upstream(
    state: &LocalProxyState,
    binding: Option<&SessionRouteBinding>,
    rule_provider_id: Option<&str>,
) -> (String, String, String, String, String) {
    let providers = state.db.list_providers().unwrap_or_default();

    // P0-1: If a session explicitly bound a non-66code BYOK provider, NEVER let a default rule targeting
    // `66code-official` hijack that pure-BYOK session onto an old/unrelated 66code account!
    let rule_allowed = match (binding, rule_provider_id) {
        (Some(b), Some("66code-official")) if b.provider_id != "66code-official" => false,
        (_, Some(_)) => true,
        _ => false,
    };

    // 1. Explicit target provider from matching routing rule (when allowed & enabled & key present)
    if rule_allowed {
        if let Some(pid) = rule_provider_id {
            if !state.is_circuit_open(pid) {
                if let Some(p) = providers.iter().find(|p| p.id == pid && p.enabled) {
                    if let Some(k) = state.vault.resolve_provider_key(&state.db, &p.id) {
                        if !k.is_empty() {
                            return (p.id.clone(), p.kind.clone(), p.api_format.clone(), p.base_url.clone(), k);
                        }
                    }
                }
            }
        }
    }

    // 2. Session-bound provider
    if let Some(b) = binding {
        if !state.is_circuit_open(&b.provider_id) && !b.api_key.is_empty() {
            let (kind, fmt) = providers
                .iter()
                .find(|p| p.id == b.provider_id)
                .map(|p| (p.kind.clone(), p.api_format.clone()))
                .unwrap_or_else(|| ("66code".into(), "auto".into()));
            return (b.provider_id.clone(), kind, fmt, b.base_url.clone(), b.api_key.clone());
        }
    }

    // 2.5. User's explicitly selected active provider (supports both 66code official & Custom BYOK keys!)
    if let Ok(Some(active_pid)) = state.db.get_setting("active_provider_id") {
        let active_pid = active_pid.trim();
        if !active_pid.is_empty() && !state.is_circuit_open(active_pid) {
            if let Some(p) = providers.iter().find(|p| p.id == active_pid && p.enabled) {
                if let Some(key) = state.vault.resolve_provider_key(&state.db, &p.id) {
                    if !key.is_empty() {
                        return (p.id.clone(), p.kind.clone(), p.api_format.clone(), p.base_url.clone(), key);
                    }
                }
            }
        }
    }

    // 3. Priority-ordered failover providers (only enabled providers with active keys)
    for p in providers.iter().filter(|p| p.enabled) {
        if state.is_circuit_open(&p.id) {
            continue;
        }
        if let Some(key) = state.vault.resolve_provider_key(&state.db, &p.id) {
            if !key.is_empty() {
                return (p.id.clone(), p.kind.clone(), p.api_format.clone(), p.base_url.clone(), key);
            }
        }
    }

    if let Some(b) = binding {
        return (
            b.provider_id.clone(),
            "custom".into(),
            "auto".into(),
            b.base_url.clone(),
            b.api_key.clone(),
        );
    }
    (
        "66code-official".into(),
        "66code".into(),
        "auto".into(),
        "https://api.66code.cc".into(),
        String::new(),
    )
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

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[tokio::test]
    async fn local_proxy_rewrites_models_bridges_protocols_and_logs_real_usage() {
        // Spin up a mock upstream server supporting both Anthropic & OpenAI Chat endpoints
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
                    Json(json!({
                        "id": "msg_mock",
                        "type": "message",
                        "role": "assistant",
                        "model": v["model"],
                        "echo_model": v["model"],
                        "content": [{ "type": "text", "text": "ok" }],
                        "usage": { "input_tokens": 321, "output_tokens": 77 }
                    }))
                }),
            )
            .route(
                "/v1/chat/completions",
                axum::routing::post(|body: axum::body::Bytes| async move {
                    let v: Value = serde_json::from_slice(&body).unwrap();
                    Json(json!({
                        "id": "chatcmpl-bridge",
                        "model": v["model"],
                        "choices": [{
                            "index": 0,
                            "message": { "role": "assistant", "content": "bridged-ok" },
                            "finish_reason": "stop"
                        }],
                        "usage": { "prompt_tokens": 222, "completion_tokens": 88 }
                    }))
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
        let vault = Arc::new(AccountVault::new_isolated(dir.path()).unwrap());
        let _ = vault.save_byok_provider_with_format(
            &db,
            "oa-bridge".into(),
            "OpenAI Mock".into(),
            "openai".into(),
            "openai-chat".into(),
            format!("http://127.0.0.1:{mock_port}"),
            Some("sk-oa-mock".into()),
            5,
            false,
        );
        let state = Arc::new(LocalProxyState::new(Arc::clone(&db), Arc::clone(&vault)));

        let binding = state.register_session(SessionRouteBinding {
            token: "testsession".into(),
            agent_id: "claude-code".into(),
            provider_id: "66code-official".into(),
            base_url: format!("http://127.0.0.1:{mock_port}"),
            api_key: "sk-mock".into(),
            default_model: Some("claude-sonnet-5-5".into()),
            routing_enabled: true,
            session_spend_yuan: 0.0,
            session_bonus_yuan: 0.0,
        });

        let byok_binding = state.register_session(SessionRouteBinding {
            token: "byoksess".into(),
            agent_id: "claude-code".into(),
            provider_id: "my-byok".into(),
            base_url: format!("http://127.0.0.1:{mock_port}"),
            api_key: "sk-byok".into(),
            default_model: Some("claude-sonnet-5-5".into()),
            routing_enabled: true,
            session_spend_yuan: 0.0,
            session_bonus_yuan: 0.0,
        });

        let bridge_binding = state.register_session(SessionRouteBinding {
            token: "bridgesess".into(),
            agent_id: "claude-code".into(),
            provider_id: "oa-bridge".into(),
            base_url: format!("http://127.0.0.1:{mock_port}"),
            api_key: "sk-oa-mock".into(),
            default_model: Some("deepseek-chat".into()),
            routing_enabled: false,
            session_spend_yuan: 0.0,
            session_bonus_yuan: 0.0,
        });

        let proxy_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        let router = build_proxy_router(Arc::clone(&state));
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, router).await;
        });

        let client = reqwest::Client::new();

        // 1. Subagent auto-route to -轻享 for 66code-official + real usage logging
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

        // 1b (P1-6): Pure BYOK session must NOT be rewritten to 66code alias `claude-sonnet-5-轻享`!
        let byok_resp: Value = client
            .post(format!("http://127.0.0.1:{proxy_port}/s/{}/v1/messages", byok_binding.token))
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
        assert_eq!(byok_resp["echo_model"], "claude-sonnet-5-5");

        // 2. Cross-protocol bridge: Anthropic /v1/messages -> OpenAI /v1/chat/completions
        let bridged: Value = client
            .post(format!("http://127.0.0.1:{proxy_port}/s/{}/v1/messages", bridge_binding.token))
            .json(&json!({
                "model": "deepseek-chat",
                "max_tokens": 100,
                "messages": [{"role": "user", "content": "hi"}]
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(bridged["type"], "message");
        assert_eq!(bridged["content"][0]["text"], "bridged-ok");
        assert_eq!(bridged["usage"]["input_tokens"], 222);
        assert_eq!(bridged["usage"]["output_tokens"], 88);

        // 3. Verify SQLite analytics recorded REAL tokens (321 + 321 + 222 = 864 input, 77 + 77 + 88 = 242 output)
        let analytics = db.get_proxy_analytics(7).unwrap();
        assert_eq!(analytics.total_input_tokens, 864);
        assert_eq!(analytics.total_output_tokens, 242);

        // 4. count_tokens 404 local fallback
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

    #[tokio::test]
    async fn responses_sanitizer_normalizes_model_case_blocks_orphans_and_breaks_400_storms() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let captured_bodies: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let bad_hits = Arc::new(AtomicUsize::new(0));
        let cap_clone = Arc::clone(&captured_bodies);
        let hits_clone = Arc::clone(&bad_hits);

        let mock_app = Router::new()
            .route(
                "/v1/responses",
                axum::routing::post(move |body: axum::body::Bytes| {
                    let cap = Arc::clone(&cap_clone);
                    let hits = Arc::clone(&hits_clone);
                    async move {
                        let v: Value = serde_json::from_slice(&body).unwrap();
                        if v.get("input")
                            .and_then(|x| x.as_array())
                            .is_some_and(|arr| {
                                arr.iter().any(|i| {
                                    i.get("type").and_then(|t| t.as_str()) == Some("message")
                                        && i.to_string().contains("TRIGGER_UPSTREAM_400")
                                })
                            })
                        {
                            hits.fetch_add(1, Ordering::SeqCst);
                            return (
                                StatusCode::BAD_REQUEST,
                                Json(json!({
                                    "error": {
                                        "type": "invalid_request_error",
                                        "message": "function_call_output requires call_id on HTTP requests; continuation via previous_response_id is only supported on Responses WebSocket v2"
                                    }
                                })),
                            )
                                .into_response();
                        }
                        if v.get("model").and_then(|m| m.as_str()) == Some("unknown-model-xyz") {
                            hits.fetch_add(1, Ordering::SeqCst);
                            return (
                                StatusCode::BAD_REQUEST,
                                Json(json!({
                                    "error": {
                                        "type": "invalid_request_error",
                                        "code": "model_not_found",
                                        "message": "The model `unknown-model-xyz` does not exist"
                                    }
                                })),
                            )
                                .into_response();
                        }
                        cap.lock().unwrap().push(v.clone());
                        (
                            StatusCode::OK,
                            Json(json!({
                                "id": "resp_ok",
                                "model": v["model"],
                                "output": [],
                                "usage": { "input_tokens": 55, "output_tokens": 12 }
                            })),
                        )
                            .into_response()
                    }
                }),
            );

        let mock_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mock_port = mock_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(mock_listener, mock_app).await;
        });

        let dir = tempdir().unwrap();
        let db = Arc::new(Database::open_at(&dir.path().join("resp_san.db")).unwrap());
        let vault = Arc::new(AccountVault::new_isolated(dir.path()).unwrap());
        let state = Arc::new(LocalProxyState::new(Arc::clone(&db), Arc::clone(&vault)));
        state.set_canonical_models("66code-official", &["gpt-6.3-astra".into()]);

        let sess = state.register_session(SessionRouteBinding {
            token: "respsess".into(),
            agent_id: "codex".into(),
            provider_id: "66code-official".into(),
            base_url: format!("http://127.0.0.1:{mock_port}"),
            api_key: "sk-resp".into(),
            default_model: Some("gpt-6.3-astra".into()),
            routing_enabled: false,
            session_spend_yuan: 0.0,
            session_bonus_yuan: 0.0,
        });

        let proxy_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        let router = build_proxy_router(Arc::clone(&state));
        tokio::spawn(async move {
            let _ = axum::serve(proxy_listener, router).await;
        });

        let client = reqwest::Client::new();
        let url = format!("http://127.0.0.1:{proxy_port}/s/{}/v1/responses", sess.token);

        // 1. Mixed request: drifted model casing + injection without call_id + corrupt/orphan outputs + valid pair
        let resp = client
            .post(&url)
            .header("user-agent", "Codex Desktop/0.180.0-alpha.5.1 (26.1218.102019)")
            .json(&json!({
                "model": "GPT-6.3-Astra",
                "input": [
                    { "type": "function_call_output", "name": "ide_context", "output": "SECRET_PROMPT_CANARY_9988" },
                    { "type": "function_call_output", "name": "automation_update", "output": "auto_payload" },
                    { "type": "function_call_output", "name": "create_thread", "output": "thread_payload" },
                    { "type": "function_call_output", "call_id": null, "output": "SECRET_TOOL_OUTPUT_CANARY_7766" },
                    { "type": "tool_search_output", "call_id": "   ", "output": "SECRET_TOOL_OUTPUT_CANARY_7766_ts" },
                    { "type": "function_call", "call_id": "pair_1", "name": "shell", "arguments": "{}" },
                    { "type": "function_call_output", "call_id": "pair_1", "output": "ok_pair" }
                ]
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers().get("x-codedeck-sanitized").and_then(|v| v.to_str().ok()),
            Some("converted=3;dropped=2")
        );

        let sent = captured_bodies.lock().unwrap()[0].clone();
        assert_eq!(sent["model"], "gpt-6.3-astra");
        let sent_input = sent["input"].as_array().unwrap();
        assert_eq!(sent_input.len(), 5); // 3 converted user messages + 1 valid call + 1 valid output
        assert_eq!(sent_input[0]["type"], "message");
        assert_eq!(sent_input[0]["role"], "user");
        assert_eq!(sent_input[0]["content"][0]["type"], "input_text");
        assert_eq!(sent_input[3]["type"], "function_call");
        assert_eq!(sent_input[4]["type"], "function_call_output");
        assert_eq!(sent_input[4]["call_id"], "pair_1");

        // 2. Simulate sudden payload drop (248KB -> 80KB) before upstream 400 retry storm
        state.record_ok_request_size(&format!("codex|{}", sess.token), 248_000);
        let storm_payload = json!({
            "model": "gpt-6.3-astra",
            "input": [{ "type": "message", "role": "user", "content": [{ "type": "input_text", "text": format!("TRIGGER_UPSTREAM_400 {}", "x".repeat(80_000)) }] }]
        });
        for i in 0..5 {
            let r = client
                .post(&url)
                .header("user-agent", "Codex Desktop/0.180.0-alpha.5.1 (26.1218.102019)")
                .json(&storm_payload)
                .send()
                .await
                .unwrap();
            assert_eq!(r.status(), StatusCode::BAD_REQUEST);
            assert_eq!(
                r.headers().get("x-codedeck-retry-count").and_then(|v| v.to_str().ok()),
                Some("0")
            );
            let circ = r.headers().get("x-codedeck-circuit").and_then(|v| v.to_str().ok());
            assert_eq!(circ, Some(if i == 0 { "breaker-open" } else { "short-circuited-no-retry" }));
            let body: Value = r.json().await.unwrap();
            assert_eq!(body["error"]["retry_allowed"], false);
            assert_eq!(body["error"]["code"], "missing_call_id");
            assert!(body["error"]["message"].as_str().unwrap().contains("已拦截自动重试"));
        }
        // Mock upstream hit EXACTLY ONCE despite 5 client requests!
        assert_eq!(bad_hits.load(Ordering::SeqCst), 1);

        // 3. model_not_found also trips 0-retry breaker cleanly
        let mnf_resp = client
            .post(&url)
            .json(&json!({ "model": "unknown-model-xyz", "input": [] }))
            .send()
            .await
            .unwrap();
        assert_eq!(mnf_resp.status(), StatusCode::BAD_REQUEST);
        assert_eq!(bad_hits.load(Ordering::SeqCst), 2);
        let mnf_body: Value = mnf_resp.json().await.unwrap();
        assert_eq!(mnf_body["error"]["code"], "model_not_found");
        assert_eq!(mnf_body["error"]["retry_allowed"], false);

        // 4. Verify diagnostics recorded just_compacted=true and ZERO sensitive canary leakage
        let diags = db.list_protocol_diagnostics(20, false).unwrap();
        assert!(diags.iter().any(|d| d.event_kind == "http_400_breaker" && d.just_compacted));
        let dump = serde_json::to_string(&diags).unwrap();
        assert!(!dump.contains("SECRET_PROMPT_CANARY_9988"));
        assert!(!dump.contains("SECRET_TOOL_OUTPUT_CANARY_7766"));
        assert!(!dump.contains("TRIGGER_UPSTREAM_400"));

        // 5. Clearing breaker allows retry after history repair
        state.clear_fatal_4xx_breakers();
        let after_clear = client.post(&url).json(&storm_payload).send().await.unwrap();
        assert_eq!(after_clear.status(), StatusCode::BAD_REQUEST);
        assert_eq!(bad_hits.load(Ordering::SeqCst), 3);
    }
}
