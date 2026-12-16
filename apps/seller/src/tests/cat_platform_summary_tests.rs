#[test]
fn cat_platform_account_summary_covers_global_override_isolation_and_bridge_state() {
    crate::testenv::with_temp_data_dir("cat-platform-account-summary", || {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            use crate::config::Binding;
            use crate::state::App;
            use axum::{
                body::Body,
                http::{HeaderMap, Request, StatusCode},
                response::IntoResponse,
                routing::get,
                Json, Router,
            };
            use base64::{engine::general_purpose::STANDARD as B64, Engine};
            use ed25519_dalek::SigningKey;
            use serde_json::{json, Value};
            use std::sync::{Arc, Mutex};
            use tower::ServiceExt;

            let gw_a_auths: Arc<Mutex<Vec<(String, String, String)>>> =
                Arc::new(Mutex::new(Vec::new()));
            let gw_a_log_bal = Arc::clone(&gw_a_auths);
            let gw_a_log_mod = Arc::clone(&gw_a_auths);

            let gw_a_router = Router::new()
                .route(
                    "/market/api/balance",
                    get(move |headers: HeaderMap| {
                        let log = Arc::clone(&gw_a_log_bal);
                        async move {
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            let ua = headers
                                .get("user-agent")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            log.lock().unwrap().push(("/market/api/balance".into(), auth.clone(), ua));
                            if auth != "Bearer sk-buyer-global-7788" {
                                return StatusCode::UNAUTHORIZED.into_response();
                            }
                            Json(json!({
                                "display_name": "  chaos  ",
                                "currency": "USD",
                                "balance_usd": 18.75,
                                "remaining": 12.5,
                                "used_usd": 31.25,
                                "total_recharged_usd": 50.0,
                                "token_unlimited": false
                            }))
                            .into_response()
                        }
                    }),
                )
                .route(
                    "/market/api/buyer/models",
                    get(move |headers: HeaderMap| {
                        let log = Arc::clone(&gw_a_log_mod);
                        async move {
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            let ua = headers
                                .get("user-agent")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            log.lock().unwrap().push(("/market/api/buyer/models".into(), auth.clone(), ua));
                            if auth != "Bearer sk-buyer-global-7788" {
                                return StatusCode::UNAUTHORIZED.into_response();
                            }
                            Json(json!({
                                "currency": "USD",
                                "allow_paid_fallback": false,
                                "self_free": [
                                    {"id": "my/gpt-5.4", "canonical_model": "gpt-5.4"},
                                    {"id": "my/claude-sonnet", "canonical_model": "claude-sonnet"}
                                ],
                                "market_paid": [
                                    {"id": "gpt-5.4", "canonical_model": "gpt-5.4"}
                                ]
                            }))
                            .into_response()
                        }
                    }),
                );

            let gw_a_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let gw_a_origin = format!("http://{}", gw_a_listener.local_addr().unwrap());
            let gw_a_server = tokio::spawn(async move {
                let _ = axum::serve(gw_a_listener, gw_a_router).await;
            });

            let gw_b_auths: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
            let gw_b_log_bal = Arc::clone(&gw_b_auths);
            let gw_b_log_mod = Arc::clone(&gw_b_auths);

            let gw_b_router = Router::new()
                .route(
                    "/market/api/balance",
                    get(move |headers: HeaderMap| {
                        let log = Arc::clone(&gw_b_log_bal);
                        async move {
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            log.lock().unwrap().push(auth.clone());
                            if auth != "Bearer sk-buyer-override-4455" {
                                return StatusCode::UNAUTHORIZED.into_response();
                            }
                            Json(json!({
                                "currency": "USDT",
                                "unlimited": true
                            }))
                            .into_response()
                        }
                    }),
                )
                .route(
                    "/market/api/buyer/models",
                    get(move |headers: HeaderMap| {
                        let log = Arc::clone(&gw_b_log_mod);
                        async move {
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            log.lock().unwrap().push(auth.clone());
                            if auth != "Bearer sk-buyer-override-4455" {
                                return StatusCode::UNAUTHORIZED.into_response();
                            }
                            Json(json!({
                                "currency": "USDT",
                                "allow_paid_fallback": true,
                                "self_free": [],
                                "market_paid": [
                                    {"id": "gpt-5.4"},
                                    {"id": "claude-sonnet-4"},
                                    {"id": "gemini-2.5-pro"}
                                ]
                            }))
                            .into_response()
                        }
                    }),
                );

            let gw_b_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let gw_b_origin = format!("http://{}", gw_b_listener.local_addr().unwrap());
            let gw_b_server = tokio::spawn(async move {
                let _ = axum::serve(gw_b_listener, gw_b_router).await;
            });

            let app = App::open().await.unwrap();
            let signing = SigningKey::from_bytes(&[73u8; 32]);
            let pubkey_b64 = B64.encode(signing.verifying_key().to_bytes());
            *app.binding.write().await = Some(Binding {
                gateway_url: gw_a_origin.clone(),
                node_id: "node-summary-1".into(),
                node_secret: "secret-node-only-do-not-leak".into(),
                gateway_public_key: pubkey_b64,
                currency: "USD".into(),
                owner_user_id: Some(7),
                node_name: None,
            });
            {
                let mut cfg = app.config.write().await;
                cfg.private_bridge_paused = true;
                cfg.cat_relay.gateway_url = gw_a_origin.clone();
            }

            // Seed connections: 2 enabled private-bridge, 1 disabled private-bridge, 1 regular,
            // plus 2 CatPlatform connections (override on gw_b, and global on gw_b for origin isolation).
            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "pb-conn-1",
                        "label": "PB One",
                        "base": "https://api.openai.com/v1/",
                        "protocol": "chat_completions",
                        "models": ["gpt-4o"],
                        "key": "sk-1",
                        "enabled": true,
                        "private_bridge_enabled": true
                    },
                    {
                        "id": "pb-conn-2",
                        "label": "PB Two",
                        "base": "https://api.anthropic.com/",
                        "protocol": "messages",
                        "models": ["claude-sonnet-4-5"],
                        "key": "sk-2",
                        "enabled": true,
                        "private_bridge_enabled": true
                    },
                    {
                        "id": "pb-conn-disabled",
                        "label": "PB Disabled",
                        "base": "https://api.openai.com/v1/",
                        "protocol": "chat_completions",
                        "models": ["gpt-4o-mini"],
                        "key": "sk-3",
                        "enabled": false,
                        "private_bridge_enabled": true
                    },
                    {
                        "id": "cat-override-b",
                        "label": "CAT B Override",
                        "base": gw_b_origin,
                        "protocol": "cat_platform",
                        "models": ["gpt-5.4"],
                        "key": "",
                        "cat_key_mode": "override",
                        "enabled": true,
                        "private_bridge_enabled": false
                    },
                    {
                        "id": "cat-global-wrong-origin",
                        "label": "CAT B Global",
                        "base": gw_b_origin,
                        "protocol": "cat_platform",
                        "models": ["gpt-5.4"],
                        "key": "",
                        "cat_key_mode": "global",
                        "enabled": true,
                        "private_bridge_enabled": false
                    }
                ])
                .to_string(),
            )
            .unwrap();
            crate::keychain::set(
                &crate::connections::cat_platform_key_ref("cat-override-b"),
                "sk-buyer-override-4455",
            )
            .unwrap();

            let router = crate::control::router(Arc::clone(&app));

            // 1. No global buyer key configured -> MUST NOT fall back to binding.node_secret!
            let resp1 = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp1.status(), StatusCode::OK);
            let raw1 = String::from_utf8(
                axum::body::to_bytes(resp1.into_body(), usize::MAX)
                    .await
                    .unwrap()
                    .to_vec(),
            )
            .unwrap();
            assert!(!raw1.contains("secret-node-only-do-not-leak"));
            let v1: Value = serde_json::from_str(&raw1).unwrap();
            assert_eq!(v1["configured"], json!(false));
            assert_eq!(v1["gateway_url"], json!(gw_a_origin));
            assert_eq!(v1["display_name"], json!(null));
            assert_eq!(v1["balance_ok"], json!(false));
            assert_eq!(v1["preferences_ok"], json!(false));
            assert_eq!(v1["bound"], json!(true));
            assert_eq!(v1["bound_node_id"], json!("node-summary-1"));
            assert_eq!(v1["bound_gateway_url"], json!(gw_a_origin));
            assert_eq!(v1["private_bridge_paused"], json!(true));
            assert_eq!(v1["private_bridge_enabled_count"], json!(2));
            assert!(
                gw_a_auths.lock().unwrap().is_empty(),
                "account-summary must NEVER call upstream with binding.node_secret"
            );

            // 2. Configure global buyer key for gw_a and unpause private bridge.
            crate::keychain::set(
                crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF,
                "sk-buyer-global-7788",
            )
            .unwrap();
            crate::keychain::set(
                crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF,
                &gw_a_origin,
            )
            .unwrap();
            let unpause = router
                .clone()
                .oneshot(
                    Request::put("/api/private-bridge/pause")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"paused": false}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(unpause.status(), StatusCode::OK);

            let resp2 = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp2.status(), StatusCode::OK);
            let raw2 = String::from_utf8(
                axum::body::to_bytes(resp2.into_body(), usize::MAX)
                    .await
                    .unwrap()
                    .to_vec(),
            )
            .unwrap();
            assert!(!raw2.contains("sk-buyer-global-7788"));
            assert!(!raw2.contains("secret-node-only-do-not-leak"));
            let v2: Value = serde_json::from_str(&raw2).unwrap();
            assert_eq!(v2["configured"], json!(true));
            assert_eq!(v2["display_name"], json!("chaos"));
            assert_eq!(v2["balance_ok"], json!(true));
            assert_eq!(v2["balance_usd"], json!(18.75));
            assert_eq!(v2["remaining_usd"], json!(12.5));
            assert_eq!(v2["used_usd"], json!(31.25));
            assert_eq!(v2["total_recharged_usd"], json!(50.0));
            assert_eq!(v2["unlimited"], json!(false));
            assert_eq!(v2["currency"], json!("USD"));
            assert_eq!(v2["preferences_ok"], json!(true));
            assert_eq!(v2["allow_paid_fallback"], json!(false));
            assert_eq!(v2["self_free_count"], json!(2));
            assert_eq!(v2["market_paid_count"], json!(1));
            assert_eq!(v2["private_bridge_paused"], json!(false));
            assert_eq!(v2["private_bridge_enabled_count"], json!(2));
            {
                let calls = gw_a_auths.lock().unwrap();
                assert_eq!(calls.len(), 2);
                assert!(calls.iter().all(|(_, auth, ua)| {
                    auth == "Bearer sk-buyer-global-7788" && ua == "ModelCat/0.2"
                }));
            }

            // 3. Per-connection Override key on gw_b.
            let resp3 = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary?connection_id=cat-override-b")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp3.status(), StatusCode::OK);
            let raw3 = String::from_utf8(
                axum::body::to_bytes(resp3.into_body(), usize::MAX)
                    .await
                    .unwrap()
                    .to_vec(),
            )
            .unwrap();
            assert!(!raw3.contains("sk-buyer-override-4455"));
            assert!(!raw3.contains("sk-buyer-global-7788"));
            let v3: Value = serde_json::from_str(&raw3).unwrap();
            assert_eq!(v3["configured"], json!(true));
            assert_eq!(v3["gateway_url"], json!(gw_b_origin));
            assert_eq!(v3["display_name"], json!(null));
            assert_eq!(v3["balance_ok"], json!(true));
            assert_eq!(v3["used_usd"], json!(null));
            assert_eq!(v3["total_recharged_usd"], json!(null));
            assert_eq!(v3["unlimited"], json!(true));
            assert_eq!(v3["currency"], json!("USDT"));
            assert_eq!(v3["preferences_ok"], json!(true));
            assert_eq!(v3["allow_paid_fallback"], json!(true));
            assert_eq!(v3["self_free_count"], json!(0));
            assert_eq!(v3["market_paid_count"], json!(3));
            {
                let calls = gw_b_auths.lock().unwrap();
                assert_eq!(calls.len(), 2);
                assert!(calls.iter().all(|a| a == "Bearer sk-buyer-override-4455"));
            }

            // 4. Origin isolation: Global mode connection targeting gw_b MUST NOT send gw_a global key!
            gw_b_auths.lock().unwrap().clear();
            let resp4 = router
                .clone()
                .oneshot(
                    Request::get(
                        "/api/cat-platform/account-summary?connection_id=cat-global-wrong-origin",
                    )
                    .header("authorization", format!("Bearer {}", app.token))
                    .body(Body::empty())
                    .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp4.status(), StatusCode::OK);
            let v4: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp4.into_body(), usize::MAX)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(v4["configured"], json!(false));
            assert_eq!(v4["gateway_url"], json!(gw_b_origin));
            assert_eq!(v4["balance_ok"], json!(false));
            assert!(
                gw_b_auths.lock().unwrap().is_empty(),
                "origin-mismatched global CAT key must NEVER be sent to gw_b"
            );

            // 5. Unknown & non-CAT connection IDs return 404 / 400.
            let resp_missing = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary?connection_id=does-not-exist")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_missing.status(), StatusCode::NOT_FOUND);

            let resp_non_cat = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary?connection_id=pb-conn-1")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_non_cat.status(), StatusCode::BAD_REQUEST);

            gw_a_server.abort();
            gw_b_server.abort();
        });
    });
}

#[test]
fn cat_platform_account_summary_hardening_disabled_parsing_and_config_origin_clear() {
    crate::testenv::with_temp_data_dir("cat-summary-hardening", || {
        use crate::state::App;
        use axum::{
            body::Body,
            http::{Request, StatusCode},
            Json, Router,
        };
        use serde_json::{json, Value};
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        use tower::ServiceExt;

        // 1. Unit-test parse_cat_platform_remote_summary edge cases:
        //    - never fall back from used_usd/total_recharged_usd to raw quota-unit total_used/total_granted
        //    - empty obj and currency validation
        let fallback_parsed = crate::connections::parse_cat_platform_remote_summary(
            Some(&json!({
                "balance_usd": null,
                "total_available": 18.5,
                "remaining": null,
                "remaining_usd": 9.25,
                "used_usd": null,
                "total_used": 6_750_000,
                "total_recharged_usd": null,
                "total_granted": 25_250_000,
                "unlimited": null,
                "token_unlimited": true,
                "currency": "USDT",
            })),
            None,
        );
        assert!(fallback_parsed.balance_ok);
        assert_eq!(fallback_parsed.balance_usd, Some(18.5));
        assert_eq!(fallback_parsed.remaining_usd, Some(9.25));
        assert_eq!(fallback_parsed.used_usd, None);
        assert_eq!(fallback_parsed.total_recharged_usd, None);
        assert!(fallback_parsed.unlimited);
        assert_eq!(fallback_parsed.currency, "USDT");

        let explicit_usd_parsed = crate::connections::parse_cat_platform_remote_summary(
            Some(&json!({
                "balance_usd": 12.34,
                "remaining": 5.0,
                "used_usd": 6.75,
                "total_recharged_usd": 25.25,
                "total_used": 9_999_999,
                "total_granted": 88_888_888,
                "currency": "USD",
            })),
            None,
        );
        assert!(explicit_usd_parsed.balance_ok);
        assert_eq!(explicit_usd_parsed.balance_usd, Some(12.34));
        assert_eq!(explicit_usd_parsed.remaining_usd, Some(5.0));
        assert_eq!(explicit_usd_parsed.used_usd, Some(6.75));
        assert_eq!(explicit_usd_parsed.total_recharged_usd, Some(25.25));

        let empty_parsed = crate::connections::parse_cat_platform_remote_summary(
            Some(&json!({})),
            Some(&json!({"currency": "usd"})),
        );
        assert!(!empty_parsed.balance_ok);
        assert_eq!(empty_parsed.used_usd, None);
        assert_eq!(empty_parsed.total_recharged_usd, None);
        assert_eq!(empty_parsed.currency, "USD");

        let bad_cur_parsed = crate::connections::parse_cat_platform_remote_summary(
            Some(&json!({
                "balance_usd": "not-a-number",
                "remaining": 4.0,
                "currency": "ABCDEFGHIJKLM",
            })),
            Some(&json!({"currency": "$USD"})),
        );
        assert!(bad_cur_parsed.balance_ok);
        assert_eq!(bad_cur_parsed.balance_usd, None);
        assert_eq!(bad_cur_parsed.remaining_usd, Some(4.0));
        assert_eq!(bad_cur_parsed.currency, "USD");

        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let upstream_hits = Arc::new(AtomicUsize::new(0));
            let hits_clone = Arc::clone(&upstream_hits);
            let mock_router = Router::new().fallback(move || {
                let hits = Arc::clone(&hits_clone);
                async move {
                    hits.fetch_add(1, Ordering::SeqCst);
                    Json(json!({"balance_usd": 99.0, "currency": "USD"}))
                }
            });
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let server = tokio::spawn(async move {
                let _ = axum::serve(listener, mock_router).await;
            });

            let app = App::open().await.unwrap();
            {
                let mut cfg = app.config.write().await;
                cfg.private_bridge_paused = true;
                cfg.cat_relay.gateway_url = origin.clone();
            }

            crate::keychain::set(
                crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF,
                "sk-global-origin-bound",
            )
            .unwrap();
            crate::keychain::set(
                crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF,
                &origin,
            )
            .unwrap();

            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "cat-disabled-1",
                        "label": "Disabled CAT",
                        "base": origin,
                        "protocol": "cat_platform",
                        "models": ["gpt-4o"],
                        "key": "",
                        "cat_key_mode": "global",
                        "enabled": false,
                        "private_bridge_enabled": false
                    },
                    {
                        "id": "pb-enabled-1",
                        "label": "Local OpenAI",
                        "base": "https://api.openai.com/v1/",
                        "protocol": "responses",
                        "models": ["gpt-5"],
                        "key": "sk-openai",
                        "enabled": true,
                        "private_bridge_enabled": true
                    }
                ])
                .to_string(),
            )
            .unwrap();

            let router = crate::control::router(Arc::clone(&app));

            // 2. Disabled CAT platform connection MUST skip remote fetch.
            let resp_disabled = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary?connection_id=cat-disabled-1")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_disabled.status(), StatusCode::OK);
            let v_disabled: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp_disabled.into_body(), usize::MAX)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(v_disabled["configured"], json!(false));
            assert_eq!(v_disabled["balance_ok"], json!(false));
            assert_eq!(
                upstream_hits.load(Ordering::SeqCst),
                0,
                "disabled CAT connection must not query remote CAT endpoints"
            );

            // 3. GET /api/cat-relay/config & /api/status return local bridge state immediately.
            let resp_relay_cfg = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_relay_cfg.status(), StatusCode::OK);
            let v_relay_cfg: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp_relay_cfg.into_body(), usize::MAX)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(v_relay_cfg["bound"], json!(false));
            assert_eq!(v_relay_cfg["private_bridge_paused"], json!(true));
            assert_eq!(v_relay_cfg["private_bridge_enabled_count"], json!(1));

            let resp_status = router
                .clone()
                .oneshot(
                    Request::get("/api/status")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_status.status(), StatusCode::OK);
            let v_status: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp_status.into_body(), usize::MAX)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(v_status["private_bridge_enabled_count"], json!(1));

            // 4. POST /api/config changing effective cat_relay.gateway_url origin clears global key + origin ref.
            let mut next_cfg = app.config.read().await.clone();
            next_cfg.cat_relay.gateway_url = "https://other-cat.example.com".to_owned();
            let resp_save_cfg = router
                .clone()
                .oneshot(
                    Request::post("/api/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(serde_json::to_string(&next_cfg).unwrap()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_save_cfg.status(), StatusCode::OK);
            assert_eq!(
                crate::keychain::get(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF).unwrap(),
                None,
                "changing effective cat_relay.gateway_url via POST /api/config must clear global CAT key"
            );
            assert_eq!(
                crate::keychain::get(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF).unwrap(),
                None,
                "changing effective cat_relay.gateway_url via POST /api/config must clear global CAT key origin"
            );

            server.abort();
        });
    });
}

#[test]
fn cat_platform_account_summary_syncs_global_models_and_preserves_override() {
    crate::testenv::with_temp_data_dir("cat-summary-model-sync", || {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            use crate::state::App;
            use axum::{
                body::Body,
                http::{HeaderMap, Request, StatusCode},
                response::IntoResponse,
                routing::get,
                Json, Router,
            };
            use serde_json::{json, Value};
            use std::sync::{
                atomic::{AtomicUsize, Ordering},
                Arc,
            };
            use tower::ServiceExt;

            let phase = Arc::new(AtomicUsize::new(0));
            let phase_models = Arc::clone(&phase);

            let gw_router = Router::new()
                .route(
                    "/market/api/balance",
                    get(|| async {
                        Json(json!({
                            "currency": "USD",
                            "balance_usd": 25.0,
                            "remaining": 20.0
                        }))
                        .into_response()
                    }),
                )
                .route(
                    "/market/api/buyer/models",
                    get(move |headers: HeaderMap| {
                        let phase_ref = Arc::clone(&phase_models);
                        async move {
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("");
                            if auth == "Bearer sk-override-key-999" {
                                return Json(json!({
                                    "currency": "USD",
                                    "allow_paid_fallback": true,
                                    "self_free": [],
                                    "market_paid": [
                                        {"id": "override-live-model", "canonical_model": "override-live-model", "wire": "responses"}
                                    ]
                                }))
                                .into_response();
                            }
                            if auth != "Bearer sk-global-key-111" {
                                return StatusCode::UNAUTHORIZED.into_response();
                            }
                            match phase_ref.load(Ordering::SeqCst) {
                                0 => Json(json!({
                                    "currency": "USD",
                                    "allow_paid_fallback": true,
                                    "self_free": [],
                                    "market_paid": []
                                }))
                                .into_response(),
                                _ => Json(json!({
                                    "currency": "USD",
                                    "allow_paid_fallback": true,
                                    "self_free": [
                                        {"id": "my/gpt-5.4", "canonical_model": "gpt-5.4", "wire": "responses"}
                                    ],
                                    "market_paid": [
                                        {"id": "claude-sonnet-4", "canonical_model": "claude-sonnet-4", "wire": "messages", "ask_input_micros_per_m": 3000000, "ask_output_micros_per_m": 15000000},
                                        {"id": "gemini-2.5-pro", "canonical_model": "gemini-2.5-pro", "wire": "gemini"}
                                    ]
                                }))
                                .into_response(),
                            }
                        }
                    }),
                );

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let server = tokio::spawn(async move {
                let _ = axum::serve(listener, gw_router).await;
            });

            let app = App::open().await.unwrap();
            {
                let mut cfg = app.config.write().await;
                cfg.cat_relay.gateway_url = origin.clone();
            }
            crate::keychain::set(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF, "sk-global-key-111")
                .unwrap();
            crate::keychain::set(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF, &origin)
                .unwrap();

            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "cat-global-1",
                        "label": "CAT 平台",
                        "base": origin,
                        "protocol": "cat_platform",
                        "models": [],
                        "cat_models": [],
                        "key": "",
                        "cat_key_mode": "global",
                        "enabled": true,
                        "private_bridge_enabled": false
                    },
                    {
                        "id": "cat-override-1",
                        "label": "CAT 独立买家",
                        "base": origin,
                        "protocol": "cat_platform",
                        "models": ["override-cached-model"],
                        "cat_models": [
                            {
                                "route_id": "market_paid:override-cached-model:responses",
                                "model": "override-cached-model",
                                "invoke_model": "override-cached-model",
                                "wire": "responses",
                                "source": "market_paid",
                                "online": true,
                                "available": true,
                                "currency": "USD"
                            }
                        ],
                        "key": "",
                        "cat_key_mode": "override",
                        "enabled": true,
                        "private_bridge_enabled": false
                    }
                ])
                .to_string(),
            )
            .unwrap();
            crate::keychain::set(
                &crate::connections::cat_platform_key_ref("cat-override-1"),
                "sk-override-key-999",
            )
            .unwrap();

            let router = crate::control::router(Arc::clone(&app));

            // 1. Phase 0: 0 online models -> no change needed, models_synced is false.
            let resp0 = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp0.status(), StatusCode::OK);
            let v0: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp0.into_body(), usize::MAX)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(v0["models_synced"], json!(false));
            assert_eq!(v0["self_free_count"], json!(0));
            assert_eq!(v0["market_paid_count"], json!(0));

            let global_before = crate::connections::find_by_id("cat-global-1").unwrap();
            assert!(global_before.cat_models.is_empty());

            // 2. Phase 1: CAT gateway now serves 3 online models (1 self_free + 2 market_paid).
            phase.store(1, Ordering::SeqCst);
            let resp1 = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp1.status(), StatusCode::OK);
            let v1: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp1.into_body(), usize::MAX)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(v1["models_synced"], json!(true));
            assert_eq!(v1["self_free_count"], json!(1));
            assert_eq!(v1["market_paid_count"], json!(2));

            let global_after = crate::connections::find_by_id("cat-global-1").unwrap();
            assert_eq!(global_after.cat_models.len(), 3);
            assert_eq!(
                global_after.models,
                vec![
                    "gpt-5.4".to_owned(),
                    "claude-sonnet-4".to_owned(),
                    "gemini-2.5-pro".to_owned()
                ]
            );
            assert_eq!(global_after.cat_models[0].invoke_model, "my/gpt-5.4");

            // Override-key connection MUST NOT be overwritten!
            let override_after = crate::connections::find_by_id("cat-override-1").unwrap();
            assert_eq!(override_after.models, vec!["override-cached-model".to_owned()]);
            assert_eq!(override_after.cat_models.len(), 1);
            assert_eq!(override_after.cat_models[0].model, "override-cached-model");

            // 3. Repeat in phase 1 -> models unchanged, models_synced is false (no redundant write).
            let resp2 = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp2.status(), StatusCode::OK);
            let v2: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp2.into_body(), usize::MAX)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(v2["models_synced"], json!(false));

            // 4. Querying summary for the override connection MUST NOT mutate global or override cached models.
            let resp3 = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary?connection_id=cat-override-1")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp3.status(), StatusCode::OK);
            let v3: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp3.into_body(), usize::MAX)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(v3["models_synced"], json!(false));
            let global_still = crate::connections::find_by_id("cat-global-1").unwrap();
            assert_eq!(global_still.cat_models.len(), 3);
            let override_still = crate::connections::find_by_id("cat-override-1").unwrap();
            assert_eq!(override_still.models, vec!["override-cached-model".to_owned()]);

            server.abort();
        });
    });
}

#[test]
fn parse_cat_platform_remote_summary_counts_only_online_routable_models() {
    use serde_json::json;

    // 1. Native self_free / market_paid lanes: exclude online=false, paused=true, available=false;
    //    keep online=true and omitted online for backwards compatibility.
    let native = crate::connections::parse_cat_platform_remote_summary(
        None,
        Some(&json!({
            "currency": "USD",
            "allow_paid_fallback": true,
            "self_free": [
                {"id": "my/gpt-5.4", "online": true},
                {"id": "my/legacy-omitted"},
                {"id": "my/offline-self", "online": false},
                {"id": "my/paused-self", "online": true, "paused": true},
                {"id": "my/unavailable-self", "online": true, "available": false}
            ],
            "market_paid": [
                {"id": "gpt-5.4", "online": true},
                {"id": "claude-sonnet-4"},
                {"id": "gemini-2.5-pro", "online": true, "available": true},
                {"id": "offline-priced-1", "online": false},
                {"id": "offline-priced-2", "online": false, "available": false},
                {"id": "paused-priced", "paused": true}
            ]
        })),
    );
    assert_eq!(native.self_free_count, 2);
    assert_eq!(native.market_paid_count, 3);
    assert_eq!(native.models.as_ref().map(|m| m.len()), Some(11));

    // 2. Fallback models/data array: same online/routable filtering.
    let fallback = crate::connections::parse_cat_platform_remote_summary(
        None,
        Some(&json!({
            "models": [
                {"id": "my/self-online", "online": true},
                {"id": "my/self-offline", "online": false},
                {"id": "paid-online", "online": true},
                {"id": "paid-omitted"},
                {"id": "paid-offline", "online": false},
                {"id": "paid-paused", "paused": true}
            ]
        })),
    );
    assert_eq!(fallback.self_free_count, 1);
    assert_eq!(fallback.market_paid_count, 2);

    // 3. Malformed payload with non-array lane keys must NOT parse as an empty catalog
    //    (otherwise a malformed 200 response would wipe saved CAT platform routes).
    let malformed = crate::connections::parse_cat_platform_remote_summary(
        None,
        Some(&json!({"self_free": null})),
    );
    assert_eq!(malformed.self_free_count, 0);
    assert_eq!(malformed.market_paid_count, 0);
    assert!(
        malformed.models.is_none(),
        "non-array self_free:null must not produce an empty catalog"
    );
}

#[test]
fn parse_cat_platform_remote_summary_extracts_trimmed_display_name() {
    use serde_json::json;

    let named = crate::connections::parse_cat_platform_remote_summary(
        Some(&json!({"display_name": "  chaos  ", "balance_usd": 4.6, "currency": "USD"})),
        None,
    );
    assert_eq!(named.display_name.as_deref(), Some("chaos"));
    assert!(named.balance_ok);

    let cjk = crate::connections::parse_cat_platform_remote_summary(
        Some(&json!({"display_name": " 小明 ", "balance_usd": 999.99})),
        None,
    );
    assert_eq!(cjk.display_name.as_deref(), Some("小明"));

    let blank = crate::connections::parse_cat_platform_remote_summary(
        Some(&json!({"display_name": "   ", "balance_usd": 1.0})),
        None,
    );
    assert_eq!(blank.display_name, None);

    let omitted = crate::connections::parse_cat_platform_remote_summary(
        Some(&json!({"balance_usd": 1.0})),
        None,
    );
    assert_eq!(omitted.display_name, None);
}

#[test]
fn cat_platform_sync_ignores_stale_generation_and_preserves_newer_catalog() {
    crate::testenv::with_temp_data_dir("cat-sync-stale-gen", || {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            use crate::state::App;
            use std::sync::atomic::Ordering;

            let app = App::open_for_mode(false).await.unwrap();
            let gw = "https://cat.example.com";
            {
                let mut cfg = app.config.write().await;
                cfg.cat_relay.gateway_url = gw.to_owned();
            }
            crate::keychain::set(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF, "sk-global-1").unwrap();

            // Seed a CAT platform connection with newer models.
            let newer = vec![crate::connections::CatModel {
                route_id: "market_paid:gpt-5.4:responses".to_owned(),
                model: "gpt-5.4".to_owned(),
                invoke_model: "gpt-5.4".to_owned(),
                wire: "responses".to_owned(),
                source: crate::connections::CatModelSource::MarketPaid,
                online: true,
                available: true,
                ask_input_micros_per_m: None,
                ask_output_micros_per_m: None,
                currency: "USD".to_owned(),
            }];
            let conn: crate::connections::Connection = serde_json::from_value(serde_json::json!({
                "id": "cat-global-1",
                "label": "CAT 平台",
                "base": gw,
                "protocol": "cat_platform",
                "key": "",
                "models": ["gpt-5.4"],
                "enabled": true,
                "private_bridge_enabled": false,
                "cat_models": newer,
                "cat_key_mode": "global"
            }))
            .unwrap();
            crate::connections::persist(&[conn]).unwrap();

            // Simulate a slow summary that started at gen 0 while a newer catalog advanced gen to 1.
            let stale_gen = app.cat_catalog_gen.load(Ordering::SeqCst);
            app.cat_catalog_gen.fetch_add(1, Ordering::SeqCst);

            let synced = crate::connections::sync_global_cat_platform_models(
                &app,
                gw,
                "sk-global-1",
                &[],
                stale_gen,
            )
            .await;
            assert!(!synced, "stale summary generation must not overwrite newer catalog");
            let saved = crate::connections::saved().unwrap();
            assert_eq!(saved[0].cat_models, newer);
        });
    });
}
