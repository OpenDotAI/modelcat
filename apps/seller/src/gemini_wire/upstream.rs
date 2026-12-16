use super::response::gemini_error;
use crate::{
    connections::{antigravity, gemini, Connection, Protocol},
    state::{AntigravityEndpoints, App},
};
use asale_client_core::pool::UpstreamErrorKind;
use axum::{
    body::Bytes,
    http::{header, StatusCode},
    response::Response,
};
use serde_json::{json, Value};
use std::time::Duration;
use uuid::Uuid;

pub(super) struct UpstreamAttemptContext<'a> {
    pub(super) app: &'a App,
    pub(super) http: &'a reqwest::Client,
    pub(super) endpoints: &'a AntigravityEndpoints,
    pub(super) target_model: &'a str,
    pub(super) method: &'a str,
    pub(super) is_stream: bool,
    pub(super) body: &'a Bytes,
    pub(super) body_json: &'a Value,
}

fn build_antigravity_count_tokens_body(
    body: &Value,
    model: &str,
    project: &str,
) -> Result<Vec<u8>, serde_json::Error> {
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

pub(super) async fn send_upstream_attempt(
    ctx: &UpstreamAttemptContext<'_>,
    conn: &mut Connection,
) -> Option<Result<(reqwest::Response, String, u64), (UpstreamErrorKind, Response)>> {
    match conn.protocol {
        Protocol::Antigravity => Some(send_antigravity_attempt(ctx, conn).await),
        Protocol::GeminiApiKey => Some(send_gemini_api_key_attempt(ctx, conn).await),
        _ => None,
    }
}

async fn send_antigravity_attempt(
    ctx: &UpstreamAttemptContext<'_>,
    conn: &mut Connection,
) -> Result<(reqwest::Response, String, u64), (UpstreamErrorKind, Response)> {
    let fresh_res = antigravity::ensure_fresh(ctx.app, &conn.id, false, ctx.endpoints).await;
    let fresh = match fresh_res {
        Ok(fresh) => fresh,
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
            return Err((kind, gemini_error(status, rpc_status, format!("{err:#}"))));
        }
    };
    *conn = fresh;

    let (updated, project) = match antigravity::ensure_project(ctx.app, &conn.id, ctx.endpoints).await
    {
        Ok(pair) => pair,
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
            return Err((
                kind,
                gemini_error(
                    status,
                    if is_auth {
                        "UNAUTHENTICATED"
                    } else {
                        "UNAVAILABLE"
                    },
                    format!("{err:#}"),
                ),
            ));
        }
    };
    *conn = updated;

    let req_url = if ctx.method == "countTokens" {
        asale_client_core::antigravity::count_tokens_url_at(&ctx.endpoints.inference_base)
    } else {
        asale_client_core::antigravity::url_at(&ctx.endpoints.inference_base, ctx.is_stream)
    };
    let payload_res = if ctx.method == "countTokens" {
        build_antigravity_count_tokens_body(ctx.body_json, ctx.target_model, &project)
            .map_err(anyhow::Error::from)
    } else {
        asale_client_core::antigravity::request(
            ctx.body,
            ctx.target_model,
            &project,
            &Uuid::new_v4().simple().to_string(),
        )
    };
    let wrapped = match payload_res {
        Ok(wrapped) => wrapped,
        Err(err) => {
            return Err((
                UpstreamErrorKind::ServerError,
                gemini_error(
                    StatusCode::BAD_REQUEST,
                    "INVALID_ARGUMENT",
                    format!("Failed to build Antigravity request: {err}"),
                ),
            ));
        }
    };

    let bytes_out = wrapped.len() as u64;
    let ua = asale_client_core::antigravity::user_agent();
    let endpoint_auth = reqwest::Url::parse(&req_url)
        .ok()
        .map(|u| u.authority().to_owned())
        .unwrap_or_default();

    let first = send_antigravity(
        ctx.http,
        &req_url,
        &conn.key,
        &ua,
        wrapped.clone(),
        ctx.is_stream,
    )
    .await;
    match first {
        Ok(resp) if resp.status() == StatusCode::UNAUTHORIZED => {
            // Single forced token refresh retry on the same account.
            match antigravity::ensure_fresh(ctx.app, &conn.id, true, ctx.endpoints).await {
                Ok(refreshed) => {
                    *conn = refreshed;
                    match send_antigravity(
                        ctx.http,
                        &req_url,
                        &conn.key,
                        &ua,
                        wrapped,
                        ctx.is_stream,
                    )
                    .await
                    {
                        Ok(retry_resp) => Ok((retry_resp, endpoint_auth, bytes_out)),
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

async fn send_gemini_api_key_attempt(
    ctx: &UpstreamAttemptContext<'_>,
    conn: &Connection,
) -> Result<(reqwest::Response, String, u64), (UpstreamErrorKind, Response)> {
    match gemini::endpoint_url(&conn.base, ctx.target_model, ctx.method, ctx.is_stream) {
        Err(err) => Err((
            UpstreamErrorKind::ServerError,
            gemini_error(StatusCode::BAD_REQUEST, "INVALID_ARGUMENT", err.to_string()),
        )),
        Ok(url) => {
            let endpoint_auth = url.authority().to_owned();
            let bytes_out = ctx.body.len() as u64;
            let mut req = ctx
                .http
                .post(url)
                .header("x-goog-api-key", &conn.key)
                .header(header::CONTENT_TYPE, "application/json")
                .body(ctx.body.clone());
            if !ctx.is_stream {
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
