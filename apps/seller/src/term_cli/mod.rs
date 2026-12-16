//! Interactive CLI controller and live PTY attach engine (`modelcat term`).
//!
//! Connects to the locally running ModelCat control API (`127.0.0.1:<port>`) over
//! HTTP + WebSocket so sessions started from Desktop or CLI stay live-synced in
//! both directions (`Shpool` / `VibeTunnel`-style attach & detach via `Ctrl+]`).

mod args;
mod attach;
mod client;
mod commands;
mod format;
mod tty;

#[cfg(test)]
mod tests;

/// `Ctrl+]` (`0x1d`) detaches cleanly without conflicting with `Ctrl+C`, `Ctrl+D`, `Ctrl+Z`, or `Ctrl+B`.
pub const DETACH_BYTE: u8 = 0x1d;
const EMPTY_SESSIONS_HINT: &str =
    "当前没有运行中的终端会话。可用 modelcat term run shell 或 modelcat term run agy 启动。";

pub use args::{parse_state_filter_arg, parse_tool_arg, TermAction, WaitUntilState};
pub use commands::run;
pub use format::{
    effective_agent_state, format_egress, format_relative_age, format_sessions_table,
    format_sessions_table_with_options, format_status, resolve_session_target, short_id,
    shorten_home_dir, tail_lines, tool_label, unique_short_id,
};
pub use tty::{StdinChunk, StdinChunker};
