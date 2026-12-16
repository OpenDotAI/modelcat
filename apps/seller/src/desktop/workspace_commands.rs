use super::{host_commands::workspace_api_request, DESKTOP_QUIT_SHUTDOWN_TIMEOUT};
use crate::vm;
use channel_node::local_host::LocalHostState;
use channel_node::ssh_tunnel::SshTunnelManager;
use std::sync::Arc;
use tauri::Manager;

#[tauri::command]
pub(super) async fn host_workspace_config_get(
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
pub(super) async fn host_workspace_config_put(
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
pub(super) async fn host_cat_relay_config_get(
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
pub(super) async fn host_cat_relay_config_put(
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
pub(super) async fn host_cat_relay_regions(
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
pub(super) async fn host_cat_relay_profile(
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
pub(super) async fn host_cat_relay_check(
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
pub(super) async fn host_terminal_proxy_status(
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
pub(super) async fn host_cat_account_summary(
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
pub(super) async fn host_private_bridge_pause(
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
pub(super) async fn host_bind_node(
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
pub(super) async fn host_bridge_quick_bind(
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
pub(super) async fn host_update_check(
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
pub(super) async fn host_update_apply(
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
            match channel_node::updater::schedule_macos_app_relaunch(&app_path, std::process::id())
            {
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
pub(super) async fn host_node_unbind(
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
