mod app;
mod cat_relay_auth;
mod ime_trace;

pub use app::App;
pub use ime_trace::{
    sanitize_ime_key_code, ImeTraceEntry, ImeTracePayload, ImeTraceSnapshot, ImeTraceStore,
    IME_TRACE_MAX_ENTRIES,
};

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

pub fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

pub fn data_dir() -> String {
    std::env::var("CHANNEL_NODE_DATA")
        .or_else(|_| std::env::var("MODELCAT_DATA"))
        .unwrap_or_else(|_| {
            let home = home_dir().unwrap_or_else(|| PathBuf::from("."));
            let legacy = home.join(".channel-node");
            (if legacy.exists() {
                legacy
            } else {
                home.join(".modelcat")
            })
            .display()
            .to_string()
        })
}

pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

pub(crate) fn oauth_market_env_allowed() -> bool {
    std::env::var("MODELCAT_ALLOW_OAUTH_MARKET")
        .ok()
        .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true"))
}

/// Return today's local calendar date key (`YYYY-MM-DD`) and local midnight unix timestamp.
pub fn local_date_key_and_midnight() -> (String, i64) {
    use chrono::{Local, TimeZone};
    let now_local = Local::now();
    let date = now_local.date_naive();
    let key = date.format("%Y-%m-%d").to_string();
    let midnight = date
        .and_hms_opt(0, 0, 0)
        .and_then(|ndt| Local.from_local_datetime(&ndt).earliest())
        .map(|dt| dt.timestamp())
        .unwrap_or_else(|| {
            let ts = now();
            ts - ts.rem_euclid(86_400)
        });
    (key, midnight)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UseKind {
    Local,
    CatBuyerSelfFree,
    CatBuyerMarketPaid,
    PrivateSelf,
    PublicMarket,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct LocalRecord {
    pub id: String,
    pub model: String,
    pub status: String,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cache_tokens: i64,
    pub at: i64,
    pub upstream_bytes_in: u64,
    pub upstream_bytes_out: u64,
    pub gw_bytes_in: u64,
    pub gw_bytes_out: u64,
    #[serde(default)]
    pub source_id: Option<String>,
    #[serde(default)]
    pub source_label: Option<String>,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub http_status: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure_at: Option<FailureAt>,
    #[serde(default)]
    pub duration_ms: Option<u64>,
    #[serde(default)]
    pub gateway: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub use_kind: Option<UseKind>,
}

impl LocalRecord {
    /// Total tokens across input, output, and cache (read + write) tokens.
    pub fn total_tokens(&self) -> u64 {
        (self.input_tokens.max(0) as u64)
            .saturating_add(self.output_tokens.max(0) as u64)
            .saturating_add(self.cache_tokens.max(0) as u64)
    }

    /// Resolve effective accounting classification with backward-compatible fallback
    /// from legacy `gateway` boolean for archived records created before `use_kind`.
    pub fn effective_use_kind(&self) -> UseKind {
        self.use_kind.unwrap_or(if self.gateway {
            UseKind::PublicMarket
        } else {
            UseKind::Local
        })
    }

    /// Strictly true ONLY for public market selling (`UseKind::PublicMarket`).
    /// Local calls, CAT platform buyer calls (`CatBuyerSelfFree`/`CatBuyerMarketPaid`),
    /// and private bridge self-use (`PrivateSelf`) NEVER count toward the daily market cap.
    pub fn counts_toward_market_cap(&self) -> bool {
        self.effective_use_kind() == UseKind::PublicMarket
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FailureAt {
    ModelRoute,
    Model,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AntigravityEndpoints {
    pub authorize_url: String,
    pub token_url: String,
    pub control_base: String,
    pub inference_base: String,
}

impl Default for AntigravityEndpoints {
    fn default() -> Self {
        Self {
            authorize_url: "https://accounts.google.com/o/oauth2/v2/auth".into(),
            token_url: "https://oauth2.googleapis.com/token".into(),
            control_base: asale_client_core::antigravity::CONTROL.into(),
            inference_base: asale_client_core::antigravity::INFERENCE.into(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClaudeOAuthEndpoints {
    pub authorize_url: String,
    pub redirect_uri: String,
    pub token_url: String,
    pub api_base: String,
}

impl Default for ClaudeOAuthEndpoints {
    fn default() -> Self {
        Self {
            authorize_url: crate::connections::claude::CLAUDE_OAUTH_AUTHORIZE_URL.into(),
            redirect_uri: crate::connections::claude::CLAUDE_OAUTH_REDIRECT_URI.into(),
            token_url: crate::connections::claude::CLAUDE_OAUTH_TOKEN_URL.into(),
            api_base: crate::connections::claude::CLAUDE_OAUTH_API_BASE.into(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct OAuthFlowEntry {
    pub value: serde_json::Value,
    pub finished_at: Option<i64>,
}

impl OAuthFlowEntry {
    pub fn pending() -> Self {
        Self {
            value: serde_json::json!({"status": "pending"}),
            finished_at: None,
        }
    }

    pub fn completed(value: serde_json::Value, at: i64) -> Self {
        Self {
            value,
            finished_at: Some(at),
        }
    }
}

#[derive(Default, Clone, Serialize)]
pub struct Runtime {
    pub connection: String,
    pub last_error: String,
    pub connected_at: i64,
    pub connecting_since: i64,
    pub retry_at: i64,
    pub active: usize,
    pub gw_bytes_in: u64,
    pub gw_bytes_out: u64,
}
