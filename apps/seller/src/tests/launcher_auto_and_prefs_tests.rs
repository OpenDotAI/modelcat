use serde_json::json;

#[test]
fn smart_cross_pool_auto_routing_zero_surprise_billing_and_launcher() {
    crate::testenv::with_temp_data_dir("smart-cross-pool-auto-route", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                use axum::body::to_bytes;
                use axum::body::Body;
                use axum::http::{Request, StatusCode};
                use axum::routing::{get, post};
                use crate::state::{App, UseKind};
                use serde_json::Value;
                use std::sync::{Arc, Mutex};
                use tower::ServiceExt;

                let local_hits: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
                let cat_hits: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));

                let local_srv = {
                    let hits = Arc::clone(&local_hits);
                    let app = axum::Router::new()
                        .route(
                            "/v1/models",
                            get(|| async {
                                axum::Json(json!({"data": [
                                    {"id": "local-m1"},
                                    {"id": "local-429"},
                                    {"id": "claude-local"}
                                ]}))
                            }),
                        )
                        .route(
                            "/v1beta/models",
                            get(|| async {
                                axum::Json(json!({"models": [
                                    {"name": "models/gemini-local", "supportedGenerationMethods": ["generateContent"]}
                                ]}))
                            }),
                        )
                        .route(
                            "/v1/responses",
                            post({
                                let hits = Arc::clone(&hits);
                                move |axum::Json(body): axum::Json<Value>| {
                                    let hits = Arc::clone(&hits);
                                    async move {
                                        let m = body["model"].as_str().unwrap_or_default().to_owned();
                                        hits.lock().unwrap().push(("/v1/responses".into(), m.clone()));
                                        if m == "local-429" {
                                            return (
                                                StatusCode::TOO_MANY_REQUESTS,
                                                axum::Json(json!({"error":{"message":"rate limited"}})),
                                            );
                                        }
                                        (
                                            StatusCode::OK,
                                            axum::Json(json!({"id":"resp_local","model":m,"output":[]})),
                                        )
                                    }
                                }
                            }),
                        )
                        .route(
                            "/v1/messages",
                            post({
                                let hits = Arc::clone(&hits);
                                move |axum::Json(body): axum::Json<Value>| {
                                    let hits = Arc::clone(&hits);
                                    async move {
                                        let m = body["model"].as_str().unwrap_or_default().to_owned();
                                        hits.lock().unwrap().push(("/v1/messages".into(), m.clone()));
                                        (
                                            StatusCode::OK,
                                            axum::Json(json!({"id":"msg_local","type":"message","model":m,"content":[]})),
                                        )
                                    }
                                }
                            }),
                        )
                        .route(
                            "/v1beta/models/*rest",
                            post({
                                let hits = Arc::clone(&hits);
                                move |axum::extract::Path(rest): axum::extract::Path<String>| {
                                    let hits = Arc::clone(&hits);
                                    async move {
                                        hits.lock().unwrap().push(("/v1beta/models".into(), rest));
                                        (
                                            StatusCode::OK,
                                            axum::Json(json!({"candidates":[{"content":{"parts":[{"text":"ok"}]}}]})),
                                        )
                                    }
                                }
                            }),
                        );
                    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                    let addr = listener.local_addr().unwrap();
                    let handle = tokio::spawn(async move {
                        let _ = axum::serve(listener, app).await;
                    });
                    (format!("http://{addr}"), handle)
                };

                let cat_catalog = json!({
                    "models": [
                        {
                            "route_id": "market_paid:local-m1:responses",
                            "model": "local-m1",
                            "invoke_model": "local-m1",
                            "wire": "responses",
                            "source": "market_paid",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 2000000,
                            "ask_output_micros_per_m": 6000000,
                            "currency": "USD"
                        },
                        {
                            "route_id": "market_paid:local-429:responses",
                            "model": "local-429",
                            "invoke_model": "local-429",
                            "wire": "responses",
                            "source": "market_paid",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 2000000,
                            "ask_output_micros_per_m": 6000000,
                            "currency": "USD"
                        },
                        {
                            "route_id": "self_free:my/free-m1:responses",
                            "model": "free-m1",
                            "invoke_model": "my/free-m1",
                            "wire": "responses",
                            "source": "self_free",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 0,
                            "ask_output_micros_per_m": 0,
                            "currency": "USD"
                        },
                        {
                            "route_id": "market_paid:free-m1:responses",
                            "model": "free-m1",
                            "invoke_model": "free-m1",
                            "wire": "responses",
                            "source": "market_paid",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 2000000,
                            "ask_output_micros_per_m": 6000000,
                            "currency": "USD"
                        },
                        {
                            "route_id": "self_free:my/free-429:responses",
                            "model": "free-429",
                            "invoke_model": "my/free-429",
                            "wire": "responses",
                            "source": "self_free",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 0,
                            "ask_output_micros_per_m": 0,
                            "currency": "USD"
                        },
                        {
                            "route_id": "market_paid:free-429:responses",
                            "model": "free-429",
                            "invoke_model": "free-429",
                            "wire": "responses",
                            "source": "market_paid",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 2000000,
                            "ask_output_micros_per_m": 6000000,
                            "currency": "USD"
                        },
                        {
                            "route_id": "market_paid:gpt-5.6-terra:responses",
                            "model": "gpt-5.6-terra",
                            "invoke_model": "gpt-5.6-terra",
                            "wire": "responses",
                            "source": "market_paid",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 2500000,
                            "ask_output_micros_per_m": 10000000,
                            "currency": "USD"
                        },
                        {
                            "route_id": "market_paid:offline-paid:responses",
                            "model": "offline-paid",
                            "invoke_model": "offline-paid",
                            "wire": "responses",
                            "source": "market_paid",
                            "online": false,
                            "available": false,
                            "ask_input_micros_per_m": 2500000,
                            "ask_output_micros_per_m": 10000000,
                            "currency": "USD"
                        },
                        {
                            "route_id": "self_free:my/claude-free:messages",
                            "model": "claude-free",
                            "invoke_model": "my/claude-free",
                            "wire": "messages",
                            "source": "self_free",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 0,
                            "ask_output_micros_per_m": 0,
                            "currency": "USD"
                        },
                        {
                            "route_id": "market_paid:claude-paid-only:messages",
                            "model": "claude-paid-only",
                            "invoke_model": "claude-paid-only",
                            "wire": "messages",
                            "source": "market_paid",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 3000000,
                            "ask_output_micros_per_m": 15000000,
                            "currency": "USD"
                        },
                        {
                            "route_id": "market_paid:gemini-paid-only:gemini",
                            "model": "gemini-paid-only",
                            "invoke_model": "gemini-paid-only",
                            "wire": "gemini",
                            "source": "market_paid",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 1250000,
                            "ask_output_micros_per_m": 5000000,
                            "currency": "USD"
                        }
                    ]
                });

                let cat_srv = {
                    let hits = Arc::clone(&cat_hits);
                    let catalog = Arc::new(cat_catalog);
                    let app = axum::Router::new()
                        .route(
                            "/market/api/buyer/models",
                            get({
                                let catalog = Arc::clone(&catalog);
                                move || {
                                    let catalog = Arc::clone(&catalog);
                                    async move { axum::Json((*catalog).clone()) }
                                }
                            }),
                        )
                        .route(
                            "/v1/responses",
                            post({
                                let hits = Arc::clone(&hits);
                                move |axum::Json(body): axum::Json<Value>| {
                                    let hits = Arc::clone(&hits);
                                    async move {
                                        let m = body["model"].as_str().unwrap_or_default().to_owned();
                                        hits.lock().unwrap().push(("/v1/responses".into(), m.clone()));
                                        if m == "my/free-429" {
                                            return (
                                                StatusCode::TOO_MANY_REQUESTS,
                                                axum::Json(json!({"error":{"message":"self free 429"}})),
                                            );
                                        }
                                        (
                                            StatusCode::OK,
                                            axum::Json(json!({"id":"resp_cat","model":m,"output":[]})),
                                        )
                                    }
                                }
                            }),
                        )
                        .route(
                            "/v1/messages",
                            post({
                                let hits = Arc::clone(&hits);
                                move |axum::Json(body): axum::Json<Value>| {
                                    let hits = Arc::clone(&hits);
                                    async move {
                                        let m = body["model"].as_str().unwrap_or_default().to_owned();
                                        hits.lock().unwrap().push(("/v1/messages".into(), m.clone()));
                                        (
                                            StatusCode::OK,
                                            axum::Json(json!({"id":"msg_cat","type":"message","model":m,"content":[]})),
                                        )
                                    }
                                }
                            }),
                        )
                        .route(
                            "/v1beta/models/*rest",
                            post({
                                let hits = Arc::clone(&hits);
                                move |axum::extract::Path(rest): axum::extract::Path<String>| {
                                    let hits = Arc::clone(&hits);
                                    async move {
                                        hits.lock().unwrap().push(("/v1beta/models".into(), rest));
                                        (
                                            StatusCode::OK,
                                            axum::Json(json!({"candidates":[{"content":{"parts":[{"text":"cat-ok"}]}}]})),
                                        )
                                    }
                                }
                            }),
                        );
                    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                    let addr = listener.local_addr().unwrap();
                    let handle = tokio::spawn(async move {
                        let _ = axum::serve(listener, app).await;
                    });
                    (format!("http://{addr}"), handle)
                };

                let app = App::open_for_mode(false).await.unwrap();
                let router = crate::control::router(Arc::clone(&app));

                let save_conn = |payload: Value| {
                    let router = router.clone();
                    let token = app.token.clone();
                    async move {
                        let resp = router
                            .oneshot(
                                Request::post("/api/connections")
                                    .header("authorization", format!("Bearer {token}"))
                                    .header("content-type", "application/json")
                                    .body(Body::from(payload.to_string()))
                                    .unwrap(),
                            )
                            .await
                            .unwrap();
                        let status = resp.status();
                        let body_bytes = to_bytes(resp.into_body(), 1 << 20).await.unwrap();
                        assert_eq!(
                            status,
                            StatusCode::OK,
                            "save_conn failed: {}",
                            String::from_utf8_lossy(&body_bytes)
                        );
                    }
                };

                // Save enabled local Responses, Messages, and Gemini connections + CAT Platform connection.
                save_conn(json!({
                    "label": "Local OpenAI",
                    "base": format!("{}/v1/", local_srv.0),
                    "protocol": "responses",
                    "key": "sk-local-resp",
                    "models": ["local-m1", "local-429"]
                }))
                .await;
                save_conn(json!({
                    "label": "Local Claude",
                    "base": format!("{}/v1/", local_srv.0),
                    "protocol": "messages",
                    "key": "sk-local-msg",
                    "models": ["claude-local"]
                }))
                .await;
                save_conn(json!({
                    "label": "Local Gemini",
                    "base": format!("{}/v1beta", local_srv.0),
                    "protocol": "gemini_api_key",
                    "key": "sk-local-gem",
                    "models": ["gemini-local"]
                }))
                .await;
                save_conn(json!({
                    "label": "CAT Main",
                    "base": cat_srv.0,
                    "protocol": "cat_platform",
                    "cat_key_mode": "override",
                    "key": "sk-cat-auto"
                }))
                .await;

                // 1. Owned local `local-m1` routes to local owned pool even though CAT paid also has it.
                let resp = router
                    .clone()
                    .oneshot(
                        Request::post("/r/auto/v1/responses")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"model": "local-m1", "input": "hi"}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp.status(), StatusCode::OK);
                assert_eq!(local_hits.lock().unwrap().as_slice(), &[("/v1/responses".into(), "local-m1".into())]);
                assert!(cat_hits.lock().unwrap().is_empty(), "owned local model must never hit CAT paid");

                // 2. CRITICAL ZERO-SURPRISE-BILLING GUARD: owned local `local-429` returning 429 MUST NOT
                //    silently fall back to CAT `market_paid` `local-429`!
                local_hits.lock().unwrap().clear();
                cat_hits.lock().unwrap().clear();
                let resp_429 = router
                    .clone()
                    .oneshot(
                        Request::post("/r/auto/v1/responses")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"model": "local-429", "input": "hi"}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_429.status(), StatusCode::TOO_MANY_REQUESTS);
                assert_eq!(local_hits.lock().unwrap().len(), 1);
                assert!(
                    cat_hits.lock().unwrap().is_empty(),
                    "429 on owned local model MUST NEVER fall over to paid CAT"
                );

                // 3. Owned CAT `self_free` `free-m1` routes to CAT with `my/free-m1` ($0) even though
                //    CAT `market_paid` also declares `free-m1`.
                cat_hits.lock().unwrap().clear();
                let resp_free = router
                    .clone()
                    .oneshot(
                        Request::post("/r/auto/v1/responses")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"model": "free-m1", "input": "hi"}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_free.status(), StatusCode::OK);
                assert_eq!(
                    cat_hits.lock().unwrap().as_slice(),
                    &[("/v1/responses".into(), "my/free-m1".into())]
                );

                // 4. CRITICAL ZERO-SURPRISE-BILLING GUARD: CAT `self_free` `free-429` returning 429
                //    MUST NOT fall back to CAT `market_paid` `free-429`!
                cat_hits.lock().unwrap().clear();
                let resp_free_429 = router
                    .clone()
                    .oneshot(
                        Request::post("/r/auto/v1/responses")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"model": "free-429", "input": "hi"}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_free_429.status(), StatusCode::TOO_MANY_REQUESTS);
                assert_eq!(
                    cat_hits.lock().unwrap().as_slice(),
                    &[("/v1/responses".into(), "my/free-429".into())],
                    "429 on CAT self_free MUST NEVER fall back to paid CAT"
                );

                // 5. CAT-only paid models (`gpt-5.6-terra` on /v1/responses and `claude-paid-only` on /v1/messages)
                //    route seamlessly to CAT `market_paid` with CatBuyerMarketPaid accounting!
                cat_hits.lock().unwrap().clear();
                let resp_paid = router
                    .clone()
                    .oneshot(
                        Request::post("/r/auto/v1/responses")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"model": "gpt-5.6-terra", "input": "hi"}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_paid.status(), StatusCode::OK);
                let _ = to_bytes(resp_paid.into_body(), 1 << 20).await.unwrap();
                let resp_claude_paid = router
                    .clone()
                    .oneshot(
                        Request::post("/r/auto/v1/messages")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"model": "claude-paid-only", "messages": [{"role":"user","content":"hi"}], "max_tokens": 16}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_claude_paid.status(), StatusCode::OK);
                let _ = to_bytes(resp_claude_paid.into_body(), 1 << 20).await.unwrap();
                let resp_claude_free = router
                    .clone()
                    .oneshot(
                        Request::post("/r/auto/v1/messages")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"model": "claude-free", "messages": [{"role":"user","content":"hi"}], "max_tokens": 16}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_claude_free.status(), StatusCode::OK);
                let _ = to_bytes(resp_claude_free.into_body(), 1 << 20).await.unwrap();
                assert_eq!(
                    cat_hits.lock().unwrap().as_slice(),
                    &[
                        ("/v1/responses".into(), "gpt-5.6-terra".into()),
                        ("/v1/messages".into(), "claude-paid-only".into()),
                        ("/v1/messages".into(), "my/claude-free".into()),
                    ]
                );
                let records = app.records.lock().unwrap().clone();
                assert!(records.iter().any(|r| r.model == "gpt-5.6-terra" && r.use_kind == Some(UseKind::CatBuyerMarketPaid)));
                assert!(records.iter().any(|r| r.model == "claude-paid-only" && r.use_kind == Some(UseKind::CatBuyerMarketPaid)));
                assert!(records.iter().any(|r| r.model == "claude-free" && r.use_kind == Some(UseKind::CatBuyerSelfFree)));

                // 6. Explicit prefix injection & unknown model fail closed with 404 on `/r/auto`.
                for rejected in ["cat/gpt-5.6-terra", "my/free-m1", "pool/local-m1", "nonexistent-model"] {
                    let r = router
                        .clone()
                        .oneshot(
                            Request::post("/r/auto/v1/responses")
                                .header("authorization", format!("Bearer {}", app.api_token))
                                .header("content-type", "application/json")
                                .body(Body::from(json!({"model": rejected, "input": "hi"}).to_string()))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(r.status(), StatusCode::NOT_FOUND, "must reject {rejected} on /r/auto");
                }

                // 7. GET /r/auto/v1/models returns deduplicated union of bare slugs across owned + self_free + market_paid (excluding offline).
                let models_resp = router
                    .clone()
                    .oneshot(
                        Request::get("/r/auto/v1/models")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(models_resp.status(), StatusCode::OK);
                let models_json: Value = serde_json::from_slice(
                    &to_bytes(models_resp.into_body(), 1 << 20).await.unwrap(),
                )
                .unwrap();
                let ids: Vec<String> = models_json["data"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|row| row["id"].as_str().unwrap().to_owned())
                    .collect();
                for expected in ["local-m1", "free-m1", "gpt-5.6-terra", "claude-local", "claude-free", "claude-paid-only"] {
                    assert!(ids.iter().any(|id| id == expected), "missing {expected} in /r/auto/v1/models: {ids:?}");
                }
                assert!(!ids.iter().any(|id| id == "offline-paid"), "offline CAT model must not appear in /r/auto/v1/models");
                assert!(ids.iter().filter(|id| id.as_str() == "free-m1").count() == 1, "union must be deduplicated");

                // 8. Gemini `/r/auto/v1beta/models` + dispatch routes local Gemini locally and CAT-only Gemini to CAT.
                let gem_list = router
                    .clone()
                    .oneshot(
                        Request::get("/r/auto/v1beta/models")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(gem_list.status(), StatusCode::OK);
                let gem_json: Value = serde_json::from_slice(
                    &to_bytes(gem_list.into_body(), 1 << 20).await.unwrap(),
                )
                .unwrap();
                let gem_names: Vec<&str> = gem_json["models"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|m| m["name"].as_str().unwrap())
                    .collect();
                assert!(gem_names.contains(&"models/gemini-local"));
                assert!(gem_names.contains(&"models/gemini-paid-only"));

                // 9. Launcher preview API with cross_pool_auto: true vs false.
                let project_dir = std::env::temp_dir();
                let preview = |endpoint: &'static str, model: &str, auto: bool| {
                    let router = router.clone();
                    let token = app.token.clone();
                    let project_dir = project_dir.to_string_lossy().into_owned();
                    let model = model.to_owned();
                    async move {
                        let resp = router
                            .oneshot(
                                Request::post(endpoint)
                                    .header("authorization", format!("Bearer {token}"))
                                    .header("host", "127.0.0.1:19701")
                                    .header("content-type", "application/json")
                                    .body(Body::from(
                                        json!({
                                            "project_dir": project_dir,
                                            "model": model,
                                            "cross_pool_auto": auto
                                        })
                                        .to_string(),
                                    ))
                                    .unwrap(),
                            )
                            .await
                            .unwrap();
                        assert_eq!(resp.status(), StatusCode::OK);
                        let bytes = to_bytes(resp.into_body(), 1 << 20).await.unwrap();
                        serde_json::from_slice::<crate::agy_launcher::AgyLaunchPlan>(&bytes).unwrap()
                    }
                };
                // Explicit `my/*` NEVER downgrades to `/r/auto` even if `cross_pool_auto: true`.
                let codex_explicit_my_even_with_auto =
                    preview("/api/launcher/codex/preview", "my/free-m1", true).await;
                assert_eq!(codex_explicit_my_even_with_auto.base_url, "http://127.0.0.1:19701/r/my");
                assert!(codex_explicit_my_even_with_auto.shell_command.contains(r#"base_url="http://127.0.0.1:19701/r/my/v1""#));
                assert!(codex_explicit_my_even_with_auto.shell_command.contains("-m 'free-m1'"));

                // Auto (empty model) and bare unscoped models emit `/r/auto` when `cross_pool_auto: true`.
                let codex_auto_empty = preview("/api/launcher/codex/preview", "", true).await;
                assert_eq!(codex_auto_empty.base_url, "http://127.0.0.1:19701/r/auto");
                assert!(codex_auto_empty.shell_command.contains(r#"base_url="http://127.0.0.1:19701/r/auto/v1""#));

                let codex_auto_bare = preview("/api/launcher/codex/preview", "free-m1", true).await;
                assert_eq!(codex_auto_bare.base_url, "http://127.0.0.1:19701/r/auto");
                assert!(codex_auto_bare.shell_command.contains(r#"base_url="http://127.0.0.1:19701/r/auto/v1""#));
                assert!(codex_auto_bare.shell_command.contains("-m 'free-m1'"));

                let codex_locked = preview("/api/launcher/codex/preview", "my/free-m1", false).await;
                assert_eq!(codex_locked.base_url, "http://127.0.0.1:19701/r/my");
                assert!(codex_locked.shell_command.contains(r#"base_url="http://127.0.0.1:19701/r/my/v1""#));
                assert!(codex_locked.shell_command.contains("-m 'free-m1'"));

                let claude_explicit_my = preview("/api/launcher/claude/preview", "my/claude-free", true).await;
                assert_eq!(claude_explicit_my.base_url, "http://127.0.0.1:19701/r/my");
                assert_eq!(claude_explicit_my.env.get("ANTHROPIC_BASE_URL").map(String::as_str), Some("http://127.0.0.1:19701/r/my"));
                assert_eq!(claude_explicit_my.env.get("ANTHROPIC_MODEL").map(String::as_str), Some("claude-free"));
                assert_eq!(claude_explicit_my.env.get("ANTHROPIC_DEFAULT_HAIKU_MODEL").map(String::as_str), Some("claude-free"));

                // Bare owned Claude model with cross_pool_auto=true also pins Haiku helpers so
                // hidden background calls never spill to paid CAT Haiku.
                let claude_local_auto = preview("/api/launcher/claude/preview", "claude-local", true).await;
                assert_eq!(claude_local_auto.base_url, "http://127.0.0.1:19701/r/auto");
                assert_eq!(claude_local_auto.env.get("ANTHROPIC_DEFAULT_HAIKU_MODEL").map(String::as_str), Some("claude-local"));
                assert_eq!(claude_local_auto.env.get("ANTHROPIC_SMALL_FAST_MODEL").map(String::as_str), Some("claude-local"));

                // Explicit legacy `connection/...` pin stays pinned even when cross_pool_auto=true.
                let conns_now = crate::connections::saved().unwrap();
                let local_resp_conn = conns_now.iter().find(|c| c.label == "Local OpenAI").unwrap();
                let legacy_pin = local_resp_conn.model_id(0);
                let codex_legacy_pin = preview("/api/launcher/codex/preview", &legacy_pin, true).await;
                assert_eq!(codex_legacy_pin.base_url, "http://127.0.0.1:19701");
                assert!(codex_legacy_pin.shell_command.contains(&format!("-m '{legacy_pin}'")));

                // Connection slug `"auto"` remains valid (backward compat for `/r/cat/auto/...`).
                assert!(crate::connections::is_valid_cat_scope_slug("auto"));

                // 10. Frontend launcher.js invariants (always-on /r/auto free switch, decluttered model header, no redundant readiness stepper).
                let launcher_js = include_str!("../../web/launcher.js");
                assert!(launcher_js.contains("cross_pool_auto: isCrossPoolAutoEffective()"));
                assert!(!launcher_js.contains("launcher-cross-pool-toggle"));
                assert!(!launcher_js.contains("自由切模型"));
                assert!(!launcher_js.contains("会话内 /model 自由切"));
                assert!(!launcher_js.contains("CAT 私有 $0 就绪"));
                assert!(!launcher_js.contains("CAT 私有 · $0"));
                assert!(!launcher_js.contains("CAT 私有可用"));
                assert!(launcher_js.contains("preserveValid"));
                assert!(launcher_js.contains("launcher-action-hint"));
                assert!(launcher_js.contains("maybePrewarmLauncher"));
                assert!(launcher_js.contains("launcherPrewarmed"));
                assert!(launcher_js.contains("backgroundRefresh"));
                assert!(launcher_js.contains("initialTerminalsPending"));
                let index_html = include_str!("../../web/index.html");
                assert!(!index_html.contains(r#"id="launcher-readiness""#));
                assert!(index_html.contains(r#"id="launcher-action-hint""#));
                let workspace_css = include_str!("../../web/workspace.css");
                assert!(!workspace_css.contains(".launcher-readiness {"));
                assert!(!workspace_css.contains(".readiness-node"));
                assert!(workspace_css.contains(".launcher-action-hint"));
                assert!(workspace_css.contains(".launcher-footer:not(:has(> :not([hidden])))"));

                cat_srv.1.abort();
                local_srv.1.abort();
            });
    });
}

#[test]
fn readable_alias_hardening_guards_shadowing_toggle_stability_wires_and_url_safety() {
    use crate::connections::{compute_readable_aliases, CatModel, CatModelSource, Connection};

    let make_cat = |id: &str, label: &str, enabled: bool, cat_models: Vec<CatModel>| -> Connection {
        serde_json::from_value(json!({
            "id": id,
            "label": label,
            "base": "https://cat.example.com",
            "protocol": "cat_platform",
            "key": "",
            "models": cat_models.iter().map(|m| m.model.clone()).collect::<Vec<_>>(),
            "enabled": enabled,
            "private_bridge_enabled": false,
            "cat_models": cat_models,
            "cat_key_mode": "global"
        }))
        .unwrap()
    };
    let make_direct = |id: &str, label: &str, protocol: &str, models: Vec<&str>| -> Connection {
        serde_json::from_value(json!({
            "id": id,
            "label": label,
            "base": "https://api.example.com",
            "protocol": protocol,
            "key": "sk-test",
            "models": models,
            "enabled": true,
            "private_bridge_enabled": false,
            "cat_models": [],
            "cat_key_mode": "global"
        }))
        .unwrap()
    };
    let paid_row = |route_id: &str, model: &str, wire: &str| CatModel {
        route_id: route_id.to_owned(),
        model: model.to_owned(),
        invoke_model: model.to_owned(),
        wire: wire.to_owned(),
        source: CatModelSource::MarketPaid,
        online: true,
        available: true,
        ask_input_micros_per_m: None,
        ask_output_micros_per_m: None,
        currency: "USD".to_owned(),
    };

    // 1. Local model literally named `cat/main/g` or `pin/work/g` must NEVER be shadowed!
    let cat_main = make_cat("cat-main-id", "CAT Main", true, vec![paid_row("r1", "g", "gemini")]);
    let cat_backup = make_cat("cat-backup-id", "CAT Backup", true, vec![paid_row("r2", "g", "gemini")]);
    let local_work = make_direct("work-id", "Work", "responses", vec!["g"]);
    let local_weird = make_direct(
        "weird-id",
        "Weird",
        "responses",
        vec!["cat/main/g", "pin/work/g"],
    );
    let aliases = compute_readable_aliases(&[
        cat_main.clone(),
        cat_backup.clone(),
        local_work.clone(),
        local_weird.clone(),
    ]);
    let main_alias = aliases.alias_for_id(&cat_main.cat_model_id("r1")).unwrap();
    assert_ne!(
        main_alias, "cat/main/g",
        "CAT disambiguated alias must never collide with an enabled local model name"
    );
    assert!(main_alias.starts_with("cat/main/g-"));
    assert_eq!(
        aliases.auto_model_for_id(&cat_main.cat_model_id("r1")),
        Some("g"),
        "/r/auto must preserve real provider slug 'g' instead of disambiguated hash suffix"
    );
    assert_eq!(
        aliases.resolve("cat/main/g", Some("gemini")),
        None,
        "local model name cat/main/g must not resolve to CAT"
    );
    let work_pin = aliases.alias_for_id(&local_work.model_id(0)).unwrap();
    assert_ne!(
        work_pin, "pin/work/g",
        "direct pin alias must never be shadowed by another connection's literal model name"
    );
    assert!(work_pin.starts_with("pin/work/g-"));
    assert_eq!(
        aliases.auto_model_for_id(&local_work.model_id(0)),
        Some("g"),
        "/r/auto must preserve real local provider slug 'g' even when pin alias is disambiguated"
    );

    // 2. Enabled + disabled CAT connections with same model BOTH get slugged so toggling never flips accounts.
    let cat_a = make_cat("cat-a", "CAT Alpha", true, vec![paid_row("ra", "gpt-6", "responses")]);
    let cat_b = make_cat("cat-b", "CAT Beta", false, vec![paid_row("rb", "gpt-6", "responses")]);
    let toggle_aliases = compute_readable_aliases(&[cat_a.clone(), cat_b.clone()]);
    assert_eq!(
        toggle_aliases.alias_for_id(&cat_a.cat_model_id("ra")),
        Some("cat/alpha/gpt-6")
    );
    assert_eq!(
        toggle_aliases.alias_for_id(&cat_b.cat_model_id("rb")),
        Some("cat/beta/gpt-6")
    );

    // 3. Reserved URL segments (`v1`, `v1beta`, `r`, `auto`) must never become bare CAT scope slugs.
    let cat_v1 = make_cat("cat-v1-id", "CAT V1", true, vec![paid_row("rv1", "gpt-6", "responses")]);
    let cat_v2 = make_cat("cat-v2-id", "CAT V2", true, vec![paid_row("rv2", "gpt-6", "responses")]);
    let reserved_aliases = compute_readable_aliases(&[cat_v1.clone(), cat_v2.clone()]);
    let (v1_scope, _) = reserved_aliases
        .scope_and_bare_for_id(&cat_v1.cat_model_id("rv1"))
        .expect("CAT V1 must receive a valid disambiguated scope");
    let v1_slug = v1_scope.strip_prefix("/r/cat/").unwrap();
    assert_ne!(v1_slug, "v1", "CAT V1 must not use reserved slug 'v1'");
    assert!(
        crate::connections::is_valid_cat_scope_slug(v1_slug),
        "generated CAT scope slug '{v1_slug}' must be accepted by router validator"
    );
    assert_eq!(toggle_aliases.resolve("cat/gpt-6", Some("responses")), None);

    // 3. Two different CAT connections on DIFFERENT wires still disambiguate per connection.
    let cat_resp = make_cat("cat-r", "CAT Resp", true, vec![paid_row("rr", "gpt-6", "responses")]);
    let cat_msg = make_cat("cat-m", "CAT Msg", true, vec![paid_row("rm", "gpt-6", "messages")]);
    let cross_wire = compute_readable_aliases(&[cat_resp.clone(), cat_msg.clone()]);
    assert_eq!(
        cross_wire.alias_for_id(&cat_resp.cat_model_id("rr")),
        Some("cat/resp/gpt-6")
    );
    assert_eq!(
        cross_wire.alias_for_id(&cat_msg.cat_model_id("rm")),
        Some("cat/msg/gpt-6")
    );

    // 4. URL-unsafe segments (`.`, `%`) fall back to canonical ID rather than mutating identity in URLs.
    let cat_url = make_cat(
        "cat-url",
        "CAT URL",
        true,
        vec![
            paid_row("rdot", "org/./g", "gemini"),
            paid_row("rpct", "a%2Fb", "gemini"),
        ],
    );
    let url_aliases = compute_readable_aliases(&[cat_url.clone()]);
    assert_eq!(
        url_aliases.alias_for_id(&cat_url.cat_model_id("rdot")),
        Some(cat_url.cat_model_id("rdot").as_str())
    );
    assert_eq!(
        url_aliases.alias_for_id(&cat_url.cat_model_id("rpct")),
        Some(cat_url.cat_model_id("rpct").as_str())
    );

    // 5. Fast-path prefix check rejects bare names immediately.
    assert!(!crate::connections::is_readable_alias_prefix("gemini-2.5-pro"));
    assert!(!crate::connections::is_readable_alias_prefix("gpt-5.4"));
    assert!(crate::connections::is_readable_alias_prefix("my/gpt-6-luna"));
    assert!(crate::connections::is_readable_alias_prefix("cat/gpt-6-luna"));
    assert!(crate::connections::is_readable_alias_prefix("pin/work/gpt-5.4"));
}

#[test]
fn launcher_preferences_persist_per_tool_models_and_reject_invalid_inputs() {
    use crate::control;
    use crate::state::App;
    use axum::body::{to_bytes, Body};
    use axum::http::{Request, StatusCode};
    use serde_json::{json, Value};
    use std::sync::Arc;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("launcher-prefs-roundtrip", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let r = control::router(Arc::clone(&app));

                let post_prefs = |router: axum::Router, token: String, body: Value| async move {
                    let resp = router
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/launcher/preferences")
                                .header("authorization", format!("Bearer {token}"))
                                .header("content-type", "application/json")
                                .body(Body::from(body.to_string()))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    let status = resp.status();
                    let bytes = to_bytes(resp.into_body(), 64 * 1024).await.unwrap();
                    let val: Value = serde_json::from_slice(&bytes).unwrap();
                    (status, val)
                };

                // 1. Initial GET /api/launcher/terminals returns empty preferences.
                let init_resp = r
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
                assert_eq!(init_resp.status(), StatusCode::OK);
                let init_json: Value = serde_json::from_slice(
                    &to_bytes(init_resp.into_body(), 64 * 1024).await.unwrap(),
                )
                .unwrap();
                assert!(init_json["last_tool"].is_null());
                assert_eq!(init_json["last_models"], json!({}));
                assert!(init_json["embedded_proxy"].is_null());

                // 2. Save per-tool models across agy, codex, and claude_code (normalized to claude) + last_tool + embedded_proxy.
                let (st1, v1) = post_prefs(
                    r.clone(),
                    app.token.clone(),
                    json!({ "tool": "agy", "model": "my/gemini-2.5-pro", "last_tool": "agy" }),
                )
                .await;
                assert_eq!(st1, StatusCode::OK);
                assert_eq!(v1["last_tool"], "agy");
                assert_eq!(v1["last_models"]["agy"], "my/gemini-2.5-pro");

                let (st2, v2) = post_prefs(
                    r.clone(),
                    app.token.clone(),
                    json!({ "tool": "codex", "model": "gpt-5.4", "last_tool": "codex", "embedded_proxy": true }),
                )
                .await;
                assert_eq!(st2, StatusCode::OK);
                assert_eq!(v2["last_tool"], "codex");
                assert_eq!(v2["embedded_proxy"], true);
                assert_eq!(v2["last_models"]["agy"], "my/gemini-2.5-pro");
                assert_eq!(v2["last_models"]["codex"], "gpt-5.4");

                let (st3, v3) = post_prefs(
                    r.clone(),
                    app.token.clone(),
                    json!({ "tool": "claude_code", "model": "cat/claude-sonnet-4-6", "last_tool": "claude_code" }),
                )
                .await;
                assert_eq!(st3, StatusCode::OK);
                assert_eq!(v3["last_tool"], "claude");
                assert_eq!(v3["last_models"]["claude"], "cat/claude-sonnet-4-6");

                // 3. Reject invalid tool names, missing tool for model, overly long models, and control chars.
                for bad_payload in [
                    json!({ "tool": "bash", "model": "gpt-5.4" }),
                    json!({ "last_tool": "../etc" }),
                    json!({ "model": "gpt-5.4" }),
                    json!({ "tool": "codex", "model": "a".repeat(300) }),
                    json!({ "tool": "codex", "model": "gpt-5.4\nrm -rf /" }),
                ] {
                    let (bad_st, bad_val) =
                        post_prefs(r.clone(), app.token.clone(), bad_payload).await;
                    assert_eq!(bad_st, StatusCode::BAD_REQUEST, "expected 400, got {bad_val}");
                }

                // 4. Reload a fresh App instance on the same SQLite store to verify durable persistence across restarts.
                drop(r);
                drop(app);
                let reloaded = App::open_for_mode(false).await.unwrap();
                let r2 = control::router(Arc::clone(&reloaded));
                let after_resp = r2
                    .oneshot(
                        Request::builder()
                            .uri("/api/launcher/terminals")
                            .header("authorization", format!("Bearer {}", reloaded.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(after_resp.status(), StatusCode::OK);
                let after_json: Value = serde_json::from_slice(
                    &to_bytes(after_resp.into_body(), 64 * 1024).await.unwrap(),
                )
                .unwrap();
                assert_eq!(after_json["last_tool"], "claude");
                assert_eq!(after_json["embedded_proxy"], true);
                assert_eq!(after_json["last_models"]["agy"], "my/gemini-2.5-pro");
                assert_eq!(after_json["last_models"]["codex"], "gpt-5.4");
                assert_eq!(after_json["last_models"]["claude"], "cat/claude-sonnet-4-6");
            });
    });
}
