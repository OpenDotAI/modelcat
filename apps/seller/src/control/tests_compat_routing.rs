use super::*;

#[test]
fn concurrent_quote_retries_and_pending_price_changes_do_not_duplicate_reviews() {
    crate::testenv::with_temp_data_dir("quote-retry", || {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
            let rows = Arc::new(tokio::sync::Mutex::new(Vec::<Value>::new()));
            let gateway = Router::new()
                .route("/market/api/node/account", get({
                    let rows = rows.clone();
                    move || async move { Json(json!({"quotes":*rows.lock().await})) }
                }))
                .route("/market/api/node/quotes", post({
                    let rows = rows.clone();
                    move |Json(body): Json<Value>| async move {
                        let rate = body["input_price_per_m"].as_str().unwrap().parse::<f64>().unwrap();
                        let quote = json!({"node_id":"test","currency":"USD","enabled":true,"approved":false,
                            "model":body["model"],"provider":body["provider"],"upstream_model":body["upstream_model"],
                            "wire":body.get("wire").and_then(Value::as_str).unwrap_or(""),
                            "input_micros_per_m":(rate * 1e6).round() as i64,"output_micros_per_m":600000});
                        rows.lock().await.push(quote.clone());
                        Json(quote)
                    }
                }));
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let endpoint = format!("http://{}", listener.local_addr().unwrap());
            let server = tokio::spawn(async move { axum::serve(listener, gateway).await.unwrap(); });
            let app = App::open_for_mode(false).await.unwrap();
            *app.binding.write().await = Some(Binding { gateway_url:endpoint, node_id:"test".into(),
                currency:"USD".into(), ..Default::default() });
            crate::keychain::set(
                "node.model_connections",
                &json!([{
                    "id": "openai-official-retry",
                    "label": "OpenAI Official",
                    "base": "https://api.openai.com/v1/",
                    "protocol": "responses",
                    "models": ["test-model"],
                    "key": "sk-test",
                    "enabled": true
                }]).to_string(),
            ).unwrap();
            let upstream_id = crate::connections::saved().unwrap()[0].model_id(0);
            app.config.write().await.offers = vec![crate::config::Offer {
                model:"test-model".into(), provider:"custom".into(), upstream_model:upstream_id,
                input_price_per_m:"0.150000".into(), output_price_per_m:"0.60".into(), enabled:true, wire:String::new(),
                use_platform_bid:false, source_kind:"openai_api".into(),
            }];
            let submit = || submit_quotes(State(app.clone()), Json(json!({})));
            let (first, second) = tokio::join!(submit(),submit());
            assert_eq!(first.status(), StatusCode::OK);
            assert_eq!(second.status(), StatusCode::OK);
            assert_eq!(rows.lock().await.len(),1);
            app.config.write().await.offers[0].input_price_per_m = "0.150001".into();
            let blocked = submit().await;
            let body = axum::body::to_bytes(blocked.into_body(), 4096).await.unwrap();
            let body: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(body["pending_models"], json!(["test-model"]));
            assert_eq!(body["quotes"], json!([]));
            assert_eq!(rows.lock().await.len(),1);
            rows.lock().await[0]["approved"] = json!(true);
            assert_eq!(submit().await.status(), StatusCode::OK);
            assert_eq!(rows.lock().await.len(),2);
            // Updating wire must not be skipped by dedup; matching wire is deduplicated.
            rows.lock().await[1]["approved"] = json!(true);
            app.config.write().await.offers[0].wire = "responses".into();
            assert_eq!(submit().await.status(), StatusCode::OK);
            assert_eq!(rows.lock().await.len(), 3);
            assert_eq!(submit().await.status(), StatusCode::OK);
            assert_eq!(rows.lock().await.len(), 3);
            server.abort();
        });
    });
}

#[test]
fn completed_response_keeps_items_when_terminal_event_omits_output() {
    let events = [
        json!({"type":"response.output_item.done","output_index":1,"item":{"type":"message","content":[{"type":"output_text","text":"OK"}]}}),
        json!({"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","call_id":"c1","name":"read","arguments":"{}"}}),
        json!({"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":20,"output_tokens":6}}}),
    ];
    let wire = events
        .iter()
        .map(|v| format!("data:{v}\n\n"))
        .collect::<String>();
    let response = buffered_response(wire.as_bytes()).unwrap();
    assert_eq!(response["output"][0]["type"], "function_call");
    assert_eq!(response["output"][1]["content"][0]["text"], "OK");
    assert_eq!(response["usage"]["output_tokens"], 6);
}

#[test]
fn codex_probe_preserves_responses_output_limit_and_normalizes_input() {
    let mut body = json!({"input":"Reply with OK.","max_output_tokens":32,"max_tokens":32,"max_completion_tokens":32,"stream":true,"store":false,"instructions":"rules"});
    prepare_codex_body(&mut body);
    assert_eq!(body["input"][0]["content"][0]["text"], "Reply with OK.");
    assert_eq!(body["input"][0]["role"], "user");
    assert_eq!(body["max_output_tokens"], 32);
    for key in ["max_tokens", "max_completion_tokens"] {
        assert!(body.get(key).is_none());
    }
    assert_eq!(body["stream"], true);
    assert_eq!(body["instructions"], "rules");
    let mut tools = json!({"input":[{"type":"function_call_output","call_id":"c1","output":"result"}],"tools":[{"type":"function","name":"read"}]});
    let before = tools.clone();
    prepare_codex_body(&mut tools);
    assert_eq!(tools, before);
}

#[tokio::test]
async fn local_errors_show_http_status_without_raw_provider_text() {
    let response = upstream_error(
        &json!({"code":"UPSTREAM_4XX","message":"upstream 400","detail":"secret prompt or token"}),
    );
    let bytes = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .unwrap();
    let text = String::from_utf8(bytes.to_vec()).unwrap();
    assert!(text.contains("HTTP 400"));
    assert!(!text.contains("secret"));
}

#[test]
fn codex_launcher_preview_route_returns_no_store_and_masked_command() {
    crate::testenv::with_temp_data_dir("codex-launcher-preview", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let project_dir = app.data_dir_path().join("proj");
                std::fs::create_dir_all(&project_dir).unwrap();

                let mut headers = HeaderMap::new();
                headers.insert(
                    axum::http::header::HOST,
                    axum::http::HeaderValue::from_static("127.0.0.1:19701"),
                );
                let resp = launcher_codex_preview(
                    State(app.clone()),
                    headers,
                    Json(crate::agy_launcher::AgyLaunchRequest {
                        project_dir: project_dir.display().to_string(),
                        model: Some("gpt-5.4".into()),
                        terminal: None,
                        extra_args: vec!["--search".into()],
                        cross_pool_auto: None,
                        skip_permissions: false,
                    }),
                )
                .await;
                assert_eq!(resp.status(), StatusCode::OK);
                assert_eq!(
                    resp.headers()
                        .get(axum::http::header::CACHE_CONTROL)
                        .and_then(|v| v.to_str().ok()),
                    Some("no-store")
                );
                let bytes = axum::body::to_bytes(resp.into_body(), 8192).await.unwrap();
                let plan: crate::agy_launcher::AgyLaunchPlan =
                    serde_json::from_slice(&bytes).unwrap();
                assert_eq!(plan.base_url, "http://127.0.0.1:19701");
                assert!(plan.shell_command.contains(&app.api_token));
                assert!(plan.display_command.contains("MODELCAT_API_KEY='••••'"));
                assert!(!plan.display_command.contains(&app.api_token));
                assert!(plan.shell_command.contains("model_provider=\"modelcat\""));
                assert!(plan
                    .shell_command
                    .contains("base_url=\"http://127.0.0.1:19701/v1\""));
                assert!(plan.shell_command.contains("-m 'gpt-5.4'"));
            });
    });
}

#[test]
fn claude_launcher_preview_route_returns_no_store_and_masked_command() {
    crate::testenv::with_temp_data_dir("claude-launcher-preview", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let project_dir = app.data_dir_path().join("proj");
                std::fs::create_dir_all(&project_dir).unwrap();

                let mut headers = HeaderMap::new();
                headers.insert(
                    axum::http::header::HOST,
                    axum::http::HeaderValue::from_static("127.0.0.1:19701"),
                );
                let resp = launcher_claude_preview(
                    State(app.clone()),
                    headers,
                    Json(crate::agy_launcher::AgyLaunchRequest {
                        project_dir: project_dir.display().to_string(),
                        model: Some("my/claude-sonnet-4-5".into()),
                        terminal: None,
                        extra_args: vec!["--print".into()],
                        cross_pool_auto: None,
                        skip_permissions: false,
                    }),
                )
                .await;
                assert_eq!(resp.status(), StatusCode::OK);
                assert_eq!(
                    resp.headers()
                        .get(axum::http::header::CACHE_CONTROL)
                        .and_then(|v| v.to_str().ok()),
                    Some("no-store")
                );
                let bytes = axum::body::to_bytes(resp.into_body(), 8192).await.unwrap();
                let plan: crate::agy_launcher::AgyLaunchPlan =
                    serde_json::from_slice(&bytes).unwrap();
                assert_eq!(plan.base_url, "http://127.0.0.1:19701/r/my");
                assert!(plan.shell_command.contains(&app.api_token));
                assert!(plan
                    .shell_command
                    .contains("env -u ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN="));
                assert!(plan
                    .shell_command
                    .contains("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1'"));
                assert!(plan
                    .display_command
                    .contains("env -u ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN='••••'"));
                assert!(plan
                    .display_command
                    .contains("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1'"));
                assert!(!plan.display_command.contains(&app.api_token));
                assert!(plan
                    .shell_command
                    .contains("ANTHROPIC_BASE_URL='http://127.0.0.1:19701/r/my'"));
                assert!(plan
                    .shell_command
                    .contains("ANTHROPIC_MODEL='claude-sonnet-4-5'"));
                assert!(plan
                    .shell_command
                    .contains("ANTHROPIC_DEFAULT_HAIKU_MODEL='claude-sonnet-4-5'"));
                assert!(plan
                    .shell_command
                    .contains("ANTHROPIC_SMALL_FAST_MODEL='claude-sonnet-4-5'"));
                assert!(plan
                    .shell_command
                    .contains("claude --model 'claude-sonnet-4-5' '--print'"));
            });
    });
}

#[test]
fn launcher_preview_routes_reflect_skip_permissions_across_all_three_tools() {
    crate::testenv::with_temp_data_dir("launcher-preview-skip-perms", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let project_dir = app.data_dir_path().join("proj");
                std::fs::create_dir_all(&project_dir).unwrap();
                let mut headers = HeaderMap::new();
                headers.insert(
                    axum::http::header::HOST,
                    axum::http::HeaderValue::from_static("127.0.0.1:19701"),
                );

                // Antigravity: OFF vs ON
                let agy_off_resp = launcher_agy_preview(
                    State(app.clone()),
                    headers.clone(),
                    Json(crate::agy_launcher::AgyLaunchRequest {
                        project_dir: project_dir.display().to_string(),
                        model: Some("gemini-2.5-pro".into()),
                        terminal: None,
                        extra_args: vec![],
                        cross_pool_auto: None,
                        skip_permissions: false,
                    }),
                )
                .await;
                assert_eq!(agy_off_resp.status(), StatusCode::OK);
                let agy_off: crate::agy_launcher::AgyLaunchPlan = serde_json::from_slice(
                    &axum::body::to_bytes(agy_off_resp.into_body(), 8192).await.unwrap(),
                )
                .unwrap();
                assert!(!agy_off.argv.iter().any(|a| a == "--dangerously-skip-permissions"));
                assert!(!agy_off.display_command.contains("--dangerously-skip-permissions"));

                let agy_on_resp = launcher_agy_preview(
                    State(app.clone()),
                    headers.clone(),
                    Json(crate::agy_launcher::AgyLaunchRequest {
                        project_dir: project_dir.display().to_string(),
                        model: Some("gemini-2.5-pro".into()),
                        terminal: None,
                        extra_args: vec![],
                        cross_pool_auto: None,
                        skip_permissions: true,
                    }),
                )
                .await;
                assert_eq!(agy_on_resp.status(), StatusCode::OK);
                let agy_on: crate::agy_launcher::AgyLaunchPlan = serde_json::from_slice(
                    &axum::body::to_bytes(agy_on_resp.into_body(), 8192).await.unwrap(),
                )
                .unwrap();
                assert!(agy_on.argv.iter().any(|a| a == "--dangerously-skip-permissions"));
                assert!(agy_on.display_command.contains("--dangerously-skip-permissions"));

                // Codex: OFF vs ON
                let codex_on_resp = launcher_codex_preview(
                    State(app.clone()),
                    headers.clone(),
                    Json(crate::agy_launcher::AgyLaunchRequest {
                        project_dir: project_dir.display().to_string(),
                        model: Some("gpt-5.4".into()),
                        terminal: None,
                        extra_args: vec![],
                        cross_pool_auto: None,
                        skip_permissions: true,
                    }),
                )
                .await;
                assert_eq!(codex_on_resp.status(), StatusCode::OK);
                let codex_on: crate::agy_launcher::AgyLaunchPlan = serde_json::from_slice(
                    &axum::body::to_bytes(codex_on_resp.into_body(), 8192).await.unwrap(),
                )
                .unwrap();
                assert!(codex_on
                    .argv
                    .iter()
                    .any(|a| a == "--dangerously-bypass-approvals-and-sandbox"));
                assert!(codex_on
                    .display_command
                    .contains("--dangerously-bypass-approvals-and-sandbox"));

                // Claude Code: ON
                let claude_on_resp = launcher_claude_preview(
                    State(app.clone()),
                    headers,
                    Json(crate::agy_launcher::AgyLaunchRequest {
                        project_dir: project_dir.display().to_string(),
                        model: Some("claude-sonnet-4-5".into()),
                        terminal: None,
                        extra_args: vec![],
                        cross_pool_auto: None,
                        skip_permissions: true,
                    }),
                )
                .await;
                assert_eq!(claude_on_resp.status(), StatusCode::OK);
                let claude_on: crate::agy_launcher::AgyLaunchPlan = serde_json::from_slice(
                    &axum::body::to_bytes(claude_on_resp.into_body(), 8192).await.unwrap(),
                )
                .unwrap();
                assert!(claude_on.argv.iter().any(|a| a == "--dangerously-skip-permissions"));
                assert!(claude_on.display_command.contains("--dangerously-skip-permissions"));
            });
    });
}

#[test]
fn parse_scoped_path_validates_scopes_and_rejects_traversal_or_unknown() {
    use crate::connections::RouteScope;
    assert_eq!(
        parse_scoped_path("/r/my/v1/responses"),
        Ok((RouteScope::My, "/v1/responses"))
    );
    assert_eq!(
        parse_scoped_path("/r/cat/v1/chat/completions"),
        Ok((RouteScope::Cat, "/v1/chat/completions"))
    );
    assert_eq!(
        parse_scoped_path("/r/cat/main/v1/messages"),
        Ok((RouteScope::CatSlug("main".into()), "/v1/messages"))
    );
    assert_eq!(
        parse_scoped_path("/r/cat/main/my/v1/models"),
        Ok((RouteScope::CatSlugMy("main".into()), "/v1/models"))
    );
    assert_eq!(
        parse_scoped_path("/r/pin/conn_1/v1beta/models/gemini-2.5-pro:generateContent"),
        Ok((
            RouteScope::Pin("conn_1".into()),
            "/v1beta/models/gemini-2.5-pro:generateContent"
        ))
    );
    for bad in [
        "/r/pin/../v1/responses",
        "/r/pin/./v1/responses",
        "/r/pin/%2e%2e/v1/responses",
        "/r/pin/a%2Fb/v1/responses",
        "/r/pin/bad$id/v1/responses",
        "/r/cat/../v1/responses",
        "/r/cat/v1/v1/responses",
        "/r/cat/v1beta/v1/responses",
        "/r/cat/my/v1/responses",
    ] {
        assert_eq!(
            parse_scoped_path(bad),
            Err(StatusCode::BAD_REQUEST),
            "expected 400 for malformed scope path {bad}"
        );
    }
    for not_found in [
        "/r/unknown/v1/responses",
        "/r/my/api/status",
        "/r/my/healthz",
        "/r/my/v1/unknown",
        "/r/pin/conn_1/api/status",
        "/v1/responses",
    ] {
        assert_eq!(
            parse_scoped_path(not_found),
            Err(StatusCode::NOT_FOUND),
            "expected 404 for unsupported scoped path {not_found}"
        );
    }
}

#[test]
fn messages_proxy_forwards_anthropic_beta_and_version_headers() {
    crate::testenv::with_temp_data_dir("messages-anthropic-headers", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                use std::sync::Mutex as StdMutex;
                use tokio::io::{AsyncReadExt, AsyncWriteExt};

                let captured: Arc<StdMutex<Vec<String>>> = Arc::new(StdMutex::new(Vec::new()));
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let addr = listener.local_addr().unwrap();
                let captured_srv = captured.clone();
                let server = tokio::spawn(async move {
                    loop {
                        let Ok((mut stream, _)) = listener.accept().await else {
                            break;
                        };
                        let captured_srv = captured_srv.clone();
                        tokio::spawn(async move {
                            let mut buf = vec![0u8; 8192];
                            let n = stream.read(&mut buf).await.unwrap_or(0);
                            let raw = String::from_utf8_lossy(&buf[..n]).into_owned();
                            captured_srv.lock().unwrap().push(raw);
                            let body = r#"{"id":"msg_1","type":"message","role":"assistant","content":[{"type":"text","text":"ok"}]}"#;
                            let resp = format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                                body.len(),
                                body
                            );
                            let _ = stream.write_all(resp.as_bytes()).await;
                            let _ = stream.shutdown().await;
                        });
                    }
                });

                let app = App::open_for_mode(false).await.unwrap();
                let conn_id = "msg-hdr-conn".to_string();
                let base = format!("http://{addr}/v1/");
                let conn: crate::connections::Connection = serde_json::from_value(json!({
                    "id": conn_id,
                    "label": "Claude Test",
                    "base": base,
                    "protocol": "messages",
                    "models": ["claude-sonnet-4-5"],
                    "key": "sk-ant-test-key",
                    "network_policy": {
                        "mode": "direct",
                        "strict_egress_lock": false
                    },
                    "enabled": true
                }))
                .unwrap();
                let pinned_id = conn.model_id(0);
                crate::connections::persist(&[conn]).unwrap();

                // 1) Pinned /v1/messages forwards custom anthropic-version & anthropic-beta cleanly.
                let mut headers = HeaderMap::new();
                headers.insert(
                    "anthropic-version",
                    axum::http::HeaderValue::from_static("2024-10-22"),
                );
                headers.insert(
                    "anthropic-beta",
                    axum::http::HeaderValue::from_static(
                        "prompt-caching-2024-07-31,interleaved-thinking-2025-05-14",
                    ),
                );
                let resp = local_proxy_with_trace(
                    app.clone(),
                    "/v1/messages".parse().unwrap(),
                    headers.clone(),
                    axum::body::Bytes::from(
                        json!({"model": pinned_id, "max_tokens": 16, "messages": [{"role": "user", "content": "hi"}]})
                            .to_string(),
                    ),
                    None,
                )
                .await;
                assert_eq!(resp.status(), StatusCode::OK);

                // 2) Pooled pool/<model> on /v1/messages forwards the same headers cleanly.
                let resp_pool = local_proxy_with_trace(
                    app.clone(),
                    "/v1/messages".parse().unwrap(),
                    headers,
                    axum::body::Bytes::from(
                        json!({"model": "pool/claude-sonnet-4-5", "max_tokens": 16, "messages": [{"role": "user", "content": "hi"}]})
                            .to_string(),
                    ),
                    None,
                )
                .await;
                assert_eq!(resp_pool.status(), StatusCode::OK);

                // 3) Omitting anthropic-version falls back to 2023-06-01 (single header).
                let resp_default = local_proxy_with_trace(
                    app.clone(),
                    "/v1/messages".parse().unwrap(),
                    HeaderMap::new(),
                    axum::body::Bytes::from(
                        json!({"model": "pool/claude-sonnet-4-5", "max_tokens": 16, "messages": [{"role": "user", "content": "hi"}]})
                            .to_string(),
                    ),
                    None,
                )
                .await;
                assert_eq!(resp_default.status(), StatusCode::OK);

                let seen = captured.lock().unwrap().clone();
                assert_eq!(seen.len(), 3, "expected 3 upstream hits");
                for idx in [0, 1] {
                    let lower = seen[idx].to_ascii_lowercase();
                    assert_eq!(
                        lower.matches("anthropic-version:").count(),
                        1,
                        "must send exactly one anthropic-version header: {}",
                        seen[idx]
                    );
                    assert!(lower.contains("anthropic-version: 2024-10-22\r\n"), "req={}", seen[idx]);
                    assert!(
                        lower.contains("anthropic-beta: prompt-caching-2024-07-31,interleaved-thinking-2025-05-14\r\n"),
                        "req={}",
                        seen[idx]
                    );
                }
                let lower_def = seen[2].to_ascii_lowercase();
                assert_eq!(lower_def.matches("anthropic-version:").count(), 1);
                assert!(lower_def.contains("anthropic-version: 2023-06-01\r\n"));
                assert!(!lower_def.contains("anthropic-beta:"));

                server.abort();
            });
    });
}

#[test]
fn save_config_preserves_warmup_when_omitted_and_normalizes_hours() {
    crate::testenv::with_temp_data_dir("save-config-warmup", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let resp = save_config(
                    State(app.clone()),
                    Json(json!({
                        "name": "ModelCat",
                        "paused": true,
                        "concurrency": 2,
                        "offers": [],
                        "upstream_proxy": "auto",
                        "proxy_mode": "rules",
                        "claude_api_direct": false,
                        "warmup": { "enabled": true, "hours": [18, 8, 13, 8] }
                    })),
                )
                .await;
                assert_eq!(resp.status(), StatusCode::OK);
                {
                    let cfg = app.config.read().await;
                    assert!(cfg.warmup.enabled);
                    assert_eq!(cfg.warmup.hours, vec![8, 13, 18]);
                }
                // Saving config without `warmup` preserves previously saved warmup config.
                let resp2 = save_config(
                    State(app.clone()),
                    Json(json!({
                        "name": "Renamed node",
                        "paused": true,
                        "concurrency": 3,
                        "offers": [],
                        "upstream_proxy": "auto",
                        "proxy_mode": "rules",
                        "claude_api_direct": false
                    })),
                )
                .await;
                assert_eq!(resp2.status(), StatusCode::OK);
                let cfg = app.config.read().await;
                assert_eq!(cfg.name, "Renamed node");
                assert!(cfg.warmup.enabled);
                assert_eq!(cfg.warmup.hours, vec![8, 13, 18]);
            });
    });
}

#[test]
fn save_config_preserves_quota_guard_when_omitted_and_validates_bounds() {
    crate::testenv::with_temp_data_dir("save-config-quota-guard", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                // Default quota_guard is enabled at 70% / 85% / $20 / unlimited daily tokens.
                {
                    let cfg = app.config.read().await;
                    assert!(cfg.quota_guard.enabled);
                    assert_eq!(cfg.quota_guard.max_5h_used_percent, 70);
                    assert_eq!(cfg.quota_guard.max_7d_used_percent, 85);
                    assert!((cfg.quota_guard.monthly_subscription_usd - 20.0).abs() < 1e-9);
                    assert_eq!(cfg.quota_guard.daily_max_tokens, 0);
                }

                // Explicit update persists custom quota_guard values including daily_max_tokens.
                let resp = save_config(
                    State(app.clone()),
                    Json(json!({
                        "name": "ModelCat",
                        "paused": true,
                        "concurrency": 2,
                        "offers": [],
                        "upstream_proxy": "auto",
                        "proxy_mode": "rules",
                        "claude_api_direct": false,
                        "quota_guard": {
                            "enabled": true,
                            "max_5h_used_percent": 65,
                            "max_7d_used_percent": 80,
                            "monthly_subscription_usd": 200.0,
                            "daily_max_tokens": 5_000_000
                        }
                    })),
                )
                .await;
                assert_eq!(resp.status(), StatusCode::OK);

                // Saving config without `quota_guard` preserves previously saved settings.
                let resp2 = save_config(
                    State(app.clone()),
                    Json(json!({
                        "name": "Updated node",
                        "paused": true,
                        "concurrency": 3,
                        "offers": [],
                        "upstream_proxy": "auto",
                        "proxy_mode": "rules",
                        "claude_api_direct": false
                    })),
                )
                .await;
                assert_eq!(resp2.status(), StatusCode::OK);
                {
                    let cfg = app.config.read().await;
                    assert_eq!(cfg.name, "Updated node");
                    assert!(cfg.quota_guard.enabled);
                    assert_eq!(cfg.quota_guard.max_5h_used_percent, 65);
                    assert_eq!(cfg.quota_guard.max_7d_used_percent, 80);
                    assert!((cfg.quota_guard.monthly_subscription_usd - 200.0).abs() < 1e-9);
                    assert_eq!(cfg.quota_guard.daily_max_tokens, 5_000_000);
                }

                // Saving `quota_guard` without `daily_max_tokens` also preserves `daily_max_tokens`.
                let resp3 = save_config(
                    State(app.clone()),
                    Json(json!({
                        "name": "Updated node",
                        "paused": true,
                        "concurrency": 3,
                        "offers": [],
                        "upstream_proxy": "auto",
                        "proxy_mode": "rules",
                        "claude_api_direct": false,
                        "quota_guard": {
                            "enabled": true,
                            "max_5h_used_percent": 68,
                            "max_7d_used_percent": 82,
                            "monthly_subscription_usd": 200.0
                        }
                    })),
                )
                .await;
                assert_eq!(resp3.status(), StatusCode::OK);
                {
                    let cfg = app.config.read().await;
                    assert_eq!(cfg.quota_guard.max_5h_used_percent, 68);
                    assert_eq!(cfg.quota_guard.daily_max_tokens, 5_000_000);
                }

                // Out-of-bounds values are rejected (both 5h% and daily_max_tokens > 100B).
                let bad = save_config(
                    State(app.clone()),
                    Json(json!({
                        "name": "Updated node",
                        "paused": true,
                        "concurrency": 3,
                        "offers": [],
                        "upstream_proxy": "auto",
                        "proxy_mode": "rules",
                        "claude_api_direct": false,
                        "quota_guard": {
                            "enabled": true,
                            "max_5h_used_percent": 5,
                            "max_7d_used_percent": 80,
                            "monthly_subscription_usd": 20.0
                        }
                    })),
                )
                .await;
                assert_eq!(bad.status(), StatusCode::BAD_REQUEST);

                let bad_cap = save_config(
                    State(app.clone()),
                    Json(json!({
                        "name": "Updated node",
                        "paused": true,
                        "concurrency": 3,
                        "offers": [],
                        "upstream_proxy": "auto",
                        "proxy_mode": "rules",
                        "claude_api_direct": false,
                        "quota_guard": {
                            "enabled": true,
                            "max_5h_used_percent": 70,
                            "max_7d_used_percent": 85,
                            "monthly_subscription_usd": 20.0,
                            "daily_max_tokens": 100_000_000_001u64
                        }
                    })),
                )
                .await;
                assert_eq!(bad_cap.status(), StatusCode::BAD_REQUEST);
            });
    });
}

