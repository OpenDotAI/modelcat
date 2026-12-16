use super::{shaping::is_claude_code_user_id, *};
use crate::{
    connections::{persist, saved, Connection, Protocol},
    net_policy::{AccountNetworkPolicy, EgressMode},
    state::{now, App, ClaudeOAuthEndpoints},
};
use axum::{
    extract::{Path, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    routing::{get, post},
    Json, Router,
};
use reqwest::Url;
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex as StdMutex,
    },
    time::Duration,
};

#[test]
fn end_to_end_oauth_start_complete_storage_check_forward_and_reauth() {
    crate::testenv::with_temp_data_dir("claude-oauth-e2e", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let seen_msg_headers: Arc<
                StdMutex<
                    Vec<(
                        Option<String>,
                        Option<String>,
                        Option<String>,
                        Option<String>,
                        Option<String>,
                    )>,
                >,
            > = Arc::new(StdMutex::new(Vec::new()));
            let seen_ct_betas: Arc<StdMutex<Vec<Option<String>>>> =
                Arc::new(StdMutex::new(Vec::new()));
            let token_calls = Arc::new(AtomicUsize::new(0));
            let seen_msg_srv = Arc::clone(&seen_msg_headers);
            let seen_ct_srv = Arc::clone(&seen_ct_betas);
            let token_calls_srv = Arc::clone(&token_calls);

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let router = Router::new()
                .route(
                    "/v1/oauth/token",
                    post(move |Json(body): Json<Value>| {
                        let calls = Arc::clone(&token_calls_srv);
                        async move {
                            let n = calls.fetch_add(1, Ordering::SeqCst) + 1;
                            assert_eq!(body["grant_type"], "authorization_code");
                            assert!(body["code_verifier"].as_str().unwrap().len() >= 43);
                            if n == 2 {
                                // Re-auth returning NO refresh_token MUST fail rather than inheriting Account A's refresh_token!
                                return Json(json!({
                                    "access_token": "claude-access-no-refresh",
                                    "expires_in": 3600,
                                    "account": {
                                        "uuid": "acct-uuid-2",
                                        "email_address": "bob@example.com"
                                    }
                                }));
                            }
                            if n == 3 {
                                // Re-auth as a DIFFERENT account (bob) must NOT inherit alice's org_id or session_id!
                                return Json(json!({
                                    "access_token": "claude-access-v3",
                                    "refresh_token": "claude-refresh-v3",
                                    "expires_in": 3600,
                                    "account": {
                                        "uuid": "acct-uuid-2",
                                        "email_address": "bob@example.com"
                                    }
                                }));
                            }
                            Json(json!({
                                "access_token": format!("claude-access-v{n}"),
                                "refresh_token": format!("claude-refresh-v{n}"),
                                "expires_in": 3600,
                                "account": {
                                    "uuid": "acct-uuid-1",
                                    "email_address": "alice@example.com"
                                },
                                "organization": {
                                    "uuid": "org-uuid-1"
                                }
                            }))
                        }
                    }),
                )
                .route(
                    "/v1/models",
                    get(|headers: HeaderMap| async move {
                        assert!(
                            headers.get("x-api-key").is_none(),
                            "x-api-key must NEVER be sent for Claude OAuth"
                        );
                        let auth = headers.get(header::AUTHORIZATION).unwrap().to_str().unwrap();
                        assert!(auth.starts_with("Bearer claude-access-v"));
                        let beta = headers.get("anthropic-beta").unwrap().to_str().unwrap();
                        assert!(beta.contains("oauth-2025-04-20"));
                        Json(json!({
                            "data": [
                                {"id": "claude-sonnet-4-6"},
                                {"id": "claude-opus-4-6"}
                            ],
                            "has_more": false
                        }))
                    }),
                )
                .route(
                    "/v1/messages",
                    post(move |headers: HeaderMap, Json(body): Json<Value>| {
                        let seen = Arc::clone(&seen_msg_srv);
                        async move {
                            seen.lock().unwrap().push((
                                headers
                                    .get(header::AUTHORIZATION)
                                    .and_then(|v| v.to_str().ok())
                                    .map(str::to_owned),
                                headers
                                    .get("x-api-key")
                                    .and_then(|v| v.to_str().ok())
                                    .map(str::to_owned),
                                headers
                                    .get("anthropic-beta")
                                    .and_then(|v| v.to_str().ok())
                                    .map(str::to_owned),
                                headers
                                    .get("anthropic-version")
                                    .and_then(|v| v.to_str().ok())
                                    .map(str::to_owned),
                                headers
                                    .get("x-stainless-package-version")
                                    .and_then(|v| v.to_str().ok())
                                    .map(str::to_owned),
                            ));
                            let sys = body["system"].as_array().unwrap();
                            assert!(sys[0]["text"]
                                .as_str()
                                .unwrap()
                                .starts_with(CLAUDE_BILLING_PREFIX));
                            assert_eq!(sys[1]["text"].as_str().unwrap(), CLAUDE_CODE_SYSTEM_PREFIX);
                            assert!(is_claude_code_user_id(
                                body["metadata"]["user_id"].as_str().unwrap()
                            ));
                            Json(json!({
                                "id": "msg_test_1",
                                "type": "message",
                                "role": "assistant",
                                "content": [{"type": "text", "text": "hello from claude oauth"}],
                                "usage": {"input_tokens": 11, "output_tokens": 5}
                            }))
                        }
                    }),
                )
                .route(
                    "/v1/messages/count_tokens",
                    post(move |headers: HeaderMap, Json(body): Json<Value>| {
                        let seen = Arc::clone(&seen_ct_srv);
                        async move {
                            seen.lock().unwrap().push(
                                headers
                                    .get("anthropic-beta")
                                    .and_then(|v| v.to_str().ok())
                                    .map(str::to_owned),
                            );
                            let sys = body["system"].as_array().unwrap();
                            assert!(sys[0]["text"]
                                .as_str()
                                .unwrap()
                                .starts_with(CLAUDE_BILLING_PREFIX));
                            assert_eq!(sys[1]["text"].as_str().unwrap(), CLAUDE_CODE_SYSTEM_PREFIX);
                            assert!(body.get("metadata").is_none());
                            Json(json!({"input_tokens": 42}))
                        }
                    }),
                );
            let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            app.set_claude_oauth_endpoints(Some(ClaudeOAuthEndpoints {
                authorize_url: "https://claude.ai/oauth/authorize".into(),
                redirect_uri: CLAUDE_OAUTH_REDIRECT_URI.into(),
                token_url: format!("http://{addr}/v1/oauth/token"),
                api_base: format!("http://{addr}/v1/"),
            }))
            .await;

            // 1. Start OAuth session
            let start_resp = start(
                State(Arc::clone(&app)),
                Json(StartInput {
                    label: "我的 Claude Pro".into(),
                    connection_id: None,
                    network_policy: Some(AccountNetworkPolicy {
                        mode: EgressMode::Direct,
                        strict_egress_lock: false,
                        ip_probe_url: None,
                    }),
                    cat_relay_key: None,
                    proxy_url: None,
                    strict_egress_lock: None,
                }),
            )
            .await;
            assert_eq!(start_resp.status(), StatusCode::OK);
            let start_json: Value = serde_json::from_slice(
                &axum::body::to_bytes(start_resp.into_body(), 8192)
                    .await
                    .unwrap(),
            )
            .unwrap();
            let session_id = start_json["session_id"].as_str().unwrap().to_owned();
            let auth_url = Url::parse(start_json["authorize_url"].as_str().unwrap()).unwrap();
            assert_eq!(auth_url.host_str(), Some("claude.ai"));
            let state = auth_url
                .query_pairs()
                .find(|(k, _)| k == "state")
                .unwrap()
                .1
                .into_owned();
            assert_eq!(
                auth_url
                    .query_pairs()
                    .find(|(k, _)| k == "code_challenge_method")
                    .unwrap()
                    .1,
                "S256"
            );

            // Wrong state is rejected cleanly without consuming the session.
            let bad_resp = complete(
                State(Arc::clone(&app)),
                Json(CompleteInput {
                    session_id: session_id.clone(),
                    code: "good_code#wrong_state".into(),
                }),
            )
            .await;
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
            assert_eq!(app.claude_oauth_sessions.lock().await.len(), 1);

            // 2. Complete OAuth with valid code#state
            let done_resp = complete(
                State(Arc::clone(&app)),
                Json(CompleteInput {
                    session_id: session_id.clone(),
                    code: format!("real_auth_code_1#{state}"),
                }),
            )
            .await;
            assert_eq!(done_resp.status(), StatusCode::OK);
            let done_json: Value = serde_json::from_slice(
                &axum::body::to_bytes(done_resp.into_body(), 16384)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(done_json["ok"], true);
            let conn_id = done_json["connection"]["id"].as_str().unwrap().to_owned();
            assert_eq!(done_json["connection"]["source_kind"], "oauth_claude");
            assert_eq!(done_json["connection"]["oauth"], true);
            assert_eq!(
                done_json["connection"]["claude_meta"]["email"],
                "alice@example.com"
            );
            let view_str = done_json.to_string();
            assert!(!view_str.contains("claude-access-v1"));
            assert!(!view_str.contains("claude-refresh-v1"));
            assert_eq!(app.claude_oauth_sessions.lock().await.len(), 0);

            // 3. Verify encrypted storage & check_saved
            let conns = saved().unwrap();
            assert_eq!(conns.len(), 1);
            let alice_session_id = conns[0].claude_oauth.as_ref().unwrap().session_id.clone();
            assert!(conns[0].is_claude_oauth());
            assert_eq!(
                conns[0].market_source_kind(),
                crate::connections::MarketSourceKind::OauthClaude
            );
            let recheck_resp =
                super::super::recheck(State(Arc::clone(&app)), Path(conn_id.clone())).await;
            assert_eq!(recheck_resp.status(), StatusCode::OK);

            // 4. Forward /v1/messages & /v1/messages/count_tokens
            let model_id = conns[0].model_id(0);
            let mut client_headers = HeaderMap::new();
            client_headers.insert(
                "anthropic-beta",
                HeaderValue::from_static("prompt-caching-2024-07-31"),
            );
            let proxy_resp = super::super::proxy(
                Arc::clone(&app),
                &model_id,
                "/v1/messages",
                Some(&client_headers),
                json!({
                    "model": model_id,
                    "max_tokens": 64,
                    "messages": [{"role": "user", "content": "hi"}]
                }),
            )
            .await;
            assert_eq!(proxy_resp.status(), StatusCode::OK);
            let recorded = seen_msg_headers.lock().unwrap().clone();
            assert_eq!(recorded.len(), 1);
            assert_eq!(recorded[0].0.as_deref(), Some("Bearer claude-access-v1"));
            assert_eq!(recorded[0].1, None, "x-api-key must NEVER be sent");
            let sent_beta = recorded[0].2.as_deref().unwrap();
            assert!(sent_beta.contains("oauth-2025-04-20"));
            assert!(sent_beta.contains("prompt-caching-2024-07-31"));
            assert_eq!(recorded[0].3.as_deref(), Some("2023-06-01"));
            assert_eq!(recorded[0].4.as_deref(), Some(CLAUDE_SDK_VERSION));

            let ct_resp = super::super::proxy(
                Arc::clone(&app),
                &model_id,
                "/v1/messages/count_tokens",
                None,
                json!({
                    "model": model_id,
                    "messages": [{"role": "user", "content": "count tokens"}]
                }),
            )
            .await;
            assert_eq!(ct_resp.status(), StatusCode::OK);
            let ct_beta = seen_ct_betas.lock().unwrap()[0].clone().unwrap();
            assert!(ct_beta.contains("token-counting-2024-11-01"));
            assert!(ct_beta.contains("oauth-2025-04-20"));

            // 5a. Re-auth where Anthropic omits refresh_token MUST fail (never inherit Account A's refresh_token!)
            let reauth_start_fail = start(
                State(Arc::clone(&app)),
                Json(StartInput {
                    label: "Should Fail".into(),
                    connection_id: Some(conn_id.clone()),
                    network_policy: None,
                    cat_relay_key: None,
                    proxy_url: None,
                    strict_egress_lock: None,
                }),
            )
            .await;
            let rsf_json: Value = serde_json::from_slice(
                &axum::body::to_bytes(reauth_start_fail.into_body(), 8192)
                    .await
                    .unwrap(),
            )
            .unwrap();
            let rsf_id = rsf_json["session_id"].as_str().unwrap().to_owned();
            let rsf_state = Url::parse(rsf_json["authorize_url"].as_str().unwrap())
                .unwrap()
                .query_pairs()
                .find(|(k, _)| k == "state")
                .unwrap()
                .1
                .into_owned();
            let reauth_fail_resp = complete(
                State(Arc::clone(&app)),
                Json(CompleteInput {
                    session_id: rsf_id,
                    code: format!("reauth_code_no_refresh#{rsf_state}"),
                }),
            )
            .await;
            assert_eq!(reauth_fail_resp.status(), StatusCode::BAD_GATEWAY);
            assert_eq!(saved().unwrap()[0].key, "claude-access-v1");

            // 5b. Re-auth as a different account (bob) replaces credentials cleanly without inheriting alice's org_id or session_id!
            let reauth_start = start(
                State(Arc::clone(&app)),
                Json(StartInput {
                    label: "我的 Claude Max".into(),
                    connection_id: Some(conn_id.clone()),
                    network_policy: None,
                    cat_relay_key: None,
                    proxy_url: None,
                    strict_egress_lock: None,
                }),
            )
            .await;
            assert_eq!(reauth_start.status(), StatusCode::OK);
            let rs_json: Value = serde_json::from_slice(
                &axum::body::to_bytes(reauth_start.into_body(), 8192)
                    .await
                    .unwrap(),
            )
            .unwrap();
            let rs_id = rs_json["session_id"].as_str().unwrap().to_owned();
            let rs_state = Url::parse(rs_json["authorize_url"].as_str().unwrap())
                .unwrap()
                .query_pairs()
                .find(|(k, _)| k == "state")
                .unwrap()
                .1
                .into_owned();
            let reauth_done = complete(
                State(Arc::clone(&app)),
                Json(CompleteInput {
                    session_id: rs_id,
                    code: format!("reauth_code_3#{rs_state}"),
                }),
            )
            .await;
            assert_eq!(reauth_done.status(), StatusCode::OK);
            let after = saved().unwrap();
            assert_eq!(after.len(), 1, "re-auth must update in place, not duplicate");
            assert_eq!(after[0].id, conn_id);
            assert_eq!(after[0].label, "我的 Claude Max");
            assert_eq!(after[0].key, "claude-access-v3");
            let after_cred = after[0].claude_oauth.as_ref().unwrap();
            assert_eq!(after_cred.refresh_token, "claude-refresh-v3");
            assert_eq!(after_cred.email.as_deref(), Some("bob@example.com"));
            assert_eq!(
                after_cred.org_id, None,
                "must NOT inherit previous account's org_id"
            );
            assert_ne!(
                after_cred.session_id, alice_session_id,
                "different account_id must get a fresh session_id"
            );

            // 6. test_connection with skip_inference: true does NOT falsely claim proxy_ok: true when no IP probe ran
            let test_resp = super::super::test_connection(
                State(Arc::clone(&app)),
                Path(conn_id.clone()),
                axum::body::Bytes::from_static(br#"{"skip_inference":true,"check_ip":false}"#),
            )
            .await;
            assert_eq!(test_resp.status(), StatusCode::OK);
            let test_json: Value = serde_json::from_slice(
                &axum::body::to_bytes(test_resp.into_body(), 8192)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(test_json["ok"], true);
            assert_eq!(test_json["proxy_ok"], Value::Null);

            server.abort();
        });
    });
}

#[test]
fn single_flight_refresh_dedups_proactive_and_concurrent_401_forced_rotations() {
    crate::testenv::with_temp_data_dir("claude-oauth-single-flight", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let refresh_hits = Arc::new(AtomicUsize::new(0));
            let refresh_hits_srv = Arc::clone(&refresh_hits);

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let router = Router::new().route(
                "/v1/oauth/token",
                post(move |Json(body): Json<Value>| {
                    let hits = Arc::clone(&refresh_hits_srv);
                    async move {
                        let n = hits.fetch_add(1, Ordering::SeqCst) + 1;
                        assert_eq!(body["grant_type"], "refresh_token");
                        tokio::time::sleep(Duration::from_millis(40)).await;
                        if n == 1 {
                            // First refresh omits refresh_token -> must preserve existing refresh_token!
                            Json(json!({
                                "access_token": "rotated-access-1",
                                "expires_in": 3600
                            }))
                        } else {
                            // Forced 401 refresh rotates refresh_token!
                            Json(json!({
                                "access_token": "rotated-access-2",
                                "refresh_token": "rotated-refresh-2",
                                "expires_in": 7200
                            }))
                        }
                    }
                }),
            );
            let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            let endpoints = ClaudeOAuthEndpoints {
                authorize_url: CLAUDE_OAUTH_AUTHORIZE_URL.into(),
                redirect_uri: CLAUDE_OAUTH_REDIRECT_URI.into(),
                token_url: format!("http://{addr}/v1/oauth/token"),
                api_base: format!("http://{addr}/v1/"),
            };
            let conn = Connection {
                id: "claude-sf-1".into(),
                label: "Claude SF".into(),
                base: endpoints.api_base.clone(),
                protocol: Protocol::Messages,
                models: vec!["claude-sonnet-4-6".into()],
                key: "expiring-access".into(),
                oauth: None,
                antigravity: None,
                claude_oauth: Some(Credential {
                    refresh_token: "orig-refresh-token".into(),
                    expires_at: now() + 120, // <= now + 300 -> must auto-refresh!
                    account_id: Some("acct-1".into()),
                    email: Some("sf@example.com".into()),
                    org_id: Some("org-1".into()),
                    session_id: "stable-session-id".into(),
                }),
                network_policy: AccountNetworkPolicy {
                    mode: EgressMode::Direct,
                    strict_egress_lock: false,
                    ip_probe_url: None,
                },
                enabled: true,
                private_bridge_enabled: false,
                cat_models: vec![],
                cat_key_mode: crate::connections::CatKeyMode::Global,
            };
            persist(&[conn]).unwrap();

            // 1. 8 concurrent proactive callers -> strictly 1 upstream refresh call!
            let mut tasks = Vec::new();
            for _ in 0..8 {
                let app_c = Arc::clone(&app);
                let ep = endpoints.clone();
                tasks.push(tokio::spawn(async move {
                    ensure_fresh(&app_c, "claude-sf-1", None, &ep)
                        .await
                        .unwrap()
                }));
            }
            for t in tasks {
                let updated = t.await.unwrap();
                assert_eq!(updated.key, "rotated-access-1");
                let cred = updated.claude_oauth.unwrap();
                assert_eq!(cred.refresh_token, "orig-refresh-token");
                assert_eq!(cred.session_id, "stable-session-id");
            }
            assert_eq!(refresh_hits.load(Ordering::SeqCst), 1);

            // 2. 8 concurrent 401 forced callers with the SAME failed_access_token -> strictly 1 upstream refresh call!
            let mut forced_tasks = Vec::new();
            for _ in 0..8 {
                let app_c = Arc::clone(&app);
                let ep = endpoints.clone();
                forced_tasks.push(tokio::spawn(async move {
                    ensure_fresh(&app_c, "claude-sf-1", Some("rotated-access-1"), &ep)
                        .await
                        .unwrap()
                }));
            }
            for t in forced_tasks {
                let forced = t.await.unwrap();
                assert_eq!(forced.key, "rotated-access-2");
                assert_eq!(
                    forced.claude_oauth.unwrap().refresh_token,
                    "rotated-refresh-2"
                );
            }
            assert_eq!(
                refresh_hits.load(Ordering::SeqCst),
                2,
                "8 concurrent 401 callers with the same rejected token must trigger ONLY 1 upstream refresh"
            );

            server.abort();
        });
    });
}
