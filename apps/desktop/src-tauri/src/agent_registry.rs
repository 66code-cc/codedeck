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
    pub windows_command: Option<String>,
    pub macos_command: Option<String>,
    pub linux_command: Option<String>,
    pub direct_download_windows: Option<String>,
    pub direct_download_macos: Option<String>,
    pub direct_download_linux: Option<String>,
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

fn detect_start_apps() -> Vec<(String, String)> {
    #[cfg(target_os = "windows")]
    {
        let mut c = Command::new("powershell.exe");
        c.args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            "Get-StartApps | ForEach-Object { \"$($_.Name)|$($_.AppID)\" }",
        ]);
        c.creation_flags(CREATE_NO_WINDOW);
        let Ok(out) = c.output() else {
            return Vec::new();
        };
        if !out.status.success() {
            return Vec::new();
        }
        String::from_utf8_lossy(&out.stdout)
            .lines()
            .filter_map(|line| {
                let (name, app_id) = line.split_once('|')?;
                let n = name.trim();
                let a = app_id.trim();
                if n.is_empty() || a.is_empty() {
                    None
                } else {
                    Some((n.to_string(), a.to_string()))
                }
            })
            .collect()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Vec::new()
    }
}

fn is_auxiliary_app_name(name_lower: &str, app_id_lower: &str, query_lower: &str) -> bool {
    const AUX_WORDS: &[&str] = &["helper", "updater", "uninstall", "installer", "crash", "setup", "broker"];
    AUX_WORDS.iter().any(|w| {
        !query_lower.contains(w) && (name_lower.contains(w) || app_id_lower.contains(w))
    })
}

pub(crate) fn find_start_app_id(start_apps: &[(String, String)], query: &str) -> Option<String> {
    let q = query.trim().to_ascii_lowercase();
    if q.is_empty() {
        return None;
    }
    let candidates: Vec<&(String, String)> = start_apps
        .iter()
        .filter(|(name, app_id)| {
            !is_auxiliary_app_name(&name.to_ascii_lowercase(), &app_id.to_ascii_lowercase(), &q)
        })
        .collect();

    candidates
        .iter()
        .find(|(name, app_id)| {
            name.to_ascii_lowercase() == q || app_id.to_ascii_lowercase() == q
        })
        .or_else(|| {
            candidates.iter().find(|(name, app_id)| {
                let nl = name.to_ascii_lowercase();
                let al = app_id.to_ascii_lowercase();
                let is_app_id_query = q.contains('.') || q.contains('!');
                if is_app_id_query {
                    al.starts_with(&q) || al.contains(&q)
                } else {
                    nl == q
                        || nl.starts_with(&format!("{q} "))
                        || nl.starts_with(&format!("{q}("))
                        || al.ends_with(&format!("!{q}"))
                }
            })
        })
        .map(|(_, app_id)| format!("startapp:{app_id}"))
}

pub fn detect_all_agents(db: &Database) -> Vec<DetectedAgentStatus> {
    let adapters = load_all_adapters();
    let snapshots = db.list_config_snapshots(None).unwrap_or_default();
    let profiles = db.list_agent_profiles(None).unwrap_or_default();
    let start_apps = detect_start_apps();

    adapters
        .into_iter()
        .map(|adapter| {
            let (installed, executable_path, version) = detect_single_agent(&adapter, &start_apps);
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

fn detect_msix_package(prefix: &str) -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        let local = std::env::var("LOCALAPPDATA").ok()?;
        let packages_dir = PathBuf::from(local).join("Packages");
        let entries = std::fs::read_dir(packages_dir).ok()?;
        let lower_prefix = prefix.to_ascii_lowercase();
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.to_ascii_lowercase().starts_with(&lower_prefix) {
                return Some(format!("msix:{name}"));
            }
        }
        None
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = prefix;
        None
    }
}

fn detect_single_agent(
    adapter: &AgentAdapterManifest,
    start_apps: &[(String, String)],
) -> (bool, Option<String>, Option<String>) {
    if let Some(ref bin) = adapter.binary {
        if let Some(exe) = find_in_path(bin) {
            let args: Vec<&str> = adapter
                .version_args
                .as_ref()
                .map(|v| v.iter().map(|s| s.as_str()).collect())
                .unwrap_or_else(|| vec!["--version"]);
            // Avoid spawning heavy desktop GUI apps with --version (some Electron/IDE binaries open a window)
            let ver = if adapter.tier == "tier1-cli" {
                probe_cmd_version(&exe, &args)
            } else {
                None
            };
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
                if let Some(msix_prefix) = raw.strip_prefix("msix:") {
                    if let Some(found) = detect_msix_package(msix_prefix) {
                        return (true, Some(found), None);
                    }
                    continue;
                }
                if let Some(app_name) = raw.strip_prefix("startapp:") {
                    if let Some(found) = find_start_app_id(start_apps, app_name) {
                        return (true, Some(found), None);
                    }
                    continue;
                }
                let p = expand_path(raw);
                if p.exists() {
                    let s = p.to_string_lossy().to_string();
                    let ver = if adapter.tier == "tier1-cli" {
                        let args: Vec<&str> = adapter
                            .version_args
                            .as_ref()
                            .map(|v| v.iter().map(|x| x.as_str()).collect())
                            .unwrap_or_else(|| vec!["--version"]);
                        probe_cmd_version(&s, &args)
                    } else {
                        None
                    };
                    return (true, Some(s), ver);
                }
            }
        }
    }

    (false, None, None)
}

/// Checks whether a candidate path on Windows is a genuine PE binary ("MZ" header, >= 64 bytes)
/// and NOT a 0-byte WindowsApps Store stub or an extensionless POSIX shell script.
pub fn is_safe_windows_exe(path: &Path) -> bool {
    let lower = path.to_string_lossy().to_ascii_lowercase();
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext != "exe" && ext != "com" {
        return false;
    }
    // Skip Microsoft Store zero-byte App Execution Aliases (e.g. WindowsApps\python3.exe)
    if lower.contains("\\microsoft\\windowsapps\\") {
        if let Ok(meta) = std::fs::symlink_metadata(path) {
            if meta.len() == 0 {
                return false;
            }
        }
    }
    let Ok(mut f) = std::fs::File::open(path) else {
        return false;
    };
    let Ok(meta) = f.metadata() else {
        return false;
    };
    if meta.len() < 64 {
        return false;
    }
    let mut magic = [0u8; 2];
    std::io::Read::read_exact(&mut f, &mut magic).is_ok() && magic == *b"MZ"
}

/// Picks the safest executable from `where.exe` output lines on Windows:
/// strictly ignores extensionless POSIX shims (e.g. `%APPDATA%\npm\claude`) that trigger
/// the Windows 10 "This app can't run on your PC" modal popup.
pub fn pick_best_windows_candidate<'a>(lines: impl IntoIterator<Item = &'a str>) -> Option<String> {
    let mut best_cmd: Option<String> = None;
    for raw in lines {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let p = Path::new(trimmed);
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        match ext.as_str() {
            "exe" | "com" => {
                if is_safe_windows_exe(p) {
                    return Some(trimmed.to_string());
                }
            }
            "cmd" | "bat" => {
                if best_cmd.is_none() && p.is_file() {
                    best_cmd = Some(trimmed.to_string());
                }
            }
            // NEVER pick extensionless POSIX scripts, .ps1, .sh, etc.
            _ => {}
        }
    }
    best_cmd
}

pub fn find_in_path(binary: &str) -> Option<String> {
    let mut cmd = if cfg!(target_os = "windows") {
        let mut c = Command::new("where.exe");
        c.arg(binary);
        c
    } else {
        let mut c = Command::new("which");
        c.arg(binary);
        c
    };
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    if let Ok(out) = cmd.output() {
        if out.status.success() {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let hit = if cfg!(target_os = "windows") {
                pick_best_windows_candidate(stdout.lines())
            } else {
                let line = stdout.lines().next().unwrap_or("").trim();
                if line.is_empty() {
                    None
                } else {
                    Some(line.to_string())
                }
            };
            if hit.is_some() {
                return hit;
            }
        }
    }

    // Fallback: GUI processes launched from Explorer can inherit a stale PATH before recent installs.
    // Check well-known user CLI directories directly via filesystem (zero extra process spawns).
    #[cfg(target_os = "windows")]
    {
        let mut fallback_dirs: Vec<PathBuf> = Vec::new();
        if let Ok(appdata) = std::env::var("APPDATA") {
            fallback_dirs.push(PathBuf::from(&appdata).join("npm"));
        }
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            fallback_dirs.push(PathBuf::from(&local).join("OpenAI").join("Codex").join("bin").join("codex-current"));
            fallback_dirs.push(PathBuf::from(&local).join("Microsoft").join("WinGet").join("Links"));
            fallback_dirs.push(PathBuf::from(&local).join("Programs"));
        }
        if let Some(home) = dirs::home_dir() {
            fallback_dirs.push(home.join(".local").join("bin"));
            fallback_dirs.push(home.join(".cargo").join("bin"));
            fallback_dirs.push(home.join(".bun").join("bin"));
        }
        let mut candidates = Vec::new();
        for dir in fallback_dirs {
            for ext in ["exe", "cmd", "bat"] {
                let cand = dir.join(format!("{binary}.{ext}"));
                if cand.is_file() {
                    candidates.push(cand.to_string_lossy().to_string());
                }
            }
        }
        let refs: Vec<&str> = candidates.iter().map(|s| s.as_str()).collect();
        if let Some(best) = pick_best_windows_candidate(refs) {
            return Some(best);
        }
    }

    None
}

fn probe_cmd_version(bin: &str, args: &[&str]) -> Option<String> {
    let mut cmd = if cfg!(target_os = "windows") {
        let lower = bin.to_ascii_lowercase();
        if lower.ends_with(".exe") || lower.ends_with(".com") {
            if !is_safe_windows_exe(Path::new(bin)) {
                return None;
            }
            let mut c = Command::new(bin);
            for a in args {
                c.arg(a);
            }
            c
        } else if lower.ends_with(".cmd") || lower.ends_with(".bat") {
            let mut c = Command::new("cmd.exe");
            c.args(["/D", "/Q", "/C", bin]);
            for a in args {
                c.arg(a);
            }
            c
        } else {
            // Bare name or non-Windows script: resolve first or bail out safely to avoid Win10 error popups
            let resolved = find_in_path(bin)?;
            return probe_cmd_version(&resolved, args);
        }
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

pub fn resolve_agent_executable(agent_id: &str) -> Option<String> {
    let adapters = load_all_adapters();
    let adapter = adapters.into_iter().find(|a| a.id == agent_id)?;
    let start_apps = detect_start_apps();
    let (installed, exec_path, _) = detect_single_agent(&adapter, &start_apps);
    if installed { exec_path } else { None }
}

pub fn launch_agent_app(agent_id: &str, project_path: Option<&str>) -> Result<String, String> {
    let adapters = load_all_adapters();
    let adapter = adapters
        .into_iter()
        .find(|a| a.id == agent_id)
        .ok_or_else(|| format!("未找到工具适配器: {agent_id}"))?;

    let start_apps = detect_start_apps();
    let (installed, exec_path, _) = detect_single_agent(&adapter, &start_apps);
    if !installed {
        return Err(format!("本机尚未检测到 {}，请先点击官方下载安装", adapter.name));
    }
    let exe = exec_path.unwrap_or_default();

    #[cfg(target_os = "windows")]
    {
        // Direct AppUserModelId launch via explorer.exe shell:AppsFolder\<AppID> (works cleanly for Store/MSIX/PWA/Electron apps!)
        if let Some(app_id) = exe.strip_prefix("startapp:") {
            Command::new("explorer.exe")
                .arg(format!("shell:AppsFolder\\{app_id}"))
                .spawn()
                .map_err(|e| format!("启动 {} 失败: {e}", adapter.name))?;
            return Ok(format!("已启动 {}", adapter.name));
        }

        if let Some(pfm) = exe.strip_prefix("msix:") {
            let resolved_id = start_apps
                .iter()
                .find(|(_, aid)| aid.to_ascii_lowercase().starts_with(&pfm.to_ascii_lowercase()))
                .map(|(_, aid)| aid.clone())
                .unwrap_or_else(|| format!("{pfm}!App"));
            Command::new("explorer.exe")
                .arg(format!("shell:AppsFolder\\{resolved_id}"))
                .spawn()
                .map_err(|e| format!("启动 {} 失败: {e}", adapter.name))?;
            return Ok(format!("已启动 {}", adapter.name));
        }

        let lower = exe.to_ascii_lowercase();
        let cwd_opt = project_path
            .filter(|s| !s.trim().is_empty() && Path::new(s).exists())
            .map(PathBuf::from)
            .or_else(dirs::home_dir);

        if lower.ends_with(".cmd") || lower.ends_with(".bat") || lower.ends_with(".ps1") {
            // Open CLI tools in a visible native terminal window with ExecutionPolicy Bypass so .ps1 never errors!
            let escaped = exe.replace('\'', "''");
            let ps_cmd = if lower.ends_with(".ps1") {
                format!("powershell.exe -NoExit -ExecutionPolicy Bypass -File '{escaped}'")
            } else {
                format!("& '{escaped}'")
            };
            let mut c = Command::new("powershell.exe");
            c.args(["-NoExit", "-ExecutionPolicy", "Bypass", "-Command", &ps_cmd]);
            if let Some(ref dir) = cwd_opt {
                c.current_dir(dir);
            }
            c.spawn().map_err(|e| format!("启动 {} 失败: {e}", adapter.name))?;
            return Ok(format!("已启动 {}", adapter.name));
        }

        // P1-1: Check tier1-cli BEFORE supports_worktree so native CLI .exe tools (e.g. codex.exe)
        // always open inside a visible PowerShell window instead of flashing invisibly via Start-Process!
        let escaped_exe = exe.replace('\'', "''");
        if adapter.tier == "tier1-cli" {
            let mut c = Command::new("powershell.exe");
            c.args([
                "-NoExit",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                &format!("& '{escaped_exe}'"),
            ]);
            if let Some(ref dir) = cwd_opt {
                c.current_dir(dir);
            }
            c.spawn().map_err(|e| format!("启动 {} 失败: {e}", adapter.name))?;
            return Ok(format!("已启动 {}", adapter.name));
        }

        // For real desktop GUI executables (e.g. Antigravity.exe, Cursor.exe, Windsurf.exe),
        // launch detached via Start-Process so Tauri never blocks or drops its window
        let ps_launch = if adapter.supports_worktree {
            if let Some(dir) = project_path.filter(|s| !s.trim().is_empty() && Path::new(s).exists()) {
                let escaped_dir = dir.replace('\'', "''");
                format!("Start-Process -FilePath '{escaped_exe}' -ArgumentList '\"{escaped_dir}\"'")
            } else {
                format!("Start-Process -FilePath '{escaped_exe}'")
            }
        } else {
            format!("Start-Process -FilePath '{escaped_exe}'")
        };

        let mut c = Command::new("powershell.exe");
        c.args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &ps_launch]);
        c.creation_flags(CREATE_NO_WINDOW);
        c.spawn().map_err(|e| format!("启动 {} 失败: {e}", adapter.name))?;
        return Ok(format!("已启动 {}", adapter.name));
    }

    #[cfg(target_os = "macos")]
    {
        let mut c = Command::new("open");
        if exe.ends_with(".app") {
            c.arg("-a").arg(&exe);
            if adapter.supports_worktree {
                if let Some(dir) = project_path.filter(|s| !s.trim().is_empty()) {
                    c.arg(dir);
                }
            }
        } else {
            c.arg(&exe);
        }
        c.spawn().map_err(|e| format!("启动 {} 失败: {e}", adapter.name))?;
        return Ok(format!("已启动 {}", adapter.name));
    }

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        let mut c = Command::new(&exe);
        if adapter.supports_worktree {
            if let Some(dir) = project_path.filter(|s| !s.trim().is_empty()) {
                c.arg(dir);
            }
        }
        c.spawn().map_err(|e| format!("启动 {} 失败: {e}", adapter.name))?;
        Ok(format!("已启动 {}", adapter.name))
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

const MULTI_SNAPSHOT_HEADER: &str = "CODEDECK_MULTI_SNAPSHOT_V1\n";

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SnapshotFileEntry {
    path: String,
    existed: bool,
    content: Option<String>,
    #[serde(default)]
    raw_bytes_b64: Option<String>,
}

/// P0-2: Only treat `NotFound` as a missing/new file. Any non-UTF-8 encoding (e.g. UTF-16 LE BOM)
/// or permission error aborts BEFORE modifying any file on disk!
fn read_optional_utf8_file(path: &Path) -> Result<Option<String>, String> {
    match std::fs::read(path) {
        Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(|_| {
            format!(
                "原配置文件 {} 不是 UTF-8 编码（如 UTF-16），为防破坏原内容已中止自动修改",
                path.display()
            )
        }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("无法读取原配置文件 {} ({e})，已中止写入", path.display())),
    }
}

/// P0-2: Capture exact original bytes lossless into the snapshot so rollback NEVER writes empty bytes.
fn capture_file_entry(path: &Path) -> Result<SnapshotFileEntry, String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    match std::fs::read(path) {
        Ok(bytes) => {
            let content = String::from_utf8(bytes.clone()).ok();
            Ok(SnapshotFileEntry {
                path: path.to_string_lossy().to_string(),
                existed: true,
                content,
                raw_bytes_b64: Some(STANDARD.encode(&bytes)),
            })
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(SnapshotFileEntry {
            path: path.to_string_lossy().to_string(),
            existed: false,
            content: None,
            raw_bytes_b64: None,
        }),
        Err(e) => Err(format!("快照备份原文件 {} 失败 ({e})", path.display())),
    }
}

fn encode_multi_snapshot(entries: &[SnapshotFileEntry]) -> Result<String, String> {
    let json_body = serde_json::to_string(entries).map_err(|e| e.to_string())?;
    Ok(format!("{MULTI_SNAPSHOT_HEADER}{json_body}"))
}

fn atomic_write_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;
    }
    let tmp = path.with_extension("codedeck.tmp");
    std::fs::write(&tmp, bytes).map_err(|e| format!("写入临时配置失败: {e}"))?;
    std::fs::rename(&tmp, path)
        .or_else(|_| {
            std::fs::copy(&tmp, path)?;
            let _ = std::fs::remove_file(&tmp);
            Ok::<(), std::io::Error>(())
        })
        .map_err(|e| format!("原子替换配置失败: {e}"))?;
    Ok(())
}

fn restore_file_entry(entry: &SnapshotFileEntry) -> Result<(), String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let p = PathBuf::from(&entry.path);
    if entry.existed {
        if let Some(ref b64) = entry.raw_bytes_b64 {
            let bytes = STANDARD
                .decode(b64)
                .map_err(|e| format!("解码快照原始字节失败 ({}): {e}", entry.path))?;
            return atomic_write_bytes(&p, &bytes);
        }
        if let Some(ref text) = entry.content {
            return atomic_write(&p, text);
        }
        return Err(format!("快照缺少原文件 {} 的内容，已中止回滚以防覆写为空文件", entry.path));
    } else if p.exists() {
        std::fs::remove_file(&p).map_err(|e| format!("移除新建配置文件 {} 失败: {e}", entry.path))
    } else {
        Ok(())
    }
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

    // P0-2: Strictly validate readability & UTF-8 BEFORE creating snapshot or writing anything!
    let previous = read_optional_utf8_file(&cfg_path)?.unwrap_or_default();

    let mut snapshot_entries = vec![capture_file_entry(&cfg_path)?];
    let gemini_env_path = if adapter.id == "gemini-cli" {
        cfg_path.parent().map(|p| p.join(".env"))
    } else {
        None
    };
    let existing_gemini_env = if let Some(ref env_p) = gemini_env_path {
        let env_txt = read_optional_utf8_file(env_p)?.unwrap_or_default();
        snapshot_entries.push(capture_file_entry(env_p)?);
        Some(env_txt)
    } else {
        None
    };
    let snapshot_payload = encode_multi_snapshot(&snapshot_entries)?;

    let (next_content, companion_write) = match adapter.id.as_str() {
        "claude-code" => (
            build_claude_code_config(&previous, &effective_base, api_key, effective_model.as_deref())?,
            None,
        ),
        "codex" => (
            build_codex_toml_config(&previous, &effective_base, api_key, effective_model.as_deref())?,
            None,
        ),
        "gemini-cli" => {
            let env_p = gemini_env_path.clone().ok_or_else(|| "无法定位 Gemini .env 目录".to_string())?;
            let existing_env = existing_gemini_env.unwrap_or_default();
            let (settings_out, env_out) = build_gemini_cli_config_bundle(
                &previous,
                &existing_env,
                &effective_base,
                api_key,
                effective_model.as_deref(),
            )?;
            (settings_out, Some((env_p, env_out)))
        }
        "kimi-code" => (
            build_kimi_toml_config(&previous, &effective_base, api_key, effective_model.as_deref())?,
            None,
        ),
        "goose" => (
            build_goose_yaml_config(&effective_base, api_key, effective_model.as_deref()),
            None,
        ),
        _ => match adapter.config.format.as_str() {
            "json" | "env-only" => (
                build_generic_json_config(&previous, &adapter, &effective_base, api_key, effective_model.as_deref())?,
                None,
            ),
            "toml" => (
                build_generic_toml_config(&previous, &effective_base, api_key, effective_model.as_deref())?,
                None,
            ),
            "yaml" => (
                build_generic_yaml_config(&effective_base, api_key, effective_model.as_deref()),
                None,
            ),
            _ => return Err(format!("不支持的配置格式: {}", adapter.config.format)),
        },
    };

    let snapshot = db.save_config_snapshot(
        agent_id,
        &cfg_path.to_string_lossy(),
        &snapshot_payload,
        reason,
    )?;

    if let Some((ref env_p, ref env_body)) = companion_write {
        atomic_write(env_p, env_body)?;
    }
    if let Err(err) = atomic_write(&cfg_path, &next_content) {
        if companion_write.is_some() {
            if let Some(env_entry) = snapshot_entries.get(1) {
                let _ = restore_file_entry(env_entry);
            }
        }
        return Err(err);
    }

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
    if let Some(rest) = snap.original_content.strip_prefix(MULTI_SNAPSHOT_HEADER) {
        let entries: Vec<SnapshotFileEntry> =
            serde_json::from_str(rest).map_err(|e| format!("解析多文件快照失败: {e}"))?;
        let mut errors = Vec::new();
        for entry in &entries {
            if let Err(e) = restore_file_entry(entry) {
                errors.push(e);
            }
        }
        if !errors.is_empty() {
            return Err(errors.join("; "));
        }
        return Ok(snap.file_path);
    }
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
        serde_json::from_str(existing)
            .map_err(|e| format!("原 Claude 配置文件 JSON 语法有误，为避免覆盖已中止写入: {e}"))?
    };
    if !root.is_object() {
        return Err("原 Claude 配置文件根节点不是 JSON 对象，已中止写入".into());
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
        toml::from_str(existing)
            .map_err(|e| format!("原 Codex 配置文件 TOML 语法有误，为避免覆盖已中止写入: {e}"))?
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
        serde_json::from_str(existing)
            .map_err(|e| format!("原配置文件 JSON 语法有误，为避免覆盖已中止写入: {e}"))?
    };
    if !root.is_object() {
        return Err("原配置文件根节点不是 JSON 对象，已中止写入".into());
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
        // P1-5: Preserve existing user providers and ONLY merge/upsert provider.66code!
        let provider_entry = obj.entry("provider").or_insert_with(|| json!({}));
        if !provider_entry.is_object() {
            *provider_entry = json!({});
        }
        provider_entry.as_object_mut().unwrap().insert(
            "66code".into(),
            json!({
                "npm": "@ai-sdk/openai-compatible",
                "name": "66code",
                "options": {
                    "baseURL": base_url,
                    "apiKey": api_key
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
) -> Result<String, String> {
    let mut table: toml::Table = if existing.trim().is_empty() {
        toml::Table::new()
    } else {
        toml::from_str(existing)
            .map_err(|e| format!("原配置文件 TOML 语法有误，为避免覆盖已中止写入: {e}"))?
    };
    let mut provider = toml::Table::new();
    provider.insert("base_url".into(), toml::Value::String(base_url.to_string()));
    provider.insert("api_key".into(), toml::Value::String(api_key.to_string()));
    if let Some(m) = model {
        provider.insert("model".into(), toml::Value::String(m.to_string()));
    }
    table.insert("codedeck_provider".into(), toml::Value::Table(provider));
    toml::to_string_pretty(&table).map_err(|e| e.to_string())
}

fn merge_dotenv_vars(existing_env: &str, updates: &[(&str, String)]) -> String {
    let mut seen_keys = std::collections::HashSet::new();
    let mut out_lines: Vec<String> = Vec::new();
    for line in existing_env.lines() {
        let trimmed = line.trim();
        if !trimmed.is_empty() && !trimmed.starts_with('#') {
            if let Some((k, _)) = trimmed.split_once('=') {
                let key = k.trim();
                if let Some((_, new_val)) = updates.iter().find(|(uk, _)| *uk == key) {
                    out_lines.push(format!("{key}={new_val}"));
                    seen_keys.insert(key.to_string());
                    continue;
                }
            }
        }
        out_lines.push(line.to_string());
    }
    for (uk, new_val) in updates {
        if !seen_keys.contains(*uk) {
            out_lines.push(format!("{uk}={new_val}"));
        }
    }
    let mut joined = out_lines.join("\n");
    if !joined.ends_with('\n') {
        joined.push('\n');
    }
    joined
}

fn build_gemini_cli_config_bundle(
    existing_settings: &str,
    existing_env: &str,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
) -> Result<(String, String), String> {
    let bare = base_url.trim_end_matches('/').trim_end_matches("/v1");
    let env_body = merge_dotenv_vars(
        existing_env,
        &[
            ("GOOGLE_GEMINI_BASE_URL", bare.to_string()),
            ("GEMINI_API_KEY", api_key.to_string()),
        ],
    );
    let mut root: Value = if existing_settings.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(existing_settings)
            .map_err(|e| format!("原 Gemini settings.json 语法有误，为避免覆盖已中止写入: {e}"))?
    };
    if !root.is_object() {
        return Err("原 Gemini settings.json 根节点不是 JSON 对象，已中止写入".into());
    }
    let obj = root.as_object_mut().unwrap();
    obj.insert(
        "security".into(),
        json!({ "auth": { "selectedType": "gemini-api-key" } }),
    );
    if let Some(m) = model {
        obj.insert("model".into(), json!({ "name": m }));
    }
    let settings_body = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    Ok((settings_body, env_body))
}

fn build_kimi_toml_config(
    existing: &str,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
) -> Result<String, String> {
    let mut table: toml::Table = if existing.trim().is_empty() {
        toml::Table::new()
    } else {
        toml::from_str(existing)
            .map_err(|e| format!("原 Kimi 配置文件 TOML 语法有误，为避免覆盖已中止写入: {e}"))?
    };
    let chosen_model = model.unwrap_or("kimi-k3");
    table.insert("default_model".into(), toml::Value::String("codedeck_66".into()));
    let providers = table
        .entry("providers")
        .or_insert_with(|| toml::Value::Table(toml::Table::new()));
    if let Some(pt) = providers.as_table_mut() {
        let mut p = toml::Table::new();
        p.insert("type".into(), toml::Value::String("openai_legacy".into()));
        p.insert("base_url".into(), toml::Value::String(base_url.to_string()));
        p.insert("api_key".into(), toml::Value::String(api_key.to_string()));
        pt.insert("codedeck_66".into(), toml::Value::Table(p));
    }
    let models = table
        .entry("models")
        .or_insert_with(|| toml::Value::Table(toml::Table::new()));
    if let Some(mt) = models.as_table_mut() {
        let mut m = toml::Table::new();
        m.insert("provider".into(), toml::Value::String("codedeck_66".into()));
        m.insert("model".into(), toml::Value::String(chosen_model.to_string()));
        m.insert("max_context_size".into(), toml::Value::Integer(128000));
        mt.insert("codedeck_66".into(), toml::Value::Table(m));
    }
    toml::to_string_pretty(&table).map_err(|e| e.to_string())
}

fn build_goose_yaml_config(base_url: &str, api_key: &str, model: Option<&str>) -> String {
    let m = model.unwrap_or("claude-sonnet-5-5");
    format!(
        "# Generated by CodeDeck (by 66code)\nGOOSE_PROVIDER: openai\nGOOSE_MODEL: \"{m}\"\nOPENAI_HOST: \"{base_url}\"\nOPENAI_BASE_PATH: \"chat/completions\"\nOPENAI_API_KEY: \"{api_key}\"\n"
    )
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

async fn download_official_binary(
    app: &tauri::AppHandle,
    agent_id: &str,
    download_url: &str,
    suggested_name: &str,
) -> Result<String, String> {
    use futures_util::StreamExt;
    let client = reqwest::Client::builder()
        .user_agent(CODEDECK_UA)
        .timeout(std::time::Duration::from_secs(300))
        .build()
        .map_err(|e| format!("初始化下载器失败: {e}"))?;

    let _ = app.emit(
        "agent:install-log",
        json!({
            "agentId": agent_id,
            "line": format!("正在直连官方源下载安装包: {download_url}"),
            "done": false
        }),
    );

    let resp = client
        .get(download_url)
        .send()
        .await
        .map_err(|e| format!("下载官方安装包失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("官方下载接口返回 HTTP {}", resp.status().as_u16()));
    }

    let final_name = resp
        .url()
        .path_segments()
        .and_then(|s| s.last())
        .filter(|s| s.contains('.') && s.len() > 3)
        .unwrap_or(suggested_name)
        .to_string();
    let safe_name: String = final_name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' { c } else { '_' })
        .collect();

    let dl_dir = dirs::download_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("CodeDeck-Installers");
    std::fs::create_dir_all(&dl_dir).map_err(|e| format!("创建下载目录失败: {e}"))?;
    let dest = dl_dir.join(&safe_name);

    let total = resp.content_length().unwrap_or(0);
    let mut file = std::fs::File::create(&dest).map_err(|e| format!("创建本地文件失败: {e}"))?;
    let mut stream = resp.bytes_stream();
    let mut downloaded = 0u64;
    let mut last_pct = 999u64;

    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| format!("下载中断: {e}"))?;
        std::io::Write::write_all(&mut file, &chunk).map_err(|e| e.to_string())?;
        downloaded += chunk.len() as u64;
        let pct = if total > 0 {
            ((downloaded * 100) / total).min(100)
        } else {
            0
        };
        if pct != last_pct && (pct % 5 == 0 || pct == 100) {
            last_pct = pct;
            let _ = app.emit(
                "agent:install-progress",
                json!({
                    "agentId": agent_id,
                    "downloaded": downloaded,
                    "total": total,
                    "percent": pct
                }),
            );
        }
    }
    drop(file);

    let _ = app.emit(
        "agent:install-log",
        json!({
            "agentId": agent_id,
            "line": format!("✅ 官方安装包已下载至 {}（{:.1} MB），正在自动拉起安装向导...", dest.display(), downloaded as f64 / 1_048_576.0),
            "done": true,
            "ok": true
        }),
    );

    crate::backup_updater::launch_downloaded_file(&dest)?;
    Ok(format!("DOWNLOADED:{}", dest.display()))
}

async fn resolve_github_release_asset(repo: &str) -> Option<(String, String)> {
    let client = reqwest::Client::builder()
        .user_agent(CODEDECK_UA)
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .ok()?;
    let url = format!("https://api.github.com/repos/{repo}/releases/latest");
    let resp = client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body: Value = resp.json().await.ok()?;
    let assets = body.get("assets")?.as_array()?;
    let preferred: &[&str] = if cfg!(target_os = "windows") {
        &[".exe", ".msi", "windows-x86_64.zip", "win-x64.zip", "win32.zip"]
    } else if cfg!(target_os = "macos") {
        &[".dmg", "universal.app.tar.gz", "darwin-arm64.zip", "macos.zip"]
    } else {
        &[".AppImage", ".deb", "linux-x86_64.tar.gz"]
    };
    for ext in preferred {
        for a in assets {
            let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
            if name.to_ascii_lowercase().ends_with(&ext.to_ascii_lowercase()) {
                let dl = a.get("browser_download_url").and_then(|v| v.as_str())?;
                return Some((name.to_string(), dl.to_string()));
            }
        }
    }
    None
}

async fn run_shell_installer(
    app: &tauri::AppHandle,
    agent_id: &str,
    cmd_str: &str,
) -> Result<String, String> {
    let _ = app.emit(
        "agent:install-log",
        json!({ "agentId": agent_id, "line": format!("$ {cmd_str}"), "done": false }),
    );

    let mut child = if cfg!(target_os = "windows") {
        let mut c = AsyncCommand::new("cmd");
        c.arg("/C").arg(cmd_str);
        #[cfg(target_os = "windows")]
        c.creation_flags(CREATE_NO_WINDOW);
        c.stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| format!("启动安装进程失败: {e}"))?
    } else {
        AsyncCommand::new("sh")
            .arg("-c")
            .arg(cmd_str)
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
    } else if status.code() == Some(-1978335189) {
        // Winget 0x8A15002B = APPINSTALLER_CLI_ERROR_UPDATE_NOT_APPLICABLE (already installed / up to date)
        Ok("ALREADY_INSTALLED".into())
    } else {
        Err(format!("安装未完成（退出码 {:?}），可改用「打开官方下载页」自行安装", status.code()))
    }
}

pub async fn install_prerequisite(app: tauri::AppHandle, runtime: &str) -> Result<String, String> {
    let (cmd, fallback_url): (Option<&str>, &str) = match (std::env::consts::OS, runtime) {
        ("windows", "node") => (
            Some("winget install --id=OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements"),
            "https://nodejs.org/en/download",
        ),
        ("windows", "git") => (
            Some("winget install --id=Git.Git -e --accept-package-agreements --accept-source-agreements"),
            "https://git-scm.com/downloads/win",
        ),
        ("windows", "python") => (
            Some("winget install --id=Python.Python.3.12 -e --accept-package-agreements --accept-source-agreements"),
            "https://www.python.org/downloads/windows/",
        ),
        ("windows", "uv") => (
            Some("powershell -NoProfile -ExecutionPolicy Bypass -Command \"irm https://astral.sh/uv/install.ps1 | iex\""),
            "https://docs.astral.sh/uv/getting-started/installation/",
        ),
        ("macos", "node") => (Some("brew install node"), "https://nodejs.org/en/download"),
        ("macos", "git") => (Some("brew install git"), "https://git-scm.com/downloads/mac"),
        ("macos", "python") => (Some("brew install python"), "https://www.python.org/downloads/macos/"),
        ("macos", "uv") => (Some("curl -LsSf https://astral.sh/uv/install.sh | sh"), "https://docs.astral.sh/uv/"),
        (_, "uv") => (Some("curl -LsSf https://astral.sh/uv/install.sh | sh"), "https://docs.astral.sh/uv/"),
        (_, "node") => (None, "https://nodejs.org/en/download"),
        (_, "git") => (None, "https://git-scm.com/downloads"),
        _ => (None, "https://www.python.org/downloads/"),
    };

    if let Some(c) = cmd {
        match run_shell_installer(&app, &format!("runtime-{runtime}"), c).await {
            Ok(s) => return Ok(s),
            Err(_) => return Ok(format!("OPEN_URL:{fallback_url}")),
        }
    }
    Ok(format!("OPEN_URL:{fallback_url}"))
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

    // 1. Direct binary download (e.g. Cursor IDE Windows direct installer) when available on current OS
    let direct_dl = if cfg!(target_os = "windows") {
        adapter.install.direct_download_windows.as_ref()
    } else if cfg!(target_os = "macos") {
        adapter.install.direct_download_macos.as_ref()
    } else {
        adapter.install.direct_download_linux.as_ref()
    };
    if let Some(dl_url) = direct_dl {
        let suggested = if cfg!(target_os = "windows") {
            format!("{}-setup.exe", adapter.id)
        } else if cfg!(target_os = "macos") {
            format!("{}.dmg", adapter.id)
        } else {
            format!("{}.AppImage", adapter.id)
        };
        if let Ok(res) = download_official_binary(&app, agent_id, dl_url, &suggested).await {
            return Ok(res);
        }
    }

    // 2. GitHub Releases direct binary resolver (ZCode Desktop, Goose, etc.) when no shell command or GUI app
    if adapter.install.kind == "github-release" && adapter.tier == "tier2-gui" {
        if let Some(ref repo) = adapter.install.repo {
            if let Some((name, dl_url)) = resolve_github_release_asset(repo).await {
                if let Ok(res) = download_official_binary(&app, agent_id, &dl_url, &name).await {
                    return Ok(res);
                }
            }
        }
    }

    // 3. OS-specific official install command (supports npm + China mirror, PowerShell irm|iex, winget, brew, VS Code extension)
    let os_cmd = if cfg!(target_os = "windows") {
        adapter.install.windows_command.as_ref()
    } else if cfg!(target_os = "macos") {
        adapter.install.macos_command.as_ref()
    } else {
        adapter.install.linux_command.as_ref()
    };

    let selected_cmd = if use_china_mirror && adapter.install.mirror_command.is_some() {
        adapter.install.mirror_command.clone()
    } else if let Some(c) = os_cmd {
        Some(c.clone())
    } else {
        adapter.install.command.clone()
    };

    if let Some(cmd_str) = selected_cmd {
        return run_shell_installer(&app, agent_id, &cmd_str).await;
    }

    // 4. GitHub Release binary fallback for CLI adapters without a shell command (e.g. Goose on Windows)
    if let Some(ref repo) = adapter.install.repo {
        if let Some((name, dl_url)) = resolve_github_release_asset(repo).await {
            if let Ok(res) = download_official_binary(&app, agent_id, &dl_url, &name).await {
                return Ok(res);
            }
        }
    }

    // 5. Fallback cleanly to official download portal for web-gated installers (e.g. WorkBuddy, MiniMax Design)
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
            "line": format!("正在打开 {} 官方下载页: {}", adapter.name, target_url),
            "done": true,
            "ok": true
        }),
    );
    Ok(format!("OPEN_URL:{target_url}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn embeds_all_23_adapters_and_fixes_claude_codex_pitfalls() {
        let list = load_all_adapters();
        assert_eq!(list.len(), 23);
        assert!(list.iter().any(|a| a.id == "antigravity"));
        assert!(list.iter().any(|a| a.id == "chatgpt-app"));
        assert!(list.iter().any(|a| a.id == "claude-app"));
        assert!(list.iter().any(|a| a.id == "gemini-app"));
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
    fn windows_candidate_filter_skips_posix_scripts_and_invalid_exes() {
        let dir = tempdir().unwrap();
        let posix_shim = dir.path().join("claude");
        let cmd_shim = dir.path().join("claude.cmd");
        let fake_exe = dir.path().join("broken.exe");
        std::fs::write(&posix_shim, "#!/bin/sh\nexec node cli.js \"$@\"\n").unwrap();
        std::fs::write(&cmd_shim, "@echo off\r\nnode cli.js %*\r\n").unwrap();
        std::fs::write(&fake_exe, "not a PE binary").unwrap();

        let chosen = pick_best_windows_candidate([
            posix_shim.to_string_lossy().as_ref(),
            fake_exe.to_string_lossy().as_ref(),
            cmd_shim.to_string_lossy().as_ref(),
        ]);
        assert_eq!(chosen, Some(cmd_shim.to_string_lossy().to_string()));
        assert!(!is_safe_windows_exe(&fake_exe));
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

    #[test]
    fn p0_4_gemini_dotenv_merges_and_multifile_snapshot_restores_both_files() {
        let dir = tempdir().unwrap();
        let db = Database::open_at(&dir.path().join("p04.sqlite")).unwrap();
        let settings_p = dir.path().join("settings.json");
        let env_p = dir.path().join(".env");

        let orig_settings = "{\"theme\": \"dark\"}";
        let orig_env = "CUSTOM_USER_VAR=keep_me_42\nGOOGLE_GEMINI_BASE_URL=https://generativelanguage.googleapis.com\n";
        std::fs::write(&settings_p, orig_settings).unwrap();
        std::fs::write(&env_p, orig_env).unwrap();

        let entries = vec![
            capture_file_entry(&settings_p).unwrap(),
            capture_file_entry(&env_p).unwrap(),
        ];
        let snap_payload = encode_multi_snapshot(&entries).unwrap();
        let snap = db
            .save_config_snapshot("gemini-cli", &settings_p.to_string_lossy(), &snap_payload, "proxy-takeover")
            .unwrap();

        let (next_settings, next_env) = build_gemini_cli_config_bundle(
            orig_settings,
            orig_env,
            "http://127.0.0.1:16660",
            "codedeck-local-proxy",
            Some("gemini-4-neon"),
        )
        .unwrap();
        assert!(next_env.contains("CUSTOM_USER_VAR=keep_me_42"));
        assert!(next_env.contains("GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:16660"));
        atomic_write(&env_p, &next_env).unwrap();
        atomic_write(&settings_p, &next_settings).unwrap();

        // Rollback MUST restore BOTH settings.json and .env completely (no 127.0.0.1 left behind)
        restore_config_snapshot(&db, &snap.id).unwrap();
        assert_eq!(std::fs::read_to_string(&settings_p).unwrap(), orig_settings);
        let restored_env = std::fs::read_to_string(&env_p).unwrap();
        assert_eq!(restored_env, orig_env);
        assert!(!restored_env.contains("127.0.0.1"));
    }

    #[test]
    fn p1_5_opencode_preserves_existing_providers_and_rejects_invalid_json() {
        let list = load_all_adapters();
        let oc = list.iter().find(|a| a.id == "opencode").unwrap();
        let existing = r#"{ "provider": { "existing": { "name": "KeepMe" } } }"#;
        let out = build_generic_json_config(existing, oc, "https://api.66code.cc/v1", "sk-66", None).unwrap();
        let parsed: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(parsed["provider"]["existing"]["name"], "KeepMe");
        assert_eq!(parsed["provider"]["66code"]["options"]["apiKey"], "sk-66");

        // Malformed JSON must fail rather than wipe user file
        let err = build_generic_json_config("{ broken json", oc, "https://api.66code.cc/v1", "sk-66", None);
        assert!(err.is_err());
    }

    #[test]
    fn p0_2_non_utf8_file_aborts_before_write_and_raw_bytes_snapshot_is_lossless() {
        let dir = tempdir().unwrap();
        let db = Database::open_at(&dir.path().join("p02_enc.sqlite")).unwrap();
        let env_p = dir.path().join(".env");
        // UTF-16 LE BOM + "UNIT=C\r\n" (18 bytes)
        let mut utf16_bytes: Vec<u8> = vec![0xFF, 0xFE];
        for ch in "UNIT=C\r\n".encode_utf16() {
            utf16_bytes.extend_from_slice(&ch.to_le_bytes());
        }
        assert_eq!(utf16_bytes.len(), 18);
        std::fs::write(&env_p, &utf16_bytes).unwrap();

        // read_optional_utf8_file MUST reject UTF-16 LE instead of silently returning empty string!
        assert!(read_optional_utf8_file(&env_p).is_err());
        assert_eq!(std::fs::read(&env_p).unwrap(), utf16_bytes);

        // And capture_file_entry + restore_config_snapshot MUST preserve exact 18 bytes losslessly!
        let entry = capture_file_entry(&env_p).unwrap();
        let payload = encode_multi_snapshot(&[entry]).unwrap();
        let snap = db
            .save_config_snapshot("gemini-cli", &env_p.to_string_lossy(), &payload, "test-raw-bytes")
            .unwrap();
        std::fs::write(&env_p, b"CORRUPTED").unwrap();
        restore_config_snapshot(&db, &snap.id).unwrap();
        assert_eq!(std::fs::read(&env_p).unwrap(), utf16_bytes);
    }
}
