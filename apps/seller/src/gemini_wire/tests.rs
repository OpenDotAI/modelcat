use super::{dispatch::parse_action_path, extract_session_key, AntigravityEndpoints};
use crate::{
    connections::{self, Connection},
    state::{now, App},
};
use axum::{
    body::{Body, Bytes},
    http::{header, HeaderMap, HeaderValue, Request, StatusCode, Uri},
    response::IntoResponse,
    routing::post,
    Json, Router,
};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};
use tower::ServiceExt;

#[test]
fn session_key_precedence_and_determinism() {
    let mut headers = HeaderMap::new();
    headers.insert("x-modelcat-session", HeaderValue::from_static("hdr-sess"));
    let body = json!({
        "sessionId": "body-sess",
        "contents": [{"role": "user", "parts": [{"text": "hello"}]}]
    });
    assert_eq!(extract_session_key(&headers, &body), "hdr-sess");

    let empty = HeaderMap::new();
    assert_eq!(extract_session_key(&empty, &body), "body-sess");

    let body_no_sess = json!({
        "contents": [{"role": "user", "parts": [{"text": "hello"}]}]
    });
    let k1 = extract_session_key(&empty, &body_no_sess);
    let k2 = extract_session_key(&empty, &body_no_sess);
    assert_eq!(k1, k2);
    assert!(k1.starts_with("c:"));
}

#[test]
fn parse_action_path_handles_pooled_and_pinned_ids() {
    assert_eq!(
        parse_action_path("gemini-2.5-pro:generateContent"),
        Some(("gemini-2.5-pro", "generateContent"))
    );
    assert_eq!(
        parse_action_path("connection/acct-1/deadbeef:streamGenerateContent"),
        Some(("connection/acct-1/deadbeef", "streamGenerateContent"))
    );
    assert_eq!(parse_action_path("no-colon"), None);
}

#[test]
fn v1beta_auth_prestream_failover_and_sse_unwrapping_work_offline() {
    crate::testenv::with_temp_data_dir("gemini-wire-e2e", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let agy_hits = Arc::new(AtomicUsize::new(0));
            let gem_hits = Arc::new(AtomicUsize::new(0));
            let agy_hits_srv = Arc::clone(&agy_hits);
            let gem_hits_srv = Arc::clone(&gem_hits);

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let mock_router = Router::new().fallback(post(move |uri: Uri, body: Bytes| {
                let agy_hits = Arc::clone(&agy_hits_srv);
                let gem_hits = Arc::clone(&gem_hits_srv);
                async move {
                    match uri.path() {
                        "/v1internal:generateContent" => {
                            let n = agy_hits.fetch_add(1, Ordering::SeqCst);
                            if n == 0 {
                                (
                                    StatusCode::TOO_MANY_REQUESTS,
                                    [(header::RETRY_AFTER, "120")],
                                    Json(json!({"error": {"code": 429, "message": "quota"}})),
                                )
                                    .into_response()
                            } else {
                                Json(json!({
                                    "response": {
                                        "candidates": [{"content": {"parts": [{"text": "from-agy"}]}}],
                                        "usageMetadata": {"promptTokenCount": 5, "candidatesTokenCount": 2}
                                    }
                                }))
                                .into_response()
                            }
                        }
                        "/v1internal:streamGenerateContent" => {
                            let chunk = json!({
                                "response": {
                                    "candidates": [{"content": {"parts": [{"text": "stream-ok"}]}}],
                                    "usageMetadata": {"promptTokenCount": 11, "candidatesTokenCount": 4}
                                }
                            });
                            let sse = format!("data: {chunk}\n\ndata: [DONE]\n\n");
                            ([(header::CONTENT_TYPE, "text/event-stream")], sse).into_response()
                        }
                        "/v1beta/models/gemini-2.5-pro:generateContent" => {
                            gem_hits.fetch_add(1, Ordering::SeqCst);
                            let parsed: Value = serde_json::from_slice(&body).unwrap_or_default();
                            if parsed.get("forceBad").is_some() {
                                return (
                                    StatusCode::BAD_REQUEST,
                                    Json(json!({"error": {"code": 400, "status": "INVALID_ARGUMENT", "message": "bad"}})),
                                )
                                    .into_response();
                            }
                            Json(json!({
                                "candidates": [{"content": {"parts": [{"text": "from-gemini-key"}]}}],
                                "usageMetadata": {"promptTokenCount": 7, "candidatesTokenCount": 3}
                            }))
                            .into_response()
                        }
                        other => (StatusCode::NOT_FOUND, format!("unexpected path {other}"))
                            .into_response(),
                    }
                }
            }));
            let server =
                tokio::spawn(async move { axum::serve(listener, mock_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            app.set_antigravity_endpoints(Some(AntigravityEndpoints {
                authorize_url: format!("http://{addr}/auth"),
                token_url: format!("http://{addr}/token"),
                control_base: format!("http://{addr}/v1internal"),
                inference_base: format!("http://{addr}/v1internal"),
            }))
            .await;

            let agy_conn: Connection = serde_json::from_value(json!({
                "id": "acct-agy",
                "label": "AGY",
                "base": format!("http://{addr}/v1internal"),
                "protocol": "antigravity",
                "models": ["gemini-2.5-pro"],
                "key": "agy-access",
                "antigravity": {
                    "refresh_token": "rt",
                    "expires_at": now() + 3600,
                    "email": "a@example.com",
                    "project": "proj-cached",
                    "project_resolved_at": now(),
                    "models_cached_at": now()
                },
                "network_policy": {
                    "mode": "direct",
                    "strict_egress_lock": true
                },
                "enabled": true
            }))
            .unwrap();
            let gem_conn: Connection = serde_json::from_value(json!({
                "id": "acct-gem",
                "label": "GemKey",
                "base": format!("http://{addr}"),
                "protocol": "gemini_api_key",
                "models": ["gemini-2.5-pro"],
                "key": "gem-secret",
                "network_policy": {
                    "mode": "direct",
                    "strict_egress_lock": true
                },
                "enabled": true
            }))
            .unwrap();
            let pinned_agy = agy_conn.model_id(0);
            connections::persist(&[agy_conn, gem_conn]).unwrap();

            let router = crate::control::router(app.clone());

            // 1. Auth checks: bad key -> 401; x-goog-api-key, ?key=, Bearer -> 200 on /v1beta/models.
            let bad = router
                .clone()
                .oneshot(
                    Request::get("/v1beta/models")
                        .header("x-goog-api-key", "wrong")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad.status(), StatusCode::UNAUTHORIZED);

            for req in [
                Request::get("/v1beta/models")
                    .header("x-goog-api-key", &app.api_token)
                    .body(Body::empty())
                    .unwrap(),
                Request::get(format!("/v1beta/models?key={}", app.api_token))
                    .body(Body::empty())
                    .unwrap(),
                Request::get("/v1beta/models/gemini-2.5-pro")
                    .header("authorization", format!("Bearer {}", app.api_token))
                    .body(Body::empty())
                    .unwrap(),
            ] {
                let resp = router.clone().oneshot(req).await.unwrap();
                assert_eq!(resp.status(), StatusCode::OK);
            }

            // 2. Unwrapped SSE streaming on pinned Antigravity account before cooldown.
            let sse = router
                .clone()
                .oneshot(
                    Request::post(format!(
                        "/v1beta/models/{pinned_agy}:streamGenerateContent?alt=sse"
                    ))
                    .header("x-goog-api-key", &app.api_token)
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({"contents":[{"role":"user","parts":[{"text":"stream"}]}]})
                            .to_string(),
                    ))
                    .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(sse.status(), StatusCode::OK);
            let sse_bytes = axum::body::to_bytes(sse.into_body(), 16384).await.unwrap();
            let sse_text = String::from_utf8(sse_bytes.to_vec()).unwrap();
            assert!(sse_text.contains("stream-ok"));
            assert!(!sse_text.contains("\"response\":"));

            // 3. Pooled request hits acct-agy (priority 0) -> gets 429 -> pre-stream failover to acct-gem!
            let resp = router
                .clone()
                .oneshot(
                    Request::post("/v1beta/models/gemini-2.5-pro:generateContent")
                        .header("x-goog-api-key", &app.api_token)
                        .header("x-modelcat-session", "sess-1")
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"contents":[{"role":"user","parts":[{"text":"hi"}]}]})
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = axum::body::to_bytes(resp.into_body(), 16384).await.unwrap();
            let payload: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(
                payload["candidates"][0]["content"]["parts"][0]["text"],
                "from-gemini-key"
            );
            assert_eq!(agy_hits.load(Ordering::SeqCst), 1);
            assert_eq!(gem_hits.load(Ordering::SeqCst), 1);

            // 4. Client 400 on acct-gem does NOT fail over.
            let bad_req = router
                .clone()
                .oneshot(
                    Request::post("/v1beta/models/gemini-2.5-pro:generateContent")
                        .header("x-goog-api-key", &app.api_token)
                        .header("x-modelcat-session", "sess-1")
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"forceBad":true,"contents":[{"role":"user","parts":[{"text":"hi"}]}]})
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad_req.status(), StatusCode::BAD_REQUEST);
            assert_eq!(agy_hits.load(Ordering::SeqCst), 1);

            // 5. Pinned request to cooling acct-agy returns 429 with Retry-After,
            //    while POST /api/connections/acct-agy/test bypasses cooldown and succeeds.
            let pinned_cooling = router
                .clone()
                .oneshot(
                    Request::post(format!("/v1beta/models/{pinned_agy}:generateContent"))
                        .header("x-goog-api-key", &app.api_token)
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"contents":[{"role":"user","parts":[{"text":"hi"}]}]})
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(pinned_cooling.status(), StatusCode::TOO_MANY_REQUESTS);
            assert!(pinned_cooling.headers().contains_key(header::RETRY_AFTER));

            let probe = router
                .oneshot(
                    Request::post("/api/connections/acct-agy/test")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"check_ip": false}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(probe.status(), StatusCode::OK);
            let probe_bytes = axum::body::to_bytes(probe.into_body(), 16384)
                .await
                .unwrap();
            let probe_json: Value = serde_json::from_slice(&probe_bytes).unwrap();
            assert_eq!(probe_json["ok"], true);
            assert_eq!(probe_json["status"], "healthy");
            assert_eq!(probe_json["project"], "proj-cached");
            assert!(probe_json["cooldown_until"].as_i64().is_some());
            assert_eq!(agy_hits.load(Ordering::SeqCst), 2);

            server.abort();
        });
    });
}
