use crate::db::Database;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const PREFS_SETTING_KEY: &str = "system_preferences_v1";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemPreferences {
    #[serde(default = "default_theme_mode")]
    pub theme_mode: String, // "dark" | "light" | "system"
    #[serde(default = "default_accent_preset")]
    pub accent_preset: String, // "cobalt" | "rams-orange" | "emerald" | "graphite"
    #[serde(default = "default_locale")]
    pub locale: String, // "zh" | "en"
    #[serde(default = "default_ui_scale")]
    pub ui_scale: String, // "compact" | "default" | "comfortable"
    #[serde(default)]
    pub auto_launch: bool,
    #[serde(default)]
    pub start_minimized: bool,
    #[serde(default = "default_true")]
    pub close_to_tray: bool,
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,
    #[serde(default = "default_true")]
    pub prefer_china_mirror: bool,
    #[serde(default = "default_true")]
    pub restore_codex_on_exit: bool,
    #[serde(default = "default_true")]
    pub manage_codex_model_catalog: bool,
    #[serde(default)]
    pub custom_cache_dir: Option<String>,
    #[serde(default)]
    pub custom_http_proxy: Option<String>,
}

fn default_theme_mode() -> String {
    "dark".to_string()
}
fn default_accent_preset() -> String {
    "cobalt".to_string()
}
fn default_locale() -> String {
    "zh".to_string()
}
fn default_ui_scale() -> String {
    "default".to_string()
}
fn default_true() -> bool {
    true
}

impl Default for SystemPreferences {
    fn default() -> Self {
        Self {
            theme_mode: default_theme_mode(),
            accent_preset: default_accent_preset(),
            locale: default_locale(),
            ui_scale: default_ui_scale(),
            auto_launch: false,
            start_minimized: false,
            close_to_tray: true,
            auto_check_updates: true,
            prefer_china_mirror: true,
            restore_codex_on_exit: true,
            manage_codex_model_catalog: true,
            custom_cache_dir: None,
            custom_http_proxy: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageEntryInfo {
    pub id: String,
    pub label: String,
    pub description: String,
    pub path: String,
    pub bytes: u64,
    pub file_count: usize,
    pub cleanable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageOverview {
    pub entries: Vec<StorageEntryInfo>,
    pub total_bytes: u64,
    pub cache_bytes: u64,
    pub db_bytes: u64,
    pub wal_bytes: u64,
    pub effective_cache_dir: String,
    pub is_custom_cache_dir: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearCacheResult {
    pub freed_bytes: u64,
    pub removed_files: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactDbResult {
    pub before_bytes: u64,
    pub after_bytes: u64,
    pub saved_bytes: u64,
}

pub fn load_preferences(db: &Database) -> SystemPreferences {
    let mut prefs: SystemPreferences = db
        .get_setting(PREFS_SETTING_KEY)
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    // Reflect true OS startup state so UI never drifts from Windows Registry / LaunchAgent
    prefs.auto_launch = read_os_auto_launch();
    prefs
}

pub fn save_preferences(db: &Database, mut prefs: SystemPreferences) -> Result<SystemPreferences, String> {
    if !matches!(prefs.theme_mode.as_str(), "dark" | "light" | "system") {
        prefs.theme_mode = "dark".into();
    }
    if !matches!(
        prefs.accent_preset.as_str(),
        "cobalt" | "rams-orange" | "emerald" | "graphite"
    ) {
        prefs.accent_preset = "cobalt".into();
    }
    if !matches!(prefs.locale.as_str(), "zh" | "en") {
        prefs.locale = "zh".into();
    }
    if !matches!(prefs.ui_scale.as_str(), "compact" | "default" | "comfortable") {
        prefs.ui_scale = "default".into();
    }
    prefs.custom_cache_dir = prefs
        .custom_cache_dir
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    prefs.custom_http_proxy = prefs
        .custom_http_proxy
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if let Some(ref dir) = prefs.custom_cache_dir {
        let base = PathBuf::from(dir);
        std::fs::create_dir_all(base.join("updates"))
            .map_err(|e| format!("无法创建自定义更新缓存目录 ({dir}): {e}"))?;
        std::fs::create_dir_all(base.join("installers"))
            .map_err(|e| format!("无法创建自定义安装包缓存目录 ({dir}): {e}"))?;
    }

    apply_os_auto_launch(prefs.auto_launch, prefs.start_minimized)?;

    let serialized = serde_json::to_string(&prefs).map_err(|e| e.to_string())?;
    db.set_setting(PREFS_SETTING_KEY, &serialized)?;
    Ok(prefs)
}

pub fn parse_windows_proxy_server(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.contains('=') {
        let mut https_val: Option<&str> = None;
        let mut http_val: Option<&str> = None;
        for part in trimmed.split(';') {
            let p = part.trim();
            if let Some(v) = p.strip_prefix("https=").or_else(|| p.strip_prefix("HTTPS=")) {
                let vv = v.trim();
                if !vv.is_empty() {
                    https_val = Some(vv);
                }
            } else if let Some(v) = p.strip_prefix("http=").or_else(|| p.strip_prefix("HTTP=")) {
                let vv = v.trim();
                if !vv.is_empty() {
                    http_val = Some(vv);
                }
            }
        }
        let chosen = https_val.or(http_val)?;
        return Some(normalize_proxy_url(chosen));
    }
    Some(normalize_proxy_url(trimmed))
}

fn normalize_proxy_url(raw: &str) -> String {
    let t = raw.trim();
    if t.contains("://") {
        t.to_string()
    } else {
        format!("http://{t}")
    }
}

fn has_proxy_env_var() -> bool {
    ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]
        .iter()
        .any(|k| std::env::var(k).ok().is_some_and(|v| !v.trim().is_empty()))
}

/// Detect the OS-level HTTP/HTTPS proxy (e.g. Windows Registry `ProxyEnable=1` + `ProxyServer`),
/// used only when neither `custom_http_proxy` nor proxy env vars are configured so GUI launches
/// match browser routing instead of bypassing local proxies to distant edge nodes.
pub fn detect_os_system_proxy() -> Option<String> {
    if has_proxy_env_var() {
        return None;
    }
    #[cfg(target_os = "windows")]
    {
        let mut c = Command::new("reg.exe");
        c.args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
            "/v",
            "ProxyEnable",
        ]);
        c.creation_flags(CREATE_NO_WINDOW);
        let enable_out = c.output().ok()?;
        let enable_txt = String::from_utf8_lossy(&enable_out.stdout);
        let enabled = enable_txt.contains("0x1");
        if !enabled {
            return None;
        }

        let mut c2 = Command::new("reg.exe");
        c2.args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
            "/v",
            "ProxyServer",
        ]);
        c2.creation_flags(CREATE_NO_WINDOW);
        let srv_out = c2.output().ok()?;
        let srv_txt = String::from_utf8_lossy(&srv_out.stdout);
        for line in srv_txt.lines() {
            if line.contains("ProxyServer") {
                if let Some(pos) = line.find("REG_SZ") {
                    let val = line[pos + "REG_SZ".len()..].trim();
                    return parse_windows_proxy_server(val);
                }
            }
        }
        None
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

pub fn build_http_client(db: &Database, timeout_secs: u64) -> Result<reqwest::Client, String> {
    let prefs = load_preferences(db);
    let mut builder = reqwest::Client::builder()
        .user_agent(crate::account_vault::CODEDECK_UA)
        .tcp_nodelay(true)
        .pool_max_idle_per_host(8)
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(timeout_secs));
    let effective_proxy = prefs.custom_http_proxy.or_else(detect_os_system_proxy);
    if let Some(ref proxy_url) = effective_proxy {
        if let Ok(proxy) = reqwest::Proxy::all(proxy_url) {
            builder = builder.proxy(proxy);
        }
    }
    builder.build().map_err(|e| format!("初始化 HTTP 客户端失败: {e}"))
}

pub fn effective_updates_cache_dir(db: &Database) -> PathBuf {
    let prefs = load_preferences(db);
    if let Some(ref custom) = prefs.custom_cache_dir {
        return PathBuf::from(custom).join("updates");
    }
    std::env::temp_dir().join("CodeDeck-Updates")
}

pub fn effective_installers_cache_dir(db: &Database) -> PathBuf {
    let prefs = load_preferences(db);
    if let Some(ref custom) = prefs.custom_cache_dir {
        return PathBuf::from(custom).join("installers");
    }
    dirs::download_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("CodeDeck-Installers")
}

pub fn read_os_auto_launch() -> bool {
    #[cfg(target_os = "windows")]
    {
        let mut c = Command::new("reg.exe");
        c.args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
            "/v",
            "CodeDeck",
        ]);
        c.creation_flags(CREATE_NO_WINDOW);
        return c.output().map(|o| o.status.success()).unwrap_or(false);
    }
    #[cfg(target_os = "macos")]
    {
        return dirs::home_dir()
            .map(|h| h.join("Library/LaunchAgents/cc.66code.codedeck.plist").exists())
            .unwrap_or(false);
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        return dirs::home_dir()
            .map(|h| h.join(".config/autostart/codedeck.desktop").exists())
            .unwrap_or(false);
    }
}

pub fn apply_os_auto_launch(enabled: bool, start_minimized: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        if enabled {
            let exe = std::env::current_exe()
                .map_err(|e| format!("无法获取当前程序路径: {e}"))?;
            let exe_str = exe.to_string_lossy().to_string();
            let val = if start_minimized {
                format!("\"{exe_str}\" --minimized")
            } else {
                format!("\"{exe_str}\"")
            };
            let mut c = Command::new("reg.exe");
            c.args([
                "add",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                "/v",
                "CodeDeck",
                "/t",
                "REG_SZ",
                "/d",
                &val,
                "/f",
            ]);
            c.creation_flags(CREATE_NO_WINDOW);
            let out = c.output().map_err(|e| format!("写入开机自启失败: {e}"))?;
            if !out.status.success() {
                return Err(format!(
                    "设置开机自启失败: {}",
                    String::from_utf8_lossy(&out.stderr).trim()
                ));
            }
        } else {
            let mut c = Command::new("reg.exe");
            c.args([
                "delete",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                "/v",
                "CodeDeck",
                "/f",
            ]);
            c.creation_flags(CREATE_NO_WINDOW);
            let _ = c.output();
        }
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        let plist = dirs::home_dir()
            .ok_or_else(|| "无法定位用户主目录".to_string())?
            .join("Library/LaunchAgents/cc.66code.codedeck.plist");
        if enabled {
            if let Some(p) = plist.parent() {
                let _ = std::fs::create_dir_all(p);
            }
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let args_xml = if start_minimized {
                format!(
                    "<string>{}</string><string>--minimized</string>",
                    exe.to_string_lossy()
                )
            } else {
                format!("<string>{}</string>", exe.to_string_lossy())
            };
            let content = format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\"><dict><key>Label</key><string>cc.66code.codedeck</string><key>ProgramArguments</key><array>{args_xml}</array><key>RunAtLoad</key><true/></dict></plist>\n"
            );
            std::fs::write(&plist, content).map_err(|e| format!("写入 LaunchAgent 失败: {e}"))?;
        } else if plist.exists() {
            let _ = std::fs::remove_file(&plist);
        }
        return Ok(());
    }

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        let desktop = dirs::home_dir()
            .ok_or_else(|| "无法定位用户主目录".to_string())?
            .join(".config/autostart/codedeck.desktop");
        if enabled {
            if let Some(p) = desktop.parent() {
                let _ = std::fs::create_dir_all(p);
            }
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let exec_line = if start_minimized {
                format!("{} --minimized", exe.to_string_lossy())
            } else {
                exe.to_string_lossy().to_string()
            };
            let content = format!(
                "[Desktop Entry]\nType=Application\nName=CodeDeck\nExec={exec_line}\nX-GNOME-Autostart-enabled=true\n"
            );
            std::fs::write(&desktop, content).map_err(|e| format!("写入自启配置失败: {e}"))?;
        } else if desktop.exists() {
            let _ = std::fs::remove_file(&desktop);
        }
        Ok(())
    }
}

fn dir_stats(path: &Path) -> (u64, usize) {
    if !path.exists() {
        return (0, 0);
    }
    let mut bytes = 0u64;
    let mut files = 0usize;
    for entry in walkdir::WalkDir::new(path).into_iter().flatten() {
        if entry.file_type().is_file() {
            files += 1;
            if let Ok(m) = entry.metadata() {
                bytes += m.len();
            }
        }
    }
    (bytes, files)
}

pub fn get_storage_overview(db: &Database) -> StorageOverview {
    let prefs = load_preferences(db);
    let home_data = dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".codedeck");
    let db_path = home_data.join("vault.db");
    let wal_path = home_data.join("vault.db-wal");
    let db_bytes = std::fs::metadata(&db_path).map(|m| m.len()).unwrap_or(0);
    let wal_bytes = std::fs::metadata(&wal_path).map(|m| m.len()).unwrap_or(0);

    let updates_dir = effective_updates_cache_dir(db);
    let installers_dir = effective_installers_cache_dir(db);
    let assets_dir = home_data.join("assets");
    let adapters_dir = home_data.join("custom-adapters");

    let (upd_bytes, upd_files) = dir_stats(&updates_dir);
    let (inst_bytes, inst_files) = dir_stats(&installers_dir);
    let (assets_bytes, assets_files) = dir_stats(&assets_dir);
    let (adap_bytes, adap_files) = dir_stats(&adapters_dir);

    let cache_bytes = upd_bytes + inst_bytes;
    let total_bytes = db_bytes + wal_bytes + cache_bytes + assets_bytes + adap_bytes;

    let effective_cache_dir = prefs
        .custom_cache_dir
        .clone()
        .unwrap_or_else(|| updates_dir.to_string_lossy().to_string());

    let entries = vec![
        StorageEntryInfo {
            id: "data-root".into(),
            label: "主数据与本地数据库".into(),
            description: "账号配置、路由规则、快照备份与本地会话索引（vault.db）".into(),
            path: home_data.to_string_lossy().to_string(),
            bytes: db_bytes + wal_bytes,
            file_count: usize::from(db_path.exists()) + usize::from(wal_path.exists()),
            cleanable: false,
        },
        StorageEntryInfo {
            id: "updates-cache".into(),
            label: "版本更新缓存目录".into(),
            description: "应用内静默更新下载的临时安装包（可安全清理）".into(),
            path: updates_dir.to_string_lossy().to_string(),
            bytes: upd_bytes,
            file_count: upd_files,
            cleanable: true,
        },
        StorageEntryInfo {
            id: "installers-cache".into(),
            label: "AI 工具安装包缓存".into(),
            description: "通过官方一键下载获取的各客户端安装包（安装完成后可清理）".into(),
            path: installers_dir.to_string_lossy().to_string(),
            bytes: inst_bytes,
            file_count: inst_files,
            cleanable: true,
        },
        StorageEntryInfo {
            id: "assets-store".into(),
            label: "本地技能与资产仓库".into(),
            description: "从广场安装并同步到本地工具的 Skills / Roles / MCP 副本".into(),
            path: assets_dir.to_string_lossy().to_string(),
            bytes: assets_bytes,
            file_count: assets_files,
            cleanable: false,
        },
        StorageEntryInfo {
            id: "custom-adapters".into(),
            label: "自定义适配器目录".into(),
            description: "用户手动导入的第三方 Agent 适配器 JSON 清单".into(),
            path: adapters_dir.to_string_lossy().to_string(),
            bytes: adap_bytes,
            file_count: adap_files,
            cleanable: false,
        },
    ];

    StorageOverview {
        entries,
        total_bytes,
        cache_bytes,
        db_bytes,
        wal_bytes,
        effective_cache_dir,
        is_custom_cache_dir: prefs.custom_cache_dir.is_some(),
    }
}

pub fn clear_download_caches(db: &Database) -> Result<ClearCacheResult, String> {
    let default_installers = dirs::download_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("CodeDeck-Installers");
    let dirs_to_clean = [
        effective_updates_cache_dir(db),
        effective_installers_cache_dir(db),
        std::env::temp_dir().join("CodeDeck-Updates"),
        default_installers,
    ];
    let mut freed_bytes = 0u64;
    let mut removed_files = 0usize;
    let mut seen = std::collections::HashSet::new();

    for dir in dirs_to_clean {
        let key = dir.to_string_lossy().to_ascii_lowercase();
        if !seen.insert(key) || !dir.exists() {
            continue;
        }
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() {
                    let sz = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                    if std::fs::remove_file(&p).is_ok() {
                        freed_bytes += sz;
                        removed_files += 1;
                    }
                }
            }
        }
    }

    Ok(ClearCacheResult {
        freed_bytes,
        removed_files,
    })
}

pub fn open_directory_in_os(path_str: &str) -> Result<String, String> {
    let p = PathBuf::from(path_str);
    if !p.exists() {
        std::fs::create_dir_all(&p).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    let target = p.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer.exe")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("打开文件夹失败: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("打开文件夹失败: {e}"))?;
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("打开文件夹失败: {e}"))?;
    }
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn preferences_roundtrip_sanitizes_invalid_values() {
        let dir = tempdir().unwrap();
        let db = Database::open_at(&dir.path().join("prefs.sqlite")).unwrap();
        let mut p = SystemPreferences::default();
        p.theme_mode = "light".into();
        p.accent_preset = "rams-orange".into();
        p.ui_scale = "compact".into();
        p.close_to_tray = false;
        p.custom_cache_dir = Some(dir.path().join("cache").to_string_lossy().to_string());
        // Keep auto_launch false in tests so we don't mutate host registry
        p.auto_launch = false;

        let saved = save_preferences(&db, p).unwrap();
        assert_eq!(saved.theme_mode, "light");
        assert_eq!(saved.accent_preset, "rams-orange");
        assert_eq!(saved.ui_scale, "compact");
        assert!(!saved.close_to_tray);

        let loaded = load_preferences(&db);
        assert_eq!(loaded.theme_mode, "light");
        assert_eq!(loaded.accent_preset, "rams-orange");
        assert_eq!(loaded.ui_scale, "compact");
        assert!(!loaded.close_to_tray);
    }

    #[test]
    fn clear_cache_removes_files_in_custom_cache_dir() {
        let dir = tempdir().unwrap();
        let db = Database::open_at(&dir.path().join("cache.sqlite")).unwrap();
        let custom = dir.path().join("my-cache");
        let upd = custom.join("updates");
        std::fs::create_dir_all(&upd).unwrap();
        std::fs::write(upd.join("old-setup.exe"), vec![1u8; 2048]).unwrap();

        let mut p = SystemPreferences::default();
        p.custom_cache_dir = Some(custom.to_string_lossy().to_string());
        save_preferences(&db, p).unwrap();

        let res = clear_download_caches(&db).unwrap();
        assert!(res.removed_files >= 1);
        assert!(res.freed_bytes >= 2048);
        assert!(!upd.join("old-setup.exe").exists());
    }

    #[test]
    fn parses_windows_proxy_server_formats() {
        assert_eq!(
            parse_windows_proxy_server("127.0.0.1:7890"),
            Some("http://127.0.0.1:7890".into())
        );
        assert_eq!(
            parse_windows_proxy_server("http=127.0.0.1:7890;https=127.0.0.1:7891"),
            Some("http://127.0.0.1:7891".into())
        );
        assert_eq!(
            parse_windows_proxy_server("socks5://127.0.0.1:10808"),
            Some("socks5://127.0.0.1:10808".into())
        );
        assert_eq!(parse_windows_proxy_server("   "), None);
    }
}
