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

#[test]
fn strip_gemini_model_prefix_only_strips_exact_modelcat_prefix() {
    use super::strip_gemini_model_prefix;

    assert_eq!(
        strip_gemini_model_prefix("modelcat/models/claude-opus-5-5-high"),
        "claude-opus-5-5-high"
    );
    assert_eq!(
        strip_gemini_model_prefix("/modelcat/models/gemini-2.5-pro"),
        "gemini-2.5-pro"
    );
    assert_eq!(
        strip_gemini_model_prefix("modelcat/models/models/claude-opus-5-5-high"),
        "claude-opus-5-5-high"
    );
    assert_eq!(
        strip_gemini_model_prefix("modelcat/models/connection/acct-1/deadbeef"),
        "connection/acct-1/deadbeef"
    );
    assert_eq!(strip_gemini_model_prefix("models/gemini-4-neon"), "gemini-4-neon");
    assert_eq!(strip_gemini_model_prefix("gemini-4-neon"), "gemini-4-neon");
    assert_eq!(strip_gemini_model_prefix("modelcat/models/"), "");

    // Security invariant: NEVER strip arbitrary `<host>/models/` prefixes or double-strip.
    assert_eq!(
        strip_gemini_model_prefix("evil.com/models/claude-opus-5-5-high"),
        "evil.com/models/claude-opus-5-5-high"
    );
    assert_eq!(
        strip_gemini_model_prefix("modelcat/models/modelcat/models/claude-opus-5-5-high"),
        "modelcat/models/claude-opus-5-5-high"
    );
    assert_eq!(
        strip_gemini_model_prefix("modelcat/models/evil.com/models/claude-opus-5-5-high"),
        "evil.com/models/claude-opus-5-5-high"
    );
}

#[test]
fn modelcat_custom_prefix_dispatches_all_methods_and_scopes_and_rejects_foreign_hosts() {
    use std::sync::Mutex;

    crate::testenv::with_temp_data_dir("gemini-wire-custom-prefix", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let agy_seen: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
            let cat_seen: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
            let agy_seen_srv = Arc::clone(&agy_seen);
            let cat_seen_srv = Arc::clone(&cat_seen);

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let mock_router = Router::new().fallback(post(move |uri: Uri, body: Bytes| {
                let agy_seen = Arc::clone(&agy_seen_srv);
                let cat_seen = Arc::clone(&cat_seen_srv);
                async move {
                    let path = uri.path().to_owned();
                    let parsed: Value = serde_json::from_slice(&body).unwrap_or_default();
                    match path.as_str() {
                        "/v1internal:streamGenerateContent" => {
                            let model = parsed["model"].as_str().unwrap_or_default().to_owned();
                            agy_seen
                                .lock()
                                .unwrap()
                                .push(("streamGenerateContent".into(), model));
                            let chunk = json!({
                                "response": {
                                    "candidates": [{"content": {"role": "model", "parts": [{"text": "PONG-AGY-SSE"}]}, "finishReason": "STOP"}]
                                }
                            });
                            let sse = format!("data: {chunk}\n\n");
                            ([(header::CONTENT_TYPE, "text/event-stream")], sse).into_response()
                        }
                        "/v1internal:generateContent" => {
                            let model = parsed["model"].as_str().unwrap_or_default().to_owned();
                            agy_seen
                                .lock()
                                .unwrap()
                                .push(("generateContent".into(), model));
                            Json(json!({
                                "response": {
                                    "candidates": [{"content": {"role": "model", "parts": [{"text": "PONG-AGY-UNARY"}]}, "finishReason": "STOP"}]
                                }
                            }))
                            .into_response()
                        }
                        "/v1internal:countTokens" => {
                            let model = parsed["request"]["model"]
                                .as_str()
                                .unwrap_or_default()
                                .to_owned();
                            agy_seen
                                .lock()
                                .unwrap()
                                .push(("countTokens".into(), model));
                            Json(json!({"totalTokens": 42})).into_response()
                        }
                        p if p.starts_with("/v1beta/models/") => {
                            cat_seen.lock().unwrap().push(p.to_owned());
                            if p.ends_with(":streamGenerateContent") {
                                let chunk = json!({
                                    "candidates": [{"content": {"role": "model", "parts": [{"text": "PONG-CAT-SSE"}]}, "finishReason": "STOP"}]
                                });
                                let sse = format!("data: {chunk}\n\n");
                                ([(header::CONTENT_TYPE, "text/event-stream")], sse).into_response()
                            } else {
                                Json(json!({
                                    "candidates": [{"content": {"role": "model", "parts": [{"text": "PONG-CAT-UNARY"}]}, "finishReason": "STOP"}]
                                }))
                                .into_response()
                            }
                        }
                        other => (StatusCode::NOT_FOUND, format!("unexpected {other}")).into_response(),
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
                "id": "acct-agy-custom",
                "label": "LocalAGY",
                "base": format!("http://{addr}/v1internal"),
                "protocol": "antigravity",
                "models": ["claude-opus-5-5-high", "gemini-2.5-pro"],
                "key": "agy-access",
                "antigravity": {
                    "refresh_token": "rt",
                    "expires_at": now() + 3600,
                    "email": "custom@example.com",
                    "project": "proj-custom",
                    "project_resolved_at": now(),
                    "models_cached_at": now()
                },
                "network_policy": {"mode": "direct", "strict_egress_lock": true},
                "enabled": true
            }))
            .unwrap();
            let cat_conn: Connection = serde_json::from_value(json!({
                "id": "acct-cat-custom",
                "label": "CAT",
                "base": format!("http://{addr}"),
                "protocol": "cat_platform",
                "cat_key_mode": "override",
                "key": "",
                "models": [],
                "cat_models": [
                    {
                        "route_id": "self-opus",
                        "model": "claude-opus-5-5-high",
                        "invoke_model": "my/claude-opus-5-5-high",
                        "wire": "gemini",
                        "source": "self_free",
                        "online": true,
                        "available": true
                    },
                    {
                        "route_id": "paid-opus",
                        "model": "claude-opus-5-5-high",
                        "invoke_model": "claude-opus-5-5-high",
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
                &connections::cat_platform_key_ref("acct-cat-custom"),
                "sk-cat-custom",
            )
            .unwrap();
            connections::persist(&[agy_conn, cat_conn]).unwrap();

            let router = crate::control::router(app.clone());
            let body_payload = json!({
                "contents": [{"role": "user", "parts": [{"text": "say PONG"}]}],
                "generationConfig": {"maxOutputTokens": 65536, "thinkingConfig": {"includeThoughts": true, "thinkingBudget": -1}}
            })
            .to_string();

            // 1. Default route: :streamGenerateContent, :generateContent, :countTokens, and GET.
            for (path, expected_substr) in [
                (
                    "/v1beta/models/modelcat/models/claude-opus-5-5-high:streamGenerateContent?alt=sse",
                    "PONG-AGY-SSE",
                ),
                (
                    "/v1beta/models/modelcat/models/claude-opus-5-5-high:generateContent",
                    "PONG-AGY-UNARY",
                ),
                (
                    "/v1beta/models/modelcat/models/claude-opus-5-5-high:countTokens",
                    "42",
                ),
                (
                    "/r/pin/acct-agy-custom/v1beta/models/modelcat/models/claude-opus-5-5-high:streamGenerateContent?alt=sse",
                    "PONG-AGY-SSE",
                ),
                (
                    "/r/pin/acct-agy-custom/v1beta/models/modelcat/models/claude-opus-5-5-high:countTokens",
                    "42",
                ),
                (
                    "/r/auto/v1beta/models/modelcat/models/claude-opus-5-5-high:streamGenerateContent?alt=sse",
                    "PONG-AGY-SSE",
                ),
                (
                    "/r/my/v1beta/models/modelcat/models/claude-opus-5-5-high:streamGenerateContent?alt=sse",
                    "PONG-CAT-SSE",
                ),
                (
                    "/r/cat/v1beta/models/modelcat/models/claude-opus-5-5-high:generateContent",
                    "PONG-CAT-UNARY",
                ),
            ] {
                let resp = router
                    .clone()
                    .oneshot(
                        Request::post(path)
                            .header("x-goog-api-key", &app.api_token)
                            .header("content-type", "application/json")
                            .body(Body::from(body_payload.clone()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp.status(), StatusCode::OK, "POST {path} failed");
                let bytes = axum::body::to_bytes(resp.into_body(), 16384).await.unwrap();
                let text = String::from_utf8_lossy(&bytes);
                assert!(
                    text.contains(expected_substr),
                    "POST {path} expected '{expected_substr}', got: {text}"
                );
            }

            let get_custom = router
                .clone()
                .oneshot(
                    Request::get("/r/my/v1beta/models/modelcat/models/claude-opus-5-5-high")
                        .header("x-goog-api-key", &app.api_token)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(get_custom.status(), StatusCode::OK);

            // Verify upstream received clean stripped model names.
            assert_eq!(
                agy_seen.lock().unwrap().as_slice(),
                &[
                    ("streamGenerateContent".into(), "claude-opus-5-5-high".into()),
                    ("generateContent".into(), "claude-opus-5-5-high".into()),
                    ("countTokens".into(), "models/claude-opus-5-5-high".into()),
                    ("streamGenerateContent".into(), "claude-opus-5-5-high".into()),
                    ("countTokens".into(), "models/claude-opus-5-5-high".into()),
                    ("streamGenerateContent".into(), "claude-opus-5-5-high".into()),
                ]
            );
            assert_eq!(
                cat_seen.lock().unwrap().as_slice(),
                &[
                    "/v1beta/models/my/claude-opus-5-5-high:streamGenerateContent",
                    "/v1beta/models/claude-opus-5-5-high:generateContent",
                ]
            );

            // 2. Security tests: foreign host prefixes and cross-scope escapes MUST return 404.
            for forbidden_post in [
                "/v1beta/models/evil.com/models/claude-opus-5-5-high:streamGenerateContent?alt=sse",
                "/r/my/v1beta/models/evil.com/models/claude-opus-5-5-high:streamGenerateContent?alt=sse",
                "/r/pin/acct-agy-custom/v1beta/models/evil.com/models/claude-opus-5-5-high:generateContent",
                "/r/my/v1beta/models/modelcat/models/cat/claude-opus-5-5-high:generateContent",
                "/v1beta/models/modelcat/models/:generateContent",
            ] {
                let resp = router
                    .clone()
                    .oneshot(
                        Request::post(forbidden_post)
                            .header("x-goog-api-key", &app.api_token)
                            .header("content-type", "application/json")
                            .body(Body::from(body_payload.clone()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(
                    resp.status(),
                    StatusCode::NOT_FOUND,
                    "expected 404 for {forbidden_post}"
                );
            }

            let forbidden_get = router
                .clone()
                .oneshot(
                    Request::get("/v1beta/models/evil.com/models/claude-opus-5-5-high")
                        .header("x-goog-api-key", &app.api_token)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(forbidden_get.status(), StatusCode::NOT_FOUND);

            server.abort();
        });
    });
}

/// Real `agy` CLI end-to-end integration test against a live local ModelCat Axum router
/// and mock Antigravity + CAT upstreams. Marked `#[ignore]` so CI without `agy` installed
/// never fails; run locally via:
/// `cargo test --lib real_agy_cli_custom_model_passthrough_e2e -- --ignored --nocapture`
#[test]
#[ignore = "requires local /Users/creek/.local/bin/agy binary"]
fn real_agy_cli_custom_model_passthrough_e2e() {
    use std::path::Path;
    use std::process::Command;
    use std::sync::Mutex;

    let agy_bin = std::env::var("AGY_BIN")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "/Users/creek/.local/bin/agy".to_owned());
    assert!(
        Path::new(&agy_bin).is_file(),
        "real agy binary not found at {agy_bin}"
    );

    crate::testenv::with_temp_data_dir("real-agy-cli-e2e", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let agy_requests: Arc<Mutex<Vec<(String, Value)>>> = Arc::new(Mutex::new(Vec::new()));
            let cat_requests: Arc<Mutex<Vec<(String, Value)>>> = Arc::new(Mutex::new(Vec::new()));
            let agy_srv = Arc::clone(&agy_requests);
            let cat_srv = Arc::clone(&cat_requests);

            // 1. Bind mock upstream serving both Antigravity v1internal and CAT v1beta.
            let upstream_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let upstream_addr = upstream_listener.local_addr().unwrap();
            let upstream_router = Router::new().fallback(post(move |uri: Uri, body: Bytes| {
                let agy_srv = Arc::clone(&agy_srv);
                let cat_srv = Arc::clone(&cat_srv);
                async move {
                    let path = uri.path().to_owned();
                    let parsed: Value = serde_json::from_slice(&body).unwrap_or_default();
                    if path == "/v1internal:streamGenerateContent" {
                        let model = parsed["model"].as_str().unwrap_or_default().to_owned();
                        agy_srv.lock().unwrap().push((model.clone(), parsed));
                        let chunk = json!({
                            "response": {
                                "candidates": [{
                                    "content": {"role": "model", "parts": [{"text": format!("PONG_DIRECT_{model}")}]},
                                    "finishReason": "STOP"
                                }],
                                "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 4, "totalTokenCount": 14}
                            }
                        });
                        let sse = format!("data: {chunk}\n\n");
                        ([(header::CONTENT_TYPE, "text/event-stream")], sse).into_response()
                    } else if path.starts_with("/v1beta/models/") {
                        cat_srv.lock().unwrap().push((path.clone(), parsed));
                        let chunk = json!({
                            "candidates": [{
                                "content": {"role": "model", "parts": [{"text": format!("PONG_CAT_{path}")}]},
                                "finishReason": "STOP"
                            }],
                            "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 4, "totalTokenCount": 14}
                        });
                        let sse = format!("data: {chunk}\n\n");
                        ([(header::CONTENT_TYPE, "text/event-stream")], sse).into_response()
                    } else {
                        (StatusCode::NOT_FOUND, format!("unexpected upstream {path}"))
                            .into_response()
                    }
                }
            }));
            let upstream_task = tokio::spawn(async move {
                axum::serve(upstream_listener, upstream_router).await.unwrap();
            });

            // 2. Configure App + connections and bind live ModelCat local_router.
            let app = App::open_for_mode(false).await.unwrap();
            app.set_antigravity_endpoints(Some(AntigravityEndpoints {
                authorize_url: format!("http://{upstream_addr}/auth"),
                token_url: format!("http://{upstream_addr}/token"),
                control_base: format!("http://{upstream_addr}/v1internal"),
                inference_base: format!("http://{upstream_addr}/v1internal"),
            }))
            .await;

            let agy_conn: Connection = serde_json::from_value(json!({
                "id": "acct-real-agy",
                "label": "LocalAGY",
                "base": format!("http://{upstream_addr}/v1internal"),
                "protocol": "antigravity",
                "models": ["claude-opus-5-5-high", "gemini-2.5-pro", "gemini-4-neon-high"],
                "key": "agy-access",
                "antigravity": {
                    "refresh_token": "rt",
                    "expires_at": now() + 3600,
                    "email": "e2e@example.com",
                    "project": "proj-e2e",
                    "project_resolved_at": now(),
                    "models_cached_at": now()
                },
                "network_policy": {"mode": "direct", "strict_egress_lock": true},
                "enabled": true
            }))
            .unwrap();
            let cat_conn: Connection = serde_json::from_value(json!({
                "id": "acct-real-cat",
                "label": "CAT",
                "base": format!("http://{upstream_addr}"),
                "protocol": "cat_platform",
                "cat_key_mode": "override",
                "key": "",
                "models": [],
                "cat_models": [
                    {
                        "route_id": "self-opus",
                        "model": "claude-opus-5-5-high",
                        "invoke_model": "my/claude-opus-5-5-high",
                        "wire": "gemini",
                        "source": "self_free",
                        "online": true,
                        "available": true
                    },
                    {
                        "route_id": "self-g25",
                        "model": "gemini-2.5-pro",
                        "invoke_model": "my/gemini-2.5-pro",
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
                    }
                ],
                "enabled": true
            }))
            .unwrap();
            crate::keychain::set(
                &connections::cat_platform_key_ref("acct-real-cat"),
                "sk-cat-e2e",
            )
            .unwrap();
            connections::persist(&[agy_conn, cat_conn]).unwrap();

            let gw_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let gw_addr = gw_listener.local_addr().unwrap();
            let gw_router = crate::control::local_router(app.clone());
            let gw_task = tokio::spawn(async move {
                axum::serve(gw_listener, gw_router).await.unwrap();
            });

            let gw_base = format!("http://{gw_addr}");
            let workdir = std::env::temp_dir().join(format!(
                "modelcat-real-agy-e2e-{}",
                uuid::Uuid::new_v4().simple()
            ));
            std::fs::create_dir_all(&workdir).unwrap();

            // Helper to execute real `agy` using the EXACT AgyLaunchPlan produced by ModelCat.
            let run_real_agy = |model_arg: &str| {
                let plan = crate::agy_launcher::build_launch_plan(
                    &workdir,
                    &gw_base,
                    &app.api_token,
                    Some(model_arg),
                    &[
                        "-p".to_owned(),
                        "say PONG".to_owned(),
                        "--disable-slash-commands".to_owned(),
                        "--print-timeout".to_owned(),
                        "15s".to_owned(),
                    ],
                )
                .unwrap();
                let output = Command::new(&agy_bin)
                    .args(&plan.argv[1..])
                    .current_dir(&workdir)
                    .envs(&plan.env)
                    .output()
                    .expect("spawn real agy");
                (plan, output)
            };

            // Case A: Direct Antigravity OAuth pinned `claude-opus-5-5-high`
            // (exercises full real agy tool schemas through antigravity::request!)
            let (plan_direct, out_direct) = run_real_agy("pin/localagy/claude-opus-5-5-high");
            assert!(
                out_direct.status.success(),
                "direct claude-opus-5-5-high failed: stdout={} stderr={}",
                String::from_utf8_lossy(&out_direct.stdout),
                String::from_utf8_lossy(&out_direct.stderr)
            );
            assert!(
                String::from_utf8_lossy(&out_direct.stdout).contains("PONG_DIRECT_claude-opus-5-5-high"),
                "unexpected stdout: {}",
                String::from_utf8_lossy(&out_direct.stdout)
            );
            assert_eq!(
                plan_direct.argv.windows(2).find(|w| w[0] == "--model").map(|w| w[1].as_str()),
                Some("gemini-api://modelcat/models/claude-opus-5-5-high")
            );
            {
                let reqs = agy_requests.lock().unwrap();
                assert_eq!(reqs.len(), 1);
                assert_eq!(reqs[0].0, "claude-opus-5-5-high");
                // Confirm antigravity::request normalized toolConfig for Claude and kept tools clean.
                assert_eq!(
                    reqs[0].1["request"]["toolConfig"]["functionCallingConfig"]["mode"],
                    "VALIDATED"
                );
                assert!(reqs[0].1["request"]["tools"].is_array());
            }

            // Case B: CAT `my/claude-opus-5-5-high` (wrapped)
            let (plan_my_claude, out_my_claude) = run_real_agy("my/claude-opus-5-5-high");
            assert!(
                out_my_claude.status.success(),
                "my/claude-opus-5-5-high failed: stderr={}",
                String::from_utf8_lossy(&out_my_claude.stderr)
            );
            assert!(String::from_utf8_lossy(&out_my_claude.stdout)
                .contains("PONG_CAT_/v1beta/models/my/claude-opus-5-5-high:streamGenerateContent"));
            assert_eq!(
                plan_my_claude.argv.windows(2).find(|w| w[0] == "--model").map(|w| w[1].as_str()),
                Some("gemini-api://modelcat/models/claude-opus-5-5-high")
            );

            // Case C: CAT `my/gemini-2.5-pro` (wrapped)
            let (plan_my_g25, out_my_g25) = run_real_agy("my/gemini-2.5-pro");
            assert!(
                out_my_g25.status.success(),
                "my/gemini-2.5-pro failed: stderr={}",
                String::from_utf8_lossy(&out_my_g25.stderr)
            );
            assert!(String::from_utf8_lossy(&out_my_g25.stdout)
                .contains("PONG_CAT_/v1beta/models/my/gemini-2.5-pro:streamGenerateContent"));
            assert_eq!(
                plan_my_g25.argv.windows(2).find(|w| w[0] == "--model").map(|w| w[1].as_str()),
                Some("gemini-api://modelcat/models/gemini-2.5-pro")
            );

            // Case D: CAT `my/gemini-4-neon-high` (stays native unwrapped!)
            let (plan_my_neon, out_my_neon) = run_real_agy("my/gemini-4-neon-high");
            assert!(
                out_my_neon.status.success(),
                "my/gemini-4-neon-high failed: stderr={}",
                String::from_utf8_lossy(&out_my_neon.stderr)
            );
            assert!(String::from_utf8_lossy(&out_my_neon.stdout)
                .contains("PONG_CAT_/v1beta/models/my/gemini-4-neon-high:streamGenerateContent"));
            assert_eq!(
                plan_my_neon.argv.windows(2).find(|w| w[0] == "--model").map(|w| w[1].as_str()),
                Some("gemini-4-neon-high")
            );

            let _ = std::fs::remove_dir_all(&workdir);
            gw_task.abort();
            upstream_task.abort();
        });
    });
}
