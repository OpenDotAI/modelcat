//! Per-account strict network egress policy and cached HTTP client pool.
//!
//! Every outbound request for an account obtains its `reqwest::Client` through
//! [`ProxyClientCache::client_for`] so proxy errors fail closed and never
//! silently fall back to the host's direct network or ambient `HTTPS_PROXY`
//! environment variables.

use std::collections::HashMap;
use std::fmt;
use std::net::IpAddr;
use std::path::Path;
use std::sync::RwLock;
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const NON_STREAMING_REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
const IP_PROBE_TIMEOUT: Duration = Duration::from_secs(10);

fn default_true() -> bool {
    true
}

fn normalize_proxy_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("socks5://") {
        format!("socks5h://{rest}")
    } else {
        trimmed.to_string()
    }
}

fn is_off(value: &str) -> bool {
    matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "off" | "none" | "direct"
    )
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum EgressMode {
    /// CAT platform managed zero-MITM relay tunnel.
    CatRelay {
        #[serde(default)]
        gateway_url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        region: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        account_slot: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        auth_key_ref: Option<String>,
    },
    /// Dedicated proxy locked to this account (recommended for Antigravity OAuth).
    DedicatedProxy { proxy_url: String },
    /// Explicitly direct (no proxy; ignores env/OS proxies via `.no_proxy()`).
    Direct,
    /// Inherit workspace `Config.upstream_proxy` (resolved at client build time).
    InheritWorkspace,
}

impl Default for EgressMode {
    fn default() -> Self {
        Self::InheritWorkspace
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccountNetworkPolicy {
    #[serde(flatten)]
    pub mode: EgressMode,
    /// When true (default), any missing/invalid/unreachable proxy FAILS CLOSED.
    /// NEVER falls back to direct/host network.
    #[serde(default = "default_true")]
    pub strict_egress_lock: bool,
    /// Optional IP echo endpoint for `POST /api/connections/:id/test`
    /// (default: none unless configured or passed in test).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ip_probe_url: Option<String>,
}

impl Default for AccountNetworkPolicy {
    fn default() -> Self {
        Self {
            mode: EgressMode::InheritWorkspace,
            strict_egress_lock: true,
            ip_probe_url: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EgressError {
    ProxyRequiredButMissing,
    InvalidProxyUrl(String),
    CatRelayAuthMissing,
    CatRelayBridgeFailed(String),
    ClientBuildFailed(String),
}

impl fmt::Display for EgressError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ProxyRequiredButMissing => {
                write!(f, "dedicated proxy is required but proxy_url is empty")
            }
            Self::InvalidProxyUrl(reason) => write!(f, "invalid proxy URL: {reason}"),
            Self::CatRelayAuthMissing => {
                write!(
                    f,
                    "尚未配置全局 CAT 鉴权 Key，请前往网络设置配置，或先将节点绑定到同一 CAT 网关"
                )
            }
            Self::CatRelayBridgeFailed(reason) => {
                write!(f, "CAT 托管中继桥接启动失败：{reason}")
            }
            Self::ClientBuildFailed(reason) => write!(f, "failed to build HTTP client: {reason}"),
        }
    }
}

impl std::error::Error for EgressError {}

/// Cache key normalizes proxy URL, streaming profile, and loopback policy.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct ClientKey {
    proxy_url: Option<String>,
    streaming: bool,
    bypass_loopback: bool,
}

pub struct ProxyClientCache {
    clients: RwLock<HashMap<ClientKey, reqwest::Client>>,
}

impl Default for ProxyClientCache {
    fn default() -> Self {
        Self::new()
    }
}

impl ProxyClientCache {
    pub fn new() -> Self {
        Self {
            clients: RwLock::new(HashMap::new()),
        }
    }

    /// Resolve effective proxy URL according to policy + workspace config.
    /// Fails closed if `DedicatedProxy` is empty/invalid or if `InheritWorkspace`
    /// has an invalid proxy while `strict_egress_lock` is true.
    pub fn resolve_proxy<'a>(
        policy: &'a AccountNetworkPolicy,
        workspace: &'a crate::config::Config,
    ) -> std::result::Result<Option<String>, EgressError> {
        match &policy.mode {
            EgressMode::CatRelay {
                gateway_url,
                region,
                ..
            } => {
                if !gateway_url.trim().is_empty() {
                    crate::cat_relay::validate_gateway_url(gateway_url)
                        .map_err(EgressError::InvalidProxyUrl)?;
                }
                crate::cat_relay::normalize_region(region.as_deref())
                    .map_err(EgressError::InvalidProxyUrl)?;
                Err(EgressError::CatRelayBridgeFailed(
                    "CAT relay requires async bridge resolution".into(),
                ))
            }
            EgressMode::Direct => Ok(None),
            EgressMode::DedicatedProxy { proxy_url } => {
                let trimmed = proxy_url.trim();
                if trimmed.is_empty() {
                    return Err(EgressError::ProxyRequiredButMissing);
                }
                asale_client_core::http::validate(trimmed).map_err(EgressError::InvalidProxyUrl)?;
                Ok(Some(normalize_proxy_url(trimmed)))
            }
            EgressMode::InheritWorkspace => {
                let setting = workspace.upstream_proxy.trim();
                if is_off(setting) {
                    return Ok(None);
                }
                if setting.is_empty() || setting.eq_ignore_ascii_case("auto") {
                    let candidate = resolve_workspace_auto_proxy(policy.strict_egress_lock)?;
                    return match candidate {
                        None => Ok(None),
                        Some(raw) => validate_inherited_proxy(&raw, policy.strict_egress_lock),
                    };
                }
                validate_inherited_proxy(setting, policy.strict_egress_lock)
            }
        }
    }

    /// Return a cached strict `reqwest::Client` for an already-resolved proxy URL
    /// (used for both static proxy policies and dynamic loopback CAT relay bridges).
    pub fn client_for_resolved(
        &self,
        proxy_url: Option<String>,
        streaming: bool,
        bypass_loopback: bool,
    ) -> std::result::Result<reqwest::Client, EgressError> {
        let normalized_proxy = proxy_url.map(|p| normalize_proxy_url(&p));
        let key = ClientKey {
            proxy_url: normalized_proxy.clone(),
            streaming,
            bypass_loopback,
        };
        if let Some(client) = self
            .clients
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(&key)
        {
            return Ok(client.clone());
        }

        let request_timeout = (!streaming).then_some(NON_STREAMING_REQUEST_TIMEOUT);
        let client = asale_client_core::http::build_strict(
            normalized_proxy.as_deref(),
            CONNECT_TIMEOUT,
            request_timeout,
            bypass_loopback,
        )
        .map_err(EgressError::ClientBuildFailed)?;

        let mut guard = self.clients.write().unwrap_or_else(|e| e.into_inner());
        let entry = guard.entry(key).or_insert_with(|| client.clone());
        Ok(entry.clone())
    }

    /// Return a cached strict `reqwest::Client` for this account policy.
    /// `streaming = true` omits total request timeout (connect timeout = 15s only)
    /// for long SSE streams. Uses `bypass_loopback = true` (production default).
    pub fn client_for(
        &self,
        policy: &AccountNetworkPolicy,
        workspace: &crate::config::Config,
        streaming: bool,
    ) -> std::result::Result<reqwest::Client, EgressError> {
        self.client_for_with_loopback(policy, workspace, streaming, true)
    }

    /// Return a cached strict `reqwest::Client` with explicit loopback bypass control.
    pub fn client_for_with_loopback(
        &self,
        policy: &AccountNetworkPolicy,
        workspace: &crate::config::Config,
        streaming: bool,
        bypass_loopback: bool,
    ) -> std::result::Result<reqwest::Client, EgressError> {
        let proxy_url = Self::resolve_proxy(policy, workspace)?;
        self.client_for_resolved(proxy_url, streaming, bypass_loopback)
    }

    /// Optional egress IP probe strictly through `client`. Never falls back.
    /// Accepts plain IP text or JSON `{"ip":"..."}`. Returns `(ip, latency_ms)`.
    pub async fn probe_egress_ip(
        client: &reqwest::Client,
        probe_url: &str,
    ) -> Result<(String, u64)> {
        let started = Instant::now();
        let resp = client
            .get(probe_url)
            .timeout(IP_PROBE_TIMEOUT)
            .send()
            .await?;
        let status = resp.status();
        let body = resp.text().await?;
        let latency_ms = started.elapsed().as_millis() as u64;
        if !status.is_success() {
            bail!("egress IP probe returned HTTP {status}");
        }
        let ip = parse_probe_ip(&body)?;
        Ok((ip, latency_ms))
    }
}

fn validate_inherited_proxy(
    raw: &str,
    strict_egress_lock: bool,
) -> std::result::Result<Option<String>, EgressError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || is_off(trimmed) {
        return Ok(None);
    }
    match asale_client_core::http::validate(trimmed) {
        Ok(()) => Ok(Some(normalize_proxy_url(trimmed))),
        Err(err) if strict_egress_lock => Err(EgressError::InvalidProxyUrl(err)),
        Err(_) => Ok(None),
    }
}

fn resolve_workspace_auto_proxy(
    strict_egress_lock: bool,
) -> std::result::Result<Option<String>, EgressError> {
    if std::env::var_os("MODELCAT_VM_WORKSPACE").is_some() {
        let path = Path::new(&crate::state::data_dir()).join("automatic-proxy");
        return match std::fs::read_to_string(path) {
            Ok(url) => {
                let trimmed = url.trim();
                Ok((!trimmed.is_empty()).then(|| trimmed.to_owned()))
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                Ok(asale_client_core::http::auto_proxy())
            }
            Err(err) if strict_egress_lock => Err(EgressError::InvalidProxyUrl(format!(
                "failed to read workspace automatic-proxy: {err}"
            ))),
            Err(_) => Ok(None),
        };
    }
    Ok(asale_client_core::http::auto_proxy())
}

fn parse_probe_ip(body: &str) -> Result<String> {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("egress IP probe returned empty response"));
    }
    let candidate = if trimmed.starts_with('{') {
        let parsed: serde_json::Value = serde_json::from_str(trimmed)
            .map_err(|e| anyhow!("invalid JSON from egress IP probe: {e}"))?;
        parsed
            .get("ip")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow!("egress IP probe JSON missing string field \"ip\""))?
            .to_owned()
    } else {
        trimmed.to_owned()
    };
    let parsed_ip: IpAddr = candidate
        .parse()
        .map_err(|_| anyhow!("egress IP probe returned invalid IP address: {candidate:?}"))?;
    Ok(parsed_ip.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };

    struct EnvRestore(Vec<(&'static str, Option<std::ffi::OsString>)>);

    impl EnvRestore {
        fn capture(keys: &[&'static str]) -> Self {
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

    async fn spawn_mock_proxy(
        status: &'static str,
        body: &'static str,
    ) -> (
        std::net::SocketAddr,
        Arc<AtomicUsize>,
        tokio::task::JoinHandle<()>,
    ) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let counter = hits.clone();
        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                counter.fetch_add(1, Ordering::SeqCst);
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let _ = socket.read(&mut buf).await;
                    let resp = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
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
    fn policy_defaults_and_serde_round_trip() {
        let def = AccountNetworkPolicy::default();
        assert_eq!(def.mode, EgressMode::InheritWorkspace);
        assert!(def.strict_egress_lock);
        assert!(def.ip_probe_url.is_none());

        let dedicated = AccountNetworkPolicy {
            mode: EgressMode::DedicatedProxy {
                proxy_url: "socks5://127.0.0.1:10801".into(),
            },
            strict_egress_lock: true,
            ip_probe_url: Some("https://probe.fixture.invalid/ip".into()),
        };
        let encoded = serde_json::to_value(&dedicated).unwrap();
        assert_eq!(encoded["mode"], "dedicated_proxy");
        assert_eq!(encoded["proxy_url"], "socks5://127.0.0.1:10801");
        assert_eq!(encoded["strict_egress_lock"], true);
        let decoded: AccountNetworkPolicy = serde_json::from_value(encoded).unwrap();
        assert_eq!(decoded, dedicated);

        let direct: AccountNetworkPolicy = serde_json::from_str(r#"{"mode":"direct"}"#).unwrap();
        assert_eq!(direct.mode, EgressMode::Direct);
        assert!(direct.strict_egress_lock);

        let cat_relay = AccountNetworkPolicy {
            mode: EgressMode::CatRelay {
                gateway_url: "https://token.opendot.pro".into(),
                region: Some("sg".into()),
                account_slot: Some("slot-01".into()),
                auth_key_ref: Some("cat_relay_key.conn1".into()),
            },
            strict_egress_lock: true,
            ip_probe_url: None,
        };
        let encoded_cat = serde_json::to_value(&cat_relay).unwrap();
        assert_eq!(encoded_cat["mode"], "cat_relay");
        assert_eq!(encoded_cat["gateway_url"], "https://token.opendot.pro");
        assert_eq!(encoded_cat["region"], "sg");
        assert_eq!(encoded_cat["account_slot"], "slot-01");
        assert_eq!(encoded_cat["auth_key_ref"], "cat_relay_key.conn1");
        let decoded_cat: AccountNetworkPolicy = serde_json::from_value(encoded_cat).unwrap();
        assert_eq!(decoded_cat, cat_relay);

        // Omitted gateway_url defaults to "" (inherit global CAT gateway) and passes static validation.
        let inherited_cat: AccountNetworkPolicy =
            serde_json::from_str(r#"{"mode":"cat_relay","region":"kr"}"#).unwrap();
        assert_eq!(
            inherited_cat.mode,
            EgressMode::CatRelay {
                gateway_url: String::new(),
                region: Some("kr".into()),
                account_slot: None,
                auth_key_ref: None,
            }
        );
        assert!(matches!(
            ProxyClientCache::resolve_proxy(&inherited_cat, &Config::default()),
            Err(EgressError::CatRelayBridgeFailed(_))
        ));
    }

    #[test]
    fn resolve_proxy_fails_closed_on_missing_or_invalid_proxy() {
        let workspace = Config {
            upstream_proxy: "http://127.0.0.1:7890".into(),
            ..Config::default()
        };

        // Empty / whitespace dedicated proxy -> ProxyRequiredButMissing
        for empty in ["", "   \t\n"] {
            let policy = AccountNetworkPolicy {
                mode: EgressMode::DedicatedProxy {
                    proxy_url: empty.into(),
                },
                strict_egress_lock: true,
                ip_probe_url: None,
            };
            assert_eq!(
                ProxyClientCache::resolve_proxy(&policy, &workspace),
                Err(EgressError::ProxyRequiredButMissing)
            );
        }

        // Malformed dedicated proxy -> InvalidProxyUrl
        for bad in ["127.0.0.1:8080", "ftp://127.0.0.1:21", "http://", "bad url"] {
            let policy = AccountNetworkPolicy {
                mode: EgressMode::DedicatedProxy {
                    proxy_url: bad.into(),
                },
                strict_egress_lock: true,
                ip_probe_url: None,
            };
            assert!(
                matches!(
                    ProxyClientCache::resolve_proxy(&policy, &workspace),
                    Err(EgressError::InvalidProxyUrl(_))
                ),
                "expected InvalidProxyUrl for {bad:?}"
            );
        }

        // Valid socks5 dedicated proxy normalizes to socks5h
        let socks = AccountNetworkPolicy {
            mode: EgressMode::DedicatedProxy {
                proxy_url: "socks5://127.0.0.1:10801".into(),
            },
            strict_egress_lock: true,
            ip_probe_url: None,
        };
        assert_eq!(
            ProxyClientCache::resolve_proxy(&socks, &workspace),
            Ok(Some("socks5h://127.0.0.1:10801".into()))
        );

        // Direct ignores workspace proxy
        let direct = AccountNetworkPolicy {
            mode: EgressMode::Direct,
            strict_egress_lock: true,
            ip_probe_url: None,
        };
        assert_eq!(ProxyClientCache::resolve_proxy(&direct, &workspace), Ok(None));

        // InheritWorkspace: off -> None, explicit valid -> Some, explicit invalid -> fail closed when strict
        let inherit_strict = AccountNetworkPolicy::default();
        assert_eq!(
            ProxyClientCache::resolve_proxy(
                &inherit_strict,
                &Config {
                    upstream_proxy: "off".into(),
                    ..Config::default()
                }
            ),
            Ok(None)
        );
        assert_eq!(
            ProxyClientCache::resolve_proxy(&inherit_strict, &workspace),
            Ok(Some("http://127.0.0.1:7890".into()))
        );
        let invalid_workspace = Config {
            upstream_proxy: "ftp://127.0.0.1:21".into(),
            ..Config::default()
        };
        assert!(matches!(
            ProxyClientCache::resolve_proxy(&inherit_strict, &invalid_workspace),
            Err(EgressError::InvalidProxyUrl(_))
        ));
        let inherit_relaxed = AccountNetworkPolicy {
            strict_egress_lock: false,
            ..AccountNetworkPolicy::default()
        };
        assert_eq!(
            ProxyClientCache::resolve_proxy(&inherit_relaxed, &invalid_workspace),
            Ok(None)
        );
    }

    #[test]
    fn resolve_proxy_inherit_workspace_reads_vm_automatic_proxy_file() {
        crate::testenv::with_temp_data_dir("net-policy-auto", || {
            let _restore = EnvRestore::capture(&["MODELCAT_VM_WORKSPACE"]);
            std::env::set_var("MODELCAT_VM_WORKSPACE", "1");

            let data_dir = crate::state::data_dir();
            let dir = Path::new(&data_dir);
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join("automatic-proxy"), "socks5://127.0.0.1:10809\n").unwrap();

            let cfg = Config {
                upstream_proxy: "auto".into(),
                ..Config::default()
            };
            let policy = AccountNetworkPolicy::default();
            assert_eq!(
                ProxyClientCache::resolve_proxy(&policy, &cfg),
                Ok(Some("socks5h://127.0.0.1:10809".into()))
            );
        });
    }

    #[test]
    fn cache_deduplicates_normalized_proxy_and_separates_profiles() {
        let cache = ProxyClientCache::new();
        let workspace = Config::default();

        let p_socks5 = AccountNetworkPolicy {
            mode: EgressMode::DedicatedProxy {
                proxy_url: "socks5://127.0.0.1:10801".into(),
            },
            strict_egress_lock: true,
            ip_probe_url: None,
        };
        let p_socks5h = AccountNetworkPolicy {
            mode: EgressMode::DedicatedProxy {
                proxy_url: "socks5h://127.0.0.1:10801".into(),
            },
            strict_egress_lock: true,
            ip_probe_url: None,
        };

        let _ = cache.client_for(&p_socks5, &workspace, false).unwrap();
        let _ = cache.client_for(&p_socks5h, &workspace, false).unwrap();
        assert_eq!(cache.clients.read().unwrap().len(), 1);

        let _ = cache.client_for(&p_socks5, &workspace, true).unwrap();
        assert_eq!(cache.clients.read().unwrap().len(), 2);

        let _ = cache
            .client_for_with_loopback(&p_socks5, &workspace, false, false)
            .unwrap();
        assert_eq!(cache.clients.read().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn unreachable_dedicated_proxy_fails_closed_even_when_https_proxy_env_is_set() {
        let _lock = crate::codex_catalog::HOME_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let _restore = EnvRestore::capture(&[
            "HTTPS_PROXY",
            "HTTP_PROXY",
            "https_proxy",
            "http_proxy",
            "ALL_PROXY",
            "all_proxy",
            "NO_PROXY",
            "no_proxy",
        ]);

        let (working_proxy_addr, working_hits, working_handle) =
            spawn_mock_proxy("200 OK", r#"{"ip":"198.51.100.99"}"#).await;

        let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_addr = dead_listener.local_addr().unwrap();
        drop(dead_listener);

        let working_url = format!("http://{working_proxy_addr}");
        std::env::set_var("HTTPS_PROXY", &working_url);
        std::env::set_var("HTTP_PROXY", &working_url);
        std::env::set_var("https_proxy", &working_url);
        std::env::set_var("http_proxy", &working_url);
        std::env::set_var("ALL_PROXY", &working_url);
        std::env::set_var("NO_PROXY", "upstream.fixture.invalid");

        let cache = ProxyClientCache::new();
        let policy = AccountNetworkPolicy {
            mode: EgressMode::DedicatedProxy {
                proxy_url: format!("http://{dead_addr}"),
            },
            strict_egress_lock: true,
            ip_probe_url: None,
        };

        let client = cache.client_for(&policy, &Config::default(), false).unwrap();
        let err = ProxyClientCache::probe_egress_ip(&client, "http://upstream.fixture.invalid/ip")
            .await
            .expect_err("unreachable dedicated proxy must fail closed");
        assert!(!err.to_string().is_empty());
        assert_eq!(
            working_hits.load(Ordering::SeqCst),
            0,
            "working HTTPS_PROXY env var must receive zero hits"
        );

        working_handle.abort();
    }

    #[tokio::test]
    async fn two_accounts_with_distinct_proxies_have_zero_cross_hits() {
        let (proxy_a_addr, hits_a, handle_a) =
            spawn_mock_proxy("200 OK", r#"{"ip":"198.51.100.1"}"#).await;
        let (proxy_b_addr, hits_b, handle_b) =
            spawn_mock_proxy("200 OK", r#"{"ip":"203.0.113.2"}"#).await;

        let cache = ProxyClientCache::new();
        let workspace = Config::default();

        let policy_a = AccountNetworkPolicy {
            mode: EgressMode::DedicatedProxy {
                proxy_url: format!("http://{proxy_a_addr}"),
            },
            strict_egress_lock: true,
            ip_probe_url: Some("http://probe.fixture.invalid/ip".into()),
        };
        let policy_b = AccountNetworkPolicy {
            mode: EgressMode::DedicatedProxy {
                proxy_url: format!("http://{proxy_b_addr}"),
            },
            strict_egress_lock: true,
            ip_probe_url: Some("http://probe.fixture.invalid/ip".into()),
        };

        let client_a = cache.client_for(&policy_a, &workspace, false).unwrap();
        let client_b = cache.client_for(&policy_b, &workspace, false).unwrap();
        let stream_a = cache.client_for(&policy_a, &workspace, true).unwrap();
        let stream_b = cache.client_for(&policy_b, &workspace, true).unwrap();

        // Account A traffic goes strictly to Proxy A.
        let (ip_a, _) =
            ProxyClientCache::probe_egress_ip(&client_a, "http://probe.fixture.invalid/ip")
                .await
                .unwrap();
        assert_eq!(ip_a, "198.51.100.1");
        assert_eq!(hits_a.load(Ordering::SeqCst), 1);
        assert_eq!(hits_b.load(Ordering::SeqCst), 0);

        let body_a = stream_a
            .get("http://api.fixture.invalid/v1beta/models")
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert_eq!(body_a, r#"{"ip":"198.51.100.1"}"#);
        assert_eq!(hits_a.load(Ordering::SeqCst), 2);
        assert_eq!(hits_b.load(Ordering::SeqCst), 0);

        // Account B traffic goes strictly to Proxy B.
        let (ip_b, _) =
            ProxyClientCache::probe_egress_ip(&client_b, "http://probe.fixture.invalid/ip")
                .await
                .unwrap();
        assert_eq!(ip_b, "203.0.113.2");
        assert_eq!(hits_a.load(Ordering::SeqCst), 2);
        assert_eq!(hits_b.load(Ordering::SeqCst), 1);

        let body_b = stream_b
            .get("http://api.fixture.invalid/v1beta/models")
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert_eq!(body_b, r#"{"ip":"203.0.113.2"}"#);
        assert_eq!(hits_a.load(Ordering::SeqCst), 2);
        assert_eq!(hits_b.load(Ordering::SeqCst), 2);

        handle_a.abort();
        handle_b.abort();
    }

    #[tokio::test]
    async fn probe_egress_ip_supports_plain_text_and_json_and_rejects_bad_responses() {
        let (plain_addr, _, plain_handle) = spawn_mock_proxy("200 OK", "198.51.100.42\n").await;
        let (ipv6_addr, _, ipv6_handle) = spawn_mock_proxy("200 OK", "2001:db8::42").await;
        let (json_addr, _, json_handle) =
            spawn_mock_proxy("200 OK", r#"{"ip":"203.0.113.9","region":"US"}"#).await;
        let (err_addr, _, err_handle) = spawn_mock_proxy("503 Service Unavailable", "down").await;
        let (bad_addr, _, bad_handle) = spawn_mock_proxy("200 OK", "<html>not an ip</html>").await;

        let cache = ProxyClientCache::new();
        let direct = AccountNetworkPolicy {
            mode: EgressMode::Direct,
            strict_egress_lock: true,
            ip_probe_url: None,
        };
        let client = cache.client_for(&direct, &Config::default(), false).unwrap();

        let (ip, _) = ProxyClientCache::probe_egress_ip(&client, &format!("http://{plain_addr}/"))
            .await
            .unwrap();
        assert_eq!(ip, "198.51.100.42");

        let (ip6, _) = ProxyClientCache::probe_egress_ip(&client, &format!("http://{ipv6_addr}/"))
            .await
            .unwrap();
        assert_eq!(ip6, "2001:db8::42");

        let (ip_json, _) =
            ProxyClientCache::probe_egress_ip(&client, &format!("http://{json_addr}/"))
                .await
                .unwrap();
        assert_eq!(ip_json, "203.0.113.9");

        assert!(
            ProxyClientCache::probe_egress_ip(&client, &format!("http://{err_addr}/"))
                .await
                .is_err()
        );
        assert!(
            ProxyClientCache::probe_egress_ip(&client, &format!("http://{bad_addr}/"))
                .await
                .is_err()
        );

        plain_handle.abort();
        ipv6_handle.abort();
        json_handle.abort();
        err_handle.abort();
        bad_handle.abort();
    }
}
