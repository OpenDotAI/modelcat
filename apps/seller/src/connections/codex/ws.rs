// ============================================================================
// Codex WebSocket Upstream (`responses_websockets=2026-02-06`) + HTTP Fallback
// ============================================================================

use std::{sync::Arc, time::Duration};

use anyhow::{Context, Result};
use axum::{body::Bytes, http::HeaderValue};
use futures_util::StreamExt;
use reqwest::Url;
use serde_json::{json, Value};

use crate::{connection_pool::ConnectionPool, state::now};

use super::quota::{parse_codex_quota_header_pairs, parse_codex_rate_limits_event};

pub(crate) const RESPONSES_WS_BETA: &str = "responses_websockets=2026-02-06";
const WS_DIAL_TIMEOUT: Duration = Duration::from_secs(15);
const WS_FIRST_FRAME_TIMEOUT: Duration = Duration::from_secs(60);
const WS_PRELUDE_MAX_FRAMES: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WsFallback {
    NotEligible,
    UnsupportedProxy,
    HandshakeFailed(String),
    ClosedBeforeReply(Option<u16>),
    ServerErrorBeforeReply(String),
    PostSendError(String),
}

impl WsFallback {
    /// Returns true ONLY when the upstream server has definitely not accepted/billed
    /// the turn, so falling back to HTTP SSE cannot double-submit a paid request.
    pub(crate) fn should_fallback_to_http(&self) -> bool {
        matches!(
            self,
            Self::NotEligible
                | Self::UnsupportedProxy
                | Self::HandshakeFailed(_)
                | Self::ClosedBeforeReply(Some(1009))
                | Self::ServerErrorBeforeReply(_)
        )
    }

    pub(crate) fn error_message(&self) -> String {
        match self {
            Self::NotEligible => "Codex WS not eligible".into(),
            Self::UnsupportedProxy => "Codex WS proxy unsupported".into(),
            Self::HandshakeFailed(msg) => format!("Codex WS handshake failed: {msg}"),
            Self::ClosedBeforeReply(Some(code)) => {
                format!("Codex WS closed before reply (code {code})")
            }
            Self::ClosedBeforeReply(None) => {
                "Codex WS closed unexpectedly after request submission".into()
            }
            Self::ServerErrorBeforeReply(msg) => format!("Codex WS error: {msg}"),
            Self::PostSendError(msg) => format!("Codex WS failed after request submission: {msg}"),
        }
    }
}

pub(super) fn percent_decode_str(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn extract_ws_error_detail(raw: &str) -> String {
    if let Ok(v) = serde_json::from_str::<Value>(raw) {
        for ptr in [
            "/response/error/message",
            "/error/message",
            "/message",
            "/response/error",
            "/error",
        ] {
            if let Some(s) = v
                .pointer(ptr)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return s.to_owned();
            }
        }
    }
    let trimmed = raw.trim();
    if trimmed.len() > 240 {
        format!("{}...", &trimmed[..240])
    } else {
        trimmed.to_owned()
    }
}

pub(crate) fn build_ws_create_frame(body: &Value) -> Result<String> {
    let obj = body
        .as_object()
        .context("Codex WS request body must be a JSON object")?;
    let mut frame = serde_json::Map::with_capacity(obj.len() + 1);
    frame.insert("type".into(), json!("response.create"));
    for (k, v) in obj {
        if k == "stream" || k == "type" {
            continue;
        }
        frame.insert(k.clone(), v.clone());
    }
    Ok(serde_json::to_string(&Value::Object(frame))?)
}

pub(crate) fn ws_frame_to_sse(raw: &str) -> Option<(Option<String>, Vec<u8>)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let kind = serde_json::from_str::<Value>(trimmed)
        .ok()
        .and_then(|v| v.get("type").and_then(Value::as_str).map(str::to_owned))
        .filter(|s| !s.is_empty());
    let sse = match &kind {
        Some(event) => format!("event: {event}\ndata: {trimmed}\n\n").into_bytes(),
        None => format!("data: {trimmed}\n\n").into_bytes(),
    };
    Some((kind, sse))
}

fn is_success_terminal_ws_event(kind: Option<&str>) -> bool {
    matches!(kind, Some("response.completed" | "response.incomplete"))
}

fn is_error_ws_event(kind: Option<&str>) -> bool {
    matches!(kind, Some("response.failed" | "error"))
}

fn ws_url_for_http_endpoint(endpoint: &Url, has_proxy: bool) -> Option<Url> {
    let mut ws = endpoint.clone();
    match endpoint.scheme() {
        "https" => {
            ws.set_scheme("wss").ok()?;
            Some(ws)
        }
        "http" if !has_proxy && crate::net_policy::is_loopback_target(endpoint.as_str()) => {
            ws.set_scheme("ws").ok()?;
            Some(ws)
        }
        _ => None,
    }
}

async fn establish_http_connect_tunnel(
    proxy_url: &Url,
    target_host: &str,
    target_port: u16,
) -> std::result::Result<tokio::net::TcpStream, WsFallback> {
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let proxy_host = proxy_url
        .host_str()
        .map(|h| h.trim_matches(['[', ']']))
        .filter(|h| !h.is_empty())
        .ok_or_else(|| WsFallback::HandshakeFailed("proxy URL missing host".into()))?;
    let proxy_port = proxy_url.port_or_known_default().unwrap_or(80);
    let mut stream = tokio::time::timeout(
        WS_DIAL_TIMEOUT,
        tokio::net::TcpStream::connect((proxy_host, proxy_port)),
    )
    .await
    .map_err(|_| WsFallback::HandshakeFailed("proxy connect timed out".into()))?
    .map_err(|e| WsFallback::HandshakeFailed(format!("proxy connect failed: {e}")))?;
    let _ = stream.set_nodelay(true);

    let bare_target = target_host.trim_matches(['[', ']']);
    let authority = if bare_target.contains(':') {
        format!("[{bare_target}]:{target_port}")
    } else {
        format!("{bare_target}:{target_port}")
    };

    let mut req = format!("CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\n");
    if !proxy_url.username().is_empty() || proxy_url.password().is_some() {
        let user = percent_decode_str(proxy_url.username());
        let pass = percent_decode_str(proxy_url.password().unwrap_or_default());
        let cred = B64.encode(format!("{user}:{pass}"));
        req.push_str(&format!("Proxy-Authorization: Basic {cred}\r\n"));
    }
    req.push_str("\r\n");

    tokio::time::timeout(WS_DIAL_TIMEOUT, stream.write_all(req.as_bytes()))
        .await
        .map_err(|_| WsFallback::HandshakeFailed("proxy CONNECT write timed out".into()))?
        .map_err(|e| WsFallback::HandshakeFailed(format!("proxy CONNECT write failed: {e}")))?;

    let mut head = Vec::with_capacity(512);
    let mut byte = [0u8; 1];
    let read_res = tokio::time::timeout(WS_DIAL_TIMEOUT, async {
        while head.len() < 8192 {
            let n = stream.read(&mut byte).await?;
            if n == 0 {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::UnexpectedEof,
                    "proxy closed during CONNECT",
                ));
            }
            head.push(byte[0]);
            if head.ends_with(b"\r\n\r\n") {
                return Ok(());
            }
        }
        Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "proxy CONNECT response too large",
        ))
    })
    .await
    .map_err(|_| WsFallback::HandshakeFailed("proxy CONNECT response timed out".into()))?
    .map_err(|e| WsFallback::HandshakeFailed(format!("proxy CONNECT read failed: {e}")));
    read_res?;

    let head_str = String::from_utf8_lossy(&head);
    let status_line = head_str.lines().next().unwrap_or_default();
    let code = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(0);
    if code != 200 {
        return Err(WsFallback::HandshakeFailed(format!(
            "proxy CONNECT returned HTTP {code}"
        )));
    }
    Ok(stream)
}

async fn dial_ws_with_proxy(
    ws_url: &Url,
    request: tokio_tungstenite::tungstenite::http::Request<()>,
    resolved_proxy: Option<&str>,
) -> std::result::Result<
    (
        tokio_tungstenite::WebSocketStream<
            tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
        >,
        tokio_tungstenite::tungstenite::handshake::client::Response,
    ),
    WsFallback,
> {
    if let Some(proxy_raw) = resolved_proxy.map(str::trim).filter(|s| !s.is_empty()) {
        // Strict anti-leak: NEVER connect directly when a proxy is configured.
        // HTTP proxies (including local CAT relay CONNECT bridges) tunnel WS via CONNECT + TLS.
        // SOCKS5 / other schemes fall back cleanly to the proxy-bound reqwest HTTP SSE path.
        let proxy_url = Url::parse(proxy_raw).map_err(|_| WsFallback::UnsupportedProxy)?;
        if proxy_url.scheme() != "http" {
            return Err(WsFallback::UnsupportedProxy);
        }
        let target_host = ws_url
            .host_str()
            .ok_or_else(|| WsFallback::HandshakeFailed("WS URL missing host".into()))?;
        let target_port = ws_url
            .port_or_known_default()
            .unwrap_or(if ws_url.scheme() == "wss" { 443 } else { 80 });
        let tcp = establish_http_connect_tunnel(&proxy_url, target_host, target_port).await?;
        let (ws, resp) = tokio::time::timeout(
            WS_DIAL_TIMEOUT,
            tokio_tungstenite::client_async_tls_with_config(request, tcp, None, None),
        )
        .await
        .map_err(|_| WsFallback::HandshakeFailed("WS TLS handshake timed out".into()))?
        .map_err(|e| WsFallback::HandshakeFailed(format!("{e}")))?;
        return Ok((ws, resp));
    }

    let (ws, resp) =
        tokio::time::timeout(WS_DIAL_TIMEOUT, tokio_tungstenite::connect_async(request))
            .await
            .map_err(|_| WsFallback::HandshakeFailed("WS connect timed out".into()))?
            .map_err(|e| WsFallback::HandshakeFailed(format!("{e}")))?;
    Ok((ws, resp))
}

/// Attempt to stream a Codex Responses turn over OpenAI's WebSocket Responses API
/// (`OpenAI-Beta: responses_websockets=2026-02-06`), translating incoming WS JSON event
/// frames into standard SSE (`event: <type>\ndata: <json>\n\n`) chunks.
///
/// If the handshake fails, the proxy scheme is unsupported (e.g. SOCKS5), or the socket
/// closes/errors before emitting any real response event (including close `1009`), returns
/// `Err(WsFallback)` so the caller can seamlessly fall back to HTTP SSE.
#[allow(dead_code)]
pub(crate) async fn open_ws_sse_stream(
    endpoint: &Url,
    token: &str,
    account_id: Option<&str>,
    body: &Value,
    resolved_proxy: Option<&str>,
) -> std::result::Result<
    tokio::sync::mpsc::Receiver<std::result::Result<Bytes, std::io::Error>>,
    WsFallback,
> {
    open_ws_sse_stream_with_observer(endpoint, token, account_id, body, resolved_proxy, None).await
}

pub(crate) async fn open_ws_sse_stream_with_observer(
    endpoint: &Url,
    token: &str,
    account_id: Option<&str>,
    body: &Value,
    resolved_proxy: Option<&str>,
    quota_observer: Option<(Arc<ConnectionPool>, String)>,
) -> std::result::Result<
    tokio::sync::mpsc::Receiver<std::result::Result<Bytes, std::io::Error>>,
    WsFallback,
> {
    use futures_util::SinkExt;
    use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message};

    let has_proxy = resolved_proxy.is_some_and(|s| !s.trim().is_empty());
    let ws_url = ws_url_for_http_endpoint(endpoint, has_proxy).ok_or(WsFallback::NotEligible)?;

    let mut request = ws_url
        .as_str()
        .into_client_request()
        .map_err(|e| WsFallback::HandshakeFailed(format!("invalid WS request: {e}")))?;
    let auth_header = HeaderValue::from_str(&format!("Bearer {token}"))
        .map_err(|_| WsFallback::HandshakeFailed("invalid bearer token header".into()))?;
    request.headers_mut().insert("authorization", auth_header);
    let effective_account_id = account_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| asale_client_core::executor::chatgpt_account_id(token));
    if let Some(acct) = effective_account_id.as_deref() {
        if let Ok(val) = HeaderValue::from_str(acct) {
            request.headers_mut().insert("chatgpt-account-id", val);
        }
    }
    if let Ok(ua) = HeaderValue::from_str(&asale_client_core::executor::codex_user_agent()) {
        request.headers_mut().insert("user-agent", ua);
    }
    request
        .headers_mut()
        .insert("openai-beta", HeaderValue::from_static(RESPONSES_WS_BETA));

    let create_frame =
        build_ws_create_frame(body).map_err(|e| WsFallback::HandshakeFailed(e.to_string()))?;

    let (mut ws, handshake_resp) = dial_ws_with_proxy(&ws_url, request, resolved_proxy).await?;

    if let Some((pool, conn_id)) = quota_observer.as_ref() {
        if let Some(snap) = parse_codex_quota_header_pairs(
            handshake_resp
                .headers()
                .iter()
                .filter_map(|(k, v)| v.to_str().ok().map(|s| (k.as_str(), s))),
            now(),
        ) {
            pool.update_codex_quota(conn_id, snap);
        }
    }

    if let Err(err) = tokio::time::timeout(WS_DIAL_TIMEOUT, ws.send(Message::Text(create_frame)))
        .await
        .map_err(|_| WsFallback::PostSendError("WS write timed out".into()))?
    {
        return Err(WsFallback::PostSendError(format!("WS send failed: {err}")));
    }

    let mut prelude_chunks: Vec<Bytes> = Vec::new();
    let mut terminal_in_prelude = false;

    for _ in 0..WS_PRELUDE_MAX_FRAMES {
        let next = tokio::time::timeout(WS_FIRST_FRAME_TIMEOUT, ws.next())
            .await
            .map_err(|_| WsFallback::PostSendError("WS first frame timed out".into()))?;
        match next {
            None => return Err(WsFallback::ClosedBeforeReply(None)),
            Some(Err(err)) => return Err(WsFallback::PostSendError(format!("{err}"))),
            Some(Ok(Message::Ping(payload))) => {
                let _ = ws.send(Message::Pong(payload)).await;
            }
            Some(Ok(Message::Pong(_))) => {}
            Some(Ok(Message::Close(frame))) => {
                let code = frame.map(|f| u16::from(f.code));
                return Err(WsFallback::ClosedBeforeReply(code));
            }
            Some(Ok(Message::Frame(_))) => {}
            Some(Ok(Message::Text(text))) => {
                let Some((kind, sse)) = ws_frame_to_sse(&text) else {
                    continue;
                };
                if kind.as_deref() == Some("codex.rate_limits") {
                    if let Some((pool, conn_id)) = quota_observer.as_ref() {
                        if let Some(snap) = parse_codex_rate_limits_event(&text, now()) {
                            pool.update_codex_quota(conn_id, snap);
                        }
                    }
                }
                match kind.as_deref() {
                    Some("codex.rate_limits" | "codex.response.metadata") => {
                        prelude_chunks.push(Bytes::from(sse));
                    }
                    Some("error") => {
                        return Err(WsFallback::ServerErrorBeforeReply(text));
                    }
                    Some("response.failed") => {
                        let _ = ws.close(None).await;
                        return Err(WsFallback::PostSendError(format!(
                            "response.failed: {}",
                            extract_ws_error_detail(&text)
                        )));
                    }
                    _ => {
                        terminal_in_prelude = is_success_terminal_ws_event(kind.as_deref());
                        prelude_chunks.push(Bytes::from(sse));
                        break;
                    }
                }
            }
            Some(Ok(Message::Binary(bin))) => {
                let Ok(text) = String::from_utf8(bin) else {
                    continue;
                };
                let Some((kind, sse)) = ws_frame_to_sse(&text) else {
                    continue;
                };
                if kind.as_deref() == Some("codex.rate_limits") {
                    if let Some((pool, conn_id)) = quota_observer.as_ref() {
                        if let Some(snap) = parse_codex_rate_limits_event(&text, now()) {
                            pool.update_codex_quota(conn_id, snap);
                        }
                    }
                }
                match kind.as_deref() {
                    Some("codex.rate_limits" | "codex.response.metadata") => {
                        prelude_chunks.push(Bytes::from(sse));
                    }
                    Some("error") => {
                        return Err(WsFallback::ServerErrorBeforeReply(text));
                    }
                    Some("response.failed") => {
                        let _ = ws.close(None).await;
                        return Err(WsFallback::PostSendError(format!(
                            "response.failed: {}",
                            extract_ws_error_detail(&text)
                        )));
                    }
                    _ => {
                        terminal_in_prelude = is_success_terminal_ws_event(kind.as_deref());
                        prelude_chunks.push(Bytes::from(sse));
                        break;
                    }
                }
            }
        }
    }

    if prelude_chunks.is_empty() {
        return Err(WsFallback::ClosedBeforeReply(None));
    }

    let (tx, rx) = tokio::sync::mpsc::channel::<std::result::Result<Bytes, std::io::Error>>(32);
    tokio::spawn(async move {
        for chunk in prelude_chunks {
            if tx.send(Ok(chunk)).await.is_err() {
                let _ = ws.close(None).await;
                return;
            }
        }
        if terminal_in_prelude {
            let _ = ws.close(None).await;
            return;
        }
        loop {
            let item = tokio::select! {
                biased;
                _ = tx.closed() => {
                    let _ = ws.close(None).await;
                    return;
                }
                next = ws.next() => next,
            };
            let Some(item) = item else {
                let _ = tx
                    .send(Err(std::io::Error::new(
                        std::io::ErrorKind::UnexpectedEof,
                        "codex ws closed before response.completed",
                    )))
                    .await;
                return;
            };
            match item {
                Ok(Message::Ping(payload)) => {
                    let _ = ws.send(Message::Pong(payload)).await;
                }
                Ok(Message::Pong(_) | Message::Frame(_)) => {}
                Ok(Message::Close(frame)) => {
                    let detail = frame
                        .map(|f| format!("code {}", u16::from(f.code)))
                        .unwrap_or_else(|| "no close frame".into());
                    let _ = tx
                        .send(Err(std::io::Error::new(
                            std::io::ErrorKind::UnexpectedEof,
                            format!("codex ws closed before response.completed ({detail})"),
                        )))
                        .await;
                    return;
                }
                Ok(Message::Text(text)) => {
                    let Some((kind, sse)) = ws_frame_to_sse(&text) else {
                        continue;
                    };
                    if kind.as_deref() == Some("codex.rate_limits") {
                        if let Some((pool, conn_id)) = quota_observer.as_ref() {
                            if let Some(snap) = parse_codex_rate_limits_event(&text, now()) {
                                pool.update_codex_quota(conn_id, snap);
                            }
                        }
                    }
                    if is_error_ws_event(kind.as_deref()) {
                        let label = kind.as_deref().unwrap_or("error");
                        let _ = tx
                            .send(Err(std::io::Error::other(format!(
                                "codex ws {label}: {}",
                                extract_ws_error_detail(&text)
                            ))))
                            .await;
                        let _ = ws.close(None).await;
                        return;
                    }
                    let terminal = is_success_terminal_ws_event(kind.as_deref());
                    if tx.send(Ok(Bytes::from(sse))).await.is_err() {
                        let _ = ws.close(None).await;
                        return;
                    }
                    if terminal {
                        let _ = ws.close(None).await;
                        return;
                    }
                }
                Ok(Message::Binary(bin)) => {
                    let Ok(text) = String::from_utf8(bin) else {
                        continue;
                    };
                    let Some((kind, sse)) = ws_frame_to_sse(&text) else {
                        continue;
                    };
                    if kind.as_deref() == Some("codex.rate_limits") {
                        if let Some((pool, conn_id)) = quota_observer.as_ref() {
                            if let Some(snap) = parse_codex_rate_limits_event(&text, now()) {
                                pool.update_codex_quota(conn_id, snap);
                            }
                        }
                    }
                    if is_error_ws_event(kind.as_deref()) {
                        let label = kind.as_deref().unwrap_or("error");
                        let _ = tx
                            .send(Err(std::io::Error::other(format!(
                                "codex ws {label}: {}",
                                extract_ws_error_detail(&text)
                            ))))
                            .await;
                        let _ = ws.close(None).await;
                        return;
                    }
                    let terminal = is_success_terminal_ws_event(kind.as_deref());
                    if tx.send(Ok(Bytes::from(sse))).await.is_err() {
                        let _ = ws.close(None).await;
                        return;
                    }
                    if terminal {
                        let _ = ws.close(None).await;
                        return;
                    }
                }
                Err(err) => {
                    let _ = tx
                        .send(Err(std::io::Error::other(format!("codex ws stream: {err}"))))
                        .await;
                    return;
                }
            }
        }
    });

    Ok(rx)
}
