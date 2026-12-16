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

mod client;
mod oauth;
mod pkce;
mod quota;
mod shaping;
mod types;

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_e2e;

use std::time::Duration;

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

#[allow(unused_imports)]
pub(crate) use client::{
    discover_models, discover_models_with_client, ensure_fresh, is_auth_refresh_error,
};
#[allow(unused_imports)]
pub(crate) use oauth::{browser_launch, cancel, cancel_by_path, complete, start};
#[allow(unused_imports)]
pub(crate) use pkce::{
    build_authorize_url, constant_time_eq, generate_pkce, generate_state,
    parse_claude_callback_input,
};
#[allow(unused_imports)]
pub(crate) use quota::{
    observe_claude_quota_headers, parse_claude_quota_header_map, parse_claude_quota_header_pairs,
    parse_claude_quota_headers,
};
#[allow(unused_imports)]
pub(crate) use shaping::{
    apply_claude_oauth_headers, ensure_claude_code_system, merge_claude_oauth_betas, session_uuid,
};
#[allow(unused_imports)]
pub(crate) use types::{
    CancelInput, CompleteInput, Credential, PendingSession, PendingStore, StartInput,
};
