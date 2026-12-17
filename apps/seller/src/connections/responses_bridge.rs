use super::forward::failure;
use anyhow::{anyhow, bail, Context, Result};
use axum::{
    body::{Body, Bytes},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use futures_util::{Stream, StreamExt};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashSet};
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use uuid::Uuid;

const MAX_BUFFERED_RESPONSE_BYTES: usize = 64 << 20;
const MAX_SSE_LINE_BUFFER_BYTES: usize = 16 << 20;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct UsageMetrics {
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub total_tokens: i64,
}

#[derive(Clone, Debug)]
pub(crate) struct BridgeTranslation {
    pub body: Vec<u8>,
    pub is_stream: bool,
    pub custom_tool_names: HashSet<String>,
}

pub(crate) fn strip_stream_options(body: &[u8]) -> Option<Vec<u8>> {
    let mut val: Value = serde_json::from_slice(body).ok()?;
    let obj = val.as_object_mut()?;
    obj.remove("stream_options")?;
    serde_json::to_vec(&val).ok()
}

pub(crate) fn is_stream_options_error(body: &[u8]) -> bool {
    String::from_utf8_lossy(body)
        .to_ascii_lowercase()
        .contains("stream_options")
}

fn fresh_id(prefix: &str) -> String {
    format!("{prefix}_{}", Uuid::new_v4().simple())
}

fn is_image_content_part(map: &Map<String, Value>) -> bool {
    if matches!(
        map.get("type").and_then(Value::as_str),
        Some("input_image" | "image_url")
    ) {
        return true;
    }
    if let Some(img) = map.get("image_url") {
        let url = img.as_str().or_else(|| img.get("url").and_then(Value::as_str));
        if url.is_some_and(|u| u.starts_with("data:")) {
            return true;
        }
    }
    false
}

fn value_to_string(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Object(map)) if is_image_content_part(map) => "[image omitted]".to_owned(),
        Some(Value::Array(parts)) => parts
            .iter()
            .filter_map(|part| match part {
                Value::String(s) => Some(s.clone()),
                Value::Object(map) => {
                    if is_image_content_part(map) {
                        return Some("[image omitted]".to_owned());
                    }
                    map.get("text")
                        .or_else(|| map.get("output_text"))
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                        .or_else(|| serde_json::to_string(part).ok())
                }
                other => serde_json::to_string(other).ok(),
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Some(other) => serde_json::to_string(other).unwrap_or_default(),
    }
}

fn raw_arguments_to_string(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(other) => serde_json::to_string(other).unwrap_or_default(),
    }
}

fn arguments_to_string(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => "{}".to_owned(),
        Some(Value::String(s)) if s.trim().is_empty() => "{}".to_owned(),
        Some(Value::String(s)) => s.clone(),
        Some(other) => serde_json::to_string(other).unwrap_or_else(|_| "{}".to_owned()),
    }
}

fn custom_tool_input_to_arguments(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => json!({"input": ""}).to_string(),
        Some(Value::String(s)) => {
            if serde_json::from_str::<Value>(s).is_ok_and(|v| v.is_object()) {
                s.clone()
            } else {
                json!({"input": s}).to_string()
            }
        }
        Some(v @ Value::Object(_)) => serde_json::to_string(v).unwrap_or_else(|_| "{}".to_owned()),
        Some(other) => {
            let s = serde_json::to_string(other).unwrap_or_default();
            json!({"input": s}).to_string()
        }
    }
}

fn unwrap_custom_tool_input(raw_args: &str) -> String {
    if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(raw_args) {
        if let Some(Value::String(input)) = map.get("input") {
            return input.clone();
        }
    }
    raw_args.to_owned()
}

fn extract_inline_error(val: &Value) -> Option<Value> {
    let err = val.get("error").filter(|v| !v.is_null())?;
    let (code, message) = match err {
        Value::Object(map) => {
            let code = map
                .get("code")
                .or_else(|| map.get("type"))
                .and_then(|v| {
                    v.as_str()
                        .map(str::to_owned)
                        .or_else(|| v.as_i64().map(|n| n.to_string()))
                })
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "server_error".to_owned());
            let message = map
                .get("message")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| {
                    serde_json::to_string(err).unwrap_or_else(|_| "Upstream error".to_owned())
                });
            (code, message)
        }
        Value::String(s) => ("server_error".to_owned(), s.clone()),
        other => (
            "server_error".to_owned(),
            serde_json::to_string(other).unwrap_or_else(|_| "Upstream error".to_owned()),
        ),
    };
    Some(json!({"code": code, "message": message}))
}

fn extract_reasoning_str(obj: &Value) -> &str {
    obj.get("reasoning_content")
        .or_else(|| obj.get("reasoning"))
        .and_then(Value::as_str)
        .unwrap_or("")
}

fn translate_message_content(content: Option<&Value>) -> Value {
    match content {
        None | Some(Value::Null) => Value::String(String::new()),
        Some(Value::String(s)) => Value::String(s.clone()),
        Some(Value::Array(parts)) => {
            let (mut text_only, mut texts, mut mapped) = (true, Vec::new(), Vec::with_capacity(parts.len()));
            for part in parts {
                let mut push_text = |t: &str| {
                    texts.push(t.to_owned());
                    mapped.push(json!({"type": "text", "text": t}));
                };
                match part {
                    Value::String(s) => push_text(s),
                    Value::Object(obj) => match obj.get("type").and_then(Value::as_str).unwrap_or("") {
                        "refusal" => {
                            if let Some(t) = obj.get("refusal").and_then(Value::as_str) { push_text(t); }
                        }
                        "input_image" | "image_url" => {
                            let url = obj
                                .get("image_url")
                                .and_then(|v| v.as_str().or_else(|| v.get("url").and_then(Value::as_str)))
                                .or_else(|| obj.get("url").and_then(Value::as_str))
                                .or_else(|| obj.get("file_data").and_then(Value::as_str));
                            if let Some(url) = url.filter(|u| !u.is_empty()) {
                                text_only = false;
                                let mut img = Map::new();
                                img.insert("url".into(), Value::String(url.to_owned()));
                                let detail = obj.get("detail").and_then(Value::as_str).or_else(|| {
                                    obj.get("image_url").and_then(|v| v.get("detail")).and_then(Value::as_str)
                                });
                                if let Some(d) = detail.filter(|d| !d.is_empty()) {
                                    img.insert("detail".into(), Value::String(d.to_owned()));
                                }
                                mapped.push(json!({"type": "image_url", "image_url": Value::Object(img)}));
                            }
                        }
                        _ => {
                            if let Some(t) = obj.get("text").and_then(Value::as_str) { push_text(t); }
                        }
                    },
                    _ => {}
                }
            }
            if text_only { Value::String(texts.join("\n")) } else { Value::Array(mapped) }
        }
        Some(other) => Value::String(serde_json::to_string(other).unwrap_or_default()),
    }
}

fn push_assistant_tool_call(messages: &mut Vec<Value>, tool_call: Value) {
    if let Some(last) = messages.last_mut() {
        if last.get("role").and_then(Value::as_str) == Some("assistant") {
            if let Some(obj) = last.as_object_mut() {
                if let Some(Value::Array(list)) = obj.get_mut("tool_calls") {
                    list.push(tool_call);
                } else {
                    obj.insert("tool_calls".into(), Value::Array(vec![tool_call]));
                }
                return;
            }
        }
    }
    messages.push(json!({"role": "assistant", "content": Value::Null, "tool_calls": [tool_call]}));
}

fn translate_tool(tool: &Value, custom_tool_names: &mut HashSet<String>) -> Option<Value> {
    let obj = tool.as_object()?;
    match obj.get("type").and_then(Value::as_str)? {
        "function" => {
            if obj.get("function").is_some_and(Value::is_object) {
                return Some(tool.clone());
            }
            let name = obj.get("name").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())?;
            let mut func = Map::new();
            func.insert("name".into(), Value::String(name.to_owned()));
            for k in ["description", "parameters"] {
                if let Some(v) = obj.get(k).filter(|v| !v.is_null()) {
                    func.insert(k.into(), v.clone());
                }
            }
            if let Some(strict) = obj.get("strict").and_then(Value::as_bool) {
                func.insert("strict".into(), Value::Bool(strict));
            }
            Some(json!({"type": "function", "function": Value::Object(func)}))
        }
        "custom" => {
            let name = obj.get("name").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())?;
            custom_tool_names.insert(name.to_owned());
            let mut func = Map::new();
            func.insert("name".into(), Value::String(name.to_owned()));
            if let Some(desc) = obj.get("description").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                func.insert("description".into(), Value::String(desc.to_owned()));
            }
            func.insert(
                "parameters".into(),
                json!({
                    "type": "object",
                    "properties": { "input": { "type": "string" } },
                    "required": ["input"],
                    "additionalProperties": false
                }),
            );
            Some(json!({"type": "function", "function": Value::Object(func)}))
        }
        _ => None,
    }
}

fn translate_tool_choice(choice: &Value) -> Option<Value> {
    match choice {
        Value::String(s) if matches!(s.as_str(), "auto" | "none" | "required") => Some(Value::String(s.clone())),
        Value::Object(obj)
            if matches!(
                obj.get("type").and_then(Value::as_str),
                Some("function" | "custom")
            ) =>
        {
            if obj.get("function").is_some_and(Value::is_object) {
                return Some(choice.clone());
            }
            let name = obj.get("name").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())?;
            Some(json!({"type": "function", "function": {"name": name}}))
        }
        _ => None,
    }
}

/// Translate an OpenAI Responses API (`/v1/responses`) JSON request into an OpenAI
/// Chat Completions API (`/v1/chat/completions`) JSON request.
pub(crate) fn translate_responses_request_to_chat(body: &[u8], upstream_model: &str) -> Result<BridgeTranslation> {
    let parsed: Value = serde_json::from_slice(body).context("请求体不是有效的 JSON")?;
    let req = parsed.as_object().ok_or_else(|| anyhow!("请求体必须是 JSON 对象"))?;

    let mut messages: Vec<Value> = Vec::new();
    if let Some(inst) = req.get("instructions").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
        messages.push(json!({"role": "system", "content": inst}));
    }

    match req.get("input") {
        Some(Value::String(text)) => messages.push(json!({"role": "user", "content": text})),
        Some(Value::Array(items)) => {
            for item in items {
                let Some(obj) = item.as_object() else {
                    if let Some(text) = item.as_str() {
                        messages.push(json!({"role": "user", "content": text}));
                    }
                    continue;
                };
                match obj.get("type").and_then(Value::as_str) {
                    Some("reasoning" | "item_reference") => continue,
                    Some(kind @ ("function_call" | "custom_tool_call")) => {
                        let call_id = obj
                            .get("call_id")
                            .or_else(|| obj.get("id"))
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                            .map(str::to_owned)
                            .unwrap_or_else(|| fresh_id("call"));
                        let name = obj.get("name").and_then(Value::as_str).unwrap_or_default();
                        let args_str = if kind == "custom_tool_call" {
                            custom_tool_input_to_arguments(obj.get("input"))
                        } else {
                            arguments_to_string(obj.get("arguments"))
                        };
                        push_assistant_tool_call(
                            &mut messages,
                            json!({"id": call_id, "type": "function", "function": {"name": name, "arguments": args_str}}),
                        );
                    }
                    Some("function_call_output" | "custom_tool_call_output") => {
                        let call_id = obj.get("call_id").or_else(|| obj.get("id")).and_then(Value::as_str).unwrap_or_default();
                        messages.push(json!({"role": "tool", "tool_call_id": call_id, "content": value_to_string(obj.get("output"))}));
                    }
                    Some("message") | None if obj.get("role").is_some() => {
                        let role = match obj.get("role").and_then(Value::as_str).unwrap_or("user") {
                            "developer" | "system" => "system",
                            "assistant" => "assistant",
                            "tool" => "tool",
                            _ => "user",
                        };
                        messages.push(json!({"role": role, "content": translate_message_content(obj.get("content"))}));
                    }
                    _ => {}
                }
            }
        }
        _ => {}
    }

    let is_stream = req.get("stream").and_then(Value::as_bool).unwrap_or(false);
    let mut out = Map::new();
    out.insert("model".into(), Value::String(upstream_model.to_owned()));
    out.insert("messages".into(), Value::Array(messages));
    out.insert("stream".into(), Value::Bool(is_stream));
    if is_stream {
        out.insert("stream_options".into(), json!({"include_usage": true}));
    }

    let mut has_tools = false;
    let mut custom_tool_names = HashSet::new();
    if let Some(raw_tools) = req.get("tools").and_then(Value::as_array) {
        let translated: Vec<Value> = raw_tools
            .iter()
            .filter_map(|t| translate_tool(t, &mut custom_tool_names))
            .collect();
        if !translated.is_empty() {
            has_tools = true;
            out.insert("tools".into(), Value::Array(translated));
        }
    }
    if has_tools {
        if let Some(choice) = req.get("tool_choice").and_then(translate_tool_choice) {
            out.insert("tool_choice".into(), choice);
        }
        if let Some(ptc) = req.get("parallel_tool_calls").and_then(Value::as_bool) {
            out.insert("parallel_tool_calls".into(), Value::Bool(ptc));
        }
    }
    if let Some(max_out) = req.get("max_output_tokens").and_then(Value::as_i64).filter(|&n| n > 0) {
        out.insert("max_tokens".into(), json!(max_out));
    }
    for key in ["temperature", "top_p", "stop", "seed"] {
        if let Some(val) = req.get(key).filter(|v| !v.is_null()) {
            out.insert(key.into(), val.clone());
        }
    }

    Ok(BridgeTranslation {
        body: serde_json::to_vec(&Value::Object(out)).context("序列化转换后的请求失败")?,
        is_stream,
        custom_tool_names,
    })
}

fn derive_response_id(chat_id: Option<&str>) -> String {
    match chat_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) if id.starts_with("resp_") => id.to_owned(),
        Some(id) => format!(
            "resp_{}",
            id.strip_prefix("chatcmpl-").or_else(|| id.strip_prefix("chatcmpl_")).unwrap_or(id)
        ),
        None => fresh_id("resp"),
    }
}

fn extract_usage(val: &Value) -> Option<UsageMetrics> {
    let u = val.get("usage")?.as_object()?;
    let input_tokens = u.get("prompt_tokens").or_else(|| u.get("input_tokens")).and_then(Value::as_i64).unwrap_or(0);
    let output_tokens = u.get("completion_tokens").or_else(|| u.get("output_tokens")).and_then(Value::as_i64).unwrap_or(0);
    let total_tokens = u.get("total_tokens").and_then(Value::as_i64).unwrap_or(input_tokens + output_tokens);
    Some(UsageMetrics { input_tokens, output_tokens, total_tokens })
}

fn usage_to_json(u: &UsageMetrics) -> Value {
    json!({"input_tokens": u.input_tokens, "output_tokens": u.output_tokens, "total_tokens": u.total_tokens})
}

fn extract_assistant_text(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(parts)) => parts
            .iter()
            .filter_map(|p| p.as_str().or_else(|| p.get("text").and_then(Value::as_str)))
            .collect::<Vec<_>>()
            .join(""),
        _ => String::new(),
    }
}

/// Translate a non-streaming Chat Completions JSON response into canonical Responses API JSON.
pub(crate) fn translate_chat_response_to_responses(
    body: &[u8],
    requested_model: &str,
    custom_tool_names: &HashSet<String>,
) -> Result<(Vec<u8>, Option<UsageMetrics>)> {
    let val: Value = serde_json::from_slice(body).context("上游响应不是有效的 JSON")?;
    if !val.is_object() {
        bail!("上游响应必须是 JSON 对象");
    }

    let response_id = derive_response_id(val.get("id").and_then(Value::as_str));
    let created_at = val.get("created").and_then(Value::as_i64).unwrap_or_else(crate::state::now);
    let model = if !requested_model.trim().is_empty() {
        requested_model.trim().to_owned()
    } else {
        val.get("model").and_then(Value::as_str).unwrap_or_default().to_owned()
    };
    let usage_opt = extract_usage(&val);

    if let Some(err) = extract_inline_error(&val) {
        let response = json!({
            "id": response_id, "object": "response", "created_at": created_at, "status": "failed",
            "error": err, "incomplete_details": Value::Null, "model": model,
            "output": [], "usage": usage_to_json(&usage_opt.clone().unwrap_or_default()),
        });
        return Ok((serde_json::to_vec(&response).context("序列化 Responses 响应失败")?, usage_opt));
    }

    let choice = val.get("choices").and_then(Value::as_array).and_then(|arr| arr.first());
    let finish_reason = choice.and_then(|c| c.get("finish_reason")).and_then(Value::as_str).unwrap_or("");
    let (status, incomplete_details) = if finish_reason == "length" {
        ("incomplete", json!({"reason": "max_output_tokens"}))
    } else {
        ("completed", Value::Null)
    };

    let mut output: Vec<Value> = Vec::new();
    if let Some(message) = choice.and_then(|c| c.get("message")) {
        let reasoning = extract_reasoning_str(message);
        if !reasoning.is_empty() {
            output.push(json!({"id": fresh_id("rs"), "type": "reasoning", "status": "completed", "summary": [{"type": "summary_text", "text": reasoning}]}));
        }
        let text = extract_assistant_text(message.get("content"));
        if !text.is_empty() {
            output.push(json!({"id": fresh_id("msg"), "type": "message", "role": "assistant", "status": "completed", "content": [{"type": "output_text", "text": text, "annotations": []}]}));
        }
        if let Some(tool_calls) = message.get("tool_calls").and_then(Value::as_array) {
            for tc in tool_calls {
                let call_id = tc.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_owned).unwrap_or_else(|| fresh_id("call"));
                let func = tc.get("function");
                let name = func.and_then(|f| f.get("name")).and_then(Value::as_str).unwrap_or_default();
                if custom_tool_names.contains(name) {
                    let raw_args = raw_arguments_to_string(func.and_then(|f| f.get("arguments")));
                    let input = unwrap_custom_tool_input(&raw_args);
                    output.push(json!({"id": fresh_id("ctc"), "type": "custom_tool_call", "call_id": call_id, "name": name, "input": input, "status": "completed"}));
                } else {
                    let args = arguments_to_string(func.and_then(|f| f.get("arguments")));
                    output.push(json!({"id": fresh_id("fc"), "type": "function_call", "call_id": call_id, "name": name, "arguments": args, "status": "completed"}));
                }
            }
        }
    }

    let response = json!({
        "id": response_id, "object": "response", "created_at": created_at, "status": status,
        "error": Value::Null, "incomplete_details": incomplete_details, "model": model,
        "output": output, "usage": usage_to_json(&usage_opt.clone().unwrap_or_default()),
    });
    Ok((serde_json::to_vec(&response).context("序列化 Responses 响应失败")?, usage_opt))
}

struct OpenTextItem {
    output_index: usize,
    item_id: String,
    text: String,
}

struct OpenToolCall {
    output_index: usize,
    item_id: String,
    call_id: String,
    name: String,
    arguments: String,
    added_emitted: bool,
}

#[derive(Default)]
struct SseBridgeState {
    response_id: String,
    created_at: i64,
    requested_model: String,
    custom_tool_names: HashSet<String>,
    started: bool,
    finished: bool,
    seq: u64,
    next_output_index: usize,
    reasoning: Option<OpenTextItem>,
    message: Option<OpenTextItem>,
    tool_calls: BTreeMap<usize, OpenToolCall>,
    last_tool_index: Option<usize>,
    completed_output: Vec<(usize, Value)>,
    finish_reason: Option<String>,
    usage: UsageMetrics,
}

impl SseBridgeState {
    fn new(requested_model: String, custom_tool_names: HashSet<String>) -> Self {
        Self {
            response_id: fresh_id("resp"),
            created_at: crate::state::now(),
            requested_model,
            custom_tool_names,
            ..Default::default()
        }
    }

    fn push_event(&mut self, out: &mut Vec<Bytes>, event_type: &str, mut payload: Value) {
        let seq = self.seq;
        self.seq += 1;
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("type".into(), Value::String(event_type.to_owned()));
            obj.insert("sequence_number".into(), json!(seq));
        }
        out.push(Bytes::from(format!("event: {event_type}\ndata: {payload}\n\n")));
    }

    fn response_shell(&self, status: &str, error: Value, incomplete: Value, output: Vec<Value>, usage: Value) -> Value {
        json!({
            "id": self.response_id, "object": "response", "created_at": self.created_at,
            "status": status, "error": error, "incomplete_details": incomplete,
            "model": self.requested_model, "output": output, "usage": usage,
        })
    }

    fn ensure_started(&mut self, out: &mut Vec<Bytes>) {
        if self.started {
            return;
        }
        self.started = true;
        let shell = self.response_shell("in_progress", Value::Null, Value::Null, Vec::new(), Value::Null);
        self.push_event(out, "response.created", json!({"response": shell.clone()}));
        self.push_event(out, "response.in_progress", json!({"response": shell}));
    }

    fn fail(&mut self, out: &mut Vec<Bytes>, error: Value) {
        if self.finished {
            return;
        }
        self.finished = true;
        self.ensure_started(out);
        let output: Vec<Value> = self.completed_output.drain(..).map(|(_, item)| item).collect();
        let failed_resp = self.response_shell("failed", error, Value::Null, output, usage_to_json(&self.usage));
        self.push_event(out, "response.failed", json!({"response": failed_resp}));
    }

    fn close_reasoning(&mut self, out: &mut Vec<Bytes>) {
        let Some(r) = self.reasoning.take() else { return };
        let part = json!({"type": "summary_text", "text": r.text});
        self.push_event(out, "response.reasoning_summary_text.done", json!({"item_id": r.item_id, "output_index": r.output_index, "summary_index": 0, "text": r.text}));
        self.push_event(out, "response.reasoning_summary_part.done", json!({"item_id": r.item_id, "output_index": r.output_index, "summary_index": 0, "part": part.clone()}));
        let item = json!({"id": r.item_id, "type": "reasoning", "status": "completed", "summary": [part]});
        self.push_event(out, "response.output_item.done", json!({"output_index": r.output_index, "item": item.clone()}));
        self.completed_output.push((r.output_index, item));
    }

    fn close_message(&mut self, out: &mut Vec<Bytes>) {
        let Some(m) = self.message.take() else { return };
        let part = json!({"type": "output_text", "text": m.text, "annotations": []});
        self.push_event(out, "response.output_text.done", json!({"item_id": m.item_id, "output_index": m.output_index, "content_index": 0, "text": m.text}));
        self.push_event(out, "response.content_part.done", json!({"item_id": m.item_id, "output_index": m.output_index, "content_index": 0, "part": part.clone()}));
        let item = json!({"id": m.item_id, "type": "message", "role": "assistant", "status": "completed", "content": [part]});
        self.push_event(out, "response.output_item.done", json!({"output_index": m.output_index, "item": item.clone()}));
        self.completed_output.push((m.output_index, item));
    }

    fn handle_reasoning_delta(&mut self, out: &mut Vec<Bytes>, delta: &str) {
        if delta.is_empty() {
            return;
        }
        self.ensure_started(out);
        if self.reasoning.is_none() {
            let output_index = self.next_output_index;
            self.next_output_index += 1;
            let item_id = fresh_id("rs");
            self.push_event(out, "response.output_item.added", json!({"output_index": output_index, "item": {"id": item_id, "type": "reasoning", "status": "in_progress", "summary": []}}));
            self.push_event(out, "response.reasoning_summary_part.added", json!({"item_id": item_id, "output_index": output_index, "summary_index": 0, "part": {"type": "summary_text", "text": ""}}));
            self.reasoning = Some(OpenTextItem { output_index, item_id, text: String::new() });
        }
        let (item_id, output_index) = {
            let r = self.reasoning.as_mut().expect("reasoning opened");
            r.text.push_str(delta);
            (r.item_id.clone(), r.output_index)
        };
        self.push_event(out, "response.reasoning_summary_text.delta", json!({"item_id": item_id, "output_index": output_index, "summary_index": 0, "delta": delta}));
    }

    fn handle_text_delta(&mut self, out: &mut Vec<Bytes>, delta: &str) {
        if delta.is_empty() {
            return;
        }
        self.ensure_started(out);
        self.close_reasoning(out);
        if self.message.is_none() {
            let output_index = self.next_output_index;
            self.next_output_index += 1;
            let item_id = fresh_id("msg");
            self.push_event(out, "response.output_item.added", json!({"output_index": output_index, "item": {"id": item_id, "type": "message", "role": "assistant", "status": "in_progress", "content": []}}));
            self.push_event(out, "response.content_part.added", json!({"item_id": item_id, "output_index": output_index, "content_index": 0, "part": {"type": "output_text", "text": "", "annotations": []}}));
            self.message = Some(OpenTextItem { output_index, item_id, text: String::new() });
        }
        let (item_id, output_index) = {
            let m = self.message.as_mut().expect("message opened");
            m.text.push_str(delta);
            (m.item_id.clone(), m.output_index)
        };
        self.push_event(out, "response.output_text.delta", json!({"item_id": item_id, "output_index": output_index, "content_index": 0, "delta": delta}));
    }

    fn handle_tool_call_delta(&mut self, out: &mut Vec<Bytes>, tc: &Value) {
        self.ensure_started(out);
        self.close_reasoning(out);
        self.close_message(out);

        let id_str = tc.get("id").and_then(Value::as_str).filter(|s| !s.is_empty());
        let tc_index = match tc.get("index").and_then(Value::as_u64) {
            Some(idx) => idx as usize,
            None => match (id_str, self.last_tool_index) {
                (Some(new_id), Some(prev)) if self.tool_calls.get(&prev).is_some_and(|e| e.call_id == new_id) => prev,
                (Some(_), _) => self.tool_calls.keys().next_back().map_or(0, |k| k + 1),
                (None, Some(prev)) => prev,
                (None, None) => 0,
            },
        };
        self.last_tool_index = Some(tc_index);

        let func = tc.get("function");
        let name_delta = func.and_then(|f| f.get("name")).and_then(Value::as_str).unwrap_or("");
        let arg_delta = func.and_then(|f| f.get("arguments")).and_then(Value::as_str).unwrap_or("");

        if !self.tool_calls.contains_key(&tc_index) {
            let output_index = self.next_output_index;
            self.next_output_index += 1;
            let call_id = id_str.map(str::to_owned).unwrap_or_else(|| fresh_id("call"));
            self.tool_calls.insert(tc_index, OpenToolCall {
                output_index, item_id: fresh_id("fc"), call_id, name: String::new(), arguments: String::new(), added_emitted: false,
            });
        }

        let is_custom = {
            let e = self.tool_calls.get_mut(&tc_index).expect("inserted");
            if let Some(cid) = id_str { if !e.added_emitted { e.call_id = cid.to_owned(); } }
            if !name_delta.is_empty() { e.name.push_str(name_delta); }
            self.custom_tool_names.contains(&e.name)
        };
        if is_custom {
            let emit_added = {
                let e = self.tool_calls.get_mut(&tc_index).expect("inserted");
                if !e.added_emitted && !arg_delta.is_empty() {
                    e.added_emitted = true;
                    if e.item_id.starts_with("fc_") {
                        e.item_id = fresh_id("ctc");
                    }
                    Some((e.output_index, e.item_id.clone(), e.call_id.clone(), e.name.clone()))
                } else {
                    None
                }
            };
            if let Some((output_index, item_id, call_id, name)) = emit_added {
                self.push_event(out, "response.output_item.added", json!({"output_index": output_index, "item": {"id": item_id, "type": "custom_tool_call", "call_id": call_id, "name": name, "input": "", "status": "in_progress"}}));
            }
            if !arg_delta.is_empty() {
                self.tool_calls.get_mut(&tc_index).expect("inserted").arguments.push_str(arg_delta);
            }
        } else {
            let emit_added = {
                let e = self.tool_calls.get_mut(&tc_index).expect("inserted");
                if !e.added_emitted && !arg_delta.is_empty() {
                    e.added_emitted = true;
                    Some((e.output_index, e.item_id.clone(), e.call_id.clone(), e.name.clone()))
                } else {
                    None
                }
            };
            if let Some((output_index, item_id, call_id, name)) = emit_added {
                self.push_event(out, "response.output_item.added", json!({"output_index": output_index, "item": {"id": item_id, "type": "function_call", "call_id": call_id, "name": name, "arguments": "", "status": "in_progress"}}));
            }
            if !arg_delta.is_empty() {
                let (item_id, output_index) = {
                    let e = self.tool_calls.get_mut(&tc_index).expect("inserted");
                    e.arguments.push_str(arg_delta);
                    (e.item_id.clone(), e.output_index)
                };
                self.push_event(out, "response.function_call_arguments.delta", json!({"item_id": item_id, "output_index": output_index, "delta": arg_delta}));
            }
        }
    }

    fn process_chat_chunk(&mut self, out: &mut Vec<Bytes>, chunk: &Value) {
        if self.finished {
            return;
        }
        if !self.started {
            if let Some(id) = chunk.get("id").and_then(Value::as_str) { self.response_id = derive_response_id(Some(id)); }
            if let Some(created) = chunk.get("created").and_then(Value::as_i64) { self.created_at = created; }
            if self.requested_model.is_empty() {
                if let Some(m) = chunk.get("model").and_then(Value::as_str) { self.requested_model = m.to_owned(); }
            }
            self.ensure_started(out);
        }
        if let Some(usage) = extract_usage(chunk) { self.usage = usage; }
        if let Some(err) = extract_inline_error(chunk) {
            self.fail(out, err);
            return;
        }
        let Some(choice) = chunk.get("choices").and_then(Value::as_array).and_then(|arr| arr.first()) else { return };
        if let Some(reason) = choice.get("finish_reason").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            self.finish_reason = Some(reason.to_owned());
        }
        let Some(delta) = choice.get("delta") else { return };
        self.handle_reasoning_delta(out, extract_reasoning_str(delta));
        if let Some(content) = delta.get("content").and_then(Value::as_str) { self.handle_text_delta(out, content); }
        if let Some(tool_calls) = delta.get("tool_calls").and_then(Value::as_array) {
            for tc in tool_calls { self.handle_tool_call_delta(out, tc); }
        }
    }

    fn finish(&mut self, out: &mut Vec<Bytes>) {
        if self.finished {
            return;
        }
        self.finished = true;
        self.ensure_started(out);
        self.close_reasoning(out);
        self.close_message(out);

        let mut pending: Vec<OpenToolCall> = std::mem::take(&mut self.tool_calls).into_values().collect();
        pending.sort_by_key(|tc| tc.output_index);
        for mut tc in pending {
            if self.custom_tool_names.contains(&tc.name) {
                if !tc.added_emitted {
                    if tc.item_id.starts_with("fc_") {
                        tc.item_id = fresh_id("ctc");
                    }
                    self.push_event(out, "response.output_item.added", json!({"output_index": tc.output_index, "item": {"id": tc.item_id, "type": "custom_tool_call", "call_id": tc.call_id, "name": tc.name, "input": "", "status": "in_progress"}}));
                }
                let input = unwrap_custom_tool_input(&tc.arguments);
                if !input.is_empty() {
                    self.push_event(out, "response.custom_tool_call_input.delta", json!({"item_id": tc.item_id, "output_index": tc.output_index, "delta": input}));
                }
                self.push_event(out, "response.custom_tool_call_input.done", json!({"item_id": tc.item_id, "output_index": tc.output_index, "input": input}));
                let item = json!({"id": tc.item_id, "type": "custom_tool_call", "call_id": tc.call_id, "name": tc.name, "input": input, "status": "completed"});
                self.push_event(out, "response.output_item.done", json!({"output_index": tc.output_index, "item": item.clone()}));
                self.completed_output.push((tc.output_index, item));
            } else {
                if !tc.added_emitted {
                    self.push_event(out, "response.output_item.added", json!({"output_index": tc.output_index, "item": {"id": tc.item_id, "type": "function_call", "call_id": tc.call_id, "name": tc.name, "arguments": "", "status": "in_progress"}}));
                }
                let args = if tc.arguments.trim().is_empty() { "{}".to_owned() } else { tc.arguments };
                self.push_event(out, "response.function_call_arguments.done", json!({"item_id": tc.item_id, "output_index": tc.output_index, "name": tc.name, "arguments": args}));
                let item = json!({"id": tc.item_id, "type": "function_call", "call_id": tc.call_id, "name": tc.name, "arguments": args, "status": "completed"});
                self.push_event(out, "response.output_item.done", json!({"output_index": tc.output_index, "item": item.clone()}));
                self.completed_output.push((tc.output_index, item));
            }
        }

        self.completed_output.sort_by_key(|(idx, _)| *idx);
        let output: Vec<Value> = self.completed_output.drain(..).map(|(_, item)| item).collect();
        let (status, event_type, incomplete) = if self.finish_reason.as_deref() == Some("length") {
            ("incomplete", "response.incomplete", json!({"reason": "max_output_tokens"}))
        } else {
            ("completed", "response.completed", Value::Null)
        };
        let final_resp = self.response_shell(status, Value::Null, incomplete, output, usage_to_json(&self.usage));
        self.push_event(out, event_type, json!({"response": final_resp}));
    }

    fn process_sse_line(&mut self, out: &mut Vec<Bytes>, line: &[u8]) {
        let Some(raw) = line.strip_suffix(b"\r").unwrap_or(line).strip_prefix(b"data:") else { return };
        let data = trim_ascii_bytes(raw.strip_prefix(b" ").unwrap_or(raw));
        if data.is_empty() { return; }
        if data == b"[DONE]" {
            self.finish(out);
            return;
        }
        if let Ok(chunk) = serde_json::from_slice::<Value>(data) {
            self.process_chat_chunk(out, &chunk);
        }
    }
}

fn trim_ascii_bytes(mut b: &[u8]) -> &[u8] {
    while let Some((&f, r)) = b.split_first() { if f.is_ascii_whitespace() { b = r; } else { break; } }
    while let Some((&l, r)) = b.split_last() { if l.is_ascii_whitespace() { b = r; } else { break; } }
    b
}

/// Convert an upstream Chat Completions SSE byte stream into a canonical Responses API SSE `Body`.
pub(crate) fn translate_chat_sse_stream<S, E>(
    upstream: S,
    requested_model: String,
    custom_tool_names: HashSet<String>,
) -> Body
where
    S: Stream<Item = std::result::Result<Bytes, E>> + Send + Unpin + 'static,
    E: std::fmt::Display + Send + 'static,
{
    let (tx, rx) = mpsc::channel::<std::result::Result<Bytes, std::io::Error>>(32);
    tokio::spawn(async move {
        let (mut upstream, mut state, mut raw_buf, mut frames) = (
            upstream,
            SseBridgeState::new(requested_model, custom_tool_names),
            Vec::<u8>::new(),
            Vec::<Bytes>::new(),
        );

        while let Some(item) = upstream.next().await {
            let Ok(chunk) = item else {
                let _ = tx.send(Err(std::io::Error::other("模型回复中断"))).await;
                return;
            };
            if raw_buf.len() + chunk.len() > MAX_SSE_LINE_BUFFER_BYTES {
                let _ = tx.send(Err(std::io::Error::other("上游流式响应单行过大"))).await;
                return;
            }
            raw_buf.extend_from_slice(&chunk);
            let mut consumed = 0usize;
            while let Some(rel_nl) = raw_buf[consumed..].iter().position(|&b| b == b'\n') {
                state.process_sse_line(&mut frames, &raw_buf[consumed..consumed + rel_nl]);
                consumed += rel_nl + 1;
            }
            if consumed > 0 { raw_buf.drain(..consumed); }
            for frame in frames.drain(..) {
                if tx.send(Ok(frame)).await.is_err() { return; }
            }
            if state.finished { return; }
        }
        if !raw_buf.is_empty() { state.process_sse_line(&mut frames, &raw_buf); }
        state.finish(&mut frames);
        for frame in frames.drain(..) {
            if tx.send(Ok(frame)).await.is_err() { return; }
        }
    });
    Body::from_stream(ReceiverStream::new(rx))
}

pub(crate) fn synthesize_responses_sse_from_chat_json(
    body: &[u8],
    requested_model: &str,
    custom_tool_names: &HashSet<String>,
) -> Result<Vec<u8>> {
    let val: Value = serde_json::from_slice(body).context("上游响应不是有效的 JSON")?;
    let (mut state, mut frames) = (
        SseBridgeState::new(requested_model.to_owned(), custom_tool_names.clone()),
        Vec::new(),
    );
    if let Some(id) = val.get("id").and_then(Value::as_str) { state.response_id = derive_response_id(Some(id)); }
    if let Some(created) = val.get("created").and_then(Value::as_i64) { state.created_at = created; }
    if let Some(usage) = extract_usage(&val) { state.usage = usage; }
    if let Some(err) = extract_inline_error(&val) {
        state.fail(&mut frames, err);
        return Ok(frames.into_iter().flat_map(|b| b.to_vec()).collect());
    }
    state.ensure_started(&mut frames);
    if let Some(choice) = val.get("choices").and_then(Value::as_array).and_then(|arr| arr.first()) {
        if let Some(reason) = choice.get("finish_reason").and_then(Value::as_str) { state.finish_reason = Some(reason.to_owned()); }
        if let Some(msg) = choice.get("message") {
            state.handle_reasoning_delta(&mut frames, extract_reasoning_str(msg));
            state.handle_text_delta(&mut frames, &extract_assistant_text(msg.get("content")));
            if let Some(tool_calls) = msg.get("tool_calls").and_then(Value::as_array) {
                for (idx, tc) in tool_calls.iter().enumerate() {
                    let mut synth = tc.clone();
                    if let Some(obj) = synth.as_object_mut() {
                        obj.entry("index").or_insert_with(|| json!(idx));
                        if let Some(func) = obj.get_mut("function").and_then(Value::as_object_mut) {
                            if func.get("arguments").is_some_and(|v| !v.is_string()) {
                                let name = func.get("name").and_then(Value::as_str).unwrap_or_default();
                                let norm = if custom_tool_names.contains(name) {
                                    raw_arguments_to_string(func.get("arguments"))
                                } else {
                                    arguments_to_string(func.get("arguments"))
                                };
                                func.insert("arguments".into(), Value::String(norm));
                            }
                        }
                    }
                    state.handle_tool_call_delta(&mut frames, &synth);
                }
            }
        }
    }
    state.finish(&mut frames);
    Ok(frames.into_iter().flat_map(|b| b.to_vec()).collect())
}

/// Convert an upstream Chat Completions `reqwest::Response` back into a Responses API HTTP response.
/// Non-2xx error responses are passed through verbatim without translation.
pub(crate) async fn bridge_chat_upstream_response(
    upstream: reqwest::Response,
    requested_model: &str,
    is_stream: bool,
    custom_tool_names: HashSet<String>,
) -> std::result::Result<Response, Response> {
    let status = upstream.status();
    let content_type = upstream.headers().get(header::CONTENT_TYPE).cloned();
    if !status.is_success() {
        let mut resp = (status, Body::from_stream(upstream.bytes_stream())).into_response();
        if let Some(ct) = content_type { resp.headers_mut().insert(header::CONTENT_TYPE, ct); }
        return Ok(resp);
    }
    if is_stream {
        let is_json = content_type
            .as_ref()
            .and_then(|v| v.to_str().ok())
            .is_some_and(|s| s.to_ascii_lowercase().contains("application/json"));
        let mut resp = if is_json {
            let bytes = read_bounded_bytes(upstream).await?;
            let sse = synthesize_responses_sse_from_chat_json(&bytes, requested_model, &custom_tool_names)
                .map_err(|err| failure(StatusCode::BAD_GATEWAY, format!("响应转换失败：{err}")))?;
            (status, sse).into_response()
        } else {
            (
                status,
                translate_chat_sse_stream(upstream.bytes_stream(), requested_model.to_owned(), custom_tool_names),
            )
                .into_response()
        };
        resp.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/event-stream"));
        resp.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        return Ok(resp);
    }
    let bytes = read_bounded_bytes(upstream).await?;
    let (translated, _) = translate_chat_response_to_responses(&bytes, requested_model, &custom_tool_names)
        .map_err(|err| failure(StatusCode::BAD_GATEWAY, format!("响应转换失败：{err}")))?;
    let mut resp = (status, translated).into_response();
    resp.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    Ok(resp)
}

pub(crate) async fn read_bounded_bytes(upstream: reqwest::Response) -> std::result::Result<Vec<u8>, Response> {
    let (mut bytes, mut stream) = (Vec::new(), upstream.bytes_stream());
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| failure(StatusCode::BAD_GATEWAY, "模型服务回复中断"))?;
        if bytes.len() + chunk.len() > MAX_BUFFERED_RESPONSE_BYTES {
            return Err(failure(StatusCode::BAD_GATEWAY, "回复过大"));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}
