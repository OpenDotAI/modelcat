use super::{
    ANTHROPIC_VERSION, CLAUDE_BILLING_PREFIX, CLAUDE_CLI_USER_AGENT, CLAUDE_CODE_SYSTEM_PREFIX,
    CLAUDE_CODE_VERSION, CLAUDE_COUNT_TOKENS_BETAS, CLAUDE_FINGERPRINT_SALT, CLAUDE_NODE_VERSION,
    CLAUDE_REQUIRED_BETAS, CLAUDE_SDK_VERSION,
};
use axum::http::{header, HeaderMap, HeaderValue};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use uuid::Uuid;

fn is_safe_anthropic_beta_token(tok: &str) -> bool {
    !tok.is_empty()
        && tok.len() <= 128
        && tok
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'))
}

/// Cleanly merge required Claude OAuth betas (`oauth-2025-04-20`, `claude-code-20250219`, etc.)
/// — or the smaller `/v1/messages/count_tokens` beta profile — with any safe client-supplied
/// `anthropic-beta` header flags without duplicates.
pub(crate) fn merge_claude_oauth_betas(
    incoming: Option<&HeaderMap>,
    is_count_tokens: bool,
) -> String {
    let base_betas = if is_count_tokens {
        CLAUDE_COUNT_TOKENS_BETAS
    } else {
        CLAUDE_REQUIRED_BETAS
    };
    let mut seen: HashSet<String> = HashSet::with_capacity(base_betas.len() + 8);
    let mut out: Vec<String> = Vec::with_capacity(base_betas.len() + 8);
    for &beta in base_betas {
        let lower = beta.to_ascii_lowercase();
        if seen.insert(lower) {
            out.push(beta.to_owned());
        }
    }
    if let Some(headers) = incoming {
        for value in headers.get_all("anthropic-beta") {
            let Ok(raw) = value.to_str() else { continue };
            for part in raw.split(',') {
                let tok = part.trim();
                if !is_safe_anthropic_beta_token(tok) {
                    continue;
                }
                let lower = tok.to_ascii_lowercase();
                if seen.insert(lower) && out.len() < 32 {
                    out.push(tok.to_owned());
                }
            }
        }
    }
    out.join(",")
}

/// Deterministic UUID representation of a session ID, matching Claude Code's
/// `x-claude-code-session-id` and `metadata.user_id.session_id` expectations.
pub(crate) fn session_uuid(session_id: &str) -> String {
    let trimmed = session_id.trim();
    if let Ok(u) = Uuid::parse_str(trimmed) {
        return u.to_string();
    }
    if trimmed.is_empty() {
        return Uuid::new_v4().to_string();
    }
    let d = Sha256::digest(format!("modelcat-claude-session:{trimmed}").as_bytes());
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&d[..16]);
    Uuid::from_bytes(bytes).to_string()
}

/// Stable 64-hex-char device ID per daemon process for Claude Code `metadata.user_id`.
fn claude_device_id() -> &'static str {
    static ID: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    ID.get_or_init(|| format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple()))
        .as_str()
}

pub(super) fn is_claude_code_user_id(user_id: &str) -> bool {
    let Ok(v) = serde_json::from_str::<Value>(user_id) else {
        return false;
    };
    let device = v.get("device_id").and_then(|d| d.as_str()).unwrap_or_default();
    if device.len() != 64
        || !device
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return false;
    }
    if Uuid::parse_str(
        v.get("session_id")
            .and_then(|s| s.as_str())
            .unwrap_or_default(),
    )
    .is_err()
    {
        return false;
    }
    match v
        .get("account_uuid")
        .and_then(|a| a.as_str())
        .unwrap_or_default()
    {
        "" => true,
        a => Uuid::parse_str(a).is_ok(),
    }
}

fn claude_code_user_id(session_id: &str) -> String {
    json!({
        "device_id": claude_device_id(),
        "account_uuid": "",
        "session_id": session_uuid(session_id),
    })
    .to_string()
}

fn first_user_text(v: &Value) -> String {
    let Some(msgs) = v.get("messages").and_then(|m| m.as_array()) else {
        return String::new();
    };
    for msg in msgs {
        if msg.get("role").and_then(|r| r.as_str()) != Some("user") {
            continue;
        }
        let candidate = match msg.get("content") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Array(parts)) => parts
                .iter()
                .filter(|p| p.get("type").and_then(|t| t.as_str()) == Some("text"))
                .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
                .next_back()
                .unwrap_or_default()
                .to_owned(),
            _ => String::new(),
        };
        if !candidate.is_empty() {
            return candidate;
        }
    }
    String::new()
}

fn fingerprint_hash(message_text: &str) -> String {
    let chars: Vec<char> = message_text.chars().collect();
    let picked: String = [4usize, 7, 20]
        .iter()
        .map(|&i| chars.get(i).copied().unwrap_or('0'))
        .collect();
    let input = format!("{CLAUDE_FINGERPRINT_SALT}{picked}{CLAUDE_CODE_VERSION}");
    let hash = format!("{:x}", Sha256::digest(input.as_bytes()));
    hash[..3].to_owned()
}

/// Apply Claude Subscription OAuth headers to an outbound Anthropic API request:
/// - `Authorization: Bearer <access_token>` (marked sensitive; NEVER sets `x-api-key`)
/// - `anthropic-version: 2023-06-01` (or safe client-supplied version)
/// - `anthropic-beta`: merged required OAuth betas (or `count_tokens` betas) + client-supplied betas
/// - Claude Code CLI & `@anthropic-ai/sdk` identity headers (`user-agent`, `x-app`,
///   `x-stainless-*`, `x-claude-code-session-id`, `x-client-request-id`)
pub(crate) fn apply_claude_oauth_headers(
    mut request: reqwest::RequestBuilder,
    access_token: &str,
    session_id: &str,
    incoming: Option<&HeaderMap>,
    is_stream: bool,
    is_count_tokens: bool,
) -> reqwest::RequestBuilder {
    if let Ok(mut auth_val) = HeaderValue::from_str(&format!("Bearer {access_token}")) {
        auth_val.set_sensitive(true);
        request = request.header(header::AUTHORIZATION, auth_val);
    }
    let version = incoming
        .and_then(|h| h.get("anthropic-version"))
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 32 && !s.contains(['\r', '\n']))
        .unwrap_or(ANTHROPIC_VERSION);
    let effective_session = session_uuid(session_id);
    request
        .header("anthropic-version", version)
        .header(
            "anthropic-beta",
            merge_claude_oauth_betas(incoming, is_count_tokens),
        )
        .header(header::USER_AGENT, CLAUDE_CLI_USER_AGENT)
        .header("anthropic-dangerous-direct-browser-access", "true")
        .header("x-app", "cli")
        .header("x-stainless-retry-count", "0")
        .header("x-stainless-runtime", "node")
        .header("x-stainless-lang", "js")
        .header("x-stainless-timeout", "600")
        .header("x-stainless-package-version", CLAUDE_SDK_VERSION)
        .header("x-stainless-runtime-version", CLAUDE_NODE_VERSION)
        .header("x-stainless-os", "MacOS")
        .header("x-stainless-arch", "arm64")
        .header("x-claude-code-session-id", effective_session)
        .header("x-client-request-id", Uuid::new_v4().to_string())
        .header(
            header::ACCEPT,
            if is_stream {
                "text/event-stream"
            } else {
                "application/json"
            },
        )
}

/// Ensure Claude Code's billing header and `"You are Claude Code, Anthropic's official CLI for Claude."`
/// preamble lead the Messages API `system` field without dropping any user-supplied system prompt,
/// and stamp `metadata.user_id` on `/v1/messages` (omitted on `/v1/messages/count_tokens`).
pub(crate) fn ensure_claude_code_system(
    body: &mut Value,
    session_id: &str,
    is_count_tokens: bool,
) {
    let fp_hash = fingerprint_hash(&first_user_text(body));
    let Some(obj) = body.as_object_mut() else {
        return;
    };

    if !is_count_tokens && !session_id.trim().is_empty() {
        if let Some(m) = obj
            .entry("metadata")
            .or_insert_with(|| json!({}))
            .as_object_mut()
        {
            let keep = m
                .get("user_id")
                .and_then(|u| u.as_str())
                .is_some_and(is_claude_code_user_id);
            if !keep {
                m.insert("user_id".into(), json!(claude_code_user_id(session_id)));
            }
        }
    }

    let billing_block = json!({
        "type": "text",
        "text": format!(
            "{CLAUDE_BILLING_PREFIX} cc_version={CLAUDE_CODE_VERSION}.{fp_hash}; cc_entrypoint=cli;"
        )
    });
    let prefix_block = json!({
        "type": "text",
        "text": CLAUDE_CODE_SYSTEM_PREFIX
    });

    let mut caller_blocks: Vec<Value> = Vec::new();
    match obj.get("system") {
        None | Some(Value::Null) => {}
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if !trimmed.is_empty() && !trimmed.starts_with(CLAUDE_BILLING_PREFIX) {
                let tail = trimmed
                    .strip_prefix(CLAUDE_CODE_SYSTEM_PREFIX)
                    .map(str::trim_start)
                    .unwrap_or(s.as_str());
                if !tail.trim().is_empty() {
                    caller_blocks.push(json!({"type": "text", "text": tail}));
                }
            }
        }
        Some(Value::Array(blocks)) => {
            for block in blocks {
                let text_opt = block
                    .get("type")
                    .and_then(Value::as_str)
                    .filter(|&t| t == "text")
                    .and_then(|_| block.get("text").and_then(Value::as_str));
                if let Some(text) = text_opt {
                    let trimmed = text.trim();
                    if trimmed.starts_with(CLAUDE_BILLING_PREFIX) {
                        continue;
                    }
                    if let Some(rest) = trimmed.strip_prefix(CLAUDE_CODE_SYSTEM_PREFIX) {
                        let rest = rest.trim_start();
                        if rest.is_empty() {
                            continue;
                        }
                        let mut cloned = block.clone();
                        if let Some(map) = cloned.as_object_mut() {
                            map.insert("text".into(), Value::String(rest.to_owned()));
                        }
                        caller_blocks.push(cloned);
                        continue;
                    }
                }
                caller_blocks.push(block.clone());
            }
        }
        _ => return,
    }

    let mut next = Vec::with_capacity(2 + caller_blocks.len());
    next.push(billing_block);
    next.push(prefix_block);
    next.extend(caller_blocks);
    obj.insert("system".into(), Value::Array(next));
}
