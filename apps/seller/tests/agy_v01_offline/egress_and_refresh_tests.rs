use crate::helpers::*;
use axum::{
    body::{Body, Bytes},
    http::{header, HeaderMap, Request, StatusCode, Uri},
    response::IntoResponse,
    routing::any,
    Json, Router,
};
use channel_node::{
    config::Config,
    control,
    net_policy::{AccountNetworkPolicy, EgressMode},
    state::{now, App},
};
use futures_util::future::join_all;
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tower::ServiceExt;

/// T1: 2 Antigravity accounts (`acct-A` -> MockProxyA, `acct-B` -> MockProxyB) targeting
/// `http://daily-cloudcode-pa.fixture.invalid/v1internal` with `HTTPS_PROXY=http://127.0.0.1:1`.
/// Pinned requests hit ONLY their own dedicated proxy with zero cross-hits.
#[tokio::test]
async fn t1_per_account_proxy_isolation() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t1-proxy-iso");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");
    env.env.set("HTTP_PROXY", "http://127.0.0.1:1");

    let upstream = MockUpstream::start(Router::new().fallback(any(
        |uri: Uri, headers: HeaderMap| async move {
            assert_eq!(uri.path(), "/v1internal:generateContent");
            let proxy_tag = headers
                .get("x-mock-proxy")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("direct");
            Json(agy_ok_envelope(&format!("via-{proxy_tag}"), 5, 2)).into_response()
        },
    )))
    .await;

    let proxy_a = MockHttpProxy::start("proxy-a", Some(upstream.addr), None).await;
    let proxy_b = MockHttpProxy::start("proxy-b", Some(upstream.addr), None).await;

    let app = App::open_for_mode(false).await.expect("open app");
    app.set_antigravity_endpoints(Some(fixture_endpoints()))
        .await;

    let exp = now() + 3600;
    save_connections(&[
        antigravity_conn_json(
            "acct-A",
            "AGY-A",
            &["gemini-2.5-pro"],
            "tok-a",
            "rt-a",
            exp,
            Some("proj-a"),
            &proxy_a.url(),
            None,
        ),
        antigravity_conn_json(
            "acct-B",
            "AGY-B",
            &["gemini-2.5-pro"],
            "tok-b",
            "rt-b",
            exp,
            Some("proj-b"),
            &proxy_b.url(),
            None,
        ),
    ]);

    let router = control::router(app.clone());
    let pinned_a = pinned_model_id("acct-A", "gemini-2.5-pro");
    let pinned_b = pinned_model_id("acct-B", "gemini-2.5-pro");

    // Pinned request to acct-A -> ONLY MockProxyA increments.
    let resp_a = router
        .clone()
        .oneshot(
            Request::post(format!("/v1beta/models/{pinned_a}:generateContent"))
                .header("x-goog-api-key", &app.api_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("ping A")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_a.status(), StatusCode::OK);
    let body_a = read_json_body(resp_a).await;
    assert_eq!(
        body_a["candidates"][0]["content"]["parts"][0]["text"],
        "via-proxy-a"
    );
    assert_eq!(proxy_a.hit_count(), 1);
    assert_eq!(proxy_b.hit_count(), 0);

    // Pinned request to acct-B -> ONLY MockProxyB increments.
    let resp_b = router
        .oneshot(
            Request::post(format!("/v1beta/models/{pinned_b}:generateContent"))
                .header("x-goog-api-key", &app.api_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("ping B")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_b.status(), StatusCode::OK);
    let body_b = read_json_body(resp_b).await;
    assert_eq!(
        body_b["candidates"][0]["content"]["parts"][0]["text"],
        "via-proxy-b"
    );
    assert_eq!(proxy_a.hit_count(), 1);
    assert_eq!(proxy_b.hit_count(), 1);
}

/// T2: `acct-A` bound to dead proxy port with `strict_egress_lock = true` + reachable direct
/// mock upstream (and reachable ambient env proxy). Both `/api/connections/acct-A/test` and
/// `/v1beta/models/...` fail closed with `0` hits to the direct mock upstream and ambient proxy.
#[tokio::test]
async fn t2_strict_egress_lock_fails_closed_on_proxy_outage() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t2-fail-closed");

    // Guarantee a dead loopback port that refuses TCP connections immediately.
    let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let dead_addr = dead_listener.local_addr().unwrap();
    drop(dead_listener);

    let direct_hits = Arc::new(AtomicUsize::new(0));
    let direct_hits_srv = Arc::clone(&direct_hits);
    let direct_upstream = MockUpstream::start(Router::new().fallback(any(move || {
        let hits = Arc::clone(&direct_hits_srv);
        async move {
            hits.fetch_add(1, Ordering::SeqCst);
            Json(agy_ok_envelope("should-never-be-reached", 1, 1)).into_response()
        }
    })))
    .await;

    // Also provide a working ambient HTTP proxy forwarding to the direct upstream and set
    // HTTPS_PROXY / HTTP_PROXY / NO_PROXY to prove strict egress lock ignores all of them.
    let ambient_proxy =
        MockHttpProxy::start("ambient", Some(direct_upstream.addr), Some("198.51.100.99")).await;
    env.env.set("HTTPS_PROXY", ambient_proxy.url());
    env.env.set("HTTP_PROXY", ambient_proxy.url());
    env.env.set(
        "NO_PROXY",
        "daily-cloudcode-pa.fixture.invalid,ip-probe.fixture.invalid",
    );

    let app = App::open_for_mode(false).await.expect("open app");
    app.set_antigravity_endpoints(Some(fixture_endpoints()))
        .await;

    save_connections(&[antigravity_conn_json(
        "acct-A",
        "AGY-DeadProxy",
        &["gemini-2.5-pro"],
        "tok-a",
        "rt-a",
        now() + 3600,
        Some("proj-a"),
        &format!("http://{dead_addr}"),
        Some("http://ip-probe.fixture.invalid/ip"),
    )]);

    let router = control::router(app.clone());
    let pinned_a = pinned_model_id("acct-A", "gemini-2.5-pro");

    // 1. Targeted connection test fails closed with proxy_ok == false & status == "proxy_unreachable".
    let probe_resp = router
        .clone()
        .oneshot(
            Request::post("/api/connections/acct-A/test")
                .header(header::AUTHORIZATION, format!("Bearer {}", app.token))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "check_ip": true }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(probe_resp.status(), StatusCode::OK);
    let probe_json = read_json_body(probe_resp).await;
    assert_eq!(probe_json["ok"], false);
    assert_eq!(probe_json["proxy_ok"], false);
    assert_eq!(probe_json["status"], "proxy_unreachable");
    assert_eq!(direct_hits.load(Ordering::SeqCst), 0);
    assert_eq!(ambient_proxy.hit_count(), 0);

    // 2. Pinned `/v1beta/models/...` inference fails closed with 502 BAD_GATEWAY.
    let infer_resp = router
        .oneshot(
            Request::post(format!("/v1beta/models/{pinned_a}:generateContent"))
                .header("x-goog-api-key", &app.api_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("must fail closed")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(infer_resp.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(direct_hits.load(Ordering::SeqCst), 0);
    assert_eq!(ambient_proxy.hit_count(), 0);

    // 3. Even targeting the reachable loopback direct upstream directly with strict loopback
    //    proxy enforcement (`bypass_loopback = false`) fails closed with 0 direct hits.
    let strict_policy = AccountNetworkPolicy {
        mode: EgressMode::DedicatedProxy {
            proxy_url: format!("http://{dead_addr}"),
        },
        strict_egress_lock: true,
        ip_probe_url: None,
    };
    let strict_client = app
        .proxy_clients
        .client_for_with_loopback(&strict_policy, &Config::default(), false, false)
        .expect("build strict client");
    let direct_attempt = strict_client
        .post(format!(
            "http://{}/v1internal:generateContent",
            direct_upstream.addr
        ))
        .body(sample_generate_body("direct check"))
        .send()
        .await;
    assert!(
        direct_attempt.is_err(),
        "dead dedicated proxy must never fall back to reachable direct upstream"
    );
    assert_eq!(direct_hits.load(Ordering::SeqCst), 0);
    assert_eq!(ambient_proxy.hit_count(), 0);
}

/// T3: Expiring Antigravity account (`expires_at = now + 60`, within 180s refresh margin).
/// 250ms idle wait triggers `0` calls to `/oauth2/token`; 8 concurrent requests trigger
/// **exactly 1** refresh call and all 8 requests succeed with the refreshed token persisted.
#[tokio::test]
async fn t3_lazy_refresh_single_flight_and_zero_background_polling() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t3-lazy-refresh");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");

    let refresh_hits = Arc::new(AtomicUsize::new(0));
    let infer_hits = Arc::new(AtomicUsize::new(0));
    let refresh_hits_srv = Arc::clone(&refresh_hits);
    let infer_hits_srv = Arc::clone(&infer_hits);

    let upstream = MockUpstream::start(Router::new().fallback(any(
        move |uri: Uri, headers: HeaderMap| {
            let refresh_hits = Arc::clone(&refresh_hits_srv);
            let infer_hits = Arc::clone(&infer_hits_srv);
            async move {
                match uri.path() {
                    "/oauth2/token" => {
                        refresh_hits.fetch_add(1, Ordering::SeqCst);
                        // Hold the refresh open briefly so all 8 concurrent callers contend on the mutex.
                        tokio::time::sleep(Duration::from_millis(60)).await;
                        Json(json!({
                            "access_token": "refreshed-access-tok",
                            "expires_in": 3600,
                            "token_type": "Bearer"
                        }))
                        .into_response()
                    }
                    "/v1internal:generateContent" => {
                        let auth = headers
                            .get(header::AUTHORIZATION)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        if auth != "Bearer refreshed-access-tok" {
                            return (
                                StatusCode::UNAUTHORIZED,
                                Json(json!({ "error": { "code": 401, "message": "stale token" } })),
                            )
                                .into_response();
                        }
                        infer_hits.fetch_add(1, Ordering::SeqCst);
                        Json(agy_ok_envelope("refreshed-ok", 4, 2)).into_response()
                    }
                    other => (StatusCode::NOT_FOUND, format!("unexpected path {other}"))
                        .into_response(),
                }
            }
        },
    )))
    .await;

    let proxy = MockHttpProxy::start("proxy-t3", Some(upstream.addr), None).await;

    let app = App::open_for_mode(false).await.expect("open app");
    app.set_antigravity_endpoints(Some(fixture_endpoints()))
        .await;

    let initial_exp = now() + 60;
    save_connections(&[antigravity_conn_json(
        "acct-A",
        "AGY-Expiring",
        &["gemini-2.5-pro"],
        "stale-access-tok",
        "rt-single-flight",
        initial_exp,
        Some("proj-cached"),
        &proxy.url(),
        None,
    )]);

    // 1. Idle 250ms: zero background polling to /oauth2/token.
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert_eq!(
        refresh_hits.load(Ordering::SeqCst),
        0,
        "idle wait must produce zero background refresh calls"
    );

    // 2. Fire 8 concurrent inference calls -> exactly 1 refresh call, all 8 succeed.
    let router = control::router(app.clone());
    let futs = (0..8).map(|idx| {
        let r = router.clone();
        let key = app.api_token.clone();
        async move {
            let resp = r
                .oneshot(
                    Request::post("/v1beta/models/gemini-2.5-pro:generateContent")
                        .header("x-goog-api-key", &key)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(sample_generate_body(&format!("burst-{idx}"))))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let payload = read_json_body(resp).await;
            assert_eq!(
                payload["candidates"][0]["content"]["parts"][0]["text"],
                "refreshed-ok"
            );
        }
    });
    join_all(futs).await;

    assert_eq!(
        refresh_hits.load(Ordering::SeqCst),
        1,
        "8 concurrent requests must trigger exactly 1 single-flight refresh"
    );
    assert_eq!(infer_hits.load(Ordering::SeqCst), 8);

    // 3. Refreshed token and updated expiry are persisted in keychain.
    let saved = load_connections();
    assert_eq!(saved.len(), 1);
    assert_eq!(saved[0]["key"], "refreshed-access-tok");
    let new_exp = saved[0]["antigravity"]["expires_at"]
        .as_i64()
        .expect("expires_at persisted");
    assert!(new_exp > initial_exp + 1800);
}

/// T4: Antigravity account with cached `project = "proj-cached"`. 5 consecutive inference calls
/// produce `0` calls to `:loadCodeAssist`, and every wrapped payload carries
/// `"project": "proj-cached"` and `"userAgent": "antigravity"`.
#[tokio::test]
async fn t4_project_cached_never_called_per_inference() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t4-project-cached");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");

    let load_code_assist_hits = Arc::new(AtomicUsize::new(0));
    let captured_bodies: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let lca_srv = Arc::clone(&load_code_assist_hits);
    let cap_srv = Arc::clone(&captured_bodies);

    let upstream = MockUpstream::start(Router::new().fallback(any(
        move |uri: Uri, body: Bytes| {
            let lca = Arc::clone(&lca_srv);
            let cap = Arc::clone(&cap_srv);
            async move {
                match uri.path() {
                    "/v1internal:loadCodeAssist" => {
                        lca.fetch_add(1, Ordering::SeqCst);
                        Json(json!({ "cloudaicompanionProject": { "id": "unexpected" } }))
                            .into_response()
                    }
                    "/v1internal:generateContent" => {
                        let parsed: Value =
                            serde_json::from_slice(&body).expect("valid wrapped Antigravity JSON");
                        cap.lock().unwrap().push(parsed);
                        Json(agy_ok_envelope("cached-proj-ok", 6, 3)).into_response()
                    }
                    other => (StatusCode::NOT_FOUND, format!("unexpected path {other}"))
                        .into_response(),
                }
            }
        },
    )))
    .await;

    let proxy = MockHttpProxy::start("proxy-t4", Some(upstream.addr), None).await;

    let app = App::open_for_mode(false).await.expect("open app");
    app.set_antigravity_endpoints(Some(fixture_endpoints()))
        .await;

    save_connections(&[antigravity_conn_json(
        "acct-A",
        "AGY-CachedProj",
        &["gemini-2.5-pro"],
        "tok-cached",
        "rt-cached",
        now() + 3600,
        Some("proj-cached"),
        &proxy.url(),
        None,
    )]);

    let router = control::router(app.clone());
    for idx in 0..5 {
        let resp = router
            .clone()
            .oneshot(
                Request::post("/v1beta/models/gemini-2.5-pro:generateContent")
                    .header("x-goog-api-key", &app.api_token)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(sample_generate_body(&format!("req-{idx}"))))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
    }

    assert_eq!(
        load_code_assist_hits.load(Ordering::SeqCst),
        0,
        ":loadCodeAssist must never be called when project is cached"
    );
    let bodies = captured_bodies.lock().unwrap();
    assert_eq!(bodies.len(), 5);
    for (idx, body) in bodies.iter().enumerate() {
        assert_eq!(
            body["project"], "proj-cached",
            "request {idx} must carry cached project"
        );
        assert_eq!(
            body["userAgent"], "antigravity",
            "request {idx} must carry userAgent=antigravity"
        );
    }
}

