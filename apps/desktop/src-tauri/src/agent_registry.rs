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
#[cfg(target_os = "windows")]
const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;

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

static START_APPS_CACHE: std::sync::OnceLock<std::sync::Mutex<Option<(std::time::Instant, Vec<(String, String)>)>>> =
    std::sync::OnceLock::new();
static DETECT_AGENTS_CACHE: std::sync::OnceLock<std::sync::Mutex<Option<(std::time::Instant, Vec<DetectedAgentStatus>)>>> =
    std::sync::OnceLock::new();

pub fn invalidate_agent_caches() {
    if let Some(m) = START_APPS_CACHE.get() {
        if let Ok(mut g) = m.lock() {
            *g = None;
        }
    }
    if let Some(m) = DETECT_AGENTS_CACHE.get() {
        if let Ok(mut g) = m.lock() {
            *g = None;
        }
    }
}

fn detect_start_apps() -> Vec<(String, String)> {
    detect_start_apps_cached(false)
}

fn read_c_string(buf: &[u8], start: usize) -> Option<String> {
    if start >= buf.len() {
        return None;
    }
    let end = buf[start..]
        .iter()
        .position(|&b| b == 0)
        .map(|i| start + i)
        .unwrap_or(buf.len());
    Some(String::from_utf8_lossy(&buf[start..end]).to_string())
}

fn read_u16_c_string(buf: &[u8], start: usize) -> Option<String> {
    if start + 2 > buf.len() {
        return None;
    }
    let mut units = Vec::new();
    let mut pos = start;
    while pos + 2 <= buf.len() {
        let u = u16::from_le_bytes([buf[pos], buf[pos + 1]]);
        if u == 0 {
            break;
        }
        units.push(u);
        pos += 2;
    }
    String::from_utf16(&units).ok()
}

/// Pure-Rust MS-SHLLINK (`.lnk`) local target `.exe` parser (zero PowerShell, ~0.03ms per file!).
#[cfg(target_os = "windows")]
fn parse_lnk_target_exe(path: &Path) -> Option<PathBuf> {
    let data = std::fs::read(path).ok()?;
    if data.len() < 76 || u32::from_le_bytes(data[0..4].try_into().ok()?) != 0x4C {
        return None;
    }
    let link_flags = u32::from_le_bytes(data[20..24].try_into().ok()?);
    let has_id_list = (link_flags & 0x01) != 0;
    let has_link_info = (link_flags & 0x02) != 0;
    if !has_link_info {
        return None;
    }
    let mut pos = 76usize;
    if has_id_list {
        if pos + 2 > data.len() {
            return None;
        }
        let id_len = u16::from_le_bytes(data[pos..pos + 2].try_into().ok()?) as usize;
        pos = pos.checked_add(2 + id_len)?;
    }
    if pos + 28 > data.len() {
        return None;
    }
    let info_size = u32::from_le_bytes(data[pos..pos + 4].try_into().ok()?) as usize;
    let info_hdr_size = u32::from_le_bytes(data[pos + 4..pos + 8].try_into().ok()?) as usize;
    let info_flags = u32::from_le_bytes(data[pos + 8..pos + 12].try_into().ok()?);
    if (info_flags & 0x01) == 0 || info_size < 28 || pos + info_size > data.len() {
        return None;
    }
    let info = &data[pos..pos + info_size];
    let target_str = if info_hdr_size >= 0x24 && info.len() >= 36 {
        let base_u = u32::from_le_bytes(info[28..32].try_into().ok()?) as usize;
        let suffix_u = u32::from_le_bytes(info[32..36].try_into().ok()?) as usize;
        if base_u > 0 {
            let b = read_u16_c_string(info, base_u)?;
            let s = if suffix_u > 0 {
                read_u16_c_string(info, suffix_u).unwrap_or_default()
            } else {
                String::new()
            };
            format!("{b}{s}")
        } else {
            let base_a = u32::from_le_bytes(info[16..20].try_into().ok()?) as usize;
            let suffix_a = u32::from_le_bytes(info[24..28].try_into().ok()?) as usize;
            let b = read_c_string(info, base_a)?;
            let s = if suffix_a > 0 {
                read_c_string(info, suffix_a).unwrap_or_default()
            } else {
                String::new()
            };
            format!("{b}{s}")
        }
    } else {
        let base_a = u32::from_le_bytes(info[16..20].try_into().ok()?) as usize;
        let suffix_a = u32::from_le_bytes(info[24..28].try_into().ok()?) as usize;
        let b = read_c_string(info, base_a)?;
        let s = if suffix_a > 0 {
            read_c_string(info, suffix_a).unwrap_or_default()
        } else {
            String::new()
        };
        format!("{b}{s}")
    };
    let trimmed = target_str.trim();
    if trimmed.is_empty() {
        return None;
    }
    let p = PathBuf::from(trimmed);
    if is_safe_windows_exe(&p) {
        Some(p)
    } else {
        None
    }
}

fn is_aux_appx_app_id(app_id_lower: &str) -> bool {
    const BAD_APP_IDS: &[&str] = &[
        "sshaskpass",
        "sshproxy",
        "nativehost",
        "commandrunner",
        "helper",
        "updater",
        "uninstall",
        "installer",
        "broker",
        "crash",
        "setup",
        "sharetarget",
    ];
    BAD_APP_IDS.iter().any(|w| app_id_lower.contains(w))
}

fn extract_xml_attr(tag: &str, attr: &str) -> Option<String> {
    let pattern = format!("{attr}=\"");
    let idx = tag.find(&pattern)?;
    let rest = &tag[idx + pattern.len()..];
    let end = rest.find('"')?;
    Some(rest[..end].trim().to_string())
}

/// Parses an MSIX `AppxManifest.xml` directly (zero PowerShell!) to obtain verified
/// `(display_name, "<PackageFamilyName>!<AppId>")` entries, skipping runtime/helper apps.
pub(crate) fn parse_appx_manifest_apps(
    pkg_full_name: &str,
    manifest_xml: &str,
) -> Vec<(String, String)> {
    let full_lower = pkg_full_name.to_ascii_lowercase();
    if is_runtime_or_aux_package(&full_lower) || full_lower.contains("sharetarget") {
        return Vec::new();
    }
    let parts: Vec<&str> = pkg_full_name.split('_').collect();
    if parts.len() < 2 {
        return Vec::new();
    }
    let fallback_pkg_name = parts[0];
    let publisher_id = parts.last().copied().unwrap_or("");
    if publisher_id.is_empty() {
        return Vec::new();
    }
    let pkg_name = manifest_xml
        .find("<Identity")
        .and_then(|i| {
            let end = manifest_xml[i..].find('>')?;
            extract_xml_attr(&manifest_xml[i..i + end], "Name")
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback_pkg_name.to_string());
    let pfm = format!("{pkg_name}_{publisher_id}");

    let mut out = Vec::new();
    let mut cursor = 0usize;
    while let Some(rel_start) = manifest_xml[cursor..].find("<Application ") {
        let abs_start = cursor + rel_start;
        let rest = &manifest_xml[abs_start..];
        let tag_end = match rest.find('>') {
            Some(e) => e,
            None => break,
        };
        let open_tag = &rest[..tag_end];
        let block_end = rest
            .find("</Application>")
            .map(|e| e + "</Application>".len())
            .unwrap_or(tag_end + 1);
        let block = &rest[..block_end];
        cursor = abs_start + block_end;

        let Some(app_id) = extract_xml_attr(open_tag, "Id") else {
            continue;
        };
        if app_id.is_empty() || is_aux_appx_app_id(&app_id.to_ascii_lowercase()) {
            continue;
        }
        let display_name = block
            .find("DisplayName=\"")
            .and_then(|i| {
                let s = &block[i + "DisplayName=\"".len()..];
                let e = s.find('"')?;
                Some(s[..e].trim().to_string())
            })
            .filter(|dn| !dn.is_empty() && !dn.starts_with("ms-resource:"))
            .unwrap_or_else(|| pkg_name.clone());

        out.push((display_name, format!("{pfm}!{app_id}")));
    }
    out
}

#[cfg(target_os = "windows")]
fn scan_windows_appx_apps() -> Vec<(String, String)> {
    let mut cmd = Command::new("reg.exe");
    cmd.args([
        "query",
        r"HKCU\Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages",
        "/s",
        "/v",
        "PackageRootFolder",
    ]);
    cmd.creation_flags(CREATE_NO_WINDOW);
    let Ok(out) = cmd.output() else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut current_pkg: Option<String> = None;
    let mut results = Vec::new();
    let mut seen_ids = std::collections::HashSet::new();

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with("HKEY_") {
            current_pkg = line.rsplit('\\').next().map(str::to_string);
            continue;
        }
        if let (Some(ref pkg_full_name), true) = (&current_pkg, line.starts_with("PackageRootFolder")) {
            let full_lower = pkg_full_name.to_ascii_lowercase();
            if is_runtime_or_aux_package(&full_lower) || full_lower.contains("sharetarget") {
                continue;
            }
            // Extract path after REG_SZ / REG_EXPAND_SZ
            if let Some(pos) = line.find("REG_SZ") {
                let root = line[pos + "REG_SZ".len()..].trim();
                let manifest_path = Path::new(root).join("AppxManifest.xml");
                if let Ok(xml) = std::fs::read_to_string(&manifest_path) {
                    for (dn, full_id) in parse_appx_manifest_apps(pkg_full_name, &xml) {
                        if seen_ids.insert(full_id.to_ascii_lowercase()) {
                            results.push((dn, full_id));
                        }
                    }
                }
            }
        }
    }
    results
}

#[cfg(target_os = "windows")]
fn scan_start_menu_lnks() -> Vec<(String, String)> {
    let mut results = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut roots = Vec::new();
    if let Ok(appdata) = std::env::var("APPDATA") {
        roots.push(PathBuf::from(appdata).join(r"Microsoft\Windows\Start Menu\Programs"));
    }
    if let Ok(progdata) = std::env::var("PROGRAMDATA") {
        roots.push(PathBuf::from(progdata).join(r"Microsoft\Windows\Start Menu\Programs"));
    }
    for root in roots {
        if !root.exists() {
            continue;
        }
        for entry in walkdir::WalkDir::new(&root).max_depth(4).into_iter().flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()).map(|s| s.eq_ignore_ascii_case("lnk")) != Some(true) {
                continue;
            }
            let Some(stem) = p.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let stem_lower = stem.to_ascii_lowercase();
            if is_auxiliary_app_name(&stem_lower, &stem_lower, "") {
                continue;
            }
            if let Some(target_exe) = parse_lnk_target_exe(p) {
                let exe_str = target_exe.to_string_lossy().to_string();
                let key = format!("{}|{}", stem_lower, exe_str.to_ascii_lowercase());
                if seen.insert(key) {
                    results.push((stem.to_string(), exe_str));
                }
            }
        }
    }
    results
}

fn detect_start_apps_cached(force_refresh: bool) -> Vec<(String, String)> {
    #[cfg(target_os = "windows")]
    {
        let cache = START_APPS_CACHE.get_or_init(|| std::sync::Mutex::new(None));
        if !force_refresh {
            if let Ok(g) = cache.lock() {
                if let Some((ts, ref list)) = *g {
                    if ts.elapsed() < std::time::Duration::from_secs(90) {
                        return list.clone();
                    }
                }
            }
        }
        // ZERO-PowerShell fast Windows catalog:
        // 1) Desktop Start Menu `.lnk` shortcuts -> real `.exe` paths (pure-Rust MS-SHLLINK parser)
        // 2) MSIX / Store apps -> verified `<PackageFamilyName>!<AppId>` from `AppxManifest.xml`
        let (lnks, appx) = std::thread::scope(|s| {
            let h1 = s.spawn(scan_start_menu_lnks);
            let h2 = s.spawn(scan_windows_appx_apps);
            (h1.join().unwrap_or_default(), h2.join().unwrap_or_default())
        });
        let mut parsed = lnks;
        parsed.extend(appx);
        if let Ok(mut g) = cache.lock() {
            *g = Some((std::time::Instant::now(), parsed.clone()));
        }
        parsed
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = force_refresh;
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

    let matched = candidates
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
        })?;

    // If the catalog entry resolved directly to a verified local `.exe` (from `.lnk` parsing),
    // return the real executable path directly (zero Explorer fallback, instant focus!).
    let target = &matched.1;
    if target.to_ascii_lowercase().ends_with(".exe") {
        Some(target.clone())
    } else {
        Some(format!("startapp:{target}"))
    }
}

pub fn detect_all_agents(db: &Database) -> Vec<DetectedAgentStatus> {
    detect_all_agents_cached(db, false)
}

pub fn detect_all_agents_cached(db: &Database, force_refresh: bool) -> Vec<DetectedAgentStatus> {
    let cache = DETECT_AGENTS_CACHE.get_or_init(|| std::sync::Mutex::new(None));
    if !force_refresh {
        if let Ok(g) = cache.lock() {
            if let Some((ts, ref list)) = *g {
                if ts.elapsed() < std::time::Duration::from_secs(60) {
                    return list.clone();
                }
            }
        }
    }

    let adapters = load_all_adapters();
    let snapshot_agent_ids = db.list_snapshot_agent_ids().unwrap_or_default();
    let profiles = db.list_agent_profiles(None).unwrap_or_default();
    let start_apps = detect_start_apps_cached(force_refresh);

    // Probe all adapters in parallel so cold scans finish in a fraction of serial time
    let detected_tuple: Vec<(bool, Option<String>, Option<String>)> = std::thread::scope(|s| {
        let handles: Vec<_> = adapters
            .iter()
            .map(|adapter| {
                let sa_ref = &start_apps;
                s.spawn(move || detect_single_agent(adapter, sa_ref))
            })
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().unwrap_or((false, None, None)))
            .collect()
    });

    let results: Vec<DetectedAgentStatus> = adapters
        .into_iter()
        .zip(detected_tuple)
        .map(|(adapter, (installed, executable_path, version))| {
            let cfg_path = if adapter.config.path_template.is_empty() {
                None
            } else {
                Some(expand_path(&adapter.config.path_template))
            };
            let config_exists = cfg_path.as_ref().map(|p| p.exists()).unwrap_or(false);
            let mut doctor_issues = Vec::new();
            let mut configured_provider = None;

            if let Some(ref p) = cfg_path {
                // NEVER read binary SQLite databases (`cursor-vscdb`) or >512KB files as UTF-8 text!
                let is_small_text = adapter.config.format != "cursor-vscdb"
                    && config_exists
                    && std::fs::metadata(p).map(|m| m.len() <= 512 * 1024).unwrap_or(false);
                if is_small_text {
                    if let Ok(content) = std::fs::read_to_string(p) {
                        if content.contains("127.0.0.1") {
                            configured_provider = Some("CodeDeck 本地代理 (127.0.0.1)".into());
                        } else if content.contains("66code.cc") {
                            configured_provider = Some("66code (Direct)".into());
                        } else if content.contains("base_url") || content.contains("BASE_URL") || content.contains("baseURL") {
                            configured_provider = Some("自定义供应商".into());
                        }

                        // Real pitfall detectors from 66code field testing!
                        if adapter.id == "claude-code" && content.contains("api.66code.cc/v1") {
                            doctor_issues.push(
                                "检测到 ANTHROPIC_BASE_URL 误带了 /v1（会导致 404），请点击一键配置自动修复"
                                    .into(),
                            );
                        }
                        if (adapter.id == "codex" || adapter.id == "chatgpt-app")
                            && content.contains("\"gpt-5.5\"")
                        {
                            doctor_issues.push(
                                "检测到旧模型名 gpt-5.5（66code 会返回 503），建议切为 gpt-6.1-sol"
                                    .into(),
                            );
                        }
                        if (adapter.id == "codex" || adapter.id == "chatgpt-app")
                            && content.contains("env_key = \"OPENAI_API_KEY\"")
                        {
                            doctor_issues.push(
                                "检测到旧版 env_key = \"OPENAI_API_KEY\"（会导致 Codex 桌面端报 Missing environment variable），请点击一键配置自动按 CC Switch v4 规范修复"
                                    .into(),
                            );
                        }
                    }
                }
            }

            if !installed {
                doctor_issues.push("本机尚未安装官方客户端，可点击一键下载安装".into());
            }

            let has_snapshot = snapshot_agent_ids.contains(&adapter.id);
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
        .collect();

    if let Ok(mut g) = cache.lock() {
        *g = Some((std::time::Instant::now(), results.clone()));
    }
    results
}

fn is_runtime_or_aux_package(name_lower: &str) -> bool {
    const BAD_PKG_WORDS: &[&str] = &[
        "primaryruntime",
        "runtime",
        "framework",
        "vclibs",
        "dotnet",
        "webview",
        "helper",
        "updater",
        "installer",
        "uninstall",
        "setup",
        "redistributable",
    ];
    BAD_PKG_WORDS.iter().any(|w| name_lower.contains(w))
}

/// Strictly matches an MSIX package family name prefix and cross-verifies against `start_apps`
/// so we NEVER return a runtime dependency package or an unlaunchable synthetic AppID!
pub(crate) fn match_launchable_msix_start_app(
    start_apps: &[(String, String)],
    prefix: &str,
) -> Option<String> {
    let lower_prefix = prefix.trim().to_ascii_lowercase();
    if lower_prefix.is_empty() {
        return None;
    }
    start_apps
        .iter()
        .find(|(name, app_id)| {
            let nl = name.to_ascii_lowercase();
            let al = app_id.to_ascii_lowercase();
            if is_runtime_or_aux_package(&al) || is_auxiliary_app_name(&nl, &al, &lower_prefix) {
                return false;
            }
            // Match exact package prefix (e.g. `OpenAI.Codex_` matches `OpenAI.Codex_2p2nqsd0c76g0!App`,
            // NEVER `OpenAI.CodexPrimaryRuntime...`)
            if lower_prefix.ends_with('_') {
                al.starts_with(&lower_prefix)
            } else {
                al.starts_with(&format!("{lower_prefix}_")) || al.starts_with(&format!("{lower_prefix}!"))
            }
        })
        .map(|(_, app_id)| format!("startapp:{app_id}"))
}

fn detect_msix_package(prefix: &str, start_apps: &[(String, String)]) -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        match_launchable_msix_start_app(start_apps, prefix)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (prefix, start_apps);
        None
    }
}

/// Detects broken npm/OpenDesign `.cmd` wrapper shims that forward to a deleted executable path
/// (e.g. `call "D:\Program files\dsh\resources\runtime\cli\bin\dsh.cmd" %*`).
pub(crate) fn is_broken_cmd_shim(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext != "cmd" && ext != "bat" {
        return false;
    }
    let Ok(content) = std::fs::read_to_string(path) else {
        return false;
    };
    for line in content.lines() {
        let trimmed = line.trim();
        let lower = trimmed.to_ascii_lowercase();
        if let Some(rest) = lower.strip_prefix("call ") {
            if let Some(start_q) = trimmed.find('"') {
                if let Some(end_q) = trimmed[start_q + 1..].find('"') {
                    let target = &trimmed[start_q + 1..start_q + 1 + end_q];
                    if target.len() > 3
                        && target.as_bytes().get(1) == Some(&b':')
                        && !target.contains('%')
                        && !Path::new(target).exists()
                    {
                        return true;
                    }
                }
            }
            let _ = rest;
        }
    }
    false
}

/// Resolves a desktop app shortcut (`.lnk`) in Windows Start Menu Programs so we can launch
/// the REAL `.exe` directly (preserving focus and bypassing Explorer fallback completely!).
fn resolve_start_menu_exe(app_name: &str) -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let escaped_name = app_name.replace('\'', "''");
        let ps = format!(
            "$sh = New-Object -ComObject WScript.Shell; \
             $dirs = @(\"$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs\", \"$env:PROGRAMDATA\\Microsoft\\Windows\\Start Menu\\Programs\"); \
             foreach ($d in $dirs) {{ \
               if (Test-Path $d) {{ \
                 $hit = Get-ChildItem -Path $d -Recurse -Filter '*.lnk' -ErrorAction SilentlyContinue | Where-Object {{ $_.BaseName -ieq '{escaped_name}' }} | Select-Object -First 1; \
                 if ($hit) {{ \
                   $tp = $sh.CreateShortcut($hit.FullName).TargetPath; \
                   if ($tp -and (Test-Path $tp)) {{ Write-Output $tp; break }} \
                 }} \
               }} \
             }}"
        );
        let mut c = Command::new("powershell.exe");
        c.args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &ps]);
        c.creation_flags(CREATE_NO_WINDOW);
        let out = c.output().ok()?;
        if !out.status.success() {
            return None;
        }
        let line = String::from_utf8_lossy(&out.stdout)
            .lines()
            .next()
            .unwrap_or("")
            .trim()
            .to_string();
        if line.is_empty() {
            return None;
        }
        let p = PathBuf::from(&line);
        if is_safe_windows_exe(&p) {
            Some(p)
        } else {
            None
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app_name;
        None
    }
}

fn check_detect_paths(
    adapter: &AgentAdapterManifest,
    start_apps: &[(String, String)],
) -> Option<(String, Option<String>)> {
    let paths = adapter.detect_paths.as_ref()?;
    let candidates = if cfg!(target_os = "windows") {
        paths.windows.as_ref()
    } else if cfg!(target_os = "macos") {
        paths.macos.as_ref()
    } else {
        paths.linux.as_ref()
    }?;
    for raw in candidates {
        if let Some(msix_prefix) = raw.strip_prefix("msix:") {
            if let Some(found) = detect_msix_package(msix_prefix, start_apps) {
                return Some((found, None));
            }
            continue;
        }
        if let Some(app_name) = raw.strip_prefix("startapp:") {
            if let Some(found) = find_start_app_id(start_apps, app_name) {
                return Some((found, None));
            }
            continue;
        }
        let p = expand_path(raw);
        if p.exists() {
            // Skip synchronous `--version` child spawns here so cold detection finishes in <200ms!
            return Some((p.to_string_lossy().to_string(), None));
        }
    }
    None
}

fn detect_single_agent(
    adapter: &AgentAdapterManifest,
    start_apps: &[(String, String)],
) -> (bool, Option<String>, Option<String>) {
    // For GUI desktop apps (tier2-gui), ALWAYS prefer explicit detectPaths (startapp: / real .exe)
    // BEFORE PATH binary lookup so e.g. Cursor launches `Cursor.exe` instead of `cursor.cmd`!
    if adapter.tier == "tier2-gui" {
        if let Some((exec_path, ver)) = check_detect_paths(adapter, start_apps) {
            return (true, Some(exec_path), ver);
        }
    }

    if let Some(ref bin) = adapter.binary {
        if let Some(exe) = find_in_path(bin) {
            let exe_path = Path::new(&exe);
            let is_broken = cfg!(target_os = "windows") && is_broken_cmd_shim(exe_path);
            let is_gui_cmd_shim = adapter.tier == "tier2-gui"
                && cfg!(target_os = "windows")
                && matches!(
                    exe_path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str(),
                    "cmd" | "bat"
                );
            if !is_broken && !is_gui_cmd_shim {
                // Skip synchronous `--version` child process spawns (e.g. opencode/node cold starts
                // or Windows Defender scans can stall 5-30s and block QuickStart card rendering!)
                return (true, Some(exe), None);
            }
        }
    }

    if adapter.tier != "tier2-gui" {
        if let Some((exec_path, ver)) = check_detect_paths(adapter, start_apps) {
            return (true, Some(exec_path), ver);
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
    // Fast path: scan PATH entries & well-known user CLI directories directly in-process
    // via filesystem metadata (zero child process spawns -> ~0.1ms instead of ~80ms per binary!).
    #[cfg(target_os = "windows")]
    {
        let mut search_dirs: Vec<PathBuf> = Vec::new();
        if let Some(path_os) = std::env::var_os("PATH") {
            for p in std::env::split_paths(&path_os) {
                if !p.as_os_str().is_empty() {
                    search_dirs.push(p);
                }
            }
        }
        if let Ok(appdata) = std::env::var("APPDATA") {
            search_dirs.push(PathBuf::from(&appdata).join("npm"));
        }
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            search_dirs.push(PathBuf::from(&local).join("OpenAI").join("Codex").join("bin").join("codex-current"));
            search_dirs.push(PathBuf::from(&local).join("Microsoft").join("WinGet").join("Links"));
            search_dirs.push(PathBuf::from(&local).join("Programs"));
        }
        if let Some(home) = dirs::home_dir() {
            search_dirs.push(home.join(".local").join("bin"));
            search_dirs.push(home.join(".cargo").join("bin"));
            search_dirs.push(home.join(".bun").join("bin"));
        }

        let mut candidates = Vec::new();
        for dir in search_dirs {
            for ext in ["exe", "com", "cmd", "bat"] {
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
        return None;
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Some(path_os) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&path_os) {
                let cand = dir.join(binary);
                if cand.is_file() {
                    return Some(cand.to_string_lossy().to_string());
                }
            }
        }
        let mut cmd = Command::new("which");
        cmd.arg(binary);
        if let Ok(out) = cmd.output() {
            if out.status.success() {
                let stdout = String::from_utf8_lossy(&out.stdout);
                let line = stdout.lines().next().unwrap_or("").trim();
                if !line.is_empty() {
                    return Some(line.to_string());
                }
            }
        }
        None
    }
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

#[derive(Debug, Clone)]
pub struct LaunchEnvContext {
    pub base_url: String,
    pub api_key: String,
    pub model: Option<String>,
}

fn apply_launch_env(cmd: &mut Command, ctx: Option<&LaunchEnvContext>) {
    let Some(c) = ctx else {
        return;
    };
    if c.api_key.trim().is_empty() || c.base_url.trim().is_empty() {
        return;
    }
    let bare = c.base_url.trim().trim_end_matches('/').trim_end_matches("/v1");
    let with_v1 = format!("{bare}/v1");
    cmd.env("ANTHROPIC_BASE_URL", bare);
    cmd.env("ANTHROPIC_AUTH_TOKEN", &c.api_key);
    cmd.env("ANTHROPIC_API_KEY", &c.api_key);
    cmd.env("OPENAI_BASE_URL", &with_v1);
    cmd.env("OPENAI_API_BASE", &with_v1);
    cmd.env("OPENAI_API_KEY", &c.api_key);
    cmd.env("DEEPSEEK_BASE_URL", &with_v1);
    cmd.env("DEEPSEEK_API_KEY", &c.api_key);
    cmd.env("CODE66_API_KEY", &c.api_key);
    cmd.env("CODEDECK_DSH_API_KEY", &c.api_key);
    cmd.env("GEMINI_API_KEY", &c.api_key);
    cmd.env("GOOGLE_GEMINI_BASE_URL", bare);
    cmd.env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
    cmd.env("DISABLE_TELEMETRY", "1");
    if let Some(ref m) = c.model {
        if !m.trim().is_empty() {
            cmd.env("ANTHROPIC_MODEL", m);
            cmd.env("CODEX_MODEL", m);
            cmd.env("DEEPSEEK_MODEL", m);
        }
    }
}

/// Safe denylist: NEVER terminate CodeDeck itself, Windows shell, terminals, or generic runtimes.
const PROCESS_KILL_DENYLIST: &[&str] = &[
    "codedeck.exe",
    "explorer.exe",
    "cmd.exe",
    "powershell.exe",
    "pwsh.exe",
    "wt.exe",
    "conhost.exe",
    "node.exe",
    "python.exe",
    "pythonw.exe",
    "svchost.exe",
    "system",
    "csrss.exe",
    "wininit.exe",
];

/// Resolve safe target process image names for an agent when restarting an already-running tool.
pub(crate) fn resolve_agent_process_names(
    adapter_id: &str,
    exe_hint: Option<&str>,
) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    let mut push_safe = |raw: &str| {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return;
        }
        let lower = trimmed.to_ascii_lowercase();
        if PROCESS_KILL_DENYLIST.contains(&lower.as_str()) {
            return;
        }
        if !names.iter().any(|n| n.eq_ignore_ascii_case(trimmed)) {
            names.push(trimmed.to_string());
        }
    };

    // 1. Explicit exact process image names for known GUI desktop apps & dedicated CLIs
    match adapter_id {
        "chatgpt-app" => {
            // On Windows, OpenAI's official Codex Desktop App (`OpenAI.Codex_*`) runs
            // `app\ChatGPT.exe` as its main Electron process and `app\resources\codex.exe` as
            // its app-server child! Always stop BOTH so restarting reloads `config.toml` and
            // `.codex-global-state.sqlite` cleanly instead of leaving the Electron host alive.
            push_safe("ChatGPT.exe");
            push_safe("Codex.exe");
        }
        "claude-app" => push_safe("Claude.exe"),
        "antigravity" => push_safe("Antigravity.exe"),
        "cursor-ide" => push_safe("Cursor.exe"),
        "windsurf" => push_safe("Windsurf.exe"),
        "gemini-app" => push_safe("Gemini.exe"),
        "zcode-desktop" => push_safe("ZCode.exe"),
        "workbuddy" => push_safe("WorkBuddy.exe"),
        "dsh" => push_safe("DeepSeek Harness.exe"),
        "kiro" => push_safe("Kiro.exe"),
        "trae" => push_safe("Trae.exe"),
        "cherry-studio" => push_safe("Cherry Studio.exe"),
        "codex" => push_safe("codex.exe"),
        "claude-code" => push_safe("claude.exe"),
        _ => {}
    }

    // 2. Also derive exact `.exe` filename from detected path (if safe and not a script)
    if let Some(hint) = exe_hint {
        if !hint.starts_with("startapp:") && !hint.starts_with("msix:") {
            let p = Path::new(hint);
            if let Some(fname) = p.file_name().and_then(|s| s.to_str()) {
                if fname.to_ascii_lowercase().ends_with(".exe") {
                    push_safe(fname);
                }
            }
        }
    }

    names
}

#[cfg(target_os = "windows")]
fn is_windows_process_running(image_name: &str) -> bool {
    let mut c = Command::new("tasklist.exe");
    c.args(["/FI", &format!("IMAGENAME eq {image_name}"), "/NH", "/FO", "CSV"]);
    c.creation_flags(CREATE_NO_WINDOW);
    let Ok(out) = c.output() else {
        return false;
    };
    let text = String::from_utf8_lossy(&out.stdout).to_ascii_lowercase();
    let needle = format!("\"{}\"", image_name.to_ascii_lowercase());
    text.contains(&needle)
}

/// Detect if the target AI tool is already running and cleanly close/terminate it so
/// a subsequent config write + launch reloads the brand-new API key, models, and routing cleanly!
/// Returns `Ok(true)` if an existing running process was stopped, `Ok(false)` if not running.
pub fn stop_running_agent_process(agent_id: &str) -> Result<bool, String> {
    let adapters = load_all_adapters();
    let Some(adapter) = adapters.into_iter().find(|a| a.id == agent_id) else {
        return Ok(false);
    };
    let start_apps = detect_start_apps_cached(false);
    let (_installed, exec_path, _) = detect_single_agent(&adapter, &start_apps);
    let candidates = resolve_agent_process_names(agent_id, exec_path.as_deref());
    if candidates.is_empty() {
        return Ok(false);
    }

    #[cfg(target_os = "windows")]
    {
        let running: Vec<String> = candidates
            .into_iter()
            .filter(|img| is_windows_process_running(img))
            .collect();
        if running.is_empty() {
            return Ok(false);
        }

        // Phase 1: Graceful WM_CLOSE so Electron / desktop apps flush state cleanly
        for img in &running {
            let mut c = Command::new("taskkill.exe");
            c.args(["/IM", img, "/T"]);
            c.creation_flags(CREATE_NO_WINDOW);
            let _ = c.output();
        }
        let deadline = std::time::Instant::now() + std::time::Duration::from_millis(1200);
        while std::time::Instant::now() < deadline {
            if running.iter().all(|img| !is_windows_process_running(img)) {
                std::thread::sleep(std::time::Duration::from_millis(250));
                return Ok(true);
            }
            std::thread::sleep(std::time::Duration::from_millis(150));
        }

        // Phase 2: Force terminate tray-resident apps (e.g., Claude / ChatGPT / Cursor / Harness) that ignore WM_CLOSE
        for img in &running {
            if is_windows_process_running(img) {
                let mut c = Command::new("taskkill.exe");
                c.args(["/F", "/IM", img, "/T"]);
                c.creation_flags(CREATE_NO_WINDOW);
                let _ = c.output();
            }
        }
        let force_deadline = std::time::Instant::now() + std::time::Duration::from_millis(1800);
        while std::time::Instant::now() < force_deadline {
            if running.iter().all(|img| !is_windows_process_running(img)) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(150));
        }
        // Brief settle window for file handles & single-instance mutexes to release
        std::thread::sleep(std::time::Duration::from_millis(350));
        return Ok(true);
    }

    #[cfg(not(target_os = "windows"))]
    {
        let mut stopped = false;
        for img in &candidates {
            let base = img.trim_end_matches(".exe");
            if base.is_empty() {
                continue;
            }
            if Command::new("pkill")
                .args(["-x", base])
                .status()
                .map(|s| s.success())
                .unwrap_or(false)
            {
                stopped = true;
            }
        }
        if stopped {
            std::thread::sleep(std::time::Duration::from_millis(450));
        }
        Ok(stopped)
    }
}

pub fn launch_agent_app(
    agent_id: &str,
    project_path: Option<&str>,
    env_ctx: Option<&LaunchEnvContext>,
) -> Result<String, String> {
    launch_agent_app_with_options(agent_id, project_path, env_ctx, true)
}

pub fn launch_agent_app_with_options(
    agent_id: &str,
    project_path: Option<&str>,
    env_ctx: Option<&LaunchEnvContext>,
    restart_if_running: bool,
) -> Result<String, String> {
    let restarted = if restart_if_running {
        stop_running_agent_process(agent_id).unwrap_or(false)
    } else {
        false
    };
    let ok_msg = |name: &str| {
        if restarted {
            format!("RESTARTED:已自动重启 {name} 并加载最新配置")
        } else {
            format!("已启动 {name}")
        }
    };

    let adapters = load_all_adapters();
    let adapter = adapters
        .into_iter()
        .find(|a| a.id == agent_id)
        .ok_or_else(|| format!("未找到工具适配器: {agent_id}"))?;

    // Try cached StartApps first; if not found, force one fresh scan in case user just installed the app
    let mut start_apps = detect_start_apps_cached(false);
    let (mut installed, mut exec_path, _) = detect_single_agent(&adapter, &start_apps);
    if !installed {
        start_apps = detect_start_apps_cached(true);
        let retry = detect_single_agent(&adapter, &start_apps);
        installed = retry.0;
        exec_path = retry.1;
    }
    if !installed {
        return Err(format!("本机尚未检测到 {}，请先点击官方下载安装", adapter.name));
    }
    let exe = exec_path.unwrap_or_default();

    #[cfg(target_os = "windows")]
    {
        let cwd_opt = project_path
            .filter(|s| !s.trim().is_empty() && Path::new(s).exists())
            .map(PathBuf::from)
            .or_else(dirs::home_dir);

        // 1. Verified StartApps entry (`startapp:<AppID>`)
        if let Some(app_id) = exe.strip_prefix("startapp:") {
            // Re-verify AppID verbatim against Get-StartApps so Explorer can NEVER fall back to Documents!
            let matched_entry = start_apps
                .iter()
                .find(|(_, aid)| aid.eq_ignore_ascii_case(app_id))
                .cloned();
            let Some((display_name, verified_id)) = matched_entry else {
                return Err(format!(
                    "未能在系统应用列表中核验 {} 的启动入口，请刷新状态或重新安装官方版",
                    adapter.name
                ));
            };

            // Prefer launching the real .exe from Start Menu .lnk for Win32/Electron apps (zero Explorer fallback, instant focus!)
            if !verified_id.contains('!') {
                if let Some(real_exe) = resolve_start_menu_exe(&display_name) {
                    let mut c = Command::new(&real_exe);
                    if adapter.supports_worktree {
                        if let Some(dir) = project_path.filter(|s| !s.trim().is_empty() && Path::new(s).exists()) {
                            c.arg(dir);
                        }
                    }
                    if let Some(parent) = real_exe.parent() {
                        c.current_dir(parent);
                    }
                    apply_launch_env(&mut c, env_ctx);
                    c.spawn()
                        .map_err(|e| format!("启动 {} 失败 ({}): {e}", adapter.name, real_exe.display()))?;
                    return Ok(ok_msg(&adapter.name));
                }
            }

            // Verified Store / MSIX AppUserModelId (e.g. OpenAI.Codex_2p2nqsd0c76g0!App, Claude_pzs8sxrjxfjjc!Claude)
            Command::new("explorer.exe")
                .arg(format!("shell:AppsFolder\\{verified_id}"))
                .spawn()
                .map_err(|e| format!("启动 {} 失败: {e}", adapter.name))?;
            return Ok(ok_msg(&adapter.name));
        }

        // Legacy defensive branch: NEVER fabricate `{pfm}!App` blindly!
        if let Some(pfm) = exe.strip_prefix("msix:") {
            let Some(verified_id) = start_apps
                .iter()
                .find(|(_, aid)| {
                    let al = aid.to_ascii_lowercase();
                    !is_runtime_or_aux_package(&al) && al.starts_with(&pfm.to_ascii_lowercase())
                })
                .map(|(_, aid)| aid.clone())
            else {
                return Err(format!(
                    "未找到 {} 的有效商店启动入口（跳过非应用运行时包），请刷新状态或从微软商店重新安装",
                    adapter.name
                ));
            };
            Command::new("explorer.exe")
                .arg(format!("shell:AppsFolder\\{verified_id}"))
                .spawn()
                .map_err(|e| format!("启动 {} 失败: {e}", adapter.name))?;
            return Ok(ok_msg(&adapter.name));
        }

        let exe_path = Path::new(&exe);
        let lower = exe.to_ascii_lowercase();

        // 2. CLI scripts (.cmd / .bat / .ps1): always allocate a brand-new visible console window!
        if lower.ends_with(".cmd") || lower.ends_with(".bat") || lower.ends_with(".ps1") {
            if is_broken_cmd_shim(exe_path) {
                return Err(format!(
                    "检测到本机 {} 的命令行启动脚本已失效（指向不存在的路径），请点击「刷新状态」或重装官方版",
                    adapter.name
                ));
            }
            let escaped = exe.replace('\'', "''");
            let ps_cmd = format!("& '{escaped}'");
            let mut c = Command::new("powershell.exe");
            c.args(["-NoExit", "-ExecutionPolicy", "Bypass", "-Command", &ps_cmd]);
            c.creation_flags(CREATE_NEW_CONSOLE);
            apply_launch_env(&mut c, env_ctx);
            if let Some(ref dir) = cwd_opt {
                c.current_dir(dir);
            }
            c.spawn().map_err(|e| format!("启动 {} 失败: {e}", adapter.name))?;
            return Ok(ok_msg(&adapter.name));
        }

        if !exe_path.is_file() || !is_safe_windows_exe(exe_path) {
            return Err(format!(
                "找到的 {} 启动文件无效或已移动（{}），请刷新状态或重新安装",
                adapter.name, exe
            ));
        }

        // 3. Native CLI .exe tools (e.g. codex.exe): MUST use CREATE_NEW_CONSOLE so a visible terminal opens!
        let lower_exe = exe.to_ascii_lowercase();
        let is_gui_fallback_exe = lower_exe.contains("\\program files")
            || lower_exe.contains("\\programs\\")
            || exe_path
                .file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.contains(' '))
                .unwrap_or(false);
        let escaped_exe = exe.replace('\'', "''");
        if adapter.tier == "tier1-cli" && !is_gui_fallback_exe {
            let mut c = Command::new("powershell.exe");
            c.args([
                "-NoExit",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                &format!("& '{escaped_exe}'"),
            ]);
            c.creation_flags(CREATE_NEW_CONSOLE);
            apply_launch_env(&mut c, env_ctx);
            if let Some(ref dir) = cwd_opt {
                c.current_dir(dir);
            }
            c.spawn().map_err(|e| format!("启动 {} 失败: {e}", adapter.name))?;
            return Ok(ok_msg(&adapter.name));
        }

        // 4. Desktop GUI .exe (Antigravity.exe, Cursor.exe, WorkBuddy.exe, ZCode.exe, Gemini.exe, DeepSeek Harness.exe):
        let mut c = Command::new(exe_path);
        if adapter.supports_worktree {
            if let Some(dir) = project_path.filter(|s| !s.trim().is_empty() && Path::new(s).exists()) {
                c.arg(dir);
            }
        }
        if let Some(parent) = exe_path.parent() {
            c.current_dir(parent);
        }
        apply_launch_env(&mut c, env_ctx);
        c.spawn()
            .map_err(|e| format!("启动 {} 失败 ({}): {e}", adapter.name, exe))?;
        return Ok(ok_msg(&adapter.name));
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
        apply_launch_env(&mut c, env_ctx);
        c.spawn().map_err(|e| format!("启动 {} 失败: {e}", adapter.name))?;
        return Ok(ok_msg(&adapter.name));
    }

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        let mut c = Command::new(&exe);
        if adapter.supports_worktree {
            if let Some(dir) = project_path.filter(|s| !s.trim().is_empty()) {
                c.arg(dir);
            }
        }
        apply_launch_env(&mut c, env_ctx);
        c.spawn().map_err(|e| format!("启动 {} 失败: {e}", adapter.name))?;
        Ok(ok_msg(&adapter.name))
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
const VSCDB_SNAPSHOT_HEADER: &str = "CODEDECK_VSCDB_SNAPSHOT_V1\n";
const CURSOR_APP_USER_KEY: &str =
    "src.vs.platform.reactivestorage.browser.reactiveStorageServiceImpl.persistentStorage.applicationUser";
const CURSOR_OPENAI_KEY_ROW: &str = "cursorAuth/openAIKey";

#[derive(Debug, Clone, Serialize, Deserialize)]
struct VscdbSnapshotPayload {
    db_path: String,
    app_user_existed: bool,
    app_user_value: Option<String>,
    openai_key_existed: bool,
    openai_key_value: Option<String>,
}

/// Cockpit-Tools / VS Code SQLite stack: safely patch Cursor `state.vscdb` (`openAIBaseUrl` + `useOpenAIKey`)
/// with a dedicated row-level rollback snapshot so we never touch unrelated IDE state!
pub(crate) fn apply_cursor_vscdb_config_at(
    db: &Database,
    agent_id: &str,
    vscdb_path: &Path,
    effective_base: &str,
    api_key: &str,
    effective_model: Option<String>,
    reason: &str,
) -> Result<ApplyConfigResult, String> {
    if !vscdb_path.exists() {
        return Err(format!(
            "尚未检测到 Cursor 状态库（{}），请先打开一次 Cursor 完成初始化，或通过环境变量直启",
            vscdb_path.display()
        ));
    }
    let conn = rusqlite::Connection::open(vscdb_path)
        .map_err(|e| format!("打开 Cursor state.vscdb 失败（若 Cursor 正在运行请先关闭再试）: {e}"))?;
    let _ = conn.busy_timeout(std::time::Duration::from_millis(800));

    let read_row = |key: &str| -> Result<Option<String>, String> {
        let mut stmt = conn
            .prepare("SELECT value FROM ItemTable WHERE key = ?1")
            .map_err(|e| format!("读取 Cursor ItemTable 失败: {e}"))?;
        let mut rows = stmt.query([key]).map_err(|e| e.to_string())?;
        if let Some(r) = rows.next().map_err(|e| e.to_string())? {
            let val: String = r.get(0).map_err(|e| e.to_string())?;
            Ok(Some(val))
        } else {
            Ok(None)
        }
    };

    let orig_app_user = read_row(CURSOR_APP_USER_KEY)?;
    let orig_openai_key = read_row(CURSOR_OPENAI_KEY_ROW)?;

    let mut app_user_json: Value = match orig_app_user.as_deref() {
        Some(raw) if !raw.trim().is_empty() => serde_json::from_str(raw)
            .map_err(|e| format!("Cursor applicationUser JSON 异常，已中止修改: {e}"))?,
        _ => json!({}),
    };
    if !app_user_json.is_object() {
        return Err("Cursor applicationUser 不是 JSON 对象，已中止修改".into());
    }
    let obj = app_user_json.as_object_mut().unwrap();
    obj.insert("openAIBaseUrl".into(), Value::String(effective_base.to_string()));
    obj.insert("useOpenAIKey".into(), Value::Bool(true));

    let next_app_user = serde_json::to_string(&app_user_json).map_err(|e| e.to_string())?;

    let snap_payload = VscdbSnapshotPayload {
        db_path: vscdb_path.to_string_lossy().to_string(),
        app_user_existed: orig_app_user.is_some(),
        app_user_value: orig_app_user,
        openai_key_existed: orig_openai_key.is_some(),
        openai_key_value: orig_openai_key,
    };
    let snap_str = format!(
        "{VSCDB_SNAPSHOT_HEADER}{}",
        serde_json::to_string(&snap_payload).map_err(|e| e.to_string())?
    );
    let snapshot = db.save_config_snapshot(
        agent_id,
        &vscdb_path.to_string_lossy(),
        &snap_str,
        reason,
    )?;

    conn.execute(
        "INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?1, ?2)",
        rusqlite::params![CURSOR_APP_USER_KEY, next_app_user],
    )
    .map_err(|e| format!("写入 Cursor openAIBaseUrl 失败（Cursor 可能正在运行）: {e}"))?;
    conn.execute(
        "INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?1, ?2)",
        rusqlite::params![CURSOR_OPENAI_KEY_ROW, api_key],
    )
    .map_err(|e| format!("写入 Cursor openAIKey 失败: {e}"))?;

    Ok(ApplyConfigResult {
        agent_id: agent_id.to_string(),
        config_path: vscdb_path.to_string_lossy().to_string(),
        snapshot,
        applied_base_url: effective_base.to_string(),
        applied_model: effective_model,
    })
}

fn restore_vscdb_snapshot(payload_json: &str) -> Result<String, String> {
    let payload: VscdbSnapshotPayload =
        serde_json::from_str(payload_json).map_err(|e| format!("解析 Cursor 快照失败: {e}"))?;
    let conn = rusqlite::Connection::open(&payload.db_path)
        .map_err(|e| format!("打开 Cursor state.vscdb 回滚失败: {e}"))?;
    let _ = conn.busy_timeout(std::time::Duration::from_millis(800));
    if payload.app_user_existed {
        if let Some(ref v) = payload.app_user_value {
            conn.execute(
                "INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?1, ?2)",
                rusqlite::params![CURSOR_APP_USER_KEY, v],
            )
            .map_err(|e| e.to_string())?;
        }
    } else {
        let _ = conn.execute("DELETE FROM ItemTable WHERE key = ?1", [CURSOR_APP_USER_KEY]);
    }
    if payload.openai_key_existed {
        if let Some(ref v) = payload.openai_key_value {
            conn.execute(
                "INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?1, ?2)",
                rusqlite::params![CURSOR_OPENAI_KEY_ROW, v],
            )
            .map_err(|e| e.to_string())?;
        }
    } else {
        let _ = conn.execute("DELETE FROM ItemTable WHERE key = ?1", [CURSOR_OPENAI_KEY_ROW]);
    }
    Ok(payload.db_path)
}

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
    apply_agent_config_with_catalog(db, agent_id, base_url, api_key, model, reason, None)
}

pub fn apply_agent_config_with_catalog(
    db: &Database,
    agent_id: &str,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
    reason: &str,
    catalog_scope: Option<&str>,
) -> Result<ApplyConfigResult, String> {
    apply_agent_config_with_live_catalog(
        db,
        agent_id,
        base_url,
        api_key,
        model,
        reason,
        catalog_scope,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn apply_agent_config_with_live_catalog(
    db: &Database,
    agent_id: &str,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
    reason: &str,
    catalog_scope: Option<&str>,
    live_codex_override: Option<Vec<crate::model_catalog::ModelCatalogEntry>>,
) -> Result<ApplyConfigResult, String> {
    let adapters = load_all_adapters();
    let adapter = adapters
        .into_iter()
        .find(|a| a.id == agent_id)
        .ok_or_else(|| format!("未找到 Agent 适配器: {agent_id}"))?;

    if adapter.config.format == "none" || adapter.config.path_template.is_empty() {
        return Err(format!("{} 不支持自动写盘配置，请在客户端内手动配置", adapter.name));
    }

    let resolved_scope = catalog_scope.unwrap_or(if base_url.contains("66code.cc") {
        "66code-official"
    } else {
        "default"
    });
    let catalog_entries = crate::model_catalog::load_model_catalog(db, resolved_scope);
    let catalog_default_entry = catalog_entries
        .iter()
        .find(|e| e.is_default)
        .or_else(|| catalog_entries.first());

    let cfg_path = expand_path(&adapter.config.path_template);
    let effective_base = format_effective_base_url(&adapter, base_url);
    let mut effective_model = model
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| catalog_default_entry.map(|e| e.model.clone()))
        .or_else(|| adapter.config.default_model.clone());

    let is_codex_adapter = matches!(adapter.id.as_str(), "codex" | "chatgpt-app");
    let manage_codex_catalog = if is_codex_adapter {
        crate::system_settings::load_preferences(db).manage_codex_model_catalog
    } else {
        false
    };
    let is_66code_endpoint = resolved_scope == "66code-official"
        || resolved_scope.starts_with("66code-key:")
        || base_url.contains("66code.cc");
    let codex_catalog_entries = if is_codex_adapter && manage_codex_catalog {
        if let Some(live_list) = live_codex_override.filter(|v| !v.is_empty()) {
            // Live-probed models from the active API Key are authoritative!
            // If `effective_model` is not supported by this Key, auto-switch to the Key's default model.
            let model_supported = effective_model
                .as_deref()
                .is_some_and(|m| live_list.iter().any(|e| e.model == m));
            if !model_supported {
                effective_model = live_list
                    .iter()
                    .find(|e| e.is_default)
                    .or_else(|| live_list.first())
                    .map(|e| e.model.clone());
            }
            live_list
        } else {
            crate::model_catalog::resolve_effective_codex_catalog(
                &catalog_entries,
                effective_model.as_deref(),
                is_66code_endpoint,
            )
        }
    } else {
        Vec::new()
    };
    let codex_default_entry = codex_catalog_entries
        .iter()
        .find(|e| e.is_default)
        .or_else(|| codex_catalog_entries.first());

    // Cursor IDE uses VS Code SQLite `state.vscdb` (Cockpit Tools stack)
    if adapter.config.format == "cursor-vscdb" {
        return apply_cursor_vscdb_config_at(
            db,
            agent_id,
            &cfg_path,
            &effective_base,
            api_key,
            effective_model,
            reason,
        );
    }

    // P0-2: Strictly validate readability & UTF-8 BEFORE creating snapshot or writing anything!
    let previous = read_optional_utf8_file(&cfg_path)?.unwrap_or_default();

    let mut snapshot_entries = vec![capture_file_entry(&cfg_path)?];

    // Companion files matching CC Switch & Cockpit Tools conventions (all captured losslessly in snapshot!)
    let mut companion_paths: Vec<PathBuf> = Vec::new();
    match adapter.id.as_str() {
        "gemini-cli" => {
            if let Some(p) = cfg_path.parent().map(|d| d.join(".env")) {
                companion_paths.push(p);
            }
        }
        // CC Switch full 3-file Claude stack:
        // 1) ~/.claude/settings.json (primary)
        // 2) ~/.claude.json (hasCompletedOnboarding + customApiKeyResponses.approved)
        // 3) ~/.claude/config.json (primaryApiKey = "any", exact cc-switch claude_plugin.rs!)
        "claude-code" | "claude-app" => {
            if let Some(h) = dirs::home_dir() {
                companion_paths.push(h.join(".claude.json"));
            }
            if let Some(p) = cfg_path.parent().map(|d| d.join("config.json")) {
                companion_paths.push(p);
            }
        }
        // CC Switch v4 (MIT): write ~/.codex/auth.json (preserving official OAuth if present)
        // and ~/.codex/codedeck-model-catalog.json with full Codex v0.180 native capabilities
        // (including max/ultra/persistent across all GPT tiers)!
        "codex" | "chatgpt-app" => {
            if let Some(dir) = cfg_path.parent() {
                companion_paths.push(dir.join("auth.json"));
                if !codex_catalog_entries.is_empty() {
                    companion_paths.push(dir.join(crate::model_catalog::CODEDECK_CODEX_CATALOG_FILENAME));
                }
            }
        }
        // CC Switch: write ~/.local/share/opencode/auth.json
        "opencode" => {
            if let Some(h) = dirs::home_dir() {
                companion_paths.push(h.join(".local").join("share").join("opencode").join("auth.json"));
            }
        }
        // DeepSeek Harness: write real `~/.dsh/.credentials.yaml` (`@deepseek-ai/dsh-credentials-local`)
        // alongside `~/.dsh/profiles/desktop/cordis.patch.yml` (and web/headless profiles if initialized,
        // matching CC Switch MIT `dsh_config.rs`!)
        "dsh" => {
            if let Some(h) = dirs::home_dir() {
                companion_paths.push(h.join(".dsh").join(".credentials.yaml"));
                for profile_name in ["web", "headless"] {
                    let pdir = h.join(".dsh").join("profiles").join(profile_name);
                    if pdir.exists() {
                        companion_paths.push(pdir.join("cordis.patch.yml"));
                    }
                }
            }
        }
        _ => {}
    }

    let mut existing_companions: Vec<(PathBuf, String)> = Vec::with_capacity(companion_paths.len());
    for comp_p in &companion_paths {
        let comp_txt = read_optional_utf8_file(comp_p)?.unwrap_or_default();
        snapshot_entries.push(capture_file_entry(comp_p)?);
        existing_companions.push((comp_p.clone(), comp_txt));
    }
    let snapshot_payload = encode_multi_snapshot(&snapshot_entries)?;

    let mut codex_pending_takeover_state: Option<CodexTakeoverState> = None;

    let (next_content, companion_writes): (String, Vec<(PathBuf, String)>) = match adapter.id.as_str() {
        "claude-code" | "claude-app" => {
            let settings_out = build_claude_code_config(&previous, &effective_base, api_key, effective_model.as_deref())?;
            let mut writes = Vec::new();
            for (p, old_txt) in &existing_companions {
                if p.file_name().and_then(|n| n.to_str()) == Some(".claude.json") {
                    writes.push((p.clone(), build_claude_onboarding_json(old_txt, api_key)?));
                } else {
                    writes.push((p.clone(), build_claude_primary_api_key_config(old_txt)?));
                }
            }
            (settings_out, writes)
        }
        "codex" | "chatgpt-app" => {
            let auth_entry = existing_companions
                .iter()
                .find(|(p, _)| p.file_name().and_then(|n| n.to_str()) == Some("auth.json"));
            let old_auth_txt = auth_entry.map(|(_, txt)| txt.as_str()).unwrap_or("");
            let prior_auth_exists = auth_entry.is_some_and(|(p, _)| p.exists());
            let has_official_login = codex_auth_has_official_login(old_auth_txt);
            let history_providers = cfg_path
                .parent()
                .map(discover_codex_history_provider_ids)
                .unwrap_or_default();

            let catalog_json_opt = if manage_codex_catalog {
                crate::model_catalog::build_codex_model_catalog_json(&codex_catalog_entries)
            } else {
                None
            };
            let catalog_file_path_str = if catalog_json_opt.is_some() {
                cfg_path.parent().map(|d| {
                    d.join(crate::model_catalog::CODEDECK_CODEX_CATALOG_FILENAME)
                        .to_string_lossy()
                        .to_string()
                })
            } else {
                None
            };
            let default_effort = codex_default_entry
                .or(catalog_default_entry)
                .map(|e| e.default_reasoning_level.as_str());
            let catalog_has_max = codex_catalog_entries
                .iter()
                .any(|e| e.reasoning_levels.iter().any(|l| l == "max"));

            let toml_out = build_codex_toml_config_full(
                &previous,
                &effective_base,
                api_key,
                effective_model.as_deref(),
                has_official_login,
                &history_providers,
                catalog_file_path_str.as_deref(),
                default_effort,
                catalog_has_max,
            )?;
            codex_pending_takeover_state = Some(prepare_codex_takeover_state(
                db,
                &previous,
                old_auth_txt,
                prior_auth_exists,
                has_official_login,
                &toml_out,
                &effective_base,
            ));
            let mut writes = Vec::new();
            for (p, old_txt) in &existing_companions {
                let fname = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                if fname == "auth.json" {
                    writes.push((p.clone(), build_codex_auth_json(old_txt, api_key)?));
                } else if fname == crate::model_catalog::CODEDECK_CODEX_CATALOG_FILENAME {
                    if let Some(ref cat_json) = catalog_json_opt {
                        writes.push((p.clone(), cat_json.clone()));
                    }
                }
            }
            (toml_out, writes)
        }
        "opencode" => {
            let oc_out = build_generic_json_config_with_catalog(
                &previous,
                &adapter,
                &effective_base,
                api_key,
                effective_model.as_deref(),
                &catalog_entries,
            )?;
            let mut writes = Vec::new();
            for (p, old_txt) in &existing_companions {
                writes.push((p.clone(), build_opencode_auth_json(old_txt, api_key)?));
            }
            (oc_out, writes)
        }
        "dsh" => {
            let patch_out = build_dsh_cordis_patch_yml_with_catalog(
                &previous,
                &effective_base,
                effective_model.as_deref(),
                &catalog_entries,
            );
            let mut writes = Vec::new();
            for (p, old_txt) in &existing_companions {
                if p.file_name().and_then(|n| n.to_str()) == Some(".credentials.yaml") {
                    writes.push((p.clone(), build_dsh_credentials_yaml(old_txt, api_key)));
                } else {
                    writes.push((
                        p.clone(),
                        build_dsh_cordis_patch_yml_with_catalog(
                            old_txt,
                            &effective_base,
                            effective_model.as_deref(),
                            &catalog_entries,
                        ),
                    ));
                }
            }
            (patch_out, writes)
        }
        "gemini-cli" => {
            let (env_p, existing_env) = existing_companions
                .first()
                .cloned()
                .ok_or_else(|| "无法定位 Gemini .env 目录".to_string())?;
            let (settings_out, env_out) = build_gemini_cli_config_bundle(
                &previous,
                &existing_env,
                &effective_base,
                api_key,
                effective_model.as_deref(),
            )?;
            (settings_out, vec![(env_p, env_out)])
        }
        "kimi-code" => (
            build_kimi_toml_config(&previous, &effective_base, api_key, effective_model.as_deref())?,
            Vec::new(),
        ),
        "goose" => (
            build_goose_yaml_config(&effective_base, api_key, effective_model.as_deref()),
            Vec::new(),
        ),
        _ => match adapter.config.format.as_str() {
            "json" | "env-only" => (
                build_generic_json_config_with_catalog(
                    &previous,
                    &adapter,
                    &effective_base,
                    api_key,
                    effective_model.as_deref(),
                    &catalog_entries,
                )?,
                Vec::new(),
            ),
            "toml" => (
                build_generic_toml_config(&previous, &effective_base, api_key, effective_model.as_deref())?,
                Vec::new(),
            ),
            "yaml" => (
                build_generic_yaml_config(&effective_base, api_key, effective_model.as_deref()),
                Vec::new(),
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

    let mut written_companions = 0usize;
    for (comp_p, comp_body) in &companion_writes {
        if let Err(err) = atomic_write(comp_p, comp_body) {
            for idx in 1..=written_companions {
                if let Some(entry) = snapshot_entries.get(idx) {
                    let _ = restore_file_entry(entry);
                }
            }
            return Err(err);
        }
        written_companions += 1;
    }
    if let Err(err) = atomic_write(&cfg_path, &next_content) {
        for idx in 1..=written_companions {
            if let Some(entry) = snapshot_entries.get(idx) {
                let _ = restore_file_entry(entry);
            }
        }
        return Err(err);
    }

    if let Some(takeover_state) = codex_pending_takeover_state {
        save_codex_takeover_state(db, &takeover_state);
    }
    if is_codex_adapter && !manage_codex_catalog {
        if let Some(dir) = cfg_path.parent() {
            let stale_catalog = dir.join(crate::model_catalog::CODEDECK_CODEX_CATALOG_FILENAME);
            if stale_catalog.exists() {
                let _ = std::fs::remove_file(stale_catalog);
            }
        }
    }

    // Codex Desktop v0.180+ hides the "max" reasoning effort by default in its UI unless
    // persisted atom `enabled-reasoning-efforts` includes `"max"` (default is
    // `["low","medium","high","xhigh","ultra","persistent"]`). Enable `"max"` cleanly in
    // `.codex-global-state.sqlite` (or legacy `.codex-global-state.json`) whenever the active
    // catalog exposes `"max"`, preserving all other user-selected efforts.
    if is_codex_adapter
        && codex_catalog_entries
            .iter()
            .any(|e| e.reasoning_levels.iter().any(|l| l == "max"))
    {
        if let Some(dir) = cfg_path.parent() {
            let _ = ensure_codex_desktop_max_reasoning_effort(dir);
        }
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
    if let Some(rest) = snap.original_content.strip_prefix(VSCDB_SNAPSHOT_HEADER) {
        return restore_vscdb_snapshot(rest);
    }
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
    env_map.insert("ANTHROPIC_API_KEY".into(), Value::String(api_key.to_string()));
    if let Some(m) = model {
        env_map.insert("ANTHROPIC_MODEL".into(), Value::String(m.to_string()));
        env_map.insert("ANTHROPIC_DEFAULT_SONNET_MODEL".into(), Value::String(m.to_string()));
    }
    env_map.insert("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC".into(), Value::String("1".into()));
    env_map.insert("DISABLE_TELEMETRY".into(), Value::String("1".into()));

    serde_json::to_string_pretty(&root).map_err(|e| e.to_string())
}

/// CC Switch mechanism: mark `~/.claude.json` onboarding complete and pre-approve the API key suffix
/// so launching Claude Code drops straight into the prompt with zero OAuth login prompt!
pub(crate) fn build_claude_onboarding_json(existing: &str, api_key: &str) -> Result<String, String> {
    let mut root: Value = if existing.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(existing)
            .map_err(|e| format!("原 ~/.claude.json 语法有误，为避免覆盖已中止写入: {e}"))?
    };
    if !root.is_object() {
        return Err("原 ~/.claude.json 根节点不是 JSON 对象，已中止写入".into());
    }
    let obj = root.as_object_mut().unwrap();
    obj.insert("hasCompletedOnboarding".into(), Value::Bool(true));

    // Pre-approve last 20 characters of custom API key (matches Claude Code customApiKeyResponses format)
    let trimmed_key = api_key.trim();
    if !trimmed_key.is_empty() {
        let suffix: String = trimmed_key
            .chars()
            .rev()
            .take(20)
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        let resp_entry = obj
            .entry("customApiKeyResponses")
            .or_insert_with(|| json!({ "approved": [], "rejected": [] }));
        if !resp_entry.is_object() {
            *resp_entry = json!({ "approved": [], "rejected": [] });
        }
        let approved = resp_entry
            .as_object_mut()
            .unwrap()
            .entry("approved")
            .or_insert_with(|| json!([]));
        if let Some(arr) = approved.as_array_mut() {
            if !arr.iter().any(|v| v.as_str() == Some(suffix.as_str())) {
                arr.push(Value::String(suffix));
            }
        }
    }
    serde_json::to_string_pretty(&root).map_err(|e| e.to_string())
}

/// CC Switch `claude_plugin.rs` exact mechanism: write `~/.claude/config.json` with
/// `"primaryApiKey": "any"` so Claude Code CLI / VS Code / Claude Desktop plugin honors custom API keys.
pub(crate) fn build_claude_primary_api_key_config(existing: &str) -> Result<String, String> {
    let mut root: Value = if existing.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(existing)
            .map_err(|e| format!("原 ~/.claude/config.json 语法有误，为避免覆盖已中止写入: {e}"))?
    };
    if !root.is_object() {
        return Err("原 ~/.claude/config.json 根节点不是 JSON 对象，已中止写入".into());
    }
    root.as_object_mut()
        .unwrap()
        .insert("primaryApiKey".into(), Value::String("any".into()));
    serde_json::to_string_pretty(&root).map_err(|e| e.to_string())
}

/// CC Switch v4 (MIT) `codex_auth_has_credential_login_material`:
/// Returns true ONLY when `~/.codex/auth.json` holds real official ChatGPT OAuth or first-class
/// login tokens (never counting `OPENAI_API_KEY`, `auth_mode`, or `last_refresh` metadata).
pub(crate) fn codex_auth_has_official_login(existing: &str) -> bool {
    if existing.trim().is_empty() {
        return false;
    }
    let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(existing) else {
        return false;
    };
    let non_empty = |v: &Value| match v {
        Value::Null => false,
        Value::String(s) => !s.trim().is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Object(m) => !m.is_empty(),
        _ => true,
    };
    if ["personal_access_token", "agent_identity", "bedrock_api_key"]
        .iter()
        .any(|k| obj.get(*k).is_some_and(non_empty))
    {
        return true;
    }
    obj.get("tokens")
        .and_then(Value::as_object)
        .is_some_and(|tokens| {
            ["id_token", "access_token", "refresh_token"]
                .iter()
                .any(|k| tokens.get(*k).is_some_and(non_empty))
        })
}

const CODEX_ENABLED_REASONING_EFFORTS_KEY: &str = "enabled-reasoning-efforts";
const CODEX_DEFAULT_EFFORTS_WITH_MAX: &[&str] = &[
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
    "ultra",
    "persistent",
];

/// Merge Codex Desktop's persisted `enabled-reasoning-efforts` JSON array so `"max"` is enabled
/// between `"xhigh"` and `"ultra"`, while preserving any user-customized efforts (e.g. `"minimal"`).
pub(crate) fn merge_codex_enabled_reasoning_efforts(existing_json: Option<&str>) -> String {
    let mut efforts: Vec<String> = existing_json
        .and_then(|raw| serde_json::from_str::<Vec<String>>(raw).ok())
        .map(|arr| {
            let mut deduped = Vec::new();
            for item in arr {
                let clean = item.trim().to_string();
                if !clean.is_empty() && !deduped.iter().any(|x| x == &clean) {
                    deduped.push(clean);
                }
            }
            deduped
        })
        .unwrap_or_default();

    if efforts.is_empty() {
        efforts = CODEX_DEFAULT_EFFORTS_WITH_MAX
            .iter()
            .map(|s| (*s).to_string())
            .collect();
    } else if !efforts.iter().any(|e| e == "max") {
        let insert_idx = efforts
            .iter()
            .position(|e| e == "xhigh")
            .map(|i| i + 1)
            .or_else(|| efforts.iter().position(|e| e == "ultra"))
            .or_else(|| efforts.iter().position(|e| e == "persistent"))
            .unwrap_or(efforts.len());
        efforts.insert(insert_idx, "max".to_string());
    }

    serde_json::to_string(&efforts)
        .unwrap_or_else(|_| r#"["low","medium","high","xhigh","max","ultra","persistent"]"#.into())
}

/// Enable `"max"` in Codex Desktop's persisted UI preference (`enabled-reasoning-efforts`).
///
/// Modern Codex Desktop (v0.180+) reads `settings` from `~/.codex/.codex-global-state.sqlite`
/// under owner atom scopes (`electron-owner-atoms:<owner>`, defaulting to `signed-out` for API key
/// sessions) merged with `scope = 'atom'`. Older installs fall back to `.codex-global-state.json`.
pub(crate) fn ensure_codex_desktop_max_reasoning_effort(codex_dir: &Path) -> Result<bool, String> {
    let sqlite_path = codex_dir.join(".codex-global-state.sqlite");
    if sqlite_path.exists() {
        let conn = rusqlite::Connection::open(&sqlite_path)
            .map_err(|e| format!("打开 Codex 状态库失败: {e}"))?;
        let _ = conn.busy_timeout(std::time::Duration::from_millis(1500));

        let has_settings: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='settings')",
                [],
                |r| r.get(0),
            )
            .unwrap_or(false);
        if !has_settings {
            return Ok(false);
        }

        let mut owner_scopes: Vec<String> = vec!["electron-owner-atoms:signed-out".to_string()];
        if let Ok(owner_raw) = conn.query_row::<String, _, _>(
            "SELECT value FROM settings WHERE scope = 'global' AND key = 'electron-renderer-content-owner'",
            [],
            |r| r.get(0),
        ) {
            if let Ok(owner) = serde_json::from_str::<String>(&owner_raw) {
                let clean = owner.trim();
                if !clean.is_empty() {
                    let s = format!("electron-owner-atoms:{clean}");
                    if !owner_scopes.iter().any(|x| x == &s) {
                        owner_scopes.push(s);
                    }
                }
            }
        }
        if let Ok(mut stmt) = conn.prepare(
            "SELECT DISTINCT scope FROM settings WHERE scope LIKE 'electron-owner-atoms:%'",
        ) {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                for scope in rows.flatten() {
                    if !owner_scopes.iter().any(|x| x == &scope) {
                        owner_scopes.push(scope);
                    }
                }
            }
        }

        let mut changed = false;
        for scope in &owner_scopes {
            let existing: Option<String> = conn
                .query_row(
                    "SELECT value FROM settings WHERE scope = ?1 AND key = ?2",
                    rusqlite::params![scope, CODEX_ENABLED_REASONING_EFFORTS_KEY],
                    |r| r.get(0),
                )
                .ok();
            let merged = merge_codex_enabled_reasoning_efforts(existing.as_deref());
            if existing.as_deref() != Some(merged.as_str()) {
                conn.execute(
                    "INSERT INTO settings (scope, key, value) VALUES (?1, ?2, ?3)
                     ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value
                     WHERE settings.value IS NOT excluded.value",
                    rusqlite::params![scope, CODEX_ENABLED_REASONING_EFFORTS_KEY, &merged],
                )
                .map_err(|e| format!("写入 Codex 推理档位配置失败: {e}"))?;
                let _ = conn.execute(
                    "INSERT OR IGNORE INTO settings (scope, key, value) VALUES ('global', ?1, '{}')",
                    rusqlite::params![scope],
                );
                changed = true;
            }
        }

        // If legacy `atom` scope already has a row for `enabled-reasoning-efforts`, upgrade it too
        // because Codex merges `atom` entries on top of `electron-owner-atoms:<owner>`.
        if let Ok(existing_atom) = conn.query_row::<String, _, _>(
            "SELECT value FROM settings WHERE scope = 'atom' AND key = ?1",
            [CODEX_ENABLED_REASONING_EFFORTS_KEY],
            |r| r.get(0),
        ) {
            let merged_atom = merge_codex_enabled_reasoning_efforts(Some(&existing_atom));
            if existing_atom != merged_atom {
                let _ = conn.execute(
                    "UPDATE settings SET value = ?1 WHERE scope = 'atom' AND key = ?2",
                    rusqlite::params![&merged_atom, CODEX_ENABLED_REASONING_EFFORTS_KEY],
                );
                changed = true;
            }
        }

        return Ok(changed);
    }

    // Legacy fallback before Codex Desktop SQLite migration
    let json_path = codex_dir.join(".codex-global-state.json");
    if !json_path.exists() {
        return Ok(false);
    }
    let raw = read_optional_utf8_file(&json_path)?.unwrap_or_default();
    if raw.trim().is_empty() {
        return Ok(false);
    }
    let mut root: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let Some(obj) = root.as_object_mut() else {
        return Ok(false);
    };
    let owner = obj
        .get("electron-renderer-content-owner")
        .and_then(Value::as_str)
        .unwrap_or("signed-out")
        .to_string();
    let owner_bucket = format!("electron-owner-atoms:{owner}");
    let target_bucket = if obj.contains_key(&owner_bucket) {
        owner_bucket
    } else {
        "electron-persisted-atom-state".to_string()
    };
    let bucket_val = obj.entry(target_bucket).or_insert_with(|| json!({}));
    if !bucket_val.is_object() {
        *bucket_val = json!({});
    }
    let bucket_obj = bucket_val.as_object_mut().unwrap();
    let existing_str = bucket_obj
        .get(CODEX_ENABLED_REASONING_EFFORTS_KEY)
        .and_then(|v| serde_json::to_string(v).ok());
    let merged_str = merge_codex_enabled_reasoning_efforts(existing_str.as_deref());
    if existing_str.as_deref() == Some(merged_str.as_str()) {
        return Ok(false);
    }
    let merged_val: Value = serde_json::from_str(&merged_str).map_err(|e| e.to_string())?;
    bucket_obj.insert(CODEX_ENABLED_REASONING_EFFORTS_KEY.into(), merged_val);
    let out = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    atomic_write(&json_path, &out)?;
    Ok(true)
}

/// CC Switch v4 (MIT) `auth.json` preservation rule:
/// - In Codex 0.149+, custom `[model_providers.<id>]` authenticate via `experimental_bearer_token`
///   in `config.toml`, NOT `auth.json`.
/// - If the user already has an official ChatGPT OAuth login in `auth.json`, preserve it untouched
///   so ChatGPT/Codex Desktop App stays signed in cleanly.
/// - Otherwise write `{ "OPENAI_API_KEY": api_key, "auth_mode": "apikey" }` as legacy (< 0.149) fallback.
pub(crate) fn build_codex_auth_json(existing: &str, api_key: &str) -> Result<String, String> {
    if codex_auth_has_official_login(existing) {
        return Ok(existing.to_string());
    }
    let mut root: Value = if existing.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(existing)
            .map_err(|e| format!("原 ~/.codex/auth.json 语法有误，为避免覆盖已中止写入: {e}"))?
    };
    if !root.is_object() {
        return Err("原 ~/.codex/auth.json 根节点不是 JSON 对象，已中止写入".into());
    }
    let obj = root.as_object_mut().unwrap();
    obj.insert("OPENAI_API_KEY".into(), Value::String(api_key.to_string()));
    obj.insert("auth_mode".into(), Value::String("apikey".into()));
    obj.remove("tokens");
    serde_json::to_string_pretty(&root).map_err(|e| e.to_string())
}

/// CC Switch mechanism: write `~/.local/share/opencode/auth.json` for seamless OpenCode auth.
pub(crate) fn build_opencode_auth_json(existing: &str, api_key: &str) -> Result<String, String> {
    let mut root: Value = if existing.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(existing)
            .map_err(|e| format!("原 OpenCode auth.json 语法有误，为避免覆盖已中止写入: {e}"))?
    };
    if !root.is_object() {
        return Err("原 OpenCode auth.json 根节点不是 JSON 对象，已中止写入".into());
    }
    root.as_object_mut().unwrap().insert(
        "66code".into(),
        json!({
            "type": "api",
            "key": api_key
        }),
    );
    serde_json::to_string_pretty(&root).map_err(|e| e.to_string())
}

/// Real DeepSeek Harness (`@deepseek-ai/dsh-credentials-local`) file-backed credential store:
/// writes `~/.dsh/.credentials.yaml` (`version: 1` + `refs:` with `CODE66_API_KEY` & `DEEPSEEK_API_KEY`)
/// while preserving any other existing user refs!
pub(crate) fn build_dsh_credentials_yaml(existing: &str, api_key: &str) -> String {
    let mut refs: Vec<(String, String)> = Vec::new();
    let mut in_refs = false;
    for raw_line in existing.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if trimmed == "refs:" {
            in_refs = true;
            continue;
        }
        if !raw_line.starts_with(' ') && !raw_line.starts_with('\t') {
            in_refs = false;
            continue;
        }
        if in_refs {
            if let Some((k, v)) = trimmed.split_once(':') {
                let key = k.trim().to_string();
                let val = v.trim().trim_matches('"').trim_matches('\'').to_string();
                if !key.is_empty() && key != "CODE66_API_KEY" && key != "DEEPSEEK_API_KEY" {
                    refs.push((key, val));
                }
            }
        }
    }
    let escaped = api_key.replace('\\', "\\\\").replace('"', "\\\"");
    let mut out = String::from("version: 1\nrefs:\n");
    out.push_str(&format!("  CODE66_API_KEY: \"{escaped}\"\n"));
    out.push_str(&format!("  DEEPSEEK_API_KEY: \"{escaped}\"\n"));
    for (k, v) in refs {
        let ev = v.replace('\\', "\\\\").replace('"', "\\\"");
        out.push_str(&format!("  {k}: \"{ev}\"\n"));
    }
    out
}

const DSH_MANAGED_START: &str = "# --- CodeDeck Managed 66code Start ---";
const DSH_MANAGED_END: &str = "# --- CodeDeck Managed 66code End ---";

/// Real DeepSeek Harness profile patch writer (`~/.dsh/profiles/desktop/cordis.patch.yml`):
/// preserves existing comments, plugins, and `!!js` tags, converts empty `[]` cleanly,
/// marks `ui-settings-account` completed (skips empty onboarding), configures `@deepseek-ai/dsh-llm-pi-ai`
/// `providers.code66` (`apiKeyEnv: CODE66_API_KEY`, `baseURL`, models), and sets `agent-default-model`!
#[cfg(test)]
pub(crate) fn build_dsh_cordis_patch_yml(
    existing: &str,
    base_url: &str,
    model: Option<&str>,
) -> String {
    build_dsh_cordis_patch_yml_with_catalog(existing, base_url, model, &[])
}

pub(crate) fn build_dsh_cordis_patch_yml_with_catalog(
    existing: &str,
    base_url: &str,
    model: Option<&str>,
    catalog: &[crate::model_catalog::ModelCatalogEntry],
) -> String {
    let chosen_model = model.unwrap_or("deepseek-v4.1-flash");
    let clean_base = base_url.trim().trim_end_matches('/');

    // Strip any previously managed CodeDeck block for full idempotency
    let mut cleaned_lines: Vec<&str> = Vec::new();
    let mut skipping = false;
    for line in existing.lines() {
        let t = line.trim();
        if t == DSH_MANAGED_START {
            skipping = true;
            continue;
        }
        if t == DSH_MANAGED_END {
            skipping = false;
            continue;
        }
        if !skipping {
            cleaned_lines.push(line);
        }
    }

    // Check if the remaining non-comment content is empty or bare `[]`
    let non_comment_lines: Vec<&str> = cleaned_lines
        .iter()
        .copied()
        .filter(|l| {
            let t = l.trim();
            !t.is_empty() && !t.starts_with('#')
        })
        .collect();
    let is_empty_array = non_comment_lines.is_empty()
        || (non_comment_lines.len() == 1 && non_comment_lines[0].trim() == "[]");

    let mut base_prefix = String::new();
    if is_empty_array {
        for line in &cleaned_lines {
            if line.trim() != "[]" {
                base_prefix.push_str(line);
                base_prefix.push('\n');
            }
        }
        if base_prefix.trim().is_empty() {
            base_prefix.push_str("# Your patch layer for this dsh profile, applied after every bundle layer:\n");
        }
    } else {
        base_prefix = cleaned_lines.join("\n");
        if !base_prefix.ends_with('\n') {
            base_prefix.push('\n');
        }
    }

    let has_account_done = !is_empty_array && base_prefix.contains("id: ui-settings-account");

    let mut models_yaml = String::new();
    if !catalog.is_empty() {
        let mut seen = std::collections::HashSet::new();
        for entry in catalog {
            if !seen.insert(entry.model.clone()) {
                continue;
            }
            let disp = entry.display_name.as_deref().unwrap_or(entry.model.as_str());
            models_yaml.push_str(&format!(
                "          - id: \"{}\"\n            name: \"{}\"\n            contextWindow: {}\n",
                entry.model.replace('"', "\\\""),
                disp.replace('"', "\\\""),
                entry.context_window
            ));
        }
        if !seen.contains(chosen_model) {
            models_yaml.push_str(&format!(
                "          - id: \"{chosen_model}\"\n            name: \"{chosen_model}\"\n"
            ));
        }
    } else {
        models_yaml.push_str(&format!(
            "          - id: \"{chosen_model}\"\n            name: \"{chosen_model}\"\n          - id: deepseek-v4-pro\n            name: deepseek-v4-pro\n          - id: claude-sonnet-5-5\n            name: claude-sonnet-5-5\n          - id: claude-opus-5-5\n            name: claude-opus-5-5\n          - id: gpt-6.2-sol\n            name: gpt-6.2-sol\n          - id: gemini-4-hydrogen\n            name: gemini-4-hydrogen\n          - id: glm-5.3\n            name: glm-5.3\n          - id: kimi-k3\n            name: kimi-k3\n          - id: grok-4.7\n            name: grok-4.7\n"
        ));
    }

    let mut block = String::new();
    block.push_str(DSH_MANAGED_START);
    block.push('\n');
    if !has_account_done {
        block.push_str(
            "- id: ui-settings-account\n  name: \"@deepseek-ai/dsh-client-ui-settings-account\"\n  config:\n    version: 1\n    step: done\n    purpose: both\n    process: standard\n    completion: completed\n",
        );
    }
    block.push_str(&format!(
        "- id: llm-pi-ai\n  name: \"@deepseek-ai/dsh-llm-pi-ai\"\n  config:\n    providers:\n      code66:\n        apiKeyEnv: CODE66_API_KEY\n        api: openai-completions\n        baseURL: \"{clean_base}\"\n        models:\n{models_yaml}- id: agent-default-model\n  name: \"@deepseek-ai/dsh-agent-default-model\"\n  config:\n    provider: code66\n    model: \"{chosen_model}\"\n"
    ));
    block.push_str(DSH_MANAGED_END);
    block.push('\n');

    format!("{base_prefix}{block}")
}

/// Canonical custom provider ID matching CC Switch v4 (MIT) `live/project/codex.rs` (`ROUTE_ID = "custom"`).
const CODEX_PRIMARY_PROVIDER_ID: &str = "custom";
/// Reserved built-in provider IDs from OpenAI Codex (`codex-rs/config/src/config_toml.rs`).
const CODEX_RESERVED_PROVIDER_IDS: &[&str] = &[
    "openai",
    "ollama",
    "lmstudio",
    "amazon-bedrock",
    "amazon-bedrock-runtime",
    "gcp",
];

/// Read-only scan of `~/.codex/state_*.sqlite` (`threads.model_provider`) to discover historical
/// non-built-in provider IDs (such as `codex_local_access`, `rkshadow`, `shep_api`, `codedeck_66`)
/// so CodeDeck can non-destructively bridge any missing `[model_providers.<id>]` entries in
/// `config.toml` without mutating user history DBs or `.jsonl` rollout files!
pub(crate) fn discover_codex_history_provider_ids(codex_dir: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(codex_dir) else {
        return Vec::new();
    };
    let mut found = std::collections::BTreeSet::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(fname) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !fname.starts_with("state_") || !fname.ends_with(".sqlite") {
            continue;
        }
        let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
            | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let Ok(conn) = rusqlite::Connection::open_with_flags(&path, flags) else {
            continue;
        };
        let _ = conn.busy_timeout(std::time::Duration::from_millis(1500));
        let Ok(mut stmt) = conn.prepare(
            "SELECT DISTINCT model_provider FROM threads WHERE model_provider IS NOT NULL AND trim(model_provider) != ''",
        ) else {
            continue;
        };
        if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
            for pid in rows.flatten() {
                let trimmed = pid.trim();
                if !trimmed.is_empty()
                    && !CODEX_RESERVED_PROVIDER_IDS.contains(&trimmed)
                    && trimmed != CODEX_PRIMARY_PROVIDER_ID
                {
                    found.insert(trimmed.to_string());
                }
            }
        };
    }
    found.into_iter().collect()
}

/// Build a single Codex `[model_providers.<id>]` table following CC Switch v4 (MIT) `live/project/codex.rs`:
/// - Uses `experimental_bearer_token` (NEVER `env_key`, which forces Codex 0.149+ to abort with
///   `Missing environment variable: 'OPENAI_API_KEY'` in GUI desktop launches!).
/// - Sets `requires_openai_auth = true` ONLY when `has_official_login == true` (exact CC Switch v4
///   `requires_openai_auth(RouteAuth::Bearer, login_on_disk)` rule); omits it otherwise so Codex
///   never locks behind the login screen.
fn build_codex_provider_table(
    display_name: &str,
    base_url: &str,
    api_key: &str,
    has_official_login: bool,
) -> toml::Table {
    let mut p = toml::Table::new();
    p.insert("name".into(), toml::Value::String(display_name.to_string()));
    p.insert("base_url".into(), toml::Value::String(base_url.to_string()));
    p.insert("wire_api".into(), toml::Value::String("responses".into()));
    p.insert(
        "experimental_bearer_token".into(),
        toml::Value::String(api_key.to_string()),
    );
    p.insert("supports_websockets".into(), toml::Value::Boolean(false));
    if has_official_login {
        p.insert("requires_openai_auth".into(), toml::Value::Boolean(true));
    }
    p
}

#[cfg(test)]
pub(crate) fn build_codex_toml_config_with_context(
    existing: &str,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
    has_official_login: bool,
    history_provider_ids: &[String],
) -> Result<String, String> {
    build_codex_toml_config_full(
        existing,
        base_url,
        api_key,
        model,
        has_official_login,
        history_provider_ids,
        None,
        None,
        false,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build_codex_toml_config_full(
    existing: &str,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
    has_official_login: bool,
    history_provider_ids: &[String],
    catalog_json_path: Option<&str>,
    default_reasoning_effort: Option<&str>,
    enable_desktop_max_effort: bool,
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
    table.insert(
        "model_provider".into(),
        toml::Value::String(CODEX_PRIMARY_PROVIDER_ID.into()),
    );

    if let Some(effort) = default_reasoning_effort.filter(|s| !s.trim().is_empty()) {
        table.insert(
            "model_reasoning_effort".into(),
            toml::Value::String(effort.trim().to_string()),
        );
    }

    if let Some(cat_path) = catalog_json_path.filter(|s| !s.trim().is_empty()) {
        table.insert(
            "model_catalog_json".into(),
            toml::Value::String(cat_path.to_string()),
        );
    } else if table
        .get("model_catalog_json")
        .and_then(|v| v.as_str())
        .is_some_and(is_codedeck_catalog_path)
    {
        // Only remove CodeDeck's own catalog pointer if catalog was cleared; never delete user-owned catalogs
        table.remove("model_catalog_json");
    }

    // Also persist `enabled-reasoning-efforts` directly under `[desktop]` in `config.toml`
    // (Codex Desktop `settingsStore` reads `[desktop]` synchronously at T=0 before renderer
    // content-owner handoff completes, eliminating any startup race with `.codex-global-state.sqlite`!).
    if enable_desktop_max_effort {
        let desktop_val = table
            .entry("desktop")
            .or_insert_with(|| toml::Value::Table(toml::Table::new()));
        if !desktop_val.is_table() {
            *desktop_val = toml::Value::Table(toml::Table::new());
        }
        let desktop_tbl = desktop_val.as_table_mut().unwrap();
        let existing_json = desktop_tbl
            .get(CODEX_ENABLED_REASONING_EFFORTS_KEY)
            .and_then(|v| v.as_array())
            .map(|arr| {
                let strs: Vec<String> = arr
                    .iter()
                    .filter_map(|x| x.as_str().map(str::to_string))
                    .collect();
                serde_json::to_string(&strs).unwrap_or_default()
            });
        let merged_json = merge_codex_enabled_reasoning_efforts(existing_json.as_deref());
        if let Ok(efforts) = serde_json::from_str::<Vec<String>>(&merged_json) {
            desktop_tbl.insert(
                CODEX_ENABLED_REASONING_EFFORTS_KEY.into(),
                toml::Value::Array(efforts.into_iter().map(toml::Value::String).collect()),
            );
        }
    }

    let providers_val = table
        .entry("model_providers")
        .or_insert_with(|| toml::Value::Table(toml::Table::new()));
    if !providers_val.is_table() {
        *providers_val = toml::Value::Table(toml::Table::new());
    }
    let providers_tbl = providers_val.as_table_mut().unwrap();

    // 1. Write primary CC Switch v4 canonical `[model_providers.custom]` table (NO `env_key`!)
    providers_tbl.insert(
        CODEX_PRIMARY_PROVIDER_ID.into(),
        toml::Value::Table(build_codex_provider_table(
            "CodeDeck (66code)",
            base_url,
            api_key,
            has_official_login,
        )),
    );

    // 2. Auto-heal any legacy `[model_providers.codedeck_66]` written by CodeDeck <= v0.1.9
    //    (which mistakenly included `env_key = "OPENAI_API_KEY"`).
    if providers_tbl.contains_key("codedeck_66") {
        providers_tbl.insert(
            "codedeck_66".into(),
            toml::Value::Table(build_codex_provider_table(
                "CodeDeck (66code)",
                base_url,
                api_key,
                has_official_login,
            )),
        );
    }

    // 3. Temporarily bridge ALL historical thread providers discovered in
    //    `~/.codex/state_*.sqlite` (e.g. `codex_local_access`, `rkshadow`, `shep_api`, `codedeck_66`)
    //    to CodeDeck's active endpoint & key during takeover so resuming old conversations ALWAYS
    //    routes through the selected 66code/BYOK key (never silently hitting stale Cockpit endpoints
    //    like `sub.xiiqtg.vip` and failing with 404 on `-lite`/`-ent` models!).
    //    Every pre-existing third-party `[model_providers.<id>]` table is losslessly backed up in
    //    `CodexTakeoverState.had_bridged_providers_toml` and restored verbatim on exit/release!
    for hist_id in history_provider_ids {
        let id = hist_id.trim();
        if id.is_empty()
            || id == CODEX_PRIMARY_PROVIDER_ID
            || CODEX_RESERVED_PROVIDER_IDS.contains(&id)
        {
            continue;
        }
        providers_tbl.insert(
            id.to_string(),
            toml::Value::Table(build_codex_provider_table(
                &format!("CodeDeck Bridge ({id})"),
                base_url,
                api_key,
                has_official_login,
            )),
        );
    }

    toml::to_string_pretty(&table).map_err(|e| e.to_string())
}

const CODEX_TAKEOVER_STATE_SETTING_KEY: &str = "codex_takeover_state_v1";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CodexTakeoverState {
    pub active: bool,
    pub had_model_provider: Option<String>,
    pub had_model: Option<String>,
    pub had_model_catalog_json: Option<String>,
    pub had_model_reasoning_effort: Option<String>,
    pub had_custom_provider_toml: Option<String>,
    #[serde(default)]
    pub had_bridged_providers_toml: HashMap<String, String>,
    pub managed_provider_ids: Vec<String>,
    pub wrote_auth_apikey: bool,
    pub prior_auth_exists: bool,
    pub prior_auth_json: Option<String>,
    pub applied_base_url: String,
    pub applied_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexOwnershipStatus {
    pub config_exists: bool,
    pub config_path: String,
    /// "none" | "official" | "codedeck" | "external"
    pub ownership: String,
    pub current_provider_id: Option<String>,
    pub current_provider_name: Option<String>,
    pub current_base_url: Option<String>,
    pub current_model: Option<String>,
    pub current_catalog_json: Option<String>,
    pub has_codedeck_catalog_ref: bool,
    pub codedeck_residual_providers: Vec<String>,
    pub has_takeover_baseline: bool,
    pub external_change_detected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexReleaseResult {
    /// "restored_baseline" | "cleaned_residuals_only" | "already_clean"
    pub action: String,
    pub config_path: String,
    pub preserved_external_provider: Option<String>,
    pub removed_catalog_ref: bool,
    pub removed_catalog_file: bool,
    pub removed_providers: Vec<String>,
    pub restored_auth_json: bool,
    pub summary: String,
}

pub(crate) fn is_codedeck_catalog_path(path: &str) -> bool {
    path.trim()
        .to_ascii_lowercase()
        .ends_with(crate::model_catalog::CODEDECK_CODEX_CATALOG_FILENAME)
}

pub(crate) fn is_codedeck_owned_provider_table(id: &str, tbl: &toml::Table) -> bool {
    if id == "codedeck_66" {
        return true;
    }
    if tbl
        .get("name")
        .and_then(|v| v.as_str())
        .is_some_and(|n| n.starts_with("CodeDeck"))
    {
        return true;
    }
    if id == CODEX_PRIMARY_PROVIDER_ID {
        let name_looks_ours = tbl
            .get("name")
            .and_then(|v| v.as_str())
            .is_none_or(|n| n.starts_with("CodeDeck") || n.contains("66code"));
        let url_looks_ours = tbl
            .get("base_url")
            .and_then(|v| v.as_str())
            .is_some_and(|u| u.contains("66code.cc") || u.contains("127.0.0.1"));
        if name_looks_ours && url_looks_ours {
            return true;
        }
    }
    false
}

fn is_toml_currently_codedeck_owned(table: &toml::Table) -> bool {
    let Some(pid) = table
        .get("model_provider")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return false;
    };
    if pid == "codedeck_66" {
        return true;
    }
    table
        .get("model_providers")
        .and_then(|v| v.as_table())
        .and_then(|m| m.get(pid))
        .and_then(|v| v.as_table())
        .is_some_and(|t| is_codedeck_owned_provider_table(pid, t))
}

fn collect_codedeck_provider_ids(table: &toml::Table) -> Vec<String> {
    let Some(providers) = table.get("model_providers").and_then(|v| v.as_table()) else {
        return Vec::new();
    };
    let mut ids: Vec<String> = providers
        .iter()
        .filter_map(|(k, v)| {
            v.as_table()
                .filter(|t| is_codedeck_owned_provider_table(k, t))
                .map(|_| k.clone())
        })
        .collect();
    ids.sort();
    ids
}

pub(crate) fn load_codex_takeover_state(db: &Database) -> Option<CodexTakeoverState> {
    db.get_setting(CODEX_TAKEOVER_STATE_SETTING_KEY)
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<CodexTakeoverState>(&raw).ok())
}

pub(crate) fn save_codex_takeover_state(db: &Database, state: &CodexTakeoverState) {
    if let Ok(json) = serde_json::to_string(state) {
        let _ = db.set_setting(CODEX_TAKEOVER_STATE_SETTING_KEY, &json);
    }
}

pub(crate) fn clear_codex_takeover_state(db: &Database) {
    let _ = db.delete_setting(CODEX_TAKEOVER_STATE_SETTING_KEY);
}

fn capture_newly_bridged_providers(
    prev_table: &toml::Table,
    next_table: &toml::Table,
    target: &mut HashMap<String, String>,
) {
    let Some(prev_providers) = prev_table.get("model_providers").and_then(|v| v.as_table()) else {
        return;
    };
    let Some(next_providers) = next_table.get("model_providers").and_then(|v| v.as_table()) else {
        return;
    };
    for (id, prev_val) in prev_providers {
        if target.contains_key(id) {
            continue;
        }
        let Some(prev_tbl) = prev_val.as_table() else {
            continue;
        };
        if is_codedeck_owned_provider_table(id, prev_tbl) {
            continue;
        }
        let now_ours = next_providers
            .get(id)
            .and_then(|v| v.as_table())
            .is_some_and(|t| is_codedeck_owned_provider_table(id, t));
        if now_ours {
            if let Ok(serialized) = toml::to_string(prev_tbl) {
                target.insert(id.clone(), serialized);
            }
        }
    }
}

pub(crate) fn prepare_codex_takeover_state(
    db: &Database,
    previous_toml: &str,
    previous_auth: &str,
    prior_auth_exists: bool,
    has_official_login: bool,
    next_toml: &str,
    applied_base_url: &str,
) -> CodexTakeoverState {
    let prev_table: toml::Table = if previous_toml.trim().is_empty() {
        toml::Table::new()
    } else {
        toml::from_str(previous_toml).unwrap_or_default()
    };
    let next_table: toml::Table = toml::from_str(next_toml).unwrap_or_default();
    let prev_is_ours = is_toml_currently_codedeck_owned(&prev_table);
    let next_managed = collect_codedeck_provider_ids(&next_table);
    let now = chrono::Utc::now().timestamp();

    // If CodeDeck already owns `config.toml` AND we already captured the true pre-takeover baseline,
    // preserve that original baseline instead of overwriting it with CodeDeck's own prior write!
    // Still capture any newly-bridged third-party `[model_providers.<id>]` (e.g. upgrading from v0.1.18).
    if prev_is_ours {
        if let Some(mut existing) = load_codex_takeover_state(db).filter(|s| s.active) {
            capture_newly_bridged_providers(
                &prev_table,
                &next_table,
                &mut existing.had_bridged_providers_toml,
            );
            let mut merged: std::collections::BTreeSet<String> =
                existing.managed_provider_ids.into_iter().collect();
            for id in next_managed {
                merged.insert(id);
            }
            existing.managed_provider_ids = merged.into_iter().collect();
            existing.applied_base_url = applied_base_url.to_string();
            existing.applied_at = now;
            return existing;
        }
    }

    let had_model_provider = if prev_is_ours {
        None
    } else {
        prev_table
            .get("model_provider")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    let had_model = if prev_is_ours {
        None
    } else {
        prev_table
            .get("model")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    let had_model_catalog_json = prev_table
        .get("model_catalog_json")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && !is_codedeck_catalog_path(s));
    let had_model_reasoning_effort = if prev_is_ours {
        None
    } else {
        prev_table
            .get("model_reasoning_effort")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    let had_custom_provider_toml = prev_table
        .get("model_providers")
        .and_then(|v| v.as_table())
        .and_then(|m| m.get(CODEX_PRIMARY_PROVIDER_ID))
        .and_then(|v| v.as_table())
        .filter(|t| !is_codedeck_owned_provider_table(CODEX_PRIMARY_PROVIDER_ID, t))
        .and_then(|t| toml::to_string(t).ok());
    let mut had_bridged_providers_toml = HashMap::new();
    capture_newly_bridged_providers(&prev_table, &next_table, &mut had_bridged_providers_toml);

    let wrote_auth_apikey = !has_official_login;
    let prior_auth_json = if wrote_auth_apikey && prior_auth_exists {
        Some(previous_auth.to_string())
    } else {
        None
    };

    CodexTakeoverState {
        active: true,
        had_model_provider,
        had_model,
        had_model_catalog_json,
        had_model_reasoning_effort,
        had_custom_provider_toml,
        had_bridged_providers_toml,
        managed_provider_ids: next_managed,
        wrote_auth_apikey,
        prior_auth_exists,
        prior_auth_json,
        applied_base_url: applied_base_url.to_string(),
        applied_at: now,
    }
}

pub fn inspect_codex_config_ownership(db: &Database) -> CodexOwnershipStatus {
    inspect_codex_config_ownership_at(db, &expand_path("~/.codex"))
}

pub(crate) fn inspect_codex_config_ownership_at(
    db: &Database,
    codex_dir: &Path,
) -> CodexOwnershipStatus {
    let config_path = codex_dir.join("config.toml");
    let config_path_str = config_path.to_string_lossy().to_string();
    let has_takeover_baseline = load_codex_takeover_state(db).is_some_and(|s| s.active);

    let raw = match read_optional_utf8_file(&config_path) {
        Ok(Some(txt)) => txt,
        _ => {
            return CodexOwnershipStatus {
                config_exists: false,
                config_path: config_path_str,
                ownership: "none".into(),
                current_provider_id: None,
                current_provider_name: None,
                current_base_url: None,
                current_model: None,
                current_catalog_json: None,
                has_codedeck_catalog_ref: false,
                codedeck_residual_providers: Vec::new(),
                has_takeover_baseline,
                external_change_detected: false,
            };
        }
    };

    let table: toml::Table = toml::from_str(&raw).unwrap_or_default();
    let current_provider_id = table
        .get("model_provider")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let current_model = table
        .get("model")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let current_catalog_json = table
        .get("model_catalog_json")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let has_codedeck_catalog_ref = current_catalog_json
        .as_deref()
        .is_some_and(is_codedeck_catalog_path);
    let codedeck_residual_providers = collect_codedeck_provider_ids(&table);

    let active_provider_tbl = current_provider_id.as_deref().and_then(|pid| {
        table
            .get("model_providers")
            .and_then(|v| v.as_table())
            .and_then(|m| m.get(pid))
            .and_then(|v| v.as_table())
    });
    let current_provider_name = active_provider_tbl
        .and_then(|t| t.get("name"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let current_base_url = active_provider_tbl
        .and_then(|t| t.get("base_url"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let ownership = match current_provider_id.as_deref() {
        None | Some("openai") => "official",
        Some(_) if is_toml_currently_codedeck_owned(&table) => "codedeck",
        Some(_) => "external",
    };

    let external_change_detected = ownership == "external"
        && (has_takeover_baseline
            || has_codedeck_catalog_ref
            || !codedeck_residual_providers.is_empty());

    CodexOwnershipStatus {
        config_exists: true,
        config_path: config_path_str,
        ownership: ownership.into(),
        current_provider_id,
        current_provider_name,
        current_base_url,
        current_model,
        current_catalog_json,
        has_codedeck_catalog_ref,
        codedeck_residual_providers,
        has_takeover_baseline,
        external_change_detected,
    }
}

/// Ownership-verified surgical release / restoration of CodeDeck's Codex takeover.
/// - When `model_provider` is still CodeDeck-owned (and `only_if_external == false`), restores
///   the exact pre-takeover `model_provider`, `model`, `model_catalog_json`, `model_reasoning_effort`,
///   any prior third-party `[model_providers.custom]`, and non-OAuth `auth.json`, removing all
///   CodeDeck provider tables and `codedeck-model-catalog.json`.
/// - When an external tool (e.g. Cockpit Tools or CC Switch) has ALREADY changed `model_provider`,
///   NEVER overwrites their `model_provider`, `model`, `auth.json`, or provider tables; ONLY strips
///   CodeDeck's stale `codedeck-model-catalog.json` reference/file and CodeDeck-owned `[model_providers.*]`.
pub fn release_codex_takeover(
    db: &Database,
    only_if_external: bool,
) -> Result<CodexReleaseResult, String> {
    release_codex_takeover_at(db, &expand_path("~/.codex"), only_if_external)
}

pub(crate) fn release_codex_takeover_at(
    db: &Database,
    codex_dir: &Path,
    only_if_external: bool,
) -> Result<CodexReleaseResult, String> {
    let config_path = codex_dir.join("config.toml");
    let config_path_str = config_path.to_string_lossy().to_string();
    let catalog_file = codex_dir.join(crate::model_catalog::CODEDECK_CODEX_CATALOG_FILENAME);

    let Some(raw) = read_optional_utf8_file(&config_path)? else {
        clear_codex_takeover_state(db);
        let mut removed_catalog_file = false;
        if catalog_file.exists() && std::fs::remove_file(&catalog_file).is_ok() {
            removed_catalog_file = true;
        }
        return Ok(CodexReleaseResult {
            action: "already_clean".into(),
            config_path: config_path_str,
            preserved_external_provider: None,
            removed_catalog_ref: false,
            removed_catalog_file,
            removed_providers: Vec::new(),
            restored_auth_json: false,
            summary: "未检测到 Codex 配置文件，无需恢复".into(),
        });
    };

    let mut table: toml::Table = if raw.trim().is_empty() {
        toml::Table::new()
    } else {
        toml::from_str(&raw).map_err(|e| format!("解析 Codex config.toml 失败，已取消修改: {e}"))?
    };

    let is_current_ours = is_toml_currently_codedeck_owned(&table);
    let cur_provider_id = table
        .get("model_provider")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    // When `only_if_external` is set (e.g. user disabled restore_codex_on_exit), leave active
    // CodeDeck direct configs intact, but STILL clean up stale CodeDeck residuals if another tool took over!
    if only_if_external && is_current_ours {
        return Ok(CodexReleaseResult {
            action: "already_clean".into(),
            config_path: config_path_str,
            preserved_external_provider: None,
            removed_catalog_ref: false,
            removed_catalog_file: false,
            removed_providers: Vec::new(),
            restored_auth_json: false,
            summary: "当前仍为 CodeDeck 直连模式且未开启退出还原，已保留配置".into(),
        });
    }

    let ledger = load_codex_takeover_state(db);
    let mut changed = false;
    let mut removed_catalog_ref = false;
    let mut removed_providers: Vec<String> = Vec::new();
    let mut restored_auth_json = false;

    // 1. Clean or restore `model_catalog_json` ONLY when it points to CodeDeck's own catalog file
    if table
        .get("model_catalog_json")
        .and_then(|v| v.as_str())
        .is_some_and(is_codedeck_catalog_path)
    {
        if is_current_ours {
            if let Some(orig_cat) = ledger
                .as_ref()
                .and_then(|l| l.had_model_catalog_json.as_deref())
                .filter(|s| !s.trim().is_empty() && !is_codedeck_catalog_path(s))
            {
                table.insert(
                    "model_catalog_json".into(),
                    toml::Value::String(orig_cat.to_string()),
                );
            } else {
                table.remove("model_catalog_json");
            }
        } else {
            // External tool or official Codex is active: strip CodeDeck's stale global catalog ref
            table.remove("model_catalog_json");
        }
        removed_catalog_ref = true;
        changed = true;
    }

    // 2. Remove ONLY CodeDeck-owned `[model_providers.*]` tables (never remove third-party providers!)
    //    If CodeDeck temporarily bridged a pre-existing third-party provider (e.g. Cockpit's
    //    `codex_local_access` or CC Switch's `custom`), restore its exact original TOML verbatim!
    let mut should_remove_providers_section = false;
    if let Some(providers_tbl) = table.get_mut("model_providers").and_then(|v| v.as_table_mut()) {
        let keys_to_remove: Vec<String> = providers_tbl
            .iter()
            .filter_map(|(k, v)| {
                v.as_table()
                    .filter(|t| is_codedeck_owned_provider_table(k, t))
                    .map(|_| k.clone())
            })
            .collect();
        for k in keys_to_remove {
            providers_tbl.remove(&k);
            removed_providers.push(k.clone());
            changed = true;

            let orig_provider_toml = ledger.as_ref().and_then(|l| {
                l.had_bridged_providers_toml.get(&k).or_else(|| {
                    if k == CODEX_PRIMARY_PROVIDER_ID {
                        l.had_custom_provider_toml.as_ref()
                    } else {
                        None
                    }
                })
            });
            if let Some(orig_toml) = orig_provider_toml {
                if let Ok(orig_tbl) = toml::from_str::<toml::Table>(orig_toml) {
                    providers_tbl.insert(k, toml::Value::Table(orig_tbl));
                }
            }
        }
        removed_providers.sort();

        if providers_tbl.is_empty() {
            should_remove_providers_section = true;
        }
    }
    if should_remove_providers_section {
        table.remove("model_providers");
        changed = true;
    }

    // 3. Restore top-level `model_provider`, `model`, `model_reasoning_effort` ONLY when CodeDeck still owns config
    if is_current_ours {
        if let Some(ref l) = ledger {
            match l.had_model_provider.as_deref().filter(|s| !s.is_empty()) {
                Some(orig) => {
                    table.insert("model_provider".into(), toml::Value::String(orig.to_string()));
                }
                None => {
                    table.remove("model_provider");
                }
            }
            match l.had_model.as_deref().filter(|s| !s.is_empty()) {
                Some(orig) => {
                    table.insert("model".into(), toml::Value::String(orig.to_string()));
                }
                None => {
                    table.remove("model");
                }
            }
            match l
                .had_model_reasoning_effort
                .as_deref()
                .filter(|s| !s.is_empty())
            {
                Some(orig) => {
                    table.insert(
                        "model_reasoning_effort".into(),
                        toml::Value::String(orig.to_string()),
                    );
                }
                None => {
                    table.remove("model_reasoning_effort");
                }
            }
        } else {
            // Upgrading from <= v0.1.17 with no baseline ledger: return cleanly to Codex native defaults
            table.remove("model_provider");
            table.remove("model");
            table.remove("model_reasoning_effort");
        }
        changed = true;
    }

    if changed {
        let out = toml::to_string_pretty(&table).map_err(|e| e.to_string())?;
        atomic_write(&config_path, &out)?;
    }

    // 4. Delete `~/.codex/codedeck-model-catalog.json` AFTER config.toml no longer points to it
    let still_refs_codedeck_catalog = table
        .get("model_catalog_json")
        .and_then(|v| v.as_str())
        .is_some_and(is_codedeck_catalog_path);
    let mut removed_catalog_file = false;
    if !still_refs_codedeck_catalog && catalog_file.exists() {
        if std::fs::remove_file(&catalog_file).is_ok() {
            removed_catalog_file = true;
        }
    }

    // 5. Clean/restore `~/.codex/auth.json` ONLY when CodeDeck still owned config AND never touch official OAuth!
    if is_current_ours {
        let auth_path = codex_dir.join("auth.json");
        let cur_auth = read_optional_utf8_file(&auth_path)?.unwrap_or_default();
        if !codex_auth_has_official_login(&cur_auth) {
            if let Some(ref l) = ledger {
                if l.wrote_auth_apikey {
                    if l.prior_auth_exists {
                        if let Some(ref orig_auth) = l.prior_auth_json {
                            atomic_write(&auth_path, orig_auth)?;
                            restored_auth_json = true;
                        }
                    } else if auth_path.exists() {
                        let _ = std::fs::remove_file(&auth_path);
                        restored_auth_json = true;
                    }
                }
            } else if auth_path.exists() {
                if let Ok(Value::Object(mut obj)) = serde_json::from_str::<Value>(&cur_auth) {
                    if obj.get("auth_mode").and_then(Value::as_str) == Some("apikey") {
                        obj.remove("OPENAI_API_KEY");
                        obj.remove("auth_mode");
                        if obj.is_empty() {
                            let _ = std::fs::remove_file(&auth_path);
                        } else if let Ok(out) = serde_json::to_string_pretty(&Value::Object(obj)) {
                            atomic_write(&auth_path, &out)?;
                        }
                        restored_auth_json = true;
                    }
                }
            }
        }
    }

    clear_codex_takeover_state(db);

    let preserved_external_provider = if !is_current_ours {
        cur_provider_id
            .as_deref()
            .filter(|p| *p != "openai")
            .map(str::to_string)
    } else {
        None
    };

    let (action, summary) = if is_current_ours {
        (
            "restored_baseline".to_string(),
            "已解除 CodeDeck 接管并恢复 Codex 原生/接管前默认配置".to_string(),
        )
    } else if removed_catalog_ref || removed_catalog_file || !removed_providers.is_empty() {
        let ext_label = preserved_external_provider
            .as_deref()
            .unwrap_or("官方/默认");
        (
            "cleaned_residuals_only".to_string(),
            format!(
                "已清理 CodeDeck 残留模型目录与节点，完整保留当前外部服务商（{ext_label}）"
            ),
        )
    } else {
        (
            "already_clean".to_string(),
            "Codex 当前已无 CodeDeck 接管残留".to_string(),
        )
    };

    Ok(CodexReleaseResult {
        action,
        config_path: config_path_str,
        preserved_external_provider,
        removed_catalog_ref,
        removed_catalog_file,
        removed_providers,
        restored_auth_json,
        summary,
    })
}

#[cfg(test)]
fn build_codex_toml_config(
    existing: &str,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
) -> Result<String, String> {
    build_codex_toml_config_with_context(existing, base_url, api_key, model, false, &[])
}

#[cfg(test)]
fn build_generic_json_config(
    existing: &str,
    adapter: &AgentAdapterManifest,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
) -> Result<String, String> {
    build_generic_json_config_with_catalog(existing, adapter, base_url, api_key, model, &[])
}

fn build_generic_json_config_with_catalog(
    existing: &str,
    adapter: &AgentAdapterManifest,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
    catalog: &[crate::model_catalog::ModelCatalogEntry],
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
        let chosen_model = model.unwrap_or("glm-5.3");
        let bare = base_url.trim_end_matches('/').trim_end_matches("/v1");
        let provider_entry = obj.entry("provider").or_insert_with(|| json!({}));
        if !provider_entry.is_object() {
            *provider_entry = json!({});
        }
        let mut models_map = serde_json::Map::new();
        if !catalog.is_empty() {
            for entry in catalog {
                let disp = entry.display_name.as_deref().unwrap_or(entry.model.as_str());
                models_map.insert(entry.model.clone(), json!({ "name": disp }));
            }
        }
        if !models_map.contains_key(chosen_model) {
            models_map.insert(chosen_model.into(), json!({ "name": chosen_model }));
        }
        if catalog.is_empty() && !models_map.contains_key("claude-sonnet-5-5") {
            models_map.insert("claude-sonnet-5-5".into(), json!({ "name": "Claude Sonnet 5.5" }));
        }
        provider_entry.as_object_mut().unwrap().insert(
            "codedeck-66code".into(),
            json!({
                "name": "66code (CodeDeck)",
                "kind": "anthropic",
                "options": {
                    "apiKey": api_key,
                    "baseURL": bare
                },
                "enabled": true,
                "source": "custom",
                "models": models_map
            }),
        );
    } else if adapter.id == "opencode" {
        let chosen_model = model.unwrap_or("claude-sonnet-5-5");
        let provider_entry = obj.entry("provider").or_insert_with(|| json!({}));
        if !provider_entry.is_object() {
            *provider_entry = json!({});
        }
        let mut models_map = serde_json::Map::new();
        if !catalog.is_empty() {
            for entry in catalog {
                let disp = entry.display_name.as_deref().unwrap_or(entry.model.as_str());
                let mut inputs = vec!["text"];
                if entry.image_input {
                    inputs.push("image");
                }
                if entry.audio_input {
                    inputs.push("audio");
                }
                models_map.insert(
                    entry.model.clone(),
                    json!({
                        "name": disp,
                        "limit": { "context": entry.context_window, "output": 16384 },
                        "modalities": { "input": inputs, "output": ["text"] }
                    }),
                );
            }
        }
        if !models_map.contains_key(chosen_model) {
            models_map.insert(chosen_model.into(), json!({ "name": chosen_model }));
        }
        provider_entry.as_object_mut().unwrap().insert(
            "66code".into(),
            json!({
                "npm": "@ai-sdk/openai-compatible",
                "name": "66code (CodeDeck)",
                "options": {
                    "baseURL": base_url,
                    "apiKey": api_key
                },
                "models": models_map
            }),
        );
        obj.insert("model".into(), Value::String(format!("66code/{chosen_model}")));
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
    let lower = raw_body.to_ascii_lowercase();
    match status {
        400 if lower.contains("function_call_output")
            || lower.contains("call_id")
            || lower.contains("previous_response_id")
            || lower.contains("tool_search_output") =>
        {
            "会话历史存在缺失或无法配对 call_id 的工具输出，已停止自动重试。请点击「一键清理异常历史并重试」或「保留摘要新开会话」。".into()
        }
        400 | 404
            if lower.contains("model_not_found")
                || lower.contains("is not supported by any configured account")
                || lower.contains("unknown model") =>
        {
            format!("模型 `{model}` 不可用或大小写不匹配（{status}），已停止自动重试，请对齐 /v1/models 规范型号。")
        }
        400 if lower.contains("invalid_request_error") => {
            "请求参数校验失败（400），已停止自动重试。建议清理异常历史或保留摘要新开会话。".into()
        }
        401 => "密钥无效或已停用（401），请检查选中的 API Key".into(),
        403 if raw_body.contains("1010") => "触发 Cloudflare WAF 1010（缺 User-Agent），CodeDeck 代理会自动修复此问题".into(),
        403 => "余额不足或模型不在该 Key 白名单内（403）".into(),
        404 if raw_body.contains("/v1/v1") => "Base URL 误带了双 /v1，请使用 CodeDeck 一键修复".into(),
        503 => format!("上游 503：模型 `{model}` 可能不在当前货架（如旧名 gpt-5.5），请切换为 66code 模型广场在售型号"),
        _ => format!("请求未成功（HTTP {status}），请检查网络或配置后重试"),
    }
}

async fn download_official_binary(
    app: &tauri::AppHandle,
    db: &Database,
    agent_id: &str,
    download_url: &str,
    suggested_name: &str,
) -> Result<String, String> {
    use futures_util::StreamExt;
    let client = crate::system_settings::build_http_client(db, 300)?;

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

    let dl_dir = crate::system_settings::effective_installers_cache_dir(db);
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
    db: &Database,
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
        if let Ok(res) = download_official_binary(&app, db, agent_id, dl_url, &suggested).await {
            return Ok(res);
        }
    }

    // 2. GitHub Releases direct binary resolver (ZCode Desktop, Goose, etc.) when no shell command or GUI app
    if adapter.install.kind == "github-release" && adapter.tier == "tier2-gui" {
        if let Some(ref repo) = adapter.install.repo {
            if let Some((name, dl_url)) = resolve_github_release_asset(repo).await {
                if let Ok(res) = download_official_binary(&app, db, agent_id, &dl_url, &name).await {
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
            if let Ok(res) = download_official_binary(&app, db, agent_id, &dl_url, &name).await {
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

    #[test]
    fn v017_msix_matcher_skips_runtime_packages_and_detects_broken_cmd_shim() {
        let start_apps = vec![
            (
                "ChatGPT".to_string(),
                "OpenAI.Codex_2p2nqsd0c76g0!App".to_string(),
            ),
            (
                "OpenAI Codex Runtime".to_string(),
                "OpenAI.CodexPrimaryRuntime.v26-1221-1159-0_3k8sg7r9htsxt!App".to_string(),
            ),
            (
                "Claude".to_string(),
                "Claude_pzs8sxrjxfjjc!Claude".to_string(),
            ),
            (
                "Antigravity".to_string(),
                "electron.app.Antigravity".to_string(),
            ),
        ];

        assert_eq!(
            match_launchable_msix_start_app(&start_apps, "OpenAI.Codex_").as_deref(),
            Some("startapp:OpenAI.Codex_2p2nqsd0c76g0!App")
        );
        assert_eq!(
            match_launchable_msix_start_app(&start_apps, "OpenAI.Codex").as_deref(),
            Some("startapp:OpenAI.Codex_2p2nqsd0c76g0!App")
        );
        assert_eq!(
            match_launchable_msix_start_app(&start_apps, "Claude_").as_deref(),
            Some("startapp:Claude_pzs8sxrjxfjjc!Claude")
        );
        assert!(match_launchable_msix_start_app(&start_apps, "NonExistent.Pkg_").is_none());

        let dir = tempdir().unwrap();
        let broken = dir.path().join("dsh.cmd");
        std::fs::write(
            &broken,
            "@echo off\r\ncall \"Z:\\nonexistent_codedeck_dir\\bin\\dsh.cmd\" %*\r\n",
        )
        .unwrap();
        assert!(is_broken_cmd_shim(&broken));

        let real_target = dir.path().join("real.cmd");
        std::fs::write(&real_target, "@echo off\r\necho ok\r\n").unwrap();
        let valid = dir.path().join("ok.cmd");
        std::fs::write(
            &valid,
            format!("@echo off\r\ncall \"{}\" %*\r\n", real_target.display()),
        )
        .unwrap();
        assert!(!is_broken_cmd_shim(&valid));
    }

    #[test]
    fn v017_appx_manifest_parser_extracts_chatgpt_and_skips_runtime_and_helpers() {
        let codex_xml = r#"
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10">
  <Identity Name="OpenAI.Codex" Publisher="CN=OpenAI" Version="26.1218.6710.0" />
  <Applications>
    <Application Id="App" Executable="app/ChatGPT.exe">
      <uap:VisualElements DisplayName="ChatGPT" />
    </Application>
    <Application Id="CodexChromeNativeHost" Executable="app\extension-host.exe">
      <uap:VisualElements DisplayName="ChatGPT Chrome native host" />
    </Application>
    <Application Id="CodexCoreCommandRunner" Executable="app/codex-command-runner.exe">
      <uap:VisualElements DisplayName="ChatGPT Core command runner" />
    </Application>
  </Applications>
</Package>"#;
        let parsed = parse_appx_manifest_apps("OpenAI.Codex_26.1218.6710.0_x64__2p2nqsd0c76g0", codex_xml);
        assert_eq!(
            parsed,
            vec![("ChatGPT".to_string(), "OpenAI.Codex_2p2nqsd0c76g0!App".to_string())]
        );
        // Runtime package must yield nothing
        assert!(parse_appx_manifest_apps(
            "OpenAI.CodexPrimaryRuntime.v26-1221-1159-0_26.1221.1159.0_x64__3k8sg7r9htsxt",
            codex_xml
        )
        .is_empty());
        // ShareTarget auxiliary package must yield nothing
        assert!(parse_appx_manifest_apps("WorkBuddyShareTarget_5.11.3.0_neutral__fv0hcek9q9tbw", codex_xml).is_empty());
    }

    #[test]
    fn v017_live_detection_audit_never_resolves_runtime_msix_or_gui_cmd() {
        let t0 = std::time::Instant::now();
        let dir = tempdir().unwrap();
        let db = Database::open_at(&dir.path().join("audit.sqlite")).unwrap();
        let detected = detect_all_agents_cached(&db, true);
        let elapsed_ms = t0.elapsed().as_millis();
        println!("[AUDIT] detect_all_agents_cached(force=true) finished in {elapsed_ms} ms");
        for d in &detected {
            if d.installed {
                let exe = d.executable_path.as_deref().unwrap_or("");
                println!("[DETECTED] {:<16} ({:<10}) ver={:?} => {}", d.adapter.id, d.adapter.tier, d.version, exe);
                assert!(
                    !exe.to_ascii_lowercase().contains("primaryruntime"),
                    "{} resolved to runtime package: {}",
                    d.adapter.id,
                    exe
                );
                assert!(
                    !exe.starts_with("msix:"),
                    "{} returned raw unverified msix: prefix: {}",
                    d.adapter.id,
                    exe
                );
                if d.adapter.tier == "tier2-gui" {
                    assert!(
                        !exe.to_ascii_lowercase().ends_with(".cmd"),
                        "GUI app {} resolved to .cmd shim: {}",
                        d.adapter.id,
                        exe
                    );
                }
            }
        }
        assert!(
            elapsed_ms < 5000,
            "Cold detection took {elapsed_ms}ms (expected < 5000ms)!"
        );
    }

    #[test]
    fn v017_cc_switch_and_cockpit_auto_config_writers_and_vscdb_rollback() {
        // 1. Claude onboarding bypass + approved key suffix
        let onboarding = build_claude_onboarding_json(r#"{"userID":"u1"}"#, "sk-66code-1234567890abcdefghij").unwrap();
        let ob_val: Value = serde_json::from_str(&onboarding).unwrap();
        assert_eq!(ob_val["userID"], "u1");
        assert_eq!(ob_val["hasCompletedOnboarding"], true);
        let approved = ob_val["customApiKeyResponses"]["approved"].as_array().unwrap();
        assert_eq!(approved[0].as_str(), Some("1234567890abcdefghij"));

        // 2. Codex auth.json
        let codex_auth = build_codex_auth_json("", "sk-66code-codex").unwrap();
        let ca_val: Value = serde_json::from_str(&codex_auth).unwrap();
        assert_eq!(ca_val["OPENAI_API_KEY"], "sk-66code-codex");
        assert_eq!(ca_val["auth_mode"], "apikey");

        // 3. OpenCode auth.json + default model
        let oc_auth = build_opencode_auth_json("", "sk-66code-oc").unwrap();
        let oa_val: Value = serde_json::from_str(&oc_auth).unwrap();
        assert_eq!(oa_val["66code"]["key"], "sk-66code-oc");
        let list = load_all_adapters();
        let oc = list.iter().find(|a| a.id == "opencode").unwrap();
        let oc_cfg = build_generic_json_config("{}", oc, "https://api.66code.cc/v1", "sk-66code-oc", Some("claude-sonnet-5-5")).unwrap();
        let oc_val: Value = serde_json::from_str(&oc_cfg).unwrap();
        assert_eq!(oc_val["model"], "66code/claude-sonnet-5-5");

        // 4. ZCode v2 real provider schema
        let zc = list.iter().find(|a| a.id == "zcode-desktop").unwrap();
        let zc_cfg = build_generic_json_config(r#"{"provider":{"existing":{"enabled":false}}}"#, zc, "https://api.66code.cc/v1", "sk-66code-zc", Some("glm-5.3")).unwrap();
        let zc_val: Value = serde_json::from_str(&zc_cfg).unwrap();
        assert_eq!(zc_val["provider"]["existing"]["enabled"], false);
        assert_eq!(zc_val["provider"]["codedeck-66code"]["options"]["baseURL"], "https://api.66code.cc");
        assert_eq!(zc_val["provider"]["codedeck-66code"]["options"]["apiKey"], "sk-66code-zc");

        // 5. Cursor state.vscdb write + lossless rollback
        let dir = tempdir().unwrap();
        let db = Database::open_at(&dir.path().join("app.sqlite")).unwrap();
        let vscdb = dir.path().join("state.vscdb");
        {
            let conn = rusqlite::Connection::open(&vscdb).unwrap();
            conn.execute("CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)", []).unwrap();
            conn.execute(
                "INSERT INTO ItemTable (key, value) VALUES (?1, ?2)",
                rusqlite::params![CURSOR_APP_USER_KEY, r#"{"openAIBaseUrl":null,"useOpenAIKey":false,"keep":42}"#],
            ).unwrap();
        }
        let res = apply_cursor_vscdb_config_at(
            &db,
            "cursor-ide",
            &vscdb,
            "https://api.66code.cc/v1",
            "sk-66code-cursor",
            Some("claude-sonnet-5-5".into()),
            "test-cursor",
        ).unwrap();
        {
            let conn = rusqlite::Connection::open(&vscdb).unwrap();
            let val: String = conn.query_row("SELECT value FROM ItemTable WHERE key = ?1", [CURSOR_APP_USER_KEY], |r| r.get(0)).unwrap();
            let parsed: Value = serde_json::from_str(&val).unwrap();
            assert_eq!(parsed["openAIBaseUrl"], "https://api.66code.cc/v1");
            assert_eq!(parsed["useOpenAIKey"], true);
            assert_eq!(parsed["keep"], 42);
            let k: String = conn.query_row("SELECT value FROM ItemTable WHERE key = ?1", [CURSOR_OPENAI_KEY_ROW], |r| r.get(0)).unwrap();
            assert_eq!(k, "sk-66code-cursor");
        }
        // Rollback must restore exact original values & delete newly added openAIKey row
        restore_config_snapshot(&db, &res.snapshot.id).unwrap();
        {
            let conn = rusqlite::Connection::open(&vscdb).unwrap();
            let val: String = conn.query_row("SELECT value FROM ItemTable WHERE key = ?1", [CURSOR_APP_USER_KEY], |r| r.get(0)).unwrap();
            assert_eq!(val, r#"{"openAIBaseUrl":null,"useOpenAIKey":false,"keep":42}"#);
            let k_res: Result<String, _> = conn.query_row("SELECT value FROM ItemTable WHERE key = ?1", [CURSOR_OPENAI_KEY_ROW], |r| r.get(0));
            assert!(k_res.is_err());
        }
    }

    #[test]
    fn v018_dsh_real_cordis_patch_and_credentials_yaml() {
        // 1. Empty [] cordis.patch.yml (fresh or reset DeepSeek Harness Desktop)
        let empty_patch = "# Your patch layer\n[]\n";
        let out = build_dsh_cordis_patch_yml(empty_patch, "https://api.66code.cc/v1", Some("deepseek-v4.1-flash"));
        assert!(!out.lines().any(|l| l.trim() == "[]"), "must remove bare []");
        assert!(out.contains("- id: ui-settings-account"));
        assert!(out.contains("completion: completed"));
        assert!(out.contains("- id: llm-pi-ai"));
        assert!(out.contains("apiKeyEnv: CODE66_API_KEY"));
        assert!(out.contains("baseURL: \"https://api.66code.cc/v1\""));
        assert!(out.contains("- id: agent-default-model"));
        assert!(out.contains("provider: code66"));

        // Idempotent re-apply must NOT duplicate managed blocks
        let out2 = build_dsh_cordis_patch_yml(&out, "https://api.66code.cc/v1", Some("claude-sonnet-5-5"));
        assert_eq!(out2.matches(DSH_MANAGED_START).count(), 1);
        assert!(out2.contains("model: \"claude-sonnet-5-5\""));

        // 2. Existing custom plugins preserved + credentials.yaml preserves unrelated refs
        let existing_creds = "version: 1\nrefs:\n  OTHER_API_KEY: \"keep-me\"\n  CODE66_API_KEY: \"old\"\n";
        let creds_out = build_dsh_credentials_yaml(existing_creds, "sk-new-66code");
        assert!(creds_out.contains("CODE66_API_KEY: \"sk-new-66code\""));
        assert!(creds_out.contains("DEEPSEEK_API_KEY: \"sk-new-66code\""));
        assert!(creds_out.contains("OTHER_API_KEY: \"keep-me\""));
        assert!(!creds_out.contains("\"old\""));
    }

    #[test]
    fn v0110_codex_cc_switch_mit_no_env_key_preserves_oauth_and_bridges_history_providers() {
        // 1. Create a realistic Codex dir with state_5.sqlite containing historical threads
        let dir = tempdir().unwrap();
        let state_db = dir.path().join("state_5.sqlite");
        {
            let conn = rusqlite::Connection::open(&state_db).unwrap();
            conn.execute(
                "CREATE TABLE threads (id TEXT PRIMARY KEY, model_provider TEXT)",
                [],
            )
            .unwrap();
            for (id, prov) in [
                ("t1", "codex_local_access"),
                ("t2", "rkshadow"),
                ("t3", "shep_api"),
                ("t4", "openai"),
                ("t5", "codedeck_66"),
                ("t6", "custom"),
            ] {
                conn.execute(
                    "INSERT INTO threads (id, model_provider) VALUES (?1, ?2)",
                    rusqlite::params![id, prov],
                )
                .unwrap();
            }
        }
        let hist = discover_codex_history_provider_ids(dir.path());
        assert_eq!(
            hist,
            vec!["codedeck_66", "codex_local_access", "rkshadow", "shep_api"]
        );

        // 2. Existing config with broken v0.1.9 codedeck_66 (had env_key) + user's own custom provider
        let existing_toml = r#"
model = "gpt-6.3-astra"
model_provider = "codedeck_66"

[model_providers.codedeck_66]
name = "CodeDeck (66code)"
base_url = "https://api.66code.cc/v1"
env_key = "OPENAI_API_KEY"
requires_openai_auth = true
wire_api = "responses"

[model_providers.shep_api]
name = "My Own Shep"
base_url = "https://my-own.example/v1"
experimental_bearer_token = "sk-keep-mine"
wire_api = "responses"
"#;

        // 2a. Without official OAuth login on disk -> NO env_key, NO requires_openai_auth
        let out_no_oauth = build_codex_toml_config_with_context(
            existing_toml,
            "https://api.66code.cc/v1",
            "sk-66code-live",
            Some("gpt-6.1-sol"),
            false,
            &hist,
        )
        .unwrap();
        let parsed: toml::Table = toml::from_str(&out_no_oauth).unwrap();
        assert_eq!(parsed["model_provider"].as_str(), Some("custom"));
        assert!(!out_no_oauth.contains("env_key"), "MUST NEVER write env_key!");

        let providers = parsed["model_providers"].as_table().unwrap();
        // Primary `custom`
        let custom = providers["custom"].as_table().unwrap();
        assert_eq!(custom["experimental_bearer_token"].as_str(), Some("sk-66code-live"));
        assert!(custom.get("env_key").is_none());
        assert!(custom.get("requires_openai_auth").is_none());

        // Legacy `codedeck_66` auto-healed (env_key removed!)
        let legacy = providers["codedeck_66"].as_table().unwrap();
        assert!(legacy.get("env_key").is_none());
        assert_eq!(legacy["experimental_bearer_token"].as_str(), Some("sk-66code-live"));

        // Historical `codex_local_access`, `rkshadow`, and `shep_api` are ALL bridged during active
        // takeover so old conversations route to the newly selected key (never stale endpoints!),
        // while `prepare_codex_takeover_state` backs up `shep_api` for verbatim restoration on exit!
        let local_acc = providers["codex_local_access"].as_table().unwrap();
        assert_eq!(local_acc["base_url"].as_str(), Some("https://api.66code.cc/v1"));
        assert_eq!(local_acc["experimental_bearer_token"].as_str(), Some("sk-66code-live"));
        assert!(local_acc.get("env_key").is_none());
        assert!(providers.contains_key("rkshadow"));

        let bridged_shep = providers["shep_api"].as_table().unwrap();
        assert_eq!(bridged_shep["name"].as_str(), Some("CodeDeck Bridge (shep_api)"));
        assert_eq!(bridged_shep["base_url"].as_str(), Some("https://api.66code.cc/v1"));
        assert_eq!(bridged_shep["experimental_bearer_token"].as_str(), Some("sk-66code-live"));

        // 2b. With official ChatGPT OAuth login in auth.json -> preserve OAuth tokens & set requires_openai_auth = true
        let oauth_auth = r#"{"auth_mode":"chatgpt","tokens":{"access_token":"eyJ-real","refresh_token":"rt-real"}}"#;
        assert!(codex_auth_has_official_login(oauth_auth));
        assert!(!codex_auth_has_official_login(r#"{"OPENAI_API_KEY":"sk-only","auth_mode":"apikey"}"#));
        let preserved_auth = build_codex_auth_json(oauth_auth, "sk-66code-live").unwrap();
        assert_eq!(preserved_auth, oauth_auth, "MUST preserve existing ChatGPT OAuth tokens!");

        let out_with_oauth = build_codex_toml_config_with_context(
            existing_toml,
            "https://api.66code.cc/v1",
            "sk-66code-live",
            Some("gpt-6.1-sol"),
            true,
            &hist,
        )
        .unwrap();
        let parsed_oauth: toml::Table = toml::from_str(&out_with_oauth).unwrap();
        assert_eq!(
            parsed_oauth["model_providers"]["custom"]["requires_openai_auth"].as_bool(),
            Some(true)
        );
    }

    #[test]
    fn v0116_codex_desktop_enables_max_reasoning_effort_in_sqlite_and_json() {
        // 1. Pure merge logic
        assert_eq!(
            merge_codex_enabled_reasoning_efforts(None),
            r#"["low","medium","high","xhigh","max","ultra","persistent"]"#
        );
        assert_eq!(
            merge_codex_enabled_reasoning_efforts(Some(
                r#"["minimal","low","medium","high","xhigh","ultra","persistent"]"#
            )),
            r#"["minimal","low","medium","high","xhigh","max","ultra","persistent"]"#
        );
        // Idempotent when max is already enabled
        assert_eq!(
            merge_codex_enabled_reasoning_efforts(Some(
                r#"["low","medium","high","xhigh","max","ultra"]"#
            )),
            r#"["low","medium","high","xhigh","max","ultra"]"#
        );

        // 2. Modern Codex Desktop `.codex-global-state.sqlite`
        let dir = tempdir().unwrap();
        let sq_path = dir.path().join(".codex-global-state.sqlite");
        {
            let conn = rusqlite::Connection::open(&sq_path).unwrap();
            conn.execute(
                "CREATE TABLE settings (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (scope, key)) WITHOUT ROWID",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO settings VALUES ('global', 'electron-renderer-content-owner', '\"signed-out\"')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO settings VALUES ('electron-owner-atoms:user-123', 'composer-auto-context-enabled', 'false')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO settings VALUES ('atom', 'enabled-reasoning-efforts', '[\"low\",\"high\",\"xhigh\",\"ultra\"]')",
                [],
            )
            .unwrap();
        }
        assert!(ensure_codex_desktop_max_reasoning_effort(dir.path()).unwrap());
        // Second call is a no-op (idempotent)
        assert!(!ensure_codex_desktop_max_reasoning_effort(dir.path()).unwrap());
        {
            let conn = rusqlite::Connection::open(&sq_path).unwrap();
            let v_signed_out: String = conn
                .query_row(
                    "SELECT value FROM settings WHERE scope = 'electron-owner-atoms:signed-out' AND key = 'enabled-reasoning-efforts'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(
                v_signed_out,
                r#"["low","medium","high","xhigh","max","ultra","persistent"]"#
            );
            let v_user: String = conn
                .query_row(
                    "SELECT value FROM settings WHERE scope = 'electron-owner-atoms:user-123' AND key = 'enabled-reasoning-efforts'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(
                v_user,
                r#"["low","medium","high","xhigh","max","ultra","persistent"]"#
            );
            let v_atom: String = conn
                .query_row(
                    "SELECT value FROM settings WHERE scope = 'atom' AND key = 'enabled-reasoning-efforts'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(v_atom, r#"["low","high","xhigh","max","ultra"]"#);
        }

        // 3. Legacy `.codex-global-state.json` fallback when sqlite doesn't exist
        let legacy_dir = tempdir().unwrap();
        let json_path = legacy_dir.path().join(".codex-global-state.json");
        std::fs::write(
            &json_path,
            r#"{"electron-renderer-content-owner":"signed-out","electron-persisted-atom-state":{"keep":true}}"#,
        )
        .unwrap();
        assert!(ensure_codex_desktop_max_reasoning_effort(legacy_dir.path()).unwrap());
        assert!(!ensure_codex_desktop_max_reasoning_effort(legacy_dir.path()).unwrap());
        let parsed: Value =
            serde_json::from_str(&std::fs::read_to_string(&json_path).unwrap()).unwrap();
        assert_eq!(parsed["electron-persisted-atom-state"]["keep"], true);
        let arr = parsed["electron-persisted-atom-state"]["enabled-reasoning-efforts"]
            .as_array()
            .unwrap();
        assert!(arr.iter().any(|v| v.as_str() == Some("max")));

        // 4. `config.toml` `[desktop]` section also persists `enabled-reasoning-efforts` with `"max"`
        let toml_out = build_codex_toml_config_full(
            "[desktop]\nmigratedFollowUpQueueToSteer = true\n",
            "https://api.66code.cc/v1",
            "sk-66code-live",
            Some("gpt-6.3-astra"),
            false,
            &[],
            Some(r"C:\Users\Pice\.codex\codedeck-model-catalog.json"),
            Some("high"),
            true,
        )
        .unwrap();
        let parsed_toml: toml::Table = toml::from_str(&toml_out).unwrap();
        let desktop = parsed_toml["desktop"].as_table().unwrap();
        assert_eq!(desktop["migratedFollowUpQueueToSteer"].as_bool(), Some(true));
        let effs: Vec<&str> = desktop["enabled-reasoning-efforts"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(
            effs,
            vec!["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]
        );
    }

    #[test]
    fn codex_takeover_release_restores_native_official_and_preserves_oauth() {
        let dir = tempdir().unwrap();
        let db = Database::open_at(&dir.path().join("test.db")).unwrap();
        let codex_dir = dir.path().join(".codex");
        std::fs::create_dir_all(&codex_dir).unwrap();

        let official_auth = r#"{"tokens":{"access_token":"oauth-live-token","refresh_token":"oauth-refresh"}}"#;
        std::fs::write(codex_dir.join("auth.json"), official_auth).unwrap();
        let orig_cfg = "[desktop]\nmigratedFollowUpQueueToSteer = true\n";
        std::fs::write(codex_dir.join("config.toml"), orig_cfg).unwrap();

        let catalog_path = codex_dir.join(crate::model_catalog::CODEDECK_CODEX_CATALOG_FILENAME);
        let catalog_path_str = catalog_path.to_string_lossy().to_string();
        let next_toml = build_codex_toml_config_full(
            orig_cfg,
            "https://api.66code.cc/v1",
            "sk-66code-test",
            Some("gpt-6.3-astra-lite"),
            true,
            &[],
            Some(&catalog_path_str),
            Some("ultra"),
            true,
        )
        .unwrap();
        let state = prepare_codex_takeover_state(
            &db,
            orig_cfg,
            official_auth,
            true,
            true,
            &next_toml,
            "https://api.66code.cc/v1",
        );
        std::fs::write(codex_dir.join("config.toml"), &next_toml).unwrap();
        std::fs::write(&catalog_path, r#"{"models":[]}"#).unwrap();
        save_codex_takeover_state(&db, &state);

        let status = inspect_codex_config_ownership_at(&db, &codex_dir);
        assert_eq!(status.ownership, "codedeck");
        assert!(status.has_codedeck_catalog_ref);
        assert!(status.has_takeover_baseline);
        assert!(!status.external_change_detected);

        let released = release_codex_takeover_at(&db, &codex_dir, false).unwrap();
        assert_eq!(released.action, "restored_baseline");
        assert!(released.removed_catalog_ref);
        assert!(released.removed_catalog_file);
        assert!(!catalog_path.exists());
        assert!(!released.restored_auth_json);
        assert_eq!(std::fs::read_to_string(codex_dir.join("auth.json")).unwrap(), official_auth);

        let after: toml::Table =
            toml::from_str(&std::fs::read_to_string(codex_dir.join("config.toml")).unwrap())
                .unwrap();
        assert!(after.get("model_provider").is_none());
        assert!(after.get("model").is_none());
        assert!(after.get("model_catalog_json").is_none());
        assert!(after.get("model_reasoning_effort").is_none());
        assert!(after.get("model_providers").is_none());
        assert_eq!(
            after["desktop"]["migratedFollowUpQueueToSteer"].as_bool(),
            Some(true)
        );

        // Idempotent second release
        let second = release_codex_takeover_at(&db, &codex_dir, false).unwrap();
        assert_eq!(second.action, "already_clean");
    }

    #[test]
    fn codex_external_cockpit_switch_cleans_only_codedeck_residuals_without_clobbering() {
        let dir = tempdir().unwrap();
        let db = Database::open_at(&dir.path().join("test.db")).unwrap();
        let codex_dir = dir.path().join(".codex");
        std::fs::create_dir_all(&codex_dir).unwrap();

        let catalog_path = codex_dir.join(crate::model_catalog::CODEDECK_CODEX_CATALOG_FILENAME);
        let catalog_path_str = catalog_path.to_string_lossy().to_string();

        // 1. CodeDeck writes config with catalog + bridge providers
        let cd_toml = build_codex_toml_config_full(
            "",
            "https://api.66code.cc/v1",
            "sk-66code-test",
            Some("gpt-6.3-astra"),
            false,
            &["rkshadow".into(), "shep_api".into(), "codedeck_66".into()],
            Some(&catalog_path_str),
            Some("ultra"),
            false,
        )
        .unwrap();
        let state = prepare_codex_takeover_state(
            &db,
            "",
            "",
            false,
            false,
            &cd_toml,
            "https://api.66code.cc/v1",
        );
        std::fs::write(codex_dir.join("config.toml"), &cd_toml).unwrap();
        std::fs::write(&catalog_path, r#"{"models":[{"slug":"gpt-6.3-astra"}]}"#).unwrap();
        save_codex_takeover_state(&db, &state);

        // 2. Cockpit switches `model_provider` to `codex_local_access` (`sub.xiiqtg.vip`)
        //    WITHOUT touching `model_catalog_json` (exact bug scenario!)
        let mut tbl: toml::Table = toml::from_str(&cd_toml).unwrap();
        tbl.insert("model_provider".into(), toml::Value::String("codex_local_access".into()));
        tbl.insert("model".into(), toml::Value::String("gpt-6.2-sol".into()));
        let mut cockpit_p = toml::Table::new();
        cockpit_p.insert("name".into(), toml::Value::String("sub.xiiqtg.vip".into()));
        cockpit_p.insert("base_url".into(), toml::Value::String("https://sub.xiiqtg.vip".into()));
        cockpit_p.insert("experimental_bearer_token".into(), toml::Value::String("sk-cockpit".into()));
        tbl["model_providers"]
            .as_table_mut()
            .unwrap()
            .insert("codex_local_access".into(), toml::Value::Table(cockpit_p));
        std::fs::write(codex_dir.join("config.toml"), toml::to_string_pretty(&tbl).unwrap()).unwrap();

        // 3. Ownership inspector detects external switch + stale CodeDeck catalog
        let status = inspect_codex_config_ownership_at(&db, &codex_dir);
        assert_eq!(status.ownership, "external");
        assert_eq!(status.current_provider_id.as_deref(), Some("codex_local_access"));
        assert_eq!(status.current_base_url.as_deref(), Some("https://sub.xiiqtg.vip"));
        assert!(status.has_codedeck_catalog_ref);
        assert!(status.external_change_detected);
        assert!(status.codedeck_residual_providers.contains(&"custom".to_string()));
        assert!(status.codedeck_residual_providers.contains(&"rkshadow".to_string()));

        // 4. Even with `only_if_external = true`, CodeDeck sweeps stale catalog & CodeDeck bridges
        //    while preserving Cockpit's `codex_local_access` 100% untouched!
        let released = release_codex_takeover_at(&db, &codex_dir, true).unwrap();
        assert_eq!(released.action, "cleaned_residuals_only");
        assert_eq!(released.preserved_external_provider.as_deref(), Some("codex_local_access"));
        assert!(released.removed_catalog_ref);
        assert!(released.removed_catalog_file);
        assert!(!catalog_path.exists());

        let after: toml::Table =
            toml::from_str(&std::fs::read_to_string(codex_dir.join("config.toml")).unwrap())
                .unwrap();
        assert_eq!(after["model_provider"].as_str(), Some("codex_local_access"));
        assert_eq!(after["model"].as_str(), Some("gpt-6.2-sol"));
        assert!(after.get("model_catalog_json").is_none());
        let providers = after["model_providers"].as_table().unwrap();
        assert!(providers.contains_key("codex_local_access"));
        assert_eq!(
            providers["codex_local_access"]["base_url"].as_str(),
            Some("https://sub.xiiqtg.vip")
        );
        assert!(!providers.contains_key("custom"));
        assert!(!providers.contains_key("codedeck_66"));
        assert!(!providers.contains_key("rkshadow"));
        assert!(!providers.contains_key("shep_api"));
    }

    #[test]
    fn codex_alternating_cockpit_to_codedeck_repeated_apply_restores_cockpit_and_cc_switch() {
        let dir = tempdir().unwrap();
        let db = Database::open_at(&dir.path().join("test.db")).unwrap();
        let codex_dir = dir.path().join(".codex");
        std::fs::create_dir_all(&codex_dir).unwrap();

        // Part A: Cockpit -> CodeDeck (applied twice) -> Exit restores exact Cockpit baseline
        let cockpit_toml = r#"
model = "gpt-6.2-sol"
model_provider = "codex_local_access"
model_catalog_json = 'C:\Users\Pice\.codex\cockpit-catalog.json'
model_reasoning_effort = "high"

[model_providers.codex_local_access]
name = "sub.xiiqtg.vip"
base_url = "https://sub.xiiqtg.vip"
experimental_bearer_token = "sk-cockpit"
wire_api = "responses"
"#;
        std::fs::write(codex_dir.join("config.toml"), cockpit_toml).unwrap();
        let cd_cat = codex_dir.join(crate::model_catalog::CODEDECK_CODEX_CATALOG_FILENAME);
        let cd_cat_str = cd_cat.to_string_lossy().to_string();

        // First CodeDeck apply captures Cockpit baseline
        let apply1 = build_codex_toml_config_full(
            cockpit_toml,
            "https://api.66code.cc/v1",
            "sk-66-1",
            Some("gpt-6.3-astra"),
            false,
            &[],
            Some(&cd_cat_str),
            Some("ultra"),
            false,
        )
        .unwrap();
        let st1 = prepare_codex_takeover_state(
            &db,
            cockpit_toml,
            "",
            false,
            false,
            &apply1,
            "https://api.66code.cc/v1",
        );
        save_codex_takeover_state(&db, &st1);
        std::fs::write(codex_dir.join("config.toml"), &apply1).unwrap();
        std::fs::write(codex_dir.join("auth.json"), build_codex_auth_json("", "sk-66-1").unwrap()).unwrap();
        std::fs::write(&cd_cat, "{}").unwrap();

        // Second CodeDeck apply MUST keep original Cockpit baseline (not overwrite with CodeDeck!)
        let apply2 = build_codex_toml_config_full(
            &apply1,
            "https://api.66code.cc/v1",
            "sk-66-2",
            Some("gpt-6.3-astra-lite"),
            false,
            &[],
            Some(&cd_cat_str),
            Some("max"),
            false,
        )
        .unwrap();
        let st2 = prepare_codex_takeover_state(
            &db,
            &apply1,
            &std::fs::read_to_string(codex_dir.join("auth.json")).unwrap(),
            true,
            false,
            &apply2,
            "https://api.66code.cc/v1",
        );
        assert_eq!(st2.had_model_provider.as_deref(), Some("codex_local_access"));
        assert_eq!(st2.had_model.as_deref(), Some("gpt-6.2-sol"));
        assert!(!st2.prior_auth_exists);
        save_codex_takeover_state(&db, &st2);
        std::fs::write(codex_dir.join("config.toml"), &apply2).unwrap();

        // Exit with restore_codex_on_exit = false (only_if_external = true) preserves active CodeDeck
        let keep = release_codex_takeover_at(&db, &codex_dir, true).unwrap();
        assert_eq!(keep.action, "already_clean");

        // Exit with restore_codex_on_exit = true restores Cockpit baseline + removes synthetic auth.json
        let restored = release_codex_takeover_at(&db, &codex_dir, false).unwrap();
        assert_eq!(restored.action, "restored_baseline");
        assert!(restored.restored_auth_json);
        assert!(!codex_dir.join("auth.json").exists());
        assert!(!cd_cat.exists());
        let after: toml::Table =
            toml::from_str(&std::fs::read_to_string(codex_dir.join("config.toml")).unwrap())
                .unwrap();
        assert_eq!(after["model_provider"].as_str(), Some("codex_local_access"));
        assert_eq!(after["model"].as_str(), Some("gpt-6.2-sol"));
        assert_eq!(
            after["model_catalog_json"].as_str(),
            Some(r"C:\Users\Pice\.codex\cockpit-catalog.json")
        );
        assert_eq!(after["model_reasoning_effort"].as_str(), Some("high"));
        assert!(!after["model_providers"].as_table().unwrap().contains_key("custom"));

        // Part B: CC Switch custom provider -> CodeDeck -> Exit restores CC Switch `[model_providers.custom]`
        let ccswitch_toml = r#"
model = "gpt-6.1-sol"
model_provider = "custom"

[model_providers.custom]
name = "CCSwitch Relay"
base_url = "https://ccswitch.example/v1"
experimental_bearer_token = "sk-ccswitch"
wire_api = "responses"
"#;
        std::fs::write(codex_dir.join("config.toml"), ccswitch_toml).unwrap();
        let cd_over_cc = build_codex_toml_config_full(
            ccswitch_toml,
            "https://api.66code.cc/v1",
            "sk-66-3",
            Some("gpt-6.3-astra"),
            false,
            &[],
            Some(&cd_cat_str),
            Some("high"),
            false,
        )
        .unwrap();
        let st_cc = prepare_codex_takeover_state(
            &db,
            ccswitch_toml,
            "",
            false,
            false,
            &cd_over_cc,
            "https://api.66code.cc/v1",
        );
        assert!(st_cc.had_custom_provider_toml.is_some());
        save_codex_takeover_state(&db, &st_cc);
        std::fs::write(codex_dir.join("config.toml"), &cd_over_cc).unwrap();

        let rel_cc = release_codex_takeover_at(&db, &codex_dir, false).unwrap();
        assert_eq!(rel_cc.action, "restored_baseline");
        let after_cc: toml::Table =
            toml::from_str(&std::fs::read_to_string(codex_dir.join("config.toml")).unwrap())
                .unwrap();
        assert_eq!(after_cc["model_provider"].as_str(), Some("custom"));
        assert_eq!(after_cc["model"].as_str(), Some("gpt-6.1-sol"));
        assert!(after_cc.get("model_catalog_json").is_none());
        let custom_tbl = after_cc["model_providers"]["custom"].as_table().unwrap();
        assert_eq!(custom_tbl["name"].as_str(), Some("CCSwitch Relay"));
        assert_eq!(custom_tbl["base_url"].as_str(), Some("https://ccswitch.example/v1"));
    }

    #[test]
    fn codex_bridged_cockpit_thread_routes_to_66code_and_restores_xiiqtg_on_exit() {
        let dir = tempdir().unwrap();
        let db = Database::open_at(&dir.path().join("bridge_test.db")).unwrap();
        let codex_dir = dir.path().join(".codex");
        std::fs::create_dir_all(&codex_dir).unwrap();

        let cockpit_toml = r#"
model = "gpt-6.3-astra"
model_provider = "codex_local_access"

[model_providers.codex_local_access]
base_url = "https://sub.xiiqtg.vip"
experimental_bearer_token = "sk-cockpit-orig"
name = "sub.xiiqtg.vip"
requires_openai_auth = false
supports_websockets = false
wire_api = "responses"

[model_providers.codex_local_access.http_headers]
x-openai-actor-authorization = "cockpit-tools"
"#;
        std::fs::write(codex_dir.join("config.toml"), cockpit_toml).unwrap();
        let hist = vec!["codex_local_access".to_string(), "rkshadow".to_string()];
        let cat_path = codex_dir.join(crate::model_catalog::CODEDECK_CODEX_CATALOG_FILENAME);
        let cat_str = cat_path.to_string_lossy().to_string();

        // 1. CodeDeck applies 66code key #1: bridges `codex_local_access` AND backs up original xiiqtg!
        let apply1 = build_codex_toml_config_full(
            cockpit_toml,
            "https://api.66code.cc/v1",
            "sk-66code-key-1",
            Some("gpt-6.3-astra"),
            false,
            &hist,
            Some(&cat_str),
            Some("ultra"),
            false,
        )
        .unwrap();
        let st1 = prepare_codex_takeover_state(
            &db,
            cockpit_toml,
            "",
            false,
            false,
            &apply1,
            "https://api.66code.cc/v1",
        );
        assert!(st1.had_bridged_providers_toml.contains_key("codex_local_access"));
        save_codex_takeover_state(&db, &st1);
        std::fs::write(codex_dir.join("config.toml"), &apply1).unwrap();
        std::fs::write(&cat_path, "{}").unwrap();

        // 2. User switches to 66code key #2 + `gpt-6.3-astra-lite`:
        //    `[model_providers.codex_local_access]` MUST now carry key #2 -> api.66code.cc/v1,
        //    while `had_bridged_providers_toml` STILL preserves original `sub.xiiqtg.vip`!
        let apply2 = build_codex_toml_config_full(
            &apply1,
            "https://api.66code.cc/v1",
            "sk-66code-key-2",
            Some("gpt-6.3-astra-lite"),
            false,
            &hist,
            Some(&cat_str),
            Some("ultra"),
            false,
        )
        .unwrap();
        let st2 = prepare_codex_takeover_state(
            &db,
            &apply1,
            "",
            false,
            false,
            &apply2,
            "https://api.66code.cc/v1",
        );
        assert!(st2.had_bridged_providers_toml["codex_local_access"].contains("sub.xiiqtg.vip"));
        save_codex_takeover_state(&db, &st2);
        std::fs::write(codex_dir.join("config.toml"), &apply2).unwrap();

        let during: toml::Table = toml::from_str(&apply2).unwrap();
        let bridged = during["model_providers"]["codex_local_access"].as_table().unwrap();
        assert_eq!(bridged["base_url"].as_str(), Some("https://api.66code.cc/v1"));
        assert_eq!(bridged["experimental_bearer_token"].as_str(), Some("sk-66code-key-2"));
        assert_eq!(bridged["name"].as_str(), Some("CodeDeck Bridge (codex_local_access)"));

        // 3. On CodeDeck exit: `codex_local_access` is restored VERBATIM to `sub.xiiqtg.vip` + headers!
        let rel = release_codex_takeover_at(&db, &codex_dir, false).unwrap();
        assert_eq!(rel.action, "restored_baseline");
        let after: toml::Table =
            toml::from_str(&std::fs::read_to_string(codex_dir.join("config.toml")).unwrap())
                .unwrap();
        assert_eq!(after["model_provider"].as_str(), Some("codex_local_access"));
        let restored = after["model_providers"]["codex_local_access"].as_table().unwrap();
        assert_eq!(restored["name"].as_str(), Some("sub.xiiqtg.vip"));
        assert_eq!(restored["base_url"].as_str(), Some("https://sub.xiiqtg.vip"));
        assert_eq!(restored["experimental_bearer_token"].as_str(), Some("sk-cockpit-orig"));
        assert_eq!(
            restored["http_headers"]["x-openai-actor-authorization"].as_str(),
            Some("cockpit-tools")
        );
        assert!(!after["model_providers"].as_table().unwrap().contains_key("custom"));
        assert!(!after["model_providers"].as_table().unwrap().contains_key("rkshadow"));

        // 4. If Cockpit overwrites `codex_local_access` with a NEW key while CodeDeck is still open,
        //    CodeDeck exit MUST keep Cockpit's NEW key untouched (never overwrite with older backup)!
        let apply3 = build_codex_toml_config_full(
            &std::fs::read_to_string(codex_dir.join("config.toml")).unwrap(),
            "https://api.66code.cc/v1",
            "sk-66code-key-3",
            Some("gpt-6.3-astra-lite"),
            false,
            &hist,
            Some(&cat_str),
            Some("ultra"),
            false,
        )
        .unwrap();
        let st3 = prepare_codex_takeover_state(
            &db,
            &std::fs::read_to_string(codex_dir.join("config.toml")).unwrap(),
            "",
            false,
            false,
            &apply3,
            "https://api.66code.cc/v1",
        );
        save_codex_takeover_state(&db, &st3);
        let mut cockpit_new: toml::Table = toml::from_str(&apply3).unwrap();
        cockpit_new.insert("model_provider".into(), toml::Value::String("codex_local_access".into()));
        let mut new_tbl = toml::Table::new();
        new_tbl.insert("name".into(), toml::Value::String("sub.xiiqtg.vip".into()));
        new_tbl.insert("base_url".into(), toml::Value::String("https://sub.xiiqtg.vip".into()));
        new_tbl.insert("experimental_bearer_token".into(), toml::Value::String("sk-cockpit-NEW".into()));
        cockpit_new["model_providers"]
            .as_table_mut()
            .unwrap()
            .insert("codex_local_access".into(), toml::Value::Table(new_tbl));
        std::fs::write(codex_dir.join("config.toml"), toml::to_string_pretty(&cockpit_new).unwrap()).unwrap();

        let rel2 = release_codex_takeover_at(&db, &codex_dir, false).unwrap();
        assert_eq!(rel2.action, "cleaned_residuals_only");
        let after2: toml::Table =
            toml::from_str(&std::fs::read_to_string(codex_dir.join("config.toml")).unwrap())
                .unwrap();
        assert_eq!(
            after2["model_providers"]["codex_local_access"]["experimental_bearer_token"].as_str(),
            Some("sk-cockpit-NEW")
        );
        assert!(after2.get("model_catalog_json").is_none());
    }
}
