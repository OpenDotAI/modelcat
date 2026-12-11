//! Standard Gemini API Key connection discovery and upstream URL builder.

use super::{local_service_host, Connection, MAX_CATALOG_BYTES};
use anyhow::{anyhow, ensure, Context, Result};
use axum::http::StatusCode;
use futures_util::StreamExt;
use reqwest::{Client, Url};
use serde_json::Value;
use std::time::Duration;

pub(crate) const DEFAULT_GEMINI_BASE: &str = "https://generativelanguage.googleapis.com";
const MAX_GEMINI_ERROR_BYTES: usize = 4 * 1024;
const MAX_GEMINI_ERROR_MESSAGE_CHARS: usize = 200;

fn sanitize_gemini_error_message(raw: &str, secret_key: &str) -> String {
    let mut sanitized = raw.to_owned();
    let trimmed_key = secret_key.trim();
    if !trimmed_key.is_empty() {
        sanitized = sanitized.replace(trimmed_key, "[REDACTED]");
    }
    if !secret_key.is_empty() && secret_key != trimmed_key {
        sanitized = sanitized.replace(secret_key, "[REDACTED]");
    }
    let single_line = sanitized
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let mut chars = single_line.chars();
    let head: String = chars.by_ref().take(MAX_GEMINI_ERROR_MESSAGE_CHARS).collect();
    if chars.next().is_some() {
        let mut truncated: String = head
            .chars()
            .take(MAX_GEMINI_ERROR_MESSAGE_CHARS.saturating_sub(1))
            .collect();
        truncated.push('…');
        truncated
    } else {
        head
    }
}

pub(crate) struct GeminiParsedError {
    pub(crate) message: String,
    pub(crate) is_invalid_key: bool,
}

fn parse_gemini_error(
    status: StatusCode,
    body: &[u8],
    secret_key: &str,
    with_msg_prefix: &str,
    auth_fallback: &str,
    generic_fallback: &str,
) -> GeminiParsedError {
    let bounded = &body[..body.len().min(MAX_GEMINI_ERROR_BYTES)];
    let parsed = serde_json::from_slice::<Value>(bounded).ok();
    let error_obj = parsed.as_ref().and_then(|v| v.get("error"));
    let raw_message = error_obj
        .and_then(|e| e.get("message"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let raw_message_lower = raw_message.to_ascii_lowercase();
    let has_invalid_key_reason = error_obj
        .and_then(|e| e.get("details"))
        .and_then(Value::as_array)
        .map(|details| {
            details.iter().any(|detail| {
                detail
                    .get("reason")
                    .and_then(Value::as_str)
                    .map(|reason| reason.eq_ignore_ascii_case("API_KEY_INVALID"))
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false);

    if has_invalid_key_reason || raw_message_lower.contains("api key not valid") {
        return GeminiParsedError {
            message: "Gemini API Key 无效，请检查是否复制完整或已在 Google AI Studio 启用。"
                .to_owned(),
            is_invalid_key: true,
        };
    }
    if raw_message_lower.contains("user location is not supported") {
        return GeminiParsedError {
            message: "当前网络出口地区暂不支持 Gemini API（Google 返回地域限制），请切换其他合规区域或代理。"
                .to_owned(),
            is_invalid_key: false,
        };
    }

    let safe_msg = sanitize_gemini_error_message(raw_message, secret_key);
    if !safe_msg.is_empty() {
        return GeminiParsedError {
            message: format!("{with_msg_prefix}：{safe_msg}"),
            is_invalid_key: false,
        };
    }
    if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
        return GeminiParsedError {
            message: auth_fallback.to_owned(),
            is_invalid_key: true,
        };
    }
    GeminiParsedError {
        message: generic_fallback.to_owned(),
        is_invalid_key: false,
    }
}

fn format_gemini_discover_error(status: StatusCode, body: &[u8], secret_key: &str) -> String {
    let code = status.as_u16();
    let prefix = format!("读取 Gemini 模型列表失败（HTTP {code}）");
    parse_gemini_error(
        status,
        body,
        secret_key,
        &prefix,
        "Gemini API 拒绝了该 API Key。请检查密钥是否有效及权限是否正确。",
        &prefix,
    )
    .message
}

pub(crate) fn format_gemini_probe_error(
    status: StatusCode,
    body: &[u8],
    secret_key: &str,
) -> GeminiParsedError {
    let code = status.as_u16();
    let prefix = format!("Gemini API 返回 HTTP {code}");
    let auth_fallback = format!("Gemini API 拒绝密钥（HTTP {code}）");
    parse_gemini_error(status, body, secret_key, &prefix, &auth_fallback, &prefix)
}

/// Validate and normalize a Gemini API Key base URL.
/// Empty input defaults to [`DEFAULT_GEMINI_BASE`]. Any trailing `/` or `/v1beta`
/// suffix is stripped so [`endpoint_url`] and [`discover`] always emit clean
/// `{base}/v1beta/models...` paths without duplication.
pub(crate) fn normalize_base(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(DEFAULT_GEMINI_BASE.to_owned());
    }
    let mut url =
        Url::parse(trimmed).map_err(|_| anyhow!("请输入有效的 Gemini 服务地址（含 http:// 或 https://）"))?;
    let host = url.host_str().context("请输入 Gemini 服务主机地址")?;
    let local = local_service_host(host);
    ensure!(
        url.scheme() == "https" || (url.scheme() == "http" && local),
        "公网 Gemini 服务请使用 HTTPS。本机和内网 IP 支持 HTTP。"
    );
    ensure!(
        url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none(),
        "服务地址不能包含凭据、查询参数或片段"
    );
    let stripped_path = {
        let clean_path = url.path().trim_end_matches('/');
        clean_path
            .strip_suffix("/v1beta")
            .unwrap_or(clean_path)
            .to_owned()
    };
    url.set_path(&stripped_path);
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

/// Discover available Gemini models via `GET {base}/v1beta/models` using
/// `x-goog-api-key` through the account's strict `http` client.
/// Strips leading `models/` prefix and retains models supporting `generateContent`
/// (or all models if `supportedGenerationMethods` is absent).
pub(crate) async fn discover(conn: &Connection, http: &Client) -> Result<Vec<String>> {
    let base = normalize_base(&conn.base)?;
    let url = format!("{base}/v1beta/models");
    let api_key = conn.key.trim();
    let response = http
        .get(&url)
        .header("x-goog-api-key", api_key)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .context("无法连接 Gemini API 服务，请检查网络或代理设置")?;

    let status = response.status();
    if !status.is_success() {
        let mut err_stream = response.bytes_stream();
        let mut err_body = Vec::new();
        while let Some(chunk) = err_stream.next().await {
            let Ok(chunk) = chunk else { break };
            let remaining = MAX_GEMINI_ERROR_BYTES.saturating_sub(err_body.len());
            if remaining == 0 {
                break;
            }
            err_body.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
            if err_body.len() >= MAX_GEMINI_ERROR_BYTES {
                break;
            }
        }
        return Err(anyhow!(format_gemini_discover_error(
            status,
            &err_body,
            &conn.key,
        )));
    }

    let mut stream = response.bytes_stream();
    let mut data = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| anyhow!("读取 Gemini 模型列表失败"))?;
        ensure!(
            data.len() + chunk.len() <= MAX_CATALOG_BYTES,
            "Gemini 模型列表过大"
        );
        data.extend_from_slice(&chunk);
    }

    let listing: Value =
        serde_json::from_slice(&data).map_err(|_| anyhow!("Gemini 返回的模型列表格式不受支持"))?;
    let rows = listing["models"]
        .as_array()
        .context("Gemini 模型列表缺少 models 字段")?;

    let mut models: Vec<String> = rows
        .iter()
        .filter(|row| {
            match row.get("supportedGenerationMethods").and_then(Value::as_array) {
                Some(methods) => methods
                    .iter()
                    .any(|m| m.as_str() == Some("generateContent")),
                None => true,
            }
        })
        .filter_map(|row| row["name"].as_str())
        .map(|name| name.trim().trim_start_matches("models/"))
        .filter(|id| !id.is_empty() && id.len() <= 256)
        .map(str::to_owned)
        .collect();

    models.sort_unstable();
    models.dedup();
    ensure!(!models.is_empty(), "此 Gemini API Key 未返回可用模型");
    Ok(models)
}

/// Build upstream URL `{base}/v1beta/models/{model}:{method}` (appending
/// `?alt=sse` when `stream == true`).
pub(crate) fn endpoint_url(base: &str, model: &str, method: &str, stream: bool) -> Result<Url> {
    let clean_base = if base.trim().is_empty() {
        DEFAULT_GEMINI_BASE.to_owned()
    } else {
        let trimmed = base.trim().trim_end_matches('/');
        trimmed
            .strip_suffix("/v1beta")
            .unwrap_or(trimmed)
            .trim_end_matches('/')
            .to_owned()
    };
    let clean_model = model.trim().trim_start_matches("models/");
    ensure!(
        !clean_model.is_empty()
            && !clean_model.contains('/')
            && !clean_model.contains('?')
            && !clean_model.contains('#')
            && !clean_model.contains("..")
            && !clean_model.chars().any(char::is_whitespace),
        "无效的 Gemini 模型名称"
    );
    ensure!(
        matches!(method, "generateContent" | "streamGenerateContent" | "countTokens"),
        "不支持的 Gemini 方法：{method}"
    );
    let mut url = Url::parse(&format!("{clean_base}/v1beta/models/{clean_model}:{method}"))
        .context("无法构建 Gemini 请求地址")?;
    if stream {
        url.query_pairs_mut().append_pair("alt", "sse");
    }
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connections::Protocol;
    use crate::net_policy::AccountNetworkPolicy;
    use axum::{http::HeaderMap, routing::get, Json, Router};
    use serde_json::json;

    #[test]
    fn normalize_base_and_endpoint_url_handle_defaults_and_prefixes() {
        assert_eq!(normalize_base("").unwrap(), DEFAULT_GEMINI_BASE);
        assert_eq!(
            normalize_base("https://generativelanguage.googleapis.com/v1beta/").unwrap(),
            DEFAULT_GEMINI_BASE
        );
        assert_eq!(
            normalize_base("http://127.0.0.1:8080/proxy/v1beta").unwrap(),
            "http://127.0.0.1:8080/proxy"
        );
        assert!(normalize_base("http://example.com").is_err());

        assert_eq!(
            endpoint_url("", "models/gemini-2.5-pro", "generateContent", false)
                .unwrap()
                .as_str(),
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent"
        );
        assert_eq!(
            endpoint_url(
                "https://generativelanguage.googleapis.com/v1beta/",
                "gemini-2.5-flash",
                "streamGenerateContent",
                true
            )
            .unwrap()
            .as_str(),
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse"
        );
        assert_eq!(
            endpoint_url("http://127.0.0.1:9000", "gemini-2.5-pro", "countTokens", false)
                .unwrap()
                .as_str(),
            "http://127.0.0.1:9000/v1beta/models/gemini-2.5-pro:countTokens"
        );
        assert!(endpoint_url("", "../secret", "generateContent", false).is_err());
    }

    #[tokio::test]
    async fn discover_filters_supported_generation_methods_and_strips_prefix() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let router = Router::new().route(
            "/v1beta/models",
            get(|headers: HeaderMap| async move {
                assert_eq!(headers["x-goog-api-key"], "gem-test-key");
                Json(json!({
                    "models": [
                        {"name": "models/gemini-2.5-pro", "supportedGenerationMethods": ["generateContent", "countTokens"]},
                        {"name": "models/embedding-001", "supportedGenerationMethods": ["embedContent"]},
                        {"name": "models/gemini-2.5-flash"}
                    ]
                }))
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

        let conn = Connection {
            id: "gem-1".into(),
            label: "Gemini".into(),
            base: format!("http://{addr}"),
            protocol: Protocol::GeminiApiKey,
            models: vec![],
            key: "gem-test-key".into(),
            oauth: None,
            antigravity: None,
            claude_oauth: None,
            network_policy: AccountNetworkPolicy::default(),
            enabled: true,
            private_bridge_enabled: false,
            cat_models: vec![],
            cat_key_mode: crate::connections::CatKeyMode::Global,
        };
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let models = discover(&conn, &http).await.unwrap();
        assert_eq!(models, vec!["gemini-2.5-flash", "gemini-2.5-pro"]);
        server.abort();
    }

    #[tokio::test]
    async fn discover_maps_http_400_invalid_key_region_block_and_redacts_key() {
        let secret_key = "AIzaSyTestSecretKey987654";
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let router = Router::new()
            .route(
                "/invalid-key/v1beta/models",
                get(|headers: HeaderMap| async move {
                    assert_eq!(headers["x-goog-api-key"], "AIzaSyTestSecretKey987654");
                    (
                        StatusCode::BAD_REQUEST,
                        Json(json!({
                            "error": {
                                "code": 400,
                                "message": "API key not valid. Please pass a valid API key.",
                                "status": "INVALID_ARGUMENT",
                                "details": [
                                    {"@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "API_KEY_INVALID"}
                                ]
                            }
                        })),
                    )
                }),
            )
            .route(
                "/region-block/v1beta/models",
                get(|| async {
                    (
                        StatusCode::BAD_REQUEST,
                        Json(json!({
                            "error": {
                                "code": 400,
                                "message": "User location is not supported for the API use.",
                                "status": "FAILED_PRECONDITION"
                            }
                        })),
                    )
                }),
            )
            .route(
                "/redact-key/v1beta/models",
                get(|| async {
                    (
                        StatusCode::BAD_REQUEST,
                        Json(json!({
                            "error": {
                                "code": 400,
                                "message": format!(
                                    "Request rejected for credential AIzaSyTestSecretKey987654\nwith extra details: {}",
                                    "x".repeat(260)
                                ),
                                "status": "INVALID_ARGUMENT"
                            }
                        })),
                    )
                }),
            );
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

        let make_conn = |prefix: &str| Connection {
            id: "gem-err".into(),
            label: "Gemini".into(),
            base: format!("http://{addr}/{prefix}"),
            protocol: Protocol::GeminiApiKey,
            models: vec![],
            key: format!("  {secret_key}  "),
            oauth: None,
            antigravity: None,
            claude_oauth: None,
            network_policy: AccountNetworkPolicy::default(),
            enabled: true,
            private_bridge_enabled: false,
            cat_models: vec![],
            cat_key_mode: crate::connections::CatKeyMode::Global,
        };
        let http = reqwest::Client::builder().no_proxy().build().unwrap();

        let err_invalid = discover(&make_conn("invalid-key"), &http)
            .await
            .unwrap_err()
            .to_string();
        assert_eq!(
            err_invalid,
            "Gemini API Key 无效，请检查是否复制完整或已在 Google AI Studio 启用。"
        );

        let err_region = discover(&make_conn("region-block"), &http)
            .await
            .unwrap_err()
            .to_string();
        assert_eq!(
            err_region,
            "当前网络出口地区暂不支持 Gemini API（Google 返回地域限制），请切换其他合规区域或代理。"
        );

        let err_redacted = discover(&make_conn("redact-key"), &http)
            .await
            .unwrap_err()
            .to_string();
        assert!(
            err_redacted.starts_with("读取 Gemini 模型列表失败（HTTP 400）："),
            "unexpected redacted error prefix: {err_redacted}"
        );
        assert!(
            !err_redacted.contains(secret_key),
            "error message must never echo API key: {err_redacted}"
        );
        assert!(
            err_redacted.contains("[REDACTED]"),
            "error message should redact echoed API key: {err_redacted}"
        );
        assert!(
            !err_redacted.contains('\n') && !err_redacted.contains('\r'),
            "error message must be single-line: {err_redacted}"
        );
        let suffix = err_redacted
            .strip_prefix("读取 Gemini 模型列表失败（HTTP 400）：")
            .unwrap();
        assert!(
            suffix.chars().count() <= MAX_GEMINI_ERROR_MESSAGE_CHARS,
            "sanitized upstream message must be <= 200 chars, got {}",
            suffix.chars().count()
        );

        server.abort();
    }
}
