//! Built-in multi-tab interactive PTY terminal manager (`portable-pty`).
//!
//! Spawns isolated interactive shells and managed ModelCat CLI sessions
//! (`codex`, `claude`, `agy`) backed by real pseudo-terminals, maintaining a
//! 512 KiB ring-buffer scrollback per session so switching views or reconnecting
//! WebSockets immediately replays full terminal history.
//!
//! Security & hygiene invariants:
//! - Strictly local loopback access; WebSocket upgrades verify loopback /
//!   Tauri `Origin`, loopback `Host` (no reverse-proxy forwarding), and either
//!   `Authorization: Bearer <control_token>` or a short-lived single-use ticket
//!   bound to the target session ID.
//! - Managed CLI executables MUST resolve to an absolute executable file in
//!   trusted `PATH` directories (never relative to `cwd`, preventing untrusted
//!   project repositories from shadowing `codex`/`claude`/`agy`).
//! - Reuses `agy_launcher` launch-plan builders verbatim so CLI env/argv never
//!   drifts from external terminal launches.
//! - Never logs API keys or secret env values.
//! - Explicit proxy fail-closed: requesting `proxy_enabled = true` without an
//!   active local proxy URL is rejected with a clear error (never silently
//!   spawns without proxy).
//! - Always sets `NO_PROXY=127.0.0.1,localhost,::1` when proxy is enabled so
//!   local ModelCat gateway calls never loop back through the proxy.
//! - Terminates child process groups (`SIGHUP` -> `SIGTERM` -> `SIGKILL`)
//!   independently of the writer lock and reaps every child cleanly on
//!   `delete_session`, `shutdown_all`, and `Drop`.


mod ansi;
pub mod artifacts;
mod manager;
mod mode_state;
mod proxy;
mod pty_command;
#[cfg_attr(not(test), allow(dead_code))]
mod scrollback;
mod session;
mod state_detect;
pub(crate) mod stream_align;
mod tool_indicators;
mod types;
pub(crate) mod vt_screen;

#[cfg(test)]
mod tests_agent_state;
#[cfg(test)]
mod tests_core;

pub use ansi::strip_ansi_to_plain_text;
pub use artifacts::{
    extract_session_artifacts_from_term, SessionArtifactRecord, DEFAULT_ARTIFACT_MAX_ITEMS,
    DEFAULT_ARTIFACT_SCAN_LOGICAL_LINES,
};
pub use manager::{clamp_cols, clamp_rows, EmbeddedTerminalManager};
#[cfg(test)]
use mode_state::TerminalModeState;
pub use proxy::{build_proxy_status, is_allowed_terminal_ws_origin, is_loopback_request_headers};
pub use pty_command::{resolve_pty_command, CliToolStatus};
pub(crate) use pty_command::{detect_cli_tools, detect_codex_supports_no_daemon};
#[cfg(test)]
use pty_command::resolve_pty_command_with_path;
pub use session::{
    RedrawNudgePlan, TerminalResync, TerminalSession, TerminalSubscription, REDRAW_NUDGE_DELAY,
};
pub use state_detect::{
    is_active_working_line, is_blocked_prompt, is_differential_timer_tick_line,
    is_midline_differential_timer_fragment, sanitize_preview_line,
};
pub use stream_align::{StreamBoundaryState, StreamResyncAligner};
pub use types::{
    CreateTerminalSpec, LaunchTargetOverride, ResolvedPtyCommand, TerminalError, TerminalEvent,
    TerminalProxyStatus, TerminalSessionSummary, TerminalStatus, TerminalToolKind, DEFAULT_COLS,
    DEFAULT_ROWS, MAX_TERMINAL_SESSIONS, SCROLLBACK_CAPACITY_BYTES,
};
pub use vt_screen::SERVER_VT_SCROLLBACK_LINES;
