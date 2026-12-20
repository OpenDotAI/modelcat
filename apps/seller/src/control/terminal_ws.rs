use super::auth::verify_control_bearer_header;
use super::terminal_api::{require_local_terminal_boundary, MaybeConnectInfo};
use crate::state::App;
use axum::{
    extract::{
        ws::{Message as WsMessage, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;
use std::sync::Arc;

#[derive(serde::Deserialize, Default)]
pub(super) struct TerminalWsQuery {
    ticket: Option<String>,
}

pub(super) async fn terminal_sessions_ws(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    Query(query): Query<TerminalWsQuery>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    ws: Result<WebSocketUpgrade, axum::extract::ws::rejection::WebSocketUpgradeRejection>,
) -> Response {
    // 0. Strict local loopback boundary (never expose interactive shell over remote/forwarded listeners).
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }

    // 1. Strict Origin validation (prevent cross-origin WebSocket hijacking).
    if let Some(origin_val) = headers.get("origin") {
        let host = headers.get("host").and_then(|h| h.to_str().ok());
        let allowed = origin_val
            .to_str()
            .ok()
            .is_some_and(|origin| crate::embedded_terminal::is_allowed_terminal_ws_origin(origin, host));
        if !allowed {
            return StatusCode::FORBIDDEN.into_response();
        }
    }

    // 2. Strict local control auth: Bearer control token OR single-use session ticket.
    let bearer_ok = verify_control_bearer_header(&headers, &app.token);
    let ticket_ok = !bearer_ok
        && query
            .ticket
            .as_deref()
            .is_some_and(|t| app.embedded_terminals.consume_ws_ticket(&id, t));
    if !bearer_ok && !ticket_ok {
        return StatusCode::UNAUTHORIZED.into_response();
    }

    // 3. Session must exist.
    let Some(session) = app.embedded_terminals.get_session(&id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "未找到指定的终端会话" })),
        )
            .into_response();
    };

    // 4. Complete WebSocket upgrade.
    let ws = match ws {
        Ok(upgrade) => upgrade,
        Err(rejection) => return rejection.into_response(),
    };

    ws.max_message_size(1 << 20)
        .on_upgrade(move |socket| handle_terminal_ws(socket, session))
}

#[derive(serde::Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum ClientTerminalMsg {
    Input {
        data: String,
    },
    Resize {
        cols: u16,
        rows: u16,
        #[serde(default)]
        redraw: bool,
    },
    Ping,
}

async fn handle_terminal_ws(
    mut socket: WebSocket,
    session: Arc<crate::embedded_terminal::TerminalSession>,
) {
    use crate::embedded_terminal::{TerminalEvent, TerminalStatus, REDRAW_NUDGE_DELAY};

    let s_sub = Arc::clone(&session);
    let Ok(mut sub) = tokio::task::spawn_blocking(move || s_sub.subscribe()).await else {
        return;
    };
    let replay_bytes = sub.scrollback.len();
    let ready_payload = json!({
        "type": "ready",
        "session": session.summary(),
        "cols": sub.cols,
        "rows": sub.rows,
        "replay_bytes": replay_bytes,
    });
    if socket
        .send(WsMessage::Text(ready_payload.to_string()))
        .await
        .is_err()
    {
        return;
    }

    if !sub.scrollback.is_empty()
        && socket
            .send(WsMessage::Binary(std::mem::take(&mut sub.scrollback)))
            .await
            .is_err()
    {
        return;
    }

    if socket
        .send(WsMessage::Text(json!({ "type": "replay_done" }).to_string()))
        .await
        .is_err()
    {
        return;
    }

    let mut exit_sent = false;
    if let TerminalStatus::Exited(code) = sub.status {
        exit_sent = true;
        let _ = socket
            .send(WsMessage::Text(
                json!({ "type": "exit", "code": code }).to_string(),
            ))
            .await;
    }

    loop {
        tokio::select! {
            ev = sub.receiver.recv() => {
                match ev {
                    Ok(TerminalEvent::Output(bytes)) => {
                        if let Some(aligned) = sub.filter_output(bytes) {
                            if socket.send(WsMessage::Binary(aligned)).await.is_err() {
                                break;
                            }
                        }
                    }
                    Ok(TerminalEvent::Exit(code)) => {
                        if !exit_sent {
                            exit_sent = true;
                            if socket
                                .send(WsMessage::Text(json!({ "type": "exit", "code": code }).to_string()))
                                .await
                                .is_err()
                            {
                                break;
                            }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        // Resync lagged client atomically under the vt_screen lock on a blocking thread
                        // so buffered chunks already present in the snapshot are never replayed twice,
                        // in-flight escape/UTF-8 tails are cleanly aligned, and Tokio workers never
                        // block on 4000-line serialization.
                        let s_resync = Arc::clone(&session);
                        let Ok(resync) =
                            tokio::task::spawn_blocking(move || s_resync.resync_scrollback_with_size())
                                .await
                        else {
                            break;
                        };
                        sub.receiver = resync.receiver;
                        sub.aligner = resync.aligner;
                        let snap = resync.scrollback;
                        let latest_status = resync.status;
                        let cols = resync.cols;
                        let rows = resync.rows;
                        let replay_bytes = snap.len();
                        if socket
                            .send(WsMessage::Text(
                                json!({
                                    "type": "reset",
                                    "cols": cols,
                                    "rows": rows,
                                    "replay_bytes": replay_bytes,
                                })
                                .to_string(),
                            ))
                            .await
                            .is_err()
                        {
                            break;
                        }
                        if !snap.is_empty() && socket.send(WsMessage::Binary(snap)).await.is_err() {
                            break;
                        }
                        if socket
                            .send(WsMessage::Text(json!({ "type": "replay_done" }).to_string()))
                            .await
                            .is_err()
                        {
                            break;
                        }
                        if !exit_sent {
                            if let TerminalStatus::Exited(code) = latest_status {
                                exit_sent = true;
                                if socket
                                    .send(WsMessage::Text(json!({ "type": "exit", "code": code }).to_string()))
                                    .await
                                    .is_err()
                                {
                                    break;
                                }
                            }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => {
                        break;
                    }
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(WsMessage::Text(text))) => {
                        match serde_json::from_str::<ClientTerminalMsg>(&text) {
                            Ok(ClientTerminalMsg::Input { data }) => {
                                if !data.is_empty() {
                                    let s = Arc::clone(&session);
                                    let bytes = data.into_bytes();
                                    let write_res = tokio::task::spawn_blocking(move || s.write_input(&bytes)).await;
                                    if let Ok(Err(err)) = write_res {
                                        let _ = socket
                                            .send(WsMessage::Text(json!({ "type": "error", "message": err.to_string() }).to_string()))
                                            .await;
                                    }
                                }
                            }
                            Ok(ClientTerminalMsg::Resize { cols, rows, redraw }) => {
                                let s = Arc::clone(&session);
                                if let Ok(Ok(Some(plan))) = tokio::task::spawn_blocking(move || {
                                    s.resize_with_redraw_nudge(cols, rows, redraw)
                                })
                                .await
                                {
                                    let s_finish = Arc::clone(&session);
                                    tokio::spawn(async move {
                                        tokio::time::sleep(REDRAW_NUDGE_DELAY).await;
                                        let _ = tokio::task::spawn_blocking(move || {
                                            s_finish.finish_redraw_nudge(plan)
                                        })
                                        .await;
                                    });
                                }
                            }
                            Ok(ClientTerminalMsg::Ping) => {
                                let _ = socket
                                    .send(WsMessage::Text(json!({ "type": "pong" }).to_string()))
                                    .await;
                            }
                            Err(_) => {}
                        }
                    }
                    Some(Ok(WsMessage::Binary(bytes))) => {
                        if !bytes.is_empty() {
                            let s = Arc::clone(&session);
                            let _ = tokio::task::spawn_blocking(move || s.write_input(&bytes)).await;
                        }
                    }
                    Some(Ok(WsMessage::Close(_))) | None => break,
                    Some(Ok(WsMessage::Ping(_))) | Some(Ok(WsMessage::Pong(_))) => {}
                    Some(Err(_)) => break,
                }
            }
        }
    }
}
