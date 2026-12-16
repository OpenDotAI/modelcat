use std::collections::BTreeMap;
use std::time::Duration;

use anyhow::{anyhow, bail, ensure, Context, Result};

use super::verify::{is_loopback_host, parse_version, validate_update_url};
use super::{
    current_version, UpdateManifest, CONNECT_TIMEOUT, MANIFEST_TIMEOUT, MAX_MANIFEST_BYTES,
    MAX_REDIRECTS,
};

fn format_scutil_proxy(scheme: &str, host: Option<&str>, port: Option<&str>) -> Option<String> {
    let host = host?.trim();
    if host.is_empty()
        || host
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '/' | '@' | '?' | '#'))
    {
        return None;
    }
    let port: u16 = port?.trim().parse().ok().filter(|&p| p > 0)?;
    let formatted_host = if host.contains(':') && !(host.starts_with('[') && host.ends_with(']')) {
        format!("[{host}]")
    } else {
        host.to_owned()
    };
    let candidate = format!("{scheme}://{formatted_host}:{port}");
    reqwest::Url::parse(&candidate).ok()?;
    Some(candidate)
}

/// Parse `/usr/sbin/scutil --proxy` output and return the preferred proxy URL.
///
/// Priority: HTTPS (`http://host:port`) -> SOCKS (`socks5h://host:port`) -> HTTP (`http://host:port`).
pub fn parse_scutil_proxy_output(output: &str) -> Option<String> {
    let mut fields = BTreeMap::new();
    for line in output.lines() {
        if let Some((raw_k, raw_v)) = line.split_once(':') {
            let k = raw_k.trim();
            let v = raw_v.trim();
            if !k.is_empty() && !v.is_empty() {
                fields.insert(k, v);
            }
        }
    }

    if fields.get("HTTPSEnable").copied() == Some("1") {
        if let Some(url) = format_scutil_proxy(
            "http",
            fields.get("HTTPSProxy").copied(),
            fields.get("HTTPSPort").copied(),
        ) {
            return Some(url);
        }
    }
    if fields.get("SOCKSEnable").copied() == Some("1") {
        if let Some(url) = format_scutil_proxy(
            "socks5h",
            fields.get("SOCKSProxy").copied(),
            fields.get("SOCKSPort").copied(),
        ) {
            return Some(url);
        }
    }
    if fields.get("HTTPEnable").copied() == Some("1") {
        if let Some(url) = format_scutil_proxy(
            "http",
            fields.get("HTTPProxy").copied(),
            fields.get("HTTPPort").copied(),
        ) {
            return Some(url);
        }
    }
    None
}

const MACOS_SYSTEM_PROXY_CACHE_TTL: Duration = Duration::from_secs(15);
const MACOS_SYSTEM_PROXY_PROBE_TIMEOUT: Duration = Duration::from_secs(2);
static MACOS_SYSTEM_PROXY_CACHE: std::sync::OnceLock<
    std::sync::Mutex<Option<(std::time::Instant, Option<String>)>>,
> = std::sync::OnceLock::new();

#[cfg(target_os = "macos")]
fn detect_macos_system_proxy_uncached() -> Option<String> {
    let output = std::process::Command::new("/usr/sbin/scutil")
        .arg("--proxy")
        .stdin(std::process::Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    parse_scutil_proxy_output(&text)
}

#[cfg(not(target_os = "macos"))]
fn detect_macos_system_proxy_uncached() -> Option<String> {
    None
}

fn detect_macos_system_proxy() -> Option<String> {
    let cache = MACOS_SYSTEM_PROXY_CACHE.get_or_init(|| std::sync::Mutex::new(None));
    {
        let guard = cache.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((checked_at, cached)) = guard.as_ref() {
            if checked_at.elapsed() < MACOS_SYSTEM_PROXY_CACHE_TTL {
                return cached.clone();
            }
        }
    }
    let detected = detect_macos_system_proxy_uncached();
    let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
    *guard = Some((std::time::Instant::now(), detected.clone()));
    detected
}

async fn detect_macos_system_proxy_async() -> Option<String> {
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
    #[cfg(target_os = "macos")]
    {
        let cache = MACOS_SYSTEM_PROXY_CACHE.get_or_init(|| std::sync::Mutex::new(None));
        {
            let guard = cache.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((checked_at, cached)) = guard.as_ref() {
                if checked_at.elapsed() < MACOS_SYSTEM_PROXY_CACHE_TTL {
                    return cached.clone();
                }
            }
        }
        match tokio::time::timeout(
            MACOS_SYSTEM_PROXY_PROBE_TIMEOUT,
            tokio::task::spawn_blocking(detect_macos_system_proxy_uncached),
        )
        .await
        {
            Ok(Ok(detected)) => {
                let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
                *guard = Some((std::time::Instant::now(), detected.clone()));
                detected
            }
            Ok(Err(_)) | Err(_) => None,
        }
    }
}

fn has_proxy_env_var() -> bool {
    [
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
        "ALL_PROXY",
        "all_proxy",
    ]
    .iter()
    .any(|key| std::env::var(key).ok().is_some_and(|v| !v.trim().is_empty()))
}

/// Resolved proxy strategy for update manifest and archive downloads.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum UpdateProxyDecision {
    /// Standard proxy env var (`HTTPS_PROXY`, etc.) is set; defer to `reqwest` built-in env proxy handling.
    EnvDefault,
    /// Explicitly connect directly without a proxy (e.g., `upstream_proxy = "off"` or no proxy available).
    Direct,
    /// Route through a validated explicit proxy URL (from `config.upstream_proxy` or macOS system proxy).
    Explicit(String),
}

fn validate_explicit_proxy_url(raw: &str) -> Option<String> {
    if raw.chars().any(|c| c.is_control()) {
        return None;
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return None;
    }
    let parsed = reqwest::Url::parse(trimmed).ok()?;
    if !matches!(parsed.scheme(), "http" | "https" | "socks5" | "socks5h") {
        return None;
    }
    if !parsed.host_str().is_some_and(|h| !h.is_empty()) {
        return None;
    }
    reqwest::Proxy::all(trimmed).ok()?;
    Some(trimmed.to_owned())
}

pub(super) fn resolve_update_proxy_with<F>(
    has_env_proxy: bool,
    configured_proxy: Option<&str>,
    detect_system_proxy: F,
) -> UpdateProxyDecision
where
    F: FnOnce() -> Option<String>,
{
    if has_env_proxy {
        return UpdateProxyDecision::EnvDefault;
    }
    let raw = configured_proxy.unwrap_or("");
    let configured = raw.trim();
    if configured.eq_ignore_ascii_case("off") {
        return UpdateProxyDecision::Direct;
    }
    if !configured.is_empty() && !configured.eq_ignore_ascii_case("auto") {
        if let Some(valid) = validate_explicit_proxy_url(raw) {
            return UpdateProxyDecision::Explicit(valid);
        }
        tracing::warn!("ignoring invalid upstream_proxy value for updater");
        return UpdateProxyDecision::Direct;
    }
    match detect_system_proxy().and_then(|s| validate_explicit_proxy_url(&s)) {
        Some(url) => UpdateProxyDecision::Explicit(url),
        None => UpdateProxyDecision::Direct,
    }
}

/// Resolve the proxy strategy for updater HTTP requests.
///
/// Priority:
/// 1. Any non-empty standard proxy env var (`HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, lowercase variants)
///    -> `EnvDefault` so `reqwest` uses its built-in env proxy handling.
/// 2. ModelCat's configured `upstream_proxy`:
///    - `"off"` (case-insensitive) -> `Direct` (does NOT fall back to macOS system proxy).
///    - Non-empty and not `"auto"` (case-insensitive) -> `Explicit(url)` if scheme is
///      `http://`, `https://`, `socks5://`, or `socks5h://`; invalid values are ignored cleanly (`Direct`).
/// 3. Empty / `None` / `"auto"` -> fall back to macOS system proxy (or `Direct` if none).
pub fn resolve_update_proxy(configured_proxy: Option<&str>) -> UpdateProxyDecision {
    resolve_update_proxy_with(
        has_proxy_env_var(),
        configured_proxy,
        detect_macos_system_proxy,
    )
}

pub(super) async fn resolve_update_proxy_async(configured_proxy: Option<&str>) -> UpdateProxyDecision {
    if has_proxy_env_var() {
        return UpdateProxyDecision::EnvDefault;
    }
    let raw = configured_proxy.unwrap_or("");
    let configured = raw.trim();
    if configured.eq_ignore_ascii_case("off") {
        return UpdateProxyDecision::Direct;
    }
    if !configured.is_empty() && !configured.eq_ignore_ascii_case("auto") {
        if let Some(valid) = validate_explicit_proxy_url(raw) {
            return UpdateProxyDecision::Explicit(valid);
        }
        tracing::warn!("ignoring invalid upstream_proxy value for updater");
        return UpdateProxyDecision::Direct;
    }
    match detect_macos_system_proxy_async()
        .await
        .and_then(|s| validate_explicit_proxy_url(&s))
    {
        Some(url) => UpdateProxyDecision::Explicit(url),
        None => UpdateProxyDecision::Direct,
    }
}

pub(super) fn build_http_client_with_decision(
    timeout: Duration,
    no_proxy: bool,
    decision: UpdateProxyDecision,
) -> Result<reqwest::Client> {
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(timeout)
        .user_agent(format!("ModelCat/{}", current_version()));
    if no_proxy {
        builder = builder.no_proxy();
    } else {
        match decision {
            UpdateProxyDecision::EnvDefault => {}
            UpdateProxyDecision::Direct => {
                builder = builder.no_proxy();
            }
            UpdateProxyDecision::Explicit(proxy_url) => {
                let effective = if proxy_url
                    .get(..9)
                    .is_some_and(|prefix| prefix.eq_ignore_ascii_case("socks5://"))
                {
                    format!("socks5h://{}", &proxy_url[9..])
                } else {
                    proxy_url
                };
                if let Ok(proxy) = reqwest::Proxy::all(&effective) {
                    builder = builder.no_proxy().proxy(proxy);
                }
            }
        }
    }
    builder.build().context("无法初始化更新下载客户端")
}

#[cfg(test)]
pub(super) fn build_http_client(
    timeout: Duration,
    no_proxy: bool,
    upstream_proxy: Option<&str>,
) -> Result<reqwest::Client> {
    let decision = if no_proxy {
        UpdateProxyDecision::Direct
    } else {
        resolve_update_proxy(upstream_proxy)
    };
    build_http_client_with_decision(timeout, no_proxy, decision)
}

pub(super) async fn build_http_client_async(
    timeout: Duration,
    no_proxy: bool,
    upstream_proxy: Option<&str>,
) -> Result<reqwest::Client> {
    let decision = if no_proxy {
        UpdateProxyDecision::Direct
    } else {
        resolve_update_proxy_async(upstream_proxy).await
    };
    build_http_client_with_decision(timeout, no_proxy, decision)
}

pub(super) async fn get_following_allowed_redirects(
    initial_url: &str,
    allow_loopback: bool,
    timeout: Duration,
    not_found_message: Option<&str>,
    upstream_proxy: Option<&str>,
) -> Result<reqwest::Response> {
    let mut current = validate_update_url(initial_url, allow_loopback)?;
    let use_no_proxy = allow_loopback && current.host_str().is_some_and(is_loopback_host);
    let client = build_http_client_async(timeout, use_no_proxy, upstream_proxy).await?;

    for hop in 0..=MAX_REDIRECTS {
        let resp = client
            .get(current.clone())
            .send()
            .await
            .map_err(|e| anyhow!("网络请求失败：{}", sanitize_network_error(&e)))?;
        let status = resp.status();
        if matches!(
            status,
            reqwest::StatusCode::MOVED_PERMANENTLY
                | reqwest::StatusCode::FOUND
                | reqwest::StatusCode::SEE_OTHER
                | reqwest::StatusCode::TEMPORARY_REDIRECT
                | reqwest::StatusCode::PERMANENT_REDIRECT
        ) {
            ensure!(hop < MAX_REDIRECTS, "更新地址重定向次数过多");
            let loc = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .context("重定向响应缺少 Location 头")?;
            let resolved = current.join(loc).context("无法解析重定向地址")?;
            current = validate_update_url(resolved.as_str(), allow_loopback)?;
            continue;
        }
        if !status.is_success() {
            if status == reqwest::StatusCode::NOT_FOUND {
                if let Some(msg) = not_found_message {
                    bail!("{msg}");
                }
            }
            bail!("更新服务器返回 HTTP {}", status.as_u16());
        }
        return Ok(resp);
    }

    bail!("更新地址重定向次数过多")
}

pub(super) fn sanitize_network_error(err: &reqwest::Error) -> &'static str {
    if err.is_timeout() {
        "连接超时，请检查网络或代理设置"
    } else if err.is_connect() {
        "无法连接到更新服务器，请检查网络连接"
    } else {
        "无法读取更新信息，请稍后重试"
    }
}

/// Fetch and parse `latest.json` enforcing URL allowlist, redirect allowlist, and 256 KiB cap.
pub async fn fetch_manifest(
    manifest_url: &str,
    allow_loopback: bool,
    upstream_proxy: Option<&str>,
) -> Result<UpdateManifest> {
    let mut resp = get_following_allowed_redirects(
        manifest_url,
        allow_loopback,
        MANIFEST_TIMEOUT,
        Some("当前版本渠道暂未发布自动更新清单，待下次正式发版后即可在线更新"),
        upstream_proxy,
    )
    .await?;
    if let Some(len) = resp.content_length() {
        ensure!(
            len <= MAX_MANIFEST_BYTES as u64,
            "更新清单文件过大（超过 256 KiB）"
        );
    }
    let mut buf = Vec::with_capacity(4096);
    while let Some(chunk) = resp.chunk().await.context("读取更新清单失败")? {
        ensure!(
            buf.len().saturating_add(chunk.len()) <= MAX_MANIFEST_BYTES,
            "更新清单文件过大（超过 256 KiB）"
        );
        buf.extend_from_slice(&chunk);
    }
    let manifest: UpdateManifest =
        serde_json::from_slice(&buf).context("更新清单 JSON 格式无效")?;
    ensure!(!manifest.version.trim().is_empty(), "更新清单缺少版本号");
    parse_version(&manifest.version).context("更新清单版本号格式无效")?;
    Ok(manifest)
}
