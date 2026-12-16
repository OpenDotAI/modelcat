use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
    response::{IntoResponse, Response},
    Json, Router,
};
use channel_node::{
    keychain,
    state::{now, AntigravityEndpoints},
};
use hyper::{body::Incoming, server::conn::http1, service::service_fn};
use hyper_util::rt::TokioIo;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    ffi::OsString,
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
};
use uuid::Uuid;

pub(crate) const CONNECTIONS_KEY: &str = "node.model_connections";

/// Process-wide async lock serializing tests that mutate process-global env vars
/// (`CHANNEL_NODE_DATA`, `MODELCAT_DATA`, `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, `HOME`, `PATH`).
pub(crate) static TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// RAII temp directory located under `MODELCAT_TEST_ROOT` (if set) or `std::env::temp_dir()`.
pub(crate) struct SsdTempDir(PathBuf);

impl SsdTempDir {
    pub(crate) fn new(prefix: &str) -> Self {
        let root = std::env::var_os("MODELCAT_TEST_ROOT")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| std::env::temp_dir().join("modelcat-offline-tests"));
        let dir = root.join(format!("{prefix}-{}", Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).expect("create offline test directory");
        Self(dir)
    }

    pub(crate) fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for SsdTempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Captures and restores process-global environment variables on drop.
pub(crate) struct EnvGuard(Vec<(&'static str, Option<OsString>)>);

impl EnvGuard {
    pub(crate) fn capture(keys: &[&'static str]) -> Self {
        Self(keys.iter().map(|&k| (k, std::env::var_os(k))).collect())
    }

    pub(crate) fn set(&self, key: &str, value: impl AsRef<std::ffi::OsStr>) {
        std::env::set_var(key, value);
    }

    pub(crate) fn remove(&self, key: &str) {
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
pub(crate) struct IsolatedEnv {
    pub(crate) dir: SsdTempDir,
    pub(crate) env: EnvGuard,
}

impl IsolatedEnv {
    pub(crate) fn new(prefix: &str) -> Self {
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

    pub(crate) fn path(&self) -> &Path {
        self.dir.path()
    }
}

/// Local mock HTTP forward / CONNECT proxy running on `127.0.0.1:0`.
///
/// Counts every proxied request in `hits`, optionally serves `/ip` directly with a synthetic
/// egress IP, and forwards all other requests to `forward_to` with an `x-mock-proxy` tag header.
pub(crate) struct MockHttpProxy {
    pub(crate) addr: SocketAddr,
    pub(crate) hits: Arc<AtomicUsize>,
    handle: tokio::task::JoinHandle<()>,
}

impl MockHttpProxy {
    pub(crate) async fn start(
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

    pub(crate) fn url(&self) -> String {
        format!("http://{}", self.addr)
    }

    pub(crate) fn hit_count(&self) -> usize {
        self.hits.load(Ordering::SeqCst)
    }
}

impl Drop for MockHttpProxy {
    fn drop(&mut self) {
        self.handle.abort();
    }
}

pub(crate) struct MockUpstream {
    pub(crate) addr: SocketAddr,
    handle: tokio::task::JoinHandle<()>,
}

impl MockUpstream {
    pub(crate) async fn start(router: Router) -> Self {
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

pub(crate) fn fixture_endpoints() -> AntigravityEndpoints {
    AntigravityEndpoints {
        authorize_url: "http://accounts.fixture.invalid/o/oauth2/v2/auth".into(),
        token_url: "http://oauth2.fixture.invalid/oauth2/token".into(),
        control_base: "http://cloudcode-pa.fixture.invalid/v1internal".into(),
        inference_base: "http://daily-cloudcode-pa.fixture.invalid/v1internal".into(),
    }
}

pub(crate) fn pinned_model_id(conn_id: &str, model: &str) -> String {
    format!("connection/{conn_id}/{:x}", Sha256::digest(model.as_bytes()))
}

pub(crate) fn save_connections(conns: &[Value]) {
    keychain::set(
        CONNECTIONS_KEY,
        &serde_json::to_string(conns).expect("serialize connections"),
    )
    .expect("persist connections to keychain");
}

pub(crate) fn load_connections() -> Vec<Value> {
    let raw = keychain::get(CONNECTIONS_KEY)
        .expect("read connections from keychain")
        .expect("connections entry must exist");
    serde_json::from_str(&raw).expect("parse connections JSON")
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn antigravity_conn_json(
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

pub(crate) fn gemini_conn_json(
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

pub(crate) fn agy_ok_envelope(text: &str, prompt_tokens: i64, output_tokens: i64) -> Value {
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

pub(crate) fn sample_generate_body(text: &str) -> String {
    json!({
        "contents": [{
            "role": "user",
            "parts": [{ "text": text }]
        }]
    })
    .to_string()
}

pub(crate) async fn read_json_body(resp: Response) -> Value {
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

