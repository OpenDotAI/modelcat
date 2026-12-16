//! CAT Platform Managed Zero-MITM Relay Bridge.
//!
//! Spawns cached loopback HTTP proxy listeners (`127.0.0.1:0`) that bridge
//! local `CONNECT <host>:<port>` (HTTPS / TLS — zero MITM) and plain HTTP
//! proxy requests over authenticated WebSockets to a CAT gateway:
//!
//!   `wss://<gateway>/market/relay/tunnel?target=<host:port>[&account=<slot>][&region=<region>]`
//!
//! Security & anti-ban invariants:
//! - Strict fail-closed: if the CAT gateway returns `401`, `403`, `502`, `503`,
//!   or is unreachable, the bridge returns the corresponding HTTP error (`403`,
//!   `502`, or `503`) and closes the socket. It NEVER falls back to direct
//!   network or ambient `HTTPS_PROXY` environment variables.
//! - Direct CAT dial: `tokio-tungstenite::connect_async` dials TCP+TLS directly
//!   without consulting `HTTP_PROXY`/`HTTPS_PROXY`, so it can never recursively
//!   proxy through itself.

use std::time::Duration;

mod bridge;
mod manager;
mod regions;

#[cfg(test)]
mod tests_bridge;
#[cfg(test)]
mod tests_manager;

pub use manager::CatRelayManager;
pub(crate) use regions::sanitize_egress_user_error;
pub use regions::{
    build_tunnel_ws_url, cat_relay_key_ref, fetch_live_regions, is_valid_cat_relay_key_ref,
    mask_api_key, normalize_region, normalize_seat_id, region_label, validate_gateway_url,
    RelayRegionInfo, RelayRegionsResult,
};

pub const DEFAULT_CAT_GATEWAY_URL: &str = "https://token.opendot.pro";
pub const CAT_RELAY_KEY_PREFIX: &str = "cat_relay_key.";
pub const CAT_RELAY_GLOBAL_KEY_REF: &str = "cat_relay.global_key";
pub const CAT_RELAY_GLOBAL_KEY_ORIGIN_REF: &str = "cat_relay.global_key_origin";
pub const MODELCAT_USER_AGENT: &str = "ModelCat/0.2.0";

pub(super) const MAX_HEAD_BYTES: usize = 16 * 1024;
pub(super) const HEAD_READ_TIMEOUT: Duration = Duration::from_secs(10);
pub(super) const CAT_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
pub(super) const CAT_REGIONS_CONNECT_TIMEOUT: Duration = Duration::from_secs(6);
pub(super) const CAT_REGIONS_TIMEOUT: Duration = Duration::from_secs(8);
pub(super) const HALF_CLOSE_DRAIN_TIMEOUT: Duration = Duration::from_secs(5);
pub(super) const PROFILE_CACHE_TTL: Duration = Duration::from_secs(60);

/// Typed error returned by detailed proxy resolution so HTTP endpoints can preserve
/// structured fail-closed seat-policy (`403`) vs node-offline (`503`) vs auth (`401`) errors.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EnsureProxyError {
    SeatForbidden {
        code: Option<String>,
        message: String,
    },
    NodeUnavailable {
        code: String,
        message: String,
    },
    AuthFailed {
        status: u16,
        message: String,
    },
    Other(String),
}

impl EnsureProxyError {
    pub fn into_user_message(self) -> String {
        match self {
            // Preserve CAT's exact seat-policy message verbatim (never prefix with API key auth error).
            Self::SeatForbidden { message, .. } => message,
            Self::NodeUnavailable { code, message } => {
                format!("CAT 专属出口节点离线（{code}）：{message}")
            }
            Self::AuthFailed { status, message } => {
                format!("CAT 出口配置鉴权失败（HTTP {status}）：{message}")
            }
            Self::Other(msg) => msg,
        }
    }
}

#[derive(Clone)]
pub(super) struct BridgeConfig {
    pub(super) gateway_url: String,
    pub(super) token: String,
    pub(super) region: Option<String>,
    pub(super) account_slot: Option<String>,
}

/// Snapshot of an active local CAT egress proxy listener (either embedded `sing-box` or local relay bridge).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ActiveLocalProxy {
    pub proxy_url: String,
    pub region: Option<String>,
    pub tier: Option<String>,
}
