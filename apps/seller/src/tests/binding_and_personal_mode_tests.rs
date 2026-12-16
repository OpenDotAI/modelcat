use crate::{
    config::{Binding, Offer},
    runner::{verify_job, SignedJob},
    state::App,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::{Signer, SigningKey};
use serde_json::json;

#[test]
fn bind_accepts_owner_user_id_and_enforces_owner_check_and_private_only_earnings() {
    crate::testenv::with_temp_data_dir("bind-owner-user-id-and-private-earnings", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{body::Body, http::Request, http::StatusCode, routing::get, Router};
            use ed25519_dalek::{Signer, SigningKey};
            use serde_json::{json, Value};
            use tower::ServiceExt;

            // Mock CAT gateway returning 403 on /market/api/node/account (private-only non-MSP node).
            let mock_router = Router::new().route(
                "/market/api/node/account",
                get(|| async { StatusCode::FORBIDDEN }),
            );
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base_url = format!("http://{}", listener.local_addr().unwrap());
            let mock_server = tokio::spawn(async move {
                let _ = axum::serve(listener, mock_router).await;
            });

            let app = App::open().await.unwrap();
            let signing = SigningKey::from_bytes(&[77u8; 32]);
            let pub_b64 = B64.encode(signing.verifying_key().as_bytes());
            let router = crate::control::router(app.clone());

            // 1. Real CAT-downloaded binding JSON with integer "owner_user_id": 2 binds with 200 OK.
            let bind_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/bind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": base_url,
                                "node_id": "node-private-2",
                                "node_secret": "sec-private-2",
                                "gateway_public_key": pub_b64,
                                "currency": "USD",
                                "owner_user_id": 2
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                bind_resp.status(),
                StatusCode::OK,
                "CAT binding JSON with owner_user_id must return 200 OK"
            );
            assert_eq!(
                app.binding.read().await.as_ref().unwrap().owner_user_id,
                Some(2)
            );

            // 2. String "owner_user_id": "2" is also accepted cleanly.
            let bind_str_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/bind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": base_url,
                                "node_id": "node-private-2",
                                "node_secret": "sec-private-2",
                                "gateway_public_key": pub_b64,
                                "currency": "USD",
                                "owner_user_id": "2"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bind_str_resp.status(), StatusCode::OK);
            assert_eq!(
                app.binding.read().await.as_ref().unwrap().owner_user_id,
                Some(2)
            );

            // 3. Defense-in-depth in verify_job: owner_user_id mismatch rejected, match accepted.
            crate::keychain::set(
                "node.model_connections",
                &json!([{
                    "id": "priv-owner-conn",
                    "label": "Private Owner Conn",
                    "base": "https://api.openai.com/v1/",
                    "protocol": "chat_completions",
                    "models": ["gpt-4o"],
                    "key": "sk-priv",
                    "enabled": true,
                    "private_bridge_enabled": true
                }])
                .to_string(),
            )
            .unwrap();
            let pinned_model = crate::connections::saved().unwrap()[0].model_id(0);
            let make_private_job = |task_id: &str, owner_id: &str| {
                let exp = crate::state::now() + 120;
                let quota_sig = B64.encode(
                    signing
                        .sign(format!("{task_id}|{pinned_model}|256|{exp}").as_bytes())
                        .to_bytes(),
                );
                let payload = json!({
                    "id": task_id,
                    "task_id": task_id,
                    "quota_sig": quota_sig,
                    "model": pinned_model,
                    "exp": exp,
                    "budget_tokens": 256,
                    "stream": false,
                    "private_self": true,
                    "private_target": {
                        "node_id": "node-private-2",
                        "owner_user_id": owner_id,
                        "connection_ref": "priv-owner-conn",
                        "offer_id": "po-1",
                        "offer_revision": 1,
                        "wire": "chat_completions",
                        "model": "my/gpt-4o",
                        "upstream_model": pinned_model,
                        "provider": "custom",
                        "source_kind": "openai_api"
                    },
                    "upstream": {
                        "provider": "custom",
                        "method": "POST",
                        "url": "https://api.openai.com/v1/chat/completions",
                        "headers": {},
                        "body_b64": B64.encode(b"{}")
                    }
                });
                let raw = serde_json::to_vec(&payload).unwrap();
                let sig = B64.encode(signing.sign(&raw).to_bytes());
                crate::runner::SignedJob {
                    request_b64: B64.encode(&raw),
                    signature: sig,
                    public_model: "my/gpt-4o".into(),
                    affinity_key: None,
                }
            };

            let err = crate::runner::verify_job(&app, "task-owner-bad", make_private_job("task-owner-bad", "999"))
                .await
                .err()
                .expect("mismatched owner_user_id must be rejected");
            assert!(
                err.to_string().contains("owner_user_id"),
                "expected owner_user_id mismatch error, got: {err:#}"
            );

            let ok_job = crate::runner::verify_job(&app, "task-owner-ok", make_private_job("task-owner-ok", "2"))
                .await
                .expect("matching owner_user_id must pass verify_job");
            assert!(matches!(ok_job, crate::runner::VerifiedGatewayJob::PrivateSelf { .. }));

            // 4. GET /api/earnings on a private-only (403) node returns clean 200 OK JSON.
            let earnings_resp = router
                .clone()
                .oneshot(
                    Request::get("/api/earnings")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                earnings_resp.status(),
                StatusCode::OK,
                "GET /api/earnings must return 200 OK when gateway returns 403 for private-only node"
            );
            let body_bytes = axum::body::to_bytes(earnings_resp.into_body(), usize::MAX)
                .await
                .unwrap();
            let earnings_json: Value = serde_json::from_slice(&body_bytes).unwrap();
            assert_eq!(earnings_json["private_only"], json!(true));
            assert_eq!(earnings_json["currency"], json!("USD"));
            assert_eq!(earnings_json["pending_nanos"], json!(0));
            assert_eq!(earnings_json["withdrawable_nanos"], json!(0));
            assert_eq!(earnings_json["has_payout_method"], json!(false));
            assert_eq!(earnings_json["invoices"], json!([]));
            assert_eq!(earnings_json["requests"], json!([]));
            assert_eq!(earnings_json["quotes"], json!([]));

            mock_server.abort();
        });
    });
}

#[test]
fn unbind_clears_binding_resets_private_bridges_pauses_and_guards_active_requests() {
    crate::testenv::with_temp_data_dir("node-unbind-flow", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{body::Body, http::Request, http::StatusCode};
            use ed25519_dalek::SigningKey;
            use serde_json::{json, Value};
            use tower::ServiceExt;

            let app = App::open().await.unwrap();
            let router = crate::control::router(app.clone());
            let signing = SigningKey::from_bytes(&[88u8; 32]);
            let pub_b64 = B64.encode(signing.verifying_key().as_bytes());

            // 1. Idempotent when already unbound.
            let already_unbound = router
                .clone()
                .oneshot(
                    Request::post("/api/unbind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(already_unbound.status(), StatusCode::OK);
            let body: Value = serde_json::from_slice(
                &axum::body::to_bytes(already_unbound.into_body(), 1 << 20)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(body, json!({ "ok": true, "unbound": true }));

            // 2. Bind node, unpause, and enable private bridge on a connection.
            let bind_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/bind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": "http://127.0.0.1:4199",
                                "node_id": "node-unbind-test",
                                "node_secret": "sec-unbind-test",
                                "gateway_public_key": pub_b64,
                                "currency": "USD"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bind_resp.status(), StatusCode::OK);
            assert!(crate::keychain::get("node.binding").unwrap().is_some());
            app.set_paused(false).await.unwrap();
            assert!(!app.config.read().await.paused);

            crate::keychain::set(
                "node.model_connections",
                &json!([{
                    "id": "unbind-priv-conn",
                    "label": "OpenAI Official",
                    "base": "https://api.openai.com/v1/",
                    "protocol": "responses",
                    "models": ["gpt-5.3-codex"],
                    "key": "sk-test-official",
                    "enabled": true,
                    "private_bridge_enabled": true
                }])
                .to_string(),
            )
            .unwrap();

            // 3. Reject unbind with 409 Conflict while active requests are in flight.
            {
                let mut rt = app.runtime.write().await;
                rt.active = 2;
                rt.connection = "online".into();
            }
            let conflict_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/unbind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(conflict_resp.status(), StatusCode::CONFLICT);
            let conflict_body: Value = serde_json::from_slice(
                &axum::body::to_bytes(conflict_resp.into_body(), 1 << 20)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert!(
                conflict_body["error"]
                    .as_str()
                    .unwrap_or("")
                    .contains("请等待当前请求完成后再解绑"),
                "expected active-request drain message, got: {conflict_body}"
            );
            assert!(app.binding.read().await.is_some());
            assert!(crate::keychain::get("node.binding").unwrap().is_some());
            assert!(crate::connections::saved().unwrap()[0].private_bridge_enabled);

            // 4. Drain active requests -> unbind succeeds, clears persisted binding, resets private bridge, sets paused=true.
            app.runtime.write().await.active = 0;
            let unbind_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/unbind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(unbind_resp.status(), StatusCode::OK);
            let unbind_body: Value = serde_json::from_slice(
                &axum::body::to_bytes(unbind_resp.into_body(), 1 << 20)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(unbind_body, json!({ "ok": true, "unbound": true }));
            assert!(app.binding.read().await.is_none());
            assert!(crate::keychain::get("node.binding").unwrap().is_none());
            assert!(app.config.read().await.paused);
            assert_eq!(app.runtime.read().await.connection, "unbound");
            assert!(
                !crate::connections::saved().unwrap()[0].private_bridge_enabled,
                "unbind must reset private_bridge_enabled flags on all connections"
            );

            // 5. Verify /api/status reflects unbound state cleanly.
            let status_resp = router
                .clone()
                .oneshot(
                    Request::get("/api/status")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(status_resp.status(), StatusCode::OK);
            let status_json: Value = serde_json::from_slice(
                &axum::body::to_bytes(status_resp.into_body(), 1 << 20)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert!(status_json["binding"].is_null());
            assert_eq!(status_json["runtime"]["connection"], "unbound");
            assert_eq!(status_json["config"]["paused"], true);
            assert_eq!(status_json["private_bridge_enabled_count"], 0);

            // 6. Calling /api/unbind again is idempotent.
            let second_unbind = router
                .clone()
                .oneshot(
                    Request::post("/api/unbind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(second_unbind.status(), StatusCode::OK);

            // 7. Reopening App confirms persisted state survived restart.
            let reopened = App::open().await.unwrap();
            assert!(reopened.binding.read().await.is_none());
            assert!(reopened.config.read().await.paused);
        });
    });
}

#[test]
fn unbind_disconnects_active_gateway_websocket_immediately() {
    crate::testenv::with_temp_data_dir("node-unbind-ws-disconnect", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{body::Body, http::Request, http::StatusCode};
            use ed25519_dalek::SigningKey;
            use futures_util::StreamExt;
            use serde_json::json;
            use std::time::Duration;
            use tower::ServiceExt;

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let (ws_closed_tx, ws_closed_rx) = tokio::sync::oneshot::channel::<()>();
            let ws_closed_tx = std::sync::Arc::new(tokio::sync::Mutex::new(Some(ws_closed_tx)));

            let server = tokio::spawn(async move {
                use tokio::io::{AsyncReadExt, AsyncWriteExt};
                while let Ok((mut stream, _)) = listener.accept().await {
                    let ws_closed_tx = std::sync::Arc::clone(&ws_closed_tx);
                    tokio::spawn(async move {
                        let mut peek_buf = [0u8; 1024];
                        let n = match stream.peek(&mut peek_buf).await {
                            Ok(n) if n > 0 => n,
                            _ => return,
                        };
                        let head = String::from_utf8_lossy(&peek_buf[..n]).to_ascii_lowercase();
                        if head.contains("upgrade: websocket") {
                            if let Ok(mut ws) = tokio_tungstenite::accept_async(stream).await {
                                while let Some(msg) = ws.next().await {
                                    match msg {
                                        Ok(tokio_tungstenite::tungstenite::Message::Close(_))
                                        | Err(_) => break,
                                        Ok(_) => {}
                                    }
                                }
                                if let Some(tx) = ws_closed_tx.lock().await.take() {
                                    let _ = tx.send(());
                                }
                            }
                        } else {
                            let mut req_buf = [0u8; 4096];
                            let _ = stream.read(&mut req_buf).await;
                            let _ = stream
                                .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}")
                                .await;
                            let _ = stream.shutdown().await;
                        }
                    });
                }
            });

            let app = App::open().await.unwrap();
            let router = crate::control::router(app.clone());
            let signing = SigningKey::from_bytes(&[91u8; 32]);
            let pub_b64 = B64.encode(signing.verifying_key().as_bytes());

            let bind_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/bind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": format!("http://{addr}"),
                                "node_id": "node-ws-unbind",
                                "node_secret": "sec-ws-unbind",
                                "gateway_public_key": pub_b64,
                                "currency": "USD"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bind_resp.status(), StatusCode::OK);

            let supervisor = tokio::spawn(crate::gateway::supervise(app.clone()));

            // Wait for supervisor to reach online state.
            let online_ok = tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    if app.runtime.read().await.connection == "online" {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(25)).await;
                }
            })
            .await
            .is_ok();
            assert!(online_ok, "gateway supervisor did not reach online state");

            // Trigger /api/unbind -> active WS must close promptly and transition to unbound with no error.
            let unbind_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/unbind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(unbind_resp.status(), StatusCode::OK);

            tokio::time::timeout(Duration::from_secs(3), ws_closed_rx)
                .await
                .expect("WS server did not observe prompt disconnect after /api/unbind")
                .expect("ws_closed channel dropped");

            // Give supervisor loop a brief moment to settle in unbound state.
            tokio::time::sleep(Duration::from_millis(50)).await;
            {
                let rt = app.runtime.read().await;
                assert_eq!(rt.connection, "unbound");
                assert!(rt.last_error.is_empty(), "unexpected last_error: {}", rt.last_error);
            }

            supervisor.abort();
            server.abort();
        });
    });
}

#[test]
fn personal_only_enforces_pause_blocks_public_jobs_and_allows_private_bridge_toggles() {
    use axum::{
        body::{to_bytes, Body},
        http::{Request, StatusCode},
    };
    use serde_json::Value;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("personal-only-guard", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = App::open_with_options(false, true).await.unwrap();
            assert!(app.personal_only);
            let router = crate::control::router(app.clone());

            // 1. POST /api/pause {paused: false} must be rejected with HTTP 400.
            let unpause_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/pause")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"paused": false}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(unpause_resp.status(), StatusCode::BAD_REQUEST);
            let unpause_body: Value = serde_json::from_slice(
                &to_bytes(unpause_resp.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert!(
                unpause_body["error"]
                    .as_str()
                    .unwrap_or("")
                    .contains("桌面个人版仅支持个人使用，不支持公开接单"),
                "unexpected error: {unpause_body}"
            );
            assert!(app.config.read().await.paused);

            // 2. POST /api/config with explicit paused=false must be rejected with HTTP 400.
            let cfg_unpause = router
                .clone()
                .oneshot(
                    Request::post("/api/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "name": "ModelCat",
                                "paused": false,
                                "concurrency": 4,
                                "offers": [],
                                "upstream_proxy": "auto",
                                "proxy_mode": "rules",
                                "claude_api_direct": false
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(cfg_unpause.status(), StatusCode::BAD_REQUEST);
            let cfg_err: Value = serde_json::from_slice(
                &to_bytes(cfg_unpause.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert!(
                cfg_err["error"]
                    .as_str()
                    .unwrap_or("")
                    .contains("桌面个人版不支持公开接单"),
                "unexpected error: {cfg_err}"
            );
            assert!(app.config.read().await.paused);

            // 3. POST /api/config without paused keeps paused=true and saves unrelated settings.
            let cfg_ok = router
                .clone()
                .oneshot(
                    Request::post("/api/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "name": "ModelCat",
                                "concurrency": 5,
                                "offers": [],
                                "upstream_proxy": "off",
                                "proxy_mode": "rules",
                                "claude_api_direct": false
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(cfg_ok.status(), StatusCode::OK);
            {
                let cfg = app.config.read().await;
                assert!(cfg.paused);
                assert_eq!(cfg.concurrency, 5);
                assert_eq!(cfg.upstream_proxy, "off");
            }

            // 4. PUT /api/private-bridge/pause toggles independently of personal_only.
            for target_paused in [true, false] {
                let pb_resp = router
                    .clone()
                    .oneshot(
                        Request::put("/api/private-bridge/pause")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"paused": target_paused}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(pb_resp.status(), StatusCode::OK);
                assert_eq!(app.config.read().await.private_bridge_paused, target_paused);
                assert!(app.config.read().await.paused);
            }

            // 5. Public market jobs are rejected fail-closed even if config.paused were flipped in memory.
            let signer = SigningKey::generate(&mut rand::rngs::OsRng);
            let binding = Binding {
                gateway_url: "http://127.0.0.1:3000".into(),
                node_id: "n-personal".into(),
                node_secret: "secret-personal".into(),
                gateway_public_key: B64.encode(signer.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            };
            *app.binding.write().await = Some(binding);
            crate::keychain::set(
                "node.model_connections",
                &json!([{
                    "id": "openai-personal",
                    "label": "OpenAI Official",
                    "base": "https://api.openai.com/v1/",
                    "protocol": "responses",
                    "models": ["gpt-5"],
                    "key": "sk-personal",
                    "enabled": true
                }])
                .to_string(),
            )
            .unwrap();
            let upstream_id = crate::connections::saved().unwrap()[0].model_id(0);
            {
                let mut cfg = app.config.write().await;
                cfg.paused = false;
                cfg.offers.push(Offer {
                    model: "gpt-5".into(),
                    provider: "custom".into(),
                    upstream_model: upstream_id.clone(),
                    input_price_per_m: "1".into(),
                    output_price_per_m: "2".into(),
                    enabled: true,
                    wire: "responses".into(),
                    use_platform_bid: false,
                    source_kind: "openai_api".into(),
                });
            }
            assert!(
                app.available_models().await.is_empty(),
                "personal_only must never advertise public market models"
            );
            let exp = crate::state::now() + 120;
            let quota_sig = B64.encode(
                signer
                    .sign(format!("task-personal|{upstream_id}|100|{exp}").as_bytes())
                    .to_bytes(),
            );
            let payload = json!({
                "id": "task-personal",
                "task_id": "task-personal",
                "quota_sig": quota_sig,
                "model": upstream_id,
                "exp": exp,
                "budget_tokens": 100,
                "stream": true,
                "upstream": {
                    "provider": "custom",
                    "method": "POST",
                    "url": "https://api.openai.com/v1/responses",
                    "headers": {},
                    "body_b64": B64.encode(b"{}")
                }
            });
            let raw = serde_json::to_vec(&payload).unwrap();
            let sig = B64.encode(signer.sign(&raw).to_bytes());
            let err = verify_job(
                &app,
                "task-personal",
                SignedJob {
                    request_b64: B64.encode(&raw),
                    signature: sig,
                    public_model: "gpt-5".into(),
                    affinity_key: None,
                },
            )
            .await
            .unwrap_err();
            assert!(
                err.to_string().contains("desktop personal mode"),
                "expected personal_only rejection, got: {err}"
            );

            // 6. Egress error sanitizer strips internal jargon cleanly.
            let clean_sb = crate::cat_relay::sanitize_egress_user_error("启动 sing-box 进程失败：No such file");
            assert!(!clean_sb.contains("sing-box"), "got: {clean_sb}");
            let clean_anytls = crate::cat_relay::sanitize_egress_user_error("invalid CAT egress profile payload: anytls.server is empty");
            assert!(!clean_anytls.contains("anytls.server"), "got: {clean_anytls}");
            let clean_fb = crate::cat_relay::sanitize_egress_user_error("未允许回退中继");
            assert!(!clean_fb.contains("回退"), "got: {clean_fb}");
        });
    });
}
