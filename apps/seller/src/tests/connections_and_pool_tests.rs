use crate::{
    config::{Binding, Config, Offer},
    state::App,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::SigningKey;
use serde_json::json;

#[test]
fn available_models_never_deadlocks_under_concurrent_config_and_ollama_writes() {
    crate::testenv::with_temp_data_dir("rwlock-deadlock-regression", || {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let mut cfg = app.config.read().await.clone();
                cfg.paused = false;
                cfg.offers = vec![
                    Offer {
                        model: "claude-sonnet".into(),
                        provider: "claude".into(),
                        upstream_model: "claude-api/claude-sonnet-4-5".into(),
                        input_price_per_m: "3".into(),
                        output_price_per_m: "15".into(),
                        enabled: true,
                        wire: "messages".into(),
                        use_platform_bid: true,
                        source_kind: "anthropic_api".into(),
                    },
                    Offer {
                        model: "custom-model".into(),
                        provider: "custom".into(),
                        upstream_model: "gpt-4o".into(),
                        input_price_per_m: "2.5".into(),
                        output_price_per_m: "10".into(),
                        enabled: true,
                        wire: "responses".into(),
                        use_platform_bid: true,
                        source_kind: "openai_api".into(),
                    },
                ];
                *app.config.write().await = cfg;
                *app.ollama_models.write().await = vec![crate::ollama::Model {
                    origin: "http://127.0.0.1:11434/".into(),
                    name: "llama3".into(),
                }];

                let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
                let w1_app = app.clone();
                let w1_stop = stop.clone();
                let cfg_writer = tokio::spawn(async move {
                    while !w1_stop.load(std::sync::atomic::Ordering::Relaxed) {
                        let mut g = w1_app.config.write().await;
                        g.concurrency = if g.concurrency == 2 { 3 } else { 2 };
                        drop(g);
                        tokio::task::yield_now().await;
                    }
                });
                let w2_app = app.clone();
                let w2_stop = stop.clone();
                let ollama_writer = tokio::spawn(async move {
                    while !w2_stop.load(std::sync::atomic::Ordering::Relaxed) {
                        let mut g = w2_app.ollama_models.write().await;
                        g.reverse();
                        drop(g);
                        tokio::task::yield_now().await;
                    }
                });

                tokio::time::timeout(std::time::Duration::from_secs(5), async {
                    for _ in 0..200 {
                        let _ = app.available_models().await;
                    }
                })
                .await
                .expect("available_models must never deadlock under concurrent RwLock writers");

                stop.store(true, std::sync::atomic::Ordering::Relaxed);
                let _ = cfg_writer.await;
                let _ = ollama_writer.await;
            });
    });
}

#[test]
fn local_pool_never_leases_disabled_or_model_incompatible_legacy_accounts() {
    use asale_client_core::executor::TokenProvider;

    crate::testenv::with_temp_data_dir("legacy-local-pool-safety", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = App::open_for_mode(false).await.unwrap();
            crate::keychain::set("tok-disabled", "secret-disabled").unwrap();
            crate::keychain::set("tok-model-a", "secret-a").unwrap();
            crate::keychain::set("tok-model-b", "secret-b").unwrap();

            let accounts = vec![
                crate::accounts::Account {
                    id: "acct-disabled".into(),
                    provider: "custom".into(),
                    label: "Disabled".into(),
                    token_ref: "tok-disabled".into(),
                    refresh_ref: "ref-disabled".into(),
                    enabled: false,
                    expires_at: None,
                    upstream_account_id: None,
                    upstream_base: Some("https://relay-a.example/v1".into()),
                    origin: "imported".into(),
                    last_error: String::new(),
                    models: vec!["model-a".into(), "model-b".into()],
                    models_checked_at: Some(crate::state::now()),
                    discovery_error: String::new(),
                },
                crate::accounts::Account {
                    id: "acct-a".into(),
                    provider: "custom".into(),
                    label: "Only Model A".into(),
                    token_ref: "tok-model-a".into(),
                    refresh_ref: "ref-a".into(),
                    enabled: true,
                    expires_at: None,
                    upstream_account_id: None,
                    upstream_base: Some("https://relay-a.example/v1".into()),
                    origin: "imported".into(),
                    last_error: String::new(),
                    models: vec!["model-a".into()],
                    models_checked_at: Some(crate::state::now()),
                    discovery_error: String::new(),
                },
                crate::accounts::Account {
                    id: "acct-b".into(),
                    provider: "custom".into(),
                    label: "Only Model B".into(),
                    token_ref: "tok-model-b".into(),
                    refresh_ref: "ref-b".into(),
                    enabled: true,
                    expires_at: None,
                    upstream_account_id: None,
                    upstream_base: Some("https://relay-b.example/v1".into()),
                    origin: "imported".into(),
                    last_error: String::new(),
                    models: vec!["model-b".into()],
                    models_checked_at: Some(crate::state::now()),
                    discovery_error: String::new(),
                },
            ];
            app.save_accounts(accounts).await.unwrap();

            let local_tokens = crate::accounts::Tokens {
                pool: app.local_pool.clone(),
                gateway: false,
            };
            // Must pick acct-b for model-b (never acct-disabled or acct-a).
            let leased_b = local_tokens.acquire("custom", "model-b").unwrap();
            assert_eq!(leased_b.account_id, "acct-b");
            // Must pick acct-a for model-a.
            let leased_a = local_tokens.acquire("custom", "model-a").unwrap();
            assert_eq!(leased_a.account_id, "acct-a");
            // Unknown model-c must NOT lease any checked account.
            assert!(local_tokens.acquire("custom", "model-c").is_none());

            // Disabling acct-a removes model-a from local_models() and prevents leasing!
            app.set_account_enabled("custom", "acct-a", false).await.unwrap();
            assert!(local_tokens.acquire("custom", "model-a").is_none());
            let local_models = app.local_models().await;
            assert!(!local_models.contains(&"model-a".to_owned()));
            assert!(local_models.contains(&"model-b".to_owned()));
        });
    });
}

#[test]
fn sanitize_and_save_config_preserve_temporarily_paused_official_offers_and_keep_local_aliases() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("transient-vs-policy-sanitize", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let now_ts = crate::state::now();
            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "openai-paused",
                        "label": "OpenAI Paused",
                        "base": "https://api.openai.com/v1/",
                        "protocol": "responses",
                        "models": ["gpt-4o"],
                        "key": "sk-openai",
                        "enabled": false
                    },
                    {
                        "id": "codex-local",
                        "label": "Codex Local",
                        "base": "https://chatgpt.com/backend-api/codex/",
                        "protocol": "responses",
                        "models": ["gpt-5.4"],
                        "key": "tok-codex",
                        "oauth": {"refresh": "ref", "expires": now_ts + 3600, "account": "acct"},
                        "enabled": true
                    },
                    {
                        "id": "openai-live",
                        "label": "OpenAI Live",
                        "base": "https://api.openai.com/v1/",
                        "protocol": "responses",
                        "models": ["gpt-4.1"],
                        "key": "sk-openai-live",
                        "enabled": true
                    }
                ])
                .to_string(),
            )
            .unwrap();
            let conns = crate::connections::saved().unwrap();
            let id_of = |cid: &str| conns.iter().find(|c| c.id == cid).unwrap().model_id(0);
            let paused_up = id_of("openai-paused");
            let codex_up = id_of("codex-local");
            let live_up = id_of("openai-live");

            // Seed offers directly in SQLite before opening App to exercise startup sanitization.
            let app0 = App::open_for_mode(false).await.unwrap();
            let seeded = Config {
                paused: false,
                offers: vec![
                    Offer {
                        model: "gpt-4o".into(),
                        provider: "custom".into(),
                        upstream_model: paused_up.clone(),
                        input_price_per_m: "2.5".into(),
                        output_price_per_m: "10".into(),
                        enabled: true,
                        wire: "responses".into(),
                        use_platform_bid: true,
                        source_kind: "openai_api".into(),
                    },
                    Offer {
                        model: "my-codex-alias".into(),
                        provider: "codex".into(),
                        upstream_model: codex_up.clone(),
                        input_price_per_m: "1".into(),
                        output_price_per_m: "2".into(),
                        enabled: true,
                        wire: "responses".into(),
                        use_platform_bid: true,
                        source_kind: "oauth_codex".into(),
                    },
                    Offer {
                        model: "bad-wire-offer".into(),
                        provider: "custom".into(),
                        upstream_model: live_up.clone(),
                        input_price_per_m: "2".into(),
                        output_price_per_m: "8".into(),
                        enabled: true,
                        wire: "messages".into(),
                        use_platform_bid: true,
                        source_kind: "openai_api".into(),
                    },
                ],
                ..Config::default()
            };
            app0.store
                .set_setting("node.config", &serde_json::to_string(&seeded).unwrap())
                .await
                .unwrap();
            drop(app0);

            let app = App::open_for_mode(false).await.unwrap();
            let offers = app.config.read().await.offers.clone();
            assert!(
                offers.iter().find(|o| o.model == "gpt-4o").unwrap().enabled,
                "temporarily disabled official connection offer must be preserved on startup"
            );
            assert!(
                !offers.iter().find(|o| o.model == "my-codex-alias").unwrap().enabled,
                "policy-ineligible OAuth offer must be disabled on startup"
            );
            assert!(
                !offers.iter().find(|o| o.model == "bad-wire-offer").unwrap().enabled,
                "wire-mismatched offer must be disabled on startup"
            );

            // Local catalog STILL exposes my-codex-alias even though market selling is disabled!
            let (local_models, _) = app.local_catalog().await;
            assert!(local_models.contains(&"my-codex-alias".to_owned()));
            // Market available_models excludes paused connection, OAuth, and bad-wire offers!
            assert!(app.available_models().await.is_empty());

            // Calling POST /api/config preserves the transiently paused official offer!
            let router = crate::control::router(app.clone());
            let mut updated_cfg = app.config.read().await.clone();
            updated_cfg.concurrency = 4;
            let resp = router
                .oneshot(
                    Request::post("/api/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(serde_json::to_string(&updated_cfg).unwrap()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            assert!(
                app.config
                    .read()
                    .await
                    .offers
                    .iter()
                    .find(|o| o.model == "gpt-4o")
                    .unwrap()
                    .enabled,
                "save_config must NOT wipe transiently unavailable official API offer"
            );
        });
    });
}

#[test]
fn connection_disable_delete_retry_disable_quote_and_submit_validation_and_toctou() {
    use axum::{
        body::{to_bytes, Body},
        http::{Request, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use serde_json::Value;
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("conn-disable-retry-toctou", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let fail_disable = Arc::new(AtomicBool::new(true));
            let disabled_calls = Arc::new(tokio::sync::Mutex::new(Vec::<String>::new()));
            let existing_quotes = Arc::new(tokio::sync::Mutex::new(Vec::<Value>::new()));
            let submitted_quotes = Arc::new(tokio::sync::Mutex::new(Vec::<Value>::new()));

            let fail_srv = Arc::clone(&fail_disable);
            let dis_srv = Arc::clone(&disabled_calls);
            let ex_srv = Arc::clone(&existing_quotes);
            let sub_srv = Arc::clone(&submitted_quotes);

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let mock_origin = format!("http://{}", listener.local_addr().unwrap());
            let mock_router = Router::new()
                .route(
                    "/market/api/node/account",
                    get(move || {
                        let ex = Arc::clone(&ex_srv);
                        async move { Json(json!({"quotes": *ex.lock().await})) }
                    }),
                )
                .route(
                    "/market/api/node/quotes",
                    post(move |Json(body): Json<Value>| {
                        let sub = Arc::clone(&sub_srv);
                        async move {
                            sub.lock().await.push(body.clone());
                            Json(json!({"id":"q1","model":body["model"],"approved":false,"enabled":true,"use_platform_bid":body["use_platform_bid"]}))
                        }
                    }),
                )
                .route(
                    "/market/api/node/quotes/disable",
                    post(move |Json(body): Json<Value>| {
                        let fail = Arc::clone(&fail_srv);
                        let dis = Arc::clone(&dis_srv);
                        async move {
                            if fail.load(Ordering::SeqCst) {
                                return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error":"transient"})));
                            }
                            if let Some(m) = body["model"].as_str() {
                                dis.lock().await.push(m.to_owned());
                            }
                            (StatusCode::OK, Json(json!({"ok": true})))
                        }
                    }),
                );
            let server = tokio::spawn(async move { axum::serve(listener, mock_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            let signer = SigningKey::generate(&mut rand::rngs::OsRng);
            *app.binding.write().await = Some(Binding {
                gateway_url: mock_origin.clone(),
                node_id: "node-hardening".into(),
                node_secret: "sec-hardening".into(),
                gateway_public_key: B64.encode(signer.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });

            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "openai-a",
                        "label": "OpenAI A",
                        "base": "https://api.openai.com/v1/",
                        "protocol": "responses",
                        "models": ["gpt-4o"],
                        "key": "sk-a",
                        "enabled": true
                    },
                    {
                        "id": "openai-b",
                        "label": "OpenAI B",
                        "base": "https://api.openai.com/v1/",
                        "protocol": "responses",
                        "models": ["gpt-4.1"],
                        "key": "sk-b",
                        "enabled": true
                    }
                ])
                .to_string(),
            )
            .unwrap();
            let conns = crate::connections::saved().unwrap();
            let up_a = conns.iter().find(|c| c.id == "openai-a").unwrap().model_id(0);
            let up_b = conns.iter().find(|c| c.id == "openai-b").unwrap().model_id(0);

            app.save_config(Config {
                paused: false,
                offers: vec![
                    Offer {
                        model: "gpt-4o".into(),
                        provider: "custom".into(),
                        upstream_model: up_a.clone(),
                        input_price_per_m: "2.5".into(),
                        output_price_per_m: "10".into(),
                        enabled: true,
                        wire: "responses".into(),
                        use_platform_bid: true,
                        source_kind: "openai_api".into(),
                    },
                    Offer {
                        model: "gpt-4o-alias".into(),
                        provider: "custom".into(),
                        upstream_model: up_a.clone(),
                        input_price_per_m: "2.5".into(),
                        output_price_per_m: "10".into(),
                        enabled: false,
                        wire: "responses".into(),
                        use_platform_bid: true,
                        source_kind: "openai_api".into(),
                    },
                    Offer {
                        model: "gpt-4.1".into(),
                        provider: "custom".into(),
                        upstream_model: up_b.clone(),
                        input_price_per_m: "2".into(),
                        output_price_per_m: "8".into(),
                        enabled: true,
                        wire: "responses".into(),
                        use_platform_bid: true,
                        source_kind: "openai_api".into(),
                    },
                ],
                ..Config::default()
            })
            .await
            .unwrap();

            let router = crate::control::router(app.clone());

            // 1. Non-array selection["models"] returns 400!
            let bad_sel = router
                .clone()
                .oneshot(
                    Request::post("/api/quotes/submit")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"models": "gpt-4o"}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad_sel.status(), StatusCode::BAD_REQUEST);

            // 2. Pending platform-bid quote deduplicates on retry (skipped == 1, blocked == []).
            existing_quotes.lock().await.push(json!({
                "node_id": "node-hardening",
                "model": "gpt-4o",
                "provider": "custom",
                "upstream_model": up_a,
                "wire": "responses",
                "currency": "USD",
                "enabled": true,
                "approved": false,
                "use_platform_bid": true,
                "source_kind": "openai_api"
            }));
            let dedup_pending = router
                .clone()
                .oneshot(
                    Request::post("/api/quotes/submit")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"models": ["gpt-4o"], "use_platform_bid": true}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(dedup_pending.status(), StatusCode::OK);
            let dedup_body: Value =
                serde_json::from_slice(&to_bytes(dedup_pending.into_body(), 8192).await.unwrap()).unwrap();
            assert_eq!(dedup_body["skipped"], 1);
            assert_eq!(dedup_body["blocked"], json!([]));
            assert_eq!(submitted_quotes.lock().await.len(), 0);

            // 3. runner::execute_for_public_model TOCTOU: gpt-4o-alias is disabled while gpt-4o (same upstream) is enabled -> rejected!
            let exp = crate::state::now() + 120;
            let req_payload = json!({
                "id": "toctou-1",
                "task_id": "toctou-1",
                "quota_sig": "",
                "model": up_a,
                "exp": exp,
                "budget_tokens": 64,
                "stream": false,
                "upstream": {
                    "provider": "custom",
                    "method": "POST",
                    "url": "https://api.openai.com/v1/responses",
                    "headers": {"content-type": "application/json"},
                    "body_b64": B64.encode("{}")
                }
            });
            let payload: asale_client_core::protocol::HttpRequestPayload =
                serde_json::from_value(req_payload).unwrap();
            let verifier = asale_client_core::security::QuotaVerifier::from_pubkey_b64(
                &B64.encode(signer.verifying_key().to_bytes()),
            )
            .unwrap();
            let (tx, mut rx) = tokio::sync::mpsc::channel(4);
            let (_cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
            crate::runner::execute_for_public_model(
                app.clone(),
                payload,
                verifier,
                tx,
                cancel_rx,
                true,
                None,
                Some("gpt-4o-alias".into()),
            )
            .await;
            let ev = rx.recv().await.expect("expected JOB_REJECTED for disabled public offer alias");
            assert_eq!(ev.msg_type, "error");
            assert_eq!(ev.payload["code"], "JOB_REJECTED");

            // 4. Removing connection openai-b disables gpt-4.1, queues failed disable_quote, and retries cleanly!
            let remove_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/connections/openai-b/remove")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(remove_resp.status(), StatusCode::OK);
            assert!(
                !app.config
                    .read()
                    .await
                    .offers
                    .iter()
                    .find(|o| o.model == "gpt-4.1")
                    .unwrap()
                    .enabled
            );
            assert!(app.has_pending_quote_disables());
            assert!(disabled_calls.lock().await.is_empty());

            // CAT recovers -> flush_pending_quote_disables delivers disable_quote and clears queue!
            fail_disable.store(false, Ordering::SeqCst);
            app.flush_pending_quote_disables().await;
            assert!(!app.has_pending_quote_disables());
            assert_eq!(*disabled_calls.lock().await, vec!["gpt-4.1".to_owned()]);

            server.abort();
        });
    });
}

#[test]
fn claude_messages_and_count_tokens_route_to_messages_and_cat_platform_self_free() {
    crate::testenv::with_temp_data_dir("claude-messages-routing", || {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            use axum::{body::Body, extract::Request, http::{HeaderMap, StatusCode}, routing::{get, post}, Json, Router};
            use serde_json::Value;
    use std::sync::Arc;
            use tokio::sync::Mutex;
            use tower::ServiceExt;

            let hits: Arc<Mutex<Vec<(String, Option<String>)>>> = Arc::new(Mutex::new(Vec::new()));
            let h1 = hits.clone();
            let h2 = hits.clone();

            let upstream_router = Router::new()
                .route(
                    "/v1/models",
                    get(|| async { Json(json!({"data": [{"id": "claude-sonnet-4-5"}]})) }),
                )
                .route(
                    "/v1/messages",
                    post(move |headers: HeaderMap, Json(body): Json<Value>| {
                        let hits = h1.clone();
                        async move {
                            assert!(headers.get("x-api-key").is_some(), "expected x-api-key header");
                            hits.lock()
                                .await
                                .push(("/v1/messages".into(), body["model"].as_str().map(str::to_owned)));
                            Json(json!({
                                "id": "msg_1",
                                "type": "message",
                                "role": "assistant",
                                "content": [{"type": "text", "text": "OK"}],
                                "usage": {"input_tokens": 5, "output_tokens": 2}
                            }))
                        }
                    }),
                )
                .route(
                    "/v1/messages/count_tokens",
                    post(move |headers: HeaderMap, Json(body): Json<Value>| {
                        let hits = h2.clone();
                        async move {
                            assert!(headers.get("x-api-key").is_some(), "expected x-api-key header");
                            hits.lock().await.push((
                                "/v1/messages/count_tokens".into(),
                                body["model"].as_str().map(str::to_owned),
                            ));
                            Json(json!({"input_tokens": 12}))
                        }
                    }),
                )
                .route(
                    "/market/api/buyer/models",
                    get(|| async {
                        Json(json!({
                            "currency": "USD",
                            "self_free": [{
                                "id": "my/claude-sonnet-4-5",
                                "canonical_model": "claude-sonnet-4-5",
                                "lane": "self_free",
                                "wires": ["messages"],
                                "online": true
                            }],
                            "market_paid": []
                        }))
                    }),
                );

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                axum::serve(listener, upstream_router).await.unwrap();
            });
            let origin = format!("http://{addr}");

            let app = App::open_for_mode(false).await.unwrap();
            let router = crate::control::router(app.clone());

            // 1. Add a Protocol::Messages connection
            let resp_msg_conn = router
                .clone()
                .oneshot(
                    Request::post("/api/connections")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "label": "Anthropic Direct",
                                "protocol": "messages",
                                "base": format!("{origin}/v1"),
                                "key": "sk-ant-test-key"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_msg_conn.status(), StatusCode::OK);

            // 2. Add a CatPlatform connection with self_free my/claude-sonnet-4-5 on wire=messages
            let resp_cat_conn = router
                .clone()
                .oneshot(
                    Request::post("/api/connections")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "label": "CAT 平台",
                                "protocol": "cat_platform",
                                "base": origin,
                                "key": "sk-cat-override-claude",
                                "cat_key_mode": "override"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_cat_conn.status(), StatusCode::OK);
            let cat_view: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp_cat_conn.into_body(), usize::MAX)
                    .await
                    .unwrap(),
            )
            .unwrap();
            let cat_claude_pin = cat_view["models"][0]["id"].as_str().unwrap().to_owned();

            // 3. Call /v1/messages & /v1/messages/count_tokens with bare model name (Protocol::Messages)
            let r1 = router
                .clone()
                .oneshot(
                    Request::post("/v1/messages")
                        .header("x-api-key", &app.api_token)
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"model": "claude-sonnet-4-5", "max_tokens": 16, "messages": [{"role": "user", "content": "hi"}]}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r1.status(), StatusCode::OK);

            let r2 = router
                .clone()
                .oneshot(
                    Request::post("/v1/messages/count_tokens")
                        .header("x-api-key", &app.api_token)
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"model": "claude-sonnet-4-5", "messages": [{"role": "user", "content": "hi"}]}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r2.status(), StatusCode::OK);

            // 4. Call /v1/messages with pinned CAT self_free my/claude-sonnet-4-5 -> 200 & model rewritten to my/claude-sonnet-4-5
            let r3 = router
                .clone()
                .oneshot(
                    Request::post("/v1/messages")
                        .header("x-api-key", &app.api_token)
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"model": cat_claude_pin, "max_tokens": 16, "messages": [{"role": "user", "content": "hi"}]}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r3.status(), StatusCode::OK);

            // 5. Call /v1/messages/count_tokens with pinned CAT model -> clean 404 (not 400 protocol mismatch)
            let r4 = router
                .clone()
                .oneshot(
                    Request::post("/v1/messages/count_tokens")
                        .header("x-api-key", &app.api_token)
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"model": cat_claude_pin, "messages": [{"role": "user", "content": "hi"}]}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r4.status(), StatusCode::NOT_FOUND);

            let recorded = hits.lock().await.clone();
            assert_eq!(
                recorded,
                vec![
                    ("/v1/messages".into(), Some("claude-sonnet-4-5".into())),
                    ("/v1/messages/count_tokens".into(), Some("claude-sonnet-4-5".into())),
                    ("/v1/messages".into(), Some("my/claude-sonnet-4-5".into())),
                ]
            );

            server.abort();
        });
    });
}
