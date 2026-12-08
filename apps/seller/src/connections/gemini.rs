//! Standard Gemini API Key connection discovery and upstream URL builder.

use super::{local_service_host, Connection, MAX_CATALOG_BYTES};
use anyhow::{anyhow, ensure, Context, Result};
use axum::http::StatusCode;
use futures_util::StreamExt;
use reqwest::{Client, Url};
use serde_json::Value;
use std::time::Duration;

pub(crate) const DEFAULT_GEMINI_BASE: &str = "https://generativelanguage.googleapis.com";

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
    let response = http
        .get(&url)
        .header("x-goog-api-key", &conn.key)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .context("无法连接 Gemini API 服务，请检查网络或代理设置")?;

    if matches!(
        response.status(),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
    ) {
        return Err(anyhow!(
            "Gemini API 拒绝了该 API Key。请检查密钥是否有效及权限是否正确。"
        ));
    }
    ensure!(
        response.status().is_success(),
        "读取 Gemini 模型列表失败（HTTP {}）",
        response.status().as_u16()
    );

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
}
