use super::types::TerminalProxyStatus;

/// Strictly validate that a request targets loopback and is not forwarded from a remote proxy.
pub fn is_loopback_request_headers(headers: &axum::http::HeaderMap) -> bool {
    if headers.contains_key("x-forwarded-for") || headers.contains_key("forwarded") {
        return false;
    }
    let mut host_vals = headers.get_all("host").iter();
    let Some(host_val) = host_vals.next() else {
        return false;
    };
    if host_vals.next().is_some() {
        return false;
    }
    let Ok(raw_host) = host_val.to_str() else {
        return false;
    };
    let trimmed = raw_host.trim();
    if trimmed.is_empty() {
        return false;
    }
    let Ok(url) = reqwest::Url::parse(&format!("http://{trimmed}/")) else {
        return false;
    };
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    if !matches!(url.path(), "" | "/") || url.query().is_some() || url.fragment().is_some() {
        return false;
    }
    matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
}

/// Strictly validate `Origin` header for terminal WebSocket upgrades to prevent
/// cross-origin WebSocket hijacking (CSWSH).
///
/// Only allows:
/// - `http://127.0.0.1[:port]`, `http://localhost[:port]`, `http://[::1][:port]`
///   (and if `host` header is provided, requires `origin_host:port == host`)
/// - `tauri://localhost`, `http://tauri.localhost`, `https://tauri.localhost`
pub fn is_allowed_terminal_ws_origin(origin: &str, host: Option<&str>) -> bool {
    let trimmed = origin.trim();
    if trimmed.is_empty() {
        return false;
    }
    let Ok(url) = reqwest::Url::parse(trimmed) else {
        return false;
    };
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    if !matches!(url.path(), "" | "/") || url.query().is_some() || url.fragment().is_some() {
        return false;
    }
    let scheme = url.scheme();
    let Some(origin_host) = url.host_str() else {
        return false;
    };

    // Tauri desktop WebView origins.
    if scheme == "tauri" && origin_host == "localhost" && url.port().is_none() {
        return true;
    }
    if matches!(scheme, "http" | "https") && origin_host == "tauri.localhost" && url.port().is_none()
    {
        return true;
    }

    // Strict loopback HTTP origins.
    if scheme == "http" && matches!(origin_host, "127.0.0.1" | "localhost" | "[::1]") {
        if let Some(h) = host.map(str::trim).filter(|s| !s.is_empty()) {
            let origin_authority = match url.port() {
                Some(p) => format!("{origin_host}:{p}"),
                None => format!("{origin_host}:80"),
            };
            let host_normalized = if h.contains(':') && !(h.starts_with('[') && h.ends_with(']')) {
                h.to_owned()
            } else {
                format!("{h}:80")
            };
            return origin_authority == host_normalized;
        }
        return true;
    }

    false
}

/// Build user-facing proxy status JSON payload from the current active local proxy.
pub fn build_proxy_status(active: Option<crate::cat_relay::ActiveLocalProxy>) -> TerminalProxyStatus {
    match active {
        Some(proxy) => {
            let is_dedicated = proxy
                .tier
                .as_deref()
                .is_some_and(|t| t.eq_ignore_ascii_case("dedicated"));
            let region_text = proxy
                .region
                .as_deref()
                .map(crate::cat_relay::region_label)
                .unwrap_or_else(|| "默认区域".to_owned());
            let note = if is_dedicated {
                format!(
                    "本地固定出口代理已就绪（{region_text}，独享专属固定 IP，仅 AI 与研发白名单域名走出口，其余直连）"
                )
            } else {
                format!(
                    "本地固定出口代理已就绪（{region_text}，仅 AI 与研发白名单域名走出口，其余直连）"
                )
            };
            TerminalProxyStatus {
                available: true,
                running: true,
                starting: false,
                proxy_url: Some(proxy.proxy_url),
                region: proxy.region,
                tier: proxy.tier,
                egress_reason: None,
                note,
            }
        }
        None => TerminalProxyStatus {
            available: false,
            running: false,
            starting: false,
            proxy_url: None,
            region: None,
            tier: None,
            egress_reason: None,
            note: "当前未配置可用的固定出口 IP；请先在左侧「固定出口」配置后开启。".to_owned(),
        },
    }
}

pub(super) fn constant_time_eq_32(a: &[u8; 32], b: &[u8; 32]) -> bool {
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

