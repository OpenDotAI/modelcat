//! Async loopback WebSocket client for ModelCat terminal sessions.
//!
//! Connects to `ws://127.0.0.1:<port>/api/terminal/sessions/{id}/ws` with
//! `Authorization: Bearer <token>` (falling back to single-use ticket auth if needed),
//! streams binary PTY data & JSON control frames, sends input/resize messages, and
//! reconnects automatically with bounded exponential backoff.

use crate::native_terminal::validate_loopback_control_url;
use futures_util::{SinkExt, StreamExt};
use serde_json::json;
use std::time::Duration;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::{
    client::IntoClientRequest,
    http::{header::AUTHORIZATION, HeaderValue},
    Message as WsMessage,
};

#[derive(Debug, Clone)]
pub enum WsOutbound {
    Input(Vec<u8>),
    Resize { cols: u16, rows: u16, redraw: bool },
    Shutdown,
}

#[derive(Debug, Clone)]
pub enum WsInbound {
    Connected,
    Disconnected,
    Ready { expects_replay_done: bool },
    Reset { expects_replay_done: bool },
    ReplayDone,
    Output(Vec<u8>),
    Exit(Option<i32>),
    Error(String),
}

#[derive(Debug, Clone)]
pub struct WsClientConfig {
    pub base_url: String,
    pub token: String,
    pub session_id: String,
    pub initial_cols: u16,
    pub initial_rows: u16,
}

/// Build the WebSocket URL for a validated loopback HTTP/WS control base URL.
pub fn build_terminal_ws_url(
    base_url: &str,
    session_id: &str,
    ticket: Option<&str>,
) -> Result<String, String> {
    let normalized = validate_loopback_control_url(base_url)?;
    let ws_origin = if let Some(rest) = normalized.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = normalized.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        normalized
    };
    let encoded_id = url_encode_path_segment(session_id);
    let mut url = format!("{ws_origin}/api/terminal/sessions/{encoded_id}/ws");
    if let Some(t) = ticket.filter(|s| !s.is_empty()) {
        url.push_str("?ticket=");
        url.push_str(&url_encode_path_segment(t));
    }
    Ok(url)
}

fn url_encode_path_segment(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

async fn fetch_ws_ticket(base_url: &str, token: &str, session_id: &str) -> Option<String> {
    let normalized = validate_loopback_control_url(base_url).ok()?;
    let http_origin = if let Some(rest) = normalized.strip_prefix("wss://") {
        format!("https://{rest}")
    } else if let Some(rest) = normalized.strip_prefix("ws://") {
        format!("http://{rest}")
    } else {
        normalized
    };
    let client = reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(4))
        .build()
        .ok()?;
    let url = format!(
        "{http_origin}/api/terminal/sessions/{}/ticket",
        url_encode_path_segment(session_id)
    );
    let resp = client.post(url).bearer_auth(token).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body = resp.json::<serde_json::Value>().await.ok()?;
    body.get("ticket")
        .and_then(|v| v.as_str())
        .map(str::to_owned)
}

/// Spawn a background WebSocket client task that streams events to `on_event` and reads
/// outbound commands from the returned unbounded sender.
pub fn spawn_terminal_ws_client<F>(
    config: WsClientConfig,
    on_event: F,
) -> (mpsc::UnboundedSender<WsOutbound>, tokio::task::JoinHandle<()>)
where
    F: Fn(WsInbound) + Send + Sync + 'static,
{
    let (tx, rx) = mpsc::unbounded_channel::<WsOutbound>();
    let handle = tokio::spawn(run_ws_loop(config, rx, on_event));
    (tx, handle)
}

async fn run_ws_loop<F>(
    config: WsClientConfig,
    mut rx: mpsc::UnboundedReceiver<WsOutbound>,
    on_event: F,
) where
    F: Fn(WsInbound) + Send + Sync + 'static,
{
    let mut backoff_ms: u64 = 200;
    let mut last_cols = config.initial_cols.max(2);
    let mut last_rows = config.initial_rows.max(1);
    let mut use_ticket_fallback = false;
    let mut has_connected_once = false;

    loop {
        let ticket = if use_ticket_fallback {
            fetch_ws_ticket(&config.base_url, &config.token, &config.session_id).await
        } else {
            None
        };

        let ws_url = match build_terminal_ws_url(&config.base_url, &config.session_id, ticket.as_deref()) {
            Ok(url) => url,
            Err(err) => {
                on_event(WsInbound::Error(err));
                return;
            }
        };

        let mut req = match ws_url.into_client_request() {
            Ok(r) => r,
            Err(err) => {
                on_event(WsInbound::Error(format!("无效的终端 WS 地址：{err}")));
                return;
            }
        };

        if !config.token.is_empty() && ticket.is_none() {
            if let Ok(val) = HeaderValue::from_str(&format!("Bearer {}", config.token)) {
                req.headers_mut().insert(AUTHORIZATION, val);
            }
        }

        let connect_result = tokio::time::timeout(
            Duration::from_secs(5),
            tokio_tungstenite::connect_async(req),
        )
        .await;

        let (ws_stream, _) = match connect_result {
            Ok(Ok(pair)) => {
                backoff_ms = 200;
                use_ticket_fallback = false;
                pair
            }
            Ok(Err(err)) => {
                // Check for HTTP 404 (session gone) or 401/403 (try ticket fallback once).
                if let tokio_tungstenite::tungstenite::Error::Http(resp) = &err {
                    let status = resp.status().as_u16();
                    if status == 404 {
                        on_event(WsInbound::Exit(None));
                        return;
                    }
                    if (status == 401 || status == 403) && !use_ticket_fallback {
                        use_ticket_fallback = true;
                        continue;
                    }
                }
                tracing::debug!(
                    session_id = %config.session_id,
                    error = %err,
                    "native terminal ws connect failed; retrying"
                );
                if wait_backoff_or_shutdown(&mut rx, &mut last_cols, &mut last_rows, backoff_ms).await {
                    return;
                }
                backoff_ms = (backoff_ms * 2).min(5_000);
                continue;
            }
            Err(_) => {
                if wait_backoff_or_shutdown(&mut rx, &mut last_cols, &mut last_rows, backoff_ms).await {
                    return;
                }
                backoff_ms = (backoff_ms * 2).min(5_000);
                continue;
            }
        };

        if has_connected_once {
            // Only clear the previous screen AFTER the reconnect actually succeeds so
            // transient network drops never blank the user's visible terminal.
            on_event(WsInbound::Reset {
                expects_replay_done: false,
            });
        }
        has_connected_once = true;
        on_event(WsInbound::Connected);
        let (mut sink, mut stream) = ws_stream.split();

        // Send initial resize immediately after connect so the PTY matches the native viewport.
        let init_resize = json!({
            "type": "resize",
            "cols": last_cols,
            "rows": last_rows,
            "redraw": true,
        })
        .to_string();
        let _ = sink.send(WsMessage::Text(init_resize)).await;

        let mut ping_interval = tokio::time::interval(Duration::from_secs(25));
        ping_interval.tick().await; // skip immediate first tick

        let mut shutdown_requested = false;
        let mut session_exited = false;

        loop {
            tokio::select! {
                _ = ping_interval.tick() => {
                    if sink.send(WsMessage::Text(r#"{"type":"ping"}"#.to_string())).await.is_err() {
                        break;
                    }
                }
                outbound = rx.recv() => {
                    match outbound {
                        Some(WsOutbound::Input(bytes)) => {
                            if bytes.is_empty() {
                                continue;
                            }
                            let send_res = match String::from_utf8(bytes) {
                                Ok(text) => {
                                    let msg = json!({ "type": "input", "data": text }).to_string();
                                    sink.send(WsMessage::Text(msg)).await
                                }
                                Err(err) => {
                                    sink.send(WsMessage::Binary(err.into_bytes())).await
                                }
                            };
                            if send_res.is_err() {
                                break;
                            }
                        }
                        Some(WsOutbound::Resize { cols, rows, redraw }) => {
                            last_cols = cols.max(2);
                            last_rows = rows.max(1);
                            let msg = json!({
                                "type": "resize",
                                "cols": last_cols,
                                "rows": last_rows,
                                "redraw": redraw,
                            })
                            .to_string();
                            if sink.send(WsMessage::Text(msg)).await.is_err() {
                                break;
                            }
                        }
                        Some(WsOutbound::Shutdown) | None => {
                            let _ = sink.send(WsMessage::Close(None)).await;
                            shutdown_requested = true;
                            break;
                        }
                    }
                }
                incoming = stream.next() => {
                    match incoming {
                        Some(Ok(WsMessage::Binary(bytes))) => {
                            if !bytes.is_empty() {
                                on_event(WsInbound::Output(bytes));
                            }
                        }
                        Some(Ok(WsMessage::Text(text))) => {
                            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
                                match val.get("type").and_then(|v| v.as_str()) {
                                    Some("ready") => {
                                        let expects_replay_done = val.get("replay_bytes").is_some();
                                        on_event(WsInbound::Ready {
                                            expects_replay_done,
                                        });
                                    }
                                    Some("reset") => {
                                        let expects_replay_done = val.get("replay_bytes").is_some();
                                        on_event(WsInbound::Reset {
                                            expects_replay_done,
                                        });
                                    }
                                    Some("replay_done") => on_event(WsInbound::ReplayDone),
                                    Some("exit") => {
                                        let code = val
                                            .get("code")
                                            .and_then(|v| v.as_i64())
                                            .map(|c| c as i32);
                                        session_exited = true;
                                        on_event(WsInbound::Exit(code));
                                    }
                                    Some("error") => {
                                        let msg = val
                                            .get("message")
                                            .and_then(|v| v.as_str())
                                            .unwrap_or("terminal error")
                                            .to_string();
                                        on_event(WsInbound::Error(msg));
                                    }
                                    _ => {}
                                }
                            }
                        }
                        Some(Ok(WsMessage::Ping(payload))) => {
                            let _ = sink.send(WsMessage::Pong(payload)).await;
                        }
                        Some(Ok(WsMessage::Pong(_))) => {}
                        Some(Ok(WsMessage::Close(_))) | None => break,
                        Some(Ok(WsMessage::Frame(_))) => {}
                        Some(Err(_)) => break,
                    }
                }
            }
        }

        on_event(WsInbound::Disconnected);
        if shutdown_requested || session_exited {
            return;
        }

        // Wait briefly before reconnecting; grid is reset only after reconnect succeeds.
        if wait_backoff_or_shutdown(&mut rx, &mut last_cols, &mut last_rows, backoff_ms).await {
            return;
        }
        backoff_ms = (backoff_ms * 2).min(5_000);
    }
}

async fn wait_backoff_or_shutdown(
    rx: &mut mpsc::UnboundedReceiver<WsOutbound>,
    last_cols: &mut u16,
    last_rows: &mut u16,
    backoff_ms: u64,
) -> bool {
    let sleep = tokio::time::sleep(Duration::from_millis(backoff_ms));
    tokio::pin!(sleep);
    loop {
        tokio::select! {
            _ = &mut sleep => return false,
            msg = rx.recv() => {
                match msg {
                    Some(WsOutbound::Shutdown) | None => return true,
                    Some(WsOutbound::Resize { cols, rows, .. }) => {
                        *last_cols = cols.max(2);
                        *last_rows = rows.max(1);
                    }
                    Some(WsOutbound::Input(_)) => {}
                }
            }
        }
    }
}
