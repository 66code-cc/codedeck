use crate::account_vault::{AccountVault, CODEDECK_UA};
use crate::agent_registry::custom_adapters_dir;
use crate::asset_manager::{install_and_sync_asset, save_and_sync_mcp_server, InstallAssetRequest};
use crate::db::{
    Database, McpServerRow, ProviderRow, RoutingRuleRow, WorkspaceProjectRow,
};
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine as _;
use chrono::Utc;
use futures_util::StreamExt;
use hmac::Hmac;
use pbkdf2::pbkdf2;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;
use std::collections::HashMap;
use tauri::Emitter;

const BUNDLE_FORMAT: &str = "codedeck-bundle-v1";
const PBKDF2_ITERS: u32 = 100_000;
const OFFICIAL_UPDATE_MANIFEST_URL: &str =
    "https://www.66code.cc/downloads/codedeck/latest.json";
const GITHUB_RELEASES_URL: &str =
    "https://api.github.com/repos/66code-cc/codedeck/releases?per_page=10";

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigBundleResult {
    pub exported_at: String,
    pub encrypted_secrets: bool,
    pub providers_count: usize,
    pub routing_rules_count: usize,
    pub mcp_servers_count: usize,
    pub assets_count: usize,
    pub workspaces_count: usize,
    pub bundle_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportBundleSummary {
    pub providers_imported: usize,
    pub secrets_restored: usize,
    pub routing_rules_imported: usize,
    pub mcp_servers_imported: usize,
    pub assets_imported: usize,
    pub workspaces_imported: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncryptedSecretsBlob {
    pub algorithm: String,
    pub kdf: String,
    pub iterations: u32,
    pub salt_b64: String,
    pub nonce_b64: String,
    pub ciphertext_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportedAssetItem {
    pub kind: String,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub version: String,
    pub source_type: String,
    pub source_url: Option<String>,
    pub synced_agents: Vec<String>,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub is_prerelease: bool,
    pub release_url: String,
    pub notes: String,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub asset_size_bytes: u64,
    pub published_at: Option<String>,
}

fn encrypt_secrets(
    secrets: &HashMap<String, String>,
    passphrase: &str,
) -> Result<EncryptedSecretsBlob, String> {
    if passphrase.len() < 4 {
        return Err("加密口令长度至少 4 位".into());
    }
    let mut salt = [0u8; 16];
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut salt);
    rand::thread_rng().fill_bytes(&mut nonce_bytes);

    let mut key = [0u8; 32];
    pbkdf2::<Hmac<Sha256>>(passphrase.as_bytes(), &salt, PBKDF2_ITERS, &mut key)
        .map_err(|e| format!("PBKDF2 派生失败: {e}"))?;

    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let plaintext = serde_json::to_vec(secrets).map_err(|e| e.to_string())?;
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), plaintext.as_ref())
        .map_err(|_| "密钥加密失败".to_string())?;

    let b64 = base64::engine::general_purpose::STANDARD;
    Ok(EncryptedSecretsBlob {
        algorithm: "AES-256-GCM".into(),
        kdf: "PBKDF2-HMAC-SHA256".into(),
        iterations: PBKDF2_ITERS,
        salt_b64: b64.encode(salt),
        nonce_b64: b64.encode(nonce_bytes),
        ciphertext_b64: b64.encode(ciphertext),
    })
}

fn decrypt_secrets(
    blob: &EncryptedSecretsBlob,
    passphrase: &str,
) -> Result<HashMap<String, String>, String> {
    let b64 = base64::engine::general_purpose::STANDARD;
    let salt = b64
        .decode(&blob.salt_b64)
        .map_err(|_| "备份文件 salt 格式无效".to_string())?;
    let nonce_bytes = b64
        .decode(&blob.nonce_b64)
        .map_err(|_| "备份文件 nonce 格式无效".to_string())?;
    let ciphertext = b64
        .decode(&blob.ciphertext_b64)
        .map_err(|_| "备份文件密文格式无效".to_string())?;

    let mut key = [0u8; 32];
    pbkdf2::<Hmac<Sha256>>(
        passphrase.as_bytes(),
        &salt,
        blob.iterations.max(10_000),
        &mut key,
    )
    .map_err(|e| format!("PBKDF2 派生失败: {e}"))?;

    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let plaintext = cipher
        .decrypt(Nonce::from_slice(&nonce_bytes), ciphertext.as_ref())
        .map_err(|_| "解密失败：口令错误或备份文件已被篡改".to_string())?;

    serde_json::from_slice(&plaintext).map_err(|e| format!("解析密钥载荷失败: {e}"))
}

const REDACTED_PLACEHOLDER: &str = "";

fn sanitize_asset_content_for_export(kind: &str, content: &str) -> String {
    if kind == "mcp" {
        if let Ok(mut val) = serde_json::from_str::<Value>(content) {
            if let Some(obj) = val.as_object_mut() {
                if let Some(env_obj) = obj.get_mut("env").and_then(|v| v.as_object_mut()) {
                    for (_k, v) in env_obj.iter_mut() {
                        *v = Value::String(REDACTED_PLACEHOLDER.to_string());
                    }
                }
                if let Some(hdr_obj) = obj.get_mut("headers").and_then(|v| v.as_object_mut()) {
                    for (_k, v) in hdr_obj.iter_mut() {
                        *v = Value::String(REDACTED_PLACEHOLDER.to_string());
                    }
                }
            }
            if let Ok(s) = serde_json::to_string_pretty(&val) {
                return s;
            }
        }
    }
    content.to_string()
}

pub fn export_config_bundle(
    db: &Database,
    vault: &AccountVault,
    include_secrets: bool,
    passphrase: Option<&str>,
) -> Result<ConfigBundleResult, String> {
    let providers = db.list_providers()?;
    let routing_rules = db.list_routing_rules()?;
    let raw_mcp_servers = db.list_mcp_servers()?;
    let installed_assets = db.list_installed_assets()?;
    let workspaces = db.list_workspaces()?;
    let budget_raw = db.get_setting("proxy_budget_config")?.unwrap_or_default();

    let mut assets_out = Vec::new();
    for a in &installed_assets {
        let raw_content = std::fs::read_to_string(&a.local_path).unwrap_or_default();
        let content = sanitize_asset_content_for_export(&a.kind, &raw_content);
        assets_out.push(ExportedAssetItem {
            kind: a.kind.clone(),
            slug: a.slug.clone(),
            name: a.name.clone(),
            description: a.description.clone(),
            version: a.version.clone(),
            source_type: a.source_type.clone(),
            source_url: a.source_url.clone(),
            synced_agents: a.synced_agents.clone(),
            content,
        });
    }

    let mut custom_adapters: Vec<Value> = Vec::new();
    if let Ok(entries) = std::fs::read_dir(custom_adapters_dir()) {
        for entry in entries.flatten() {
            if entry.path().extension().and_then(|s| s.to_str()) == Some("json") {
                if let Ok(raw) = std::fs::read_to_string(entry.path()) {
                    if let Ok(v) = serde_json::from_str::<Value>(&raw) {
                        custom_adapters.push(v);
                    }
                }
            }
        }
    }

    // P0-2: NEVER leave MCP env or headers in plaintext in either export mode!
    let mut secret_map = HashMap::new();
    let mut sanitized_mcp_servers = Vec::with_capacity(raw_mcp_servers.len());
    for m in &raw_mcp_servers {
        let mut clean = m.clone();
        let mut clean_env = HashMap::new();
        for (k, v) in &m.env {
            if include_secrets && !v.is_empty() {
                secret_map.insert(format!("__mcp_env__::{}::{k}", m.slug), v.clone());
            }
            clean_env.insert(k.clone(), REDACTED_PLACEHOLDER.to_string());
        }
        let mut clean_headers = HashMap::new();
        for (k, v) in &m.headers {
            if include_secrets && !v.is_empty() {
                secret_map.insert(format!("__mcp_hdr__::{}::{k}", m.slug), v.clone());
            }
            clean_headers.insert(k.clone(), REDACTED_PLACEHOLDER.to_string());
        }
        clean.env = clean_env;
        clean.headers = clean_headers;
        sanitized_mcp_servers.push(clean);
    }

    let encrypted_blob = if include_secrets {
        let pass = passphrase
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "导出包含密钥的迁移包必须提供加密口令（严禁明文导出）".to_string())?;
        for p in &providers {
            if let Some(k) = vault.resolve_provider_key(db, &p.id) {
                if !k.is_empty() {
                    secret_map.insert(p.id.clone(), k);
                }
            }
        }
        Some(encrypt_secrets(&secret_map, pass)?)
    } else {
        None
    };

    let exported_at = Utc::now().to_rfc3339();
    let payload = json!({
        "format": BUNDLE_FORMAT,
        "appVersion": env!("CARGO_PKG_VERSION"),
        "exportedAt": exported_at,
        "providers": providers,
        "routingRules": routing_rules,
        "budgetConfig": serde_json::from_str::<Value>(&budget_raw).ok(),
        "mcpServers": sanitized_mcp_servers,
        "assets": assets_out,
        "workspaces": workspaces,
        "customAdapters": custom_adapters,
        "encryptedSecrets": encrypted_blob
    });

    let bundle_json = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
    Ok(ConfigBundleResult {
        exported_at,
        encrypted_secrets: encrypted_blob.is_some(),
        providers_count: providers.len(),
        routing_rules_count: routing_rules.len(),
        mcp_servers_count: sanitized_mcp_servers.len(),
        assets_count: assets_out.len(),
        workspaces_count: workspaces.len(),
        bundle_json,
    })
}

pub fn import_config_bundle(
    db: &Database,
    vault: &AccountVault,
    bundle_json: &str,
    passphrase: Option<&str>,
) -> Result<ImportBundleSummary, String> {
    let root: Value =
        serde_json::from_str(bundle_json).map_err(|e| format!("迁移包 JSON 无效: {e}"))?;
    let fmt = root.get("format").and_then(|v| v.as_str()).unwrap_or("");
    if fmt != BUNDLE_FORMAT {
        return Err(format!("不支持的迁移包格式: {fmt}"));
    }

    let mut summary = ImportBundleSummary {
        providers_imported: 0,
        secrets_restored: 0,
        routing_rules_imported: 0,
        mcp_servers_imported: 0,
        assets_imported: 0,
        workspaces_imported: 0,
    };

    // P1-3: If the bundle contains encryptedSecrets, passphrase is MANDATORY before mutating ANY local data!
    let mut restored_secrets: HashMap<String, String> = HashMap::new();
    if let Some(enc_val) = root.get("encryptedSecrets").filter(|v| !v.is_null()) {
        let blob: EncryptedSecretsBlob = serde_json::from_value(enc_val.clone())
            .map_err(|e| format!("加密密钥段格式错误: {e}"))?;
        let pass = passphrase
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "该迁移包包含加密密钥，请输入导出时设置的加密口令后再导入".to_string())?;
        restored_secrets = decrypt_secrets(&blob, pass)?;
    }

    if let Some(arr) = root.get("providers").and_then(|v| v.as_array()) {
        for item in arr {
            if let Ok(p) = serde_json::from_value::<ProviderRow>(item.clone()) {
                let raw_key = restored_secrets.get(&p.id).cloned();
                if raw_key.is_some() {
                    summary.secrets_restored += 1;
                }
                let _ = vault.save_byok_provider_with_format(
                    db,
                    p.id,
                    p.name,
                    p.kind,
                    p.api_format,
                    p.base_url,
                    raw_key,
                    p.priority,
                    p.is_builtin_66code,
                );
                summary.providers_imported += 1;
            }
        }
    }

    if let Some(arr) = root.get("routingRules").and_then(|v| v.as_array()) {
        for item in arr {
            if let Ok(r) = serde_json::from_value::<RoutingRuleRow>(item.clone()) {
                if db.upsert_routing_rule(&r).is_ok() {
                    summary.routing_rules_imported += 1;
                }
            }
        }
    }

    if let Some(budget) = root.get("budgetConfig").filter(|v| v.is_object()) {
        if let Ok(s) = serde_json::to_string(budget) {
            let _ = db.set_setting("proxy_budget_config", &s);
        }
    }

    // P1-2: Import assets FIRST, then import authoritative mcpServers so decrypted MCP manager
    // env/headers/enabled settings are NEVER clobbered by asset auto-registration!
    if let Some(arr) = root.get("assets").and_then(|v| v.as_array()) {
        for item in arr {
            if let Ok(a) = serde_json::from_value::<ExportedAssetItem>(item.clone()) {
                if !a.content.is_empty() {
                    let req = InstallAssetRequest {
                        kind: a.kind,
                        slug: a.slug,
                        name: a.name,
                        description: a.description,
                        version: a.version,
                        source_type: a.source_type,
                        source_url: a.source_url,
                        content: a.content,
                        target_agents: a.synced_agents,
                        project_path: None,
                        allow_caution_override: false,
                        restricted_tier: None,
                        bound_model: None,
                    };
                    if let Ok(res) = install_and_sync_asset(db, req) {
                        if res.installed {
                            summary.assets_imported += 1;
                        }
                    }
                }
            }
        }
    }

    if let Some(arr) = root.get("mcpServers").and_then(|v| v.as_array()) {
        for item in arr {
            if let Ok(mut m) = serde_json::from_value::<McpServerRow>(item.clone()) {
                for (k, v) in m.env.iter_mut() {
                    let lookup = format!("__mcp_env__::{}::{k}", m.slug);
                    if let Some(secret_val) = restored_secrets.get(&lookup) {
                        *v = secret_val.clone();
                        summary.secrets_restored += 1;
                    }
                }
                for (k, v) in m.headers.iter_mut() {
                    let lookup = format!("__mcp_hdr__::{}::{k}", m.slug);
                    if let Some(secret_val) = restored_secrets.get(&lookup) {
                        *v = secret_val.clone();
                        summary.secrets_restored += 1;
                    }
                }
                if save_and_sync_mcp_server(db, m).is_ok() {
                    summary.mcp_servers_imported += 1;
                }
            }
        }
    }

    if let Some(arr) = root.get("workspaces").and_then(|v| v.as_array()) {
        for item in arr {
            if let Ok(w) = serde_json::from_value::<WorkspaceProjectRow>(item.clone()) {
                if db.add_workspace(&w.name, &w.root_path, &w.default_branch).is_ok() {
                    summary.workspaces_imported += 1;
                }
            }
        }
    }

    if let Some(arr) = root.get("customAdapters").and_then(|v| v.as_array()) {
        for item in arr {
            if let Ok(s) = serde_json::to_string_pretty(item) {
                let _ = crate::agent_registry::import_custom_adapter(&s);
            }
        }
    }

    Ok(summary)
}

fn parse_semver(raw: &str) -> (u64, u64, u64) {
    let clean = raw
        .trim()
        .trim_start_matches('v')
        .split('-')
        .next()
        .unwrap_or("0.0.0");
    let parts: Vec<u64> = clean
        .split('.')
        .map(|s| s.parse::<u64>().unwrap_or(0))
        .collect();
    (
        *parts.first().unwrap_or(&0),
        *parts.get(1).unwrap_or(&0),
        *parts.get(2).unwrap_or(&0),
    )
}

pub fn is_newer_version(current: &str, candidate: &str) -> bool {
    parse_semver(candidate) > parse_semver(current)
}

fn pick_os_release_asset(assets: &[Value]) -> Option<(String, String, u64)> {
    let os = std::env::consts::OS;
    let preferred_exts: &[&str] = match os {
        "windows" => &["-setup.exe", ".msi", ".exe"],
        "macos" => &[".dmg", ".app.tar.gz"],
        _ => &[".AppImage", ".deb", ".rpm"],
    };

    for ext in preferred_exts {
        for a in assets {
            let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
            if name.ends_with(ext) {
                let url = a
                    .get("browser_download_url")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let size = a.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
                if !url.is_empty() {
                    return Some((name.to_string(), url, size));
                }
            }
        }
    }
    None
}

pub(crate) fn parse_official_manifest(current_version: &str, body: &Value) -> Option<AppUpdateInfo> {
    let raw_ver = body
        .get("version")
        .and_then(|v| v.as_str())?
        .trim()
        .trim_start_matches('v')
        .to_string();
    if raw_ver.is_empty() {
        return None;
    }
    let os_key = match std::env::consts::OS {
        "windows" => "windows",
        "macos" => "macos",
        _ => "linux",
    };
    let os_node = body.get(os_key).or_else(|| {
        if os_key == "windows" {
            body.get("assets").and_then(|a| a.get("windowsExe"))
        } else {
            None
        }
    });
    let mut asset_name = os_node
        .and_then(|o| o.get("name"))
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let mut asset_url = os_node
        .and_then(|o| o.get("url"))
        .and_then(|v| v.as_str())
        .map(str::to_string);
    // Guarantee Windows direct silent-upgrade installer URL even if a manifest omits the os block
    if os_key == "windows" && (asset_name.is_none() || asset_url.is_none()) {
        let fallback_name = format!("CodeDeck_{raw_ver}_x64-setup.exe");
        let fallback_url = format!(
            "https://www.66code.cc/downloads/codedeck/{fallback_name}"
        );
        asset_name = Some(fallback_name);
        asset_url = Some(fallback_url);
    }
    let asset_size_bytes = os_node
        .and_then(|o| o.get("size").or_else(|| o.get("sizeBytes")))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let release_url = body
        .get("releaseUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("https://www.66code.cc/codedeck")
        .to_string();
    let notes = body
        .get("notes")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let published_at = body
        .get("publishedAt")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let is_prerelease = body
        .get("prerelease")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    Some(AppUpdateInfo {
        has_update: is_newer_version(current_version, &raw_ver),
        current_version: current_version.to_string(),
        latest_version: raw_ver,
        is_prerelease,
        release_url,
        notes,
        asset_name,
        asset_url,
        asset_size_bytes,
        published_at,
    })
}

pub async fn check_app_update(http: &reqwest::Client) -> Result<AppUpdateInfo, String> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();

    // 1. Primary: fast 66code official CDN manifest (10s timeout + 1 retry so jitter never falls back to slow GitHub!)
    for attempt in 0..2 {
        let bust_url = format!(
            "{OFFICIAL_UPDATE_MANIFEST_URL}?t={}-{attempt}",
            Utc::now().timestamp()
        );
        if let Ok(resp) = http
            .get(&bust_url)
            .header("User-Agent", CODEDECK_UA)
            .header("Cache-Control", "no-cache")
            .timeout(std::time::Duration::from_secs(10))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(body) = resp.json::<Value>().await {
                    if let Some(info) = parse_official_manifest(&current_version, &body) {
                        return Ok(info);
                    }
                }
            }
        }
    }

    // 2. Fallback: GitHub Releases API
    let resp = http
        .get(GITHUB_RELEASES_URL)
        .header("User-Agent", CODEDECK_UA)
        .header("Accept", "application/vnd.github+json")
        .timeout(std::time::Duration::from_secs(8))
        .send()
        .await
        .map_err(|e| format!("检查更新失败: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("更新服务返回 HTTP {}", resp.status().as_u16()));
    }

    let list: Vec<Value> = resp
        .json()
        .await
        .map_err(|e| format!("解析更新列表失败: {e}"))?;

    let latest = list
        .into_iter()
        .find(|r| !r.get("draft").and_then(|v| v.as_bool()).unwrap_or(false))
        .ok_or_else(|| "当前已是最新版本".to_string())?;

    let tag = latest
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or(&current_version)
        .trim_start_matches('v')
        .to_string();
    let release_url = latest
        .get("html_url")
        .and_then(|v| v.as_str())
        .unwrap_or("https://www.66code.cc/codedeck")
        .to_string();
    let notes = latest
        .get("body")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let is_prerelease = latest
        .get("prerelease")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let published_at = latest
        .get("published_at")
        .and_then(|v| v.as_str())
        .map(str::to_string);

    let assets = latest
        .get("assets")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let picked = pick_os_release_asset(&assets);

    Ok(AppUpdateInfo {
        has_update: is_newer_version(&current_version, &tag),
        current_version,
        latest_version: tag,
        is_prerelease,
        release_url,
        notes,
        asset_name: picked.as_ref().map(|p| p.0.clone()),
        asset_url: picked.as_ref().map(|p| p.1.clone()),
        asset_size_bytes: picked.as_ref().map(|p| p.2).unwrap_or(0),
        published_at,
    })
}

const RANGE_DOWNLOAD_MIN_BYTES: u64 = 1024 * 1024;
const RANGE_DOWNLOAD_PARTS: u64 = 4;
const FILE_BUF_CAPACITY: usize = 256 * 1024;

/// Computes inclusive `(start, end)` byte ranges for `parts` parallel HTTP Range downloads.
pub(crate) fn compute_byte_ranges(total: u64, parts: u64) -> Vec<(u64, u64)> {
    let n = parts.max(1).min(total.max(1));
    let chunk = total / n;
    (0..n)
        .map(|i| {
            let start = i * chunk;
            let end = if i == n - 1 {
                total - 1
            } else {
                (i + 1) * chunk - 1
            };
            (start, end)
        })
        .collect()
}

/// Downloads `url` to `dest` using 4-way parallel HTTP Range requests (with 256 KB BufWriter
/// and per-chunk retry) whenever the server advertises `Accept-Ranges: bytes` and size >= 1 MB;
/// falls back cleanly to a buffered single stream otherwise.
pub(crate) async fn download_file_accelerated<F>(
    client: &reqwest::Client,
    url: &str,
    dest: &std::path::Path,
    mut on_progress: F,
) -> Result<(u64, u64), String>
where
    F: FnMut(u64, u64, u64) + Send,
{
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;

    let started = std::time::Instant::now();
    let probe_head = client
        .head(url)
        .header("User-Agent", CODEDECK_UA)
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await
        .ok();

    let (head_total, supports_ranges) = match probe_head {
        Some(r) if r.status().is_success() => {
            let len = r
                .headers()
                .get(reqwest::header::CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
            let accept_ranges = r
                .headers()
                .get(reqwest::header::ACCEPT_RANGES)
                .and_then(|v| v.to_str().ok())
                .is_some_and(|v| v.to_ascii_lowercase().contains("bytes"));
            (len, accept_ranges)
        }
        _ => (0, false),
    };

    if supports_ranges && head_total >= RANGE_DOWNLOAD_MIN_BYTES {
        let ranges = compute_byte_ranges(head_total, RANGE_DOWNLOAD_PARTS);
        let shared_downloaded = Arc::new(AtomicU64::new(0));
        let mut handles = Vec::with_capacity(ranges.len());
        let mut part_paths = Vec::with_capacity(ranges.len());

        for (idx, (start, end)) in ranges.into_iter().enumerate() {
            let part_path = dest.with_extension(format!("part{idx}"));
            part_paths.push(part_path.clone());
            let cli = client.clone();
            let u = url.to_string();
            let dl_counter = Arc::clone(&shared_downloaded);
            let expected_len = end - start + 1;

            handles.push(tokio::spawn(async move {
                let mut last_err = String::new();
                for attempt in 0..3 {
                    let mut attempt_added = 0u64;
                    let res = async {
                        let resp = cli
                            .get(&u)
                            .header("User-Agent", CODEDECK_UA)
                            .header(reqwest::header::RANGE, format!("bytes={start}-{end}"))
                            .send()
                            .await
                            .map_err(|e| format!("分片 {idx} 请求失败: {e}"))?;
                        if resp.status() != reqwest::StatusCode::PARTIAL_CONTENT {
                            return Err(format!("分片 {idx} 未返回 206 (HTTP {})", resp.status().as_u16()));
                        }
                        let raw_file = std::fs::File::create(&part_path)
                            .map_err(|e| format!("创建分片文件失败: {e}"))?;
                        let mut writer = std::io::BufWriter::with_capacity(FILE_BUF_CAPACITY, raw_file);
                        let mut stream = resp.bytes_stream();
                        while let Some(chunk_res) = stream.next().await {
                            let chunk = chunk_res.map_err(|e| format!("读取分片 {idx} 失败: {e}"))?;
                            writer.write_all(&chunk).map_err(|e| e.to_string())?;
                            let n = chunk.len() as u64;
                            attempt_added += n;
                            dl_counter.fetch_add(n, Ordering::Relaxed);
                        }
                        writer.flush().map_err(|e| e.to_string())?;
                        if attempt_added != expected_len {
                            return Err(format!(
                                "分片 {idx} 大小不完整 ({attempt_added}/{expected_len})"
                            ));
                        }
                        Ok::<(), String>(())
                    }
                    .await;

                    match res {
                        Ok(()) => return Ok::<(), String>(()),
                        Err(e) => {
                            if attempt_added > 0 {
                                dl_counter.fetch_sub(attempt_added, Ordering::Relaxed);
                            }
                            last_err = e;
                            if attempt < 2 {
                                tokio::time::sleep(std::time::Duration::from_millis(300)).await;
                            }
                        }
                    }
                }
                Err(last_err)
            }));
        }

        // Poll progress cleanly while parallel chunks download
        let mut last_pct = 999u64;
        let mut last_emit = std::time::Instant::now();
        loop {
            let all_done = handles.iter().all(|h| h.is_finished());
            let cur = shared_downloaded.load(Ordering::Relaxed);
            let pct = ((cur * 100) / head_total).min(99);
            if pct != last_pct || last_emit.elapsed().as_millis() >= 250 {
                last_pct = pct;
                last_emit = std::time::Instant::now();
                let secs = started.elapsed().as_secs_f64().max(0.05);
                let speed = (cur as f64 / secs) as u64;
                on_progress(cur, head_total, speed);
            }
            if all_done {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        }

        let mut all_ok = true;
        for h in handles {
            match h.await {
                Ok(Ok(())) => {}
                _ => {
                    all_ok = false;
                }
            }
        }

        if all_ok {
            let tmp_dest = dest.with_extension("download-tmp");
            let merge_res = (|| -> Result<u64, String> {
                let out_file =
                    std::fs::File::create(&tmp_dest).map_err(|e| format!("创建安装文件失败: {e}"))?;
                let mut writer = std::io::BufWriter::with_capacity(FILE_BUF_CAPACITY, out_file);
                let mut total_written = 0u64;
                for pp in &part_paths {
                    let mut in_file =
                        std::fs::File::open(pp).map_err(|e| format!("读取分片失败: {e}"))?;
                    total_written +=
                        std::io::copy(&mut in_file, &mut writer).map_err(|e| e.to_string())?;
                }
                writer.flush().map_err(|e| e.to_string())?;
                drop(writer);
                if total_written != head_total {
                    return Err(format!("合并后文件大小不匹配 ({total_written}/{head_total})"));
                }
                let _ = std::fs::remove_file(dest);
                std::fs::rename(&tmp_dest, dest).map_err(|e| e.to_string())?;
                Ok(total_written)
            })();
            for pp in &part_paths {
                let _ = std::fs::remove_file(pp);
            }
            if let Ok(written) = merge_res {
                return Ok((written, head_total));
            }
            let _ = std::fs::remove_file(&tmp_dest);
        } else {
            for pp in &part_paths {
                let _ = std::fs::remove_file(pp);
            }
        }
    }

    // Fallback: single-stream with 256 KB BufWriter
    let resp = client
        .get(url)
        .header("User-Agent", CODEDECK_UA)
        .send()
        .await
        .map_err(|e| format!("下载更新包失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("下载返回 HTTP {}", resp.status().as_u16()));
    }
    let total = resp.content_length().unwrap_or(head_total);
    let raw_file = std::fs::File::create(dest).map_err(|e| format!("创建安装文件失败: {e}"))?;
    let mut writer = std::io::BufWriter::with_capacity(FILE_BUF_CAPACITY, raw_file);
    let mut stream = resp.bytes_stream();
    let mut downloaded = 0u64;
    let mut last_pct = 999u64;
    let mut last_emit = std::time::Instant::now();

    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| format!("读取下载流失败: {e}"))?;
        writer.write_all(&chunk).map_err(|e| e.to_string())?;
        downloaded += chunk.len() as u64;
        let pct = if total > 0 {
            ((downloaded * 100) / total).min(100)
        } else {
            0
        };
        if pct != last_pct || last_emit.elapsed().as_millis() >= 250 {
            last_pct = pct;
            last_emit = std::time::Instant::now();
            let secs = started.elapsed().as_secs_f64().max(0.05);
            let speed = (downloaded as f64 / secs) as u64;
            on_progress(downloaded, total, speed);
        }
    }
    writer.flush().map_err(|e| e.to_string())?;
    Ok((downloaded, total))
}

pub async fn download_and_install_update(
    app: &tauri::AppHandle,
    db: &Database,
    http: &reqwest::Client,
    asset_url: &str,
    asset_name: &str,
) -> Result<String, String> {
    let safe_name: String = asset_name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' { c } else { '_' })
        .collect();
    // Respect user's custom cache directory if configured, else clean temp directory
    let dl_dir = crate::system_settings::effective_updates_cache_dir(db);
    std::fs::create_dir_all(&dl_dir).map_err(|e| format!("创建更新目录失败: {e}"))?;
    let dest = dl_dir.join(&safe_name);

    let dl_client = crate::system_settings::build_http_client(db, 180)
        .unwrap_or_else(|_| http.clone());
    let app_for_prog = app.clone();
    let (downloaded, total) = download_file_accelerated(&dl_client, asset_url, &dest, move |cur, tot, speed| {
        let pct = if tot > 0 { ((cur * 100) / tot).min(100) } else { 0 };
        let _ = app_for_prog.emit(
            "updater:progress",
            json!({
                "downloaded": cur,
                "total": tot,
                "percent": pct,
                "speedBytesPerSec": speed,
                "done": false
            }),
        );
    })
    .await?;

    if downloaded < 64 * 1024 || !dest.exists() {
        return Err(format!("下载的安装包不完整（仅 {downloaded} 字节），请重试"));
    }

    let _ = app.emit(
        "updater:progress",
        json!({
            "downloaded": downloaded,
            "total": total.max(downloaded),
            "percent": 100,
            "done": true,
            "path": dest.to_string_lossy()
        }),
    );

    // Precision silent self-upgrade on Windows NSIS: targets the EXACT current install folder
    // (including custom directories like `D:\Program files\CodeDeck`) when writable, else opens UAC wizard cleanly!
    #[cfg(target_os = "windows")]
    {
        let lower_name = safe_name.to_ascii_lowercase();
        if lower_name.ends_with("-setup.exe") || lower_name.ends_with(".exe") {
            let current_exe_path = std::env::current_exe().ok();
            let current_exe = current_exe_path
                .as_ref()
                .map(|p| strip_windows_verbatim_prefix(&p.to_string_lossy()))
                .unwrap_or_default();
            let install_dir = current_exe_path
                .as_ref()
                .and_then(|p| p.parent())
                .filter(|p| !p.to_string_lossy().to_ascii_lowercase().contains("\\target\\"))
                .map(|p| p.to_path_buf());

            let dir_is_writable = install_dir
                .as_ref()
                .map(|dir| {
                    let probe = dir.join(".codedeck-upgrade-probe.tmp");
                    let ok = std::fs::write(&probe, b"ok").is_ok();
                    let _ = std::fs::remove_file(&probe);
                    ok
                })
                .unwrap_or(false);

            let installer_str = strip_windows_verbatim_prefix(&dest.to_string_lossy());
            if dir_is_writable {
                let target_dir = install_dir.unwrap();
                let target_dir_str = strip_windows_verbatim_prefix(&target_dir.to_string_lossy());
                let relaunch_exe = if !current_exe.is_empty()
                    && !current_exe.to_ascii_lowercase().contains("\\target\\")
                {
                    current_exe
                } else {
                    strip_windows_verbatim_prefix(&target_dir.join("codedeck.exe").to_string_lossy())
                };

                // Write a dedicated `.cmd` helper script to avoid Rust's Windows `Command::args`
                // escaping quotes as `\"` (which causes `cmd.exe` to fail with "系统找不到指定的文件")
                // and to keep NSIS `/D=<dir>` cleanly on its own line!
                let bat_path = dl_dir.join("codedeck-apply-update.cmd");
                let bat_content =
                    build_windows_silent_upgrade_cmd(&installer_str, &target_dir_str, &relaunch_exe);
                std::fs::write(&bat_path, bat_content.as_bytes())
                    .map_err(|e| format!("写入升级脚本失败: {e}"))?;
                let bat_str = strip_windows_verbatim_prefix(&bat_path.to_string_lossy());

                let mut c = std::process::Command::new("cmd.exe");
                c.raw_arg(format!("/D /C \"\"{bat_str}\"\""));
                c.creation_flags(CREATE_NO_WINDOW);
                c.spawn()
                    .map_err(|e| format!("启动静默更新失败: {e}"))?;

                let app_handle = app.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                    app_handle.exit(0);
                });
                return Ok(format!("SILENT_UPGRADE:{}", dest.display()));
            } else {
                // Non-writable install dir (e.g. UAC-protected C:\Program Files): launch interactive installer cleanly
                launch_downloaded_file(&dest)?;
                let app_handle = app.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
                    app_handle.exit(0);
                });
                return Ok(dest.to_string_lossy().to_string());
            }
        }
        if lower_name.ends_with(".msi") {
            let clean_msi = strip_windows_verbatim_prefix(&dest.to_string_lossy());
            std::process::Command::new("msiexec.exe")
                .args(["/i", &clean_msi, "/passive"])
                .spawn()
                .map_err(|e| format!("启动 MSI 更新失败: {e}"))?;
            let app_handle = app.clone();
            tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(300)).await;
                app_handle.exit(0);
            });
            return Ok(format!("SILENT_UPGRADE:{}", dest.display()));
        }
    }

    launch_downloaded_file(&dest)?;
    Ok(dest.to_string_lossy().to_string())
}

pub(crate) fn strip_windows_verbatim_prefix(path: &str) -> String {
    let trimmed = path.trim();
    if let Some(rest) = trimmed.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = trimmed.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Build a standalone Windows `.cmd` updater script:
/// - `chcp 65001` ensures UTF-8 paths (Chinese folders) work cleanly;
/// - `ping 127.0.0.1 -n 3 >nul` waits ~2s reliably even under `CREATE_NO_WINDOW` (where `timeout` fails);
/// - `"{installer}" /S /D={target_dir}` sits on its OWN line so NSIS `/D=` captures paths with spaces cleanly;
/// - relaunches CodeDeck and self-deletes the temporary `.cmd`.
pub(crate) fn build_windows_silent_upgrade_cmd(
    installer_path: &str,
    target_dir: &str,
    relaunch_exe: &str,
) -> String {
    let inst = strip_windows_verbatim_prefix(installer_path);
    let dir = strip_windows_verbatim_prefix(target_dir);
    let exe = strip_windows_verbatim_prefix(relaunch_exe);
    format!(
        "@echo off\r\nchcp 65001 >nul 2>&1\r\nping 127.0.0.1 -n 3 >nul\r\n\"{inst}\" /S /D={dir}\r\nping 127.0.0.1 -n 2 >nul\r\nstart \"\" \"{exe}\"\r\ndel \"%~f0\" >nul 2>&1\r\n"
    )
}

pub fn launch_downloaded_file(path: &std::path::Path) -> Result<(), String> {
    let target = strip_windows_verbatim_prefix(&path.to_string_lossy());
    #[cfg(target_os = "windows")]
    {
        let mut c = std::process::Command::new("cmd.exe");
        c.raw_arg(format!("/D /C start \"\" \"{target}\""));
        c.creation_flags(CREATE_NO_WINDOW);
        c.spawn()
            .map_err(|e| format!("启动安装程序失败: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("打开安装包失败: {e}"))?;
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("打开安装包失败: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypted_secrets_roundtrip_and_rejects_wrong_passphrase() {
        let mut map = HashMap::new();
        map.insert("66code-official".into(), "sk-66code-secret-1234567890".into());
        let blob = encrypt_secrets(&map, "my-strong-pass").unwrap();
        assert_ne!(blob.ciphertext_b64, "sk-66code-secret-1234567890");
        let ok = decrypt_secrets(&blob, "my-strong-pass").unwrap();
        assert_eq!(ok.get("66code-official").unwrap(), "sk-66code-secret-1234567890");
        assert!(decrypt_secrets(&blob, "wrong-pass").is_err());
    }

    #[test]
    fn semver_comparison_handles_prerelease_and_v_prefix() {
        assert!(is_newer_version("0.1.0", "v0.2.0"));
        assert!(is_newer_version("0.1.0", "0.1.1"));
        assert!(!is_newer_version("0.1.0", "v0.1.0"));
        assert!(!is_newer_version("0.2.0", "0.1.9"));
    }

    #[test]
    fn range_downloader_splits_and_merges_exact_bytes_in_parallel() {
        let ranges = compute_byte_ranges(10, 4);
        assert_eq!(ranges, vec![(0, 1), (2, 3), (4, 5), (6, 9)]);

        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            use axum::http::{HeaderMap, HeaderValue, StatusCode};
            use axum::response::IntoResponse;
            use std::sync::Arc;

            let payload: Arc<Vec<u8>> =
                Arc::new((0..(1_500_000usize)).map(|i| (i % 251) as u8).collect());
            let p_head = Arc::clone(&payload);
            let p_get = Arc::clone(&payload);

            let app = axum::Router::new().route(
                "/pkg.exe",
                axum::routing::head(move || {
                    let len = p_head.len();
                    async move {
                        let mut h = HeaderMap::new();
                        h.insert("content-length", HeaderValue::from_str(&len.to_string()).unwrap());
                        h.insert("accept-ranges", HeaderValue::from_static("bytes"));
                        (StatusCode::OK, h)
                    }
                })
                .get(move |headers: HeaderMap| {
                    let data = Arc::clone(&p_get);
                    async move {
                        if let Some(rng) = headers.get("range").and_then(|v| v.to_str().ok()) {
                            let spec = rng.trim_start_matches("bytes=");
                            let (s, e) = spec.split_once('-').unwrap();
                            let start: usize = s.parse().unwrap();
                            let end: usize = e.parse().unwrap();
                            return (StatusCode::PARTIAL_CONTENT, data[start..=end].to_vec())
                                .into_response();
                        }
                        (StatusCode::OK, (*data).clone()).into_response()
                    }
                }),
            );

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            tokio::spawn(async move {
                let _ = axum::serve(listener, app).await;
            });

            let dir = tempfile::tempdir().unwrap();
            let dest = dir.path().join("setup.exe");
            let client = reqwest::Client::new();
            let mut ticks = 0usize;
            let (got, total) =
                download_file_accelerated(&client, &format!("http://127.0.0.1:{port}/pkg.exe"), &dest, |_, _, _| {
                    ticks += 1;
                })
                .await
                .unwrap();

            assert_eq!(got, payload.len() as u64);
            assert_eq!(total, payload.len() as u64);
            assert!(ticks > 0);
            let actual = std::fs::read(&dest).unwrap();
            assert_eq!(actual, *payload);
        });
    }

    #[test]
    fn official_cdn_manifest_parses_cleanly() {
        let manifest = json!({
            "version": "0.1.8",
            "publishedAt": "2026-12-26T08:30:00Z",
            "notes": "轻量静默更新与自动配 Key",
            "releaseUrl": "https://www.66code.cc/codedeck",
            "windows": {
                "name": "CodeDeck_0.1.8_x64-setup.exe",
                "url": "https://www.66code.cc/downloads/codedeck/CodeDeck_0.1.8_x64-setup.exe",
                "size": 8462933
            }
        });
        let info = parse_official_manifest("0.1.7", &manifest).unwrap();
        assert!(info.has_update);
        assert_eq!(info.latest_version, "0.1.8");
        if cfg!(target_os = "windows") {
            assert_eq!(info.asset_name.as_deref(), Some("CodeDeck_0.1.8_x64-setup.exe"));
            assert_eq!(info.asset_size_bytes, 8462933);
        }
    }

    #[test]
    fn windows_updater_cmd_strips_verbatim_prefix_and_executes_with_spaces() {
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\D:\Program files\CodeDeck\codedeck.exe"),
            r"D:\Program files\CodeDeck\codedeck.exe"
        );
        let script = build_windows_silent_upgrade_cmd(
            r"\\?\C:\Users\Pice\AppData\Local\Temp\CodeDeck-Updates\CodeDeck_0.1.12_x64-setup.exe",
            r"\\?\D:\Program files\CodeDeck",
            r"\\?\D:\Program files\CodeDeck\codedeck.exe",
        );
        assert!(!script.contains(r"\\?\"));
        assert!(!script.contains(r#"\""#));
        assert!(script.contains(
            "\"C:\\Users\\Pice\\AppData\\Local\\Temp\\CodeDeck-Updates\\CodeDeck_0.1.12_x64-setup.exe\" /S /D=D:\\Program files\\CodeDeck\r\n"
        ));
        assert!(script.contains("start \"\" \"D:\\Program files\\CodeDeck\\codedeck.exe\"\r\n"));

        #[cfg(target_os = "windows")]
        {
            let dir = tempfile::tempdir().unwrap();
            let spaced = dir.path().join("Program files").join("CodeDeck Test");
            std::fs::create_dir_all(&spaced).unwrap();
            let marker = spaced.join("ok.txt");
            let bat = spaced.join("codedeck-apply-update.cmd");
            let m_str = strip_windows_verbatim_prefix(&marker.to_string_lossy());
            let b_str = strip_windows_verbatim_prefix(&bat.to_string_lossy());
            std::fs::write(&bat, format!("@echo off\r\necho UPDATED>\"{m_str}\"\r\n")).unwrap();
            let status = std::process::Command::new("cmd.exe")
                .raw_arg(format!("/D /C \"\"{b_str}\"\""))
                .creation_flags(CREATE_NO_WINDOW)
                .status()
                .unwrap();
            assert!(status.success(), "cmd.exe /D /C failed on spaced path!");
            assert!(marker.exists(), "marker file not created by .cmd script!");
        }
    }
}
