//! "关闭窗口后常驻菜单栏" — keep ModelCat running from the macOS menu bar after
//! the main window is closed.
//!
//! * The preference lives next to `appearance.json` in the app config dir
//!   (`window-behavior.json`) and defaults to ON when the file is missing.
//! * When ON (macOS only) a template status item is shown in the menu bar, and
//!   closing the main window hides it *and* switches the app to
//!   `ActivationPolicy::Accessory` so the Dock icon disappears while terminals
//!   and services keep running. Every path that shows the main window goes
//!   through [`restore_foreground`] first so the app regains its Dock icon,
//!   ⌘Tab entry, app menu and keyboard/IME focus.
//! * When OFF the behaviour is exactly the previous one: the window hides, the
//!   app stays in the Dock and no status item is created.

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

pub(super) const WINDOW_BEHAVIOR_FILE: &str = "window-behavior.json";
#[cfg(target_os = "macos")]
const MENU_BAR_TRAY_ID: &str = "modelcat-menu-bar";
#[cfg(target_os = "macos")]
const MENU_BAR_STATUS_ID: &str = "menu-bar-status";
pub(super) const MENU_BAR_OPEN_ID: &str = "menu-bar-open";
pub(super) const MENU_BAR_TERMINAL_ID: &str = "menu-bar-terminal";
pub(super) const MENU_BAR_LAUNCHER_ID: &str = "menu-bar-launcher";
pub(super) const MENU_BAR_MODELS_ID: &str = "menu-bar-models";
pub(super) const MENU_BAR_EGRESS_ID: &str = "menu-bar-egress";
pub(super) const MENU_BAR_SETTINGS_ID: &str = "menu-bar-settings";
pub(super) const MENU_BAR_CHECK_UPDATES_ID: &str = "menu-bar-check-updates";
pub(super) const MENU_BAR_QUIT_ID: &str = "menu-bar-quit";

#[derive(Debug, Default, Clone, PartialEq, Eq, Deserialize)]
pub(super) struct MenuBarStatusSnapshot {
    #[serde(default)]
    pub(super) running: bool,
    #[serde(default)]
    pub(super) ssh_host_name: Option<String>,
    #[serde(default)]
    pub(super) remote_label: Option<String>,
    #[serde(default)]
    pub(super) terminal_count: usize,
    #[serde(default)]
    pub(super) terminal_blocked_count: usize,
    #[serde(default)]
    pub(super) terminal_working_count: usize,
    #[serde(default)]
    pub(super) terminal_done_count: usize,
    #[serde(default)]
    pub(super) egress_active: bool,
}

/// Formats the read-only top status item of the macOS menu bar dropdown.
pub(super) fn format_runtime_status_label(
    running: bool,
    ssh_host_name: Option<&str>,
    remote_label: Option<&str>,
) -> String {
    if let Some(host) = ssh_host_name.map(str::trim).filter(|s| !s.is_empty()) {
        return if running {
            format!("运行中（SSH: {host}）")
        } else {
            format!("已断开（SSH: {host}）")
        };
    }
    if running {
        if let Some(remote) = remote_label.map(str::trim).filter(|s| !s.is_empty()) {
            return format!("运行中（{remote}）");
        }
        return "运行中（本机）".to_owned();
    }
    "未启动".to_owned()
}

/// Formats the "打开终端" menu item label reflecting the highest-priority session state.
pub(super) fn format_terminal_menu_label(
    count: usize,
    blocked_count: usize,
    working_count: usize,
    done_count: usize,
) -> String {
    if blocked_count > 0 {
        format!("打开终端（{blocked_count} 待确认）")
    } else if working_count > 0 {
        format!("打开终端（{working_count} 运行中）")
    } else if done_count > 0 {
        format!("打开终端（{done_count} 已完成）")
    } else if count > 0 {
        format!("打开终端（{count}）")
    } else {
        "打开终端".to_owned()
    }
}

/// Formats the "固定出口" menu item label.
pub(super) const fn format_egress_menu_label(active: bool) -> &'static str {
    if active {
        "固定出口（已开启）"
    } else {
        "固定出口"
    }
}

fn default_keep_in_menu_bar() -> bool {
    true
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct WindowBehavior {
    #[serde(default = "default_keep_in_menu_bar")]
    pub(super) keep_in_menu_bar: bool,
}

impl Default for WindowBehavior {
    fn default() -> Self {
        Self {
            keep_in_menu_bar: default_keep_in_menu_bar(),
        }
    }
}

/// Reads the saved window behaviour. A missing file means "never changed" and
/// yields the defaults (menu bar residency ON); an unreadable or corrupt file
/// also falls back to the defaults so a bad file can never strand the app.
pub(super) fn load_window_behavior(path: &Path) -> WindowBehavior {
    match std::fs::read(path) {
        Ok(data) => serde_json::from_slice(&data).unwrap_or_else(|error| {
            tracing::warn!("ignoring unreadable {}: {error}", path.display());
            WindowBehavior::default()
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => WindowBehavior::default(),
        Err(error) => {
            tracing::warn!("cannot read {}: {error}", path.display());
            WindowBehavior::default()
        }
    }
}

/// Atomically persists the window behaviour (write temp file + rename).
pub(super) fn save_window_behavior(path: &Path, prefs: WindowBehavior) -> Result<()> {
    let dir = path.parent().context("偏好设置路径无效")?;
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(format!("window-behavior-{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&tmp, serde_json::to_vec(&prefs)?)?;
    if let Err(error) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(error.into());
    }
    Ok(())
}

/// What closing the main window (red button / ⌘W fallthrough) should do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum CloseAction {
    /// Hide the window and switch to `ActivationPolicy::Accessory` so the Dock
    /// icon disappears while terminals and services keep running from the menu bar.
    HideAccessory,
    /// Hide the window while keeping the Dock icon (legacy macOS OFF behavior).
    HideKeepDock,
    /// Gracefully quit (non-macOS platforms have no background residency).
    Quit,
}

pub(super) const fn close_action(keep_in_menu_bar: bool, macos: bool) -> CloseAction {
    if !macos {
        CloseAction::Quit
    } else if keep_in_menu_bar {
        CloseAction::HideAccessory
    } else {
        CloseAction::HideKeepDock
    }
}

#[cfg(target_os = "macos")]
#[derive(Clone)]
struct MenuBarDynamicItems {
    status: tauri::menu::MenuItem<tauri::Wry>,
    terminal: tauri::menu::MenuItem<tauri::Wry>,
    egress: tauri::menu::MenuItem<tauri::Wry>,
}

pub(super) struct MenuBarState {
    keep_in_menu_bar: AtomicBool,
    /// True while we have switched the app to `ActivationPolicy::Accessory`.
    accessory: AtomicBool,
    path: Mutex<Option<PathBuf>>,
    status_snapshot: Mutex<MenuBarStatusSnapshot>,
    #[cfg(target_os = "macos")]
    dynamic_items: Mutex<Option<MenuBarDynamicItems>>,
}

impl Default for MenuBarState {
    fn default() -> Self {
        Self {
            keep_in_menu_bar: AtomicBool::new(default_keep_in_menu_bar()),
            accessory: AtomicBool::new(false),
            path: Mutex::new(None),
            status_snapshot: Mutex::new(MenuBarStatusSnapshot::default()),
            #[cfg(target_os = "macos")]
            dynamic_items: Mutex::new(None),
        }
    }
}

impl MenuBarState {
    /// Points the state at its preference file and loads the saved value.
    pub(super) fn configure_path(&self, path: PathBuf) -> bool {
        let prefs = load_window_behavior(&path);
        self.keep_in_menu_bar
            .store(prefs.keep_in_menu_bar, Ordering::SeqCst);
        *self.path.lock().unwrap() = Some(path);
        prefs.keep_in_menu_bar
    }

    pub(super) fn keep_in_menu_bar(&self) -> bool {
        self.keep_in_menu_bar.load(Ordering::SeqCst)
    }

    /// Persists first, then updates the in-memory value, so a failed write
    /// never leaves the UI showing a value that will not survive a restart.
    pub(super) fn set_keep_in_menu_bar(&self, enabled: bool) -> Result<()> {
        let path = self
            .path
            .lock()
            .unwrap()
            .clone()
            .context("偏好设置尚未就绪")?;
        save_window_behavior(
            &path,
            WindowBehavior {
                keep_in_menu_bar: enabled,
            },
        )?;
        self.keep_in_menu_bar.store(enabled, Ordering::SeqCst);
        Ok(())
    }

    pub(super) fn status_snapshot(&self) -> MenuBarStatusSnapshot {
        self.status_snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Updates the cached menu bar status snapshot, returning `true` iff it changed.
    pub(super) fn update_status_snapshot(&self, next: MenuBarStatusSnapshot) -> bool {
        let mut guard = self
            .status_snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if *guard == next {
            return false;
        }
        *guard = next;
        true
    }

    #[cfg(target_os = "macos")]
    fn dynamic_items(&self) -> Option<MenuBarDynamicItems> {
        self.dynamic_items
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    #[cfg(target_os = "macos")]
    fn set_dynamic_items(&self, items: Option<MenuBarDynamicItems>) {
        *self
            .dynamic_items
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = items;
    }
}

/// Loads the preference and creates the status item if needed. Call from setup.
pub(super) fn configure(app: &tauri::AppHandle) {
    use std::sync::Arc;
    use tauri::Manager;
    let path = app
        .path()
        .app_config_dir()
        .map(|dir| dir.join(WINDOW_BEHAVIOR_FILE))
        .unwrap_or_else(|_| {
            PathBuf::from(channel_node::state::data_dir()).join(WINDOW_BEHAVIOR_FILE)
        });
    app.state::<Arc<MenuBarState>>().configure_path(path);
    sync_menu_bar_item(app);
}

/// Creates or removes the status item so it matches the preference. When the
/// preference is turned off while the app sits in Accessory mode, the Dock
/// icon is restored immediately (the window stays hidden, matching OFF).
pub(super) fn sync_menu_bar_item(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let app_handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            use std::sync::Arc;
            use tauri::Manager;
            let state = app_handle.state::<Arc<MenuBarState>>().inner().clone();
            if state.keep_in_menu_bar() {
                if app_handle.tray_by_id(MENU_BAR_TRAY_ID).is_none() {
                    if let Err(error) = build_menu_bar_item(&app_handle) {
                        tracing::warn!("could not create the menu bar item: {error:#}");
                    }
                }
            } else {
                restore_foreground(&app_handle);
                state.set_dynamic_items(None);
                let _ = app_handle.remove_tray_by_id(MENU_BAR_TRAY_ID);
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
    }
}

#[cfg(target_os = "macos")]
fn build_menu_bar_item(app: &tauri::AppHandle) -> tauri::Result<()> {
    use std::sync::Arc;
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::TrayIconBuilder;
    use tauri::Manager;

    let state = app.state::<Arc<MenuBarState>>().inner().clone();
    let snap = state.status_snapshot();
    let status_text = format_runtime_status_label(
        snap.running,
        snap.ssh_host_name.as_deref(),
        snap.remote_label.as_deref(),
    );
    let terminal_text = format_terminal_menu_label(
        snap.terminal_count,
        snap.terminal_blocked_count,
        snap.terminal_working_count,
        snap.terminal_done_count,
    );
    let egress_text = format_egress_menu_label(snap.egress_active);

    let status = MenuItem::with_id(app, MENU_BAR_STATUS_ID, status_text, false, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let open = MenuItem::with_id(app, MENU_BAR_OPEN_ID, "打开 ModelCat", true, None::<&str>)?;
    let terminal =
        MenuItem::with_id(app, MENU_BAR_TERMINAL_ID, terminal_text, true, None::<&str>)?;
    let launcher = MenuItem::with_id(app, MENU_BAR_LAUNCHER_ID, "快速启动器", true, None::<&str>)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let models = MenuItem::with_id(app, MENU_BAR_MODELS_ID, "模型来源", true, None::<&str>)?;
    let egress = MenuItem::with_id(app, MENU_BAR_EGRESS_ID, egress_text, true, None::<&str>)?;
    let sep3 = PredefinedMenuItem::separator(app)?;
    let settings = MenuItem::with_id(app, MENU_BAR_SETTINGS_ID, "设置…", true, None::<&str>)?;
    let check_updates =
        MenuItem::with_id(app, MENU_BAR_CHECK_UPDATES_ID, "检查更新…", true, None::<&str>)?;
    let sep4 = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, MENU_BAR_QUIT_ID, "退出 ModelCat", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &status,
            &sep1,
            &open,
            &terminal,
            &launcher,
            &sep2,
            &models,
            &egress,
            &sep3,
            &settings,
            &check_updates,
            &sep4,
            &quit,
        ],
    )?;
    // Standard macOS menu bar behavior: left-click (and right-click) opens the dropdown menu.
    // Menu item clicks are delivered to the app-wide `on_menu_event` handler.
    TrayIconBuilder::with_id(MENU_BAR_TRAY_ID)
        .icon(tauri::include_image!("icons/menubar-template@2x.png"))
        .icon_as_template(true)
        .tooltip("ModelCat")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .build(app)?;
    state.set_dynamic_items(Some(MenuBarDynamicItems {
        status,
        terminal,
        egress,
    }));
    Ok(())
}

pub(super) fn sync_menu_bar_dynamic_labels(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let app_handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            use std::sync::Arc;
            use tauri::Manager;
            let state = app_handle.state::<Arc<MenuBarState>>().inner().clone();
            let Some(items) = state.dynamic_items() else {
                return;
            };
            let snap = state.status_snapshot();
            let _ = items.status.set_text(format_runtime_status_label(
                snap.running,
                snap.ssh_host_name.as_deref(),
                snap.remote_label.as_deref(),
            ));
            let _ = items.terminal.set_text(format_terminal_menu_label(
                snap.terminal_count,
                snap.terminal_blocked_count,
                snap.terminal_working_count,
                snap.terminal_done_count,
            ));
            let _ = items
                .egress
                .set_text(format_egress_menu_label(snap.egress_active));
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
    }
}

/// Drops the Dock icon after the main window has been hidden. Only switches to
/// Accessory when the status item actually exists, so the user can always get
/// back to the window.
pub(super) fn enter_background(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    {
        use std::sync::Arc;
        use tauri::Manager;
        let state = app.state::<Arc<MenuBarState>>();
        if !state.keep_in_menu_bar() || app.tray_by_id(MENU_BAR_TRAY_ID).is_none() {
            return;
        }
        if app
            .set_activation_policy(tauri::ActivationPolicy::Accessory)
            .is_ok()
        {
            state.accessory.store(true, Ordering::SeqCst);
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
    }
}

/// Restores the regular (Dock + ⌘Tab + app menu) activation policy. Must run
/// before the main window is shown/focused.
pub(super) fn restore_foreground(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    {
        use std::sync::Arc;
        use tauri::Manager;
        let state = app.state::<Arc<MenuBarState>>();
        if state.accessory.load(Ordering::SeqCst) {
            match app.set_activation_policy(tauri::ActivationPolicy::Regular) {
                Ok(()) => {
                    state.accessory.store(false, Ordering::SeqCst);
                }
                Err(error) => {
                    tracing::warn!("could not restore the Dock icon: {error}");
                }
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
    }
}

#[derive(Debug, Serialize)]
pub(super) struct MenuBarPreference {
    enabled: bool,
    supported: bool,
}

#[tauri::command]
pub(super) fn desktop_menu_bar(
    window: tauri::WebviewWindow,
    enabled: Option<bool>,
) -> std::result::Result<MenuBarPreference, String> {
    use std::sync::Arc;
    use tauri::Manager;
    if window.label() != "main" {
        return Err("请在 ModelCat 设置中修改此选项".into());
    }
    let supported = cfg!(target_os = "macos");
    let app = window.app_handle();
    let state = app.state::<Arc<MenuBarState>>();
    if let Some(enabled) = enabled {
        if !supported {
            return Err("当前系统不支持常驻菜单栏".into());
        }
        state
            .set_keep_in_menu_bar(enabled)
            .map_err(|error| format!("无法保存窗口偏好：{error:#}"))?;
        sync_menu_bar_item(app);
    }
    Ok(MenuBarPreference {
        enabled: state.keep_in_menu_bar(),
        supported,
    })
}

#[tauri::command]
pub(super) fn desktop_update_menu_bar_status(
    window: tauri::WebviewWindow,
    status: MenuBarStatusSnapshot,
) -> std::result::Result<(), String> {
    use std::sync::Arc;
    use tauri::Manager;
    if window.label() != "main" {
        return Ok(());
    }
    let app = window.app_handle();
    let state = app.state::<Arc<MenuBarState>>();
    if !state.update_status_snapshot(status) {
        return Ok(());
    }
    sync_menu_bar_dynamic_labels(app);
    Ok(())
}
