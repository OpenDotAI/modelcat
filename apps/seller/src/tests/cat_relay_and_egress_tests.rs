use crate::state::App;
use serde_json::json;

#[test]
fn cat_relay_global_config_api_persists_encrypted_key_and_supports_bound_node_fallback() {
    crate::testenv::with_temp_data_dir("cat-relay-cfg", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{
                body::Body,
                http::{Request, StatusCode},
            };
            use ed25519_dalek::SigningKey;
            use serde_json::{json, Value};
            use tower::ServiceExt;

            let app = App::open().await.unwrap();
            let router = crate::control::router(app.clone());

            // Local API token cannot read/write CAT relay control endpoints.
            let denied = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.api_token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);

            // Initially unconfigured.
            let initial = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(initial.status(), StatusCode::OK);
            let initial_json: Value =
                serde_json::from_slice(&axum::body::to_bytes(initial.into_body(), 16384).await.unwrap())
                    .unwrap();
            assert_eq!(initial_json["effective_gateway_url"], "https://token.opendot.pro");
            assert_eq!(initial_json["has_api_key"], false);
            assert!(initial_json["api_key_masked"].is_null());
            assert_eq!(initial_json["using_bound_node"], false);
            assert_eq!(initial_json["token_source"], "none");
            assert_eq!(initial_json["ready"], false);

            // Save global gateway + encrypted API key via PUT /api/cat-relay/config.
            let secret = "sk-cat-global-secret-never-echoed";
            let put_resp = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": "https://token.opendot.pro/",
                                "api_key": secret,
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(put_resp.status(), StatusCode::OK);
            let put_bytes = axum::body::to_bytes(put_resp.into_body(), 16384).await.unwrap();
            let put_text = String::from_utf8_lossy(&put_bytes);
            assert!(!put_text.contains(secret), "plaintext API key must never appear in response");
            let put_json: Value = serde_json::from_slice(&put_bytes).unwrap();
            assert_eq!(put_json["gateway_url"], "https://token.opendot.pro");
            assert_eq!(put_json["effective_gateway_url"], "https://token.opendot.pro");
            assert_eq!(put_json["has_api_key"], true);
            assert_eq!(put_json["api_key_masked"], "sk-••••hoed");
            assert_eq!(put_json["token_source"], "global_key");
            assert_eq!(put_json["ready"], true);

            // GET /api/cat-relay/config also returns the masked fingerprint and never leaks plaintext.
            let get_after_put = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(get_after_put.status(), StatusCode::OK);
            let get_bytes = axum::body::to_bytes(get_after_put.into_body(), 16384).await.unwrap();
            assert!(!String::from_utf8_lossy(&get_bytes).contains(secret));
            let get_json: Value = serde_json::from_slice(&get_bytes).unwrap();
            assert_eq!(get_json["api_key_masked"], "sk-••••hoed");

            // Stored config JSON in SQLite must never contain the plaintext API key.
            let stored_cfg = app.store.get_setting("node.config").await.unwrap().unwrap();
            assert!(!stored_cfg.contains(secret));

            // Invalid remote http:// gateway URL is rejected.
            let bad_gw = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"gateway_url": "http://remote.example"}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad_gw.status(), StatusCode::BAD_REQUEST);

            // Bind node to the same gateway, then clear global key -> automatically falls back to bound_node.
            let signing = SigningKey::from_bytes(&[7u8; 32]);
            let pubkey_b64 = base64::Engine::encode(
                &base64::engine::general_purpose::STANDARD,
                signing.verifying_key().as_bytes(),
            );
            *app.binding.write().await = Some(crate::config::Binding {
                gateway_url: "https://token.opendot.pro".into(),
                node_id: "node-test-1".into(),
                node_secret: "bound-node-secret-xyz".into(),
                gateway_public_key: pubkey_b64,
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });

            let clear_resp = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"clear_api_key": true}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(clear_resp.status(), StatusCode::OK);
            let clear_bytes = axum::body::to_bytes(clear_resp.into_body(), 16384).await.unwrap();
            assert!(!String::from_utf8_lossy(&clear_bytes).contains("bound-node-secret-xyz"));
            let clear_json: Value = serde_json::from_slice(&clear_bytes).unwrap();
            assert_eq!(clear_json["has_api_key"], false);
            assert!(clear_json["api_key_masked"].is_null());
            assert_eq!(clear_json["using_bound_node"], true);
            assert_eq!(clear_json["bound_gateway"], "https://token.opendot.pro");
            assert_eq!(clear_json["token_source"], "bound_node");
            assert_eq!(clear_json["ready"], true);
        });
    });
}

#[test]
fn cat_relay_regions_api_discovers_live_regions_and_inherits_global_gateway_and_key() {
    crate::testenv::with_temp_data_dir("cat-relay-regions", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{
                body::Body,
                http::{HeaderMap, Request, StatusCode},
                routing::get,
                Router,
            };
            use serde_json::{json, Value};
            use tower::ServiceExt;

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let mock_gw = format!("http://{}", listener.local_addr().unwrap());
            let mock_server = tokio::spawn(async move {
                let gw_router = Router::new().route(
                    "/market/relay/regions",
                    get(|headers: HeaderMap| async move {
                        let ua = headers
                            .get("user-agent")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        assert_eq!(ua, crate::cat_relay::MODELCAT_USER_AGENT);
                        match headers.get("authorization").and_then(|v| v.to_str().ok()) {
                            Some("Bearer sk-live-mock-key") => (
                                StatusCode::OK,
                                r#"{"enabled":true,"default_region":"kr","regions":[{"id":"kr","count":1}]}"#,
                            ),
                            _ => (StatusCode::UNAUTHORIZED, r#"{"error":"unauthorized"}"#),
                        }
                    }),
                );
                axum::serve(listener, gw_router).await.unwrap();
            });

            let app = App::open().await.unwrap();
            let router = crate::control::router(app.clone());

            // 1. Unconfigured returns ok=false, configured=false without failing HTTP.
            let uncfg = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/regions")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(uncfg.status(), StatusCode::OK);
            let uncfg_json: Value =
                serde_json::from_slice(&axum::body::to_bytes(uncfg.into_body(), 16384).await.unwrap())
                    .unwrap();
            assert_eq!(uncfg_json["ok"], false);
            assert_eq!(uncfg_json["configured"], false);
            assert_eq!(uncfg_json["regions"], json!([]));

            // 2. Configure global gateway + key, then query /api/cat-relay/regions.
            let put = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": mock_gw,
                                "api_key": "sk-live-mock-key",
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(put.status(), StatusCode::OK);

            let live = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/regions")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(live.status(), StatusCode::OK);
            let live_json: Value =
                serde_json::from_slice(&axum::body::to_bytes(live.into_body(), 16384).await.unwrap())
                    .unwrap();
            assert_eq!(live_json["ok"], true);
            assert_eq!(live_json["configured"], true);
            assert_eq!(live_json["enabled"], true);
            assert_eq!(live_json["default_region"], "kr");
            assert_eq!(
                live_json["regions"],
                json!([{"id": "kr", "count": 1, "label": "韩国 (KR)"}])
            );

            // 3. Account policy with empty gateway_url inherits global gateway + key and starts bridge.
            let cfg = app.config.read().await.clone();
            let policy = crate::net_policy::AccountNetworkPolicy {
                mode: crate::net_policy::EgressMode::CatRelay {
                    gateway_url: String::new(),
                    region: Some("kr".into()),
                    account_slot: Some("slot-kr".into()),
                    auth_key_ref: None,
                },
                strict_egress_lock: true,
                ip_probe_url: None,
            };
            let resolved_proxy = app
                .resolve_effective_proxy_url(&policy, &cfg)
                .await
                .unwrap()
                .expect("should resolve local loopback CAT bridge");
            assert!(resolved_proxy.starts_with("http://127.0.0.1:"));
            assert_eq!(app.cat_relays.active_bridge_count(), 1);

            // Updating global key shuts down existing cached bridges cleanly.
            let rotate = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"api_key": "sk-wrong-key"}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(rotate.status(), StatusCode::OK);
            assert_eq!(app.cat_relays.active_bridge_count(), 0);

            // Wrong key returns ok=false, configured=true with concise error.
            let bad_auth = router
                .oneshot(
                    Request::get("/api/cat-relay/regions")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad_auth.status(), StatusCode::OK);
            let bad_json: Value =
                serde_json::from_slice(&axum::body::to_bytes(bad_auth.into_body(), 16384).await.unwrap())
                    .unwrap();
            assert_eq!(bad_json["ok"], false);
            assert_eq!(bad_json["configured"], true);
            assert!(bad_json["error"].as_str().unwrap_or("").contains("401"));

            mock_server.abort();
        });
    });
}

#[test]
fn post_api_config_preserves_cat_relay_when_omitted_and_allows_explicit_update() {
    crate::testenv::with_temp_data_dir("post-config-preserves-cat-relay", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{
                body::Body,
                http::{Request, StatusCode},
            };
            use tower::ServiceExt;

            let app = App::open().await.unwrap();
            let router = crate::control::router(app.clone());

            // 1. Set global CAT relay gateway URL via PUT /api/cat-relay/config.
            let put = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({ "gateway_url": "https://relay.example.com" }).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(put.status(), StatusCode::OK);
            assert_eq!(
                app.config.read().await.cat_relay.gateway_url,
                "https://relay.example.com"
            );

            // 2. Save proxy & concurrency via POST /api/config WITHOUT cat_relay field.
            let save_without = router
                .clone()
                .oneshot(
                    Request::post("/api/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "name": "ModelCat",
                                "paused": true,
                                "concurrency": 6,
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
            assert_eq!(save_without.status(), StatusCode::OK);
            {
                let cfg = app.config.read().await;
                assert_eq!(cfg.concurrency, 6);
                assert_eq!(cfg.upstream_proxy, "off");
                assert_eq!(
                    cfg.cat_relay.gateway_url, "https://relay.example.com",
                    "omitting cat_relay must preserve live server-side cat_relay"
                );
            }

            // 3. Explicit cat_relay in POST /api/config (e.g., advanced JSON editor) still updates cleanly.
            let save_explicit = router
                .oneshot(
                    Request::post("/api/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "name": "ModelCat",
                                "paused": true,
                                "concurrency": 6,
                                "offers": [],
                                "upstream_proxy": "off",
                                "proxy_mode": "rules",
                                "claude_api_direct": false,
                                "cat_relay": { "gateway_url": "https://relay2.example.com" }
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(save_explicit.status(), StatusCode::OK);
            assert_eq!(
                app.config.read().await.cat_relay.gateway_url,
                "https://relay2.example.com"
            );
        });
    });
}

#[test]
fn cat_relay_profile_handles_anytls_redaction_wss_fallback_offline_and_unconfigured() {
    crate::testenv::with_temp_data_dir("cat-relay-profile-api", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{
                body::Body,
                http::{HeaderMap, Request, StatusCode},
                routing::get,
                Json, Router,
            };
            use ed25519_dalek::SigningKey;
            use serde_json::{json, Value};
            use tower::ServiceExt;

            let mock_router = Router::new().route(
                "/market/api/egress/profile",
                get(|headers: HeaderMap| async move {
                    let auth = headers
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    let node_id = headers
                        .get("x-node-id")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    match auth {
                        "Bearer sk-anytls-kr" => (
                            StatusCode::OK,
                            Json(json!({
                                "mode": "anytls",
                                "seat_id": "seat-kr-01",
                                "node_id": "egress-kr-01",
                                "region": "kr",
                                "ip_type": "isp",
                                "tier": "dedicated",
                                "node_status": "online",
                                "anytls": {
                                    "server": "kr-isp.example.net",
                                    "server_port": 8443,
                                    "sni": "kr-isp.example.net",
                                    "username": "seat-kr-01",
                                    "password": "SUPER_SECRET_ANYTLS_PASSWORD_999",
                                    "insecure": false
                                },
                                "fallback_wss_relay": false
                            })),
                        ),
                        "Bearer seller-secret-bound" if node_id == "node-seller-kr" => (
                            StatusCode::OK,
                            Json(json!({
                                "mode": "anytls",
                                "seat_id": "seat-seller-02",
                                "node_id": "egress-kr-02",
                                "region": "kr",
                                "ip_type": "isp",
                                "tier": "shared",
                                "node_status": "online",
                                "anytls": {
                                    "server": "kr-shared.example.net",
                                    "server_port": 9443,
                                    "password": "SELLER_SECRET_PASSWORD_777"
                                }
                            })),
                        ),
                        "Bearer sk-wss-only" => (
                            StatusCode::OK,
                            Json(json!({ "mode": "wss_relay" })),
                        ),
                        "Bearer sk-offline-node" => (
                            StatusCode::SERVICE_UNAVAILABLE,
                            Json(json!({
                                "error": {
                                    "code": "egress_node_unavailable",
                                    "message": "assigned kr egress node is offline"
                                }
                            })),
                        ),
                        _ => (
                            StatusCode::UNAUTHORIZED,
                            Json(json!({ "error": { "message": "invalid token" } })),
                        ),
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

            // 1. Unconfigured returns ok=false, mode=unconfigured.
            let uncfg = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/profile")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(uncfg.status(), StatusCode::OK);
            let uncfg_json: Value = serde_json::from_slice(
                &axum::body::to_bytes(uncfg.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert_eq!(uncfg_json["ok"], false);
            assert_eq!(uncfg_json["mode"], "unconfigured");

            // 2. Configure anytls key -> mode=anytls and password strictly absent.
            let put_anytls = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": base_url,
                                "api_key": "sk-anytls-kr",
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(put_anytls.status(), StatusCode::OK);

            let anytls_resp = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/profile?region=kr")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(anytls_resp.status(), StatusCode::OK);
            let anytls_bytes = axum::body::to_bytes(anytls_resp.into_body(), 16384)
                .await
                .unwrap();
            let anytls_text = String::from_utf8_lossy(&anytls_bytes);
            assert!(
                !anytls_text.contains("SUPER_SECRET_ANYTLS_PASSWORD_999"),
                "anytls password must NEVER be leaked"
            );
            assert!(
                !anytls_text.contains("\"password\""),
                "password field must not be present in profile summary"
            );
            let anytls_json: Value = serde_json::from_slice(&anytls_bytes).unwrap();
            assert_eq!(anytls_json["ok"], true);
            assert_eq!(anytls_json["mode"], "anytls");
            assert_eq!(anytls_json["seat_id"], "seat-kr-01");
            assert_eq!(anytls_json["node_id"], "egress-kr-01");
            assert_eq!(anytls_json["region"], "kr");
            assert_eq!(anytls_json["ip_type"], "isp");
            assert_eq!(anytls_json["tier"], "dedicated");
            assert_eq!(anytls_json["node_status"], "online");
            assert_eq!(anytls_json["server"], "kr-isp.example.net");
            assert_eq!(anytls_json["server_port"], 8443);
            assert!(anytls_json["singbox_ready"].is_boolean());

            // 3. WSS relay fallback.
            let _ = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({ "api_key": "sk-wss-only" }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            let wss_resp = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/profile")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(wss_resp.status(), StatusCode::OK);
            let wss_json: Value = serde_json::from_slice(
                &axum::body::to_bytes(wss_resp.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert_eq!(wss_json["ok"], true);
            assert_eq!(wss_json["mode"], "wss_relay");

            // 4. 503 fail-closed offline node.
            let _ = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({ "api_key": "sk-offline-node" }).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            let off_resp = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/profile")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(off_resp.status(), StatusCode::OK);
            let off_json: Value = serde_json::from_slice(
                &axum::body::to_bytes(off_resp.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert_eq!(off_json["ok"], false);
            assert_eq!(off_json["mode"], "offline");
            assert_eq!(off_json["error_code"], "egress_node_unavailable");
            assert!(off_json["error"]
                .as_str()
                .unwrap_or("")
                .contains("offline"));

            // 5. Clear global key -> falls back to bound seller node with X-Node-ID.
            let signing = SigningKey::from_bytes(&[9u8; 32]);
            let pubkey_b64 = base64::Engine::encode(
                &base64::engine::general_purpose::STANDARD,
                signing.verifying_key().as_bytes(),
            );
            *app.binding.write().await = Some(crate::config::Binding {
                gateway_url: base_url.clone(),
                node_id: "node-seller-kr".into(),
                node_secret: "seller-secret-bound".into(),
                gateway_public_key: pubkey_b64,
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });
            let _ = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({ "clear_api_key": true }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            let seller_resp = router
                .oneshot(
                    Request::get("/api/cat-relay/profile")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(seller_resp.status(), StatusCode::OK);
            let seller_bytes = axum::body::to_bytes(seller_resp.into_body(), 16384)
                .await
                .unwrap();
            assert!(!String::from_utf8_lossy(&seller_bytes).contains("SELLER_SECRET_PASSWORD_777"));
            let seller_json: Value = serde_json::from_slice(&seller_bytes).unwrap();
            assert_eq!(seller_json["ok"], true);
            assert_eq!(seller_json["mode"], "anytls");
            assert_eq!(seller_json["seat_id"], "seat-seller-02");
            assert_eq!(seller_json["tier"], "shared");

            mock_server.abort();
        });
    });
}

#[test]
fn egress_warmup_skips_unconfigured_and_proxy_status_never_leaks_api_key_in_region() {
    use axum::{
        body::{to_bytes, Body},
        http::{Request, StatusCode},
    };
    use serde_json::Value;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("egress-warmup-and-status", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = App::open_with_options(false, true).await.unwrap();

            // 1. Unconfigured workspace: warm_up_default_egress_proxy skips silently with Ok(None).
            let warmed = crate::control::warm_up_default_egress_proxy(&app, "unit_test")
                .await
                .expect("unconfigured warm-up must not error");
            assert_eq!(warmed, None);

            // 2. When CAT key is stored (pointing at unreachable loopback port) and proxy isn't running yet,
            //    GET /api/terminal/proxy-status MUST report available=true, running=false, and NEVER leak the key in region!
            let secret_key = "sk-cat-super-secret-do-not-leak-9999";
            let mut cfg = app.config.read().await.clone();
            cfg.cat_relay.gateway_url = "http://127.0.0.1:1".into();
            app.save_config_locked(cfg).await.unwrap();
            crate::keychain::set(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF, secret_key).unwrap();
            crate::keychain::set(
                crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF,
                "http://127.0.0.1:1",
            )
            .unwrap();

            let router = crate::control::router(app.clone());
            let resp = router
                .oneshot(
                    Request::builder()
                        .uri("/api/terminal/proxy-status")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("host", "127.0.0.1:19701")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let body: Value =
                serde_json::from_slice(&to_bytes(resp.into_body(), 16384).await.unwrap()).unwrap();
            assert_eq!(body["available"], true);
            assert_eq!(body["running"], false);
            assert!(
                body["region"].is_null(),
                "region must never leak CAT API key: {body}"
            );
            assert!(
                !body.to_string().contains(secret_key),
                "proxy-status payload must never contain secret key: {body}"
            );

            // 3. When a local proxy is active (via mock CAT wss_relay profile), warm_up_default_egress_proxy
            //    starts it and GET /api/terminal/proxy-status reports running=true + proxy_url.
            let gw_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let gw_addr = gw_listener.local_addr().unwrap();
            let gw_url = format!("http://{gw_addr}");
            let gw_task = tokio::spawn(async move {
                use axum::{routing::get, Json, Router};
                let mock = Router::new().route(
                    "/market/api/egress/profile",
                    get(|| async {
                        Json(serde_json::json!({
                            "mode": "wss_relay",
                            "fallback_wss_relay": true
                        }))
                    }),
                );
                let _ = axum::serve(gw_listener, mock).await;
            });

            let mut cfg = app.config.read().await.clone();
            cfg.cat_relay.gateway_url = gw_url.clone();
            app.save_config_locked(cfg).await.unwrap();
            crate::keychain::set(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF, &gw_url)
                .unwrap();

            let proxy_url = crate::control::warm_up_default_egress_proxy(&app, "unit_test_warm")
                .await
                .expect("warm-up against mock gateway should succeed")
                .expect("should return proxy URL");
            assert!(proxy_url.starts_with("http://127.0.0.1:"));

            // Second warm-up call reuses the exact running proxy URL.
            let proxy_url_2 =
                crate::control::warm_up_default_egress_proxy(&app, "unit_test_reuse")
                    .await
                    .unwrap()
                    .unwrap();
            assert_eq!(proxy_url, proxy_url_2);

            let router2 = crate::control::router(app.clone());
            let resp2 = router2
                .oneshot(
                    Request::builder()
                        .uri("/api/terminal/proxy-status")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("host", "127.0.0.1:19701")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp2.status(), StatusCode::OK);
            let body2: Value =
                serde_json::from_slice(&to_bytes(resp2.into_body(), 16384).await.unwrap()).unwrap();
            assert_eq!(body2["available"], true);
            assert_eq!(body2["running"], true);
            assert_eq!(body2["proxy_url"], proxy_url);

            app.shutdown_cat_relays();
            gw_task.abort();
        });
    });
}
