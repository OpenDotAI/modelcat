use super::launcher_api::{
    launcher_base_url, resolve_launcher_target, save_launcher_preferences,
    save_launcher_project_dir,
};
use crate::{connections, state::App};
use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum TerminalProxyFailureReason {
    Unconfigured,
    SeatSuspended,
    QuotaExhausted,
    SeatExpired,
    NodeOffline,
    ProxyError,
}

impl TerminalProxyFailureReason {
    pub(super) const fn as_str(self) -> &'static str {
        match self {
            Self::Unconfigured => "unconfigured",
            Self::SeatSuspended => "seat_suspended",
            Self::QuotaExhausted => "quota_exhausted",
            Self::SeatExpired => "seat_expired",
            Self::NodeOffline => "node_offline",
            Self::ProxyError => "proxy_error",
        }
    }
}

pub(super) fn classify_egress_seat_forbidden(code: Option<&str>, message: &str) -> TerminalProxyFailureReason {
    let code_lc = code.unwrap_or("").trim().to_ascii_lowercase();
    let msg_lc = message.to_ascii_lowercase();
    if code_lc.contains("quota")
        || msg_lc.contains("quota")
        || message.contains("流量已用尽")
        || message.contains("加油包")
    {
        return TerminalProxyFailureReason::QuotaExhausted;
    }
    if code_lc.contains("expir")
        || code_lc.contains("grace")
        || msg_lc.contains("expired")
        || message.contains("已到期")
        || message.contains("已过期")
    {
        return TerminalProxyFailureReason::SeatExpired;
    }
    TerminalProxyFailureReason::SeatSuspended
}

pub(super) fn classify_egress_proxy_error(err: &crate::cat_relay::EnsureProxyError) -> TerminalProxyFailureReason {
    use crate::cat_relay::EnsureProxyError;
    match err {
        EnsureProxyError::SeatForbidden { code, message } => {
            classify_egress_seat_forbidden(code.as_deref(), message)
        }
        EnsureProxyError::NodeUnavailable { .. } => TerminalProxyFailureReason::NodeOffline,
        EnsureProxyError::AuthFailed { .. } | EnsureProxyError::Other(_) => {
            TerminalProxyFailureReason::ProxyError
        }
    }
}

pub(super) fn terminal_proxy_unavailable_response(
    reason: TerminalProxyFailureReason,
    message: String,
) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({
            "error": message,
            "code": "proxy_unavailable",
            "egress_reason": reason.as_str(),
        })),
    )
        .into_response()
}

pub(super) fn terminal_error_response(err: crate::embedded_terminal::TerminalError) -> Response {
    use crate::embedded_terminal::TerminalError;
    if let TerminalError::ProxyUnavailable(msg) = err {
        return terminal_proxy_unavailable_response(TerminalProxyFailureReason::ProxyError, msg);
    }
    let status = match &err {
        TerminalError::TooManySessions(_) => StatusCode::TOO_MANY_REQUESTS,
        TerminalError::NotFound(_) => StatusCode::NOT_FOUND,
        TerminalError::InvalidInput(_)
        | TerminalError::ProxyUnavailable(_)
        | TerminalError::SpawnFailed(_)
        | TerminalError::Io(_) => StatusCode::BAD_REQUEST,
    };
    (status, Json(json!({ "error": err.to_string() }))).into_response()
}

pub(super) type MaybeConnectInfo =
    Option<axum::Extension<axum::extract::ConnectInfo<std::net::SocketAddr>>>;

pub(super) fn require_local_terminal_boundary(
    app: &App,
    headers: &HeaderMap,
    connect_info: MaybeConnectInfo,
) -> Option<Response> {
    let remote_non_loopback = connect_info.is_some_and(|ext| !ext.0 .0.ip().is_loopback());
    if app.vm_workspace
        || remote_non_loopback
        || !crate::embedded_terminal::is_loopback_request_headers(headers)
    {
        return Some(
            (
                StatusCode::FORBIDDEN,
                Json(json!({ "error": "内置终端仅允许通过本机回环地址访问" })),
            )
                .into_response(),
        );
    }
    None
}

pub(super) async fn resolve_active_terminal_proxy(app: &App) -> Option<crate::cat_relay::ActiveLocalProxy> {
    let cfg = app.config.read().await.clone();
    let (default_gateway, _, _) = app.resolve_global_cat_relay(&cfg).await;
    let (token, _) = app
        .resolve_cat_relay_auth(&default_gateway, None, None)
        .await
        .ok()?;
    app.cat_relays
        .active_local_proxy_for(Some(&default_gateway), Some(&token))
}

pub(super) fn terminal_gateway_base_url(app: &App, headers: &HeaderMap) -> String {
    if let Some(port) = app.local_listen_port() {
        return format!("http://127.0.0.1:{port}");
    }
    launcher_base_url(headers)
}

struct WarmupInflightGuard<'a>(&'a std::sync::atomic::AtomicBool);
impl Drop for WarmupInflightGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, std::sync::atomic::Ordering::Release);
    }
}

/// Non-blocking warm-up of the default local anti-ban egress proxy (`sing-box` or WSS relay).
///
/// - Deduplicates concurrent warm-ups via `app.egress_warmup_lock`.
/// - Atomically snapshots `(relay_gen, gateway, auth)` under `app.mutation` so credential/gateway
///   edits or shutdowns can never send a new key to an old gateway or resurrect a cleared relay.
/// - Skips silently (`Ok(None)`) when CAT credentials are not configured or when shutting down.
/// - Reuses an already-running local proxy without restarting it.
pub async fn warm_up_default_egress_proxy(
    app: &App,
    reason: &str,
) -> Result<Option<String>, String> {
    use std::sync::atomic::Ordering;

    if app.stopping.load(Ordering::Acquire) {
        return Ok(None);
    }
    let _warmup_guard = app.egress_warmup_lock.lock().await;
    if app.stopping.load(Ordering::Acquire) {
        return Ok(None);
    }

    // Snapshot gateway + auth + relay generation under mutation lock so concurrent saves/clears
    // cannot interleave a new key with an old gateway or old generation.
    let (start_gen, default_gateway, token, node_id) = {
        let _mut_guard = app.mutation.lock().await;
        if app.stopping.load(Ordering::Acquire) {
            return Ok(None);
        }
        if let Some(active) = resolve_active_terminal_proxy(app).await {
            return Ok(Some(active.proxy_url));
        }
        let gen = app.cat_relays.current_generation();
        let cfg = app.config.read().await.clone();
        let (gw, _, _) = app.resolve_global_cat_relay(&cfg).await;
        let Ok((tok, nid)) = app.resolve_cat_relay_auth(&gw, None, None).await else {
            tracing::debug!(
                reason,
                "skipping local egress proxy auto-start: CAT credentials not configured"
            );
            return Ok(None);
        };
        (gen, gw, tok, nid)
    };

    app.egress_warmup_inflight.store(true, Ordering::Release);
    let _inflight = WarmupInflightGuard(&app.egress_warmup_inflight);

    match app
        .cat_relays
        .ensure_proxy_with_node_detailed(&default_gateway, &token, None, None, node_id.as_deref())
        .await
    {
        Ok(proxy_url) => {
            if app.stopping.load(Ordering::Acquire) {
                app.shutdown_cat_relays();
                return Ok(None);
            }
            if app.cat_relays.current_generation() != start_gen {
                app.cat_relays
                    .invalidate_region(&default_gateway, &token, None);
                tracing::debug!(
                    reason,
                    "discarded stale egress proxy warm-up after credential/config change"
                );
                return Ok(None);
            }
            app.clear_egress_policy_block(start_gen);
            tracing::info!(
                reason,
                proxy_url = %proxy_url,
                "local anti-ban egress proxy auto-started"
            );
            Ok(Some(proxy_url))
        }
        Err(err) => {
            let failure_reason = classify_egress_proxy_error(&err);
            let is_policy_block = matches!(
                err,
                crate::cat_relay::EnsureProxyError::SeatForbidden { .. }
                    | crate::cat_relay::EnsureProxyError::NodeUnavailable { .. }
            );
            let user_msg = crate::cat_relay::sanitize_egress_user_error(&err.into_user_message());
            if is_policy_block {
                app.set_egress_policy_block(start_gen, failure_reason.as_str(), &user_msg);
            }
            tracing::debug!(
                reason,
                egress_reason = failure_reason.as_str(),
                error = %user_msg,
                "background local egress proxy warm-up did not start"
            );
            Err(user_msg)
        }
    }
}

/// Spawn a non-blocking background task to auto-start the local anti-ban proxy when configured.
pub fn spawn_egress_proxy_warmup(
    app: Arc<App>,
    reason: &'static str,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let _ = warm_up_default_egress_proxy(&app, reason).await;
    })
}

pub(super) async fn ensure_active_terminal_proxy(
    app: &App,
) -> Result<crate::cat_relay::ActiveLocalProxy, (TerminalProxyFailureReason, String)> {
    if let Some(active) = resolve_active_terminal_proxy(app).await {
        return Ok(active);
    }
    let _warmup_guard = app.egress_warmup_lock.lock().await;
    if let Some(active) = resolve_active_terminal_proxy(app).await {
        return Ok(active);
    }
    let (start_gen, default_gateway, token, node_id) = {
        let _mut_guard = app.mutation.lock().await;
        let gen = app.cat_relays.current_generation();
        let cfg = app.config.read().await.clone();
        let (gw, _, _) = app.resolve_global_cat_relay(&cfg).await;
        let (tok, nid) = app
            .resolve_cat_relay_auth(&gw, None, None)
            .await
            .map_err(|_| {
                (
                    TerminalProxyFailureReason::Unconfigured,
                    "当前未配置可用的固定出口 IP，请先在左侧「固定出口」配置后重试。"
                        .to_owned(),
                )
            })?;
        (gen, gw, tok, nid)
    };
    let proxy_url = app
        .cat_relays
        .ensure_proxy_with_node_detailed(
            &default_gateway,
            &token,
            None,
            None,
            node_id.as_deref(),
        )
        .await
        .map_err(|err| {
            let reason = classify_egress_proxy_error(&err);
            let is_policy_block = matches!(
                err,
                crate::cat_relay::EnsureProxyError::SeatForbidden { .. }
                    | crate::cat_relay::EnsureProxyError::NodeUnavailable { .. }
            );
            let msg = crate::cat_relay::sanitize_egress_user_error(&err.into_user_message());
            if is_policy_block {
                app.set_egress_policy_block(start_gen, reason.as_str(), &msg);
            }
            (reason, msg)
        })?;

    app.clear_egress_policy_block(start_gen);
    if let Some(active) = resolve_active_terminal_proxy(app).await {
        return Ok(active);
    }
    Ok(crate::cat_relay::ActiveLocalProxy {
        proxy_url,
        region: None,
        tier: None,
    })
}

pub(super) async fn terminal_proxy_status(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    let active = resolve_active_terminal_proxy(&app).await;
    let mut status = crate::embedded_terminal::build_proxy_status(active);
    if !status.available {
        let cfg = app.config.read().await.clone();
        let (default_gateway, _, _) = app.resolve_global_cat_relay(&cfg).await;
        if app.resolve_cat_relay_auth(&default_gateway, None, None).await.is_ok() {
            if let Some((reason, msg)) = app.current_egress_policy_block() {
                status.available = false;
                status.starting = false;
                status.egress_reason = Some(reason);
                status.note = msg;
            } else {
                status.available = true;
                status.starting = app
                    .egress_warmup_inflight
                    .load(std::sync::atomic::Ordering::Acquire);
                status.note = if status.starting {
                    "已配置固定出口，正在启动本地出口代理…".to_owned()
                } else {
                    "已配置固定出口，点击「检测」或启动终端时将自动拉起本地代理。".to_owned()
                };
            }
        } else {
            status.egress_reason = Some(TerminalProxyFailureReason::Unconfigured.as_str().to_owned());
        }
    }
    Json(status).into_response()
}

pub(super) async fn terminal_sessions_list(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    let sessions = app.embedded_terminals.list_sessions();
    Json(json!({ "sessions": sessions })).into_response()
}

#[derive(serde::Deserialize)]
pub(super) struct CreateTerminalInput {
    tool: crate::embedded_terminal::TerminalToolKind,
    #[serde(default, alias = "project_dir")]
    cwd: Option<String>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default, alias = "model")]
    model_id: Option<String>,
    #[serde(default)]
    extra_args: Vec<String>,
    #[serde(default)]
    proxy_enabled: bool,
    #[serde(default)]
    cols: Option<u16>,
    #[serde(default)]
    rows: Option<u16>,
    #[serde(default)]
    cross_pool_auto: Option<bool>,
    #[serde(default)]
    pinned_canonical_id: Option<String>,
    #[serde(default)]
    skip_permissions: Option<bool>,
}

pub(super) async fn terminal_sessions_create(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Json(input): Json<CreateTerminalInput>,
) -> Response {
    use crate::embedded_terminal::{
        CreateTerminalSpec, TerminalError, TerminalToolKind, DEFAULT_COLS, DEFAULT_ROWS,
    };

    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }

    let cwd_path = match input.cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => std::path::PathBuf::from(raw),
        None if input.tool == TerminalToolKind::Shell => crate::state::home_dir()
            .or_else(|| std::env::current_dir().ok())
            .unwrap_or_else(|| std::path::PathBuf::from("/")),
        None => {
            return terminal_error_response(TerminalError::InvalidInput(
                "请先选择项目目录".into(),
            ));
        }
    };

    let (proxy_url, proxy_tier, proxy_region) = if input.proxy_enabled {
        match ensure_active_terminal_proxy(&app).await {
            Ok(active) => (Some(active.proxy_url), active.tier, active.region),
            Err((reason, msg)) => {
                return terminal_proxy_unavailable_response(reason, msg);
            }
        }
    } else {
        (None, None, None)
    };
    if input.tool != TerminalToolKind::Shell {
        if let Some(raw_cwd) = cwd_path.to_str() {
            let _ = save_launcher_project_dir(&app, raw_cwd, true).await;
        }
        let tool_key = match input.tool {
            TerminalToolKind::Agy => Some("agy"),
            TerminalToolKind::Codex => Some("codex"),
            TerminalToolKind::Claude => Some("claude"),
            TerminalToolKind::Shell => None,
        };
        if let Some(tk) = tool_key {
            let _ = save_launcher_preferences(
                &app,
                Some(tk),
                Some(input.model_id.as_deref().unwrap_or("")),
                Some(tk),
                Some(input.proxy_enabled),
            )
            .await;
        }
    }

    let base_url = terminal_gateway_base_url(&app, &headers);
    let expected_wire = match input.tool {
        TerminalToolKind::Codex => Some("responses"),
        TerminalToolKind::Claude => Some("messages"),
        TerminalToolKind::Agy => Some("gemini"),
        TerminalToolKind::Shell => None,
    };
    let requested_pinned_canonical = input
        .pinned_canonical_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    if let Some(ref cid) = requested_pinned_canonical {
        if !connections::canonical_cat_route_exists(cid) {
            return terminal_error_response(TerminalError::InvalidInput(
                "原付费 CAT 来源或模型已移除，无法沿原计费账号重启；请从启动器重新选择模型".into(),
            ));
        }
    }
    let cross_pool_auto = input.cross_pool_auto.unwrap_or(false);
    let resolve_model_ref = requested_pinned_canonical
        .as_deref()
        .or(input.model_id.as_deref());
    let launch_override = expected_wire.map(|wire| {
        resolve_launcher_target(
            &base_url,
            resolve_model_ref,
            wire,
            cross_pool_auto,
        )
    });
    let effective_cross_pool_auto = expected_wire.is_some()
        && cross_pool_auto
        && launch_override
            .as_ref()
            .is_some_and(|o| o.base_url.ends_with("/r/auto"));
    let pinned_canonical_id = requested_pinned_canonical.or_else(|| {
        if effective_cross_pool_auto {
            return None;
        }
        let wire = expected_wire?;
        let raw = input.model_id.as_deref()?.trim();
        let (scope, _) = connections::resolve_launcher_scope_and_model(raw, wire)?;
        if !matches!(
            scope,
            connections::RouteScope::Cat | connections::RouteScope::CatSlug(_)
        ) {
            return None;
        }
        if connections::is_model_id(raw) {
            Some(raw.to_owned())
        } else if wire == "responses" {
            connections::resolve_readable_alias_for_v1_path(raw, "/v1/responses")
        } else {
            connections::resolve_readable_alias(raw, Some(wire))
        }
    });
    let spec = CreateTerminalSpec {
        tool_kind: input.tool,
        cwd: cwd_path,
        title: input.title,
        model_id: input.model_id,
        cross_pool_auto: effective_cross_pool_auto,
        pinned_canonical_id,
        launch_override,
        skip_permissions: input.skip_permissions.unwrap_or(false),
        extra_args: input.extra_args,
        cols: input.cols.unwrap_or(DEFAULT_COLS),
        rows: input.rows.unwrap_or(DEFAULT_ROWS),
        proxy_enabled: input.proxy_enabled,
        proxy_url,
        proxy_tier,
        proxy_region,
        base_url,
        api_key: app.api_token.clone(),
    };

    let manager = Arc::clone(&app.embedded_terminals);
    match tokio::task::spawn_blocking(move || manager.create_session(spec)).await {
        Ok(Ok(summary)) => (StatusCode::CREATED, Json(summary)).into_response(),
        Ok(Err(err)) => terminal_error_response(err),
        Err(join_err) => terminal_error_response(TerminalError::SpawnFailed(format!(
            "无法创建终端会话：{join_err}"
        ))),
    }
}

pub(super) async fn terminal_sessions_delete(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Path(id): Path<String>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    let manager = Arc::clone(&app.embedded_terminals);
    match tokio::task::spawn_blocking(move || manager.delete_session(&id)).await {
        Ok(Ok(())) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(err)) => terminal_error_response(err),
        Err(join_err) => terminal_error_response(crate::embedded_terminal::TerminalError::Io(
            format!("无法关闭终端会话：{join_err}"),
        )),
    }
}

#[derive(serde::Deserialize)]
pub(super) struct ResizeTerminalInput {
    cols: u16,
    rows: u16,
}

pub(super) async fn terminal_sessions_resize(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Path(id): Path<String>,
    Json(input): Json<ResizeTerminalInput>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    match app.embedded_terminals.resize_session(&id, input.cols, input.rows) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(err) => terminal_error_response(err),
    }
}

pub(super) async fn terminal_sessions_ticket(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Path(id): Path<String>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    match app.embedded_terminals.issue_ws_ticket(&id) {
        Ok(ticket) => (
            [("cache-control", "no-store")],
            Json(json!({ "ticket": ticket })),
        )
            .into_response(),
        Err(err) => terminal_error_response(err),
    }
}

pub(super) async fn terminal_sessions_scrollback(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Path(id): Path<String>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    let Some(session) = app.embedded_terminals.get_session(&id) else {
        return terminal_error_response(crate::embedded_terminal::TerminalError::NotFound(
            "未找到指定的终端会话".into(),
        ));
    };
    let raw = session.snapshot_scrollback();
    let text = String::from_utf8_lossy(&raw).into_owned();
    (
        [("cache-control", "no-store")],
        Json(json!({
            "id": session.id,
            "session": session.summary(),
            "bytes": raw.len(),
            "text": text,
        })),
    )
        .into_response()
}

pub(super) async fn terminal_sessions_artifacts(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Path(id): Path<String>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    let Some(session) = app.embedded_terminals.get_session(&id) else {
        return terminal_error_response(crate::embedded_terminal::TerminalError::NotFound(
            "未找到指定的终端会话".into(),
        ));
    };
    let session_id = session.id.clone();
    let cwd = session.cwd.clone();
    let session_for_scan = Arc::clone(&session);
    match tokio::task::spawn_blocking(move || session_for_scan.list_artifacts()).await {
        Ok(records) => {
            let artifacts: Vec<serde_json::Value> = records
                .into_iter()
                .map(|item| {
                    json!({
                        "path": item.path,
                        "name": item.name,
                        "base_cwd": cwd,
                        "source": item.source,
                        "kind": item.kind,
                    })
                })
                .collect();
            (
                [("cache-control", "no-store")],
                Json(json!({
                    "session_id": session_id,
                    "cwd": cwd,
                    "artifacts": artifacts,
                })),
            )
                .into_response()
        }
        Err(join_err) => terminal_error_response(crate::embedded_terminal::TerminalError::Io(
            format!("读取终端产物列表失败：{join_err}"),
        )),
    }
}

const TERMINAL_DIRECT_INPUT_MAX_BYTES: usize = 64 * 1024;

#[derive(serde::Deserialize)]
pub(super) struct DirectTerminalInputRequest {
    #[serde(default)]
    data: String,
    #[serde(default)]
    press_enter: bool,
}

pub(super) async fn terminal_sessions_input(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Path(id): Path<String>,
    Json(input): Json<DirectTerminalInputRequest>,
) -> Response {
    use crate::embedded_terminal::TerminalError;

    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    if input.data.len() > TERMINAL_DIRECT_INPUT_MAX_BYTES {
        return terminal_error_response(TerminalError::InvalidInput(format!(
            "单次发送输入长度不能超过 {} 字节",
            TERMINAL_DIRECT_INPUT_MAX_BYTES
        )));
    }
    let Some(session) = app.embedded_terminals.get_session(&id) else {
        return terminal_error_response(TerminalError::NotFound(
            "未找到指定的终端会话".into(),
        ));
    };
    let mut payload = input.data;
    if input.press_enter {
        payload.push('\r');
    }
    let session_for_write = Arc::clone(&session);
    match tokio::task::spawn_blocking(move || session_for_write.write_input(payload.as_bytes())).await
    {
        Ok(Ok(())) => (
            [("cache-control", "no-store")],
            Json(json!({
                "ok": true,
                "session": session.summary(),
            })),
        )
            .into_response(),
        Ok(Err(err)) => terminal_error_response(err),
        Err(join_err) => terminal_error_response(TerminalError::Io(format!(
            "写入终端输入失败：{join_err}"
        ))),
    }
}

pub(super) async fn terminal_sessions_ack(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Path(id): Path<String>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    let Some(session) = app.embedded_terminals.get_session(&id) else {
        return terminal_error_response(crate::embedded_terminal::TerminalError::NotFound(
            "未找到指定的终端会话".into(),
        ));
    };
    session.acknowledge();
    (
        [("cache-control", "no-store")],
        Json(json!({
            "ok": true,
            "session": session.summary(),
        })),
    )
        .into_response()
}

pub(super) async fn terminal_ime_trace_post(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Json(payload): Json<crate::state::ImeTracePayload>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    let (updated_at_ms, count) = {
        let mut store = app.ime_trace.lock().unwrap_or_else(|e| e.into_inner());
        store.record(payload);
        (store.updated_at_ms, store.entries.len())
    };
    (
        StatusCode::OK,
        [("cache-control", "no-store")],
        Json(json!({
            "ok": true,
            "updated_at_ms": updated_at_ms,
            "count": count,
        })),
    )
        .into_response()
}

pub(super) async fn terminal_ime_trace_get(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    let (updated_at_ms, reason, snapshot, entries) = {
        let store = app.ime_trace.lock().unwrap_or_else(|e| e.into_inner());
        (
            store.updated_at_ms,
            store.reason.clone(),
            store.snapshot.clone(),
            store.entries.iter().cloned().collect::<Vec<_>>(),
        )
    };
    (
        StatusCode::OK,
        [("cache-control", "no-store")],
        Json(json!({
            "ok": true,
            "updated_at_ms": updated_at_ms,
            "reason": reason,
            "snapshot": snapshot,
            "entries": entries,
        })),
    )
        .into_response()
}

pub(super) async fn terminal_ime_trace_delete(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    app.ime_trace
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clear();
    (
        StatusCode::OK,
        [("cache-control", "no-store")],
        Json(json!({ "ok": true })),
    )
        .into_response()
}
