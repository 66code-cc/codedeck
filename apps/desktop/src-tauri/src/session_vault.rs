use crate::agent_registry::expand_path;
use crate::db::{ArchivedMessageRow, ArchivedSessionRow, Database};
use chrono::Utc;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::File;
use std::io::{BufRead, BufReader};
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

const SCAN_FINGERPRINTS_KEY: &str = "session_scan_fingerprints_v1";

fn file_fingerprint(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    Some(format!("{}:{mtime}", meta.len()))
}

pub fn scan_and_archive_local_sessions(db: &Database) -> Result<ScanSessionsResult, String> {
    let mut scanned_files = 0usize;
    let mut archived_sessions = 0usize;
    let mut agents_found = Vec::new();

    // Load incremental file fingerprints so unchanged 100MB+ Codex/Claude JSONL files are skipped in 0.02ms!
    let mut fingerprints: std::collections::HashMap<String, String> = db
        .get_setting(SCAN_FINGERPRINTS_KEY)
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    let mut dirty = false;

    let should_scan = |fps: &std::collections::HashMap<String, String>, p: &Path| -> Option<(String, String)> {
        let fp = file_fingerprint(p)?;
        let key = p.to_string_lossy().to_string();
        if fps.get(&key).map(|s| s.as_str()) == Some(fp.as_str()) {
            None
        } else {
            Some((key, fp))
        }
    };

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
                let Some((k, fp)) = should_scan(&fingerprints, entry.path()) else {
                    continue;
                };
                if let Some((sess, msgs)) = parse_jsonl_session("claude-code", entry.path()) {
                    if db.upsert_archived_session(&sess, &msgs).is_ok() {
                        archived_sessions += 1;
                        count += 1;
                        fingerprints.insert(k, fp);
                        dirty = true;
                    }
                } else {
                    fingerprints.insert(k, fp);
                    dirty = true;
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
                let Some((k, fp)) = should_scan(&fingerprints, entry.path()) else {
                    continue;
                };
                if let Some((sess, msgs)) = parse_jsonl_session("codex", entry.path()) {
                    if db.upsert_archived_session(&sess, &msgs).is_ok() {
                        archived_sessions += 1;
                        count += 1;
                        fingerprints.insert(k, fp);
                        dirty = true;
                    }
                } else {
                    fingerprints.insert(k, fp);
                    dirty = true;
                }
            }
        }
        if count > 0 {
            agents_found.push("codex".into());
        }
        // Post-scan integrity invariant check: record strictly redacted metadata if any Codex JSONL has orphan outputs
        let integrity_issues = crate::responses_sanitizer::scan_codex_sessions_integrity_at(&codex_root);
        if !integrity_issues.is_empty() {
            let total_inj: usize = integrity_issues.iter().map(|f| f.injection_without_call_id).sum();
            let total_orph: usize = integrity_issues.iter().map(|f| f.orphan_or_invalid_outputs).sum();
            let sample_meta: Vec<_> = integrity_issues
                .iter()
                .flat_map(|f| f.items_meta.iter().cloned())
                .take(20)
                .collect();
            let _ = db.insert_protocol_diagnostic(&crate::responses_sanitizer::ProtocolDiagnosticEvent {
                id: Uuid::new_v4().to_string(),
                ts: Utc::now().timestamp(),
                event_kind: "snapshot_repair".into(),
                app_version: env!("CARGO_PKG_VERSION").into(),
                agent_id: "codex".into(),
                client_ua: "local-session-scan".into(),
                input_len: total_inj + total_orph,
                body_bytes: 0,
                just_compacted: false,
                error_kind: Some("missing_call_id".into()),
                retry_count: 0,
                items_meta: sample_meta,
                summary_zh: format!(
                    "本地 Codex 会话巡检发现 {} 个文件包含异常工具输出（上下文注入缺 call_id {} 项、孤儿/无效输出 {} 项），建议确认后一键清理。",
                    integrity_issues.len(),
                    total_inj,
                    total_orph
                ),
            });
        }
    }

    // 3. OpenCode SQLite (~/.local/share/opencode/opencode.db) — imports real messages & parts!
    let opencode_db = expand_path("~/.local/share/opencode/opencode.db");
    if opencode_db.exists() {
        scanned_files += 1;
        if let Some((k, fp)) = should_scan(&fingerprints, &opencode_db) {
            let imported = import_opencode_sqlite(db, &opencode_db).unwrap_or(0);
            if imported > 0 {
                archived_sessions += imported;
                agents_found.push("opencode".into());
            }
            fingerprints.insert(k, fp);
            dirty = true;
        }
    }

    // 4. Gemini CLI (~/.gemini/tmp/**/chats/*.json & ~/.gemini/sessions/**/*.jsonl)
    let gemini_tmp = expand_path("~/.gemini/tmp");
    let gemini_sessions = expand_path("~/.gemini/sessions");
    let mut gemini_count = 0usize;
    if gemini_tmp.exists() {
        for entry in WalkDir::new(&gemini_tmp)
            .max_depth(5)
            .into_iter()
            .filter_map(|e| e.ok())
        {
            let ext = entry.path().extension().and_then(|s| s.to_str());
            if ext == Some("json") && entry.path().to_string_lossy().contains("chats") {
                scanned_files += 1;
                let Some((k, fp)) = should_scan(&fingerprints, entry.path()) else {
                    continue;
                };
                if let Some((sess, msgs)) = parse_gemini_chat_json(entry.path()) {
                    if db.upsert_archived_session(&sess, &msgs).is_ok() {
                        archived_sessions += 1;
                        gemini_count += 1;
                    }
                }
                fingerprints.insert(k, fp);
                dirty = true;
            }
        }
    }
    if gemini_sessions.exists() {
        for entry in WalkDir::new(&gemini_sessions)
            .max_depth(4)
            .into_iter()
            .filter_map(|e| e.ok())
        {
            if entry.path().extension().and_then(|s| s.to_str()) == Some("jsonl") {
                scanned_files += 1;
                let Some((k, fp)) = should_scan(&fingerprints, entry.path()) else {
                    continue;
                };
                if let Some((sess, msgs)) = parse_jsonl_session("gemini-cli", entry.path()) {
                    if db.upsert_archived_session(&sess, &msgs).is_ok() {
                        archived_sessions += 1;
                        gemini_count += 1;
                    }
                }
                fingerprints.insert(k, fp);
                dirty = true;
            }
        }
    }
    if gemini_count > 0 {
        agents_found.push("gemini-cli".into());
    }

    // 5. Kimi Code, ZCode, DSH, MiniMax generic JSONL directories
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
                    let Some((k, fp)) = should_scan(&fingerprints, entry.path()) else {
                        continue;
                    };
                    if let Some((sess, msgs)) = parse_jsonl_session(aid, entry.path()) {
                        if db.upsert_archived_session(&sess, &msgs).is_ok() {
                            archived_sessions += 1;
                            count += 1;
                        }
                    }
                    fingerprints.insert(k, fp);
                    dirty = true;
                }
            }
            if count > 0 {
                agents_found.push(aid.into());
            }
        }
    }

    if dirty {
        if let Ok(json_str) = serde_json::to_string(&fingerprints) {
            let _ = db.set_setting(SCAN_FINGERPRINTS_KEY, &json_str);
        }
    }

    Ok(ScanSessionsResult {
        scanned_files,
        archived_sessions,
        agents_found,
    })
}

/// P1-8: Streams JSONL line-by-line without truncating at 2,000 lines, reads native Codex `session_meta.payload.id`,
/// and distinguishes cumulative token counters (`total_token_usage`) from per-turn delta token usage.
pub(crate) fn parse_jsonl_session(
    agent_id: &str,
    path: &Path,
) -> Option<(ArchivedSessionRow, Vec<ArchivedMessageRow>)> {
    let meta = std::fs::metadata(path).ok()?;
    if meta.len() == 0 {
        return None;
    }
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file);

    let fallback_ext_id = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown")
        .to_string();
    let mut native_ext_id: Option<String> = None;
    let session_uuid = Uuid::new_v4().to_string();
    let mut messages = Vec::new();
    let mut project_path = path
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|s| s.to_str())
        .unwrap_or("unknown")
        .to_string();
    let mut branch: Option<String> = None;
    let mut delta_input_tokens = 0i64;
    let mut delta_output_tokens = 0i64;
    let mut max_cumulative_input_tokens = 0i64;
    let mut max_cumulative_output_tokens = 0i64;
    let mut first_prompt = String::new();
    let mut total_lines_seen = 0usize;
    let mut truncated = false;
    const MAX_STREAM_MESSAGES: usize = 50_000;

    for line_res in reader.lines() {
        let Ok(line) = line_res else {
            continue;
        };
        total_lines_seen += 1;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let val: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(_) => continue,
        };

        // Native Codex / Claude session ID extraction
        let event_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if event_type == "session_meta" {
            if let Some(id) = val
                .pointer("/payload/id")
                .or_else(|| val.get("id"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
            {
                native_ext_id = Some(id.trim().to_string());
            }
        } else if native_ext_id.is_none() {
            if let Some(id) = val
                .get("sessionId")
                .or_else(|| val.get("session_id"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
            {
                native_ext_id = Some(id.trim().to_string());
            }
        }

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

        // Distinguish cumulative usage snapshots (`total_token_usage`) from per-turn delta events
        if let Some(cum) = val.pointer("/payload/info/total_token_usage") {
            let inp = cum
                .get("input_tokens")
                .or_else(|| cum.get("prompt_tokens"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let outp = cum
                .get("output_tokens")
                .or_else(|| cum.get("completion_tokens"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            if inp > max_cumulative_input_tokens {
                max_cumulative_input_tokens = inp;
            }
            if outp > max_cumulative_output_tokens {
                max_cumulative_output_tokens = outp;
            }
        } else if let Some(u) = val
            .pointer("/message/usage")
            .or_else(|| val.pointer("/payload/info/last_token_usage"))
            .or_else(|| val.get("usage"))
        {
            delta_input_tokens += u
                .get("input_tokens")
                .or_else(|| u.get("prompt_tokens"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            delta_output_tokens += u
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
        if messages.len() < MAX_STREAM_MESSAGES {
            messages.push(ArchivedMessageRow {
                id: 0,
                session_uuid: session_uuid.clone(),
                role: role.into(),
                content: text,
                thinking,
                tool_name,
                ts: Utc::now().timestamp(),
            });
        } else {
            truncated = true;
        }
    }

    if messages.is_empty() {
        return None;
    }

    let ext_id = native_ext_id.unwrap_or(fallback_ext_id);
    let input_tokens = if max_cumulative_input_tokens > 0 {
        max_cumulative_input_tokens
    } else {
        delta_input_tokens
    };
    let output_tokens = if max_cumulative_output_tokens > 0 {
        max_cumulative_output_tokens
    } else {
        delta_output_tokens
    };

    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or_else(|| Utc::now().timestamp());

    let mut title = if first_prompt.is_empty() {
        format!("{agent_id} · {ext_id}")
    } else {
        first_prompt
            .lines()
            .next()
            .unwrap_or(&ext_id)
            .chars()
            .take(72)
            .collect()
    };
    if truncated {
        title = format!("{title} [已归档前 {MAX_STREAM_MESSAGES} 条 / 共 {total_lines_seen} 行]");
    }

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
            permanently_archived: !truncated,
            sync_state: if truncated { "partial_local".into() } else { "local_only".into() },
        },
        messages,
    ))
}

fn parse_gemini_chat_json(path: &Path) -> Option<(ArchivedSessionRow, Vec<ArchivedMessageRow>)> {
    let raw = std::fs::read_to_string(path).ok()?;
    let val: Value = serde_json::from_str(&raw).ok()?;
    let ext_id = val
        .get("sessionId")
        .or_else(|| val.get("id"))
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .unwrap_or_else(|| {
            path.file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("gemini")
                .to_string()
        });
    let project_path = val
        .get("projectPath")
        .or_else(|| val.get("cwd"))
        .and_then(|v| v.as_str())
        .unwrap_or("gemini")
        .to_string();
    let session_uuid = Uuid::new_v4().to_string();
    let arr = val.get("messages").and_then(|v| v.as_array())?;
    let mut messages = Vec::new();
    let mut first_prompt = String::new();
    let mut input_tokens = 0i64;
    let mut output_tokens = 0i64;

    for m in arr {
        let role_raw = m
            .get("type")
            .or_else(|| m.get("role"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let role = match role_raw {
            "user" | "human" => "user",
            "gemini" | "model" | "assistant" => "assistant",
            _ => continue,
        };
        let (text, thinking, tool_name) = extract_content_parts(m.get("content"));
        if text.is_empty() && thinking.is_none() {
            continue;
        }
        if role == "user" && first_prompt.is_empty() {
            first_prompt = text.chars().take(180).collect();
        }
        if let Some(tok) = m.get("tokens") {
            input_tokens += tok.get("input").and_then(|v| v.as_i64()).unwrap_or(0);
            output_tokens += tok.get("output").and_then(|v| v.as_i64()).unwrap_or(0);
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

    let now = Utc::now().timestamp();
    let title = if first_prompt.is_empty() {
        format!("gemini-cli · {ext_id}")
    } else {
        first_prompt.lines().next().unwrap_or(&ext_id).chars().take(72).collect()
    };

    Some((
        ArchivedSessionRow {
            uuid: session_uuid,
            agent_id: "gemini-cli".into(),
            external_session_id: ext_id,
            project_path,
            branch: None,
            title,
            first_prompt,
            message_count: messages.len() as i64,
            input_tokens,
            output_tokens,
            estimated_cost_yuan: (input_tokens as f64 / 1_000_000.0) * 1.25
                + (output_tokens as f64 / 1_000_000.0) * 5.0,
            created_at: now,
            updated_at: now,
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
            if let Some(s) = part.as_str() {
                texts.push(s.to_string());
                continue;
            }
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

pub(crate) fn import_opencode_sqlite(db: &Database, path: &Path) -> Result<usize, String> {
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id, title, directory, time_created, time_updated FROM session ORDER BY time_updated DESC")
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
        let session_uuid = Uuid::new_v4().to_string();
        let msgs = load_opencode_messages(&conn, &sid, &session_uuid);
        let first_prompt = msgs
            .iter()
            .find(|m| m.role == "user" && !m.content.is_empty())
            .map(|m| m.content.chars().take(180).collect::<String>())
            .unwrap_or_default();

        let sess = ArchivedSessionRow {
            uuid: session_uuid,
            agent_id: "opencode".into(),
            external_session_id: sid.clone(),
            project_path: dir,
            branch: None,
            title: if title.is_empty() { format!("OpenCode {sid}") } else { title },
            first_prompt,
            message_count: msgs.len() as i64,
            input_tokens: 0,
            output_tokens: 0,
            estimated_cost_yuan: 0.0,
            created_at: created,
            updated_at: updated,
            permanently_archived: true,
            sync_state: "local_only".into(),
        };
        if db.upsert_archived_session(&sess, &msgs).is_ok() {
            count += 1;
        }
    }
    Ok(count)
}

fn load_opencode_messages(
    conn: &Connection,
    session_id: &str,
    session_uuid: &str,
) -> Vec<ArchivedMessageRow> {
    let mut out = Vec::new();
    // OpenCode schema v1/v2 stores messages in `message(id, session_id, time_created, data)` and parts in `part(id, message_id, session_id, data)`
    let mut msg_roles: std::collections::HashMap<String, (String, i64, String)> =
        std::collections::HashMap::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, data, time_created FROM message WHERE session_id = ?1 ORDER BY time_created ASC",
    ) {
        if let Ok(rows) = stmt.query_map([session_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                r.get::<_, Option<i64>>(2)?.unwrap_or(0),
            ))
        }) {
            for (mid, data_str, ts) in rows.flatten() {
                let parsed: Value = serde_json::from_str(&data_str).unwrap_or(Value::Null);
                let role_raw = parsed
                    .get("role")
                    .and_then(|v| v.as_str())
                    .unwrap_or("user");
                let role = match role_raw {
                    "assistant" | "model" => "assistant",
                    "tool" => "tool",
                    _ => "user",
                }
                .to_string();
                let inline_text = parsed
                    .get("content")
                    .or_else(|| parsed.get("text"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                msg_roles.insert(mid, (role, ts, inline_text));
            }
        }
    }

    // Load parts grouped by message_id
    let mut parts_by_msg: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT message_id, data FROM part WHERE session_id = ?1 ORDER BY rowid ASC",
    ) {
        if let Ok(rows) = stmt.query_map([session_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?.unwrap_or_default(),
            ))
        }) {
            for (mid, data_str) in rows.flatten() {
                if let Ok(v) = serde_json::from_str::<Value>(&data_str) {
                    if let Some(txt) = v
                        .get("text")
                        .or_else(|| v.get("content"))
                        .and_then(|x| x.as_str())
                        .filter(|s| !s.trim().is_empty())
                    {
                        parts_by_msg.entry(mid).or_default().push(txt.trim().to_string());
                    }
                } else if !data_str.trim().is_empty() {
                    parts_by_msg.entry(mid).or_default().push(data_str.trim().to_string());
                }
            }
        }
    }

    // Fallback for simpler `message(id, session_id, role, content, created_at)` schemas
    if msg_roles.is_empty() {
        if let Ok(mut stmt) = conn.prepare(
            "SELECT role, content, created_at FROM message WHERE session_id = ?1 ORDER BY rowid ASC",
        ) {
            if let Ok(rows) = stmt.query_map([session_id], |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?.unwrap_or_else(|| "user".into()),
                    r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    r.get::<_, Option<i64>>(2)?.unwrap_or(0),
                ))
            }) {
                for (role, content, ts) in rows.flatten() {
                    if !content.trim().is_empty() {
                        out.push(ArchivedMessageRow {
                            id: 0,
                            session_uuid: session_uuid.to_string(),
                            role,
                            content: content.trim().to_string(),
                            thinking: None,
                            tool_name: None,
                            ts,
                        });
                    }
                }
                return out;
            }
        }
    }

    let mut ordered: Vec<(i64, String, String, String)> = msg_roles
        .into_iter()
        .map(|(mid, (role, ts, inline))| {
            let body = match parts_by_msg.remove(&mid) {
                Some(parts) if !parts.is_empty() => parts.join("\n"),
                _ => inline,
            };
            (ts, mid, role, body)
        })
        .collect();
    ordered.sort_by_key(|(ts, _, _, _)| *ts);

    for (ts, _, role, content) in ordered {
        if !content.trim().is_empty() {
            out.push(ArchivedMessageRow {
                id: 0,
                session_uuid: session_uuid.to_string(),
                role,
                content,
                thinking: None,
                tool_name: None,
                ts,
            });
        }
    }
    out
}

pub fn export_session(
    db: &Database,
    session_uuid: &str,
    format: &str,
) -> Result<String, String> {
    let sess = db
        .get_session_by_uuid(session_uuid)?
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
    let sess = db
        .get_session_by_uuid(session_uuid)?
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
    let sess = db
        .get_session_by_uuid(session_uuid)?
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
