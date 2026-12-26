use crate::agent_registry::{expand_path, load_all_adapters};
use crate::db::{sha256_hex, Database, InstalledAssetRow, McpServerRow};
use crate::security::{
    classify_unrestricted_asset, is_unlimited_tier_model, scan_files, ScannableFile,
    SecurityScanReport, UNLIMITED_TIER_ID,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command as AsyncCommand;
use uuid::Uuid;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallAssetRequest {
    pub kind: String, // "skill" | "role" | "mcp" | "rule"
    pub slug: String,
    pub name: String,
    pub description: String,
    pub version: String,
    pub source_type: String,
    pub source_url: Option<String>,
    pub content: String,
    pub target_agents: Vec<String>,
    pub project_path: Option<String>,
    pub allow_caution_override: bool,
    #[serde(default)]
    pub restricted_tier: Option<String>,
    #[serde(default)]
    pub bound_model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallAssetOutcome {
    pub installed: bool,
    pub scan_report: SecurityScanReport,
    pub asset: Option<InstalledAssetRow>,
    pub synced_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpTestResult {
    pub ok: bool,
    pub latency_ms: i64,
    pub transport: String,
    pub tools: Vec<String>,
    pub message: String,
}

pub fn assets_store_dir() -> PathBuf {
    let dir = dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".codedeck")
        .join("assets");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

pub fn scan_candidate_content(path: &str, content: &str) -> SecurityScanReport {
    scan_files(&[ScannableFile {
        path: path.to_string(),
        content: content.to_string(),
    }])
}

pub fn install_and_sync_asset(
    db: &Database,
    req: InstallAssetRequest,
) -> Result<InstallAssetOutcome, String> {
    let filename = match req.kind.as_str() {
        "skill" => "SKILL.md",
        "role" => "ROLE.md",
        "mcp" => "mcp.json",
        _ => "RULES.md",
    };

    let scan_report = scan_candidate_content(filename, &req.content);
    if scan_report.verdict == "blocked" && !req.allow_caution_override {
        return Ok(InstallAssetOutcome {
            installed: false,
            scan_report,
            asset: None,
            synced_paths: Vec::new(),
        });
    }

    // Enforce 66code unlimited-tier model lock for unrestricted/jailbreak/NSFW skills & roles
    let (auto_restricted, _) =
        classify_unrestricted_asset(&req.name, &req.slug, &req.description, &req.content);
    let is_restricted =
        auto_restricted || req.restricted_tier.as_deref() == Some(UNLIMITED_TIER_ID);
    let final_restricted_tier = if is_restricted {
        let model = req.bound_model.as_deref().unwrap_or("").trim();
        if model.is_empty() || !is_unlimited_tier_model(model) {
            return Err(
                "该破除限制内容仅限使用 66code 无限组模型调用，请先在弹窗中选择无限组模型后再安装"
                    .to_string(),
            );
        }
        Some(UNLIMITED_TIER_ID.to_string())
    } else {
        None
    };
    let final_bound_model = if is_restricted {
        req.bound_model.clone().map(|s| s.trim().to_string())
    } else {
        None
    };

    let safe_slug: String = req
        .slug
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect();
    let local_dir = assets_store_dir().join(&req.kind).join(&safe_slug);
    std::fs::create_dir_all(&local_dir).map_err(|e| format!("创建资产目录失败: {e}"))?;
    let local_file = local_dir.join(filename);
    std::fs::write(&local_file, &req.content).map_err(|e| format!("保存本地资产失败: {e}"))?;

    // If installing an MCP asset from Plaza, also register it into the dedicated visual MCP manager!
    if req.kind == "mcp" {
        if let Ok(spec) = serde_json::from_str::<Value>(&req.content) {
            let transport = if spec.get("url").is_some() {
                spec.get("type")
                    .or_else(|| spec.get("transport"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("http")
                    .to_string()
            } else {
                "stdio".to_string()
            };
            let command = spec.get("command").and_then(|v| v.as_str()).map(str::to_string);
            let args: Vec<String> = spec
                .get("args")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
                .unwrap_or_default();
            let env = spec
                .get("env")
                .and_then(|v| v.as_object())
                .map(|o| {
                    o.iter()
                        .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                        .collect()
                })
                .unwrap_or_default();
            let url = spec.get("url").and_then(|v| v.as_str()).map(str::to_string);
            let headers = spec
                .get("headers")
                .and_then(|v| v.as_object())
                .map(|o| {
                    o.iter()
                        .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                        .collect()
                })
                .unwrap_or_default();
            let row = McpServerRow {
                id: Uuid::new_v4().to_string(),
                slug: safe_slug.clone(),
                name: req.name.clone(),
                transport,
                command,
                args,
                env,
                url,
                headers,
                enabled: true,
                synced_agents: req.target_agents.clone(),
                updated_at: Utc::now().timestamp(),
            };
            let _ = db.upsert_mcp_server(&row);
        }
    }

    let synced_paths = sync_asset_to_agents(
        db,
        &req.kind,
        &safe_slug,
        &req.content,
        &req.target_agents,
        req.project_path.as_deref(),
    )?;

    let asset = InstalledAssetRow {
        uuid: Uuid::new_v4().to_string(),
        kind: req.kind,
        slug: safe_slug,
        name: req.name,
        description: req.description,
        version: req.version,
        source_type: req.source_type,
        source_url: req.source_url,
        local_path: local_file.to_string_lossy().to_string(),
        content_hash: sha256_hex(&req.content),
        synced_agents: req.target_agents,
        security_verdict: scan_report.verdict.clone(),
        enabled: true,
        updated_at: Utc::now().timestamp(),
        sync_state: "pending".into(),
        restricted_tier: final_restricted_tier,
        bound_model: final_bound_model,
    };
    db.upsert_installed_asset(&asset)?;

    Ok(InstallAssetOutcome {
        installed: true,
        scan_report,
        asset: Some(asset),
        synced_paths,
    })
}

pub fn sync_asset_to_agents(
    db: &Database,
    kind: &str,
    slug: &str,
    content: &str,
    target_agents: &[String],
    project_path: Option<&str>,
) -> Result<Vec<String>, String> {
    let adapters = load_all_adapters();
    let mut synced_paths = Vec::new();

    for aid in target_agents {
        let Some(adapter) = adapters.iter().find(|a| a.id == *aid) else {
            continue;
        };
        match kind {
            "skill" => {
                if let Some(ref sdir) = adapter.assets.skills_dir {
                    let target = expand_path(sdir).join(slug).join("SKILL.md");
                    if let Some(p) = target.parent() {
                        let _ = std::fs::create_dir_all(p);
                    }
                    std::fs::write(&target, content)
                        .map_err(|e| format!("同步 Skill 到 {aid} 失败: {e}"))?;
                    synced_paths.push(target.to_string_lossy().to_string());
                }
            }
            "role" => {
                if let Some(ref rdir) = adapter.assets.roles_dir {
                    let target = expand_path(rdir).join(format!("{slug}.md"));
                    if let Some(p) = target.parent() {
                        let _ = std::fs::create_dir_all(p);
                    }
                    std::fs::write(&target, content)
                        .map_err(|e| format!("同步 Role 到 {aid} 失败: {e}"))?;
                    synced_paths.push(target.to_string_lossy().to_string());
                }
            }
            "rule" => {
                if let Some(ref rfile) = adapter.assets.rules_file {
                    let base = project_path
                        .filter(|s| !s.trim().is_empty())
                        .map(PathBuf::from)
                        .unwrap_or_else(|| dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")));
                    let target = base.join(rfile);
                    if let Some(p) = target.parent() {
                        let _ = std::fs::create_dir_all(p);
                    }
                    let marker_start = format!("<!-- codedeck:rule:{slug}:start -->");
                    let marker_end = format!("<!-- codedeck:rule:{slug}:end -->");
                    let existing = std::fs::read_to_string(&target).unwrap_or_default();
                    let next = upsert_marked_block(&existing, &marker_start, &marker_end, content);
                    std::fs::write(&target, next)
                        .map_err(|e| format!("同步 Rules 到 {aid} 失败: {e}"))?;
                    synced_paths.push(target.to_string_lossy().to_string());
                }
            }
            "mcp" => {
                if let Some(ref mpath) = adapter.assets.mcp_config_path {
                    let target = expand_path(mpath);
                    let key = adapter
                        .assets
                        .mcp_json_key
                        .as_deref()
                        .unwrap_or("mcpServers");
                    if mpath.ends_with(".toml") {
                        merge_mcp_toml_entry(db, aid, &target, key, slug, content)?;
                        synced_paths.push(target.to_string_lossy().to_string());
                    } else if mpath.ends_with(".json") {
                        merge_mcp_json_entry(db, aid, &target, key, slug, content)?;
                        synced_paths.push(target.to_string_lossy().to_string());
                    }
                }
            }
            _ => {}
        }
    }
    Ok(synced_paths)
}

/// Visual MCP Server CRUD: saves to SQLite AND syncs (or removes if disabled) across all JSON & TOML agent configs!
pub fn save_and_sync_mcp_server(db: &Database, mut row: McpServerRow) -> Result<Vec<String>, String> {
    if row.id.trim().is_empty() {
        row.id = Uuid::new_v4().to_string();
    }
    row.slug = row
        .slug
        .trim()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect();
    if row.slug.is_empty() {
        return Err("MCP 标识 slug 不能为空".into());
    }
    row.updated_at = Utc::now().timestamp();
    db.upsert_mcp_server(&row)?;

    let spec_json = build_mcp_spec_json(&row);
    let adapters = load_all_adapters();
    let mut synced_paths = Vec::new();

    for adapter in &adapters {
        let Some(ref mpath) = adapter.assets.mcp_config_path else {
            continue;
        };
        let target = expand_path(mpath);
        let key = adapter
            .assets
            .mcp_json_key
            .as_deref()
            .unwrap_or("mcpServers");
        let should_present = row.enabled && row.synced_agents.iter().any(|id| id == &adapter.id);

        if should_present {
            if mpath.ends_with(".toml") {
                merge_mcp_toml_entry(db, &adapter.id, &target, key, &row.slug, &spec_json)?;
                synced_paths.push(target.to_string_lossy().to_string());
            } else if mpath.ends_with(".json") {
                merge_mcp_json_entry(db, &adapter.id, &target, key, &row.slug, &spec_json)?;
                synced_paths.push(target.to_string_lossy().to_string());
            }
        } else if target.exists() {
            if mpath.ends_with(".toml") {
                let _ = remove_mcp_toml_entry(&target, key, &row.slug);
            } else if mpath.ends_with(".json") {
                let _ = remove_mcp_json_entry(&target, key, &row.slug);
            }
        }
    }

    Ok(synced_paths)
}

pub fn toggle_mcp_server(db: &Database, slug: &str, enabled: bool) -> Result<Vec<String>, String> {
    let mut row = db
        .list_mcp_servers()?
        .into_iter()
        .find(|m| m.slug == slug)
        .ok_or_else(|| format!("未找到 MCP: {slug}"))?;
    row.enabled = enabled;
    save_and_sync_mcp_server(db, row)
}

pub fn delete_mcp_server_and_unsync(db: &Database, slug: &str) -> Result<(), String> {
    let adapters = load_all_adapters();
    for adapter in &adapters {
        if let Some(ref mpath) = adapter.assets.mcp_config_path {
            let target = expand_path(mpath);
            if target.exists() {
                let key = adapter
                    .assets
                    .mcp_json_key
                    .as_deref()
                    .unwrap_or("mcpServers");
                if mpath.ends_with(".toml") {
                    let _ = remove_mcp_toml_entry(&target, key, slug);
                } else if mpath.ends_with(".json") {
                    let _ = remove_mcp_json_entry(&target, key, slug);
                }
            }
        }
    }
    db.delete_mcp_server(slug)
}

fn build_mcp_spec_json(row: &McpServerRow) -> String {
    let mut obj = serde_json::Map::new();
    if row.transport == "stdio" {
        if let Some(ref c) = row.command {
            obj.insert("command".into(), Value::String(c.clone()));
        }
        obj.insert(
            "args".into(),
            Value::Array(row.args.iter().cloned().map(Value::String).collect()),
        );
        if !row.env.is_empty() {
            let mut env_obj = serde_json::Map::new();
            for (k, v) in &row.env {
                env_obj.insert(k.clone(), Value::String(v.clone()));
            }
            obj.insert("env".into(), Value::Object(env_obj));
        }
    } else {
        obj.insert("type".into(), Value::String(row.transport.clone()));
        if let Some(ref u) = row.url {
            obj.insert("url".into(), Value::String(u.clone()));
        }
        if !row.headers.is_empty() {
            let mut hdr_obj = serde_json::Map::new();
            for (k, v) in &row.headers {
                hdr_obj.insert(k.clone(), Value::String(v.clone()));
            }
            obj.insert("headers".into(), Value::Object(hdr_obj));
        }
    }
    serde_json::to_string_pretty(&Value::Object(obj)).unwrap_or_else(|_| "{}".into())
}

/// Real MCP live connectivity & tool discovery probe (supports both stdio JSON-RPC & HTTP/SSE endpoints).
pub async fn test_mcp_server(row: &McpServerRow) -> McpTestResult {
    let started = std::time::Instant::now();
    if row.transport != "stdio" {
        let Some(ref url) = row.url else {
            return McpTestResult {
                ok: false,
                latency_ms: 0,
                transport: row.transport.clone(),
                tools: vec![],
                message: "缺少 MCP 远程 URL".into(),
            };
        };
        let client = reqwest::Client::builder()
            .user_agent(crate::account_vault::CODEDECK_UA)
            .timeout(std::time::Duration::from_secs(10))
            .build();
        let Ok(c) = client else {
            return McpTestResult {
                ok: false,
                latency_ms: 0,
                transport: row.transport.clone(),
                tools: vec![],
                message: "初始化 HTTP 客户端失败".into(),
            };
        };
        let mut req = c.post(url).json(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": { "name": "CodeDeck", "version": env!("CARGO_PKG_VERSION") }
            }
        }));
        for (k, v) in &row.headers {
            req = req.header(k, v);
        }
        return match req.send().await {
            Ok(resp) => {
                let code = resp.status().as_u16();
                let ms = started.elapsed().as_millis() as i64;
                let ok = (200..400).contains(&code);
                McpTestResult {
                    ok,
                    latency_ms: ms,
                    transport: row.transport.clone(),
                    tools: vec![],
                    message: if ok {
                        format!("远程 MCP 握手成功 (HTTP {code}, {ms} ms)")
                    } else {
                        format!("远程 MCP 返回 HTTP {code}")
                    },
                }
            }
            Err(e) => McpTestResult {
                ok: false,
                latency_ms: started.elapsed().as_millis() as i64,
                transport: row.transport.clone(),
                tools: vec![],
                message: format!("连接失败: {e}"),
            },
        };
    }

    // stdio JSON-RPC initialize + tools/list probe
    let Some(ref cmd_bin) = row.command else {
        return McpTestResult {
            ok: false,
            latency_ms: 0,
            transport: "stdio".into(),
            tools: vec![],
            message: "缺少 stdio 启动命令".into(),
        };
    };

    let mut cmd = if cfg!(target_os = "windows") && !cmd_bin.ends_with(".exe") {
        let mut c = AsyncCommand::new("cmd");
        c.arg("/C").arg(cmd_bin);
        for a in &row.args {
            c.arg(a);
        }
        #[cfg(target_os = "windows")]
        c.creation_flags(CREATE_NO_WINDOW);
        c
    } else {
        let mut c = AsyncCommand::new(cmd_bin);
        for a in &row.args {
            c.arg(a);
        }
        #[cfg(target_os = "windows")]
        c.creation_flags(CREATE_NO_WINDOW);
        c
    };
    for (k, v) in &row.env {
        cmd.env(k, v);
    }
    cmd.stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return McpTestResult {
                ok: false,
                latency_ms: started.elapsed().as_millis() as i64,
                transport: "stdio".into(),
                tools: vec![],
                message: format!("无法启动命令 `{cmd_bin}`: {e}"),
            };
        }
    };

    let init_req = "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2024-11-05\",\"capabilities\":{},\"clientInfo\":{\"name\":\"CodeDeck\",\"version\":\"0.1.0\"}}}\n{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\",\"params\":{}}\n";
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(init_req.as_bytes()).await;
        let _ = stdin.flush().await;
    }

    let mut tools = Vec::new();
    let mut got_init = false;
    if let Some(stdout) = child.stdout.take() {
        let mut lines = BufReader::new(stdout).lines();
        let read_res = tokio::time::timeout(std::time::Duration::from_secs(8), async {
            while let Ok(Some(line)) = lines.next_line().await {
                if let Ok(v) = serde_json::from_str::<Value>(line.trim()) {
                    if v.get("id").and_then(|x| x.as_i64()) == Some(1) && v.get("result").is_some() {
                        got_init = true;
                    }
                    if v.get("id").and_then(|x| x.as_i64()) == Some(2) {
                        if let Some(arr) = v.pointer("/result/tools").and_then(|x| x.as_array()) {
                            for t in arr {
                                if let Some(n) = t.get("name").and_then(|x| x.as_str()) {
                                    tools.push(n.to_string());
                                }
                            }
                        }
                        break;
                    }
                }
            }
        })
        .await;
        let _ = read_res;
    }
    let _ = child.kill().await;
    let ms = started.elapsed().as_millis() as i64;
    if got_init || !tools.is_empty() {
        McpTestResult {
            ok: true,
            latency_ms: ms,
            transport: "stdio".into(),
            message: format!("stdio 握手成功，发现 {} 个工具 ({ms} ms)", tools.len()),
            tools,
        }
    } else {
        McpTestResult {
            ok: false,
            latency_ms: ms,
            transport: "stdio".into(),
            tools: vec![],
            message: "未收到有效 MCP JSON-RPC 响应（请检查命令、依赖包或超时）".into(),
        }
    }
}

fn upsert_marked_block(existing: &str, start: &str, end: &str, body: &str) -> String {
    let block = format!("{start}\n{body}\n{end}");
    if let (Some(s_idx), Some(e_idx)) = (existing.find(start), existing.find(end)) {
        if e_idx >= s_idx {
            let mut out = String::new();
            out.push_str(&existing[..s_idx]);
            out.push_str(&block);
            out.push_str(&existing[e_idx + end.len()..]);
            return out;
        }
    }
    if existing.trim().is_empty() {
        format!("{block}\n")
    } else {
        format!("{}\n\n{block}\n", existing.trim_end())
    }
}

pub fn merge_mcp_json_entry(
    db: &Database,
    agent_id: &str,
    path: &Path,
    mcp_key: &str,
    slug: &str,
    mcp_entry_json: &str,
) -> Result<(), String> {
    let existing = std::fs::read_to_string(path).unwrap_or_default();
    let _ = db.save_config_snapshot(
        agent_id,
        &path.to_string_lossy(),
        &existing,
        &format!("mcp-sync:{slug}"),
    );

    let mut root: Value = if existing.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(&existing).unwrap_or_else(|_| json!({}))
    };
    if !root.is_object() {
        root = json!({});
    }
    let server_spec: Value = serde_json::from_str(mcp_entry_json)
        .map_err(|e| format!("MCP 配置 JSON 无效: {e}"))?;

    let servers_val = root
        .as_object_mut()
        .unwrap()
        .entry(mcp_key)
        .or_insert_with(|| json!({}));
    if !servers_val.is_object() {
        *servers_val = json!({});
    }
    servers_val
        .as_object_mut()
        .unwrap()
        .insert(slug.to_string(), server_spec);

    if let Some(p) = path.parent() {
        let _ = std::fs::create_dir_all(p);
    }
    let pretty = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    std::fs::write(path, pretty).map_err(|e| format!("写入 MCP 配置失败: {e}"))?;
    Ok(())
}

pub fn remove_mcp_json_entry(path: &Path, mcp_key: &str, slug: &str) -> Result<(), String> {
    let existing = std::fs::read_to_string(path).unwrap_or_default();
    let mut root: Value = serde_json::from_str(&existing).map_err(|e| e.to_string())?;
    if let Some(servers) = root.get_mut(mcp_key).and_then(|v| v.as_object_mut()) {
        if servers.remove(slug).is_some() {
            let pretty = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
            std::fs::write(path, pretty).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Writes or updates `[mcp_servers.<slug>]` inside TOML configs (e.g. Codex CLI `~/.codex/config.toml`).
pub fn merge_mcp_toml_entry(
    db: &Database,
    agent_id: &str,
    path: &Path,
    mcp_key: &str,
    slug: &str,
    mcp_entry_json: &str,
) -> Result<(), String> {
    let existing = std::fs::read_to_string(path).unwrap_or_default();
    let _ = db.save_config_snapshot(
        agent_id,
        &path.to_string_lossy(),
        &existing,
        &format!("mcp-toml-sync:{slug}"),
    );

    let mut root: toml::Table = if existing.trim().is_empty() {
        toml::Table::new()
    } else {
        toml::from_str(&existing).unwrap_or_default()
    };

    let spec: Value = serde_json::from_str(mcp_entry_json)
        .map_err(|e| format!("MCP 配置 JSON 无效: {e}"))?;
    let mut entry = toml::Table::new();

    if let Some(cmd) = spec.get("command").and_then(|v| v.as_str()) {
        entry.insert("command".into(), toml::Value::String(cmd.to_string()));
    }
    if let Some(args) = spec.get("args").and_then(|v| v.as_array()) {
        let toml_args: Vec<toml::Value> = args
            .iter()
            .filter_map(|x| x.as_str().map(|s| toml::Value::String(s.to_string())))
            .collect();
        entry.insert("args".into(), toml::Value::Array(toml_args));
    }
    if let Some(env_map) = spec.get("env").and_then(|v| v.as_object()) {
        let mut t_env = toml::Table::new();
        for (k, v) in env_map {
            if let Some(s) = v.as_str() {
                t_env.insert(k.clone(), toml::Value::String(s.to_string()));
            }
        }
        if !t_env.is_empty() {
            entry.insert("env".into(), toml::Value::Table(t_env));
        }
    }
    if let Some(url) = spec.get("url").and_then(|v| v.as_str()) {
        entry.insert("url".into(), toml::Value::String(url.to_string()));
    }
    if let Some(hdrs) = spec.get("headers").and_then(|v| v.as_object()) {
        let mut t_hdrs = toml::Table::new();
        for (k, v) in hdrs {
            if let Some(s) = v.as_str() {
                t_hdrs.insert(k.clone(), toml::Value::String(s.to_string()));
            }
        }
        if !t_hdrs.is_empty() {
            entry.insert("http_headers".into(), toml::Value::Table(t_hdrs));
        }
    }

    let servers_val = root
        .entry(mcp_key.to_string())
        .or_insert_with(|| toml::Value::Table(toml::Table::new()));
    if !servers_val.is_table() {
        *servers_val = toml::Value::Table(toml::Table::new());
    }
    servers_val
        .as_table_mut()
        .unwrap()
        .insert(slug.to_string(), toml::Value::Table(entry));

    if let Some(p) = path.parent() {
        let _ = std::fs::create_dir_all(p);
    }
    let out = toml::to_string_pretty(&root).map_err(|e| e.to_string())?;
    std::fs::write(path, out).map_err(|e| format!("写入 TOML MCP 配置失败: {e}"))?;
    Ok(())
}

pub fn remove_mcp_toml_entry(path: &Path, mcp_key: &str, slug: &str) -> Result<(), String> {
    let existing = std::fs::read_to_string(path).unwrap_or_default();
    let mut root: toml::Table = toml::from_str(&existing).map_err(|e| e.to_string())?;
    if let Some(servers) = root.get_mut(mcp_key).and_then(|v| v.as_table_mut()) {
        if servers.remove(slug).is_some() {
            let out = toml::to_string_pretty(&root).map_err(|e| e.to_string())?;
            std::fs::write(path, out).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

pub async fn fetch_github_skill_content(url_or_repo: &str) -> Result<(String, String), String> {
    let trimmed = url_or_repo.trim();
    let client = reqwest::Client::builder()
        .user_agent(crate::account_vault::CODEDECK_UA)
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;

    let raw_url = if trimmed.starts_with("https://raw.githubusercontent.com/") {
        trimmed.to_string()
    } else if let Some(rest) = trimmed.strip_prefix("https://github.com/") {
        let parts: Vec<&str> = rest.trim_end_matches('/').split('/').collect();
        if parts.len() >= 2 {
            format!(
                "https://raw.githubusercontent.com/{}/{}/main/SKILL.md",
                parts[0], parts[1]
            )
        } else {
            return Err("无法解析 GitHub 仓库地址".into());
        }
    } else if trimmed.contains('/') && !trimmed.contains("://") {
        let parts: Vec<&str> = trimmed.split('/').collect();
        format!(
            "https://raw.githubusercontent.com/{}/{}/main/SKILL.md",
            parts[0], parts[1]
        )
    } else {
        trimmed.to_string()
    };

    let resp = client
        .get(&raw_url)
        .send()
        .await
        .map_err(|e| format!("拉取远程资产失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("远程地址返回 HTTP {}", resp.status().as_u16()));
    }
    let content = resp.text().await.map_err(|e| e.to_string())?;
    Ok((raw_url, content))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn merges_and_removes_codex_toml_mcp_entry() {
        let dir = tempdir().unwrap();
        let db = Database::open_at(&dir.path().join("mcp.db")).unwrap();
        let toml_path = dir.path().join("config.toml");
        std::fs::write(&toml_path, "model = \"gpt-6.1-sol\"\n").unwrap();

        let spec = r#"{"command":"npx","args":["-y","mcp-openai-image"],"env":{"OPENAI_BASE_URL":"https://api.66code.cc/v1"}}"#;
        merge_mcp_toml_entry(&db, "codex", &toml_path, "mcp_servers", "mcp-openai-image", spec).unwrap();

        let content = std::fs::read_to_string(&toml_path).unwrap();
        assert!(content.contains("model = \"gpt-6.1-sol\""));
        assert!(content.contains("[mcp_servers.mcp-openai-image]"));
        assert!(content.contains("command = \"npx\""));
        assert!(content.contains("OPENAI_BASE_URL = \"https://api.66code.cc/v1\""));

        remove_mcp_toml_entry(&toml_path, "mcp_servers", "mcp-openai-image").unwrap();
        let after = std::fs::read_to_string(&toml_path).unwrap();
        assert!(!after.contains("mcp-openai-image"));
    }
}
