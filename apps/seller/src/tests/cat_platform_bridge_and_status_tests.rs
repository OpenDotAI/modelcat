use crate::state::App;
use serde_json::json;

#[test]
fn cat_platform_bridge_quick_bind_end_to_end_and_remote_launcher_ui() {
    use axum::{
        body::Body,
        http::{HeaderMap, Request, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use ed25519_dalek::SigningKey;
    use serde_json::Value;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("quick-bind-e2e", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = App::open().await.unwrap();
                let router = crate::control::router(app.clone());
                let auth_header = format!("Bearer {}", app.token);

                // 1. Unbound CAT account -> 400 "请先绑定 CAT 账号"
                let resp_unbound = router
                    .clone()
                    .oneshot(
                        Request::post("/api/cat-platform/bridge/quick-bind")
                            .header("authorization", &auth_header)
                            .header("content-type", "application/json")
                            .body(Body::from("{}"))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_unbound.status(), StatusCode::BAD_REQUEST);
                let body_unbound: Value = serde_json::from_slice(
                    &axum::body::to_bytes(resp_unbound.into_body(), 1 << 20)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(body_unbound["error"], json!("请先绑定 CAT 账号"));

                // Start mock CAT server handling /market/api/private-bridge/quick-bind and /market/api/balance
                let signing_key = SigningKey::generate(&mut rand::rngs::OsRng);
                let gw_pub_b64 = B64.encode(signing_key.verifying_key().to_bytes());
                let mode = Arc::new(Mutex::new("new".to_owned()));
                let captured = Arc::new(Mutex::new(Vec::<(String, Value)>::new()));
                let gw_origin_slot = Arc::new(Mutex::new(String::new()));
                let hit_count = Arc::new(AtomicUsize::new(0));

                let mock_router = Router::new()
                    .route(
                        "/market/api/private-bridge/quick-bind",
                        post({
                            let mode = Arc::clone(&mode);
                            let captured = Arc::clone(&captured);
                            let gw_origin_slot = Arc::clone(&gw_origin_slot);
                            let hit_count = Arc::clone(&hit_count);
                            let gw_pub_b64 = gw_pub_b64.clone();
                            move |headers: HeaderMap, Json(payload): Json<Value>| {
                                let mode = Arc::clone(&mode);
                                let captured = Arc::clone(&captured);
                                let gw_origin_slot = Arc::clone(&gw_origin_slot);
                                let hit_count = Arc::clone(&hit_count);
                                let gw_pub_b64 = gw_pub_b64.clone();
                                async move {
                                    hit_count.fetch_add(1, Ordering::SeqCst);
                                    let auth = headers
                                        .get("authorization")
                                        .and_then(|v| v.to_str().ok())
                                        .unwrap_or("")
                                        .to_owned();
                                    captured.lock().unwrap().push((auth, payload.clone()));
                                    let current_mode = mode.lock().unwrap().clone();
                                    let origin = gw_origin_slot.lock().unwrap().clone();
                                    let ws_url = origin.replacen("http://", "ws://", 1)
                                        + "/market/node/connect";
                                    match current_mode.as_str() {
                                        "new" => (
                                            StatusCode::CREATED,
                                            Json(json!({
                                                "node_id": "priv-node-001",
                                                "node_name": payload["name"].as_str().unwrap_or("MacBook Pro"),
                                                "node_secret": "sec-one-time-001",
                                                "gateway_public_key": gw_pub_b64,
                                                "gateway_ws_url": ws_url,
                                                "currency": "USD",
                                                "owner_user_id": 77,
                                                "reused": false
                                            })),
                                        ),
                                        "reused" => (
                                            StatusCode::OK,
                                            Json(json!({
                                                "node": {
                                                    "id": "priv-node-001",
                                                    "name": "Studio MacBook",
                                                    "owner_user_id": 77
                                                },
                                                "node_secret": "sec-rotated-002",
                                                "gateway_public_key": gw_pub_b64,
                                                "currency": "USD",
                                                "reused": true
                                            })),
                                        ),
                                        "unauthorized" => (
                                            StatusCode::UNAUTHORIZED,
                                            Json(json!({ "error": "invalid api key" })),
                                        ),
                                        "conflict" => (
                                            StatusCode::CONFLICT,
                                            Json(json!({ "error": "该设备已在线，请先断开已有会话" })),
                                        ),
                                        "foreign_origin" => (
                                            StatusCode::CREATED,
                                            Json(json!({
                                                "node_id": "priv-node-evil",
                                                "node_secret": "sec-evil",
                                                "gateway_public_key": gw_pub_b64,
                                                "gateway_url": "https://evil.example.com",
                                                "currency": "USD"
                                            })),
                                        ),
                                        "forbidden_echo" => (
                                            StatusCode::FORBIDDEN,
                                            Json(json!({
                                                "error": "key sk-cat-quickbind-test-key is model-restricted"
                                            })),
                                        ),
                                        "bad_owner" => (
                                            StatusCode::CREATED,
                                            Json(json!({
                                                "node_id": "priv-node-bad-owner",
                                                "node_secret": "sec-bad-owner",
                                                "gateway_public_key": gw_pub_b64,
                                                "currency": "USD",
                                                "owner_user_id": "not-a-number"
                                            })),
                                        ),
                                        _ => (
                                            StatusCode::INTERNAL_SERVER_ERROR,
                                            Json(json!({ "error": "unexpected" })),
                                        ),
                                    }
                                }
                            }
                        }),
                    )
                    .route(
                        "/market/api/balance",
                        get(|| async {
                            Json(json!({
                                "display_name": "chaos",
                                "balance_usd": 4.6,
                                "remaining_usd": 4.6,
                                "used_usd": 1.2,
                                "total_recharged_usd": 5.8,
                                "currency": "USD"
                            }))
                        }),
                    )
                    .route(
                        "/market/api/buyer/models",
                        get(|| async {
                            Json(json!({
                                "allow_paid_fallback": false,
                                "data": []
                            }))
                        }),
                    );

                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let cat_origin = format!("http://{}", listener.local_addr().unwrap());
                *gw_origin_slot.lock().unwrap() = cat_origin.clone();
                let server = tokio::spawn(async move {
                    axum::serve(listener, mock_router).await.unwrap();
                });

                // Configure CAT account global key & gateway URL, and intentionally pause private bridge first.
                let save_resp = router
                    .clone()
                    .oneshot(
                        Request::put("/api/cat-relay/config")
                            .header("authorization", &auth_header)
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "gateway_url": cat_origin,
                                    "api_key": "sk-cat-quickbind-test-key"
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(save_resp.status(), StatusCode::OK);
                app.set_private_bridge_paused(true).await.unwrap();
                assert!(app.config.read().await.private_bridge_paused);

                // 2. 201 New node quick-bind
                let resp_new = router
                    .clone()
                    .oneshot(
                        Request::post("/api/cat-platform/bridge/quick-bind")
                            .header("authorization", &auth_header)
                            .header("content-type", "application/json")
                            .body(Body::from(json!({ "name": "  MacBook Pro  " }).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_new.status(), StatusCode::OK);
                let new_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(resp_new.into_body(), 1 << 20)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(new_json["ok"], json!(true));
                assert_eq!(new_json["node_id"], json!("priv-node-001"));
                assert_eq!(new_json["node_name"], json!("MacBook Pro"));
                assert_eq!(new_json["gateway_url"], json!(cat_origin));
                assert_eq!(new_json["currency"], json!("USD"));
                assert_eq!(new_json["reused"], json!(false));
                assert!(
                    new_json.get("node_secret").is_none(),
                    "quick-bind response must NEVER leak node_secret"
                );
                assert!(
                    !app.config.read().await.private_bridge_paused,
                    "quick-bind must unpause private_bridge_paused"
                );
                let bound_now = app.binding.read().await.clone().expect("binding must be applied");
                assert_eq!(bound_now.node_id, "priv-node-001");
                assert_eq!(bound_now.node_secret, "sec-one-time-001");
                assert_eq!(bound_now.node_name.as_deref(), Some("MacBook Pro"));
                assert_eq!(bound_now.owner_user_id, Some(77));
                assert_eq!(bound_now.gateway_url, cat_origin);

                let first_device_id = {
                    let reqs = captured.lock().unwrap();
                    assert_eq!(reqs.len(), 1);
                    assert_eq!(reqs[0].0, "Bearer sk-cat-quickbind-test-key");
                    assert_eq!(reqs[0].1["name"], json!("MacBook Pro"));
                    assert_eq!(reqs[0].1["capacity"], json!(4));
                    let dev_id = reqs[0].1["device_id"].as_str().unwrap().to_owned();
                    assert!(dev_id.starts_with("mc_dev_") && dev_id.len() <= 64);
                    dev_id
                };

                // Check /api/cat-relay/config & /api/cat-platform/account-summary expose bound_node_name + runtime_connection
                let cfg_resp = router
                    .clone()
                    .oneshot(
                        Request::get("/api/cat-relay/config")
                            .header("authorization", &auth_header)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                let cfg_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(cfg_resp.into_body(), 1 << 20)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(cfg_json["bound"], json!(true));
                assert_eq!(cfg_json["bound_node_name"], json!("MacBook Pro"));
                assert!(cfg_json["runtime_connection"].is_string());
                assert_eq!(cfg_json["private_bridge_model_count"], json!(0));

                let sum_resp = router
                    .clone()
                    .oneshot(
                        Request::get("/api/cat-platform/account-summary")
                            .header("authorization", &auth_header)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                let sum_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(sum_resp.into_body(), 1 << 20)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(sum_json["display_name"], json!("chaos"));
                assert_eq!(sum_json["bound_node_name"], json!("MacBook Pro"));
                assert_eq!(sum_json["private_bridge_model_count"], json!(0));

                // 3. 200 Reused node sends the EXACT SAME stable device_id and rotates secret
                *mode.lock().unwrap() = "reused".to_owned();
                let resp_reused = router
                    .clone()
                    .oneshot(
                        Request::post("/api/cat-platform/bridge/quick-bind")
                            .header("authorization", &auth_header)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_reused.status(), StatusCode::OK);
                let reused_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(resp_reused.into_body(), 1 << 20)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(reused_json["reused"], json!(true));
                assert_eq!(reused_json["node_name"], json!("Studio MacBook"));
                assert!(reused_json.get("node_secret").is_none());
                let bound_after = app.binding.read().await.clone().unwrap();
                assert_eq!(bound_after.node_secret, "sec-rotated-002");
                assert_eq!(bound_after.node_name.as_deref(), Some("Studio MacBook"));
                {
                    let reqs = captured.lock().unwrap();
                    assert_eq!(reqs.len(), 2);
                    assert_eq!(reqs[1].1["device_id"].as_str(), Some(first_device_id.as_str()));
                }

                // 4. 401 Invalid API key -> 401 and keeps existing binding untouched
                *mode.lock().unwrap() = "unauthorized".to_owned();
                let resp_401 = router
                    .clone()
                    .oneshot(
                        Request::post("/api/cat-platform/bridge/quick-bind")
                            .header("authorization", &auth_header)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_401.status(), StatusCode::UNAUTHORIZED);
                let body_401: Value = serde_json::from_slice(
                    &axum::body::to_bytes(resp_401.into_body(), 1 << 20)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert!(body_401["error"].as_str().unwrap().contains("CAT API Key"));
                assert_eq!(app.binding.read().await.as_ref().unwrap().node_secret, "sec-rotated-002");

                // 5. 409 Already online -> 409 with sanitized remote message
                *mode.lock().unwrap() = "conflict".to_owned();
                let resp_409 = router
                    .clone()
                    .oneshot(
                        Request::post("/api/cat-platform/bridge/quick-bind")
                            .header("authorization", &auth_header)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_409.status(), StatusCode::CONFLICT);
                let body_409: Value = serde_json::from_slice(
                    &axum::body::to_bytes(resp_409.into_body(), 1 << 20)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(body_409["error"], json!("该设备已在线，请先断开已有会话"));

                // 6. Foreign gateway_url in CAT response -> rejected fail-closed with 502
                *mode.lock().unwrap() = "foreign_origin".to_owned();
                let resp_foreign = router
                    .clone()
                    .oneshot(
                        Request::post("/api/cat-platform/bridge/quick-bind")
                            .header("authorization", &auth_header)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_foreign.status(), StatusCode::BAD_GATEWAY);
                assert_eq!(app.binding.read().await.as_ref().unwrap().node_id, "priv-node-001");

                // 7. 403 Forbidden with echoed API key -> returns 403 and redacts echoed key
                *mode.lock().unwrap() = "forbidden_echo".to_owned();
                let resp_403 = router
                    .clone()
                    .oneshot(
                        Request::post("/api/cat-platform/bridge/quick-bind")
                            .header("authorization", &auth_header)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_403.status(), StatusCode::FORBIDDEN);
                let body_403: Value = serde_json::from_slice(
                    &axum::body::to_bytes(resp_403.into_body(), 1 << 20)
                        .await
                        .unwrap(),
                )
                .unwrap();
                let err_403 = body_403["error"].as_str().unwrap();
                assert!(
                    !err_403.contains("sk-cat-quickbind-test-key"),
                    "403 response must redact echoed API key: {err_403}"
                );
                assert!(err_403.contains("权限受限"));

                // 8. Malformed owner_user_id -> rejected fail-closed with 502 (never silently disabled)
                *mode.lock().unwrap() = "bad_owner".to_owned();
                let resp_bad_owner = router
                    .clone()
                    .oneshot(
                        Request::post("/api/cat-platform/bridge/quick-bind")
                            .header("authorization", &auth_header)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_bad_owner.status(), StatusCode::BAD_GATEWAY);
                assert_eq!(app.binding.read().await.as_ref().unwrap().node_id, "priv-node-001");
                assert_eq!(hit_count.load(Ordering::SeqCst), 7);

                server.abort();
            });
    });

    // 7. Static WebUI invariants for Remote Access 3-state redesign & Settings General polish
    let vm_html = include_str!("../../web/vm.html");
    let desktop_js = include_str!("../../web/desktop.js");
    let launcher_js = include_str!("../../web/launcher.js");
    assert!(vm_html.contains("id=\"host-remote-state-unbound-cat\""));
    assert!(vm_html.contains("id=\"host-remote-state-ready\""));
    assert!(vm_html.contains("id=\"host-remote-state-active\""));
    assert!(vm_html.contains("id=\"host-remote-quick-bind\""));
    assert!(vm_html.contains("id=\"host-remote-usage-card\""));
    assert!(vm_html.contains("id=\"host-remote-client-name\""));
    assert!(vm_html.contains("id=\"host-remote-endpoint-label\""));
    assert!(vm_html.contains("id=\"host-remote-manual-toggle\""));
    assert!(vm_html.contains("前往绑定 CAT 账号"));
    assert!(vm_html.contains("开启远程访问"));
    assert!(!vm_html.contains("一键开启远程访问"));
    assert!(!vm_html.contains("本机算力"));
    assert!(vm_html.contains("如何在其他设备调用"));
    assert!(vm_html.contains("在 CAT 自用模型页查看 ↗"));
    assert!(vm_html.contains(">解绑</button>"));
    assert!(vm_html.contains("在其他设备打开推荐客户端，填写接口地址和 CAT API Key，再选择下方远程调用 ID"));
    assert!(!vm_html.contains("任意支持 OpenAI 接口的客户端"));
    assert!(
        vm_html.contains(">运行位置</h2>") && !vm_html.contains("运行与节点"),
        "Settings General must use 运行位置 instead of 运行与节点"
    );
    assert!(desktop_js.contains("host_bridge_quick_bind"));
    assert!(desktop_js.contains("resolveHostRemoteClientGuide"));
    assert!(!desktop_js.contains("window.confirm("));
    assert!(!launcher_js.contains("join(\" · \")") && !launcher_js.contains("join(' · ')"));
}

#[test]
fn status_api_exposes_non_chat_filters_from_pricing_catalog() {
    crate::testenv::with_temp_data_dir("modelcat-nonchat-status", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{
                body::{to_bytes, Body},
                http::{Request, StatusCode},
            };
            use tower::ServiceExt;

            let app = App::open().await.unwrap();
            let router = crate::control::router(app.clone());

            let resp = router
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/status")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let initial: serde_json::Value = serde_json::from_slice(
                &to_bytes(resp.into_body(), 1024 * 1024).await.unwrap(),
            )
            .unwrap();
            assert!(initial.get("non_chat_filters").is_some());
            assert!(initial["non_chat_filters"].is_null());

            let pricing_json = serde_json::to_vec(&json!({
                "currency": "USD",
                "non_chat_filters": {
                    "exact": ["imagen", "veo"],
                    "prefixes": ["tab_", "lyria-"],
                    "substrings": ["-transcribe", "deep-research"],
                    "suffixes": ["-image", "-live"]
                },
                "models": [
                    {
                        "model": "gemini-4-neon",
                        "official": {
                            "provider": "google",
                            "input_micros_per_m": 3000000,
                            "output_micros_per_m": 15000000
                        }
                    }
                ]
            }))
            .unwrap();
            let catalog = crate::pricing::Catalog::parse_cat_pricing(&pricing_json).unwrap();
            *app.pricing.write().await = catalog;

            let resp2 = router
                .oneshot(
                    Request::builder()
                        .uri("/api/status")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp2.status(), StatusCode::OK);
            let hydrated: serde_json::Value = serde_json::from_slice(
                &to_bytes(resp2.into_body(), 1024 * 1024).await.unwrap(),
            )
            .unwrap();
            assert_eq!(
                hydrated["non_chat_filters"],
                json!({
                    "exact": ["imagen", "veo"],
                    "prefixes": ["tab_", "lyria-"],
                    "substrings": ["-transcribe", "deep-research"],
                    "suffixes": ["-image", "-live"]
                })
            );
        });
    });
}

#[test]
fn private_bridge_summary_exposes_sample_wire_and_filters_ssot_non_chat_models() {
    crate::testenv::with_temp_data_dir("modelcat-private-bridge-wire-ssot", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{
                body::{to_bytes, Body},
                http::{Request, StatusCode},
            };
            use tower::ServiceExt;

            let app = App::open().await.unwrap();

            // Hydrate CAT SSOT non_chat_filters including a custom suffix (-live)
            // alongside standard utility filters (tab_, nano-banana).
            let pricing_json = serde_json::to_vec(&json!({
                "currency": "USD",
                "non_chat_filters": {
                    "exact": ["imagen", "veo"],
                    "prefixes": ["tab_"],
                    "substrings": ["nano-banana"],
                    "suffixes": ["-image", "-live"]
                },
                "models": [
                    {
                        "model": "gemini-3.5-pro",
                        "official": {
                            "provider": "google",
                            "input_micros_per_m": 3000000,
                            "output_micros_per_m": 15000000
                        }
                    }
                ]
            }))
            .unwrap();
            let catalog = crate::pricing::Catalog::parse_cat_pricing(&pricing_json).unwrap();
            *app.pricing.write().await = catalog;

            // Save an Antigravity connection whose models start with non-chat utility
            // models followed by claude-opus-5-5-high (served over Gemini wire).
            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "conn-agy-wire",
                        "label": "Antigravity OAuth",
                        "base": "https://daily-cloudcode-pa.googleapis.com",
                        "protocol": "antigravity",
                        "models": [
                            "tab_flash_lite_preview",
                            "gemini-nano-banana-3",
                            "custom-utility-live",
                            "claude-opus-5-5-high",
                            "gemini-3.5-pro"
                        ],
                        "key": "",
                        "enabled": true,
                        "private_bridge_enabled": true
                    }
                ])
                .to_string(),
            )
            .unwrap();

            let cfg = app.config.read().await.clone();
            let offers = crate::connections::private_bridge_offers(&app, &cfg)
                .await
                .unwrap();
            let offer_models: Vec<&str> = offers.iter().map(|o| o.model.as_str()).collect();
            assert_eq!(
                offer_models,
                vec!["claude-opus-5-5-high", "gemini-3.5-pro"],
                "SSOT non-chat utility models must be excluded from private_bridge_offers"
            );
            assert!(
                offers.iter().all(|o| o.wire == "gemini"),
                "Antigravity offers must carry wire='gemini'"
            );
            // Verify upstream_model retains the original index (3) into conn.models
            let conn = crate::connections::find_by_id("conn-agy-wire").unwrap();
            assert_eq!(offers[0].upstream_model, conn.model_id(3));
            assert_eq!(offers[1].upstream_model, conn.model_id(4));

            let (count, sample_model, sample_wire) =
                crate::connections::private_bridge_model_summary(&app, &cfg).await;
            assert_eq!(count, 2);
            assert_eq!(sample_model.as_deref(), Some("my/claude-opus-5-5-high"));
            assert_eq!(sample_wire.as_deref(), Some("gemini"));

            let router = crate::control::router(app.clone());
            let auth = format!("Bearer {}", app.token);

            // /api/cat-relay/config must expose private_bridge_sample_wire alongside count & model
            let cfg_resp = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/config")
                        .header("authorization", &auth)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(cfg_resp.status(), StatusCode::OK);
            let cfg_json: serde_json::Value = serde_json::from_slice(
                &to_bytes(cfg_resp.into_body(), 1024 * 1024).await.unwrap(),
            )
            .unwrap();
            assert_eq!(cfg_json["private_bridge_model_count"], json!(2));
            assert_eq!(
                cfg_json["private_bridge_sample_model"],
                json!("my/claude-opus-5-5-high")
            );
            assert_eq!(cfg_json["private_bridge_sample_wire"], json!("gemini"));

            // /api/cat-platform/account-summary must expose identical wire/count/sample fields
            let sum_resp = router
                .oneshot(
                    Request::get("/api/cat-platform/account-summary")
                        .header("authorization", &auth)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(sum_resp.status(), StatusCode::OK);
            let sum_json: serde_json::Value = serde_json::from_slice(
                &to_bytes(sum_resp.into_body(), 1024 * 1024).await.unwrap(),
            )
            .unwrap();
            assert_eq!(sum_json["private_bridge_model_count"], json!(2));
            assert_eq!(
                sum_json["private_bridge_sample_model"],
                json!("my/claude-opus-5-5-high")
            );
            assert_eq!(sum_json["private_bridge_sample_wire"], json!("gemini"));
        });
    });

    // Static WebUI bundle invariants for wire-first remote client guide & local connect drawer
    let desktop_js = include_str!("../../web/desktop.js");
    let connections_js = include_str!("../../web/connections.js");
    assert!(
        desktop_js.contains("private_bridge_sample_wire")
            && desktop_js.contains("Antigravity / Gemini 原生客户端")
            && desktop_js.contains("wire === \"gemini\""),
        "desktop.js must prioritize private_bridge_sample_wire over model-name heuristics"
    );
    assert!(
        connections_js.contains("protocol === \"antigravity\" || protocol === \"gemini_api_key\" || wire === \"gemini\"")
            && connections_js.contains("Antigravity / Gemini 原生客户端"),
        "connections.js must route Gemini-wire Claude/OpenAI models to Antigravity / Gemini 原生客户端"
    );
}

#[test]
fn cat_platform_account_summary_propagates_error_field_on_failure_and_null_on_success() {
    crate::testenv::with_temp_data_dir("cat-summary-error-propagation", || {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            use crate::state::App;
            use axum::{
                body::Body,
                http::{Request, StatusCode},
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

            // phase 0 = 503, phase 1 = 401, phase 2 = 200 ok
            let phase = Arc::new(AtomicUsize::new(0));
            let gw_router = Router::new()
                .route(
                    "/market/api/balance",
                    get({
                        let phase = Arc::clone(&phase);
                        move || {
                            let phase = Arc::clone(&phase);
                            async move {
                                match phase.load(Ordering::SeqCst) {
                                    0 => (
                                        StatusCode::SERVICE_UNAVAILABLE,
                                        Json(json!({"error": "overloaded"})),
                                    )
                                        .into_response(),
                                    1 => (
                                        StatusCode::UNAUTHORIZED,
                                        Json(json!({"error": "invalid key"})),
                                    )
                                        .into_response(),
                                    _ => (
                                        StatusCode::OK,
                                        Json(json!({
                                            "balance_usd": 4.598,
                                            "remaining_usd": 4.598,
                                            "currency": "USD"
                                        })),
                                    )
                                        .into_response(),
                                }
                            }
                        }
                    }),
                )
                .route(
                    "/market/api/buyer/models",
                    get({
                        let phase = Arc::clone(&phase);
                        move || {
                            let phase = Arc::clone(&phase);
                            async move {
                                match phase.load(Ordering::SeqCst) {
                                    0 => (
                                        StatusCode::SERVICE_UNAVAILABLE,
                                        Json(json!({"error": "overloaded"})),
                                    )
                                        .into_response(),
                                    1 => (
                                        StatusCode::UNAUTHORIZED,
                                        Json(json!({"error": "invalid key"})),
                                    )
                                        .into_response(),
                                    _ => (
                                        StatusCode::OK,
                                        Json(json!({
                                            "currency": "USD",
                                            "allow_paid_fallback": true,
                                            "self_free": [],
                                            "market_paid": []
                                        })),
                                    )
                                        .into_response(),
                                }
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
            crate::keychain::set(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF, "sk-test-err-prop")
                .unwrap();
            crate::keychain::set(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF, &origin)
                .unwrap();

            let router = crate::control::router(Arc::clone(&app));

            // 1. 503 failure populates "error" with HTTP 503 message, NOT blaming API key.
            let resp_503 = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_503.status(), StatusCode::OK);
            let body_503: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp_503.into_body(), 1024 * 1024)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(body_503["configured"], json!(true));
            assert_eq!(body_503["balance_ok"], json!(false));
            assert_eq!(body_503["balance_auth_failed"], json!(false));
            assert_eq!(
                body_503["error"],
                json!("CAT 网关暂时不可用（HTTP 503），请稍后重试")
            );

            // 2. 401 failure populates "error" with auth failure message.
            phase.store(1, Ordering::SeqCst);
            let resp_401 = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_401.status(), StatusCode::OK);
            let body_401: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp_401.into_body(), 1024 * 1024)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(body_401["balance_ok"], json!(false));
            assert_eq!(body_401["balance_auth_failed"], json!(true));
            assert_eq!(
                body_401["error"],
                json!("CAT API Key 无效或已停用，请检查密钥")
            );

            // 3. 200 success sets "error": null.
            phase.store(2, Ordering::SeqCst);
            let resp_ok = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_ok.status(), StatusCode::OK);
            let body_ok: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp_ok.into_body(), 1024 * 1024)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(body_ok["balance_ok"], json!(true));
            assert_eq!(body_ok["balance_auth_failed"], json!(false));
            assert_eq!(body_ok["error"], Value::Null);
            assert_eq!(body_ok["balance_usd"], json!(4.598));

            server.abort();
        });
    });
}
