use crate::helpers::*;
use crate::mock_cat_relay::{MockCatGateway, MockCatRelayState};
use axum::{
    body::Body,
    http::{header, Request, StatusCode},
    routing::{any, get},
    Json, Router,
};
use channel_node::{
    cat_relay,
    config::Binding,
    control, keychain,
    state::{now, App},
};
use serde_json::json;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Mutex,
};
use tower::ServiceExt;

/// T11: Full Antigravity + GeminiApiKey inference, targeted `POST /api/connections/:id/test`,
/// encrypted CAT relay key redaction, bound `node_secret` fallback, region-pinning (`sg`/`us`),
/// and AGY `/browser` loopback bridge handoff — 100% offline under `HTTPS_PROXY=http://127.0.0.1:1`.
#[tokio::test]
async fn t11_cat_relay_end_to_end_agy_gemini_inference_and_targeted_test() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t11-cat-relay-e2e");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");
    env.env.set("HTTP_PROXY", "http://127.0.0.1:1");
    env.env.set("ASALE_OAUTH_CLIENT_SECRET_ANTIGRAVITY", "test-agy-secret");

    let agy_hits = Arc::new(AtomicUsize::new(0));
    let agy_hits_bg = Arc::clone(&agy_hits);
    let agy_upstream = MockUpstream::start(Router::new().route(
        "/v1internal:generateContent",
        any(move || {
            let hits = Arc::clone(&agy_hits_bg);
            async move {
                hits.fetch_add(1, Ordering::SeqCst);
                Json(agy_ok_envelope("hello-via-cat-agy", 12, 6))
            }
        }),
    ))
    .await;

    let gemini_hits = Arc::new(AtomicUsize::new(0));
    let gemini_hits_bg = Arc::clone(&gemini_hits);
    let gemini_upstream = MockUpstream::start(Router::new().route(
        "/v1beta/models/:spec",
        any(move || {
            let hits = Arc::clone(&gemini_hits_bg);
            async move {
                hits.fetch_add(1, Ordering::SeqCst);
                Json(json!({
                    "candidates": [{
                        "content": { "role": "model", "parts": [{ "text": "hello-via-cat-gemini" }] }
                    }],
                    "usageMetadata": { "promptTokenCount": 8, "candidatesTokenCount": 4 }
                }))
            }
        }),
    ))
    .await;

    let probe_upstream = MockUpstream::start(Router::new().route(
        "/ip",
        get(|| async { Json(json!({ "ip": "203.0.113.55" })) }),
    ))
    .await;

    let mut target_map = std::collections::HashMap::new();
    target_map.insert(
        "daily-cloudcode-pa.fixture.invalid:80".to_owned(),
        agy_upstream.addr,
    );
    target_map.insert(
        "generativelanguage.fixture.invalid:80".to_owned(),
        gemini_upstream.addr,
    );
    target_map.insert("probe.fixture.invalid:80".to_owned(), probe_upstream.addr);

    let queries = Arc::new(Mutex::new(Vec::new()));
    let tunnel_hits = Arc::new(AtomicUsize::new(0));
    let cat_state = MockCatRelayState {
        valid_tokens: Arc::new(vec!["sk-cat-explicit".into(), "node-secret-bound".into()]),
        target_map: Arc::new(target_map),
        unavailable_regions: Arc::new(vec![]),
        queries: Arc::clone(&queries),
        tunnel_hits: Arc::clone(&tunnel_hits),
    };
    let cat_gateway = MockCatGateway::start(cat_state).await;
    let gateway_url = format!("http://{}", cat_gateway.addr);

    // Store encrypted CAT key in keychain for Antigravity connection.
    let agy_key_ref = cat_relay::cat_relay_key_ref("agy-cat");
    keychain::set(&agy_key_ref, "sk-cat-explicit").expect("store cat relay key");

    let agy_conn = json!({
        "id": "agy-cat",
        "label": "AGY-SG-CAT",
        "base": "http://daily-cloudcode-pa.fixture.invalid/v1internal",
        "protocol": "antigravity",
        "models": ["gemini-2.5-pro"],
        "key": "valid-agy-token",
        "antigravity": {
            "refresh_token": "rt-cat",
            "expires_at": now() + 3600,
            "email": "sg@fixture.invalid",
            "project": "proj-sg",
            "project_resolved_at": now(),
            "models_cached_at": now()
        },
        "network_policy": {
            "mode": "cat_relay",
            "gateway_url": gateway_url,
            "region": "sg",
            "account_slot": "slot-agy",
            "auth_key_ref": agy_key_ref,
            "strict_egress_lock": true,
            "ip_probe_url": "http://probe.fixture.invalid/ip"
        },
        "enabled": true
    });

    // GeminiApiKey connection leaves auth_key_ref unset so it reuses bound Binding.node_secret.
    let gemini_conn = json!({
        "id": "gemini-cat",
        "label": "Gemini-US-CAT",
        "base": "http://generativelanguage.fixture.invalid",
        "protocol": "gemini_api_key",
        "models": ["gemini-2.5-flash"],
        "key": "AIzaSy-cat-test",
        "network_policy": {
            "mode": "cat_relay",
            "gateway_url": gateway_url,
            "region": "us",
            "strict_egress_lock": true,
            "ip_probe_url": "http://probe.fixture.invalid/ip"
        },
        "enabled": true
    });

    save_connections(&[agy_conn, gemini_conn]);

    let app = App::open_for_mode(false).await.expect("open app");
    app.set_antigravity_endpoints(Some(fixture_endpoints())).await;
    *app.binding.write().await = Some(Binding {
        gateway_url: gateway_url.clone(),
        node_id: "node-1".into(),
        node_secret: "node-secret-bound".into(),
        gateway_public_key: String::new(),
        currency: "USD".into(),
        owner_user_id: None,
        node_name: None,
    });

    let router = control::router(app.clone());

    // 1. Verify GET /api/connections redacts CAT relay key & internal auth_key_ref.
    let list_resp = router
        .clone()
        .oneshot(
            Request::get("/api/connections")
                .header(header::AUTHORIZATION, format!("Bearer {}", app.token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list_resp.status(), StatusCode::OK);
    let list_json = read_json_body(list_resp).await;
    let raw_list = serde_json::to_string(&list_json).unwrap();
    assert!(!raw_list.contains("sk-cat-explicit"), "plaintext CAT key leaked");
    assert!(!raw_list.contains("cat_relay_key.agy-cat"), "internal auth_key_ref leaked");
    let conns = list_json["connections"].as_array().unwrap();
    let agy_view = conns.iter().find(|c| c["id"] == "agy-cat").unwrap();
    assert_eq!(agy_view["has_cat_relay_key"], true);
    assert_eq!(agy_view["network_policy"]["mode"], "cat_relay");
    assert_eq!(agy_view["network_policy"]["region"], "sg");
    assert!(agy_view["network_policy"].get("auth_key_ref").is_none());
    let gem_view = conns.iter().find(|c| c["id"] == "gemini-cat").unwrap();
    assert_eq!(gem_view["has_cat_relay_key"], false);

    // 2. Antigravity inference via /v1beta/models/gemini-2.5-pro:generateContent -> CAT relay (region=sg).
    let agy_inf = router
        .clone()
        .oneshot(
            Request::post("/v1beta/models/gemini-2.5-pro:generateContent")
                .header("x-goog-api-key", &app.api_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("hi sg")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(agy_inf.status(), StatusCode::OK);
    let agy_inf_json = read_json_body(agy_inf).await;
    assert_eq!(
        agy_inf_json["candidates"][0]["content"]["parts"][0]["text"],
        "hello-via-cat-agy"
    );

    // 3. GeminiApiKey inference via /v1beta/models/gemini-2.5-flash:generateContent -> CAT relay (region=us, bound node_secret).
    let gem_inf = router
        .clone()
        .oneshot(
            Request::post("/v1beta/models/gemini-2.5-flash:generateContent")
                .header("x-goog-api-key", &app.api_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("hi us")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(gem_inf.status(), StatusCode::OK);
    let gem_inf_json = read_json_body(gem_inf).await;
    assert_eq!(
        gem_inf_json["candidates"][0]["content"]["parts"][0]["text"],
        "hello-via-cat-gemini"
    );

    // 4. Targeted diagnostics POST /api/connections/:id/test for both Antigravity & GeminiApiKey through CAT relay.
    for (conn_id, expected_model) in [("agy-cat", "gemini-2.5-pro"), ("gemini-cat", "gemini-2.5-flash")] {
        let test_resp = router
            .clone()
            .oneshot(
                Request::post(format!("/api/connections/{conn_id}/test"))
                    .header(header::AUTHORIZATION, format!("Bearer {}", app.token))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "model": expected_model }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(test_resp.status(), StatusCode::OK);
        let report = read_json_body(test_resp).await;
        assert_eq!(report["ok"], true, "test report for {conn_id}: {report}");
        assert_eq!(report["status"], "healthy");
        assert_eq!(report["egress_mode"], "cat_relay");
        assert_eq!(report["egress_ip"], "203.0.113.55");
        assert_eq!(report["proxy_ok"], true);
    }

    assert_eq!(agy_hits.load(Ordering::SeqCst), 2);
    assert_eq!(gemini_hits.load(Ordering::SeqCst), 2);
    assert!(tunnel_hits.load(Ordering::SeqCst) >= 6);

    // Confirm both region tags and tokens were transmitted cleanly to the CAT WS tunnel.
    let recorded = queries.lock().unwrap().clone();
    assert!(
        recorded.iter().any(|(t, acct, reg, tok)| {
            t == "daily-cloudcode-pa.fixture.invalid:80"
                && acct.as_deref() == Some("slot-agy")
                && reg.as_deref() == Some("sg")
                && tok == "sk-cat-explicit"
        }),
        "missing expected AGY CAT tunnel query in {recorded:?}"
    );
    assert!(
        recorded.iter().any(|(t, acct, reg, tok)| {
            t == "generativelanguage.fixture.invalid:80"
                && acct.is_none()
                && reg.as_deref() == Some("us")
                && tok == "node-secret-bound"
        }),
        "missing expected Gemini bound-secret CAT tunnel query in {recorded:?}"
    );

    // 5. AGY OAuth start + GET /browser returns `{ authorize_url, proxy: "http://127.0.0.1:<port>" }` for isolated Chrome.
    let start_resp = router
        .clone()
        .oneshot(
            Request::post("/api/connections/antigravity/start")
                .header(header::AUTHORIZATION, format!("Bearer {}", app.token))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "label": "AGY-CAT-Login",
                        "network_policy": {
                            "mode": "cat_relay",
                            "gateway_url": gateway_url,
                            "region": "sg",
                            "strict_egress_lock": true
                        },
                        "cat_relay_key": "sk-cat-explicit"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(start_resp.status(), StatusCode::OK);
    let start_json = read_json_body(start_resp).await;
    let flow_id = start_json["id"].as_str().unwrap().to_owned();

    let browser_resp = router
        .clone()
        .oneshot(
            Request::get(format!("/api/connections/antigravity/{flow_id}/browser"))
                .header(header::AUTHORIZATION, format!("Bearer {}", app.token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(browser_resp.status(), StatusCode::OK);
    let browser_json = read_json_body(browser_resp).await;
    assert_eq!(browser_json["egress_mode"], "cat_relay");
    assert!(browser_json["authorize_url"]
        .as_str()
        .unwrap()
        .starts_with("http://accounts.fixture.invalid/o/oauth2/v2/auth"));
    assert!(
        browser_json["proxy"]
            .as_str()
            .unwrap()
            .starts_with("http://127.0.0.1:"),
        "expected local loopback CAT bridge proxy URL, got: {browser_json}"
    );

    let _ = router
        .oneshot(
            Request::post(format!("/api/connections/antigravity/{flow_id}/cancel"))
                .header(header::AUTHORIZATION, format!("Bearer {}", app.token))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    app.cat_relays.shutdown();
}

/// T12: CAT relay strict fail-closed on `503 region_unavailable` and unreachable CAT gateway,
/// with zero hits to a working ambient `HTTPS_PROXY` decoy.
#[tokio::test]
async fn t12_cat_relay_region_unavailable_503_and_dead_gateway_fail_closed() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t12-cat-relay-fail-closed");

    let decoy = MockHttpProxy::start("decoy", None, Some("198.51.100.99")).await;
    let decoy_url = format!("http://{}", decoy.addr);
    env.env.set("HTTPS_PROXY", &decoy_url);
    env.env.set("HTTP_PROXY", &decoy_url);
    env.env.set("https_proxy", &decoy_url);
    env.env.set("http_proxy", &decoy_url);

    let cat_state = MockCatRelayState {
        valid_tokens: Arc::new(vec!["sk-cat-valid".into()]),
        target_map: Arc::new(std::collections::HashMap::new()),
        unavailable_regions: Arc::new(vec!["my".into()]),
        queries: Arc::new(Mutex::new(Vec::new())),
        tunnel_hits: Arc::new(AtomicUsize::new(0)),
    };
    let cat_gateway = MockCatGateway::start(cat_state).await;

    let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let dead_addr = dead_listener.local_addr().unwrap();
    drop(dead_listener);

    let key_503 = cat_relay::cat_relay_key_ref("gemini-503");
    let key_dead = cat_relay::cat_relay_key_ref("gemini-dead");
    keychain::set(&key_503, "sk-cat-valid").unwrap();
    keychain::set(&key_dead, "sk-cat-valid").unwrap();

    let conn_503 = json!({
        "id": "gemini-503",
        "label": "Gemini-MY-Unavailable",
        "base": "http://generativelanguage.fixture.invalid",
        "protocol": "gemini_api_key",
        "models": ["gemini-2.5-flash"],
        "key": "AIzaSy-503",
        "network_policy": {
            "mode": "cat_relay",
            "gateway_url": format!("http://{}", cat_gateway.addr),
            "region": "my",
            "auth_key_ref": key_503,
            "strict_egress_lock": true,
            "ip_probe_url": "http://probe.fixture.invalid/ip"
        },
        "enabled": true
    });
    let conn_dead = json!({
        "id": "gemini-dead",
        "label": "Gemini-Dead-CAT",
        "base": "http://generativelanguage.fixture.invalid",
        "protocol": "gemini_api_key",
        "models": ["gemini-2.5-flash"],
        "key": "AIzaSy-dead",
        "network_policy": {
            "mode": "cat_relay",
            "gateway_url": format!("http://{dead_addr}"),
            "region": "sg",
            "auth_key_ref": key_dead,
            "strict_egress_lock": true,
            "ip_probe_url": "http://probe.fixture.invalid/ip"
        },
        "enabled": true
    });
    save_connections(&[conn_503, conn_dead]);

    let app = App::open_for_mode(false).await.expect("open app");
    let router = control::router(app.clone());

    for conn_id in ["gemini-503", "gemini-dead"] {
        let resp = router
            .clone()
            .oneshot(
                Request::post(format!("/api/connections/{conn_id}/test"))
                    .header(header::AUTHORIZATION, format!("Bearer {}", app.token))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({}).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let report = read_json_body(resp).await;
        assert_eq!(report["ok"], false, "{conn_id} must fail closed: {report}");
        assert_eq!(report["status"], "proxy_unreachable");
        assert_eq!(report["proxy_ok"], false);
    }

    assert_eq!(
        decoy.hits.load(Ordering::SeqCst),
        0,
        "decoy HTTPS_PROXY must receive zero hits when CAT relay rejects region (503) or is unreachable"
    );
    app.cat_relays.shutdown();
}
