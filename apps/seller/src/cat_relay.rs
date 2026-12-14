//! CAT Platform Managed Zero-MITM Relay Bridge.
//!
//! Spawns cached loopback HTTP proxy listeners (`127.0.0.1:0`) that bridge
//! local `CONNECT <host>:<port>` (HTTPS / TLS — zero MITM) and plain HTTP
//! proxy requests over authenticated WebSockets to a CAT gateway:
//!
//!   `wss://<gateway>/market/relay/tunnel?target=<host:port>[&account=<slot>][&region=<region>]`
//!
//! Security & anti-ban invariants:
//! - Strict fail-closed: if the CAT gateway returns `401`, `403`, `502`, `503`,
//!   or is unreachable, the bridge returns the corresponding HTTP error (`403`,
//!   `502`, or `503`) and closes the socket. It NEVER falls back to direct
//!   network or ambient `HTTPS_PROXY` environment variables.
//! - Direct CAT dial: `tokio-tungstenite::connect_async` dials TCP+TLS directly
//!   without consulting `HTTP_PROXY`/`HTTPS_PROXY`, so it can never recursively
//!   proxy through itself.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio_tungstenite::{
    connect_async,
    tungstenite::{
        client::IntoClientRequest,
        http::{HeaderValue, StatusCode},
        Error as WsError, Message,
    },
    MaybeTlsStream, WebSocketStream,
};

pub const DEFAULT_CAT_GATEWAY_URL: &str = "https://token.opendot.pro";
pub const CAT_RELAY_KEY_PREFIX: &str = "cat_relay_key.";
pub const CAT_RELAY_GLOBAL_KEY_REF: &str = "cat_relay.global_key";
pub const CAT_RELAY_GLOBAL_KEY_ORIGIN_REF: &str = "cat_relay.global_key_origin";
pub const MODELCAT_USER_AGENT: &str = "ModelCat/0.2.0";

const MAX_HEAD_BYTES: usize = 16 * 1024;
const HEAD_READ_TIMEOUT: Duration = Duration::from_secs(10);
const CAT_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const CAT_REGIONS_CONNECT_TIMEOUT: Duration = Duration::from_secs(6);
const CAT_REGIONS_TIMEOUT: Duration = Duration::from_secs(8);
const HALF_CLOSE_DRAIN_TIMEOUT: Duration = Duration::from_secs(5);
const PROFILE_CACHE_TTL: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RelayRegionInfo {
    pub id: String,
    pub count: u64,
    pub label: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RelayRegionsResult {
    pub ok: bool,
    pub configured: bool,
    pub gateway_url: String,
    pub enabled: bool,
    pub default_region: String,
    pub regions: Vec<RelayRegionInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
struct RawRelayRegion {
    id: String,
    #[serde(default)]
    count: u64,
}

#[derive(Clone, Debug, Deserialize)]
struct RawRelayRegionsResponse {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    default_region: String,
    #[serde(default)]
    regions: Vec<RawRelayRegion>,
}

/// Map a CAT relay region code to a human-friendly Chinese label with uppercase ISO code.
pub fn region_label(id: &str) -> String {
    match id.trim().to_ascii_lowercase().as_str() {
        "kr" => "韩国 (KR)".to_owned(),
        "sg" => "新加坡 (SG)".to_owned(),
        "my" => "马来西亚 (MY)".to_owned(),
        "us" => "美国 (US)".to_owned(),
        "jp" => "日本 (JP)".to_owned(),
        "hk" => "香港 (HK)".to_owned(),
        "tw" => "台湾 (TW)".to_owned(),
        "eu" => "欧洲 (EU)".to_owned(),
        "de" => "德国 (DE)".to_owned(),
        "uk" => "英国 (UK)".to_owned(),
        "gb" => "英国 (GB)".to_owned(),
        "nl" => "荷兰 (NL)".to_owned(),
        "fr" => "法国 (FR)".to_owned(),
        "ca" => "加拿大 (CA)".to_owned(),
        "au" => "澳大利亚 (AU)".to_owned(),
        other => other.to_ascii_uppercase(),
    }
}

/// Produce a safe, non-sensitive masked fingerprint of an API key for UI display.
///
/// Examples:
/// - `"sk-abcdef12345678"` -> `Some("sk-••••5678")`
/// - keys with <= 8 characters -> `Some("••••")`
/// - empty or whitespace-only input -> `None`
///
/// NEVER returns the full plaintext secret.
pub fn mask_api_key(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return Some("••••".to_owned());
    }
    let prefix: String = chars[..3].iter().collect();
    let suffix: String = chars[chars.len() - 4..].iter().collect();
    Some(format!("{prefix}••••{suffix}"))
}

/// Query live online egress regions directly from `<gateway>/market/relay/regions`.
pub async fn fetch_live_regions(gateway_url: &str, token: &str) -> RelayRegionsResult {
    let normalized_gateway = match validate_gateway_url(gateway_url) {
        Ok(url) => url,
        Err(reason) => {
            return RelayRegionsResult {
                ok: false,
                configured: true,
                gateway_url: gateway_url.trim().to_owned(),
                enabled: false,
                default_region: String::new(),
                regions: Vec::new(),
                error: Some(reason),
            };
        }
    };

    let token_trimmed = token.trim();
    if token_trimmed.is_empty() {
        return RelayRegionsResult {
            ok: false,
            configured: false,
            gateway_url: normalized_gateway,
            enabled: false,
            default_region: String::new(),
            regions: Vec::new(),
            error: Some("尚未配置全局 CAT 凭据".to_owned()),
        };
    }

    let client = match reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(CAT_REGIONS_CONNECT_TIMEOUT)
        .timeout(CAT_REGIONS_TIMEOUT)
        .user_agent(MODELCAT_USER_AGENT)
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return RelayRegionsResult {
                ok: false,
                configured: true,
                gateway_url: normalized_gateway,
                enabled: false,
                default_region: String::new(),
                regions: Vec::new(),
                error: Some(format!("初始化 HTTP 客户端失败：{e}")),
            };
        }
    };

    let url = format!("{normalized_gateway}/market/relay/regions");
    let resp = match client.get(&url).bearer_auth(token_trimmed).send().await {
        Ok(r) => r,
        Err(first_err) => {
            let is_ipv6_literal = reqwest::Url::parse(&normalized_gateway)
                .ok()
                .and_then(|u| u.host_str().map(|h| h.starts_with('[') && h.ends_with(']')))
                .unwrap_or(false);
            let retry_res = if (first_err.is_timeout() || first_err.is_connect()) && !is_ipv6_literal
            {
                match reqwest::Client::builder()
                    .no_proxy()
                    .local_address(Some(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED)))
                    .connect_timeout(CAT_REGIONS_CONNECT_TIMEOUT)
                    .timeout(CAT_REGIONS_TIMEOUT)
                    .user_agent(MODELCAT_USER_AGENT)
                    .build()
                {
                    Ok(ipv4_client) => {
                        tracing::warn!(
                            url = %url,
                            error = %first_err,
                            "CAT relay regions request failed; retrying over IPv4"
                        );
                        ipv4_client
                            .get(&url)
                            .bearer_auth(token_trimmed)
                            .send()
                            .await
                    }
                    Err(_) => Err(first_err),
                }
            } else {
                Err(first_err)
            };
            match retry_res {
                Ok(r) => r,
                Err(e) => {
                    let msg = if e.is_timeout() {
                        "连接 CAT 网关超时，请稍后重试".to_owned()
                    } else {
                        "无法连接 CAT 网关，请检查网络或网关地址".to_owned()
                    };
                    return RelayRegionsResult {
                        ok: false,
                        configured: true,
                        gateway_url: normalized_gateway,
                        enabled: false,
                        default_region: String::new(),
                        regions: Vec::new(),
                        error: Some(msg),
                    };
                }
            }
        }
    };

    let status = resp.status();
    if !status.is_success() {
        let msg = match status.as_u16() {
            401 => "CAT 鉴权失败（HTTP 401），请检查全局 CAT API Key 是否正确".to_owned(),
            403 => "无权限访问固定出口（HTTP 403）".to_owned(),
            404 => "该网关未开启固定出口区域查询（HTTP 404）".to_owned(),
            code => format!("CAT 网关返回异常状态（HTTP {code}）"),
        };
        return RelayRegionsResult {
            ok: false,
            configured: true,
            gateway_url: normalized_gateway,
            enabled: false,
            default_region: String::new(),
            regions: Vec::new(),
            error: Some(msg),
        };
    }

    let raw = match resp.json::<RawRelayRegionsResponse>().await {
        Ok(parsed) => parsed,
        Err(_) => {
            return RelayRegionsResult {
                ok: false,
                configured: true,
                gateway_url: normalized_gateway,
                enabled: false,
                default_region: String::new(),
                regions: Vec::new(),
                error: Some("CAT 网关返回的区域数据格式无效".to_owned()),
            };
        }
    };

    let mut regions = Vec::with_capacity(raw.regions.len());
    for entry in raw.regions {
        let id = entry.id.trim().to_ascii_lowercase();
        if id.is_empty() {
            continue;
        }
        let label = region_label(&id);
        regions.push(RelayRegionInfo {
            id,
            count: entry.count,
            label,
        });
    }
    let default_region = raw.default_region.trim().to_ascii_lowercase();

    RelayRegionsResult {
        ok: true,
        configured: true,
        gateway_url: normalized_gateway,
        enabled: raw.enabled,
        default_region,
        regions,
        error: None,
    }
}

/// Keychain key name for a connection's CAT relay authentication token.
pub fn cat_relay_key_ref(conn_id: &str) -> String {
    format!("{CAT_RELAY_KEY_PREFIX}{conn_id}")
}

/// Ensure a stored keychain key reference is strictly scoped to `cat_relay_key.*`.
pub fn is_valid_cat_relay_key_ref(key_ref: &str) -> bool {
    let Some(suffix) = key_ref.strip_prefix(CAT_RELAY_KEY_PREFIX) else {
        return false;
    };
    !suffix.is_empty()
        && suffix.len() <= 128
        && suffix
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

/// Validate and normalize a CAT gateway origin URL.
///
/// Remote gateways MUST use `https://`. Loopback (`127.0.0.1`, `localhost`,
/// `[::1]`) may use `http://` for local dev and offline tests. Credentials,
/// non-root paths, queries, and fragments are rejected.
pub fn validate_gateway_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("CAT 网关地址不能为空".into());
    }
    let url = reqwest::Url::parse(trimmed).map_err(|e| format!("CAT 网关地址无效：{e}"))?;
    let host = url
        .host_str()
        .ok_or_else(|| "CAT 网关地址缺少主机名".to_string())?;
    let is_loopback = matches!(host, "127.0.0.1" | "localhost" | "[::1]");
    match url.scheme() {
        "https" => {}
        "http" if is_loopback => {}
        "http" => {
            return Err("远程 CAT 网关必须使用 https://（仅本机回环允许 http://）".into());
        }
        other => {
            return Err(format!("不支持的 CAT 网关协议：{other}://"));
        }
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("CAT 网关地址不能包含用户名或密码".into());
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("CAT 网关地址不能包含查询参数或片段".into());
    }
    if !matches!(url.path(), "" | "/") {
        return Err("CAT 网关地址必须为纯域名原点（不含路径）".into());
    }
    let mut normalized = format!("{}://{host}", url.scheme());
    if let Some(port) = url.port() {
        normalized.push_str(&format!(":{port}"));
    }
    Ok(normalized)
}

/// Validate and normalize an optional CAT egress region tag (e.g. `"sg"`, `"us"`).
pub fn normalize_region(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let lower = trimmed.to_ascii_lowercase();
    if lower.len() > 32
        || !lower
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'))
    {
        return Err(format!("无效的 CAT 出口区域标识：{trimmed:?}"));
    }
    Ok(Some(lower))
}

/// Validate and normalize an optional CAT egress seat ID (e.g. `"es_abc123"`).
pub fn normalize_seat_id(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if trimmed.len() > 128
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err(format!("无效的 CAT 出口席位标识：{trimmed:?}"));
    }
    Ok(Some(trimmed.to_owned()))
}

/// Build the authenticated CAT relay WebSocket URL for a given `target` (`host:port`).
pub fn build_tunnel_ws_url(
    gateway_url: &str,
    target: &str,
    account_slot: Option<&str>,
    region: Option<&str>,
) -> Result<String, String> {
    let normalized_gateway = validate_gateway_url(gateway_url)?;
    let normalized_region = normalize_region(region)?;
    let mut url =
        reqwest::Url::parse(&normalized_gateway).map_err(|e| format!("CAT 网关地址无效：{e}"))?;
    let ws_scheme = if url.scheme() == "https" { "wss" } else { "ws" };
    url.set_scheme(ws_scheme)
        .map_err(|_| "无法构造 WebSocket 协议地址".to_string())?;
    url.set_path("/market/relay/tunnel");
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("target", target);
        if let Some(slot) = account_slot.map(str::trim).filter(|s| !s.is_empty()) {
            pairs.append_pair("account", slot);
        }
        if let Some(reg) = normalized_region.as_deref() {
            pairs.append_pair("region", reg);
        }
    }
    Ok(url.into())
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct RelayKey {
    gateway_url: String,
    token_sha256: [u8; 32],
    region: Option<String>,
    seat_id: Option<String>,
    account_slot: Option<String>,
}

/// Typed error returned by detailed proxy resolution so HTTP endpoints can preserve
/// structured fail-closed seat-policy (`403`) vs node-offline (`503`) vs auth (`401`) errors.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EnsureProxyError {
    SeatForbidden {
        code: Option<String>,
        message: String,
    },
    NodeUnavailable {
        code: String,
        message: String,
    },
    AuthFailed {
        status: u16,
        message: String,
    },
    Other(String),
}

impl EnsureProxyError {
    pub fn into_user_message(self) -> String {
        match self {
            // Preserve CAT's exact seat-policy message verbatim (never prefix with API key auth error).
            Self::SeatForbidden { message, .. } => message,
            Self::NodeUnavailable { code, message } => {
                format!("CAT 专属出口节点离线（{code}）：{message}")
            }
            Self::AuthFailed { status, message } => {
                format!("CAT 出口配置鉴权失败（HTTP {status}）：{message}")
            }
            Self::Other(msg) => msg,
        }
    }
}

#[derive(Clone)]
struct BridgeConfig {
    gateway_url: String,
    token: String,
    region: Option<String>,
    account_slot: Option<String>,
}

struct BridgeEntry {
    proxy_url: String,
    shutdown: watch::Sender<bool>,
    accept_task: tokio::task::JoinHandle<()>,
    /// Timestamp of the last `/market/api/egress/profile` check that authorized
    /// this WSS fallback (`None` when created directly via `ensure_wss_proxy` or
    /// `MODELCAT_DISABLE_ANYTLS=1`).
    profile_checked_at: Option<Instant>,
}

#[derive(Clone, Debug)]
struct AnyTlsCacheEntry {
    proxy_url: String,
    seat_key: crate::singbox_engine::SingBoxKey,
    checked_at: Instant,
}

/// Sanitize internal proxy/protocol jargon (`sing-box`, `anytls.*`, `回退`) from
/// user-facing egress probe error messages while preserving technical details in tracing logs.
pub(crate) fn sanitize_egress_user_error(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "固定出口检测失败，请稍后重试".to_owned();
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("sing-box") {
        return "内置固定出口组件未就绪或启动失败，请重启客户端后重试".to_owned();
    }
    if lower.contains("anytls.server")
        || lower.contains("anytls.")
        || lower.contains("invalid cat egress profile payload")
    {
        return "CAT 网关返回的出口配置无效，请稍后重试".to_owned();
    }
    if lower.contains("cat egress profile auth failed") {
        return "CAT 鉴权失败，请检查全局 CAT API Key 是否正确".to_owned();
    }
    if lower.contains("failed to reach cat egress profile endpoint") {
        return "无法连接 CAT 网关，请检查网络或网关地址".to_owned();
    }
    if lower.contains("cat egress profile returned http") {
        return "CAT 网关返回异常状态，请稍后重试".to_owned();
    }
    if trimmed.contains("回退") {
        return trimmed.replace("回退", "备用切换");
    }
    trimmed.to_owned()
}

/// Snapshot of an active local CAT egress proxy listener (either embedded `sing-box` or local relay bridge).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ActiveLocalProxy {
    pub proxy_url: String,
    pub region: Option<String>,
    pub tier: Option<String>,
}

/// Manages cached local loopback HTTP proxy listeners backed by either
/// embedded `sing-box` (`anytls`) or CAT relay WebSockets.
pub struct CatRelayManager {
    bridges: Mutex<HashMap<RelayKey, BridgeEntry>>,
    anytls_cache: Mutex<HashMap<RelayKey, AnyTlsCacheEntry>>,
    invalidated_tokens: Mutex<HashMap<(String, [u8; 32]), u64>>,
    singbox: Arc<crate::singbox_engine::SingBoxManager>,
    profile_ttl: Duration,
    generation: AtomicU64,
    invalidation_seq: AtomicU64,
}

impl Default for CatRelayManager {
    fn default() -> Self {
        Self::new()
    }
}

fn is_anytls_disabled() -> bool {
    std::env::var("MODELCAT_DISABLE_ANYTLS")
        .ok()
        .map(|v| v.trim().to_ascii_lowercase())
        .is_some_and(|v| matches!(v.as_str(), "1" | "true" | "yes"))
}

impl CatRelayManager {
    pub fn new() -> Self {
        Self::with_singbox(Arc::new(crate::singbox_engine::SingBoxManager::new()))
    }

    pub fn with_singbox(singbox: Arc<crate::singbox_engine::SingBoxManager>) -> Self {
        Self {
            bridges: Mutex::new(HashMap::new()),
            anytls_cache: Mutex::new(HashMap::new()),
            invalidated_tokens: Mutex::new(HashMap::new()),
            singbox,
            profile_ttl: PROFILE_CACHE_TTL,
            generation: AtomicU64::new(0),
            invalidation_seq: AtomicU64::new(0),
        }
    }

    #[cfg(test)]
    fn with_singbox_and_ttl(
        singbox: Arc<crate::singbox_engine::SingBoxManager>,
        profile_ttl: Duration,
    ) -> Self {
        Self {
            bridges: Mutex::new(HashMap::new()),
            anytls_cache: Mutex::new(HashMap::new()),
            invalidated_tokens: Mutex::new(HashMap::new()),
            singbox,
            profile_ttl,
            generation: AtomicU64::new(0),
            invalidation_seq: AtomicU64::new(0),
        }
    }

    /// Current lifecycle generation counter (incremented on every `shutdown()`).
    pub fn current_generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }

    fn token_invalidation_epoch(&self, normalized_gateway: &str, token_sha256: &[u8; 32]) -> u64 {
        self.invalidated_tokens
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&(normalized_gateway.to_owned(), *token_sha256))
            .copied()
            .unwrap_or(0)
    }

    fn stop_wss_bridge(&self, key: &RelayKey) {
        let mut guard = self.bridges.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = guard.remove(key) {
            let _ = entry.shutdown.send(true);
            entry.accept_task.abort();
        }
    }

    fn evict_anytls_and_stop(
        &self,
        key: &RelayKey,
        prev_seat_key: Option<&crate::singbox_engine::SingBoxKey>,
        force_stop_seat: bool,
    ) {
        let mut seats_to_stop = Vec::new();
        {
            let mut guard = self.anytls_cache.lock().unwrap_or_else(|e| e.into_inner());
            let mut candidates = Vec::new();
            if let Some(removed) = guard.remove(key) {
                candidates.push(removed.seat_key);
            }
            if let Some(prev) = prev_seat_key {
                if !candidates.iter().any(|k| k == prev) {
                    candidates.push(prev.clone());
                }
            }
            if force_stop_seat && !candidates.is_empty() {
                guard.retain(|_, entry| !candidates.iter().any(|c| c == &entry.seat_key));
                seats_to_stop = candidates;
            } else {
                for seat_key in candidates {
                    let still_used = guard.values().any(|entry| entry.seat_key == seat_key);
                    if !still_used {
                        seats_to_stop.push(seat_key);
                    }
                }
            }
        }
        for seat_key in seats_to_stop {
            self.singbox.stop_by_key(&seat_key);
        }
    }

    /// Immediately stop and evict cached WSS bridges and `anytls` seats matching
    /// `(gateway_url, token)` and `region` (across all `account_slot` values).
    ///
    /// When `region` is `None`, evicts all cached entries for `(gateway_url, token)`.
    /// When `region` is `Some(r)`, evicts entries matching region `Some(r)` as well as
    /// region-unspecified (`None`) entries for `(gateway_url, token)`.
    pub fn invalidate_region(&self, gateway_url: &str, token: &str, region: Option<&str>) {
        let Ok(normalized_gateway) = validate_gateway_url(gateway_url) else {
            return;
        };
        let Ok(normalized_region) = normalize_region(region) else {
            return;
        };
        let token_trimmed = token.trim();
        if token_trimmed.is_empty() {
            return;
        }
        let token_sha256: [u8; 32] = Sha256::digest(token_trimmed.as_bytes()).into();
        let next_epoch = self.invalidation_seq.fetch_add(1, Ordering::AcqRel) + 1;
        {
            let mut inv = self
                .invalidated_tokens
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            inv.insert((normalized_gateway.clone(), token_sha256), next_epoch);
        }
        let matches_key = |key: &RelayKey| -> bool {
            if key.gateway_url != normalized_gateway || key.token_sha256 != token_sha256 {
                return false;
            }
            match normalized_region.as_deref() {
                None => true,
                Some(reg) => key.region.is_none() || key.region.as_deref() == Some(reg),
            }
        };

        {
            let mut guard = self.bridges.lock().unwrap_or_else(|e| e.into_inner());
            let keys: Vec<RelayKey> = guard.keys().filter(|k| matches_key(k)).cloned().collect();
            for key in keys {
                if let Some(entry) = guard.remove(&key) {
                    let _ = entry.shutdown.send(true);
                    entry.accept_task.abort();
                }
            }
        }

        let mut seats_to_stop = Vec::new();
        {
            let mut guard = self.anytls_cache.lock().unwrap_or_else(|e| e.into_inner());
            let keys: Vec<RelayKey> = guard.keys().filter(|k| matches_key(k)).cloned().collect();
            for key in keys {
                if let Some(removed) = guard.remove(&key) {
                    if !seats_to_stop.contains(&removed.seat_key) {
                        seats_to_stop.push(removed.seat_key);
                    }
                }
            }
            if !seats_to_stop.is_empty() {
                guard.retain(|_, entry| !seats_to_stop.contains(&entry.seat_key));
            }
        }
        for seat_key in seats_to_stop {
            self.singbox.stop_by_key(&seat_key);
        }
    }

    /// Immediately stop and evict cached WSS bridges and `anytls` seats matching
    /// `(gateway_url, token)` for a specific `seat_id` without disconnecting healthy sibling seats.
    pub fn invalidate_seat(&self, gateway_url: &str, token: &str, seat_id: &str) {
        let Ok(normalized_gateway) = validate_gateway_url(gateway_url) else {
            return;
        };
        let Ok(Some(normalized_seat_id)) = normalize_seat_id(Some(seat_id)) else {
            return;
        };
        let token_trimmed = token.trim();
        if token_trimmed.is_empty() {
            return;
        }
        let token_sha256: [u8; 32] = Sha256::digest(token_trimmed.as_bytes()).into();
        let next_epoch = self.invalidation_seq.fetch_add(1, Ordering::AcqRel) + 1;
        {
            let mut inv = self
                .invalidated_tokens
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            inv.insert((normalized_gateway.clone(), token_sha256), next_epoch);
        }

        {
            let mut guard = self.bridges.lock().unwrap_or_else(|e| e.into_inner());
            let keys: Vec<RelayKey> = guard
                .keys()
                .filter(|key| {
                    key.gateway_url == normalized_gateway
                        && key.token_sha256 == token_sha256
                        && key.seat_id.as_deref() == Some(normalized_seat_id.as_str())
                })
                .cloned()
                .collect();
            for key in keys {
                if let Some(entry) = guard.remove(&key) {
                    let _ = entry.shutdown.send(true);
                    entry.accept_task.abort();
                }
            }
        }

        let mut seats_to_stop = Vec::new();
        {
            let mut guard = self.anytls_cache.lock().unwrap_or_else(|e| e.into_inner());
            let keys: Vec<RelayKey> = guard
                .iter()
                .filter(|(key, entry)| {
                    key.gateway_url == normalized_gateway
                        && key.token_sha256 == token_sha256
                        && (key.seat_id.as_deref() == Some(normalized_seat_id.as_str())
                            || entry.seat_key.seat_id() == normalized_seat_id.as_str())
                })
                .map(|(k, _)| k.clone())
                .collect();
            for key in keys {
                if let Some(removed) = guard.remove(&key) {
                    if !seats_to_stop.contains(&removed.seat_key) {
                        seats_to_stop.push(removed.seat_key);
                    }
                }
            }
            if !seats_to_stop.is_empty() {
                guard.retain(|_, entry| !seats_to_stop.contains(&entry.seat_key));
            }
        }
        for seat_key in seats_to_stop {
            self.singbox.stop_by_key(&seat_key);
        }
    }

    /// Return a cached (or newly bound) loopback proxy URL (`http://127.0.0.1:<port>`)
    /// keyed by `(gateway_url, token_sha256, region, account_slot)`.
    ///
    /// Automatically probes CAT `/market/api/egress/profile` (revalidated every 60s):
    /// - `anytls` seat + available `sing-box` binary -> embedded `sing-box` `LocalProxy`
    /// - `503 egress_node_unavailable` / `401` / `403` / transport error -> **STRICT FAIL-CLOSED `Err`**
    /// - `wss_relay`, `404`, or `MODELCAT_DISABLE_ANYTLS=1` -> loopback HTTP CONNECT -> WSS bridge
    pub async fn ensure_proxy(
        &self,
        gateway_url: &str,
        token: &str,
        region: Option<&str>,
        account_slot: Option<&str>,
    ) -> Result<String, String> {
        self.ensure_proxy_with_node(gateway_url, token, region, account_slot, None)
            .await
    }

    /// Same as [`ensure_proxy`], additionally carrying an optional Seller `X-Node-ID`
    /// header when authenticating with bound node credentials.
    pub async fn ensure_proxy_with_node(
        &self,
        gateway_url: &str,
        token: &str,
        region: Option<&str>,
        account_slot: Option<&str>,
        node_id: Option<&str>,
    ) -> Result<String, String> {
        self.ensure_proxy_with_node_inner(
            gateway_url,
            token,
            region,
            None,
            account_slot,
            node_id,
            false,
        )
        .await
        .map_err(EnsureProxyError::into_user_message)
    }

    /// Same as [`ensure_proxy_with_node`], but ALWAYS bypasses the 60s profile cache
    /// to perform a fresh live `/market/api/egress/profile` probe (used by manual checks).
    pub async fn ensure_proxy_with_node_fresh(
        &self,
        gateway_url: &str,
        token: &str,
        region: Option<&str>,
        account_slot: Option<&str>,
        node_id: Option<&str>,
    ) -> Result<String, String> {
        self.ensure_proxy_with_node_inner(
            gateway_url,
            token,
            region,
            None,
            account_slot,
            node_id,
            true,
        )
        .await
        .map_err(EnsureProxyError::into_user_message)
    }

    /// Cached (60s TTL) `/market/api/egress/profile` probe with structured error classification.
    pub async fn ensure_proxy_with_node_detailed(
        &self,
        gateway_url: &str,
        token: &str,
        region: Option<&str>,
        account_slot: Option<&str>,
        node_id: Option<&str>,
    ) -> Result<String, EnsureProxyError> {
        self.ensure_proxy_with_node_inner(
            gateway_url,
            token,
            region,
            None,
            account_slot,
            node_id,
            false,
        )
        .await
    }

    /// Fresh live `/market/api/egress/profile` probe with optional `seat_id` targeting,
    /// returning a structured [`EnsureProxyError`] so callers can distinguish `403` seat-policy
    /// rejections from `503` offline nodes and `401` API key auth failures.
    pub async fn ensure_proxy_with_node_and_seat_fresh_detailed(
        &self,
        gateway_url: &str,
        token: &str,
        region: Option<&str>,
        seat_id: Option<&str>,
        account_slot: Option<&str>,
        node_id: Option<&str>,
    ) -> Result<String, EnsureProxyError> {
        self.ensure_proxy_with_node_inner(
            gateway_url,
            token,
            region,
            seat_id,
            account_slot,
            node_id,
            true,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn ensure_proxy_with_node_inner(
        &self,
        gateway_url: &str,
        token: &str,
        region: Option<&str>,
        seat_id: Option<&str>,
        account_slot: Option<&str>,
        node_id: Option<&str>,
        force_refresh: bool,
    ) -> Result<String, EnsureProxyError> {
        let start_gen = self.generation.load(Ordering::Acquire);
        let (
            key,
            normalized_gateway,
            normalized_region,
            normalized_seat_id,
            token_trimmed,
            normalized_slot,
        ) = Self::prepare_key(gateway_url, token, region, seat_id, account_slot)
            .map_err(EnsureProxyError::Other)?;
        let start_inv = self.token_invalidation_epoch(&normalized_gateway, &key.token_sha256);

        let anytls_disabled = is_anytls_disabled();

        // Fast path 1: reuse live cached WSS bridge while within profile revalidation TTL
        // (or unconditionally when MODELCAT_DISABLE_ANYTLS=1), unless force_refresh is set.
        if !force_refresh {
            let guard = self.bridges.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(entry) = guard.get(&key) {
                if !entry.accept_task.is_finished() {
                    let fresh = anytls_disabled
                        || entry
                            .profile_checked_at
                            .is_some_and(|checked_at| checked_at.elapsed() < self.profile_ttl);
                    if fresh {
                        return Ok(entry.proxy_url.clone());
                    }
                }
            }
        }

        // Fast path 2: reuse live cached embedded sing-box (`anytls`) instance while within TTL
        // (skipped when force_refresh is set, while preserving prev_anytls_seat for clean reuse/stop).
        let mut prev_anytls_seat: Option<crate::singbox_engine::SingBoxKey> = None;
        if !anytls_disabled {
            let mut guard = self.anytls_cache.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(cached) = guard.get(&key).cloned() {
                let alive = self.singbox.is_proxy_url_alive(&cached.proxy_url);
                if alive && !force_refresh && cached.checked_at.elapsed() < self.profile_ttl {
                    return Ok(cached.proxy_url);
                }
                if alive {
                    // TTL expired or force_refresh: remember the existing seat key so we can seamlessly
                    // reuse it if unchanged, rotate cleanly if changed, or stop it on error/revocation.
                    prev_anytls_seat = Some(cached.seat_key);
                } else {
                    guard.remove(&key);
                }
            }
        }

        // Probe CAT `/market/api/egress/profile` unless disabled (manual `force_refresh`
        // always probes so 503/401/403 fail-closed takes effect even when `MODELCAT_DISABLE_ANYTLS=1`).
        let profile_checked_at = if !anytls_disabled || force_refresh {
            use crate::singbox_engine::{
                fetch_egress_profile, find_singbox_binary, EgressAuth, EgressProfileError,
                EgressProfileOutcome, EngineMode, SingBoxKey,
            };

            let auth = match node_id.map(str::trim).filter(|s| !s.is_empty()) {
                Some(nid) => EgressAuth::SellerNode {
                    node_id: nid.to_owned(),
                    node_secret: token_trimmed.clone(),
                },
                None => EgressAuth::Bearer(token_trimmed.clone()),
            };

            match fetch_egress_profile(
                &normalized_gateway,
                &auth,
                normalized_region.as_deref(),
                normalized_seat_id.as_deref(),
            )
            .await
            {
                Ok(EgressProfileOutcome::AnyTls(profile)) => {
                    if !anytls_disabled && find_singbox_binary().is_some() {
                        let new_seat_key = SingBoxKey::from_profile(
                            &normalized_gateway,
                            &profile,
                            EngineMode::LocalProxy,
                        );
                        let proxy_url = match self
                            .singbox
                            .ensure_proxy(&normalized_gateway, &profile, EngineMode::LocalProxy)
                            .await
                        {
                            Ok(u) => u,
                            Err(err) => {
                                tracing::warn!(error = %err, "embedded egress proxy failed to start");
                                self.evict_anytls_and_stop(&key, prev_anytls_seat.as_ref(), false);
                                self.stop_wss_bridge(&key);
                                return Err(EnsureProxyError::Other(sanitize_egress_user_error(
                                    &err,
                                )));
                            }
                        };

                        let mut stale_seats = Vec::new();
                        {
                            let mut guard =
                                self.anytls_cache.lock().unwrap_or_else(|e| e.into_inner());
                            let invalidated = self.generation.load(Ordering::Acquire) != start_gen
                                || self.token_invalidation_epoch(
                                    &normalized_gateway,
                                    &key.token_sha256,
                                ) != start_inv;
                            if invalidated {
                                let seat_still_used =
                                    guard.values().any(|e| e.seat_key == new_seat_key);
                                if !seat_still_used {
                                    self.singbox.stop_by_key(&new_seat_key);
                                }
                                drop(guard);
                                return Err(EnsureProxyError::Other(
                                    "CAT 出口配置已变更，请重试".into(),
                                ));
                            }
                            let replaced = guard.insert(
                                key.clone(),
                                AnyTlsCacheEntry {
                                    proxy_url: proxy_url.clone(),
                                    seat_key: new_seat_key.clone(),
                                    checked_at: Instant::now(),
                                },
                            );
                            for old in [
                                prev_anytls_seat,
                                replaced.map(|r| r.seat_key),
                            ]
                            .into_iter()
                            .flatten()
                            {
                                if old != new_seat_key
                                    && !stale_seats.contains(&old)
                                    && !guard.values().any(|e| e.seat_key == old)
                                {
                                    stale_seats.push(old);
                                }
                            }
                        }
                        for old_seat in stale_seats {
                            self.singbox.stop_by_key(&old_seat);
                        }
                        self.stop_wss_bridge(&key);
                        return Ok(proxy_url);
                    }

                    self.evict_anytls_and_stop(&key, prev_anytls_seat.as_ref(), false);
                    if !profile.fallback_wss_relay {
                        tracing::warn!(
                            seat_id = %profile.seat_id,
                            region = %profile.region,
                            "CAT returned anytls profile without fallback_wss_relay and sing-box binary is unavailable"
                        );
                        self.stop_wss_bridge(&key);
                        return Err(EnsureProxyError::Other(
                            "已分配专属固定出口节点，但内置出口组件未就绪，且服务端未允许使用备用通道"
                                .into(),
                        ));
                    }
                    tracing::warn!(
                        seat_id = %profile.seat_id,
                        region = %profile.region,
                        "CAT returned anytls profile but sing-box binary not found; falling back to WSS relay"
                    );
                    Some(Instant::now())
                }
                Ok(EgressProfileOutcome::WssRelayFallback) => {
                    // No anytls seat assigned, seat revoked, or older CAT server (404) -> stop any old sing-box child and use WSS relay bridge.
                    self.evict_anytls_and_stop(&key, prev_anytls_seat.as_ref(), false);
                    Some(Instant::now())
                }
                Err(EgressProfileError::NodeUnavailable { code, message }) => {
                    // STRICT FAIL-CLOSED: stop any cached child/bridge immediately across the region!
                    self.evict_anytls_and_stop(&key, prev_anytls_seat.as_ref(), true);
                    self.stop_wss_bridge(&key);
                    self.invalidate_region(
                        &normalized_gateway,
                        &token_trimmed,
                        normalized_region.as_deref(),
                    );
                    return Err(EnsureProxyError::NodeUnavailable { code, message });
                }
                Err(EgressProfileError::SeatForbidden { code, message, .. }) => {
                    // STRICT FAIL-CLOSED: stop sing-box + WSS bridge, invalidate cache, NEVER fall back
                    // to direct or wss_relay, and surface CAT's exact seat-policy message verbatim!
                    self.evict_anytls_and_stop(&key, prev_anytls_seat.as_ref(), true);
                    self.stop_wss_bridge(&key);
                    if let Some(ref sid) = normalized_seat_id {
                        self.invalidate_seat(&normalized_gateway, &token_trimmed, sid);
                    } else {
                        self.invalidate_region(
                            &normalized_gateway,
                            &token_trimmed,
                            normalized_region.as_deref(),
                        );
                    }
                    return Err(EnsureProxyError::SeatForbidden { code, message });
                }
                Err(EgressProfileError::AuthFailed { status, message }) => {
                    self.evict_anytls_and_stop(&key, prev_anytls_seat.as_ref(), true);
                    self.stop_wss_bridge(&key);
                    self.invalidate_region(&normalized_gateway, &token_trimmed, None);
                    return Err(EnsureProxyError::AuthFailed { status, message });
                }
                Err(other) => {
                    tracing::warn!(error = %other, "failed to fetch CAT egress profile");
                    self.evict_anytls_and_stop(&key, prev_anytls_seat.as_ref(), false);
                    self.stop_wss_bridge(&key);
                    return Err(EnsureProxyError::Other(sanitize_egress_user_error(
                        &other.to_string(),
                    )));
                }
            }
        } else {
            None
        };

        self.ensure_wss_bridge_inner(
            start_gen,
            start_inv,
            key,
            normalized_gateway,
            token_trimmed,
            normalized_region,
            normalized_slot,
            profile_checked_at,
        )
        .await
        .map_err(EnsureProxyError::Other)
    }

    /// Returns true if `proxy_url` is currently backed by a live embedded `sing-box` (`anytls`) child.
    pub fn is_anytls_proxy_url(&self, proxy_url: &str) -> bool {
        self.singbox.is_proxy_url_alive(proxy_url)
    }

    /// Directly ensure a loopback WSS relay bridge without re-querying `/market/api/egress/profile`.
    pub async fn ensure_wss_proxy(
        &self,
        gateway_url: &str,
        token: &str,
        region: Option<&str>,
        account_slot: Option<&str>,
    ) -> Result<String, String> {
        let start_gen = self.generation.load(Ordering::Acquire);
        let (key, normalized_gateway, normalized_region, _seat_id, token_trimmed, normalized_slot) =
            Self::prepare_key(gateway_url, token, region, None, account_slot)?;
        let start_inv = self.token_invalidation_epoch(&normalized_gateway, &key.token_sha256);
        self.ensure_wss_bridge_inner(
            start_gen,
            start_inv,
            key,
            normalized_gateway,
            token_trimmed,
            normalized_region,
            normalized_slot,
            None,
        )
        .await
    }

    #[allow(clippy::type_complexity)]
    fn prepare_key(
        gateway_url: &str,
        token: &str,
        region: Option<&str>,
        seat_id: Option<&str>,
        account_slot: Option<&str>,
    ) -> Result<
        (
            RelayKey,
            String,
            Option<String>,
            Option<String>,
            String,
            Option<String>,
        ),
        String,
    > {
        let normalized_gateway = validate_gateway_url(gateway_url)?;
        let normalized_region = normalize_region(region)?;
        let normalized_seat_id = normalize_seat_id(seat_id)?;
        let token_trimmed = token.trim();
        if token_trimmed.is_empty() {
            return Err("固定出口凭据不能为空".into());
        }
        HeaderValue::from_str(&format!("Bearer {token_trimmed}"))
            .map_err(|_| "固定出口凭据包含非法字符".to_string())?;
        let normalized_slot = account_slot
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);

        let token_sha256: [u8; 32] = Sha256::digest(token_trimmed.as_bytes()).into();
        let key = RelayKey {
            gateway_url: normalized_gateway.clone(),
            token_sha256,
            region: normalized_region.clone(),
            seat_id: normalized_seat_id.clone(),
            account_slot: normalized_slot.clone(),
        };
        Ok((
            key,
            normalized_gateway,
            normalized_region,
            normalized_seat_id,
            token_trimmed.to_owned(),
            normalized_slot,
        ))
    }

    #[allow(clippy::too_many_arguments)]
    async fn ensure_wss_bridge_inner(
        &self,
        start_gen: u64,
        start_inv: u64,
        key: RelayKey,
        normalized_gateway: String,
        token_trimmed: String,
        normalized_region: Option<String>,
        normalized_slot: Option<String>,
        profile_checked_at: Option<Instant>,
    ) -> Result<String, String> {
        {
            let mut guard = self.bridges.lock().unwrap_or_else(|e| e.into_inner());
            if self.generation.load(Ordering::Acquire) != start_gen
                || self.token_invalidation_epoch(&normalized_gateway, &key.token_sha256)
                    != start_inv
            {
                return Err("CAT 出口配置已变更，请重试".into());
            }
            if let Some(entry) = guard.get_mut(&key) {
                if !entry.accept_task.is_finished() {
                    if profile_checked_at.is_some() {
                        entry.profile_checked_at = profile_checked_at;
                    }
                    return Ok(entry.proxy_url.clone());
                }
            }
        }

        let listener = {
            #[cfg(not(test))]
            {
                match TcpListener::bind((
                    "127.0.0.1",
                    crate::singbox_engine::PREFERRED_LOCAL_PROXY_PORT,
                ))
                .await
                {
                    Ok(l) => l,
                    Err(_) => TcpListener::bind("127.0.0.1:0")
                        .await
                        .map_err(|e| format!("无法监听固定出口本机代理端口：{e}"))?,
                }
            }
            #[cfg(test)]
            {
                TcpListener::bind("127.0.0.1:0")
                    .await
                    .map_err(|e| format!("无法监听固定出口本机代理端口：{e}"))?
            }
        };
        let local_addr: SocketAddr = listener
            .local_addr()
            .map_err(|e| format!("无法获取固定出口本机代理地址：{e}"))?;
        let proxy_url = format!("http://{local_addr}");

        let mut guard = self.bridges.lock().unwrap_or_else(|e| e.into_inner());
        if self.generation.load(Ordering::Acquire) != start_gen
            || self.token_invalidation_epoch(&normalized_gateway, &key.token_sha256) != start_inv
        {
            drop(listener);
            return Err("CAT 出口配置已变更，请重试".into());
        }
        if let Some(entry) = guard.get_mut(&key) {
            if !entry.accept_task.is_finished() {
                if profile_checked_at.is_some() {
                    entry.profile_checked_at = profile_checked_at;
                }
                drop(listener);
                return Ok(entry.proxy_url.clone());
            }
        }

        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let cfg = Arc::new(BridgeConfig {
            gateway_url: normalized_gateway,
            token: token_trimmed,
            region: normalized_region,
            account_slot: normalized_slot,
        });
        let accept_task = tokio::spawn(run_bridge_listener(listener, cfg, shutdown_rx));

        guard.insert(
            key,
            BridgeEntry {
                proxy_url: proxy_url.clone(),
                shutdown: shutdown_tx,
                accept_task,
                profile_checked_at,
            },
        );
        Ok(proxy_url)
    }

    pub fn active_bridge_count(&self) -> usize {
        let wss_count = self
            .bridges
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .filter(|entry| !entry.accept_task.is_finished())
            .count();
        wss_count + self.singbox.active_count()
    }

    /// Return the active local CAT egress HTTP proxy if one is currently running.
    /// When `preferred_gateway` and `preferred_token` are supplied, strictly matches
    /// live proxies bound to that `(gateway_url, token)` first so terminal traffic
    /// never borrows a different account's override credentials.
    pub fn active_local_proxy(&self) -> Option<ActiveLocalProxy> {
        self.active_local_proxy_for(None, None)
    }

    pub fn active_local_proxy_for(
        &self,
        preferred_gateway: Option<&str>,
        preferred_token: Option<&str>,
    ) -> Option<ActiveLocalProxy> {
        let filter: Option<(String, [u8; 32])> = match (preferred_gateway, preferred_token) {
            (Some(gw), Some(tok)) => {
                let tok_trimmed = tok.trim();
                if tok_trimmed.is_empty() {
                    None
                } else {
                    validate_gateway_url(gw).ok().map(|norm_gw| {
                        let hash: [u8; 32] = Sha256::digest(tok_trimmed.as_bytes()).into();
                        (norm_gw, hash)
                    })
                }
            }
            _ => None,
        };

        if let Some((ref gw, token_sha256)) = filter {
            // 1. Check anytls_cache entries matching the user's global CAT credentials.
            {
                let guard = self.anytls_cache.lock().unwrap_or_else(|e| e.into_inner());
                let mut matched_fallback: Option<ActiveLocalProxy> = None;
                for (key, entry) in guard.iter() {
                    if key.gateway_url == *gw
                        && key.token_sha256 == token_sha256
                        && self.singbox.is_proxy_url_alive(&entry.proxy_url)
                    {
                        if let Some(sb) = self.singbox.active_proxy_snapshot_for_url(&entry.proxy_url) {
                            let is_dedicated = sb.tier.eq_ignore_ascii_case("dedicated");
                            let candidate = ActiveLocalProxy {
                                proxy_url: sb.proxy_url,
                                region: (!sb.region.trim().is_empty()).then_some(sb.region).or_else(|| key.region.clone()),
                                tier: (!sb.tier.trim().is_empty()).then_some(sb.tier),
                            };
                            if is_dedicated {
                                return Some(candidate);
                            }
                            if matched_fallback.is_none() {
                                matched_fallback = Some(candidate);
                            }
                        }
                    }
                }
                if matched_fallback.is_some() {
                    return matched_fallback;
                }
            }
            // 2. Check live WSS relay bridges matching the user's global CAT credentials.
            {
                let guard = self.bridges.lock().unwrap_or_else(|e| e.into_inner());
                for (key, entry) in guard.iter() {
                    if key.gateway_url == *gw
                        && key.token_sha256 == token_sha256
                        && !entry.accept_task.is_finished()
                    {
                        return Some(ActiveLocalProxy {
                            proxy_url: entry.proxy_url.clone(),
                            region: key.region.clone(),
                            tier: Some("shared".to_owned()),
                        });
                    }
                }
            }
            return None;
        }

        if let Some(sb) = self.singbox.active_proxy_snapshot() {
            let region = (!sb.region.trim().is_empty()).then_some(sb.region);
            let tier = (!sb.tier.trim().is_empty()).then_some(sb.tier);
            return Some(ActiveLocalProxy {
                proxy_url: sb.proxy_url,
                region,
                tier,
            });
        }
        let guard = self.bridges.lock().unwrap_or_else(|e| e.into_inner());
        for (key, entry) in guard.iter() {
            if !entry.accept_task.is_finished() {
                return Some(ActiveLocalProxy {
                    proxy_url: entry.proxy_url.clone(),
                    region: key.region.clone(),
                    tier: Some("shared".to_owned()),
                });
            }
        }
        None
    }

    /// Gracefully stop all local CAT relay listeners, embedded `sing-box` instances, and active tunnel tasks.
    pub fn shutdown(&self) {
        self.generation.fetch_add(1, Ordering::AcqRel);
        let mut guard = self.bridges.lock().unwrap_or_else(|e| e.into_inner());
        for (_, entry) in guard.drain() {
            let _ = entry.shutdown.send(true);
            entry.accept_task.abort();
        }
        self.anytls_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        self.invalidated_tokens
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        self.singbox.shutdown();
    }
}

impl Drop for CatRelayManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}

async fn run_bridge_listener(
    listener: TcpListener,
    cfg: Arc<BridgeConfig>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    loop {
        tokio::select! {
            changed = shutdown_rx.changed() => {
                if changed.is_err() || *shutdown_rx.borrow() {
                    break;
                }
            }
            accepted = listener.accept() => {
                let (socket, _) = match accepted {
                    Ok(pair) => pair,
                    Err(err) => {
                        tracing::warn!(error = %err, "cat relay bridge accept failed; backing off");
                        tokio::select! {
                            _ = tokio::time::sleep(Duration::from_millis(50)) => continue,
                            changed = shutdown_rx.changed() => {
                                if changed.is_err() || *shutdown_rx.borrow() {
                                    break;
                                }
                                continue;
                            }
                        }
                    }
                };
                let _ = socket.set_nodelay(true);
                let conn_cfg = Arc::clone(&cfg);
                let conn_shutdown = shutdown_rx.clone();
                tokio::spawn(async move {
                    handle_client_connection(socket, conn_cfg, conn_shutdown).await;
                });
            }
        }
    }
}

enum ParsedProxyRequest {
    Connect {
        target: String,
        remainder: Vec<u8>,
    },
    PlainHttp {
        target: String,
        rewritten_head: Vec<u8>,
        remainder: Vec<u8>,
    },
}

enum TunnelDialError {
    Unauthorized,
    Forbidden,
    RegionUnavailable,
    BadGateway(String),
}

async fn handle_client_connection(
    mut stream: TcpStream,
    cfg: Arc<BridgeConfig>,
    shutdown_rx: watch::Receiver<bool>,
) {
    let head = match read_http_head(&mut stream).await {
        Ok(head) => head,
        Err(msg) => {
            let _ = write_http_error(&mut stream, 400, "Bad Request", "bad_request", &msg).await;
            return;
        }
    };

    let parsed = match parse_proxy_request(&head.head_bytes, head.remainder) {
        Ok(p) => p,
        Err(msg) => {
            let _ = write_http_error(&mut stream, 400, "Bad Request", "bad_request", &msg).await;
            return;
        }
    };

    match parsed {
        ParsedProxyRequest::Connect { target, remainder } => {
            match dial_cat_tunnel(&cfg, &target).await {
                Ok(ws) => {
                    if stream
                        .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                        .await
                        .is_err()
                    {
                        return;
                    }
                    let _ = stream.flush().await;
                    let initial = (!remainder.is_empty()).then_some(remainder);
                    pump_tcp_ws(stream, ws, initial, shutdown_rx).await;
                }
                Err(err) => {
                    write_dial_error(&mut stream, err).await;
                }
            }
        }
        ParsedProxyRequest::PlainHttp {
            target,
            mut rewritten_head,
            remainder,
        } => match dial_cat_tunnel(&cfg, &target).await {
            Ok(ws) => {
                rewritten_head.extend_from_slice(&remainder);
                pump_tcp_ws(stream, ws, Some(rewritten_head), shutdown_rx).await;
            }
            Err(err) => {
                write_dial_error(&mut stream, err).await;
            }
        },
    }
}

struct ReadHead {
    head_bytes: Vec<u8>,
    remainder: Vec<u8>,
}

async fn read_http_head(stream: &mut TcpStream) -> Result<ReadHead, String> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 2048];
    let read_fut = async {
        loop {
            let n = stream
                .read(&mut chunk)
                .await
                .map_err(|e| format!("failed reading proxy request: {e}"))?;
            if n == 0 {
                return Err("client closed before completing HTTP headers".into());
            }
            buf.extend_from_slice(&chunk[..n]);
            if let Some(pos) = find_header_end(&buf) {
                let remainder = buf.split_off(pos + 4);
                return Ok(ReadHead {
                    head_bytes: buf,
                    remainder,
                });
            }
            if buf.len() > MAX_HEAD_BYTES {
                return Err("HTTP proxy request headers exceed limit".into());
            }
        }
    };
    tokio::time::timeout(HEAD_READ_TIMEOUT, read_fut)
        .await
        .map_err(|_| "timed out reading HTTP proxy request headers".to_string())?
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn validate_authority_target(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 512
        || trimmed.bytes().any(|b| b <= 0x20 || b >= 0x7f)
    {
        return Err("invalid CONNECT target".into());
    }
    let (host, port_str) = if let Some(rest) = trimmed.strip_prefix('[') {
        let Some((ipv6, after)) = rest.split_once(']') else {
            return Err("malformed IPv6 CONNECT target".into());
        };
        let Some(port_s) = after.strip_prefix(':') else {
            return Err("CONNECT target missing port".into());
        };
        if ipv6.is_empty() {
            return Err("CONNECT target missing host".into());
        }
        (format!("[{ipv6}]"), port_s)
    } else {
        let Some((h, p)) = trimmed.rsplit_once(':') else {
            return Err("CONNECT target must be host:port".into());
        };
        if h.is_empty() || h.contains('/') || h.contains('@') {
            return Err("invalid CONNECT host".into());
        }
        (h.to_owned(), p)
    };
    let port: u16 = port_str
        .parse()
        .map_err(|_| "invalid CONNECT port".to_string())?;
    if port == 0 {
        return Err("CONNECT port must be non-zero".into());
    }
    Ok(format!("{host}:{port}"))
}

fn parse_proxy_request(head_bytes: &[u8], remainder: Vec<u8>) -> Result<ParsedProxyRequest, String> {
    let head_str = std::str::from_utf8(head_bytes)
        .map_err(|_| "proxy request headers are not valid UTF-8".to_string())?;
    let mut lines = head_str.split("\r\n");
    let request_line = lines
        .next()
        .ok_or_else(|| "empty proxy request".to_string())?;
    let mut parts = request_line.split_whitespace();
    let method = parts
        .next()
        .ok_or_else(|| "missing HTTP method".to_string())?;
    let uri_str = parts
        .next()
        .ok_or_else(|| "missing HTTP request target".to_string())?;
    let version = parts
        .next()
        .ok_or_else(|| "missing HTTP version".to_string())?;
    if parts.next().is_some() || !version.starts_with("HTTP/1.") {
        return Err("unsupported HTTP request line".into());
    }

    if method.eq_ignore_ascii_case("CONNECT") {
        let target = validate_authority_target(uri_str)?;
        return Ok(ParsedProxyRequest::Connect { target, remainder });
    }

    // Plain-HTTP forward proxy request (absolute-form URI: `http://host[:port]/path`).
    let url = reqwest::Url::parse(uri_str)
        .map_err(|_| "plain proxy request requires an absolute http:// URI".to_string())?;
    if url.scheme() != "http" {
        return Err("unsupported proxy request scheme".into());
    }
    let host = url
        .host_str()
        .ok_or_else(|| "proxy request URI missing host".to_string())?;
    let port = url.port().unwrap_or(80);
    let target = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    };
    let path_and_query = match url.query() {
        Some(q) => format!("{}?{q}", url.path()),
        None => url.path().to_owned(),
    };

    let mut rewritten = String::with_capacity(head_str.len() + 32);
    rewritten.push_str(method);
    rewritten.push(' ');
    rewritten.push_str(&path_and_query);
    rewritten.push(' ');
    rewritten.push_str(version);
    rewritten.push_str("\r\n");

    let mut has_host = false;
    for line in lines {
        if line.is_empty() {
            break;
        }
        let Some((name, _)) = line.split_once(':') else {
            continue;
        };
        let lower = name.trim().to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "proxy-connection" | "connection" | "proxy-authorization"
        ) {
            continue;
        }
        if lower == "host" {
            has_host = true;
        }
        rewritten.push_str(line);
        rewritten.push_str("\r\n");
    }
    if !has_host {
        if port == 80 {
            rewritten.push_str(&format!("Host: {host}\r\n"));
        } else {
            rewritten.push_str(&format!("Host: {target}\r\n"));
        }
    }
    rewritten.push_str("Connection: close\r\n\r\n");

    Ok(ParsedProxyRequest::PlainHttp {
        target,
        rewritten_head: rewritten.into_bytes(),
        remainder,
    })
}

async fn dial_cat_tunnel(
    cfg: &BridgeConfig,
    target: &str,
) -> Result<WebSocketStream<MaybeTlsStream<TcpStream>>, TunnelDialError> {
    let ws_url = build_tunnel_ws_url(
        &cfg.gateway_url,
        target,
        cfg.account_slot.as_deref(),
        cfg.region.as_deref(),
    )
    .map_err(TunnelDialError::BadGateway)?;

    let mut request = ws_url
        .as_str()
        .into_client_request()
        .map_err(|e| TunnelDialError::BadGateway(format!("invalid tunnel WS request: {e}")))?;
    let auth_header = HeaderValue::from_str(&format!("Bearer {}", cfg.token))
        .map_err(|_| TunnelDialError::Unauthorized)?;
    request.headers_mut().insert("authorization", auth_header);
    request
        .headers_mut()
        .insert("user-agent", HeaderValue::from_static(MODELCAT_USER_AGENT));

    // Direct TCP/TLS dial via tokio-tungstenite: never reads HTTP_PROXY/HTTPS_PROXY
    // and never recursively proxies through this local bridge.
    let connect_result = tokio::time::timeout(CAT_CONNECT_TIMEOUT, connect_async(request)).await;
    match connect_result {
        Ok(Ok((ws, _resp))) => Ok(ws),
        Ok(Err(WsError::Http(resp))) => match resp.status() {
            StatusCode::UNAUTHORIZED => Err(TunnelDialError::Unauthorized),
            StatusCode::FORBIDDEN => Err(TunnelDialError::Forbidden),
            StatusCode::SERVICE_UNAVAILABLE => Err(TunnelDialError::RegionUnavailable),
            status => Err(TunnelDialError::BadGateway(format!(
                "CAT relay rejected tunnel with HTTP {}",
                status.as_u16()
            ))),
        },
        Ok(Err(err)) => Err(TunnelDialError::BadGateway(format!(
            "CAT relay connection failed: {err}"
        ))),
        Err(_) => Err(TunnelDialError::BadGateway(
            "CAT relay connection timed out".into(),
        )),
    }
}

async fn write_dial_error(stream: &mut TcpStream, err: TunnelDialError) {
    match err {
        TunnelDialError::Unauthorized => {
            let _ = write_http_error(
                stream,
                403,
                "Forbidden",
                "unauthorized",
                "CAT relay authentication failed (401)",
            )
            .await;
        }
        TunnelDialError::Forbidden => {
            let _ = write_http_error(
                stream,
                403,
                "Forbidden",
                "forbidden",
                "CAT relay rejected target domain or port (403)",
            )
            .await;
        }
        TunnelDialError::RegionUnavailable => {
            let _ = write_http_error(
                stream,
                503,
                "Service Unavailable",
                "region_unavailable",
                "CAT relay requested egress region is unavailable (503)",
            )
            .await;
        }
        TunnelDialError::BadGateway(detail) => {
            let _ =
                write_http_error(stream, 502, "Bad Gateway", "bad_gateway", &detail).await;
        }
    }
}

async fn write_http_error(
    stream: &mut TcpStream,
    code: u16,
    reason: &str,
    error_tag: &str,
    body: &str,
) -> std::io::Result<()> {
    let resp = format!(
        "HTTP/1.1 {code} {reason}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nX-Cat-Relay-Error: {error_tag}\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(resp.as_bytes()).await?;
    stream.flush().await?;
    let _ = stream.shutdown().await;
    Ok(())
}

async fn pump_tcp_ws(
    mut tcp: TcpStream,
    ws: WebSocketStream<MaybeTlsStream<TcpStream>>,
    initial_client_bytes: Option<Vec<u8>>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let (mut ws_sink, mut ws_stream) = ws.split();
    if let Some(initial) = initial_client_bytes {
        if !initial.is_empty() && ws_sink.send(Message::Binary(initial)).await.is_err() {
            let _ = tcp.shutdown().await;
            return;
        }
    }

    let (mut tcp_read, mut tcp_write) = tcp.split();
    let mut buf = vec![0u8; 32 * 1024];
    let mut tcp_eof = false;
    let drain_sleep = tokio::time::sleep(Duration::from_secs(3600));
    tokio::pin!(drain_sleep);

    loop {
        tokio::select! {
            changed = shutdown_rx.changed() => {
                if changed.is_err() || *shutdown_rx.borrow() {
                    let _ = ws_sink.send(Message::Close(None)).await;
                    let _ = tcp_write.shutdown().await;
                    break;
                }
            }
            _ = &mut drain_sleep, if tcp_eof => {
                let _ = ws_sink.send(Message::Close(None)).await;
                let _ = tcp_write.shutdown().await;
                break;
            }
            read_res = tcp_read.read(&mut buf), if !tcp_eof => {
                match read_res {
                    Ok(0) => {
                        tcp_eof = true;
                        drain_sleep.as_mut().reset(tokio::time::Instant::now() + HALF_CLOSE_DRAIN_TIMEOUT);
                    }
                    Ok(n) => {
                        if ws_sink.send(Message::Binary(buf[..n].to_vec())).await.is_err() {
                            let _ = tcp_write.shutdown().await;
                            break;
                        }
                    }
                    Err(_) => {
                        let _ = ws_sink.send(Message::Close(None)).await;
                        let _ = tcp_write.shutdown().await;
                        break;
                    }
                }
            }
            ws_msg = ws_stream.next() => {
                match ws_msg {
                    Some(Ok(Message::Binary(data))) => {
                        if !data.is_empty() && tcp_write.write_all(&data).await.is_err() {
                            let _ = ws_sink.send(Message::Close(None)).await;
                            break;
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        if ws_sink.send(Message::Pong(payload)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Pong(_))) | Some(Ok(Message::Frame(_))) => {}
                    Some(Ok(Message::Text(_))) => {}
                    Some(Ok(Message::Close(_))) | None => {
                        let _ = tcp_write.shutdown().await;
                        break;
                    }
                    Some(Err(_)) => {
                        let _ = tcp_write.shutdown().await;
                        break;
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap as StdHashMap;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio_tungstenite::tungstenite::handshake::server::{
        ErrorResponse, Request as WsRequest, Response as WsResponse,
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

    #[derive(Clone)]
    struct MockCatState {
        expected_token: String,
        target_map: Arc<StdHashMap<String, SocketAddr>>,
        blocked_targets: Arc<Vec<String>>,
        unavailable_regions: Arc<Vec<String>>,
        recorded_queries: Arc<Mutex<Vec<(String, Option<String>, Option<String>)>>>,
        tunnel_hits: Arc<AtomicUsize>,
    }

    async fn spawn_mock_cat_gateway(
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

    async fn spawn_echo_target() -> (SocketAddr, Arc<AtomicUsize>, tokio::task::JoinHandle<()>) {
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

    async fn spawn_http_target(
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

    #[cfg(unix)]
    #[tokio::test]
    async fn ensure_proxy_integrates_egress_profile_anytls_wss_fallback_and_strict_503_fail_closed() {
        use axum::{http::HeaderMap, routing::get, Router};
        use std::os::unix::fs::PermissionsExt;

        let _lock = crate::codex_catalog::HOME_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let _restore = EnvRestore::capture(&["MODELCAT_SINGBOX_BIN", "MODELCAT_DISABLE_ANYTLS"]);
        std::env::remove_var("MODELCAT_DISABLE_ANYTLS");

        let tmp = std::env::temp_dir().join(format!("mc-cat-sb-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let mock_bin = tmp.join("mock-sing-box");
        let script = r#"#!/usr/bin/env python3
import json, socket, sys, time
cfg_path = sys.argv[sys.argv.index("-c") + 1]
with open(cfg_path, "r") as f:
    cfg = json.load(f)
port = cfg["inbounds"][0]["listen_port"]
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", port))
s.listen(8)
while True:
    try:
        conn, _ = s.accept()
        conn.close()
    except Exception:
        time.sleep(0.05)
"#;
        std::fs::write(&mock_bin, script).unwrap();
        std::fs::set_permissions(&mock_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::env::set_var("MODELCAT_SINGBOX_BIN", &mock_bin);

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let app = Router::new().route(
                "/market/api/egress/profile",
                get(|headers: HeaderMap| async move {
                    match headers.get("authorization").and_then(|v| v.to_str().ok()) {
                        Some("Bearer sk-anytls") => (
                            axum::http::StatusCode::OK,
                            r#"{"mode":"anytls","seat_id":"es_1","node_id":"en_1","region":"kr","ip_type":"isp","tier":"dedicated","node_status":"online","anytls":{"server":"kr.example.net","server_port":8443,"sni":"kr.example.net","username":"seat_1","password":"secret-pw","insecure":false},"rules":{"ai_processes":["Claude"],"ai_domains":["claude.ai"]},"fallback_wss_relay":true}"#,
                        ),
                        Some("Bearer sk-wss") => (
                            axum::http::StatusCode::OK,
                            r#"{"mode":"wss_relay","fallback_wss_relay":true}"#,
                        ),
                        Some("Bearer sk-offline") => (
                            axum::http::StatusCode::SERVICE_UNAVAILABLE,
                            r#"{"error":{"code":"egress_node_unavailable","message":"node offline"}}"#,
                        ),
                        _ => (
                            axum::http::StatusCode::UNAUTHORIZED,
                            r#"{"error":{"code":"unauthorized","message":"bad key"}}"#,
                        ),
                    }
                }),
            );
            axum::serve(listener, app).await.unwrap();
        });

        let sb = Arc::new(crate::singbox_engine::SingBoxManager::with_runtime_dir(
            tmp.join("sb-runtime"),
        ));
        let manager = CatRelayManager::with_singbox(Arc::clone(&sb));
        let base = format!("http://{addr}");

        // 1) 503 egress_node_unavailable -> STRICT FAIL-CLOSED (0 bridges, 0 sing-box)
        let err_503 = manager
            .ensure_proxy(&base, "sk-offline", Some("kr"), None)
            .await
            .expect_err("503 must fail closed");
        assert!(err_503.contains("egress_node_unavailable"), "got: {err_503}");
        assert_eq!(manager.active_bridge_count(), 0);
        assert_eq!(sb.active_count(), 0);

        // 2) 200 anytls -> spawns sing-box LocalProxy and caches it
        let p1 = manager
            .ensure_proxy(&base, "sk-anytls", Some("kr"), None)
            .await
            .expect("anytls should start mock sing-box");
        assert!(p1.starts_with("http://127.0.0.1:"));
        assert_eq!(sb.active_count(), 1);
        assert_eq!(manager.active_bridge_count(), 1);
        let p2 = manager
            .ensure_proxy(&base, "sk-anytls", Some("kr"), None)
            .await
            .expect("cached anytls proxy");
        assert_eq!(p1, p2);

        // 3) 200 wss_relay -> seamlessly starts WSS relay bridge
        let wss = manager
            .ensure_proxy(&base, "sk-wss", Some("kr"), None)
            .await
            .expect("wss fallback should start bridge");
        assert!(wss.starts_with("http://127.0.0.1:"));
        assert_ne!(wss, p1);
        assert_eq!(manager.active_bridge_count(), 2);

        // Shutdown cleans up both WSS bridge and sing-box subprocess + config files
        manager.shutdown();
        assert_eq!(manager.active_bridge_count(), 0);
        assert_eq!(sb.active_count(), 0);

        server.abort();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn profile_cache_ttl_revalidates_rotates_revokes_and_fails_closed_stopping_old_child() {
        use axum::{routing::get, Router};
        use std::os::unix::fs::PermissionsExt;

        let _lock = crate::codex_catalog::HOME_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let _restore = EnvRestore::capture(&["MODELCAT_SINGBOX_BIN", "MODELCAT_DISABLE_ANYTLS"]);
        std::env::remove_var("MODELCAT_DISABLE_ANYTLS");

        let tmp = std::env::temp_dir().join(format!("mc-cat-ttl-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let mock_bin = tmp.join("mock-sing-box");
        let script = r#"#!/usr/bin/env python3
import json, signal, socket, sys, time
signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
cfg_path = sys.argv[sys.argv.index("-c") + 1]
with open(cfg_path, "r") as f:
    cfg = json.load(f)
port = cfg["inbounds"][0]["listen_port"]
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", port))
s.listen(8)
while True:
    try:
        conn, _ = s.accept()
        conn.close()
    except Exception:
        time.sleep(0.05)
"#;
        std::fs::write(&mock_bin, script).unwrap();
        std::fs::set_permissions(&mock_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::env::set_var("MODELCAT_SINGBOX_BIN", &mock_bin);

        // Dynamic mock response controlled by test stages:
        // 0 = seat A, 1 = seat B (rotated), 2 = 503 offline, 3 = seat C, 4 = wss_relay revoked
        let stage = Arc::new(AtomicUsize::new(0));
        let hits = Arc::new(AtomicUsize::new(0));
        let stage_srv = Arc::clone(&stage);
        let hits_srv = Arc::clone(&hits);

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let app = Router::new().route(
                "/market/api/egress/profile",
                get(move || {
                    let stage_srv = Arc::clone(&stage_srv);
                    let hits_srv = Arc::clone(&hits_srv);
                    async move {
                        hits_srv.fetch_add(1, Ordering::SeqCst);
                        match stage_srv.load(Ordering::SeqCst) {
                            0 => (
                                axum::http::StatusCode::OK,
                                r#"{"mode":"anytls","seat_id":"es_a","node_id":"en_1","region":"kr","ip_type":"isp","tier":"dedicated","node_status":"online","anytls":{"server":"a.example.net","server_port":8443,"sni":"a.example.net","username":"u1","password":"pw-a","insecure":false},"rules":{"ai_processes":["Claude"],"ai_domains":["claude.ai"]},"fallback_wss_relay":true}"#,
                            ),
                            1 => (
                                axum::http::StatusCode::OK,
                                r#"{"mode":"anytls","seat_id":"es_b","node_id":"en_2","region":"kr","ip_type":"isp","tier":"dedicated","node_status":"online","anytls":{"server":"b.example.net","server_port":8443,"sni":"b.example.net","username":"u2","password":"pw-b","insecure":false},"rules":{"ai_processes":["Claude"],"ai_domains":["claude.ai"]},"fallback_wss_relay":true}"#,
                            ),
                            2 => (
                                axum::http::StatusCode::SERVICE_UNAVAILABLE,
                                r#"{"error":{"code":"egress_node_unavailable","message":"node offline"}}"#,
                            ),
                            3 => (
                                axum::http::StatusCode::OK,
                                r#"{"mode":"anytls","seat_id":"es_c","node_id":"en_3","region":"kr","ip_type":"isp","tier":"dedicated","node_status":"online","anytls":{"server":"c.example.net","server_port":8443,"sni":"c.example.net","username":"u3","password":"pw-c","insecure":false},"rules":{"ai_processes":["Claude"],"ai_domains":["claude.ai"]},"fallback_wss_relay":true}"#,
                            ),
                            _ => (
                                axum::http::StatusCode::OK,
                                r#"{"mode":"wss_relay","fallback_wss_relay":true}"#,
                            ),
                        }
                    }
                }),
            );
            axum::serve(listener, app).await.unwrap();
        });

        let sb = Arc::new(crate::singbox_engine::SingBoxManager::with_runtime_dir(
            tmp.join("sb-runtime"),
        ));
        let ttl = Duration::from_millis(80);
        let manager = CatRelayManager::with_singbox_and_ttl(Arc::clone(&sb), ttl);
        let base = format!("http://{addr}");

        // 1) Initial fetch -> spawns seat A sing-box.
        let p_a1 = manager
            .ensure_proxy(&base, "sk-ttl", Some("kr"), None)
            .await
            .expect("seat A");
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        assert_eq!(sb.active_count(), 1);

        // Within TTL -> cached with zero extra profile queries.
        let p_a2 = manager
            .ensure_proxy(&base, "sk-ttl", Some("kr"), None)
            .await
            .expect("cached seat A");
        assert_eq!(p_a1, p_a2);
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        // 2) After TTL with unchanged seat -> revalidates and reuses live sing-box seamlessly.
        tokio::time::sleep(ttl + Duration::from_millis(25)).await;
        let p_a3 = manager
            .ensure_proxy(&base, "sk-ttl", Some("kr"), None)
            .await
            .expect("revalidated seat A");
        assert_eq!(p_a3, p_a1);
        assert_eq!(hits.load(Ordering::SeqCst), 2);
        assert_eq!(sb.active_count(), 1);

        // 3) Seat rotation after TTL -> spawns seat B and stops superseded seat A.
        stage.store(1, Ordering::SeqCst);
        tokio::time::sleep(ttl + Duration::from_millis(25)).await;
        let p_b = manager
            .ensure_proxy(&base, "sk-ttl", Some("kr"), None)
            .await
            .expect("rotated seat B");
        assert_ne!(p_b, p_a1);
        assert_eq!(sb.active_count(), 1);
        assert!(!sb.is_proxy_url_alive(&p_a1), "old seat A child must be stopped");
        assert!(sb.is_proxy_url_alive(&p_b));

        // 4) 503 after TTL -> stops old seat B immediately and fails closed!
        stage.store(2, Ordering::SeqCst);
        tokio::time::sleep(ttl + Duration::from_millis(25)).await;
        let err = manager
            .ensure_proxy(&base, "sk-ttl", Some("kr"), None)
            .await
            .expect_err("503 after TTL must fail closed");
        assert!(err.contains("egress_node_unavailable"), "got: {err}");
        assert_eq!(sb.active_count(), 0, "old sing-box must stop on 503");
        assert_eq!(manager.active_bridge_count(), 0);

        // 5) Seat C -> revoked to wss_relay after TTL -> stops sing-box and switches to WSS bridge.
        stage.store(3, Ordering::SeqCst);
        let p_c = manager
            .ensure_proxy(&base, "sk-ttl", Some("kr"), None)
            .await
            .expect("seat C");
        assert_eq!(sb.active_count(), 1);

        stage.store(4, Ordering::SeqCst);
        tokio::time::sleep(ttl + Duration::from_millis(25)).await;
        let p_wss = manager
            .ensure_proxy(&base, "sk-ttl", Some("kr"), None)
            .await
            .expect("revoked to wss_relay");
        assert_ne!(p_wss, p_c);
        assert_eq!(sb.active_count(), 0, "revoked seat child must stop");
        assert_eq!(manager.active_bridge_count(), 1);

        // 6) Cached WSS fallback also revalidates after TTL and fails closed on 503.
        stage.store(2, Ordering::SeqCst);
        tokio::time::sleep(ttl + Duration::from_millis(25)).await;
        let err_wss = manager
            .ensure_proxy(&base, "sk-ttl", Some("kr"), None)
            .await
            .expect_err("503 after WSS TTL must fail closed");
        assert!(err_wss.contains("egress_node_unavailable"), "got: {err_wss}");
        assert_eq!(manager.active_bridge_count(), 0);

        manager.shutdown();
        server.abort();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn seat_forbidden_403_fails_closed_evicts_singbox_and_preserves_exact_chinese_message() {
        use axum::{extract::Query, routing::get, Router};
        use std::os::unix::fs::PermissionsExt;

        let _lock = crate::codex_catalog::HOME_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let _restore = EnvRestore::capture(&["MODELCAT_SINGBOX_BIN", "MODELCAT_DISABLE_ANYTLS"]);
        std::env::remove_var("MODELCAT_DISABLE_ANYTLS");

        let tmp = std::env::temp_dir().join(format!("mc-cat-403-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let mock_bin = tmp.join("mock-sing-box");
        let script = r#"#!/usr/bin/env python3
import json, signal, socket, sys, time
signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
cfg_path = sys.argv[sys.argv.index("-c") + 1]
with open(cfg_path, "r") as f:
    cfg = json.load(f)
port = cfg["inbounds"][0]["listen_port"]
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", port))
s.listen(8)
while True:
    try:
        conn, _ = s.accept()
        conn.close()
    except Exception:
        time.sleep(0.05)
"#;
        std::fs::write(&mock_bin, script).unwrap();
        std::fs::set_permissions(&mock_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::env::set_var("MODELCAT_SINGBOX_BIN", &mock_bin);

        // 0 = active anytls seat, 1 = 403 quota exhausted, 2 = 401 unauthorized
        let stage = Arc::new(AtomicUsize::new(0));
        let seen_seat_ids: Arc<Mutex<Vec<Option<String>>>> = Arc::new(Mutex::new(Vec::new()));
        let stage_srv = Arc::clone(&stage);
        let seen_srv = Arc::clone(&seen_seat_ids);

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let app = Router::new().route(
                "/market/api/egress/profile",
                get(move |Query(params): Query<StdHashMap<String, String>>| {
                    let stage_srv = Arc::clone(&stage_srv);
                    let seen_srv = Arc::clone(&seen_srv);
                    async move {
                        seen_srv
                            .lock()
                            .unwrap()
                            .push(params.get("seat_id").cloned());
                        match stage_srv.load(Ordering::SeqCst) {
                            0 => (
                                axum::http::StatusCode::OK,
                                r#"{"mode":"anytls","seat_id":"es_paid_1","node_id":"en_1","region":"kr","ip_type":"isp","tier":"shared","node_status":"online","quota_bytes":107374182400,"used_bytes":1073741824,"bandwidth_mbps":100,"expires_at":"2027-01-08T00:00:00Z","anytls":{"server":"kr.example.net","server_port":8443,"sni":"kr.example.net","username":"u1","password":"pw-1","insecure":false},"rules":{"ai_processes":["Claude"],"ai_domains":["claude.ai"]},"fallback_wss_relay":true}"#,
                            ),
                            1 => (
                                axum::http::StatusCode::FORBIDDEN,
                                r#"{"error":"流量已用尽，请购买加油包或等待续期","code":"suspended_quota"}"#,
                            ),
                            _ => (
                                axum::http::StatusCode::UNAUTHORIZED,
                                r#"{"error":{"code":"unauthorized","message":"invalid api key"}}"#,
                            ),
                        }
                    }
                }),
            );
            axum::serve(listener, app).await.unwrap();
        });

        let sb = Arc::new(crate::singbox_engine::SingBoxManager::with_runtime_dir(
            tmp.join("sb-runtime"),
        ));
        let manager = CatRelayManager::with_singbox(Arc::clone(&sb));
        let base = format!("http://{addr}");

        // 1) Warm live anytls seat
        let proxy = manager
            .ensure_proxy(&base, "sk-seat-test", Some("kr"), None)
            .await
            .expect("initial anytls seat");
        assert!(sb.is_proxy_url_alive(&proxy));
        assert_eq!(sb.active_count(), 1);
        assert_eq!(manager.active_bridge_count(), 1);

        // 2) Switch to 403 seat-policy rejection -> strict fail-closed eviction, exact Chinese msg preserved!
        stage.store(1, Ordering::SeqCst);
        let err_403 = manager
            .ensure_proxy_with_node_fresh(&base, "sk-seat-test", Some("kr"), None, None)
            .await
            .expect_err("403 must fail closed");
        assert_eq!(err_403, "流量已用尽，请购买加油包或等待续期");
        assert!(!err_403.contains("鉴权失败"));
        assert_eq!(
            sanitize_egress_user_error(&err_403),
            "流量已用尽，请购买加油包或等待续期"
        );
        assert_eq!(sb.active_count(), 0, "sing-box must stop immediately on 403");
        assert_eq!(
            manager.active_bridge_count(),
            0,
            "must never fall back to wss_relay on 403"
        );

        // 3) Detailed API with explicit seat_id preserves structured code & forwards ?seat_id=
        let detailed_403 = manager
            .ensure_proxy_with_node_and_seat_fresh_detailed(
                &base,
                "sk-seat-test",
                Some("kr"),
                Some("es_paid_1"),
                None,
                None,
            )
            .await
            .expect_err("detailed 403 must return SeatForbidden");
        assert_eq!(
            detailed_403,
            EnsureProxyError::SeatForbidden {
                code: Some("suspended_quota".into()),
                message: "流量已用尽，请购买加油包或等待续期".into(),
            }
        );
        assert_eq!(
            seen_seat_ids.lock().unwrap().last().cloned().flatten().as_deref(),
            Some("es_paid_1")
        );

        // 4) 401 remains AuthFailed (distinct from 403 SeatForbidden)
        stage.store(2, Ordering::SeqCst);
        let err_401 = manager
            .ensure_proxy_with_node_fresh(&base, "sk-seat-test", Some("kr"), None, None)
            .await
            .expect_err("401 must fail closed");
        assert!(
            err_401.contains("CAT 出口配置鉴权失败（HTTP 401）"),
            "401 should still report auth failure, got: {err_401}"
        );
        let detailed_401 = manager
            .ensure_proxy_with_node_and_seat_fresh_detailed(
                &base,
                "sk-seat-test",
                Some("kr"),
                None,
                None,
                None,
            )
            .await
            .expect_err("detailed 401 must return AuthFailed");
        assert!(matches!(
            detailed_401,
            EnsureProxyError::AuthFailed { status: 401, .. }
        ));

        manager.shutdown();
        server.abort();
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
