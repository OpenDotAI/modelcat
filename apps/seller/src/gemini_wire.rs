//! Gemini native wire endpoints (`/v1beta/models*`), sticky session extraction,
//! and pre-stream multi-account failover across Antigravity OAuth & Gemini API Key connections.

use crate::{
    connection_pool::{parse_retry_after, PoolCandidate, MAX_FAILOVER_ATTEMPTS},
    connections::{self, antigravity, gemini, Connection, Protocol},
    state::{now, App, LocalRecord},
};
use asale_client_core::pool::UpstreamErrorKind;
use axum::{
    body::{Body, Bytes},
    extract::{Path, State},
    http::{header, HeaderMap, HeaderValue, StatusCode, Uri},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    sync::Arc,
    time::Duration,
};
use uuid::Uuid;

pub use crate::state::AntigravityEndpoints;

const SUPPORTED_METHODS: [&str; 3] = ["generateContent", "streamGenerateContent", "countTokens"];
const CAT_GEMINI_SUPPORTED_METHODS: [&str; 2] = ["generateContent", "streamGenerateContent"];

fn gemini_error(status: StatusCode, rpc_status: &str, message: impl Into<String>) -> Response {
    (
        status,
        Json(json!({
            "error": {
                "code": status.as_u16(),
                "message": message.into(),
                "status": rpc_status,
            }
        })),
    )
        .into_response()
}

fn gemini_rate_limited(retry_after_secs: Option<i64>, message: impl Into<String>) -> Response {
    let mut resp = gemini_error(StatusCode::TOO_MANY_REQUESTS, "RESOURCE_EXHAUSTED", message);
    if let Some(secs) = retry_after_secs {
        if let Ok(val) = HeaderValue::from_str(&secs.max(1).to_string()) {
            resp.headers_mut().insert(header::RETRY_AFTER, val);
        }
    }
    resp
}

fn model_descriptor_with_methods(id: &str, methods: &[&str]) -> Value {
    let clean = id.trim_start_matches("models/");
    json!({
        "name": format!("models/{clean}"),
        "baseModelId": clean,
        "displayName": clean,
        "supportedGenerationMethods": methods,
    })
}

fn model_descriptor(id: &str) -> Value {
    model_descriptor_with_methods(id, &SUPPORTED_METHODS)
}

/// `GET /v1beta/models` (or `/r/{scope}/v1beta/models`) — exposes deduplicated raw pooled
/// model names (or bare models within `scope`).
pub async fn list_models(
    State(_app): State<Arc<App>>,
    scope: Option<axum::Extension<connections::RouteScope>>,
) -> Response {
    if let Some(axum::Extension(route_scope)) = scope {
        let names = match connections::list_scoped_models(&route_scope, Some("gemini")) {
            Ok(list) => list,
            Err(err) => {
                return gemini_error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "INTERNAL",
                    format!("Failed to load connections: {err}"),
                );
            }
        };
        if matches!(route_scope, connections::RouteScope::Auto) {
            let local_names: BTreeSet<String> = connections::gemini_connections()
                .unwrap_or_default()
                .into_iter()
                .filter(|c| c.enabled)
                .flat_map(|c| c.models)
                .map(|m| m.trim().trim_start_matches("models/").to_owned())
                .filter(|m| !m.is_empty())
                .collect();
            let models: Vec<Value> = names
                .iter()
                .map(|id| {
                    let methods: &[&str] = if local_names.contains(id) {
                        &SUPPORTED_METHODS
                    } else {
                        &CAT_GEMINI_SUPPORTED_METHODS
                    };
                    model_descriptor_with_methods(id, methods)
                })
                .collect();
            return Json(json!({ "models": models })).into_response();
        }
        let methods: &[&str] = if route_scope.is_cat_scope() {
            &CAT_GEMINI_SUPPORTED_METHODS
        } else {
            &SUPPORTED_METHODS
        };
        let models: Vec<Value> = names
            .iter()
            .map(|id| model_descriptor_with_methods(id, methods))
            .collect();
        return Json(json!({ "models": models })).into_response();
    }
    let conns = match connections::gemini_connections() {
        Ok(list) => list,
        Err(err) => {
            return gemini_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "INTERNAL",
                format!("Failed to load connections: {err}"),
            );
        }
    };
    let mut names = BTreeSet::new();
    for conn in conns.into_iter().filter(|c| c.enabled) {
        for model in conn.models {
            let clean = model.trim().trim_start_matches("models/");
            if !clean.is_empty() {
                names.insert(clean.to_owned());
            }
        }
    }
    let models: Vec<Value> = names.iter().map(|id| model_descriptor(id)).collect();
    Json(json!({ "models": models })).into_response()
}

/// `GET /v1beta/models/:model` (including readable aliases `my/*`, `cat/*`, `pin/*`,
/// scoped `/r/{scope}/v1beta/models/:model`, and legacy `connection/<id>/<hash>`) —
/// returns metadata for a single Gemini-family model.
pub async fn get_model(
    State(_app): State<Arc<App>>,
    Path(params): Path<HashMap<String, String>>,
    scope: Option<axum::Extension<connections::RouteScope>>,
) -> Response {
    let model = params.get("rest").map(String::as_str).unwrap_or_default();
    let clean = model.trim().trim_start_matches('/').trim_start_matches("models/");
    let (pinned_id, scoped_display_name) = if let Some(axum::Extension(ref route_scope)) = scope {
        let Some(bare) = route_scope.extract_scoped_bare_model(clean) else {
            return gemini_error(
                StatusCode::NOT_FOUND,
                "NOT_FOUND",
                format!("Model not found: models/{clean}"),
            );
        };
        if matches!(route_scope, connections::RouteScope::Auto) {
            match connections::resolve_auto_model_for_gemini(bare, None) {
                Ok(Some(connections::AutoGeminiTarget::LocalPooled(_))) => {
                    return Json(model_descriptor(bare)).into_response();
                }
                Ok(Some(
                    connections::AutoGeminiTarget::CatSelfFree(id)
                    | connections::AutoGeminiTarget::CatMarketPaid(id),
                )) => (Some(id), Some(bare.to_owned())),
                Ok(None) => {
                    return gemini_error(
                        StatusCode::NOT_FOUND,
                        "NOT_FOUND",
                        format!("Model not found: models/{clean}"),
                    );
                }
                Err(err) => {
                    return gemini_error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "INTERNAL",
                        format!("Failed to load connections: {err}"),
                    );
                }
            }
        } else {
            match connections::resolve_scoped_gemini_model(route_scope, bare, None) {
                Some(id) => (Some(id), Some(bare.to_owned())),
                None => {
                    return gemini_error(
                        StatusCode::NOT_FOUND,
                        "NOT_FOUND",
                        format!("Model not found: models/{clean}"),
                    );
                }
            }
        }
    } else if connections::is_model_id(clean) {
        (Some(clean.to_owned()), None)
    } else {
        (connections::resolve_readable_alias_gemini(clean, None), None)
    };
    if let Some(pinned_id) = pinned_id {
        if let Ok((conn, cat_model)) = connections::resolve_cat_model(&pinned_id) {
            if conn.enabled && cat_model.wire == "gemini" {
                let advertised_name = scoped_display_name
                    .as_deref()
                    .unwrap_or(&cat_model.model);
                return Json(model_descriptor_with_methods(
                    advertised_name,
                    &CAT_GEMINI_SUPPORTED_METHODS,
                ))
                .into_response();
            }
            return gemini_error(
                StatusCode::NOT_FOUND,
                "NOT_FOUND",
                format!("Model not found: models/{clean}"),
            );
        }
        return match connections::resolve_connection_model(&pinned_id) {
            Ok((conn, resolved)) if conn.enabled && conn.protocol.is_gemini_family() => {
                let advertised_name = scoped_display_name.as_deref().unwrap_or(&resolved);
                Json(model_descriptor(advertised_name)).into_response()
            }
            _ => gemini_error(
                StatusCode::NOT_FOUND,
                "NOT_FOUND",
                format!("Model not found: models/{clean}"),
            ),
        };
    }
    let conns = match connections::gemini_connections() {
        Ok(list) => list,
        Err(err) => {
            return gemini_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "INTERNAL",
                format!("Failed to load connections: {err}"),
            );
        }
    };
    let found = conns.iter().filter(|c| c.enabled).any(|c| {
        c.models
            .iter()
            .any(|m| m.trim().trim_start_matches("models/") == clean)
    }) || connections::select_best_gemini_variant(
        clean,
        conns
            .iter()
            .filter(|c| c.enabled)
            .flat_map(|c| c.models.iter().map(String::as_str)),
        None,
    )
    .is_some();
    if !found {
        return gemini_error(
            StatusCode::NOT_FOUND,
            "NOT_FOUND",
            format!("Model not found: models/{clean}"),
        );
    }
    Json(model_descriptor(clean)).into_response()
}

/// Extract deterministic session affinity key:
/// 1. `x-modelcat-session` header (trimmed, non-empty, <= 128 bytes)
/// 2. `body["sessionId"]` string (trimmed, non-empty, <= 128 bytes)
/// 3. SHA-256 hex prefix of `body["contents"][0]` (deterministic across retries).
pub fn extract_session_key(headers: &HeaderMap, body: &Value) -> String {
    if let Some(raw) = headers
        .get("x-modelcat-session")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 128)
    {
        return raw.to_owned();
    }
    if let Some(raw) = body
        .get("sessionId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 128)
    {
        return raw.to_owned();
    }
    let seed = body
        .get("contents")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .unwrap_or(body);
    let encoded = serde_json::to_vec(seed).unwrap_or_default();
    let digest = Sha256::digest(&encoded);
    format!("c:{:x}", digest)[..34].to_owned()
}

fn query_has_alt_sse(query: Option<&str>) -> bool {
    let Some(q) = query else { return false };
    reqwest::Url::parse(&format!("http://localhost/?{q}"))
        .ok()
        .is_some_and(|u| {
            u.query_pairs()
                .any(|(k, v)| k == "alt" && v.eq_ignore_ascii_case("sse"))
        })
}

fn parse_action_path(rest: &str) -> Option<(&str, &str)> {
    let trimmed = rest.trim_start_matches('/');
    let (model_part, method) = trimmed.rsplit_once(':')?;
    if model_part.is_empty() || method.is_empty() {
        return None;
    }
    Some((model_part, method))
}

fn build_antigravity_count_tokens_body(body: &Value, model: &str, project: &str) -> Result<Vec<u8>, serde_json::Error> {
    let mut inner = body.clone();
    if let Some(obj) = inner.as_object_mut() {
        obj.remove("stream");
        obj.insert(
            "model".into(),
            json!(format!("models/{}", model.trim_start_matches("models/"))),
        );
    }
    serde_json::to_vec(&json!({
        "project": project,
        "request": inner,
    }))
}

fn is_auth_refresh_error(err: &anyhow::Error) -> bool {
    let msg = format!("{err:#}");
    msg.contains("被拒绝")
        || msg.contains("HTTP 400")
        || msg.contains("HTTP 401")
        || msg.contains("HTTP 403")
        || msg.contains("invalid_grant")
        || msg.contains("缺少刷新令牌")
}

/// `POST /v1beta/models/*rest` (or `/r/{scope}/v1beta/models/*rest`) — dispatches
/// `:generateContent`, `:streamGenerateContent`, and `:countTokens` with sticky affinity
/// and strictly pre-stream failover across Antigravity & GeminiApiKey connections.
pub async fn dispatch_model_action(
    State(app): State<Arc<App>>,
    Path(params): Path<HashMap<String, String>>,
    uri: Uri,
    headers: HeaderMap,
    scope: Option<axum::Extension<connections::RouteScope>>,
    body: Bytes,
) -> Response {
    let rest = params.get("rest").map(String::as_str).unwrap_or_default();
    dispatch_model_action_inner(
        app,
        rest,
        uri.query(),
        &headers,
        body,
        scope.map(|axum::Extension(s)| s),
        None,
    )
    .await
}

/// Pinned trial dispatch for `/api/inference/test` when the selected model belongs
/// to a Gemini-family connection (`Protocol::Antigravity` or `Protocol::GeminiApiKey`).
pub async fn dispatch_trial(
    app: Arc<App>,
    pinned_model_id: &str,
    body: Value,
    trace: Option<Uuid>,
    stream: bool,
    output_limit: Option<i64>,
) -> Response {
    let method = if stream {
        "streamGenerateContent"
    } else {
        "generateContent"
    };
    let rest = format!("{pinned_model_id}:{method}");
    let query = stream.then_some("alt=sse");
    let headers = HeaderMap::new();
    let raw = Bytes::from(body.to_string());
    let mut response =
        dispatch_model_action_inner(app, &rest, query, &headers, raw, None, trace).await;
    if let Some(limit) = output_limit {
        response
            .headers_mut()
            .insert("x-modelcat-output-limit", limit.into());
    }
    response
}

async fn dispatch_model_action_inner(
    app: Arc<App>,
    rest: &str,
    query: Option<&str>,
    headers: &HeaderMap,
    body: Bytes,
    scope: Option<connections::RouteScope>,
    trace: Option<Uuid>,
) -> Response {
    if app.stopping.load(std::sync::atomic::Ordering::SeqCst) {
        return gemini_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "UNAVAILABLE",
            "Service is shutting down",
        );
    }

    let Some((raw_model_part, method)) = parse_action_path(rest) else {
        return gemini_error(
            StatusCode::NOT_FOUND,
            "NOT_FOUND",
            "Expected /v1beta/models/<model>:<method>",
        );
    };
    if !SUPPORTED_METHODS.contains(&method) {
        return gemini_error(
            StatusCode::NOT_FOUND,
            "NOT_FOUND",
            format!("Unsupported Gemini method: {method}"),
        );
    }

    let body_json: Value = match serde_json::from_slice::<Value>(&body) {
        Ok(v) if v.is_object() => v,
        _ => {
            return gemini_error(
                StatusCode::BAD_REQUEST,
                "INVALID_ARGUMENT",
                "Request body must be a JSON object",
            );
        }
    };

    let is_stream = method == "streamGenerateContent";
    let want_sse = is_stream || query_has_alt_sse(query);

    let requested_effort = connections::extract_gemini_thinking_effort(&body_json);
    let stripped = raw_model_part.trim().trim_start_matches("models/");
    let (pinned_id, auto_local_model) = if let Some(ref route_scope) = scope {
        let Some(bare) = route_scope.extract_scoped_bare_model(stripped) else {
            return gemini_error(
                StatusCode::NOT_FOUND,
                "NOT_FOUND",
                format!(
                    "Model not found in route scope '{}': models/{stripped}",
                    route_scope.path_prefix()
                ),
            );
        };
        if matches!(route_scope, connections::RouteScope::Auto) {
            match connections::resolve_auto_model_for_gemini(bare, requested_effort) {
                Ok(Some(connections::AutoGeminiTarget::LocalPooled(resolved_model))) => {
                    (None, Some(resolved_model))
                }
                Ok(Some(
                    connections::AutoGeminiTarget::CatSelfFree(id)
                    | connections::AutoGeminiTarget::CatMarketPaid(id),
                )) => (Some(id), None),
                Ok(None) => {
                    return gemini_error(
                        StatusCode::NOT_FOUND,
                        "NOT_FOUND",
                        format!(
                            "Model not found in route scope '{}': models/{stripped}",
                            route_scope.path_prefix()
                        ),
                    );
                }
                Err(err) => {
                    return gemini_error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "INTERNAL",
                        format!("Failed to load connections: {err}"),
                    );
                }
            }
        } else {
            match connections::resolve_scoped_gemini_model(route_scope, bare, requested_effort) {
                Some(id) => (Some(id), None),
                None => {
                    return gemini_error(
                        StatusCode::NOT_FOUND,
                        "NOT_FOUND",
                        format!(
                            "Model not found in route scope '{}': models/{stripped}",
                            route_scope.path_prefix()
                        ),
                    );
                }
            }
        }
    } else if connections::is_model_id(stripped) {
        (Some(stripped.to_owned()), None)
    } else if stripped.starts_with("pool/") {
        (None, None)
    } else {
        (
            connections::resolve_readable_alias_gemini(stripped, requested_effort),
            None,
        )
    };
    if let Some(ref pinned) = pinned_id {
        if let Ok((conn, cat_model)) = connections::resolve_cat_model(pinned) {
            if !conn.enabled {
                return gemini_error(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "UNAVAILABLE",
                    "Pinned connection is disabled",
                );
            }
            if cat_model.wire != "gemini" {
                return gemini_error(
                    StatusCode::BAD_REQUEST,
                    "INVALID_ARGUMENT",
                    "Pinned CAT model does not support Gemini /v1beta wire protocol",
                );
            }
            if !CAT_GEMINI_SUPPORTED_METHODS.contains(&method) {
                return gemini_error(
                    StatusCode::NOT_FOUND,
                    "NOT_FOUND",
                    format!("Unsupported CAT Gemini method: {method}"),
                );
            }
            return connections::forward_cat_platform_gemini(
                app, conn, cat_model, method, want_sse, body, trace,
            )
            .await;
        }
    }
    let (pinned_conn_id, mut target_model) = if let Some(ref pinned) = pinned_id {
        match connections::resolve_connection_model(pinned) {
            Ok((conn, model)) => {
                if !conn.enabled {
                    return gemini_error(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "UNAVAILABLE",
                        "Pinned connection is disabled",
                    );
                }
                if !conn.protocol.is_gemini_family() {
                    return gemini_error(
                        StatusCode::BAD_REQUEST,
                        "INVALID_ARGUMENT",
                        "Pinned connection does not support Gemini /v1beta wire protocol",
                    );
                }
                (Some(conn.id), model.trim_start_matches("models/").to_owned())
            }
            Err(err) => {
                return gemini_error(StatusCode::NOT_FOUND, "NOT_FOUND", err.to_string());
            }
        }
    } else if let Some(resolved_local) = auto_local_model {
        (None, resolved_local)
    } else if let Some(pooled) = stripped.strip_prefix("pool/") {
        (None, pooled.trim_start_matches("models/").to_owned())
    } else {
        (None, stripped.to_owned())
    };

    let session_key = extract_session_key(headers, &body_json);

    let all_gemini = match connections::gemini_connections() {
        Ok(list) => list,
        Err(err) => {
            return gemini_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "INTERNAL",
                format!("Failed to load connections: {err}"),
            );
        }
    };

    let mut conn_map: HashMap<String, Connection> = HashMap::with_capacity(all_gemini.len());
    let mut candidates: Vec<PoolCandidate> = Vec::with_capacity(all_gemini.len());
    for conn in all_gemini {
        let priority = match conn.protocol {
            Protocol::Antigravity => 0,
            Protocol::GeminiApiKey => 1,
            _ => 2,
        };
        candidates.push(PoolCandidate {
            id: conn.id.clone(),
            label: conn.label.clone(),
            protocol: conn.protocol.as_str().to_owned(),
            models: conn.models.clone(),
            enabled: conn.enabled,
            priority,
        });
        conn_map.insert(conn.id.clone(), conn);
    }

    let mut any_serves = candidates.iter().any(|c| {
        c.enabled
            && c.serves_model(&target_model)
            && pinned_conn_id
                .as_deref()
                .is_none_or(|pin| c.id == pin)
    });
    if !any_serves && pinned_conn_id.is_none() {
        if let Some(resolved_variant) = connections::select_best_gemini_variant(
            &target_model,
            candidates
                .iter()
                .filter(|c| c.enabled)
                .flat_map(|c| c.models.iter().map(String::as_str)),
            requested_effort,
        ) {
            target_model = resolved_variant;
            any_serves = candidates
                .iter()
                .any(|c| c.enabled && c.serves_model(&target_model));
        }
    }
    if !any_serves {
        return gemini_error(
            StatusCode::NOT_FOUND,
            "NOT_FOUND",
            format!("Model not found: models/{target_model}"),
        );
    }

    let cfg = app.config.read().await.clone();
    let endpoints = app.antigravity_endpoints().await;
    let max_attempts = if pinned_conn_id.is_some() {
        1
    } else {
        MAX_FAILOVER_ATTEMPTS
    };

    let mut tried: HashSet<String> = HashSet::new();
    let mut last_err_response: Option<Response> = None;
    let mut last_was_429 = false;
    let mut pool_dirty = false;

    for attempt in 0..max_attempts {
        let now_ts = now();
        let Some((cand, mut lease)) = app.connection_pool.acquire(
            &candidates,
            &target_model,
            Some(&session_key),
            pinned_conn_id.as_deref(),
            &tried,
            now_ts,
        ) else {
            break;
        };
        tried.insert(cand.id.clone());

        let Some(mut conn) = conn_map.get(&cand.id).cloned() else {
            continue;
        };

        let has_more = pinned_conn_id.is_none()
            && (attempt + 1 < max_attempts)
            && candidates
                .iter()
                .any(|c| c.enabled && !tried.contains(&c.id) && c.serves_model(&target_model));

        // Fail-closed strict per-account HTTP client (AB-2), including CAT managed relay bridge.
        let http = match app
            .client_for_policy(&conn.network_policy, &cfg, is_stream)
            .await
        {
            Ok(client) => client,
            Err(egress_err) => {
                app.connection_pool.record_error(
                    &mut lease,
                    UpstreamErrorKind::ServerError,
                    &egress_err.to_string(),
                    has_more,
                    now_ts,
                );
                pool_dirty = true;
                last_was_429 = false;
                last_err_response = Some(gemini_error(
                    StatusCode::BAD_GATEWAY,
                    "UNAVAILABLE",
                    format!("Account egress proxy error: {egress_err}"),
                ));
                continue;
            }
        };

        // Execute upstream request pre-stream.
        let send_result: Result<(reqwest::Response, String, u64), (UpstreamErrorKind, Response)> =
            match conn.protocol {
                Protocol::Antigravity => {
                    let fresh_res =
                        antigravity::ensure_fresh(&app, &conn.id, false, &endpoints).await;
                    match fresh_res {
                        Err(err) => {
                            let kind = if is_auth_refresh_error(&err) {
                                UpstreamErrorKind::AuthFailed
                            } else {
                                UpstreamErrorKind::ServerError
                            };
                            let status = if matches!(kind, UpstreamErrorKind::AuthFailed) {
                                StatusCode::UNAUTHORIZED
                            } else {
                                StatusCode::BAD_GATEWAY
                            };
                            let rpc_status = if matches!(kind, UpstreamErrorKind::AuthFailed) {
                                "UNAUTHENTICATED"
                            } else {
                                "UNAVAILABLE"
                            };
                            Err((kind, gemini_error(status, rpc_status, format!("{err:#}"))))
                        }
                        Ok(fresh) => {
                            conn = fresh;
                            match antigravity::ensure_project(&app, &conn.id, &endpoints).await {
                                Err(err) => {
                                    let is_auth = err
                                        .downcast_ref::<asale_client_core::antigravity::ApiError>()
                                        .is_some_and(|e| matches!(e.status, 401 | 403));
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
                                    Err((
                                        kind,
                                        gemini_error(
                                            status,
                                            if is_auth { "UNAUTHENTICATED" } else { "UNAVAILABLE" },
                                            format!("{err:#}"),
                                        ),
                                    ))
                                }
                                Ok((updated, project)) => {
                                    conn = updated;
                                    let req_url = if method == "countTokens" {
                                        asale_client_core::antigravity::count_tokens_url_at(
                                            &endpoints.inference_base,
                                        )
                                    } else {
                                        asale_client_core::antigravity::url_at(
                                            &endpoints.inference_base,
                                            is_stream,
                                        )
                                    };
                                    let payload_res = if method == "countTokens" {
                                        build_antigravity_count_tokens_body(
                                            &body_json,
                                            &target_model,
                                            &project,
                                        )
                                        .map_err(anyhow::Error::from)
                                    } else {
                                        asale_client_core::antigravity::request(
                                            &body,
                                            &target_model,
                                            &project,
                                            &Uuid::new_v4().simple().to_string(),
                                        )
                                    };
                                    match payload_res {
                                        Err(err) => Err((
                                            UpstreamErrorKind::ServerError,
                                            gemini_error(
                                                StatusCode::BAD_REQUEST,
                                                "INVALID_ARGUMENT",
                                                format!("Failed to build Antigravity request: {err}"),
                                            ),
                                        )),
                                        Ok(wrapped) => {
                                            let bytes_out = wrapped.len() as u64;
                                            let ua = asale_client_core::antigravity::user_agent();
                                            let endpoint_auth = reqwest::Url::parse(&req_url)
                                                .ok()
                                                .map(|u| u.authority().to_owned())
                                                .unwrap_or_default();

                                            let first = send_antigravity(
                                                &http, &req_url, &conn.key, &ua, wrapped.clone(),
                                                is_stream,
                                            )
                                            .await;
                                            match first {
                                                Ok(resp) if resp.status() == StatusCode::UNAUTHORIZED => {
                                                    // Single forced token refresh retry on the same account.
                                                    match antigravity::ensure_fresh(
                                                        &app, &conn.id, true, &endpoints,
                                                    )
                                                    .await
                                                    {
                                                        Ok(refreshed) => {
                                                            conn = refreshed;
                                                            match send_antigravity(
                                                                &http, &req_url, &conn.key, &ua,
                                                                wrapped, is_stream,
                                                            )
                                                            .await
                                                            {
                                                                Ok(retry_resp) => Ok((
                                                                    retry_resp,
                                                                    endpoint_auth,
                                                                    bytes_out,
                                                                )),
                                                                Err(err) => Err((
                                                                    UpstreamErrorKind::ServerError,
                                                                    gemini_error(
                                                                        StatusCode::BAD_GATEWAY,
                                                                        "UNAVAILABLE",
                                                                        format!("Upstream request failed: {err}"),
                                                                    ),
                                                                )),
                                                            }
                                                        }
                                                        Err(err) => Err((
                                                            UpstreamErrorKind::AuthFailed,
                                                            gemini_error(
                                                                StatusCode::UNAUTHORIZED,
                                                                "UNAUTHENTICATED",
                                                                format!("Antigravity re-auth failed: {err:#}"),
                                                            ),
                                                        )),
                                                    }
                                                }
                                                Ok(resp) => Ok((resp, endpoint_auth, bytes_out)),
                                                Err(err) => Err((
                                                    UpstreamErrorKind::ServerError,
                                                    gemini_error(
                                                        StatusCode::BAD_GATEWAY,
                                                        "UNAVAILABLE",
                                                        format!("Upstream request failed: {err}"),
                                                    ),
                                                )),
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                Protocol::GeminiApiKey => {
                    match gemini::endpoint_url(&conn.base, &target_model, method, is_stream) {
                        Err(err) => Err((
                            UpstreamErrorKind::ServerError,
                            gemini_error(
                                StatusCode::BAD_REQUEST,
                                "INVALID_ARGUMENT",
                                err.to_string(),
                            ),
                        )),
                        Ok(url) => {
                            let endpoint_auth = url.authority().to_owned();
                            let bytes_out = body.len() as u64;
                            let mut req = http
                                .post(url)
                                .header("x-goog-api-key", &conn.key)
                                .header(header::CONTENT_TYPE, "application/json")
                                .body(body.clone());
                            if !is_stream {
                                req = req.timeout(Duration::from_secs(120));
                            }
                            match req.send().await {
                                Ok(resp) => Ok((resp, endpoint_auth, bytes_out)),
                                Err(err) => Err((
                                    UpstreamErrorKind::ServerError,
                                    gemini_error(
                                        StatusCode::BAD_GATEWAY,
                                        "UNAVAILABLE",
                                        format!("Gemini API transport error: {err}"),
                                    ),
                                )),
                            }
                        }
                    }
                }
                _ => continue,
            };

        let (upstream, endpoint_auth, bytes_out) = match send_result {
            Ok(tuple) => tuple,
            Err((kind, err_resp)) => {
                app.connection_pool.record_error(
                    &mut lease,
                    kind,
                    "pre-stream setup or transport error",
                    has_more,
                    now_ts,
                );
                pool_dirty = true;
                last_was_429 = false;
                last_err_response = Some(err_resp);
                continue;
            }
        };

        let status = upstream.status();

        // Pre-stream status classification (AB-5).
        if status == StatusCode::TOO_MANY_REQUESTS {
            let resp_headers = upstream.headers().clone();
            let err_bytes = upstream.bytes().await.unwrap_or_default();
            let now_err = now();
            let reset_at = parse_retry_after(&resp_headers, &err_bytes, now_err);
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
            last_err_response = Some(gemini_rate_limited(
                retry_secs,
                "Upstream account rate limited",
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
                now(),
            );
            pool_dirty = true;
            last_was_429 = false;
            let rpc = if status == StatusCode::UNAUTHORIZED {
                "UNAUTHENTICATED"
            } else {
                "PERMISSION_DENIED"
            };
            last_err_response = Some(gemini_error(
                status,
                rpc,
                format!("Upstream authentication failed (HTTP {})", status.as_u16()),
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
                now(),
            );
            pool_dirty = true;
            last_was_429 = false;
            last_err_response = Some(gemini_error(
                StatusCode::BAD_GATEWAY,
                "UNAVAILABLE",
                format!("Upstream returned HTTP {}", status.as_u16()),
            ));
            continue;
        }

        // Client 4xx (400/404/422 etc.): DO NOT fail over, DO NOT cool down account (AB-5).
        if status.is_client_error() {
            app.connection_pool
                .record_success(&mut lease, Some(&session_key), now());
            if pool_dirty {
                let app_p = Arc::clone(&app);
                tokio::spawn(async move {
                    let _ = app_p.connection_pool.persist_state(&app_p.store).await;
                });
            }
            let content_type = upstream
                .headers()
                .get(header::CONTENT_TYPE)
                .cloned()
                .unwrap_or_else(|| HeaderValue::from_static("application/json"));
            let err_bytes = upstream.bytes().await.unwrap_or_default();
            let record = LocalRecord {
                model: target_model.clone(),
                source_id: Some(conn.id.clone()),
                source_label: Some(conn.label.clone()),
                endpoint: Some(endpoint_auth),
                upstream_bytes_out: bytes_out,
                ..Default::default()
            };
            return connections::trace_response(app.clone(), record, trace, async move {
                let mut response = (status, err_bytes).into_response();
                response
                    .headers_mut()
                    .insert(header::CONTENT_TYPE, content_type);
                Ok(response)
            })
            .await;
        }

        // 2xx OK — commit response downstream and settle lease as success!
        app.connection_pool
            .record_success(&mut lease, Some(&session_key), now());
        if pool_dirty {
            let app_p = Arc::clone(&app);
            tokio::spawn(async move {
                let _ = app_p.connection_pool.persist_state(&app_p.store).await;
            });
        }

        let record = LocalRecord {
            model: target_model.clone(),
            source_id: Some(conn.id.clone()),
            source_label: Some(conn.label.clone()),
            endpoint: Some(endpoint_auth),
            upstream_bytes_out: bytes_out,
            ..Default::default()
        };

        let is_antigravity = conn.protocol == Protocol::Antigravity;
        let is_count_tokens = method == "countTokens";

        return connections::trace_response(app.clone(), record, trace, async move {
            if is_antigravity {
                if is_stream {
                    let unwrapped_stream = asale_client_core::gemini::stream(upstream, true);
                    let mut response =
                        (status, Body::from_stream(unwrapped_stream)).into_response();
                    response.headers_mut().insert(
                        header::CONTENT_TYPE,
                        HeaderValue::from_static("text/event-stream"),
                    );
                    response.headers_mut().insert(
                        header::CACHE_CONTROL,
                        HeaderValue::from_static("no-cache"),
                    );
                    return Ok(response);
                }
                let raw = upstream.bytes().await.map_err(|err| {
                    gemini_error(
                        StatusCode::BAD_GATEWAY,
                        "UNAVAILABLE",
                        format!("Failed reading Antigravity response: {err}"),
                    )
                })?;
                let payload = if is_count_tokens {
                    asale_client_core::gemini::response(&raw).unwrap_or_else(|_| raw.to_vec())
                } else {
                    asale_client_core::gemini::response(&raw).map_err(|err| {
                        gemini_error(
                            StatusCode::BAD_GATEWAY,
                            "UNAVAILABLE",
                            format!("Invalid Antigravity response envelope: {err}"),
                        )
                    })?
                };
                let mut response = (status, payload).into_response();
                response.headers_mut().insert(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("application/json"),
                );
                Ok(response)
            } else {
                let content_type = upstream
                    .headers()
                    .get(header::CONTENT_TYPE)
                    .cloned()
                    .unwrap_or_else(|| {
                        if want_sse {
                            HeaderValue::from_static("text/event-stream")
                        } else {
                            HeaderValue::from_static("application/json")
                        }
                    });
                let mut response =
                    (status, Body::from_stream(upstream.bytes_stream())).into_response();
                response
                    .headers_mut()
                    .insert(header::CONTENT_TYPE, content_type);
                if want_sse {
                    response.headers_mut().insert(
                        header::CACHE_CONTROL,
                        HeaderValue::from_static("no-cache"),
                    );
                }
                Ok(response)
            }
        })
        .await;
    }

    // All failover attempts exhausted or no eligible candidate currently available.
    if pool_dirty {
        let _ = app.connection_pool.persist_state(&app.store).await;
    }

    let now_after = now();
    let retry_candidates: Vec<PoolCandidate> = if let Some(pin) = pinned_conn_id.as_deref() {
        candidates.iter().filter(|c| c.id == pin).cloned().collect()
    } else {
        candidates.clone()
    };
    let earliest_retry = app
        .connection_pool
        .earliest_retry_after(&retry_candidates, &target_model, now_after);

    if tried.is_empty() {
        if let Some(secs) = earliest_retry {
            return gemini_rate_limited(
                Some(secs),
                "All matching accounts are currently cooling down",
            );
        }
        return gemini_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "UNAVAILABLE",
            "No healthy accounts available for this model",
        );
    }

    if last_was_429 {
        if let Some(secs) = earliest_retry {
            return gemini_rate_limited(
                Some(secs),
                "All attempted accounts are rate limited",
            );
        }
    }

    last_err_response.unwrap_or_else(|| {
        gemini_error(
            StatusCode::BAD_GATEWAY,
            "UNAVAILABLE",
            "All upstream failover attempts failed",
        )
    })
}

async fn send_antigravity(
    http: &reqwest::Client,
    url: &str,
    access_token: &str,
    user_agent: &str,
    body: Vec<u8>,
    is_stream: bool,
) -> reqwest::Result<reqwest::Response> {
    let mut req = http
        .post(url)
        .bearer_auth(access_token)
        .header("user-agent", user_agent)
        .header(header::CONTENT_TYPE, "application/json")
        .body(body);
    if !is_stream {
        req = req.timeout(Duration::from_secs(120));
    }
    req.send().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_key_precedence_and_determinism() {
        let mut headers = HeaderMap::new();
        headers.insert("x-modelcat-session", HeaderValue::from_static("hdr-sess"));
        let body = json!({
            "sessionId": "body-sess",
            "contents": [{"role": "user", "parts": [{"text": "hello"}]}]
        });
        assert_eq!(extract_session_key(&headers, &body), "hdr-sess");

        let empty = HeaderMap::new();
        assert_eq!(extract_session_key(&empty, &body), "body-sess");

        let body_no_sess = json!({
            "contents": [{"role": "user", "parts": [{"text": "hello"}]}]
        });
        let k1 = extract_session_key(&empty, &body_no_sess);
        let k2 = extract_session_key(&empty, &body_no_sess);
        assert_eq!(k1, k2);
        assert!(k1.starts_with("c:"));
    }

    #[test]
    fn parse_action_path_handles_pooled_and_pinned_ids() {
        assert_eq!(
            parse_action_path("gemini-2.5-pro:generateContent"),
            Some(("gemini-2.5-pro", "generateContent"))
        );
        assert_eq!(
            parse_action_path("connection/acct-1/deadbeef:streamGenerateContent"),
            Some(("connection/acct-1/deadbeef", "streamGenerateContent"))
        );
        assert_eq!(parse_action_path("no-colon"), None);
    }

    #[test]
    fn v1beta_auth_prestream_failover_and_sse_unwrapping_work_offline() {
        use axum::{
            body::Body,
            http::Request,
            routing::post,
            Router,
        };
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tower::ServiceExt;

        crate::testenv::with_temp_data_dir("gemini-wire-e2e", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let agy_hits = Arc::new(AtomicUsize::new(0));
                let gem_hits = Arc::new(AtomicUsize::new(0));
                let agy_hits_srv = Arc::clone(&agy_hits);
                let gem_hits_srv = Arc::clone(&gem_hits);

                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let addr = listener.local_addr().unwrap();
                let mock_router = Router::new().fallback(post(move |uri: Uri, body: Bytes| {
                    let agy_hits = Arc::clone(&agy_hits_srv);
                    let gem_hits = Arc::clone(&gem_hits_srv);
                    async move {
                        match uri.path() {
                            "/v1internal:generateContent" => {
                                let n = agy_hits.fetch_add(1, Ordering::SeqCst);
                                if n == 0 {
                                    (
                                        StatusCode::TOO_MANY_REQUESTS,
                                        [(header::RETRY_AFTER, "120")],
                                        Json(json!({"error": {"code": 429, "message": "quota"}})),
                                    )
                                        .into_response()
                                } else {
                                    Json(json!({
                                        "response": {
                                            "candidates": [{"content": {"parts": [{"text": "from-agy"}]}}],
                                            "usageMetadata": {"promptTokenCount": 5, "candidatesTokenCount": 2}
                                        }
                                    }))
                                    .into_response()
                                }
                            }
                            "/v1internal:streamGenerateContent" => {
                                let chunk = json!({
                                    "response": {
                                        "candidates": [{"content": {"parts": [{"text": "stream-ok"}]}}],
                                        "usageMetadata": {"promptTokenCount": 11, "candidatesTokenCount": 4}
                                    }
                                });
                                let sse = format!("data: {chunk}\n\ndata: [DONE]\n\n");
                                ([(header::CONTENT_TYPE, "text/event-stream")], sse).into_response()
                            }
                            "/v1beta/models/gemini-2.5-pro:generateContent" => {
                                gem_hits.fetch_add(1, Ordering::SeqCst);
                                let parsed: Value =
                                    serde_json::from_slice(&body).unwrap_or_default();
                                if parsed.get("forceBad").is_some() {
                                    return (
                                        StatusCode::BAD_REQUEST,
                                        Json(json!({"error": {"code": 400, "status": "INVALID_ARGUMENT", "message": "bad"}})),
                                    )
                                        .into_response();
                                }
                                Json(json!({
                                    "candidates": [{"content": {"parts": [{"text": "from-gemini-key"}]}}],
                                    "usageMetadata": {"promptTokenCount": 7, "candidatesTokenCount": 3}
                                }))
                                .into_response()
                            }
                            other => (StatusCode::NOT_FOUND, format!("unexpected path {other}"))
                                .into_response(),
                        }
                    }
                }));
                let server =
                    tokio::spawn(async move { axum::serve(listener, mock_router).await.unwrap() });

                let app = App::open_for_mode(false).await.unwrap();
                app.set_antigravity_endpoints(Some(AntigravityEndpoints {
                    authorize_url: format!("http://{addr}/auth"),
                    token_url: format!("http://{addr}/token"),
                    control_base: format!("http://{addr}/v1internal"),
                    inference_base: format!("http://{addr}/v1internal"),
                }))
                .await;

                let agy_conn: Connection = serde_json::from_value(json!({
                    "id": "acct-agy",
                    "label": "AGY",
                    "base": format!("http://{addr}/v1internal"),
                    "protocol": "antigravity",
                    "models": ["gemini-2.5-pro"],
                    "key": "agy-access",
                    "antigravity": {
                        "refresh_token": "rt",
                        "expires_at": now() + 3600,
                        "email": "a@example.com",
                        "project": "proj-cached",
                        "project_resolved_at": now(),
                        "models_cached_at": now()
                    },
                    "network_policy": {
                        "mode": "direct",
                        "strict_egress_lock": true
                    },
                    "enabled": true
                }))
                .unwrap();
                let gem_conn: Connection = serde_json::from_value(json!({
                    "id": "acct-gem",
                    "label": "GemKey",
                    "base": format!("http://{addr}"),
                    "protocol": "gemini_api_key",
                    "models": ["gemini-2.5-pro"],
                    "key": "gem-secret",
                    "network_policy": {
                        "mode": "direct",
                        "strict_egress_lock": true
                    },
                    "enabled": true
                }))
                .unwrap();
                let pinned_agy = agy_conn.model_id(0);
                connections::persist(&[agy_conn, gem_conn]).unwrap();

                let router = crate::control::router(app.clone());

                // 1. Auth checks: bad key -> 401; x-goog-api-key, ?key=, Bearer -> 200 on /v1beta/models.
                let bad = router
                    .clone()
                    .oneshot(
                        Request::get("/v1beta/models")
                            .header("x-goog-api-key", "wrong")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(bad.status(), StatusCode::UNAUTHORIZED);

                for req in [
                    Request::get("/v1beta/models")
                        .header("x-goog-api-key", &app.api_token)
                        .body(Body::empty())
                        .unwrap(),
                    Request::get(format!("/v1beta/models?key={}", app.api_token))
                        .body(Body::empty())
                        .unwrap(),
                    Request::get("/v1beta/models/gemini-2.5-pro")
                        .header("authorization", format!("Bearer {}", app.api_token))
                        .body(Body::empty())
                        .unwrap(),
                ] {
                    let resp = router.clone().oneshot(req).await.unwrap();
                    assert_eq!(resp.status(), StatusCode::OK);
                }

                // 2. Unwrapped SSE streaming on pinned Antigravity account before cooldown.
                let sse = router
                    .clone()
                    .oneshot(
                        Request::post(format!(
                            "/v1beta/models/{pinned_agy}:streamGenerateContent?alt=sse"
                        ))
                        .header("x-goog-api-key", &app.api_token)
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({"contents":[{"role":"user","parts":[{"text":"stream"}]}]}).to_string(),
                        ))
                        .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(sse.status(), StatusCode::OK);
                let sse_bytes = axum::body::to_bytes(sse.into_body(), 16384).await.unwrap();
                let sse_text = String::from_utf8(sse_bytes.to_vec()).unwrap();
                assert!(sse_text.contains("stream-ok"));
                assert!(!sse_text.contains("\"response\":"));

                // 3. Pooled request hits acct-agy (priority 0) -> gets 429 -> pre-stream failover to acct-gem!
                let resp = router
                    .clone()
                    .oneshot(
                        Request::post("/v1beta/models/gemini-2.5-pro:generateContent")
                            .header("x-goog-api-key", &app.api_token)
                            .header("x-modelcat-session", "sess-1")
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({"contents":[{"role":"user","parts":[{"text":"hi"}]}]}).to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp.status(), StatusCode::OK);
                let bytes = axum::body::to_bytes(resp.into_body(), 16384).await.unwrap();
                let payload: Value = serde_json::from_slice(&bytes).unwrap();
                assert_eq!(
                    payload["candidates"][0]["content"]["parts"][0]["text"],
                    "from-gemini-key"
                );
                assert_eq!(agy_hits.load(Ordering::SeqCst), 1);
                assert_eq!(gem_hits.load(Ordering::SeqCst), 1);

                // 4. Client 400 on acct-gem does NOT fail over.
                let bad_req = router
                    .clone()
                    .oneshot(
                        Request::post("/v1beta/models/gemini-2.5-pro:generateContent")
                            .header("x-goog-api-key", &app.api_token)
                            .header("x-modelcat-session", "sess-1")
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({"forceBad":true,"contents":[{"role":"user","parts":[{"text":"hi"}]}]}).to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(bad_req.status(), StatusCode::BAD_REQUEST);
                assert_eq!(agy_hits.load(Ordering::SeqCst), 1);

                // 5. Pinned request to cooling acct-agy returns 429 with Retry-After,
                //    while POST /api/connections/acct-agy/test bypasses cooldown and succeeds.
                let pinned_cooling = router
                    .clone()
                    .oneshot(
                        Request::post(format!("/v1beta/models/{pinned_agy}:generateContent"))
                            .header("x-goog-api-key", &app.api_token)
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({"contents":[{"role":"user","parts":[{"text":"hi"}]}]}).to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(pinned_cooling.status(), StatusCode::TOO_MANY_REQUESTS);
                assert!(pinned_cooling.headers().contains_key(header::RETRY_AFTER));

                let probe = router
                    .oneshot(
                        Request::post("/api/connections/acct-agy/test")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(json!({"check_ip": false}).to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(probe.status(), StatusCode::OK);
                let probe_bytes = axum::body::to_bytes(probe.into_body(), 16384).await.unwrap();
                let probe_json: Value = serde_json::from_slice(&probe_bytes).unwrap();
                assert_eq!(probe_json["ok"], true);
                assert_eq!(probe_json["status"], "healthy");
                assert_eq!(probe_json["project"], "proj-cached");
                assert!(probe_json["cooldown_until"].as_i64().is_some());
                assert_eq!(agy_hits.load(Ordering::SeqCst), 2);

                server.abort();
            });
        });
    }

    #[test]
    fn generic_antigravity_variant_matching_and_thinking_effort_extraction() {
        use crate::connections::{
            extract_gemini_thinking_effort, select_best_gemini_variant, ThinkingEffort,
        };

        assert_eq!(
            extract_gemini_thinking_effort(&json!({
                "generationConfig": {"thinkingConfig": {"thinkingLevel": "HIGH"}}
            })),
            Some(ThinkingEffort::High)
        );
        assert_eq!(
            extract_gemini_thinking_effort(&json!({
                "generationConfig": {"thinkingConfig": {"thinkingLevel": "xhigh"}}
            })),
            Some(ThinkingEffort::XHigh)
        );
        assert_eq!(
            extract_gemini_thinking_effort(&json!({
                "generationConfig": {"thinkingConfig": {"thinkingBudget": 0}}
            })),
            Some(ThinkingEffort::Low)
        );
        assert_eq!(
            extract_gemini_thinking_effort(&json!({
                "generationConfig": {"thinkingConfig": {"thinkingBudget": 2048}}
            })),
            Some(ThinkingEffort::Low)
        );
        assert_eq!(
            extract_gemini_thinking_effort(&json!({
                "generationConfig": {"thinkingConfig": {"thinkingBudget": 8192}}
            })),
            Some(ThinkingEffort::Medium)
        );
        assert_eq!(
            extract_gemini_thinking_effort(&json!({
                "generationConfig": {"thinkingConfig": {"thinkingBudget": 24576}}
            })),
            Some(ThinkingEffort::High)
        );
        assert_eq!(extract_gemini_thinking_effort(&json!({})), None);

        let neon_variants = [
            "gemini-4-neon-low",
            "gemini-4-neon-medium",
            "gemini-4-neon-high",
            "gemini-4-neon-xhigh",
        ];
        assert_eq!(
            select_best_gemini_variant("gemini-4-neon", neon_variants, Some(ThinkingEffort::High)),
            Some("gemini-4-neon-high".to_owned())
        );
        assert_eq!(
            select_best_gemini_variant("gemini-4-neon", neon_variants, Some(ThinkingEffort::Low)),
            Some("gemini-4-neon-low".to_owned())
        );
        assert_eq!(
            select_best_gemini_variant("gemini-4-neon", neon_variants, None),
            Some("gemini-4-neon-medium".to_owned())
        );

        let claude_variants = [
            "claude-sonnet-5-5-low",
            "claude-sonnet-5-5-medium",
            "claude-sonnet-5-5-high",
            "claude-sonnet-5-5-thinking-high",
            "claude-sonnet-5-5-high-tiered",
        ];
        assert_eq!(
            select_best_gemini_variant(
                "claude-sonnet-5-5",
                claude_variants,
                Some(ThinkingEffort::High)
            ),
            Some("claude-sonnet-5-5-high".to_owned())
        );

        let future_variants = ["gemini-5-nova-low", "gemini-5-nova-xhigh"];
        assert_eq!(
            select_best_gemini_variant(
                "gemini-5-nova",
                future_variants,
                Some(ThinkingEffort::XHigh)
            ),
            Some("gemini-5-nova-xhigh".to_owned())
        );

        // Preview fallback works when no direct effort variant matches.
        assert_eq!(
            select_best_gemini_variant(
                "gemini-4-neon",
                ["gemini-4-neon-preview-low", "gemini-4-neon-preview-high"],
                Some(ThinkingEffort::High)
            ),
            Some("gemini-4-neon-preview-high".to_owned())
        );

        // Never strips arbitrary non-effort model family tokens.
        assert_eq!(
            select_best_gemini_variant(
                "gemini-4-neon",
                [
                    "gemini-4-neon-sonar",
                    "gemini-4-neon-flash",
                    "gemini-4-neon-lite",
                    "gemini-4-neon-pro",
                    "gemini-4-neon-image",
                ],
                Some(ThinkingEffort::High)
            ),
            None
        );
    }

    #[test]
    fn scoped_auto_and_my_variant_fallback_dispatches_concrete_variant_upstream() {
        use axum::{body::Body, http::Request, routing::post, Router};
        use std::sync::Mutex;
        use tower::ServiceExt;

        crate::testenv::with_temp_data_dir("gemini-wire-variant-e2e", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let agy_models_seen: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
                let cat_paths_seen: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
                let agy_seen_srv = Arc::clone(&agy_models_seen);
                let cat_seen_srv = Arc::clone(&cat_paths_seen);

                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let addr = listener.local_addr().unwrap();
                let mock_router = Router::new().fallback(post(move |uri: Uri, body: Bytes| {
                    let agy_seen = Arc::clone(&agy_seen_srv);
                    let cat_seen = Arc::clone(&cat_seen_srv);
                    async move {
                        let path = uri.path().to_owned();
                        if path == "/v1internal:streamGenerateContent" {
                            let parsed: Value = serde_json::from_slice(&body).unwrap_or_default();
                            if let Some(m) = parsed["model"].as_str() {
                                agy_seen.lock().unwrap().push(m.to_owned());
                            }
                            let chunk = json!({
                                "response": {
                                    "candidates": [{"content": {"parts": [{"text": "local-variant-ok"}]}}],
                                    "usageMetadata": {"promptTokenCount": 9, "candidatesTokenCount": 3}
                                }
                            });
                            let sse = format!("data: {chunk}\n\ndata: [DONE]\n\n");
                            ([(header::CONTENT_TYPE, "text/event-stream")], sse).into_response()
                        } else if path.starts_with("/v1beta/models/") {
                            cat_seen.lock().unwrap().push(path);
                            let chunk = json!({
                                "candidates": [{"content": {"parts": [{"text": "cat-my-variant-ok"}]}}],
                                "usageMetadata": {"promptTokenCount": 8, "candidatesTokenCount": 4}
                            });
                            let sse = format!("data: {chunk}\n\ndata: [DONE]\n\n");
                            ([(header::CONTENT_TYPE, "text/event-stream")], sse).into_response()
                        } else {
                            (StatusCode::NOT_FOUND, format!("unexpected path {path}"))
                                .into_response()
                        }
                    }
                }));
                let server =
                    tokio::spawn(async move { axum::serve(listener, mock_router).await.unwrap() });

                let app = App::open_for_mode(false).await.unwrap();
                app.set_antigravity_endpoints(Some(AntigravityEndpoints {
                    authorize_url: format!("http://{addr}/auth"),
                    token_url: format!("http://{addr}/token"),
                    control_base: format!("http://{addr}/v1internal"),
                    inference_base: format!("http://{addr}/v1internal"),
                }))
                .await;

                let agy_conn: Connection = serde_json::from_value(json!({
                    "id": "acct-agy-var",
                    "label": "LocalAGY",
                    "base": format!("http://{addr}/v1internal"),
                    "protocol": "antigravity",
                    "models": [
                        "gemini-4-neon-low",
                        "gemini-4-neon-medium",
                        "gemini-4-neon-high",
                        "gemini-2.5-pro",
                        "gemini-2.5-pro-high"
                    ],
                    "key": "agy-access",
                    "antigravity": {
                        "refresh_token": "rt",
                        "expires_at": now() + 3600,
                        "email": "var@example.com",
                        "project": "proj-var",
                        "project_resolved_at": now(),
                        "models_cached_at": now()
                    },
                    "network_policy": {
                        "mode": "direct",
                        "strict_egress_lock": true
                    },
                    "enabled": true
                }))
                .unwrap();
                let cat_conn: Connection = serde_json::from_value(json!({
                    "id": "acct-cat-var",
                    "label": "CAT",
                    "base": format!("http://{addr}"),
                    "protocol": "cat_platform",
                    "cat_key_mode": "override",
                    "key": "",
                    "models": [],
                    "cat_models": [
                        {
                            "route_id": "self-neon-low",
                            "model": "gemini-4-neon-low",
                            "invoke_model": "my/gemini-4-neon-low",
                            "wire": "gemini",
                            "source": "self_free",
                            "online": true,
                            "available": true
                        },
                        {
                            "route_id": "self-neon-high",
                            "model": "gemini-4-neon-high",
                            "invoke_model": "my/gemini-4-neon-high",
                            "wire": "gemini",
                            "source": "self_free",
                            "online": true,
                            "available": true
                        },
                        {
                            "route_id": "paid-neon-bare",
                            "model": "gemini-4-neon",
                            "invoke_model": "gemini-4-neon",
                            "wire": "gemini",
                            "source": "market_paid",
                            "online": true,
                            "available": true
                        }
                    ],
                    "enabled": true
                }))
                .unwrap();
                crate::keychain::set(
                    &connections::cat_platform_key_ref("acct-cat-var"),
                    "sk-cat-test",
                )
                .unwrap();
                connections::persist(&[agy_conn, cat_conn]).unwrap();

                // Exact match still wins when present (gemini-2.5-pro exists alongside gemini-2.5-pro-high).
                assert_eq!(
                    connections::resolve_auto_model_for_gemini(
                        "gemini-2.5-pro",
                        Some(connections::ThinkingEffort::High)
                    )
                    .unwrap(),
                    Some(connections::AutoGeminiTarget::LocalPooled(
                        "gemini-2.5-pro".to_owned()
                    ))
                );

                // In /r/auto, local variant MUST beat exact CAT market_paid (zero-surprise-billing!).
                assert_eq!(
                    connections::resolve_auto_model_for_gemini(
                        "gemini-4-neon",
                        Some(connections::ThinkingEffort::High)
                    )
                    .unwrap(),
                    Some(connections::AutoGeminiTarget::LocalPooled(
                        "gemini-4-neon-high".to_owned()
                    ))
                );

                let router = crate::control::router(app.clone());

                // 1. /r/auto GET + POST streamGenerateContent with bare gemini-4-neon + thinkingLevel: HIGH
                let get_auto = router
                    .clone()
                    .oneshot(
                        Request::get("/r/auto/v1beta/models/gemini-4-neon")
                            .header("x-goog-api-key", &app.api_token)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(get_auto.status(), StatusCode::OK);

                let auto_resp = router
                    .clone()
                    .oneshot(
                        Request::post("/r/auto/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse")
                            .header("x-goog-api-key", &app.api_token)
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "contents": [{"role": "user", "parts": [{"text": "hi"}]}],
                                    "generationConfig": {"thinkingConfig": {"thinkingLevel": "HIGH"}}
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(auto_resp.status(), StatusCode::OK);
                let auto_body = axum::body::to_bytes(auto_resp.into_body(), 16384).await.unwrap();
                assert!(String::from_utf8_lossy(&auto_body).contains("local-variant-ok"));
                assert_eq!(
                    agy_models_seen.lock().unwrap().as_slice(),
                    &["gemini-4-neon-high"]
                );

                // 2. /r/my GET + POST streamGenerateContent with bare gemini-4-neon + thinkingLevel: HIGH
                //    resolves to CAT cloud OAuth `my/gemini-4-neon-high` and forwards concrete variant!
                let get_my = router
                    .clone()
                    .oneshot(
                        Request::get("/r/my/v1beta/models/gemini-4-neon")
                            .header("x-goog-api-key", &app.api_token)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(get_my.status(), StatusCode::OK);

                let my_resp = router
                    .clone()
                    .oneshot(
                        Request::post("/r/my/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse")
                            .header("x-goog-api-key", &app.api_token)
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "contents": [{"role": "user", "parts": [{"text": "hi"}]}],
                                    "generationConfig": {"thinkingConfig": {"thinkingLevel": "HIGH"}}
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(my_resp.status(), StatusCode::OK);
                let my_body = axum::body::to_bytes(my_resp.into_body(), 16384).await.unwrap();
                assert!(String::from_utf8_lossy(&my_body).contains("cat-my-variant-ok"));
                let seen_cat = cat_paths_seen.lock().unwrap().clone();
                assert_eq!(seen_cat.len(), 1);
                assert!(
                    seen_cat[0].contains("gemini-4-neon-high"),
                    "expected concrete variant in CAT path, got: {}",
                    seen_cat[0]
                );

                // 3. /r/pin/localagy with thinkingLevel: LOW forwards gemini-4-neon-low!
                let pin_resp = router
                    .clone()
                    .oneshot(
                        Request::post("/r/pin/localagy/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse")
                            .header("x-goog-api-key", &app.api_token)
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "contents": [{"role": "user", "parts": [{"text": "hi"}]}],
                                    "generationConfig": {"thinkingConfig": {"thinkingLevel": "LOW"}}
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(pin_resp.status(), StatusCode::OK);
                let _ = axum::body::to_bytes(pin_resp.into_body(), 16384).await.unwrap();
                assert_eq!(
                    agy_models_seen.lock().unwrap().as_slice(),
                    &["gemini-4-neon-high", "gemini-4-neon-low"]
                );

                server.abort();
            });
        });
    }

    #[test]
    fn scoped_my_effort_suffix_routes_to_cat_base_model_and_records_request_log() {
        use axum::{body::Body, http::Request, routing::post, Router};
        use std::sync::Mutex;
        use tower::ServiceExt;

        crate::testenv::with_temp_data_dir("gemini-wire-my-effort-suffix-e2e", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let seen_requests: Arc<Mutex<Vec<(String, Value)>>> =
                    Arc::new(Mutex::new(Vec::new()));
                let seen_srv = Arc::clone(&seen_requests);

                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let addr = listener.local_addr().unwrap();
                let mock_router = Router::new().fallback(post(move |uri: Uri, body: Bytes| {
                    let seen = Arc::clone(&seen_srv);
                    async move {
                        let path_and_query = uri
                            .path_and_query()
                            .map(|pq| pq.as_str().to_owned())
                            .unwrap_or_else(|| uri.path().to_owned());
                        let parsed: Value = serde_json::from_slice(&body).unwrap_or_default();
                        seen.lock().unwrap().push((path_and_query.clone(), parsed));
                        let chunk = json!({
                            "candidates": [{"content": {"parts": [{"text": "cat-base-ok"}]}}],
                            "usageMetadata": {"promptTokenCount": 12, "candidatesTokenCount": 5}
                        });
                        let sse = format!("data: {chunk}\n\ndata: [DONE]\n\n");
                        ([(header::CONTENT_TYPE, "text/event-stream")], sse).into_response()
                    }
                }));
                let server =
                    tokio::spawn(async move { axum::serve(listener, mock_router).await.unwrap() });

                let app = App::open_for_mode(false).await.unwrap();
                let cat_conn: Connection = serde_json::from_value(json!({
                    "id": "acct-cat-base-models",
                    "label": "CAT Base",
                    "base": format!("http://{addr}"),
                    "protocol": "cat_platform",
                    "cat_key_mode": "override",
                    "key": "",
                    "models": [],
                    "cat_models": [
                        {
                            "route_id": "self-neon-base",
                            "model": "gemini-4-neon",
                            "invoke_model": "my/gemini-4-neon",
                            "wire": "gemini",
                            "source": "self_free",
                            "online": true,
                            "available": true
                        },
                        {
                            "route_id": "self-claude-base",
                            "model": "claude-sonnet-5-5",
                            "invoke_model": "my/claude-sonnet-5-5",
                            "wire": "gemini",
                            "source": "self_free",
                            "online": true,
                            "available": true
                        }
                    ],
                    "enabled": true
                }))
                .unwrap();
                crate::keychain::set(
                    &connections::cat_platform_key_ref("acct-cat-base-models"),
                    "sk-cat-base-test",
                )
                .unwrap();
                connections::persist(&[cat_conn]).unwrap();

                let router = crate::control::router(app.clone());

                // 1. GET /r/my/v1beta/models/gemini-4-neon-medium succeeds (200) instead of 404.
                let get_resp = router
                    .clone()
                    .oneshot(
                        Request::get("/r/my/v1beta/models/gemini-4-neon-medium")
                            .header("x-goog-api-key", &app.api_token)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(get_resp.status(), StatusCode::OK);
                let get_bytes = axum::body::to_bytes(get_resp.into_body(), 16384)
                    .await
                    .unwrap();
                let get_json: Value = serde_json::from_slice(&get_bytes).unwrap();
                assert_eq!(get_json["name"], "models/gemini-4-neon-medium");

                // Unrelated model family still fails closed with 404.
                let get_404 = router
                    .clone()
                    .oneshot(
                        Request::get("/r/my/v1beta/models/gemini-4-carbon-high")
                            .header("x-goog-api-key", &app.api_token)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(get_404.status(), StatusCode::NOT_FOUND);

                // 2. POST /r/my/v1beta/models/gemini-4-neon-medium:streamGenerateContent routes to
                //    /v1beta/models/my/gemini-4-neon:streamGenerateContent?alt=sse and records a LocalRecord.
                let req_body = json!({
                    "contents": [{"role": "user", "parts": [{"text": "hello neon"}]}],
                    "generationConfig": {"thinkingConfig": {"thinkingLevel": "MEDIUM"}}
                });
                let post_resp = router
                    .clone()
                    .oneshot(
                        Request::post("/r/my/v1beta/models/gemini-4-neon-medium:streamGenerateContent?alt=sse")
                            .header("x-goog-api-key", &app.api_token)
                            .header("content-type", "application/json")
                            .body(Body::from(req_body.to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(post_resp.status(), StatusCode::OK);
                let post_bytes = axum::body::to_bytes(post_resp.into_body(), 16384)
                    .await
                    .unwrap();
                assert!(String::from_utf8_lossy(&post_bytes).contains("cat-base-ok"));

                // 3. POST /r/my/v1beta/models/claude-sonnet-5-5-high:streamGenerateContent also routes cleanly.
                let claude_resp = router
                    .clone()
                    .oneshot(
                        Request::post("/r/my/v1beta/models/claude-sonnet-5-5-high:streamGenerateContent?alt=sse")
                            .header("x-goog-api-key", &app.api_token)
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "contents": [{"role": "user", "parts": [{"text": "hello claude"}]}]
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(claude_resp.status(), StatusCode::OK);
                let _ = axum::body::to_bytes(claude_resp.into_body(), 16384)
                    .await
                    .unwrap();

                let seen = seen_requests.lock().unwrap().clone();
                assert_eq!(seen.len(), 2);
                assert_eq!(
                    seen[0].0,
                    "/v1beta/models/my/gemini-4-neon:streamGenerateContent?alt=sse"
                );
                assert_eq!(
                    seen[0].1["generationConfig"]["thinkingConfig"]["thinkingLevel"],
                    "MEDIUM"
                );
                assert_eq!(
                    seen[1].0,
                    "/v1beta/models/my/claude-sonnet-5-5:streamGenerateContent?alt=sse"
                );

                // Verify LocalRecord entries were recorded in Request Logs (not dropped before trace_response).
                let mut records_found = false;
                for _ in 0..20 {
                    let recs = app.records.lock().unwrap();
                    if recs.iter().any(|r| r.model == "gemini-4-neon")
                        && recs.iter().any(|r| r.model == "claude-sonnet-5-5")
                    {
                        records_found = true;
                        break;
                    }
                    drop(recs);
                    tokio::time::sleep(Duration::from_millis(25)).await;
                }
                assert!(
                    records_found,
                    "expected Request Logs to record both gemini-4-neon and claude-sonnet-5-5"
                );

                server.abort();
            });
        });
    }
}
