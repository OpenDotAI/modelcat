//! Anthropic Claude Subscription PKCE OAuth flow (`Claude 账号`), single-flight
//! lazy token refresh, and Claude OAuth header/system shaping.
//!
//! Security & anti-ban invariants enforced here:
//! - Personal-use only: `MarketSourceKind::OauthClaude` is ALWAYS blocked from public
//!   market selling (even if `MODELCAT_ALLOW_OAUTH_MARKET=1` is set).
//! - Fail-closed egress: every outbound HTTP call (token exchange, refresh, model
//!   discovery, inference) routes strictly through `App::client_for_policy*` with
//!   `redirect::Policy::none()` — never falls back to direct IP when locked.
//! - Zero token leakage: `access_token` and `refresh_token` are stored exclusively
//!   in ModelCat's encrypted keychain (`secrets.enc`), redacted in `Debug`, and
//!   never returned in API views or error messages.
//! - Constant-time `state` validation & bounded in-memory pending session store
//!   (TTL 10 min, max 32 sessions) with single-use code redemption tracking.

use super::{failure, persist, saved, Connection, Protocol};
use crate::{
    net_policy::{AccountNetworkPolicy, EgressMode},
    state::{now, App, ClaudeOAuthEndpoints},
};
use anyhow::{anyhow, bail, ensure, Context, Result};
use axum::{
    extract::{Path, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use base64::Engine;
use futures_util::StreamExt;
use rand::RngCore;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fmt,
    sync::Arc,
    time::{Duration, Instant},
};
use uuid::Uuid;

pub(crate) const CLAUDE_OAUTH_AUTHORIZE_URL: &str = "https://claude.ai/oauth/authorize";
pub(crate) const CLAUDE_OAUTH_REDIRECT_URI: &str =
    "https://console.anthropic.com/oauth/code/callback";
pub(crate) const CLAUDE_OAUTH_TOKEN_URL: &str = "https://api.anthropic.com/v1/oauth/token";
pub(crate) const CLAUDE_OAUTH_API_BASE: &str = "https://api.anthropic.com/v1/";
pub(crate) const CLAUDE_OAUTH_SCOPES: &str =
    "user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload";
pub(crate) const CLAUDE_CODE_VERSION: &str = "2.1.260";
pub(crate) const CLAUDE_SDK_VERSION: &str = "0.94.0";
pub(crate) const CLAUDE_NODE_VERSION: &str = "v26.3.0";
pub(crate) const CLAUDE_CLI_USER_AGENT: &str = "claude-cli/2.1.260 (external, cli)";
pub(crate) const CLAUDE_CODE_SYSTEM_PREFIX: &str =
    "You are Claude Code, Anthropic's official CLI for Claude.";
const CLAUDE_BILLING_PREFIX: &str = "x-anthropic-billing-header:";
const CLAUDE_FINGERPRINT_SALT: &str = "59cf53e54c78";
pub(crate) const ANTHROPIC_VERSION: &str = "2023-06-01";

/// Refresh threshold: 5 minutes (300 seconds) before token expiry.
pub(crate) const REFRESH_MARGIN_SECS: i64 = 300;
const SESSION_TTL: Duration = Duration::from_secs(600);
const MAX_PENDING_SESSIONS: usize = 32;
const MAX_MODELS_PAGES: usize = 10;
const MAX_MODELS_BYTES: usize = 2 << 20;
const MAX_TOKEN_RESPONSE_BYTES: usize = 1 << 20;

const B64URL: base64::engine::general_purpose::GeneralPurpose =
    base64::engine::general_purpose::URL_SAFE_NO_PAD;

pub(crate) const CLAUDE_REQUIRED_BETAS: &[&str] = &[
    "claude-code-20250219",
    "oauth-2025-04-20",
    "interleaved-thinking-2025-05-14",
    "context-management-2025-06-27",
    "prompt-caching-scope-2026-01-05",
    "effort-2025-11-24",
    "fallback-credit-2026-06-01",
    "extended-cache-ttl-2025-04-11",
];

pub(crate) const CLAUDE_COUNT_TOKENS_BETAS: &[&str] = &[
    "claude-code-20250219",
    "oauth-2025-04-20",
    "interleaved-thinking-2025-05-14",
    "context-management-2025-06-27",
    "token-counting-2024-11-01",
];

pub(crate) const FALLBACK_CLAUDE_MODELS: &[&str] = &[
    "claude-opus-4-6",
    "claude-sonnet-4-6",
    "claude-sonnet-4-5-20250929",
    "claude-haiku-4-5-20251001",
];

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Credential {
    pub(crate) refresh_token: String,
    pub(crate) expires_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) account_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) email: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) org_id: Option<String>,
    #[serde(default)]
    pub(crate) session_id: String,
}

impl fmt::Debug for Credential {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ClaudeCredential")
            .field("refresh_token", &"[REDACTED]")
            .field("expires_at", &self.expires_at)
            .field("account_id", &self.account_id)
            .field("email", &self.email)
            .field("org_id", &self.org_id)
            .field("session_id", &self.session_id)
            .finish()
    }
}

impl Credential {
    pub(crate) fn from_tokens(tokens: &Value, previous: Option<&Self>) -> Result<(String, Self)> {
        let access = tokens["access_token"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .context("Anthropic 授权响应缺少访问令牌")?;
        HeaderValue::from_str(access).context("Anthropic 授权服务返回了无效访问令牌")?;

        let refresh = tokens["refresh_token"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                previous
                    .map(|old| old.refresh_token.as_str())
                    .filter(|s| !s.is_empty())
            })
            .context("Anthropic 授权响应缺少刷新令牌，请重新授权")?;

        let expires_in = tokens["expires_in"]
            .as_i64()
            .filter(|&n| n > 0)
            .unwrap_or(28_800);
        let expires_at = now().saturating_add(expires_in);

        let email = tokens["account"]["email_address"]
            .as_str()
            .or_else(|| tokens["account"]["email"].as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 254)
            .map(str::to_owned)
            .or_else(|| previous.and_then(|old| old.email.clone()));

        let org_id = tokens["organization"]["uuid"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 128)
            .map(str::to_owned)
            .or_else(|| previous.and_then(|old| old.org_id.clone()));

        let account_id = tokens["account"]["uuid"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 128)
            .map(str::to_owned)
            .or_else(|| org_id.clone())
            .or_else(|| email.as_deref().map(str::to_ascii_lowercase))
            .or_else(|| {
                asale_client_core::cli_import::jwt_claims(access)
                    .and_then(|c| c["sub"].as_str().map(str::trim).map(str::to_owned))
                    .filter(|s| !s.is_empty())
            })
            .or_else(|| previous.and_then(|old| old.account_id.clone()));

        let session_id = previous
            .map(|old| old.session_id.trim())
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| Uuid::new_v4().to_string());

        Ok((
            access.to_owned(),
            Self {
                refresh_token: refresh.to_owned(),
                expires_at,
                account_id,
                email,
                org_id,
                session_id,
            },
        ))
    }

    pub(crate) fn effective_session_id(&self) -> String {
        let trimmed = self.session_id.trim();
        if trimmed.is_empty() {
            Uuid::new_v4().to_string()
        } else {
            trimmed.to_owned()
        }
    }
}

#[derive(Clone)]
pub(crate) struct PendingSession {
    pub(crate) session_id: String,
    pub(crate) label: String,
    pub(crate) connection_id: Option<String>,
    pub(crate) code_verifier: String,
    pub(crate) state: String,
    pub(crate) authorize_url: String,
    pub(crate) redirect_uri: String,
    pub(crate) network_policy: AccountNetworkPolicy,
    pub(crate) cat_relay_key: Option<String>,
    pub(crate) endpoints: ClaudeOAuthEndpoints,
    pub(crate) created_at: Instant,
    pub(crate) completing: bool,
    pub(crate) code_redeemed: bool,
}

#[derive(Default)]
pub(crate) struct PendingStore {
    sessions: HashMap<String, PendingSession>,
}

impl PendingStore {
    fn prune_expired(&mut self) {
        self.sessions
            .retain(|_, s| s.completing || s.created_at.elapsed() < SESSION_TTL);
    }

    fn insert(&mut self, session: PendingSession) -> Result<()> {
        self.prune_expired();
        if self.sessions.len() >= MAX_PENDING_SESSIONS {
            bail!("当前进行中的 Claude 授权会话过多，请完成或取消后再试");
        }
        self.sessions.insert(session.session_id.clone(), session);
        Ok(())
    }

    fn get_active(&mut self, session_id: &str) -> Option<PendingSession> {
        self.prune_expired();
        self.sessions.get(session_id).cloned()
    }

    fn claim_complete(&mut self, session_id: &str) -> std::result::Result<PendingSession, (StatusCode, &'static str)> {
        self.prune_expired();
        let Some(sess) = self.sessions.get_mut(session_id) else {
            return Err((
                StatusCode::NOT_FOUND,
                "授权会话不存在、已取消或已过期，请重新生成授权链接",
            ));
        };
        if sess.completing {
            return Err((
                StatusCode::CONFLICT,
                "授权正在完成，请勿重复提交",
            ));
        }
        if sess.created_at.elapsed() >= SESSION_TTL {
            self.sessions.remove(session_id);
            return Err((
                StatusCode::GONE,
                "Claude 授权链接已过期，请重新生成",
            ));
        }
        if sess.code_redeemed {
            self.sessions.remove(session_id);
            return Err((
                StatusCode::GONE,
                "本次授权码已使用，请重新生成新的 Claude 授权链接",
            ));
        }
        sess.completing = true;
        Ok(sess.clone())
    }

    fn mark_code_redeemed(&mut self, session_id: &str) {
        if let Some(sess) = self.sessions.get_mut(session_id) {
            sess.code_redeemed = true;
        }
    }

    fn release_complete(&mut self, session_id: &str) {
        let should_remove = self
            .sessions
            .get(session_id)
            .is_some_and(|s| s.code_redeemed || s.created_at.elapsed() >= SESSION_TTL);
        if should_remove {
            self.sessions.remove(session_id);
        } else if let Some(sess) = self.sessions.get_mut(session_id) {
            sess.completing = false;
        }
    }

    fn consume(&mut self, session_id: &str) -> bool {
        self.sessions.remove(session_id).is_some()
    }

    fn is_active(&mut self, session_id: &str) -> bool {
        self.prune_expired();
        self.sessions.contains_key(session_id)
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.sessions.len()
    }
}

#[derive(Deserialize)]
pub(crate) struct StartInput {
    pub(crate) label: String,
    #[serde(default, alias = "id")]
    pub(crate) connection_id: Option<String>,
    #[serde(default)]
    pub(crate) network_policy: Option<AccountNetworkPolicy>,
    #[serde(default)]
    pub(crate) cat_relay_key: Option<String>,
    #[serde(default)]
    pub(crate) proxy_url: Option<String>,
    #[serde(default)]
    pub(crate) strict_egress_lock: Option<bool>,
}

#[derive(Deserialize)]
pub(crate) struct CompleteInput {
    pub(crate) session_id: String,
    pub(crate) code: String,
}

#[derive(Deserialize)]
pub(crate) struct CancelInput {
    pub(crate) session_id: String,
}

fn resolve_start_policy(
    input: &StartInput,
    existing: Option<&Connection>,
) -> AccountNetworkPolicy {
    if let Some(policy) = &input.network_policy {
        let mut merged = super::merge_network_policy(Some(policy.clone()), existing);
        if let Some(strict) = input.strict_egress_lock {
            merged.strict_egress_lock = strict;
        }
        return merged;
    }
    if let Some(proxy) = input
        .proxy_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let raw = AccountNetworkPolicy {
            mode: EgressMode::DedicatedProxy {
                proxy_url: proxy.to_owned(),
            },
            strict_egress_lock: input.strict_egress_lock.unwrap_or(true),
            ip_probe_url: existing.and_then(|c| c.network_policy.ip_probe_url.clone()),
        };
        return super::merge_network_policy(Some(raw), existing);
    }
    if let Some(prev) = existing {
        let mut policy = prev.network_policy.clone();
        if let Some(strict) = input.strict_egress_lock {
            policy.strict_egress_lock = strict;
        }
        return policy;
    }
    AccountNetworkPolicy {
        mode: EgressMode::InheritWorkspace,
        strict_egress_lock: input.strict_egress_lock.unwrap_or(true),
        ip_probe_url: None,
    }
}

/// Generate a cryptographically random PKCE verifier (32 bytes -> 43 base64url chars)
/// and its S256 challenge.
pub(crate) fn generate_pkce() -> (String, String) {
    let mut raw = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut raw);
    let verifier = B64URL.encode(raw);
    let digest = Sha256::digest(verifier.as_bytes());
    let challenge = B64URL.encode(digest);
    (verifier, challenge)
}

/// Generate a cryptographically random 32-char base64url OAuth state token (24 random bytes).
pub(crate) fn generate_state() -> String {
    let mut raw = [0u8; 24];
    rand::rngs::OsRng.fill_bytes(&mut raw);
    B64URL.encode(raw)
}

/// Constant-time equality comparison for OAuth `state` validation (prevents timing side-channels).
pub(crate) fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    let mut diff = ab.len() ^ bb.len();
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= usize::from(x ^ y);
    }
    diff == 0
}

fn encode_oauth_query_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.as_bytes() {
        let unreserved = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~');
        if unreserved {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

pub(crate) fn build_authorize_url(
    endpoints: &ClaudeOAuthEndpoints,
    client_id: &str,
    code_challenge: &str,
    state: &str,
) -> Result<String> {
    let parsed = Url::parse(endpoints.authorize_url.trim())
        .context("无效的 Claude 授权地址")?;
    ensure!(
        matches!(parsed.scheme(), "https" | "http"),
        "无效的 Claude 授权地址协议"
    );
    let base = endpoints.authorize_url.trim().trim_end_matches('?');
    let params = [
        ("code", "true"),
        ("response_type", "code"),
        ("client_id", client_id),
        ("redirect_uri", endpoints.redirect_uri.as_str()),
        ("scope", CLAUDE_OAUTH_SCOPES),
        ("code_challenge", code_challenge),
        ("code_challenge_method", "S256"),
        ("state", state),
    ];
    let query: String = params
        .iter()
        .map(|(k, v)| {
            format!(
                "{}={}",
                encode_oauth_query_component(k),
                encode_oauth_query_component(v)
            )
        })
        .collect::<Vec<_>>()
        .join("&");
    let sep = if base.contains('?') { '&' } else { '?' };
    Ok(format!("{base}{sep}{query}"))
}

fn is_valid_claude_code_token(code: &str) -> bool {
    if code.is_empty() || code.len() > 1024 {
        return false;
    }
    !code
        .chars()
        .any(|c| (c as u32) <= 0x20 || c == '\x7f' || matches!(c, '?' | '&' | '#' | '='))
}

fn truncate_safe_err(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_control())
        .take(64)
        .collect()
}

fn parse_query_pairs(raw: &str) -> HashMap<String, Vec<String>> {
    let mut map: HashMap<String, Vec<String>> = HashMap::new();
    let probe = format!("http://localhost/?{raw}");
    if let Ok(parsed) = Url::parse(&probe) {
        for (k, v) in parsed.query_pairs() {
            map.entry(k.into_owned()).or_default().push(v.into_owned());
        }
    }
    map
}

fn redirect_uri_origin_and_path_match(parsed: &Url, expected_redirect_uri: &str) -> bool {
    let Ok(expected) = Url::parse(expected_redirect_uri.trim()) else {
        return false;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    let scheme_ok = parsed.scheme().eq_ignore_ascii_case(expected.scheme());
    let host_ok = parsed
        .host_str()
        .zip(expected.host_str())
        .is_some_and(|(a, b)| a.eq_ignore_ascii_case(b));
    let port_ok = parsed.port_or_known_default() == expected.port_or_known_default();
    let path_ok = parsed.path().trim_end_matches('/') == expected.path().trim_end_matches('/');
    scheme_ok && host_ok && port_ok && path_ok
}

/// Extract and strictly validate the authorization code from user paste input:
/// 1. `<code>#<state>` (Anthropic hosted code-display callback format; requires non-empty
///    constant-time `state` match)
/// 2. Full callback URL (`https://console.anthropic.com/oauth/code/callback?code=...&state=...`;
///    validates origin + path match `expected_redirect_uri`, rejects `?error=...`, conflicting
///    params, and requires non-empty constant-time `state` match)
///
/// Bare `<code>` without `#state` is rejected so CSRF `state` binding can never be bypassed.
pub(crate) fn parse_claude_callback_input(
    raw: &str,
    expected_state: &str,
    expected_redirect_uri: &str,
) -> Result<String> {
    let s = raw.trim();
    ensure!(
        !s.is_empty(),
        "请粘贴完整的 code#state 授权码或回调链接"
    );
    ensure!(s.len() <= 8192, "粘贴的授权内容过长，请重新复制");
    ensure!(
        !expected_state.trim().is_empty(),
        "授权会话状态无效，请重新生成授权链接"
    );

    // Shape 2: full URL or query/fragment string with code=/error=/state=
    if s.contains("://")
        || s.starts_with('?')
        || s.starts_with('#')
        || s.contains("code=")
        || s.contains("error=")
        || s.contains("state=")
    {
        let (q, frag) = if s.contains("://") {
            let parsed = Url::parse(s).context("回调链接格式无效，请确认完整复制")?;
            ensure!(
                redirect_uri_origin_and_path_match(&parsed, expected_redirect_uri),
                "回调链接来源与本次 Claude 授权回调地址不匹配，请确认完整复制"
            );
            let q = parse_query_pairs(parsed.query().unwrap_or(""));
            let frag = parsed.fragment().unwrap_or("").trim().to_owned();
            (q, frag)
        } else {
            let (base, frag) = match s.split_once('#') {
                Some((left, right)) => (left, right.trim().to_owned()),
                None => (s, String::new()),
            };
            let base = base.strip_prefix('?').unwrap_or(base);
            let q = if base.is_empty() {
                HashMap::new()
            } else {
                parse_query_pairs(base)
            };
            (q, frag)
        };

        let mut frag_q: HashMap<String, Vec<String>> = HashMap::new();
        let mut bare_frag = String::new();
        if !frag.is_empty() {
            if frag.contains('=') || frag.contains('&') {
                frag_q = parse_query_pairs(frag.strip_prefix('?').unwrap_or(&frag));
            } else {
                bare_frag = frag;
            }
        }

        for src in [&q, &frag_q] {
            if let Some(errs) = src.get("error") {
                for raw_err in errs {
                    let trimmed = raw_err.trim();
                    if !trimmed.is_empty() {
                        bail!(
                            "Claude 授权未完成或已被拒绝（{}），请重新授权",
                            truncate_safe_err(trimmed)
                        );
                    }
                }
            }
        }

        let collect_unique = |name: &str| -> Result<String> {
            let mut val: Option<String> = None;
            for src in [&q, &frag_q] {
                if let Some(items) = src.get(name) {
                    for raw_v in items {
                        let v = raw_v.trim();
                        match &val {
                            None => val = Some(v.to_owned()),
                            Some(prev) if prev != v => {
                                bail!("回调链接中包含冲突的 {name} 参数，请重新复制");
                            }
                            _ => {}
                        }
                    }
                }
            }
            Ok(val.unwrap_or_default())
        };

        let mut got_state = collect_unique("state")?;
        if !bare_frag.is_empty() {
            if !got_state.is_empty() && !constant_time_eq(&got_state, &bare_frag) {
                bail!("回调链接中包含冲突的授权状态，请重新复制");
            }
            if got_state.is_empty() {
                got_state = bare_frag;
            }
        }
        ensure!(
            !got_state.is_empty(),
            "回调链接缺少授权状态，请粘贴完整的授权码或回调链接"
        );
        ensure!(
            constant_time_eq(&got_state, expected_state),
            "授权状态不匹配，请确认粘贴的是本次授权页返回的内容"
        );

        let code = collect_unique("code")?;
        ensure!(
            !code.is_empty(),
            "回调链接中未找到授权码，请确认完整复制"
        );
        ensure!(
            is_valid_claude_code_token(&code),
            "授权码格式无效，请重新复制"
        );
        return Ok(code);
    }

    // Shape 1: code#state
    if let Some((left, right)) = s.split_once('#') {
        let code = left.trim();
        let got_state = right.trim();
        ensure!(!code.is_empty(), "授权码为空，请重新复制");
        ensure!(
            !got_state.is_empty() && constant_time_eq(got_state, expected_state),
            "授权状态不匹配，请确认粘贴的是本次授权页返回的授权码"
        );
        ensure!(
            is_valid_claude_code_token(code),
            "授权码格式无效，请重新复制"
        );
        return Ok(code.to_owned());
    }

    // Bare code without #state is rejected (Anthropic's callback page always provides code#state).
    bail!("请粘贴完整的 code#state 授权码或回调链接")
}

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

fn is_claude_code_user_id(user_id: &str) -> bool {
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

/// Sanitize upstream Anthropic error responses without ever reflecting OAuth secrets or auth codes.
fn sanitize_upstream_message(body: &[u8], secrets_to_scrub: &[&str]) -> String {
    let parsed: Option<String> = serde_json::from_slice::<Value>(body).ok().and_then(|v| {
        v["error"]["message"]
            .as_str()
            .or_else(|| v["error_description"].as_str())
            .or_else(|| v["message"].as_str())
            .or_else(|| v["error"].as_str())
            .map(str::to_owned)
    });
    let mut msg = parsed.unwrap_or_default();
    for secret in secrets_to_scrub {
        if !secret.is_empty() && msg.contains(secret) {
            msg = msg.replace(secret, "[REDACTED]");
        }
    }
    msg.chars()
        .filter(|c| !c.is_control())
        .take(200)
        .collect::<String>()
        .trim()
        .to_owned()
}

pub(crate) fn is_auth_refresh_error(err: &anyhow::Error) -> bool {
    let msg = format!("{err:#}").to_ascii_lowercase();
    msg.contains("http 400")
        || msg.contains("http 401")
        || msg.contains("http 403")
        || msg.contains("invalid_grant")
        || msg.contains("refresh_token_reused")
        || msg.contains("invalid_token")
        || msg.contains("缺少刷新令牌")
        || msg.contains("重新授权")
}

async fn read_bounded_bytes(resp: reqwest::Response, max_bytes: usize) -> Result<Vec<u8>> {
    let mut stream = resp.bytes_stream();
    let mut data = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.context("读取 Anthropic 响应失败")?;
        ensure!(data.len() + chunk.len() <= max_bytes, "Anthropic 响应过大");
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}

fn parse_claude_utilization_percent(raw: &str) -> Option<f64> {
    let val = raw.trim().parse::<f64>().ok()?;
    if !val.is_finite() || val < 0.0 {
        return None;
    }
    Some((val.clamp(0.0, 1.0) * 100.0 * 100.0).round() / 100.0)
}

fn parse_claude_reset_ts(raw: &str) -> Option<i64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(ts) = trimmed.parse::<i64>() {
        return (ts > 0).then_some(ts);
    }
    if let Ok(ts) = trimmed.parse::<f64>() {
        if ts.is_finite() && ts > 0.0 {
            return Some(ts.round() as i64);
        }
    }
    asale_client_core::antigravity::parse_rfc3339_unix_secs(trimmed).filter(|&ts| ts > 0)
}

/// Passively parse Anthropic unified 5h/7d rate-limit response headers into the shared
/// rolling-window quota snapshot (zero extra HTTP requests).
pub(crate) fn parse_claude_quota_header_pairs<'a>(
    pairs: impl Iterator<Item = (&'a str, &'a str)>,
    now_ts: i64,
) -> Option<crate::connection_pool::CodexQuotaSnapshot> {
    let mut primary_used: Option<f64> = None;
    let mut primary_reset_at: Option<i64> = None;
    let mut secondary_used: Option<f64> = None;
    let mut secondary_reset_at: Option<i64> = None;

    for (raw_name, raw_val) in pairs {
        let name = raw_name.trim().to_ascii_lowercase();
        match name.as_str() {
            "anthropic-ratelimit-unified-5h-utilization" => {
                primary_used = parse_claude_utilization_percent(raw_val);
            }
            "anthropic-ratelimit-unified-5h-reset" => {
                primary_reset_at = parse_claude_reset_ts(raw_val);
            }
            "anthropic-ratelimit-unified-7d-utilization" => {
                secondary_used = parse_claude_utilization_percent(raw_val);
            }
            "anthropic-ratelimit-unified-7d-reset" => {
                secondary_reset_at = parse_claude_reset_ts(raw_val);
            }
            _ => {}
        }
    }

    if primary_used.is_none() && secondary_used.is_none() {
        return None;
    }

    Some(crate::connection_pool::CodexQuotaSnapshot {
        primary_used_percent: primary_used,
        primary_reset_at,
        secondary_used_percent: secondary_used,
        secondary_reset_at,
        observed_at: now_ts,
    })
}

pub(crate) fn parse_claude_quota_headers(
    headers: &reqwest::header::HeaderMap,
    now_ts: i64,
) -> Option<crate::connection_pool::CodexQuotaSnapshot> {
    parse_claude_quota_header_pairs(
        headers
            .iter()
            .filter_map(|(k, v)| v.to_str().ok().map(|s| (k.as_str(), s))),
        now_ts,
    )
}

pub(crate) fn parse_claude_quota_header_map(
    headers: &std::collections::BTreeMap<String, String>,
    now_ts: i64,
) -> Option<crate::connection_pool::CodexQuotaSnapshot> {
    parse_claude_quota_header_pairs(
        headers.iter().map(|(k, v)| (k.as_str(), v.as_str())),
        now_ts,
    )
}

pub(crate) fn observe_claude_quota_headers(
    pool: &crate::connection_pool::ConnectionPool,
    conn_id: &str,
    headers: &reqwest::header::HeaderMap,
    now_ts: i64,
) -> bool {
    if let Some(snap) = parse_claude_quota_headers(headers, now_ts) {
        pool.update_claude_quota(conn_id, snap);
        return true;
    }
    false
}

fn fallback_models() -> Vec<String> {
    FALLBACK_CLAUDE_MODELS.iter().map(|s| (*s).to_owned()).collect()
}

/// Discover available Claude models from `<api_base>/models?limit=100` using OAuth Bearer auth.
/// Falls back to curated `FALLBACK_CLAUDE_MODELS` ONLY if `/v1/models` returns empty or
/// HTTP 404/405/501 (unsupported). Auth errors (401/403) always fail loudly.
pub(crate) async fn discover_models_with_client(
    http: &reqwest::Client,
    api_base: &str,
    access_token: &str,
    session_id: &str,
) -> Result<Vec<String>> {
    let mut base = Url::parse(api_base.trim()).context("无效的 Anthropic API 地址")?;
    if !base.path().ends_with('/') {
        let next_path = format!("{}/", base.path());
        base.set_path(&next_path);
    }
    let models_base = base.join("models").context("无效的 Anthropic models 地址")?;

    let mut discovered: Vec<String> = Vec::new();
    let mut after_id: Option<String> = None;
    let mut seen_cursors: HashSet<String> = HashSet::new();

    for _ in 0..MAX_MODELS_PAGES {
        let mut endpoint = models_base.clone();
        {
            let mut pairs = endpoint.query_pairs_mut();
            pairs.append_pair("limit", "100");
            if let Some(cursor) = &after_id {
                pairs.append_pair("after_id", cursor);
            }
        }
        let req = apply_claude_oauth_headers(
            http.get(endpoint),
            access_token,
            session_id,
            None,
            false,
            false,
        )
        .timeout(Duration::from_secs(20));

        let resp = req
            .send()
            .await
            .context("无法连接 Anthropic 接口校验模型列表，请检查网络出口")?;
        let status = resp.status();
        if status.is_redirection() {
            bail!("Anthropic 模型接口返回异常重定向，已拒绝连接");
        }
        let body = read_bounded_bytes(resp, MAX_MODELS_BYTES).await?;
        if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
            let detail = sanitize_upstream_message(&body, &[access_token]);
            if detail.is_empty() {
                bail!(
                    "Anthropic 拒绝了 OAuth 访问令牌（HTTP {}），请重新授权",
                    status.as_u16()
                );
            }
            bail!(
                "Anthropic 拒绝了 OAuth 访问令牌（HTTP {}）：{detail}",
                status.as_u16()
            );
        }
        if matches!(
            status,
            StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED | StatusCode::NOT_IMPLEMENTED
        ) {
            return Ok(fallback_models());
        }
        ensure!(
            status.is_success(),
            "读取 Anthropic 模型列表失败（HTTP {}）",
            status.as_u16()
        );
        let page: Value = serde_json::from_slice(&body)
            .context("Anthropic 返回的模型列表格式无效")?;
        if let Some(rows) = page["data"].as_array() {
            for row in rows {
                if let Some(id) = row["id"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && s.len() <= 256)
                {
                    discovered.push(id.to_owned());
                }
            }
        }
        let has_more = page["has_more"].as_bool().unwrap_or(false);
        let next_cursor = page["last_id"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        if !has_more {
            break;
        }
        let Some(cursor) = next_cursor else {
            break;
        };
        if !seen_cursors.insert(cursor.clone()) {
            break;
        }
        after_id = Some(cursor);
    }

    discovered.sort_unstable();
    discovered.dedup();
    if discovered.is_empty() {
        return Ok(fallback_models());
    }
    Ok(discovered)
}

pub(crate) async fn discover_models(
    app: &App,
    conn: &Connection,
    cat_token: Option<&str>,
) -> Result<Vec<String>> {
    let endpoints = app.claude_oauth_endpoints().await;
    let fresh = if conn.claude_oauth.is_some() {
        ensure_fresh(app, &conn.id, None, &endpoints).await?
    } else {
        conn.clone()
    };
    let cfg = app.config.read().await.clone();
    let http = app
        .client_for_policy_with_token(&fresh.network_policy, &cfg, false, cat_token)
        .await
        .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
    let session_id = fresh
        .claude_oauth
        .as_ref()
        .map(Credential::effective_session_id)
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let api_base = if fresh.base.trim().is_empty() {
        endpoints.api_base.as_str()
    } else {
        fresh.base.as_str()
    };
    discover_models_with_client(&http, api_base, &fresh.key, &session_id).await
}

fn no_store_json(value: Value) -> Response {
    let mut resp = Json(value).into_response();
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

/// Start a Claude Subscription PKCE OAuth flow (`POST /api/connections/claude/oauth/start`).
/// Makes ZERO outbound HTTP requests.
pub(crate) async fn start(
    State(app): State<Arc<App>>,
    Json(input): Json<StartInput>,
) -> Response {
    let result: Result<Value> = async {
        let label = input.label.trim();
        ensure!(
            !label.is_empty() && label.chars().count() <= 64,
            "来源名称须为 1–64 个字符"
        );
        let connection_id = input
            .connection_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let existing = if let Some(ref id) = connection_id {
            let found = saved()?
                .into_iter()
                .find(|c| c.id == *id && c.is_claude_oauth())
                .context("Claude OAuth 账号已移除或类型不匹配")?;
            Some(found)
        } else {
            None
        };

        let network_policy = resolve_start_policy(&input, existing.as_ref());
        let cat_relay_key = super::validate_cat_relay_key_input(input.cat_relay_key.as_deref())?;
        let cfg = app.config.read().await.clone();
        // Fail fast on invalid proxy / missing CAT relay config before sending user to browser.
        app.resolve_effective_proxy_url_with_token(
            &network_policy,
            &cfg,
            cat_relay_key.as_deref(),
        )
        .await
        .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;

        let endpoints = app.claude_oauth_endpoints().await;
        let (code_verifier, code_challenge) = generate_pkce();
        let state = generate_state();
        let client_id = crate::oauth::claude_client_id();
        let authorize_url = build_authorize_url(&endpoints, &client_id, &code_challenge, &state)?;
        let session_id = Uuid::new_v4().to_string();

        let pending = PendingSession {
            session_id: session_id.clone(),
            label: label.to_owned(),
            connection_id,
            code_verifier,
            state,
            authorize_url: authorize_url.clone(),
            redirect_uri: endpoints.redirect_uri.clone(),
            network_policy,
            cat_relay_key,
            endpoints,
            created_at: Instant::now(),
            completing: false,
            code_redeemed: false,
        };
        app.claude_oauth_sessions.lock().await.insert(pending)?;

        Ok(json!({
            "session_id": session_id,
            "id": session_id,
            "authorize_url": authorize_url,
            "url": authorize_url,
            "expires_in_sec": SESSION_TTL.as_secs(),
        }))
    }
    .await;

    match result {
        Ok(v) => no_store_json(v),
        Err(e) => failure(StatusCode::BAD_REQUEST, format!("{e:#}")),
    }
}

/// Return authorize URL and resolved proxy metadata for opening in isolated Chrome
/// (`GET /api/connections/claude/oauth/:id/browser`).
pub(crate) async fn browser_launch(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
) -> Response {
    let Some(session) = app.claude_oauth_sessions.lock().await.get_active(&id) else {
        return failure(StatusCode::NOT_FOUND, "授权会话已结束或不存在，请重新发起 Claude 登录");
    };
    let cfg = app.config.read().await.clone();
    let resolved_proxy = match app
        .resolve_effective_proxy_url_with_token(
            &session.network_policy,
            &cfg,
            session.cat_relay_key.as_deref(),
        )
        .await
    {
        Ok(p) => p,
        Err(err) => return failure(StatusCode::BAD_REQUEST, format!("网络出口配置无效：{err}")),
    };
    let proxy_display: Option<String> = match &session.network_policy.mode {
        EgressMode::CatRelay {
            gateway_url,
            region,
            ..
        } => {
            let effective_gw = if !gateway_url.trim().is_empty() {
                gateway_url.clone()
            } else {
                app.resolve_global_cat_relay(&cfg).await.0
            };
            Some(match region.as_deref().filter(|s| !s.is_empty()) {
                Some(r) => format!(
                    "固定出口：{} ({effective_gw})",
                    crate::cat_relay::region_label(r)
                ),
                None => format!("固定出口：{effective_gw}"),
            })
        }
        EgressMode::Direct => None,
        _ => resolved_proxy.as_deref().map(super::redact_proxy_url),
    };
    let egress_mode = match &session.network_policy.mode {
        EgressMode::CatRelay { .. } => "cat_relay",
        EgressMode::DedicatedProxy { .. } => "dedicated_proxy",
        EgressMode::Direct => "direct",
        EgressMode::InheritWorkspace => "inherit_workspace",
    };
    no_store_json(json!({
        "url": session.authorize_url,
        "authorize_url": session.authorize_url,
        "redirect_uri": session.redirect_uri,
        "proxy": resolved_proxy,
        "proxy_display": proxy_display,
        "egress_mode": egress_mode,
    }))
}

/// Complete a Claude PKCE OAuth session (`POST /api/connections/claude/oauth/complete`).
/// Exchanges `code` at Anthropic's token endpoint strictly through the connection's
/// `AccountNetworkPolicy`, discovers models, persists encrypted credentials, and removes
/// the pending session.
pub(crate) async fn complete(
    State(app): State<Arc<App>>,
    Json(input): Json<CompleteInput>,
) -> Response {
    let session_id = input.session_id.trim().to_owned();
    if session_id.is_empty() {
        return failure(StatusCode::BAD_REQUEST, "缺少授权会话 ID");
    }

    let session = match app
        .claude_oauth_sessions
        .lock()
        .await
        .claim_complete(&session_id)
    {
        Ok(s) => s,
        Err((status, msg)) => return failure(status, msg),
    };

    // Step 1: Validate pasted code/URL and constant-time state match BEFORE touching upstream.
    // On format/state typo, release the claim so the user can correct and re-submit.
    let auth_code = match parse_claude_callback_input(
        &input.code,
        &session.state,
        &session.redirect_uri,
    ) {
        Ok(code) => code,
        Err(err) => {
            app.claude_oauth_sessions
                .lock()
                .await
                .release_complete(&session_id);
            return failure(StatusCode::BAD_REQUEST, format!("{err:#}"));
        }
    };

    let outcome = complete_exchange(&app, &session, &auth_code).await;
    match outcome {
        Ok((view, models)) => {
            no_store_json(json!({
                "ok": true,
                "connection": view,
                "models": models,
            }))
        }
        Err((status, message)) => {
            app.claude_oauth_sessions
                .lock()
                .await
                .release_complete(&session_id);
            failure(status, message)
        }
    }
}

async fn complete_exchange(
    app: &App,
    session: &PendingSession,
    auth_code: &str,
) -> std::result::Result<(Value, Vec<String>), (StatusCode, String)> {
    let cfg = app.config.read().await.clone();
    let http = app
        .client_for_policy_with_token(
            &session.network_policy,
            &cfg,
            false,
            session.cat_relay_key.as_deref(),
        )
        .await
        .map_err(|e| (StatusCode::BAD_REQUEST, format!("网络出口配置无效：{e}")))?;

    let token_payload = json!({
        "grant_type": "authorization_code",
        "code": auth_code,
        "state": session.state,
        "client_id": crate::oauth::claude_client_id(),
        "redirect_uri": session.redirect_uri,
        "code_verifier": session.code_verifier,
    });

    let token_resp = http
        .post(&session.endpoints.token_url)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json")
        .timeout(Duration::from_secs(30))
        .json(&token_payload)
        .send()
        .await
        .map_err(|_| {
            (
                StatusCode::BAD_GATEWAY,
                "连接 Anthropic 换取 OAuth 令牌失败，请检查该账号的网络出口后重试".to_owned(),
            )
        })?;

    let status = token_resp.status();
    if status.is_redirection() {
        return Err((
            StatusCode::BAD_GATEWAY,
            "Anthropic 授权服务返回异常重定向，已拒绝连接".to_owned(),
        ));
    }
    if status.is_success() {
        // Single-use authorization code has now been redeemed by Anthropic.
        app.claude_oauth_sessions
            .lock()
            .await
            .mark_code_redeemed(&session.session_id);
    }
    let raw_bytes = read_bounded_bytes(token_resp, MAX_TOKEN_RESPONSE_BYTES)
        .await
        .map_err(|_| {
            (
                StatusCode::BAD_GATEWAY,
                "读取 Anthropic OAuth 令牌响应失败".to_owned(),
            )
        })?;

    if !status.is_success() {
        if matches!(status, StatusCode::BAD_REQUEST | StatusCode::UNAUTHORIZED) {
            let detail = sanitize_upstream_message(&raw_bytes, &[auth_code]);
            let msg = if detail.is_empty() {
                "授权码无效或已过期，请确认完整复制或重新生成授权链接".to_owned()
            } else {
                format!("授权码校验失败：{detail}")
            };
            return Err((StatusCode::BAD_REQUEST, msg));
        }
        return Err((
            StatusCode::BAD_GATEWAY,
            format!("换取 Anthropic OAuth 令牌失败（HTTP {}）", status.as_u16()),
        ));
    }

    let tokens: Value = serde_json::from_slice(&raw_bytes).map_err(|_| {
        (
            StatusCode::BAD_GATEWAY,
            "Anthropic OAuth 令牌响应格式无效，请重新生成授权链接".to_owned(),
        )
    })?;

    let previous_cred = session.connection_id.as_deref().and_then(|cid| {
        saved()
            .ok()?
            .into_iter()
            .find(|c| c.id == cid)
            .and_then(|c| c.claude_oauth)
    });

    // Require a fresh refresh_token from Anthropic for authorization_code exchange;
    // NEVER inherit Account A's refresh_token / email / org_id / account_id onto Account B.
    let (access_token, mut cred) = Credential::from_tokens(&tokens, None)
        .map_err(|e| (StatusCode::BAD_GATEWAY, format!("{e:#}")))?;
    if let (Some(prev), Some(new_acct)) = (previous_cred.as_ref(), cred.account_id.as_deref()) {
        let prev_acct = prev
            .account_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let new_acct = new_acct.trim();
        let prev_sid = prev.session_id.trim();
        if !new_acct.is_empty() && prev_acct == Some(new_acct) && !prev_sid.is_empty() {
            cred.session_id = prev_sid.to_owned();
        }
    }

    let discovered = discover_models_with_client(
        &http,
        &session.endpoints.api_base,
        &access_token,
        &cred.effective_session_id(),
    )
    .await
    .map_err(|e| {
        (
            StatusCode::BAD_GATEWAY,
            format!("{e:#}（原授权码已使用，请重新生成授权链接）"),
        )
    })?;

    let conn_id = session
        .connection_id
        .clone()
        .unwrap_or_else(|| Uuid::new_v4().simple().to_string());

    // Serialize commit with per-connection refresh_lock + connection_setup so an in-flight
    // refresh cannot overwrite freshly re-authenticated credentials, and rollback cat_relay_key
    // cleanly if persist fails.
    let refresh_lock = app.refresh_lock(&conn_id);
    let _refresh_guard = refresh_lock.lock().await;
    let _setup_guard = app.connection_setup.lock().await;

    // Re-check session was not cancelled while exchange/discovery was in flight.
    if !app
        .claude_oauth_sessions
        .lock()
        .await
        .is_active(&session.session_id)
    {
        return Err((
            StatusCode::GONE,
            "授权会话已取消，未写入凭证".to_owned(),
        ));
    }

    let mut entries = saved().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?;

    let mut final_policy = session.network_policy.clone();
    let mut staged_secret: Option<(String, String)> = None;
    let mut cleanup_key: Option<String> = None;
    if let EgressMode::CatRelay {
        ref mut auth_key_ref,
        ..
    } = final_policy.mode
    {
        if let Some(secret) = session.cat_relay_key.as_deref() {
            let key_ref = crate::cat_relay::cat_relay_key_ref(&conn_id);
            *auth_key_ref = Some(key_ref.clone());
            staged_secret = Some((key_ref, secret.to_owned()));
        }
    } else {
        cleanup_key = Some(crate::cat_relay::cat_relay_key_ref(&conn_id));
    }

    let mut connection = Connection {
        id: conn_id.clone(),
        label: session.label.clone(),
        base: session.endpoints.api_base.clone(),
        protocol: Protocol::Messages,
        models: discovered.clone(),
        key: access_token,
        oauth: None,
        antigravity: None,
        claude_oauth: Some(cred),
        network_policy: final_policy,
        enabled: true,
        private_bridge_enabled: false,
        cat_models: vec![],
        cat_key_mode: super::CatKeyMode::Global,
    };

    if let Some(target_id) = &session.connection_id {
        let prev = entries
            .iter_mut()
            .find(|c| c.id == *target_id && c.is_claude_oauth())
            .ok_or_else(|| (StatusCode::NOT_FOUND, "原 Claude OAuth 账号已移除".to_owned()))?;
        connection.enabled = prev.enabled;
        connection.private_bridge_enabled = prev.private_bridge_enabled;
        *prev = connection.clone();
    } else {
        if entries.len() >= 128 {
            return Err((StatusCode::BAD_REQUEST, "最多保存 128 个模型来源".to_owned()));
        }
        entries.push(connection.clone());
    }

    let prior_secret = if let Some((ref key_ref, ref secret)) = staged_secret {
        let prev = crate::keychain::get(key_ref).ok().flatten();
        crate::keychain::set(key_ref, secret)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?;
        Some((key_ref.clone(), prev))
    } else {
        None
    };

    if let Err(err) = persist(&entries) {
        if let Some((key_ref, prev)) = prior_secret {
            match prev {
                Some(old) => {
                    let _ = crate::keychain::set(&key_ref, &old);
                }
                None => {
                    let _ = crate::keychain::delete(&key_ref);
                }
            }
        }
        return Err((StatusCode::INTERNAL_SERVER_ERROR, format!("{err:#}")));
    }

    if let Some(key_ref) = cleanup_key {
        let _ = crate::keychain::delete(&key_ref);
    }
    app.claude_oauth_sessions
        .lock()
        .await
        .consume(&session.session_id);
    drop(_setup_guard);
    drop(_refresh_guard);

    app.connection_pool.clear_auth_failure(&conn_id);
    let _ = app.connection_pool.persist_state(&app.store).await;
    app.rebuild().await;
    if connection.private_bridge_enabled {
        app.private_offers_changed.notify_one();
    }

    let view = connection.view_with_pool(Some(&app.connection_pool), now());
    Ok((view, discovered))
}

/// Cancel a pending Claude OAuth session (`POST /api/connections/claude/oauth/cancel`).
pub(crate) async fn cancel(
    State(app): State<Arc<App>>,
    Json(input): Json<CancelInput>,
) -> Response {
    let session_id = input.session_id.trim();
    if !session_id.is_empty() {
        app.claude_oauth_sessions.lock().await.consume(session_id);
    }
    no_store_json(json!({"ok": true}))
}

/// Cancel a pending Claude OAuth session by path (`POST /api/connections/claude/oauth/:id/cancel`).
pub(crate) async fn cancel_by_path(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
) -> Response {
    app.claude_oauth_sessions.lock().await.consume(id.trim());
    no_store_json(json!({"ok": true}))
}

/// Lazily refresh a Claude Subscription OAuth access token ONLY when:
/// - `force_rejected_access_token` is `None` AND `expires_at <= now + REFRESH_MARGIN_SECS` (5 min); OR
/// - `force_rejected_access_token` is `Some(rejected)` AND the currently stored access token still
///   equals `rejected` (deduplicating concurrent 401 forced refreshes so N waiters trigger ONLY 1
///   upstream refresh!).
///
/// Serialized by per-connection `App::refresh_lock` with double-checked keychain re-read and
/// compare-and-swap protection against concurrent re-auth, ALWAYS routed through
/// `app.client_for_policy` (fail-closed, never leaking direct IP).
pub(crate) async fn ensure_fresh(
    app: &App,
    conn_id: &str,
    force_rejected_access_token: Option<&str>,
    endpoints: &ClaudeOAuthEndpoints,
) -> Result<Connection> {
    if force_rejected_access_token.is_none() {
        let current = super::find_by_id(conn_id)?;
        if let Some(cred) = &current.claude_oauth {
            if cred.expires_at > now().saturating_add(REFRESH_MARGIN_SECS)
                && !current.key.is_empty()
            {
                return Ok(current);
            }
        }
    }

    let lock = app.refresh_lock(conn_id);
    let _refresh_guard = lock.lock().await;

    // Double-checked re-read from encrypted keychain under per-connection single-flight lock.
    let current = super::find_by_id(conn_id)?;
    let cred = current
        .claude_oauth
        .as_ref()
        .context("不是有效的 Claude OAuth 账号")?;
    if let Some(rejected) = force_rejected_access_token {
        if !current.key.is_empty() && current.key != rejected {
            return Ok(current);
        }
    } else if cred.expires_at > now().saturating_add(REFRESH_MARGIN_SECS)
        && !current.key.is_empty()
    {
        return Ok(current);
    }
    ensure!(
        !cred.refresh_token.trim().is_empty(),
        "缺少刷新令牌，请重新授权 Claude 账号"
    );

    let expected_access_token = current.key.clone();
    let expected_refresh_token = cred.refresh_token.clone();

    let cfg = app.config.read().await.clone();
    let http = app
        .client_for_policy(&current.network_policy, &cfg, false)
        .await
        .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;

    let refresh_payload = json!({
        "grant_type": "refresh_token",
        "refresh_token": cred.refresh_token,
        "client_id": crate::oauth::claude_client_id(),
    });

    let resp = http
        .post(&endpoints.token_url)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json")
        .timeout(Duration::from_secs(30))
        .json(&refresh_payload)
        .send()
        .await
        .context("刷新 Claude OAuth 令牌失败，请检查该账号的网络出口")?;
    let status = resp.status();
    if status.is_redirection() {
        bail!("Anthropic 令牌刷新返回异常重定向，已拒绝连接");
    }
    let body_bytes = read_bounded_bytes(resp, MAX_TOKEN_RESPONSE_BYTES)
        .await
        .context("无法读取 Claude OAuth 令牌刷新响应")?;

    if !status.is_success() {
        let lower = String::from_utf8_lossy(&body_bytes).to_ascii_lowercase();
        if matches!(
            status,
            StatusCode::BAD_REQUEST | StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
        ) && (status == StatusCode::UNAUTHORIZED
            || lower.contains("invalid_grant")
            || lower.contains("refresh_token_reused")
            || lower.contains("invalid_token"))
        {
            bail!(
                "Claude OAuth 授权已失效（HTTP {}），请重新授权",
                status.as_u16()
            );
        }
        let detail = sanitize_upstream_message(&body_bytes, &[&cred.refresh_token, &current.key]);
        if detail.is_empty() {
            bail!("刷新 Claude OAuth 令牌失败（HTTP {}）", status.as_u16());
        }
        bail!(
            "刷新 Claude OAuth 令牌失败（HTTP {}）：{detail}",
            status.as_u16()
        );
    }

    let tokens: Value = serde_json::from_slice(&body_bytes)
        .context("Anthropic OAuth 刷新返回非 JSON 响应")?;
    let (new_access, new_cred) = Credential::from_tokens(&tokens, Some(cred))?;

    let _setup_guard = app.connection_setup.lock().await;
    let mut entries = saved()?;
    let entry = entries
        .iter_mut()
        .find(|c| c.id == conn_id)
        .context("来源已移除")?;
    let stored_matches = entry.key == expected_access_token
        && entry
            .claude_oauth
            .as_ref()
            .is_some_and(|stored| stored.refresh_token == expected_refresh_token);
    if !stored_matches {
        // Re-auth replaced the stored credential mid-flight: discard stale refresh result
        // and return the newly stored credential cleanly.
        let latest = entry.clone();
        drop(_setup_guard);
        return Ok(latest);
    }
    entry.key = new_access;
    entry.claude_oauth = Some(new_cred);
    let updated = entry.clone();
    persist(&entries)?;
    drop(_setup_guard);

    app.connection_pool.clear_auth_failure(conn_id);
    Ok(updated)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        routing::{get, post},
        Router,
    };
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Mutex as StdMutex,
    };

    #[test]
    fn pkce_generation_and_code_state_parsing_enforce_csrf_protection() {
        let (verifier, challenge) = generate_pkce();
        assert_eq!(verifier.len(), 43);
        let expected_challenge = B64URL.encode(Sha256::digest(verifier.as_bytes()));
        assert_eq!(challenge, expected_challenge);

        let state = generate_state();
        assert_eq!(state.len(), 32);
        assert!(constant_time_eq(&state, &state));
        assert!(!constant_time_eq(&state, "wrong-state"));

        // 1. code#state exact match passes; mismatch or empty state rejected.
        assert_eq!(
            parse_claude_callback_input(
                &format!("auth_code_123#{state}"),
                &state,
                CLAUDE_OAUTH_REDIRECT_URI,
            )
            .unwrap(),
            "auth_code_123"
        );
        assert!(parse_claude_callback_input(
            "auth_code_123#wrong_state",
            &state,
            CLAUDE_OAUTH_REDIRECT_URI,
        )
        .is_err());
        assert!(parse_claude_callback_input(
            "auth_code_123#",
            &state,
            CLAUDE_OAUTH_REDIRECT_URI,
        )
        .is_err());

        // 2. Full callback URL match passes; missing state, wrong origin, wrong path, or error rejected.
        assert_eq!(
            parse_claude_callback_input(
                &format!(
                    "https://console.anthropic.com/oauth/code/callback?code=url_code_9&state={state}"
                ),
                &state,
                CLAUDE_OAUTH_REDIRECT_URI,
            )
            .unwrap(),
            "url_code_9"
        );
        // Missing state in callback URL MUST be rejected!
        assert!(parse_claude_callback_input(
            "https://console.anthropic.com/oauth/code/callback?code=url_code_9",
            &state,
            CLAUDE_OAUTH_REDIRECT_URI,
        )
        .is_err());
        // Wrong origin MUST be rejected!
        assert!(parse_claude_callback_input(
            &format!("https://evil.example/oauth/code/callback?code=url_code_9&state={state}"),
            &state,
            CLAUDE_OAUTH_REDIRECT_URI,
        )
        .is_err());
        // Wrong path MUST be rejected!
        assert!(parse_claude_callback_input(
            &format!("https://console.anthropic.com/other/path?code=url_code_9&state={state}"),
            &state,
            CLAUDE_OAUTH_REDIRECT_URI,
        )
        .is_err());
        assert!(parse_claude_callback_input(
            "https://console.anthropic.com/oauth/code/callback?code=url_code_9&state=evil",
            &state,
            CLAUDE_OAUTH_REDIRECT_URI,
        )
        .is_err());
        assert!(parse_claude_callback_input(
            &format!(
                "https://console.anthropic.com/oauth/code/callback?error=access_denied&state={state}"
            ),
            &state,
            CLAUDE_OAUTH_REDIRECT_URI,
        )
        .is_err());
        // Conflicting duplicate state/code parameters rejected.
        assert!(parse_claude_callback_input(
            &format!(
                "https://console.anthropic.com/oauth/code/callback?code=a&code=b&state={state}"
            ),
            &state,
            CLAUDE_OAUTH_REDIRECT_URI,
        )
        .is_err());

        // 3. Bare code without #state MUST be rejected with clear Chinese hint!
        let bare_err = parse_claude_callback_input(
            "bare_code_token_42",
            &state,
            CLAUDE_OAUTH_REDIRECT_URI,
        )
        .unwrap_err();
        assert!(
            bare_err.to_string().contains("code#state"),
            "bare code error should hint code#state, got: {bare_err}"
        );
        assert!(parse_claude_callback_input(
            "bad code with space",
            &state,
            CLAUDE_OAUTH_REDIRECT_URI,
        )
        .is_err());
        assert!(parse_claude_callback_input("   ", &state, CLAUDE_OAUTH_REDIRECT_URI).is_err());
    }

    #[test]
    fn beta_headers_stainless_identity_count_tokens_and_redaction() {
        let mut incoming = HeaderMap::new();
        incoming.insert(
            "anthropic-beta",
            HeaderValue::from_static(
                "oauth-2025-04-20, prompt-caching-2024-07-31, bad flag!, custom-beta-1",
            ),
        );
        let merged = merge_claude_oauth_betas(Some(&incoming), false);
        let parts: Vec<&str> = merged.split(',').collect();
        assert!(parts.contains(&"oauth-2025-04-20"));
        assert!(parts.contains(&"claude-code-20250219"));
        assert!(parts.contains(&"prompt-caching-2024-07-31"));
        assert!(parts.contains(&"custom-beta-1"));
        assert!(!parts.iter().any(|p| p.contains("bad")));
        assert_eq!(
            parts.iter().filter(|&&p| p == "oauth-2025-04-20").count(),
            1
        );

        // count_tokens beta profile includes token-counting-2024-11-01 and omits effort/scope flags.
        let ct_betas = merge_claude_oauth_betas(None, true);
        let ct_parts: Vec<&str> = ct_betas.split(',').collect();
        assert!(ct_parts.contains(&"claude-code-20250219"));
        assert!(ct_parts.contains(&"oauth-2025-04-20"));
        assert!(ct_parts.contains(&"token-counting-2024-11-01"));
        assert!(!ct_parts.contains(&"effort-2025-11-24"));

        // Verify all x-stainless-* and Claude Code CLI identity headers are attached.
        let client = reqwest::Client::new();
        let built = apply_claude_oauth_headers(
            client.post("https://api.anthropic.com/v1/messages"),
            "tok-secret-1",
            "sess-1",
            Some(&incoming),
            false,
            false,
        )
        .build()
        .unwrap();
        let h = built.headers();
        assert_eq!(h.get("x-api-key"), None);
        assert_eq!(h.get(header::USER_AGENT).unwrap(), CLAUDE_CLI_USER_AGENT);
        assert_eq!(h.get("x-app").unwrap(), "cli");
        assert_eq!(h.get("x-stainless-retry-count").unwrap(), "0");
        assert_eq!(h.get("x-stainless-runtime").unwrap(), "node");
        assert_eq!(h.get("x-stainless-lang").unwrap(), "js");
        assert_eq!(h.get("x-stainless-timeout").unwrap(), "600");
        assert_eq!(h.get("x-stainless-package-version").unwrap(), CLAUDE_SDK_VERSION);
        assert_eq!(h.get("x-stainless-runtime-version").unwrap(), CLAUDE_NODE_VERSION);
        assert_eq!(h.get("x-stainless-os").unwrap(), "MacOS");
        assert_eq!(h.get("x-stainless-arch").unwrap(), "arm64");
        assert!(Uuid::parse_str(h.get("x-claude-code-session-id").unwrap().to_str().unwrap()).is_ok());

        // Verify system + metadata shaping on messages vs count_tokens.
        let mut msg_body = json!({
            "model": "claude-sonnet-4-6",
            "system": "Be concise.",
            "messages": [{"role": "user", "content": "Hello from ModelCat test!"}]
        });
        ensure_claude_code_system(&mut msg_body, "sess-1", false);
        let sys = msg_body["system"].as_array().unwrap();
        assert!(sys[0]["text"].as_str().unwrap().starts_with(CLAUDE_BILLING_PREFIX));
        assert_eq!(sys[1]["text"].as_str().unwrap(), CLAUDE_CODE_SYSTEM_PREFIX);
        assert_eq!(sys[2]["text"].as_str().unwrap(), "Be concise.");
        let uid = msg_body["metadata"]["user_id"].as_str().unwrap();
        assert!(is_claude_code_user_id(uid));

        let mut ct_body = json!({
            "model": "claude-sonnet-4-6",
            "messages": [{"role": "user", "content": "Count me"}]
        });
        ensure_claude_code_system(&mut ct_body, "sess-1", true);
        let ct_sys = ct_body["system"].as_array().unwrap();
        assert!(ct_sys[0]["text"].as_str().unwrap().starts_with(CLAUDE_BILLING_PREFIX));
        assert_eq!(ct_sys[1]["text"].as_str().unwrap(), CLAUDE_CODE_SYSTEM_PREFIX);
        assert!(ct_body.get("metadata").is_none(), "count_tokens must NOT inject metadata");

        let cred = Credential {
            refresh_token: "super-secret-refresh-token-xyz".into(),
            expires_at: 9_999_999,
            account_id: Some("acct-1".into()),
            email: Some("dev@example.com".into()),
            org_id: Some("org-1".into()),
            session_id: "sess-1".into(),
        };
        let dbg = format!("{cred:?}");
        assert!(!dbg.contains("super-secret-refresh-token-xyz"));
        assert!(dbg.contains("[REDACTED]"));
    }

    #[test]
    fn claim_complete_while_in_flight_returns_conflict_without_removing_session() {
        let mut store = PendingStore::default();
        store
            .insert(PendingSession {
                session_id: "sess-dup".into(),
                label: "Claude".into(),
                connection_id: None,
                code_verifier: "v".repeat(43),
                state: "s".repeat(32),
                authorize_url: "https://claude.ai/oauth/authorize".into(),
                redirect_uri: CLAUDE_OAUTH_REDIRECT_URI.into(),
                network_policy: AccountNetworkPolicy::default(),
                cat_relay_key: None,
                endpoints: ClaudeOAuthEndpoints::default(),
                created_at: Instant::now(),
                completing: false,
                code_redeemed: false,
            })
            .unwrap();

        let _claimed = store.claim_complete("sess-dup").unwrap();
        // Simulate token exchange succeeded and marked code_redeemed while discovery is still in flight.
        store.mark_code_redeemed("sess-dup");

        // Second concurrent submit MUST get 409 Conflict and MUST NOT delete the active session!
        let err = store.claim_complete("sess-dup").err().unwrap();
        assert_eq!(err.0, StatusCode::CONFLICT);
        assert!(store.is_active("sess-dup"), "active in-flight session must survive duplicate submit");
        assert_eq!(store.len(), 1);
    }

    #[test]
    fn end_to_end_oauth_start_complete_storage_check_forward_and_reauth() {
        crate::testenv::with_temp_data_dir("claude-oauth-e2e", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let seen_msg_headers: Arc<
                    StdMutex<Vec<(Option<String>, Option<String>, Option<String>, Option<String>, Option<String>)>>,
                > = Arc::new(StdMutex::new(Vec::new()));
                let seen_ct_betas: Arc<StdMutex<Vec<Option<String>>>> =
                    Arc::new(StdMutex::new(Vec::new()));
                let token_calls = Arc::new(AtomicUsize::new(0));
                let seen_msg_srv = Arc::clone(&seen_msg_headers);
                let seen_ct_srv = Arc::clone(&seen_ct_betas);
                let token_calls_srv = Arc::clone(&token_calls);

                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let addr = listener.local_addr().unwrap();
                let router = Router::new()
                    .route(
                        "/v1/oauth/token",
                        post(move |Json(body): Json<Value>| {
                            let calls = Arc::clone(&token_calls_srv);
                            async move {
                                let n = calls.fetch_add(1, Ordering::SeqCst) + 1;
                                assert_eq!(body["grant_type"], "authorization_code");
                                assert!(body["code_verifier"].as_str().unwrap().len() >= 43);
                                if n == 2 {
                                    // Re-auth returning NO refresh_token MUST fail rather than inheriting Account A's refresh_token!
                                    return Json(json!({
                                        "access_token": "claude-access-no-refresh",
                                        "expires_in": 3600,
                                        "account": {
                                            "uuid": "acct-uuid-2",
                                            "email_address": "bob@example.com"
                                        }
                                    }));
                                }
                                if n == 3 {
                                    // Re-auth as a DIFFERENT account (bob) must NOT inherit alice's org_id or session_id!
                                    return Json(json!({
                                        "access_token": "claude-access-v3",
                                        "refresh_token": "claude-refresh-v3",
                                        "expires_in": 3600,
                                        "account": {
                                            "uuid": "acct-uuid-2",
                                            "email_address": "bob@example.com"
                                        }
                                    }));
                                }
                                Json(json!({
                                    "access_token": format!("claude-access-v{n}"),
                                    "refresh_token": format!("claude-refresh-v{n}"),
                                    "expires_in": 3600,
                                    "account": {
                                        "uuid": "acct-uuid-1",
                                        "email_address": "alice@example.com"
                                    },
                                    "organization": {
                                        "uuid": "org-uuid-1"
                                    }
                                }))
                            }
                        }),
                    )
                    .route(
                        "/v1/models",
                        get(|headers: HeaderMap| async move {
                            assert!(
                                headers.get("x-api-key").is_none(),
                                "x-api-key must NEVER be sent for Claude OAuth"
                            );
                            let auth = headers.get(header::AUTHORIZATION).unwrap().to_str().unwrap();
                            assert!(auth.starts_with("Bearer claude-access-v"));
                            let beta = headers.get("anthropic-beta").unwrap().to_str().unwrap();
                            assert!(beta.contains("oauth-2025-04-20"));
                            Json(json!({
                                "data": [
                                    {"id": "claude-sonnet-4-6"},
                                    {"id": "claude-opus-4-6"}
                                ],
                                "has_more": false
                            }))
                        }),
                    )
                    .route(
                        "/v1/messages",
                        post(move |headers: HeaderMap, Json(body): Json<Value>| {
                            let seen = Arc::clone(&seen_msg_srv);
                            async move {
                                seen.lock().unwrap().push((
                                    headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).map(str::to_owned),
                                    headers.get("x-api-key").and_then(|v| v.to_str().ok()).map(str::to_owned),
                                    headers.get("anthropic-beta").and_then(|v| v.to_str().ok()).map(str::to_owned),
                                    headers.get("anthropic-version").and_then(|v| v.to_str().ok()).map(str::to_owned),
                                    headers.get("x-stainless-package-version").and_then(|v| v.to_str().ok()).map(str::to_owned),
                                ));
                                let sys = body["system"].as_array().unwrap();
                                assert!(sys[0]["text"].as_str().unwrap().starts_with(CLAUDE_BILLING_PREFIX));
                                assert_eq!(sys[1]["text"].as_str().unwrap(), CLAUDE_CODE_SYSTEM_PREFIX);
                                assert!(is_claude_code_user_id(
                                    body["metadata"]["user_id"].as_str().unwrap()
                                ));
                                Json(json!({
                                    "id": "msg_test_1",
                                    "type": "message",
                                    "role": "assistant",
                                    "content": [{"type": "text", "text": "hello from claude oauth"}],
                                    "usage": {"input_tokens": 11, "output_tokens": 5}
                                }))
                            }
                        }),
                    )
                    .route(
                        "/v1/messages/count_tokens",
                        post(move |headers: HeaderMap, Json(body): Json<Value>| {
                            let seen = Arc::clone(&seen_ct_srv);
                            async move {
                                seen.lock().unwrap().push(
                                    headers
                                        .get("anthropic-beta")
                                        .and_then(|v| v.to_str().ok())
                                        .map(str::to_owned),
                                );
                                let sys = body["system"].as_array().unwrap();
                                assert!(sys[0]["text"].as_str().unwrap().starts_with(CLAUDE_BILLING_PREFIX));
                                assert_eq!(sys[1]["text"].as_str().unwrap(), CLAUDE_CODE_SYSTEM_PREFIX);
                                assert!(body.get("metadata").is_none());
                                Json(json!({"input_tokens": 42}))
                            }
                        }),
                    );
                let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

                let app = App::open_for_mode(false).await.unwrap();
                app.set_claude_oauth_endpoints(Some(ClaudeOAuthEndpoints {
                    authorize_url: "https://claude.ai/oauth/authorize".into(),
                    redirect_uri: CLAUDE_OAUTH_REDIRECT_URI.into(),
                    token_url: format!("http://{addr}/v1/oauth/token"),
                    api_base: format!("http://{addr}/v1/"),
                }))
                .await;

                // 1. Start OAuth session
                let start_resp = start(
                    State(Arc::clone(&app)),
                    Json(StartInput {
                        label: "我的 Claude Pro".into(),
                        connection_id: None,
                        network_policy: Some(AccountNetworkPolicy {
                            mode: EgressMode::Direct,
                            strict_egress_lock: false,
                            ip_probe_url: None,
                        }),
                        cat_relay_key: None,
                        proxy_url: None,
                        strict_egress_lock: None,
                    }),
                )
                .await;
                assert_eq!(start_resp.status(), StatusCode::OK);
                let start_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(start_resp.into_body(), 8192).await.unwrap(),
                )
                .unwrap();
                let session_id = start_json["session_id"].as_str().unwrap().to_owned();
                let auth_url = Url::parse(start_json["authorize_url"].as_str().unwrap()).unwrap();
                assert_eq!(auth_url.host_str(), Some("claude.ai"));
                let state = auth_url
                    .query_pairs()
                    .find(|(k, _)| k == "state")
                    .unwrap()
                    .1
                    .into_owned();
                assert_eq!(
                    auth_url
                        .query_pairs()
                        .find(|(k, _)| k == "code_challenge_method")
                        .unwrap()
                        .1,
                    "S256"
                );

                // Wrong state is rejected cleanly without consuming the session.
                let bad_resp = complete(
                    State(Arc::clone(&app)),
                    Json(CompleteInput {
                        session_id: session_id.clone(),
                        code: "good_code#wrong_state".into(),
                    }),
                )
                .await;
                assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
                assert_eq!(app.claude_oauth_sessions.lock().await.len(), 1);

                // 2. Complete OAuth with valid code#state
                let done_resp = complete(
                    State(Arc::clone(&app)),
                    Json(CompleteInput {
                        session_id: session_id.clone(),
                        code: format!("real_auth_code_1#{state}"),
                    }),
                )
                .await;
                assert_eq!(done_resp.status(), StatusCode::OK);
                let done_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(done_resp.into_body(), 16384).await.unwrap(),
                )
                .unwrap();
                assert_eq!(done_json["ok"], true);
                let conn_id = done_json["connection"]["id"].as_str().unwrap().to_owned();
                assert_eq!(done_json["connection"]["source_kind"], "oauth_claude");
                assert_eq!(done_json["connection"]["oauth"], true);
                assert_eq!(done_json["connection"]["claude_meta"]["email"], "alice@example.com");
                let view_str = done_json.to_string();
                assert!(!view_str.contains("claude-access-v1"));
                assert!(!view_str.contains("claude-refresh-v1"));
                assert_eq!(app.claude_oauth_sessions.lock().await.len(), 0);

                // 3. Verify encrypted storage & check_saved
                let conns = saved().unwrap();
                assert_eq!(conns.len(), 1);
                let alice_session_id = conns[0].claude_oauth.as_ref().unwrap().session_id.clone();
                assert!(conns[0].is_claude_oauth());
                assert_eq!(
                    conns[0].market_source_kind(),
                    crate::connections::MarketSourceKind::OauthClaude
                );
                let recheck_resp =
                    super::super::recheck(State(Arc::clone(&app)), Path(conn_id.clone())).await;
                assert_eq!(recheck_resp.status(), StatusCode::OK);

                // 4. Forward /v1/messages & /v1/messages/count_tokens
                let model_id = conns[0].model_id(0);
                let mut client_headers = HeaderMap::new();
                client_headers.insert(
                    "anthropic-beta",
                    HeaderValue::from_static("prompt-caching-2024-07-31"),
                );
                let proxy_resp = super::super::proxy(
                    Arc::clone(&app),
                    &model_id,
                    "/v1/messages",
                    Some(&client_headers),
                    json!({
                        "model": model_id,
                        "max_tokens": 64,
                        "messages": [{"role": "user", "content": "hi"}]
                    }),
                )
                .await;
                assert_eq!(proxy_resp.status(), StatusCode::OK);
                let recorded = seen_msg_headers.lock().unwrap().clone();
                assert_eq!(recorded.len(), 1);
                assert_eq!(recorded[0].0.as_deref(), Some("Bearer claude-access-v1"));
                assert_eq!(recorded[0].1, None, "x-api-key must NEVER be sent");
                let sent_beta = recorded[0].2.as_deref().unwrap();
                assert!(sent_beta.contains("oauth-2025-04-20"));
                assert!(sent_beta.contains("prompt-caching-2024-07-31"));
                assert_eq!(recorded[0].3.as_deref(), Some("2023-06-01"));
                assert_eq!(recorded[0].4.as_deref(), Some(CLAUDE_SDK_VERSION));

                let ct_resp = super::super::proxy(
                    Arc::clone(&app),
                    &model_id,
                    "/v1/messages/count_tokens",
                    None,
                    json!({
                        "model": model_id,
                        "messages": [{"role": "user", "content": "count tokens"}]
                    }),
                )
                .await;
                assert_eq!(ct_resp.status(), StatusCode::OK);
                let ct_beta = seen_ct_betas.lock().unwrap()[0].clone().unwrap();
                assert!(ct_beta.contains("token-counting-2024-11-01"));
                assert!(ct_beta.contains("oauth-2025-04-20"));

                // 5a. Re-auth where Anthropic omits refresh_token MUST fail (never inherit Account A's refresh_token!)
                let reauth_start_fail = start(
                    State(Arc::clone(&app)),
                    Json(StartInput {
                        label: "Should Fail".into(),
                        connection_id: Some(conn_id.clone()),
                        network_policy: None,
                        cat_relay_key: None,
                        proxy_url: None,
                        strict_egress_lock: None,
                    }),
                )
                .await;
                let rsf_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(reauth_start_fail.into_body(), 8192)
                        .await
                        .unwrap(),
                )
                .unwrap();
                let rsf_id = rsf_json["session_id"].as_str().unwrap().to_owned();
                let rsf_state = Url::parse(rsf_json["authorize_url"].as_str().unwrap())
                    .unwrap()
                    .query_pairs()
                    .find(|(k, _)| k == "state")
                    .unwrap()
                    .1
                    .into_owned();
                let reauth_fail_resp = complete(
                    State(Arc::clone(&app)),
                    Json(CompleteInput {
                        session_id: rsf_id,
                        code: format!("reauth_code_no_refresh#{rsf_state}"),
                    }),
                )
                .await;
                assert_eq!(reauth_fail_resp.status(), StatusCode::BAD_GATEWAY);
                assert_eq!(saved().unwrap()[0].key, "claude-access-v1");

                // 5b. Re-auth as a different account (bob) replaces credentials cleanly without inheriting alice's org_id or session_id!
                let reauth_start = start(
                    State(Arc::clone(&app)),
                    Json(StartInput {
                        label: "我的 Claude Max".into(),
                        connection_id: Some(conn_id.clone()),
                        network_policy: None,
                        cat_relay_key: None,
                        proxy_url: None,
                        strict_egress_lock: None,
                    }),
                )
                .await;
                assert_eq!(reauth_start.status(), StatusCode::OK);
                let rs_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(reauth_start.into_body(), 8192).await.unwrap(),
                )
                .unwrap();
                let rs_id = rs_json["session_id"].as_str().unwrap().to_owned();
                let rs_state = Url::parse(rs_json["authorize_url"].as_str().unwrap())
                    .unwrap()
                    .query_pairs()
                    .find(|(k, _)| k == "state")
                    .unwrap()
                    .1
                    .into_owned();
                let reauth_done = complete(
                    State(Arc::clone(&app)),
                    Json(CompleteInput {
                        session_id: rs_id,
                        code: format!("reauth_code_3#{rs_state}"),
                    }),
                )
                .await;
                assert_eq!(reauth_done.status(), StatusCode::OK);
                let after = saved().unwrap();
                assert_eq!(after.len(), 1, "re-auth must update in place, not duplicate");
                assert_eq!(after[0].id, conn_id);
                assert_eq!(after[0].label, "我的 Claude Max");
                assert_eq!(after[0].key, "claude-access-v3");
                let after_cred = after[0].claude_oauth.as_ref().unwrap();
                assert_eq!(after_cred.refresh_token, "claude-refresh-v3");
                assert_eq!(after_cred.email.as_deref(), Some("bob@example.com"));
                assert_eq!(after_cred.org_id, None, "must NOT inherit previous account's org_id");
                assert_ne!(
                    after_cred.session_id, alice_session_id,
                    "different account_id must get a fresh session_id"
                );

                // 6. test_connection with skip_inference: true does NOT falsely claim proxy_ok: true when no IP probe ran
                let test_resp = super::super::test_connection(
                    State(Arc::clone(&app)),
                    Path(conn_id.clone()),
                    axum::body::Bytes::from_static(br#"{"skip_inference":true,"check_ip":false}"#),
                )
                .await;
                assert_eq!(test_resp.status(), StatusCode::OK);
                let test_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(test_resp.into_body(), 8192).await.unwrap(),
                )
                .unwrap();
                assert_eq!(test_json["ok"], true);
                assert_eq!(test_json["proxy_ok"], Value::Null);

                server.abort();
            });
        });
    }

    #[test]
    fn single_flight_refresh_dedups_proactive_and_concurrent_401_forced_rotations() {
        crate::testenv::with_temp_data_dir("claude-oauth-single-flight", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let refresh_hits = Arc::new(AtomicUsize::new(0));
                let refresh_hits_srv = Arc::clone(&refresh_hits);

                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let addr = listener.local_addr().unwrap();
                let router = Router::new().route(
                    "/v1/oauth/token",
                    post(move |Json(body): Json<Value>| {
                        let hits = Arc::clone(&refresh_hits_srv);
                        async move {
                            let n = hits.fetch_add(1, Ordering::SeqCst) + 1;
                            assert_eq!(body["grant_type"], "refresh_token");
                            tokio::time::sleep(Duration::from_millis(40)).await;
                            if n == 1 {
                                // First refresh omits refresh_token -> must preserve existing refresh_token!
                                Json(json!({
                                    "access_token": "rotated-access-1",
                                    "expires_in": 3600
                                }))
                            } else {
                                // Forced 401 refresh rotates refresh_token!
                                Json(json!({
                                    "access_token": "rotated-access-2",
                                    "refresh_token": "rotated-refresh-2",
                                    "expires_in": 7200
                                }))
                            }
                        }
                    }),
                );
                let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

                let app = App::open_for_mode(false).await.unwrap();
                let endpoints = ClaudeOAuthEndpoints {
                    authorize_url: CLAUDE_OAUTH_AUTHORIZE_URL.into(),
                    redirect_uri: CLAUDE_OAUTH_REDIRECT_URI.into(),
                    token_url: format!("http://{addr}/v1/oauth/token"),
                    api_base: format!("http://{addr}/v1/"),
                };
                let conn = Connection {
                    id: "claude-sf-1".into(),
                    label: "Claude SF".into(),
                    base: endpoints.api_base.clone(),
                    protocol: Protocol::Messages,
                    models: vec!["claude-sonnet-4-6".into()],
                    key: "expiring-access".into(),
                    oauth: None,
                    antigravity: None,
                    claude_oauth: Some(Credential {
                        refresh_token: "orig-refresh-token".into(),
                        expires_at: now() + 120, // <= now + 300 -> must auto-refresh!
                        account_id: Some("acct-1".into()),
                        email: Some("sf@example.com".into()),
                        org_id: Some("org-1".into()),
                        session_id: "stable-session-id".into(),
                    }),
                    network_policy: AccountNetworkPolicy {
                        mode: EgressMode::Direct,
                        strict_egress_lock: false,
                        ip_probe_url: None,
                    },
                    enabled: true,
                    private_bridge_enabled: false,
                    cat_models: vec![],
                    cat_key_mode: crate::connections::CatKeyMode::Global,
                };
                persist(&[conn]).unwrap();

                // 1. 8 concurrent proactive callers -> strictly 1 upstream refresh call!
                let mut tasks = Vec::new();
                for _ in 0..8 {
                    let app_c = Arc::clone(&app);
                    let ep = endpoints.clone();
                    tasks.push(tokio::spawn(async move {
                        ensure_fresh(&app_c, "claude-sf-1", None, &ep).await.unwrap()
                    }));
                }
                for t in tasks {
                    let updated = t.await.unwrap();
                    assert_eq!(updated.key, "rotated-access-1");
                    let cred = updated.claude_oauth.unwrap();
                    assert_eq!(cred.refresh_token, "orig-refresh-token");
                    assert_eq!(cred.session_id, "stable-session-id");
                }
                assert_eq!(refresh_hits.load(Ordering::SeqCst), 1);

                // 2. 8 concurrent 401 forced callers with the SAME failed_access_token -> strictly 1 upstream refresh call!
                let mut forced_tasks = Vec::new();
                for _ in 0..8 {
                    let app_c = Arc::clone(&app);
                    let ep = endpoints.clone();
                    forced_tasks.push(tokio::spawn(async move {
                        ensure_fresh(&app_c, "claude-sf-1", Some("rotated-access-1"), &ep)
                            .await
                            .unwrap()
                    }));
                }
                for t in forced_tasks {
                    let forced = t.await.unwrap();
                    assert_eq!(forced.key, "rotated-access-2");
                    assert_eq!(
                        forced.claude_oauth.unwrap().refresh_token,
                        "rotated-refresh-2"
                    );
                }
                assert_eq!(
                    refresh_hits.load(Ordering::SeqCst),
                    2,
                    "8 concurrent 401 callers with the same rejected token must trigger ONLY 1 upstream refresh"
                );

                server.abort();
            });
        });
    }

    #[test]
    fn parse_claude_unified_rate_limit_headers_handles_epoch_and_rfc3339() {
        let now_ts = 1_797_080_000i64;
        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert(
            "anthropic-ratelimit-unified-5h-utilization",
            HeaderValue::from_static("0.88"),
        );
        headers.insert(
            "anthropic-ratelimit-unified-5h-reset",
            HeaderValue::from_static("1797087600"),
        );
        headers.insert(
            "anthropic-ratelimit-unified-7d-utilization",
            HeaderValue::from_static("0.15"),
        );
        headers.insert(
            "anthropic-ratelimit-unified-7d-reset",
            HeaderValue::from_static("2026-12-19T15:00:00Z"),
        );

        let snap = parse_claude_quota_headers(&headers, now_ts).expect("should parse quota");
        assert_eq!(snap.primary_used_percent, Some(88.0));
        assert_eq!(snap.primary_reset_at, Some(1_797_087_600));
        assert_eq!(snap.secondary_used_percent, Some(15.0));
        assert_eq!(snap.secondary_reset_at, Some(1_797_692_400));
        assert_eq!(snap.observed_at, now_ts);

        let pool = crate::connection_pool::ConnectionPool::new();
        assert!(observe_claude_quota_headers(&pool, "claude-1", &headers, now_ts));
        let stored = pool.claude_quota("claude-1").expect("stored claude quota");
        assert_eq!(stored.primary_used_percent, Some(88.0));
        assert_eq!(stored.secondary_used_percent, Some(15.0));

        // Unrelated headers return None / false.
        let empty = reqwest::header::HeaderMap::new();
        assert!(parse_claude_quota_headers(&empty, now_ts).is_none());
        assert!(!observe_claude_quota_headers(&pool, "claude-2", &empty, now_ts));
    }
}
