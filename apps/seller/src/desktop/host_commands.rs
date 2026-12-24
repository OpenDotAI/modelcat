use super::{ensure_vm_monitor_started, sync_workspace_tools_menu_label};
use crate::vm;
use channel_node::local_host::{LocalHostState, TargetMode, TargetModeView};
use channel_node::ssh_tunnel::{
    SshConnectResult, SshHostSaveInput, SshHostSaveResponse, SshHostsListResponse,
    SshTunnelManager,
};
use std::sync::Arc;
use tauri::Manager;

#[cfg(target_os = "macos")]
extern "C" {
    fn modelcat_reset_ime_context(cycle_responder: bool);
    fn modelcat_write_clipboard_utf8(bytes: *const u8, len: usize) -> bool;
}

pub(super) const MAX_CLIPBOARD_WRITE_BYTES: usize = 1024 * 1024;

pub(super) fn validate_clipboard_write_text(text: &str) -> std::result::Result<(), String> {
    if text.is_empty() {
        return Err("剪贴板内容不能为空".into());
    }
    if text.len() > MAX_CLIPBOARD_WRITE_BYTES {
        return Err(format!(
            "剪贴板内容超出上限（最多 {} 字节）",
            MAX_CLIPBOARD_WRITE_BYTES
        ));
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn host_write_clipboard(
    window: tauri::WebviewWindow,
    text: String,
) -> std::result::Result<(), String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口写入剪贴板".into());
    }
    validate_clipboard_write_text(&text)?;
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel::<bool>();
        window
            .run_on_main_thread(move || {
                let bytes = text.as_bytes();
                let ok = unsafe { modelcat_write_clipboard_utf8(bytes.as_ptr(), bytes.len()) };
                let _ = tx.send(ok);
            })
            .map_err(|e| format!("无法在主线程写入系统剪贴板：{e}"))?;
        let ok = rx
            .await
            .map_err(|_| "写入系统剪贴板任务被中断".to_string())?;
        if !ok {
            return Err("写入 macOS 系统剪贴板失败".into());
        }
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = text;
        Err("当前平台暂不支持桌面宿主剪贴板写入".into())
    }
}

static LAST_IME_RESET: std::sync::Mutex<Option<(std::time::Instant, bool)>> =
    std::sync::Mutex::new(None);
const IME_RESET_MIN_INTERVAL: std::time::Duration = std::time::Duration::from_millis(250);

#[tauri::command]
pub(super) async fn host_reset_ime_context(
    window: tauri::WebviewWindow,
    cycle_responder: bool,
) -> std::result::Result<(), String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口重置输入法上下文".into());
    }
    {
        let mut last = LAST_IME_RESET.lock().unwrap_or_else(|e| e.into_inner());
        let now = std::time::Instant::now();
        if let Some((prev, prev_cycled)) = *last {
            // Allow Stage 1 -> Stage 2 escalation (cycle_responder: false -> true) immediately;
            // throttle same-or-lower-stage repeats within IME_RESET_MIN_INTERVAL.
            let is_escalation = cycle_responder && !prev_cycled;
            if !is_escalation && now.duration_since(prev) < IME_RESET_MIN_INTERVAL {
                return Ok(());
            }
        }
        *last = Some((now, cycle_responder));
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

#[tauri::command]
pub(super) async fn host_target_get(
    state: tauri::State<'_, Arc<LocalHostState>>,
) -> std::result::Result<TargetModeView, String> {
    Ok(state.current_view().await)
}

#[tauri::command]
pub(super) async fn host_target_set(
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
pub(super) async fn host_start_local(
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
pub(super) async fn host_stop_local(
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
pub(super) async fn ssh_hosts_list(
    window: tauri::WebviewWindow,
    ssh_tunnel: tauri::State<'_, Arc<SshTunnelManager>>,
    probe_assets: Option<bool>,
) -> std::result::Result<SshHostsListResponse, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口管理 SSH 主机".into());
    }
    if probe_assets.unwrap_or(false) {
        let _ = ssh_tunnel.probe_active_web_assets_etag().await;
    }
    Ok(ssh_tunnel.list_response())
}

#[tauri::command]
pub(super) async fn ssh_host_probe_all(
    window: tauri::WebviewWindow,
    ssh_tunnel: tauri::State<'_, Arc<SshTunnelManager>>,
) -> std::result::Result<SshHostsListResponse, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口管理 SSH 主机".into());
    }
    Ok(ssh_tunnel.probe_all_tunnels().await)
}

#[tauri::command]
pub(super) async fn ssh_host_save(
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
pub(super) async fn ssh_host_delete(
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
pub(super) async fn ssh_host_connect(
    window: tauri::WebviewWindow,
    ssh_tunnel: tauri::State<'_, Arc<SshTunnelManager>>,
    id: String,
    activate_sidebar: Option<bool>,
) -> std::result::Result<SshConnectResult, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口连接 SSH 主机".into());
    }
    ssh_tunnel
        .connect_with_mode(&id, activate_sidebar.unwrap_or(true))
        .await
        .map_err(|error| format!("{error:#}"))
}

#[tauri::command]
pub(super) async fn ssh_host_cancel_connect(
    window: tauri::WebviewWindow,
    ssh_tunnel: tauri::State<'_, Arc<SshTunnelManager>>,
    id: Option<String>,
) -> std::result::Result<bool, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口取消 SSH 连接".into());
    }
    Ok(ssh_tunnel.cancel_connect(id.as_deref()))
}

#[tauri::command]
pub(super) async fn ssh_host_select_local(
    window: tauri::WebviewWindow,
    ssh_tunnel: tauri::State<'_, Arc<SshTunnelManager>>,
) -> std::result::Result<SshHostsListResponse, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口切换主机".into());
    }
    Ok(ssh_tunnel.select_local())
}

#[tauri::command]
pub(super) async fn ssh_host_disconnect(
    window: tauri::WebviewWindow,
    ssh_tunnel: tauri::State<'_, Arc<SshTunnelManager>>,
    id: Option<String>,
) -> std::result::Result<SshHostsListResponse, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口断开 SSH 连接".into());
    }
    if let Some(host_id) = id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Ok(ssh_tunnel.disconnect_host(host_id).await)
    } else {
        Ok(ssh_tunnel.disconnect().await)
    }
}

pub(super) async fn resolve_local_workspace_endpoint(
    local_host: &LocalHostState,
    vm_state: &vm::VmState,
) -> std::result::Result<(String, String, bool), String> {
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

pub(super) async fn resolve_workspace_endpoint(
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
    resolve_local_workspace_endpoint(local_host, vm_state).await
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

pub(super) async fn workspace_api_request(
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
