use crate::{
    config::{Binding, Config, Offer, ProxyMode},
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
                    assert_eq!(quote, json!({
                        "model": "listed-model",
                        "provider": "custom",
                        "upstream_model": "ollama/fixture-model",
                        "input_price_per_m": "1.25",
                        "output_price_per_m": "5.75"
                    }));
                    (StatusCode::CREATED, Json(json!({"id":"fixture-quote","status":"pending"})))
                }
            )).route("/market/api/node/account", get(|| async { Json(json!({"quotes":[]})) }))
                .route("/api/tags", get(|| async { Json(json!({"models":[{"name":"fixture-model"}]})) }));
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
            let registered = crate::control::router(app.clone()).oneshot(post_json(
                "/api/ollama/register", &app.token, json!({"origin":origin,"model":"fixture-model"}),
            )).await.unwrap();
            assert_eq!(registered.status(), StatusCode::OK);
            let offer = Offer {
                model: "listed-model".into(), provider: "custom".into(),
                upstream_model: "ollama/fixture-model".into(), input_price_per_m: "1.25".into(),
                output_price_per_m: "5.75".into(), enabled: true, wire: String::new(),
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
                "quotes":[{"id":"fixture-quote","status":"pending"}],"skipped":0,"pending_models":[]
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
                }],
                ..Config::default()
            }).await.unwrap();
            assert_eq!(legacy.available_models().await, ["fixture-legacy-model"]);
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
            let binding=Binding{gateway_url:"http://127.0.0.1:3000".into(),node_id:"n1".into(),node_secret:"secret".into(),gateway_public_key:B64.encode(key.verifying_key().to_bytes()),currency:"USDT".into()};
            crate::keychain::set("node.binding",&serde_json::to_string(&binding).unwrap()).unwrap();*app.binding.write().await=Some(binding);
            let mut cfg=Config::default();cfg.paused=false;cfg.offers.push(Offer{model:"public".into(),provider:"codex".into(),upstream_model:"vendor".into(),input_price_per_m:"1".into(),output_price_per_m:"4".into(),enabled:true,wire:String::new()});app.save_config(cfg).await.unwrap();
            let payload=json!({"id":"task1","task_id":"task1","quota_sig":"not-used-by-outer-verifier","model":"vendor","exp":crate::state::now()+120,"budget_tokens":100,"stream":true,"upstream":{"provider":"codex","method":"POST","url":"https://chatgpt.com/backend-api/codex/responses","headers":{},"body_b64":B64.encode(b"{}")}});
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
    assert_gateway_pause_and_drain("legacy");
}

#[test]
fn ollama_gateway_jobs_use_registered_origin_and_obey_pause() {
    assert_gateway_pause_and_drain("ollama");
}

#[test]
fn saved_connection_gateway_jobs_record_the_selected_route() {
    assert_gateway_pause_and_drain("connection");
}

fn assert_gateway_pause_and_drain(kind: &str) {
    use axum::{body::Body, http::{HeaderMap, Request}, routing::{get, post}, Json, Router};
    use futures_util::{SinkExt, StreamExt};
    use std::{sync::Arc, time::Duration};
    use tokio::{net::TcpListener, sync::{Notify, Semaphore}, time::timeout};
    use tokio_tungstenite::{
        accept_hdr_async,
        tungstenite::{handshake::server::{Request as Handshake, Response as Upgrade}, Message},
    };
    use tower::ServiceExt;

    crate::testenv::with_temp_data_dir("gateway-pause-drain", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            timeout(Duration::from_secs(10), async {
                let ollama = kind != "legacy";
                let connection = kind == "connection";
                let path = if connection { "/v1/chat/completions" } else { "/v1/messages" };
                let arrived = Arc::new(Notify::new());
                let release = Arc::new(Semaphore::new(0));
                let upstream = TcpListener::bind("127.0.0.1:0").await.unwrap();
                let upstream_address = upstream.local_addr().unwrap().to_string();
                let origin = format!("http://{upstream_address}");
                let fixture = Router::new().route(path, post({
                    let arrived = arrived.clone();
                    let release = release.clone();
                    move |headers: HeaderMap, Json(request): Json<serde_json::Value>| {
                        let arrived = arrived.clone();
                        let release = release.clone();
                        async move {
                            assert_eq!(request["model"], "fixture-model");
                            if ollama {
                                assert!(!headers.contains_key("authorization"));
                                assert!(!headers.contains_key("x-api-key"));
                                if !connection {
                                    assert_eq!(headers["anthropic-version"], "2023-06-01");
                                }
                            }
                            arrived.notify_one();
                            release.acquire().await.unwrap().forget();
                            if connection {
                                return Json(json!({
                                    "id":"chat_fixture","object":"chat.completion","model":"fixture-model",
                                    "choices":[{"message":{"role":"assistant","content":"completed"}}],
                                    "usage":{"prompt_tokens":2,"completion_tokens":1}
                                }));
                            }
                            Json(json!({
                                "id":"msg_fixture","type":"message","role":"assistant",
                                "model":"fixture-model","stop_reason":"end_turn",
                                "content":[{"type":"text","text":"completed"}],
                                "usage":{"input_tokens":2,"output_tokens":1}
                            }))
                        }
                    }
                })).route("/api/tags", get(|| async { Json(json!({"models":[{"name":"fixture-model"}]})) }));
                let upstream_task = tokio::spawn(async move { axum::serve(upstream, fixture).await.unwrap() });

                let app = App::open_for_mode(ollama).await.unwrap();
                let upstream_model = if connection {
                    let response = crate::control::router(app.clone())
                        .oneshot(Request::post("/api/connections")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"label":"Fixture connection","base":origin,"key":"",
                                "protocol":"ollama"}).to_string())).unwrap())
                        .await.unwrap();
                    assert_eq!(response.status(), axum::http::StatusCode::OK);
                    let body = axum::body::to_bytes(response.into_body(), 8192).await.unwrap();
                    let connection: serde_json::Value = serde_json::from_slice(&body).unwrap();
                    connection["models"][0]["id"].as_str().unwrap().to_owned()
                } else if ollama {
                    crate::ollama::register(&app, crate::ollama::Model {
                        origin, name: "fixture-model".into(),
                    }).await.unwrap();
                    "ollama/fixture-model".to_string()
                } else {
                    app.persist_credential(
                    asale_client_core::cli_import::CliCred {
                        provider: "custom".into(), access_token: "fixture-key".into(),
                        refresh_token: None, expires_at: None, account_hint: Some("fixture".into()),
                        plan: None, upstream_account_id: None,
                    },
                    "fixture",
                    Some(format!("{origin}/v1")),
                    ).await.unwrap();
                    "fixture-model".to_string()
                };
                app.save_config(Config {
                    paused: false,
                    upstream_proxy: if ollama { "http://127.0.0.1:1" } else { "auto" }.into(),
                    proxy_mode: if ollama { ProxyMode::Global } else { ProxyMode::Rules },
                    offers: vec![Offer {
                        model: "public-fixture".into(), upstream_model: upstream_model.clone(),
                        provider: "custom".into(), input_price_per_m: "1".into(),
                        output_price_per_m: "1".into(), enabled: true, wire: String::new(),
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
                    let headers = if ollama {
                        json!({"authorization":"Bearer gateway-fixture","x-api-key":"gateway-fixture","content-type":"application/json"})
                    } else {
                        json!({"content-type":"application/json"})
                    };
                    let body = json!({"model":upstream_model,"messages":[{"role":"user","content":"hi"}],"max_tokens":32});
                    let request = json!({
                        "id":id, "task_id":id, "quota_sig":B64.encode(quota.to_bytes()),
                        "model":upstream_model, "exp":expiry, "budget_tokens":32, "stream":false,
                        "upstream":{"provider":"custom","method":"POST","url":format!("https://placeholder.invalid{path}"),
                            "headers":headers,"body_b64":B64.encode(body.to_string())}
                    });
                    let bytes = serde_json::to_vec(&request).unwrap();
                    Message::Text(json!({"id":id,"type":"job","payload":{
                        "request_b64":B64.encode(&bytes), "signature":B64.encode(signer.sign(&bytes).to_bytes()),
                        "public_model":"public-fixture"
                    }}).to_string())
                };
                let next_job = async |peer: &mut tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>| {
                    loop {
                        let frame = peer.next().await.unwrap().unwrap();
                        if let Message::Text(source) = frame {
                            let value: serde_json::Value = serde_json::from_str(&source).unwrap();
                            if value["id"].as_str().is_some_and(|id| !id.is_empty()) {
                                return value;
                            }
                        }
                    }
                };

                peer.send(job("accepted-before-pause")).await.unwrap();
                arrived.notified().await;
                assert_eq!(app.runtime.read().await.active, 1);
                if connection {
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
                let rejected = next_job(&mut peer).await;
                assert_eq!(rejected["id"], "arrived-after-pause");
                assert_eq!(rejected["payload"]["code"], "JOB_REJECTED");

                release.add_permits(1);
                let completed = next_job(&mut peer).await;
                assert_eq!(completed["id"], "accepted-before-pause");
                assert_eq!(completed["type"], "http_response");
                let body = B64.decode(completed["payload"]["body_b64"].as_str().unwrap()).unwrap();
                let body = serde_json::from_slice::<serde_json::Value>(&body).unwrap();
                if connection {
                    assert_eq!(body["choices"][0]["message"]["content"], "completed");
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
                } else {
                    assert_eq!(body["content"][0]["text"], "completed");
                }

                assert!(post("/api/pause", json!({"paused":false})).await.unwrap().status().is_success());
                peer.send(job("accepted-after-resume")).await.unwrap();
                arrived.notified().await;
                release.add_permits(1);
                let resumed = next_job(&mut peer).await;
                assert_eq!(resumed["id"], "accepted-after-resume");
                assert_eq!(resumed["type"], "http_response");
                gateway_task.abort();
                upstream_task.abort();
            }).await.expect("local gateway integration did not finish");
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
                                "name": "MSP node",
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
                                "name": "MSP node",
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

    let rows = crate::offers::candidates(&cfg, &[], &connections, &[], &json!({}), true);
    assert_eq!(rows.len(), 3, "Claude OAuth must remain excluded and pooled Codex OAuth must deduplicate");

    let codex = rows.iter().find(|r| r.id == "gpt-5.4").unwrap();
    assert_eq!(codex.upstream_id, "connection/codex-conn-1111/h1");
    assert_eq!(codex.provider, "codex");
    assert_eq!(codex.wire, "responses");
    assert!(codex.oauth);
    assert_eq!(codex.pool_count, 2);
    assert_eq!(codex.label, "Codex 账号池 · 2 个账号");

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

    // 1. Two Codex OAuth accounts exposing 2 models each -> 2 deduplicated canonical candidates, no -shortid suffix.
    let rows = crate::offers::candidates(&Config::default(), &[], &codex_connections, &[], &json!({}), true);
    assert_eq!(rows.len(), 2, "two Codex OAuth accounts sharing 2 models must produce 2 candidates, not 4");
    for (idx, model) in ["gpt-5.6-luna", "gpt-5.6-terra"].iter().enumerate() {
        assert_eq!(rows[idx].id, *model);
        assert_eq!(rows[idx].pool_count, 2);
        assert_eq!(rows[idx].label, "Codex 账号池 · 2 个账号");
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
    });
    let saved_rows = crate::offers::candidates(&cfg_with_saved, &[], &codex_connections, &[], &json!({}), true);
    assert_eq!(saved_rows.len(), 2);
    let luna = saved_rows.iter().find(|r| r.id == "gpt-5.6-luna").unwrap();
    assert_eq!(luna.upstream_id, "connection/a1c6220c-test1/luna");
    assert_eq!(luna.pool_count, 2);
    assert_eq!(luna.label, "Codex 账号池 · 2 个账号");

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
    let healthy_rows = crate::offers::candidates(&Config::default(), &[], &cooling_connections, &[], &json!({}), true);
    assert_eq!(healthy_rows.len(), 1);
    assert_eq!(healthy_rows[0].upstream_id, "connection/a1c6220c-test1/luna");
    assert_eq!(healthy_rows[0].pool_count, 2);
    assert!(healthy_rows[0].enabled);

    // 4. Two Antigravity OAuth accounts deduplicate with Gemini OAuth pool label, while two non-OAuth API keys stay separate.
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
            "protocol": "chat_completions",
            "wire": "chat_completions",
            "oauth": false,
            "enabled": true,
            "offer_provider": "custom",
            "models": [{"id": "connection/apikey22-openai/m1", "name": "gpt-4o"}]
        }),
    ];
    let mixed_rows = crate::offers::candidates(&Config::default(), &[], &mixed_connections, &[], &json!({}), true);
    assert_eq!(mixed_rows.len(), 3, "2 AGY OAuth accounts merge to 1, while 2 API-key connections stay 2");
    assert_eq!(mixed_rows[0].id, "gemini-2.5-pro");
    assert_eq!(mixed_rows[0].pool_count, 2);
    assert_eq!(mixed_rows[0].label, "Gemini OAuth 账号池 · 2 个账号");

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
                    },
                    Offer {
                        model: "gpt-5.4".into(),
                        provider: "codex".into(),
                        upstream_model: codex_up.clone(),
                        input_price_per_m: "2.00".into(),
                        output_price_per_m: "12.00".into(),
                        enabled: true,
                        wire: "responses".into(),
                    },
                    Offer {
                        model: "gemini-2.5-flash".into(),
                        provider: "gemini".into(),
                        upstream_model: gem_up.clone(),
                        input_price_per_m: "0.30".into(),
                        output_price_per_m: "2.50".into(),
                        enabled: true,
                        wire: "gemini".into(),
                    },
                    Offer {
                        model: "gemini-2.5-pro".into(),
                        provider: "gemini".into(),
                        upstream_model: agy_up.clone(),
                        input_price_per_m: "1.25".into(),
                        output_price_per_m: "10.00".into(),
                        enabled: true,
                        wire: "gemini".into(),
                    },
                ],
                ..Config::default()
            })
            .await
            .unwrap();

            let avail = app.available_models().await;
            assert_eq!(avail, vec!["gpt-4o-mini", "gpt-5.4", "gemini-2.5-flash", "gemini-2.5-pro"]);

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
                    let (payload, verifier, affinity_key) = verify_job(&app, &task_id, job).await.unwrap();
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

            // A. /v1/chat/completions
            let evs = run_job(
                "job-chat",
                "gpt-4o-mini",
                "custom",
                &chat_up,
                "https://placeholder.invalid/v1/chat/completions",
                false,
                json!({"model": "gpt-4o-mini", "messages": [{"role": "user", "content": "hi"}], "max_tokens": 500}),
            )
            .await;
            let resp = evs.iter().find(|e| e.msg_type == "http_response").unwrap();
            assert_eq!(resp.payload["usage_known"], true);
            assert_eq!(resp.payload["usage"]["input_tokens"], 60);
            assert_eq!(resp.payload["usage"]["cache_read_tokens"], 40);
            assert_eq!(resp.payload["usage"]["output_tokens"], 25);

            // B. /v1/responses via Codex OAuth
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

            // C. /v1beta/models/gemini-2.5-flash:generateContent (Gemini API Key unary)
            let evs = run_job(
                "job-gem-unary",
                "gemini-2.5-flash",
                "gemini",
                &gem_up,
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
                false,
                json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]}),
            )
            .await;
            let resp = evs.iter().find(|e| e.msg_type == "http_response").unwrap();
            assert_eq!(resp.payload["usage_known"], true);
            assert_eq!(resp.payload["usage"]["input_tokens"], 300);
            assert_eq!(resp.payload["usage"]["cache_read_tokens"], 100);
            assert_eq!(resp.payload["usage"]["output_tokens"], 100);

            // D. /v1beta/models/gemini-2.5-flash:streamGenerateContent (Gemini API Key SSE)
            let evs = run_job(
                "job-gem-stream",
                "gemini-2.5-flash",
                "gemini",
                &gem_up,
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
                true,
                json!({"contents": [{"role": "user", "parts": [{"text": "hi"}]}]}),
            )
            .await;
            let end = evs
                .iter()
                .find(|e| e.msg_type == "stream_end")
                .unwrap_or_else(|| panic!("expected stream_end for codex, got: {evs:?}"));
            assert_eq!(end.payload["usage_known"], true);
            assert_eq!(end.payload["usage"]["input_tokens"], 200);
            assert_eq!(end.payload["usage"]["cache_read_tokens"], 20);
            assert_eq!(end.payload["usage"]["output_tokens"], 50);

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
}

#[test]
fn sale_route_hardening_guards_pool_refusal_null_gen_cfg_and_chat_stream_usage() {
    use crate::connection_pool::PoolCandidate;
    use asale_client_core::{pool::UpstreamErrorKind, protocol::HttpRequestPayload};
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use serde_json::Value;
    use std::{collections::HashSet, sync::Arc};

    crate::testenv::with_temp_data_dir("sale-route-hardening", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = Arc::new(App::open_for_mode(true).await.unwrap());
            let now = crate::state::now();
            let connections_json = json!([
                {
                    "id": "chat-conn",
                    "label": "OpenAI Chat",
                    "base": "http://127.0.0.1:1/v1",
                    "protocol": "chat_completions",
                    "models": ["gpt-4o-mini"],
                    "key": "sk-chat",
                    "enabled": true
                },
                {
                    "id": "gem-api-conn",
                    "label": "Gemini Key",
                    "base": "http://127.0.0.1:1/v1beta",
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
            };
            crate::keychain::set("node.binding", &serde_json::to_string(&binding).unwrap()).unwrap();
            *app.binding.write().await = Some(binding);

            let api_conn = json!([{
                "id": "openai-api-1",
                "label": "OpenAI API",
                "base": format!("http://{addr}/v1/"),
                "protocol": "chat_completions",
                "models": ["gpt-4o-mini"],
                "key": "sk-test",
                "enabled": true
            }]);
            crate::keychain::set("node.model_connections", &api_conn.to_string()).unwrap();
            let conns = crate::connections::saved().unwrap();
            let model_id = conns[0].model_id(0);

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
                            json!({"model": "gpt-4o-mini", "messages": [{"role": "user", "content": "local hi"}]})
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
                            _ => Json(json!({
                                "pending_nanos": 2_500_000_i64,
                                "invoices": [],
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
            assert_eq!(body1["has_payout_method"], false);
            assert_eq!(body1["invoices"][0]["settlement_nanos"], 1_000_000_i64);

            // 2. When legacy gateway omits withdrawable_nanos & currency, propagate fallbacks.
            let resp2 = router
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
