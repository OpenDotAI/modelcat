use super::*;

#[test]
fn embedded_terminal_routes_enforce_auth_origin_proxy_fail_closed_and_live_ws() {
    use axum::body::Body;
    use axum::http::Request;
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message as TWsMsg};
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("embedded-terminal-http-ws", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let project_dir = app.data_dir_path().join("term-proj");
                std::fs::create_dir_all(&project_dir).unwrap();
                let r = router(Arc::clone(&app));

                // 1) Vendored xterm.js assets + terminal.js + workspace.js served offline with 200 OK.
                for asset in [
                    "/terminal.js",
                    "/workspace.js",
                    "/vendor/xterm/xterm.js",
                    "/vendor/xterm/xterm.css",
                    "/vendor/xterm/addon-fit.js",
                    "/vendor/xterm/addon-web-links.js",
                ] {
                    let resp = r
                        .clone()
                        .oneshot(Request::builder().uri(asset).body(Body::empty()).unwrap())
                        .await
                        .unwrap();
                    assert_eq!(resp.status(), StatusCode::OK, "asset {asset} failed");
                }

                // 2) Unauthenticated /api/terminal/sessions -> 401
                let unauth = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/api/terminal/sessions")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

                // 2b) Non-loopback Host & forwarded requests rejected with 403!
                let remote_host = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/api/terminal/sessions")
                            .header("host", "remote.example.com:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(remote_host.status(), StatusCode::FORBIDDEN);

                let forwarded = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/api/terminal/sessions")
                            .header("host", "127.0.0.1:19701")
                            .header("x-forwarded-for", "203.0.113.5")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(forwarded.status(), StatusCode::FORBIDDEN);

                // 3) proxy_enabled: true when no local proxy is running -> 400 fail-closed!
                let proxy_fail = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/sessions")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "tool": "shell",
                                    "cwd": project_dir.display().to_string(),
                                    "proxy_enabled": true
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(proxy_fail.status(), StatusCode::BAD_REQUEST);
                let pf_body: Value = serde_json::from_slice(
                    &axum::body::to_bytes(proxy_fail.into_body(), 8192).await.unwrap(),
                )
                .unwrap();
                assert!(
                    pf_body["error"]
                        .as_str()
                        .unwrap_or("")
                        .contains("固定出口 IP"),
                    "pf_body={pf_body}"
                );

                // 4) Create live shell session via REST API.
                let create_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/sessions")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "tool": "shell",
                                    "cwd": project_dir.display().to_string(),
                                    "proxy_enabled": false,
                                    "cols": 100,
                                    "rows": 30
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(create_resp.status(), StatusCode::CREATED);
                let created: Value = serde_json::from_slice(
                    &axum::body::to_bytes(create_resp.into_body(), 8192).await.unwrap(),
                )
                .unwrap();
                let sid = created["id"].as_str().unwrap().to_owned();
                assert_eq!(created["tool_kind"], "shell");
                assert_eq!(created["status"], "running");

                // 5) WS Origin security: cross-origin rejected with 403 BEFORE auth/upgrade.
                let evil_origin = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!("/api/terminal/sessions/{sid}/ws"))
                            .header("host", "127.0.0.1:19701")
                            .header("origin", "https://evil.example.com")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(evil_origin.status(), StatusCode::FORBIDDEN);

                // 6) WS auth security: allowed origin without token/ticket -> 401.
                let ws_unauth = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!("/api/terminal/sessions/{sid}/ws"))
                            .header("host", "127.0.0.1:19701")
                            .header("origin", "http://127.0.0.1:19701")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(ws_unauth.status(), StatusCode::UNAUTHORIZED);

                // 7) Issue single-use WS ticket & perform real live WebSocket PTY I/O!
                let ticket_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(format!("/api/terminal/sessions/{sid}/ticket"))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(ticket_resp.status(), StatusCode::OK);
                let ticket_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(ticket_resp.into_body(), 4096).await.unwrap(),
                )
                .unwrap();
                let ticket = ticket_json["ticket"].as_str().unwrap().to_owned();

                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let addr = listener.local_addr().unwrap();
                let srv_router = r.clone();
                let srv = tokio::spawn(async move {
                    let _ = axum::serve(
                        listener,
                        srv_router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
                    )
                    .await;
                });

                let ws_url = format!("ws://{addr}/api/terminal/sessions/{sid}/ws?ticket={ticket}");
                let mut req = ws_url.into_client_request().unwrap();
                req.headers_mut().insert(
                    "origin",
                    format!("http://{addr}").parse().unwrap(),
                );
                let (mut ws_stream, _) = tokio_tungstenite::connect_async(req).await.unwrap();

                // First message is JSON ready frame.
                let first = tokio::time::timeout(
                    std::time::Duration::from_secs(3),
                    ws_stream.next(),
                )
                .await
                .unwrap()
                .unwrap()
                .unwrap();
                let TWsMsg::Text(ready_text) = first else {
                    panic!("expected ready text frame, got {first:?}");
                };
                let ready_val: Value = serde_json::from_str(&ready_text).unwrap();
                assert_eq!(ready_val["type"], "ready");
                assert_eq!(ready_val["session"]["id"], sid);

                // Send input + resize over WS and verify PTY output returns as binary frame!
                ws_stream
                    .send(TWsMsg::Text(
                        json!({ "type": "resize", "cols": 110, "rows": 32 }).to_string(),
                    ))
                    .await
                    .unwrap();
                ws_stream
                    .send(TWsMsg::Text(
                        json!({ "type": "input", "data": "echo WS_PTY_LIVE_OK\n" }).to_string(),
                    ))
                    .await
                    .unwrap();

                let mut captured = Vec::new();
                let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
                while tokio::time::Instant::now() < deadline {
                    match tokio::time::timeout(
                        std::time::Duration::from_millis(200),
                        ws_stream.next(),
                    )
                    .await
                    {
                        Ok(Some(Ok(TWsMsg::Binary(b)))) => {
                            captured.extend_from_slice(&b);
                            if String::from_utf8_lossy(&captured).contains("WS_PTY_LIVE_OK") {
                                break;
                            }
                        }
                        Ok(Some(Ok(_))) => {}
                        _ => {}
                    }
                }
                assert!(
                    String::from_utf8_lossy(&captured).contains("WS_PTY_LIVE_OK"),
                    "expected WS_PTY_LIVE_OK in ws output, got: {:?}",
                    String::from_utf8_lossy(&captured)
                );
                let _ = ws_stream.close(None).await;

                // 8) DELETE session cleans up cleanly.
                let del_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("DELETE")
                            .uri(format!("/api/terminal/sessions/{sid}"))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(del_resp.status(), StatusCode::OK);
                assert_eq!(app.embedded_terminals.active_count(), 0);

                // 9) Default preferred terminal is "embedded", and switching works both ways.
                let terms_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/api/launcher/terminals")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(terms_resp.status(), StatusCode::OK);
                let terms_val: Value = serde_json::from_slice(
                    &axum::body::to_bytes(terms_resp.into_body(), 8192).await.unwrap(),
                )
                .unwrap();
                assert_eq!(terms_val["preferred"], "embedded");
                for (tool_id, expected_bin) in
                    [("agy", "agy"), ("codex", "codex"), ("claude", "claude")]
                {
                    assert_eq!(
                        terms_val["cli_tools"][tool_id]["bin"], expected_bin,
                        "GET /api/launcher/terminals must report cli_tools.{tool_id}.bin"
                    );
                    assert!(
                        terms_val["cli_tools"][tool_id]["installed"].is_boolean(),
                        "GET /api/launcher/terminals must report boolean cli_tools.{tool_id}.installed"
                    );
                }

                let pref_resp = r
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/launcher/terminals/preferred")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({ "terminal": "embedded" }).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(pref_resp.status(), StatusCode::OK);

                srv.abort();
            });
    });
}

#[test]
fn terminal_ws_multi_subscriber_live_sync_detach_and_scrollback() {
    use axum::body::Body;
    use axum::http::Request;
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message as TWsMsg};
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("modelcat-term-multi-sync", || {
        let project_dir = std::path::PathBuf::from(crate::state::data_dir()).join("proj");
        std::fs::create_dir_all(&project_dir).unwrap();

        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = Arc::new(App::open().await.unwrap());
                let r = router(Arc::clone(&app));

                // 1) Spawn a real PTY shell session via REST API.
                let create_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/sessions")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "tool": "shell",
                                    "cwd": project_dir.display().to_string(),
                                    "proxy_enabled": false,
                                    "cols": 100,
                                    "rows": 30
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(create_resp.status(), StatusCode::CREATED);
                let created: Value = serde_json::from_slice(
                    &axum::body::to_bytes(create_resp.into_body(), 8192).await.unwrap(),
                )
                .unwrap();
                let sid = created["id"].as_str().unwrap().to_owned();

                // 2) Scrollback endpoint enforces Bearer auth (401) and local boundary (403).
                let unauth_sb = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!("/api/terminal/sessions/{sid}/scrollback"))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(unauth_sb.status(), StatusCode::UNAUTHORIZED);

                let remote_sb = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!("/api/terminal/sessions/{sid}/scrollback"))
                            .header("host", "remote.example.com:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(remote_sb.status(), StatusCode::FORBIDDEN);

                // 3) Start local TCP listener and attach TWO concurrent WS clients
                //    (Client A = Desktop UI, Client B = `modelcat term attach`).
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let addr = listener.local_addr().unwrap();
                let srv_router = r.clone();
                let srv = tokio::spawn(async move {
                    let _ = axum::serve(
                        listener,
                        srv_router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
                    )
                    .await;
                });

                let issue_ticket = |router: Router, token: String, session_id: String| async move {
                    let resp = router
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri(format!("/api/terminal/sessions/{session_id}/ticket"))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {token}"))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(resp.status(), StatusCode::OK);
                    let v: Value = serde_json::from_slice(
                        &axum::body::to_bytes(resp.into_body(), 4096).await.unwrap(),
                    )
                    .unwrap();
                    v["ticket"].as_str().unwrap().to_owned()
                };

                let ticket_a = issue_ticket(r.clone(), app.token.clone(), sid.clone()).await;
                let ticket_b = issue_ticket(r.clone(), app.token.clone(), sid.clone()).await;

                let connect_ws = |session_id: String, ticket: String| async move {
                    let ws_url = format!(
                        "ws://{addr}/api/terminal/sessions/{session_id}/ws?ticket={ticket}"
                    );
                    let mut req = ws_url.into_client_request().unwrap();
                    req.headers_mut()
                        .insert("origin", format!("http://{addr}").parse().unwrap());
                    let (mut ws, _) = tokio_tungstenite::connect_async(req).await.unwrap();
                    let first = tokio::time::timeout(
                        std::time::Duration::from_secs(3),
                        ws.next(),
                    )
                    .await
                    .unwrap()
                    .unwrap()
                    .unwrap();
                    let TWsMsg::Text(ready_text) = first else {
                        panic!("expected ready text frame, got {first:?}");
                    };
                    let ready_val: Value = serde_json::from_str(&ready_text).unwrap();
                    assert_eq!(ready_val["type"], "ready");
                    ws
                };

                let mut client_a = connect_ws(sid.clone(), ticket_a).await;
                let mut client_b = connect_ws(sid.clone(), ticket_b).await;

                // 4) Send `echo SYNC_OK` from Client B and verify BOTH A and B receive it!
                client_b
                    .send(TWsMsg::Text(
                        json!({ "type": "input", "data": "echo SYNC_OK\n" }).to_string(),
                    ))
                    .await
                    .unwrap();

                async fn wait_for_marker(
                    ws: &mut tokio_tungstenite::WebSocketStream<
                        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
                    >,
                    marker: &str,
                ) -> String {
                    let mut buf = Vec::new();
                    let deadline =
                        tokio::time::Instant::now() + std::time::Duration::from_secs(5);
                    while tokio::time::Instant::now() < deadline {
                        match tokio::time::timeout(
                            std::time::Duration::from_millis(200),
                            ws.next(),
                        )
                        .await
                        {
                            Ok(Some(Ok(TWsMsg::Binary(b)))) => {
                                buf.extend_from_slice(&b);
                                let s = String::from_utf8_lossy(&buf);
                                if s.contains(marker) {
                                    return s.into_owned();
                                }
                            }
                            Ok(Some(Ok(_))) => {}
                            _ => {}
                        }
                    }
                    String::from_utf8_lossy(&buf).into_owned()
                }

                let (out_a, out_b) = tokio::join!(
                    wait_for_marker(&mut client_a, "SYNC_OK"),
                    wait_for_marker(&mut client_b, "SYNC_OK")
                );
                assert!(out_a.contains("SYNC_OK"), "client A missed SYNC_OK: {out_a:?}");
                assert!(out_b.contains("SYNC_OK"), "client B missed SYNC_OK: {out_b:?}");

                // 5) Authenticated GET /scrollback returns buffered output containing SYNC_OK.
                let sb_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!("/api/terminal/sessions/{sid}/scrollback"))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(sb_resp.status(), StatusCode::OK);
                let sb_val: Value = serde_json::from_slice(
                    &axum::body::to_bytes(sb_resp.into_body(), 256 * 1024)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(sb_val["id"], sid);
                assert!(
                    sb_val["text"].as_str().unwrap_or("").contains("SYNC_OK"),
                    "scrollback missing SYNC_OK: {sb_val}"
                );

                // 6) Disconnect Client B (detach) -> session stays running & Client A stays alive!
                let _ = client_b.close(None).await;
                drop(client_b);

                let list_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/api/terminal/sessions")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(list_resp.status(), StatusCode::OK);
                let list_val: Value = serde_json::from_slice(
                    &axum::body::to_bytes(list_resp.into_body(), 16 * 1024)
                        .await
                        .unwrap(),
                )
                .unwrap();
                let sessions = list_val["sessions"].as_array().unwrap();
                let found = sessions.iter().find(|s| s["id"] == sid).unwrap();
                assert_eq!(found["status"], "running");

                client_a
                    .send(TWsMsg::Text(
                        json!({ "type": "input", "data": "echo STILL_ALIVE\n" }).to_string(),
                    ))
                    .await
                    .unwrap();
                let out_after_detach = wait_for_marker(&mut client_a, "STILL_ALIVE").await;
                assert!(
                    out_after_detach.contains("STILL_ALIVE"),
                    "client A not responsive after B detached: {out_after_detach:?}"
                );
                let _ = client_a.close(None).await;

                // 7) Cleanup session.
                let del_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("DELETE")
                            .uri(format!("/api/terminal/sessions/{sid}"))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(del_resp.status(), StatusCode::OK);
                assert_eq!(app.embedded_terminals.active_count(), 0);

                srv.abort();
            });
    });
}

#[test]
fn terminal_direct_input_and_ack_drive_real_pty_blocked_done_idle_lifecycle() {
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("modelcat-term-agent-lifecycle", || {
        let project_dir = std::path::PathBuf::from(crate::state::data_dir()).join("proj");
        std::fs::create_dir_all(&project_dir).unwrap();

        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = Arc::new(App::open().await.unwrap());
                let r = router(Arc::clone(&app));

                let create_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/sessions")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "tool": "shell",
                                    "cwd": project_dir.display().to_string(),
                                    "proxy_enabled": false,
                                    "cols": 100,
                                    "rows": 30
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(create_resp.status(), StatusCode::CREATED);
                let created: Value = serde_json::from_slice(
                    &axum::body::to_bytes(create_resp.into_body(), 8192).await.unwrap(),
                )
                .unwrap();
                let sid = created["id"].as_str().unwrap().to_owned();
                assert_eq!(created["agent_state"], "idle");

                // Security boundary checks for /input and /ack (401 unauthenticated, 403 forwarded).
                let unauth_input = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(format!("/api/terminal/sessions/{sid}/input"))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"data": "ls", "press_enter": true}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(unauth_input.status(), StatusCode::UNAUTHORIZED);

                let fwd_ack = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(format!("/api/terminal/sessions/{sid}/ack"))
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("x-forwarded-for", "203.0.113.9")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(fwd_ack.status(), StatusCode::FORBIDDEN);

                // Wait briefly for login shell prompt initialization before sending interactive command.
                let init_deadline =
                    tokio::time::Instant::now() + std::time::Duration::from_millis(1200);
                while tokio::time::Instant::now() < init_deadline {
                    if let Some(sess) = app.embedded_terminals.get_session(&sid) {
                        if !sess.snapshot_scrollback().is_empty() {
                            break;
                        }
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                }
                tokio::time::sleep(std::time::Duration::from_millis(120)).await;

                // 1) Send interactive confirmation prompt -> settles into `blocked` with clean `last_line`.
                let send_prompt = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(format!("/api/terminal/sessions/{sid}/input"))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "data": "printf 'Allow action? [y/N] '; read ans && echo DONE_WORK",
                                    "press_enter": true
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(send_prompt.status(), StatusCode::OK);

                let mut blocked_summary = Value::Null;
                let blocked_deadline =
                    tokio::time::Instant::now() + std::time::Duration::from_secs(5);
                while tokio::time::Instant::now() < blocked_deadline {
                    let list_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri("/api/terminal/sessions")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    let list_json: Value = serde_json::from_slice(
                        &axum::body::to_bytes(list_resp.into_body(), 16384).await.unwrap(),
                    )
                    .unwrap();
                    let cur = list_json["sessions"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|s| s["id"] == sid)
                        .unwrap()
                        .clone();
                    if cur["agent_state"] == "blocked" {
                        blocked_summary = cur;
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(80)).await;
                }
                assert_eq!(
                    blocked_summary["agent_state"], "blocked",
                    "expected session to settle into blocked state, got: {blocked_summary}"
                );
                assert!(
                    blocked_summary["last_line"]
                        .as_str()
                        .unwrap_or("")
                        .contains("Allow action? [y/N]"),
                    "expected last_line to contain prompt, got: {blocked_summary}"
                );

                // 2) Send "y" -> command outputs DONE_WORK -> settles into `done`.
                let send_yes = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(format!("/api/terminal/sessions/{sid}/input"))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "data": "y",
                                    "press_enter": true
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(send_yes.status(), StatusCode::OK);

                let mut done_summary = Value::Null;
                let done_deadline =
                    tokio::time::Instant::now() + std::time::Duration::from_secs(8);
                while tokio::time::Instant::now() < done_deadline {
                    let list_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri("/api/terminal/sessions")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    let list_json: Value = serde_json::from_slice(
                        &axum::body::to_bytes(list_resp.into_body(), 16384).await.unwrap(),
                    )
                    .unwrap();
                    let cur = list_json["sessions"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|s| s["id"] == sid)
                        .unwrap()
                        .clone();
                    if cur["agent_state"] == "done" {
                        done_summary = cur;
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(120)).await;
                }
                assert_eq!(
                    done_summary["agent_state"], "done",
                    "expected session to settle into done state after answering prompt, got: {done_summary}"
                );

                let sb_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!("/api/terminal/sessions/{sid}/scrollback"))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                let sb_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(sb_resp.into_body(), 32768).await.unwrap(),
                )
                .unwrap();
                assert!(
                    sb_json["text"].as_str().unwrap_or("").contains("DONE_WORK"),
                    "expected DONE_WORK in scrollback, got: {sb_json}"
                );

                // 3) POST /api/terminal/sessions/:id/ack -> transitions cleanly to `idle`!
                let ack_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(format!("/api/terminal/sessions/{sid}/ack"))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(ack_resp.status(), StatusCode::OK);
                let ack_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(ack_resp.into_body(), 8192).await.unwrap(),
                )
                .unwrap();
                assert_eq!(ack_json["ok"], true);
                assert_eq!(ack_json["session"]["agent_state"], "idle");

                // Cleanup
                let del_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("DELETE")
                            .uri(format!("/api/terminal/sessions/{sid}"))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(del_resp.status(), StatusCode::OK);
            });
    });
}

#[test]
fn terminal_ws_ready_snapshot_replay_done_ordering_and_redraw_resize() {
    use axum::body::Body;
    use axum::http::Request;
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message as TWsMsg};
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("modelcat-term-ws-replay-done", || {
        let project_dir = std::path::PathBuf::from(crate::state::data_dir()).join("proj");
        std::fs::create_dir_all(&project_dir).unwrap();

        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = Arc::new(App::open().await.unwrap());
                let r = router(Arc::clone(&app));

                let create_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/sessions")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "tool": "shell",
                                    "cwd": project_dir.display().to_string(),
                                    "proxy_enabled": false,
                                    "cols": 100,
                                    "rows": 30
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(create_resp.status(), StatusCode::CREATED);
                let created: Value = serde_json::from_slice(
                    &axum::body::to_bytes(create_resp.into_body(), 8192).await.unwrap(),
                )
                .unwrap();
                let sid = created["id"].as_str().unwrap().to_owned();
                assert_eq!(created["cols"], 100);
                assert_eq!(created["rows"], 30);

                // Write a marker into the PTY and wait until the server VT screen has captured it.
                let sess = app.embedded_terminals.get_session(&sid).unwrap();
                sess.write_input(b"echo WS_VT_SNAP_MARKER_77\n").unwrap();
                let wait_deadline =
                    tokio::time::Instant::now() + std::time::Duration::from_secs(5);
                while tokio::time::Instant::now() < wait_deadline {
                    if String::from_utf8_lossy(&sess.snapshot_scrollback())
                        .contains("WS_VT_SNAP_MARKER_77")
                    {
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(40)).await;
                }
                assert!(
                    String::from_utf8_lossy(&sess.snapshot_scrollback())
                        .contains("WS_VT_SNAP_MARKER_77"),
                    "server VT screen must capture PTY output before WS reattach"
                );

                // Start local TCP server and connect a fresh WS subscriber.
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let addr = listener.local_addr().unwrap();
                let srv_router = r.clone();
                let srv = tokio::spawn(async move {
                    let _ = axum::serve(
                        listener,
                        srv_router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
                    )
                    .await;
                });

                let ticket = app.embedded_terminals.issue_ws_ticket(&sid).unwrap();
                let ws_url = format!("ws://{addr}/api/terminal/sessions/{sid}/ws?ticket={ticket}");
                let mut req = ws_url.into_client_request().unwrap();
                req.headers_mut()
                    .insert("origin", format!("http://{addr}").parse().unwrap());
                let (mut ws, _) = tokio_tungstenite::connect_async(req).await.unwrap();

                // Frame 1: `ready` with exact cols, rows, and replay_bytes > 0.
                let f1 = tokio::time::timeout(std::time::Duration::from_secs(3), ws.next())
                    .await
                    .unwrap()
                    .unwrap()
                    .unwrap();
                let TWsMsg::Text(ready_text) = f1 else {
                    panic!("expected ready text frame, got {f1:?}");
                };
                let ready: Value = serde_json::from_str(&ready_text).unwrap();
                assert_eq!(ready["type"], "ready");
                assert_eq!(ready["cols"], 100);
                assert_eq!(ready["rows"], 30);
                assert_eq!(ready["session"]["cols"], 100);
                assert_eq!(ready["session"]["rows"], 30);
                let replay_bytes = ready["replay_bytes"].as_u64().unwrap() as usize;
                assert!(replay_bytes > 0, "ready.replay_bytes must be > 0");

                // Frame 2: Binary VT snapshot matching `replay_bytes` and containing marker.
                let f2 = tokio::time::timeout(std::time::Duration::from_secs(3), ws.next())
                    .await
                    .unwrap()
                    .unwrap()
                    .unwrap();
                let TWsMsg::Binary(snap_bytes) = f2 else {
                    panic!("expected binary VT snapshot frame right after ready, got {f2:?}");
                };
                assert_eq!(
                    snap_bytes.len(),
                    replay_bytes,
                    "binary snapshot byte length must match ready.replay_bytes"
                );
                assert!(
                    String::from_utf8_lossy(&snap_bytes).contains("WS_VT_SNAP_MARKER_77"),
                    "binary VT snapshot must contain captured output"
                );

                // Frame 3: `{"type": "replay_done"}` right after the binary snapshot!
                let f3 = tokio::time::timeout(std::time::Duration::from_secs(3), ws.next())
                    .await
                    .unwrap()
                    .unwrap()
                    .unwrap();
                let TWsMsg::Text(done_text) = f3 else {
                    panic!("expected replay_done text frame right after binary snapshot, got {f3:?}");
                };
                let done_val: Value = serde_json::from_str(&done_text).unwrap();
                assert_eq!(done_val["type"], "replay_done");

                // Resize with `redraw: true` updates live cols/rows and keeps session responsive;
                // repeated same-size `redraw: true` is cooldown-guarded and harmless.
                ws.send(TWsMsg::Text(
                    json!({ "type": "resize", "cols": 132, "rows": 42, "redraw": true }).to_string(),
                ))
                .await
                .unwrap();
                ws.send(TWsMsg::Text(
                    json!({ "type": "resize", "cols": 132, "rows": 42, "redraw": true }).to_string(),
                ))
                .await
                .unwrap();
                ws.send(TWsMsg::Text(json!({ "type": "ping" }).to_string()))
                    .await
                    .unwrap();

                let mut got_pong = false;
                let pong_deadline =
                    tokio::time::Instant::now() + std::time::Duration::from_secs(3);
                while tokio::time::Instant::now() < pong_deadline {
                    match tokio::time::timeout(std::time::Duration::from_millis(200), ws.next())
                        .await
                    {
                        Ok(Some(Ok(TWsMsg::Text(t)))) => {
                            let v: Value = serde_json::from_str(&t).unwrap_or(Value::Null);
                            if v["type"] == "pong" {
                                got_pong = true;
                                break;
                            }
                        }
                        Ok(Some(Ok(_))) => {}
                        _ => {}
                    }
                }
                assert!(got_pong, "expected pong after resize+redraw messages");
                let updated = sess.summary();
                assert_eq!(updated.cols, 132);
                assert_eq!(updated.rows, 42);

                let _ = ws.close(None).await;
                app.embedded_terminals.delete_session(&sid).unwrap();
                srv.abort();
            });
    });
}

#[test]
fn terminal_ws_connect_mid_osc52_never_leaks_base64_tail() {
    use crate::native_terminal::grid::TerminalGrid;
    use crate::native_terminal::palette::ThemeKind;
    use axum::body::Body;
    use axum::http::Request;
    use futures_util::StreamExt;
    use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message as TWsMsg};
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("modelcat-term-ws-mid-osc52", || {
        let project_dir = std::path::PathBuf::from(crate::state::data_dir()).join("proj");
        std::fs::create_dir_all(&project_dir).unwrap();

        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = Arc::new(App::open().await.unwrap());
                let r = router(Arc::clone(&app));

                let create_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/sessions")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "tool": "shell",
                                    "cwd": project_dir.display().to_string(),
                                    "proxy_enabled": false,
                                    "cols": 80,
                                    "rows": 24
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(create_resp.status(), StatusCode::CREATED);
                let created: Value = serde_json::from_slice(
                    &axum::body::to_bytes(create_resp.into_body(), 8192).await.unwrap(),
                )
                .unwrap();
                let sid = created["id"].as_str().unwrap().to_owned();
                let sess = app.embedded_terminals.get_session(&sid).unwrap();

                // Prepare a 24 KiB OSC 52 Base64 payload split into 4096-byte PTY chunks.
                let b64_token = "V1NfT1NDNTJfTEVBS19HVUFSRF8wMTIzNDU2Nzg5";
                let mut payload = Vec::with_capacity(26 * 1024);
                payload.extend_from_slice(b"\x1b]52;c;");
                while payload.len() < 24 * 1024 {
                    payload.extend_from_slice(b64_token.as_bytes());
                }
                payload.push(0x07);
                payload.extend_from_slice(b"WS_AFTER_OSC52_OK");
                let chunks: Vec<Vec<u8>> = payload.chunks(4096).map(|c| c.to_vec()).collect();
                assert!(chunks.len() >= 6);

                // Inject initial prompt + first 2 chunks (leaving VT stream mid-OSC-52!).
                sess.inject_test_output(b"\x1b[2J\x1b[4;1Hinput> ".to_vec());
                sess.inject_test_output(chunks[0].clone());
                sess.inject_test_output(chunks[1].clone());

                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let addr = listener.local_addr().unwrap();
                let srv_router = r.clone();
                let srv = tokio::spawn(async move {
                    let _ = axum::serve(
                        listener,
                        srv_router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
                    )
                    .await;
                });

                let ticket = app.embedded_terminals.issue_ws_ticket(&sid).unwrap();
                let ws_url = format!("ws://{addr}/api/terminal/sessions/{sid}/ws?ticket={ticket}");
                let mut req = ws_url.into_client_request().unwrap();
                req.headers_mut()
                    .insert("origin", format!("http://{addr}").parse().unwrap());
                let (mut ws, _) = tokio_tungstenite::connect_async(req).await.unwrap();

                let mut client_grid = TerminalGrid::new(80, 24, ThemeKind::Dark);
                let mut saw_replay_done = false;

                // Drain `ready`, binary snapshot, and `replay_done` before injecting the OSC 52 tail.
                let replay_deadline =
                    tokio::time::Instant::now() + std::time::Duration::from_secs(3);
                while !saw_replay_done && tokio::time::Instant::now() < replay_deadline {
                    match tokio::time::timeout(std::time::Duration::from_millis(300), ws.next())
                        .await
                    {
                        Ok(Some(Ok(TWsMsg::Binary(b)))) => {
                            let ev = client_grid.feed(&b);
                            assert!(
                                ev.clipboard_writes.is_empty(),
                                "snapshot replay must not emit clipboard writes"
                            );
                        }
                        Ok(Some(Ok(TWsMsg::Text(t)))) => {
                            let v: Value = serde_json::from_str(&t).unwrap_or(Value::Null);
                            if v["type"] == "replay_done" {
                                saw_replay_done = true;
                            }
                        }
                        _ => {}
                    }
                }
                assert!(saw_replay_done, "expected replay_done frame on WS connect");

                // Now inject the remaining 4096-byte OSC 52 tail chunks + post-BEL marker!
                for ch in &chunks[2..] {
                    sess.inject_test_output(ch.clone());
                }

                let mut live_bytes = Vec::new();
                let live_deadline =
                    tokio::time::Instant::now() + std::time::Duration::from_secs(3);
                while tokio::time::Instant::now() < live_deadline {
                    match tokio::time::timeout(std::time::Duration::from_millis(200), ws.next())
                        .await
                    {
                        Ok(Some(Ok(TWsMsg::Binary(b)))) => {
                            let ev = client_grid.feed(&b);
                            assert!(
                                ev.clipboard_writes.is_empty(),
                                "mid-OSC-52 live tail must never emit clipboard writes"
                            );
                            live_bytes.extend_from_slice(&b);
                            if String::from_utf8_lossy(&live_bytes).contains("WS_AFTER_OSC52_OK") {
                                break;
                            }
                        }
                        Ok(Some(Ok(_))) => {}
                        _ => {}
                    }
                }

                let live_str = String::from_utf8_lossy(&live_bytes);
                assert!(
                    live_str.contains("WS_AFTER_OSC52_OK"),
                    "expected WS_AFTER_OSC52_OK after aligned OSC 52 tail, got: {live_str:?}"
                );
                assert!(
                    !live_str.contains(b64_token),
                    "WS live stream must NOT forward orphaned OSC 52 Base64 bytes, got len={}",
                    live_bytes.len()
                );

                let frame = client_grid.build_render_frame();
                let mut rendered = String::new();
                for r in 0..frame.rows as usize {
                    let row: String = (0..frame.cols as usize)
                        .filter_map(|c| char::from_u32(frame.cells[r * frame.cols as usize + c].codepoint))
                        .collect();
                    let trimmed = row.trim_end();
                    if !trimmed.is_empty() {
                        rendered.push_str(trimmed);
                        rendered.push('\n');
                    }
                }
                assert!(
                    !rendered.contains(b64_token) && !rendered.contains("52;c;"),
                    "rendered client grid must contain ZERO leaked OSC 52 Base64:\n{rendered}"
                );
                assert!(
                    rendered.contains("input> WS_AFTER_OSC52_OK"),
                    "expected cleanly rendered post-OSC52 text on row 4:\n{rendered}"
                );

                let _ = ws.close(None).await;
                app.embedded_terminals.delete_session(&sid).unwrap();
                srv.abort();
            });
    });
}

#[test]
fn terminal_sessions_artifacts_endpoint_enforces_security_404_and_extracts_live_vt_artifacts() {
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("modelcat-term-artifacts-api", || {
        let project_dir = std::path::PathBuf::from(crate::state::data_dir()).join("proj");
        std::fs::create_dir_all(&project_dir).unwrap();

        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = Arc::new(App::open().await.unwrap());
                let r = router(Arc::clone(&app));

                // 1) Spawn a narrow 80-col shell session to also exercise soft-wrapping!
                let create_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/sessions")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "tool": "shell",
                                    "cwd": project_dir.display().to_string(),
                                    "proxy_enabled": false,
                                    "cols": 80,
                                    "rows": 24
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(create_resp.status(), StatusCode::CREATED);
                let created: Value = serde_json::from_slice(
                    &axum::body::to_bytes(create_resp.into_body(), 8192).await.unwrap(),
                )
                .unwrap();
                let sid = created["id"].as_str().unwrap().to_owned();

                // 2) Auth check (401 without bearer token)
                let unauth = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!("/api/terminal/sessions/{sid}/artifacts"))
                            .header("host", "127.0.0.1:19701")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

                // 3) Local boundary checks (403 on remote host, forwarded header, non-loopback peer)
                let remote_host = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!("/api/terminal/sessions/{sid}/artifacts"))
                            .header("host", "remote.example.com:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(remote_host.status(), StatusCode::FORBIDDEN);

                let mut non_loopback_req = Request::builder()
                    .uri(format!("/api/terminal/sessions/{sid}/artifacts"))
                    .header("host", "127.0.0.1:19701")
                    .header("authorization", format!("Bearer {}", app.token))
                    .body(Body::empty())
                    .unwrap();
                non_loopback_req
                    .extensions_mut()
                    .insert(axum::extract::ConnectInfo(
                        "192.168.1.50:54321".parse::<std::net::SocketAddr>().unwrap(),
                    ));
                let non_loopback = r.clone().oneshot(non_loopback_req).await.unwrap();
                assert_eq!(non_loopback.status(), StatusCode::FORBIDDEN);

                // 4) Nonexistent session ID -> 404
                let missing = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/api/terminal/sessions/does-not-exist/artifacts")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(missing.status(), StatusCode::NOT_FOUND);

                // 5) Print real-world wrapped paths + OSC 8 file:// hyperlink with #L35-L56 via PTY!
                let cmd = concat!(
                    "printf '",
                    "\\033]8;;file:///Users/bytedance/proj/classification/dal/internal/modelhttp/limit.go#L35-L56\\033\\\\",
                    "limit.go:35-56",
                    "\\033]8;;\\033\\\\\\n",
                    "已有的模型实例配额限流：classification/dal/model_limiter/limiter.go、",
                    "classification/dal/model_limiter/window.lua\\n",
                    "trustlayer/docs/plans/2026-09-21-moderatev2-tpm-limit/spec.md ARTIFACT_READY\\n'"
                );
                let send_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(format!("/api/terminal/sessions/{sid}/input"))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({ "data": cmd, "press_enter": true }).to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(send_resp.status(), StatusCode::OK);

                // Poll GET /api/terminal/sessions/{id}/artifacts until PTY finishes printing.
                let mut payload = Value::Null;
                let deadline =
                    tokio::time::Instant::now() + std::time::Duration::from_secs(5);
                while tokio::time::Instant::now() < deadline {
                    let resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!("/api/terminal/sessions/{sid}/artifacts"))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(resp.status(), StatusCode::OK);
                    assert_eq!(
                        resp.headers().get("cache-control").unwrap(),
                        "no-store"
                    );
                    let body: Value = serde_json::from_slice(
                        &axum::body::to_bytes(resp.into_body(), 128 * 1024)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    let found_paths: Vec<&str> = body["artifacts"]
                        .as_array()
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|item| item["path"].as_str())
                                .collect()
                        })
                        .unwrap_or_default();
                    if found_paths.contains(&"trustlayer/docs/plans/2026-09-21-moderatev2-tpm-limit/spec.md")
                        && found_paths.contains(&"classification/dal/model_limiter/window.lua")
                        && found_paths.contains(&"/Users/bytedance/proj/classification/dal/internal/modelhttp/limit.go")
                    {
                        payload = body;
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(60)).await;
                }

                assert_eq!(payload["session_id"], sid, "payload={payload}");
                assert_eq!(payload["cwd"], project_dir.display().to_string());
                let items = payload["artifacts"].as_array().expect("artifacts array");
                let spec_item = items
                    .iter()
                    .find(|i| i["path"] == "trustlayer/docs/plans/2026-09-21-moderatev2-tpm-limit/spec.md")
                    .expect("spec.md artifact");
                assert_eq!(spec_item["name"], "spec.md");
                assert_eq!(spec_item["base_cwd"], project_dir.display().to_string());
                assert_eq!(spec_item["source"], "output");
                assert_eq!(spec_item["kind"], "markdown");

                let osc8_item = items
                    .iter()
                    .find(|i| i["path"] == "/Users/bytedance/proj/classification/dal/internal/modelhttp/limit.go")
                    .expect("osc8 limit.go artifact with #L35-L56 stripped");
                assert_eq!(osc8_item["name"], "limit.go");
                assert_eq!(osc8_item["kind"], "text");

                app.embedded_terminals.delete_session(&sid).unwrap();
            });
    });
}

#[test]
fn terminal_ws_coalesces_burst_output_preserves_exit_and_accepts_concurrent_input() {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message as TWsMsg};

    crate::testenv::with_temp_data_dir("embedded-terminal-ws-coalesce-input", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let project_dir = app.data_dir_path().join("term-ws-coalesce");
                std::fs::create_dir_all(&project_dir).unwrap();
                let r = router(Arc::clone(&app));

                // Spawn a session that floods lines until it receives `STOP` (or Ctrl+C),
                // then emits a final marker and exits with code 0.
                let spec = crate::embedded_terminal::CreateTerminalSpec {
                    tool_kind: crate::embedded_terminal::TerminalToolKind::Shell,
                    cwd: project_dir.clone(),
                    title: Some("ws-coalesce-test".into()),
                    cols: 80,
                    rows: 24,
                    model_id: None,
                    cross_pool_auto: false,
                    pinned_canonical_id: None,
                    launch_override: None,
                    skip_permissions: false,
                    extra_args: vec![],
                    proxy_enabled: false,
                    proxy_url: None,
                    proxy_tier: None,
                    proxy_region: None,
                    base_url: String::new(),
                    api_key: String::new(),
                };
                let resolved = crate::embedded_terminal::ResolvedPtyCommand {
                    program: "/bin/sh".into(),
                    args: vec![
                        "-c".into(),
                        "stty -echo 2>/dev/null; printf 'READY\\n'; read line; i=0; while [ $i -lt 40 ]; do printf 'BURST_%02d_PAYLOAD_LINE\\n' $i; i=$((i+1)); done; printf 'FINAL_DONE\\n'; exit 0".into(),
                    ],
                    cwd: project_dir.clone(),
                    env_set: std::collections::BTreeMap::new(),
                    env_remove: vec![],
                };
                let created = app
                    .embedded_terminals
                    .create_session_with_command(spec, resolved)
                    .unwrap();
                let sid = created.id.clone();

                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let addr = listener.local_addr().unwrap();
                let srv_router = r.clone();
                let srv = tokio::spawn(async move {
                    let _ = axum::serve(
                        listener,
                        srv_router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
                    )
                    .await;
                });

                let ticket = app.embedded_terminals.issue_ws_ticket(&sid).unwrap();
                let ws_url = format!("ws://{addr}/api/terminal/sessions/{sid}/ws?ticket={ticket}");
                let mut req = ws_url.into_client_request().unwrap();
                req.headers_mut()
                    .insert("origin", format!("http://{addr}").parse().unwrap());
                let (mut ws_stream, _) = tokio_tungstenite::connect_async(req).await.unwrap();

                // Drain ready + initial replay_done.
                let mut saw_replay_done = false;
                let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(3);
                while !saw_replay_done && tokio::time::Instant::now() < deadline {
                    if let Ok(Some(Ok(TWsMsg::Text(t)))) = tokio::time::timeout(
                        std::time::Duration::from_millis(250),
                        ws_stream.next(),
                    )
                    .await
                    {
                        if let Ok(v) = serde_json::from_str::<Value>(&t) {
                            if v["type"] == "replay_done" {
                                saw_replay_done = true;
                            }
                        }
                    }
                }
                assert!(saw_replay_done, "must complete initial replay_done");

                // Send Ping + Input concurrently and verify Pong, all burst output, AND Exit(0) arrive cleanly!
                ws_stream
                    .send(TWsMsg::Text(json!({ "type": "ping" }).to_string()))
                    .await
                    .unwrap();
                ws_stream
                    .send(TWsMsg::Text(
                        json!({ "type": "input", "data": "go\n" }).to_string(),
                    ))
                    .await
                    .unwrap();

                let mut captured = Vec::new();
                let mut saw_pong = false;
                let mut exit_code: Option<Option<i64>> = None;
                let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
                while (exit_code.is_none()
                    || !saw_pong
                    || !String::from_utf8_lossy(&captured).contains("FINAL_DONE"))
                    && tokio::time::Instant::now() < deadline
                {
                    match tokio::time::timeout(
                        std::time::Duration::from_millis(250),
                        ws_stream.next(),
                    )
                    .await
                    {
                        Ok(Some(Ok(TWsMsg::Binary(b)))) => captured.extend_from_slice(&b),
                        Ok(Some(Ok(TWsMsg::Text(t)))) => {
                            if let Ok(v) = serde_json::from_str::<Value>(&t) {
                                if v["type"] == "pong" {
                                    saw_pong = true;
                                } else if v["type"] == "exit" {
                                    exit_code = Some(v["code"].as_i64());
                                }
                            }
                        }
                        _ => {}
                    }
                }

                let text = String::from_utf8_lossy(&captured);
                assert!(saw_pong, "split reader->writer ctrl channel must deliver pong");
                assert!(
                    text.contains("BURST_00_PAYLOAD_LINE") && text.contains("BURST_39_PAYLOAD_LINE"),
                    "coalesced burst output must preserve all lines; got len={}",
                    text.len()
                );
                assert!(
                    text.contains("FINAL_DONE"),
                    "final output before exit must not be dropped during coalescing"
                );
                assert_eq!(
                    exit_code,
                    Some(Some(0)),
                    "Exit event following coalesced burst output must never be lost"
                );

                let _ = ws_stream.close(None).await;
                srv.abort();
                let _ = app.embedded_terminals.delete_session(&sid);
            });
    });
}
