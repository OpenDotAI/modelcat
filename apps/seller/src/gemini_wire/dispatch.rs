use super::{
    response::{build_ok_response, gemini_error, gemini_rate_limited},
    upstream::{send_upstream_attempt, UpstreamAttemptContext},
    CAT_GEMINI_SUPPORTED_METHODS, SUPPORTED_METHODS,
};
use crate::{
    connection_pool::{parse_retry_after, PoolCandidate, MAX_FAILOVER_ATTEMPTS},
    connections::{self, Connection, Protocol},
    state::{now, App, LocalRecord},
};
use asale_client_core::pool::UpstreamErrorKind;
use axum::{
    body::Bytes,
    extract::{Path, State},
    http::{header, HeaderMap, HeaderValue, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};
use uuid::Uuid;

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

pub(super) fn parse_action_path(rest: &str) -> Option<(&str, &str)> {
    let trimmed = rest.trim_start_matches('/');
    let (model_part, method) = trimmed.rsplit_once(':')?;
    if model_part.is_empty() || method.is_empty() {
        return None;
    }
    Some((model_part, method))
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
    let stripped = super::strip_gemini_model_prefix(raw_model_part);
    if stripped.is_empty() {
        return gemini_error(
            StatusCode::NOT_FOUND,
            "NOT_FOUND",
            "Expected /v1beta/models/<model>:<method>",
        );
    }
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
        let attempt_ctx = UpstreamAttemptContext {
            app: &app,
            http: &http,
            endpoints: &endpoints,
            target_model: &target_model,
            method,
            is_stream,
            body: &body,
            body_json: &body_json,
        };
        let Some(send_result) = send_upstream_attempt(&attempt_ctx, &mut conn).await else {
            continue;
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

        return connections::trace_response(
            app.clone(),
            record,
            trace,
            build_ok_response(
                upstream,
                status,
                is_antigravity,
                is_stream,
                is_count_tokens,
                want_sse,
            ),
        )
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
