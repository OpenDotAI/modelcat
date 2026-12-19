use std::io::{self, Write};

use anyhow::{anyhow, Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::json;
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message as WsMessage};

use crate::embedded_terminal::TerminalSessionSummary;

use super::client::TermApiClient;
use super::format::{shorten_home_dir, tool_label};
use super::tty::{current_tty_size, RawModeGuard, StdinChunk, StdinMessage, StdinReaderHandle};

#[derive(Debug, Deserialize)]
struct ServerWsEvent {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    code: Option<i32>,
    #[serde(default)]
    message: Option<String>,
}

enum AttachOutcome {
    Detached,
    Exited(Option<i32>),
    Disconnected,
    Error(String),
}

pub(super) async fn attach_live(
    client: &TermApiClient,
    session: &TerminalSessionSummary,
    display_id: &str,
) -> Result<()> {
    let ticket = client.issue_ws_ticket(&session.id).await?;
    let ws_url = client.ws_url(&session.id, &ticket)?;

    let mut req = ws_url
        .into_client_request()
        .context("无法构造 WebSocket 请求")?;
    req.headers_mut().insert(
        "origin",
        client
            .origin
            .parse()
            .context("无法设置本地 Origin 请求头")?,
    );

    let (ws_stream, _) = tokio_tungstenite::connect_async(req)
        .await
        .context("无法建立终端 WebSocket 连接")?;

    let home = crate::state::home_dir();
    let dir_label = shorten_home_dir(&session.cwd, home.as_deref());
    eprintln!(
        "[modelcat] 已接入 {} {} (id: {}) — 按 Ctrl+] 脱离，后台继续运行",
        tool_label(session.tool_kind),
        dir_label,
        display_id
    );

    let mut raw_guard = RawModeGuard::enter().context("无法切换终端原始模式")?;
    let (stdin_handle, mut stdin_rx) =
        StdinReaderHandle::spawn().context("无法启动终端输入监听")?;

    let (mut ws_write, mut ws_read) = ws_stream.split();

    // Sync initial local TTY dimensions to PTY immediately (requesting a safe redraw nudge
    // for already-running TUI sessions if dimensions are unchanged).
    if let Some((cols, rows)) = current_tty_size() {
        let _ = ws_write
            .send(WsMessage::Text(
                json!({ "type": "resize", "cols": cols, "rows": rows, "redraw": true }).to_string(),
            ))
            .await;
    }

    #[cfg(unix)]
    let mut winch = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::window_change())
        .context("无法监听终端窗口尺寸变化")?;
    #[cfg(unix)]
    let mut sigterm = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        .context("无法监听 SIGTERM 信号")?;
    #[cfg(unix)]
    let mut sighup = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::hangup())
        .context("无法监听 SIGHUP 信号")?;

    let outcome = loop {
        #[cfg(unix)]
        let winch_fut = winch.recv();
        #[cfg(not(unix))]
        let winch_fut = std::future::pending::<Option<()>>();
        #[cfg(unix)]
        let term_fut = async {
            tokio::select! {
                _ = sigterm.recv() => {},
                _ = sighup.recv() => {},
            }
        };
        #[cfg(not(unix))]
        let term_fut = std::future::pending::<()>();

        tokio::select! {
            _ = term_fut => {
                let _ = ws_write.send(WsMessage::Close(None)).await;
                break AttachOutcome::Detached;
            }
            _ = winch_fut => {
                if let Some((cols, rows)) = current_tty_size() {
                    let _ = ws_write
                        .send(WsMessage::Text(
                            json!({ "type": "resize", "cols": cols, "rows": rows }).to_string(),
                        ))
                        .await;
                }
            }
            stdin_msg = stdin_rx.recv() => {
                match stdin_msg {
                    Some(StdinMessage::Chunk(StdinChunk::Text(data))) => {
                        if !data.is_empty()
                            && ws_write
                                .send(WsMessage::Text(
                                    json!({ "type": "input", "data": data }).to_string(),
                                ))
                                .await
                                .is_err()
                        {
                            break AttachOutcome::Disconnected;
                        }
                    }
                    Some(StdinMessage::Chunk(StdinChunk::RawBytes(bytes))) => {
                        if !bytes.is_empty()
                            && ws_write.send(WsMessage::Binary(bytes)).await.is_err()
                        {
                            break AttachOutcome::Disconnected;
                        }
                    }
                    Some(StdinMessage::Chunk(StdinChunk::Detach)) => {
                        let _ = ws_write.send(WsMessage::Close(None)).await;
                        break AttachOutcome::Detached;
                    }
                    Some(StdinMessage::Eof) | None => {
                        let _ = ws_write.send(WsMessage::Close(None)).await;
                        break AttachOutcome::Detached;
                    }
                }
            }
            ws_msg = ws_read.next() => {
                match ws_msg {
                    Some(Ok(WsMessage::Binary(bytes))) => {
                        let mut stdout = io::stdout().lock();
                        if stdout.write_all(&bytes).is_err() || stdout.flush().is_err() {
                            break AttachOutcome::Disconnected;
                        }
                    }
                    Some(Ok(WsMessage::Text(text))) => {
                        if let Ok(ev) = serde_json::from_str::<ServerWsEvent>(&text) {
                            match ev.kind.as_str() {
                                "reset" => {
                                    let mut stdout = io::stdout().lock();
                                    let _ = stdout.write_all(b"\x1b[2J\x1b[H");
                                    let _ = stdout.flush();
                                }
                                "exit" => {
                                    break AttachOutcome::Exited(ev.code);
                                }
                                "error" => {
                                    if let Some(msg) = ev.message {
                                        break AttachOutcome::Error(msg);
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                    Some(Ok(WsMessage::Ping(payload))) => {
                        let _ = ws_write.send(WsMessage::Pong(payload)).await;
                    }
                    Some(Ok(WsMessage::Pong(_))) | Some(Ok(WsMessage::Frame(_))) => {}
                    Some(Ok(WsMessage::Close(_))) | None => {
                        break AttachOutcome::Disconnected;
                    }
                    Some(Err(err)) => {
                        break AttachOutcome::Error(format!("终端连接中断：{err}"));
                    }
                }
            }
        }
    };

    // Always tear down stdin reader and restore cooked terminal mode before writing status lines.
    stdin_handle.stop();
    if let Some(guard) = raw_guard.as_mut() {
        guard.restore();
    }

    match outcome {
        AttachOutcome::Detached => {
            eprint!(
                "\r\n[modelcat] 已脱离会话 {display_id}（后台继续运行，桌面端与 modelcat term attach 可随时重新接入）\n"
            );
            Ok(())
        }
        AttachOutcome::Exited(Some(code)) => {
            eprint!("\r\n[modelcat] 会话 {display_id} 已退出（退出码 {code}）\n");
            Ok(())
        }
        AttachOutcome::Exited(None) => {
            eprint!("\r\n[modelcat] 会话 {display_id} 已退出\n");
            Ok(())
        }
        AttachOutcome::Disconnected => {
            eprint!("\r\n[modelcat] 与会话 {display_id} 的连接已断开\n");
            Ok(())
        }
        AttachOutcome::Error(msg) => {
            eprint!("\r\n[modelcat] {msg}\n");
            Err(anyhow!(msg))
        }
    }
}
