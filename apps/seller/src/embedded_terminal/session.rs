use std::io::Write;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU16, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use portable_pty::{ChildKiller, MasterPty, PtySize};
use tokio::sync::broadcast;

use super::artifacts::SessionArtifactRecord;
use super::manager::{clamp_cols, clamp_rows};
use super::state_detect::{
    classify_screen_diff, diff_changed_screen_lines, extract_meaningful_preview_line_for_tool,
    is_active_working_line_for_tool, is_blocked_prompt, is_terminal_protocol_report,
    is_tui_footer_or_chrome_line, sanitize_preview_line,
    tail_has_active_working_indicator_for_tool, ScreenDiffKind, ACTIVE_WORKING_STALL_TIMEOUT_MS,
    AI_OUTPUT_BURST_VISIBLE_BYTES, BLOCKED_SETTLE_MS, POST_INPUT_ECHO_GUARD_MS,
    RECENT_TAIL_LINE_LIMIT, WORKING_SETTLE_MS, WORKING_SPLIT_FRAME_COALESCE_MS,
};
use super::stream_align::StreamResyncAligner;
use super::tool_indicators::{
    tail_has_active_background_indicator, ACTIVE_BACKGROUND_TASK_STALL_TIMEOUT_MS,
};
use super::types::{
    TerminalError, TerminalEvent, TerminalSessionSummary, TerminalStatus, TerminalToolKind,
    KILL_GRACE_TIMEOUT,
};
#[cfg(unix)]
use super::types::{kill, SIGKILL, SIGTERM};
use super::vt_screen::{sanitize_meaningful_osc_title, VtScreen};

pub const REDRAW_NUDGE_DELAY: Duration = Duration::from_millis(60);
const REDRAW_NUDGE_COOLDOWN: Duration = Duration::from_secs(2);
const REDRAW_NUDGE_STATE_SUPPRESS_MS: i64 = 900;
const FLOOD_SCREEN_SCAN_MIN_INTERVAL_MS: i64 = 100;
const FLOOD_SCREEN_SCAN_QUIET_RESET_MS: i64 = 250;
const FLOOD_SCAN_BURST_GRACE_CHUNKS: u32 = 4;
const FLOOD_SCAN_MIN_BYTES: u32 = 16 * 1024;

/// Pending 1-column PTY resize bounce scheduled when reattaching to a running TUI at unchanged
/// dimensions so macOS `TIOCSWINSZ` actually delivers a real column-change `SIGWINCH` /
/// Node.js `process.stdout` `'resize'` event (plain `kill(-pid, SIGWINCH)` is ignored by Ink).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RedrawNudgePlan {
    pub bounce_cols: u16,
    pub target_cols: u16,
    pub target_rows: u16,
    pub resize_gen: u64,
}

pub(super) struct SessionMeta {
    pub(super) status: TerminalStatus,
    pub(super) last_output_at: DateTime<Utc>,
    pub(super) last_input_at: DateTime<Utc>,
    pub(super) input_after_last_output: bool,
    pub(super) has_worked_since_ack: bool,
    pub(super) acknowledged: bool,
    pub(super) attention_bell: bool,
    pub(super) command_armed: bool,
    pub(super) visible_bytes_since_input: usize,
    pub(super) last_line: Option<String>,
    pub(super) active_working_indicator: bool,
    pub(super) last_working_indicator_at: Option<DateTime<Utc>>,
    pub(super) active_background_task_indicator: bool,
    pub(super) last_background_task_indicator_at: Option<DateTime<Utc>>,
    pub(super) prev_screen_lines: Vec<String>,
    pub(super) pending_sync_visible_bytes: usize,
    pub(super) pending_sync_had_erase: bool,
    pub(super) pending_sync_timer_tick: bool,
    pub(super) pending_sync_chunk_lines: Vec<String>,
    pub(super) resize_gen: u64,
    pub(super) last_redraw_nudge_at: Option<Instant>,
    pub(super) redraw_nudge_suppress_until: Option<DateTime<Utc>>,
    pub(super) unread_since: Option<DateTime<Utc>>,
    pub(super) active_subscribers: usize,
}

fn is_approval_option_or_hint_line(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return true;
    }
    let stripped = trimmed
        .trim_start_matches(|c: char| matches!(c, '❯' | '›' | '>' | '●' | '○' | '•' | '*' | '-' | ' '));
    let mut chars = stripped.chars();
    if let Some(first) = chars.next() {
        if first.is_ascii_digit() && matches!(chars.next(), Some('.' | ')' | ':')) {
            return true;
        }
    }
    let lower = trimmed.to_ascii_lowercase();
    lower.contains("esc to cancel")
        || lower.contains("enter to confirm")
        || lower.contains("enter to select")
        || lower.contains("arrow keys")
        || lower.starts_with("use ↑")
        || lower.starts_with("press ")
}

fn find_active_blocked_line_for_tool(tool: TerminalToolKind, lines: &[String]) -> Option<String> {
    let tail_start = lines.len().saturating_sub(RECENT_TAIL_LINE_LIMIT);
    let tail = &lines[tail_start..];
    let pos = tail.iter().rposition(|l| is_blocked_prompt(l))?;
    // Only treat as an active blocked prompt if any trailing lines below it are
    // approval menu options/hints (e.g. `❯ 1. Yes`, `2. No`) or idle TUI footer chrome
    // (e.g. `? for shortcuts   Gemini 4 Neon · high`), NOT new work output or active spinners!
    if tail[pos + 1..].iter().all(|l| {
        is_approval_option_or_hint_line(l)
            || (!is_active_working_line_for_tool(tool, l) && is_tui_footer_or_chrome_line(l))
    }) {
        sanitize_preview_line(&tail[pos])
    } else {
        None
    }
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
    //    `esc to cancel`, Braille spinner) within the 2-minute stall safety cap, OR an
    //    explicit tool-specific live background-agent / background-task indicator
    //    (e.g. Agy `1 subagent · /agents`, Claude `1 background agent · ↓ to manage`,
    //    Codex `1 background terminal` / `2 agents running`) within the 30-minute safety cap.
    let active_working_fresh = meta.active_working_indicator
        && meta.last_working_indicator_at.is_some_and(|ts| {
            now.signed_duration_since(ts).num_milliseconds().max(0)
                < ACTIVE_WORKING_STALL_TIMEOUT_MS
        });
    let active_background_fresh = meta.active_background_task_indicator
        && meta.last_background_task_indicator_at.is_some_and(|ts| {
            now.signed_duration_since(ts).num_milliseconds().max(0)
                < ACTIVE_BACKGROUND_TASK_STALL_TIMEOUT_MS
        });
    if meta.has_worked_since_ack
        && (since_output_ms < WORKING_SETTLE_MS || active_working_fresh || active_background_fresh)
    {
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
    pub(super) child_pid: Option<u32>,
    pub(super) meta: Mutex<SessionMeta>,
    pub(super) osc_title: Arc<Mutex<Option<String>>>,
    pub(super) vt_screen: Mutex<VtScreen>,
    pub(super) cols: AtomicU16,
    pub(super) rows: AtomicU16,
    pub(super) kitty_keyboard_active: AtomicBool,
    /// Lock-free flood-scan throttling state (avoids touching `meta` before `vt_screen`,
    /// preserving strict acyclic lock order `vt_screen -> meta`).
    pub(super) last_screen_scan_ms: AtomicI64,
    pub(super) flood_chunks_since_scan: AtomicU32,
    pub(super) flood_bytes_since_scan: AtomicU32,
    pub(super) already_working: AtomicBool,
    pub(super) full_screen_scan_count: AtomicU64,
    pub(super) events: broadcast::Sender<TerminalEvent>,
    pub(super) pty_master: Mutex<Box<dyn MasterPty + Send>>,
    pub(super) pty_writer: Mutex<Option<Box<dyn Write + Send>>>,
    pub(super) child_killer: Mutex<Option<Box<dyn ChildKiller + Send + Sync>>>,
    pub(super) exited: AtomicBool,
    pub(super) exit_signal: (Mutex<bool>, Condvar),
}

/// Atomic resync snapshot + fresh broadcast receiver + mid-sequence stream aligner.
pub struct TerminalResync {
    pub scrollback: Vec<u8>,
    pub receiver: broadcast::Receiver<TerminalEvent>,
    pub status: TerminalStatus,
    pub cols: u16,
    pub rows: u16,
    pub aligner: StreamResyncAligner,
}

/// Active subscription handle that decrements `active_subscribers` on drop.
pub struct TerminalSubscription {
    session: Arc<TerminalSession>,
    pub scrollback: Vec<u8>,
    pub cols: u16,
    pub rows: u16,
    pub status: TerminalStatus,
    pub receiver: broadcast::Receiver<TerminalEvent>,
    pub aligner: StreamResyncAligner,
}

impl TerminalSubscription {
    /// Filter a live output chunk through this subscription's mid-sequence resync aligner.
    #[inline]
    pub fn filter_output(&mut self, bytes: Vec<u8>) -> Option<Vec<u8>> {
        self.aligner.filter(bytes)
    }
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
        // Read the shared OSC title handle directly without contending on `vt_screen`,
        // dropping its lock immediately before acquiring `meta`.
        let osc_title = {
            let raw = self
                .osc_title
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            raw.as_deref()
                .and_then(|s| sanitize_meaningful_osc_title(s, self.tool_kind, &self.cwd))
        };
        let meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        let (status, exit_code) = match meta.status {
            TerminalStatus::Running => ("running".to_owned(), None),
            TerminalStatus::Exited(code) => ("exited".to_owned(), code),
        };
        let agent_state = compute_agent_state(self.tool_kind, &meta, now).to_owned();
        TerminalSessionSummary {
            id: self.id.clone(),
            title: self.title.clone(),
            osc_title,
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
            cols: self.cols(),
            rows: self.rows(),
        }
    }

    pub fn cols(&self) -> u16 {
        self.cols.load(Ordering::Acquire)
    }

    pub fn rows(&self) -> u16 {
        self.rows.load(Ordering::Acquire)
    }

    pub fn kitty_keyboard_active(&self) -> bool {
        self.kitty_keyboard_active.load(Ordering::Acquire)
    }

    #[cfg(test)]
    pub(crate) fn full_screen_scan_count(&self) -> u64 {
        self.full_screen_scan_count.load(Ordering::Acquire)
    }

    pub(super) fn reset_flood_scan_throttle(&self) {
        self.last_screen_scan_ms.store(i64::MIN, Ordering::Release);
        self.flood_chunks_since_scan.store(0, Ordering::Release);
        self.flood_bytes_since_scan.store(0, Ordering::Release);
        self.already_working.store(false, Ordering::Release);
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
        meta.active_background_task_indicator = false;
        meta.last_background_task_indicator_at = None;
        meta.unread_since = None;
        self.reset_flood_scan_throttle();
    }

    /// Atomically snapshot current VT screen + scrollback (with active mode preamble) and
    /// subscribe a fresh broadcast receiver under the same `vt_screen` lock so lagged clients
    /// never replay buffered chunks twice or lose boot-time terminal modes.
    pub fn resync_scrollback(
        &self,
    ) -> (Vec<u8>, broadcast::Receiver<TerminalEvent>, TerminalStatus) {
        let resync = self.resync_scrollback_with_size();
        (resync.scrollback, resync.receiver, resync.status)
    }

    /// Atomically snapshot VT screen + scrollback alongside the live `(cols, rows)` dimensions
    /// and a [`StreamResyncAligner`] matching that exact snapshot cut point.
    pub(crate) fn resync_scrollback_with_size(&self) -> TerminalResync {
        let (scrollback, cols, rows, receiver, aligner) = {
            let mut vt = self.vt_screen.lock().unwrap_or_else(|e| e.into_inner());
            let rx = self.events.subscribe();
            let snap = vt.serialize_ansi_snapshot();
            let aligner = StreamResyncAligner::new(vt.stream_boundary_state());
            (snap, vt.cols(), vt.rows(), rx, aligner)
        };
        let status = self.meta.lock().unwrap_or_else(|e| e.into_inner()).status;
        TerminalResync {
            scrollback,
            receiver,
            status,
            cols,
            rows,
            aligner,
        }
    }

    /// Snapshot rendered scrollback + visible screen lines (clean SGR text without terminal
    /// mode switches or cursor jumps, suitable for HTTP `/scrollback` and `modelcat term logs`).
    pub fn snapshot_scrollback(&self) -> Vec<u8> {
        self.vt_screen
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .serialize_scrollback_text()
    }

    /// Snapshot full lossless VT screen + scrollback with exact cursor position and active modes.
    pub fn snapshot_with_modes(&self) -> Vec<u8> {
        self.vt_screen
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .serialize_ansi_snapshot()
    }

    /// Extract deduplicated session file artifacts (most-recent-first) from the server-side
    /// VT grid (scrollback + visible rows), including OSC 8 `file://` links and soft-wrapped
    /// plain-text file paths.
    pub fn list_artifacts(&self) -> Vec<SessionArtifactRecord> {
        self.vt_screen
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .extract_artifacts()
    }

    /// Atomically snapshot VT screen + scrollback (with active modes) and subscribe to live
    /// events without losing bytes or splicing mid-sequence escape/UTF-8 tails.
    pub fn subscribe(self: &Arc<Self>) -> TerminalSubscription {
        let (scrollback, cols, rows, receiver, aligner) = {
            let mut vt = self.vt_screen.lock().unwrap_or_else(|e| e.into_inner());
            let rx = self.events.subscribe();
            let snap = vt.serialize_ansi_snapshot();
            let aligner = StreamResyncAligner::new(vt.stream_boundary_state());
            (snap, vt.cols(), vt.rows(), rx, aligner)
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
            cols,
            rows,
            status,
            receiver,
            aligner,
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
            meta.active_background_task_indicator = false;
            meta.last_background_task_indicator_at = None;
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
            self.reset_flood_scan_throttle();
        }

        writer
            .write_all(data)
            .map_err(|e| TerminalError::Io(format!("写入终端输入失败：{e}")))?;
        let _ = writer.flush();
        Ok(())
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), TerminalError> {
        let _ = self.resize_with_redraw_nudge(cols, rows, false)?;
        Ok(())
    }

    /// Resize the PTY (and server-side `VtScreen`), or — when `redraw == true` and dimensions
    /// are unchanged on an eligible running TUI session — perform step 1 of a guarded 1-column
    /// PTY bounce (`cols -> cols - 1`, restored to `cols` after [`REDRAW_NUDGE_DELAY`] via
    /// [`Self::finish_redraw_nudge`]) so Node.js / Ink / ratatui / vim receive a real column
    /// change event and repaint cleanly.
    pub fn resize_with_redraw_nudge(
        &self,
        cols: u16,
        rows: u16,
        redraw: bool,
    ) -> Result<Option<RedrawNudgePlan>, TerminalError> {
        let clamped_cols = clamp_cols(cols);
        let clamped_rows = clamp_rows(rows);

        if !redraw {
            let master = self.pty_master.lock().unwrap_or_else(|e| e.into_inner());
            if self.exited.load(Ordering::Acquire) {
                return Ok(None);
            }
            master
                .resize(PtySize {
                    rows: clamped_rows,
                    cols: clamped_cols,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .map_err(|e| TerminalError::Io(format!("调整终端尺寸失败：{e}")))?;
            {
                let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
                meta.resize_gen = meta.resize_gen.wrapping_add(1);
            }
            drop(master);
            self.cols.store(clamped_cols, Ordering::Release);
            self.rows.store(clamped_rows, Ordering::Release);
            self.vt_screen
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .resize(clamped_cols, clamped_rows);
            return Ok(None);
        }

        // Read VT eligibility before acquiring `pty_master` -> `meta` to keep lock ordering acyclic.
        let (has_output, has_tui_modes) = {
            let vt = self.vt_screen.lock().unwrap_or_else(|e| e.into_inner());
            (vt.has_received_output(), vt.has_tui_modes())
        };
        let tui_eligible =
            has_output && (self.tool_kind != TerminalToolKind::Shell || has_tui_modes);

        let master = self.pty_master.lock().unwrap_or_else(|e| e.into_inner());
        if self.exited.load(Ordering::Acquire) {
            return Ok(None);
        }
        let prev_cols = self.cols.load(Ordering::Acquire);
        let prev_rows = self.rows.load(Ordering::Acquire);
        let same_size = prev_cols == clamped_cols && prev_rows == clamped_rows;

        if !same_size {
            master
                .resize(PtySize {
                    rows: clamped_rows,
                    cols: clamped_cols,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .map_err(|e| TerminalError::Io(format!("调整终端尺寸失败：{e}")))?;
            {
                let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
                meta.resize_gen = meta.resize_gen.wrapping_add(1);
            }
            drop(master);
            self.cols.store(clamped_cols, Ordering::Release);
            self.rows.store(clamped_rows, Ordering::Release);
            self.vt_screen
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .resize(clamped_cols, clamped_rows);
            return Ok(None);
        }

        let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        let cooled_down = meta
            .last_redraw_nudge_at
            .is_none_or(|prev| now.saturating_duration_since(prev) >= REDRAW_NUDGE_COOLDOWN);
        if !tui_eligible || !cooled_down {
            return Ok(None);
        }

        // Prefer shrinking by 1 column so any intermediate frame emitted during the 60ms bounce
        // is strictly narrower than `clamped_cols` and never wraps on the server VT or client.
        let bounce_cols = if clamped_cols > 20 {
            clamped_cols - 1
        } else {
            clamped_cols + 1
        };
        master
            .resize(PtySize {
                rows: clamped_rows,
                cols: bounce_cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| TerminalError::Io(format!("调整终端尺寸失败：{e}")))?;
        meta.resize_gen = meta.resize_gen.wrapping_add(1);
        meta.last_redraw_nudge_at = Some(now);
        meta.redraw_nudge_suppress_until =
            Some(Utc::now() + chrono::Duration::milliseconds(REDRAW_NUDGE_STATE_SUPPRESS_MS));
        let plan = RedrawNudgePlan {
            bounce_cols,
            target_cols: clamped_cols,
            target_rows: clamped_rows,
            resize_gen: meta.resize_gen,
        };
        Ok(Some(plan))
    }

    /// Complete a redraw nudge started by [`Self::resize_with_redraw_nudge`], restoring the PTY
    /// to `plan.target_cols × plan.target_rows` ONLY if no newer resize superseded `plan.resize_gen`.
    pub fn finish_redraw_nudge(&self, plan: RedrawNudgePlan) -> Result<bool, TerminalError> {
        let master = self.pty_master.lock().unwrap_or_else(|e| e.into_inner());
        if self.exited.load(Ordering::Acquire) {
            return Ok(false);
        }
        let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        if meta.resize_gen != plan.resize_gen {
            return Ok(false);
        }
        master
            .resize(PtySize {
                rows: plan.target_rows,
                cols: plan.target_cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| TerminalError::Io(format!("调整终端尺寸失败：{e}")))?;
        meta.resize_gen = meta.resize_gen.wrapping_add(1);
        meta.redraw_nudge_suppress_until =
            Some(Utc::now() + chrono::Duration::milliseconds(REDRAW_NUDGE_STATE_SUPPRESS_MS));
        Ok(true)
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

    #[cfg(test)]
    pub(crate) fn inject_test_output(&self, chunk: Vec<u8>) {
        self.record_output(chunk);
    }

    pub(super) fn record_output(&self, chunk: Vec<u8>) {
        self.record_output_at(chunk, Utc::now());
    }

    pub(super) fn record_output_at(&self, chunk: Vec<u8>, now: DateTime<Utc>) {
        // Decide lock-free whether we can skip full-screen agent-state extraction during
        // sustained floods (e.g. `yes`). First `FLOOD_SCAN_BURST_GRACE_CHUNKS` chunks of any
        // burst always scan, attention bells always force a scan inside `vt_screen`, and
        // sustained floods still rescan every `FLOOD_SCREEN_SCAN_MIN_INTERVAL_MS`.
        let now_ms = now.timestamp_millis();
        let chunk_len_u32 = u32::try_from(chunk.len()).unwrap_or(u32::MAX);
        let last_scan_ms = self.last_screen_scan_ms.load(Ordering::Acquire);
        let burst_chunks = self.flood_chunks_since_scan.load(Ordering::Acquire);
        let burst_bytes = self.flood_bytes_since_scan.load(Ordering::Acquire);
        let is_already_working = self.already_working.load(Ordering::Acquire);
        let within_scan_interval = last_scan_ms != i64::MIN
            && now_ms >= last_scan_ms
            && now_ms.saturating_sub(last_scan_ms) < FLOOD_SCREEN_SCAN_MIN_INTERVAL_MS;
        let extract_screen = !(is_already_working
            && within_scan_interval
            && burst_chunks >= FLOOD_SCAN_BURST_GRACE_CHUNKS
            && burst_bytes >= FLOOD_SCAN_MIN_BYTES);

        // Feed the real server-side VT emulator and broadcast atomically under `vt_screen`
        // lock (no nested locks, zero chunk clone, exact subscribe/resync synchronization).
        let outcome = {
            let mut vt = self.vt_screen.lock().unwrap_or_else(|e| e.into_inner());
            let outcome = vt.feed_with_screen_extract(&chunk, extract_screen);
            let _ = self.events.send(TerminalEvent::Output(chunk));
            outcome
        };
        self.kitty_keyboard_active
            .store(outcome.kitty_keyboard_active, Ordering::Release);

        let scan = outcome.scan;
        let screen = outcome.screen;
        let did_extract_screen = outcome.did_extract_screen;
        if did_extract_screen {
            self.full_screen_scan_count.fetch_add(1, Ordering::Relaxed);
        }

        let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());

        // If `vte` is buffering an incomplete `?2026h` synchronized update frame, accumulate
        // scan stats until ESU (`?2026l`) flushes so split sync frames never get misclassified
        // as control-only (still honor attention bells immediately).
        if screen.sync_pending && !scan.attention_bell {
            meta.pending_sync_visible_bytes = meta
                .pending_sync_visible_bytes
                .saturating_add(scan.visible_bytes);
            meta.pending_sync_had_erase |= scan.had_erase;
            meta.pending_sync_timer_tick |= scan.has_differential_timer_tick;
            if !scan.chunk_lines.is_empty() {
                meta.pending_sync_chunk_lines.extend(scan.chunk_lines);
                if meta.pending_sync_chunk_lines.len() > 64 {
                    let drop_n = meta.pending_sync_chunk_lines.len() - 64;
                    meta.pending_sync_chunk_lines.drain(..drop_n);
                }
            }
            return;
        }

        if !did_extract_screen {
            let effective_visible_bytes = scan
                .visible_bytes
                .saturating_add(std::mem::take(&mut meta.pending_sync_visible_bytes));
            let _ = std::mem::take(&mut meta.pending_sync_had_erase);
            let _ = std::mem::take(&mut meta.pending_sync_timer_tick);
            meta.pending_sync_chunk_lines.clear();
            if effective_visible_bytes > 0 {
                meta.last_output_at = now;
                meta.input_after_last_output = false;
                meta.visible_bytes_since_input = meta
                    .visible_bytes_since_input
                    .saturating_add(effective_visible_bytes);
                if meta.active_subscribers == 0 && meta.unread_since.is_none() {
                    meta.unread_since = Some(now);
                }
            }
            return;
        }

        let effective_visible_bytes = scan
            .visible_bytes
            .saturating_add(std::mem::take(&mut meta.pending_sync_visible_bytes));
        let effective_had_erase =
            scan.had_erase || std::mem::take(&mut meta.pending_sync_had_erase);
        let effective_timer_tick = scan.has_differential_timer_tick
            || std::mem::take(&mut meta.pending_sync_timer_tick);
        let mut effective_chunk_lines = std::mem::take(&mut meta.pending_sync_chunk_lines);
        effective_chunk_lines.extend(scan.chunk_lines);

        let screen_diff = classify_screen_diff(&meta.prev_screen_lines, &screen.visible_lines);
        let changed_lines = diff_changed_screen_lines(&meta.prev_screen_lines, &screen.visible_lines);
        meta.prev_screen_lines = screen.visible_lines.clone();

        let matched_blocked_line = find_active_blocked_line_for_tool(self.tool_kind, &changed_lines)
            .or_else(|| find_active_blocked_line_for_tool(self.tool_kind, &effective_chunk_lines));
        let screen_has_blocked = matched_blocked_line.is_some();

        let chunk_is_timer_only = !scan.attention_bell
            && !screen_has_blocked
            && (screen_diff == ScreenDiffKind::TimerOnly
                || (effective_timer_tick && effective_chunk_lines.is_empty()));

        let chunk_is_control_only = !scan.attention_bell
            && !screen_has_blocked
            && !chunk_is_timer_only
            && !effective_had_erase
            && (effective_visible_bytes == 0
                || (screen_diff == ScreenDiffKind::Unchanged && effective_chunk_lines.is_empty()));

        let chunk_is_non_substantive = chunk_is_timer_only || chunk_is_control_only;

        let had_input_before_chunk = meta.input_after_last_output;
        if !chunk_is_non_substantive
            || (chunk_is_timer_only
                && (meta.active_working_indicator || meta.active_background_task_indicator))
        {
            meta.last_output_at = now;
            meta.input_after_last_output = false;
        }

        if let Some(blocked_line) = matched_blocked_line {
            meta.last_line = Some(blocked_line);
        } else if !chunk_is_non_substantive && !changed_lines.is_empty() {
            let next_last_line =
                extract_meaningful_preview_line_for_tool(self.tool_kind, &changed_lines).or_else(
                    || {
                        if meta.last_line.is_none()
                            || (had_input_before_chunk
                                && meta.last_line.as_deref().is_some_and(is_blocked_prompt))
                        {
                            changed_lines
                                .last()
                                .and_then(|l| sanitize_preview_line(l))
                        } else {
                            None
                        }
                    },
                );
            if next_last_line.is_some() {
                meta.last_line = next_last_line;
            }
        } else if !chunk_is_non_substantive && meta.last_line.is_none() {
            let fallback =
                extract_meaningful_preview_line_for_tool(self.tool_kind, &screen.visible_lines)
                    .or_else(|| {
                        screen
                            .visible_lines
                            .last()
                            .and_then(|l| sanitize_preview_line(l))
                    })
                    .or(scan.last_line);
            if fallback.is_some() {
                meta.last_line = fallback;
            }
        }

        let screen_tail_has_working = !screen_has_blocked
            && tail_has_active_working_indicator_for_tool(self.tool_kind, &screen.bottom_tail_lines);
        let changed_has_working = !screen_has_blocked
            && !chunk_is_non_substantive
            && tail_has_active_working_indicator_for_tool(self.tool_kind, &changed_lines);
        let screen_tail_has_background = !screen_has_blocked
            && tail_has_active_background_indicator(self.tool_kind, &screen.bottom_tail_lines);
        let changed_has_background = !screen_has_blocked
            && !chunk_is_non_substantive
            && tail_has_active_background_indicator(self.tool_kind, &changed_lines);
        let can_track_working = self.tool_kind != TerminalToolKind::Shell || meta.command_armed;
        let since_working_ms = meta
            .last_working_indicator_at
            .map(|ts| now.signed_duration_since(ts).num_milliseconds().max(0));
        let since_background_ms = meta
            .last_background_task_indicator_at
            .map(|ts| now.signed_duration_since(ts).num_milliseconds().max(0));

        if can_track_working
            && (changed_has_working
                || (screen_tail_has_working && (!chunk_is_non_substantive || chunk_is_timer_only))
                || (chunk_is_timer_only && meta.active_working_indicator))
        {
            meta.active_working_indicator = true;
            meta.last_working_indicator_at = Some(now);
        } else if meta.active_working_indicator {
            if !screen_tail_has_working
                && (!changed_lines.is_empty()
                    || effective_had_erase
                    || since_working_ms.is_some_and(|ms| ms >= WORKING_SPLIT_FRAME_COALESCE_MS))
            {
                meta.active_working_indicator = false;
                meta.last_working_indicator_at = None;
            }
        }

        if can_track_working
            && (changed_has_background
                || (screen_tail_has_background
                    && (!chunk_is_non_substantive || chunk_is_timer_only))
                || (chunk_is_timer_only && meta.active_background_task_indicator))
        {
            meta.active_background_task_indicator = true;
            meta.last_background_task_indicator_at = Some(now);
        } else if meta.active_background_task_indicator {
            if !screen_tail_has_background
                && (!changed_lines.is_empty()
                    || effective_had_erase
                    || since_background_ms.is_some_and(|ms| ms >= WORKING_SPLIT_FRAME_COALESCE_MS))
            {
                meta.active_background_task_indicator = false;
                meta.last_background_task_indicator_at = None;
            }
        }

        if scan.attention_bell {
            meta.attention_bell = true;
            meta.has_worked_since_ack = true;
            meta.acknowledged = false;
        }
        let suppress_redraw_state = meta
            .redraw_nudge_suppress_until
            .is_some_and(|until| now <= until)
            && !meta.command_armed
            && !changed_has_working
            && !screen_tail_has_working
            && !screen_has_blocked
            && !scan.attention_bell;
        let ignore_timer_burst = (chunk_is_timer_only
            && !meta.active_working_indicator
            && !meta.active_background_task_indicator)
            || chunk_is_control_only
            || suppress_redraw_state;
        if effective_visible_bytes > 0 && !ignore_timer_burst {
            meta.visible_bytes_since_input = meta
                .visible_bytes_since_input
                .saturating_add(effective_visible_bytes);
            let since_input_ms = now
                .signed_duration_since(meta.last_input_at)
                .num_milliseconds()
                .max(0);
            let activates_work = if meta.command_armed {
                true
            } else if self.tool_kind != TerminalToolKind::Shell {
                changed_has_working
                    || (screen_tail_has_working && !chunk_is_non_substantive)
                    || meta.visible_bytes_since_input > AI_OUTPUT_BURST_VISIBLE_BYTES
                    || (since_input_ms > POST_INPUT_ECHO_GUARD_MS && effective_visible_bytes > 8)
            } else {
                false
            };
            if activates_work {
                meta.has_worked_since_ack = true;
                meta.acknowledged = false;
            }
        }
        if !ignore_timer_burst && meta.active_subscribers == 0 && meta.unread_since.is_none() {
            meta.unread_since = Some(now);
        }

        // Sync lock-free flood throttle atomics after full-screen scan completes.
        self.already_working
            .store(meta.has_worked_since_ack, Ordering::Release);
        self.last_screen_scan_ms.store(now_ms, Ordering::Release);
        let quiet_reset = last_scan_ms == i64::MIN
            || now_ms < last_scan_ms
            || now_ms.saturating_sub(last_scan_ms) >= FLOOD_SCREEN_SCAN_QUIET_RESET_MS;
        let (next_burst_chunks, next_burst_bytes) = if quiet_reset {
            (1, chunk_len_u32.min(FLOOD_SCAN_MIN_BYTES))
        } else {
            (
                burst_chunks
                    .saturating_add(1)
                    .min(FLOOD_SCAN_BURST_GRACE_CHUNKS),
                burst_bytes
                    .saturating_add(chunk_len_u32)
                    .min(FLOOD_SCAN_MIN_BYTES),
            )
        };
        self.flood_chunks_since_scan
            .store(next_burst_chunks, Ordering::Release);
        self.flood_bytes_since_scan
            .store(next_burst_bytes, Ordering::Release);
    }

    pub(super) fn record_exit(&self, code: Option<i32>) {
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

