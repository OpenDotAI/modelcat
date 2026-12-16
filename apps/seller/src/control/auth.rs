use crate::state::App;
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;
use std::sync::Arc;

fn extract_query_key(query: Option<&str>) -> Option<String> {
    let q = query?;
    let parsed = reqwest::Url::parse(&format!("http://localhost/?{q}")).ok()?;
    parsed
        .query_pairs()
        .find(|(k, _)| k == "key")
        .map(|(_, v)| v.into_owned())
}

pub(super) async fn auth(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    request: axum::extract::Request,
    next: Next,
) -> Response {
    // No browser page on a different origin may drive the node, even if it guesses a local port.
    if let Some(origin) = headers.get("origin") {
        let host = headers
            .get("host")
            .and_then(|h| h.to_str().ok())
            .unwrap_or("");
        let ok = origin
            .to_str()
            .ok()
            .and_then(|o| reqwest::Url::parse(o).ok())
            .is_some_and(|u| {
                u.host_str().is_some()
                    && format!(
                        "{}:{}",
                        u.host_str().unwrap(),
                        u.port_or_known_default().unwrap_or(80)
                    ) == host
            });
        if !ok {
            return StatusCode::FORBIDDEN.into_response();
        }
    }
    let path = request.uri().path();
    let local_api =
        path.starts_with("/v1/") || path.starts_with("/v1beta/") || path.starts_with("/r/");
    let presented: String = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::to_owned)
        .or_else(|| {
            local_api
                .then(|| {
                    headers
                        .get("x-goog-api-key")
                        .and_then(|v| v.to_str().ok())
                        .map(str::to_owned)
                })
                .flatten()
        })
        .or_else(|| {
            local_api
                .then(|| {
                    headers
                        .get("x-api-key")
                        .and_then(|v| v.to_str().ok())
                        .map(str::to_owned)
                })
                .flatten()
        })
        .or_else(|| {
            if local_api {
                extract_query_key(request.uri().query())
            } else {
                None
            }
        })
        .unwrap_or_default();
    use sha2::{Digest, Sha256};
    let a = Sha256::digest(presented.as_bytes());
    let expected = if local_api {
        &app.api_token
    } else {
        &app.token
    };
    let b = Sha256::digest(expected.as_bytes());
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    if diff != 0 {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    next.run(request).await
}
pub(super) fn error(e: impl std::fmt::Display) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({"error":e.to_string()})),
    )
        .into_response()
}

pub(super) fn verify_control_bearer_header(headers: &HeaderMap, expected: &str) -> bool {
    let Some(presented) = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
    else {
        return false;
    };
    use sha2::{Digest, Sha256};
    let a = Sha256::digest(presented.as_bytes());
    let b = Sha256::digest(expected.as_bytes());
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}
