use crate::helpers::*;
use axum::{
    body::{Body, Bytes},
    http::{header, HeaderMap, Request, StatusCode, Uri},
    response::IntoResponse,
    routing::any,
    Json, Router,
};
use channel_node::{
    connection_pool::PoolCandidate,
    control,
    state::{now, App},
};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc,
    },
    time::Duration,
};
use tower::ServiceExt;

/// T5: 2 pooled accounts (`acct-A`, `acct-B`) serving `gemini-2.5-pro`.
/// Requests 1–3 stick to `acct-A`; Request 4 gets `429` + `Retry-After: 120` from `acct-A`,
/// fails over pre-stream to `acct-B` (`200 OK`), cools `acct-A` (`resume_at >= now + 120`),
/// and Request 5 sticks to `acct-B`.
#[tokio::test]
async fn t5_sticky_session_affinity_and_prestream_429_failover() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t5-sticky-429");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");

    let hits_a = Arc::new(AtomicUsize::new(0));
    let hits_b = Arc::new(AtomicUsize::new(0));
    let fail_a_429 = Arc::new(AtomicBool::new(false));

    let hits_a_srv = Arc::clone(&hits_a);
    let hits_b_srv = Arc::clone(&hits_b);
    let fail_a_srv = Arc::clone(&fail_a_429);

    let upstream = MockUpstream::start(Router::new().fallback(any(
        move |uri: Uri, headers: HeaderMap| {
            let hits_a = Arc::clone(&hits_a_srv);
            let hits_b = Arc::clone(&hits_b_srv);
            let fail_a = Arc::clone(&fail_a_srv);
            async move {
                assert_eq!(uri.path(), "/v1internal:generateContent");
                let auth = headers
                    .get(header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                if auth == "Bearer tok-a" {
                    hits_a.fetch_add(1, Ordering::SeqCst);
                    if fail_a.load(Ordering::SeqCst) {
                        return (
                            StatusCode::TOO_MANY_REQUESTS,
                            [(header::RETRY_AFTER, "120")],
                            Json(json!({
                                "error": {
                                    "code": 429,
                                    "status": "RESOURCE_EXHAUSTED",
                                    "message": "rate limit exceeded"
                                }
                            })),
                        )
                            .into_response();
                    }
                    Json(agy_ok_envelope("from-acct-A", 5, 2)).into_response()
                } else if auth == "Bearer tok-b" {
                    hits_b.fetch_add(1, Ordering::SeqCst);
                    Json(agy_ok_envelope("from-acct-B", 5, 2)).into_response()
                } else {
                    StatusCode::UNAUTHORIZED.into_response()
                }
            }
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
    let send_s1 = |r: Router, key: String| async move {
        r.oneshot(
            Request::post("/v1beta/models/gemini-2.5-pro:generateContent")
                .header("x-goog-api-key", &key)
                .header("x-modelcat-session", "s1")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("same conversation")))
                .unwrap(),
        )
        .await
        .unwrap()
    };

    // Requests 1–3: all stick to acct-A.
    for i in 1..=3 {
        let resp = send_s1(router.clone(), app.api_token.clone()).await;
        assert_eq!(resp.status(), StatusCode::OK, "request {i} must succeed");
        let payload = read_json_body(resp).await;
        assert_eq!(
            payload["candidates"][0]["content"]["parts"][0]["text"],
            "from-acct-A"
        );
    }
    assert_eq!(hits_a.load(Ordering::SeqCst), 3);
    assert_eq!(hits_b.load(Ordering::SeqCst), 0);

    // Request 4: acct-A returns 429 + Retry-After: 120 -> seamless pre-stream failover to acct-B.
    fail_a_429.store(true, Ordering::SeqCst);
    let before_429 = now();
    let resp4 = send_s1(router.clone(), app.api_token.clone()).await;
    assert_eq!(resp4.status(), StatusCode::OK);
    let body4 = read_json_body(resp4).await;
    assert_eq!(
        body4["candidates"][0]["content"]["parts"][0]["text"],
        "from-acct-B"
    );
    assert_eq!(hits_a.load(Ordering::SeqCst), 4);
    assert_eq!(hits_b.load(Ordering::SeqCst), 1);

    // Verify acct-A lane entered cooldown with resume_at >= before_429 + 120.
    let acct_a_state = app
        .connection_pool
        .account_state("acct-A")
        .expect("acct-A pool state must exist");
    let lane_a = acct_a_state
        .lanes
        .get("gemini-2.5-pro")
        .expect("gemini-2.5-pro lane must exist");
    assert!(
        lane_a.resume_at >= before_429 + 120,
        "expected resume_at >= {}, got {}",
        before_429 + 120,
        lane_a.resume_at
    );

    // Request 5: sticks directly to acct-B without touching acct-A.
    let resp5 = send_s1(router.clone(), app.api_token.clone()).await;
    assert_eq!(resp5.status(), StatusCode::OK);
    let body5 = read_json_body(resp5).await;
    assert_eq!(
        body5["candidates"][0]["content"]["parts"][0]["text"],
        "from-acct-B"
    );
    assert_eq!(hits_a.load(Ordering::SeqCst), 4);
    assert_eq!(hits_b.load(Ordering::SeqCst), 2);
}

/// T6: (a) `503` on `acct-A` fails over pre-stream to `acct-B` (`200 OK`) and gives `acct-A`
/// a short handoff cooldown (`fail_streak == 0`). (b) `400 INVALID_ARGUMENT` on `acct-B`
/// returns `400` directly without failing over to `acct-A` (`0` calls to `acct-A`, even when
/// `acct-A` is completely healthy and eligible on that lane).
#[tokio::test]
async fn t6_prestream_5xx_failover_and_client_400_no_failover() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t6-5xx-400");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");

    let hits_a_pro = Arc::new(AtomicUsize::new(0));
    let hits_b_pro = Arc::new(AtomicUsize::new(0));
    let hits_a_flash = Arc::new(AtomicUsize::new(0));
    let hits_b_flash = Arc::new(AtomicUsize::new(0));
    let return_400_on_b = Arc::new(AtomicBool::new(false));

    let ha_pro = Arc::clone(&hits_a_pro);
    let hb_pro = Arc::clone(&hits_b_pro);
    let ha_flash = Arc::clone(&hits_a_flash);
    let hb_flash = Arc::clone(&hits_b_flash);
    let b_400 = Arc::clone(&return_400_on_b);

    let upstream = MockUpstream::start(Router::new().fallback(any(
        move |uri: Uri, headers: HeaderMap, body: Bytes| {
            let ha_pro = Arc::clone(&ha_pro);
            let hb_pro = Arc::clone(&hb_pro);
            let ha_flash = Arc::clone(&ha_flash);
            let hb_flash = Arc::clone(&hb_flash);
            let b_400 = Arc::clone(&b_400);
            async move {
                assert_eq!(uri.path(), "/v1internal:generateContent");
                let parsed: Value = serde_json::from_slice(&body).unwrap_or_default();
                let model = parsed["model"].as_str().unwrap_or("");
                let auth = headers
                    .get(header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");

                match (auth, model) {
                    ("Bearer tok-a", "gemini-2.5-pro") => {
                        ha_pro.fetch_add(1, Ordering::SeqCst);
                        (
                            StatusCode::SERVICE_UNAVAILABLE,
                            Json(json!({
                                "error": {
                                    "code": 503,
                                    "status": "UNAVAILABLE",
                                    "message": "temporary upstream outage"
                                }
                            })),
                        )
                            .into_response()
                    }
                    ("Bearer tok-b", "gemini-2.5-pro") => {
                        hb_pro.fetch_add(1, Ordering::SeqCst);
                        if b_400.load(Ordering::SeqCst) {
                            return (
                                StatusCode::BAD_REQUEST,
                                Json(json!({
                                    "error": {
                                        "code": 400,
                                        "status": "INVALID_ARGUMENT",
                                        "message": "malformed contents"
                                    }
                                })),
                            )
                                .into_response();
                        }
                        Json(agy_ok_envelope("pro-from-B", 5, 2)).into_response()
                    }
                    ("Bearer tok-a", "gemini-2.5-flash") => {
                        ha_flash.fetch_add(1, Ordering::SeqCst);
                        Json(agy_ok_envelope("flash-from-A", 5, 2)).into_response()
                    }
                    ("Bearer tok-b", "gemini-2.5-flash") => {
                        hb_flash.fetch_add(1, Ordering::SeqCst);
                        if b_400.load(Ordering::SeqCst) {
                            return (
                                StatusCode::BAD_REQUEST,
                                Json(json!({
                                    "error": {
                                        "code": 400,
                                        "status": "INVALID_ARGUMENT",
                                        "message": "bad flash payload"
                                    }
                                })),
                            )
                                .into_response();
                        }
                        Json(agy_ok_envelope("flash-from-B", 5, 2)).into_response()
                    }
                    _ => StatusCode::UNAUTHORIZED.into_response(),
                }
            }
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
            &["gemini-2.5-pro", "gemini-2.5-flash"],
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
            &["gemini-2.5-pro", "gemini-2.5-flash"],
            "tok-b",
            "rt-b",
            exp,
            Some("proj-b"),
            &proxy_b.url(),
            None,
        ),
    ]);

    let router = control::router(app.clone());

    // (a) 503 on acct-A fails over to acct-B -> client gets 200 OK.
    let before_503 = now();
    let resp_a = router
        .clone()
        .oneshot(
            Request::post("/v1beta/models/gemini-2.5-pro:generateContent")
                .header("x-goog-api-key", &app.api_token)
                .header("x-modelcat-session", "sess-5xx")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("trigger 503 failover")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_a.status(), StatusCode::OK);
    let body_a = read_json_body(resp_a).await;
    assert_eq!(
        body_a["candidates"][0]["content"]["parts"][0]["text"],
        "pro-from-B"
    );
    assert_eq!(hits_a_pro.load(Ordering::SeqCst), 1);
    assert_eq!(hits_b_pro.load(Ordering::SeqCst), 1);

    // acct-A got a short handoff cooldown (~30s), NOT an escalated fail_streak breaker.
    let state_a = app
        .connection_pool
        .account_state("acct-A")
        .expect("acct-A state");
    let lane_a_pro = state_a.lanes.get("gemini-2.5-pro").expect("pro lane");
    assert_eq!(
        lane_a_pro.fail_streak, 0,
        "handed-off 503 must not advance fail_streak"
    );
    let cd = lane_a_pro
        .cooldown_until
        .expect("short handoff cooldown must be set");
    assert!(cd >= before_503 + 25 && cd <= before_503 + 40);
    assert!(
        state_a.account_cooldown_until.is_none(),
        "503 handoff must stay lane-scoped"
    );

    // (b.1) 400 INVALID_ARGUMENT on sticky acct-B (gemini-2.5-pro) returns 400 directly with 0 new calls to acct-A.
    return_400_on_b.store(true, Ordering::SeqCst);
    let resp_400_pro = router
        .clone()
        .oneshot(
            Request::post("/v1beta/models/gemini-2.5-pro:generateContent")
                .header("x-goog-api-key", &app.api_token)
                .header("x-modelcat-session", "sess-5xx")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("invalid pro payload")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_400_pro.status(), StatusCode::BAD_REQUEST);
    let body_400_pro = read_json_body(resp_400_pro).await;
    assert_eq!(body_400_pro["error"]["status"], "INVALID_ARGUMENT");
    assert_eq!(hits_a_pro.load(Ordering::SeqCst), 1);
    assert_eq!(hits_b_pro.load(Ordering::SeqCst), 2);

    // (b.2) Prove 400 INVALID_ARGUMENT on acct-B does NOT fail over even when acct-A IS 100% healthy!
    //       Seed sticky affinity for ("sess-400-flash", "gemini-2.5-flash") onto acct-B while acct-A is completely healthy.
    let flash_candidates = vec![PoolCandidate {
        id: "acct-B".into(),
        label: "AGY-B".into(),
        protocol: "antigravity".into(),
        models: vec!["gemini-2.5-flash".into()],
        enabled: true,
        priority: 0,
    }];
    let (_, mut lease) = app
        .connection_pool
        .acquire(
            &flash_candidates,
            "gemini-2.5-flash",
            Some("sess-400-flash"),
            None,
            &HashSet::new(),
            now(),
        )
        .expect("acquire acct-B flash lease");
    app.connection_pool
        .record_success(&mut lease, Some("sess-400-flash"), now());

    let resp_400_flash = router
        .oneshot(
            Request::post("/v1beta/models/gemini-2.5-flash:generateContent")
                .header("x-goog-api-key", &app.api_token)
                .header("x-modelcat-session", "sess-400-flash")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("invalid flash payload")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_400_flash.status(), StatusCode::BAD_REQUEST);
    let body_400_flash = read_json_body(resp_400_flash).await;
    assert_eq!(body_400_flash["error"]["status"], "INVALID_ARGUMENT");
    assert_eq!(
        hits_b_flash.load(Ordering::SeqCst),
        1,
        "acct-B must handle the 400 request"
    );
    assert_eq!(
        hits_a_flash.load(Ordering::SeqCst),
        0,
        "client 400 MUST NOT fail over to healthy acct-A"
    );

    // Client 400 must not cool down acct-B either.
    let state_b = app
        .connection_pool
        .account_state("acct-B")
        .expect("acct-B state");
    assert!(state_b.account_cooldown_until.is_none());
    assert!(state_b
        .lanes
        .get("gemini-2.5-flash")
        .is_none_or(|l| l.cooldown_until.is_none()));
}

/// T7: Mixed Antigravity + GeminiApiKey pool.
/// - `GET /v1beta/models` exposes pooled raw model name (`models/gemini-2.5-pro`).
/// - Verifies `x-goog-api-key`, `?key=`, `Authorization: Bearer`, and bad key `401`.
/// - `:streamGenerateContent?alt=sse` cleanly unwraps Antigravity SSE to native Gemini SSE
///   and meters `usageMetadata` into `LocalRecord`.
/// - `:countTokens` works for both Antigravity and GeminiApiKey.
#[tokio::test]
async fn t7_gemini_native_wire_auth_and_sse_streaming() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t7-gemini-wire");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");

    let upstream = MockUpstream::start(Router::new().fallback(any(
        |uri: Uri, headers: HeaderMap, body: Bytes| async move {
            match uri.path() {
                "/v1internal:streamGenerateContent" => {
                    assert_eq!(headers[header::AUTHORIZATION], "Bearer agy-tok");
                    let chunk1 = json!({
                        "response": {
                            "candidates": [{
                                "content": { "role": "model", "parts": [{ "text": "hello " }] }
                            }]
                        }
                    });
                    let chunk2 = json!({
                        "response": {
                            "candidates": [{
                                "content": { "role": "model", "parts": [{ "text": "world" }] }
                            }],
                            "usageMetadata": {
                                "promptTokenCount": 19,
                                "candidatesTokenCount": 7,
                                "cachedContentTokenCount": 3
                            }
                        }
                    });
                    let sse = format!("data: {chunk1}\n\ndata: {chunk2}\n\ndata: [DONE]\n\n");
                    ([(header::CONTENT_TYPE, "text/event-stream")], sse).into_response()
                }
                "/v1internal:countTokens" => {
                    assert_eq!(headers[header::AUTHORIZATION], "Bearer agy-tok");
                    let parsed: Value = serde_json::from_slice(&body).unwrap();
                    assert_eq!(parsed["project"], "proj-agy");
                    Json(json!({ "response": { "totalTokens": 42 } })).into_response()
                }
                "/v1beta/models/gemini-2.5-flash:countTokens" => {
                    assert_eq!(headers["x-goog-api-key"], "gem-api-secret");
                    Json(json!({ "totalTokens": 15 })).into_response()
                }
                other => {
                    (StatusCode::NOT_FOUND, format!("unexpected path {other}")).into_response()
                }
            }
        },
    )))
    .await;

    let proxy = MockHttpProxy::start("proxy-t7", Some(upstream.addr), None).await;

    let app = App::open_for_mode(false).await.expect("open app");
    app.set_antigravity_endpoints(Some(fixture_endpoints()))
        .await;

    save_connections(&[
        antigravity_conn_json(
            "acct-agy",
            "AGY-Main",
            &["gemini-2.5-pro"],
            "agy-tok",
            "rt-agy",
            now() + 3600,
            Some("proj-agy"),
            &proxy.url(),
            None,
        ),
        gemini_conn_json(
            "acct-gem",
            "Gemini-Key",
            "http://generativelanguage.fixture.invalid",
            &["gemini-2.5-pro", "gemini-2.5-flash"],
            "gem-api-secret",
            Some(&proxy.url()),
        ),
    ]);

    let router = control::router(app.clone());

    // 1. Auth checks: bad key -> 401; x-goog-api-key, ?key=, Authorization: Bearer -> 200.
    let bad_resp = router
        .clone()
        .oneshot(
            Request::get("/v1beta/models")
                .header("x-goog-api-key", "definitely-wrong-key")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_resp.status(), StatusCode::UNAUTHORIZED);

    let list_hdr = router
        .clone()
        .oneshot(
            Request::get("/v1beta/models")
                .header("x-goog-api-key", &app.api_token)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list_hdr.status(), StatusCode::OK);
    let models_json = read_json_body(list_hdr).await;
    let model_names: Vec<&str> = models_json["models"]
        .as_array()
        .expect("models array")
        .iter()
        .filter_map(|m| m["name"].as_str())
        .collect();
    assert!(
        model_names.contains(&"models/gemini-2.5-pro"),
        "colliding raw model must remain exposed in /v1beta/models: {model_names:?}"
    );
    assert!(model_names.contains(&"models/gemini-2.5-flash"));

    let list_query = router
        .clone()
        .oneshot(
            Request::get(format!("/v1beta/models?key={}", app.api_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list_query.status(), StatusCode::OK);

    let get_bearer = router
        .clone()
        .oneshot(
            Request::get("/v1beta/models/gemini-2.5-pro")
                .header(header::AUTHORIZATION, format!("Bearer {}", app.api_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(get_bearer.status(), StatusCode::OK);
    let get_json = read_json_body(get_bearer).await;
    assert_eq!(get_json["name"], "models/gemini-2.5-pro");

    // 2. `:streamGenerateContent?alt=sse` unwraps Antigravity SSE cleanly and meters usageMetadata.
    let sse_resp = router
        .clone()
        .oneshot(
            Request::post("/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse")
                .header("x-goog-api-key", &app.api_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("stream test")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(sse_resp.status(), StatusCode::OK);
    let content_type = sse_resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(
        content_type.contains("text/event-stream"),
        "expected text/event-stream, got {content_type:?}"
    );
    let req_id = sse_resp
        .headers()
        .get("x-modelcat-request-id")
        .and_then(|v| v.to_str().ok())
        .expect("x-modelcat-request-id header")
        .to_owned();

    let sse_bytes = axum::body::to_bytes(sse_resp.into_body(), 64 * 1024)
        .await
        .unwrap();
    let sse_text = String::from_utf8(sse_bytes.to_vec()).unwrap();
    assert!(sse_text.contains("hello "));
    assert!(sse_text.contains("world"));
    assert!(sse_text.contains("\"candidates\""));
    assert!(
        !sse_text.contains("\"response\":"),
        "Antigravity outer envelope must be unwrapped from native Gemini SSE: {sse_text}"
    );

    // Wait briefly for `trace_response` background task to persist metered LocalRecord.
    let mut metered = None;
    for _ in 0..40 {
        let found = app
            .records
            .lock()
            .unwrap()
            .iter()
            .find(|r| r.id == req_id)
            .cloned();
        if let Some(rec) = found {
            metered = Some(rec);
            break;
        }
        tokio::time::sleep(Duration::from_millis(15)).await;
    }
    let rec = metered.expect("LocalRecord must be metered for SSE response");
    assert_eq!(rec.input_tokens, 19);
    assert_eq!(rec.output_tokens, 7);
    assert_eq!(rec.cache_tokens, 3);

    // 3. `:countTokens` works on both Antigravity (`Bearer`) and GeminiApiKey (`?key=`).
    let ct_agy = router
        .clone()
        .oneshot(
            Request::post("/v1beta/models/gemini-2.5-pro:countTokens")
                .header(header::AUTHORIZATION, format!("Bearer {}", app.api_token))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("count agy")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ct_agy.status(), StatusCode::OK);
    let ct_agy_json = read_json_body(ct_agy).await;
    assert_eq!(ct_agy_json["totalTokens"], 42);

    let ct_gem = router
        .oneshot(
            Request::post(format!(
                "/v1beta/models/gemini-2.5-flash:countTokens?key={}",
                app.api_token
            ))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(sample_generate_body("count gem")))
            .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ct_gem.status(), StatusCode::OK);
    let ct_gem_json = read_json_body(ct_gem).await;
    assert_eq!(ct_gem_json["totalTokens"], 15);
}

