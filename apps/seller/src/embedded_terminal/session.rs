use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use portable_pty::{ChildKiller, MasterPty, PtySize};
use tokio::sync::broadcast;

use super::ansi::PtyOutputTracker;
use super::manager::{clamp_cols, clamp_rows};
use super::scrollback::ScrollbackBuffer;
use super::state_detect::{
    is_blocked_prompt, is_preview_polluting_line, is_terminal_protocol_report,
    tail_has_active_working_indicator, ACTIVE_WORKING_STALL_TIMEOUT_MS,
    AI_OUTPUT_BURST_VISIBLE_BYTES, BLOCKED_SETTLE_MS, POST_INPUT_ECHO_GUARD_MS,
    RECENT_TAIL_LINE_LIMIT, WORKING_SETTLE_MS, WORKING_SPLIT_FRAME_COALESCE_MS,
};
use super::types::{
    TerminalError, TerminalEvent, TerminalSessionSummary, TerminalStatus, TerminalToolKind,
    KILL_GRACE_TIMEOUT, REDRAW_NUDGE_COOLDOWN, REDRAW_NUDGE_STATE_SUPPRESS_MS,
};
#[cfg(unix)]
use super::types::{kill, SIGKILL, SIGTERM};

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
    pub(super) output_tracker: PtyOutputTracker,
    pub(super) unread_since: Option<DateTime<Utc>>,
    pub(super) active_subscribers: usize,
    pub(super) cols: u16,
    pub(super) rows: u16,
    pub(super) resize_gen: u64,
    pub(super) last_redraw_nudge_at: Option<Instant>,
    pub(super) redraw_nudge_suppress_until: Option<DateTime<Utc>>,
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
    pub(super) child_pid: Option<u32>,
    pub(super) meta: Mutex<SessionMeta>,
    pub(super) scrollback: Mutex<ScrollbackBuffer>,
    pub(super) kitty_keyboard_active: AtomicBool,
    pub(super) events: broadcast::Sender<TerminalEvent>,
    pub(super) pty_master: Mutex<Box<dyn MasterPty + Send>>,
    pub(super) pty_writer: Mutex<Option<Box<dyn Write + Send>>>,
    pub(super) child_killer: Mutex<Option<Box<dyn ChildKiller + Send + Sync>>>,
    pub(super) exited: AtomicBool,
    pub(super) exit_signal: (Mutex<bool>, Condvar),
}

/// Active subscription handle that decrements `active_subscribers` on drop.
pub struct TerminalSubscription {
    session: Arc<TerminalSession>,
    pub scrollback: Vec<u8>,
    pub status: TerminalStatus,
    pub cols: u16,
    pub rows: u16,
    pub truncated: bool,
    pub receiver: broadcast::Receiver<TerminalEvent>,
}

/// Snapshot returned when resyncing a lagged WebSocket subscriber.
pub struct TerminalResyncSnapshot {
    pub scrollback: Vec<u8>,
    pub receiver: broadcast::Receiver<TerminalEvent>,
    pub status: TerminalStatus,
    pub cols: u16,
    pub rows: u16,
    pub truncated: bool,
}

/// Deferred restore plan for a 1-column PTY resize bounce (`cols -> bounce_cols -> cols`)
/// that forces differential TUIs (Ink/Node, ratatui, vim) to perform a clean full redraw
/// when a client reconnects at identical viewport dimensions.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RedrawNudgePlan {
    pub bounce_cols: u16,
    pub target_cols: u16,
    pub target_rows: u16,
    pub resize_gen: u64,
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
            cols: meta.cols,
            rows: meta.rows,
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
        let snap = self.resync_scrollback_detailed();
        (snap.scrollback, snap.receiver, snap.status)
    }

    /// Detailed variant of [`Self::resync_scrollback`] that also reports the PTY `(cols, rows)`
    /// and whether the scrollback ring buffer was truncated.
    pub fn resync_scrollback_detailed(&self) -> TerminalResyncSnapshot {
        let (scrollback, truncated, receiver) = {
            let sb = self.scrollback.lock().unwrap_or_else(|e| e.into_inner());
            let rx = self.events.subscribe();
            (sb.snapshot_with_modes(), sb.is_truncated(), rx)
        };
        let (status, cols, rows) = {
            let meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            (meta.status, meta.cols, meta.rows)
        };
        TerminalResyncSnapshot {
            scrollback,
            receiver,
            status,
            cols,
            rows,
            truncated,
        }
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
        let (scrollback, truncated, receiver) = {
            let sb = self.scrollback.lock().unwrap_or_else(|e| e.into_inner());
            let rx = self.events.subscribe();
            (sb.snapshot_with_modes(), sb.is_truncated(), rx)
        };
        let (status, cols, rows) = {
            let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            meta.active_subscribers += 1;
            meta.unread_since = None;
            (meta.status, meta.cols, meta.rows)
        };
        TerminalSubscription {
            session: Arc::clone(self),
            scrollback,
            status,
            cols,
            rows,
            truncated,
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
            meta.redraw_nudge_suppress_until = None;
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
        // Lock ordering: always acquire `pty_master` before `meta` (never reversed).
        let master = self.pty_master.lock().unwrap_or_else(|e| e.into_inner());
        if self.exited.load(Ordering::Acquire) {
            return Ok(());
        }
        master
            .resize(PtySize {
                rows: clamped_rows,
                cols: clamped_cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| TerminalError::Io(format!("调整终端尺寸失败：{e}")))?;
        let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        meta.cols = clamped_cols;
        meta.rows = clamped_rows;
        meta.resize_gen = meta.resize_gen.wrapping_add(1);
        Ok(())
    }

    /// Resize PTY and, when `allow_redraw_nudge` is true and the target dimensions match the
    /// live PTY dimensions on an eligible TUI session with existing output, initiate a temporary
    /// 1-column resize bounce (`cols -> cols - 1`, or `20 -> 21` at minimum width) so macOS
    /// `TIOCSWINSZ` emits `SIGWINCH` and Node.js/Ink/ratatui TUIs observe a real column change
    /// and perform a clean full redraw. Call [`Self::finish_redraw_nudge`] after
    /// `REDRAW_NUDGE_DELAY` to restore the target dimensions.
    pub fn resize_with_redraw_nudge(
        &self,
        cols: u16,
        rows: u16,
        allow_redraw_nudge: bool,
    ) -> Result<Option<RedrawNudgePlan>, TerminalError> {
        if !allow_redraw_nudge {
            self.resize(cols, rows)?;
            return Ok(None);
        }

        let clamped_cols = clamp_cols(cols);
        let clamped_rows = clamp_rows(rows);

        // Read scrollback/mode flags BEFORE taking `pty_master` / `meta` to keep lock ordering acyclic.
        let (has_output, has_tui_modes) = {
            let sb = self.scrollback.lock().unwrap_or_else(|e| e.into_inner());
            (sb.has_output(), sb.modes.has_tui_modes())
        };
        let tui_eligible =
            has_output && (self.tool_kind != TerminalToolKind::Shell || has_tui_modes);

        let master = self.pty_master.lock().unwrap_or_else(|e| e.into_inner());
        if self.exited.load(Ordering::Acquire) {
            return Ok(None);
        }
        let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        let same_size = meta.cols == clamped_cols && meta.rows == clamped_rows;
        if !same_size {
            master
                .resize(PtySize {
                    rows: clamped_rows,
                    cols: clamped_cols,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .map_err(|e| TerminalError::Io(format!("调整终端尺寸失败：{e}")))?;
            meta.cols = clamped_cols;
            meta.rows = clamped_rows;
            meta.resize_gen = meta.resize_gen.wrapping_add(1);
            return Ok(None);
        }

        let now = Instant::now();
        let cooled_down = meta
            .last_redraw_nudge_at
            .is_none_or(|prev| now.saturating_duration_since(prev) >= REDRAW_NUDGE_COOLDOWN);
        if !tui_eligible || !cooled_down {
            return Ok(None);
        }

        // Prefer shrinking by 1 column so any intermediate frame emitted during the 60ms bounce
        // is strictly narrower than the client's `clamped_cols` viewport and never wraps.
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
        meta.cols = plan.target_cols;
        meta.rows = plan.target_rows;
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

    pub(super) fn record_output(&self, chunk: Vec<u8>) {
        self.record_output_at(chunk, Utc::now());
    }

    pub(super) fn record_output_at(&self, chunk: Vec<u8>, now: DateTime<Utc>) {
        let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        let scan = meta.output_tracker.feed(&chunk);
        let chunk_has_blocked = scan
            .chunk_lines
            .iter()
            .rev()
            .take(RECENT_TAIL_LINE_LIMIT)
            .any(|l| is_blocked_prompt(l));
        let chunk_is_timer_only = !scan.attention_bell
            && !chunk_has_blocked
            && scan.has_differential_timer_tick
            && scan.chunk_lines.is_empty();
        let chunk_is_control_only = !scan.attention_bell
            && !scan.had_erase
            && scan.visible_bytes == 0
            && scan.chunk_lines.is_empty()
            && !scan.has_differential_timer_tick;
        let chunk_is_non_substantive = chunk_is_timer_only || chunk_is_control_only;
        let had_input_since_output = meta.input_after_last_output;
        if !chunk_is_non_substantive || (chunk_is_timer_only && meta.active_working_indicator) {
            meta.last_output_at = now;
            meta.input_after_last_output = false;
        }
        if !chunk_is_non_substantive && !scan.chunk_lines.is_empty() {
            let next_last_line = scan
                .chunk_lines
                .iter()
                .rev()
                .find(|l| !is_preview_polluting_line(l))
                .cloned()
                .or_else(|| {
                    if meta.last_line.is_none()
                        || (had_input_since_output
                            && meta.last_line.as_deref().is_some_and(is_blocked_prompt))
                    {
                        scan.chunk_lines.last().cloned()
                    } else {
                        None
                    }
                });
            if next_last_line.is_some() {
                meta.last_line = next_last_line;
            }
        } else if !chunk_is_non_substantive && meta.last_line.is_none() {
            if let Some(fallback) = scan.last_line {
                meta.last_line = Some(fallback);
            }
        }
        let chunk_has_working = !chunk_has_blocked
            && !chunk_is_non_substantive
            && tail_has_active_working_indicator(&scan.chunk_lines);
        let tail_has_working =
            !chunk_has_blocked && tail_has_active_working_indicator(&scan.recent_lines);
        let can_track_working = self.tool_kind != TerminalToolKind::Shell || meta.command_armed;
        let since_working_ms = meta
            .last_working_indicator_at
            .map(|ts| now.signed_duration_since(ts).num_milliseconds().max(0));

        if can_track_working
            && (chunk_has_working || (chunk_is_timer_only && meta.active_working_indicator))
        {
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
        let suppress_redraw_state = meta
            .redraw_nudge_suppress_until
            .is_some_and(|until| now <= until)
            && !meta.command_armed
            && !chunk_has_working
            && !chunk_has_blocked
            && !scan.attention_bell;
        let ignore_timer_burst = (chunk_is_timer_only && !meta.active_working_indicator)
            || chunk_is_control_only
            || suppress_redraw_state;
        if scan.visible_bytes > 0 && !ignore_timer_burst {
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
        if !ignore_timer_burst && meta.active_subscribers == 0 && meta.unread_since.is_none() {
            meta.unread_since = Some(now);
        }
        drop(meta);

        let mut sb = self.scrollback.lock().unwrap_or_else(|e| e.into_inner());
        sb.push(&chunk);
        self.kitty_keyboard_active
            .store(sb.modes.kitty_keyboard_active(), Ordering::Release);
        let _ = self.events.send(TerminalEvent::Output(chunk));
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

