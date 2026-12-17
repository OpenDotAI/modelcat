use axum::{
    body::{Body, HttpBody},
    http::{header, HeaderMap, HeaderValue, Method, Request, StatusCode},
    middleware::Next,
    response::Response,
};
use flate2::{write::GzEncoder, Compression};
use std::io::Write;

const MIN_GZIP_BYTES: u64 = 128;
const MAX_GZIP_BYTES: usize = 16 << 20;

pub(super) fn accepts_gzip(headers: &HeaderMap) -> bool {
    let mut explicit_gzip: Option<f32> = None;
    let mut wildcard: Option<f32> = None;

    for raw in headers.get_all(header::ACCEPT_ENCODING) {
        let Ok(value) = raw.to_str() else {
            continue;
        };
        for item in value.split(',') {
            let mut parts = item.trim().split(';');
            let Some(coding) = parts.next().map(str::trim) else {
                continue;
            };
            if coding.is_empty() {
                continue;
            }
            let mut q: f32 = 1.0;
            for param in parts {
                let param = param.trim();
                if let Some((k, v)) = param.split_once('=') {
                    if k.trim().eq_ignore_ascii_case("q") {
                        q = match v.trim().parse::<f32>() {
                            Ok(parsed) if parsed.is_finite() && (0.0..=1.0).contains(&parsed) => {
                                parsed
                            }
                            _ => 0.0,
                        };
                    }
                }
            }
            if coding.eq_ignore_ascii_case("gzip") || coding.eq_ignore_ascii_case("x-gzip") {
                explicit_gzip = Some(explicit_gzip.map_or(q, |prev| prev.max(q)));
            } else if coding == "*" {
                wildcard = Some(wildcard.map_or(q, |prev| prev.max(q)));
            }
        }
    }

    explicit_gzip.or(wildcard).unwrap_or(0.0) > 0.0
}

pub(super) fn gzip_bytes(input: &[u8]) -> Option<Vec<u8>> {
    let mut encoder = GzEncoder::new(
        Vec::with_capacity(input.len() / 2),
        Compression::default(),
    );
    encoder.write_all(input).ok()?;
    encoder.finish().ok()
}

pub(super) fn append_vary_accept_encoding(headers: &mut HeaderMap) {
    let already_covered = headers.get_all(header::VARY).iter().any(|val| {
        val.to_str().is_ok_and(|s| {
            s.split(',').any(|token| {
                let t = token.trim();
                t == "*" || t.eq_ignore_ascii_case("accept-encoding")
            })
        })
    });
    if already_covered {
        return;
    }
    if let Some(existing) = headers.get(header::VARY).and_then(|v| v.to_str().ok()) {
        let merged = format!("{existing}, Accept-Encoding");
        if let Ok(val) = HeaderValue::from_str(&merged) {
            headers.insert(header::VARY, val);
            return;
        }
    }
    headers.insert(header::VARY, HeaderValue::from_static("Accept-Encoding"));
}

fn is_compressible_content_type(content_type: &str) -> bool {
    let mime = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if mime == "text/event-stream" {
        return false;
    }
    matches!(
        mime.as_str(),
        "application/json"
            | "application/problem+json"
            | "application/javascript"
            | "text/javascript"
            | "text/html"
            | "text/css"
            | "text/plain"
            | "image/svg+xml"
    )
}

/// Scoped gzip compression middleware for buffered JSON / text control responses.
///
/// Explicitly skips:
/// - WebSocket upgrades (`Upgrade` header or `101 Switching Protocols`)
/// - SSE / streaming bodies (`text/event-stream` or bodies without an exact `size_hint`)
/// - Already-encoded, binary, tiny (< 128 B), or oversized (> 16 MiB) responses
pub(super) async fn gzip_control_middleware(req: Request<Body>, next: Next) -> Response {
    if req.method() == Method::HEAD || req.headers().contains_key(header::UPGRADE) {
        return next.run(req).await;
    }
    let client_accepts_gzip = accepts_gzip(req.headers());
    let mut response = next.run(req).await;

    let status = response.status();
    if status.is_informational()
        || status == StatusCode::NO_CONTENT
        || status == StatusCode::NOT_MODIFIED
    {
        return response;
    }
    if response.headers().contains_key(header::CONTENT_ENCODING)
        || response.headers().contains_key(header::UPGRADE)
    {
        return response;
    }
    let Some(content_type) = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
    else {
        return response;
    };
    if !is_compressible_content_type(content_type) {
        return response;
    }

    // Only compress bounded in-memory responses; streaming/SSE bodies have exact() == None.
    let Some(exact_len) = response.body().size_hint().exact() else {
        return response;
    };
    if exact_len < MIN_GZIP_BYTES || exact_len > MAX_GZIP_BYTES as u64 {
        return response;
    }

    append_vary_accept_encoding(response.headers_mut());
    if !client_accepts_gzip {
        return response;
    }

    let (mut parts, body) = response.into_parts();
    let Ok(bytes) = axum::body::to_bytes(body, MAX_GZIP_BYTES).await else {
        return Response::from_parts(parts, Body::empty());
    };
    if let Some(compressed) = gzip_bytes(&bytes) {
        if compressed.len() < bytes.len() {
            parts.headers.insert(
                header::CONTENT_ENCODING,
                HeaderValue::from_static("gzip"),
            );
            parts
                .headers
                .insert(header::CONTENT_LENGTH, HeaderValue::from(compressed.len()));
            return Response::from_parts(parts, Body::from(compressed));
        }
    }
    Response::from_parts(parts, Body::from(bytes))
}
