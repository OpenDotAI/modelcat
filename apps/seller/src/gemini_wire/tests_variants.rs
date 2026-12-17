use super::AntigravityEndpoints;
use crate::{
    connections::{
        self, extract_gemini_thinking_effort, select_best_gemini_variant, Connection,
        ThinkingEffort,
    },
    state::{now, App},
};
use axum::{
    body::{Body, Bytes},
    http::{header, Request, StatusCode, Uri},
    response::IntoResponse,
    routing::post,
    Router,
};
use serde_json::{json, Value};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tower::ServiceExt;

#[test]
fn generic_antigravity_variant_matching_and_thinking_effort_extraction() {
    assert_eq!(
        extract_gemini_thinking_effort(&json!({
            "generationConfig": {"thinkingConfig": {"thinkingLevel": "HIGH"}}
        })),
        Some(ThinkingEffort::High)
    );
    assert_eq!(
        extract_gemini_thinking_effort(&json!({
            "generationConfig": {"thinkingConfig": {"thinkingLevel": "xhigh"}}
        })),
        Some(ThinkingEffort::XHigh)
    );
    assert_eq!(
        extract_gemini_thinking_effort(&json!({
            "generationConfig": {"thinkingConfig": {"thinkingBudget": -1}}
        })),
        None
    );
    assert_eq!(
        extract_gemini_thinking_effort(&json!({
            "generationConfig": {"thinkingConfig": {"thinkingBudget": 0}}
        })),
        Some(ThinkingEffort::Low)
    );
    assert_eq!(
        extract_gemini_thinking_effort(&json!({
            "generationConfig": {"thinkingConfig": {"thinkingBudget": 2048}}
        })),
        Some(ThinkingEffort::Low)
    );
    assert_eq!(
        extract_gemini_thinking_effort(&json!({
            "generationConfig": {"thinkingConfig": {"thinkingBudget": 8192}}
        })),
        Some(ThinkingEffort::Medium)
    );
    assert_eq!(
        extract_gemini_thinking_effort(&json!({
            "generationConfig": {"thinkingConfig": {"thinkingBudget": 24576}}
        })),
        Some(ThinkingEffort::High)
    );
    assert_eq!(extract_gemini_thinking_effort(&json!({})), None);

    let neon_variants = [
        "gemini-4-neon-low",
        "gemini-4-neon-medium",
        "gemini-4-neon-high",
        "gemini-4-neon-xhigh",
    ];
    assert_eq!(
        select_best_gemini_variant("gemini-4-neon", neon_variants, Some(ThinkingEffort::High)),
        Some("gemini-4-neon-high".to_owned())
    );
    assert_eq!(
        select_best_gemini_variant("gemini-4-neon", neon_variants, Some(ThinkingEffort::Low)),
        Some("gemini-4-neon-low".to_owned())
    );
    assert_eq!(
        select_best_gemini_variant("gemini-4-neon", neon_variants, None),
        Some("gemini-4-neon-medium".to_owned())
    );

    let claude_variants = [
        "claude-sonnet-5-5-low",
        "claude-sonnet-5-5-medium",
        "claude-sonnet-5-5-high",
        "claude-sonnet-5-5-thinking-high",
        "claude-sonnet-5-5-high-tiered",
    ];
    assert_eq!(
        select_best_gemini_variant(
            "claude-sonnet-5-5",
            claude_variants,
            Some(ThinkingEffort::High)
        ),
        Some("claude-sonnet-5-5-high".to_owned())
    );

    let future_variants = ["gemini-5-nova-low", "gemini-5-nova-xhigh"];
    assert_eq!(
        select_best_gemini_variant(
            "gemini-5-nova",
            future_variants,
            Some(ThinkingEffort::XHigh)
        ),
        Some("gemini-5-nova-xhigh".to_owned())
    );

    // Preview fallback works when no direct effort variant matches.
    assert_eq!(
        select_best_gemini_variant(
            "gemini-4-neon",
            ["gemini-4-neon-preview-low", "gemini-4-neon-preview-high"],
            Some(ThinkingEffort::High)
        ),
        Some("gemini-4-neon-preview-high".to_owned())
    );

    // Never strips arbitrary non-effort model family tokens.
    assert_eq!(
        select_best_gemini_variant(
            "gemini-4-neon",
            [
                "gemini-4-neon-sonar",
                "gemini-4-neon-flash",
                "gemini-4-neon-lite",
                "gemini-4-neon-pro",
                "gemini-4-neon-image",
            ],
            Some(ThinkingEffort::High)
        ),
        None
    );
}

#[test]
fn scoped_auto_and_my_variant_fallback_dispatches_concrete_variant_upstream() {
    crate::testenv::with_temp_data_dir("gemini-wire-variant-e2e", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let agy_models_seen: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
            let cat_paths_seen: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
            let agy_seen_srv = Arc::clone(&agy_models_seen);
            let cat_seen_srv = Arc::clone(&cat_paths_seen);

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let mock_router = Router::new().fallback(post(move |uri: Uri, body: Bytes| {
                let agy_seen = Arc::clone(&agy_seen_srv);
                let cat_seen = Arc::clone(&cat_seen_srv);
                async move {
                    let path = uri.path().to_owned();
                    if path == "/v1internal:streamGenerateContent" {
                        let parsed: Value = serde_json::from_slice(&body).unwrap_or_default();
                        if let Some(m) = parsed["model"].as_str() {
                            agy_seen.lock().unwrap().push(m.to_owned());
                        }
                        let chunk = json!({
                            "response": {
                                "candidates": [{"content": {"parts": [{"text": "local-variant-ok"}]}}],
                                "usageMetadata": {"promptTokenCount": 9, "candidatesTokenCount": 3}
                            }
                        });
                        let sse = format!("data: {chunk}\n\ndata: [DONE]\n\n");
                        ([(header::CONTENT_TYPE, "text/event-stream")], sse).into_response()
                    } else if path.starts_with("/v1beta/models/") {
                        cat_seen.lock().unwrap().push(path);
                        let chunk = json!({
                            "candidates": [{"content": {"parts": [{"text": "cat-my-variant-ok"}]}}],
                            "usageMetadata": {"promptTokenCount": 8, "candidatesTokenCount": 4}
                        });
                        let sse = format!("data: {chunk}\n\ndata: [DONE]\n\n");
                        ([(header::CONTENT_TYPE, "text/event-stream")], sse).into_response()
                    } else {
                        (StatusCode::NOT_FOUND, format!("unexpected path {path}")).into_response()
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
                "id": "acct-agy-var",
                "label": "LocalAGY",
                "base": format!("http://{addr}/v1internal"),
                "protocol": "antigravity",
                "models": [
                    "gemini-4-neon-low",
                    "gemini-4-neon-medium",
                    "gemini-4-neon-high",
                    "gemini-2.5-pro",
                    "gemini-2.5-pro-high"
                ],
                "key": "agy-access",
                "antigravity": {
                    "refresh_token": "rt",
                    "expires_at": now() + 3600,
                    "email": "var@example.com",
                    "project": "proj-var",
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
            let cat_conn: Connection = serde_json::from_value(json!({
                "id": "acct-cat-var",
                "label": "CAT",
                "base": format!("http://{addr}"),
                "protocol": "cat_platform",
                "cat_key_mode": "override",
                "key": "",
                "models": [],
                "cat_models": [
                    {
                        "route_id": "self-neon-low",
                        "model": "gemini-4-neon-low",
                        "invoke_model": "my/gemini-4-neon-low",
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
                        "route_id": "paid-neon-bare",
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
                &connections::cat_platform_key_ref("acct-cat-var"),
                "sk-cat-test",
            )
            .unwrap();
            connections::persist(&[agy_conn, cat_conn]).unwrap();

            // Exact match still wins when present (gemini-2.5-pro exists alongside gemini-2.5-pro-high).
            assert_eq!(
                connections::resolve_auto_model_for_gemini(
                    "gemini-2.5-pro",
                    Some(ThinkingEffort::High)
                )
                .unwrap(),
                Some(connections::AutoGeminiTarget::LocalPooled(
                    "gemini-2.5-pro".to_owned()
                ))
            );

            // In /r/auto, local variant MUST beat exact CAT market_paid (zero-surprise-billing!).
            assert_eq!(
                connections::resolve_auto_model_for_gemini(
                    "gemini-4-neon",
                    Some(ThinkingEffort::High)
                )
                .unwrap(),
                Some(connections::AutoGeminiTarget::LocalPooled(
                    "gemini-4-neon-high".to_owned()
                ))
            );

            let router = crate::control::router(app.clone());

            // 1. /r/auto GET + POST streamGenerateContent with bare gemini-4-neon + thinkingLevel: HIGH
            let get_auto = router
                .clone()
                .oneshot(
                    Request::get("/r/auto/v1beta/models/gemini-4-neon")
                        .header("x-goog-api-key", &app.api_token)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(get_auto.status(), StatusCode::OK);

            let auto_resp = router
                .clone()
                .oneshot(
                    Request::post("/r/auto/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse")
                        .header("x-goog-api-key", &app.api_token)
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "contents": [{"role": "user", "parts": [{"text": "hi"}]}],
                                "generationConfig": {"thinkingConfig": {"thinkingLevel": "HIGH"}}
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(auto_resp.status(), StatusCode::OK);
            let auto_body = axum::body::to_bytes(auto_resp.into_body(), 16384)
                .await
                .unwrap();
            assert!(String::from_utf8_lossy(&auto_body).contains("local-variant-ok"));
            assert_eq!(
                agy_models_seen.lock().unwrap().as_slice(),
                &["gemini-4-neon-high"]
            );

            // 2. /r/my GET + POST streamGenerateContent with bare gemini-4-neon + thinkingLevel: HIGH
            //    resolves to CAT cloud OAuth `my/gemini-4-neon-high` and forwards concrete variant!
            let get_my = router
                .clone()
                .oneshot(
                    Request::get("/r/my/v1beta/models/gemini-4-neon")
                        .header("x-goog-api-key", &app.api_token)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(get_my.status(), StatusCode::OK);

            let my_resp = router
                .clone()
                .oneshot(
                    Request::post("/r/my/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse")
                        .header("x-goog-api-key", &app.api_token)
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "contents": [{"role": "user", "parts": [{"text": "hi"}]}],
                                "generationConfig": {"thinkingConfig": {"thinkingLevel": "HIGH"}}
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(my_resp.status(), StatusCode::OK);
            let my_body = axum::body::to_bytes(my_resp.into_body(), 16384)
                .await
                .unwrap();
            assert!(String::from_utf8_lossy(&my_body).contains("cat-my-variant-ok"));
            let seen_cat = cat_paths_seen.lock().unwrap().clone();
            assert_eq!(seen_cat.len(), 1);
            assert!(
                seen_cat[0].contains("gemini-4-neon-high"),
                "expected concrete variant in CAT path, got: {}",
                seen_cat[0]
            );

            // 3. /r/pin/localagy with thinkingLevel: LOW forwards gemini-4-neon-low!
            let pin_resp = router
                .clone()
                .oneshot(
                    Request::post(
                        "/r/pin/localagy/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse",
                    )
                    .header("x-goog-api-key", &app.api_token)
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "contents": [{"role": "user", "parts": [{"text": "hi"}]}],
                            "generationConfig": {"thinkingConfig": {"thinkingLevel": "LOW"}}
                        })
                        .to_string(),
                    ))
                    .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(pin_resp.status(), StatusCode::OK);
            let _ = axum::body::to_bytes(pin_resp.into_body(), 16384)
                .await
                .unwrap();
            assert_eq!(
                agy_models_seen.lock().unwrap().as_slice(),
                &["gemini-4-neon-high", "gemini-4-neon-low"]
            );

            server.abort();
        });
    });
}

#[test]
fn scoped_my_effort_suffix_routes_to_cat_base_model_and_records_request_log() {
    crate::testenv::with_temp_data_dir("gemini-wire-my-effort-suffix-e2e", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let seen_requests: Arc<Mutex<Vec<(String, Value)>>> =
                Arc::new(Mutex::new(Vec::new()));
            let seen_srv = Arc::clone(&seen_requests);

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let mock_router = Router::new().fallback(post(move |uri: Uri, body: Bytes| {
                let seen = Arc::clone(&seen_srv);
                async move {
                    let path_and_query = uri
                        .path_and_query()
                        .map(|pq| pq.as_str().to_owned())
                        .unwrap_or_else(|| uri.path().to_owned());
                    let parsed: Value = serde_json::from_slice(&body).unwrap_or_default();
                    seen.lock().unwrap().push((path_and_query.clone(), parsed));
                    let chunk = json!({
                        "candidates": [{"content": {"parts": [{"text": "cat-base-ok"}]}}],
                        "usageMetadata": {"promptTokenCount": 12, "candidatesTokenCount": 5}
                    });
                    let sse = format!("data: {chunk}\n\ndata: [DONE]\n\n");
                    ([(header::CONTENT_TYPE, "text/event-stream")], sse).into_response()
                }
            }));
            let server =
                tokio::spawn(async move { axum::serve(listener, mock_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            let cat_conn: Connection = serde_json::from_value(json!({
                "id": "acct-cat-base-models",
                "label": "CAT Base",
                "base": format!("http://{addr}"),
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
            crate::keychain::set(
                &connections::cat_platform_key_ref("acct-cat-base-models"),
                "sk-cat-base-test",
            )
            .unwrap();
            connections::persist(&[cat_conn]).unwrap();

            let router = crate::control::router(app.clone());

            // 1. GET /r/my/v1beta/models/gemini-4-neon-medium succeeds (200) instead of 404.
            let get_resp = router
                .clone()
                .oneshot(
                    Request::get("/r/my/v1beta/models/gemini-4-neon-medium")
                        .header("x-goog-api-key", &app.api_token)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(get_resp.status(), StatusCode::OK);
            let get_bytes = axum::body::to_bytes(get_resp.into_body(), 16384)
                .await
                .unwrap();
            let get_json: Value = serde_json::from_slice(&get_bytes).unwrap();
            assert_eq!(get_json["name"], "models/gemini-4-neon-medium");

            // Unrelated model family still fails closed with 404.
            let get_404 = router
                .clone()
                .oneshot(
                    Request::get("/r/my/v1beta/models/gemini-4-carbon-high")
                        .header("x-goog-api-key", &app.api_token)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(get_404.status(), StatusCode::NOT_FOUND);

            // 2. POST /r/my/v1beta/models/gemini-4-neon-medium:streamGenerateContent routes to
            //    /v1beta/models/my/gemini-4-neon:streamGenerateContent?alt=sse and records a LocalRecord.
            let req_body = json!({
                "contents": [{"role": "user", "parts": [{"text": "hello neon"}]}],
                "generationConfig": {"thinkingConfig": {"thinkingLevel": "MEDIUM"}}
            });
            let post_resp = router
                .clone()
                .oneshot(
                    Request::post(
                        "/r/my/v1beta/models/gemini-4-neon-medium:streamGenerateContent?alt=sse",
                    )
                    .header("x-goog-api-key", &app.api_token)
                    .header("content-type", "application/json")
                    .body(Body::from(req_body.to_string()))
                    .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(post_resp.status(), StatusCode::OK);
            let post_bytes = axum::body::to_bytes(post_resp.into_body(), 16384)
                .await
                .unwrap();
            assert!(String::from_utf8_lossy(&post_bytes).contains("cat-base-ok"));

            // 3. POST /r/my/v1beta/models/claude-sonnet-5-5-high:streamGenerateContent also routes cleanly.
            let claude_resp = router
                .clone()
                .oneshot(
                    Request::post(
                        "/r/my/v1beta/models/claude-sonnet-5-5-high:streamGenerateContent?alt=sse",
                    )
                    .header("x-goog-api-key", &app.api_token)
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "contents": [{"role": "user", "parts": [{"text": "hello claude"}]}]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(claude_resp.status(), StatusCode::OK);
            let _ = axum::body::to_bytes(claude_resp.into_body(), 16384)
                .await
                .unwrap();

            let seen = seen_requests.lock().unwrap().clone();
            assert_eq!(seen.len(), 2);
            assert_eq!(
                seen[0].0,
                "/v1beta/models/my/gemini-4-neon:streamGenerateContent?alt=sse"
            );
            assert_eq!(
                seen[0].1["generationConfig"]["thinkingConfig"]["thinkingLevel"],
                "MEDIUM"
            );
            assert_eq!(
                seen[1].0,
                "/v1beta/models/my/claude-sonnet-5-5:streamGenerateContent?alt=sse"
            );

            // Verify LocalRecord entries were recorded in Request Logs (not dropped before trace_response).
            let mut records_found = false;
            for _ in 0..20 {
                let recs = app.records.lock().unwrap();
                if recs.iter().any(|r| r.model == "gemini-4-neon")
                    && recs.iter().any(|r| r.model == "claude-sonnet-5-5")
                {
                    records_found = true;
                    break;
                }
                drop(recs);
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
            assert!(
                records_found,
                "expected Request Logs to record both gemini-4-neon and claude-sonnet-5-5"
            );

            server.abort();
        });
    });
}
