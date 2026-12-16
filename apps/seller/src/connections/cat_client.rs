use super::cat_catalog::parse_buyer_models_value;
use super::types::{CatModel, MAX_CATALOG_BYTES};
use anyhow::{anyhow, Result};
use axum::http::header;
use futures_util::StreamExt;
use reqwest::{Client, StatusCode, Url};
use serde_json::Value;
use std::time::Duration;

pub(crate) fn cat_platform_key_ref(conn_id: &str) -> String {
    format!("cat_platform_key.{conn_id}")
}

pub(crate) fn encode_path_segment(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.as_bytes() {
        let unreserved = byte.is_ascii_alphanumeric()
            || matches!(byte, b'-' | b'.' | b'_' | b'~');
        if unreserved {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

/// Encode a CAT Gemini invoke_model for `/v1beta/models/<encoded>:<method>`,
/// keeping the `my/` private-self namespace prefix literal while percent-encoding
/// only the canonical model segment.
pub(crate) fn encode_cat_gemini_model_path(invoke_model: &str) -> String {
    if let Some(rest) = invoke_model.strip_prefix("my/") {
        format!("my/{}", encode_path_segment(rest))
    } else {
        encode_path_segment(invoke_model)
    }
}

pub(crate) fn normalize_cat_wire(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "responses" => "responses",
        "chat_completions" | "chat" | "openai" => "chat_completions",
        "messages" | "claude" | "anthropic" => "messages",
        "gemini" | "gemini_api_key" | "antigravity" => "gemini",
        _ => "chat_completions",
    }
}

pub(crate) fn cat_platform_client(origin: &str, streaming: bool) -> Result<Client> {
    let parsed = Url::parse(origin.trim()).map_err(|_| anyhow!("CAT 网关地址无效"))?;
    let loopback = matches!(
        parsed.host_str(),
        Some("127.0.0.1" | "localhost" | "[::1]")
    );
    let mut builder = Client::builder()
        .https_only(!loopback)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(6));
    if !streaming {
        builder = builder.timeout(Duration::from_secs(120));
    }
    Ok(builder.build()?)
}

pub(super) fn is_ipv6_literal_host(parsed: &Url) -> bool {
    parsed
        .host_str()
        .is_some_and(|h| h.starts_with('[') && h.ends_with(']'))
}

pub(crate) fn cat_platform_client_ipv4(origin: &str, streaming: bool) -> Result<Option<Client>> {
    let parsed = Url::parse(origin.trim()).map_err(|_| anyhow!("CAT 网关地址无效"))?;
    if is_ipv6_literal_host(&parsed) {
        return Ok(None);
    }
    let loopback = matches!(
        parsed.host_str(),
        Some("127.0.0.1" | "localhost" | "[::1]")
    );
    let mut builder = Client::builder()
        .https_only(!loopback)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .local_address(Some(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED)))
        .connect_timeout(Duration::from_secs(6));
    if !streaming {
        builder = builder.timeout(Duration::from_secs(120));
    }
    Ok(Some(builder.build()?))
}

pub(super) const CAT_PRECONNECT_RETRY_BACKOFFS: [Duration; 2] = [
    Duration::from_millis(400),
    Duration::from_millis(1000),
];

pub(super) fn is_safe_cat_preconnect_error(err: &reqwest::Error, streaming: bool, elapsed: Duration) -> bool {
    if err.is_connect() {
        return true;
    }
    // Only treat pre-connect / connect-stage timeouts as retryable; strictly NEVER retry
    // post-connect non-streaming read timeouts (120s) to avoid duplicate upstream billing.
    err.is_timeout() && (streaming || elapsed < Duration::from_secs(12))
}

pub(super) async fn send_cat_platform_request_with_ipv4_fallback(
    primary: &Client,
    ipv4_fallback: Option<&Client>,
    streaming: bool,
    build: impl Fn(&Client) -> reqwest::RequestBuilder,
) -> std::result::Result<reqwest::Response, reqwest::Error> {
    let mut attempt: usize = 0;
    loop {
        let client = if attempt == 0 {
            primary
        } else {
            ipv4_fallback.unwrap_or(primary)
        };
        let started = std::time::Instant::now();
        match build(client).send().await {
            Ok(resp) => return Ok(resp),
            Err(err) => {
                let elapsed = started.elapsed();
                if attempt < CAT_PRECONNECT_RETRY_BACKOFFS.len()
                    && is_safe_cat_preconnect_error(&err, streaming, elapsed)
                {
                    let backoff = CAT_PRECONNECT_RETRY_BACKOFFS[attempt];
                    attempt += 1;
                    tracing::warn!(
                        error = %err,
                        attempt,
                        backoff_ms = backoff.as_millis() as u64,
                        using_ipv4 = ipv4_fallback.is_some(),
                        is_connect = err.is_connect(),
                        is_timeout = err.is_timeout(),
                        "CAT platform request failed before connect; retrying"
                    );
                    tokio::time::sleep(backoff).await;
                    continue;
                }
                return Err(err);
            }
        }
    }
}

pub(crate) fn cat_platform_summary_client(origin: &str) -> Result<Client> {
    let parsed = Url::parse(origin.trim()).map_err(|_| anyhow!("CAT 网关地址无效"))?;
    let loopback = matches!(
        parsed.host_str(),
        Some("127.0.0.1" | "localhost" | "[::1]")
    );
    Ok(Client::builder()
        .https_only(!loopback)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(8))
        .build()?)
}

pub(crate) fn cat_platform_summary_client_ipv4(origin: &str) -> Result<Option<Client>> {
    let parsed = Url::parse(origin.trim()).map_err(|_| anyhow!("CAT 网关地址无效"))?;
    if is_ipv6_literal_host(&parsed) {
        return Ok(None);
    }
    let loopback = matches!(
        parsed.host_str(),
        Some("127.0.0.1" | "localhost" | "[::1]")
    );
    let client = Client::builder()
        .https_only(!loopback)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .local_address(Some(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED)))
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(8))
        .build()?;
    Ok(Some(client))
}

pub(crate) fn cat_platform_quick_bind_client(origin: &str) -> Result<Client> {
    let parsed = Url::parse(origin.trim()).map_err(|_| anyhow!("CAT 网关地址无效"))?;
    let loopback = matches!(
        parsed.host_str(),
        Some("127.0.0.1" | "localhost" | "[::1]")
    );
    Ok(Client::builder()
        .https_only(!loopback)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(15))
        .build()?)
}

#[derive(Debug, Default)]
pub(crate) struct CatPlatformRemoteSummary {
    pub(crate) display_name: Option<String>,
    pub(crate) balance_ok: bool,
    pub(crate) balance_auth_failed: bool,
    pub(crate) balance_usd: Option<f64>,
    pub(crate) remaining_usd: Option<f64>,
    pub(crate) used_usd: Option<f64>,
    pub(crate) total_recharged_usd: Option<f64>,
    pub(crate) unlimited: bool,
    pub(crate) currency: String,
    pub(crate) preferences_ok: bool,
    pub(crate) allow_paid_fallback: Option<bool>,
    pub(crate) self_free_count: usize,
    pub(crate) market_paid_count: usize,
    pub(crate) models: Option<Vec<CatModel>>,
    pub(crate) error: Option<String>,
}

pub(super) async fn read_bounded_json_response(response: reqwest::Response, max_bytes: usize) -> Option<Value> {
    if !response.status().is_success() {
        return None;
    }
    let mut stream = response.bytes_stream();
    let mut data = Vec::new();
    while let Some(chunk) = stream.next().await {
        let Ok(chunk) = chunk else {
            return None;
        };
        if data.len().saturating_add(chunk.len()) > max_bytes {
            return None;
        }
        data.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&data).ok()
}

pub(super) fn parse_finite_f64(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64).filter(|n| n.is_finite())
}

pub(super) fn parse_non_empty_string(v: &Value, key: &str) -> Option<String> {
    let trimmed = v.get(key).and_then(Value::as_str)?.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

pub(super) fn parse_valid_currency(v: &Value) -> Option<String> {
    let raw = v.get("currency").and_then(Value::as_str)?.trim();
    if (1..=12).contains(&raw.len()) && raw.bytes().all(|b| b.is_ascii_uppercase()) {
        Some(raw.to_owned())
    } else {
        None
    }
}

pub(super) fn is_cat_model_row_routable(row: &Value) -> bool {
    let online = row.get("online").and_then(Value::as_bool).unwrap_or(true);
    let paused = row.get("paused").and_then(Value::as_bool).unwrap_or(false);
    row.get("available")
        .and_then(Value::as_bool)
        .map(|a| a && online && !paused)
        .unwrap_or(online && !paused)
}

pub(crate) fn parse_cat_platform_remote_summary(
    balance_json: Option<&Value>,
    models_json: Option<&Value>,
) -> CatPlatformRemoteSummary {
    let mut summary = CatPlatformRemoteSummary {
        currency: "USD".to_owned(),
        ..Default::default()
    };

    let mut balance_currency: Option<String> = None;
    if let Some(v) = balance_json.filter(|v| v.is_object()) {
        summary.display_name = parse_non_empty_string(v, "display_name");
        summary.balance_usd =
            parse_finite_f64(v, "balance_usd").or_else(|| parse_finite_f64(v, "total_available"));
        summary.remaining_usd =
            parse_finite_f64(v, "remaining").or_else(|| parse_finite_f64(v, "remaining_usd"));
        summary.used_usd = parse_finite_f64(v, "used_usd");
        summary.total_recharged_usd = parse_finite_f64(v, "total_recharged_usd");
        summary.unlimited = v
            .get("unlimited")
            .and_then(Value::as_bool)
            .or_else(|| v.get("token_unlimited").and_then(Value::as_bool))
            .unwrap_or(false);
        summary.balance_ok =
            summary.remaining_usd.is_some() || summary.balance_usd.is_some() || summary.unlimited;
        balance_currency = parse_valid_currency(v);
    }

    let mut models_currency: Option<String> = None;
    if let Some(v) = models_json.filter(|v| v.is_object()) {
        if summary.display_name.is_none() {
            summary.display_name = parse_non_empty_string(v, "display_name");
        }
        summary.allow_paid_fallback = v.get("allow_paid_fallback").and_then(Value::as_bool);
        summary.preferences_ok = summary.allow_paid_fallback.is_some();
        if v.get("self_free").is_some_and(Value::is_array)
            || v.get("market_paid").is_some_and(Value::is_array)
        {
            summary.self_free_count = v
                .get("self_free")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter(|row| is_cat_model_row_routable(row)).count())
                .unwrap_or(0);
            summary.market_paid_count = v
                .get("market_paid")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter(|row| is_cat_model_row_routable(row)).count())
                .unwrap_or(0);
        } else if let Some(rows) = v
            .get("models")
            .and_then(Value::as_array)
            .or_else(|| v.get("data").and_then(Value::as_array))
        {
            for row in rows {
                if !is_cat_model_row_routable(row) {
                    continue;
                }
                let lane = row
                    .get("lane")
                    .or_else(|| row.get("source"))
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_ascii_lowercase());
                let invoke = row
                    .get("invoke_model")
                    .or_else(|| row.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let is_self_free = matches!(
                    lane.as_deref(),
                    Some("self_free" | "private_self" | "private-self" | "self")
                ) || invoke.starts_with("my/")
                    || row.get("self_free").and_then(Value::as_bool) == Some(true)
                    || row.get("free").and_then(Value::as_bool) == Some(true);
                if is_self_free {
                    summary.self_free_count += 1;
                } else {
                    summary.market_paid_count += 1;
                }
            }
        }
        models_currency = parse_valid_currency(v);
        summary.models = parse_buyer_models_value(v).ok();
    }

    if let Some(cur) = balance_currency.or(models_currency) {
        summary.currency = cur;
    }

    summary
}

pub(super) fn is_tls_transport_error(err: &reqwest::Error) -> bool {
    let mut cur: Option<&(dyn std::error::Error + 'static)> = Some(err);
    while let Some(e) = cur {
        let lower = e.to_string().to_ascii_lowercase();
        if lower.contains("tls")
            || lower.contains("ssl")
            || lower.contains("certificate")
            || lower.contains("x509")
            || lower.contains("webpki")
            || lower.contains("handshake")
            || lower.contains("unknown issuer")
        {
            return true;
        }
        cur = e.source();
    }
    false
}

pub(super) fn classify_cat_transport_error(err: &reqwest::Error) -> String {
    if is_tls_transport_error(err) {
        "连接 CAT 网关 TLS 校验失败，请检查系统时间或网络代理".to_owned()
    } else if err.is_timeout() || err.is_connect() {
        "连接 CAT 网关超时，请检查网络或代理设置后重试".to_owned()
    } else {
        "连接 CAT 网关失败，请检查网络或代理设置后重试".to_owned()
    }
}

pub(super) fn classify_cat_http_status_error(status: StatusCode) -> String {
    match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
            "CAT API Key 无效或已停用，请检查密钥".to_owned()
        }
        StatusCode::TOO_MANY_REQUESTS => "CAT 网关请求过于频繁，请稍后重试".to_owned(),
        s if s.is_server_error() => {
            format!("CAT 网关暂时不可用（HTTP {}），请稍后重试", s.as_u16())
        }
        s => format!("CAT 网关返回异常状态（HTTP {}），请稍后重试", s.as_u16()),
    }
}

pub(super) async fn fetch_cat_json_with_retry(
    http: &Client,
    ipv4_fallback_http: Option<&Client>,
    url: &str,
    api_key: &str,
    max_bytes: usize,
) -> (Option<Value>, bool, Option<String>) {
    const MAX_ATTEMPTS: usize = 2;
    let mut use_ipv4_fallback = false;
    for attempt in 1..=MAX_ATTEMPTS {
        let client = if use_ipv4_fallback {
            ipv4_fallback_http.unwrap_or(http)
        } else {
            http
        };
        let resp = match client
            .get(url)
            .bearer_auth(api_key)
            .header(header::USER_AGENT, "ModelCat/0.2")
            .timeout(Duration::from_secs(8))
            .send()
            .await
        {
            Ok(resp) => resp,
            Err(err) => {
                if attempt < MAX_ATTEMPTS {
                    let switch_to_ipv4 =
                        (err.is_timeout() || err.is_connect()) && ipv4_fallback_http.is_some();
                    if switch_to_ipv4 {
                        use_ipv4_fallback = true;
                    }
                    tracing::warn!(
                        url = %url,
                        attempt,
                        ipv4_fallback = switch_to_ipv4,
                        error = %err,
                        "CAT summary request transport error; retrying"
                    );
                    tokio::time::sleep(Duration::from_millis(500)).await;
                    continue;
                }
                tracing::warn!(
                    url = %url,
                    attempt,
                    ipv4_fallback = use_ipv4_fallback,
                    error = %err,
                    "CAT summary request failed after retry"
                );
                return (None, false, Some(classify_cat_transport_error(&err)));
            }
        };

        let status = resp.status();
        if status.is_success() {
            let parsed = read_bounded_json_response(resp, max_bytes).await;
            if parsed.is_none() {
                tracing::warn!(
                    url = %url,
                    attempt,
                    "CAT summary response body unreadable or invalid JSON"
                );
                return (
                    None,
                    false,
                    Some("CAT 网关返回内容异常，请稍后重试".to_owned()),
                );
            }
            return (parsed, false, None);
        }

        let retryable = status == StatusCode::TOO_MANY_REQUESTS || status.is_server_error();
        let auth_failed = status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN;
        if retryable && attempt < MAX_ATTEMPTS {
            tracing::warn!(
                url = %url,
                attempt,
                status = status.as_u16(),
                "CAT summary request returned retryable HTTP status; retrying"
            );
            tokio::time::sleep(Duration::from_millis(500)).await;
            continue;
        }

        tracing::warn!(
            url = %url,
            attempt,
            status = status.as_u16(),
            retryable,
            "CAT summary request failed"
        );
        return (None, auth_failed, Some(classify_cat_http_status_error(status)));
    }
    (
        None,
        false,
        Some("连接 CAT 网关超时，请检查网络或代理设置后重试".to_owned()),
    )
}

pub(crate) async fn fetch_cat_platform_remote_summary(
    origin: &str,
    api_key: &str,
) -> Result<CatPlatformRemoteSummary> {
    let normalized_origin = crate::cat_relay::validate_gateway_url(origin)
        .map_err(anyhow::Error::msg)?;
    let http = cat_platform_summary_client(&normalized_origin)?;
    let ipv4_http = cat_platform_summary_client_ipv4(&normalized_origin)
        .ok()
        .flatten();
    let balance_url = format!("{normalized_origin}/market/api/balance");
    let models_url = format!("{normalized_origin}/market/api/buyer/models");

    let (
        (balance_json, balance_auth_failed, balance_err),
        (models_json, models_auth_failed, models_err),
    ) = tokio::join!(
        fetch_cat_json_with_retry(&http, ipv4_http.as_ref(), &balance_url, api_key, 256 * 1024),
        fetch_cat_json_with_retry(
            &http,
            ipv4_http.as_ref(),
            &models_url,
            api_key,
            MAX_CATALOG_BYTES
        ),
    );

    let mut summary = parse_cat_platform_remote_summary(
        balance_json.as_ref(),
        models_json.as_ref(),
    );
    summary.balance_auth_failed = balance_auth_failed;
    if !summary.balance_ok && !summary.preferences_ok {
        summary.error = if balance_auth_failed {
            balance_err.or(models_err)
        } else if models_auth_failed {
            models_err.or(balance_err)
        } else {
            balance_err.or(models_err)
        }
        .or_else(|| Some("CAT 网关返回内容异常，请稍后重试".to_owned()));
    }
    Ok(summary)
}

