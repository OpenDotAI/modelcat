use crate::{
    config::{Binding, Config, Offer},
    runner::{verify_job, SignedJob},
    state::App,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::{Signer, SigningKey};
use serde_json::json;

#[test]
fn sale_route_hardening_guards_pool_refusal_null_gen_cfg_and_chat_stream_usage() {
    use crate::connection_pool::PoolCandidate;
    use asale_client_core::{pool::UpstreamErrorKind, protocol::HttpRequestPayload};
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use serde_json::Value;
    use std::{collections::HashSet, sync::Arc};

    crate::testenv::with_temp_data_dir("sale-route-hardening", || {
        crate::testenv::with_oauth_market_env(Some("1"), || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = Arc::new(App::open_for_mode(true).await.unwrap());
            let now = crate::state::now();
            let connections_json = json!([
                {
                    "id": "chat-conn",
                    "label": "OpenAI Chat",
                    "base": "https://api.openai.com/v1/",
                    "protocol": "chat_completions",
                    "models": ["gpt-4o-mini"],
                    "key": "sk-chat",
                    "enabled": true
                },
                {
                    "id": "gem-api-conn",
                    "label": "Gemini Key",
                    "base": "https://generativelanguage.googleapis.com",
                    "protocol": "gemini_api_key",
                    "models": ["gemini-2.5-flash"],
                    "key": "AIza-test",
                    "enabled": true
                },
                {
                    "id": "codex-conn",
                    "label": "Codex OAuth",
                    "base": "https://chatgpt.com/backend-api/codex",
                    "protocol": "responses",
                    "models": ["gpt-5.4"],
                    "key": "tok-codex",
                    "oauth": {
                        "refresh": "ref-codex",
                        "expires": now + 7200,
                        "account": "acct-codex"
                    },
                    "network_policy": { "mode": "direct" },
                    "enabled": true
                },
                {
                    "id": "agy-conn",
                    "label": "AGY OAuth",
                    "base": "https://cloudcode-pa.googleapis.com",
                    "protocol": "antigravity",
                    "models": ["gemini-2.5-pro"],
                    "key": "tok-agy",
                    "antigravity": {
                        "refresh_token": "ref-agy",
                        "expires_at": now + 7200,
                        "email": "agy@example.com",
                        "project": "proj-agy"
                    },
                    "network_policy": { "mode": "direct" },
                    "enabled": true
                }
            ]);
            let conns: Vec<crate::connections::Connection> =
                serde_json::from_value(connections_json).unwrap();
            crate::connections::persist(&conns).unwrap();
            let model_id_for = |conn_id: &str| {
                conns.iter().find(|c| c.id == conn_id).unwrap().model_id(0)
            };

            let make_payload = |model: String, provider: &str, url: &str, stream: bool, body: Value| -> HttpRequestPayload {
                serde_json::from_value(json!({
                    "id": "t-1",
                    "task_id": "t-1",
                    "quota_sig": "",
                    "model": model,
                    "exp": now + 120,
                    "budget_tokens": 256,
                    "stream": stream,
                    "upstream": {
                        "provider": provider,
                        "method": "POST",
                        "url": url,
                        "headers": {},
                        "body_b64": B64.encode(body.to_string())
                    }
                }))
                .unwrap()
            };

            // 1. Streaming /v1/chat/completions injects stream_options.include_usage = true.
            let mut chat_req = make_payload(
                model_id_for("chat-conn"),
                "custom",
                "https://placeholder.invalid/v1/chat/completions",
                true,
                json!({"model": "gpt-4o-mini", "stream": true, "messages": [{"role": "user", "content": "hi"}]}),
            );
            crate::connections::sale_route(&app, &mut chat_req, None).await.unwrap();
            let chat_body: Value =
                serde_json::from_slice(&B64.decode(&chat_req.upstream.body_b64).unwrap()).unwrap();
            assert_eq!(chat_body["stream_options"]["include_usage"], true);

            // 2. Gemini API Key route replaces "generationConfig": null with capped object.
            let mut gem_req = make_payload(
                model_id_for("gem-api-conn"),
                "gemini",
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
                false,
                json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}], "generationConfig": null}),
            );
            crate::connections::sale_route(&app, &mut gem_req, None).await.unwrap();
            let gem_body: Value =
                serde_json::from_slice(&B64.decode(&gem_req.upstream.body_b64).unwrap()).unwrap();
            assert_eq!(gem_body["generationConfig"]["maxOutputTokens"], 256);

            // 3. Antigravity route replaces "generationConfig": null when healthy.
            let mut agy_req = make_payload(
                model_id_for("agy-conn"),
                "gemini",
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent",
                false,
                json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}], "generationConfig": null}),
            );
            let dispatch = crate::connections::sale_route(&app, &mut agy_req, None).await.unwrap();
            match dispatch {
                crate::connections::SaleDispatch::Antigravity(sale) => {
                    let agy_body: Value = serde_json::from_slice(sale.body_bytes()).unwrap();
                    assert_eq!(agy_body["generationConfig"]["maxOutputTokens"], 256);
                }
                _ => panic!("expected Antigravity dispatch"),
            }

            // 4. Cooling/auth-failed OAuth pool refuses lease -> LaneUnusable (no fallback to pinned).
            let empty = HashSet::new();
            let agy_cand = [PoolCandidate {
                id: "agy-conn".into(),
                label: "AGY OAuth".into(),
                protocol: "antigravity".into(),
                models: vec!["gemini-2.5-pro".into()],
                enabled: true,
                priority: 0,
            }];
            let (_, mut agy_lease) = app
                .connection_pool
                .acquire(&agy_cand, "gemini-2.5-pro", None, None, &empty, now)
                .unwrap();
            app.connection_pool.record_error(
                &mut agy_lease,
                UpstreamErrorKind::AuthFailed,
                "401 unauthorized",
                false,
                now,
            );

            let codex_cand = [PoolCandidate {
                id: "codex-conn".into(),
                label: "Codex OAuth".into(),
                protocol: "responses".into(),
                models: vec!["gpt-5.4".into()],
                enabled: true,
                priority: 0,
            }];
            let (_, mut codex_lease) = app
                .connection_pool
                .acquire(&codex_cand, "gpt-5.4", None, None, &empty, now)
                .unwrap();
            app.connection_pool.record_error(
                &mut codex_lease,
                UpstreamErrorKind::RateLimited { reset_at: Some(now + 600) },
                "429 rate limited",
                false,
                now,
            );

            let mut agy_blocked = make_payload(
                model_id_for("agy-conn"),
                "gemini",
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent",
                false,
                json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]}),
            );
            let agy_err = crate::connections::sale_route(&app, &mut agy_blocked, None)
                .await
                .err()
                .expect("auth-failed AGY pool must return error");
            assert!(agy_err.downcast_ref::<crate::connections::LaneUnusable>().is_some());

            let mut codex_blocked = make_payload(
                model_id_for("codex-conn"),
                "codex",
                "https://chatgpt.com/backend-api/codex/responses",
                true,
                json!({"model": "gpt-5.4", "input": "hi"}),
            );
            let codex_err = crate::connections::sale_route(&app, &mut codex_blocked, None)
                .await
                .err()
                .expect("cooling Codex pool must return error");
            assert!(codex_err.downcast_ref::<crate::connections::LaneUnusable>().is_some());
        });
        });
    });
}

#[test]
fn daily_market_token_cap_halts_market_sales_preserves_local_and_resets_at_midnight() {
    crate::testenv::with_temp_data_dir("daily-market-cap", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{body::Body, http::Request, routing::post, Json, Router};
            use tower::ServiceExt;

            // Local mock OpenAI-compatible upstream for API-key seller + local inference check.
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let upstream_server = tokio::spawn(async move {
                let app = Router::new().route(
                    "/v1/chat/completions",
                    post(|| async {
                        Json(json!({
                            "id": "cmpl-local",
                            "object": "chat.completion",
                            "choices": [{"index": 0, "message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}],
                            "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
                        }))
                    }),
                );
                axum::serve(listener, app).await.unwrap();
            });

            let app = App::open_for_mode(false).await.unwrap();
            let key = SigningKey::generate(&mut rand::rngs::OsRng);
            let binding = Binding {
                gateway_url: "http://127.0.0.1:3000".into(),
                node_id: "node-cap".into(),
                node_secret: "secret".into(),
                gateway_public_key: B64.encode(key.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            };
            crate::keychain::set("node.binding", &serde_json::to_string(&binding).unwrap()).unwrap();
            *app.binding.write().await = Some(binding);

            let api_conn = json!([
                {
                    "id": "openai-api-1",
                    "label": "OpenAI API Official",
                    "base": "https://api.openai.com/v1/",
                    "protocol": "chat_completions",
                    "models": ["gpt-4o-mini"],
                    "key": "sk-test",
                    "enabled": true
                },
                {
                    "id": "local-mock-1",
                    "label": "Local Mock API",
                    "base": format!("http://{addr}/v1/"),
                    "protocol": "chat_completions",
                    "models": ["local-chat-model"],
                    "key": "sk-local",
                    "enabled": true
                }
            ]);
            crate::keychain::set("node.model_connections", &api_conn.to_string()).unwrap();
            let conns = crate::connections::saved().unwrap();
            let model_id = conns[0].model_id(0);
            let local_model_id = conns[1].model_id(0);

            let mut cfg = Config::default();
            cfg.paused = false;
            cfg.quota_guard.enabled = true;
            cfg.quota_guard.daily_max_tokens = 1_000;
            cfg.offers.push(Offer {
                model: "gpt-4o-mini".into(),
                provider: "custom".into(),
                upstream_model: model_id.clone(),
                input_price_per_m: "0.2".into(),
                output_price_per_m: "0.6".into(),
                enabled: true,
                wire: "chat_completions".into(),
                use_platform_bid: true,
                source_kind: "openai_api".into(),
            });
            app.save_config(cfg).await.unwrap();

            // 1. Local personal records (`gateway: false`) NEVER count toward daily market cap.
            app.add_record(crate::state::LocalRecord {
                id: "local-1".into(),
                model: "gpt-4o-mini".into(),
                status: "ok".into(),
                input_tokens: 5_000,
                output_tokens: 5_000,
                cache_tokens: 2_000,
                at: crate::state::now(),
                gateway: false,
                ..Default::default()
            })
            .await;
            assert_eq!(app.today_market_tokens(), 0);
            assert!(!app.is_daily_market_cap_reached().await);
            assert_eq!(app.available_models().await, vec!["gpt-4o-mini"]);

            // 2. Market sales (`gateway: true`) accumulate input + output + cache tokens.
            app.add_record(crate::state::LocalRecord {
                id: "mkt-1".into(),
                model: "gpt-4o-mini".into(),
                status: "ok".into(),
                input_tokens: 400,
                output_tokens: 200,
                cache_tokens: 100,
                at: crate::state::now(),
                gateway: true,
                ..Default::default()
            })
            .await;
            assert_eq!(app.today_market_tokens(), 700);
            assert!(!app.is_daily_market_cap_reached().await);
            assert_eq!(app.available_models().await, vec!["gpt-4o-mini"]);

            // Reaching cap (700 + 350 = 1050 >= 1000) stops market advertising & rejects market jobs.
            app.add_record(crate::state::LocalRecord {
                id: "mkt-2".into(),
                model: "gpt-4o-mini".into(),
                status: "ok".into(),
                input_tokens: 200,
                output_tokens: 150,
                cache_tokens: 0,
                at: crate::state::now(),
                gateway: true,
                ..Default::default()
            })
            .await;
            assert_eq!(app.today_market_tokens(), 1_050);
            assert!(app.is_daily_market_cap_reached().await);
            assert!(
                app.available_models().await.is_empty(),
                "available_models must be empty once daily cap is reached"
            );

            // Restarting App reloads today's market tokens accurately from SQLite `request_history`.
            let restarted = App::open_for_mode(false).await.unwrap();
            assert_eq!(restarted.today_market_tokens(), 1_050);
            assert!(restarted.is_daily_market_cap_reached().await);
            assert!(restarted.available_models().await.is_empty());

            // Verify `GET /api/status` exposes daily cap fields.
            let router = crate::control::router(restarted.clone());
            let status_resp = router
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/status")
                        .header("authorization", format!("Bearer {}", restarted.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(status_resp.status(), axum::http::StatusCode::OK);
            let status_bytes = axum::body::to_bytes(status_resp.into_body(), 1 << 20)
                .await
                .unwrap();
            let status_json: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
            assert_eq!(status_json["quota_guard"]["daily_max_tokens"], 1_000);
            assert_eq!(status_json["quota_guard"]["today_market_tokens"], 1_050);
            assert_eq!(status_json["quota_guard"]["daily_cap_reached"], true);

            // Market job via runner::execute returns LANE_UNUSABLE (retriable: true) and
            // SignedJob.affinity_key trims whitespace + caps at 128 chars.
            let exp = crate::state::now() + 120;
            let quota_sig = B64.encode(
                key.sign(format!("cap-job-1|{model_id}|256|{exp}").as_bytes())
                    .to_bytes(),
            );
            let req_payload = json!({
                "id": "cap-job-1",
                "task_id": "cap-job-1",
                "quota_sig": quota_sig,
                "model": model_id,
                "exp": exp,
                "budget_tokens": 256,
                "stream": false,
                "upstream": {
                    "provider": "custom",
                    "method": "POST",
                    "url": "https://placeholder.invalid/v1/chat/completions",
                    "headers": {"content-type": "application/json"},
                    "body_b64": B64.encode(json!({"model": "gpt-4o-mini", "messages": [{"role": "user", "content": "hi"}]}).to_string())
                }
            });
            let raw = serde_json::to_vec(&req_payload).unwrap();
            let sig = B64.encode(key.sign(&raw).to_bytes());
            let long_affinity = format!("  {}  ", "a".repeat(200));
            let (payload, verifier, normalized_affinity) = verify_job(
                &restarted,
                "cap-job-1",
                SignedJob {
                    request_b64: B64.encode(&raw),
                    signature: sig,
                    public_model: "gpt-4o-mini".into(),
                    affinity_key: Some(long_affinity),
                },
            )
            .await
            .unwrap()
            .into_public_parts()
            .unwrap();
            assert_eq!(normalized_affinity.as_deref().map(str::len), Some(128));

            let (tx, mut rx) = tokio::sync::mpsc::channel(8);
            let (_cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
            crate::runner::execute(
                restarted.clone(),
                payload,
                verifier,
                tx,
                cancel_rx,
                true,
                normalized_affinity,
            )
            .await;
            let ev = rx.recv().await.expect("expected error envelope");
            assert_eq!(ev.msg_type, "error");
            assert_eq!(ev.payload["code"], asale_client_core::protocol::codes::LANE_UNUSABLE);
            assert_eq!(ev.payload["retriable"], true);

            // Local `/v1/chat/completions` continues working uninterrupted while capped!
            let local_resp = router
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/v1/chat/completions")
                        .header("authorization", format!("Bearer {}", restarted.api_token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"model": local_model_id, "messages": [{"role": "user", "content": "local hi"}]})
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                local_resp.status(),
                axum::http::StatusCode::OK,
                "local /v1/chat/completions must NEVER be blocked by daily market cap"
            );

            // Simulating midnight date rollover restores market selling automatically.
            {
                let mut daily = restarted
                    .daily_market_tokens
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                daily.0 = "1999-01-01".to_owned();
            }
            assert_eq!(restarted.today_market_tokens(), 0);
            assert!(!restarted.is_daily_market_cap_reached().await);
            assert_eq!(restarted.available_models().await, vec!["gpt-4o-mini"]);

            upstream_server.abort();
        });
    });
}

#[test]
fn earnings_withdraw_proxies_201_and_propagates_400_409_errors() {
    crate::testenv::with_temp_data_dir("earnings-withdraw-api", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{
                body::Body,
                http::{HeaderMap, Request, StatusCode},
                routing::post,
                Json, Router,
            };
            use ed25519_dalek::SigningKey;
            use serde_json::{json, Value};
            use std::sync::{
                atomic::{AtomicUsize, Ordering},
                Arc,
            };
            use tower::ServiceExt;

            let call_idx = Arc::new(AtomicUsize::new(0));
            let call_idx_srv = call_idx.clone();
            let mock_router = Router::new().route(
                "/market/api/node/withdraw",
                post(move |headers: HeaderMap| {
                    let idx = call_idx_srv.fetch_add(1, Ordering::SeqCst);
                    async move {
                        assert_eq!(
                            headers.get("authorization").and_then(|v| v.to_str().ok()),
                            Some("Bearer node-withdraw-secret")
                        );
                        assert_eq!(
                            headers.get("x-node-id").and_then(|v| v.to_str().ok()),
                            Some("node-seller-42")
                        );
                        assert_eq!(
                            headers.get("user-agent").and_then(|v| v.to_str().ok()),
                            Some("ModelCat/0.2")
                        );
                        match idx {
                            0 => (
                                StatusCode::CREATED,
                                Json(json!({
                                    "id": "inv-2026-0001",
                                    "seller_id": 7,
                                    "currency": "USD",
                                    "amount_nanos": 12500000000_i64,
                                    "status": "draft",
                                    "reference": ""
                                })),
                            ),
                            1 => (
                                StatusCode::BAD_REQUEST,
                                Json(json!({
                                    "error": {
                                        "message": "seller has no payout method configured",
                                        "type": "market_error"
                                    }
                                })),
                            ),
                            _ => (
                                StatusCode::CONFLICT,
                                Json(json!({
                                    "error": {
                                        "message": "seller already has an open invoice",
                                        "type": "market_error"
                                    }
                                })),
                            ),
                        }
                    }
                }),
            );

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base_url = format!("http://{}", listener.local_addr().unwrap());
            let mock_server = tokio::spawn(async move {
                let _ = axum::serve(listener, mock_router).await;
            });

            let app = App::open().await.unwrap();
            let router = crate::control::router(app.clone());

            // 1. Unbound node returns 400 cleanly.
            let unbound = router
                .clone()
                .oneshot(
                    Request::post("/api/earnings/withdraw")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(unbound.status(), StatusCode::BAD_REQUEST);

            // Bind seller node.
            let signing = SigningKey::from_bytes(&[11u8; 32]);
            let pubkey_b64 = base64::Engine::encode(
                &base64::engine::general_purpose::STANDARD,
                signing.verifying_key().as_bytes(),
            );
            *app.binding.write().await = Some(crate::config::Binding {
                gateway_url: base_url,
                node_id: "node-seller-42".into(),
                node_secret: "node-withdraw-secret".into(),
                gateway_public_key: pubkey_b64,
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });

            // 2. 201 Created success returns created draft Invoice JSON.
            let ok_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/earnings/withdraw")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(ok_resp.status(), StatusCode::CREATED);
            let ok_json: Value = serde_json::from_slice(
                &axum::body::to_bytes(ok_resp.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert_eq!(ok_json["id"], "inv-2026-0001");
            assert_eq!(ok_json["status"], "draft");
            assert_eq!(ok_json["amount_nanos"], 12500000000_i64);

            // 3. 400 missing payout method propagation with localized message.
            let bad_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/earnings/withdraw")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
            let bad_json: Value = serde_json::from_slice(
                &axum::body::to_bytes(bad_resp.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert!(
                bad_json["error"].as_str().unwrap_or("").contains("收款账号"),
                "expected localized payout method error, got: {bad_json}"
            );

            // 4. 409 existing open invoice propagation with localized message.
            let conflict_resp = router
                .oneshot(
                    Request::post("/api/earnings/withdraw")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(conflict_resp.status(), StatusCode::CONFLICT);
            let conflict_json: Value = serde_json::from_slice(
                &axum::body::to_bytes(conflict_resp.into_body(), 16384)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert!(
                conflict_json["error"]
                    .as_str()
                    .unwrap_or("")
                    .contains("待处理的提现账单"),
                "expected localized open invoice error, got: {conflict_json}"
            );

            mock_server.abort();
        });
    });
}

#[test]
fn earnings_api_propagates_withdrawable_nanos_and_currency() {
    crate::testenv::with_temp_data_dir("earnings-withdrawable", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{body::Body, http::Request, http::StatusCode, routing::get, Json, Router};
            use ed25519_dalek::SigningKey;
            use serde_json::{json, Value};
            use std::sync::{
                atomic::{AtomicUsize, Ordering},
                Arc,
            };
            use tower::ServiceExt;

            let call_idx = Arc::new(AtomicUsize::new(0));
            let call_idx_srv = call_idx.clone();
            let mock_router = Router::new().route(
                "/market/api/node/account",
                get(move || {
                    let idx = call_idx_srv.fetch_add(1, Ordering::SeqCst);
                    async move {
                        match idx {
                            0 => Json(json!({
                                "currency": "USD",
                                "pending_nanos": 709_120_i64,
                                "withdrawable_nanos": 709_120_i64,
                                "in_payout_nanos": 500_000_i64,
                                "total_paid_nanos": 1_000_000_i64,
                                "has_payout_method": false,
                                "invoices": [{
                                    "id": "inv-2026-paid",
                                    "currency": "USD",
                                    "amount_nanos": 1_709_120_i64,
                                    "settlement_nanos": 1_000_000_i64,
                                    "status": "paid",
                                    "reference": "tx-001"
                                }],
                                "requests": [],
                                "quotes": []
                            })),
                            1 => Json(json!({
                                "pending_nanos": 2_500_000_i64,
                                "invoices": [],
                                "requests": [],
                                "quotes": []
                            })),
                            2 => Json(json!({
                                "pending_nanos": 2_500_000_i64,
                                "invoices": [
                                    { "id": "inv-draft", "amount_nanos": 400_000_i64, "status": "draft" },
                                    { "id": "inv-approved", "amount_nanos": 300_000_i64, "status": "approved" },
                                    { "id": "inv-pending", "amount_nanos": 200_000_i64, "status": "pending" },
                                    { "id": "inv-paying", "amount_nanos": 100_000_i64, "status": "paying" },
                                    { "id": "inv-paid", "amount_nanos": 900_000_i64, "status": "paid" },
                                    { "id": "inv-void", "amount_nanos": 800_000_i64, "status": "void" }
                                ],
                                "requests": [],
                                "quotes": []
                            })),
                            _ => Json(json!({
                                "pending_nanos": 500_000_i64,
                                "invoices": [
                                    { "id": "inv-over", "amount_nanos": 900_000_i64, "status": "pending" }
                                ],
                                "requests": [],
                                "quotes": []
                            })),
                        }
                    }
                }),
            );

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base_url = format!("http://{}", listener.local_addr().unwrap());
            let mock_server = tokio::spawn(async move {
                let _ = axum::serve(listener, mock_router).await;
            });

            let app = App::open().await.unwrap();
            let signing = SigningKey::from_bytes(&[12u8; 32]);
            let pubkey_b64 = base64::Engine::encode(
                &base64::engine::general_purpose::STANDARD,
                signing.verifying_key().as_bytes(),
            );
            *app.binding.write().await = Some(crate::config::Binding {
                gateway_url: base_url,
                node_id: "node-earnings-7".into(),
                node_secret: "node-earnings-secret".into(),
                gateway_public_key: pubkey_b64,
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });
            let router = crate::control::router(app.clone());

            // 1. Explicit withdrawable_nanos, currency, and settlement_nanos forwarded verbatim.
            let resp1 = router
                .clone()
                .oneshot(
                    Request::get("/api/earnings")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp1.status(), StatusCode::OK);
            let body1: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp1.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert_eq!(body1["currency"], "USD");
            assert_eq!(body1["pending_nanos"], 709_120_i64);
            assert_eq!(body1["withdrawable_nanos"], 709_120_i64);
            assert_eq!(body1["in_payout_nanos"], 500_000_i64);
            assert_eq!(body1["total_paid_nanos"], 1_000_000_i64);
            assert_eq!(body1["has_payout_method"], false);
            assert_eq!(body1["invoices"][0]["settlement_nanos"], 1_000_000_i64);

            // 2. When legacy gateway omits withdrawable_nanos & currency, propagate fallbacks.
            let resp2 = router
                .clone()
                .oneshot(
                    Request::get("/api/earnings")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp2.status(), StatusCode::OK);
            let body2: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp2.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert_eq!(body2["currency"], "USD");
            assert_eq!(body2["pending_nanos"], 2_500_000_i64);
            assert_eq!(body2["withdrawable_nanos"], 2_500_000_i64);

            // 3. Legacy gateway with open invoices subtracts draft/approved/pending/paying (ignores paid/void).
            let resp3 = router
                .clone()
                .oneshot(
                    Request::get("/api/earnings")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp3.status(), StatusCode::OK);
            let body3: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp3.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert_eq!(body3["pending_nanos"], 2_500_000_i64);
            assert_eq!(body3["withdrawable_nanos"], 1_500_000_i64);

            // 4. Legacy gateway clamps withdrawable_nanos at 0 if open invoices exceed pending_nanos.
            let resp4 = router
                .oneshot(
                    Request::get("/api/earnings")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp4.status(), StatusCode::OK);
            let body4: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp4.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert_eq!(body4["withdrawable_nanos"], 0_i64);

            mock_server.abort();
        });
    });
}

#[test]
fn use_kind_accounting_purity_and_token_minutes_idempotency() {
    crate::testenv::with_temp_data_dir("use-kind-accounting-purity", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = App::open_for_mode(false).await.unwrap();
            let ts = crate::state::now();

            let cases = [
                ("rec-local", false, Some(crate::state::UseKind::Local), 100, 50),
                ("rec-cat-free", false, Some(crate::state::UseKind::CatBuyerSelfFree), 200, 100),
                ("rec-cat-paid", false, Some(crate::state::UseKind::CatBuyerMarketPaid), 300, 150),
                ("rec-priv-self", true, Some(crate::state::UseKind::PrivateSelf), 400, 200),
                ("rec-pub-mkt", true, Some(crate::state::UseKind::PublicMarket), 500, 250),
                ("rec-legacy-mkt", true, None, 100, 50),
                ("rec-legacy-loc", false, None, 900, 900),
            ];
            for (id, gateway, use_kind, inp, out) in cases {
                app.add_record(crate::state::LocalRecord {
                    id: id.into(),
                    model: "gpt-5.4".into(),
                    status: "ok".into(),
                    input_tokens: inp,
                    output_tokens: out,
                    at: ts,
                    gateway,
                    use_kind,
                    ..Default::default()
                })
                .await;
            }

            // ONLY PublicMarket (750) + legacy gateway=true (150) = 900!
            assert_eq!(app.today_market_tokens(), 900);
            let (_, midnight) = crate::state::local_date_key_and_midnight();
            let db_sum = crate::token_usage::sum_market_tokens_since(&app.store.pool, midnight)
                .await
                .unwrap();
            assert_eq!(db_sum, 900);

            // Re-saving duplicate record ID must NOT double-increment token_minutes or daily_market_tokens!
            let (before_reqs, before_in): (i64, i64) = sqlx::query_as(
                "SELECT SUM(requests), SUM(input) FROM token_minutes",
            )
            .fetch_one(&app.store.pool)
            .await
            .unwrap();

            app.add_record(crate::state::LocalRecord {
                id: "rec-pub-mkt".into(),
                model: "gpt-5.4".into(),
                status: "ok".into(),
                input_tokens: 500,
                output_tokens: 250,
                at: ts,
                gateway: true,
                use_kind: Some(crate::state::UseKind::PublicMarket),
                ..Default::default()
            })
            .await;

            let (after_reqs, after_in): (i64, i64) = sqlx::query_as(
                "SELECT SUM(requests), SUM(input) FROM token_minutes",
            )
            .fetch_one(&app.store.pool)
            .await
            .unwrap();
            assert_eq!(after_reqs, before_reqs, "duplicate record ID must not double-increment token_minutes.requests");
            assert_eq!(after_in, before_in, "duplicate record ID must not double-increment token_minutes.input");
            assert_eq!(app.today_market_tokens(), 900, "duplicate record ID must not double-increment today_market_tokens");
            let dup_count = app
                .records
                .lock()
                .unwrap()
                .iter()
                .filter(|r| r.id == "rec-pub-mkt")
                .count();
            assert_eq!(dup_count, 1, "duplicate record ID must not be pushed twice into in-memory recent records");
        });
    });
}
