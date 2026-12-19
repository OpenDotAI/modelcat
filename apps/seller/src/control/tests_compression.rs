use super::{compression, router};
use crate::state::App;
use axum::{
    body::Body,
    http::{header, HeaderMap, HeaderValue, Request, StatusCode},
    middleware,
    response::Response,
    routing::get,
    Router,
};
use flate2::read::GzDecoder;
use std::io::Read;
use std::sync::Arc;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use tower::ServiceExt;

fn gunzip(bytes: &[u8]) -> Vec<u8> {
    let mut decoder = GzDecoder::new(bytes);
    let mut out = Vec::new();
    decoder.read_to_end(&mut out).expect("valid gzip payload");
    out
}

#[test]
fn healthz_and_status_expose_deterministic_web_assets_etag() {
    crate::testenv::with_temp_data_dir("control-web-assets-etag", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let r = router(Arc::clone(&app));

                let expected = super::assets::web_assets_etag();
                assert_eq!(expected.len(), 16);
                assert!(expected.chars().all(|c| c.is_ascii_hexdigit()));
                assert_eq!(expected, super::assets::web_assets_etag());

                let healthz_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/healthz")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(healthz_resp.status(), StatusCode::OK);
                let healthz_body = axum::body::to_bytes(healthz_resp.into_body(), 1 << 20)
                    .await
                    .unwrap();
                let healthz_json: serde_json::Value =
                    serde_json::from_slice(&healthz_body).unwrap();
                assert_eq!(healthz_json["ok"], true);
                assert_eq!(healthz_json["web_assets_etag"], expected);

                let status_resp = r
                    .oneshot(
                        Request::builder()
                            .uri("/api/status")
                            .header(
                                header::AUTHORIZATION,
                                format!("Bearer {}", app.token),
                            )
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(status_resp.status(), StatusCode::OK);
                let status_body = axum::body::to_bytes(status_resp.into_body(), 4 << 20)
                    .await
                    .unwrap();
                let status_json: serde_json::Value =
                    serde_json::from_slice(&status_body).unwrap();
                assert_eq!(status_json["web_assets_etag"], expected);
            });
    });
}

#[test]
fn accepts_gzip_respects_qvalues_and_wildcards() {
    let check = |vals: &[&str]| -> bool {
        let mut h = HeaderMap::new();
        for v in vals {
            h.append(header::ACCEPT_ENCODING, HeaderValue::from_str(v).unwrap());
        }
        compression::accepts_gzip(&h)
    };

    assert!(!check(&[]));
    assert!(!check(&["br", "deflate"]));
    assert!(check(&["gzip"]));
    assert!(check(&["br, deflate, gzip"]));
    assert!(check(&["x-gzip;q=0.5"]));
    assert!(check(&["*;q=0.8"]));
    assert!(!check(&["gzip;q=0"]));
    assert!(!check(&["gzip;q=0.000, *;q=1.0"]));
    assert!(!check(&["*;q=0"]));
    assert!(check(&["br;q=1.0", "gzip;q=0.2"]));
}

#[test]
fn static_assets_serve_gzip_etag_and_304_without_compressing_png() {
    crate::testenv::with_temp_data_dir("control-static-gzip-etag", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let r = router(Arc::clone(&app));

                for path in [
                    "/",
                    "/terminal.js",
                    "/workspace.css",
                    "/workspace.js",
                    "/modelcat.svg",
                    "/vendor/xterm/xterm.js",
                ] {
                    // Uncompressed request
                    let plain_resp = r
                        .clone()
                        .oneshot(Request::builder().uri(path).body(Body::empty()).unwrap())
                        .await
                        .unwrap();
                    assert_eq!(plain_resp.status(), StatusCode::OK, "plain {path}");
                    assert!(
                        plain_resp.headers().get(header::CONTENT_ENCODING).is_none(),
                        "plain {path} must not be gzip-encoded"
                    );
                    assert_eq!(
                        plain_resp
                            .headers()
                            .get(header::CACHE_CONTROL)
                            .and_then(|v| v.to_str().ok()),
                        Some("no-cache"),
                        "plain {path} cache-control"
                    );
                    let etag = plain_resp
                        .headers()
                        .get(header::ETAG)
                        .and_then(|v| v.to_str().ok())
                        .expect("etag present")
                        .to_owned();
                    let plain_bytes = axum::body::to_bytes(plain_resp.into_body(), 8 << 20)
                        .await
                        .unwrap();

                    // Gzip request
                    let gz_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(path)
                                .header(header::ACCEPT_ENCODING, "gzip, deflate, br")
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(gz_resp.status(), StatusCode::OK, "gzip {path}");
                    assert_eq!(
                        gz_resp
                            .headers()
                            .get(header::CONTENT_ENCODING)
                            .and_then(|v| v.to_str().ok()),
                        Some("gzip"),
                        "gzip {path} content-encoding"
                    );
                    assert_eq!(
                        gz_resp
                            .headers()
                            .get(header::VARY)
                            .and_then(|v| v.to_str().ok()),
                        Some("Accept-Encoding"),
                        "gzip {path} vary"
                    );
                    assert_eq!(
                        gz_resp
                            .headers()
                            .get(header::ETAG)
                            .and_then(|v| v.to_str().ok()),
                        Some(etag.as_str()),
                        "gzip {path} etag matches"
                    );
                    let gz_bytes = axum::body::to_bytes(gz_resp.into_body(), 8 << 20)
                        .await
                        .unwrap();
                    assert!(
                        gz_bytes.len() < plain_bytes.len(),
                        "{path} gzip ({}) should be smaller than plain ({})",
                        gz_bytes.len(),
                        plain_bytes.len()
                    );
                    if plain_bytes.len() > 10_000 {
                        assert!(
                            gz_bytes.len() * 2 < plain_bytes.len(),
                            "{path} expected >50% compression, got {} -> {}",
                            plain_bytes.len(),
                            gz_bytes.len()
                        );
                    }
                    assert_eq!(
                        gunzip(&gz_bytes),
                        plain_bytes.as_ref(),
                        "gunzip({path}) must match plain body exactly"
                    );

                    // Conditional 304 Not Modified (both exact weak ETag and unprefixed form)
                    let not_mod = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(path)
                                .header(header::ACCEPT_ENCODING, "gzip")
                                .header(header::IF_NONE_MATCH, &etag)
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(not_mod.status(), StatusCode::NOT_MODIFIED, "304 {path}");
                    let not_mod_body = axum::body::to_bytes(not_mod.into_body(), 1024)
                        .await
                        .unwrap();
                    assert!(not_mod_body.is_empty(), "304 {path} body must be empty");

                    let strong_form = etag.strip_prefix("W/").unwrap_or(&etag);
                    let not_mod_strong = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(path)
                                .header(header::IF_NONE_MATCH, strong_form)
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(
                        not_mod_strong.status(),
                        StatusCode::NOT_MODIFIED,
                        "304 strong form {path}"
                    );
                }

                // Already-compressed PNG must NOT be gzip-encoded, but still supports ETag/304.
                let png_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/grain.png")
                            .header(header::ACCEPT_ENCODING, "gzip")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(png_resp.status(), StatusCode::OK);
                assert!(png_resp.headers().get(header::CONTENT_ENCODING).is_none());
                let png_etag = png_resp
                    .headers()
                    .get(header::ETAG)
                    .and_then(|v| v.to_str().ok())
                    .expect("png etag")
                    .to_owned();
                let png_304 = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/grain.png")
                            .header(header::IF_NONE_MATCH, &png_etag)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(png_304.status(), StatusCode::NOT_MODIFIED);
            });
    });
}

#[test]
fn api_status_compresses_json_with_gzip_and_preserves_plain_fallback() {
    crate::testenv::with_temp_data_dir("control-status-gzip", || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let r = router(Arc::clone(&app));

                let plain_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/api/status")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(plain_resp.status(), StatusCode::OK);
                assert!(plain_resp.headers().get(header::CONTENT_ENCODING).is_none());
                assert_eq!(
                    plain_resp
                        .headers()
                        .get(header::VARY)
                        .and_then(|v| v.to_str().ok()),
                    Some("Accept-Encoding")
                );
                let plain_bytes = axum::body::to_bytes(plain_resp.into_body(), 4 << 20)
                    .await
                    .unwrap();
                let plain_json: serde_json::Value =
                    serde_json::from_slice(&plain_bytes).expect("valid plain status json");

                let gz_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/api/status")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header(header::ACCEPT_ENCODING, "gzip")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(gz_resp.status(), StatusCode::OK);
                assert_eq!(
                    gz_resp
                        .headers()
                        .get(header::CONTENT_ENCODING)
                        .and_then(|v| v.to_str().ok()),
                    Some("gzip")
                );
                assert_eq!(
                    gz_resp
                        .headers()
                        .get(header::VARY)
                        .and_then(|v| v.to_str().ok()),
                    Some("Accept-Encoding")
                );
                let gz_bytes = axum::body::to_bytes(gz_resp.into_body(), 4 << 20)
                    .await
                    .unwrap();
                assert!(
                    gz_bytes.len() < plain_bytes.len(),
                    "/api/status gzip ({}) should be smaller than plain ({})",
                    gz_bytes.len(),
                    plain_bytes.len()
                );
                let decoded = gunzip(&gz_bytes);
                let gz_json: serde_json::Value =
                    serde_json::from_slice(&decoded).expect("valid gunzipped status json");
                assert_eq!(gz_json["version"], plain_json["version"]);
                assert_eq!(
                    gz_json["scoped_route_prefixes"],
                    plain_json["scoped_route_prefixes"]
                );
            });
    });
}

#[test]
fn gzip_middleware_never_buffers_or_compresses_sse_or_streams() {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let app = Router::new()
                .route(
                    "/sse",
                    get(|| async {
                        let (tx, rx) = mpsc::channel::<Result<String, std::io::Error>>(4);
                        tokio::spawn(async move {
                            let _ = tx.send(Ok("data: hello-1\n\n".repeat(40))).await;
                            let _ = tx.send(Ok("data: hello-2\n\n".repeat(40))).await;
                        });
                        Response::builder()
                            .status(StatusCode::OK)
                            .header(header::CONTENT_TYPE, "text/event-stream")
                            .body(Body::from_stream(ReceiverStream::new(rx)))
                            .unwrap()
                    }),
                )
                .route(
                    "/stream-json",
                    get(|| async {
                        let (tx, rx) = mpsc::channel::<Result<String, std::io::Error>>(4);
                        tokio::spawn(async move {
                            let _ = tx.send(Ok(format!("{{\"pad\":\"{}\"}}", "x".repeat(512)))).await;
                        });
                        Response::builder()
                            .status(StatusCode::OK)
                            .header(header::CONTENT_TYPE, "application/json")
                            .body(Body::from_stream(ReceiverStream::new(rx)))
                            .unwrap()
                    }),
                )
                .layer(middleware::from_fn(compression::gzip_control_middleware));

            for path in ["/sse", "/stream-json"] {
                let resp = app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(path)
                            .header(header::ACCEPT_ENCODING, "gzip")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp.status(), StatusCode::OK, "path {path}");
                assert!(
                    resp.headers().get(header::CONTENT_ENCODING).is_none(),
                    "streaming path {path} must never be gzip-encoded"
                );
                let body = axum::body::to_bytes(resp.into_body(), 1 << 20)
                    .await
                    .unwrap();
                assert!(!body.is_empty());
                if path == "/sse" {
                    let text = std::str::from_utf8(&body).expect("plain utf8 sse");
                    assert!(text.contains("data: hello-1\n\n"));
                    assert!(text.contains("data: hello-2\n\n"));
                }
            }
        });
}

#[test]
fn append_vary_accept_encoding_preserves_multiple_and_non_utf8_headers_without_duplicates() {
    // Multiple existing Vary headers must all be preserved alongside Accept-Encoding.
    let mut headers = HeaderMap::new();
    headers.append(header::VARY, HeaderValue::from_static("Origin"));
    headers.append(header::VARY, HeaderValue::from_static("Authorization"));
    compression::append_vary_accept_encoding(&mut headers);
    let values: Vec<Vec<u8>> = headers
        .get_all(header::VARY)
        .iter()
        .map(|v| v.as_bytes().to_vec())
        .collect();
    assert_eq!(
        values,
        vec![
            b"Origin".to_vec(),
            b"Authorization".to_vec(),
            b"Accept-Encoding".to_vec()
        ]
    );

    // Calling again must NOT duplicate Accept-Encoding.
    compression::append_vary_accept_encoding(&mut headers);
    let values_after: Vec<Vec<u8>> = headers
        .get_all(header::VARY)
        .iter()
        .map(|v| v.as_bytes().to_vec())
        .collect();
    assert_eq!(values_after, values);

    // Non-UTF-8 Vary header must also be preserved verbatim alongside Accept-Encoding.
    let mut non_utf8 = HeaderMap::new();
    let raw_non_utf8 = HeaderValue::from_bytes(b"X-Custom-\xFF").unwrap();
    non_utf8.append(header::VARY, raw_non_utf8);
    compression::append_vary_accept_encoding(&mut non_utf8);
    let non_utf8_vals: Vec<&[u8]> = non_utf8
        .get_all(header::VARY)
        .iter()
        .map(HeaderValue::as_bytes)
        .collect();
    assert_eq!(
        non_utf8_vals,
        vec![b"X-Custom-\xFF".as_slice(), b"Accept-Encoding".as_slice()]
    );

    // Wildcard `*` or comma-separated `accept-encoding` must not append another value.
    let mut star = HeaderMap::new();
    star.append(header::VARY, HeaderValue::from_static("*"));
    compression::append_vary_accept_encoding(&mut star);
    assert_eq!(star.get_all(header::VARY).iter().count(), 1);

    let mut combined = HeaderMap::new();
    combined.append(
        header::VARY,
        HeaderValue::from_static("Origin, accept-encoding"),
    );
    compression::append_vary_accept_encoding(&mut combined);
    assert_eq!(combined.get_all(header::VARY).iter().count(), 1);
}

struct FailingExactBody;

impl axum::body::HttpBody for FailingExactBody {
    type Data = axum::body::Bytes;
    type Error = std::io::Error;

    fn poll_frame(
        self: std::pin::Pin<&mut Self>,
        _cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Result<hyper::body::Frame<Self::Data>, Self::Error>>> {
        std::task::Poll::Ready(Some(Err(std::io::Error::other(
            "injected body read failure",
        ))))
    }

    fn size_hint(&self) -> hyper::body::SizeHint {
        hyper::body::SizeHint::with_exact(256)
    }
}

#[test]
fn gzip_middleware_returns_500_without_stale_headers_on_body_error() {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let app = Router::new()
                .route(
                    "/fail-body",
                    get(|| async {
                        Response::builder()
                            .status(StatusCode::OK)
                            .header(header::CONTENT_TYPE, "application/json")
                            .header(header::CONTENT_LENGTH, "256")
                            .body(Body::new(FailingExactBody))
                            .unwrap()
                    }),
                )
                .layer(middleware::from_fn(compression::gzip_control_middleware));

            let resp = app
                .oneshot(
                    Request::builder()
                        .uri("/fail-body")
                        .header(header::ACCEPT_ENCODING, "gzip")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();

            assert_eq!(resp.status(), StatusCode::INTERNAL_SERVER_ERROR);
            assert!(
                matches!(
                    resp.headers()
                        .get(header::CONTENT_LENGTH)
                        .and_then(|v| v.to_str().ok()),
                    None | Some("0")
                ),
                "must not leak stale Content-Length from original 200 response, got {:?}",
                resp.headers().get(header::CONTENT_LENGTH)
            );
            assert!(
                resp.headers().get(header::CONTENT_TYPE).is_none(),
                "must not leak original 200 Content-Type on 500 error response"
            );
            assert!(
                resp.headers().get(header::CONTENT_ENCODING).is_none(),
                "must not set Content-Encoding on 500 error response"
            );
            let body = axum::body::to_bytes(resp.into_body(), 1024).await.unwrap();
            assert!(body.is_empty());
        });
}
