use crate::{
    state::App,
};
use serde_json::json;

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
            assert!(agy_cmd.contains("--model 'gemini-api://modelcat/models/gemini-2.5-pro'"));
            assert!(!agy_cmd.contains("--model 'my/"));
            assert!(agy_plan["settings_json"]
                .as_str()
                .unwrap()
                .contains(r#""model":"gemini-api://modelcat/models/gemini-2.5-pro""#));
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
                let launcher_js = include_str!("../../web/launcher.js");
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
