use crate::{
    config::{Binding, Config, Offer},
    runner::{verify_job, SignedJob},
    state::App,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::{Signer, SigningKey};
use serde_json::json;

#[test]
fn codex_quota_snapshot_survives_app_restart_and_ignores_stale_resets() {
    crate::testenv::with_temp_data_dir("codex-quota-restart", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let now_ts = crate::state::now();
            {
                let app = App::open_for_mode(false).await.unwrap();
                app.connection_pool.update_codex_quota(
                    "codex-live",
                    crate::connection_pool::CodexQuotaSnapshot {
                        primary_used_percent: Some(74.0),
                        primary_reset_at: Some(now_ts + 3_600),
                        secondary_used_percent: Some(30.0),
                        secondary_reset_at: Some(now_ts + 86_400),
                        observed_at: now_ts,
                    },
                );
                app.connection_pool.update_codex_quota(
                    "codex-expired",
                    crate::connection_pool::CodexQuotaSnapshot {
                        primary_used_percent: Some(95.0),
                        primary_reset_at: Some(now_ts - 30),
                        secondary_used_percent: Some(90.0),
                        secondary_reset_at: Some(now_ts - 15),
                        observed_at: now_ts - 120,
                    },
                );
                app.connection_pool
                    .persist_state(&app.store)
                    .await
                    .expect("persist_state");
            }

            // Simulate full ModelCat restart reading from the same data dir.
            let restarted = App::open_for_mode(false).await.unwrap();
            let guard = restarted.config.read().await.quota_guard.clone();
            let live = restarted
                .connection_pool
                .codex_quota("codex-live")
                .expect("fresh Codex quota snapshot must persist across App restart");
            assert_eq!(live.primary_used_percent, Some(74.0));
            assert_eq!(live.secondary_used_percent, Some(30.0));
            assert!(restarted
                .connection_pool
                .is_market_quota_reserved("codex-live", &guard, now_ts));
            assert!(
                restarted.connection_pool.codex_quota("codex-expired").is_none(),
                "expired Codex quota snapshot must be discarded on App restart"
            );
        });
    });
}

#[test]
fn default_local_only_oauth_custom_and_ollama_allowed_locally_but_blocked_at_all_5_market_gates() {
    use axum::{
        body::{to_bytes, Body},
        http::{Request, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use serde_json::Value;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("local-only-5-gates", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let quote_posts = Arc::new(AtomicUsize::new(0));
            let quote_posts_srv = Arc::clone(&quote_posts);
            let gw_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let gw_origin = format!("http://{}", gw_listener.local_addr().unwrap());
            let gw_router = Router::new()
                .route("/market/api/node/account", get(|| async { Json(json!({"quotes": []})) }))
                .route("/api/tags", get(|| async { Json(json!({"models": [{"name": "llama3.3"}]})) }))
                .route(
                    "/market/api/node/quotes",
                    post(move || {
                        let c = Arc::clone(&quote_posts_srv);
                        async move {
                            c.fetch_add(1, Ordering::SeqCst);
                            (StatusCode::CREATED, Json(json!({"id": "unexpected"})))
                        }
                    }),
                );
            let gw_server = tokio::spawn(async move { axum::serve(gw_listener, gw_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            assert!(!app.oauth_market_allowed(), "MODELCAT_ALLOW_OAUTH_MARKET must default to false");

            let signer = SigningKey::generate(&mut rand::rngs::OsRng);
            let binding = Binding {
                gateway_url: gw_origin.clone(),
                node_id: "node-local-only".into(),
                node_secret: "sec-local-only".into(),
                gateway_public_key: B64.encode(signer.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            };
            crate::keychain::set("node.binding", &serde_json::to_string(&binding).unwrap()).unwrap();
            *app.binding.write().await = Some(binding);

            let now_ts = crate::state::now();
            let conns_json = json!([
                {
                    "id": "codex-local",
                    "label": "Codex Sub",
                    "base": "https://chatgpt.com/backend-api/codex/",
                    "protocol": "responses",
                    "models": ["gpt-5.4"],
                    "key": "tok-codex",
                    "oauth": {"refresh": "ref-codex", "expires": now_ts + 3600, "account": "acct-1"},
                    "enabled": true
                },
                {
                    "id": "agy-local",
                    "label": "AGY Sub",
                    "base": "https://cloudcode-pa.googleapis.com",
                    "protocol": "antigravity",
                    "models": ["gemini-2.5-pro"],
                    "key": "tok-agy",
                    "antigravity": {"refresh_token": "ref-agy", "expires_at": now_ts + 3600, "email": "u@example.com", "project": "p1"},
                    "enabled": true
                },
                {
                    "id": "custom-local",
                    "label": "Custom Relay",
                    "base": "https://relay.example.com/v1/",
                    "protocol": "chat_completions",
                    "models": ["deepseek-r1"],
                    "key": "sk-relay",
                    "enabled": true
                },
                {
                    "id": "ollama-local",
                    "label": "Local Ollama",
                    "base": "http://127.0.0.1:11434",
                    "protocol": "ollama",
                    "models": ["qwen2.5:14b"],
                    "key": "",
                    "enabled": true
                }
            ]);
            crate::keychain::set("node.model_connections", &conns_json.to_string()).unwrap();
            crate::ollama::register(
                &app,
                crate::ollama::Model {
                    origin: gw_origin.clone(),
                    name: "llama3.3".into(),
                },
            )
            .await
            .unwrap();
            app.persist_credential(
                asale_client_core::cli_import::CliCred {
                    provider: "codex".into(),
                    access_token: "legacy-codex-tok".into(),
                    refresh_token: Some("legacy-codex-ref".into()),
                    expires_at: Some(now_ts + 3600),
                    account_hint: Some("legacy-codex".into()),
                    plan: None,
                    upstream_account_id: None,
                },
                "oauth",
                None,
            )
            .await
            .unwrap();

            let conns = crate::connections::saved().unwrap();
            let id_of = |cid: &str| conns.iter().find(|c| c.id == cid).unwrap().model_id(0);
            let codex_up = id_of("codex-local");
            let agy_up = id_of("agy-local");
            let custom_up = id_of("custom-local");
            let ollama_up = id_of("ollama-local");

            // Local self-use: 100% allowed!
            assert!(app.local_source_allowed("codex", &codex_up).await);
            assert!(app.local_source_allowed("gemini", &agy_up).await);
            assert!(app.local_source_allowed("custom", &custom_up).await);
            assert!(app.local_source_allowed("custom", &ollama_up).await);
            assert!(app.local_source_allowed("custom", "ollama/llama3.3").await);
            let (local_models, local_aliases) = app.local_catalog().await;
            for expected in [&codex_up, &agy_up, &custom_up, &ollama_up] {
                assert!(local_models.contains(expected), "local_catalog must keep {expected}");
            }
            assert!(local_models.contains(&"ollama/llama3.3".to_owned()));
            assert_eq!(local_aliases.get("gpt-5.4").map(String::as_str), Some(codex_up.as_str()));
            assert_eq!(local_aliases.get("gemini-2.5-pro").map(String::as_str), Some(agy_up.as_str()));

            // Gate 1: /api/status emits 0 quote_candidates and exposes local_only_oauth_count = 2.
            let router = crate::control::router(app.clone());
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
            let status_json: Value =
                serde_json::from_slice(&to_bytes(status_resp.into_body(), 1 << 20).await.unwrap()).unwrap();
            assert_eq!(status_json["oauth_market_allowed"], false);
            assert_eq!(status_json["local_only_oauth_count"], 2);
            assert_eq!(status_json["quote_candidates"], json!([]));

            // Gate 2a: /api/quotes/save rejects every ineligible source with 400 + exact Chinese reason.
            for (model, upstream, expected_reason) in [
                ("gpt-5.4", codex_up.as_str(), crate::connections::ERR_OAUTH_LOCAL_ONLY),
                ("gemini-2.5-pro", agy_up.as_str(), crate::connections::ERR_OAUTH_LOCAL_ONLY),
                ("deepseek-r1", custom_up.as_str(), crate::connections::ERR_CUSTOM_LOCAL_ONLY),
                ("qwen2.5:14b", ollama_up.as_str(), crate::connections::ERR_CUSTOM_LOCAL_ONLY),
                ("ollama/llama3.3", "ollama/llama3.3", crate::connections::ERR_CUSTOM_LOCAL_ONLY),
            ] {
                let save_resp = router
                    .clone()
                    .oneshot(
                        Request::post("/api/quotes/save")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!([{"model": model, "upstream": upstream, "input": "1.0", "output": "2.0", "enabled": true}]).to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(save_resp.status(), StatusCode::BAD_REQUEST, "expected 400 for {model}");
                let body: Value =
                    serde_json::from_slice(&to_bytes(save_resp.into_body(), 8192).await.unwrap()).unwrap();
                assert_eq!(body["error"].as_str(), Some(expected_reason));
            }

            // Gate 2b: POST /api/config sanitizes/disables ineligible offers automatically.
            let cfg_with_ineligible = Config {
                paused: false,
                offers: vec![
                    Offer {
                        model: "gpt-5.4".into(), provider: "codex".into(), upstream_model: codex_up.clone(),
                        input_price_per_m: "2".into(), output_price_per_m: "12".into(), enabled: true,
                        wire: "responses".into(), use_platform_bid: true, source_kind: String::new(),
                    },
                    Offer {
                        model: "gemini-2.5-pro".into(), provider: "gemini".into(), upstream_model: agy_up.clone(),
                        input_price_per_m: "1".into(), output_price_per_m: "8".into(), enabled: true,
                        wire: "gemini".into(), use_platform_bid: true, source_kind: String::new(),
                    },
                    Offer {
                        model: "deepseek-r1".into(), provider: "custom".into(), upstream_model: custom_up.clone(),
                        input_price_per_m: "1".into(), output_price_per_m: "2".into(), enabled: true,
                        wire: "chat_completions".into(), use_platform_bid: false, source_kind: String::new(),
                    },
                    Offer {
                        model: "qwen2.5:14b".into(), provider: "custom".into(), upstream_model: ollama_up.clone(),
                        input_price_per_m: "0.1".into(), output_price_per_m: "0.2".into(), enabled: true,
                        wire: "chat_completions".into(), use_platform_bid: false, source_kind: String::new(),
                    },
                ],
                ..Config::default()
            };
            let save_cfg_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(serde_json::to_string(&cfg_with_ineligible).unwrap()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(save_cfg_resp.status(), StatusCode::OK);
            assert!(
                app.config.read().await.offers.iter().all(|o| !o.enabled),
                "POST /api/config must sanitize/disable all ineligible offers"
            );

            // Gate 2c: Startup open_for_mode sanitizes legacy enabled offers persisted in SQLite!
            app.store
                .set_setting("node.config", &serde_json::to_string(&cfg_with_ineligible).unwrap())
                .await
                .unwrap();
            drop(app);
            let restarted = App::open_for_mode(false).await.unwrap();
            assert!(
                restarted.config.read().await.offers.iter().all(|o| !o.enabled),
                "open_for_mode must disable legacy ineligible offers on startup"
            );
            // Local catalog stays 100% intact after startup sanitization!
            let (restarted_local, _) = restarted.local_catalog().await;
            assert!(restarted_local.contains(&codex_up));
            assert!(restarted_local.contains(&agy_up));
            assert!(restarted_local.contains(&custom_up));
            assert!(restarted_local.contains(&ollama_up));

            // Force-enable offers in memory to directly verify Gates 3, 4, and 5 in isolation!
            {
                let mut cfg = restarted.config.write().await;
                cfg.paused = false;
                for o in &mut cfg.offers {
                    o.enabled = true;
                }
            }
            restarted.rebuild().await;

            // Gate 3: POST /api/quotes/submit blocks ineligible offers with 400 and sends 0 CAT posts.
            let router2 = crate::control::router(restarted.clone());
            let submit_resp = router2
                .clone()
                .oneshot(
                    Request::post("/api/quotes/submit")
                        .header("authorization", format!("Bearer {}", restarted.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"models": ["gpt-5.4"], "use_platform_bid": true}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(submit_resp.status(), StatusCode::BAD_REQUEST);
            assert_eq!(quote_posts.load(Ordering::SeqCst), 0);

            // Gate 4: available_models() (WS heartbeat) is empty even with force-enabled offers!
            assert!(restarted.available_models().await.is_empty());

            // Gate 5: runner::verify_job and runner::execute(gateway=true) both reject ineligible jobs!
            for (task_id, public_model, provider, upstream_model, url) in [
                ("g5-codex", "gpt-5.4", "codex", codex_up.as_str(), "https://chatgpt.com/backend-api/codex/responses"),
                ("g5-agy", "gemini-2.5-pro", "gemini", agy_up.as_str(), "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent"),
                ("g5-custom", "deepseek-r1", "custom", custom_up.as_str(), "https://placeholder.invalid/v1/chat/completions"),
                ("g5-ollama", "qwen2.5:14b", "custom", ollama_up.as_str(), "https://placeholder.invalid/v1/chat/completions"),
            ] {
                let exp = crate::state::now() + 120;
                let req_payload = json!({
                    "id": task_id,
                    "task_id": task_id,
                    "quota_sig": "",
                    "model": upstream_model,
                    "exp": exp,
                    "budget_tokens": 128,
                    "stream": false,
                    "upstream": {
                        "provider": provider,
                        "method": "POST",
                        "url": url,
                        "headers": {"content-type": "application/json"},
                        "body_b64": B64.encode("{}")
                    }
                });
                let raw = serde_json::to_vec(&req_payload).unwrap();
                let sig = B64.encode(signer.sign(&raw).to_bytes());
                assert!(
                    verify_job(
                        &restarted,
                        task_id,
                        SignedJob {
                            request_b64: B64.encode(&raw),
                            signature: sig,
                            public_model: public_model.into(),
                            affinity_key: None,
                        },
                    )
                    .await
                    .is_err(),
                    "verify_job must reject ineligible source {task_id}"
                );

                // Also test runner::execute(gateway=true) directly!
                let payload: asale_client_core::protocol::HttpRequestPayload =
                    serde_json::from_slice(&raw).unwrap();
                let verifier = asale_client_core::security::QuotaVerifier::from_pubkey_b64(
                    &B64.encode(signer.verifying_key().to_bytes()),
                )
                .unwrap();
                let (tx, mut rx) = tokio::sync::mpsc::channel(4);
                let (_cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
                crate::runner::execute(restarted.clone(), payload, verifier, tx, cancel_rx, true, None).await;
                let ev = rx.recv().await.expect("expected JOB_REJECTED error envelope");
                assert_eq!(ev.msg_type, "error");
                assert_eq!(ev.payload["code"], "JOB_REJECTED");
            }

            gw_server.abort();
        });
    });
}

#[test]
fn official_api_keys_are_market_eligible_submit_platform_bid_metadata_upgrade_legacy_fixed_and_disable_on_off() {
    use axum::{
        body::{to_bytes, Body},
        http::{Request, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use serde_json::Value;
    use std::sync::Arc;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("official-api-keys-bid", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let submitted_quotes = Arc::new(tokio::sync::Mutex::new(Vec::<Value>::new()));
            let existing_quotes = Arc::new(tokio::sync::Mutex::new(Vec::<Value>::new()));
            let disabled_models = Arc::new(tokio::sync::Mutex::new(Vec::<String>::new()));

            let sub_srv = Arc::clone(&submitted_quotes);
            let ex_srv = Arc::clone(&existing_quotes);
            let dis_srv = Arc::clone(&disabled_models);

            let gw_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let gw_origin = format!("http://{}", gw_listener.local_addr().unwrap());
            let gw_router = Router::new()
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
                            (
                                StatusCode::CREATED,
                                Json(json!({
                                    "id": "q-bid-1",
                                    "model": body["model"],
                                    "approved": true,
                                    "enabled": true,
                                    "use_platform_bid": body["use_platform_bid"],
                                    "source_kind": body["source_kind"],
                                })),
                            )
                        }
                    }),
                )
                .route(
                    "/market/api/node/quotes/disable",
                    post(move |Json(body): Json<Value>| {
                        let dis = Arc::clone(&dis_srv);
                        async move {
                            if let Some(m) = body["model"].as_str() {
                                dis.lock().await.push(m.to_owned());
                            }
                            Json(json!({"ok": true}))
                        }
                    }),
                );
            let gw_server = tokio::spawn(async move { axum::serve(gw_listener, gw_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            let signer = SigningKey::generate(&mut rand::rngs::OsRng);
            *app.binding.write().await = Some(Binding {
                gateway_url: gw_origin.clone(),
                node_id: "node-official".into(),
                node_secret: "sec-official".into(),
                gateway_public_key: B64.encode(signer.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });

            // Official API Keys + spoofed origins to verify anti-spoofing classifier.
            let conns_json = json!([
                {
                    "id": "openai-off",
                    "label": "OpenAI Official",
                    "base": "https://api.openai.com/v1/",
                    "protocol": "responses",
                    "models": ["gpt-4o"],
                    "key": "sk-openai",
                    "enabled": true
                },
                {
                    "id": "gemini-off",
                    "label": "Gemini Official",
                    "base": "https://generativelanguage.googleapis.com",
                    "protocol": "gemini_api_key",
                    "models": ["gemini-2.5-flash"],
                    "key": "AIza-gem",
                    "enabled": true
                },
                {
                    "id": "anthropic-off",
                    "label": "Anthropic Official",
                    "base": "https://api.anthropic.com/v1/",
                    "protocol": "messages",
                    "models": ["claude-sonnet-4-5"],
                    "key": "sk-ant",
                    "enabled": true
                },
                {
                    "id": "spoof-port",
                    "label": "Spoof Port",
                    "base": "https://api.openai.com:8443/v1/",
                    "protocol": "responses",
                    "models": ["gpt-4o-spoof-port"],
                    "key": "sk-spoof",
                    "enabled": true
                },
                {
                    "id": "spoof-subdomain",
                    "label": "Spoof Subdomain",
                    "base": "https://api.openai.com.evil.example/v1/",
                    "protocol": "chat_completions",
                    "models": ["gpt-4o-spoof-sub"],
                    "key": "sk-spoof2",
                    "enabled": true
                }
            ]);
            crate::keychain::set("node.model_connections", &conns_json.to_string()).unwrap();

            let conns = crate::connections::saved().unwrap();
            let by_id = |id: &str| conns.iter().find(|c| c.id == id).unwrap();
            assert_eq!(by_id("openai-off").market_source_kind(), crate::connections::MarketSourceKind::OpenAiApi);
            assert_eq!(by_id("gemini-off").market_source_kind(), crate::connections::MarketSourceKind::GeminiApi);
            assert_eq!(by_id("anthropic-off").market_source_kind(), crate::connections::MarketSourceKind::AnthropicApi);
            assert_eq!(by_id("spoof-port").market_source_kind(), crate::connections::MarketSourceKind::CustomUrl);
            assert_eq!(by_id("spoof-subdomain").market_source_kind(), crate::connections::MarketSourceKind::CustomUrl);

            let router = crate::control::router(app.clone());
            // Gate 1: /api/status returns ONLY the 3 official API Keys in quote_candidates.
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
            let status_json: Value =
                serde_json::from_slice(&to_bytes(status_resp.into_body(), 1 << 20).await.unwrap()).unwrap();
            let cands = status_json["quote_candidates"].as_array().unwrap();
            assert_eq!(cands.len(), 3);
            assert!(cands.iter().any(|c| c["id"] == "gpt-4o" && c["sourceKind"] == "openai_api"));
            assert!(cands.iter().any(|c| c["id"] == "gemini-2.5-flash" && c["sourceKind"] == "gemini_api"));
            assert!(cands.iter().any(|c| c["id"] == "claude-sonnet-4-5" && c["sourceKind"] == "anthropic_api"));

            // Gate 2 + 3: Save & submit all 3 with use_platform_bid = true.
            let save_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/quotes/save")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!([
                                {"model": "gpt-4o", "input": "2.50", "output": "10.00", "enabled": true, "use_platform_bid": true},
                                {"model": "gemini-2.5-flash", "input": "0.30", "output": "2.50", "enabled": true, "use_platform_bid": true},
                                {"model": "claude-sonnet-4-5", "input": "3.00", "output": "15.00", "enabled": true, "use_platform_bid": true}
                            ])
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(save_resp.status(), StatusCode::OK);

            // Seed a legacy approved FIXED quote (use_platform_bid omitted/false) on CAT for gpt-4o:
            // submitting with use_platform_bid: true MUST NOT skip it!
            let openai_up = by_id("openai-off").model_id(0);
            existing_quotes.lock().await.push(json!({
                "node_id": "node-official",
                "model": "gpt-4o",
                "provider": "custom",
                "upstream_model": openai_up,
                "wire": "responses",
                "currency": "USD",
                "input_micros_per_m": 2_500_000,
                "output_micros_per_m": 10_000_000,
                "enabled": true,
                "approved": true
            }));

            let submit_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/quotes/submit")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"models": ["gpt-4o", "gemini-2.5-flash", "claude-sonnet-4-5"], "use_platform_bid": true}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(submit_resp.status(), StatusCode::OK);
            let submit_json: Value =
                serde_json::from_slice(&to_bytes(submit_resp.into_body(), 16384).await.unwrap()).unwrap();
            assert_eq!(submit_json["skipped"], 0, "legacy fixed quote without use_platform_bid must NOT skip upgrade");
            assert_eq!(submit_json["quotes"].as_array().unwrap().len(), 3);

            let sent = submitted_quotes.lock().await.clone();
            assert_eq!(sent.len(), 3);
            let sent_openai = sent.iter().find(|q| q["model"] == "gpt-4o").unwrap();
            assert_eq!(sent_openai["use_platform_bid"], true);
            assert_eq!(sent_openai["source_kind"], "openai_api");
            assert_eq!(sent_openai["upstream_origin"], "https://api.openai.com");
            assert_eq!(sent_openai["source_model"], "gpt-4o");

            let sent_gem = sent.iter().find(|q| q["model"] == "gemini-2.5-flash").unwrap();
            assert_eq!(sent_gem["use_platform_bid"], true);
            assert_eq!(sent_gem["source_kind"], "gemini_api");
            assert_eq!(sent_gem["upstream_origin"], "https://generativelanguage.googleapis.com");
            assert_eq!(sent_gem["source_model"], "gemini-2.5-flash");

            let sent_ant = sent.iter().find(|q| q["model"] == "claude-sonnet-4-5").unwrap();
            assert_eq!(sent_ant["use_platform_bid"], true);
            assert_eq!(sent_ant["source_kind"], "anthropic_api");
            assert_eq!(sent_ant["upstream_origin"], "https://api.anthropic.com");
            assert_eq!(sent_ant["source_model"], "claude-sonnet-4-5");

            // Now update CAT existing quote to approved + use_platform_bid: true + source_kind: "openai_api":
            // re-submitting gpt-4o now deduplicates cleanly!
            existing_quotes.lock().await[0]["use_platform_bid"] = json!(true);
            existing_quotes.lock().await[0]["source_kind"] = json!("openai_api");
            let dedup_resp = router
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
            assert_eq!(dedup_resp.status(), StatusCode::OK);
            let dedup_json: Value =
                serde_json::from_slice(&to_bytes(dedup_resp.into_body(), 8192).await.unwrap()).unwrap();
            assert_eq!(dedup_json["skipped"], 1);
            assert_eq!(submitted_quotes.lock().await.len(), 3);

            // Gate 4: unpaused available_models lists all 3 official API Keys.
            app.set_paused(false).await.unwrap();
            let avail = app.available_models().await;
            assert_eq!(avail, vec!["gpt-4o", "gemini-2.5-flash", "claude-sonnet-4-5"]);

            // Toggling gpt-4o OFF via POST /api/config triggers best-effort CAT /market/api/node/quotes/disable!
            let mut next_cfg = app.config.read().await.clone();
            next_cfg
                .offers
                .iter_mut()
                .find(|o| o.model == "gpt-4o")
                .unwrap()
                .enabled = false;
            let toggle_off = router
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
            assert_eq!(toggle_off.status(), StatusCode::OK);
            assert_eq!(*disabled_models.lock().await, vec!["gpt-4o".to_owned()]);

            gw_server.abort();
        });
    });
}

#[test]
fn editing_official_api_key_connection_base_to_custom_url_disables_saved_market_offers() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use serde_json::Value;
    use std::sync::Arc;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("conn-edit-origin-guard", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let disabled_models = Arc::new(tokio::sync::Mutex::new(Vec::<String>::new()));
            let dis_srv = Arc::clone(&disabled_models);

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let mock_origin = format!("http://{}", listener.local_addr().unwrap());
            let mock_router = Router::new()
                .route(
                    "/v1/models",
                    get(|| async { Json(json!({"data": [{"id": "gpt-4o"}]})) }),
                )
                .route(
                    "/market/api/node/quotes/disable",
                    post(move |Json(body): Json<Value>| {
                        let dis = Arc::clone(&dis_srv);
                        async move {
                            if let Some(m) = body["model"].as_str() {
                                dis.lock().await.push(m.to_owned());
                            }
                            Json(json!({"ok": true}))
                        }
                    }),
                );
            let server = tokio::spawn(async move { axum::serve(listener, mock_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            let signer = SigningKey::generate(&mut rand::rngs::OsRng);
            *app.binding.write().await = Some(Binding {
                gateway_url: mock_origin.clone(),
                node_id: "node-edit-guard".into(),
                node_secret: "sec-edit-guard".into(),
                gateway_public_key: B64.encode(signer.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });

            crate::keychain::set(
                "node.model_connections",
                &json!([{
                    "id": "openai-edit-1",
                    "label": "OpenAI Official",
                    "base": "https://api.openai.com/v1/",
                    "protocol": "chat_completions",
                    "models": ["gpt-4o"],
                    "key": "sk-official",
                    "enabled": true
                }])
                .to_string(),
            )
            .unwrap();
            let upstream_id = crate::connections::saved().unwrap()[0].model_id(0);
            app.save_config(Config {
                paused: false,
                offers: vec![Offer {
                    model: "gpt-4o".into(),
                    provider: "custom".into(),
                    upstream_model: upstream_id.clone(),
                    input_price_per_m: "2.50".into(),
                    output_price_per_m: "10.00".into(),
                    enabled: true,
                    wire: "chat_completions".into(),
                    use_platform_bid: true,
                    source_kind: "openai_api".into(),
                }],
                ..Config::default()
            })
            .await
            .unwrap();
            assert_eq!(app.available_models().await, vec!["gpt-4o"]);

            // Edit the connection's base URL from official https://api.openai.com/v1/ to custom localhost URL.
            let router = crate::control::router(app.clone());
            let edit_resp = router
                .oneshot(
                    Request::post("/api/connections/openai-edit-1")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "label": "OpenAI Official",
                                "base": format!("{mock_origin}/v1/"),
                                "protocol": "chat_completions",
                                "key": "sk-custom-relay"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(edit_resp.status(), StatusCode::OK);

            // Saved market offer MUST be automatically disabled, CAT notified, and market_source_allowed blocked!
            assert!(
                !app.config.read().await.offers[0].enabled,
                "changing connection base URL must automatically disable saved market offers"
            );
            assert_eq!(*disabled_models.lock().await, vec!["gpt-4o".to_owned()]);
            assert!(app.available_models().await.is_empty());
            assert_eq!(
                app.market_source_allowed("custom", &upstream_id).await,
                Err(crate::connections::MarketEligibilityError::PolicyLocalOnly(
                    crate::connections::ERR_CUSTOM_LOCAL_ONLY
                ))
            );
            // Local self-use still works!
            assert!(app.local_source_allowed("custom", &upstream_id).await);

            server.abort();
        });
    });
}

#[test]
fn oauth_market_env_opt_in_unlocks_codex_and_agy_while_keeping_claude_oauth_and_custom_blocked() {
    crate::testenv::with_temp_data_dir("oauth-market-env-optin", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = App::open_for_mode(false).await.unwrap();
            let now_ts = crate::state::now();
            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "codex-pool",
                        "label": "Codex Pool",
                        "base": "https://chatgpt.com/backend-api/codex/",
                        "protocol": "responses",
                        "models": ["gpt-5.4"],
                        "key": "tok-codex",
                        "oauth": {"refresh": "ref-c", "expires": now_ts + 3600, "account": "acct-c"},
                        "enabled": true
                    },
                    {
                        "id": "agy-pool",
                        "label": "AGY Pool",
                        "base": "https://cloudcode-pa.googleapis.com",
                        "protocol": "antigravity",
                        "models": ["gemini-2.5-pro"],
                        "key": "tok-agy",
                        "antigravity": {"refresh_token": "ref-a", "expires_at": now_ts + 3600, "email": "a@example.com", "project": "pa"},
                        "enabled": true
                    },
                    {
                        "id": "claude-oauth-blocked",
                        "label": "Claude OAuth",
                        "base": "https://api.anthropic.com/v1/",
                        "protocol": "messages",
                        "models": ["claude-sonnet-4"],
                        "key": "tok-claude",
                        "oauth": {"refresh": "ref-cl", "expires": now_ts + 3600, "account": "acct-cl"},
                        "enabled": true
                    },
                    {
                        "id": "custom-blocked",
                        "label": "Custom Relay",
                        "base": "https://custom-relay.example/v1/",
                        "protocol": "chat_completions",
                        "models": ["deepseek-chat"],
                        "key": "sk-custom",
                        "enabled": true
                    }
                ])
                .to_string(),
            )
            .unwrap();
            let conns = crate::connections::saved().unwrap();
            let id_of = |cid: &str| conns.iter().find(|c| c.id == cid).unwrap().model_id(0);
            let codex_up = id_of("codex-pool");
            let agy_up = id_of("agy-pool");
            let claude_up = id_of("claude-oauth-blocked");
            let custom_up = id_of("custom-blocked");

            // False-y values keep OAuth blocked.
            for bad in ["0", "false", "yes", ""] {
                crate::testenv::with_oauth_market_env(Some(bad), || {
                    assert!(!app.oauth_market_allowed(), "value {bad:?} must NOT enable OAuth market");
                });
            }

            // "1" and "true" unlock Codex & AGY OAuth, while Claude OAuth and Custom URL stay blocked!
            for opt_in in ["1", "true"] {
                std::env::set_var("MODELCAT_ALLOW_OAUTH_MARKET", opt_in);
                assert!(app.oauth_market_allowed());
                let codex_meta = app.market_source_allowed("codex", &codex_up).await.unwrap();
                assert_eq!(codex_meta.source_kind, crate::connections::MarketSourceKind::OauthCodex);
                assert_eq!(codex_meta.upstream_origin, "https://chatgpt.com");
                assert_eq!(codex_meta.source_model, "gpt-5.4");

                let agy_meta = app.market_source_allowed("gemini", &agy_up).await.unwrap();
                assert_eq!(agy_meta.source_kind, crate::connections::MarketSourceKind::OauthAntigravity);
                assert_eq!(agy_meta.upstream_origin, "https://cloudcode-pa.googleapis.com");
                assert_eq!(agy_meta.source_model, "gemini-2.5-pro");

                // Claude OAuth is ALWAYS blocked!
                assert_eq!(
                    app.market_source_allowed("claude", &claude_up).await,
                    Err(crate::connections::MarketEligibilityError::PolicyLocalOnly(
                        crate::connections::ERR_OAUTH_LOCAL_ONLY
                    ))
                );
                // Custom URL is ALWAYS blocked!
                assert_eq!(
                    app.market_source_allowed("custom", &custom_up).await,
                    Err(crate::connections::MarketEligibilityError::PolicyLocalOnly(
                        crate::connections::ERR_CUSTOM_LOCAL_ONLY
                    ))
                );
                std::env::remove_var("MODELCAT_ALLOW_OAUTH_MARKET");
            }
        });
    });
}
