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

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::fmt;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::broadcast;
use uuid::Uuid;

pub const MAX_TERMINAL_SESSIONS: usize = 16;
pub const SCROLLBACK_CAPACITY_BYTES: usize = 512 * 1024;
const BROADCAST_CAPACITY: usize = 2048;
const WS_TICKET_TTL: Duration = Duration::from_secs(30);
const MAX_PENDING_TICKETS: usize = 128;
pub const DEFAULT_COLS: u16 = 120;
pub const DEFAULT_ROWS: u16 = 36;
const NO_PROXY_LOOPBACK: &str = "127.0.0.1,localhost,::1";
const KILL_GRACE_TIMEOUT: Duration = Duration::from_millis(180);

const PROXY_ENV_KEYS: [&str; 6] = [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
];

const NO_PROXY_ENV_KEYS: [&str; 2] = ["NO_PROXY", "no_proxy"];

#[cfg(unix)]
extern "C" {
    fn kill(pid: std::ffi::c_int, sig: std::ffi::c_int) -> std::ffi::c_int;
}
#[cfg(unix)]
const SIGTERM: std::ffi::c_int = 15;
#[cfg(unix)]
const SIGKILL: std::ffi::c_int = 9;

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

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum ModeParseState {
    #[default]
    Ground,
    Esc,
    EscIntermediate,
    Csi {
        overflowed: bool,
    },
    Osc {
        esc_seen: bool,
    },
    StString {
        esc_seen: bool,
    },
}

const MAX_KITTY_KEYBOARD_STACK: usize = 16;
const MAX_MODE_CSI_PARAMS: usize = 128;

/// Streaming-safe tracker for active terminal DEC private modes, Kitty keyboard
/// protocol stack, and xterm `modifyOtherKeys`, so WS reconnect / Lagged resync
/// can synthesize a compact mode preamble even after boot sequences are evicted
/// from the scrollback ring buffer.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct TerminalModeState {
    parse_state: ModeParseState,
    csi_params: Vec<u8>,
    alt_screen: bool,
    app_cursor: bool,
    mouse_mode: Option<u16>,
    focus_events: bool,
    sgr_mouse: bool,
    bracketed_paste: bool,
    modify_other_keys: Option<u8>,
    kitty_stack: Vec<u16>,
    kitty_query_seen: bool,
}

impl TerminalModeState {
    pub(crate) fn reset_modes(&mut self) {
        self.alt_screen = false;
        self.app_cursor = false;
        self.mouse_mode = None;
        self.focus_events = false;
        self.sgr_mouse = false;
        self.bracketed_paste = false;
        self.modify_other_keys = None;
        self.kitty_stack.clear();
        self.kitty_query_seen = false;
    }

    pub(crate) fn feed(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.parse_state = match self.parse_state {
                ModeParseState::Ground => {
                    if b == 0x1b {
                        ModeParseState::Esc
                    } else {
                        ModeParseState::Ground
                    }
                }
                ModeParseState::Esc => match b {
                    b'[' => {
                        self.csi_params.clear();
                        ModeParseState::Csi { overflowed: false }
                    }
                    b']' => ModeParseState::Osc { esc_seen: false },
                    b'P' | b'_' | b'^' | b'X' => ModeParseState::StString { esc_seen: false },
                    b'c' => {
                        // RIS (Full Reset) clears all tracked terminal modes.
                        self.reset_modes();
                        ModeParseState::Ground
                    }
                    0x20..=0x2f => ModeParseState::EscIntermediate,
                    0x1b => ModeParseState::Esc,
                    _ => ModeParseState::Ground,
                },
                ModeParseState::EscIntermediate => match b {
                    0x20..=0x2f => ModeParseState::EscIntermediate,
                    0x1b => ModeParseState::Esc,
                    _ => ModeParseState::Ground,
                },
                ModeParseState::Csi { overflowed } => match b {
                    0x20..=0x3f => {
                        if overflowed || self.csi_params.len() >= MAX_MODE_CSI_PARAMS {
                            ModeParseState::Csi { overflowed: true }
                        } else {
                            self.csi_params.push(b);
                            ModeParseState::Csi { overflowed: false }
                        }
                    }
                    0x40..=0x7e => {
                        if !overflowed {
                            self.apply_csi(b);
                        }
                        self.csi_params.clear();
                        ModeParseState::Ground
                    }
                    0x1b => {
                        self.csi_params.clear();
                        ModeParseState::Esc
                    }
                    0x18 | 0x1a => {
                        self.csi_params.clear();
                        ModeParseState::Ground
                    }
                    0x00..=0x1f => ModeParseState::Csi { overflowed },
                    _ => {
                        self.csi_params.clear();
                        ModeParseState::Ground
                    }
                },
                ModeParseState::Osc { esc_seen } => {
                    if esc_seen {
                        match b {
                            b'\\' => ModeParseState::Ground,
                            b'[' => {
                                self.csi_params.clear();
                                ModeParseState::Csi { overflowed: false }
                            }
                            0x1b => ModeParseState::Osc { esc_seen: true },
                            _ => ModeParseState::Ground,
                        }
                    } else {
                        match b {
                            0x07 | 0x18 | 0x1a => ModeParseState::Ground,
                            0x1b => ModeParseState::Osc { esc_seen: true },
                            _ => ModeParseState::Osc { esc_seen: false },
                        }
                    }
                }
                ModeParseState::StString { esc_seen } => {
                    if esc_seen {
                        match b {
                            b'\\' => ModeParseState::Ground,
                            b'[' => {
                                self.csi_params.clear();
                                ModeParseState::Csi { overflowed: false }
                            }
                            0x1b => ModeParseState::StString { esc_seen: true },
                            _ => ModeParseState::Ground,
                        }
                    } else {
                        match b {
                            0x07 | 0x18 | 0x1a => ModeParseState::Ground,
                            0x1b => ModeParseState::StString { esc_seen: true },
                            _ => ModeParseState::StString { esc_seen: false },
                        }
                    }
                }
            };
        }
    }

    fn apply_csi(&mut self, final_byte: u8) {
        let Ok(raw) = std::str::from_utf8(&self.csi_params) else {
            return;
        };
        match final_byte {
            b'h' | b'l' => {
                let Some(rest) = raw.strip_prefix('?') else {
                    return;
                };
                if !rest.bytes().all(|b| b.is_ascii_digit() || b == b';') {
                    return;
                }
                let enable = final_byte == b'h';
                for part in rest.split(';') {
                    if part.is_empty() {
                        continue;
                    }
                    let Ok(code) = part.parse::<u16>() else {
                        continue;
                    };
                    match code {
                        1 => self.app_cursor = enable,
                        1000 | 1002 | 1003 => {
                            if enable {
                                self.mouse_mode = Some(code);
                            } else if self.mouse_mode == Some(code) {
                                self.mouse_mode = None;
                            }
                        }
                        1004 => self.focus_events = enable,
                        1006 => self.sgr_mouse = enable,
                        47 | 1047 | 1049 => self.alt_screen = enable,
                        2004 => self.bracketed_paste = enable,
                        _ => {}
                    }
                }
            }
            b'u' => {
                if raw == "?" {
                    self.kitty_query_seen = true;
                } else if let Some(rest) = raw.strip_prefix('>') {
                    let flags = if rest.is_empty() {
                        Some(0u16)
                    } else {
                        rest.parse::<u16>().ok()
                    };
                    if let Some(flags) = flags {
                        if self.kitty_stack.len() >= MAX_KITTY_KEYBOARD_STACK {
                            self.kitty_stack.remove(0);
                        }
                        self.kitty_stack.push(flags);
                    }
                } else if let Some(rest) = raw.strip_prefix('<') {
                    let count = if rest.is_empty() {
                        Some(1usize)
                    } else {
                        rest.parse::<usize>().ok().map(|n| n.max(1))
                    };
                    if let Some(count) = count {
                        let new_len = self.kitty_stack.len().saturating_sub(count);
                        self.kitty_stack.truncate(new_len);
                        if self.kitty_flags() == 0 && self.modify_other_keys.is_none() {
                            self.kitty_query_seen = false;
                        }
                    }
                } else if let Some(rest) = raw.strip_prefix('=') {
                    let mut parts = rest.split(';');
                    let Some(flags_str) = parts.next() else {
                        return;
                    };
                    let mode_str = parts.next();
                    if parts.next().is_some() {
                        return;
                    }
                    let flags = if flags_str.is_empty() {
                        0u16
                    } else {
                        let Ok(v) = flags_str.parse::<u16>() else {
                            return;
                        };
                        v
                    };
                    let mode = match mode_str {
                        None | Some("") => 1u16,
                        Some(s) => {
                            let Ok(v) = s.parse::<u16>() else {
                                return;
                            };
                            v
                        }
                    };
                    let cur = self.kitty_flags();
                    let next = match mode {
                        1 => flags,
                        2 => cur | flags,
                        3 => cur & !flags,
                        _ => return,
                    };
                    if let Some(top) = self.kitty_stack.last_mut() {
                        *top = next;
                    } else if next != 0 {
                        self.kitty_stack.push(next);
                    }
                    if self.kitty_flags() == 0 && self.modify_other_keys.is_none() {
                        self.kitty_query_seen = false;
                    }
                }
            }
            b'm' => {
                let Some(rest) = raw.strip_prefix('>') else {
                    return;
                };
                let mut parts = rest.split(';');
                if parts.next() != Some("4") {
                    return;
                }
                let level = match (parts.next(), parts.next()) {
                    (None, None) => Some(0u8),
                    (Some(""), None) => Some(0u8),
                    (Some(n_str), None) => n_str.parse::<u8>().ok(),
                    _ => None,
                };
                if let Some(n) = level {
                    if n == 0 {
                        self.modify_other_keys = None;
                        if self.kitty_flags() == 0 {
                            self.kitty_query_seen = false;
                        }
                    } else {
                        self.modify_other_keys = Some(n);
                    }
                }
            }
            _ => {}
        }
    }

    pub(crate) fn kitty_flags(&self) -> u16 {
        self.kitty_stack.last().copied().unwrap_or(0)
    }

    pub(crate) fn kitty_keyboard_active(&self) -> bool {
        self.kitty_flags() > 0
            || self.modify_other_keys.is_some_and(|n| n > 0)
            || self.kitty_query_seen
    }

    /// Emit compact ANSI enable sequences for all currently active modes in safe order.
    pub(crate) fn mode_preamble(&self) -> Vec<u8> {
        let mut out = Vec::new();
        if self.alt_screen {
            out.extend_from_slice(b"\x1b[?1049h");
        }
        if self.app_cursor {
            out.extend_from_slice(b"\x1b[?1h");
        }
        if let Some(mouse) = self.mouse_mode {
            out.extend_from_slice(format!("\x1b[?{mouse}h").as_bytes());
        }
        if self.focus_events {
            out.extend_from_slice(b"\x1b[?1004h");
        }
        if self.sgr_mouse {
            out.extend_from_slice(b"\x1b[?1006h");
        }
        if self.bracketed_paste {
            out.extend_from_slice(b"\x1b[?2004h");
        }
        if let Some(level) = self.modify_other_keys.filter(|&n| n > 0) {
            out.extend_from_slice(format!("\x1b[>4;{level}m").as_bytes());
        }
        let kitty = self.kitty_flags();
        if kitty > 0 {
            out.extend_from_slice(format!("\x1b[>{kitty}u").as_bytes());
        }
        out
    }
}

/// Fixed-capacity byte ring buffer for terminal scrollback replay.
struct ScrollbackBuffer {
    buf: VecDeque<u8>,
    capacity: usize,
    truncated: bool,
    modes: TerminalModeState,
}

/// Returns the byte length of an orphaned leading CSI escape tail (e.g.
/// `;2;101;123;131m`, `[38;2;101;123;131m`, `?2026h`) when scrollback truncation
/// slices through the middle of an ANSI CSI sequence (`ESC [ <params> <interm> <final>`).
fn orphaned_csi_tail_len(bytes: &[u8]) -> usize {
    if bytes.is_empty() {
        return 0;
    }
    let mut i = 0usize;
    if bytes[i] == b'[' {
        i += 1;
    }
    let param_start = i;
    while i < bytes.len() && (0x30..=0x3F).contains(&bytes[i]) {
        i += 1;
    }
    if i == param_start {
        return 0;
    }
    while i < bytes.len() && (0x20..=0x2F).contains(&bytes[i]) {
        i += 1;
    }
    if i < bytes.len() && (0x40..=0x7E).contains(&bytes[i]) {
        i + 1
    } else {
        0
    }
}

impl ScrollbackBuffer {
    fn new(capacity: usize) -> Self {
        Self {
            buf: VecDeque::with_capacity(capacity.min(16 * 1024)),
            capacity,
            truncated: false,
            modes: TerminalModeState::default(),
        }
    }

    fn push(&mut self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        self.modes.feed(bytes);
        if self.capacity == 0 {
            return;
        }
        if bytes.len() >= self.capacity {
            if bytes.len() > self.capacity || !self.buf.is_empty() {
                self.truncated = true;
            }
            self.buf.clear();
            let tail = &bytes[bytes.len() - self.capacity..];
            self.buf.extend(tail);
            return;
        }
        let excess = (self.buf.len() + bytes.len()).saturating_sub(self.capacity);
        if excess > 0 {
            self.buf.drain(..excess);
            self.truncated = true;
        }
        self.buf.extend(bytes);
    }

    /// Snapshot scrollback bytes, trimming up to 3 leading UTF-8 continuation bytes
    /// so replay never begins in the middle of a multi-byte character. When the ring
    /// buffer has dropped leading bytes (`truncated == true`), also advance past any
    /// truncated leading line or orphaned ANSI CSI/escape fragment so xterm.js never
    /// renders garbled escape tails like `;2;101;123;131m`.
    fn snapshot(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.buf.len());
        let (a, b) = self.buf.as_slices();
        out.extend_from_slice(a);
        out.extend_from_slice(b);
        let mut skip = 0usize;
        while skip < 3 && skip < out.len() && (out[skip] & 0xC0) == 0x80 {
            skip += 1;
        }
        if skip > 0 {
            out.drain(..skip);
        }
        if self.truncated && !out.is_empty() {
            const MAX_LEADING_SCAN: usize = 512;
            let scan_end = out.len().min(MAX_LEADING_SCAN);
            if let Some(nl_pos) = out[..scan_end].iter().position(|&b| b == b'\n') {
                if nl_pos + 1 < out.len() {
                    out.drain(..=nl_pos);
                } else {
                    let csi_skip = orphaned_csi_tail_len(&out);
                    if csi_skip > 0 {
                        out.drain(..csi_skip);
                    }
                }
            } else {
                let csi_skip = orphaned_csi_tail_len(&out);
                if csi_skip > 0 {
                    out.drain(..csi_skip);
                } else if out[0] != 0x1b {
                    if let Some(esc_pos) = out[..scan_end].iter().position(|&b| b == 0x1b) {
                        out.drain(..esc_pos);
                    }
                }
            }
        }
        out
    }

    /// Snapshot scrollback bytes, prepending active terminal mode preamble ONLY
    /// when the ring buffer has truncated leading bytes (`self.truncated == true`).
    /// When not truncated, the full boot/mode sequence is already verbatim in `snap`
    /// at its original position (so pre-TUI normal-buffer output stays in the normal
    /// buffer rather than being replayed into the alternate screen).
    fn snapshot_with_modes(&self) -> Vec<u8> {
        let snap = self.snapshot();
        if !self.truncated {
            return snap;
        }
        let preamble = self.modes.mode_preamble();
        if preamble.is_empty() {
            return snap;
        }
        let mut out = Vec::with_capacity(preamble.len() + snap.len());
        out.extend_from_slice(&preamble);
        out.extend_from_slice(&snap);
        out
    }
}

const LAST_LINE_MAX_CHARS: usize = 120;
const ROLLING_TAIL_MAX_CHARS: usize = 512;
const RECENT_TAIL_LINE_LIMIT: usize = 6;
const BLOCKED_SETTLE_MS: i64 = 350;
const WORKING_SETTLE_MS: i64 = 3500;
const ACTIVE_WORKING_STALL_TIMEOUT_MS: i64 = 120_000;
const WORKING_SPLIT_FRAME_COALESCE_MS: i64 = 100;
const AI_OUTPUT_BURST_VISIBLE_BYTES: usize = 32;
const POST_INPUT_ECHO_GUARD_MS: i64 = 50;

#[derive(Clone, Debug)]
enum AnsiParseState {
    Ground,
    Esc,
    EscIntermediate,
    Csi { params: String },
    Osc { buf: String, esc_seen: bool, len: usize },
    StString { esc_seen: bool, len: usize },
}

impl Default for AnsiParseState {
    fn default() -> Self {
        Self::Ground
    }
}

fn is_attention_osc_payload(osc: &str) -> bool {
    let trimmed = osc.trim_start();
    // OSC 9 (iTerm2 / Ghostty / ConEmu notification), excluding ConEmu progress reset `9;4;0`.
    if let Some(rest) = trimmed.strip_prefix("9;") {
        return !rest.starts_with("4;0") && !rest.trim().is_empty();
    }
    // OSC 777 (`777;notify;<title>;<body>` desktop terminal notification).
    if let Some(rest) = trimmed.strip_prefix("777;") {
        return !rest.trim().is_empty();
    }
    false
}

fn is_box_border_char(ch: char) -> bool {
    matches!(
        ch,
        '─' | '━'
            | '═'
            | '╌'
            | '╍'
            | '┄'
            | '┅'
            | '┈'
            | '┉'
            | '╭'
            | '╮'
            | '╯'
            | '╰'
            | '┌'
            | '┐'
            | '└'
            | '┘'
            | '├'
            | '┤'
            | '┬'
            | '┴'
            | '┼'
            | '│'
            | '┃'
            | '║'
            | '▀'
            | '▄'
            | '█'
            | '▌'
            | '▐'
            | '░'
            | '▒'
            | '▓'
    )
}

/// Clean a single visible terminal line by stripping control chars, outer TUI box borders,
/// collapsing internal whitespace runs, and truncating safely on a UTF-8 char boundary.
pub fn sanitize_preview_line(raw: &str) -> Option<String> {
    let trimmed_outer = raw
        .trim_matches(|ch: char| ch.is_whitespace() || ch.is_control() || matches!(ch, '│' | '┃' | '║'));
    if trimmed_outer.is_empty() {
        return None;
    }
    if trimmed_outer
        .chars()
        .all(|ch| ch.is_whitespace() || ch.is_control() || is_box_border_char(ch))
    {
        return None;
    }

    let mut collapsed = String::with_capacity(trimmed_outer.len().min(256));
    let mut prev_space = false;
    for ch in trimmed_outer.chars() {
        if ch.is_control() {
            continue;
        }
        if ch.is_whitespace() {
            if !prev_space && !collapsed.is_empty() {
                collapsed.push(' ');
                prev_space = true;
            }
        } else {
            collapsed.push(ch);
            prev_space = false;
        }
    }
    let clean = collapsed.trim();
    if clean.is_empty() {
        return None;
    }
    let char_count = clean.chars().count();
    if char_count <= LAST_LINE_MAX_CHARS {
        Some(clean.to_owned())
    } else {
        let mut truncated: String = clean.chars().take(LAST_LINE_MAX_CHARS - 1).collect();
        truncated.push('…');
        Some(truncated)
    }
}

/// Case-insensitive semantic matcher for interactive approval / input prompts.
pub fn is_blocked_prompt(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_lowercase();
    // Note: `"esc to cancel"` is intentionally excluded here because `agy` / `claude` / `codex`
    // display it as the active-working interrupt hint while generating or running tools; real
    // interactive confirmation dialogs carry explicit approval cues (`[y/n]`, `enter to confirm`,
    // `allow `, `approve`, `请确认`, etc.).
    const PATTERNS: &[&str] = &[
        "[y/n]",
        "(y/n)",
        "(yes/no)",
        "[yes/no]",
        "allow ",
        "do you want to",
        "would you like to",
        "proceed?",
        "continue?",
        "press enter",
        "enter to confirm",
        "yes, allow",
        "password:",
        "passphrase",
    ];
    if PATTERNS.iter().any(|pat| lower.contains(pat)) {
        return true;
    }
    // Match "approve" (e.g. "Please approve", "Approve?") without matching past-tense "approved".
    for (idx, _) in lower.match_indices("approve") {
        let rest = &lower[idx + "approve".len()..];
        if !rest.starts_with('d') {
            return true;
        }
    }
    // Match "确认" (e.g. "是否确认", "请确认") without matching past-tense "已确认".
    for (idx, _) in lower.match_indices("确认") {
        let before = &lower[..idx];
        if !before.ends_with('已') {
            return true;
        }
    }
    false
}

fn is_braille_or_wheel_spinner(ch: char) -> bool {
    matches!(
        ch,
        '⠋' | '⠙'
            | '⠹'
            | '⠸'
            | '⠼'
            | '⠴'
            | '⠦'
            | '⠧'
            | '⠇'
            | '⠏'
            | '⣾'
            | '⣽'
            | '⣻'
            | '⢿'
            | '⡿'
            | '⣟'
            | '⣯'
            | '⣷'
            | '◐'
            | '◓'
            | '◑'
            | '◒'
    )
}

fn is_leading_status_decor(ch: char) -> bool {
    ch.is_whitespace()
        || is_braille_or_wheel_spinner(ch)
        || matches!(
            ch,
            '⋮' | '✶'
                | '✳'
                | '✢'
                | '✽'
                | '✻'
                | '●'
                | '○'
                | '◉'
                | '◎'
                | '•'
                | '·'
                | '▸'
                | '▹'
                | '▶'
                | '›'
                | '»'
                | '⏳'
                | '⚙'
                | '⚡'
                | '🔄'
                | '*'
                | '-'
        )
}

fn is_duration_token(tok: &str) -> bool {
    if tok.is_empty() || !tok.is_ascii() {
        return false;
    }
    if tok.contains(':') {
        let parts: Vec<&str> = tok.split(':').collect();
        return (parts.len() == 2 || parts.len() == 3)
            && parts
                .iter()
                .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
            && parts.last().is_some_and(|p| p.len() == 2);
    }
    let bytes = tok.as_bytes();
    let mut i = 0;
    let mut segments = 0usize;
    let mut has_seconds = false;
    let mut last_unit_rank = 0u8;
    while i < bytes.len() {
        let num_start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == num_start {
            return false;
        }
        let mut has_dot = false;
        if i < bytes.len() && bytes[i] == b'.' {
            has_dot = true;
            i += 1;
            let frac_start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i == frac_start {
                return false;
            }
        }
        if i >= bytes.len() {
            return false;
        }
        let rank = match bytes[i] {
            b'h' if !has_dot => 1,
            b'm' if !has_dot => 2,
            b's' => {
                has_seconds = true;
                3
            }
            _ => return false,
        };
        if rank <= last_unit_rank {
            return false;
        }
        last_unit_rank = rank;
        segments += 1;
        i += 1;
    }
    has_seconds || segments >= 2
}

fn has_elapsed_timer(lower: &str) -> bool {
    lower
        .split(|c: char| {
            c.is_whitespace() || matches!(c, '(' | ')' | '[' | ']' | '·' | '•' | '|' | ',' | ';')
        })
        .any(is_duration_token)
}

fn has_active_cancel_hint(lower: &str) -> bool {
    const HINTS: &[&str] = &[
        "esc to cancel",
        "esc to interrupt",
        "ctrl+c to interrupt",
        "ctrl-c to interrupt",
        "ctrl+c to cancel",
        "ctrl-c to cancel",
    ];
    let char_len = lower.chars().count();
    for pat in HINTS {
        for (idx, _) in lower.match_indices(pat) {
            let before_ok = lower[..idx]
                .chars()
                .next_back()
                .is_none_or(|c| !c.is_alphanumeric());
            if !before_ok {
                continue;
            }
            let after = lower[idx + pat.len()..].trim_start();
            let after_ok = after.is_empty()
                || after.starts_with(|c: char| {
                    matches!(c, ')' | ']' | '·' | '•' | '|' | '/' | ',' | '—' | '–' | '-')
                })
                || (after == "." && char_len <= 36);
            if after_ok {
                return true;
            }
        }
    }
    false
}

fn starts_with_word(s: &str, prefix: &str) -> bool {
    s.strip_prefix(prefix)
        .is_some_and(|rest| rest.chars().next().is_none_or(|c| !c.is_alphanumeric()))
}

/// Case-insensitive matcher for active agent/subagent progress lines in `agy` / `claude` / `codex`
/// TUIs (e.g. `Generating · 8m27s`, `Running command...`, `esc to cancel`, `1 subagent running`,
/// Braille spinners) while avoiding false positives on normal completed prose such as
/// `"Thought for 31.6s"` or `"I finished generating the report."`.
pub fn is_active_working_line(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return false;
    }
    let char_len = trimmed.chars().count();
    if char_len > LAST_LINE_MAX_CHARS || is_blocked_prompt(trimmed) {
        return false;
    }
    // Active Braille / quarter-circle spinner prefix on a short status line.
    if trimmed
        .chars()
        .next()
        .is_some_and(is_braille_or_wheel_spinner)
    {
        let after = trimmed.trim_start_matches(|c: char| {
            is_braille_or_wheel_spinner(c) || c.is_whitespace()
        });
        if !after.is_empty() {
            return true;
        }
    }

    let lower = trimmed.to_lowercase();
    if has_active_cancel_hint(&lower) {
        return true;
    }
    if char_len > 100 {
        return false;
    }

    let body = lower.trim_start_matches(is_leading_status_decor);
    if body.is_empty() {
        return false;
    }

    // Active subagent status lines (e.g. `1 subagent running`, `2 subagents running · 3m12s`,
    // `Subagent working...`, `Waiting for subagent`), excluding completed summaries.
    if body.contains("subagent") {
        const SUBAGENT_DONE_WORDS: &[&str] = &[
            "finished",
            "completed",
            "done",
            "stopped",
            "failed",
            "exited",
            "cancelled",
            "canceled",
        ];
        if !SUBAGENT_DONE_WORDS.iter().any(|w| body.contains(w))
            && (body.contains("subagent running")
                || body.contains("subagents running")
                || body.contains("subagent active")
                || body.contains("subagents active")
                || body.contains("subagent working")
                || body.contains("subagents working")
                || body.starts_with("waiting for ")
                || body.contains("...")
                || body.contains('…')
                || has_elapsed_timer(body))
        {
            return true;
        }
    }

    // Active progress headers (must start with a present-participle progress verb AND carry a
    // live-progress cue such as `...`, `…`, `·`, `•`, or an elapsed timer).
    const ACTIVE_VERBS: &[&str] = &[
        "generating",
        "running command",
        "running tool",
        "running",
        "thinking",
        "reasoning",
        "working",
        "streaming",
        "compacting",
        "waiting for",
        "executing",
        "analyzing",
        "searching",
        "reading",
        "editing",
    ];
    let has_progress_cue = body.contains("...")
        || body.contains('…')
        || body.contains('·')
        || body.contains('•')
        || has_elapsed_timer(body);
    has_progress_cue && ACTIVE_VERBS.iter().any(|verb| starts_with_word(body, verb))
}

/// Detect TUI footer / input-chrome lines that frequently render below an active working
/// spinner or `esc to cancel` hint (e.g. `Gemini 4 Neon · medium   ~/proj`, `>`, `? for shortcuts`)
/// without matching substantive completed prose.
fn is_tui_footer_or_chrome_line(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return true;
    }
    if matches!(trimmed, ">" | "❯" | "›" | "»" | "$" | "%") {
        return true;
    }
    let lower = trimmed.to_lowercase();
    if let Some(after_prompt) = lower
        .strip_prefix("> ")
        .or_else(|| lower.strip_prefix("❯ "))
        .or_else(|| lower.strip_prefix("› "))
    {
        let ap = after_prompt.trim();
        if ap.is_empty()
            || ap.starts_with("type ")
            || ap.starts_with("ask ")
            || ap.starts_with("send ")
            || ap.starts_with("enter ")
            || ap.starts_with("try ")
            || ap.starts_with("describe ")
            || ap.starts_with("message")
        {
            return true;
        }
    }
    const SHORTCUT_HINTS: &[&str] = &[
        "? for shortcuts",
        "shift+tab",
        "ctrl+",
        "ctrl-",
        "alt+",
        "cmd+",
        "tab to ",
        "enter to send",
        "enter to submit",
    ];
    if SHORTCUT_HINTS.iter().any(|pat| lower.contains(pat)) {
        return true;
    }
    if trimmed.ends_with('.') || trimmed.ends_with('!') || trimmed.ends_with('?') {
        return false;
    }
    if trimmed.starts_with("~/") || (trimmed.starts_with('/') && !trimmed.contains("  ")) {
        return true;
    }
    const COMPLETION_STARTERS: &[&str] = &[
        "done",
        "finished",
        "completed",
        "fixed",
        "all ",
        "passed",
        "failed",
        "error",
        "thought for",
        "worked for",
    ];
    if (trimmed.contains(" · ") || trimmed.contains(" | "))
        && !COMPLETION_STARTERS
            .iter()
            .any(|prefix| lower.starts_with(prefix))
    {
        return true;
    }
    const STATUS_BAR_MARKERS: &[&str] = &[
        "% context",
        "% left",
        "tokens",
        "bypass permissions",
        "auto-accept",
        "plan mode",
        "yolo",
    ];
    STATUS_BAR_MARKERS.iter().any(|pat| lower.contains(pat))
}

/// Scan the bottom of a visible line window (`<= RECENT_TAIL_LINE_LIMIT` lines) to determine
/// whether an active working indicator is currently live (possibly sitting 1–4 lines above
/// TUI footer chrome), stopping as soon as substantive non-working output supersedes it.
fn tail_has_active_working_indicator(lines: &[String]) -> bool {
    for line in lines.iter().rev().take(RECENT_TAIL_LINE_LIMIT) {
        if is_active_working_line(line) {
            return true;
        }
        if !is_tui_footer_or_chrome_line(line) {
            return false;
        }
    }
    false
}

/// Detect automated terminal emulator protocol replies (`xterm.js` FocusIn/FocusOut,
/// Cursor Position Report, Device Attributes, SGR mouse tracking, OSC color replies)
/// so non-user protocol traffic never clears `blocked` or auto-acknowledges `done`.
fn is_terminal_protocol_report(data: &[u8]) -> bool {
    if data.is_empty() || data[0] != 0x1b {
        return false;
    }
    if data == b"\x1b[I" || data == b"\x1b[O" || data == b"\x1b[0n" {
        return true;
    }
    if let Some(csi) = data.strip_prefix(b"\x1b[") {
        let Some((&final_byte, body)) = csi.split_last() else {
            return false;
        };
        // SGR mouse report: `\x1b[<btn;x;yM` or `m`
        if matches!(final_byte, b'M' | b'm') && body.first() == Some(&b'<') {
            return body[1..]
                .iter()
                .all(|b| b.is_ascii_digit() || *b == b';');
        }
        // Cursor Position Report (`\x1b[row;colR`), DA (`\x1b[?...c` / `\x1b[>...c`), DECRPM (`\x1b[?...$y`)
        if matches!(final_byte, b'R' | b'c') && !body.is_empty() {
            return body
                .iter()
                .all(|b| b.is_ascii_digit() || matches!(*b, b';' | b'?' | b'>'));
        }
        if final_byte == b'y' && body.ends_with(b"$") {
            return body[..body.len() - 1]
                .iter()
                .all(|b| b.is_ascii_digit() || matches!(*b, b';' | b'?'));
        }
    }
    if let Some(osc) = data.strip_prefix(b"\x1b]") {
        let terminated = osc.ends_with(b"\x07") || osc.ends_with(b"\x1b\\");
        if terminated
            && (osc.starts_with(b"4;")
                || osc.starts_with(b"10;")
                || osc.starts_with(b"11;")
                || osc.starts_with(b"12;"))
        {
            return true;
        }
    }
    false
}

/// Stateful streaming PTY output stripper that extracts clean visible lines,
/// maintains a ~512-char rolling tail, and detects terminal attention bells
/// (outside-OSC BEL `\x07`, OSC 9, OSC 777).
#[derive(Default)]
struct PtyOutputTracker {
    utf8_pending: Vec<u8>,
    state: AnsiParseState,
    completed_lines: VecDeque<String>,
    completed_chars: usize,
    current_line: String,
    cr_pending: bool,
    last_cup_row: Option<u16>,
}

struct ChunkScanOutcome {
    attention_bell: bool,
    visible_bytes: usize,
    last_line: Option<String>,
    chunk_lines: Vec<String>,
    recent_lines: Vec<String>,
    had_erase: bool,
}

impl PtyOutputTracker {
    fn feed(&mut self, bytes: &[u8]) -> ChunkScanOutcome {
        let mut bell = false;
        let mut visible_bytes = 0usize;
        let mut chunk_lines = Vec::new();
        let mut current_line_touched = false;
        let mut had_erase = false;
        if bytes.is_empty() {
            return ChunkScanOutcome {
                attention_bell: false,
                visible_bytes: 0,
                last_line: self.extract_last_line(),
                chunk_lines,
                recent_lines: self.recent_visible_lines(RECENT_TAIL_LINE_LIMIT),
                had_erase: false,
            };
        }

        self.utf8_pending.extend_from_slice(bytes);
        let mut decoded = String::new();
        loop {
            if self.utf8_pending.is_empty() {
                break;
            }
            match std::str::from_utf8(&self.utf8_pending) {
                Ok(valid) => {
                    decoded.push_str(valid);
                    self.utf8_pending.clear();
                    break;
                }
                Err(err) => {
                    let valid_up_to = err.valid_up_to();
                    if valid_up_to > 0 {
                        if let Ok(valid) = std::str::from_utf8(&self.utf8_pending[..valid_up_to]) {
                            decoded.push_str(valid);
                        }
                        self.utf8_pending.drain(..valid_up_to);
                    }
                    match err.error_len() {
                        None => break,
                        Some(bad_len) => {
                            self.utf8_pending.drain(..bad_len);
                        }
                    }
                }
            }
        }

        for ch in decoded.chars() {
            let state = std::mem::take(&mut self.state);
            self.state = match state {
                AnsiParseState::Ground => match ch {
                    '\x1b' => AnsiParseState::Esc,
                    '\x07' => {
                        bell = true;
                        AnsiParseState::Ground
                    }
                    '\r' => {
                        self.cr_pending = true;
                        AnsiParseState::Ground
                    }
                    '\n' => {
                        self.cr_pending = false;
                        self.last_cup_row = None;
                        if let Some(clean) = self.commit_current_line() {
                            chunk_lines.push(clean);
                        }
                        current_line_touched = false;
                        visible_bytes += 1;
                        AnsiParseState::Ground
                    }
                    '\x08' => {
                        if !self.cr_pending && self.current_line.pop().is_some() {
                            current_line_touched = true;
                        }
                        AnsiParseState::Ground
                    }
                    '\t' => {
                        if self.cr_pending {
                            self.current_line.clear();
                            self.cr_pending = false;
                        }
                        self.current_line.push(' ');
                        current_line_touched = true;
                        visible_bytes += 1;
                        AnsiParseState::Ground
                    }
                    c if c.is_control() => AnsiParseState::Ground,
                    c => {
                        if self.cr_pending {
                            self.current_line.clear();
                            self.cr_pending = false;
                        }
                        self.push_current_char(c);
                        current_line_touched = true;
                        if !c.is_whitespace() {
                            visible_bytes += c.len_utf8();
                        }
                        AnsiParseState::Ground
                    }
                },
                AnsiParseState::Esc => match ch {
                    '[' => AnsiParseState::Csi {
                        params: String::new(),
                    },
                    ']' => AnsiParseState::Osc {
                        buf: String::new(),
                        esc_seen: false,
                        len: 0,
                    },
                    'P' | '_' | '^' | 'X' => AnsiParseState::StString {
                        esc_seen: false,
                        len: 0,
                    },
                    c if ('\x20'..='\x2f').contains(&c) => AnsiParseState::EscIntermediate,
                    _ => AnsiParseState::Ground,
                },
                AnsiParseState::EscIntermediate => {
                    if ('\x20'..='\x2f').contains(&ch) {
                        AnsiParseState::EscIntermediate
                    } else {
                        AnsiParseState::Ground
                    }
                }
                AnsiParseState::Csi { mut params } => {
                    if ('\x20'..='\x3f').contains(&ch) {
                        if params.len() < 128 {
                            params.push(ch);
                        }
                        AnsiParseState::Csi { params }
                    } else if ('\x40'..='\x7e').contains(&ch) {
                        self.handle_csi_final(
                            ch,
                            &params,
                            &mut chunk_lines,
                            &mut current_line_touched,
                            &mut had_erase,
                        );
                        AnsiParseState::Ground
                    } else if ch == '\x1b' {
                        AnsiParseState::Esc
                    } else {
                        AnsiParseState::Ground
                    }
                }
                AnsiParseState::Osc {
                    mut buf,
                    esc_seen,
                    len,
                } => {
                    if esc_seen {
                        if ch == '\\' {
                            if is_attention_osc_payload(&buf) {
                                bell = true;
                            }
                            AnsiParseState::Ground
                        } else if ch == '[' {
                            AnsiParseState::Csi {
                                params: String::new(),
                            }
                        } else {
                            AnsiParseState::Ground
                        }
                    } else if ch == '\x07' || ch == '\u{009c}' {
                        if is_attention_osc_payload(&buf) {
                            bell = true;
                        }
                        AnsiParseState::Ground
                    } else if ch == '\x1b' {
                        AnsiParseState::Osc {
                            buf,
                            esc_seen: true,
                            len,
                        }
                    } else if len >= 2 * 1024 * 1024 {
                        AnsiParseState::Ground
                    } else {
                        if buf.len() < 256 && !ch.is_control() {
                            buf.push(ch);
                        }
                        AnsiParseState::Osc {
                            buf,
                            esc_seen: false,
                            len: len + ch.len_utf8(),
                        }
                    }
                }
                AnsiParseState::StString { esc_seen, len } => {
                    if (esc_seen && ch == '\\')
                        || ch == '\x07'
                        || ch == '\u{009c}'
                        || len >= 2 * 1024 * 1024
                    {
                        AnsiParseState::Ground
                    } else if ch == '\x1b' {
                        AnsiParseState::StString {
                            esc_seen: true,
                            len,
                        }
                    } else {
                        AnsiParseState::StString {
                            esc_seen: false,
                            len: len + ch.len_utf8(),
                        }
                    }
                }
            };
        }

        if current_line_touched {
            if let Some(cur) = sanitize_preview_line(&self.current_line) {
                chunk_lines.push(cur);
            }
        }

        ChunkScanOutcome {
            attention_bell: bell,
            visible_bytes,
            last_line: self.extract_last_line(),
            chunk_lines,
            recent_lines: self.recent_visible_lines(RECENT_TAIL_LINE_LIMIT),
            had_erase,
        }
    }

    fn push_current_char(&mut self, ch: char) {
        self.current_line.push(ch);
        if self.current_line.len() > 1024 {
            let keep: String = self
                .current_line
                .chars()
                .rev()
                .take(256)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            self.current_line = keep;
        }
    }

    fn handle_csi_final(
        &mut self,
        final_ch: char,
        params: &str,
        chunk_lines: &mut Vec<String>,
        current_line_touched: &mut bool,
        had_erase: &mut bool,
    ) {
        match final_ch {
            // Cursor Forward (CUF): TUI apps frequently emit `\x1b[1C` instead of literal space.
            'C' => {
                if self.cr_pending {
                    self.current_line.clear();
                    self.cr_pending = false;
                }
                if !self.current_line.is_empty() && !self.current_line.ends_with(' ') {
                    self.current_line.push(' ');
                    *current_line_touched = true;
                }
            }
            // Erase in Line (EL): `\x1b[2K` or `\r\x1b[K` clears the active line.
            'K' => {
                if params.is_empty() || params == "0" || params == "2" {
                    *had_erase = true;
                }
                if params == "2" || (self.cr_pending && (params.is_empty() || params == "0")) {
                    self.current_line.clear();
                    self.cr_pending = false;
                    *current_line_touched = false;
                }
            }
            // Cursor Horizontal Absolute (CHA) col 1 acts like `\r`.
            'G' => {
                if params.is_empty() || params == "1" {
                    self.cr_pending = true;
                }
            }
            // Erase in Display (ED): marks current line replaceable on full clear and records erase.
            'J' => {
                if params.is_empty() || params == "0" || params == "2" || params == "3" {
                    *had_erase = true;
                }
                if params == "2" || params == "3" {
                    self.cr_pending = true;
                }
            }
            // Cursor Down / Next Line in full-screen TUIs commits the completed row.
            'B' | 'E' => {
                self.cr_pending = false;
                self.last_cup_row = None;
                if let Some(clean) = self.commit_current_line() {
                    chunk_lines.push(clean);
                }
                *current_line_touched = false;
            }
            // Cursor Position (CUP `row;colH` / `f`) in full-screen TUIs:
            'H' | 'f' => {
                let row = params
                    .split(';')
                    .next()
                    .and_then(|s| if s.is_empty() { Some(1u16) } else { s.parse::<u16>().ok() });
                if row != self.last_cup_row {
                    self.cr_pending = false;
                    if let Some(clean) = self.commit_current_line() {
                        chunk_lines.push(clean);
                    }
                    *current_line_touched = false;
                    self.last_cup_row = row;
                } else if !self.current_line.is_empty() && !self.current_line.ends_with(' ') {
                    self.current_line.push(' ');
                    *current_line_touched = true;
                }
            }
            _ => {}
        }
    }

    fn commit_current_line(&mut self) -> Option<String> {
        let raw = std::mem::take(&mut self.current_line);
        let clean = sanitize_preview_line(&raw)?;
        let char_len = clean.chars().count();
        self.completed_chars += char_len;
        self.completed_lines.push_back(clean.clone());
        while self.completed_lines.len() > 1
            && (self.completed_chars > ROLLING_TAIL_MAX_CHARS || self.completed_lines.len() > 12)
        {
            if let Some(removed) = self.completed_lines.pop_front() {
                self.completed_chars = self.completed_chars.saturating_sub(removed.chars().count());
            }
        }
        Some(clean)
    }

    fn extract_last_line(&self) -> Option<String> {
        if let Some(current) = sanitize_preview_line(&self.current_line) {
            return Some(current);
        }
        self.completed_lines.back().cloned()
    }

    fn recent_visible_lines(&self, limit: usize) -> Vec<String> {
        if limit == 0 {
            return Vec::new();
        }
        let current = sanitize_preview_line(&self.current_line);
        let from_completed = limit.saturating_sub(usize::from(current.is_some()));
        let skip = self.completed_lines.len().saturating_sub(from_completed);
        let mut lines: Vec<String> = self
            .completed_lines
            .iter()
            .skip(skip)
            .cloned()
            .collect();
        if let Some(cur) = current {
            lines.push(cur);
        }
        lines
    }

    #[cfg(test)]
    fn rolling_tail_text(&self) -> String {
        let mut lines: Vec<String> = self.completed_lines.iter().cloned().collect();
        if let Some(cur) = sanitize_preview_line(&self.current_line) {
            lines.push(cur);
        }
        lines.join("\n")
    }
}

/// Strip ANSI/OSC sequences from a byte slice into clean newline-separated visible text
/// without rolling-tail or 120-char preview truncation, returning `(stripped_text, detected_attention_bell)`.
pub fn strip_ansi_to_plain_text(bytes: &[u8]) -> (String, bool) {
    let text = String::from_utf8_lossy(bytes);
    let mut out = String::with_capacity(text.len());
    let mut state = AnsiParseState::Ground;
    let mut bell = false;
    for ch in text.chars() {
        state = match state {
            AnsiParseState::Ground => match ch {
                '\x1b' => AnsiParseState::Esc,
                '\x07' => {
                    bell = true;
                    AnsiParseState::Ground
                }
                '\n' => {
                    out.push('\n');
                    AnsiParseState::Ground
                }
                '\r' => AnsiParseState::Ground,
                '\t' => {
                    out.push(' ');
                    AnsiParseState::Ground
                }
                c if c.is_control() => AnsiParseState::Ground,
                c => {
                    out.push(c);
                    AnsiParseState::Ground
                }
            },
            AnsiParseState::Esc => match ch {
                '[' => AnsiParseState::Csi {
                    params: String::new(),
                },
                ']' => AnsiParseState::Osc {
                    buf: String::new(),
                    esc_seen: false,
                    len: 0,
                },
                'P' | '_' | '^' | 'X' => AnsiParseState::StString {
                    esc_seen: false,
                    len: 0,
                },
                c if ('\x20'..='\x2f').contains(&c) => AnsiParseState::EscIntermediate,
                _ => AnsiParseState::Ground,
            },
            AnsiParseState::EscIntermediate => {
                if ('\x20'..='\x2f').contains(&ch) {
                    AnsiParseState::EscIntermediate
                } else {
                    AnsiParseState::Ground
                }
            }
            AnsiParseState::Csi { mut params } => {
                if ('\x20'..='\x3f').contains(&ch) {
                    if params.len() < 32 {
                        params.push(ch);
                    }
                    AnsiParseState::Csi { params }
                } else if ('\x40'..='\x7e').contains(&ch) {
                    if ch == 'C' && !out.ends_with(' ') && !out.ends_with('\n') && !out.is_empty() {
                        out.push(' ');
                    } else if matches!(ch, 'B' | 'E' | 'H' | 'f') && !out.ends_with('\n') && !out.is_empty() {
                        out.push('\n');
                    }
                    AnsiParseState::Ground
                } else if ch == '\x1b' {
                    AnsiParseState::Esc
                } else {
                    AnsiParseState::Ground
                }
            }
            AnsiParseState::Osc {
                mut buf,
                esc_seen,
                len,
            } => {
                if esc_seen {
                    if ch == '\\' {
                        if is_attention_osc_payload(&buf) {
                            bell = true;
                        }
                        AnsiParseState::Ground
                    } else if ch == '[' {
                        AnsiParseState::Csi {
                            params: String::new(),
                        }
                    } else {
                        AnsiParseState::Ground
                    }
                } else if ch == '\x07' || ch == '\u{009c}' {
                    if is_attention_osc_payload(&buf) {
                        bell = true;
                    }
                    AnsiParseState::Ground
                } else if ch == '\x1b' {
                    AnsiParseState::Osc {
                        buf,
                        esc_seen: true,
                        len,
                    }
                } else if len >= 2 * 1024 * 1024 {
                    AnsiParseState::Ground
                } else {
                    if buf.len() < 256 && !ch.is_control() {
                        buf.push(ch);
                    }
                    AnsiParseState::Osc {
                        buf,
                        esc_seen: false,
                        len: len + ch.len_utf8(),
                    }
                }
            }
            AnsiParseState::StString { esc_seen, len } => {
                if (esc_seen && ch == '\\')
                    || ch == '\x07'
                    || ch == '\u{009c}'
                    || len >= 2 * 1024 * 1024
                {
                    AnsiParseState::Ground
                } else if ch == '\x1b' {
                    AnsiParseState::StString {
                        esc_seen: true,
                        len,
                    }
                } else {
                    AnsiParseState::StString {
                        esc_seen: false,
                        len: len + ch.len_utf8(),
                    }
                }
            }
        };
    }
    (out, bell)
}

struct SessionMeta {
    status: TerminalStatus,
    last_output_at: DateTime<Utc>,
    last_input_at: DateTime<Utc>,
    input_after_last_output: bool,
    has_worked_since_ack: bool,
    acknowledged: bool,
    attention_bell: bool,
    command_armed: bool,
    visible_bytes_since_input: usize,
    last_line: Option<String>,
    active_working_indicator: bool,
    last_working_indicator_at: Option<DateTime<Utc>>,
    output_tracker: PtyOutputTracker,
    unread_since: Option<DateTime<Utc>>,
    active_subscribers: usize,
}

fn compute_agent_state(
    tool_kind: TerminalToolKind,
    meta: &SessionMeta,
    now: DateTime<Utc>,
) -> &'static str {
    if matches!(meta.status, TerminalStatus::Exited(_)) {
        return "exited";
    }

    let since_output_ms = now
        .signed_duration_since(meta.last_output_at)
        .num_milliseconds()
        .max(0);

    // 2. Interactive approval / input prompt check (cleared immediately when input arrives after output).
    let can_check_blocked = !meta.input_after_last_output
        && (meta.has_worked_since_ack
            || meta.attention_bell
            || tool_kind != TerminalToolKind::Shell);
    if can_check_blocked
        && (since_output_ms >= BLOCKED_SETTLE_MS || meta.attention_bell)
        && meta.last_line.as_deref().is_some_and(is_blocked_prompt)
    {
        return "blocked";
    }

    // 3. Actively producing output, or visible screen tail still shows an explicit
    //    active-working indicator (e.g. `Generating · 8m27s`, `Running command...`,
    //    `esc to cancel`, `1 subagent running`, Braille spinner) within the stall safety cap.
    let active_working_fresh = meta.active_working_indicator
        && meta.last_working_indicator_at.is_some_and(|ts| {
            now.signed_duration_since(ts).num_milliseconds().max(0)
                < ACTIVE_WORKING_STALL_TIMEOUT_MS
        });
    if meta.has_worked_since_ack && (since_output_ms < WORKING_SETTLE_MS || active_working_fresh) {
        return "working";
    }

    // 4. Output has settled >= WORKING_SETTLE_MS after work and awaits user acknowledgment.
    if !meta.acknowledged && meta.has_worked_since_ack {
        return "done";
    }

    // 5. Calm ready state.
    "idle"
}

pub struct TerminalSession {
    pub id: String,
    pub title: String,
    pub tool_kind: TerminalToolKind,
    pub cwd: String,
    pub model_id: Option<String>,
    pub cross_pool_auto: bool,
    pub pinned_canonical_id: Option<String>,
    pub skip_permissions: bool,
    pub created_at: DateTime<Utc>,
    pub proxy_enabled: bool,
    pub proxy_url: Option<String>,
    pub proxy_tier: Option<String>,
    pub proxy_region: Option<String>,
    child_pid: Option<u32>,
    meta: Mutex<SessionMeta>,
    scrollback: Mutex<ScrollbackBuffer>,
    kitty_keyboard_active: AtomicBool,
    events: broadcast::Sender<TerminalEvent>,
    pty_master: Mutex<Box<dyn MasterPty + Send>>,
    pty_writer: Mutex<Option<Box<dyn Write + Send>>>,
    child_killer: Mutex<Option<Box<dyn ChildKiller + Send + Sync>>>,
    exited: AtomicBool,
    exit_signal: (Mutex<bool>, Condvar),
}

/// Active subscription handle that decrements `active_subscribers` on drop.
pub struct TerminalSubscription {
    session: Arc<TerminalSession>,
    pub scrollback: Vec<u8>,
    pub status: TerminalStatus,
    pub receiver: broadcast::Receiver<TerminalEvent>,
}

impl Drop for TerminalSubscription {
    fn drop(&mut self) {
        let mut meta = self.session.meta.lock().unwrap_or_else(|e| e.into_inner());
        meta.active_subscribers = meta.active_subscribers.saturating_sub(1);
    }
}

impl TerminalSession {
    #[cfg(test)]
    pub(crate) fn child_pid(&self) -> Option<u32> {
        self.child_pid
    }

    pub fn summary(&self) -> TerminalSessionSummary {
        self.summary_at(Utc::now())
    }

    pub(crate) fn summary_at(&self, now: DateTime<Utc>) -> TerminalSessionSummary {
        let meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        let (status, exit_code) = match meta.status {
            TerminalStatus::Running => ("running".to_owned(), None),
            TerminalStatus::Exited(code) => ("exited".to_owned(), code),
        };
        let agent_state = compute_agent_state(self.tool_kind, &meta, now).to_owned();
        TerminalSessionSummary {
            id: self.id.clone(),
            title: self.title.clone(),
            tool_kind: self.tool_kind,
            cwd: self.cwd.clone(),
            model_id: self.model_id.clone(),
            cross_pool_auto: self.cross_pool_auto,
            pinned_canonical_id: self.pinned_canonical_id.clone(),
            skip_permissions: self.skip_permissions,
            created_at: self.created_at.to_rfc3339(),
            status,
            agent_state,
            exit_code,
            proxy_enabled: self.proxy_enabled,
            proxy_url: self.proxy_url.clone(),
            proxy_tier: self.proxy_tier.clone(),
            proxy_region: self.proxy_region.clone(),
            last_output_at: meta.last_output_at.to_rfc3339(),
            unread_since: meta.unread_since.map(|dt| dt.to_rfc3339()),
            last_line: meta.last_line.clone(),
            kitty_keyboard_active: self.kitty_keyboard_active(),
        }
    }

    pub fn kitty_keyboard_active(&self) -> bool {
        self.kitty_keyboard_active.load(Ordering::Acquire)
    }

    /// Mark session output as seen/acknowledged ("seen -> idle").
    pub fn acknowledge(&self) {
        let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        meta.acknowledged = true;
        meta.attention_bell = false;
        meta.has_worked_since_ack = false;
        meta.command_armed = false;
        meta.visible_bytes_since_input = 0;
        meta.active_working_indicator = false;
        meta.last_working_indicator_at = None;
        meta.unread_since = None;
    }

    /// Atomically snapshot current 512 KiB scrollback buffer (with active mode preamble) and
    /// subscribe a fresh broadcast receiver under the same scrollback lock so lagged clients
    /// never replay buffered chunks twice or lose boot-time terminal modes.
    pub fn resync_scrollback(
        &self,
    ) -> (Vec<u8>, broadcast::Receiver<TerminalEvent>, TerminalStatus) {
        let (scrollback, receiver) = {
            let sb = self.scrollback.lock().unwrap_or_else(|e| e.into_inner());
            let rx = self.events.subscribe();
            (sb.snapshot_with_modes(), rx)
        };
        let status = self.meta.lock().unwrap_or_else(|e| e.into_inner()).status;
        (scrollback, receiver, status)
    }

    /// Snapshot current 512 KiB scrollback buffer (raw bytes without synthetic mode preamble).
    pub fn snapshot_scrollback(&self) -> Vec<u8> {
        self.scrollback
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .snapshot()
    }

    /// Snapshot current 512 KiB scrollback buffer prepended with active terminal mode preamble.
    pub fn snapshot_with_modes(&self) -> Vec<u8> {
        self.scrollback
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .snapshot_with_modes()
    }

    /// Atomically snapshot scrollback (with active mode preamble) and subscribe to live events
    /// without losing bytes.
    pub fn subscribe(self: &Arc<Self>) -> TerminalSubscription {
        let (scrollback, receiver) = {
            let sb = self.scrollback.lock().unwrap_or_else(|e| e.into_inner());
            let rx = self.events.subscribe();
            (sb.snapshot_with_modes(), rx)
        };
        let status = {
            let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            meta.active_subscribers += 1;
            meta.unread_since = None;
            meta.status
        };
        TerminalSubscription {
            session: Arc::clone(self),
            scrollback,
            status,
            receiver,
        }
    }

    pub fn write_input(&self, data: &[u8]) -> Result<(), TerminalError> {
        if data.is_empty() {
            return Ok(());
        }
        if self.exited.load(Ordering::Acquire) {
            return Err(TerminalError::Io("终端会话已关闭".into()));
        }
        let mut guard = self.pty_writer.lock().unwrap_or_else(|e| e.into_inner());
        let writer = guard
            .as_mut()
            .ok_or_else(|| TerminalError::Io("终端会话已关闭".into()))?;

        // Arm `SessionMeta` BEFORE writing to the master PTY fd (dropping `meta` prior to
        // blocking `write_all`) so the PTY reader thread never observes echo/output chunks
        // ahead of causal input state, and skip automated xterm protocol replies.
        if !is_terminal_protocol_report(data) {
            let now = Utc::now();
            let submits_turn = data.contains(&b'\r') || data.contains(&b'\n');
            let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            meta.last_input_at = now;
            meta.input_after_last_output = true;
            meta.attention_bell = false;
            meta.acknowledged = true;
            meta.active_working_indicator = false;
            meta.last_working_indicator_at = None;
            if submits_turn {
                meta.has_worked_since_ack = false;
                meta.visible_bytes_since_input = 0;
                meta.command_armed = true;
            } else if self.tool_kind != TerminalToolKind::Shell {
                meta.has_worked_since_ack = false;
                meta.visible_bytes_since_input = 0;
            } else if !meta.has_worked_since_ack {
                meta.command_armed = false;
                meta.visible_bytes_since_input = 0;
            }
            meta.unread_since = None;
        }

        writer
            .write_all(data)
            .map_err(|e| TerminalError::Io(format!("写入终端输入失败：{e}")))?;
        let _ = writer.flush();
        Ok(())
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), TerminalError> {
        let clamped_cols = clamp_cols(cols);
        let clamped_rows = clamp_rows(rows);
        let master = self.pty_master.lock().unwrap_or_else(|e| e.into_inner());
        master
            .resize(PtySize {
                rows: clamped_rows,
                cols: clamped_cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| TerminalError::Io(format!("调整终端尺寸失败：{e}")))
    }

    /// Terminate the child process group without waiting on `pty_writer` (preventing
    /// deadlocks when a stopped child fills the PTY input queue).
    pub fn kill(&self) {
        // 1. Signal child immediately without touching `pty_writer`.
        let killer = {
            let mut guard = self.child_killer.lock().unwrap_or_else(|e| e.into_inner());
            guard.take()
        };
        if let Some(mut k) = killer {
            let _ = k.kill();
        }

        // 2. On Unix, signal the entire PTY session/process group (`-pid`), wait briefly
        //    for graceful exit, then escalate to SIGKILL so SIGHUP-ignoring children or
        //    subprocesses can never outlive session deletion or app shutdown.
        #[cfg(unix)]
        if !self.exited.load(Ordering::Acquire) {
            if let Some(pid) = self.child_pid.and_then(|p| std::ffi::c_int::try_from(p).ok()) {
                if pid > 0 {
                    unsafe {
                        let _ = kill(-pid, SIGTERM);
                        let _ = kill(pid, SIGTERM);
                    }
                    if !self.wait_for_exit_flag(KILL_GRACE_TIMEOUT) {
                        unsafe {
                            let _ = kill(-pid, SIGKILL);
                            let _ = kill(pid, SIGKILL);
                        }
                        let _ = self.wait_for_exit_flag(Duration::from_millis(150));
                    }
                }
            }
        }

        // 3. Best-effort drop writer handle without blocking if a write is still unwinding.
        if let Ok(mut writer) = self.pty_writer.try_lock() {
            *writer = None;
        }
    }

    #[cfg(unix)]
    fn wait_for_exit_flag(&self, timeout: Duration) -> bool {
        let (lock, cv) = &self.exit_signal;
        let guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        if *guard {
            return true;
        }
        let (guard, _) = cv
            .wait_timeout_while(guard, timeout, |done| !*done)
            .unwrap_or_else(|e| e.into_inner());
        *guard
    }

    fn record_output(&self, chunk: Vec<u8>) {
        self.record_output_at(chunk, Utc::now());
    }

    fn record_output_at(&self, chunk: Vec<u8>, now: DateTime<Utc>) {
        let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        let scan = meta.output_tracker.feed(&chunk);
        meta.last_output_at = now;
        meta.input_after_last_output = false;
        if scan.last_line.is_some() {
            meta.last_line = scan.last_line;
        }
        let chunk_has_blocked = scan
            .chunk_lines
            .iter()
            .rev()
            .take(RECENT_TAIL_LINE_LIMIT)
            .any(|l| is_blocked_prompt(l));
        let chunk_has_working =
            !chunk_has_blocked && tail_has_active_working_indicator(&scan.chunk_lines);
        let tail_has_working =
            !chunk_has_blocked && tail_has_active_working_indicator(&scan.recent_lines);
        let can_track_working = self.tool_kind != TerminalToolKind::Shell || meta.command_armed;
        let since_working_ms = meta
            .last_working_indicator_at
            .map(|ts| now.signed_duration_since(ts).num_milliseconds().max(0));

        if can_track_working && chunk_has_working {
            meta.active_working_indicator = true;
            meta.last_working_indicator_at = Some(now);
        } else if meta.active_working_indicator {
            if !tail_has_working
                || ((!scan.chunk_lines.is_empty() || scan.had_erase)
                    && since_working_ms
                        .is_some_and(|ms| ms >= WORKING_SPLIT_FRAME_COALESCE_MS))
            {
                meta.active_working_indicator = false;
                meta.last_working_indicator_at = None;
            }
        }

        if scan.attention_bell {
            meta.attention_bell = true;
            meta.has_worked_since_ack = true;
            meta.acknowledged = false;
        }
        if scan.visible_bytes > 0 {
            meta.visible_bytes_since_input =
                meta.visible_bytes_since_input.saturating_add(scan.visible_bytes);
            let since_input_ms = now
                .signed_duration_since(meta.last_input_at)
                .num_milliseconds()
                .max(0);
            let activates_work = if meta.command_armed {
                true
            } else if self.tool_kind != TerminalToolKind::Shell {
                chunk_has_working
                    || meta.visible_bytes_since_input > AI_OUTPUT_BURST_VISIBLE_BYTES
                    || (since_input_ms > POST_INPUT_ECHO_GUARD_MS && scan.visible_bytes > 8)
            } else {
                false
            };
            if activates_work {
                meta.has_worked_since_ack = true;
                meta.acknowledged = false;
            }
        }
        if meta.active_subscribers == 0 && meta.unread_since.is_none() {
            meta.unread_since = Some(now);
        }
        drop(meta);

        let mut sb = self.scrollback.lock().unwrap_or_else(|e| e.into_inner());
        sb.push(&chunk);
        self.kitty_keyboard_active
            .store(sb.modes.kitty_keyboard_active(), Ordering::Release);
        let _ = self.events.send(TerminalEvent::Output(chunk));
    }

    fn record_exit(&self, code: Option<i32>) {
        if self.exited.swap(true, Ordering::AcqRel) {
            return;
        }
        {
            let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            meta.status = TerminalStatus::Exited(code);
        }
        {
            let mut killer = self.child_killer.lock().unwrap_or_else(|e| e.into_inner());
            *killer = None;
        }
        if let Ok(mut writer) = self.pty_writer.try_lock() {
            *writer = None;
        }
        {
            let (lock, cv) = &self.exit_signal;
            let mut done = lock.lock().unwrap_or_else(|e| e.into_inner());
            *done = true;
            cv.notify_all();
        }
        let _ = self.events.send(TerminalEvent::Exit(code));
    }
}

impl Drop for TerminalSession {
    fn drop(&mut self) {
        self.kill();
    }
}

struct WsTicketEntry {
    session_id: String,
    token_sha256: [u8; 32],
    expires_at: Instant,
}

struct RegistryState {
    sessions: HashMap<String, Arc<TerminalSession>>,
    order: Vec<String>,
    reserved_slots: usize,
    shutting_down: bool,
}

struct SlotReservation<'a> {
    registry: &'a Mutex<RegistryState>,
    active: bool,
}

impl<'a> SlotReservation<'a> {
    fn disarm(&mut self) {
        self.active = false;
    }
}

impl Drop for SlotReservation<'_> {
    fn drop(&mut self) {
        if self.active {
            let mut reg = self.registry.lock().unwrap_or_else(|e| e.into_inner());
            reg.reserved_slots = reg.reserved_slots.saturating_sub(1);
        }
    }
}

pub struct EmbeddedTerminalManager {
    registry: Mutex<RegistryState>,
    tickets: Mutex<Vec<WsTicketEntry>>,
    max_sessions: usize,
}

impl Default for EmbeddedTerminalManager {
    fn default() -> Self {
        Self::new()
    }
}

impl EmbeddedTerminalManager {
    pub fn new() -> Self {
        Self::with_max_sessions(MAX_TERMINAL_SESSIONS)
    }

    pub fn with_max_sessions(max_sessions: usize) -> Self {
        Self {
            registry: Mutex::new(RegistryState {
                sessions: HashMap::new(),
                order: Vec::new(),
                reserved_slots: 0,
                shutting_down: false,
            }),
            tickets: Mutex::new(Vec::new()),
            max_sessions: max_sessions.max(1),
        }
    }

    pub fn list_sessions(&self) -> Vec<TerminalSessionSummary> {
        let reg = self.registry.lock().unwrap_or_else(|e| e.into_inner());
        reg.order
            .iter()
            .filter_map(|id| reg.sessions.get(id).map(|s| s.summary()))
            .collect()
    }

    pub fn get_session(&self, id: &str) -> Option<Arc<TerminalSession>> {
        self.registry
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .sessions
            .get(id)
            .cloned()
    }

    pub fn active_count(&self) -> usize {
        self.registry
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .sessions
            .len()
    }

    /// Issue a single-use 30-second WebSocket upgrade ticket bound to `session_id`.
    pub fn issue_ws_ticket(&self, session_id: &str) -> Result<String, TerminalError> {
        if self.get_session(session_id).is_none() {
            return Err(TerminalError::NotFound("未找到指定的终端会话".into()));
        }
        let raw = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let hash: [u8; 32] = Sha256::digest(raw.as_bytes()).into();
        let now = Instant::now();
        let mut guard = self.tickets.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|entry| entry.expires_at > now);
        if guard.len() >= MAX_PENDING_TICKETS {
            let drain = guard.len() + 1 - MAX_PENDING_TICKETS;
            guard.drain(..drain);
        }
        guard.push(WsTicketEntry {
            session_id: session_id.to_owned(),
            token_sha256: hash,
            expires_at: now + WS_TICKET_TTL,
        });
        Ok(raw)
    }

    /// Validate and consume a single-use WebSocket upgrade ticket for `session_id`.
    pub fn consume_ws_ticket(&self, session_id: &str, ticket: &str) -> bool {
        let trimmed = ticket.trim();
        if trimmed.is_empty() {
            return false;
        }
        let presented: [u8; 32] = Sha256::digest(trimmed.as_bytes()).into();
        let now = Instant::now();
        let mut guard = self.tickets.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|entry| entry.expires_at > now);
        let mut matched_idx = None;
        for (idx, entry) in guard.iter().enumerate() {
            if entry.session_id == session_id && constant_time_eq_32(&entry.token_sha256, &presented)
            {
                matched_idx = Some(idx);
                break;
            }
        }
        if let Some(idx) = matched_idx {
            guard.swap_remove(idx);
            true
        } else {
            false
        }
    }

    pub fn create_session(
        &self,
        spec: CreateTerminalSpec,
    ) -> Result<TerminalSessionSummary, TerminalError> {
        let resolved = resolve_pty_command(&spec)?;
        self.spawn_resolved(spec, resolved)
    }

    #[cfg(test)]
    pub(crate) fn create_session_with_command(
        &self,
        spec: CreateTerminalSpec,
        resolved: ResolvedPtyCommand,
    ) -> Result<TerminalSessionSummary, TerminalError> {
        self.spawn_resolved(spec, resolved)
    }

    fn spawn_resolved(
        &self,
        spec: CreateTerminalSpec,
        resolved: ResolvedPtyCommand,
    ) -> Result<TerminalSessionSummary, TerminalError> {
        // Atomically reserve a session slot & check shutdown BEFORE allocating OS PTYs.
        let mut reservation = {
            let mut reg = self.registry.lock().unwrap_or_else(|e| e.into_inner());
            if reg.shutting_down {
                return Err(TerminalError::SpawnFailed("服务正在关闭，无法新建终端会话".into()));
            }
            if reg.sessions.len() + reg.reserved_slots >= self.max_sessions {
                return Err(TerminalError::TooManySessions(self.max_sessions));
            }
            reg.reserved_slots += 1;
            SlotReservation {
                registry: &self.registry,
                active: true,
            }
        };

        let cols = clamp_cols(spec.cols);
        let rows = clamp_rows(spec.rows);

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| TerminalError::SpawnFailed(format!("无法创建终端：{e}")))?;

        // Acquire reader & writer handles BEFORE spawning the child so partial setup
        // can never leak an unreaped child process.
        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| TerminalError::SpawnFailed(format!("无法初始化终端：{e}")))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| TerminalError::SpawnFailed(format!("无法初始化终端：{e}")))?;

        let mut cmd = CommandBuilder::new(&resolved.program);
        for arg in &resolved.args {
            cmd.arg(arg);
        }
        cmd.cwd(&resolved.cwd);
        for key in &resolved.env_remove {
            cmd.env_remove(key);
        }
        for (key, value) in &resolved.env_set {
            cmd.env(key, value);
        }

        let mut child = pair.slave.spawn_command(cmd).map_err(|e| {
            let hint = if spec.tool_kind != TerminalToolKind::Shell {
                format!(
                    "启动 {} 失败（请确认已安装 `{}` 且可在终端运行）：{e}",
                    spec.tool_kind.display_name(),
                    spec.tool_kind.as_str()
                )
            } else {
                format!("启动本地 Shell 失败：{e}")
            };
            TerminalError::SpawnFailed(hint)
        })?;
        // Drop slave side in parent so EOF is observed cleanly when child exits.
        drop(pair.slave);

        let child_pid = child.process_id();
        let killer = child.clone_killer();

        let id = Uuid::new_v4().to_string();
        let cwd_str = resolved.cwd.to_string_lossy().into_owned();
        let title = spec
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| default_session_title(spec.tool_kind, &resolved.cwd));

        let now = Utc::now();
        let (events, _) = broadcast::channel(BROADCAST_CAPACITY);
        let session = Arc::new(TerminalSession {
            id: id.clone(),
            title,
            tool_kind: spec.tool_kind,
            cwd: cwd_str,
            model_id: spec
                .model_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned),
            cross_pool_auto: spec.cross_pool_auto,
            pinned_canonical_id: spec.pinned_canonical_id.clone(),
            skip_permissions: spec.tool_kind != TerminalToolKind::Shell && spec.skip_permissions,
            created_at: now,
            proxy_enabled: spec.proxy_enabled,
            proxy_url: if spec.proxy_enabled {
                spec.proxy_url.clone()
            } else {
                None
            },
            proxy_tier: if spec.proxy_enabled {
                spec.proxy_tier.clone()
            } else {
                None
            },
            proxy_region: if spec.proxy_enabled {
                spec.proxy_region.clone()
            } else {
                None
            },
            child_pid,
            meta: Mutex::new(SessionMeta {
                status: TerminalStatus::Running,
                last_output_at: now,
                last_input_at: now,
                input_after_last_output: false,
                has_worked_since_ack: false,
                acknowledged: true,
                attention_bell: false,
                command_armed: false,
                visible_bytes_since_input: 0,
                last_line: None,
                active_working_indicator: false,
                last_working_indicator_at: None,
                output_tracker: PtyOutputTracker::default(),
                unread_since: None,
                active_subscribers: 0,
            }),
            scrollback: Mutex::new(ScrollbackBuffer::new(SCROLLBACK_CAPACITY_BYTES)),
            kitty_keyboard_active: AtomicBool::new(false),
            events,
            pty_master: Mutex::new(pair.master),
            pty_writer: Mutex::new(Some(writer)),
            child_killer: Mutex::new(Some(killer)),
            exited: AtomicBool::new(false),
            exit_signal: (Mutex::new(false), Condvar::new()),
        });

        // Commit into registry atomically under the same lock, checking shutdown.
        {
            let mut reg = self.registry.lock().unwrap_or_else(|e| e.into_inner());
            if reg.shutting_down {
                drop(reg);
                session.kill();
                let _ = child.wait();
                return Err(TerminalError::SpawnFailed("服务正在关闭，无法新建终端会话".into()));
            }
            reg.reserved_slots = reg.reserved_slots.saturating_sub(1);
            reservation.disarm();
            reg.sessions.insert(id.clone(), Arc::clone(&session));
            reg.order.push(id.clone());
        }

        // Spawn dedicated waiter/reaper thread first so the child is ALWAYS reaped
        // independently of whether a grandchild holds the slave PTY open.
        let waiter_session = Arc::clone(&session);
        let waiter_name = format!("pty-wait-{}", &id[..8]);
        let waiter_spawn = std::thread::Builder::new().name(waiter_name).spawn(move || {
            let exit_code = match child.wait() {
                Ok(status) => Some(status.exit_code() as i32),
                Err(_) => None,
            };
            waiter_session.record_exit(exit_code);
        });
        if let Err(err) = waiter_spawn {
            let _ = self.delete_session(&id);
            return Err(TerminalError::SpawnFailed(format!(
                "无法启动终端会话：{err}"
            )));
        }

        // Spawn dedicated blocking output reader thread.
        let reader_session = Arc::clone(&session);
        let reader_name = format!("pty-read-{}", &id[..8]);
        let reader_spawn = std::thread::Builder::new().name(reader_name).spawn(move || {
            run_pty_reader_loop(reader, reader_session);
        });
        if let Err(err) = reader_spawn {
            let _ = self.delete_session(&id);
            return Err(TerminalError::SpawnFailed(format!(
                "无法启动终端会话：{err}"
            )));
        }

        tracing::info!(
            session_id = %session.id,
            tool = %session.tool_kind.as_str(),
            cwd = %session.cwd,
            proxy_enabled = session.proxy_enabled,
            "spawned embedded terminal session"
        );

        Ok(session.summary())
    }

    pub fn delete_session(&self, id: &str) -> Result<(), TerminalError> {
        let removed = {
            let mut reg = self.registry.lock().unwrap_or_else(|e| e.into_inner());
            reg.order.retain(|entry| entry != id);
            reg.sessions.remove(id)
        };
        self.tickets
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|entry| entry.session_id != id);
        match removed {
            Some(session) => {
                session.kill();
                tracing::info!(session_id = %id, "closed embedded terminal session");
                Ok(())
            }
            None => Err(TerminalError::NotFound("未找到指定的终端会话".into())),
        }
    }

    pub fn resize_session(&self, id: &str, cols: u16, rows: u16) -> Result<(), TerminalError> {
        let session = self
            .get_session(id)
            .ok_or_else(|| TerminalError::NotFound("未找到指定的终端会话".into()))?;
        session.resize(cols, rows)
    }

    /// Terminate all active PTY sessions cleanly and prevent new sessions from racing shutdown.
    pub fn shutdown_all(&self) {
        let drained: Vec<Arc<TerminalSession>> = {
            let mut reg = self.registry.lock().unwrap_or_else(|e| e.into_inner());
            reg.shutting_down = true;
            reg.order.clear();
            reg.sessions.drain().map(|(_, s)| s).collect()
        };
        self.tickets
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        for session in drained {
            session.kill();
        }
    }
}

impl Drop for EmbeddedTerminalManager {
    fn drop(&mut self) {
        self.shutdown_all();
    }
}

fn run_pty_reader_loop(mut reader: Box<dyn Read + Send>, session: Arc<TerminalSession>) {
    let mut buf = [0u8; 4096];
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                session.record_output(buf[..n].to_vec());
            }
            Err(err) => {
                if err.kind() == std::io::ErrorKind::Interrupted {
                    continue;
                }
                break;
            }
        }
    }
}

pub fn clamp_cols(cols: u16) -> u16 {
    if cols == 0 {
        DEFAULT_COLS
    } else {
        cols.clamp(20, 500)
    }
}

pub fn clamp_rows(rows: u16) -> u16 {
    if rows == 0 {
        DEFAULT_ROWS
    } else {
        rows.clamp(5, 200)
    }
}

fn default_session_title(tool: TerminalToolKind, cwd: &Path) -> String {
    let folder = cwd
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("/");
    format!("{}（{folder}）", tool.display_name())
}

/// Validate `cwd` and build the exact PTY command, arguments, and environment variables.
///
/// Reuses `agy_launcher`'s `build_codex_launch_plan`, `build_claude_launch_plan`,
/// and `build_launch_plan` directly so CLI invocation stays 100% consistent with
/// external terminal launches.
pub fn resolve_pty_command(spec: &CreateTerminalSpec) -> Result<ResolvedPtyCommand, TerminalError> {
    let augmented_path = build_augmented_path();
    resolve_pty_command_with_path(spec, &augmented_path)
}

pub(crate) fn resolve_pty_command_with_path(
    spec: &CreateTerminalSpec,
    search_path: &str,
) -> Result<ResolvedPtyCommand, TerminalError> {
    let cwd_str = spec
        .cwd
        .to_str()
        .ok_or_else(|| TerminalError::InvalidInput("工作目录必须为有效 UTF-8 路径".into()))?;
    if cwd_str.trim().is_empty() {
        return Err(TerminalError::InvalidInput("工作目录不能为空".into()));
    }
    if cwd_str.chars().any(char::is_control) {
        return Err(TerminalError::InvalidInput("工作目录包含非法控制字符".into()));
    }
    if !spec.cwd.exists() {
        return Err(TerminalError::InvalidInput(format!(
            "工作目录不存在：{cwd_str}"
        )));
    }
    if !spec.cwd.is_dir() {
        return Err(TerminalError::InvalidInput(format!(
            "路径不是有效目录：{cwd_str}"
        )));
    }

    let mut env_set = BTreeMap::new();
    let mut env_remove = Vec::new();

    env_set.insert("TERM".to_owned(), "xterm-256color".to_owned());
    env_set.insert("COLORTERM".to_owned(), "truecolor".to_owned());

    // Fail-closed proxy env injection.
    if spec.proxy_enabled {
        let proxy_url = spec
            .proxy_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                TerminalError::ProxyUnavailable(
                    "当前未检测到可用的本地固定出口代理，请先在左侧「固定出口」启用后再开启终端代理。"
                        .into(),
                )
            })?;
        for key in PROXY_ENV_KEYS {
            env_set.insert(key.to_owned(), proxy_url.to_owned());
        }
        for key in NO_PROXY_ENV_KEYS {
            env_set.insert(key.to_owned(), NO_PROXY_LOOPBACK.to_owned());
        }
    } else {
        for key in PROXY_ENV_KEYS {
            env_remove.push(key.to_owned());
        }
        for key in NO_PROXY_ENV_KEYS {
            env_remove.push(key.to_owned());
        }
    }

    if !search_path.is_empty() {
        env_set.insert("PATH".to_owned(), search_path.to_owned());
    }

    let (effective_base_url, effective_model, auto_split_scope, force_pin_claude_helpers) =
        match spec.launch_override {
            Some(ref ov) => (
                ov.base_url.as_str(),
                ov.model.as_deref(),
                ov.auto_split_scope,
                ov.force_pin_claude_helpers,
            ),
            None => (spec.base_url.as_str(), spec.model_id.as_deref(), true, false),
        };

    let (program, args) = match spec.tool_kind {
        TerminalToolKind::Shell => resolve_interactive_shell(),
        TerminalToolKind::Codex => {
            let plan = crate::agy_launcher::build_codex_launch_plan_with_options(
                &spec.cwd,
                effective_base_url,
                &spec.api_key,
                effective_model,
                &spec.extra_args,
                auto_split_scope,
                spec.skip_permissions,
            )
            .map_err(|e| TerminalError::InvalidInput(e.to_string()))?;
            for (k, v) in plan.env {
                env_set.insert(k, v);
            }
            split_argv_strict(plan.argv, search_path, spec.tool_kind)?
        }
        TerminalToolKind::Claude => {
            let plan = crate::agy_launcher::build_claude_launch_plan_with_options(
                &spec.cwd,
                effective_base_url,
                &spec.api_key,
                effective_model,
                &spec.extra_args,
                auto_split_scope,
                force_pin_claude_helpers,
                spec.skip_permissions,
            )
            .map_err(|e| TerminalError::InvalidInput(e.to_string()))?;
            env_remove.push("ANTHROPIC_API_KEY".to_owned());
            for (k, v) in plan.env {
                env_set.insert(k, v);
            }
            split_argv_strict(plan.argv, search_path, spec.tool_kind)?
        }
        TerminalToolKind::Agy => {
            let plan = crate::agy_launcher::build_launch_plan_with_options(
                &spec.cwd,
                effective_base_url,
                &spec.api_key,
                effective_model,
                &spec.extra_args,
                auto_split_scope,
                spec.skip_permissions,
            )
            .map_err(|e| TerminalError::InvalidInput(e.to_string()))?;
            for (k, v) in plan.env {
                env_set.insert(k, v);
            }
            split_argv_strict(plan.argv, search_path, spec.tool_kind)?
        }
    };

    Ok(ResolvedPtyCommand {
        program,
        args,
        cwd: spec.cwd.clone(),
        env_set,
        env_remove,
    })
}

/// Strictly resolve a managed CLI binary to an absolute executable path from
/// trusted `PATH` directories. NEVER returns a bare relative binary name, because
/// `portable-pty` resolves relative names against `cwd` before `PATH`.
fn split_argv_strict(
    argv: Vec<String>,
    search_path: &str,
    tool: TerminalToolKind,
) -> Result<(String, Vec<String>), TerminalError> {
    let mut iter = argv.into_iter();
    let bin = iter
        .next()
        .ok_or_else(|| TerminalError::InvalidInput("启动命令为空".into()))?;
    let resolved = resolve_binary_in_path(&bin, search_path).ok_or_else(|| {
        TerminalError::SpawnFailed(format!(
            "本机未找到 `{bin}` 命令，请先安装 {} 后再启动",
            tool.display_name()
        ))
    })?;
    Ok((resolved, iter.collect()))
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn resolve_interactive_shell() -> (String, Vec<String>) {
    if let Ok(shell) = std::env::var("SHELL") {
        let trimmed = shell.trim();
        let path = Path::new(trimmed);
        if !trimmed.is_empty() && path.is_absolute() && is_executable_file(path) {
            let base = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            let args = if matches!(base, "zsh" | "bash" | "fish") {
                vec!["-l".to_owned()]
            } else {
                vec!["-i".to_owned()]
            };
            return (trimmed.to_owned(), args);
        }
    }
    if is_executable_file(Path::new("/bin/zsh")) {
        ("/bin/zsh".to_owned(), vec!["-l".to_owned()])
    } else {
        ("/bin/sh".to_owned(), vec!["-i".to_owned()])
    }
}

fn build_augmented_path() -> String {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(existing) = std::env::var_os("PATH") {
        for p in std::env::split_paths(&existing) {
            // Only accept absolute directories in PATH (never `.` or relative entries).
            if p.is_absolute() && !dirs.contains(&p) {
                dirs.push(p);
            }
        }
    }
    let mut extras: Vec<PathBuf> = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/opt/homebrew/sbin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/usr/local/sbin"),
        PathBuf::from("/usr/bin"),
        PathBuf::from("/bin"),
    ];
    if let Some(home) = crate::state::home_dir() {
        extras.push(home.join(".local/bin"));
        extras.push(home.join(".cargo/bin"));
        extras.push(home.join(".volta/bin"));
        extras.push(home.join(".bun/bin"));
        extras.push(home.join(".npm-global/bin"));
        let nvm_versions = home.join(".nvm/versions/node");
        if let Ok(entries) = std::fs::read_dir(nvm_versions) {
            let mut versions: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path().join("bin"))
                .filter(|p| p.is_dir())
                .collect();
            versions.sort();
            if let Some(latest) = versions.pop() {
                extras.push(latest);
            }
        }
    }
    for p in extras {
        if p.is_absolute() && p.is_dir() && !dirs.contains(&p) {
            dirs.push(p);
        }
    }
    std::env::join_paths(dirs)
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CliToolStatus {
    pub bin: String,
    pub installed: bool,
    pub path: Option<String>,
}

/// Fast, zero-subprocess pre-flight check for managed CLI binaries (`agy`, `codex`, `claude`)
/// using the exact same augmented `PATH` and `resolve_binary_in_path` logic as `split_argv_strict`.
pub(crate) fn detect_cli_tools() -> BTreeMap<&'static str, CliToolStatus> {
    detect_cli_tools_in_path(&build_augmented_path())
}

fn detect_cli_tools_in_path(search_path: &str) -> BTreeMap<&'static str, CliToolStatus> {
    const TOOLS: [(&str, &str); 3] = [("agy", "agy"), ("codex", "codex"), ("claude", "claude")];
    let mut out = BTreeMap::new();
    for (tool_id, bin) in TOOLS {
        let resolved = resolve_binary_in_path(bin, search_path);
        out.insert(
            tool_id,
            CliToolStatus {
                bin: bin.to_owned(),
                installed: resolved.is_some(),
                path: resolved,
            },
        );
    }
    out
}

fn resolve_binary_in_path(bin: &str, path_env: &str) -> Option<String> {
    let candidate = Path::new(bin);
    if candidate.is_absolute() {
        return is_executable_file(candidate).then(|| bin.to_owned());
    }
    for dir in std::env::split_paths(path_env) {
        if !dir.is_absolute() {
            continue;
        }
        let full = dir.join(bin);
        if is_executable_file(&full) {
            return Some(full.to_string_lossy().into_owned());
        }
    }
    None
}

/// Strictly validate that a request targets loopback and is not forwarded from a remote proxy.
pub fn is_loopback_request_headers(headers: &axum::http::HeaderMap) -> bool {
    if headers.contains_key("x-forwarded-for") || headers.contains_key("forwarded") {
        return false;
    }
    let mut host_vals = headers.get_all("host").iter();
    let Some(host_val) = host_vals.next() else {
        return false;
    };
    if host_vals.next().is_some() {
        return false;
    }
    let Ok(raw_host) = host_val.to_str() else {
        return false;
    };
    let trimmed = raw_host.trim();
    if trimmed.is_empty() {
        return false;
    }
    let Ok(url) = reqwest::Url::parse(&format!("http://{trimmed}/")) else {
        return false;
    };
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    if !matches!(url.path(), "" | "/") || url.query().is_some() || url.fragment().is_some() {
        return false;
    }
    matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
}

/// Strictly validate `Origin` header for terminal WebSocket upgrades to prevent
/// cross-origin WebSocket hijacking (CSWSH).
///
/// Only allows:
/// - `http://127.0.0.1[:port]`, `http://localhost[:port]`, `http://[::1][:port]`
///   (and if `host` header is provided, requires `origin_host:port == host`)
/// - `tauri://localhost`, `http://tauri.localhost`, `https://tauri.localhost`
pub fn is_allowed_terminal_ws_origin(origin: &str, host: Option<&str>) -> bool {
    let trimmed = origin.trim();
    if trimmed.is_empty() {
        return false;
    }
    let Ok(url) = reqwest::Url::parse(trimmed) else {
        return false;
    };
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    if !matches!(url.path(), "" | "/") || url.query().is_some() || url.fragment().is_some() {
        return false;
    }
    let scheme = url.scheme();
    let Some(origin_host) = url.host_str() else {
        return false;
    };

    // Tauri desktop WebView origins.
    if scheme == "tauri" && origin_host == "localhost" && url.port().is_none() {
        return true;
    }
    if matches!(scheme, "http" | "https") && origin_host == "tauri.localhost" && url.port().is_none()
    {
        return true;
    }

    // Strict loopback HTTP origins.
    if scheme == "http" && matches!(origin_host, "127.0.0.1" | "localhost" | "[::1]") {
        if let Some(h) = host.map(str::trim).filter(|s| !s.is_empty()) {
            let origin_authority = match url.port() {
                Some(p) => format!("{origin_host}:{p}"),
                None => format!("{origin_host}:80"),
            };
            let host_normalized = if h.contains(':') && !(h.starts_with('[') && h.ends_with(']')) {
                h.to_owned()
            } else {
                format!("{h}:80")
            };
            return origin_authority == host_normalized;
        }
        return true;
    }

    false
}

/// Build user-facing proxy status JSON payload from the current active local proxy.
pub fn build_proxy_status(active: Option<crate::cat_relay::ActiveLocalProxy>) -> TerminalProxyStatus {
    match active {
        Some(proxy) => {
            let is_dedicated = proxy
                .tier
                .as_deref()
                .is_some_and(|t| t.eq_ignore_ascii_case("dedicated"));
            let region_text = proxy
                .region
                .as_deref()
                .map(crate::cat_relay::region_label)
                .unwrap_or_else(|| "默认区域".to_owned());
            let note = if is_dedicated {
                format!(
                    "本地固定出口代理已就绪（{region_text}，独享专属固定 IP，仅 AI 与研发白名单域名走出口，其余直连）"
                )
            } else {
                format!(
                    "本地固定出口代理已就绪（{region_text}，仅 AI 与研发白名单域名走出口，其余直连）"
                )
            };
            TerminalProxyStatus {
                available: true,
                running: true,
                starting: false,
                proxy_url: Some(proxy.proxy_url),
                region: proxy.region,
                tier: proxy.tier,
                egress_reason: None,
                note,
            }
        }
        None => TerminalProxyStatus {
            available: false,
            running: false,
            starting: false,
            proxy_url: None,
            region: None,
            tier: None,
            egress_reason: None,
            note: "当前未配置可用的固定出口 IP；请先在左侧「固定出口」配置后开启。".to_owned(),
        },
    }
}

fn constant_time_eq_32(a: &[u8; 32], b: &[u8; 32]) -> bool {
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn temp_dir(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("modelcat-term-{name}-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    fn make_fake_bin(dir: &Path, name: &str) -> PathBuf {
        let p = dir.join(name);
        std::fs::write(&p, "#!/bin/sh\necho ok\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        p
    }

    fn base_spec(dir: &Path, tool: TerminalToolKind) -> CreateTerminalSpec {
        CreateTerminalSpec {
            tool_kind: tool,
            cwd: dir.to_path_buf(),
            title: None,
            model_id: Some("my/gpt-5.4".into()),
            cross_pool_auto: false,
            pinned_canonical_id: None,
            launch_override: None,
            skip_permissions: false,
            extra_args: vec![],
            cols: 80,
            rows: 24,
            proxy_enabled: false,
            proxy_url: None,
            proxy_tier: None,
            proxy_region: None,
            base_url: "http://127.0.0.1:19701".into(),
            api_key: "sk-local-secret-do-not-log".into(),
        }
    }

    #[test]
    fn pty_spawn_read_write_resize_scrollback_and_real_process_exit() {
        let dir = temp_dir("pty-io");
        let mgr = EmbeddedTerminalManager::new();
        let spec = base_spec(&dir, TerminalToolKind::Shell);
        let mut env_set = BTreeMap::new();
        env_set.insert("TERM".into(), "xterm-256color".into());
        env_set.insert("COLORTERM".into(), "truecolor".into());
        let resolved = ResolvedPtyCommand {
            program: "/bin/sh".into(),
            args: vec![],
            cwd: dir.clone(),
            env_set,
            env_remove: vec![],
        };

        let summary = mgr.create_session_with_command(spec, resolved).unwrap();
        assert_eq!(summary.status, "running");
        assert_eq!(mgr.active_count(), 1);

        let session = mgr.get_session(&summary.id).unwrap();
        let child_pid = session.child_pid();
        let mut sub1 = session.subscribe();

        // Resize works cleanly.
        mgr.resize_session(&summary.id, 132, 40).unwrap();

        // Write command to stdin and read marker from stdout.
        session
            .write_input(b"echo MODELCAT_PTY_OK_12345\n")
            .unwrap();

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let collected = rt.block_on(async {
            let mut out = Vec::new();
            let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
            while tokio::time::Instant::now() < deadline {
                match tokio::time::timeout(Duration::from_millis(200), sub1.receiver.recv()).await {
                    Ok(Ok(TerminalEvent::Output(bytes))) => {
                        out.extend_from_slice(&bytes);
                        if String::from_utf8_lossy(&out).contains("MODELCAT_PTY_OK_12345") {
                            break;
                        }
                    }
                    Ok(Ok(TerminalEvent::Exit(_))) => break,
                    _ => {}
                }
            }
            out
        });
        assert!(
            String::from_utf8_lossy(&collected).contains("MODELCAT_PTY_OK_12345"),
            "expected marker in PTY output, got: {:?}",
            String::from_utf8_lossy(&collected)
        );

        // Second subscriber immediately receives scrollback containing the marker!
        let sub2 = session.subscribe();
        assert!(
            String::from_utf8_lossy(&sub2.scrollback).contains("MODELCAT_PTY_OK_12345"),
            "second subscriber must receive scrollback replay"
        );
        drop(sub1);
        drop(sub2);
        drop(session);

        // Clean DELETE kills child process group and removes session.
        mgr.delete_session(&summary.id).unwrap();
        assert_eq!(mgr.active_count(), 0);
        assert!(mgr.get_session(&summary.id).is_none());

        // Verify the OS process actually exited (not lingering or ignoring SIGHUP).
        #[cfg(unix)]
        if let Some(pid) = child_pid.and_then(|p| std::ffi::c_int::try_from(p).ok()) {
            let mut gone = false;
            for _ in 0..20 {
                let rc = unsafe { kill(pid, 0) };
                if rc != 0 {
                    gone = true;
                    break;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            assert!(gone, "child PID {pid} must be terminated after delete_session");
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn managed_cli_lookup_never_executes_project_local_decoy_binary() {
        let project_dir = temp_dir("decoy-proj");
        let empty_path_dir = temp_dir("empty-bin");
        // Place an executable decoy named `codex` inside the project directory!
        let _decoy = make_fake_bin(&project_dir, "codex");

        let spec = base_spec(&project_dir, TerminalToolKind::Codex);
        let err = resolve_pty_command_with_path(&spec, empty_path_dir.to_str().unwrap())
            .unwrap_err();
        assert!(
            matches!(err, TerminalError::SpawnFailed(_)),
            "must reject missing codex instead of falling back to project-local decoy, got {err:?}"
        );

        // Also ensure relative `.` in PATH cannot hijack lookup.
        let err_rel = resolve_pty_command_with_path(&spec, ".").unwrap_err();
        assert!(matches!(err_rel, TerminalError::SpawnFailed(_)));

        let _ = std::fs::remove_dir_all(&project_dir);
        let _ = std::fs::remove_dir_all(&empty_path_dir);
    }

    #[test]
    fn proxy_env_injection_and_fail_closed_when_unavailable() {
        let dir = temp_dir("proxy-env");
        let bin_dir = temp_dir("proxy-bins");
        let codex_bin = make_fake_bin(&bin_dir, "codex");
        let claude_bin = make_fake_bin(&bin_dir, "claude");
        let bin_path = bin_dir.to_str().unwrap();

        // 1) proxy_enabled = true without active proxy -> fail-closed ProxyUnavailable error!
        let mut spec_missing = base_spec(&dir, TerminalToolKind::Codex);
        spec_missing.proxy_enabled = true;
        spec_missing.proxy_url = None;
        let err = resolve_pty_command_with_path(&spec_missing, bin_path).unwrap_err();
        assert!(
            matches!(err, TerminalError::ProxyUnavailable(_)),
            "expected ProxyUnavailable, got {err:?}"
        );

        // 2) proxy_enabled = true with active proxy -> injects ALL 6 proxy vars AND NO_PROXY loopback!
        let mut spec_on = base_spec(&dir, TerminalToolKind::Codex);
        spec_on.proxy_enabled = true;
        spec_on.proxy_url = Some("http://127.0.0.1:18443".into());
        spec_on.proxy_tier = Some("shared".into());
        spec_on.proxy_region = Some("kr".into());
        let cmd_on = resolve_pty_command_with_path(&spec_on, bin_path).unwrap();
        assert_eq!(cmd_on.program, codex_bin.to_string_lossy());
        for key in PROXY_ENV_KEYS {
            assert_eq!(
                cmd_on.env_set.get(key).map(String::as_str),
                Some("http://127.0.0.1:18443"),
                "missing proxy var {key}"
            );
        }
        for key in NO_PROXY_ENV_KEYS {
            assert_eq!(
                cmd_on.env_set.get(key).map(String::as_str),
                Some("127.0.0.1,localhost,::1"),
                "missing loopback bypass {key}"
            );
        }
        assert_eq!(
            cmd_on.env_set.get("MODELCAT_API_KEY").map(String::as_str),
            Some("sk-local-secret-do-not-log")
        );
        assert_eq!(
            cmd_on.env_set.get("TERM").map(String::as_str),
            Some("xterm-256color")
        );
        assert_eq!(
            cmd_on.env_set.get("COLORTERM").map(String::as_str),
            Some("truecolor")
        );

        // 3) proxy_enabled = false -> explicitly removes proxy env vars, keeps gateway env vars.
        let spec_off = base_spec(&dir, TerminalToolKind::Claude);
        let cmd_off = resolve_pty_command_with_path(&spec_off, bin_path).unwrap();
        assert_eq!(cmd_off.program, claude_bin.to_string_lossy());
        for key in PROXY_ENV_KEYS {
            assert!(!cmd_off.env_set.contains_key(key));
            assert!(cmd_off.env_remove.contains(&key.to_owned()));
        }
        assert!(cmd_off.env_remove.contains(&"ANTHROPIC_API_KEY".to_owned()));
        assert_eq!(
            cmd_off.env_set.get("ANTHROPIC_BASE_URL").map(String::as_str),
            Some("http://127.0.0.1:19701/r/my")
        );
        assert_eq!(
            cmd_off.env_set.get("ANTHROPIC_MODEL").map(String::as_str),
            Some("gpt-5.4")
        );
        assert_eq!(cmd_off.args, vec!["--model", "gpt-5.4"]);
        assert_eq!(
            cmd_off
                .env_set
                .get("ANTHROPIC_AUTH_TOKEN")
                .map(String::as_str),
            Some("sk-local-secret-do-not-log")
        );

        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&bin_dir);
    }

    #[test]
    fn ws_origin_and_loopback_host_security_validation() {
        assert!(is_allowed_terminal_ws_origin(
            "http://127.0.0.1:19701",
            Some("127.0.0.1:19701")
        ));
        assert!(is_allowed_terminal_ws_origin(
            "http://localhost:19701",
            Some("localhost:19701")
        ));
        assert!(is_allowed_terminal_ws_origin(
            "http://[::1]:19701",
            Some("[::1]:19701")
        ));
        assert!(is_allowed_terminal_ws_origin(
            "tauri://localhost",
            Some("127.0.0.1:19701")
        ));
        assert!(is_allowed_terminal_ws_origin(
            "http://tauri.localhost",
            Some("127.0.0.1:19701")
        ));
        assert!(is_allowed_terminal_ws_origin(
            "https://tauri.localhost",
            Some("127.0.0.1:19701")
        ));
        assert!(is_allowed_terminal_ws_origin(
            "http://127.0.0.1:19701",
            None
        ));

        // Cross-origin & spoofed origins must be rejected!
        assert!(!is_allowed_terminal_ws_origin(
            "https://evil.example.com",
            Some("127.0.0.1:19701")
        ));
        assert!(!is_allowed_terminal_ws_origin(
            "http://127.0.0.1:8888",
            Some("127.0.0.1:19701")
        ));
        assert!(!is_allowed_terminal_ws_origin(
            "http://127.0.0.1.evil.com:19701",
            Some("127.0.0.1:19701")
        ));
        assert!(!is_allowed_terminal_ws_origin(
            "null",
            Some("127.0.0.1:19701")
        ));
        assert!(!is_allowed_terminal_ws_origin(
            "file:///tmp/x.html",
            Some("127.0.0.1:19701")
        ));

        // Loopback Host header enforcement (required, single, strictly loopback).
        let h_missing = axum::http::HeaderMap::new();
        assert!(!is_loopback_request_headers(&h_missing));

        let mut h_ok = axum::http::HeaderMap::new();
        h_ok.insert("host", "127.0.0.1:19701".parse().unwrap());
        assert!(is_loopback_request_headers(&h_ok));

        let mut h_ipv6 = axum::http::HeaderMap::new();
        h_ipv6.insert("host", "[::1]:19701".parse().unwrap());
        assert!(is_loopback_request_headers(&h_ipv6));

        let mut h_localhost = axum::http::HeaderMap::new();
        h_localhost.insert("host", "localhost".parse().unwrap());
        assert!(is_loopback_request_headers(&h_localhost));

        let mut h_dup = axum::http::HeaderMap::new();
        h_dup.append("host", "127.0.0.1:19701".parse().unwrap());
        h_dup.append("host", "evil.example.com".parse().unwrap());
        assert!(!is_loopback_request_headers(&h_dup));

        let mut h_remote = axum::http::HeaderMap::new();
        h_remote.insert("host", "vps.example.com:19701".parse().unwrap());
        assert!(!is_loopback_request_headers(&h_remote));

        let mut h_fwd = axum::http::HeaderMap::new();
        h_fwd.insert("host", "127.0.0.1:19701".parse().unwrap());
        h_fwd.insert("x-forwarded-for", "203.0.113.10".parse().unwrap());
        assert!(!is_loopback_request_headers(&h_fwd));
    }

    #[test]
    fn max_sessions_cap_and_shutdown_gate_are_enforced() {
        let dir = temp_dir("cap");
        let mgr = EmbeddedTerminalManager::with_max_sessions(2);

        let spawn_sh = || {
            let spec = base_spec(&dir, TerminalToolKind::Shell);
            let resolved = ResolvedPtyCommand {
                program: "/bin/sh".into(),
                args: vec!["-c".into(), "sleep 30".into()],
                cwd: dir.clone(),
                env_set: BTreeMap::new(),
                env_remove: vec![],
            };
            mgr.create_session_with_command(spec, resolved)
        };

        let s1 = spawn_sh().unwrap();
        let s2 = spawn_sh().unwrap();
        let third = spawn_sh();
        assert!(
            matches!(third, Err(TerminalError::TooManySessions(2))),
            "3rd session must fail with TooManySessions(2), got {third:?}"
        );

        mgr.delete_session(&s1.id).unwrap();
        let s3 = spawn_sh().unwrap();
        assert_eq!(mgr.active_count(), 2);

        mgr.shutdown_all();
        assert_eq!(mgr.active_count(), 0);
        assert!(mgr.get_session(&s2.id).is_none());
        assert!(mgr.get_session(&s3.id).is_none());

        // Creating after shutdown_all must fail cleanly.
        assert!(matches!(spawn_sh(), Err(TerminalError::SpawnFailed(_))));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn scrollback_ring_buffer_trims_partial_utf8_boundaries() {
        let mut sb = ScrollbackBuffer::new(8);
        sb.push("a你好世界".as_bytes());
        let snap = sb.snapshot();
        assert!(
            std::str::from_utf8(&snap).is_ok(),
            "snapshot must be valid UTF-8 after boundary trim"
        );
        assert_eq!(std::str::from_utf8(&snap).unwrap(), "世界");
    }

    #[test]
    fn scrollback_ring_buffer_strips_orphaned_ansi_tails_on_truncation() {
        // 1. Truncation slicing mid-CSI (`\x1b[38` dropped, leaving `;2;101;123;131mModel unavailable\nNext line`)
        //    must advance cleanly to `Next line` with zero garbled CSI fragment.
        let payload = b"\x1b[38;2;101;123;131mModel unavailable\nNext line";
        let kept_tail = b";2;101;123;131mModel unavailable\nNext line";
        let mut sb = ScrollbackBuffer::new(kept_tail.len());
        sb.push(payload);
        let snap = String::from_utf8(sb.snapshot()).unwrap();
        assert!(
            !snap.starts_with(";2;101;123;131m"),
            "snapshot must not start with orphaned CSI tail: {snap:?}"
        );
        assert_eq!(snap, "Next line");

        // 2. Truncation slicing mid-CSI without a following newline still strips the CSI tail.
        let single_line = b"xxxx\x1b[38;2;101;123;131mModel unavailable";
        let tail_no_nl = b";2;101;123;131mModel unavailable";
        let mut sb_no_nl = ScrollbackBuffer::new(tail_no_nl.len());
        sb_no_nl.push(single_line);
        assert_eq!(
            String::from_utf8(sb_no_nl.snapshot()).unwrap(),
            "Model unavailable"
        );

        // 3. Truncation slicing right after ESC (`[38;2;...m`) also strips cleanly.
        let after_esc = b"xx\x1b[38;2;101;123;131mHello";
        let tail_bracket = b"[38;2;101;123;131mHello";
        let mut sb_bracket = ScrollbackBuffer::new(tail_bracket.len());
        sb_bracket.push(after_esc);
        assert_eq!(String::from_utf8(sb_bracket.snapshot()).unwrap(), "Hello");

        // 4. Truncation across multiple pushes (ring drain path) also sets `truncated`.
        let mut sb_multi = ScrollbackBuffer::new(kept_tail.len());
        sb_multi.push(b"prefix");
        sb_multi.push(payload);
        assert_eq!(String::from_utf8(sb_multi.snapshot()).unwrap(), "Next line");
    }

    #[test]
    fn scrollback_ring_buffer_preserves_untruncated_digits_and_semicolons() {
        let mut sb = ScrollbackBuffer::new(1024);
        sb.push(b"123;456m\nsecond line");
        assert_eq!(
            String::from_utf8(sb.snapshot()).unwrap(),
            "123;456m\nsecond line"
        );

        // Exact-capacity initial write drops zero bytes, so it must NOT strip leading text.
        let exact = b"123;456m ok";
        let mut sb_exact = ScrollbackBuffer::new(exact.len());
        sb_exact.push(exact);
        assert_eq!(String::from_utf8(sb_exact.snapshot()).unwrap(), "123;456m ok");
    }

    #[test]
    fn ws_ticket_is_single_use_and_bound_to_session() {
        let dir = temp_dir("ticket");
        let mgr = EmbeddedTerminalManager::new();
        let spec = base_spec(&dir, TerminalToolKind::Shell);
        let resolved = ResolvedPtyCommand {
            program: "/bin/sh".into(),
            args: vec!["-c".into(), "sleep 10".into()],
            cwd: dir.clone(),
            env_set: BTreeMap::new(),
            env_remove: vec![],
        };
        let s = mgr.create_session_with_command(spec, resolved).unwrap();
        let ticket = mgr.issue_ws_ticket(&s.id).unwrap();

        assert!(!mgr.consume_ws_ticket("other-session", &ticket));
        assert!(mgr.consume_ws_ticket(&s.id, &ticket));
        assert!(!mgr.consume_ws_ticket(&s.id, &ticket));

        mgr.shutdown_all();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn session_summary_preserves_cross_pool_auto_for_restarts() {
        let dir = temp_dir("auto_restart");
        let mgr = EmbeddedTerminalManager::new();
        let mut spec = base_spec(&dir, TerminalToolKind::Codex);
        spec.cross_pool_auto = true;
        let resolved = ResolvedPtyCommand {
            program: "/bin/sh".into(),
            args: vec!["-c".into(), "sleep 10".into()],
            cwd: dir.clone(),
            env_set: BTreeMap::new(),
            env_remove: vec![],
        };
        let summary = mgr.create_session_with_command(spec, resolved).unwrap();
        assert!(summary.cross_pool_auto, "created summary must preserve cross_pool_auto");
        let listed = mgr.list_sessions();
        assert_eq!(listed.len(), 1);
        assert!(listed[0].cross_pool_auto, "listed summary must preserve cross_pool_auto");
        let json = serde_json::to_value(&listed[0]).unwrap();
        assert_eq!(json["cross_pool_auto"], true);

        mgr.shutdown_all();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn detect_cli_tools_reports_installed_executables_and_missing_bins() {
        let dir = temp_dir("cli_tools");
        let codex_bin = dir.join("codex");
        std::fs::write(&codex_bin, "#!/bin/sh\nexit 0\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = std::fs::metadata(&codex_bin).unwrap().permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&codex_bin, perms).unwrap();
        }
        // Non-executable file should NOT count as installed on Unix.
        let claude_non_exec = dir.join("claude");
        std::fs::write(&claude_non_exec, "not executable").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = std::fs::metadata(&claude_non_exec).unwrap().permissions();
            perms.set_mode(0o644);
            std::fs::set_permissions(&claude_non_exec, perms).unwrap();
        }

        let detected = detect_cli_tools_in_path(&dir.to_string_lossy());
        assert_eq!(detected.len(), 3);
        assert_eq!(detected["codex"].bin, "codex");
        assert!(detected["codex"].installed);
        assert_eq!(
            detected["codex"].path.as_deref(),
            Some(codex_bin.to_string_lossy().as_ref())
        );
        assert_eq!(detected["agy"].bin, "agy");
        assert!(!detected["agy"].installed);
        assert!(detected["agy"].path.is_none());
        assert_eq!(detected["claude"].bin, "claude");
        #[cfg(unix)]
        {
            assert!(!detected["claude"].installed);
            assert!(detected["claude"].path.is_none());
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ansi_osc_stripper_extracts_clean_last_line_and_detects_attention_bells() {
        // 1) Window title OSC 0/2/7 ending with BEL `\x07` must NOT false-trigger attention_bell!
        let mut tracker = PtyOutputTracker::default();
        let osc_title = tracker.feed(b"\x1b]0;zsh - ~/workspace\x07\x1b]7;file://mac/Users/alice\x07\x1b[32mcreek@mac %\x1b[0m ");
        assert!(!osc_title.attention_bell, "OSC 0/7 window title BEL must not trigger attention_bell");
        assert_eq!(osc_title.last_line.as_deref(), Some("creek@mac %"));

        // 2) Outside-OSC BEL `\x07`, OSC 9 (`;\x07` and `\x1b\\`), and OSC 777 MUST trigger attention_bell!
        let raw_bel = tracker.feed(b"Allow running bash command? [y/N] \x07");
        assert!(raw_bel.attention_bell, "outside-OSC BEL must trigger attention_bell");
        assert!(
            raw_bel
                .last_line
                .as_deref()
                .unwrap_or("")
                .contains("Allow running bash command? [y/N]")
        );

        let osc9_bel = tracker.feed(b"\x1b]9;Waiting for user confirmation\x07");
        assert!(osc9_bel.attention_bell, "OSC 9 with BEL must trigger attention_bell");

        let osc9_st = tracker.feed(b"\x1b]9;Task finished\x1b\\");
        assert!(osc9_st.attention_bell, "OSC 9 with ST must trigger attention_bell");

        let osc777 = tracker.feed(b"\x1b]777;notify;Codex;Approval needed\x07");
        assert!(osc777.attention_bell, "OSC 777 must trigger attention_bell");

        // 3) Split UTF-8 CJK + TUI box-drawing borders + CSI cursor-forward `\x1b[1C` + `\r` overwrite.
        let mut tui = PtyOutputTracker::default();
        tui.feed(b"\r\x1b[2KThinking...");
        // Split '确' ([0xE7, 0xA1, 0xAE]) across two chunks inside a boxed TUI prompt:
        tui.feed(b"\r\x1b[2K\xe2\x94\x82 \x1b[1;33m\xe7\xa1");
        let fin = tui.feed(b"\xae\xe8\xae\xa4\x1b[1C\xe6\x89\xa7\xe8\xa1\x8c\xef\xbc\x9f[y/N]\x1b[0m \xe2\x94\x82\r\n\xe2\x95\xb0\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x95\xaf");
        assert_eq!(
            fin.last_line.as_deref(),
            Some("确认 执行？[y/N]"),
            "must decode split UTF-8, convert CSI CUF to space, and skip pure box-drawing footer"
        );
        assert!(tui.rolling_tail_text().len() <= ROLLING_TAIL_MAX_CHARS + 128);

        // 4) UTF-8 safe truncation to <= 120 chars on long multibyte CJK lines.
        let long_cjk = "测".repeat(200);
        let truncated = sanitize_preview_line(&long_cjk).unwrap();
        assert_eq!(truncated.chars().count(), LAST_LINE_MAX_CHARS);
        assert!(truncated.ends_with('…'));
    }

    #[test]
    fn is_blocked_prompt_recognizes_common_interactive_approval_prompts() {
        for prompt in [
            "Allow running bash command? [y/N]",
            "Apply patch to 3 files? (y/n)",
            "Continue installation? (yes/no)",
            "Allow `cargo test` in /workspace?",
            "Please approve tool execution",
            "Do you want to proceed with changes?",
            "Ready to deploy. Proceed?",
            " overwrite existing config? Continue?",
            "Press Enter to continue",
            "❯ 1. Yes, allow once",
            "是否确认执行此操作？",
            "Password:",
            "Enter passphrase for key '/Users/alice/.ssh/id_ed25519':",
        ] {
            assert!(
                is_blocked_prompt(prompt),
                "expected blocked prompt match for: {prompt:?}"
            );
        }

        for non_prompt in [
            "",
            "creek@MacBook-Pro modelcat %",
            "Compiling channel-node v0.2.2",
            "DONE_WORK",
            "test result: ok. 42 passed; 0 failed",
            "All changes approved.",
            "已确认所有测试通过",
            "esc to cancel",
            "Esc to cancel",
            "Generating · 8m27s",
            "Running command...",
        ] {
            assert!(
                !is_blocked_prompt(non_prompt),
                "must NOT match normal output as blocked: {non_prompt:?}"
            );
        }

        // Automated terminal protocol reports must be recognized and ignored as user input.
        assert!(is_terminal_protocol_report(b"\x1b[I"));
        assert!(is_terminal_protocol_report(b"\x1b[O"));
        assert!(is_terminal_protocol_report(b"\x1b[24;1R"));
        assert!(is_terminal_protocol_report(b"\x1b[?62;4c"));
        assert!(is_terminal_protocol_report(b"\x1b[<0;45;12M"));
        assert!(is_terminal_protocol_report(b"\x1b]11;rgb:1414/1616/1818\x07"));
        assert!(!is_terminal_protocol_report(b"y"));
        assert!(!is_terminal_protocol_report(b"\x1b"));
        assert!(!is_terminal_protocol_report(b"\x1b[A"));
    }

    #[test]
    fn semantic_agent_state_lifecycle_shell_echo_blocked_working_done_ack_idle_and_exited() {
        let dir = temp_dir("agent_states");
        let mgr = EmbeddedTerminalManager::new();
        let spec = base_spec(&dir, TerminalToolKind::Shell);
        // Use `stty -echo` + `sleep` so the live PTY never echoes stdin back asynchronously
        // between `write_input(...)` and `summary_at(...)` on loaded CI runners.
        let resolved = ResolvedPtyCommand {
            program: "/bin/sh".into(),
            args: vec![
                "-c".into(),
                "stty -echo 2>/dev/null; printf '__READY__'; exec sleep 60".into(),
            ],
            cwd: dir.clone(),
            env_set: BTreeMap::new(),
            env_remove: vec![],
        };
        let created = mgr.create_session_with_command(spec, resolved).unwrap();
        assert_eq!(created.agent_state, "idle");

        let session = mgr.get_session(&created.id).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        while !String::from_utf8_lossy(&session.snapshot_scrollback()).contains("__READY__") {
            assert!(
                std::time::Instant::now() < deadline,
                "timed out waiting for PTY stty -echo readiness marker"
            );
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        session.acknowledge();
        let t0 = Utc::now();

        // 1) Initial shell prompt output before any submitted command stays `idle`.
        session.record_output_at(b"creek@mac % ".to_vec(), t0);
        assert_eq!(session.summary_at(t0 + chrono::Duration::milliseconds(100)).agent_state, "idle");
        assert_eq!(session.summary_at(t0 + chrono::Duration::seconds(3)).agent_state, "idle");

        // 2) Typing single characters (`l`, `s`) WITHOUT `\r` does NOT arm working/done on echo!
        session.write_input(b"ls").unwrap();
        let t1 = Utc::now();
        session.record_output_at(b"ls".to_vec(), t1 + chrono::Duration::milliseconds(10));
        assert_eq!(
            session.summary_at(t1 + chrono::Duration::milliseconds(200)).agent_state,
            "idle",
            "typing at shell prompt without Enter must stay idle"
        );
        assert_eq!(
            session.summary_at(t1 + chrono::Duration::seconds(3)).agent_state,
            "idle",
            "settled keystroke echo without Enter must not mark done"
        );

        // 3) Submitting a command (`\r`) arms turn -> output marks `working`, then `blocked` on approval prompt!
        session.write_input(b"\r").unwrap();
        let t2 = Utc::now();
        session.record_output_at(
            b"\r\nAllow action? [y/N] ".to_vec(),
            t2 + chrono::Duration::milliseconds(20),
        );
        // Within <350ms settle window (and no bell), state is `working`.
        assert_eq!(
            session.summary_at(t2 + chrono::Duration::milliseconds(120)).agent_state,
            "working"
        );
        // After >=350ms settle, prompt is recognized as `blocked`!
        let s_blocked = session.summary_at(t2 + chrono::Duration::milliseconds(450));
        assert_eq!(s_blocked.agent_state, "blocked");
        assert_eq!(s_blocked.last_line.as_deref(), Some("Allow action? [y/N]"));

        // 4) User answers `y\r` -> immediately clears `blocked`, subsequent output transitions `working` -> `done`!
        session.write_input(b"y\r").unwrap();
        let t3 = Utc::now();
        assert_eq!(
            session.summary_at(t3 + chrono::Duration::milliseconds(10)).agent_state,
            "idle",
            "user input after blocked output must immediately clear blocked state"
        );
        session.record_output_at(
            b"y\r\nBuilding artifact...\r\nDONE_WORK\r\n".to_vec(),
            t3 + chrono::Duration::milliseconds(40),
        );
        assert_eq!(
            session.summary_at(t3 + chrono::Duration::milliseconds(600)).agent_state,
            "working"
        );
        assert_eq!(
            session.summary_at(t3 + chrono::Duration::milliseconds(2100)).agent_state,
            "working",
            "output within WORKING_SETTLE_MS (3500ms) must remain working"
        );
        let s_done = session.summary_at(t3 + chrono::Duration::milliseconds(3700));
        assert_eq!(s_done.agent_state, "done");
        assert_eq!(s_done.last_line.as_deref(), Some("DONE_WORK"));

        // 5) `acknowledge()` transitions `done` -> `idle` ("seen -> idle").
        session.acknowledge();
        assert_eq!(
            session.summary_at(t3 + chrono::Duration::milliseconds(3800)).agent_state,
            "idle"
        );

        // 6) AI tool (`Codex`) burst >32 visible bytes transitions `working` -> `done` even without `\r` input.
        let ai_spec = base_spec(&dir, TerminalToolKind::Codex);
        let ai_resolved = ResolvedPtyCommand {
            program: "/bin/cat".into(),
            args: vec![],
            cwd: dir.clone(),
            env_set: BTreeMap::new(),
            env_remove: vec![],
        };
        let ai_created = mgr.create_session_with_command(ai_spec, ai_resolved).unwrap();
        let ai_session = mgr.get_session(&ai_created.id).unwrap();
        let t4 = Utc::now();
        ai_session.record_output_at(
            b"Analyzing repository and running test suite across crates...\r\nAll checks passed.\r\n"
                .to_vec(),
            t4 + chrono::Duration::milliseconds(100),
        );
        assert_eq!(
            ai_session.summary_at(t4 + chrono::Duration::milliseconds(2500)).agent_state,
            "working"
        );
        assert_eq!(
            ai_session.summary_at(t4 + chrono::Duration::milliseconds(3800)).agent_state,
            "done"
        );

        // 7) Exited session reports `agent_state == "exited"`.
        ai_session.record_exit(Some(0));
        assert_eq!(
            ai_session.summary_at(t4 + chrono::Duration::milliseconds(3900)).agent_state,
            "exited"
        );

        mgr.shutdown_all();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn is_active_working_line_matches_agent_indicators_and_ignores_completed_prose() {
        for active in [
            "Generating · 8m27s",
            "Generating...",
            "Generating…",
            "Running command...",
            "Running tool · 12s",
            "Thinking...",
            "Thinking · 1m05s",
            "Reasoning...",
            "Working · 4s",
            "Compacting conversation…",
            "Waiting for subagent...",
            "esc to cancel",
            "Esc to cancel",
            "Press Esc to cancel",
            "Running command... (esc to cancel)",
            "esc to interrupt · ctrl+t to hide",
            "ctrl+c to interrupt",
            "ctrl-c to interrupt",
            "1 subagent running",
            "2 subagents running · 3m12s",
            "Subagent working...",
            "Waiting for subagent",
            "⠋ Working...",
            "⠙ Generating · 12s",
            "⠹ Reading src/main.rs",
            "✳ Thinking…",
            "✻ Brewing… (1m 12s · esc to interrupt)",
        ] {
            assert!(
                is_active_working_line(active),
                "expected active working line match for: {active:?}"
            );
        }

        for inactive in [
            "",
            "Thought for 31.6s",
            "Worked for 2m 15s",
            "Generated 3 files.",
            "I finished generating the report.",
            "Finished running command.",
            "Done! All tests passed.",
            "Here is the answer.",
            "Working directory: /Users/creek/proj",
            "Reading the documentation helped.",
            "Gemini 4 Neon · medium",
            "~/proj",
            "> ",
            "1 subagent finished in 12s",
            "Subagent completed.",
            "You can press Esc to cancel the operation.",
            "Enter to confirm · Esc to cancel",
            "Allow running rm -rf? [y/n]",
            "请确认是否执行",
        ] {
            assert!(
                !is_active_working_line(inactive),
                "must NOT match inactive/completed/prompt line as active working: {inactive:?}"
            );
        }
    }

    #[test]
    fn agent_state_stays_working_during_subagent_and_transitions_cleanly_on_completion_or_approval() {
        let dir = temp_dir("subagent_working");
        let mgr = EmbeddedTerminalManager::new();
        let spawn_agy = || {
            let spec = base_spec(&dir, TerminalToolKind::Agy);
            let resolved = ResolvedPtyCommand {
                program: "/bin/cat".into(),
                args: vec![],
                cwd: dir.clone(),
                env_set: BTreeMap::new(),
                env_remove: vec![],
            };
            let created = mgr.create_session_with_command(spec, resolved).unwrap();
            mgr.get_session(&created.id).unwrap()
        };

        // 1) "Generating · 8m27s" after 5s silence stays "working" (NOT "done").
        let s1 = spawn_agy();
        let t0 = Utc::now();
        s1.record_output_at(b"\r\x1b[2KGenerating \xc2\xb7 8m27s".to_vec(), t0);
        assert_eq!(
            s1.summary_at(t0 + chrono::Duration::seconds(5)).agent_state,
            "working",
            "Generating · 8m27s must remain working after 5s silence"
        );
        // Safety stall cap (>120s total silence) prevents a frozen spinner from pinning working forever.
        assert_eq!(
            s1.summary_at(t0 + chrono::Duration::seconds(125)).agent_state,
            "done",
            "stale spinner past stall cap must fall back to done"
        );

        // 2) "Running command..." + "esc to cancel" (even above a footer bar) stays "working"
        //    after 5s silence (NOT "blocked" and NOT "done").
        let s2 = spawn_agy();
        let t1 = Utc::now();
        s2.record_output_at(
            b"Running command...\r\nesc to cancel\r\n\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\r\nGemini 4 Neon \xc2\xb7 medium   ~/proj"
                .to_vec(),
            t1,
        );
        let sum2 = s2.summary_at(t1 + chrono::Duration::seconds(5));
        assert_eq!(
            sum2.agent_state, "working",
            "Running command... + esc to cancel above footer must stay working, not blocked/done"
        );
        assert_eq!(
            sum2.last_line.as_deref(),
            Some("Gemini 4 Neon · medium ~/proj")
        );

        // Also verify bare "Running command...\r\nesc to cancel" where `last_line` IS "esc to cancel".
        let s2b = spawn_agy();
        s2b.record_output_at(b"Running command...\r\nesc to cancel".to_vec(), t1);
        assert_eq!(
            s2b.summary_at(t1 + chrono::Duration::seconds(5)).agent_state,
            "working",
            "esc to cancel must stay working (NOT blocked and NOT done)"
        );

        // 3) "1 subagent running" and Braille spinner "⠋ Working..." after 5s silence stay "working".
        let s3 = spawn_agy();
        s3.record_output_at(b"1 subagent running\r\nGemini 4 Neon \xc2\xb7 medium".to_vec(), t1);
        assert_eq!(
            s3.summary_at(t1 + chrono::Duration::seconds(5)).agent_state,
            "working"
        );
        let s3b = spawn_agy();
        s3b.record_output_at("⠋ Working...".as_bytes().to_vec(), t1);
        assert_eq!(
            s3b.summary_at(t1 + chrono::Duration::seconds(5)).agent_state,
            "working"
        );

        // 4) Completed turn ("Done! All tests passed.\n> ") after WORKING_SETTLE_MS transitions cleanly to "done",
        //    even right after an active working spinner.
        let s4 = spawn_agy();
        s4.record_output_at(b"Generating \xc2\xb7 0m12s\r\nesc to cancel\r\n".to_vec(), t1);
        assert_eq!(
            s4.summary_at(t1 + chrono::Duration::seconds(5)).agent_state,
            "working"
        );
        let t_finish = t1 + chrono::Duration::seconds(6);
        s4.record_output_at(b"Done! All tests passed.\r\n> ".to_vec(), t_finish);
        assert_eq!(
            s4.summary_at(t_finish + chrono::Duration::seconds(1)).agent_state,
            "working"
        );
        assert_eq!(
            s4.summary_at(t_finish + chrono::Duration::milliseconds(3600)).agent_state,
            "done",
            "completed turn must transition cleanly to done after WORKING_SETTLE_MS"
        );

        // 4b) TUI redraw that clears spinner and renders only idle prompt + footer also clears working indicator.
        let s4b = spawn_agy();
        s4b.record_output_at(b"Generating \xc2\xb7 0m12s\r\nesc to cancel\r\n".to_vec(), t1);
        let t_redraw = t1 + chrono::Duration::milliseconds(600);
        s4b.record_output_at(
            b"\x1b[20;1H\x1b[2K> \r\n\x1b[2KGemini 4 Neon \xc2\xb7 medium".to_vec(),
            t_redraw,
        );
        assert_eq!(
            s4b.summary_at(t_redraw + chrono::Duration::milliseconds(3600)).agent_state,
            "done",
            "idle prompt/footer redraw without spinner must transition cleanly to done"
        );

        // 5) Past-tense "Thought for 31.6s\nHere is the answer." transitions cleanly to "done" (NOT stuck in working).
        let s5 = spawn_agy();
        s5.record_output_at(b"Thought for 31.6s\r\nHere is the answer.\r\n".to_vec(), t1);
        assert_eq!(
            s5.summary_at(t1 + chrono::Duration::milliseconds(3600)).agent_state,
            "done",
            "past-tense Thought for 31.6s must not stick in working"
        );

        // 6) Real interactive approval prompts still transition cleanly to "blocked".
        let s6 = spawn_agy();
        s6.record_output_at(b"Allow running rm -rf? [y/n]".to_vec(), t1);
        assert_eq!(
            s6.summary_at(t1 + chrono::Duration::milliseconds(450)).agent_state,
            "blocked"
        );

        let s6b = spawn_agy();
        s6b.record_output_at("请确认是否执行".as_bytes().to_vec(), t1);
        assert_eq!(
            s6b.summary_at(t1 + chrono::Duration::milliseconds(450)).agent_state,
            "blocked"
        );

        mgr.shutdown_all();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_pty_command_and_session_summary_preserve_skip_permissions() {
        let dir = temp_dir("skip-perms-pty");
        let bin_dir = dir.join("bin");
        std::fs::create_dir_all(&bin_dir).unwrap();
        let _ = make_fake_bin(&bin_dir, "agy");
        let _ = make_fake_bin(&bin_dir, "codex");
        let _ = make_fake_bin(&bin_dir, "claude");
        let search_path = bin_dir.to_string_lossy().into_owned();

        // Default OFF emits no skip-permissions flag for any tool.
        for (tool, flag) in [
            (TerminalToolKind::Agy, crate::agy_launcher::AGY_SKIP_PERMISSIONS_ARG),
            (TerminalToolKind::Codex, crate::agy_launcher::CODEX_SKIP_PERMISSIONS_ARG),
            (TerminalToolKind::Claude, crate::agy_launcher::CLAUDE_SKIP_PERMISSIONS_ARG),
        ] {
            let off_spec = base_spec(&dir, tool);
            let off_cmd = resolve_pty_command_with_path(&off_spec, &search_path).unwrap();
            assert!(
                !off_cmd.args.iter().any(|a| a == flag),
                "tool {:?} should omit {} when skip_permissions=false",
                tool,
                flag
            );

            let mut on_spec = base_spec(&dir, tool);
            on_spec.skip_permissions = true;
            let on_cmd = resolve_pty_command_with_path(&on_spec, &search_path).unwrap();
            assert_eq!(
                on_cmd.args.iter().filter(|a| a.as_str() == flag).count(),
                1,
                "tool {:?} should emit {} once when skip_permissions=true",
                tool,
                flag
            );
        }

        // Session summary preserves `skip_permissions` for restart flows (and keeps Shell=false).
        let mgr = EmbeddedTerminalManager::new();
        let mut codex_spec = base_spec(&dir, TerminalToolKind::Codex);
        codex_spec.skip_permissions = true;
        let summary = mgr
            .create_session_with_command(
                codex_spec,
                ResolvedPtyCommand {
                    program: "/bin/cat".into(),
                    args: vec![],
                    cwd: dir.clone(),
                    env_set: BTreeMap::new(),
                    env_remove: vec![],
                },
            )
            .unwrap();
        assert!(summary.skip_permissions);
        let listed = mgr.list_sessions();
        assert_eq!(listed.len(), 1);
        assert!(listed[0].skip_permissions);

        // Simulated restart carries `skip_permissions` from summary into new spec & summary.
        let mut restarted_spec = base_spec(&dir, listed[0].tool_kind);
        restarted_spec.skip_permissions = listed[0].skip_permissions;
        let restarted_cmd = resolve_pty_command_with_path(&restarted_spec, &search_path).unwrap();
        assert!(restarted_cmd
            .args
            .iter()
            .any(|a| a == crate::agy_launcher::CODEX_SKIP_PERMISSIONS_ARG));
        let restarted_summary = mgr
            .create_session_with_command(
                restarted_spec,
                ResolvedPtyCommand {
                    program: "/bin/cat".into(),
                    args: vec![],
                    cwd: dir.clone(),
                    env_set: BTreeMap::new(),
                    env_remove: vec![],
                },
            )
            .unwrap();
        assert!(restarted_summary.skip_permissions);

        // Shell sessions always normalize skip_permissions to false.
        let mut shell_spec = base_spec(&dir, TerminalToolKind::Shell);
        shell_spec.skip_permissions = true;
        let shell_summary = mgr
            .create_session_with_command(
                shell_spec,
                ResolvedPtyCommand {
                    program: "/bin/cat".into(),
                    args: vec![],
                    cwd: dir.clone(),
                    env_set: BTreeMap::new(),
                    env_remove: vec![],
                },
            )
            .unwrap();
        assert!(!shell_summary.skip_permissions);

        mgr.shutdown_all();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn terminal_mode_state_tracks_split_chunks_multi_param_disable_kitty_and_ris() {
        let mut modes = TerminalModeState::default();
        assert!(modes.mode_preamble().is_empty());
        assert!(!modes.kitty_keyboard_active());

        // 1) Split chunk across ESC/CSI digits: `\x1b[?20` + `04h`
        modes.feed(b"\x1b[?20");
        assert!(modes.mode_preamble().is_empty());
        modes.feed(b"04h");
        assert_eq!(modes.mode_preamble(), b"\x1b[?2004h");

        // 2) Multi-param DECSET `\x1b[?1003;1006;2004;1049;1;1004h` + ordering check
        modes.feed(b"\x1b[?1003;1006;2004;1049;1;1004h");
        assert_eq!(
            modes.mode_preamble(),
            b"\x1b[?1049h\x1b[?1h\x1b[?1003h\x1b[?1004h\x1b[?1006h\x1b[?2004h"
        );

        // 3) OSC title strings (BEL and ST terminated) must NOT clobber tracked modes
        modes.feed(b"\x1b]0;fake [?2004l title\x07\x1b]2;another title\x1b\\");
        assert!(modes.bracketed_paste);
        assert!(modes.alt_screen);

        // 4) Disable bracketed paste `\x1b[?2004l` and clear alt screen via `?47l` / `?1047l`
        modes.feed(b"\x1b[?2004l");
        assert!(!modes.bracketed_paste);
        modes.feed(b"\x1b[?47l");
        assert!(!modes.alt_screen);
        modes.feed(b"\x1b[?1049h");
        assert!(modes.alt_screen);
        modes.feed(b"\x1b[?1047l");
        assert!(!modes.alt_screen);

        // 5) Kitty keyboard protocol push/pop/set/query + modifyOtherKeys
        modes.feed(b"\x1b[>4;2m\x1b[>1u");
        assert!(modes.kitty_keyboard_active());
        assert_eq!(
            String::from_utf8(modes.mode_preamble()).unwrap(),
            "\x1b[?1h\x1b[?1003h\x1b[?1004h\x1b[?1006h\x1b[>4;2m\x1b[>1u"
        );
        modes.feed(b"\x1b[>5u");
        assert_eq!(modes.kitty_flags(), 5);
        modes.feed(b"\x1b[<u");
        assert_eq!(modes.kitty_flags(), 1);
        modes.feed(b"\x1b[=4;2u"); // OR bit 4 -> 5
        assert_eq!(modes.kitty_flags(), 5);
        modes.feed(b"\x1b[=1;3u"); // AND-NOT bit 1 -> 4
        assert_eq!(modes.kitty_flags(), 4);
        modes.feed(b"\x1b[<u\x1b[>4;0m");
        assert_eq!(modes.kitty_flags(), 0);
        assert!(modes.modify_other_keys.is_none());
        assert!(!modes.kitty_keyboard_active());

        // Kitty query `\x1b[?u` marks kitty_keyboard_active without emitting synthetic >Nu
        modes.feed(b"\x1b[?u");
        assert!(modes.kitty_keyboard_active());
        assert!(!String::from_utf8(modes.mode_preamble()).unwrap().contains(">0u"));

        // 6) RIS full reset `\x1bc` clears all tracked active modes
        modes.feed(b"\x1bc");
        assert!(modes.mode_preamble().is_empty());
        assert!(!modes.kitty_keyboard_active());

        // 7) Malformed overlong CSI (> MAX_MODE_CSI_PARAMS) must be dropped cleanly
        //    rather than applying the truncated 128-byte prefix.
        let mut overlong = b"\x1b[?2004;".to_vec();
        overlong.extend(std::iter::repeat_n(b'0', MAX_MODE_CSI_PARAMS + 16));
        overlong.push(b'h');
        modes.feed(&overlong);
        assert!(
            !modes.bracketed_paste,
            "overlong CSI (>128 param bytes) must be dropped on final byte"
        );
        // Subsequent normal CSI after an overlong sequence must still parse normally.
        modes.feed(b"\x1b[?2004h");
        assert!(modes.bracketed_paste);
    }

    #[test]
    fn snapshot_with_modes_preserves_boot_modes_after_scrollback_eviction() {
        assert_eq!(SCROLLBACK_CAPACITY_BYTES, 512 * 1024);
        assert_eq!(BROADCAST_CAPACITY, 2048);

        let mut sb = ScrollbackBuffer::new(SCROLLBACK_CAPACITY_BYTES);
        // Pre-TUI normal-buffer output followed by TUI boot enabling alt screen, SGR mouse,
        // bracketed paste, and Kitty keyboard.
        let initial_bytes =
            b"PRE_TUI_NORMAL_LINE\n\x1b[?1049h\x1b[?1003;1006;2004h\x1b[>1uBOOT_BANNER\n";
        sb.push(initial_bytes);

        // Non-truncated: full byte history (including pre-TUI normal-buffer output before ?1049h)
        // is already verbatim inside `snap`; snapshot_with_modes MUST NOT prepend ?1049h early.
        let non_truncated_snap = sb.snapshot_with_modes();
        assert_eq!(
            non_truncated_snap, initial_bytes,
            "non-truncated snapshot_with_modes must not prepend mode preamble ahead of pre-TUI output"
        );

        // Flood > 512 KiB of output so the boot banner & original escape sequences are completely evicted.
        let chunk = "A".repeat(4095) + "\n";
        for _ in 0..160 {
            sb.push(chunk.as_bytes());
        }
        sb.push(b"FINAL_TAIL_LINE\n");

        let raw_snap = sb.snapshot();
        let raw_text = String::from_utf8_lossy(&raw_snap);
        assert!(
            !raw_text.contains("BOOT_BANNER"),
            "boot banner must be evicted after >512 KiB flood"
        );
        assert!(
            !raw_text.contains("\x1b[?2004h"),
            "raw scrollback should no longer contain evicted boot ?2004h"
        );

        let full_snap = sb.snapshot_with_modes();
        let expected_preamble = b"\x1b[?1049h\x1b[?1003h\x1b[?1006h\x1b[?2004h\x1b[>1u";
        assert!(
            full_snap.starts_with(expected_preamble),
            "snapshot_with_modes must prepend active mode preamble after >512 KiB eviction, got prefix: {:?}",
            String::from_utf8_lossy(&full_snap[..full_snap.len().min(64)])
        );
        assert!(String::from_utf8_lossy(&full_snap).contains("FINAL_TAIL_LINE"));

        // Also verify TerminalSession::subscribe(), resync_scrollback(), snapshot_with_modes(),
        // and summary().kitty_keyboard_active propagate the tracked modes end-to-end.
        let dir = temp_dir("mode-preamble-session");
        let mgr = EmbeddedTerminalManager::new();
        let spec = base_spec(&dir, TerminalToolKind::Codex);
        let created = mgr
            .create_session_with_command(
                spec,
                ResolvedPtyCommand {
                    program: "/bin/cat".into(),
                    args: vec![],
                    cwd: dir.clone(),
                    env_set: BTreeMap::new(),
                    env_remove: vec![],
                },
            )
            .unwrap();
        let session = mgr.get_session(&created.id).unwrap();
        assert!(!session.summary().kitty_keyboard_active);
        session.record_output(b"\x1b[?1049h\x1b[?2004h\x1b[>1uSESSION_START\n".to_vec());
        assert!(session.summary().kitty_keyboard_active);
        for _ in 0..160 {
            session.record_output(chunk.as_bytes().to_vec());
        }
        session.record_output(b"SESSION_TAIL\n".to_vec());

        let expected_session_preamble = b"\x1b[?1049h\x1b[?2004h\x1b[>1u";
        let snap_modes = session.snapshot_with_modes();
        assert!(snap_modes.starts_with(expected_session_preamble));
        let sub = session.subscribe();
        assert!(sub.scrollback.starts_with(expected_session_preamble));
        let (resync_snap, _rx, _status) = session.resync_scrollback();
        assert!(resync_snap.starts_with(expected_session_preamble));

        drop(sub);
        mgr.shutdown_all();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
