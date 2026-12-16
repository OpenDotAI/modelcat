use std::net::IpAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};

use super::client_cache::{ProxyClientCache, CONNECT_TIMEOUT, NON_STREAMING_REQUEST_TIMEOUT};
use super::policy::{normalize_proxy_url, AccountNetworkPolicy, EgressMode};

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

impl ProxyClientCache {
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
