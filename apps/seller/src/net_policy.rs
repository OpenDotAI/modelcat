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
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const NON_STREAMING_REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
const IP_PROBE_TIMEOUT: Duration = Duration::from_secs(10);
const CANARY_TIMEOUT: Duration = Duration::from_secs(8);
pub const CANARY_TTL: Duration = Duration::from_secs(30);
pub const CAT_RELAY_CANARY_URL: &str = "https://challenges.cloudflare.com/cdn-cgi/trace";
pub const CUSTOM_PROXY_CANARY_URL: &str = "https://www.cloudflare.com/cdn-cgi/trace";

/// Result of a pre-flight Cloudflare `/cdn-cgi/trace` egress verification.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct EgressCanary {
    pub ip: String,
    pub loc: String,
    pub checked_at_unix: i64,
    #[serde(skip, default = "Instant::now")]
    pub checked_at: Instant,
}

/// Returns true if `loc` (ISO-3166 alpha-2 country/region code) is a known
/// restricted jurisdiction for OpenAI/Codex or Google/Antigravity/Gemini.
pub fn is_restricted_region(provider: &str, loc: &str) -> bool {
    let code = loc.trim().to_ascii_uppercase();
    if code.is_empty() {
        return true;
    }
    let _ = provider;
    matches!(
        code.as_str(),
        "CN" | "HK" | "MO" | "RU" | "KP" | "IR" | "SY" | "CU"
    )
}

/// Returns true if `target_url` addresses a loopback host (used to skip remote
/// Cloudflare canary probes in local mock servers and offline unit tests).
pub fn is_loopback_target(target_url: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(target_url.trim()) else {
        return false;
    };
    let Some(host) = url.host_str() else {
        return false;
    };
    let bare = host.trim_matches(['[', ']']);
    if bare.eq_ignore_ascii_case("localhost") || bare.ends_with(".localhost") {
        return true;
    }
    bare.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

/// Returns true if `target_url` targets loopback or an RFC 2606 `.invalid` offline test fixture.
fn is_local_test_target(target_url: &str) -> bool {
    if is_loopback_target(target_url) {
        return true;
    }
    let Ok(url) = reqwest::Url::parse(target_url.trim()) else {
        return false;
    };
    let Some(host) = url.host_str() else {
        return false;
    };
    let bare = host.trim_matches(['[', ']']).to_ascii_lowercase();
    bare == "invalid" || bare.ends_with(".invalid")
}

/// Parse Cloudflare `/cdn-cgi/trace` plain-text `key=value` output into `(ip, loc)`.
pub fn parse_cdn_cgi_trace(body: &str) -> Result<(String, String)> {
    let mut ip: Option<String> = None;
    let mut loc: Option<String> = None;
    for raw_line in body.lines() {
        let line = raw_line.trim();
        if let Some((key, val)) = line.split_once('=') {
            match key.trim() {
                "ip" => {
                    let v = val.trim();
                    if !v.is_empty() {
                        ip = Some(v.to_owned());
                    }
                }
                "loc" => {
                    let v = val.trim();
                    if !v.is_empty() {
                        loc = Some(v.to_ascii_uppercase());
                    }
                }
                _ => {}
            }
        }
    }
    let ip_raw = ip.ok_or_else(|| anyhow!("出口检测响应缺少 IP 信息"))?;
    let parsed_ip: IpAddr = ip_raw
        .parse()
        .map_err(|_| anyhow!("出口检测返回了无效 IP：{ip_raw:?}"))?;
    let loc_val = loc.ok_or_else(|| anyhow!("出口检测响应缺少区域信息"))?;
    if loc_val.len() != 2 || !loc_val.bytes().all(|b| b.is_ascii_alphabetic()) {
        bail!("出口检测返回了无效区域：{loc_val:?}");
    }
    Ok((parsed_ip.to_string(), loc_val))
}

fn canary_base_key(policy: &AccountNetworkPolicy) -> Option<String> {
    match &policy.mode {
        EgressMode::DedicatedProxy { proxy_url } => {
            Some(format!("proxy:{}", normalize_proxy_url(proxy_url)))
        }
        EgressMode::CatRelay {
            gateway_url,
            region,
            account_slot,
            ..
        } => Some(format!(
            "cat_relay:{}|{}|{}",
            gateway_url.trim(),
            region.as_deref().unwrap_or("").trim().to_ascii_lowercase(),
            account_slot.as_deref().unwrap_or("").trim(),
        )),
        EgressMode::Direct | EgressMode::InheritWorkspace => None,
    }
}

fn expected_country_for_policy(
    policy: &AccountNetworkPolicy,
    explicit: Option<&str>,
) -> Option<String> {
    if let Some(cc) = explicit.map(str::trim).filter(|s| !s.is_empty()) {
        return Some(cc.to_ascii_uppercase());
    }
    if let EgressMode::CatRelay {
        region: Some(r), ..
    } = &policy.mode
    {
        let upper = r.trim().to_ascii_uppercase();
        if upper.len() == 2
            && upper.bytes().all(|b| b.is_ascii_alphabetic())
            && upper != "EU"
        {
            return Some(upper);
        }
    }
    None
}

fn validate_canary_region(
    provider: &str,
    canary: &EgressCanary,
    expected_country: Option<&str>,
) -> std::result::Result<(), String> {
    if is_restricted_region(provider, &canary.loc) {
        return Err(format!(
            "出口区域验证失败：当前区域 {} 不支持 {provider}",
            canary.loc
        ));
    }
    if let Some(expected) = expected_country {
        if !canary.loc.eq_ignore_ascii_case(expected) {
            return Err(format!(
                "出口区域验证失败：当前区域 {} 与锁定区域 {} 不一致",
                canary.loc,
                expected.to_ascii_uppercase()
            ));
        }
    }
    Ok(())
}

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
                write!(f, "请填写自定义代理地址")
            }
            Self::InvalidProxyUrl(reason) => write!(f, "代理地址无效：{reason}"),
            Self::CatRelayAuthMissing => {
                write!(
                    f,
                    "尚未配置全局 CAT API Key，请前往设置配置，或先将节点绑定到同一 CAT 网关"
                )
            }
            Self::CatRelayBridgeFailed(reason) => {
                write!(f, "固定出口启动失败：{reason}")
            }
            Self::ClientBuildFailed(reason) => write!(f, "无法建立网络连接：{reason}"),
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
    canaries: RwLock<HashMap<String, EgressCanary>>,
    canary_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    canary_generation: std::sync::atomic::AtomicU64,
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

    /// Return the most recently cached canary for an explicit proxy/relay policy, if any.
    pub fn last_canary_for_policy(&self, policy: &AccountNetworkPolicy) -> Option<EgressCanary> {
        let base_key = canary_base_key(policy)?;
        self.canaries
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(&base_key)
            .cloned()
    }

    /// Clear all cached pre-flight egress canary results (e.g. after CAT relay bridge
    /// shutdown or workspace proxy reconfiguration).
    pub fn clear_canaries(&self) {
        let mut guard = self.canaries.write().unwrap_or_else(|e| e.into_inner());
        self.canary_generation
            .fetch_add(1, std::sync::atomic::Ordering::AcqRel);
        guard.clear();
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

    /// Pre-flight fail-closed egress canary (`/cdn-cgi/trace`), cached for [`CANARY_TTL`] (30s).
    ///
    /// - Runs for explicit proxy policies (`DedicatedProxy` / `CatRelay`), for
    ///   `InheritWorkspace` when `resolved_proxy` is an actual non-direct proxy, or when
    ///   `override_probe_url` is explicitly provided by tests.
    /// - Cleanly skips (`Ok(None)`) when `target_url` is loopback / `.invalid` test fixture
    ///   and neither `override_probe_url` nor `MODELCAT_CANARY_URL` is set.
    /// - Includes `resolved_proxy` in the cache key so restarted CAT relay bridges or changed
    ///   workspace proxies never reuse stale canary results.
    /// - Fails closed (`Err(diagnostic)`) before any upstream OAuth/API request if the proxy is
    ///   unreachable, returns non-2xx/invalid trace, resolves to a restricted region, or mismatches
    ///   a pinned 2-letter region.
    pub async fn verify_egress_canary(
        &self,
        policy: &AccountNetworkPolicy,
        client: &reqwest::Client,
        provider: &str,
        target_url: &str,
        resolved_proxy: Option<&str>,
        expected_country: Option<&str>,
        override_probe_url: Option<&str>,
    ) -> std::result::Result<Option<EgressCanary>, String> {
        self.verify_egress_canary_inner(
            policy,
            client,
            provider,
            target_url,
            resolved_proxy,
            expected_country,
            override_probe_url,
            false,
        )
        .await
    }

    /// Same as [`verify_egress_canary`], but ALWAYS bypasses the 30s canary cache
    /// to run a live real-time probe (used by manual `POST /api/cat-relay/check`).
    #[allow(clippy::too_many_arguments)]
    pub async fn verify_egress_canary_fresh(
        &self,
        policy: &AccountNetworkPolicy,
        client: &reqwest::Client,
        provider: &str,
        target_url: &str,
        resolved_proxy: Option<&str>,
        expected_country: Option<&str>,
        override_probe_url: Option<&str>,
    ) -> std::result::Result<Option<EgressCanary>, String> {
        self.verify_egress_canary_inner(
            policy,
            client,
            provider,
            target_url,
            resolved_proxy,
            expected_country,
            override_probe_url,
            true,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn verify_egress_canary_inner(
        &self,
        policy: &AccountNetworkPolicy,
        client: &reqwest::Client,
        provider: &str,
        target_url: &str,
        resolved_proxy: Option<&str>,
        expected_country: Option<&str>,
        override_probe_url: Option<&str>,
        bypass_cache: bool,
    ) -> std::result::Result<Option<EgressCanary>, String> {
        let start_canary_gen = self
            .canary_generation
            .load(std::sync::atomic::Ordering::Acquire);
        let env_probe = std::env::var("MODELCAT_CANARY_URL")
            .ok()
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty());
        let explicit_probe = override_probe_url
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or(env_probe);

        let normalized_resolved = resolved_proxy
            .map(normalize_proxy_url)
            .filter(|s| !s.is_empty());
        let requires_canary = matches!(
            policy.mode,
            EgressMode::DedicatedProxy { .. } | EgressMode::CatRelay { .. }
        ) || (matches!(policy.mode, EgressMode::InheritWorkspace)
            && normalized_resolved.is_some());
        if !requires_canary && override_probe_url.is_none() {
            return Ok(None);
        }
        if is_local_test_target(target_url) && explicit_probe.is_none() {
            return Ok(None);
        }

        let probe_url = explicit_probe.unwrap_or_else(|| match policy.mode {
            EgressMode::CatRelay { .. } => CAT_RELAY_CANARY_URL.to_owned(),
            _ => CUSTOM_PROXY_CANARY_URL.to_owned(),
        });
        let expected_cc = expected_country_for_policy(policy, expected_country);
        let base_key = canary_base_key(policy);
        let resolved_tag = normalized_resolved.as_deref().unwrap_or("direct");
        let cache_key = match &base_key {
            Some(base) => format!("{base}|{resolved_tag}@{probe_url}"),
            None => format!("resolved:{resolved_tag}@{probe_url}"),
        };

        if !bypass_cache {
            if let Some(cached) = self
                .canaries
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .get(&cache_key)
                .filter(|entry| entry.checked_at.elapsed() < CANARY_TTL)
                .cloned()
            {
                validate_canary_region(provider, &cached, expected_cc.as_deref())?;
                return Ok(Some(cached));
            }
        }

        let lock = {
            let mut locks = self.canary_locks.lock().unwrap_or_else(|e| e.into_inner());
            locks
                .entry(cache_key.clone())
                .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
                .clone()
        };
        let _inflight = lock.lock().await;

        if !bypass_cache {
            if let Some(cached) = self
                .canaries
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .get(&cache_key)
                .filter(|entry| entry.checked_at.elapsed() < CANARY_TTL)
                .cloned()
            {
                validate_canary_region(provider, &cached, expected_cc.as_deref())?;
                return Ok(Some(cached));
            }
        }

        let clear_stale_on_err = || {
            if bypass_cache {
                let mut guard = self.canaries.write().unwrap_or_else(|e| e.into_inner());
                guard.remove(&cache_key);
                if let Some(base) = base_key.as_deref() {
                    guard.remove(base);
                }
            }
        };

        let resp = match client.get(&probe_url).timeout(CANARY_TIMEOUT).send().await {
            Ok(resp) => resp,
            Err(first_err) => {
                tracing::warn!(
                    error = ?first_err,
                    "egress canary probe failed on first attempt; evicting stale client and retrying once"
                );
                self.evict_clients_for_proxy(normalized_resolved.as_deref());
                tokio::time::sleep(Duration::from_millis(150)).await;

                let retry_res = if let Some(proxy) = normalized_resolved.as_deref() {
                    match asale_client_core::http::build_strict(
                        Some(proxy),
                        CONNECT_TIMEOUT,
                        Some(NON_STREAMING_REQUEST_TIMEOUT),
                        !is_loopback_target(&probe_url),
                    ) {
                        Ok(fresh_client) => {
                            fresh_client
                                .get(&probe_url)
                                .timeout(CANARY_TIMEOUT)
                                .send()
                                .await
                        }
                        Err(build_err) => {
                            tracing::warn!(
                                first_error = ?first_err,
                                build_error = %build_err,
                                "egress canary failed to build fresh strict retry client"
                            );
                            clear_stale_on_err();
                            return Err(format!(
                                "出口 IP 检测失败：{}",
                                format_canary_transport_error(&first_err)
                            ));
                        }
                    }
                } else {
                    client
                        .get(&probe_url)
                        .header(reqwest::header::CONNECTION, "close")
                        .timeout(CANARY_TIMEOUT)
                        .send()
                        .await
                };

                match retry_res {
                    Ok(resp) => resp,
                    Err(retry_err) => {
                        tracing::warn!(
                            error = ?retry_err,
                            "egress canary probe failed after retry"
                        );
                        clear_stale_on_err();
                        return Err(format!(
                            "出口 IP 检测失败：{}",
                            format_canary_transport_error(&retry_err)
                        ));
                    }
                }
            }
        };
        let status = resp.status();
        if !status.is_success() {
            clear_stale_on_err();
            return Err(format!(
                "出口 IP 检测失败：HTTP {}",
                status.as_u16()
            ));
        }
        let body = match resp.text().await {
            Ok(body) => body,
            Err(err) => {
                tracing::warn!(error = ?err, "egress canary body read failed");
                clear_stale_on_err();
                return Err(format!(
                    "出口 IP 检测失败：{}",
                    format_canary_transport_error(&err)
                ));
            }
        };
        let (ip, loc) = match parse_cdn_cgi_trace(&body) {
            Ok(parsed) => parsed,
            Err(err) => {
                clear_stale_on_err();
                return Err(format!("出口 IP 检测解析失败：{err}"));
            }
        };

        let canary = EgressCanary {
            ip,
            loc,
            checked_at_unix: crate::state::now(),
            checked_at: Instant::now(),
        };
        {
            let mut guard = self.canaries.write().unwrap_or_else(|e| e.into_inner());
            if self
                .canary_generation
                .load(std::sync::atomic::Ordering::Acquire)
                == start_canary_gen
            {
                guard.insert(cache_key, canary.clone());
                if let Some(base) = base_key {
                    guard.insert(base, canary.clone());
                }
            }
        }

        validate_canary_region(provider, &canary, expected_cc.as_deref())?;
        Ok(Some(canary))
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

/// Map a `reqwest::Error` from an egress canary probe into a concise, human-readable
/// Chinese diagnostic without leaking proxy credentials, raw URLs, or opaque transport text.
pub fn format_canary_transport_error(err: &reqwest::Error) -> String {
    let mut source_chain = String::new();
    let mut cur: Option<&(dyn std::error::Error + 'static)> = std::error::Error::source(err);
    while let Some(src) = cur {
        if !source_chain.is_empty() {
            source_chain.push(' ');
        }
        source_chain.push_str(&src.to_string().to_ascii_lowercase());
        cur = src.source();
    }
    let haystack = if source_chain.is_empty() {
        err.to_string().to_ascii_lowercase()
    } else {
        source_chain
    };

    if err.is_timeout() || haystack.contains("timed out") || haystack.contains("deadline has elapsed")
    {
        return "出口探测超时，请检查网络连接后重试".to_owned();
    }
    if haystack.contains("tls")
        || haystack.contains("certificate")
        || haystack.contains("handshake")
        || haystack.contains("ssl")
    {
        return "出口安全握手失败，请稍后重试".to_owned();
    }
    if haystack.contains("connection refused") {
        return "无法连接本机代理端口，请稍后重试".to_owned();
    }
    if haystack.contains("dns") || haystack.contains("lookup") || haystack.contains("resolve") {
        return "出口域名解析失败，请检查网络".to_owned();
    }
    if haystack.contains("reset")
        || haystack.contains("closed")
        || haystack.contains("eof")
        || haystack.contains("broken pipe")
        || haystack.contains("incomplete message")
        || haystack.contains("hyper")
    {
        return "出口连接中途断开，请稍后重试".to_owned();
    }
    "出口网络请求失败，请检查网络后重试".to_owned()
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

    #[test]
    fn parse_cdn_cgi_trace_and_region_policy() {
        let trace = "fl=114f12\nh=challenges.cloudflare.com\nip=203.0.113.45\nts=1733136000.123\nvisit_scheme=https\nuag=ModelCat\ncolo=ICN\nsliver=none\nhttp=http/2\nloc=kr\ntls=TLSv1.3\n";
        let (ip, loc) = parse_cdn_cgi_trace(trace).unwrap();
        assert_eq!(ip, "203.0.113.45");
        assert_eq!(loc, "KR");

        assert!(is_restricted_region("codex", "CN"));
        assert!(is_restricted_region("codex", "hk"));
        assert!(is_restricted_region("antigravity", "RU"));
        assert!(is_restricted_region("antigravity", "IR"));
        assert!(!is_restricted_region("codex", "KR"));
        assert!(!is_restricted_region("antigravity", "US"));
        assert!(!is_restricted_region("codex", "SG"));

        assert!(parse_cdn_cgi_trace("loc=KR\n").is_err());
        assert!(parse_cdn_cgi_trace("ip=203.0.113.45\n").is_err());
        assert!(parse_cdn_cgi_trace("ip=not-an-ip\nloc=KR\n").is_err());

        assert!(is_loopback_target("http://127.0.0.1:8080/v1/responses"));
        assert!(is_loopback_target("http://localhost:19701/v1"));
        assert!(is_loopback_target("http://[::1]:8080/"));
        assert!(!is_loopback_target("https://chatgpt.com/backend-api/codex/responses"));
    }

    #[tokio::test]
    async fn verify_egress_canary_caches_30s_and_fails_closed_on_restricted_or_dead_proxy() {
        let _lock = crate::codex_catalog::HOME_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        struct RestoreCanaryEnv(Option<std::ffi::OsString>);
        impl Drop for RestoreCanaryEnv {
            fn drop(&mut self) {
                match &self.0 {
                    Some(v) => std::env::set_var("MODELCAT_CANARY_URL", v),
                    None => std::env::remove_var("MODELCAT_CANARY_URL"),
                }
            }
        }
        let _canary_env = RestoreCanaryEnv(std::env::var_os("MODELCAT_CANARY_URL"));
        std::env::remove_var("MODELCAT_CANARY_URL");

        let kr_trace = "fl=10f1\nip=198.51.100.77\nloc=KR\n";
        let cn_trace = "fl=10f2\nip=198.51.100.88\nloc=CN\n";

        let (kr_proxy, kr_hits, kr_handle) = spawn_mock_proxy("200 OK", kr_trace).await;
        let (cn_proxy, cn_hits, cn_handle) = spawn_mock_proxy("200 OK", cn_trace).await;

        let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_addr = dead_listener.local_addr().unwrap();
        drop(dead_listener);

        let cache = ProxyClientCache::new();
        let workspace = Config::default();

        // 1. KR proxy passes and caches for 30s (second call hits cache, zero extra proxy requests).
        let kr_proxy_url = format!("http://{kr_proxy}");
        let kr_policy = AccountNetworkPolicy {
            mode: EgressMode::DedicatedProxy {
                proxy_url: kr_proxy_url.clone(),
            },
            strict_egress_lock: true,
            ip_probe_url: None,
        };
        let kr_client = cache.client_for(&kr_policy, &workspace, false).unwrap();
        let first = cache
            .verify_egress_canary(
                &kr_policy,
                &kr_client,
                "codex",
                "https://chatgpt.com/backend-api/codex/responses",
                Some(kr_proxy_url.as_str()),
                None,
                Some("http://canary.fixture.invalid/cdn-cgi/trace"),
            )
            .await
            .unwrap()
            .expect("KR canary should return Some");
        assert_eq!(first.ip, "198.51.100.77");
        assert_eq!(first.loc, "KR");
        assert_eq!(kr_hits.load(Ordering::SeqCst), 1);

        let second = cache
            .verify_egress_canary(
                &kr_policy,
                &kr_client,
                "codex",
                "https://chatgpt.com/backend-api/codex/responses",
                Some(kr_proxy_url.as_str()),
                None,
                Some("http://canary.fixture.invalid/cdn-cgi/trace"),
            )
            .await
            .unwrap()
            .expect("cached KR canary");
        assert_eq!(second.ip, "198.51.100.77");
        assert_eq!(kr_hits.load(Ordering::SeqCst), 1, "30s cache must coalesce repeated probes");

        // Pinned region mismatch (expected US, actual KR) fails closed.
        let mismatch = cache
            .verify_egress_canary(
                &kr_policy,
                &kr_client,
                "codex",
                "https://chatgpt.com/backend-api/codex/responses",
                Some(kr_proxy_url.as_str()),
                Some("US"),
                Some("http://canary.fixture.invalid/cdn-cgi/trace"),
            )
            .await
            .expect_err("region mismatch must fail closed");
        assert!(mismatch.contains("KR"));

        // clear_canaries() invalidates cache and forces a fresh probe.
        cache.clear_canaries();
        let third = cache
            .verify_egress_canary(
                &kr_policy,
                &kr_client,
                "codex",
                "https://chatgpt.com/backend-api/codex/responses",
                Some(kr_proxy_url.as_str()),
                None,
                Some("http://canary.fixture.invalid/cdn-cgi/trace"),
            )
            .await
            .unwrap()
            .expect("re-probed KR canary");
        assert_eq!(third.loc, "KR");
        assert_eq!(kr_hits.load(Ordering::SeqCst), 2, "clear_canaries must force fresh probe");

        // 2. CN restricted region fails closed.
        let cn_proxy_url = format!("http://{cn_proxy}");
        let cn_policy = AccountNetworkPolicy {
            mode: EgressMode::DedicatedProxy {
                proxy_url: cn_proxy_url.clone(),
            },
            strict_egress_lock: true,
            ip_probe_url: None,
        };
        let cn_client = cache.client_for(&cn_policy, &workspace, false).unwrap();
        let cn_err = cache
            .verify_egress_canary(
                &cn_policy,
                &cn_client,
                "codex",
                "https://chatgpt.com/backend-api/codex/responses",
                Some(cn_proxy_url.as_str()),
                None,
                Some("http://canary.fixture.invalid/cdn-cgi/trace"),
            )
            .await
            .expect_err("CN must be rejected fail-closed");
        assert!(cn_err.contains("出口区域验证失败：当前区域 CN"));
        assert_eq!(cn_hits.load(Ordering::SeqCst), 1);

        // 2b. InheritWorkspace resolving to a non-direct proxy MUST run canary and key by resolved proxy.
        let inherit_policy = AccountNetworkPolicy::default();
        let inherit_cn_err = cache
            .verify_egress_canary(
                &inherit_policy,
                &cn_client,
                "codex",
                "https://chatgpt.com/backend-api/codex/responses",
                Some(cn_proxy_url.as_str()),
                None,
                Some("http://canary.fixture.invalid/cdn-cgi/trace"),
            )
            .await
            .expect_err("InheritWorkspace with CN proxy must fail closed");
        assert!(inherit_cn_err.contains("CN"));
        assert_eq!(cn_hits.load(Ordering::SeqCst), 2);

        // Different resolved proxy under the same policy (e.g. new CAT bridge port) must not hit stale cache.
        let cat_policy = AccountNetworkPolicy {
            mode: EgressMode::CatRelay {
                gateway_url: String::new(),
                region: Some("kr".into()),
                account_slot: None,
                auth_key_ref: None,
            },
            strict_egress_lock: true,
            ip_probe_url: None,
        };
        let cat_kr = cache
            .verify_egress_canary(
                &cat_policy,
                &kr_client,
                "codex",
                "https://chatgpt.com/backend-api/codex/responses",
                Some(kr_proxy_url.as_str()),
                None,
                Some("http://canary.fixture.invalid/cdn-cgi/trace"),
            )
            .await
            .unwrap()
            .expect("CAT KR bridge");
        assert_eq!(cat_kr.loc, "KR");
        let cat_cn_err = cache
            .verify_egress_canary(
                &cat_policy,
                &cn_client,
                "codex",
                "https://chatgpt.com/backend-api/codex/responses",
                Some(cn_proxy_url.as_str()),
                None,
                Some("http://canary.fixture.invalid/cdn-cgi/trace"),
            )
            .await
            .expect_err("changed resolved bridge URL must not reuse stale KR canary");
        assert!(cat_cn_err.contains("CN"));

        // 3. Unreachable proxy fails closed.
        let dead_proxy_url = format!("http://{dead_addr}");
        let dead_policy = AccountNetworkPolicy {
            mode: EgressMode::DedicatedProxy {
                proxy_url: dead_proxy_url.clone(),
            },
            strict_egress_lock: true,
            ip_probe_url: None,
        };
        let dead_client = cache.client_for(&dead_policy, &workspace, false).unwrap();
        let dead_err = cache
            .verify_egress_canary(
                &dead_policy,
                &dead_client,
                "antigravity",
                "https://cloudcode-pa.googleapis.com",
                Some(dead_proxy_url.as_str()),
                None,
                Some("http://canary.fixture.invalid/cdn-cgi/trace"),
            )
            .await
            .expect_err("dead proxy must fail closed");
        assert!(dead_err.contains("出口 IP 检测失败"));

        // 4. Loopback target cleanly skips canary when no override URL is given.
        let skipped = cache
            .verify_egress_canary(
                &dead_policy,
                &dead_client,
                "codex",
                "http://127.0.0.1:9999/v1/responses",
                Some(dead_proxy_url.as_str()),
                None,
                None,
            )
            .await
            .unwrap();
        assert!(skipped.is_none());

        kr_handle.abort();
        cn_handle.abort();
    }

    #[tokio::test]
    async fn verify_egress_canary_retries_once_on_transient_drop_and_evicts_stale_client() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let attempts = Arc::new(AtomicUsize::new(0));
        let counter = attempts.clone();
        let trace_body = "fl=10f1\nip=198.51.100.77\nloc=KR\n";
        let server_handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let n = counter.fetch_add(1, Ordering::SeqCst) + 1;
                tokio::spawn(async move {
                    if n == 1 {
                        // Drop the first connection immediately without writing a response
                        // to simulate a stale pooled connection / restarted proxy EOF.
                        drop(socket);
                        return;
                    }
                    let mut buf = [0u8; 4096];
                    let _ = socket.read(&mut buf).await;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{trace_body}",
                        trace_body.len()
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });

        let cache = ProxyClientCache::new();
        let workspace = Config::default();
        let proxy_url = format!("http://{addr}");
        let policy = AccountNetworkPolicy {
            mode: EgressMode::DedicatedProxy {
                proxy_url: proxy_url.clone(),
            },
            strict_egress_lock: true,
            ip_probe_url: None,
        };
        let other_policy = AccountNetworkPolicy {
            mode: EgressMode::DedicatedProxy {
                proxy_url: "http://127.0.0.1:19999".into(),
            },
            strict_egress_lock: true,
            ip_probe_url: None,
        };

        let client = cache.client_for(&policy, &workspace, false).unwrap();
        let _other = cache.client_for(&other_policy, &workspace, false).unwrap();
        assert_eq!(cache.clients.read().unwrap().len(), 2);

        let canary = cache
            .verify_egress_canary_fresh(
                &policy,
                &client,
                "cat-relay-check",
                "https://www.cloudflare.com/cdn-cgi/trace",
                Some(proxy_url.as_str()),
                Some("KR"),
                Some("http://canary.fixture.invalid/cdn-cgi/trace"),
            )
            .await
            .expect("single retry with fresh strict client should recover from transient drop")
            .expect("canary should return Some");

        assert_eq!(canary.ip, "198.51.100.77");
        assert_eq!(canary.loc, "KR");
        assert_eq!(
            attempts.load(Ordering::SeqCst),
            2,
            "should fail once and succeed on the single retry"
        );
        let remaining_keys: Vec<Option<String>> = cache
            .clients
            .read()
            .unwrap()
            .keys()
            .map(|k| k.proxy_url.clone())
            .collect();
        assert_eq!(
            remaining_keys,
            vec![Some("http://127.0.0.1:19999".to_owned())],
            "stale client for failed proxy must be evicted while unrelated clients stay cached"
        );

        server_handle.abort();
    }

    #[tokio::test]
    async fn format_canary_transport_error_maps_timeout_and_reset_to_chinese() {
        // 1. Timeout -> concise Chinese timeout diagnostic.
        let slow_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let slow_addr = slow_listener.local_addr().unwrap();
        let slow_handle = tokio::spawn(async move {
            if let Ok((_socket, _)) = slow_listener.accept().await {
                tokio::time::sleep(Duration::from_secs(5)).await;
            }
        });
        let timeout_client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_millis(80))
            .build()
            .unwrap();
        let timeout_err = timeout_client
            .get(format!("http://{slow_addr}/cdn-cgi/trace"))
            .send()
            .await
            .expect_err("slow server must time out");
        let timeout_msg = format_canary_transport_error(&timeout_err);
        assert_eq!(timeout_msg, "出口探测超时，请检查网络连接后重试");
        assert!(!timeout_msg.contains("error sending request for url"));
        slow_handle.abort();

        // 2. Immediate connection drop (EOF/reset) -> concise Chinese disconnect diagnostic.
        let drop_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let drop_addr = drop_listener.local_addr().unwrap();
        let drop_attempts = Arc::new(AtomicUsize::new(0));
        let drop_counter = drop_attempts.clone();
        let drop_handle = tokio::spawn(async move {
            loop {
                let Ok((socket, _)) = drop_listener.accept().await else {
                    break;
                };
                drop_counter.fetch_add(1, Ordering::SeqCst);
                drop(socket);
            }
        });

        let cache = ProxyClientCache::new();
        let workspace = Config::default();
        let drop_proxy_url = format!("http://{drop_addr}");
        let drop_policy = AccountNetworkPolicy {
            mode: EgressMode::DedicatedProxy {
                proxy_url: drop_proxy_url.clone(),
            },
            strict_egress_lock: true,
            ip_probe_url: None,
        };
        let drop_client = cache.client_for(&drop_policy, &workspace, false).unwrap();
        let drop_err = cache
            .verify_egress_canary_fresh(
                &drop_policy,
                &drop_client,
                "cat-relay-check",
                "https://www.cloudflare.com/cdn-cgi/trace",
                Some(drop_proxy_url.as_str()),
                None,
                Some("http://canary.fixture.invalid/cdn-cgi/trace"),
            )
            .await
            .expect_err("persistent drop must fail closed after single retry");
        assert_eq!(drop_attempts.load(Ordering::SeqCst), 2);
        assert_eq!(drop_err, "出口 IP 检测失败：出口连接中途断开，请稍后重试");
        assert!(!drop_err.contains("error sending request for url"));
        drop_handle.abort();

        // 3. Connection refused on dead local proxy port -> concise Chinese proxy port diagnostic.
        let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_addr = dead_listener.local_addr().unwrap();
        drop(dead_listener);
        let dead_proxy_url = format!("http://{dead_addr}");
        let dead_policy = AccountNetworkPolicy {
            mode: EgressMode::DedicatedProxy {
                proxy_url: dead_proxy_url.clone(),
            },
            strict_egress_lock: true,
            ip_probe_url: None,
        };
        let dead_client = cache.client_for(&dead_policy, &workspace, false).unwrap();
        let refused_err = cache
            .verify_egress_canary_fresh(
                &dead_policy,
                &dead_client,
                "cat-relay-check",
                "https://www.cloudflare.com/cdn-cgi/trace",
                Some(dead_proxy_url.as_str()),
                None,
                Some("http://canary.fixture.invalid/cdn-cgi/trace"),
            )
            .await
            .expect_err("dead local proxy must fail closed");
        assert_eq!(refused_err, "出口 IP 检测失败：无法连接本机代理端口，请稍后重试");
        assert!(!refused_err.contains("error sending request for url"));
        assert!(!refused_err.contains(&dead_addr.to_string()));
    }
}
