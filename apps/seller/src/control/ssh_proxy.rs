//! Authenticated loopback-only reverse proxy & WebSocket bridge for concurrent SSH hosts.
//!
//! Allows the local Desktop WebUI (`127.0.0.1:<local_port>`) to multiplex terminal tabs,
//! quick-launch probes, preview drawer files/artifacts, clipboard image uploads, and
//! WebSocket PTY streams across BOTH the local host and any connected SSH remote host
//! without ever exposing remote SSH bearer tokens to WebView JavaScript.

use super::auth::verify_control_bearer_header;
use super::terminal_api::{require_local_terminal_boundary, MaybeConnectInfo};
use crate::native_terminal::validate_loopback_control_url;
use crate::native_terminal::ws_client::build_terminal_ws_url;
use crate::state::App;
use axum::{
    body::{Body, Bytes},
    extract::{
        ws::{CloseFrame as AxumCloseFrame, Message as AxumWsMessage, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
    Json,
};
use futures_util::{SinkExt, StreamExt};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio_tungstenite::tungstenite::{
    client::IntoClientRequest,
    http::{header::AUTHORIZATION, HeaderValue as TungHeaderValue},
    protocol::{frame::coding::CloseCode as TungCloseCode, CloseFrame as TungCloseFrame},
    Message as TungWsMessage,
};

const SSH_PROXY_WS_TICKET_TTL: Duration = Duration::from_secs(30);
const SSH_PROXY_MAX_PENDING_TICKETS: usize = 64;
const SSH_PROXY_RESPONSE_HEADER_TIMEOUT: Duration = Duration::from_secs(30);

struct SshProxyWsTicketEntry {
    host_id: String,
    session_id: String,
    token_sha256: [u8; 32],
    expires_at: Instant,
}

#[derive(Default)]
pub(crate) struct SshProxyWsTicketStore {
    tickets: Mutex<Vec<SshProxyWsTicketEntry>>,
}

fn constant_time_eq_32(a: &[u8; 32], b: &[u8; 32]) -> bool {
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

impl SshProxyWsTicketStore {
    pub(crate) fn issue(&self, host_id: &str, session_id: &str) -> String {
        let raw = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let hash: [u8; 32] = Sha256::digest(raw.as_bytes()).into();
        let now = Instant::now();
        let mut guard = self.tickets.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|entry| entry.expires_at > now);
        if guard.len() >= SSH_PROXY_MAX_PENDING_TICKETS {
            let drain = guard.len() + 1 - SSH_PROXY_MAX_PENDING_TICKETS;
            guard.drain(..drain);
        }
        guard.push(SshProxyWsTicketEntry {
            host_id: host_id.to_owned(),
            session_id: session_id.to_owned(),
            token_sha256: hash,
            expires_at: now + SSH_PROXY_WS_TICKET_TTL,
        });
        raw
    }

    pub(crate) fn consume(&self, host_id: &str, session_id: &str, ticket: &str) -> bool {
        let trimmed = ticket.trim();
        if trimmed.is_empty() {
            return false;
        }
        let presented: [u8; 32] = Sha256::digest(trimmed.as_bytes()).into();
        let now = Instant::now();
        let mut guard = self.tickets.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|entry| entry.expires_at > now);
        let mut matched_idx = None;
        for (idx, entry) in guard.iter().enumerate() {
            if entry.host_id == host_id
                && entry.session_id == session_id
                && constant_time_eq_32(&entry.token_sha256, &presented)
            {
                matched_idx = Some(idx);
                break;
            }
        }
        if let Some(idx) = matched_idx {
            guard.swap_remove(idx);
            true
        } else {
            false
        }
    }
}

static SSH_PROXY_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn ssh_proxy_http_client() -> Result<reqwest::Client, StatusCode> {
    if let Some(client) = SSH_PROXY_HTTP_CLIENT.get() {
        return Ok(client.clone());
    }
    let built = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .build()
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let _ = SSH_PROXY_HTTP_CLIENT.set(built.clone());
    Ok(SSH_PROXY_HTTP_CLIENT.get().cloned().unwrap_or(built))
}

pub(super) fn is_valid_host_or_session_id(raw: &str) -> bool {
    let trimmed = raw.trim();
    !trimmed.is_empty()
        && trimmed == raw
        && trimmed.len() <= 128
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
        && !trimmed.contains("..")
        && !trimmed.chars().any(char::is_control)
}

/// Strictly validates the proxied relative path against an explicit allowlist and
/// rejects path traversal, query/fragment smuggling (`?`, `#`, `%3f`, `%23`), whitespace,
/// backslashes, control chars, and percent-encoded dot/slash/backslash.
pub(super) fn normalize_allowed_proxy_path(raw: &str) -> Option<&str> {
    let rel = raw.trim_start_matches('/');
    if rel.is_empty() || rel.len() > 512 {
        return None;
    }
    if rel.contains('\\')
        || rel.contains('?')
        || rel.contains('#')
        || rel.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return None;
    }
    let lower = rel.to_ascii_lowercase();
    if lower.contains("%2e")
        || lower.contains("%2f")
        || lower.contains("%5c")
        || lower.contains("%3f")
        || lower.contains("%23")
    {
        return None;
    }
    for segment in rel.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return None;
        }
    }
    let allowed = rel == "api/status"
        || rel == "api/pool/status"
        || rel == "healthz"
        || rel.starts_with("api/terminal/")
        || rel.starts_with("api/launcher/");
    allowed.then_some(rel)
}

fn has_forbidden_raw_proxy_tail(uri_path: &str) -> bool {
    let Some(after_prefix) = uri_path.strip_prefix("/api/ssh-proxy/") else {
        return false;
    };
    let Some((_, raw_tail)) = after_prefix.split_once('/') else {
        return true;
    };
    if raw_tail.contains('?')
        || raw_tail.contains('#')
        || raw_tail.contains('\\')
        || raw_tail
            .chars()
            .any(|c| c.is_control() || c.is_whitespace())
    {
        return true;
    }
    let lower = raw_tail.to_ascii_lowercase();
    lower.contains("%3f")
        || lower.contains("%23")
        || lower.contains("%2e")
        || lower.contains("%2f")
        || lower.contains("%5c")
}

fn verify_constant_time_token(presented: &str, expected: &str) -> bool {
    let a = Sha256::digest(presented.as_bytes());
    let b = Sha256::digest(expected.as_bytes());
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn json_error(status: StatusCode, msg: &str) -> Response {
    (status, Json(json!({ "error": msg }))).into_response()
}

fn resolve_ssh_host_upstream(
    app: &App,
    host_id: &str,
) -> Result<(String, String), Response> {
    if !is_valid_host_or_session_id(host_id) {
        return Err(json_error(StatusCode::BAD_REQUEST, "无效的 SSH 主机标识"));
    }
    let Some(mgr) = app.ssh_tunnel() else {
        return Err(json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "SSH 主机未连接或隧道已断开",
        ));
    };
    let Some((origin, token, _)) = mgr.endpoint_for_host(host_id) else {
        return Err(json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "SSH 主机未连接或隧道已断开",
        ));
    };
    let validated_origin = validate_loopback_control_url(&origin)
        .map_err(|_| json_error(StatusCode::BAD_GATEWAY, "SSH 隧道上游地址无效"))?;
    Ok((validated_origin, token))
}

fn copy_safe_response_headers(upstream: &reqwest::header::HeaderMap, dst: &mut HeaderMap) {
    const ALLOWED_HEADERS: &[&str] = &[
        "content-type",
        "content-disposition",
        "content-length",
        "cache-control",
        "x-modelcat-file-path",
        "x-modelcat-file-size",
    ];
    for name in ALLOWED_HEADERS {
        let Ok(header_name) = HeaderName::from_bytes(name.as_bytes()) else {
            continue;
        };
        if let Some(val) = upstream.get(*name) {
            if let Ok(copied) = HeaderValue::from_bytes(val.as_bytes()) {
                dst.insert(header_name, copied);
            }
        }
    }
}

async fn proxy_http_inner(
    app: Arc<App>,
    host_id: String,
    rel_path: &str,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    body: Bytes,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }

    let Some(clean_rel) = normalize_allowed_proxy_path(rel_path) else {
        return json_error(StatusCode::FORBIDDEN, "不允许通过 SSH 代理访问该路径");
    };

    let (upstream_origin, remote_token) = match resolve_ssh_host_upstream(&app, &host_id) {
        Ok(pair) => pair,
        Err(resp) => return resp,
    };

    let mut target_url = format!("{}/{clean_rel}", upstream_origin.trim_end_matches('/'));
    if let Some(q) = uri.query() {
        if !q.is_empty() {
            target_url.push('?');
            target_url.push_str(q);
        }
    }

    let client = match ssh_proxy_http_client() {
        Ok(c) => c,
        Err(status) => return status.into_response(),
    };

    let req_method = match reqwest::Method::from_bytes(method.as_str().as_bytes()) {
        Ok(m) => m,
        Err(_) => return StatusCode::METHOD_NOT_ALLOWED.into_response(),
    };

    // Build upstream request stripping incoming Authorization/Host/hop-by-hop headers
    // and injecting the remote SSH host's Bearer token strictly server-side.
    let mut builder = client
        .request(req_method, &target_url)
        .bearer_auth(&remote_token);
    if let Some(ct) = headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()) {
        builder = builder.header(reqwest::header::CONTENT_TYPE, ct);
    }
    if let Some(accept) = headers.get(header::ACCEPT).and_then(|v| v.to_str().ok()) {
        builder = builder.header(reqwest::header::ACCEPT, accept);
    }
    if !body.is_empty() {
        builder = builder.body(body);
    }

    let upstream_resp = match tokio::time::timeout(SSH_PROXY_RESPONSE_HEADER_TIMEOUT, builder.send()).await {
        Ok(Ok(r)) => r,
        Ok(Err(err)) => {
            if err.is_timeout() {
                return json_error(StatusCode::GATEWAY_TIMEOUT, "SSH 远端主机响应超时");
            }
            return json_error(StatusCode::BAD_GATEWAY, "无法通过 SSH 隧道连接远端主机");
        }
        Err(_) => {
            return json_error(StatusCode::GATEWAY_TIMEOUT, "SSH 远端主机响应超时");
        }
    };

    let status = StatusCode::from_u16(upstream_resp.status().as_u16())
        .unwrap_or(StatusCode::BAD_GATEWAY);
    let mut resp_headers = HeaderMap::new();
    copy_safe_response_headers(upstream_resp.headers(), &mut resp_headers);

    let stream = upstream_resp.bytes_stream();
    let mut response = Response::new(Body::from_stream(stream));
    *response.status_mut() = status;
    *response.headers_mut() = resp_headers;
    response
}

pub(super) async fn ssh_proxy_http(
    State(app): State<Arc<App>>,
    Path((host_id, rest)): Path<(String, String)>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    body: Bytes,
) -> Response {
    if has_forbidden_raw_proxy_tail(uri.path()) {
        return json_error(StatusCode::FORBIDDEN, "不允许通过 SSH 代理访问该路径");
    }
    proxy_http_inner(app, host_id, &rest, method, uri, headers, connect_info, body).await
}

pub(super) async fn ssh_proxy_terminal_ws_ticket(
    State(app): State<Arc<App>>,
    Path((host_id, session_id)): Path<(String, String)>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    if !is_valid_host_or_session_id(&session_id) {
        return json_error(StatusCode::BAD_REQUEST, "无效的终端会话标识");
    }
    if let Err(resp) = resolve_ssh_host_upstream(&app, &host_id) {
        return resp;
    }
    let ticket = app.ssh_proxy_ws_tickets.issue(&host_id, &session_id);
    (
        [("cache-control", "no-store")],
        Json(json!({ "ticket": ticket })),
    )
        .into_response()
}

pub(super) async fn ssh_proxy_clipboard_image(
    State(app): State<Arc<App>>,
    Path(host_id): Path<String>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    body: Bytes,
) -> Response {
    proxy_http_inner(
        app,
        host_id,
        "api/terminal/clipboard-image",
        method,
        uri,
        headers,
        connect_info,
        body,
    )
    .await
}

#[derive(serde::Deserialize, Default)]
pub(super) struct SshProxyWsQuery {
    token: Option<String>,
    ticket: Option<String>,
}

pub(super) async fn ssh_proxy_terminal_ws(
    State(app): State<Arc<App>>,
    Path((host_id, session_id)): Path<(String, String)>,
    Query(query): Query<SshProxyWsQuery>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    ws: Result<WebSocketUpgrade, axum::extract::ws::rejection::WebSocketUpgradeRejection>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }

    if let Some(origin_val) = headers.get("origin") {
        let host = headers.get("host").and_then(|h| h.to_str().ok());
        let allowed = origin_val
            .to_str()
            .ok()
            .is_some_and(|origin| {
                crate::embedded_terminal::is_allowed_terminal_ws_origin(origin, host)
            });
        if !allowed {
            return StatusCode::FORBIDDEN.into_response();
        }
    }

    if !is_valid_host_or_session_id(&host_id) {
        return json_error(StatusCode::BAD_REQUEST, "无效的 SSH 主机标识");
    }
    if !is_valid_host_or_session_id(&session_id) {
        return json_error(StatusCode::BAD_REQUEST, "无效的终端会话标识");
    }

    // Validate WebSocket upgrade headers BEFORE consuming a single-use ticket or
    // opening an upstream tunnel connection.
    let ws = match ws {
        Ok(upgrade) => upgrade,
        Err(rejection) => return rejection.into_response(),
    };

    let bearer_ok = verify_control_bearer_header(&headers, &app.token);
    let ticket_ok = !bearer_ok
        && query
            .ticket
            .as_deref()
            .is_some_and(|t| app.ssh_proxy_ws_tickets.consume(&host_id, &session_id, t));
    let query_token_ok = !bearer_ok
        && !ticket_ok
        && query
            .token
            .as_deref()
            .is_some_and(|t| verify_constant_time_token(t, &app.token));
    if !bearer_ok && !ticket_ok && !query_token_ok {
        return StatusCode::UNAUTHORIZED.into_response();
    }

    let (upstream_origin, remote_token) = match resolve_ssh_host_upstream(&app, &host_id) {
        Ok(pair) => pair,
        Err(resp) => return resp,
    };

    let ws_url = match build_terminal_ws_url(&upstream_origin, &session_id, None) {
        Ok(url) => url,
        Err(_) => return json_error(StatusCode::BAD_GATEWAY, "SSH 隧道 WebSocket 地址无效"),
    };

    let mut req = match ws_url.into_client_request() {
        Ok(r) => r,
        Err(_) => return json_error(StatusCode::BAD_GATEWAY, "无法构造 SSH 隧道 WebSocket 请求"),
    };
    let auth_header = match TungHeaderValue::from_str(&format!("Bearer {remote_token}")) {
        Ok(v) => v,
        Err(_) => return json_error(StatusCode::BAD_GATEWAY, "远端管理密钥包含非法字符"),
    };
    req.headers_mut().insert(AUTHORIZATION, auth_header);

    let upstream_stream = match tokio::time::timeout(
        Duration::from_secs(8),
        tokio_tungstenite::connect_async(req),
    )
    .await
    {
        Ok(Ok((stream, _))) => stream,
        Ok(Err(tokio_tungstenite::tungstenite::Error::Http(resp))) => {
            let status = StatusCode::from_u16(resp.status().as_u16())
                .unwrap_or(StatusCode::BAD_GATEWAY);
            return json_error(status, "SSH 远端终端 WebSocket 握手失败");
        }
        Ok(Err(_)) => {
            return json_error(StatusCode::BAD_GATEWAY, "无法通过 SSH 隧道连接远端终端");
        }
        Err(_) => {
            return json_error(StatusCode::GATEWAY_TIMEOUT, "SSH 远端终端连接超时");
        }
    };

    ws.max_message_size(1 << 20)
        .on_upgrade(move |client_socket| bridge_ws_streams(client_socket, upstream_stream))
}

fn axum_to_tungstenite_msg(msg: AxumWsMessage) -> TungWsMessage {
    match msg {
        AxumWsMessage::Text(t) => TungWsMessage::Text(t),
        AxumWsMessage::Binary(b) => TungWsMessage::Binary(b),
        AxumWsMessage::Ping(p) => TungWsMessage::Ping(p),
        AxumWsMessage::Pong(p) => TungWsMessage::Pong(p),
        AxumWsMessage::Close(frame) => {
            TungWsMessage::Close(frame.map(|f| TungCloseFrame {
                code: TungCloseCode::from(f.code),
                reason: f.reason,
            }))
        }
    }
}

fn tungstenite_to_axum_msg(msg: TungWsMessage) -> Option<AxumWsMessage> {
    match msg {
        TungWsMessage::Text(t) => Some(AxumWsMessage::Text(t)),
        TungWsMessage::Binary(b) => Some(AxumWsMessage::Binary(b)),
        TungWsMessage::Ping(p) => Some(AxumWsMessage::Ping(p)),
        TungWsMessage::Pong(p) => Some(AxumWsMessage::Pong(p)),
        TungWsMessage::Close(frame) => Some(AxumWsMessage::Close(frame.map(|f| AxumCloseFrame {
            code: f.code.into(),
            reason: f.reason,
        }))),
        TungWsMessage::Frame(_) => None,
    }
}

async fn bridge_ws_streams<S>(client: WebSocket, upstream: tokio_tungstenite::WebSocketStream<S>)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let (mut client_tx, mut client_rx) = client.split();
    let (mut up_tx, mut up_rx) = upstream.split();

    let c2u = async {
        while let Some(item) = client_rx.next().await {
            match item {
                Ok(msg) => {
                    let is_close = matches!(msg, AxumWsMessage::Close(_));
                    if up_tx.send(axum_to_tungstenite_msg(msg)).await.is_err() {
                        break;
                    }
                    if is_close {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        let _ = up_tx.send(TungWsMessage::Close(None)).await;
    };

    let u2c = async {
        while let Some(item) = up_rx.next().await {
            match item {
                Ok(msg) => {
                    let is_close = matches!(msg, TungWsMessage::Close(_));
                    if let Some(ax_msg) = tungstenite_to_axum_msg(msg) {
                        if client_tx.send(ax_msg).await.is_err() {
                            break;
                        }
                    }
                    if is_close {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        let _ = client_tx.send(AxumWsMessage::Close(None)).await;
    };

    tokio::pin!(c2u);
    tokio::pin!(u2c);
    tokio::select! {
        _ = &mut c2u => {}
        _ = &mut u2c => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh_tunnel::{SshTunnelManager, SSH_HOSTS_FILE};
    use axum::{
        body::Body,
        extract::ws::{Message, WebSocketUpgrade},
        http::{HeaderMap as AxHeaderMap, Request, StatusCode},
        routing::{get, post},
        Router,
    };
    use std::process::{Command, Stdio};
    use tower::ServiceExt;

    async fn test_app_with_tunnel() -> (Arc<App>, Arc<SshTunnelManager>) {
        let dir = std::path::PathBuf::from(crate::state::data_dir());
        let app = App::open_with_options(false, true).await.unwrap();
        let mgr = Arc::new(SshTunnelManager::new(dir.join(SSH_HOSTS_FILE)));
        app.set_ssh_tunnel(Some(Arc::clone(&mgr)));
        (app, mgr)
    }

    #[test]
    fn path_allowlist_accepts_safe_routes_and_rejects_traversal_and_disallowed_prefixes() {
        assert_eq!(
            normalize_allowed_proxy_path("api/terminal/sessions"),
            Some("api/terminal/sessions")
        );
        assert_eq!(
            normalize_allowed_proxy_path("/api/terminal/files/download"),
            Some("api/terminal/files/download")
        );
        assert_eq!(
            normalize_allowed_proxy_path("api/launcher/terminals"),
            Some("api/launcher/terminals")
        );
        assert_eq!(normalize_allowed_proxy_path("api/status"), Some("api/status"));
        assert_eq!(
            normalize_allowed_proxy_path("api/pool/status"),
            Some("api/pool/status")
        );
        assert_eq!(normalize_allowed_proxy_path("healthz"), Some("healthz"));

        // Reject traversal, query/fragment smuggling, whitespace, and disallowed admin endpoints.
        assert_eq!(normalize_allowed_proxy_path("api/terminal/../config"), None);
        assert_eq!(normalize_allowed_proxy_path("api/terminal/%2e%2e/config"), None);
        assert_eq!(normalize_allowed_proxy_path("api/terminal/foo%2fbar"), None);
        assert_eq!(normalize_allowed_proxy_path("api/terminal/foo\\bar"), None);
        assert_eq!(normalize_allowed_proxy_path("api/terminal/files?path=/etc/passwd"), None);
        assert_eq!(normalize_allowed_proxy_path("api/terminal/files%3Fpath=/etc/passwd"), None);
        assert_eq!(normalize_allowed_proxy_path("api/terminal/sessions#frag"), None);
        assert_eq!(normalize_allowed_proxy_path("api/terminal/sessions%23frag"), None);
        assert_eq!(normalize_allowed_proxy_path("api/terminal/sessions bad"), None);
        assert_eq!(normalize_allowed_proxy_path("api/config"), None);
        assert_eq!(normalize_allowed_proxy_path("api/shutdown"), None);
        assert_eq!(normalize_allowed_proxy_path("api/local-key"), None);
        assert_eq!(normalize_allowed_proxy_path(""), None);
    }

    #[cfg(unix)]
    #[test]
    fn ssh_proxy_enforces_auth_503_403_forwards_headers_streams_and_bridges_ws() {
        crate::testenv::with_temp_data_dir("modelcat-ssh-proxy-test", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
        let (app, mgr) = test_app_with_tunnel().await;
        let local_token = app.token.clone();
        let remote_token = "super-secret-remote-ssh-token";

        // Start a mock remote ModelCat upstream on loopback.
        let expected_remote = remote_token.to_owned();
        let upstream_router = Router::new()
            .route(
                "/api/terminal/files/download",
                get({
                    let expected_remote = expected_remote.clone();
                    move |headers: AxHeaderMap, uri: Uri| {
                        let expected_remote = expected_remote.clone();
                        async move {
                            let auth = headers
                                .get(header::AUTHORIZATION)
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("");
                            if auth != format!("Bearer {expected_remote}") {
                                return (StatusCode::UNAUTHORIZED, "bad remote token").into_response();
                            }
                            let query = uri.query().unwrap_or("");
                            let body = format!("streamed-download:{query}");
                            (
                                StatusCode::OK,
                                [
                                    (header::CONTENT_TYPE, "application/octet-stream"),
                                    (header::CONTENT_DISPOSITION, "attachment; filename=\"demo.txt\""),
                                    (header::CACHE_CONTROL, "no-store"),
                                ],
                                body,
                            )
                                .into_response()
                        }
                    }
                }),
            )
            .route(
                "/api/terminal/clipboard-image",
                post({
                    let expected_remote = expected_remote.clone();
                    move |headers: AxHeaderMap, body: Bytes| {
                        let expected_remote = expected_remote.clone();
                        async move {
                            let auth = headers
                                .get(header::AUTHORIZATION)
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("");
                            if auth != format!("Bearer {expected_remote}") {
                                return StatusCode::UNAUTHORIZED.into_response();
                            }
                            let ct = headers
                                .get(header::CONTENT_TYPE)
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            Json(json!({
                                "ok": true,
                                "bytes": body.len(),
                                "content_type": ct,
                            }))
                            .into_response()
                        }
                    }
                }),
            )
            .route(
                "/api/terminal/sessions/:id/ws",
                get({
                    let expected_remote = expected_remote.clone();
                    move |Path(sid): Path<String>, headers: AxHeaderMap, ws: WebSocketUpgrade| {
                        let expected_remote = expected_remote.clone();
                        async move {
                            let auth = headers
                                .get(header::AUTHORIZATION)
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("");
                            if auth != format!("Bearer {expected_remote}") {
                                return StatusCode::UNAUTHORIZED.into_response();
                            }
                            ws.on_upgrade(move |mut socket| async move {
                                let _ = socket
                                    .send(Message::Text(format!("hello:{sid}")))
                                    .await;
                                while let Some(Ok(msg)) = socket.recv().await {
                                    match msg {
                                        Message::Text(t) => {
                                            let _ = socket.send(Message::Text(format!("echo:{t}"))).await;
                                        }
                                        Message::Binary(b) => {
                                            let mut out = b"bin:".to_vec();
                                            out.extend_from_slice(&b);
                                            let _ = socket.send(Message::Binary(out)).await;
                                        }
                                        Message::Close(_) => break,
                                        _ => {}
                                    }
                                }
                            })
                        }
                    }
                }),
            );

        let upstream_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_port = upstream_listener.local_addr().unwrap().port();
        let upstream_task = tokio::spawn(async move {
            let _ = axum::serve(upstream_listener, upstream_router).await;
        });

        let router = crate::control::router(Arc::clone(&app));

        // 1. Missing local Authorization -> 401 Unauthorized.
        let unauth_resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/ssh-proxy/host-mini/api/terminal/sessions")
                    .header("host", "127.0.0.1:19701")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth_resp.status(), StatusCode::UNAUTHORIZED);

        // 2. Disconnected / unknown host_id -> 503 Service Unavailable.
        let missing_resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/ssh-proxy/host-missing/api/terminal/sessions")
                    .header("host", "127.0.0.1:19701")
                    .header("authorization", format!("Bearer {local_token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(missing_resp.status(), StatusCode::SERVICE_UNAVAILABLE);

        // Install a live test tunnel pointing to our mock upstream.
        let child = Command::new("/bin/sleep")
            .arg("30")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn sleep");
        mgr.install_test_tunnel(
            "host-mini",
            "macmini",
            upstream_port,
            19701,
            remote_token,
            child,
        );

        // 3. Disallowed prefix, path traversal & query/fragment smuggling -> 403 Forbidden.
        for bad_uri in [
            "/api/ssh-proxy/host-mini/api/config",
            "/api/ssh-proxy/host-mini/api/shutdown",
            "/api/ssh-proxy/host-mini/api/terminal/%2e%2e/config",
            "/api/ssh-proxy/host-mini/api/terminal/files/download%3Fpath=/etc/passwd",
            "/api/ssh-proxy/host-mini/api/terminal/sessions%23frag",
            "/api/ssh-proxy/host-mini/api/terminal/sessions%20extra",
        ] {
            let forbidden = router
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(bad_uri)
                        .header("host", "127.0.0.1:19701")
                        .header("authorization", format!("Bearer {local_token}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                forbidden.status(),
                StatusCode::FORBIDDEN,
                "expected 403 for {bad_uri}"
            );
        }

        // 4. Valid GET with query string -> forwards remote Bearer token, strips local token, preserves streaming headers!
        let dl_resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/ssh-proxy/host-mini/api/terminal/files/download?path=%2Ftmp%2Fdemo.txt")
                    .header("host", "127.0.0.1:19701")
                    .header("authorization", format!("Bearer {local_token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(dl_resp.status(), StatusCode::OK);
        assert_eq!(
            dl_resp
                .headers()
                .get(header::CONTENT_DISPOSITION)
                .and_then(|v| v.to_str().ok()),
            Some("attachment; filename=\"demo.txt\"")
        );
        let dl_body = axum::body::to_bytes(dl_resp.into_body(), 4096).await.unwrap();
        assert_eq!(
            String::from_utf8_lossy(&dl_body),
            "streamed-download:path=%2Ftmp%2Fdemo.txt"
        );

        // 5. Valid POST clipboard-image forwards Content-Type & binary payload.
        let img_resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ssh-proxy/host-mini/api/terminal/clipboard-image")
                    .header("host", "127.0.0.1:19701")
                    .header("authorization", format!("Bearer {local_token}"))
                    .header("content-type", "image/png")
                    .body(Body::from(vec![0x89u8, b'P', b'N', b'G', 1, 2, 3]))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(img_resp.status(), StatusCode::OK);
        let img_json: serde_json::Value =
            serde_json::from_slice(&axum::body::to_bytes(img_resp.into_body(), 4096).await.unwrap())
                .unwrap();
        assert_eq!(img_json["ok"], true);
        assert_eq!(img_json["bytes"], 7);
        assert_eq!(img_json["content_type"], "image/png");

        // 6. Non-WS GET to the WS endpoint rejects BEFORE connecting upstream (400 Bad Request, not 503).
        let non_ws_resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/ssh-proxy/host-missing/api/terminal/sessions/s1/ws")
                    .header("host", "127.0.0.1:19701")
                    .header("authorization", format!("Bearer {local_token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(non_ws_resp.status(), StatusCode::BAD_REQUEST);

        // 7. Mint a single-use scoped proxy WS ticket via POST .../ws-ticket!
        let ticket_resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ssh-proxy/host-mini/api/terminal/sessions/sess-42/ws-ticket")
                    .header("host", "127.0.0.1:19701")
                    .header("authorization", format!("Bearer {local_token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ticket_resp.status(), StatusCode::OK);
        let ticket_json: serde_json::Value = serde_json::from_slice(
            &axum::body::to_bytes(ticket_resp.into_body(), 4096).await.unwrap(),
        )
        .unwrap();
        let ws_ticket = ticket_json["ticket"]
            .as_str()
            .expect("ws-ticket must return ticket")
            .to_owned();
        assert!(!ws_ticket.is_empty());

        // 8. Real TCP server test for WebSocket bidirectional bridge!
        let local_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let local_port = local_listener.local_addr().unwrap().port();
        let local_srv = tokio::spawn(async move {
            let _ = axum::serve(
                local_listener,
                router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
            )
            .await;
        });

        // Unauthenticated WS upgrade -> 401.
        let bad_ws_url = format!(
            "ws://127.0.0.1:{local_port}/api/ssh-proxy/host-mini/api/terminal/sessions/s1/ws"
        );
        let bad_ws_err = tokio_tungstenite::connect_async(&bad_ws_url)
            .await
            .expect_err("unauthenticated WS must be rejected");
        match bad_ws_err {
            tokio_tungstenite::tungstenite::Error::Http(resp) => {
                assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
            }
            other => panic!("expected 401 HTTP error, got {other:?}"),
        }

        // Wrong session with valid ticket -> 401 (ticket must stay bound to host_id + session_id).
        let wrong_sid_url = format!(
            "ws://127.0.0.1:{local_port}/api/ssh-proxy/host-mini/api/terminal/sessions/other-sess/ws?ticket={ws_ticket}"
        );
        let wrong_sid_err = tokio_tungstenite::connect_async(&wrong_sid_url)
            .await
            .expect_err("ticket bound to sess-42 must not work for other-sess");
        match wrong_sid_err {
            tokio_tungstenite::tungstenite::Error::Http(resp) => {
                assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
            }
            other => panic!("expected 401 HTTP error, got {other:?}"),
        }

        // Authenticated WS via single-use `?ticket=<ws_ticket>` relays Text & Binary bidirectionally!
        let ok_ws_url = format!(
            "ws://127.0.0.1:{local_port}/api/ssh-proxy/host-mini/api/terminal/sessions/sess-42/ws?ticket={ws_ticket}"
        );
        let (mut ws_stream, _) = tokio_tungstenite::connect_async(&ok_ws_url)
            .await
            .expect("authenticated SSH proxy WS must connect via single-use ticket");

        let first = ws_stream.next().await.unwrap().unwrap();
        assert_eq!(first, TungWsMessage::Text("hello:sess-42".into()));

        ws_stream
            .send(TungWsMessage::Text("ping-text".into()))
            .await
            .unwrap();
        let echo_text = ws_stream.next().await.unwrap().unwrap();
        assert_eq!(echo_text, TungWsMessage::Text("echo:ping-text".into()));

        ws_stream
            .send(TungWsMessage::Binary(vec![10, 20, 30]))
            .await
            .unwrap();
        let echo_bin = ws_stream.next().await.unwrap().unwrap();
        assert_eq!(
            echo_bin,
            TungWsMessage::Binary(vec![b'b', b'i', b'n', b':', 10, 20, 30])
        );

        let _ = ws_stream.close(None).await;

        // Replaying the same single-use ticket must be rejected (401)!
        let replay_err = tokio_tungstenite::connect_async(&ok_ws_url)
            .await
            .expect_err("replayed single-use WS ticket must be rejected");
        match replay_err {
            tokio_tungstenite::tungstenite::Error::Http(resp) => {
                assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
            }
            other => panic!("expected 401 HTTP error on ticket replay, got {other:?}"),
        }

        local_srv.abort();
        upstream_task.abort();
        mgr.disconnect_sync();
            });
        });
    }
}
