use std::sync::Arc;

use axum::http::HeaderValue;
use futures_util::StreamExt;
use reqwest::Url;
use serde_json::{json, Value};

use crate::{connection_pool::ConnectionPool, state::now};

use super::{
    quota::{parse_codex_quota_headers, parse_codex_rate_limits_json},
    ws::{
        open_ws_sse_stream_with_observer, percent_decode_str, WsFallback, RESPONSES_WS_BETA,
    },
};

#[tokio::test]
async fn codex_ws_streams_response_create_as_sse_with_usage_extraction() {
    use futures_util::SinkExt;
    use tokio_tungstenite::tungstenite::{handshake::server::Request as WsReq, Message};

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut saw_beta = false;
        let mut saw_auth = false;
        let mut saw_acct = false;
        let mut ws = tokio_tungstenite::accept_hdr_async(stream, |req: &WsReq, resp| {
            saw_beta = req
                .headers()
                .get("openai-beta")
                .and_then(|v| v.to_str().ok())
                == Some(RESPONSES_WS_BETA);
            saw_auth = req
                .headers()
                .get("authorization")
                .and_then(|v| v.to_str().ok())
                == Some("Bearer tok-ws");
            saw_acct = req
                .headers()
                .get("chatgpt-account-id")
                .and_then(|v| v.to_str().ok())
                == Some("acct-ws");
            Ok(resp)
        })
        .await
        .unwrap();
        assert!(saw_beta, "expected OpenAI-Beta header");
        assert!(saw_auth, "expected Authorization header");
        assert!(saw_acct, "expected ChatGPT-Account-Id header");

        let incoming = ws.next().await.unwrap().unwrap();
        let Message::Text(text) = incoming else {
            panic!("expected response.create text frame");
        };
        let parsed: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(parsed["type"], "response.create");
        assert!(
            parsed.get("stream").is_none(),
            "WS create frame must omit stream"
        );
        assert_eq!(parsed["model"], "gpt-5.4");

        ws.send(Message::Text(
            json!({"type":"response.created","response":{"id":"resp_ws_1","status":"in_progress"}})
                .to_string(),
        ))
        .await
        .unwrap();
        ws.send(Message::Text(
            json!({"type":"response.output_text.delta","delta":"hello "}).to_string(),
        ))
        .await
        .unwrap();
        ws.send(Message::Text(
            json!({
                "type":"response.completed",
                "response":{
                    "id":"resp_ws_1",
                    "status":"completed",
                    "output":[{"type":"message","content":[{"type":"output_text","text":"hello world"}]}],
                    "usage":{"input_tokens":14,"output_tokens":7}
                }
            })
            .to_string(),
        ))
        .await
        .unwrap();
    });

    let endpoint = Url::parse(&format!("http://{addr}/backend-api/codex/responses")).unwrap();
    let body = json!({
        "model": "gpt-5.4",
        "input": [{"role":"user","content":[{"type":"input_text","text":"hi"}]}],
        "stream": true,
        "store": false
    });
    let mut rx = open_ws_sse_stream_with_observer(
        &endpoint,
        "tok-ws",
        Some("acct-ws"),
        &body,
        None,
        None,
    )
    .await
    .expect("WS stream should open");

    let mut raw_sse = Vec::new();
    let mut scanner = asale_client_core::executor::UsageScanner::new();
    while let Some(chunk) = rx.recv().await {
        let bytes = chunk.unwrap();
        scanner.push(&bytes);
        raw_sse.extend_from_slice(&bytes);
    }
    let usage = scanner.flush();
    assert_eq!(usage.input_tokens, 14);
    assert_eq!(usage.output_tokens, 7);

    let text = String::from_utf8(raw_sse.clone()).unwrap();
    assert!(text.contains("event: response.created\n"));
    assert!(text.contains("event: response.completed\n"));

    let buffered = crate::control::buffered_response(&raw_sse).unwrap();
    assert_eq!(buffered["id"], "resp_ws_1");
    assert_eq!(buffered["usage"]["output_tokens"], 7);

    server.await.unwrap();
}

#[tokio::test]
async fn codex_ws_triggers_fallback_on_426_or_1009_or_socks5_proxy() {
    use futures_util::SinkExt;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio_tungstenite::tungstenite::{
        protocol::{frame::coding::CloseCode, CloseFrame},
        Message,
    };

    // 1. Server rejecting WS upgrade with HTTP 426 Upgrade Required -> HandshakeFailed fallback.
    let listener_426 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr_426 = listener_426.local_addr().unwrap();
    let srv_426 = tokio::spawn(async move {
        let (mut sock, _) = listener_426.accept().await.unwrap();
        let mut buf = [0u8; 2048];
        let _ = sock.read(&mut buf).await;
        let _ = sock
            .write_all(
                b"HTTP/1.1 426 Upgrade Required\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            )
            .await;
    });

    let endpoint_426 =
        Url::parse(&format!("http://{addr_426}/backend-api/codex/responses")).unwrap();
    let body = json!({"model": "gpt-5.4", "input": "hi", "stream": true});
    let err_426 =
        open_ws_sse_stream_with_observer(&endpoint_426, "tok", None, &body, None, None)
            .await
            .unwrap_err();
    assert!(matches!(err_426, WsFallback::HandshakeFailed(_)));
    srv_426.await.unwrap();

    // 2. Server accepting WS but closing with 1009 (Message Too Big) before reply -> ClosedBeforeReply(Some(1009)).
    let listener_1009 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr_1009 = listener_1009.local_addr().unwrap();
    let srv_1009 = tokio::spawn(async move {
        let (stream, _) = listener_1009.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
        let _ = ws.next().await;
        let _ = ws
            .send(Message::Close(Some(CloseFrame {
                code: CloseCode::Size,
                reason: "too big".into(),
            })))
            .await;
    });

    let endpoint_1009 =
        Url::parse(&format!("http://{addr_1009}/backend-api/codex/responses")).unwrap();
    let err_1009 =
        open_ws_sse_stream_with_observer(&endpoint_1009, "tok", None, &body, None, None)
            .await
            .unwrap_err();
    assert_eq!(err_1009, WsFallback::ClosedBeforeReply(Some(1009)));
    srv_1009.await.unwrap();

    // 3. SOCKS5 proxy must NEVER bypass directly; cleanly returns UnsupportedProxy for HTTP fallback.
    let https_endpoint = Url::parse("https://chatgpt.com/backend-api/codex/responses").unwrap();
    let err_socks = open_ws_sse_stream_with_observer(
        &https_endpoint,
        "tok",
        None,
        &body,
        Some("socks5h://127.0.0.1:10801"),
        None,
    )
    .await
    .unwrap_err();
    assert_eq!(err_socks, WsFallback::UnsupportedProxy);
    assert!(err_socks.should_fallback_to_http());
    assert!(err_426.should_fallback_to_http());
    assert!(err_1009.should_fallback_to_http());
    assert!(WsFallback::ServerErrorBeforeReply("bad".into()).should_fallback_to_http());
    assert!(!WsFallback::PostSendError("timeout".into()).should_fallback_to_http());
    assert!(!WsFallback::ClosedBeforeReply(None).should_fallback_to_http());
    assert!(!WsFallback::ClosedBeforeReply(Some(1006)).should_fallback_to_http());
}

#[tokio::test]
async fn codex_ws_rejects_truncated_close_and_response_failed() {
    use futures_util::SinkExt;
    use tokio_tungstenite::tungstenite::Message;

    // 1. Truncated WS close after response.created (without response.completed) must yield Err.
    let listener_trunc = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr_trunc = listener_trunc.local_addr().unwrap();
    let srv_trunc = tokio::spawn(async move {
        let (stream, _) = listener_trunc.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
        let _ = ws.next().await;
        ws.send(Message::Text(
            json!({"type":"response.created","response":{"id":"r_trunc","usage":null}}).to_string(),
        ))
        .await
        .unwrap();
        let _ = ws.close(None).await;
    });

    let endpoint_trunc =
        Url::parse(&format!("http://{addr_trunc}/backend-api/codex/responses")).unwrap();
    let body = json!({"model": "gpt-5.4", "input": "hi", "stream": true});
    let mut rx =
        open_ws_sse_stream_with_observer(&endpoint_trunc, "tok", None, &body, None, None)
            .await
            .expect("prelude created");
    let first = rx.recv().await.unwrap().unwrap();
    assert!(String::from_utf8_lossy(&first).contains("response.created"));
    let second = rx
        .recv()
        .await
        .expect("must emit EOF error on truncated close");
    assert!(
        second.is_err(),
        "truncated WS close must surface as stream error"
    );
    srv_trunc.await.unwrap();

    // 2. response.failed mid-stream must yield Err (never clean completion).
    let listener_fail = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr_fail = listener_fail.local_addr().unwrap();
    let srv_fail = tokio::spawn(async move {
        let (stream, _) = listener_fail.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
        let _ = ws.next().await;
        ws.send(Message::Text(
            json!({"type":"response.created","response":{"id":"r_fail"}}).to_string(),
        ))
        .await
        .unwrap();
        ws.send(Message::Text(
            json!({"type":"response.failed","response":{"status":"failed","error":{"message":"server boom"}}})
                .to_string(),
        ))
        .await
        .unwrap();
    });

    let endpoint_fail =
        Url::parse(&format!("http://{addr_fail}/backend-api/codex/responses")).unwrap();
    let mut rx_fail =
        open_ws_sse_stream_with_observer(&endpoint_fail, "tok", None, &body, None, None)
            .await
            .expect("prelude created");
    assert!(rx_fail.recv().await.unwrap().is_ok());
    let err = rx_fail
        .recv()
        .await
        .expect("expected error chunk")
        .unwrap_err();
    assert!(err.to_string().contains("server boom"));
    srv_fail.await.unwrap();

    assert_eq!(
        percent_decode_str("user%40corp:p%3Ass%2F1"),
        "user@corp:p:ss/1"
    );
}

#[tokio::test]
async fn parse_codex_quota_headers_and_rate_limits_events() {
    use futures_util::SinkExt;
    use reqwest::header::HeaderMap;
    use tokio_tungstenite::tungstenite::Message;

    let now_ts = 1_796_000_000i64;
    let mut headers = HeaderMap::new();
    headers.insert(
        "x-codex-primary-used-percent",
        HeaderValue::from_static("42.5"),
    );
    headers.insert(
        "x-codex-primary-reset-at",
        HeaderValue::from_static("1796018000"),
    );
    headers.insert(
        "x-codex-secondary-used-percent",
        HeaderValue::from_static("18"),
    );
    headers.insert(
        "x-codex-secondary-reset-after-seconds",
        HeaderValue::from_static("86400"),
    );
    let parsed_hdr = parse_codex_quota_headers(&headers, now_ts).expect("header snapshot");
    assert_eq!(parsed_hdr.primary_used_percent, Some(42.5));
    assert_eq!(parsed_hdr.primary_reset_at, Some(1_796_018_000));
    assert_eq!(parsed_hdr.secondary_used_percent, Some(18.0));
    assert_eq!(parsed_hdr.secondary_reset_at, Some(now_ts + 86_400));
    assert_eq!(parsed_hdr.observed_at, now_ts);

    // Nested `rate_limits.primary`/`secondary` JSON event shape.
    let ev_a = json!({
        "type": "codex.rate_limits",
        "rate_limits": {
            "primary": { "used_percent": 72, "resets_at": 1_796_010_000 },
            "secondary": { "used_percent": 31.5, "resets_at": 1_796_500_000 }
        }
    });
    let snap_a = parse_codex_rate_limits_json(&ev_a, now_ts).expect("event A snapshot");
    assert_eq!(snap_a.primary_used_percent, Some(72.0));
    assert_eq!(snap_a.primary_reset_at, Some(1_796_010_000));
    assert_eq!(snap_a.secondary_used_percent, Some(31.5));
    assert_eq!(snap_a.secondary_reset_at, Some(1_796_500_000));

    // Alternative `primary_window`/`secondary_window` JSON shape.
    let ev_b = json!({
        "type": "codex.rate_limits",
        "primary_window": { "used_percent": 65, "reset_at": "2026-12-02T18:00:00Z" },
        "secondary_window": { "used_percent": 88, "reset_after_seconds": 3600 }
    });
    let snap_b = parse_codex_rate_limits_json(&ev_b, now_ts).expect("event B snapshot");
    assert_eq!(snap_b.primary_used_percent, Some(65.0));
    assert!(snap_b.primary_reset_at.is_some());
    assert_eq!(snap_b.secondary_used_percent, Some(88.0));
    assert_eq!(snap_b.secondary_reset_at, Some(now_ts + 3600));

    // Live WS `codex.rate_limits` prelude frame updates ConnectionPool observer.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let srv = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
        let _ = ws.next().await;
        ws.send(Message::Text(
            json!({
                "type": "codex.rate_limits",
                "rate_limits": {
                    "primary": { "used_percent": 74, "resets_at": now() + 3600 },
                    "secondary": { "used_percent": 22, "resets_at": now() + 86400 }
                }
            })
            .to_string(),
        ))
        .await
        .unwrap();
        ws.send(Message::Text(
            json!({"type": "response.completed", "response": {"id": "r_q", "status": "completed"}})
                .to_string(),
        ))
        .await
        .unwrap();
    });

    let pool = Arc::new(ConnectionPool::new());
    let endpoint = Url::parse(&format!("http://{addr}/backend-api/codex/responses")).unwrap();
    let body = json!({"model": "gpt-5.4", "input": "hi", "stream": true});
    let mut rx = open_ws_sse_stream_with_observer(
        &endpoint,
        "tok",
        None,
        &body,
        None,
        Some((Arc::clone(&pool), "codex-ws-q".to_string())),
    )
    .await
    .expect("ws stream with quota observer");
    while rx.recv().await.is_some() {}
    srv.await.unwrap();

    let observed = pool
        .codex_quota("codex-ws-q")
        .expect("WS rate_limits frame must populate pool codex_quota");
    assert_eq!(observed.primary_used_percent, Some(74.0));
    assert_eq!(observed.secondary_used_percent, Some(22.0));
}
