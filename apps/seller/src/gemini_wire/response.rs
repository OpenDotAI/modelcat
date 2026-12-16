use axum::{
    body::Body,
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;

pub(super) fn gemini_error(
    status: StatusCode,
    rpc_status: &str,
    message: impl Into<String>,
) -> Response {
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

pub(super) fn gemini_rate_limited(
    retry_after_secs: Option<i64>,
    message: impl Into<String>,
) -> Response {
    let mut resp = gemini_error(StatusCode::TOO_MANY_REQUESTS, "RESOURCE_EXHAUSTED", message);
    if let Some(secs) = retry_after_secs {
        if let Ok(val) = HeaderValue::from_str(&secs.max(1).to_string()) {
            resp.headers_mut().insert(header::RETRY_AFTER, val);
        }
    }
    resp
}

pub(super) async fn build_ok_response(
    upstream: reqwest::Response,
    status: StatusCode,
    is_antigravity: bool,
    is_stream: bool,
    is_count_tokens: bool,
    want_sse: bool,
) -> Result<Response, Response> {
    if is_antigravity {
        if is_stream {
            let unwrapped_stream = asale_client_core::gemini::stream(upstream, true);
            let mut response = (status, Body::from_stream(unwrapped_stream)).into_response();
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
        let mut response = (status, Body::from_stream(upstream.bytes_stream())).into_response();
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
}
