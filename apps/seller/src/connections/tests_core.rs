use super::*;
use axum::{
    routing::{get, post},
    Router,
};

async fn fixture(reply: &'static str, status: StatusCode) -> (String, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let router = Router::new()
        .route("/api/tags", get(|| async { Json(json!({"models":[{"name":"same-model"}]})) }))
        .route("/v1/chat/completions", post(move |Json(body): Json<Value>| async move {
            assert_eq!(body["model"], "same-model");
            (status, [(header::CONNECTION, "close")],
                Json(json!({"choices":[{"message":{"content":reply}}],"usage":{"prompt_tokens":3,"completion_tokens":1}})))
        }));
    let worker = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    (address, worker)
}

#[test]
fn gateway_bases_preserve_prefixes_and_scope_http_to_local_services() {
    for base in ["http://192.168.1.20:38080", "http://localhost:38080/v1", "http://[::1]:38080"] {
        assert_eq!(base_url(base).unwrap().join("responses").unwrap().path(), "/v1/responses");
    }
    assert_eq!(base_url("https://example.com/team/api").unwrap().join("messages").unwrap().path(), "/team/api/messages");
    for invalid in ["http://example.com", "http://8.8.8.8", "http://localhost:38080/?token=secret"] {
        assert!(base_url(invalid).is_err());
    }
}

#[test]
fn unavailable_lan_can_be_probed_before_saving_once() {
    crate::testenv::with_temp_data_dir("lan-permission-wait", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            drop(listener);
            let app = App::open_for_mode(true).await.unwrap();
            let input = |key: &str| ConnectionInput {
                label: "test".into(), base: format!("http://{address}"),
                protocol: Protocol::Responses, key: key.into(),
                network_policy: None, cat_relay_key: None, enabled: None, cat_key_mode: None,
            };
            let save = |key: &str, probe_only| test_and_save(&app, None, input(key), ConnectionTest { probe_only });
            let response = save("fixture", false).await;
            assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
            let body = axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
            assert_eq!(serde_json::from_slice::<Value>(&body).unwrap()["error"]["code"], "local_service_unreachable");
            let listener = tokio::net::TcpListener::bind(address).await.unwrap();
            let router = Router::new().route("/v1/models", get(|headers: axum::http::HeaderMap| async move {
                if headers[header::AUTHORIZATION] == "Bearer fixture" {
                    Json(json!({"data":[{"id":"fixture"}]})).into_response()
                } else {
                    StatusCode::UNAUTHORIZED.into_response()
                }
            }));
            let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
            assert_eq!(save("wrong", true).await.status(), StatusCode::BAD_REQUEST);
            assert_eq!(save("fixture", true).await.status(), StatusCode::OK);
            assert!(saved().unwrap().is_empty());
            assert_eq!(save("fixture", false).await.status(), StatusCode::OK);
            assert_eq!(saved().unwrap().len(), 1);
            server.abort();
        })
    })
}

#[test]
fn local_http_gateway_discovers_models_and_routes_trial_requests() {
    crate::testenv::with_temp_data_dir("local-http-trial", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            let router = Router::new()
                .route("/v1/models", get(|| async { Json(json!({"data":[{"id":"local-test"}]})) }))
                .route("/v1/responses", post(|Json(body): Json<Value>| async move {
                    assert_eq!(body["max_output_tokens"], TRIAL_OUTPUT_TOKENS);
                    Json(json!({"output_text":"long answer".repeat(500)}))
                }));
            let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
            let app = App::open_for_mode(true).await.unwrap();
            let connection = save_connection(&app, None, ConnectionInput { label:"local".into(),
                base, protocol:Protocol::Responses, key:"fixture".into(),
                network_policy: None, cat_relay_key: None, enabled: None, cat_key_mode: None }).await.unwrap();
            let reply = run_trial_with_trace(app, &connection.model_id(0), "long answer", None, false).await;
            assert_eq!(reply.status(), StatusCode::OK);
            let body = axum::body::to_bytes(reply.into_body(), 65536).await.unwrap();
            let data: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(data["output_text"], "long answer".repeat(500));
            server.abort();
        })
    })
}

#[test]
fn same_model_names_are_routed_by_connection_and_history_survives_edits() {
    crate::testenv::with_temp_data_dir("model-connections", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let (first, first_worker) = fixture("first endpoint", StatusCode::OK).await;
            let (second, second_worker) = fixture("second endpoint", StatusCode::OK).await;
            let input = |label: &str, base: &str| ConnectionInput {
                label: label.into(),
                base: base.into(),
                protocol: Protocol::Ollama,
                key: String::new(),
                network_policy: None,
                cat_relay_key: None,
                enabled: None,
                cat_key_mode: None,
            };
            let app = App::open_for_mode(true).await.unwrap();
            let a = save_connection(&app, None, input("First", &first))
                .await
                .unwrap();
            let (_, aliases) = app.local_catalog().await;
            assert_eq!(aliases.get("same-model"), Some(&a.model_id(0)));
            let (_, reserved) = local_ids(&["same-model"].into_iter().collect());
            assert!(!reserved.contains_key("same-model"));
            let b = save_connection(&app, None, input("Second", &second))
                .await
                .unwrap();
            assert_ne!(a.model_id(0), b.model_id(0));
            let (routes, aliases) = app.local_catalog().await;
            assert_eq!(
                aliases.get("same-model").map(String::as_str),
                Some("pool/same-model")
            );
            assert!(routes.contains(&a.model_id(0)) && routes.contains(&b.model_id(0)));
            let pooled_reply = proxy_pooled(
                app.clone(),
                "same-model",
                "/v1/chat/completions",
                None,
                json!({"messages":[{"role":"user","content":"ping"}]}),
            )
            .await;
            assert_eq!(pooled_reply.status(), StatusCode::OK);
            let pooled_bytes = axum::body::to_bytes(pooled_reply.into_body(), 4096)
                .await
                .unwrap();
            let pooled_payload: Value = serde_json::from_slice(&pooled_bytes).unwrap();
            assert!(matches!(
                pooled_payload["choices"][0]["message"]["content"].as_str(),
                Some("first endpoint" | "second endpoint")
            ));
            let make_request = |connection: &Connection| {
                let path = "/v1/chat/completions";
                let id = connection.model_id(0);
                let body = json!({"messages":[{"role":"user","content":"ping"}]});
                let app = app.clone();
                async move {
                    let response = proxy(app, &id, path, None, body).await;
                    assert_eq!(response.status(), StatusCode::OK);
                    let request_id = response.headers()["x-modelcat-request-id"]
                        .to_str()
                        .unwrap()
                        .to_owned();
                    let bytes = axum::body::to_bytes(response.into_body(), 4096)
                        .await
                        .unwrap();
                    let payload: Value = serde_json::from_slice(&bytes).unwrap();
                    (request_id, payload)
                }
            };
            let ((first_id, first_body), (second_id, second_body)) =
                tokio::join!(make_request(&a), make_request(&b));
            assert_eq!(
                first_body["choices"][0]["message"]["content"],
                "first endpoint"
            );
            assert_eq!(
                second_body["choices"][0]["message"]["content"],
                "second endpoint"
            );
            let renamed = save_connection(&app, Some(a.id.clone()), input("Renamed", &first))
                .await
                .unwrap();
            assert_eq!(a.model_id(0), renamed.model_id(0));
            let records = app.records.lock().unwrap();
            let first_record = records.iter().find(|row| row.id == first_id).unwrap();
            let second_record = records.iter().find(|row| row.id == second_id).unwrap();
            assert_eq!(first_record.source_label.as_deref(), Some("First"));
            assert_eq!(second_record.source_label.as_deref(), Some("Second"));
            assert_eq!(first_record.input_tokens, 3);
            assert_eq!(second_record.output_tokens, 1);
            first_worker.abort();
            second_worker.abort();
        });
    });
}

#[test]
fn trace_distinguishes_model_http_failure_from_unreachable_endpoint() {
    crate::testenv::with_temp_data_dir("model-trace-failure", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let (address, worker) = fixture("rejected", StatusCode::UNAUTHORIZED).await;
            let app = App::open_for_mode(true).await.unwrap();
            let connection = save_connection(&app, None, ConnectionInput {
                label: "Fixture source".into(),
                base: address,
                protocol: Protocol::Ollama,
                key: String::new(),
                network_policy: None,
                cat_relay_key: None,
                enabled: None,
                cat_key_mode: None,
            }).await.unwrap();
            let model = connection.model_id(0);
            let request = json!({"messages":[{"role":"user","content":"ping"}]});
            let call = |response: Response, expected_status, expected_failure| {
                let app = Arc::clone(&app);
                async move {
                    assert_eq!(response.status(), expected_status);
                    let id = response.headers()["x-modelcat-request-id"].to_str().unwrap().to_owned();
                    axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
                    let records = app.records.lock().unwrap();
                    let record = records.iter().find(|record| record.id == id).unwrap();
                    assert_eq!(record.failure_at, Some(expected_failure));
                }
            };
            let path = "/v1/chat/completions";
            call(proxy(app.clone(), &model, path, None, request.clone()).await,
                StatusCode::UNAUTHORIZED, FailureAt::Model).await;
            worker.abort();
            assert!(worker.await.unwrap_err().is_cancelled());
            call(proxy(app.clone(), &model, path, None, request).await,
                StatusCode::BAD_GATEWAY, FailureAt::ModelRoute).await;
        });
    });
}

#[test]
fn connection_serde_is_backwards_compatible_and_reads_gemini_usage() {
    let legacy_json = json!({
        "id": "old-1",
        "label": "Legacy",
        "base": "https://api.example.com/v1/",
        "protocol": "chat_completions",
        "models": ["gpt-4o"],
        "key": "sk-test"
    });
    let conn: Connection = serde_json::from_value(legacy_json).unwrap();
    assert!(conn.enabled);
    assert!(conn.antigravity.is_none());
    assert_eq!(conn.network_policy, AccountNetworkPolicy::default());

    let mut record = LocalRecord::default();
    read_usage(
        &json!({"usageMetadata":{"promptTokenCount":42,"candidatesTokenCount":17,"cachedContentTokenCount":9}}),
        &mut record,
    );
    assert_eq!((record.input_tokens, record.output_tokens, record.cache_tokens), (42, 17, 9));

    let mut wrapped = LocalRecord::default();
    read_usage(
        &json!({"response":{"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":5}}}),
        &mut wrapped,
    );
    assert_eq!((wrapped.input_tokens, wrapped.output_tokens), (10, 5));
}

async fn spawn_codex_egress_proxy(
    ip_reply: &'static str,
    responses_status: &'static str,
    retry_after: Option<&'static str>,
    responses_body: &'static str,
    content_type: &'static str,
) -> (
    std::net::SocketAddr,
    Arc<std::sync::atomic::AtomicUsize>,
    tokio::task::JoinHandle<()>,
) {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let hits = Arc::new(AtomicUsize::new(0));
    let counter = hits.clone();
    let handle = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            counter.fetch_add(1, Ordering::SeqCst);
            tokio::spawn(async move {
                let mut buf = [0u8; 8192];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let resp = if req.contains("/ip") {
                    let body = format!(r#"{{"ip":"{ip_reply}"}}"#);
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    )
                } else {
                    let retry_hdr = retry_after
                        .map(|v| format!("Retry-After: {v}\r\n"))
                        .unwrap_or_default();
                    format!(
                        "HTTP/1.1 {responses_status}\r\nContent-Type: {content_type}\r\n{retry_hdr}Content-Length: {}\r\nConnection: close\r\n\r\n{responses_body}",
                        responses_body.len()
                    )
                };
                let _ = socket.write_all(resp.as_bytes()).await;
                let _ = socket.shutdown().await;
            });
        }
    });
    (addr, hits, handle)
}

#[test]
fn codex_pooled_per_account_proxy_isolation_sticky_affinity_and_429_failover() {
    use std::sync::atomic::Ordering;
    crate::testenv::with_temp_data_dir("codex-pool-429-failover", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let sse_ok_b = "data:{\"type\":\"response.completed\",\"response\":{\"id\":\"resp_b\",\"status\":\"completed\",\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"from-codex-b\"}]}],\"usage\":{\"input_tokens\":7,\"output_tokens\":3}}}\n\n";

            let (proxy_a, hits_a, handle_a) = spawn_codex_egress_proxy(
                "198.51.100.10",
                "429 Too Many Requests",
                Some("45"),
                r#"{"error":{"message":"rate limit exceeded"}}"#,
                "application/json",
            )
            .await;
            let (proxy_b, hits_b, handle_b) = spawn_codex_egress_proxy(
                "203.0.113.20",
                "200 OK",
                None,
                sse_ok_b,
                "text/event-stream",
            )
            .await;

            let app = App::open_for_mode(true).await.unwrap();
            let make_codex = |id: &str, label: &str, proxy_addr: std::net::SocketAddr| {
                let (key, cred) = codex::Credential::from_tokens(
                    &json!({"access_token": format!("tok-{id}"), "refresh_token": format!("ref-{id}"), "expires_in": 3600}),
                    None,
                )
                .unwrap();
                Connection {
                    id: id.into(),
                    label: label.into(),
                    base: "http://codex.fixture.invalid/backend-api/codex/".into(),
                    protocol: Protocol::Responses,
                    models: vec!["gpt-5.4".into()],
                    key,
                    oauth: Some(cred),
                    antigravity: None,
                    claude_oauth: None,
                    network_policy: AccountNetworkPolicy {
                        mode: EgressMode::DedicatedProxy {
                            proxy_url: format!("http://{proxy_addr}"),
                        },
                        strict_egress_lock: true,
                        ip_probe_url: Some("http://probe.fixture.invalid/ip".into()),
                    },
                    enabled: true,
                    private_bridge_enabled: false,
                    cat_models: vec![],
                    cat_key_mode: CatKeyMode::Global,
                }
            };

            let conn_a = make_codex("codex-a", "Codex A", proxy_a);
            let conn_b = make_codex("codex-b", "Codex B", proxy_b);
            persist(&[conn_a.clone(), conn_b.clone()]).unwrap();

            // Both connections advertise gpt-5.4 -> alias resolves to pool/gpt-5.4.
            let (_, aliases) = app.local_catalog().await;
            assert_eq!(aliases.get("gpt-5.4").map(String::as_str), Some("pool/gpt-5.4"));

            // Request 1: hits Codex A (429 with Retry-After: 45) -> pre-stream failover to Codex B (200 OK).
            let mut headers = axum::http::HeaderMap::new();
            headers.insert("x-modelcat-session", HeaderValue::from_static("sess-codex-1"));
            let resp1 = proxy_pooled(
                app.clone(),
                "gpt-5.4",
                "/v1/responses",
                Some(&headers),
                json!({"model": "gpt-5.4", "input": "hello", "stream": false}),
            )
            .await;
            assert_eq!(resp1.status(), StatusCode::OK);
            let body1 = axum::body::to_bytes(resp1.into_body(), 8192).await.unwrap();
            let json1: Value = serde_json::from_slice(&body1).unwrap();
            assert_eq!(json1["id"], "resp_b");
            assert_eq!(hits_a.load(Ordering::SeqCst), 1, "Codex A should have been tried first");
            assert_eq!(hits_b.load(Ordering::SeqCst), 1, "Codex B should have served failover");

            // Codex A must now be cooling down in connection_pool.
            let now_ts = crate::state::now();
            let state_a = app.connection_pool.account_state("codex-a").unwrap();
            let cd_a = state_a
                .lanes
                .get("gpt-5.4")
                .and_then(|l| l.cooldown_until)
                .or(state_a.account_cooldown_until);
            assert!(cd_a.is_some_and(|t| t >= now_ts + 40), "expected >=40s cooldown from Retry-After: 45, got {cd_a:?}");

            // Request 2 with same session goes straight to Codex B (sticky affinity + A cooling), ZERO hits on A.
            let resp2 = proxy_pooled(
                app.clone(),
                "gpt-5.4",
                "/v1/responses",
                Some(&headers),
                json!({"model": "gpt-5.4", "input": "follow up", "stream": false}),
            )
            .await;
            assert_eq!(resp2.status(), StatusCode::OK);
            assert_eq!(hits_a.load(Ordering::SeqCst), 1);
            assert_eq!(hits_b.load(Ordering::SeqCst), 2);

            // Targeted test_connection on Codex B verifies egress IP + token + /responses ping.
            let test_b = test_connection(
                State(app.clone()),
                Path("codex-b".into()),
                Bytes::from_static(b"{}"),
            )
            .await;
            assert_eq!(test_b.status(), StatusCode::OK);
            let tb_bytes = axum::body::to_bytes(test_b.into_body(), 8192).await.unwrap();
            let tb_json: Value = serde_json::from_slice(&tb_bytes).unwrap();
            assert_eq!(tb_json["ok"], true);
            assert_eq!(tb_json["status"], "healthy");
            assert_eq!(tb_json["egress_ip"], "203.0.113.20");
            assert_eq!(tb_json["http_status"], 200);
            assert!(tb_json["ttft_ms"].as_u64().is_some());
            assert_eq!(tb_json["token_valid"], true);
            assert!(tb_json["token_expires_at"].as_i64().is_some());

            // Targeted test_connection on Codex A verifies egress IP + 429 rate_limited + cooldown_until.
            let test_a = test_connection(
                State(app.clone()),
                Path("codex-a".into()),
                Bytes::from_static(b"{}"),
            )
            .await;
            assert_eq!(test_a.status(), StatusCode::OK);
            let ta_bytes = axum::body::to_bytes(test_a.into_body(), 8192).await.unwrap();
            let ta_json: Value = serde_json::from_slice(&ta_bytes).unwrap();
            assert_eq!(ta_json["ok"], false);
            assert_eq!(ta_json["status"], "rate_limited");
            assert_eq!(ta_json["egress_ip"], "198.51.100.10");
            assert_eq!(ta_json["http_status"], 429);
            assert!(ta_json["cooldown_until"].as_i64().is_some());

            // Updating Codex B's network_policy via tested_connection preserves OAuth tokens & models.
            let updated = save_connection(
                &app,
                Some("codex-b".into()),
                ConnectionInput {
                    label: "Codex B Renamed".into(),
                    base: String::new(),
                    protocol: Protocol::Responses,
                    key: String::new(),
                    network_policy: Some(AccountNetworkPolicy {
                        mode: EgressMode::DedicatedProxy {
                            proxy_url: format!("http://{proxy_b}"),
                        },
                        strict_egress_lock: true,
                        ip_probe_url: Some("http://probe.fixture.invalid/ip".into()),
                    }),
                    cat_relay_key: None,
                    enabled: Some(true),
                    cat_key_mode: None,
                },
            )
            .await
            .unwrap();
            assert_eq!(updated.label, "Codex B Renamed");
            assert!(updated.oauth.is_some());
            assert_eq!(updated.models, vec!["gpt-5.4"]);

            handle_a.abort();
            handle_b.abort();
        });
    });
}

#[test]
fn codex_pooled_fails_over_prestream_on_proxy_outage() {
    use std::sync::atomic::Ordering;
    crate::testenv::with_temp_data_dir("codex-pool-proxy-outage", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let dead_addr = dead_listener.local_addr().unwrap();
            drop(dead_listener);

            let sse_ok = "data:{\"type\":\"response.completed\",\"response\":{\"id\":\"resp_healthy\",\"status\":\"completed\",\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"ok\"}]}]}}\n\n";
            let (healthy_proxy, healthy_hits, healthy_handle) = spawn_codex_egress_proxy(
                "203.0.113.55",
                "200 OK",
                None,
                sse_ok,
                "text/event-stream",
            )
            .await;

            let app = App::open_for_mode(true).await.unwrap();
            let make_codex = |id: &str, proxy_addr: std::net::SocketAddr| {
                let (key, cred) = codex::Credential::from_tokens(
                    &json!({"access_token": format!("tok-{id}"), "refresh_token": format!("ref-{id}"), "expires_in": 3600}),
                    None,
                )
                .unwrap();
                Connection {
                    id: id.into(),
                    label: id.into(),
                    base: "http://codex.fixture.invalid/backend-api/codex/".into(),
                    protocol: Protocol::Responses,
                    models: vec!["gpt-5.4".into()],
                    key,
                    oauth: Some(cred),
                    antigravity: None,
                    claude_oauth: None,
                    network_policy: AccountNetworkPolicy {
                        mode: EgressMode::DedicatedProxy {
                            proxy_url: format!("http://{proxy_addr}"),
                        },
                        strict_egress_lock: true,
                        ip_probe_url: None,
                    },
                    enabled: true,
                    private_bridge_enabled: false,
                    cat_models: vec![],
                    cat_key_mode: CatKeyMode::Global,
                }
            };

            persist(&[
                make_codex("codex-1-dead", dead_addr),
                make_codex("codex-2-ok", healthy_proxy),
            ])
            .unwrap();

            let resp = proxy_pooled(
                app.clone(),
                "gpt-5.4",
                "/v1/responses",
                None,
                json!({"model": "gpt-5.4", "input": "ping", "stream": false}),
            )
            .await;
            assert_eq!(resp.status(), StatusCode::OK);
            let body = axum::body::to_bytes(resp.into_body(), 8192).await.unwrap();
            let payload: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(payload["id"], "resp_healthy");
            assert_eq!(healthy_hits.load(Ordering::SeqCst), 1);

            healthy_handle.abort();
        });
    });
}

#[test]
fn codex_forward_falls_back_to_http_when_ws_rejected_426() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    crate::testenv::with_temp_data_dir("codex-ws-http-fallback", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let ws_rejects = Arc::new(AtomicUsize::new(0));
            let http_hits = Arc::new(AtomicUsize::new(0));
            let ws_rejects_srv = Arc::clone(&ws_rejects);
            let http_hits_srv = Arc::clone(&http_hits);

            let sse_reply = "data:{\"type\":\"response.completed\",\"response\":{\"id\":\"resp_http_fallback\",\"status\":\"completed\",\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"fallback ok\"}]}],\"usage\":{\"input_tokens\":5,\"output_tokens\":3}}}\n\n";
            let router = Router::new().route(
                "/backend-api/codex/responses",
                axum::routing::get({
                    let ws_rejects_srv = ws_rejects_srv.clone();
                    move || {
                        let ws_rejects_srv = ws_rejects_srv.clone();
                        async move {
                            ws_rejects_srv.fetch_add(1, Ordering::SeqCst);
                            StatusCode::UPGRADE_REQUIRED
                        }
                    }
                })
                .post({
                    let http_hits_srv = http_hits_srv.clone();
                    move || {
                        let http_hits_srv = http_hits_srv.clone();
                        async move {
                            http_hits_srv.fetch_add(1, Ordering::SeqCst);
                            (
                                [(header::CONTENT_TYPE, "text/event-stream")],
                                sse_reply,
                            )
                        }
                    }
                }),
            );
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            let (key, cred) = codex::Credential::from_tokens(
                &json!({"access_token": "tok-fb", "refresh_token": "ref-fb", "expires_in": 3600}),
                None,
            )
            .unwrap();
            let conn = Connection {
                id: "codex-fb".into(),
                label: "Codex Fallback".into(),
                base: format!("http://{addr}/backend-api/codex/"),
                protocol: Protocol::Responses,
                models: vec!["gpt-5.4".into()],
                key,
                oauth: Some(cred),
                antigravity: None,
                claude_oauth: None,
                network_policy: AccountNetworkPolicy {
                    mode: EgressMode::Direct,
                    strict_egress_lock: true,
                    ip_probe_url: None,
                },
                enabled: true,
                private_bridge_enabled: false,
                cat_models: vec![],
                cat_key_mode: CatKeyMode::Global,
            };
            persist(&[conn.clone()]).unwrap();

            let resp = forward(
                app.clone(),
                conn,
                "gpt-5.4".into(),
                "responses",
                None,
                json!({"model": "gpt-5.4", "input": "hi", "stream": false}),
                None,
            )
            .await;
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = axum::body::to_bytes(resp.into_body(), 8192).await.unwrap();
            let parsed: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(parsed["id"], "resp_http_fallback");
            assert_eq!(ws_rejects.load(Ordering::SeqCst), 1, "should have attempted WS upgrade first");
            assert_eq!(http_hits.load(Ordering::SeqCst), 1, "should have fallen back cleanly to HTTP POST");

            server.abort();
        });
    });
}

#[test]
fn connection_view_exposes_has_key_without_leaking_secret() {
    let make_conn = |id: &str, base: &str, protocol: Protocol, key: &str| Connection {
        id: id.into(),
        label: id.into(),
        base: base.into(),
        protocol,
        models: vec!["demo-model".into()],
        key: key.into(),
        oauth: None,
        antigravity: None,
        claude_oauth: None,
        network_policy: AccountNetworkPolicy::default(),
        enabled: true,
        private_bridge_enabled: false,
        cat_models: vec![],
        cat_key_mode: CatKeyMode::Global,
    };

    let secret = "sk-super-secret-agent-plan";
    let keyed_loopback = make_conn(
        "agent-plan",
        "http://127.0.0.1:18322/v1/",
        Protocol::ChatCompletions,
        secret,
    );
    let keyless_loopback = make_conn(
        "linbo-edge",
        "http://127.0.0.1:8000/v1/",
        Protocol::ChatCompletions,
        "",
    );
    let ollama = make_conn("local-ollama", "http://127.0.0.1:11434", Protocol::Ollama, "");

    let keyed_view = keyed_loopback
        .view_with_context_origin_and_aliases(None, None, None, None, None, None, 0);
    assert_eq!(keyed_view["has_key"], json!(true));
    assert!(keyed_view.get("key").is_none());
    assert!(
        !keyed_view.to_string().contains(secret),
        "connection view must never expose raw API keys"
    );

    let keyless_view = keyless_loopback
        .view_with_context_origin_and_aliases(None, None, None, None, None, None, 0);
    assert_eq!(keyless_view["has_key"], json!(false));

    let ollama_view =
        ollama.view_with_context_origin_and_aliases(None, None, None, None, None, None, 0);
    assert_eq!(ollama_view["has_key"], json!(false));
}

#[test]
fn tested_connection_preserves_key_on_protocol_switch_for_same_base() {
    crate::testenv::with_temp_data_dir("preserve-key-protocol-switch", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let expected_key = "sk-loopback-agent-plan";
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base = format!("http://{}/v1/", listener.local_addr().unwrap());
            let router = Router::new().route(
                "/v1/models",
                get(move |headers: axum::http::HeaderMap| async move {
                    let bearer_ok = headers
                        .get(header::AUTHORIZATION)
                        .and_then(|v| v.to_str().ok())
                        == Some(&format!("Bearer {expected_key}"));
                    let anthropic_ok = headers
                        .get("x-api-key")
                        .and_then(|v| v.to_str().ok())
                        == Some(expected_key);
                    if bearer_ok || anthropic_ok {
                        Json(json!({"data":[{"id":"gpt-5.4"}]})).into_response()
                    } else {
                        StatusCode::UNAUTHORIZED.into_response()
                    }
                }),
            );
            let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
            let app = App::open_for_mode(true).await.unwrap();

            // 1. Loopback API-key gateway: ChatCompletions -> Responses -> Messages with empty key input.
            let created = save_connection(
                &app,
                None,
                ConnectionInput {
                    label: "Agent plan".into(),
                    base: base.clone(),
                    protocol: Protocol::ChatCompletions,
                    key: expected_key.into(),
                    network_policy: None,
                    cat_relay_key: None,
                    enabled: None,
                    cat_key_mode: None,
                },
            )
            .await
            .unwrap();
            assert_eq!(created.key, expected_key);

            let (switched_responses, _, _) = lifecycle::tested_connection(
                &app,
                Some(created.id.clone()),
                ConnectionInput {
                    label: "Agent plan".into(),
                    base: base.clone(),
                    protocol: Protocol::Responses,
                    key: String::new(),
                    network_policy: None,
                    cat_relay_key: None,
                    enabled: Some(true),
                    cat_key_mode: None,
                },
            )
            .await
            .expect("switching ChatCompletions -> Responses on same loopback base should reuse saved key");
            assert_eq!(switched_responses.protocol, Protocol::Responses);
            assert_eq!(switched_responses.key, expected_key);

            let (switched_messages, _, _) = lifecycle::tested_connection(
                &app,
                Some(created.id.clone()),
                ConnectionInput {
                    label: "Agent plan".into(),
                    base: base.clone(),
                    protocol: Protocol::Messages,
                    key: String::new(),
                    network_policy: None,
                    cat_relay_key: None,
                    enabled: Some(true),
                    cat_key_mode: None,
                },
            )
            .await
            .expect("switching ChatCompletions -> Messages on same loopback base should reuse saved key");
            assert_eq!(switched_messages.protocol, Protocol::Messages);
            assert_eq!(switched_messages.key, expected_key);

            // 2. Remote HTTPS connection: switching ChatCompletions -> Responses on the same base
            // reuses old.key and passes API key validation (fails only later on dead local proxy).
            let dead_proxy = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let dead_proxy_addr = dead_proxy.local_addr().unwrap();
            drop(dead_proxy);

            let remote_conn = Connection {
                id: "remote-https-1".into(),
                label: "Remote API".into(),
                base: "https://api.example.com/v1/".into(),
                protocol: Protocol::ChatCompletions,
                models: vec!["gpt-4o".into()],
                key: "sk-remote-secret".into(),
                oauth: None,
                antigravity: None,
                claude_oauth: None,
                network_policy: AccountNetworkPolicy {
                    mode: EgressMode::DedicatedProxy {
                        proxy_url: format!("http://{dead_proxy_addr}"),
                    },
                    strict_egress_lock: false,
                    ip_probe_url: None,
                },
                enabled: true,
                private_bridge_enabled: false,
                cat_models: vec![],
                cat_key_mode: CatKeyMode::Global,
            };
            persist(&[created, remote_conn]).unwrap();

            let remote_err = lifecycle::tested_connection(
                &app,
                Some("remote-https-1".into()),
                ConnectionInput {
                    label: "Remote API".into(),
                    base: "https://api.example.com/v1/".into(),
                    protocol: Protocol::Responses,
                    key: String::new(),
                    network_policy: None,
                    cat_relay_key: None,
                    enabled: Some(true),
                    cat_key_mode: None,
                },
            )
            .await
            .err()
            .expect("dead proxy should prevent network discovery");
            assert!(
                !remote_err.to_string().contains("请输入有效的 API Key"),
                "same-base HTTPS protocol switch must reuse saved API key instead of failing key validation, got: {remote_err}"
            );

            server.abort();
        });
    });
}

#[test]
fn tested_connection_does_not_reuse_key_when_base_changes() {
    use std::sync::atomic::{AtomicBool, Ordering};
    crate::testenv::with_temp_data_dir("no-key-reuse-different-base", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = App::open_for_mode(true).await.unwrap();

            // 1. Remote host change must reject empty key (SSRF / key-exfiltration boundary).
            let remote_conn = Connection {
                id: "remote-host-1".into(),
                label: "Remote Host".into(),
                base: "https://api.example.com/v1/".into(),
                protocol: Protocol::ChatCompletions,
                models: vec!["gpt-4o".into()],
                key: "sk-do-not-leak".into(),
                oauth: None,
                antigravity: None,
                claude_oauth: None,
                network_policy: AccountNetworkPolicy::default(),
                enabled: true,
                private_bridge_enabled: false,
                cat_models: vec![],
                cat_key_mode: CatKeyMode::Global,
            };

            // 2. Loopback port change must not leak old.key to a different local service.
            let leaked_auth = Arc::new(AtomicBool::new(false));
            let leaked_auth_srv = Arc::clone(&leaked_auth);
            let listener_b = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base_b = format!("http://{}/v1/", listener_b.local_addr().unwrap());
            let router_b = Router::new().route(
                "/v1/models",
                get(move |headers: axum::http::HeaderMap| {
                    let leaked_auth_srv = Arc::clone(&leaked_auth_srv);
                    async move {
                        if headers.contains_key(header::AUTHORIZATION)
                            || headers.contains_key("x-api-key")
                        {
                            leaked_auth_srv.store(true, Ordering::SeqCst);
                        }
                        Json(json!({"data":[{"id":"local-b"}]})).into_response()
                    }
                }),
            );
            let server_b =
                tokio::spawn(async move { axum::serve(listener_b, router_b).await.unwrap() });

            let loopback_a = Connection {
                id: "loopback-a".into(),
                label: "Loopback A".into(),
                base: "http://127.0.0.1:18322/v1/".into(),
                protocol: Protocol::ChatCompletions,
                models: vec!["local-a".into()],
                key: "sk-secret-a".into(),
                oauth: None,
                antigravity: None,
                claude_oauth: None,
                network_policy: AccountNetworkPolicy::default(),
                enabled: true,
                private_bridge_enabled: false,
                cat_models: vec![],
                cat_key_mode: CatKeyMode::Global,
            };
            persist(&[remote_conn, loopback_a]).unwrap();

            let err = lifecycle::tested_connection(
                &app,
                Some("remote-host-1".into()),
                ConnectionInput {
                    label: "Remote Host".into(),
                    base: "https://other.example.com/v1/".into(),
                    protocol: Protocol::Responses,
                    key: String::new(),
                    network_policy: None,
                    cat_relay_key: None,
                    enabled: Some(true),
                    cat_key_mode: None,
                },
            )
            .await
            .err()
            .expect("changing remote host with empty key must be rejected");
            assert!(
                err.to_string().contains("请输入有效的 API Key"),
                "expected API key rejection on host change, got: {err}"
            );

            let (moved_loopback, _, _) = lifecycle::tested_connection(
                &app,
                Some("loopback-a".into()),
                ConnectionInput {
                    label: "Loopback B".into(),
                    base: base_b,
                    protocol: Protocol::Responses,
                    key: String::new(),
                    network_policy: None,
                    cat_relay_key: None,
                    enabled: Some(true),
                    cat_key_mode: None,
                },
            )
            .await
            .unwrap();
            assert!(
                moved_loopback.key.is_empty(),
                "changing loopback port with empty key must not carry over prior secret"
            );
            assert!(
                !leaked_auth.load(Ordering::SeqCst),
                "prior API key must never be sent to the new loopback endpoint"
            );

            server_b.abort();
        });
    });
}

