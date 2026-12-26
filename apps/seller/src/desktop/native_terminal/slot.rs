//! Per-session native terminal slot state, warm session pool reconciliation,
//! WebSocket inbound dispatch, and post-resize clear-screen coalescing.

use super::{
    normalize_host_id, NativeTerminalSlotRect, SlotPoolKey, ACTIVITY_EMIT_MIN_INTERVAL_MS,
    RESIZE_BLANK_DETECT_WINDOW, RESIZE_HOLD_MAX_DURATION, RESIZE_HOLD_SPARSE_MAX_DURATION,
    RESIZE_HOLD_SUBSEQUENT_SETTLE_MS,
};
use channel_node::native_terminal::grid::TerminalGrid;
use channel_node::native_terminal::ws_client::{WsInbound, WsOutbound};
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};
use tauri::Emitter;

/// Minimum interval between scheduled background renders (8ms ~= 120 FPS ProMotion ceiling).
/// Guarantees high-rate PTY bursts (e.g. `yes`) cannot saturate AppKit's main-thread event loop.
pub(super) const RENDER_MIN_INTERVAL: Duration = Duration::from_millis(8);

/// Computes how long to defer the next scheduled render so bursts pace smoothly to `min_interval`
/// while idle / interactive frames render with 0ms latency.
pub(super) fn compute_render_delay(
    last_render: Option<Instant>,
    now: Instant,
    min_interval: Duration,
) -> Duration {
    match last_render {
        None => Duration::ZERO,
        Some(prev) => min_interval.saturating_sub(now.saturating_duration_since(prev)),
    }
}

#[cfg(target_os = "macos")]
use channel_node::native_terminal::ffi::{
    modelcat_metal_view_copy_utf8, modelcat_metal_view_destroy, modelcat_metal_view_update_frame,
};

pub(super) struct SlotInner {
    pub(super) slot_id: String,
    pub(super) grid: TerminalGrid,
    pub(super) viewport_cols: usize,
    pub(super) viewport_rows: usize,
    pub(super) visible: bool,
    pub(super) focused: bool,
    pub(super) replaying: bool,
    pub(super) expects_replay_done: bool,
    pub(super) exit_notice_shown: bool,
    pub(super) font_size: f64,
    pub(super) last_active_seq: u64,
    pub(super) show_fps_hud: bool,
    pub(super) last_pty_resize_at: Option<Instant>,
    pub(super) pre_resize_non_blank_rows: usize,
    pub(super) resize_hold_until: Option<Instant>,
    pub(super) resize_hold_content_started_at: Option<Instant>,
    pub(super) resize_hold_saw_blank: bool,
    pub(super) resize_flush_gen: u64,
    pub(super) resize_flush_task: Option<tauri::async_runtime::JoinHandle<()>>,
    pub(super) live_resizing: bool,
    #[cfg(target_os = "macos")]
    pub(super) view_ptr: usize,
    #[cfg(target_os = "macos")]
    pub(super) ctx_ptr: usize,
}

#[derive(Default, Debug, PartialEq, Eq)]
pub(super) struct SlotInboundEffects {
    pub(super) pty_writes: Vec<Vec<u8>>,
    pub(super) clipboard_write: Option<String>,
    pub(super) resize_to_send: Option<(u16, u16, bool)>,
    pub(super) schedule_render: bool,
    /// `(flush_generation, delay_ms)` minted under `SlotInner` lock to eliminate lock-gap races.
    pub(super) arm_resize_flush: Option<(u64, u64)>,
    pub(super) emit_activity_throttled: bool,
    pub(super) emit_activity_immediate: bool,
}

/// Detects when a post-resize viewport frame is blank or severely sparse compared to the
/// pre-resize content (e.g. an Ink/React TUI emitting `\x1b[2J` followed by a 1–2 line footer
/// frame before repainting the full UI 80–900ms later).
pub(super) fn is_post_resize_sparse(pre_rows: usize, cur_rows: usize) -> bool {
    (pre_rows > 0 && cur_rows == 0)
        || (pre_rows >= 4 && (cur_rows <= 2 || cur_rows.saturating_mul(4) < pre_rows))
}

impl SlotInner {
    pub(super) fn apply_viewport_resize(&mut self, cols: usize, rows: usize) -> bool {
        let c = cols.clamp(2, 500);
        let r = rows.clamp(1, 200);
        self.viewport_cols = c;
        self.viewport_rows = r;
        if self.replaying {
            // ReplayDone will resize the grid to `(viewport_cols, viewport_rows)` and send resize.
            false
        } else {
            self.grid.resize(c, r)
        }
    }

    pub(super) fn abort_resize_flush_locked(&mut self) {
        self.resize_flush_gen = self.resize_flush_gen.wrapping_add(1);
        if let Some(handle) = self.resize_flush_task.take() {
            handle.abort();
        }
    }

    fn mint_resize_flush_gen_locked(&mut self) -> u64 {
        self.abort_resize_flush_locked();
        self.resize_flush_gen
    }

    pub(super) fn note_pty_resize_sent_with_pre_rows(&mut self, now: Instant, pre_rows: usize) {
        // Preserve the larger pre-resize row count if a second resize arrives while already
        // holding a blank/sparse transitional frame so we don't clobber it with 0 or 1.
        let preserve_prev = self.resize_hold_saw_blank
            || self
                .last_pty_resize_at
                .is_some_and(|t| now.saturating_duration_since(t) <= RESIZE_BLANK_DETECT_WINDOW);
        if preserve_prev {
            self.pre_resize_non_blank_rows = self.pre_resize_non_blank_rows.max(pre_rows);
        } else {
            self.pre_resize_non_blank_rows = pre_rows;
        }
        self.last_pty_resize_at = Some(now);
        self.resize_hold_until = None;
        self.resize_hold_content_started_at = None;
        self.resize_hold_saw_blank = false;
        self.abort_resize_flush_locked();
    }

    #[cfg(test)]
    pub(super) fn note_pty_resize_sent(&mut self, now: Instant) {
        let pre_rows = self.grid.visible_non_blank_row_count();
        self.note_pty_resize_sent_with_pre_rows(now, pre_rows);
    }

    /// If `alacritty_terminal::Term::resize` itself collapsed visible rows into a blank/sparse
    /// state right after a resize, immediately arm the hold cap timer instead of flashing the
    /// collapsed frame to Metal.
    pub(super) fn begin_sparse_resize_hold_if_needed(&mut self, now: Instant) -> Option<(u64, u64)> {
        if self.replaying {
            return None;
        }
        let cur_rows = self.grid.visible_non_blank_row_count();
        if is_post_resize_sparse(self.pre_resize_non_blank_rows, cur_rows) {
            self.resize_hold_saw_blank = true;
            self.resize_hold_content_started_at = None;
            self.resize_hold_until = Some(now + RESIZE_HOLD_SPARSE_MAX_DURATION);
            let gen = self.mint_resize_flush_gen_locked();
            return Some((gen, RESIZE_HOLD_SPARSE_MAX_DURATION.as_millis() as u64));
        }
        None
    }

    /// Cancels any active post-resize clear-screen hold (e.g. on immediate user input).
    /// Atomically invalidates and aborts any pending flush timer while holding `SlotInner`'s lock.
    /// Returns `true` if a hold was active and suppressed pending output.
    pub(super) fn cancel_resize_hold(&mut self) -> bool {
        let was_holding = self.resize_hold_saw_blank || self.resize_hold_until.is_some();
        self.resize_hold_saw_blank = false;
        self.resize_hold_until = None;
        self.resize_hold_content_started_at = None;
        self.last_pty_resize_at = None;
        self.pre_resize_non_blank_rows = 0;
        self.abort_resize_flush_locked();
        was_holding
    }

    pub(super) fn is_holding_resize_repaint_at(&self, now: Instant) -> bool {
        if !self.resize_hold_saw_blank {
            return false;
        }
        let effective_until = if let Some(content_started) = self.resize_hold_content_started_at {
            content_started + RESIZE_HOLD_MAX_DURATION
        } else {
            let Some(until) = self.resize_hold_until else {
                return false;
            };
            until
        };
        now < effective_until
    }

    pub(super) fn should_suppress_render_at(&self, now: Instant) -> bool {
        !self.visible || self.live_resizing || self.is_holding_resize_repaint_at(now)
    }

    pub(super) fn apply_ws_inbound(&mut self, msg: WsInbound) -> SlotInboundEffects {
        self.apply_ws_inbound_at(msg, Instant::now())
    }

    pub(super) fn apply_ws_inbound_at(
        &mut self,
        msg: WsInbound,
        now: Instant,
    ) -> SlotInboundEffects {
        let mut fx = SlotInboundEffects::default();
        match msg {
            WsInbound::Output(bytes) => {
                let events = self.grid.feed(&bytes);
                let is_replaying = self.replaying;
                let allow_osc52 = !is_replaying && self.focused && self.visible;
                // Backward compatibility with older remote SSH servers that do not send
                // `replay_bytes` / `replay_done`: clear `replaying` after the first binary
                // scrollback chunk and restore viewport dimensions so live PTY replies & OSC 52 work.
                if is_replaying && !self.expects_replay_done {
                    self.replaying = false;
                    self.grid.resize(self.viewport_cols, self.viewport_rows);
                }
                if !is_replaying {
                    fx.pty_writes = events
                        .pty_writes
                        .into_iter()
                        .map(String::into_bytes)
                        .collect();
                }
                if allow_osc52 && !events.clipboard_writes.is_empty() {
                    fx.clipboard_write = events.clipboard_writes.into_iter().last();
                }
                if events.had_output {
                    fx.emit_activity_throttled = true;
                    // Suppress intermediate renders during bounded VtScreen snapshot replay
                    // so opening a session paints once cleanly on ReplayDone without scrolling top-to-bottom.
                    if !(is_replaying && self.expects_replay_done) {
                        let cur_rows = self.grid.visible_non_blank_row_count();
                        let sparse =
                            is_post_resize_sparse(self.pre_resize_non_blank_rows, cur_rows);
                        if self.resize_hold_saw_blank {
                            if let Some(until) = self.resize_hold_until {
                                let effective_until = if sparse {
                                    until
                                } else {
                                    let started = *self
                                        .resize_hold_content_started_at
                                        .get_or_insert(now);
                                    // Once non-sparse repainted content starts arriving, bound
                                    // streaming coalescing to RESIZE_HOLD_MAX_DURATION (450ms)
                                    // while still letting slow TUIs that took 600–1100ms to start
                                    // repainting coalesce for 35ms cleanly.
                                    started + RESIZE_HOLD_MAX_DURATION
                                };
                                if now < effective_until {
                                    let cap_rem_ms = effective_until
                                        .saturating_duration_since(now)
                                        .as_millis()
                                        .max(1) as u64;
                                    // While the viewport is still blank or sparse (e.g. 1-line
                                    // Ink transitional footer), wait up to the 1200ms sparse cap
                                    // instead of prematurely flashing a blank screen at 450ms.
                                    // Once non-sparse content arrives, coalesce for 35ms.
                                    let delay_ms = if sparse {
                                        cap_rem_ms
                                    } else {
                                        RESIZE_HOLD_SUBSEQUENT_SETTLE_MS.min(cap_rem_ms)
                                    };
                                    let gen = self.mint_resize_flush_gen_locked();
                                    fx.arm_resize_flush = Some((gen, delay_ms));
                                } else {
                                    self.resize_hold_saw_blank = false;
                                    self.resize_hold_until = None;
                                    self.resize_hold_content_started_at = None;
                                    self.last_pty_resize_at = None;
                                    self.pre_resize_non_blank_rows = 0;
                                    self.abort_resize_flush_locked();
                                    fx.schedule_render = true;
                                }
                            } else {
                                self.resize_hold_saw_blank = false;
                                self.resize_hold_content_started_at = None;
                                self.last_pty_resize_at = None;
                                self.pre_resize_non_blank_rows = 0;
                                self.abort_resize_flush_locked();
                                fx.schedule_render = true;
                            }
                        } else if !self.replaying
                            && self.last_pty_resize_at.is_some_and(|t| {
                                now.saturating_duration_since(t) <= RESIZE_BLANK_DETECT_WINDOW
                            })
                            && sparse
                        {
                            // TUI just emitted `\x1b[2J` clear-screen or a 1–2 line sparse
                            // transitional frame right after PTY resize. Hold rendering until
                            // full repainted content settles (35ms) or the 1200ms sparse safety
                            // cap expires so slow Ink TUIs never flash a blank screen.
                            self.resize_hold_saw_blank = true;
                            self.resize_hold_content_started_at = None;
                            self.resize_hold_until = Some(now + RESIZE_HOLD_SPARSE_MAX_DURATION);
                            let gen = self.mint_resize_flush_gen_locked();
                            fx.arm_resize_flush =
                                Some((gen, RESIZE_HOLD_SPARSE_MAX_DURATION.as_millis() as u64));
                        } else {
                            fx.schedule_render = true;
                        }
                    }
                }
            }
            WsInbound::Reset {
                cols,
                rows,
                expects_replay_done,
            } => {
                self.replaying = true;
                self.expects_replay_done = expects_replay_done;
                self.exit_notice_shown = false;
                let _ = self.cancel_resize_hold();
                self.grid.reset();
                if let (Some(sc), Some(sr)) = (cols, rows) {
                    self.grid
                        .resize((sc as usize).clamp(2, 500), (sr as usize).clamp(1, 200));
                }
                if !expects_replay_done {
                    fx.schedule_render = true;
                }
            }
            WsInbound::Connected => {
                self.replaying = true;
                self.expects_replay_done = false;
                fx.schedule_render = true;
            }
            WsInbound::Ready {
                cols,
                rows,
                expects_replay_done,
            } => {
                self.replaying = true;
                self.expects_replay_done = expects_replay_done;
                if let (Some(sc), Some(sr)) = (cols, rows) {
                    // Temporarily align grid to server PTY dimensions so the incoming VtScreen
                    // binary snapshot replays at its exact native width with zero line-wrap smear.
                    self.grid
                        .resize((sc as usize).clamp(2, 500), (sr as usize).clamp(1, 200));
                }
                if !expects_replay_done {
                    // Legacy server without `replay_done`: immediately sync viewport dimensions
                    // so silent newly-spawned sessions still receive their initial PTY resize.
                    fx.resize_to_send =
                        Some((self.viewport_cols as u16, self.viewport_rows as u16, true));
                    fx.schedule_render = true;
                }
            }
            WsInbound::ReplayDone => {
                self.replaying = false;
                let pre_rows = self.grid.visible_non_blank_row_count();
                let resized = self.grid.resize(self.viewport_cols, self.viewport_rows);
                if resized {
                    self.note_pty_resize_sent_with_pre_rows(now, pre_rows);
                }
                fx.resize_to_send =
                    Some((self.viewport_cols as u16, self.viewport_rows as u16, true));
                fx.schedule_render = true;
            }
            WsInbound::Exit(code) => {
                self.replaying = false;
                let _ = self.cancel_resize_hold();
                self.grid.resize(self.viewport_cols, self.viewport_rows);
                if !self.exit_notice_shown {
                    self.exit_notice_shown = true;
                    let code_label = code
                        .map(|c| c.to_string())
                        .unwrap_or_else(|| "未知".to_string());
                    let notice =
                        format!("\r\n\x1b[90m[进程已退出 退出码 {code_label}]\x1b[0m\r\n");
                    let _ = self.grid.feed(notice.as_bytes());
                    fx.schedule_render = true;
                }
                fx.emit_activity_immediate = true;
            }
            WsInbound::Disconnected => {
                let was_holding = self.cancel_resize_hold();
                if was_holding {
                    fx.schedule_render = true;
                }
                if self.replaying {
                    self.replaying = false;
                    self.grid.resize(self.viewport_cols, self.viewport_rows);
                    fx.schedule_render = true;
                }
            }
            WsInbound::Error(_) => {}
        }
        fx
    }
}

pub(super) struct NativeSlot {
    pub(super) self_weak: Weak<NativeSlot>,
    pub(super) host_id: String,
    pub(super) session_id: String,
    pub(super) control_base_url: String,
    pub(super) control_token: String,
    pub(super) app: tauri::AppHandle,
    pub(super) inner: Mutex<SlotInner>,
    pub(super) ws_tx: tokio::sync::mpsc::UnboundedSender<WsOutbound>,
    pub(super) ws_task: Mutex<Option<tokio::task::JoinHandle<()>>>,
    pub(super) render_scheduled: AtomicBool,
    pub(super) render_dirty: AtomicBool,
    pub(super) search_flush_scheduled: AtomicBool,
    pub(super) last_render_at: Mutex<Option<Instant>>,
    pub(super) last_render_seq: AtomicU64,
    pub(super) destroyed: AtomicBool,
    pub(super) last_activity_ms: AtomicU64,
}

impl NativeSlot {
    pub(super) fn current_slot_id(&self) -> String {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .slot_id
            .clone()
    }

    pub(super) fn pool_key(&self) -> SlotPoolKey {
        SlotPoolKey {
            host_id: self.host_id.clone(),
            session_id: self.session_id.clone(),
        }
    }

    pub(super) fn emit_event(&self, mut payload: serde_json::Value) {
        if let Some(obj) = payload.as_object_mut() {
            obj.entry("hostId".to_string())
                .or_insert_with(|| json!(self.host_id));
        }
        let _ = self.app.emit("native-terminal-event", payload);
    }

    pub(super) fn emit_activity_throttled(&self) {
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let prev = self.last_activity_ms.load(Ordering::Relaxed);
        if now_ms.saturating_sub(prev) >= ACTIVITY_EMIT_MIN_INTERVAL_MS
            && self
                .last_activity_ms
                .compare_exchange(prev, now_ms, Ordering::Relaxed, Ordering::Relaxed)
                .is_ok()
        {
            self.emit_event(json!({
                "kind": "session_activity",
                "hostId": self.host_id,
                "sessionId": self.session_id,
            }));
        }
    }

    pub(super) fn send_input(&self, bytes: Vec<u8>) {
        if !bytes.is_empty() {
            let _ = self.ws_tx.send(WsOutbound::Input(bytes));
        }
    }

    pub(super) fn send_resize(&self, cols: u16, rows: u16, redraw: bool) {
        let _ = self.ws_tx.send(WsOutbound::Resize {
            cols: cols.max(2),
            rows: rows.max(1),
            redraw,
        });
    }

    pub(super) fn arm_resize_flush_timer(self: &Arc<Self>, gen: u64, delay_ms: u64) {
        if self.destroyed.load(Ordering::Acquire) {
            return;
        }
        let slot = Arc::clone(self);
        let task = tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(delay_ms.max(1))).await;
            let should_render = {
                let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                if slot.destroyed.load(Ordering::Acquire) || guard.resize_flush_gen != gen {
                    return;
                }
                let was_holding = guard.resize_hold_saw_blank || guard.resize_hold_until.is_some();
                guard.resize_hold_saw_blank = false;
                guard.resize_hold_until = None;
                guard.resize_hold_content_started_at = None;
                guard.last_pty_resize_at = None;
                guard.pre_resize_non_blank_rows = 0;
                guard.resize_flush_task = None;
                was_holding
            };
            if should_render {
                slot.schedule_render();
            }
        });
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if self.destroyed.load(Ordering::Acquire) || guard.resize_flush_gen != gen {
            task.abort();
            return;
        }
        if let Some(prev) = guard.resize_flush_task.replace(task) {
            prev.abort();
        }
    }

    pub(super) fn is_holding_resize_repaint(&self) -> bool {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.is_holding_resize_repaint_at(Instant::now())
    }

    pub(super) fn schedule_render(self: &Arc<Self>) {
        if self.destroyed.load(Ordering::Acquire) {
            return;
        }
        #[cfg(target_os = "macos")]
        {
            // SeqCst across `render_dirty` and `render_scheduled` guarantees on ARM64 that a
            // concurrent producer cannot see `render_scheduled == true` while the main-thread
            // finisher sees `render_dirty == false` (zero dropped final frames).
            self.render_dirty.store(true, Ordering::SeqCst);
            if self.render_scheduled.swap(true, Ordering::SeqCst) {
                return;
            }
            let last_render = *self.last_render_at.lock().unwrap_or_else(|e| e.into_inner());
            let delay = compute_render_delay(last_render, Instant::now(), RENDER_MIN_INTERVAL);
            if delay.is_zero() {
                self.dispatch_render_to_main_thread();
            } else {
                let slot = Arc::clone(self);
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(delay).await;
                    if slot.destroyed.load(Ordering::Acquire) {
                        slot.render_scheduled.store(false, Ordering::SeqCst);
                        return;
                    }
                    slot.dispatch_render_to_main_thread();
                });
            }
        }
    }

    #[cfg(target_os = "macos")]
    fn schedule_deferred_search_flush(self: &Arc<Self>, delay: Duration) {
        if self.destroyed.load(Ordering::Acquire) {
            return;
        }
        if self.search_flush_scheduled.swap(true, Ordering::SeqCst) {
            return;
        }
        let slot = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(delay.max(Duration::from_millis(1))).await;
            slot.search_flush_scheduled.store(false, Ordering::SeqCst);
            if slot.destroyed.load(Ordering::Acquire) {
                return;
            }
            let needs_render = {
                let guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                guard.visible && guard.grid.is_search_dirty()
            };
            if needs_render {
                slot.schedule_render();
            }
        });
    }

    #[cfg(target_os = "macos")]
    fn dispatch_render_to_main_thread(self: &Arc<Self>) {
        if self.destroyed.load(Ordering::Acquire) {
            self.render_scheduled.store(false, Ordering::SeqCst);
            return;
        }
        let slot = Arc::clone(self);
        if self
            .app
            .run_on_main_thread(move || {
                if slot.destroyed.load(Ordering::Acquire) {
                    slot.render_scheduled.store(false, Ordering::SeqCst);
                    return;
                }
                // Clear dirty BEFORE snapshotting so output arriving during snapshot/present
                // sets `render_dirty = true` and schedules a paced follow-up frame.
                slot.render_dirty.store(false, Ordering::SeqCst);
                let (frame_opt, search_followup_delay, suppressed_by_hold) = {
                    let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                    let now = Instant::now();
                    let holding = guard.is_holding_resize_repaint_at(now);
                    if guard.view_ptr == 0 || guard.should_suppress_render_at(now) {
                        (None, None, holding)
                    } else {
                        guard.grid.flush_search_if_due();
                        let followup = guard
                            .grid
                            .is_search_dirty()
                            .then(|| guard.grid.search_recompute_remaining(now));
                        (
                            Some((guard.view_ptr, guard.grid.build_render_frame())),
                            followup,
                            false,
                        )
                    }
                };
                let Some((view_ptr, frame)) = frame_opt else {
                    // Hidden/uninitialized/held view: release gate without spin-retrying.
                    // If suppressed due to resize-hold and `resize_flush_task` cleared the hold
                    // and marked `render_dirty = true` right before we released `render_scheduled`,
                    // re-schedule so the final settled frame is never dropped.
                    slot.render_scheduled.store(false, Ordering::SeqCst);
                    if suppressed_by_hold
                        && !slot.destroyed.load(Ordering::Acquire)
                        && slot.render_dirty.load(Ordering::SeqCst)
                        && !slot.is_holding_resize_repaint()
                    {
                        slot.schedule_render();
                    }
                    return;
                };
                slot.last_render_seq.fetch_add(1, Ordering::Relaxed);
                let ffi_frame = frame.as_ffi();
                let presented = unsafe {
                    modelcat_metal_view_update_frame(view_ptr as *mut std::ffi::c_void, &ffi_frame)
                };
                *slot.last_render_at.lock().unwrap_or_else(|e| e.into_inner()) =
                    Some(Instant::now());
                // Clear scheduled gate AFTER `modelcat_metal_view_update_frame` returns so bursts
                // cannot queue overlapping main-thread closures while presenting.
                slot.render_scheduled.store(false, Ordering::SeqCst);

                if !slot.destroyed.load(Ordering::Acquire)
                    && (slot.render_dirty.load(Ordering::SeqCst) || !presented)
                {
                    // `last_render_at` was just stamped, so `schedule_render()` will sleep ~8ms
                    // on Tokio rather than re-entering `tao::handle_user_events` synchronously.
                    slot.schedule_render();
                } else if let Some(delay) = search_followup_delay {
                    // Output settled while search recompute was still inside its 150ms throttle
                    // window; schedule one coalesced follow-up frame so match counts & highlights
                    // refresh cleanly once the interval elapses.
                    slot.schedule_deferred_search_flush(delay);
                }
            })
            .is_err()
        {
            self.render_scheduled.store(false, Ordering::SeqCst);
        }
    }

    /// Immediate synchronous render when already executing on the AppKit main thread.
    #[cfg(target_os = "macos")]
    pub(super) fn render_now_on_main_thread(&self) {
        self.render_on_main_thread_inner(false);
    }

    /// Immediate synchronous render on the AppKit main thread that suppresses presentation
    /// while a post-resize blank/sparse hold is active (for passive callbacks like focus,
    /// link hover, and programmatic scroll-to-bottom).
    #[cfg(target_os = "macos")]
    pub(super) fn render_if_not_holding_on_main_thread(&self) {
        self.render_on_main_thread_inner(true);
    }

    #[cfg(target_os = "macos")]
    fn render_on_main_thread_inner(&self, respect_resize_hold: bool) {
        if self.destroyed.load(Ordering::Acquire) {
            return;
        }
        let ((view_ptr, frame), search_followup_delay) = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let now = Instant::now();
            let suppressed = if respect_resize_hold {
                guard.should_suppress_render_at(now)
            } else {
                !guard.visible || guard.live_resizing
            };
            if guard.view_ptr == 0 || suppressed {
                return;
            }
            guard.grid.flush_search_if_due();
            let followup = guard
                .grid
                .is_search_dirty()
                .then(|| guard.grid.search_recompute_remaining(now));
            ((guard.view_ptr, guard.grid.build_render_frame()), followup)
        };
        self.last_render_seq.fetch_add(1, Ordering::Relaxed);
        let ffi_frame = frame.as_ffi();
        let presented = unsafe {
            modelcat_metal_view_update_frame(view_ptr as *mut std::ffi::c_void, &ffi_frame)
        };
        *self.last_render_at.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
        if !presented {
            if let Some(arc_self) = self.self_weak.upgrade() {
                arc_self.schedule_render();
            }
        } else if let Some(delay) = search_followup_delay {
            if let Some(arc_self) = self.self_weak.upgrade() {
                arc_self.schedule_deferred_search_flush(delay);
            }
        }
    }

    pub(super) fn handle_ws_inbound(self: &Arc<Self>, msg: WsInbound) {
        if self.destroyed.load(Ordering::Acquire) {
            return;
        }
        let (fx, visible) = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            (guard.apply_ws_inbound(msg), guard.visible)
        };
        for reply in fx.pty_writes {
            self.send_input(reply);
        }
        if let Some(clip) = fx.clipboard_write {
            self.write_clipboard_on_main_thread(clip);
        }
        if let Some((cols, rows, redraw)) = fx.resize_to_send {
            self.send_resize(cols, rows, redraw);
        }
        if let Some((gen, delay_ms)) = fx.arm_resize_flush {
            self.arm_resize_flush_timer(gen, delay_ms);
        }
        if fx.emit_activity_immediate {
            self.emit_event(json!({
                "kind": "session_activity",
                "hostId": self.host_id,
                "sessionId": self.session_id,
            }));
        } else if fx.emit_activity_throttled {
            self.emit_activity_throttled();
        }
        if fx.schedule_render && visible {
            self.schedule_render();
        }
    }

    pub(super) fn write_clipboard_on_main_thread(&self, text: String) {
        #[cfg(target_os = "macos")]
        {
            if text.is_empty() || text.len() > 1024 * 1024 {
                return;
            }
            let _ = self.app.run_on_main_thread(move || {
                let bytes = text.as_bytes();
                unsafe {
                    let _ = modelcat_metal_view_copy_utf8(bytes.as_ptr(), bytes.len());
                }
            });
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = text;
        }
    }

    pub(super) fn teardown(&self) {
        if self.destroyed.swap(true, Ordering::AcqRel) {
            return;
        }
        {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.abort_resize_flush_locked();
        }
        let _ = self.ws_tx.send(WsOutbound::Shutdown);
        if let Some(handle) = self.ws_task.lock().unwrap_or_else(|e| e.into_inner()).take() {
            handle.abort();
        }
        #[cfg(target_os = "macos")]
        {
            let (view_ptr, ctx_ptr) = {
                let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                let vp = guard.view_ptr;
                let cp = guard.ctx_ptr;
                guard.view_ptr = 0;
                guard.ctx_ptr = 0;
                (vp, cp)
            };
            if view_ptr != 0 || ctx_ptr != 0 {
                let _ = self.app.run_on_main_thread(move || {
                    if view_ptr != 0 {
                        unsafe {
                            modelcat_metal_view_destroy(view_ptr as *mut std::ffi::c_void);
                        }
                    }
                    // Safe to reclaim raw Arc ONLY AFTER modelcat_metal_view_destroy completes on the
                    // main thread and zeroes out all callbacks.
                    if ctx_ptr != 0 {
                        let _ = unsafe { Arc::from_raw(ctx_ptr as *const NativeSlot) };
                    }
                });
            }
        }
    }
}

#[cfg(target_os = "macos")]
pub(super) struct SlotCleanupGuard {
    slot: Option<Arc<NativeSlot>>,
}

#[cfg(target_os = "macos")]
impl SlotCleanupGuard {
    pub(super) fn new(slot: Arc<NativeSlot>) -> Self {
        Self { slot: Some(slot) }
    }

    pub(super) fn disarm(mut self) -> Arc<NativeSlot> {
        self.slot.take().expect("slot guard already disarmed")
    }
}

#[cfg(target_os = "macos")]
impl Drop for SlotCleanupGuard {
    fn drop(&mut self) {
        if let Some(slot) = self.slot.take() {
            slot.teardown();
        }
    }
}

#[derive(Debug, Clone)]
pub(super) struct PoolEntryMeta {
    pub(super) control_base_url: String,
    pub(super) control_token: String,
    pub(super) last_active_seq: u64,
}

#[derive(Debug)]
pub(super) struct PoolReconcilePlan {
    pub(super) teardown_keys: Vec<SlotPoolKey>,
    pub(super) hide_keys: Vec<SlotPoolKey>,
    pub(super) reuse_slots: Vec<NativeTerminalSlotRect>,
    pub(super) create_slots: Vec<NativeTerminalSlotRect>,
}

/// Pure reconciliation planner for the multi-host warm session pool.
/// Keys sessions by composite `(host_id, session_id)` so Local and SSH hosts never collide.
/// Keeps inactive open sessions alive and hidden (zero WS reconnect / replay), tears down
/// closed, disconnected, or endpoint-changed sessions, and caps total pooled sessions at `max_pool_size`.
pub(super) fn plan_pool_reconcile(
    pooled: &HashMap<SlotPoolKey, PoolEntryMeta>,
    visible_slots: &[NativeTerminalSlotRect],
    active_keys: Option<&[SlotPoolKey]>,
    resolved_endpoints: &HashMap<SlotPoolKey, (String, String)>,
    max_pool_size: usize,
) -> PoolReconcilePlan {
    // Deduplicate visible slots by composite `(host_id, session_id)`.
    let mut dedup_slots: Vec<NativeTerminalSlotRect> = Vec::with_capacity(visible_slots.len());
    let mut visible_keys: HashSet<SlotPoolKey> = HashSet::with_capacity(visible_slots.len());
    for rect in visible_slots {
        if rect.session_id.is_empty() {
            continue;
        }
        let key = SlotPoolKey {
            host_id: normalize_host_id(rect.host_id.as_deref()),
            session_id: rect.session_id.clone(),
        };
        if visible_keys.insert(key) {
            dedup_slots.push(rect.clone());
        }
    }

    let keep_set: HashSet<SlotPoolKey> = match active_keys {
        Some(keys) => {
            let mut set: HashSet<SlotPoolKey> = keys.iter().cloned().collect();
            for key in &visible_keys {
                set.insert(key.clone());
            }
            set
        }
        None => visible_keys.clone(),
    };

    let mut teardown_set: HashSet<SlotPoolKey> = HashSet::new();
    for (key, meta) in pooled {
        let endpoint_mismatch_or_dead = match resolved_endpoints.get(key) {
            Some((url, tok)) => meta.control_base_url != *url || meta.control_token != *tok,
            None => true,
        };
        if endpoint_mismatch_or_dead || !keep_set.contains(key) {
            teardown_set.insert(key.clone());
        }
    }

    let mut reuse_slots = Vec::new();
    let mut create_slots = Vec::new();
    for rect in dedup_slots {
        let key = SlotPoolKey {
            host_id: normalize_host_id(rect.host_id.as_deref()),
            session_id: rect.session_id.clone(),
        };
        // Skip slots whose SSH host is currently unreachable without failing other hosts' slots.
        if !resolved_endpoints.contains_key(&key) {
            continue;
        }
        let can_reuse = pooled.contains_key(&key) && !teardown_set.contains(&key);
        if can_reuse {
            reuse_slots.push(rect);
        } else {
            create_slots.push(rect);
        }
    }

    // Collect surviving hidden sessions (present in pool, not torn down, not currently visible).
    let mut hidden_survivors: Vec<(SlotPoolKey, u64)> = pooled
        .iter()
        .filter(|(key, _)| !teardown_set.contains(*key) && !visible_keys.contains(*key))
        .map(|(key, meta)| (key.clone(), meta.last_active_seq))
        .collect();

    // Enforce bounded warm pool cap by evicting oldest hidden sessions first.
    let total_after = reuse_slots.len() + create_slots.len() + hidden_survivors.len();
    if total_after > max_pool_size {
        let overflow = total_after - max_pool_size;
        hidden_survivors.sort_by(|(key_a, seq_a), (key_b, seq_b)| {
            seq_a.cmp(seq_b).then_with(|| key_a.cmp(key_b))
        });
        for (evict_key, _) in hidden_survivors.iter().take(overflow) {
            teardown_set.insert(evict_key.clone());
        }
    }

    let mut teardown_keys: Vec<SlotPoolKey> = teardown_set.into_iter().collect();
    teardown_keys.sort();

    let mut hide_keys: Vec<SlotPoolKey> = hidden_survivors
        .into_iter()
        .map(|(key, _)| key)
        .filter(|key| teardown_keys.binary_search(key).is_err())
        .collect();
    hide_keys.sort();

    PoolReconcilePlan {
        teardown_keys,
        hide_keys,
        reuse_slots,
        create_slots,
    }
}
