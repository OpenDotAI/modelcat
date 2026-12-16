use std::fmt;

use serde::{Deserialize, Serialize};

fn default_true() -> bool {
    true
}

pub(super) fn normalize_proxy_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("socks5://") {
        format!("socks5h://{rest}")
    } else {
        trimmed.to_string()
    }
}

pub(super) fn is_off(value: &str) -> bool {
    matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "off" | "none" | "direct"
    )
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum EgressMode {
    /// CAT platform managed zero-MITM relay tunnel.
    CatRelay {
        #[serde(default)]
        gateway_url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        region: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        account_slot: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        auth_key_ref: Option<String>,
    },
    /// Dedicated proxy locked to this account (recommended for Antigravity OAuth).
    DedicatedProxy { proxy_url: String },
    /// Explicitly direct (no proxy; ignores env/OS proxies via `.no_proxy()`).
    Direct,
    /// Inherit workspace `Config.upstream_proxy` (resolved at client build time).
    InheritWorkspace,
}

impl Default for EgressMode {
    fn default() -> Self {
        Self::InheritWorkspace
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccountNetworkPolicy {
    #[serde(flatten)]
    pub mode: EgressMode,
    /// When true (default), any missing/invalid/unreachable proxy FAILS CLOSED.
    /// NEVER falls back to direct/host network.
    #[serde(default = "default_true")]
    pub strict_egress_lock: bool,
    /// Optional IP echo endpoint for `POST /api/connections/:id/test`
    /// (default: none unless configured or passed in test).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ip_probe_url: Option<String>,
}

impl Default for AccountNetworkPolicy {
    fn default() -> Self {
        Self {
            mode: EgressMode::InheritWorkspace,
            strict_egress_lock: true,
            ip_probe_url: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EgressError {
    ProxyRequiredButMissing,
    InvalidProxyUrl(String),
    CatRelayAuthMissing,
    CatRelayBridgeFailed(String),
    ClientBuildFailed(String),
}

impl fmt::Display for EgressError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ProxyRequiredButMissing => {
                write!(f, "请填写自定义代理地址")
            }
            Self::InvalidProxyUrl(reason) => write!(f, "代理地址无效：{reason}"),
            Self::CatRelayAuthMissing => {
                write!(
                    f,
                    "尚未配置全局 CAT API Key，请前往设置配置，或先将节点绑定到同一 CAT 网关"
                )
            }
            Self::CatRelayBridgeFailed(reason) => {
                write!(f, "固定出口启动失败：{reason}")
            }
            Self::ClientBuildFailed(reason) => write!(f, "无法建立网络连接：{reason}"),
        }
    }
}

impl std::error::Error for EgressError {}
