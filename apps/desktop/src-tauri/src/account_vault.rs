use crate::db::{Database, ProviderRow};
use chrono::Utc;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

pub const CODEDECK_UA: &str = "CodeDeck/0.1.12 (Desktop; MIT; +https://github.com/66code-cc/codedeck)";
pub const DEFAULT_66CODE_API: &str = "https://api.66code.cc";
pub const DEFAULT_66CODE_WEB: &str = "https://www.66code.cc";
const KEYRING_SERVICE: &str = "cc.66code.codedeck";
pub const CACHED_USER_SETTING_KEY: &str = "sixsixcode_cached_user_v1";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStateView {
    pub logged_in: bool,
    pub user: Option<Value>,
    pub api_base: String,
    pub web_base: String,
    pub selected_key_id: Option<i64>,
    #[serde(default)]
    pub keychain_fallback_warning: bool,
    #[serde(default)]
    pub cached: bool,
    #[serde(default)]
    pub auth_expired: bool,
}

/// Returns `true` when an `/auth/me` error is a transient network/server issue
/// (so we keep the cached logged-in session instead of bouncing to LoginScreen),
/// and `false` only on explicit HTTP 401/403 authentication rejection.
pub fn should_keep_session_on_auth_error(err: &str) -> bool {
    let trimmed = err.trim();
    !(trimmed.starts_with("HTTP 401:")
        || trimmed.starts_with("HTTP 403:")
        || trimmed == "未登录 66code 账号，请先登录")
}

pub struct AccountVault {
    pub http: Client,
    /// Write-through memory cache (including negative misses) so OS Keychain IPC never stalls UI/login flows.
    secret_cache: Mutex<HashMap<String, Option<String>>>,
    fallback_secrets: Mutex<HashMap<String, String>>,
    fallback_path: PathBuf,
    used_fallback_storage: AtomicBool,
    use_keyring: bool,
}

impl AccountVault {
    pub fn new() -> Result<Self, String> {
        let mut builder = Client::builder()
            .user_agent(CODEDECK_UA)
            .tcp_nodelay(true)
            .pool_max_idle_per_host(8)
            .connect_timeout(std::time::Duration::from_secs(15))
            .timeout(std::time::Duration::from_secs(90));
        if let Some(proxy_url) = crate::system_settings::detect_os_system_proxy() {
            if let Ok(proxy) = reqwest::Proxy::all(&proxy_url) {
                builder = builder.proxy(proxy);
            }
        }
        let http = builder
            .build()
            .map_err(|e| format!("init http client: {e}"))?;

        let base_dir = dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".codedeck");
        let _ = std::fs::create_dir_all(&base_dir);
        let fallback_path = base_dir.join(".secrets.json");
        let loaded = std::fs::read_to_string(&fallback_path)
            .ok()
            .and_then(|s| serde_json::from_str::<HashMap<String, String>>(&s).ok())
            .unwrap_or_default();

        Ok(Self {
            http,
            secret_cache: Mutex::new(HashMap::new()),
            fallback_secrets: Mutex::new(loaded),
            fallback_path,
            used_fallback_storage: AtomicBool::new(false),
            use_keyring: true,
        })
    }

    /// P1-8: Fully isolated vault for tests — NEVER touches real OS Keychain or `~/.codedeck/.secrets.json`.
    pub fn new_isolated(dir: &std::path::Path) -> Result<Self, String> {
        let http = Client::builder()
            .user_agent(CODEDECK_UA)
            .timeout(std::time::Duration::from_secs(30))
            .build()
            .map_err(|e| format!("init http client: {e}"))?;
        let _ = std::fs::create_dir_all(dir);
        let fallback_path = dir.join(".isolated-secrets.json");
        Ok(Self {
            http,
            secret_cache: Mutex::new(HashMap::new()),
            fallback_secrets: Mutex::new(HashMap::new()),
            fallback_path,
            used_fallback_storage: AtomicBool::new(false),
            use_keyring: false,
        })
    }

    pub fn is_using_fallback_storage(&self) -> bool {
        self.used_fallback_storage.load(Ordering::Relaxed)
    }

    pub fn store_secret(&self, key: &str, value: &str) -> Result<(), String> {
        if let Ok(mut cache) = self.secret_cache.lock() {
            cache.insert(key.to_string(), Some(value.to_string()));
        }
        if self.use_keyring {
            if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, key) {
                if entry.set_password(value).is_ok() {
                    if let Ok(mut map) = self.fallback_secrets.lock() {
                        if map.remove(key).is_some() {
                            if let Ok(json) = serde_json::to_string(&*map) {
                                let _ = std::fs::write(&self.fallback_path, json);
                            }
                        }
                    }
                    return Ok(());
                }
            }
            self.used_fallback_storage.store(true, Ordering::Relaxed);
        }
        let mut map = self
            .fallback_secrets
            .lock()
            .map_err(|_| "secret lock poisoned".to_string())?;
        map.insert(key.to_string(), value.to_string());
        if let Ok(json) = serde_json::to_string(&*map) {
            let _ = std::fs::write(&self.fallback_path, json);
        }
        Ok(())
    }

    pub fn read_secret(&self, key: &str) -> Option<String> {
        if let Ok(cache) = self.secret_cache.lock() {
            if let Some(hit) = cache.get(key) {
                return hit.clone();
            }
        }
        let mut resolved: Option<String> = None;
        if self.use_keyring {
            if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, key) {
                if let Ok(pw) = entry.get_password() {
                    if !pw.is_empty() {
                        resolved = Some(pw);
                    }
                }
            }
        }
        if resolved.is_none() {
            resolved = self
                .fallback_secrets
                .lock()
                .ok()
                .and_then(|m| m.get(key).cloned())
                .filter(|s| !s.is_empty());
        }
        if let Ok(mut cache) = self.secret_cache.lock() {
            cache.insert(key.to_string(), resolved.clone());
        }
        resolved
    }

    pub fn delete_secret(&self, key: &str) {
        if let Ok(mut cache) = self.secret_cache.lock() {
            cache.insert(key.to_string(), None);
        }
        if self.use_keyring {
            if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, key) {
                let _ = entry.delete_credential();
            }
        }
        if let Ok(mut map) = self.fallback_secrets.lock() {
            map.remove(key);
            if let Ok(json) = serde_json::to_string(&*map) {
                let _ = std::fs::write(&self.fallback_path, json);
            }
        }
    }

    pub fn api_base(&self, db: &Database) -> String {
        db.get_setting("sixsixcode_api_base")
            .ok()
            .flatten()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_66CODE_API.to_string())
            .trim_end_matches('/')
            .to_string()
    }

    pub fn web_base(&self, db: &Database) -> String {
        db.get_setting("sixsixcode_web_base")
            .ok()
            .flatten()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_66CODE_WEB.to_string())
            .trim_end_matches('/')
            .to_string()
    }

    pub fn get_access_token(&self) -> Option<String> {
        self.read_secret("66code:access_token")
    }

    pub fn save_cached_user(&self, db: &Database, user: &Value) {
        if !user.is_object() {
            return;
        }
        // Only cache non-secret display profile fields (never persist tokens or secrets here)
        if let Ok(json_str) = serde_json::to_string(user) {
            let _ = db.set_setting(CACHED_USER_SETTING_KEY, &json_str);
        }
    }

    pub fn load_cached_user(&self, db: &Database) -> Option<Value> {
        db.get_setting(CACHED_USER_SETTING_KEY)
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .filter(|v| v.is_object())
    }

    pub fn clear_cached_user(&self, db: &Database) {
        let _ = db.delete_setting(CACHED_USER_SETTING_KEY);
    }

    /// Zero-network instant startup auth snapshot from Keychain/memory cache + SQLite.
    pub fn build_cached_auth_state(&self, db: &Database) -> AuthStateView {
        let api_base = self.api_base(db);
        let web_base = self.web_base(db);
        let selected_key_id = db
            .get_setting("sixsixcode_selected_key_id")
            .ok()
            .flatten()
            .and_then(|s| s.parse::<i64>().ok());
        let keychain_fallback_warning = self.is_using_fallback_storage();

        if self.get_access_token().is_none() {
            self.clear_cached_user(db);
            return AuthStateView {
                logged_in: false,
                user: None,
                api_base,
                web_base,
                selected_key_id: None,
                keychain_fallback_warning,
                cached: false,
                auth_expired: false,
            };
        }

        let cached_user = self.load_cached_user(db);
        AuthStateView {
            logged_in: true,
            user: cached_user,
            api_base,
            web_base,
            selected_key_id,
            keychain_fallback_warning,
            cached: true,
            auth_expired: false,
        }
    }

    /// Pre-warm OS Keychain token reads into memory cache on a background thread during app boot.
    pub fn prewarm_token_cache(&self) {
        let _ = self.read_secret("66code:access_token");
        let _ = self.read_secret("66code:refresh_token");
    }

    pub fn save_tokens(&self, access_token: &str, refresh_token: Option<&str>) -> Result<(), String> {
        self.store_secret("66code:access_token", access_token)?;
        if let Some(rt) = refresh_token {
            if !rt.is_empty() {
                self.store_secret("66code:refresh_token", rt)?;
            }
        }
        Ok(())
    }

    pub fn clear_tokens(&self) {
        self.delete_secret("66code:access_token");
        self.delete_secret("66code:refresh_token");
    }

    /// P0-1: Completely clears the selected 66code key from BOTH secret refs and SQLite provider/settings.
    pub fn clear_selected_66code_key(&self, db: &Database) {
        self.delete_secret("66code:selected_api_key");
        self.delete_secret("provider:66code-official");
        let _ = db.clear_66code_provider_binding();
    }

    /// P0-1: Full logout cleanup — revokes local tokens + selected key + cached profile + builtin 66code provider binding.
    pub fn clear_66code_session_binding(&self, db: &Database) {
        self.clear_tokens();
        self.clear_selected_66code_key(db);
        self.clear_cached_user(db);
    }

    pub async fn api_request(
        &self,
        db: &Database,
        method: reqwest::Method,
        path: &str,
        body: Option<Value>,
        require_auth: bool,
    ) -> Result<Value, String> {
        let base = self.api_base(db);
        let url = format!("{base}/api/v1{path}");
        let mut req = self.http.request(method.clone(), &url);
        req = req.header("User-Agent", CODEDECK_UA);
        req = req.header("Accept", "application/json");

        if require_auth {
            let token = self
                .get_access_token()
                .ok_or_else(|| "未登录 66code 账号，请先登录".to_string())?;
            req = req.bearer_auth(token);
        }
        if let Some(b) = body.clone() {
            req = req.json(&b);
        }

        let resp = req
            .send()
            .await
            .map_err(|e| format!("请求 66code 失败 ({path}): {e}"))?;
        let status = resp.status();

        // Single retry with refresh token on 401
        if status.as_u16() == 401 && require_auth {
            if self.try_refresh_token(db).await.is_ok() {
                let mut retry = self.http.request(method, &url);
                retry = retry.header("User-Agent", CODEDECK_UA);
                retry = retry.header("Accept", "application/json");
                if let Some(tok) = self.get_access_token() {
                    retry = retry.bearer_auth(tok);
                }
                if let Some(b) = body {
                    retry = retry.json(&b);
                }
                let r2 = retry
                    .send()
                    .await
                    .map_err(|e| format!("刷新令牌后重试失败: {e}"))?;
                return parse_sub2api_envelope(r2).await;
            }
        }

        parse_sub2api_envelope_from_response(status, resp).await
    }

    pub async fn try_refresh_token(&self, db: &Database) -> Result<(), String> {
        let rt = self
            .read_secret("66code:refresh_token")
            .ok_or_else(|| "缺少 refresh_token".to_string())?;
        let base = self.api_base(db);
        let resp = self
            .http
            .post(format!("{base}/api/v1/auth/refresh"))
            .header("User-Agent", CODEDECK_UA)
            .json(&json!({ "refresh_token": rt }))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let data = parse_sub2api_envelope(resp).await?;
        let new_at = data
            .get("access_token")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "刷新响应缺少 access_token".to_string())?;
        let new_rt = data.get("refresh_token").and_then(|v| v.as_str());
        self.save_tokens(new_at, new_rt)
    }

    pub async fn login(&self, db: &Database, email: &str, password: &str) -> Result<Value, String> {
        let data = self
            .api_request(
                db,
                reqwest::Method::POST,
                "/auth/login",
                Some(json!({ "email": email, "password": password })),
                false,
            )
            .await?;

        if data.get("requires_2fa").and_then(|v| v.as_bool()) == Some(true) {
            return Ok(data);
        }

        if let Some(at) = data.get("access_token").and_then(|v| v.as_str()) {
            let rt = data.get("refresh_token").and_then(|v| v.as_str());
            self.save_tokens(at, rt)?;
            if let Some(user) = data.get("user").filter(|v| v.is_object()) {
                self.save_cached_user(db, user);
            } else {
                self.clear_cached_user(db);
            }
        }
        Ok(data)
    }

    pub async fn login_2fa(&self, db: &Database, temp_token: &str, totp_code: &str) -> Result<Value, String> {
        let data = self
            .api_request(
                db,
                reqwest::Method::POST,
                "/auth/login/2fa",
                Some(json!({ "temp_token": temp_token, "totp_code": totp_code })),
                false,
            )
            .await?;
        if let Some(at) = data.get("access_token").and_then(|v| v.as_str()) {
            let rt = data.get("refresh_token").and_then(|v| v.as_str());
            self.save_tokens(at, rt)?;
            if let Some(user) = data.get("user").filter(|v| v.is_object()) {
                self.save_cached_user(db, user);
            } else {
                self.clear_cached_user(db);
            }
        }
        Ok(data)
    }

    /// Starts a temporary localhost loopback OAuth receiver and returns the authorize URL
    /// to open in the system browser. Works with the minimal sub2api desktop OAuth patch.
    pub async fn start_desktop_oauth_with_callback<F>(
        self: &Arc<Self>,
        db: Arc<Database>,
        provider: &str,
        on_done: F,
    ) -> Result<String, String>
    where
        F: FnOnce(bool, String) + Send + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("bind oauth loopback: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("loopback addr: {e}"))?
            .port();

        let callback_url = format!("http://127.0.0.1:{port}/oauth/callback");
        // Use web_base (https://www.66code.cc) so OAuth state/redirect cookies share the exact callback host.
        let base = self.web_base(&db);
        let authorize_url = format!(
            "{base}/api/v1/auth/oauth/{provider}/start?redirect={}",
            urlencoding::encode(&callback_url)
        );

        let vault = Arc::clone(self);
        let provider_owned = provider.to_string();
        tokio::spawn(async move {
            let accept_res = tokio::time::timeout(
                std::time::Duration::from_secs(300),
                listener.accept(),
            )
            .await;

            let mut succeeded = false;
            let mut msg = String::new();

            if let Ok(Ok((mut stream, _))) = accept_res {
                let mut buf = vec![0u8; 8192];
                if let Ok(n) = stream.read(&mut buf).await {
                    let req_str = String::from_utf8_lossy(&buf[..n]);
                    if let Some(first_line) = req_str.lines().next() {
                        if let Some(raw_path) = first_line.split_whitespace().nth(1) {
                            let full_url = format!("http://127.0.0.1:{port}{raw_path}");
                            if let Ok(parsed) = url::Url::parse(&full_url) {
                                let mut access_token = None;
                                let mut refresh_token = None;
                                let mut desktop_code = None;
                                let mut err_param = None;
                                for (k, v) in parsed.query_pairs() {
                                    match k.as_ref() {
                                        "access_token" => access_token = Some(v.to_string()),
                                        "refresh_token" => refresh_token = Some(v.to_string()),
                                        "desktop_code" => desktop_code = Some(v.to_string()),
                                        "error" | "error_description" => err_param = Some(v.to_string()),
                                        _ => {}
                                    }
                                }

                                let ok = if let Some(code) = desktop_code {
                                    vault
                                        .api_request(
                                            &db,
                                            reqwest::Method::POST,
                                            "/auth/oauth/desktop/exchange",
                                            Some(json!({ "code": code })),
                                            false,
                                        )
                                        .await
                                        .ok()
                                        .and_then(|d| {
                                            let at = d.get("access_token")?.as_str()?.to_string();
                                            let rt = d.get("refresh_token").and_then(|v| v.as_str()).map(str::to_string);
                                            vault.clear_selected_66code_key(&db);
                                            if let Some(user) = d.get("user").filter(|v| v.is_object()) {
                                                vault.save_cached_user(&db, user);
                                            } else {
                                                vault.clear_cached_user(&db);
                                            }
                                            vault.save_tokens(&at, rt.as_deref()).ok()
                                        })
                                        .is_some()
                                } else if let Some(at) = access_token {
                                    vault.clear_selected_66code_key(&db);
                                    vault.save_tokens(&at, refresh_token.as_deref()).is_ok()
                                } else {
                                    false
                                };

                                succeeded = ok;
                                if !ok {
                                    msg = err_param.unwrap_or_else(|| "授权未完成或已被取消".into());
                                }

                                let body = if ok {
                                    "<!doctype html><html><body style='background:#0d0d0f;color:#ededee;font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0'><div style='text-align:center'><h2>CodeDeck 登录成功</h2><p style='color:#a3a3a8'>现在可以关闭此标签页并返回 CodeDeck。</p></div></body></html>"
                                } else {
                                    "<!doctype html><html><body style='background:#0d0d0f;color:#ff7a7e;font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0'><div style='text-align:center'><h2>登录未完成</h2><p style='color:#a3a3a8'>请返回 CodeDeck 重试或改用邮箱密码登录。</p></div></body></html>"
                                };
                                let resp = format!(
                                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                                    body.len(),
                                    body
                                );
                                let _ = stream.write_all(resp.as_bytes()).await;
                            }
                        }
                    }
                }
            } else {
                msg = format!("{provider_owned} 授权超时，请重新点击登录");
            }

            on_done(succeeded, msg);
        });

        Ok(authorize_url)
    }

    pub fn save_byok_provider(
        &self,
        db: &Database,
        id: String,
        name: String,
        kind: String,
        base_url: String,
        api_key: Option<String>,
        priority: i32,
        is_builtin_66code: bool,
    ) -> Result<ProviderRow, String> {
        let default_fmt = match kind.as_str() {
            "anthropic" => "anthropic",
            "openai" | "deepseek" => "openai-chat",
            _ => "auto",
        }
        .to_string();
        self.save_byok_provider_with_format(
            db,
            id,
            name,
            kind,
            default_fmt,
            base_url,
            api_key,
            priority,
            is_builtin_66code,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn save_byok_provider_with_format(
        &self,
        db: &Database,
        id: String,
        name: String,
        kind: String,
        api_format: String,
        base_url: String,
        api_key: Option<String>,
        priority: i32,
        is_builtin_66code: bool,
    ) -> Result<ProviderRow, String> {
        let keychain_ref = format!("provider:{id}");
        let masked = if let Some(raw) = api_key {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                self.store_secret(&keychain_ref, trimmed)?;
                mask_key(trimmed)
            } else {
                db.list_providers()?
                    .into_iter()
                    .find(|p| p.id == id)
                    .map(|p| p.api_key_masked)
                    .unwrap_or_default()
            }
        } else {
            db.list_providers()?
                .into_iter()
                .find(|p| p.id == id)
                .map(|p| p.api_key_masked)
                .unwrap_or_default()
        };

        let row = ProviderRow {
            id,
            name,
            kind,
            api_format: if api_format.trim().is_empty() {
                "auto".into()
            } else {
                api_format
            },
            base_url: base_url.trim_end_matches('/').to_string(),
            api_key_masked: masked,
            keychain_ref,
            enabled: true,
            priority,
            is_builtin_66code,
            updated_at: Utc::now().timestamp(),
        };
        db.upsert_provider(&row)?;
        Ok(row)
    }

    pub fn resolve_provider_key(&self, db: &Database, provider_id: &str) -> Option<String> {
        let providers = db.list_providers().ok()?;
        let p = providers.into_iter().find(|p| p.id == provider_id)?;
        if !p.enabled {
            return None;
        }
        if provider_id == "66code-official" {
            if p.api_key_masked.trim().is_empty() {
                return None;
            }
            if let Some(k) = self.read_secret("66code:selected_api_key") {
                return Some(k);
            }
        }
        self.read_secret(&p.keychain_ref)
    }

    pub async fn run_inference_prompt(
        &self,
        base_url: &str,
        api_key: &str,
        model: &str,
        protocol: &str,
        prompt: &str,
        max_tokens: u32,
    ) -> Result<(String, i64, i64, i64), String> {
        let started = std::time::Instant::now();
        let clean_base = base_url.trim_end_matches('/').trim_end_matches("/v1");

        if protocol == "anthropic" || model.to_lowercase().starts_with("claude") {
            let url = format!("{clean_base}/v1/messages");
            let resp = self
                .http
                .post(&url)
                .header("User-Agent", CODEDECK_UA)
                .header("x-api-key", api_key)
                .header("Authorization", format!("Bearer {api_key}"))
                .header("anthropic-version", "2023-06-01")
                .json(&json!({
                    "model": model,
                    "max_tokens": max_tokens,
                    "messages": [{ "role": "user", "content": prompt }]
                }))
                .send()
                .await
                .map_err(|e| format!("Anthropic 请求失败: {e}"))?;
            let status = resp.status();
            let text_raw = resp.text().await.map_err(|e| e.to_string())?;
            if !status.is_success() {
                return Err(format!("HTTP {}: {}", status.as_u16(), &text_raw.chars().take(300).collect::<String>()));
            }
            let val: Value = serde_json::from_str(&text_raw).map_err(|e| e.to_string())?;
            let content = val
                .get("content")
                .and_then(|c| c.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|item| item.get("text").and_then(|t| t.as_str()))
                        .collect::<Vec<_>>()
                        .join("")
                })
                .unwrap_or_default();
            let in_tok = val.pointer("/usage/input_tokens").and_then(|v| v.as_i64()).unwrap_or(0);
            let out_tok = val.pointer("/usage/output_tokens").and_then(|v| v.as_i64()).unwrap_or(0);
            return Ok((content, started.elapsed().as_millis() as i64, in_tok, out_tok));
        }

        let url = format!("{clean_base}/v1/chat/completions");
        let resp = self
            .http
            .post(&url)
            .header("User-Agent", CODEDECK_UA)
            .bearer_auth(api_key)
            .json(&json!({
                "model": model,
                "max_tokens": max_tokens,
                "messages": [{ "role": "user", "content": prompt }]
            }))
            .send()
            .await
            .map_err(|e| format!("OpenAI 兼容请求失败: {e}"))?;
        let status = resp.status();
        let text_raw = resp.text().await.map_err(|e| e.to_string())?;
        if !status.is_success() {
            return Err(format!("HTTP {}: {}", status.as_u16(), &text_raw.chars().take(300).collect::<String>()));
        }
        let val: Value = serde_json::from_str(&text_raw).map_err(|e| e.to_string())?;
        let content = val
            .pointer("/choices/0/message/content")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let in_tok = val.pointer("/usage/prompt_tokens").and_then(|v| v.as_i64()).unwrap_or(0);
        let out_tok = val.pointer("/usage/completion_tokens").and_then(|v| v.as_i64()).unwrap_or(0);
        Ok((content, started.elapsed().as_millis() as i64, in_tok, out_tok))
    }
}

pub fn mask_key(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    if chars.len() <= 10 {
        return "••••••••".to_string();
    }
    let head: String = chars[..6].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{head}••••{tail}")
}

async fn parse_sub2api_envelope(resp: reqwest::Response) -> Result<Value, String> {
    let status = resp.status();
    parse_sub2api_envelope_from_response(status, resp).await
}

async fn parse_sub2api_envelope_from_response(
    status: reqwest::StatusCode,
    resp: reqwest::Response,
) -> Result<Value, String> {
    let raw = resp.text().await.map_err(|e| format!("读取响应失败: {e}"))?;
    let parsed: Value = serde_json::from_str(&raw).map_err(|_| {
        format!(
            "非 JSON 响应 (HTTP {}): {}",
            status.as_u16(),
            raw.chars().take(200).collect::<String>()
        )
    })?;

    if !status.is_success() {
        let msg = parsed
            .get("message")
            .or_else(|| parsed.pointer("/error/message"))
            .and_then(|v| v.as_str())
            .unwrap_or("请求失败");
        return Err(format!("HTTP {}: {msg}", status.as_u16()));
    }

    if let Some(code) = parsed.get("code").and_then(|v| v.as_i64()) {
        if code != 0 {
            let msg = parsed
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("接口返回异常");
            return Err(format!("错误码 {code}: {msg}"));
        }
        if let Some(data) = parsed.get("data") {
            return Ok(data.clone());
        }
    }
    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn instant_cached_auth_snapshot_roundtrips_and_clears_on_logout() {
        let dir = tempdir().unwrap();
        let db = Database::open_at(&dir.path().join("auth_cache.db")).unwrap();
        let vault = AccountVault::new_isolated(dir.path()).unwrap();

        // Empty state -> logged out immediately
        let empty = vault.build_cached_auth_state(&db);
        assert!(!empty.logged_in);
        assert!(empty.user.is_none());

        // Save token + user profile snapshot -> instant zero-network logged-in state
        vault.save_tokens("tok_access_1", Some("tok_refresh_1")).unwrap();
        vault.save_cached_user(
            &db,
            &json!({ "id": 7, "email": "u@66code.cc", "username": "u7", "balance": 88.5 }),
        );
        db.set_setting("sixsixcode_selected_key_id", "42").unwrap();

        let snap = vault.build_cached_auth_state(&db);
        assert!(snap.logged_in);
        assert!(snap.cached);
        assert!(!snap.auth_expired);
        assert_eq!(snap.selected_key_id, Some(42));
        assert_eq!(snap.user.as_ref().unwrap()["email"], "u@66code.cc");
        // Verify cached setting contains zero tokens
        let raw_setting = db.get_setting(CACHED_USER_SETTING_KEY).unwrap().unwrap();
        assert!(!raw_setting.contains("tok_access_1"));
        assert!(!raw_setting.contains("tok_refresh_1"));

        // Logout clears token + cached profile + key binding
        vault.clear_66code_session_binding(&db);
        let after = vault.build_cached_auth_state(&db);
        assert!(!after.logged_in);
        assert!(after.user.is_none());
        assert!(db.get_setting(CACHED_USER_SETTING_KEY).unwrap().is_none());
    }

    #[test]
    fn transient_network_errors_preserve_cached_session_while_401_403_expire_it() {
        assert!(should_keep_session_on_auth_error(
            "请求 66code 失败 (/auth/me): error sending request for url"
        ));
        assert!(should_keep_session_on_auth_error("HTTP 502: Bad Gateway"));
        assert!(should_keep_session_on_auth_error("HTTP 503: Service Unavailable"));
        assert!(!should_keep_session_on_auth_error("HTTP 401: invalid token"));
        assert!(!should_keep_session_on_auth_error("HTTP 403: forbidden"));
        assert!(!should_keep_session_on_auth_error("未登录 66code 账号，请先登录"));
    }
}
