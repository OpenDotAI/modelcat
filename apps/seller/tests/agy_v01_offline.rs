//! Wave 3-C: Offline Mock Integration Test Suite (`T1`–`T10`) for ModelCat V0.1 AGY Slice.
//!
//! All 10 tests run 100% offline against local `127.0.0.1:0` Axum mock upstream servers
//! and local `127.0.0.1:0` HTTP forward/CONNECT mock proxy servers (`*.fixture.invalid`),
//! Offline end-to-end tests for ModelCat local connections, egress proxy, and launcher.
//! Zero real Google/external endpoints are ever contacted; all tests pass under
//! `HTTPS_PROXY="http://127.0.0.1:1"`.

use axum::{
    body::{Body, Bytes},
    http::{header, HeaderMap, Method, Request, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::{any, get},
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use channel_node::{
    agy_launcher::{
        build_launch_plan, default_preferred_terminal, detect_terminals_in, write_ephemeral_script,
        TerminalApp,
    },
    cat_relay,
    connection_pool::PoolCandidate,
    config::{Binding, Config},
    control, keychain,
    local_host::{LocalHostState, TargetMode},
    net_policy::{AccountNetworkPolicy, EgressMode},
    state::{now, AntigravityEndpoints, App},
};
use futures_util::future::join_all;
use hyper::{body::Incoming, server::conn::http1, service::service_fn};
use hyper_util::rt::TokioIo;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    ffi::OsString,
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tower::ServiceExt;
use uuid::Uuid;

const CONNECTIONS_KEY: &str = "node.model_connections";

/// Process-wide async lock serializing tests that mutate process-global env vars
/// (`CHANNEL_NODE_DATA`, `MODELCAT_DATA`, `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, `HOME`, `PATH`).
static TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// RAII temp directory located under `MODELCAT_TEST_ROOT` (if set) or `std::env::temp_dir()`.
struct SsdTempDir(PathBuf);

impl SsdTempDir {
    fn new(prefix: &str) -> Self {
        let root = std::env::var_os("MODELCAT_TEST_ROOT")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| std::env::temp_dir().join("modelcat-offline-tests"));
        let dir = root.join(format!("{prefix}-{}", Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).expect("create offline test directory");
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for SsdTempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Captures and restores process-global environment variables on drop.
struct EnvGuard(Vec<(&'static str, Option<OsString>)>);

impl EnvGuard {
    fn capture(keys: &[&'static str]) -> Self {
        Self(keys.iter().map(|&k| (k, std::env::var_os(k))).collect())
    }

    fn set(&self, key: &str, value: impl AsRef<std::ffi::OsStr>) {
        std::env::set_var(key, value);
    }

    fn remove(&self, key: &str) {
        std::env::remove_var(key);
    }
}

impl Drop for EnvGuard {
    fn drop(&mut self) {
        for (k, v) in &self.0 {
            match v {
                Some(val) => std::env::set_var(k, val),
                None => std::env::remove_var(k),
            }
        }
    }
}

/// Isolated test workspace pointing `CHANNEL_NODE_DATA` and `MODELCAT_DATA` at an external SSD dir
/// and restoring all touched env vars on drop.
struct IsolatedEnv {
    dir: SsdTempDir,
    env: EnvGuard,
}

impl IsolatedEnv {
    fn new(prefix: &str) -> Self {
        let env = EnvGuard::capture(&[
            "CHANNEL_NODE_DATA",
            "MODELCAT_DATA",
            "MODELCAT_VM_WORKSPACE",
            "HTTPS_PROXY",
            "HTTP_PROXY",
            "https_proxy",
            "http_proxy",
            "ALL_PROXY",
            "all_proxy",
            "NO_PROXY",
            "no_proxy",
            "ASALE_UPSTREAM_PROXY",
            "HOME",
            "PATH",
        ]);
        let dir = SsdTempDir::new(prefix);
        env.set("CHANNEL_NODE_DATA", dir.path());
        env.set("MODELCAT_DATA", dir.path());
        env.remove("MODELCAT_VM_WORKSPACE");
        env.remove("ASALE_UPSTREAM_PROXY");
        Self { dir, env }
    }

    fn path(&self) -> &Path {
        self.dir.path()
    }
}

/// Local mock HTTP forward / CONNECT proxy running on `127.0.0.1:0`.
///
/// Counts every proxied request in `hits`, optionally serves `/ip` directly with a synthetic
/// egress IP, and forwards all other requests to `forward_to` with an `x-mock-proxy` tag header.
struct MockHttpProxy {
    addr: SocketAddr,
    hits: Arc<AtomicUsize>,
    handle: tokio::task::JoinHandle<()>,
}

impl MockHttpProxy {
    async fn start(
        name: &'static str,
        forward_to: Option<SocketAddr>,
        ip_echo: Option<&'static str>,
    ) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock proxy");
        let addr = listener.local_addr().expect("mock proxy local_addr");
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_bg = Arc::clone(&hits);
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("build proxy forwarding client");

        let handle = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let hits_conn = Arc::clone(&hits_bg);
                let client_conn = client.clone();
                tokio::spawn(async move {
                    let io = TokioIo::new(stream);
                    let svc = service_fn(move |req: Request<Incoming>| {
                        let hits_req = Arc::clone(&hits_conn);
                        let client_req = client_conn.clone();
                        async move {
                            hits_req.fetch_add(1, Ordering::SeqCst);

                            if req.method() == Method::CONNECT {
                                if let Some(target) = forward_to {
                                    tokio::spawn(async move {
                                        if let Ok(upgraded) = hyper::upgrade::on(req).await {
                                            if let Ok(mut server) =
                                                tokio::net::TcpStream::connect(target).await
                                            {
                                                let mut io = TokioIo::new(upgraded);
                                                let _ = tokio::io::copy_bidirectional(
                                                    &mut io,
                                                    &mut server,
                                                )
                                                .await;
                                            }
                                        }
                                    });
                                    return Ok::<Response, std::convert::Infallible>(
                                        StatusCode::OK.into_response(),
                                    );
                                }
                                return Ok(StatusCode::BAD_GATEWAY.into_response());
                            }

                            let path_and_query = req
                                .uri()
                                .path_and_query()
                                .map(|pq| pq.as_str().to_owned())
                                .unwrap_or_else(|| "/".to_owned());
                            let path_only = req.uri().path().to_owned();

                            if path_only == "/ip" {
                                if let Some(ip) = ip_echo {
                                    return Ok(Json(json!({ "ip": ip })).into_response());
                                }
                            }

                            let Some(upstream_addr) = forward_to else {
                                return Ok(StatusCode::BAD_GATEWAY.into_response());
                            };

                            let method = req.method().clone();
                            let req_headers = req.headers().clone();
                            let body_bytes =
                                match axum::body::to_bytes(Body::new(req.into_body()), 8 << 20)
                                    .await
                                {
                                    Ok(b) => b,
                                    Err(_) => {
                                        return Ok(StatusCode::BAD_REQUEST.into_response());
                                    }
                                };

                            let target_url = format!("http://{upstream_addr}{path_and_query}");
                            let mut builder = client_req
                                .request(method, &target_url)
                                .header("x-mock-proxy", name);
                            for hdr in [
                                header::AUTHORIZATION,
                                header::CONTENT_TYPE,
                                header::USER_AGENT,
                                header::HeaderName::from_static("x-goog-api-key"),
                            ] {
                                if let Some(val) = req_headers.get(&hdr) {
                                    builder = builder.header(hdr, val);
                                }
                            }
                            if !body_bytes.is_empty() {
                                builder = builder.body(body_bytes);
                            }

                            match builder.send().await {
                                Ok(upstream_resp) => {
                                    let status = upstream_resp.status();
                                    let upstream_headers = upstream_resp.headers().clone();
                                    let mut out = (
                                        status,
                                        Body::from_stream(upstream_resp.bytes_stream()),
                                    )
                                        .into_response();
                                    for hdr in [
                                        header::CONTENT_TYPE,
                                        header::RETRY_AFTER,
                                        header::CACHE_CONTROL,
                                    ] {
                                        if let Some(val) = upstream_headers.get(&hdr) {
                                            out.headers_mut().insert(hdr, val.clone());
                                        }
                                    }
                                    Ok(out)
                                }
                                Err(_) => Ok(StatusCode::BAD_GATEWAY.into_response()),
                            }
                        }
                    });
                    let _ = http1::Builder::new()
                        .serve_connection(io, svc)
                        .with_upgrades()
                        .await;
                });
            }
        });

        Self { addr, hits, handle }
    }

    fn url(&self) -> String {
        format!("http://{}", self.addr)
    }

    fn hit_count(&self) -> usize {
        self.hits.load(Ordering::SeqCst)
    }
}

impl Drop for MockHttpProxy {
    fn drop(&mut self) {
        self.handle.abort();
    }
}

struct MockUpstream {
    addr: SocketAddr,
    handle: tokio::task::JoinHandle<()>,
}

impl MockUpstream {
    async fn start(router: Router) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock upstream");
        let addr = listener.local_addr().expect("mock upstream local_addr");
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        Self { addr, handle }
    }
}

impl Drop for MockUpstream {
    fn drop(&mut self) {
        self.handle.abort();
    }
}

fn fixture_endpoints() -> AntigravityEndpoints {
    AntigravityEndpoints {
        authorize_url: "http://accounts.fixture.invalid/o/oauth2/v2/auth".into(),
        token_url: "http://oauth2.fixture.invalid/oauth2/token".into(),
        control_base: "http://cloudcode-pa.fixture.invalid/v1internal".into(),
        inference_base: "http://daily-cloudcode-pa.fixture.invalid/v1internal".into(),
    }
}

fn pinned_model_id(conn_id: &str, model: &str) -> String {
    format!("connection/{conn_id}/{:x}", Sha256::digest(model.as_bytes()))
}

fn save_connections(conns: &[Value]) {
    keychain::set(
        CONNECTIONS_KEY,
        &serde_json::to_string(conns).expect("serialize connections"),
    )
    .expect("persist connections to keychain");
}

fn load_connections() -> Vec<Value> {
    let raw = keychain::get(CONNECTIONS_KEY)
        .expect("read connections from keychain")
        .expect("connections entry must exist");
    serde_json::from_str(&raw).expect("parse connections JSON")
}

#[allow(clippy::too_many_arguments)]
fn antigravity_conn_json(
    id: &str,
    label: &str,
    models: &[&str],
    access_token: &str,
    refresh_token: &str,
    expires_at: i64,
    project: Option<&str>,
    proxy_url: &str,
    ip_probe_url: Option<&str>,
) -> Value {
    let mut agy = json!({
        "refresh_token": refresh_token,
        "expires_at": expires_at,
        "email": format!("{id}@fixture.invalid"),
        "models_cached_at": now(),
    });
    if let Some(proj) = project {
        agy["project"] = json!(proj);
        agy["project_resolved_at"] = json!(now());
    }
    let mut policy = json!({
        "mode": "dedicated_proxy",
        "proxy_url": proxy_url,
        "strict_egress_lock": true,
    });
    if let Some(url) = ip_probe_url {
        policy["ip_probe_url"] = json!(url);
    }
    json!({
        "id": id,
        "label": label,
        "base": "http://daily-cloudcode-pa.fixture.invalid/v1internal",
        "protocol": "antigravity",
        "models": models,
        "key": access_token,
        "antigravity": agy,
        "network_policy": policy,
        "enabled": true,
    })
}

fn gemini_conn_json(
    id: &str,
    label: &str,
    base: &str,
    models: &[&str],
    api_key: &str,
    proxy_url: Option<&str>,
) -> Value {
    let policy = match proxy_url {
        Some(url) => json!({
            "mode": "dedicated_proxy",
            "proxy_url": url,
            "strict_egress_lock": true,
        }),
        None => json!({
            "mode": "direct",
            "strict_egress_lock": true,
        }),
    };
    json!({
        "id": id,
        "label": label,
        "base": base,
        "protocol": "gemini_api_key",
        "models": models,
        "key": api_key,
        "network_policy": policy,
        "enabled": true,
    })
}

fn agy_ok_envelope(text: &str, prompt_tokens: i64, output_tokens: i64) -> Value {
    json!({
        "response": {
            "candidates": [{
                "content": {
                    "role": "model",
                    "parts": [{ "text": text }]
                }
            }],
            "usageMetadata": {
                "promptTokenCount": prompt_tokens,
                "candidatesTokenCount": output_tokens
            }
        }
    })
}

fn sample_generate_body(text: &str) -> String {
    json!({
        "contents": [{
            "role": "user",
            "parts": [{ "text": text }]
        }]
    })
    .to_string()
}

async fn read_json_body(resp: Response) -> Value {
    let bytes = axum::body::to_bytes(resp.into_body(), 1 << 20)
        .await
        .expect("read response bytes");
    serde_json::from_slice(&bytes).unwrap_or_else(|e| {
        panic!(
            "failed to parse JSON body ({e}): {}",
            String::from_utf8_lossy(&bytes)
        )
    })
}

/// T1: 2 Antigravity accounts (`acct-A` -> MockProxyA, `acct-B` -> MockProxyB) targeting
/// `http://daily-cloudcode-pa.fixture.invalid/v1internal` with `HTTPS_PROXY=http://127.0.0.1:1`.
/// Pinned requests hit ONLY their own dedicated proxy with zero cross-hits.
#[tokio::test]
async fn t1_per_account_proxy_isolation() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t1-proxy-iso");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");
    env.env.set("HTTP_PROXY", "http://127.0.0.1:1");

    let upstream = MockUpstream::start(Router::new().fallback(any(
        |uri: Uri, headers: HeaderMap| async move {
            assert_eq!(uri.path(), "/v1internal:generateContent");
            let proxy_tag = headers
                .get("x-mock-proxy")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("direct");
            Json(agy_ok_envelope(&format!("via-{proxy_tag}"), 5, 2)).into_response()
        },
    )))
    .await;

    let proxy_a = MockHttpProxy::start("proxy-a", Some(upstream.addr), None).await;
    let proxy_b = MockHttpProxy::start("proxy-b", Some(upstream.addr), None).await;

    let app = App::open_for_mode(false).await.expect("open app");
    app.set_antigravity_endpoints(Some(fixture_endpoints()))
        .await;

    let exp = now() + 3600;
    save_connections(&[
        antigravity_conn_json(
            "acct-A",
            "AGY-A",
            &["gemini-2.5-pro"],
            "tok-a",
            "rt-a",
            exp,
            Some("proj-a"),
            &proxy_a.url(),
            None,
        ),
        antigravity_conn_json(
            "acct-B",
            "AGY-B",
            &["gemini-2.5-pro"],
            "tok-b",
            "rt-b",
            exp,
            Some("proj-b"),
            &proxy_b.url(),
            None,
        ),
    ]);

    let router = control::router(app.clone());
    let pinned_a = pinned_model_id("acct-A", "gemini-2.5-pro");
    let pinned_b = pinned_model_id("acct-B", "gemini-2.5-pro");

    // Pinned request to acct-A -> ONLY MockProxyA increments.
    let resp_a = router
        .clone()
        .oneshot(
            Request::post(format!("/v1beta/models/{pinned_a}:generateContent"))
                .header("x-goog-api-key", &app.api_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("ping A")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_a.status(), StatusCode::OK);
    let body_a = read_json_body(resp_a).await;
    assert_eq!(
        body_a["candidates"][0]["content"]["parts"][0]["text"],
        "via-proxy-a"
    );
    assert_eq!(proxy_a.hit_count(), 1);
    assert_eq!(proxy_b.hit_count(), 0);

    // Pinned request to acct-B -> ONLY MockProxyB increments.
    let resp_b = router
        .oneshot(
            Request::post(format!("/v1beta/models/{pinned_b}:generateContent"))
                .header("x-goog-api-key", &app.api_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("ping B")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_b.status(), StatusCode::OK);
    let body_b = read_json_body(resp_b).await;
    assert_eq!(
        body_b["candidates"][0]["content"]["parts"][0]["text"],
        "via-proxy-b"
    );
    assert_eq!(proxy_a.hit_count(), 1);
    assert_eq!(proxy_b.hit_count(), 1);
}

/// T2: `acct-A` bound to dead proxy port with `strict_egress_lock = true` + reachable direct
/// mock upstream (and reachable ambient env proxy). Both `/api/connections/acct-A/test` and
/// `/v1beta/models/...` fail closed with `0` hits to the direct mock upstream and ambient proxy.
#[tokio::test]
async fn t2_strict_egress_lock_fails_closed_on_proxy_outage() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t2-fail-closed");

    // Guarantee a dead loopback port that refuses TCP connections immediately.
    let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let dead_addr = dead_listener.local_addr().unwrap();
    drop(dead_listener);

    let direct_hits = Arc::new(AtomicUsize::new(0));
    let direct_hits_srv = Arc::clone(&direct_hits);
    let direct_upstream = MockUpstream::start(Router::new().fallback(any(move || {
        let hits = Arc::clone(&direct_hits_srv);
        async move {
            hits.fetch_add(1, Ordering::SeqCst);
            Json(agy_ok_envelope("should-never-be-reached", 1, 1)).into_response()
        }
    })))
    .await;

    // Also provide a working ambient HTTP proxy forwarding to the direct upstream and set
    // HTTPS_PROXY / HTTP_PROXY / NO_PROXY to prove strict egress lock ignores all of them.
    let ambient_proxy =
        MockHttpProxy::start("ambient", Some(direct_upstream.addr), Some("198.51.100.99")).await;
    env.env.set("HTTPS_PROXY", ambient_proxy.url());
    env.env.set("HTTP_PROXY", ambient_proxy.url());
    env.env.set(
        "NO_PROXY",
        "daily-cloudcode-pa.fixture.invalid,ip-probe.fixture.invalid",
    );

    let app = App::open_for_mode(false).await.expect("open app");
    app.set_antigravity_endpoints(Some(fixture_endpoints()))
        .await;

    save_connections(&[antigravity_conn_json(
        "acct-A",
        "AGY-DeadProxy",
        &["gemini-2.5-pro"],
        "tok-a",
        "rt-a",
        now() + 3600,
        Some("proj-a"),
        &format!("http://{dead_addr}"),
        Some("http://ip-probe.fixture.invalid/ip"),
    )]);

    let router = control::router(app.clone());
    let pinned_a = pinned_model_id("acct-A", "gemini-2.5-pro");

    // 1. Targeted connection test fails closed with proxy_ok == false & status == "proxy_unreachable".
    let probe_resp = router
        .clone()
        .oneshot(
            Request::post("/api/connections/acct-A/test")
                .header(header::AUTHORIZATION, format!("Bearer {}", app.token))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "check_ip": true }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(probe_resp.status(), StatusCode::OK);
    let probe_json = read_json_body(probe_resp).await;
    assert_eq!(probe_json["ok"], false);
    assert_eq!(probe_json["proxy_ok"], false);
    assert_eq!(probe_json["status"], "proxy_unreachable");
    assert_eq!(direct_hits.load(Ordering::SeqCst), 0);
    assert_eq!(ambient_proxy.hit_count(), 0);

    // 2. Pinned `/v1beta/models/...` inference fails closed with 502 BAD_GATEWAY.
    let infer_resp = router
        .oneshot(
            Request::post(format!("/v1beta/models/{pinned_a}:generateContent"))
                .header("x-goog-api-key", &app.api_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("must fail closed")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(infer_resp.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(direct_hits.load(Ordering::SeqCst), 0);
    assert_eq!(ambient_proxy.hit_count(), 0);

    // 3. Even targeting the reachable loopback direct upstream directly with strict loopback
    //    proxy enforcement (`bypass_loopback = false`) fails closed with 0 direct hits.
    let strict_policy = AccountNetworkPolicy {
        mode: EgressMode::DedicatedProxy {
            proxy_url: format!("http://{dead_addr}"),
        },
        strict_egress_lock: true,
        ip_probe_url: None,
    };
    let strict_client = app
        .proxy_clients
        .client_for_with_loopback(&strict_policy, &Config::default(), false, false)
        .expect("build strict client");
    let direct_attempt = strict_client
        .post(format!(
            "http://{}/v1internal:generateContent",
            direct_upstream.addr
        ))
        .body(sample_generate_body("direct check"))
        .send()
        .await;
    assert!(
        direct_attempt.is_err(),
        "dead dedicated proxy must never fall back to reachable direct upstream"
    );
    assert_eq!(direct_hits.load(Ordering::SeqCst), 0);
    assert_eq!(ambient_proxy.hit_count(), 0);
}

/// T3: Expiring Antigravity account (`expires_at = now + 60`, within 180s refresh margin).
/// 250ms idle wait triggers `0` calls to `/oauth2/token`; 8 concurrent requests trigger
/// **exactly 1** refresh call and all 8 requests succeed with the refreshed token persisted.
#[tokio::test]
async fn t3_lazy_refresh_single_flight_and_zero_background_polling() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t3-lazy-refresh");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");

    let refresh_hits = Arc::new(AtomicUsize::new(0));
    let infer_hits = Arc::new(AtomicUsize::new(0));
    let refresh_hits_srv = Arc::clone(&refresh_hits);
    let infer_hits_srv = Arc::clone(&infer_hits);

    let upstream = MockUpstream::start(Router::new().fallback(any(
        move |uri: Uri, headers: HeaderMap| {
            let refresh_hits = Arc::clone(&refresh_hits_srv);
            let infer_hits = Arc::clone(&infer_hits_srv);
            async move {
                match uri.path() {
                    "/oauth2/token" => {
                        refresh_hits.fetch_add(1, Ordering::SeqCst);
                        // Hold the refresh open briefly so all 8 concurrent callers contend on the mutex.
                        tokio::time::sleep(Duration::from_millis(60)).await;
                        Json(json!({
                            "access_token": "refreshed-access-tok",
                            "expires_in": 3600,
                            "token_type": "Bearer"
                        }))
                        .into_response()
                    }
                    "/v1internal:generateContent" => {
                        let auth = headers
                            .get(header::AUTHORIZATION)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        if auth != "Bearer refreshed-access-tok" {
                            return (
                                StatusCode::UNAUTHORIZED,
                                Json(json!({ "error": { "code": 401, "message": "stale token" } })),
                            )
                                .into_response();
                        }
                        infer_hits.fetch_add(1, Ordering::SeqCst);
                        Json(agy_ok_envelope("refreshed-ok", 4, 2)).into_response()
                    }
                    other => (StatusCode::NOT_FOUND, format!("unexpected path {other}"))
                        .into_response(),
                }
            }
        },
    )))
    .await;

    let proxy = MockHttpProxy::start("proxy-t3", Some(upstream.addr), None).await;

    let app = App::open_for_mode(false).await.expect("open app");
    app.set_antigravity_endpoints(Some(fixture_endpoints()))
        .await;

    let initial_exp = now() + 60;
    save_connections(&[antigravity_conn_json(
        "acct-A",
        "AGY-Expiring",
        &["gemini-2.5-pro"],
        "stale-access-tok",
        "rt-single-flight",
        initial_exp,
        Some("proj-cached"),
        &proxy.url(),
        None,
    )]);

    // 1. Idle 250ms: zero background polling to /oauth2/token.
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert_eq!(
        refresh_hits.load(Ordering::SeqCst),
        0,
        "idle wait must produce zero background refresh calls"
    );

    // 2. Fire 8 concurrent inference calls -> exactly 1 refresh call, all 8 succeed.
    let router = control::router(app.clone());
    let futs = (0..8).map(|idx| {
        let r = router.clone();
        let key = app.api_token.clone();
        async move {
            let resp = r
                .oneshot(
                    Request::post("/v1beta/models/gemini-2.5-pro:generateContent")
                        .header("x-goog-api-key", &key)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(sample_generate_body(&format!("burst-{idx}"))))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let payload = read_json_body(resp).await;
            assert_eq!(
                payload["candidates"][0]["content"]["parts"][0]["text"],
                "refreshed-ok"
            );
        }
    });
    join_all(futs).await;

    assert_eq!(
        refresh_hits.load(Ordering::SeqCst),
        1,
        "8 concurrent requests must trigger exactly 1 single-flight refresh"
    );
    assert_eq!(infer_hits.load(Ordering::SeqCst), 8);

    // 3. Refreshed token and updated expiry are persisted in keychain.
    let saved = load_connections();
    assert_eq!(saved.len(), 1);
    assert_eq!(saved[0]["key"], "refreshed-access-tok");
    let new_exp = saved[0]["antigravity"]["expires_at"]
        .as_i64()
        .expect("expires_at persisted");
    assert!(new_exp > initial_exp + 1800);
}

/// T4: Antigravity account with cached `project = "proj-cached"`. 5 consecutive inference calls
/// produce `0` calls to `:loadCodeAssist`, and every wrapped payload carries
/// `"project": "proj-cached"` and `"userAgent": "antigravity"`.
#[tokio::test]
async fn t4_project_cached_never_called_per_inference() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t4-project-cached");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");

    let load_code_assist_hits = Arc::new(AtomicUsize::new(0));
    let captured_bodies: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let lca_srv = Arc::clone(&load_code_assist_hits);
    let cap_srv = Arc::clone(&captured_bodies);

    let upstream = MockUpstream::start(Router::new().fallback(any(
        move |uri: Uri, body: Bytes| {
            let lca = Arc::clone(&lca_srv);
            let cap = Arc::clone(&cap_srv);
            async move {
                match uri.path() {
                    "/v1internal:loadCodeAssist" => {
                        lca.fetch_add(1, Ordering::SeqCst);
                        Json(json!({ "cloudaicompanionProject": { "id": "unexpected" } }))
                            .into_response()
                    }
                    "/v1internal:generateContent" => {
                        let parsed: Value =
                            serde_json::from_slice(&body).expect("valid wrapped Antigravity JSON");
                        cap.lock().unwrap().push(parsed);
                        Json(agy_ok_envelope("cached-proj-ok", 6, 3)).into_response()
                    }
                    other => (StatusCode::NOT_FOUND, format!("unexpected path {other}"))
                        .into_response(),
                }
            }
        },
    )))
    .await;

    let proxy = MockHttpProxy::start("proxy-t4", Some(upstream.addr), None).await;

    let app = App::open_for_mode(false).await.expect("open app");
    app.set_antigravity_endpoints(Some(fixture_endpoints()))
        .await;

    save_connections(&[antigravity_conn_json(
        "acct-A",
        "AGY-CachedProj",
        &["gemini-2.5-pro"],
        "tok-cached",
        "rt-cached",
        now() + 3600,
        Some("proj-cached"),
        &proxy.url(),
        None,
    )]);

    let router = control::router(app.clone());
    for idx in 0..5 {
        let resp = router
            .clone()
            .oneshot(
                Request::post("/v1beta/models/gemini-2.5-pro:generateContent")
                    .header("x-goog-api-key", &app.api_token)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(sample_generate_body(&format!("req-{idx}"))))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
    }

    assert_eq!(
        load_code_assist_hits.load(Ordering::SeqCst),
        0,
        ":loadCodeAssist must never be called when project is cached"
    );
    let bodies = captured_bodies.lock().unwrap();
    assert_eq!(bodies.len(), 5);
    for (idx, body) in bodies.iter().enumerate() {
        assert_eq!(
            body["project"], "proj-cached",
            "request {idx} must carry cached project"
        );
        assert_eq!(
            body["userAgent"], "antigravity",
            "request {idx} must carry userAgent=antigravity"
        );
    }
}

/// T5: 2 pooled accounts (`acct-A`, `acct-B`) serving `gemini-2.5-pro`.
/// Requests 1–3 stick to `acct-A`; Request 4 gets `429` + `Retry-After: 120` from `acct-A`,
/// fails over pre-stream to `acct-B` (`200 OK`), cools `acct-A` (`resume_at >= now + 120`),
/// and Request 5 sticks to `acct-B`.
#[tokio::test]
async fn t5_sticky_session_affinity_and_prestream_429_failover() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t5-sticky-429");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");

    let hits_a = Arc::new(AtomicUsize::new(0));
    let hits_b = Arc::new(AtomicUsize::new(0));
    let fail_a_429 = Arc::new(AtomicBool::new(false));

    let hits_a_srv = Arc::clone(&hits_a);
    let hits_b_srv = Arc::clone(&hits_b);
    let fail_a_srv = Arc::clone(&fail_a_429);

    let upstream = MockUpstream::start(Router::new().fallback(any(
        move |uri: Uri, headers: HeaderMap| {
            let hits_a = Arc::clone(&hits_a_srv);
            let hits_b = Arc::clone(&hits_b_srv);
            let fail_a = Arc::clone(&fail_a_srv);
            async move {
                assert_eq!(uri.path(), "/v1internal:generateContent");
                let auth = headers
                    .get(header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                if auth == "Bearer tok-a" {
                    hits_a.fetch_add(1, Ordering::SeqCst);
                    if fail_a.load(Ordering::SeqCst) {
                        return (
                            StatusCode::TOO_MANY_REQUESTS,
                            [(header::RETRY_AFTER, "120")],
                            Json(json!({
                                "error": {
                                    "code": 429,
                                    "status": "RESOURCE_EXHAUSTED",
                                    "message": "rate limit exceeded"
                                }
                            })),
                        )
                            .into_response();
                    }
                    Json(agy_ok_envelope("from-acct-A", 5, 2)).into_response()
                } else if auth == "Bearer tok-b" {
                    hits_b.fetch_add(1, Ordering::SeqCst);
                    Json(agy_ok_envelope("from-acct-B", 5, 2)).into_response()
                } else {
                    StatusCode::UNAUTHORIZED.into_response()
                }
            }
        },
    )))
    .await;

    let proxy_a = MockHttpProxy::start("proxy-a", Some(upstream.addr), None).await;
    let proxy_b = MockHttpProxy::start("proxy-b", Some(upstream.addr), None).await;

    let app = App::open_for_mode(false).await.expect("open app");
    app.set_antigravity_endpoints(Some(fixture_endpoints()))
        .await;

    let exp = now() + 3600;
    save_connections(&[
        antigravity_conn_json(
            "acct-A",
            "AGY-A",
            &["gemini-2.5-pro"],
            "tok-a",
            "rt-a",
            exp,
            Some("proj-a"),
            &proxy_a.url(),
            None,
        ),
        antigravity_conn_json(
            "acct-B",
            "AGY-B",
            &["gemini-2.5-pro"],
            "tok-b",
            "rt-b",
            exp,
            Some("proj-b"),
            &proxy_b.url(),
            None,
        ),
    ]);

    let router = control::router(app.clone());
    let send_s1 = |r: Router, key: String| async move {
        r.oneshot(
            Request::post("/v1beta/models/gemini-2.5-pro:generateContent")
                .header("x-goog-api-key", &key)
                .header("x-modelcat-session", "s1")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("same conversation")))
                .unwrap(),
        )
        .await
        .unwrap()
    };

    // Requests 1–3: all stick to acct-A.
    for i in 1..=3 {
        let resp = send_s1(router.clone(), app.api_token.clone()).await;
        assert_eq!(resp.status(), StatusCode::OK, "request {i} must succeed");
        let payload = read_json_body(resp).await;
        assert_eq!(
            payload["candidates"][0]["content"]["parts"][0]["text"],
            "from-acct-A"
        );
    }
    assert_eq!(hits_a.load(Ordering::SeqCst), 3);
    assert_eq!(hits_b.load(Ordering::SeqCst), 0);

    // Request 4: acct-A returns 429 + Retry-After: 120 -> seamless pre-stream failover to acct-B.
    fail_a_429.store(true, Ordering::SeqCst);
    let before_429 = now();
    let resp4 = send_s1(router.clone(), app.api_token.clone()).await;
    assert_eq!(resp4.status(), StatusCode::OK);
    let body4 = read_json_body(resp4).await;
    assert_eq!(
        body4["candidates"][0]["content"]["parts"][0]["text"],
        "from-acct-B"
    );
    assert_eq!(hits_a.load(Ordering::SeqCst), 4);
    assert_eq!(hits_b.load(Ordering::SeqCst), 1);

    // Verify acct-A lane entered cooldown with resume_at >= before_429 + 120.
    let acct_a_state = app
        .connection_pool
        .account_state("acct-A")
        .expect("acct-A pool state must exist");
    let lane_a = acct_a_state
        .lanes
        .get("gemini-2.5-pro")
        .expect("gemini-2.5-pro lane must exist");
    assert!(
        lane_a.resume_at >= before_429 + 120,
        "expected resume_at >= {}, got {}",
        before_429 + 120,
        lane_a.resume_at
    );

    // Request 5: sticks directly to acct-B without touching acct-A.
    let resp5 = send_s1(router.clone(), app.api_token.clone()).await;
    assert_eq!(resp5.status(), StatusCode::OK);
    let body5 = read_json_body(resp5).await;
    assert_eq!(
        body5["candidates"][0]["content"]["parts"][0]["text"],
        "from-acct-B"
    );
    assert_eq!(hits_a.load(Ordering::SeqCst), 4);
    assert_eq!(hits_b.load(Ordering::SeqCst), 2);
}

/// T6: (a) `503` on `acct-A` fails over pre-stream to `acct-B` (`200 OK`) and gives `acct-A`
/// a short handoff cooldown (`fail_streak == 0`). (b) `400 INVALID_ARGUMENT` on `acct-B`
/// returns `400` directly without failing over to `acct-A` (`0` calls to `acct-A`, even when
/// `acct-A` is completely healthy and eligible on that lane).
#[tokio::test]
async fn t6_prestream_5xx_failover_and_client_400_no_failover() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t6-5xx-400");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");

    let hits_a_pro = Arc::new(AtomicUsize::new(0));
    let hits_b_pro = Arc::new(AtomicUsize::new(0));
    let hits_a_flash = Arc::new(AtomicUsize::new(0));
    let hits_b_flash = Arc::new(AtomicUsize::new(0));
    let return_400_on_b = Arc::new(AtomicBool::new(false));

    let ha_pro = Arc::clone(&hits_a_pro);
    let hb_pro = Arc::clone(&hits_b_pro);
    let ha_flash = Arc::clone(&hits_a_flash);
    let hb_flash = Arc::clone(&hits_b_flash);
    let b_400 = Arc::clone(&return_400_on_b);

    let upstream = MockUpstream::start(Router::new().fallback(any(
        move |uri: Uri, headers: HeaderMap, body: Bytes| {
            let ha_pro = Arc::clone(&ha_pro);
            let hb_pro = Arc::clone(&hb_pro);
            let ha_flash = Arc::clone(&ha_flash);
            let hb_flash = Arc::clone(&hb_flash);
            let b_400 = Arc::clone(&b_400);
            async move {
                assert_eq!(uri.path(), "/v1internal:generateContent");
                let parsed: Value = serde_json::from_slice(&body).unwrap_or_default();
                let model = parsed["model"].as_str().unwrap_or("");
                let auth = headers
                    .get(header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");

                match (auth, model) {
                    ("Bearer tok-a", "gemini-2.5-pro") => {
                        ha_pro.fetch_add(1, Ordering::SeqCst);
                        (
                            StatusCode::SERVICE_UNAVAILABLE,
                            Json(json!({
                                "error": {
                                    "code": 503,
                                    "status": "UNAVAILABLE",
                                    "message": "temporary upstream outage"
                                }
                            })),
                        )
                            .into_response()
                    }
                    ("Bearer tok-b", "gemini-2.5-pro") => {
                        hb_pro.fetch_add(1, Ordering::SeqCst);
                        if b_400.load(Ordering::SeqCst) {
                            return (
                                StatusCode::BAD_REQUEST,
                                Json(json!({
                                    "error": {
                                        "code": 400,
                                        "status": "INVALID_ARGUMENT",
                                        "message": "malformed contents"
                                    }
                                })),
                            )
                                .into_response();
                        }
                        Json(agy_ok_envelope("pro-from-B", 5, 2)).into_response()
                    }
                    ("Bearer tok-a", "gemini-2.5-flash") => {
                        ha_flash.fetch_add(1, Ordering::SeqCst);
                        Json(agy_ok_envelope("flash-from-A", 5, 2)).into_response()
                    }
                    ("Bearer tok-b", "gemini-2.5-flash") => {
                        hb_flash.fetch_add(1, Ordering::SeqCst);
                        if b_400.load(Ordering::SeqCst) {
                            return (
                                StatusCode::BAD_REQUEST,
                                Json(json!({
                                    "error": {
                                        "code": 400,
                                        "status": "INVALID_ARGUMENT",
                                        "message": "bad flash payload"
                                    }
                                })),
                            )
                                .into_response();
                        }
                        Json(agy_ok_envelope("flash-from-B", 5, 2)).into_response()
                    }
                    _ => StatusCode::UNAUTHORIZED.into_response(),
                }
            }
        },
    )))
    .await;

    let proxy_a = MockHttpProxy::start("proxy-a", Some(upstream.addr), None).await;
    let proxy_b = MockHttpProxy::start("proxy-b", Some(upstream.addr), None).await;

    let app = App::open_for_mode(false).await.expect("open app");
    app.set_antigravity_endpoints(Some(fixture_endpoints()))
        .await;

    let exp = now() + 3600;
    save_connections(&[
        antigravity_conn_json(
            "acct-A",
            "AGY-A",
            &["gemini-2.5-pro", "gemini-2.5-flash"],
            "tok-a",
            "rt-a",
            exp,
            Some("proj-a"),
            &proxy_a.url(),
            None,
        ),
        antigravity_conn_json(
            "acct-B",
            "AGY-B",
            &["gemini-2.5-pro", "gemini-2.5-flash"],
            "tok-b",
            "rt-b",
            exp,
            Some("proj-b"),
            &proxy_b.url(),
            None,
        ),
    ]);

    let router = control::router(app.clone());

    // (a) 503 on acct-A fails over to acct-B -> client gets 200 OK.
    let before_503 = now();
    let resp_a = router
        .clone()
        .oneshot(
            Request::post("/v1beta/models/gemini-2.5-pro:generateContent")
                .header("x-goog-api-key", &app.api_token)
                .header("x-modelcat-session", "sess-5xx")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("trigger 503 failover")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_a.status(), StatusCode::OK);
    let body_a = read_json_body(resp_a).await;
    assert_eq!(
        body_a["candidates"][0]["content"]["parts"][0]["text"],
        "pro-from-B"
    );
    assert_eq!(hits_a_pro.load(Ordering::SeqCst), 1);
    assert_eq!(hits_b_pro.load(Ordering::SeqCst), 1);

    // acct-A got a short handoff cooldown (~30s), NOT an escalated fail_streak breaker.
    let state_a = app
        .connection_pool
        .account_state("acct-A")
        .expect("acct-A state");
    let lane_a_pro = state_a.lanes.get("gemini-2.5-pro").expect("pro lane");
    assert_eq!(
        lane_a_pro.fail_streak, 0,
        "handed-off 503 must not advance fail_streak"
    );
    let cd = lane_a_pro
        .cooldown_until
        .expect("short handoff cooldown must be set");
    assert!(cd >= before_503 + 25 && cd <= before_503 + 40);
    assert!(
        state_a.account_cooldown_until.is_none(),
        "503 handoff must stay lane-scoped"
    );

    // (b.1) 400 INVALID_ARGUMENT on sticky acct-B (gemini-2.5-pro) returns 400 directly with 0 new calls to acct-A.
    return_400_on_b.store(true, Ordering::SeqCst);
    let resp_400_pro = router
        .clone()
        .oneshot(
            Request::post("/v1beta/models/gemini-2.5-pro:generateContent")
                .header("x-goog-api-key", &app.api_token)
                .header("x-modelcat-session", "sess-5xx")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("invalid pro payload")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_400_pro.status(), StatusCode::BAD_REQUEST);
    let body_400_pro = read_json_body(resp_400_pro).await;
    assert_eq!(body_400_pro["error"]["status"], "INVALID_ARGUMENT");
    assert_eq!(hits_a_pro.load(Ordering::SeqCst), 1);
    assert_eq!(hits_b_pro.load(Ordering::SeqCst), 2);

    // (b.2) Prove 400 INVALID_ARGUMENT on acct-B does NOT fail over even when acct-A IS 100% healthy!
    //       Seed sticky affinity for ("sess-400-flash", "gemini-2.5-flash") onto acct-B while acct-A is completely healthy.
    let flash_candidates = vec![PoolCandidate {
        id: "acct-B".into(),
        label: "AGY-B".into(),
        protocol: "antigravity".into(),
        models: vec!["gemini-2.5-flash".into()],
        enabled: true,
        priority: 0,
    }];
    let (_, mut lease) = app
        .connection_pool
        .acquire(
            &flash_candidates,
            "gemini-2.5-flash",
            Some("sess-400-flash"),
            None,
            &HashSet::new(),
            now(),
        )
        .expect("acquire acct-B flash lease");
    app.connection_pool
        .record_success(&mut lease, Some("sess-400-flash"), now());

    let resp_400_flash = router
        .oneshot(
            Request::post("/v1beta/models/gemini-2.5-flash:generateContent")
                .header("x-goog-api-key", &app.api_token)
                .header("x-modelcat-session", "sess-400-flash")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("invalid flash payload")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_400_flash.status(), StatusCode::BAD_REQUEST);
    let body_400_flash = read_json_body(resp_400_flash).await;
    assert_eq!(body_400_flash["error"]["status"], "INVALID_ARGUMENT");
    assert_eq!(
        hits_b_flash.load(Ordering::SeqCst),
        1,
        "acct-B must handle the 400 request"
    );
    assert_eq!(
        hits_a_flash.load(Ordering::SeqCst),
        0,
        "client 400 MUST NOT fail over to healthy acct-A"
    );

    // Client 400 must not cool down acct-B either.
    let state_b = app
        .connection_pool
        .account_state("acct-B")
        .expect("acct-B state");
    assert!(state_b.account_cooldown_until.is_none());
    assert!(state_b
        .lanes
        .get("gemini-2.5-flash")
        .is_none_or(|l| l.cooldown_until.is_none()));
}

/// T7: Mixed Antigravity + GeminiApiKey pool.
/// - `GET /v1beta/models` exposes pooled raw model name (`models/gemini-2.5-pro`).
/// - Verifies `x-goog-api-key`, `?key=`, `Authorization: Bearer`, and bad key `401`.
/// - `:streamGenerateContent?alt=sse` cleanly unwraps Antigravity SSE to native Gemini SSE
///   and meters `usageMetadata` into `LocalRecord`.
/// - `:countTokens` works for both Antigravity and GeminiApiKey.
#[tokio::test]
async fn t7_gemini_native_wire_auth_and_sse_streaming() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t7-gemini-wire");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");

    let upstream = MockUpstream::start(Router::new().fallback(any(
        |uri: Uri, headers: HeaderMap, body: Bytes| async move {
            match uri.path() {
                "/v1internal:streamGenerateContent" => {
                    assert_eq!(headers[header::AUTHORIZATION], "Bearer agy-tok");
                    let chunk1 = json!({
                        "response": {
                            "candidates": [{
                                "content": { "role": "model", "parts": [{ "text": "hello " }] }
                            }]
                        }
                    });
                    let chunk2 = json!({
                        "response": {
                            "candidates": [{
                                "content": { "role": "model", "parts": [{ "text": "world" }] }
                            }],
                            "usageMetadata": {
                                "promptTokenCount": 19,
                                "candidatesTokenCount": 7,
                                "cachedContentTokenCount": 3
                            }
                        }
                    });
                    let sse = format!("data: {chunk1}\n\ndata: {chunk2}\n\ndata: [DONE]\n\n");
                    ([(header::CONTENT_TYPE, "text/event-stream")], sse).into_response()
                }
                "/v1internal:countTokens" => {
                    assert_eq!(headers[header::AUTHORIZATION], "Bearer agy-tok");
                    let parsed: Value = serde_json::from_slice(&body).unwrap();
                    assert_eq!(parsed["project"], "proj-agy");
                    Json(json!({ "response": { "totalTokens": 42 } })).into_response()
                }
                "/v1beta/models/gemini-2.5-flash:countTokens" => {
                    assert_eq!(headers["x-goog-api-key"], "gem-api-secret");
                    Json(json!({ "totalTokens": 15 })).into_response()
                }
                other => {
                    (StatusCode::NOT_FOUND, format!("unexpected path {other}")).into_response()
                }
            }
        },
    )))
    .await;

    let proxy = MockHttpProxy::start("proxy-t7", Some(upstream.addr), None).await;

    let app = App::open_for_mode(false).await.expect("open app");
    app.set_antigravity_endpoints(Some(fixture_endpoints()))
        .await;

    save_connections(&[
        antigravity_conn_json(
            "acct-agy",
            "AGY-Main",
            &["gemini-2.5-pro"],
            "agy-tok",
            "rt-agy",
            now() + 3600,
            Some("proj-agy"),
            &proxy.url(),
            None,
        ),
        gemini_conn_json(
            "acct-gem",
            "Gemini-Key",
            "http://generativelanguage.fixture.invalid",
            &["gemini-2.5-pro", "gemini-2.5-flash"],
            "gem-api-secret",
            Some(&proxy.url()),
        ),
    ]);

    let router = control::router(app.clone());

    // 1. Auth checks: bad key -> 401; x-goog-api-key, ?key=, Authorization: Bearer -> 200.
    let bad_resp = router
        .clone()
        .oneshot(
            Request::get("/v1beta/models")
                .header("x-goog-api-key", "definitely-wrong-key")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_resp.status(), StatusCode::UNAUTHORIZED);

    let list_hdr = router
        .clone()
        .oneshot(
            Request::get("/v1beta/models")
                .header("x-goog-api-key", &app.api_token)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list_hdr.status(), StatusCode::OK);
    let models_json = read_json_body(list_hdr).await;
    let model_names: Vec<&str> = models_json["models"]
        .as_array()
        .expect("models array")
        .iter()
        .filter_map(|m| m["name"].as_str())
        .collect();
    assert!(
        model_names.contains(&"models/gemini-2.5-pro"),
        "colliding raw model must remain exposed in /v1beta/models: {model_names:?}"
    );
    assert!(model_names.contains(&"models/gemini-2.5-flash"));

    let list_query = router
        .clone()
        .oneshot(
            Request::get(format!("/v1beta/models?key={}", app.api_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list_query.status(), StatusCode::OK);

    let get_bearer = router
        .clone()
        .oneshot(
            Request::get("/v1beta/models/gemini-2.5-pro")
                .header(header::AUTHORIZATION, format!("Bearer {}", app.api_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(get_bearer.status(), StatusCode::OK);
    let get_json = read_json_body(get_bearer).await;
    assert_eq!(get_json["name"], "models/gemini-2.5-pro");

    // 2. `:streamGenerateContent?alt=sse` unwraps Antigravity SSE cleanly and meters usageMetadata.
    let sse_resp = router
        .clone()
        .oneshot(
            Request::post("/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse")
                .header("x-goog-api-key", &app.api_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("stream test")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(sse_resp.status(), StatusCode::OK);
    let content_type = sse_resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(
        content_type.contains("text/event-stream"),
        "expected text/event-stream, got {content_type:?}"
    );
    let req_id = sse_resp
        .headers()
        .get("x-modelcat-request-id")
        .and_then(|v| v.to_str().ok())
        .expect("x-modelcat-request-id header")
        .to_owned();

    let sse_bytes = axum::body::to_bytes(sse_resp.into_body(), 64 * 1024)
        .await
        .unwrap();
    let sse_text = String::from_utf8(sse_bytes.to_vec()).unwrap();
    assert!(sse_text.contains("hello "));
    assert!(sse_text.contains("world"));
    assert!(sse_text.contains("\"candidates\""));
    assert!(
        !sse_text.contains("\"response\":"),
        "Antigravity outer envelope must be unwrapped from native Gemini SSE: {sse_text}"
    );

    // Wait briefly for `trace_response` background task to persist metered LocalRecord.
    let mut metered = None;
    for _ in 0..40 {
        let found = app
            .records
            .lock()
            .unwrap()
            .iter()
            .find(|r| r.id == req_id)
            .cloned();
        if let Some(rec) = found {
            metered = Some(rec);
            break;
        }
        tokio::time::sleep(Duration::from_millis(15)).await;
    }
    let rec = metered.expect("LocalRecord must be metered for SSE response");
    assert_eq!(rec.input_tokens, 19);
    assert_eq!(rec.output_tokens, 7);
    assert_eq!(rec.cache_tokens, 3);

    // 3. `:countTokens` works on both Antigravity (`Bearer`) and GeminiApiKey (`?key=`).
    let ct_agy = router
        .clone()
        .oneshot(
            Request::post("/v1beta/models/gemini-2.5-pro:countTokens")
                .header(header::AUTHORIZATION, format!("Bearer {}", app.api_token))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("count agy")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ct_agy.status(), StatusCode::OK);
    let ct_agy_json = read_json_body(ct_agy).await;
    assert_eq!(ct_agy_json["totalTokens"], 42);

    let ct_gem = router
        .oneshot(
            Request::post(format!(
                "/v1beta/models/gemini-2.5-flash:countTokens?key={}",
                app.api_token
            ))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(sample_generate_body("count gem")))
            .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ct_gem.status(), StatusCode::OK);
    let ct_gem_json = read_json_body(ct_gem).await;
    assert_eq!(ct_gem_json["totalTokens"], 15);
}

/// T8: `acct-A` cooling in pool, `acct-B` healthy. `POST /api/connections/acct-A/test` bypasses
/// pool rotation, hits `acct-A` exclusively via `MockProxyA`, and returns `egress_ip`,
/// `ttft_ms`, `project`, `token_expires_at`, and `cooldown_until`.
#[tokio::test]
async fn t8_targeted_connection_test_bypasses_pool_and_reports_diagnostics() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t8-targeted-test");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");

    let upstream_hits_a = Arc::new(AtomicUsize::new(0));
    let upstream_hits_b = Arc::new(AtomicUsize::new(0));
    let ha = Arc::clone(&upstream_hits_a);
    let hb = Arc::clone(&upstream_hits_b);

    let upstream = MockUpstream::start(Router::new().fallback(any(
        move |uri: Uri, headers: HeaderMap| {
            let ha = Arc::clone(&ha);
            let hb = Arc::clone(&hb);
            async move {
                assert_eq!(uri.path(), "/v1internal:generateContent");
                let auth = headers
                    .get(header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                if auth == "Bearer tok-a" {
                    ha.fetch_add(1, Ordering::SeqCst);
                    Json(agy_ok_envelope("probe-a-ok", 3, 1)).into_response()
                } else if auth == "Bearer tok-b" {
                    hb.fetch_add(1, Ordering::SeqCst);
                    Json(agy_ok_envelope("probe-b-ok", 3, 1)).into_response()
                } else {
                    StatusCode::UNAUTHORIZED.into_response()
                }
            }
        },
    )))
    .await;

    let proxy_a =
        MockHttpProxy::start("proxy-a", Some(upstream.addr), Some("198.51.100.7")).await;
    let proxy_b =
        MockHttpProxy::start("proxy-b", Some(upstream.addr), Some("203.0.113.8")).await;

    let app = App::open_for_mode(false).await.expect("open app");
    app.set_antigravity_endpoints(Some(fixture_endpoints()))
        .await;

    let exp_a = now() + 3600;
    save_connections(&[
        antigravity_conn_json(
            "acct-A",
            "AGY-Cooling",
            &["gemini-2.5-pro"],
            "tok-a",
            "rt-a",
            exp_a,
            Some("proj-a"),
            &proxy_a.url(),
            Some("http://ip-probe.fixture.invalid/ip"),
        ),
        antigravity_conn_json(
            "acct-B",
            "AGY-Healthy",
            &["gemini-2.5-pro"],
            "tok-b",
            "rt-b",
            now() + 3600,
            Some("proj-b"),
            &proxy_b.url(),
            Some("http://ip-probe.fixture.invalid/ip"),
        ),
    ]);

    // Put acct-A into active cooldown in ConnectionPool while acct-B stays healthy.
    let now_ts = now();
    let cand_a = vec![PoolCandidate {
        id: "acct-A".into(),
        label: "AGY-Cooling".into(),
        protocol: "antigravity".into(),
        models: vec!["gemini-2.5-pro".into()],
        enabled: true,
        priority: 0,
    }];
    let (_, mut lease) = app
        .connection_pool
        .acquire(
            &cand_a,
            "gemini-2.5-pro",
            None,
            Some("acct-A"),
            &HashSet::new(),
            now_ts,
        )
        .expect("acquire acct-A");
    let expected_cooldown = now_ts + 300;
    app.connection_pool.record_error(
        &mut lease,
        asale_client_core::pool::UpstreamErrorKind::RateLimited {
            reset_at: Some(expected_cooldown),
        },
        "429 cooling",
        false,
        now_ts,
    );

    let router = control::router(app.clone());
    let resp = router
        .oneshot(
            Request::post("/api/connections/acct-A/test")
                .header(header::AUTHORIZATION, format!("Bearer {}", app.token))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "check_ip": true }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let report = read_json_body(resp).await;

    assert_eq!(report["ok"], true);
    assert_eq!(report["status"], "healthy");
    assert_eq!(report["connection_id"], "acct-A");
    assert_eq!(report["egress_ip"], "198.51.100.7");
    assert_eq!(report["proxy_ok"], true);
    assert!(report["ttft_ms"].as_u64().is_some());
    assert_eq!(report["project"], "proj-a");
    assert_eq!(report["token_expires_at"], exp_a);
    assert_eq!(report["cooldown_until"], expected_cooldown);

    // Strictly bypassed pool: hit acct-A via MockProxyA (IP probe + inference), 0 hits on MockProxyB / acct-B.
    assert_eq!(upstream_hits_a.load(Ordering::SeqCst), 1);
    assert_eq!(upstream_hits_b.load(Ordering::SeqCst), 0);
    assert_eq!(proxy_a.hit_count(), 2);
    assert_eq!(proxy_b.hit_count(), 0);
}

/// T9: Temp app dirs with `cmux.app` & `Ghostty.app`, project dir with spaces & single quotes,
/// sentinel `$HOME/.gemini/antigravity-cli/settings.json` remains byte-for-byte untouched.
#[tokio::test]
async fn t9_agy_launcher_command_construction_and_zero_config_mutation() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t9-agy-launcher");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");

    let fake_home = env.path().join("home");
    let agy_cfg_dir = fake_home.join(".gemini").join("antigravity-cli");
    std::fs::create_dir_all(&agy_cfg_dir).unwrap();
    let sentinel_path = agy_cfg_dir.join("settings.json");
    let sentinel_bytes = b"{\"sentinel\":true}\n";
    std::fs::write(&sentinel_path, sentinel_bytes).unwrap();
    let mtime_before = std::fs::metadata(&sentinel_path)
        .unwrap()
        .modified()
        .unwrap();
    env.env.set("HOME", &fake_home);

    // Mock macOS Applications dir with cmux.app & Ghostty.app, plus empty bin dir.
    let apps_dir = env.path().join("Applications");
    let bin_dir = env.path().join("bin");
    std::fs::create_dir_all(apps_dir.join("cmux.app")).unwrap();
    std::fs::create_dir_all(apps_dir.join("Ghostty.app")).unwrap();
    std::fs::create_dir_all(&bin_dir).unwrap();

    let detected = detect_terminals_in(&[apps_dir.as_path()], &[bin_dir.as_path()]);
    let cmux = detected
        .iter()
        .find(|t| t.id == TerminalApp::Cmux)
        .expect("Cmux entry");
    let ghostty = detected
        .iter()
        .find(|t| t.id == TerminalApp::Ghostty)
        .expect("Ghostty entry");
    let iterm = detected
        .iter()
        .find(|t| t.id == TerminalApp::ITerm2)
        .expect("ITerm2 entry");
    assert!(cmux.available);
    assert!(ghostty.available);
    assert!(!iterm.available);
    assert_eq!(default_preferred_terminal(&detected), TerminalApp::Cmux);

    // Project directory containing both spaces and single quotes.
    let project_dir = env.path().join("my 'repo' dir");
    std::fs::create_dir_all(&project_dir).unwrap();

    let api_key = "mc-local-secret-key-999";
    let plan = build_launch_plan(
        &project_dir,
        "http://127.0.0.1:19701/",
        api_key,
        Some("gemini-2.5-pro"),
        &["--verbose".into()],
    )
    .expect("build launch plan");

    assert_eq!(plan.base_url, "http://127.0.0.1:19701");
    let settings: Value = serde_json::from_str(&plan.settings_json).expect("valid settings JSON");
    assert_eq!(
        settings,
        json!({
            "modelProvider": "gemini",
            "model": "gemini-2.5-pro"
        })
    );
    assert_eq!(
        plan.env.get("GEMINI_API_KEY").map(String::as_str),
        Some(api_key)
    );
    assert_eq!(
        plan.env.get("GOOGLE_GEMINI_BASE_URL").map(String::as_str),
        Some("http://127.0.0.1:19701")
    );
    assert_eq!(
        plan.argv,
        vec![
            "agy".to_string(),
            "--settings".to_string(),
            plan.settings_json.clone(),
            "--model".to_string(),
            "gemini-2.5-pro".to_string(),
            "--verbose".to_string()
        ]
    );
    assert!(
        plan.shell_command.contains("my '\\''repo'\\'' dir"),
        "POSIX single-quote escaping required in shell_command: {}",
        plan.shell_command
    );
    assert!(plan.shell_command.contains(api_key));
    assert!(
        !plan.display_command.contains(api_key),
        "display_command must mask api_key"
    );
    assert!(plan.display_command.contains("GEMINI_API_KEY='••••'"));

    // Write ephemeral 0700 script and exercise HTTP `/api/launcher/agy/preview` as well.
    let script_path =
        write_ephemeral_script(&env.path().join("launchers"), &plan).expect("write script");
    assert!(script_path.is_file());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&script_path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o700);
    }

    let app = App::open_for_mode(false).await.expect("open app");
    let router = control::router(app.clone());
    let preview_resp = router
        .oneshot(
            Request::post("/api/launcher/agy/preview")
                .header(header::AUTHORIZATION, format!("Bearer {}", app.token))
                .header(header::HOST, "127.0.0.1:19701")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "project_dir": project_dir.to_string_lossy(),
                        "model": "gemini-2.5-pro",
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(preview_resp.status(), StatusCode::OK);
    let preview_json = read_json_body(preview_resp).await;
    assert_eq!(preview_json["base_url"], "http://127.0.0.1:19701");

    // Sentinel `$HOME/.gemini/antigravity-cli/settings.json` must remain byte-for-byte untouched.
    let actual_bytes = std::fs::read(&sentinel_path).unwrap();
    let mtime_after = std::fs::metadata(&sentinel_path)
        .unwrap()
        .modified()
        .unwrap();
    assert_eq!(actual_bytes, sentinel_bytes);
    assert_eq!(mtime_after, mtime_before);
}

/// T10: Empty data dir (no `platform-verified`, no Lima on `PATH`, `HTTPS_PROXY=http://127.0.0.1:1`).
/// `LocalHostState` starts cleanly on loopback, `/healthz` returns `200`, and `/api/status`
/// reports `vm_workspace == false`.
#[tokio::test]
async fn t10_lightweight_local_host_mode_boots_without_vm_or_platform_gate() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t10-local-host");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");
    env.env.set("HTTP_PROXY", "http://127.0.0.1:1");

    // Strip PATH to an empty directory so `limactl` / external platform binaries cannot exist.
    let empty_bin = env.path().join("empty-bin");
    std::fs::create_dir_all(&empty_bin).unwrap();
    env.env.set("PATH", &empty_bin);

    // Ensure data dir starts completely empty (no platform-verified, no VM files).
    assert!(!env.path().join("platform-verified").exists());

    let cfg_path = env.path().join("target-mode.json");
    let local_host = LocalHostState::from_config_path(cfg_path);
    assert_eq!(
        local_host.current_mode(),
        TargetMode::LocalHost {
            bind: "127.0.0.1:19701".into(),
        }
    );

    // Boot in-process LocalHost server on an ephemeral loopback port (`127.0.0.1:0`).
    let view = local_host
        .set_target_mode(
            TargetMode::LocalHost {
                bind: "127.0.0.1:0".into(),
            },
            None,
        )
        .await
        .expect("LocalHostState must start cleanly without Lima or platform gate");

    assert_eq!(view.mode, "local_host");
    assert!(view.healthy);
    let active_url = view.active_url.expect("active_url must be present");
    let token = view.token.expect("control token must be present");
    assert!(active_url.starts_with("http://127.0.0.1:"));

    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .expect("build loopback client");

    // 1. `/healthz` returns 200 OK.
    let health = client
        .get(format!("{active_url}/healthz"))
        .send()
        .await
        .expect("GET /healthz");
    assert_eq!(health.status(), StatusCode::OK);
    let health_json: Value = health.json().await.expect("parse /healthz JSON");
    assert_eq!(health_json["ok"], true);
    assert_eq!(health_json["name"], "channel-node");

    // 2. `/api/status` returns 200 OK with `vm_workspace == false`.
    let status = client
        .get(format!("{active_url}/api/status"))
        .bearer_auth(&token)
        .send()
        .await
        .expect("GET /api/status");
    assert_eq!(status.status(), StatusCode::OK);
    let status_json: Value = status.json().await.expect("parse /api/status JSON");
    assert_eq!(status_json["vm_workspace"], false);

    // Graceful shutdown.
    local_host.shutdown_local_host().await;
}

#[derive(Clone)]
struct MockCatRelayState {
    valid_tokens: Arc<Vec<String>>,
    target_map: Arc<std::collections::HashMap<String, SocketAddr>>,
    unavailable_regions: Arc<Vec<String>>,
    queries: Arc<Mutex<Vec<(String, Option<String>, Option<String>, String)>>>,
    tunnel_hits: Arc<AtomicUsize>,
}

struct MockCatGateway {
    addr: SocketAddr,
    handle: tokio::task::JoinHandle<()>,
}

impl MockCatGateway {
    async fn start(state: MockCatRelayState) -> Self {
        use tokio_tungstenite::tungstenite::handshake::server::{
            ErrorResponse, Request as WsRequest, Response as WsResponse,
        };

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock CAT gateway");
        let addr = listener.local_addr().expect("mock CAT gateway addr");
        let handle = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let conn_state = state.clone();
                tokio::spawn(async move {
                    use tokio::io::{AsyncReadExt, AsyncWriteExt};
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
                    let cb = move |req: &WsRequest,
                                   resp: WsResponse|
                          -> Result<WsResponse, ErrorResponse> {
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
                        let token = auth.strip_prefix("Bearer ").unwrap_or("");
                        if !conn_state.valid_tokens.iter().any(|t| t == token) {
                            return Err(make_err(401, "unauthorized"));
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
                        conn_state.queries.lock().unwrap().push((
                            target.clone(),
                            account,
                            region.clone(),
                            token.to_owned(),
                        ));

                        if let Some(ref reg) = region {
                            if conn_state.unavailable_regions.iter().any(|r| r == reg) {
                                return Err(make_err(503, "region_unavailable"));
                            }
                        }
                        let Some(&mapped) = conn_state.target_map.get(&target) else {
                            return Err(make_err(403, "target not allowlisted"));
                        };
                        *chosen_cb.lock().unwrap() = Some(mapped);
                        conn_state.tunnel_hits.fetch_add(1, Ordering::SeqCst);
                        Ok(resp)
                    };

                    let Ok(ws) = tokio_tungstenite::accept_hdr_async(stream, cb).await else {
                        return;
                    };
                    let mapped = *chosen_target.lock().unwrap();
                    if let Some(mapped) = mapped {
                        pump_mock_cat_ws_to_tcp(ws, mapped).await;
                    }
                });
            }
        });
        Self { addr, handle }
    }
}

impl Drop for MockCatGateway {
    fn drop(&mut self) {
        self.handle.abort();
    }
}

async fn pump_mock_cat_ws_to_tcp(
    ws: tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>,
    target: SocketAddr,
) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio_tungstenite::tungstenite::Message as WsMsg;

    let (mut ws_sink, mut ws_stream) = ws.split();
    let Ok(mut tcp) = tokio::net::TcpStream::connect(target).await else {
        let _ = ws_sink.send(WsMsg::Close(None)).await;
        return;
    };
    let (mut tcp_read, mut tcp_write) = tcp.split();
    let mut buf = vec![0u8; 16 * 1024];
    loop {
        tokio::select! {
            read_res = tcp_read.read(&mut buf) => {
                match read_res {
                    Ok(0) | Err(_) => {
                        let _ = ws_sink.send(WsMsg::Close(None)).await;
                        break;
                    }
                    Ok(n) => {
                        if ws_sink.send(WsMsg::Binary(buf[..n].to_vec())).await.is_err() {
                            break;
                        }
                    }
                }
            }
            ws_msg = ws_stream.next() => {
                match ws_msg {
                    Some(Ok(WsMsg::Binary(data))) => {
                        if tcp_write.write_all(&data).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(WsMsg::Close(_))) | None | Some(Err(_)) => {
                        let _ = tcp_write.shutdown().await;
                        break;
                    }
                    Some(Ok(_)) => {}
                }
            }
        }
    }
}

/// T11: Full Antigravity + GeminiApiKey inference, targeted `POST /api/connections/:id/test`,
/// encrypted CAT relay key redaction, bound `node_secret` fallback, region-pinning (`sg`/`us`),
/// and AGY `/browser` loopback bridge handoff — 100% offline under `HTTPS_PROXY=http://127.0.0.1:1`.
#[tokio::test]
async fn t11_cat_relay_end_to_end_agy_gemini_inference_and_targeted_test() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t11-cat-relay-e2e");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");
    env.env.set("HTTP_PROXY", "http://127.0.0.1:1");
    env.env.set("ASALE_OAUTH_CLIENT_SECRET_ANTIGRAVITY", "test-agy-secret");

    let agy_hits = Arc::new(AtomicUsize::new(0));
    let agy_hits_bg = Arc::clone(&agy_hits);
    let agy_upstream = MockUpstream::start(Router::new().route(
        "/v1internal:generateContent",
        any(move || {
            let hits = Arc::clone(&agy_hits_bg);
            async move {
                hits.fetch_add(1, Ordering::SeqCst);
                Json(agy_ok_envelope("hello-via-cat-agy", 12, 6))
            }
        }),
    ))
    .await;

    let gemini_hits = Arc::new(AtomicUsize::new(0));
    let gemini_hits_bg = Arc::clone(&gemini_hits);
    let gemini_upstream = MockUpstream::start(Router::new().route(
        "/v1beta/models/:spec",
        any(move || {
            let hits = Arc::clone(&gemini_hits_bg);
            async move {
                hits.fetch_add(1, Ordering::SeqCst);
                Json(json!({
                    "candidates": [{
                        "content": { "role": "model", "parts": [{ "text": "hello-via-cat-gemini" }] }
                    }],
                    "usageMetadata": { "promptTokenCount": 8, "candidatesTokenCount": 4 }
                }))
            }
        }),
    ))
    .await;

    let probe_upstream = MockUpstream::start(Router::new().route(
        "/ip",
        get(|| async { Json(json!({ "ip": "203.0.113.55" })) }),
    ))
    .await;

    let mut target_map = std::collections::HashMap::new();
    target_map.insert(
        "daily-cloudcode-pa.fixture.invalid:80".to_owned(),
        agy_upstream.addr,
    );
    target_map.insert(
        "generativelanguage.fixture.invalid:80".to_owned(),
        gemini_upstream.addr,
    );
    target_map.insert("probe.fixture.invalid:80".to_owned(), probe_upstream.addr);

    let queries = Arc::new(Mutex::new(Vec::new()));
    let tunnel_hits = Arc::new(AtomicUsize::new(0));
    let cat_state = MockCatRelayState {
        valid_tokens: Arc::new(vec!["sk-cat-explicit".into(), "node-secret-bound".into()]),
        target_map: Arc::new(target_map),
        unavailable_regions: Arc::new(vec![]),
        queries: Arc::clone(&queries),
        tunnel_hits: Arc::clone(&tunnel_hits),
    };
    let cat_gateway = MockCatGateway::start(cat_state).await;
    let gateway_url = format!("http://{}", cat_gateway.addr);

    // Store encrypted CAT key in keychain for Antigravity connection.
    let agy_key_ref = cat_relay::cat_relay_key_ref("agy-cat");
    keychain::set(&agy_key_ref, "sk-cat-explicit").expect("store cat relay key");

    let agy_conn = json!({
        "id": "agy-cat",
        "label": "AGY-SG-CAT",
        "base": "http://daily-cloudcode-pa.fixture.invalid/v1internal",
        "protocol": "antigravity",
        "models": ["gemini-2.5-pro"],
        "key": "valid-agy-token",
        "antigravity": {
            "refresh_token": "rt-cat",
            "expires_at": now() + 3600,
            "email": "sg@fixture.invalid",
            "project": "proj-sg",
            "project_resolved_at": now(),
            "models_cached_at": now()
        },
        "network_policy": {
            "mode": "cat_relay",
            "gateway_url": gateway_url,
            "region": "sg",
            "account_slot": "slot-agy",
            "auth_key_ref": agy_key_ref,
            "strict_egress_lock": true,
            "ip_probe_url": "http://probe.fixture.invalid/ip"
        },
        "enabled": true
    });

    // GeminiApiKey connection leaves auth_key_ref unset so it reuses bound Binding.node_secret.
    let gemini_conn = json!({
        "id": "gemini-cat",
        "label": "Gemini-US-CAT",
        "base": "http://generativelanguage.fixture.invalid",
        "protocol": "gemini_api_key",
        "models": ["gemini-2.5-flash"],
        "key": "AIzaSy-cat-test",
        "network_policy": {
            "mode": "cat_relay",
            "gateway_url": gateway_url,
            "region": "us",
            "strict_egress_lock": true,
            "ip_probe_url": "http://probe.fixture.invalid/ip"
        },
        "enabled": true
    });

    save_connections(&[agy_conn, gemini_conn]);

    let app = App::open_for_mode(false).await.expect("open app");
    app.set_antigravity_endpoints(Some(fixture_endpoints())).await;
    *app.binding.write().await = Some(Binding {
        gateway_url: gateway_url.clone(),
        node_id: "node-1".into(),
        node_secret: "node-secret-bound".into(),
        gateway_public_key: String::new(),
        currency: "USD".into(),
        owner_user_id: None,
        node_name: None,
    });

    let router = control::router(app.clone());

    // 1. Verify GET /api/connections redacts CAT relay key & internal auth_key_ref.
    let list_resp = router
        .clone()
        .oneshot(
            Request::get("/api/connections")
                .header(header::AUTHORIZATION, format!("Bearer {}", app.token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list_resp.status(), StatusCode::OK);
    let list_json = read_json_body(list_resp).await;
    let raw_list = serde_json::to_string(&list_json).unwrap();
    assert!(!raw_list.contains("sk-cat-explicit"), "plaintext CAT key leaked");
    assert!(!raw_list.contains("cat_relay_key.agy-cat"), "internal auth_key_ref leaked");
    let conns = list_json["connections"].as_array().unwrap();
    let agy_view = conns.iter().find(|c| c["id"] == "agy-cat").unwrap();
    assert_eq!(agy_view["has_cat_relay_key"], true);
    assert_eq!(agy_view["network_policy"]["mode"], "cat_relay");
    assert_eq!(agy_view["network_policy"]["region"], "sg");
    assert!(agy_view["network_policy"].get("auth_key_ref").is_none());
    let gem_view = conns.iter().find(|c| c["id"] == "gemini-cat").unwrap();
    assert_eq!(gem_view["has_cat_relay_key"], false);

    // 2. Antigravity inference via /v1beta/models/gemini-2.5-pro:generateContent -> CAT relay (region=sg).
    let agy_inf = router
        .clone()
        .oneshot(
            Request::post("/v1beta/models/gemini-2.5-pro:generateContent")
                .header("x-goog-api-key", &app.api_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("hi sg")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(agy_inf.status(), StatusCode::OK);
    let agy_inf_json = read_json_body(agy_inf).await;
    assert_eq!(
        agy_inf_json["candidates"][0]["content"]["parts"][0]["text"],
        "hello-via-cat-agy"
    );

    // 3. GeminiApiKey inference via /v1beta/models/gemini-2.5-flash:generateContent -> CAT relay (region=us, bound node_secret).
    let gem_inf = router
        .clone()
        .oneshot(
            Request::post("/v1beta/models/gemini-2.5-flash:generateContent")
                .header("x-goog-api-key", &app.api_token)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(sample_generate_body("hi us")))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(gem_inf.status(), StatusCode::OK);
    let gem_inf_json = read_json_body(gem_inf).await;
    assert_eq!(
        gem_inf_json["candidates"][0]["content"]["parts"][0]["text"],
        "hello-via-cat-gemini"
    );

    // 4. Targeted diagnostics POST /api/connections/:id/test for both Antigravity & GeminiApiKey through CAT relay.
    for (conn_id, expected_model) in [("agy-cat", "gemini-2.5-pro"), ("gemini-cat", "gemini-2.5-flash")] {
        let test_resp = router
            .clone()
            .oneshot(
                Request::post(format!("/api/connections/{conn_id}/test"))
                    .header(header::AUTHORIZATION, format!("Bearer {}", app.token))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "model": expected_model }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(test_resp.status(), StatusCode::OK);
        let report = read_json_body(test_resp).await;
        assert_eq!(report["ok"], true, "test report for {conn_id}: {report}");
        assert_eq!(report["status"], "healthy");
        assert_eq!(report["egress_mode"], "cat_relay");
        assert_eq!(report["egress_ip"], "203.0.113.55");
        assert_eq!(report["proxy_ok"], true);
    }

    assert_eq!(agy_hits.load(Ordering::SeqCst), 2);
    assert_eq!(gemini_hits.load(Ordering::SeqCst), 2);
    assert!(tunnel_hits.load(Ordering::SeqCst) >= 6);

    // Confirm both region tags and tokens were transmitted cleanly to the CAT WS tunnel.
    let recorded = queries.lock().unwrap().clone();
    assert!(
        recorded.iter().any(|(t, acct, reg, tok)| {
            t == "daily-cloudcode-pa.fixture.invalid:80"
                && acct.as_deref() == Some("slot-agy")
                && reg.as_deref() == Some("sg")
                && tok == "sk-cat-explicit"
        }),
        "missing expected AGY CAT tunnel query in {recorded:?}"
    );
    assert!(
        recorded.iter().any(|(t, acct, reg, tok)| {
            t == "generativelanguage.fixture.invalid:80"
                && acct.is_none()
                && reg.as_deref() == Some("us")
                && tok == "node-secret-bound"
        }),
        "missing expected Gemini bound-secret CAT tunnel query in {recorded:?}"
    );

    // 5. AGY OAuth start + GET /browser returns `{ authorize_url, proxy: "http://127.0.0.1:<port>" }` for isolated Chrome.
    let start_resp = router
        .clone()
        .oneshot(
            Request::post("/api/connections/antigravity/start")
                .header(header::AUTHORIZATION, format!("Bearer {}", app.token))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "label": "AGY-CAT-Login",
                        "network_policy": {
                            "mode": "cat_relay",
                            "gateway_url": gateway_url,
                            "region": "sg",
                            "strict_egress_lock": true
                        },
                        "cat_relay_key": "sk-cat-explicit"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(start_resp.status(), StatusCode::OK);
    let start_json = read_json_body(start_resp).await;
    let flow_id = start_json["id"].as_str().unwrap().to_owned();

    let browser_resp = router
        .clone()
        .oneshot(
            Request::get(format!("/api/connections/antigravity/{flow_id}/browser"))
                .header(header::AUTHORIZATION, format!("Bearer {}", app.token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(browser_resp.status(), StatusCode::OK);
    let browser_json = read_json_body(browser_resp).await;
    assert_eq!(browser_json["egress_mode"], "cat_relay");
    assert!(browser_json["authorize_url"]
        .as_str()
        .unwrap()
        .starts_with("http://accounts.fixture.invalid/o/oauth2/v2/auth"));
    assert!(
        browser_json["proxy"]
            .as_str()
            .unwrap()
            .starts_with("http://127.0.0.1:"),
        "expected local loopback CAT bridge proxy URL, got: {browser_json}"
    );

    let _ = router
        .oneshot(
            Request::post(format!("/api/connections/antigravity/{flow_id}/cancel"))
                .header(header::AUTHORIZATION, format!("Bearer {}", app.token))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    app.cat_relays.shutdown();
}

/// T12: CAT relay strict fail-closed on `503 region_unavailable` and unreachable CAT gateway,
/// with zero hits to a working ambient `HTTPS_PROXY` decoy.
#[tokio::test]
async fn t12_cat_relay_region_unavailable_503_and_dead_gateway_fail_closed() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t12-cat-relay-fail-closed");

    let decoy = MockHttpProxy::start("decoy", None, Some("198.51.100.99")).await;
    let decoy_url = format!("http://{}", decoy.addr);
    env.env.set("HTTPS_PROXY", &decoy_url);
    env.env.set("HTTP_PROXY", &decoy_url);
    env.env.set("https_proxy", &decoy_url);
    env.env.set("http_proxy", &decoy_url);

    let cat_state = MockCatRelayState {
        valid_tokens: Arc::new(vec!["sk-cat-valid".into()]),
        target_map: Arc::new(std::collections::HashMap::new()),
        unavailable_regions: Arc::new(vec!["my".into()]),
        queries: Arc::new(Mutex::new(Vec::new())),
        tunnel_hits: Arc::new(AtomicUsize::new(0)),
    };
    let cat_gateway = MockCatGateway::start(cat_state).await;

    let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let dead_addr = dead_listener.local_addr().unwrap();
    drop(dead_listener);

    let key_503 = cat_relay::cat_relay_key_ref("gemini-503");
    let key_dead = cat_relay::cat_relay_key_ref("gemini-dead");
    keychain::set(&key_503, "sk-cat-valid").unwrap();
    keychain::set(&key_dead, "sk-cat-valid").unwrap();

    let conn_503 = json!({
        "id": "gemini-503",
        "label": "Gemini-MY-Unavailable",
        "base": "http://generativelanguage.fixture.invalid",
        "protocol": "gemini_api_key",
        "models": ["gemini-2.5-flash"],
        "key": "AIzaSy-503",
        "network_policy": {
            "mode": "cat_relay",
            "gateway_url": format!("http://{}", cat_gateway.addr),
            "region": "my",
            "auth_key_ref": key_503,
            "strict_egress_lock": true,
            "ip_probe_url": "http://probe.fixture.invalid/ip"
        },
        "enabled": true
    });
    let conn_dead = json!({
        "id": "gemini-dead",
        "label": "Gemini-Dead-CAT",
        "base": "http://generativelanguage.fixture.invalid",
        "protocol": "gemini_api_key",
        "models": ["gemini-2.5-flash"],
        "key": "AIzaSy-dead",
        "network_policy": {
            "mode": "cat_relay",
            "gateway_url": format!("http://{dead_addr}"),
            "region": "sg",
            "auth_key_ref": key_dead,
            "strict_egress_lock": true,
            "ip_probe_url": "http://probe.fixture.invalid/ip"
        },
        "enabled": true
    });
    save_connections(&[conn_503, conn_dead]);

    let app = App::open_for_mode(false).await.expect("open app");
    let router = control::router(app.clone());

    for conn_id in ["gemini-503", "gemini-dead"] {
        let resp = router
            .clone()
            .oneshot(
                Request::post(format!("/api/connections/{conn_id}/test"))
                    .header(header::AUTHORIZATION, format!("Bearer {}", app.token))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({}).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let report = read_json_body(resp).await;
        assert_eq!(report["ok"], false, "{conn_id} must fail closed: {report}");
        assert_eq!(report["status"], "proxy_unreachable");
        assert_eq!(report["proxy_ok"], false);
    }

    assert_eq!(
        decoy.hits.load(Ordering::SeqCst),
        0,
        "decoy HTTPS_PROXY must receive zero hits when CAT relay rejects region (503) or is unreachable"
    );
    app.cat_relays.shutdown();
}
