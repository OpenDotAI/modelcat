//! Embedded `sing-box` (`anytls`) Egress Engine.
//!
//! Fetches structured egress profiles from CAT (`/market/api/egress/profile`),
//! locates the trimmed `sing-box` binary, generates v1.12/v1.13 JSON configs
//! (for both `LocalProxy` and `ProcessTun` modes), detects conflicting system
//! TUN routes on macOS, and manages child process lifecycles with strict
//! `0600` config permissions and automatic cleanup on shutdown / drop.


use std::fmt;
use std::time::Duration;

use serde::{Deserialize, Serialize};

mod config;
mod manager;
mod profile;

#[cfg(test)]
mod tests_manager;
#[cfg(test)]
mod tests_profile;

pub use config::{
    build_singbox_config, detect_existing_tun_conflict, detect_existing_tun_conflict_async,
    effective_ai_domains, find_singbox_binary, parse_netstat_tun_conflict,
};
pub(crate) use manager::SingBoxKey;
pub use manager::{ActiveSingBoxProxy, SingBoxInstance, SingBoxManager};
pub use profile::{
    build_egress_profile_url, fetch_egress_profile, fetch_egress_profile_with_options,
};

pub const SINGBOX_PROFILE_USER_AGENT: &str = "ModelCat/0.2";
/// Preferred stable loopback port for the local anti-ban proxy (`http://127.0.0.1:19708`).
/// Falls back to an ephemeral port (`:0`) if occupied (and always uses `:0` under `#[cfg(test)]`).
pub const PREFERRED_LOCAL_PROXY_PORT: u16 = 19708;
pub(super) const PROFILE_CONNECT_TIMEOUT: Duration = Duration::from_secs(6);
pub(super) const PROFILE_FETCH_TIMEOUT: Duration = Duration::from_secs(10);
pub(super) const TUN_CONFLICT_CACHE_TTL: Duration = Duration::from_secs(15);
pub(super) const TUN_CONFLICT_PROBE_TIMEOUT: Duration = Duration::from_secs(2);
pub(super) const SINGBOX_READY_TIMEOUT: Duration = Duration::from_secs(5);
pub(super) const SINGBOX_POLL_INTERVAL: Duration = Duration::from_millis(50);
pub(super) const SINGBOX_TERM_GRACE: Duration = Duration::from_millis(500);
pub(super) const SINGBOX_ORPHAN_TERM_GRACE: Duration = Duration::from_millis(300);
pub(super) const SINGBOX_TERM_POLL: Duration = Duration::from_millis(20);
#[cfg(debug_assertions)]
pub(super) const FALLBACK_DEV_SINGBOX_PATH: &str = "/Volumes/Lexar SSD/Dev/modelcat/builds/sing-box-trimmed";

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
