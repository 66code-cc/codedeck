use crate::agent_registry::{expand_path, load_all_adapters};
use crate::db::{sha256_hex, Database, InstalledAssetRow};
use crate::security::{scan_files, ScannableFile, SecurityScanReport};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use uuid::Uuid;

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
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallAssetOutcome {
    pub installed: bool,
    pub scan_report: SecurityScanReport,
    pub asset: Option<InstalledAssetRow>,
    pub synced_paths: Vec<String>,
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

    let safe_slug: String = req
        .slug
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect();
    let local_dir = assets_store_dir().join(&req.kind).join(&safe_slug);
    std::fs::create_dir_all(&local_dir).map_err(|e| format!("创建资产目录失败: {e}"))?;
    let local_file = local_dir.join(filename);
    std::fs::write(&local_file, &req.content).map_err(|e| format!("保存本地资产失败: {e}"))?;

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
                    if mpath.ends_with(".json") {
                        let target = expand_path(mpath);
                        let key = adapter
                            .assets
                            .mcp_json_key
                            .as_deref()
                            .unwrap_or("mcpServers");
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

fn merge_mcp_json_entry(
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
