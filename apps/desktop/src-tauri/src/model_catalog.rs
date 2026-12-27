//! Model probing & per-key/per-provider model catalog management.
//!
//! Model-probing candidate URL logic and Codex `model_catalog_json` schema follow
//! latest CC Switch v4 (MIT, farion1231/cc-switch) conventions while writing cleanly
//! to CodeDeck's own SQLite settings and `~/.codex/codedeck-model-catalog.json`.

use crate::account_vault::CODEDECK_UA;
use crate::db::Database;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION, USER_AGENT};
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::time::{Duration, Instant};

pub const CODEDECK_CODEX_CATALOG_FILENAME: &str = "codedeck-model-catalog.json";

/// Canonical Codex reasoning effort levels & descriptions (CC Switch v4 MIT / Codex spec).
pub const CANONICAL_REASONING_LEVELS: &[(&str, &str)] = &[
    ("none", "Disable Thinking"),
    ("minimal", "Minimal reasoning"),
    ("low", "Fast responses with lighter reasoning"),
    (
        "medium",
        "Balances speed and reasoning depth for everyday tasks",
    ),
    ("high", "Greater reasoning depth for complex problems"),
    ("xhigh", "Extra high reasoning depth for complex problems"),
    ("max", "Maximum reasoning depth for the hardest problems"),
    ("ultra", "Ultra reasoning depth"),
];

/// Non-chat endpoint types reported by new-api / 66code relays.
const NON_CHAT_ENDPOINT_TYPES: &[&str] = &[
    "image-generation",
    "openai-video",
    "embeddings",
    "jina-rerank",
];

/// Anthropic-compatible path suffixes stripped as fallback candidates when probing `/models`.
const KNOWN_COMPAT_SUFFIXES: &[&str] = &[
    "/api/claudecode",
    "/api/anthropic",
    "/apps/anthropic",
    "/api/coding",
    "/claudecode",
    "/anthropic",
    "/step_plan",
    "/coding",
    "/claude",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OfficialModelSpec {
    pub matched: bool,
    pub family: String,
    pub context_window: u64,
    pub reasoning_levels: Vec<String>,
    pub default_reasoning_level: String,
    pub image_input: bool,
    pub audio_input: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProbedModelInfo {
    pub id: String,
    pub owned_by: Option<String>,
    pub suggested_context_window: u64,
    pub suggested_reasoning_levels: Vec<String>,
    pub suggested_default_reasoning: String,
    pub suggested_image_input: bool,
    #[serde(default)]
    pub suggested_audio_input: bool,
    #[serde(default)]
    pub official_spec_matched: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModelCatalogEntry {
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(default = "default_true")]
    pub follow_official_defaults: bool,
    #[serde(default = "default_context_window")]
    pub context_window: u64,
    #[serde(default = "default_reasoning_levels")]
    pub reasoning_levels: Vec<String>,
    #[serde(default = "default_reasoning_level")]
    pub default_reasoning_level: String,
    #[serde(default = "default_true")]
    pub image_input: bool,
    #[serde(default)]
    pub audio_input: bool,
    #[serde(default)]
    pub is_default: bool,
}

fn default_context_window() -> u64 {
    200_000
}

fn default_reasoning_levels() -> Vec<String> {
    vec![
        "low".into(),
        "medium".into(),
        "high".into(),
        "xhigh".into(),
    ]
}

fn default_reasoning_level() -> String {
    "high".into()
}

fn default_true() -> bool {
    true
}

/// Authoritative official capability table (context window, supported reasoning efforts,
/// default reasoning effort, image & audio input) aligned with official vendor documentation
/// and MIT CC Switch v4 model presets.
pub fn resolve_official_model_spec(
    model_id: &str,
    api_context_window: Option<u64>,
) -> OfficialModelSpec {
    let lower = model_id.trim().to_ascii_lowercase();
    let short = lower.rsplit('/').next().unwrap_or(&lower);
    // Strip 66code relay tier suffixes (`-lite`, `-ent`, `-轻享`, `-默认`, `-企业`) for spec matching
    let canonical = short
        .trim_end_matches("-lite")
        .trim_end_matches("-ent")
        .trim_end_matches("-轻享")
        .trim_end_matches("-默认")
        .trim_end_matches("-企业");

    let mk = |matched: bool,
              family: &str,
              ctx: u64,
              levels: &[&str],
              def: &str,
              img: bool,
              aud: bool| OfficialModelSpec {
        matched,
        family: family.into(),
        context_window: api_context_window.filter(|&v| v >= 4_096).unwrap_or(ctx),
        reasoning_levels: levels.iter().map(|s| (*s).to_string()).collect(),
        default_reasoning_level: def.into(),
        image_input: img,
        audio_input: aud,
    };

    // OpenAI GPT-6 / GPT-5 / Codex series
    if canonical.starts_with("gpt-6") || canonical.starts_with("gpt-5.6") {
        return mk(true, "OpenAI GPT-6/5.6", 272_000, &["low", "medium", "high", "xhigh"], "high", true, false);
    }
    if canonical.starts_with("gpt-5.4") || canonical.starts_with("gpt-5.3") || canonical.starts_with("gpt-5.2") || canonical.starts_with("gpt-5.1") || canonical.starts_with("gpt-5") || canonical.starts_with("codex") {
        let ctx = if canonical.starts_with("gpt-5.4") || canonical.starts_with("gpt-5.3") {
            400_000
        } else {
            272_000
        };
        return mk(true, "OpenAI GPT-5 / Codex", ctx, &["low", "medium", "high", "xhigh"], "high", true, false);
    }
    if canonical.starts_with("gpt-4.1") {
        return mk(true, "OpenAI GPT-4.1", 1_047_576, &["none"], "none", true, false);
    }
    if canonical.starts_with("gpt-4o-audio") {
        return mk(true, "OpenAI GPT-4o Audio", 128_000, &["none"], "none", true, true);
    }
    if canonical.starts_with("gpt-4o") {
        return mk(true, "OpenAI GPT-4o", 128_000, &["none"], "none", true, false);
    }
    if canonical.starts_with("o3") || canonical.starts_with("o4-mini") || canonical.starts_with("o1") {
        let img = !canonical.starts_with("o1-mini");
        return mk(true, "OpenAI o-series", 200_000, &["low", "medium", "high"], "high", img, false);
    }

    // Anthropic Claude series
    if canonical.starts_with("claude-opus-5")
        || canonical.starts_with("claude-sonnet-5")
        || canonical.starts_with("claude-haiku-5")
        || canonical.starts_with("claude-opus-4-6")
        || canonical.starts_with("claude-sonnet-4-6")
    {
        let ctx = if canonical.contains("1m") { 1_000_000 } else { 200_000 };
        return mk(true, "Anthropic Claude 4.6/5.5", ctx, &["none", "low", "medium", "high", "max"], "high", true, false);
    }
    if canonical.starts_with("claude-") {
        let def = if canonical.contains("haiku") { "medium" } else { "high" };
        return mk(true, "Anthropic Claude", 200_000, &["none", "low", "medium", "high"], def, true, false);
    }

    // Google Gemini series (native text + image + audio, 1M context)
    if canonical.starts_with("gemini-") {
        return mk(true, "Google Gemini", 1_048_576, &["none", "low", "medium", "high"], "high", true, true);
    }

    // DeepSeek series
    if canonical.starts_with("deepseek-v4") || canonical == "deepseek-flash" {
        let ctx = if canonical.contains("flash") { 1_000_000 } else { 256_000 };
        return mk(true, "DeepSeek V4", ctx, &["none", "low", "medium", "high"], "high", true, false);
    }
    if canonical.starts_with("deepseek-r1") || canonical.starts_with("deepseek-reasoner") {
        return mk(true, "DeepSeek R1", 128_000, &["low", "medium", "high"], "high", false, false);
    }
    if canonical.starts_with("deepseek-") {
        return mk(true, "DeepSeek V3", 128_000, &["none", "low", "medium", "high"], "medium", false, false);
    }

    // xAI Grok series
    if canonical.starts_with("grok-4") {
        return mk(true, "xAI Grok 4", 256_000, &["none", "low", "medium", "high"], "high", true, false);
    }
    if canonical.starts_with("grok-") {
        return mk(true, "xAI Grok 3", 131_072, &["none", "low", "medium", "high"], "high", false, false);
    }

    // Zhipu GLM series
    if canonical.starts_with("glm-5") {
        return mk(true, "Zhipu GLM-5", 200_000, &["none", "low", "medium", "high"], "high", true, false);
    }
    if canonical.starts_with("glm-4.7") || canonical.starts_with("glm-4.6") {
        return mk(true, "Zhipu GLM-4.6/4.7", 200_000, &["none", "low", "medium", "high"], "high", canonical.contains('v'), false);
    }
    if canonical.starts_with("glm-") {
        return mk(true, "Zhipu GLM", 128_000, &["none", "low", "medium", "high"], "medium", canonical.contains('v'), false);
    }

    // Moonshot Kimi series
    if canonical.starts_with("kimi-k3") || canonical.starts_with("kimi-k2.5") {
        return mk(true, "Moonshot Kimi K2.5/K3", 262_144, &["none", "low", "medium", "high"], "high", true, false);
    }
    if canonical.starts_with("kimi-") {
        return mk(true, "Moonshot Kimi", 131_072, &["none", "low", "medium", "high"], "high", false, false);
    }

    // MiniMax series (aligned with MIT CC Switch presets)
    if canonical.starts_with("minimax-m4") || canonical.starts_with("minimax-m3") {
        return mk(true, "MiniMax M3/M4", 1_000_000, &["low", "medium", "high", "xhigh", "max"], "high", true, false);
    }
    if canonical.starts_with("minimax-") {
        return mk(true, "MiniMax", 204_800, &["low", "medium", "high"], "high", false, false);
    }

    // Alibaba Qwen series
    if canonical.starts_with("qwen3-coder") {
        return mk(true, "Qwen3 Coder", 262_144, &["none", "low", "medium", "high"], "high", false, false);
    }
    if canonical.starts_with("qwen") && canonical.contains("vl") {
        return mk(true, "Qwen VL", 262_144, &["none", "low", "medium", "high"], "medium", true, false);
    }
    if canonical.starts_with("qwen") {
        return mk(true, "Qwen", 262_144, &["none", "low", "medium", "high"], "high", false, false);
    }

    // StepFun series
    if canonical.starts_with("step-5") {
        return mk(true, "StepFun Step 5", 1_000_000, &["low", "medium", "high", "xhigh", "max"], "high", true, false);
    }
    if canonical.starts_with("step-3") {
        return mk(true, "StepFun Step 3", 262_144, &["low", "medium", "high"], "high", true, false);
    }

    // Unknown custom model fallback (still clean & conservative)
    mk(false, "Custom", 128_000, &["none", "low", "medium", "high"], "high", true, false)
}

/// Smart capability inference for probed models so users get accurate defaults out-of-the-box.
pub fn infer_model_defaults(model_id: &str, api_context_window: Option<u64>) -> (u64, Vec<String>, String, bool) {
    let spec = resolve_official_model_spec(model_id, api_context_window);
    (spec.context_window, spec.reasoning_levels, spec.default_reasoning_level, spec.image_input)
}

pub fn sanitize_catalog_entries(entries: Vec<ModelCatalogEntry>) -> Vec<ModelCatalogEntry> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    for mut e in entries {
        let model = e.model.trim().to_string();
        if model.is_empty() || !seen.insert(model.clone()) {
            continue;
        }
        e.model = model;
        e.display_name = e
            .display_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        if e.follow_official_defaults {
            let spec = resolve_official_model_spec(&e.model, None);
            e.context_window = spec.context_window;
            e.reasoning_levels = spec.reasoning_levels;
            e.default_reasoning_level = spec.default_reasoning_level;
            e.image_input = spec.image_input;
            e.audio_input = spec.audio_input;
        }

        if e.context_window < 4_096 {
            e.context_window = 128_000;
        } else if e.context_window > 4_000_000 {
            e.context_window = 4_000_000;
        }

        // Keep only canonical reasoning efforts in canonical low->high order
        let canonical: Vec<String> = CANONICAL_REASONING_LEVELS
            .iter()
            .filter(|(eff, _)| e.reasoning_levels.iter().any(|c| c.trim() == *eff))
            .map(|(eff, _)| (*eff).to_string())
            .collect();
        e.reasoning_levels = if canonical.is_empty() {
            vec!["none".into(), "high".into()]
        } else {
            canonical
        };

        let def_trimmed = e.default_reasoning_level.trim().to_string();
        if e.reasoning_levels.iter().any(|l| l == &def_trimmed) {
            e.default_reasoning_level = def_trimmed;
        } else {
            e.default_reasoning_level = e
                .reasoning_levels
                .last()
                .cloned()
                .unwrap_or_else(|| "high".into());
        }
        out.push(e);
    }

    // Guarantee at most one default (and if non-empty with none marked, mark the first)
    if !out.is_empty() {
        let mut found_default = false;
        for e in &mut out {
            if e.is_default {
                if !found_default {
                    found_default = true;
                } else {
                    e.is_default = false;
                }
            }
        }
        if !found_default {
            out[0].is_default = true;
        }
    }

    out
}

fn catalog_setting_key(scope_id: &str) -> String {
    let trimmed = scope_id.trim();
    if trimmed.is_empty() {
        "model_catalog:default".to_string()
    } else {
        format!("model_catalog:{trimmed}")
    }
}

pub fn load_model_catalog(db: &Database, scope_id: &str) -> Vec<ModelCatalogEntry> {
    let key = catalog_setting_key(scope_id);
    let raw = db
        .get_setting(&key)
        .ok()
        .flatten()
        .or_else(|| {
            if scope_id != "66code-official" {
                None
            } else {
                db.get_setting("model_catalog:default").ok().flatten()
            }
        });
    let Some(json_str) = raw else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<ModelCatalogEntry>>(&json_str)
        .map(sanitize_catalog_entries)
        .unwrap_or_default()
}

pub fn save_model_catalog(
    db: &Database,
    scope_id: &str,
    entries: Vec<ModelCatalogEntry>,
) -> Result<Vec<ModelCatalogEntry>, String> {
    let clean = sanitize_catalog_entries(entries);
    let json_str = serde_json::to_string(&clean).map_err(|e| e.to_string())?;
    db.set_setting(&catalog_setting_key(scope_id), &json_str)?;
    Ok(clean)
}

/// Build Codex-compatible `codedeck-model-catalog.json` content from user-configured entries,
/// matching CC Switch v4 (MIT) `codex_native_responses_template.json` & `codex_config.rs` schema.
pub fn build_codex_model_catalog_json(entries: &[ModelCatalogEntry]) -> Option<String> {
    if entries.is_empty() {
        return None;
    }

    let mut models = Vec::with_capacity(entries.len());
    for (idx, entry) in entries.iter().enumerate() {
        let display = entry
            .display_name
            .as_deref()
            .unwrap_or(entry.model.as_str());
        let supported_levels: Vec<Value> = entry
            .reasoning_levels
            .iter()
            .filter_map(|eff| {
                let desc = CANONICAL_REASONING_LEVELS
                    .iter()
                    .find(|(k, _)| k == eff)
                    .map(|(_, d)| *d)?;
                Some(json!({ "effort": eff, "description": desc }))
            })
            .collect();

        let mut modalities = vec!["text"];
        if entry.image_input {
            modalities.push("image");
        }
        if entry.audio_input {
            modalities.push("audio");
        }

        let compact_limit = (u128::from(entry.context_window) * 9 / 10) as u64;

        models.push(json!({
            "slug": entry.model,
            "display_name": display,
            "description": display,
            "base_instructions": "You are Codex, a coding agent. You and the user share the same workspace and collaborate to achieve the user's goals.",
            "default_reasoning_level": entry.default_reasoning_level,
            "supported_reasoning_levels": supported_levels,
            "shell_type": "shell_command",
            "visibility": "list",
            "supported_in_api": true,
            "priority": 1000 + idx,
            "supports_reasoning_summaries": true,
            "default_reasoning_summary": "none",
            "support_verbosity": false,
            "truncation_policy": {
                "mode": "bytes",
                "limit": 10000
            },
            "supports_parallel_tool_calls": true,
            "supports_image_detail_original": false,
            "context_window": entry.context_window,
            "max_context_window": entry.context_window,
            "auto_compact_token_limit": compact_limit,
            "effective_context_window_percent": 95,
            "experimental_supported_tools": [],
            "input_modalities": modalities,
            "supports_search_tool": false,
            "service_tiers": [],
            "additional_speed_tiers": [],
            "availability_nux": null,
            "upgrade": null,
            "use_responses_lite": false
        }));
    }

    serde_json::to_string_pretty(&json!({ "models": models })).ok()
}

/// Build ordered `/models` URL candidates (following CC Switch v4 MIT `build_models_url_candidates`).
pub fn build_models_url_candidates(base_url: &str, api_format: Option<&str>) -> Result<Vec<String>, String> {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("请先填写接口地址（Base URL）".into());
    }
    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
        return Err("接口地址必须以 http:// 或 https:// 开头".into());
    }

    if api_format == Some("gemini") || api_format == Some("google-generative-ai") {
        let root = trimmed
            .strip_suffix("/v1beta")
            .or_else(|| trimmed.strip_suffix("/v1"))
            .unwrap_or(trimmed);
        return Ok(vec![
            format!("{root}/v1beta/models?pageSize=1000"),
            format!("{root}/v1/models"),
        ]);
    }

    let mut out = Vec::new();
    let mut push_unique = |u: String| {
        if !out.contains(&u) {
            out.push(u);
        }
    };

    // Check if path already ends with `/v{digits}` (e.g. `/v1`, `/v4`)
    let last_seg = trimmed.rsplit('/').next().unwrap_or("");
    let ends_with_version = last_seg.starts_with('v')
        && last_seg.len() >= 2
        && last_seg[1..].bytes().all(|b| b.is_ascii_digit());

    if ends_with_version {
        push_unique(format!("{trimmed}/models"));
        if last_seg != "v1" {
            let without_ver = trimmed.trim_end_matches(last_seg).trim_end_matches('/');
            push_unique(format!("{without_ver}/v1/models"));
        }
    } else {
        push_unique(format!("{trimmed}/v1/models"));
        push_unique(format!("{trimmed}/models"));
    }

    // Fallback: strip Anthropic/coding compat suffixes (e.g. /api/anthropic, /claude)
    let lower = trimmed.to_ascii_lowercase();
    for suffix in KNOWN_COMPAT_SUFFIXES {
        if lower.ends_with(suffix) {
            let root = trimmed[..trimmed.len() - suffix.len()].trim_end_matches('/');
            if root.starts_with("http://") || root.starts_with("https://") {
                push_unique(format!("{root}/v1/models"));
                push_unique(format!("{root}/models"));
            }
        }
    }

    Ok(out)
}

#[derive(Debug, Deserialize)]
struct RawModelsResponse {
    data: Option<Vec<RawModelEntry>>,
    models: Option<Value>,
    has_more: Option<Value>,
    last_id: Option<Value>,
}

#[derive(Debug, Deserialize)]
struct RawModelEntry {
    id: String,
    #[serde(default)]
    owned_by: Option<String>,
    #[serde(default)]
    context_length: Option<u64>,
    #[serde(default)]
    max_context_length: Option<u64>,
    #[serde(default)]
    context_window: Option<u64>,
    #[serde(default)]
    supported_endpoint_types: Option<Value>,
}

fn is_non_chat_model(entry: &RawModelEntry) -> bool {
    let Some(Value::Array(types)) = &entry.supported_endpoint_types else {
        return false;
    };
    types
        .first()
        .and_then(Value::as_str)
        .is_some_and(|t| NON_CHAT_ENDPOINT_TYPES.contains(&t))
}

fn parse_models_response(
    resp: RawModelsResponse,
    is_gemini: bool,
    include_non_chat: bool,
) -> Vec<ProbedModelInfo> {
    let mut seen = HashSet::new();
    let mut items = Vec::new();

    if let Some(data) = resp.data {
        for m in data {
            if !include_non_chat && is_non_chat_model(&m) {
                continue;
            }
            let id = m.id.trim().to_string();
            if id.is_empty() || !seen.insert(id.clone()) {
                continue;
            }
            let api_ctx = m.context_window.or(m.context_length).or(m.max_context_length);
            let spec = resolve_official_model_spec(&id, api_ctx);
            items.push(ProbedModelInfo {
                id,
                owned_by: m.owned_by,
                suggested_context_window: spec.context_window,
                suggested_reasoning_levels: spec.reasoning_levels,
                suggested_default_reasoning: spec.default_reasoning_level,
                suggested_image_input: spec.image_input,
                suggested_audio_input: spec.audio_input,
                official_spec_matched: spec.matched,
            });
        }
    } else if let Some(Value::Array(arr)) = resp.models {
        for m in arr {
            let raw_id = ["slug", "id"]
                .iter()
                .find_map(|k| m.get(k)?.as_str().filter(|s| !s.trim().is_empty()))
                .or_else(|| {
                    let name = m.get("name")?.as_str()?;
                    name.strip_prefix("models/")
                        .or(is_gemini.then_some(name))
                        .filter(|s| !s.trim().is_empty())
                });
            let Some(id_str) = raw_id else {
                continue;
            };
            let id = id_str.trim().to_string();
            if !seen.insert(id.clone()) {
                continue;
            }
            let api_ctx = m
                .get("context_window")
                .or_else(|| m.get("inputTokenLimit"))
                .and_then(Value::as_u64);
            let spec = resolve_official_model_spec(&id, api_ctx);
            items.push(ProbedModelInfo {
                id,
                owned_by: m.get("owned_by").and_then(Value::as_str).map(str::to_string),
                suggested_context_window: spec.context_window,
                suggested_reasoning_levels: spec.reasoning_levels,
                suggested_default_reasoning: spec.default_reasoning_level,
                suggested_image_input: spec.image_input,
                suggested_audio_input: spec.audio_input,
                official_spec_matched: spec.matched,
            });
        }
    }

    items.sort_by(|a, b| a.id.cmp(&b.id));
    items
}

fn build_probe_headers(api_key: &str, mode: &str) -> Result<HeaderMap, String> {
    let mut headers = HeaderMap::new();
    headers.insert(
        USER_AGENT,
        HeaderValue::from_str(CODEDECK_UA).unwrap_or_else(|_| HeaderValue::from_static("CodeDeck")),
    );
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return Err("请先填写或选择一个有效的 API Key 再探测模型".into());
    }
    match mode {
        "anthropic" => {
            headers.insert(
                HeaderName::from_static("x-api-key"),
                HeaderValue::from_str(trimmed).map_err(|e| format!("API Key 格式非法: {e}"))?,
            );
            headers.insert(
                HeaderName::from_static("anthropic-version"),
                HeaderValue::from_static("2023-06-01"),
            );
        }
        "gemini" => {
            headers.insert(
                HeaderName::from_static("x-goog-api-key"),
                HeaderValue::from_str(trimmed).map_err(|e| format!("API Key 格式非法: {e}"))?,
            );
        }
        _ => {
            headers.insert(
                AUTHORIZATION,
                HeaderValue::from_str(&format!("Bearer {trimmed}"))
                    .map_err(|e| format!("API Key 格式非法: {e}"))?,
            );
        }
    }
    Ok(headers)
}

/// Probe live available models using an API Key + Base URL (supporting OpenAI, Anthropic,
/// Gemini, and 66code/new-api gateways with automatic pagination and auth fallback).
pub async fn probe_provider_models(
    client: &reqwest::Client,
    base_url: &str,
    api_key: &str,
    api_format: Option<&str>,
    include_non_chat: bool,
) -> Result<Vec<ProbedModelInfo>, String> {
    let candidates = build_models_url_candidates(base_url, api_format)?;
    let primary_mode = match api_format {
        Some("anthropic") | Some("anthropic-messages") => "anthropic",
        Some("gemini") | Some("google-generative-ai") => "gemini",
        _ => "bearer",
    };
    let is_gemini = primary_mode == "gemini";
    let primary_headers = build_probe_headers(api_key, primary_mode)?;

    let mut last_err = String::new();
    for url in &candidates {
        let resp = client
            .get(url)
            .headers(primary_headers.clone())
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| format!("探测请求失败: {e}"))?;

        let status = resp.status();
        if status.is_success() {
            let mut parsed: RawModelsResponse = resp
                .json()
                .await
                .map_err(|e| format!("解析模型列表响应失败: {e}"))?;

            // Optional Anthropic cursor pagination (up to 6 extra pages, 10s deadline)
            if parsed.has_more.as_ref().and_then(Value::as_bool) == Some(true) {
                if let (Some(mut cursor), Some(data)) = (
                    parsed
                        .last_id
                        .as_ref()
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    parsed.data.as_mut(),
                ) {
                    let deadline = Instant::now() + Duration::from_secs(10);
                    let mut seen: HashSet<String> = data.iter().map(|m| m.id.clone()).collect();
                    for _ in 0..6 {
                        if Instant::now() >= deadline {
                            break;
                        }
                        let Ok(mut next_url) = url::Url::parse(url) else {
                            break;
                        };
                        next_url.query_pairs_mut().append_pair("after_id", &cursor).append_pair("limit", "100");
                        let Ok(r2) = client
                            .get(next_url)
                            .headers(primary_headers.clone())
                            .timeout(Duration::from_secs(5))
                            .send()
                            .await
                        else {
                            break;
                        };
                        if !r2.status().is_success() {
                            break;
                        }
                        let Ok(page2) = r2.json::<RawModelsResponse>().await else {
                            break;
                        };
                        let before = data.len();
                        for m in page2.data.unwrap_or_default() {
                            if seen.insert(m.id.clone()) {
                                data.push(m);
                            }
                        }
                        if page2.has_more.as_ref().and_then(Value::as_bool) != Some(true)
                            || data.len() == before
                        {
                            break;
                        }
                        let Some(next_id) = page2.last_id.as_ref().and_then(Value::as_str) else {
                            break;
                        };
                        cursor = next_id.to_string();
                    }
                }
            }

            return Ok(parse_models_response(parsed, is_gemini, include_non_chat));
        }

        // If auto/bearer got 400/401, retry once with Anthropic `x-api-key` + `anthropic-version`
        if primary_mode == "bearer"
            && (status == StatusCode::UNAUTHORIZED || status == StatusCode::BAD_REQUEST)
        {
            if let Ok(anth_headers) = build_probe_headers(api_key, "anthropic") {
                if let Ok(r_anth) = client
                    .get(url)
                    .headers(anth_headers)
                    .timeout(Duration::from_secs(10))
                    .send()
                    .await
                {
                    if r_anth.status().is_success() {
                        if let Ok(parsed) = r_anth.json::<RawModelsResponse>().await {
                            return Ok(parse_models_response(parsed, false, include_non_chat));
                        }
                    }
                }
            }
        }

        let body = resp.text().await.unwrap_or_default();
        let snippet: String = body.chars().take(240).collect();
        last_err = format!("HTTP {status}: {snippet}");

        if status == StatusCode::NOT_FOUND || status == StatusCode::METHOD_NOT_ALLOWED {
            continue;
        }
        return Err(format!("探测失败（{last_err}）"));
    }

    Err(format!("所有候选接口均探测失败（{last_err}）"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn url_candidates_handle_v1_v4_and_anthropic_suffixes() {
        assert_eq!(
            build_models_url_candidates("https://api.66code.cc/v1", None).unwrap(),
            vec!["https://api.66code.cc/v1/models"]
        );
        assert_eq!(
            build_models_url_candidates("https://api.66code.cc/anthropic", None).unwrap(),
            vec![
                "https://api.66code.cc/anthropic/v1/models",
                "https://api.66code.cc/anthropic/models",
                "https://api.66code.cc/v1/models",
                "https://api.66code.cc/models",
            ]
        );
        assert_eq!(
            build_models_url_candidates("https://open.bigmodel.cn/api/coding/paas/v4", None).unwrap(),
            vec![
                "https://open.bigmodel.cn/api/coding/paas/v4/models",
                "https://open.bigmodel.cn/api/coding/paas/v1/models",
            ]
        );
    }

    #[test]
    fn catalog_sanitizes_persists_and_generates_valid_codex_json() {
        let dir = tempdir().unwrap();
        let db = Database::open_at(&dir.path().join("mc.sqlite")).unwrap();

        let saved = save_model_catalog(
            &db,
            "66code-official",
            vec![
                ModelCatalogEntry {
                    model: "gpt-6.1-sol".into(),
                    display_name: Some("GPT-6.1 Sol".into()),
                    follow_official_defaults: false,
                    context_window: 400_000,
                    reasoning_levels: vec!["xhigh".into(), "low".into(), "bogus".into(), "high".into()],
                    default_reasoning_level: "high".into(),
                    image_input: true,
                    audio_input: false,
                    is_default: true,
                },
                ModelCatalogEntry {
                    model: "deepseek-v4.1-flash".into(),
                    display_name: None,
                    follow_official_defaults: false,
                    context_window: 128_000,
                    reasoning_levels: vec!["none".into(), "medium".into()],
                    default_reasoning_level: "invalid-level".into(),
                    image_input: false,
                    audio_input: false,
                    is_default: true, // duplicate default should be normalized
                },
            ],
        )
        .unwrap();

        assert_eq!(saved.len(), 2);
        assert!(saved[0].is_default);
        assert!(!saved[1].is_default);
        assert_eq!(saved[0].reasoning_levels, vec!["low", "high", "xhigh"]);
        assert_eq!(saved[1].default_reasoning_level, "medium");

        let reloaded = load_model_catalog(&db, "66code-official");
        assert_eq!(reloaded, saved);

        let catalog_json = build_codex_model_catalog_json(&reloaded).unwrap();
        let parsed: Value = serde_json::from_str(&catalog_json).unwrap();
        let models = parsed["models"].as_array().unwrap();
        assert_eq!(models.len(), 2);
        assert_eq!(models[0]["slug"], "gpt-6.1-sol");
        assert_eq!(models[0]["context_window"], 400_000);
        assert_eq!(models[0]["max_context_window"], 400_000);
        assert_eq!(models[0]["auto_compact_token_limit"], 360_000);
        assert_eq!(models[0]["input_modalities"], json!(["text", "image"]));
        assert_eq!(models[0]["default_reasoning_level"], "high");
        assert_eq!(models[1]["input_modalities"], json!(["text"]));
    }

    #[test]
    fn parse_response_filters_non_chat_when_disabled() {
        let raw: RawModelsResponse = serde_json::from_value(json!({
            "data": [
                { "id": "gpt-6.1-sol", "owned_by": "openai", "supported_endpoint_types": ["openai"] },
                { "id": "gpt-image-1.5", "owned_by": "openai", "supported_endpoint_types": ["image-generation"] },
                { "id": "claude-sonnet-5-5", "owned_by": "anthropic" }
            ]
        }))
        .unwrap();
        let chat_only = parse_models_response(raw, false, false);
        assert_eq!(chat_only.len(), 2);
        assert_eq!(chat_only[0].id, "claude-sonnet-5-5");
        assert_eq!(chat_only[1].id, "gpt-6.1-sol");
    }

    #[test]
    fn follow_official_defaults_applies_accurate_vendor_specs() {
        let entries = sanitize_catalog_entries(vec![
            ModelCatalogEntry {
                model: "gemini-2.5-pro".into(),
                display_name: None,
                follow_official_defaults: true,
                context_window: 32_000,
                reasoning_levels: vec!["none".into()],
                default_reasoning_level: "none".into(),
                image_input: false,
                audio_input: false,
                is_default: true,
            },
            ModelCatalogEntry {
                model: "deepseek-r1".into(),
                display_name: None,
                follow_official_defaults: true,
                context_window: 999_999,
                reasoning_levels: vec!["none".into()],
                default_reasoning_level: "none".into(),
                image_input: true,
                audio_input: true,
                is_default: false,
            },
        ]);
        assert_eq!(entries[0].context_window, 1_048_576);
        assert!(entries[0].image_input);
        assert!(entries[0].audio_input);
        assert_eq!(entries[1].context_window, 128_000);
        assert!(!entries[1].image_input);
        assert!(!entries[1].audio_input);
        assert_eq!(entries[1].reasoning_levels, vec!["low", "medium", "high"]);
    }
}
