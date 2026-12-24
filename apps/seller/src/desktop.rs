mod downloads;
mod external_editor;
mod host_commands;
mod menu_bar;
mod native_terminal;
mod platform_ui;
mod workspace_commands;

#[cfg(test)]
mod tests;

use crate::vm;
use anyhow::Result;
use channel_node::local_host::{LocalHostState, TargetMode, TARGET_MODE_FILE};
use channel_node::ssh_tunnel::{SshTunnelManager, SSH_HOSTS_FILE};
use platform_ui::{
    classify_webview_navigation, open_login, saved_appearance, should_open_url_externally,
    WebviewNavigationDecision,
};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::menu::{Menu, MenuItem, MenuItemKind, Submenu};
use tauri::window::Color;
use tauri::{Emitter, Manager, Theme, WebviewUrl, WebviewWindowBuilder};

static VM_MONITOR_STARTED: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "macos")]
static DESKTOP_APP_HANDLE: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

#[cfg(target_os = "macos")]
extern "C" {
    fn modelcat_cancel_pending_fullscreen_hide();
    fn modelcat_exit_fullscreen_then_notify(
        ns_window_ptr: *mut std::ffi::c_void,
        gen: u64,
        on_complete: extern "C" fn(u64),
    ) -> bool;
}

#[derive(Default)]
pub(self) struct PendingFullscreenHide {
    next_gen: AtomicU64,
    pending_gen: Mutex<Option<u64>>,
}

impl PendingFullscreenHide {
    pub(self) fn begin_or_reuse(&self) -> (u64, bool) {
        let mut guard = self.pending_gen.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = *guard {
            return (existing, false);
        }
        let gen = self.next_gen.fetch_add(1, Ordering::SeqCst) + 1;
        *guard = Some(gen);
        (gen, true)
    }

    pub(self) fn is_pending(&self) -> bool {
        self.pending_gen
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_some()
    }

    pub(self) fn cancel(&self) -> bool {
        let mut guard = self.pending_gen.lock().unwrap_or_else(|e| e.into_inner());
        guard.take().is_some()
    }

    pub(self) fn complete_if_matches(&self, gen: u64) -> bool {
        let mut guard = self.pending_gen.lock().unwrap_or_else(|e| e.into_inner());
        if *guard == Some(gen) {
            *guard = None;
            true
        } else {
            false
        }
    }
}

pub(self) fn is_tauri_shell_url(url: &tauri::Url) -> bool {
    url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost")
}

struct MainWindowVisibility {
    visible_tx: tokio::sync::watch::Sender<bool>,
}

impl Default for MainWindowVisibility {
    fn default() -> Self {
        let (visible_tx, _) = tokio::sync::watch::channel(true);
        Self { visible_tx }
    }
}

pub(self) fn ensure_vm_monitor_started(app: &tauri::AppHandle) {
    if !VM_MONITOR_STARTED.swap(true, Ordering::SeqCst) {
        let visible_rx = app
            .state::<Arc<MainWindowVisibility>>()
            .visible_tx
            .subscribe();
        tauri::async_runtime::spawn(vm::monitor_workspace(app.clone(), visible_rx));
    }
}

pub(self) fn sync_workspace_tools_menu_label(app: &tauri::AppHandle, is_legacy_vm: bool) {
    let label = if is_legacy_vm {
        "工具管理"
    } else {
        "打开启动器"
    };
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(menu) = app_handle.menu() else {
            return;
        };
        if let Ok(items) = menu.items() {
            for item in items {
                if let MenuItemKind::Submenu(submenu) = item {
                    if let Some(MenuItemKind::MenuItem(tools)) = submenu.get("workspace-tools") {
                        let _ = tools.set_text(label);
                        return;
                    }
                }
            }
        }
    });
}

fn emit_main_window_visibility(app: &tauri::AppHandle, visible: bool, focused: bool) {
    let vis = app.state::<Arc<MainWindowVisibility>>();
    let _ = vis.visible_tx.send_if_modified(|current| {
        if *current != visible {
            *current = visible;
            true
        } else {
            false
        }
    });
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.emit(
            "desktop-window-visibility",
            serde_json::json!({ "visible": visible, "focused": focused }),
        );
    }
}

fn finish_hide_main_window(app: &tauri::AppHandle) {
    let keep_in_menu_bar = app
        .state::<Arc<menu_bar::MenuBarState>>()
        .keep_in_menu_bar();
    match menu_bar::close_action(keep_in_menu_bar, cfg!(target_os = "macos")) {
        menu_bar::CloseAction::HideAccessory => {
            app.state::<Arc<native_terminal::NativeTerminalManager>>()
                .hide_all(app);
            emit_main_window_visibility(app, false, false);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.hide();
            }
            menu_bar::enter_background(app);
        }
        menu_bar::CloseAction::HideKeepDock => {
            app.state::<Arc<native_terminal::NativeTerminalManager>>()
                .hide_all(app);
            emit_main_window_visibility(app, false, false);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.hide();
            }
        }
        menu_bar::CloseAction::Quit => {
            handle_desktop_quit(app);
        }
    }
}

#[cfg(target_os = "macos")]
extern "C" fn on_fullscreen_exit_complete(gen: u64) {
    if let Some(app) = DESKTOP_APP_HANDLE.get() {
        let pending = app.state::<Arc<PendingFullscreenHide>>();
        if gen == 0 {
            pending.cancel();
            return;
        }
        if !pending.complete_if_matches(gen) {
            return;
        }
        if app.state::<Arc<LocalHostState>>().is_exiting() {
            return;
        }
        finish_hide_main_window(app);
    }
}

fn hide_or_close_main_window(app: &tauri::AppHandle) {
    let keep_in_menu_bar = app
        .state::<Arc<menu_bar::MenuBarState>>()
        .keep_in_menu_bar();
    if matches!(
        menu_bar::close_action(keep_in_menu_bar, cfg!(target_os = "macos")),
        menu_bar::CloseAction::Quit
    ) {
        handle_desktop_quit(app);
        return;
    }

    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if app_handle.state::<Arc<LocalHostState>>().is_exiting() {
            return;
        }
        #[cfg(target_os = "macos")]
        {
            let _ = DESKTOP_APP_HANDLE.set(app_handle.clone());
            let pending = app_handle.state::<Arc<PendingFullscreenHide>>();
            if pending.is_pending() {
                // Fullscreen exit animation is already in flight; let its completion
                // notification or fallback timer perform the hide without cancelling it
                // mid-transition (AppKit clears NSWindowStyleMaskFullScreen before the
                // Space transition finishes).
                return;
            }
            if let Some(window) = app_handle.get_webview_window("main") {
                if window.is_fullscreen().unwrap_or(false) {
                    let (gen, started) = pending.begin_or_reuse();
                    if !started {
                        return;
                    }
                    let handed_off = window.ns_window().ok().is_some_and(|ptr| unsafe {
                        modelcat_exit_fullscreen_then_notify(
                            ptr,
                            gen,
                            on_fullscreen_exit_complete,
                        )
                    });
                    if handed_off {
                        return;
                    }
                    let _ = pending.complete_if_matches(gen);
                } else {
                    unsafe { modelcat_cancel_pending_fullscreen_hide() };
                }
            }
        }
        finish_hide_main_window(&app_handle);
    });
}

fn handle_desktop_close(app: &tauri::AppHandle) {
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        for (label, window) in app_handle.webview_windows() {
            if label != "main" && window.is_focused().unwrap_or(false) {
                let _ = window.close();
                return;
            }
        }
        if let Some(window) = app_handle.get_webview_window("main") {
            if !window.is_visible().unwrap_or(false) {
                return;
            }
            if window.url().is_ok_and(|url| is_tauri_shell_url(&url)) {
                let _ = window.eval("window.modelcatHandleCloseShortcut?.()");
            } else {
                hide_or_close_main_window(&app_handle);
            }
        }
    });
}

#[tauri::command]
fn hide_main_window(app: tauri::AppHandle, window: tauri::WebviewWindow) {
    if window.label() != "main" {
        let _ = window.close();
        return;
    }
    hide_or_close_main_window(&app);
}

fn is_predefined_close_window(kind: &MenuItemKind<tauri::Wry>) -> bool {
    matches!(
        kind,
        MenuItemKind::Predefined(item)
            if item.text().ok().is_some_and(|text| {
                let lower = text.replace('&', "").to_ascii_lowercase();
                lower.contains("close") || lower.contains("关闭")
            })
    )
}

fn is_predefined_separator(kind: &MenuItemKind<tauri::Wry>) -> bool {
    matches!(
        kind,
        MenuItemKind::Predefined(item) if item.text().ok().is_some_and(|text| text.is_empty())
    )
}

pub(crate) fn show_main_window(app: &tauri::AppHandle) {
    if app.state::<Arc<LocalHostState>>().is_exiting() {
        return;
    }
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if app_handle.state::<Arc<LocalHostState>>().is_exiting() {
            return;
        }
        app_handle.state::<Arc<PendingFullscreenHide>>().cancel();
        #[cfg(target_os = "macos")]
        unsafe {
            modelcat_cancel_pending_fullscreen_hide();
        }
        menu_bar::restore_foreground(&app_handle);
        if let Some(window) = app_handle.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
            emit_main_window_visibility(&app_handle, true, true);
        }
    });
}

fn hide_all_windows_for_quit(app: &tauri::AppHandle) {
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        app_handle.state::<Arc<PendingFullscreenHide>>().cancel();
        #[cfg(target_os = "macos")]
        unsafe {
            modelcat_cancel_pending_fullscreen_hide();
        }
        emit_main_window_visibility(&app_handle, false, false);
        for (label, window) in app_handle.webview_windows() {
            let _ = window.hide();
            if label != "main" {
                let _ = window.close();
            }
        }
    });
}

const DESKTOP_QUIT_SHUTDOWN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

fn handle_desktop_quit(app: &tauri::AppHandle) {
    app.state::<Arc<native_terminal::NativeTerminalManager>>()
        .detach_all();
    app.state::<Arc<SshTunnelManager>>().disconnect_sync();
    let local_host = app.state::<Arc<LocalHostState>>().inner().clone();
    if local_host.is_legacy_vm() {
        vm::stop_workspace(app, true);
        return;
    }
    if !local_host.begin_exit() {
        hide_all_windows_for_quit(app);
        return;
    }
    hide_all_windows_for_quit(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if tokio::time::timeout(
            DESKTOP_QUIT_SHUTDOWN_TIMEOUT,
            local_host.shutdown_local_host(),
        )
        .await
        .is_err()
        {
            tracing::warn!(
                "desktop quit local host shutdown timed out after {:?}; forcing exit",
                DESKTOP_QUIT_SHUTDOWN_TIMEOUT
            );
        }
        app.exit(0);
    });
}

fn handle_system_exit(app: &tauri::AppHandle) {
    app.state::<Arc<native_terminal::NativeTerminalManager>>()
        .detach_all();
    app.state::<Arc<SshTunnelManager>>().disconnect_sync();
    let local_host = app.state::<Arc<LocalHostState>>().inner().clone();
    if local_host.is_legacy_vm() {
        vm::stop_workspace_on_system_exit(app);
    } else {
        local_host.shutdown_local_host_blocking();
    }
}

fn handle_stop_workspace(app: &tauri::AppHandle) {
    app.state::<Arc<native_terminal::NativeTerminalManager>>()
        .detach_all();
    let ssh_tunnel = app.state::<Arc<SshTunnelManager>>().inner().clone();
    if ssh_tunnel.status().active_host_id.is_some() {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            ssh_tunnel.disconnect().await;
            if let Some(window) = app.get_webview_window("main") {
                let url = tauri::Url::parse("tauri://localhost/vm.html").unwrap();
                let _ = window.navigate(url);
                show_main_window(&app);
            }
        });
        return;
    }
    let local_host = app.state::<Arc<LocalHostState>>().inner().clone();
    if local_host.is_legacy_vm() {
        vm::stop_workspace(app, false);
        return;
    }
    let is_local_host = matches!(local_host.current_mode(), TargetMode::LocalHost { .. });
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        ssh_tunnel.disconnect().await;
        local_host.shutdown_local_host().await;
        if let Some(window) = app.get_webview_window("main") {
            let target = if is_local_host {
                "tauri://localhost/vm.html?action=stopped"
            } else {
                "tauri://localhost/vm.html?page=settings&section=runtime"
            };
            let url = tauri::Url::parse(target).unwrap();
            let _ = window.navigate(url);
            show_main_window(&app);
        }
    });
}

#[cfg(target_os = "macos")]
fn install_desktop_shortcuts(app: &tauri::AppHandle) {
    static APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();
    extern "C" fn quit() {
        if let Some(app) = APP.get() {
            handle_desktop_quit(app);
        }
    }
    extern "C" fn close_window() {
        if let Some(app) = APP.get() {
            handle_desktop_close(app);
        }
    }
    extern "C" {
        fn modelcat_install_desktop_shortcuts(
            quit: extern "C" fn(),
            close_window: extern "C" fn(),
        );
    }
    if APP.set(app.clone()).is_ok() {
        // Tauri calls setup on the AppKit main thread.
        unsafe { modelcat_install_desktop_shortcuts(quit, close_window) };
    }
}

fn canvas_color(theme: Theme) -> Color {
    if theme == Theme::Dark {
        Color(25, 26, 27, 255)
    } else {
        Color(250, 248, 245, 255)
    }
}

pub fn run() -> Result<()> {
    let state = Arc::new(vm::VmState::default());
    let local_host = Arc::new(LocalHostState::default());
    let ssh_tunnel = Arc::new(SshTunnelManager::default());
    let updater = Arc::new(channel_node::updater::UpdaterState::new());
    let window_visibility = Arc::new(MainWindowVisibility::default());
    let menu_bar_state = Arc::new(menu_bar::MenuBarState::default());
    let pending_fullscreen_hide = Arc::new(PendingFullscreenHide::default());
    let native_terminals = Arc::new(native_terminal::NativeTerminalManager::default());
    let result = tauri::Builder::default()
        .manage(state)
        .manage(local_host)
        .manage(ssh_tunnel)
        .manage(updater)
        .manage(window_visibility)
        .manage(menu_bar_state)
        .manage(pending_fullscreen_hide)
        .manage(native_terminals)
        .manage(crate::codex_login::CodexLogin::default())
        .manage(crate::codex_login::AuthorizationWindows::default())
        .invoke_handler(tauri::generate_handler![
            platform_ui::desktop_appearance,
            menu_bar::desktop_menu_bar,
            menu_bar::desktop_update_menu_bar_status,
            hide_main_window,
            native_terminal::host_native_terminal_supported,
            native_terminal::host_native_terminal_sync_layout,
            native_terminal::host_native_terminal_focus,
            native_terminal::host_native_terminal_action,
            native_terminal::host_native_terminal_detach_all,
            host_commands::host_target_get,
            host_commands::host_target_set,
            host_commands::host_start_local,
            host_commands::host_stop_local,
            host_commands::ssh_hosts_list,
            host_commands::ssh_host_probe_all,
            host_commands::ssh_host_save,
            host_commands::ssh_host_delete,
            host_commands::ssh_host_connect,
            host_commands::ssh_host_cancel_connect,
            host_commands::ssh_host_select_local,
            host_commands::ssh_host_disconnect,
            workspace_commands::host_workspace_config_get,
            workspace_commands::host_workspace_config_put,
            workspace_commands::host_cat_relay_config_get,
            workspace_commands::host_cat_relay_config_put,
            workspace_commands::host_cat_relay_regions,
            workspace_commands::host_cat_relay_profile,
            workspace_commands::host_cat_relay_check,
            workspace_commands::host_terminal_proxy_status,
            workspace_commands::host_cat_account_summary,
            workspace_commands::host_private_bridge_pause,
            workspace_commands::host_bind_node,
            workspace_commands::host_bridge_quick_bind,
            workspace_commands::host_node_unbind,
            workspace_commands::host_update_check,
            workspace_commands::host_update_apply,
            platform_ui::host_open_external_url,
            downloads::host_download_dir_get,
            downloads::host_download_dir_choose,
            downloads::host_download_dir_reset,
            downloads::host_download_terminal_file,
            downloads::host_reveal_in_finder,
            external_editor::host_external_editor_get,
            external_editor::host_external_editor_set,
            external_editor::host_open_terminal_file_external,
            host_commands::host_write_clipboard,
            host_commands::host_reset_ime_context,
            platform_ui::choose_project_directory,
            vm::vm_default_directory,
            vm::vm_workspace_directory,
            vm::vm_choose_directory,
            vm::vm_platform_gateway,
            vm::vm_platform_verified,
            vm::vm_verify_platform,
            vm::vm_logout_platform,
            vm::vm_attach_workspace,
            vm::vm_start,
            vm::vm_open,
            vm::vm_stop,
            vm::vm_tool,
            vm::vm_resources,
            vm::vm_usage,
            vm::vm_stop_on_exit,
            crate::codex_login::workspace_authorization,
            crate::codex_login::close_workspace_authorization,
            crate::codex_login::codex_profiles,
            crate::codex_login::codex_account
        ])
        .menu(|app| {
            let menu = Menu::default(app)?;
            let settings =
                MenuItem::with_id(app, "desktop-settings", "设置…", true, Some("CmdOrCtrl+,"))?;
            let stop = MenuItem::with_id(app, "stop-workspace", "停止工作区", true, None::<&str>)?;
            let tools =
                MenuItem::with_id(app, "workspace-tools", "打开启动器", true, None::<&str>)?;
            if let Some(MenuItemKind::Submenu(application)) = menu.items()?.first() {
                #[cfg(target_os = "macos")]
                {
                    // Route Command-Q through graceful shutdown (closing the window only hides to background on macOS).
                    application.remove_at(application.items()?.len() - 1)?;
                    let quit = MenuItem::with_id(
                        app,
                        "desktop-quit",
                        "退出 ModelCat",
                        true,
                        Some("Cmd+Q"),
                    )?;
                    application.append(&quit)?;
                }
                application.insert(&settings, 2)?;
            }
            #[cfg(target_os = "macos")]
            let close_accel = Some("Cmd+W");
            #[cfg(not(target_os = "macos"))]
            let close_accel = Some("CmdOrCtrl+W");
            for item in menu.items()? {
                let MenuItemKind::Submenu(submenu) = item else {
                    continue;
                };
                let submenu_text = submenu.text().ok();
                if submenu_text.as_deref() == Some("File") {
                    let items = submenu.items()?;
                    for (idx, sub_item) in items.iter().enumerate().rev() {
                        if is_predefined_close_window(sub_item) {
                            submenu.remove_at(idx)?;
                        }
                    }
                    let close =
                        MenuItem::with_id(app, "desktop-close", "关闭", true, close_accel)?;
                    submenu.insert(&close, 0)?;
                } else if submenu.id() == tauri::menu::WINDOW_SUBMENU_ID
                    || submenu_text.as_deref() == Some("Window")
                {
                    // Remove Tauri's duplicate CloseWindow predefined item (and trailing separator)
                    // so Cmd+W routes solely through desktop-close.
                    let items = submenu.items()?;
                    let mut removed_close = false;
                    for (idx, sub_item) in items.iter().enumerate().rev() {
                        if is_predefined_close_window(sub_item) {
                            submenu.remove_at(idx)?;
                            removed_close = true;
                        }
                    }
                    if removed_close {
                        let remaining = submenu.items()?;
                        if let Some(last) = remaining.last() {
                            if is_predefined_separator(last) {
                                submenu.remove_at(remaining.len() - 1)?;
                            }
                        }
                    }
                }
            }
            menu.append(&Submenu::with_items(app, "工作区", true, &[&tools, &stop])?)?;
            Ok(menu)
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if id == menu_bar::MENU_BAR_OPEN_ID {
                show_main_window(app);
                return;
            }
            if id == menu_bar::MENU_BAR_QUIT_ID || id == "desktop-quit" {
                handle_desktop_quit(app);
                return;
            }
            if id == "desktop-close" {
                handle_desktop_close(app);
                return;
            }
            if id == "stop-workspace" {
                handle_stop_workspace(app);
                return;
            }
            let (page, section): (&str, Option<&str>) = match id {
                "desktop-settings" | menu_bar::MENU_BAR_SETTINGS_ID => ("settings", None),
                menu_bar::MENU_BAR_CHECK_UPDATES_ID => ("settings", Some("check-updates")),
                menu_bar::MENU_BAR_TERMINAL_ID => ("terminal", None),
                menu_bar::MENU_BAR_MODELS_ID => ("models", None),
                menu_bar::MENU_BAR_EGRESS_ID => ("egress", None),
                "workspace-tools" | menu_bar::MENU_BAR_LAUNCHER_ID => {
                    let local_host = app.state::<Arc<LocalHostState>>().inner();
                    if local_host.is_legacy_vm() {
                        ("tools", None)
                    } else {
                        ("local", None)
                    }
                }
                _ => return,
            };
            if let Some(window) = app.get_webview_window("main") {
                if window.url().is_ok_and(|url| is_tauri_shell_url(&url)) {
                    let js = match section {
                        Some(sec) => format!("window.modelcatOpenPage?.('{page}', '{sec}')"),
                        None => format!("window.modelcatOpenPage?.('{page}')"),
                    };
                    let _ = window.eval(js);
                } else {
                    let target = match section {
                        Some(sec) => format!("tauri://localhost/vm.html?page={page}&section={sec}"),
                        None => format!("tauri://localhost/vm.html?page={page}"),
                    };
                    let url = tauri::Url::parse(&target).unwrap();
                    let _ = window.navigate(url);
                }
                show_main_window(app);
            }
        })
        .setup(|app| {
            let title = if cfg!(debug_assertions) {
                "ModelCat 开发预览"
            } else {
                "ModelCat"
            };
            let target_config = app
                .path()
                .app_config_dir()
                .map(|dir| dir.join(TARGET_MODE_FILE))
                .unwrap_or_else(|_| {
                    PathBuf::from(channel_node::state::data_dir()).join(TARGET_MODE_FILE)
                });
            let ssh_hosts_config = app
                .path()
                .app_config_dir()
                .map(|dir| dir.join(SSH_HOSTS_FILE))
                .unwrap_or_else(|_| {
                    PathBuf::from(channel_node::state::data_dir()).join(SSH_HOSTS_FILE)
                });
            let local_host = app.state::<Arc<LocalHostState>>().inner().clone();
            local_host.set_resource_dir(app.path().resource_dir().ok());
            let initial_mode = local_host.configure_path(target_config);
            let ssh_tunnel = app.state::<Arc<SshTunnelManager>>().inner().clone();
            ssh_tunnel.configure_path(ssh_hosts_config);
            local_host.set_ssh_tunnel(Some(ssh_tunnel.clone()));
            sync_workspace_tools_menu_label(
                app.handle(),
                matches!(initial_mode, TargetMode::LegacyVm),
            );

            let appearance = saved_appearance(app.handle()).unwrap_or_default();
            app.set_theme(appearance.theme());
            menu_bar::configure(app.handle());
            let nav_host = local_host.clone();
            let nav_ssh = ssh_tunnel.clone();
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("vm.html".into()))
                .title(title)
                .inner_size(1120.0, 780.0)
                .min_inner_size(800.0, 600.0)
                .incognito(true)
                .disable_drag_drop_handler()
                .on_navigation(move |target| {
                    let legacy_vm_port = nav_host
                        .is_legacy_vm()
                        .then(vm::workspace_host_port);
                    match classify_webview_navigation(
                        target,
                        |origin| {
                            nav_host.is_origin_allowed(origin) || nav_ssh.is_origin_allowed(origin)
                        },
                        legacy_vm_port,
                    ) {
                        WebviewNavigationDecision::Allow => true,
                        // Never launch the system browser from same-frame navigation (e.g. a
                        // sandboxed `about:srcdoc` HTML preview running `location.href = ...`
                        // or `<meta http-equiv="refresh">`). Legitimate external links use
                        // `target="_blank"` (`.on_new_window`) or `host_open_external_url`.
                        WebviewNavigationDecision::OpenExternal
                        | WebviewNavigationDecision::DenySilently => false,
                    }
                })
                .on_new_window(|target, _| {
                    if should_open_url_externally(&target) {
                        open_login(&target);
                    }
                    tauri::webview::NewWindowResponse::Deny
                })
                .on_page_load(|_, payload| {
                    if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                        eprintln!("ModelCat page loaded");
                    }
                })
                .build()?;
            if let Ok(theme) = window.theme() {
                let _ = window.set_background_color(Some(canvas_color(theme)));
            }
            #[cfg(target_os = "macos")]
            {
                let _ = DESKTOP_APP_HANDLE.set(app.handle().clone());
                install_desktop_shortcuts(app.handle());
            }
            if matches!(initial_mode, TargetMode::LegacyVm) {
                ensure_vm_monitor_started(app.handle());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                hide_or_close_main_window(window.app_handle());
            }
            if let tauri::WindowEvent::Focused(focused) = event {
                let visible = window.is_visible().unwrap_or(true)
                    && !window.is_minimized().unwrap_or(false);
                emit_main_window_visibility(window.app_handle(), visible, *focused);
            }
            if let tauri::WindowEvent::Resized(_) = event {
                let minimized = window.is_minimized().unwrap_or(false);
                let visible = window.is_visible().unwrap_or(true) && !minimized;
                let focused = visible && window.is_focused().unwrap_or(false);
                emit_main_window_visibility(window.app_handle(), visible, focused);
            }
            if let tauri::WindowEvent::ThemeChanged(theme) = event {
                let _ = window.set_background_color(Some(canvas_color(*theme)));
                if let Some(webview) = window.app_handle().get_webview_window("main") {
                    let _ = webview.set_background_color(Some(canvas_color(*theme)));
                }
            }
        })
        .build(tauri::generate_context!())?;
    result.run(|app, event| match event {
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => {
            show_main_window(app);
        }
        tauri::RunEvent::ExitRequested { code: None, api, .. } => {
            api.prevent_exit();
            handle_desktop_quit(app);
        }
        // macOS can skip ExitRequested for a system quit such as Dock → Quit.
        tauri::RunEvent::Exit => handle_system_exit(app),
        _ => {}
    });
    Ok(())
}
