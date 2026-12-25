use crate::agent_registry::load_all_adapters;
use crate::local_proxy::{LocalProxyState, SessionRouteBinding};
use chrono::Utc;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use tauri::Emitter;
use tauri_plugin_notification::NotificationExt;
use uuid::Uuid;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeInfo {
    pub path: String,
    pub branch: String,
    pub head: String,
    pub is_main: bool,
    pub dirty_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffFile {
    pub path: String,
    pub status: String,
    pub additions: usize,
    pub deletions: usize,
    pub patch: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PtySessionInfo {
    pub id: String,
    pub title: String,
    pub agent_id: String,
    pub project_path: String,
    pub worktree_path: String,
    pub branch: String,
    pub status: String,
    pub proxy_session_token: String,
    pub model: Option<String>,
    pub started_at: i64,
    pub exit_code: Option<i32>,
}

struct ActivePtyHandle {
    info: PtySessionInfo,
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
}

pub struct WorkspacePtyManager {
    sessions: Mutex<HashMap<String, ActivePtyHandle>>,
}

impl WorkspacePtyManager {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }

    pub fn list_sessions(&self) -> Vec<PtySessionInfo> {
        self.sessions
            .lock()
            .map(|m| {
                let mut v: Vec<PtySessionInfo> = m.values().map(|h| h.info.clone()).collect();
                v.sort_by_key(|s| std::cmp::Reverse(s.started_at));
                v
            })
            .unwrap_or_default()
    }

    #[allow(clippy::too_many_arguments)]
    pub fn spawn_session(
        &self,
        app: tauri::AppHandle,
        proxy: Arc<LocalProxyState>,
        title: String,
        agent_id: String,
        project_path: String,
        worktree_path: String,
        branch: String,
        provider_id: String,
        upstream_base_url: String,
        api_key: String,
        model: Option<String>,
        use_local_proxy: bool,
        routing_enabled: bool,
        isolated_home: Option<String>,
        initial_command: Option<String>,
        cols: u16,
        rows: u16,
    ) -> Result<PtySessionInfo, String> {
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: rows.max(12),
                cols: cols.max(40),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("openpty failed: {e}"))?;

        let adapters = load_all_adapters();
        let adapter = adapters.iter().find(|a| a.id == agent_id);

        let proxy_session_token = if use_local_proxy && !api_key.is_empty() {
            let bound = proxy.register_session(SessionRouteBinding {
                token: String::new(),
                agent_id: agent_id.clone(),
                provider_id: provider_id.clone(),
                base_url: upstream_base_url.clone(),
                api_key: api_key.clone(),
                default_model: model.clone(),
                routing_enabled,
                session_spend_yuan: 0.0,
                session_bonus_yuan: 0.0,
            });
            bound.token
        } else {
            String::new()
        };

        let proxy_port = *proxy.port.lock().unwrap();
        let effective_base = if !proxy_session_token.is_empty() {
            format!("http://127.0.0.1:{proxy_port}/s/{proxy_session_token}")
        } else {
            upstream_base_url.trim_end_matches('/').to_string()
        };

        let mut cmd = if cfg!(target_os = "windows") {
            let mut c = CommandBuilder::new("powershell.exe");
            c.arg("-NoLogo");
            c.arg("-ExecutionPolicy");
            c.arg("Bypass");
            c
        } else {
            let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
            CommandBuilder::new(shell)
        };

        let cwd = if Path::new(&worktree_path).exists() {
            PathBuf::from(&worktree_path)
        } else if Path::new(&project_path).exists() {
            PathBuf::from(&project_path)
        } else {
            dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
        };
        cmd.cwd(&cwd);

        // Process-scoped env var injection (zero global config pollution!)
        if !api_key.is_empty() {
            let bearer_val = if !proxy_session_token.is_empty() {
                format!("codedeck-session-{proxy_session_token}")
            } else {
                api_key.clone()
            };

            let bare = effective_base.trim_end_matches("/v1");
            let with_v1 = format!("{bare}/v1");

            cmd.env("ANTHROPIC_BASE_URL", bare);
            cmd.env("ANTHROPIC_AUTH_TOKEN", &bearer_val);
            cmd.env("OPENAI_BASE_URL", &with_v1);
            cmd.env("OPENAI_API_BASE", &with_v1);
            cmd.env("OPENAI_API_KEY", &bearer_val);
            cmd.env("DEEPSEEK_BASE_URL", &with_v1);
            cmd.env("DEEPSEEK_API_KEY", &bearer_val);
            cmd.env("GEMINI_API_KEY", &bearer_val);
            cmd.env("GOOGLE_GEMINI_BASE_URL", bare);
            cmd.env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
            cmd.env("DISABLE_TELEMETRY", "1");
            if let Some(ref m) = model {
                cmd.env("ANTHROPIC_MODEL", m);
                cmd.env("CODEX_MODEL", m);
            }
        }

        if let Some(ref home_dir) = isolated_home {
            if !home_dir.trim().is_empty() {
                let expanded = crate::agent_registry::expand_path(home_dir);
                let _ = std::fs::create_dir_all(&expanded);
                let exp_str = expanded.to_string_lossy().to_string();
                cmd.env("XDG_CONFIG_HOME", &exp_str);
                cmd.env("CLAUDE_CONFIG_DIR", expanded.join(".claude").to_string_lossy().to_string());
                cmd.env("CODEX_HOME", expanded.join(".codex").to_string_lossy().to_string());
                cmd.env("CODEDECK_PROFILE_HOME", &exp_str);
            }
        }

        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("spawn pty shell failed: {e}"))?;
        drop(pair.slave);

        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("clone pty reader failed: {e}"))?;
        let mut writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("take pty writer failed: {e}"))?;

        let session_id = Uuid::new_v4().to_string();
        let info = PtySessionInfo {
            id: session_id.clone(),
            title,
            agent_id: agent_id.clone(),
            project_path,
            worktree_path,
            branch,
            status: "running".into(),
            proxy_session_token: proxy_session_token.clone(),
            model,
            started_at: Utc::now().timestamp(),
            exit_code: None,
        };

        // Optionally kick off the agent using its exact resolved executable path (never bare name that hits missing PATH or .ps1!)
        let auto_cmd = initial_command.or_else(|| {
            if agent_id == "shell" {
                return None;
            }
            if let Some(resolved) = crate::agent_registry::resolve_agent_executable(&agent_id) {
                if resolved.starts_with("msix:") || resolved.starts_with("startapp:") {
                    return None;
                }
                if cfg!(target_os = "windows") {
                    let escaped = resolved.replace('\'', "''");
                    return Some(format!("& '{escaped}'"));
                }
                let escaped = resolved.replace('\'', "'\\''");
                return Some(format!("'{escaped}'"));
            }
            adapter.and_then(|a| a.binary.clone())
        });
        if let Some(launch) = auto_cmd {
            if !launch.trim().is_empty() {
                let _ = write!(writer, "{launch}\r\n");
                let _ = writer.flush();
            }
        }

        let sid_clone = session_id.clone();
        let title_for_notify = info.title.clone();
        let app_clone = app.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            let mut last_notify_ts = 0i64;
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let chunk = String::from_utf8_lossy(&buf[..n]).to_string();
                        let _ = app_clone.emit(
                            "pty:output",
                            json!({ "sessionId": sid_clone, "data": chunk }),
                        );

                        // Detect interactive approval prompts and trigger native OS notification + UI badge
                        let low = chunk.to_ascii_lowercase();
                        let now = Utc::now().timestamp();
                        if now - last_notify_ts > 15
                            && (low.contains("(y/n)")
                                || low.contains("allow once")
                                || low.contains("do you want to proceed")
                                || low.contains("approve command"))
                        {
                            last_notify_ts = now;
                            let _ = app_clone.emit(
                                "pty:status",
                                json!({ "sessionId": sid_clone, "status": "needs-approval" }),
                            );
                            let _ = app_clone
                                .notification()
                                .builder()
                                .title("CodeDeck · Agent 等待确认")
                                .body(format!("「{title_for_notify}」正在等待你批准命令执行"))
                                .show();
                        }
                    }
                    Err(_) => break,
                }
            }
            let _ = app_clone.emit(
                "pty:status",
                json!({ "sessionId": sid_clone, "status": "exited" }),
            );
        });

        let handle = ActivePtyHandle {
            info: info.clone(),
            master: pair.master,
            writer,
            child,
        };
        self.sessions
            .lock()
            .map_err(|_| "pty lock poisoned".to_string())?
            .insert(session_id, handle);

        Ok(info)
    }

    pub fn write_input(&self, session_id: &str, data: &str) -> Result<(), String> {
        let mut map = self
            .sessions
            .lock()
            .map_err(|_| "pty lock poisoned".to_string())?;
        let handle = map
            .get_mut(session_id)
            .ok_or_else(|| format!("终端会话不存在: {session_id}"))?;
        handle
            .writer
            .write_all(data.as_bytes())
            .map_err(|e| format!("写入终端失败: {e}"))?;
        let _ = handle.writer.flush();
        Ok(())
    }

    pub fn resize(&self, session_id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let map = self
            .sessions
            .lock()
            .map_err(|_| "pty lock poisoned".to_string())?;
        let handle = map
            .get(session_id)
            .ok_or_else(|| format!("终端会话不存在: {session_id}"))?;
        handle
            .master
            .resize(PtySize {
                rows: rows.max(8),
                cols: cols.max(20),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("调整终端尺寸失败: {e}"))?;
        Ok(())
    }

    pub fn close_session(&self, proxy: &LocalProxyState, session_id: &str) -> Result<(), String> {
        let mut map = self
            .sessions
            .lock()
            .map_err(|_| "pty lock poisoned".to_string())?;
        if let Some(mut handle) = map.remove(session_id) {
            let _ = handle.child.kill();
            if !handle.info.proxy_session_token.is_empty() {
                proxy.unregister_session(&handle.info.proxy_session_token);
            }
        }
        Ok(())
    }
}

fn run_git(cwd: &str, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("git");
    cmd.current_dir(cwd).args(args);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd
        .output()
        .map_err(|e| format!("执行 git {:?} 失败: {e}", args))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            format!("git {:?} 退出码 {:?}", args, out.status.code())
        } else {
            err
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

pub fn list_worktrees(repo_path: &str) -> Result<Vec<WorktreeInfo>, String> {
    let raw = run_git(repo_path, &["worktree", "list", "--porcelain"])?;
    let mut out = Vec::new();
    let mut cur_path = String::new();
    let mut cur_head = String::new();
    let mut cur_branch = String::from("detached");
    let mut idx = 0usize;

    let flush = |out: &mut Vec<WorktreeInfo>, p: &mut String, h: &mut String, b: &mut String, idx: &mut usize| {
        if !p.is_empty() {
            let dirty = run_git(p, &["status", "--porcelain"])
                .map(|s| s.lines().filter(|l| !l.trim().is_empty()).count())
                .unwrap_or(0);
            out.push(WorktreeInfo {
                path: std::mem::take(p),
                head: std::mem::take(h),
                branch: std::mem::replace(b, "detached".into()),
                is_main: *idx == 0,
                dirty_count: dirty,
            });
            *idx += 1;
        }
    };

    for line in raw.lines() {
        if line.trim().is_empty() {
            flush(&mut out, &mut cur_path, &mut cur_head, &mut cur_branch, &mut idx);
            continue;
        }
        if let Some(p) = line.strip_prefix("worktree ") {
            cur_path = p.trim().to_string();
        } else if let Some(h) = line.strip_prefix("HEAD ") {
            cur_head = h.trim().chars().take(8).collect();
        } else if let Some(b) = line.strip_prefix("branch refs/heads/") {
            cur_branch = b.trim().to_string();
        }
    }
    flush(&mut out, &mut cur_path, &mut cur_head, &mut cur_branch, &mut idx);
    Ok(out)
}

pub fn create_worktree(
    repo_path: &str,
    branch_name: &str,
    base_ref: Option<&str>,
) -> Result<WorktreeInfo, String> {
    let clean_branch: String = branch_name
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '/' {
                c
            } else {
                '-'
            }
        })
        .collect();
    if clean_branch.is_empty() {
        return Err("分支名不能为空".into());
    }

    let safe_dir_name = clean_branch.replace('/', "-");
    let repo_p = PathBuf::from(repo_path);
    let wt_root = repo_p
        .parent()
        .unwrap_or(&repo_p)
        .join(".codedeck-worktrees")
        .join(repo_p.file_name().unwrap_or_default())
        .join(&safe_dir_name);
    if let Some(parent) = wt_root.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let wt_str = wt_root.to_string_lossy().to_string();

    // Try creating a new branch worktree; fallback to checking out existing branch
    let base = base_ref.filter(|s| !s.trim().is_empty()).unwrap_or("HEAD");
    let add_res = run_git(repo_path, &["worktree", "add", "-b", &clean_branch, &wt_str, base]);
    if add_res.is_err() {
        run_git(repo_path, &["worktree", "add", &wt_str, &clean_branch])?;
    }

    // Orca-style worktree setup hook: auto-copy gitignored local .env files from main repo root
    for env_file in [".env", ".env.local", ".env.development.local"] {
        let src = repo_p.join(env_file);
        let dst = wt_root.join(env_file);
        if src.is_file() && !dst.exists() {
            let _ = std::fs::copy(&src, &dst);
        }
    }

    let list = list_worktrees(repo_path)?;
    list.into_iter()
        .find(|w| Path::new(&w.path) == wt_root || w.branch == clean_branch)
        .ok_or_else(|| "Worktree 创建后未在列表中找到".into())
}

pub fn git_stage_and_commit(
    worktree_path: &str,
    message: &str,
    stage_all: bool,
) -> Result<String, String> {
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return Err("提交说明不能为空".into());
    }
    if stage_all {
        run_git(worktree_path, &["add", "-A"])?;
    }
    run_git(worktree_path, &["commit", "-m", trimmed])
}

pub fn remove_worktree(repo_path: &str, worktree_path: &str, force: bool) -> Result<(), String> {
    let args = if force {
        vec!["worktree", "remove", "--force", worktree_path]
    } else {
        vec!["worktree", "remove", worktree_path]
    };
    run_git(repo_path, &args)?;
    Ok(())
}

pub fn get_worktree_diff(worktree_path: &str) -> Result<Vec<GitDiffFile>, String> {
    let status_raw = run_git(worktree_path, &["status", "--porcelain"])?;
    let mut files = Vec::new();

    for line in status_raw.lines() {
        if line.len() < 4 {
            continue;
        }
        let code = line[..2].trim();
        let file_path = line[3..].trim().trim_matches('"').to_string();
        let norm_status = if code.contains('?') || code.contains('A') {
            "A"
        } else if code.contains('D') {
            "D"
        } else if code.contains('R') {
            "R"
        } else {
            "M"
        };

        let patch = if norm_status == "A" && code.contains('?') {
            let full = Path::new(worktree_path).join(&file_path);
            let content = std::fs::read_to_string(&full).unwrap_or_default();
            let added: Vec<String> = content
                .lines()
                .take(200)
                .map(|l| format!("+{l}"))
                .collect();
            format!("--- /dev/null\n+++ b/{file_path}\n@@ -0,0 +1,{} @@\n{}", added.len(), added.join("\n"))
        } else {
            run_git(worktree_path, &["diff", "HEAD", "--", &file_path])
                .or_else(|_| run_git(worktree_path, &["diff", "--", &file_path]))
                .unwrap_or_default()
        };

        let mut additions = 0usize;
        let mut deletions = 0usize;
        for pl in patch.lines() {
            if pl.starts_with('+') && !pl.starts_with("+++") {
                additions += 1;
            } else if pl.starts_with('-') && !pl.starts_with("---") {
                deletions += 1;
            }
        }

        files.push(GitDiffFile {
            path: file_path,
            status: norm_status.to_string(),
            additions,
            deletions,
            patch,
        });
    }
    Ok(files)
}

pub fn open_external_tool(tool: &str, target_path: &str) -> Result<(), String> {
    let mut cmd = match tool {
        "vscode" => {
            let mut c = Command::new(if cfg!(target_os = "windows") { "cmd" } else { "code" });
            if cfg!(target_os = "windows") {
                c.args(["/C", "code", target_path]);
            } else {
                c.arg(target_path);
            }
            c
        }
        "cursor" => {
            let mut c = Command::new(if cfg!(target_os = "windows") { "cmd" } else { "cursor" });
            if cfg!(target_os = "windows") {
                c.args(["/C", "cursor", target_path]);
            } else {
                c.arg(target_path);
            }
            c
        }
        "terminal" => {
            if cfg!(target_os = "windows") {
                let mut c = Command::new("cmd");
                c.args(["/C", "start", "powershell", "-NoExit", "-Command", &format!("Set-Location '{}'", target_path.replace('\'', "''"))]);
                c
            } else if cfg!(target_os = "macos") {
                let mut c = Command::new("open");
                c.args(["-a", "Terminal", target_path]);
                c
            } else {
                let mut c = Command::new("x-terminal-emulator");
                c.current_dir(target_path);
                c
            }
        }
        _ => {
            if cfg!(target_os = "windows") {
                let mut c = Command::new("explorer");
                c.arg(target_path);
                c
            } else if cfg!(target_os = "macos") {
                let mut c = Command::new("open");
                c.arg(target_path);
                c
            } else {
                let mut c = Command::new("xdg-open");
                c.arg(target_path);
                c
            }
        }
    };

    cmd.spawn()
        .map_err(|e| format!("拉起外部工具 {tool} 失败: {e}"))?;
    Ok(())
}
