use crate::account_vault::CODEDECK_UA;
use crate::db::{ConfigSnapshotRow, Database};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::Emitter;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command as AsyncCommand;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const EMBEDDED_ADAPTERS_JSON: &str =
    include_str!("../../../../registry/adapters/index.json");

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInstallMethod {
    pub kind: String,
    pub command: Option<String>,
    pub mirror_command: Option<String>,
    pub package_name: Option<String>,
    pub repo: Option<String>,
    pub url: Option<String>,
    pub windows_url: Option<String>,
    pub macos_url: Option<String>,
    pub linux_url: Option<String>,
    pub requires: Option<Vec<String>>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentConfigEnvKeys {
    pub base_url: Option<String>,
    pub api_key: Option<String>,
    pub model: Option<String>,
    pub disable_telemetry: Option<HashMap<String, String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentConfigRule {
    pub format: String,
    pub path_template: String,
    pub protocol: String,
    pub strip_v1: Option<bool>,
    pub append_v1: Option<bool>,
    pub wire_api: Option<String>,
    pub default_model: Option<String>,
    pub env_keys: Option<AgentConfigEnvKeys>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionRule {
    pub format: String,
    pub path_template: String,
    pub resume_command: Option<String>,
    pub retention_warning_days: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentAssetTargets {
    pub skills_dir: Option<String>,
    pub roles_dir: Option<String>,
    pub mcp_config_path: Option<String>,
    pub mcp_json_key: Option<String>,
    pub rules_file: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectPaths {
    pub windows: Option<Vec<String>>,
    pub macos: Option<Vec<String>>,
    pub linux: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentAdapterManifest {
    pub id: String,
    pub name: String,
    pub vendor: String,
    pub tier: String,
    pub category: String,
    pub description: String,
    pub description_en: String,
    pub homepage: String,
    pub binary: Option<String>,
    pub version_args: Option<Vec<String>>,
    pub detect_paths: Option<DetectPaths>,
    pub install: AgentInstallMethod,
    pub config: AgentConfigRule,
    pub session: AgentSessionRule,
    pub assets: AgentAssetTargets,
    pub launch_args: Option<Vec<String>>,
    pub supports_embedded_pty: bool,
    pub supports_worktree: bool,
    pub supports_custom_base_url: bool,
    pub builtin: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedAgentStatus {
    pub adapter: AgentAdapterManifest,
    pub installed: bool,
    pub version: Option<String>,
    pub executable_path: Option<String>,
    pub config_exists: bool,
    pub config_path: Option<String>,
    pub configured_provider: Option<String>,
    pub active_profile_id: Option<String>,
    pub has_snapshot: bool,
    pub doctor_issues: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvDoctorReport {
    pub node_version: Option<String>,
    pub npm_version: Option<String>,
    pub git_version: Option<String>,
    pub python_version: Option<String>,
    pub uv_version: Option<String>,
    pub os: String,
    pub arch: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyConfigResult {
    pub agent_id: String,
    pub config_path: String,
    pub snapshot: ConfigSnapshotRow,
    pub applied_base_url: String,
    pub applied_model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    pub ok: bool,
    pub status_code: u16,
    pub latency_ms: i64,
    pub endpoint: String,
    pub message: String,
}

pub fn load_all_adapters() -> Vec<AgentAdapterManifest> {
    let mut adapters: Vec<AgentAdapterManifest> =
        serde_json::from_str(EMBEDDED_ADAPTERS_JSON).unwrap_or_default();

    let custom_dir = custom_adapters_dir();
    if let Ok(entries) = std::fs::read_dir(custom_dir) {
        for entry in entries.flatten() {
            if entry.path().extension().and_then(|s| s.to_str()) == Some("json") {
                if let Ok(raw) = std::fs::read_to_string(entry.path()) {
                    if let Ok(mut manifest) = serde_json::from_str::<AgentAdapterManifest>(&raw) {
                        manifest.builtin = Some(false);
                        if let Some(pos) = adapters.iter().position(|a| a.id == manifest.id) {
                            adapters[pos] = manifest;
                        } else {
                            adapters.push(manifest);
                        }
                    }
                }
            }
        }
    }
    adapters
}

pub fn custom_adapters_dir() -> PathBuf {
    let dir = dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".codedeck")
        .join("custom-adapters");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

pub fn import_custom_adapter(json_str: &str) -> Result<AgentAdapterManifest, String> {
    let mut manifest: AgentAdapterManifest =
        serde_json::from_str(json_str).map_err(|e| format!("JSON 格式不符合适配器规范: {e}"))?;
    if manifest.id.trim().is_empty()
        || !manifest
            .id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        return Err("adapter id 仅允许小写字母、数字和短横线".into());
    }
    manifest.builtin = Some(false);
    let out = custom_adapters_dir().join(format!("{}.json", manifest.id));
    let pretty = serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?;
    std::fs::write(&out, pretty).map_err(|e| format!("保存自定义适配器失败: {e}"))?;
    Ok(manifest)
}

pub fn expand_path(template: &str) -> PathBuf {
    if template.is_empty() {
        return PathBuf::new();
    }
    let mut expanded = template.to_string();
    if expanded.starts_with("~/") || expanded.starts_with("~\\") {
        if let Some(home) = dirs::home_dir() {
            expanded = format!("{}{}", home.to_string_lossy(), &expanded[1..]);
        }
    }
    for env_key in ["LOCALAPPDATA", "APPDATA", "PROGRAMFILES", "USERPROFILE", "HOME"] {
        let token = format!("%{env_key}%");
        if expanded.contains(&token) {
            if let Ok(val) = std::env::var(env_key) {
                expanded = expanded.replace(&token, &val);
            }
        }
    }
    PathBuf::from(expanded)
}

pub fn run_env_doctor() -> EnvDoctorReport {
    EnvDoctorReport {
        node_version: probe_cmd_version("node", &["--version"]),
        npm_version: probe_cmd_version("npm", &["--version"]),
        git_version: probe_cmd_version("git", &["--version"]),
        python_version: probe_cmd_version("python", &["--version"])
            .or_else(|| probe_cmd_version("python3", &["--version"])),
        uv_version: probe_cmd_version("uv", &["--version"]),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
    }
}

pub fn detect_all_agents(db: &Database) -> Vec<DetectedAgentStatus> {
    let adapters = load_all_adapters();
    let snapshots = db.list_config_snapshots(None).unwrap_or_default();
    let profiles = db.list_agent_profiles(None).unwrap_or_default();

    adapters
        .into_iter()
        .map(|adapter| {
            let (installed, executable_path, version) = detect_single_agent(&adapter);
            let cfg_path = if adapter.config.path_template.is_empty() {
                None
            } else {
                Some(expand_path(&adapter.config.path_template))
            };
            let config_exists = cfg_path.as_ref().map(|p| p.exists()).unwrap_or(false);
            let mut doctor_issues = Vec::new();
            let mut configured_provider = None;

            if let Some(ref p) = cfg_path {
                if config_exists {
                    if let Ok(content) = std::fs::read_to_string(p) {
                        if content.contains("127.0.0.1") {
                            configured_provider = Some("CodeDeck 本地代理 (127.0.0.1)".into());
                        } else if content.contains("66code.cc") {
                            configured_provider = Some("66code (Direct)".into());
                        } else if content.contains("base_url") || content.contains("BASE_URL") {
                            configured_provider = Some("自定义供应商".into());
                        }

                        // Real pitfall detectors from 66code field testing!
                        if adapter.id == "claude-code" && content.contains("api.66code.cc/v1") {
                            doctor_issues.push(
                                "检测到 ANTHROPIC_BASE_URL 误带了 /v1（会导致 404），请点击一键配置自动修复"
                                    .into(),
                            );
                        }
                        if adapter.id == "codex" && content.contains("\"gpt-5.5\"") {
                            doctor_issues.push(
                                "检测到旧模型名 gpt-5.5（66code 会返回 503），建议切为 gpt-6.1-sol"
                                    .into(),
                            );
                        }
                    }
                }
            }

            if !installed {
                doctor_issues.push("本机尚未安装官方客户端，可点击一键下载安装".into());
            }

            let has_snapshot = snapshots.iter().any(|s| s.agent_id == adapter.id);
            let active_profile_id = profiles
                .iter()
                .find(|p| p.agent_id == adapter.id && p.active)
                .map(|p| p.id.clone());

            DetectedAgentStatus {
                adapter,
                installed,
                version,
                executable_path,
                config_exists,
                config_path: cfg_path.map(|p| p.to_string_lossy().to_string()),
                configured_provider,
                active_profile_id,
                has_snapshot,
                doctor_issues,
            }
        })
        .collect()
}

fn detect_single_agent(adapter: &AgentAdapterManifest) -> (bool, Option<String>, Option<String>) {
    if let Some(ref bin) = adapter.binary {
        if let Some(exe) = find_in_path(bin) {
            let args: Vec<&str> = adapter
                .version_args
                .as_ref()
                .map(|v| v.iter().map(|s| s.as_str()).collect())
                .unwrap_or_else(|| vec!["--version"]);
            let ver = probe_cmd_version(&exe, &args);
            return (true, Some(exe), ver);
        }
    }

    if let Some(ref paths) = adapter.detect_paths {
        let candidates = if cfg!(target_os = "windows") {
            paths.windows.as_ref()
        } else if cfg!(target_os = "macos") {
            paths.macos.as_ref()
        } else {
            paths.linux.as_ref()
        };
        if let Some(list) = candidates {
            for raw in list {
                let p = expand_path(raw);
                if p.exists() {
                    return (true, Some(p.to_string_lossy().to_string()), None);
                }
            }
        }
    }

    (false, None, None)
}

pub fn find_in_path(binary: &str) -> Option<String> {
    let mut cmd = if cfg!(target_os = "windows") {
        let mut c = Command::new("where");
        c.arg(binary);
        c
    } else {
        let mut c = Command::new("which");
        c.arg(binary);
        c
    };
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let line = stdout.lines().next()?.trim();
    if line.is_empty() {
        None
    } else {
        Some(line.to_string())
    }
}

fn probe_cmd_version(bin: &str, args: &[&str]) -> Option<String> {
    let mut cmd = if cfg!(target_os = "windows") && !bin.ends_with(".exe") {
        let mut c = Command::new("cmd");
        c.arg("/C").arg(bin);
        for a in args {
            c.arg(a);
        }
        c
    } else {
        let mut c = Command::new(bin);
        for a in args {
            c.arg(a);
        }
        c
    };
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let first = text.lines().next().unwrap_or("").trim();
    if first.is_empty() {
        let err = String::from_utf8_lossy(&out.stderr);
        let efirst = err.lines().next().unwrap_or("").trim();
        if efirst.is_empty() {
            None
        } else {
            Some(efirst.chars().take(64).collect())
        }
    } else {
        Some(first.chars().take(64).collect())
    }
}

pub fn format_effective_base_url(adapter: &AgentAdapterManifest, raw_base: &str) -> String {
    let trimmed = raw_base.trim().trim_end_matches('/');
    if adapter.config.strip_v1.unwrap_or(false) {
        return trimmed.trim_end_matches("/v1").to_string();
    }
    if adapter.config.append_v1.unwrap_or(false) {
        if trimmed.ends_with("/v1") {
            return trimmed.to_string();
        }
        return format!("{trimmed}/v1");
    }
    trimmed.to_string()
}

pub fn apply_agent_config(
    db: &Database,
    agent_id: &str,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
    reason: &str,
) -> Result<ApplyConfigResult, String> {
    let adapters = load_all_adapters();
    let adapter = adapters
        .into_iter()
        .find(|a| a.id == agent_id)
        .ok_or_else(|| format!("未找到 Agent 适配器: {agent_id}"))?;

    if adapter.config.format == "none" || adapter.config.path_template.is_empty() {
        return Err(format!("{} 不支持自动写盘配置，请在客户端内手动配置", adapter.name));
    }

    let cfg_path = expand_path(&adapter.config.path_template);
    let effective_base = format_effective_base_url(&adapter, base_url);
    let effective_model = model
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| adapter.config.default_model.clone());

    let previous = std::fs::read_to_string(&cfg_path).unwrap_or_default();
    let snapshot = db.save_config_snapshot(
        agent_id,
        &cfg_path.to_string_lossy(),
        &previous,
        reason,
    )?;

    let next_content = match adapter.id.as_str() {
        "claude-code" => build_claude_code_config(&previous, &effective_base, api_key, effective_model.as_deref())?,
        "codex" => build_codex_toml_config(&previous, &effective_base, api_key, effective_model.as_deref())?,
        _ => match adapter.config.format.as_str() {
            "json" | "env-only" => build_generic_json_config(&previous, &adapter, &effective_base, api_key, effective_model.as_deref())?,
            "toml" => build_generic_toml_config(&previous, &effective_base, api_key, effective_model.as_deref()),
            "yaml" => build_generic_yaml_config(&effective_base, api_key, effective_model.as_deref()),
            _ => return Err(format!("不支持的配置格式: {}", adapter.config.format)),
        },
    };

    atomic_write(&cfg_path, &next_content)?;

    Ok(ApplyConfigResult {
        agent_id: agent_id.to_string(),
        config_path: cfg_path.to_string_lossy().to_string(),
        snapshot,
        applied_base_url: effective_base,
        applied_model: effective_model,
    })
}

pub fn restore_config_snapshot(db: &Database, snapshot_id: &str) -> Result<String, String> {
    let snap = db
        .get_config_snapshot(snapshot_id)?
        .ok_or_else(|| "快照不存在".to_string())?;
    let path = PathBuf::from(&snap.file_path);
    atomic_write(&path, &snap.original_content)?;
    Ok(snap.file_path)
}

fn atomic_write(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;
    }
    let tmp = path.with_extension("codedeck.tmp");
    std::fs::write(&tmp, content).map_err(|e| format!("写入临时配置失败: {e}"))?;
    std::fs::rename(&tmp, path).or_else(|_| {
        std::fs::copy(&tmp, path)?;
        let _ = std::fs::remove_file(&tmp);
        Ok::<(), std::io::Error>(())
    })
    .map_err(|e| format!("原子替换配置失败: {e}"))?;
    Ok(())
}

fn build_claude_code_config(
    existing: &str,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
) -> Result<String, String> {
    let mut root: Value = if existing.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(existing).unwrap_or_else(|_| json!({}))
    };
    if !root.is_object() {
        root = json!({});
    }
    let obj = root.as_object_mut().unwrap();
    let env_val = obj.entry("env").or_insert_with(|| json!({}));
    if !env_val.is_object() {
        *env_val = json!({});
    }
    let env_map = env_val.as_object_mut().unwrap();
    // Guarantee no trailing /v1 for Anthropic Claude Code!
    env_map.insert(
        "ANTHROPIC_BASE_URL".into(),
        Value::String(base_url.trim_end_matches("/v1").to_string()),
    );
    env_map.insert("ANTHROPIC_AUTH_TOKEN".into(), Value::String(api_key.to_string()));
    if let Some(m) = model {
        env_map.insert("ANTHROPIC_MODEL".into(), Value::String(m.to_string()));
    }
    env_map.insert("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC".into(), Value::String("1".into()));
    env_map.insert("DISABLE_TELEMETRY".into(), Value::String("1".into()));

    serde_json::to_string_pretty(&root).map_err(|e| e.to_string())
}

fn build_codex_toml_config(
    existing: &str,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
) -> Result<String, String> {
    let chosen_model = match model {
        Some("gpt-5.5") | None => "gpt-6.1-sol",
        Some(m) => m,
    };
    let mut table: toml::Table = if existing.trim().is_empty() {
        toml::Table::new()
    } else {
        toml::from_str(existing).unwrap_or_default()
    };
    table.insert("model".into(), toml::Value::String(chosen_model.to_string()));
    table.insert("model_provider".into(), toml::Value::String("codedeck_66".into()));

    let providers_val = table
        .entry("model_providers")
        .or_insert_with(|| toml::Value::Table(toml::Table::new()));
    if !providers_val.is_table() {
        *providers_val = toml::Value::Table(toml::Table::new());
    }
    let mut p = toml::Table::new();
    p.insert("name".into(), toml::Value::String("CodeDeck (66code)".into()));
    p.insert("base_url".into(), toml::Value::String(base_url.to_string()));
    p.insert("wire_api".into(), toml::Value::String("responses".into()));
    p.insert("requires_openai_auth".into(), toml::Value::Boolean(false));
    p.insert("experimental_bearer_token".into(), toml::Value::String(api_key.to_string()));
    p.insert("supports_websockets".into(), toml::Value::Boolean(false));
    providers_val
        .as_table_mut()
        .unwrap()
        .insert("codedeck_66".into(), toml::Value::Table(p));

    toml::to_string_pretty(&table).map_err(|e| e.to_string())
}

fn build_generic_json_config(
    existing: &str,
    adapter: &AgentAdapterManifest,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
) -> Result<String, String> {
    let mut root: Value = if existing.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(existing).unwrap_or_else(|_| json!({}))
    };
    if !root.is_object() {
        root = json!({});
    }
    let obj = root.as_object_mut().unwrap();
    if adapter.id == "zcode-cli" || adapter.id == "zcode-desktop" {
        obj.insert(
            "api".into(),
            json!({
                "type": "openai",
                "baseUrl": base_url,
                "apiKey": api_key,
                "model": model.unwrap_or("glm-5.3")
            }),
        );
        obj.insert("baseURL".into(), Value::String(base_url.to_string()));
    } else if adapter.id == "opencode" {
        obj.insert(
            "provider".into(),
            json!({
                "66code": {
                    "npm": "@ai-sdk/openai-compatible",
                    "name": "66code",
                    "options": {
                        "baseURL": base_url,
                        "apiKey": api_key
                    }
                }
            }),
        );
    } else {
        obj.insert("baseUrl".into(), Value::String(base_url.to_string()));
        obj.insert("apiKey".into(), Value::String(api_key.to_string()));
        if let Some(m) = model {
            obj.insert("model".into(), Value::String(m.to_string()));
        }
    }
    serde_json::to_string_pretty(&root).map_err(|e| e.to_string())
}

fn build_generic_toml_config(
    existing: &str,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
) -> String {
    let mut table: toml::Table = if existing.trim().is_empty() {
        toml::Table::new()
    } else {
        toml::from_str(existing).unwrap_or_default()
    };
    let mut provider = toml::Table::new();
    provider.insert("base_url".into(), toml::Value::String(base_url.to_string()));
    provider.insert("api_key".into(), toml::Value::String(api_key.to_string()));
    if let Some(m) = model {
        provider.insert("model".into(), toml::Value::String(m.to_string()));
    }
    table.insert("codedeck_provider".into(), toml::Value::Table(provider));
    toml::to_string_pretty(&table).unwrap_or_default()
}

fn build_generic_yaml_config(base_url: &str, api_key: &str, model: Option<&str>) -> String {
    let m = model.unwrap_or("claude-sonnet-5-5");
    format!(
        "# Generated by CodeDeck (by 66code)\nopenai-api-base: \"{base_url}\"\nopenai-api-key: \"{api_key}\"\nmodel: \"{m}\"\n"
    )
}

pub async fn probe_agent_endpoint(
    base_url: &str,
    api_key: &str,
    protocol: &str,
    model: &str,
) -> ProbeResult {
    let started = std::time::Instant::now();
    let client = match reqwest::Client::builder()
        .user_agent(CODEDECK_UA)
        .timeout(std::time::Duration::from_secs(20))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return ProbeResult {
                ok: false,
                status_code: 0,
                latency_ms: 0,
                endpoint: base_url.to_string(),
                message: e.to_string(),
            }
        }
    };

    let clean = base_url.trim_end_matches('/').trim_end_matches("/v1");
    let (url, req) = if protocol == "anthropic" {
        let u = format!("{clean}/v1/messages");
        let r = client
            .post(&u)
            .header("User-Agent", CODEDECK_UA)
            .header("x-api-key", api_key)
            .header("Authorization", format!("Bearer {api_key}"))
            .header("anthropic-version", "2023-06-01")
            .json(&json!({
                "model": model,
                "max_tokens": 16,
                "messages": [{"role": "user", "content": "Reply OK"}]
            }));
        (u, r)
    } else if protocol == "openai-responses" {
        let u = format!("{clean}/v1/responses");
        let r = client
            .post(&u)
            .header("User-Agent", CODEDECK_UA)
            .bearer_auth(api_key)
            .json(&json!({
                "model": model,
                "input": "Reply OK",
                "max_output_tokens": 16
            }));
        (u, r)
    } else {
        let u = format!("{clean}/v1/chat/completions");
        let r = client
            .post(&u)
            .header("User-Agent", CODEDECK_UA)
            .bearer_auth(api_key)
            .json(&json!({
                "model": model,
                "max_tokens": 16,
                "messages": [{"role": "user", "content": "Reply OK"}]
            }));
        (u, r)
    };

    match req.send().await {
        Ok(resp) => {
            let code = resp.status().as_u16();
            let latency = started.elapsed().as_millis() as i64;
            let body = resp.text().await.unwrap_or_default();
            if (200..300).contains(&code) {
                ProbeResult {
                    ok: true,
                    status_code: code,
                    latency_ms: latency,
                    endpoint: url,
                    message: format!("端到端实测通过 ({latency} ms)"),
                }
            } else {
                let hint = translate_http_error(code, model, &body);
                ProbeResult {
                    ok: false,
                    status_code: code,
                    latency_ms: latency,
                    endpoint: url,
                    message: hint,
                }
            }
        }
        Err(e) => ProbeResult {
            ok: false,
            status_code: 0,
            latency_ms: started.elapsed().as_millis() as i64,
            endpoint: url,
            message: format!("连接失败: {e}"),
        },
    }
}

pub fn translate_http_error(status: u16, model: &str, raw_body: &str) -> String {
    match status {
        401 => "密钥无效或已停用（401），请检查选中的 API Key".into(),
        403 if raw_body.contains("1010") => "触发 Cloudflare WAF 1010（缺 User-Agent），CodeDeck 代理会自动修复此问题".into(),
        403 => "余额不足或模型不在该 Key 白名单内（403）".into(),
        404 if raw_body.contains("/v1/v1") => "Base URL 误带了双 /v1，请使用 CodeDeck 一键修复".into(),
        503 => format!("上游 503：模型 `{model}` 可能不在当前货架（如旧名 gpt-5.5），请切换为 66code 模型广场在售型号"),
        _ => format!("HTTP {status}: {}", raw_body.chars().take(180).collect::<String>()),
    }
}

pub async fn install_agent_official(
    app: tauri::AppHandle,
    agent_id: &str,
    use_china_mirror: bool,
) -> Result<String, String> {
    let adapters = load_all_adapters();
    let adapter = adapters
        .into_iter()
        .find(|a| a.id == agent_id)
        .ok_or_else(|| format!("未找到 Agent: {agent_id}"))?;

    // GUI apps or URL-only installers open official download page cleanly
    if adapter.tier == "tier2-gui" || adapter.install.command.is_none() {
        let target_url = if cfg!(target_os = "windows") {
            adapter.install.windows_url.as_ref()
        } else if cfg!(target_os = "macos") {
            adapter.install.macos_url.as_ref()
        } else {
            adapter.install.linux_url.as_ref()
        }
        .or(adapter.install.url.as_ref())
        .unwrap_or(&adapter.homepage)
        .clone();

        let _ = app.emit(
            "agent:install-log",
            json!({
                "agentId": agent_id,
                "line": format!("正在打开 {} 官方下载入口: {}", adapter.name, target_url),
                "done": true,
                "ok": true
            }),
        );
        return Ok(format!("OPEN_URL:{target_url}"));
    }

    let cmd_str = if use_china_mirror {
        adapter
            .install
            .mirror_command
            .as_ref()
            .or(adapter.install.command.as_ref())
            .cloned()
            .unwrap()
    } else {
        adapter.install.command.clone().unwrap()
    };

    let _ = app.emit(
        "agent:install-log",
        json!({ "agentId": agent_id, "line": format!("$ {cmd_str}"), "done": false }),
    );

    let mut child = if cfg!(target_os = "windows") {
        let mut c = AsyncCommand::new("cmd");
        c.arg("/C").arg(&cmd_str);
        #[cfg(target_os = "windows")]
        c.creation_flags(CREATE_NO_WINDOW);
        c.stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| format!("启动安装进程失败: {e}"))?
    } else {
        AsyncCommand::new("sh")
            .arg("-c")
            .arg(&cmd_str)
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| format!("启动安装进程失败: {e}"))?
    };

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let aid_out = agent_id.to_string();
    let app_out = app.clone();
    let t_out = tokio::spawn(async move {
        if let Some(s) = stdout {
            let mut lines = BufReader::new(s).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = app_out.emit(
                    "agent:install-log",
                    json!({ "agentId": aid_out, "line": line, "done": false }),
                );
            }
        }
    });

    let aid_err = agent_id.to_string();
    let app_err = app.clone();
    let t_err = tokio::spawn(async move {
        if let Some(s) = stderr {
            let mut lines = BufReader::new(s).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = app_err.emit(
                    "agent:install-log",
                    json!({ "agentId": aid_err, "line": line, "done": false }),
                );
            }
        }
    });

    let status = child.wait().await.map_err(|e| e.to_string())?;
    let _ = t_out.await;
    let _ = t_err.await;
    let ok = status.success();

    let _ = app.emit(
        "agent:install-log",
        json!({
            "agentId": agent_id,
            "line": if ok { "✅ 官方版本安装完成" } else { "❌ 安装进程异常退出，请查看日志" },
            "done": true,
            "ok": ok
        }),
    );

    if ok {
        Ok("INSTALLED".into())
    } else {
        Err(format!("安装退出码 {:?}", status.code()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn embeds_all_19_adapters_and_fixes_claude_codex_pitfalls() {
        let list = load_all_adapters();
        assert_eq!(list.len(), 19);
        let cc = list.iter().find(|a| a.id == "claude-code").unwrap();
        assert_eq!(
            format_effective_base_url(cc, "https://api.66code.cc/v1"),
            "https://api.66code.cc"
        );
        let codex = list.iter().find(|a| a.id == "codex").unwrap();
        assert_eq!(
            format_effective_base_url(codex, "https://api.66code.cc"),
            "https://api.66code.cc/v1"
        );

        let cc_cfg = build_claude_code_config("{}", "https://api.66code.cc/v1", "sk-test", Some("claude-sonnet-5-5")).unwrap();
        assert!(cc_cfg.contains("\"https://api.66code.cc\""));
        assert!(!cc_cfg.contains("api.66code.cc/v1"));

        let codex_cfg = build_codex_toml_config("", "https://api.66code.cc/v1", "sk-test", Some("gpt-5.5")).unwrap();
        assert!(codex_cfg.contains("gpt-6.1-sol"));
        assert!(codex_cfg.contains("wire_api = \"responses\""));
    }

    #[test]
    fn snapshot_and_atomic_rollback_work() {
        let dir = tempdir().unwrap();
        let db = Database::open_at(&dir.path().join("db.sqlite")).unwrap();
        let cfg = dir.path().join("settings.json");
        std::fs::write(&cfg, "{\"original\": true}").unwrap();
        let snap = db
            .save_config_snapshot("claude-code", &cfg.to_string_lossy(), "{\"original\": true}", "test")
            .unwrap();
        atomic_write(&cfg, "{\"modified\": true}").unwrap();
        assert!(std::fs::read_to_string(&cfg).unwrap().contains("modified"));
        restore_config_snapshot(&db, &snap.id).unwrap();
        assert_eq!(std::fs::read_to_string(&cfg).unwrap(), "{\"original\": true}");
    }
}
