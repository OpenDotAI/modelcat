use super::aliases::{is_model_id, resolve, resolve_cat_model, resolve_readable_alias};
use super::claude;
use super::codex;
use super::forward::{
    apply_anthropic_headers, failure, forward, forward_cat_platform, forward_with_bridge,
    trace_response,
};
use super::storage::saved;
use super::types::{Connection, Protocol};
use crate::{
    connection_pool::PoolCandidate,
    state::{App, LocalRecord},
};
use anyhow::anyhow;
use reqwest::{Client, Url};
use axum::{
    body::Body,
    extract::State,
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use uuid::Uuid;

#[derive(Deserialize)]
pub(crate) struct Trial {
    model: String,
    prompt: String,
    #[serde(default)]
    stream: bool,
    #[serde(default)]
    trace: Option<String>,
}

pub(crate) async fn trial(State(app): State<Arc<App>>, Json(input): Json<Trial>) -> Response {
    let prompt = input.prompt.trim();
    if prompt.is_empty() || prompt.len() > 8192 {
        return failure(StatusCode::BAD_REQUEST, "请输入 1 到 8192 字节的测试消息");
    }
    let trace = input.trace.as_deref().and_then(|trace| Uuid::parse_str(trace).ok());
    if is_model_id(&input.model) {
        run_trial_with_trace(app, &input.model, prompt, trace, input.stream).await
    } else if let Some(resolved_id) = resolve_readable_alias(&input.model, None) {
        run_trial_with_trace(app, &resolved_id, prompt, trace, input.stream).await
    } else {
        crate::control::trial_saved_model(app, &input.model, prompt, trace, input.stream).await
    }
}

pub(crate) async fn run_trial(app: Arc<App>, id: &str, prompt: &str) -> Response {
    run_trial_with_trace(app, id, prompt, None, false).await
}

pub(crate) async fn run_trial_with_trace(app: Arc<App>, id: &str, prompt: &str, trace: Option<Uuid>, stream: bool) -> Response {
    match resolve(id) {
        Ok((connection, model)) => {
            if connection.protocol == Protocol::CatPlatform {
                let Ok((_, cat_model)) = resolve_cat_model(id) else {
                    return failure(StatusCode::NOT_FOUND, "此 CAT 平台来源已不提供该模型");
                };
                if cat_model.wire == "gemini" {
                    let body = Protocol::GeminiApiKey.test_body(prompt.to_owned());
                    let limit = body["generationConfig"]["maxOutputTokens"].as_i64();
                    return crate::gemini_wire::dispatch_trial(app, id, body, trace, stream, limit)
                        .await;
                }
                let (path, mut body) = match cat_model.wire.as_str() {
                    "responses" => (
                        "/v1/responses",
                        Protocol::Responses.test_body(prompt.to_owned()),
                    ),
                    "messages" => (
                        "/v1/messages",
                        Protocol::Messages.test_body(prompt.to_owned()),
                    ),
                    _ => (
                        "/v1/chat/completions",
                        Protocol::ChatCompletions.test_body(prompt.to_owned()),
                    ),
                };
                body["stream"] = json!(stream);
                if stream && cat_model.wire == "chat_completions" {
                    body["stream_options"] = json!({"include_usage": true});
                }
                let limit = body["max_output_tokens"]
                    .as_i64()
                    .or(body["max_tokens"].as_i64());
                let mut response =
                    forward_cat_platform(app, connection, cat_model, path, None, body, trace).await;
                if let Some(limit) = limit {
                    response
                        .headers_mut()
                        .insert("x-modelcat-output-limit", limit.into());
                }
                return response;
            }
            if connection.protocol.is_gemini_family() {
                let body = connection.protocol.test_body(prompt.to_owned());
                let limit = body["generationConfig"]["maxOutputTokens"].as_i64();
                return crate::gemini_wire::dispatch_trial(app, id, body, trace, stream, limit).await;
            }
            let mut body = connection.protocol.test_body(prompt.to_owned());
            body["stream"] = json!(stream);
            if stream && matches!(connection.protocol, Protocol::ChatCompletions | Protocol::Ollama) {
                body["stream_options"] = json!({"include_usage":true});
            }
            let limit = body["max_output_tokens"].as_i64().or(body["max_tokens"].as_i64());
            let resource = connection.protocol.resource();
            let mut response = forward(app, connection, model, resource, None, body, trace).await;
            if let Some(limit) = limit {
                response.headers_mut().insert("x-modelcat-output-limit", limit.into());
            }
            response
        }
        Err(error) => failure(StatusCode::NOT_FOUND, error),
    }
}

pub(crate) async fn proxy(
    app: Arc<App>,
    id: &str,
    path: &str,
    headers: Option<&axum::http::HeaderMap>,
    body: Value,
) -> Response {
    match resolve(id) {
        Ok((connection, model)) => {
            if !connection.enabled {
                return failure(StatusCode::SERVICE_UNAVAILABLE, "该模型来源已停用");
            }
            if connection.protocol == Protocol::CatPlatform {
                let Ok((_, cat_model)) = resolve_cat_model(id) else {
                    return failure(StatusCode::NOT_FOUND, "此 CAT 平台来源已不提供该模型");
                };
                return forward_cat_platform(app, connection, cat_model, path, headers, body, None)
                    .await;
            }
            let (resource, bridge_responses) = match path.strip_prefix("/v1/") {
                Some("responses")
                    if matches!(
                        connection.protocol,
                        Protocol::ChatCompletions | Protocol::Ollama
                    ) =>
                {
                    ("chat/completions", true)
                }
                Some("messages") if connection.protocol == Protocol::Ollama => ("messages", false),
                Some("messages/count_tokens")
                    if matches!(connection.protocol, Protocol::Messages | Protocol::Ollama) =>
                {
                    ("messages/count_tokens", false)
                }
                Some(path) if path == connection.protocol.resource() => {
                    (connection.protocol.resource(), false)
                }
                _ => return failure(StatusCode::BAD_REQUEST, "请求接口与模型来源协议不匹配"),
            };
            forward_with_bridge(
                app,
                connection,
                model,
                resource,
                headers,
                body,
                None,
                bridge_responses,
            )
            .await
        }
        Err(error) => failure(StatusCode::NOT_FOUND, error),
    }
}

pub(super) fn extract_pooled_session_key(
    headers: Option<&axum::http::HeaderMap>,
    body: &Value,
) -> String {
    use sha2::{Digest, Sha256};
    if let Some(raw) = headers
        .and_then(|h| h.get("x-modelcat-session"))
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 128)
    {
        return raw.to_owned();
    }
    for field in [
        "prompt_cache_key",
        "previous_response_id",
        "session_id",
        "sessionId",
        "user",
    ] {
        if let Some(raw) = body
            .get(field)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 128)
        {
            return raw.to_owned();
        }
    }
    let seed = body
        .get("input")
        .and_then(|v| v.as_array().and_then(|a| a.first()).or(Some(v)))
        .or_else(|| {
            body.get("messages")
                .and_then(Value::as_array)
                .and_then(|a| a.first())
        })
        .unwrap_or(body);
    let encoded = serde_json::to_vec(seed).unwrap_or_default();
    let digest = Sha256::digest(&encoded);
    format!("p:{:x}", digest)[..34].to_owned()
}

pub(super) fn is_codex_auth_refresh_error(err: &anyhow::Error) -> bool {
    let msg = format!("{err:#}");
    msg.contains("HTTP 400")
        || msg.contains("HTTP 401")
        || msg.contains("HTTP 403")
        || msg.contains("invalid_grant")
        || msg.contains("缺少刷新令牌")
        || msg.contains("请选择 OAuth 账号")
}

pub(super) fn rate_limited_failure(retry_after_secs: Option<i64>, message: impl std::fmt::Display) -> Response {
    let mut resp = failure(StatusCode::TOO_MANY_REQUESTS, message);
    if let Some(secs) = retry_after_secs {
        if let Ok(val) = HeaderValue::from_str(&secs.max(1).to_string()) {
            resp.headers_mut().insert(header::RETRY_AFTER, val);
        }
    }
    resp
}

/// Route a pooled raw model name (`pool/<model>`) on `/v1/responses`, `/v1/chat/completions`,
/// or `/v1/messages` with sticky session affinity and strictly pre-stream failover across
/// multiple connections (429 with `Retry-After` cooldown, 5xx, auth failure, and proxy outages).
pub(crate) async fn proxy_pooled(
    app: Arc<App>,
    model: &str,
    path: &str,
    headers: Option<&axum::http::HeaderMap>,
    body: Value,
) -> Response {
    use asale_client_core::pool::UpstreamErrorKind;
    use std::collections::{HashMap, HashSet};

    if app.stopping.load(std::sync::atomic::Ordering::Relaxed) {
        return failure(StatusCode::SERVICE_UNAVAILABLE, "工作区正在停止");
    }

    let entries = match saved() {
        Ok(list) => list,
        Err(err) => return failure(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    let wanted_suffix = path.strip_prefix("/v1/").unwrap_or("");
    let native_matching: Vec<Connection> = entries
        .iter()
        .filter(|c| {
            c.enabled
                && c.protocol != Protocol::CatPlatform
                && !c.protocol.is_gemini_family()
                && c.models.iter().any(|m| m.trim() == model)
                && (c.protocol.resource() == wanted_suffix
                    || (c.protocol == Protocol::Ollama && wanted_suffix == "messages")
                    || (matches!(c.protocol, Protocol::Messages | Protocol::Ollama)
                        && wanted_suffix == "messages/count_tokens"))
        })
        .cloned()
        .collect();
    let (matching, bridge_responses) =
        if !native_matching.is_empty() || wanted_suffix != "responses" {
            (native_matching, false)
        } else {
            let bridged: Vec<Connection> = entries
                .into_iter()
                .filter(|c| {
                    c.enabled
                        && matches!(c.protocol, Protocol::ChatCompletions | Protocol::Ollama)
                        && c.models.iter().any(|m| m.trim() == model)
                })
                .collect();
            (bridged, true)
        };
    if matching.is_empty() {
        return failure(StatusCode::NOT_FOUND, "未找到支持该模型与协议的可用来源");
    }

    let requested_model = body["model"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(model)
        .to_owned();
    let bridged_req = if bridge_responses {
        let raw = serde_json::to_vec(&body).unwrap_or_default();
        match super::responses_bridge::translate_responses_request_to_chat(&raw, model) {
            Ok(tr) => Some(tr),
            Err(err) => return failure(StatusCode::BAD_REQUEST, format!("请求转换失败：{err}")),
        }
    } else {
        None
    };

    let mut conn_map: HashMap<String, Connection> = HashMap::with_capacity(matching.len());
    let mut candidates: Vec<PoolCandidate> = Vec::with_capacity(matching.len());
    for c in matching {
        let priority = if c.is_codex_oauth() || c.is_claude_oauth() { 0 } else { 1 };
        candidates.push(PoolCandidate {
            id: c.id.clone(),
            label: c.label.clone(),
            protocol: c.protocol.as_str().to_owned(),
            models: c.models.clone(),
            enabled: c.enabled,
            priority,
        });
        conn_map.insert(c.id.clone(), c);
    }

    let session_key = extract_pooled_session_key(headers, &body);
    let config = app.config.read().await.clone();
    let max_attempts = crate::connection_pool::MAX_FAILOVER_ATTEMPTS.min(candidates.len()).max(1);

    let mut tried: HashSet<String> = HashSet::new();
    let mut last_err_response: Option<Response> = None;
    let mut last_was_429 = false;
    let mut pool_dirty = false;

    for attempt in 0..max_attempts {
        let now_ts = crate::state::now();
        let Some((cand, mut lease)) = app.connection_pool.acquire(
            &candidates,
            model,
            Some(&session_key),
            None,
            &tried,
            now_ts,
        ) else {
            break;
        };
        tried.insert(cand.id.clone());

        let Some(mut connection) = conn_map.get(&cand.id).cloned() else {
            continue;
        };

        let has_more = (attempt + 1 < max_attempts)
            && candidates
                .iter()
                .any(|c| c.enabled && !tried.contains(&c.id) && c.serves_model(model));

        let resource = if matches!(connection.protocol, Protocol::Messages | Protocol::Ollama)
            && wanted_suffix == "messages/count_tokens"
        {
            "messages/count_tokens"
        } else if connection.protocol == Protocol::Ollama && wanted_suffix == "messages" {
            "messages"
        } else {
            connection.protocol.resource()
        };

        let oauth = connection.is_codex_oauth();
        let claude_oauth = connection.is_claude_oauth();
        let mut req_body = body.clone();
        let buffer = !bridge_responses && oauth && req_body["stream"] != true;
        let is_stream = if let Some(ref tr) = bridged_req {
            tr.is_stream
        } else {
            !buffer && (oauth || req_body["stream"] == true)
        };

        // Refresh Claude OAuth credentials BEFORE resolving proxy / HTTP client / canary so a
        // concurrently edited network_policy or base URL is always honored on the outbound call.
        if claude_oauth && connection.claude_oauth.is_some() {
            let endpoints = app.claude_oauth_endpoints().await;
            match claude::ensure_fresh(&app, &connection.id, None, &endpoints).await {
                Ok(fresh) => connection = fresh,
                Err(err) => {
                    let is_auth = claude::is_auth_refresh_error(&err);
                    let kind = if is_auth {
                        UpstreamErrorKind::AuthFailed
                    } else {
                        UpstreamErrorKind::ServerError
                    };
                    let status = if is_auth {
                        StatusCode::UNAUTHORIZED
                    } else {
                        StatusCode::BAD_GATEWAY
                    };
                    app.connection_pool.record_error(
                        &mut lease,
                        kind,
                        &format!("{err:#}"),
                        has_more && !is_auth,
                        now_ts,
                    );
                    pool_dirty = true;
                    last_was_429 = false;
                    last_err_response = Some(failure(status, err));
                    continue;
                }
            }
        }

        let route_res = async {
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
            let http = app
                .proxy_clients
                .client_for_resolved(resolved_proxy.clone(), is_stream, true)
                .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
            Ok((http, base.join(resource)?, resolved_proxy))
        }
        .await;

        let (http, endpoint, resolved_proxy) = match route_res {
            Ok(triple) => triple,
            Err(err) => {
                app.connection_pool.record_error(
                    &mut lease,
                    UpstreamErrorKind::ServerError,
                    &err.to_string(),
                    has_more,
                    now_ts,
                );
                pool_dirty = true;
                last_was_429 = false;
                last_err_response = Some(failure(StatusCode::BAD_GATEWAY, err));
                continue;
            }
        };

        if oauth {
            let canary_client = match app
                .proxy_clients
                .client_for_resolved(resolved_proxy.clone(), false, true)
            {
                Ok(c) => c,
                Err(err) => {
                    let msg = format!("网络出口配置无效：{err}");
                    app.connection_pool.record_error(
                        &mut lease,
                        UpstreamErrorKind::ServerError,
                        &msg,
                        has_more,
                        now_ts,
                    );
                    pool_dirty = true;
                    last_was_429 = false;
                    last_err_response = Some(failure(StatusCode::BAD_GATEWAY, msg));
                    continue;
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
                app.connection_pool.record_error(
                    &mut lease,
                    UpstreamErrorKind::ServerError,
                    &err,
                    has_more,
                    now_ts,
                );
                pool_dirty = true;
                last_was_429 = false;
                last_err_response = Some(failure(StatusCode::BAD_GATEWAY, err));
                continue;
            }
            crate::control::prepare_codex_body(&mut req_body);
            req_body["stream"] = json!(true);
            req_body["store"] = json!(false);
            if !req_body["instructions"].is_string() {
                req_body["instructions"] = json!("You are a helpful assistant.");
            }
            match codex::refresh_if_needed(&app, &connection.id, false).await {
                Ok(fresh) => connection = fresh,
                Err(err) => {
                    let is_auth = is_codex_auth_refresh_error(&err);
                    let kind = if is_auth {
                        UpstreamErrorKind::AuthFailed
                    } else {
                        UpstreamErrorKind::ServerError
                    };
                    let status = if is_auth {
                        StatusCode::UNAUTHORIZED
                    } else {
                        StatusCode::BAD_GATEWAY
                    };
                    app.connection_pool.record_error(
                        &mut lease,
                        kind,
                        &format!("{err:#}"),
                        has_more && !is_auth,
                        now_ts,
                    );
                    pool_dirty = true;
                    last_was_429 = false;
                    last_err_response = Some(failure(status, err));
                    continue;
                }
            }
        } else if claude_oauth {
            let canary_client = match app
                .proxy_clients
                .client_for_resolved(resolved_proxy.clone(), false, true)
            {
                Ok(c) => c,
                Err(err) => {
                    let msg = format!("网络出口配置无效：{err}");
                    app.connection_pool.record_error(
                        &mut lease,
                        UpstreamErrorKind::ServerError,
                        &msg,
                        has_more,
                        now_ts,
                    );
                    pool_dirty = true;
                    last_was_429 = false;
                    last_err_response = Some(failure(StatusCode::BAD_GATEWAY, msg));
                    continue;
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
                app.connection_pool.record_error(
                    &mut lease,
                    UpstreamErrorKind::ServerError,
                    &err,
                    has_more,
                    now_ts,
                );
                pool_dirty = true;
                last_was_429 = false;
                last_err_response = Some(failure(StatusCode::BAD_GATEWAY, err));
                continue;
            }
            if matches!(resource, "messages" | "messages/count_tokens") {
                let sid = connection
                    .claude_oauth
                    .as_ref()
                    .map(claude::Credential::effective_session_id)
                    .unwrap_or_default();
                claude::ensure_claude_code_system(
                    &mut req_body,
                    &sid,
                    resource == "messages/count_tokens",
                );
            }
        }

        let payload_bytes = if let Some(ref tr) = bridged_req {
            tr.body.clone()
        } else {
            req_body["model"] = json!(model);
            req_body.to_string().into_bytes()
        };
        let bytes_out = payload_bytes.len() as u64;
        let stream_options_retry = (bridge_responses && is_stream)
            .then(|| super::responses_bridge::strip_stream_options(&payload_bytes))
            .flatten();

        let is_count_tokens = resource == "messages/count_tokens";
        let build_req = |http_client: &Client, req_endpoint: &Url, conn: &Connection, bytes: Vec<u8>| {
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
                    headers,
                    is_stream,
                    is_count_tokens,
                )
            } else {
                conn.protocol.authenticate_with_headers(
                    http_client.post(req_endpoint.clone()),
                    &conn.key,
                    headers,
                )
            };
            if conn.protocol == Protocol::Ollama
                && matches!(resource, "messages" | "messages/count_tokens")
            {
                req = apply_anthropic_headers(req, headers);
            }
            req = req
                .header(header::CONTENT_TYPE, "application/json")
                .body(bytes);
            if !is_stream {
                req = req.timeout(Duration::from_secs(120));
            }
            req
        };

        let first_send = build_req(&http, &endpoint, &connection, payload_bytes.clone())
            .send()
            .await;
        let send_result = match first_send {
            Ok(resp) if oauth && resp.status() == StatusCode::UNAUTHORIZED => {
                // Single forced token refresh retry on the same Codex account before failover.
                match codex::refresh_if_needed(&app, &connection.id, true).await {
                    Ok(refreshed) => {
                        connection = refreshed;
                        build_req(&http, &endpoint, &connection, payload_bytes)
                            .send()
                            .await
                    }
                    Err(err) => {
                        app.connection_pool.record_error(
                            &mut lease,
                            UpstreamErrorKind::AuthFailed,
                            &format!("{err:#}"),
                            false,
                            crate::state::now(),
                        );
                        pool_dirty = true;
                        last_was_429 = false;
                        last_err_response = Some(failure(
                            StatusCode::UNAUTHORIZED,
                            format!("Codex 令牌刷新失败：{err:#}"),
                        ));
                        continue;
                    }
                }
            }
            Ok(resp)
                if claude_oauth
                    && connection.claude_oauth.is_some()
                    && resp.status() == StatusCode::UNAUTHORIZED =>
            {
                let failed_token = connection.key.clone();
                let old_policy = connection.network_policy.clone();
                let old_base = connection.base.clone();
                let endpoints = app.claude_oauth_endpoints().await;
                match claude::ensure_fresh(&app, &connection.id, Some(&failed_token), &endpoints)
                    .await
                {
                    Ok(refreshed) => {
                        let (retry_http, retry_endpoint) = if refreshed.network_policy != old_policy
                            || refreshed.base != old_base
                        {
                            let retry_cfg = app.config.read().await.clone();
                            let rebuilt = async {
                                let new_ep = Url::parse(&refreshed.base)?.join(resource)?;
                                let new_proxy = app
                                    .resolve_effective_proxy_url(
                                        &refreshed.network_policy,
                                        &retry_cfg,
                                    )
                                    .await
                                    .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
                                let new_canary = app
                                    .proxy_clients
                                    .client_for_resolved(new_proxy.clone(), false, true)
                                    .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
                                app.proxy_clients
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
                                let new_http = app
                                    .proxy_clients
                                    .client_for_resolved(new_proxy, is_stream, true)
                                    .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
                                Ok::<_, anyhow::Error>((new_http, new_ep))
                            }
                            .await;
                            match rebuilt {
                                Ok(pair) => pair,
                                Err(err) => {
                                    app.connection_pool.record_error(
                                        &mut lease,
                                        UpstreamErrorKind::ServerError,
                                        &format!("{err:#}"),
                                        has_more,
                                        crate::state::now(),
                                    );
                                    pool_dirty = true;
                                    last_was_429 = false;
                                    last_err_response = Some(failure(StatusCode::BAD_GATEWAY, err));
                                    continue;
                                }
                            }
                        } else {
                            (http.clone(), endpoint.clone())
                        };
                        connection = refreshed;
                        build_req(&retry_http, &retry_endpoint, &connection, payload_bytes)
                            .send()
                            .await
                    }
                    Err(err) => {
                        let is_auth = claude::is_auth_refresh_error(&err);
                        let kind = if is_auth {
                            UpstreamErrorKind::AuthFailed
                        } else {
                            UpstreamErrorKind::ServerError
                        };
                        let status = if is_auth {
                            StatusCode::UNAUTHORIZED
                        } else {
                            StatusCode::BAD_GATEWAY
                        };
                        app.connection_pool.record_error(
                            &mut lease,
                            kind,
                            &format!("{err:#}"),
                            has_more && !is_auth,
                            crate::state::now(),
                        );
                        pool_dirty = true;
                        last_was_429 = false;
                        last_err_response = Some(failure(
                            status,
                            format!("Claude 令牌刷新失败：{err:#}"),
                        ));
                        continue;
                    }
                }
            }
            other => other,
        };

        let mut upstream = match send_result {
            Ok(resp) => resp,
            Err(err) => {
                let status = if err.is_timeout() {
                    StatusCode::GATEWAY_TIMEOUT
                } else {
                    StatusCode::BAD_GATEWAY
                };
                let msg = if err.is_timeout() {
                    "等待模型服务响应超时"
                } else {
                    "无法连接模型服务"
                };
                app.connection_pool.record_error(
                    &mut lease,
                    UpstreamErrorKind::ServerError,
                    &err.to_string(),
                    has_more,
                    crate::state::now(),
                );
                pool_dirty = true;
                last_was_429 = false;
                last_err_response = Some(failure(status, msg));
                continue;
            }
        };

        if bridge_responses && is_stream && upstream.status() == StatusCode::BAD_REQUEST {
            if let Some(stripped) = stream_options_retry {
                let err_status = upstream.status();
                let content_type = upstream.headers().get(header::CONTENT_TYPE).cloned();
                let err_bytes = upstream.bytes().await.unwrap_or_default();
                if super::responses_bridge::is_stream_options_error(&err_bytes) {
                    upstream = match build_req(&http, &endpoint, &connection, stripped).send().await {
                        Ok(resp) => resp,
                        Err(err) => {
                            let status = if err.is_timeout() {
                                StatusCode::GATEWAY_TIMEOUT
                            } else {
                                StatusCode::BAD_GATEWAY
                            };
                            let msg = if err.is_timeout() {
                                "等待模型服务响应超时"
                            } else {
                                "无法连接模型服务"
                            };
                            app.connection_pool.record_error(
                                &mut lease,
                                UpstreamErrorKind::ServerError,
                                &err.to_string(),
                                has_more,
                                crate::state::now(),
                            );
                            pool_dirty = true;
                            last_was_429 = false;
                            last_err_response = Some(failure(status, msg));
                            continue;
                        }
                    };
                } else {
                    app.connection_pool
                        .record_success(&mut lease, Some(&session_key), crate::state::now());
                    if pool_dirty {
                        let app_p = Arc::clone(&app);
                        tokio::spawn(async move {
                            let _ = app_p.connection_pool.persist_state(&app_p.store).await;
                        });
                    }
                    let record = LocalRecord {
                        model: model.to_owned(),
                        source_id: Some(connection.id),
                        source_label: Some(connection.label),
                        endpoint: Some(endpoint.authority().to_owned()),
                        upstream_bytes_out: bytes_out,
                        ..Default::default()
                    };
                    return trace_response(app.clone(), record, None, async move {
                        let mut response = (err_status, err_bytes).into_response();
                        if let Some(content_type) = content_type {
                            response.headers_mut().insert(header::CONTENT_TYPE, content_type);
                        }
                        Ok(response)
                    })
                    .await;
                }
            }
        }

        let status = upstream.status();
        if oauth
            && codex::observe_codex_quota_headers(
                &app.connection_pool,
                &connection.id,
                upstream.headers(),
                crate::state::now(),
            )
        {
            pool_dirty = true;
        } else if claude_oauth
            && claude::observe_claude_quota_headers(
                &app.connection_pool,
                &connection.id,
                upstream.headers(),
                crate::state::now(),
            )
        {
            pool_dirty = true;
        }

        if status == StatusCode::TOO_MANY_REQUESTS {
            let resp_headers = upstream.headers().clone();
            let err_bytes = upstream.bytes().await.unwrap_or_default();
            let now_err = crate::state::now();
            let reset_at =
                crate::connection_pool::parse_retry_after(&resp_headers, &err_bytes, now_err);
            let detail = String::from_utf8_lossy(&err_bytes);
            app.connection_pool.record_error(
                &mut lease,
                UpstreamErrorKind::RateLimited { reset_at },
                &detail,
                has_more,
                now_err,
            );
            pool_dirty = true;
            last_was_429 = true;
            let retry_secs = reset_at.map(|t| (t - now_err).max(1));
            last_err_response = Some(rate_limited_failure(
                retry_secs,
                "账号请求受限（HTTP 429）",
            ));
            continue;
        }

        if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
            let err_bytes = upstream.bytes().await.unwrap_or_default();
            let detail = String::from_utf8_lossy(&err_bytes);
            app.connection_pool.record_error(
                &mut lease,
                UpstreamErrorKind::AuthFailed,
                &detail,
                false,
                crate::state::now(),
            );
            pool_dirty = true;
            last_was_429 = false;
            last_err_response = Some(failure(
                status,
                if oauth {
                    "Codex 账号授权已失效，请重新登录"
                } else if claude_oauth {
                    "Claude 账号授权已失效，请重新授权"
                } else {
                    "模型服务认证失败，请检查凭据"
                },
            ));
            continue;
        }

        if status.is_server_error() || status.is_redirection() {
            let err_bytes = upstream.bytes().await.unwrap_or_default();
            let detail = String::from_utf8_lossy(&err_bytes);
            app.connection_pool.record_error(
                &mut lease,
                UpstreamErrorKind::ServerError,
                &detail,
                has_more,
                crate::state::now(),
            );
            pool_dirty = true;
            last_was_429 = false;
            last_err_response = Some(failure(
                StatusCode::BAD_GATEWAY,
                if status.is_redirection() {
                    "模型服务返回了重定向".to_owned()
                } else {
                    format!("模型服务返回 HTTP {}", status.as_u16())
                },
            ));
            continue;
        }

        // Client 4xx (400/404/422 etc.): DO NOT fail over, DO NOT cool down account.
        if status.is_client_error() {
            app.connection_pool
                .record_success(&mut lease, Some(&session_key), crate::state::now());
            if pool_dirty {
                let app_p = Arc::clone(&app);
                tokio::spawn(async move {
                    let _ = app_p.connection_pool.persist_state(&app_p.store).await;
                });
            }
            let record = LocalRecord {
                model: model.to_owned(),
                source_id: Some(connection.id),
                source_label: Some(connection.label),
                endpoint: Some(endpoint.authority().to_owned()),
                upstream_bytes_out: bytes_out,
                ..Default::default()
            };
            return trace_response(app.clone(), record, None, async move {
                if oauth {
                    return Ok(failure(status, "Codex 调用失败，请检查模型、额度和授权状态"));
                }
                let content_type = upstream.headers().get(header::CONTENT_TYPE).cloned();
                let mut response = (status, Body::from_stream(upstream.bytes_stream())).into_response();
                if let Some(content_type) = content_type {
                    response.headers_mut().insert(header::CONTENT_TYPE, content_type);
                }
                Ok(response)
            })
            .await;
        }

        // 2xx OK — commit response downstream and bind sticky affinity!
        app.connection_pool
            .record_success(&mut lease, Some(&session_key), crate::state::now());
        if pool_dirty {
            let app_p = Arc::clone(&app);
            tokio::spawn(async move {
                let _ = app_p.connection_pool.persist_state(&app_p.store).await;
            });
        }
        let record = LocalRecord {
            model: model.to_owned(),
            source_id: Some(connection.id.clone()),
            source_label: Some(connection.label),
            endpoint: Some(endpoint.authority().to_owned()),
            upstream_bytes_out: bytes_out,
            ..Default::default()
        };
        let conn_id_for_sse = connection.id;
        let bridged_model = requested_model.clone();
        let bridged_custom_tools = bridged_req
            .as_ref()
            .map(|tr| tr.custom_tool_names.clone())
            .unwrap_or_default();
        return trace_response(app.clone(), record, None, async move {
            if bridge_responses {
                return super::responses_bridge::bridge_chat_upstream_response(
                    upstream,
                    &bridged_model,
                    is_stream,
                    bridged_custom_tools,
                )
                .await;
            }
            if buffer {
                let mut bytes = Vec::new();
                let mut stream = upstream.bytes_stream();
                while let Some(chunk) = stream.next().await {
                    let chunk = chunk.map_err(|_| failure(StatusCode::BAD_GATEWAY, "Codex 回复中断"))?;
                    if bytes.len() + chunk.len() > 64 << 20 {
                        return Err(failure(StatusCode::BAD_GATEWAY, "回复过大"));
                    }
                    bytes.extend_from_slice(&chunk);
                }
                if oauth
                    && codex::observe_codex_quota_sse(
                        &app.connection_pool,
                        &conn_id_for_sse,
                        &bytes,
                        crate::state::now(),
                    )
                {
                    let _ = app.connection_pool.persist_state(&app.store).await;
                }
                return crate::control::buffered_response(&bytes)
                    .map(|value| Json(value).into_response())
                    .ok_or_else(|| failure(StatusCode::BAD_GATEWAY, "Codex 回复未完成"));
            }
            let content_type = upstream
                .headers()
                .get(header::CONTENT_TYPE)
                .cloned()
                .or_else(|| oauth.then(|| HeaderValue::from_static("text/event-stream")));
            let mut response = (status, Body::from_stream(upstream.bytes_stream())).into_response();
            if let Some(content_type) = content_type {
                response.headers_mut().insert(header::CONTENT_TYPE, content_type);
            }
            Ok(response)
        })
        .await;
    }

    if pool_dirty {
        let app_p = Arc::clone(&app);
        tokio::spawn(async move {
            let _ = app_p.connection_pool.persist_state(&app_p.store).await;
        });
    }

    let now_end = crate::state::now();
    let earliest_retry = app
        .connection_pool
        .earliest_retry_after(&candidates, model, now_end);
    if let Some(mut resp) = last_err_response {
        if last_was_429 {
            if let Some(secs) = earliest_retry {
                if let Ok(val) = HeaderValue::from_str(&secs.max(1).to_string()) {
                    resp.headers_mut().insert(header::RETRY_AFTER, val);
                }
            }
        }
        return resp;
    }
    rate_limited_failure(earliest_retry, "该模型暂时不可用，请稍后重试")
}

