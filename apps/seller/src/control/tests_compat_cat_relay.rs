use super::*;

#[test]
fn cat_relay_check_and_profile_fail_closed_immediately_on_503() {
    use futures_util::{SinkExt, StreamExt};
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use tokio::net::TcpListener;

    struct RestoreEnv {
        prev_canary: Option<std::ffi::OsString>,
        prev_disable: Option<std::ffi::OsString>,
    }
    impl Drop for RestoreEnv {
        fn drop(&mut self) {
            match &self.prev_canary {
                Some(v) => std::env::set_var("MODELCAT_CANARY_URL", v),
                None => std::env::remove_var("MODELCAT_CANARY_URL"),
            }
            match &self.prev_disable {
                Some(v) => std::env::set_var("MODELCAT_DISABLE_ANYTLS", v),
                None => std::env::remove_var("MODELCAT_DISABLE_ANYTLS"),
            }
        }
    }

    crate::testenv::with_temp_data_dir("cat-relay-fail-closed-503", || {
        let _env_guard = RestoreEnv {
            prev_canary: std::env::var_os("MODELCAT_CANARY_URL"),
            prev_disable: std::env::var_os("MODELCAT_DISABLE_ANYTLS"),
        };
        std::env::set_var(
            "MODELCAT_CANARY_URL",
            "http://canary.fixture.invalid/cdn-cgi/trace",
        );
        std::env::remove_var("MODELCAT_DISABLE_ANYTLS");

        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let offline = Arc::new(AtomicBool::new(false));
                let profile_hits = Arc::new(AtomicUsize::new(0));
                let tunnel_hits = Arc::new(AtomicUsize::new(0));

                let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
                let gw_addr = listener.local_addr().unwrap();

                let offline_srv = Arc::clone(&offline);
                let profile_hits_srv = Arc::clone(&profile_hits);
                let tunnel_hits_srv = Arc::clone(&tunnel_hits);

                let gw_server = tokio::spawn(async move {
                    use tokio::io::{AsyncReadExt, AsyncWriteExt};
                    use tokio_tungstenite::tungstenite::Message as WsMsg;

                    loop {
                        let Ok((mut stream, _)) = listener.accept().await else {
                            break;
                        };
                        let offline_srv = Arc::clone(&offline_srv);
                        let profile_hits_srv = Arc::clone(&profile_hits_srv);
                        let tunnel_hits_srv = Arc::clone(&tunnel_hits_srv);
                        tokio::spawn(async move {
                            let mut peek_buf = [0u8; 512];
                            let Ok(n) = stream.peek(&mut peek_buf).await else {
                                return;
                            };
                            let head = String::from_utf8_lossy(&peek_buf[..n]);
                            if head.starts_with("GET /market/api/egress/profile") {
                                let mut req_buf = [0u8; 4096];
                                let _ = stream.read(&mut req_buf).await;
                                profile_hits_srv.fetch_add(1, Ordering::SeqCst);
                                let (status_line, body) = if offline_srv.load(Ordering::SeqCst)
                                {
                                    (
                                        "HTTP/1.1 503 Service Unavailable",
                                        r#"{"error":{"code":"egress_node_unavailable","message":"KR node offline"}}"#,
                                    )
                                } else {
                                    (
                                        "HTTP/1.1 200 OK",
                                        r#"{"mode":"wss_relay","fallback_wss_relay":true}"#,
                                    )
                                };
                                let resp = format!(
                                    "{status_line}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                                    body.len(),
                                    body
                                );
                                let _ = stream.write_all(resp.as_bytes()).await;
                                let _ = stream.shutdown().await;
                            } else if head.starts_with("GET /market/relay/tunnel") {
                                tunnel_hits_srv.fetch_add(1, Ordering::SeqCst);
                                let Ok(mut ws) = tokio_tungstenite::accept_async(stream).await
                                else {
                                    return;
                                };
                                let _ = ws.next().await;
                                let trace = "fl=10f1\nip=198.51.100.77\nloc=KR\n";
                                let http_resp = format!(
                                    "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                                    trace.len(),
                                    trace
                                );
                                let _ = ws.send(WsMsg::Binary(http_resp.into_bytes())).await;
                                let _ = ws.send(WsMsg::Close(None)).await;
                            }
                        });
                    }
                });

                let app = App::open_for_mode(false).await.unwrap();
                let gw_url = format!("http://{gw_addr}");
                let save_resp = save_cat_relay_config(
                    State(app.clone()),
                    Json(CatRelayConfigUpdate {
                        gateway_url: Some(gw_url.clone()),
                        api_key: Some("sk-test-relay-key-123456".into()),
                        clear_api_key: false,
                    }),
                )
                .await;
                assert_eq!(save_resp.status(), StatusCode::OK);

                // 1) Initial check succeeds via wss_relay and warms bridge + canary caches.
                let resp1 = cat_relay_check(
                    State(app.clone()),
                    Some(Json(CatRelayCheckInput {
                        region: Some("kr".into()),
                        seat_id: None,
                        gateway_url: None,
                    })),
                )
                .await;
                let body1: Value = serde_json::from_slice(
                    &axum::body::to_bytes(resp1.into_body(), 16384).await.unwrap(),
                )
                .unwrap();
                assert_eq!(body1["ok"], true, "body1={body1}");
                assert_eq!(body1["mode"], "wss_relay");
                assert_eq!(body1["egress_ip"], "198.51.100.77");
                assert_eq!(body1["egress_loc"], "KR");
                assert_eq!(app.cat_relays.active_bridge_count(), 1);
                assert_eq!(profile_hits.load(Ordering::SeqCst), 1);
                assert_eq!(tunnel_hits.load(Ordering::SeqCst), 1);

                // 2) Second immediate check while online still bypasses both 60s profile & 30s canary caches.
                let resp2 = cat_relay_check(
                    State(app.clone()),
                    Some(Json(CatRelayCheckInput {
                        region: Some("kr".into()),
                        seat_id: None,
                        gateway_url: None,
                    })),
                )
                .await;
                let body2: Value = serde_json::from_slice(
                    &axum::body::to_bytes(resp2.into_body(), 16384).await.unwrap(),
                )
                .unwrap();
                assert_eq!(body2["ok"], true, "body2={body2}");
                assert_eq!(profile_hits.load(Ordering::SeqCst), 2);
                assert_eq!(tunnel_hits.load(Ordering::SeqCst), 2);

                // 3) Gateway switches to 503 -> immediate POST /api/cat-relay/check (0s!) fails closed & evicts bridge!
                offline.store(true, Ordering::SeqCst);
                let resp3 = cat_relay_check(
                    State(app.clone()),
                    Some(Json(CatRelayCheckInput {
                        region: Some("kr".into()),
                        seat_id: None,
                        gateway_url: None,
                    })),
                )
                .await;
                let body3: Value = serde_json::from_slice(
                    &axum::body::to_bytes(resp3.into_body(), 16384).await.unwrap(),
                )
                .unwrap();
                assert_eq!(body3["ok"], false, "503 must immediately return ok:false: {body3}");
                assert!(
                    body3["error"]
                        .as_str()
                        .unwrap_or("")
                        .contains("egress_node_unavailable"),
                    "body3={body3}"
                );
                assert_eq!(
                    app.cat_relays.active_bridge_count(),
                    0,
                    "cached bridge must be evicted immediately on 503 check"
                );

                // 4) Re-warm bridge while online, then switch to 503 and call GET /api/cat-relay/profile -> evicts bridge immediately!
                offline.store(false, Ordering::SeqCst);
                let resp4 = cat_relay_check(
                    State(app.clone()),
                    Some(Json(CatRelayCheckInput {
                        region: Some("kr".into()),
                        seat_id: None,
                        gateway_url: None,
                    })),
                )
                .await;
                let body4: Value = serde_json::from_slice(
                    &axum::body::to_bytes(resp4.into_body(), 16384).await.unwrap(),
                )
                .unwrap();
                assert_eq!(body4["ok"], true, "re-warm failed: {body4}");
                assert_eq!(app.cat_relays.active_bridge_count(), 1);

                offline.store(true, Ordering::SeqCst);
                let prof_resp = cat_relay_profile(
                    State(app.clone()),
                    Query(CatRelayProfileQuery {
                        region: Some("kr".into()),
                        ..Default::default()
                    }),
                )
                .await;
                let prof_body: Value = serde_json::from_slice(
                    &axum::body::to_bytes(prof_resp.into_body(), 16384)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(prof_body["ok"], false, "prof_body={prof_body}");
                assert_eq!(prof_body["mode"], "offline");
                assert_eq!(
                    app.cat_relays.active_bridge_count(),
                    0,
                    "GET /api/cat-relay/profile 503 must evict cached bridge immediately"
                );

                app.shutdown_cat_relays();
                gw_server.abort();
            });
    });
}

#[test]
fn cat_relay_profile_and_check_surface_403_seat_forbidden_and_telemetry() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::net::TcpListener;

    crate::testenv::with_temp_data_dir("cat-relay-403-seat-policy", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                // 0 = 200 anytls with telemetry, 1 = 403 suspended_quota, 2 = 401 unauthorized
                let mode_stage = Arc::new(AtomicUsize::new(0));
                let seen_queries = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
                let stage_srv = Arc::clone(&mode_stage);
                let queries_srv = Arc::clone(&seen_queries);

                let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
                let gw_addr = listener.local_addr().unwrap();

                let gw_server = tokio::spawn(async move {
                    let mock = Router::new().route(
                        "/market/api/egress/profile",
                        get(move |uri: Uri| {
                            let stage_srv = Arc::clone(&stage_srv);
                            let queries_srv = Arc::clone(&queries_srv);
                            async move {
                                queries_srv
                                    .lock()
                                    .unwrap()
                                    .push(uri.query().unwrap_or("").to_owned());
                                match stage_srv.load(Ordering::SeqCst) {
                                    0 => (
                                        StatusCode::OK,
                                        Json(json!({
                                            "mode": "anytls",
                                            "seat_id": "es_paid_7",
                                            "node_id": "en_jp_1",
                                            "region": "jp",
                                            "ip_type": "residential",
                                            "tier": "shared",
                                            "node_status": "online",
                                            "quota_bytes": 107_374_182_400_i64,
                                            "bonus_quota_bytes": 10_737_418_240_i64,
                                            "used_bytes": 13_314_398_618_i64,
                                            "bandwidth_mbps": 100,
                                            "expires_at": "2027-01-08T00:00:00Z",
                                            "seat_status": "active",
                                            "provisioned": true,
                                            "anytls": {
                                                "server": "jp.example.net",
                                                "server_port": 8443,
                                                "sni": "jp.example.net",
                                                "username": "seat_paid_7",
                                                "password": "SECRET_SHOULD_NEVER_LEAK",
                                                "insecure": false
                                            },
                                            "fallback_wss_relay": false
                                        })),
                                    ),
                                    1 => (
                                        StatusCode::FORBIDDEN,
                                        Json(json!({
                                            "error": "流量已用尽，请购买加油包或等待下月重置",
                                            "code": "suspended_quota"
                                        })),
                                    ),
                                    _ => (
                                        StatusCode::UNAUTHORIZED,
                                        Json(json!({
                                            "error": {
                                                "code": "unauthorized",
                                                "message": "invalid api key"
                                            }
                                        })),
                                    ),
                                }
                            }
                        }),
                    );
                    axum::serve(listener, mock).await.unwrap();
                });

                let app = App::open_for_mode(false).await.unwrap();
                let gw_url = format!("http://{gw_addr}");
                let save_resp = save_cat_relay_config(
                    State(app.clone()),
                    Json(CatRelayConfigUpdate {
                        gateway_url: Some(gw_url.clone()),
                        api_key: Some("sk-test-seat-policy-123456".into()),
                        clear_api_key: false,
                    }),
                )
                .await;
                assert_eq!(save_resp.status(), StatusCode::OK);

                // 1) Profile 200 passes through telemetry fields & forwards ?seat_id= without leaking password.
                let prof_ok = cat_relay_profile(
                    State(app.clone()),
                    Query(CatRelayProfileQuery {
                        region: Some("jp".into()),
                        seat_id: Some("es_paid_7".into()),
                        ..Default::default()
                    }),
                )
                .await;
                let prof_ok_bytes = axum::body::to_bytes(prof_ok.into_body(), 16384)
                    .await
                    .unwrap();
                let prof_ok_text = String::from_utf8_lossy(&prof_ok_bytes);
                assert!(!prof_ok_text.contains("SECRET_SHOULD_NEVER_LEAK"));
                let prof_ok_json: Value = serde_json::from_slice(&prof_ok_bytes).unwrap();
                assert_eq!(prof_ok_json["ok"], true);
                assert_eq!(prof_ok_json["mode"], "anytls");
                assert_eq!(prof_ok_json["tier"], "shared");
                assert_eq!(prof_ok_json["quota_bytes"], 107_374_182_400_i64);
                assert_eq!(prof_ok_json["bonus_quota_bytes"], 10_737_418_240_i64);
                assert_eq!(prof_ok_json["used_bytes"], 13_314_398_618_i64);
                assert_eq!(prof_ok_json["bandwidth_mbps"], 100);
                assert_eq!(prof_ok_json["expires_at"], "2027-01-08T00:00:00Z");
                assert_eq!(prof_ok_json["seat_status"], "active");
                assert_eq!(prof_ok_json["provisioned"], true);
                assert_eq!(
                    seen_queries.lock().unwrap().last().map(String::as_str),
                    Some("region=jp&seat_id=es_paid_7")
                );

                // Warm a WSS bridge to prove region-scoped 403 evicts cached bridges immediately
                // while seat_id-scoped 403 does not disconnect unrelated healthy bridges!
                let _ = app
                    .cat_relays
                    .ensure_wss_proxy(&gw_url, "sk-test-seat-policy-123456", Some("jp"), None)
                    .await
                    .unwrap();
                assert_eq!(app.cat_relays.active_bridge_count(), 1);

                // 2a) seat_id-scoped 403 returns mode="suspended" without evicting unrelated region bridge.
                mode_stage.store(1, Ordering::SeqCst);
                let prof_403_seat = cat_relay_profile(
                    State(app.clone()),
                    Query(CatRelayProfileQuery {
                        region: Some("jp".into()),
                        seat_id: Some("es_paid_7".into()),
                        ..Default::default()
                    }),
                )
                .await;
                let prof_403_seat_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(prof_403_seat.into_body(), 16384)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(prof_403_seat_json["ok"], false);
                assert_eq!(prof_403_seat_json["mode"], "suspended");
                assert_eq!(prof_403_seat_json["error_code"], "suspended_quota");
                assert_eq!(
                    prof_403_seat_json["error"],
                    "流量已用尽，请购买加油包或等待下月重置"
                );
                assert_eq!(app.cat_relays.active_bridge_count(), 1);

                // 2b) region-scoped 403 on GET /api/cat-relay/profile evicts cached region bridge immediately.
                let prof_403 = cat_relay_profile(
                    State(app.clone()),
                    Query(CatRelayProfileQuery {
                        region: Some("jp".into()),
                        ..Default::default()
                    }),
                )
                .await;
                let prof_403_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(prof_403.into_body(), 16384)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(prof_403_json["ok"], false);
                assert_eq!(prof_403_json["mode"], "suspended");
                assert_eq!(prof_403_json["error_code"], "suspended_quota");
                assert_eq!(
                    prof_403_json["error"],
                    "流量已用尽，请购买加油包或等待下月重置"
                );
                assert_eq!(app.cat_relays.active_bridge_count(), 0);

                // 3) 403 on POST /api/cat-relay/check -> mode="suspended", exact Chinese message, forwards seat_id.
                let chk_403 = cat_relay_check(
                    State(app.clone()),
                    Some(Json(CatRelayCheckInput {
                        region: Some("jp".into()),
                        seat_id: Some("es_paid_7".into()),
                        gateway_url: None,
                    })),
                )
                .await;
                let chk_403_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(chk_403.into_body(), 16384)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(chk_403_json["ok"], false);
                assert_eq!(chk_403_json["mode"], "suspended");
                assert_eq!(chk_403_json["error_code"], "suspended_quota");
                assert_eq!(
                    chk_403_json["error"],
                    "流量已用尽，请购买加油包或等待下月重置"
                );
                assert_eq!(app.cat_relays.active_bridge_count(), 0);

                // 4) 401 on GET /api/cat-relay/profile -> mode="error" with API key auth guidance.
                mode_stage.store(2, Ordering::SeqCst);
                let prof_401 = cat_relay_profile(
                    State(app.clone()),
                    Query(CatRelayProfileQuery {
                        region: Some("jp".into()),
                        ..Default::default()
                    }),
                )
                .await;
                let prof_401_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(prof_401.into_body(), 16384)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(prof_401_json["ok"], false);
                assert_eq!(prof_401_json["mode"], "error");
                assert!(
                    prof_401_json["error"]
                        .as_str()
                        .unwrap_or("")
                        .contains("API Key"),
                    "401 should guide user to check API Key: {prof_401_json}"
                );

                app.shutdown_cat_relays();
                gw_server.abort();
            });
    });
}

#[test]
fn cat_relay_profile_fresh_bypasses_cache_and_returns_live_traffic_updates() {
    use axum::routing::get as axum_get;
    use std::sync::atomic::{AtomicU64, Ordering};

    crate::testenv::with_temp_data_dir("modelcat-cat-relay-profile-fresh", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let used_counter = Arc::new(AtomicU64::new(128_849_019)); // ~0.12 GiB
                let seen_cache_headers = Arc::new(std::sync::Mutex::new(Vec::<Option<String>>::new()));
                let used_c = Arc::clone(&used_counter);
                let seen_h = Arc::clone(&seen_cache_headers);

                let gw_app = Router::new().route(
                    "/market/api/egress/profile",
                    axum_get(move |headers: axum::http::HeaderMap| {
                        let used_c = Arc::clone(&used_c);
                        let seen_h = Arc::clone(&seen_h);
                        async move {
                            let cc = headers
                                .get(axum::http::header::CACHE_CONTROL)
                                .and_then(|v| v.to_str().ok())
                                .map(str::to_owned);
                            seen_h.lock().unwrap().push(cc);
                            let used = used_c.load(Ordering::SeqCst);
                            (
                                StatusCode::OK,
                                Json(json!({
                                    "mode": "anytls",
                                    "seat_id": "es_live_1",
                                    "node_id": "en_live_1",
                                    "region": "jp",
                                    "ip_type": "isp",
                                    "tier": "shared",
                                    "node_status": "online",
                                    "quota_bytes": 107_374_182_400_i64,
                                    "bonus_quota_bytes": 0_i64,
                                    "used_bytes": used,
                                    "bandwidth_mbps": 100,
                                    "expires_at": "2027-01-09T00:00:00Z",
                                    "seat_status": "active",
                                    "provisioned": true,
                                    "anytls": {
                                        "server": "jp.example.net",
                                        "server_port": 8443,
                                        "sni": "jp.example.net",
                                        "username": "u_live",
                                        "password": "SECRET_LIVE_NEVER_LEAK",
                                        "insecure": false
                                    },
                                    "rules": { "ai_processes": [], "ai_domains": [] },
                                    "fallback_wss_relay": false
                                })),
                            )
                        }
                    }),
                );
                let gw_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let gw_addr = gw_listener.local_addr().unwrap();
                let gw_url = format!("http://{gw_addr}");
                let gw_server = tokio::spawn(async move {
                    let _ = axum::serve(gw_listener, gw_app).await;
                });

                let app = App::open_for_mode(false).await.unwrap();
                {
                    let mut cfg = app.config.write().await;
                    cfg.cat_relay.gateway_url = gw_url.clone();
                }
                keychain::set(
                    crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF,
                    "sk-test-live-traffic-123456",
                )
                .unwrap();

                // First poll without fresh -> returns Cache-Control: no-store to client and initial used_bytes.
                let resp1 = cat_relay_profile(
                    State(app.clone()),
                    Query(CatRelayProfileQuery::default()),
                )
                .await;
                assert_eq!(
                    resp1
                        .headers()
                        .get(axum::http::header::CACHE_CONTROL)
                        .and_then(|v| v.to_str().ok()),
                    Some("no-store")
                );
                let body1: Value = serde_json::from_slice(
                    &axum::body::to_bytes(resp1.into_body(), 16384).await.unwrap(),
                )
                .unwrap();
                assert_eq!(body1["used_bytes"], 128_849_019);
                assert_eq!(body1["quota_bytes"], 107_374_182_400_i64);
                assert_eq!(body1["bandwidth_mbps"], 100);
                assert_eq!(body1["expires_at"], "2027-01-09T00:00:00Z");

                // Second poll with fresh=true -> forwards Cache-Control: no-cache upstream & pulls updated used_bytes.
                used_counter.store(13_314_398_618, Ordering::SeqCst); // ~12.4 GiB
                let resp2 = cat_relay_profile(
                    State(app.clone()),
                    Query(CatRelayProfileQuery {
                        fresh: Some("true".into()),
                        ..Default::default()
                    }),
                )
                .await;
                assert_eq!(
                    resp2
                        .headers()
                        .get(axum::http::header::CACHE_CONTROL)
                        .and_then(|v| v.to_str().ok()),
                    Some("no-store")
                );
                let body2: Value = serde_json::from_slice(
                    &axum::body::to_bytes(resp2.into_body(), 16384).await.unwrap(),
                )
                .unwrap();
                assert_eq!(body2["used_bytes"], 13_314_398_618_i64);
                assert_eq!(body2["bonus_quota_bytes"], 0);

                let headers_log = seen_cache_headers.lock().unwrap().clone();
                assert_eq!(headers_log.len(), 2);
                assert_eq!(headers_log[0], None);
                assert_eq!(headers_log[1].as_deref(), Some("no-cache"));

                app.shutdown_cat_relays();
                gw_server.abort();
            });
    });
}

#[test]
fn update_routes_enforce_auth_and_single_flight_conflict() {
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("modelcat-update-http", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let router = router(Arc::clone(&app));

                // Unauthenticated GET /api/update/check -> 401
                let unauth = router
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/api/update/check")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

                // Invalid JSON body -> 400 Bad Request
                let bad_json = router
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/update/apply")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from("{not-json"))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(bad_json.status(), StatusCode::BAD_REQUEST);

                // Concurrent POST /api/update/apply while lock held -> 409 Conflict
                let _guard = app.updater.try_begin_apply().unwrap();
                let conflict = router
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/update/apply")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(conflict.status(), StatusCode::CONFLICT);
                let body: Value = serde_json::from_slice(
                    &axum::body::to_bytes(conflict.into_body(), 4096)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(body["error"], "正在下载并安装更新，请稍候");
            });
    });
}

#[test]
fn save_cat_relay_config_auto_provisions_single_default_cat_platform_connection() {
    use axum::routing::get;
    use axum::Router;

    crate::testenv::with_temp_data_dir("cat-relay-auto-provision", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let gw_router = Router::new().route(
                    "/market/api/buyer/models",
                    get(|| async {
                        Json(json!({
                            "currency": "USD",
                            "models": [
                                {
                                    "route_id": "market:gpt-5.4:responses",
                                    "model": "gpt-5.4",
                                    "invoke_model": "gpt-5.4",
                                    "wire": "responses",
                                    "source": "market_paid",
                                    "online": true,
                                    "available": true,
                                    "ask_input_micros_per_m": 2_000_000,
                                    "ask_output_micros_per_m": 8_000_000
                                }
                            ]
                        }))
                    }),
                );
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let gw_url = format!("http://{}", listener.local_addr().unwrap());
                let gw_server = tokio::spawn(async move {
                    let _ = axum::serve(listener, gw_router).await;
                });

                let app = App::open_for_mode(false).await.unwrap();
                assert!(
                    connections::saved().unwrap().is_empty(),
                    "expected 0 connections initially"
                );

                // 1) Saving a new global CAT API Key when 0 cat_platform connections exist auto-creates 1 default connection.
                let resp1 = save_cat_relay_config(
                    State(app.clone()),
                    Json(CatRelayConfigUpdate {
                        gateway_url: Some(gw_url.clone()),
                        api_key: Some("sk-auto-provision-test-1".into()),
                        clear_api_key: false,
                    }),
                )
                .await;
                assert_eq!(resp1.status(), StatusCode::OK);

                let saved_after_1 = connections::saved().unwrap();
                let cat_conns_1: Vec<_> = saved_after_1
                    .iter()
                    .filter(|c| c.protocol == connections::Protocol::CatPlatform)
                    .collect();
                assert_eq!(
                    cat_conns_1.len(),
                    1,
                    "saving global CAT key must auto-create exactly 1 CAT 平台 connection"
                );
                assert_eq!(cat_conns_1[0].label, "CAT 平台");
                assert_eq!(cat_conns_1[0].base, gw_url);
                assert_eq!(cat_conns_1[0].cat_key_mode, connections::CatKeyMode::Global);
                assert!(cat_conns_1[0].enabled);
                let first_id = cat_conns_1[0].id.clone();

                // Best-effort background refresh populates models shortly after.
                for _ in 0..20 {
                    let current = connections::find_by_id(&first_id).unwrap();
                    if !current.cat_models.is_empty() {
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(25)).await;
                }
                let refreshed = connections::find_by_id(&first_id).unwrap();
                assert_eq!(
                    refreshed.models,
                    vec!["gpt-5.4".to_owned()],
                    "background refresh should populate discovered CAT models"
                );

                // 2) Saving again (rotating key) MUST NOT create duplicates.
                let resp2 = save_cat_relay_config(
                    State(app.clone()),
                    Json(CatRelayConfigUpdate {
                        gateway_url: Some(gw_url.clone()),
                        api_key: Some("sk-auto-provision-test-2".into()),
                        clear_api_key: false,
                    }),
                )
                .await;
                assert_eq!(resp2.status(), StatusCode::OK);
                let cat_conns_2: Vec<_> = connections::saved()
                    .unwrap()
                    .into_iter()
                    .filter(|c| c.protocol == connections::Protocol::CatPlatform)
                    .collect();
                assert_eq!(cat_conns_2.len(), 1, "re-saving global key must NOT duplicate CAT 平台");
                assert_eq!(cat_conns_2[0].id, first_id);

                // 3) If user removes the CAT connection and saves unrelated settings without api_key, do NOT recreate it.
                connections::persist(&[]).unwrap();
                let resp3 = save_cat_relay_config(
                    State(app.clone()),
                    Json(CatRelayConfigUpdate {
                        gateway_url: Some(gw_url.clone()),
                        api_key: None,
                        clear_api_key: false,
                    }),
                )
                .await;
                assert_eq!(resp3.status(), StatusCode::OK);
                assert!(
                    connections::saved().unwrap().is_empty(),
                    "saving without api_key must NOT recreate a manually deleted CAT 平台 connection"
                );

                // 4) Even if the gateway is unreachable, saving a new key STILL succeeds and persists the default CAT connection!
                gw_server.abort();
                let unreachable_gw = "http://127.0.0.1:1";
                let resp4 = save_cat_relay_config(
                    State(app.clone()),
                    Json(CatRelayConfigUpdate {
                        gateway_url: Some(unreachable_gw.into()),
                        api_key: Some("sk-auto-provision-offline".into()),
                        clear_api_key: false,
                    }),
                )
                .await;
                assert_eq!(resp4.status(), StatusCode::OK);
                let cat_conns_4: Vec<_> = connections::saved()
                    .unwrap()
                    .into_iter()
                    .filter(|c| c.protocol == connections::Protocol::CatPlatform)
                    .collect();
                assert_eq!(cat_conns_4.len(), 1);
                assert_eq!(cat_conns_4[0].label, "CAT 平台");
                assert_eq!(cat_conns_4[0].base, unreachable_gw);
                assert_eq!(cat_conns_4[0].cat_key_mode, connections::CatKeyMode::Global);
            });
    });
}

