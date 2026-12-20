//! Tauri desktop host controller for native macOS Metal terminal views.
//!
//! Manages per-session `ModelCatMetalTerminalView` instances attached inside the Tauri `NSWindow`,
//! bridges loopback WebSocket PTY streams through `channel_node::native_terminal`, and exposes
//! the exact `host_native_terminal_*` IPC contract to the WebUI.

#[cfg(target_os = "macos")]
mod callbacks;
mod slot;
#[cfg(test)]
mod tests;

use crate::vm;
use base64::Engine as _;
use channel_node::local_host::LocalHostState;
use channel_node::native_terminal::grid::TerminalGrid;
use channel_node::native_terminal::palette::{rgb_to_rgba, TerminalPalette, ThemeKind};
use channel_node::native_terminal::ws_client::{
    spawn_terminal_ws_client, WsClientConfig, WsOutbound,
};
use channel_node::native_terminal::{
    css_rect_to_appkit_frame, validate_loopback_control_url, MAX_CLIPBOARD_IMAGE_BYTES,
};
use channel_node::ssh_tunnel::SshTunnelManager;
use serde::Deserialize;
use slot::{plan_pool_reconcile, NativeSlot, PoolEntryMeta, SlotInner};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::Manager;

#[cfg(target_os = "macos")]
use channel_node::native_terminal::ffi::{
    modelcat_metal_view_create, modelcat_metal_view_destroy,
    modelcat_metal_view_dismiss_paste_peek, modelcat_metal_view_focus,
    modelcat_metal_view_get_grid_size, modelcat_metal_view_set_font_size,
    modelcat_metal_view_set_frame, modelcat_metal_view_set_search_open,
    modelcat_metal_view_set_show_fps, modelcat_metal_view_set_theme,
    modelcat_metal_view_show_paste_peek, modelcat_metal_view_trigger_paste,
    modelcat_metal_view_unfocus, modelcat_metal_window_content_height,
};
#[cfg(target_os = "macos")]
use slot::SlotCleanupGuard;

pub(super) const ACTIVITY_EMIT_MIN_INTERVAL_MS: u64 = 250;
pub(super) const MAX_WARM_NATIVE_SESSIONS: usize = 16;
pub(super) const RESIZE_BLANK_DETECT_WINDOW: Duration = Duration::from_millis(600);
pub(super) const RESIZE_HOLD_MAX_DURATION: Duration = Duration::from_millis(220);
pub(super) const RESIZE_HOLD_INITIAL_SETTLE_MS: u64 = 45;
pub(super) const RESIZE_HOLD_SUBSEQUENT_SETTLE_MS: u64 = 35;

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
    #[serde(default)]
    pub show_fps_hud: bool,
    #[serde(default)]
    pub live_resizing: bool,
    pub slots: Vec<NativeTerminalSlotRect>,
    #[serde(default)]
    pub active_session_ids: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativePastePeekPayload {
    #[serde(default)]
    pub peek_id: u64,
    pub image_base64: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub meta: String,
    #[serde(default)]
    pub is_dark: Option<bool>,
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
    #[serde(default)]
    pub paste_peek: Option<NativePastePeekPayload>,
}

#[derive(Default)]
pub struct NativeTerminalManager {
    /// Warm session pool keyed by `session_id` so switching tabs hides/shows live Metal views
    /// + `TerminalGrid` + WebSockets instantaneously without teardown or snapshot replay.
    slots: Mutex<HashMap<String, Arc<NativeSlot>>>,
    activity_seq: AtomicU64,
    sync_lock: tokio::sync::Mutex<()>,
}

impl NativeTerminalManager {
    fn next_activity_seq(&self) -> u64 {
        self.activity_seq.fetch_add(1, Ordering::Relaxed) + 1
    }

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
                                modelcat_metal_view_dismiss_paste_peek(
                                    vp as *mut std::ffi::c_void,
                                );
                                modelcat_metal_view_unfocus(vp as *mut std::ffi::c_void);
                                modelcat_metal_view_set_frame(
                                    vp as *mut std::ffi::c_void,
                                    0.0,
                                    0.0,
                                    0.0,
                                    0.0,
                                    false,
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
async fn create_slot_on_macos(
    app: tauri::AppHandle,
    rect: &NativeTerminalSlotRect,
    base_url: String,
    token: String,
    theme: ThemeKind,
    font_size: f64,
    effective_visible: bool,
    activity_seq: u64,
    show_fps_hud: bool,
) -> Result<Arc<NativeSlot>, String> {
    let grid = TerminalGrid::new(80, 24, theme);
    let (ws_tx_placeholder, mut pending_rx) =
        tokio::sync::mpsc::unbounded_channel::<WsOutbound>();

    let slot = Arc::new_cyclic(|weak| NativeSlot {
        self_weak: weak.clone(),
        session_id: rect.session_id.clone(),
        control_base_url: base_url.clone(),
        control_token: token.clone(),
        app: app.clone(),
        inner: Mutex::new(SlotInner {
            slot_id: rect.slot_id.clone(),
            grid,
            viewport_cols: 80,
            viewport_rows: 24,
            visible: effective_visible,
            focused: rect.focused && effective_visible,
            replaying: true,
            expects_replay_done: false,
            exit_notice_shown: false,
            font_size,
            last_active_seq: activity_seq,
            show_fps_hud,
            last_pty_resize_at: None,
            resize_hold_until: None,
            resize_hold_saw_blank: false,
            resize_flush_gen: 0,
            resize_flush_task: None,
            view_ptr: 0,
            ctx_ptr: 0,
        }),
        ws_tx: ws_tx_placeholder,
        ws_task: Mutex::new(None),
        render_scheduled: AtomicBool::new(false),
        render_dirty: AtomicBool::new(false),
        search_flush_scheduled: AtomicBool::new(false),
        last_render_at: Mutex::new(None),
        last_render_seq: AtomicU64::new(0),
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
        // Bail before creating any NSView/Arc cycle if the caller was cancelled mid-await.
        if slot_for_main.destroyed.load(Ordering::Acquire) {
            let _ = tx_done.send(Err("原生终端视图初始化已取消".into()));
            return;
        }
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
        let callbacks = callbacks::build_callbacks();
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
                false,
            );
            modelcat_metal_view_set_show_fps(view_ptr, show_fps_hud);
            modelcat_metal_view_get_grid_size(view_ptr, &mut cols, &mut rows);
        }

        let cancelled_after_create = {
            let mut guard = slot_for_main.inner.lock().unwrap_or_else(|e| e.into_inner());
            if slot_for_main.destroyed.load(Ordering::Acquire) {
                true
            } else {
                guard.view_ptr = view_ptr as usize;
                guard.ctx_ptr = raw_ctx as usize;
                let c = cols.max(2) as usize;
                let r = rows.max(1) as usize;
                guard.viewport_cols = c;
                guard.viewport_rows = r;
                guard.grid.resize(c, r);
                false
            }
        };
        if cancelled_after_create {
            unsafe {
                modelcat_metal_view_destroy(view_ptr);
                let _ = Arc::from_raw(raw_ctx as *const NativeSlot);
            }
            let _ = tx_done.send(Err("原生终端视图初始化已取消".into()));
            return;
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

#[cfg(target_os = "macos")]
fn decode_paste_peek_image_base64(raw: &str) -> Option<Vec<u8>> {
    let trimmed = raw.trim();
    let without_prefix = if let Some(rest) = trimmed.strip_prefix("data:") {
        rest.split_once(";base64,")
            .map(|(_, b64)| b64)
            .unwrap_or(trimmed)
    } else {
        trimmed
    };
    let cleaned: String = without_prefix
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    if cleaned.is_empty() {
        return None;
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(cleaned.as_bytes())
        .ok()?;
    if bytes.is_empty() || bytes.len() > MAX_CLIPBOARD_IMAGE_BYTES {
        return None;
    }
    Some(bytes)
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
        let has_active_sessions = payload
            .active_session_ids
            .as_ref()
            .is_some_and(|ids| !ids.is_empty());
        if payload.slots.is_empty() && !has_active_sessions {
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

        // 1. Plan warm pool reconciliation keyed by `session_id`:
        //    - Teardown closed, host-mismatched, or cap-evicted sessions.
        //    - Keep inactive open tabs warm & hidden (zero teardown, zero WS reconnect).
        //    - Reuse already-pooled visible sessions instantly.
        let plan = {
            let map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
            let pooled_meta: HashMap<String, PoolEntryMeta> = map
                .iter()
                .map(|(sid, slot)| {
                    let seq = slot
                        .inner
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .last_active_seq;
                    (
                        sid.clone(),
                        PoolEntryMeta {
                            control_base_url: slot.control_base_url.clone(),
                            control_token: slot.control_token.clone(),
                            last_active_seq: seq,
                        },
                    )
                })
                .collect();
            plan_pool_reconcile(
                &pooled_meta,
                &payload.slots,
                payload.active_session_ids.as_deref(),
                &base_url,
                &token,
                MAX_WARM_NATIVE_SESSIONS,
            )
        };

        let to_teardown: Vec<Arc<NativeSlot>> = {
            let mut map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
            plan.teardown_ids
                .iter()
                .filter_map(|sid| map.remove(sid))
                .collect()
        };
        for old in to_teardown {
            old.teardown();
        }

        // 2. Gather updates for reused pooled sessions & create any brand-new sessions BEFORE
        //    mutating `to_hide` visibility so a failed `create_slot_on_macos` never leaves
        //    existing NSViews visibly frozen on screen with `visible = false` in Rust.
        struct PendingUpdate {
            slot: Arc<NativeSlot>,
            rect: NativeTerminalSlotRect,
            effective_visible: bool,
        }
        let mut updates: Vec<PendingUpdate> = Vec::with_capacity(plan.reuse_slots.len());

        for rect in plan.reuse_slots {
            let effective_visible =
                rect.visible && !payload.overlay_blocked && rect.width > 1.0 && rect.height > 1.0;
            let seq = manager.next_activity_seq();
            let existing = {
                let map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
                map.get(&rect.session_id).cloned()
            };
            if let Some(slot) = existing {
                {
                    let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                    guard.slot_id = rect.slot_id.clone();
                    guard.last_active_seq = seq;
                }
                updates.push(PendingUpdate {
                    slot,
                    rect,
                    effective_visible,
                });
            }
        }

        for rect in plan.create_slots {
            let effective_visible =
                rect.visible && !payload.overlay_blocked && rect.width > 1.0 && rect.height > 1.0;
            let seq = manager.next_activity_seq();
            let created = create_slot_on_macos(
                app.clone(),
                &rect,
                base_url.clone(),
                token.clone(),
                theme,
                font_size,
                effective_visible,
                seq,
                payload.show_fps_hud,
            )
            .await?;
            let mut map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(prev) = map.insert(rect.session_id.clone(), created) {
                prev.teardown();
            }
        }

        // Collect warm background sessions to hide (keep their grid, scroll offset & WS live!).
        let to_hide: Vec<Arc<NativeSlot>> = {
            let map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
            plan.hide_ids
                .iter()
                .filter_map(|sid| map.get(sid).cloned())
                .map(|slot| {
                    {
                        let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                        guard.visible = false;
                        guard.focused = false;
                        guard.slot_id.clear();
                    }
                    slot
                })
                .collect()
        };

        // 3. Apply background hides and active layout, theme, font size, visibility & focus atomically on main thread.
        if !to_hide.is_empty() || !updates.is_empty() {
            let overlay_blocked = payload.overlay_blocked;
            let show_fps_hud = payload.show_fps_hud;
            let live_resizing = payload.live_resizing;
            let app_for_main = app.clone();
            let (tx_done, rx_done) = tokio::sync::oneshot::channel::<()>();
            app.run_on_main_thread(move || {
                let content_h = app_for_main
                    .get_webview_window("main")
                    .and_then(|w| w.ns_window().ok())
                    .map(|ptr| unsafe { modelcat_metal_window_content_height(ptr) })
                    .unwrap_or(0.0);

                for slot in to_hide {
                    if slot.destroyed.load(Ordering::Acquire) {
                        continue;
                    }
                    let view_ptr = {
                        let guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                        guard.view_ptr
                    };
                    if view_ptr != 0 {
                        unsafe {
                            modelcat_metal_view_dismiss_paste_peek(
                                view_ptr as *mut std::ffi::c_void,
                            );
                            modelcat_metal_view_unfocus(view_ptr as *mut std::ffi::c_void);
                            modelcat_metal_view_set_frame(
                                view_ptr as *mut std::ffi::c_void,
                                0.0,
                                0.0,
                                0.0,
                                0.0,
                                false,
                                false,
                            );
                        }
                    }
                }

                for item in updates {
                    if item.slot.destroyed.load(Ordering::Acquire) {
                        continue;
                    }
                    let (view_ptr, was_visible, font_changed, theme_changed, fps_changed) = {
                        let mut guard = item.slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                        let prev_vis = guard.visible;
                        let fc = (guard.font_size - font_size).abs() > 0.05;
                        let tc = guard.grid.theme() != theme;
                        let fpsc = guard.show_fps_hud != show_fps_hud;
                        guard.font_size = font_size;
                        guard.visible = item.effective_visible;
                        guard.focused =
                            item.rect.focused && item.effective_visible && !overlay_blocked;
                        guard.show_fps_hud = show_fps_hud;
                        if tc {
                            guard.grid.set_theme(theme);
                        }
                        (guard.view_ptr, prev_vis, fc, tc, fpsc)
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
                    }
                    // Snapshot render_seq AFTER font/theme mutations (which may run while a warm
                    // view is still hidden, where ObjC `renderCurrentFrame` is a no-op) and right
                    // BEFORE `set_frame` unhides & potentially triggers `on_resize`!
                    let render_seq_before = item.slot.last_render_seq.load(Ordering::Relaxed);
                    unsafe {
                        modelcat_metal_view_set_frame(
                            view_ptr as *mut std::ffi::c_void,
                            appkit_rect.x,
                            appkit_rect.y,
                            appkit_rect.width,
                            appkit_rect.height,
                            item.effective_visible,
                            live_resizing,
                        );
                        if fps_changed {
                            modelcat_metal_view_set_show_fps(
                                view_ptr as *mut std::ffi::c_void,
                                show_fps_hud,
                            );
                        }
                        if overlay_blocked || !item.effective_visible {
                            modelcat_metal_view_unfocus(view_ptr as *mut std::ffi::c_void);
                        } else if item.rect.focused {
                            modelcat_metal_view_focus(view_ptr as *mut std::ffi::c_void);
                        }
                    }
                    // Perform at most ONE present per layout sync:
                    // - Skip during active `live_resizing` drag (CoreAnimation scales the layer at 120 FPS).
                    // - Skip if an already-visible view's `on_resize` just presented the reflowed grid.
                    // - Always present when unhiding a warm pooled view (`!was_visible`) so stale drawables never linger.
                    // - Skip if the slot is actively holding a blank post-resize clear-screen frame.
                    let already_rendered = was_visible
                        && item.slot.last_render_seq.load(Ordering::Relaxed) != render_seq_before;
                    let skip_for_live_drag =
                        live_resizing && was_visible && !font_changed && !theme_changed;
                    let skip_for_blank_hold =
                        was_visible && !font_changed && !theme_changed && item.slot.is_holding_resize_repaint();
                    if item.effective_visible
                        && !already_rendered
                        && !skip_for_live_drag
                        && !skip_for_blank_hold
                    {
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
            map.get(&slot_id).cloned().or_else(|| {
                map.values()
                    .find(|s| {
                        let guard = s.inner.lock().unwrap_or_else(|e| e.into_inner());
                        guard.visible && guard.slot_id == slot_id
                    })
                    .cloned()
            })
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
        let action = payload.action.trim().to_ascii_lowercase();

        // Dismissing paste-peek clears all pooled views unconditionally so no stale card lingers.
        if action == "dismiss_paste_peek" {
            let all_slots: Vec<Arc<NativeSlot>> = {
                let map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
                map.values().cloned().collect()
            };
            if !all_slots.is_empty() {
                let _ = app.run_on_main_thread(move || {
                    for slot in all_slots {
                        if slot.destroyed.load(Ordering::Acquire) {
                            continue;
                        }
                        let vp = slot.inner.lock().unwrap_or_else(|e| e.into_inner()).view_ptr;
                        if vp != 0 {
                            unsafe {
                                modelcat_metal_view_dismiss_paste_peek(
                                    vp as *mut std::ffi::c_void,
                                );
                            }
                        }
                    }
                });
            }
            return Ok(());
        }

        let (target_slot, other_slots): (Option<Arc<NativeSlot>>, Vec<Arc<NativeSlot>>) = {
            let map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
            let found = payload
                .session_id
                .as_ref()
                .and_then(|sess_id| map.get(sess_id).cloned())
                .or_else(|| {
                    payload.slot_id.as_ref().and_then(|sid| {
                        map.values()
                            .find(|s| {
                                let guard = s.inner.lock().unwrap_or_else(|e| e.into_inner());
                                guard.visible && guard.slot_id == *sid
                            })
                            .cloned()
                    })
                })
                .or_else(|| {
                    map.values()
                        .find(|s| {
                            let guard = s.inner.lock().unwrap_or_else(|e| e.into_inner());
                            guard.focused && guard.visible
                        })
                        .cloned()
                })
                .or_else(|| {
                    map.values()
                        .find(|s| s.inner.lock().unwrap_or_else(|e| e.into_inner()).visible)
                        .cloned()
                });
            let others = if action == "show_paste_peek" {
                let target_sid = found.as_ref().map(|s| s.session_id.as_str());
                map.values()
                    .filter(|s| Some(s.session_id.as_str()) != target_sid)
                    .cloned()
                    .collect()
            } else {
                Vec::new()
            };
            (found, others)
        };
        let Some(slot) = target_slot else {
            return Ok(());
        };

        let explicit_font_size = payload
            .font_size
            .filter(|v| v.is_finite() && *v >= 9.0)
            .map(|v| v.clamp(9.0, 36.0));
        let input_data = payload.data;
        let paste_peek = payload.paste_peek;
        let _ = app.run_on_main_thread(move || {
            if slot.destroyed.load(Ordering::Acquire) {
                return;
            }
            let (view_ptr, visible, is_dark) = {
                let guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                (guard.view_ptr, guard.visible, guard.grid.theme().is_dark())
            };
            match action.as_str() {
                "show_paste_peek" => {
                    for other in other_slots {
                        if other.destroyed.load(Ordering::Acquire) {
                            continue;
                        }
                        let vp = other
                            .inner
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .view_ptr;
                        if vp != 0 {
                            unsafe {
                                modelcat_metal_view_dismiss_paste_peek(
                                    vp as *mut std::ffi::c_void,
                                );
                            }
                        }
                    }
                    if view_ptr != 0 && visible {
                        if let Some(peek) = paste_peek {
                            if let Some(img_bytes) =
                                decode_paste_peek_image_base64(&peek.image_base64)
                            {
                                let title_bytes = peek.title.as_bytes();
                                let meta_bytes = peek.meta.as_bytes();
                                let dark = peek.is_dark.unwrap_or(is_dark);
                                unsafe {
                                    modelcat_metal_view_show_paste_peek(
                                        view_ptr as *mut std::ffi::c_void,
                                        peek.peek_id,
                                        img_bytes.as_ptr(),
                                        img_bytes.len(),
                                        title_bytes.as_ptr(),
                                        title_bytes.len(),
                                        meta_bytes.as_ptr(),
                                        meta_bytes.len(),
                                        dark,
                                    );
                                }
                            }
                        }
                    }
                }
                "input" => {
                    if let Some(text) = input_data.filter(|s| !s.is_empty()) {
                        {
                            let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                            let _ = guard.cancel_resize_hold();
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
                        let _ = guard.cancel_resize_hold();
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
