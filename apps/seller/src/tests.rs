use crate::{
    config::{Binding, Config, Offer},
    runner::{verify_job, SignedJob},
    state::App,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::{Signer, SigningKey};
use serde_json::json;

#[test]
fn config_rejects_unsafe_gateway_and_invalid_quotes() {
    let key = SigningKey::generate(&mut rand::rngs::OsRng);
    let mut b = Binding {
        gateway_url: "http://remote.example".into(),
        node_id: "n1".into(),
        node_secret: "secret".into(),
        gateway_public_key: B64.encode(key.verifying_key().to_bytes()),
        currency: "USDT".into(),
        owner_user_id: None,
        node_name: None,
    };
    assert!(b.validate().is_err());
    b.gateway_url = "http://127.0.0.1:3000".into();
    assert!(b.validate().is_ok());
    b.gateway_url = "https://user:password@remote.example".into();
    assert!(b.validate().is_err());
    let mut cfg = Config::default();
    cfg.offers.push(Offer {
        model: "m".into(),
        upstream_model: "vendor".into(),
        provider: "codex".into(),
        input_price_per_m: "1.0000001".into(),
        output_price_per_m: "2".into(),
        enabled: true,
        wire: String::new(),
        use_platform_bid: false,
        source_kind: String::new(),
    });
    assert!(cfg.validate().is_err());
    cfg.offers[0].input_price_per_m = "1.5".into();
    assert!(cfg.validate().is_ok());
    cfg.offers.push(cfg.offers[0].clone());
    assert!(cfg.validate().is_err());
}

#[test]
fn seller_quote_uses_persisted_binding_and_selected_offer() {
    use axum::{body::{to_bytes, Body}, http::{HeaderMap, Request, StatusCode}, routing::{get, post}, Json, Router};
    use serde_json::Value;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("seller-quote", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let gateway = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin = format!("http://{}", gateway.local_addr().unwrap());
            let fixture = Router::new().route("/market/api/node/quotes", post(
                |headers: HeaderMap, Json(quote): Json<Value>| async move {
                    assert_eq!(headers["authorization"], "Bearer fixture-node-secret");
                    assert_eq!(headers["x-node-id"], "fixture-node");
                    if quote["model"] == "rejected-model" {
                        return (StatusCode::UNPROCESSABLE_ENTITY, Json(json!({"error":"rejected"})));
                    }
                    assert_eq!(quote["model"], "listed-model");
                    assert_eq!(quote["provider"], "custom");
                    assert_eq!(quote["input_price_per_m"], "1.25");
                    assert_eq!(quote["output_price_per_m"], "5.75");
                    assert_eq!(quote["source_kind"], "openai_api");
                    assert_eq!(quote["upstream_origin"], "https://api.openai.com");
                    assert_eq!(quote["source_model"], "fixture-model");
                    (StatusCode::CREATED, Json(json!({"id":"fixture-quote","status":"pending"})))
                }
            )).route("/market/api/node/account", get(|| async { Json(json!({"quotes":[]})) }));
            let server = tokio::spawn(async move { axum::serve(gateway, fixture).await.unwrap() });
            let app = App::open_for_mode(true).await.unwrap();
            let post_json = |path: &str, token: &str, body: Value| {
                Request::post(path)
                    .header("authorization", format!("Bearer {token}"))
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap()
            };
            let signer = SigningKey::generate(&mut rand::rngs::OsRng);
            let response = crate::control::router(app.clone()).oneshot(post_json("/api/bind", &app.token, json!({
                "gateway_url": &origin,
                "node_id": "fixture-node",
                "node_secret": "fixture-node-secret",
                "gateway_public_key": B64.encode(signer.verifying_key().to_bytes()),
                "currency": "USD"
            }))).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            crate::keychain::set(
                "node.model_connections",
                &json!([{
                    "id": "openai-fixture",
                    "label": "OpenAI Official",
                    "base": "https://api.openai.com/v1/",
                    "protocol": "chat_completions",
                    "models": ["fixture-model"],
                    "key": "sk-fixture",
                    "enabled": true
                }]).to_string(),
            ).unwrap();
            let upstream_id = crate::connections::saved().unwrap()[0].model_id(0);
            let offer = Offer {
                model: "listed-model".into(), provider: "custom".into(),
                upstream_model: upstream_id, input_price_per_m: "1.25".into(),
                output_price_per_m: "5.75".into(), enabled: true, wire: "chat_completions".into(),
                use_platform_bid: false, source_kind: "openai_api".into(),
            };
            let other = Offer { model: "unselected-model".into(), ..offer.clone() };
            let disabled = Offer { model: "disabled-model".into(), enabled: false, ..offer.clone() };
            let rejected = Offer { model: "rejected-model".into(), ..offer.clone() };
            let legacy = Offer { model: "legacy-claude".into(), provider: "claude".into(),
                upstream_model: "retired-cloud-model".into(), ..offer.clone() };
            let config = Config { offers: vec![offer, other, disabled, rejected, legacy], ..Config::default() };
            let response = crate::control::router(app.clone()).oneshot(post_json(
                "/api/config", &app.token, serde_json::to_value(config).unwrap(),
            )).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            drop(app);
            let restarted = App::open_for_mode(true).await.unwrap();
            let router = crate::control::router(restarted.clone());
            let selection = json!({"models":["listed-model","disabled-model","legacy-claude"]});
            let unauthorized = router.clone().oneshot(post_json(
                "/api/quotes/submit", &restarted.api_token, selection.clone(),
            )).await.unwrap();
            assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);
            let response = router.clone().oneshot(post_json(
                "/api/quotes/submit", &restarted.token, selection,
            )).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let body = to_bytes(response.into_body(), 4096).await.unwrap();
            assert_eq!(serde_json::from_slice::<Value>(&body).unwrap(), json!({
                "quotes":[{"id":"fixture-quote","status":"pending"}],"skipped":0,"pending_models":[],"blocked":[]
            }));
            let response = router.oneshot(post_json(
                "/api/quotes/submit", &restarted.token,
                json!({"models":["listed-model","rejected-model"]}),
            )).await.unwrap();
            assert_eq!(response.status(), StatusCode::BAD_REQUEST);
            let body = to_bytes(response.into_body(), 4096).await.unwrap();
            let result: Value = serde_json::from_slice(&body).unwrap();
            assert!(result["error"].as_str().unwrap().contains("rejected-model 提交失败（已提交 1 项）"));
            assert!(restarted.config.read().await.paused);
            server.abort();
        });
    });
}

#[test]
fn vm_workspace_keeps_legacy_cloud_accounts_inactive() {
    use axum::{body::{to_bytes, Body}, http::{Request, StatusCode}};
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("vm-legacy-cloud", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let legacy = App::open_for_mode(false).await.unwrap();
            legacy.persist_credential(
                asale_client_core::cli_import::CliCred {
                    provider: "claude".into(), access_token: "fixture-legacy-access".into(),
                    refresh_token: Some("fixture-legacy-refresh".into()),
                    expires_at: Some(crate::state::now() + 120), account_hint: Some("fixture".into()),
                    plan: None, upstream_account_id: None,
                },
                "fixture", None,
            ).await.unwrap();
            legacy.save_config(Config {
                paused: false,
                upstream_proxy: "http://127.0.0.1:1".into(),
                offers: vec![Offer {
                    model: "fixture-legacy-model".into(), provider: "claude".into(),
                    upstream_model: "fixture-legacy-model".into(), input_price_per_m: "1".into(),
                    output_price_per_m: "2".into(), enabled: true, wire: String::new(),
                    use_platform_bid: false, source_kind: String::new(),
                }],
                ..Config::default()
            }).await.unwrap();
            assert!(legacy.available_models().await.is_empty(), "legacy Claude OAuth must never advertise on market");
            assert_eq!(legacy.local_models().await, ["fixture-legacy-model"]);
            drop(legacy);

            let app = App::open_for_mode(true).await.unwrap();
            let router = crate::control::router(app.clone());
            assert!(app.available_models().await.is_empty());
            assert!(app.local_models().await.is_empty());
            assert_eq!(app.discover_models().await.unwrap(), json!({"accounts":[]}));
            app.refresh_accounts().await;
            let account = app.accounts.read().await[0].clone();
            assert!(account.last_error.is_empty());
            assert_eq!(crate::keychain::get(&account.refresh_ref).unwrap().as_deref(), Some("fixture-legacy-refresh"));

            let mut operations = vec![
                ("/api/import/kiro", &app.token, json!({"accessToken":"fixture-ignored"}), StatusCode::BAD_REQUEST),
                ("/v1/messages", &app.api_token, json!({"model":"fixture-legacy-model"}), StatusCode::FORBIDDEN),
            ];
            for provider in ["claude", "codex", "kiro", "custom"] {
                for path in ["/api/oauth/start", "/api/import", "/api/accounts/state"] {
                    operations.push((path, &app.token, json!({"provider":provider,"id":"fixture","enabled":true}), StatusCode::BAD_REQUEST));
                }
            }
            for (path, token, body, expected) in operations {
                let response = router.clone().oneshot(Request::post(path)
                    .header("authorization", format!("Bearer {token}"))
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string())).unwrap()).await.unwrap();
                assert_eq!(response.status(), expected);
                let data = to_bytes(response.into_body(), 4096).await.unwrap();
                assert!(String::from_utf8_lossy(&data).contains("Claude API Key"));
            }
        });
    });
}

#[test]
fn signed_job_is_bound_to_payload_model_and_persistent_replay_guard() {
    crate::testenv::with_temp_data_dir("channel-signature", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async{
            let app=App::open().await.unwrap();let key=SigningKey::generate(&mut rand::rngs::OsRng);
            let binding=Binding{gateway_url:"http://127.0.0.1:3000".into(),node_id:"n1".into(),node_secret:"secret".into(),gateway_public_key:B64.encode(key.verifying_key().to_bytes()),currency:"USDT".into(),owner_user_id:None,node_name:None};
            crate::keychain::set("node.binding",&serde_json::to_string(&binding).unwrap()).unwrap();*app.binding.write().await=Some(binding);
            crate::keychain::set("node.model_connections",&json!([{"id":"sig-openai","label":"OpenAI Official","base":"https://api.openai.com/v1/","protocol":"responses","models":["vendor"],"key":"sk-sig","enabled":true}]).to_string()).unwrap();
            let upstream_id = crate::connections::saved().unwrap()[0].model_id(0);
            let mut cfg=Config::default();cfg.paused=false;cfg.offers.push(Offer{model:"public".into(),provider:"custom".into(),upstream_model:upstream_id.clone(),input_price_per_m:"1".into(),output_price_per_m:"4".into(),enabled:true,wire:"responses".into(),use_platform_bid:true,source_kind:"openai_api".into()});app.save_config(cfg).await.unwrap();
            let exp = crate::state::now()+120;
            let quota_sig = B64.encode(key.sign(format!("task1|{upstream_id}|100|{exp}").as_bytes()).to_bytes());
            let payload=json!({"id":"task1","task_id":"task1","quota_sig":quota_sig,"model":upstream_id,"exp":exp,"budget_tokens":100,"stream":true,"upstream":{"provider":"custom","method":"POST","url":"https://api.openai.com/v1/responses","headers":{},"body_b64":B64.encode(b"{}")}});
            let raw=serde_json::to_vec(&payload).unwrap();let signature=B64.encode(key.sign(&raw).to_bytes());
            let job=||SignedJob{request_b64:B64.encode(&raw),signature:signature.clone(),public_model:"public".into(),affinity_key:None};
            let mut tampered=job();tampered.request_b64=B64.encode(b"{}");assert!(verify_job(&app,"task1",tampered).await.is_err());
            assert!(verify_job(&app,"task1",job()).await.is_ok());assert!(verify_job(&app,"task1",job()).await.is_err());
            let restarted=App::open().await.unwrap();assert!(verify_job(&restarted,"task1",job()).await.is_err());
            assert!(verify_job(&restarted,"other-task",job()).await.is_err());
            let mut paused = restarted.config.read().await.clone();
            paused.paused = true;
            restarted.save_config(paused).await.unwrap();
            let error = verify_job(&restarted, "task1", job()).await.unwrap_err();
            assert_eq!(error.to_string(), "node paused");
        });
    });
}

#[test]
fn local_inference_remains_available_while_platform_orders_are_paused() {
    crate::testenv::with_temp_data_dir("local-inference-paused", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{body::Body, http::Request, routing::post, Json, Router};
            use tower::ServiceExt;

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            let upstream = tokio::spawn(async move {
                axum::serve(
                    listener,
                    Router::new().route(
                        "/v1/messages",
                        post(|Json(body): Json<serde_json::Value>| async move {
                            assert_eq!(body["model"], "fixture-model");
                            Json(json!({
                                "id": "msg_fixture", "type": "message", "role": "assistant",
                                "model": "fixture-model", "stop_reason": "end_turn",
                                "content": [{"type": "text", "text": "fixture reply"}],
                                "usage": {"input_tokens": 2, "output_tokens": 2}
                            }))
                        }),
                    ),
                ).await.unwrap();
            });
            let app = App::open().await.unwrap();
            app.persist_credential(
                asale_client_core::cli_import::CliCred {
                    provider: "custom".into(),
                    access_token: "fixture-upstream-key".into(),
                    refresh_token: None,
                    expires_at: None,
                    account_hint: Some("fixture".into()),
                    plan: None,
                    upstream_account_id: None,
                },
                "fixture",
                Some(format!("http://{address}/v1")),
            ).await.unwrap();
            let cfg = Config {
                paused: true,
                offers: vec![Offer {
                    model: "local-fixture".into(),
                    provider: "custom".into(),
                    upstream_model: "fixture-model".into(),
                    input_price_per_m: "0".into(),
                    output_price_per_m: "0".into(),
                    enabled: true,
                    wire: String::new(),
                    use_platform_bid: false,
                    source_kind: String::new(),
                }],
                ..Config::default()
            };
            app.save_config(cfg).await.unwrap();
            assert_eq!(app.local_models().await, ["local-fixture"]);
            assert!(app.available_models().await.is_empty());
            let response = crate::control::router(app.clone())
                .oneshot(Request::post("/v1/messages")
                    .header("x-api-key", &app.api_token)
                    .header("content-type", "application/json")
                    .body(Body::from(json!({
                        "model": "local-fixture",
                        "messages": [{"role": "user", "content": "hello"}],
                        "max_tokens": 32
                    }).to_string())).unwrap())
                .await.unwrap();
            let status = response.status();
            let body = axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
            upstream.abort();
            assert!(status.is_success(), "{status}: {}", String::from_utf8_lossy(&body));
            let result: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(result["content"][0]["text"], "fixture reply");
        });
    });
}

#[test]
fn pausing_rejects_new_gateway_jobs_and_preserves_the_inflight_response() {
    assert_gateway_pause_and_drain("codex_cloud_pool");
}

#[test]
fn ollama_gateway_jobs_are_blocked_from_public_market_while_local_stays_open() {
    use axum::{routing::get, Json, Router};

    crate::testenv::with_temp_data_dir("ollama-market-blocked", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let server = tokio::spawn(async move {
                axum::serve(
                    listener,
                    Router::new().route(
                        "/api/tags",
                        get(|| async { Json(json!({"models": [{"name": "fixture-model"}]})) }),
                    ),
                )
                .await
                .unwrap();
            });
            let app = App::open_for_mode(true).await.unwrap();
            crate::ollama::register(
                &app,
                crate::ollama::Model {
                    origin,
                    name: "fixture-model".into(),
                },
            )
            .await
            .unwrap();
            app.save_config(Config {
                paused: false,
                offers: vec![Offer {
                    model: "public-fixture".into(),
                    upstream_model: "ollama/fixture-model".into(),
                    provider: "custom".into(),
                    input_price_per_m: "1".into(),
                    output_price_per_m: "1".into(),
                    enabled: true,
                    wire: "chat_completions".into(),
                    use_platform_bid: false,
                    source_kind: String::new(),
                }],
                ..Config::default()
            })
            .await
            .unwrap();
            assert!(app.available_models().await.is_empty());
            assert!(app
                .local_models()
                .await
                .contains(&"ollama/fixture-model".to_owned()));
            assert!(app
                .market_source_allowed("custom", "ollama/fixture-model")
                .await
                .is_err());
            server.abort();
        });
    });
}

#[test]
fn saved_connection_gateway_jobs_record_the_selected_route() {
    assert_gateway_pause_and_drain("connection");
}

fn assert_gateway_pause_and_drain(kind: &str) {
    use axum::{body::Body, http::{HeaderMap, Request, StatusCode}, routing::post, Json, Router};
    use futures_util::{SinkExt, StreamExt};
    use std::{sync::Arc, time::Duration};
    use tokio::{net::TcpListener, sync::{Notify, Semaphore}, time::timeout};
    use tokio_tungstenite::{
        accept_hdr_async,
        tungstenite::{handshake::server::{Request as Handshake, Response as Upgrade}, Message},
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("gateway-pause-drain", || {
        crate::testenv::with_oauth_market_env(Some("1"), || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            timeout(Duration::from_secs(10), async {
                let record_route = kind == "connection";
                let arrived = Arc::new(Notify::new());
                let release = Arc::new(Semaphore::new(0));
                let upstream = TcpListener::bind("127.0.0.1:0").await.unwrap();
                let upstream_address = upstream.local_addr().unwrap().to_string();
                let origin = format!("http://{upstream_address}");
                let fixture = Router::new().route("/backend-api/codex/responses", post({
                    let arrived = arrived.clone();
                    let release = release.clone();
                    move |_headers: HeaderMap, Json(request): Json<serde_json::Value>| {
                        let arrived = arrived.clone();
                        let release = release.clone();
                        async move {
                            assert_eq!(request["model"], "fixture-model");
                            arrived.notify_one();
                            release.acquire().await.unwrap().forget();
                            let sse = concat!(
                                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"completed\"}\n\n",
                                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_fixture\",\"usage\":{\"input_tokens\":2,\"output_tokens\":1}}}\n\n"
                            );
                            (
                                StatusCode::OK,
                                [(axum::http::header::CONTENT_TYPE, "text/event-stream")],
                                sse,
                            )
                        }
                    }
                }));
                let upstream_task = tokio::spawn(async move { axum::serve(upstream, fixture).await.unwrap() });

                let app = App::open_for_mode(true).await.unwrap();
                let expires = crate::state::now() + 3600;
                crate::keychain::set(
                    "node.model_connections",
                    &json!([{
                        "id": "codex-drain-1",
                        "label": "Fixture connection",
                        "base": format!("{origin}/backend-api/codex/"),
                        "protocol": "responses",
                        "models": ["fixture-model"],
                        "key": "codex-drain-tok",
                        "oauth": {"refresh": "ref", "expires": expires, "account": "acct-drain"},
                        "network_policy": { "mode": "direct" },
                        "enabled": true
                    }]).to_string(),
                ).unwrap();
                let upstream_model = crate::connections::saved().unwrap()[0].model_id(0);
                app.save_config(Config {
                    paused: false,
                    offers: vec![Offer {
                        model: "public-fixture".into(), upstream_model: upstream_model.clone(),
                        provider: "codex".into(), input_price_per_m: "1".into(),
                        output_price_per_m: "1".into(), enabled: true, wire: "responses".into(),
                        use_platform_bid: true, source_kind: "oauth_codex".into(),
                    }],
                    ..Config::default()
                }).await.unwrap();
                assert_eq!(app.available_models().await, ["public-fixture"]);

                let gateway = TcpListener::bind("127.0.0.1:0").await.unwrap();
                let signer = SigningKey::generate(&mut rand::rngs::OsRng);
                let router = crate::control::router(app.clone());
                let post = |path: &str, body: serde_json::Value| {
                    router.clone().oneshot(Request::post(path)
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(body.to_string())).unwrap())
                };
                assert!(post("/api/bind", json!({
                    "gateway_url": format!("http://{}", gateway.local_addr().unwrap()),
                    "node_id":"fixture-node", "node_secret":"fixture-node-secret",
                    "gateway_public_key":B64.encode(signer.verifying_key().to_bytes()), "currency":"USDT"
                })).await.unwrap().status().is_success());
                let gateway_task = tokio::spawn(crate::gateway::supervise(app.clone()));
                let (tcp, _) = gateway.accept().await.unwrap();
                let mut peer = accept_hdr_async(tcp, |request: &Handshake, response: Upgrade| {
                    assert_eq!(request.uri().path_and_query().unwrap().as_str(), "/market/node/connect?node_id=fixture-node");
                    assert_eq!(request.headers()["authorization"], "Bearer fixture-node-secret");
                    Ok(response)
                }).await.unwrap();
                let job = |id: &str| {
                    let expiry = crate::state::now() + 60;
                    let quota = signer.sign(format!("{id}|{upstream_model}|32|{expiry}").as_bytes());
                    let body = json!({"model":upstream_model,"input":"hi","max_output_tokens":32,"stream":true});
                    let request = json!({
                        "id":id, "task_id":id, "quota_sig":B64.encode(quota.to_bytes()),
                        "model":upstream_model, "exp":expiry, "budget_tokens":32, "stream":true,
                        "upstream":{"provider":"codex","method":"POST","url":"https://chatgpt.com/backend-api/codex/responses",
                            "headers":{"content-type":"application/json"},"body_b64":B64.encode(body.to_string())}
                    });
                    let bytes = serde_json::to_vec(&request).unwrap();
                    Message::Text(json!({"id":id,"type":"job","payload":{
                        "request_b64":B64.encode(&bytes), "signature":B64.encode(signer.sign(&bytes).to_bytes()),
                        "public_model":"public-fixture"
                    }}).to_string())
                };
                let next_job = async |peer: &mut tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>, want_id: &str| {
                    loop {
                        let frame = peer.next().await.unwrap().unwrap();
                        if let Message::Text(source) = frame {
                            let value: serde_json::Value = serde_json::from_str(&source).unwrap();
                            if value["id"].as_str() == Some(want_id)
                                && matches!(value["type"].as_str(), Some("stream_end" | "http_response" | "error"))
                            {
                                return value;
                            }
                        }
                    }
                };

                peer.send(job("accepted-before-pause")).await.unwrap();
                arrived.notified().await;
                assert_eq!(app.runtime.read().await.active, 1);
                if record_route {
                    let response = crate::control::router(app.clone())
                        .oneshot(Request::get("/api/activity")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty()).unwrap())
                        .await.unwrap();
                    let bytes = axum::body::to_bytes(response.into_body(), 8192).await.unwrap();
                    let activity: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                    assert_eq!(activity["active"], 1);
                    let trace = &activity["requests"][0];
                    assert_eq!(trace["id"], "accepted-before-pause");
                    assert_eq!(trace["phase"], "sending");
                    assert_eq!(trace["gateway"], true);
                    assert_eq!(trace["model"], "fixture-model");
                    assert_eq!(trace["endpoint"], upstream_address.as_str());
                }
                assert!(post("/api/pause", json!({"paused":true})).await.unwrap().status().is_success());
                peer.send(job("arrived-after-pause")).await.unwrap();
                let rejected = next_job(&mut peer, "arrived-after-pause").await;
                assert_eq!(rejected["id"], "arrived-after-pause");
                assert_eq!(rejected["payload"]["code"], "JOB_REJECTED");

                release.add_permits(1);
                let completed = next_job(&mut peer, "accepted-before-pause").await;
                assert_eq!(completed["id"], "accepted-before-pause");
                assert_eq!(completed["type"], "stream_end");
                if record_route {
                    while app.runtime.read().await.active > 0 {
                        tokio::task::yield_now().await;
                    }
                    let records = app.records.lock().unwrap();
                    let record = records.iter().find(|record| record.id == "accepted-before-pause").unwrap();
                    assert!(record.gateway);
                    assert_eq!(record.model, "fixture-model");
                    assert_eq!(record.source_label.as_deref(), Some("Fixture connection"));
                    assert_eq!(record.endpoint.as_deref(), Some(upstream_address.as_str()));
                    assert_eq!((record.input_tokens, record.output_tokens), (2, 1));
                    assert_eq!(record.http_status, Some(200));
                }

                assert!(post("/api/pause", json!({"paused":false})).await.unwrap().status().is_success());
                peer.send(job("accepted-after-resume")).await.unwrap();
                arrived.notified().await;
                release.add_permits(1);
                let resumed = next_job(&mut peer, "accepted-after-resume").await;
                assert_eq!(resumed["id"], "accepted-after-resume");
                assert_eq!(resumed["type"], "stream_end");
                gateway_task.abort();
                upstream_task.abort();
            }).await.expect("local gateway integration did not finish");
        });
        });
    });
}

#[test]
fn ollama_discovery_registration_and_stream_use_the_local_route() {
    crate::testenv::with_temp_data_dir("ollama-local-route", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{body::Body, http::{HeaderMap, Request, StatusCode}, routing::{get, post}, Json, Router};
            use tower::ServiceExt;

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let upstream = tokio::spawn(async move {
                axum::serve(listener, Router::new()
                    .route("/api/tags", get(|| async { Json(json!({"models":[{"name":"fixture:latest"},{"name":"second:latest"}]})) }))
                    .route("/v1/messages", post(|headers: HeaderMap, Json(body): Json<serde_json::Value>| async move {
                        assert!(headers.get("authorization").is_none());
                        assert!(headers.get("x-api-key").is_none());
                        assert_eq!(body["model"], "fixture:latest");
                        assert_eq!(body["stream"], true);
                        ([("content-type", "text/event-stream")], "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n")
                    })))
                    .await.unwrap();
            });
            let app = App::open().await.unwrap();
            let router = crate::control::router(app.clone());
            let discovery = router.clone().oneshot(Request::post("/api/ollama/discover")
                .header("authorization", format!("Bearer {}", app.token))
                .header("content-type", "application/json")
                .body(Body::from(json!({"origin":origin}).to_string())).unwrap()).await.unwrap();
            assert_eq!(discovery.status(), StatusCode::OK);
            let body = axum::body::to_bytes(discovery.into_body(), 4096).await.unwrap();
            assert_eq!(serde_json::from_slice::<serde_json::Value>(&body).unwrap()["models"], json!(["fixture:latest", "second:latest"]));
            let registration = router.oneshot(Request::post("/api/ollama/register")
                .header("authorization", format!("Bearer {}", app.token))
                .header("content-type", "application/json")
                .body(Body::from(json!({"origin":origin,"model":"fixture:latest"}).to_string())).unwrap()).await.unwrap();
            assert_eq!(registration.status(), StatusCode::OK);
            let restarted = App::open().await.unwrap();
            assert_eq!(restarted.local_models().await, ["ollama/fixture:latest"]);
            assert!(restarted.config.read().await.offers.is_empty());
            crate::keychain::set("node.claude_api", "invalid source record").unwrap();
            assert!(crate::claude_api::source().is_err());
            let response = crate::control::router(restarted.clone()).oneshot(Request::post("/v1/messages")
                .header("x-api-key", &restarted.api_token)
                .header("content-type", "application/json")
                .body(Body::from(json!({"model":"ollama/fixture:latest","stream":true}).to_string())).unwrap()).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(response.headers()["content-type"], "text/event-stream");
            let body = axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
            assert!(String::from_utf8_lossy(&body).contains("event: message_stop"));
            upstream.abort();
        });
    });
}

#[test]
fn local_model_key_cannot_manage_node_and_foreign_origin_is_rejected() {
    crate::testenv::with_temp_data_dir("channel-auth", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{
                body::Body,
                http::{Request, StatusCode},
            };
            use tower::ServiceExt;
            let app = App::open().await.unwrap();
            let router = crate::control::router(app.clone());
            for (path, key, status) in [
                (
                    "/api/status",
                    app.api_token.as_str(),
                    StatusCode::UNAUTHORIZED,
                ),
                ("/v1/models", app.token.as_str(), StatusCode::UNAUTHORIZED),
                ("/v1/models", app.api_token.as_str(), StatusCode::OK),
                ("/api/status", app.token.as_str(), StatusCode::OK),
                ("/api/local-key", app.api_token.as_str(), StatusCode::UNAUTHORIZED),
                ("/api/local-key", app.token.as_str(), StatusCode::OK),
            ] {
                let response = router
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(path)
                            .header("authorization", format!("Bearer {key}"))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(response.status(), status);
            }
            let response = router
                .oneshot(
                    Request::builder()
                        .uri("/api/status")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("host", "127.0.0.1:19700")
                        .header("origin", "https://foreign.example")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::FORBIDDEN);
        });
    });
}

#[test]
fn cat_relay_global_config_api_persists_encrypted_key_and_supports_bound_node_fallback() {
    crate::testenv::with_temp_data_dir("cat-relay-cfg", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{
                body::Body,
                http::{Request, StatusCode},
            };
            use ed25519_dalek::SigningKey;
            use serde_json::{json, Value};
            use tower::ServiceExt;

            let app = App::open().await.unwrap();
            let router = crate::control::router(app.clone());

            // Local API token cannot read/write CAT relay control endpoints.
            let denied = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.api_token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);

            // Initially unconfigured.
            let initial = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(initial.status(), StatusCode::OK);
            let initial_json: Value =
                serde_json::from_slice(&axum::body::to_bytes(initial.into_body(), 16384).await.unwrap())
                    .unwrap();
            assert_eq!(initial_json["effective_gateway_url"], "https://token.opendot.pro");
            assert_eq!(initial_json["has_api_key"], false);
            assert!(initial_json["api_key_masked"].is_null());
            assert_eq!(initial_json["using_bound_node"], false);
            assert_eq!(initial_json["token_source"], "none");
            assert_eq!(initial_json["ready"], false);

            // Save global gateway + encrypted API key via PUT /api/cat-relay/config.
            let secret = "sk-cat-global-secret-never-echoed";
            let put_resp = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": "https://token.opendot.pro/",
                                "api_key": secret,
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(put_resp.status(), StatusCode::OK);
            let put_bytes = axum::body::to_bytes(put_resp.into_body(), 16384).await.unwrap();
            let put_text = String::from_utf8_lossy(&put_bytes);
            assert!(!put_text.contains(secret), "plaintext API key must never appear in response");
            let put_json: Value = serde_json::from_slice(&put_bytes).unwrap();
            assert_eq!(put_json["gateway_url"], "https://token.opendot.pro");
            assert_eq!(put_json["effective_gateway_url"], "https://token.opendot.pro");
            assert_eq!(put_json["has_api_key"], true);
            assert_eq!(put_json["api_key_masked"], "sk-••••hoed");
            assert_eq!(put_json["token_source"], "global_key");
            assert_eq!(put_json["ready"], true);

            // GET /api/cat-relay/config also returns the masked fingerprint and never leaks plaintext.
            let get_after_put = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(get_after_put.status(), StatusCode::OK);
            let get_bytes = axum::body::to_bytes(get_after_put.into_body(), 16384).await.unwrap();
            assert!(!String::from_utf8_lossy(&get_bytes).contains(secret));
            let get_json: Value = serde_json::from_slice(&get_bytes).unwrap();
            assert_eq!(get_json["api_key_masked"], "sk-••••hoed");

            // Stored config JSON in SQLite must never contain the plaintext API key.
            let stored_cfg = app.store.get_setting("node.config").await.unwrap().unwrap();
            assert!(!stored_cfg.contains(secret));

            // Invalid remote http:// gateway URL is rejected.
            let bad_gw = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"gateway_url": "http://remote.example"}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad_gw.status(), StatusCode::BAD_REQUEST);

            // Bind node to the same gateway, then clear global key -> automatically falls back to bound_node.
            let signing = SigningKey::from_bytes(&[7u8; 32]);
            let pubkey_b64 = base64::Engine::encode(
                &base64::engine::general_purpose::STANDARD,
                signing.verifying_key().as_bytes(),
            );
            *app.binding.write().await = Some(crate::config::Binding {
                gateway_url: "https://token.opendot.pro".into(),
                node_id: "node-test-1".into(),
                node_secret: "bound-node-secret-xyz".into(),
                gateway_public_key: pubkey_b64,
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });

            let clear_resp = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"clear_api_key": true}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(clear_resp.status(), StatusCode::OK);
            let clear_bytes = axum::body::to_bytes(clear_resp.into_body(), 16384).await.unwrap();
            assert!(!String::from_utf8_lossy(&clear_bytes).contains("bound-node-secret-xyz"));
            let clear_json: Value = serde_json::from_slice(&clear_bytes).unwrap();
            assert_eq!(clear_json["has_api_key"], false);
            assert!(clear_json["api_key_masked"].is_null());
            assert_eq!(clear_json["using_bound_node"], true);
            assert_eq!(clear_json["bound_gateway"], "https://token.opendot.pro");
            assert_eq!(clear_json["token_source"], "bound_node");
            assert_eq!(clear_json["ready"], true);
        });
    });
}

#[test]
fn cat_relay_regions_api_discovers_live_regions_and_inherits_global_gateway_and_key() {
    crate::testenv::with_temp_data_dir("cat-relay-regions", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{
                body::Body,
                http::{HeaderMap, Request, StatusCode},
                routing::get,
                Router,
            };
            use serde_json::{json, Value};
            use tower::ServiceExt;

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let mock_gw = format!("http://{}", listener.local_addr().unwrap());
            let mock_server = tokio::spawn(async move {
                let gw_router = Router::new().route(
                    "/market/relay/regions",
                    get(|headers: HeaderMap| async move {
                        let ua = headers
                            .get("user-agent")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        assert_eq!(ua, crate::cat_relay::MODELCAT_USER_AGENT);
                        match headers.get("authorization").and_then(|v| v.to_str().ok()) {
                            Some("Bearer sk-live-mock-key") => (
                                StatusCode::OK,
                                r#"{"enabled":true,"default_region":"kr","regions":[{"id":"kr","count":1}]}"#,
                            ),
                            _ => (StatusCode::UNAUTHORIZED, r#"{"error":"unauthorized"}"#),
                        }
                    }),
                );
                axum::serve(listener, gw_router).await.unwrap();
            });

            let app = App::open().await.unwrap();
            let router = crate::control::router(app.clone());

            // 1. Unconfigured returns ok=false, configured=false without failing HTTP.
            let uncfg = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/regions")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(uncfg.status(), StatusCode::OK);
            let uncfg_json: Value =
                serde_json::from_slice(&axum::body::to_bytes(uncfg.into_body(), 16384).await.unwrap())
                    .unwrap();
            assert_eq!(uncfg_json["ok"], false);
            assert_eq!(uncfg_json["configured"], false);
            assert_eq!(uncfg_json["regions"], json!([]));

            // 2. Configure global gateway + key, then query /api/cat-relay/regions.
            let put = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": mock_gw,
                                "api_key": "sk-live-mock-key",
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(put.status(), StatusCode::OK);

            let live = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/regions")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(live.status(), StatusCode::OK);
            let live_json: Value =
                serde_json::from_slice(&axum::body::to_bytes(live.into_body(), 16384).await.unwrap())
                    .unwrap();
            assert_eq!(live_json["ok"], true);
            assert_eq!(live_json["configured"], true);
            assert_eq!(live_json["enabled"], true);
            assert_eq!(live_json["default_region"], "kr");
            assert_eq!(
                live_json["regions"],
                json!([{"id": "kr", "count": 1, "label": "韩国 (KR)"}])
            );

            // 3. Account policy with empty gateway_url inherits global gateway + key and starts bridge.
            let cfg = app.config.read().await.clone();
            let policy = crate::net_policy::AccountNetworkPolicy {
                mode: crate::net_policy::EgressMode::CatRelay {
                    gateway_url: String::new(),
                    region: Some("kr".into()),
                    account_slot: Some("slot-kr".into()),
                    auth_key_ref: None,
                },
                strict_egress_lock: true,
                ip_probe_url: None,
            };
            let resolved_proxy = app
                .resolve_effective_proxy_url(&policy, &cfg)
                .await
                .unwrap()
                .expect("should resolve local loopback CAT bridge");
            assert!(resolved_proxy.starts_with("http://127.0.0.1:"));
            assert_eq!(app.cat_relays.active_bridge_count(), 1);

            // Updating global key shuts down existing cached bridges cleanly.
            let rotate = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"api_key": "sk-wrong-key"}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(rotate.status(), StatusCode::OK);
            assert_eq!(app.cat_relays.active_bridge_count(), 0);

            // Wrong key returns ok=false, configured=true with concise error.
            let bad_auth = router
                .oneshot(
                    Request::get("/api/cat-relay/regions")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad_auth.status(), StatusCode::OK);
            let bad_json: Value =
                serde_json::from_slice(&axum::body::to_bytes(bad_auth.into_body(), 16384).await.unwrap())
                    .unwrap();
            assert_eq!(bad_json["ok"], false);
            assert_eq!(bad_json["configured"], true);
            assert!(bad_json["error"].as_str().unwrap_or("").contains("401"));

            mock_server.abort();
        });
    });
}

#[test]
fn post_api_config_preserves_cat_relay_when_omitted_and_allows_explicit_update() {
    crate::testenv::with_temp_data_dir("post-config-preserves-cat-relay", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{
                body::Body,
                http::{Request, StatusCode},
            };
            use tower::ServiceExt;

            let app = App::open().await.unwrap();
            let router = crate::control::router(app.clone());

            // 1. Set global CAT relay gateway URL via PUT /api/cat-relay/config.
            let put = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({ "gateway_url": "https://relay.example.com" }).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(put.status(), StatusCode::OK);
            assert_eq!(
                app.config.read().await.cat_relay.gateway_url,
                "https://relay.example.com"
            );

            // 2. Save proxy & concurrency via POST /api/config WITHOUT cat_relay field.
            let save_without = router
                .clone()
                .oneshot(
                    Request::post("/api/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "name": "ModelCat",
                                "paused": true,
                                "concurrency": 6,
                                "offers": [],
                                "upstream_proxy": "off",
                                "proxy_mode": "rules",
                                "claude_api_direct": false
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(save_without.status(), StatusCode::OK);
            {
                let cfg = app.config.read().await;
                assert_eq!(cfg.concurrency, 6);
                assert_eq!(cfg.upstream_proxy, "off");
                assert_eq!(
                    cfg.cat_relay.gateway_url, "https://relay.example.com",
                    "omitting cat_relay must preserve live server-side cat_relay"
                );
            }

            // 3. Explicit cat_relay in POST /api/config (e.g., advanced JSON editor) still updates cleanly.
            let save_explicit = router
                .oneshot(
                    Request::post("/api/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "name": "ModelCat",
                                "paused": true,
                                "concurrency": 6,
                                "offers": [],
                                "upstream_proxy": "off",
                                "proxy_mode": "rules",
                                "claude_api_direct": false,
                                "cat_relay": { "gateway_url": "https://relay2.example.com" }
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(save_explicit.status(), StatusCode::OK);
            assert_eq!(
                app.config.read().await.cat_relay.gateway_url,
                "https://relay2.example.com"
            );
        });
    });
}

#[test]
fn offer_validate_accepts_gemini_provider_and_wire_values() {
    let base = Offer {
        model: "gemini-2.5-pro".into(),
        provider: "gemini".into(),
        upstream_model: "connection/agy-1/abc".into(),
        input_price_per_m: "1.25".into(),
        output_price_per_m: "10.0".into(),
        enabled: true,
        wire: "gemini".into(),
        use_platform_bid: false,
        source_kind: String::new(),
    };
    assert!(base.validate().is_ok());

    for wire in ["", "responses", "chat_completions", "gemini", "messages"] {
        let mut o = base.clone();
        o.wire = wire.into();
        assert!(o.validate().is_ok(), "expected wire {wire:?} to be valid");
    }

    let mut bad_wire = base.clone();
    bad_wire.wire = "graphql".into();
    assert!(bad_wire.validate().is_err());

    let mut bad_provider = base;
    bad_provider.provider = "unknown".into();
    assert!(bad_provider.validate().is_err());
}

#[test]
fn offers_candidates_unblock_codex_and_antigravity_oauth_with_canonical_ids_and_wires() {
    let cfg = Config::default();
    let connections = vec![
        json!({
            "id": "codex-conn-1111",
            "label": "Codex-US-01",
            "protocol": "responses",
            "wire": "responses",
            "oauth": true,
            "enabled": true,
            "offer_provider": "codex",
            "models": [{"id": "connection/codex-conn-1111/h1", "name": "gpt-5.4"}]
        }),
        json!({
            "id": "codex-conn-2222",
            "label": "Codex-US-02",
            "protocol": "responses",
            "wire": "responses",
            "oauth": true,
            "enabled": true,
            "offer_provider": "codex",
            "models": [{"id": "connection/codex-conn-2222/h1", "name": "gpt-5.4"}]
        }),
        json!({
            "id": "agy-conn-1111",
            "label": "AGY-Pro-01",
            "protocol": "antigravity",
            "wire": "gemini",
            "oauth": true,
            "enabled": true,
            "offer_provider": "gemini",
            "models": [{"id": "connection/agy-conn-1111/h2", "name": "gemini-2.5-pro"}]
        }),
        json!({
            "id": "gem-api-1111",
            "label": "Gemini Key",
            "protocol": "gemini_api_key",
            "wire": "gemini",
            "oauth": false,
            "enabled": true,
            "offer_provider": "gemini",
            "models": [{"id": "connection/gem-api-1111/h3", "name": "gemini-2.5-flash"}]
        }),
        json!({
            "id": "claude-oauth-1",
            "label": "Claude OAuth",
            "protocol": "messages",
            "wire": "messages",
            "oauth": true,
            "enabled": true,
            "offer_provider": "claude",
            "models": [{"id": "connection/claude-oauth-1/h4", "name": "claude-sonnet-4"}]
        }),
    ];

    // Default (oauth_market_allowed = false): ONLY official Gemini API Key appears; OAuth is local-only!
    let default_rows = crate::offers::candidates(&cfg, &connections, &json!({}), true, false);
    assert_eq!(default_rows.len(), 1, "by default only official API Keys appear in market candidates");
    assert_eq!(default_rows[0].upstream_id, "connection/gem-api-1111/h3");
    assert_eq!(default_rows[0].source_kind, "gemini_api");

    // Opt-in cloud-pool mode (oauth_market_allowed = true): Codex & AGY OAuth join, Claude OAuth stays excluded!
    let rows = crate::offers::candidates(&cfg, &connections, &json!({}), true, true);
    assert_eq!(rows.len(), 3, "Claude OAuth must remain excluded and pooled Codex OAuth must deduplicate");

    let codex = rows.iter().find(|r| r.id == "gpt-5.4").unwrap();
    assert_eq!(codex.upstream_id, "connection/codex-conn-1111/h1");
    assert_eq!(codex.provider, "codex");
    assert_eq!(codex.wire, "responses");
    assert!(codex.oauth);
    assert_eq!(codex.pool_count, 2);
    assert_eq!(codex.label, "Codex 账号池（2 个账号）");

    let agy = rows.iter().find(|r| r.upstream_id == "connection/agy-conn-1111/h2").unwrap();
    assert_eq!(agy.id, "gemini-2.5-pro");
    assert_eq!(agy.provider, "gemini");
    assert_eq!(agy.wire, "gemini");
    assert!(agy.oauth);
    assert_eq!(agy.pool_count, 1);
    assert_eq!(agy.label, "AGY-Pro-01");

    let gem = rows.iter().find(|r| r.upstream_id == "connection/gem-api-1111/h3").unwrap();
    assert_eq!(gem.id, "gemini-2.5-flash");
    assert_eq!(gem.provider, "gemini");
    assert_eq!(gem.wire, "gemini");
    assert!(!gem.oauth);
    assert_eq!(gem.pool_count, 1);
    assert_eq!(gem.label, "Gemini Key");
}

#[test]
fn offers_candidates_deduplicates_pooled_oauth_models_and_keeps_api_keys_separate() {
    let codex_connections = vec![
        json!({
            "id": "1111aaaa-test",
            "label": "test",
            "protocol": "responses",
            "wire": "responses",
            "oauth": true,
            "enabled": true,
            "offer_provider": "codex",
            "pool_health": {"status": "healthy"},
            "models": [
                {"id": "connection/1111aaaa-test/luna", "name": "gpt-5.6-luna"},
                {"id": "connection/1111aaaa-test/terra", "name": "gpt-5.6-terra"}
            ]
        }),
        json!({
            "id": "a1c6220c-test1",
            "label": "Test1",
            "protocol": "responses",
            "wire": "responses",
            "oauth": true,
            "enabled": true,
            "offer_provider": "codex",
            "pool_health": {"status": "healthy"},
            "models": [
                {"id": "connection/a1c6220c-test1/luna", "name": "gpt-5.6-luna"},
                {"id": "connection/a1c6220c-test1/terra", "name": "gpt-5.6-terra"}
            ]
        }),
    ];

    // 1. Two Codex OAuth accounts exposing 2 models each -> 2 deduplicated canonical candidates when oauth_market_allowed = true.
    let rows = crate::offers::candidates(&Config::default(), &codex_connections, &json!({}), true, true);
    assert_eq!(rows.len(), 2, "two Codex OAuth accounts sharing 2 models must produce 2 candidates, not 4");
    for (idx, model) in ["gpt-5.6-luna", "gpt-5.6-terra"].iter().enumerate() {
        assert_eq!(rows[idx].id, *model);
        assert_eq!(rows[idx].pool_count, 2);
        assert_eq!(rows[idx].label, "Codex 账号池（2 个账号）");
        assert!(rows[idx].oauth);
        assert!(rows[idx].enabled);
    }

    // 2. Existing saved offer bound to account #2's upstream_id stays bound to account #2.
    let mut cfg_with_saved = Config::default();
    cfg_with_saved.offers.push(Offer {
        model: "gpt-5.6-luna".into(),
        provider: "codex".into(),
        upstream_model: "connection/a1c6220c-test1/luna".into(),
        input_price_per_m: "1.5".into(),
        output_price_per_m: "6.0".into(),
        enabled: true,
        wire: "responses".into(),
        use_platform_bid: true,
        source_kind: "oauth_codex".into(),
    });
    let saved_rows = crate::offers::candidates(&cfg_with_saved, &codex_connections, &json!({}), true, true);
    assert_eq!(saved_rows.len(), 2);
    let luna = saved_rows.iter().find(|r| r.id == "gpt-5.6-luna").unwrap();
    assert_eq!(luna.upstream_id, "connection/a1c6220c-test1/luna");
    assert_eq!(luna.pool_count, 2);
    assert_eq!(luna.label, "Codex 账号池（2 个账号）");

    // 3. When account #1 is cooling/unhealthy and no saved offer exists, prefer healthy enabled account #2.
    let cooling_connections = vec![
        json!({
            "id": "1111aaaa-test",
            "label": "test",
            "protocol": "responses",
            "wire": "responses",
            "oauth": true,
            "enabled": true,
            "offer_provider": "codex",
            "pool_health": {"status": "cooldown"},
            "models": [{"id": "connection/1111aaaa-test/luna", "name": "gpt-5.6-luna"}]
        }),
        json!({
            "id": "a1c6220c-test1",
            "label": "Test1",
            "protocol": "responses",
            "wire": "responses",
            "oauth": true,
            "enabled": true,
            "offer_provider": "codex",
            "pool_health": {"status": "healthy"},
            "models": [{"id": "connection/a1c6220c-test1/luna", "name": "gpt-5.6-luna"}]
        }),
    ];
    let healthy_rows = crate::offers::candidates(&Config::default(), &cooling_connections, &json!({}), true, true);
    assert_eq!(healthy_rows.len(), 1);
    assert_eq!(healthy_rows[0].upstream_id, "connection/a1c6220c-test1/luna");
    assert_eq!(healthy_rows[0].pool_count, 2);
    assert!(healthy_rows[0].enabled);

    // 4. Two Antigravity OAuth accounts deduplicate with Gemini OAuth pool label, while two official OpenAI API keys stay separate.
    let mixed_connections = vec![
        json!({
            "id": "agy-acct-1",
            "label": "AGY 1",
            "protocol": "antigravity",
            "wire": "gemini",
            "oauth": true,
            "enabled": true,
            "offer_provider": "gemini",
            "models": [{"id": "connection/agy-acct-1/g25", "name": "gemini-2.5-pro"}]
        }),
        json!({
            "id": "agy-acct-2",
            "label": "AGY 2",
            "protocol": "antigravity",
            "wire": "gemini",
            "oauth": true,
            "enabled": true,
            "offer_provider": "gemini",
            "models": [{"id": "connection/agy-acct-2/g25", "name": "gemini-2.5-pro"}]
        }),
        json!({
            "id": "apikey11-openai",
            "label": "OpenAI Key A",
            "base": "https://api.openai.com/v1/",
            "protocol": "chat_completions",
            "wire": "chat_completions",
            "oauth": false,
            "enabled": true,
            "offer_provider": "custom",
            "models": [{"id": "connection/apikey11-openai/m1", "name": "gpt-4o"}]
        }),
        json!({
            "id": "apikey22-openai",
            "label": "OpenAI Key B",
            "base": "https://api.openai.com/v1/",
            "protocol": "chat_completions",
            "wire": "chat_completions",
            "oauth": false,
            "enabled": true,
            "offer_provider": "custom",
            "models": [{"id": "connection/apikey22-openai/m1", "name": "gpt-4o"}]
        }),
    ];
    let mixed_rows = crate::offers::candidates(&Config::default(), &mixed_connections, &json!({}), true, true);
    assert_eq!(mixed_rows.len(), 3, "2 AGY OAuth accounts merge to 1, while 2 API-key connections stay 2");
    assert_eq!(mixed_rows[0].id, "gemini-2.5-pro");
    assert_eq!(mixed_rows[0].pool_count, 2);
    assert_eq!(mixed_rows[0].label, "Antigravity 账号池（2 个账号）");

    assert_eq!(mixed_rows[1].id, "gpt-4o");
    assert_eq!(mixed_rows[1].pool_count, 1);
    assert_eq!(mixed_rows[1].label, "OpenAI Key A");
    assert!(!mixed_rows[1].oauth);

    assert_eq!(mixed_rows[2].id, "gpt-4o-apikey22");
    assert_eq!(mixed_rows[2].pool_count, 1);
    assert_eq!(mixed_rows[2].label, "OpenAI Key B");
    assert!(!mixed_rows[2].oauth);
}

#[test]
fn runner_body_has_usage_and_core_gemini_metering() {
    let gemini_body = json!({
        "candidates": [{"content": {"parts": [{"text": "hello"}]}}],
        "usageMetadata": {
            "promptTokenCount": 1200,
            "cachedContentTokenCount": 300,
            "candidatesTokenCount": 150,
            "thoughtsTokenCount": 450
        }
    });
    let raw = serde_json::to_vec(&gemini_body).unwrap();
    assert!(crate::runner::body_has_usage(&raw));
    assert!(crate::runner::chunk_has_usage(&raw));

    let core_usage = asale_client_core::executor::usage_from_body(&raw);
    assert_eq!(core_usage.input_tokens, 900);
    assert_eq!(core_usage.cache_read_tokens, 300);
    assert_eq!(core_usage.output_tokens, 600);

    // Null or empty usage objects must not mark usage_known=true.
    for empty_case in [
        json!({"usage": null}),
        json!({"usage": {}}),
        json!({"usageMetadata": null}),
        json!({"usageMetadata": {}}),
        json!({"response": {"usageMetadata": {}}}),
        json!({"message": {"usage": null}}),
    ] {
        assert!(
            !crate::runner::body_has_usage(&serde_json::to_vec(&empty_case).unwrap()),
            "unexpected usage_known=true for {empty_case}"
        );
    }
    assert!(crate::runner::body_has_usage(
        &serde_json::to_vec(&json!({"usage": {"input_tokens": 10, "output_tokens": 5}})).unwrap()
    ));
}

#[test]
fn market_pricing_endpoint_and_platform_bid_quote_submission_work_offline() {
    use axum::{
        body::{to_bytes, Body},
        http::{HeaderMap, Request, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use serde_json::Value;
    use std::sync::Arc;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("market-bid-pricing", || {
        crate::testenv::with_oauth_market_env(Some("1"), || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let received_quote = Arc::new(tokio::sync::Mutex::new(None::<Value>));
            let received_srv = Arc::clone(&received_quote);
            let gateway = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin = format!("http://{}", gateway.local_addr().unwrap());
            let fixture = Router::new()
                .route(
                    "/market/api/node/pricing",
                    get(|headers: HeaderMap| async move {
                        assert_eq!(headers["authorization"], "Bearer bid-secret");
                        assert_eq!(headers["x-node-id"], "bid-node");
                        Json(json!({
                            "currency": "USD",
                            "prices": [
                                {"model": "gpt-5.4", "bid_input_per_m": "2.00", "bid_output_per_m": "12.00", "wire": "responses"},
                                {"model": "gemini-2.5-pro", "bid_input_per_m": "1.25", "bid_output_per_m": "10.00", "wire": "gemini"}
                            ]
                        }))
                    }),
                )
                .route("/market/api/node/account", get(|| async { Json(json!({"quotes": []})) }))
                .route(
                    "/market/api/node/quotes",
                    post(move |Json(quote): Json<Value>| {
                        let received_srv = Arc::clone(&received_srv);
                        async move {
                            *received_srv.lock().await = Some(quote.clone());
                            (
                                StatusCode::CREATED,
                                Json(json!({"id": "q-auto-1", "model": quote["model"], "approved": true, "enabled": true})),
                            )
                        }
                    }),
                );
            let server = tokio::spawn(async move { axum::serve(gateway, fixture).await.unwrap() });

            let app = App::open_for_mode(true).await.unwrap();
            let router = crate::control::router(app.clone());

            // Unbound returns graceful { bound: false, prices: [] }.
            let unbound = router
                .clone()
                .oneshot(
                    Request::get("/api/market/pricing")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(unbound.status(), StatusCode::OK);
            let unbound_json: Value =
                serde_json::from_slice(&to_bytes(unbound.into_body(), 4096).await.unwrap()).unwrap();
            assert_eq!(unbound_json["bound"], false);
            assert_eq!(unbound_json["prices"], json!([]));

            // Bind node + seed Codex OAuth connection.
            let signer = SigningKey::generate(&mut rand::rngs::OsRng);
            *app.binding.write().await = Some(Binding {
                gateway_url: origin.clone(),
                node_id: "bid-node".into(),
                node_secret: "bid-secret".into(),
                gateway_public_key: B64.encode(signer.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });
            let expires = crate::state::now() + 3600;
            crate::keychain::set(
                "node.model_connections",
                &json!([{
                    "id": "codex-bid-1",
                    "label": "Codex Bid",
                    "base": "https://chatgpt.com/backend-api/codex/",
                    "protocol": "responses",
                    "models": ["gpt-5.4"],
                    "key": "codex-tok",
                    "oauth": {"refresh": "ref", "expires": expires, "account": "acct-1"},
                    "enabled": true
                }])
                .to_string(),
            )
            .unwrap();

            // Bound pricing returns CAT platform Bid catalog.
            let pricing = router
                .clone()
                .oneshot(
                    Request::get("/api/market/pricing")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(pricing.status(), StatusCode::OK);
            let pricing_json: Value =
                serde_json::from_slice(&to_bytes(pricing.into_body(), 8192).await.unwrap()).unwrap();
            assert_eq!(pricing_json["bound"], true);
            assert_eq!(pricing_json["prices"].as_array().unwrap().len(), 2);

            // Save offer via /api/quotes/save and submit with use_platform_bid: true.
            let save_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/quotes/save")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!([{"model": "gpt-5.4", "input": "2", "output": "12", "enabled": true}])
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(save_resp.status(), StatusCode::OK);
            assert_eq!(app.config.read().await.offers[0].wire, "responses");
            assert_eq!(app.config.read().await.offers[0].provider, "codex");

            let submit_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/quotes/submit")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"models": ["gpt-5.4"], "use_platform_bid": true}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(submit_resp.status(), StatusCode::OK);
            let submit_json: Value =
                serde_json::from_slice(&to_bytes(submit_resp.into_body(), 8192).await.unwrap()).unwrap();
            assert_eq!(submit_json["quotes"][0]["approved"], true);

            let sent = received_quote.lock().await.clone().unwrap();
            assert_eq!(sent["model"], "gpt-5.4");
            assert_eq!(sent["provider"], "codex");
            assert_eq!(sent["wire"], "responses");
            assert_eq!(sent["use_platform_bid"], true);

            // available_models() includes healthy Codex OAuth offer when unpaused, and excludes it when auth_failed.
            app.set_paused(false).await.unwrap();
            assert_eq!(app.available_models().await, vec!["gpt-5.4"]);
            let cands = crate::connections::pool_candidates().unwrap();
            let (_, mut lease) = app
                .connection_pool
                .acquire(&cands, "gpt-5.4", None, Some("codex-bid-1"), &std::collections::HashSet::new(), crate::state::now())
                .unwrap();
            app.connection_pool.record_error(
                &mut lease,
                asale_client_core::pool::UpstreamErrorKind::AuthFailed,
                "401 revoked",
                false,
                crate::state::now(),
            );
            assert!(app.available_models().await.is_empty());

            server.abort();
        });
        });
    });
}

#[test]
fn market_ws_jobs_execute_native_chat_codex_gemini_and_antigravity_with_usage_metering() {
    use axum::{
        http::{header, HeaderMap, StatusCode},
        routing::post,
        Json, Router,
    };
    use serde_json::Value;
    use std::sync::Arc;

    crate::testenv::with_temp_data_dir("market-ws-native-passthrough", || {
        crate::testenv::with_oauth_market_env(Some("1"), || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let origin = format!("http://{addr}");

            let upstream_router = Router::new()
                // 1. OpenAI Chat Completions
                .route(
                    "/v1/chat/completions",
                    post(|headers: HeaderMap, Json(body): Json<Value>| async move {
                        assert_eq!(headers[header::AUTHORIZATION], "Bearer chat-key");
                        assert_eq!(body["model"], "gpt-4o-mini");
                        assert_eq!(body["max_tokens"], 256);
                        Json(json!({
                            "id": "chatcmpl-1",
                            "choices": [{"message": {"role": "assistant", "content": "ok-chat"}}],
                            "usage": {
                                "prompt_tokens": 100,
                                "prompt_tokens_details": {"cached_tokens": 40},
                                "completion_tokens": 25
                            }
                        }))
                    }),
                )
                // 2. Codex OAuth Responses (SSE)
                .route(
                    "/backend-api/codex/responses",
                    post(|headers: HeaderMap, Json(body): Json<Value>| async move {
                        assert_eq!(headers[header::AUTHORIZATION], "Bearer codex-access-tok");
                        assert_eq!(headers["chatgpt-account-id"], "acct-codex-99");
                        assert_eq!(body["model"], "gpt-5.4");
                        assert_eq!(body["stream"], true);
                        assert_eq!(body["store"], false);
                        assert!(body["instructions"].is_string());
                        let sse = concat!(
                            "data: {\"type\":\"response.output_text.delta\",\"delta\":\"hi\"}\n\n",
                            "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp-1\",\"usage\":{\"input_tokens\":500,\"input_tokens_details\":{\"cached_tokens\":200},\"output_tokens\":45}}}\n\n"
                        );
                        (
                            StatusCode::OK,
                            [(header::CONTENT_TYPE, "text/event-stream")],
                            sse,
                        )
                    }),
                )
                // 3. Gemini API Key (:generateContent & :streamGenerateContent)
                .route(
                    "/v1beta/models/*rest",
                    post(|axum::extract::Path(rest): axum::extract::Path<String>, headers: HeaderMap, Json(body): Json<Value>| async move {
                        use axum::response::IntoResponse;
                        assert_eq!(headers["x-goog-api-key"], "gem-api-secret");
                        assert!(body.get("model").is_none(), "Gemini JSON body must not contain top-level model");
                        if rest == "gemini-2.5-flash:generateContent" {
                            assert_eq!(body["generationConfig"]["maxOutputTokens"], 256);
                            Json(json!({
                                "candidates": [{"content": {"parts": [{"text": "ok-gem-api"}]}}],
                                "usageMetadata": {
                                    "promptTokenCount": 400,
                                    "cachedContentTokenCount": 100,
                                    "candidatesTokenCount": 30,
                                    "thoughtsTokenCount": 70
                                }
                            }))
                            .into_response()
                        } else if rest == "gemini-2.5-flash:streamGenerateContent" {
                            let sse = "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"gem-stream\"}]}}],\"usageMetadata\":{\"promptTokenCount\":220,\"cachedContentTokenCount\":20,\"candidatesTokenCount\":15,\"thoughtsTokenCount\":35}}\n\n";
                            (
                                StatusCode::OK,
                                [(header::CONTENT_TYPE, "text/event-stream")],
                                sse,
                            )
                                .into_response()
                        } else {
                            StatusCode::NOT_FOUND.into_response()
                        }
                    }),
                )
                // 4. Antigravity OAuth (/v1internal:generateContent & /v1internal:streamGenerateContent)
                .fallback(post(|uri: axum::http::Uri, headers: HeaderMap, Json(body): Json<Value>| async move {
                    use axum::response::IntoResponse;
                    assert_eq!(headers[header::AUTHORIZATION], "Bearer agy-access-tok");
                    assert_eq!(body["project"], "proj-agy-cached");
                    assert_eq!(body["model"], "gemini-2.5-pro");
                    if uri.path() == "/v1internal:generateContent" {
                        Json(json!({
                            "response": {
                                "candidates": [{"content": {"parts": [{"text": "ok-agy-unary"}]}}],
                                "usageMetadata": {
                                    "promptTokenCount": 800,
                                    "cachedContentTokenCount": 300,
                                    "candidatesTokenCount": 40,
                                    "thoughtsTokenCount": 160
                                }
                            }
                        }))
                        .into_response()
                    } else if uri.path() == "/v1internal:streamGenerateContent" {
                        let sse = "data: {\"response\":{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"ok-agy-stream\"}]}}],\"usageMetadata\":{\"promptTokenCount\":600,\"cachedContentTokenCount\":150,\"candidatesTokenCount\":50,\"thoughtsTokenCount\":100}}}\n\n";
                        (
                            StatusCode::OK,
                            [(header::CONTENT_TYPE, "text/event-stream")],
                            sse,
                        )
                            .into_response()
                    } else {
                        StatusCode::NOT_FOUND.into_response()
                    }
                }));

            let upstream_srv =
                tokio::spawn(async move { axum::serve(listener, upstream_router).await.unwrap() });

            let app = App::open_for_mode(true).await.unwrap();
            app.set_antigravity_endpoints(Some(crate::state::AntigravityEndpoints {
                authorize_url: format!("{origin}/auth"),
                token_url: format!("{origin}/token"),
                control_base: format!("{origin}/v1internal"),
                inference_base: format!("{origin}/v1internal"),
            }))
            .await;

            let expires = crate::state::now() + 3600;
            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "chat-conn",
                        "label": "OpenAI Chat",
                        "base": format!("{origin}/v1/"),
                        "protocol": "chat_completions",
                        "models": ["gpt-4o-mini"],
                        "key": "chat-key",
                        "enabled": true
                    },
                    {
                        "id": "codex-conn",
                        "label": "Codex OAuth",
                        "base": format!("{origin}/backend-api/codex/"),
                        "protocol": "responses",
                        "models": ["gpt-5.4"],
                        "key": "codex-access-tok",
                        "oauth": {"refresh": "codex-ref", "expires": expires, "account": "acct-codex-99"},
                        "enabled": true
                    },
                    {
                        "id": "gem-api-conn",
                        "label": "Gemini Key",
                        "base": origin,
                        "protocol": "gemini_api_key",
                        "models": ["gemini-2.5-flash"],
                        "key": "gem-api-secret",
                        "enabled": true
                    },
                    {
                        "id": "agy-conn",
                        "label": "AGY OAuth",
                        "base": origin,
                        "protocol": "antigravity",
                        "models": ["gemini-2.5-pro"],
                        "key": "agy-access-tok",
                        "antigravity": {"refresh_token": "agy-ref", "expires_at": expires, "email": "agy@example.com", "project": "proj-agy-cached"},
                        "enabled": true
                    }
                ])
                .to_string(),
            )
            .unwrap();

            let conns = crate::connections::saved().unwrap();
            let model_id_for = |conn_id: &str| {
                conns
                    .iter()
                    .find(|c| c.id == conn_id)
                    .unwrap()
                    .model_id(0)
            };
            let chat_up = model_id_for("chat-conn");
            let codex_up = model_id_for("codex-conn");
            let gem_up = model_id_for("gem-api-conn");
            let agy_up = model_id_for("agy-conn");

            let signer = SigningKey::generate(&mut rand::rngs::OsRng);
            *app.binding.write().await = Some(Binding {
                gateway_url: "http://127.0.0.1:9".into(),
                node_id: "node-ws".into(),
                node_secret: "secret".into(),
                gateway_public_key: B64.encode(signer.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });
            app.save_config(Config {
                paused: false,
                offers: vec![
                    Offer {
                        model: "gpt-4o-mini".into(),
                        provider: "custom".into(),
                        upstream_model: chat_up.clone(),
                        input_price_per_m: "0.15".into(),
                        output_price_per_m: "0.60".into(),
                        enabled: true,
                        wire: "chat_completions".into(),
                        use_platform_bid: false,
                        source_kind: String::new(),
                    },
                    Offer {
                        model: "gpt-5.4".into(),
                        provider: "codex".into(),
                        upstream_model: codex_up.clone(),
                        input_price_per_m: "2.00".into(),
                        output_price_per_m: "12.00".into(),
                        enabled: true,
                        wire: "responses".into(),
                        use_platform_bid: true,
                        source_kind: "oauth_codex".into(),
                    },
                    Offer {
                        model: "gemini-2.5-flash".into(),
                        provider: "gemini".into(),
                        upstream_model: gem_up.clone(),
                        input_price_per_m: "0.30".into(),
                        output_price_per_m: "2.50".into(),
                        enabled: true,
                        wire: "gemini".into(),
                        use_platform_bid: false,
                        source_kind: String::new(),
                    },
                    Offer {
                        model: "gemini-2.5-pro".into(),
                        provider: "gemini".into(),
                        upstream_model: agy_up.clone(),
                        input_price_per_m: "1.25".into(),
                        output_price_per_m: "10.00".into(),
                        enabled: true,
                        wire: "gemini".into(),
                        use_platform_bid: true,
                        source_kind: "oauth_antigravity".into(),
                    },
                ],
                ..Config::default()
            })
            .await
            .unwrap();

            let avail = app.available_models().await;
            // Custom localhost chat-conn & gem-api-conn are classified as CustomUrl and strictly withheld from market!
            assert_eq!(avail, vec!["gpt-5.4", "gemini-2.5-pro"]);

            let run_job = |task_id: &str,
                           public_model: &str,
                           provider: &str,
                           upstream_model: &str,
                           url: &str,
                           stream: bool,
                           body: Value| {
                let app = Arc::clone(&app);
                let signer = signer.clone();
                let task_id = task_id.to_owned();
                let public_model = public_model.to_owned();
                let provider = provider.to_owned();
                let upstream_model = upstream_model.to_owned();
                let url = url.to_owned();
                async move {
                    let exp = crate::state::now() + 120;
                    let budget = 256i64;
                    let quota_sig = B64.encode(
                        signer
                            .sign(format!("{task_id}|{upstream_model}|{budget}|{exp}").as_bytes())
                            .to_bytes(),
                    );
                    let req_payload = json!({
                        "id": task_id,
                        "task_id": task_id,
                        "quota_sig": quota_sig,
                        "model": upstream_model,
                        "exp": exp,
                        "budget_tokens": budget,
                        "stream": stream,
                        "upstream": {
                            "provider": provider,
                            "method": "POST",
                            "url": url,
                            "headers": {"content-type": "application/json"},
                            "body_b64": B64.encode(body.to_string())
                        }
                    });
                    let raw = serde_json::to_vec(&req_payload).unwrap();
                    let sig = B64.encode(signer.sign(&raw).to_bytes());
                    let job = SignedJob {
                        request_b64: B64.encode(&raw),
                        signature: sig,
                        public_model,
                        affinity_key: None,
                    };
                    let (payload, verifier, affinity_key) = verify_job(&app, &task_id, job).await.unwrap().into_public_parts().unwrap();
                    let (tx, mut rx) = tokio::sync::mpsc::channel(32);
                    let (_cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
                    crate::runner::execute(app, payload, verifier, tx, cancel_rx, true, affinity_key).await;
                    let mut events = Vec::new();
                    while let Some(ev) = rx.recv().await {
                        events.push(ev);
                    }
                    events
                }
            };

            // A. Custom localhost chat-conn & gem-api-conn are blocked at Gate 5 (`verify_job`)!
            {
                let exp = crate::state::now() + 120;
                let make_blocked_job = |task_id: &str, public_model: &str, provider: &str, upstream_model: &str, url: &str| {
                    let req_payload = json!({
                        "id": task_id,
                        "task_id": task_id,
                        "quota_sig": "",
                        "model": upstream_model,
                        "exp": exp,
                        "budget_tokens": 256,
                        "stream": false,
                        "upstream": {
                            "provider": provider,
                            "method": "POST",
                            "url": url,
                            "headers": {"content-type": "application/json"},
                            "body_b64": B64.encode("{}")
                        }
                    });
                    let raw = serde_json::to_vec(&req_payload).unwrap();
                    let sig = B64.encode(signer.sign(&raw).to_bytes());
                    SignedJob {
                        request_b64: B64.encode(&raw),
                        signature: sig,
                        public_model: public_model.into(),
                        affinity_key: None,
                    }
                };
                assert!(verify_job(&app, "job-chat", make_blocked_job(
                    "job-chat", "gpt-4o-mini", "custom", &chat_up, "https://placeholder.invalid/v1/chat/completions"
                )).await.is_err());
                assert!(verify_job(&app, "job-gem-unary", make_blocked_job(
                    "job-gem-unary", "gemini-2.5-flash", "gemini", &gem_up, "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
                )).await.is_err());
            }

            // B. /v1/responses via Codex OAuth (cloud-pool opt-in)
            let evs = run_job(
                "job-codex",
                "gpt-5.4",
                "codex",
                &codex_up,
                "https://chatgpt.com/backend-api/codex/responses",
                true,
                json!({"model": "gpt-5.4", "input": "hello codex"}),
            )
            .await;
            let end = evs
                .iter()
                .find(|e| e.msg_type == "stream_end")
                .unwrap_or_else(|| panic!("expected stream_end for codex, got: {evs:?}"));
            assert_eq!(end.payload["usage_known"], true);
            assert_eq!(end.payload["usage"]["input_tokens"], 300);
            assert_eq!(end.payload["usage"]["cache_read_tokens"], 200);
            assert_eq!(end.payload["usage"]["output_tokens"], 45);

            // E. /v1beta/models/gemini-2.5-pro:generateContent (Antigravity OAuth unary)
            let evs = run_job(
                "job-agy-unary",
                "gemini-2.5-pro",
                "gemini",
                &agy_up,
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent",
                false,
                json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]}),
            )
            .await;
            let resp = evs.iter().find(|e| e.msg_type == "http_response").unwrap();
            assert_eq!(resp.payload["usage_known"], true);
            assert_eq!(resp.payload["usage"]["input_tokens"], 500);
            assert_eq!(resp.payload["usage"]["cache_read_tokens"], 300);
            assert_eq!(resp.payload["usage"]["output_tokens"], 200);
            let decoded: Value =
                serde_json::from_slice(&B64.decode(resp.payload["body_b64"].as_str().unwrap()).unwrap())
                    .unwrap();
            assert_eq!(decoded["candidates"][0]["content"]["parts"][0]["text"], "ok-agy-unary");

            // F. /v1beta/models/gemini-2.5-pro:streamGenerateContent (Antigravity OAuth SSE)
            let evs = run_job(
                "job-agy-stream",
                "gemini-2.5-pro",
                "gemini",
                &agy_up,
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse",
                true,
                json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]}),
            )
            .await;
            let chunks: String = evs
                .iter()
                .filter(|e| e.msg_type == "stream_chunk")
                .map(|e| {
                    String::from_utf8(
                        B64.decode(e.payload["data_b64"].as_str().unwrap()).unwrap(),
                    )
                    .unwrap()
                })
                .collect();
            assert!(chunks.contains("ok-agy-stream"), "unwrapped SSE must contain native Gemini text: {chunks}");
            let end = evs
                .iter()
                .find(|e| e.msg_type == "stream_end")
                .unwrap_or_else(|| panic!("expected stream_end for codex, got: {evs:?}"));
            assert_eq!(end.payload["usage_known"], true);
            assert_eq!(end.payload["usage"]["input_tokens"], 450);
            assert_eq!(end.payload["usage"]["cache_read_tokens"], 150);
            assert_eq!(end.payload["usage"]["output_tokens"], 150);

            upstream_srv.abort();
        });
        });
    });
}

#[test]
fn sale_route_hardening_guards_pool_refusal_null_gen_cfg_and_chat_stream_usage() {
    use crate::connection_pool::PoolCandidate;
    use asale_client_core::{pool::UpstreamErrorKind, protocol::HttpRequestPayload};
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use serde_json::Value;
    use std::{collections::HashSet, sync::Arc};

    crate::testenv::with_temp_data_dir("sale-route-hardening", || {
        crate::testenv::with_oauth_market_env(Some("1"), || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = Arc::new(App::open_for_mode(true).await.unwrap());
            let now = crate::state::now();
            let connections_json = json!([
                {
                    "id": "chat-conn",
                    "label": "OpenAI Chat",
                    "base": "https://api.openai.com/v1/",
                    "protocol": "chat_completions",
                    "models": ["gpt-4o-mini"],
                    "key": "sk-chat",
                    "enabled": true
                },
                {
                    "id": "gem-api-conn",
                    "label": "Gemini Key",
                    "base": "https://generativelanguage.googleapis.com",
                    "protocol": "gemini_api_key",
                    "models": ["gemini-2.5-flash"],
                    "key": "AIza-test",
                    "enabled": true
                },
                {
                    "id": "codex-conn",
                    "label": "Codex OAuth",
                    "base": "https://chatgpt.com/backend-api/codex",
                    "protocol": "responses",
                    "models": ["gpt-5.4"],
                    "key": "tok-codex",
                    "oauth": {
                        "refresh": "ref-codex",
                        "expires": now + 7200,
                        "account": "acct-codex"
                    },
                    "network_policy": { "mode": "direct" },
                    "enabled": true
                },
                {
                    "id": "agy-conn",
                    "label": "AGY OAuth",
                    "base": "https://cloudcode-pa.googleapis.com",
                    "protocol": "antigravity",
                    "models": ["gemini-2.5-pro"],
                    "key": "tok-agy",
                    "antigravity": {
                        "refresh_token": "ref-agy",
                        "expires_at": now + 7200,
                        "email": "agy@example.com",
                        "project": "proj-agy"
                    },
                    "network_policy": { "mode": "direct" },
                    "enabled": true
                }
            ]);
            let conns: Vec<crate::connections::Connection> =
                serde_json::from_value(connections_json).unwrap();
            crate::connections::persist(&conns).unwrap();
            let model_id_for = |conn_id: &str| {
                conns.iter().find(|c| c.id == conn_id).unwrap().model_id(0)
            };

            let make_payload = |model: String, provider: &str, url: &str, stream: bool, body: Value| -> HttpRequestPayload {
                serde_json::from_value(json!({
                    "id": "t-1",
                    "task_id": "t-1",
                    "quota_sig": "",
                    "model": model,
                    "exp": now + 120,
                    "budget_tokens": 256,
                    "stream": stream,
                    "upstream": {
                        "provider": provider,
                        "method": "POST",
                        "url": url,
                        "headers": {},
                        "body_b64": B64.encode(body.to_string())
                    }
                }))
                .unwrap()
            };

            // 1. Streaming /v1/chat/completions injects stream_options.include_usage = true.
            let mut chat_req = make_payload(
                model_id_for("chat-conn"),
                "custom",
                "https://placeholder.invalid/v1/chat/completions",
                true,
                json!({"model": "gpt-4o-mini", "stream": true, "messages": [{"role": "user", "content": "hi"}]}),
            );
            crate::connections::sale_route(&app, &mut chat_req, None).await.unwrap();
            let chat_body: Value =
                serde_json::from_slice(&B64.decode(&chat_req.upstream.body_b64).unwrap()).unwrap();
            assert_eq!(chat_body["stream_options"]["include_usage"], true);

            // 2. Gemini API Key route replaces "generationConfig": null with capped object.
            let mut gem_req = make_payload(
                model_id_for("gem-api-conn"),
                "gemini",
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
                false,
                json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}], "generationConfig": null}),
            );
            crate::connections::sale_route(&app, &mut gem_req, None).await.unwrap();
            let gem_body: Value =
                serde_json::from_slice(&B64.decode(&gem_req.upstream.body_b64).unwrap()).unwrap();
            assert_eq!(gem_body["generationConfig"]["maxOutputTokens"], 256);

            // 3. Antigravity route replaces "generationConfig": null when healthy.
            let mut agy_req = make_payload(
                model_id_for("agy-conn"),
                "gemini",
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent",
                false,
                json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}], "generationConfig": null}),
            );
            let dispatch = crate::connections::sale_route(&app, &mut agy_req, None).await.unwrap();
            match dispatch {
                crate::connections::SaleDispatch::Antigravity(sale) => {
                    let agy_body: Value = serde_json::from_slice(sale.body_bytes()).unwrap();
                    assert_eq!(agy_body["generationConfig"]["maxOutputTokens"], 256);
                }
                _ => panic!("expected Antigravity dispatch"),
            }

            // 4. Cooling/auth-failed OAuth pool refuses lease -> LaneUnusable (no fallback to pinned).
            let empty = HashSet::new();
            let agy_cand = [PoolCandidate {
                id: "agy-conn".into(),
                label: "AGY OAuth".into(),
                protocol: "antigravity".into(),
                models: vec!["gemini-2.5-pro".into()],
                enabled: true,
                priority: 0,
            }];
            let (_, mut agy_lease) = app
                .connection_pool
                .acquire(&agy_cand, "gemini-2.5-pro", None, None, &empty, now)
                .unwrap();
            app.connection_pool.record_error(
                &mut agy_lease,
                UpstreamErrorKind::AuthFailed,
                "401 unauthorized",
                false,
                now,
            );

            let codex_cand = [PoolCandidate {
                id: "codex-conn".into(),
                label: "Codex OAuth".into(),
                protocol: "responses".into(),
                models: vec!["gpt-5.4".into()],
                enabled: true,
                priority: 0,
            }];
            let (_, mut codex_lease) = app
                .connection_pool
                .acquire(&codex_cand, "gpt-5.4", None, None, &empty, now)
                .unwrap();
            app.connection_pool.record_error(
                &mut codex_lease,
                UpstreamErrorKind::RateLimited { reset_at: Some(now + 600) },
                "429 rate limited",
                false,
                now,
            );

            let mut agy_blocked = make_payload(
                model_id_for("agy-conn"),
                "gemini",
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent",
                false,
                json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]}),
            );
            let agy_err = crate::connections::sale_route(&app, &mut agy_blocked, None)
                .await
                .err()
                .expect("auth-failed AGY pool must return error");
            assert!(agy_err.downcast_ref::<crate::connections::LaneUnusable>().is_some());

            let mut codex_blocked = make_payload(
                model_id_for("codex-conn"),
                "codex",
                "https://chatgpt.com/backend-api/codex/responses",
                true,
                json!({"model": "gpt-5.4", "input": "hi"}),
            );
            let codex_err = crate::connections::sale_route(&app, &mut codex_blocked, None)
                .await
                .err()
                .expect("cooling Codex pool must return error");
            assert!(codex_err.downcast_ref::<crate::connections::LaneUnusable>().is_some());
        });
        });
    });
}

#[test]
fn daily_market_token_cap_halts_market_sales_preserves_local_and_resets_at_midnight() {
    crate::testenv::with_temp_data_dir("daily-market-cap", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{body::Body, http::Request, routing::post, Json, Router};
            use tower::ServiceExt;

            // Local mock OpenAI-compatible upstream for API-key seller + local inference check.
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let upstream_server = tokio::spawn(async move {
                let app = Router::new().route(
                    "/v1/chat/completions",
                    post(|| async {
                        Json(json!({
                            "id": "cmpl-local",
                            "object": "chat.completion",
                            "choices": [{"index": 0, "message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}],
                            "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
                        }))
                    }),
                );
                axum::serve(listener, app).await.unwrap();
            });

            let app = App::open_for_mode(false).await.unwrap();
            let key = SigningKey::generate(&mut rand::rngs::OsRng);
            let binding = Binding {
                gateway_url: "http://127.0.0.1:3000".into(),
                node_id: "node-cap".into(),
                node_secret: "secret".into(),
                gateway_public_key: B64.encode(key.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            };
            crate::keychain::set("node.binding", &serde_json::to_string(&binding).unwrap()).unwrap();
            *app.binding.write().await = Some(binding);

            let api_conn = json!([
                {
                    "id": "openai-api-1",
                    "label": "OpenAI API Official",
                    "base": "https://api.openai.com/v1/",
                    "protocol": "chat_completions",
                    "models": ["gpt-4o-mini"],
                    "key": "sk-test",
                    "enabled": true
                },
                {
                    "id": "local-mock-1",
                    "label": "Local Mock API",
                    "base": format!("http://{addr}/v1/"),
                    "protocol": "chat_completions",
                    "models": ["local-chat-model"],
                    "key": "sk-local",
                    "enabled": true
                }
            ]);
            crate::keychain::set("node.model_connections", &api_conn.to_string()).unwrap();
            let conns = crate::connections::saved().unwrap();
            let model_id = conns[0].model_id(0);
            let local_model_id = conns[1].model_id(0);

            let mut cfg = Config::default();
            cfg.paused = false;
            cfg.quota_guard.enabled = true;
            cfg.quota_guard.daily_max_tokens = 1_000;
            cfg.offers.push(Offer {
                model: "gpt-4o-mini".into(),
                provider: "custom".into(),
                upstream_model: model_id.clone(),
                input_price_per_m: "0.2".into(),
                output_price_per_m: "0.6".into(),
                enabled: true,
                wire: "chat_completions".into(),
                use_platform_bid: true,
                source_kind: "openai_api".into(),
            });
            app.save_config(cfg).await.unwrap();

            // 1. Local personal records (`gateway: false`) NEVER count toward daily market cap.
            app.add_record(crate::state::LocalRecord {
                id: "local-1".into(),
                model: "gpt-4o-mini".into(),
                status: "ok".into(),
                input_tokens: 5_000,
                output_tokens: 5_000,
                cache_tokens: 2_000,
                at: crate::state::now(),
                gateway: false,
                ..Default::default()
            })
            .await;
            assert_eq!(app.today_market_tokens(), 0);
            assert!(!app.is_daily_market_cap_reached().await);
            assert_eq!(app.available_models().await, vec!["gpt-4o-mini"]);

            // 2. Market sales (`gateway: true`) accumulate input + output + cache tokens.
            app.add_record(crate::state::LocalRecord {
                id: "mkt-1".into(),
                model: "gpt-4o-mini".into(),
                status: "ok".into(),
                input_tokens: 400,
                output_tokens: 200,
                cache_tokens: 100,
                at: crate::state::now(),
                gateway: true,
                ..Default::default()
            })
            .await;
            assert_eq!(app.today_market_tokens(), 700);
            assert!(!app.is_daily_market_cap_reached().await);
            assert_eq!(app.available_models().await, vec!["gpt-4o-mini"]);

            // Reaching cap (700 + 350 = 1050 >= 1000) stops market advertising & rejects market jobs.
            app.add_record(crate::state::LocalRecord {
                id: "mkt-2".into(),
                model: "gpt-4o-mini".into(),
                status: "ok".into(),
                input_tokens: 200,
                output_tokens: 150,
                cache_tokens: 0,
                at: crate::state::now(),
                gateway: true,
                ..Default::default()
            })
            .await;
            assert_eq!(app.today_market_tokens(), 1_050);
            assert!(app.is_daily_market_cap_reached().await);
            assert!(
                app.available_models().await.is_empty(),
                "available_models must be empty once daily cap is reached"
            );

            // Restarting App reloads today's market tokens accurately from SQLite `request_history`.
            let restarted = App::open_for_mode(false).await.unwrap();
            assert_eq!(restarted.today_market_tokens(), 1_050);
            assert!(restarted.is_daily_market_cap_reached().await);
            assert!(restarted.available_models().await.is_empty());

            // Verify `GET /api/status` exposes daily cap fields.
            let router = crate::control::router(restarted.clone());
            let status_resp = router
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/status")
                        .header("authorization", format!("Bearer {}", restarted.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(status_resp.status(), axum::http::StatusCode::OK);
            let status_bytes = axum::body::to_bytes(status_resp.into_body(), 1 << 20)
                .await
                .unwrap();
            let status_json: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
            assert_eq!(status_json["quota_guard"]["daily_max_tokens"], 1_000);
            assert_eq!(status_json["quota_guard"]["today_market_tokens"], 1_050);
            assert_eq!(status_json["quota_guard"]["daily_cap_reached"], true);

            // Market job via runner::execute returns LANE_UNUSABLE (retriable: true) and
            // SignedJob.affinity_key trims whitespace + caps at 128 chars.
            let exp = crate::state::now() + 120;
            let quota_sig = B64.encode(
                key.sign(format!("cap-job-1|{model_id}|256|{exp}").as_bytes())
                    .to_bytes(),
            );
            let req_payload = json!({
                "id": "cap-job-1",
                "task_id": "cap-job-1",
                "quota_sig": quota_sig,
                "model": model_id,
                "exp": exp,
                "budget_tokens": 256,
                "stream": false,
                "upstream": {
                    "provider": "custom",
                    "method": "POST",
                    "url": "https://placeholder.invalid/v1/chat/completions",
                    "headers": {"content-type": "application/json"},
                    "body_b64": B64.encode(json!({"model": "gpt-4o-mini", "messages": [{"role": "user", "content": "hi"}]}).to_string())
                }
            });
            let raw = serde_json::to_vec(&req_payload).unwrap();
            let sig = B64.encode(key.sign(&raw).to_bytes());
            let long_affinity = format!("  {}  ", "a".repeat(200));
            let (payload, verifier, normalized_affinity) = verify_job(
                &restarted,
                "cap-job-1",
                SignedJob {
                    request_b64: B64.encode(&raw),
                    signature: sig,
                    public_model: "gpt-4o-mini".into(),
                    affinity_key: Some(long_affinity),
                },
            )
            .await
            .unwrap()
            .into_public_parts()
            .unwrap();
            assert_eq!(normalized_affinity.as_deref().map(str::len), Some(128));

            let (tx, mut rx) = tokio::sync::mpsc::channel(8);
            let (_cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
            crate::runner::execute(
                restarted.clone(),
                payload,
                verifier,
                tx,
                cancel_rx,
                true,
                normalized_affinity,
            )
            .await;
            let ev = rx.recv().await.expect("expected error envelope");
            assert_eq!(ev.msg_type, "error");
            assert_eq!(ev.payload["code"], asale_client_core::protocol::codes::LANE_UNUSABLE);
            assert_eq!(ev.payload["retriable"], true);

            // Local `/v1/chat/completions` continues working uninterrupted while capped!
            let local_resp = router
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/v1/chat/completions")
                        .header("authorization", format!("Bearer {}", restarted.api_token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"model": local_model_id, "messages": [{"role": "user", "content": "local hi"}]})
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                local_resp.status(),
                axum::http::StatusCode::OK,
                "local /v1/chat/completions must NEVER be blocked by daily market cap"
            );

            // Simulating midnight date rollover restores market selling automatically.
            {
                let mut daily = restarted
                    .daily_market_tokens
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                daily.0 = "1999-01-01".to_owned();
            }
            assert_eq!(restarted.today_market_tokens(), 0);
            assert!(!restarted.is_daily_market_cap_reached().await);
            assert_eq!(restarted.available_models().await, vec!["gpt-4o-mini"]);

            upstream_server.abort();
        });
    });
}

#[test]
fn cat_relay_profile_handles_anytls_redaction_wss_fallback_offline_and_unconfigured() {
    crate::testenv::with_temp_data_dir("cat-relay-profile-api", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{
                body::Body,
                http::{HeaderMap, Request, StatusCode},
                routing::get,
                Json, Router,
            };
            use ed25519_dalek::SigningKey;
            use serde_json::{json, Value};
            use tower::ServiceExt;

            let mock_router = Router::new().route(
                "/market/api/egress/profile",
                get(|headers: HeaderMap| async move {
                    let auth = headers
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    let node_id = headers
                        .get("x-node-id")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    match auth {
                        "Bearer sk-anytls-kr" => (
                            StatusCode::OK,
                            Json(json!({
                                "mode": "anytls",
                                "seat_id": "seat-kr-01",
                                "node_id": "egress-kr-01",
                                "region": "kr",
                                "ip_type": "isp",
                                "tier": "dedicated",
                                "node_status": "online",
                                "anytls": {
                                    "server": "kr-isp.example.net",
                                    "server_port": 8443,
                                    "sni": "kr-isp.example.net",
                                    "username": "seat-kr-01",
                                    "password": "SUPER_SECRET_ANYTLS_PASSWORD_999",
                                    "insecure": false
                                },
                                "fallback_wss_relay": false
                            })),
                        ),
                        "Bearer seller-secret-bound" if node_id == "node-seller-kr" => (
                            StatusCode::OK,
                            Json(json!({
                                "mode": "anytls",
                                "seat_id": "seat-seller-02",
                                "node_id": "egress-kr-02",
                                "region": "kr",
                                "ip_type": "isp",
                                "tier": "shared",
                                "node_status": "online",
                                "anytls": {
                                    "server": "kr-shared.example.net",
                                    "server_port": 9443,
                                    "password": "SELLER_SECRET_PASSWORD_777"
                                }
                            })),
                        ),
                        "Bearer sk-wss-only" => (
                            StatusCode::OK,
                            Json(json!({ "mode": "wss_relay" })),
                        ),
                        "Bearer sk-offline-node" => (
                            StatusCode::SERVICE_UNAVAILABLE,
                            Json(json!({
                                "error": {
                                    "code": "egress_node_unavailable",
                                    "message": "assigned kr egress node is offline"
                                }
                            })),
                        ),
                        _ => (
                            StatusCode::UNAUTHORIZED,
                            Json(json!({ "error": { "message": "invalid token" } })),
                        ),
                    }
                }),
            );

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base_url = format!("http://{}", listener.local_addr().unwrap());
            let mock_server = tokio::spawn(async move {
                let _ = axum::serve(listener, mock_router).await;
            });

            let app = App::open().await.unwrap();
            let router = crate::control::router(app.clone());

            // 1. Unconfigured returns ok=false, mode=unconfigured.
            let uncfg = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/profile")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(uncfg.status(), StatusCode::OK);
            let uncfg_json: Value = serde_json::from_slice(
                &axum::body::to_bytes(uncfg.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert_eq!(uncfg_json["ok"], false);
            assert_eq!(uncfg_json["mode"], "unconfigured");

            // 2. Configure anytls key -> mode=anytls and password strictly absent.
            let put_anytls = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": base_url,
                                "api_key": "sk-anytls-kr",
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(put_anytls.status(), StatusCode::OK);

            let anytls_resp = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/profile?region=kr")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(anytls_resp.status(), StatusCode::OK);
            let anytls_bytes = axum::body::to_bytes(anytls_resp.into_body(), 16384)
                .await
                .unwrap();
            let anytls_text = String::from_utf8_lossy(&anytls_bytes);
            assert!(
                !anytls_text.contains("SUPER_SECRET_ANYTLS_PASSWORD_999"),
                "anytls password must NEVER be leaked"
            );
            assert!(
                !anytls_text.contains("\"password\""),
                "password field must not be present in profile summary"
            );
            let anytls_json: Value = serde_json::from_slice(&anytls_bytes).unwrap();
            assert_eq!(anytls_json["ok"], true);
            assert_eq!(anytls_json["mode"], "anytls");
            assert_eq!(anytls_json["seat_id"], "seat-kr-01");
            assert_eq!(anytls_json["node_id"], "egress-kr-01");
            assert_eq!(anytls_json["region"], "kr");
            assert_eq!(anytls_json["ip_type"], "isp");
            assert_eq!(anytls_json["tier"], "dedicated");
            assert_eq!(anytls_json["node_status"], "online");
            assert_eq!(anytls_json["server"], "kr-isp.example.net");
            assert_eq!(anytls_json["server_port"], 8443);
            assert!(anytls_json["singbox_ready"].is_boolean());

            // 3. WSS relay fallback.
            let _ = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({ "api_key": "sk-wss-only" }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            let wss_resp = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/profile")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(wss_resp.status(), StatusCode::OK);
            let wss_json: Value = serde_json::from_slice(
                &axum::body::to_bytes(wss_resp.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert_eq!(wss_json["ok"], true);
            assert_eq!(wss_json["mode"], "wss_relay");

            // 4. 503 fail-closed offline node.
            let _ = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({ "api_key": "sk-offline-node" }).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            let off_resp = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/profile")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(off_resp.status(), StatusCode::OK);
            let off_json: Value = serde_json::from_slice(
                &axum::body::to_bytes(off_resp.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert_eq!(off_json["ok"], false);
            assert_eq!(off_json["mode"], "offline");
            assert_eq!(off_json["error_code"], "egress_node_unavailable");
            assert!(off_json["error"]
                .as_str()
                .unwrap_or("")
                .contains("offline"));

            // 5. Clear global key -> falls back to bound seller node with X-Node-ID.
            let signing = SigningKey::from_bytes(&[9u8; 32]);
            let pubkey_b64 = base64::Engine::encode(
                &base64::engine::general_purpose::STANDARD,
                signing.verifying_key().as_bytes(),
            );
            *app.binding.write().await = Some(crate::config::Binding {
                gateway_url: base_url.clone(),
                node_id: "node-seller-kr".into(),
                node_secret: "seller-secret-bound".into(),
                gateway_public_key: pubkey_b64,
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });
            let _ = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({ "clear_api_key": true }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            let seller_resp = router
                .oneshot(
                    Request::get("/api/cat-relay/profile")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(seller_resp.status(), StatusCode::OK);
            let seller_bytes = axum::body::to_bytes(seller_resp.into_body(), 16384)
                .await
                .unwrap();
            assert!(!String::from_utf8_lossy(&seller_bytes).contains("SELLER_SECRET_PASSWORD_777"));
            let seller_json: Value = serde_json::from_slice(&seller_bytes).unwrap();
            assert_eq!(seller_json["ok"], true);
            assert_eq!(seller_json["mode"], "anytls");
            assert_eq!(seller_json["seat_id"], "seat-seller-02");
            assert_eq!(seller_json["tier"], "shared");

            mock_server.abort();
        });
    });
}

#[test]
fn earnings_withdraw_proxies_201_and_propagates_400_409_errors() {
    crate::testenv::with_temp_data_dir("earnings-withdraw-api", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{
                body::Body,
                http::{HeaderMap, Request, StatusCode},
                routing::post,
                Json, Router,
            };
            use ed25519_dalek::SigningKey;
            use serde_json::{json, Value};
            use std::sync::{
                atomic::{AtomicUsize, Ordering},
                Arc,
            };
            use tower::ServiceExt;

            let call_idx = Arc::new(AtomicUsize::new(0));
            let call_idx_srv = call_idx.clone();
            let mock_router = Router::new().route(
                "/market/api/node/withdraw",
                post(move |headers: HeaderMap| {
                    let idx = call_idx_srv.fetch_add(1, Ordering::SeqCst);
                    async move {
                        assert_eq!(
                            headers.get("authorization").and_then(|v| v.to_str().ok()),
                            Some("Bearer node-withdraw-secret")
                        );
                        assert_eq!(
                            headers.get("x-node-id").and_then(|v| v.to_str().ok()),
                            Some("node-seller-42")
                        );
                        assert_eq!(
                            headers.get("user-agent").and_then(|v| v.to_str().ok()),
                            Some("ModelCat/0.2")
                        );
                        match idx {
                            0 => (
                                StatusCode::CREATED,
                                Json(json!({
                                    "id": "inv-2026-0001",
                                    "seller_id": 7,
                                    "currency": "USD",
                                    "amount_nanos": 12500000000_i64,
                                    "status": "draft",
                                    "reference": ""
                                })),
                            ),
                            1 => (
                                StatusCode::BAD_REQUEST,
                                Json(json!({
                                    "error": {
                                        "message": "seller has no payout method configured",
                                        "type": "market_error"
                                    }
                                })),
                            ),
                            _ => (
                                StatusCode::CONFLICT,
                                Json(json!({
                                    "error": {
                                        "message": "seller already has an open invoice",
                                        "type": "market_error"
                                    }
                                })),
                            ),
                        }
                    }
                }),
            );

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base_url = format!("http://{}", listener.local_addr().unwrap());
            let mock_server = tokio::spawn(async move {
                let _ = axum::serve(listener, mock_router).await;
            });

            let app = App::open().await.unwrap();
            let router = crate::control::router(app.clone());

            // 1. Unbound node returns 400 cleanly.
            let unbound = router
                .clone()
                .oneshot(
                    Request::post("/api/earnings/withdraw")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(unbound.status(), StatusCode::BAD_REQUEST);

            // Bind seller node.
            let signing = SigningKey::from_bytes(&[11u8; 32]);
            let pubkey_b64 = base64::Engine::encode(
                &base64::engine::general_purpose::STANDARD,
                signing.verifying_key().as_bytes(),
            );
            *app.binding.write().await = Some(crate::config::Binding {
                gateway_url: base_url,
                node_id: "node-seller-42".into(),
                node_secret: "node-withdraw-secret".into(),
                gateway_public_key: pubkey_b64,
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });

            // 2. 201 Created success returns created draft Invoice JSON.
            let ok_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/earnings/withdraw")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(ok_resp.status(), StatusCode::CREATED);
            let ok_json: Value = serde_json::from_slice(
                &axum::body::to_bytes(ok_resp.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert_eq!(ok_json["id"], "inv-2026-0001");
            assert_eq!(ok_json["status"], "draft");
            assert_eq!(ok_json["amount_nanos"], 12500000000_i64);

            // 3. 400 missing payout method propagation with localized message.
            let bad_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/earnings/withdraw")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
            let bad_json: Value = serde_json::from_slice(
                &axum::body::to_bytes(bad_resp.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert!(
                bad_json["error"].as_str().unwrap_or("").contains("收款账号"),
                "expected localized payout method error, got: {bad_json}"
            );

            // 4. 409 existing open invoice propagation with localized message.
            let conflict_resp = router
                .oneshot(
                    Request::post("/api/earnings/withdraw")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(conflict_resp.status(), StatusCode::CONFLICT);
            let conflict_json: Value = serde_json::from_slice(
                &axum::body::to_bytes(conflict_resp.into_body(), 16384)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert!(
                conflict_json["error"]
                    .as_str()
                    .unwrap_or("")
                    .contains("待处理的提现账单"),
                "expected localized open invoice error, got: {conflict_json}"
            );

            mock_server.abort();
        });
    });
}

#[test]
fn earnings_api_propagates_withdrawable_nanos_and_currency() {
    crate::testenv::with_temp_data_dir("earnings-withdrawable", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{body::Body, http::Request, http::StatusCode, routing::get, Json, Router};
            use ed25519_dalek::SigningKey;
            use serde_json::{json, Value};
            use std::sync::{
                atomic::{AtomicUsize, Ordering},
                Arc,
            };
            use tower::ServiceExt;

            let call_idx = Arc::new(AtomicUsize::new(0));
            let call_idx_srv = call_idx.clone();
            let mock_router = Router::new().route(
                "/market/api/node/account",
                get(move || {
                    let idx = call_idx_srv.fetch_add(1, Ordering::SeqCst);
                    async move {
                        match idx {
                            0 => Json(json!({
                                "currency": "USD",
                                "pending_nanos": 709_120_i64,
                                "withdrawable_nanos": 709_120_i64,
                                "in_payout_nanos": 500_000_i64,
                                "total_paid_nanos": 1_000_000_i64,
                                "has_payout_method": false,
                                "invoices": [{
                                    "id": "inv-2026-paid",
                                    "currency": "USD",
                                    "amount_nanos": 1_709_120_i64,
                                    "settlement_nanos": 1_000_000_i64,
                                    "status": "paid",
                                    "reference": "tx-001"
                                }],
                                "requests": [],
                                "quotes": []
                            })),
                            1 => Json(json!({
                                "pending_nanos": 2_500_000_i64,
                                "invoices": [],
                                "requests": [],
                                "quotes": []
                            })),
                            2 => Json(json!({
                                "pending_nanos": 2_500_000_i64,
                                "invoices": [
                                    { "id": "inv-draft", "amount_nanos": 400_000_i64, "status": "draft" },
                                    { "id": "inv-approved", "amount_nanos": 300_000_i64, "status": "approved" },
                                    { "id": "inv-pending", "amount_nanos": 200_000_i64, "status": "pending" },
                                    { "id": "inv-paying", "amount_nanos": 100_000_i64, "status": "paying" },
                                    { "id": "inv-paid", "amount_nanos": 900_000_i64, "status": "paid" },
                                    { "id": "inv-void", "amount_nanos": 800_000_i64, "status": "void" }
                                ],
                                "requests": [],
                                "quotes": []
                            })),
                            _ => Json(json!({
                                "pending_nanos": 500_000_i64,
                                "invoices": [
                                    { "id": "inv-over", "amount_nanos": 900_000_i64, "status": "pending" }
                                ],
                                "requests": [],
                                "quotes": []
                            })),
                        }
                    }
                }),
            );

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base_url = format!("http://{}", listener.local_addr().unwrap());
            let mock_server = tokio::spawn(async move {
                let _ = axum::serve(listener, mock_router).await;
            });

            let app = App::open().await.unwrap();
            let signing = SigningKey::from_bytes(&[12u8; 32]);
            let pubkey_b64 = base64::Engine::encode(
                &base64::engine::general_purpose::STANDARD,
                signing.verifying_key().as_bytes(),
            );
            *app.binding.write().await = Some(crate::config::Binding {
                gateway_url: base_url,
                node_id: "node-earnings-7".into(),
                node_secret: "node-earnings-secret".into(),
                gateway_public_key: pubkey_b64,
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });
            let router = crate::control::router(app.clone());

            // 1. Explicit withdrawable_nanos, currency, and settlement_nanos forwarded verbatim.
            let resp1 = router
                .clone()
                .oneshot(
                    Request::get("/api/earnings")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp1.status(), StatusCode::OK);
            let body1: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp1.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert_eq!(body1["currency"], "USD");
            assert_eq!(body1["pending_nanos"], 709_120_i64);
            assert_eq!(body1["withdrawable_nanos"], 709_120_i64);
            assert_eq!(body1["in_payout_nanos"], 500_000_i64);
            assert_eq!(body1["total_paid_nanos"], 1_000_000_i64);
            assert_eq!(body1["has_payout_method"], false);
            assert_eq!(body1["invoices"][0]["settlement_nanos"], 1_000_000_i64);

            // 2. When legacy gateway omits withdrawable_nanos & currency, propagate fallbacks.
            let resp2 = router
                .clone()
                .oneshot(
                    Request::get("/api/earnings")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp2.status(), StatusCode::OK);
            let body2: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp2.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert_eq!(body2["currency"], "USD");
            assert_eq!(body2["pending_nanos"], 2_500_000_i64);
            assert_eq!(body2["withdrawable_nanos"], 2_500_000_i64);

            // 3. Legacy gateway with open invoices subtracts draft/approved/pending/paying (ignores paid/void).
            let resp3 = router
                .clone()
                .oneshot(
                    Request::get("/api/earnings")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp3.status(), StatusCode::OK);
            let body3: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp3.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert_eq!(body3["pending_nanos"], 2_500_000_i64);
            assert_eq!(body3["withdrawable_nanos"], 1_500_000_i64);

            // 4. Legacy gateway clamps withdrawable_nanos at 0 if open invoices exceed pending_nanos.
            let resp4 = router
                .oneshot(
                    Request::get("/api/earnings")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp4.status(), StatusCode::OK);
            let body4: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp4.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert_eq!(body4["withdrawable_nanos"], 0_i64);

            mock_server.abort();
        });
    });
}

#[test]
fn codex_quota_snapshot_survives_app_restart_and_ignores_stale_resets() {
    crate::testenv::with_temp_data_dir("codex-quota-restart", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let now_ts = crate::state::now();
            {
                let app = App::open_for_mode(false).await.unwrap();
                app.connection_pool.update_codex_quota(
                    "codex-live",
                    crate::connection_pool::CodexQuotaSnapshot {
                        primary_used_percent: Some(74.0),
                        primary_reset_at: Some(now_ts + 3_600),
                        secondary_used_percent: Some(30.0),
                        secondary_reset_at: Some(now_ts + 86_400),
                        observed_at: now_ts,
                    },
                );
                app.connection_pool.update_codex_quota(
                    "codex-expired",
                    crate::connection_pool::CodexQuotaSnapshot {
                        primary_used_percent: Some(95.0),
                        primary_reset_at: Some(now_ts - 30),
                        secondary_used_percent: Some(90.0),
                        secondary_reset_at: Some(now_ts - 15),
                        observed_at: now_ts - 120,
                    },
                );
                app.connection_pool
                    .persist_state(&app.store)
                    .await
                    .expect("persist_state");
            }

            // Simulate full ModelCat restart reading from the same data dir.
            let restarted = App::open_for_mode(false).await.unwrap();
            let guard = restarted.config.read().await.quota_guard.clone();
            let live = restarted
                .connection_pool
                .codex_quota("codex-live")
                .expect("fresh Codex quota snapshot must persist across App restart");
            assert_eq!(live.primary_used_percent, Some(74.0));
            assert_eq!(live.secondary_used_percent, Some(30.0));
            assert!(restarted
                .connection_pool
                .is_market_quota_reserved("codex-live", &guard, now_ts));
            assert!(
                restarted.connection_pool.codex_quota("codex-expired").is_none(),
                "expired Codex quota snapshot must be discarded on App restart"
            );
        });
    });
}

#[test]
fn default_local_only_oauth_custom_and_ollama_allowed_locally_but_blocked_at_all_5_market_gates() {
    use axum::{
        body::{to_bytes, Body},
        http::{Request, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use serde_json::Value;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("local-only-5-gates", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let quote_posts = Arc::new(AtomicUsize::new(0));
            let quote_posts_srv = Arc::clone(&quote_posts);
            let gw_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let gw_origin = format!("http://{}", gw_listener.local_addr().unwrap());
            let gw_router = Router::new()
                .route("/market/api/node/account", get(|| async { Json(json!({"quotes": []})) }))
                .route("/api/tags", get(|| async { Json(json!({"models": [{"name": "llama3.3"}]})) }))
                .route(
                    "/market/api/node/quotes",
                    post(move || {
                        let c = Arc::clone(&quote_posts_srv);
                        async move {
                            c.fetch_add(1, Ordering::SeqCst);
                            (StatusCode::CREATED, Json(json!({"id": "unexpected"})))
                        }
                    }),
                );
            let gw_server = tokio::spawn(async move { axum::serve(gw_listener, gw_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            assert!(!app.oauth_market_allowed(), "MODELCAT_ALLOW_OAUTH_MARKET must default to false");

            let signer = SigningKey::generate(&mut rand::rngs::OsRng);
            let binding = Binding {
                gateway_url: gw_origin.clone(),
                node_id: "node-local-only".into(),
                node_secret: "sec-local-only".into(),
                gateway_public_key: B64.encode(signer.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            };
            crate::keychain::set("node.binding", &serde_json::to_string(&binding).unwrap()).unwrap();
            *app.binding.write().await = Some(binding);

            let now_ts = crate::state::now();
            let conns_json = json!([
                {
                    "id": "codex-local",
                    "label": "Codex Sub",
                    "base": "https://chatgpt.com/backend-api/codex/",
                    "protocol": "responses",
                    "models": ["gpt-5.4"],
                    "key": "tok-codex",
                    "oauth": {"refresh": "ref-codex", "expires": now_ts + 3600, "account": "acct-1"},
                    "enabled": true
                },
                {
                    "id": "agy-local",
                    "label": "AGY Sub",
                    "base": "https://cloudcode-pa.googleapis.com",
                    "protocol": "antigravity",
                    "models": ["gemini-2.5-pro"],
                    "key": "tok-agy",
                    "antigravity": {"refresh_token": "ref-agy", "expires_at": now_ts + 3600, "email": "u@example.com", "project": "p1"},
                    "enabled": true
                },
                {
                    "id": "custom-local",
                    "label": "Custom Relay",
                    "base": "https://relay.example.com/v1/",
                    "protocol": "chat_completions",
                    "models": ["deepseek-r1"],
                    "key": "sk-relay",
                    "enabled": true
                },
                {
                    "id": "ollama-local",
                    "label": "Local Ollama",
                    "base": "http://127.0.0.1:11434",
                    "protocol": "ollama",
                    "models": ["qwen2.5:14b"],
                    "key": "",
                    "enabled": true
                }
            ]);
            crate::keychain::set("node.model_connections", &conns_json.to_string()).unwrap();
            crate::ollama::register(
                &app,
                crate::ollama::Model {
                    origin: gw_origin.clone(),
                    name: "llama3.3".into(),
                },
            )
            .await
            .unwrap();
            app.persist_credential(
                asale_client_core::cli_import::CliCred {
                    provider: "codex".into(),
                    access_token: "legacy-codex-tok".into(),
                    refresh_token: Some("legacy-codex-ref".into()),
                    expires_at: Some(now_ts + 3600),
                    account_hint: Some("legacy-codex".into()),
                    plan: None,
                    upstream_account_id: None,
                },
                "oauth",
                None,
            )
            .await
            .unwrap();

            let conns = crate::connections::saved().unwrap();
            let id_of = |cid: &str| conns.iter().find(|c| c.id == cid).unwrap().model_id(0);
            let codex_up = id_of("codex-local");
            let agy_up = id_of("agy-local");
            let custom_up = id_of("custom-local");
            let ollama_up = id_of("ollama-local");

            // Local self-use: 100% allowed!
            assert!(app.local_source_allowed("codex", &codex_up).await);
            assert!(app.local_source_allowed("gemini", &agy_up).await);
            assert!(app.local_source_allowed("custom", &custom_up).await);
            assert!(app.local_source_allowed("custom", &ollama_up).await);
            assert!(app.local_source_allowed("custom", "ollama/llama3.3").await);
            let (local_models, local_aliases) = app.local_catalog().await;
            for expected in [&codex_up, &agy_up, &custom_up, &ollama_up] {
                assert!(local_models.contains(expected), "local_catalog must keep {expected}");
            }
            assert!(local_models.contains(&"ollama/llama3.3".to_owned()));
            assert_eq!(local_aliases.get("gpt-5.4").map(String::as_str), Some(codex_up.as_str()));
            assert_eq!(local_aliases.get("gemini-2.5-pro").map(String::as_str), Some(agy_up.as_str()));

            // Gate 1: /api/status emits 0 quote_candidates and exposes local_only_oauth_count = 2.
            let router = crate::control::router(app.clone());
            let status_resp = router
                .clone()
                .oneshot(
                    Request::get("/api/status")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(status_resp.status(), StatusCode::OK);
            let status_json: Value =
                serde_json::from_slice(&to_bytes(status_resp.into_body(), 1 << 20).await.unwrap()).unwrap();
            assert_eq!(status_json["oauth_market_allowed"], false);
            assert_eq!(status_json["local_only_oauth_count"], 2);
            assert_eq!(status_json["quote_candidates"], json!([]));

            // Gate 2a: /api/quotes/save rejects every ineligible source with 400 + exact Chinese reason.
            for (model, upstream, expected_reason) in [
                ("gpt-5.4", codex_up.as_str(), crate::connections::ERR_OAUTH_LOCAL_ONLY),
                ("gemini-2.5-pro", agy_up.as_str(), crate::connections::ERR_OAUTH_LOCAL_ONLY),
                ("deepseek-r1", custom_up.as_str(), crate::connections::ERR_CUSTOM_LOCAL_ONLY),
                ("qwen2.5:14b", ollama_up.as_str(), crate::connections::ERR_CUSTOM_LOCAL_ONLY),
                ("ollama/llama3.3", "ollama/llama3.3", crate::connections::ERR_CUSTOM_LOCAL_ONLY),
            ] {
                let save_resp = router
                    .clone()
                    .oneshot(
                        Request::post("/api/quotes/save")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!([{"model": model, "upstream": upstream, "input": "1.0", "output": "2.0", "enabled": true}]).to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(save_resp.status(), StatusCode::BAD_REQUEST, "expected 400 for {model}");
                let body: Value =
                    serde_json::from_slice(&to_bytes(save_resp.into_body(), 8192).await.unwrap()).unwrap();
                assert_eq!(body["error"].as_str(), Some(expected_reason));
            }

            // Gate 2b: POST /api/config sanitizes/disables ineligible offers automatically.
            let cfg_with_ineligible = Config {
                paused: false,
                offers: vec![
                    Offer {
                        model: "gpt-5.4".into(), provider: "codex".into(), upstream_model: codex_up.clone(),
                        input_price_per_m: "2".into(), output_price_per_m: "12".into(), enabled: true,
                        wire: "responses".into(), use_platform_bid: true, source_kind: String::new(),
                    },
                    Offer {
                        model: "gemini-2.5-pro".into(), provider: "gemini".into(), upstream_model: agy_up.clone(),
                        input_price_per_m: "1".into(), output_price_per_m: "8".into(), enabled: true,
                        wire: "gemini".into(), use_platform_bid: true, source_kind: String::new(),
                    },
                    Offer {
                        model: "deepseek-r1".into(), provider: "custom".into(), upstream_model: custom_up.clone(),
                        input_price_per_m: "1".into(), output_price_per_m: "2".into(), enabled: true,
                        wire: "chat_completions".into(), use_platform_bid: false, source_kind: String::new(),
                    },
                    Offer {
                        model: "qwen2.5:14b".into(), provider: "custom".into(), upstream_model: ollama_up.clone(),
                        input_price_per_m: "0.1".into(), output_price_per_m: "0.2".into(), enabled: true,
                        wire: "chat_completions".into(), use_platform_bid: false, source_kind: String::new(),
                    },
                ],
                ..Config::default()
            };
            let save_cfg_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(serde_json::to_string(&cfg_with_ineligible).unwrap()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(save_cfg_resp.status(), StatusCode::OK);
            assert!(
                app.config.read().await.offers.iter().all(|o| !o.enabled),
                "POST /api/config must sanitize/disable all ineligible offers"
            );

            // Gate 2c: Startup open_for_mode sanitizes legacy enabled offers persisted in SQLite!
            app.store
                .set_setting("node.config", &serde_json::to_string(&cfg_with_ineligible).unwrap())
                .await
                .unwrap();
            drop(app);
            let restarted = App::open_for_mode(false).await.unwrap();
            assert!(
                restarted.config.read().await.offers.iter().all(|o| !o.enabled),
                "open_for_mode must disable legacy ineligible offers on startup"
            );
            // Local catalog stays 100% intact after startup sanitization!
            let (restarted_local, _) = restarted.local_catalog().await;
            assert!(restarted_local.contains(&codex_up));
            assert!(restarted_local.contains(&agy_up));
            assert!(restarted_local.contains(&custom_up));
            assert!(restarted_local.contains(&ollama_up));

            // Force-enable offers in memory to directly verify Gates 3, 4, and 5 in isolation!
            {
                let mut cfg = restarted.config.write().await;
                cfg.paused = false;
                for o in &mut cfg.offers {
                    o.enabled = true;
                }
            }
            restarted.rebuild().await;

            // Gate 3: POST /api/quotes/submit blocks ineligible offers with 400 and sends 0 CAT posts.
            let router2 = crate::control::router(restarted.clone());
            let submit_resp = router2
                .clone()
                .oneshot(
                    Request::post("/api/quotes/submit")
                        .header("authorization", format!("Bearer {}", restarted.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"models": ["gpt-5.4"], "use_platform_bid": true}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(submit_resp.status(), StatusCode::BAD_REQUEST);
            assert_eq!(quote_posts.load(Ordering::SeqCst), 0);

            // Gate 4: available_models() (WS heartbeat) is empty even with force-enabled offers!
            assert!(restarted.available_models().await.is_empty());

            // Gate 5: runner::verify_job and runner::execute(gateway=true) both reject ineligible jobs!
            for (task_id, public_model, provider, upstream_model, url) in [
                ("g5-codex", "gpt-5.4", "codex", codex_up.as_str(), "https://chatgpt.com/backend-api/codex/responses"),
                ("g5-agy", "gemini-2.5-pro", "gemini", agy_up.as_str(), "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent"),
                ("g5-custom", "deepseek-r1", "custom", custom_up.as_str(), "https://placeholder.invalid/v1/chat/completions"),
                ("g5-ollama", "qwen2.5:14b", "custom", ollama_up.as_str(), "https://placeholder.invalid/v1/chat/completions"),
            ] {
                let exp = crate::state::now() + 120;
                let req_payload = json!({
                    "id": task_id,
                    "task_id": task_id,
                    "quota_sig": "",
                    "model": upstream_model,
                    "exp": exp,
                    "budget_tokens": 128,
                    "stream": false,
                    "upstream": {
                        "provider": provider,
                        "method": "POST",
                        "url": url,
                        "headers": {"content-type": "application/json"},
                        "body_b64": B64.encode("{}")
                    }
                });
                let raw = serde_json::to_vec(&req_payload).unwrap();
                let sig = B64.encode(signer.sign(&raw).to_bytes());
                assert!(
                    verify_job(
                        &restarted,
                        task_id,
                        SignedJob {
                            request_b64: B64.encode(&raw),
                            signature: sig,
                            public_model: public_model.into(),
                            affinity_key: None,
                        },
                    )
                    .await
                    .is_err(),
                    "verify_job must reject ineligible source {task_id}"
                );

                // Also test runner::execute(gateway=true) directly!
                let payload: asale_client_core::protocol::HttpRequestPayload =
                    serde_json::from_slice(&raw).unwrap();
                let verifier = asale_client_core::security::QuotaVerifier::from_pubkey_b64(
                    &B64.encode(signer.verifying_key().to_bytes()),
                )
                .unwrap();
                let (tx, mut rx) = tokio::sync::mpsc::channel(4);
                let (_cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
                crate::runner::execute(restarted.clone(), payload, verifier, tx, cancel_rx, true, None).await;
                let ev = rx.recv().await.expect("expected JOB_REJECTED error envelope");
                assert_eq!(ev.msg_type, "error");
                assert_eq!(ev.payload["code"], "JOB_REJECTED");
            }

            gw_server.abort();
        });
    });
}

#[test]
fn official_api_keys_are_market_eligible_submit_platform_bid_metadata_upgrade_legacy_fixed_and_disable_on_off() {
    use axum::{
        body::{to_bytes, Body},
        http::{Request, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use serde_json::Value;
    use std::sync::Arc;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("official-api-keys-bid", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let submitted_quotes = Arc::new(tokio::sync::Mutex::new(Vec::<Value>::new()));
            let existing_quotes = Arc::new(tokio::sync::Mutex::new(Vec::<Value>::new()));
            let disabled_models = Arc::new(tokio::sync::Mutex::new(Vec::<String>::new()));

            let sub_srv = Arc::clone(&submitted_quotes);
            let ex_srv = Arc::clone(&existing_quotes);
            let dis_srv = Arc::clone(&disabled_models);

            let gw_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let gw_origin = format!("http://{}", gw_listener.local_addr().unwrap());
            let gw_router = Router::new()
                .route(
                    "/market/api/node/account",
                    get(move || {
                        let ex = Arc::clone(&ex_srv);
                        async move { Json(json!({"quotes": *ex.lock().await})) }
                    }),
                )
                .route(
                    "/market/api/node/quotes",
                    post(move |Json(body): Json<Value>| {
                        let sub = Arc::clone(&sub_srv);
                        async move {
                            sub.lock().await.push(body.clone());
                            (
                                StatusCode::CREATED,
                                Json(json!({
                                    "id": "q-bid-1",
                                    "model": body["model"],
                                    "approved": true,
                                    "enabled": true,
                                    "use_platform_bid": body["use_platform_bid"],
                                    "source_kind": body["source_kind"],
                                })),
                            )
                        }
                    }),
                )
                .route(
                    "/market/api/node/quotes/disable",
                    post(move |Json(body): Json<Value>| {
                        let dis = Arc::clone(&dis_srv);
                        async move {
                            if let Some(m) = body["model"].as_str() {
                                dis.lock().await.push(m.to_owned());
                            }
                            Json(json!({"ok": true}))
                        }
                    }),
                );
            let gw_server = tokio::spawn(async move { axum::serve(gw_listener, gw_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            let signer = SigningKey::generate(&mut rand::rngs::OsRng);
            *app.binding.write().await = Some(Binding {
                gateway_url: gw_origin.clone(),
                node_id: "node-official".into(),
                node_secret: "sec-official".into(),
                gateway_public_key: B64.encode(signer.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });

            // Official API Keys + spoofed origins to verify anti-spoofing classifier.
            let conns_json = json!([
                {
                    "id": "openai-off",
                    "label": "OpenAI Official",
                    "base": "https://api.openai.com/v1/",
                    "protocol": "responses",
                    "models": ["gpt-4o"],
                    "key": "sk-openai",
                    "enabled": true
                },
                {
                    "id": "gemini-off",
                    "label": "Gemini Official",
                    "base": "https://generativelanguage.googleapis.com",
                    "protocol": "gemini_api_key",
                    "models": ["gemini-2.5-flash"],
                    "key": "AIza-gem",
                    "enabled": true
                },
                {
                    "id": "anthropic-off",
                    "label": "Anthropic Official",
                    "base": "https://api.anthropic.com/v1/",
                    "protocol": "messages",
                    "models": ["claude-sonnet-4-5"],
                    "key": "sk-ant",
                    "enabled": true
                },
                {
                    "id": "spoof-port",
                    "label": "Spoof Port",
                    "base": "https://api.openai.com:8443/v1/",
                    "protocol": "responses",
                    "models": ["gpt-4o-spoof-port"],
                    "key": "sk-spoof",
                    "enabled": true
                },
                {
                    "id": "spoof-subdomain",
                    "label": "Spoof Subdomain",
                    "base": "https://api.openai.com.evil.example/v1/",
                    "protocol": "chat_completions",
                    "models": ["gpt-4o-spoof-sub"],
                    "key": "sk-spoof2",
                    "enabled": true
                }
            ]);
            crate::keychain::set("node.model_connections", &conns_json.to_string()).unwrap();

            let conns = crate::connections::saved().unwrap();
            let by_id = |id: &str| conns.iter().find(|c| c.id == id).unwrap();
            assert_eq!(by_id("openai-off").market_source_kind(), crate::connections::MarketSourceKind::OpenAiApi);
            assert_eq!(by_id("gemini-off").market_source_kind(), crate::connections::MarketSourceKind::GeminiApi);
            assert_eq!(by_id("anthropic-off").market_source_kind(), crate::connections::MarketSourceKind::AnthropicApi);
            assert_eq!(by_id("spoof-port").market_source_kind(), crate::connections::MarketSourceKind::CustomUrl);
            assert_eq!(by_id("spoof-subdomain").market_source_kind(), crate::connections::MarketSourceKind::CustomUrl);

            let router = crate::control::router(app.clone());
            // Gate 1: /api/status returns ONLY the 3 official API Keys in quote_candidates.
            let status_resp = router
                .clone()
                .oneshot(
                    Request::get("/api/status")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            let status_json: Value =
                serde_json::from_slice(&to_bytes(status_resp.into_body(), 1 << 20).await.unwrap()).unwrap();
            let cands = status_json["quote_candidates"].as_array().unwrap();
            assert_eq!(cands.len(), 3);
            assert!(cands.iter().any(|c| c["id"] == "gpt-4o" && c["sourceKind"] == "openai_api"));
            assert!(cands.iter().any(|c| c["id"] == "gemini-2.5-flash" && c["sourceKind"] == "gemini_api"));
            assert!(cands.iter().any(|c| c["id"] == "claude-sonnet-4-5" && c["sourceKind"] == "anthropic_api"));

            // Gate 2 + 3: Save & submit all 3 with use_platform_bid = true.
            let save_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/quotes/save")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!([
                                {"model": "gpt-4o", "input": "2.50", "output": "10.00", "enabled": true, "use_platform_bid": true},
                                {"model": "gemini-2.5-flash", "input": "0.30", "output": "2.50", "enabled": true, "use_platform_bid": true},
                                {"model": "claude-sonnet-4-5", "input": "3.00", "output": "15.00", "enabled": true, "use_platform_bid": true}
                            ])
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(save_resp.status(), StatusCode::OK);

            // Seed a legacy approved FIXED quote (use_platform_bid omitted/false) on CAT for gpt-4o:
            // submitting with use_platform_bid: true MUST NOT skip it!
            let openai_up = by_id("openai-off").model_id(0);
            existing_quotes.lock().await.push(json!({
                "node_id": "node-official",
                "model": "gpt-4o",
                "provider": "custom",
                "upstream_model": openai_up,
                "wire": "responses",
                "currency": "USD",
                "input_micros_per_m": 2_500_000,
                "output_micros_per_m": 10_000_000,
                "enabled": true,
                "approved": true
            }));

            let submit_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/quotes/submit")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"models": ["gpt-4o", "gemini-2.5-flash", "claude-sonnet-4-5"], "use_platform_bid": true}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(submit_resp.status(), StatusCode::OK);
            let submit_json: Value =
                serde_json::from_slice(&to_bytes(submit_resp.into_body(), 16384).await.unwrap()).unwrap();
            assert_eq!(submit_json["skipped"], 0, "legacy fixed quote without use_platform_bid must NOT skip upgrade");
            assert_eq!(submit_json["quotes"].as_array().unwrap().len(), 3);

            let sent = submitted_quotes.lock().await.clone();
            assert_eq!(sent.len(), 3);
            let sent_openai = sent.iter().find(|q| q["model"] == "gpt-4o").unwrap();
            assert_eq!(sent_openai["use_platform_bid"], true);
            assert_eq!(sent_openai["source_kind"], "openai_api");
            assert_eq!(sent_openai["upstream_origin"], "https://api.openai.com");
            assert_eq!(sent_openai["source_model"], "gpt-4o");

            let sent_gem = sent.iter().find(|q| q["model"] == "gemini-2.5-flash").unwrap();
            assert_eq!(sent_gem["use_platform_bid"], true);
            assert_eq!(sent_gem["source_kind"], "gemini_api");
            assert_eq!(sent_gem["upstream_origin"], "https://generativelanguage.googleapis.com");
            assert_eq!(sent_gem["source_model"], "gemini-2.5-flash");

            let sent_ant = sent.iter().find(|q| q["model"] == "claude-sonnet-4-5").unwrap();
            assert_eq!(sent_ant["use_platform_bid"], true);
            assert_eq!(sent_ant["source_kind"], "anthropic_api");
            assert_eq!(sent_ant["upstream_origin"], "https://api.anthropic.com");
            assert_eq!(sent_ant["source_model"], "claude-sonnet-4-5");

            // Now update CAT existing quote to approved + use_platform_bid: true + source_kind: "openai_api":
            // re-submitting gpt-4o now deduplicates cleanly!
            existing_quotes.lock().await[0]["use_platform_bid"] = json!(true);
            existing_quotes.lock().await[0]["source_kind"] = json!("openai_api");
            let dedup_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/quotes/submit")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"models": ["gpt-4o"], "use_platform_bid": true}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(dedup_resp.status(), StatusCode::OK);
            let dedup_json: Value =
                serde_json::from_slice(&to_bytes(dedup_resp.into_body(), 8192).await.unwrap()).unwrap();
            assert_eq!(dedup_json["skipped"], 1);
            assert_eq!(submitted_quotes.lock().await.len(), 3);

            // Gate 4: unpaused available_models lists all 3 official API Keys.
            app.set_paused(false).await.unwrap();
            let avail = app.available_models().await;
            assert_eq!(avail, vec!["gpt-4o", "gemini-2.5-flash", "claude-sonnet-4-5"]);

            // Toggling gpt-4o OFF via POST /api/config triggers best-effort CAT /market/api/node/quotes/disable!
            let mut next_cfg = app.config.read().await.clone();
            next_cfg
                .offers
                .iter_mut()
                .find(|o| o.model == "gpt-4o")
                .unwrap()
                .enabled = false;
            let toggle_off = router
                .clone()
                .oneshot(
                    Request::post("/api/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(serde_json::to_string(&next_cfg).unwrap()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(toggle_off.status(), StatusCode::OK);
            assert_eq!(*disabled_models.lock().await, vec!["gpt-4o".to_owned()]);

            gw_server.abort();
        });
    });
}

#[test]
fn editing_official_api_key_connection_base_to_custom_url_disables_saved_market_offers() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use serde_json::Value;
    use std::sync::Arc;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("conn-edit-origin-guard", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let disabled_models = Arc::new(tokio::sync::Mutex::new(Vec::<String>::new()));
            let dis_srv = Arc::clone(&disabled_models);

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let mock_origin = format!("http://{}", listener.local_addr().unwrap());
            let mock_router = Router::new()
                .route(
                    "/v1/models",
                    get(|| async { Json(json!({"data": [{"id": "gpt-4o"}]})) }),
                )
                .route(
                    "/market/api/node/quotes/disable",
                    post(move |Json(body): Json<Value>| {
                        let dis = Arc::clone(&dis_srv);
                        async move {
                            if let Some(m) = body["model"].as_str() {
                                dis.lock().await.push(m.to_owned());
                            }
                            Json(json!({"ok": true}))
                        }
                    }),
                );
            let server = tokio::spawn(async move { axum::serve(listener, mock_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            let signer = SigningKey::generate(&mut rand::rngs::OsRng);
            *app.binding.write().await = Some(Binding {
                gateway_url: mock_origin.clone(),
                node_id: "node-edit-guard".into(),
                node_secret: "sec-edit-guard".into(),
                gateway_public_key: B64.encode(signer.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });

            crate::keychain::set(
                "node.model_connections",
                &json!([{
                    "id": "openai-edit-1",
                    "label": "OpenAI Official",
                    "base": "https://api.openai.com/v1/",
                    "protocol": "chat_completions",
                    "models": ["gpt-4o"],
                    "key": "sk-official",
                    "enabled": true
                }])
                .to_string(),
            )
            .unwrap();
            let upstream_id = crate::connections::saved().unwrap()[0].model_id(0);
            app.save_config(Config {
                paused: false,
                offers: vec![Offer {
                    model: "gpt-4o".into(),
                    provider: "custom".into(),
                    upstream_model: upstream_id.clone(),
                    input_price_per_m: "2.50".into(),
                    output_price_per_m: "10.00".into(),
                    enabled: true,
                    wire: "chat_completions".into(),
                    use_platform_bid: true,
                    source_kind: "openai_api".into(),
                }],
                ..Config::default()
            })
            .await
            .unwrap();
            assert_eq!(app.available_models().await, vec!["gpt-4o"]);

            // Edit the connection's base URL from official https://api.openai.com/v1/ to custom localhost URL.
            let router = crate::control::router(app.clone());
            let edit_resp = router
                .oneshot(
                    Request::post("/api/connections/openai-edit-1")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "label": "OpenAI Official",
                                "base": format!("{mock_origin}/v1/"),
                                "protocol": "chat_completions",
                                "key": "sk-custom-relay"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(edit_resp.status(), StatusCode::OK);

            // Saved market offer MUST be automatically disabled, CAT notified, and market_source_allowed blocked!
            assert!(
                !app.config.read().await.offers[0].enabled,
                "changing connection base URL must automatically disable saved market offers"
            );
            assert_eq!(*disabled_models.lock().await, vec!["gpt-4o".to_owned()]);
            assert!(app.available_models().await.is_empty());
            assert_eq!(
                app.market_source_allowed("custom", &upstream_id).await,
                Err(crate::connections::MarketEligibilityError::PolicyLocalOnly(
                    crate::connections::ERR_CUSTOM_LOCAL_ONLY
                ))
            );
            // Local self-use still works!
            assert!(app.local_source_allowed("custom", &upstream_id).await);

            server.abort();
        });
    });
}

#[test]
fn oauth_market_env_opt_in_unlocks_codex_and_agy_while_keeping_claude_oauth_and_custom_blocked() {
    crate::testenv::with_temp_data_dir("oauth-market-env-optin", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = App::open_for_mode(false).await.unwrap();
            let now_ts = crate::state::now();
            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "codex-pool",
                        "label": "Codex Pool",
                        "base": "https://chatgpt.com/backend-api/codex/",
                        "protocol": "responses",
                        "models": ["gpt-5.4"],
                        "key": "tok-codex",
                        "oauth": {"refresh": "ref-c", "expires": now_ts + 3600, "account": "acct-c"},
                        "enabled": true
                    },
                    {
                        "id": "agy-pool",
                        "label": "AGY Pool",
                        "base": "https://cloudcode-pa.googleapis.com",
                        "protocol": "antigravity",
                        "models": ["gemini-2.5-pro"],
                        "key": "tok-agy",
                        "antigravity": {"refresh_token": "ref-a", "expires_at": now_ts + 3600, "email": "a@example.com", "project": "pa"},
                        "enabled": true
                    },
                    {
                        "id": "claude-oauth-blocked",
                        "label": "Claude OAuth",
                        "base": "https://api.anthropic.com/v1/",
                        "protocol": "messages",
                        "models": ["claude-sonnet-4"],
                        "key": "tok-claude",
                        "oauth": {"refresh": "ref-cl", "expires": now_ts + 3600, "account": "acct-cl"},
                        "enabled": true
                    },
                    {
                        "id": "custom-blocked",
                        "label": "Custom Relay",
                        "base": "https://custom-relay.example/v1/",
                        "protocol": "chat_completions",
                        "models": ["deepseek-chat"],
                        "key": "sk-custom",
                        "enabled": true
                    }
                ])
                .to_string(),
            )
            .unwrap();
            let conns = crate::connections::saved().unwrap();
            let id_of = |cid: &str| conns.iter().find(|c| c.id == cid).unwrap().model_id(0);
            let codex_up = id_of("codex-pool");
            let agy_up = id_of("agy-pool");
            let claude_up = id_of("claude-oauth-blocked");
            let custom_up = id_of("custom-blocked");

            // False-y values keep OAuth blocked.
            for bad in ["0", "false", "yes", ""] {
                crate::testenv::with_oauth_market_env(Some(bad), || {
                    assert!(!app.oauth_market_allowed(), "value {bad:?} must NOT enable OAuth market");
                });
            }

            // "1" and "true" unlock Codex & AGY OAuth, while Claude OAuth and Custom URL stay blocked!
            for opt_in in ["1", "true"] {
                std::env::set_var("MODELCAT_ALLOW_OAUTH_MARKET", opt_in);
                assert!(app.oauth_market_allowed());
                let codex_meta = app.market_source_allowed("codex", &codex_up).await.unwrap();
                assert_eq!(codex_meta.source_kind, crate::connections::MarketSourceKind::OauthCodex);
                assert_eq!(codex_meta.upstream_origin, "https://chatgpt.com");
                assert_eq!(codex_meta.source_model, "gpt-5.4");

                let agy_meta = app.market_source_allowed("gemini", &agy_up).await.unwrap();
                assert_eq!(agy_meta.source_kind, crate::connections::MarketSourceKind::OauthAntigravity);
                assert_eq!(agy_meta.upstream_origin, "https://cloudcode-pa.googleapis.com");
                assert_eq!(agy_meta.source_model, "gemini-2.5-pro");

                // Claude OAuth is ALWAYS blocked!
                assert_eq!(
                    app.market_source_allowed("claude", &claude_up).await,
                    Err(crate::connections::MarketEligibilityError::PolicyLocalOnly(
                        crate::connections::ERR_OAUTH_LOCAL_ONLY
                    ))
                );
                // Custom URL is ALWAYS blocked!
                assert_eq!(
                    app.market_source_allowed("custom", &custom_up).await,
                    Err(crate::connections::MarketEligibilityError::PolicyLocalOnly(
                        crate::connections::ERR_CUSTOM_LOCAL_ONLY
                    ))
                );
                std::env::remove_var("MODELCAT_ALLOW_OAUTH_MARKET");
            }
        });
    });
}

#[test]
fn available_models_never_deadlocks_under_concurrent_config_and_ollama_writes() {
    crate::testenv::with_temp_data_dir("rwlock-deadlock-regression", || {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let mut cfg = app.config.read().await.clone();
                cfg.paused = false;
                cfg.offers = vec![
                    Offer {
                        model: "claude-sonnet".into(),
                        provider: "claude".into(),
                        upstream_model: "claude-api/claude-sonnet-4-5".into(),
                        input_price_per_m: "3".into(),
                        output_price_per_m: "15".into(),
                        enabled: true,
                        wire: "messages".into(),
                        use_platform_bid: true,
                        source_kind: "anthropic_api".into(),
                    },
                    Offer {
                        model: "custom-model".into(),
                        provider: "custom".into(),
                        upstream_model: "gpt-4o".into(),
                        input_price_per_m: "2.5".into(),
                        output_price_per_m: "10".into(),
                        enabled: true,
                        wire: "responses".into(),
                        use_platform_bid: true,
                        source_kind: "openai_api".into(),
                    },
                ];
                *app.config.write().await = cfg;
                *app.ollama_models.write().await = vec![crate::ollama::Model {
                    origin: "http://127.0.0.1:11434/".into(),
                    name: "llama3".into(),
                }];

                let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
                let w1_app = app.clone();
                let w1_stop = stop.clone();
                let cfg_writer = tokio::spawn(async move {
                    while !w1_stop.load(std::sync::atomic::Ordering::Relaxed) {
                        let mut g = w1_app.config.write().await;
                        g.concurrency = if g.concurrency == 2 { 3 } else { 2 };
                        drop(g);
                        tokio::task::yield_now().await;
                    }
                });
                let w2_app = app.clone();
                let w2_stop = stop.clone();
                let ollama_writer = tokio::spawn(async move {
                    while !w2_stop.load(std::sync::atomic::Ordering::Relaxed) {
                        let mut g = w2_app.ollama_models.write().await;
                        g.reverse();
                        drop(g);
                        tokio::task::yield_now().await;
                    }
                });

                tokio::time::timeout(std::time::Duration::from_secs(5), async {
                    for _ in 0..200 {
                        let _ = app.available_models().await;
                    }
                })
                .await
                .expect("available_models must never deadlock under concurrent RwLock writers");

                stop.store(true, std::sync::atomic::Ordering::Relaxed);
                let _ = cfg_writer.await;
                let _ = ollama_writer.await;
            });
    });
}

#[test]
fn local_pool_never_leases_disabled_or_model_incompatible_legacy_accounts() {
    use asale_client_core::executor::TokenProvider;

    crate::testenv::with_temp_data_dir("legacy-local-pool-safety", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = App::open_for_mode(false).await.unwrap();
            crate::keychain::set("tok-disabled", "secret-disabled").unwrap();
            crate::keychain::set("tok-model-a", "secret-a").unwrap();
            crate::keychain::set("tok-model-b", "secret-b").unwrap();

            let accounts = vec![
                crate::accounts::Account {
                    id: "acct-disabled".into(),
                    provider: "custom".into(),
                    label: "Disabled".into(),
                    token_ref: "tok-disabled".into(),
                    refresh_ref: "ref-disabled".into(),
                    enabled: false,
                    expires_at: None,
                    upstream_account_id: None,
                    upstream_base: Some("https://relay-a.example/v1".into()),
                    origin: "imported".into(),
                    last_error: String::new(),
                    models: vec!["model-a".into(), "model-b".into()],
                    models_checked_at: Some(crate::state::now()),
                    discovery_error: String::new(),
                },
                crate::accounts::Account {
                    id: "acct-a".into(),
                    provider: "custom".into(),
                    label: "Only Model A".into(),
                    token_ref: "tok-model-a".into(),
                    refresh_ref: "ref-a".into(),
                    enabled: true,
                    expires_at: None,
                    upstream_account_id: None,
                    upstream_base: Some("https://relay-a.example/v1".into()),
                    origin: "imported".into(),
                    last_error: String::new(),
                    models: vec!["model-a".into()],
                    models_checked_at: Some(crate::state::now()),
                    discovery_error: String::new(),
                },
                crate::accounts::Account {
                    id: "acct-b".into(),
                    provider: "custom".into(),
                    label: "Only Model B".into(),
                    token_ref: "tok-model-b".into(),
                    refresh_ref: "ref-b".into(),
                    enabled: true,
                    expires_at: None,
                    upstream_account_id: None,
                    upstream_base: Some("https://relay-b.example/v1".into()),
                    origin: "imported".into(),
                    last_error: String::new(),
                    models: vec!["model-b".into()],
                    models_checked_at: Some(crate::state::now()),
                    discovery_error: String::new(),
                },
            ];
            app.save_accounts(accounts).await.unwrap();

            let local_tokens = crate::accounts::Tokens {
                pool: app.local_pool.clone(),
                gateway: false,
            };
            // Must pick acct-b for model-b (never acct-disabled or acct-a).
            let leased_b = local_tokens.acquire("custom", "model-b").unwrap();
            assert_eq!(leased_b.account_id, "acct-b");
            // Must pick acct-a for model-a.
            let leased_a = local_tokens.acquire("custom", "model-a").unwrap();
            assert_eq!(leased_a.account_id, "acct-a");
            // Unknown model-c must NOT lease any checked account.
            assert!(local_tokens.acquire("custom", "model-c").is_none());

            // Disabling acct-a removes model-a from local_models() and prevents leasing!
            app.set_account_enabled("custom", "acct-a", false).await.unwrap();
            assert!(local_tokens.acquire("custom", "model-a").is_none());
            let local_models = app.local_models().await;
            assert!(!local_models.contains(&"model-a".to_owned()));
            assert!(local_models.contains(&"model-b".to_owned()));
        });
    });
}

#[test]
fn sanitize_and_save_config_preserve_temporarily_paused_official_offers_and_keep_local_aliases() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("transient-vs-policy-sanitize", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let now_ts = crate::state::now();
            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "openai-paused",
                        "label": "OpenAI Paused",
                        "base": "https://api.openai.com/v1/",
                        "protocol": "responses",
                        "models": ["gpt-4o"],
                        "key": "sk-openai",
                        "enabled": false
                    },
                    {
                        "id": "codex-local",
                        "label": "Codex Local",
                        "base": "https://chatgpt.com/backend-api/codex/",
                        "protocol": "responses",
                        "models": ["gpt-5.4"],
                        "key": "tok-codex",
                        "oauth": {"refresh": "ref", "expires": now_ts + 3600, "account": "acct"},
                        "enabled": true
                    },
                    {
                        "id": "openai-live",
                        "label": "OpenAI Live",
                        "base": "https://api.openai.com/v1/",
                        "protocol": "responses",
                        "models": ["gpt-4.1"],
                        "key": "sk-openai-live",
                        "enabled": true
                    }
                ])
                .to_string(),
            )
            .unwrap();
            let conns = crate::connections::saved().unwrap();
            let id_of = |cid: &str| conns.iter().find(|c| c.id == cid).unwrap().model_id(0);
            let paused_up = id_of("openai-paused");
            let codex_up = id_of("codex-local");
            let live_up = id_of("openai-live");

            // Seed offers directly in SQLite before opening App to exercise startup sanitization.
            let app0 = App::open_for_mode(false).await.unwrap();
            let seeded = Config {
                paused: false,
                offers: vec![
                    Offer {
                        model: "gpt-4o".into(),
                        provider: "custom".into(),
                        upstream_model: paused_up.clone(),
                        input_price_per_m: "2.5".into(),
                        output_price_per_m: "10".into(),
                        enabled: true,
                        wire: "responses".into(),
                        use_platform_bid: true,
                        source_kind: "openai_api".into(),
                    },
                    Offer {
                        model: "my-codex-alias".into(),
                        provider: "codex".into(),
                        upstream_model: codex_up.clone(),
                        input_price_per_m: "1".into(),
                        output_price_per_m: "2".into(),
                        enabled: true,
                        wire: "responses".into(),
                        use_platform_bid: true,
                        source_kind: "oauth_codex".into(),
                    },
                    Offer {
                        model: "bad-wire-offer".into(),
                        provider: "custom".into(),
                        upstream_model: live_up.clone(),
                        input_price_per_m: "2".into(),
                        output_price_per_m: "8".into(),
                        enabled: true,
                        wire: "messages".into(),
                        use_platform_bid: true,
                        source_kind: "openai_api".into(),
                    },
                ],
                ..Config::default()
            };
            app0.store
                .set_setting("node.config", &serde_json::to_string(&seeded).unwrap())
                .await
                .unwrap();
            drop(app0);

            let app = App::open_for_mode(false).await.unwrap();
            let offers = app.config.read().await.offers.clone();
            assert!(
                offers.iter().find(|o| o.model == "gpt-4o").unwrap().enabled,
                "temporarily disabled official connection offer must be preserved on startup"
            );
            assert!(
                !offers.iter().find(|o| o.model == "my-codex-alias").unwrap().enabled,
                "policy-ineligible OAuth offer must be disabled on startup"
            );
            assert!(
                !offers.iter().find(|o| o.model == "bad-wire-offer").unwrap().enabled,
                "wire-mismatched offer must be disabled on startup"
            );

            // Local catalog STILL exposes my-codex-alias even though market selling is disabled!
            let (local_models, _) = app.local_catalog().await;
            assert!(local_models.contains(&"my-codex-alias".to_owned()));
            // Market available_models excludes paused connection, OAuth, and bad-wire offers!
            assert!(app.available_models().await.is_empty());

            // Calling POST /api/config preserves the transiently paused official offer!
            let router = crate::control::router(app.clone());
            let mut updated_cfg = app.config.read().await.clone();
            updated_cfg.concurrency = 4;
            let resp = router
                .oneshot(
                    Request::post("/api/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(serde_json::to_string(&updated_cfg).unwrap()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            assert!(
                app.config
                    .read()
                    .await
                    .offers
                    .iter()
                    .find(|o| o.model == "gpt-4o")
                    .unwrap()
                    .enabled,
                "save_config must NOT wipe transiently unavailable official API offer"
            );
        });
    });
}

#[test]
fn connection_disable_delete_retry_disable_quote_and_submit_validation_and_toctou() {
    use axum::{
        body::{to_bytes, Body},
        http::{Request, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use serde_json::Value;
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("conn-disable-retry-toctou", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let fail_disable = Arc::new(AtomicBool::new(true));
            let disabled_calls = Arc::new(tokio::sync::Mutex::new(Vec::<String>::new()));
            let existing_quotes = Arc::new(tokio::sync::Mutex::new(Vec::<Value>::new()));
            let submitted_quotes = Arc::new(tokio::sync::Mutex::new(Vec::<Value>::new()));

            let fail_srv = Arc::clone(&fail_disable);
            let dis_srv = Arc::clone(&disabled_calls);
            let ex_srv = Arc::clone(&existing_quotes);
            let sub_srv = Arc::clone(&submitted_quotes);

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let mock_origin = format!("http://{}", listener.local_addr().unwrap());
            let mock_router = Router::new()
                .route(
                    "/market/api/node/account",
                    get(move || {
                        let ex = Arc::clone(&ex_srv);
                        async move { Json(json!({"quotes": *ex.lock().await})) }
                    }),
                )
                .route(
                    "/market/api/node/quotes",
                    post(move |Json(body): Json<Value>| {
                        let sub = Arc::clone(&sub_srv);
                        async move {
                            sub.lock().await.push(body.clone());
                            Json(json!({"id":"q1","model":body["model"],"approved":false,"enabled":true,"use_platform_bid":body["use_platform_bid"]}))
                        }
                    }),
                )
                .route(
                    "/market/api/node/quotes/disable",
                    post(move |Json(body): Json<Value>| {
                        let fail = Arc::clone(&fail_srv);
                        let dis = Arc::clone(&dis_srv);
                        async move {
                            if fail.load(Ordering::SeqCst) {
                                return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error":"transient"})));
                            }
                            if let Some(m) = body["model"].as_str() {
                                dis.lock().await.push(m.to_owned());
                            }
                            (StatusCode::OK, Json(json!({"ok": true})))
                        }
                    }),
                );
            let server = tokio::spawn(async move { axum::serve(listener, mock_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            let signer = SigningKey::generate(&mut rand::rngs::OsRng);
            *app.binding.write().await = Some(Binding {
                gateway_url: mock_origin.clone(),
                node_id: "node-hardening".into(),
                node_secret: "sec-hardening".into(),
                gateway_public_key: B64.encode(signer.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });

            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "openai-a",
                        "label": "OpenAI A",
                        "base": "https://api.openai.com/v1/",
                        "protocol": "responses",
                        "models": ["gpt-4o"],
                        "key": "sk-a",
                        "enabled": true
                    },
                    {
                        "id": "openai-b",
                        "label": "OpenAI B",
                        "base": "https://api.openai.com/v1/",
                        "protocol": "responses",
                        "models": ["gpt-4.1"],
                        "key": "sk-b",
                        "enabled": true
                    }
                ])
                .to_string(),
            )
            .unwrap();
            let conns = crate::connections::saved().unwrap();
            let up_a = conns.iter().find(|c| c.id == "openai-a").unwrap().model_id(0);
            let up_b = conns.iter().find(|c| c.id == "openai-b").unwrap().model_id(0);

            app.save_config(Config {
                paused: false,
                offers: vec![
                    Offer {
                        model: "gpt-4o".into(),
                        provider: "custom".into(),
                        upstream_model: up_a.clone(),
                        input_price_per_m: "2.5".into(),
                        output_price_per_m: "10".into(),
                        enabled: true,
                        wire: "responses".into(),
                        use_platform_bid: true,
                        source_kind: "openai_api".into(),
                    },
                    Offer {
                        model: "gpt-4o-alias".into(),
                        provider: "custom".into(),
                        upstream_model: up_a.clone(),
                        input_price_per_m: "2.5".into(),
                        output_price_per_m: "10".into(),
                        enabled: false,
                        wire: "responses".into(),
                        use_platform_bid: true,
                        source_kind: "openai_api".into(),
                    },
                    Offer {
                        model: "gpt-4.1".into(),
                        provider: "custom".into(),
                        upstream_model: up_b.clone(),
                        input_price_per_m: "2".into(),
                        output_price_per_m: "8".into(),
                        enabled: true,
                        wire: "responses".into(),
                        use_platform_bid: true,
                        source_kind: "openai_api".into(),
                    },
                ],
                ..Config::default()
            })
            .await
            .unwrap();

            let router = crate::control::router(app.clone());

            // 1. Non-array selection["models"] returns 400!
            let bad_sel = router
                .clone()
                .oneshot(
                    Request::post("/api/quotes/submit")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"models": "gpt-4o"}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad_sel.status(), StatusCode::BAD_REQUEST);

            // 2. Pending platform-bid quote deduplicates on retry (skipped == 1, blocked == []).
            existing_quotes.lock().await.push(json!({
                "node_id": "node-hardening",
                "model": "gpt-4o",
                "provider": "custom",
                "upstream_model": up_a,
                "wire": "responses",
                "currency": "USD",
                "enabled": true,
                "approved": false,
                "use_platform_bid": true,
                "source_kind": "openai_api"
            }));
            let dedup_pending = router
                .clone()
                .oneshot(
                    Request::post("/api/quotes/submit")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"models": ["gpt-4o"], "use_platform_bid": true}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(dedup_pending.status(), StatusCode::OK);
            let dedup_body: Value =
                serde_json::from_slice(&to_bytes(dedup_pending.into_body(), 8192).await.unwrap()).unwrap();
            assert_eq!(dedup_body["skipped"], 1);
            assert_eq!(dedup_body["blocked"], json!([]));
            assert_eq!(submitted_quotes.lock().await.len(), 0);

            // 3. runner::execute_for_public_model TOCTOU: gpt-4o-alias is disabled while gpt-4o (same upstream) is enabled -> rejected!
            let exp = crate::state::now() + 120;
            let req_payload = json!({
                "id": "toctou-1",
                "task_id": "toctou-1",
                "quota_sig": "",
                "model": up_a,
                "exp": exp,
                "budget_tokens": 64,
                "stream": false,
                "upstream": {
                    "provider": "custom",
                    "method": "POST",
                    "url": "https://api.openai.com/v1/responses",
                    "headers": {"content-type": "application/json"},
                    "body_b64": B64.encode("{}")
                }
            });
            let payload: asale_client_core::protocol::HttpRequestPayload =
                serde_json::from_value(req_payload).unwrap();
            let verifier = asale_client_core::security::QuotaVerifier::from_pubkey_b64(
                &B64.encode(signer.verifying_key().to_bytes()),
            )
            .unwrap();
            let (tx, mut rx) = tokio::sync::mpsc::channel(4);
            let (_cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
            crate::runner::execute_for_public_model(
                app.clone(),
                payload,
                verifier,
                tx,
                cancel_rx,
                true,
                None,
                Some("gpt-4o-alias".into()),
            )
            .await;
            let ev = rx.recv().await.expect("expected JOB_REJECTED for disabled public offer alias");
            assert_eq!(ev.msg_type, "error");
            assert_eq!(ev.payload["code"], "JOB_REJECTED");

            // 4. Removing connection openai-b disables gpt-4.1, queues failed disable_quote, and retries cleanly!
            let remove_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/connections/openai-b/remove")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(remove_resp.status(), StatusCode::OK);
            assert!(
                !app.config
                    .read()
                    .await
                    .offers
                    .iter()
                    .find(|o| o.model == "gpt-4.1")
                    .unwrap()
                    .enabled
            );
            assert!(app.has_pending_quote_disables());
            assert!(disabled_calls.lock().await.is_empty());

            // CAT recovers -> flush_pending_quote_disables delivers disable_quote and clears queue!
            fail_disable.store(false, Ordering::SeqCst);
            app.flush_pending_quote_disables().await;
            assert!(!app.has_pending_quote_disables());
            assert_eq!(*disabled_calls.lock().await, vec!["gpt-4.1".to_owned()]);

            server.abort();
        });
    });
}

#[test]
fn cat_platform_discovery_readonly_test_all_four_wires_and_unique_pins() {
    use axum::{
        body::{to_bytes, Body},
        http::{HeaderMap, Request, StatusCode, Uri},
        response::IntoResponse,
        routing::{get, post},
        Json, Router,
    };
    use serde_json::Value;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("cat-platform-m1-all-wires", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let inference_hits = Arc::new(AtomicUsize::new(0));
            let received_auth = Arc::new(tokio::sync::Mutex::new(Vec::<(String, String, Option<String>)>::new()));
            let regions_auth = Arc::new(tokio::sync::Mutex::new(Vec::<String>::new()));

            let inf_h1 = Arc::clone(&inference_hits);
            let inf_h2 = Arc::clone(&inference_hits);
            let inf_h3 = Arc::clone(&inference_hits);
            let inf_h4 = Arc::clone(&inference_hits);
            let ra1 = Arc::clone(&received_auth);
            let ra2 = Arc::clone(&received_auth);
            let ra3 = Arc::clone(&received_auth);
            let ra4 = Arc::clone(&received_auth);
            let reg_a = Arc::clone(&regions_auth);

            let cat_router = Router::new()
                .route(
                    "/market/api/buyer/models",
                    get(|headers: HeaderMap| async move {
                        let auth = headers
                            .get("authorization")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        if auth != "Bearer sk-cat-override-secret-9988"
                            && auth != "Bearer sk-cat-global-secret-1122"
                        {
                            return StatusCode::UNAUTHORIZED.into_response();
                        }
                        Json(json!({
                            "currency": "USDT",
                            "allow_paid_fallback": false,
                            "self_free": [
                                {
                                    "id": "my/gpt-5.4",
                                    "canonical_model": "gpt-5.4",
                                    "lane": "self_free",
                                    "wires": ["responses"],
                                    "online": true,
                                    "paused": false
                                },
                                {
                                    "id": "my/gemini-2.5-pro",
                                    "canonical_model": "gemini-2.5-pro",
                                    "lane": "self_free",
                                    "wires": ["gemini"],
                                    "online": true,
                                    "paused": false
                                },
                                {
                                    "id": "my/paused-model",
                                    "canonical_model": "paused-model",
                                    "lane": "self_free",
                                    "wires": ["chat_completions"],
                                    "online": true,
                                    "paused": true
                                }
                            ],
                            "market_paid": [
                                {
                                    "id": "gpt-5.4",
                                    "canonical_model": "gpt-5.4",
                                    "lane": "market_paid",
                                    "wires": ["chat_completions"],
                                    "online": true,
                                    "paused": false,
                                    "input_price_per_m": 1.5,
                                    "output_price_per_m": 6.0
                                },
                                {
                                    "id": "claude-sonnet-4",
                                    "canonical_model": "claude-sonnet-4",
                                    "lane": "market_paid",
                                    "wires": ["messages"],
                                    "online": true,
                                    "paused": false,
                                    "input_price_per_m": 3.0,
                                    "output_price_per_m": 15.0
                                }
                            ]
                        }))
                        .into_response()
                    }),
                )
                .route(
                    "/v1/responses",
                    post(move |headers: HeaderMap, Json(body): Json<Value>| {
                        let inf = Arc::clone(&inf_h1);
                        let ra = Arc::clone(&ra1);
                        async move {
                            inf.fetch_add(1, Ordering::SeqCst);
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            ra.lock().await.push(("/v1/responses".into(), auth, body["model"].as_str().map(str::to_owned)));
                            Json(json!({
                                "id": "resp_cat_1",
                                "output_text": "ok-responses",
                                "usage": {"input_tokens": 11, "output_tokens": 7}
                            }))
                        }
                    }),
                )
                .route(
                    "/v1/chat/completions",
                    post(move |headers: HeaderMap, Json(body): Json<Value>| {
                        let inf = Arc::clone(&inf_h2);
                        let ra = Arc::clone(&ra2);
                        async move {
                            inf.fetch_add(1, Ordering::SeqCst);
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            ra.lock().await.push(("/v1/chat/completions".into(), auth, body["model"].as_str().map(str::to_owned)));
                            Json(json!({
                                "id": "chat_cat_1",
                                "choices": [{"message": {"content": "ok-chat"}}],
                                "usage": {"prompt_tokens": 13, "completion_tokens": 5}
                            }))
                        }
                    }),
                )
                .route(
                    "/v1/messages",
                    post(move |headers: HeaderMap, Json(body): Json<Value>| {
                        let inf = Arc::clone(&inf_h3);
                        let ra = Arc::clone(&ra3);
                        async move {
                            inf.fetch_add(1, Ordering::SeqCst);
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            ra.lock().await.push(("/v1/messages".into(), auth, body["model"].as_str().map(str::to_owned)));
                            Json(json!({
                                "id": "msg_cat_1",
                                "content": [{"type": "text", "text": "ok-messages"}],
                                "usage": {"input_tokens": 17, "output_tokens": 9}
                            }))
                        }
                    }),
                )
                .route(
                    "/v1beta/models/*rest",
                    post(move |uri: Uri, headers: HeaderMap| {
                        let inf = Arc::clone(&inf_h4);
                        let ra = Arc::clone(&ra4);
                        async move {
                            inf.fetch_add(1, Ordering::SeqCst);
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            // Inbound local ?key= must be stripped!
                            assert!(
                                !uri.query().unwrap_or("").contains("key="),
                                "inbound query key leaked to CAT gateway: {uri}"
                            );
                            ra.lock().await.push((uri.to_string(), auth, None));
                            Json(json!({
                                "candidates": [{"content": {"parts": [{"text": "ok-gemini"}]}}],
                                "usageMetadata": {"promptTokenCount": 19, "candidatesTokenCount": 4}
                            }))
                        }
                    }),
                )
                .route(
                    "/market/api/relay/regions",
                    get(move |headers: HeaderMap| {
                        let reg_a = Arc::clone(&reg_a);
                        async move {
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            reg_a.lock().await.push(auth);
                            Json(json!({"enabled": true, "default_region": "kr", "regions": []}))
                        }
                    }),
                );

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let cat_origin = format!("http://{}", listener.local_addr().unwrap());
            let cat_server = tokio::spawn(async move { axum::serve(listener, cat_router).await.unwrap() });

            // Secondary mock older CAT gateway returning 404 on /market/api/buyer/models -> fallback /v1/models
            let legacy_router = Router::new()
                .route("/market/api/buyer/models", get(|| async { StatusCode::NOT_FOUND }))
                .route(
                    "/v1/models",
                    get(|| async {
                        Json(json!({
                            "data": [
                                {"id": "legacy-paid-model"},
                                {"id": "my/self-fallback-model", "wires": ["responses", "chat_completions"]}
                            ]
                        }))
                    }),
                );
            let legacy_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let legacy_origin = format!("http://{}", legacy_listener.local_addr().unwrap());
            let legacy_server = tokio::spawn(async move { axum::serve(legacy_listener, legacy_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            let router = crate::control::router(app.clone());

            // Configure global CAT gateway to a DIFFERENT origin + set global key + binding node_secret
            {
                let mut cfg = app.config.read().await.clone();
                cfg.cat_relay.gateway_url = legacy_origin.clone();
                app.save_config(cfg).await.unwrap();
            }
            crate::keychain::set(
                crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF,
                "sk-cat-global-secret-1122",
            )
            .unwrap();
            let key = SigningKey::generate(&mut rand::rngs::OsRng);
            *app.binding.write().await = Some(Binding {
                gateway_url: cat_origin.clone(),
                node_id: "node-cat-test".into(),
                node_secret: "secret-node-should-never-be-buyer-key".into(),
                gateway_public_key: B64.encode(key.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });

            // 1. Origin-binding on cat_relay_regions: requesting `cat_origin` != `legacy_origin` must NOT send global key!
            let reg_resp = router
                .clone()
                .oneshot(
                    Request::get(format!("/api/cat-relay/regions?gateway_url={cat_origin}"))
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(reg_resp.status(), StatusCode::OK);
            assert!(
                !regions_auth
                    .lock()
                    .await
                    .iter()
                    .any(|a| a.contains("sk-cat-global-secret-1122")),
                "cat_relay_regions must NEVER send global key to a different gateway origin"
            );

            // 2. Global key mode on mismatched origin MUST fail closed (never fall back to binding.node_secret)!
            let mismatched_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/connections")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "label": "CAT Mismatch",
                                "base": cat_origin,
                                "protocol": "cat_platform",
                                "cat_key_mode": "global"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(mismatched_resp.status(), StatusCode::BAD_REQUEST);

            // 3. Create CatPlatform connection with Override key -> saved in cat_platform_key.<id>, NEVER plaintext!
            let create_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/connections")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "label": "CAT Platform",
                                "base": cat_origin,
                                "protocol": "cat_platform",
                                "cat_key_mode": "override",
                                "key": "sk-cat-override-secret-9988"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(create_resp.status(), StatusCode::OK);
            let create_body = to_bytes(create_resp.into_body(), 65536).await.unwrap();
            let create_str = String::from_utf8_lossy(&create_body);
            assert!(
                !create_str.contains("sk-cat-override-secret-9988"),
                "plaintext CAT key must NEVER appear in CRUD response"
            );
            let created: Value = serde_json::from_slice(&create_body).unwrap();
            let conn_id = created["id"].as_str().unwrap().to_owned();
            assert_eq!(created["has_cat_key"], true);
            assert!(created["cat_key_masked"].as_str().unwrap().contains("9988"));
            let saved_conn = crate::connections::find_by_id(&conn_id).unwrap();
            assert!(saved_conn.key.is_empty(), "Connection.key must stay empty for CatPlatform");
            assert_eq!(
                crate::keychain::get(&crate::connections::cat_platform_key_ref(&conn_id)).unwrap().as_deref(),
                Some("sk-cat-override-secret-9988")
            );

            // Verify CAT's real nested schema parsing: self_free (my/...), market_paid (float prices -> micros, top currency), paused -> !available!
            let models_arr = created["models"].as_array().unwrap();
            assert_eq!(models_arr.len(), 5);
            let pin_self_resp = models_arr[0]["id"].as_str().unwrap().to_owned();
            assert_eq!(models_arr[0]["route_id"], "self_free:my/gpt-5.4:responses");
            assert_eq!(models_arr[0]["invoke_model"], "my/gpt-5.4");
            assert_eq!(models_arr[0]["name"], "gpt-5.4");
            assert_eq!(models_arr[0]["source"], "self_free");
            assert_eq!(models_arr[0]["currency"], "USDT");
            let pin_self_gem = models_arr[1]["id"].as_str().unwrap().to_owned();
            assert_eq!(models_arr[1]["invoke_model"], "my/gemini-2.5-pro");
            assert_eq!(models_arr[2]["name"], "paused-model");
            assert_eq!(models_arr[2]["available"], false, "paused CAT self_free row must have available=false");
            let pin_paid_chat = models_arr[3]["id"].as_str().unwrap().to_owned();
            assert_eq!(models_arr[3]["ask_input_micros_per_m"], 1_500_000);
            assert_eq!(models_arr[3]["ask_output_micros_per_m"], 6_000_000);
            assert_eq!(models_arr[3]["currency"], "USDT");
            let pin_paid_msg = models_arr[4]["id"].as_str().unwrap().to_owned();
            assert_ne!(pin_self_resp, pin_paid_chat, "same-named self_free vs market_paid must have distinct pin IDs");

            // Verify CAT Gemini pin metadata does NOT advertise unsupported countTokens & rejects countTokens!
            let gem_meta = router
                .clone()
                .oneshot(
                    Request::get(format!("/v1beta/models/{pin_self_gem}"))
                        .header("x-goog-api-key", &app.api_token)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(gem_meta.status(), StatusCode::OK);
            let gem_meta_json: Value =
                serde_json::from_slice(&to_bytes(gem_meta.into_body(), 16384).await.unwrap())
                    .unwrap();
            let methods = gem_meta_json["supportedGenerationMethods"].as_array().unwrap();
            assert!(
                !methods.iter().any(|m| m.as_str() == Some("countTokens")),
                "CAT Gemini pin must NOT advertise unsupported countTokens"
            );
            let count_rej = router
                .clone()
                .oneshot(
                    Request::post(format!("/v1beta/models/{pin_self_gem}:countTokens"))
                        .header("x-goog-api-key", &app.api_token)
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"contents": []}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(count_rej.status(), StatusCode::NOT_FOUND);

            // Verify /api/status never leaks plaintext CAT key!
            let status_resp = router
                .clone()
                .oneshot(
                    Request::get("/api/status")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            let status_bytes = to_bytes(status_resp.into_body(), 1 << 20).await.unwrap();
            let status_text = String::from_utf8_lossy(&status_bytes);
            assert!(!status_text.contains("sk-cat-override-secret-9988"));
            assert!(!status_text.contains("sk-cat-global-secret-1122"));

            // 4. Read-only test_connection MUST perform 0 inference requests!
            let test_resp = router
                .clone()
                .oneshot(
                    Request::post(format!("/api/connections/{conn_id}/test"))
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from("{}"))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(test_resp.status(), StatusCode::OK);
            let test_json: Value =
                serde_json::from_slice(&to_bytes(test_resp.into_body(), 16384).await.unwrap())
                    .unwrap();
            assert_eq!(test_json["ok"], true);
            assert_eq!(test_json["status"], "healthy");
            assert_eq!(
                inference_hits.load(Ordering::SeqCst),
                0,
                "CatPlatform test_connection must be strictly read-only (0 inference requests)"
            );

            // 5. Wire mismatch rejected (400)!
            let wrong_wire = router
                .clone()
                .oneshot(
                    Request::post("/v1/chat/completions")
                        .header("authorization", format!("Bearer {}", app.api_token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"model": pin_self_resp, "messages": [{"role": "user", "content": "hi"}]}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(wrong_wire.status(), StatusCode::BAD_REQUEST);
            assert_eq!(inference_hits.load(Ordering::SeqCst), 0);

            // 6. Dispatch all 4 wires & verify invoke_model, auth isolation, percent-encoding, and UseKind!
            let r1 = router
                .clone()
                .oneshot(
                    Request::post("/v1/responses")
                        .header("authorization", format!("Bearer {}", app.api_token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"model": pin_self_resp, "input": "hi"}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r1.status(), StatusCode::OK);
            let _ = to_bytes(r1.into_body(), 8192).await.unwrap();

            let r2 = router
                .clone()
                .oneshot(
                    Request::post("/v1/chat/completions")
                        .header("authorization", format!("Bearer {}", app.api_token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"model": pin_paid_chat, "messages": [{"role": "user", "content": "hi"}]}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r2.status(), StatusCode::OK);
            let _ = to_bytes(r2.into_body(), 8192).await.unwrap();

            let r3 = router
                .clone()
                .oneshot(
                    Request::post("/v1/messages")
                        .header("x-api-key", &app.api_token)
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"model": pin_paid_msg, "max_tokens": 32, "messages": [{"role": "user", "content": "hi"}]}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r3.status(), StatusCode::OK);
            let _ = to_bytes(r3.into_body(), 8192).await.unwrap();

            let r4 = router
                .clone()
                .oneshot(
                    Request::post(format!(
                        "/v1beta/models/{pin_self_gem}:generateContent?key={}",
                        app.api_token
                    ))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]}).to_string(),
                    ))
                    .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r4.status(), StatusCode::OK);
            let _ = to_bytes(r4.into_body(), 8192).await.unwrap();

            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            assert_eq!(inference_hits.load(Ordering::SeqCst), 4);

            let sent = received_auth.lock().await.clone();
            assert_eq!(sent[0], ("/v1/responses".into(), "Bearer sk-cat-override-secret-9988".into(), Some("my/gpt-5.4".into())));
            assert_eq!(sent[1], ("/v1/chat/completions".into(), "Bearer sk-cat-override-secret-9988".into(), Some("gpt-5.4".into())));
            assert_eq!(sent[2], ("/v1/messages".into(), "Bearer sk-cat-override-secret-9988".into(), Some("claude-sonnet-4".into())));
            assert_eq!(
                sent[3].0,
                "/v1beta/models/my/gemini-2.5-pro:generateContent",
                "Gemini my/ namespace prefix must stay literal while canonical segment is encoded"
            );
            assert_eq!(sent[3].1, "Bearer sk-cat-override-secret-9988");

            // Check recorded UseKind values: 2 CatBuyerSelfFree + 2 CatBuyerMarketPaid, 0 daily_market_tokens!
            let records = app.records.lock().unwrap().clone();
            let self_free_count = records
                .iter()
                .filter(|r| r.use_kind == Some(crate::state::UseKind::CatBuyerSelfFree))
                .count();
            let market_paid_count = records
                .iter()
                .filter(|r| r.use_kind == Some(crate::state::UseKind::CatBuyerMarketPaid))
                .count();
            assert_eq!(self_free_count, 2);
            assert_eq!(market_paid_count, 2);
            assert_eq!(app.today_market_tokens(), 0);

            // 7. Older CAT gateway 404 -> graceful /v1/models fallback tagged as MarketPaid (using Global key on matching origin!)
            let legacy_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/connections")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "label": "CAT Legacy",
                                "base": legacy_origin,
                                "protocol": "cat_platform",
                                "cat_key_mode": "global"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(legacy_resp.status(), StatusCode::OK);
            let legacy_json: Value =
                serde_json::from_slice(&to_bytes(legacy_resp.into_body(), 16384).await.unwrap())
                    .unwrap();
            assert_eq!(legacy_json["models"][0]["name"], "legacy-paid-model");
            assert_eq!(legacy_json["models"][0]["source"], "market_paid");
            assert_eq!(legacy_json["models"][1]["invoke_model"], "my/self-fallback-model");
            assert_eq!(legacy_json["models"][1]["source"], "self_free", "my/ in /v1/models fallback must be tagged self_free");
            assert_eq!(legacy_json["models"][1]["wire"], "responses");
            assert_eq!(legacy_json["models"][2]["invoke_model"], "my/self-fallback-model");
            assert_eq!(legacy_json["models"][2]["source"], "self_free");
            assert_eq!(legacy_json["models"][2]["wire"], "chat_completions");

            // 8. Removing Override CatPlatform connection deletes cat_platform_key.<id> from keychain!
            let rm_resp = router
                .clone()
                .oneshot(
                    Request::post(format!("/api/connections/{conn_id}/remove"))
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(rm_resp.status(), StatusCode::OK);
            assert_eq!(
                crate::keychain::get(&crate::connections::cat_platform_key_ref(&conn_id)).unwrap(),
                None
            );

            cat_server.abort();
            legacy_server.abort();
        });
    });
}

#[test]
fn cat_platform_strict_zero_surprise_local_isolation() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("cat-platform-zero-surprise", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let cat_hits = Arc::new(AtomicUsize::new(0));
            let local_hits = Arc::new(AtomicUsize::new(0));
            let cat_h1 = Arc::clone(&cat_hits);
            let cat_h2 = Arc::clone(&cat_hits);
            let loc_h1 = Arc::clone(&local_hits);
            let loc_h2 = Arc::clone(&local_hits);

            let cat_router = Router::new()
                .route(
                    "/market/api/buyer/models",
                    get(|| async {
                        Json(json!({
                            "models": [
                                {"route_id": "paid:gpt-5.4", "model": "gpt-5.4", "invoke_model": "gpt-5.4", "wire": "responses", "source": "market_paid"},
                                {"route_id": "paid:gemini-2.5-pro", "model": "gemini-2.5-pro", "invoke_model": "gemini-2.5-pro", "wire": "gemini", "source": "market_paid"}
                            ]
                        }))
                    }),
                )
                .route(
                    "/v1/responses",
                    post(move || {
                        let c = Arc::clone(&cat_h1);
                        async move {
                            c.fetch_add(1, Ordering::SeqCst);
                            Json(json!({"id": "should-never-be-called"}))
                        }
                    }),
                )
                .route(
                    "/v1beta/models/*rest",
                    post(move || {
                        let c = Arc::clone(&cat_h2);
                        async move {
                            c.fetch_add(1, Ordering::SeqCst);
                            Json(json!({"candidates": []}))
                        }
                    }),
                );
            let cat_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let cat_origin = format!("http://{}", cat_listener.local_addr().unwrap());
            let cat_srv = tokio::spawn(async move { axum::serve(cat_listener, cat_router).await.unwrap() });

            let local_router = Router::new()
                .route("/v1/models", get(|| async { Json(json!({"data": [{"id": "gpt-5.4"}]})) }))
                .route(
                    "/v1/responses",
                    post(move || {
                        let l = Arc::clone(&loc_h1);
                        async move {
                            l.fetch_add(1, Ordering::SeqCst);
                            (StatusCode::TOO_MANY_REQUESTS, Json(json!({"error": "local 429"})))
                        }
                    }),
                )
                .route(
                    "/v1beta/models",
                    get(|| async { Json(json!({"models": [{"name": "models/gemini-2.5-pro"}]})) }),
                )
                .route(
                    "/v1beta/models/*rest",
                    post(move || {
                        let l = Arc::clone(&loc_h2);
                        async move {
                            l.fetch_add(1, Ordering::SeqCst);
                            (StatusCode::TOO_MANY_REQUESTS, Json(json!({"error": {"message": "local gemini 429"}})))
                        }
                    }),
                );
            let local_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let local_origin = format!("http://{}", local_listener.local_addr().unwrap());
            let local_srv = tokio::spawn(async move { axum::serve(local_listener, local_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            let router = crate::control::router(app.clone());

            // Add CatPlatform connection ONLY first: bare names MUST NOT alias to CatPlatform!
            let add_cat = router
                .clone()
                .oneshot(
                    Request::post("/api/connections")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "label": "CAT Paid",
                                "base": cat_origin,
                                "protocol": "cat_platform",
                                "cat_key_mode": "override",
                                "key": "sk-cat-paid-key"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(add_cat.status(), StatusCode::OK);

            let (models_only_cat, aliases_only_cat) = app.local_catalog().await;
            assert_eq!(models_only_cat.len(), 2, "pinned CAT IDs appear in local_catalog");
            assert!(
                !aliases_only_cat.contains_key("gpt-5.4") && !aliases_only_cat.contains_key("gemini-2.5-pro"),
                "CatPlatform must NEVER register bare-name aliases"
            );

            // Add local free Responses + Gemini connections returning 429
            for body in [
                json!({"label": "Local Free OpenAI", "base": local_origin, "protocol": "responses", "key": "sk-loc"}),
                json!({"label": "Local Free Gemini", "base": local_origin, "protocol": "gemini_api_key", "key": "gem-loc"}),
            ] {
                let r = router
                    .clone()
                    .oneshot(
                        Request::post("/api/connections")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(body.to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(r.status(), StatusCode::OK);
            }

            // Bare & pooled OpenAI Responses calls fail on local 429 -> ZERO spillover to CAT!
            for model in ["gpt-5.4", "pool/gpt-5.4"] {
                let r = router
                    .clone()
                    .oneshot(
                        Request::post("/v1/responses")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"model": model, "input": "ping"}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(r.status(), StatusCode::TOO_MANY_REQUESTS);
            }

            // Bare & pooled Gemini calls fail on local 429 -> ZERO spillover to CAT!
            for path in [
                "/v1beta/models/gemini-2.5-pro:generateContent",
                "/v1beta/models/pool/gemini-2.5-pro:generateContent",
            ] {
                let r = router
                    .clone()
                    .oneshot(
                        Request::post(path)
                            .header("x-goog-api-key", &app.api_token)
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({"contents": [{"role": "user", "parts": [{"text": "ping"}]}]}).to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(r.status(), StatusCode::TOO_MANY_REQUESTS);
            }

            assert!(local_hits.load(Ordering::SeqCst) >= 2);
            assert_eq!(
                cat_hits.load(Ordering::SeqCst),
                0,
                "Local 429/exhaustion must NEVER fail over into CatPlatform market_paid!"
            );

            cat_srv.abort();
            local_srv.abort();
        });
    });
}

#[test]
fn cat_platform_and_private_bridge_anti_loop_guardrails() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
        routing::get,
        Json, Router,
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("anti-loop-guardrails", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let mock_router = Router::new()
                .route(
                    "/market/api/buyer/models",
                    get(|| async {
                        Json(json!({"models": [{"route_id": "r1", "model": "gpt-5.4", "invoke_model": "gpt-5.4", "wire": "responses", "source": "market_paid"}]}))
                    }),
                )
                .route("/v1/models", get(|| async { Json(json!({"data": [{"id": "gpt-5.4"}]})) }));
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let mock_origin = format!("http://{}", listener.local_addr().unwrap());
            let srv = tokio::spawn(async move { axum::serve(listener, mock_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            app.set_local_listen_port(19701);
            {
                let mut cfg = app.config.read().await.clone();
                cfg.cat_relay.gateway_url = mock_origin.clone();
                app.save_config(cfg).await.unwrap();
            }
            let router = crate::control::router(app.clone());

            // 1. CatPlatform with CatRelay egress rejected (anti-loop)
            let bad_egress = router
                .clone()
                .oneshot(
                    Request::post("/api/connections")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "label": "CAT Loop",
                                "base": mock_origin,
                                "protocol": "cat_platform",
                                "cat_key_mode": "override",
                                "key": "sk-cat",
                                "network_policy": {"mode": "cat_relay", "gateway_url": mock_origin, "region": "kr", "strict_egress_lock": true}
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad_egress.status(), StatusCode::BAD_REQUEST);

            // 2. MarketSourceKind::CatPlatform ALWAYS rejected from public market (even when oauth_market_allowed == true)
            assert!(crate::connections::MarketSourceKind::CatPlatform
                .check_market_allowed(true)
                .is_err());

            // 3. Persist test connections: CatPlatform, custom-to-CAT-origin, custom-to-own-loopback, valid-custom
            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "cat-conn",
                        "label": "CAT",
                        "base": mock_origin,
                        "protocol": "cat_platform",
                        "models": ["gpt-5.4"],
                        "cat_models": [{"route_id": "r1", "model": "gpt-5.4", "invoke_model": "gpt-5.4", "wire": "responses", "source": "market_paid", "online": true, "available": true, "currency": "USD"}],
                        "key": "",
                        "enabled": true
                    },
                    {
                        "id": "loop-cat-gw",
                        "label": "Custom To CAT",
                        "base": format!("{mock_origin}/v1/"),
                        "protocol": "responses",
                        "models": ["gpt-5.4"],
                        "key": "sk-test",
                        "enabled": true
                    },
                    {
                        "id": "loop-self-port",
                        "label": "Custom To Own Port",
                        "base": "http://127.0.0.1:19701/v1/",
                        "protocol": "responses",
                        "models": ["gpt-5.4"],
                        "key": "sk-test",
                        "enabled": true
                    },
                    {
                        "id": "valid-custom",
                        "label": "Valid Custom",
                        "base": "https://api.example.com/v1/",
                        "protocol": "responses",
                        "models": ["gpt-5.4"],
                        "key": "sk-test",
                        "enabled": true
                    }
                ])
                .to_string(),
            )
            .unwrap();

            // CatPlatform pin rejected from market_source_allowed with PolicyLocalOnly!
            let cat_pin = crate::connections::find_by_id("cat-conn").unwrap().model_id(0);
            let market_err = app
                .market_source_allowed("cat_platform", &cat_pin)
                .await
                .unwrap_err();
            assert!(market_err.is_policy_local_only());

            // Private bridge rejected for CatPlatform, CAT gateway origin, and ModelCat own port!
            for id in ["cat-conn", "loop-cat-gw", "loop-self-port"] {
                let r = router
                    .clone()
                    .oneshot(
                        Request::put(format!("/api/connections/{id}/private-bridge"))
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"enabled": true}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(r.status(), StatusCode::BAD_REQUEST, "expected anti-loop 400 for {id}");
            }

            // Valid custom connection allowed!
            let ok_r = router
                .clone()
                .oneshot(
                    Request::put("/api/connections/valid-custom/private-bridge")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"enabled": true}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(ok_r.status(), StatusCode::OK);
            assert!(crate::connections::find_by_id("valid-custom").unwrap().private_bridge_enabled);

            // Gateway rebind resets private_bridge_enabled = false!
            let key = SigningKey::generate(&mut rand::rngs::OsRng);
            let pub_b64 = B64.encode(key.verifying_key().to_bytes());
            *app.binding.write().await = Some(Binding {
                gateway_url: "http://127.0.0.1:4000".into(),
                node_id: "node-old".into(),
                node_secret: "sec-old".into(),
                gateway_public_key: pub_b64.clone(),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            });
            let rebind_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/bind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": "http://127.0.0.1:4001",
                                "node_id": "node-new",
                                "node_secret": "sec-new",
                                "gateway_public_key": pub_b64,
                                "currency": "USD"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(rebind_resp.status(), StatusCode::OK);
            assert!(
                !crate::connections::find_by_id("valid-custom").unwrap().private_bridge_enabled,
                "gateway rebind must reset private_bridge_enabled to false"
            );

            srv.abort();
        });
    });
}

#[test]
fn private_bridge_signed_private_self_verification_exact_pin_and_spoof_rejection() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
        routing::{post, put},
        Json, Router,
    };
    use serde_json::Value;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("private-bridge-m2-signed", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let hits_a = Arc::new(AtomicUsize::new(0));
            let hits_b = Arc::new(AtomicUsize::new(0));
            let synced_offers = Arc::new(tokio::sync::Mutex::new(Vec::<Value>::new()));

            let ha = Arc::clone(&hits_a);
            let srv_a_router = Router::new().route(
                "/v1/chat/completions",
                post(move |Json(body): Json<Value>| {
                    let ha = Arc::clone(&ha);
                    async move {
                        ha.fetch_add(1, Ordering::SeqCst);
                        assert_eq!(body["model"], "gpt-5.4");
                        Json(json!({
                            "id": "chat-from-a",
                            "choices": [{"message": {"content": "private-a-ok"}}],
                            "usage": {"prompt_tokens": 20, "completion_tokens": 10}
                        }))
                    }
                }),
            );
            let lis_a = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin_a = format!("http://{}", lis_a.local_addr().unwrap());
            let srv_a = tokio::spawn(async move { axum::serve(lis_a, srv_a_router).await.unwrap() });

            let hb = Arc::clone(&hits_b);
            let srv_b_router = Router::new().route(
                "/v1/chat/completions",
                post(move || {
                    let hb = Arc::clone(&hb);
                    async move {
                        hb.fetch_add(1, Ordering::SeqCst);
                        Json(json!({
                            "id": "chat-from-b",
                            "choices": [{"message": {"content": "should-never-hit-b"}}]
                        }))
                    }
                }),
            );
            let lis_b = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin_b = format!("http://{}", lis_b.local_addr().unwrap());
            let srv_b = tokio::spawn(async move { axum::serve(lis_b, srv_b_router).await.unwrap() });

            let sync_log = Arc::clone(&synced_offers);
            let gw_router = Router::new().route(
                "/market/api/node/private-offers",
                put(move |Json(body): Json<Value>| {
                    let sync_log = Arc::clone(&sync_log);
                    async move {
                        sync_log.lock().await.push(body);
                        Json(json!({"ok": true}))
                    }
                }),
            );
            let lis_gw = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let gw_origin = format!("http://{}", lis_gw.local_addr().unwrap());
            let srv_gw = tokio::spawn(async move { axum::serve(lis_gw, gw_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            let key = SigningKey::generate(&mut rand::rngs::OsRng);
            let binding = Binding {
                gateway_url: gw_origin.clone(),
                node_id: "node-priv-1".into(),
                node_secret: "node-sec-1".into(),
                gateway_public_key: B64.encode(key.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            };
            *app.binding.write().await = Some(binding);

            // Public selling is PAUSED and daily market cap is ALREADY EXCEEDED (1 token cap)!
            {
                let mut cfg = app.config.read().await.clone();
                cfg.paused = true;
                cfg.private_bridge_paused = false;
                cfg.quota_guard.enabled = true;
                cfg.quota_guard.daily_max_tokens = 1;
                app.save_config(cfg).await.unwrap();
            }
            app.add_record(crate::state::LocalRecord {
                id: "prev-market-sale".into(),
                model: "gpt-4o".into(),
                status: "ok".into(),
                input_tokens: 5,
                output_tokens: 5,
                at: crate::state::now(),
                gateway: true,
                use_kind: Some(crate::state::UseKind::PublicMarket),
                ..Default::default()
            })
            .await;
            assert!(app.is_daily_market_cap_reached().await);

            // Persist two sibling connections: conn-a & conn-b
            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "conn-a",
                        "label": "Sibling A",
                        "base": format!("{origin_a}/v1/"),
                        "protocol": "chat_completions",
                        "models": ["gpt-5.4"],
                        "key": "sk-a",
                        "enabled": true,
                        "private_bridge_enabled": false
                    },
                    {
                        "id": "conn-b",
                        "label": "Sibling B",
                        "base": format!("{origin_b}/v1/"),
                        "protocol": "chat_completions",
                        "models": ["gpt-5.4"],
                        "key": "sk-b",
                        "enabled": true,
                        "private_bridge_enabled": false
                    }
                ])
                .to_string(),
            )
            .unwrap();

            let router = crate::control::router(app.clone());
            // Enable private bridge on conn-a ONLY
            let toggle = router
                .clone()
                .oneshot(
                    Request::put("/api/connections/conn-a/private-bridge")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"enabled": true}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(toggle.status(), StatusCode::OK);
            tokio::time::sleep(std::time::Duration::from_millis(60)).await;
            {
                let synced = synced_offers.lock().await;
                assert!(
                    !synced.is_empty(),
                    "toggling private-bridge should sync PUT /market/api/node/private-offers"
                );
                let body = synced.last().unwrap().as_object().unwrap();
                assert_eq!(
                    body.len(),
                    1,
                    "PUT /market/api/node/private-offers must contain ONLY top-level 'offers' (CAT DisallowUnknownFields): {body:?}"
                );
                assert!(body.contains_key("offers"));
                assert!(!body.contains_key("private_paused"));
                let offers_arr = body["offers"].as_array().unwrap();
                assert_eq!(offers_arr.len(), 1);
                let offer_obj = offers_arr[0].as_object().unwrap();
                let mut keys: Vec<&str> = offer_obj.keys().map(String::as_str).collect();
                keys.sort_unstable();
                assert_eq!(
                    keys,
                    vec![
                        "connection_ref",
                        "context_window",
                        "max_output_tokens",
                        "model",
                        "paused",
                        "provider",
                        "source_kind",
                        "upstream_model",
                        "wire",
                    ],
                    "PrivateBridgeOffer JSON keys must exactly match CAT DisallowUnknownFields schema"
                );
                assert_eq!(offer_obj["paused"], false);
            }
            // Verify WS heartbeat private_offers key format: Vec<String> "connection_ref|model|wire"
            {
                let cfg = app.config.read().await.clone();
                let list = crate::connections::private_bridge_offers(&app, &cfg).await.unwrap();
                let ws_keys = crate::gateway::format_private_offer_keys(&list);
                assert_eq!(ws_keys, vec!["conn-a|gpt-5.4|chat_completions".to_owned()]);
            }

            let pin_a = crate::connections::find_by_id("conn-a").unwrap().model_id(0);
            let pin_b = crate::connections::find_by_id("conn-b").unwrap().model_id(0);

            let make_private_job_full = |task_id: &str,
                                         model_pin: &str,
                                         node_id: &str,
                                         conn_ref: &str,
                                         wire: &str,
                                         target_upstream: &str,
                                         target_provider: &str,
                                         valid_quota_sig: bool| {
                let exp = crate::state::now() + 120;
                let quota_sig = if valid_quota_sig {
                    B64.encode(
                        key.sign(format!("{task_id}|{model_pin}|256|{exp}").as_bytes())
                            .to_bytes(),
                    )
                } else {
                    "invalid-quota-sig".into()
                };
                let req = json!({
                    "id": task_id,
                    "task_id": task_id,
                    "quota_sig": quota_sig,
                    "model": model_pin,
                    "exp": exp,
                    "budget_tokens": 256,
                    "stream": false,
                    "private_self": true,
                    "private_target": {
                        "node_id": node_id,
                        "owner_user_id": 42,
                        "connection_ref": conn_ref,
                        "offer_id": "po-1",
                        "offer_revision": 1,
                        "wire": wire,
                        "model": "gpt-5.4",
                        "upstream_model": target_upstream,
                        "provider": target_provider,
                        "source_kind": "custom_url"
                    },
                    "upstream": {
                        "provider": "custom",
                        "method": "POST",
                        "url": "https://placeholder.invalid/v1/chat/completions",
                        "headers": {"content-type": "application/json"},
                        "body_b64": B64.encode(json!({"model": "gpt-5.4", "messages": [{"role": "user", "content": "hi"}]}).to_string())
                    }
                });
                let raw = serde_json::to_vec(&req).unwrap();
                let sig = B64.encode(key.sign(&raw).to_bytes());
                SignedJob {
                    request_b64: B64.encode(&raw),
                    signature: sig,
                    public_model: "gpt-5.4".into(),
                    affinity_key: None,
                }
            };
            let make_private_job = |task_id: &str,
                                    model_pin: &str,
                                    node_id: &str,
                                    conn_ref: &str,
                                    wire: &str,
                                    valid_quota_sig: bool| {
                make_private_job_full(
                    task_id,
                    model_pin,
                    node_id,
                    conn_ref,
                    wire,
                    model_pin,
                    "custom",
                    valid_quota_sig,
                )
            };

            // 1. Valid signed private_self succeeds EVEN WHILE cfg.paused == true and daily market cap reached!
            let verified = verify_job(
                &app,
                "priv-ok-1",
                make_private_job("priv-ok-1", &pin_a, "node-priv-1", "conn-a", "chat_completions", true),
            )
            .await
            .expect("valid signed private_self job must verify while public paused");
            let (tx, mut rx) = tokio::sync::mpsc::channel(16);
            let (_cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
            crate::runner::execute_verified_job(app.clone(), verified, tx, cancel_rx).await;
            let mut got_http_ok = false;
            while let Some(ev) = rx.recv().await {
                if ev.msg_type == "http_response" {
                    assert_eq!(ev.payload["status"], 200);
                    got_http_ok = true;
                }
            }
            assert!(got_http_ok, "expected 200 http_response from conn-a");
            assert_eq!(hits_a.load(Ordering::SeqCst), 1);
            assert_eq!(hits_b.load(Ordering::SeqCst), 0, "sibling conn-b must NEVER be hit");

            // Check PrivateSelf accounting: today_market_tokens unchanged (still 10 from prev-market-sale)!
            let priv_rec = app
                .records
                .lock()
                .unwrap()
                .iter()
                .find(|r| r.id == "priv-ok-1")
                .cloned()
                .expect("private_self record persisted");
            assert_eq!(priv_rec.use_kind, Some(crate::state::UseKind::PrivateSelf));
            assert_eq!(app.today_market_tokens(), 10, "PrivateSelf must NOT increment daily_market_tokens");

            // 2. Replay rejected!
            assert!(verify_job(
                &app,
                "priv-ok-1",
                make_private_job("priv-ok-1", &pin_a, "node-priv-1", "conn-a", "chat_completions", true),
            )
            .await
            .is_err());

            // 3. Spoof / tamper cases ALL rejected!
            // 3a. Bad quota_sig rejected upfront
            assert!(verify_job(
                &app,
                "priv-bad-qsig",
                make_private_job("priv-bad-qsig", &pin_a, "node-priv-1", "conn-a", "chat_completions", false),
            )
            .await
            .is_err());
            // 3b. Tampered request_b64 (unsigned private_self flip)
            let mut tampered = make_private_job("priv-tamper", &pin_a, "node-priv-1", "conn-a", "chat_completions", true);
            tampered.request_b64 = B64.encode(b"{\"tampered\":true}");
            assert!(verify_job(&app, "priv-tamper", tampered).await.is_err());
            // 3c. Wrong node_id
            assert!(verify_job(
                &app,
                "priv-wrong-node",
                make_private_job("priv-wrong-node", &pin_a, "node-other", "conn-a", "chat_completions", true),
            )
            .await
            .is_err());
            // 3d. Wrong connection_ref (mismatch with pin_a)
            assert!(verify_job(
                &app,
                "priv-wrong-ref",
                make_private_job("priv-wrong-ref", &pin_a, "node-priv-1", "conn-b", "chat_completions", true),
            )
            .await
            .is_err());
            // 3e. Wrong wire
            assert!(verify_job(
                &app,
                "priv-wrong-wire",
                make_private_job("priv-wrong-wire", &pin_a, "node-priv-1", "conn-a", "responses", true),
            )
            .await
            .is_err());
            // 3f. Target conn-b has private_bridge_enabled = false
            assert!(verify_job(
                &app,
                "priv-disabled-conn",
                make_private_job("priv-disabled-conn", &pin_b, "node-priv-1", "conn-b", "chat_completions", true),
            )
            .await
            .is_err());
            // 3g. Mismatched signed target.upstream_model or target.provider rejected!
            assert!(verify_job(
                &app,
                "priv-wrong-upstream",
                make_private_job_full("priv-wrong-upstream", &pin_a, "node-priv-1", "conn-a", "chat_completions", &pin_b, "custom", true),
            )
            .await
            .is_err());
            assert!(verify_job(
                &app,
                "priv-wrong-provider",
                make_private_job_full("priv-wrong-provider", &pin_a, "node-priv-1", "conn-a", "chat_completions", &pin_a, "claude", true),
            )
            .await
            .is_err());

            // 4. Pausing private bridge independently via PUT /api/private-bridge/pause blocks private_self!
            let pause_resp = router
                .clone()
                .oneshot(
                    Request::put("/api/private-bridge/pause")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"paused": true}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(pause_resp.status(), StatusCode::OK);
            assert!(verify_job(
                &app,
                "priv-when-paused",
                make_private_job("priv-when-paused", &pin_a, "node-priv-1", "conn-a", "chat_completions", true),
            )
            .await
            .is_err());

            // Unpause private bridge, then disable conn-a while conn-b is enabled -> exact-pin fails closed (0 hits on conn-b)!
            let unpause_resp = router
                .clone()
                .oneshot(
                    Request::put("/api/private-bridge/pause")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"paused": false}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(unpause_resp.status(), StatusCode::OK);
            {
                let mut conns = crate::connections::saved().unwrap();
                conns[0].enabled = false;
                conns[1].private_bridge_enabled = true;
                crate::connections::persist(&conns).unwrap();
            }
            assert!(verify_job(
                &app,
                "priv-exact-pin-disabled",
                make_private_job("priv-exact-pin-disabled", &pin_a, "node-priv-1", "conn-a", "chat_completions", true),
            )
            .await
            .is_err());
            assert_eq!(hits_b.load(Ordering::SeqCst), 0);

            // 5. Corrupt node.accepted replay store fails closed!
            {
                let mut conns = crate::connections::saved().unwrap();
                conns[0].enabled = true;
                crate::connections::persist(&conns).unwrap();
            }
            app.store
                .set_setting("node.accepted", "{not-valid-json")
                .await
                .unwrap();
            assert!(verify_job(
                &app,
                "priv-corrupt-replay",
                make_private_job("priv-corrupt-replay", &pin_a, "node-priv-1", "conn-a", "chat_completions", true),
            )
            .await
            .is_err());

            srv_a.abort();
            srv_b.abort();
            srv_gw.abort();
        });
    });
}

#[test]
fn use_kind_accounting_purity_and_token_minutes_idempotency() {
    crate::testenv::with_temp_data_dir("use-kind-accounting-purity", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = App::open_for_mode(false).await.unwrap();
            let ts = crate::state::now();

            let cases = [
                ("rec-local", false, Some(crate::state::UseKind::Local), 100, 50),
                ("rec-cat-free", false, Some(crate::state::UseKind::CatBuyerSelfFree), 200, 100),
                ("rec-cat-paid", false, Some(crate::state::UseKind::CatBuyerMarketPaid), 300, 150),
                ("rec-priv-self", true, Some(crate::state::UseKind::PrivateSelf), 400, 200),
                ("rec-pub-mkt", true, Some(crate::state::UseKind::PublicMarket), 500, 250),
                ("rec-legacy-mkt", true, None, 100, 50),
                ("rec-legacy-loc", false, None, 900, 900),
            ];
            for (id, gateway, use_kind, inp, out) in cases {
                app.add_record(crate::state::LocalRecord {
                    id: id.into(),
                    model: "gpt-5.4".into(),
                    status: "ok".into(),
                    input_tokens: inp,
                    output_tokens: out,
                    at: ts,
                    gateway,
                    use_kind,
                    ..Default::default()
                })
                .await;
            }

            // ONLY PublicMarket (750) + legacy gateway=true (150) = 900!
            assert_eq!(app.today_market_tokens(), 900);
            let (_, midnight) = crate::state::local_date_key_and_midnight();
            let db_sum = crate::token_usage::sum_market_tokens_since(&app.store.pool, midnight)
                .await
                .unwrap();
            assert_eq!(db_sum, 900);

            // Re-saving duplicate record ID must NOT double-increment token_minutes or daily_market_tokens!
            let (before_reqs, before_in): (i64, i64) = sqlx::query_as(
                "SELECT SUM(requests), SUM(input) FROM token_minutes",
            )
            .fetch_one(&app.store.pool)
            .await
            .unwrap();

            app.add_record(crate::state::LocalRecord {
                id: "rec-pub-mkt".into(),
                model: "gpt-5.4".into(),
                status: "ok".into(),
                input_tokens: 500,
                output_tokens: 250,
                at: ts,
                gateway: true,
                use_kind: Some(crate::state::UseKind::PublicMarket),
                ..Default::default()
            })
            .await;

            let (after_reqs, after_in): (i64, i64) = sqlx::query_as(
                "SELECT SUM(requests), SUM(input) FROM token_minutes",
            )
            .fetch_one(&app.store.pool)
            .await
            .unwrap();
            assert_eq!(after_reqs, before_reqs, "duplicate record ID must not double-increment token_minutes.requests");
            assert_eq!(after_in, before_in, "duplicate record ID must not double-increment token_minutes.input");
            assert_eq!(app.today_market_tokens(), 900, "duplicate record ID must not double-increment today_market_tokens");
            let dup_count = app
                .records
                .lock()
                .unwrap()
                .iter()
                .filter(|r| r.id == "rec-pub-mkt")
                .count();
            assert_eq!(dup_count, 1, "duplicate record ID must not be pushed twice into in-memory recent records");
        });
    });
}

#[test]
fn m1_m2_p1_security_and_hardening_invariants() {
    use axum::{
        body::{to_bytes, Body},
        http::{HeaderMap, Request, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use ed25519_dalek::SigningKey;
    use serde_json::Value;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("m1-m2-p1-hardening", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let cat_hits = Arc::new(AtomicUsize::new(0));
            let cat_hits_1 = Arc::clone(&cat_hits);
            let cat_hits_2 = Arc::clone(&cat_hits);
            let leaked_keys = Arc::new(tokio::sync::Mutex::new(Vec::<String>::new()));
            let lk1 = Arc::clone(&leaked_keys);

            let cat_router = Router::new()
                .route(
                    "/market/api/buyer/models",
                    get(|| async {
                        Json(json!({
                            "currency": "USD",
                            "market_paid": [
                                {"id": "gpt-5.4", "canonical_model": "gpt-5.4", "lane": "market_paid", "wires": ["responses"], "online": true, "input_price_per_m": 2.0, "output_price_per_m": 8.0},
                                {"id": "gemini-2.5-pro", "canonical_model": "gemini-2.5-pro", "lane": "market_paid", "wires": ["gemini"], "online": true}
                            ]
                        }))
                    }),
                )
                .route(
                    "/v1/responses",
                    post(move || {
                        let hits = Arc::clone(&cat_hits_1);
                        async move {
                            hits.fetch_add(1, Ordering::SeqCst);
                            (
                                [("x-cat-lane", "private-self")],
                                Json(json!({
                                    "id": "resp-lane-1",
                                    "output_text": "ok",
                                    "usage": {"input_tokens": 5, "output_tokens": 3}
                                })),
                            )
                        }
                    }),
                )
                .route(
                    "/v1beta/models/*rest",
                    post(move || {
                        let hits = Arc::clone(&cat_hits_2);
                        async move {
                            hits.fetch_add(1, Ordering::SeqCst);
                            Json(json!({"candidates": []}))
                        }
                    }),
                )
                .route(
                    "/market/api/egress/profile",
                    get(move |headers: HeaderMap| {
                        let lk = Arc::clone(&lk1);
                        async move {
                            if let Some(auth) = headers.get("authorization").and_then(|v| v.to_str().ok()) {
                                lk.lock().await.push(auth.to_owned());
                            }
                            StatusCode::UNAUTHORIZED
                        }
                    }),
                );

            let cat_lis = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let cat_origin = format!("http://{}", cat_lis.local_addr().unwrap());
            let cat_srv = tokio::spawn(async move { axum::serve(cat_lis, cat_router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            app.set_local_listen_port(19701);
            let router = crate::control::router(app.clone());

            // P1 #6: Global CAT key bound to origin & cleared on gateway change!
            let save_gw1 = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"gateway_url": "http://127.0.0.1:18999", "api_key": "sk-origin-bound-secret"}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(save_gw1.status(), StatusCode::OK);
            // Calling profile for a DIFFERENT gateway_url must NOT send sk-origin-bound-secret!
            let prof_other = router
                .clone()
                .oneshot(
                    Request::get(format!("/api/cat-relay/profile?gateway_url={cat_origin}"))
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(prof_other.status(), StatusCode::OK);
            let prof_json: Value =
                serde_json::from_slice(&to_bytes(prof_other.into_body(), 16384).await.unwrap())
                    .unwrap();
            assert_eq!(prof_json["mode"], "unconfigured");
            assert!(
                leaked_keys.lock().await.is_empty(),
                "resolve_cat_relay_auth must NEVER send global_key to a different origin"
            );
            // Changing gateway_url without supplying a new api_key clears global_key!
            let switch_gw = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"gateway_url": cat_origin}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(switch_gw.status(), StatusCode::OK);
            assert_eq!(
                crate::keychain::get(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF).unwrap(),
                None,
                "changing CAT gateway without new api_key must clear global_key"
            );

            // Bind switches gateway when cat_relay.gateway_url is blank -> clears global_key!
            {
                let mut cfg = app.config.read().await.clone();
                cfg.cat_relay.gateway_url.clear();
                app.save_config(cfg).await.unwrap();
            }
            let key = SigningKey::generate(&mut rand::rngs::OsRng);
            let pub_b64 = B64.encode(key.verifying_key().to_bytes());
            let b1 = Binding {
                gateway_url: "http://127.0.0.1:4100".into(),
                node_id: "node-a".into(),
                node_secret: "sec-a".into(),
                gateway_public_key: pub_b64.clone(),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            };
            *app.binding.write().await = Some(b1);
            let _ = router
                .clone()
                .oneshot(
                    Request::put("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"api_key": "sk-bound-gw-key"}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                crate::keychain::get(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF).unwrap().as_deref(),
                Some("sk-bound-gw-key")
            );
            let rebind_gw = router
                .clone()
                .oneshot(
                    Request::post("/api/bind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": "http://127.0.0.1:4101",
                                "node_id": "node-b",
                                "node_secret": "sec-b",
                                "gateway_public_key": pub_b64,
                                "currency": "USD"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(rebind_gw.status(), StatusCode::OK);
            assert_eq!(
                crate::keychain::get(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF).unwrap(),
                None,
                "bind switching gateways with blank cat_relay.gateway_url must clear global_key"
            );

            // P1 #5 & P2 X-CAT-Lane: Create enabled CatPlatform conn, verify X-CAT-Lane: private-self updates UseKind, then disable & verify blocked!
            let add_cat = router
                .clone()
                .oneshot(
                    Request::post("/api/connections")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "label": "CAT Disabled Check",
                                "base": cat_origin,
                                "protocol": "cat_platform",
                                "cat_key_mode": "override",
                                "key": "sk-cat-override-1"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(add_cat.status(), StatusCode::OK);
            let cat_json: Value =
                serde_json::from_slice(&to_bytes(add_cat.into_body(), 16384).await.unwrap())
                    .unwrap();
            let cat_id = cat_json["id"].as_str().unwrap().to_owned();
            let cat_resp_pin = cat_json["models"][0]["id"].as_str().unwrap().to_owned();
            let cat_gem_pin = cat_json["models"][1]["id"].as_str().unwrap().to_owned();

            // Enabled call gets X-CAT-Lane: private-self -> recorded as CatBuyerSelfFree even though catalog listed market_paid!
            let lane_ok = router
                .clone()
                .oneshot(
                    Request::post("/v1/responses")
                        .header("authorization", format!("Bearer {}", app.api_token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"model": cat_resp_pin, "input": "hi"}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(lane_ok.status(), StatusCode::OK);
            let _ = to_bytes(lane_ok.into_body(), 8192).await.unwrap();
            tokio::time::sleep(std::time::Duration::from_millis(40)).await;
            assert!(
                app.records
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|r| r.use_kind == Some(crate::state::UseKind::CatBuyerSelfFree)),
                "X-CAT-Lane: private-self must record UseKind::CatBuyerSelfFree"
            );

            // Disable connection -> trial & forward_cat_platform & forward_cat_platform_gemini MUST return 503!
            {
                let mut conns = crate::connections::saved().unwrap();
                let c = conns.iter_mut().find(|c| c.id == cat_id).unwrap();
                c.enabled = false;
                crate::connections::persist(&conns).unwrap();
            }
            let hits_before = cat_hits.load(Ordering::SeqCst);
            let trial_disabled = router
                .clone()
                .oneshot(
                    Request::post("/api/inference/test")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"model": cat_resp_pin, "prompt": "hi"}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(trial_disabled.status(), StatusCode::SERVICE_UNAVAILABLE);
            let trial_gem_disabled = router
                .clone()
                .oneshot(
                    Request::post("/api/inference/test")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"model": cat_gem_pin, "prompt": "hi"}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(trial_gem_disabled.status(), StatusCode::SERVICE_UNAVAILABLE);
            assert_eq!(cat_hits.load(Ordering::SeqCst), hits_before, "disabled CatPlatform must not dispatch upstream");

            // Reject CatPlatform offer in trial_saved_model!
            {
                let mut cfg = app.config.read().await.clone();
                cfg.offers.push(crate::config::Offer {
                    model: "bad-cat-offer".into(),
                    provider: "custom".into(),
                    upstream_model: cat_resp_pin.clone(),
                    input_price_per_m: "1.0".into(),
                    output_price_per_m: "2.0".into(),
                    enabled: true,
                    wire: "responses".into(),
                    use_platform_bid: false,
                    source_kind: "".into(),
                });
                app.save_config(cfg).await.unwrap();
            }
            let trial_cat_offer = crate::control::trial_saved_model(
                app.clone(),
                "bad-cat-offer",
                "hi",
                None,
                false,
            )
            .await;
            assert_eq!(trial_cat_offer.status(), StatusCode::BAD_REQUEST);

            // P1 #10 & P2 .localhost anti-loop & private_bridge_eligible:
            // Build 265 valid models + invalid models (my/, /, |, space, >128 chars, duplicates with models/ prefix) + .localhost subdomain!
            let mut models_many: Vec<String> = vec![
                "my/bad-prefix".into(),
                "bad/slash".into(),
                "bad|pipe".into(),
                "bad space".into(),
                "a".repeat(129),
                "models/gemini-2.5-pro".into(),
                "gemini-2.5-pro".into(),
            ];
            for i in 0..265 {
                models_many.push(format!("model-{i:03}"));
            }
            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "conn-cap",
                        "label": "Many Models",
                        "base": "https://api.example.com/v1/",
                        "protocol": "chat_completions",
                        "models": models_many,
                        "key": "sk-many",
                        "enabled": true,
                        "private_bridge_enabled": true
                    },
                    {
                        "id": "conn-sub-localhost",
                        "label": "Sub Localhost Loop",
                        "base": "http://api.localhost:19701/v1/",
                        "protocol": "responses",
                        "models": ["gpt-5.4"],
                        "key": "sk-sub",
                        "enabled": true,
                        "private_bridge_enabled": false
                    },
                    {
                        "id": "conn-canary-test",
                        "label": "Dedicated Proxy Private",
                        "base": "https://api.example.com/v1/",
                        "protocol": "chat_completions",
                        "models": ["gpt-5.4"],
                        "key": "sk-canary",
                        "enabled": true,
                        "private_bridge_enabled": true,
                        "network_policy": {
                            "mode": "dedicated_proxy",
                            "proxy_url": "http://127.0.0.1:1",
                            "strict_egress_lock": true
                        }
                    }
                ])
                .to_string(),
            )
            .unwrap();

            // .localhost subdomain rejected for private bridge & reflected in GET /api/connections!
            let sub_loop_resp = router
                .clone()
                .oneshot(
                    Request::put("/api/connections/conn-sub-localhost/private-bridge")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"enabled": true}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(sub_loop_resp.status(), StatusCode::BAD_REQUEST);
            let list_resp = router
                .clone()
                .oneshot(
                    Request::get("/api/connections")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            let list_json: Value =
                serde_json::from_slice(&to_bytes(list_resp.into_body(), 65536).await.unwrap())
                    .unwrap();
            let sub_view = list_json["connections"]
                .as_array()
                .unwrap()
                .iter()
                .find(|c| c["id"] == "conn-sub-localhost")
                .unwrap();
            assert_eq!(
                sub_view["private_bridge_eligible"], false,
                "anti-loop ineligible connection must report private_bridge_eligible=false"
            );

            // P1 #10: private_bridge_offers filters invalid names, dedupes models/gemini-2.5-pro, and caps at 256!
            let cfg_now = app.config.read().await.clone();
            let offers = crate::connections::private_bridge_offers(&app, &cfg_now)
                .await
                .unwrap();
            assert_eq!(offers.len(), 256);
            assert!(offers.iter().all(|o| !o.model.starts_with("my/")
                && !o.model.contains('/')
                && !o.model.contains('|')
                && !o.model.contains(' ')
                && o.model.len() <= 128));
            assert_eq!(
                offers
                    .iter()
                    .filter(|o| o.connection_ref == "conn-cap" && o.model == "gemini-2.5-pro")
                    .count(),
                1,
                "models/gemini-2.5-pro and gemini-2.5-pro must deduplicate"
            );
            assert_eq!(crate::gateway::format_private_offer_keys(&offers).len(), 256);

            // P1 #8: private_route runs verify_egress_canary on ChatCompletions with DedicatedProxy -> fails closed with LaneUnusable!
            let canary_pin = crate::connections::find_by_id("conn-canary-test")
                .unwrap()
                .model_id(0);
            let mut canary_payload = asale_client_core::protocol::HttpRequestPayload {
                id: "canary-priv-1".into(),
                task_id: "canary-priv-1".into(),
                quota_sig: "sig".into(),
                model: canary_pin.clone(),
                exp: crate::state::now() + 60,
                budget_tokens: 128,
                stream: false,
                private_self: true,
                private_target: None,
                upstream: asale_client_core::protocol::UpstreamPayload {
                    provider: "custom".into(),
                    method: "POST".into(),
                    url: "https://placeholder.invalid/v1/chat/completions".into(),
                    headers: serde_json::Map::new(),
                    body_b64: B64.encode(
                        json!({"model": "gpt-5.4", "messages": [{"role": "user", "content": "hi"}]})
                            .to_string(),
                    ),
                },
            };
            let canary_target = asale_client_core::protocol::PrivateTarget {
                node_id: "node-b".into(),
                owner_user_id: "42".into(),
                connection_ref: "conn-canary-test".into(),
                offer_id: "po-c".into(),
                offer_revision: 1,
                wire: "chat_completions".into(),
                model: "gpt-5.4".into(),
                upstream_model: canary_pin,
                provider: "custom".into(),
                source_kind: "custom_url".into(),
            };
            let canary_err = crate::connections::private_route(&app, &mut canary_payload, &canary_target)
                .await
                .err()
                .expect("dead dedicated proxy must fail closed via verify_egress_canary in private_route");
            assert!(
                canary_err
                    .downcast_ref::<crate::connections::LaneUnusable>()
                    .is_some(),
                "canary failure in private_route must return LaneUnusable, got: {canary_err:#}"
            );

            // P1 #9: Corrupt connections store causes bind reset_all_private_bridges to fail BEFORE committing new binding!
            crate::keychain::set("node.model_connections", "{corrupt-json").unwrap();
            let bad_rebind = router
                .clone()
                .oneshot(
                    Request::post("/api/bind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": "http://127.0.0.1:4102",
                                "node_id": "node-c",
                                "node_secret": "sec-c",
                                "gateway_public_key": pub_b64,
                                "currency": "USD"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad_rebind.status(), StatusCode::BAD_REQUEST);
            assert_eq!(
                app.binding.read().await.as_ref().unwrap().node_id,
                "node-b",
                "failed private-bridge reset must abort bind BEFORE updating app.binding"
            );

            cat_srv.abort();
        });
    });
}

#[test]
fn bind_accepts_owner_user_id_and_enforces_owner_check_and_private_only_earnings() {
    crate::testenv::with_temp_data_dir("bind-owner-user-id-and-private-earnings", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{body::Body, http::Request, http::StatusCode, routing::get, Router};
            use ed25519_dalek::{Signer, SigningKey};
            use serde_json::{json, Value};
            use tower::ServiceExt;

            // Mock CAT gateway returning 403 on /market/api/node/account (private-only non-MSP node).
            let mock_router = Router::new().route(
                "/market/api/node/account",
                get(|| async { StatusCode::FORBIDDEN }),
            );
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base_url = format!("http://{}", listener.local_addr().unwrap());
            let mock_server = tokio::spawn(async move {
                let _ = axum::serve(listener, mock_router).await;
            });

            let app = App::open().await.unwrap();
            let signing = SigningKey::from_bytes(&[77u8; 32]);
            let pub_b64 = B64.encode(signing.verifying_key().as_bytes());
            let router = crate::control::router(app.clone());

            // 1. Real CAT-downloaded binding JSON with integer "owner_user_id": 2 binds with 200 OK.
            let bind_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/bind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": base_url,
                                "node_id": "node-private-2",
                                "node_secret": "sec-private-2",
                                "gateway_public_key": pub_b64,
                                "currency": "USD",
                                "owner_user_id": 2
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                bind_resp.status(),
                StatusCode::OK,
                "CAT binding JSON with owner_user_id must return 200 OK"
            );
            assert_eq!(
                app.binding.read().await.as_ref().unwrap().owner_user_id,
                Some(2)
            );

            // 2. String "owner_user_id": "2" is also accepted cleanly.
            let bind_str_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/bind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": base_url,
                                "node_id": "node-private-2",
                                "node_secret": "sec-private-2",
                                "gateway_public_key": pub_b64,
                                "currency": "USD",
                                "owner_user_id": "2"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bind_str_resp.status(), StatusCode::OK);
            assert_eq!(
                app.binding.read().await.as_ref().unwrap().owner_user_id,
                Some(2)
            );

            // 3. Defense-in-depth in verify_job: owner_user_id mismatch rejected, match accepted.
            crate::keychain::set(
                "node.model_connections",
                &json!([{
                    "id": "priv-owner-conn",
                    "label": "Private Owner Conn",
                    "base": "https://api.openai.com/v1/",
                    "protocol": "chat_completions",
                    "models": ["gpt-4o"],
                    "key": "sk-priv",
                    "enabled": true,
                    "private_bridge_enabled": true
                }])
                .to_string(),
            )
            .unwrap();
            let pinned_model = crate::connections::saved().unwrap()[0].model_id(0);
            let make_private_job = |task_id: &str, owner_id: &str| {
                let exp = crate::state::now() + 120;
                let quota_sig = B64.encode(
                    signing
                        .sign(format!("{task_id}|{pinned_model}|256|{exp}").as_bytes())
                        .to_bytes(),
                );
                let payload = json!({
                    "id": task_id,
                    "task_id": task_id,
                    "quota_sig": quota_sig,
                    "model": pinned_model,
                    "exp": exp,
                    "budget_tokens": 256,
                    "stream": false,
                    "private_self": true,
                    "private_target": {
                        "node_id": "node-private-2",
                        "owner_user_id": owner_id,
                        "connection_ref": "priv-owner-conn",
                        "offer_id": "po-1",
                        "offer_revision": 1,
                        "wire": "chat_completions",
                        "model": "my/gpt-4o",
                        "upstream_model": pinned_model,
                        "provider": "custom",
                        "source_kind": "openai_api"
                    },
                    "upstream": {
                        "provider": "custom",
                        "method": "POST",
                        "url": "https://api.openai.com/v1/chat/completions",
                        "headers": {},
                        "body_b64": B64.encode(b"{}")
                    }
                });
                let raw = serde_json::to_vec(&payload).unwrap();
                let sig = B64.encode(signing.sign(&raw).to_bytes());
                crate::runner::SignedJob {
                    request_b64: B64.encode(&raw),
                    signature: sig,
                    public_model: "my/gpt-4o".into(),
                    affinity_key: None,
                }
            };

            let err = crate::runner::verify_job(&app, "task-owner-bad", make_private_job("task-owner-bad", "999"))
                .await
                .err()
                .expect("mismatched owner_user_id must be rejected");
            assert!(
                err.to_string().contains("owner_user_id"),
                "expected owner_user_id mismatch error, got: {err:#}"
            );

            let ok_job = crate::runner::verify_job(&app, "task-owner-ok", make_private_job("task-owner-ok", "2"))
                .await
                .expect("matching owner_user_id must pass verify_job");
            assert!(matches!(ok_job, crate::runner::VerifiedGatewayJob::PrivateSelf { .. }));

            // 4. GET /api/earnings on a private-only (403) node returns clean 200 OK JSON.
            let earnings_resp = router
                .clone()
                .oneshot(
                    Request::get("/api/earnings")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                earnings_resp.status(),
                StatusCode::OK,
                "GET /api/earnings must return 200 OK when gateway returns 403 for private-only node"
            );
            let body_bytes = axum::body::to_bytes(earnings_resp.into_body(), usize::MAX)
                .await
                .unwrap();
            let earnings_json: Value = serde_json::from_slice(&body_bytes).unwrap();
            assert_eq!(earnings_json["private_only"], json!(true));
            assert_eq!(earnings_json["currency"], json!("USD"));
            assert_eq!(earnings_json["pending_nanos"], json!(0));
            assert_eq!(earnings_json["withdrawable_nanos"], json!(0));
            assert_eq!(earnings_json["has_payout_method"], json!(false));
            assert_eq!(earnings_json["invoices"], json!([]));
            assert_eq!(earnings_json["requests"], json!([]));
            assert_eq!(earnings_json["quotes"], json!([]));

            mock_server.abort();
        });
    });
}

#[test]
fn cat_platform_account_summary_covers_global_override_isolation_and_bridge_state() {
    crate::testenv::with_temp_data_dir("cat-platform-account-summary", || {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            use crate::config::Binding;
            use crate::state::App;
            use axum::{
                body::Body,
                http::{HeaderMap, Request, StatusCode},
                response::IntoResponse,
                routing::get,
                Json, Router,
            };
            use base64::{engine::general_purpose::STANDARD as B64, Engine};
            use ed25519_dalek::SigningKey;
            use serde_json::{json, Value};
            use std::sync::{Arc, Mutex};
            use tower::ServiceExt;

            let gw_a_auths: Arc<Mutex<Vec<(String, String, String)>>> =
                Arc::new(Mutex::new(Vec::new()));
            let gw_a_log_bal = Arc::clone(&gw_a_auths);
            let gw_a_log_mod = Arc::clone(&gw_a_auths);

            let gw_a_router = Router::new()
                .route(
                    "/market/api/balance",
                    get(move |headers: HeaderMap| {
                        let log = Arc::clone(&gw_a_log_bal);
                        async move {
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            let ua = headers
                                .get("user-agent")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            log.lock().unwrap().push(("/market/api/balance".into(), auth.clone(), ua));
                            if auth != "Bearer sk-buyer-global-7788" {
                                return StatusCode::UNAUTHORIZED.into_response();
                            }
                            Json(json!({
                                "display_name": "  chaos  ",
                                "currency": "USD",
                                "balance_usd": 18.75,
                                "remaining": 12.5,
                                "used_usd": 31.25,
                                "total_recharged_usd": 50.0,
                                "token_unlimited": false
                            }))
                            .into_response()
                        }
                    }),
                )
                .route(
                    "/market/api/buyer/models",
                    get(move |headers: HeaderMap| {
                        let log = Arc::clone(&gw_a_log_mod);
                        async move {
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            let ua = headers
                                .get("user-agent")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            log.lock().unwrap().push(("/market/api/buyer/models".into(), auth.clone(), ua));
                            if auth != "Bearer sk-buyer-global-7788" {
                                return StatusCode::UNAUTHORIZED.into_response();
                            }
                            Json(json!({
                                "currency": "USD",
                                "allow_paid_fallback": false,
                                "self_free": [
                                    {"id": "my/gpt-5.4", "canonical_model": "gpt-5.4"},
                                    {"id": "my/claude-sonnet", "canonical_model": "claude-sonnet"}
                                ],
                                "market_paid": [
                                    {"id": "gpt-5.4", "canonical_model": "gpt-5.4"}
                                ]
                            }))
                            .into_response()
                        }
                    }),
                );

            let gw_a_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let gw_a_origin = format!("http://{}", gw_a_listener.local_addr().unwrap());
            let gw_a_server = tokio::spawn(async move {
                let _ = axum::serve(gw_a_listener, gw_a_router).await;
            });

            let gw_b_auths: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
            let gw_b_log_bal = Arc::clone(&gw_b_auths);
            let gw_b_log_mod = Arc::clone(&gw_b_auths);

            let gw_b_router = Router::new()
                .route(
                    "/market/api/balance",
                    get(move |headers: HeaderMap| {
                        let log = Arc::clone(&gw_b_log_bal);
                        async move {
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            log.lock().unwrap().push(auth.clone());
                            if auth != "Bearer sk-buyer-override-4455" {
                                return StatusCode::UNAUTHORIZED.into_response();
                            }
                            Json(json!({
                                "currency": "USDT",
                                "unlimited": true
                            }))
                            .into_response()
                        }
                    }),
                )
                .route(
                    "/market/api/buyer/models",
                    get(move |headers: HeaderMap| {
                        let log = Arc::clone(&gw_b_log_mod);
                        async move {
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            log.lock().unwrap().push(auth.clone());
                            if auth != "Bearer sk-buyer-override-4455" {
                                return StatusCode::UNAUTHORIZED.into_response();
                            }
                            Json(json!({
                                "currency": "USDT",
                                "allow_paid_fallback": true,
                                "self_free": [],
                                "market_paid": [
                                    {"id": "gpt-5.4"},
                                    {"id": "claude-sonnet-4"},
                                    {"id": "gemini-2.5-pro"}
                                ]
                            }))
                            .into_response()
                        }
                    }),
                );

            let gw_b_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let gw_b_origin = format!("http://{}", gw_b_listener.local_addr().unwrap());
            let gw_b_server = tokio::spawn(async move {
                let _ = axum::serve(gw_b_listener, gw_b_router).await;
            });

            let app = App::open().await.unwrap();
            let signing = SigningKey::from_bytes(&[73u8; 32]);
            let pubkey_b64 = B64.encode(signing.verifying_key().to_bytes());
            *app.binding.write().await = Some(Binding {
                gateway_url: gw_a_origin.clone(),
                node_id: "node-summary-1".into(),
                node_secret: "secret-node-only-do-not-leak".into(),
                gateway_public_key: pubkey_b64,
                currency: "USD".into(),
                owner_user_id: Some(7),
                node_name: None,
            });
            {
                let mut cfg = app.config.write().await;
                cfg.private_bridge_paused = true;
                cfg.cat_relay.gateway_url = gw_a_origin.clone();
            }

            // Seed connections: 2 enabled private-bridge, 1 disabled private-bridge, 1 regular,
            // plus 2 CatPlatform connections (override on gw_b, and global on gw_b for origin isolation).
            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "pb-conn-1",
                        "label": "PB One",
                        "base": "https://api.openai.com/v1/",
                        "protocol": "chat_completions",
                        "models": ["gpt-4o"],
                        "key": "sk-1",
                        "enabled": true,
                        "private_bridge_enabled": true
                    },
                    {
                        "id": "pb-conn-2",
                        "label": "PB Two",
                        "base": "https://api.anthropic.com/",
                        "protocol": "messages",
                        "models": ["claude-sonnet-4-5"],
                        "key": "sk-2",
                        "enabled": true,
                        "private_bridge_enabled": true
                    },
                    {
                        "id": "pb-conn-disabled",
                        "label": "PB Disabled",
                        "base": "https://api.openai.com/v1/",
                        "protocol": "chat_completions",
                        "models": ["gpt-4o-mini"],
                        "key": "sk-3",
                        "enabled": false,
                        "private_bridge_enabled": true
                    },
                    {
                        "id": "cat-override-b",
                        "label": "CAT B Override",
                        "base": gw_b_origin,
                        "protocol": "cat_platform",
                        "models": ["gpt-5.4"],
                        "key": "",
                        "cat_key_mode": "override",
                        "enabled": true,
                        "private_bridge_enabled": false
                    },
                    {
                        "id": "cat-global-wrong-origin",
                        "label": "CAT B Global",
                        "base": gw_b_origin,
                        "protocol": "cat_platform",
                        "models": ["gpt-5.4"],
                        "key": "",
                        "cat_key_mode": "global",
                        "enabled": true,
                        "private_bridge_enabled": false
                    }
                ])
                .to_string(),
            )
            .unwrap();
            crate::keychain::set(
                &crate::connections::cat_platform_key_ref("cat-override-b"),
                "sk-buyer-override-4455",
            )
            .unwrap();

            let router = crate::control::router(Arc::clone(&app));

            // 1. No global buyer key configured -> MUST NOT fall back to binding.node_secret!
            let resp1 = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp1.status(), StatusCode::OK);
            let raw1 = String::from_utf8(
                axum::body::to_bytes(resp1.into_body(), usize::MAX)
                    .await
                    .unwrap()
                    .to_vec(),
            )
            .unwrap();
            assert!(!raw1.contains("secret-node-only-do-not-leak"));
            let v1: Value = serde_json::from_str(&raw1).unwrap();
            assert_eq!(v1["configured"], json!(false));
            assert_eq!(v1["gateway_url"], json!(gw_a_origin));
            assert_eq!(v1["display_name"], json!(null));
            assert_eq!(v1["balance_ok"], json!(false));
            assert_eq!(v1["preferences_ok"], json!(false));
            assert_eq!(v1["bound"], json!(true));
            assert_eq!(v1["bound_node_id"], json!("node-summary-1"));
            assert_eq!(v1["bound_gateway_url"], json!(gw_a_origin));
            assert_eq!(v1["private_bridge_paused"], json!(true));
            assert_eq!(v1["private_bridge_enabled_count"], json!(2));
            assert!(
                gw_a_auths.lock().unwrap().is_empty(),
                "account-summary must NEVER call upstream with binding.node_secret"
            );

            // 2. Configure global buyer key for gw_a and unpause private bridge.
            crate::keychain::set(
                crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF,
                "sk-buyer-global-7788",
            )
            .unwrap();
            crate::keychain::set(
                crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF,
                &gw_a_origin,
            )
            .unwrap();
            let unpause = router
                .clone()
                .oneshot(
                    Request::put("/api/private-bridge/pause")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"paused": false}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(unpause.status(), StatusCode::OK);

            let resp2 = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp2.status(), StatusCode::OK);
            let raw2 = String::from_utf8(
                axum::body::to_bytes(resp2.into_body(), usize::MAX)
                    .await
                    .unwrap()
                    .to_vec(),
            )
            .unwrap();
            assert!(!raw2.contains("sk-buyer-global-7788"));
            assert!(!raw2.contains("secret-node-only-do-not-leak"));
            let v2: Value = serde_json::from_str(&raw2).unwrap();
            assert_eq!(v2["configured"], json!(true));
            assert_eq!(v2["display_name"], json!("chaos"));
            assert_eq!(v2["balance_ok"], json!(true));
            assert_eq!(v2["balance_usd"], json!(18.75));
            assert_eq!(v2["remaining_usd"], json!(12.5));
            assert_eq!(v2["used_usd"], json!(31.25));
            assert_eq!(v2["total_recharged_usd"], json!(50.0));
            assert_eq!(v2["unlimited"], json!(false));
            assert_eq!(v2["currency"], json!("USD"));
            assert_eq!(v2["preferences_ok"], json!(true));
            assert_eq!(v2["allow_paid_fallback"], json!(false));
            assert_eq!(v2["self_free_count"], json!(2));
            assert_eq!(v2["market_paid_count"], json!(1));
            assert_eq!(v2["private_bridge_paused"], json!(false));
            assert_eq!(v2["private_bridge_enabled_count"], json!(2));
            {
                let calls = gw_a_auths.lock().unwrap();
                assert_eq!(calls.len(), 2);
                assert!(calls.iter().all(|(_, auth, ua)| {
                    auth == "Bearer sk-buyer-global-7788" && ua == "ModelCat/0.2"
                }));
            }

            // 3. Per-connection Override key on gw_b.
            let resp3 = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary?connection_id=cat-override-b")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp3.status(), StatusCode::OK);
            let raw3 = String::from_utf8(
                axum::body::to_bytes(resp3.into_body(), usize::MAX)
                    .await
                    .unwrap()
                    .to_vec(),
            )
            .unwrap();
            assert!(!raw3.contains("sk-buyer-override-4455"));
            assert!(!raw3.contains("sk-buyer-global-7788"));
            let v3: Value = serde_json::from_str(&raw3).unwrap();
            assert_eq!(v3["configured"], json!(true));
            assert_eq!(v3["gateway_url"], json!(gw_b_origin));
            assert_eq!(v3["display_name"], json!(null));
            assert_eq!(v3["balance_ok"], json!(true));
            assert_eq!(v3["used_usd"], json!(null));
            assert_eq!(v3["total_recharged_usd"], json!(null));
            assert_eq!(v3["unlimited"], json!(true));
            assert_eq!(v3["currency"], json!("USDT"));
            assert_eq!(v3["preferences_ok"], json!(true));
            assert_eq!(v3["allow_paid_fallback"], json!(true));
            assert_eq!(v3["self_free_count"], json!(0));
            assert_eq!(v3["market_paid_count"], json!(3));
            {
                let calls = gw_b_auths.lock().unwrap();
                assert_eq!(calls.len(), 2);
                assert!(calls.iter().all(|a| a == "Bearer sk-buyer-override-4455"));
            }

            // 4. Origin isolation: Global mode connection targeting gw_b MUST NOT send gw_a global key!
            gw_b_auths.lock().unwrap().clear();
            let resp4 = router
                .clone()
                .oneshot(
                    Request::get(
                        "/api/cat-platform/account-summary?connection_id=cat-global-wrong-origin",
                    )
                    .header("authorization", format!("Bearer {}", app.token))
                    .body(Body::empty())
                    .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp4.status(), StatusCode::OK);
            let v4: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp4.into_body(), usize::MAX)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(v4["configured"], json!(false));
            assert_eq!(v4["gateway_url"], json!(gw_b_origin));
            assert_eq!(v4["balance_ok"], json!(false));
            assert!(
                gw_b_auths.lock().unwrap().is_empty(),
                "origin-mismatched global CAT key must NEVER be sent to gw_b"
            );

            // 5. Unknown & non-CAT connection IDs return 404 / 400.
            let resp_missing = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary?connection_id=does-not-exist")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_missing.status(), StatusCode::NOT_FOUND);

            let resp_non_cat = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary?connection_id=pb-conn-1")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_non_cat.status(), StatusCode::BAD_REQUEST);

            gw_a_server.abort();
            gw_b_server.abort();
        });
    });
}

#[test]
fn cat_platform_account_summary_hardening_disabled_parsing_and_config_origin_clear() {
    crate::testenv::with_temp_data_dir("cat-summary-hardening", || {
        use crate::state::App;
        use axum::{
            body::Body,
            http::{Request, StatusCode},
            Json, Router,
        };
        use serde_json::{json, Value};
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        use tower::ServiceExt;

        // 1. Unit-test parse_cat_platform_remote_summary edge cases:
        //    - never fall back from used_usd/total_recharged_usd to raw quota-unit total_used/total_granted
        //    - empty obj and currency validation
        let fallback_parsed = crate::connections::parse_cat_platform_remote_summary(
            Some(&json!({
                "balance_usd": null,
                "total_available": 18.5,
                "remaining": null,
                "remaining_usd": 9.25,
                "used_usd": null,
                "total_used": 6_750_000,
                "total_recharged_usd": null,
                "total_granted": 25_250_000,
                "unlimited": null,
                "token_unlimited": true,
                "currency": "USDT",
            })),
            None,
        );
        assert!(fallback_parsed.balance_ok);
        assert_eq!(fallback_parsed.balance_usd, Some(18.5));
        assert_eq!(fallback_parsed.remaining_usd, Some(9.25));
        assert_eq!(fallback_parsed.used_usd, None);
        assert_eq!(fallback_parsed.total_recharged_usd, None);
        assert!(fallback_parsed.unlimited);
        assert_eq!(fallback_parsed.currency, "USDT");

        let explicit_usd_parsed = crate::connections::parse_cat_platform_remote_summary(
            Some(&json!({
                "balance_usd": 12.34,
                "remaining": 5.0,
                "used_usd": 6.75,
                "total_recharged_usd": 25.25,
                "total_used": 9_999_999,
                "total_granted": 88_888_888,
                "currency": "USD",
            })),
            None,
        );
        assert!(explicit_usd_parsed.balance_ok);
        assert_eq!(explicit_usd_parsed.balance_usd, Some(12.34));
        assert_eq!(explicit_usd_parsed.remaining_usd, Some(5.0));
        assert_eq!(explicit_usd_parsed.used_usd, Some(6.75));
        assert_eq!(explicit_usd_parsed.total_recharged_usd, Some(25.25));

        let empty_parsed = crate::connections::parse_cat_platform_remote_summary(
            Some(&json!({})),
            Some(&json!({"currency": "usd"})),
        );
        assert!(!empty_parsed.balance_ok);
        assert_eq!(empty_parsed.used_usd, None);
        assert_eq!(empty_parsed.total_recharged_usd, None);
        assert_eq!(empty_parsed.currency, "USD");

        let bad_cur_parsed = crate::connections::parse_cat_platform_remote_summary(
            Some(&json!({
                "balance_usd": "not-a-number",
                "remaining": 4.0,
                "currency": "ABCDEFGHIJKLM",
            })),
            Some(&json!({"currency": "$USD"})),
        );
        assert!(bad_cur_parsed.balance_ok);
        assert_eq!(bad_cur_parsed.balance_usd, None);
        assert_eq!(bad_cur_parsed.remaining_usd, Some(4.0));
        assert_eq!(bad_cur_parsed.currency, "USD");

        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let upstream_hits = Arc::new(AtomicUsize::new(0));
            let hits_clone = Arc::clone(&upstream_hits);
            let mock_router = Router::new().fallback(move || {
                let hits = Arc::clone(&hits_clone);
                async move {
                    hits.fetch_add(1, Ordering::SeqCst);
                    Json(json!({"balance_usd": 99.0, "currency": "USD"}))
                }
            });
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let server = tokio::spawn(async move {
                let _ = axum::serve(listener, mock_router).await;
            });

            let app = App::open().await.unwrap();
            {
                let mut cfg = app.config.write().await;
                cfg.private_bridge_paused = true;
                cfg.cat_relay.gateway_url = origin.clone();
            }

            crate::keychain::set(
                crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF,
                "sk-global-origin-bound",
            )
            .unwrap();
            crate::keychain::set(
                crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF,
                &origin,
            )
            .unwrap();

            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "cat-disabled-1",
                        "label": "Disabled CAT",
                        "base": origin,
                        "protocol": "cat_platform",
                        "models": ["gpt-4o"],
                        "key": "",
                        "cat_key_mode": "global",
                        "enabled": false,
                        "private_bridge_enabled": false
                    },
                    {
                        "id": "pb-enabled-1",
                        "label": "Local OpenAI",
                        "base": "https://api.openai.com/v1/",
                        "protocol": "responses",
                        "models": ["gpt-5"],
                        "key": "sk-openai",
                        "enabled": true,
                        "private_bridge_enabled": true
                    }
                ])
                .to_string(),
            )
            .unwrap();

            let router = crate::control::router(Arc::clone(&app));

            // 2. Disabled CAT platform connection MUST skip remote fetch.
            let resp_disabled = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary?connection_id=cat-disabled-1")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_disabled.status(), StatusCode::OK);
            let v_disabled: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp_disabled.into_body(), usize::MAX)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(v_disabled["configured"], json!(false));
            assert_eq!(v_disabled["balance_ok"], json!(false));
            assert_eq!(
                upstream_hits.load(Ordering::SeqCst),
                0,
                "disabled CAT connection must not query remote CAT endpoints"
            );

            // 3. GET /api/cat-relay/config & /api/status return local bridge state immediately.
            let resp_relay_cfg = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_relay_cfg.status(), StatusCode::OK);
            let v_relay_cfg: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp_relay_cfg.into_body(), usize::MAX)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(v_relay_cfg["bound"], json!(false));
            assert_eq!(v_relay_cfg["private_bridge_paused"], json!(true));
            assert_eq!(v_relay_cfg["private_bridge_enabled_count"], json!(1));

            let resp_status = router
                .clone()
                .oneshot(
                    Request::get("/api/status")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_status.status(), StatusCode::OK);
            let v_status: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp_status.into_body(), usize::MAX)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(v_status["private_bridge_enabled_count"], json!(1));

            // 4. POST /api/config changing effective cat_relay.gateway_url origin clears global key + origin ref.
            let mut next_cfg = app.config.read().await.clone();
            next_cfg.cat_relay.gateway_url = "https://other-cat.example.com".to_owned();
            let resp_save_cfg = router
                .clone()
                .oneshot(
                    Request::post("/api/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(serde_json::to_string(&next_cfg).unwrap()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_save_cfg.status(), StatusCode::OK);
            assert_eq!(
                crate::keychain::get(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF).unwrap(),
                None,
                "changing effective cat_relay.gateway_url via POST /api/config must clear global CAT key"
            );
            assert_eq!(
                crate::keychain::get(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF).unwrap(),
                None,
                "changing effective cat_relay.gateway_url via POST /api/config must clear global CAT key origin"
            );

            server.abort();
        });
    });
}

#[test]
fn claude_messages_and_count_tokens_route_to_messages_and_cat_platform_self_free() {
    crate::testenv::with_temp_data_dir("claude-messages-routing", || {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            use axum::{body::Body, extract::Request, http::{HeaderMap, StatusCode}, routing::{get, post}, Json, Router};
            use serde_json::Value;
    use std::sync::Arc;
            use tokio::sync::Mutex;
            use tower::ServiceExt;

            let hits: Arc<Mutex<Vec<(String, Option<String>)>>> = Arc::new(Mutex::new(Vec::new()));
            let h1 = hits.clone();
            let h2 = hits.clone();

            let upstream_router = Router::new()
                .route(
                    "/v1/models",
                    get(|| async { Json(json!({"data": [{"id": "claude-sonnet-4-5"}]})) }),
                )
                .route(
                    "/v1/messages",
                    post(move |headers: HeaderMap, Json(body): Json<Value>| {
                        let hits = h1.clone();
                        async move {
                            assert!(headers.get("x-api-key").is_some(), "expected x-api-key header");
                            hits.lock()
                                .await
                                .push(("/v1/messages".into(), body["model"].as_str().map(str::to_owned)));
                            Json(json!({
                                "id": "msg_1",
                                "type": "message",
                                "role": "assistant",
                                "content": [{"type": "text", "text": "OK"}],
                                "usage": {"input_tokens": 5, "output_tokens": 2}
                            }))
                        }
                    }),
                )
                .route(
                    "/v1/messages/count_tokens",
                    post(move |headers: HeaderMap, Json(body): Json<Value>| {
                        let hits = h2.clone();
                        async move {
                            assert!(headers.get("x-api-key").is_some(), "expected x-api-key header");
                            hits.lock().await.push((
                                "/v1/messages/count_tokens".into(),
                                body["model"].as_str().map(str::to_owned),
                            ));
                            Json(json!({"input_tokens": 12}))
                        }
                    }),
                )
                .route(
                    "/market/api/buyer/models",
                    get(|| async {
                        Json(json!({
                            "currency": "USD",
                            "self_free": [{
                                "id": "my/claude-sonnet-4-5",
                                "canonical_model": "claude-sonnet-4-5",
                                "lane": "self_free",
                                "wires": ["messages"],
                                "online": true
                            }],
                            "market_paid": []
                        }))
                    }),
                );

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                axum::serve(listener, upstream_router).await.unwrap();
            });
            let origin = format!("http://{addr}");

            let app = App::open_for_mode(false).await.unwrap();
            let router = crate::control::router(app.clone());

            // 1. Add a Protocol::Messages connection
            let resp_msg_conn = router
                .clone()
                .oneshot(
                    Request::post("/api/connections")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "label": "Anthropic Direct",
                                "protocol": "messages",
                                "base": format!("{origin}/v1"),
                                "key": "sk-ant-test-key"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_msg_conn.status(), StatusCode::OK);

            // 2. Add a CatPlatform connection with self_free my/claude-sonnet-4-5 on wire=messages
            let resp_cat_conn = router
                .clone()
                .oneshot(
                    Request::post("/api/connections")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "label": "CAT 平台",
                                "protocol": "cat_platform",
                                "base": origin,
                                "key": "sk-cat-override-claude",
                                "cat_key_mode": "override"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_cat_conn.status(), StatusCode::OK);
            let cat_view: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp_cat_conn.into_body(), usize::MAX)
                    .await
                    .unwrap(),
            )
            .unwrap();
            let cat_claude_pin = cat_view["models"][0]["id"].as_str().unwrap().to_owned();

            // 3. Call /v1/messages & /v1/messages/count_tokens with bare model name (Protocol::Messages)
            let r1 = router
                .clone()
                .oneshot(
                    Request::post("/v1/messages")
                        .header("x-api-key", &app.api_token)
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"model": "claude-sonnet-4-5", "max_tokens": 16, "messages": [{"role": "user", "content": "hi"}]}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r1.status(), StatusCode::OK);

            let r2 = router
                .clone()
                .oneshot(
                    Request::post("/v1/messages/count_tokens")
                        .header("x-api-key", &app.api_token)
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"model": "claude-sonnet-4-5", "messages": [{"role": "user", "content": "hi"}]}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r2.status(), StatusCode::OK);

            // 4. Call /v1/messages with pinned CAT self_free my/claude-sonnet-4-5 -> 200 & model rewritten to my/claude-sonnet-4-5
            let r3 = router
                .clone()
                .oneshot(
                    Request::post("/v1/messages")
                        .header("x-api-key", &app.api_token)
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"model": cat_claude_pin, "max_tokens": 16, "messages": [{"role": "user", "content": "hi"}]}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r3.status(), StatusCode::OK);

            // 5. Call /v1/messages/count_tokens with pinned CAT model -> clean 404 (not 400 protocol mismatch)
            let r4 = router
                .clone()
                .oneshot(
                    Request::post("/v1/messages/count_tokens")
                        .header("x-api-key", &app.api_token)
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"model": cat_claude_pin, "messages": [{"role": "user", "content": "hi"}]}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r4.status(), StatusCode::NOT_FOUND);

            let recorded = hits.lock().await.clone();
            assert_eq!(
                recorded,
                vec![
                    ("/v1/messages".into(), Some("claude-sonnet-4-5".into())),
                    ("/v1/messages/count_tokens".into(), Some("claude-sonnet-4-5".into())),
                    ("/v1/messages".into(), Some("my/claude-sonnet-4-5".into())),
                ]
            );

            server.abort();
        });
    });
}

#[test]
fn unbind_clears_binding_resets_private_bridges_pauses_and_guards_active_requests() {
    crate::testenv::with_temp_data_dir("node-unbind-flow", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{body::Body, http::Request, http::StatusCode};
            use ed25519_dalek::SigningKey;
            use serde_json::{json, Value};
            use tower::ServiceExt;

            let app = App::open().await.unwrap();
            let router = crate::control::router(app.clone());
            let signing = SigningKey::from_bytes(&[88u8; 32]);
            let pub_b64 = B64.encode(signing.verifying_key().as_bytes());

            // 1. Idempotent when already unbound.
            let already_unbound = router
                .clone()
                .oneshot(
                    Request::post("/api/unbind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(already_unbound.status(), StatusCode::OK);
            let body: Value = serde_json::from_slice(
                &axum::body::to_bytes(already_unbound.into_body(), 1 << 20)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(body, json!({ "ok": true, "unbound": true }));

            // 2. Bind node, unpause, and enable private bridge on a connection.
            let bind_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/bind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": "http://127.0.0.1:4199",
                                "node_id": "node-unbind-test",
                                "node_secret": "sec-unbind-test",
                                "gateway_public_key": pub_b64,
                                "currency": "USD"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bind_resp.status(), StatusCode::OK);
            assert!(crate::keychain::get("node.binding").unwrap().is_some());
            app.set_paused(false).await.unwrap();
            assert!(!app.config.read().await.paused);

            crate::keychain::set(
                "node.model_connections",
                &json!([{
                    "id": "unbind-priv-conn",
                    "label": "OpenAI Official",
                    "base": "https://api.openai.com/v1/",
                    "protocol": "responses",
                    "models": ["gpt-5.3-codex"],
                    "key": "sk-test-official",
                    "enabled": true,
                    "private_bridge_enabled": true
                }])
                .to_string(),
            )
            .unwrap();

            // 3. Reject unbind with 409 Conflict while active requests are in flight.
            {
                let mut rt = app.runtime.write().await;
                rt.active = 2;
                rt.connection = "online".into();
            }
            let conflict_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/unbind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(conflict_resp.status(), StatusCode::CONFLICT);
            let conflict_body: Value = serde_json::from_slice(
                &axum::body::to_bytes(conflict_resp.into_body(), 1 << 20)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert!(
                conflict_body["error"]
                    .as_str()
                    .unwrap_or("")
                    .contains("请等待当前请求完成后再解绑"),
                "expected active-request drain message, got: {conflict_body}"
            );
            assert!(app.binding.read().await.is_some());
            assert!(crate::keychain::get("node.binding").unwrap().is_some());
            assert!(crate::connections::saved().unwrap()[0].private_bridge_enabled);

            // 4. Drain active requests -> unbind succeeds, clears persisted binding, resets private bridge, sets paused=true.
            app.runtime.write().await.active = 0;
            let unbind_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/unbind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(unbind_resp.status(), StatusCode::OK);
            let unbind_body: Value = serde_json::from_slice(
                &axum::body::to_bytes(unbind_resp.into_body(), 1 << 20)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(unbind_body, json!({ "ok": true, "unbound": true }));
            assert!(app.binding.read().await.is_none());
            assert!(crate::keychain::get("node.binding").unwrap().is_none());
            assert!(app.config.read().await.paused);
            assert_eq!(app.runtime.read().await.connection, "unbound");
            assert!(
                !crate::connections::saved().unwrap()[0].private_bridge_enabled,
                "unbind must reset private_bridge_enabled flags on all connections"
            );

            // 5. Verify /api/status reflects unbound state cleanly.
            let status_resp = router
                .clone()
                .oneshot(
                    Request::get("/api/status")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(status_resp.status(), StatusCode::OK);
            let status_json: Value = serde_json::from_slice(
                &axum::body::to_bytes(status_resp.into_body(), 1 << 20)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert!(status_json["binding"].is_null());
            assert_eq!(status_json["runtime"]["connection"], "unbound");
            assert_eq!(status_json["config"]["paused"], true);
            assert_eq!(status_json["private_bridge_enabled_count"], 0);

            // 6. Calling /api/unbind again is idempotent.
            let second_unbind = router
                .clone()
                .oneshot(
                    Request::post("/api/unbind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(second_unbind.status(), StatusCode::OK);

            // 7. Reopening App confirms persisted state survived restart.
            let reopened = App::open().await.unwrap();
            assert!(reopened.binding.read().await.is_none());
            assert!(reopened.config.read().await.paused);
        });
    });
}

#[test]
fn unbind_disconnects_active_gateway_websocket_immediately() {
    crate::testenv::with_temp_data_dir("node-unbind-ws-disconnect", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{body::Body, http::Request, http::StatusCode};
            use ed25519_dalek::SigningKey;
            use futures_util::StreamExt;
            use serde_json::json;
            use std::time::Duration;
            use tower::ServiceExt;

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let (ws_closed_tx, ws_closed_rx) = tokio::sync::oneshot::channel::<()>();
            let ws_closed_tx = std::sync::Arc::new(tokio::sync::Mutex::new(Some(ws_closed_tx)));

            let server = tokio::spawn(async move {
                use tokio::io::{AsyncReadExt, AsyncWriteExt};
                while let Ok((mut stream, _)) = listener.accept().await {
                    let ws_closed_tx = std::sync::Arc::clone(&ws_closed_tx);
                    tokio::spawn(async move {
                        let mut peek_buf = [0u8; 1024];
                        let n = match stream.peek(&mut peek_buf).await {
                            Ok(n) if n > 0 => n,
                            _ => return,
                        };
                        let head = String::from_utf8_lossy(&peek_buf[..n]).to_ascii_lowercase();
                        if head.contains("upgrade: websocket") {
                            if let Ok(mut ws) = tokio_tungstenite::accept_async(stream).await {
                                while let Some(msg) = ws.next().await {
                                    match msg {
                                        Ok(tokio_tungstenite::tungstenite::Message::Close(_))
                                        | Err(_) => break,
                                        Ok(_) => {}
                                    }
                                }
                                if let Some(tx) = ws_closed_tx.lock().await.take() {
                                    let _ = tx.send(());
                                }
                            }
                        } else {
                            let mut req_buf = [0u8; 4096];
                            let _ = stream.read(&mut req_buf).await;
                            let _ = stream
                                .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}")
                                .await;
                            let _ = stream.shutdown().await;
                        }
                    });
                }
            });

            let app = App::open().await.unwrap();
            let router = crate::control::router(app.clone());
            let signing = SigningKey::from_bytes(&[91u8; 32]);
            let pub_b64 = B64.encode(signing.verifying_key().as_bytes());

            let bind_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/bind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "gateway_url": format!("http://{addr}"),
                                "node_id": "node-ws-unbind",
                                "node_secret": "sec-ws-unbind",
                                "gateway_public_key": pub_b64,
                                "currency": "USD"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bind_resp.status(), StatusCode::OK);

            let supervisor = tokio::spawn(crate::gateway::supervise(app.clone()));

            // Wait for supervisor to reach online state.
            let online_ok = tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    if app.runtime.read().await.connection == "online" {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(25)).await;
                }
            })
            .await
            .is_ok();
            assert!(online_ok, "gateway supervisor did not reach online state");

            // Trigger /api/unbind -> active WS must close promptly and transition to unbound with no error.
            let unbind_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/unbind")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(unbind_resp.status(), StatusCode::OK);

            tokio::time::timeout(Duration::from_secs(3), ws_closed_rx)
                .await
                .expect("WS server did not observe prompt disconnect after /api/unbind")
                .expect("ws_closed channel dropped");

            // Give supervisor loop a brief moment to settle in unbound state.
            tokio::time::sleep(Duration::from_millis(50)).await;
            {
                let rt = app.runtime.read().await;
                assert_eq!(rt.connection, "unbound");
                assert!(rt.last_error.is_empty(), "unexpected last_error: {}", rt.last_error);
            }

            supervisor.abort();
            server.abort();
        });
    });
}

#[test]
fn personal_desktop_webui_excludes_seller_market_and_preserves_personal_capabilities() {
    let default_cfg = crate::config::Config::default();
    assert_eq!(
        default_cfg.name, "ModelCat",
        "Config::default().name must be ModelCat"
    );
    assert!(
        default_cfg.paused,
        "personal client config must default paused=true"
    );
    assert!(
        !default_cfg.private_bridge_paused,
        "personal client config must default private_bridge_paused=false"
    );

    let index_html = include_str!("../web/index.html");
    let navigation_js = include_str!("../web/navigation.js");
    let vm_html = include_str!("../web/vm.html");
    let desktop_js = include_str!("../web/desktop.js");
    let connections_js = include_str!("../web/connections.js");
    let visuals_js = include_str!("../web/visuals.js");
    let request_history_js = include_str!("../web/request-history.js");

    let forbidden_ui_triggers = [
        "申请提现",
        "一键接单",
        "服务节点",
        "卖家钱包",
        "卖家中心",
        "收益与记录",
        "管理收款方式",
        "平台接单",
        "可接单",
        "公开市场",
        "付费池",
        "回退",
        "sing-box",
        "WSS",
        "MSP",
        "仅本人",
        "my/<model>",
        "my/&lt;model&gt;",
        "0 元 Token",
        "window.confirm",
        "window.alert",
        "window.prompt",
    ];
    let assets = [
        ("index.html", index_html),
        ("navigation.js", navigation_js),
        ("vm.html", vm_html),
        ("desktop.js", desktop_js),
        ("connections.js", connections_js),
        ("visuals.js", visuals_js),
        ("request-history.js", request_history_js),
    ];
    for (name, content) in assets {
        for forbidden in forbidden_ui_triggers {
            assert!(
                !content.contains(forbidden),
                "web asset {name} must not contain retired seller/jargon token {forbidden:?}"
            );
        }
    }

    // Required personal self-use capabilities must remain intact.
    for required in [
        "概览",
        "模型来源",
        "启动器",
        "请求记录",
        "远程访问",
        "不扣 CAT 余额",
        "固定出口",
        "账户余额",
        "可用余额",
    ] {
        assert!(
            index_html.contains(required) || navigation_js.contains(required),
            "personal client WebUI missing required capability text {required:?}"
        );
    }
    assert!(
        connections_js.contains("'my/'") || connections_js.contains("\"my/\""),
        "connections.js must preserve dynamic my/<model> copy pill helper"
    );
    for required_nav in ["overview", "requests", "models", "egress", "remote", "local", "terminal", "settings", "network"] {
        assert!(
            navigation_js.contains(&format!("id: '{required_nav}'"))
                || navigation_js.contains(&format!("id: \"{required_nav}\"")),
            "navigation.js missing required personal route {required_nav:?}"
        );
    }
    for retired_nav in [
        "id: 'seller'",
        "id: \"seller\"",
        "id: 'billing'",
        "id: \"billing\"",
        "id: 'earnings'",
        "id: \"earnings\"",
    ] {
        assert!(
            !navigation_js.contains(retired_nav),
            "navigation.js must not register retired route {retired_nav:?}"
        );
    }
}

#[test]
fn sidebar_cat_pill_guards_overflow_and_formats_compact_balances() {
    let workspace_css = include_str!("../web/workspace.css");
    let desktop_js = include_str!("../web/desktop.js");
    let navigation_js = include_str!("../web/navigation.js");

    assert!(
        navigation_js.contains("sidebar-footer-row")
            && navigation_js.contains("sidebar-cat-dot")
            && navigation_js.contains("sidebar-cat-label")
            && navigation_js.contains("sidebar-cat-value")
            && navigation_js.contains("sidebar-settings-btn")
            && navigation_js.contains("sidebar-update-dot"),
        "navigation.js must render single-row compact sidebar footer with status dot, label, value, settings icon button, and update dot"
    );
    for dead_symbol in [
        "sidebar-cat-avatar",
        "sidebar-cat-monogram",
        "sidebar-cat-icon",
        "extractSidebarCatMonogram",
    ] {
        assert!(
            !navigation_js.contains(dead_symbol)
                && !desktop_js.contains(dead_symbol)
                && !workspace_css.contains(dead_symbol),
            "dead avatar/monogram symbol {dead_symbol:?} must be completely removed"
        );
    }

    let dot_block = workspace_css
        .split(".sidebar-cat-dot {")
        .nth(1)
        .and_then(|rest| rest.split('}').next())
        .expect("workspace.css must define .sidebar-cat-dot");
    for required_rule in [
        "flex-shrink: 0;",
        "border-radius: 999px;",
        "background: transparent;",
    ] {
        assert!(
            dot_block.contains(required_rule),
            ".sidebar-cat-dot missing rule {required_rule:?}"
        );
    }

    let footer_row_block = workspace_css
        .split(".sidebar-footer-row {")
        .nth(1)
        .and_then(|rest| rest.split('}').next())
        .expect("workspace.css must define .sidebar-footer-row");
    assert!(
        footer_row_block.contains("flex-wrap: nowrap;")
            && footer_row_block.contains("min-width: 0;"),
        ".sidebar-footer-row must stay single-row without wrapping"
    );

    let label_block = workspace_css
        .split(".sidebar-cat-label {")
        .nth(1)
        .and_then(|rest| rest.split('}').next())
        .expect("workspace.css must define .sidebar-cat-label");
    for required_rule in [
        "flex: 1 1 auto;",
        "min-width: 0;",
        "overflow: hidden;",
        "text-overflow: ellipsis;",
        "white-space: nowrap;",
    ] {
        assert!(
            label_block.contains(required_rule),
            ".sidebar-cat-label missing truncation guard {required_rule:?}"
        );
    }

    let value_block = workspace_css
        .split(".sidebar-cat-value {")
        .nth(1)
        .and_then(|rest| rest.split('}').next())
        .expect("workspace.css must define .sidebar-cat-value");
    for required_rule in [
        "flex: 0 0 auto;",
        "flex-shrink: 0;",
        "white-space: nowrap;",
        "font-variant-numeric: tabular-nums;",
    ] {
        assert!(
            value_block.contains(required_rule),
            ".sidebar-cat-value missing unclipped balance rule {required_rule:?}"
        );
    }

    let compact_fn = desktop_js
        .split("function formatCompactCatBalance(")
        .nth(1)
        .and_then(|rest| {
            rest.split_once("\n  }\n")
                .or_else(|| rest.split_once("\n}\n"))
                .map(|(body, _)| body)
        })
        .expect("desktop.js must define formatCompactCatBalance");
    assert!(
        compact_fn.contains("abs < 1000") || compact_fn.contains("abs < 1e3"),
        "formatCompactCatBalance must compact balances >= 1000 to prevent overflow in compact footer"
    );
    for suffix in ["K", "M", "B", "T"] {
        assert!(
            compact_fn.contains(&format!("suffix: '{suffix}'"))
                || compact_fn.contains(&format!("suffix: \"{suffix}\"")),
            "formatCompactCatBalance must compact large balances with suffix {suffix}"
        );
    }

    let pill_fn = desktop_js
        .split("function renderSidebarCatPill()")
        .nth(1)
        .and_then(|rest| {
            rest.split_once("\n  }\n")
                .or_else(|| rest.split_once("\n}\n"))
                .map(|(body, _)| body)
        })
        .expect("desktop.js must define renderSidebarCatPill");
    assert!(
        pill_fn.contains("summary.display_name"),
        "renderSidebarCatPill must propagate summary.display_name"
    );
    assert!(
        pill_fn.contains("cleanName || \"CAT\"") || pill_fn.contains("cleanName || 'CAT'"),
        "renderSidebarCatPill must fall back to 'CAT' when display_name is absent"
    );
    assert!(
        pill_fn.contains("pill.title = detailLabel;"),
        "connected sidebar balance pill must expose full exact balance in title"
    );
    assert!(
        pill_fn.contains("formatHostCatBalanceAmount(eff, currency)"),
        "connected sidebar balance pill tooltip must format exact balance"
    );
    assert!(
        !workspace_css.contains(".cat-model-badge + .cat-model-badge::before"),
        "expanded CAT model badges must use clean gap spacing without middle-dot pseudo-elements"
    );
    let connections_js = include_str!("../web/connections.js");
    assert!(
        !connections_js.contains("$0 Token（仅流量费）"),
        "expanded CAT self-free model rows must omit repetitive '$0 Token（仅流量费）' copy"
    );
}

#[test]
fn ia_egress_top_level_and_client_debug_in_models() {
    let navigation_js = include_str!("../web/navigation.js");
    let vm_html = include_str!("../web/vm.html");
    let desktop_js = include_str!("../web/desktop.js");
    let index_html = include_str!("../web/index.html");
    let request_history_js = include_str!("../web/request-history.js");
    let workspace_css = include_str!("../web/workspace.css");
    let embedded_terminal_rs = include_str!("embedded_terminal.rs");
    let control_rs = concat!(
        include_str!("control/mod.rs"),
        include_str!("control/accounts_api.rs"),
        include_str!("control/assets.rs"),
        include_str!("control/auth.rs"),
        include_str!("control/bridge_api.rs"),
        include_str!("control/cat_api.rs"),
        include_str!("control/cat_check_api.rs"),
        include_str!("control/launcher_api.rs"),
        include_str!("control/local_router.rs"),
        include_str!("control/status.rs"),
        include_str!("control/terminal_api.rs"),
        include_str!("control/terminal_clipboard.rs"),
        include_str!("control/terminal_files.rs"),
        include_str!("control/terminal_ws.rs"),
    );

    // 1. Sidebar groups & order: 运行 -> 工作台 (模型来源 -> 启动器 -> 终端) -> 网络 (固定出口)
    let idx_group_run = navigation_js
        .find("['run', '运行']")
        .or_else(|| navigation_js.find("[\"run\", \"运行\"]"))
        .expect("navigation.js missing run group");
    let idx_group_models = navigation_js
        .find("['models', '工作台']")
        .or_else(|| navigation_js.find("[\"models\", \"工作台\"]"))
        .expect("navigation.js missing models group");
    let idx_group_network = navigation_js
        .find("['network', '网络']")
        .or_else(|| navigation_js.find("[\"network\", \"网络\"]"))
        .expect("navigation.js missing network group");
    assert!(
        idx_group_run < idx_group_models && idx_group_models < idx_group_network,
        "sidebar group definitions must be ordered 运行 -> 工作台 -> 网络"
    );

    let idx_models = navigation_js
        .find("id: 'models'")
        .or_else(|| navigation_js.find("id: \"models\""))
        .expect("navigation.js missing models");
    let idx_local = navigation_js
        .find("id: 'local'")
        .or_else(|| navigation_js.find("id: \"local\""))
        .expect("navigation.js missing local");
    let idx_terminal = navigation_js
        .find("id: 'terminal'")
        .or_else(|| navigation_js.find("id: \"terminal\""))
        .expect("navigation.js missing terminal");
    let idx_egress = navigation_js
        .find("{ id: 'egress', group: 'network', label: '固定出口', icon: 'shield', host: desktop }")
        .or_else(|| {
            navigation_js.find(
                "{ id: \"egress\", group: \"network\", label: \"固定出口\", icon: \"shield\", host: desktop }",
            )
        })
        .expect("navigation.js missing top-level egress nav item in network group");
    let idx_remote = navigation_js
        .find("{ id: 'remote', group: 'network', label: '远程访问', icon: 'network', host: desktop }")
        .or_else(|| {
            navigation_js.find(
                "{ id: \"remote\", group: \"network\", label: \"远程访问\", icon: \"network\", host: desktop }",
            )
        })
        .expect("navigation.js missing top-level remote nav item in network group");
    assert!(
        idx_models < idx_local && idx_local < idx_terminal && idx_terminal < idx_egress && idx_egress < idx_remote,
        "sidebar order must place 工作台 (模型来源 -> 启动器 -> 终端) before 网络 (固定出口 -> 远程访问)"
    );

    // 2. Host desktop shell (vm.html): #host-egress-panel inside #egress, #host-cat-bridge-card inside #remote, and 3-tab #settings
    let egress_pane = vm_html
        .split("<div id=\"egress\" hidden>")
        .nth(1)
        .and_then(|rest| rest.split("<div id=\"remote\" hidden>").next())
        .expect("vm.html must contain top-level #egress pane before #remote");
    assert!(
        egress_pane.contains("id=\"host-egress-panel\""),
        "vm.html #egress pane must host unified single-card #host-egress-panel"
    );
    assert!(
        egress_pane.contains("id=\"host-egress-proxy-row\"")
            && !egress_pane.contains("id=\"host-egress-proxy-panel\""),
        "vm.html #egress pane must merge local proxy into #host-egress-panel without a redundant second card"
    );
    assert!(
        egress_pane.contains("id=\"host-egress-scope-panel\"")
            && egress_pane.contains("id=\"host-egress-terminal-default\"")
            && egress_pane.contains("id=\"host-egress-goto-models\""),
        "vm.html #egress pane must include 使用范围 card with global terminal default switch and 模型来源 link"
    );
    assert!(
        !index_html.contains("id=\"cat-egress-proxy-panel\"")
            && index_html.contains("id=\"cat-egress-proxy-row\"")
            && index_html.contains("id=\"cat-egress-scope-panel\"")
            && index_html.contains("id=\"cat-egress-terminal-default\"")
            && !index_html.contains("id=\"launcher-embedded-proxy-box\"")
            && !index_html.contains("id=\"term-ql-proxy-box\"")
            && index_html.contains("id=\"term-proxy-popover\""),
        "index.html must consolidate fixed-egress toggle onto egress page and expose clickable terminal proxy popover"
    );
    let remote_pane = vm_html
        .split("<div id=\"remote\" hidden>")
        .nth(1)
        .and_then(|rest| rest.split("<div id=\"settings\" hidden>").next())
        .expect("vm.html must contain top-level #remote pane before #settings");
    assert!(
        remote_pane.contains("id=\"host-cat-bridge-card\"")
            && remote_pane.contains("id=\"host-cat-bridge-title\">远程访问</h2>"),
        "vm.html #remote pane must house #host-cat-bridge-card"
    );
    let settings_pane = vm_html
        .split("<div id=\"settings\" hidden>")
        .nth(1)
        .and_then(|rest| rest.split("<section id=\"offline\"").next())
        .expect("vm.html must contain #settings pane");
    assert!(
        !settings_pane.contains("id=\"settings-tab-network\"")
            && !settings_pane.contains("id=\"settings-panel-network\"")
            && !settings_pane.contains("id=\"settings-egress-redirect\"")
            && !settings_pane.contains("id=\"host-egress-panel\"")
            && !settings_pane.contains("id=\"host-cat-bridge-card\""),
        "vm.html #settings must drop 网络与代理 tab, redirect banner, and keep egress/remote top-level"
    );
    assert!(
        settings_pane.contains(">CAT 账号</button>")
            && settings_pane.contains(">通用</button>")
            && settings_pane.contains(">软件更新</button>")
            && !settings_pane.contains("通用与运行")
            && !settings_pane.contains("网络与代理"),
        "vm.html #settings must expose exactly 3 crisp tabs: CAT 账号, 通用, 软件更新"
    );
    let settings_general = settings_pane
        .split("id=\"settings-panel-general\"")
        .nth(1)
        .and_then(|rest| rest.split("id=\"settings-panel-update\"").next())
        .expect("vm.html must contain #settings-panel-general");
    assert!(
        settings_general.contains("id=\"host-upstream-proxy-panel\"")
            && settings_general.contains("<details class=\"desktop-panel preference-group settings-advanced\" id=\"host-advanced-panel\">")
            && settings_general.contains(">编辑</button>"),
        "#settings-panel-general must house 默认上游代理, collapsed 高级设置, and crisp 编辑 trigger"
    );
    assert!(
        desktop_js.contains("if (message.action === 'egress')")
            || desktop_js.contains("if (message.action === \"egress\")"),
        "desktop.js must handle iframe postMessage action 'egress'"
    );
    assert!(
        desktop_js.contains("if (message.action === 'remote')")
            || desktop_js.contains("if (message.action === \"remote\")"),
        "desktop.js must handle iframe postMessage action 'remote'"
    );
    assert!(
        desktop_js.contains("invoke('host_terminal_proxy_status')")
            || desktop_js.contains("invoke(\"host_terminal_proxy_status\")"),
        "desktop.js must query existing local proxy status via host_terminal_proxy_status"
    );

    // 3. Standalone web mode (index.html): #egress-page exists, bottom .local-access card removed, replaced by top 接入客户端 + #local-client-connect-drawer
    assert!(
        index_html.contains("id=\"egress-page\"") && index_html.contains("data-tab-pane=\"egress\""),
        "index.html must include standalone egress tab pane"
    );
    let models_pane = index_html
        .split("<section class=\"connections-panel\" data-tab-pane=\"models\"")
        .nth(1)
        .and_then(|rest| rest.split("id=\"egress-page\"").next())
        .expect("index.html must contain models pane");
    assert!(
        !models_pane.contains("id=\"local-access-title\"")
            && !models_pane.contains("class=\"local-access\"")
            && models_pane.contains("id=\"open-client-connect-btn\"")
            && models_pane.contains(">接入客户端</button>")
            && models_pane.contains(">添加来源</button>"),
        "模型来源 (#models) must replace permanent bottom local-access card with top 接入客户端 + 添加来源 actions"
    );
    let local_pane = index_html
        .split("<div class=\"launcher-stack\" id=\"agy-launcher\" data-tab-pane=\"local\"")
        .nth(1)
        .and_then(|rest| rest.split("id=\"terminal-workspace\"").next())
        .expect("index.html must contain local launcher pane");
    assert!(
        !local_pane.contains("local-access-title") && !local_pane.contains("class=\"local-access\""),
        "启动器 (#local) must not contain 客户端接入与模型调试"
    );
    assert!(
        index_html.contains("window.modelcatOpenTrial = (trigger = null) => {\n    window.modelcatConnections.openTrial(trigger);"),
        "window.modelcatOpenTrial must open #model-trial-drawer directly without #local-test"
    );
    assert!(
        index_html.contains("if (currentPage === 'models') maskLocalKey();"),
        "leaving models tab must re-mask local gateway key"
    );

    // 4. Backend error/status copy references 左侧「固定出口」 instead of old Settings path
    assert!(
        embedded_terminal_rs.contains("左侧「固定出口」")
            && !embedded_terminal_rs.contains("设置 → AI"),
        "embedded_terminal.rs must reference 左侧「固定出口」"
    );
    assert!(
        control_rs.contains("左侧「固定出口」")
            && !control_rs.contains("设置 → AI"),
        "control.rs must reference 左侧「固定出口」"
    );

    // 5. Codex-audited regressions stay fixed & calm empty history state
    assert!(
        request_history_js.contains("history-empty-sub")
            && request_history_js.contains("调用模型后，请求记录会显示在这里。")
            && request_history_js.contains("添加来源")
            && request_history_js.contains("清除筛选")
            && !request_history_js.contains("调试模型")
            && !request_history_js.contains("window.modelcatNavigateTo?.('local')")
            && !request_history_js.contains("window.modelcatNavigateTo?.(\"local\")"),
        "request-history.js empty state must omit redundant 调试模型 CTA and show calm secondary hint while keeping 添加来源 and 清除筛选"
    );
    assert!(
        workspace_css.contains("#host-egress-offline")
            && workspace_css.contains("#host-egress-start-btn"),
        "workspace.css must style #host-egress-offline banner and #host-egress-start-btn"
    );
    assert!(
        index_html.contains("!document.hidden && !workspaceHidden"),
        "refreshActivity must pause polling while desktop guest iframe is hidden"
    );
    assert!(
        desktop_js.contains("hostCatRelayLoadSeq++;\n        hostCatRelayLoading = false;")
            || desktop_js.contains("hostCatRelayLoadSeq++;\n      hostCatRelayLoading = false;"),
        "desktop.js must clear hostCatRelayLoading when invalidating an in-flight load"
    );
}

#[test]
fn personal_only_enforces_pause_blocks_public_jobs_and_allows_private_bridge_toggles() {
    use axum::{
        body::{to_bytes, Body},
        http::{Request, StatusCode},
    };
    use serde_json::Value;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("personal-only-guard", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = App::open_with_options(false, true).await.unwrap();
            assert!(app.personal_only);
            let router = crate::control::router(app.clone());

            // 1. POST /api/pause {paused: false} must be rejected with HTTP 400.
            let unpause_resp = router
                .clone()
                .oneshot(
                    Request::post("/api/pause")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({"paused": false}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(unpause_resp.status(), StatusCode::BAD_REQUEST);
            let unpause_body: Value = serde_json::from_slice(
                &to_bytes(unpause_resp.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert!(
                unpause_body["error"]
                    .as_str()
                    .unwrap_or("")
                    .contains("桌面个人版仅支持个人使用，不支持公开接单"),
                "unexpected error: {unpause_body}"
            );
            assert!(app.config.read().await.paused);

            // 2. POST /api/config with explicit paused=false must be rejected with HTTP 400.
            let cfg_unpause = router
                .clone()
                .oneshot(
                    Request::post("/api/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "name": "ModelCat",
                                "paused": false,
                                "concurrency": 4,
                                "offers": [],
                                "upstream_proxy": "auto",
                                "proxy_mode": "rules",
                                "claude_api_direct": false
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(cfg_unpause.status(), StatusCode::BAD_REQUEST);
            let cfg_err: Value = serde_json::from_slice(
                &to_bytes(cfg_unpause.into_body(), 16384).await.unwrap(),
            )
            .unwrap();
            assert!(
                cfg_err["error"]
                    .as_str()
                    .unwrap_or("")
                    .contains("桌面个人版不支持公开接单"),
                "unexpected error: {cfg_err}"
            );
            assert!(app.config.read().await.paused);

            // 3. POST /api/config without paused keeps paused=true and saves unrelated settings.
            let cfg_ok = router
                .clone()
                .oneshot(
                    Request::post("/api/config")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "name": "ModelCat",
                                "concurrency": 5,
                                "offers": [],
                                "upstream_proxy": "off",
                                "proxy_mode": "rules",
                                "claude_api_direct": false
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(cfg_ok.status(), StatusCode::OK);
            {
                let cfg = app.config.read().await;
                assert!(cfg.paused);
                assert_eq!(cfg.concurrency, 5);
                assert_eq!(cfg.upstream_proxy, "off");
            }

            // 4. PUT /api/private-bridge/pause toggles independently of personal_only.
            for target_paused in [true, false] {
                let pb_resp = router
                    .clone()
                    .oneshot(
                        Request::put("/api/private-bridge/pause")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"paused": target_paused}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(pb_resp.status(), StatusCode::OK);
                assert_eq!(app.config.read().await.private_bridge_paused, target_paused);
                assert!(app.config.read().await.paused);
            }

            // 5. Public market jobs are rejected fail-closed even if config.paused were flipped in memory.
            let signer = SigningKey::generate(&mut rand::rngs::OsRng);
            let binding = Binding {
                gateway_url: "http://127.0.0.1:3000".into(),
                node_id: "n-personal".into(),
                node_secret: "secret-personal".into(),
                gateway_public_key: B64.encode(signer.verifying_key().to_bytes()),
                currency: "USD".into(),
                owner_user_id: None,
                node_name: None,
            };
            *app.binding.write().await = Some(binding);
            crate::keychain::set(
                "node.model_connections",
                &json!([{
                    "id": "openai-personal",
                    "label": "OpenAI Official",
                    "base": "https://api.openai.com/v1/",
                    "protocol": "responses",
                    "models": ["gpt-5"],
                    "key": "sk-personal",
                    "enabled": true
                }])
                .to_string(),
            )
            .unwrap();
            let upstream_id = crate::connections::saved().unwrap()[0].model_id(0);
            {
                let mut cfg = app.config.write().await;
                cfg.paused = false;
                cfg.offers.push(Offer {
                    model: "gpt-5".into(),
                    provider: "custom".into(),
                    upstream_model: upstream_id.clone(),
                    input_price_per_m: "1".into(),
                    output_price_per_m: "2".into(),
                    enabled: true,
                    wire: "responses".into(),
                    use_platform_bid: false,
                    source_kind: "openai_api".into(),
                });
            }
            assert!(
                app.available_models().await.is_empty(),
                "personal_only must never advertise public market models"
            );
            let exp = crate::state::now() + 120;
            let quota_sig = B64.encode(
                signer
                    .sign(format!("task-personal|{upstream_id}|100|{exp}").as_bytes())
                    .to_bytes(),
            );
            let payload = json!({
                "id": "task-personal",
                "task_id": "task-personal",
                "quota_sig": quota_sig,
                "model": upstream_id,
                "exp": exp,
                "budget_tokens": 100,
                "stream": true,
                "upstream": {
                    "provider": "custom",
                    "method": "POST",
                    "url": "https://api.openai.com/v1/responses",
                    "headers": {},
                    "body_b64": B64.encode(b"{}")
                }
            });
            let raw = serde_json::to_vec(&payload).unwrap();
            let sig = B64.encode(signer.sign(&raw).to_bytes());
            let err = verify_job(
                &app,
                "task-personal",
                SignedJob {
                    request_b64: B64.encode(&raw),
                    signature: sig,
                    public_model: "gpt-5".into(),
                    affinity_key: None,
                },
            )
            .await
            .unwrap_err();
            assert!(
                err.to_string().contains("desktop personal mode"),
                "expected personal_only rejection, got: {err}"
            );

            // 6. Egress error sanitizer strips internal jargon cleanly.
            let clean_sb = crate::cat_relay::sanitize_egress_user_error("启动 sing-box 进程失败：No such file");
            assert!(!clean_sb.contains("sing-box"), "got: {clean_sb}");
            let clean_anytls = crate::cat_relay::sanitize_egress_user_error("invalid CAT egress profile payload: anytls.server is empty");
            assert!(!clean_anytls.contains("anytls.server"), "got: {clean_anytls}");
            let clean_fb = crate::cat_relay::sanitize_egress_user_error("未允许回退中继");
            assert!(!clean_fb.contains("回退"), "got: {clean_fb}");
        });
    });
}

#[test]
fn cat_platform_account_summary_syncs_global_models_and_preserves_override() {
    crate::testenv::with_temp_data_dir("cat-summary-model-sync", || {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            use crate::state::App;
            use axum::{
                body::Body,
                http::{HeaderMap, Request, StatusCode},
                response::IntoResponse,
                routing::get,
                Json, Router,
            };
            use serde_json::{json, Value};
            use std::sync::{
                atomic::{AtomicUsize, Ordering},
                Arc,
            };
            use tower::ServiceExt;

            let phase = Arc::new(AtomicUsize::new(0));
            let phase_models = Arc::clone(&phase);

            let gw_router = Router::new()
                .route(
                    "/market/api/balance",
                    get(|| async {
                        Json(json!({
                            "currency": "USD",
                            "balance_usd": 25.0,
                            "remaining": 20.0
                        }))
                        .into_response()
                    }),
                )
                .route(
                    "/market/api/buyer/models",
                    get(move |headers: HeaderMap| {
                        let phase_ref = Arc::clone(&phase_models);
                        async move {
                            let auth = headers
                                .get("authorization")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("");
                            if auth == "Bearer sk-override-key-999" {
                                return Json(json!({
                                    "currency": "USD",
                                    "allow_paid_fallback": true,
                                    "self_free": [],
                                    "market_paid": [
                                        {"id": "override-live-model", "canonical_model": "override-live-model", "wire": "responses"}
                                    ]
                                }))
                                .into_response();
                            }
                            if auth != "Bearer sk-global-key-111" {
                                return StatusCode::UNAUTHORIZED.into_response();
                            }
                            match phase_ref.load(Ordering::SeqCst) {
                                0 => Json(json!({
                                    "currency": "USD",
                                    "allow_paid_fallback": true,
                                    "self_free": [],
                                    "market_paid": []
                                }))
                                .into_response(),
                                _ => Json(json!({
                                    "currency": "USD",
                                    "allow_paid_fallback": true,
                                    "self_free": [
                                        {"id": "my/gpt-5.4", "canonical_model": "gpt-5.4", "wire": "responses"}
                                    ],
                                    "market_paid": [
                                        {"id": "claude-sonnet-4", "canonical_model": "claude-sonnet-4", "wire": "messages", "ask_input_micros_per_m": 3000000, "ask_output_micros_per_m": 15000000},
                                        {"id": "gemini-2.5-pro", "canonical_model": "gemini-2.5-pro", "wire": "gemini"}
                                    ]
                                }))
                                .into_response(),
                            }
                        }
                    }),
                );

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let server = tokio::spawn(async move {
                let _ = axum::serve(listener, gw_router).await;
            });

            let app = App::open().await.unwrap();
            {
                let mut cfg = app.config.write().await;
                cfg.cat_relay.gateway_url = origin.clone();
            }
            crate::keychain::set(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF, "sk-global-key-111")
                .unwrap();
            crate::keychain::set(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF, &origin)
                .unwrap();

            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "cat-global-1",
                        "label": "CAT 平台",
                        "base": origin,
                        "protocol": "cat_platform",
                        "models": [],
                        "cat_models": [],
                        "key": "",
                        "cat_key_mode": "global",
                        "enabled": true,
                        "private_bridge_enabled": false
                    },
                    {
                        "id": "cat-override-1",
                        "label": "CAT 独立买家",
                        "base": origin,
                        "protocol": "cat_platform",
                        "models": ["override-cached-model"],
                        "cat_models": [
                            {
                                "route_id": "market_paid:override-cached-model:responses",
                                "model": "override-cached-model",
                                "invoke_model": "override-cached-model",
                                "wire": "responses",
                                "source": "market_paid",
                                "online": true,
                                "available": true,
                                "currency": "USD"
                            }
                        ],
                        "key": "",
                        "cat_key_mode": "override",
                        "enabled": true,
                        "private_bridge_enabled": false
                    }
                ])
                .to_string(),
            )
            .unwrap();
            crate::keychain::set(
                &crate::connections::cat_platform_key_ref("cat-override-1"),
                "sk-override-key-999",
            )
            .unwrap();

            let router = crate::control::router(Arc::clone(&app));

            // 1. Phase 0: 0 online models -> no change needed, models_synced is false.
            let resp0 = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp0.status(), StatusCode::OK);
            let v0: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp0.into_body(), usize::MAX)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(v0["models_synced"], json!(false));
            assert_eq!(v0["self_free_count"], json!(0));
            assert_eq!(v0["market_paid_count"], json!(0));

            let global_before = crate::connections::find_by_id("cat-global-1").unwrap();
            assert!(global_before.cat_models.is_empty());

            // 2. Phase 1: CAT gateway now serves 3 online models (1 self_free + 2 market_paid).
            phase.store(1, Ordering::SeqCst);
            let resp1 = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp1.status(), StatusCode::OK);
            let v1: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp1.into_body(), usize::MAX)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(v1["models_synced"], json!(true));
            assert_eq!(v1["self_free_count"], json!(1));
            assert_eq!(v1["market_paid_count"], json!(2));

            let global_after = crate::connections::find_by_id("cat-global-1").unwrap();
            assert_eq!(global_after.cat_models.len(), 3);
            assert_eq!(
                global_after.models,
                vec![
                    "gpt-5.4".to_owned(),
                    "claude-sonnet-4".to_owned(),
                    "gemini-2.5-pro".to_owned()
                ]
            );
            assert_eq!(global_after.cat_models[0].invoke_model, "my/gpt-5.4");

            // Override-key connection MUST NOT be overwritten!
            let override_after = crate::connections::find_by_id("cat-override-1").unwrap();
            assert_eq!(override_after.models, vec!["override-cached-model".to_owned()]);
            assert_eq!(override_after.cat_models.len(), 1);
            assert_eq!(override_after.cat_models[0].model, "override-cached-model");

            // 3. Repeat in phase 1 -> models unchanged, models_synced is false (no redundant write).
            let resp2 = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp2.status(), StatusCode::OK);
            let v2: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp2.into_body(), usize::MAX)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(v2["models_synced"], json!(false));

            // 4. Querying summary for the override connection MUST NOT mutate global or override cached models.
            let resp3 = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary?connection_id=cat-override-1")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp3.status(), StatusCode::OK);
            let v3: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp3.into_body(), usize::MAX)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(v3["models_synced"], json!(false));
            let global_still = crate::connections::find_by_id("cat-global-1").unwrap();
            assert_eq!(global_still.cat_models.len(), 3);
            let override_still = crate::connections::find_by_id("cat-override-1").unwrap();
            assert_eq!(override_still.models, vec!["override-cached-model".to_owned()]);

            server.abort();
        });
    });
}

#[test]
fn parse_cat_platform_remote_summary_counts_only_online_routable_models() {
    use serde_json::json;

    // 1. Native self_free / market_paid lanes: exclude online=false, paused=true, available=false;
    //    keep online=true and omitted online for backwards compatibility.
    let native = crate::connections::parse_cat_platform_remote_summary(
        None,
        Some(&json!({
            "currency": "USD",
            "allow_paid_fallback": true,
            "self_free": [
                {"id": "my/gpt-5.4", "online": true},
                {"id": "my/legacy-omitted"},
                {"id": "my/offline-self", "online": false},
                {"id": "my/paused-self", "online": true, "paused": true},
                {"id": "my/unavailable-self", "online": true, "available": false}
            ],
            "market_paid": [
                {"id": "gpt-5.4", "online": true},
                {"id": "claude-sonnet-4"},
                {"id": "gemini-2.5-pro", "online": true, "available": true},
                {"id": "offline-priced-1", "online": false},
                {"id": "offline-priced-2", "online": false, "available": false},
                {"id": "paused-priced", "paused": true}
            ]
        })),
    );
    assert_eq!(native.self_free_count, 2);
    assert_eq!(native.market_paid_count, 3);
    assert_eq!(native.models.as_ref().map(|m| m.len()), Some(11));

    // 2. Fallback models/data array: same online/routable filtering.
    let fallback = crate::connections::parse_cat_platform_remote_summary(
        None,
        Some(&json!({
            "models": [
                {"id": "my/self-online", "online": true},
                {"id": "my/self-offline", "online": false},
                {"id": "paid-online", "online": true},
                {"id": "paid-omitted"},
                {"id": "paid-offline", "online": false},
                {"id": "paid-paused", "paused": true}
            ]
        })),
    );
    assert_eq!(fallback.self_free_count, 1);
    assert_eq!(fallback.market_paid_count, 2);

    // 3. Malformed payload with non-array lane keys must NOT parse as an empty catalog
    //    (otherwise a malformed 200 response would wipe saved CAT platform routes).
    let malformed = crate::connections::parse_cat_platform_remote_summary(
        None,
        Some(&json!({"self_free": null})),
    );
    assert_eq!(malformed.self_free_count, 0);
    assert_eq!(malformed.market_paid_count, 0);
    assert!(
        malformed.models.is_none(),
        "non-array self_free:null must not produce an empty catalog"
    );
}

#[test]
fn parse_cat_platform_remote_summary_extracts_trimmed_display_name() {
    use serde_json::json;

    let named = crate::connections::parse_cat_platform_remote_summary(
        Some(&json!({"display_name": "  chaos  ", "balance_usd": 4.6, "currency": "USD"})),
        None,
    );
    assert_eq!(named.display_name.as_deref(), Some("chaos"));
    assert!(named.balance_ok);

    let cjk = crate::connections::parse_cat_platform_remote_summary(
        Some(&json!({"display_name": " 小明 ", "balance_usd": 999.99})),
        None,
    );
    assert_eq!(cjk.display_name.as_deref(), Some("小明"));

    let blank = crate::connections::parse_cat_platform_remote_summary(
        Some(&json!({"display_name": "   ", "balance_usd": 1.0})),
        None,
    );
    assert_eq!(blank.display_name, None);

    let omitted = crate::connections::parse_cat_platform_remote_summary(
        Some(&json!({"balance_usd": 1.0})),
        None,
    );
    assert_eq!(omitted.display_name, None);
}

#[test]
fn cat_platform_sync_ignores_stale_generation_and_preserves_newer_catalog() {
    crate::testenv::with_temp_data_dir("cat-sync-stale-gen", || {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            use crate::state::App;
            use std::sync::atomic::Ordering;

            let app = App::open_for_mode(false).await.unwrap();
            let gw = "https://cat.example.com";
            {
                let mut cfg = app.config.write().await;
                cfg.cat_relay.gateway_url = gw.to_owned();
            }
            crate::keychain::set(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF, "sk-global-1").unwrap();

            // Seed a CAT platform connection with newer models.
            let newer = vec![crate::connections::CatModel {
                route_id: "market_paid:gpt-5.4:responses".to_owned(),
                model: "gpt-5.4".to_owned(),
                invoke_model: "gpt-5.4".to_owned(),
                wire: "responses".to_owned(),
                source: crate::connections::CatModelSource::MarketPaid,
                online: true,
                available: true,
                ask_input_micros_per_m: None,
                ask_output_micros_per_m: None,
                currency: "USD".to_owned(),
            }];
            let conn: crate::connections::Connection = serde_json::from_value(serde_json::json!({
                "id": "cat-global-1",
                "label": "CAT 平台",
                "base": gw,
                "protocol": "cat_platform",
                "key": "",
                "models": ["gpt-5.4"],
                "enabled": true,
                "private_bridge_enabled": false,
                "cat_models": newer,
                "cat_key_mode": "global"
            }))
            .unwrap();
            crate::connections::persist(&[conn]).unwrap();

            // Simulate a slow summary that started at gen 0 while a newer catalog advanced gen to 1.
            let stale_gen = app.cat_catalog_gen.load(Ordering::SeqCst);
            app.cat_catalog_gen.fetch_add(1, Ordering::SeqCst);

            let synced = crate::connections::sync_global_cat_platform_models(
                &app,
                gw,
                "sk-global-1",
                &[],
                stale_gen,
            )
            .await;
            assert!(!synced, "stale summary generation must not overwrite newer catalog");
            let saved = crate::connections::saved().unwrap();
            assert_eq!(saved[0].cat_models, newer);
        });
    });
}

#[test]
fn readable_launcher_model_ids_routing_disambiguation_and_legacy_compat() {
    use axum::{
        body::{to_bytes, Body},
        http::{Request, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use serde_json::Value;
    use std::sync::Arc;
    use tokio::sync::Mutex;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("readable-model-ids", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let calls: Arc<Mutex<Vec<(String, String, Option<String>)>>> =
                Arc::new(Mutex::new(Vec::new()));

            let spawn_mock_cat = |tag: &'static str, calls: Arc<Mutex<Vec<(String, String, Option<String>)>>>| async move {
                let c1 = Arc::clone(&calls);
                let c2 = Arc::clone(&calls);
                let c3 = Arc::clone(&calls);
                let c4 = Arc::clone(&calls);
                let router = Router::new()
                    .route(
                        "/market/api/buyer/models",
                        get(|| async {
                            Json(json!({
                                "models": [
                                    {"route_id": "self_free:my/gpt-6-luna:responses", "model": "gpt-6-luna", "invoke_model": "my/gpt-6-luna", "wire": "responses", "source": "self_free"},
                                    {"route_id": "self_free:my/gpt-6-luna:chat_completions", "model": "gpt-6-luna", "invoke_model": "my/gpt-6-luna", "wire": "chat_completions", "source": "self_free"},
                                    {"route_id": "market_paid:gpt-6-luna:responses", "model": "gpt-6-luna", "invoke_model": "gpt-6-luna", "wire": "responses", "source": "market_paid"},
                                    {"route_id": "self_free:my/claude-sonnet-4-6:messages", "model": "claude-sonnet-4-6", "invoke_model": "my/claude-sonnet-4-6", "wire": "messages", "source": "self_free"},
                                    {"route_id": "market_paid:claude-sonnet-4-6:messages", "model": "claude-sonnet-4-6", "invoke_model": "claude-sonnet-4-6", "wire": "messages", "source": "market_paid"},
                                    {"route_id": "self_free:my/gemini-2.5-pro:gemini", "model": "gemini-2.5-pro", "invoke_model": "my/gemini-2.5-pro", "wire": "gemini", "source": "self_free"},
                                    {"route_id": "market_paid:gemini-2.5-pro:gemini", "model": "gemini-2.5-pro", "invoke_model": "gemini-2.5-pro", "wire": "gemini", "source": "market_paid"}
                                ]
                            }))
                        }),
                    )
                    .route(
                        "/v1/responses",
                        post(move |Json(body): Json<Value>| {
                            let c = Arc::clone(&c1);
                            async move {
                                c.lock().await.push((
                                    tag.to_owned(),
                                    "/v1/responses".to_owned(),
                                    body["model"].as_str().map(str::to_owned),
                                ));
                                Json(json!({"id": format!("resp-{tag}")}))
                            }
                        }),
                    )
                    .route(
                        "/v1/chat/completions",
                        post(move |Json(body): Json<Value>| {
                            let c = Arc::clone(&c2);
                            async move {
                                c.lock().await.push((
                                    tag.to_owned(),
                                    "/v1/chat/completions".to_owned(),
                                    body["model"].as_str().map(str::to_owned),
                                ));
                                Json(json!({"id": format!("chat-{tag}"), "choices": []}))
                            }
                        }),
                    )
                    .route(
                        "/v1/messages",
                        post(move |Json(body): Json<Value>| {
                            let c = Arc::clone(&c3);
                            async move {
                                c.lock().await.push((
                                    tag.to_owned(),
                                    "/v1/messages".to_owned(),
                                    body["model"].as_str().map(str::to_owned),
                                ));
                                Json(json!({"id": format!("msg-{tag}"), "content": []}))
                            }
                        }),
                    )
                    .route(
                        "/v1beta/models/*rest",
                        post(move |axum::extract::Path(rest): axum::extract::Path<String>| {
                            let c = Arc::clone(&c4);
                            async move {
                                c.lock().await.push((
                                    tag.to_owned(),
                                    format!("/v1beta/models/{rest}"),
                                    None,
                                ));
                                Json(json!({"candidates": []}))
                            }
                        }),
                    );
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let origin = format!("http://{}", listener.local_addr().unwrap());
                let handle = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
                (origin, handle)
            };

            let spawn_mock_direct = |tag: &'static str, calls: Arc<Mutex<Vec<(String, String, Option<String>)>>>| async move {
                let c1 = Arc::clone(&calls);
                let c2 = Arc::clone(&calls);
                let c3 = Arc::clone(&calls);
                let router = Router::new()
                    .route("/v1/models", get(|| async { Json(json!({"data": [{"id": "gpt-5.4"}, {"id": "claude-sonnet-4-6"}]})) }))
                    .route(
                        "/v1/responses",
                        post(move |Json(body): Json<Value>| {
                            let c = Arc::clone(&c1);
                            async move {
                                c.lock().await.push((
                                    tag.to_owned(),
                                    "/v1/responses".to_owned(),
                                    body["model"].as_str().map(str::to_owned),
                                ));
                                Json(json!({"id": format!("direct-resp-{tag}")}))
                            }
                        }),
                    )
                    .route(
                        "/v1/messages",
                        post(move |Json(body): Json<Value>| {
                            let c = Arc::clone(&c2);
                            async move {
                                c.lock().await.push((
                                    tag.to_owned(),
                                    "/v1/messages".to_owned(),
                                    body["model"].as_str().map(str::to_owned),
                                ));
                                Json(json!({"id": format!("direct-msg-{tag}"), "content": []}))
                            }
                        }),
                    )
                    .route(
                        "/v1beta/models",
                        get(|| async { Json(json!({"models": [{"name": "models/gemini-2.5-pro"}]})) }),
                    )
                    .route(
                        "/v1beta/models/*rest",
                        post(move |axum::extract::Path(rest): axum::extract::Path<String>| {
                            let c = Arc::clone(&c3);
                            async move {
                                c.lock().await.push((
                                    tag.to_owned(),
                                    format!("/v1beta/models/{rest}"),
                                    None,
                                ));
                                Json(json!({"candidates": []}))
                            }
                        }),
                    );
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let origin = format!("http://{}", listener.local_addr().unwrap());
                let handle = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
                (origin, handle)
            };

            let (cat1_origin, cat1_srv) = spawn_mock_cat("cat1", Arc::clone(&calls)).await;
            let (cat2_origin, cat2_srv) = spawn_mock_cat("cat2", Arc::clone(&calls)).await;
            let (dir1_origin, dir1_srv) = spawn_mock_direct("dir1", Arc::clone(&calls)).await;
            let (dir2_origin, dir2_srv) = spawn_mock_direct("dir2", Arc::clone(&calls)).await;

            let app = App::open_for_mode(false).await.unwrap();
            let router = crate::control::router(app.clone());
            let project_dir = app.data_dir_path().join("proj");
            std::fs::create_dir_all(&project_dir).unwrap();

            // 1. Add a single CAT connection + two direct Responses connections + one direct Claude + one direct Gemini.
            let add_conn = |body: Value| {
                let router = router.clone();
                let token = app.token.clone();
                async move {
                    let resp = router
                        .oneshot(
                            Request::post("/api/connections")
                                .header("authorization", format!("Bearer {token}"))
                                .header("content-type", "application/json")
                                .body(Body::from(body.to_string()))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(resp.status(), StatusCode::OK);
                    let bytes = to_bytes(resp.into_body(), 1 << 20).await.unwrap();
                    serde_json::from_slice::<Value>(&bytes).unwrap()
                }
            };

            let cat1 = add_conn(json!({
                "label": "CAT Main",
                "base": cat1_origin,
                "protocol": "cat_platform",
                "cat_key_mode": "override",
                "key": "sk-cat-1"
            }))
            .await;
            let work_codex = add_conn(json!({
                "label": "Work Codex",
                "base": format!("{dir1_origin}/v1"),
                "protocol": "responses",
                "key": "sk-dir-1"
            }))
            .await;
            let home_codex = add_conn(json!({
                "label": "Home Codex",
                "base": format!("{dir2_origin}/v1"),
                "protocol": "responses",
                "key": "sk-dir-2"
            }))
            .await;
            let work_claude = add_conn(json!({
                "label": "Work Claude",
                "base": format!("{dir1_origin}/v1"),
                "protocol": "messages",
                "key": "sk-claude-1"
            }))
            .await;
            let work_gem = add_conn(json!({
                "label": "AGY Work",
                "base": dir1_origin,
                "protocol": "gemini_api_key",
                "key": "sk-gem-1"
            }))
            .await;

            // Verify clean cli_model values on CAT connection view (single CAT connection -> cleanest aliases!).
            let cat_models = cat1["models"].as_array().unwrap();
            let find_cat = |route_id: &str| {
                cat_models
                    .iter()
                    .find(|m| m["route_id"] == route_id)
                    .unwrap()
            };
            assert_eq!(find_cat("self_free:my/gpt-6-luna:responses")["cli_model"], "my/gpt-6-luna");
            assert_eq!(find_cat("self_free:my/gpt-6-luna:chat_completions")["cli_model"], "my/gpt-6-luna");
            assert_eq!(find_cat("market_paid:gpt-6-luna:responses")["cli_model"], "cat/gpt-6-luna");
            assert_eq!(find_cat("self_free:my/claude-sonnet-4-6:messages")["cli_model"], "my/claude-sonnet-4-6");
            assert_eq!(find_cat("market_paid:claude-sonnet-4-6:messages")["cli_model"], "cat/claude-sonnet-4-6");
            assert_eq!(find_cat("self_free:my/gemini-2.5-pro:gemini")["cli_model"], "my/gemini-2.5-pro");
            assert_eq!(find_cat("market_paid:gemini-2.5-pro:gemini")["cli_model"], "cat/gemini-2.5-pro");

            let legacy_cat_self_resp = find_cat("self_free:my/gpt-6-luna:responses")["id"]
                .as_str()
                .unwrap()
                .to_owned();
            let legacy_cat_paid_msg = find_cat("market_paid:claude-sonnet-4-6:messages")["id"]
                .as_str()
                .unwrap()
                .to_owned();
            let legacy_cat_self_gem = find_cat("self_free:my/gemini-2.5-pro:gemini")["id"]
                .as_str()
                .unwrap()
                .to_owned();

            // Verify pinned direct connection cli_model values.
            let work_codex_model = work_codex["models"]
                .as_array()
                .unwrap()
                .iter()
                .find(|m| m["name"] == "gpt-5.4")
                .unwrap();
            let home_codex_model = home_codex["models"]
                .as_array()
                .unwrap()
                .iter()
                .find(|m| m["name"] == "gpt-5.4")
                .unwrap();
            assert_eq!(work_codex_model["cli_model"], "pin/work-codex/gpt-5.4");
            assert_eq!(home_codex_model["cli_model"], "pin/home-codex/gpt-5.4");
            let legacy_work_codex_id = work_codex_model["id"].as_str().unwrap().to_owned();
            let work_claude_model = work_claude["models"]
                .as_array()
                .unwrap()
                .iter()
                .find(|m| m["name"] == "claude-sonnet-4-6")
                .unwrap();
            assert_eq!(work_claude_model["cli_model"], "pin/work-claude/claude-sonnet-4-6");
            let work_gem_model = work_gem["models"].as_array().unwrap().first().unwrap();
            assert_eq!(work_gem_model["cli_model"], "pin/agy-work/gemini-2.5-pro");

            // 2. Verify GET /v1/models emits ONLY clean readable IDs (ZERO `connection/<uuid>/<sha256>`!).
            let v1_models_resp = router
                .clone()
                .oneshot(
                    Request::get("/v1/models")
                        .header("authorization", format!("Bearer {}", app.api_token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(v1_models_resp.status(), StatusCode::OK);
            let v1_models_json: Value =
                serde_json::from_slice(&to_bytes(v1_models_resp.into_body(), 1 << 20).await.unwrap())
                    .unwrap();
            let advertised: Vec<&str> = v1_models_json["data"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|row| row["id"].as_str())
                .collect();
            assert!(
                advertised.iter().all(|id| !id.starts_with("connection/")),
                "/v1/models must NEVER expose 109-char connection/<id>/<sha256> IDs: {advertised:?}"
            );
            for expected in [
                "my/gpt-6-luna",
                "cat/gpt-6-luna",
                "my/claude-sonnet-4-6",
                "cat/claude-sonnet-4-6",
                "my/gemini-2.5-pro",
                "cat/gemini-2.5-pro",
                "gpt-5.4",
                "pin/work-codex/gpt-5.4",
                "pin/home-codex/gpt-5.4",
            ] {
                assert!(
                    advertised.contains(&expected),
                    "expected {expected} in /v1/models, got {advertised:?}"
                );
            }

            // 3. Verify /api/launcher/{codex,claude,agy}/preview emit clean readable model names
            //    even when passed legacy connection/<id>/<sha256>!
            let preview = |endpoint: &str, model: &str| {
                let router = router.clone();
                let token = app.token.clone();
                let dir = project_dir.to_string_lossy().into_owned();
                let endpoint = endpoint.to_owned();
                let model = model.to_owned();
                async move {
                    let resp = router
                        .oneshot(
                            Request::post(&endpoint)
                                .header("authorization", format!("Bearer {token}"))
                                .header("host", "127.0.0.1:19701")
                                .header("content-type", "application/json")
                                .body(Body::from(json!({"project_dir": dir, "model": model}).to_string()))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(resp.status(), StatusCode::OK);
                    serde_json::from_slice::<Value>(&to_bytes(resp.into_body(), 1 << 20).await.unwrap()).unwrap()
                }
            };

            let codex_plan = preview("/api/launcher/codex/preview", &legacy_cat_self_resp).await;
            let codex_cmd = codex_plan["display_command"].as_str().unwrap();
            assert_eq!(codex_plan["base_url"], "http://127.0.0.1:19701/r/my");
            assert!(codex_cmd.contains(r#"base_url="http://127.0.0.1:19701/r/my/v1""#));
            assert!(codex_cmd.contains("-m 'gpt-6-luna'"));
            assert!(!codex_cmd.contains("-m 'my/"));
            assert!(!codex_cmd.contains("connection/"));

            let claude_plan = preview("/api/launcher/claude/preview", &legacy_cat_paid_msg).await;
            let claude_cmd = claude_plan["display_command"].as_str().unwrap();
            assert_eq!(claude_plan["base_url"], "http://127.0.0.1:19701/r/cat");
            assert!(claude_cmd.contains("ANTHROPIC_BASE_URL='http://127.0.0.1:19701/r/cat'"));
            assert!(claude_cmd.contains("--model 'claude-sonnet-4-6'"));
            assert!(claude_cmd.contains("ANTHROPIC_MODEL='claude-sonnet-4-6'"));
            assert!(claude_cmd.contains("ANTHROPIC_DEFAULT_HAIKU_MODEL='claude-sonnet-4-6'"));
            assert!(claude_cmd.contains("ANTHROPIC_SMALL_FAST_MODEL='claude-sonnet-4-6'"));
            assert!(!claude_cmd.contains("--model 'cat/"));
            assert!(!claude_cmd.contains("connection/"));

            let agy_plan = preview("/api/launcher/agy/preview", &legacy_cat_self_gem).await;
            assert_eq!(agy_plan["base_url"], "http://127.0.0.1:19701/r/my");
            let agy_cmd = agy_plan["display_command"].as_str().unwrap();
            assert!(agy_cmd.contains("GOOGLE_GEMINI_BASE_URL='http://127.0.0.1:19701/r/my'"));
            assert!(agy_cmd.contains("--model 'gemini-2.5-pro'"));
            assert!(!agy_cmd.contains("--model 'my/"));
            assert!(agy_plan["settings_json"]
                .as_str()
                .unwrap()
                .contains(r#""model":"gemini-2.5-pro""#));
            assert!(!agy_cmd.contains("connection/"));

            // 4. Verify end-to-end routing for readable aliases across ALL 4 wires + legacy compat!
            let post_json = |path: &str, body: Value| {
                let router = router.clone();
                let api_token = app.api_token.clone();
                let path = path.to_owned();
                async move {
                    let resp = router
                        .oneshot(
                            Request::post(&path)
                                .header("authorization", format!("Bearer {api_token}"))
                                .header("x-api-key", &api_token)
                                .header("x-goog-api-key", &api_token)
                                .header("content-type", "application/json")
                                .body(Body::from(body.to_string()))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(resp.status(), StatusCode::OK, "POST {path} failed");
                }
            };

            // Readable CAT self_free across responses, chat_completions (multi-wire!), messages, gemini:
            post_json("/v1/responses", json!({"model": "my/gpt-6-luna", "input": "hi"})).await;
            post_json("/v1/chat/completions", json!({"model": "my/gpt-6-luna", "messages": [{"role": "user", "content": "hi"}]})).await;
            post_json("/v1/responses", json!({"model": "cat/gpt-6-luna", "input": "hi"})).await;
            post_json("/v1/messages", json!({"model": "my/claude-sonnet-4-6", "max_tokens": 16, "messages": [{"role": "user", "content": "hi"}]})).await;
            post_json("/v1/messages", json!({"model": "cat/claude-sonnet-4-6", "max_tokens": 16, "messages": [{"role": "user", "content": "hi"}]})).await;
            post_json("/v1beta/models/my/gemini-2.5-pro:generateContent", json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]})).await;
            post_json("/v1beta/models/cat/gemini-2.5-pro:generateContent", json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]})).await;

            // GET /v1beta/models/<readable-alias> metadata works for both CAT and pinned Gemini:
            for meta_path in [
                "/v1beta/models/my/gemini-2.5-pro",
                "/v1beta/models/cat/gemini-2.5-pro",
                "/v1beta/models/pin/agy-work/gemini-2.5-pro",
            ] {
                let meta_resp = router
                    .clone()
                    .oneshot(
                        Request::get(meta_path)
                            .header("x-goog-api-key", &app.api_token)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(meta_resp.status(), StatusCode::OK, "GET {meta_path} failed");
            }

            // Readable pinned direct connections (disambiguates dir1 vs dir2 accurately!):
            post_json("/v1/responses", json!({"model": "pin/work-codex/gpt-5.4", "input": "hi"})).await;
            post_json("/v1/responses", json!({"model": "pin/home-codex/gpt-5.4", "input": "hi"})).await;
            post_json("/v1/messages", json!({"model": "pin/work-claude/claude-sonnet-4-6", "max_tokens": 16, "messages": [{"role": "user", "content": "hi"}]})).await;
            post_json("/v1beta/models/pin/agy-work/gemini-2.5-pro:generateContent", json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]})).await;

            // 100% backward compatibility: legacy `connection/<id>/<sha256>` STILL routes everywhere!
            post_json("/v1/responses", json!({"model": legacy_cat_self_resp, "input": "hi"})).await;
            post_json("/v1/messages", json!({"model": legacy_cat_paid_msg, "max_tokens": 16, "messages": [{"role": "user", "content": "hi"}]})).await;
            post_json(&format!("/v1beta/models/{legacy_cat_self_gem}:generateContent"), json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]})).await;
            post_json("/v1/responses", json!({"model": legacy_work_codex_id, "input": "hi"})).await;

            {
                let log = calls.lock().await;
                assert_eq!(log[0], ("cat1".into(), "/v1/responses".into(), Some("my/gpt-6-luna".into())));
                assert_eq!(log[1], ("cat1".into(), "/v1/chat/completions".into(), Some("my/gpt-6-luna".into())));
                assert_eq!(log[2], ("cat1".into(), "/v1/responses".into(), Some("gpt-6-luna".into())));
                assert_eq!(log[3], ("cat1".into(), "/v1/messages".into(), Some("my/claude-sonnet-4-6".into())));
                assert_eq!(log[4], ("cat1".into(), "/v1/messages".into(), Some("claude-sonnet-4-6".into())));
                assert_eq!(log[5], ("cat1".into(), "/v1beta/models/my/gemini-2.5-pro:generateContent".into(), None));
                assert_eq!(log[6], ("cat1".into(), "/v1beta/models/gemini-2.5-pro:generateContent".into(), None));
                assert_eq!(log[7], ("dir1".into(), "/v1/responses".into(), Some("gpt-5.4".into())));
                assert_eq!(log[8], ("dir2".into(), "/v1/responses".into(), Some("gpt-5.4".into())));
                assert_eq!(log[9], ("dir1".into(), "/v1/messages".into(), Some("claude-sonnet-4-6".into())));
                assert_eq!(log[10], ("dir1".into(), "/v1beta/models/gemini-2.5-pro:generateContent".into(), None));
                // Legacy calls:
                assert_eq!(log[11], ("cat1".into(), "/v1/responses".into(), Some("my/gpt-6-luna".into())));
                assert_eq!(log[12], ("cat1".into(), "/v1/messages".into(), Some("claude-sonnet-4-6".into())));
                assert_eq!(log[13], ("cat1".into(), "/v1beta/models/my/gemini-2.5-pro:generateContent".into(), None));
                assert_eq!(log[14], ("dir1".into(), "/v1/responses".into(), Some("gpt-5.4".into())));
            }

            // 4b. Verify scoped /r/{scope}/v1/* & /r/{scope}/v1beta/* routes with BARE official
            //     model slugs, scoped /v1/models & /v1beta/models lists, fail-closed isolation,
            //     and strict auth / security enforcement!
            let get_json_api = |path: &str| {
                let router = router.clone();
                let api_token = app.api_token.clone();
                let path = path.to_owned();
                async move {
                    let resp = router
                        .oneshot(
                            Request::get(&path)
                                .header("authorization", format!("Bearer {api_token}"))
                                .header("x-goog-api-key", &api_token)
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(resp.status(), StatusCode::OK, "GET {path} failed");
                    serde_json::from_slice::<Value>(&to_bytes(resp.into_body(), 1 << 20).await.unwrap())
                        .unwrap()
                }
            };

            let work_claude_id = work_claude["id"].as_str().unwrap().to_owned();

            // Scoped /v1/models returns ONLY bare model slugs matching that exact scope.
            let my_models: Vec<String> = get_json_api("/r/my/v1/models").await["data"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|row| row["id"].as_str().map(str::to_owned))
                .collect();
            assert_eq!(
                my_models,
                vec![
                    "claude-sonnet-4-6".to_string(),
                    "gemini-2.5-pro".to_string(),
                    "gpt-6-luna".to_string(),
                ]
            );
            let cat_models_list: Vec<String> = get_json_api("/r/cat/v1/models").await["data"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|row| row["id"].as_str().map(str::to_owned))
                .collect();
            assert_eq!(
                cat_models_list,
                vec![
                    "claude-sonnet-4-6".to_string(),
                    "gemini-2.5-pro".to_string(),
                    "gpt-6-luna".to_string(),
                ]
            );
            let pin_slug_models: Vec<String> = get_json_api("/r/pin/work-codex/v1/models").await["data"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|row| row["id"].as_str().map(str::to_owned))
                .collect();
            assert_eq!(
                pin_slug_models,
                vec!["claude-sonnet-4-6".to_string(), "gpt-5.4".to_string()]
            );
            let pin_id_models: Vec<String> =
                get_json_api(&format!("/r/pin/{work_claude_id}/v1/models")).await["data"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(|row| row["id"].as_str().map(str::to_owned))
                    .collect();
            assert_eq!(
                pin_id_models,
                vec!["claude-sonnet-4-6".to_string(), "gpt-5.4".to_string()]
            );

            // Scoped /v1beta/models and /v1beta/models/<bare> metadata.
            let my_gemini_list = get_json_api("/r/my/v1beta/models").await;
            let my_gemini_names: Vec<&str> = my_gemini_list["models"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|m| m["name"].as_str())
                .collect();
            assert_eq!(my_gemini_names, vec!["models/gemini-2.5-pro"]);
            let _ = get_json_api("/r/my/v1beta/models/gemini-2.5-pro").await;
            let _ = get_json_api("/r/cat/v1beta/models/gemini-2.5-pro").await;
            let _ = get_json_api("/r/pin/agy-work/v1beta/models/gemini-2.5-pro").await;

            // Scoped bare-model inference across ALL 4 wires + raw conn_id pin.
            calls.lock().await.clear();
            post_json("/r/my/v1/responses", json!({"model": "gpt-6-luna", "input": "hi"})).await;
            post_json("/r/my/v1/chat/completions", json!({"model": "gpt-6-luna", "messages": [{"role": "user", "content": "hi"}]})).await;
            post_json("/r/cat/v1/responses", json!({"model": "gpt-6-luna", "input": "hi"})).await;
            post_json("/r/my/v1/messages", json!({"model": "claude-sonnet-4-6", "max_tokens": 16, "messages": [{"role": "user", "content": "hi"}]})).await;
            post_json("/r/cat/v1/messages", json!({"model": "claude-sonnet-4-6", "max_tokens": 16, "messages": [{"role": "user", "content": "hi"}]})).await;
            post_json("/r/my/v1beta/models/gemini-2.5-pro:generateContent", json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]})).await;
            post_json("/r/cat/v1beta/models/gemini-2.5-pro:generateContent", json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]})).await;
            post_json("/r/pin/work-codex/v1/responses", json!({"model": "gpt-5.4", "input": "hi"})).await;
            post_json("/r/pin/home-codex/v1/responses", json!({"model": "gpt-5.4", "input": "hi"})).await;
            post_json(&format!("/r/pin/{work_claude_id}/v1/messages"), json!({"model": "claude-sonnet-4-6", "max_tokens": 16, "messages": [{"role": "user", "content": "hi"}]})).await;
            post_json("/r/pin/agy-work/v1beta/models/gemini-2.5-pro:generateContent", json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]})).await;
            {
                let log = calls.lock().await;
                assert_eq!(log[0], ("cat1".into(), "/v1/responses".into(), Some("my/gpt-6-luna".into())));
                assert_eq!(log[1], ("cat1".into(), "/v1/chat/completions".into(), Some("my/gpt-6-luna".into())));
                assert_eq!(log[2], ("cat1".into(), "/v1/responses".into(), Some("gpt-6-luna".into())));
                assert_eq!(log[3], ("cat1".into(), "/v1/messages".into(), Some("my/claude-sonnet-4-6".into())));
                assert_eq!(log[4], ("cat1".into(), "/v1/messages".into(), Some("claude-sonnet-4-6".into())));
                assert_eq!(log[5], ("cat1".into(), "/v1beta/models/my/gemini-2.5-pro:generateContent".into(), None));
                assert_eq!(log[6], ("cat1".into(), "/v1beta/models/gemini-2.5-pro:generateContent".into(), None));
                assert_eq!(log[7], ("dir1".into(), "/v1/responses".into(), Some("gpt-5.4".into())));
                assert_eq!(log[8], ("dir2".into(), "/v1/responses".into(), Some("gpt-5.4".into())));
                assert_eq!(log[9], ("dir1".into(), "/v1/messages".into(), Some("claude-sonnet-4-6".into())));
                assert_eq!(log[10], ("dir1".into(), "/v1beta/models/gemini-2.5-pro:generateContent".into(), None));
            }

            // Fail-closed isolation: a model outside the requested scope — including cross-scope
            // explicit prefixes (`cat/*` on `/r/my`, `pin/other/*` on `/r/pin/work`, `connection/*`,
            // or percent-encoded Gemini separators) — MUST return 404 and NEVER leak!
            calls.lock().await.clear();
            for (path, body) in [
                ("/r/my/v1/responses", json!({"model": "gpt-5.4", "input": "hi"})),
                ("/r/my/v1/responses", json!({"model": "cat/gpt-6-luna", "input": "hi"})),
                ("/r/my/v1/responses", json!({"model": legacy_cat_paid_msg, "input": "hi"})),
                ("/r/my/v1/responses", json!({"model": "pool/gpt-5.4", "input": "hi"})),
                ("/r/cat/v1/responses", json!({"model": "my/gpt-6-luna", "input": "hi"})),
                ("/r/pin/work-codex/v1/responses", json!({"model": "gpt-6-luna", "input": "hi"})),
                ("/r/pin/work-codex/v1/responses", json!({"model": "pin/home-codex/gpt-5.4", "input": "hi"})),
                ("/r/my/v1beta/models/nonexistent-gemini:generateContent", json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]})),
                ("/r/my/v1beta/models/cat/gemini-2.5-pro:generateContent", json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]})),
                ("/r/my/v1beta/models/cat%2Fgemini-2.5-pro:generateContent", json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]})),
            ] {
                let resp = router
                    .clone()
                    .oneshot(
                        Request::post(path)
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .header("x-goog-api-key", &app.api_token)
                            .header("content-type", "application/json")
                            .body(Body::from(body.to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp.status(), StatusCode::NOT_FOUND, "expected fail-closed 404 for {path}");
            }
            let cross_scope_get = router
                .clone()
                .oneshot(
                    Request::get("/r/my/v1beta/models/cat/gemini-2.5-pro")
                        .header("x-goog-api-key", &app.api_token)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(cross_scope_get.status(), StatusCode::NOT_FOUND);
            assert!(calls.lock().await.is_empty(), "fail-closed scoped requests must never hit any upstream");

            // Redundant matching-scope prefix on a scoped URL stays within that exact scope (200),
            // and explicit single-CAT slug scope `/r/cat/main` works even before disambiguation.
            post_json("/r/my/v1/responses", json!({"model": "my/gpt-6-luna", "input": "hi"})).await;
            post_json("/r/cat/main/v1/responses", json!({"model": "gpt-6-luna", "input": "hi"})).await;
            post_json("/r/cat/main/my/v1/responses", json!({"model": "gpt-6-luna", "input": "hi"})).await;
            {
                let log = calls.lock().await;
                assert_eq!(log[0], ("cat1".into(), "/v1/responses".into(), Some("my/gpt-6-luna".into())));
                assert_eq!(log[1], ("cat1".into(), "/v1/responses".into(), Some("gpt-6-luna".into())));
                assert_eq!(log[2], ("cat1".into(), "/v1/responses".into(), Some("my/gpt-6-luna".into())));
            }

            // Security: auth enforcement, control-token rejection, foreign Origin rejection,
            // invalid scope traversal rejection (400), and unknown scope rejection (404).
            for unauth_path in [
                "/r/my/v1/responses",
                "/r/cat/v1/responses",
                "/r/pin/work-codex/v1/responses",
            ] {
                let no_auth = router
                    .clone()
                    .oneshot(
                        Request::post(unauth_path)
                            .header("content-type", "application/json")
                            .body(Body::from(r#"{"model":"gpt-6-luna","input":"hi"}"#))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(no_auth.status(), StatusCode::UNAUTHORIZED, "missing auth must 401 on {unauth_path}");

                let wrong_token = router
                    .clone()
                    .oneshot(
                        Request::post(unauth_path)
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(r#"{"model":"gpt-6-luna","input":"hi"}"#))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(wrong_token.status(), StatusCode::UNAUTHORIZED, "control token must 401 on {unauth_path}");
            }

            let bad_origin = router
                .clone()
                .oneshot(
                    Request::post("/r/my/v1/responses")
                        .header("authorization", format!("Bearer {}", app.api_token))
                        .header("host", "127.0.0.1:19701")
                        .header("origin", "https://evil.example")
                        .header("content-type", "application/json")
                        .body(Body::from(r#"{"model":"gpt-6-luna","input":"hi"}"#))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad_origin.status(), StatusCode::FORBIDDEN);

            for bad_scope in [
                "/r/pin/../v1/responses",
                "/r/pin/%2e%2e/v1/responses",
                "/r/pin/a%2Fb/v1/responses",
                "/r/pin/bad$id/v1/responses",
                "/r/cat/v1/v1/responses",
            ] {
                let resp = router
                    .clone()
                    .oneshot(
                        Request::post(bad_scope)
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .header("content-type", "application/json")
                            .body(Body::from(r#"{"model":"gpt-6-luna","input":"hi"}"#))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "expected 400 for invalid scope {bad_scope}");
            }

            for unknown_scope in ["/r/unknown/v1/responses", "/r/my/api/status"] {
                let resp = router
                    .clone()
                    .oneshot(
                        Request::post(unknown_scope)
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .header("content-type", "application/json")
                            .body(Body::from(r#"{"model":"gpt-6-luna","input":"hi"}"#))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp.status(), StatusCode::NOT_FOUND, "expected 404 for unknown scope {unknown_scope}");
            }

            // 5. Add a SECOND CAT connection serving the EXACT SAME models -> clean slug disambiguation!
            let _cat2 = add_conn(json!({
                "label": "CAT Backup",
                "base": cat2_origin,
                "protocol": "cat_platform",
                "cat_key_mode": "override",
                "key": "sk-cat-2"
            }))
            .await;

            let list_resp = router
                .clone()
                .oneshot(
                    Request::get("/api/connections")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(list_resp.status(), StatusCode::OK);
            let list_json: Value =
                serde_json::from_slice(&to_bytes(list_resp.into_body(), 1 << 20).await.unwrap()).unwrap();
            let conns = list_json["connections"].as_array().unwrap();
            let main_view = conns.iter().find(|c| c["label"] == "CAT Main").unwrap();
            let backup_view = conns.iter().find(|c| c["label"] == "CAT Backup").unwrap();

            let main_self = main_view["models"]
                .as_array()
                .unwrap()
                .iter()
                .find(|m| m["route_id"] == "self_free:my/gpt-6-luna:responses")
                .unwrap()["cli_model"]
                .as_str()
                .unwrap()
                .to_owned();
            let backup_self = backup_view["models"]
                .as_array()
                .unwrap()
                .iter()
                .find(|m| m["route_id"] == "self_free:my/gpt-6-luna:responses")
                .unwrap()["cli_model"]
                .as_str()
                .unwrap()
                .to_owned();
            let main_paid = main_view["models"]
                .as_array()
                .unwrap()
                .iter()
                .find(|m| m["route_id"] == "market_paid:gpt-6-luna:responses")
                .unwrap()["cli_model"]
                .as_str()
                .unwrap()
                .to_owned();
            let backup_paid = backup_view["models"]
                .as_array()
                .unwrap()
                .iter()
                .find(|m| m["route_id"] == "market_paid:gpt-6-luna:responses")
                .unwrap()["cli_model"]
                .as_str()
                .unwrap()
                .to_owned();

            assert_eq!(main_self, "cat/main/my/gpt-6-luna");
            assert_eq!(backup_self, "cat/backup/my/gpt-6-luna");
            assert_eq!(main_paid, "cat/main/gpt-6-luna");
            assert_eq!(backup_paid, "cat/backup/gpt-6-luna");

            // Disambiguated aliases route strictly to their respective CAT upstreams!
            calls.lock().await.clear();
            post_json("/v1/responses", json!({"model": main_self, "input": "hi"})).await;
            post_json("/v1/responses", json!({"model": backup_self, "input": "hi"})).await;
            post_json("/v1/responses", json!({"model": main_paid, "input": "hi"})).await;
            post_json("/v1/responses", json!({"model": backup_paid, "input": "hi"})).await;
            // Disambiguated scoped `/r/cat/<slug>` & `/r/cat/<slug>/my` with bare model slug!
            post_json("/r/cat/main/my/v1/responses", json!({"model": "gpt-6-luna", "input": "hi"})).await;
            post_json("/r/cat/backup/my/v1/responses", json!({"model": "gpt-6-luna", "input": "hi"})).await;
            post_json("/r/cat/main/v1/responses", json!({"model": "gpt-6-luna", "input": "hi"})).await;
            post_json("/r/cat/backup/v1/responses", json!({"model": "gpt-6-luna", "input": "hi"})).await;
            {
                let log = calls.lock().await;
                assert_eq!(log[0], ("cat1".into(), "/v1/responses".into(), Some("my/gpt-6-luna".into())));
                assert_eq!(log[1], ("cat2".into(), "/v1/responses".into(), Some("my/gpt-6-luna".into())));
                assert_eq!(log[2], ("cat1".into(), "/v1/responses".into(), Some("gpt-6-luna".into())));
                assert_eq!(log[3], ("cat2".into(), "/v1/responses".into(), Some("gpt-6-luna".into())));
                assert_eq!(log[4], ("cat1".into(), "/v1/responses".into(), Some("my/gpt-6-luna".into())));
                assert_eq!(log[5], ("cat2".into(), "/v1/responses".into(), Some("my/gpt-6-luna".into())));
                assert_eq!(log[6], ("cat1".into(), "/v1/responses".into(), Some("gpt-6-luna".into())));
                assert_eq!(log[7], ("cat2".into(), "/v1/responses".into(), Some("gpt-6-luna".into())));
            }
            let main_my_models: Vec<String> = get_json_api("/r/cat/main/my/v1/models").await["data"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|row| row["id"].as_str().map(str::to_owned))
                .collect();
            assert_eq!(
                main_my_models,
                vec![
                    "claude-sonnet-4-6".to_string(),
                    "gemini-2.5-pro".to_string(),
                    "gpt-6-luna".to_string(),
                ]
            );
            let main_paid_models: Vec<String> = get_json_api("/r/cat/main/v1/models").await["data"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|row| row["id"].as_str().map(str::to_owned))
                .collect();
            assert_eq!(
                main_paid_models,
                vec![
                    "claude-sonnet-4-6".to_string(),
                    "gemini-2.5-pro".to_string(),
                    "gpt-6-luna".to_string(),
                ]
            );
            let ambiguous_cat_models = get_json_api("/r/cat/v1/models").await["data"]
                .as_array()
                .unwrap()
                .len();
            assert_eq!(
                ambiguous_cat_models, 0,
                "/r/cat/v1/models must stay empty once CAT connections require slug disambiguation"
            );

            cat1_srv.abort();
            cat2_srv.abort();
            dir1_srv.abort();
            dir2_srv.abort();
        });
    });
}

#[test]
fn literal_cat_prefixed_local_model_and_slashed_cat_model_route_scopes_never_misroute() {
    crate::testenv::with_temp_data_dir("launcher-slashed-and-literal-scope", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                use axum::body::to_bytes;
                use axum::body::Body;
                use axum::http::{Request, StatusCode};
                use axum::routing::{get, post};
                use crate::state::App;
                use serde_json::Value;
                use std::sync::Arc;
                use tower::ServiceExt;

                let cat_catalog = json!({
                    "models": [
                        {
                            "route_id": "market_paid:openai/gpt-5:responses",
                            "model": "openai/gpt-5",
                            "invoke_model": "openai/gpt-5",
                            "wire": "responses",
                            "source": "market_paid",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 500000,
                            "ask_output_micros_per_m": 1500000,
                            "currency": "USD"
                        },
                        {
                            "route_id": "self_free:my/openai/gpt-5:responses",
                            "model": "openai/gpt-5",
                            "invoke_model": "my/openai/gpt-5",
                            "wire": "responses",
                            "source": "self_free",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 0,
                            "ask_output_micros_per_m": 0,
                            "currency": "USD"
                        }
                    ]
                });
                let mk_cat = |catalog: Value| {
                    let catalog = Arc::new(catalog);
                    let app = axum::Router::new().route(
                        "/market/api/buyer/models",
                        get({
                            let catalog = Arc::clone(&catalog);
                            move || {
                                let catalog = Arc::clone(&catalog);
                                async move { axum::Json((*catalog).clone()) }
                            }
                        }),
                    );
                    async move {
                        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                        let addr = listener.local_addr().unwrap();
                        let handle = tokio::spawn(async move {
                            let _ = axum::serve(listener, app).await;
                        });
                        (format!("http://{addr}"), handle)
                    }
                };
                let (cat1_origin, cat1_srv) = mk_cat(cat_catalog.clone()).await;
                let (cat2_origin, cat2_srv) = mk_cat(cat_catalog).await;

                let local_srv = {
                    let app = axum::Router::new()
                        .route(
                            "/v1/models",
                            get(|| async { axum::Json(json!({"data": [{"id": "cat/main/g"}]})) }),
                        )
                        .route(
                            "/v1/responses",
                            post(|| async { axum::Json(json!({"id": "resp_local"})) }),
                        );
                    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                    let addr = listener.local_addr().unwrap();
                    let handle = tokio::spawn(async move {
                        let _ = axum::serve(listener, app).await;
                    });
                    (format!("http://{addr}/v1"), handle)
                };

                let app = App::open_for_mode(false).await.unwrap();
                let router = crate::control::router(app.clone());

                let add_conn = |payload: Value| {
                    let router = router.clone();
                    let token = app.token.clone();
                    async move {
                        let resp = router
                            .oneshot(
                                Request::post("/api/connections")
                                    .header("authorization", format!("Bearer {token}"))
                                    .header("content-type", "application/json")
                                    .body(Body::from(payload.to_string()))
                                    .unwrap(),
                            )
                            .await
                            .unwrap();
                        assert_eq!(resp.status(), StatusCode::OK);
                    }
                };

                add_conn(json!({
                    "label": "CAT Main",
                    "base": cat1_origin,
                    "protocol": "cat_platform",
                    "cat_key_mode": "override",
                    "key": "sk-cat-1"
                }))
                .await;
                add_conn(json!({
                    "label": "Local Custom",
                    "base": local_srv.0,
                    "protocol": "responses",
                    "key": "sk-local"
                }))
                .await;

                // 1. Inspect connection view metadata: exact route_scope & bare_model emitted.
                let list_resp = router
                    .clone()
                    .oneshot(
                        Request::get("/api/connections")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(list_resp.status(), StatusCode::OK);
                let list_json: Value = serde_json::from_slice(
                    &to_bytes(list_resp.into_body(), 1 << 20).await.unwrap(),
                )
                .unwrap();
                let conns = list_json["connections"].as_array().unwrap();
                let cat_view = conns.iter().find(|c| c["label"] == "CAT Main").unwrap();
                let paid_row = cat_view["models"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|m| m["route_id"] == "market_paid:openai/gpt-5:responses")
                    .unwrap();
                assert_eq!(paid_row["cli_model"], "cat/openai/gpt-5");
                assert_eq!(paid_row["route_scope"], "/r/cat");
                assert_eq!(paid_row["bare_model"], "openai/gpt-5");

                let self_row = cat_view["models"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|m| m["route_id"] == "self_free:my/openai/gpt-5:responses")
                    .unwrap();
                assert_eq!(self_row["cli_model"], "my/openai/gpt-5");
                assert_eq!(self_row["route_scope"], "/r/my");
                assert_eq!(self_row["bare_model"], "openai/gpt-5");

                let local_view = conns.iter().find(|c| c["label"] == "Local Custom").unwrap();
                let local_row = &local_view["models"][0];
                assert_eq!(local_row["name"], "cat/main/g");
                assert_eq!(local_row["cli_model"], "pin/local-custom/cat/main/g");
                assert_eq!(local_row["route_scope"], "/r/pin/local-custom");
                assert_eq!(local_row["bare_model"], "cat/main/g");

                // 2. Preview for literal local model `cat/main/g` stays UNSCOPED (never `/r/cat/main`).
                let project_dir = app.data_dir_path().join("proj-scope");
                std::fs::create_dir_all(&project_dir).unwrap();
                let preview_model = |model: &str| {
                    let router = router.clone();
                    let token = app.token.clone();
                    let project_dir = project_dir.display().to_string();
                    let model = model.to_owned();
                    async move {
                        let resp = router
                            .oneshot(
                                Request::post("/api/launcher/codex/preview")
                                    .header("authorization", format!("Bearer {token}"))
                                    .header("host", "127.0.0.1:19701")
                                    .header("content-type", "application/json")
                                    .body(Body::from(
                                        json!({
                                            "project_dir": project_dir,
                                            "model": model,
                                        })
                                        .to_string(),
                                    ))
                                    .unwrap(),
                            )
                            .await
                            .unwrap();
                        assert_eq!(resp.status(), StatusCode::OK);
                        serde_json::from_slice::<crate::agy_launcher::AgyLaunchPlan>(
                            &to_bytes(resp.into_body(), 64 * 1024).await.unwrap(),
                        )
                        .unwrap()
                    }
                };

                let literal_plan = preview_model("cat/main/g").await;
                assert_eq!(literal_plan.base_url, "http://127.0.0.1:19701");
                assert!(
                    literal_plan
                        .shell_command
                        .contains(r#"base_url="http://127.0.0.1:19701/v1""#),
                    "literal local model must use unscoped /v1 base_url: {}",
                    literal_plan.shell_command
                );
                assert!(
                    literal_plan.shell_command.contains("-m 'cat/main/g'"),
                    "literal local model must stay unscoped: {}",
                    literal_plan.shell_command
                );
                assert!(!literal_plan.base_url.contains("/r/cat"));

                // Pinned selection of literal local model `pin/local-custom/cat/main/g` must ALSO
                // stay unscoped so neither `/r/pin/...` nor `/r/auto` rejects the literal `cat/` prefix.
                let pinned_literal_plan = preview_model("pin/local-custom/cat/main/g").await;
                assert_eq!(pinned_literal_plan.base_url, "http://127.0.0.1:19701");
                assert!(
                    pinned_literal_plan
                        .shell_command
                        .contains("-m 'pin/local-custom/cat/main/g'"),
                    "pinned literal cat/ model must stay unscoped: {}",
                    pinned_literal_plan.shell_command
                );

                // 3. Preview for slashed paid CAT model `cat/openai/gpt-5` splits to `/r/cat` + `openai/gpt-5`
                //    (never misrouted to `/r/cat/openai` + `gpt-5`).
                let slashed_plan = preview_model("cat/openai/gpt-5").await;
                assert_eq!(slashed_plan.base_url, "http://127.0.0.1:19701/r/cat");
                assert!(
                    slashed_plan
                        .shell_command
                        .contains(r#"base_url="http://127.0.0.1:19701/r/cat/v1""#),
                    "slashed paid CAT model must use /r/cat/v1 base_url: {}",
                    slashed_plan.shell_command
                );
                assert!(
                    slashed_plan.shell_command.contains("-m 'openai/gpt-5'"),
                    "slashed paid CAT model must keep vendor/model intact: {}",
                    slashed_plan.shell_command
                );

                // 4. Add a second CAT connection -> slashed paid model disambiguates to `/r/cat/main` + `openai/gpt-5`.
                add_conn(json!({
                    "label": "CAT Backup",
                    "base": cat2_origin,
                    "protocol": "cat_platform",
                    "cat_key_mode": "override",
                    "key": "sk-cat-2"
                }))
                .await;
                let list2_resp = router
                    .clone()
                    .oneshot(
                        Request::get("/api/connections")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                let list2_json: Value = serde_json::from_slice(
                    &to_bytes(list2_resp.into_body(), 1 << 20).await.unwrap(),
                )
                .unwrap();
                let main2 = list2_json["connections"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|c| c["label"] == "CAT Main")
                    .unwrap();
                let main_paid_slashed = main2["models"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|m| m["route_id"] == "market_paid:openai/gpt-5:responses")
                    .unwrap();
                assert_eq!(main_paid_slashed["cli_model"], "cat/main/openai/gpt-5");
                assert_eq!(main_paid_slashed["route_scope"], "/r/cat/main");
                assert_eq!(main_paid_slashed["bare_model"], "openai/gpt-5");

                let disambig_plan = preview_model("cat/main/openai/gpt-5").await;
                assert_eq!(disambig_plan.base_url, "http://127.0.0.1:19701/r/cat/main");
                assert!(disambig_plan
                    .shell_command
                    .contains(r#"base_url="http://127.0.0.1:19701/r/cat/main/v1""#));
                assert!(disambig_plan.shell_command.contains("-m 'openai/gpt-5'"));

                // 5. Frontend remote launcher derives scope from option metadata (never naive string splitting).
                let launcher_js = include_str!("../web/launcher.js");
                assert!(launcher_js.contains("function resolveModelOptionRoute("));
                assert!(launcher_js.contains("function selectedModelRouteMeta("));
                assert!(launcher_js.contains("opt.dataset.routeKind"));
                assert!(launcher_js.contains("opt.dataset.scopePrefix"));
                assert!(launcher_js.contains("opt.dataset.bareModel"));

                cat1_srv.abort();
                cat2_srv.abort();
                local_srv.1.abort();
            });
    });
}

#[test]
fn smart_cross_pool_auto_routing_zero_surprise_billing_and_launcher() {
    crate::testenv::with_temp_data_dir("smart-cross-pool-auto-route", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                use axum::body::to_bytes;
                use axum::body::Body;
                use axum::http::{Request, StatusCode};
                use axum::routing::{get, post};
                use crate::state::{App, UseKind};
                use serde_json::Value;
                use std::sync::{Arc, Mutex};
                use tower::ServiceExt;

                let local_hits: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
                let cat_hits: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));

                let local_srv = {
                    let hits = Arc::clone(&local_hits);
                    let app = axum::Router::new()
                        .route(
                            "/v1/models",
                            get(|| async {
                                axum::Json(json!({"data": [
                                    {"id": "local-m1"},
                                    {"id": "local-429"},
                                    {"id": "claude-local"}
                                ]}))
                            }),
                        )
                        .route(
                            "/v1beta/models",
                            get(|| async {
                                axum::Json(json!({"models": [
                                    {"name": "models/gemini-local", "supportedGenerationMethods": ["generateContent"]}
                                ]}))
                            }),
                        )
                        .route(
                            "/v1/responses",
                            post({
                                let hits = Arc::clone(&hits);
                                move |axum::Json(body): axum::Json<Value>| {
                                    let hits = Arc::clone(&hits);
                                    async move {
                                        let m = body["model"].as_str().unwrap_or_default().to_owned();
                                        hits.lock().unwrap().push(("/v1/responses".into(), m.clone()));
                                        if m == "local-429" {
                                            return (
                                                StatusCode::TOO_MANY_REQUESTS,
                                                axum::Json(json!({"error":{"message":"rate limited"}})),
                                            );
                                        }
                                        (
                                            StatusCode::OK,
                                            axum::Json(json!({"id":"resp_local","model":m,"output":[]})),
                                        )
                                    }
                                }
                            }),
                        )
                        .route(
                            "/v1/messages",
                            post({
                                let hits = Arc::clone(&hits);
                                move |axum::Json(body): axum::Json<Value>| {
                                    let hits = Arc::clone(&hits);
                                    async move {
                                        let m = body["model"].as_str().unwrap_or_default().to_owned();
                                        hits.lock().unwrap().push(("/v1/messages".into(), m.clone()));
                                        (
                                            StatusCode::OK,
                                            axum::Json(json!({"id":"msg_local","type":"message","model":m,"content":[]})),
                                        )
                                    }
                                }
                            }),
                        )
                        .route(
                            "/v1beta/models/*rest",
                            post({
                                let hits = Arc::clone(&hits);
                                move |axum::extract::Path(rest): axum::extract::Path<String>| {
                                    let hits = Arc::clone(&hits);
                                    async move {
                                        hits.lock().unwrap().push(("/v1beta/models".into(), rest));
                                        (
                                            StatusCode::OK,
                                            axum::Json(json!({"candidates":[{"content":{"parts":[{"text":"ok"}]}}]})),
                                        )
                                    }
                                }
                            }),
                        );
                    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                    let addr = listener.local_addr().unwrap();
                    let handle = tokio::spawn(async move {
                        let _ = axum::serve(listener, app).await;
                    });
                    (format!("http://{addr}"), handle)
                };

                let cat_catalog = json!({
                    "models": [
                        {
                            "route_id": "market_paid:local-m1:responses",
                            "model": "local-m1",
                            "invoke_model": "local-m1",
                            "wire": "responses",
                            "source": "market_paid",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 2000000,
                            "ask_output_micros_per_m": 6000000,
                            "currency": "USD"
                        },
                        {
                            "route_id": "market_paid:local-429:responses",
                            "model": "local-429",
                            "invoke_model": "local-429",
                            "wire": "responses",
                            "source": "market_paid",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 2000000,
                            "ask_output_micros_per_m": 6000000,
                            "currency": "USD"
                        },
                        {
                            "route_id": "self_free:my/free-m1:responses",
                            "model": "free-m1",
                            "invoke_model": "my/free-m1",
                            "wire": "responses",
                            "source": "self_free",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 0,
                            "ask_output_micros_per_m": 0,
                            "currency": "USD"
                        },
                        {
                            "route_id": "market_paid:free-m1:responses",
                            "model": "free-m1",
                            "invoke_model": "free-m1",
                            "wire": "responses",
                            "source": "market_paid",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 2000000,
                            "ask_output_micros_per_m": 6000000,
                            "currency": "USD"
                        },
                        {
                            "route_id": "self_free:my/free-429:responses",
                            "model": "free-429",
                            "invoke_model": "my/free-429",
                            "wire": "responses",
                            "source": "self_free",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 0,
                            "ask_output_micros_per_m": 0,
                            "currency": "USD"
                        },
                        {
                            "route_id": "market_paid:free-429:responses",
                            "model": "free-429",
                            "invoke_model": "free-429",
                            "wire": "responses",
                            "source": "market_paid",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 2000000,
                            "ask_output_micros_per_m": 6000000,
                            "currency": "USD"
                        },
                        {
                            "route_id": "market_paid:gpt-5.6-terra:responses",
                            "model": "gpt-5.6-terra",
                            "invoke_model": "gpt-5.6-terra",
                            "wire": "responses",
                            "source": "market_paid",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 2500000,
                            "ask_output_micros_per_m": 10000000,
                            "currency": "USD"
                        },
                        {
                            "route_id": "market_paid:offline-paid:responses",
                            "model": "offline-paid",
                            "invoke_model": "offline-paid",
                            "wire": "responses",
                            "source": "market_paid",
                            "online": false,
                            "available": false,
                            "ask_input_micros_per_m": 2500000,
                            "ask_output_micros_per_m": 10000000,
                            "currency": "USD"
                        },
                        {
                            "route_id": "self_free:my/claude-free:messages",
                            "model": "claude-free",
                            "invoke_model": "my/claude-free",
                            "wire": "messages",
                            "source": "self_free",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 0,
                            "ask_output_micros_per_m": 0,
                            "currency": "USD"
                        },
                        {
                            "route_id": "market_paid:claude-paid-only:messages",
                            "model": "claude-paid-only",
                            "invoke_model": "claude-paid-only",
                            "wire": "messages",
                            "source": "market_paid",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 3000000,
                            "ask_output_micros_per_m": 15000000,
                            "currency": "USD"
                        },
                        {
                            "route_id": "market_paid:gemini-paid-only:gemini",
                            "model": "gemini-paid-only",
                            "invoke_model": "gemini-paid-only",
                            "wire": "gemini",
                            "source": "market_paid",
                            "online": true,
                            "available": true,
                            "ask_input_micros_per_m": 1250000,
                            "ask_output_micros_per_m": 5000000,
                            "currency": "USD"
                        }
                    ]
                });

                let cat_srv = {
                    let hits = Arc::clone(&cat_hits);
                    let catalog = Arc::new(cat_catalog);
                    let app = axum::Router::new()
                        .route(
                            "/market/api/buyer/models",
                            get({
                                let catalog = Arc::clone(&catalog);
                                move || {
                                    let catalog = Arc::clone(&catalog);
                                    async move { axum::Json((*catalog).clone()) }
                                }
                            }),
                        )
                        .route(
                            "/v1/responses",
                            post({
                                let hits = Arc::clone(&hits);
                                move |axum::Json(body): axum::Json<Value>| {
                                    let hits = Arc::clone(&hits);
                                    async move {
                                        let m = body["model"].as_str().unwrap_or_default().to_owned();
                                        hits.lock().unwrap().push(("/v1/responses".into(), m.clone()));
                                        if m == "my/free-429" {
                                            return (
                                                StatusCode::TOO_MANY_REQUESTS,
                                                axum::Json(json!({"error":{"message":"self free 429"}})),
                                            );
                                        }
                                        (
                                            StatusCode::OK,
                                            axum::Json(json!({"id":"resp_cat","model":m,"output":[]})),
                                        )
                                    }
                                }
                            }),
                        )
                        .route(
                            "/v1/messages",
                            post({
                                let hits = Arc::clone(&hits);
                                move |axum::Json(body): axum::Json<Value>| {
                                    let hits = Arc::clone(&hits);
                                    async move {
                                        let m = body["model"].as_str().unwrap_or_default().to_owned();
                                        hits.lock().unwrap().push(("/v1/messages".into(), m.clone()));
                                        (
                                            StatusCode::OK,
                                            axum::Json(json!({"id":"msg_cat","type":"message","model":m,"content":[]})),
                                        )
                                    }
                                }
                            }),
                        )
                        .route(
                            "/v1beta/models/*rest",
                            post({
                                let hits = Arc::clone(&hits);
                                move |axum::extract::Path(rest): axum::extract::Path<String>| {
                                    let hits = Arc::clone(&hits);
                                    async move {
                                        hits.lock().unwrap().push(("/v1beta/models".into(), rest));
                                        (
                                            StatusCode::OK,
                                            axum::Json(json!({"candidates":[{"content":{"parts":[{"text":"cat-ok"}]}}]})),
                                        )
                                    }
                                }
                            }),
                        );
                    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                    let addr = listener.local_addr().unwrap();
                    let handle = tokio::spawn(async move {
                        let _ = axum::serve(listener, app).await;
                    });
                    (format!("http://{addr}"), handle)
                };

                let app = App::open_for_mode(false).await.unwrap();
                let router = crate::control::router(Arc::clone(&app));

                let save_conn = |payload: Value| {
                    let router = router.clone();
                    let token = app.token.clone();
                    async move {
                        let resp = router
                            .oneshot(
                                Request::post("/api/connections")
                                    .header("authorization", format!("Bearer {token}"))
                                    .header("content-type", "application/json")
                                    .body(Body::from(payload.to_string()))
                                    .unwrap(),
                            )
                            .await
                            .unwrap();
                        let status = resp.status();
                        let body_bytes = to_bytes(resp.into_body(), 1 << 20).await.unwrap();
                        assert_eq!(
                            status,
                            StatusCode::OK,
                            "save_conn failed: {}",
                            String::from_utf8_lossy(&body_bytes)
                        );
                    }
                };

                // Save enabled local Responses, Messages, and Gemini connections + CAT Platform connection.
                save_conn(json!({
                    "label": "Local OpenAI",
                    "base": format!("{}/v1/", local_srv.0),
                    "protocol": "responses",
                    "key": "sk-local-resp",
                    "models": ["local-m1", "local-429"]
                }))
                .await;
                save_conn(json!({
                    "label": "Local Claude",
                    "base": format!("{}/v1/", local_srv.0),
                    "protocol": "messages",
                    "key": "sk-local-msg",
                    "models": ["claude-local"]
                }))
                .await;
                save_conn(json!({
                    "label": "Local Gemini",
                    "base": format!("{}/v1beta", local_srv.0),
                    "protocol": "gemini_api_key",
                    "key": "sk-local-gem",
                    "models": ["gemini-local"]
                }))
                .await;
                save_conn(json!({
                    "label": "CAT Main",
                    "base": cat_srv.0,
                    "protocol": "cat_platform",
                    "cat_key_mode": "override",
                    "key": "sk-cat-auto"
                }))
                .await;

                // 1. Owned local `local-m1` routes to local owned pool even though CAT paid also has it.
                let resp = router
                    .clone()
                    .oneshot(
                        Request::post("/r/auto/v1/responses")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"model": "local-m1", "input": "hi"}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp.status(), StatusCode::OK);
                assert_eq!(local_hits.lock().unwrap().as_slice(), &[("/v1/responses".into(), "local-m1".into())]);
                assert!(cat_hits.lock().unwrap().is_empty(), "owned local model must never hit CAT paid");

                // 2. CRITICAL ZERO-SURPRISE-BILLING GUARD: owned local `local-429` returning 429 MUST NOT
                //    silently fall back to CAT `market_paid` `local-429`!
                local_hits.lock().unwrap().clear();
                cat_hits.lock().unwrap().clear();
                let resp_429 = router
                    .clone()
                    .oneshot(
                        Request::post("/r/auto/v1/responses")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"model": "local-429", "input": "hi"}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_429.status(), StatusCode::TOO_MANY_REQUESTS);
                assert_eq!(local_hits.lock().unwrap().len(), 1);
                assert!(
                    cat_hits.lock().unwrap().is_empty(),
                    "429 on owned local model MUST NEVER fall over to paid CAT"
                );

                // 3. Owned CAT `self_free` `free-m1` routes to CAT with `my/free-m1` ($0) even though
                //    CAT `market_paid` also declares `free-m1`.
                cat_hits.lock().unwrap().clear();
                let resp_free = router
                    .clone()
                    .oneshot(
                        Request::post("/r/auto/v1/responses")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"model": "free-m1", "input": "hi"}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_free.status(), StatusCode::OK);
                assert_eq!(
                    cat_hits.lock().unwrap().as_slice(),
                    &[("/v1/responses".into(), "my/free-m1".into())]
                );

                // 4. CRITICAL ZERO-SURPRISE-BILLING GUARD: CAT `self_free` `free-429` returning 429
                //    MUST NOT fall back to CAT `market_paid` `free-429`!
                cat_hits.lock().unwrap().clear();
                let resp_free_429 = router
                    .clone()
                    .oneshot(
                        Request::post("/r/auto/v1/responses")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"model": "free-429", "input": "hi"}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_free_429.status(), StatusCode::TOO_MANY_REQUESTS);
                assert_eq!(
                    cat_hits.lock().unwrap().as_slice(),
                    &[("/v1/responses".into(), "my/free-429".into())],
                    "429 on CAT self_free MUST NEVER fall back to paid CAT"
                );

                // 5. CAT-only paid models (`gpt-5.6-terra` on /v1/responses and `claude-paid-only` on /v1/messages)
                //    route seamlessly to CAT `market_paid` with CatBuyerMarketPaid accounting!
                cat_hits.lock().unwrap().clear();
                let resp_paid = router
                    .clone()
                    .oneshot(
                        Request::post("/r/auto/v1/responses")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"model": "gpt-5.6-terra", "input": "hi"}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_paid.status(), StatusCode::OK);
                let _ = to_bytes(resp_paid.into_body(), 1 << 20).await.unwrap();
                let resp_claude_paid = router
                    .clone()
                    .oneshot(
                        Request::post("/r/auto/v1/messages")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"model": "claude-paid-only", "messages": [{"role":"user","content":"hi"}], "max_tokens": 16}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_claude_paid.status(), StatusCode::OK);
                let _ = to_bytes(resp_claude_paid.into_body(), 1 << 20).await.unwrap();
                let resp_claude_free = router
                    .clone()
                    .oneshot(
                        Request::post("/r/auto/v1/messages")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"model": "claude-free", "messages": [{"role":"user","content":"hi"}], "max_tokens": 16}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_claude_free.status(), StatusCode::OK);
                let _ = to_bytes(resp_claude_free.into_body(), 1 << 20).await.unwrap();
                assert_eq!(
                    cat_hits.lock().unwrap().as_slice(),
                    &[
                        ("/v1/responses".into(), "gpt-5.6-terra".into()),
                        ("/v1/messages".into(), "claude-paid-only".into()),
                        ("/v1/messages".into(), "my/claude-free".into()),
                    ]
                );
                let records = app.records.lock().unwrap().clone();
                assert!(records.iter().any(|r| r.model == "gpt-5.6-terra" && r.use_kind == Some(UseKind::CatBuyerMarketPaid)));
                assert!(records.iter().any(|r| r.model == "claude-paid-only" && r.use_kind == Some(UseKind::CatBuyerMarketPaid)));
                assert!(records.iter().any(|r| r.model == "claude-free" && r.use_kind == Some(UseKind::CatBuyerSelfFree)));

                // 6. Explicit prefix injection & unknown model fail closed with 404 on `/r/auto`.
                for rejected in ["cat/gpt-5.6-terra", "my/free-m1", "pool/local-m1", "nonexistent-model"] {
                    let r = router
                        .clone()
                        .oneshot(
                            Request::post("/r/auto/v1/responses")
                                .header("authorization", format!("Bearer {}", app.api_token))
                                .header("content-type", "application/json")
                                .body(Body::from(json!({"model": rejected, "input": "hi"}).to_string()))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(r.status(), StatusCode::NOT_FOUND, "must reject {rejected} on /r/auto");
                }

                // 7. GET /r/auto/v1/models returns deduplicated union of bare slugs across owned + self_free + market_paid (excluding offline).
                let models_resp = router
                    .clone()
                    .oneshot(
                        Request::get("/r/auto/v1/models")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(models_resp.status(), StatusCode::OK);
                let models_json: Value = serde_json::from_slice(
                    &to_bytes(models_resp.into_body(), 1 << 20).await.unwrap(),
                )
                .unwrap();
                let ids: Vec<String> = models_json["data"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|row| row["id"].as_str().unwrap().to_owned())
                    .collect();
                for expected in ["local-m1", "free-m1", "gpt-5.6-terra", "claude-local", "claude-free", "claude-paid-only"] {
                    assert!(ids.iter().any(|id| id == expected), "missing {expected} in /r/auto/v1/models: {ids:?}");
                }
                assert!(!ids.iter().any(|id| id == "offline-paid"), "offline CAT model must not appear in /r/auto/v1/models");
                assert!(ids.iter().filter(|id| id.as_str() == "free-m1").count() == 1, "union must be deduplicated");

                // 8. Gemini `/r/auto/v1beta/models` + dispatch routes local Gemini locally and CAT-only Gemini to CAT.
                let gem_list = router
                    .clone()
                    .oneshot(
                        Request::get("/r/auto/v1beta/models")
                            .header("authorization", format!("Bearer {}", app.api_token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(gem_list.status(), StatusCode::OK);
                let gem_json: Value = serde_json::from_slice(
                    &to_bytes(gem_list.into_body(), 1 << 20).await.unwrap(),
                )
                .unwrap();
                let gem_names: Vec<&str> = gem_json["models"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|m| m["name"].as_str().unwrap())
                    .collect();
                assert!(gem_names.contains(&"models/gemini-local"));
                assert!(gem_names.contains(&"models/gemini-paid-only"));

                // 9. Launcher preview API with cross_pool_auto: true vs false.
                let project_dir = std::env::temp_dir();
                let preview = |endpoint: &'static str, model: &str, auto: bool| {
                    let router = router.clone();
                    let token = app.token.clone();
                    let project_dir = project_dir.to_string_lossy().into_owned();
                    let model = model.to_owned();
                    async move {
                        let resp = router
                            .oneshot(
                                Request::post(endpoint)
                                    .header("authorization", format!("Bearer {token}"))
                                    .header("host", "127.0.0.1:19701")
                                    .header("content-type", "application/json")
                                    .body(Body::from(
                                        json!({
                                            "project_dir": project_dir,
                                            "model": model,
                                            "cross_pool_auto": auto
                                        })
                                        .to_string(),
                                    ))
                                    .unwrap(),
                            )
                            .await
                            .unwrap();
                        assert_eq!(resp.status(), StatusCode::OK);
                        let bytes = to_bytes(resp.into_body(), 1 << 20).await.unwrap();
                        serde_json::from_slice::<crate::agy_launcher::AgyLaunchPlan>(&bytes).unwrap()
                    }
                };
                // Explicit `my/*` NEVER downgrades to `/r/auto` even if `cross_pool_auto: true`.
                let codex_explicit_my_even_with_auto =
                    preview("/api/launcher/codex/preview", "my/free-m1", true).await;
                assert_eq!(codex_explicit_my_even_with_auto.base_url, "http://127.0.0.1:19701/r/my");
                assert!(codex_explicit_my_even_with_auto.shell_command.contains(r#"base_url="http://127.0.0.1:19701/r/my/v1""#));
                assert!(codex_explicit_my_even_with_auto.shell_command.contains("-m 'free-m1'"));

                // Auto (empty model) and bare unscoped models emit `/r/auto` when `cross_pool_auto: true`.
                let codex_auto_empty = preview("/api/launcher/codex/preview", "", true).await;
                assert_eq!(codex_auto_empty.base_url, "http://127.0.0.1:19701/r/auto");
                assert!(codex_auto_empty.shell_command.contains(r#"base_url="http://127.0.0.1:19701/r/auto/v1""#));

                let codex_auto_bare = preview("/api/launcher/codex/preview", "free-m1", true).await;
                assert_eq!(codex_auto_bare.base_url, "http://127.0.0.1:19701/r/auto");
                assert!(codex_auto_bare.shell_command.contains(r#"base_url="http://127.0.0.1:19701/r/auto/v1""#));
                assert!(codex_auto_bare.shell_command.contains("-m 'free-m1'"));

                let codex_locked = preview("/api/launcher/codex/preview", "my/free-m1", false).await;
                assert_eq!(codex_locked.base_url, "http://127.0.0.1:19701/r/my");
                assert!(codex_locked.shell_command.contains(r#"base_url="http://127.0.0.1:19701/r/my/v1""#));
                assert!(codex_locked.shell_command.contains("-m 'free-m1'"));

                let claude_explicit_my = preview("/api/launcher/claude/preview", "my/claude-free", true).await;
                assert_eq!(claude_explicit_my.base_url, "http://127.0.0.1:19701/r/my");
                assert_eq!(claude_explicit_my.env.get("ANTHROPIC_BASE_URL").map(String::as_str), Some("http://127.0.0.1:19701/r/my"));
                assert_eq!(claude_explicit_my.env.get("ANTHROPIC_MODEL").map(String::as_str), Some("claude-free"));
                assert_eq!(claude_explicit_my.env.get("ANTHROPIC_DEFAULT_HAIKU_MODEL").map(String::as_str), Some("claude-free"));

                // Bare owned Claude model with cross_pool_auto=true also pins Haiku helpers so
                // hidden background calls never spill to paid CAT Haiku.
                let claude_local_auto = preview("/api/launcher/claude/preview", "claude-local", true).await;
                assert_eq!(claude_local_auto.base_url, "http://127.0.0.1:19701/r/auto");
                assert_eq!(claude_local_auto.env.get("ANTHROPIC_DEFAULT_HAIKU_MODEL").map(String::as_str), Some("claude-local"));
                assert_eq!(claude_local_auto.env.get("ANTHROPIC_SMALL_FAST_MODEL").map(String::as_str), Some("claude-local"));

                // Explicit legacy `connection/...` pin stays pinned even when cross_pool_auto=true.
                let conns_now = crate::connections::saved().unwrap();
                let local_resp_conn = conns_now.iter().find(|c| c.label == "Local OpenAI").unwrap();
                let legacy_pin = local_resp_conn.model_id(0);
                let codex_legacy_pin = preview("/api/launcher/codex/preview", &legacy_pin, true).await;
                assert_eq!(codex_legacy_pin.base_url, "http://127.0.0.1:19701");
                assert!(codex_legacy_pin.shell_command.contains(&format!("-m '{legacy_pin}'")));

                // Connection slug `"auto"` remains valid (backward compat for `/r/cat/auto/...`).
                assert!(crate::connections::is_valid_cat_scope_slug("auto"));

                // 10. Frontend launcher.js invariants (always-on /r/auto free switch, decluttered model header, no redundant readiness stepper).
                let launcher_js = include_str!("../web/launcher.js");
                assert!(launcher_js.contains("cross_pool_auto: isCrossPoolAutoEffective()"));
                assert!(!launcher_js.contains("launcher-cross-pool-toggle"));
                assert!(!launcher_js.contains("自由切模型"));
                assert!(!launcher_js.contains("会话内 /model 自由切"));
                assert!(!launcher_js.contains("CAT 私有 $0 就绪"));
                assert!(!launcher_js.contains("CAT 私有 · $0"));
                assert!(!launcher_js.contains("CAT 私有可用"));
                assert!(launcher_js.contains("preserveValid"));
                assert!(launcher_js.contains("launcher-action-hint"));
                assert!(launcher_js.contains("maybePrewarmLauncher"));
                assert!(launcher_js.contains("launcherPrewarmed"));
                assert!(launcher_js.contains("backgroundRefresh"));
                assert!(launcher_js.contains("initialTerminalsPending"));
                let index_html = include_str!("../web/index.html");
                assert!(!index_html.contains(r#"id="launcher-readiness""#));
                assert!(index_html.contains(r#"id="launcher-action-hint""#));
                let workspace_css = include_str!("../web/workspace.css");
                assert!(!workspace_css.contains(".launcher-readiness {"));
                assert!(!workspace_css.contains(".readiness-node"));
                assert!(workspace_css.contains(".launcher-action-hint"));
                assert!(workspace_css.contains(".launcher-footer:not(:has(> :not([hidden])))"));

                cat_srv.1.abort();
                local_srv.1.abort();
            });
    });
}

#[test]
fn readable_alias_hardening_guards_shadowing_toggle_stability_wires_and_url_safety() {
    use crate::connections::{compute_readable_aliases, CatModel, CatModelSource, Connection};

    let make_cat = |id: &str, label: &str, enabled: bool, cat_models: Vec<CatModel>| -> Connection {
        serde_json::from_value(json!({
            "id": id,
            "label": label,
            "base": "https://cat.example.com",
            "protocol": "cat_platform",
            "key": "",
            "models": cat_models.iter().map(|m| m.model.clone()).collect::<Vec<_>>(),
            "enabled": enabled,
            "private_bridge_enabled": false,
            "cat_models": cat_models,
            "cat_key_mode": "global"
        }))
        .unwrap()
    };
    let make_direct = |id: &str, label: &str, protocol: &str, models: Vec<&str>| -> Connection {
        serde_json::from_value(json!({
            "id": id,
            "label": label,
            "base": "https://api.example.com",
            "protocol": protocol,
            "key": "sk-test",
            "models": models,
            "enabled": true,
            "private_bridge_enabled": false,
            "cat_models": [],
            "cat_key_mode": "global"
        }))
        .unwrap()
    };
    let paid_row = |route_id: &str, model: &str, wire: &str| CatModel {
        route_id: route_id.to_owned(),
        model: model.to_owned(),
        invoke_model: model.to_owned(),
        wire: wire.to_owned(),
        source: CatModelSource::MarketPaid,
        online: true,
        available: true,
        ask_input_micros_per_m: None,
        ask_output_micros_per_m: None,
        currency: "USD".to_owned(),
    };

    // 1. Local model literally named `cat/main/g` or `pin/work/g` must NEVER be shadowed!
    let cat_main = make_cat("cat-main-id", "CAT Main", true, vec![paid_row("r1", "g", "gemini")]);
    let cat_backup = make_cat("cat-backup-id", "CAT Backup", true, vec![paid_row("r2", "g", "gemini")]);
    let local_work = make_direct("work-id", "Work", "responses", vec!["g"]);
    let local_weird = make_direct(
        "weird-id",
        "Weird",
        "responses",
        vec!["cat/main/g", "pin/work/g"],
    );
    let aliases = compute_readable_aliases(&[
        cat_main.clone(),
        cat_backup.clone(),
        local_work.clone(),
        local_weird.clone(),
    ]);
    let main_alias = aliases.alias_for_id(&cat_main.cat_model_id("r1")).unwrap();
    assert_ne!(
        main_alias, "cat/main/g",
        "CAT disambiguated alias must never collide with an enabled local model name"
    );
    assert!(main_alias.starts_with("cat/main/g-"));
    assert_eq!(
        aliases.auto_model_for_id(&cat_main.cat_model_id("r1")),
        Some("g"),
        "/r/auto must preserve real provider slug 'g' instead of disambiguated hash suffix"
    );
    assert_eq!(
        aliases.resolve("cat/main/g", Some("gemini")),
        None,
        "local model name cat/main/g must not resolve to CAT"
    );
    let work_pin = aliases.alias_for_id(&local_work.model_id(0)).unwrap();
    assert_ne!(
        work_pin, "pin/work/g",
        "direct pin alias must never be shadowed by another connection's literal model name"
    );
    assert!(work_pin.starts_with("pin/work/g-"));
    assert_eq!(
        aliases.auto_model_for_id(&local_work.model_id(0)),
        Some("g"),
        "/r/auto must preserve real local provider slug 'g' even when pin alias is disambiguated"
    );

    // 2. Enabled + disabled CAT connections with same model BOTH get slugged so toggling never flips accounts.
    let cat_a = make_cat("cat-a", "CAT Alpha", true, vec![paid_row("ra", "gpt-6", "responses")]);
    let cat_b = make_cat("cat-b", "CAT Beta", false, vec![paid_row("rb", "gpt-6", "responses")]);
    let toggle_aliases = compute_readable_aliases(&[cat_a.clone(), cat_b.clone()]);
    assert_eq!(
        toggle_aliases.alias_for_id(&cat_a.cat_model_id("ra")),
        Some("cat/alpha/gpt-6")
    );
    assert_eq!(
        toggle_aliases.alias_for_id(&cat_b.cat_model_id("rb")),
        Some("cat/beta/gpt-6")
    );

    // 3. Reserved URL segments (`v1`, `v1beta`, `r`, `auto`) must never become bare CAT scope slugs.
    let cat_v1 = make_cat("cat-v1-id", "CAT V1", true, vec![paid_row("rv1", "gpt-6", "responses")]);
    let cat_v2 = make_cat("cat-v2-id", "CAT V2", true, vec![paid_row("rv2", "gpt-6", "responses")]);
    let reserved_aliases = compute_readable_aliases(&[cat_v1.clone(), cat_v2.clone()]);
    let (v1_scope, _) = reserved_aliases
        .scope_and_bare_for_id(&cat_v1.cat_model_id("rv1"))
        .expect("CAT V1 must receive a valid disambiguated scope");
    let v1_slug = v1_scope.strip_prefix("/r/cat/").unwrap();
    assert_ne!(v1_slug, "v1", "CAT V1 must not use reserved slug 'v1'");
    assert!(
        crate::connections::is_valid_cat_scope_slug(v1_slug),
        "generated CAT scope slug '{v1_slug}' must be accepted by router validator"
    );
    assert_eq!(toggle_aliases.resolve("cat/gpt-6", Some("responses")), None);

    // 3. Two different CAT connections on DIFFERENT wires still disambiguate per connection.
    let cat_resp = make_cat("cat-r", "CAT Resp", true, vec![paid_row("rr", "gpt-6", "responses")]);
    let cat_msg = make_cat("cat-m", "CAT Msg", true, vec![paid_row("rm", "gpt-6", "messages")]);
    let cross_wire = compute_readable_aliases(&[cat_resp.clone(), cat_msg.clone()]);
    assert_eq!(
        cross_wire.alias_for_id(&cat_resp.cat_model_id("rr")),
        Some("cat/resp/gpt-6")
    );
    assert_eq!(
        cross_wire.alias_for_id(&cat_msg.cat_model_id("rm")),
        Some("cat/msg/gpt-6")
    );

    // 4. URL-unsafe segments (`.`, `%`) fall back to canonical ID rather than mutating identity in URLs.
    let cat_url = make_cat(
        "cat-url",
        "CAT URL",
        true,
        vec![
            paid_row("rdot", "org/./g", "gemini"),
            paid_row("rpct", "a%2Fb", "gemini"),
        ],
    );
    let url_aliases = compute_readable_aliases(&[cat_url.clone()]);
    assert_eq!(
        url_aliases.alias_for_id(&cat_url.cat_model_id("rdot")),
        Some(cat_url.cat_model_id("rdot").as_str())
    );
    assert_eq!(
        url_aliases.alias_for_id(&cat_url.cat_model_id("rpct")),
        Some(cat_url.cat_model_id("rpct").as_str())
    );

    // 5. Fast-path prefix check rejects bare names immediately.
    assert!(!crate::connections::is_readable_alias_prefix("gemini-2.5-pro"));
    assert!(!crate::connections::is_readable_alias_prefix("gpt-5.4"));
    assert!(crate::connections::is_readable_alias_prefix("my/gpt-6-luna"));
    assert!(crate::connections::is_readable_alias_prefix("cat/gpt-6-luna"));
    assert!(crate::connections::is_readable_alias_prefix("pin/work/gpt-5.4"));
}

#[test]
fn egress_warmup_skips_unconfigured_and_proxy_status_never_leaks_api_key_in_region() {
    use axum::{
        body::{to_bytes, Body},
        http::{Request, StatusCode},
    };
    use serde_json::Value;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("egress-warmup-and-status", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = App::open_with_options(false, true).await.unwrap();

            // 1. Unconfigured workspace: warm_up_default_egress_proxy skips silently with Ok(None).
            let warmed = crate::control::warm_up_default_egress_proxy(&app, "unit_test")
                .await
                .expect("unconfigured warm-up must not error");
            assert_eq!(warmed, None);

            // 2. When CAT key is stored (pointing at unreachable loopback port) and proxy isn't running yet,
            //    GET /api/terminal/proxy-status MUST report available=true, running=false, and NEVER leak the key in region!
            let secret_key = "sk-cat-super-secret-do-not-leak-9999";
            let mut cfg = app.config.read().await.clone();
            cfg.cat_relay.gateway_url = "http://127.0.0.1:1".into();
            app.save_config_locked(cfg).await.unwrap();
            crate::keychain::set(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF, secret_key).unwrap();
            crate::keychain::set(
                crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF,
                "http://127.0.0.1:1",
            )
            .unwrap();

            let router = crate::control::router(app.clone());
            let resp = router
                .oneshot(
                    Request::builder()
                        .uri("/api/terminal/proxy-status")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("host", "127.0.0.1:19701")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let body: Value =
                serde_json::from_slice(&to_bytes(resp.into_body(), 16384).await.unwrap()).unwrap();
            assert_eq!(body["available"], true);
            assert_eq!(body["running"], false);
            assert!(
                body["region"].is_null(),
                "region must never leak CAT API key: {body}"
            );
            assert!(
                !body.to_string().contains(secret_key),
                "proxy-status payload must never contain secret key: {body}"
            );

            // 3. When a local proxy is active (via mock CAT wss_relay profile), warm_up_default_egress_proxy
            //    starts it and GET /api/terminal/proxy-status reports running=true + proxy_url.
            let gw_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let gw_addr = gw_listener.local_addr().unwrap();
            let gw_url = format!("http://{gw_addr}");
            let gw_task = tokio::spawn(async move {
                use axum::{routing::get, Json, Router};
                let mock = Router::new().route(
                    "/market/api/egress/profile",
                    get(|| async {
                        Json(serde_json::json!({
                            "mode": "wss_relay",
                            "fallback_wss_relay": true
                        }))
                    }),
                );
                let _ = axum::serve(gw_listener, mock).await;
            });

            let mut cfg = app.config.read().await.clone();
            cfg.cat_relay.gateway_url = gw_url.clone();
            app.save_config_locked(cfg).await.unwrap();
            crate::keychain::set(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF, &gw_url)
                .unwrap();

            let proxy_url = crate::control::warm_up_default_egress_proxy(&app, "unit_test_warm")
                .await
                .expect("warm-up against mock gateway should succeed")
                .expect("should return proxy URL");
            assert!(proxy_url.starts_with("http://127.0.0.1:"));

            // Second warm-up call reuses the exact running proxy URL.
            let proxy_url_2 =
                crate::control::warm_up_default_egress_proxy(&app, "unit_test_reuse")
                    .await
                    .unwrap()
                    .unwrap();
            assert_eq!(proxy_url, proxy_url_2);

            let router2 = crate::control::router(app.clone());
            let resp2 = router2
                .oneshot(
                    Request::builder()
                        .uri("/api/terminal/proxy-status")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("host", "127.0.0.1:19701")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp2.status(), StatusCode::OK);
            let body2: Value =
                serde_json::from_slice(&to_bytes(resp2.into_body(), 16384).await.unwrap()).unwrap();
            assert_eq!(body2["available"], true);
            assert_eq!(body2["running"], true);
            assert_eq!(body2["proxy_url"], proxy_url);

            app.shutdown_cat_relays();
            gw_task.abort();
        });
    });
}

#[test]
fn ui_polish_invariants_egress_launcher_and_fullbleed_terminal() {
    let vm_html = include_str!("../web/vm.html");
    let desktop_js = include_str!("../web/desktop.js");
    let index_html = include_str!("../web/index.html");
    let terminal_js = include_str!("../web/terminal.js");
    let workspace_css = include_str!("../web/workspace.css");

    // 1. Minimalist single-card 固定出口 in vm.html & index.html
    assert!(vm_html.contains("id=\"host-egress-title\">固定出口</h2>"));
    assert!(vm_html.contains("多台设备共用同一 IP，减少因地址变化触发的验证。"));
    assert!(index_html.contains("id=\"cat-egress-title\">固定出口</h2>"));
    assert!(index_html.contains("多台设备共用同一 IP，减少因地址变化触发的验证。"));
    assert!(vm_html.contains("class=\"egress-kv-list\""));
    assert!(vm_html.contains("egress-action-btn"));
    assert!(!vm_html.contains("id=\"host-egress-proxy-note\""));
    assert!(index_html.contains("class=\"egress-kv-list\""));
    assert!(!index_html.contains("id=\"cat-egress-proxy-note\""));

    // 2. Full-width aligned 启动器 with 2-column model+terminal grid and unified fluid layout
    assert!(index_html.contains("class=\"launcher-model-terminal-grid\""));
    assert!(index_html.contains("class=\"launcher-cta-primary-group\""));
    assert!(workspace_css.contains("grid-template-columns: minmax(0, 1fr) clamp(260px, 34%, 400px);"));
    assert!(workspace_css.contains("grid-template-columns: repeat(3, minmax(0, 1fr));"));
    assert!(!workspace_css.contains("max-width: 760px;"));
    assert!(!workspace_css.contains("max-width: 1280px;"));
    let launcher_js = include_str!("../web/launcher.js");
    let connections_js = include_str!("../web/connections.js");
    let request_history_js = include_str!("../web/request-history.js");
    assert!(launcher_js.contains("本机"));
    assert!(launcher_js.contains("云端自用"));
    assert!(launcher_js.contains("云端计费"));
    assert!(launcher_js.contains("\"自用\""));
    assert!(launcher_js.contains("\"按量\""));
    assert!(!launcher_js.contains("免费"));
    assert!(!connections_js.contains("免费"));
    assert!(!connections_js.contains("自有免费 self_free"));
    assert!(!connections_js.contains("CAT 付费 market_paid"));
    assert!(connections_js.contains("云端自用（不扣余额）"));
    assert!(connections_js.contains("云端计费（按量计费）"));
    assert!(!request_history_js.contains("免费"));
    assert!(request_history_js.contains("云端自用（不扣余额）"));
    assert!(request_history_js.contains("云端计费（按量计费）"));

    // 3. Full-bleed 终端 + single-layer clean tabs + hidden return-bar on top-level sidebar pages (including terminal)
    assert!(index_html.contains("document.body.dataset.activePage = tab;"));
    assert!(workspace_css.contains("body[data-active-page=\"terminal\"] > .workspace-main"));
    assert!(
        desktop_js.contains("SUBVIEW_RETURN_PAGES")
            && desktop_js.contains("new Set([\"settings\", \"network\"])")
            && desktop_js.contains("!canReturn || !origin && !fallbackToSettings"),
        "return-bar must be restricted to settings/network subviews (hidden on terminal & top-level pages)"
    );
    assert!(terminal_js.contains("term-tab-title"));
    assert!(
        !terminal_js.contains("term-tab-pill"),
        "terminal tabs must not cram model/proxy pills inside the tab button"
    );
}

#[test]
fn launcher_preferences_persist_per_tool_models_and_reject_invalid_inputs() {
    use crate::control;
    use crate::state::App;
    use axum::body::{to_bytes, Body};
    use axum::http::{Request, StatusCode};
    use serde_json::{json, Value};
    use std::sync::Arc;
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("launcher-prefs-roundtrip", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let r = control::router(Arc::clone(&app));

                let post_prefs = |router: axum::Router, token: String, body: Value| async move {
                    let resp = router
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/launcher/preferences")
                                .header("authorization", format!("Bearer {token}"))
                                .header("content-type", "application/json")
                                .body(Body::from(body.to_string()))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    let status = resp.status();
                    let bytes = to_bytes(resp.into_body(), 64 * 1024).await.unwrap();
                    let val: Value = serde_json::from_slice(&bytes).unwrap();
                    (status, val)
                };

                // 1. Initial GET /api/launcher/terminals returns empty preferences.
                let init_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/api/launcher/terminals")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(init_resp.status(), StatusCode::OK);
                let init_json: Value = serde_json::from_slice(
                    &to_bytes(init_resp.into_body(), 64 * 1024).await.unwrap(),
                )
                .unwrap();
                assert!(init_json["last_tool"].is_null());
                assert_eq!(init_json["last_models"], json!({}));
                assert!(init_json["embedded_proxy"].is_null());

                // 2. Save per-tool models across agy, codex, and claude_code (normalized to claude) + last_tool + embedded_proxy.
                let (st1, v1) = post_prefs(
                    r.clone(),
                    app.token.clone(),
                    json!({ "tool": "agy", "model": "my/gemini-2.5-pro", "last_tool": "agy" }),
                )
                .await;
                assert_eq!(st1, StatusCode::OK);
                assert_eq!(v1["last_tool"], "agy");
                assert_eq!(v1["last_models"]["agy"], "my/gemini-2.5-pro");

                let (st2, v2) = post_prefs(
                    r.clone(),
                    app.token.clone(),
                    json!({ "tool": "codex", "model": "gpt-5.4", "last_tool": "codex", "embedded_proxy": true }),
                )
                .await;
                assert_eq!(st2, StatusCode::OK);
                assert_eq!(v2["last_tool"], "codex");
                assert_eq!(v2["embedded_proxy"], true);
                assert_eq!(v2["last_models"]["agy"], "my/gemini-2.5-pro");
                assert_eq!(v2["last_models"]["codex"], "gpt-5.4");

                let (st3, v3) = post_prefs(
                    r.clone(),
                    app.token.clone(),
                    json!({ "tool": "claude_code", "model": "cat/claude-sonnet-4-6", "last_tool": "claude_code" }),
                )
                .await;
                assert_eq!(st3, StatusCode::OK);
                assert_eq!(v3["last_tool"], "claude");
                assert_eq!(v3["last_models"]["claude"], "cat/claude-sonnet-4-6");

                // 3. Reject invalid tool names, missing tool for model, overly long models, and control chars.
                for bad_payload in [
                    json!({ "tool": "bash", "model": "gpt-5.4" }),
                    json!({ "last_tool": "../etc" }),
                    json!({ "model": "gpt-5.4" }),
                    json!({ "tool": "codex", "model": "a".repeat(300) }),
                    json!({ "tool": "codex", "model": "gpt-5.4\nrm -rf /" }),
                ] {
                    let (bad_st, bad_val) =
                        post_prefs(r.clone(), app.token.clone(), bad_payload).await;
                    assert_eq!(bad_st, StatusCode::BAD_REQUEST, "expected 400, got {bad_val}");
                }

                // 4. Reload a fresh App instance on the same SQLite store to verify durable persistence across restarts.
                drop(r);
                drop(app);
                let reloaded = App::open_for_mode(false).await.unwrap();
                let r2 = control::router(Arc::clone(&reloaded));
                let after_resp = r2
                    .oneshot(
                        Request::builder()
                            .uri("/api/launcher/terminals")
                            .header("authorization", format!("Bearer {}", reloaded.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(after_resp.status(), StatusCode::OK);
                let after_json: Value = serde_json::from_slice(
                    &to_bytes(after_resp.into_body(), 64 * 1024).await.unwrap(),
                )
                .unwrap();
                assert_eq!(after_json["last_tool"], "claude");
                assert_eq!(after_json["embedded_proxy"], true);
                assert_eq!(after_json["last_models"]["agy"], "my/gemini-2.5-pro");
                assert_eq!(after_json["last_models"]["codex"], "gpt-5.4");
                assert_eq!(after_json["last_models"]["claude"], "cat/claude-sonnet-4-6");
            });
    });
}

#[test]
fn software_update_egress_autoprobing_and_launcher_memory_ui_invariants() {
    let vm_html = include_str!("../web/vm.html");
    let desktop_js = include_str!("../web/desktop.js");
    let index_html = include_str!("../web/index.html");
    let launcher_js = include_str!("../web/launcher.js");

    // 1. Software update card uses structured div#update-notes, native 立即更新 CTA, and zero innerHTML.
    assert!(vm_html.contains(r#"<div id="update-notes" class="update-notes-box"></div>"#));
    assert!(!vm_html.contains(r#"<pre id="update-notes""#));
    assert!(vm_html.contains("立即更新</button>"));
    assert!(!vm_html.contains("安装更新…"));
    assert!(!desktop_js.contains("安装更新…"));
    for required_id in [
        "update-available",
        "update-notes",
        "apply-update-btn",
        "apply-update-cancel",
        "apply-update-confirm-note",
        "check-update-btn",
        "update-version-pill",
        "update-latest-badge",
        "update-status",
        "update-reason",
    ] {
        assert!(
            vm_html.contains(&format!(r#"id="{required_id}""#)),
            "vm.html must preserve DOM id #{required_id}"
        );
    }
    let notes_fn = desktop_js
        .split("function renderReleaseNotes(")
        .nth(1)
        .and_then(|s| s.split("function resetHostUpdateConfirm(").next())
        .expect("desktop.js must define renderReleaseNotes");
    assert!(
        !notes_fn.contains("innerHTML"),
        "renderReleaseNotes must NEVER use innerHTML"
    );

    // 2. Egress card removes bulky header check button and moves icon-only refresh next to exit value + auto-probe.
    let vm_egress_head = vm_html
        .split(r#"id="host-egress-manage-link""#)
        .nth(1)
        .and_then(|s| s.split("</div>").next())
        .expect("vm.html must contain #host-egress-manage-link header actions");
    assert!(
        !vm_egress_head.contains("host-egress-seat-check-btn"),
        "vm.html egress header actions must only show 管理 ↗, not a bulky check button"
    );
    assert!(vm_html.contains("egress-check-icon-btn"));
    assert!(desktop_js.contains("EGRESS_AUTO_CHECK_TTL_MS"));
    assert!(desktop_js.contains("maybeAutoProbeHostEgress"));

    let idx_egress_head = index_html
        .split(r#"id="cat-egress-manage-link""#)
        .nth(1)
        .and_then(|s| s.split("</div>").next())
        .expect("index.html must contain #cat-egress-manage-link header actions");
    assert!(
        !idx_egress_head.contains("cat-egress-seat-check-btn"),
        "index.html egress header actions must only show 管理 ↗"
    );
    assert!(index_html.contains("maybeAutoProbeCatEgress"));

    // 3. Launcher persists per-tool model selection & hydrates from /api/launcher/terminals + /api/launcher/preferences.
    assert!(launcher_js.contains("/api/launcher/preferences"));
    assert!(launcher_js.contains("data?.last_models"));
    assert!(launcher_js.contains("rememberedModels"));

    // 4. App-boot background pre-warm + silent egress re-entry refresh preserves 60s check cache
    //    when target/config/region are unchanged, locks row heights (CLS = 0), removes middle dots
    //    on egress exit/traffic meta, and supports fresh-bypass 30s live traffic polling.
    assert!(desktop_js.contains("loadHostCatRelaySettings(true, { silent: hostCatRelayLoaded })"));
    assert!(desktop_js.contains("backgroundPrewarm: true"));
    assert!(desktop_js.contains("isHostEgressPrewarmFresh"));
    assert!(desktop_js.contains("probeHostCatRelayProfile("));
    assert!(desktop_js.contains("hostEgressCheckFingerprint"));
    assert!(
        desktop_js.contains("HOST_EGRESS_POLL_INTERVAL_MS = 30_000;")
            || desktop_js.contains("HOST_EGRESS_POLL_INTERVAL_MS = 3e4;")
            || desktop_js.contains("HOST_EGRESS_POLL_INTERVAL_MS = 30000;")
    );
    assert!(desktop_js.contains("renderHostEgressTraffic"));
    assert!(desktop_js.contains("renderEgressMetaItems"));
    assert!(vm_html.contains("host-egress-traffic-row"));
    assert!(vm_html.contains("egress-kv-row--traffic"));
    assert!(index_html.contains("probeCatRelayProfile(explicitGateway = '', { silent = false, fresh = false, preserveOnError = false } = {})"));
    assert!(index_html.contains("isCatEgressPrewarmFresh"));
    assert!(index_html.contains("backgroundPrewarm: true"));
    assert!(index_html.contains("catEgressCheckFingerprint"));
    assert!(index_html.contains("CAT_EGRESS_POLL_INTERVAL_MS = 30_000"));
    assert!(index_html.contains("renderCatEgressTraffic"));
    assert!(index_html.contains("renderCatEgressMetaItems"));
    assert!(index_html.contains("cat-egress-traffic-row"));
    assert!(index_html.contains("egress-kv-row--traffic"));

    // 5. Narrow connection cards reset flex-basis on column flip, span full-width toolbar border-top,
    //    and avoid stranded leading middle-dot separators when metadata wraps.
    let workspace_css = include_str!("../web/workspace.css");
    let narrow_card_block = workspace_css
        .split("@container (max-width: 520px)")
        .nth(1)
        .and_then(|s| s.split("/* Expanded CAT model list").next())
        .expect("workspace.css must contain @container (max-width: 520px) connection card rules");
    assert!(narrow_card_block.contains(".connection-row .connection-main"));
    assert!(narrow_card_block.contains("flex: 0 0 auto;"));
    assert!(narrow_card_block.contains("width: 100%;"));
    assert!(narrow_card_block.contains("margin-inline-start: 0;"));

    // 6. Embedded terminal auto-scrolls the active tab into view when activating/creating tabs.
    let terminal_js = include_str!("../web/terminal.js");
    assert!(terminal_js.contains("scrollActiveTabIntoView"));
    assert!(
        terminal_js.contains("scrollIntoView?.({ inline: 'nearest', block: 'nearest' })")
            || terminal_js.contains("scrollIntoView?.({ inline: \"nearest\", block: \"nearest\" })")
    );
}

#[test]
fn cat_platform_bridge_quick_bind_end_to_end_and_remote_launcher_ui() {
    use axum::{
        body::Body,
        http::{HeaderMap, Request, StatusCode},
        routing::{get, post},
        Json, Router,
    };
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use ed25519_dalek::SigningKey;
    use serde_json::Value;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("quick-bind-e2e", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = App::open().await.unwrap();
                let router = crate::control::router(app.clone());
                let auth_header = format!("Bearer {}", app.token);

                // 1. Unbound CAT account -> 400 "请先绑定 CAT 账号"
                let resp_unbound = router
                    .clone()
                    .oneshot(
                        Request::post("/api/cat-platform/bridge/quick-bind")
                            .header("authorization", &auth_header)
                            .header("content-type", "application/json")
                            .body(Body::from("{}"))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_unbound.status(), StatusCode::BAD_REQUEST);
                let body_unbound: Value = serde_json::from_slice(
                    &axum::body::to_bytes(resp_unbound.into_body(), 1 << 20)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(body_unbound["error"], json!("请先绑定 CAT 账号"));

                // Start mock CAT server handling /market/api/private-bridge/quick-bind and /market/api/balance
                let signing_key = SigningKey::generate(&mut rand::rngs::OsRng);
                let gw_pub_b64 = B64.encode(signing_key.verifying_key().to_bytes());
                let mode = Arc::new(Mutex::new("new".to_owned()));
                let captured = Arc::new(Mutex::new(Vec::<(String, Value)>::new()));
                let gw_origin_slot = Arc::new(Mutex::new(String::new()));
                let hit_count = Arc::new(AtomicUsize::new(0));

                let mock_router = Router::new()
                    .route(
                        "/market/api/private-bridge/quick-bind",
                        post({
                            let mode = Arc::clone(&mode);
                            let captured = Arc::clone(&captured);
                            let gw_origin_slot = Arc::clone(&gw_origin_slot);
                            let hit_count = Arc::clone(&hit_count);
                            let gw_pub_b64 = gw_pub_b64.clone();
                            move |headers: HeaderMap, Json(payload): Json<Value>| {
                                let mode = Arc::clone(&mode);
                                let captured = Arc::clone(&captured);
                                let gw_origin_slot = Arc::clone(&gw_origin_slot);
                                let hit_count = Arc::clone(&hit_count);
                                let gw_pub_b64 = gw_pub_b64.clone();
                                async move {
                                    hit_count.fetch_add(1, Ordering::SeqCst);
                                    let auth = headers
                                        .get("authorization")
                                        .and_then(|v| v.to_str().ok())
                                        .unwrap_or("")
                                        .to_owned();
                                    captured.lock().unwrap().push((auth, payload.clone()));
                                    let current_mode = mode.lock().unwrap().clone();
                                    let origin = gw_origin_slot.lock().unwrap().clone();
                                    let ws_url = origin.replacen("http://", "ws://", 1)
                                        + "/market/node/connect";
                                    match current_mode.as_str() {
                                        "new" => (
                                            StatusCode::CREATED,
                                            Json(json!({
                                                "node_id": "priv-node-001",
                                                "node_name": payload["name"].as_str().unwrap_or("MacBook Pro"),
                                                "node_secret": "sec-one-time-001",
                                                "gateway_public_key": gw_pub_b64,
                                                "gateway_ws_url": ws_url,
                                                "currency": "USD",
                                                "owner_user_id": 77,
                                                "reused": false
                                            })),
                                        ),
                                        "reused" => (
                                            StatusCode::OK,
                                            Json(json!({
                                                "node": {
                                                    "id": "priv-node-001",
                                                    "name": "Studio MacBook",
                                                    "owner_user_id": 77
                                                },
                                                "node_secret": "sec-rotated-002",
                                                "gateway_public_key": gw_pub_b64,
                                                "currency": "USD",
                                                "reused": true
                                            })),
                                        ),
                                        "unauthorized" => (
                                            StatusCode::UNAUTHORIZED,
                                            Json(json!({ "error": "invalid api key" })),
                                        ),
                                        "conflict" => (
                                            StatusCode::CONFLICT,
                                            Json(json!({ "error": "该设备已在线，请先断开已有会话" })),
                                        ),
                                        "foreign_origin" => (
                                            StatusCode::CREATED,
                                            Json(json!({
                                                "node_id": "priv-node-evil",
                                                "node_secret": "sec-evil",
                                                "gateway_public_key": gw_pub_b64,
                                                "gateway_url": "https://evil.example.com",
                                                "currency": "USD"
                                            })),
                                        ),
                                        "forbidden_echo" => (
                                            StatusCode::FORBIDDEN,
                                            Json(json!({
                                                "error": "key sk-cat-quickbind-test-key is model-restricted"
                                            })),
                                        ),
                                        "bad_owner" => (
                                            StatusCode::CREATED,
                                            Json(json!({
                                                "node_id": "priv-node-bad-owner",
                                                "node_secret": "sec-bad-owner",
                                                "gateway_public_key": gw_pub_b64,
                                                "currency": "USD",
                                                "owner_user_id": "not-a-number"
                                            })),
                                        ),
                                        _ => (
                                            StatusCode::INTERNAL_SERVER_ERROR,
                                            Json(json!({ "error": "unexpected" })),
                                        ),
                                    }
                                }
                            }
                        }),
                    )
                    .route(
                        "/market/api/balance",
                        get(|| async {
                            Json(json!({
                                "display_name": "chaos",
                                "balance_usd": 4.6,
                                "remaining_usd": 4.6,
                                "used_usd": 1.2,
                                "total_recharged_usd": 5.8,
                                "currency": "USD"
                            }))
                        }),
                    )
                    .route(
                        "/market/api/buyer/models",
                        get(|| async {
                            Json(json!({
                                "allow_paid_fallback": false,
                                "data": []
                            }))
                        }),
                    );

                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let cat_origin = format!("http://{}", listener.local_addr().unwrap());
                *gw_origin_slot.lock().unwrap() = cat_origin.clone();
                let server = tokio::spawn(async move {
                    axum::serve(listener, mock_router).await.unwrap();
                });

                // Configure CAT account global key & gateway URL, and intentionally pause private bridge first.
                let save_resp = router
                    .clone()
                    .oneshot(
                        Request::put("/api/cat-relay/config")
                            .header("authorization", &auth_header)
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "gateway_url": cat_origin,
                                    "api_key": "sk-cat-quickbind-test-key"
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(save_resp.status(), StatusCode::OK);
                app.set_private_bridge_paused(true).await.unwrap();
                assert!(app.config.read().await.private_bridge_paused);

                // 2. 201 New node quick-bind
                let resp_new = router
                    .clone()
                    .oneshot(
                        Request::post("/api/cat-platform/bridge/quick-bind")
                            .header("authorization", &auth_header)
                            .header("content-type", "application/json")
                            .body(Body::from(json!({ "name": "  MacBook Pro  " }).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_new.status(), StatusCode::OK);
                let new_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(resp_new.into_body(), 1 << 20)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(new_json["ok"], json!(true));
                assert_eq!(new_json["node_id"], json!("priv-node-001"));
                assert_eq!(new_json["node_name"], json!("MacBook Pro"));
                assert_eq!(new_json["gateway_url"], json!(cat_origin));
                assert_eq!(new_json["currency"], json!("USD"));
                assert_eq!(new_json["reused"], json!(false));
                assert!(
                    new_json.get("node_secret").is_none(),
                    "quick-bind response must NEVER leak node_secret"
                );
                assert!(
                    !app.config.read().await.private_bridge_paused,
                    "quick-bind must unpause private_bridge_paused"
                );
                let bound_now = app.binding.read().await.clone().expect("binding must be applied");
                assert_eq!(bound_now.node_id, "priv-node-001");
                assert_eq!(bound_now.node_secret, "sec-one-time-001");
                assert_eq!(bound_now.node_name.as_deref(), Some("MacBook Pro"));
                assert_eq!(bound_now.owner_user_id, Some(77));
                assert_eq!(bound_now.gateway_url, cat_origin);

                let first_device_id = {
                    let reqs = captured.lock().unwrap();
                    assert_eq!(reqs.len(), 1);
                    assert_eq!(reqs[0].0, "Bearer sk-cat-quickbind-test-key");
                    assert_eq!(reqs[0].1["name"], json!("MacBook Pro"));
                    assert_eq!(reqs[0].1["capacity"], json!(4));
                    let dev_id = reqs[0].1["device_id"].as_str().unwrap().to_owned();
                    assert!(dev_id.starts_with("mc_dev_") && dev_id.len() <= 64);
                    dev_id
                };

                // Check /api/cat-relay/config & /api/cat-platform/account-summary expose bound_node_name + runtime_connection
                let cfg_resp = router
                    .clone()
                    .oneshot(
                        Request::get("/api/cat-relay/config")
                            .header("authorization", &auth_header)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                let cfg_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(cfg_resp.into_body(), 1 << 20)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(cfg_json["bound"], json!(true));
                assert_eq!(cfg_json["bound_node_name"], json!("MacBook Pro"));
                assert!(cfg_json["runtime_connection"].is_string());
                assert_eq!(cfg_json["private_bridge_model_count"], json!(0));

                let sum_resp = router
                    .clone()
                    .oneshot(
                        Request::get("/api/cat-platform/account-summary")
                            .header("authorization", &auth_header)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                let sum_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(sum_resp.into_body(), 1 << 20)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(sum_json["display_name"], json!("chaos"));
                assert_eq!(sum_json["bound_node_name"], json!("MacBook Pro"));
                assert_eq!(sum_json["private_bridge_model_count"], json!(0));

                // 3. 200 Reused node sends the EXACT SAME stable device_id and rotates secret
                *mode.lock().unwrap() = "reused".to_owned();
                let resp_reused = router
                    .clone()
                    .oneshot(
                        Request::post("/api/cat-platform/bridge/quick-bind")
                            .header("authorization", &auth_header)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_reused.status(), StatusCode::OK);
                let reused_json: Value = serde_json::from_slice(
                    &axum::body::to_bytes(resp_reused.into_body(), 1 << 20)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(reused_json["reused"], json!(true));
                assert_eq!(reused_json["node_name"], json!("Studio MacBook"));
                assert!(reused_json.get("node_secret").is_none());
                let bound_after = app.binding.read().await.clone().unwrap();
                assert_eq!(bound_after.node_secret, "sec-rotated-002");
                assert_eq!(bound_after.node_name.as_deref(), Some("Studio MacBook"));
                {
                    let reqs = captured.lock().unwrap();
                    assert_eq!(reqs.len(), 2);
                    assert_eq!(reqs[1].1["device_id"].as_str(), Some(first_device_id.as_str()));
                }

                // 4. 401 Invalid API key -> 401 and keeps existing binding untouched
                *mode.lock().unwrap() = "unauthorized".to_owned();
                let resp_401 = router
                    .clone()
                    .oneshot(
                        Request::post("/api/cat-platform/bridge/quick-bind")
                            .header("authorization", &auth_header)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_401.status(), StatusCode::UNAUTHORIZED);
                let body_401: Value = serde_json::from_slice(
                    &axum::body::to_bytes(resp_401.into_body(), 1 << 20)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert!(body_401["error"].as_str().unwrap().contains("CAT API Key"));
                assert_eq!(app.binding.read().await.as_ref().unwrap().node_secret, "sec-rotated-002");

                // 5. 409 Already online -> 409 with sanitized remote message
                *mode.lock().unwrap() = "conflict".to_owned();
                let resp_409 = router
                    .clone()
                    .oneshot(
                        Request::post("/api/cat-platform/bridge/quick-bind")
                            .header("authorization", &auth_header)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_409.status(), StatusCode::CONFLICT);
                let body_409: Value = serde_json::from_slice(
                    &axum::body::to_bytes(resp_409.into_body(), 1 << 20)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(body_409["error"], json!("该设备已在线，请先断开已有会话"));

                // 6. Foreign gateway_url in CAT response -> rejected fail-closed with 502
                *mode.lock().unwrap() = "foreign_origin".to_owned();
                let resp_foreign = router
                    .clone()
                    .oneshot(
                        Request::post("/api/cat-platform/bridge/quick-bind")
                            .header("authorization", &auth_header)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_foreign.status(), StatusCode::BAD_GATEWAY);
                assert_eq!(app.binding.read().await.as_ref().unwrap().node_id, "priv-node-001");

                // 7. 403 Forbidden with echoed API key -> returns 403 and redacts echoed key
                *mode.lock().unwrap() = "forbidden_echo".to_owned();
                let resp_403 = router
                    .clone()
                    .oneshot(
                        Request::post("/api/cat-platform/bridge/quick-bind")
                            .header("authorization", &auth_header)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_403.status(), StatusCode::FORBIDDEN);
                let body_403: Value = serde_json::from_slice(
                    &axum::body::to_bytes(resp_403.into_body(), 1 << 20)
                        .await
                        .unwrap(),
                )
                .unwrap();
                let err_403 = body_403["error"].as_str().unwrap();
                assert!(
                    !err_403.contains("sk-cat-quickbind-test-key"),
                    "403 response must redact echoed API key: {err_403}"
                );
                assert!(err_403.contains("权限受限"));

                // 8. Malformed owner_user_id -> rejected fail-closed with 502 (never silently disabled)
                *mode.lock().unwrap() = "bad_owner".to_owned();
                let resp_bad_owner = router
                    .clone()
                    .oneshot(
                        Request::post("/api/cat-platform/bridge/quick-bind")
                            .header("authorization", &auth_header)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_bad_owner.status(), StatusCode::BAD_GATEWAY);
                assert_eq!(app.binding.read().await.as_ref().unwrap().node_id, "priv-node-001");
                assert_eq!(hit_count.load(Ordering::SeqCst), 7);

                server.abort();
            });
    });

    // 7. Static WebUI invariants for Remote Access 3-state redesign & Settings General polish
    let vm_html = include_str!("../web/vm.html");
    let desktop_js = include_str!("../web/desktop.js");
    let launcher_js = include_str!("../web/launcher.js");
    assert!(vm_html.contains("id=\"host-remote-state-unbound-cat\""));
    assert!(vm_html.contains("id=\"host-remote-state-ready\""));
    assert!(vm_html.contains("id=\"host-remote-state-active\""));
    assert!(vm_html.contains("id=\"host-remote-quick-bind\""));
    assert!(vm_html.contains("id=\"host-remote-usage-card\""));
    assert!(vm_html.contains("id=\"host-remote-client-name\""));
    assert!(vm_html.contains("id=\"host-remote-endpoint-label\""));
    assert!(vm_html.contains("id=\"host-remote-manual-toggle\""));
    assert!(vm_html.contains("前往绑定 CAT 账号"));
    assert!(vm_html.contains("开启远程访问"));
    assert!(!vm_html.contains("一键开启远程访问"));
    assert!(!vm_html.contains("本机算力"));
    assert!(vm_html.contains("如何在其他设备调用"));
    assert!(vm_html.contains("在 CAT 自用模型页查看 ↗"));
    assert!(vm_html.contains(">解绑</button>"));
    assert!(vm_html.contains("在其他设备打开推荐客户端，填写接口地址和 CAT API Key，再选择下方远程调用 ID"));
    assert!(!vm_html.contains("任意支持 OpenAI 接口的客户端"));
    assert!(
        vm_html.contains(">运行位置</h2>") && !vm_html.contains("运行与节点"),
        "Settings General must use 运行位置 instead of 运行与节点"
    );
    assert!(desktop_js.contains("host_bridge_quick_bind"));
    assert!(desktop_js.contains("resolveHostRemoteClientGuide"));
    assert!(!desktop_js.contains("window.confirm("));
    assert!(!launcher_js.contains("join(\" · \")") && !launcher_js.contains("join(' · ')"));
}

#[test]
fn return_bar_subview_isolation_and_guest_iframe_focus_invariants() {
    let desktop_js = include_str!("../web/desktop.js");
    let connections_js = include_str!("../web/connections.js");
    let workspace_css = include_str!("../web/workspace.css");

    // Bug 1: #return-bar must only appear on settings/network subviews, never top-level pages like models
    assert!(desktop_js.contains("SUBVIEW_RETURN_PAGES"));
    assert!(desktop_js.contains("new Set([\"settings\", \"network\"])"));
    assert!(desktop_js.contains("const canReturn = SUBVIEW_RETURN_PAGES.has(page);"));
    assert!(desktop_js.contains("if (returnBar) returnBar.hidden = !canReturn || !origin && !fallbackToSettings;"));
    assert!(desktop_js.contains("if (!SUBVIEW_RETURN_PAGES.has(page)) {\n      returnPath.length = 0;\n    }"));

    // host-remote-open-models must navigate to top-level models without pushing onto returnPath
    let open_models_idx = desktop_js
        .find("byId(\"host-remote-open-models\")?.addEventListener(\"click\"")
        .expect("host-remote-open-models click listener must exist");
    let open_models_slice = &desktop_js[open_models_idx..(open_models_idx + 120).min(desktop_js.len())];
    assert!(
        open_models_slice.contains("openPage(\"models\", true)"),
        "host-remote-open-models must open models page: {open_models_slice}"
    );
    assert!(
        !open_models_slice.contains("rememberOrigin"),
        "host-remote-open-models must not push onto returnPath: {open_models_slice}"
    );

    // Bug 2: switching from host page to guest iframe must focus guest iframe, never hidden host #page-title
    assert!(desktop_js.contains("function focusGuestFrame("));
    assert!(desktop_js.contains("guest.inert = false;"));
    assert!(desktop_js.contains("guest.focus({ preventScroll: true });"));
    assert!(desktop_js.contains("guest.contentWindow?.focus?.();"));
    assert!(
        desktop_js.contains("else if (!usesGuest(page)) {"),
        "openPage must guard host #page-title/#key focus behind !usesGuest(page)"
    );

    // .desktop-stage > iframe must not carry user-select: none or isolation: isolate (triggers macOS WKWebView grey-wash compositing bug)
    assert!(
        !workspace_css.contains(".desktop-stage > iframe { isolation: isolate; }"),
        ".desktop-stage > iframe must not set isolation: isolate"
    );
    assert!(
        workspace_css.contains(
            "html:has(> .workspace.embedded), .workspace.embedded, .embedded > .workspace-main, #workspace-frame { background-color: var(--canvas); }"
        ),
        "embedded html/workspace/iframe must share opaque --canvas background"
    );
    assert!(
        !workspace_css.contains(".desktop-stage > iframe { -webkit-user-select:none"),
        ".desktop-stage > iframe must not set user-select: none"
    );
    assert!(workspace_css.contains("input:not([type=\"checkbox\"], [type=\"radio\"]), textarea {"));
    assert!(workspace_css.contains("-webkit-user-select: text;"));
    assert!(workspace_css.contains("user-select: text;"));

    // Synchronous dialog cleanup on tab switch and aligned native window canvas color
    let dismiss_idx = connections_js
        .find("dismissEditor() {")
        .expect("connections.js must define dismissEditor()");
    let dismiss_slice = &connections_js[dismiss_idx..(dismiss_idx + 600).min(connections_js.len())];
    assert!(
        dismiss_slice.contains("connectionPanel.dismiss()")
            && dismiss_slice.contains("trialPanel.dismiss()")
            && dismiss_slice.contains("clientConnectPanel.dismiss()")
            && dismiss_slice.contains("remove-connection")
            && !dismiss_slice.contains("connectionPanel.close(")
            && !dismiss_slice.contains("trialPanel.close(")
            && !dismiss_slice.contains("clientConnectPanel.close("),
        "dismissEditor() must synchronously dismiss drawers and confirm dialogs: {dismiss_slice}"
    );
    let terminal_js = include_str!("../web/terminal.js");
    assert!(
        terminal_js.contains("activeTab?.term?.blur?.()"),
        "terminal.js onHide() must blur active xterm terminal"
    );
    let desktop_rs = include_str!("desktop.rs");
    assert!(
        desktop_rs.contains("Color(250, 248, 245, 255)")
            && desktop_rs.contains("Color(25, 26, 27, 255)"),
        "desktop.rs canvas_color must match CSS --canvas light (#faf8f5) and dark (#191a1b)"
    );

    // Drawer inputs must use focusDrawerField with RAF settlement and reclaim frame focus on pointerdown
    assert!(connections_js.contains("function focusDrawerField("));
    assert!(connections_js.contains("if (!document.hasFocus()) window.focus();"));
    assert!(connections_js.contains("focusDrawerField(keyInput);"));
}

#[test]
fn connections_empty_state_no_duplicate_primary_cta_and_bounded_desktop_quit() {
    let connections_js = include_str!("../web/connections.js");
    let desktop_rs = include_str!("desktop.rs");
    let local_host_rs = include_str!("local_host.rs");

    let empty_idx = connections_js
        .find("card.id = \"connections-empty\";")
        .expect("connections.js must render #connections-empty");
    let empty_end = connections_js[empty_idx..]
        .find("list.replaceChildren(card);")
        .expect("connections.js must mount #connections-empty card");
    let empty_block = &connections_js[empty_idx..empty_idx + empty_end];

    assert!(
        !empty_block.contains(".className = \"primary\"")
            && !empty_block.contains(".className = 'primary'"),
        "#connections-empty must never render competing .primary buttons: {empty_block}"
    );
    assert!(
        empty_block.contains("if (source === \"all\")")
            && empty_block.contains("card.append(title, desc, actions);")
            && empty_block.contains("} else {\n          card.append(title, desc);\n        }"),
        "single-category empty tabs must render only title + desc without duplicate CTA buttons: {empty_block}"
    );
    assert!(
        !empty_block.contains("source === \"api_key\" ?")
            || !empty_block.contains("else if (source === \"api_key\")"),
        "single-category empty tabs must not append duplicate action buttons"
    );

    // handle_desktop_quit must bound shutdown_local_host() with a 3-second timeout before app.exit(0)
    assert!(desktop_rs.contains("const DESKTOP_QUIT_SHUTDOWN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);"));
    let quit_idx = desktop_rs
        .find("fn handle_desktop_quit(")
        .expect("desktop.rs must define handle_desktop_quit");
    let quit_end = desktop_rs[quit_idx..]
        .find("fn handle_system_exit(")
        .expect("desktop.rs must define handle_system_exit after handle_desktop_quit");
    let quit_block = &desktop_rs[quit_idx..quit_idx + quit_end];
    assert!(
        quit_block.contains("tokio::time::timeout(\n            DESKTOP_QUIT_SHUTDOWN_TIMEOUT,\n            local_host.shutdown_local_host(),\n        )")
            && quit_block.contains("app.exit(0);"),
        "handle_desktop_quit must bound shutdown_local_host with a 3s timeout before app.exit(0): {quit_block}"
    );

    // shutdown_local_host_blocking must also bound shutdown to 3s so Dock -> Quit never hangs
    let blocking_idx = local_host_rs
        .find("pub fn shutdown_local_host_blocking(")
        .expect("local_host.rs must define shutdown_local_host_blocking");
    let blocking_slice = &local_host_rs[blocking_idx..(blocking_idx + 1200).min(local_host_rs.len())];
    assert!(
        blocking_slice.contains("Duration::from_secs(3)")
            && blocking_slice.contains("tokio::time::timeout(")
            && blocking_slice.contains("recv_timeout(BLOCKING_SHUTDOWN_TIMEOUT)"),
        "shutdown_local_host_blocking must bound both async shutdown and thread wait to 3s"
    );

    // Option C fixed-egress consolidation: launcher & quick-launch omit per-launch 走固定出口 switch;
    // global terminal default switch lives on 固定出口 page and terminal badge exposes single-session popover.
    let index_html = include_str!("../web/index.html");
    let vm_html = include_str!("../web/vm.html");
    let workspace_css = include_str!("../web/workspace.css");
    assert!(
        !index_html.contains("id=\"launcher-embedded-proxy-box\"")
            && !index_html.contains("id=\"launcher-embedded-proxy\"")
            && !index_html.contains("id=\"term-ql-proxy-box\"")
            && !index_html.contains("id=\"term-ql-proxy\""),
        "launcher & quick-launch must omit per-launch 走固定出口 toggle after Option C consolidation"
    );
    assert!(
        vm_html.contains("id=\"host-egress-scope-panel\"")
            && vm_html.contains("id=\"host-egress-terminal-default\"")
            && index_html.contains("id=\"cat-egress-scope-panel\"")
            && index_html.contains("id=\"cat-egress-terminal-default\"")
            && index_html.contains("id=\"term-proxy-popover\""),
        "固定出口 page must host 使用范围 card + global terminal default switch, and terminal must include #term-proxy-popover"
    );
    let proxy_css_idx = workspace_css
        .find(".launcher-proxy-inline {")
        .expect("workspace.css must define .launcher-proxy-inline");
    let proxy_css_slice = &workspace_css[proxy_css_idx..(proxy_css_idx + 3200).min(workspace_css.len())];
    assert!(
        proxy_css_slice.contains("border: 0;")
            && proxy_css_slice.contains("background: transparent;")
            && proxy_css_slice.contains("padding: 0;")
            && workspace_css.contains(".egress-scope-card")
            && workspace_css.contains(".term-proxy-popover"),
        "workspace.css must keep borderless inline toggle styling and style .egress-scope-card and .term-proxy-popover"
    );
    let terminal_js = include_str!("../web/terminal.js");
    assert!(
        terminal_js.contains("Gatekeeper")
            && terminal_js.contains("系统设置 → 隐私与安全性")
            && terminal_js.contains("exitCode !== 137"),
        "terminal.js must emit actionable macOS Gatekeeper guidance when a managed tool exits with SIGKILL"
    );
}

#[test]
fn idle_energy_visibility_animations_and_adaptive_polling_guards() {
    let desktop_rs = include_str!("desktop.rs");
    let traffic_rs = include_str!("traffic.rs");
    let gateway_rs = include_str!("gateway.rs");
    let desktop_js = include_str!("../web/desktop.js");
    let connections_js = include_str!("../web/connections.js");
    let terminal_js = include_str!("../web/terminal.js");
    let index_html = include_str!("../web/index.html");
    let workspace_css = include_str!("../web/workspace.css");

    // 1. Native desktop window emits desktop-window-visibility on focus, minimize/resize, hide, quit, and show
    assert!(
        desktop_rs.contains("desktop-window-visibility")
            && desktop_rs.contains("WindowEvent::Focused(focused)")
            && desktop_rs.contains("emit_main_window_visibility(window.app_handle(), visible, *focused);")
            && desktop_rs.contains("emit_main_window_visibility(window.app_handle(), false, false);")
            && desktop_rs.contains("emit_main_window_visibility(app, true, true);"),
        "desktop.rs must emit desktop-window-visibility with distinct visible/focused state on focus/blur, hide, quit, and show"
    );

    // 2. Host shell listens for desktop-window-visibility and propagates visibility to guest
    assert!(
        desktop_js.contains("desktop-window-visibility")
            && desktop_js.contains("type: \"visibility\"")
            && desktop_js.contains("isHostVisible()"),
        "desktop.js must listen for desktop-window-visibility, guard polls with isHostVisible(), and forward visibility to guest"
    );

    // 3. Guest index.html handles visibility message and eliminates raw aggressive setInterval polling
    assert!(
        index_html.contains("message?.type === 'visibility'")
            && index_html.contains("syncWorkspaceHiddenState"),
        "index.html must handle parent visibility messages and sync topology/timers immediately"
    );
    assert!(
        !index_html.contains("setInterval(refreshActivity, 500)")
            && !index_html.contains("setInterval(refreshTraffic, 2000)")
            && !index_html.contains("setInterval(() => { if (token && config) refresh().catch(() => {}); }, 10000)"),
        "index.html must not use raw unconditional 500ms/2000ms/10000ms setInterval polling"
    );
    assert!(
        index_html.contains("return busy ? 750 : 4000;")
            && index_html.contains("return (activeRequests ?? 0) > 0 ? 2000 : 5000;")
            && index_html.contains("!document.hidden && !workspaceHidden && token && config"),
        "index.html must back off activity/traffic/status polling when idle and pause when hidden"
    );

    // 4. CSS gates heavy stroke-dashoffset SVG repaints away from idle, keeps GPU-composited breath/orbit when visible, and stops all animations when hidden
    assert!(
        !workspace_css.contains("[data-topology=\"workspace\"][data-visible=\"true\"][data-activity=\"idle\"] [data-wire][data-state=\"online\"] .route-trail")
            && workspace_css.contains("[data-topology=\"workspace\"][data-visible=\"true\"][data-workspace=\"online\"]:is([data-activity=\"warm\"], [data-activity=\"active\"])")
            && !workspace_css.contains("tunnel-dash-flow")
            && !workspace_css.contains("tunnel-sheath"),
        "workspace.css must gate circuit-flow stroke-dashoffset repaints to active/warm/pending states only and omit legacy tunnel-sheath/tunnel-dash-flow pipes"
    );
    assert!(
        workspace_css.contains("will-change: transform, opacity;")
            && workspace_css.contains(":root[data-window-hidden=\"true\"] *")
            && workspace_css.contains("animation: none !important;"),
        "workspace.css must GPU-hint active core glow and pause all animations when window is hidden/unfocused"
    );

    // 5. Connections & terminal timers are gated by visibility and active state
    assert!(
        connections_js.contains("syncCooldownTimer")
            && connections_js.contains("isConnectionsHostVisible"),
        "connections.js must run cooldown ticks on-demand and pause when hidden"
    );
    assert!(
        terminal_js.contains("shouldPollBackgroundSessions")
            && terminal_js.contains("isWindowVisible"),
        "terminal.js must gate background session polling by active sessions and window visibility"
    );

    // 6. Rust backend avoids 2s idle SQLite write churn and 1Hz unbound gateway wakeups
    assert!(
        traffic_rs.contains("IDLE_SAMPLE_INTERVAL")
            && traffic_rs.contains("IDLE_HEARTBEAT_SECS"),
        "traffic.rs must back off idle SQLite persistence to heartbeat interval"
    );
    assert!(
        gateway_rs.contains("Duration::from_secs(30)"),
        "gateway.rs must use longer idle wait when unbound"
    );
}

#[test]
fn overview_topology_is_simplified_and_free_of_middle_dots() {
    let index_html = include_str!("../web/index.html");
    let visuals_js = include_str!("../web/visuals.js");
    let workspace_css = include_str!("../web/workspace.css");

    // 1. Symmetric 2 -> 1 -> 2 true data-flow topology (Left Ingress -> ModelCat Hub -> Right Egress) with matching inline wire badges
    assert!(
        (visuals_js.contains("agent: \"M134 48C199.5 48 199.5 84 265 84\"")
            || visuals_js.contains("agent: 'M134 48C199.5 48 199.5 84 265 84'"))
            && (visuals_js.contains("gateway: \"M134 148C199.5 148 199.5 112 265 112\"")
                || visuals_js.contains("gateway: 'M134 148C199.5 148 199.5 112 265 112'"))
            && (visuals_js.contains("cloud: \"M335 84C400.5 84 400.5 48 466 48\"")
                || visuals_js.contains("cloud: 'M335 84C400.5 84 400.5 48 466 48'"))
            && (visuals_js.contains("localModel: \"M335 112C400.5 112 400.5 148 466 148\"")
                || visuals_js.contains("localModel: 'M335 112C400.5 112 400.5 148 466 148'"))
            && visuals_js.contains("mc-wire-online-in")
            && visuals_js.contains("mc-wire-online-out")
            && visuals_js.contains("route-port")
            && !visuals_js.contains("topology-dock-plate")
            && !visuals_js.contains("mc-wire-shadow-blur"),
        "visuals.js must render symmetric 2->1->2 left-to-right S-curves, directional wire gradients, and anchor ports without skeuomorphic dock plates or wire shadows"
    );
    assert!(
        visuals_js.contains("topology-pill")
            && visuals_js.contains("topology-wire-badge")
            && visuals_js.contains("topology-wire-badge-icon")
            && visuals_js.contains("topology-wire-badge-label")
            && visuals_js.contains("remoteBadge: gateway")
            && visuals_js.contains("云端模型")
            && visuals_js.contains("本地模型")
            && visuals_js.contains("我的其他设备")
            && !visuals_js.contains("topology-stage-grid")
            && !visuals_js.contains("topology-stage-halo")
            && !visuals_js.contains("topology-badge-dot")
            && !visuals_js.contains("topology-egress-badge")
            && !visuals_js.contains("tunnel-sheath")
            && !visuals_js.contains("tunnel-chevron")
            && !visuals_js.contains("topology-tunnel-overlays"),
        "visuals.js must render uniform 2->1->2 endpoint pills and matching inline wire badges with synced gateway state and no legacy coin/dock/tunnel chrome"
    );
    assert!(
        workspace_css.contains(".topology-wire-badge")
            && workspace_css.contains(".topology-pill")
            && workspace_css.contains("width: 116px;")
            && !workspace_css.contains(".topology-badge-dot")
            && !workspace_css.contains(".topology-stage-grid")
            && !workspace_css.contains(".topology-dock-plate")
            && !workspace_css.contains(".route-shadow")
            && !workspace_css.contains("--hero-canvas-bg")
            && !workspace_css.contains("--hero-grid-dot")
            && !workspace_css.contains("--stage-tray-bg")
            && !workspace_css.contains("--core-lip")
            && !workspace_css.contains("--pill-lip")
            && !workspace_css.contains(".tunnel-sheath")
            && !workspace_css.contains(".tunnel-flow"),
        "workspace.css must style the clean macOS 2->1->2 topology with consistent inline wire badges and uniform pills without heavy skeuomorphic dock/lip/grid chrome"
    );
    assert!(
        index_html.contains("node.dataset.node === 'gateway' || node.dataset.node === 'remoteBadge'")
            && index_html.contains("node.dataset.node === 'egress'")
            && index_html.contains("openEgressPage();"),
        "index.html must route clicks on gateway pill, remoteBadge, and egress wire badge to remote access and fixed egress pages"
    );

    // 1b. Connections edit drawer & diagnostics UX polish
    let connections_js = include_str!("../web/connections.js");
    assert!(
        connections_js.contains("matchOfficialApiPreset")
            && connections_js.contains("已锁定官方端点，可在本机调用或映射到 CAT。")
            && connections_js.contains("strictLockRow.hidden = !dedicated")
            && !connections_js.contains("connection-remote-id-row")
            && !workspace_css.contains("connection-remote-id-row")
            && connections_js.contains("官方端点")
            && connections_js.contains("已映射到你的 CAT 账号，可在「远程访问」页查看跨设备调用方式；点击取消映射")
            && connections_js.contains("formatCooldownRemaining")
            && connections_js.contains("请求受限")
            && !connections_js.contains("'编辑 · '")
            && !connections_js.contains("\"编辑 · \""),
        "connections.js must lock official endpoints on edit, hide strict-lock row for cat_relay, omit redundant remote ID row on source cards, declutter official endpoint hosts, and format cooldowns cleanly"
    );
    assert!(
        index_html.contains("<strong>禁止自动直连</strong>")
            && !index_html.contains("<strong>严格出口锁</strong>"),
        "index.html must use plain Chinese label 禁止自动直连 instead of jargon 严格出口锁"
    );

    // 2. Overview HTML & personal hub renderer must not contain decorative middle dots
    let overview_start = index_html
        .find("<div class=\"overview\" data-tab-pane=\"overview\">")
        .expect("overview pane must exist");
    let overview_end = index_html
        .find("<section class=\"connections-panel\" data-tab-pane=\"models\"")
        .expect("models pane must follow overview");
    let overview_html = &index_html[overview_start..overview_end];
    assert!(
        !overview_html.contains('·'),
        "overview static HTML must not contain decorative · middle dots"
    );
    assert!(
        overview_html.contains("模型调用")
            && !overview_html.contains("上游模型 · 调用")
            && !overview_html.contains("跨端远程调用 · 不扣余额"),
        "overview HTML must use clean spacing/punctuation instead of middle dots"
    );

    let strip_start = index_html
        .find("function renderOverviewStatusStrip(s, nodeRunning)")
        .expect("renderOverviewStatusStrip must exist");
    let strip_end = index_html
        .find("function renderWorkspaceRuntime()")
        .expect("renderWorkspaceRuntime must follow renderOverviewStatusStrip");
    let strip_js = &index_html[strip_start..strip_end];
    assert!(
        !strip_js.contains('·'),
        "renderOverviewStatusStrip must not emit decorative · middle dots"
    );
    assert!(
        !index_html.contains("'远程访问 · '"),
        "overview header badge must not contain decorative · middle dots"
    );
}

#[test]
fn overview_plan_a_consolidates_into_two_cards_with_four_column_strip() {
    let index_html = include_str!("../web/index.html");
    let workspace_css = include_str!("../web/workspace.css");

    let overview_start = index_html
        .find("<div class=\"overview\" data-tab-pane=\"overview\">")
        .expect("overview pane must exist");
    let overview_end = index_html
        .find("<section class=\"connections-panel\" data-tab-pane=\"models\"")
        .expect("models pane must follow overview");
    let overview_html = &index_html[overview_start..overview_end];

    // 1. Primary CTA is 打开启动器, secondary quiet CTA is 调试模型
    assert!(
        overview_html.contains("id=\"workspace-launcher\" class=\"primary\" data-icon=\"play\">打开启动器</button>")
            && overview_html.contains("id=\"workspace-next\" class=\"quiet-button\""),
        "overview hero must make 打开启动器 the sole primary CTA and 调试模型 a quiet secondary button"
    );

    // 2. Old 3-col runtime-strip and 2x2 personal-hub-grid + duplicate CAT balance card are removed
    assert!(
        !overview_html.contains("personal-hub-grid")
            && !overview_html.contains("CAT 账户余额")
            && !overview_html.contains("runtime-strip")
            && !workspace_css.contains(".personal-hub-grid"),
        "overview must remove legacy personal-hub-grid, duplicate CAT balance card, and runtime-strip"
    );

    // 3. Unified 4-col clickable status strip anchored inside Card 1
    assert!(
        overview_html.contains("id=\"overview-status-strip\"")
            && overview_html.contains("id=\"strip-card-connections\"")
            && overview_html.contains("id=\"strip-card-egress\"")
            && overview_html.contains("id=\"strip-card-remote\"")
            && overview_html.contains("id=\"strip-card-requests\"")
            && workspace_css.contains(".overview-status-strip")
            && workspace_css.contains("grid-template-columns: repeat(4, minmax(0, 1fr));"),
        "overview Card 1 must include the unified single-row 4-column clickable status strip"
    );

    // 4. Col 1 shows N 个来源 / 已启用 M 个 (never model count); Col 4 shows integer 0 when idle and — only when null
    let strip_start = index_html
        .find("function renderOverviewStatusStrip(s, nodeRunning)")
        .expect("renderOverviewStatusStrip must exist");
    let strip_end = index_html
        .find("function renderWorkspaceRuntime()")
        .expect("renderWorkspaceRuntime must follow renderOverviewStatusStrip");
    let strip_js = &index_html[strip_start..strip_end];
    assert!(
        strip_js.contains("`${conns.length} 个来源`")
            && strip_js.contains("`已启用 ${enabledConns.length} 个`")
            && !strip_js.contains("${modelCount} 模型")
            && strip_js.contains("activeRequests === null")
            && strip_js.contains("String(activeNum)"),
        "renderOverviewStatusStrip must render source count (N 个来源 / 已启用 M 个) without model count and numeric 0 for idle requests"
    );
}

#[test]
fn trial_drawer_embeds_searchable_model_picker_and_removes_middle_dots() {
    let index_html = include_str!("../web/index.html");
    let connections_js = include_str!("../web/connections.js");
    let workspace_css = include_str!("../web/workspace.css");

    let drawer_start = index_html
        .find("<dialog id=\"model-trial-drawer\"")
        .expect("#model-trial-drawer must exist");
    let drawer_end = index_html[drawer_start..]
        .find("</dialog>")
        .map(|offset| drawer_start + offset + "</dialog>".len())
        .expect("#model-trial-drawer closing tag must exist");
    let drawer_html = &index_html[drawer_start..drawer_end];

    // 1. Searchable model picker & popover live INSIDE #model-trial-drawer (top-layer safe)
    assert!(
        drawer_html.contains("class=\"trial-model-bar\"")
            && drawer_html.contains("id=\"trial-model-picker-trigger\"")
            && drawer_html.contains("id=\"trial-model-picker-panel\"")
            && drawer_html.contains("id=\"trial-model-picker-search\"")
            && drawer_html.contains("id=\"trial-model-picker-results\"")
            && drawer_html.contains("<button type=\"button\" id=\"trial-destination-trigger\""),
        "#model-trial-drawer must embed the searchable model selector trigger, top-layer-safe popover, and clickable destination trigger"
    );

    // 2. Zero decorative · middle dots anywhere in #model-trial-drawer (including composer shortcuts)
    assert!(
        !drawer_html.contains('·'),
        "#model-trial-drawer must not contain decorative · middle dots"
    );
    assert!(
        drawer_html.contains("<span>Enter 发送</span><span>Shift+Enter 换行</span>"),
        "#model-trial-drawer composer footer must render spaced spans instead of a middle dot"
    );

    // 3. Compiled connections.js wires in-drawer picker selection, filtering, and Escape/cancel isolation
    assert!(
        connections_js.contains("trial-model-picker-trigger")
            && connections_js.contains("trial-model-picker-panel")
            && connections_js.contains("trial-destination-trigger")
            && connections_js.contains("selectTrialModel")
            && connections_js.contains("refreshTrialPicker")
            && connections_js.contains("closeTrialPicker")
            && connections_js.contains("stopImmediatePropagation"),
        "connections.js must wire in-drawer model picker selection, search, and Escape/cancel guard"
    );

    // 4. workspace.css styles the in-drawer model bar, popover, and clickable destination station
    assert!(
        workspace_css.contains("#model-trial-drawer .trial-model-bar")
            && workspace_css.contains("#model-trial-drawer #trial-model-picker-panel")
            && workspace_css.contains("button.model-destination")
            && !workspace_css.contains(".destination-caret"),
        "workspace.css must style the in-drawer model selector bar, popover, and clickable destination trigger without a duplicate route chevron"
    );

    // 4b. #trial-details-popover clamps inside #model-trial-drawer/viewport and #trial-destination-trigger omits duplicate chevron
    assert!(
        !drawer_html.contains("destination-caret")
            && drawer_html.contains("<b id=\"destination-model\">选择模型</b>"),
        "#trial-destination-trigger must omit duplicate chevron while keeping #destination-model"
    );
    assert!(
        connections_js.contains("positionTrialDetailsPopover")
            && connections_js.contains("isTrialDetailsPopoverOpen")
            && connections_js.contains("beforetoggle")
            && connections_js.contains("trialDetailsSuppressNextCancel")
            && connections_js.contains("cleanDestinationModel"),
        "connections.js must dynamically clamp #trial-details-popover inside the drawer/viewport and render clean destination model IDs"
    );
    assert!(
        workspace_css.contains("width: min(24rem, calc(100vw - 32px))")
            && workspace_css.contains("max-height: min(26rem, calc(100vh - 32px))"),
        "workspace.css must clamp #trial-details-popover width and height within the viewport"
    );

    // 4c. Launcher sorts models by SSOT release_date newest-first and terminal tabs omit · middle dot
    let launcher_js = include_str!("../web/launcher.js");
    let terminal_js = include_str!("../web/terminal.js");
    assert!(
        launcher_js.contains("compareByReleaseDateThenName")
            && launcher_js.contains("release_date"),
        "launcher.js must sort models newest release_date first ahead of undated slugs"
    );
    assert!(
        terminal_js.contains("term-tab-tool")
            && terminal_js.contains("term-tab-dir")
            && !terminal_js.contains("} · ${dirName}"),
        "terminal.js must render terminal tab titles with separate spans and zero · middle dot"
    );

    // 5. Overview topology center hub removes redundant ModelCat caption text and uses clean macOS squircle elevation
    let visuals_js = include_str!("../web/visuals.js");
    assert!(
        visuals_js.contains(
            "<span class=\"topology-core-caption\" aria-hidden=\"true\">停止工作区</span>"
        ) && !visuals_js.contains("<span>ModelCat</span>"),
        "overview topology-core must omit redundant ModelCat text at rest and keep hover stop caption"
    );
    assert!(
        workspace_css
            .contains(".topology-panel .topology[data-topology=\"workspace\"] .topology-core")
            && workspace_css.contains("border-radius: 16px;")
            && workspace_css.contains("border: 1px solid var(--core-edge);")
            && !workspace_css.contains("border-bottom: 3px solid var(--core-lip)"),
        "workspace.css must apply clean 16px squircle elevation without thick 3px skeuomorphic rim to the workspace center topology-core"
    );

    // 6. Connections diagnostics card avoids internal jargon/middle dots and uses consistent 映射到 CAT / 远程访问 terminology
    assert!(
        !connections_js.contains("未命中冷却")
            && !connections_js.contains("· 严格锁")
            && !connections_js.contains("检测异常 · ")
            && !connections_js.contains("私有桥接")
            && !connections_js.contains("远程已开")
            && !connections_js.contains("开放远程")
            && !connections_js.contains("远程受限")
            && connections_js.contains("映射到 CAT")
            && connections_js.contains("已映射")
            && connections_js.contains("不可映射")
            && !connections_js.contains("远程调用 ID"),
        "connections.js must omit 严格锁/未命中冷却/middle dots/私有桥接/远程已开/开放远程 and redundant 远程调用 ID card row, using 映射到 CAT/已映射/不可映射 terminology"
    );
}

#[test]
fn model_sources_ia_and_local_client_connect_drawer_contract() {
    let index_html = include_str!("../web/index.html");
    let vm_html = include_str!("../web/vm.html");
    let navigation_js = include_str!("../web/navigation.js");
    let desktop_js = include_str!("../web/desktop.js");
    let launcher_js = include_str!("../web/launcher.js");
    let connections_js = include_str!("../web/connections.js");
    let visuals_js = include_str!("../web/visuals.js");
    let workspace_css = include_str!("../web/workspace.css");

    // 1. Sidebar & cross-page naming: 工作台 / 模型来源 / 账号设置; zero 上游连接 across shipped WebUI assets
    assert!(
        navigation_js.contains("工作台")
            && navigation_js.contains("模型来源")
            && navigation_js.contains("账号设置")
            && !navigation_js.contains("模型与工具")
            && !navigation_js.contains("账号与设置"),
        "navigation.js must use 工作台, 模型来源, and 账号设置"
    );
    for (asset_name, content) in [
        ("vm.html", vm_html),
        ("index.html", index_html),
        ("navigation.js", navigation_js),
        ("desktop.js", desktop_js),
        ("launcher.js", launcher_js),
        ("connections.js", connections_js),
        ("visuals.js", visuals_js),
    ] {
        assert!(
            !content.contains("上游连接"),
            "{asset_name} must not contain retired label 上游连接"
        );
        for retired_remote in [
            "开放远程",
            "远程已开",
            "远程受限",
            "私有桥接",
            "通道已开启",
            "本机算力",
            "本人跨端",
            "一键开启",
            "已在线",
            "本机模型跨端调用",
        ] {
            assert!(
                !content.contains(retired_remote),
                "{asset_name} must not contain retired remote access label {retired_remote:?}"
            );
        }
    }
    assert!(
        visuals_js.contains("我的其他设备")
            && visuals_js.contains("远程访问")
            && visuals_js.contains("↓ 远程接收")
            && visuals_js.contains("↑ 远程发送"),
        "visuals.js must use 我的其他设备, 远程访问, and ↓ 远程接收 / ↑ 远程发送"
    );
    assert!(
        desktop_js.contains("解绑将关闭远程访问")
            && desktop_js.contains("已连接")
            && index_html.contains("已映射 ${bridgeConnCount} 个来源")
            && index_html.contains("尚未映射来源"),
        "desktop.js and index.html must use 解绑, 已连接, 已映射 N 个来源, and 尚未映射来源"
    );
    assert!(
        index_html.contains("aria-label=\"模型来源\"")
            && !index_html.contains("aria-label=\"连接配置\"")
            && index_html.contains("`${conns.length} 个来源`")
            && index_html.contains("`已启用 ${enabledConns.length} 个`")
            && index_html.contains("已全部停用")
            && index_html.contains("尚未添加"),
        "index.html must use 模型来源 aria-label and consistent Overview KPI metric formula"
    );

    // 2. Plan A: permanent bottom card removed; top 接入客户端 + #local-client-connect-drawer added; API Key tab preserved
    assert!(
        !index_html.contains("id=\"local-access-title\"")
            && !index_html.contains("id=\"local-model\"")
            && !index_html.contains("id=\"local-test\"")
            && !index_html.contains("id=\"local-api\"")
            && index_html.contains("<span>API Key <em class=\"filter-count\"")
            && index_html.contains("id=\"open-client-connect-btn\"")
            && index_html.contains(">接入客户端</button>"),
        "Plan A must remove permanent bottom card/select and expose top 接入客户端 button while keeping API Key filter tab"
    );

    let drawer_start = index_html
        .find("<dialog id=\"local-client-connect-drawer\"")
        .expect("#local-client-connect-drawer must exist");
    let drawer_end = index_html[drawer_start..]
        .find("</dialog>")
        .map(|offset| drawer_start + offset + "</dialog>".len())
        .expect("#local-client-connect-drawer closing tag must exist");
    let connect_drawer_html = &index_html[drawer_start..drawer_end];
    assert!(
        connect_drawer_html.contains("本机客户端接入")
            && connect_drawer_html.contains("当前筛选下没有可接入的模型")
            && connect_drawer_html.contains("查看全部来源")
            && connect_drawer_html.contains("<label class=\"client-connect-field-label\" for=\"client-connect-model-trigger\">模型</label>")
            && connect_drawer_html.contains("id=\"client-connect-model-trigger\"")
            && connect_drawer_html.contains("id=\"client-connect-copy-model\"")
            && connect_drawer_html.contains("<dt>推荐客户端</dt>")
            && connect_drawer_html.contains("<dt>客户端基础地址</dt>")
            && !connect_drawer_html.contains("<dt>模型 ID</dt>")
            && !connect_drawer_html.contains("id=\"client-connect-model-id\"")
            && connect_drawer_html.contains("<dt>本地网关密钥</dt>")
            && connect_drawer_html.contains("aria-label=\"显示本地网关密钥\"")
            && connect_drawer_html.contains("aria-label=\"复制本地网关密钥\"")
            && connect_drawer_html.contains("请在推荐客户端中填写以上配置。")
            && !connect_drawer_html.contains('·'),
        "#local-client-connect-drawer must include all 4 ordered fields (model trigger + inline copy, recommended client, base URL, local key), empty-state reset, note, and zero decorative middle dots"
    );

    // 3. Consistent polish verbs and zero decorative middle dots in index.html
    assert!(
        connections_js.contains("测试连接")
            && connections_js.contains("调试模型")
            && connections_js.contains("添加本地模型")
            && connections_js.contains("服务地址")
            && connections_js.contains("添加来源")
            && connections_js.contains("resolveLocalClientGuide")
            && connections_js.contains("syncLocalCatalog")
            && connections_js.contains("openClientConnect")
            && !connections_js.contains("origin + '/v1beta'")
            && !connections_js.contains("origin + \"/v1beta\""),
        "connections.js must use polished verbs and family-first resolveLocalClientGuide without appending /v1beta for Gemini"
    );
    assert!(
        !index_html.contains('·'),
        "index.html must not contain residual decorative · middle dots"
    );
    assert!(
        workspace_css.contains("#local-client-connect-drawer")
            && workspace_css.contains("#open-client-connect-btn")
            && !workspace_css.contains(".local-access-card"),
        "workspace.css must style #local-client-connect-drawer and #open-client-connect-btn and drop dead .local-access-card rules"
    );

    // 4. Wave 2 copy, naming, terminology & middle-dot zeroing contract across all shipped WebUI assets
    let oauth_callback_html = include_str!("../web/oauth-callback.html");
    let desktop_account_js = include_str!("../web/desktop-account.js");
    let drawer_js = include_str!("../web/drawer.js");
    let request_history_js = include_str!("../web/request-history.js");
    let terminal_js = include_str!("../web/terminal.js");
    let vm_monitor_js = include_str!("../web/vm-monitor.js");

    for (asset_name, content) in [
        ("index.html", index_html),
        ("vm.html", vm_html),
        ("oauth-callback.html", oauth_callback_html),
        ("navigation.js", navigation_js),
        ("desktop.js", desktop_js),
        ("desktop-account.js", desktop_account_js),
        ("drawer.js", drawer_js),
        ("launcher.js", launcher_js),
        ("connections.js", connections_js),
        ("request-history.js", request_history_js),
        ("terminal.js", terminal_js),
        ("visuals.js", visuals_js),
        ("vm-monitor.js", vm_monitor_js),
    ] {
        for retired in [
            "CAT 托管",
            "托管出口",
            "私有通道",
            "席位已过期",
            "严格锁",
            "CAT 门户",
            "返回连接类型",
            "更换连接类型",
            "连接名称",
            "启用此连接",
            "移除连接",
            "已配置连接",
            "模型连接",
            "全部连接",
            "模型 / 连接",
            "运行总览",
            "打开启动台",
            "接入 Ollama",
            "Ollama 服务地址",
            "AGY 账号",
            "AGY OAuth",
            "启动 AGY",
            "AGY-US-01",
            "添加 AGY 账号",
            "AGY 接入方式",
        ] {
            assert!(
                !content.contains(retired),
                "{asset_name} must not regress retired Wave 2 copy {retired:?}"
            );
        }
        let cleaned_for_dots = if asset_name == "connections.js" {
            content.replace("/\\s*·\\s*/g", "")
        } else {
            content.to_owned()
        };
        assert!(
            !cleaned_for_dots.contains('·'),
            "{asset_name} must not contain decorative · middle dots"
        );
    }

    assert!(
        index_html.contains("Antigravity <span class=\"tool-badge-sub\">Google</span>")
            && index_html.contains("<strong>Antigravity 账号</strong>")
            && index_html.contains("网络出口：固定出口")
            && index_html.contains("返回来源类型")
            && index_html.contains("来源名称")
            && connections_js.contains("Antigravity OAuth")
            && connections_js.contains("暂不支持 Google OAuth 直接登录")
            && launcher_js.contains("Antigravity")
            && terminal_js.contains("Antigravity"),
        "Shipped WebUI assets must enforce Antigravity, 固定出口, 来源 terminology, and clean Google OAuth hint matcher"
    );
}

#[test]
fn launcher_searchable_model_picker_filters_utility_models_and_deduplicates_groups() {
    let index_html = include_str!("../web/index.html");
    let launcher_js = include_str!("../web/launcher.js");
    let connections_js = include_str!("../web/connections.js");
    let workspace_css = include_str!("../web/workspace.css");

    // 1. Launcher upgrades raw select to searchable combobox while keeping hidden <select id="launcher-model">
    assert!(
        index_html.contains("id=\"launcher-model-field\"")
            && index_html.contains("<select id=\"launcher-model\" aria-label=\"启动模型\" hidden>")
            && index_html.contains("id=\"launcher-model-picker\"")
            && index_html.contains("id=\"launcher-model-trigger\"")
            && index_html.contains("id=\"launcher-model-panel\"")
            && index_html.contains("id=\"launcher-model-search\"")
            && index_html.contains("id=\"launcher-model-results\"")
            && index_html.contains("window.modelcatLauncher?.onHide?.()"),
        "index.html must mount the searchable #launcher-model-picker alongside hidden #launcher-model and call onHide()"
    );

    // 2. Non-chat & IDE-internal utility models are filtered in both Launcher and Trial/Client-Connect pickers
    assert!(
        index_html.contains("window.modelcatNonChatFilters = s.non_chat_filters ?? null;"),
        "index.html must propagate CAT SSOT non_chat_filters onto window.modelcatNonChatFilters before syncing pickers"
    );
    for (name, js) in [("launcher.js", launcher_js), ("connections.js", connections_js)] {
        assert!(
            js.contains("isNonChatUtilityModel")
                && js.contains("modelcatNonChatFilters")
                && js.contains("tab_")
                && js.contains("nano-banana")
                && js.contains("compareModelsByPriority"),
            "{name} must consume shared window.modelcatNonChatFilters SSOT, keep offline fallback, and sort newest/flagship models first"
        );
    }

    // 3. Deduplication (pin only for >=2 local accounts, omit self-loopback my/<bare>) & WKWebView mousedown guard
    assert!(
        launcher_js.contains("localAccountCountByModel")
            && launcher_js.contains("localBareToValue")
            && launcher_js.contains("preventModelPickerBlurWhileOpen")
            && launcher_js.contains("未找到匹配的模型")
            && launcher_js.contains("onHide()"),
        "launcher.js must deduplicate single-account pin/loopback groups, guard WKWebView mousedown, and close on hide"
    );

    // 4. Styling aligns trigger height (36px) with #launcher-terminal-select and supports upward placement
    assert!(
        workspace_css.contains("#launcher-model-trigger")
            && workspace_css.contains("#launcher-model-panel[data-placement=\"top\"]")
            && workspace_css.contains(".launcher-model-badge[data-tone=\"free\"]")
            && workspace_css.contains(".launcher-model-badge[data-tone=\"paid\"]"),
        "workspace.css must style #launcher-model-picker with 36px trigger, badges, and upward flip"
    );
}

#[test]
fn status_api_exposes_non_chat_filters_from_pricing_catalog() {
    crate::testenv::with_temp_data_dir("modelcat-nonchat-status", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{
                body::{to_bytes, Body},
                http::{Request, StatusCode},
            };
            use tower::ServiceExt;

            let app = App::open().await.unwrap();
            let router = crate::control::router(app.clone());

            let resp = router
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/status")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let initial: serde_json::Value = serde_json::from_slice(
                &to_bytes(resp.into_body(), 1024 * 1024).await.unwrap(),
            )
            .unwrap();
            assert!(initial.get("non_chat_filters").is_some());
            assert!(initial["non_chat_filters"].is_null());

            let pricing_json = serde_json::to_vec(&json!({
                "currency": "USD",
                "non_chat_filters": {
                    "exact": ["imagen", "veo"],
                    "prefixes": ["tab_", "lyria-"],
                    "substrings": ["-transcribe", "deep-research"],
                    "suffixes": ["-image", "-live"]
                },
                "models": [
                    {
                        "model": "gemini-4-neon",
                        "official": {
                            "provider": "google",
                            "input_micros_per_m": 3000000,
                            "output_micros_per_m": 15000000
                        }
                    }
                ]
            }))
            .unwrap();
            let catalog = crate::pricing::Catalog::parse_cat_pricing(&pricing_json).unwrap();
            *app.pricing.write().await = catalog;

            let resp2 = router
                .oneshot(
                    Request::builder()
                        .uri("/api/status")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp2.status(), StatusCode::OK);
            let hydrated: serde_json::Value = serde_json::from_slice(
                &to_bytes(resp2.into_body(), 1024 * 1024).await.unwrap(),
            )
            .unwrap();
            assert_eq!(
                hydrated["non_chat_filters"],
                json!({
                    "exact": ["imagen", "veo"],
                    "prefixes": ["tab_", "lyria-"],
                    "substrings": ["-transcribe", "deep-research"],
                    "suffixes": ["-image", "-live"]
                })
            );
        });
    });
}

#[test]
fn private_bridge_summary_exposes_sample_wire_and_filters_ssot_non_chat_models() {
    crate::testenv::with_temp_data_dir("modelcat-private-bridge-wire-ssot", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            use axum::{
                body::{to_bytes, Body},
                http::{Request, StatusCode},
            };
            use tower::ServiceExt;

            let app = App::open().await.unwrap();

            // Hydrate CAT SSOT non_chat_filters including a custom suffix (-live)
            // alongside standard utility filters (tab_, nano-banana).
            let pricing_json = serde_json::to_vec(&json!({
                "currency": "USD",
                "non_chat_filters": {
                    "exact": ["imagen", "veo"],
                    "prefixes": ["tab_"],
                    "substrings": ["nano-banana"],
                    "suffixes": ["-image", "-live"]
                },
                "models": [
                    {
                        "model": "gemini-3.5-pro",
                        "official": {
                            "provider": "google",
                            "input_micros_per_m": 3000000,
                            "output_micros_per_m": 15000000
                        }
                    }
                ]
            }))
            .unwrap();
            let catalog = crate::pricing::Catalog::parse_cat_pricing(&pricing_json).unwrap();
            *app.pricing.write().await = catalog;

            // Save an Antigravity connection whose models start with non-chat utility
            // models followed by claude-opus-5-5-high (served over Gemini wire).
            crate::keychain::set(
                "node.model_connections",
                &json!([
                    {
                        "id": "conn-agy-wire",
                        "label": "Antigravity OAuth",
                        "base": "https://daily-cloudcode-pa.googleapis.com",
                        "protocol": "antigravity",
                        "models": [
                            "tab_flash_lite_preview",
                            "gemini-nano-banana-3",
                            "custom-utility-live",
                            "claude-opus-5-5-high",
                            "gemini-3.5-pro"
                        ],
                        "key": "",
                        "enabled": true,
                        "private_bridge_enabled": true
                    }
                ])
                .to_string(),
            )
            .unwrap();

            let cfg = app.config.read().await.clone();
            let offers = crate::connections::private_bridge_offers(&app, &cfg)
                .await
                .unwrap();
            let offer_models: Vec<&str> = offers.iter().map(|o| o.model.as_str()).collect();
            assert_eq!(
                offer_models,
                vec!["claude-opus-5-5-high", "gemini-3.5-pro"],
                "SSOT non-chat utility models must be excluded from private_bridge_offers"
            );
            assert!(
                offers.iter().all(|o| o.wire == "gemini"),
                "Antigravity offers must carry wire='gemini'"
            );
            // Verify upstream_model retains the original index (3) into conn.models
            let conn = crate::connections::find_by_id("conn-agy-wire").unwrap();
            assert_eq!(offers[0].upstream_model, conn.model_id(3));
            assert_eq!(offers[1].upstream_model, conn.model_id(4));

            let (count, sample_model, sample_wire) =
                crate::connections::private_bridge_model_summary(&app, &cfg).await;
            assert_eq!(count, 2);
            assert_eq!(sample_model.as_deref(), Some("my/claude-opus-5-5-high"));
            assert_eq!(sample_wire.as_deref(), Some("gemini"));

            let router = crate::control::router(app.clone());
            let auth = format!("Bearer {}", app.token);

            // /api/cat-relay/config must expose private_bridge_sample_wire alongside count & model
            let cfg_resp = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-relay/config")
                        .header("authorization", &auth)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(cfg_resp.status(), StatusCode::OK);
            let cfg_json: serde_json::Value = serde_json::from_slice(
                &to_bytes(cfg_resp.into_body(), 1024 * 1024).await.unwrap(),
            )
            .unwrap();
            assert_eq!(cfg_json["private_bridge_model_count"], json!(2));
            assert_eq!(
                cfg_json["private_bridge_sample_model"],
                json!("my/claude-opus-5-5-high")
            );
            assert_eq!(cfg_json["private_bridge_sample_wire"], json!("gemini"));

            // /api/cat-platform/account-summary must expose identical wire/count/sample fields
            let sum_resp = router
                .oneshot(
                    Request::get("/api/cat-platform/account-summary")
                        .header("authorization", &auth)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(sum_resp.status(), StatusCode::OK);
            let sum_json: serde_json::Value = serde_json::from_slice(
                &to_bytes(sum_resp.into_body(), 1024 * 1024).await.unwrap(),
            )
            .unwrap();
            assert_eq!(sum_json["private_bridge_model_count"], json!(2));
            assert_eq!(
                sum_json["private_bridge_sample_model"],
                json!("my/claude-opus-5-5-high")
            );
            assert_eq!(sum_json["private_bridge_sample_wire"], json!("gemini"));
        });
    });

    // Static WebUI bundle invariants for wire-first remote client guide & local connect drawer
    let desktop_js = include_str!("../web/desktop.js");
    let connections_js = include_str!("../web/connections.js");
    assert!(
        desktop_js.contains("private_bridge_sample_wire")
            && desktop_js.contains("Antigravity / Gemini 原生客户端")
            && desktop_js.contains("wire === \"gemini\""),
        "desktop.js must prioritize private_bridge_sample_wire over model-name heuristics"
    );
    assert!(
        connections_js.contains("protocol === \"antigravity\" || protocol === \"gemini_api_key\" || wire === \"gemini\"")
            && connections_js.contains("Antigravity / Gemini 原生客户端"),
        "connections.js must route Gemini-wire Claude/OpenAI models to Antigravity / Gemini 原生客户端"
    );
}

#[test]
fn terminal_multiview_grid_layout_splitters_zoom_and_stream_invariants() {
    let index_html = include_str!("../web/index.html");
    let terminal_js = include_str!("../web/terminal.js");
    let workspace_css = include_str!("../web/workspace.css");

    // 1. Toolbar switcher, popover menu, and zoom restore button live in #term-tabbar
    assert!(
        index_html.contains("id=\"term-layout-btn\"")
            && index_html.contains("id=\"term-layout-menu\"")
            && index_html.contains("id=\"term-zoom-restore\""),
        "index.html must expose #term-layout-btn, #term-layout-menu, and #term-zoom-restore"
    );

    // 2. All 6 layout presets, persistence key, multi-stream grid check, zoom/swap, and DOM parking
    for expected in [
        "modelcat.terminal.layout.v1",
        "单屏",
        "左右双屏",
        "上下双屏",
        "四宫格",
        "六宫格",
        "九宫格",
        "重置比例",
        "term-pane-parking",
        "isSessionInGrid",
        "swapSlots",
        "toggleZoomForSlot",
        "resetWeightsToEqual",
        "term-splitter-col",
        "term-splitter-row",
        "term-splitter-corner",
    ] {
        assert!(
            terminal_js.contains(expected),
            "terminal.js must include multi-pane grid capability {expected:?}"
        );
    }

    // 3. Zero native alert/confirm/prompt dialogs and zero decorative middle dots
    assert!(
        !terminal_js.contains("window.confirm")
            && !terminal_js.contains("window.alert")
            && !terminal_js.contains("window.prompt")
            && !terminal_js.contains('·'),
        "terminal.js must never use native browser dialogs or decorative middle dots"
    );

    // 4. CSS defines grid stage, hairline splitters, responsive slot proxy badge, and drag-swap cue
    for css_selector in [
        ".term-layout-menu",
        ".term-stage[data-multipane=\"true\"]",
        ".term-splitter-col",
        ".term-splitter-row",
        ".term-splitter-corner",
        ".term-slot-head",
        ".term-slot[data-drag-over=\"true\"]::after",
        "@container (max-width: 240px)",
    ] {
        assert!(
            workspace_css.contains(css_selector),
            "workspace.css must define multi-pane terminal styling {css_selector:?}"
        );
    }
}

#[test]
fn desktop_smart_cmd_w_close_shortcut_invariants() {
    let desktop_rs = include_str!("desktop.rs");
    let desktop_js = include_str!("../web/desktop.js");
    let terminal_js = include_str!("../web/terminal.js");
    let index_html = include_str!("../web/index.html");

    // 1. Native desktop menu replaces default CloseWindow with desktop-close and exposes hide_main_window
    for expected in [
        "\"desktop-close\"",
        "\"Cmd+W\"",
        "fn hide_main_window",
        "fn handle_desktop_close",
        "is_predefined_close_window",
        "WINDOW_SUBMENU_ID",
        "window.modelcatHandleCloseShortcut?.()",
    ] {
        assert!(
            desktop_rs.contains(expected),
            "desktop.rs must include smart Cmd+W handler contract {expected:?}"
        );
    }

    // 2. Host bridges Cmd+W to guest terminal on terminal page and falls back to hide_main_window
    for expected in [
        "window.modelcatHandleCloseShortcut",
        "shortcut-close-terminal",
        "shortcut-close-terminal-result",
        "hide_main_window",
    ] {
        assert!(
            desktop_js.contains(expected),
            "desktop.js must include smart Cmd+W host contract {expected:?}"
        );
    }

    // 3. Guest index.html forwards shortcut-close-terminal to modelcatTerminal.closeFocusedSession
    assert!(
        index_html.contains("shortcut-close-terminal")
            && index_html.contains("shortcut-close-terminal-result")
            && index_html.contains("closeFocusedSession"),
        "index.html must bridge shortcut-close-terminal to modelcatTerminal.closeFocusedSession"
    );

    // 4. Terminal exposes closeFocusedSession with dedup guard and zero middle dots
    assert!(
        terminal_js.contains("closeFocusedSession")
            && terminal_js.contains("CLOSE_SHORTCUT_DEDUP_MS")
            && terminal_js.contains("closingSessionIds")
            && !terminal_js.contains('·'),
        "terminal.js must expose closeFocusedSession with dedup/in-flight guards and zero middle dots"
    );
}

#[test]
fn terminal_inline_quick_launch_overlay_and_launcher_bridge_invariants() {
    let index_html = include_str!("../web/index.html");
    let launcher_js = include_str!("../web/launcher.js");
    let terminal_js = include_str!("../web/terminal.js");
    let workspace_css = include_str!("../web/workspace.css");

    // 1. Markup: toolbar quick-launch button, empty CTA, and scoped overlay inside #terminal-workspace
    for expected in [
        "id=\"term-quick-launch-btn\"",
        "id=\"term-quick-launch\"",
        "id=\"term-ql-title\"",
        "id=\"term-ql-tools\"",
        "id=\"term-ql-dir\"",
        "id=\"term-ql-choose-dir\"",
        "id=\"term-ql-recent-dirs\"",
        "id=\"term-ql-model-trigger\"",
        "id=\"term-ql-model-panel\"",
        "id=\"term-ql-model-search\"",
        "id=\"term-ql-model-results\"",
        "id=\"term-ql-cli-missing\"",
        "id=\"term-ql-error\"",
        "id=\"term-ql-skip-permissions\"",
        "id=\"term-ql-open-launcher\"",
        "id=\"term-ql-cancel\"",
        "id=\"term-ql-submit\"",
        "id=\"term-empty-open-launcher\" class=\"primary\" data-icon=\"play\">启动工具</button>",
    ] {
        assert!(
            index_html.contains(expected),
            "index.html must include in-terminal quick-launch markup {expected:?}"
        );
    }

    let term_ws_start = index_html
        .find("id=\"terminal-workspace\"")
        .expect("index.html must contain #terminal-workspace");
    let term_ql_pos = index_html
        .find("id=\"term-quick-launch\"")
        .expect("index.html must contain #term-quick-launch");
    let term_ws_end = index_html[term_ws_start..]
        .find("</section>")
        .map(|offset| term_ws_start + offset)
        .expect("#terminal-workspace must have closing </section>");
    assert!(
        term_ql_pos > term_ws_start && term_ql_pos < term_ws_end,
        "#term-quick-launch must be scoped directly inside #terminal-workspace"
    );

    // 2. Launcher exposes headless SSOT quick-launch bridge without clobbering external terminal preference
    for expected in [
        "getQuickLaunchState",
        "prepareQuickLaunch",
        "setQuickLaunchTool",
        "setQuickLaunchProjectDir",
        "pickQuickLaunchDir",
        "setQuickLaunchModel",
        "setQuickLaunchSkipPermissions",
        "setTerminalDefaultProxy",
        "launchEmbeddedFromQuickLaunch",
        "subscribeQuickLaunch",
        "resolveLaunchProxyEnabled",
    ] {
        assert!(
            launcher_js.contains(expected),
            "launcher.js must expose quick-launch bridge capability {expected:?}"
        );
    }

    // 3. Terminal overlay controller wires entry points, slot targeting, Cmd+W / Esc dismiss, and zero page jump
    for expected in [
        "openQuickLaunch",
        "closeQuickLaunch",
        "submitQuickLaunch",
        "resolveToolbarQuickLaunchSlot",
        "launchEmbeddedFromQuickLaunch",
        "启动工具",
        "在窗格 ",
        "quickLaunchOpen",
    ] {
        assert!(
            terminal_js.contains(expected),
            "terminal.js must implement in-terminal quick-launch capability {expected:?}"
        );
    }

    // 4. Zero forbidden strings (免费, 自有免费, native dialogs, decorative middle dot)
    assert!(
        !terminal_js.contains("免费")
            && !terminal_js.contains("自有免费")
            && !terminal_js.contains("window.confirm")
            && !terminal_js.contains("window.alert")
            && !terminal_js.contains("window.prompt")
            && !terminal_js.contains('·'),
        "terminal.js must never contain misleading 免费 labels, native dialogs, or decorative middle dots"
    );
    assert!(
        !launcher_js.contains("自有免费")
            && !launcher_js.contains("免费")
            && !launcher_js.contains("window.confirm")
            && !launcher_js.contains("window.alert")
            && !launcher_js.contains("window.prompt"),
        "launcher.js must never contain misleading 免费 labels or native dialogs"
    );

    // 5. CSS defines scoped overlay, Light/Dark backdrop scrim, compact card, and unclipped model picker panel
    for css_selector in [
        ".term-quick-launch",
        ".term-ql-backdrop",
        ":root[data-theme=\"dark\"] .term-ql-backdrop",
        ".term-ql-card",
        ".term-ql-tools",
        ".term-ql-model-trigger",
        ".term-ql-model-panel",
        ".term-ql-foot",
    ] {
        assert!(
            workspace_css.contains(css_selector),
            "workspace.css must define quick-launch overlay styling {css_selector:?}"
        );
    }
}

#[test]
fn terminal_file_preview_drawer_and_clipboard_image_ui_contracts() {
    let index_html = include_str!("../web/index.html");
    let terminal_js = include_str!("../web/terminal.js");
    let workspace_css = include_str!("../web/workspace.css");

    for expected_id in [
        "id=\"term-files-btn\"",
        "id=\"term-workspace-body\"",
        "id=\"term-preview-resizer\"",
        "id=\"term-preview-drawer\"",
        "id=\"term-preview-browser\"",
        "id=\"term-preview-tab-artifacts\"",
        "id=\"term-preview-tab-workspace\"",
        "id=\"term-preview-artifacts-count\"",
        "id=\"term-preview-workspace-bar\"",
        "id=\"term-preview-detail\"",
        "id=\"term-preview-filter-all\"",
        "id=\"term-preview-filter-images\"",
        "id=\"term-preview-search\"",
        "id=\"term-preview-insert\"",
        "id=\"term-preview-copy\"",
    ] {
        assert!(
            index_html.contains(expected_id),
            "index.html must include file preview drawer element {expected_id:?}"
        );
    }

    for expected_cap in [
        "/api/terminal/files",
        "/api/terminal/file-content",
        "/api/terminal/clipboard-image",
        "createObjectURL",
        "revokeObjectURL",
        "registerLinkProvider",
        "renderSafeMarkdown",
        "handleClipboardImageFile",
        "modelcat.terminal.previewWidth",
        "已保存截图并填入路径",
        "粘贴截图",
        "终端输出",
        "适应屏幕",
        "全屏预览",
        "allow-scripts",
        "term-json-tree",
        "scrollToBottom",
    ] {
        assert!(
            terminal_js.contains(expected_cap),
            "terminal.js must implement file preview / clipboard paste capability {expected_cap:?}"
        );
    }

    // Security invariants: no decorative middle dot, no native dialogs, no token in img src query
    assert!(
        !terminal_js.contains('·')
            && !terminal_js.contains("window.confirm")
            && !terminal_js.contains("window.alert")
            && !terminal_js.contains("window.prompt")
            && !terminal_js.contains("?token="),
        "terminal.js must uphold UI and auth security invariants"
    );

    for css_selector in [
        ".term-workspace-body",
        ".term-preview-resizer",
        ".term-preview-drawer",
        ".term-preview-image-canvas",
        ".term-preview-markdown",
        ".term-preview-code",
        ".term-preview-binary-card",
        ".term-stage[data-image-drop=\"true\"]::after",
    ] {
        assert!(
            workspace_css.contains(css_selector),
            "workspace.css must define file preview drawer selector {css_selector:?}"
        );
    }
}

#[test]
fn terminal_agent_semantic_states_rollup_toast_and_jump_palette_invariants() {
    let index_html = include_str!("../web/index.html");
    let terminal_js = include_str!("../web/terminal.js");
    let navigation_js = include_str!("../web/navigation.js");
    let desktop_js = include_str!("../web/desktop.js");
    let workspace_css = include_str!("../web/workspace.css");

    for html_marker in [
        "id=\"term-jump-btn\"",
        "id=\"term-jump-palette\"",
        "id=\"term-jp-input\"",
        "id=\"term-jp-filters\"",
        "id=\"term-jp-list\"",
        "id=\"term-attention-toast\"",
        "id=\"term-info-state-pill\"",
    ] {
        assert!(
            index_html.contains(html_marker),
            "index.html must include agent-aware workspace element {html_marker:?}"
        );
    }

    for term_cap in [
        "/ack",
        "acknowledgeSession",
        "effectiveAgentState",
        "openJumpPalette",
        "toggleJumpPalette",
        "closeTransientOverlay",
        "showAttentionToast",
        "blockedCount",
        "doneCount",
        "workingCount",
        "待确认",
        "已完成",
        "运行中",
        "新建 Shell 终端",
        "启动 AI 工具…",
    ] {
        assert!(
            terminal_js.contains(term_cap),
            "terminal.js must implement agent semantic capability {term_cap:?}"
        );
    }

    assert!(
        navigation_js.contains("blockedCount")
            && navigation_js.contains("doneCount")
            && navigation_js.contains("个待确认")
            && navigation_js.contains("个已完成"),
        "navigation.js must render attention rollup badge and tooltip"
    );

    assert!(
        desktop_js.contains("blockedCount")
            && desktop_js.contains("doneCount")
            && desktop_js.contains("shortcut-action")
            && desktop_js.contains("shortcuts-config")
            && desktop_js.contains("host-pointer-release"),
        "desktop.js must bridge attention counts, custom shortcuts, and pointer-release guard to guest"
    );

    for css_sel in [
        ".term-state-pill[data-agent-state=\"blocked\"]",
        ".term-state-pill[data-agent-state=\"done\"]",
        ".term-slot[data-agent-state=\"blocked\"] .term-slot-head",
        ".sidebar-term-count[data-attention=\"blocked\"]",
        ".sidebar-term-count[data-attention=\"done\"]",
        ".term-jump-palette",
        ".term-attention-toast",
    ] {
        assert!(
            workspace_css.contains(css_sel),
            "workspace.css must style agent state / jump palette / toast selector {css_sel:?}"
        );
    }
}

#[test]
fn cat_platform_account_summary_propagates_error_field_on_failure_and_null_on_success() {
    crate::testenv::with_temp_data_dir("cat-summary-error-propagation", || {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            use crate::state::App;
            use axum::{
                body::Body,
                http::{Request, StatusCode},
                response::IntoResponse,
                routing::get,
                Json, Router,
            };
            use serde_json::{json, Value};
            use std::sync::{
                atomic::{AtomicUsize, Ordering},
                Arc,
            };
            use tower::ServiceExt;

            // phase 0 = 503, phase 1 = 401, phase 2 = 200 ok
            let phase = Arc::new(AtomicUsize::new(0));
            let gw_router = Router::new()
                .route(
                    "/market/api/balance",
                    get({
                        let phase = Arc::clone(&phase);
                        move || {
                            let phase = Arc::clone(&phase);
                            async move {
                                match phase.load(Ordering::SeqCst) {
                                    0 => (
                                        StatusCode::SERVICE_UNAVAILABLE,
                                        Json(json!({"error": "overloaded"})),
                                    )
                                        .into_response(),
                                    1 => (
                                        StatusCode::UNAUTHORIZED,
                                        Json(json!({"error": "invalid key"})),
                                    )
                                        .into_response(),
                                    _ => (
                                        StatusCode::OK,
                                        Json(json!({
                                            "balance_usd": 4.598,
                                            "remaining_usd": 4.598,
                                            "currency": "USD"
                                        })),
                                    )
                                        .into_response(),
                                }
                            }
                        }
                    }),
                )
                .route(
                    "/market/api/buyer/models",
                    get({
                        let phase = Arc::clone(&phase);
                        move || {
                            let phase = Arc::clone(&phase);
                            async move {
                                match phase.load(Ordering::SeqCst) {
                                    0 => (
                                        StatusCode::SERVICE_UNAVAILABLE,
                                        Json(json!({"error": "overloaded"})),
                                    )
                                        .into_response(),
                                    1 => (
                                        StatusCode::UNAUTHORIZED,
                                        Json(json!({"error": "invalid key"})),
                                    )
                                        .into_response(),
                                    _ => (
                                        StatusCode::OK,
                                        Json(json!({
                                            "currency": "USD",
                                            "allow_paid_fallback": true,
                                            "self_free": [],
                                            "market_paid": []
                                        })),
                                    )
                                        .into_response(),
                                }
                            }
                        }
                    }),
                );

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let server = tokio::spawn(async move {
                let _ = axum::serve(listener, gw_router).await;
            });

            let app = App::open().await.unwrap();
            {
                let mut cfg = app.config.write().await;
                cfg.cat_relay.gateway_url = origin.clone();
            }
            crate::keychain::set(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF, "sk-test-err-prop")
                .unwrap();
            crate::keychain::set(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF, &origin)
                .unwrap();

            let router = crate::control::router(Arc::clone(&app));

            // 1. 503 failure populates "error" with HTTP 503 message, NOT blaming API key.
            let resp_503 = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_503.status(), StatusCode::OK);
            let body_503: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp_503.into_body(), 1024 * 1024)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(body_503["configured"], json!(true));
            assert_eq!(body_503["balance_ok"], json!(false));
            assert_eq!(body_503["balance_auth_failed"], json!(false));
            assert_eq!(
                body_503["error"],
                json!("CAT 网关暂时不可用（HTTP 503），请稍后重试")
            );

            // 2. 401 failure populates "error" with auth failure message.
            phase.store(1, Ordering::SeqCst);
            let resp_401 = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_401.status(), StatusCode::OK);
            let body_401: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp_401.into_body(), 1024 * 1024)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(body_401["balance_ok"], json!(false));
            assert_eq!(body_401["balance_auth_failed"], json!(true));
            assert_eq!(
                body_401["error"],
                json!("CAT API Key 无效或已停用，请检查密钥")
            );

            // 3. 200 success sets "error": null.
            phase.store(2, Ordering::SeqCst);
            let resp_ok = router
                .clone()
                .oneshot(
                    Request::get("/api/cat-platform/account-summary")
                        .header("authorization", format!("Bearer {}", app.token))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_ok.status(), StatusCode::OK);
            let body_ok: Value = serde_json::from_slice(
                &axum::body::to_bytes(resp_ok.into_body(), 1024 * 1024)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(body_ok["balance_ok"], json!(true));
            assert_eq!(body_ok["balance_auth_failed"], json!(false));
            assert_eq!(body_ok["error"], Value::Null);
            assert_eq!(body_ok["balance_usd"], json!(4.598));

            server.abort();
        });
    });
}

#[test]
fn terminal_sticky_selection_right_edge_fit_and_custom_shortcuts_invariants() {
    let vm_html = include_str!("../web/vm.html");
    let index_html = include_str!("../web/index.html");
    let desktop_js = include_str!("../web/desktop.js");
    let terminal_js = include_str!("../web/terminal.js");
    let workspace_css = include_str!("../web/workspace.css");

    // 1. Settings -> Shortcuts panel structure & zero decorative middle dots in panel
    for marker in [
        "id=\"settings-tab-shortcuts\"",
        "id=\"settings-panel-shortcuts\"",
        "id=\"host-new-tab-action\"",
        "id=\"host-shortcuts-reset-all\"",
        "id=\"host-shortcuts-conflict\"",
        "id=\"host-shortcuts-list\"",
        "id=\"host-shortcuts-builtin-list\"",
    ] {
        assert!(
            vm_html.contains(marker),
            "vm.html must contain shortcuts settings marker {marker:?}"
        );
    }

    // 2. Host <-> Guest bridge for pointer release, shortcuts config sync, and action dispatch
    for marker in [
        "host-pointer-release",
        "shortcuts-config",
        "shortcut-action",
    ] {
        assert!(
            index_html.contains(marker),
            "index.html must handle host message {marker:?}"
        );
        assert!(
            desktop_js.contains(marker),
            "desktop.js must emit host message {marker:?}"
        );
    }

    // 3. Terminal sticky-selection guard & custom shortcuts implementation
    for marker in [
        "finishStuckTerminalSelection",
        "mouseDownInTerminal",
        "releasePointerSelection",
        "setShortcutsConfig",
        "handleShortcutAction",
        "switchToTabByNumber",
        "cycleTerminalTab",
        "modelcat.shortcuts.v1",
    ] {
        assert!(
            terminal_js.contains(marker),
            "terminal.js must implement {marker:?}"
        );
    }

    // 4. Right-edge unclipped container + shortcuts panel CSS
    assert!(
        workspace_css.contains(".term-pane-inner {\n    position: relative;\n    width: 100%;\n    height: 100%;\n    overflow: visible;\n}"),
        "workspace.css must keep .term-pane-inner overflow: visible so rightmost glyphs never clip"
    );
    assert!(
        workspace_css.contains(".shortcut-keycap-btn")
            && workspace_css.contains(".shortcut-conflict-banner"),
        "workspace.css must style custom shortcut recorder and conflict banner"
    );
}
