//! Multi-slot Tauri host bridge for the macOS Native Metal GPU Terminal.
//!
//! Manages native `ModelCatMetalTerminalView` subviews attached to the main `NSWindow.contentView`,
//! bridges loopback WebSocket PTY streams through `channel_node::native_terminal`, and exposes
//! the exact `host_native_terminal_*` IPC contract to the WebUI.

use crate::vm;
use channel_node::local_host::LocalHostState;
use channel_node::native_terminal::grid::TerminalGrid;
use channel_node::native_terminal::input::{
    encode_key_event, encode_mouse_event, encode_paste, MouseButton, MouseEventKind, MOD_ALT,
};
use channel_node::native_terminal::links::LinkTarget;
use channel_node::native_terminal::palette::{rgb_to_rgba, TerminalPalette, ThemeKind};
use channel_node::native_terminal::selection::SelectionKind;
use channel_node::native_terminal::ws_client::{
    spawn_terminal_ws_client, WsClientConfig, WsInbound, WsOutbound,
};
use base64::Engine as _;
use channel_node::native_terminal::{
    css_rect_to_appkit_frame, validate_loopback_control_url, MAX_CLIPBOARD_IMAGE_BYTES,
};
use channel_node::ssh_tunnel::SshTunnelManager;
use serde::Deserialize;
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};

#[cfg(target_os = "macos")]
use channel_node::native_terminal::ffi::{
    modelcat_metal_view_copy_utf8, modelcat_metal_view_create, modelcat_metal_view_destroy,
    modelcat_metal_view_focus, modelcat_metal_view_get_grid_size, modelcat_metal_view_set_font_size,
    modelcat_metal_view_set_frame, modelcat_metal_view_set_search_open,
    modelcat_metal_view_set_theme, modelcat_metal_view_trigger_paste, modelcat_metal_view_unfocus,
    modelcat_metal_view_update_frame, modelcat_metal_window_content_height, NativeTerminalCallbacks,
    MOUSE_BTN_LEFT, MOUSE_BTN_MIDDLE, MOUSE_BTN_RIGHT, MOUSE_KIND_DRAG, MOUSE_KIND_MOVE,
    MOUSE_KIND_PRESS, MOUSE_KIND_RELEASE,
};

const ACTIVITY_EMIT_MIN_INTERVAL_MS: u64 = 250;

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTerminalSlotRect {
    pub slot_id: String,
    pub session_id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub focused: bool,
    #[serde(default = "default_true")]
    pub visible: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTerminalLayoutSync {
    pub enabled: bool,
    pub overlay_blocked: bool,
    #[serde(default)]
    pub control_base_url: Option<String>,
    #[serde(default)]
    pub control_token: Option<String>,
    pub theme: String,
    pub font_size: f64,
    pub slots: Vec<NativeTerminalSlotRect>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTerminalActionPayload {
    #[serde(default)]
    pub slot_id: Option<String>,
    #[serde(default)]
    pub session_id: Option<String>,
    pub action: String,
    #[serde(default)]
    pub font_size: Option<f64>,
    #[serde(default)]
    pub data: Option<String>,
}

struct SlotInner {
    grid: TerminalGrid,
    viewport_cols: usize,
    viewport_rows: usize,
    visible: bool,
    focused: bool,
    replaying: bool,
    expects_replay_done: bool,
    exit_notice_shown: bool,
    font_size: f64,
    #[cfg(target_os = "macos")]
    view_ptr: usize,
    #[cfg(target_os = "macos")]
    ctx_ptr: usize,
}

#[derive(Default, Debug, PartialEq, Eq)]
struct SlotInboundEffects {
    pty_writes: Vec<Vec<u8>>,
    clipboard_write: Option<String>,
    resize_to_send: Option<(u16, u16, bool)>,
    schedule_render: bool,
    emit_activity_throttled: bool,
    emit_activity_immediate: bool,
}

impl SlotInner {
    fn apply_viewport_resize(&mut self, cols: usize, rows: usize) -> bool {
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

    fn apply_ws_inbound(&mut self, msg: WsInbound) -> SlotInboundEffects {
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
                    fx.schedule_render = true;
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
                self.grid.reset();
                if let (Some(sc), Some(sr)) = (cols, rows) {
                    self.grid
                        .resize((sc as usize).clamp(2, 500), (sr as usize).clamp(1, 200));
                }
                fx.schedule_render = true;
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
                }
                fx.schedule_render = true;
            }
            WsInbound::ReplayDone => {
                self.replaying = false;
                self.grid.resize(self.viewport_cols, self.viewport_rows);
                fx.resize_to_send =
                    Some((self.viewport_cols as u16, self.viewport_rows as u16, true));
                fx.schedule_render = true;
            }
            WsInbound::Exit(code) => {
                self.replaying = false;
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
            WsInbound::Disconnected | WsInbound::Error(_) => {}
        }
        fx
    }
}

struct NativeSlot {
    slot_id: String,
    session_id: String,
    control_base_url: String,
    control_token: String,
    app: tauri::AppHandle,
    inner: Mutex<SlotInner>,
    ws_tx: tokio::sync::mpsc::UnboundedSender<WsOutbound>,
    ws_task: Mutex<Option<tokio::task::JoinHandle<()>>>,
    render_scheduled: AtomicBool,
    destroyed: AtomicBool,
    last_activity_ms: AtomicU64,
}

impl NativeSlot {
    fn emit_event(&self, payload: serde_json::Value) {
        let _ = self.app.emit("native-terminal-event", payload);
    }

    fn emit_activity_throttled(&self) {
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
                "sessionId": self.session_id,
            }));
        }
    }

    fn send_input(&self, bytes: Vec<u8>) {
        if !bytes.is_empty() {
            let _ = self.ws_tx.send(WsOutbound::Input(bytes));
        }
    }

    fn send_resize(&self, cols: u16, rows: u16, redraw: bool) {
        let _ = self.ws_tx.send(WsOutbound::Resize {
            cols: cols.max(2),
            rows: rows.max(1),
            redraw,
        });
    }

    fn schedule_render(self: &Arc<Self>) {
        if self.destroyed.load(Ordering::Acquire) {
            return;
        }
        #[cfg(target_os = "macos")]
        {
            if self.render_scheduled.swap(true, Ordering::AcqRel) {
                return;
            }
            let slot = Arc::clone(self);
            let _ = self.app.run_on_main_thread(move || {
                slot.render_scheduled.store(false, Ordering::Release);
                if slot.destroyed.load(Ordering::Acquire) {
                    return;
                }
                let (view_ptr, frame) = {
                    let guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                    if guard.view_ptr == 0 || !guard.visible {
                        return;
                    }
                    (guard.view_ptr, guard.grid.build_render_frame())
                };
                let ffi_frame = frame.as_ffi();
                unsafe {
                    modelcat_metal_view_update_frame(view_ptr as *mut std::ffi::c_void, &ffi_frame);
                }
            });
        }
    }

    /// Immediate synchronous render when already executing on the AppKit main thread.
    #[cfg(target_os = "macos")]
    fn render_now_on_main_thread(&self) {
        if self.destroyed.load(Ordering::Acquire) {
            return;
        }
        let (view_ptr, frame) = {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if guard.view_ptr == 0 || !guard.visible {
                return;
            }
            (guard.view_ptr, guard.grid.build_render_frame())
        };
        let ffi_frame = frame.as_ffi();
        unsafe {
            modelcat_metal_view_update_frame(view_ptr as *mut std::ffi::c_void, &ffi_frame);
        }
    }

    fn handle_ws_inbound(self: &Arc<Self>, msg: WsInbound) {
        if self.destroyed.load(Ordering::Acquire) {
            return;
        }
        let fx = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.apply_ws_inbound(msg)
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
        if fx.emit_activity_immediate {
            self.emit_event(json!({
                "kind": "session_activity",
                "sessionId": self.session_id,
            }));
        } else if fx.emit_activity_throttled {
            self.emit_activity_throttled();
        }
        if fx.schedule_render {
            self.schedule_render();
        }
    }

    fn write_clipboard_on_main_thread(&self, text: String) {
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

    fn teardown(&self) {
        if self.destroyed.swap(true, Ordering::AcqRel) {
            return;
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

#[derive(Default)]
pub struct NativeTerminalManager {
    slots: Mutex<HashMap<String, Arc<NativeSlot>>>,
    sync_lock: tokio::sync::Mutex<()>,
}

impl NativeTerminalManager {
    pub fn detach_all(&self) {
        let drained: Vec<Arc<NativeSlot>> = {
            let mut map = self.slots.lock().unwrap_or_else(|e| e.into_inner());
            map.drain().map(|(_, v)| v).collect()
        };
        for slot in drained {
            slot.teardown();
        }
    }

    pub fn hide_all(&self, app: &tauri::AppHandle) {
        #[cfg(target_os = "macos")]
        {
            // Capture `Arc<NativeSlot>` rather than raw `view_ptr` so concurrent `teardown()`
            // cannot free an NSView before the main-thread closure executes (prevents UAF).
            let slots: Vec<Arc<NativeSlot>> = {
                let map = self.slots.lock().unwrap_or_else(|e| e.into_inner());
                map.values()
                    .map(|slot| {
                        let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                        guard.visible = false;
                        guard.focused = false;
                        Arc::clone(slot)
                    })
                    .collect()
            };
            if !slots.is_empty() {
                let _ = app.run_on_main_thread(move || {
                    for slot in slots {
                        if slot.destroyed.load(Ordering::Acquire) {
                            continue;
                        }
                        let vp = {
                            let guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                            guard.view_ptr
                        };
                        if vp != 0 {
                            unsafe {
                                modelcat_metal_view_unfocus(vp as *mut std::ffi::c_void);
                                modelcat_metal_view_set_frame(
                                    vp as *mut std::ffi::c_void,
                                    0.0,
                                    0.0,
                                    0.0,
                                    0.0,
                                    false,
                                );
                            }
                        }
                    }
                });
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = app;
        }
    }
}

// --- macOS C Callback Trampolines (always invoked on AppKit main thread) ---

#[cfg(target_os = "macos")]
mod macos_callbacks {
    use super::*;
    use std::ffi::c_void;

    unsafe fn borrow_slot<'a>(ctx: *mut c_void) -> Option<&'a NativeSlot> {
        if ctx.is_null() {
            return None;
        }
        let slot = &*(ctx as *const NativeSlot);
        if slot.destroyed.load(Ordering::Acquire) {
            return None;
        }
        Some(slot)
    }

    pub extern "C" fn on_text_input(ctx: *mut c_void, utf8: *const u8, len: usize) {
        let Some(slot) = (unsafe { borrow_slot(ctx) }) else {
            return;
        };
        if utf8.is_null() || len == 0 {
            return;
        }
        let bytes = unsafe { std::slice::from_raw_parts(utf8, len) }.to_vec();
        {
            let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.grid.scroll_to_bottom();
            guard.grid.clear_selection();
        }
        slot.send_input(bytes);
        slot.render_now_on_main_thread();
    }

    pub extern "C" fn on_key_event(ctx: *mut c_void, special_key: u16, codepoint: u32, mods: u8) {
        let Some(slot) = (unsafe { borrow_slot(ctx) }) else {
            return;
        };
        let encoded = {
            let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
            let mode = guard.grid.mode();
            let bytes = encode_key_event(special_key, codepoint, mods, mode);
            if bytes.is_some() {
                guard.grid.scroll_to_bottom();
                guard.grid.clear_selection();
            }
            bytes
        };
        if let Some(bytes) = encoded {
            slot.send_input(bytes);
            slot.render_now_on_main_thread();
        }
    }

    pub extern "C" fn on_mouse_event(
        ctx: *mut c_void,
        kind: u8,
        button: u8,
        col: u32,
        row: u32,
        click_count: u8,
        mods: u8,
        side_right: u8,
    ) {
        let Some(slot) = (unsafe { borrow_slot(ctx) }) else {
            return;
        };
        let mouse_kind = match kind {
            MOUSE_KIND_PRESS => MouseEventKind::Press,
            MOUSE_KIND_DRAG => MouseEventKind::Drag,
            MOUSE_KIND_RELEASE => MouseEventKind::Release,
            MOUSE_KIND_MOVE => MouseEventKind::Move,
            _ => return,
        };
        let mouse_btn = match button {
            MOUSE_BTN_LEFT => MouseButton::Left,
            MOUSE_BTN_MIDDLE => MouseButton::Middle,
            MOUSE_BTN_RIGHT => MouseButton::Right,
            _ => MouseButton::Left,
        };

        let (pty_bytes, needs_redraw) = {
            let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
            let mode = guard.grid.mode();
            // Shift overrides application mouse reporting to allow local text selection.
            let shift_bypass = (mods & channel_node::native_terminal::input::MOD_SHIFT) != 0;
            if !shift_bypass
                && mode.intersects(alacritty_terminal::term::TermMode::MOUSE_MODE)
            {
                let encoded = encode_mouse_event(
                    mouse_kind,
                    mouse_btn,
                    col as usize,
                    row as usize,
                    mods,
                    mode,
                );
                (encoded, false)
            } else if mouse_btn == MouseButton::Left {
                let side_r = side_right != 0;
                match mouse_kind {
                    MouseEventKind::Press => {
                        let sel_kind =
                            SelectionKind::from_click_count(click_count, (mods & MOD_ALT) != 0);
                        guard.grid.start_selection(col as usize, row as usize, side_r, sel_kind);
                        (None, true)
                    }
                    MouseEventKind::Drag => {
                        guard.grid.update_selection(col as usize, row as usize, side_r);
                        (None, true)
                    }
                    MouseEventKind::Release => {
                        if click_count <= 1 && !guard.grid.has_selection() {
                            guard.grid.clear_selection();
                        }
                        (None, true)
                    }
                    MouseEventKind::Move => (None, false),
                }
            } else {
                (None, false)
            }
        };

        if let Some(bytes) = pty_bytes {
            slot.send_input(bytes);
        }
        if needs_redraw {
            slot.render_now_on_main_thread();
        }
    }

    pub extern "C" fn on_scroll(
        ctx: *mut c_void,
        delta_lines: i32,
        col: u32,
        row: u32,
        mods: u8,
    ) {
        let Some(slot) = (unsafe { borrow_slot(ctx) }) else {
            return;
        };
        if delta_lines == 0 {
            return;
        }
        let pty_events = {
            let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
            let mode = guard.grid.mode();
            let wants_pty_wheel = mode.intersects(alacritty_terminal::term::TermMode::MOUSE_MODE)
                || (guard.grid.is_alt_screen()
                    && mode.contains(alacritty_terminal::term::TermMode::ALTERNATE_SCROLL));
            if wants_pty_wheel {
                let steps = delta_lines.unsigned_abs().min(10);
                let btn = if delta_lines > 0 {
                    MouseButton::WheelUp
                } else {
                    MouseButton::WheelDown
                };
                let mut out = Vec::new();
                for _ in 0..steps {
                    if let Some(bytes) = encode_mouse_event(
                        MouseEventKind::Press,
                        btn,
                        col as usize,
                        row as usize,
                        mods,
                        mode,
                    ) {
                        out.extend_from_slice(&bytes);
                    }
                }
                Some(out)
            } else {
                guard.grid.scroll_lines(delta_lines);
                None
            }
        };
        if let Some(bytes) = pty_events {
            slot.send_input(bytes);
        } else {
            slot.render_now_on_main_thread();
        }
    }

    pub extern "C" fn on_resize(ctx: *mut c_void, cols: u32, rows: u32) {
        let Some(slot) = (unsafe { borrow_slot(ctx) }) else {
            return;
        };
        let c = (cols as usize).clamp(2, 500);
        let r = (rows as usize).clamp(1, 200);
        let changed = {
            let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.apply_viewport_resize(c, r)
        };
        if changed {
            slot.send_resize(c as u16, r as u16, true);
            slot.render_now_on_main_thread();
        }
    }

    pub extern "C" fn on_focus(ctx: *mut c_void, focused: u8) {
        let Some(slot) = (unsafe { borrow_slot(ctx) }) else {
            return;
        };
        let is_focused = focused != 0;
        let focus_seq = {
            let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.focused = is_focused;
            guard.grid.set_focused(is_focused)
        };
        if let Some(bytes) = focus_seq {
            slot.send_input(bytes);
        }
        if is_focused {
            slot.emit_event(json!({
                "kind": "slot_focused",
                "slotId": slot.slot_id,
                "sessionId": slot.session_id,
            }));
        }
        slot.render_now_on_main_thread();
    }

    pub extern "C" fn on_shortcut(ctx: *mut c_void, action_utf8: *const u8, len: usize) {
        let Some(slot) = (unsafe { borrow_slot(ctx) }) else {
            return;
        };
        if action_utf8.is_null() || len == 0 {
            return;
        }
        let slice = unsafe { std::slice::from_raw_parts(action_utf8, len) };
        let Ok(action) = std::str::from_utf8(slice) else {
            return;
        };
        if action == "clear_terminal" {
            {
                let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                guard.grid.clear_scrollback_and_screen();
            }
            slot.render_now_on_main_thread();
        }
        slot.emit_event(json!({
            "kind": "shortcut",
            "action": action,
            "slotId": slot.slot_id,
            "sessionId": slot.session_id,
        }));
    }

    pub extern "C" fn on_copy_request(ctx: *mut c_void) {
        let Some(slot) = (unsafe { borrow_slot(ctx) }) else {
            return;
        };
        let selected = {
            let guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.grid.selected_text()
        };
        if let Some(text) = selected {
            let bytes = text.as_bytes();
            unsafe {
                let _ = modelcat_metal_view_copy_utf8(bytes.as_ptr(), bytes.len());
            }
        }
    }

    pub extern "C" fn on_paste_text(ctx: *mut c_void, utf8: *const u8, len: usize) {
        let Some(slot) = (unsafe { borrow_slot(ctx) }) else {
            return;
        };
        if utf8.is_null() || len == 0 {
            return;
        }
        let slice = unsafe { std::slice::from_raw_parts(utf8, len) };
        let Ok(text) = std::str::from_utf8(slice) else {
            return;
        };
        let encoded = {
            let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
            let mode = guard.grid.mode();
            guard.grid.scroll_to_bottom();
            guard.grid.clear_selection();
            encode_paste(text, mode)
        };
        slot.send_input(encoded);
        slot.render_now_on_main_thread();
    }

    pub extern "C" fn on_paste_image(ctx: *mut c_void, png_bytes: *const u8, len: usize) {
        let Some(slot) = (unsafe { borrow_slot(ctx) }) else {
            return;
        };
        if png_bytes.is_null() || len == 0 {
            return;
        }
        if len > MAX_CLIPBOARD_IMAGE_BYTES {
            tracing::warn!(
                bytes = len,
                limit = MAX_CLIPBOARD_IMAGE_BYTES,
                "pasted clipboard image exceeds size limit"
            );
            return;
        }
        let bytes = unsafe { std::slice::from_raw_parts(png_bytes, len) };
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        // Forward PNG bytes to WebUI so it uploads via `/api/terminal/clipboard-image` to the
        // active control target (works identically for both Local Host and SSH Remote hosts!).
        slot.emit_event(json!({
            "kind": "paste_image",
            "slotId": slot.slot_id,
            "sessionId": slot.session_id,
            "base64": encoded,
            "pngBase64": encoded,
            "mime": "image/png",
            "fileName": "clipboard-image.png",
        }));
    }

    pub extern "C" fn on_search_query(ctx: *mut c_void, utf8: *const u8, len: usize) {
        let Some(slot) = (unsafe { borrow_slot(ctx) }) else {
            return;
        };
        let query = if utf8.is_null() || len == 0 {
            ""
        } else {
            let slice = unsafe { std::slice::from_raw_parts(utf8, len) };
            std::str::from_utf8(slice).unwrap_or("")
        };
        {
            let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.grid.set_search_query(query);
        }
        slot.render_now_on_main_thread();
    }

    pub extern "C" fn on_search_step(ctx: *mut c_void, direction: i8) {
        let Some(slot) = (unsafe { borrow_slot(ctx) }) else {
            return;
        };
        {
            let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
            if direction == 0 {
                guard.grid.close_search();
            } else if direction > 0 {
                guard.grid.search_next();
            } else {
                guard.grid.search_prev();
            }
        }
        slot.render_now_on_main_thread();
    }

    pub extern "C" fn on_scroll_to_bottom(ctx: *mut c_void) {
        let Some(slot) = (unsafe { borrow_slot(ctx) }) else {
            return;
        };
        {
            let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.grid.scroll_to_bottom();
        }
        slot.render_now_on_main_thread();
    }

    pub extern "C" fn on_link_click(ctx: *mut c_void, col: u32, row: u32) {
        let Some(slot) = (unsafe { borrow_slot(ctx) }) else {
            return;
        };
        let detected = {
            let guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.grid.detect_link_at(col as usize, row as usize)
        };
        if let Some(link) = detected {
            match link.target {
                LinkTarget::Url(url) => {
                    slot.emit_event(json!({
                        "kind": "open_url",
                        "url": url,
                        "sessionId": slot.session_id,
                    }));
                }
                LinkTarget::File(path) => {
                    slot.emit_event(json!({
                        "kind": "open_file",
                        "path": path,
                        "sessionId": slot.session_id,
                    }));
                }
            }
        }
    }

    pub extern "C" fn on_link_hover(ctx: *mut c_void, col: u32, row: u32, cmd_down: u8) -> u8 {
        let Some(slot) = (unsafe { borrow_slot(ctx) }) else {
            return 0;
        };
        let (is_link, changed) = {
            let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard
                .grid
                .update_hover_link_checked(col as usize, row as usize, cmd_down != 0)
        };
        if changed {
            slot.render_now_on_main_thread();
        }
        u8::from(is_link && cmd_down != 0)
    }

    pub fn build_callbacks() -> NativeTerminalCallbacks {
        NativeTerminalCallbacks {
            on_text_input: Some(on_text_input),
            on_key_event: Some(on_key_event),
            on_mouse_event: Some(on_mouse_event),
            on_scroll: Some(on_scroll),
            on_resize: Some(on_resize),
            on_focus: Some(on_focus),
            on_shortcut: Some(on_shortcut),
            on_copy_request: Some(on_copy_request),
            on_paste_text: Some(on_paste_text),
            on_paste_image: Some(on_paste_image),
            on_search_query: Some(on_search_query),
            on_search_step: Some(on_search_step),
            on_scroll_to_bottom: Some(on_scroll_to_bottom),
            on_link_click: Some(on_link_click),
            on_link_hover: Some(on_link_hover),
        }
    }
}

async fn resolve_control_endpoint(
    app: &tauri::AppHandle,
    override_url: Option<&str>,
    override_token: Option<&str>,
) -> Result<(String, String), String> {
    if let (Some(url), Some(token)) = (
        override_url.map(str::trim).filter(|s| !s.is_empty()),
        override_token.map(str::trim).filter(|s| !s.is_empty()),
    ) {
        let validated = validate_loopback_control_url(url)?;
        return Ok((validated, token.to_owned()));
    }

    let ssh_tunnel = app.state::<Arc<SshTunnelManager>>();
    if let Some((origin, token, _)) = ssh_tunnel.active_endpoint() {
        let validated = validate_loopback_control_url(&origin)?;
        return Ok((validated, token));
    }

    let local_host = app.state::<Arc<LocalHostState>>();
    if local_host.is_legacy_vm() {
        let vm_state = app.state::<Arc<vm::VmState>>();
        let (origin, token) = vm_state
            .active_management_endpoint()
            .ok_or_else(|| "工作区未启动，无法连接原生终端".to_string())?;
        let validated = validate_loopback_control_url(&origin)?;
        return Ok((validated, token));
    }

    let (origin, token, _) = local_host
        .active_workspace_api()
        .await
        .map_err(|e| format!("{e:#}"))?;
    let validated = validate_loopback_control_url(&origin)?;
    Ok((validated, token))
}

#[cfg(target_os = "macos")]
struct SlotCleanupGuard {
    slot: Option<Arc<NativeSlot>>,
}

#[cfg(target_os = "macos")]
impl SlotCleanupGuard {
    fn new(slot: Arc<NativeSlot>) -> Self {
        Self { slot: Some(slot) }
    }

    fn disarm(mut self) -> Arc<NativeSlot> {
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

#[cfg(target_os = "macos")]
async fn create_slot_on_macos(
    app: tauri::AppHandle,
    rect: &NativeTerminalSlotRect,
    base_url: String,
    token: String,
    theme: ThemeKind,
    font_size: f64,
    effective_visible: bool,
) -> Result<Arc<NativeSlot>, String> {
    let grid = TerminalGrid::new(80, 24, theme);
    let (ws_tx_placeholder, mut pending_rx) =
        tokio::sync::mpsc::unbounded_channel::<WsOutbound>();

    let slot = Arc::new(NativeSlot {
        slot_id: rect.slot_id.clone(),
        session_id: rect.session_id.clone(),
        control_base_url: base_url.clone(),
        control_token: token.clone(),
        app: app.clone(),
        inner: Mutex::new(SlotInner {
            grid,
            viewport_cols: 80,
            viewport_rows: 24,
            visible: effective_visible,
            focused: rect.focused && effective_visible,
            replaying: true,
            expects_replay_done: false,
            exit_notice_shown: false,
            font_size,
            view_ptr: 0,
            ctx_ptr: 0,
        }),
        ws_tx: ws_tx_placeholder,
        ws_task: Mutex::new(None),
        render_scheduled: AtomicBool::new(false),
        destroyed: AtomicBool::new(false),
        last_activity_ms: AtomicU64::new(0),
    });
    // Ensure cancelling this future mid-await never leaks an orphaned NSView + Arc cycle.
    let cleanup_guard = SlotCleanupGuard::new(Arc::clone(&slot));

    // Attach NSView on AppKit main thread and compute initial cols/rows.
    let (tx_done, rx_done) = tokio::sync::oneshot::channel::<Result<(u32, u32), String>>();
    let slot_for_main = Arc::clone(&slot);
    let app_for_main = app.clone();
    let x = rect.x;
    let y = rect.y;
    let w = rect.width;
    let h = rect.height;
    let want_focus = rect.focused && effective_visible;

    app.run_on_main_thread(move || {
        let Some(window) = app_for_main.get_webview_window("main") else {
            let _ = tx_done.send(Err("未找到 ModelCat 主窗口".into()));
            return;
        };
        let Ok(ns_win) = window.ns_window() else {
            let _ = tx_done.send(Err("无法获取 macOS NSWindow 句柄".into()));
            return;
        };
        let content_h = unsafe { modelcat_metal_window_content_height(ns_win) };
        let appkit_rect = css_rect_to_appkit_frame(content_h, x, y, w, h);
        let callbacks = macos_callbacks::build_callbacks();
        let raw_ctx = Arc::into_raw(Arc::clone(&slot_for_main)) as *mut std::ffi::c_void;

        let view_ptr = unsafe {
            modelcat_metal_view_create(
                ns_win,
                appkit_rect.x,
                appkit_rect.y,
                appkit_rect.width,
                appkit_rect.height,
                font_size,
                theme.is_dark(),
                &callbacks,
                raw_ctx,
            )
        };
        if view_ptr.is_null() {
            // Reclaim leaked Arc on failure.
            let _ = unsafe { Arc::from_raw(raw_ctx as *const NativeSlot) };
            let _ = tx_done.send(Err("无法初始化 macOS Metal 终端视图".into()));
            return;
        }

        let mut cols: u32 = 80;
        let mut rows: u32 = 24;
        unsafe {
            modelcat_metal_view_set_frame(
                view_ptr,
                appkit_rect.x,
                appkit_rect.y,
                appkit_rect.width,
                appkit_rect.height,
                effective_visible,
            );
            modelcat_metal_view_get_grid_size(view_ptr, &mut cols, &mut rows);
        }

        {
            let mut guard = slot_for_main.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.view_ptr = view_ptr as usize;
            guard.ctx_ptr = raw_ctx as usize;
            let c = cols.max(2) as usize;
            let r = rows.max(1) as usize;
            guard.viewport_cols = c;
            guard.viewport_rows = r;
            guard.grid.resize(c, r);
        }

        if want_focus {
            unsafe { modelcat_metal_view_focus(view_ptr) };
        }
        slot_for_main.render_now_on_main_thread();
        let _ = tx_done.send(Ok((cols.max(2), rows.max(1))));
    })
    .map_err(|e| format!("无法在主线程创建原生终端视图：{e}"))?;

    let (init_cols, init_rows) = rx_done
        .await
        .map_err(|_| "原生终端视图初始化被中断".to_string())??;

    // Launch WebSocket client and forward messages from slot.ws_tx into the real WS sender.
    let slot_for_ws = Arc::clone(&slot);
    let (real_ws_tx, ws_handle) = spawn_terminal_ws_client(
        WsClientConfig {
            base_url,
            token,
            session_id: rect.session_id.clone(),
            initial_cols: init_cols as u16,
            initial_rows: init_rows as u16,
        },
        move |inbound| {
            slot_for_ws.handle_ws_inbound(inbound);
        },
    );

    // Bridge `slot.ws_tx` -> `real_ws_tx` in a lightweight forwarder task that aborts cleanly on teardown.
    let bridge_task = tokio::spawn(async move {
        while let Some(msg) = pending_rx.recv().await {
            let is_shutdown = matches!(msg, WsOutbound::Shutdown);
            let _ = real_ws_tx.send(msg);
            if is_shutdown {
                break;
            }
        }
        ws_handle.abort();
    });
    *slot.ws_task.lock().unwrap_or_else(|e| e.into_inner()) = Some(bridge_task);

    Ok(cleanup_guard.disarm())
}

#[tauri::command]
pub(super) fn host_native_terminal_supported() -> bool {
    cfg!(target_os = "macos")
}

#[tauri::command]
pub(super) async fn host_native_terminal_sync_layout(
    app: tauri::AppHandle,
    payload: NativeTerminalLayoutSync,
) -> std::result::Result<(), String> {
    let manager = app.state::<Arc<NativeTerminalManager>>();
    let _sync_guard = manager.sync_lock.lock().await;

    if !cfg!(target_os = "macos") || !payload.enabled {
        manager.detach_all();
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        if payload.slots.is_empty() {
            manager.detach_all();
            return Ok(());
        }

        let (base_url, token) = resolve_control_endpoint(
            &app,
            payload.control_base_url.as_deref(),
            payload.control_token.as_deref(),
        )
        .await?;

        let theme = ThemeKind::from_str_lossy(&payload.theme);
        let font_size = if payload.font_size.is_finite() && payload.font_size >= 9.0 {
            payload.font_size.clamp(9.0, 36.0)
        } else {
            13.0
        };
        let palette = TerminalPalette::for_theme(theme);
        let bg_rgba = rgb_to_rgba(palette.background);

        let desired_ids: HashSet<&str> = payload.slots.iter().map(|s| s.slot_id.as_str()).collect();

        // 1. Detach removed slots or slots whose session_id / control endpoint changed.
        let to_teardown: Vec<Arc<NativeSlot>> = {
            let mut map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
            let mut remove_keys = Vec::new();
            for (slot_id, slot) in map.iter() {
                let matching = payload.slots.iter().find(|r| r.slot_id == *slot_id);
                let should_remove = match matching {
                    None => true,
                    Some(rect) => {
                        !desired_ids.contains(slot_id.as_str())
                            || slot.session_id != rect.session_id
                            || slot.control_base_url != base_url
                            || slot.control_token != token
                    }
                };
                if should_remove {
                    remove_keys.push(slot_id.clone());
                }
            }
            remove_keys
                .into_iter()
                .filter_map(|k| map.remove(&k))
                .collect()
        };
        for old in to_teardown {
            old.teardown();
        }

        // 2. Create missing slots & gather frame updates for existing slots.
        struct PendingUpdate {
            slot: Arc<NativeSlot>,
            rect: NativeTerminalSlotRect,
            effective_visible: bool,
        }
        let mut updates: Vec<PendingUpdate> = Vec::with_capacity(payload.slots.len());

        for rect in payload.slots {
            let effective_visible =
                rect.visible && !payload.overlay_blocked && rect.width > 1.0 && rect.height > 1.0;

            let existing = {
                let map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
                map.get(&rect.slot_id).cloned()
            };

            if let Some(slot) = existing {
                updates.push(PendingUpdate {
                    slot,
                    rect,
                    effective_visible,
                });
            } else {
                let created = create_slot_on_macos(
                    app.clone(),
                    &rect,
                    base_url.clone(),
                    token.clone(),
                    theme,
                    font_size,
                    effective_visible,
                )
                .await?;
                let mut map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(prev) = map.insert(rect.slot_id.clone(), created) {
                    prev.teardown();
                }
            }
        }

        // 3. Apply layout, theme, font size, visibility, and focus atomically on the main thread.
        if !updates.is_empty() {
            let overlay_blocked = payload.overlay_blocked;
            let app_for_main = app.clone();
            let (tx_done, rx_done) = tokio::sync::oneshot::channel::<()>();
            app.run_on_main_thread(move || {
                let content_h = app_for_main
                    .get_webview_window("main")
                    .and_then(|w| w.ns_window().ok())
                    .map(|ptr| unsafe { modelcat_metal_window_content_height(ptr) })
                    .unwrap_or(0.0);

                for item in updates {
                    let (view_ptr, font_changed, theme_changed) = {
                        let mut guard = item.slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                        let fc = (guard.font_size - font_size).abs() > 0.05;
                        let tc = guard.grid.theme() != theme;
                        guard.font_size = font_size;
                        guard.visible = item.effective_visible;
                        if tc {
                            guard.grid.set_theme(theme);
                        }
                        (guard.view_ptr, fc, tc)
                    };
                    if view_ptr == 0 {
                        continue;
                    }
                    let appkit_rect = css_rect_to_appkit_frame(
                        content_h,
                        item.rect.x,
                        item.rect.y,
                        item.rect.width,
                        item.rect.height,
                    );
                    unsafe {
                        if font_changed {
                            modelcat_metal_view_set_font_size(
                                view_ptr as *mut std::ffi::c_void,
                                font_size,
                            );
                        }
                        if theme_changed {
                            modelcat_metal_view_set_theme(
                                view_ptr as *mut std::ffi::c_void,
                                theme.is_dark(),
                                bg_rgba,
                            );
                        }
                        modelcat_metal_view_set_frame(
                            view_ptr as *mut std::ffi::c_void,
                            appkit_rect.x,
                            appkit_rect.y,
                            appkit_rect.width,
                            appkit_rect.height,
                            item.effective_visible,
                        );
                        if overlay_blocked || !item.effective_visible {
                            modelcat_metal_view_unfocus(view_ptr as *mut std::ffi::c_void);
                        } else if item.rect.focused {
                            modelcat_metal_view_focus(view_ptr as *mut std::ffi::c_void);
                        }
                    }
                    if item.effective_visible {
                        item.slot.render_now_on_main_thread();
                    }
                }
                let _ = tx_done.send(());
            })
            .map_err(|e| format!("无法同步原生终端布局：{e}"))?;
            let _ = rx_done.await;
        }
    }

    Ok(())
}

#[tauri::command]
pub(super) async fn host_native_terminal_focus(
    app: tauri::AppHandle,
    slot_id: String,
) -> std::result::Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let manager = app.state::<Arc<NativeTerminalManager>>();
        let slot = {
            let map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
            map.get(&slot_id).cloned()
        };
        let Some(slot) = slot else {
            return Ok(());
        };
        let _ = app.run_on_main_thread(move || {
            let (view_ptr, visible) = {
                let guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                (guard.view_ptr, guard.visible)
            };
            if view_ptr != 0 && visible {
                unsafe { modelcat_metal_view_focus(view_ptr as *mut std::ffi::c_void) };
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, slot_id);
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn host_native_terminal_action(
    app: tauri::AppHandle,
    payload: NativeTerminalActionPayload,
) -> std::result::Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let manager = app.state::<Arc<NativeTerminalManager>>();
        let target_slot: Option<Arc<NativeSlot>> = {
            let map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(ref sid) = payload.slot_id {
                map.get(sid).cloned()
            } else if let Some(ref sess_id) = payload.session_id {
                map.values().find(|s| s.session_id == *sess_id).cloned()
            } else {
                map.values()
                    .find(|s| s.inner.lock().unwrap_or_else(|e| e.into_inner()).focused)
                    .or_else(|| map.values().next())
                    .cloned()
            }
        };
        let Some(slot) = target_slot else {
            return Ok(());
        };

        let action = payload.action.trim().to_ascii_lowercase();
        let explicit_font_size = payload
            .font_size
            .filter(|v| v.is_finite() && *v >= 9.0)
            .map(|v| v.clamp(9.0, 36.0));
        let input_data = payload.data;
        let _ = app.run_on_main_thread(move || {
            let view_ptr = {
                let guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                guard.view_ptr
            };
            match action.as_str() {
                "input" => {
                    if let Some(text) = input_data.filter(|s| !s.is_empty()) {
                        {
                            let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                            guard.grid.scroll_to_bottom();
                            guard.grid.clear_selection();
                        }
                        slot.send_input(text.into_bytes());
                        slot.render_now_on_main_thread();
                    }
                }
                "scroll_to_bottom" => {
                    {
                        let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                        guard.grid.scroll_to_bottom();
                    }
                    slot.render_now_on_main_thread();
                }
                "clear" => {
                    {
                        let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                        guard.grid.clear_scrollback_and_screen();
                    }
                    slot.render_now_on_main_thread();
                }
                "find" | "open_find" => {
                    {
                        let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                        guard.grid.open_search();
                    }
                    if view_ptr != 0 {
                        unsafe {
                            modelcat_metal_view_set_search_open(
                                view_ptr as *mut std::ffi::c_void,
                                true,
                            );
                        }
                    }
                    slot.render_now_on_main_thread();
                }
                "close_find" => {
                    {
                        let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                        guard.grid.close_search();
                    }
                    if view_ptr != 0 {
                        unsafe {
                            modelcat_metal_view_set_search_open(
                                view_ptr as *mut std::ffi::c_void,
                                false,
                            );
                        }
                    }
                    slot.render_now_on_main_thread();
                }
                "zoom_in" | "zoom_out" | "zoom_reset" => {
                    let (changed, next_size) = {
                        let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                        let next = explicit_font_size.unwrap_or_else(|| match action.as_str() {
                            "zoom_in" => (guard.font_size + 1.0).clamp(9.0, 36.0),
                            "zoom_out" => (guard.font_size - 1.0).clamp(9.0, 36.0),
                            _ => 13.0,
                        });
                        let changed = (guard.font_size - next).abs() > 0.05;
                        guard.font_size = next;
                        (changed, next)
                    };
                    if changed && view_ptr != 0 {
                        unsafe {
                            modelcat_metal_view_set_font_size(
                                view_ptr as *mut std::ffi::c_void,
                                next_size,
                            );
                        }
                        slot.render_now_on_main_thread();
                    }
                }
                "paste" => {
                    if view_ptr != 0 {
                        unsafe {
                            modelcat_metal_view_trigger_paste(view_ptr as *mut std::ffi::c_void);
                        }
                    }
                }
                _ => {}
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, payload);
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn host_native_terminal_detach_all(
    app: tauri::AppHandle,
) -> std::result::Result<(), String> {
    let manager = app.state::<Arc<NativeTerminalManager>>();
    let _sync_guard = manager.sync_lock.lock().await;
    manager.detach_all();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_slot_inner(viewport_cols: usize, viewport_rows: usize) -> SlotInner {
        SlotInner {
            grid: TerminalGrid::new(viewport_cols, viewport_rows, ThemeKind::Dark),
            viewport_cols,
            viewport_rows,
            visible: true,
            focused: true,
            replaying: true,
            expects_replay_done: false,
            exit_notice_shown: false,
            font_size: 13.0,
            #[cfg(target_os = "macos")]
            view_ptr: 0,
            #[cfg(target_os = "macos")]
            ctx_ptr: 0,
        }
    }

    fn grid_visible_row_text(grid: &TerminalGrid, row_idx: usize) -> String {
        let frame = grid.build_render_frame();
        let cols = frame.cols as usize;
        let start = row_idx * cols;
        let end = (start + cols).min(frame.cells.len());
        let mut out = String::new();
        for cell in &frame.cells[start..end] {
            if let Some(ch) = char::from_u32(cell.codepoint) {
                if ch != '\0' {
                    out.push(ch);
                }
            }
        }
        out.trim_end().to_string()
    }

    #[test]
    fn replay_aligns_grid_to_server_dims_and_resizes_to_small_viewport_on_replay_done() {
        // User opens an existing 108-col session inside a narrow 90x28 window!
        let mut inner = make_slot_inner(90, 28);

        // 1) Ready arrives with server PTY dims (108x30) and replay_bytes barrier.
        let fx_ready = inner.apply_ws_inbound(WsInbound::Ready {
            cols: Some(108),
            rows: Some(30),
            expects_replay_done: true,
        });
        assert_eq!(inner.grid.cols(), 108, "grid must align to server cols during replay");
        assert_eq!(inner.grid.rows(), 30, "grid must align to server rows during replay");
        assert!(inner.replaying);
        assert_eq!(
            fx_ready.resize_to_send, None,
            "must NOT send premature resize before ReplayDone"
        );

        // 2) Server streams a 108-col VtScreen snapshot (108-char separator + footer line).
        let sep_108: String = "─".repeat(108);
        let footer_108 = format!(
            "? for shortcuts{:>89}Gemi",
            "Gemini 4 Neon · high · "
        );
        assert_eq!(footer_108.chars().count(), 108);
        let snapshot = format!("\x1b[2J\x1b[1;1H{sep_108}\x1b[2;1H{footer_108}");
        let fx_snap = inner.apply_ws_inbound(WsInbound::Output(snapshot.into_bytes()));
        assert!(fx_snap.pty_writes.is_empty());
        assert!(inner.replaying);
        // While replaying at 108 cols, row 0 has the full 108-char separator with ZERO wrap onto row 1!
        assert_eq!(grid_visible_row_text(&inner.grid, 0).chars().count(), 108);
        assert!(
            grid_visible_row_text(&inner.grid, 1).starts_with("? for shortcuts"),
            "108-col separator must NOT wrap onto row 1 during replay"
        );

        // If user resizes the small window to 86x26 mid-replay, viewport dims update without
        // disturbing the in-flight 108-col replay or sending a premature resize.
        assert!(!inner.apply_viewport_resize(86, 26));
        assert_eq!(inner.grid.cols(), 108);
        assert_eq!(inner.viewport_cols, 86);
        assert_eq!(inner.viewport_rows, 26);

        // 3) ReplayDone arrives: grid resizes to (86, 26) and immediately sends Resize(86, 26, redraw=true)!
        let fx_done = inner.apply_ws_inbound(WsInbound::ReplayDone);
        assert!(!inner.replaying);
        assert_eq!(inner.grid.cols(), 86);
        assert_eq!(inner.grid.rows(), 26);
        assert_eq!(
            fx_done.resize_to_send,
            Some((86, 26, true)),
            "ReplayDone must send viewport resize with redraw=true"
        );

        // 4) Subsequent live window resize applies immediately.
        assert!(inner.apply_viewport_resize(112, 34));
        assert_eq!(inner.grid.cols(), 112);
        assert_eq!(inner.grid.rows(), 34);
    }

    #[test]
    fn legacy_ready_without_replay_done_sends_viewport_resize_immediately() {
        let mut inner = make_slot_inner(90, 28);
        let fx = inner.apply_ws_inbound(WsInbound::Ready {
            cols: None,
            rows: None,
            expects_replay_done: false,
        });
        assert_eq!(fx.resize_to_send, Some((90, 28, true)));
        let _ = inner.apply_ws_inbound(WsInbound::Output(b"hello\r\n".to_vec()));
        assert!(!inner.replaying);
        assert_eq!(inner.grid.cols(), 90);
        assert_eq!(inner.grid.rows(), 28);
    }
}
