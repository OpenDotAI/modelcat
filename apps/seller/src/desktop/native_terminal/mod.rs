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

use super::host_commands::resolve_local_workspace_endpoint;
use crate::vm;
use base64::Engine as _;
use channel_node::local_host::LocalHostState;
use channel_node::native_terminal::ffi::NativeCutoutRect;
use channel_node::native_terminal::grid::TerminalGrid;
#[cfg(target_os = "macos")]
use channel_node::native_terminal::input::encode_paste;
use channel_node::native_terminal::palette::{rgb_to_rgba, TerminalPalette, ThemeKind};
use channel_node::native_terminal::ws_client::{
    spawn_terminal_ws_client, WsClientConfig, WsOutbound,
};
use channel_node::native_terminal::{
    css_rect_to_appkit_frame, validate_loopback_control_url, AppKitRect,
    MAX_CLIPBOARD_IMAGE_BYTES,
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
    modelcat_metal_view_get_grid_size, modelcat_metal_view_set_cutouts,
    modelcat_metal_view_set_font_size, modelcat_metal_view_set_frame,
    modelcat_metal_view_set_overlay_dimmed, modelcat_metal_view_set_search_open,
    modelcat_metal_view_set_shortcuts, modelcat_metal_view_set_show_fps,
    modelcat_metal_view_set_theme, modelcat_metal_view_show_paste_peek,
    modelcat_metal_view_trigger_paste, modelcat_metal_view_unfocus,
    modelcat_metal_window_content_height, NativeShortcutBindingFfi,
};
#[cfg(target_os = "macos")]
use slot::SlotCleanupGuard;

pub(super) const ACTIVITY_EMIT_MIN_INTERVAL_MS: u64 = 250;
pub(super) const MAX_WARM_NATIVE_SESSIONS: usize = 16;
pub(super) const MAX_NATIVE_OVERLAY_CUTOUTS: usize = 16;
pub(super) const RESIZE_BLANK_DETECT_WINDOW: Duration = Duration::from_millis(800);
pub(super) const RESIZE_HOLD_MAX_DURATION: Duration = Duration::from_millis(450);
pub(super) const RESIZE_HOLD_SPARSE_MAX_DURATION: Duration = Duration::from_millis(1200);
pub(super) const RESIZE_HOLD_SUBSEQUENT_SETTLE_MS: u64 = 35;

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(super) struct SlotPoolKey {
    pub(super) host_id: String,
    pub(super) session_id: String,
}

pub(super) fn normalize_host_id(raw: Option<&str>) -> String {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None => "local".to_string(),
        Some(s) if s.eq_ignore_ascii_case("local") => "local".to_string(),
        Some(s) => s.to_owned(),
    }
}

pub(super) fn parse_active_session_key(raw: &str) -> Option<SlotPoolKey> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix("ssh:") {
        if let Some((host_id, session_id)) = rest.split_once(':') {
            let clean_host = host_id.trim();
            let clean_session = session_id.trim();
            if !clean_host.is_empty() && !clean_session.is_empty() {
                return Some(SlotPoolKey {
                    host_id: normalize_host_id(Some(clean_host)),
                    session_id: clean_session.to_owned(),
                });
            }
        }
    }
    Some(SlotPoolKey {
        host_id: "local".to_string(),
        session_id: trimmed.to_owned(),
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeActiveSessionRef {
    #[serde(default)]
    pub host_id: Option<String>,
    pub session_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTerminalSlotRect {
    pub slot_id: String,
    #[serde(default)]
    pub host_id: Option<String>,
    pub session_id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub focused: bool,
    #[serde(default = "default_true")]
    pub visible: bool,
}

impl NativeTerminalSlotRect {
    pub(super) fn pool_key(&self) -> SlotPoolKey {
        SlotPoolKey {
            host_id: normalize_host_id(self.host_id.as_deref()),
            session_id: self.session_id.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeShortcutBinding {
    pub action: String,
    pub key: String,
    #[serde(default)]
    pub cmd: bool,
    #[serde(default)]
    pub ctrl: bool,
    #[serde(default)]
    pub alt: bool,
    #[serde(default)]
    pub shift: bool,
}

pub(super) fn normalize_native_shortcut_key(raw: &str) -> Option<String> {
    if raw == " " {
        return Some("Space".to_string());
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    for named in [
        "Enter",
        "Space",
        "Tab",
        "Backspace",
        "Delete",
        "Escape",
        "ArrowUp",
        "ArrowDown",
        "ArrowLeft",
        "ArrowRight",
        "Home",
        "End",
        "PageUp",
        "PageDown",
    ] {
        if trimmed.eq_ignore_ascii_case(named) {
            return Some(named.to_string());
        }
    }
    if (trimmed.len() == 2 || trimmed.len() == 3)
        && trimmed.as_bytes()[0].eq_ignore_ascii_case(&b'f')
    {
        if let Ok(num) = trimmed[1..].parse::<u8>() {
            if (1..=12).contains(&num) {
                return Some(format!("F{num}"));
            }
        }
    }
    if trimmed.len() == 1 {
        let ch = trimmed.chars().next()?;
        let unshifted = match ch {
            '{' => '[',
            '}' => ']',
            '|' => '\\',
            '?' => '/',
            '<' => ',',
            '>' => '.',
            ':' => ';',
            '"' => '\'',
            '_' => '-',
            '+' => '=',
            '~' => '`',
            '!' => '1',
            '@' => '2',
            '#' => '3',
            '$' => '4',
            '%' => '5',
            '^' => '6',
            '&' => '7',
            '*' => '8',
            '(' => '9',
            ')' => '0',
            other => other,
        }
        .to_ascii_lowercase();
        if matches!(
            unshifted,
            'a'..='z'
                | '0'..='9'
                | '['
                | ']'
                | '\\'
                | '/'
                | ','
                | '.'
                | ';'
                | '\''
                | '-'
                | '='
                | '`'
        ) {
            return Some(unshifted.to_string());
        }
    }
    None
}

pub(super) fn normalize_native_shortcut_bindings(
    raw: &[NativeShortcutBinding],
) -> Vec<NativeShortcutBinding> {
    let mut out = Vec::with_capacity(raw.len());
    let mut seen_actions = std::collections::HashSet::new();
    let mut seen_combos = std::collections::HashSet::new();

    for item in raw {
        let action = item.action.trim();
        if action.is_empty() || action.len() > 64 {
            continue;
        }
        let Some(key) = normalize_native_shortcut_key(&item.key) else {
            continue;
        };
        // Never allow unmodified keys, plain Ctrl+<key> terminal signals, or bare Option+<key>.
        if !item.cmd && !item.ctrl && !item.alt {
            continue;
        }
        if item.ctrl && !item.cmd && !item.alt && !item.shift {
            continue;
        }
        if item.alt && !item.cmd && !item.ctrl && !item.shift {
            continue;
        }
        let combo = (item.cmd, item.ctrl, item.alt, item.shift, key.clone());
        if !seen_actions.insert(action.to_string()) || !seen_combos.insert(combo) {
            continue;
        }
        out.push(NativeShortcutBinding {
            action: action.to_string(),
            key,
            cmd: item.cmd,
            ctrl: item.ctrl,
            alt: item.alt,
            shift: item.shift,
        });
    }
    out
}

#[cfg(target_os = "macos")]
unsafe fn apply_shortcuts_to_metal_view(
    view_ptr: *mut std::ffi::c_void,
    bindings: &[NativeShortcutBinding],
) {
    if view_ptr.is_null() {
        return;
    }
    if bindings.is_empty() {
        modelcat_metal_view_set_shortcuts(view_ptr, std::ptr::null(), 0);
        return;
    }
    let ffi_bindings: Vec<NativeShortcutBindingFfi> = bindings
        .iter()
        .map(|b| NativeShortcutBindingFfi {
            action_utf8: b.action.as_bytes().as_ptr(),
            action_len: b.action.len(),
            key_utf8: b.key.as_bytes().as_ptr(),
            key_len: b.key.len(),
            cmd: u8::from(b.cmd),
            ctrl: u8::from(b.ctrl),
            alt: u8::from(b.alt),
            shift: u8::from(b.shift),
        })
        .collect();
    modelcat_metal_view_set_shortcuts(view_ptr, ffi_bindings.as_ptr(), ffi_bindings.len());
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NativeTerminalCutoutRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub radius: f64,
}

pub(super) fn sanitize_overlay_cutouts(
    raw: &[NativeTerminalCutoutRect],
) -> Vec<NativeTerminalCutoutRect> {
    let mut out = Vec::with_capacity(raw.len().min(MAX_NATIVE_OVERLAY_CUTOUTS));
    for c in raw {
        if out.len() >= MAX_NATIVE_OVERLAY_CUTOUTS {
            break;
        }
        if !c.x.is_finite()
            || !c.y.is_finite()
            || !c.width.is_finite()
            || !c.height.is_finite()
            || c.x < 0.0
            || c.y < 0.0
            || c.width <= 0.5
            || c.height <= 0.5
        {
            continue;
        }
        let radius = if c.radius.is_finite() {
            c.radius.clamp(0.0, 24.0)
        } else {
            0.0
        };
        out.push(NativeTerminalCutoutRect {
            x: c.x,
            y: c.y,
            width: c.width,
            height: c.height,
            radius,
        });
    }
    out
}

pub(super) fn compute_slot_local_cutouts(
    content_h: f64,
    slot_appkit_rect: AppKitRect,
    css_cutouts: &[NativeTerminalCutoutRect],
) -> Vec<NativeCutoutRect> {
    if !content_h.is_finite()
        || content_h <= 0.0
        || !slot_appkit_rect.x.is_finite()
        || !slot_appkit_rect.y.is_finite()
        || !slot_appkit_rect.width.is_finite()
        || !slot_appkit_rect.height.is_finite()
        || slot_appkit_rect.width <= 0.5
        || slot_appkit_rect.height <= 0.5
        || css_cutouts.is_empty()
    {
        return Vec::new();
    }

    let slot_min_x = slot_appkit_rect.x;
    let slot_min_y = slot_appkit_rect.y;
    let slot_max_x = slot_appkit_rect.x + slot_appkit_rect.width;
    let slot_max_y = slot_appkit_rect.y + slot_appkit_rect.height;

    let mut out = Vec::with_capacity(css_cutouts.len().min(MAX_NATIVE_OVERLAY_CUTOUTS));
    for c in css_cutouts {
        if out.len() >= MAX_NATIVE_OVERLAY_CUTOUTS {
            break;
        }
        if !c.x.is_finite()
            || !c.y.is_finite()
            || !c.width.is_finite()
            || !c.height.is_finite()
            || c.x < 0.0
            || c.y < 0.0
            || c.width <= 0.5
            || c.height <= 0.5
            || c.y >= content_h
        {
            continue;
        }
        // Preserve unclipped AppKit rect (cutout_ak_y may be negative if shadow padding extends
        // below content_h) so edges crossing the slot boundary clip straight via masksToBounds
        // while real outer menu corners keep their smooth border-radius.
        let cutout_ak_y = content_h - c.y - c.height;
        let inter_min_x = c.x.max(slot_min_x);
        let inter_min_y = cutout_ak_y.max(slot_min_y);
        let inter_max_x = (c.x + c.width).min(slot_max_x);
        let inter_max_y = (cutout_ak_y + c.height).min(slot_max_y);
        let inter_w = inter_max_x - inter_min_x;
        let inter_h = inter_max_y - inter_min_y;
        if inter_w > 0.5 && inter_h > 0.5 {
            let radius = if c.radius.is_finite() {
                c.radius.clamp(0.0, 24.0)
            } else {
                0.0
            };
            out.push(NativeCutoutRect {
                x: c.x - slot_min_x,
                y: cutout_ak_y - slot_min_y,
                width: c.width,
                height: c.height,
                radius,
            });
        }
    }
    out
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTerminalLayoutSync {
    pub enabled: bool,
    pub overlay_blocked: bool,
    #[serde(default)]
    pub overlay_dimmed: bool,
    #[serde(default)]
    pub suspend_focus: bool,
    #[serde(default)]
    pub overlay_cutouts: Vec<NativeTerminalCutoutRect>,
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
    #[serde(default)]
    pub seq: Option<u64>,
    pub slots: Vec<NativeTerminalSlotRect>,
    #[serde(default)]
    pub active_session_ids: Option<Vec<String>>,
    #[serde(default)]
    pub active_sessions: Option<Vec<NativeActiveSessionRef>>,
    #[serde(default)]
    pub shortcuts: Option<Vec<NativeShortcutBinding>>,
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
    pub host_id: Option<String>,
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
    /// Warm session pool keyed by composite `(host_id, session_id)` so Local and SSH hosts
    /// coexist cleanly and switching tabs hides/shows live Metal views instantaneously.
    slots: Mutex<HashMap<SlotPoolKey, Arc<NativeSlot>>>,
    /// Latest user-customized keyboard shortcuts synced from WebUI (`ShortcutsConfig`).
    shortcuts: Mutex<Option<Vec<NativeShortcutBinding>>>,
    /// True whenever native terminal First Responder focus must be suppressed (e.g. inline
    /// rename `<input>`, floating cutout menus, or modal overlays) so in-flight
    /// `host_native_terminal_focus` calls cannot race `unfocus` / `suspendFocus`.
    focus_suspended: AtomicBool,
    activity_seq: AtomicU64,
    last_sync_seq: AtomicU64,
    sync_lock: tokio::sync::Mutex<()>,
}

impl NativeTerminalManager {
    pub(super) fn set_focus_suspended(&self, suspended: bool) {
        self.focus_suspended.store(suspended, Ordering::Release);
    }

    pub(super) fn is_focus_suspended(&self) -> bool {
        self.focus_suspended.load(Ordering::Acquire)
    }

    fn next_activity_seq(&self) -> u64 {
        self.activity_seq.fetch_add(1, Ordering::Relaxed) + 1
    }

    pub(super) fn update_shortcuts(
        &self,
        incoming: Option<&[NativeShortcutBinding]>,
    ) -> (Option<Vec<NativeShortcutBinding>>, bool) {
        let mut guard = self.shortcuts.lock().unwrap_or_else(|e| e.into_inner());
        let Some(raw) = incoming else {
            return (guard.clone(), false);
        };
        let normalized = normalize_native_shortcut_bindings(raw);
        let next = if normalized.is_empty() {
            None
        } else {
            Some(normalized)
        };
        if *guard == next {
            return (guard.clone(), false);
        }
        *guard = next.clone();
        (next, true)
    }

    /// Guards `host_native_terminal_sync_layout` against out-of-order IPC arrival.
    /// Must be called while holding `sync_lock`. Returns `false` when `seq` is strictly
    /// older than the latest accepted layout sync so a stale `live_resizing = true` frame
    /// can never overwrite a completed `live_resizing = false` frame.
    pub(super) fn accept_sync_seq(&self, seq: Option<u64>) -> bool {
        let Some(seq) = seq else {
            return true;
        };
        let last = self.last_sync_seq.load(Ordering::Acquire);
        if seq < last {
            return false;
        }
        self.last_sync_seq.store(seq, Ordering::Release);
        true
    }

    pub fn detach_all(&self) {
        self.last_sync_seq.store(0, Ordering::Release);
        self.focus_suspended.store(false, Ordering::Release);
        let drained: Vec<Arc<NativeSlot>> = {
            let mut map = self.slots.lock().unwrap_or_else(|e| e.into_inner());
            map.drain().map(|(_, v)| v).collect()
        };
        for slot in drained {
            slot.teardown();
        }
    }

    pub fn hide_all(&self, app: &tauri::AppHandle) {
        self.focus_suspended.store(false, Ordering::Release);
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
                                modelcat_metal_view_set_overlay_dimmed(
                                    vp as *mut std::ffi::c_void,
                                    false,
                                );
                                modelcat_metal_view_set_cutouts(
                                    vp as *mut std::ffi::c_void,
                                    std::ptr::null(),
                                    0,
                                );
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

pub(super) async fn resolve_endpoint_for_host_with_lookup<F, A>(
    local_host: &LocalHostState,
    vm_state: &vm::VmState,
    explicit_host_id: Option<&str>,
    override_url: Option<&str>,
    override_token: Option<&str>,
    lookup_ssh_host: F,
    active_ssh: A,
) -> Result<(String, String), String>
where
    F: Fn(&str) -> Option<(String, String, bool)>,
    A: Fn() -> Option<(String, String, bool)>,
{
    if let Some(raw_host) = explicit_host_id.map(str::trim).filter(|s| !s.is_empty()) {
        if raw_host.eq_ignore_ascii_case("local") {
            let (origin, token, _) = resolve_local_workspace_endpoint(local_host, vm_state).await?;
            let validated = validate_loopback_control_url(&origin)?;
            return Ok((validated, token));
        }
        let (origin, token, _) =
            lookup_ssh_host(raw_host).ok_or_else(|| "SSH 主机未连接或隧道已断开".to_string())?;
        let validated = validate_loopback_control_url(&origin)?;
        return Ok((validated, token));
    }

    // Legacy single-host fallback when `hostId` is omitted.
    if let (Some(url), Some(token)) = (
        override_url.map(str::trim).filter(|s| !s.is_empty()),
        override_token.map(str::trim).filter(|s| !s.is_empty()),
    ) {
        let validated = validate_loopback_control_url(url)?;
        return Ok((validated, token.to_owned()));
    }

    if let Some((origin, token, _)) = active_ssh() {
        let validated = validate_loopback_control_url(&origin)?;
        return Ok((validated, token));
    }

    let (origin, token, _) = resolve_local_workspace_endpoint(local_host, vm_state).await?;
    let validated = validate_loopback_control_url(&origin)?;
    Ok((validated, token))
}

#[cfg(target_os = "macos")]
async fn resolve_control_endpoint_for_host(
    app: &tauri::AppHandle,
    explicit_host_id: Option<&str>,
    override_url: Option<&str>,
    override_token: Option<&str>,
) -> Result<(String, String), String> {
    let local_host = app.state::<Arc<LocalHostState>>();
    let vm_state = app.state::<Arc<vm::VmState>>();
    let ssh_tunnel = app.state::<Arc<SshTunnelManager>>();
    resolve_endpoint_for_host_with_lookup(
        local_host.inner(),
        vm_state.inner(),
        explicit_host_id,
        override_url,
        override_token,
        |id| ssh_tunnel.endpoint_for_host(id),
        || ssh_tunnel.active_endpoint(),
    )
    .await
}

#[cfg(target_os = "macos")]
async fn create_slot_on_macos(
    app: tauri::AppHandle,
    rect: &NativeTerminalSlotRect,
    host_id: String,
    base_url: String,
    token: String,
    theme: ThemeKind,
    font_size: f64,
    effective_visible: bool,
    activity_seq: u64,
    show_fps_hud: bool,
    shortcuts: Option<Vec<NativeShortcutBinding>>,
    overlay_cutouts: Vec<NativeTerminalCutoutRect>,
    overlay_dimmed: bool,
    has_floating_overlay: bool,
) -> Result<Arc<NativeSlot>, String> {
    let grid = TerminalGrid::new(80, 24, theme);
    let (ws_tx_placeholder, mut pending_rx) =
        tokio::sync::mpsc::unbounded_channel::<WsOutbound>();

    let slot = Arc::new_cyclic(|weak| NativeSlot {
        self_weak: weak.clone(),
        host_id: host_id.clone(),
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
            focused: rect.focused && effective_visible && !has_floating_overlay,
            replaying: true,
            expects_replay_done: false,
            exit_notice_shown: false,
            font_size,
            last_active_seq: activity_seq,
            show_fps_hud,
            last_pty_resize_at: None,
            pre_resize_non_blank_rows: 0,
            resize_hold_until: None,
            resize_hold_content_started_at: None,
            resize_hold_saw_blank: false,
            resize_flush_gen: 0,
            resize_flush_task: None,
            live_resizing: false,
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
    let want_focus = rect.focused && effective_visible && !has_floating_overlay;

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

        let local_cutouts = if effective_visible && !overlay_cutouts.is_empty() {
            compute_slot_local_cutouts(content_h, appkit_rect, &overlay_cutouts)
        } else {
            Vec::new()
        };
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
            if local_cutouts.is_empty() {
                modelcat_metal_view_set_cutouts(view_ptr, std::ptr::null(), 0);
            } else {
                modelcat_metal_view_set_cutouts(
                    view_ptr,
                    local_cutouts.as_ptr(),
                    local_cutouts.len(),
                );
            }
            modelcat_metal_view_set_overlay_dimmed(view_ptr, effective_visible && overlay_dimmed);
            modelcat_metal_view_set_show_fps(view_ptr, show_fps_hud);
            if let Some(ref bindings) = shortcuts {
                apply_shortcuts_to_metal_view(view_ptr, bindings);
            }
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

    if !manager.accept_sync_seq(payload.seq) {
        return Ok(());
    }

    if !cfg!(target_os = "macos") || !payload.enabled {
        manager.detach_all();
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        let (active_shortcuts, shortcuts_changed) =
            manager.update_shortcuts(payload.shortcuts.as_deref());

        let parsed_active_keys: Option<Vec<SlotPoolKey>> =
            if let Some(ref refs) = payload.active_sessions {
                Some(
                    refs.iter()
                        .filter(|r| !r.session_id.trim().is_empty())
                        .map(|r| SlotPoolKey {
                            host_id: normalize_host_id(r.host_id.as_deref()),
                            session_id: r.session_id.trim().to_owned(),
                        })
                        .collect(),
                )
            } else {
                payload.active_session_ids.as_ref().map(|ids| {
                    ids.iter()
                        .filter_map(|raw| parse_active_session_key(raw))
                        .collect()
                })
            };

        let has_active_sessions = parsed_active_keys
            .as_ref()
            .is_some_and(|keys| !keys.is_empty());
        if payload.slots.is_empty() && !has_active_sessions {
            manager.detach_all();
            return Ok(());
        }

        // Snapshot pooled metadata first so we know every host_id we need endpoints for.
        let pooled_meta: HashMap<SlotPoolKey, PoolEntryMeta> = {
            let map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
            map.iter()
                .map(|(key, slot)| {
                    let seq = slot
                        .inner
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .last_active_seq;
                    (
                        key.clone(),
                        PoolEntryMeta {
                            control_base_url: slot.control_base_url.clone(),
                            control_token: slot.control_token.clone(),
                            last_active_seq: seq,
                        },
                    )
                })
                .collect()
        };

        // Resolve `(base_url, token)` PER HOST once (so Local & multiple SSH hosts coexist).
        // Missing/disconnected SSH hosts simply resolve to None and are skipped gracefully
        // without tearing down Local slots or other live SSH hosts!
        let mut host_endpoint_cache: HashMap<Option<String>, Option<(String, String)>> =
            HashMap::new();
        let mut resolved_endpoints: HashMap<SlotPoolKey, (String, String)> = HashMap::new();

        let mut keys_to_resolve: Vec<(SlotPoolKey, Option<String>)> = Vec::new();
        for rect in &payload.slots {
            if !rect.session_id.is_empty() {
                keys_to_resolve.push((rect.pool_key(), rect.host_id.clone()));
            }
        }
        if let Some(ref keys) = parsed_active_keys {
            for k in keys {
                keys_to_resolve.push((k.clone(), Some(k.host_id.clone())));
            }
        }
        for k in pooled_meta.keys() {
            // Preserve legacy None host_id fallback when no visible slot specified hostId.
            let any_explicit_host = payload.slots.iter().any(|s| s.host_id.is_some())
                || payload.active_sessions.is_some();
            let lookup_host = if any_explicit_host || k.host_id != "local" {
                Some(k.host_id.clone())
            } else {
                None
            };
            keys_to_resolve.push((k.clone(), lookup_host));
        }

        for (key, raw_host) in keys_to_resolve {
            if resolved_endpoints.contains_key(&key) {
                continue;
            }
            let cache_key = raw_host
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| {
                    if s.eq_ignore_ascii_case("local") {
                        "local".to_string()
                    } else {
                        s.to_owned()
                    }
                });
            let endpoint = if let Some(cached) = host_endpoint_cache.get(&cache_key) {
                cached.clone()
            } else {
                let resolved = resolve_control_endpoint_for_host(
                    &app,
                    cache_key.as_deref(),
                    payload.control_base_url.as_deref(),
                    payload.control_token.as_deref(),
                )
                .await
                .ok();
                host_endpoint_cache.insert(cache_key, resolved.clone());
                resolved
            };
            if let Some(ep) = endpoint {
                resolved_endpoints.insert(key, ep);
            }
        }

        let theme = ThemeKind::from_str_lossy(&payload.theme);
        let font_size = if payload.font_size.is_finite() && payload.font_size >= 9.0 {
            payload.font_size.clamp(9.0, 36.0)
        } else {
            13.0
        };
        let palette = TerminalPalette::for_theme(theme);
        let bg_rgba = rgb_to_rgba(palette.background);

        // 1. Plan warm pool reconciliation keyed by composite `(host_id, session_id)`:
        //    - Teardown closed, disconnected, endpoint-changed, or cap-evicted sessions.
        //    - Keep inactive open tabs warm & hidden across ALL live hosts (0ms tab switch).
        //    - Reuse already-pooled visible sessions instantaneously.
        let plan = plan_pool_reconcile(
            &pooled_meta,
            &payload.slots,
            parsed_active_keys.as_deref(),
            &resolved_endpoints,
            MAX_WARM_NATIVE_SESSIONS,
        );

        let to_teardown: Vec<Arc<NativeSlot>> = {
            let mut map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
            plan.teardown_keys
                .iter()
                .filter_map(|key| map.remove(key))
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
            let key = rect.pool_key();
            let effective_visible =
                rect.visible && !payload.overlay_blocked && rect.width > 1.0 && rect.height > 1.0;
            let seq = manager.next_activity_seq();
            let existing = {
                let map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
                map.get(&key).cloned()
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

        let sanitized_cutouts = if payload.overlay_blocked {
            Vec::new()
        } else {
            sanitize_overlay_cutouts(&payload.overlay_cutouts)
        };
        let overlay_dimmed = !payload.overlay_blocked && payload.overlay_dimmed;
        let suspend_focus = payload.suspend_focus;
        let has_floating_overlay = !sanitized_cutouts.is_empty();
        let block_focus = has_floating_overlay || suspend_focus || overlay_dimmed;
        let next_focus_suspended = payload.overlay_blocked || block_focus;
        // Engage suspension immediately under sync_lock so concurrent focus calls bail out
        // before any slot creation/update finishes.
        if next_focus_suspended {
            manager.set_focus_suspended(true);
        }

        for rect in plan.create_slots {
            let key = rect.pool_key();
            let Some((slot_base_url, slot_token)) = resolved_endpoints.get(&key).cloned() else {
                continue;
            };
            let effective_visible =
                rect.visible && !payload.overlay_blocked && rect.width > 1.0 && rect.height > 1.0;
            let seq = manager.next_activity_seq();
            let created = create_slot_on_macos(
                app.clone(),
                &rect,
                key.host_id.clone(),
                slot_base_url,
                slot_token,
                theme,
                font_size,
                effective_visible,
                seq,
                payload.show_fps_hud,
                active_shortcuts.clone(),
                sanitized_cutouts.clone(),
                overlay_dimmed,
                block_focus,
            )
            .await?;
            let mut map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(prev) = map.insert(key, created) {
                prev.teardown();
            }
        }

        // Collect warm background sessions to hide (keep their grid, scroll offset & WS live!).
        let to_hide: Vec<Arc<NativeSlot>> = {
            let map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
            plan.hide_keys
                .iter()
                .filter_map(|key| map.get(key).cloned())
                .map(|slot| {
                    {
                        let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                        guard.visible = false;
                        guard.focused = false;
                        guard.live_resizing = false;
                        guard.slot_id.clear();
                    }
                    slot
                })
                .collect()
        };

        // If shortcuts changed, push the updated table to all existing pooled views (including warm hidden ones).
        let shortcuts_push_slots: Vec<Arc<NativeSlot>> = if shortcuts_changed {
            let map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
            map.values().cloned().collect()
        } else {
            Vec::new()
        };

        // 3. Apply background hides, shortcut updates, and active layout, theme, font size, visibility & focus atomically on main thread.
        if !to_hide.is_empty() || !updates.is_empty() || !shortcuts_push_slots.is_empty() {
            let overlay_blocked = payload.overlay_blocked;
            let show_fps_hud = payload.show_fps_hud;
            let live_resizing = payload.live_resizing;
            let shortcuts_for_main = if shortcuts_changed {
                active_shortcuts.clone()
            } else {
                None
            };
            let app_for_main = app.clone();
            let manager_for_main = Arc::clone(manager.inner());
            let (tx_done, rx_done) = tokio::sync::oneshot::channel::<()>();
            app.run_on_main_thread(move || {
                manager_for_main.set_focus_suspended(next_focus_suspended);
                let content_h = app_for_main
                    .get_webview_window("main")
                    .and_then(|w| w.ns_window().ok())
                    .map(|ptr| unsafe { modelcat_metal_window_content_height(ptr) })
                    .unwrap_or(0.0);

                if shortcuts_changed {
                    let bindings_slice = shortcuts_for_main.as_deref().unwrap_or(&[]);
                    for slot in shortcuts_push_slots {
                        if slot.destroyed.load(Ordering::Acquire) {
                            continue;
                        }
                        let view_ptr = {
                            let guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                            guard.view_ptr
                        };
                        if view_ptr != 0 {
                            unsafe {
                                apply_shortcuts_to_metal_view(
                                    view_ptr as *mut std::ffi::c_void,
                                    bindings_slice,
                                );
                            }
                        }
                    }
                }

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
                            modelcat_metal_view_set_overlay_dimmed(
                                view_ptr as *mut std::ffi::c_void,
                                false,
                            );
                            modelcat_metal_view_set_cutouts(
                                view_ptr as *mut std::ffi::c_void,
                                std::ptr::null(),
                                0,
                            );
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
                        guard.live_resizing = live_resizing && item.effective_visible;
                        guard.focused = item.rect.focused
                            && item.effective_visible
                            && !overlay_blocked
                            && !block_focus;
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
                    let local_cutouts = if item.effective_visible && !sanitized_cutouts.is_empty() {
                        compute_slot_local_cutouts(content_h, appkit_rect, &sanitized_cutouts)
                    } else {
                        Vec::new()
                    };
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
                        if local_cutouts.is_empty() {
                            modelcat_metal_view_set_cutouts(
                                view_ptr as *mut std::ffi::c_void,
                                std::ptr::null(),
                                0,
                            );
                        } else {
                            modelcat_metal_view_set_cutouts(
                                view_ptr as *mut std::ffi::c_void,
                                local_cutouts.as_ptr(),
                                local_cutouts.len(),
                            );
                        }
                        modelcat_metal_view_set_overlay_dimmed(
                            view_ptr as *mut std::ffi::c_void,
                            item.effective_visible && overlay_dimmed,
                        );
                        if fps_changed {
                            modelcat_metal_view_set_show_fps(
                                view_ptr as *mut std::ffi::c_void,
                                show_fps_hud,
                            );
                        }
                        if overlay_blocked || !item.effective_visible || block_focus {
                            modelcat_metal_view_unfocus(view_ptr as *mut std::ffi::c_void);
                        } else if !live_resizing && item.rect.focused {
                            // Never steal First Responder from WKWebView during live splitter/drawer
                            // drag, inline rename, or while a floating popover/menu is open: making
                            // the Metal NSView first responder fires `window.blur` in WKWebView and
                            // steals keyboard control from open menus/inputs or aborts pointer drags.
                            modelcat_metal_view_focus(view_ptr as *mut std::ffi::c_void);
                        }
                    }
                    // Perform at most ONE present per layout sync:
                    // - Skip during active `live_resizing` drag (CoreAnimation clips the layer at 120 FPS).
                    // - Skip if an already-visible view's `on_resize` just presented the reflowed grid.
                    // - Present when unhiding a warm pooled view (`!was_visible`) or ending a live drag
                    //   where grid dims did not change, so stale drawables never linger.
                    // - Skip if the slot is actively holding a blank/sparse post-resize clear-screen frame.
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
        } else {
            manager.set_focus_suspended(next_focus_suspended);
        }
    }

    Ok(())
}

#[tauri::command]
pub(super) async fn host_native_terminal_focus(
    app: tauri::AppHandle,
    slot_id: String,
    host_id: Option<String>,
    session_id: Option<String>,
) -> std::result::Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let manager = app.state::<Arc<NativeTerminalManager>>();
        if manager.is_focus_suspended() {
            return Ok(());
        }
        let slot = {
            let map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
            session_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .and_then(|sid| {
                    let key = SlotPoolKey {
                        host_id: normalize_host_id(host_id.as_deref()),
                        session_id: sid.to_owned(),
                    };
                    map.get(&key).cloned()
                })
                .or_else(|| {
                    map.values()
                        .find(|s| {
                            let guard = s.inner.lock().unwrap_or_else(|e| e.into_inner());
                            guard.visible && guard.slot_id == slot_id
                        })
                        .cloned()
                })
                .or_else(|| {
                    parse_active_session_key(&slot_id).and_then(|k| map.get(&k).cloned())
                })
        };
        let Some(slot) = slot else {
            return Ok(());
        };
        let manager_for_main = Arc::clone(manager.inner());
        let _ = app.run_on_main_thread(move || {
            if manager_for_main.is_focus_suspended() || slot.destroyed.load(Ordering::Acquire) {
                return;
            }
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

        // Unfocusing resigns First Responder on all pooled views WITHOUT hiding them so
        // inline HTML inputs (e.g. tab/pane rename) receive keyboard focus with zero flash.
        if action == "unfocus" {
            manager.set_focus_suspended(true);
            let all_slots: Vec<Arc<NativeSlot>> = {
                let map = manager.slots.lock().unwrap_or_else(|e| e.into_inner());
                map.values()
                    .map(|slot| {
                        let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                        guard.focused = false;
                        Arc::clone(slot)
                    })
                    .collect()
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
                                modelcat_metal_view_unfocus(vp as *mut std::ffi::c_void);
                            }
                        }
                    }
                });
            }
            return Ok(());
        }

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
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .and_then(|sess_id| {
                    if payload.host_id.is_some() {
                        let key = SlotPoolKey {
                            host_id: normalize_host_id(payload.host_id.as_deref()),
                            session_id: sess_id.to_owned(),
                        };
                        map.get(&key).cloned()
                    } else {
                        parse_active_session_key(sess_id)
                            .and_then(|k| map.get(&k).cloned())
                            .or_else(|| {
                                map.values()
                                    .find(|s| s.session_id == sess_id)
                                    .cloned()
                            })
                    }
                })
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
                let target_key = found.as_ref().map(|s| s.pool_key());
                map.values()
                    .filter(|s| Some(s.pool_key()) != target_key)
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
                "paste_text" => {
                    if let Some(text) = input_data.filter(|s| !s.is_empty()) {
                        let (encoded, needs_immediate_render) = {
                            let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                            let cancelled_hold = guard.cancel_resize_hold();
                            let was_scrolled_up = guard.grid.display_offset() > 0;
                            let had_selection = guard.grid.has_selection();
                            let mode = guard.grid.mode();
                            guard.grid.scroll_to_bottom();
                            guard.grid.clear_selection();
                            (
                                encode_paste(&text, mode),
                                was_scrolled_up || had_selection || cancelled_hold,
                            )
                        };
                        slot.send_input(encoded);
                        if needs_immediate_render {
                            slot.render_now_on_main_thread();
                        }
                    }
                }
                "scroll_to_bottom" => {
                    let was_scrolled_up = {
                        let mut guard = slot.inner.lock().unwrap_or_else(|e| e.into_inner());
                        let scrolled = guard.grid.display_offset() > 0;
                        guard.grid.scroll_to_bottom();
                        scrolled
                    };
                    if was_scrolled_up {
                        slot.render_if_not_holding_on_main_thread();
                    }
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
