//! macOS C callback trampolines invoked on the AppKit main thread by `ModelCatMetalTerminalView`.

use super::slot::NativeSlot;
use base64::Engine as _;
use channel_node::native_terminal::ffi::{
    modelcat_metal_view_copy_utf8, NativeTerminalCallbacks, MOUSE_BTN_LEFT, MOUSE_BTN_MIDDLE,
    MOUSE_BTN_RIGHT, MOUSE_KIND_DRAG, MOUSE_KIND_MOVE, MOUSE_KIND_PRESS, MOUSE_KIND_RELEASE,
};
use channel_node::native_terminal::input::{
    encode_key_event, encode_mouse_event, encode_paste, MouseButton, MouseEventKind, MOD_ALT,
    MOD_SHIFT,
};
use channel_node::native_terminal::links::LinkTarget;
use channel_node::native_terminal::selection::SelectionKind;
use channel_node::native_terminal::{classify_smart_paste, MAX_CLIPBOARD_IMAGE_BYTES};
use serde_json::json;
use std::ffi::c_void;
use std::sync::atomic::Ordering;
use std::time::Instant;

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
    let cancelled_hold = {
        let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
        let held = guard.cancel_resize_hold();
        guard.grid.scroll_to_bottom();
        guard.grid.clear_selection();
        held
    };
    if cancelled_hold {
        slot.abort_resize_flush_timer();
    }
    slot.send_input(bytes);
    slot.render_now_on_main_thread();
}

pub extern "C" fn on_key_event(ctx: *mut c_void, special_key: u16, codepoint: u32, mods: u8) {
    let Some(slot) = (unsafe { borrow_slot(ctx) }) else {
        return;
    };
    let (encoded, cancelled_hold) = {
        let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mode = guard.grid.mode();
        let bytes = encode_key_event(special_key, codepoint, mods, mode);
        let held = if bytes.is_some() {
            guard.grid.scroll_to_bottom();
            guard.grid.clear_selection();
            guard.cancel_resize_hold()
        } else {
            false
        };
        (bytes, held)
    };
    if cancelled_hold {
        slot.abort_resize_flush_timer();
    }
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

    let (pty_bytes, needs_redraw, cancelled_hold) = {
        let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
        let held = if mouse_kind != MouseEventKind::Move {
            guard.cancel_resize_hold()
        } else {
            false
        };
        let mode = guard.grid.mode();
        // Shift overrides application mouse reporting to allow local text selection.
        let shift_bypass = (mods & MOD_SHIFT) != 0;
        let (encoded, redraw) = if !shift_bypass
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
            (encoded, held)
        } else if mouse_btn == MouseButton::Left {
            let side_r = side_right != 0;
            match mouse_kind {
                MouseEventKind::Press => {
                    let sel_kind =
                        SelectionKind::from_click_count(click_count, (mods & MOD_ALT) != 0);
                    guard
                        .grid
                        .start_selection(col as usize, row as usize, side_r, sel_kind);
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
            (None, held)
        };
        (encoded, redraw, held)
    };

    if cancelled_hold {
        slot.abort_resize_flush_timer();
    }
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
    let (pty_events, cancelled_hold) = {
        let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
        let held = guard.cancel_resize_hold();
        let mode = guard.grid.mode();
        let wants_pty_wheel = mode.intersects(alacritty_terminal::term::TermMode::MOUSE_MODE)
            || (guard.grid.is_alt_screen()
                && mode.contains(alacritty_terminal::term::TermMode::ALTERNATE_SCROLL));
        let events = if wants_pty_wheel {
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
        };
        (events, held)
    };
    if cancelled_hold {
        slot.abort_resize_flush_timer();
    }
    if let Some(bytes) = pty_events {
        slot.send_input(bytes);
        if cancelled_hold {
            slot.render_now_on_main_thread();
        }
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
        let did_change = guard.apply_viewport_resize(c, r);
        if did_change {
            guard.note_pty_resize_sent(Instant::now());
        }
        did_change
    };
    if changed {
        slot.abort_resize_flush_timer();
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
            "slotId": slot.current_slot_id(),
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
        let cancelled_hold = {
            let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
            let held = guard.cancel_resize_hold();
            guard.grid.clear_scrollback_and_screen();
            held
        };
        if cancelled_hold {
            slot.abort_resize_flush_timer();
        }
        slot.render_now_on_main_thread();
    }
    slot.emit_event(json!({
        "kind": "shortcut",
        "action": action,
        "slotId": slot.current_slot_id(),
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
    let (encoded, cancelled_hold) = {
        let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
        let held = guard.cancel_resize_hold();
        let mode = guard.grid.mode();
        guard.grid.scroll_to_bottom();
        guard.grid.clear_selection();
        (encode_paste(text, mode), held)
    };
    if cancelled_hold {
        slot.abort_resize_flush_timer();
    }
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
        "slotId": slot.current_slot_id(),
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

pub extern "C" fn on_paste_peek_action(
    ctx: *mut c_void,
    peek_id: u64,
    action_utf8: *const u8,
    len: usize,
) {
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
    slot.emit_event(json!({
        "kind": "paste_peek_action",
        "action": action,
        "peekId": peek_id,
        "slotId": slot.current_slot_id(),
        "sessionId": slot.session_id,
    }));
}

pub extern "C" fn on_classify_paste(
    _ctx: *mut c_void,
    file_url_count: usize,
    single_file_url_utf8: *const u8,
    single_file_url_len: usize,
    has_image_data: u8,
    text_utf8: *const u8,
    text_len: usize,
) -> u8 {
    let single_url =
        if file_url_count == 1 && !single_file_url_utf8.is_null() && single_file_url_len > 0 {
            let slice =
                unsafe { std::slice::from_raw_parts(single_file_url_utf8, single_file_url_len) };
            std::str::from_utf8(slice).ok()
        } else {
            None
        };
    let plain_text = if !text_utf8.is_null() && text_len > 0 {
        let slice = unsafe { std::slice::from_raw_parts(text_utf8, text_len) };
        std::str::from_utf8(slice).ok()
    } else {
        None
    };
    let urls_storage: Vec<&str> = match file_url_count {
        0 => Vec::new(),
        1 => vec![single_url.unwrap_or("")],
        _ => vec!["", ""],
    };
    classify_smart_paste(&urls_storage, has_image_data != 0, plain_text) as u8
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
        on_paste_peek_action: Some(on_paste_peek_action),
        on_classify_paste: Some(on_classify_paste),
    }
}
