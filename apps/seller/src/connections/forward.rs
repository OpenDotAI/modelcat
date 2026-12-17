use super::cat_catalog::{cat_model_use_kind, resolve_cat_platform_key};
use super::cat_client::{
    cat_platform_client, cat_platform_client_ipv4, encode_cat_gemini_model_path,
    send_cat_platform_request_with_ipv4_fallback,
};
use super::claude;
use super::codex;
use super::types::{CatModel, CatModelSource, Connection, Protocol, MAX_CATALOG_BYTES};
use crate::{
    state::{App, FailureAt, LocalRecord, UseKind},
};
use anyhow::anyhow;
use axum::{
    body::{Body, Bytes},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use reqwest::{Client, Url};
use serde::Serialize;
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::{sync::Arc, time::{Duration, Instant}};
use uuid::Uuid;

pub(super) fn failure(status: StatusCode, error: impl std::fmt::Display) -> Response {
    (status, Json(json!({"error":{"message":error.to_string()}}))).into_response()
}

pub(super) fn gemini_rpc_error(
    status: StatusCode,
    rpc_status: &'static str,
    message: impl std::fmt::Display,
) -> Response {
    (
        status,
        Json(json!({
            "error": {
                "code": status.as_u16(),
                "message": message.to_string(),
                "status": rpc_status,
            }
        })),
    )
        .into_response()
}

#[derive(Clone, Serialize)]
pub(crate) struct ActiveRequest {
    at: i64,
    id: String,
    model: String,
    source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_id: Option<String>,
    endpoint: String,
    phase: &'static str,
    pub(crate) gateway: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) use_kind: Option<UseKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    trace: Option<String>,
}

pub(crate) struct InFlight {
    app: Arc<App>,
    id: String,
}

impl InFlight {
    pub(crate) fn start(app: &Arc<App>, record: &LocalRecord, trace: Option<Uuid>) -> Self {
        app.connection_requests
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(
                record.id.clone(),
                ActiveRequest {
                    at: crate::state::now(),
                    id: record.id.clone(),
                    model: record.model.clone(),
                    source: record.source_label.clone().unwrap_or_default(),
                    source_id: record.source_id.clone(),
                    endpoint: record.endpoint.clone().unwrap_or_default(),
                    phase: "sending",
                    gateway: record.gateway,
                    use_kind: record.use_kind,
                    trace: trace.map(|trace| trace.to_string()),
                },
            );
        Self { app: Arc::clone(app), id: record.id.clone() }
    }

    pub(crate) fn receiving(&self) {
        let mut requests = self.app.connection_requests.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(active) = requests.get_mut(&self.id) {
            active.phase = "receiving";
        }
    }
}

impl Drop for InFlight {
    fn drop(&mut self) {
        self.app
            .connection_requests
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.id);
    }
}

pub(super) fn apply_anthropic_headers(
    mut request: reqwest::RequestBuilder,
    incoming: Option<&axum::http::HeaderMap>,
) -> reqwest::RequestBuilder {
    let version = incoming
        .and_then(|h| h.get("anthropic-version"))
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    request = request.header("anthropic-version", version.unwrap_or("2023-06-01"));
    if let Some(h) = incoming {
        for value in h.get_all("anthropic-beta") {
            if value.to_str().is_ok_and(|s| !s.trim().is_empty()) {
                request = request.header("anthropic-beta", value);
            }
        }
    }
    request
}

pub(crate) async fn forward_cat_platform(
    app: Arc<App>,
    connection: Connection,
    cat_model: CatModel,
    path: &str,
    headers: Option<&axum::http::HeaderMap>,
    mut body: Value,
    trace: Option<Uuid>,
) -> Response {
    if app.stopping.load(std::sync::atomic::Ordering::Relaxed) {
        return failure(StatusCode::SERVICE_UNAVAILABLE, "工作区正在停止");
    }
    if !connection.enabled {
        return failure(StatusCode::SERVICE_UNAVAILABLE, "该模型来源已停用");
    }
    if cat_model.wire == "messages" && path == "/v1/messages/count_tokens" {
        return failure(StatusCode::NOT_FOUND, "该模型不支持 Token 统计");
    }
    let bridge_responses = cat_model.wire == "chat_completions" && path == "/v1/responses";
    let wire_matches = bridge_responses
        || matches!(
            (cat_model.wire.as_str(), path),
            ("responses", "/v1/responses")
                | ("chat_completions", "/v1/chat/completions")
                | ("messages", "/v1/messages")
        );
    if !wire_matches {
        return failure(StatusCode::BAD_REQUEST, "请求接口与该 CAT 模型协议不匹配");
    }
    let config = app.config.read().await.clone();
    let api_key = match resolve_cat_platform_key(&app, &connection, &config, None).await {
        Ok(k) => k,
        Err(err) => return failure(StatusCode::UNAUTHORIZED, err),
    };
    let origin = match crate::cat_relay::validate_gateway_url(&connection.base) {
        Ok(o) => o,
        Err(err) => return failure(StatusCode::BAD_GATEWAY, err),
    };
    let upstream_model = if cat_model.source == CatModelSource::SelfFree
        && !cat_model.invoke_model.trim().starts_with("my/")
    {
        format!(
            "my/{}",
            cat_model
                .invoke_model
                .trim()
                .trim_start_matches("models/")
        )
    } else {
        cat_model.invoke_model.clone()
    };
    let requested_model = body["model"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&cat_model.model)
        .to_owned();
    let (bytes, is_stream, custom_tool_names) = if bridge_responses {
        let raw = serde_json::to_vec(&body).unwrap_or_default();
        match super::responses_bridge::translate_responses_request_to_chat(&raw, &upstream_model) {
            Ok(tr) => (Bytes::from(tr.body), tr.is_stream, tr.custom_tool_names),
            Err(err) => return failure(StatusCode::BAD_REQUEST, format!("请求转换失败：{err}")),
        }
    } else {
        let stream = body["stream"] == true;
        body["model"] = json!(upstream_model);
        (
            Bytes::from(body.to_string().into_bytes()),
            stream,
            std::collections::HashSet::new(),
        )
    };
    let http = match cat_platform_client(&origin, is_stream) {
        Ok(c) => c,
        Err(err) => return failure(StatusCode::BAD_GATEWAY, err),
    };
    let ipv4_http = cat_platform_client_ipv4(&origin, is_stream).ok().flatten();
    let upstream_path = if bridge_responses {
        "/v1/chat/completions"
    } else {
        path
    };
    let endpoint_str = format!("{origin}{upstream_path}");
    let endpoint = match Url::parse(&endpoint_str) {
        Ok(u) => u,
        Err(err) => return failure(StatusCode::BAD_GATEWAY, err),
    };
    let record = LocalRecord {
        model: cat_model.model.clone(),
        source_id: Some(connection.id.clone()),
        source_label: Some(connection.label.clone()),
        endpoint: Some(endpoint.authority().to_owned()),
        upstream_bytes_out: bytes.len() as u64,
        gateway: false,
        use_kind: Some(cat_model_use_kind(&cat_model)),
        ..Default::default()
    };
    let mut auth_val = match HeaderValue::from_str(&format!("Bearer {api_key}")) {
        Ok(v) => v,
        Err(_) => return failure(StatusCode::BAD_REQUEST, "CAT API Key 格式无效"),
    };
    auth_val.set_sensitive(true);
    let is_messages = matches!(path, "/v1/messages" | "/v1/messages/count_tokens");
    let key_hdr = if is_messages {
        HeaderValue::from_str(&api_key).ok().map(|mut v| {
            v.set_sensitive(true);
            v
        })
    } else {
        None
    };
    let incoming_headers = if is_messages { headers.cloned() } else { None };
    trace_response(app, record, trace, async move {
        let build_req_with = |client: &Client, payload: Bytes| {
            let mut request = client
                .post(endpoint.clone())
                .header(header::AUTHORIZATION, auth_val.clone())
                .header(header::USER_AGENT, "ModelCat/0.2")
                .header(header::CONTENT_TYPE, "application/json");
            if is_messages {
                if let Some(ref key_hdr) = key_hdr {
                    request = request.header("x-api-key", key_hdr.clone());
                }
                request = apply_anthropic_headers(request, incoming_headers.as_ref());
            }
            let mut request = request.body(payload);
            if !is_stream {
                request = request.timeout(Duration::from_secs(120));
            }
            request
        };
        let mut upstream = match send_cat_platform_request_with_ipv4_fallback(
            &http,
            ipv4_http.as_ref(),
            is_stream,
            |client| build_req_with(client, bytes.clone()),
        )
        .await
        {
            Ok(resp) => resp,
            Err(err) if err.is_timeout() => {
                return Err(failure(StatusCode::GATEWAY_TIMEOUT, "等待 CAT 平台响应超时"));
            }
            Err(_) => return Err(failure(StatusCode::BAD_GATEWAY, "无法连接 CAT 平台")),
        };
        if bridge_responses && is_stream && upstream.status() == StatusCode::BAD_REQUEST {
            if let Some(stripped) = super::responses_bridge::strip_stream_options(&bytes) {
                let status = upstream.status();
                let content_type = upstream.headers().get(header::CONTENT_TYPE).cloned();
                let cat_lane = upstream.headers().get("x-cat-lane").cloned();
                let err_bytes = super::responses_bridge::read_bounded_bytes(upstream).await?;
                if super::responses_bridge::is_stream_options_error(&err_bytes) {
                    let retry_payload = Bytes::from(stripped);
                    upstream = match send_cat_platform_request_with_ipv4_fallback(
                        &http,
                        ipv4_http.as_ref(),
                        is_stream,
                        |client| build_req_with(client, retry_payload.clone()),
                    )
                    .await
                    {
                        Ok(resp) => resp,
                        Err(err) if err.is_timeout() => {
                            return Err(failure(StatusCode::GATEWAY_TIMEOUT, "等待 CAT 平台响应超时"));
                        }
                        Err(_) => return Err(failure(StatusCode::BAD_GATEWAY, "无法连接 CAT 平台")),
                    };
                } else {
                    let mut response = (status, err_bytes).into_response();
                    if let Some(content_type) = content_type {
                        response
                            .headers_mut()
                            .insert(header::CONTENT_TYPE, content_type);
                    }
                    if let Some(cat_lane) = cat_lane {
                        response.headers_mut().insert("x-cat-lane", cat_lane);
                    }
                    return Ok(response);
                }
            }
        }
        if upstream.status().is_redirection() {
            return Ok(failure(StatusCode::BAD_GATEWAY, "CAT 平台返回了重定向"));
        }
        let cat_lane = upstream.headers().get("x-cat-lane").cloned();
        if bridge_responses {
            let mut response = super::responses_bridge::bridge_chat_upstream_response(
                upstream,
                &requested_model,
                is_stream,
                custom_tool_names,
            )
            .await?;
            if let Some(cat_lane) = cat_lane {
                response.headers_mut().insert("x-cat-lane", cat_lane);
            }
            return Ok(response);
        }
        let content_type = upstream.headers().get(header::CONTENT_TYPE).cloned();
        let mut response =
            (upstream.status(), Body::from_stream(upstream.bytes_stream())).into_response();
        if let Some(content_type) = content_type {
            response
                .headers_mut()
                .insert(header::CONTENT_TYPE, content_type);
        }
        if let Some(cat_lane) = cat_lane {
            response.headers_mut().insert("x-cat-lane", cat_lane);
        }
        Ok(response)
    })
    .await
}

pub(crate) async fn forward_cat_platform_gemini(
    app: Arc<App>,
    connection: Connection,
    cat_model: CatModel,
    method: &str,
    want_sse: bool,
    body: Bytes,
    trace: Option<Uuid>,
) -> Response {
    if app.stopping.load(std::sync::atomic::Ordering::Relaxed) {
        return gemini_rpc_error(StatusCode::SERVICE_UNAVAILABLE, "UNAVAILABLE", "工作区正在停止");
    }
    if !connection.enabled {
        return gemini_rpc_error(StatusCode::SERVICE_UNAVAILABLE, "UNAVAILABLE", "该模型来源已停用");
    }
    let config = app.config.read().await.clone();
    let api_key = match resolve_cat_platform_key(&app, &connection, &config, None).await {
        Ok(k) => k,
        Err(err) => return gemini_rpc_error(StatusCode::UNAUTHORIZED, "UNAUTHENTICATED", err),
    };
    let origin = match crate::cat_relay::validate_gateway_url(&connection.base) {
        Ok(o) => o,
        Err(err) => return gemini_rpc_error(StatusCode::SERVICE_UNAVAILABLE, "UNAVAILABLE", err),
    };
    let is_stream = method == "streamGenerateContent";
    let streaming = is_stream || want_sse;
    let http = match cat_platform_client(&origin, streaming) {
        Ok(c) => c,
        Err(err) => return gemini_rpc_error(StatusCode::SERVICE_UNAVAILABLE, "UNAVAILABLE", err),
    };
    let ipv4_http = cat_platform_client_ipv4(&origin, streaming).ok().flatten();
    let upstream_invoke = if cat_model.source == CatModelSource::SelfFree
        && !cat_model.invoke_model.trim().starts_with("my/")
    {
        format!(
            "my/{}",
            cat_model
                .invoke_model
                .trim()
                .trim_start_matches("models/")
        )
    } else {
        cat_model.invoke_model.clone()
    };
    let encoded_model = encode_cat_gemini_model_path(&upstream_invoke);
    let url_str = if streaming {
        format!("{origin}/v1beta/models/{encoded_model}:{method}?alt=sse")
    } else {
        format!("{origin}/v1beta/models/{encoded_model}:{method}")
    };
    let endpoint = match Url::parse(&url_str) {
        Ok(u) => u,
        Err(err) => return gemini_rpc_error(StatusCode::SERVICE_UNAVAILABLE, "UNAVAILABLE", err),
    };
    let record = LocalRecord {
        model: cat_model.model.clone(),
        source_id: Some(connection.id.clone()),
        source_label: Some(connection.label.clone()),
        endpoint: Some(endpoint.authority().to_owned()),
        upstream_bytes_out: body.len() as u64,
        gateway: false,
        use_kind: Some(cat_model_use_kind(&cat_model)),
        ..Default::default()
    };
    let mut auth_val = match HeaderValue::from_str(&format!("Bearer {api_key}")) {
        Ok(v) => v,
        Err(_) => {
            return gemini_rpc_error(
                StatusCode::BAD_REQUEST,
                "INVALID_ARGUMENT",
                "CAT API Key 格式无效",
            )
        }
    };
    auth_val.set_sensitive(true);
    let mut goog_val = match HeaderValue::from_str(&api_key) {
        Ok(v) => v,
        Err(_) => {
            return gemini_rpc_error(
                StatusCode::BAD_REQUEST,
                "INVALID_ARGUMENT",
                "CAT API Key 格式无效",
            )
        }
    };
    goog_val.set_sensitive(true);
    trace_response(app, record, trace, async move {
        let build_req = |client: &Client| {
            let mut request = client
                .post(endpoint.clone())
                .header(header::AUTHORIZATION, auth_val.clone())
                .header("x-goog-api-key", goog_val.clone())
                .header(header::USER_AGENT, "ModelCat/0.2")
                .header(header::CONTENT_TYPE, "application/json")
                .body(body.clone());
            if !streaming {
                request = request.timeout(Duration::from_secs(120));
            }
            request
        };
        match send_cat_platform_request_with_ipv4_fallback(
            &http,
            ipv4_http.as_ref(),
            streaming,
            build_req,
        )
        .await
        {
            Ok(upstream) => {
                if upstream.status().is_redirection() {
                    return Ok(gemini_rpc_error(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "UNAVAILABLE",
                        "CAT 平台返回了重定向，请稍后重试",
                    ));
                }
                let content_type = upstream.headers().get(header::CONTENT_TYPE).cloned();
                let cat_lane = upstream.headers().get("x-cat-lane").cloned();
                let mut response =
                    (upstream.status(), Body::from_stream(upstream.bytes_stream())).into_response();
                if let Some(content_type) = content_type {
                    response
                        .headers_mut()
                        .insert(header::CONTENT_TYPE, content_type);
                }
                if let Some(cat_lane) = cat_lane {
                    response.headers_mut().insert("x-cat-lane", cat_lane);
                }
                Ok(response)
            }
            Err(err) if err.is_timeout() => Err(gemini_rpc_error(
                StatusCode::SERVICE_UNAVAILABLE,
                "UNAVAILABLE",
                "等待 CAT 平台响应超时，请稍后重试",
            )),
            Err(_) => Err(gemini_rpc_error(
                StatusCode::SERVICE_UNAVAILABLE,
                "UNAVAILABLE",
                "无法连接 CAT 平台，请稍后重试",
            )),
        }
    })
    .await
}

pub(super) async fn forward(
    app: Arc<App>,
    connection: Connection,
    model: String,
    resource: &'static str,
    headers: Option<&axum::http::HeaderMap>,
    body: Value,
    trace: Option<Uuid>,
) -> Response {
    forward_with_bridge(app, connection, model, resource, headers, body, trace, false).await
}

pub(super) async fn forward_with_bridge(
    app: Arc<App>,
    connection: Connection,
    model: String,
    resource: &'static str,
    headers: Option<&axum::http::HeaderMap>,
    mut body: Value,
    trace: Option<Uuid>,
    bridge_responses: bool,
) -> Response {
    if app.stopping.load(std::sync::atomic::Ordering::Relaxed) {
        return failure(StatusCode::SERVICE_UNAVAILABLE, "工作区正在停止");
    }
    let oauth = connection.is_codex_oauth();
    let claude_oauth = connection.is_claude_oauth();
    let requested_model = body["model"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&model)
        .to_owned();
    let bridged_payload = if bridge_responses {
        let raw = serde_json::to_vec(&body).unwrap_or_default();
        match super::responses_bridge::translate_responses_request_to_chat(&raw, &model) {
            Ok(tr) => Some(tr),
            Err(err) => return failure(StatusCode::BAD_REQUEST, format!("请求转换失败：{err}")),
        }
    } else {
        None
    };
    let buffer = !bridge_responses && oauth && body["stream"] != true;
    let is_stream = if let Some(ref tr) = bridged_payload {
        tr.is_stream
    } else {
        !buffer && (oauth || body["stream"] == true)
    };
    // Refresh Claude OAuth credentials BEFORE resolving proxy / HTTP client / canary so any
    // updated network_policy or base URL is always honored on the outbound request.
    let connection = if claude_oauth && connection.claude_oauth.is_some() {
        let endpoints = app.claude_oauth_endpoints().await;
        match claude::ensure_fresh(&app, &connection.id, None, &endpoints).await {
            Ok(current) => current,
            Err(error) => {
                let status = if claude::is_auth_refresh_error(&error) {
                    StatusCode::UNAUTHORIZED
                } else {
                    StatusCode::BAD_GATEWAY
                };
                return failure(status, error);
            }
        }
    } else {
        connection
    };
    let config = app.config.read().await.clone();
    let route = async {
        let base = Url::parse(&connection.base)?;
        if matches!(connection.protocol, Protocol::Ollama) {
            return Ok::<_, anyhow::Error>((
                crate::ollama::client().clone(),
                base.join("v1/")?.join(resource)?,
                None,
            ));
        }
        let resolved_proxy = app
            .resolve_effective_proxy_url(&connection.network_policy, &config)
            .await
            .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
        let client = app
            .proxy_clients
            .client_for_resolved(resolved_proxy.clone(), is_stream, true)
            .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
        Ok((client, base.join(resource)?, resolved_proxy))
    }
    .await;
    let (client, endpoint, resolved_proxy) = match route {
        Ok(value) => value,
        Err(error) => return failure(StatusCode::BAD_GATEWAY, error),
    };
    let connection = if oauth {
        let canary_client = match app
            .proxy_clients
            .client_for_resolved(resolved_proxy.clone(), false, true)
        {
            Ok(c) => c,
            Err(err) => {
                return failure(StatusCode::BAD_GATEWAY, format!("网络出口配置无效：{err}"));
            }
        };
        if let Err(err) = app
            .proxy_clients
            .verify_egress_canary(
                &connection.network_policy,
                &canary_client,
                "codex",
                endpoint.as_str(),
                resolved_proxy.as_deref(),
                None,
                None,
            )
            .await
        {
            return failure(StatusCode::BAD_GATEWAY, err);
        }
        crate::control::prepare_codex_body(&mut body);
        body["stream"] = json!(true);
        body["store"] = json!(false);
        if !body["instructions"].is_string() {
            body["instructions"] = json!("You are a helpful assistant.");
        }
        match codex::refresh_if_needed(&app, &connection.id, false).await {
            Ok(current) => current,
            Err(error) => return failure(StatusCode::BAD_GATEWAY, error),
        }
    } else if claude_oauth {
        let canary_client = match app
            .proxy_clients
            .client_for_resolved(resolved_proxy.clone(), false, true)
        {
            Ok(c) => c,
            Err(err) => {
                return failure(StatusCode::BAD_GATEWAY, format!("网络出口配置无效：{err}"));
            }
        };
        if let Err(err) = app
            .proxy_clients
            .verify_egress_canary(
                &connection.network_policy,
                &canary_client,
                "claude",
                endpoint.as_str(),
                resolved_proxy.as_deref(),
                None,
                None,
            )
            .await
        {
            return failure(StatusCode::BAD_GATEWAY, err);
        }
        if matches!(resource, "messages" | "messages/count_tokens") {
            let sid = connection
                .claude_oauth
                .as_ref()
                .map(claude::Credential::effective_session_id)
                .unwrap_or_default();
            claude::ensure_claude_code_system(
                &mut body,
                &sid,
                resource == "messages/count_tokens",
            );
        }
        connection
    } else {
        connection
    };
    let incoming_headers = headers.cloned();
    let (bytes, custom_tool_names) = if let Some(tr) = bridged_payload {
        (tr.body, tr.custom_tool_names)
    } else {
        body["model"] = json!(model);
        (body.to_string().into_bytes(), std::collections::HashSet::new())
    };
    let stream_options_retry_bytes = (bridge_responses && is_stream)
        .then(|| super::responses_bridge::strip_stream_options(&bytes))
        .flatten();
    let record = LocalRecord {
        model,
        source_id: Some(connection.id.clone()),
        source_label: Some(connection.label.clone()),
        endpoint: Some(endpoint.authority().to_owned()),
        upstream_bytes_out: bytes.len() as u64,
        ..Default::default()
    };
    let ws_token = connection.key.clone();
    let ws_account_id = connection
        .oauth
        .as_ref()
        .map(|c| c.account_id().to_owned())
        .filter(|s| !s.is_empty());
    let ws_body = body;
    let ws_endpoint = endpoint.clone();
    let ws_conn_id = connection.id.clone();
    let ws_pool = Arc::clone(&app.connection_pool);
    let is_count_tokens = resource == "messages/count_tokens";
    let build_forward_request = |http_client: &Client, req_endpoint: &Url, conn: &Connection, payload: Vec<u8>| {
        let mut req = if oauth {
            codex::authorize(conn, http_client.post(req_endpoint.clone()))
        } else if claude_oauth {
            let sid = conn
                .claude_oauth
                .as_ref()
                .map(claude::Credential::effective_session_id)
                .unwrap_or_default();
            claude::apply_claude_oauth_headers(
                http_client.post(req_endpoint.clone()),
                &conn.key,
                &sid,
                incoming_headers.as_ref(),
                is_stream,
                is_count_tokens,
            )
        } else {
            conn.protocol.authenticate_with_headers(
                http_client.post(req_endpoint.clone()),
                &conn.key,
                incoming_headers.as_ref(),
            )
        };
        if conn.protocol == Protocol::Ollama
            && matches!(resource, "messages" | "messages/count_tokens")
        {
            req = apply_anthropic_headers(req, incoming_headers.as_ref());
        }
        req = req
            .header(header::CONTENT_TYPE, "application/json")
            .body(payload);
        if !is_stream {
            req = req.timeout(Duration::from_secs(120));
        }
        req
    };
    let retry_bytes = (claude_oauth && connection.claude_oauth.is_some()).then(|| bytes.clone());
    let retry_conn_id = connection.id.clone();
    let retry_failed_token = connection.key.clone();
    let retry_old_policy = connection.network_policy.clone();
    let retry_old_base = connection.base.clone();
    let retry_app = Arc::clone(&app);
    let request = build_forward_request(&client, &endpoint, &connection, bytes);
    trace_response(app, record, trace, async move {
        if oauth {
            match codex::open_ws_sse_stream_with_observer(
                &ws_endpoint,
                &ws_token,
                ws_account_id.as_deref(),
                &ws_body,
                resolved_proxy.as_deref(),
                Some((Arc::clone(&ws_pool), ws_conn_id.clone())),
            )
            .await
            {
                Ok(mut ws_rx) => {
                    if buffer {
                        let mut collected = Vec::new();
                        while let Some(chunk) = ws_rx.recv().await {
                            let chunk = chunk
                                .map_err(|_| failure(StatusCode::BAD_GATEWAY, "Codex 回复中断"))?;
                            if collected.len() + chunk.len() > 64 << 20 {
                                return Err(failure(StatusCode::BAD_GATEWAY, "回复过大"));
                            }
                            collected.extend_from_slice(&chunk);
                        }
                        return crate::control::buffered_response(&collected)
                            .map(|value| Json(value).into_response())
                            .ok_or_else(|| failure(StatusCode::BAD_GATEWAY, "Codex 回复未完成"));
                    }
                    let stream = tokio_stream::wrappers::ReceiverStream::new(ws_rx);
                    let mut response = (StatusCode::OK, Body::from_stream(stream)).into_response();
                    response.headers_mut().insert(
                        header::CONTENT_TYPE,
                        HeaderValue::from_static("text/event-stream"),
                    );
                    return Ok(response);
                }
                Err(reason) if reason.should_fallback_to_http() => {
                    tracing::debug!(?reason, "local Codex WS unavailable before submission; falling back to HTTP SSE");
                }
                Err(reason) => {
                    let msg = reason.error_message();
                    tracing::warn!(?reason, "local Codex WS failed after submission; refusing HTTP double-submit");
                    return Err(failure(StatusCode::BAD_GATEWAY, msg));
                }
            }
        }
        let first_attempt = request.send().await;
        let final_attempt = match first_attempt {
            Ok(upstream)
                if claude_oauth
                    && upstream.status() == StatusCode::UNAUTHORIZED
                    && retry_bytes.is_some() =>
            {
                let endpoints = retry_app.claude_oauth_endpoints().await;
                match claude::ensure_fresh(
                    &retry_app,
                    &retry_conn_id,
                    Some(&retry_failed_token),
                    &endpoints,
                )
                .await
                {
                    Ok(refreshed) => {
                        let (retry_client, retry_endpoint) = if refreshed.network_policy
                            != retry_old_policy
                            || refreshed.base != retry_old_base
                        {
                            let retry_cfg = retry_app.config.read().await.clone();
                            let rebuilt = async {
                                let new_ep = Url::parse(&refreshed.base)?.join(resource)?;
                                let new_proxy = retry_app
                                    .resolve_effective_proxy_url(
                                        &refreshed.network_policy,
                                        &retry_cfg,
                                    )
                                    .await
                                    .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
                                let new_canary = retry_app
                                    .proxy_clients
                                    .client_for_resolved(new_proxy.clone(), false, true)
                                    .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
                                retry_app
                                    .proxy_clients
                                    .verify_egress_canary(
                                        &refreshed.network_policy,
                                        &new_canary,
                                        "claude",
                                        new_ep.as_str(),
                                        new_proxy.as_deref(),
                                        None,
                                        None,
                                    )
                                    .await
                                    .map_err(|e| anyhow!(e))?;
                                let new_client = retry_app
                                    .proxy_clients
                                    .client_for_resolved(new_proxy, is_stream, true)
                                    .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
                                Ok::<_, anyhow::Error>((new_client, new_ep))
                            }
                            .await;
                            match rebuilt {
                                Ok(pair) => pair,
                                Err(err) => {
                                    return Ok(failure(StatusCode::BAD_GATEWAY, err));
                                }
                            }
                        } else {
                            (client.clone(), endpoint.clone())
                        };
                        build_forward_request(
                            &retry_client,
                            &retry_endpoint,
                            &refreshed,
                            retry_bytes.unwrap_or_default(),
                        )
                        .send()
                        .await
                    }
                    Err(err) => {
                        let status = if claude::is_auth_refresh_error(&err) {
                            StatusCode::UNAUTHORIZED
                        } else {
                            StatusCode::BAD_GATEWAY
                        };
                        return Ok(failure(
                            status,
                            format!("Claude 令牌刷新失败：{err:#}"),
                        ));
                    }
                }
            }
            other => other,
        };
        match final_attempt {
            Ok(mut upstream) => {
                if bridge_responses && is_stream && upstream.status() == StatusCode::BAD_REQUEST {
                    if let Some(stripped) = stream_options_retry_bytes {
                        let status = upstream.status();
                        let content_type = upstream.headers().get(header::CONTENT_TYPE).cloned();
                        let err_bytes =
                            super::responses_bridge::read_bounded_bytes(upstream).await?;
                        if super::responses_bridge::is_stream_options_error(&err_bytes) {
                            upstream = match build_forward_request(
                                &client,
                                &endpoint,
                                &connection,
                                stripped,
                            )
                            .send()
                            .await
                            {
                                Ok(resp) => resp,
                                Err(error) if error.is_timeout() => {
                                    return Err(failure(
                                        StatusCode::GATEWAY_TIMEOUT,
                                        "等待模型服务响应超时",
                                    ));
                                }
                                Err(_) => {
                                    return Err(failure(StatusCode::BAD_GATEWAY, "无法连接模型服务"));
                                }
                            };
                        } else {
                            let mut response = (status, err_bytes).into_response();
                            if let Some(content_type) = content_type {
                                response
                                    .headers_mut()
                                    .insert(header::CONTENT_TYPE, content_type);
                            }
                            return Ok(response);
                        }
                    }
                }
                if oauth {
                    codex::observe_codex_quota_headers(
                        &ws_pool,
                        &ws_conn_id,
                        upstream.headers(),
                        crate::state::now(),
                    );
                } else if claude_oauth {
                    claude::observe_claude_quota_headers(
                        &ws_pool,
                        &ws_conn_id,
                        upstream.headers(),
                        crate::state::now(),
                    );
                }
                if upstream.status().is_redirection() {
                    return Ok(failure(StatusCode::BAD_GATEWAY, "模型服务返回了重定向"));
                }
                if oauth && !upstream.status().is_success() {
                    let status = upstream.status();
                    let retry_after = upstream.headers().get(header::RETRY_AFTER).cloned();
                    let mut resp =
                        failure(status, "Codex 调用失败，请检查模型、额度和授权状态");
                    if let Some(val) = retry_after {
                        resp.headers_mut().insert(header::RETRY_AFTER, val);
                    }
                    return Ok(resp);
                }
                if buffer {
                    let mut bytes = Vec::new();
                    let mut stream = upstream.bytes_stream();
                    while let Some(chunk) = stream.next().await {
                        let chunk = chunk.map_err(|_| failure(StatusCode::BAD_GATEWAY, "Codex 回复中断"))?;
                        if bytes.len()+chunk.len()>32<<20 {return Err(failure(StatusCode::BAD_GATEWAY,"回复过大"));}
                        bytes.extend_from_slice(&chunk);
                    }
                    if oauth {
                        codex::observe_codex_quota_sse(
                            &ws_pool,
                            &ws_conn_id,
                            &bytes,
                            crate::state::now(),
                        );
                    }
                    return crate::control::buffered_response(&bytes).map(|value|Json(value).into_response())
                        .ok_or_else(||failure(StatusCode::BAD_GATEWAY,"Codex 回复未完成"));
                }
                if bridge_responses {
                    return super::responses_bridge::bridge_chat_upstream_response(
                        upstream,
                        &requested_model,
                        is_stream,
                        custom_tool_names,
                    )
                    .await;
                }
                // Codex streams Responses events even when it omits the media type.
                let content_type = upstream.headers().get(header::CONTENT_TYPE).cloned()
                    .or_else(|| oauth.then(|| HeaderValue::from_static("text/event-stream")));
                let mut response = (upstream.status(), Body::from_stream(upstream.bytes_stream())).into_response();
                if let Some(content_type) = content_type {
                    response.headers_mut().insert(header::CONTENT_TYPE, content_type);
                }
                Ok(response)
            }
            Err(error) if error.is_timeout() => Err(failure(StatusCode::GATEWAY_TIMEOUT, "等待模型服务响应超时")),
            Err(_) => Err(failure(StatusCode::BAD_GATEWAY, "无法连接模型服务")),
        }
    }).await
}

pub(crate) async fn trace_response(
    app: Arc<App>,
    mut record: LocalRecord,
    trace: Option<Uuid>,
    forward: impl std::future::Future<Output = std::result::Result<Response, Response>>,
) -> Response {
    let id = format!("local_{}", Uuid::new_v4().simple());
    let started = Instant::now();
    record.id.clone_from(&id);
    record.at = crate::state::now();
    let flight = InFlight::start(&app, &record, trace);
    let (response, failure_at) = match forward.await {
        Ok(response) => {
            flight.receiving();
            let failed = (!response.status().is_success()).then_some(FailureAt::Model);
            (response, failed)
        }
        Err(response) => (response, Some(FailureAt::ModelRoute)),
    };
    let (parts, body) = response.into_parts();
    if matches!(
        record.use_kind,
        Some(UseKind::CatBuyerSelfFree | UseKind::CatBuyerMarketPaid)
    ) {
        if let Some(lane) = parts
            .headers
            .get("x-cat-lane")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
        {
            if lane.eq_ignore_ascii_case("private-self")
                || lane.eq_ignore_ascii_case("self_free")
                || lane.eq_ignore_ascii_case("private_self")
            {
                record.use_kind = Some(UseKind::CatBuyerSelfFree);
            } else if lane.eq_ignore_ascii_case("market")
                || lane.eq_ignore_ascii_case("market-paid")
                || lane.eq_ignore_ascii_case("market_paid")
            {
                record.use_kind = Some(UseKind::CatBuyerMarketPaid);
            }
        }
    }
    record.http_status = Some(parts.status.as_u16());
    record.status = if parts.status.is_success() { "ok" } else { "upstream_error" }.into();
    record.failure_at = failure_at;
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Result<Bytes, std::io::Error>>(8);
    tokio::spawn(async move {
        let mut stream = body.into_data_stream();
        let mut snippet = Vec::new();
        while let Some(chunk) = stream.next().await {
            match chunk {
                Ok(bytes) => {
                    record.upstream_bytes_in += bytes.len() as u64;
                    let remaining = MAX_CATALOG_BYTES.saturating_sub(snippet.len());
                    snippet.extend_from_slice(&bytes[..bytes.len().min(remaining)]);
                    if tx.send(Ok(bytes)).await.is_err() {
                        record.status = "cancelled".into();
                        record.failure_at = None;
                        break;
                    }
                }
                Err(_) => {
                    record.status = "stream_error".into();
                    record.failure_at = Some(FailureAt::ModelRoute);
                    let _ = tx.send(Err(std::io::Error::other("模型回复中断"))).await;
                    break;
                }
            }
        }
        if let Ok(result) = serde_json::from_slice::<Value>(&snippet) {
            read_usage(&result, &mut record);
        } else {
            for line in snippet.split(|byte| *byte == b'\n') {
                if let Some(data) = line.strip_prefix(b"data:") {
                    if let Ok(event) = serde_json::from_slice::<Value>(data) {
                        read_usage(&event, &mut record);
                    }
                }
            }
        }
        record.duration_ms = Some(started.elapsed().as_millis() as u64);
        app.add_record(record).await;
        drop(flight);
    });
    let response_body = Body::from_stream(futures_util::stream::poll_fn(move |cx| rx.poll_recv(cx)));
    let mut response = Response::from_parts(parts, response_body);
    response.headers_mut().insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    response.headers_mut().insert(
        "x-modelcat-request-id",
        HeaderValue::from_str(&id).expect("valid request ID"),
    );
    response
}

pub(crate) fn read_usage(value: &Value, record: &mut LocalRecord) {
    if let Some(meta) = value
        .get("usageMetadata")
        .or_else(|| value.pointer("/response/usageMetadata"))
    {
        if let Some(tokens) = meta["promptTokenCount"].as_i64() {
            record.input_tokens = tokens;
        }
        if let Some(tokens) = meta["candidatesTokenCount"].as_i64() {
            record.output_tokens = tokens;
        }
        if let Some(tokens) = meta["cachedContentTokenCount"].as_i64() {
            record.cache_tokens = tokens;
        }
        return;
    }
    let usage = value.get("usage")
        .or_else(|| value.pointer("/message/usage"))
        .or_else(|| value.pointer("/response/usage"));
    let Some(usage) = usage else { return };
    if let Some(tokens) = usage["prompt_tokens"].as_i64().or(usage["input_tokens"].as_i64()) {
        record.input_tokens = tokens;
    }
    if let Some(tokens) = usage["completion_tokens"].as_i64().or(usage["output_tokens"].as_i64()) {
        record.output_tokens = tokens;
    }
}

