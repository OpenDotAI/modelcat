use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use serde_json::{json, Value};

use crate::{
    connections::{persist, saved, CatKeyMode, Connection, Protocol},
    net_policy::{AccountNetworkPolicy, EgressMode},
    state::App,
};

use super::{
    oauth::{
        browser_launch, cancel, is_transient_poll_error_text, poll_device_token, save_authorized,
        start, Pending, Start, MAX_TRANSIENT_POLL_ERRORS,
    },
    token::{discover, refresh_if_needed_at, Credential},
    BASE,
};

#[test]
fn authorization_survives_unavailable_model_list() {
    crate::testenv::with_temp_data_dir("oauth-save-before-discover", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = App::open_for_mode(true).await.unwrap();
            // The test proxy immediately rejects upstream connections.
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            app.config.write().await.upstream_proxy =
                format!("http://{}", listener.local_addr().unwrap());
            tokio::spawn(async move {
                while let Ok((socket, _)) = listener.accept().await {
                    drop(socket);
                }
            });
            let (key, credential) = Credential::from_tokens(
                &json!({
                    "access_token":"fixture", "refresh_token":"fixture-refresh", "expires_in":3600
                }),
                None,
            )
            .unwrap();
            let mut connection = Connection {
                id: "fixture".into(),
                label: "fixture".into(),
                base: BASE.into(),
                protocol: Protocol::Responses,
                key,
                oauth: Some(credential),
                antigravity: None,
                claude_oauth: None,
                network_policy: Default::default(),
                enabled: true,
                models: vec![],
                private_bridge_enabled: false,
                cat_models: vec![],
                cat_key_mode: CatKeyMode::Global,
            };
            let view = save_authorized(&app, connection.clone(), None)
                .await
                .unwrap();
            assert_eq!(view["model_check_failed"], true);
            let mut entries = saved().unwrap();
            assert_eq!(entries.len(), 1);
            assert!(entries[0].oauth.is_some());
            entries[0].models.push("previous-model".into());
            persist(&entries).unwrap();
            connection.key = "renewed".into();
            save_authorized(&app, connection, Some("fixture"))
                .await
                .unwrap();
            let entries = saved().unwrap();
            assert_eq!(entries.len(), 1);
            assert_eq!(entries[0].key, "renewed");
            assert_eq!(entries[0].models, ["previous-model"]);
        });
    });
}

async fn spawn_codex_mock_proxy(
    models_body: &'static str,
    token_body: &'static str,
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
                let mut buf = [0u8; 4096];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let body = if req.contains("/oauth/token") {
                    token_body
                } else {
                    models_body
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = socket.write_all(resp.as_bytes()).await;
                let _ = socket.shutdown().await;
            });
        }
    });
    (addr, hits, handle)
}

#[test]
fn start_validates_and_retains_per_account_network_policy() {
    crate::testenv::with_temp_data_dir("codex-start-policy", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = App::open_for_mode(true).await.unwrap();
            // Empty dedicated proxy must fail closed immediately.
            let bad_resp = start(
                State(app.clone()),
                Json(Start {
                    browser: true,
                    label: "Bad Proxy".into(),
                    id: None,
                    network_policy: Some(AccountNetworkPolicy {
                        mode: EgressMode::DedicatedProxy {
                            proxy_url: "   ".into(),
                        },
                        strict_egress_lock: true,
                        ip_probe_url: None,
                    }),
                    cat_relay_key: None,
                    proxy_url: None,
                    strict_egress_lock: None,
                }),
            )
            .await;
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

            // Valid dedicated proxy via proxy_url defaults strict_egress_lock = true.
            let ok_resp = start(
                State(app.clone()),
                Json(Start {
                    browser: true,
                    label: "Codex A".into(),
                    id: None,
                    network_policy: None,
                    cat_relay_key: None,
                    proxy_url: Some("socks5://127.0.0.1:10801".into()),
                    strict_egress_lock: None,
                }),
            )
            .await;
            assert_eq!(ok_resp.status(), StatusCode::OK);
            let start_bytes = axum::body::to_bytes(ok_resp.into_body(), 4096)
                .await
                .unwrap();
            let start_json: Value = serde_json::from_slice(&start_bytes).unwrap();
            let flow_id = start_json["id"].as_str().unwrap().to_owned();

            {
                let slot = app.codex_device.lock().await;
                let pending = slot.as_ref().unwrap();
                assert!(pending.network_policy.strict_egress_lock);
                assert_eq!(
                    pending.network_policy.mode,
                    EgressMode::DedicatedProxy {
                        proxy_url: "socks5://127.0.0.1:10801".into()
                    }
                );
            }

            let launch_resp = browser_launch(State(app.clone()), Path(flow_id.clone())).await;
            assert_eq!(launch_resp.status(), StatusCode::OK);
            let launch_bytes = axum::body::to_bytes(launch_resp.into_body(), 4096)
                .await
                .unwrap();
            let launch_json: Value = serde_json::from_slice(&launch_bytes).unwrap();
            assert_eq!(launch_json["proxy"], "socks5h://127.0.0.1:10801");

            let _ = cancel(State(app), Path(flow_id)).await;
        });
    });
}

#[test]
fn codex_discover_and_refresh_isolate_per_account_proxies_and_fail_closed() {
    use std::sync::atomic::Ordering;
    crate::testenv::with_temp_data_dir("codex-proxy-isolation", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let (proxy_a, hits_a, handle_a) = spawn_codex_mock_proxy(
                r#"{"models":[{"slug":"gpt-5.4"}]}"#,
                r#"{"access_token":"tok-a-fresh","refresh_token":"ref-a-2","expires_in":3600}"#,
            )
            .await;
            let (proxy_b, hits_b, handle_b) = spawn_codex_mock_proxy(
                r#"{"models":[{"slug":"gpt-5.4"},{"slug":"codex-mini"}]}"#,
                r#"{"access_token":"tok-b-fresh","refresh_token":"ref-b-2","expires_in":3600}"#,
            )
            .await;
            let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let dead_addr = dead_listener.local_addr().unwrap();
            drop(dead_listener);

            let app = App::open_for_mode(true).await.unwrap();
            let make_conn = |id: &str, proxy_addr: std::net::SocketAddr, tok: &str| {
                let (key, cred) = Credential::from_tokens(
                    &json!({"access_token": tok, "refresh_token": format!("ref-{id}"), "expires_in": 60}),
                    None,
                )
                .unwrap();
                Connection {
                    id: id.into(),
                    label: id.into(),
                    base: "http://codex.fixture.invalid/backend-api/codex/".into(),
                    protocol: Protocol::Responses,
                    models: vec![],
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

            let conn_a = make_conn("codex-a", proxy_a, "tok-a-old");
            let conn_b = make_conn("codex-b", proxy_b, "tok-b-old");
            let conn_dead = make_conn("codex-dead", dead_addr, "tok-dead");
            persist(&[conn_a.clone(), conn_b.clone(), conn_dead.clone()]).unwrap();

            let cfg = app.config.read().await.clone();

            // Account A discover + refresh strictly hit Proxy A (zero hits on Proxy B).
            let models_a = discover(&app, &conn_a, &cfg).await.unwrap();
            assert_eq!(models_a, vec!["gpt-5.4"]);
            assert_eq!(hits_a.load(Ordering::SeqCst), 1);
            assert_eq!(hits_b.load(Ordering::SeqCst), 0);

            let refreshed_a =
                refresh_if_needed_at(&app, "codex-a", false, "http://auth.fixture.invalid")
                    .await
                    .unwrap();
            assert_eq!(refreshed_a.key, "tok-a-fresh");
            assert_eq!(hits_a.load(Ordering::SeqCst), 2);
            assert_eq!(hits_b.load(Ordering::SeqCst), 0);

            // Account B discover + refresh strictly hit Proxy B (no additional hits on Proxy A).
            let models_b = discover(&app, &conn_b, &cfg).await.unwrap();
            assert_eq!(models_b, vec!["codex-mini", "gpt-5.4"]);
            assert_eq!(hits_a.load(Ordering::SeqCst), 2);
            assert_eq!(hits_b.load(Ordering::SeqCst), 1);

            let refreshed_b =
                refresh_if_needed_at(&app, "codex-b", false, "http://auth.fixture.invalid")
                    .await
                    .unwrap();
            assert_eq!(refreshed_b.key, "tok-b-fresh");
            assert_eq!(hits_a.load(Ordering::SeqCst), 2);
            assert_eq!(hits_b.load(Ordering::SeqCst), 2);

            // Unreachable dedicated proxy fails closed with zero cross-hits.
            assert!(discover(&app, &conn_dead, &cfg).await.is_err());
            assert!(
                refresh_if_needed_at(&app, "codex-dead", true, "http://auth.fixture.invalid")
                    .await
                    .is_err()
            );
            assert_eq!(hits_a.load(Ordering::SeqCst), 2);
            assert_eq!(hits_b.load(Ordering::SeqCst), 2);

            handle_a.abort();
            handle_b.abort();
        });
    });
}

#[test]
fn device_code_poll_recovers_from_transient_connection_eof_and_bounds_retries() {
    assert!(is_transient_poll_error_text(
        "connection error: peer closed connection without sending TLS close_notify: https://docs.rs/rustls"
    ));
    assert!(is_transient_poll_error_text(
        "unexpected EOF during handshake"
    ));
    assert!(is_transient_poll_error_text("broken pipe"));
    assert!(is_transient_poll_error_text("Connection reset by peer"));
    assert!(!is_transient_poll_error_text("invalid certificate"));

    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_srv = Arc::clone(&hits);
        let server = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let n = hits_srv.fetch_add(1, Ordering::SeqCst);
                tokio::spawn(async move {
                    let mut buf = [0u8; 1024];
                    let _ = stream.read(&mut buf).await;
                    if n < 2 {
                        // Abruptly close without HTTP response to simulate unexpected EOF.
                        drop(stream);
                        return;
                    }
                    let resp = "HTTP/1.1 404 Not Found\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });

        let http = asale_client_core::http::build_strict(
            None,
            Duration::from_secs(3),
            Some(Duration::from_secs(5)),
            true,
        )
        .unwrap();
        let url = format!("http://{addr}/token");
        let mut errors = 0u8;

        // First two polls encounter abrupt EOF -> tolerated as pending (Ok(None)).
        assert!(poll_device_token(&http, &url, "dev", "ABCD", &mut errors)
            .await
            .unwrap()
            .is_none());
        assert_eq!(errors, 1);
        assert!(poll_device_token(&http, &url, "dev", "ABCD", &mut errors)
            .await
            .unwrap()
            .is_none());
        assert_eq!(errors, 2);

        // Third poll succeeds (HTTP 404 pending) and resets transient counter back to 0.
        let resp = poll_device_token(&http, &url, "dev", "ABCD", &mut errors)
            .await
            .unwrap()
            .expect("expected HTTP response after recovery");
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
        assert_eq!(errors, 0);

        // Exceeding MAX_TRANSIENT_POLL_ERRORS returns clean Chinese error without leaking rustls URLs.
        server.abort();
        let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_addr = dead_listener.local_addr().unwrap();
        drop(dead_listener);
        let dead_url = format!("http://{dead_addr}/token");
        errors = MAX_TRANSIENT_POLL_ERRORS;
        let err = poll_device_token(&http, &dead_url, "dev", "ABCD", &mut errors)
            .await
            .unwrap_err();
        let msg = err.to_string();
        assert!(
            msg.contains("轮询 OpenAI 授权状态时网络多次中断"),
            "unexpected msg: {msg}"
        );
        assert!(!msg.contains("rustls"));
    });
}

#[test]
fn codex_browser_launch_fails_closed_when_cat_relay_proxy_fails() {
    crate::testenv::with_temp_data_dir("codex-browser-launch-fail-closed", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{routing::get, Router};

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let srv = tokio::spawn(async move {
                let app = Router::new().route(
                    "/market/api/egress/profile",
                    get(|| async {
                        (
                            StatusCode::SERVICE_UNAVAILABLE,
                            r#"{"error":{"code":"egress_node_unavailable","message":"node offline"}}"#,
                        )
                    }),
                );
                axum::serve(listener, app).await.unwrap();
            });

            let app = App::open_for_mode(true).await.unwrap();
            let flow_id = "codex-fail-closed-flow".to_owned();
            {
                let mut slot = app.codex_device.lock().await;
                let started = Instant::now();
                *slot = Some(Pending {
                    id: flow_id.clone(),
                    outcome: None,
                    started,
                    next_poll: started + Duration::from_secs(5),
                    interval: Duration::from_secs(5),
                    browser: None,
                    device: String::new(),
                    code: String::new(),
                    label: "Codex CAT Offline".into(),
                    target: None,
                    network_policy: AccountNetworkPolicy {
                        mode: EgressMode::CatRelay {
                            gateway_url: format!("http://{addr}"),
                            region: Some("kr".into()),
                            account_slot: None,
                            auth_key_ref: None,
                        },
                        strict_egress_lock: true,
                        ip_probe_url: None,
                    },
                    cat_relay_key: Some("sk-cat-offline".into()),
                    transient_poll_errors: 0,
                });
            }

            let launch_resp = browser_launch(State(app.clone()), Path(flow_id.clone())).await;
            assert_eq!(
                launch_resp.status(),
                StatusCode::BAD_REQUEST,
                "browser_launch must fail closed (400) instead of falling back to empty proxy"
            );
            let body = axum::body::to_bytes(launch_resp.into_body(), 4096)
                .await
                .unwrap();
            let json_body: Value = serde_json::from_slice(&body).unwrap();
            let err_msg = json_body["error"]["message"]
                .as_str()
                .or_else(|| json_body["error"].as_str())
                .unwrap_or("");
            assert!(
                err_msg.contains("网络出口配置无效") && err_msg.contains("egress_node_unavailable"),
                "unexpected error payload: {json_body}"
            );

            let _ = cancel(State(app), Path(flow_id)).await;
            srv.abort();
        });
    });
}
