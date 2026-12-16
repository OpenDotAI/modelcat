use super::*;

#[test]
fn connection_view_exposes_antigravity_quota_info_and_claude_oauth_quota_snapshot() {
    let now = 1_797_080_000i64;
    let pool = crate::connection_pool::ConnectionPool::new();

    let mut agy_resets = std::collections::BTreeMap::new();
    agy_resets.insert("claude-sonnet-4-5".to_owned(), now + 7_200);
    let mut agy_fractions = std::collections::BTreeMap::new();
    agy_fractions.insert("claude-sonnet-4-5".to_owned(), 0.8);
    agy_fractions.insert("gemini-2.5-pro".to_owned(), 1.0);

    let agy_conn = Connection {
        id: "agy-quota-view".into(),
        label: "测试".into(),
        base: asale_client_core::antigravity::INFERENCE.into(),
        protocol: Protocol::Antigravity,
        models: vec!["claude-sonnet-4-5".into(), "gemini-2.5-pro".into()],
        key: "tok".into(),
        oauth: None,
        antigravity: Some(antigravity::Credential {
            refresh_token: "rt".into(),
            expires_at: now + 3_600,
            email: Some("tester@example.com".into()),
            project: Some("managed-proj".into()),
            project_resolved_at: Some(now - 60),
            models_cached_at: Some(now - 60),
            quota_snapshot: Some(antigravity::QuotaSnapshot {
                updated_at: now - 60,
                tier: Some("g1-ultra-tier".into()),
                model_resets: agy_resets,
                remaining_fraction: agy_fractions,
            }),
        }),
        claude_oauth: None,
        network_policy: Default::default(),
        enabled: true,
        private_bridge_enabled: false,
        cat_models: vec![],
        cat_key_mode: CatKeyMode::Global,
    };

    let agy_view = agy_conn.view_with_context_origin_and_aliases(
        Some(&pool),
        None,
        None,
        None,
        None,
        None,
        now,
    );
    assert_eq!(agy_view["antigravity_meta"]["tier"], "g1-ultra-tier");
    assert_eq!(agy_view["antigravity_meta"]["quota_updated_at"], now - 60);
    assert_eq!(
        agy_view["antigravity_meta"]["remaining_fraction"]["claude-sonnet-4-5"],
        0.8
    );
    assert_eq!(
        agy_view["antigravity_meta"]["remaining_fraction"]["gemini-2.5-pro"],
        1.0
    );
    assert_eq!(
        agy_view["antigravity_meta"]["model_resets"]["claude-sonnet-4-5"],
        now + 7_200
    );

    let claude_conn = Connection {
        id: "claude-quota-view".into(),
        label: "Claude Max".into(),
        base: "https://api.anthropic.com/v1/".into(),
        protocol: Protocol::Messages,
        models: vec!["claude-opus-4-6".into()],
        key: "sk-ant-oat01-test".into(),
        oauth: None,
        antigravity: None,
        claude_oauth: Some(claude::Credential {
            refresh_token: "rt-claude".into(),
            expires_at: now + 3_600,
            email: Some("max@example.com".into()),
            account_id: None,
            org_id: None,
            session_id: "sess-1".into(),
        }),
        network_policy: Default::default(),
        enabled: true,
        private_bridge_enabled: false,
        cat_models: vec![],
        cat_key_mode: CatKeyMode::Global,
    };
    pool.update_claude_quota(
        &claude_conn.id,
        crate::connection_pool::CodexQuotaSnapshot {
            primary_used_percent: Some(88.0),
            primary_reset_at: Some(now + 2_700),
            secondary_used_percent: Some(15.0),
            secondary_reset_at: Some(now + 259_200),
            observed_at: now - 15,
        },
    );
    let claude_view = claude_conn.view_with_context_origin_and_aliases(
        Some(&pool),
        None,
        None,
        None,
        None,
        None,
        now,
    );
    assert_eq!(claude_view["quota_snapshot"]["primary_used_percent"], 88.0);
    assert_eq!(claude_view["quota_snapshot"]["primary_reset_at"], now + 2_700);
    assert_eq!(claude_view["quota_snapshot"]["secondary_used_percent"], 15.0);
    assert_eq!(
        claude_view["quota_snapshot"]["secondary_reset_at"],
        now + 259_200
    );
}

#[test]
fn fetch_cat_platform_remote_summary_retries_transient_503_and_skips_401() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    tokio::runtime::Runtime::new().unwrap().block_on(async {
        // Case 1: transient 503 on /market/api/balance followed by 200 succeeds cleanly.
        let balance_hits = Arc::new(AtomicUsize::new(0));
        let models_hits = Arc::new(AtomicUsize::new(0));
        let router_503 = Router::new()
            .route(
                "/market/api/balance",
                get({
                    let hits = Arc::clone(&balance_hits);
                    move || {
                        let hits = Arc::clone(&hits);
                        async move {
                            let attempt = hits.fetch_add(1, Ordering::SeqCst);
                            if attempt == 0 {
                                (
                                    StatusCode::SERVICE_UNAVAILABLE,
                                    Json(json!({ "error": "temporary overload" })),
                                )
                            } else {
                                (
                                    StatusCode::OK,
                                    Json(json!({
                                        "balance_usd": 4.6,
                                        "remaining_usd": 4.6,
                                        "used_usd": 1.4,
                                        "total_recharged_usd": 6.0,
                                        "currency": "USD",
                                        "display_name": "creek"
                                    })),
                                )
                            }
                        }
                    }
                }),
            )
            .route(
                "/market/api/buyer/models",
                get({
                    let hits = Arc::clone(&models_hits);
                    move || {
                        let hits = Arc::clone(&hits);
                        async move {
                            hits.fetch_add(1, Ordering::SeqCst);
                            (
                                StatusCode::OK,
                                Json(json!({
                                    "currency": "USD",
                                    "allow_paid_fallback": true,
                                    "self_free": [{"id": "my/gpt-5.4", "canonical_model": "gpt-5.4", "wires": ["responses"]}],
                                    "market_paid": [{"id": "claude-sonnet-4-6", "canonical_model": "claude-sonnet-4-6", "wires": ["messages"]}]
                                })),
                            )
                        }
                    }
                }),
            );
        let listener_503 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin_503 = format!("http://{}", listener_503.local_addr().unwrap());
        let srv_503 = tokio::spawn(async move {
            axum::serve(listener_503, router_503).await.unwrap();
        });

        let summary = fetch_cat_platform_remote_summary(&origin_503, "sk-cat-test")
            .await
            .expect("summary should succeed after transient 503 retry");
        assert_eq!(balance_hits.load(Ordering::SeqCst), 2);
        assert_eq!(models_hits.load(Ordering::SeqCst), 1);
        assert!(summary.balance_ok);
        assert!(!summary.balance_auth_failed);
        assert_eq!(summary.error, None);
        assert_eq!(summary.balance_usd, Some(4.6));
        assert_eq!(summary.display_name.as_deref(), Some("creek"));
        assert!(summary.preferences_ok);
        assert_eq!(summary.self_free_count, 1);
        assert_eq!(summary.market_paid_count, 1);
        srv_503.abort();

        // Case 2: 401 Unauthorized on /market/api/balance must NOT retry.
        let unauth_hits = Arc::new(AtomicUsize::new(0));
        let router_401 = Router::new()
            .route(
                "/market/api/balance",
                get({
                    let hits = Arc::clone(&unauth_hits);
                    move || {
                        let hits = Arc::clone(&hits);
                        async move {
                            hits.fetch_add(1, Ordering::SeqCst);
                            (
                                StatusCode::UNAUTHORIZED,
                                Json(json!({ "error": "invalid api key" })),
                            )
                        }
                    }
                }),
            )
            .route(
                "/market/api/buyer/models",
                get(|| async {
                    (
                        StatusCode::UNAUTHORIZED,
                        Json(json!({ "error": "invalid api key" })),
                    )
                }),
            );
        let listener_401 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin_401 = format!("http://{}", listener_401.local_addr().unwrap());
        let srv_401 = tokio::spawn(async move {
            axum::serve(listener_401, router_401).await.unwrap();
        });

        let unauth_summary = fetch_cat_platform_remote_summary(&origin_401, "sk-bad-key")
            .await
            .expect("summary call returns parsed default on 401");
        assert_eq!(unauth_hits.load(Ordering::SeqCst), 1);
        assert!(!unauth_summary.balance_ok);
        assert!(unauth_summary.balance_auth_failed);
        assert!(!unauth_summary.preferences_ok);
        assert_eq!(
            unauth_summary.error.as_deref(),
            Some("CAT API Key 无效或已停用，请检查密钥")
        );
        srv_401.abort();
    });
}

#[test]
fn fetch_cat_platform_remote_summary_propagates_503_transport_and_ipv4_fallback() {
    use std::net::{IpAddr, Ipv4Addr};
    use std::sync::atomic::{AtomicUsize, Ordering};
    tokio::runtime::Runtime::new().unwrap().block_on(async {
        // Verify IPv4 helper skips IPv6 literals and builds for hostnames / IPv4.
        assert!(cat_platform_summary_client_ipv4("https://token.opendot.pro")
            .unwrap()
            .is_some());
        assert!(cat_platform_summary_client_ipv4("http://[::1]:8080")
            .unwrap()
            .is_none());

        // Case 1: Persistent HTTP 503 retries twice and reports server-unavailable error (never blames API Key).
        let hits_503 = Arc::new(AtomicUsize::new(0));
        let router_503 = Router::new()
            .route(
                "/market/api/balance",
                get({
                    let hits = Arc::clone(&hits_503);
                    move || {
                        let hits = Arc::clone(&hits);
                        async move {
                            hits.fetch_add(1, Ordering::SeqCst);
                            (
                                StatusCode::SERVICE_UNAVAILABLE,
                                Json(json!({ "error": "upstream overloaded" })),
                            )
                        }
                    }
                }),
            )
            .route(
                "/market/api/buyer/models",
                get(|| async {
                    (
                        StatusCode::SERVICE_UNAVAILABLE,
                        Json(json!({ "error": "upstream overloaded" })),
                    )
                }),
            );
        let listener_503 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin_503 = format!("http://{}", listener_503.local_addr().unwrap());
        let srv_503 = tokio::spawn(async move {
            axum::serve(listener_503, router_503).await.unwrap();
        });

        let summary_503 = fetch_cat_platform_remote_summary(&origin_503, "sk-valid-key")
            .await
            .expect("persistent 503 returns structured summary with error");
        assert_eq!(hits_503.load(Ordering::SeqCst), 2);
        assert!(!summary_503.balance_ok);
        assert!(!summary_503.balance_auth_failed);
        let err_503 = summary_503
            .error
            .as_deref()
            .expect("503 summary must populate error");
        assert!(err_503.contains("HTTP 503"), "got {err_503}");
        assert!(!err_503.contains("密钥"), "503 must not blame API key: {err_503}");
        srv_503.abort();

        // Case 2: Transport connect failure returns network-timeout error (never blames API Key).
        let closed_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed_addr = closed_listener.local_addr().unwrap();
        drop(closed_listener);
        let closed_origin = format!("http://{closed_addr}");

        let transport_summary =
            fetch_cat_platform_remote_summary(&closed_origin, "sk-valid-key")
                .await
                .expect("transport failure returns structured summary with error");
        assert!(!transport_summary.balance_ok);
        assert!(!transport_summary.balance_auth_failed);
        let err_net = transport_summary
            .error
            .as_deref()
            .expect("transport error must populate error");
        assert_eq!(err_net, "连接 CAT 网关超时，请检查网络或代理设置后重试");
        assert!(!err_net.contains("密钥"));

        // Case 3: Attempt 1 connect failure switches to IPv4 fallback client on attempt 2 and succeeds.
        let live_hits = Arc::new(AtomicUsize::new(0));
        let router_live = Router::new().route(
            "/market/api/balance",
            get({
                let hits = Arc::clone(&live_hits);
                move || {
                    let hits = Arc::clone(&hits);
                    async move {
                        hits.fetch_add(1, Ordering::SeqCst);
                        (
                            StatusCode::OK,
                            Json(json!({
                                "balance_usd": 4.598,
                                "remaining_usd": 4.598,
                                "currency": "USD"
                            })),
                        )
                    }
                }
            }),
        );
        let live_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let live_addr = live_listener.local_addr().unwrap();
        let srv_live = tokio::spawn(async move {
            axum::serve(live_listener, router_live).await.unwrap();
        });

        let bad_primary_client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .resolve("cat-ipv4-fallback.test", closed_addr)
            .connect_timeout(Duration::from_secs(2))
            .timeout(Duration::from_secs(4))
            .build()
            .unwrap();
        let ipv4_fallback_client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .local_address(Some(IpAddr::V4(Ipv4Addr::UNSPECIFIED)))
            .resolve("cat-ipv4-fallback.test", live_addr)
            .connect_timeout(Duration::from_secs(2))
            .timeout(Duration::from_secs(4))
            .build()
            .unwrap();

        let (json_opt, auth_failed, err_opt) = fetch_cat_json_with_retry(
            &bad_primary_client,
            Some(&ipv4_fallback_client),
            "http://cat-ipv4-fallback.test/market/api/balance",
            "sk-valid-key",
            256 * 1024,
        )
        .await;
        assert_eq!(live_hits.load(Ordering::SeqCst), 1);
        assert!(!auth_failed);
        assert_eq!(err_opt, None);
        assert_eq!(
            json_opt
                .as_ref()
                .and_then(|v| v.get("balance_usd"))
                .and_then(Value::as_f64),
            Some(4.598)
        );
        srv_live.abort();
    });
}

#[test]
fn bidirectional_antigravity_variant_matching_and_ranking() {
    // Reverse direction: effort-suffixed request matches canonical base model.
    assert!(match_antigravity_variant("gemini-4-neon-medium", "gemini-4-neon").is_some());
    assert!(match_antigravity_variant("gemini-4-neon-high", "gemini-4-neon").is_some());
    assert!(match_antigravity_variant("gemini-4-neon-low", "gemini-4-neon").is_some());
    assert!(match_antigravity_variant("claude-sonnet-5-5-high", "claude-sonnet-5-5").is_some());
    assert!(
        match_antigravity_variant("claude-sonnet-5-5-thinking-high", "claude-sonnet-5-5")
            .is_some()
    );

    // Base model match beats mismatched sibling effort variants when exact is absent.
    assert_eq!(
        select_best_gemini_variant(
            "gemini-4-neon-medium",
            ["gemini-4-neon", "gemini-4-neon-high", "gemini-4-neon-low"],
            None,
        ),
        Some("gemini-4-neon".to_owned())
    );
    assert_eq!(
        select_best_gemini_variant(
            "gemini-4-neon-high",
            [
                "gemini-4-neon",
                "gemini-4-neon-medium",
                "gemini-4-neon-xhigh",
            ],
            None,
        ),
        Some("gemini-4-neon".to_owned())
    );
    assert_eq!(
        select_best_gemini_variant(
            "gemini-4-neon-low",
            ["gemini-4-neon", "gemini-4-neon-minimal", "gemini-4-neon-high"],
            None,
        ),
        Some("gemini-4-neon".to_owned())
    );

    // Sibling fallback when neither exact nor base exists derives effort from requested suffix.
    assert_eq!(
        select_best_gemini_variant(
            "gemini-4-neon-medium",
            ["gemini-4-neon-minimal", "gemini-4-neon-high"],
            None,
        ),
        Some("gemini-4-neon-high".to_owned())
    );
    assert_eq!(
        select_best_gemini_variant(
            "gemini-4-neon-low",
            ["gemini-4-neon-minimal", "gemini-4-neon-high"],
            None,
        ),
        Some("gemini-4-neon-minimal".to_owned())
    );

    // Strict negative safety: never match across different model families or non-variant tokens.
    assert_eq!(
        match_antigravity_variant("gemini-3.1-flash-lite", "gemini-3.1-flash"),
        None
    );
    assert_eq!(
        match_antigravity_variant("gemini-3.1-flash", "gemini-3.1-flash-lite"),
        None
    );
    assert_eq!(
        match_antigravity_variant("gemini-4-carbon-high", "gemini-4-neon"),
        None
    );
    assert_eq!(
        match_antigravity_variant("gemini-4-neon-medium", "gemini-4-neon-pro"),
        None
    );

    // Exact match still beats base match in scoped and auto resolution when both exist.
    crate::testenv::with_temp_data_dir("variant-exact-vs-base", || {
        let cat_conn: Connection = serde_json::from_value(json!({
            "id": "acct-cat-exact-vs-base",
            "label": "CAT",
            "base": "http://127.0.0.1:9999",
            "protocol": "cat_platform",
            "cat_key_mode": "override",
            "key": "",
            "models": [],
            "cat_models": [
                {
                    "route_id": "self-neon-base",
                    "model": "gemini-4-neon",
                    "invoke_model": "my/gemini-4-neon",
                    "wire": "gemini",
                    "source": "self_free",
                    "online": true,
                    "available": true
                },
                {
                    "route_id": "self-neon-high",
                    "model": "gemini-4-neon-high",
                    "invoke_model": "my/gemini-4-neon-high",
                    "wire": "gemini",
                    "source": "self_free",
                    "online": true,
                    "available": true
                },
                {
                    "route_id": "self-claude-base",
                    "model": "claude-sonnet-5-5",
                    "invoke_model": "my/claude-sonnet-5-5",
                    "wire": "gemini",
                    "source": "self_free",
                    "online": true,
                    "available": true
                }
            ],
            "enabled": true
        }))
        .unwrap();
        let exact_high_id = cat_conn.cat_model_id("self-neon-high");
        let base_neon_id = cat_conn.cat_model_id("self-neon-base");
        let base_claude_id = cat_conn.cat_model_id("self-claude-base");
        persist(&[cat_conn]).unwrap();

        // Exact `gemini-4-neon-high` beats base `gemini-4-neon`.
        assert_eq!(
            resolve_scoped_gemini_model(&RouteScope::My, "gemini-4-neon-high", None),
            Some(exact_high_id.clone())
        );
        assert_eq!(
            resolve_auto_model_for_gemini("gemini-4-neon-high", None).unwrap(),
            Some(AutoGeminiTarget::CatSelfFree(exact_high_id))
        );

        // Missing `gemini-4-neon-medium` prefers base `gemini-4-neon` over sibling `gemini-4-neon-high`.
        assert_eq!(
            resolve_scoped_gemini_model(&RouteScope::My, "gemini-4-neon-medium", None),
            Some(base_neon_id.clone())
        );
        assert_eq!(
            resolve_auto_model_for_gemini("gemini-4-neon-medium", None).unwrap(),
            Some(AutoGeminiTarget::CatSelfFree(base_neon_id))
        );

        // `claude-sonnet-5-5-high` resolves to base `my/claude-sonnet-5-5`.
        assert_eq!(
            resolve_scoped_gemini_model(&RouteScope::My, "claude-sonnet-5-5-high", None),
            Some(base_claude_id)
        );

        // Unrelated family does not match.
        assert_eq!(
            resolve_scoped_gemini_model(&RouteScope::My, "gemini-4-carbon-high", None),
            None
        );
    });
}

#[test]
fn cat_platform_inference_client_ipv4_fallback() {
    use axum::{routing::post, Router};
    use std::net::{IpAddr, Ipv4Addr};
    use std::sync::atomic::{AtomicUsize, Ordering};

    // IPv4 fallback client is built for IPv4/domain origins and skipped for IPv6 literals.
    assert!(cat_platform_client_ipv4("https://token.opendot.pro", true)
        .unwrap()
        .is_some());
    assert!(cat_platform_client_ipv4("http://127.0.0.1:8080", false)
        .unwrap()
        .is_some());
    assert!(cat_platform_client_ipv4("http://[::1]:8080", true)
        .unwrap()
        .is_none());

    tokio::runtime::Runtime::new().unwrap().block_on(async {
        let closed_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed_addr = closed_listener.local_addr().unwrap();
        drop(closed_listener);

        let live_hits = Arc::new(AtomicUsize::new(0));
        let router_live = Router::new().route(
            "/v1beta/models/my/gemini-4-neon:streamGenerateContent",
            post({
                let hits = Arc::clone(&live_hits);
                move || {
                    let hits = Arc::clone(&hits);
                    async move {
                        hits.fetch_add(1, Ordering::SeqCst);
                        (
                            [(header::CONTENT_TYPE, "text/event-stream")],
                            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"ipv4-fallback-ok\"}]}}]}\n\n",
                        )
                    }
                }
            }),
        );
        let live_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let live_addr = live_listener.local_addr().unwrap();
        let srv_live = tokio::spawn(async move {
            axum::serve(live_listener, router_live).await.unwrap();
        });

        let bad_primary = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .resolve("cat-infer-ipv4.test", closed_addr)
            .connect_timeout(Duration::from_secs(2))
            .build()
            .unwrap();
        let ipv4_fallback = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .local_address(Some(IpAddr::V4(Ipv4Addr::UNSPECIFIED)))
            .resolve("cat-infer-ipv4.test", live_addr)
            .connect_timeout(Duration::from_secs(2))
            .build()
            .unwrap();

        let endpoint = Url::parse(
            "http://cat-infer-ipv4.test/v1beta/models/my/gemini-4-neon:streamGenerateContent?alt=sse",
        )
        .unwrap();
        let payload = Bytes::from_static(br#"{"contents":[]}"#);

        let resp = send_cat_platform_request_with_ipv4_fallback(
            &bad_primary,
            Some(&ipv4_fallback),
            true,
            |client| {
                client
                    .post(endpoint.clone())
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(payload.clone())
            },
        )
        .await
        .expect("connect failure on primary client must succeed via IPv4 fallback");
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(live_hits.load(Ordering::SeqCst), 1);
        let body_text = resp.text().await.unwrap();
        assert!(body_text.contains("ipv4-fallback-ok"), "got: {body_text}");
        srv_live.abort();
    });
}

#[test]
fn cat_platform_preconnect_retries_three_attempts_total_on_connect_error() {
    use std::sync::atomic::{AtomicUsize, Ordering};

    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_addr = dead_listener.local_addr().unwrap();
        drop(dead_listener);

        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(2))
            .build()
            .unwrap();

        let endpoint =
            Url::parse(&format!("http://{dead_addr}/v1beta/models/test:generateContent"))
                .unwrap();
        let attempts = Arc::new(AtomicUsize::new(0));
        let attempts_ref = Arc::clone(&attempts);

        let res = send_cat_platform_request_with_ipv4_fallback(
            &client,
            Some(&client),
            false,
            |c| {
                attempts_ref.fetch_add(1, Ordering::SeqCst);
                c.post(endpoint.clone()).body("{}")
            },
        )
        .await;

        assert!(res.is_err(), "unreachable port must ultimately fail");
        assert_eq!(
            attempts.load(Ordering::SeqCst),
            3,
            "expected 1 initial + 2 pre-connect retries (3 total attempts)"
        );
    });
}

#[test]
fn cat_platform_non_streaming_post_connect_read_timeout_does_not_retry() {
    // Verify the safety predicate rejects post-connect non-streaming timeouts (>= 12s)
    // while allowing connect-stage timeouts.
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let slow_srv = tokio::spawn(async move {
            loop {
                if let Ok((_sock, _)) = listener.accept().await {
                    tokio::time::sleep(Duration::from_secs(5)).await;
                }
            }
        });
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(2))
            .timeout(Duration::from_millis(80))
            .build()
            .unwrap();
        let err = client
            .get(format!("http://{addr}/slow"))
            .send()
            .await
            .unwrap_err();
        assert!(err.is_timeout());
        assert!(!err.is_connect());
        assert!(
            !is_safe_cat_preconnect_error(&err, false, Duration::from_secs(120)),
            "120s non-streaming post-connect timeout must NEVER be retried"
        );
        assert!(
            is_safe_cat_preconnect_error(&err, true, Duration::from_secs(6)),
            "streaming connect-only timeout is safe to retry"
        );
        slow_srv.abort();
    });
}

#[test]
fn gemini_rpc_error_formats_standard_503_unavailable_payload() {
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        let resp = gemini_rpc_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "UNAVAILABLE",
            "无法连接 CAT 平台，请稍后重试",
        );
        assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
        let bytes = axum::body::to_bytes(resp.into_body(), 4096).await.unwrap();
        let parsed: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(parsed["error"]["code"], 503);
        assert_eq!(parsed["error"]["status"], "UNAVAILABLE");
        assert!(parsed["error"]["message"]
            .as_str()
            .unwrap_or("")
            .contains("无法连接 CAT 平台"));
    });
}

#[test]
fn loopback_base_url_detection_and_empty_key_auth_headers() {
    assert!(is_loopback_base_url("http://127.0.0.1:8000/v1"));
    assert!(is_loopback_base_url("https://localhost:1234/v1"));
    assert!(is_loopback_base_url("http://app.localhost:1234/v1"));
    assert!(is_loopback_base_url("http://[::1]:8080/v1"));
    assert!(!is_loopback_base_url("http://0.0.0.0:8000/v1"));
    assert!(!is_loopback_base_url("https://api.openai.com/v1"));
    assert!(!is_loopback_base_url("ftp://127.0.0.1/v1"));

    let client = Client::new();
    let req_chat = Protocol::ChatCompletions
        .authenticate(client.get("http://127.0.0.1:8000/v1/models"), "")
        .build()
        .unwrap();
    assert!(req_chat.headers().get(header::AUTHORIZATION).is_none());

    let req_msg = Protocol::Messages
        .authenticate(client.get("http://127.0.0.1:8000/v1/messages"), "")
        .build()
        .unwrap();
    assert!(req_msg.headers().get("x-api-key").is_none());
    assert!(req_msg.headers().get("anthropic-version").is_some());
}
