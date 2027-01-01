use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

/// Forward-compatible sync abstraction for Phase 2 opt-in E2EE conversation & full-state sync.
#[allow(dead_code)]
pub trait E2EECryptoLayer: Send + Sync {
    fn encrypt(&self, plaintext: &[u8]) -> Result<Vec<u8>, String>;
    fn decrypt(&self, ciphertext: &[u8]) -> Result<Vec<u8>, String>;
}

/// Forward-compatible sync provider trait.
/// V1 enables D1 manifest sync for non-sensitive assets/favorites/routing presets while
/// keeping conversations strictly `local_only` until user opt-in E2EE sync launches in V2.
#[allow(dead_code)]
pub trait SyncProvider: Send + Sync {
    fn provider_name(&self) -> &'static str;
    fn supports_conversations(&self) -> bool {
        false
    }
}

pub struct LocalOnlySyncStub;
impl SyncProvider for LocalOnlySyncStub {
    fn provider_name(&self) -> &'static str {
        "local-first-v1"
    }
}

fn default_api_format() -> String {
    "auto".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderRow {
    pub id: String,
    pub name: String,
    pub kind: String,
    #[serde(default = "default_api_format")]
    pub api_format: String,
    pub base_url: String,
    pub api_key_masked: String,
    pub keychain_ref: String,
    pub enabled: bool,
    pub priority: i32,
    pub is_builtin_66code: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProfileRow {
    pub id: String,
    pub agent_id: String,
    pub name: String,
    pub mode: String,
    pub provider_id: Option<String>,
    pub api_key_id: Option<i64>,
    pub model: Option<String>,
    pub isolated_home_dir: Option<String>,
    pub active: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigSnapshotRow {
    pub id: String,
    pub agent_id: String,
    pub file_path: String,
    pub original_content: String,
    pub reason: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutingRuleRow {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub match_intent: String,
    pub source_pattern: String,
    pub target_model: String,
    pub target_provider_id: String,
    pub estimated_savings_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyLogRow {
    pub id: String,
    pub ts: i64,
    pub session_token: Option<String>,
    pub agent_id: String,
    pub requested_model: String,
    pub routed_model: String,
    pub provider_id: String,
    pub status_code: i32,
    pub ttft_ms: i64,
    pub duration_ms: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    #[serde(default)]
    pub cache_read_tokens: i64,
    #[serde(default)]
    pub cache_write_tokens: i64,
    #[serde(default)]
    pub translated_protocol: Option<String>,
    pub estimated_cost_yuan: f64,
    pub route_reason: String,
    pub error_hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyAnalyticsDaily {
    pub day: String,
    pub requests: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cost_yuan: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyAnalyticsModel {
    pub model: String,
    pub requests: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cost_yuan: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyAnalyticsAgent {
    pub agent_id: String,
    pub requests: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cost_yuan: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyAnalytics {
    pub total_requests: i64,
    pub total_input_tokens: i64,
    pub total_output_tokens: i64,
    pub total_cache_read_tokens: i64,
    pub total_cost_yuan: f64,
    pub daily: Vec<ProxyAnalyticsDaily>,
    pub by_model: Vec<ProxyAnalyticsModel>,
    pub by_agent: Vec<ProxyAnalyticsAgent>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerRow {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub transport: String,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub env: std::collections::HashMap<String, String>,
    pub url: Option<String>,
    pub headers: std::collections::HashMap<String, String>,
    pub enabled: bool,
    pub synced_agents: Vec<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceProjectRow {
    pub id: String,
    pub name: String,
    pub root_path: String,
    pub default_branch: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchivedSessionRow {
    pub uuid: String,
    pub agent_id: String,
    pub external_session_id: String,
    pub project_path: String,
    pub branch: Option<String>,
    pub title: String,
    pub first_prompt: String,
    pub message_count: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub estimated_cost_yuan: f64,
    pub created_at: i64,
    pub updated_at: i64,
    pub permanently_archived: bool,
    pub sync_state: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchivedMessageRow {
    pub id: i64,
    pub session_uuid: String,
    pub role: String,
    pub content: String,
    pub thinking: Option<String>,
    pub tool_name: Option<String>,
    pub ts: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledAssetRow {
    pub uuid: String,
    pub kind: String,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub version: String,
    pub source_type: String,
    pub source_url: Option<String>,
    pub local_path: String,
    pub content_hash: String,
    pub synced_agents: Vec<String>,
    pub security_verdict: String,
    pub enabled: bool,
    pub updated_at: i64,
    pub sync_state: String,
    #[serde(default)]
    pub restricted_tier: Option<String>,
    #[serde(default)]
    pub bound_model: Option<String>,
}

pub struct Database {
    conn: Mutex<Connection>,
    pub device_id: String,
    pub db_path: PathBuf,
}

impl Database {
    pub fn open_default() -> Result<Self, String> {
        let base_dir = dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".codedeck");
        std::fs::create_dir_all(&base_dir).map_err(|e| format!("create ~/.codedeck: {e}"))?;
        let db_path = base_dir.join("vault.db");
        Self::open_at(&db_path)
    }

    pub fn open_at(db_path: &Path) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("create db parent: {e}"))?;
        }
        let conn = Connection::open(db_path).map_err(|e| format!("open sqlite: {e}"))?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;
            PRAGMA synchronous = NORMAL;

            CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS providers (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                kind TEXT NOT NULL,
                base_url TEXT NOT NULL,
                api_key_masked TEXT NOT NULL DEFAULT '',
                keychain_ref TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                priority INTEGER NOT NULL DEFAULT 100,
                is_builtin_66code INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS agent_profiles (
                id TEXT PRIMARY KEY,
                uuid TEXT UNIQUE NOT NULL,
                device_id TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                name TEXT NOT NULL,
                mode TEXT NOT NULL,
                provider_id TEXT,
                api_key_id INTEGER,
                model TEXT,
                isolated_home_dir TEXT,
                active INTEGER NOT NULL DEFAULT 0,
                content_hash TEXT NOT NULL DEFAULT '',
                sync_state TEXT NOT NULL DEFAULT 'local_only',
                updated_at INTEGER NOT NULL,
                deleted_at INTEGER
            );

            CREATE TABLE IF NOT EXISTS config_snapshots (
                id TEXT PRIMARY KEY,
                agent_id TEXT NOT NULL,
                file_path TEXT NOT NULL,
                original_content TEXT NOT NULL,
                reason TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS routing_rules (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                match_intent TEXT NOT NULL,
                source_pattern TEXT NOT NULL,
                target_model TEXT NOT NULL,
                target_provider_id TEXT NOT NULL,
                estimated_savings_pct REAL NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS proxy_usage_logs (
                id TEXT PRIMARY KEY,
                ts INTEGER NOT NULL,
                session_token TEXT,
                agent_id TEXT NOT NULL,
                requested_model TEXT NOT NULL,
                routed_model TEXT NOT NULL,
                provider_id TEXT NOT NULL,
                status_code INTEGER NOT NULL,
                ttft_ms INTEGER NOT NULL DEFAULT 0,
                duration_ms INTEGER NOT NULL DEFAULT 0,
                input_tokens INTEGER NOT NULL DEFAULT 0,
                output_tokens INTEGER NOT NULL DEFAULT 0,
                estimated_cost_yuan REAL NOT NULL DEFAULT 0,
                route_reason TEXT NOT NULL DEFAULT 'direct',
                error_hint TEXT
            );

            CREATE TABLE IF NOT EXISTS workspaces (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                root_path TEXT UNIQUE NOT NULL,
                default_branch TEXT NOT NULL DEFAULT 'main',
                created_at INTEGER NOT NULL
            );

            -- V2-ready conversation archive table (strictly local_only in V1)
            CREATE TABLE IF NOT EXISTS sessions (
                uuid TEXT PRIMARY KEY,
                device_id TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                external_session_id TEXT NOT NULL,
                project_path TEXT NOT NULL,
                branch TEXT,
                title TEXT NOT NULL,
                first_prompt TEXT NOT NULL DEFAULT '',
                message_count INTEGER NOT NULL DEFAULT 0,
                input_tokens INTEGER NOT NULL DEFAULT 0,
                output_tokens INTEGER NOT NULL DEFAULT 0,
                estimated_cost_yuan REAL NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                deleted_at INTEGER,
                content_hash TEXT NOT NULL DEFAULT '',
                permanently_archived INTEGER NOT NULL DEFAULT 1,
                sync_state TEXT NOT NULL DEFAULT 'local_only',
                UNIQUE(agent_id, external_session_id)
            );

            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_uuid TEXT NOT NULL REFERENCES sessions(uuid) ON DELETE CASCADE,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                thinking TEXT,
                tool_name TEXT,
                ts INTEGER NOT NULL
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
                session_uuid UNINDEXED,
                content,
                thinking,
                tokenize='unicode61'
            );

            CREATE TABLE IF NOT EXISTS installed_assets (
                uuid TEXT PRIMARY KEY,
                device_id TEXT NOT NULL,
                kind TEXT NOT NULL,
                slug TEXT UNIQUE NOT NULL,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                version TEXT NOT NULL DEFAULT '0.1.0',
                source_type TEXT NOT NULL,
                source_url TEXT,
                local_path TEXT NOT NULL,
                content_hash TEXT NOT NULL,
                synced_agents_json TEXT NOT NULL DEFAULT '[]',
                security_verdict TEXT NOT NULL DEFAULT 'safe',
                enabled INTEGER NOT NULL DEFAULT 1,
                updated_at INTEGER NOT NULL,
                deleted_at INTEGER,
                sync_state TEXT NOT NULL DEFAULT 'pending'
            );

            CREATE TABLE IF NOT EXISTS mcp_servers (
                id TEXT PRIMARY KEY,
                slug TEXT UNIQUE NOT NULL,
                name TEXT NOT NULL,
                transport TEXT NOT NULL DEFAULT 'stdio',
                command TEXT,
                args_json TEXT NOT NULL DEFAULT '[]',
                env_json TEXT NOT NULL DEFAULT '{}',
                url TEXT,
                headers_json TEXT NOT NULL DEFAULT '{}',
                enabled INTEGER NOT NULL DEFAULT 1,
                synced_agents_json TEXT NOT NULL DEFAULT '[]',
                updated_at INTEGER NOT NULL
            );

            -- Strictly redacted protocol diagnostic events (zero prompts, zero tool outputs)
            CREATE TABLE IF NOT EXISTS protocol_diagnostics (
                id TEXT PRIMARY KEY,
                ts INTEGER NOT NULL,
                event_kind TEXT NOT NULL,
                app_version TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                client_ua TEXT NOT NULL,
                input_len INTEGER NOT NULL DEFAULT 0,
                body_bytes INTEGER NOT NULL DEFAULT 0,
                just_compacted INTEGER NOT NULL DEFAULT 0,
                error_kind TEXT,
                retry_count INTEGER NOT NULL DEFAULT 0,
                items_meta_json TEXT NOT NULL DEFAULT '[]',
                summary_zh TEXT NOT NULL DEFAULT '',
                resolved INTEGER NOT NULL DEFAULT 0
            );
            ",
        )
        .map_err(|e| format!("init schema: {e}"))?;

        // Idempotent forward-compatible column migrations for existing vault.db files
        let _ = conn.execute("ALTER TABLE providers ADD COLUMN api_format TEXT NOT NULL DEFAULT 'auto'", []);
        let _ = conn.execute("ALTER TABLE proxy_usage_logs ADD COLUMN cache_read_tokens INTEGER NOT NULL DEFAULT 0", []);
        let _ = conn.execute("ALTER TABLE proxy_usage_logs ADD COLUMN cache_write_tokens INTEGER NOT NULL DEFAULT 0", []);
        let _ = conn.execute("ALTER TABLE proxy_usage_logs ADD COLUMN translated_protocol TEXT", []);
        let _ = conn.execute("ALTER TABLE installed_assets ADD COLUMN restricted_tier TEXT", []);
        let _ = conn.execute("ALTER TABLE installed_assets ADD COLUMN bound_model TEXT", []);

        let now = Utc::now().timestamp();
        let existing_device: Option<String> = conn
            .query_row(
                "SELECT value FROM app_settings WHERE key = 'device_id'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| format!("read device_id: {e}"))?;
        let device_id = match existing_device {
            Some(id) => id,
            None => {
                let id = Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO app_settings(key, value, updated_at) VALUES ('device_id', ?1, ?2)",
                    params![id, now],
                )
                .map_err(|e| format!("insert device_id: {e}"))?;
                id
            }
        };

        // Seed built-in 66code first-class provider and smart tier-saving presets if empty
        let provider_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM providers", [], |r| r.get(0))
            .unwrap_or(0);
        if provider_count == 0 {
            conn.execute(
                "INSERT INTO providers(id, name, kind, base_url, api_key_masked, keychain_ref, enabled, priority, is_builtin_66code, updated_at)
                 VALUES ('66code-official', '66code (主力直连)', '66code', 'https://api.66code.cc', '', 'provider:66code-official', 1, 1, 1, ?1)",
                params![now],
            )
            .map_err(|e| format!("seed provider: {e}"))?;
        }

        let rule_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM routing_rules", [], |r| r.get(0))
            .unwrap_or(0);
        if rule_count == 0 {
            let defaults = [
                (
                    "rule-cc-subagent-lite",
                    "Claude Code 子任务/摘要自动走轻享档（省 75%）",
                    1,
                    "subagent",
                    "claude-sonnet-*",
                    "claude-sonnet-5-轻享",
                    "66code-official",
                    75.0,
                ),
                (
                    "rule-cc-compact-lite",
                    "长上下文自动压缩走轻享档（省 78%）",
                    1,
                    "compact",
                    "claude-opus-*",
                    "claude-sonnet-5-轻享",
                    "66code-official",
                    78.0,
                ),
                (
                    "rule-codex-legacy-fix",
                    "自动修正旧版 gpt-5.5 别名 → gpt-6.1-sol（防 503）",
                    1,
                    "model-alias",
                    "gpt-5.5",
                    "gpt-6.1-sol",
                    "66code-official",
                    0.0,
                ),
                (
                    "rule-fast-deepseek",
                    "轻量快速查询分流 DeepSeek-V4.1-Flash（省 85%）",
                    0,
                    "fast",
                    "claude-haiku-*",
                    "DeepSeek-V4.1-Flash",
                    "66code-official",
                    85.0,
                ),
            ];
            for (id, name, enabled, intent, pat, target, pid, pct) in defaults {
                conn.execute(
                    "INSERT INTO routing_rules(id, name, enabled, match_intent, source_pattern, target_model, target_provider_id, estimated_savings_pct)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                    params![id, name, enabled, intent, pat, target, pid, pct],
                )
                .map_err(|e| format!("seed routing rule: {e}"))?;
            }
        }

        Ok(Self {
            conn: Mutex::new(conn),
            device_id,
            db_path: db_path.to_path_buf(),
        })
    }

    pub fn get_setting(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        conn.query_row(
            "SELECT value FROM app_settings WHERE key = ?1",
            params![key],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let now = Utc::now().timestamp();
        conn.execute(
            "INSERT INTO app_settings(key, value, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![key, value, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_setting(&self, key: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        conn.execute("DELETE FROM app_settings WHERE key = ?1", params![key])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn clear_66code_provider_binding(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let now = Utc::now().timestamp();
        conn.execute(
            "UPDATE providers SET api_key_masked = '', enabled = 0, updated_at = ?1 WHERE id = '66code-official' OR is_builtin_66code = 1",
            params![now],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM app_settings WHERE key = 'sixsixcode_selected_key_id'",
            [],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_providers(&self) -> Result<Vec<ProviderRow>, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, name, kind, api_format, base_url, api_key_masked, keychain_ref, enabled, priority, is_builtin_66code, updated_at FROM providers ORDER BY priority ASC, updated_at DESC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(ProviderRow {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    kind: r.get(2)?,
                    api_format: r.get::<_, Option<String>>(3)?.unwrap_or_else(|| "auto".into()),
                    base_url: r.get(4)?,
                    api_key_masked: r.get(5)?,
                    keychain_ref: r.get(6)?,
                    enabled: r.get::<_, i32>(7)? != 0,
                    priority: r.get(8)?,
                    is_builtin_66code: r.get::<_, i32>(9)? != 0,
                    updated_at: r.get(10)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    pub fn upsert_provider(&self, row: &ProviderRow) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let api_fmt = if row.api_format.trim().is_empty() {
            "auto"
        } else {
            row.api_format.as_str()
        };
        conn.execute(
            "INSERT INTO providers(id, name, kind, api_format, base_url, api_key_masked, keychain_ref, enabled, priority, is_builtin_66code, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                kind = excluded.kind,
                api_format = excluded.api_format,
                base_url = excluded.base_url,
                api_key_masked = excluded.api_key_masked,
                enabled = excluded.enabled,
                priority = excluded.priority,
                updated_at = excluded.updated_at",
            params![
                row.id,
                row.name,
                row.kind,
                api_fmt,
                row.base_url,
                row.api_key_masked,
                row.keychain_ref,
                if row.enabled { 1 } else { 0 },
                row.priority,
                if row.is_builtin_66code { 1 } else { 0 },
                row.updated_at
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_provider(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        conn.execute(
            "DELETE FROM providers WHERE id = ?1 AND is_builtin_66code = 0",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn save_config_snapshot(
        &self,
        agent_id: &str,
        file_path: &str,
        original_content: &str,
        reason: &str,
    ) -> Result<ConfigSnapshotRow, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let row = ConfigSnapshotRow {
            id: Uuid::new_v4().to_string(),
            agent_id: agent_id.to_string(),
            file_path: file_path.to_string(),
            original_content: original_content.to_string(),
            reason: reason.to_string(),
            created_at: Utc::now().timestamp(),
        };
        conn.execute(
            "INSERT INTO config_snapshots(id, agent_id, file_path, original_content, reason, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                row.id,
                row.agent_id,
                row.file_path,
                row.original_content,
                row.reason,
                row.created_at
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(row)
    }

    pub fn list_config_snapshots(
        &self,
        agent_id: Option<&str>,
    ) -> Result<Vec<ConfigSnapshotRow>, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let mut results = Vec::new();
        if let Some(aid) = agent_id {
            let mut stmt = conn
                .prepare("SELECT id, agent_id, file_path, original_content, reason, created_at FROM config_snapshots WHERE agent_id = ?1 ORDER BY created_at DESC LIMIT 50")
                .map_err(|e| e.to_string())?;
            let iter = stmt
                .query_map(params![aid], |r| {
                    Ok(ConfigSnapshotRow {
                        id: r.get(0)?,
                        agent_id: r.get(1)?,
                        file_path: r.get(2)?,
                        original_content: r.get(3)?,
                        reason: r.get(4)?,
                        created_at: r.get(5)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for item in iter {
                results.push(item.map_err(|e| e.to_string())?);
            }
        } else {
            let mut stmt = conn
                .prepare("SELECT id, agent_id, file_path, original_content, reason, created_at FROM config_snapshots ORDER BY created_at DESC LIMIT 100")
                .map_err(|e| e.to_string())?;
            let iter = stmt
                .query_map([], |r| {
                    Ok(ConfigSnapshotRow {
                        id: r.get(0)?,
                        agent_id: r.get(1)?,
                        file_path: r.get(2)?,
                        original_content: r.get(3)?,
                        reason: r.get(4)?,
                        created_at: r.get(5)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for item in iter {
                results.push(item.map_err(|e| e.to_string())?);
            }
        }
        Ok(results)
    }

    pub fn compact_and_checkpoint(&self) -> Result<(u64, u64), String> {
        let wal_path = self.db_path.with_file_name(format!(
            "{}-wal",
            self.db_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("vault.db")
        ));
        let size_now = || {
            let db_sz = std::fs::metadata(&self.db_path).map(|m| m.len()).unwrap_or(0);
            let wal_sz = std::fs::metadata(&wal_path).map(|m| m.len()).unwrap_or(0);
            db_sz + wal_sz
        };
        let before = size_now();
        {
            let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
            conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE);")
                .map_err(|e| format!("压缩数据库失败: {e}"))?;
        }
        let after = size_now();
        Ok((before, after))
    }

    pub fn list_snapshot_agent_ids(&self) -> Result<std::collections::HashSet<String>, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT DISTINCT agent_id FROM config_snapshots")
            .map_err(|e| e.to_string())?;
        let iter = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        let mut set = std::collections::HashSet::new();
        for item in iter {
            if let Ok(aid) = item {
                set.insert(aid);
            }
        }
        Ok(set)
    }

    pub fn get_config_snapshot(&self, id: &str) -> Result<Option<ConfigSnapshotRow>, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        conn.query_row(
            "SELECT id, agent_id, file_path, original_content, reason, created_at FROM config_snapshots WHERE id = ?1",
            params![id],
            |r| {
                Ok(ConfigSnapshotRow {
                    id: r.get(0)?,
                    agent_id: r.get(1)?,
                    file_path: r.get(2)?,
                    original_content: r.get(3)?,
                    reason: r.get(4)?,
                    created_at: r.get(5)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn list_routing_rules(&self) -> Result<Vec<RoutingRuleRow>, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, name, enabled, match_intent, source_pattern, target_model, target_provider_id, estimated_savings_pct FROM routing_rules ORDER BY rowid ASC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(RoutingRuleRow {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    enabled: r.get::<_, i32>(2)? != 0,
                    match_intent: r.get(3)?,
                    source_pattern: r.get(4)?,
                    target_model: r.get(5)?,
                    target_provider_id: r.get(6)?,
                    estimated_savings_pct: r.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    pub fn upsert_routing_rule(&self, rule: &RoutingRuleRow) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        conn.execute(
            "INSERT INTO routing_rules(id, name, enabled, match_intent, source_pattern, target_model, target_provider_id, estimated_savings_pct)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                enabled = excluded.enabled,
                match_intent = excluded.match_intent,
                source_pattern = excluded.source_pattern,
                target_model = excluded.target_model,
                target_provider_id = excluded.target_provider_id,
                estimated_savings_pct = excluded.estimated_savings_pct",
            params![
                rule.id,
                rule.name,
                if rule.enabled { 1 } else { 0 },
                rule.match_intent,
                rule.source_pattern,
                rule.target_model,
                rule.target_provider_id,
                rule.estimated_savings_pct
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_routing_rule(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        conn.execute("DELETE FROM routing_rules WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn insert_proxy_log(&self, log: &ProxyLogRow) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        conn.execute(
            "INSERT INTO proxy_usage_logs(id, ts, session_token, agent_id, requested_model, routed_model, provider_id, status_code, ttft_ms, duration_ms, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, translated_protocol, estimated_cost_yuan, route_reason, error_hint)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
            params![
                log.id,
                log.ts,
                log.session_token,
                log.agent_id,
                log.requested_model,
                log.routed_model,
                log.provider_id,
                log.status_code,
                log.ttft_ms,
                log.duration_ms,
                log.input_tokens,
                log.output_tokens,
                log.cache_read_tokens,
                log.cache_write_tokens,
                log.translated_protocol,
                log.estimated_cost_yuan,
                log.route_reason,
                log.error_hint
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_proxy_log_usage(
        &self,
        id: &str,
        input_tokens: i64,
        output_tokens: i64,
        cache_read_tokens: i64,
        cache_write_tokens: i64,
        cost_yuan: f64,
        duration_ms: i64,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        conn.execute(
            "UPDATE proxy_usage_logs
             SET input_tokens = ?2, output_tokens = ?3, cache_read_tokens = ?4, cache_write_tokens = ?5,
                 estimated_cost_yuan = ?6, duration_ms = ?7
             WHERE id = ?1",
            params![
                id,
                input_tokens,
                output_tokens,
                cache_read_tokens,
                cache_write_tokens,
                cost_yuan,
                duration_ms
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_recent_proxy_logs(&self, limit: i64) -> Result<Vec<ProxyLogRow>, String> {
        self.list_recent_proxy_logs_range(limit, None, None)
    }

    pub fn list_recent_proxy_logs_range(
        &self,
        limit: i64,
        since_ts: Option<i64>,
        until_ts: Option<i64>,
    ) -> Result<Vec<ProxyLogRow>, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let min_ts = since_ts.unwrap_or(0);
        let max_ts = until_ts.unwrap_or(i64::MAX);
        let mut stmt = conn
            .prepare("SELECT id, ts, session_token, agent_id, requested_model, routed_model, provider_id, status_code, ttft_ms, duration_ms, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, translated_protocol, estimated_cost_yuan, route_reason, error_hint FROM proxy_usage_logs WHERE ts >= ?1 AND ts <= ?2 ORDER BY ts DESC LIMIT ?3")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![min_ts, max_ts, limit], |r| {
                Ok(ProxyLogRow {
                    id: r.get(0)?,
                    ts: r.get(1)?,
                    session_token: r.get(2)?,
                    agent_id: r.get(3)?,
                    requested_model: r.get(4)?,
                    routed_model: r.get(5)?,
                    provider_id: r.get(6)?,
                    status_code: r.get(7)?,
                    ttft_ms: r.get(8)?,
                    duration_ms: r.get(9)?,
                    input_tokens: r.get(10)?,
                    output_tokens: r.get(11)?,
                    cache_read_tokens: r.get::<_, Option<i64>>(12)?.unwrap_or(0),
                    cache_write_tokens: r.get::<_, Option<i64>>(13)?.unwrap_or(0),
                    translated_protocol: r.get(14)?,
                    estimated_cost_yuan: r.get(15)?,
                    route_reason: r.get(16)?,
                    error_hint: r.get(17)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    pub fn get_proxy_analytics(&self, days: i64) -> Result<ProxyAnalytics, String> {
        self.get_proxy_analytics_range(days, None, None)
    }

    pub fn get_proxy_analytics_range(
        &self,
        days: i64,
        since_ts: Option<i64>,
        until_ts: Option<i64>,
    ) -> Result<ProxyAnalytics, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let now = Utc::now().timestamp();
        let until = until_ts.unwrap_or(now);
        let since = since_ts.unwrap_or_else(|| now - days.clamp(1, 365) * 86400);
        let use_hourly = (until - since) <= 48 * 3600;

        let (total_requests, total_input_tokens, total_output_tokens, total_cache_read_tokens, total_cost_yuan): (i64, i64, i64, i64, f64) =
            conn.query_row(
                "SELECT COUNT(*), COALESCE(SUM(input_tokens),0), COALESCE(SUM(output_tokens),0), COALESCE(SUM(cache_read_tokens),0), COALESCE(SUM(estimated_cost_yuan),0.0)
                 FROM proxy_usage_logs WHERE ts >= ?1 AND ts <= ?2",
                params![since, until],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .map_err(|e| e.to_string())?;

        let bucket_sql = if use_hourly {
            "SELECT strftime('%m-%d %H:00', ts, 'unixepoch', 'localtime') AS d, COUNT(*), COALESCE(SUM(input_tokens),0), COALESCE(SUM(output_tokens),0), COALESCE(SUM(estimated_cost_yuan),0.0)
             FROM proxy_usage_logs WHERE ts >= ?1 AND ts <= ?2
             GROUP BY d ORDER BY d ASC"
        } else {
            "SELECT strftime('%Y-%m-%d', ts, 'unixepoch', 'localtime') AS d, COUNT(*), COALESCE(SUM(input_tokens),0), COALESCE(SUM(output_tokens),0), COALESCE(SUM(estimated_cost_yuan),0.0)
             FROM proxy_usage_logs WHERE ts >= ?1 AND ts <= ?2
             GROUP BY d ORDER BY d ASC"
        };

        let mut daily_stmt = conn.prepare(bucket_sql).map_err(|e| e.to_string())?;
        let daily = daily_stmt
            .query_map(params![since, until], |r| {
                Ok(ProxyAnalyticsDaily {
                    day: r.get(0)?,
                    requests: r.get(1)?,
                    input_tokens: r.get(2)?,
                    output_tokens: r.get(3)?,
                    cost_yuan: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let mut model_stmt = conn
            .prepare(
                "SELECT routed_model, COUNT(*), COALESCE(SUM(input_tokens),0), COALESCE(SUM(output_tokens),0), COALESCE(SUM(estimated_cost_yuan),0.0)
                 FROM proxy_usage_logs WHERE ts >= ?1 AND ts <= ?2 AND routed_model != ''
                 GROUP BY routed_model ORDER BY SUM(estimated_cost_yuan) DESC LIMIT 12",
            )
            .map_err(|e| e.to_string())?;
        let by_model = model_stmt
            .query_map(params![since, until], |r| {
                Ok(ProxyAnalyticsModel {
                    model: r.get(0)?,
                    requests: r.get(1)?,
                    input_tokens: r.get(2)?,
                    output_tokens: r.get(3)?,
                    cost_yuan: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let mut agent_stmt = conn
            .prepare(
                "SELECT agent_id, COUNT(*), COALESCE(SUM(input_tokens),0), COALESCE(SUM(output_tokens),0), COALESCE(SUM(estimated_cost_yuan),0.0)
                 FROM proxy_usage_logs WHERE ts >= ?1 AND ts <= ?2
                 GROUP BY agent_id ORDER BY COUNT(*) DESC LIMIT 12",
            )
            .map_err(|e| e.to_string())?;
        let by_agent = agent_stmt
            .query_map(params![since, until], |r| {
                Ok(ProxyAnalyticsAgent {
                    agent_id: r.get(0)?,
                    requests: r.get(1)?,
                    input_tokens: r.get(2)?,
                    output_tokens: r.get(3)?,
                    cost_yuan: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        Ok(ProxyAnalytics {
            total_requests,
            total_input_tokens,
            total_output_tokens,
            total_cache_read_tokens,
            total_cost_yuan,
            daily,
            by_model,
            by_agent,
        })
    }

    pub fn list_mcp_servers(&self) -> Result<Vec<McpServerRow>, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, slug, name, transport, command, args_json, env_json, url, headers_json, enabled, synced_agents_json, updated_at FROM mcp_servers ORDER BY updated_at DESC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let args_s: String = r.get(5)?;
                let env_s: String = r.get(6)?;
                let hdr_s: String = r.get(8)?;
                let syn_s: String = r.get(10)?;
                Ok(McpServerRow {
                    id: r.get(0)?,
                    slug: r.get(1)?,
                    name: r.get(2)?,
                    transport: r.get(3)?,
                    command: r.get(4)?,
                    args: serde_json::from_str(&args_s).unwrap_or_default(),
                    env: serde_json::from_str(&env_s).unwrap_or_default(),
                    url: r.get(7)?,
                    headers: serde_json::from_str(&hdr_s).unwrap_or_default(),
                    enabled: r.get::<_, i32>(9)? != 0,
                    synced_agents: serde_json::from_str(&syn_s).unwrap_or_default(),
                    updated_at: r.get(11)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    pub fn upsert_mcp_server(&self, row: &McpServerRow) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let args_json = serde_json::to_string(&row.args).unwrap_or_else(|_| "[]".into());
        let env_json = serde_json::to_string(&row.env).unwrap_or_else(|_| "{}".into());
        let headers_json = serde_json::to_string(&row.headers).unwrap_or_else(|_| "{}".into());
        let synced_json = serde_json::to_string(&row.synced_agents).unwrap_or_else(|_| "[]".into());
        conn.execute(
            "INSERT INTO mcp_servers(id, slug, name, transport, command, args_json, env_json, url, headers_json, enabled, synced_agents_json, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(slug) DO UPDATE SET
                name = excluded.name,
                transport = excluded.transport,
                command = excluded.command,
                args_json = excluded.args_json,
                env_json = excluded.env_json,
                url = excluded.url,
                headers_json = excluded.headers_json,
                enabled = excluded.enabled,
                synced_agents_json = excluded.synced_agents_json,
                updated_at = excluded.updated_at",
            params![
                row.id,
                row.slug,
                row.name,
                row.transport,
                row.command,
                args_json,
                env_json,
                row.url,
                headers_json,
                if row.enabled { 1 } else { 0 },
                synced_json,
                row.updated_at
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_mcp_server(&self, slug: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        conn.execute("DELETE FROM mcp_servers WHERE slug = ?1", params![slug])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn today_proxy_totals(&self) -> Result<(f64, i64), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let start_of_day = Utc::now().date_naive().and_hms_opt(0, 0, 0).unwrap().and_utc().timestamp();
        conn.query_row(
            "SELECT COALESCE(SUM(estimated_cost_yuan), 0.0), COUNT(*) FROM proxy_usage_logs WHERE ts >= ?1",
            params![start_of_day],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|e| e.to_string())
    }

    pub fn list_workspaces(&self) -> Result<Vec<WorkspaceProjectRow>, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, name, root_path, default_branch, created_at FROM workspaces ORDER BY created_at DESC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(WorkspaceProjectRow {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    root_path: r.get(2)?,
                    default_branch: r.get(3)?,
                    created_at: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    pub fn add_workspace(&self, name: &str, root_path: &str, default_branch: &str) -> Result<WorkspaceProjectRow, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let row = WorkspaceProjectRow {
            id: Uuid::new_v4().to_string(),
            name: name.to_string(),
            root_path: root_path.to_string(),
            default_branch: default_branch.to_string(),
            created_at: Utc::now().timestamp(),
        };
        conn.execute(
            "INSERT INTO workspaces(id, name, root_path, default_branch, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(root_path) DO UPDATE SET name = excluded.name, default_branch = excluded.default_branch",
            params![row.id, row.name, row.root_path, row.default_branch, row.created_at],
        )
        .map_err(|e| e.to_string())?;
        Ok(row)
    }

    pub fn remove_workspace(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        conn.execute("DELETE FROM workspaces WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_agent_profiles(&self, agent_id: Option<&str>) -> Result<Vec<AgentProfileRow>, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let sql = if agent_id.is_some() {
            "SELECT id, agent_id, name, mode, provider_id, api_key_id, model, isolated_home_dir, active, updated_at FROM agent_profiles WHERE deleted_at IS NULL AND agent_id = ?1 ORDER BY updated_at DESC"
        } else {
            "SELECT id, agent_id, name, mode, provider_id, api_key_id, model, isolated_home_dir, active, updated_at FROM agent_profiles WHERE deleted_at IS NULL ORDER BY updated_at DESC"
        };
        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let mapper = |r: &rusqlite::Row<'_>| {
            Ok(AgentProfileRow {
                id: r.get(0)?,
                agent_id: r.get(1)?,
                name: r.get(2)?,
                mode: r.get(3)?,
                provider_id: r.get(4)?,
                api_key_id: r.get(5)?,
                model: r.get(6)?,
                isolated_home_dir: r.get(7)?,
                active: r.get::<_, i32>(8)? != 0,
                updated_at: r.get(9)?,
            })
        };
        let rows = if let Some(aid) = agent_id {
            stmt.query_map(params![aid], mapper)
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        } else {
            stmt.query_map([], mapper)
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        Ok(rows)
    }

    pub fn upsert_agent_profile(&self, profile: &AgentProfileRow) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        if profile.active {
            conn.execute(
                "UPDATE agent_profiles SET active = 0 WHERE agent_id = ?1",
                params![profile.agent_id],
            )
            .map_err(|e| e.to_string())?;
        }
        let hash = sha256_hex(&format!(
            "{}:{}:{:?}:{:?}",
            profile.agent_id, profile.mode, profile.provider_id, profile.model
        ));
        conn.execute(
            "INSERT INTO agent_profiles(id, uuid, device_id, agent_id, name, mode, provider_id, api_key_id, model, isolated_home_dir, active, content_hash, sync_state, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'pending', ?13)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                mode = excluded.mode,
                provider_id = excluded.provider_id,
                api_key_id = excluded.api_key_id,
                model = excluded.model,
                isolated_home_dir = excluded.isolated_home_dir,
                active = excluded.active,
                content_hash = excluded.content_hash,
                sync_state = 'pending',
                updated_at = excluded.updated_at",
            params![
                profile.id,
                profile.id,
                self.device_id,
                profile.agent_id,
                profile.name,
                profile.mode,
                profile.provider_id,
                profile.api_key_id,
                profile.model,
                profile.isolated_home_dir,
                if profile.active { 1 } else { 0 },
                hash,
                profile.updated_at
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn upsert_archived_session(
        &self,
        session: &ArchivedSessionRow,
        messages: &[ArchivedMessageRow],
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let content_hash = sha256_hex(&format!(
            "{}:{}:{}:{}",
            session.agent_id, session.external_session_id, session.message_count, session.updated_at
        ));

        let existing_meta: Option<(String, String, i64)> = tx
            .query_row(
                "SELECT uuid, content_hash, message_count FROM sessions WHERE agent_id = ?1 AND external_session_id = ?2",
                params![session.agent_id, session.external_session_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some((_, ref prev_hash, prev_count)) = existing_meta {
            if prev_hash == &content_hash && prev_count == session.message_count {
                // Unchanged session — skip destructive message delete-and-rebuild
                tx.commit().map_err(|e| e.to_string())?;
                return Ok(());
            }
        }

        let target_uuid = existing_meta
            .map(|(u, _, _)| u)
            .unwrap_or_else(|| session.uuid.clone());

        tx.execute(
            "INSERT INTO sessions(uuid, device_id, agent_id, external_session_id, project_path, branch, title, first_prompt, message_count, input_tokens, output_tokens, estimated_cost_yuan, created_at, updated_at, content_hash, permanently_archived, sync_state)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, 1, 'local_only')
             ON CONFLICT(agent_id, external_session_id) DO UPDATE SET
                title = excluded.title,
                first_prompt = excluded.first_prompt,
                message_count = excluded.message_count,
                input_tokens = excluded.input_tokens,
                output_tokens = excluded.output_tokens,
                estimated_cost_yuan = excluded.estimated_cost_yuan,
                updated_at = excluded.updated_at,
                content_hash = excluded.content_hash",
            params![
                target_uuid,
                self.device_id,
                session.agent_id,
                session.external_session_id,
                session.project_path,
                session.branch,
                session.title,
                session.first_prompt,
                session.message_count,
                session.input_tokens,
                session.output_tokens,
                session.estimated_cost_yuan,
                session.created_at,
                session.updated_at,
                content_hash
            ],
        )
        .map_err(|e| e.to_string())?;

        if !messages.is_empty() {
            tx.execute("DELETE FROM messages WHERE session_uuid = ?1", params![target_uuid])
                .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM messages_fts WHERE session_uuid = ?1", params![target_uuid])
                .map_err(|e| e.to_string())?;

            for m in messages {
                tx.execute(
                    "INSERT INTO messages(session_uuid, role, content, thinking, tool_name, ts) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![target_uuid, m.role, m.content, m.thinking, m.tool_name, m.ts],
                )
                .map_err(|e| e.to_string())?;
                tx.execute(
                    "INSERT INTO messages_fts(session_uuid, content, thinking) VALUES (?1, ?2, ?3)",
                    params![target_uuid, m.content, m.thinking.as_deref().unwrap_or("")],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_session_by_uuid(&self, session_uuid: &str) -> Result<Option<ArchivedSessionRow>, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        conn.query_row(
            "SELECT uuid, agent_id, external_session_id, project_path, branch, title, first_prompt, message_count, input_tokens, output_tokens, estimated_cost_yuan, created_at, updated_at, permanently_archived, sync_state
             FROM sessions
             WHERE uuid = ?1 AND deleted_at IS NULL",
            params![session_uuid],
            map_session_row,
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn search_sessions(
        &self,
        query: Option<&str>,
        agent_id: Option<&str>,
        limit: i64,
    ) -> Result<Vec<ArchivedSessionRow>, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let trimmed = query.map(str::trim).filter(|s| !s.is_empty());

        let mut rows_out = Vec::new();
        if let Some(q) = trimmed {
            let safe_q = q.replace('"', "\"\"");
            let fts_query = format!("\"{safe_q}\"");
            let mut stmt = conn
                .prepare(
                    "SELECT DISTINCT s.uuid, s.agent_id, s.external_session_id, s.project_path, s.branch, s.title, s.first_prompt, s.message_count, s.input_tokens, s.output_tokens, s.estimated_cost_yuan, s.created_at, s.updated_at, s.permanently_archived, s.sync_state
                     FROM sessions s
                     WHERE s.deleted_at IS NULL
                       AND (?2 IS NULL OR s.agent_id = ?2)
                       AND (
                         s.uuid IN (SELECT session_uuid FROM messages_fts WHERE messages_fts MATCH ?1)
                         OR s.title LIKE '%' || ?3 || '%'
                         OR s.project_path LIKE '%' || ?3 || '%'
                       )
                     ORDER BY s.updated_at DESC
                     LIMIT ?4",
                )
                .map_err(|e| e.to_string())?;
            let iter = stmt
                .query_map(params![fts_query, agent_id, q, limit], map_session_row)
                .map_err(|e| e.to_string())?;
            for item in iter {
                rows_out.push(item.map_err(|e| e.to_string())?);
            }
        } else {
            let mut stmt = conn
                .prepare(
                    "SELECT uuid, agent_id, external_session_id, project_path, branch, title, first_prompt, message_count, input_tokens, output_tokens, estimated_cost_yuan, created_at, updated_at, permanently_archived, sync_state
                     FROM sessions
                     WHERE deleted_at IS NULL AND (?1 IS NULL OR agent_id = ?1)
                     ORDER BY updated_at DESC
                     LIMIT ?2",
                )
                .map_err(|e| e.to_string())?;
            let iter = stmt
                .query_map(params![agent_id, limit], map_session_row)
                .map_err(|e| e.to_string())?;
            for item in iter {
                rows_out.push(item.map_err(|e| e.to_string())?);
            }
        }
        Ok(rows_out)
    }

    pub fn get_session_messages(&self, session_uuid: &str) -> Result<Vec<ArchivedMessageRow>, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, session_uuid, role, content, thinking, tool_name, ts FROM messages WHERE session_uuid = ?1 ORDER BY id ASC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![session_uuid], |r| {
                Ok(ArchivedMessageRow {
                    id: r.get(0)?,
                    session_uuid: r.get(1)?,
                    role: r.get(2)?,
                    content: r.get(3)?,
                    thinking: r.get(4)?,
                    tool_name: r.get(5)?,
                    ts: r.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    pub fn list_installed_assets(&self) -> Result<Vec<InstalledAssetRow>, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT uuid, kind, slug, name, description, version, source_type, source_url, local_path, content_hash, synced_agents_json, security_verdict, enabled, updated_at, sync_state, restricted_tier, bound_model FROM installed_assets WHERE deleted_at IS NULL ORDER BY updated_at DESC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let synced_json: String = r.get(10)?;
                let synced_agents: Vec<String> =
                    serde_json::from_str(&synced_json).unwrap_or_default();
                Ok(InstalledAssetRow {
                    uuid: r.get(0)?,
                    kind: r.get(1)?,
                    slug: r.get(2)?,
                    name: r.get(3)?,
                    description: r.get(4)?,
                    version: r.get(5)?,
                    source_type: r.get(6)?,
                    source_url: r.get(7)?,
                    local_path: r.get(8)?,
                    content_hash: r.get(9)?,
                    synced_agents,
                    security_verdict: r.get(11)?,
                    enabled: r.get::<_, i32>(12)? != 0,
                    updated_at: r.get(13)?,
                    sync_state: r.get(14)?,
                    restricted_tier: r.get(15)?,
                    bound_model: r.get(16)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    pub fn has_restricted_asset_for_agent(&self, agent_id: &str) -> bool {
        let Ok(list) = self.list_installed_assets() else {
            return false;
        };
        list.iter().any(|a| {
            a.enabled
                && a.restricted_tier.as_deref() == Some("66code-unlimited")
                && a.synced_agents.iter().any(|id| id == agent_id)
        })
    }

    pub fn upsert_installed_asset(&self, asset: &InstalledAssetRow) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let synced_json = serde_json::to_string(&asset.synced_agents).unwrap_or_else(|_| "[]".into());
        conn.execute(
            "INSERT INTO installed_assets(uuid, device_id, kind, slug, name, description, version, source_type, source_url, local_path, content_hash, synced_agents_json, security_verdict, enabled, updated_at, sync_state, restricted_tier, bound_model)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
             ON CONFLICT(slug) DO UPDATE SET
                name = excluded.name,
                description = excluded.description,
                version = excluded.version,
                local_path = excluded.local_path,
                content_hash = excluded.content_hash,
                synced_agents_json = excluded.synced_agents_json,
                security_verdict = excluded.security_verdict,
                enabled = excluded.enabled,
                updated_at = excluded.updated_at,
                deleted_at = NULL,
                sync_state = 'pending',
                restricted_tier = excluded.restricted_tier,
                bound_model = excluded.bound_model",
            params![
                asset.uuid,
                self.device_id,
                asset.kind,
                asset.slug,
                asset.name,
                asset.description,
                asset.version,
                asset.source_type,
                asset.source_url,
                asset.local_path,
                asset.content_hash,
                synced_json,
                asset.security_verdict,
                if asset.enabled { 1 } else { 0 },
                asset.updated_at,
                asset.sync_state,
                asset.restricted_tier,
                asset.bound_model
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_installed_asset(&self, slug: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let now = Utc::now().timestamp();
        conn.execute(
            "UPDATE installed_assets SET deleted_at = ?1, sync_state = 'pending' WHERE slug = ?2",
            params![now, slug],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn insert_protocol_diagnostic(
        &self,
        ev: &crate::responses_sanitizer::ProtocolDiagnosticEvent,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let meta_json = serde_json::to_string(&ev.items_meta).unwrap_or_else(|_| "[]".into());
        conn.execute(
            "INSERT INTO protocol_diagnostics(
                id, ts, event_kind, app_version, agent_id, client_ua,
                input_len, body_bytes, just_compacted, error_kind, retry_count,
                items_meta_json, summary_zh, resolved
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 0)",
            params![
                ev.id,
                ev.ts,
                ev.event_kind,
                ev.app_version,
                ev.agent_id,
                ev.client_ua,
                ev.input_len as i64,
                ev.body_bytes as i64,
                if ev.just_compacted { 1 } else { 0 },
                ev.error_kind,
                ev.retry_count as i64,
                meta_json,
                ev.summary_zh
            ],
        )
        .map_err(|e| e.to_string())?;
        // Cap table to latest 500 redacted events to prevent unbounded growth
        let _ = conn.execute(
            "DELETE FROM protocol_diagnostics WHERE id NOT IN (SELECT id FROM protocol_diagnostics ORDER BY ts DESC LIMIT 500)",
            [],
        );
        Ok(())
    }

    pub fn list_protocol_diagnostics(
        &self,
        limit: i64,
        only_unresolved_incidents: bool,
    ) -> Result<Vec<crate::responses_sanitizer::ProtocolDiagnosticEvent>, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let sql = if only_unresolved_incidents {
            "SELECT id, ts, event_kind, app_version, agent_id, client_ua, input_len, body_bytes, just_compacted, error_kind, retry_count, items_meta_json, summary_zh
             FROM protocol_diagnostics
             WHERE resolved = 0 AND event_kind IN ('http_400_breaker', 'sanitizer_hit', 'snapshot_repair', 'snapshot_rollback')
             ORDER BY ts DESC LIMIT ?1"
        } else {
            "SELECT id, ts, event_kind, app_version, agent_id, client_ua, input_len, body_bytes, just_compacted, error_kind, retry_count, items_meta_json, summary_zh
             FROM protocol_diagnostics
             ORDER BY ts DESC LIMIT ?1"
        };
        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![limit.clamp(1, 200)], |r| {
                let meta_raw: String = r.get(11)?;
                let items_meta = serde_json::from_str(&meta_raw).unwrap_or_default();
                Ok(crate::responses_sanitizer::ProtocolDiagnosticEvent {
                    id: r.get(0)?,
                    ts: r.get(1)?,
                    event_kind: r.get(2)?,
                    app_version: r.get(3)?,
                    agent_id: r.get(4)?,
                    client_ua: r.get(5)?,
                    input_len: r.get::<_, i64>(6)?.max(0) as usize,
                    body_bytes: r.get::<_, i64>(7)?.max(0) as usize,
                    just_compacted: r.get::<_, i32>(8)? != 0,
                    error_kind: r.get(9)?,
                    retry_count: r.get::<_, i64>(10)?.max(0) as u32,
                    items_meta,
                    summary_zh: r.get(12)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn resolve_protocol_diagnostics(&self, id: Option<&str>) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        if let Some(target_id) = id.map(str::trim).filter(|s| !s.is_empty()) {
            conn.execute(
                "UPDATE protocol_diagnostics SET resolved = 1 WHERE id = ?1",
                params![target_id],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute("UPDATE protocol_diagnostics SET resolved = 1", [])
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

fn map_session_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<ArchivedSessionRow> {
    Ok(ArchivedSessionRow {
        uuid: r.get(0)?,
        agent_id: r.get(1)?,
        external_session_id: r.get(2)?,
        project_path: r.get(3)?,
        branch: r.get(4)?,
        title: r.get(5)?,
        first_prompt: r.get(6)?,
        message_count: r.get(7)?,
        input_tokens: r.get(8)?,
        output_tokens: r.get(9)?,
        estimated_cost_yuan: r.get(10)?,
        created_at: r.get(11)?,
        updated_at: r.get(12)?,
        permanently_archived: r.get::<_, i32>(13)? != 0,
        sync_state: r.get(14)?,
    })
}

pub fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn sqlite_fts5_and_snapshots_work() {
        let dir = tempdir().unwrap();
        let db = Database::open_at(&dir.path().join("test.db")).unwrap();

        let providers = db.list_providers().unwrap();
        assert_eq!(providers.len(), 1);
        assert!(providers[0].is_builtin_66code);

        let snap = db
            .save_config_snapshot("claude-code", "/tmp/settings.json", "{\"env\":{}}", "pre-write")
            .unwrap();
        let fetched = db.get_config_snapshot(&snap.id).unwrap().unwrap();
        assert_eq!(fetched.original_content, "{\"env\":{}}");

        let sess = ArchivedSessionRow {
            uuid: Uuid::new_v4().to_string(),
            agent_id: "claude-code".into(),
            external_session_id: "sess-1".into(),
            project_path: "/repo/codedeck".into(),
            branch: Some("main".into()),
            title: "Refactor auth middleware".into(),
            first_prompt: "Fix JWT refresh race condition".into(),
            message_count: 2,
            input_tokens: 1200,
            output_tokens: 450,
            estimated_cost_yuan: 0.04,
            created_at: 1700000000,
            updated_at: 1700000100,
            permanently_archived: true,
            sync_state: "local_only".into(),
        };
        let msgs = vec![
            ArchivedMessageRow {
                id: 0,
                session_uuid: sess.uuid.clone(),
                role: "user".into(),
                content: "Please fix the single-flight JWT refresh race condition".into(),
                thinking: None,
                tool_name: None,
                ts: 1700000001,
            },
            ArchivedMessageRow {
                id: 0,
                session_uuid: sess.uuid.clone(),
                role: "assistant".into(),
                content: "Added mutex guard around refresh_token endpoint".into(),
                thinking: Some("Checking concurrency semantics".into()),
                tool_name: None,
                ts: 1700000010,
            },
        ];
        db.upsert_archived_session(&sess, &msgs).unwrap();

        let found = db.search_sessions(Some("single-flight"), None, 20).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].sync_state, "local_only");
        assert!(found[0].permanently_archived);
    }
}
