use crate::agent_registry::expand_path;
use crate::db::{ArchivedMessageRow, ArchivedSessionRow, Database};
use chrono::Utc;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;
use uuid::Uuid;
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanSessionsResult {
    pub scanned_files: usize,
    pub archived_sessions: usize,
    pub agents_found: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffPackage {
    pub source_session_uuid: String,
    pub source_agent_id: String,
    pub project_path: String,
    pub handoff_prompt: String,
    pub file_summary: String,
}

pub fn scan_and_archive_local_sessions(db: &Database) -> Result<ScanSessionsResult, String> {
    let mut scanned_files = 0usize;
    let mut archived_sessions = 0usize;
    let mut agents_found = Vec::new();

    // 1. Claude Code (~/.claude/projects/**/*.jsonl) — archive permanently to defeat 30-day pruning
    let claude_root = expand_path("~/.claude/projects");
    if claude_root.exists() {
        let mut count = 0usize;
        for entry in WalkDir::new(&claude_root)
            .max_depth(4)
            .into_iter()
            .filter_map(|e| e.ok())
        {
            if entry.path().extension().and_then(|s| s.to_str()) == Some("jsonl") {
                scanned_files += 1;
                if let Some((sess, msgs)) = parse_jsonl_session("claude-code", entry.path()) {
                    if db.upsert_archived_session(&sess, &msgs).is_ok() {
                        archived_sessions += 1;
                        count += 1;
                    }
                }
            }
        }
        if count > 0 {
            agents_found.push("claude-code".into());
        }
    }

    // 2. Codex CLI (~/.codex/sessions/**/*.jsonl)
    let codex_root = expand_path("~/.codex/sessions");
    if codex_root.exists() {
        let mut count = 0usize;
        for entry in WalkDir::new(&codex_root)
            .max_depth(5)
            .into_iter()
            .filter_map(|e| e.ok())
        {
            if entry.path().extension().and_then(|s| s.to_str()) == Some("jsonl") {
                scanned_files += 1;
                if let Some((sess, msgs)) = parse_jsonl_session("codex", entry.path()) {
                    if db.upsert_archived_session(&sess, &msgs).is_ok() {
                        archived_sessions += 1;
                        count += 1;
                    }
                }
            }
        }
        if count > 0 {
            agents_found.push("codex".into());
        }
    }

    // 3. OpenCode SQLite (~/.local/share/opencode/opencode.db)
    let opencode_db = expand_path("~/.local/share/opencode/opencode.db");
    if opencode_db.exists() {
        scanned_files += 1;
        let imported = import_opencode_sqlite(db, &opencode_db).unwrap_or(0);
        if imported > 0 {
            archived_sessions += imported;
            agents_found.push("opencode".into());
        }
    }

    // 4. Kimi Code, ZCode, DSH, MiniMax generic JSONL directories
    for (aid, dir_tpl) in [
        ("kimi-code", "~/.config/kimi/sessions"),
        ("zcode-cli", "~/.zcode/v2/sessions"),
        ("dsh", "~/.dsh/sessions"),
        ("minimax-code", "~/.mcode/sessions"),
    ] {
        let root = expand_path(dir_tpl);
        if root.exists() {
            let mut count = 0usize;
            for entry in WalkDir::new(&root)
                .max_depth(4)
                .into_iter()
                .filter_map(|e| e.ok())
            {
                if entry.path().extension().and_then(|s| s.to_str()) == Some("jsonl") {
                    scanned_files += 1;
                    if let Some((sess, msgs)) = parse_jsonl_session(aid, entry.path()) {
                        if db.upsert_archived_session(&sess, &msgs).is_ok() {
                            archived_sessions += 1;
                            count += 1;
                        }
                    }
                }
            }
            if count > 0 {
                agents_found.push(aid.into());
            }
        }
    }

    Ok(ScanSessionsResult {
        scanned_files,
        archived_sessions,
        agents_found,
    })
}

fn parse_jsonl_session(
    agent_id: &str,
    path: &Path,
) -> Option<(ArchivedSessionRow, Vec<ArchivedMessageRow>)> {
    let meta = std::fs::metadata(path).ok()?;
    if meta.len() == 0 || meta.len() > 25 * 1024 * 1024 {
        return None;
    }
    let raw = std::fs::read_to_string(path).ok()?;
    let ext_id = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown")
        .to_string();
    let session_uuid = Uuid::new_v4().to_string();
    let mut messages = Vec::new();
    let mut project_path = path
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|s| s.to_str())
        .unwrap_or("unknown")
        .to_string();
    let mut branch: Option<String> = None;
    let mut input_tokens = 0i64;
    let mut output_tokens = 0i64;
    let mut first_prompt = String::new();

    for line in raw.lines().take(2000) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let val: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(_) => continue,
        };

        if let Some(cwd) = val
            .get("cwd")
            .or_else(|| val.pointer("/payload/cwd"))
            .and_then(|v| v.as_str())
        {
            if !cwd.is_empty() {
                project_path = cwd.to_string();
            }
        }
        if let Some(br) = val
            .get("gitBranch")
            .or_else(|| val.pointer("/payload/git/branch"))
            .and_then(|v| v.as_str())
        {
            branch = Some(br.to_string());
        }

        if let Some(u) = val
            .pointer("/message/usage")
            .or_else(|| val.get("usage"))
            .or_else(|| val.pointer("/payload/info/total_token_usage"))
        {
            input_tokens += u
                .get("input_tokens")
                .or_else(|| u.get("prompt_tokens"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            output_tokens += u
                .get("output_tokens")
                .or_else(|| u.get("completion_tokens"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
        }

        let role_raw = val
            .pointer("/message/role")
            .or_else(|| val.pointer("/payload/role"))
            .or_else(|| val.get("role"))
            .or_else(|| val.get("type"))
            .and_then(|v| v.as_str())
            .unwrap_or("");

        let role = match role_raw {
            "user" | "human" => "user",
            "assistant" | "model" => "assistant",
            "tool" | "tool_result" => "tool",
            _ => continue,
        };

        let content_node = val
            .pointer("/message/content")
            .or_else(|| val.pointer("/payload/content"))
            .or_else(|| val.get("content"));

        let (text, thinking, tool_name) = extract_content_parts(content_node);
        if text.is_empty() && thinking.is_none() && tool_name.is_none() {
            continue;
        }
        if role == "user" && first_prompt.is_empty() && !text.is_empty() {
            first_prompt = text.chars().take(180).collect();
        }
        messages.push(ArchivedMessageRow {
            id: 0,
            session_uuid: session_uuid.clone(),
            role: role.into(),
            content: text,
            thinking,
            tool_name,
            ts: Utc::now().timestamp(),
        });
    }

    if messages.is_empty() {
        return None;
    }

    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or_else(|| Utc::now().timestamp());

    let title = if first_prompt.is_empty() {
        format!("{agent_id} · {ext_id}")
    } else {
        first_prompt.lines().next().unwrap_or(&ext_id).chars().take(72).collect()
    };

    let est_cost =
        (input_tokens as f64 / 1_000_000.0) * 3.0 + (output_tokens as f64 / 1_000_000.0) * 15.0;

    Some((
        ArchivedSessionRow {
            uuid: session_uuid,
            agent_id: agent_id.to_string(),
            external_session_id: ext_id,
            project_path,
            branch,
            title,
            first_prompt,
            message_count: messages.len() as i64,
            input_tokens,
            output_tokens,
            estimated_cost_yuan: est_cost,
            created_at: mtime,
            updated_at: mtime,
            permanently_archived: true,
            sync_state: "local_only".into(),
        },
        messages,
    ))
}

fn extract_content_parts(node: Option<&Value>) -> (String, Option<String>, Option<String>) {
    let Some(v) = node else {
        return (String::new(), None, None);
    };
    if let Some(s) = v.as_str() {
        return (s.trim().to_string(), None, None);
    }
    if let Some(arr) = v.as_array() {
        let mut texts = Vec::new();
        let mut thinks = Vec::new();
        let mut tool = None;
        for part in arr {
            let ptype = part.get("type").and_then(|t| t.as_str()).unwrap_or("");
            if ptype == "thinking" {
                if let Some(t) = part.get("thinking").or_else(|| part.get("text")).and_then(|x| x.as_str()) {
                    thinks.push(t.to_string());
                }
            } else if ptype == "tool_use" {
                tool = part.get("name").and_then(|x| x.as_str()).map(str::to_string);
            } else if let Some(t) = part
                .get("text")
                .or_else(|| part.get("input_text"))
                .or_else(|| part.get("output_text"))
                .and_then(|x| x.as_str())
            {
                texts.push(t.to_string());
            }
        }
        let thinking = if thinks.is_empty() {
            None
        } else {
            Some(thinks.join("\n"))
        };
        return (texts.join("\n").trim().to_string(), thinking, tool);
    }
    (String::new(), None, None)
}

fn import_opencode_sqlite(db: &Database, path: &Path) -> Result<usize, String> {
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id, title, directory, time_created, time_updated FROM session LIMIT 100")
        .map_err(|e| e.to_string())?;
    let mut count = 0usize;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                r.get::<_, Option<i64>>(3)?.unwrap_or(0),
                r.get::<_, Option<i64>>(4)?.unwrap_or(0),
            ))
        })
        .map_err(|e| e.to_string())?;

    for item in rows.flatten() {
        let (sid, title, dir, created, updated) = item;
        let sess = ArchivedSessionRow {
            uuid: Uuid::new_v4().to_string(),
            agent_id: "opencode".into(),
            external_session_id: sid.clone(),
            project_path: dir,
            branch: None,
            title: if title.is_empty() { format!("OpenCode {sid}") } else { title },
            first_prompt: String::new(),
            message_count: 1,
            input_tokens: 0,
            output_tokens: 0,
            estimated_cost_yuan: 0.0,
            created_at: created,
            updated_at: updated,
            permanently_archived: true,
            sync_state: "local_only".into(),
        };
        if db.upsert_archived_session(&sess, &[]).is_ok() {
            count += 1;
        }
    }
    Ok(count)
}

pub fn export_session(
    db: &Database,
    session_uuid: &str,
    format: &str,
) -> Result<String, String> {
    let all = db.search_sessions(None, None, 500)?;
    let sess = all
        .into_iter()
        .find(|s| s.uuid == session_uuid)
        .ok_or_else(|| "会话不存在".to_string())?;
    let msgs = db.get_session_messages(session_uuid)?;

    if format == "html" {
        let mut blocks = String::new();
        for m in &msgs {
            let escaped = html_escape(&m.content);
            blocks.push_str(&format!(
                "<article class='msg {}'><header>{}</header><pre>{}</pre></article>",
                m.role, m.role, escaped
            ));
        }
        return Ok(format!(
            "<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'><title>{}</title><style>body{{background:#0d0d0f;color:#ededee;font-family:system-ui,sans-serif;max-width:860px;margin:32px auto;padding:0 20px}}article{{background:#18181c;border-radius:10px;padding:16px;margin:12px 0}}header{{color:#8fa8ff;font-size:12px;text-transform:uppercase;margin-bottom:8px}}pre{{white-space:pre-wrap;font-family:ui-monospace,monospace;font-size:13px;margin:0}}</style></head><body><h1>{}</h1><p>Agent: {} | Project: {}</p>{}</body></html>",
            html_escape(&sess.title),
            html_escape(&sess.title),
            sess.agent_id,
            html_escape(&sess.project_path),
            blocks
        ));
    }

    let mut md = format!(
        "# {}\n\n- **Agent**: `{}`\n- **Project**: `{}`\n- **Messages**: {}\n- **Tokens**: {} in / {} out\n\n---\n\n",
        sess.title, sess.agent_id, sess.project_path, sess.message_count, sess.input_tokens, sess.output_tokens
    );
    for m in msgs {
        md.push_str(&format!("### {}\n\n", m.role.to_uppercase()));
        if let Some(t) = m.thinking {
            md.push_str(&format!("<details><summary>Thinking</summary>\n\n{t}\n\n</details>\n\n"));
        }
        md.push_str(&m.content);
        md.push_str("\n\n---\n\n");
    }
    Ok(md)
}

pub fn build_handoff_package(db: &Database, session_uuid: &str) -> Result<HandoffPackage, String> {
    let all = db.search_sessions(None, None, 500)?;
    let sess = all
        .into_iter()
        .find(|s| s.uuid == session_uuid)
        .ok_or_else(|| "会话不存在".to_string())?;
    let msgs = db.get_session_messages(session_uuid)?;

    let recent_user: Vec<String> = msgs
        .iter()
        .filter(|m| m.role == "user")
        .rev()
        .take(3)
        .map(|m| m.content.chars().take(360).collect())
        .collect();
    let last_assistant = msgs
        .iter()
        .rev()
        .find(|m| m.role == "assistant")
        .map(|m| m.content.chars().take(600).collect::<String>())
        .unwrap_or_default();

    let file_summary = if Path::new(&sess.project_path).exists() {
        crate::workspace_pty::get_worktree_diff(&sess.project_path)
            .map(|files| {
                if files.is_empty() {
                    "当前工作区无未提交变更".into()
                } else {
                    files
                        .iter()
                        .take(15)
                        .map(|f| format!("[{}] {} (+{} -{})", f.status, f.path, f.additions, f.deletions))
                        .collect::<Vec<_>>()
                        .join("\n")
                }
            })
            .unwrap_or_else(|_| "非 Git 目录或无法读取状态".into())
    } else {
        "项目目录未在本机找到".into()
    };

    let handoff_prompt = format!(
        "## Cross-Agent Handoff Context (Generated by CodeDeck)\n\n\
         - **Previous Agent**: {}\n\
         - **Project Path**: {}\n\
         - **Session Title**: {}\n\n\
         ### Recent User Goals\n{}\n\n\
         ### Latest Assistant Progress\n{}\n\n\
         ### Current Working Tree Changes\n{}\n\n\
         Please review the current workspace state and continue from here.",
        sess.agent_id,
        sess.project_path,
        sess.title,
        recent_user
            .into_iter()
            .rev()
            .enumerate()
            .map(|(i, s)| format!("{}. {}", i + 1, s))
            .collect::<Vec<_>>()
            .join("\n"),
        last_assistant,
        file_summary
    );

    Ok(HandoffPackage {
        source_session_uuid: sess.uuid,
        source_agent_id: sess.agent_id,
        project_path: sess.project_path,
        handoff_prompt,
        file_summary,
    })
}

pub fn build_resume_command(db: &Database, session_uuid: &str) -> Result<(String, String, String), String> {
    let sessions = db.search_sessions(None, None, 500)?;
    let sess = sessions
        .into_iter()
        .find(|s| s.uuid == session_uuid)
        .ok_or_else(|| "会话不存在".to_string())?;
    let adapters = crate::agent_registry::load_all_adapters();
    let tpl = adapters
        .iter()
        .find(|a| a.id == sess.agent_id)
        .and_then(|a| a.session.resume_command.clone())
        .unwrap_or_else(|| match sess.agent_id.as_str() {
            "claude-code" => "claude --resume {sessionId}".into(),
            "codex" => "codex resume {sessionId}".into(),
            "opencode" => "opencode -s {sessionId}".into(),
            "kimi-code" => "kimi --resume {sessionId}".into(),
            _ => String::new(),
        });
    let cmd = if tpl.is_empty() {
        adapters
            .iter()
            .find(|a| a.id == sess.agent_id)
            .and_then(|a| a.binary.clone())
            .unwrap_or_default()
    } else {
        tpl.replace("{sessionId}", &sess.external_session_id)
    };
    Ok((sess.agent_id, sess.project_path, cmd))
}

fn html_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}
