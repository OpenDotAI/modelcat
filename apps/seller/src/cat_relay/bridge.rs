use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio_tungstenite::{
    connect_async,
    tungstenite::{
        client::IntoClientRequest,
        http::{HeaderValue, StatusCode},
        Error as WsError, Message,
    },
    MaybeTlsStream, WebSocketStream,
};

use super::regions::build_tunnel_ws_url;
use super::{
    BridgeConfig, CAT_CONNECT_TIMEOUT, HALF_CLOSE_DRAIN_TIMEOUT, HEAD_READ_TIMEOUT,
    MAX_HEAD_BYTES, MODELCAT_USER_AGENT,
};

pub(super) async fn run_bridge_listener(
    listener: TcpListener,
    cfg: Arc<BridgeConfig>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    loop {
        tokio::select! {
            changed = shutdown_rx.changed() => {
                if changed.is_err() || *shutdown_rx.borrow() {
                    break;
                }
            }
            accepted = listener.accept() => {
                let (socket, _) = match accepted {
                    Ok(pair) => pair,
                    Err(err) => {
                        tracing::warn!(error = %err, "cat relay bridge accept failed; backing off");
                        tokio::select! {
                            _ = tokio::time::sleep(Duration::from_millis(50)) => continue,
                            changed = shutdown_rx.changed() => {
                                if changed.is_err() || *shutdown_rx.borrow() {
                                    break;
                                }
                                continue;
                            }
                        }
                    }
                };
                let _ = socket.set_nodelay(true);
                let conn_cfg = Arc::clone(&cfg);
                let conn_shutdown = shutdown_rx.clone();
                tokio::spawn(async move {
                    handle_client_connection(socket, conn_cfg, conn_shutdown).await;
                });
            }
        }
    }
}

enum ParsedProxyRequest {
    Connect {
        target: String,
        remainder: Vec<u8>,
    },
    PlainHttp {
        target: String,
        rewritten_head: Vec<u8>,
        remainder: Vec<u8>,
    },
}

enum TunnelDialError {
    Unauthorized,
    Forbidden,
    RegionUnavailable,
    BadGateway(String),
}

async fn handle_client_connection(
    mut stream: TcpStream,
    cfg: Arc<BridgeConfig>,
    shutdown_rx: watch::Receiver<bool>,
) {
    let head = match read_http_head(&mut stream).await {
        Ok(head) => head,
        Err(msg) => {
            let _ = write_http_error(&mut stream, 400, "Bad Request", "bad_request", &msg).await;
            return;
        }
    };

    let parsed = match parse_proxy_request(&head.head_bytes, head.remainder) {
        Ok(p) => p,
        Err(msg) => {
            let _ = write_http_error(&mut stream, 400, "Bad Request", "bad_request", &msg).await;
            return;
        }
    };

    match parsed {
        ParsedProxyRequest::Connect { target, remainder } => {
            match dial_cat_tunnel(&cfg, &target).await {
                Ok(ws) => {
                    if stream
                        .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                        .await
                        .is_err()
                    {
                        return;
                    }
                    let _ = stream.flush().await;
                    let initial = (!remainder.is_empty()).then_some(remainder);
                    pump_tcp_ws(stream, ws, initial, shutdown_rx).await;
                }
                Err(err) => {
                    write_dial_error(&mut stream, err).await;
                }
            }
        }
        ParsedProxyRequest::PlainHttp {
            target,
            mut rewritten_head,
            remainder,
        } => match dial_cat_tunnel(&cfg, &target).await {
            Ok(ws) => {
                rewritten_head.extend_from_slice(&remainder);
                pump_tcp_ws(stream, ws, Some(rewritten_head), shutdown_rx).await;
            }
            Err(err) => {
                write_dial_error(&mut stream, err).await;
            }
        },
    }
}

struct ReadHead {
    head_bytes: Vec<u8>,
    remainder: Vec<u8>,
}

async fn read_http_head(stream: &mut TcpStream) -> Result<ReadHead, String> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 2048];
    let read_fut = async {
        loop {
            let n = stream
                .read(&mut chunk)
                .await
                .map_err(|e| format!("failed reading proxy request: {e}"))?;
            if n == 0 {
                return Err("client closed before completing HTTP headers".into());
            }
            buf.extend_from_slice(&chunk[..n]);
            if let Some(pos) = find_header_end(&buf) {
                let remainder = buf.split_off(pos + 4);
                return Ok(ReadHead {
                    head_bytes: buf,
                    remainder,
                });
            }
            if buf.len() > MAX_HEAD_BYTES {
                return Err("HTTP proxy request headers exceed limit".into());
            }
        }
    };
    tokio::time::timeout(HEAD_READ_TIMEOUT, read_fut)
        .await
        .map_err(|_| "timed out reading HTTP proxy request headers".to_string())?
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn validate_authority_target(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 512
        || trimmed.bytes().any(|b| b <= 0x20 || b >= 0x7f)
    {
        return Err("invalid CONNECT target".into());
    }
    let (host, port_str) = if let Some(rest) = trimmed.strip_prefix('[') {
        let Some((ipv6, after)) = rest.split_once(']') else {
            return Err("malformed IPv6 CONNECT target".into());
        };
        let Some(port_s) = after.strip_prefix(':') else {
            return Err("CONNECT target missing port".into());
        };
        if ipv6.is_empty() {
            return Err("CONNECT target missing host".into());
        }
        (format!("[{ipv6}]"), port_s)
    } else {
        let Some((h, p)) = trimmed.rsplit_once(':') else {
            return Err("CONNECT target must be host:port".into());
        };
        if h.is_empty() || h.contains('/') || h.contains('@') {
            return Err("invalid CONNECT host".into());
        }
        (h.to_owned(), p)
    };
    let port: u16 = port_str
        .parse()
        .map_err(|_| "invalid CONNECT port".to_string())?;
    if port == 0 {
        return Err("CONNECT port must be non-zero".into());
    }
    Ok(format!("{host}:{port}"))
}

fn parse_proxy_request(head_bytes: &[u8], remainder: Vec<u8>) -> Result<ParsedProxyRequest, String> {
    let head_str = std::str::from_utf8(head_bytes)
        .map_err(|_| "proxy request headers are not valid UTF-8".to_string())?;
    let mut lines = head_str.split("\r\n");
    let request_line = lines
        .next()
        .ok_or_else(|| "empty proxy request".to_string())?;
    let mut parts = request_line.split_whitespace();
    let method = parts
        .next()
        .ok_or_else(|| "missing HTTP method".to_string())?;
    let uri_str = parts
        .next()
        .ok_or_else(|| "missing HTTP request target".to_string())?;
    let version = parts
        .next()
        .ok_or_else(|| "missing HTTP version".to_string())?;
    if parts.next().is_some() || !version.starts_with("HTTP/1.") {
        return Err("unsupported HTTP request line".into());
    }

    if method.eq_ignore_ascii_case("CONNECT") {
        let target = validate_authority_target(uri_str)?;
        return Ok(ParsedProxyRequest::Connect { target, remainder });
    }

    // Plain-HTTP forward proxy request (absolute-form URI: `http://host[:port]/path`).
    let url = reqwest::Url::parse(uri_str)
        .map_err(|_| "plain proxy request requires an absolute http:// URI".to_string())?;
    if url.scheme() != "http" {
        return Err("unsupported proxy request scheme".into());
    }
    let host = url
        .host_str()
        .ok_or_else(|| "proxy request URI missing host".to_string())?;
    let port = url.port().unwrap_or(80);
    let target = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    };
    let path_and_query = match url.query() {
        Some(q) => format!("{}?{q}", url.path()),
        None => url.path().to_owned(),
    };

    let mut rewritten = String::with_capacity(head_str.len() + 32);
    rewritten.push_str(method);
    rewritten.push(' ');
    rewritten.push_str(&path_and_query);
    rewritten.push(' ');
    rewritten.push_str(version);
    rewritten.push_str("\r\n");

    let mut has_host = false;
    for line in lines {
        if line.is_empty() {
            break;
        }
        let Some((name, _)) = line.split_once(':') else {
            continue;
        };
        let lower = name.trim().to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "proxy-connection" | "connection" | "proxy-authorization"
        ) {
            continue;
        }
        if lower == "host" {
            has_host = true;
        }
        rewritten.push_str(line);
        rewritten.push_str("\r\n");
    }
    if !has_host {
        if port == 80 {
            rewritten.push_str(&format!("Host: {host}\r\n"));
        } else {
            rewritten.push_str(&format!("Host: {target}\r\n"));
        }
    }
    rewritten.push_str("Connection: close\r\n\r\n");

    Ok(ParsedProxyRequest::PlainHttp {
        target,
        rewritten_head: rewritten.into_bytes(),
        remainder,
    })
}

async fn dial_cat_tunnel(
    cfg: &BridgeConfig,
    target: &str,
) -> Result<WebSocketStream<MaybeTlsStream<TcpStream>>, TunnelDialError> {
    let ws_url = build_tunnel_ws_url(
        &cfg.gateway_url,
        target,
        cfg.account_slot.as_deref(),
        cfg.region.as_deref(),
    )
    .map_err(TunnelDialError::BadGateway)?;

    let mut request = ws_url
        .as_str()
        .into_client_request()
        .map_err(|e| TunnelDialError::BadGateway(format!("invalid tunnel WS request: {e}")))?;
    let auth_header = HeaderValue::from_str(&format!("Bearer {}", cfg.token))
        .map_err(|_| TunnelDialError::Unauthorized)?;
    request.headers_mut().insert("authorization", auth_header);
    request
        .headers_mut()
        .insert("user-agent", HeaderValue::from_static(MODELCAT_USER_AGENT));

    // Direct TCP/TLS dial via tokio-tungstenite: never reads HTTP_PROXY/HTTPS_PROXY
    // and never recursively proxies through this local bridge.
    let connect_result = tokio::time::timeout(CAT_CONNECT_TIMEOUT, connect_async(request)).await;
    match connect_result {
        Ok(Ok((ws, _resp))) => Ok(ws),
        Ok(Err(WsError::Http(resp))) => match resp.status() {
            StatusCode::UNAUTHORIZED => Err(TunnelDialError::Unauthorized),
            StatusCode::FORBIDDEN => Err(TunnelDialError::Forbidden),
            StatusCode::SERVICE_UNAVAILABLE => Err(TunnelDialError::RegionUnavailable),
            status => Err(TunnelDialError::BadGateway(format!(
                "CAT relay rejected tunnel with HTTP {}",
                status.as_u16()
            ))),
        },
        Ok(Err(err)) => Err(TunnelDialError::BadGateway(format!(
            "CAT relay connection failed: {err}"
        ))),
        Err(_) => Err(TunnelDialError::BadGateway(
            "CAT relay connection timed out".into(),
        )),
    }
}

async fn write_dial_error(stream: &mut TcpStream, err: TunnelDialError) {
    match err {
        TunnelDialError::Unauthorized => {
            let _ = write_http_error(
                stream,
                403,
                "Forbidden",
                "unauthorized",
                "CAT relay authentication failed (401)",
            )
            .await;
        }
        TunnelDialError::Forbidden => {
            let _ = write_http_error(
                stream,
                403,
                "Forbidden",
                "forbidden",
                "CAT relay rejected target domain or port (403)",
            )
            .await;
        }
        TunnelDialError::RegionUnavailable => {
            let _ = write_http_error(
                stream,
                503,
                "Service Unavailable",
                "region_unavailable",
                "CAT relay requested egress region is unavailable (503)",
            )
            .await;
        }
        TunnelDialError::BadGateway(detail) => {
            let _ =
                write_http_error(stream, 502, "Bad Gateway", "bad_gateway", &detail).await;
        }
    }
}

async fn write_http_error(
    stream: &mut TcpStream,
    code: u16,
    reason: &str,
    error_tag: &str,
    body: &str,
) -> std::io::Result<()> {
    let resp = format!(
        "HTTP/1.1 {code} {reason}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nX-Cat-Relay-Error: {error_tag}\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(resp.as_bytes()).await?;
    stream.flush().await?;
    let _ = stream.shutdown().await;
    Ok(())
}

async fn pump_tcp_ws(
    mut tcp: TcpStream,
    ws: WebSocketStream<MaybeTlsStream<TcpStream>>,
    initial_client_bytes: Option<Vec<u8>>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let (mut ws_sink, mut ws_stream) = ws.split();
    if let Some(initial) = initial_client_bytes {
        if !initial.is_empty() && ws_sink.send(Message::Binary(initial)).await.is_err() {
            let _ = tcp.shutdown().await;
            return;
        }
    }

    let (mut tcp_read, mut tcp_write) = tcp.split();
    let mut buf = vec![0u8; 32 * 1024];
    let mut tcp_eof = false;
    let drain_sleep = tokio::time::sleep(Duration::from_secs(3600));
    tokio::pin!(drain_sleep);

    loop {
        tokio::select! {
            changed = shutdown_rx.changed() => {
                if changed.is_err() || *shutdown_rx.borrow() {
                    let _ = ws_sink.send(Message::Close(None)).await;
                    let _ = tcp_write.shutdown().await;
                    break;
                }
            }
            _ = &mut drain_sleep, if tcp_eof => {
                let _ = ws_sink.send(Message::Close(None)).await;
                let _ = tcp_write.shutdown().await;
                break;
            }
            read_res = tcp_read.read(&mut buf), if !tcp_eof => {
                match read_res {
                    Ok(0) => {
                        tcp_eof = true;
                        drain_sleep.as_mut().reset(tokio::time::Instant::now() + HALF_CLOSE_DRAIN_TIMEOUT);
                    }
                    Ok(n) => {
                        if ws_sink.send(Message::Binary(buf[..n].to_vec())).await.is_err() {
                            let _ = tcp_write.shutdown().await;
                            break;
                        }
                    }
                    Err(_) => {
                        let _ = ws_sink.send(Message::Close(None)).await;
                        let _ = tcp_write.shutdown().await;
                        break;
                    }
                }
            }
            ws_msg = ws_stream.next() => {
                match ws_msg {
                    Some(Ok(Message::Binary(data))) => {
                        if !data.is_empty() && tcp_write.write_all(&data).await.is_err() {
                            let _ = ws_sink.send(Message::Close(None)).await;
                            break;
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        if ws_sink.send(Message::Pong(payload)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Pong(_))) | Some(Ok(Message::Frame(_))) => {}
                    Some(Ok(Message::Text(_))) => {}
                    Some(Ok(Message::Close(_))) | None => {
                        let _ = tcp_write.shutdown().await;
                        break;
                    }
                    Some(Err(_)) => {
                        let _ = tcp_write.shutdown().await;
                        break;
                    }
                }
            }
        }
    }
}
