use crate::{
    config::{Binding, Config, Offer},
    runner::{verify_job, SignedJob},
    state::App,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::{Signer, SigningKey};
use serde_json::json;

#[test]
fn offer_validate_accepts_gemini_provider_and_wire_values() {
    let base = Offer {
        model: "gemini-2.5-pro".into(),
        provider: "gemini".into(),
        upstream_model: "connection/agy-1/abc".into(),
        input_price_per_m: "1.25".into(),
        output_price_per_m: "10.0".into(),
        enabled: true,
        wire: "gemini".into(),
        use_platform_bid: false,
        source_kind: String::new(),
    };
    assert!(base.validate().is_ok());

    for wire in ["", "responses", "chat_completions", "gemini", "messages"] {
        let mut o = base.clone();
        o.wire = wire.into();
        assert!(o.validate().is_ok(), "expected wire {wire:?} to be valid");
    }

    let mut bad_wire = base.clone();
    bad_wire.wire = "graphql".into();
    assert!(bad_wire.validate().is_err());

    let mut bad_provider = base;
    bad_provider.provider = "unknown".into();
    assert!(bad_provider.validate().is_err());
}

#[test]
fn offers_candidates_unblock_codex_and_antigravity_oauth_with_canonical_ids_and_wires() {
    let cfg = Config::default();
    let connections = vec![
        json!({
            "id": "codex-conn-1111",
            "label": "Codex-US-01",
            "protocol": "responses",
            "wire": "responses",
            "oauth": true,
            "enabled": true,
            "offer_provider": "codex",
            "models": [{"id": "connection/codex-conn-1111/h1", "name": "gpt-5.4"}]
        }),
        json!({
            "id": "codex-conn-2222",
            "label": "Codex-US-02",
            "protocol": "responses",
            "wire": "responses",
            "oauth": true,
            "enabled": true,
            "offer_provider": "codex",
            "models": [{"id": "connection/codex-conn-2222/h1", "name": "gpt-5.4"}]
        }),
        json!({
            "id": "agy-conn-1111",
            "label": "AGY-Pro-01",
            "protocol": "antigravity",
            "wire": "gemini",
            "oauth": true,
            "enabled": true,
            "offer_provider": "gemini",
            "models": [{"id": "connection/agy-conn-1111/h2", "name": "gemini-2.5-pro"}]
        }),
        json!({
            "id": "gem-api-1111",
            "label": "Gemini Key",
            "protocol": "gemini_api_key",
            "wire": "gemini",
            "oauth": false,
            "enabled": true,
            "offer_provider": "gemini",
            "models": [{"id": "connection/gem-api-1111/h3", "name": "gemini-2.5-flash"}]
        }),
        json!({
            "id": "claude-oauth-1",
            "label": "Claude OAuth",
            "protocol": "messages",
            "wire": "messages",
            "oauth": true,
            "enabled": true,
            "offer_provider": "claude",
            "models": [{"id": "connection/claude-oauth-1/h4", "name": "claude-sonnet-4"}]
        }),
    ];

    // Default (oauth_market_allowed = false): ONLY official Gemini API Key appears; OAuth is local-only!
    let default_rows = crate::offers::candidates(&cfg, &connections, &json!({}), true, false);
    assert_eq!(default_rows.len(), 1, "by default only official API Keys appear in market candidates");
    assert_eq!(default_rows[0].upstream_id, "connection/gem-api-1111/h3");
    assert_eq!(default_rows[0].source_kind, "gemini_api");

    // Opt-in cloud-pool mode (oauth_market_allowed = true): Codex & AGY OAuth join, Claude OAuth stays excluded!
    let rows = crate::offers::candidates(&cfg, &connections, &json!({}), true, true);
    assert_eq!(rows.len(), 3, "Claude OAuth must remain excluded and pooled Codex OAuth must deduplicate");

    let codex = rows.iter().find(|r| r.id == "gpt-5.4").unwrap();
    assert_eq!(codex.upstream_id, "connection/codex-conn-1111/h1");
    assert_eq!(codex.provider, "codex");
    assert_eq!(codex.wire, "responses");
    assert!(codex.oauth);
    assert_eq!(codex.pool_count, 2);
    assert_eq!(codex.label, "Codex 账号池（2 个账号）");

    let agy = rows.iter().find(|r| r.upstream_id == "connection/agy-conn-1111/h2").unwrap();
    assert_eq!(agy.id, "gemini-2.5-pro");
    assert_eq!(agy.provider, "gemini");
    assert_eq!(agy.wire, "gemini");
    assert!(agy.oauth);
    assert_eq!(agy.pool_count, 1);
    assert_eq!(agy.label, "AGY-Pro-01");

    let gem = rows.iter().find(|r| r.upstream_id == "connection/gem-api-1111/h3").unwrap();
    assert_eq!(gem.id, "gemini-2.5-flash");
    assert_eq!(gem.provider, "gemini");
    assert_eq!(gem.wire, "gemini");
    assert!(!gem.oauth);
    assert_eq!(gem.pool_count, 1);
    assert_eq!(gem.label, "Gemini Key");
}

#[test]
fn offers_candidates_deduplicates_pooled_oauth_models_and_keeps_api_keys_separate() {
    let codex_connections = vec![
        json!({
            "id": "1111aaaa-test",
            "label": "test",
            "protocol": "responses",
            "wire": "responses",
            "oauth": true,
            "enabled": true,
            "offer_provider": "codex",
            "pool_health": {"status": "healthy"},
            "models": [
                {"id": "connection/1111aaaa-test/luna", "name": "gpt-5.6-luna"},
                {"id": "connection/1111aaaa-test/terra", "name": "gpt-5.6-terra"}
            ]
        }),
        json!({
            "id": "a1c6220c-test1",
            "label": "Test1",
            "protocol": "responses",
            "wire": "responses",
            "oauth": true,
            "enabled": true,
            "offer_provider": "codex",
            "pool_health": {"status": "healthy"},
            "models": [
                {"id": "connection/a1c6220c-test1/luna", "name": "gpt-5.6-luna"},
                {"id": "connection/a1c6220c-test1/terra", "name": "gpt-5.6-terra"}
            ]
        }),
    ];

    // 1. Two Codex OAuth accounts exposing 2 models each -> 2 deduplicated canonical candidates when oauth_market_allowed = true.
    let rows = crate::offers::candidates(&Config::default(), &codex_connections, &json!({}), true, true);
    assert_eq!(rows.len(), 2, "two Codex OAuth accounts sharing 2 models must produce 2 candidates, not 4");
    for (idx, model) in ["gpt-5.6-luna", "gpt-5.6-terra"].iter().enumerate() {
        assert_eq!(rows[idx].id, *model);
        assert_eq!(rows[idx].pool_count, 2);
        assert_eq!(rows[idx].label, "Codex 账号池（2 个账号）");
        assert!(rows[idx].oauth);
        assert!(rows[idx].enabled);
    }

    // 2. Existing saved offer bound to account #2's upstream_id stays bound to account #2.
    let mut cfg_with_saved = Config::default();
    cfg_with_saved.offers.push(Offer {
        model: "gpt-5.6-luna".into(),
        provider: "codex".into(),
        upstream_model: "connection/a1c6220c-test1/luna".into(),
        input_price_per_m: "1.5".into(),
        output_price_per_m: "6.0".into(),
        enabled: true,
        wire: "responses".into(),
        use_platform_bid: true,
        source_kind: "oauth_codex".into(),
    });
    let saved_rows = crate::offers::candidates(&cfg_with_saved, &codex_connections, &json!({}), true, true);
    assert_eq!(saved_rows.len(), 2);
    let luna = saved_rows.iter().find(|r| r.id == "gpt-5.6-luna").unwrap();
    assert_eq!(luna.upstream_id, "connection/a1c6220c-test1/luna");
    assert_eq!(luna.pool_count, 2);
    assert_eq!(luna.label, "Codex 账号池（2 个账号）");

    // 3. When account #1 is cooling/unhealthy and no saved offer exists, prefer healthy enabled account #2.
    let cooling_connections = vec![
        json!({
            "id": "1111aaaa-test",
            "label": "test",
            "protocol": "responses",
            "wire": "responses",
            "oauth": true,
            "enabled": true,
            "offer_provider": "codex",
            "pool_health": {"status": "cooldown"},
            "models": [{"id": "connection/1111aaaa-test/luna", "name": "gpt-5.6-luna"}]
        }),
        json!({
            "id": "a1c6220c-test1",
            "label": "Test1",
            "protocol": "responses",
            "wire": "responses",
            "oauth": true,
            "enabled": true,
            "offer_provider": "codex",
            "pool_health": {"status": "healthy"},
            "models": [{"id": "connection/a1c6220c-test1/luna", "name": "gpt-5.6-luna"}]
        }),
    ];
    let healthy_rows = crate::offers::candidates(&Config::default(), &cooling_connections, &json!({}), true, true);
    assert_eq!(healthy_rows.len(), 1);
    assert_eq!(healthy_rows[0].upstream_id, "connection/a1c6220c-test1/luna");
    assert_eq!(healthy_rows[0].pool_count, 2);
    assert!(healthy_rows[0].enabled);

    // 4. Two Antigravity OAuth accounts deduplicate with Gemini OAuth pool label, while two official OpenAI API keys stay separate.
    let mixed_connections = vec![
        json!({
            "id": "agy-acct-1",
            "label": "AGY 1",
            "protocol": "antigravity",
            "wire": "gemini",
            "oauth": true,
            "enabled": true,
            "offer_provider": "gemini",
            "models": [{"id": "connection/agy-acct-1/g25", "name": "gemini-2.5-pro"}]
        }),
        json!({
            "id": "agy-acct-2",
            "label": "AGY 2",
            "protocol": "antigravity",
            "wire": "gemini",
            "oauth": true,
            "enabled": true,
            "offer_provider": "gemini",
            "models": [{"id": "connection/agy-acct-2/g25", "name": "gemini-2.5-pro"}]
        }),
        json!({
            "id": "apikey11-openai",
            "label": "OpenAI Key A",
            "base": "https://api.openai.com/v1/",
            "protocol": "chat_completions",
            "wire": "chat_completions",
            "oauth": false,
            "enabled": true,
            "offer_provider": "custom",
            "models": [{"id": "connection/apikey11-openai/m1", "name": "gpt-4o"}]
        }),
        json!({
            "id": "apikey22-openai",
            "label": "OpenAI Key B",
            "base": "https://api.openai.com/v1/",
            "protocol": "chat_completions",
            "wire": "chat_completions",
            "oauth": false,
            "enabled": true,
            "offer_provider": "custom",
            "models": [{"id": "connection/apikey22-openai/m1", "name": "gpt-4o"}]
        }),
    ];
    let mixed_rows = crate::offers::candidates(&Config::default(), &mixed_connections, &json!({}), true, true);
    assert_eq!(mixed_rows.len(), 3, "2 AGY OAuth accounts merge to 1, while 2 API-key connections stay 2");
    assert_eq!(mixed_rows[0].id, "gemini-2.5-pro");
    assert_eq!(mixed_rows[0].pool_count, 2);
    assert_eq!(mixed_rows[0].label, "Antigravity 账号池（2 个账号）");

    assert_eq!(mixed_rows[1].id, "gpt-4o");
    assert_eq!(mixed_rows[1].pool_count, 1);
    assert_eq!(mixed_rows[1].label, "OpenAI Key A");
    assert!(!mixed_rows[1].oauth);

    assert_eq!(mixed_rows[2].id, "gpt-4o-apikey22");
    assert_eq!(mixed_rows[2].pool_count, 1);
    assert_eq!(mixed_rows[2].label, "OpenAI Key B");
    assert!(!mixed_rows[2].oauth);
}

#[test]
fn runner_body_has_usage_and_core_gemini_metering() {
    let gemini_body = json!({
        "candidates": [{"content": {"parts": [{"text": "hello"}]}}],
        "usageMetadata": {
            "promptTokenCount": 1200,
            "cachedContentTokenCount": 300,
            "candidatesTokenCount": 150,
            "thoughtsTokenCount": 450
        }
    });
    let raw = serde_json::to_vec(&gemini_body).unwrap();
    assert!(crate::runner::body_has_usage(&raw));
    assert!(crate::runner::chunk_has_usage(&raw));

    let core_usage = asale_client_core::executor::usage_from_body(&raw);
    assert_eq!(core_usage.input_tokens, 900);
    assert_eq!(core_usage.cache_read_tokens, 300);
    assert_eq!(core_usage.output_tokens, 600);

    // Null or empty usage objects must not mark usage_known=true.
    for empty_case in [
        json!({"usage": null}),
        json!({"usage": {}}),
        json!({"usageMetadata": null}),
        json!({"usageMetadata": {}}),
        json!({"response": {"usageMetadata": {}}}),
        json!({"message": {"usage": null}}),
    ] {
        assert!(
            !crate::runner::body_has_usage(&serde_json::to_vec(&empty_case).unwrap()),
            "unexpected usage_known=true for {empty_case}"
        );
    }
    assert!(crate::runner::body_has_usage(
        &serde_json::to_vec(&json!({"usage": {"input_tokens": 10, "output_tokens": 5}})).unwrap()
    ));
}

#[test]
fn market_pricing_endpoint_and_platform_bid_quote_submission_work_offline() {
    use axum::{
        body::{to_bytes, Body},
        http::{HeaderMap, Request, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use serde_json::Value;
    use std::sync::Arc;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("market-bid-pricing", || {
        crate::testenv::with_oauth_market_env(Some("1"), || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let received_quote = Arc::new(tokio::sync::Mutex::new(None::<Value>));
            let received_srv = Arc::clone(&received_quote);
            let gateway = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin = format!("http://{}", gateway.local_addr().unwrap());
            let fixture = Router::new()
                .route(
                    "/market/api/node/pricing",
                    get(|headers: HeaderMap| async move {
                        assert_eq!(headers["authorization"], "Bearer bid-secret");
                        assert_eq!(headers["x-node-id"], "bid-node");
                        Json(json!({
                            "currency": "USD",
                            "prices": [
                                {"model": "gpt-5.4", "bid_input_per_m": "2.00", "bid_output_per_m": "12.00", "wire": "responses"},
                                {"model": "gemini-2.5-pro", "bid_input_per_m": "1.25", "bid_output_per_m": "10.00", "wire": "gemini"}
                            ]
                        }))
                    }),
                )
                .route("/market/api/node/account", get(|| async { Json(json!({"quotes": []})) }))
                .route(
                    "/market/api/node/quotes",
                    post(move |Json(quote): Json<Value>| {
                        let received_srv = Arc::clone(&received_srv);
                        async move {
                            *received_srv.lock().await = Some(quote.clone());
                            (
                                StatusCode::CREATED,
                                Json(json!({"id": "q-auto-1", "model": quote["model"], "approved": true, "enabled": true})),
                            )
                        }
                    }),
                );
            let server = tokio::spawn(async move { axum::serve(gateway, fixture).await.unwrap() });

            let app = App::open_for_mode(true).await.unwrap();
            let router = crate::control::router(app.clone());

            // Unbound returns graceful { bound: false, prices: [] }.
            let unbound = router
                .clone()
                .oneshot(
                    Request::get("/api/market/pricing")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(unbound.status(), StatusCode::OK);
            let unbound_json: Value =
                serde_json::from_slice(&to_bytes(unbound.into_body(), 4096).await.unwrap()).unwrap();
            assert_eq!(unbound_json["bound"], false);
            assert_eq!(unbound_json["prices"], json!([]));

            // Bind node + seed Codex OAuth connection.
            let signer = SigningKey::generate(&mut rand::rngs::OsRng);
            *app.binding.write().await = Some(Binding {
                gateway_url: origin.clone(),
                node_id: "bid-node".into(),
                node_secret: "bid-secret".into(),
                gateway_public_key: B64.encode(signer.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });
            let expires = crate::state::now() + 3600;
            crate::keychain::set(
                "node.model_connections",
                &json!([{
                    "id": "codex-bid-1",
                    "label": "Codex Bid",
                    "base": "https://chatgpt.com/backend-api/codex/",
                    "protocol": "responses",
                    "models": ["gpt-5.4"],
                    "key": "codex-tok",
                    "oauth": {"refresh": "ref", "expires": expires, "account": "acct-1"},
                    "enabled": true
                }])
                .to_string(),
            )
            .unwrap();

            // Bound pricing returns CAT platform Bid catalog.
            let pricing = router
                .clone()
                .oneshot(
                    Request::get("/api/market/pricing")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(pricing.status(), StatusCode::OK);
            let pricing_json: Value =
                serde_json::from_slice(&to_bytes(pricing.into_body(), 8192).await.unwrap()).unwrap();
            assert_eq!(pricing_json["bound"], true);
            assert_eq!(pricing_json["prices"].as_array().unwrap().len(), 2);

            // Save offer via /api/quotes/save and submit with use_platform_bid: true.
            let save_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/quotes/save")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!([{"model": "gpt-5.4", "input": "2", "output": "12", "enabled": true}])
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(save_resp.status(), StatusCode::OK);
            assert_eq!(app.config.read().await.offers[0].wire, "responses");
            assert_eq!(app.config.read().await.offers[0].provider, "codex");

            let submit_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/quotes/submit")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"models": ["gpt-5.4"], "use_platform_bid": true}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(submit_resp.status(), StatusCode::OK);
            let submit_json: Value =
                serde_json::from_slice(&to_bytes(submit_resp.into_body(), 8192).await.unwrap()).unwrap();
            assert_eq!(submit_json["quotes"][0]["approved"], true);

            let sent = received_quote.lock().await.clone().unwrap();
            assert_eq!(sent["model"], "gpt-5.4");
            assert_eq!(sent["provider"], "codex");
            assert_eq!(sent["wire"], "responses");
            assert_eq!(sent["use_platform_bid"], true);

            // available_models() includes healthy Codex OAuth offer when unpaused, and excludes it when auth_failed.
            app.set_paused(false).await.unwrap();
            assert_eq!(app.available_models().await, vec!["gpt-5.4"]);
            let cands = crate::connections::pool_candidates().unwrap();
            let (_, mut lease) = app
                .connection_pool
                .acquire(&cands, "gpt-5.4", None, Some("codex-bid-1"), &std::collections::HashSet::new(), crate::state::now())
                .unwrap();
            app.connection_pool.record_error(
                &mut lease,
                asale_client_core::pool::UpstreamErrorKind::AuthFailed,
                "401 revoked",
                false,
                crate::state::now(),
            );
            assert!(app.available_models().await.is_empty());

            server.abort();
        });
        });
    });
}

#[test]
fn market_ws_jobs_execute_native_chat_codex_gemini_and_antigravity_with_usage_metering() {
    use axum::{
        http::{header, HeaderMap, StatusCode},
        routing::post,
        Json, Router,
    };
    use serde_json::Value;
    use std::sync::Arc;

    crate::testenv::with_temp_data_dir("market-ws-native-passthrough", || {
        crate::testenv::with_oauth_market_env(Some("1"), || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let origin = format!("http://{addr}");

            let upstream_router = Router::new()
                // 1. OpenAI Chat Completions
                .route(
                    "/v1/chat/completions",
                    post(|headers: HeaderMap, Json(body): Json<Value>| async move {
                        assert_eq!(headers[header::AUTHORIZATION], "Bearer chat-key");
                        assert_eq!(body["model"], "gpt-4o-mini");
                        assert_eq!(body["max_tokens"], 256);
                        Json(json!({
                            "id": "chatcmpl-1",
                            "choices": [{"message": {"role": "assistant", "content": "ok-chat"}}],
                            "usage": {
                                "prompt_tokens": 100,
                                "prompt_tokens_details": {"cached_tokens": 40},
                                "completion_tokens": 25
                            }
                        }))
                    }),
                )
                // 2. Codex OAuth Responses (SSE)
                .route(
                    "/backend-api/codex/responses",
                    post(|headers: HeaderMap, Json(body): Json<Value>| async move {
                        assert_eq!(headers[header::AUTHORIZATION], "Bearer codex-access-tok");
                        assert_eq!(headers["chatgpt-account-id"], "acct-codex-99");
                        assert_eq!(body["model"], "gpt-5.4");
                        assert_eq!(body["stream"], true);
                        assert_eq!(body["store"], false);
                        assert!(body["instructions"].is_string());
                        let sse = concat!(
                            "data: {\"type\":\"response.output_text.delta\",\"delta\":\"hi\"}\n\n",
                            "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp-1\",\"usage\":{\"input_tokens\":500,\"input_tokens_details\":{\"cached_tokens\":200},\"output_tokens\":45}}}\n\n"
                        );
                        (
                            StatusCode::OK,
                            [(header::CONTENT_TYPE, "text/event-stream")],
                            sse,
                        )
                    }),
                )
                // 3. Gemini API Key (:generateContent & :streamGenerateContent)
                .route(
                    "/v1beta/models/*rest",
                    post(|axum::extract::Path(rest): axum::extract::Path<String>, headers: HeaderMap, Json(body): Json<Value>| async move {
                        use axum::response::IntoResponse;
                        assert_eq!(headers["x-goog-api-key"], "gem-api-secret");
                        assert!(body.get("model").is_none(), "Gemini JSON body must not contain top-level model");
                        if rest == "gemini-2.5-flash:generateContent" {
                            assert_eq!(body["generationConfig"]["maxOutputTokens"], 256);
                            Json(json!({
                                "candidates": [{"content": {"parts": [{"text": "ok-gem-api"}]}}],
                                "usageMetadata": {
                                    "promptTokenCount": 400,
                                    "cachedContentTokenCount": 100,
                                    "candidatesTokenCount": 30,
                                    "thoughtsTokenCount": 70
                                }
                            }))
                            .into_response()
                        } else if rest == "gemini-2.5-flash:streamGenerateContent" {
                            let sse = "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"gem-stream\"}]}}],\"usageMetadata\":{\"promptTokenCount\":220,\"cachedContentTokenCount\":20,\"candidatesTokenCount\":15,\"thoughtsTokenCount\":35}}\n\n";
                            (
                                StatusCode::OK,
                                [(header::CONTENT_TYPE, "text/event-stream")],
                                sse,
                            )
                                .into_response()
                        } else {
                            StatusCode::NOT_FOUND.into_response()
                        }
                    }),
                )
                // 4. Antigravity OAuth (/v1internal:generateContent & /v1internal:streamGenerateContent)
                .fallback(post(|uri: axum::http::Uri, headers: HeaderMap, Json(body): Json<Value>| async move {
                    use axum::response::IntoResponse;
                    assert_eq!(headers[header::AUTHORIZATION], "Bearer agy-access-tok");
                    assert_eq!(body["project"], "proj-agy-cached");
                    assert_eq!(body["model"], "gemini-2.5-pro");
                    if uri.path() == "/v1internal:generateContent" {
                        Json(json!({
                            "response": {
                                "candidates": [{"content": {"parts": [{"text": "ok-agy-unary"}]}}],
                                "usageMetadata": {
                                    "promptTokenCount": 800,
                                    "cachedContentTokenCount": 300,
                                    "candidatesTokenCount": 40,
                                    "thoughtsTokenCount": 160
                                }
                            }
                        }))
                        .into_response()
                    } else if uri.path() == "/v1internal:streamGenerateContent" {
                        let sse = "data: {\"response\":{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"ok-agy-stream\"}]}}],\"usageMetadata\":{\"promptTokenCount\":600,\"cachedContentTokenCount\":150,\"candidatesTokenCount\":50,\"thoughtsTokenCount\":100}}}\n\n";
                        (
                            StatusCode::OK,
                            [(header::CONTENT_TYPE, "text/event-stream")],
                            sse,
                        )
                            .into_response()
                    } else {
                        StatusCode::NOT_FOUND.into_response()
                    }
                }));

            let upstream_srv =
                tokio::spawn(async move { axum::serve(listener, upstream_router).await.unwrap() });

            let app = App::open_for_mode(true).await.unwrap();
            app.set_antigravity_endpoints(Some(crate::state::AntigravityEndpoints {
                authorize_url: format!("{origin}/auth"),
                token_url: format!("{origin}/token"),
                control_base: format!("{origin}/v1internal"),
                inference_base: format!("{origin}/v1internal"),
            }))
            .await;

            let expires = crate::state::now() + 3600;
            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "chat-conn",
                        "label": "OpenAI Chat",
                        "base": format!("{origin}/v1/"),
                        "protocol": "chat_completions",
                        "models": ["gpt-4o-mini"],
                        "key": "chat-key",
                        "enabled": true
                    },
                    {
                        "id": "codex-conn",
                        "label": "Codex OAuth",
                        "base": format!("{origin}/backend-api/codex/"),
                        "protocol": "responses",
                        "models": ["gpt-5.4"],
                        "key": "codex-access-tok",
                        "oauth": {"refresh": "codex-ref", "expires": expires, "account": "acct-codex-99"},
                        "enabled": true
                    },
                    {
                        "id": "gem-api-conn",
                        "label": "Gemini Key",
                        "base": origin,
                        "protocol": "gemini_api_key",
                        "models": ["gemini-2.5-flash"],
                        "key": "gem-api-secret",
                        "enabled": true
                    },
                    {
                        "id": "agy-conn",
                        "label": "AGY OAuth",
                        "base": origin,
                        "protocol": "antigravity",
                        "models": ["gemini-2.5-pro"],
                        "key": "agy-access-tok",
                        "antigravity": {"refresh_token": "agy-ref", "expires_at": expires, "email": "agy@example.com", "project": "proj-agy-cached"},
                        "enabled": true
                    }
                ])
                .to_string(),
            )
            .unwrap();

            let conns = crate::connections::saved().unwrap();
            let model_id_for = |conn_id: &str| {
                conns
                    .iter()
                    .find(|c| c.id == conn_id)
                    .unwrap()
                    .model_id(0)
            };
            let chat_up = model_id_for("chat-conn");
            let codex_up = model_id_for("codex-conn");
            let gem_up = model_id_for("gem-api-conn");
            let agy_up = model_id_for("agy-conn");

            let signer = SigningKey::generate(&mut rand::rngs::OsRng);
            *app.binding.write().await = Some(Binding {
                gateway_url: "http://127.0.0.1:9".into(),
                node_id: "node-ws".into(),
                node_secret: "secret".into(),
                gateway_public_key: B64.encode(signer.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });
            app.save_config(Config {
                paused: false,
                offers: vec![
                    Offer {
                        model: "gpt-4o-mini".into(),
                        provider: "custom".into(),
                        upstream_model: chat_up.clone(),
                        input_price_per_m: "0.15".into(),
                        output_price_per_m: "0.60".into(),
                        enabled: true,
                        wire: "chat_completions".into(),
                        use_platform_bid: false,
                        source_kind: String::new(),
                    },
                    Offer {
                        model: "gpt-5.4".into(),
                        provider: "codex".into(),
                        upstream_model: codex_up.clone(),
                        input_price_per_m: "2.00".into(),
                        output_price_per_m: "12.00".into(),
                        enabled: true,
                        wire: "responses".into(),
                        use_platform_bid: true,
                        source_kind: "oauth_codex".into(),
                    },
                    Offer {
                        model: "gemini-2.5-flash".into(),
                        provider: "gemini".into(),
                        upstream_model: gem_up.clone(),
                        input_price_per_m: "0.30".into(),
                        output_price_per_m: "2.50".into(),
                        enabled: true,
                        wire: "gemini".into(),
                        use_platform_bid: false,
                        source_kind: String::new(),
                    },
                    Offer {
                        model: "gemini-2.5-pro".into(),
                        provider: "gemini".into(),
                        upstream_model: agy_up.clone(),
                        input_price_per_m: "1.25".into(),
                        output_price_per_m: "10.00".into(),
                        enabled: true,
                        wire: "gemini".into(),
                        use_platform_bid: true,
                        source_kind: "oauth_antigravity".into(),
                    },
                ],
                ..Config::default()
            })
            .await
            .unwrap();

            let avail = app.available_models().await;
            // Custom localhost chat-conn & gem-api-conn are classified as CustomUrl and strictly withheld from market!
            assert_eq!(avail, vec!["gpt-5.4", "gemini-2.5-pro"]);

            let run_job = |task_id: &str,
                           public_model: &str,
                           provider: &str,
                           upstream_model: &str,
                           url: &str,
                           stream: bool,
                           body: Value| {
                let app = Arc::clone(&app);
                let signer = signer.clone();
                let task_id = task_id.to_owned();
                let public_model = public_model.to_owned();
                let provider = provider.to_owned();
                let upstream_model = upstream_model.to_owned();
                let url = url.to_owned();
                async move {
                    let exp = crate::state::now() + 120;
                    let budget = 256i64;
                    let quota_sig = B64.encode(
                        signer
                            .sign(format!("{task_id}|{upstream_model}|{budget}|{exp}").as_bytes())
                            .to_bytes(),
                    );
                    let req_payload = json!({
                        "id": task_id,
                        "task_id": task_id,
                        "quota_sig": quota_sig,
                        "model": upstream_model,
                        "exp": exp,
                        "budget_tokens": budget,
                        "stream": stream,
                        "upstream": {
                            "provider": provider,
                            "method": "POST",
                            "url": url,
                            "headers": {"content-type": "application/json"},
                            "body_b64": B64.encode(body.to_string())
                        }
                    });
                    let raw = serde_json::to_vec(&req_payload).unwrap();
                    let sig = B64.encode(signer.sign(&raw).to_bytes());
                    let job = SignedJob {
                        request_b64: B64.encode(&raw),
                        signature: sig,
                        public_model,
                        affinity_key: None,
                    };
                    let (payload, verifier, affinity_key) = verify_job(&app, &task_id, job).await.unwrap().into_public_parts().unwrap();
                    let (tx, mut rx) = tokio::sync::mpsc::channel(32);
                    let (_cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
                    crate::runner::execute(app, payload, verifier, tx, cancel_rx, true, affinity_key).await;
                    let mut events = Vec::new();
                    while let Some(ev) = rx.recv().await {
                        events.push(ev);
                    }
                    events
                }
            };

            // A. Custom localhost chat-conn & gem-api-conn are blocked at Gate 5 (`verify_job`)!
            {
                let exp = crate::state::now() + 120;
                let make_blocked_job = |task_id: &str, public_model: &str, provider: &str, upstream_model: &str, url: &str| {
                    let req_payload = json!({
                        "id": task_id,
                        "task_id": task_id,
                        "quota_sig": "",
                        "model": upstream_model,
                        "exp": exp,
                        "budget_tokens": 256,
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
                    SignedJob {
                        request_b64: B64.encode(&raw),
                        signature: sig,
                        public_model: public_model.into(),
                        affinity_key: None,
                    }
                };
                assert!(verify_job(&app, "job-chat", make_blocked_job(
                    "job-chat", "gpt-4o-mini", "custom", &chat_up, "https://placeholder.invalid/v1/chat/completions"
                )).await.is_err());
                assert!(verify_job(&app, "job-gem-unary", make_blocked_job(
                    "job-gem-unary", "gemini-2.5-flash", "gemini", &gem_up, "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
                )).await.is_err());
            }

            // B. /v1/responses via Codex OAuth (cloud-pool opt-in)
            let evs = run_job(
                "job-codex",
                "gpt-5.4",
                "codex",
                &codex_up,
                "https://chatgpt.com/backend-api/codex/responses",
                true,
                json!({"model": "gpt-5.4", "input": "hello codex"}),
            )
            .await;
            let end = evs
                .iter()
                .find(|e| e.msg_type == "stream_end")
                .unwrap_or_else(|| panic!("expected stream_end for codex, got: {evs:?}"));
            assert_eq!(end.payload["usage_known"], true);
            assert_eq!(end.payload["usage"]["input_tokens"], 300);
            assert_eq!(end.payload["usage"]["cache_read_tokens"], 200);
            assert_eq!(end.payload["usage"]["output_tokens"], 45);

            // E. /v1beta/models/gemini-2.5-pro:generateContent (Antigravity OAuth unary)
            let evs = run_job(
                "job-agy-unary",
                "gemini-2.5-pro",
                "gemini",
                &agy_up,
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent",
                false,
                json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]}),
            )
            .await;
            let resp = evs.iter().find(|e| e.msg_type == "http_response").unwrap();
            assert_eq!(resp.payload["usage_known"], true);
            assert_eq!(resp.payload["usage"]["input_tokens"], 500);
            assert_eq!(resp.payload["usage"]["cache_read_tokens"], 300);
            assert_eq!(resp.payload["usage"]["output_tokens"], 200);
            let decoded: Value =
                serde_json::from_slice(&B64.decode(resp.payload["body_b64"].as_str().unwrap()).unwrap())
                    .unwrap();
            assert_eq!(decoded["candidates"][0]["content"]["parts"][0]["text"], "ok-agy-unary");

            // F. /v1beta/models/gemini-2.5-pro:streamGenerateContent (Antigravity OAuth SSE)
            let evs = run_job(
                "job-agy-stream",
                "gemini-2.5-pro",
                "gemini",
                &agy_up,
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse",
                true,
                json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]}),
            )
            .await;
            let chunks: String = evs
                .iter()
                .filter(|e| e.msg_type == "stream_chunk")
                .map(|e| {
                    String::from_utf8(
                        B64.decode(e.payload["data_b64"].as_str().unwrap()).unwrap(),
                    )
                    .unwrap()
                })
                .collect();
            assert!(chunks.contains("ok-agy-stream"), "unwrapped SSE must contain native Gemini text: {chunks}");
            let end = evs
                .iter()
                .find(|e| e.msg_type == "stream_end")
                .unwrap_or_else(|| panic!("expected stream_end for codex, got: {evs:?}"));
            assert_eq!(end.payload["usage_known"], true);
            assert_eq!(end.payload["usage"]["input_tokens"], 450);
            assert_eq!(end.payload["usage"]["cache_read_tokens"], 150);
            assert_eq!(end.payload["usage"]["output_tokens"], 150);

            upstream_srv.abort();
        });
        });
    });
}
