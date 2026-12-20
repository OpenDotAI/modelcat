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

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WsInbound {
    Connected,
    Disconnected,
    Ready {
        cols: Option<u16>,
        rows: Option<u16>,
        expects_replay_done: bool,
    },
    Reset {
        cols: Option<u16>,
        rows: Option<u16>,
        expects_replay_done: bool,
    },
    ReplayDone,
    Output(Vec<u8>),
    Exit(Option<i32>),
    Error(String),
}

fn parse_valid_dim(val: Option<&serde_json::Value>, min: u16, max: u16) -> Option<u16> {
    let raw = val?.as_u64()?;
    let n = u16::try_from(raw).ok()?;
    (n >= min && n <= max).then_some(n)
}

fn parse_frame_dims(val: &serde_json::Value) -> (Option<u16>, Option<u16>) {
    let session = val.get("session");
    let cols = parse_valid_dim(val.get("cols"), 2, 500)
        .or_else(|| parse_valid_dim(session.and_then(|s| s.get("cols")), 2, 500));
    let rows = parse_valid_dim(val.get("rows"), 1, 200)
        .or_else(|| parse_valid_dim(session.and_then(|s| s.get("rows")), 1, 200));
    (cols, rows)
}

/// Parse an incoming JSON control text frame from `/api/terminal/sessions/{id}/ws`.
pub fn parse_ws_text_frame(text: &str) -> Option<WsInbound> {
    let val = serde_json::from_str::<serde_json::Value>(text).ok()?;
    match val.get("type").and_then(|v| v.as_str()) {
        Some("ready") => {
            let (cols, rows) = parse_frame_dims(&val);
            let expects_replay_done = val.get("replay_bytes").is_some();
            Some(WsInbound::Ready {
                cols,
                rows,
                expects_replay_done,
            })
        }
        Some("reset") => {
            let (cols, rows) = parse_frame_dims(&val);
            let expects_replay_done = val.get("replay_bytes").is_some();
            Some(WsInbound::Reset {
                cols,
                rows,
                expects_replay_done,
            })
        }
        Some("replay_done") => Some(WsInbound::ReplayDone),
        Some("exit") => {
            let code = val.get("code").and_then(|v| v.as_i64()).map(|c| c as i32);
            Some(WsInbound::Exit(code))
        }
        Some("error") => {
            let msg = val
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("terminal error")
                .to_string();
            Some(WsInbound::Error(msg))
        }
        _ => None,
    }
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
                if wait_backoff_or_shutdown(&mut rx, backoff_ms).await {
                    return;
                }
                backoff_ms = (backoff_ms * 2).min(5_000);
                continue;
            }
            Err(_) => {
                if wait_backoff_or_shutdown(&mut rx, backoff_ms).await {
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
                cols: None,
                rows: None,
                expects_replay_done: false,
            });
        }
        has_connected_once = true;
        on_event(WsInbound::Connected);
        let (mut sink, mut stream) = ws_stream.split();

        // Do NOT send `resize` prematurely before `ready` + `replay_done`: `NativeSlot`
        // replays the server's `VtScreen` snapshot at `ready.cols × ready.rows` first, then
        // sends `WsOutbound::Resize` with the native viewport dimensions on `ReplayDone`.

        let mut ping_interval = tokio::time::interval(Duration::from_secs(25));
        ping_interval.tick().await; // skip immediate first tick

        let mut shutdown_requested = false;
        let mut session_exited = false;

        loop {
            // Poll outbound user input (`Ctrl+C`, typing, resize, shutdown) with strict priority
            // ahead of incoming PTY flood frames so interactive controls never starve.
            tokio::select! {
                biased;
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
                            let msg = json!({
                                "type": "resize",
                                "cols": cols.max(2),
                                "rows": rows.max(1),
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
                _ = ping_interval.tick() => {
                    if sink.send(WsMessage::Text(r#"{"type":"ping"}"#.to_string())).await.is_err() {
                        break;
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
                            if let Some(ev) = parse_ws_text_frame(&text) {
                                if matches!(ev, WsInbound::Exit(_)) {
                                    session_exited = true;
                                }
                                on_event(ev);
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
        if wait_backoff_or_shutdown(&mut rx, backoff_ms).await {
            return;
        }
        backoff_ms = (backoff_ms * 2).min(5_000);
    }
}

async fn wait_backoff_or_shutdown(
    rx: &mut mpsc::UnboundedReceiver<WsOutbound>,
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
                    Some(WsOutbound::Resize { .. }) | Some(WsOutbound::Input(_)) => {}
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_ws_text_frame_extracts_ready_and_reset_dims_with_session_fallback() {
        let ready_top = parse_ws_text_frame(
            r#"{"type":"ready","cols":108,"rows":30,"replay_bytes":4096,"session":{"cols":80,"rows":24}}"#,
        );
        assert_eq!(
            ready_top,
            Some(WsInbound::Ready {
                cols: Some(108),
                rows: Some(30),
                expects_replay_done: true,
            })
        );

        let ready_nested = parse_ws_text_frame(
            r#"{"type":"ready","replay_bytes":0,"session":{"cols":120,"rows":36}}"#,
        );
        assert_eq!(
            ready_nested,
            Some(WsInbound::Ready {
                cols: Some(120),
                rows: Some(36),
                expects_replay_done: true,
            })
        );

        let ready_legacy = parse_ws_text_frame(r#"{"type":"ready","session":{"id":"abc"}}"#);
        assert_eq!(
            ready_legacy,
            Some(WsInbound::Ready {
                cols: None,
                rows: None,
                expects_replay_done: false,
            })
        );

        let reset = parse_ws_text_frame(
            r#"{"type":"reset","cols":132,"rows":40,"replay_bytes":1024}"#,
        );
        assert_eq!(
            reset,
            Some(WsInbound::Reset {
                cols: Some(132),
                rows: Some(40),
                expects_replay_done: true,
            })
        );

        assert_eq!(
            parse_ws_text_frame(r#"{"type":"replay_done"}"#),
            Some(WsInbound::ReplayDone)
        );
    }
}
