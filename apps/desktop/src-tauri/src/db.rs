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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderRow {
    pub id: String,
    pub name: String,
    pub kind: String,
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
    pub estimated_cost_yuan: f64,
    pub route_reason: String,
    pub error_hint: Option<String>,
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
                version TEXT NOT NULL DEFAULT '1.0.0',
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
            ",
        )
        .map_err(|e| format!("init schema: {e}"))?;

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

    pub fn list_providers(&self) -> Result<Vec<ProviderRow>, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, name, kind, base_url, api_key_masked, keychain_ref, enabled, priority, is_builtin_66code, updated_at FROM providers ORDER BY priority ASC, updated_at DESC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(ProviderRow {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    kind: r.get(2)?,
                    base_url: r.get(3)?,
                    api_key_masked: r.get(4)?,
                    keychain_ref: r.get(5)?,
                    enabled: r.get::<_, i32>(6)? != 0,
                    priority: r.get(7)?,
                    is_builtin_66code: r.get::<_, i32>(8)? != 0,
                    updated_at: r.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    pub fn upsert_provider(&self, row: &ProviderRow) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        conn.execute(
            "INSERT INTO providers(id, name, kind, base_url, api_key_masked, keychain_ref, enabled, priority, is_builtin_66code, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                kind = excluded.kind,
                base_url = excluded.base_url,
                api_key_masked = excluded.api_key_masked,
                enabled = excluded.enabled,
                priority = excluded.priority,
                updated_at = excluded.updated_at",
            params![
                row.id,
                row.name,
                row.kind,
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
            "INSERT INTO proxy_usage_logs(id, ts, session_token, agent_id, requested_model, routed_model, provider_id, status_code, ttft_ms, duration_ms, input_tokens, output_tokens, estimated_cost_yuan, route_reason, error_hint)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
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
                log.estimated_cost_yuan,
                log.route_reason,
                log.error_hint
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_recent_proxy_logs(&self, limit: i64) -> Result<Vec<ProxyLogRow>, String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, ts, session_token, agent_id, requested_model, routed_model, provider_id, status_code, ttft_ms, duration_ms, input_tokens, output_tokens, estimated_cost_yuan, route_reason, error_hint FROM proxy_usage_logs ORDER BY ts DESC LIMIT ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![limit], |r| {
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
                    estimated_cost_yuan: r.get(12)?,
                    route_reason: r.get(13)?,
                    error_hint: r.get(14)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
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

        let existing_uuid: Option<String> = tx
            .query_row(
                "SELECT uuid FROM sessions WHERE agent_id = ?1 AND external_session_id = ?2",
                params![session.agent_id, session.external_session_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let target_uuid = existing_uuid.unwrap_or_else(|| session.uuid.clone());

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
            .prepare("SELECT uuid, kind, slug, name, description, version, source_type, source_url, local_path, content_hash, synced_agents_json, security_verdict, enabled, updated_at, sync_state FROM installed_assets WHERE deleted_at IS NULL ORDER BY updated_at DESC")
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
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    pub fn upsert_installed_asset(&self, asset: &InstalledAssetRow) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "db lock poisoned".to_string())?;
        let synced_json = serde_json::to_string(&asset.synced_agents).unwrap_or_else(|_| "[]".into());
        conn.execute(
            "INSERT INTO installed_assets(uuid, device_id, kind, slug, name, description, version, source_type, source_url, local_path, content_hash, synced_agents_json, security_verdict, enabled, updated_at, sync_state)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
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
                sync_state = 'pending'",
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
                asset.sync_state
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
