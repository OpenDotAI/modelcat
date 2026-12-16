use crate::{
    config::Binding,
    runner::{verify_job, SignedJob},
    state::App,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::{Signer, SigningKey};
use serde_json::json;

#[test]
fn private_bridge_signed_private_self_verification_exact_pin_and_spoof_rejection() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
        routing::{post, put},
        Json, Router,
    };
    use serde_json::Value;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("private-bridge-m2-signed", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let hits_a = Arc::new(AtomicUsize::new(0));
            let hits_b = Arc::new(AtomicUsize::new(0));
            let synced_offers = Arc::new(tokio::sync::Mutex::new(Vec::<Value>::new()));

            let ha = Arc::clone(&hits_a);
            let srv_a_router = Router::new().route(
                "/v1/chat/completions",
                post(move |Json(body): Json<Value>| {
                    let ha = Arc::clone(&ha);
                    async move {
                        ha.fetch_add(1, Ordering::SeqCst);
                        assert_eq!(body["model"], "gpt-5.4");
                        Json(json!({
                            "id": "chat-from-a",
                            "choices": [{"message": {"content": "private-a-ok"}}],
                            "usage": {"prompt_tokens": 20, "completion_tokens": 10}
                        }))
                    }
                }),
            );
            let lis_a = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin_a = format!("http://{}", lis_a.local_addr().unwrap());
            let srv_a = tokio::spawn(async move { axum::serve(lis_a, srv_a_router).await.unwrap() });

            let hb = Arc::clone(&hits_b);
            let srv_b_router = Router::new().route(
                "/v1/chat/completions",
                post(move || {
                    let hb = Arc::clone(&hb);
                    async move {
                        hb.fetch_add(1, Ordering::SeqCst);
                        Json(json!({
                            "id": "chat-from-b",
                            "choices": [{"message": {"content": "should-never-hit-b"}}]
                        }))
                    }
                }),
            );
            let lis_b = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin_b = format!("http://{}", lis_b.local_addr().unwrap());
            let srv_b = tokio::spawn(async move { axum::serve(lis_b, srv_b_router).await.unwrap() });

            let sync_log = Arc::clone(&synced_offers);
            let gw_router = Router::new().route(
                "/market/api/node/private-offers",
                put(move |Json(body): Json<Value>| {
                    let sync_log = Arc::clone(&sync_log);
                    async move {
                        sync_log.lock().await.push(body);
                        Json(json!({"ok": true}))
                    }
                }),
            );
            let lis_gw = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let gw_origin = format!("http://{}", lis_gw.local_addr().unwrap());
            let srv_gw = tokio::spawn(async move { axum::serve(lis_gw, gw_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            let key = SigningKey::generate(&mut rand::rngs::OsRng);
            let binding = Binding {
                gateway_url: gw_origin.clone(),
                node_id: "node-priv-1".into(),
                node_secret: "node-sec-1".into(),
                gateway_public_key: B64.encode(key.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            };
            *app.binding.write().await = Some(binding);

            // Public selling is PAUSED and daily market cap is ALREADY EXCEEDED (1 token cap)!
            {
                let mut cfg = app.config.read().await.clone();
                cfg.paused = true;
                cfg.private_bridge_paused = false;
                cfg.quota_guard.enabled = true;
                cfg.quota_guard.daily_max_tokens = 1;
                app.save_config(cfg).await.unwrap();
            }
            app.add_record(crate::state::LocalRecord {
                id: "prev-market-sale".into(),
                model: "gpt-4o".into(),
                status: "ok".into(),
                input_tokens: 5,
                output_tokens: 5,
                at: crate::state::now(),
                gateway: true,
                use_kind: Some(crate::state::UseKind::PublicMarket),
                ..Default::default()
            })
            .await;
            assert!(app.is_daily_market_cap_reached().await);

            // Persist two sibling connections: conn-a & conn-b
            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "conn-a",
                        "label": "Sibling A",
                        "base": format!("{origin_a}/v1/"),
                        "protocol": "chat_completions",
                        "models": ["gpt-5.4"],
                        "key": "sk-a",
                        "enabled": true,
                        "private_bridge_enabled": false
                    },
                    {
                        "id": "conn-b",
                        "label": "Sibling B",
                        "base": format!("{origin_b}/v1/"),
                        "protocol": "chat_completions",
                        "models": ["gpt-5.4"],
                        "key": "sk-b",
                        "enabled": true,
                        "private_bridge_enabled": false
                    }
                ])
                .to_string(),
            )
            .unwrap();

            let router = crate::control::router(app.clone());
            // Enable private bridge on conn-a ONLY
            let toggle = router
                .clone()
                .oneshot(
                    Request::put("/api/connections/conn-a/private-bridge")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"enabled": true}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(toggle.status(), StatusCode::OK);
            tokio::time::sleep(std::time::Duration::from_millis(60)).await;
            {
                let synced = synced_offers.lock().await;
                assert!(
                    !synced.is_empty(),
                    "toggling private-bridge should sync PUT /market/api/node/private-offers"
                );
                let body = synced.last().unwrap().as_object().unwrap();
                assert_eq!(
                    body.len(),
                    1,
                    "PUT /market/api/node/private-offers must contain ONLY top-level 'offers' (CAT DisallowUnknownFields): {body:?}"
                );
                assert!(body.contains_key("offers"));
                assert!(!body.contains_key("private_paused"));
                let offers_arr = body["offers"].as_array().unwrap();
                assert_eq!(offers_arr.len(), 1);
                let offer_obj = offers_arr[0].as_object().unwrap();
                let mut keys: Vec<&str> = offer_obj.keys().map(String::as_str).collect();
                keys.sort_unstable();
                assert_eq!(
                    keys,
                    vec![
                        "connection_ref",
                        "context_window",
                        "max_output_tokens",
                        "model",
                        "paused",
                        "provider",
                        "source_kind",
                        "upstream_model",
                        "wire",
                    ],
                    "PrivateBridgeOffer JSON keys must exactly match CAT DisallowUnknownFields schema"
                );
                assert_eq!(offer_obj["paused"], false);
            }
            // Verify WS heartbeat private_offers key format: Vec<String> "connection_ref|model|wire"
            {
                let cfg = app.config.read().await.clone();
                let list = crate::connections::private_bridge_offers(&app, &cfg).await.unwrap();
                let ws_keys = crate::gateway::format_private_offer_keys(&list);
                assert_eq!(ws_keys, vec!["conn-a|gpt-5.4|chat_completions".to_owned()]);
            }

            let pin_a = crate::connections::find_by_id("conn-a").unwrap().model_id(0);
            let pin_b = crate::connections::find_by_id("conn-b").unwrap().model_id(0);

            let make_private_job_full = |task_id: &str,
                                         model_pin: &str,
                                         node_id: &str,
                                         conn_ref: &str,
                                         wire: &str,
                                         target_upstream: &str,
                                         target_provider: &str,
                                         valid_quota_sig: bool| {
                let exp = crate::state::now() + 120;
                let quota_sig = if valid_quota_sig {
                    B64.encode(
                        key.sign(format!("{task_id}|{model_pin}|256|{exp}").as_bytes())
                            .to_bytes(),
                    )
                } else {
                    "invalid-quota-sig".into()
                };
                let req = json!({
                    "id": task_id,
                    "task_id": task_id,
                    "quota_sig": quota_sig,
                    "model": model_pin,
                    "exp": exp,
                    "budget_tokens": 256,
                    "stream": false,
                    "private_self": true,
                    "private_target": {
                        "node_id": node_id,
                        "owner_user_id": 42,
                        "connection_ref": conn_ref,
                        "offer_id": "po-1",
                        "offer_revision": 1,
                        "wire": wire,
                        "model": "gpt-5.4",
                        "upstream_model": target_upstream,
                        "provider": target_provider,
                        "source_kind": "custom_url"
                    },
                    "upstream": {
                        "provider": "custom",
                        "method": "POST",
                        "url": "https://placeholder.invalid/v1/chat/completions",
                        "headers": {"content-type": "application/json"},
                        "body_b64": B64.encode(json!({"model": "gpt-5.4", "messages": [{"role": "user", "content": "hi"}]}).to_string())
                    }
                });
                let raw = serde_json::to_vec(&req).unwrap();
                let sig = B64.encode(key.sign(&raw).to_bytes());
                SignedJob {
                    request_b64: B64.encode(&raw),
                    signature: sig,
                    public_model: "gpt-5.4".into(),
                    affinity_key: None,
                }
            };
            let make_private_job = |task_id: &str,
                                    model_pin: &str,
                                    node_id: &str,
                                    conn_ref: &str,
                                    wire: &str,
                                    valid_quota_sig: bool| {
                make_private_job_full(
                    task_id,
                    model_pin,
                    node_id,
                    conn_ref,
                    wire,
                    model_pin,
                    "custom",
                    valid_quota_sig,
                )
            };

            // 1. Valid signed private_self succeeds EVEN WHILE cfg.paused == true and daily market cap reached!
            let verified = verify_job(
                &app,
                "priv-ok-1",
                make_private_job("priv-ok-1", &pin_a, "node-priv-1", "conn-a", "chat_completions", true),
            )
            .await
            .expect("valid signed private_self job must verify while public paused");
            let (tx, mut rx) = tokio::sync::mpsc::channel(16);
            let (_cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
            crate::runner::execute_verified_job(app.clone(), verified, tx, cancel_rx).await;
            let mut got_http_ok = false;
            while let Some(ev) = rx.recv().await {
                if ev.msg_type == "http_response" {
                    assert_eq!(ev.payload["status"], 200);
                    got_http_ok = true;
                }
            }
            assert!(got_http_ok, "expected 200 http_response from conn-a");
            assert_eq!(hits_a.load(Ordering::SeqCst), 1);
            assert_eq!(hits_b.load(Ordering::SeqCst), 0, "sibling conn-b must NEVER be hit");

            // Check PrivateSelf accounting: today_market_tokens unchanged (still 10 from prev-market-sale)!
            let priv_rec = app
                .records
                .lock()
                .unwrap()
                .iter()
                .find(|r| r.id == "priv-ok-1")
                .cloned()
                .expect("private_self record persisted");
            assert_eq!(priv_rec.use_kind, Some(crate::state::UseKind::PrivateSelf));
            assert_eq!(app.today_market_tokens(), 10, "PrivateSelf must NOT increment daily_market_tokens");

            // 2. Replay rejected!
            assert!(verify_job(
                &app,
                "priv-ok-1",
                make_private_job("priv-ok-1", &pin_a, "node-priv-1", "conn-a", "chat_completions", true),
            )
            .await
            .is_err());

            // 3. Spoof / tamper cases ALL rejected!
            // 3a. Bad quota_sig rejected upfront
            assert!(verify_job(
                &app,
                "priv-bad-qsig",
                make_private_job("priv-bad-qsig", &pin_a, "node-priv-1", "conn-a", "chat_completions", false),
            )
            .await
            .is_err());
            // 3b. Tampered request_b64 (unsigned private_self flip)
            let mut tampered = make_private_job("priv-tamper", &pin_a, "node-priv-1", "conn-a", "chat_completions", true);
            tampered.request_b64 = B64.encode(b"{\"tampered\":true}");
            assert!(verify_job(&app, "priv-tamper", tampered).await.is_err());
            // 3c. Wrong node_id
            assert!(verify_job(
                &app,
                "priv-wrong-node",
                make_private_job("priv-wrong-node", &pin_a, "node-other", "conn-a", "chat_completions", true),
            )
            .await
            .is_err());
            // 3d. Wrong connection_ref (mismatch with pin_a)
            assert!(verify_job(
                &app,
                "priv-wrong-ref",
                make_private_job("priv-wrong-ref", &pin_a, "node-priv-1", "conn-b", "chat_completions", true),
            )
            .await
            .is_err());
            // 3e. Wrong wire
            assert!(verify_job(
                &app,
                "priv-wrong-wire",
                make_private_job("priv-wrong-wire", &pin_a, "node-priv-1", "conn-a", "responses", true),
            )
            .await
            .is_err());
            // 3f. Target conn-b has private_bridge_enabled = false
            assert!(verify_job(
                &app,
                "priv-disabled-conn",
                make_private_job("priv-disabled-conn", &pin_b, "node-priv-1", "conn-b", "chat_completions", true),
            )
            .await
            .is_err());
            // 3g. Mismatched signed target.upstream_model or target.provider rejected!
            assert!(verify_job(
                &app,
                "priv-wrong-upstream",
                make_private_job_full("priv-wrong-upstream", &pin_a, "node-priv-1", "conn-a", "chat_completions", &pin_b, "custom", true),
            )
            .await
            .is_err());
            assert!(verify_job(
                &app,
                "priv-wrong-provider",
                make_private_job_full("priv-wrong-provider", &pin_a, "node-priv-1", "conn-a", "chat_completions", &pin_a, "claude", true),
            )
            .await
            .is_err());

            // 4. Pausing private bridge independently via PUT /api/private-bridge/pause blocks private_self!
            let pause_resp = router
                .clone()
                .oneshot(
                    Request::put("/api/private-bridge/pause")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"paused": true}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(pause_resp.status(), StatusCode::OK);
            assert!(verify_job(
                &app,
                "priv-when-paused",
                make_private_job("priv-when-paused", &pin_a, "node-priv-1", "conn-a", "chat_completions", true),
            )
            .await
            .is_err());

            // Unpause private bridge, then disable conn-a while conn-b is enabled -> exact-pin fails closed (0 hits on conn-b)!
            let unpause_resp = router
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
            assert_eq!(unpause_resp.status(), StatusCode::OK);
            {
                let mut conns = crate::connections::saved().unwrap();
                conns[0].enabled = false;
                conns[1].private_bridge_enabled = true;
                crate::connections::persist(&conns).unwrap();
            }
            assert!(verify_job(
                &app,
                "priv-exact-pin-disabled",
                make_private_job("priv-exact-pin-disabled", &pin_a, "node-priv-1", "conn-a", "chat_completions", true),
            )
            .await
            .is_err());
            assert_eq!(hits_b.load(Ordering::SeqCst), 0);

            // 5. Corrupt node.accepted replay store fails closed!
            {
                let mut conns = crate::connections::saved().unwrap();
                conns[0].enabled = true;
                crate::connections::persist(&conns).unwrap();
            }
            app.store
                .set_setting("node.accepted", "{not-valid-json")
                .await
                .unwrap();
            assert!(verify_job(
                &app,
                "priv-corrupt-replay",
                make_private_job("priv-corrupt-replay", &pin_a, "node-priv-1", "conn-a", "chat_completions", true),
            )
            .await
            .is_err());

            srv_a.abort();
            srv_b.abort();
            srv_gw.abort();
        });
    });
}

#[test]
fn m1_m2_p1_security_and_hardening_invariants() {
    use axum::{
        body::{to_bytes, Body},
        http::{HeaderMap, Request, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use ed25519_dalek::SigningKey;
    use serde_json::Value;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("m1-m2-p1-hardening", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let cat_hits = Arc::new(AtomicUsize::new(0));
            let cat_hits_1 = Arc::clone(&cat_hits);
            let cat_hits_2 = Arc::clone(&cat_hits);
            let leaked_keys = Arc::new(tokio::sync::Mutex::new(Vec::<String>::new()));
            let lk1 = Arc::clone(&leaked_keys);

            let cat_router = Router::new()
                .route(
                    "/market/api/buyer/models",
                    get(|| async {
                        Json(json!({
                            "currency": "USD",
                            "market_paid": [
                                {"id": "gpt-5.4", "canonical_model": "gpt-5.4", "lane": "market_paid", "wires": ["responses"], "online": true, "input_price_per_m": 2.0, "output_price_per_m": 8.0},
                                {"id": "gemini-2.5-pro", "canonical_model": "gemini-2.5-pro", "lane": "market_paid", "wires": ["gemini"], "online": true}
                            ]
                        }))
                    }),
                )
                .route(
                    "/v1/responses",
                    post(move || {
                        let hits = Arc::clone(&cat_hits_1);
                        async move {
                            hits.fetch_add(1, Ordering::SeqCst);
                            (
                                [("x-cat-lane", "private-self")],
                                Json(json!({
                                    "id": "resp-lane-1",
                                    "output_text": "ok",
                                    "usage": {"input_tokens": 5, "output_tokens": 3}
                                })),
                            )
                        }
                    }),
                )
                .route(
                    "/v1beta/models/*rest",
                    post(move || {
                        let hits = Arc::clone(&cat_hits_2);
                        async move {
                            hits.fetch_add(1, Ordering::SeqCst);
                            Json(json!({"candidates": []}))
                        }
                    }),
                )
                .route(
                    "/market/api/egress/profile",
                    get(move |headers: HeaderMap| {
                        let lk = Arc::clone(&lk1);
                        async move {
                            if let Some(auth) = headers.get("authorization").and_then(|v| v.to_str().ok()) {
                                lk.lock().await.push(auth.to_owned());
                            }
                            StatusCode::UNAUTHORIZED
                        }
                    }),
                );

            let cat_lis = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let cat_origin = format!("http://{}", cat_lis.local_addr().unwrap());
            let cat_srv = tokio::spawn(async move { axum::serve(cat_lis, cat_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            app.set_local_listen_port(19701);
            let router = crate::control::router(app.clone());

            // P1 #6: Global CAT key bound to origin & cleared on gateway change!
            let save_gw1 = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"gateway_url": "http://127.0.0.1:18999", "api_key": "sk-origin-bound-secret"}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(save_gw1.status(), StatusCode::OK);
            // Calling profile for a DIFFERENT gateway_url must NOT send sk-origin-bound-secret!
            let prof_other = router
                .clone()
                .oneshot(
                    Request::get(format!("/api/cat-relay/profile?gateway_url={cat_origin}"))
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(prof_other.status(), StatusCode::OK);
            let prof_json: Value =
                serde_json::from_slice(&to_bytes(prof_other.into_body(), 16384).await.unwrap())
                    .unwrap();
            assert_eq!(prof_json["mode"], "unconfigured");
            assert!(
                leaked_keys.lock().await.is_empty(),
                "resolve_cat_relay_auth must NEVER send global_key to a different origin"
            );
            // Changing gateway_url without supplying a new api_key clears global_key!
            let switch_gw = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"gateway_url": cat_origin}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(switch_gw.status(), StatusCode::OK);
            assert_eq!(
                crate::keychain::get(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF).unwrap(),
                None,
                "changing CAT gateway without new api_key must clear global_key"
            );

            // Bind switches gateway when cat_relay.gateway_url is blank -> clears global_key!
            {
                let mut cfg = app.config.read().await.clone();
                cfg.cat_relay.gateway_url.clear();
                app.save_config(cfg).await.unwrap();
            }
            let key = SigningKey::generate(&mut rand::rngs::OsRng);
            let pub_b64 = B64.encode(key.verifying_key().to_bytes());
            let b1 = Binding {
                gateway_url: "http://127.0.0.1:4100".into(),
                node_id: "node-a".into(),
                node_secret: "sec-a".into(),
                gateway_public_key: pub_b64.clone(),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            };
            *app.binding.write().await = Some(b1);
            let _ = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"api_key": "sk-bound-gw-key"}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                crate::keychain::get(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF).unwrap().as_deref(),
                Some("sk-bound-gw-key")
            );
            let rebind_gw = router
                .clone()
                .oneshot(
                    Request::post("/api/bind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": "http://127.0.0.1:4101",
                                "node_id": "node-b",
                                "node_secret": "sec-b",
                                "gateway_public_key": pub_b64,
                                "currency": "USD"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(rebind_gw.status(), StatusCode::OK);
            assert_eq!(
                crate::keychain::get(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF).unwrap(),
                None,
                "bind switching gateways with blank cat_relay.gateway_url must clear global_key"
            );

            // P1 #5 & P2 X-CAT-Lane: Create enabled CatPlatform conn, verify X-CAT-Lane: private-self updates UseKind, then disable & verify blocked!
            let add_cat = router
                .clone()
                .oneshot(
                    Request::post("/api/connections")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "label": "CAT Disabled Check",
                                "base": cat_origin,
                                "protocol": "cat_platform",
                                "cat_key_mode": "override",
                                "key": "sk-cat-override-1"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(add_cat.status(), StatusCode::OK);
            let cat_json: Value =
                serde_json::from_slice(&to_bytes(add_cat.into_body(), 16384).await.unwrap())
                    .unwrap();
            let cat_id = cat_json["id"].as_str().unwrap().to_owned();
            let cat_resp_pin = cat_json["models"][0]["id"].as_str().unwrap().to_owned();
            let cat_gem_pin = cat_json["models"][1]["id"].as_str().unwrap().to_owned();

            // Enabled call gets X-CAT-Lane: private-self -> recorded as CatBuyerSelfFree even though catalog listed market_paid!
            let lane_ok = router
                .clone()
                .oneshot(
                    Request::post("/v1/responses")
                        .header("authorization", format!("Bearer {}", app.api_token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"model": cat_resp_pin, "input": "hi"}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(lane_ok.status(), StatusCode::OK);
            let _ = to_bytes(lane_ok.into_body(), 8192).await.unwrap();
            tokio::time::sleep(std::time::Duration::from_millis(40)).await;
            assert!(
                app.records
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|r| r.use_kind == Some(crate::state::UseKind::CatBuyerSelfFree)),
                "X-CAT-Lane: private-self must record UseKind::CatBuyerSelfFree"
            );

            // Disable connection -> trial & forward_cat_platform & forward_cat_platform_gemini MUST return 503!
            {
                let mut conns = crate::connections::saved().unwrap();
                let c = conns.iter_mut().find(|c| c.id == cat_id).unwrap();
                c.enabled = false;
                crate::connections::persist(&conns).unwrap();
            }
            let hits_before = cat_hits.load(Ordering::SeqCst);
            let trial_disabled = router
                .clone()
                .oneshot(
                    Request::post("/api/inference/test")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"model": cat_resp_pin, "prompt": "hi"}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(trial_disabled.status(), StatusCode::SERVICE_UNAVAILABLE);
            let trial_gem_disabled = router
                .clone()
                .oneshot(
                    Request::post("/api/inference/test")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"model": cat_gem_pin, "prompt": "hi"}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(trial_gem_disabled.status(), StatusCode::SERVICE_UNAVAILABLE);
            assert_eq!(cat_hits.load(Ordering::SeqCst), hits_before, "disabled CatPlatform must not dispatch upstream");

            // Reject CatPlatform offer in trial_saved_model!
            {
                let mut cfg = app.config.read().await.clone();
                cfg.offers.push(crate::config::Offer {
                    model: "bad-cat-offer".into(),
                    provider: "custom".into(),
                    upstream_model: cat_resp_pin.clone(),
                    input_price_per_m: "1.0".into(),
                    output_price_per_m: "2.0".into(),
                    enabled: true,
                    wire: "responses".into(),
                    use_platform_bid: false,
                    source_kind: "".into(),
                });
                app.save_config(cfg).await.unwrap();
            }
            let trial_cat_offer = crate::control::trial_saved_model(
                app.clone(),
                "bad-cat-offer",
                "hi",
                None,
                false,
            )
            .await;
            assert_eq!(trial_cat_offer.status(), StatusCode::BAD_REQUEST);

            // P1 #10 & P2 .localhost anti-loop & private_bridge_eligible:
            // Build 265 valid models + invalid models (my/, /, |, space, >128 chars, duplicates with models/ prefix) + .localhost subdomain!
            let mut models_many: Vec<String> = vec![
                "my/bad-prefix".into(),
                "bad/slash".into(),
                "bad|pipe".into(),
                "bad space".into(),
                "a".repeat(129),
                "models/gemini-2.5-pro".into(),
                "gemini-2.5-pro".into(),
            ];
            for i in 0..265 {
                models_many.push(format!("model-{i:03}"));
            }
            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "conn-cap",
                        "label": "Many Models",
                        "base": "https://api.example.com/v1/",
                        "protocol": "chat_completions",
                        "models": models_many,
                        "key": "sk-many",
                        "enabled": true,
                        "private_bridge_enabled": true
                    },
                    {
                        "id": "conn-sub-localhost",
                        "label": "Sub Localhost Loop",
                        "base": "http://api.localhost:19701/v1/",
                        "protocol": "responses",
                        "models": ["gpt-5.4"],
                        "key": "sk-sub",
                        "enabled": true,
                        "private_bridge_enabled": false
                    },
                    {
                        "id": "conn-canary-test",
                        "label": "Dedicated Proxy Private",
                        "base": "https://api.example.com/v1/",
                        "protocol": "chat_completions",
                        "models": ["gpt-5.4"],
                        "key": "sk-canary",
                        "enabled": true,
                        "private_bridge_enabled": true,
                        "network_policy": {
                            "mode": "dedicated_proxy",
                            "proxy_url": "http://127.0.0.1:1",
                            "strict_egress_lock": true
                        }
                    }
                ])
                .to_string(),
            )
            .unwrap();

            // .localhost subdomain rejected for private bridge & reflected in GET /api/connections!
            let sub_loop_resp = router
                .clone()
                .oneshot(
                    Request::put("/api/connections/conn-sub-localhost/private-bridge")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"enabled": true}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(sub_loop_resp.status(), StatusCode::BAD_REQUEST);
            let list_resp = router
                .clone()
                .oneshot(
                    Request::get("/api/connections")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            let list_json: Value =
                serde_json::from_slice(&to_bytes(list_resp.into_body(), 65536).await.unwrap())
                    .unwrap();
            let sub_view = list_json["connections"]
                .as_array()
                .unwrap()
                .iter()
                .find(|c| c["id"] == "conn-sub-localhost")
                .unwrap();
            assert_eq!(
                sub_view["private_bridge_eligible"], false,
                "anti-loop ineligible connection must report private_bridge_eligible=false"
            );

            // P1 #10: private_bridge_offers filters invalid names, dedupes models/gemini-2.5-pro, and caps at 256!
            let cfg_now = app.config.read().await.clone();
            let offers = crate::connections::private_bridge_offers(&app, &cfg_now)
                .await
                .unwrap();
            assert_eq!(offers.len(), 256);
            assert!(offers.iter().all(|o| !o.model.starts_with("my/")
                && !o.model.contains('/')
                && !o.model.contains('|')
                && !o.model.contains(' ')
                && o.model.len() <= 128));
            assert_eq!(
                offers
                    .iter()
                    .filter(|o| o.connection_ref == "conn-cap" && o.model == "gemini-2.5-pro")
                    .count(),
                1,
                "models/gemini-2.5-pro and gemini-2.5-pro must deduplicate"
            );
            assert_eq!(crate::gateway::format_private_offer_keys(&offers).len(), 256);

            // P1 #8: private_route runs verify_egress_canary on ChatCompletions with DedicatedProxy -> fails closed with LaneUnusable!
            let canary_pin = crate::connections::find_by_id("conn-canary-test")
                .unwrap()
                .model_id(0);
            let mut canary_payload = asale_client_core::protocol::HttpRequestPayload {
                id: "canary-priv-1".into(),
                task_id: "canary-priv-1".into(),
                quota_sig: "sig".into(),
                model: canary_pin.clone(),
                exp: crate::state::now() + 60,
                budget_tokens: 128,
                stream: false,
                private_self: true,
                private_target: None,
                upstream: asale_client_core::protocol::UpstreamPayload {
                    provider: "custom".into(),
                    method: "POST".into(),
                    url: "https://placeholder.invalid/v1/chat/completions".into(),
                    headers: serde_json::Map::new(),
                    body_b64: B64.encode(
                        json!({"model": "gpt-5.4", "messages": [{"role": "user", "content": "hi"}]})
                            .to_string(),
                    ),
                },
            };
            let canary_target = asale_client_core::protocol::PrivateTarget {
                node_id: "node-b".into(),
                owner_user_id: "42".into(),
                connection_ref: "conn-canary-test".into(),
                offer_id: "po-c".into(),
                offer_revision: 1,
                wire: "chat_completions".into(),
                model: "gpt-5.4".into(),
                upstream_model: canary_pin,
                provider: "custom".into(),
                source_kind: "custom_url".into(),
            };
            let canary_err = crate::connections::private_route(&app, &mut canary_payload, &canary_target)
                .await
                .err()
                .expect("dead dedicated proxy must fail closed via verify_egress_canary in private_route");
            assert!(
                canary_err
                    .downcast_ref::<crate::connections::LaneUnusable>()
                    .is_some(),
                "canary failure in private_route must return LaneUnusable, got: {canary_err:#}"
            );

            // P1 #9: Corrupt connections store causes bind reset_all_private_bridges to fail BEFORE committing new binding!
            crate::keychain::set("node.model_connections", "{corrupt-json").unwrap();
            let bad_rebind = router
                .clone()
                .oneshot(
                    Request::post("/api/bind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": "http://127.0.0.1:4102",
                                "node_id": "node-c",
                                "node_secret": "sec-c",
                                "gateway_public_key": pub_b64,
                                "currency": "USD"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad_rebind.status(), StatusCode::BAD_REQUEST);
            assert_eq!(
                app.binding.read().await.as_ref().unwrap().node_id,
                "node-b",
                "failed private-bridge reset must abort bind BEFORE updating app.binding"
            );

            cat_srv.abort();
        });
    });
}
