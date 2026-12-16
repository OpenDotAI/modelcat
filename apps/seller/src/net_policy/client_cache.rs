use std::collections::HashMap;
use std::net::IpAddr;
use std::path::Path;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Result};

use super::canary::EgressCanary;
use super::policy::{is_off, normalize_proxy_url, AccountNetworkPolicy, EgressError, EgressMode};

pub(super) const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
pub(super) const NON_STREAMING_REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
const IP_PROBE_TIMEOUT: Duration = Duration::from_secs(10);

/// Cache key normalizes proxy URL, streaming profile, and loopback policy.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) struct ClientKey {
    pub(super) proxy_url: Option<String>,
    streaming: bool,
    bypass_loopback: bool,
}

pub struct ProxyClientCache {
    pub(super) clients: RwLock<HashMap<ClientKey, reqwest::Client>>,
    pub(super) canaries: RwLock<HashMap<String, EgressCanary>>,
    pub(super) canary_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    pub(super) canary_generation: std::sync::atomic::AtomicU64,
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
            canaries: RwLock::new(HashMap::new()),
            canary_locks: Mutex::new(HashMap::new()),
            canary_generation: std::sync::atomic::AtomicU64::new(0),
        }
    }

    /// Evict any cached `reqwest::Client` instances bound to `normalized_proxy` so stale
    /// HTTP/2 or keep-alive pools from a restarted local proxy or network switch are dropped.
    pub fn evict_clients_for_proxy(&self, normalized_proxy: Option<&str>) {
        let target = normalized_proxy
            .map(normalize_proxy_url)
            .filter(|s| !s.is_empty());
        let mut guard = self.clients.write().unwrap_or_else(|e| e.into_inner());
        guard.retain(|key, _| key.proxy_url != target);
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
            bail!("出口 IP 检测返回 HTTP {status}");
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
                "无法读取工作区自动代理配置：{err}"
            ))),
            Err(_) => Ok(None),
        };
    }
    Ok(asale_client_core::http::auto_proxy())
}

fn parse_probe_ip(body: &str) -> Result<String> {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("出口 IP 检测返回空响应"));
    }
    let candidate = if trimmed.starts_with('{') {
        let parsed: serde_json::Value = serde_json::from_str(trimmed)
            .map_err(|e| anyhow!("出口 IP 检测返回了无效 JSON：{e}"))?;
        parsed
            .get("ip")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow!("出口 IP 检测响应缺少 IP 字段"))?
            .to_owned()
    } else {
        trimmed.to_owned()
    };
    let parsed_ip: IpAddr = candidate
        .parse()
        .map_err(|_| anyhow!("出口 IP 检测返回了无效 IP 地址：{candidate:?}"))?;
    Ok(parsed_ip.to_string())
}
