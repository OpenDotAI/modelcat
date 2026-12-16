use crate::vm;
use anyhow::Result;
use channel_node::local_host::{LocalHostState, TargetMode, TargetModeView, TARGET_MODE_FILE};
use channel_node::ssh_tunnel::{
    SshConnectResult, SshHostSaveInput, SshHostSaveResponse, SshHostsListResponse,
    SshTunnelManager, SSH_HOSTS_FILE,
};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::menu::{Menu, MenuItem, MenuItemKind, Submenu};
use tauri::window::Color;
use tauri::{Emitter, Manager, Theme, WebviewUrl, WebviewWindowBuilder};

static VM_MONITOR_STARTED: AtomicBool = AtomicBool::new(false);

struct MainWindowVisibility {
    visible_tx: tokio::sync::watch::Sender<bool>,
}

impl Default for MainWindowVisibility {
    fn default() -> Self {
        let (visible_tx, _) = tokio::sync::watch::channel(true);
        Self { visible_tx }
    }
}

fn ensure_vm_monitor_started(app: &tauri::AppHandle) {
    if !VM_MONITOR_STARTED.swap(true, Ordering::SeqCst) {
        let visible_rx = app
            .state::<Arc<MainWindowVisibility>>()
            .visible_tx
            .subscribe();
        tauri::async_runtime::spawn(vm::monitor_workspace(app.clone(), visible_rx));
    }
}

fn sync_workspace_tools_menu_label(app: &tauri::AppHandle, is_legacy_vm: bool) {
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

fn hide_or_close_main_window(app: &tauri::AppHandle, window: &tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        emit_main_window_visibility(app, false, false);
        let _ = window.hide();
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        handle_desktop_quit(app);
    }
}

fn handle_desktop_close(app: &tauri::AppHandle) {
    for (label, window) in app.webview_windows() {
        if label != "main" && window.is_focused().unwrap_or(false) {
            let _ = window.close();
            return;
        }
    }
    if let Some(window) = app.get_webview_window("main") {
        if !window.is_visible().unwrap_or(false) {
            return;
        }
        if window.url().is_ok_and(|url| url.scheme() == "tauri") {
            let _ = window.eval("window.modelcatHandleCloseShortcut?.()");
        } else {
            hide_or_close_main_window(app, &window);
        }
    }
}

#[tauri::command]
fn hide_main_window(app: tauri::AppHandle, window: tauri::WebviewWindow) {
    if window.label() != "main" {
        let _ = window.close();
        return;
    }
    hide_or_close_main_window(&app, &window);
}

fn is_predefined_close_window(kind: &MenuItemKind<tauri::Wry>) -> bool {
    matches!(
        kind,
        MenuItemKind::Predefined(item)
            if item
                .text()
                .ok()
                .is_some_and(|text| text.replace('&', "").to_ascii_lowercase().contains("close"))
    )
}

fn is_predefined_separator(kind: &MenuItemKind<tauri::Wry>) -> bool {
    matches!(
        kind,
        MenuItemKind::Predefined(item) if item.text().ok().is_some_and(|text| text.is_empty())
    )
}

fn show_main_window(app: &tauri::AppHandle) {
    if app.state::<Arc<LocalHostState>>().is_exiting() {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        emit_main_window_visibility(app, true, true);
    }
}

fn hide_all_windows_for_quit(app: &tauri::AppHandle) {
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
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
    app.state::<Arc<SshTunnelManager>>().disconnect_sync();
    let local_host = app.state::<Arc<LocalHostState>>().inner().clone();
    if local_host.is_legacy_vm() {
        vm::stop_workspace_on_system_exit(app);
    } else {
        local_host.shutdown_local_host_blocking();
    }
}

fn handle_stop_workspace(app: &tauri::AppHandle) {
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
extern "C" {
    fn modelcat_reset_ime_context(cycle_responder: bool);
}

static LAST_IME_RESET_AT: std::sync::Mutex<Option<std::time::Instant>> =
    std::sync::Mutex::new(None);
const IME_RESET_MIN_INTERVAL: std::time::Duration = std::time::Duration::from_millis(500);

#[tauri::command]
async fn host_reset_ime_context(
    window: tauri::WebviewWindow,
    cycle_responder: bool,
) -> std::result::Result<(), String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口重置输入法上下文".into());
    }
    {
        let mut last = LAST_IME_RESET_AT
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let now = std::time::Instant::now();
        if last.is_some_and(|prev| now.duration_since(prev) < IME_RESET_MIN_INTERVAL) {
            return Ok(());
        }
        *last = Some(now);
    }
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel::<()>();
        window
            .run_on_main_thread(move || {
                unsafe { modelcat_reset_ime_context(cycle_responder) };
                let _ = tx.send(());
            })
            .map_err(|e| format!("无法在主线程重置输入法上下文：{e}"))?;
        let _ = rx.await;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = cycle_responder;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn install_quit_shortcut(app: &tauri::AppHandle) {
    static APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();
    extern "C" fn quit() {
        if let Some(app) = APP.get() {
            handle_desktop_quit(app);
        }
    }
    extern "C" {
        fn modelcat_install_quit_shortcut(quit: extern "C" fn());
    }
    if APP.set(app.clone()).is_ok() {
        // Tauri calls setup on the AppKit main thread.
        unsafe { modelcat_install_quit_shortcut(quit) };
    }
}

#[tauri::command]
async fn host_target_get(
    state: tauri::State<'_, Arc<LocalHostState>>,
) -> std::result::Result<TargetModeView, String> {
    Ok(state.current_view().await)
}

#[tauri::command]
async fn host_target_set(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<LocalHostState>>,
    mode: TargetMode,
    remote_token: Option<String>,
) -> std::result::Result<TargetModeView, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口切换连接目标".into());
    }
    if matches!(mode, TargetMode::LegacyVm) && !state.is_legacy_vm_available() {
        return Err("当前版本仅支持本机模式或远程 Linux VPS".into());
    }
    app.state::<Arc<SshTunnelManager>>().disconnect_sync();
    let view = state
        .set_target_mode(mode, remote_token)
        .await
        .map_err(|error| format!("{error:#}"))?;
    sync_workspace_tools_menu_label(&app, view.mode == "legacy_vm");
    if view.mode == "legacy_vm" {
        ensure_vm_monitor_started(&app);
    }
    Ok(view)
}

#[tauri::command]
async fn host_start_local(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<LocalHostState>>,
) -> std::result::Result<TargetModeView, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口启动本地服务".into());
    }
    state
        .start_local_host()
        .await
        .map_err(|error| format!("{error:#}"))
}

#[tauri::command]
async fn host_stop_local(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<LocalHostState>>,
) -> std::result::Result<TargetModeView, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口停止本地服务".into());
    }
    app.state::<Arc<SshTunnelManager>>().disconnect().await;
    state.shutdown_local_host().await;
    let mut view = state.current_view().await;
    if view.mode == "local_host" {
        view.healthy = false;
    }
    Ok(view)
}

#[tauri::command]
async fn ssh_hosts_list(
    window: tauri::WebviewWindow,
    ssh_tunnel: tauri::State<'_, Arc<SshTunnelManager>>,
) -> std::result::Result<SshHostsListResponse, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口管理 SSH 主机".into());
    }
    Ok(ssh_tunnel.list_response())
}

#[tauri::command]
async fn ssh_host_save(
    window: tauri::WebviewWindow,
    ssh_tunnel: tauri::State<'_, Arc<SshTunnelManager>>,
    host: SshHostSaveInput,
) -> std::result::Result<SshHostSaveResponse, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口管理 SSH 主机".into());
    }
    ssh_tunnel
        .save_host(host)
        .map_err(|error| format!("{error:#}"))
}

#[tauri::command]
async fn ssh_host_delete(
    window: tauri::WebviewWindow,
    ssh_tunnel: tauri::State<'_, Arc<SshTunnelManager>>,
    id: String,
) -> std::result::Result<SshHostsListResponse, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口管理 SSH 主机".into());
    }
    ssh_tunnel
        .delete_host(&id)
        .await
        .map_err(|error| format!("{error:#}"))
}

#[tauri::command]
async fn ssh_host_connect(
    window: tauri::WebviewWindow,
    ssh_tunnel: tauri::State<'_, Arc<SshTunnelManager>>,
    id: String,
) -> std::result::Result<SshConnectResult, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口连接 SSH 主机".into());
    }
    ssh_tunnel
        .connect(&id)
        .await
        .map_err(|error| format!("{error:#}"))
}

#[tauri::command]
async fn ssh_host_disconnect(
    window: tauri::WebviewWindow,
    ssh_tunnel: tauri::State<'_, Arc<SshTunnelManager>>,
) -> std::result::Result<SshHostsListResponse, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口断开 SSH 连接".into());
    }
    Ok(ssh_tunnel.disconnect().await)
}

async fn resolve_workspace_endpoint(
    local_host: &LocalHostState,
    vm_state: &vm::VmState,
    ssh_tunnel: &SshTunnelManager,
) -> std::result::Result<(String, String, bool), String> {
    if let Some(ssh_endpoint) = ssh_tunnel.active_endpoint() {
        return Ok(ssh_endpoint);
    }
    if ssh_tunnel.status().active_host_id.is_some() {
        return Err("SSH 隧道已断开，请重新连接或切回本机".to_string());
    }
    if local_host.is_legacy_vm() {
        let (origin, token) = vm_state
            .active_management_endpoint()
            .ok_or_else(|| "工作区未启动，启动后可读取或修改工作区配置".to_string())?;
        return Ok((origin, token, true));
    }
    local_host
        .active_workspace_api()
        .await
        .map_err(|error| format!("{error:#}"))
}

static WORKSPACE_LOOPBACK_CLIENT: std::sync::OnceLock<reqwest::Client> =
    std::sync::OnceLock::new();
static WORKSPACE_REMOTE_CLIENT: std::sync::OnceLock<reqwest::Client> =
    std::sync::OnceLock::new();

fn workspace_http_client(is_loopback: bool) -> std::result::Result<reqwest::Client, String> {
    let cell = if is_loopback {
        &WORKSPACE_LOOPBACK_CLIENT
    } else {
        &WORKSPACE_REMOTE_CLIENT
    };
    if let Some(client) = cell.get() {
        return Ok(client.clone());
    }
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(if is_loopback {
            2
        } else {
            4
        }));
    if is_loopback {
        builder = builder.no_proxy();
    }
    let built = builder
        .build()
        .map_err(|e| format!("无法初始化工作区请求客户端：{e}"))?;
    let _ = cell.set(built.clone());
    Ok(cell.get().cloned().unwrap_or(built))
}

async fn workspace_api_request(
    window: &tauri::WebviewWindow,
    local_host: &LocalHostState,
    vm_state: &vm::VmState,
    method: reqwest::Method,
    path_and_query: &str,
    body: Option<serde_json::Value>,
    timeout: std::time::Duration,
) -> std::result::Result<serde_json::Value, String> {
    let ssh_tunnel = window.state::<Arc<SshTunnelManager>>();
    let (base_url, token, is_loopback) =
        resolve_workspace_endpoint(local_host, vm_state, ssh_tunnel.inner()).await?;
    let client = workspace_http_client(is_loopback)?;
    let url = format!("{}{}", base_url.trim_end_matches('/'), path_and_query);
    let mut req = client
        .request(method, &url)
        .timeout(timeout)
        .bearer_auth(&token);
    if let Some(json_body) = body {
        req = req.json(&json_body);
    }
    let resp = req.send().await.map_err(|err| {
        if err.is_timeout() {
            "工作区响应超时，请稍后重试".to_string()
        } else {
            "无法连接工作区服务，请确认工作区已启动".to_string()
        }
    })?;
    let status = resp.status();
    let payload = resp.json::<serde_json::Value>().await.ok();
    if !status.is_success() {
        if let Some(msg) = payload
            .as_ref()
            .and_then(|v| v.get("error"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            return Err(msg.to_owned());
        }
        if status == reqwest::StatusCode::UNAUTHORIZED {
            return Err("工作区管理令牌无效（HTTP 401）".into());
        }
        return Err(format!(
            "工作区接口返回异常状态（HTTP {}）",
            status.as_u16()
        ));
    }
    payload.ok_or_else(|| "工作区返回了无效的 JSON 响应".to_string())
}

#[tauri::command]
async fn host_workspace_config_get(
    window: tauri::WebviewWindow,
    local_host: tauri::State<'_, Arc<LocalHostState>>,
    vm_state: tauri::State<'_, Arc<vm::VmState>>,
) -> std::result::Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口读取工作区配置".into());
    }
    workspace_api_request(
        &window,
        local_host.inner(),
        vm_state.inner(),
        reqwest::Method::GET,
        "/api/config",
        None,
        std::time::Duration::from_secs(5),
    )
    .await
}

#[tauri::command]
async fn host_workspace_config_put(
    window: tauri::WebviewWindow,
    local_host: tauri::State<'_, Arc<LocalHostState>>,
    vm_state: tauri::State<'_, Arc<vm::VmState>>,
    payload: serde_json::Value,
) -> std::result::Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口修改工作区配置".into());
    }
    workspace_api_request(
        &window,
        local_host.inner(),
        vm_state.inner(),
        reqwest::Method::POST,
        "/api/config",
        Some(payload),
        std::time::Duration::from_secs(5),
    )
    .await
}

#[tauri::command]
async fn host_cat_relay_config_get(
    window: tauri::WebviewWindow,
    local_host: tauri::State<'_, Arc<LocalHostState>>,
    vm_state: tauri::State<'_, Arc<vm::VmState>>,
) -> std::result::Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口读取固定出口配置".into());
    }
    workspace_api_request(
        &window,
        local_host.inner(),
        vm_state.inner(),
        reqwest::Method::GET,
        "/api/cat-relay/config",
        None,
        std::time::Duration::from_secs(5),
    )
    .await
}

#[tauri::command]
async fn host_cat_relay_config_put(
    window: tauri::WebviewWindow,
    local_host: tauri::State<'_, Arc<LocalHostState>>,
    vm_state: tauri::State<'_, Arc<vm::VmState>>,
    gateway_url: Option<String>,
    api_key: Option<String>,
    clear_api_key: Option<bool>,
) -> std::result::Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口修改固定出口配置".into());
    }
    let mut payload = serde_json::Map::new();
    if let Some(gw) = gateway_url {
        payload.insert("gateway_url".into(), serde_json::Value::String(gw));
    }
    if let Some(key) = api_key {
        payload.insert("api_key".into(), serde_json::Value::String(key));
    }
    if let Some(clear) = clear_api_key {
        payload.insert("clear_api_key".into(), serde_json::Value::Bool(clear));
    }
    workspace_api_request(
        &window,
        local_host.inner(),
        vm_state.inner(),
        reqwest::Method::PUT,
        "/api/cat-relay/config",
        Some(serde_json::Value::Object(payload)),
        std::time::Duration::from_secs(5),
    )
    .await
}

#[tauri::command]
async fn host_cat_relay_regions(
    window: tauri::WebviewWindow,
    local_host: tauri::State<'_, Arc<LocalHostState>>,
    vm_state: tauri::State<'_, Arc<vm::VmState>>,
    gateway_url: Option<String>,
) -> std::result::Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口检测 CAT 在线区域".into());
    }
    let path = match gateway_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(gw) => {
            let mut url = reqwest::Url::parse("http://localhost/api/cat-relay/regions")
                .expect("static path");
            url.query_pairs_mut().append_pair("gateway_url", gw);
            match url.query() {
                Some(q) => format!("/api/cat-relay/regions?{q}"),
                None => "/api/cat-relay/regions".to_owned(),
            }
        }
        None => "/api/cat-relay/regions".to_owned(),
    };
    workspace_api_request(
        &window,
        local_host.inner(),
        vm_state.inner(),
        reqwest::Method::GET,
        &path,
        None,
        std::time::Duration::from_secs(20),
    )
    .await
}

#[tauri::command]
async fn host_cat_relay_profile(
    window: tauri::WebviewWindow,
    local_host: tauri::State<'_, Arc<LocalHostState>>,
    vm_state: tauri::State<'_, Arc<vm::VmState>>,
    region: Option<String>,
    seat_id: Option<String>,
    gateway_url: Option<String>,
    fresh: Option<bool>,
) -> std::result::Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口查询固定出口状态".into());
    }
    let mut url = reqwest::Url::parse("http://localhost/api/cat-relay/profile")
        .expect("static path");
    {
        let mut pairs = url.query_pairs_mut();
        if let Some(r) = region.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            pairs.append_pair("region", r);
        }
        if let Some(sid) = seat_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            pairs.append_pair("seat_id", sid);
        }
        if let Some(gw) = gateway_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            pairs.append_pair("gateway_url", gw);
        }
        if fresh == Some(true) {
            pairs.append_pair("fresh", "true");
        }
    }
    let path = match url.query() {
        Some(q) if !q.is_empty() => format!("/api/cat-relay/profile?{q}"),
        _ => "/api/cat-relay/profile".to_owned(),
    };
    workspace_api_request(
        &window,
        local_host.inner(),
        vm_state.inner(),
        reqwest::Method::GET,
        &path,
        None,
        std::time::Duration::from_secs(25),
    )
    .await
}

#[tauri::command]
async fn host_cat_relay_check(
    window: tauri::WebviewWindow,
    local_host: tauri::State<'_, Arc<LocalHostState>>,
    vm_state: tauri::State<'_, Arc<vm::VmState>>,
    region: Option<String>,
    seat_id: Option<String>,
    gateway_url: Option<String>,
) -> std::result::Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口检测固定出口".into());
    }
    let mut payload = serde_json::Map::new();
    if let Some(r) = region.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        payload.insert("region".into(), serde_json::Value::String(r.to_owned()));
    }
    if let Some(sid) = seat_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        payload.insert("seat_id".into(), serde_json::Value::String(sid.to_owned()));
    }
    if let Some(gw) = gateway_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        payload.insert(
            "gateway_url".into(),
            serde_json::Value::String(gw.to_owned()),
        );
    }
    workspace_api_request(
        &window,
        local_host.inner(),
        vm_state.inner(),
        reqwest::Method::POST,
        "/api/cat-relay/check",
        Some(serde_json::Value::Object(payload)),
        std::time::Duration::from_secs(30),
    )
    .await
}

#[tauri::command]
async fn host_terminal_proxy_status(
    window: tauri::WebviewWindow,
    local_host: tauri::State<'_, Arc<LocalHostState>>,
    vm_state: tauri::State<'_, Arc<vm::VmState>>,
) -> std::result::Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口读取本地固定出口代理状态".into());
    }
    workspace_api_request(
        &window,
        local_host.inner(),
        vm_state.inner(),
        reqwest::Method::GET,
        "/api/terminal/proxy-status",
        None,
        std::time::Duration::from_secs(5),
    )
    .await
}

#[tauri::command]
async fn host_cat_account_summary(
    window: tauri::WebviewWindow,
    local_host: tauri::State<'_, Arc<LocalHostState>>,
    vm_state: tauri::State<'_, Arc<vm::VmState>>,
    connection_id: Option<String>,
) -> std::result::Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口查询 CAT 账户摘要".into());
    }
    let path = match connection_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(id) => {
            let mut url =
                reqwest::Url::parse("http://localhost/api/cat-platform/account-summary")
                    .expect("static path");
            url.query_pairs_mut().append_pair("connection_id", id);
            match url.query() {
                Some(q) => format!("/api/cat-platform/account-summary?{q}"),
                None => "/api/cat-platform/account-summary".to_owned(),
            }
        }
        None => "/api/cat-platform/account-summary".to_owned(),
    };
    workspace_api_request(
        &window,
        local_host.inner(),
        vm_state.inner(),
        reqwest::Method::GET,
        &path,
        None,
        std::time::Duration::from_secs(20),
    )
    .await
}

#[tauri::command]
async fn host_private_bridge_pause(
    window: tauri::WebviewWindow,
    local_host: tauri::State<'_, Arc<LocalHostState>>,
    vm_state: tauri::State<'_, Arc<vm::VmState>>,
    paused: bool,
) -> std::result::Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口控制远程访问开关".into());
    }
    workspace_api_request(
        &window,
        local_host.inner(),
        vm_state.inner(),
        reqwest::Method::PUT,
        "/api/private-bridge/pause",
        Some(serde_json::json!({ "paused": paused })),
        std::time::Duration::from_secs(5),
    )
    .await
}

#[tauri::command]
async fn host_bind_node(
    window: tauri::WebviewWindow,
    local_host: tauri::State<'_, Arc<LocalHostState>>,
    vm_state: tauri::State<'_, Arc<vm::VmState>>,
    binding: serde_json::Value,
) -> std::result::Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口绑定节点".into());
    }
    workspace_api_request(
        &window,
        local_host.inner(),
        vm_state.inner(),
        reqwest::Method::POST,
        "/api/bind",
        Some(binding),
        std::time::Duration::from_secs(8),
    )
    .await
}

#[tauri::command]
async fn host_bridge_quick_bind(
    window: tauri::WebviewWindow,
    local_host: tauri::State<'_, Arc<LocalHostState>>,
    vm_state: tauri::State<'_, Arc<vm::VmState>>,
    name: Option<String>,
) -> std::result::Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口开启远程访问".into());
    }
    let payload = match name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(n) => serde_json::json!({ "name": n }),
        None => serde_json::json!({}),
    };
    workspace_api_request(
        &window,
        local_host.inner(),
        vm_state.inner(),
        reqwest::Method::POST,
        "/api/cat-platform/bridge/quick-bind",
        Some(payload),
        std::time::Duration::from_secs(20),
    )
    .await
}

async fn desktop_updater_upstream_proxy(local_host: &LocalHostState) -> Option<String> {
    if let Some(app) = local_host.running_app().await {
        return Some(app.config.read().await.upstream_proxy.clone());
    }
    None
}

#[tauri::command]
async fn host_update_check(
    window: tauri::WebviewWindow,
    local_host: tauri::State<'_, Arc<LocalHostState>>,
    updater: tauri::State<'_, Arc<channel_node::updater::UpdaterState>>,
    force: Option<bool>,
) -> std::result::Result<channel_node::updater::UpdateCheckReport, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口检查软件更新".into());
    }
    let options = channel_node::updater::CheckOptions {
        upstream_proxy: desktop_updater_upstream_proxy(local_host.inner()).await,
    };
    Ok(updater.check(force.unwrap_or(false), options).await)
}

#[tauri::command]
async fn host_update_apply(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    local_host: tauri::State<'_, Arc<LocalHostState>>,
    updater: tauri::State<'_, Arc<channel_node::updater::UpdaterState>>,
    expected_version: Option<String>,
    expected_sha256: Option<String>,
) -> std::result::Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口安装软件更新".into());
    }
    let Some(mut lock) = updater.try_begin_apply() else {
        return Err("正在下载并安装更新，请稍候".into());
    };
    let options = channel_node::updater::ApplyOptions {
        expected_version,
        expected_sha256,
        verify_codesign: true,
        upstream_proxy: desktop_updater_upstream_proxy(local_host.inner()).await,
    };
    let outcome = channel_node::updater::apply_update(None, options)
        .await
        .map_err(|error| format!("{error}"))?;
    updater.invalidate_cache().await;
    let version_label = format!("v{}", outcome.updated_to.trim_start_matches('v'));
    match outcome.restart_target {
        channel_node::updater::RestartTarget::MacApp(app_path) => {
            match channel_node::updater::schedule_macos_app_relaunch(&app_path, std::process::id()) {
                Ok(()) => {
                    lock.keep_locked_for_restart();
                    app.state::<Arc<SshTunnelManager>>().disconnect_sync();
                    let local_host = local_host.inner().clone();
                    let app_handle = app.clone();
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
                        if tokio::time::timeout(
                            DESKTOP_QUIT_SHUTDOWN_TIMEOUT,
                            local_host.shutdown_local_host(),
                        )
                        .await
                        .is_err()
                        {
                            tracing::warn!(
                                "update relaunch local host shutdown timed out after {:?}; forcing exit",
                                DESKTOP_QUIT_SHUTDOWN_TIMEOUT
                            );
                        }
                        app_handle.exit(0);
                    });
                    Ok(serde_json::json!({
                        "ok": true,
                        "previous_version": outcome.previous_version,
                        "version": outcome.updated_to,
                        "restarting": true,
                        "message": format!("已更新至 {version_label}，正在重启 ModelCat…")
                    }))
                }
                Err(err) => {
                    tracing::warn!("update installed but relaunch helper failed: {err}");
                    Ok(serde_json::json!({
                        "ok": true,
                        "previous_version": outcome.previous_version,
                        "version": outcome.updated_to,
                        "restarting": false,
                        "message": format!("已更新至 {version_label}，请手动重新打开 ModelCat")
                    }))
                }
            }
        }
        channel_node::updater::RestartTarget::Binary(_) => Ok(serde_json::json!({
            "ok": true,
            "previous_version": outcome.previous_version,
            "version": outcome.updated_to,
            "restarting": false,
            "message": format!("已更新至 {version_label}，请重新启动 ModelCat 以生效")
        })),
    }
}

#[tauri::command]
async fn host_node_unbind(
    window: tauri::WebviewWindow,
    local_host: tauri::State<'_, Arc<LocalHostState>>,
    vm_state: tauri::State<'_, Arc<vm::VmState>>,
) -> std::result::Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口解绑节点".into());
    }
    workspace_api_request(
        &window,
        local_host.inner(),
        vm_state.inner(),
        reqwest::Method::POST,
        "/api/unbind",
        None,
        std::time::Duration::from_secs(8),
    )
    .await
}

#[cfg(target_os = "macos")]
fn choose_macos_project_directory(initial: Option<&str>) -> Result<Option<String>> {
    use anyhow::Context;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSModalResponseCancel, NSModalResponseOK, NSOpenPanel};
    use objc2_foundation::{NSString, NSURL};
    use std::path::Path;

    let main_thread = MainThreadMarker::new().context("无法在主线程打开目录选择器")?;
    let panel = NSOpenPanel::openPanel(main_thread);
    panel.setCanChooseFiles(false);
    panel.setCanChooseDirectories(true);
    panel.setAllowsMultipleSelection(false);
    panel.setPrompt(Some(&NSString::from_str("选择项目目录")));
    panel.setMessage(Some(&NSString::from_str(
        "选择要通过 ModelCat 启动的本地代码项目目录。",
    )));

    let initial_dir = initial
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .or_else(|| std::env::var_os("HOME").map(PathBuf::from).filter(|p| p.is_dir()));
    if let Some(dir) = initial_dir.as_deref().and_then(Path::to_str) {
        panel.setDirectoryURL(Some(&NSURL::fileURLWithPath_isDirectory(
            &NSString::from_str(dir),
            true,
        )));
    }

    let response = panel.runModal();
    if response == NSModalResponseCancel {
        return Ok(None);
    }
    anyhow::ensure!(response == NSModalResponseOK, "无法打开项目目录选择器");
    let selected = panel
        .URL()
        .and_then(|url| url.path())
        .context("无法读取所选项目目录")?
        .to_string();
    anyhow::ensure!(
        !selected.chars().any(|c| c.is_control()),
        "项目目录路径包含非法控制字符"
    );
    let path = PathBuf::from(&selected);
    anyhow::ensure!(path.is_dir(), "所选路径不是有效目录");
    Ok(Some(selected))
}

#[tauri::command]
async fn choose_project_directory(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    initial: Option<String>,
) -> std::result::Result<Option<String>, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口选择项目目录".into());
    }
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            let _ = tx.send(choose_macos_project_directory(initial.as_deref()));
        })
        .map_err(|error| error.to_string())?;
        rx.await
            .map_err(|error| error.to_string())?
            .map_err(|error| format!("{error:#}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, initial);
        Err("此平台暂不支持图形目录选择器".into())
    }
}

#[derive(Clone, Copy, Default, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum Appearance {
    #[default]
    System,
    Light,
    Dark,
}

impl Appearance {
    fn theme(self) -> Option<Theme> {
        match self {
            Self::System => None,
            Self::Light => Some(Theme::Light),
            Self::Dark => Some(Theme::Dark),
        }
    }
}

fn saved_appearance(app: &tauri::AppHandle) -> Result<Appearance> {
    let file = app.path().app_config_dir()?.join("appearance.json");
    match std::fs::read(file) {
        Ok(data) => Ok(serde_json::from_slice(&data)?),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Appearance::System),
        Err(error) => Err(error.into()),
    }
}

#[tauri::command]
fn desktop_appearance(window: tauri::WebviewWindow, mode: Option<Appearance>) -> Result<Appearance, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 设置中更改外观".into());
    }
    let app = window.app_handle();
    let result = (|| -> Result<Appearance> {
        let Some(mode) = mode else { return saved_appearance(app); };
        let dir = app.path().app_config_dir()?;
        std::fs::create_dir_all(&dir)?;
        let tmp = dir.join(format!("appearance-{}.tmp", uuid::Uuid::new_v4()));
        std::fs::write(&tmp, serde_json::to_vec(&mode)?)?;
        if let Err(error) = std::fs::rename(&tmp, dir.join("appearance.json")) {
            let _ = std::fs::remove_file(tmp);
            return Err(error.into());
        }
        window.set_theme(mode.theme())?;
        window.set_background_color(Some(canvas_color(window.theme()?)))?;
        Ok(mode)
    })();
    result.map_err(|error| format!("无法访问主题偏好：{error}"))
}

fn canvas_color(theme: Theme) -> Color {
    if theme == Theme::Dark {
        Color(25, 26, 27, 255)
    } else {
        Color(250, 248, 245, 255)
    }
}

fn validate_external_http_url(raw: &str) -> std::result::Result<tauri::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("链接地址不能为空".into());
    }
    let parsed = tauri::Url::parse(trimmed).map_err(|_| "无效的链接地址".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(format!(
            "安全策略仅允许打开 http/https 链接（已拒绝 {}）",
            parsed.scheme()
        ));
    }
    if parsed.host_str().is_none() {
        return Err("链接缺少有效主机名".into());
    }
    Ok(parsed)
}

#[tauri::command]
fn host_open_external_url(
    window: tauri::WebviewWindow,
    url: String,
) -> std::result::Result<(), String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口打开外部链接".into());
    }
    let parsed = validate_external_http_url(&url)?;
    open_login(&parsed);
    Ok(())
}

fn open_login(url: &tauri::Url) {
    if cfg!(debug_assertions)
        && std::env::var_os("MODELCAT_OAUTH_PREVIEW").is_some()
        && url.scheme() == "http"
        && url.host_str() == Some("claude-oauth.fixture.invalid")
        && url.path() == "/authorize"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
    {
        let Some(root) = std::env::var_os("MODELCAT_VM_DEV_DATA") else {
            return;
        };
        let profile = std::path::PathBuf::from(root).join("oauth-preview-chrome");
        let mut profile_arg = std::ffi::OsString::from("--user-data-dir=");
        profile_arg.push(profile);
        let result = std::process::Command::new("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
            .arg(profile_arg)
            .args([
                "--proxy-server=http://127.0.0.1:18779",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-background-networking",
                "--disable-quic",
                url.as_str(),
            ])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
        if let Err(error) = result {
            eprintln!("Could not open the Chrome preview: {error}");
        }
    } else if matches!(url.scheme(), "http" | "https") {
        #[cfg(target_os = "macos")]
        let _ = std::process::Command::new("/usr/bin/open")
            .arg(url.as_str())
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
        #[cfg(not(target_os = "macos"))]
        let _ = std::process::Command::new("open")
            .arg(url.as_str())
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
    }
}

pub fn run() -> Result<()> {
    let state = Arc::new(vm::VmState::default());
    let local_host = Arc::new(LocalHostState::default());
    let ssh_tunnel = Arc::new(SshTunnelManager::default());
    let updater = Arc::new(channel_node::updater::UpdaterState::new());
    let window_visibility = Arc::new(MainWindowVisibility::default());
    let result = tauri::Builder::default()
        .manage(state)
        .manage(local_host)
        .manage(ssh_tunnel)
        .manage(updater)
        .manage(window_visibility)
        .manage(crate::codex_login::CodexLogin::default())
        .manage(crate::codex_login::AuthorizationWindows::default())
        .invoke_handler(tauri::generate_handler![
            desktop_appearance,
            hide_main_window,
            host_target_get,
            host_target_set,
            host_start_local,
            host_stop_local,
            ssh_hosts_list,
            ssh_host_save,
            ssh_host_delete,
            ssh_host_connect,
            ssh_host_disconnect,
            host_workspace_config_get,
            host_workspace_config_put,
            host_cat_relay_config_get,
            host_cat_relay_config_put,
            host_cat_relay_regions,
            host_cat_relay_profile,
            host_cat_relay_check,
            host_terminal_proxy_status,
            host_cat_account_summary,
            host_private_bridge_pause,
            host_bind_node,
            host_bridge_quick_bind,
            host_node_unbind,
            host_update_check,
            host_update_apply,
            host_open_external_url,
            host_reset_ime_context,
            choose_project_directory,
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
            let settings = MenuItem::with_id(app, "desktop-settings", "设置…", true, Some("CmdOrCtrl+,"))?;
            let stop = MenuItem::with_id(app, "stop-workspace", "停止工作区", true, None::<&str>)?;
            let tools = MenuItem::with_id(app, "workspace-tools", "打开启动器", true, None::<&str>)?;
            if let Some(MenuItemKind::Submenu(application)) = menu.items()?.first() {
                #[cfg(target_os = "macos")]
                {
                    // Route Command-Q through graceful shutdown (closing the window only hides to background on macOS).
                    application.remove_at(application.items()?.len() - 1)?;
                    let quit = MenuItem::with_id(app, "desktop-quit", "退出 ModelCat", true, Some("Cmd+Q"))?;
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
                    let close = MenuItem::with_id(app, "desktop-close", "关闭", true, close_accel)?;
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
            if event.id() == "desktop-close" {
                handle_desktop_close(app);
                return;
            }
            if event.id() == "desktop-quit" {
                handle_desktop_quit(app);
                return;
            }
            if event.id() == "stop-workspace" {
                handle_stop_workspace(app);
                return;
            }
            let page = match event.id().as_ref() {
                "desktop-settings" => "settings",
                "workspace-tools" => {
                    let local_host = app.state::<Arc<LocalHostState>>().inner();
                    if local_host.is_legacy_vm() {
                        "tools"
                    } else {
                        "local"
                    }
                }
                _ => return,
            };
            if let Some(window) = app.get_webview_window("main") {
                if window.url().is_ok_and(|url| url.scheme() == "tauri") {
                    let _ = window.eval(format!("window.modelcatOpenPage?.('{page}')"));
                } else {
                    let url = tauri::Url::parse(&format!("tauri://localhost/vm.html?page={page}")).unwrap();
                    let _ = window.navigate(url);
                }
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
                emit_main_window_visibility(app, true, true);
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
            sync_workspace_tools_menu_label(app.handle(), matches!(initial_mode, TargetMode::LegacyVm));

            let appearance = saved_appearance(app.handle()).unwrap_or_default();
            app.set_theme(appearance.theme());
            let nav_host = local_host.clone();
            let nav_ssh = ssh_tunnel.clone();
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("vm.html".into()))
                .title(title)
                .inner_size(1120.0, 780.0)
                .min_inner_size(800.0, 600.0)
                .incognito(true)
                .disable_drag_drop_handler()
                .on_navigation(move |target| {
                    let allowed_tauri =
                        target.scheme() == "tauri" && target.host_str() == Some("localhost");
                    let origin = target.origin().ascii_serialization();
                    let allowed_target =
                        nav_host.is_origin_allowed(&origin) || nav_ssh.is_origin_allowed(&origin);
                    let allowed_legacy_vm = nav_host.is_legacy_vm()
                        && target.scheme() == "http"
                        && target.host_str() == Some("127.0.0.1")
                        && target.port() == Some(vm::workspace_host_port());
                    if allowed_tauri || allowed_target || allowed_legacy_vm {
                        true
                    } else {
                        open_login(target);
                        false
                    }
                })
                .on_new_window(|target, _| {
                    open_login(&target);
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
            install_quit_shortcut(app.handle());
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
                #[cfg(target_os = "macos")]
                {
                    emit_main_window_visibility(window.app_handle(), false, false);
                    let _ = window.hide();
                }
                #[cfg(not(target_os = "macos"))]
                {
                    handle_desktop_quit(window.app_handle());
                }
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
    result.run(|app, event| {
        match event {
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
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::validate_external_http_url;

    #[test]
    fn validate_external_http_url_allows_only_http_and_https() {
        assert_eq!(
            validate_external_http_url("  https://github.com/OpenDotAI/modelcat  ")
                .unwrap()
                .as_str(),
            "https://github.com/OpenDotAI/modelcat"
        );
        assert_eq!(
            validate_external_http_url("http://127.0.0.1:3000/test")
                .unwrap()
                .as_str(),
            "http://127.0.0.1:3000/test"
        );

        for rejected in [
            "",
            "   ",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "ssh://root@example.com",
            "ftp://example.com/file",
            "not a url",
        ] {
            assert!(
                validate_external_http_url(rejected).is_err(),
                "expected rejection for {rejected:?}"
            );
        }
    }
}
