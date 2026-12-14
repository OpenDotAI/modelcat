//! Embedded `sing-box` (`anytls`) Egress Engine.
//!
//! Fetches structured egress profiles from CAT (`/market/api/egress/profile`),
//! locates the trimmed `sing-box` binary, generates v1.12/v1.13 JSON configs
//! (for both `LocalProxy` and `ProcessTun` modes), detects conflicting system
//! TUN routes on macOS, and manages child process lifecycles with strict
//! `0600` config permissions and automatic cleanup on shutdown / drop.

use std::collections::{BTreeSet, HashMap};
use std::fmt;
use std::fs;
use std::io::Write;
use std::net::TcpListener as StdTcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::net::TcpStream;

pub const SINGBOX_PROFILE_USER_AGENT: &str = "ModelCat/0.2";
/// Preferred stable loopback port for the local anti-ban proxy (`http://127.0.0.1:19708`).
/// Falls back to an ephemeral port (`:0`) if occupied (and always uses `:0` under `#[cfg(test)]`).
pub const PREFERRED_LOCAL_PROXY_PORT: u16 = 19708;
const PROFILE_CONNECT_TIMEOUT: Duration = Duration::from_secs(6);
const PROFILE_FETCH_TIMEOUT: Duration = Duration::from_secs(10);
const TUN_CONFLICT_CACHE_TTL: Duration = Duration::from_secs(15);
const TUN_CONFLICT_PROBE_TIMEOUT: Duration = Duration::from_secs(2);
const SINGBOX_READY_TIMEOUT: Duration = Duration::from_secs(5);
const SINGBOX_POLL_INTERVAL: Duration = Duration::from_millis(50);
const SINGBOX_TERM_GRACE: Duration = Duration::from_millis(500);
const SINGBOX_ORPHAN_TERM_GRACE: Duration = Duration::from_millis(300);
const SINGBOX_TERM_POLL: Duration = Duration::from_millis(20);
#[cfg(debug_assertions)]
const FALLBACK_DEV_SINGBOX_PATH: &str = "/Volumes/Lexar SSD/Dev/modelcat/builds/sing-box-trimmed";

#[cfg(unix)]
extern "C" {
    fn kill(pid: std::ffi::c_int, sig: std::ffi::c_int) -> std::ffi::c_int;
}
#[cfg(unix)]
const SIGKILL: std::ffi::c_int = 9;
#[cfg(unix)]
const SIGTERM: std::ffi::c_int = 15;

/// Authentication credentials for CAT `/market/api/egress/profile`.
#[derive(Clone, PartialEq, Eq)]
pub enum EgressAuth {
    /// Buyer API key (`Authorization: Bearer sk-...`) or standalone Bearer token.
    Bearer(String),
    /// Bound Seller node (`X-Node-ID: <node_id>` + `Authorization: Bearer <node_secret>`).
    SellerNode {
        node_id: String,
        node_secret: String,
    },
}

impl fmt::Debug for EgressAuth {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Bearer(_) => f.debug_tuple("Bearer").field(&"[REDACTED]").finish(),
            Self::SellerNode { node_id, .. } => f
                .debug_struct("SellerNode")
                .field("node_id", node_id)
                .field("node_secret", &"[REDACTED]")
                .finish(),
        }
    }
}

/// `anytls` upstream connection parameters returned by CAT.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AnyTlsSpec {
    pub server: String,
    pub server_port: u16,
    #[serde(default)]
    pub sni: String,
    #[serde(default)]
    pub username: String,
    pub password: String,
    #[serde(default)]
    pub insecure: bool,
}

impl fmt::Debug for AnyTlsSpec {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AnyTlsSpec")
            .field("server", &self.server)
            .field("server_port", &self.server_port)
            .field("sni", &self.sni)
            .field("username", &self.username)
            .field("password", &"[REDACTED]")
            .field("insecure", &self.insecure)
            .finish()
    }
}

/// Selective routing rules (used in `ProcessTun` mode so non-AI traffic stays direct).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct EgressRules {
    #[serde(default)]
    pub ai_processes: Vec<String>,
    #[serde(default)]
    pub ai_domains: Vec<String>,
}

/// Active `anytls` egress seat profile returned by CAT `GET /market/api/egress/profile`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct EgressProfile {
    pub mode: String,
    #[serde(default)]
    pub seat_id: String,
    #[serde(default)]
    pub node_id: String,
    #[serde(default)]
    pub region: String,
    #[serde(default)]
    pub ip_type: String,
    #[serde(default)]
    pub tier: String,
    #[serde(default)]
    pub node_status: String,
    #[serde(default)]
    pub quota_bytes: Option<i64>,
    #[serde(default)]
    pub bonus_quota_bytes: Option<i64>,
    #[serde(default)]
    pub used_bytes: Option<i64>,
    #[serde(default)]
    pub bandwidth_mbps: Option<i32>,
    #[serde(default)]
    pub expires_at: Option<String>,
    #[serde(default)]
    pub seat_status: Option<String>,
    #[serde(default)]
    pub provisioned: Option<bool>,
    pub anytls: AnyTlsSpec,
    #[serde(default)]
    pub rules: EgressRules,
    #[serde(default)]
    pub fallback_wss_relay: bool,
}

impl EgressProfile {
    /// Non-secret JSON summary suitable for CLI / UI / logs (password strictly redacted).
    pub fn redacted_summary(&self) -> serde_json::Value {
        let mut summary = serde_json::json!({
            "mode": self.mode,
            "seat_id": self.seat_id,
            "node_id": self.node_id,
            "region": self.region,
            "ip_type": self.ip_type,
            "tier": self.tier,
            "node_status": self.node_status,
            "anytls": {
                "server": self.anytls.server,
                "server_port": self.anytls.server_port,
                "sni": self.anytls.sni,
                "username": self.anytls.username,
                "password_masked": "[REDACTED]",
                "insecure": self.anytls.insecure,
            },
            "rules": {
                "ai_processes": self.rules.ai_processes,
                "ai_domains": self.rules.ai_domains,
            },
            "fallback_wss_relay": self.fallback_wss_relay,
        });
        if let Some(obj) = summary.as_object_mut() {
            if let Some(v) = self.quota_bytes {
                obj.insert("quota_bytes".into(), serde_json::json!(v));
            }
            if let Some(v) = self.bonus_quota_bytes {
                obj.insert("bonus_quota_bytes".into(), serde_json::json!(v));
            }
            if let Some(v) = self.used_bytes {
                obj.insert("used_bytes".into(), serde_json::json!(v));
            }
            if let Some(v) = self.bandwidth_mbps {
                obj.insert("bandwidth_mbps".into(), serde_json::json!(v));
            }
            if let Some(ref v) = self.expires_at {
                obj.insert("expires_at".into(), serde_json::json!(v));
            }
            if let Some(ref v) = self.seat_status {
                obj.insert("seat_status".into(), serde_json::json!(v));
            }
            if let Some(v) = self.provisioned {
                obj.insert("provisioned".into(), serde_json::json!(v));
            }
        }
        summary
    }
}

/// Operating mode for an embedded `sing-box` instance.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EngineMode {
    /// Local loopback HTTP/SOCKS5 mixed proxy (`127.0.0.1:<port>`); AI/dev allowlist domains
    /// route fail-closed through `anytls-out` while all other traffic routes directly (`direct-out`).
    LocalProxy,
    /// Loopback mixed proxy PLUS system TUN with AI process/domain split routing and `direct-out` final.
    ProcessTun,
}

/// Result of querying CAT `/market/api/egress/profile`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EgressProfileOutcome {
    AnyTls(EgressProfile),
    WssRelayFallback,
}

/// Typed error returned by [`fetch_egress_profile`] so callers can enforce strict fail-closed rules.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EgressProfileError {
    InvalidGateway(String),
    InvalidRegion(String),
    InvalidSeatId(String),
    AuthMissing(String),
    /// HTTP 503 (`egress_node_unavailable`) — STRICT FAIL-CLOSED!
    NodeUnavailable {
        code: String,
        message: String,
    },
    /// HTTP 401 — authentication failure (invalid/expired API key or node secret).
    AuthFailed {
        status: u16,
        message: String,
    },
    /// HTTP 403 — seat-policy rejection (quota exhausted, expired grace, suspended, unprovisioned, etc.).
    /// STRICT FAIL-CLOSED — preserves CAT's user-facing reason without rewriting as an API key error.
    SeatForbidden {
        status: u16,
        code: Option<String>,
        message: String,
    },
    UnexpectedStatus {
        status: u16,
        message: String,
    },
    InvalidPayload(String),
    Transport(String),
}

impl fmt::Display for EgressProfileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidGateway(e) => write!(f, "invalid CAT gateway URL: {e}"),
            Self::InvalidRegion(e) => write!(f, "invalid CAT egress region: {e}"),
            Self::InvalidSeatId(e) => write!(f, "invalid CAT egress seat_id: {e}"),
            Self::AuthMissing(e) => write!(f, "missing CAT auth credentials: {e}"),
            Self::NodeUnavailable { code, message } => {
                write!(f, "assigned egress node unavailable ({code}): {message}")
            }
            Self::AuthFailed { status, message } => {
                write!(f, "CAT egress profile auth failed (HTTP {status}): {message}")
            }
            Self::SeatForbidden { code, message, .. } => {
                if let Some(c) = code.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    write!(f, "CAT egress seat forbidden ({c}): {message}")
                } else {
                    write!(f, "CAT egress seat forbidden: {message}")
                }
            }
            Self::UnexpectedStatus { status, message } => {
                write!(f, "CAT egress profile returned HTTP {status}: {message}")
            }
            Self::InvalidPayload(e) => write!(f, "invalid CAT egress profile payload: {e}"),
            Self::Transport(e) => write!(f, "failed to reach CAT egress profile endpoint: {e}"),
        }
    }
}

impl std::error::Error for EgressProfileError {}

fn non_empty_json_str(val: Option<&serde_json::Value>) -> Option<String> {
    val.and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn extract_error_fields(body: &str) -> (Option<String>, Option<String>) {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return (None, None);
    }
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
        let top_code = non_empty_json_str(val.get("code"));
        let top_msg = non_empty_json_str(val.get("message"));
        match val.get("error") {
            Some(serde_json::Value::Object(err_obj)) => {
                let code = non_empty_json_str(err_obj.get("code")).or(top_code);
                let msg = non_empty_json_str(err_obj.get("message"))
                    .or_else(|| non_empty_json_str(err_obj.get("error")))
                    .or(top_msg);
                return (code, msg);
            }
            Some(serde_json::Value::String(err_str)) => {
                let err_trimmed = err_str.trim();
                let msg = if !err_trimmed.is_empty() {
                    Some(err_trimmed.to_owned())
                } else {
                    top_msg
                };
                return (top_code, msg);
            }
            _ => {
                return (top_code, top_msg);
            }
        }
    }
    // Never dump raw or truncated JSON payloads back to user-facing messages.
    if trimmed.starts_with('{') || trimmed.starts_with('[') || trimmed.starts_with('"') {
        return (None, None);
    }
    let snippet: String = trimmed.chars().take(200).collect();
    (None, Some(snippet))
}

/// Build the normalized CAT egress profile URL (`GET {gateway_url}/market/api/egress/profile[?region=...][&seat_id=...]`).
pub fn build_egress_profile_url(
    gateway_url: &str,
    region_opt: Option<&str>,
    seat_id_opt: Option<&str>,
) -> std::result::Result<reqwest::Url, EgressProfileError> {
    let normalized_gateway = crate::cat_relay::validate_gateway_url(gateway_url)
        .map_err(EgressProfileError::InvalidGateway)?;
    let normalized_region = crate::cat_relay::normalize_region(region_opt)
        .map_err(EgressProfileError::InvalidRegion)?;
    let normalized_seat_id = crate::cat_relay::normalize_seat_id(seat_id_opt)
        .map_err(EgressProfileError::InvalidSeatId)?;

    let mut url = reqwest::Url::parse(&normalized_gateway)
        .map_err(|e| EgressProfileError::InvalidGateway(e.to_string()))?;
    url.set_path("/market/api/egress/profile");
    if normalized_region.is_some() || normalized_seat_id.is_some() {
        let mut pairs = url.query_pairs_mut();
        if let Some(ref cc) = normalized_region {
            pairs.append_pair("region", cc);
        }
        if let Some(ref sid) = normalized_seat_id {
            pairs.append_pair("seat_id", sid);
        }
    }
    Ok(url)
}

/// Fetch the CAT egress profile from `GET {gateway_url}/market/api/egress/profile[?region=<cc>][&seat_id=<id>]`.
///
/// Behavior:
/// - `200 OK` with `mode == "anytls"` -> `Ok(EgressProfileOutcome::AnyTls(profile))`
/// - `200 OK` with `mode == "wss_relay"` -> `Ok(EgressProfileOutcome::WssRelayFallback)`
/// - `404 Not Found` (older CAT server) -> `Ok(EgressProfileOutcome::WssRelayFallback)`
/// - `503 Service Unavailable` (`egress_node_unavailable`) -> `Err(NodeUnavailable)` (**STRICT FAIL-CLOSED**)
/// - `401 Unauthorized` -> `Err(AuthFailed)`
/// - `403 Forbidden` -> `Err(SeatForbidden)` (**STRICT FAIL-CLOSED**, preserves CAT seat-policy reason)
/// - Never logs `anytls.password` or auth tokens.
pub async fn fetch_egress_profile(
    gateway_url: &str,
    auth: &EgressAuth,
    region_opt: Option<&str>,
    seat_id_opt: Option<&str>,
) -> std::result::Result<EgressProfileOutcome, EgressProfileError> {
    fetch_egress_profile_with_options(gateway_url, auth, region_opt, seat_id_opt, false).await
}

fn is_ip_literal_host(url: &reqwest::Url) -> bool {
    url.host_str().is_some_and(|h| {
        (h.starts_with('[') && h.ends_with(']')) || h.parse::<std::net::Ipv4Addr>().is_ok()
    })
}

fn build_egress_profile_ipv4_client(url: &reqwest::Url) -> Option<reqwest::Client> {
    if is_ip_literal_host(url) {
        return None;
    }
    reqwest::Client::builder()
        .no_proxy()
        .local_address(Some(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED)))
        .connect_timeout(PROFILE_CONNECT_TIMEOUT)
        .timeout(PROFILE_FETCH_TIMEOUT)
        .user_agent(SINGBOX_PROFILE_USER_AGENT)
        .build()
        .ok()
}

async fn send_egress_profile_request(
    url: &reqwest::Url,
    auth: &EgressAuth,
    fresh: bool,
    primary: &reqwest::Client,
    ipv4_fallback: Option<&reqwest::Client>,
) -> std::result::Result<reqwest::Response, EgressProfileError> {
    enum PreparedAuth<'a> {
        Bearer(&'a str),
        SellerNode {
            node_id: &'a str,
            node_secret: &'a str,
        },
    }

    let prepared_auth = match auth {
        EgressAuth::Bearer(token) => {
            let trimmed = token.trim();
            if trimmed.is_empty() {
                return Err(EgressProfileError::AuthMissing(
                    "bearer token is empty".into(),
                ));
            }
            PreparedAuth::Bearer(trimmed)
        }
        EgressAuth::SellerNode {
            node_id,
            node_secret,
        } => {
            let nid = node_id.trim();
            let secret = node_secret.trim();
            if nid.is_empty() || secret.is_empty() {
                return Err(EgressProfileError::AuthMissing(
                    "seller node_id and node_secret are required".into(),
                ));
            }
            PreparedAuth::SellerNode {
                node_id: nid,
                node_secret: secret,
            }
        }
    };

    let build_req = |client: &reqwest::Client| {
        let mut req = client.get(url.clone());
        if fresh {
            req = req
                .header(reqwest::header::CACHE_CONTROL, "no-cache")
                .header(reqwest::header::PRAGMA, "no-cache");
        }
        match prepared_auth {
            PreparedAuth::Bearer(tok) => req.bearer_auth(tok),
            PreparedAuth::SellerNode {
                node_id,
                node_secret,
            } => req.header("X-Node-ID", node_id).bearer_auth(node_secret),
        }
    };

    match build_req(primary).send().await {
        Ok(resp) => Ok(resp),
        Err(first_err) => {
            let can_retry_ipv4 = (first_err.is_connect() || first_err.is_timeout())
                && !is_ip_literal_host(url);
            if can_retry_ipv4 {
                if let Some(v4_client) = ipv4_fallback {
                    tracing::warn!(
                        url = %url,
                        error = %first_err,
                        "CAT egress profile request failed; retrying over IPv4"
                    );
                    return build_req(v4_client)
                        .send()
                        .await
                        .map_err(|e| EgressProfileError::Transport(e.to_string()));
                }
            }
            Err(EgressProfileError::Transport(first_err.to_string()))
        }
    }
}

/// Same as [`fetch_egress_profile`], with an optional `fresh` flag that attaches
/// `Cache-Control: no-cache` / `Pragma: no-cache` headers so live UI traffic polling
/// bypasses any intermediate HTTP caches.
pub async fn fetch_egress_profile_with_options(
    gateway_url: &str,
    auth: &EgressAuth,
    region_opt: Option<&str>,
    seat_id_opt: Option<&str>,
    fresh: bool,
) -> std::result::Result<EgressProfileOutcome, EgressProfileError> {
    let url = build_egress_profile_url(gateway_url, region_opt, seat_id_opt)?;

    // Dial CAT directly with `.no_proxy()` so credentials and profile probes never
    // leak to ambient `HTTP_PROXY`/`HTTPS_PROXY` env vars or recursively loop.
    let client = reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(PROFILE_CONNECT_TIMEOUT)
        .timeout(PROFILE_FETCH_TIMEOUT)
        .user_agent(SINGBOX_PROFILE_USER_AGENT)
        .build()
        .map_err(|e| EgressProfileError::Transport(format!("failed building HTTP client: {e}")))?;
    let ipv4_client = build_egress_profile_ipv4_client(&url);
    let resp =
        send_egress_profile_request(&url, auth, fresh, &client, ipv4_client.as_ref()).await?;
    let code_u16 = resp.status().as_u16();

    // Classify HTTP status BEFORE reading response body so truncated/dropped
    // 503/401/403 responses always fail closed with their semantic error variant.
    match code_u16 {
        200 => {
            let body = resp.text().await.map_err(|e| {
                EgressProfileError::Transport(format!("failed reading response body: {e}"))
            })?;
            let val: serde_json::Value = serde_json::from_str(&body)
                .map_err(|e| EgressProfileError::InvalidPayload(format!("invalid JSON: {e}")))?;
            let mode = val
                .get("mode")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .unwrap_or("");
            match mode {
                "wss_relay" => Ok(EgressProfileOutcome::WssRelayFallback),
                "anytls" => {
                    let profile: EgressProfile = serde_json::from_value(val).map_err(|e| {
                        EgressProfileError::InvalidPayload(format!(
                            "failed to parse anytls egress profile: {e}"
                        ))
                    })?;
                    if profile.anytls.server.trim().is_empty() {
                        return Err(EgressProfileError::InvalidPayload(
                            "anytls.server is empty".into(),
                        ));
                    }
                    if profile.anytls.server_port == 0 {
                        return Err(EgressProfileError::InvalidPayload(
                            "anytls.server_port must be non-zero".into(),
                        ));
                    }
                    if profile.anytls.password.is_empty() {
                        return Err(EgressProfileError::InvalidPayload(
                            "anytls.password is empty".into(),
                        ));
                    }
                    Ok(EgressProfileOutcome::AnyTls(profile))
                }
                other => Err(EgressProfileError::InvalidPayload(format!(
                    "unsupported egress profile mode: {other:?}"
                ))),
            }
        }
        404 => Ok(EgressProfileOutcome::WssRelayFallback),
        503 => {
            let body = resp.text().await.unwrap_or_default();
            let (err_code, err_msg) = extract_error_fields(&body);
            Err(EgressProfileError::NodeUnavailable {
                code: err_code.unwrap_or_else(|| "egress_node_unavailable".to_owned()),
                message: err_msg.unwrap_or_else(|| {
                    "assigned egress node is offline (fail-closed)".to_owned()
                }),
            })
        }
        401 => {
            let body = resp.text().await.unwrap_or_default();
            let (_, err_msg) = extract_error_fields(&body);
            Err(EgressProfileError::AuthFailed {
                status: 401,
                message: err_msg.unwrap_or_else(|| "unauthorized".to_owned()),
            })
        }
        403 => {
            let body = resp.text().await.unwrap_or_default();
            let (err_code, err_msg) = extract_error_fields(&body);
            Err(EgressProfileError::SeatForbidden {
                status: 403,
                code: err_code,
                message: err_msg
                    .unwrap_or_else(|| "固定出口当前不可用，请前往 CAT 控制台查看状态".to_owned()),
            })
        }
        _ => {
            let body = resp.text().await.unwrap_or_default();
            let (_, err_msg) = extract_error_fields(&body);
            Err(EgressProfileError::UnexpectedStatus {
                status: code_u16,
                message: err_msg.unwrap_or_else(|| format!("HTTP {code_u16}")),
            })
        }
    }
}

/// Locate the embedded / trimmed `sing-box` binary in priority order:
/// 1. `MODELCAT_SINGBOX_BIN` env var (if set & exists)
/// 2. Adjacent app bundle path `Contents/Resources/bin/sing-box` relative to `current_exe()`
/// 3. Sibling binary `sing-box-trimmed` (or `sing-box`) next to `current_exe()`,
///    or `/Volumes/Lexar SSD/Dev/modelcat/builds/sing-box-trimmed`
pub fn find_singbox_binary() -> Option<PathBuf> {
    if let Some(raw) = std::env::var_os("MODELCAT_SINGBOX_BIN") {
        let p = PathBuf::from(raw);
        if !p.as_os_str().is_empty() && p.is_file() {
            return Some(p);
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            // macOS .app bundle: <App>.app/Contents/MacOS/<bin> -> ../Resources/bin/sing-box
            if let Some(contents_dir) = exe_dir.parent() {
                let bundle_bin = contents_dir.join("Resources/bin/sing-box");
                if bundle_bin.is_file() {
                    return Some(bundle_bin);
                }
            }
            // Alternate adjacent layout: <dir>/Contents/Resources/bin/sing-box
            let adj_bundle_bin = exe_dir.join("Contents/Resources/bin/sing-box");
            if adj_bundle_bin.is_file() {
                return Some(adj_bundle_bin);
            }
            // Sibling binaries next to current_exe()
            for name in ["sing-box-trimmed", "sing-box"] {
                let sibling = exe_dir.join(name);
                if sibling.is_file() {
                    return Some(sibling);
                }
            }
        }
    }

    #[cfg(debug_assertions)]
    {
        let dev_path = PathBuf::from(FALLBACK_DEV_SINGBOX_PATH);
        if dev_path.is_file() {
            return Some(dev_path);
        }
    }

    None
}

/// Canary domain used by ModelCat to verify the real `anytls-out` exit IP.
const EGRESS_CANARY_DOMAIN: &str = "challenges.cloudflare.com";

/// Built-in fallback AI/dev allowlist used when CAT's egress profile omits `rules.ai_domains`.
const DEFAULT_AI_DOMAINS: &[&str] = &[
    "openai.com",
    "chatgpt.com",
    "oaistatic.com",
    "oaiusercontent.com",
    "anthropic.com",
    "claude.ai",
    "claude.com",
    "clau.de",
    "generativelanguage.googleapis.com",
    "aiplatform.googleapis.com",
    "gemini.google.com",
    "aistudio.google.com",
    "oauth2.googleapis.com",
    "www.googleapis.com",
    "openidconnect.googleapis.com",
    "cloudcode-pa.googleapis.com",
    "daily-cloudcode-pa.googleapis.com",
    "daily-cloudcode-pa.sandbox.googleapis.com",
    "cloudaicompanion.googleapis.com",
    "accounts.google.com",
    "antigravity.google",
    "gstatic.com",
    "cursor.sh",
    "cursor.com",
    "cursorapi.com",
    EGRESS_CANARY_DOMAIN,
    "deepseek.com",
    "openrouter.ai",
    "x.ai",
    "api.githubcopilot.com",
    "copilot-proxy.githubusercontent.com",
    "github.com",
    "githubusercontent.com",
];

/// Compute the normalized, deduplicated AI/dev domain allowlist for `profile`.
///
/// - Trims, lowercases, and deduplicates non-empty entries from `profile.rules.ai_domains`
///   while preserving first-seen order.
/// - Falls back to [`DEFAULT_AI_DOMAINS`] when `profile.rules.ai_domains` has no valid entries
///   so `LocalProxy` never falls back to acting as a global proxy.
/// - Always ensures `challenges.cloudflare.com` is included so ModelCat's own egress canary
///   check always tests the real `anytls-out` exit IP.
pub fn effective_ai_domains(profile: &EgressProfile) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut domains = Vec::new();

    for raw in &profile.rules.ai_domains {
        let normalized = raw.trim().to_ascii_lowercase();
        if !normalized.is_empty() && seen.insert(normalized.clone()) {
            domains.push(normalized);
        }
    }

    if domains.is_empty() {
        for &fallback in DEFAULT_AI_DOMAINS {
            let normalized = fallback.to_owned();
            if seen.insert(normalized.clone()) {
                domains.push(normalized);
            }
        }
    }

    if seen.insert(EGRESS_CANARY_DOMAIN.to_owned()) {
        domains.push(EGRESS_CANARY_DOMAIN.to_owned());
    }

    domains
}

/// Generate a valid `sing-box` v1.12–v1.14 JSON configuration for `profile`.
///
/// - `EngineMode::LocalProxy`: binds `mixed-in` on `127.0.0.1:<listen_port>`, routes
///   [`effective_ai_domains`] fail-closed through `anytls-out`, and routes all other
///   non-AI traffic directly (`final: "direct-out"`). Applies to both `shared` and
///   `dedicated` tiers so `LocalProxy` never acts as a global VPN.
/// - `EngineMode::ProcessTun`: adds `tun-in` (dual-stack `172.19.0.1/30` + `fdfe:dcba:9876::1/126`,
///   `auto_route: true`, `strict_route: false`, `stack: "system"`), `dns` routing protected AI
///   domains/processes via remote DoH (`1.1.1.1` through `anytls-out`) and local fallback,
///   `route.auto_detect_interface: true`, `sniff` + `hijack-dns`, and selective rules routing
///   `mixed-in`, `ai_processes`, and `ai_domains` via `anytls-out` (`final: "direct-out"`).
pub fn build_singbox_config(
    profile: &EgressProfile,
    listen_port: u16,
    mode: EngineMode,
) -> serde_json::Value {
    let mut inbounds = vec![serde_json::json!({
        "type": "mixed",
        "tag": "mixed-in",
        "listen": "127.0.0.1",
        "listen_port": listen_port,
    })];

    if mode == EngineMode::ProcessTun {
        inbounds.push(serde_json::json!({
            "type": "tun",
            "tag": "tun-in",
            "address": ["172.19.0.1/30", "fdfe:dcba:9876::1/126"],
            "auto_route": true,
            "strict_route": false,
            "stack": "system",
        }));
    }

    let server_name = if !profile.anytls.sni.trim().is_empty() {
        profile.anytls.sni.trim()
    } else {
        profile.anytls.server.trim()
    };

    let outbounds = vec![
        serde_json::json!({
            "type": "anytls",
            "tag": "anytls-out",
            "server": profile.anytls.server.trim(),
            "server_port": profile.anytls.server_port,
            "password": profile.anytls.password,
            "tls": {
                "enabled": true,
                "server_name": server_name,
                "insecure": profile.anytls.insecure,
            },
        }),
        serde_json::json!({
            "type": "direct",
            "tag": "direct-out",
        }),
    ];

    match mode {
        EngineMode::LocalProxy => {
            let ai_domains = effective_ai_domains(profile);
            serde_json::json!({
                "log": {
                    "level": "warn",
                    "timestamp": true,
                },
                "inbounds": inbounds,
                "outbounds": outbounds,
                "route": {
                    "rules": [
                        {
                            "domain_suffix": ai_domains,
                            "outbound": "anytls-out",
                        }
                    ],
                    "final": "direct-out",
                },
            })
        }
        EngineMode::ProcessTun => {
            let ai_processes: Vec<&str> = profile
                .rules
                .ai_processes
                .iter()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .collect();
            let ai_domains: Vec<&str> = profile
                .rules
                .ai_domains
                .iter()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .collect();

            let mut dns_rules = Vec::new();
            if !ai_domains.is_empty() {
                dns_rules.push(serde_json::json!({
                    "domain_suffix": ai_domains,
                    "server": "dns-remote",
                }));
            }
            if !ai_processes.is_empty() {
                dns_rules.push(serde_json::json!({
                    "process_name": ai_processes,
                    "server": "dns-remote",
                }));
            }

            let mut route_rules = vec![
                serde_json::json!({ "action": "sniff" }),
                serde_json::json!({ "protocol": "dns", "action": "hijack-dns" }),
                serde_json::json!({
                    "inbound": ["mixed-in"],
                    "outbound": "anytls-out",
                }),
            ];
            if !ai_processes.is_empty() {
                route_rules.push(serde_json::json!({
                    "process_name": ai_processes,
                    "outbound": "anytls-out",
                }));
            }
            if !ai_domains.is_empty() {
                route_rules.push(serde_json::json!({
                    "domain_suffix": ai_domains,
                    "outbound": "anytls-out",
                }));
            }

            serde_json::json!({
                "log": {
                    "level": "warn",
                    "timestamp": true,
                },
                "dns": {
                    "servers": [
                        {
                            "type": "https",
                            "tag": "dns-remote",
                            "server": "1.1.1.1",
                            "detour": "anytls-out",
                        },
                        {
                            "type": "local",
                            "tag": "dns-local",
                        },
                    ],
                    "rules": dns_rules,
                    "final": "dns-local",
                },
                "inbounds": inbounds,
                "outbounds": outbounds,
                "route": {
                    "auto_detect_interface": true,
                    "default_domain_resolver": "dns-local",
                    "rules": route_rules,
                    "final": "direct-out",
                },
            })
        }
    }
}

/// Detect whether another VPN/proxy virtual network interface (`utun*`) already
/// owns global IPv4 routing (`0/1`, `128.0/1`, or a non-interface-scoped `default`).
///
/// Returns a clear user-facing warning message when a conflict is found so
/// `ProcessTun` mode never silently disrupts an existing VPN/proxy setup.
pub fn detect_existing_tun_conflict() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let output = Command::new("netstat")
            .args(["-rn", "-f", "inet"])
            .stdin(Stdio::null())
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&output.stdout);
        parse_netstat_tun_conflict(&text)
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

type TunConflictCacheEntry = (Instant, Option<String>);
static TUN_CONFLICT_CACHE: OnceLock<Mutex<Option<TunConflictCacheEntry>>> = OnceLock::new();

async fn detect_tun_conflict_with<F>(
    cache: &Mutex<Option<TunConflictCacheEntry>>,
    ttl: Duration,
    timeout: Duration,
    probe: F,
) -> Option<String>
where
    F: FnOnce() -> Option<String> + Send + 'static,
{
    {
        let guard = cache.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((checked_at, cached)) = guard.as_ref() {
            if checked_at.elapsed() < ttl {
                return cached.clone();
            }
        }
    }

    match tokio::time::timeout(timeout, tokio::task::spawn_blocking(probe)).await {
        Ok(Ok(result)) => {
            let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
            *guard = Some((Instant::now(), result.clone()));
            result
        }
        Ok(Err(err)) => {
            tracing::debug!(error = %err, "tun conflict probe blocking task failed");
            None
        }
        Err(_) => {
            tracing::debug!(
                timeout_ms = timeout.as_millis() as u64,
                "tun conflict probe timed out; skipping to avoid stalling async workers"
            );
            None
        }
    }
}

/// Non-blocking, TTL-cached, timeout-bounded wrapper around [`detect_existing_tun_conflict`].
///
/// Safe to call from Tokio async request handlers even while macOS route tables are
/// transitioning during Wi-Fi / VPN recovery.
pub async fn detect_existing_tun_conflict_async() -> Option<String> {
    let cache = TUN_CONFLICT_CACHE.get_or_init(|| Mutex::new(None));
    detect_tun_conflict_with(
        cache,
        TUN_CONFLICT_CACHE_TTL,
        TUN_CONFLICT_PROBE_TIMEOUT,
        detect_existing_tun_conflict,
    )
    .await
}

/// Pure parser for macOS `netstat -rn -f inet` output to detect non-ModelCat `utun` global route owners.
pub fn parse_netstat_tun_conflict(netstat_stdout: &str) -> Option<String> {
    let mut conflicting_ifaces: BTreeSet<String> = BTreeSet::new();

    for raw_line in netstat_stdout.lines() {
        let line = raw_line.trim();
        if line.is_empty()
            || line.starts_with("Routing")
            || line.starts_with("Internet")
            || line.starts_with("Destination")
        {
            continue;
        }
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 4 {
            continue;
        }
        let dest = cols[0];
        let flags = cols[2];
        let netif = cols[3];

        if !netif.starts_with("utun") {
            continue;
        }
        // On macOS, interface-scoped routes carry the `I` (RTF_IFSCOPE) flag
        // (e.g., Tailscale's per-interface routes) and do not hijack global traffic.
        if flags.contains('I') {
            continue;
        }

        let is_split_default = matches!(dest, "0/1" | "128.0/1" | "0.0.0.0/1" | "128.0.0.0/1");
        let is_global_default = dest == "default";

        if is_split_default || is_global_default {
            conflicting_ifaces.insert(netif.to_owned());
        }
    }

    if conflicting_ifaces.is_empty() {
        return None;
    }

    let joined = conflicting_ifaces
        .into_iter()
        .collect::<Vec<_>>()
        .join(", ");
    Some(format!(
        "检测到系统已存在其他全局代理或 VPN 虚拟网卡（{joined}），启用系统级接管可能产生路由冲突；建议先关闭现有全局虚拟网卡，或继续使用本地代理模式。"
    ))
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) struct SingBoxKey {
    gateway_url: String,
    seat_id: String,
    server: String,
    server_port: u16,
    sni: String,
    insecure: bool,
    password_sha256: [u8; 32],
    rules_sha256: [u8; 32],
    mode: EngineMode,
}

impl SingBoxKey {
    pub(crate) fn seat_id(&self) -> &str {
        &self.seat_id
    }

    pub(crate) fn from_profile(gateway_url: &str, profile: &EgressProfile, mode: EngineMode) -> Self {
        let password_sha256: [u8; 32] =
            Sha256::digest(profile.anytls.password.as_bytes()).into();
        let mut rules_hasher = Sha256::new();
        for proc_name in profile
            .rules
            .ai_processes
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
        {
            rules_hasher.update(proc_name.as_bytes());
            rules_hasher.update([0]);
        }
        rules_hasher.update([0x1f]);
        for domain in profile
            .rules
            .ai_domains
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
        {
            rules_hasher.update(domain.as_bytes());
            rules_hasher.update([0]);
        }
        let rules_sha256: [u8; 32] = rules_hasher.finalize().into();

        Self {
            gateway_url: gateway_url.trim().to_owned(),
            seat_id: profile.seat_id.trim().to_owned(),
            server: profile.anytls.server.trim().to_owned(),
            server_port: profile.anytls.server_port,
            sni: profile.anytls.sni.trim().to_owned(),
            insecure: profile.anytls.insecure,
            password_sha256,
            rules_sha256,
            mode,
        }
    }
}

/// Snapshot of an active local `sing-box` proxy instance.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ActiveSingBoxProxy {
    pub proxy_url: String,
    pub region: String,
    pub tier: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct SingBoxPidMeta {
    pid: u32,
    parent_pid: u32,
    config_path: String,
}

/// Running embedded `sing-box` child process and its private `0600` config file.
pub struct SingBoxInstance {
    child: Child,
    config_path: PathBuf,
    log_path: Option<PathBuf>,
    pid_path: Option<PathBuf>,
    listen_port: u16,
    mode: EngineMode,
    seat_id: String,
    region: String,
    tier: String,
}

impl SingBoxInstance {
    pub fn listen_port(&self) -> u16 {
        self.listen_port
    }

    pub fn proxy_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.listen_port)
    }

    pub fn mode(&self) -> EngineMode {
        self.mode
    }

    pub fn seat_id(&self) -> &str {
        &self.seat_id
    }

    pub fn region(&self) -> &str {
        &self.region
    }

    pub fn tier(&self) -> &str {
        &self.tier
    }

    pub fn config_path(&self) -> &Path {
        &self.config_path
    }

    pub fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    pub fn stop(&mut self) {
        if matches!(self.child.try_wait(), Ok(None)) {
            #[cfg(unix)]
            {
                if let Ok(pid) = std::ffi::c_int::try_from(self.child.id()) {
                    if pid > 0 {
                        unsafe {
                            kill(pid, SIGTERM);
                        }
                    }
                }
                let deadline = Instant::now() + SINGBOX_TERM_GRACE;
                while Instant::now() < deadline {
                    if !matches!(self.child.try_wait(), Ok(None)) {
                        break;
                    }
                    std::thread::sleep(SINGBOX_TERM_POLL);
                }
            }
            if matches!(self.child.try_wait(), Ok(None)) {
                let _ = self.child.kill();
                let _ = self.child.wait();
            }
        }
        let _ = fs::remove_file(&self.config_path);
        if let Some(ref lp) = self.log_path {
            let _ = fs::remove_file(lp);
        }
        if let Some(ref pp) = self.pid_path {
            let _ = fs::remove_file(pp);
        }
    }
}

impl Drop for SingBoxInstance {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(unix)]
fn unix_pid_is_alive(pid: u32) -> bool {
    let Ok(raw_pid) = std::ffi::c_int::try_from(pid) else {
        return false;
    };
    if raw_pid <= 0 {
        return false;
    }
    let rc = unsafe { kill(raw_pid, 0) };
    if rc == 0 {
        return true;
    }
    // EPERM (1 on macOS & Linux) means the process exists under another owner.
    std::io::Error::last_os_error().raw_os_error() == Some(1)
}

#[cfg(unix)]
fn process_command_line(pid: u32) -> Option<String> {
    let output = Command::new("ps")
        .args(["-o", "command=", "-p", &pid.to_string()])
        .stdin(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

fn command_matches_managed_singbox(cmdline: &str, config_path: &str) -> bool {
    let config_filename = Path::new(config_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("");
    if !config_filename.starts_with("modelcat-singbox-") {
        return false;
    }
    cmdline.contains("sing-box")
        && cmdline.contains("modelcat-singbox-")
        && cmdline.contains(config_filename)
}

fn reap_orphaned_singbox_processes(dir: &Path) -> BTreeSet<String> {
    let mut protected_stems = BTreeSet::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return protected_stems;
    };
    let current_pid = std::process::id();

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !(name.starts_with("modelcat-singbox-") && name.ends_with(".pid")) {
            continue;
        }
        let stem = name.trim_end_matches(".pid").to_owned();

        let Ok(raw) = fs::read_to_string(&path) else {
            let _ = fs::remove_file(&path);
            continue;
        };
        let Ok(meta) = serde_json::from_str::<SingBoxPidMeta>(&raw) else {
            let _ = fs::remove_file(&path);
            continue;
        };

        if meta.parent_pid == current_pid {
            protected_stems.insert(stem);
            continue;
        }

        #[cfg(unix)]
        {
            if meta.parent_pid > 1 && unix_pid_is_alive(meta.parent_pid) {
                protected_stems.insert(stem);
                continue;
            }
            if meta.pid > 0 && meta.pid != current_pid && unix_pid_is_alive(meta.pid) {
                if let Some(cmdline) = process_command_line(meta.pid) {
                    if command_matches_managed_singbox(&cmdline, &meta.config_path) {
                        tracing::warn!(
                            pid = meta.pid,
                            parent_pid = meta.parent_pid,
                            config_path = %meta.config_path,
                            "reaping orphaned sing-box process from dead ModelCat parent"
                        );
                        if let Ok(raw_pid) = std::ffi::c_int::try_from(meta.pid) {
                            if raw_pid > 0 {
                                unsafe {
                                    kill(raw_pid, SIGTERM);
                                }
                                let deadline = Instant::now() + SINGBOX_ORPHAN_TERM_GRACE;
                                while Instant::now() < deadline && unix_pid_is_alive(meta.pid) {
                                    std::thread::sleep(SINGBOX_TERM_POLL);
                                }
                                if unix_pid_is_alive(meta.pid) {
                                    unsafe {
                                        kill(raw_pid, SIGKILL);
                                    }
                                }
                            }
                        }
                    } else {
                        tracing::debug!(
                            pid = meta.pid,
                            parent_pid = meta.parent_pid,
                            "skipping stale sing-box pid file whose PID no longer matches managed sing-box command"
                        );
                    }
                }
            }
        }

        let _ = fs::remove_file(&path);
    }

    protected_stems
}

fn sweep_stale_runtime_files(dir: &Path, protected_stems: &BTreeSet<String>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
            if protected_stems.contains(stem) {
                continue;
            }
        }
        let is_managed = (name.starts_with("modelcat-singbox-")
            && (name.ends_with(".json") || name.ends_with(".log") || name.ends_with(".pid")))
            || (name.starts_with("cfg-") && name.ends_with(".json"))
            || (name.starts_with("sb-") && name.ends_with(".log"));
        if is_managed {
            let _ = fs::remove_file(&path);
        }
    }
}

/// Lifecycle manager and cache for embedded `sing-box` instances.
pub struct SingBoxManager {
    runtime_dir: Option<PathBuf>,
    instances: Mutex<HashMap<SingBoxKey, SingBoxInstance>>,
    spawn_lock: tokio::sync::Mutex<()>,
    generation: AtomicU64,
}

impl Default for SingBoxManager {
    fn default() -> Self {
        Self::new()
    }
}

impl SingBoxManager {
    pub fn new() -> Self {
        let default_dir = PathBuf::from(crate::state::data_dir()).join("singbox-runtime");
        let protected = reap_orphaned_singbox_processes(&default_dir);
        sweep_stale_runtime_files(&default_dir, &protected);
        Self {
            runtime_dir: None,
            instances: Mutex::new(HashMap::new()),
            spawn_lock: tokio::sync::Mutex::new(()),
            generation: AtomicU64::new(0),
        }
    }

    pub fn with_runtime_dir(runtime_dir: PathBuf) -> Self {
        let protected = reap_orphaned_singbox_processes(&runtime_dir);
        sweep_stale_runtime_files(&runtime_dir, &protected);
        Self {
            runtime_dir: Some(runtime_dir),
            instances: Mutex::new(HashMap::new()),
            spawn_lock: tokio::sync::Mutex::new(()),
            generation: AtomicU64::new(0),
        }
    }

    fn effective_runtime_dir(&self) -> PathBuf {
        self.runtime_dir
            .clone()
            .unwrap_or_else(|| PathBuf::from(crate::state::data_dir()).join("singbox-runtime"))
    }

    /// Ensure a running `sing-box` instance for `(gateway_url, profile, mode)` using
    /// the auto-discovered `sing-box` binary, returning `"http://127.0.0.1:<port>"`.
    pub async fn ensure_proxy(
        &self,
        gateway_url: &str,
        profile: &EgressProfile,
        mode: EngineMode,
    ) -> std::result::Result<String, String> {
        let bin = find_singbox_binary()
            .ok_or_else(|| "未找到内置代理引擎（sing-box）可执行文件".to_owned())?;
        self.ensure_proxy_with_binary(&bin, gateway_url, profile, mode)
            .await
    }

    /// Same as [`ensure_proxy`], using an explicit `sing-box` binary path.
    pub async fn ensure_proxy_with_binary(
        &self,
        bin: &Path,
        gateway_url: &str,
        profile: &EgressProfile,
        mode: EngineMode,
    ) -> std::result::Result<String, String> {
        let start_gen = self.generation.load(Ordering::Acquire);
        let key = SingBoxKey::from_profile(gateway_url, profile, mode);

        // Fast path: reuse live cached instance.
        let dead_fast = {
            let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(inst) = guard.get_mut(&key) {
                if inst.is_alive() {
                    return Ok(inst.proxy_url());
                }
            }
            guard.remove(&key)
        };
        if let Some(mut dead) = dead_fast {
            dead.stop();
        }

        // Serialize spawns to avoid duplicate child processes for identical keys.
        let _spawn_guard = self.spawn_lock.lock().await;

        if self.generation.load(Ordering::Acquire) != start_gen {
            return Err("内置代理引擎（sing-box）管理器已关闭".into());
        }

        // Re-check cache after acquiring spawn lock.
        let dead_recheck = {
            let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(inst) = guard.get_mut(&key) {
                if inst.is_alive() {
                    return Ok(inst.proxy_url());
                }
            }
            guard.remove(&key)
        };
        if let Some(mut dead) = dead_recheck {
            dead.stop();
        }

        if mode == EngineMode::ProcessTun {
            if let Some(warning) = detect_existing_tun_conflict_async().await {
                return Err(warning);
            }
        }

        let runtime_dir = self.effective_runtime_dir();
        let mut instance = spawn_singbox_instance(bin, &runtime_dir, profile, mode).await?;
        let proxy_url = instance.proxy_url();

        let evicted = {
            let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
            if self.generation.load(Ordering::Acquire) != start_gen {
                drop(guard);
                instance.stop();
                return Err("内置代理引擎（sing-box）管理器已关闭".into());
            }

            // Evict any superseded instance for the same (gateway_url, seat_id, mode) under the
            // lock, then terminate children after releasing the registry mutex.
            let mut to_stop = Vec::new();
            if !key.seat_id.is_empty() {
                let superseded_keys: Vec<SingBoxKey> = guard
                    .keys()
                    .filter(|existing| {
                        *existing != &key
                            && existing.gateway_url == key.gateway_url
                            && existing.seat_id == key.seat_id
                            && existing.mode == key.mode
                    })
                    .cloned()
                    .collect();
                for old_key in superseded_keys {
                    if let Some(old_inst) = guard.remove(&old_key) {
                        to_stop.push(old_inst);
                    }
                }
            }
            if let Some(replaced) = guard.insert(key, instance) {
                to_stop.push(replaced);
            }
            to_stop
        };
        for mut old_inst in evicted {
            old_inst.stop();
        }
        Ok(proxy_url)
    }

    /// Stop and evict a specific managed `sing-box` instance by key.
    pub(crate) fn stop_by_key(&self, key: &SingBoxKey) {
        let removed = {
            let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
            guard.remove(key)
        };
        if let Some(mut inst) = removed {
            inst.stop();
        }
    }

    /// Check whether a previously returned proxy URL still corresponds to a live `sing-box` child.
    /// Automatically evicts and cleans up any dead matching instance.
    pub fn is_proxy_url_alive(&self, proxy_url: &str) -> bool {
        let (alive, dead_instances) = {
            let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
            let mut dead_keys = Vec::new();
            let mut alive = false;
            for (k, inst) in guard.iter_mut() {
                if inst.proxy_url() == proxy_url {
                    if inst.is_alive() {
                        alive = true;
                    } else {
                        dead_keys.push(k.clone());
                    }
                }
            }
            let mut dead_instances = Vec::with_capacity(dead_keys.len());
            for k in dead_keys {
                if let Some(dead) = guard.remove(&k) {
                    dead_instances.push(dead);
                }
            }
            (alive, dead_instances)
        };
        for mut dead in dead_instances {
            dead.stop();
        }
        alive
    }

    /// Number of currently live `sing-box` child instances.
    pub fn active_count(&self) -> usize {
        let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
        let mut count = 0;
        for inst in guard.values_mut() {
            if inst.is_alive() {
                count += 1;
            }
        }
        count
    }

    /// Return metadata for a live `sing-box` local proxy instance if one is running.
    /// Prefers `"dedicated"` tier seats when multiple instances are active.
    pub fn active_proxy_snapshot(&self) -> Option<ActiveSingBoxProxy> {
        let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
        let mut fallback: Option<ActiveSingBoxProxy> = None;
        for inst in guard.values_mut() {
            if !inst.is_alive() {
                continue;
            }
            let snap = ActiveSingBoxProxy {
                proxy_url: inst.proxy_url(),
                region: inst.region.clone(),
                tier: inst.tier.clone(),
            };
            if inst.tier.eq_ignore_ascii_case("dedicated") {
                return Some(snap);
            }
            if fallback.is_none() {
                fallback = Some(snap);
            }
        }
        fallback
    }

    /// Return metadata for a specific live `sing-box` instance matching `proxy_url`.
    pub fn active_proxy_snapshot_for_url(&self, proxy_url: &str) -> Option<ActiveSingBoxProxy> {
        let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
        for inst in guard.values_mut() {
            if inst.proxy_url() == proxy_url && inst.is_alive() {
                return Some(ActiveSingBoxProxy {
                    proxy_url: inst.proxy_url(),
                    region: inst.region.clone(),
                    tier: inst.tier.clone(),
                });
            }
        }
        None
    }

    /// Return paths of active temp config files (useful for diagnostics and tests).
    pub fn active_config_paths(&self) -> Vec<PathBuf> {
        let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
        let mut paths = Vec::new();
        for inst in guard.values_mut() {
            if inst.is_alive() {
                paths.push(inst.config_path.clone());
            }
        }
        paths
    }

    /// Gracefully terminate all managed `sing-box` child processes and wipe their `0600` configs.
    pub fn shutdown(&self) {
        self.generation.fetch_add(1, Ordering::AcqRel);
        let drained: Vec<SingBoxInstance> = {
            let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
            guard.drain().map(|(_, inst)| inst).collect()
        };
        for mut inst in drained {
            inst.stop();
        }
    }
}

impl Drop for SingBoxManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn ensure_private_dir(dir: &Path) -> std::result::Result<(), String> {
    fs::create_dir_all(dir)
        .map_err(|e| format!("无法创建 sing-box 运行目录 {}: {e}", dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
            .map_err(|e| format!("无法设置运行目录权限 {}: {e}", dir.display()))?;
    }
    Ok(())
}

fn write_private_file(path: &Path, bytes: &[u8]) -> std::result::Result<(), String> {
    #[cfg(unix)]
    let mut file = {
        use std::os::unix::fs::OpenOptionsExt;
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(path)
            .map_err(|e| format!("无法创建私密配置文件 {}: {e}", path.display()))?
    };
    #[cfg(not(unix))]
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| format!("无法创建配置文件 {}: {e}", path.display()))?;

    file.write_all(bytes)
        .and_then(|_| file.flush())
        .map_err(|e| {
            let _ = fs::remove_file(path);
            format!("写入 sing-box 配置失败：{e}")
        })?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).map_err(|e| {
            let _ = fs::remove_file(path);
            format!("设置 sing-box 配置权限 0600 失败：{e}")
        })?;
    }

    Ok(())
}

fn create_private_log_file(path: &Path) -> std::result::Result<fs::File, String> {
    #[cfg(unix)]
    let file = {
        use std::os::unix::fs::OpenOptionsExt;
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(path)
            .map_err(|e| format!("无法创建 sing-box 日志文件 {}: {e}", path.display()))?
    };
    #[cfg(not(unix))]
    let file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| format!("无法创建 sing-box 日志文件 {}: {e}", path.display()))?;

    Ok(file)
}

fn pick_listen_port_prefer(preferred: Option<u16>) -> std::result::Result<u16, String> {
    if let Some(port) = preferred.filter(|&p| p != 0) {
        if let Ok(listener) = StdTcpListener::bind(("127.0.0.1", port)) {
            let bound = listener
                .local_addr()
                .map_err(|e| format!("无法获取本地端口：{e}"))?
                .port();
            drop(listener);
            return Ok(bound);
        }
    }
    let listener = StdTcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("无法分配本地空闲端口：{e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("无法获取本地端口：{e}"))?
        .port();
    drop(listener);
    Ok(port)
}

fn pick_listen_port() -> std::result::Result<u16, String> {
    #[cfg(test)]
    {
        pick_listen_port_prefer(None)
    }
    #[cfg(not(test))]
    {
        pick_listen_port_prefer(Some(PREFERRED_LOCAL_PROXY_PORT))
    }
}

fn read_redacted_log_tail(log_path: &Path, secret: &str) -> String {
    let raw = fs::read_to_string(log_path).unwrap_or_default();
    let redacted = if !secret.is_empty() {
        raw.replace(secret, "[REDACTED]")
    } else {
        raw
    };
    let trimmed = redacted.trim();
    if trimmed.is_empty() {
        String::new()
    } else {
        trimmed.chars().take(400).collect()
    }
}

async fn spawn_singbox_instance(
    bin: &Path,
    runtime_dir: &Path,
    profile: &EgressProfile,
    mode: EngineMode,
) -> std::result::Result<SingBoxInstance, String> {
    ensure_private_dir(runtime_dir)?;
    let preferred_port = pick_listen_port()?;
    match spawn_singbox_instance_on_port(bin, runtime_dir, profile, mode, preferred_port).await {
        Ok(inst) => Ok(inst),
        Err(first_err) if preferred_port == PREFERRED_LOCAL_PROXY_PORT => {
            tracing::debug!(
                port = preferred_port,
                error = %first_err,
                "preferred sing-box loopback port failed, retrying with ephemeral port"
            );
            let fallback_port = pick_listen_port_prefer(None)?;
            spawn_singbox_instance_on_port(bin, runtime_dir, profile, mode, fallback_port).await
        }
        Err(err) => Err(err),
    }
}

async fn spawn_singbox_instance_on_port(
    bin: &Path,
    runtime_dir: &Path,
    profile: &EgressProfile,
    mode: EngineMode,
    port: u16,
) -> std::result::Result<SingBoxInstance, String> {
    let id = uuid::Uuid::new_v4().simple().to_string();
    let config_path = runtime_dir.join(format!("modelcat-singbox-{id}.json"));
    let log_path = runtime_dir.join(format!("modelcat-singbox-{id}.log"));
    let pid_path = runtime_dir.join(format!("modelcat-singbox-{id}.pid"));

    let config_json = build_singbox_config(profile, port, mode);
    let config_bytes = serde_json::to_vec_pretty(&config_json)
        .map_err(|e| format!("序列化 sing-box 配置失败：{e}"))?;
    write_private_file(&config_path, &config_bytes)?;

    let stderr_file = match create_private_log_file(&log_path) {
        Ok(f) => f,
        Err(e) => {
            let _ = fs::remove_file(&config_path);
            return Err(e);
        }
    };

    let child = match Command::new(bin)
        .args(["run", "-c"])
        .arg(&config_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::from(stderr_file))
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            let _ = fs::remove_file(&config_path);
            let _ = fs::remove_file(&log_path);
            return Err(format!(
                "启动 sing-box 进程失败（{}）：{e}",
                bin.display()
            ));
        }
    };

    let pid_meta = SingBoxPidMeta {
        pid: child.id(),
        parent_pid: std::process::id(),
        config_path: config_path.to_string_lossy().into_owned(),
    };
    let pid_path_saved = match serde_json::to_vec(&pid_meta)
        .map_err(|e| format!("序列化 sing-box PID 元数据失败：{e}"))
        .and_then(|bytes| write_private_file(&pid_path, &bytes))
    {
        Ok(()) => Some(pid_path),
        Err(err) => {
            tracing::warn!(error = %err, "failed to write sing-box pid sidecar metadata");
            None
        }
    };

    let mut inst = SingBoxInstance {
        child,
        config_path,
        log_path: Some(log_path.clone()),
        pid_path: pid_path_saved,
        listen_port: port,
        mode,
        seat_id: profile.seat_id.clone(),
        region: profile.region.clone(),
        tier: profile.tier.clone(),
    };

    let deadline = Instant::now() + SINGBOX_READY_TIMEOUT;
    loop {
        if let Ok(Some(status)) = inst.child.try_wait() {
            let tail = read_redacted_log_tail(&log_path, &profile.anytls.password);
            inst.stop();
            let detail = if tail.is_empty() {
                format!("sing-box 启动后提前退出（{status}）")
            } else {
                format!("sing-box 启动后提前退出（{status}）：{tail}")
            };
            return Err(detail);
        }

        if TcpStream::connect(("127.0.0.1", port)).await.is_ok() {
            // Confirm our child is still alive briefly after the loopback port accepts connections
            // so a third-party process racing on PREFERRED_LOCAL_PROXY_PORT cannot mask a child bind failure.
            tokio::time::sleep(Duration::from_millis(30)).await;
            if let Ok(Some(status)) = inst.child.try_wait() {
                let tail = read_redacted_log_tail(&log_path, &profile.anytls.password);
                inst.stop();
                let detail = if tail.is_empty() {
                    format!("sing-box 启动后提前退出（{status}）")
                } else {
                    format!("sing-box 启动后提前退出（{status}）：{tail}")
                };
                return Err(detail);
            }
            tracing::info!(
                seat_id = %inst.seat_id,
                region = %inst.region,
                port = inst.listen_port,
                mode = ?inst.mode,
                "embedded sing-box instance ready"
            );
            return Ok(inst);
        }

        if Instant::now() >= deadline {
            let tail = read_redacted_log_tail(&log_path, &profile.anytls.password);
            inst.stop();
            let detail = if tail.is_empty() {
                format!("sing-box 未在 {}s 内就绪（127.0.0.1:{port}）", SINGBOX_READY_TIMEOUT.as_secs())
            } else {
                format!(
                    "sing-box 未在 {}s 内就绪（127.0.0.1:{port}）：{tail}",
                    SINGBOX_READY_TIMEOUT.as_secs()
                )
            };
            return Err(detail);
        }

        tokio::time::sleep(SINGBOX_POLL_INTERVAL).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        extract::Query,
        http::{HeaderMap, StatusCode},
        routing::get,
        Router,
    };
    use std::collections::HashMap as StdHashMap;
    use tokio::net::TcpListener;

    fn sample_profile() -> EgressProfile {
        EgressProfile {
            mode: "anytls".into(),
            seat_id: "es_test_01".into(),
            node_id: "en_kr_01".into(),
            region: "kr".into(),
            ip_type: "isp".into(),
            tier: "dedicated".into(),
            node_status: "online".into(),
            quota_bytes: None,
            bonus_quota_bytes: None,
            used_bytes: None,
            bandwidth_mbps: None,
            expires_at: None,
            seat_status: None,
            provisioned: None,
            anytls: AnyTlsSpec {
                server: "kr-isp.example.net".into(),
                server_port: 8443,
                sni: "sni.example.net".into(),
                username: "seat_es_test_01".into(),
                password: "super-secret-anytls-password-9999".into(),
                insecure: false,
            },
            rules: EgressRules {
                ai_processes: vec![
                    "Claude".into(),
                    "claude".into(),
                    "codex".into(),
                    "Antigravity".into(),
                    "agy".into(),
                    "Cursor".into(),
                ],
                ai_domains: vec![
                    "anthropic.com".into(),
                    "claude.ai".into(),
                    "clau.de".into(),
                    "openai.com".into(),
                    "googleapis.com".into(),
                ],
            },
            fallback_wss_relay: true,
        }
    }

    #[test]
    fn debug_and_redacted_summary_never_leak_secrets() {
        let profile = sample_profile();
        let dbg_profile = format!("{profile:?}");
        assert!(!dbg_profile.contains("super-secret-anytls-password-9999"));
        assert!(dbg_profile.contains("[REDACTED]"));

        let summary_val = profile.redacted_summary();
        let summary = summary_val.to_string();
        assert!(!summary.contains("super-secret-anytls-password-9999"));
        assert!(!summary.contains("sup"));
        assert!(!summary.contains("9999"));
        assert_eq!(summary_val["anytls"]["password_masked"], "[REDACTED]");

        let auth_bearer = EgressAuth::Bearer("sk-top-secret-token-12345".into());
        assert!(!format!("{auth_bearer:?}").contains("sk-top-secret-token-12345"));

        let auth_seller = EgressAuth::SellerNode {
            node_id: "node_42".into(),
            node_secret: "seller-secret-xyz".into(),
        };
        let dbg_seller = format!("{auth_seller:?}");
        assert!(dbg_seller.contains("node_42"));
        assert!(!dbg_seller.contains("seller-secret-xyz"));
    }

    #[test]
    fn build_singbox_config_local_proxy_mode() {
        let profile = sample_profile();
        let cfg = build_singbox_config(&profile, 18443, EngineMode::LocalProxy);

        assert_eq!(cfg["log"]["level"], "warn");
        assert_eq!(cfg["log"]["timestamp"], true);

        let inbounds = cfg["inbounds"].as_array().expect("inbounds array");
        assert_eq!(inbounds.len(), 1);
        assert_eq!(inbounds[0]["type"], "mixed");
        assert_eq!(inbounds[0]["tag"], "mixed-in");
        assert_eq!(inbounds[0]["listen"], "127.0.0.1");
        assert_eq!(inbounds[0]["listen_port"], 18443);

        let outbounds = cfg["outbounds"].as_array().expect("outbounds array");
        assert_eq!(outbounds.len(), 2);
        assert_eq!(outbounds[0]["type"], "anytls");
        assert_eq!(outbounds[0]["tag"], "anytls-out");
        assert_eq!(outbounds[0]["server"], "kr-isp.example.net");
        assert_eq!(outbounds[0]["server_port"], 8443);
        assert_eq!(outbounds[0]["password"], "super-secret-anytls-password-9999");
        assert_eq!(outbounds[0]["tls"]["enabled"], true);
        assert_eq!(outbounds[0]["tls"]["server_name"], "sni.example.net");
        assert_eq!(outbounds[0]["tls"]["insecure"], false);
        assert_eq!(outbounds[1]["type"], "direct");
        assert_eq!(outbounds[1]["tag"], "direct-out");

        // LocalProxy mode enforces AI-domain split routing (fail-closed AI allowlist via
        // anytls-out, non-AI traffic direct via direct-out) for BOTH dedicated and shared tiers.
        assert_eq!(cfg["route"]["final"], "direct-out");
        let rules = cfg["route"]["rules"]
            .as_array()
            .expect("LocalProxy route rules array");
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0]["outbound"], "anytls-out");
        let suffixes: Vec<&str> = rules[0]["domain_suffix"]
            .as_array()
            .expect("domain_suffix array")
            .iter()
            .map(|v| v.as_str().expect("domain string"))
            .collect();
        assert_eq!(
            suffixes,
            vec![
                "anthropic.com",
                "claude.ai",
                "clau.de",
                "openai.com",
                "googleapis.com",
                "challenges.cloudflare.com",
            ]
        );
        assert!(!suffixes.contains(&"registry.npmjs.org"));
        assert!(!suffixes.contains(&"pypi.org"));
        assert!(!suffixes.contains(&"crates.io"));
        assert!(!suffixes.contains(&"example.com"));

        // Shared tier uses the exact same split-routing policy.
        let mut shared_profile = sample_profile();
        shared_profile.tier = "shared".into();
        let shared_cfg = build_singbox_config(&shared_profile, 18445, EngineMode::LocalProxy);
        assert_eq!(shared_cfg["route"]["final"], "direct-out");
        assert_eq!(shared_cfg["route"]["rules"][0]["outbound"], "anytls-out");
        assert_eq!(
            shared_cfg["route"]["rules"][0]["domain_suffix"],
            cfg["route"]["rules"][0]["domain_suffix"]
        );
    }

    #[test]
    fn build_singbox_config_local_proxy_empty_domains_uses_fallback_allowlist_and_normalizes() {
        // 1) Empty / whitespace-only ai_domains activates built-in fallback allowlist (never global anytls-out).
        let mut empty_profile = sample_profile();
        empty_profile.rules.ai_domains = vec!["   ".into(), "".into()];
        let cfg = build_singbox_config(&empty_profile, 18446, EngineMode::LocalProxy);
        assert_eq!(cfg["route"]["final"], "direct-out");
        let rules = cfg["route"]["rules"].as_array().expect("route rules");
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0]["outbound"], "anytls-out");
        let suffixes: Vec<&str> = rules[0]["domain_suffix"]
            .as_array()
            .expect("domain_suffix")
            .iter()
            .map(|v| v.as_str().expect("domain string"))
            .collect();
        assert_eq!(suffixes.len(), DEFAULT_AI_DOMAINS.len());
        for required in [
            "openai.com",
            "anthropic.com",
            "claude.ai",
            "antigravity.google",
            "challenges.cloudflare.com",
            "cursor.com",
            "github.com",
        ] {
            assert!(
                suffixes.contains(&required),
                "fallback allowlist must contain {required}"
            );
        }

        // 2) Normalization trims, lowercases, deduplicates, and always includes challenges.cloudflare.com.
        let mut messy = sample_profile();
        messy.rules.ai_domains = vec![
            " OpenAI.COM ".into(),
            "openai.com".into(),
            "".into(),
            "  Anthropic.Com".into(),
            "ANTIGRAVITY.GOOGLE".into(),
        ];
        assert_eq!(
            effective_ai_domains(&messy),
            vec![
                "openai.com",
                "anthropic.com",
                "antigravity.google",
                "challenges.cloudflare.com",
            ]
        );
    }

    #[test]
    fn build_singbox_config_process_tun_mode() {
        let profile = sample_profile();
        let cfg = build_singbox_config(&profile, 18444, EngineMode::ProcessTun);

        let inbounds = cfg["inbounds"].as_array().expect("inbounds array");
        assert_eq!(inbounds.len(), 2);
        assert_eq!(inbounds[0]["type"], "mixed");
        assert_eq!(inbounds[0]["tag"], "mixed-in");
        assert_eq!(inbounds[0]["listen_port"], 18444);

        assert_eq!(inbounds[1]["type"], "tun");
        assert_eq!(inbounds[1]["tag"], "tun-in");
        assert_eq!(
            inbounds[1]["address"],
            serde_json::json!(["172.19.0.1/30", "fdfe:dcba:9876::1/126"])
        );
        assert_eq!(inbounds[1]["auto_route"], true);
        assert_eq!(inbounds[1]["strict_route"], false);
        assert_eq!(inbounds[1]["stack"], "system");

        // DNS section routes protected AI domains/processes via remote DoH over anytls-out.
        let dns_servers = cfg["dns"]["servers"].as_array().expect("dns servers");
        assert_eq!(dns_servers.len(), 2);
        assert_eq!(dns_servers[0]["type"], "https");
        assert_eq!(dns_servers[0]["tag"], "dns-remote");
        assert_eq!(dns_servers[0]["server"], "1.1.1.1");
        assert_eq!(dns_servers[0]["detour"], "anytls-out");
        assert_eq!(dns_servers[1]["type"], "local");
        assert_eq!(dns_servers[1]["tag"], "dns-local");
        assert_eq!(cfg["dns"]["final"], "dns-local");
        let dns_rules = cfg["dns"]["rules"].as_array().expect("dns rules");
        assert_eq!(dns_rules.len(), 2);
        assert_eq!(dns_rules[0]["server"], "dns-remote");
        assert_eq!(dns_rules[1]["server"], "dns-remote");

        // Route section prevents routing loops, sniffs & hijacks DNS, and routes AI traffic via anytls-out.
        assert_eq!(cfg["route"]["auto_detect_interface"], true);
        assert_eq!(cfg["route"]["default_domain_resolver"], "dns-local");
        assert_eq!(cfg["route"]["final"], "direct-out");
        let rules = cfg["route"]["rules"].as_array().expect("route rules");
        assert_eq!(rules.len(), 5);
        assert_eq!(rules[0], serde_json::json!({"action": "sniff"}));
        assert_eq!(
            rules[1],
            serde_json::json!({"protocol": "dns", "action": "hijack-dns"})
        );
        assert_eq!(rules[2]["inbound"], serde_json::json!(["mixed-in"]));
        assert_eq!(rules[2]["outbound"], "anytls-out");
        assert_eq!(
            rules[3]["process_name"],
            serde_json::json!(["Claude", "claude", "codex", "Antigravity", "agy", "Cursor"])
        );
        assert_eq!(rules[3]["outbound"], "anytls-out");
        assert_eq!(
            rules[4]["domain_suffix"],
            serde_json::json!([
                "anthropic.com",
                "claude.ai",
                "clau.de",
                "openai.com",
                "googleapis.com"
            ])
        );
        assert_eq!(rules[4]["outbound"], "anytls-out");

        // Empirically verify both LocalProxy and ProcessTun configs against real sing-box-trimmed when present.
        let bin = PathBuf::from("/Volumes/Lexar SSD/Dev/modelcat/builds/sing-box-trimmed");
        if bin.is_file() {
            let tmp = std::env::temp_dir().join(format!("mc-sb-check-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&tmp).unwrap();
            for (name, mode, port) in [
                ("local", EngineMode::LocalProxy, 18443),
                ("tun", EngineMode::ProcessTun, 18444),
            ] {
                let path = tmp.join(format!("{name}.json"));
                let generated = build_singbox_config(&profile, port, mode);
                fs::write(&path, serde_json::to_vec_pretty(&generated).unwrap()).unwrap();
                let out = Command::new(&bin)
                    .args(["check", "-c"])
                    .arg(&path)
                    .output()
                    .expect("run sing-box-trimmed check");
                let stdout = String::from_utf8_lossy(&out.stdout);
                let stderr = String::from_utf8_lossy(&out.stderr);
                assert!(
                    out.status.success(),
                    "sing-box check failed for {name}: stdout={stdout:?} stderr={stderr:?}"
                );
                assert!(
                    stdout.trim().is_empty() && stderr.trim().is_empty(),
                    "sing-box check emitted warnings/deprecations for {name}: stdout={stdout:?} stderr={stderr:?}"
                );
            }
            let _ = fs::remove_dir_all(&tmp);
        }
    }

    #[test]
    fn parse_netstat_tun_conflict_detects_global_tun_and_ignores_scoped_or_self() {
        // Real macOS netstat sample with Clash/sing-box TUN on utun1024 + Tailscale scoped utun6.
        let with_clash = r#"
Routing tables

Internet:
Destination        Gateway            Flags               Netif Expire
default            192.168.110.1      UGScg                 en1
default            link#40            UCSIg               utun6
128.0/1            198.18.0.1         UGSc             utun1024
"#;
        let conflict = parse_netstat_tun_conflict(with_clash).expect("should detect utun1024");
        assert!(conflict.contains("utun1024"));
        assert!(!conflict.contains("utun6"));

        // Third-party sing-box/Clash/Hiddify using 172.19.0.1 MUST be detected as a conflict!
        let third_party_172 = r#"
Routing tables

Internet:
Destination        Gateway            Flags               Netif Expire
default            192.168.110.1      UGScg                 en1
default            link#40            UCSIg               utun6
0/1                172.19.0.1         UGSc                utun9
128.0/1            172.19.0.1         UGSc                utun9
"#;
        let conflict_172 =
            parse_netstat_tun_conflict(third_party_172).expect("should detect 172.19.0.1 utun9");
        assert!(conflict_172.contains("utun9"));
        assert!(!conflict_172.contains("utun6"));

        // Interface-scoped (`I` flag) default AND split default routes do NOT hijack global traffic.
        let scoped_only = r#"
Routing tables

Internet:
Destination        Gateway            Flags               Netif Expire
default            192.168.110.1      UGScg                 en1
default            link#40            UCSIg               utun6
0/1                172.19.0.1         UGScI               utun7
128.0/1            172.19.0.1         UGScI               utun7
"#;
        assert_eq!(parse_netstat_tun_conflict(scoped_only), None);

        // Non-scoped global default via utun4 -> conflict.
        let vpn_default = r#"
Destination        Gateway            Flags               Netif Expire
default            10.8.0.1           UGScg               utun4
"#;
        let vpn_conflict = parse_netstat_tun_conflict(vpn_default).expect("should detect utun4");
        assert!(vpn_conflict.contains("utun4"));
    }

    #[tokio::test]
    async fn fetch_egress_profile_classifies_status_before_truncated_body_read() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        for (status_line, expected_kind) in [
            ("HTTP/1.1 503 Service Unavailable", 503u16),
            ("HTTP/1.1 401 Unauthorized", 401u16),
            ("HTTP/1.1 403 Forbidden", 403u16),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let srv = tokio::spawn(async move {
                if let Ok((mut sock, _)) = listener.accept().await {
                    let mut buf = [0u8; 2048];
                    let _ = sock.read(&mut buf).await;
                    // Send headers claiming 512 bytes, write truncated partial JSON, then abruptly close.
                    let raw = format!(
                        "{status_line}\r\nContent-Type: application/json\r\nContent-Length: 512\r\nConnection: close\r\n\r\n{{\"error\":{{\"code\":\"trunc"
                    );
                    let _ = sock.write_all(raw.as_bytes()).await;
                    let _ = sock.shutdown().await;
                }
            });

            let base = format!("http://{addr}");
            let err =
                fetch_egress_profile(&base, &EgressAuth::Bearer("sk-test".into()), None, None)
                    .await
                    .expect_err("truncated 503/401/403 must fail closed");
            match expected_kind {
                503 => {
                    assert!(
                        matches!(err, EgressProfileError::NodeUnavailable { .. }),
                        "truncated 503 must map to NodeUnavailable, got {err:?}"
                    );
                }
                401 => {
                    assert!(
                        matches!(err, EgressProfileError::AuthFailed { status: 401, .. }),
                        "truncated 401 must map to AuthFailed(401), got {err:?}"
                    );
                }
                403 => match err {
                    EgressProfileError::SeatForbidden {
                        status: 403,
                        message,
                        ..
                    } => {
                        assert!(
                            !message.contains('{'),
                            "truncated 403 must never dump raw JSON, got {message:?}"
                        );
                    }
                    other => panic!("truncated 403 must map to SeatForbidden(403), got {other:?}"),
                },
                _ => unreachable!(),
            }
            let _ = srv.await;
        }
    }

    #[tokio::test]
    async fn fetch_egress_profile_handles_all_contract_responses() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let app = Router::new().route(
            "/market/api/egress/profile",
            get(
                |headers: HeaderMap, Query(params): Query<StdHashMap<String, String>>| async move {
                    let ua = headers
                        .get("user-agent")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    if ua != SINGBOX_PROFILE_USER_AGENT {
                        return (
                            StatusCode::BAD_REQUEST,
                            r#"{"error":{"code":"bad_ua","message":"wrong user-agent"}}"#.to_owned(),
                        );
                    }

                    let auth = headers
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    let node_id = headers
                        .get("x-node-id")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");

                    if auth == "Bearer sk-anytls"
                        || (auth == "Bearer node-sec-1" && node_id == "node-1")
                    {
                        let region = params
                            .get("region")
                            .cloned()
                            .unwrap_or_else(|| "kr".to_owned());
                        let seat_id = params
                            .get("seat_id")
                            .cloned()
                            .unwrap_or_else(|| "es_live_1".to_owned());
                        let payload = serde_json::json!({
                            "mode": "anytls",
                            "seat_id": seat_id,
                            "node_id": "en_kr_1",
                            "region": region,
                            "ip_type": "isp",
                            "tier": "dedicated",
                            "node_status": "online",
                            "anytls": {
                                "server": "kr.cat.example",
                                "server_port": 8443,
                                "sni": "kr.cat.example",
                                "username": "seat_es_live_1",
                                "password": "pw_secret_value",
                                "insecure": false
                            },
                            "rules": {
                                "ai_processes": ["Claude", "codex"],
                                "ai_domains": ["claude.ai", "clau.de"]
                            },
                            "fallback_wss_relay": true
                        });
                        (StatusCode::OK, payload.to_string())
                    } else if auth == "Bearer sk-telemetry" {
                        let payload = serde_json::json!({
                            "mode": "anytls",
                            "seat_id": "es_paid_9",
                            "node_id": "en_jp_2",
                            "region": "jp",
                            "ip_type": "residential",
                            "tier": "shared",
                            "node_status": "online",
                            "quota_bytes": 107_374_182_400_i64,
                            "bonus_quota_bytes": 21_474_836_480_i64,
                            "used_bytes": 13_314_398_618_i64,
                            "bandwidth_mbps": 100,
                            "expires_at": "2027-01-08T00:00:00Z",
                            "seat_status": "active",
                            "provisioned": true,
                            "anytls": {
                                "server": "jp.cat.example",
                                "server_port": 8443,
                                "sni": "jp.cat.example",
                                "username": "seat_es_paid_9",
                                "password": "pw_secret_telemetry",
                                "insecure": false
                            },
                            "fallback_wss_relay": false
                        });
                        (StatusCode::OK, payload.to_string())
                    } else if auth == "Bearer sk-wss" {
                        (
                            StatusCode::OK,
                            r#"{"mode":"wss_relay","fallback_wss_relay":true}"#.to_owned(),
                        )
                    } else if auth == "Bearer sk-offline" {
                        (
                            StatusCode::SERVICE_UNAVAILABLE,
                            r#"{"error":{"code":"egress_node_unavailable","message":"assigned kr node is offline"}}"#.to_owned(),
                        )
                    } else if auth == "Bearer sk-quota-exhausted" {
                        (
                            StatusCode::FORBIDDEN,
                            r#"{"error":"流量已用尽，请购买加油包或等待续期","code":"suspended_quota"}"#.to_owned(),
                        )
                    } else if auth == "Bearer sk-old-cat" {
                        (StatusCode::NOT_FOUND, r#"{"error":"not found"}"#.to_owned())
                    } else {
                        (
                            StatusCode::UNAUTHORIZED,
                            r#"{"error":{"code":"unauthorized","message":"invalid key"}}"#.to_owned(),
                        )
                    }
                },
            ),
        );

        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let base = format!("http://{addr}");

        // 1) 200 anytls (Buyer Bearer + region + optional seat_id query param)
        let ok = fetch_egress_profile(
            &base,
            &EgressAuth::Bearer("sk-anytls".into()),
            Some("JP"),
            Some("es_custom_42"),
        )
        .await
        .expect("200 anytls");
        match ok {
            EgressProfileOutcome::AnyTls(p) => {
                assert_eq!(p.seat_id, "es_custom_42");
                assert_eq!(p.region, "jp");
                assert_eq!(p.anytls.server, "kr.cat.example");
                assert_eq!(p.anytls.server_port, 8443);
                assert_eq!(p.rules.ai_domains, vec!["claude.ai", "clau.de"]);
                // Backward compat: older CAT responses omit telemetry fields cleanly.
                assert_eq!(p.quota_bytes, None);
                assert_eq!(p.bonus_quota_bytes, None);
                assert_eq!(p.used_bytes, None);
                assert_eq!(p.bandwidth_mbps, None);
                assert_eq!(p.expires_at, None);
                assert_eq!(p.seat_status, None);
                assert_eq!(p.provisioned, None);
            }
            other => panic!("expected AnyTls, got {other:?}"),
        }

        // 1b) 200 anytls with Phase 1+2 optional telemetry fields populated
        let paid = fetch_egress_profile(&base, &EgressAuth::Bearer("sk-telemetry".into()), None, None)
            .await
            .expect("200 anytls with telemetry");
        match paid {
            EgressProfileOutcome::AnyTls(p) => {
                assert_eq!(p.seat_id, "es_paid_9");
                assert_eq!(p.tier, "shared");
                assert_eq!(p.quota_bytes, Some(107_374_182_400));
                assert_eq!(p.bonus_quota_bytes, Some(21_474_836_480));
                assert_eq!(p.used_bytes, Some(13_314_398_618));
                assert_eq!(p.bandwidth_mbps, Some(100));
                assert_eq!(p.expires_at.as_deref(), Some("2027-01-08T00:00:00Z"));
                assert_eq!(p.seat_status.as_deref(), Some("active"));
                assert_eq!(p.provisioned, Some(true));
                let summary = p.redacted_summary();
                assert_eq!(summary["quota_bytes"], 107_374_182_400_i64);
                assert_eq!(summary["bandwidth_mbps"], 100);
                assert_eq!(summary["anytls"]["password_masked"], "[REDACTED]");
                assert!(!summary.to_string().contains("pw_secret_telemetry"));
            }
            other => panic!("expected AnyTls with telemetry, got {other:?}"),
        }

        // 2) 200 anytls (SellerNode X-Node-ID + Bearer node_secret)
        let seller_ok = fetch_egress_profile(
            &base,
            &EgressAuth::SellerNode {
                node_id: "node-1".into(),
                node_secret: "node-sec-1".into(),
            },
            None,
            None,
        )
        .await
        .expect("seller 200 anytls");
        assert!(matches!(seller_ok, EgressProfileOutcome::AnyTls(_)));

        // 3) 200 wss_relay -> WssRelayFallback
        let wss = fetch_egress_profile(&base, &EgressAuth::Bearer("sk-wss".into()), None, None)
            .await
            .expect("200 wss_relay");
        assert_eq!(wss, EgressProfileOutcome::WssRelayFallback);

        // 4) 404 (older CAT server) -> WssRelayFallback
        let legacy =
            fetch_egress_profile(&base, &EgressAuth::Bearer("sk-old-cat".into()), None, None)
                .await
                .expect("404 fallback");
        assert_eq!(legacy, EgressProfileOutcome::WssRelayFallback);

        // 5) 503 egress_node_unavailable -> STRICT FAIL-CLOSED Err
        let err_503 =
            fetch_egress_profile(&base, &EgressAuth::Bearer("sk-offline".into()), None, None)
                .await
                .expect_err("503 must fail closed");
        match err_503 {
            EgressProfileError::NodeUnavailable { code, message } => {
                assert_eq!(code, "egress_node_unavailable");
                assert!(message.contains("offline"));
            }
            other => panic!("expected NodeUnavailable, got {other:?}"),
        }

        // 6) 401 -> AuthFailed Err
        let err_401 = fetch_egress_profile(&base, &EgressAuth::Bearer("sk-bad".into()), None, None)
            .await
            .expect_err("401 must error");
        assert!(matches!(
            err_401,
            EgressProfileError::AuthFailed { status: 401, .. }
        ));

        // 7) 403 -> SeatForbidden Err (distinct from 401 AuthFailed, preserves exact Chinese message!)
        let err_403 = fetch_egress_profile(
            &base,
            &EgressAuth::Bearer("sk-quota-exhausted".into()),
            None,
            None,
        )
        .await
        .expect_err("403 must fail closed as SeatForbidden");
        match err_403 {
            EgressProfileError::SeatForbidden {
                status,
                code,
                message,
            } => {
                assert_eq!(status, 403);
                assert_eq!(code.as_deref(), Some("suspended_quota"));
                assert_eq!(message, "流量已用尽，请购买加油包或等待续期");
            }
            other => panic!("expected SeatForbidden, got {other:?}"),
        }

        server.abort();
    }

    #[tokio::test]
    async fn fetch_egress_profile_falls_back_to_ipv4_on_connect_error_and_skips_ipv6_literals() {
        use axum::{http::HeaderMap, routing::get, Json, Router};
        use std::net::{IpAddr, Ipv4Addr};

        assert_eq!(PROFILE_CONNECT_TIMEOUT, Duration::from_secs(6));

        // Helper builds IPv4 fallback client for domain hosts only, skipping IPv4 & IPv6 literals.
        let domain_url = reqwest::Url::parse("https://token.opendot.pro/market/api/egress/profile")
            .unwrap();
        let ipv4_url =
            reqwest::Url::parse("http://127.0.0.1:8080/market/api/egress/profile").unwrap();
        let ipv6_url =
            reqwest::Url::parse("http://[::1]:8080/market/api/egress/profile").unwrap();
        assert!(build_egress_profile_ipv4_client(&domain_url).is_some());
        assert!(build_egress_profile_ipv4_client(&ipv4_url).is_none());
        assert!(build_egress_profile_ipv4_client(&ipv6_url).is_none());

        // Bind a closed port (simulating unreachable/blackholed primary path) and a live mock server.
        let closed_listener = StdTcpListener::bind("127.0.0.1:0").unwrap();
        let closed_addr = closed_listener.local_addr().unwrap();
        drop(closed_listener);

        let app = Router::new().route(
            "/market/api/egress/profile",
            get(|headers: HeaderMap| async move {
                assert_eq!(
                    headers.get("authorization").and_then(|v| v.to_str().ok()),
                    Some("Bearer sk-ipv4-fallback")
                );
                assert_eq!(
                    headers.get("cache-control").and_then(|v| v.to_str().ok()),
                    Some("no-cache")
                );
                Json(serde_json::json!({
                    "mode": "wss_relay"
                }))
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let live_addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });

        let primary = reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(2))
            .timeout(Duration::from_secs(5))
            .resolve("egress-ipv4-fallback.test", closed_addr)
            .build()
            .unwrap();
        let ipv4_fallback = reqwest::Client::builder()
            .no_proxy()
            .local_address(Some(IpAddr::V4(Ipv4Addr::UNSPECIFIED)))
            .connect_timeout(Duration::from_secs(2))
            .timeout(Duration::from_secs(5))
            .resolve("egress-ipv4-fallback.test", live_addr)
            .build()
            .unwrap();

        let target_url =
            reqwest::Url::parse("http://egress-ipv4-fallback.test/market/api/egress/profile")
                .unwrap();
        let resp = send_egress_profile_request(
            &target_url,
            &EgressAuth::Bearer("sk-ipv4-fallback".into()),
            true,
            &primary,
            Some(&ipv4_fallback),
        )
        .await
        .expect("connect failure on primary client must recover via IPv4 fallback");
        assert_eq!(resp.status().as_u16(), 200);
        let body: serde_json::Value = resp.json().await.unwrap();
        assert_eq!(body["mode"], "wss_relay");

        // Without IPv4 fallback (or for IPv6 literals), transport failure surfaces directly.
        let err = send_egress_profile_request(
            &target_url,
            &EgressAuth::Bearer("sk-ipv4-fallback".into()),
            false,
            &primary,
            None,
        )
        .await
        .expect_err("without IPv4 fallback, connect failure must error");
        assert!(matches!(err, EgressProfileError::Transport(_)));

        server.abort();
    }

    #[test]
    fn extract_error_fields_handles_flat_nested_top_level_and_never_dumps_raw_json() {
        // 1) Flat string error + top-level code (CAT Phase 1+2 403 payload)
        assert_eq!(
            extract_error_fields(r#"{"error":"流量已用尽","code":"suspended_quota"}"#),
            (Some("suspended_quota".into()), Some("流量已用尽".into()))
        );

        // 2) Nested error object
        assert_eq!(
            extract_error_fields(
                r#"{"error":{"code":"egress_node_unavailable","message":"assigned kr node is offline"}}"#
            ),
            (
                Some("egress_node_unavailable".into()),
                Some("assigned kr node is offline".into())
            )
        );

        // 3) Top-level code + message without error wrapper
        assert_eq!(
            extract_error_fields(r#"{"code":"seat_expired","message":"固定出口已到期，请续费"}"#),
            (Some("seat_expired".into()), Some("固定出口已到期，请续费".into()))
        );

        // 4) Unrecognized valid JSON or truncated JSON NEVER dumps raw JSON to user
        assert_eq!(extract_error_fields(r#"{"ok":false,"detail":123}"#), (None, None));
        assert_eq!(extract_error_fields(r#"{"error":{"code":"trunc"#), (None, None));
        assert_eq!(extract_error_fields(r#""truncated json string"#), (None, None));
        assert_eq!(extract_error_fields("   "), (None, None));

        // 5) Plain-text gateway error preserved cleanly
        assert_eq!(
            extract_error_fields("502 Bad Gateway"),
            (None, Some("502 Bad Gateway".into()))
        );
    }

    #[test]
    fn build_egress_profile_url_supports_region_and_optional_seat_id() {
        let bare = build_egress_profile_url("https://token.opendot.pro", None, None).unwrap();
        assert_eq!(bare.as_str(), "https://token.opendot.pro/market/api/egress/profile");

        let region_only =
            build_egress_profile_url("https://token.opendot.pro", Some("KR"), None).unwrap();
        assert_eq!(
            region_only.as_str(),
            "https://token.opendot.pro/market/api/egress/profile?region=kr"
        );

        let seat_only =
            build_egress_profile_url("https://token.opendot.pro", None, Some("es_seat_99"))
                .unwrap();
        assert_eq!(
            seat_only.as_str(),
            "https://token.opendot.pro/market/api/egress/profile?seat_id=es_seat_99"
        );

        let both = build_egress_profile_url(
            "https://token.opendot.pro",
            Some("jp"),
            Some("es_seat_99"),
        )
        .unwrap();
        assert_eq!(
            both.as_str(),
            "https://token.opendot.pro/market/api/egress/profile?region=jp&seat_id=es_seat_99"
        );

        // Whitespace-only seat_id is treated as absent.
        let blank_seat =
            build_egress_profile_url("https://token.opendot.pro", Some("sg"), Some("   ")).unwrap();
        assert_eq!(
            blank_seat.as_str(),
            "https://token.opendot.pro/market/api/egress/profile?region=sg"
        );

        // Invalid seat_id is rejected cleanly.
        let bad_seat = build_egress_profile_url(
            "https://token.opendot.pro",
            None,
            Some("bad/seat?id=1"),
        );
        assert!(matches!(bad_seat, Err(EgressProfileError::InvalidSeatId(_))));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn singbox_manager_enforces_0600_config_reuses_live_instance_and_cleans_up_on_shutdown() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!("mc-sb-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();

        // Create a tiny mock sing-box executable (Python 3) that parses `-c <cfg>`,
        // binds 127.0.0.1:<listen_port>, and stays alive until killed.
        let mock_bin = tmp.join("mock-sing-box");
        let script = r#"#!/usr/bin/env python3
import json, socket, sys, time
cfg_path = sys.argv[sys.argv.index("-c") + 1]
with open(cfg_path, "r") as f:
    cfg = json.load(f)
port = cfg["inbounds"][0]["listen_port"]
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", port))
s.listen(8)
while True:
    try:
        conn, _ = s.accept()
        conn.close()
    except Exception:
        time.sleep(0.05)
"#;
        fs::write(&mock_bin, script).unwrap();
        fs::set_permissions(&mock_bin, fs::Permissions::from_mode(0o755)).unwrap();

        let runtime_dir = tmp.join("runtime");
        fs::create_dir_all(&runtime_dir).unwrap();
        let stale_cfg = runtime_dir.join("modelcat-singbox-stale.json");
        let stale_log = runtime_dir.join("modelcat-singbox-stale.log");
        fs::write(&stale_cfg, b"{}").unwrap();
        fs::write(&stale_log, b"old").unwrap();

        let manager = SingBoxManager::with_runtime_dir(runtime_dir.clone());
        assert!(!stale_cfg.exists(), "stale config should be swept on init");
        assert!(!stale_log.exists(), "stale log should be swept on init");
        let profile = sample_profile();

        let proxy1 = manager
            .ensure_proxy_with_binary(
                &mock_bin,
                "https://token.opendot.pro",
                &profile,
                EngineMode::LocalProxy,
            )
            .await
            .expect("mock sing-box should start");
        assert!(proxy1.starts_with("http://127.0.0.1:"));
        assert_eq!(manager.active_count(), 1);
        assert!(manager.is_proxy_url_alive(&proxy1));

        // Verify strict 0700 runtime dir and 0600 config file permissions.
        let dir_mode = fs::metadata(&runtime_dir).unwrap().permissions().mode() & 0o777;
        assert_eq!(dir_mode, 0o700, "runtime dir must be 0700");

        let cfg_paths = manager.active_config_paths();
        assert_eq!(cfg_paths.len(), 1);
        let cfg_path = cfg_paths[0].clone();
        let file_mode = fs::metadata(&cfg_path).unwrap().permissions().mode() & 0o777;
        assert_eq!(file_mode, 0o600, "sing-box config must be 0600");

        let pid_path = cfg_path.with_extension("pid");
        assert!(pid_path.exists(), "sing-box pid sidecar must be created on spawn");
        let pid_mode = fs::metadata(&pid_path).unwrap().permissions().mode() & 0o777;
        assert_eq!(pid_mode, 0o600, "sing-box pid sidecar must be 0600");
        let pid_meta: SingBoxPidMeta =
            serde_json::from_str(&fs::read_to_string(&pid_path).unwrap()).unwrap();
        assert_eq!(pid_meta.parent_pid, std::process::id());
        assert_eq!(pid_meta.config_path, cfg_path.to_string_lossy());
        assert!(unix_pid_is_alive(pid_meta.pid));

        // Second call with identical key reuses the exact same instance.
        let proxy2 = manager
            .ensure_proxy_with_binary(
                &mock_bin,
                "https://token.opendot.pro",
                &profile,
                EngineMode::LocalProxy,
            )
            .await
            .expect("should reuse cached instance");
        assert_eq!(proxy1, proxy2);
        assert_eq!(manager.active_count(), 1);

        // Rotating SNI/rules for the same seat_id spawns a new instance and stops the superseded one.
        let mut rotated = profile.clone();
        rotated.anytls.sni = "rotated-sni.example.net".into();
        let proxy3 = manager
            .ensure_proxy_with_binary(
                &mock_bin,
                "https://token.opendot.pro",
                &rotated,
                EngineMode::LocalProxy,
            )
            .await
            .expect("rotated sni should spawn new instance");
        assert_ne!(proxy3, proxy1);
        assert_eq!(manager.active_count(), 1);
        assert!(!manager.is_proxy_url_alive(&proxy1));
        assert!(!cfg_path.exists(), "superseded config must be deleted");
        assert!(!pid_path.exists(), "superseded pid sidecar must be deleted");

        let rotated_cfg_path = manager.active_config_paths()[0].clone();
        let rotated_pid_path = rotated_cfg_path.with_extension("pid");
        assert!(rotated_pid_path.exists(), "rotated pid sidecar must exist");

        // Shutdown terminates child and removes temp config & pid files.
        manager.shutdown();
        assert_eq!(manager.active_count(), 0);
        assert!(
            !rotated_cfg_path.exists(),
            "temp config must be deleted on shutdown"
        );
        assert!(
            !rotated_pid_path.exists(),
            "temp pid sidecar must be deleted on shutdown"
        );

        let _ = fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[test]
    fn reap_orphaned_singbox_processes_reaps_dead_parent_orphan_and_protects_live_or_unrelated() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!("mc-sb-reap-{}", uuid::Uuid::new_v4()));
        let runtime_dir = tmp.join("runtime");
        fs::create_dir_all(&runtime_dir).unwrap();

        // Obtain a guaranteed-dead PID by spawning and immediately waiting on `true`.
        let mut short_lived = Command::new("/usr/bin/true")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn /usr/bin/true");
        let dead_parent_pid = short_lived.id();
        let _ = short_lived.wait();

        // 1) Genuine orphaned mock sing-box whose parent_pid is dead -> MUST be reaped.
        let mock_singbox = tmp.join("mock-sing-box");
        fs::write(&mock_singbox, "#!/usr/bin/env python3\nimport time\ntime.sleep(30)\n").unwrap();
        fs::set_permissions(&mock_singbox, fs::Permissions::from_mode(0o755)).unwrap();
        let orphan_cfg = runtime_dir.join("modelcat-singbox-orphan1.json");
        let orphan_pid_file = runtime_dir.join("modelcat-singbox-orphan1.pid");
        fs::write(&orphan_cfg, b"{}").unwrap();
        let mut orphan_child = Command::new(&mock_singbox)
            .args(["run", "-c"])
            .arg(&orphan_cfg)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn orphan mock sing-box");
        let orphan_pid = orphan_child.id();
        assert!(unix_pid_is_alive(orphan_pid));
        fs::write(
            &orphan_pid_file,
            serde_json::to_vec(&SingBoxPidMeta {
                pid: orphan_pid,
                parent_pid: dead_parent_pid,
                config_path: orphan_cfg.to_string_lossy().into_owned(),
            })
            .unwrap(),
        )
        .unwrap();

        // 2) Unrelated process (PID reuse simulation) with dead parent_pid -> MUST NOT be killed,
        //    but stale .pid metadata must still be removed.
        let mut unrelated_child = Command::new("/bin/sleep")
            .arg("30")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn unrelated sleep");
        let unrelated_pid = unrelated_child.id();
        let unrelated_cfg = runtime_dir.join("modelcat-singbox-reused.json");
        let unrelated_pid_file = runtime_dir.join("modelcat-singbox-reused.pid");
        fs::write(&unrelated_cfg, b"{}").unwrap();
        fs::write(
            &unrelated_pid_file,
            serde_json::to_vec(&SingBoxPidMeta {
                pid: unrelated_pid,
                parent_pid: dead_parent_pid,
                config_path: unrelated_cfg.to_string_lossy().into_owned(),
            })
            .unwrap(),
        )
        .unwrap();

        // 3) Live parent (current process) -> MUST NOT be reaped and its files MUST remain protected.
        let live_cfg = runtime_dir.join("modelcat-singbox-liveparent.json");
        let live_pid_file = runtime_dir.join("modelcat-singbox-liveparent.pid");
        fs::write(&live_cfg, b"{}").unwrap();
        fs::write(
            &live_pid_file,
            serde_json::to_vec(&SingBoxPidMeta {
                pid: unrelated_pid,
                parent_pid: std::process::id(),
                config_path: live_cfg.to_string_lossy().into_owned(),
            })
            .unwrap(),
        )
        .unwrap();

        // Trigger reaping + sweep via SingBoxManager::with_runtime_dir.
        let _manager = SingBoxManager::with_runtime_dir(runtime_dir.clone());

        // Reap zombie status of our test child so kill(pid, 0) reflects real exit.
        let orphan_status = orphan_child.wait().expect("orphan should have been terminated");
        assert!(!orphan_status.success(), "orphan mock sing-box must be terminated");
        assert!(!orphan_pid_file.exists(), "orphan pid file must be removed");
        assert!(!orphan_cfg.exists(), "orphan config file must be swept");

        // Unrelated PID must STILL be alive!
        assert!(
            matches!(unrelated_child.try_wait(), Ok(None)),
            "unrelated PID must never be killed on PID-reuse mismatch"
        );
        assert!(!unrelated_pid_file.exists(), "stale unrelated pid file must be removed");
        assert!(!unrelated_cfg.exists(), "stale unrelated config must be swept");

        // Live-parent metadata and config must remain untouched!
        assert!(live_pid_file.exists(), "live parent pid file must be protected");
        assert!(live_cfg.exists(), "live parent config file must be protected");

        // Clean up unrelated test child and temp dir.
        let _ = unrelated_child.kill();
        let _ = unrelated_child.wait();
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn pick_listen_port_prefers_free_port_and_falls_back_when_occupied() {
        // Claim an ephemeral port, release it to get a known free port, then test both free & occupied cases.
        let probe = StdTcpListener::bind("127.0.0.1:0").expect("bind probe");
        let target_port = probe.local_addr().unwrap().port();

        // While occupied, pick_listen_port_prefer must fall back to a different ephemeral port.
        let fallback = pick_listen_port_prefer(Some(target_port)).expect("fallback port");
        assert_ne!(fallback, 0);
        assert_ne!(
            fallback, target_port,
            "occupied preferred port must fall back to another free loopback port"
        );

        // Once released, pick_listen_port_prefer should select the preferred port.
        drop(probe);
        let chosen = pick_listen_port_prefer(Some(target_port)).expect("preferred port");
        assert_eq!(
            chosen, target_port,
            "unoccupied preferred port should be chosen deterministically"
        );

        // Under #[cfg(test)], pick_listen_port() binds :0 directly so parallel tests never race on 19708.
        let test_port = pick_listen_port().expect("test ephemeral port");
        assert_ne!(test_port, 0);
    }

    #[tokio::test]
    async fn detect_existing_tun_conflict_async_caches_within_ttl_and_times_out_non_blocking() {
        use std::sync::atomic::AtomicUsize;
        use std::sync::Arc;

        let cache: Mutex<Option<TunConflictCacheEntry>> = Mutex::new(None);
        let calls = Arc::new(AtomicUsize::new(0));

        // 1) First call executes probe and caches result.
        let calls1 = Arc::clone(&calls);
        let first = detect_tun_conflict_with(
            &cache,
            Duration::from_secs(15),
            Duration::from_secs(2),
            move || {
                calls1.fetch_add(1, Ordering::SeqCst);
                Some("conflict utun9".to_owned())
            },
        )
        .await;
        assert_eq!(first.as_deref(), Some("conflict utun9"));
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // 2) Second call within TTL hits cache without spawning probe again.
        let calls2 = Arc::clone(&calls);
        let second = detect_tun_conflict_with(
            &cache,
            Duration::from_secs(15),
            Duration::from_secs(2),
            move || {
                calls2.fetch_add(1, Ordering::SeqCst);
                Some("should-not-run".to_owned())
            },
        )
        .await;
        assert_eq!(second.as_deref(), Some("conflict utun9"));
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // 3) Expired TTL refreshes cache via new probe.
        let calls3 = Arc::clone(&calls);
        let refreshed = detect_tun_conflict_with(
            &cache,
            Duration::ZERO,
            Duration::from_secs(2),
            move || {
                calls3.fetch_add(1, Ordering::SeqCst);
                None
            },
        )
        .await;
        assert_eq!(refreshed, None);
        assert_eq!(calls.load(Ordering::SeqCst), 2);

        // 4) Hanging probe times out cleanly without stalling concurrent async tasks.
        let fresh_cache: Mutex<Option<TunConflictCacheEntry>> = Mutex::new(None);
        let started = Instant::now();
        let ticker = tokio::spawn(async {
            tokio::time::sleep(Duration::from_millis(20)).await;
            42_u32
        });
        let timed_out = detect_tun_conflict_with(
            &fresh_cache,
            Duration::from_secs(15),
            Duration::from_millis(80),
            || {
                std::thread::sleep(Duration::from_millis(350));
                Some("late".to_owned())
            },
        )
        .await;
        assert_eq!(timed_out, None);
        assert!(
            started.elapsed() < Duration::from_millis(300),
            "timeout should bound slow probe promptly"
        );
        assert_eq!(ticker.await.expect("concurrent task completes"), 42);
    }

    #[test]
    fn singbox_config_passes_binary_check_when_available() {
        let Some(bin) = find_singbox_binary() else {
            return;
        };
        let profile = EgressProfile {
            mode: "anytls".into(),
            seat_id: "seat-check-1".into(),
            node_id: "node-check-1".into(),
            region: "JP".into(),
            ip_type: "isp".into(),
            tier: "dedicated".into(),
            node_status: "online".into(),
            quota_bytes: None,
            bonus_quota_bytes: None,
            used_bytes: None,
            bandwidth_mbps: None,
            expires_at: None,
            seat_status: None,
            provisioned: Some(true),
            anytls: AnyTlsSpec {
                server: "egress.example.com".into(),
                server_port: 443,
                sni: "egress.example.com".into(),
                username: String::new(),
                password: "check-only-password".into(),
                insecure: false,
            },
            rules: EgressRules {
                ai_processes: vec!["claude".into(), "codex".into()],
                ai_domains: vec!["openai.com".into(), "anthropic.com".into()],
            },
            fallback_wss_relay: false,
        };
        let tmp = std::env::temp_dir().join(format!(
            "modelcat-singbox-check-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&tmp).expect("create temp dir");
        let mut fallback_profile = profile.clone();
        fallback_profile.rules.ai_domains.clear();
        for (label, target_profile, mode) in [
            ("local-proxy", &profile, EngineMode::LocalProxy),
            ("local-proxy-fallback", &fallback_profile, EngineMode::LocalProxy),
            ("process-tun", &profile, EngineMode::ProcessTun),
        ] {
            let cfg_path = tmp.join(format!("{label}.json"));
            let cfg_bytes =
                serde_json::to_vec_pretty(&build_singbox_config(target_profile, 19708, mode))
                    .expect("serialize singbox config");
            fs::write(&cfg_path, cfg_bytes).expect("write config");
            let output = Command::new(&bin)
                .args(["check", "-c"])
                .arg(&cfg_path)
                .stdin(Stdio::null())
                .output()
                .expect("run sing-box check");
            let stdout = String::from_utf8_lossy(&output.stdout);
            let stderr = String::from_utf8_lossy(&output.stderr);
            assert!(
                output.status.success(),
                "sing-box check failed for {label}: stdout={stdout} stderr={stderr}"
            );
            assert!(
                stdout.trim().is_empty() && stderr.trim().is_empty(),
                "sing-box check emitted warnings/deprecations for {label}: stdout={stdout:?} stderr={stderr:?}"
            );
        }
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn package_modelcat_script_bundles_singbox_for_linux() {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let project_root = manifest_dir
            .parent()
            .and_then(|p| p.parent())
            .expect("project root");
        let script = project_root.join("scripts/package-modelcat.ts");
        if !script.is_file() {
            panic!("missing scripts/package-modelcat.ts at {}", script.display());
        }
        let tmp = std::env::temp_dir().join(format!(
            "modelcat-pkg-singbox-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&tmp).expect("create temp dir");
        let dummy_bin = tmp.join("modelcat-dummy");
        let dummy_sb = tmp.join("sing-box");
        let dummy_lic = tmp.join("sing-box-LICENSE.txt");
        let out_dir = tmp.join("out");
        fs::write(&dummy_bin, b"#!/bin/sh\nexit 0\n").unwrap();
        fs::write(&dummy_sb, b"#!/bin/sh\nexit 0\n").unwrap();
        fs::write(&dummy_lic, b"GPL-3.0-or-later\n").unwrap();

        let status = Command::new("node")
            .arg(&script)
            .args(["--binary"])
            .arg(&dummy_bin)
            .args([
                "--target",
                "x86_64-unknown-linux-gnu",
                "--version",
                "0.2.0-test.1",
                "--output",
            ])
            .arg(&out_dir)
            .args(["--singbox"])
            .arg(&dummy_sb)
            .args(["--singbox-license"])
            .arg(&dummy_lic)
            .stdin(Stdio::null())
            .output()
            .expect("run package-modelcat.ts");
        assert!(
            status.status.success(),
            "package-modelcat.ts failed: {}",
            String::from_utf8_lossy(&status.stderr)
        );
        let archive_path = out_dir.join("modelcat-x86_64-unknown-linux-gnu.tar.gz");
        assert!(archive_path.is_file(), "linux archive must be created");

        let file = fs::File::open(&archive_path).expect("open linux archive");
        let decoder = flate2::read::GzDecoder::new(file);
        let mut archive = tar::Archive::new(decoder);
        let mut modes = std::collections::BTreeMap::new();
        for entry in archive.entries().expect("read tar entries") {
            let entry = entry.expect("tar entry");
            let path = entry.path().expect("tar entry path").to_string_lossy().into_owned();
            let mode = entry.header().mode().expect("tar entry mode");
            modes.insert(path, mode);
        }
        assert!(modes.contains_key("modelcat"), "missing modelcat: {modes:?}");
        assert!(
            (modes.get("modelcat").copied().unwrap_or(0) & 0o111) != 0,
            "modelcat must be executable"
        );
        assert!(modes.contains_key("sing-box"), "missing sing-box: {modes:?}");
        assert!(
            (modes.get("sing-box").copied().unwrap_or(0) & 0o111) != 0,
            "sing-box must be executable"
        );
        assert!(
            modes.contains_key("licenses/sing-box-LICENSE.txt"),
            "missing sing-box license: {modes:?}"
        );
        let _ = fs::remove_dir_all(&tmp);
    }
}
