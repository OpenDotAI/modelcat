use crate::{
    config::Binding,
    state::App,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::SigningKey;
use serde_json::json;

#[test]
fn cat_platform_discovery_readonly_test_all_four_wires_and_unique_pins() {
    use axum::{
        body::{to_bytes, Body},
        http::{HeaderMap, Request, StatusCode, Uri},
        response::IntoResponse,
        routing::{get, post},
        Json, Router,
    };
    use serde_json::Value;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("cat-platform-m1-all-wires", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let inference_hits = Arc::new(AtomicUsize::new(0));
            let received_auth = Arc::new(tokio::sync::Mutex::new(Vec::<(String, String, Option<String>)>::new()));
            let regions_auth = Arc::new(tokio::sync::Mutex::new(Vec::<String>::new()));

            let inf_h1 = Arc::clone(&inference_hits);
            let inf_h2 = Arc::clone(&inference_hits);
            let inf_h3 = Arc::clone(&inference_hits);
            let inf_h4 = Arc::clone(&inference_hits);
            let ra1 = Arc::clone(&received_auth);
            let ra2 = Arc::clone(&received_auth);
            let ra3 = Arc::clone(&received_auth);
            let ra4 = Arc::clone(&received_auth);
            let reg_a = Arc::clone(&regions_auth);

            let cat_router = Router::new()
                .route(
                    "/market/api/buyer/models",
                    get(|headers: HeaderMap| async move {
                        let auth = headers
                            .get("authorization")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        if auth != "Bearer sk-cat-override-secret-9988"
                            && auth != "Bearer sk-cat-global-secret-1122"
                        {
                            return StatusCode::UNAUTHORIZED.into_response();
                        }
                        Json(json!({
                            "currency": "USDT",
                            "allow_paid_fallback": false,
                            "self_free": [
                                {
                                    "id": "my/gpt-5.4",
                                    "canonical_model": "gpt-5.4",
                                    "lane": "self_free",
                                    "wires": ["responses"],
                                    "online": true,
                                    "paused": false
                                },
                                {
                                    "id": "my/gemini-2.5-pro",
                                    "canonical_model": "gemini-2.5-pro",
                                    "lane": "self_free",
                                    "wires": ["gemini"],
                                    "online": true,
                                    "paused": false
                                },
                                {
                                    "id": "my/paused-model",
                                    "canonical_model": "paused-model",
                                    "lane": "self_free",
                                    "wires": ["chat_completions"],
                                    "online": true,
                                    "paused": true
                                }
                            ],
                            "market_paid": [
                                {
                                    "id": "gpt-5.4",
                                    "canonical_model": "gpt-5.4",
                                    "lane": "market_paid",
                                    "wires": ["chat_completions"],
                                    "online": true,
                                    "paused": false,
                                    "input_price_per_m": 1.5,
                                    "output_price_per_m": 6.0
                                },
                                {
                                    "id": "claude-sonnet-4",
                                    "canonical_model": "claude-sonnet-4",
                                    "lane": "market_paid",
                                    "wires": ["messages"],
                                    "online": true,
                                    "paused": false,
                                    "input_price_per_m": 3.0,
                                    "output_price_per_m": 15.0
                                }
                            ]
                        }))
                        .into_response()
                    }),
                )
                .route(
                    "/v1/responses",
                    post(move |headers: HeaderMap, Json(body): Json<Value>| {
                        let inf = Arc::clone(&inf_h1);
                        let ra = Arc::clone(&ra1);
                        async move {
                            inf.fetch_add(1, Ordering::SeqCst);
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            ra.lock().await.push(("/v1/responses".into(), auth, body["model"].as_str().map(str::to_owned)));
                            Json(json!({
                                "id": "resp_cat_1",
                                "output_text": "ok-responses",
                                "usage": {"input_tokens": 11, "output_tokens": 7}
                            }))
                        }
                    }),
                )
                .route(
                    "/v1/chat/completions",
                    post(move |headers: HeaderMap, Json(body): Json<Value>| {
                        let inf = Arc::clone(&inf_h2);
                        let ra = Arc::clone(&ra2);
                        async move {
                            inf.fetch_add(1, Ordering::SeqCst);
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            ra.lock().await.push(("/v1/chat/completions".into(), auth, body["model"].as_str().map(str::to_owned)));
                            Json(json!({
                                "id": "chat_cat_1",
                                "choices": [{"message": {"content": "ok-chat"}}],
                                "usage": {"prompt_tokens": 13, "completion_tokens": 5}
                            }))
                        }
                    }),
                )
                .route(
                    "/v1/messages",
                    post(move |headers: HeaderMap, Json(body): Json<Value>| {
                        let inf = Arc::clone(&inf_h3);
                        let ra = Arc::clone(&ra3);
                        async move {
                            inf.fetch_add(1, Ordering::SeqCst);
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            ra.lock().await.push(("/v1/messages".into(), auth, body["model"].as_str().map(str::to_owned)));
                            Json(json!({
                                "id": "msg_cat_1",
                                "content": [{"type": "text", "text": "ok-messages"}],
                                "usage": {"input_tokens": 17, "output_tokens": 9}
                            }))
                        }
                    }),
                )
                .route(
                    "/v1beta/models/*rest",
                    post(move |uri: Uri, headers: HeaderMap| {
                        let inf = Arc::clone(&inf_h4);
                        let ra = Arc::clone(&ra4);
                        async move {
                            inf.fetch_add(1, Ordering::SeqCst);
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            // Inbound local ?key= must be stripped!
                            assert!(
                                !uri.query().unwrap_or("").contains("key="),
                                "inbound query key leaked to CAT gateway: {uri}"
                            );
                            ra.lock().await.push((uri.to_string(), auth, None));
                            Json(json!({
                                "candidates": [{"content": {"parts": [{"text": "ok-gemini"}]}}],
                                "usageMetadata": {"promptTokenCount": 19, "candidatesTokenCount": 4}
                            }))
                        }
                    }),
                )
                .route(
                    "/market/api/relay/regions",
                    get(move |headers: HeaderMap| {
                        let reg_a = Arc::clone(&reg_a);
                        async move {
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            reg_a.lock().await.push(auth);
                            Json(json!({"enabled": true, "default_region": "kr", "regions": []}))
                        }
                    }),
                );

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let cat_origin = format!("http://{}", listener.local_addr().unwrap());
            let cat_server = tokio::spawn(async move { axum::serve(listener, cat_router).await.unwrap() });

            // Secondary mock older CAT gateway returning 404 on /market/api/buyer/models -> fallback /v1/models
            let legacy_router = Router::new()
                .route("/market/api/buyer/models", get(|| async { StatusCode::NOT_FOUND }))
                .route(
                    "/v1/models",
                    get(|| async {
                        Json(json!({
                            "data": [
                                {"id": "legacy-paid-model"},
                                {"id": "my/self-fallback-model", "wires": ["responses", "chat_completions"]}
                            ]
                        }))
                    }),
                );
            let legacy_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let legacy_origin = format!("http://{}", legacy_listener.local_addr().unwrap());
            let legacy_server = tokio::spawn(async move { axum::serve(legacy_listener, legacy_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            let router = crate::control::router(app.clone());

            // Configure global CAT gateway to a DIFFERENT origin + set global key + binding node_secret
            {
                let mut cfg = app.config.read().await.clone();
                cfg.cat_relay.gateway_url = legacy_origin.clone();
                app.save_config(cfg).await.unwrap();
            }
            crate::keychain::set(
                crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF,
                "sk-cat-global-secret-1122",
            )
            .unwrap();
            let key = SigningKey::generate(&mut rand::rngs::OsRng);
            *app.binding.write().await = Some(Binding {
                gateway_url: cat_origin.clone(),
                node_id: "node-cat-test".into(),
                node_secret: "secret-node-should-never-be-buyer-key".into(),
                gateway_public_key: B64.encode(key.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });

            // 1. Origin-binding on cat_relay_regions: requesting `cat_origin` != `legacy_origin` must NOT send global key!
            let reg_resp = router
                .clone()
                .oneshot(
                    Request::get(format!("/api/cat-relay/regions?gateway_url={cat_origin}"))
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(reg_resp.status(), StatusCode::OK);
            assert!(
                !regions_auth
                    .lock()
                    .await
                    .iter()
                    .any(|a| a.contains("sk-cat-global-secret-1122")),
                "cat_relay_regions must NEVER send global key to a different gateway origin"
            );

            // 2. Global key mode on mismatched origin MUST fail closed (never fall back to binding.node_secret)!
            let mismatched_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/connections")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "label": "CAT Mismatch",
                                "base": cat_origin,
                                "protocol": "cat_platform",
                                "cat_key_mode": "global"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(mismatched_resp.status(), StatusCode::BAD_REQUEST);

            // 3. Create CatPlatform connection with Override key -> saved in cat_platform_key.<id>, NEVER plaintext!
            let create_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/connections")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "label": "CAT Platform",
                                "base": cat_origin,
                                "protocol": "cat_platform",
                                "cat_key_mode": "override",
                                "key": "sk-cat-override-secret-9988"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(create_resp.status(), StatusCode::OK);
            let create_body = to_bytes(create_resp.into_body(), 65536).await.unwrap();
            let create_str = String::from_utf8_lossy(&create_body);
            assert!(
                !create_str.contains("sk-cat-override-secret-9988"),
                "plaintext CAT key must NEVER appear in CRUD response"
            );
            let created: Value = serde_json::from_slice(&create_body).unwrap();
            let conn_id = created["id"].as_str().unwrap().to_owned();
            assert_eq!(created["has_cat_key"], true);
            assert!(created["cat_key_masked"].as_str().unwrap().contains("9988"));
            let saved_conn = crate::connections::find_by_id(&conn_id).unwrap();
            assert!(saved_conn.key.is_empty(), "Connection.key must stay empty for CatPlatform");
            assert_eq!(
                crate::keychain::get(&crate::connections::cat_platform_key_ref(&conn_id)).unwrap().as_deref(),
                Some("sk-cat-override-secret-9988")
            );

            // Verify CAT's real nested schema parsing: self_free (my/...), market_paid (float prices -> micros, top currency), paused -> !available!
            let models_arr = created["models"].as_array().unwrap();
            assert_eq!(models_arr.len(), 5);
            let pin_self_resp = models_arr[0]["id"].as_str().unwrap().to_owned();
            assert_eq!(models_arr[0]["route_id"], "self_free:my/gpt-5.4:responses");
            assert_eq!(models_arr[0]["invoke_model"], "my/gpt-5.4");
            assert_eq!(models_arr[0]["name"], "gpt-5.4");
            assert_eq!(models_arr[0]["source"], "self_free");
            assert_eq!(models_arr[0]["currency"], "USDT");
            let pin_self_gem = models_arr[1]["id"].as_str().unwrap().to_owned();
            assert_eq!(models_arr[1]["invoke_model"], "my/gemini-2.5-pro");
            assert_eq!(models_arr[2]["name"], "paused-model");
            assert_eq!(models_arr[2]["available"], false, "paused CAT self_free row must have available=false");
            let pin_paid_chat = models_arr[3]["id"].as_str().unwrap().to_owned();
            assert_eq!(models_arr[3]["ask_input_micros_per_m"], 1_500_000);
            assert_eq!(models_arr[3]["ask_output_micros_per_m"], 6_000_000);
            assert_eq!(models_arr[3]["currency"], "USDT");
            let pin_paid_msg = models_arr[4]["id"].as_str().unwrap().to_owned();
            assert_ne!(pin_self_resp, pin_paid_chat, "same-named self_free vs market_paid must have distinct pin IDs");

            // Verify CAT Gemini pin metadata does NOT advertise unsupported countTokens & rejects countTokens!
            let gem_meta = router
                .clone()
                .oneshot(
                    Request::get(format!("/v1beta/models/{pin_self_gem}"))
                        .header("x-goog-api-key", &app.api_token)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(gem_meta.status(), StatusCode::OK);
            let gem_meta_json: Value =
                serde_json::from_slice(&to_bytes(gem_meta.into_body(), 16384).await.unwrap())
                    .unwrap();
            let methods = gem_meta_json["supportedGenerationMethods"].as_array().unwrap();
            assert!(
                !methods.iter().any(|m| m.as_str() == Some("countTokens")),
                "CAT Gemini pin must NOT advertise unsupported countTokens"
            );
            let count_rej = router
                .clone()
                .oneshot(
                    Request::post(format!("/v1beta/models/{pin_self_gem}:countTokens"))
                        .header("x-goog-api-key", &app.api_token)
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"contents": []}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(count_rej.status(), StatusCode::NOT_FOUND);

            // Verify /api/status never leaks plaintext CAT key!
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
            let status_bytes = to_bytes(status_resp.into_body(), 1 << 20).await.unwrap();
            let status_text = String::from_utf8_lossy(&status_bytes);
            assert!(!status_text.contains("sk-cat-override-secret-9988"));
            assert!(!status_text.contains("sk-cat-global-secret-1122"));

            // 4. Read-only test_connection MUST perform 0 inference requests!
            let test_resp = router
                .clone()
                .oneshot(
                    Request::post(format!("/api/connections/{conn_id}/test"))
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from("{}"))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(test_resp.status(), StatusCode::OK);
            let test_json: Value =
                serde_json::from_slice(&to_bytes(test_resp.into_body(), 16384).await.unwrap())
                    .unwrap();
            assert_eq!(test_json["ok"], true);
            assert_eq!(test_json["status"], "healthy");
            assert_eq!(
                inference_hits.load(Ordering::SeqCst),
                0,
                "CatPlatform test_connection must be strictly read-only (0 inference requests)"
            );

            // 5. Wire mismatch rejected (400)!
            let wrong_wire = router
                .clone()
                .oneshot(
                    Request::post("/v1/chat/completions")
                        .header("authorization", format!("Bearer {}", app.api_token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"model": pin_self_resp, "messages": [{"role": "user", "content": "hi"}]}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(wrong_wire.status(), StatusCode::BAD_REQUEST);
            assert_eq!(inference_hits.load(Ordering::SeqCst), 0);

            // 6. Dispatch all 4 wires & verify invoke_model, auth isolation, percent-encoding, and UseKind!
            let r1 = router
                .clone()
                .oneshot(
                    Request::post("/v1/responses")
                        .header("authorization", format!("Bearer {}", app.api_token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"model": pin_self_resp, "input": "hi"}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r1.status(), StatusCode::OK);
            let _ = to_bytes(r1.into_body(), 8192).await.unwrap();

            let r2 = router
                .clone()
                .oneshot(
                    Request::post("/v1/chat/completions")
                        .header("authorization", format!("Bearer {}", app.api_token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"model": pin_paid_chat, "messages": [{"role": "user", "content": "hi"}]}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r2.status(), StatusCode::OK);
            let _ = to_bytes(r2.into_body(), 8192).await.unwrap();

            let r3 = router
                .clone()
                .oneshot(
                    Request::post("/v1/messages")
                        .header("x-api-key", &app.api_token)
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"model": pin_paid_msg, "max_tokens": 32, "messages": [{"role": "user", "content": "hi"}]}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r3.status(), StatusCode::OK);
            let _ = to_bytes(r3.into_body(), 8192).await.unwrap();

            let r4 = router
                .clone()
                .oneshot(
                    Request::post(format!(
                        "/v1beta/models/{pin_self_gem}:generateContent?key={}",
                        app.api_token
                    ))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]}).to_string(),
                    ))
                    .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r4.status(), StatusCode::OK);
            let _ = to_bytes(r4.into_body(), 8192).await.unwrap();

            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            assert_eq!(inference_hits.load(Ordering::SeqCst), 4);

            let sent = received_auth.lock().await.clone();
            assert_eq!(sent[0], ("/v1/responses".into(), "Bearer sk-cat-override-secret-9988".into(), Some("my/gpt-5.4".into())));
            assert_eq!(sent[1], ("/v1/chat/completions".into(), "Bearer sk-cat-override-secret-9988".into(), Some("gpt-5.4".into())));
            assert_eq!(sent[2], ("/v1/messages".into(), "Bearer sk-cat-override-secret-9988".into(), Some("claude-sonnet-4".into())));
            assert_eq!(
                sent[3].0,
                "/v1beta/models/my/gemini-2.5-pro:generateContent",
                "Gemini my/ namespace prefix must stay literal while canonical segment is encoded"
            );
            assert_eq!(sent[3].1, "Bearer sk-cat-override-secret-9988");

            // Check recorded UseKind values: 2 CatBuyerSelfFree + 2 CatBuyerMarketPaid, 0 daily_market_tokens!
            let records = app.records.lock().unwrap().clone();
            let self_free_count = records
                .iter()
                .filter(|r| r.use_kind == Some(crate::state::UseKind::CatBuyerSelfFree))
                .count();
            let market_paid_count = records
                .iter()
                .filter(|r| r.use_kind == Some(crate::state::UseKind::CatBuyerMarketPaid))
                .count();
            assert_eq!(self_free_count, 2);
            assert_eq!(market_paid_count, 2);
            assert_eq!(app.today_market_tokens(), 0);

            // 7. Older CAT gateway 404 -> graceful /v1/models fallback tagged as MarketPaid (using Global key on matching origin!)
            let legacy_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/connections")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "label": "CAT Legacy",
                                "base": legacy_origin,
                                "protocol": "cat_platform",
                                "cat_key_mode": "global"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(legacy_resp.status(), StatusCode::OK);
            let legacy_json: Value =
                serde_json::from_slice(&to_bytes(legacy_resp.into_body(), 16384).await.unwrap())
                    .unwrap();
            assert_eq!(legacy_json["models"][0]["name"], "legacy-paid-model");
            assert_eq!(legacy_json["models"][0]["source"], "market_paid");
            assert_eq!(legacy_json["models"][1]["invoke_model"], "my/self-fallback-model");
            assert_eq!(legacy_json["models"][1]["source"], "self_free", "my/ in /v1/models fallback must be tagged self_free");
            assert_eq!(legacy_json["models"][1]["wire"], "responses");
            assert_eq!(legacy_json["models"][2]["invoke_model"], "my/self-fallback-model");
            assert_eq!(legacy_json["models"][2]["source"], "self_free");
            assert_eq!(legacy_json["models"][2]["wire"], "chat_completions");

            // 8. Removing Override CatPlatform connection deletes cat_platform_key.<id> from keychain!
            let rm_resp = router
                .clone()
                .oneshot(
                    Request::post(format!("/api/connections/{conn_id}/remove"))
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(rm_resp.status(), StatusCode::OK);
            assert_eq!(
                crate::keychain::get(&crate::connections::cat_platform_key_ref(&conn_id)).unwrap(),
                None
            );

            cat_server.abort();
            legacy_server.abort();
        });
    });
}

#[test]
fn cat_platform_strict_zero_surprise_local_isolation() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("cat-platform-zero-surprise", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let cat_hits = Arc::new(AtomicUsize::new(0));
            let local_hits = Arc::new(AtomicUsize::new(0));
            let cat_h1 = Arc::clone(&cat_hits);
            let cat_h2 = Arc::clone(&cat_hits);
            let loc_h1 = Arc::clone(&local_hits);
            let loc_h2 = Arc::clone(&local_hits);

            let cat_router = Router::new()
                .route(
                    "/market/api/buyer/models",
                    get(|| async {
                        Json(json!({
                            "models": [
                                {"route_id": "paid:gpt-5.4", "model": "gpt-5.4", "invoke_model": "gpt-5.4", "wire": "responses", "source": "market_paid"},
                                {"route_id": "paid:gemini-2.5-pro", "model": "gemini-2.5-pro", "invoke_model": "gemini-2.5-pro", "wire": "gemini", "source": "market_paid"}
                            ]
                        }))
                    }),
                )
                .route(
                    "/v1/responses",
                    post(move || {
                        let c = Arc::clone(&cat_h1);
                        async move {
                            c.fetch_add(1, Ordering::SeqCst);
                            Json(json!({"id": "should-never-be-called"}))
                        }
                    }),
                )
                .route(
                    "/v1beta/models/*rest",
                    post(move || {
                        let c = Arc::clone(&cat_h2);
                        async move {
                            c.fetch_add(1, Ordering::SeqCst);
                            Json(json!({"candidates": []}))
                        }
                    }),
                );
            let cat_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let cat_origin = format!("http://{}", cat_listener.local_addr().unwrap());
            let cat_srv = tokio::spawn(async move { axum::serve(cat_listener, cat_router).await.unwrap() });

            let local_router = Router::new()
                .route("/v1/models", get(|| async { Json(json!({"data": [{"id": "gpt-5.4"}]})) }))
                .route(
                    "/v1/responses",
                    post(move || {
                        let l = Arc::clone(&loc_h1);
                        async move {
                            l.fetch_add(1, Ordering::SeqCst);
                            (StatusCode::TOO_MANY_REQUESTS, Json(json!({"error": "local 429"})))
                        }
                    }),
                )
                .route(
                    "/v1beta/models",
                    get(|| async { Json(json!({"models": [{"name": "models/gemini-2.5-pro"}]})) }),
                )
                .route(
                    "/v1beta/models/*rest",
                    post(move || {
                        let l = Arc::clone(&loc_h2);
                        async move {
                            l.fetch_add(1, Ordering::SeqCst);
                            (StatusCode::TOO_MANY_REQUESTS, Json(json!({"error": {"message": "local gemini 429"}})))
                        }
                    }),
                );
            let local_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let local_origin = format!("http://{}", local_listener.local_addr().unwrap());
            let local_srv = tokio::spawn(async move { axum::serve(local_listener, local_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            let router = crate::control::router(app.clone());

            // Add CatPlatform connection ONLY first: bare names MUST NOT alias to CatPlatform!
            let add_cat = router
                .clone()
                .oneshot(
                    Request::post("/api/connections")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "label": "CAT Paid",
                                "base": cat_origin,
                                "protocol": "cat_platform",
                                "cat_key_mode": "override",
                                "key": "sk-cat-paid-key"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(add_cat.status(), StatusCode::OK);

            let (models_only_cat, aliases_only_cat) = app.local_catalog().await;
            assert_eq!(models_only_cat.len(), 2, "pinned CAT IDs appear in local_catalog");
            assert!(
                !aliases_only_cat.contains_key("gpt-5.4") && !aliases_only_cat.contains_key("gemini-2.5-pro"),
                "CatPlatform must NEVER register bare-name aliases"
            );

            // Add local free Responses + Gemini connections returning 429
            for body in [
                json!({"label": "Local Free OpenAI", "base": local_origin, "protocol": "responses", "key": "sk-loc"}),
                json!({"label": "Local Free Gemini", "base": local_origin, "protocol": "gemini_api_key", "key": "gem-loc"}),
            ] {
                let r = router
                    .clone()
                    .oneshot(
                        Request::post("/api/connections")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(body.to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(r.status(), StatusCode::OK);
            }

            // Bare & pooled OpenAI Responses calls fail on local 429 -> ZERO spillover to CAT!
            for model in ["gpt-5.4", "pool/gpt-5.4"] {
                let r = router
                    .clone()
                    .oneshot(
                        Request::post("/v1/responses")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"model": model, "input": "ping"}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(r.status(), StatusCode::TOO_MANY_REQUESTS);
            }

            // Bare & pooled Gemini calls fail on local 429 -> ZERO spillover to CAT!
            for path in [
                "/v1beta/models/gemini-2.5-pro:generateContent",
                "/v1beta/models/pool/gemini-2.5-pro:generateContent",
            ] {
                let r = router
                    .clone()
                    .oneshot(
                        Request::post(path)
                            .header("x-goog-api-key", &app.api_token)
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({"contents": [{"role": "user", "parts": [{"text": "ping"}]}]}).to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(r.status(), StatusCode::TOO_MANY_REQUESTS);
            }

            assert!(local_hits.load(Ordering::SeqCst) >= 2);
            assert_eq!(
                cat_hits.load(Ordering::SeqCst),
                0,
                "Local 429/exhaustion must NEVER fail over into CatPlatform market_paid!"
            );

            cat_srv.abort();
            local_srv.abort();
        });
    });
}

#[test]
fn cat_platform_and_private_bridge_anti_loop_guardrails() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
        routing::get,
        Json, Router,
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("anti-loop-guardrails", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let mock_router = Router::new()
                .route(
                    "/market/api/buyer/models",
                    get(|| async {
                        Json(json!({"models": [{"route_id": "r1", "model": "gpt-5.4", "invoke_model": "gpt-5.4", "wire": "responses", "source": "market_paid"}]}))
                    }),
                )
                .route("/v1/models", get(|| async { Json(json!({"data": [{"id": "gpt-5.4"}]})) }));
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let mock_origin = format!("http://{}", listener.local_addr().unwrap());
            let srv = tokio::spawn(async move { axum::serve(listener, mock_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            app.set_local_listen_port(19701);
            {
                let mut cfg = app.config.read().await.clone();
                cfg.cat_relay.gateway_url = mock_origin.clone();
                app.save_config(cfg).await.unwrap();
            }
            let router = crate::control::router(app.clone());

            // 1. CatPlatform with CatRelay egress rejected (anti-loop)
            let bad_egress = router
                .clone()
                .oneshot(
                    Request::post("/api/connections")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "label": "CAT Loop",
                                "base": mock_origin,
                                "protocol": "cat_platform",
                                "cat_key_mode": "override",
                                "key": "sk-cat",
                                "network_policy": {"mode": "cat_relay", "gateway_url": mock_origin, "region": "kr", "strict_egress_lock": true}
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad_egress.status(), StatusCode::BAD_REQUEST);

            // 2. MarketSourceKind::CatPlatform ALWAYS rejected from public market (even when oauth_market_allowed == true)
            assert!(crate::connections::MarketSourceKind::CatPlatform
                .check_market_allowed(true)
                .is_err());

            // 3. Persist test connections: CatPlatform, custom-to-CAT-origin, custom-to-own-loopback, valid-custom
            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "cat-conn",
                        "label": "CAT",
                        "base": mock_origin,
                        "protocol": "cat_platform",
                        "models": ["gpt-5.4"],
                        "cat_models": [{"route_id": "r1", "model": "gpt-5.4", "invoke_model": "gpt-5.4", "wire": "responses", "source": "market_paid", "online": true, "available": true, "currency": "USD"}],
                        "key": "",
                        "enabled": true
                    },
                    {
                        "id": "loop-cat-gw",
                        "label": "Custom To CAT",
                        "base": format!("{mock_origin}/v1/"),
                        "protocol": "responses",
                        "models": ["gpt-5.4"],
                        "key": "sk-test",
                        "enabled": true
                    },
                    {
                        "id": "loop-self-port",
                        "label": "Custom To Own Port",
                        "base": "http://127.0.0.1:19701/v1/",
                        "protocol": "responses",
                        "models": ["gpt-5.4"],
                        "key": "sk-test",
                        "enabled": true
                    },
                    {
                        "id": "valid-custom",
                        "label": "Valid Custom",
                        "base": "https://api.example.com/v1/",
                        "protocol": "responses",
                        "models": ["gpt-5.4"],
                        "key": "sk-test",
                        "enabled": true
                    }
                ])
                .to_string(),
            )
            .unwrap();

            // CatPlatform pin rejected from market_source_allowed with PolicyLocalOnly!
            let cat_pin = crate::connections::find_by_id("cat-conn").unwrap().model_id(0);
            let market_err = app
                .market_source_allowed("cat_platform", &cat_pin)
                .await
                .unwrap_err();
            assert!(market_err.is_policy_local_only());

            // Private bridge rejected for CatPlatform, CAT gateway origin, and ModelCat own port!
            for id in ["cat-conn", "loop-cat-gw", "loop-self-port"] {
                let r = router
                    .clone()
                    .oneshot(
                        Request::put(format!("/api/connections/{id}/private-bridge"))
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"enabled": true}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(r.status(), StatusCode::BAD_REQUEST, "expected anti-loop 400 for {id}");
            }

            // Valid custom connection allowed!
            let ok_r = router
                .clone()
                .oneshot(
                    Request::put("/api/connections/valid-custom/private-bridge")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"enabled": true}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(ok_r.status(), StatusCode::OK);
            assert!(crate::connections::find_by_id("valid-custom").unwrap().private_bridge_enabled);

            // Gateway rebind resets private_bridge_enabled = false!
            let key = SigningKey::generate(&mut rand::rngs::OsRng);
            let pub_b64 = B64.encode(key.verifying_key().to_bytes());
            *app.binding.write().await = Some(Binding {
                gateway_url: "http://127.0.0.1:4000".into(),
                node_id: "node-old".into(),
                node_secret: "sec-old".into(),
                gateway_public_key: pub_b64.clone(),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });
            let rebind_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/bind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": "http://127.0.0.1:4001",
                                "node_id": "node-new",
                                "node_secret": "sec-new",
                                "gateway_public_key": pub_b64,
                                "currency": "USD"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(rebind_resp.status(), StatusCode::OK);
            assert!(
                !crate::connections::find_by_id("valid-custom").unwrap().private_bridge_enabled,
                "gateway rebind must reset private_bridge_enabled to false"
            );

            srv.abort();
        });
    });
}
