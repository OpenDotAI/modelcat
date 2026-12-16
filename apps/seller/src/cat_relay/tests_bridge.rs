use std::collections::HashMap as StdHashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::handshake::server::{
    ErrorResponse, Request as WsRequest, Response as WsResponse,
};
use tokio_tungstenite::tungstenite::Message;

use super::*;

pub(super) struct EnvRestore(Vec<(&'static str, Option<std::ffi::OsString>)>);

impl EnvRestore {
    pub(super) fn capture(keys: &[&'static str]) -> Self {
        Self(keys.iter().map(|&k| (k, std::env::var_os(k))).collect())
    }
}

impl Drop for EnvRestore {
    fn drop(&mut self) {
        for (k, v) in &self.0 {
            match v {
                Some(val) => std::env::set_var(k, val),
                None => std::env::remove_var(k),
            }
        }
    }
}

#[derive(Clone)]
pub(super) struct MockCatState {
    pub(super) expected_token: String,
    pub(super) target_map: Arc<StdHashMap<String, SocketAddr>>,
    pub(super) blocked_targets: Arc<Vec<String>>,
    pub(super) unavailable_regions: Arc<Vec<String>>,
    pub(super) recorded_queries: Arc<Mutex<Vec<(String, Option<String>, Option<String>)>>>,
    pub(super) tunnel_hits: Arc<AtomicUsize>,
}

pub(super) async fn spawn_mock_cat_gateway(
    state: MockCatState,
) -> (SocketAddr, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                break;
            };
            let conn_state = state.clone();
            tokio::spawn(async move {
                let mut stream = stream;
                let mut peek_buf = [0u8; 256];
                if let Ok(n) = stream.peek(&mut peek_buf).await {
                    let preview = String::from_utf8_lossy(&peek_buf[..n]);
                    if preview.starts_with("GET /market/api/egress/profile") {
                        let mut discard = [0u8; 2048];
                        let _ = stream.read(&mut discard).await;
                        let _ = stream
                            .write_all(
                                b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                            )
                            .await;
                        let _ = stream.shutdown().await;
                        return;
                    }
                }

                let chosen_target: Arc<Mutex<Option<SocketAddr>>> = Arc::new(Mutex::new(None));
                let chosen_cb = Arc::clone(&chosen_target);
                let cb = move |req: &WsRequest, resp: WsResponse| -> Result<WsResponse, ErrorResponse> {
                    let make_err = |code: u16, body: &str| -> ErrorResponse {
                        tokio_tungstenite::tungstenite::http::Response::builder()
                            .status(code)
                            .body(Some(body.to_owned()))
                            .unwrap()
                    };
                    let auth = req
                        .headers()
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    if auth != format!("Bearer {}", conn_state.expected_token) {
                        return Err(make_err(401, "bad token"));
                    }
                    let uri = req.uri();
                    if uri.path() != "/market/relay/tunnel" {
                        return Err(make_err(404, "not found"));
                    }
                    let parsed = reqwest::Url::parse(&format!(
                        "http://127.0.0.1{}",
                        uri.path_and_query().map(|pq| pq.as_str()).unwrap_or("/")
                    ))
                    .unwrap();
                    let mut target = String::new();
                    let mut account = None;
                    let mut region = None;
                    for (k, v) in parsed.query_pairs() {
                        match k.as_ref() {
                            "target" => target = v.into_owned(),
                            "account" => account = Some(v.into_owned()),
                            "region" => region = Some(v.into_owned()),
                            _ => {}
                        }
                    }
                    conn_state.recorded_queries.lock().unwrap().push((
                        target.clone(),
                        account,
                        region.clone(),
                    ));

                    if let Some(ref reg) = region {
                        if conn_state.unavailable_regions.iter().any(|r| r == reg) {
                            return Err(make_err(503, "region_unavailable"));
                        }
                    }
                    if conn_state.blocked_targets.iter().any(|b| b == &target) {
                        return Err(make_err(403, "domain not allowlisted"));
                    }
                    let Some(&mapped_addr) = conn_state.target_map.get(&target) else {
                        return Err(make_err(502, "egress dial failed"));
                    };
                    *chosen_cb.lock().unwrap() = Some(mapped_addr);
                    conn_state.tunnel_hits.fetch_add(1, Ordering::SeqCst);
                    Ok(resp)
                };

                let Ok(ws) = tokio_tungstenite::accept_hdr_async(stream, cb).await else {
                    return;
                };
                let mapped = *chosen_target.lock().unwrap();
                if let Some(mapped) = mapped {
                    proxy_ws_to_tcp(ws, mapped).await;
                }
            });
        }
    });
    (addr, handle)
}

async fn proxy_ws_to_tcp(
    ws: tokio_tungstenite::WebSocketStream<TcpStream>,
    target: SocketAddr,
) {
    let (mut ws_sink, mut ws_stream) = ws.split();
    let Ok(mut tcp) = TcpStream::connect(target).await else {
        let _ = ws_sink.send(Message::Close(None)).await;
        return;
    };
    let (mut tcp_read, mut tcp_write) = tcp.split();
    let mut buf = vec![0u8; 16 * 1024];
    loop {
        tokio::select! {
            read_res = tcp_read.read(&mut buf) => {
                match read_res {
                    Ok(0) | Err(_) => {
                        let _ = ws_sink.send(Message::Close(None)).await;
                        break;
                    }
                    Ok(n) => {
                        if ws_sink.send(Message::Binary(buf[..n].to_vec())).await.is_err() {
                            break;
                        }
                    }
                }
            }
            ws_msg = ws_stream.next() => {
                match ws_msg {
                    Some(Ok(Message::Binary(data))) => {
                        if tcp_write.write_all(&data).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => {
                        let _ = tcp_write.shutdown().await;
                        break;
                    }
                    Some(Ok(_)) => {}
                }
            }
        }
    }
}

pub(super) async fn spawn_echo_target() -> (SocketAddr, Arc<AtomicUsize>, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let hits = Arc::new(AtomicUsize::new(0));
    let hits_bg = Arc::clone(&hits);
    let handle = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            hits_bg.fetch_add(1, Ordering::SeqCst);
            tokio::spawn(async move {
                let mut buf = [0u8; 4096];
                if let Ok(n) = socket.read(&mut buf).await {
                    if n > 0 {
                        let mut resp = b"ECHO:".to_vec();
                        resp.extend_from_slice(&buf[..n]);
                        let _ = socket.write_all(&resp).await;
                    }
                }
                let _ = socket.shutdown().await;
            });
        }
    });
    (addr, hits, handle)
}

pub(super) async fn spawn_http_target(
    body: &'static str,
) -> (SocketAddr, Arc<AtomicUsize>, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let hits = Arc::new(AtomicUsize::new(0));
    let hits_bg = Arc::clone(&hits);
    let handle = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            hits_bg.fetch_add(1, Ordering::SeqCst);
            tokio::spawn(async move {
                let mut buf = [0u8; 4096];
                let _ = socket.read(&mut buf).await;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = socket.write_all(resp.as_bytes()).await;
                let _ = socket.shutdown().await;
            });
        }
    });
    (addr, hits, handle)
}

#[test]
fn validates_gateway_url_region_and_ws_query() {
    assert_eq!(
        validate_gateway_url("https://token.opendot.pro/").unwrap(),
        "https://token.opendot.pro"
    );
    assert_eq!(
        validate_gateway_url("http://127.0.0.1:8080").unwrap(),
        "http://127.0.0.1:8080"
    );
    assert!(validate_gateway_url("http://token.opendot.pro").is_err());
    assert!(validate_gateway_url("https://user:pass@token.opendot.pro").is_err());
    assert!(validate_gateway_url("https://token.opendot.pro/path").is_err());
    assert!(validate_gateway_url("https://token.opendot.pro?foo=1").is_err());

    assert_eq!(normalize_region(Some(" SG ")).unwrap().as_deref(), Some("sg"));
    assert_eq!(normalize_region(Some("   ")).unwrap(), None);
    assert!(normalize_region(Some("sg/us")).is_err());

    let ws = build_tunnel_ws_url(
        "https://token.opendot.pro/",
        "oauth2.googleapis.com:443",
        Some("slot-a"),
        Some("SG"),
    )
    .unwrap();
    assert_eq!(
        ws,
        "wss://token.opendot.pro/market/relay/tunnel?target=oauth2.googleapis.com%3A443&account=slot-a&region=sg"
    );
    assert!(is_valid_cat_relay_key_ref(&cat_relay_key_ref("conn_123-abc")));
    assert!(!is_valid_cat_relay_key_ref("node.binding"));
}

#[tokio::test]
async fn connect_tunnel_passes_raw_stream_and_forwards_region_and_slot() {
    let (echo_addr, echo_hits, echo_handle) = spawn_echo_target().await;
    let mut target_map = StdHashMap::new();
    target_map.insert("oauth2.googleapis.com:443".to_owned(), echo_addr);

    let recorded = Arc::new(Mutex::new(Vec::new()));
    let tunnel_hits = Arc::new(AtomicUsize::new(0));
    let cat_state = MockCatState {
        expected_token: "sk-cat-valid".into(),
        target_map: Arc::new(target_map),
        blocked_targets: Arc::new(vec!["evil.example:443".into()]),
        unavailable_regions: Arc::new(vec!["mars".into()]),
        recorded_queries: Arc::clone(&recorded),
        tunnel_hits: Arc::clone(&tunnel_hits),
    };

    let (cat_addr, cat_handle) = spawn_mock_cat_gateway(cat_state).await;

    let manager = CatRelayManager::new();
    let gateway_url = format!("http://{cat_addr}");
    let proxy_url = manager
        .ensure_proxy(&gateway_url, "sk-cat-valid", Some("sg"), Some("acct-1"))
        .await
        .unwrap();
    // Second call with identical key reuses the exact same loopback bridge.
    let proxy_url_2 = manager
        .ensure_proxy(&gateway_url, "sk-cat-valid", Some("SG"), Some("acct-1"))
        .await
        .unwrap();
    assert_eq!(proxy_url, proxy_url_2);
    assert_eq!(manager.active_bridge_count(), 1);

    let bridge_addr: SocketAddr = proxy_url.strip_prefix("http://").unwrap().parse().unwrap();
    let mut client = TcpStream::connect(bridge_addr).await.unwrap();
    client
        .write_all(b"CONNECT oauth2.googleapis.com:443 HTTP/1.1\r\nHost: oauth2.googleapis.com:443\r\n\r\n")
        .await
        .unwrap();

    let mut resp_buf = [0u8; 256];
    let n = client.read(&mut resp_buf).await.unwrap();
    let head = String::from_utf8_lossy(&resp_buf[..n]);
    assert!(
        head.starts_with("HTTP/1.1 200 Connection Established\r\n\r\n"),
        "unexpected CONNECT response: {head:?}"
    );

    // Send synthetic opaque TLS-like bytes through the zero-MITM binary tunnel.
    client.write_all(b"\x16\x03\x01hello-tls").await.unwrap();
    let mut payload = Vec::new();
    client.read_to_end(&mut payload).await.unwrap();
    assert_eq!(payload, b"ECHO:\x16\x03\x01hello-tls");

    assert_eq!(tunnel_hits.load(Ordering::SeqCst), 1);
    assert_eq!(echo_hits.load(Ordering::SeqCst), 1);
    let queries = recorded.lock().unwrap().clone();
    assert_eq!(
        queries,
        vec![(
            "oauth2.googleapis.com:443".to_owned(),
            Some("acct-1".to_owned()),
            Some("sg".to_owned())
        )]
    );

    manager.shutdown();
    assert_eq!(manager.active_bridge_count(), 0);
    cat_handle.abort();
    echo_handle.abort();
}

#[tokio::test]
async fn cat_403_503_and_unreachable_fail_closed_with_zero_direct_or_env_proxy_hits() {
    let _lock = crate::codex_catalog::HOME_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let _restore = EnvRestore::capture(&[
        "HTTPS_PROXY",
        "HTTP_PROXY",
        "https_proxy",
        "http_proxy",
        "ALL_PROXY",
    ]);

    let decoy_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let decoy_addr = decoy_listener.local_addr().unwrap();
    let decoy_hits = Arc::new(AtomicUsize::new(0));
    let decoy_hits_bg = Arc::clone(&decoy_hits);
    let decoy_handle = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = decoy_listener.accept().await else {
                break;
            };
            let hits = Arc::clone(&decoy_hits_bg);
            tokio::spawn(async move {
                let mut buf = [0u8; 4096];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                let req_head = String::from_utf8_lossy(&buf[..n]);
                // Ignore unrelated background NpmVersion probes from concurrent tests in the same process.
                if !req_head.contains("registry.npmjs.org") {
                    hits.fetch_add(1, Ordering::SeqCst);
                }
                let body = r#"{"ip":"198.51.100.77"}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = socket.write_all(resp.as_bytes()).await;
                let _ = socket.shutdown().await;
            });
        }
    });
    let decoy_url = format!("http://{decoy_addr}");
    std::env::set_var("HTTPS_PROXY", &decoy_url);
    std::env::set_var("HTTP_PROXY", &decoy_url);
    std::env::set_var("https_proxy", &decoy_url);
    std::env::set_var("http_proxy", &decoy_url);

    let cat_state = MockCatState {
        expected_token: "sk-cat-valid".into(),
        target_map: Arc::new(StdHashMap::new()),
        blocked_targets: Arc::new(vec!["blocked.example:443".into()]),
        unavailable_regions: Arc::new(vec!["my".into()]),
        recorded_queries: Arc::new(Mutex::new(Vec::new())),
        tunnel_hits: Arc::new(AtomicUsize::new(0)),
    };
    let (cat_addr, cat_handle) = spawn_mock_cat_gateway(cat_state).await;

    let manager = CatRelayManager::new();
    let gateway_url = format!("http://{cat_addr}");

    // 1) CAT 403 domain rejection -> 403 Forbidden
    let proxy_403 = manager
        .ensure_proxy(&gateway_url, "sk-cat-valid", Some("sg"), None)
        .await
        .unwrap();
    let addr_403: SocketAddr = proxy_403.strip_prefix("http://").unwrap().parse().unwrap();
    let mut s = TcpStream::connect(addr_403).await.unwrap();
    s.write_all(b"CONNECT blocked.example:443 HTTP/1.1\r\nHost: blocked.example:443\r\n\r\n")
        .await
        .unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).await.unwrap();
    assert!(out.starts_with("HTTP/1.1 403 Forbidden\r\n"), "got: {out:?}");

    // 2) CAT 503 region_unavailable -> 503 Service Unavailable (never falls back!)
    let proxy_503 = manager
        .ensure_proxy(&gateway_url, "sk-cat-valid", Some("my"), None)
        .await
        .unwrap();
    let addr_503: SocketAddr = proxy_503.strip_prefix("http://").unwrap().parse().unwrap();
    let mut s = TcpStream::connect(addr_503).await.unwrap();
    s.write_all(b"CONNECT oauth2.googleapis.com:443 HTTP/1.1\r\nHost: oauth2.googleapis.com:443\r\n\r\n")
        .await
        .unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).await.unwrap();
    assert!(
        out.starts_with("HTTP/1.1 503 Service Unavailable\r\n"),
        "got: {out:?}"
    );

    // 3) Dead/unreachable CAT gateway:
    //    - ensure_proxy() fails closed immediately (no loopback Transport fallback to WSS!)
    //    - direct WSS bridge (ensure_wss_proxy) returns 502 Bad Gateway with 0 decoy hits
    let dead_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let dead_addr = dead_listener.local_addr().unwrap();
    drop(dead_listener);
    assert!(
        manager
            .ensure_proxy(&format!("http://{dead_addr}"), "sk-cat-valid", Some("sg"), None)
            .await
            .is_err(),
        "unreachable loopback CAT gateway must fail closed on ensure_proxy"
    );
    let dead_proxy = manager
        .ensure_wss_proxy(&format!("http://{dead_addr}"), "sk-cat-valid", Some("sg"), None)
        .await
        .unwrap();
    let addr_dead: SocketAddr = dead_proxy.strip_prefix("http://").unwrap().parse().unwrap();
    let mut s = TcpStream::connect(addr_dead).await.unwrap();
    s.write_all(b"CONNECT oauth2.googleapis.com:443 HTTP/1.1\r\nHost: oauth2.googleapis.com:443\r\n\r\n")
        .await
        .unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).await.unwrap();
    assert!(out.starts_with("HTTP/1.1 502 Bad Gateway\r\n"), "got: {out:?}");

    assert_eq!(
        decoy_hits.load(Ordering::SeqCst),
        0,
        "ambient HTTPS_PROXY must receive zero hits on CAT failure"
    );

    manager.shutdown();
    cat_handle.abort();
    decoy_handle.abort();
}

#[tokio::test]
async fn reqwest_client_with_bypass_loopback_still_routes_external_hosts_through_loopback_cat_bridge() {
    let (remote_addr, remote_hits, remote_handle) =
        spawn_http_target(r#"{"ip":"203.0.113.88"}"#).await;
    let (local_addr, local_hits, local_handle) =
        spawn_http_target(r#"{"local":true}"#).await;

    let mut target_map = StdHashMap::new();
    target_map.insert("probe.fixture.invalid:80".to_owned(), remote_addr);

    let tunnel_hits = Arc::new(AtomicUsize::new(0));
    let cat_state = MockCatState {
        expected_token: "sk-cat-req".into(),
        target_map: Arc::new(target_map),
        blocked_targets: Arc::new(vec![]),
        unavailable_regions: Arc::new(vec![]),
        recorded_queries: Arc::new(Mutex::new(Vec::new())),
        tunnel_hits: Arc::clone(&tunnel_hits),
    };
    let (cat_addr, cat_handle) = spawn_mock_cat_gateway(cat_state).await;

    let manager = CatRelayManager::new();
    let bridge_url = manager
        .ensure_proxy(&format!("http://{cat_addr}"), "sk-cat-req", Some("us"), Some("s1"))
        .await
        .unwrap();

    let cache = crate::net_policy::ProxyClientCache::new();
    let client = cache
        .client_for_resolved(Some(bridge_url), false, true)
        .unwrap();

    // External/fixture host MUST traverse the loopback CAT bridge even with bypass_loopback = true.
    let (ip, _) = crate::net_policy::ProxyClientCache::probe_egress_ip(
        &client,
        "http://probe.fixture.invalid/ip",
    )
    .await
    .unwrap();
    assert_eq!(ip, "203.0.113.88");
    assert_eq!(tunnel_hits.load(Ordering::SeqCst), 1);
    assert_eq!(remote_hits.load(Ordering::SeqCst), 1);

    // Direct loopback target bypasses the bridge cleanly when bypass_loopback = true.
    let local_body = client
        .get(format!("http://{local_addr}/health"))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert_eq!(local_body, r#"{"local":true}"#);
    assert_eq!(local_hits.load(Ordering::SeqCst), 1);
    assert_eq!(tunnel_hits.load(Ordering::SeqCst), 1);

    manager.shutdown();
    cat_handle.abort();
    remote_handle.abort();
    local_handle.abort();
}

#[test]
fn region_label_maps_known_regions_and_falls_back_cleanly() {
    assert_eq!(region_label("kr"), "韩国 (KR)");
    assert_eq!(region_label("KR"), "韩国 (KR)");
    assert_eq!(region_label("sg"), "新加坡 (SG)");
    assert_eq!(region_label("my"), "马来西亚 (MY)");
    assert_eq!(region_label("us"), "美国 (US)");
    assert_eq!(region_label("jp"), "日本 (JP)");
    assert_eq!(region_label("hk"), "香港 (HK)");
    assert_eq!(region_label("tw"), "台湾 (TW)");
    assert_eq!(region_label("eu"), "欧洲 (EU)");
    assert_eq!(region_label("de"), "德国 (DE)");
    assert_eq!(region_label("zz"), "ZZ");
}

#[test]
fn mask_api_key_returns_safe_fingerprint_and_never_leaks_plaintext() {
    assert_eq!(mask_api_key(""), None);
    assert_eq!(mask_api_key("   \t\n "), None);

    // Short keys (<= 8 chars) collapse to bullets only.
    for short in ["a", "sk-1", "12345678", "  12345678  "] {
        let masked = mask_api_key(short).expect("non-empty key masks");
        assert_eq!(masked, "••••");
        assert!(!masked.contains(short.trim()));
    }

    // 9-char boundary and typical API keys show 3-char prefix + •••• + 4-char suffix.
    assert_eq!(mask_api_key("sk-ab1234").as_deref(), Some("sk-••••1234"));
    let secret = "sk-abcdef9876543210secret1234";
    let masked = mask_api_key(secret).expect("long key masks");
    assert_eq!(masked, "sk-••••1234");
    assert_ne!(masked, secret);
    assert!(!masked.contains("abcdef"));
    assert!(!masked.contains("9876543210"));
    assert!(!masked.contains("secret"));

    // Trimmed whitespace and non-ASCII characters do not panic.
    assert_eq!(
        mask_api_key("  sk-cat-prod-key-9988  ").as_deref(),
        Some("sk-••••9988")
    );
    assert_eq!(
        mask_api_key("密钥前中间隐藏后四位1234").as_deref(),
        Some("密钥前••••1234")
    );
}

#[tokio::test]
async fn fetch_live_regions_parses_gateway_response_and_sends_user_agent() {
    use axum::{http::HeaderMap, routing::get, Router};

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let app = Router::new().route(
            "/market/relay/regions",
            get(|headers: HeaderMap| async move {
                let ua = headers
                    .get("user-agent")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                if ua != MODELCAT_USER_AGENT {
                    return (
                        axum::http::StatusCode::BAD_REQUEST,
                        r#"{"error":"missing user-agent"}"#,
                    );
                }
                match headers.get("authorization").and_then(|v| v.to_str().ok()) {
                    Some("Bearer sk-valid-live") => (
                        axum::http::StatusCode::OK,
                        r#"{"enabled":true,"default_region":"kr","regions":[{"id":"kr","count":1}]}"#,
                    ),
                    Some("Bearer sk-forbidden") => (
                        axum::http::StatusCode::FORBIDDEN,
                        r#"{"error":"forbidden"}"#,
                    ),
                    _ => (
                        axum::http::StatusCode::UNAUTHORIZED,
                        r#"{"error":"unauthorized"}"#,
                    ),
                }
            }),
        );
        axum::serve(listener, app).await.unwrap();
    });

    let base = format!("http://{addr}");
    let ok = fetch_live_regions(&base, "sk-valid-live").await;
    assert!(ok.ok);
    assert!(ok.configured);
    assert!(ok.enabled);
    assert_eq!(ok.gateway_url, base);
    assert_eq!(ok.default_region, "kr");
    assert_eq!(
        ok.regions,
        vec![RelayRegionInfo {
            id: "kr".into(),
            count: 1,
            label: "韩国 (KR)".into(),
        }]
    );
    assert!(ok.error.is_none());

    let unauth = fetch_live_regions(&base, "sk-wrong").await;
    assert!(!unauth.ok);
    assert!(unauth.configured);
    assert!(unauth.regions.is_empty());
    assert!(unauth.error.as_deref().unwrap_or("").contains("401"));

    let forbidden = fetch_live_regions(&base, "sk-forbidden").await;
    assert!(!forbidden.ok);
    assert!(forbidden.error.as_deref().unwrap_or("").contains("403"));

    server.abort();
}
