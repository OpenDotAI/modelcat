use std::collections::BTreeMap;
use std::fmt;
use std::path::PathBuf;
use std::time::Duration;

use serde::{Deserialize, Serialize};

pub const MAX_TERMINAL_SESSIONS: usize = 16;
pub const SCROLLBACK_CAPACITY_BYTES: usize = 512 * 1024;
pub(super) const BROADCAST_CAPACITY: usize = 2048;
pub(super) const WS_TICKET_TTL: Duration = Duration::from_secs(30);
pub(super) const MAX_PENDING_TICKETS: usize = 128;
pub const DEFAULT_COLS: u16 = 120;
pub const DEFAULT_ROWS: u16 = 36;
pub const REDRAW_NUDGE_DELAY: Duration = Duration::from_millis(60);
pub(super) const REDRAW_NUDGE_COOLDOWN: Duration = Duration::from_millis(500);
pub(super) const REDRAW_NUDGE_STATE_SUPPRESS_MS: i64 = 900;
pub(super) const NO_PROXY_LOOPBACK: &str = "127.0.0.1,localhost,::1";
pub(super) const KILL_GRACE_TIMEOUT: Duration = Duration::from_millis(180);

pub(super) const PROXY_ENV_KEYS: [&str; 6] = [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
];

pub(super) const NO_PROXY_ENV_KEYS: [&str; 2] = ["NO_PROXY", "no_proxy"];

#[cfg(unix)]
extern "C" {
    pub(super) fn kill(pid: std::ffi::c_int, sig: std::ffi::c_int) -> std::ffi::c_int;
}
#[cfg(unix)]
pub(super) const SIGTERM: std::ffi::c_int = 15;
#[cfg(unix)]
pub(super) const SIGKILL: std::ffi::c_int = 9;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TerminalToolKind {
    Codex,
    Claude,
    Agy,
    Shell,
}

impl TerminalToolKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Claude => "claude",
            Self::Agy => "agy",
            Self::Shell => "shell",
        }
    }

    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Codex => "Codex",
            Self::Claude => "Claude Code",
            Self::Agy => "Antigravity",
            Self::Shell => "Shell",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TerminalStatus {
    Running,
    Exited(Option<i32>),
}

#[derive(Clone, Debug)]
pub enum TerminalEvent {
    Output(Vec<u8>),
    Exit(Option<i32>),
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalProxyStatus {
    pub available: bool,
    #[serde(default)]
    pub running: bool,
    #[serde(default)]
    pub starting: bool,
    pub proxy_url: Option<String>,
    pub region: Option<String>,
    pub tier: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub egress_reason: Option<String>,
    pub note: String,
}

fn default_agent_state() -> String {
    "idle".to_owned()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TerminalSessionSummary {
    pub id: String,
    pub title: String,
    pub tool_kind: TerminalToolKind,
    pub cwd: String,
    pub model_id: Option<String>,
    #[serde(default)]
    pub cross_pool_auto: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned_canonical_id: Option<String>,
    #[serde(default)]
    pub skip_permissions: bool,
    pub created_at: String,
    pub status: String,
    #[serde(default = "default_agent_state")]
    pub agent_state: String,
    pub exit_code: Option<i32>,
    pub proxy_enabled: bool,
    pub proxy_url: Option<String>,
    pub proxy_tier: Option<String>,
    pub proxy_region: Option<String>,
    pub last_output_at: String,
    pub unread_since: Option<String>,
    #[serde(default)]
    pub last_line: Option<String>,
    #[serde(default)]
    pub kitty_keyboard_active: bool,
    #[serde(default)]
    pub cols: u16,
    #[serde(default)]
    pub rows: u16,
}

#[derive(Clone, Debug)]
pub struct LaunchTargetOverride {
    pub base_url: String,
    pub model: Option<String>,
    pub auto_split_scope: bool,
    pub force_pin_claude_helpers: bool,
}

#[derive(Clone, Debug)]
pub struct CreateTerminalSpec {
    pub tool_kind: TerminalToolKind,
    pub cwd: PathBuf,
    pub title: Option<String>,
    pub model_id: Option<String>,
    pub cross_pool_auto: bool,
    pub pinned_canonical_id: Option<String>,
    pub launch_override: Option<LaunchTargetOverride>,
    pub skip_permissions: bool,
    pub extra_args: Vec<String>,
    pub cols: u16,
    pub rows: u16,
    pub proxy_enabled: bool,
    pub proxy_url: Option<String>,
    pub proxy_tier: Option<String>,
    pub proxy_region: Option<String>,
    pub base_url: String,
    pub api_key: String,
}

#[derive(Debug)]
pub enum TerminalError {
    TooManySessions(usize),
    InvalidInput(String),
    ProxyUnavailable(String),
    NotFound(String),
    SpawnFailed(String),
    Io(String),
}

impl fmt::Display for TerminalError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TooManySessions(limit) => {
                write!(f, "内置终端会话数量已达上限（最多 {limit} 个），请先关闭闲置标签页")
            }
            Self::InvalidInput(msg)
            | Self::ProxyUnavailable(msg)
            | Self::NotFound(msg)
            | Self::SpawnFailed(msg)
            | Self::Io(msg) => f.write_str(msg),
        }
    }
}

impl std::error::Error for TerminalError {}

/// Resolved PTY process launch specification (pure & unit-testable without spawning).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolvedPtyCommand {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env_set: BTreeMap<String, String>,
    pub env_remove: Vec<String>,
}
