use super::responses_bridge::{
    translate_chat_response_to_responses, translate_chat_sse_stream,
    translate_responses_request_to_chat, UsageMetrics,
};
use super::*;
use axum::body::to_bytes;
use axum::http::Request;
use std::sync::Mutex;
use tower::ServiceExt;

fn parse_sse_events(raw: &[u8]) -> Vec<(String, Value)> {
    let text = String::from_utf8_lossy(raw);
    let mut out = Vec::new();
    let mut current_event = String::new();
    for line in text.lines() {
        if let Some(ev) = line.strip_prefix("event:") {
            current_event = ev.trim().to_owned();
        } else if let Some(data) = line.strip_prefix("data:") {
            if let Ok(val) = serde_json::from_str::<Value>(data.trim()) {
                out.push((current_event.clone(), val));
            }
        }
    }
    out
}

#[test]
fn request_translation_handles_instructions_multiturn_tools_and_strips_responses_only_fields() {
    let req = json!({
        "model": "glm-4.7",
        "instructions": "Be concise and accurate.",
        "input": [
            {"type": "message", "role": "developer", "content": [{"type": "input_text", "text": "Follow workspace rules."}]},
            {"type": "message", "role": "user", "content": [
                {"type": "input_text", "text": "Inspect this screenshot"},
                {"type": "input_image", "image_url": "data:image/png;base64,AAAA", "detail": "high"}
            ]},
            {"type": "reasoning", "id": "rs_1", "summary": [{"type": "summary_text", "text": "internal thinking"}]},
            {"type": "item_reference", "id": "item_ref_1"},
            {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "Let me check files."}]},
            {"type": "function_call", "call_id": "call_1", "name": "read_file", "arguments": "{\"path\":\"Cargo.toml\"}"},
            {"type": "function_call", "call_id": "call_2", "name": "list_dir", "arguments": {"path": "src"}},
            {"type": "function_call_output", "call_id": "call_1", "output": "name = \"modelcat\""},
            {"type": "function_call_output", "call_id": "call_2", "output": [{"type": "input_text", "text": "main.rs\nlib.rs"}]}
        ],
        "tools": [
            {"type": "function", "name": "read_file", "description": "Read a file", "parameters": {"type": "object", "properties": {"path": {"type": "string"}}}, "strict": true},
            {"type": "function", "function": {"name": "list_dir", "description": "List directory", "parameters": {"type": "object"}}},
            {"type": "web_search"},
            {"type": "file_search"},
            {"type": "code_interpreter"},
            {"type": "computer_use_preview"}
        ],
        "tool_choice": {"type": "function", "name": "read_file"},
        "max_output_tokens": 2048,
        "temperature": 0.2,
        "top_p": 0.9,
        "stop": ["DONE"],
        "seed": 42,
        "parallel_tool_calls": true,
        "stream": true,
        "reasoning": {"effort": "high"},
        "include": ["reasoning.encrypted_content"],
        "store": false,
        "previous_response_id": "resp_prev",
        "text": {"format": {"type": "text"}},
        "truncation": "auto",
        "metadata": {"trace": "abc"}
    });

    let (bytes, is_stream) =
        translate_responses_request_to_chat(&serde_json::to_vec(&req).unwrap(), "upstream-glm")
            .unwrap();
    assert!(is_stream);

    let out: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(out["model"], "upstream-glm");
    assert_eq!(out["stream"], true);
    assert_eq!(out["stream_options"]["include_usage"], true);
    assert_eq!(out["max_tokens"], 2048);
    assert_eq!(out["temperature"], 0.2);
    assert_eq!(out["top_p"], 0.9);
    assert_eq!(out["stop"], json!(["DONE"]));
    assert_eq!(out["seed"], 42);
    assert_eq!(out["parallel_tool_calls"], true);

    for stripped in [
        "reasoning", "include", "store", "previous_response_id", "text",
        "truncation", "metadata", "instructions", "input", "max_output_tokens",
    ] {
        assert!(out.get(stripped).is_none(), "{stripped} must be stripped");
    }

    let msgs = out["messages"].as_array().unwrap();
    assert_eq!(msgs.len(), 6);
    assert_eq!(msgs[0], json!({"role": "system", "content": "Be concise and accurate."}));
    assert_eq!(msgs[1], json!({"role": "system", "content": "Follow workspace rules."}));
    assert_eq!(msgs[2]["role"], "user");
    assert_eq!(
        msgs[2]["content"],
        json!([
            {"type": "text", "text": "Inspect this screenshot"},
            {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA", "detail": "high"}}
        ])
    );
    assert_eq!(msgs[3]["role"], "assistant");
    assert_eq!(msgs[3]["content"], "Let me check files.");
    let tool_calls = msgs[3]["tool_calls"].as_array().unwrap();
    assert_eq!(tool_calls.len(), 2);
    assert_eq!(tool_calls[0]["id"], "call_1");
    assert_eq!(tool_calls[0]["function"]["name"], "read_file");
    assert_eq!(tool_calls[0]["function"]["arguments"], "{\"path\":\"Cargo.toml\"}");
    assert_eq!(tool_calls[1]["id"], "call_2");
    assert_eq!(tool_calls[1]["function"]["name"], "list_dir");
    assert_eq!(tool_calls[1]["function"]["arguments"], "{\"path\":\"src\"}");
    assert_eq!(msgs[4], json!({"role": "tool", "tool_call_id": "call_1", "content": "name = \"modelcat\""}));
    assert_eq!(msgs[5], json!({"role": "tool", "tool_call_id": "call_2", "content": "main.rs\nlib.rs"}));

    let tools = out["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 2);
    assert_eq!(tools[0]["function"]["name"], "read_file");
    assert_eq!(tools[0]["function"]["strict"], true);
    assert_eq!(tools[1]["function"]["name"], "list_dir");
    assert_eq!(out["tool_choice"], json!({"type": "function", "function": {"name": "read_file"}}));
}

#[test]
fn non_streaming_chat_response_translates_text_reasoning_tool_calls_and_usage() {
    let chat = json!({
        "id": "chatcmpl-xyz123",
        "object": "chat.completion",
        "created": 1730000000,
        "model": "upstream-glm",
        "choices": [{
            "index": 0,
            "message": {
                "role": "assistant",
                "reasoning_content": "Need to run tests first.",
                "content": "Running cargo test now.",
                "tool_calls": [{
                    "id": "call_test_1",
                    "type": "function",
                    "function": {"name": "shell", "arguments": "{\"cmd\":\"cargo test\"}"}
                }]
            },
            "finish_reason": "tool_calls"
        }],
        "usage": {"prompt_tokens": 120, "completion_tokens": 45, "total_tokens": 165}
    });

    let (bytes, usage) =
        translate_chat_response_to_responses(&serde_json::to_vec(&chat).unwrap(), "glm-4.7")
            .unwrap();
    assert_eq!(usage, Some(UsageMetrics { input_tokens: 120, output_tokens: 45, total_tokens: 165 }));

    let resp: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(resp["id"], "resp_xyz123");
    assert_eq!(resp["object"], "response");
    assert_eq!(resp["status"], "completed");
    assert_eq!(resp["model"], "glm-4.7");
    assert_eq!(resp["usage"], json!({"input_tokens": 120, "output_tokens": 45, "total_tokens": 165}));

    let output = resp["output"].as_array().unwrap();
    assert_eq!(output.len(), 3);
    assert_eq!(output[0]["type"], "reasoning");
    assert_eq!(output[0]["summary"][0]["text"], "Need to run tests first.");
    assert_eq!(output[1]["type"], "message");
    assert_eq!(output[1]["content"][0]["text"], "Running cargo test now.");
    assert_eq!(output[2]["type"], "function_call");
    assert_eq!(output[2]["call_id"], "call_test_1");
    assert_eq!(output[2]["name"], "shell");
    assert_eq!(output[2]["arguments"], "{\"cmd\":\"cargo test\"}");

    let truncated = json!({
        "id": "chatcmpl-trunc",
        "choices": [{"index": 0, "message": {"role": "assistant", "content": "partial"}, "finish_reason": "length"}]
    });
    let (trunc_bytes, _) =
        translate_chat_response_to_responses(&serde_json::to_vec(&truncated).unwrap(), "glm-4.7")
            .unwrap();
    let trunc_resp: Value = serde_json::from_slice(&trunc_bytes).unwrap();
    assert_eq!(trunc_resp["status"], "incomplete");
    assert_eq!(trunc_resp["incomplete_details"]["reason"], "max_output_tokens");
}

#[tokio::test]
async fn streaming_sse_translation_handles_utf8_splits_reasoning_text_and_tool_calls() {
    let sse_wire = concat!(
        "data: {\"id\":\"chatcmpl-stream1\",\"created\":1730000100,\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"\",\"reasoning_content\":\"思考\"}}]}\n\n",
        "data: {\"id\":\"chatcmpl-stream1\",\"choices\":[{\"index\":0,\"delta\":{\"reasoning_content\":\"完成\"}}]}\n\n",
        "data: {\"id\":\"chatcmpl-stream1\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"你好\"}}]}\n\n",
        "data: {\"id\":\"chatcmpl-stream1\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"世界\"}}]}\n\n",
        "data: {\"id\":\"chatcmpl-stream1\",\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_a\",\"type\":\"function\",\"function\":{\"name\":\"shell\",\"arguments\":\"{\\\"cmd\\\":\"}}]}}]}\n\n",
        "data: {\"id\":\"chatcmpl-stream1\",\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"\\\"ls\\\"}\"}}]}}]}\n\n",
        "data: {\"id\":\"chatcmpl-stream1\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"tool_calls\"}],\"usage\":{\"prompt_tokens\":88,\"completion_tokens\":33,\"total_tokens\":121}}\n\n",
        "data: [DONE]\n\n"
    );

    let chunks: Vec<std::result::Result<Bytes, std::io::Error>> = sse_wire
        .as_bytes()
        .chunks(7)
        .map(|slice| Ok(Bytes::copy_from_slice(slice)))
        .collect();
    let body = translate_chat_sse_stream(futures_util::stream::iter(chunks), "glm-4.7".into());
    let collected = to_bytes(body, 1 << 20).await.unwrap();
    let events = parse_sse_events(&collected);

    let names: Vec<&str> = events.iter().map(|(e, _)| e.as_str()).collect();
    assert_eq!(
        names,
        vec![
            "response.created",
            "response.in_progress",
            "response.output_item.added",
            "response.reasoning_summary_part.added",
            "response.reasoning_summary_text.delta",
            "response.reasoning_summary_text.delta",
            "response.reasoning_summary_text.done",
            "response.reasoning_summary_part.done",
            "response.output_item.done",
            "response.output_item.added",
            "response.content_part.added",
            "response.output_text.delta",
            "response.output_text.delta",
            "response.output_text.done",
            "response.content_part.done",
            "response.output_item.done",
            "response.output_item.added",
            "response.function_call_arguments.delta",
            "response.function_call_arguments.delta",
            "response.function_call_arguments.done",
            "response.output_item.done",
            "response.completed",
        ]
    );

    for (idx, (_, payload)) in events.iter().enumerate() {
        assert_eq!(payload["sequence_number"].as_u64(), Some(idx as u64));
    }
    let final_resp = &events.last().unwrap().1["response"];
    assert_eq!(final_resp["id"], "resp_stream1");
    assert_eq!(final_resp["status"], "completed");
    assert_eq!(final_resp["model"], "glm-4.7");
    assert_eq!(final_resp["usage"], json!({"input_tokens": 88, "output_tokens": 33, "total_tokens": 121}));
    let output = final_resp["output"].as_array().unwrap();
    assert_eq!(output.len(), 3);
    assert_eq!(output[0]["summary"][0]["text"], "思考完成");
    assert_eq!(output[1]["content"][0]["text"], "你好世界");
    assert_eq!(output[2]["call_id"], "call_a");
    assert_eq!(output[2]["name"], "shell");
    assert_eq!(output[2]["arguments"], "{\"cmd\":\"ls\"}");
}

#[test]
fn local_router_bridges_chat_completions_prefers_native_responses_and_supports_codex_launcher() {
    crate::testenv::with_temp_data_dir("responses-bridge-e2e", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let hits: Arc<Mutex<Vec<(String, String, Value)>>> = Arc::new(Mutex::new(Vec::new()));

                let chat_hits = Arc::clone(&hits);
                let chat_app = Router::new().route(
                    "/v1/chat/completions",
                    post(move |Json(body): Json<Value>| {
                        let chat_hits = Arc::clone(&chat_hits);
                        async move {
                            chat_hits.lock().unwrap().push(("chat".into(), "/v1/chat/completions".into(), body.clone()));
                            if body["messages"].as_array().and_then(|a| a.last()).and_then(|m| m["content"].as_str()) == Some("trigger-400") {
                                return (StatusCode::BAD_REQUEST, Json(json!({"error": {"message": "bad upstream prompt"}}))).into_response();
                            }
                            if body["stream"] == true {
                                let sse = concat!(
                                    "data: {\"id\":\"chatcmpl-e2e-s\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"hello from chat\"}}]}\n\n",
                                    "data: {\"id\":\"chatcmpl-e2e-s\",\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_e2e\",\"type\":\"function\",\"function\":{\"name\":\"ping\",\"arguments\":\"{\\\"ok\\\":true}\"}}]}}]}\n\n",
                                    "data: {\"id\":\"chatcmpl-e2e-s\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"tool_calls\"}],\"usage\":{\"prompt_tokens\":40,\"completion_tokens\":12,\"total_tokens\":52}}\n\n",
                                    "data: [DONE]\n\n"
                                );
                                return (StatusCode::OK, [("content-type", "text/event-stream")], sse).into_response();
                            }
                            Json(json!({
                                "id": "chatcmpl-e2e-ns",
                                "object": "chat.completion",
                                "choices": [{"index": 0, "message": {"role": "assistant", "content": "bridged ok"}, "finish_reason": "stop"}],
                                "usage": {"prompt_tokens": 15, "completion_tokens": 5, "total_tokens": 20}
                            }))
                            .into_response()
                        }
                    }),
                );
                let chat_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let chat_addr = chat_listener.local_addr().unwrap();
                let chat_srv = tokio::spawn(async move { axum::serve(chat_listener, chat_app).await.unwrap() });

                let resp_hits = Arc::clone(&hits);
                let resp_app = Router::new().route(
                    "/v1/responses",
                    post(move |Json(body): Json<Value>| {
                        let resp_hits = Arc::clone(&resp_hits);
                        async move {
                            resp_hits.lock().unwrap().push(("native_responses".into(), "/v1/responses".into(), body.clone()));
                            Json(json!({
                                "id": "resp_native_1",
                                "object": "response",
                                "status": "completed",
                                "model": body["model"],
                                "output": [{"id": "msg_native", "type": "message", "role": "assistant", "status": "completed", "content": [{"type": "output_text", "text": "native ok", "annotations": []}]}],
                                "usage": {"input_tokens": 10, "output_tokens": 4, "total_tokens": 14}
                            }))
                        }
                    }),
                );
                let resp_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let resp_addr = resp_listener.local_addr().unwrap();
                let resp_srv = tokio::spawn(async move { axum::serve(resp_listener, resp_app).await.unwrap() });

                let app = App::open_for_mode(false).await.unwrap();
                let chat_conn: Connection = serde_json::from_value(json!({
                    "id": "conn-agent-plan", "label": "Agent plan",
                    "base": format!("http://{chat_addr}/v1/"), "protocol": "chat_completions",
                    "models": ["glm-4.7", "shared-model"], "key": "sk-agent-plan", "enabled": true
                })).unwrap();
                let native_conn: Connection = serde_json::from_value(json!({
                    "id": "conn-native-resp", "label": "Native OpenAI",
                    "base": format!("http://{resp_addr}/v1/"), "protocol": "responses",
                    "models": ["shared-model"], "key": "sk-native", "enabled": true
                })).unwrap();
                let cat_conn: Connection = serde_json::from_value(json!({
                    "id": "conn-cat-chat", "label": "CAT Bridge",
                    "base": format!("http://{chat_addr}"), "protocol": "cat_platform",
                    "cat_key_mode": "override", "key": "", "models": [], "enabled": true,
                    "cat_models": [{
                        "route_id": "self_free:my/cat-chat-only:chat_completions",
                        "model": "cat-chat-only", "invoke_model": "my/cat-chat-only",
                        "wire": "chat_completions", "source": "self_free", "online": true, "available": true
                    }]
                })).unwrap();
                keychain::set(&cat_platform_key_ref("conn-cat-chat"), "sk-cat-test").unwrap();
                persist(&[chat_conn.clone(), native_conn.clone(), cat_conn.clone()]).unwrap();

                let router = crate::control::router(Arc::clone(&app));
                let post_resp = |path: &str, body: Value| {
                    let (r, tok, p) = (router.clone(), app.api_token.clone(), path.to_owned());
                    async move {
                        r.oneshot(
                            Request::post(&p)
                                .header("authorization", format!("Bearer {tok}"))
                                .header("content-type", "application/json")
                                .body(Body::from(body.to_string()))
                                .unwrap(),
                        )
                        .await
                        .unwrap()
                    }
                };

                // 1. Unscoped `/v1/responses` streaming -> bridged to ChatCompletions
                let r_stream = post_resp("/v1/responses", json!({
                    "model": "glm-4.7", "instructions": "You are Codex.", "input": "Say hi",
                    "tools": [{"type": "function", "name": "ping", "parameters": {"type": "object"}}], "stream": true
                })).await;
                assert_eq!(r_stream.status(), StatusCode::OK);
                assert_eq!(r_stream.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()), Some("text/event-stream"));
                let sse_events = parse_sse_events(&to_bytes(r_stream.into_body(), 1 << 20).await.unwrap());
                let completed = &sse_events.last().unwrap().1;
                assert_eq!(completed["type"], "response.completed");
                assert_eq!(completed["response"]["output"][0]["content"][0]["text"], "hello from chat");
                assert_eq!(completed["response"]["output"][1]["name"], "ping");
                assert_eq!(completed["response"]["usage"]["input_tokens"], 40);

                // 2. `/r/auto/v1/responses` for ChatCompletions-only model -> bridged!
                let r_auto = post_resp("/r/auto/v1/responses", json!({"model": "glm-4.7", "input": "ping", "stream": false})).await;
                assert_eq!(r_auto.status(), StatusCode::OK);
                let auto_val: Value = serde_json::from_slice(&to_bytes(r_auto.into_body(), 1 << 20).await.unwrap()).unwrap();
                assert_eq!(auto_val["output"][0]["content"][0]["text"], "bridged ok");

                // 3. Shared model on `/v1/responses` and `/r/auto/v1/responses` -> NATIVE Responses wins!
                hits.lock().unwrap().clear();
                for path in ["/v1/responses", "/r/auto/v1/responses"] {
                    let r_nat = post_resp(path, json!({"model": "shared-model", "input": "hi", "stream": false})).await;
                    assert_eq!(r_nat.status(), StatusCode::OK);
                    let val: Value = serde_json::from_slice(&to_bytes(r_nat.into_body(), 1 << 20).await.unwrap()).unwrap();
                    assert_eq!(val["output"][0]["content"][0]["text"], "native ok");
                }
                assert!(hits.lock().unwrap().iter().all(|(kind, _, _)| kind == "native_responses"));

                // 4. `/r/pin/agent-plan/v1/responses` pins explicitly to ChatCompletions -> bridged!
                hits.lock().unwrap().clear();
                let r_pin = post_resp("/r/pin/agent-plan/v1/responses", json!({"model": "shared-model", "input": "pinned", "stream": false})).await;
                assert_eq!(r_pin.status(), StatusCode::OK);
                let pin_val: Value = serde_json::from_slice(&to_bytes(r_pin.into_body(), 1 << 20).await.unwrap()).unwrap();
                assert_eq!(pin_val["output"][0]["content"][0]["text"], "bridged ok");
                assert_eq!(hits.lock().unwrap()[0].0, "chat");

                // 5. `/r/my/v1/responses` for CAT self_free `chat_completions` -> bridged!
                hits.lock().unwrap().clear();
                let r_my = post_resp("/r/my/v1/responses", json!({"model": "cat-chat-only", "input": "from my", "stream": false})).await;
                assert_eq!(r_my.status(), StatusCode::OK);
                let my_val: Value = serde_json::from_slice(&to_bytes(r_my.into_body(), 1 << 20).await.unwrap()).unwrap();
                assert_eq!(my_val["output"][0]["content"][0]["text"], "bridged ok");
                assert_eq!(hits.lock().unwrap()[0].2["model"], "my/cat-chat-only");

                // 6. Upstream HTTP 400 passes through verbatim without panic!
                let r_err = post_resp("/v1/responses", json!({"model": "glm-4.7", "input": "trigger-400", "stream": true})).await;
                assert_eq!(r_err.status(), StatusCode::BAD_REQUEST);
                let err_val: Value = serde_json::from_slice(&to_bytes(r_err.into_body(), 1 << 20).await.unwrap()).unwrap();
                assert_eq!(err_val["error"]["message"], "bad upstream prompt");

                // 7. `/v1/models` and `/api/launcher/codex/preview` support ChatCompletions models!
                let models_resp = router
                    .clone()
                    .oneshot(Request::get("/v1/models").header("authorization", format!("Bearer {}", app.api_token)).body(Body::empty()).unwrap())
                    .await
                    .unwrap();
                assert_eq!(models_resp.status(), StatusCode::OK);
                let models_json: Value = serde_json::from_slice(&to_bytes(models_resp.into_body(), 1 << 20).await.unwrap()).unwrap();
                assert!(models_json["data"].as_array().unwrap().iter().any(|m| m["id"] == "glm-4.7"));

                let project_dir = app.data_dir_path().join("codex-proj");
                std::fs::create_dir_all(&project_dir).unwrap();
                let legacy_chat_id = chat_conn.model_id(0);
                for (model_arg, cross_pool, expected_base, expected_model) in [
                    (Some("glm-4.7"), true, "http://127.0.0.1:19701/r/auto", Some("glm-4.7")),
                    (Some("pin/agent-plan/glm-4.7"), true, "http://127.0.0.1:19701/r/pin/agent-plan", Some("glm-4.7")),
                    (Some(legacy_chat_id.as_str()), false, "http://127.0.0.1:19701/r/pin/agent-plan", Some("glm-4.7")),
                    (Some("my/cat-chat-only"), true, "http://127.0.0.1:19701/r/my", Some("cat-chat-only")),
                ] {
                    let preview_resp = router
                        .clone()
                        .oneshot(
                            Request::post("/api/launcher/codex/preview")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("host", "127.0.0.1:19701")
                                .header("content-type", "application/json")
                                .body(Body::from(json!({"project_dir": project_dir.display().to_string(), "model": model_arg, "cross_pool_auto": cross_pool}).to_string()))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(preview_resp.status(), StatusCode::OK);
                    let plan: crate::agy_launcher::AgyLaunchPlan = serde_json::from_slice(&to_bytes(preview_resp.into_body(), 1 << 20).await.unwrap()).unwrap();
                    assert_eq!(plan.base_url, expected_base);
                    assert!(plan.shell_command.contains("wire_api=\"responses\""));
                    if let Some(m) = expected_model {
                        assert!(plan.shell_command.contains(&format!("-m '{m}'")));
                    }
                }

                tokio::time::sleep(Duration::from_millis(40)).await;
                let records = app.records.lock().unwrap();
                assert!(
                    records.iter().any(|r| r.model == "glm-4.7" && r.input_tokens == 40 && r.output_tokens == 12),
                    "bridged streaming usage must be recorded in request history"
                );

                chat_srv.abort();
                resp_srv.abort();
            });
    });
}
