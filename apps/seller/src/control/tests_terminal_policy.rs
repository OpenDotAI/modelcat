use super::*;

#[test]
fn classify_egress_proxy_errors_covers_seat_policies_and_offline() {
    use crate::cat_relay::EnsureProxyError;

    assert_eq!(
        classify_egress_proxy_error(&EnsureProxyError::SeatForbidden {
            code: Some("suspended_quota".into()),
            message: "流量已用尽，请购买加油包或等待续期".into(),
        }),
        TerminalProxyFailureReason::QuotaExhausted
    );
    assert_eq!(
        classify_egress_proxy_error(&EnsureProxyError::SeatForbidden {
            code: Some("quota_exhausted".into()),
            message: "quota exceeded".into(),
        }),
        TerminalProxyFailureReason::QuotaExhausted
    );
    assert_eq!(
        classify_egress_proxy_error(&EnsureProxyError::SeatForbidden {
            code: Some("expired".into()),
            message: "固定出口已到期".into(),
        }),
        TerminalProxyFailureReason::SeatExpired
    );
    assert_eq!(
        classify_egress_proxy_error(&EnsureProxyError::SeatForbidden {
            code: Some("grace".into()),
            message: "固定出口宽限期已过".into(),
        }),
        TerminalProxyFailureReason::SeatExpired
    );
    assert_eq!(
        classify_egress_proxy_error(&EnsureProxyError::SeatForbidden {
            code: Some("no_seat".into()),
            message: "当前账号尚未开通固定出口".into(),
        }),
        TerminalProxyFailureReason::SeatSuspended
    );
    assert_eq!(
        classify_egress_proxy_error(&EnsureProxyError::SeatForbidden {
            code: Some("seat_required".into()),
            message: "seat required".into(),
        }),
        TerminalProxyFailureReason::SeatSuspended
    );
    assert_eq!(
        classify_egress_proxy_error(&EnsureProxyError::NodeUnavailable {
            code: "egress_node_unavailable".into(),
            message: "node offline".into(),
        }),
        TerminalProxyFailureReason::NodeOffline
    );
    assert_eq!(
        classify_egress_proxy_error(&EnsureProxyError::AuthFailed {
            status: 401,
            message: "invalid api key".into(),
        }),
        TerminalProxyFailureReason::ProxyError
    );
}

#[test]
fn terminal_sessions_create_and_proxy_status_report_structured_egress_reasons() {
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("terminal-proxy-structured-reasons", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let r = router(Arc::clone(&app));

                // 1) Unconfigured proxy launch returns structured code + egress_reason="unconfigured"
                let uncfg_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/sessions")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "tool": "shell",
                                    "proxy_enabled": true
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(uncfg_resp.status(), StatusCode::BAD_REQUEST);
                let uncfg_val: Value = serde_json::from_slice(
                    &axum::body::to_bytes(uncfg_resp.into_body(), 8192)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(uncfg_val["code"], "proxy_unavailable");
                assert_eq!(uncfg_val["egress_reason"], "unconfigured");

                let status_uncfg = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/api/terminal/proxy-status")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(status_uncfg.status(), StatusCode::OK);
                let status_uncfg_val: Value = serde_json::from_slice(
                    &axum::body::to_bytes(status_uncfg.into_body(), 8192)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(status_uncfg_val["available"], false);
                assert_eq!(status_uncfg_val["running"], false);
                assert_eq!(status_uncfg_val["egress_reason"], "unconfigured");

                // 2) Mock CAT gateway returning 403 suspended_quota:
                let mock_gw = Router::new().route(
                    "/market/api/egress/profile",
                    axum::routing::get(|| async {
                        (
                            StatusCode::FORBIDDEN,
                            Json(json!({
                                "error": "流量已用尽，请购买加油包或等待续期",
                                "code": "suspended_quota"
                            })),
                        )
                    }),
                );
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let gw_addr = listener.local_addr().unwrap();
                let gw_url = format!("http://{gw_addr}");
                let gw_srv = tokio::spawn(async move {
                    let _ = axum::serve(listener, mock_gw).await;
                });

                let save_resp = save_cat_relay_config(
                    State(Arc::clone(&app)),
                    Json(CatRelayConfigUpdate {
                        gateway_url: Some(gw_url.clone()),
                        api_key: Some("sk-test-quota-exhausted".into()),
                        clear_api_key: false,
                    }),
                )
                .await;
                assert_eq!(save_resp.status(), StatusCode::OK);

                // Configured but cold (not yet started): available=true, running=false.
                let status_cold = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/api/terminal/proxy-status")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(status_cold.status(), StatusCode::OK);
                let status_cold_val: Value = serde_json::from_slice(
                    &axum::body::to_bytes(status_cold.into_body(), 8192)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(status_cold_val["available"], true);
                assert_eq!(status_cold_val["running"], false);

                let quota_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/sessions")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "tool": "shell",
                                    "proxy_enabled": true
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(quota_resp.status(), StatusCode::BAD_REQUEST);
                let quota_val: Value = serde_json::from_slice(
                    &axum::body::to_bytes(quota_resp.into_body(), 8192)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(quota_val["code"], "proxy_unavailable");
                assert_eq!(quota_val["egress_reason"], "quota_exhausted");
                assert!(
                    quota_val["error"]
                        .as_str()
                        .unwrap_or("")
                        .contains("流量已用尽"),
                    "should preserve CAT's exact error copy: {quota_val}"
                );

                // 3) /api/terminal/proxy-status reflects the recorded policy block!
                let status_blocked = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/api/terminal/proxy-status")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(status_blocked.status(), StatusCode::OK);
                let status_blocked_val: Value = serde_json::from_slice(
                    &axum::body::to_bytes(status_blocked.into_body(), 8192)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(status_blocked_val["available"], false);
                assert_eq!(status_blocked_val["running"], false);
                assert_eq!(status_blocked_val["egress_reason"], "quota_exhausted");

                app.shutdown_cat_relays();
                gw_srv.abort();
            });
    });
}

#[test]
fn connections_set_enabled_toggles_persists_and_returns_404_for_missing() {
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("connections-set-enabled", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let r = router(Arc::clone(&app));

                let conn_id = "conn-toggle-test".to_string();
                let sample: connections::Connection = serde_json::from_value(json!({
                    "id": conn_id,
                    "label": "测试来源",
                    "base": "https://api.example.com/v1",
                    "protocol": "chat_completions",
                    "models": ["gpt-5.4"],
                    "key": "sk-test-toggle",
                    "enabled": true,
                    "private_bridge_enabled": true
                }))
                .unwrap();
                connections::persist(&[sample]).unwrap();

                // 1) Pause connection
                let pause_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("PUT")
                            .uri(format!("/api/connections/{conn_id}/enabled"))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({ "enabled": false }).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(pause_resp.status(), StatusCode::OK);
                let pause_val: Value = serde_json::from_slice(
                    &axum::body::to_bytes(pause_resp.into_body(), 16_384)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(pause_val["id"], conn_id);
                assert_eq!(pause_val["enabled"], false);
                let saved_after_pause = connections::saved().unwrap();
                assert_eq!(saved_after_pause.len(), 1);
                assert!(!saved_after_pause[0].enabled);

                // 2) Resume connection
                let resume_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("PUT")
                            .uri(format!("/api/connections/{conn_id}/enabled"))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({ "enabled": true }).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resume_resp.status(), StatusCode::OK);
                let resume_val: Value = serde_json::from_slice(
                    &axum::body::to_bytes(resume_resp.into_body(), 16_384)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(resume_val["enabled"], true);
                let saved_after_resume = connections::saved().unwrap();
                assert!(saved_after_resume[0].enabled);

                // 3) Unknown ID returns 404
                let missing_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("PUT")
                            .uri("/api/connections/does-not-exist/enabled")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({ "enabled": false }).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(missing_resp.status(), StatusCode::NOT_FOUND);
                let missing_val: Value = serde_json::from_slice(
                    &axum::body::to_bytes(missing_resp.into_body(), 4096)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(missing_val["error"]["message"], "未找到该来源");
            });
    });
}


#[test]
fn prune_clipboard_images_enforces_age_count_and_size_caps() {
    let dir = std::env::temp_dir().join(format!(
        "modelcat-clipboard-prune-{}",
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&dir).unwrap();

    let now = std::time::SystemTime::now();
    // Create 5 paste files and 1 stale tmp file + 1 unrelated file.
    for (name, size) in [
        ("paste-20261201-000001-aa0001.png", 100usize),
        ("paste-20261201-000002-aa0002.png", 100),
        ("paste-20261201-000003-aa0003.png", 100),
        ("paste-20261201-000004-aa0004.png", 100),
        ("paste-20261201-000005-aa0005.png", 100),
        (".tmp-paste-stale.png", 50),
        ("unrelated.txt", 30),
    ] {
        std::fs::write(dir.join(name), vec![b'x'; size]).unwrap();
    }

    // Enforce max 3 files & max 250 bytes -> keeps 2 newest paste files (total 200 <= 250) + unrelated.txt.
    // Using max_age = 0s with future `now` expires stale `.tmp-paste-stale.png` when keep_name is not it.
    prune_clipboard_images_dir_with_limits(
        &dir,
        Some("paste-20261201-000005-aa0005.png"),
        now + std::time::Duration::from_secs(60),
        std::time::Duration::from_secs(3600),
        3,
        250,
    );
    assert!(dir.join("paste-20261201-000005-aa0005.png").exists());
    assert!(dir.join("paste-20261201-000004-aa0004.png").exists());
    assert!(!dir.join("paste-20261201-000001-aa0001.png").exists());
    assert!(!dir.join("paste-20261201-000002-aa0002.png").exists());
    assert!(!dir.join("paste-20261201-000003-aa0003.png").exists());
    assert!(dir.join("unrelated.txt").exists());

    // Age expiry prunes old paste-* and .tmp-* older than max_age, while preserving keep_name.
    prune_clipboard_images_dir_with_limits(
        &dir,
        Some("paste-20261201-000005-aa0005.png"),
        now + std::time::Duration::from_secs(8 * 24 * 3600),
        CLIPBOARD_IMAGE_MAX_AGE,
        64,
        256 * 1024 * 1024,
    );
    assert!(dir.join("paste-20261201-000005-aa0005.png").exists());
    assert!(!dir.join("paste-20261201-000004-aa0004.png").exists());
    assert!(!dir.join(".tmp-paste-stale.png").exists());
    assert!(dir.join("unrelated.txt").exists());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn resolve_launcher_target_preserves_explicit_scopes_and_prevents_local_nova_hijack() {
    use axum::{
        body::{to_bytes, Body},
        http::{Request, StatusCode, Uri},
        routing::post,
        Router,
    };
    use std::sync::Mutex;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("explicit-scope-no-nova-hijack", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let nova_hits: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
            let cat_hits: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
            let nova_srv = Arc::clone(&nova_hits);
            let cat_srv = Arc::clone(&cat_hits);

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let mock = Router::new().fallback(post(move |uri: Uri, body: axum::body::Bytes| {
                let nova_hits = Arc::clone(&nova_srv);
                let cat_hits = Arc::clone(&cat_srv);
                async move {
                    let path = uri.path().to_owned();
                    if path.starts_with("/v1internal") {
                        let parsed: serde_json::Value =
                            serde_json::from_slice(&body).unwrap_or_default();
                        nova_hits.lock().unwrap().push(
                            parsed["model"].as_str().unwrap_or_default().to_owned(),
                        );
                        return (
                            StatusCode::BAD_REQUEST,
                            [("content-type", "application/json")],
                            r#"{"error":{"code":400,"message":"User location is not supported"}}"#,
                        )
                            .into_response();
                    }
                    cat_hits.lock().unwrap().push(path);
                    (
                        StatusCode::OK,
                        [("content-type", "text/event-stream")],
                        "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"cat-my-neon-ok\"}]}}]}\n\n",
                    )
                        .into_response()
                }
            }));
            let server =
                tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            app.set_antigravity_endpoints(Some(crate::state::AntigravityEndpoints {
                authorize_url: format!("http://{addr}/auth"),
                token_url: format!("http://{addr}/token"),
                control_base: format!("http://{addr}/v1internal"),
                inference_base: format!("http://{addr}/v1internal"),
            }))
            .await;

            let now_ts = chrono::Utc::now().timestamp();
            let nova_conn: connections::Connection = serde_json::from_value(json!({
                "id": "acct-nova",
                "label": "nova",
                "base": format!("http://{addr}/v1internal"),
                "protocol": "antigravity",
                "models": ["gemini-4-neon-medium", "gemini-4-neon-high"],
                "key": "nova-access",
                "antigravity": {
                    "refresh_token": "rt-nova",
                    "expires_at": now_ts + 3600,
                    "email": "nova@example.com",
                    "project": "proj-nova",
                    "project_resolved_at": now_ts,
                    "models_cached_at": now_ts
                },
                "network_policy": {
                    "mode": "direct",
                    "strict_egress_lock": true
                },
                "enabled": true
            }))
            .unwrap();
            let cat_single: connections::Connection = serde_json::from_value(json!({
                "id": "acct-cat-main",
                "label": "CAT Alpha",
                "base": format!("http://{addr}"),
                "protocol": "cat_platform",
                "cat_key_mode": "override",
                "key": "",
                "models": [],
                "cat_models": [
                    {
                        "route_id": "self-neon",
                        "model": "gemini-4-neon",
                        "invoke_model": "my/gemini-4-neon",
                        "wire": "gemini",
                        "source": "self_free",
                        "online": true,
                        "available": true
                    },
                    {
                        "route_id": "paid-neon",
                        "model": "gemini-4-neon",
                        "invoke_model": "gemini-4-neon",
                        "wire": "gemini",
                        "source": "market_paid",
                        "online": true,
                        "available": true
                    }
                ],
                "enabled": true
            }))
            .unwrap();
            crate::keychain::set(
                &connections::cat_platform_key_ref("acct-cat-main"),
                "sk-cat-alpha",
            )
            .unwrap();
            connections::persist(&[nova_conn.clone(), cat_single.clone()]).unwrap();

            // 1) Direct unit checks on `resolve_launcher_target` with `cross_pool_auto = true`:
            let my_target = resolve_launcher_target(
                "http://127.0.0.1:19701",
                Some("my/gemini-4-neon"),
                "gemini",
                true,
            );
            assert_eq!(my_target.base_url, "http://127.0.0.1:19701/r/my");
            assert_eq!(my_target.model.as_deref(), Some("gemini-4-neon"));
            assert!(!my_target.auto_split_scope);

            let cat_target = resolve_launcher_target(
                "http://127.0.0.1:19701",
                Some("cat/gemini-4-neon"),
                "gemini",
                true,
            );
            assert_eq!(cat_target.base_url, "http://127.0.0.1:19701/r/cat");
            assert_eq!(cat_target.model.as_deref(), Some("gemini-4-neon"));

            let pin_target = resolve_launcher_target(
                "http://127.0.0.1:19701",
                Some("pin/nova/gemini-4-neon-medium"),
                "gemini",
                true,
            );
            assert_eq!(pin_target.base_url, "http://127.0.0.1:19701/r/pin/nova");
            assert_eq!(pin_target.model.as_deref(), Some("gemini-4-neon-medium"));

            // Unsaved/deleted explicit scope fails closed on its locked scope (NEVER `/r/auto`).
            let missing_my = resolve_launcher_target(
                "http://127.0.0.1:19701",
                Some("my/deleted-model"),
                "gemini",
                true,
            );
            assert_eq!(missing_my.base_url, "http://127.0.0.1:19701");
            assert_eq!(missing_my.model.as_deref(), Some("my/deleted-model"));
            assert!(missing_my.auto_split_scope);

            // Auto (`None`) and bare unscoped models STILL emit `/r/auto`.
            let auto_none = resolve_launcher_target(
                "http://127.0.0.1:19701",
                None,
                "gemini",
                true,
            );
            assert_eq!(auto_none.base_url, "http://127.0.0.1:19701/r/auto");
            assert_eq!(auto_none.model, None);

            let auto_bare = resolve_launcher_target(
                "http://127.0.0.1:19701",
                Some("gemini-4-neon"),
                "gemini",
                true,
            );
            assert_eq!(auto_bare.base_url, "http://127.0.0.1:19701/r/auto");
            assert_eq!(auto_bare.model.as_deref(), Some("gemini-4-neon"));

            // 2) End-to-end router test: launcher preview -> emitted base_url -> actual Gemini request.
            //    With BOTH local `nova` (geo-blocked HTTP 400) AND CAT `my/gemini-4-neon`,
            //    launching with `my/gemini-4-neon` MUST hit CAT `/r/my` and NEVER touch `nova`!
            let router = crate::control::router(app.clone());
            let project_dir = std::env::temp_dir().to_string_lossy().into_owned();
            let preview_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/launcher/agy/preview")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("host", "127.0.0.1:19701")
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "project_dir": project_dir,
                                "model": "my/gemini-4-neon",
                                "cross_pool_auto": true
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(preview_resp.status(), StatusCode::OK);
            let preview_bytes = to_bytes(preview_resp.into_body(), 1 << 20).await.unwrap();
            let plan: crate::agy_launcher::AgyLaunchPlan =
                serde_json::from_slice(&preview_bytes).unwrap();
            assert_eq!(plan.base_url, "http://127.0.0.1:19701/r/my");
            assert_eq!(
                plan.env.get("GOOGLE_GEMINI_BASE_URL").map(String::as_str),
                Some("http://127.0.0.1:19701/r/my")
            );

            let scope_path = plan
                .base_url
                .strip_prefix("http://127.0.0.1:19701")
                .expect("expected loopback base_url");
            let infer_resp = router
                .clone()
                .oneshot(
                    Request::post(format!(
                        "{scope_path}/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse"
                    ))
                    .header("x-goog-api-key", &app.api_token)
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "contents": [{"role": "user", "parts": [{"text": "hello"}]}]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(infer_resp.status(), StatusCode::OK);
            let infer_body = to_bytes(infer_resp.into_body(), 1 << 20).await.unwrap();
            assert!(
                String::from_utf8_lossy(&infer_body).contains("cat-my-neon-ok"),
                "expected CAT my/* response, got: {}",
                String::from_utf8_lossy(&infer_body)
            );
            assert!(
                nova_hits.lock().unwrap().is_empty(),
                "explicit my/gemini-4-neon MUST NOT hit local nova, saw: {:?}",
                nova_hits.lock().unwrap()
            );
            assert_eq!(cat_hits.lock().unwrap().len(), 1);

            // 3) Disambiguated multi-CAT `cat/<slug>/my/...` and `cat/<slug>/...` scopes also stay locked.
            let cat_second: connections::Connection = serde_json::from_value(json!({
                "id": "acct-cat-beta",
                "label": "CAT Beta",
                "base": format!("http://{addr}"),
                "protocol": "cat_platform",
                "cat_key_mode": "override",
                "key": "",
                "models": [],
                "cat_models": [
                    {
                        "route_id": "self-neon-b",
                        "model": "gemini-4-neon",
                        "invoke_model": "my/gemini-4-neon",
                        "wire": "gemini",
                        "source": "self_free",
                        "online": true,
                        "available": true
                    },
                    {
                        "route_id": "paid-neon-b",
                        "model": "gemini-4-neon",
                        "invoke_model": "gemini-4-neon",
                        "wire": "gemini",
                        "source": "market_paid",
                        "online": true,
                        "available": true
                    }
                ],
                "enabled": true
            }))
            .unwrap();
            connections::persist(&[nova_conn, cat_single, cat_second]).unwrap();

            let slug_my = resolve_launcher_target(
                "http://127.0.0.1:19701",
                Some("cat/alpha/my/gemini-4-neon"),
                "gemini",
                true,
            );
            assert_eq!(slug_my.base_url, "http://127.0.0.1:19701/r/cat/alpha/my");
            assert_eq!(slug_my.model.as_deref(), Some("gemini-4-neon"));

            let slug_paid = resolve_launcher_target(
                "http://127.0.0.1:19701",
                Some("cat/alpha/gemini-4-neon"),
                "gemini",
                true,
            );
            assert_eq!(slug_paid.base_url, "http://127.0.0.1:19701/r/cat/alpha");
            assert_eq!(slug_paid.model.as_deref(), Some("gemini-4-neon"));

            server.abort();
        });
    });
}

#[test]
fn local_router_accepts_multi_image_payload_above_8mib() {
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("local-router-64mib-limit", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = App::open_for_mode(false).await.unwrap();
            let api_token = app.api_token.clone();
            let app_router = local_router(app);

            // Build a ~9 MiB JSON body (simulating a multi-image Gemini turn > old 8 MiB limit)
            let pad = "A".repeat(9 * 1024 * 1024);
            let payload = format!(r#"{{"contents":[{{"parts":[{{"text":"{pad}"}}]}}]}}"#);
            assert!(payload.len() > 8 << 20);

            let resp = app_router
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/v1beta/models/nonexistent-model:generateContent")
                        .header("authorization", format!("Bearer {api_token}"))
                        .header("content-type", "application/json")
                        .body(Body::from(payload))
                        .unwrap(),
                )
                .await
                .unwrap();

            assert_ne!(
                resp.status(),
                StatusCode::PAYLOAD_TOO_LARGE,
                "9 MiB multi-image payload must not be rejected with 413"
            );
        });
    });
}

#[test]
fn terminal_ime_trace_endpoint_enforces_auth_boundary_cap_and_zero_pii() {
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("terminal-ime-trace", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = App::open_for_mode(false).await.unwrap();
            let token = app.token.clone();
            let r = router(app.clone());

            // 1) Unauthenticated GET / POST / DELETE -> 401
            for (method, body) in [
                ("GET", String::new()),
                ("POST", json!({ "reason": "manual", "entries": [] }).to_string()),
                ("DELETE", String::new()),
            ] {
                let resp = r
                    .clone()
                    .oneshot(
                        axum::http::Request::builder()
                            .method(method)
                            .uri("/api/terminal/ime-trace")
                            .header("host", "127.0.0.1:19701")
                            .header("content-type", "application/json")
                            .body(Body::from(body))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp.status(), StatusCode::UNAUTHORIZED, "{method} must require Bearer auth");
            }

            // 2) Non-loopback Host header -> 403 Forbidden
            let non_loopback = r
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri("/api/terminal/ime-trace")
                        .header("host", "example.com:19701")
                        .header("authorization", format!("Bearer {token}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(non_loopback.status(), StatusCode::FORBIDDEN);

            // 3) Reject unknown fields (`deny_unknown_fields` prevents raw text smuggling)
            let unknown_field = r
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/api/terminal/ime-trace")
                        .header("host", "127.0.0.1:19701")
                        .header("authorization", format!("Bearer {token}"))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "reason": "manual",
                                "raw_text": "secret password",
                                "entries": []
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert!(
                unknown_field.status() == StatusCode::UNPROCESSABLE_ENTITY
                    || unknown_field.status() == StatusCode::BAD_REQUEST,
                "unknown field must be rejected, got {}",
                unknown_field.status()
            );

            let unknown_entry_field = r
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/api/terminal/ime-trace")
                        .header("host", "127.0.0.1:19701")
                        .header("authorization", format!("Bearer {token}"))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "reason": "manual",
                                "entries": [{
                                    "t": 100,
                                    "ev": "keydown",
                                    "kc": 65,
                                    "data": "secret"
                                }]
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert!(
                unknown_entry_field.status() == StatusCode::UNPROCESSABLE_ENTITY
                    || unknown_entry_field.status() == StatusCode::BAD_REQUEST,
                "unknown entry field must be rejected, got {}",
                unknown_entry_field.status()
            );

            // 4) POST >200 entries with printable ASCII keyCodes & unallowlisted strings:
            //    verifies 200-entry cap, kc normalization (65 -> 1, structural preserved), and strict allowlist.
            let mut entries = Vec::new();
            for i in 0..230u64 {
                let kc = match i {
                    225 => 13,
                    226 => 16,
                    227 => 20,
                    228 => 32,
                    229 => 229,
                    _ => 65, // printable ASCII 'A' -> MUST be normalized to 1
                };
                entries.push(json!({
                    "t": i,
                    "ev": if i == 220 { "injected-user-text" } else { "keydown" },
                    "kc": kc,
                    "kind": if i == 221 { "secret-word" } else { "print" },
                    "it": if i == 222 { "secret-input" } else { "insertText" },
                    "len": 1,
                    "taLen": 0,
                    "flags": 3,
                    "action": match i {
                        223 => "leaked-action",
                        224 => "heal-orphaned",
                        225 => "meta-veto",
                        _ => "dead-key",
                    }
                }));
            }
            let post_resp = r
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/api/terminal/ime-trace")
                        .header("host", "127.0.0.1:19701")
                        .header("authorization", format!("Bearer {token}"))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "reason": "dead-keydown-streak-s1",
                                "snapshot": {
                                    "hasFocus": true,
                                    "activeIsTa": true,
                                    "taLen": 0,
                                    "isTextareaComposing": false,
                                    "isXtermComposing": false,
                                    "isXtermSending": false,
                                    "hasVisiblePreedit": false,
                                    "deadStreak": 2,
                                    "recoveryAttempts": 1,
                                    "lastRecoveryStage": 9
                                },
                                "entries": entries
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(post_resp.status(), StatusCode::OK);

            // 5) GET returns Cache-Control: no-store, exactly 200 sanitized entries, clamped stage
            let get_resp = r
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri("/api/terminal/ime-trace")
                        .header("host", "127.0.0.1:19701")
                        .header("authorization", format!("Bearer {token}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(get_resp.status(), StatusCode::OK);
            assert_eq!(
                get_resp
                    .headers()
                    .get("cache-control")
                    .and_then(|v| v.to_str().ok()),
                Some("no-store")
            );
            let body_bytes = axum::body::to_bytes(get_resp.into_body(), 128_000)
                .await
                .unwrap();
            let body_str = String::from_utf8(body_bytes.to_vec()).unwrap();
            for forbidden in ["injected-user-text", "secret-word", "secret-input", "leaked-action"] {
                assert!(!body_str.contains(forbidden), "allowlist leaked {forbidden}");
            }
            let val: Value = serde_json::from_str(&body_str).unwrap();
            assert_eq!(val["ok"], true);
            assert!(val["updated_at_ms"].as_u64().is_some());
            assert_eq!(val["snapshot"]["lastRecoveryStage"], 2);
            let stored = val["entries"].as_array().unwrap();
            assert_eq!(stored.len(), 200);
            // First retained entry is t=30 (230 - 200), kc 65 normalized to 1
            assert_eq!(stored[0]["t"], 30);
            assert_eq!(stored[0]["kc"], 1);
            // Allowlisted new actions are preserved while unallowlisted actions sanitize to "other"
            assert_eq!(stored[193]["action"], "other");
            assert_eq!(stored[194]["action"], "heal-orphaned");
            assert_eq!(stored[195]["action"], "meta-veto");
            // Last 5 entries preserve structural keyCodes 13, 16, 20, 32, 229
            assert_eq!(stored[195]["kc"], 13);
            assert_eq!(stored[196]["kc"], 16);
            assert_eq!(stored[197]["kc"], 20);
            assert_eq!(stored[198]["kc"], 32);
            assert_eq!(stored[199]["kc"], 229);

            // 5b) Subsequent POST omitting `snapshot` clears any stale stored snapshot
            let clear_snap_post = r
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/api/terminal/ime-trace")
                        .header("host", "127.0.0.1:19701")
                        .header("authorization", format!("Bearer {token}"))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "reason": "heal-orphaned",
                                "entries": []
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(clear_snap_post.status(), StatusCode::OK);
            let after_omit_snap = r
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri("/api/terminal/ime-trace")
                        .header("host", "127.0.0.1:19701")
                        .header("authorization", format!("Bearer {token}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            let omit_snap_val: Value = serde_json::from_slice(
                &axum::body::to_bytes(after_omit_snap.into_body(), 16_384)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(omit_snap_val["reason"], "heal-orphaned");
            assert!(
                omit_snap_val["snapshot"].is_null(),
                "omitting snapshot on POST must clear stale snapshot, got: {omit_snap_val}"
            );

            // 5c) Unallowlisted reason sanitizes to "other"
            let bad_reason_post = r
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/api/terminal/ime-trace")
                        .header("host", "127.0.0.1:19701")
                        .header("authorization", format!("Bearer {token}"))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "reason": "secret-user-reason",
                                "entries": []
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad_reason_post.status(), StatusCode::OK);
            let after_bad_reason = r
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri("/api/terminal/ime-trace")
                        .header("host", "127.0.0.1:19701")
                        .header("authorization", format!("Bearer {token}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            let bad_reason_val: Value = serde_json::from_slice(
                &axum::body::to_bytes(after_bad_reason.into_body(), 16_384)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(bad_reason_val["reason"], "other");

            // 6) Oversized >64 KiB body -> 413 Payload Too Large
            let oversized = format!(
                r#"{{"reason":"manual","entries":[{{"t":1,"ev":"{}"}}]}}"#,
                "a".repeat(70 * 1024)
            );
            let big_resp = r
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("POST")
                        .uri("/api/terminal/ime-trace")
                        .header("host", "127.0.0.1:19701")
                        .header("authorization", format!("Bearer {token}"))
                        .header("content-type", "application/json")
                        .body(Body::from(oversized))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(big_resp.status(), StatusCode::PAYLOAD_TOO_LARGE);

            // 7) DELETE clears store cleanly
            let del_resp = r
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("DELETE")
                        .uri("/api/terminal/ime-trace")
                        .header("host", "127.0.0.1:19701")
                        .header("authorization", format!("Bearer {token}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(del_resp.status(), StatusCode::OK);

            let after_del = r
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .method("GET")
                        .uri("/api/terminal/ime-trace")
                        .header("host", "127.0.0.1:19701")
                        .header("authorization", format!("Bearer {token}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            let after_val: Value = serde_json::from_slice(
                &axum::body::to_bytes(after_del.into_body(), 16_384)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert!(after_val["updated_at_ms"].is_null());
            assert!(after_val["snapshot"].is_null());
            assert_eq!(after_val["entries"].as_array().unwrap().len(), 0);
        });
    });
}
