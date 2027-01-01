pub mod account_vault;
pub mod agent_registry;
pub mod asset_manager;
pub mod backup_updater;
pub mod db;
pub mod local_proxy;
pub mod model_catalog;
pub mod protocol_bridge;
pub mod responses_sanitizer;
pub mod security;
pub mod session_vault;
pub mod system_settings;
pub mod workspace_pty;

use account_vault::{AccountVault, AuthStateView};
use agent_registry::{
    AgentAdapterManifest, ApplyConfigResult, DetectedAgentStatus, EnvDoctorReport, ProbeResult,
};
use asset_manager::{InstallAssetOutcome, InstallAssetRequest, McpTestResult};
use backup_updater::{AppUpdateInfo, ConfigBundleResult, ImportBundleSummary};
use db::{
    AgentProfileRow, ArchivedMessageRow, ArchivedSessionRow, ConfigSnapshotRow, Database,
    InstalledAssetRow, McpServerRow, ProviderRow, ProxyAnalytics, ProxyLogRow, RoutingRuleRow,
    WorkspaceProjectRow,
};
use local_proxy::{LocalProxyState, ProxyBudgetConfig, ProxyStatusView};
use model_catalog::{ModelCatalogEntry, ProbedModelInfo};
use security::SecurityScanReport;
use serde_json::{json, Value};
use session_vault::{HandoffPackage, ScanSessionsResult};
use system_settings::{ClearCacheResult, CompactDbResult, StorageOverview, SystemPreferences};
use std::sync::Arc;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, State};
use workspace_pty::{GitDiffFile, PtySessionInfo, WorkspacePtyManager, WorktreeInfo};

pub struct AppState {
    pub db: Arc<Database>,
    pub vault: Arc<AccountVault>,
    pub proxy: Arc<LocalProxyState>,
    pub pty: Arc<WorkspacePtyManager>,
}

// ==================== 66code Account & BYOK Commands ====================

#[tauri::command]
fn get_cached_auth_state(state: State<'_, AppState>) -> AuthStateView {
    state.vault.build_cached_auth_state(&state.db)
}

#[tauri::command]
async fn get_auth_state(state: State<'_, AppState>) -> Result<AuthStateView, String> {
    let api_base = state.vault.api_base(&state.db);
    let web_base = state.vault.web_base(&state.db);
    let selected_key_id = state
        .db
        .get_setting("sixsixcode_selected_key_id")?
        .and_then(|s| s.parse::<i64>().ok());

    let keychain_fallback_warning = state.vault.is_using_fallback_storage();
    if state.vault.get_access_token().is_none() {
        state.vault.clear_cached_user(&state.db);
        return Ok(AuthStateView {
            logged_in: false,
            user: None,
            api_base,
            web_base,
            selected_key_id: None,
            keychain_fallback_warning,
            cached: false,
            auth_expired: false,
        });
    }

    match state
        .vault
        .api_request(&state.db, reqwest::Method::GET, "/auth/me", None, true)
        .await
    {
        Ok(user) => {
            state.vault.save_cached_user(&state.db, &user);
            Ok(AuthStateView {
                logged_in: true,
                user: Some(user),
                api_base,
                web_base,
                selected_key_id,
                keychain_fallback_warning,
                cached: false,
                auth_expired: false,
            })
        }
        Err(err) => {
            if account_vault::should_keep_session_on_auth_error(&err) {
                // Transient offline / timeout / 5xx: keep cached session seamlessly!
                Ok(AuthStateView {
                    logged_in: true,
                    user: state.vault.load_cached_user(&state.db),
                    api_base,
                    web_base,
                    selected_key_id,
                    keychain_fallback_warning,
                    cached: true,
                    auth_expired: false,
                })
            } else {
                // Explicit 401/403 after refresh failed: clear session & signal authExpired
                state.vault.clear_66code_session_binding(&state.db);
                state.proxy.invalidate_provider_sessions("66code-official");
                Ok(AuthStateView {
                    logged_in: false,
                    user: None,
                    api_base,
                    web_base,
                    selected_key_id: None,
                    keychain_fallback_warning,
                    cached: false,
                    auth_expired: true,
                })
            }
        }
    }
}

#[tauri::command]
async fn login_66code(
    state: State<'_, AppState>,
    email: String,
    password: String,
) -> Result<Value, String> {
    let data = state.vault.login(&state.db, &email, &password).await?;
    if data.get("requires_2fa").and_then(|v| v.as_bool()) != Some(true)
        && data.get("access_token").and_then(|v| v.as_str()).is_some()
    {
        state.vault.clear_selected_66code_key(&state.db);
        state.proxy.invalidate_provider_sessions("66code-official");
    }
    Ok(data)
}

#[tauri::command]
async fn login_66code_2fa(
    state: State<'_, AppState>,
    temp_token: String,
    totp_code: String,
) -> Result<Value, String> {
    let data = state
        .vault
        .login_2fa(&state.db, &temp_token, &totp_code)
        .await?;
    if data.get("access_token").and_then(|v| v.as_str()).is_some() {
        state.vault.clear_selected_66code_key(&state.db);
        state.proxy.invalidate_provider_sessions("66code-official");
    }
    Ok(data)
}

#[tauri::command]
async fn start_desktop_oauth(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    provider: String,
) -> Result<String, String> {
    let provider_for_ev = provider.clone();
    state
        .vault
        .start_desktop_oauth_with_callback(Arc::clone(&state.db), &provider, move |ok, error| {
            let _ = app.emit(
                "auth:oauth-complete",
                json!({
                    "ok": ok,
                    "provider": provider_for_ev,
                    "error": error
                }),
            );
        })
        .await
}

#[tauri::command]
async fn logout_66code(state: State<'_, AppState>) -> Result<(), String> {
    let _ = state
        .vault
        .api_request(&state.db, reqwest::Method::POST, "/auth/logout", None, true)
        .await;
    state.vault.clear_66code_session_binding(&state.db);
    state.proxy.invalidate_provider_sessions("66code-official");
    Ok(())
}

#[tauri::command]
async fn list_66code_keys(state: State<'_, AppState>) -> Result<Value, String> {
    state
        .vault
        .api_request(
            &state.db,
            reqwest::Method::GET,
            "/keys?page=1&page_size=50",
            None,
            true,
        )
        .await
}

#[tauri::command]
async fn list_66code_groups(state: State<'_, AppState>) -> Result<Value, String> {
    state
        .vault
        .api_request(
            &state.db,
            reqwest::Method::GET,
            "/groups/available",
            None,
            true,
        )
        .await
}

#[tauri::command]
async fn create_66code_key(
    state: State<'_, AppState>,
    name: String,
    group_id: Option<i64>,
    quota: Option<f64>,
    expires_in_days: Option<i64>,
    allowed_models: Option<Vec<String>>,
) -> Result<Value, String> {
    let mut payload = json!({ "name": name });
    if let Some(gid) = group_id.filter(|v| *v > 0) {
        payload["group_id"] = json!(gid);
    }
    if let Some(q) = quota.filter(|v| *v > 0.0) {
        payload["quota"] = json!(q);
    }
    if let Some(d) = expires_in_days.filter(|v| *v > 0) {
        payload["expires_in_days"] = json!(d);
    }
    if let Some(models) = allowed_models.filter(|v| !v.is_empty()) {
        payload["allowed_models"] = json!(models);
    }
    state
        .vault
        .api_request(&state.db, reqwest::Method::POST, "/keys", Some(payload), true)
        .await
}

#[tauri::command]
async fn update_66code_key(
    state: State<'_, AppState>,
    key_id: i64,
    name: Option<String>,
    group_id: Option<i64>,
    quota: Option<f64>,
    allowed_models: Option<Vec<String>>,
) -> Result<Value, String> {
    let mut payload = json!({});
    if let Some(n) = name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        payload["name"] = json!(n);
    }
    if let Some(gid) = group_id.filter(|v| *v > 0) {
        payload["group_id"] = json!(gid);
    }
    if let Some(q) = quota {
        payload["quota"] = json!(q.max(0.0));
    }
    if let Some(models) = allowed_models {
        payload["allowed_models"] = json!(models);
    }
    state
        .vault
        .api_request(
            &state.db,
            reqwest::Method::PUT,
            &format!("/keys/{key_id}"),
            Some(payload),
            true,
        )
        .await
}

#[tauri::command]
async fn probe_provider_models_cmd(
    state: State<'_, AppState>,
    provider_id: Option<String>,
    base_url: Option<String>,
    api_key: Option<String>,
    api_format: Option<String>,
    include_non_chat: Option<bool>,
) -> Result<Vec<ProbedModelInfo>, String> {
    let mut resolved_url = base_url.unwrap_or_default().trim().to_string();
    let mut resolved_key = api_key.unwrap_or_default().trim().to_string();
    let mut resolved_fmt = api_format;

    if let Some(pid) = provider_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(providers) = state.db.list_providers() {
            if let Some(p) = providers.into_iter().find(|p| p.id == pid) {
                if resolved_url.is_empty() {
                    resolved_url = p.base_url;
                }
                if resolved_fmt.is_none() && p.api_format != "auto" {
                    resolved_fmt = Some(p.api_format);
                }
            }
        }
        if resolved_key.is_empty() {
            if let Some(secret) = state.vault.resolve_provider_key(&state.db, pid) {
                resolved_key = secret;
            }
        }
    }

    if resolved_url.is_empty() {
        resolved_url = state.vault.api_base(&state.db);
    }

    let client = system_settings::build_http_client(&state.db, 20)?;

    let probed = model_catalog::probe_provider_models(
        &client,
        &resolved_url,
        &resolved_key,
        resolved_fmt.as_deref(),
        include_non_chat.unwrap_or(false),
    )
    .await?;

    // Sync live canonical `/v1/models` IDs into the local proxy casing normalizer
    let cache_pid = provider_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("66code-official");
    let canonical_ids: Vec<String> = probed.iter().map(|m| m.id.clone()).collect();
    state.proxy.set_canonical_models(cache_pid, &canonical_ids);
    Ok(probed)
}

#[tauri::command]
fn get_official_model_spec_cmd(model_id: String) -> model_catalog::OfficialModelSpec {
    model_catalog::resolve_official_model_spec(&model_id, None)
}

#[tauri::command]
fn get_model_catalog_cmd(
    state: State<'_, AppState>,
    scope_id: String,
) -> Result<Vec<ModelCatalogEntry>, String> {
    Ok(model_catalog::load_model_catalog(&state.db, &scope_id))
}

#[tauri::command]
fn save_model_catalog_cmd(
    state: State<'_, AppState>,
    scope_id: String,
    entries: Vec<ModelCatalogEntry>,
) -> Result<Vec<ModelCatalogEntry>, String> {
    model_catalog::save_model_catalog(&state.db, &scope_id, entries)
}

#[tauri::command]
async fn delete_66code_key(state: State<'_, AppState>, key_id: i64) -> Result<Value, String> {
    let res = state
        .vault
        .api_request(
            &state.db,
            reqwest::Method::DELETE,
            &format!("/keys/{key_id}"),
            None,
            true,
        )
        .await?;
    let selected = state
        .db
        .get_setting("sixsixcode_selected_key_id")
        .ok()
        .flatten()
        .and_then(|s| s.parse::<i64>().ok());
    if selected == Some(key_id) {
        state.vault.clear_selected_66code_key(&state.db);
        state.proxy.invalidate_provider_sessions("66code-official");
    }
    Ok(res)
}

#[tauri::command]
fn select_active_66code_key(
    state: State<'_, AppState>,
    key_id: i64,
    raw_key: String,
) -> Result<(), String> {
    state.vault.store_secret("66code:selected_api_key", &raw_key)?;
    state
        .db
        .set_setting("sixsixcode_selected_key_id", &key_id.to_string())?;
    let api_base = state.vault.api_base(&state.db);
    let _ = state.vault.save_byok_provider(
        &state.db,
        "66code-official".into(),
        "66code (主力直连)".into(),
        "66code".into(),
        api_base,
        Some(raw_key),
        1,
        true,
    );
    let _ = state.db.set_setting("active_provider_id", "66code-official");
    Ok(())
}

#[tauri::command]
fn get_active_provider_cmd(state: State<'_, AppState>) -> Result<String, String> {
    let saved = state
        .db
        .get_setting("active_provider_id")?
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let providers = state.db.list_providers()?;
    if let Some(pid) = saved {
        if providers.iter().any(|p| p.id == pid && p.enabled && !p.api_key_masked.is_empty()) {
            return Ok(pid);
        }
    }
    let logged_in = state.vault.get_access_token().is_some();
    if logged_in {
        if let Some(p) = providers
            .iter()
            .find(|p| p.id == "66code-official" && p.enabled && !p.api_key_masked.is_empty())
        {
            return Ok(p.id.clone());
        }
    }
    if let Some(p) = providers
        .iter()
        .find(|p| !p.is_builtin_66code && p.enabled && !p.api_key_masked.is_empty())
    {
        return Ok(p.id.clone());
    }
    Ok(providers
        .first()
        .map(|p| p.id.clone())
        .unwrap_or_else(|| "66code-official".into()))
}

#[tauri::command]
fn set_active_provider_cmd(state: State<'_, AppState>, provider_id: String) -> Result<String, String> {
    let pid = provider_id.trim().to_string();
    let providers = state.db.list_providers()?;
    let target = providers
        .into_iter()
        .find(|p| p.id == pid)
        .ok_or_else(|| "未找到该密钥供应商".to_string())?;
    let key = state
        .vault
        .resolve_provider_key(&state.db, &target.id)
        .filter(|k| !k.trim().is_empty())
        .ok_or_else(|| "该供应商尚未填写有效的 API Key".to_string())?;
    let _ = key;
    state.db.set_setting("active_provider_id", &target.id)?;
    Ok(target.id)
}

#[tauri::command]
fn get_provider_raw_key_cmd(state: State<'_, AppState>, provider_id: String) -> Result<String, String> {
    state
        .vault
        .resolve_provider_key(&state.db, provider_id.trim())
        .filter(|k| !k.trim().is_empty())
        .ok_or_else(|| "未找到该接口的 API Key".to_string())
}

#[tauri::command]
async fn get_66code_checkout_info(state: State<'_, AppState>) -> Result<Value, String> {
    state
        .vault
        .api_request(
            &state.db,
            reqwest::Method::GET,
            "/payment/checkout-info",
            None,
            true,
        )
        .await
}

#[tauri::command]
async fn create_66code_order(
    state: State<'_, AppState>,
    amount: f64,
    payment_type: String,
) -> Result<Value, String> {
    state
        .vault
        .api_request(
            &state.db,
            reqwest::Method::POST,
            "/payment/orders",
            Some(json!({ "amount": amount, "payment_type": payment_type })),
            true,
        )
        .await
}

#[tauri::command]
async fn verify_66code_order(
    state: State<'_, AppState>,
    out_trade_no: String,
) -> Result<Value, String> {
    state
        .vault
        .api_request(
            &state.db,
            reqwest::Method::POST,
            "/payment/orders/verify",
            Some(json!({ "out_trade_no": out_trade_no })),
            true,
        )
        .await
}

#[tauri::command]
async fn redeem_66code_code(state: State<'_, AppState>, code: String) -> Result<Value, String> {
    state
        .vault
        .api_request(
            &state.db,
            reqwest::Method::POST,
            "/redeem",
            Some(json!({ "code": code.trim() })),
            true,
        )
        .await
}

#[tauri::command]
async fn get_66code_pricing(state: State<'_, AppState>) -> Result<Value, String> {
    state
        .vault
        .api_request(
            &state.db,
            reqwest::Method::GET,
            "/pricing/models",
            None,
            false,
        )
        .await
}

pub fn classify_channel_health(raw: &Value) -> &'static str {
    let items = raw
        .get("channels")
        .or_else(|| raw.get("items"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let total = items.len();
    if total == 0 {
        return "offline";
    }
    let mut operational = 0usize;
    let mut degraded = 0usize;
    for c in &items {
        let primary = c
            .get("primary_status")
            .or_else(|| c.get("status"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let healthy_flag = c.get("healthy").and_then(|v| v.as_bool()).unwrap_or(false);
        if matches!(
            primary.as_str(),
            "operational" | "healthy" | "ok" | "online" | "active"
        ) || (primary.is_empty() && healthy_flag)
        {
            operational += 1;
        } else if matches!(primary.as_str(), "degraded" | "warning" | "partial") {
            degraded += 1;
        }
    }
    if operational == total {
        "operational"
    } else if operational > 0 || degraded > 0 {
        "degraded"
    } else {
        "offline"
    }
}

#[tauri::command]
async fn get_66code_channel_status(state: State<'_, AppState>) -> Result<Value, String> {
    let started = std::time::Instant::now();
    let res = state
        .vault
        .api_request(
            &state.db,
            reqwest::Method::GET,
            "/model-plaza/channel-status",
            None,
            false,
        )
        .await;
    let latency_ms = started.elapsed().as_millis() as i64;
    // Sanitize: NEVER expose raw internal channel/pool names to end users!
    match res {
        Ok(raw) => {
            let overall = classify_channel_health(&raw);
            Ok(json!({
                "overall": overall,
                "latencyMs": latency_ms,
                "checkedAt": chrono::Utc::now().to_rfc3339(),
            }))
        }
        Err(_) => Ok(json!({
            "overall": "offline",
            "latencyMs": latency_ms,
            "checkedAt": chrono::Utc::now().to_rfc3339(),
        })),
    }
}

#[tauri::command]
async fn stop_running_agent_cmd(agent_id: String) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || agent_registry::stop_running_agent_process(&agent_id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn launch_agent_app_cmd(
    state: State<'_, AppState>,
    agent_id: String,
    project_path: Option<String>,
    restart_if_running: Option<bool>,
) -> Result<String, String> {
    // Resolve active API Key + Base URL so EVERY launched CLI / GUI process receives
    // full environment variables (ANTHROPIC_*, OPENAI_*, DEEPSEEK_*, GEMINI_*) automatically!
    let env_ctx = (|| -> Option<agent_registry::LaunchEnvContext> {
        let proxy_status = state.proxy.status();
        if proxy_status.global_takeover_enabled && proxy_status.running {
            return Some(agent_registry::LaunchEnvContext {
                base_url: proxy_status.base_url,
                api_key: "codedeck-local-proxy".into(),
                model: None,
            });
        }

        let providers = state.db.list_providers().ok()?;
        let active_pid = state
            .db
            .get_setting("active_provider_id")
            .ok()
            .flatten()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let logged_in = state.vault.get_access_token().is_some();
        let chosen = active_pid
            .as_deref()
            .and_then(|pid| {
                providers
                    .iter()
                    .find(|p| p.id == pid && p.enabled && !p.api_key_masked.is_empty())
            })
            .or_else(|| {
                if logged_in {
                    providers
                        .iter()
                        .find(|p| p.id == "66code-official" && p.enabled && !p.api_key_masked.is_empty())
                        .or_else(|| {
                            providers
                                .iter()
                                .find(|p| !p.is_builtin_66code && p.enabled && !p.api_key_masked.is_empty())
                        })
                } else {
                    providers
                        .iter()
                        .find(|p| !p.is_builtin_66code && p.enabled && !p.api_key_masked.is_empty())
                }
            })?;
        let key = state.vault.resolve_provider_key(&state.db, &chosen.id)?;
        if key.trim().is_empty() {
            return None;
        }
        Some(agent_registry::LaunchEnvContext {
            base_url: chosen.base_url.clone(),
            api_key: key,
            model: None,
        })
    })();

    let should_restart = restart_if_running.unwrap_or(true);
    tokio::task::spawn_blocking(move || {
        agent_registry::launch_agent_app_with_options(
            &agent_id,
            project_path.as_deref(),
            env_ctx.as_ref(),
            should_restart,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_66code_usage_dashboard(state: State<'_, AppState>) -> Result<Value, String> {
    state
        .vault
        .api_request(
            &state.db,
            reqwest::Method::GET,
            "/usage/dashboard/stats",
            None,
            true,
        )
        .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn get_66code_cloud_usage_cmd(
    state: State<'_, AppState>,
    start_date: String,
    end_date: String,
    granularity: Option<String>,
    timezone: Option<String>,
    since_ts: Option<i64>,
    until_ts: Option<i64>,
) -> Result<Value, String> {
    let gran = granularity.unwrap_or_else(|| "day".into());
    let tz = timezone.unwrap_or_else(|| "Asia/Shanghai".into());
    let q_base = format!(
        "start_date={}&end_date={}&timezone={}",
        urlencoding::encode(&start_date),
        urlencoding::encode(&end_date),
        urlencoding::encode(&tz),
    );
    let snap_path = format!(
        "/usage/dashboard/snapshot-v2?{q_base}&granularity={}&include_trend=true&include_model_stats=true",
        urlencoding::encode(&gran)
    );
    let stats_path = format!("/usage/stats?{q_base}");
    let logs_path = format!("/usage?{q_base}&page=1&page_size=50");

    let (dash_res, snap_res, stats_res, logs_res) = tokio::join!(
        state
            .vault
            .api_request(&state.db, reqwest::Method::GET, "/usage/dashboard/stats", None, true),
        state
            .vault
            .api_request(&state.db, reqwest::Method::GET, &snap_path, None, true),
        state
            .vault
            .api_request(&state.db, reqwest::Method::GET, &stats_path, None, true),
        state
            .vault
            .api_request(&state.db, reqwest::Method::GET, &logs_path, None, true),
    );

    if dash_res.is_err() && snap_res.is_err() && stats_res.is_err() && logs_res.is_err() {
        return Err(dash_res
            .err()
            .unwrap_or_else(|| "获取 66code 云端用量失败".to_string()));
    }

    let dash = dash_res.unwrap_or_else(|_| json!({}));
    let snap = snap_res.unwrap_or_else(|_| json!({}));
    let stats = stats_res.unwrap_or_else(|_| json!({}));
    let logs_raw = logs_res.unwrap_or_else(|_| json!({}));

    let min_ts = since_ts.unwrap_or(0);
    let max_ts = until_ts.unwrap_or(i64::MAX);

    let mut daily_points: Vec<Value> = Vec::new();
    let mut sum_trend_req = 0i64;
    let mut sum_trend_in = 0i64;
    let mut sum_trend_out = 0i64;
    let mut sum_trend_cache = 0i64;
    let mut sum_trend_cost = 0.0f64;

    if let Some(arr) = snap.get("trend").and_then(|v| v.as_array()) {
        for pt in arr {
            let date_str = pt.get("date").and_then(|v| v.as_str()).unwrap_or("").to_string();
            // For rolling 24h hourly queries, filter hourly points strictly inside [min_ts, max_ts] when parseable
            if gran == "hour" && since_ts.is_some() {
                if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&date_str) {
                    let ts = dt.timestamp();
                    if ts < min_ts - 3600 || ts > max_ts + 3600 {
                        continue;
                    }
                } else if let Ok(naive) = chrono::NaiveDateTime::parse_from_str(&date_str, "%Y-%m-%d %H:%M:%S")
                    .or_else(|_| chrono::NaiveDateTime::parse_from_str(&date_str, "%Y-%m-%d %H:%M"))
                {
                    if let Some(local_dt) = chrono::TimeZone::from_local_datetime(
                        chrono::Local::now().offset(),
                        &naive,
                    )
                    .single()
                    {
                        let ts = local_dt.timestamp();
                        if ts < min_ts - 3600 || ts > max_ts + 3600 {
                            continue;
                        }
                    }
                }
            }
            let reqs = pt.get("requests").and_then(|v| v.as_i64()).unwrap_or(0);
            let inp = pt.get("input_tokens").and_then(|v| v.as_i64()).unwrap_or(0);
            let outp = pt.get("output_tokens").and_then(|v| v.as_i64()).unwrap_or(0);
            let cache_r = pt.get("cache_read_tokens").and_then(|v| v.as_i64()).unwrap_or(0);
            let cost = pt
                .get("actual_cost")
                .or_else(|| pt.get("cost"))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            sum_trend_req += reqs;
            sum_trend_in += inp;
            sum_trend_out += outp;
            sum_trend_cache += cache_r;
            sum_trend_cost += cost;
            daily_points.push(json!({
                "day": date_str,
                "requests": reqs,
                "inputTokens": inp,
                "outputTokens": outp,
                "costYuan": cost,
            }));
        }
    }

    let mut by_model: Vec<Value> = Vec::new();
    if let Some(arr) = snap.get("models").and_then(|v| v.as_array()) {
        for m in arr {
            let name = m.get("model").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if name.is_empty() {
                continue;
            }
            by_model.push(json!({
                "model": name,
                "requests": m.get("requests").and_then(|v| v.as_i64()).unwrap_or(0),
                "inputTokens": m.get("input_tokens").and_then(|v| v.as_i64()).unwrap_or(0),
                "outputTokens": m.get("output_tokens").and_then(|v| v.as_i64()).unwrap_or(0),
                "costYuan": m.get("actual_cost").or_else(|| m.get("cost")).and_then(|v| v.as_f64()).unwrap_or(0.0),
            }));
        }
    }

    let mut parsed_logs: Vec<Value> = Vec::new();
    if let Some(items) = logs_raw.get("items").and_then(|v| v.as_array()) {
        for item in items {
            let created = item.get("created_at").and_then(|v| v.as_str()).unwrap_or("");
            let ts = chrono::DateTime::parse_from_rfc3339(created)
                .map(|d| d.timestamp())
                .unwrap_or_else(|_| chrono::Utc::now().timestamp());
            if since_ts.is_some() && (ts < min_ts || ts > max_ts) {
                continue;
            }
            let model = item.get("model").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let ua = item
                .get("user_agent")
                .and_then(|v| v.as_str())
                .unwrap_or("66code-cloud");
            let agent_guess = {
                let u = ua.to_ascii_lowercase();
                if u.contains("codex") {
                    "codex"
                } else if u.contains("claude") {
                    "claude-code"
                } else if u.contains("cursor") {
                    "cursor-ide"
                } else if u.contains("gemini") {
                    "gemini-cli"
                } else if u.contains("dsh") || u.contains("deepseek") {
                    "dsh"
                } else {
                    "66code"
                }
            };
            parsed_logs.push(json!({
                "id": item.get("id").and_then(|v| v.as_i64()).map(|n| n.to_string()).unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
                "ts": ts,
                "sessionToken": null,
                "agentId": agent_guess,
                "requestedModel": model,
                "routedModel": model,
                "providerId": "66code-official",
                "statusCode": 200,
                "ttftMs": item.get("first_token_ms").and_then(|v| v.as_i64()).unwrap_or(0),
                "durationMs": item.get("duration_ms").and_then(|v| v.as_i64()).unwrap_or(0),
                "inputTokens": item.get("input_tokens").and_then(|v| v.as_i64()).unwrap_or(0),
                "outputTokens": item.get("output_tokens").and_then(|v| v.as_i64()).unwrap_or(0),
                "cacheReadTokens": item.get("cache_read_tokens").and_then(|v| v.as_i64()).unwrap_or(0),
                "cacheWriteTokens": item.get("cache_creation_tokens").and_then(|v| v.as_i64()).unwrap_or(0),
                "translatedProtocol": null,
                "estimatedCostYuan": item.get("actual_cost").or_else(|| item.get("total_cost")).and_then(|v| v.as_f64()).unwrap_or(0.0),
                "routeReason": "66code-cloud",
                "errorHint": null,
            }));
        }
    }

    // Use rolling-24h filtered trend sums when gran=="hour" && since_ts.is_some(); otherwise authoritative /usage/stats
    let use_trend_totals = gran == "hour" && since_ts.is_some() && !daily_points.is_empty();
    let total_requests = if use_trend_totals {
        sum_trend_req
    } else {
        stats.get("total_requests").and_then(|v| v.as_i64()).unwrap_or(sum_trend_req)
    };
    let total_input_tokens = if use_trend_totals {
        sum_trend_in
    } else {
        stats.get("total_input_tokens").and_then(|v| v.as_i64()).unwrap_or(sum_trend_in)
    };
    let total_output_tokens = if use_trend_totals {
        sum_trend_out
    } else {
        stats.get("total_output_tokens").and_then(|v| v.as_i64()).unwrap_or(sum_trend_out)
    };
    let total_cache_read_tokens = if use_trend_totals {
        sum_trend_cache
    } else {
        stats
            .get("total_cache_read_tokens")
            .or_else(|| stats.get("total_cache_tokens"))
            .and_then(|v| v.as_i64())
            .unwrap_or(sum_trend_cache)
    };
    let total_cost_yuan = if use_trend_totals {
        sum_trend_cost
    } else {
        stats
            .get("total_actual_cost")
            .or_else(|| stats.get("total_cost"))
            .and_then(|v| v.as_f64())
            .unwrap_or(sum_trend_cost)
    };

    let today_spend_yuan = dash
        .get("today_actual_cost")
        .or_else(|| dash.get("today_cost"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let today_requests = dash
        .get("today_requests")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let today_tokens = dash
        .get("today_tokens")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let rpm = dash.get("rpm").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let tpm = dash.get("tpm").and_then(|v| v.as_f64()).unwrap_or(0.0);

    Ok(json!({
        "todaySpendYuan": today_spend_yuan,
        "todayRequests": today_requests,
        "todayTokens": today_tokens,
        "rpm": rpm,
        "tpm": tpm,
        "analytics": {
            "totalRequests": total_requests,
            "totalInputTokens": total_input_tokens,
            "totalOutputTokens": total_output_tokens,
            "totalCacheReadTokens": total_cache_read_tokens,
            "totalCostYuan": total_cost_yuan,
            "daily": daily_points,
            "byModel": by_model,
            "byAgent": []
        },
        "logs": parsed_logs
    }))
}

#[tauri::command]
async fn run_downgrade_question(
    state: State<'_, AppState>,
    provider_id: String,
    model: String,
    protocol: String,
    prompt: String,
    max_tokens: u32,
) -> Result<Value, String> {
    let providers = state.db.list_providers()?;
    let provider = providers
        .into_iter()
        .find(|p| p.id == provider_id)
        .ok_or_else(|| "未找到供应商".to_string())?;
    let api_key = state
        .vault
        .resolve_provider_key(&state.db, &provider.id)
        .ok_or_else(|| "该供应商尚未绑定 API Key".to_string())?;

    let (answer, latency_ms, input_tokens, output_tokens) = state
        .vault
        .run_inference_prompt(
            &provider.base_url,
            &api_key,
            &model,
            &protocol,
            &prompt,
            max_tokens,
        )
        .await?;

    Ok(json!({
        "answer": answer,
        "latencyMs": latency_ms,
        "inputTokens": input_tokens,
        "outputTokens": output_tokens
    }))
}

#[tauri::command]
fn list_providers(state: State<'_, AppState>) -> Result<Vec<ProviderRow>, String> {
    state.db.list_providers()
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn save_provider(
    state: State<'_, AppState>,
    id: String,
    name: String,
    kind: String,
    api_format: Option<String>,
    base_url: String,
    api_key: Option<String>,
    priority: i32,
) -> Result<ProviderRow, String> {
    let is_builtin = id == "66code-official";
    let fmt = api_format.unwrap_or_else(|| match kind.as_str() {
        "anthropic" => "anthropic".into(),
        "openai" | "deepseek" => "openai-chat".into(),
        _ => "auto".into(),
    });
    state.vault.save_byok_provider_with_format(
        &state.db,
        id,
        name,
        kind,
        fmt,
        base_url,
        api_key,
        priority,
        is_builtin,
    )
}

#[tauri::command]
fn delete_provider(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.vault.delete_secret(&format!("provider:{id}"));
    state.proxy.invalidate_provider_sessions(&id);
    if state
        .db
        .get_setting("active_provider_id")
        .ok()
        .flatten()
        .as_deref()
        == Some(id.as_str())
    {
        let _ = state.db.set_setting("active_provider_id", "66code-official");
    }
    state.db.delete_provider(&id)
}

#[tauri::command]
fn list_agent_profiles(
    state: State<'_, AppState>,
    agent_id: Option<String>,
) -> Result<Vec<AgentProfileRow>, String> {
    state.db.list_agent_profiles(agent_id.as_deref())
}

#[tauri::command]
fn save_agent_profile(
    state: State<'_, AppState>,
    profile: AgentProfileRow,
) -> Result<(), String> {
    state.db.upsert_agent_profile(&profile)
}

// ==================== Agent Registry & Official Installer ====================

#[tauri::command]
async fn detect_agents(
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
) -> Result<Vec<DetectedAgentStatus>, String> {
    let db = Arc::clone(&state.db);
    let force = force_refresh.unwrap_or(false);
    tokio::task::spawn_blocking(move || agent_registry::detect_all_agents_cached(&db, force))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_env_doctor() -> Result<EnvDoctorReport, String> {
    tokio::task::spawn_blocking(agent_registry::run_env_doctor)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn install_agent_official(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    agent_id: String,
    use_china_mirror: bool,
) -> Result<String, String> {
    let res =
        agent_registry::install_agent_official(app, &state.db, &agent_id, use_china_mirror).await;
    agent_registry::invalidate_agent_caches();
    res
}

#[tauri::command]
async fn install_prerequisite_cmd(app: tauri::AppHandle, runtime: String) -> Result<String, String> {
    agent_registry::install_prerequisite(app, &runtime).await
}

#[tauri::command]
async fn apply_agent_config_cmd(
    state: State<'_, AppState>,
    agent_id: String,
    provider_id: String,
    model: Option<String>,
    use_local_proxy: bool,
) -> Result<ApplyConfigResult, String> {
    let providers = state.db.list_providers()?;
    let provider = providers
        .into_iter()
        .find(|p| p.id == provider_id)
        .ok_or_else(|| "供应商不存在".to_string())?;
    let key = state
        .vault
        .resolve_provider_key(&state.db, &provider.id)
        .ok_or_else(|| "该供应商尚未配置 API Key，请先选择 66code Key 或填写 BYOK Key".to_string())?;

    let catalog_scope = model_catalog::resolve_scope_for_provider(&state.db, &provider.id);

    // Self-heal for ALL agents: if the active 66code key was bound by an older CodeDeck build
    // to a single-vendor `pool-*` group (e.g. `pool-deepseek-unlimited`) instead of `66code-全量组`,
    // automatically rebind it to `66code-全量组` via official `PUT /keys/{id}` BEFORE probing models
    // or writing any agent config (Codex, Claude Code, DSH, OpenCode, Cursor, etc.)!
    if provider.id == "66code-official" {
        if let Some(kid) = state
            .db
            .get_setting("sixsixcode_selected_key_id")
            .ok()
            .flatten()
            .and_then(|s| s.trim().parse::<i64>().ok())
        {
            let (keys_res, groups_res) = tokio::join!(
                state.vault.api_request(
                    &state.db,
                    reqwest::Method::GET,
                    "/keys?page=1&page_size=50",
                    None,
                    true,
                ),
                state.vault.api_request(
                    &state.db,
                    reqwest::Method::GET,
                    "/groups/available",
                    None,
                    true,
                ),
            );
            if let (Ok(keys_val), Ok(groups_val)) = (keys_res, groups_res) {
                let groups_arr = groups_val
                    .as_array()
                    .or_else(|| groups_val.get("items").and_then(|v| v.as_array()))
                    .or_else(|| groups_val.get("data").and_then(|v| v.as_array()));
                let keys_arr = keys_val
                    .get("items")
                    .and_then(|v| v.as_array())
                    .or_else(|| keys_val.as_array());
                if let (Some(g_arr), Some(k_arr)) = (groups_arr, keys_arr) {
                    let full_gid = g_arr
                        .iter()
                        .find(|g| {
                            g.get("subscription_type").and_then(|v| v.as_str())
                                != Some("subscription")
                                && g.get("name")
                                    .and_then(|v| v.as_str())
                                    .is_some_and(|n| n.contains("全量组") || n.contains("全量"))
                        })
                        .and_then(|g| g.get("id").and_then(|v| v.as_i64()));
                    if let (Some(target_gid), Some(active_k)) = (
                        full_gid,
                        k_arr
                            .iter()
                            .find(|k| k.get("id").and_then(|v| v.as_i64()) == Some(kid)),
                    ) {
                        let cur_gid = active_k.get("group_id").and_then(|v| v.as_i64());
                        let cur_gname = cur_gid.and_then(|gid| {
                            g_arr
                                .iter()
                                .find(|g| g.get("id").and_then(|v| v.as_i64()) == Some(gid))
                                .and_then(|g| g.get("name").and_then(|v| v.as_str()))
                        });
                        let wants_non_pool_models = active_k
                            .get("allowed_models")
                            .and_then(|v| v.as_array())
                            .map(|arr| {
                                arr.is_empty()
                                    || arr.iter().any(|m| {
                                        m.as_str().is_some_and(|s| {
                                            !s.to_ascii_lowercase().contains("deepseek")
                                        })
                                    })
                            })
                            .unwrap_or(true);
                        if cur_gid != Some(target_gid)
                            && cur_gname.is_some_and(|n| n.starts_with("pool-"))
                            && wants_non_pool_models
                        {
                            let mut payload = json!({ "group_id": target_gid });
                            if let Some(n) = active_k.get("name").and_then(|v| v.as_str()) {
                                payload["name"] = json!(n);
                            }
                            if let Some(q) = active_k.get("quota").and_then(|v| v.as_f64()) {
                                payload["quota"] = json!(q.max(0.0));
                            }
                            if let Some(am) = active_k.get("allowed_models") {
                                payload["allowed_models"] = am.clone();
                            }
                            let _ = state
                                .vault
                                .api_request(
                                    &state.db,
                                    reqwest::Method::PUT,
                                    &format!("/keys/{kid}"),
                                    Some(payload),
                                    true,
                                )
                                .await;
                        }
                    }
                }
            }
        }
    }

    // For Codex / ChatGPT Desktop: live-probe the active API Key's REAL `/models` list right before
    // writing `codedeck-model-catalog.json` (when model catalog management is enabled) so switching
    // keys ALWAYS produces the exact callable models of the selected key!
    let manage_codex_catalog = system_settings::load_preferences(&state.db).manage_codex_model_catalog;
    let live_codex_catalog = if matches!(agent_id.as_str(), "codex" | "chatgpt-app") && manage_codex_catalog {
        let fmt = if provider.api_format != "auto" {
            Some(provider.api_format.as_str())
        } else {
            None
        };
        if let Ok(client) = system_settings::build_http_client(&state.db, 6) {
            let probed = model_catalog::probe_provider_models(
                &client,
                &provider.base_url,
                &key,
                fmt,
                false,
            )
            .await
            .unwrap_or_default();

            if !probed.is_empty() {
                let canon_ids: Vec<String> = probed.iter().map(|m| m.id.clone()).collect();
                state.proxy.set_canonical_models(&provider.id, &canon_ids);
                let saved = model_catalog::load_model_catalog(&state.db, &catalog_scope);
                let merged = model_catalog::merge_live_models_with_saved_catalog(
                    &probed,
                    &saved,
                    model.as_deref(),
                );
                if merged.is_empty() {
                    None
                } else {
                    Some(merged)
                }
            } else {
                None
            }
        } else {
            None
        }
    } else {
        None
    };

    let (target_base, target_key, reason) = if use_local_proxy {
        let port = *state.proxy.port.lock().unwrap();
        (
            format!("http://127.0.0.1:{port}"),
            "codedeck-local-proxy".to_string(),
            "apply-local-proxy",
        )
    } else {
        (provider.base_url, key, "apply-direct-config")
    };

    let db = Arc::clone(&state.db);
    tokio::task::spawn_blocking(move || {
        agent_registry::apply_agent_config_with_live_catalog(
            &db,
            &agent_id,
            &target_base,
            &target_key,
            model.as_deref(),
            reason,
            Some(catalog_scope.as_str()),
            live_codex_catalog,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn list_config_snapshots(
    state: State<'_, AppState>,
    agent_id: Option<String>,
) -> Result<Vec<ConfigSnapshotRow>, String> {
    state.db.list_config_snapshots(agent_id.as_deref())
}

#[tauri::command]
fn restore_config_snapshot_cmd(
    state: State<'_, AppState>,
    snapshot_id: String,
) -> Result<String, String> {
    agent_registry::restore_config_snapshot(&state.db, &snapshot_id)
}

#[tauri::command]
fn inspect_codex_ownership_cmd(
    state: State<'_, AppState>,
) -> agent_registry::CodexOwnershipStatus {
    agent_registry::inspect_codex_config_ownership(&state.db)
}

#[tauri::command]
fn release_codex_takeover_cmd(
    state: State<'_, AppState>,
    only_if_external: Option<bool>,
) -> Result<agent_registry::CodexReleaseResult, String> {
    agent_registry::release_codex_takeover(&state.db, only_if_external.unwrap_or(false))
}

#[tauri::command]
async fn probe_agent_connection(
    state: State<'_, AppState>,
    provider_id: String,
    protocol: String,
    model: String,
) -> Result<ProbeResult, String> {
    let providers = state.db.list_providers()?;
    let provider = providers
        .into_iter()
        .find(|p| p.id == provider_id)
        .ok_or_else(|| "供应商不存在".to_string())?;
    let key = state
        .vault
        .resolve_provider_key(&state.db, &provider.id)
        .ok_or_else(|| "尚未绑定 API Key".to_string())?;
    Ok(agent_registry::probe_agent_endpoint(&provider.base_url, &key, &protocol, &model).await)
}

#[tauri::command]
fn import_custom_adapter_cmd(json_str: String) -> Result<AgentAdapterManifest, String> {
    agent_registry::import_custom_adapter(&json_str)
}

// ==================== Dual-Track Local Proxy Commands ====================

#[tauri::command]
fn get_proxy_status(state: State<'_, AppState>) -> ProxyStatusView {
    state.proxy.status()
}

#[tauri::command]
fn toggle_global_proxy(
    state: State<'_, AppState>,
    enabled: bool,
    agent_ids: Vec<String>,
) -> Result<ProxyStatusView, String> {
    state.proxy.set_global_takeover(enabled, &agent_ids)
}

#[tauri::command]
fn list_routing_rules(state: State<'_, AppState>) -> Result<Vec<RoutingRuleRow>, String> {
    state.db.list_routing_rules()
}

#[tauri::command]
fn save_routing_rule(state: State<'_, AppState>, rule: RoutingRuleRow) -> Result<(), String> {
    state.db.upsert_routing_rule(&rule)
}

#[tauri::command]
fn delete_routing_rule(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.db.delete_routing_rule(&id)
}

#[tauri::command]
fn get_proxy_budget(state: State<'_, AppState>) -> ProxyBudgetConfig {
    state.proxy.budget.lock().unwrap().clone()
}

#[tauri::command]
fn update_proxy_budget(
    state: State<'_, AppState>,
    budget: ProxyBudgetConfig,
) -> Result<(), String> {
    state.proxy.update_budget(budget)
}

#[tauri::command]
fn resume_proxy_budget(
    state: State<'_, AppState>,
    extra_yuan: Option<f64>,
    session_token: Option<String>,
) -> Result<ProxyBudgetConfig, String> {
    state
        .proxy
        .resume_budget_pause(extra_yuan, session_token.as_deref())
}

#[tauri::command]
fn list_proxy_logs(
    state: State<'_, AppState>,
    limit: i64,
    since_ts: Option<i64>,
    until_ts: Option<i64>,
) -> Result<Vec<ProxyLogRow>, String> {
    state
        .db
        .list_recent_proxy_logs_range(limit.clamp(1, 200), since_ts, until_ts)
}

#[tauri::command]
fn get_proxy_analytics(
    state: State<'_, AppState>,
    days: Option<i64>,
    since_ts: Option<i64>,
    until_ts: Option<i64>,
) -> Result<ProxyAnalytics, String> {
    state
        .db
        .get_proxy_analytics_range(days.unwrap_or(14), since_ts, until_ts)
}

#[tauri::command]
fn test_proxy_routing_cmd(
    state: State<'_, AppState>,
    requested_model: String,
    intent: Option<String>,
) -> Result<Value, String> {
    let rules = state.db.list_routing_rules()?;
    let eff_intent = intent
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("default");
    let matched = local_proxy::match_routing_rule(&rules, eff_intent, &requested_model);
    let rule_pid = matched
        .map(|r| r.target_provider_id.as_str())
        .filter(|s| !s.is_empty());
    let (up_pid, _kind, _fmt, up_base, up_key) =
        local_proxy::resolve_upstream(&state.proxy, None, rule_pid);
    let status = state.proxy.status();
    Ok(json!({
        "proxyRunning": status.running,
        "proxyBaseUrl": status.base_url,
        "globalTakeoverEnabled": status.global_takeover_enabled,
        "requestedModel": requested_model,
        "intent": eff_intent,
        "matched": matched.is_some(),
        "matchedRuleId": matched.map(|r| r.id.clone()),
        "matchedRuleName": matched.map(|r| r.name.clone()),
        "routedModel": matched.map(|r| r.target_model.clone()).unwrap_or_else(|| requested_model.clone()),
        "targetProviderId": up_pid,
        "targetBaseUrl": up_base,
        "hasUpstreamKey": !up_key.is_empty(),
        "estimatedSavingsPct": matched.map(|r| r.estimated_savings_pct).unwrap_or(0.0)
    }))
}

// ==================== Workspace PTY + Worktree + Diff Commands ====================

#[tauri::command]
fn list_workspaces(state: State<'_, AppState>) -> Result<Vec<WorkspaceProjectRow>, String> {
    state.db.list_workspaces()
}

#[tauri::command]
fn add_workspace(
    state: State<'_, AppState>,
    name: String,
    root_path: String,
) -> Result<WorkspaceProjectRow, String> {
    state.db.add_workspace(&name, &root_path, "main")
}

#[tauri::command]
fn remove_workspace(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.db.remove_workspace(&id)
}

#[tauri::command]
fn list_worktrees_cmd(repo_path: String) -> Result<Vec<WorktreeInfo>, String> {
    workspace_pty::list_worktrees(&repo_path)
}

#[tauri::command]
fn create_worktree_cmd(
    repo_path: String,
    branch_name: String,
    base_ref: Option<String>,
) -> Result<WorktreeInfo, String> {
    workspace_pty::create_worktree(&repo_path, &branch_name, base_ref.as_deref())
}

#[tauri::command]
fn remove_worktree_cmd(
    repo_path: String,
    worktree_path: String,
    force: bool,
) -> Result<(), String> {
    workspace_pty::remove_worktree(&repo_path, &worktree_path, force)
}

#[tauri::command]
fn get_worktree_diff_cmd(worktree_path: String) -> Result<Vec<GitDiffFile>, String> {
    workspace_pty::get_worktree_diff(&worktree_path)
}

#[tauri::command]
fn git_commit_worktree_cmd(
    worktree_path: String,
    message: String,
    stage_all: bool,
) -> Result<String, String> {
    workspace_pty::git_stage_and_commit(&worktree_path, &message, stage_all)
}

#[tauri::command]
fn open_external_tool_cmd(tool: String, target_path: String) -> Result<(), String> {
    workspace_pty::open_external_tool(&tool, &target_path)
}

#[tauri::command]
fn list_pty_sessions(state: State<'_, AppState>) -> Vec<PtySessionInfo> {
    state.pty.list_sessions()
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn spawn_pty_session(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    title: String,
    agent_id: String,
    project_path: String,
    worktree_path: String,
    branch: String,
    provider_id: String,
    model: Option<String>,
    use_local_proxy: bool,
    routing_enabled: bool,
    isolated_home: Option<String>,
    initial_command: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<PtySessionInfo, String> {
    let providers = state.db.list_providers()?;
    let (base_url, api_key) = providers
        .into_iter()
        .find(|p| p.id == provider_id)
        .map(|p| {
            let k = state
                .vault
                .resolve_provider_key(&state.db, &p.id)
                .unwrap_or_default();
            (p.base_url, k)
        })
        .unwrap_or_else(|| ("https://api.66code.cc".into(), String::new()));

    state.pty.spawn_session(
        app,
        Arc::clone(&state.proxy),
        title,
        agent_id,
        project_path,
        worktree_path,
        branch,
        provider_id,
        base_url,
        api_key,
        model,
        use_local_proxy,
        routing_enabled,
        isolated_home,
        initial_command,
        cols,
        rows,
    )
}

#[tauri::command]
fn write_pty_input(
    state: State<'_, AppState>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    state.pty.write_input(&session_id, &data)
}

#[tauri::command]
fn resize_pty(
    state: State<'_, AppState>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    state.pty.resize(&session_id, cols, rows)
}

#[tauri::command]
fn close_pty_session(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    state.pty.close_session(&state.proxy, &session_id)
}

// ==================== Local Session Vault Commands ====================

#[tauri::command]
fn scan_local_sessions(state: State<'_, AppState>) -> Result<ScanSessionsResult, String> {
    session_vault::scan_and_archive_local_sessions(&state.db)
}

#[tauri::command]
fn search_archived_sessions(
    state: State<'_, AppState>,
    query: Option<String>,
    agent_id: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<ArchivedSessionRow>, String> {
    state
        .db
        .search_sessions(query.as_deref(), agent_id.as_deref(), limit.unwrap_or(100))
}

#[tauri::command]
fn get_archived_session_messages(
    state: State<'_, AppState>,
    session_uuid: String,
) -> Result<Vec<ArchivedMessageRow>, String> {
    state.db.get_session_messages(&session_uuid)
}

#[tauri::command]
fn export_archived_session(
    state: State<'_, AppState>,
    session_uuid: String,
    format: String,
) -> Result<String, String> {
    session_vault::export_session(&state.db, &session_uuid, &format)
}

#[tauri::command]
fn build_handoff_package(
    state: State<'_, AppState>,
    session_uuid: String,
) -> Result<HandoffPackage, String> {
    session_vault::build_handoff_package(&state.db, &session_uuid)
}

#[tauri::command]
fn get_session_resume_cmd(
    state: State<'_, AppState>,
    session_uuid: String,
) -> Result<Value, String> {
    let (agent_id, project_path, command) =
        session_vault::build_resume_command(&state.db, &session_uuid)?;
    Ok(json!({
        "agentId": agent_id,
        "projectPath": project_path,
        "command": command
    }))
}

// ==================== Visual MCP Multi-Format Commands ====================

#[tauri::command]
fn list_mcp_servers_cmd(state: State<'_, AppState>) -> Result<Vec<McpServerRow>, String> {
    state.db.list_mcp_servers()
}

#[tauri::command]
fn save_mcp_server_cmd(
    state: State<'_, AppState>,
    server: McpServerRow,
) -> Result<Vec<String>, String> {
    asset_manager::save_and_sync_mcp_server(&state.db, server)
}

#[tauri::command]
fn toggle_mcp_server_cmd(
    state: State<'_, AppState>,
    slug: String,
    enabled: bool,
) -> Result<Vec<String>, String> {
    asset_manager::toggle_mcp_server(&state.db, &slug, enabled)
}

#[tauri::command]
fn delete_mcp_server_cmd(state: State<'_, AppState>, slug: String) -> Result<(), String> {
    asset_manager::delete_mcp_server_and_unsync(&state.db, &slug)
}

#[tauri::command]
async fn test_mcp_server_cmd(server: McpServerRow) -> McpTestResult {
    asset_manager::test_mcp_server(&server).await
}

// ==================== Bundle Migration & Auto-Updater Commands ====================

#[tauri::command]
fn export_config_bundle_cmd(
    state: State<'_, AppState>,
    include_secrets: bool,
    passphrase: Option<String>,
) -> Result<ConfigBundleResult, String> {
    backup_updater::export_config_bundle(
        &state.db,
        &state.vault,
        include_secrets,
        passphrase.as_deref(),
    )
}

#[tauri::command]
fn import_config_bundle_cmd(
    state: State<'_, AppState>,
    bundle_json: String,
    passphrase: Option<String>,
) -> Result<ImportBundleSummary, String> {
    backup_updater::import_config_bundle(
        &state.db,
        &state.vault,
        &bundle_json,
        passphrase.as_deref(),
    )
}

#[tauri::command]
async fn check_app_update_cmd(state: State<'_, AppState>) -> Result<AppUpdateInfo, String> {
    backup_updater::check_app_update(&state.vault.http).await
}

#[tauri::command]
async fn download_install_update_cmd(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    asset_url: String,
    asset_name: String,
) -> Result<String, String> {
    backup_updater::download_and_install_update(
        &app,
        &state.db,
        &state.vault.http,
        &asset_url,
        &asset_name,
    )
    .await
}

// ==================== System Settings, Auto-Launch & Cache Management ====================

#[tauri::command]
fn get_system_preferences_cmd(state: State<'_, AppState>) -> SystemPreferences {
    system_settings::load_preferences(&state.db)
}

#[tauri::command]
fn save_system_preferences_cmd(
    state: State<'_, AppState>,
    prefs: SystemPreferences,
) -> Result<SystemPreferences, String> {
    system_settings::save_preferences(&state.db, prefs)
}

#[tauri::command]
async fn get_storage_overview_cmd(state: State<'_, AppState>) -> Result<StorageOverview, String> {
    let db = Arc::clone(&state.db);
    tokio::task::spawn_blocking(move || system_settings::get_storage_overview(&db))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn open_local_directory_cmd(path: String) -> Result<String, String> {
    system_settings::open_directory_in_os(&path)
}

#[tauri::command]
async fn clear_local_cache_cmd(state: State<'_, AppState>) -> Result<ClearCacheResult, String> {
    let db = Arc::clone(&state.db);
    tokio::task::spawn_blocking(move || system_settings::clear_download_caches(&db))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn compact_vault_db_cmd(state: State<'_, AppState>) -> Result<CompactDbResult, String> {
    let db = Arc::clone(&state.db);
    tokio::task::spawn_blocking(move || {
        let (before_bytes, after_bytes) = db.compact_and_checkpoint()?;
        Ok(CompactDbResult {
            before_bytes,
            after_bytes,
            saved_bytes: before_bytes.saturating_sub(after_bytes),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

// ==================== Asset Manager & Security Gate Commands ====================

#[tauri::command]
fn scan_asset_security(path: String, content: String) -> SecurityScanReport {
    asset_manager::scan_candidate_content(&path, &content)
}

#[tauri::command]
fn list_installed_assets(state: State<'_, AppState>) -> Result<Vec<InstalledAssetRow>, String> {
    state.db.list_installed_assets()
}

#[tauri::command]
fn install_asset_cmd(
    state: State<'_, AppState>,
    req: InstallAssetRequest,
) -> Result<InstallAssetOutcome, String> {
    asset_manager::install_and_sync_asset(&state.db, req)
}

#[tauri::command]
fn delete_installed_asset_cmd(state: State<'_, AppState>, slug: String) -> Result<(), String> {
    state.db.delete_installed_asset(&slug)
}

#[tauri::command]
async fn fetch_github_asset_cmd(url_or_repo: String) -> Result<Value, String> {
    let (resolved_url, content) = asset_manager::fetch_github_skill_content(&url_or_repo).await?;
    let report = asset_manager::scan_candidate_content("SKILL.md", &content);
    Ok(json!({
        "resolvedUrl": resolved_url,
        "content": content,
        "scanReport": report
    }))
}

#[tauri::command]
fn get_app_setting(state: State<'_, AppState>, key: String) -> Result<Option<String>, String> {
    state.db.get_setting(&key)
}

#[tauri::command]
fn set_app_setting(
    state: State<'_, AppState>,
    key: String,
    value: String,
) -> Result<(), String> {
    state.db.set_setting(&key, &value)
}

#[tauri::command]
fn get_plaza_auth_token(state: State<'_, AppState>) -> Option<String> {
    state.vault.get_access_token()
}

// ==================== Protocol Sanitizer, Integrity Repair & Diagnostics ====================

#[tauri::command]
fn list_protocol_diagnostics_cmd(
    state: State<'_, AppState>,
    limit: Option<i64>,
    only_unresolved: Option<bool>,
) -> Result<Vec<responses_sanitizer::ProtocolDiagnosticEvent>, String> {
    state
        .db
        .list_protocol_diagnostics(limit.unwrap_or(50), only_unresolved.unwrap_or(false))
}

#[tauri::command]
fn resolve_protocol_incident_cmd(
    state: State<'_, AppState>,
    id: Option<String>,
) -> Result<(), String> {
    state.proxy.clear_fatal_4xx_breakers();
    state.db.resolve_protocol_diagnostics(id.as_deref())
}

#[tauri::command]
async fn scan_codex_session_integrity_cmd() -> Result<Vec<responses_sanitizer::CodexSessionIntegrityFile>, String> {
    tokio::task::spawn_blocking(responses_sanitizer::scan_codex_sessions_integrity)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn repair_codex_session_history_cmd(
    state: State<'_, AppState>,
    target_path: Option<String>,
) -> Result<responses_sanitizer::CodexSessionRepairReport, String> {
    let report = tokio::task::spawn_blocking(move || {
        responses_sanitizer::repair_codex_sessions(target_path.as_deref())
    })
    .await
    .map_err(|e| e.to_string())??;

    // Reset 4xx circuit breakers & mark active protocol incidents resolved after verified repair
    state.proxy.clear_fatal_4xx_breakers();
    if report.remaining_violations == 0 {
        let _ = state.db.resolve_protocol_diagnostics(None);
    }
    state.proxy.record_protocol_event(responses_sanitizer::ProtocolDiagnosticEvent {
        id: uuid::Uuid::new_v4().to_string(),
        ts: chrono::Utc::now().timestamp(),
        event_kind: "history_repaired".into(),
        app_version: env!("CARGO_PKG_VERSION").into(),
        agent_id: "codex".into(),
        client_ua: "codedeck-ui".into(),
        input_len: report.converted_injections + report.removed_orphans,
        body_bytes: 0,
        just_compacted: false,
        error_kind: None,
        retry_count: 0,
        items_meta: report.items_meta.clone(),
        summary_zh: format!(
            "已修复 {} 个本地会话文件（转换上下文注入 {} 项、清理孤儿输出 {} 项，已自动创建备份）。",
            report.repaired_files, report.converted_injections, report.removed_orphans
        ),
    });
    Ok(report)
}

#[tauri::command]
async fn build_clean_session_handoff_cmd(
    state: State<'_, AppState>,
    target_path: Option<String>,
) -> Result<responses_sanitizer::CleanSessionHandoffResult, String> {
    let res = tokio::task::spawn_blocking(move || {
        responses_sanitizer::build_clean_codex_handoff(target_path.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?;
    state.proxy.clear_fatal_4xx_breakers();
    let _ = state.db.resolve_protocol_diagnostics(None);
    Ok(res)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Suppress Windows system error popups ("This app can't run on your PC") during background CLI probes
    #[cfg(target_os = "windows")]
    {
        extern "system" {
            fn SetErrorMode(uMode: u32) -> u32;
        }
        unsafe {
            SetErrorMode(0x0001 | 0x8000);
        }
    }

    let db = Arc::new(Database::open_default().expect("failed to initialize CodeDeck SQLite DB"));
    let vault = Arc::new(AccountVault::new().expect("failed to initialize AccountVault"));
    let proxy = Arc::new(LocalProxyState::new(Arc::clone(&db), Arc::clone(&vault)));
    let pty = Arc::new(WorkspacePtyManager::new());

    let proxy_for_boot = Arc::clone(&proxy);
    let proxy_for_exit = Arc::clone(&proxy);
    let vault_for_prewarm = Arc::clone(&vault);
    let db_for_archiver = Arc::clone(&db);
    let db_for_boot = Arc::clone(&db);
    let db_for_window = Arc::clone(&db);
    let db_for_exit = Arc::clone(&db);

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(AppState {
            db,
            vault,
            proxy,
            pty,
        })
        .setup(move |app| {
            // Pre-warm OS Keychain tokens into memory cache immediately on a background thread
            std::thread::spawn(move || {
                vault_for_prewarm.prewarm_token_cache();
            });

            // Attach Tauri AppHandle so proxy can emit real-time sanitized `protocol:incident` events
            proxy_for_boot.attach_app_handle(app.handle().clone());

            // Start dual-track 127.0.0.1 local proxy on background Tokio runtime
            tauri::async_runtime::spawn(async move {
                let _ = local_proxy::start_local_proxy(proxy_for_boot).await;
            });

            // Background incremental session archiver (delayed 45s so startup & QuickStart never contend on SQLite!)
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(45)).await;
                loop {
                    let db_bg = Arc::clone(&db_for_archiver);
                    let _ = tokio::task::spawn_blocking(move || {
                        let _ = session_vault::scan_and_archive_local_sessions(&db_bg);
                    })
                    .await;
                    tokio::time::sleep(std::time::Duration::from_secs(300)).await;
                }
            });

            // Respect `--minimized` startup arg or `start_minimized` preference cleanly
            let launch_minimized = std::env::args().any(|a| a == "--minimized")
                || system_settings::load_preferences(&db_for_boot).start_minimized;
            if launch_minimized {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.hide();
                }
            }

            // System Tray setup for lightweight always-on control tower
            let show_i = MenuItem::with_id(app, "show", "打开 CodeDeck", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "彻底退出并恢复默认配置", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &quit_i])?;

            let _tray = TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("CodeDeck by 66code")
                .menu(&menu)
                .on_menu_event(move |app_handle, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(win) = app_handle.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                    "quit" => {
                        let st = app_handle.state::<AppState>();
                        handle_app_exit_cleanup(&st.db, &st.proxy);
                        app_handle.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app_handle = tray.app_handle();
                        if let Some(win) = app_handle.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                })
                .build(app)?;

            Ok(())
        })
        .on_window_event(move |window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let prefs = system_settings::load_preferences(&db_for_window);
                if prefs.close_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_cached_auth_state,
            get_auth_state,
            login_66code,
            login_66code_2fa,
            start_desktop_oauth,
            logout_66code,
            list_66code_keys,
            list_66code_groups,
            create_66code_key,
            update_66code_key,
            probe_provider_models_cmd,
            get_official_model_spec_cmd,
            get_model_catalog_cmd,
            save_model_catalog_cmd,
            delete_66code_key,
            select_active_66code_key,
            get_active_provider_cmd,
            set_active_provider_cmd,
            get_provider_raw_key_cmd,
            get_66code_checkout_info,
            create_66code_order,
            verify_66code_order,
            redeem_66code_code,
            get_66code_pricing,
            get_66code_channel_status,
            get_66code_usage_dashboard,
            get_66code_cloud_usage_cmd,
            run_downgrade_question,
            list_providers,
            save_provider,
            delete_provider,
            list_agent_profiles,
            save_agent_profile,
            detect_agents,
            get_env_doctor,
            install_agent_official,
            install_prerequisite_cmd,
            stop_running_agent_cmd,
            launch_agent_app_cmd,
            apply_agent_config_cmd,
            list_config_snapshots,
            restore_config_snapshot_cmd,
            inspect_codex_ownership_cmd,
            release_codex_takeover_cmd,
            probe_agent_connection,
            import_custom_adapter_cmd,
            get_proxy_status,
            toggle_global_proxy,
            list_routing_rules,
            save_routing_rule,
            delete_routing_rule,
            get_proxy_budget,
            update_proxy_budget,
            resume_proxy_budget,
            list_proxy_logs,
            get_proxy_analytics,
            test_proxy_routing_cmd,
            list_workspaces,
            add_workspace,
            remove_workspace,
            list_worktrees_cmd,
            create_worktree_cmd,
            remove_worktree_cmd,
            get_worktree_diff_cmd,
            git_commit_worktree_cmd,
            open_external_tool_cmd,
            list_pty_sessions,
            spawn_pty_session,
            write_pty_input,
            resize_pty,
            close_pty_session,
            scan_local_sessions,
            search_archived_sessions,
            get_archived_session_messages,
            export_archived_session,
            build_handoff_package,
            get_session_resume_cmd,
            scan_asset_security,
            list_installed_assets,
            install_asset_cmd,
            delete_installed_asset_cmd,
            fetch_github_asset_cmd,
            list_mcp_servers_cmd,
            save_mcp_server_cmd,
            toggle_mcp_server_cmd,
            delete_mcp_server_cmd,
            test_mcp_server_cmd,
            export_config_bundle_cmd,
            import_config_bundle_cmd,
            check_app_update_cmd,
            download_install_update_cmd,
            get_system_preferences_cmd,
            save_system_preferences_cmd,
            get_storage_overview_cmd,
            open_local_directory_cmd,
            clear_local_cache_cmd,
            compact_vault_db_cmd,
            get_app_setting,
            set_app_setting,
            get_plaza_auth_token,
            list_protocol_diagnostics_cmd,
            resolve_protocol_incident_cmd,
            scan_codex_session_integrity_cmd,
            repair_codex_session_history_cmd,
            build_clean_session_handoff_cmd
        ])
        .build(tauri::generate_context!())
        .expect("error while building CodeDeck")
        .run(move |_app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                handle_app_exit_cleanup(&db_for_exit, &proxy_for_exit);
            }
        });
}

fn handle_app_exit_cleanup(db: &Database, proxy: &LocalProxyState) {
    let _ = proxy.restore_direct_on_exit();
    let prefs = system_settings::load_preferences(db);
    let only_if_external = !prefs.restore_codex_on_exit;
    let _ = agent_registry::release_codex_takeover(db, only_if_external);
}

#[cfg(test)]
mod regression_v014_tests {
    use super::*;
    use std::collections::HashMap;
    use tempfile::tempdir;

    #[test]
    fn p0_1_logout_clears_66code_binding_and_never_hijacks_byok() {
        let dir = tempdir().unwrap();
        let db = Arc::new(Database::open_at(&dir.path().join("p01.db")).unwrap());
        // P1-8: Always use isolated test vault — NEVER touch real OS Keychain or ~/.codedeck/!
        let vault = Arc::new(AccountVault::new_isolated(dir.path()).unwrap());
        let proxy = LocalProxyState::new(Arc::clone(&db), Arc::clone(&vault));

        // Simulate selecting a 66code key
        vault.store_secret("66code:selected_api_key", "sk-66-old-secret").unwrap();
        db.set_setting("sixsixcode_selected_key_id", "999").unwrap();
        vault
            .save_byok_provider(
                &db,
                "66code-official".into(),
                "66code".into(),
                "66code".into(),
                "https://api.66code.cc".into(),
                Some("sk-66-old-secret".into()),
                1,
                true,
            )
            .unwrap();

        // Save an independent BYOK provider
        vault
            .save_byok_provider(
                &db,
                "my-byok".into(),
                "My BYOK".into(),
                "anthropic".into(),
                "https://api.anthropic.com".into(),
                Some("sk-byok-live-key".into()),
                2,
                false,
            )
            .unwrap();

        // Perform logout cleanup
        vault.clear_66code_session_binding(&db);

        assert!(vault.resolve_provider_key(&db, "66code-official").is_none());
        assert!(db.get_setting("sixsixcode_selected_key_id").unwrap().is_none());
        let p66 = db.list_providers().unwrap().into_iter().find(|p| p.id == "66code-official").unwrap();
        assert!(!p66.enabled);
        assert!(p66.api_key_masked.is_empty());

        // Even with a routing rule targeting `66code-official`, pure BYOK session stays on `my-byok`
        let binding = local_proxy::SessionRouteBinding {
            token: "tok-byok".into(),
            agent_id: "claude-code".into(),
            provider_id: "my-byok".into(),
            base_url: "https://api.anthropic.com".into(),
            api_key: "sk-byok-live-key".into(),
            default_model: None,
            routing_enabled: true,
            session_spend_yuan: 0.0,
            session_bonus_yuan: 0.0,
        };
        let (resolved_pid, _, _, _, resolved_key) =
            local_proxy::resolve_upstream(&proxy, Some(&binding), Some("66code-official"));
        assert_eq!(resolved_pid, "my-byok");
        assert_eq!(resolved_key, "sk-byok-live-key");
    }

    #[test]
    fn p0_2_bundle_export_never_leaks_mcp_secrets_and_roundtrips_encrypted() {
        let dir = tempdir().unwrap();
        let db = Database::open_at(&dir.path().join("p02_src.db")).unwrap();
        let vault = AccountVault::new_isolated(dir.path()).unwrap();

        let mut env = HashMap::new();
        env.insert("API_KEY".into(), "SECRET_MCP_ENV_MARKER_9981".into());
        let mut headers = HashMap::new();
        headers.insert("Authorization".into(), "Bearer SECRET_MCP_HDR_MARKER_7742".into());

        let row = McpServerRow {
            id: "mcp-sec-1".into(),
            slug: "secret-mcp".into(),
            name: "Secret MCP".into(),
            transport: "http".into(),
            command: None,
            args: vec![],
            env,
            url: Some("https://mcp.example.com".into()),
            headers,
            enabled: true,
            synced_agents: vec![],
            updated_at: 1,
        };
        db.upsert_mcp_server(&row).unwrap();

        // Mode 1: include_secrets = false -> zero plaintext leakage
        let plain_bundle = backup_updater::export_config_bundle(&db, &vault, false, None).unwrap();
        assert!(!plain_bundle.bundle_json.contains("SECRET_MCP_ENV_MARKER_9981"));
        assert!(!plain_bundle.bundle_json.contains("SECRET_MCP_HDR_MARKER_7742"));

        // Mode 2: include_secrets = true -> STILL zero plaintext leakage, encrypted in AES-256-GCM
        let enc_bundle =
            backup_updater::export_config_bundle(&db, &vault, true, Some("strong-pass-42")).unwrap();
        assert!(!enc_bundle.bundle_json.contains("SECRET_MCP_ENV_MARKER_9981"));
        assert!(!enc_bundle.bundle_json.contains("SECRET_MCP_HDR_MARKER_7742"));

        // Wrong passphrase must fail without modifying target DB
        let dst_db = Database::open_at(&dir.path().join("p02_dst.db")).unwrap();
        assert!(backup_updater::import_config_bundle(
            &dst_db,
            &vault,
            &enc_bundle.bundle_json,
            Some("wrong-pass")
        )
        .is_err());
        // P1-3: Blank passphrase on encrypted bundle MUST also fail without modifying target DB!
        assert!(backup_updater::import_config_bundle(
            &dst_db,
            &vault,
            &enc_bundle.bundle_json,
            None
        )
        .is_err());
        assert!(backup_updater::import_config_bundle(
            &dst_db,
            &vault,
            &enc_bundle.bundle_json,
            Some("   ")
        )
        .is_err());
        assert!(dst_db.list_mcp_servers().unwrap().is_empty());

        // Correct passphrase restores MCP secrets cleanly
        let summary = backup_updater::import_config_bundle(
            &dst_db,
            &vault,
            &enc_bundle.bundle_json,
            Some("strong-pass-42"),
        )
        .unwrap();
        assert_eq!(summary.mcp_servers_imported, 1);
        let restored = dst_db.list_mcp_servers().unwrap();
        assert_eq!(
            restored[0].env.get("API_KEY").map(String::as_str),
            Some("SECRET_MCP_ENV_MARKER_9981")
        );
        assert_eq!(
            restored[0].headers.get("Authorization").map(String::as_str),
            Some("Bearer SECRET_MCP_HDR_MARKER_7742")
        );
    }

    #[test]
    fn p1_2_channel_health_maps_primary_status_and_empty_array() {
        let all_ok = json!({
            "channels": [
                { "primary_status": "operational" },
                { "primary_status": "operational" }
            ]
        });
        assert_eq!(classify_channel_health(&all_ok), "operational");

        let mixed = json!({
            "channels": [
                { "primary_status": "operational" },
                { "primary_status": "error" }
            ]
        });
        assert_eq!(classify_channel_health(&mixed), "degraded");

        let all_err = json!({
            "channels": [
                { "primary_status": "error" },
                { "primary_status": "error" }
            ]
        });
        assert_eq!(classify_channel_health(&all_err), "offline");

        let empty = json!({ "channels": [] });
        assert_eq!(classify_channel_health(&empty), "offline");
    }

    #[test]
    fn p1_8_session_vault_streams_long_codex_and_opencode_without_double_counting() {
        let dir = tempdir().unwrap();
        let db = Database::open_at(&dir.path().join("p18.db")).unwrap();

        // 1. Codex JSONL with >2,000 messages, native session_meta.payload.id, and cumulative tokens
        let codex_file = dir.path().join("rollout-2026-12-25-fakefilename.jsonl");
        let mut lines = Vec::new();
        lines.push(
            json!({
                "type": "session_meta",
                "payload": { "id": "real-codex-uuid-1234", "cwd": "E:/proj/demo" }
            })
            .to_string(),
        );
        for i in 0..2050 {
            lines.push(
                json!({
                    "role": if i % 2 == 0 { "user" } else { "assistant" },
                    "content": format!("msg line {i}"),
                    "payload": {
                        "info": {
                            "total_token_usage": {
                                "input_tokens": 100 + i,
                                "output_tokens": 50 + i
                            }
                        }
                    }
                })
                .to_string(),
            );
        }
        std::fs::write(&codex_file, lines.join("\n")).unwrap();

        let (sess, msgs) = session_vault::parse_jsonl_session("codex", &codex_file).unwrap();
        assert_eq!(sess.external_session_id, "real-codex-uuid-1234");
        assert_eq!(msgs.len(), 2050);
        // Must take final cumulative value (100 + 2049 = 2149), NOT sum all 2050 events!
        assert_eq!(sess.input_tokens, 2149);
        assert_eq!(sess.output_tokens, 2099);

        db.upsert_archived_session(&sess, &msgs).unwrap();
        let (_, _, resume_cmd) = session_vault::build_resume_command(&db, &sess.uuid).unwrap();
        assert!(resume_cmd.contains("real-codex-uuid-1234"));
        assert!(!resume_cmd.contains("rollout-2026-12-25"));

        // 2. OpenCode SQLite with message + part tables imports searchable body text
        let oc_path = dir.path().join("opencode.db");
        let oc = rusqlite::Connection::open(&oc_path).unwrap();
        oc.execute_batch(
            "CREATE TABLE session(id TEXT PRIMARY KEY, title TEXT, directory TEXT, time_created INTEGER, time_updated INTEGER);
             CREATE TABLE message(id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
             CREATE TABLE part(id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, data TEXT);
             INSERT INTO session VALUES('oc-s1', 'OpenCode Auth Fix', 'E:/proj/oc', 100, 200);
             INSERT INTO message VALUES('m1', 'oc-s1', 110, '{\"role\":\"user\"}');
             INSERT INTO part VALUES('p1', 'm1', 'oc-s1', '{\"text\":\"unique_opencode_body_needle_77\"}');",
        )
        .unwrap();

        let imported = session_vault::import_opencode_sqlite(&db, &oc_path).unwrap();
        assert_eq!(imported, 1);
        let hits = db.search_sessions(Some("unique_opencode_body_needle_77"), Some("opencode"), 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].message_count, 1);
    }

    #[test]
    fn p2_start_app_matcher_rejects_helper_apps() {
        let apps = vec![
            ("Claude Code Helper".to_string(), "com.anthropic.claude.helper".to_string()),
            ("ChatGPT".to_string(), "OpenAI.Codex_2p2nqsd0c76g0!App".to_string()),
        ];
        assert!(agent_registry::find_start_app_id(&apps, "Claude").is_none());
        assert_eq!(
            agent_registry::find_start_app_id(&apps, "OpenAI.Codex").as_deref(),
            Some("startapp:OpenAI.Codex_2p2nqsd0c76g0!App")
        );
    }

    #[test]
    fn p1_6_and_p1_7_takeover_failure_and_budget_resume_work() {
        let dir = tempdir().unwrap();
        let db = Arc::new(Database::open_at(&dir.path().join("p16.db")).unwrap());
        let vault = Arc::new(AccountVault::new_isolated(dir.path()).unwrap());
        let proxy = LocalProxyState::new(Arc::clone(&db), Arc::clone(&vault));

        // Failing takeover must NOT falsely set global_takeover_enabled = true
        let bad = proxy.set_global_takeover(true, &["nonexistent-agent-xyz".into()]);
        assert!(bad.is_err());
        assert!(!proxy.status().global_takeover_enabled);

        // P1-4 & P1-5: Tripped session shows up in paused_sessions, and resuming grants bonus WITHOUT erasing spend
        let tok = "sess-trip".to_string();
        proxy.register_session(local_proxy::SessionRouteBinding {
            token: tok.clone(),
            agent_id: "claude-code".into(),
            provider_id: "my-byok".into(),
            base_url: "https://api.anthropic.com".into(),
            api_key: "sk-test".into(),
            default_model: None,
            routing_enabled: false,
            session_spend_yuan: 18.5,
            session_bonus_yuan: 0.0,
        });
        let st_before = proxy.status();
        assert_eq!(st_before.paused_sessions.len(), 1);
        assert_eq!(st_before.paused_sessions[0].token, tok);

        let perm_cfg = proxy.resume_budget_pause(Some(20.0), Some(&tok)).unwrap();
        assert_eq!(perm_cfg.daily_hard_limit_yuan, 50.0); // permanent daily limit UNCHANGED!
        let st_after = proxy.status();
        assert!(st_after.paused_sessions.is_empty());
        let sess_after = proxy.sessions.lock().unwrap().get(&tok).unwrap().clone();
        assert_eq!(sess_after.session_spend_yuan, 18.5); // real spend preserved!
        assert!(sess_after.session_bonus_yuan >= 20.0);
    }

    #[test]
    fn p1_2_plaza_mcp_asset_plus_manager_encrypted_roundtrip_preserves_manager_state() {
        let dir = tempdir().unwrap();
        let src_db = Database::open_at(&dir.path().join("p12_src.db")).unwrap();
        let dst_db = Database::open_at(&dir.path().join("p12_dst.db")).unwrap();
        let vault = AccountVault::new_isolated(dir.path()).unwrap();

        // 1. Install a Plaza MCP asset (which auto-registers an enabled MCP server with empty env)
        let req = InstallAssetRequest {
            kind: "mcp".into(),
            slug: "plaza-demo-mcp".into(),
            name: "Plaza Demo MCP".into(),
            description: "demo".into(),
            version: "1.0.0".into(),
            source_type: "plaza".into(),
            source_url: None,
            content: r#"{"command":"npx","args":["-y","demo-mcp"],"env":{"API_KEY":""}}"#.into(),
            target_agents: vec![],
            project_path: None,
            allow_caution_override: false,
            restricted_tier: None,
            bound_model: None,
        };
        asset_manager::install_and_sync_asset(&src_db, req).unwrap();

        // 2. Customize in MCP manager: set secret env + disable it
        let mut servers = src_db.list_mcp_servers().unwrap();
        assert_eq!(servers.len(), 1);
        servers[0].env.insert("API_KEY".into(), "SECRET_PLAZA_MCP_42".into());
        servers[0].enabled = false;
        src_db.upsert_mcp_server(&servers[0]).unwrap();

        // 3. Export with passphrase & import into clean dst_db
        let bundle = backup_updater::export_config_bundle(&src_db, &vault, true, Some("pass123")).unwrap();
        assert!(!bundle.bundle_json.contains("SECRET_PLAZA_MCP_42"));
        let sum = backup_updater::import_config_bundle(&dst_db, &vault, &bundle.bundle_json, Some("pass123")).unwrap();
        assert_eq!(sum.assets_imported, 1);
        assert_eq!(sum.mcp_servers_imported, 1);

        // 4. Authoritative manager settings (disabled + decrypted secret) MUST survive!
        let restored = dst_db.list_mcp_servers().unwrap();
        assert_eq!(restored.len(), 1);
        assert!(!restored[0].enabled);
        assert_eq!(restored[0].env.get("API_KEY").map(String::as_str), Some("SECRET_PLAZA_MCP_42"));
    }

    #[test]
    fn p0_3_repeated_global_takeover_preserves_original_snapshot_on_restore() {
        let dir = tempdir().unwrap();
        let db = Arc::new(Database::open_at(&dir.path().join("p03.db")).unwrap());
        let vault = Arc::new(AccountVault::new_isolated(dir.path()).unwrap());
        let proxy = LocalProxyState::new(Arc::clone(&db), Arc::clone(&vault));

        // Seed an original snapshot for a fake agent key in restore map and verify second enable does NOT overwrite it
        let cfg_p = dir.path().join("fake-agent.json");
        std::fs::write(&cfg_p, r#"{"baseUrl":"https://original.example.com"}"#).unwrap();
        let snap1 = db
            .save_config_snapshot(
                "fake-agent",
                &cfg_p.to_string_lossy(),
                r#"{"baseUrl":"https://original.example.com"}"#,
                "global-proxy-takeover",
            )
            .unwrap();
        proxy
            .global_restore_snapshots
            .lock()
            .unwrap()
            .insert("fake-agent".into(), snap1.id.clone());
        std::fs::write(&cfg_p, r#"{"baseUrl":"http://127.0.0.1:16660"}"#).unwrap();

        // Second takeover call with same agent_id must keep snap1 (not create a 127.0.0.1 snapshot!)
        let st = proxy.set_global_takeover(true, &["fake-agent".into()]).unwrap();
        assert!(st.global_takeover_enabled);
        assert_eq!(
            proxy.global_restore_snapshots.lock().unwrap().get("fake-agent").map(String::as_str),
            Some(snap1.id.as_str())
        );

        // Single disable restores the REAL original URL!
        let st_off = proxy.set_global_takeover(false, &[]).unwrap();
        assert!(!st_off.global_takeover_enabled);
        let restored_body = std::fs::read_to_string(&cfg_p).unwrap();
        assert!(restored_body.contains("https://original.example.com"));
        assert!(!restored_body.contains("127.0.0.1"));
    }

    #[test]
    fn v0113_active_byok_routing_time_range_analytics_and_custom_cache_dir() {
        let dir = tempdir().unwrap();
        let db = Arc::new(Database::open_at(&dir.path().join("v0113.db")).unwrap());
        let vault = Arc::new(AccountVault::new_isolated(dir.path()).unwrap());
        let proxy = LocalProxyState::new(Arc::clone(&db), Arc::clone(&vault));

        // 1. Both 66code-official (priority 1) and custom BYOK (priority 2) exist;
        //    activating BYOK must make resolve_upstream pick BYOK!
        vault
            .save_byok_provider(
                &db,
                "66code-official".into(),
                "66code".into(),
                "66code".into(),
                "https://api.66code.cc".into(),
                Some("sk-66code-main".into()),
                1,
                true,
            )
            .unwrap();
        vault
            .save_byok_provider(
                &db,
                "byok-custom-1".into(),
                "My Custom API".into(),
                "openai".into(),
                "https://custom.example.com/v1".into(),
                Some("sk-custom-key-999".into()),
                2,
                false,
            )
            .unwrap();
        db.set_setting("active_provider_id", "byok-custom-1").unwrap();
        let (pid, _, _, url, key) = local_proxy::resolve_upstream(&proxy, None, None);
        assert_eq!(pid, "byok-custom-1");
        assert_eq!(url, "https://custom.example.com/v1");
        assert_eq!(key, "sk-custom-key-999");

        // 2. Time-range analytics: insert logs 2h ago and 10 days ago, verify 24h vs 30d & hourly buckets
        let now = chrono::Utc::now().timestamp();
        db.insert_proxy_log(&db::ProxyLogRow {
            id: "log-recent".into(),
            ts: now - 3600,
            session_token: None,
            agent_id: "codex".into(),
            requested_model: "gpt-6.2-sol".into(),
            routed_model: "gpt-6.2-sol".into(),
            provider_id: "byok-custom-1".into(),
            status_code: 200,
            ttft_ms: 120,
            duration_ms: 500,
            input_tokens: 1000,
            output_tokens: 200,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            translated_protocol: None,
            estimated_cost_yuan: 0.42,
            route_reason: "direct".into(),
            error_hint: None,
        })
        .unwrap();
        db.insert_proxy_log(&db::ProxyLogRow {
            id: "log-old".into(),
            ts: now - 10 * 86400,
            session_token: None,
            agent_id: "claude-code".into(),
            requested_model: "claude-sonnet-5-5".into(),
            routed_model: "claude-sonnet-5-5".into(),
            provider_id: "66code-official".into(),
            status_code: 200,
            ttft_ms: 140,
            duration_ms: 600,
            input_tokens: 2000,
            output_tokens: 500,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            translated_protocol: None,
            estimated_cost_yuan: 1.50,
            route_reason: "direct".into(),
            error_hint: None,
        })
        .unwrap();

        let last_24h = db
            .get_proxy_analytics_range(1, Some(now - 86400), Some(now))
            .unwrap();
        assert_eq!(last_24h.total_requests, 1);
        assert!((last_24h.total_cost_yuan - 0.42).abs() < 1e-6);
        // Hourly bucket format includes ":00"
        assert!(last_24h.daily[0].day.ends_with(":00"));

        let last_30d = db
            .get_proxy_analytics_range(30, Some(now - 30 * 86400), Some(now))
            .unwrap();
        assert_eq!(last_30d.total_requests, 2);
        assert!((last_30d.total_cost_yuan - 1.92).abs() < 1e-6);

        // 3. Custom cache dir routes installers_cache_dir to <custom>/installers
        let custom_cache = dir.path().join("custom-cache-root");
        let mut prefs = system_settings::SystemPreferences::default();
        prefs.custom_cache_dir = Some(custom_cache.to_string_lossy().to_string());
        system_settings::save_preferences(&db, prefs).unwrap();
        assert_eq!(
            system_settings::effective_installers_cache_dir(&db),
            custom_cache.join("installers")
        );
        assert!(custom_cache.join("installers").exists());
        assert!(custom_cache.join("updates").exists());
    }

    #[test]
    fn v0114_proxy_path_normalization_and_safe_restart_process_resolution() {
        // 1. Bare API paths missing `/v1/` must be normalized so Codex/Claude never 404 via local proxy
        assert_eq!(local_proxy::normalize_upstream_api_path("responses"), "v1/responses");
        assert_eq!(local_proxy::normalize_upstream_api_path("v1/responses"), "v1/responses");
        assert_eq!(local_proxy::normalize_upstream_api_path("messages"), "v1/messages");
        assert_eq!(local_proxy::normalize_upstream_api_path("chat/completions"), "v1/chat/completions");
        assert_eq!(local_proxy::normalize_upstream_api_path("v1beta/models"), "v1beta/models");

        // 2. Restart process resolver targets exact GUI apps & NEVER allows killing CodeDeck or shells
        let cg = agent_registry::resolve_agent_process_names("chatgpt-app", Some("startapp:OpenAI.Codex_2p2!App"));
        assert!(cg.iter().any(|n| n.eq_ignore_ascii_case("Codex.exe")));
        assert!(
            cg.iter().any(|n| n.eq_ignore_ascii_case("ChatGPT.exe")),
            "OpenAI.Codex MSIX main process on Windows is ChatGPT.exe — must always stop BOTH!"
        );
        let cl = agent_registry::resolve_agent_process_names("claude-app", None);
        assert_eq!(cl, vec!["Claude.exe".to_string()]);
        let dsh = agent_registry::resolve_agent_process_names("dsh", Some(r"C:\Program Files\DeepSeek Harness\DeepSeek Harness.exe"));
        assert_eq!(dsh, vec!["DeepSeek Harness.exe".to_string()]);
        let unsafe_check = agent_registry::resolve_agent_process_names("custom-x", Some(r"C:\Tools\CodeDeck.exe"));
        assert!(unsafe_check.is_empty());
        let shell_check = agent_registry::resolve_agent_process_names("custom-y", Some(r"C:\Windows\System32\powershell.exe"));
        assert!(shell_check.is_empty());
    }
}
