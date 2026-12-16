use serde::{Deserialize, Serialize};

use super::{CAT_REGIONS_CONNECT_TIMEOUT, CAT_REGIONS_TIMEOUT, CAT_RELAY_KEY_PREFIX, MODELCAT_USER_AGENT};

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
