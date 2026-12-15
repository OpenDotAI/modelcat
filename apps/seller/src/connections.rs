pub(crate) mod antigravity;
pub(crate) mod claude;
pub(crate) mod codex;
mod codex_browser;
pub(crate) mod gemini;
use crate::{
    config::Config,
    connection_pool::{ConnectionPool, PoolCandidate},
    keychain,
    net_policy::{AccountNetworkPolicy, EgressMode, ProxyClientCache},
    state::{App, FailureAt, LocalRecord, UseKind},
};
use anyhow::{anyhow, ensure, Context, Result};
use asale_client_core::{
    executor::{LeasedToken, TokenProvider},
    protocol::HttpRequestPayload,
};
use axum::{
    body::{Body, Bytes},
    extract::{Path, Query, State},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use futures_util::StreamExt;
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use uuid::Uuid;

pub(crate) const TRIAL_OUTPUT_TOKENS: i64 = 4096;
pub(crate) const MAX_PRIVATE_BRIDGE_OFFERS: usize = 256;
const CONNECTIONS: &str = "node.model_connections";
const MAX_CATALOG_BYTES: usize = 2 << 20;

pub(crate) const ERR_OAUTH_LOCAL_ONLY: &str =
    "本地 OAuth 订阅账号仅限本机自用与固定出口，不向公开市场流通";
pub(crate) const ERR_CUSTOM_LOCAL_ONLY: &str =
    "自定义端点与本地模型仅限本机自用，不支持公开市场自动接单";
pub(crate) const ERR_CAT_PLATFORM_LOCAL_ONLY: &str =
    "CAT 平台来源仅限本机调用，禁止回流平台市场或映射到 CAT";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MarketEligibilityError {
    PolicyLocalOnly(&'static str),
    TemporarilyUnavailable(&'static str),
}

impl MarketEligibilityError {
    pub(crate) fn message(self) -> &'static str {
        match self {
            Self::PolicyLocalOnly(msg) | Self::TemporarilyUnavailable(msg) => msg,
        }
    }

    pub(crate) fn is_policy_local_only(self) -> bool {
        matches!(self, Self::PolicyLocalOnly(_))
    }
}

impl std::fmt::Display for MarketEligibilityError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.message())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum MarketSourceKind {
    #[serde(rename = "openai_api")]
    OpenAiApi,
    #[serde(rename = "anthropic_api")]
    AnthropicApi,
    #[serde(rename = "gemini_api")]
    GeminiApi,
    #[serde(rename = "oauth_codex")]
    OauthCodex,
    #[serde(rename = "oauth_antigravity")]
    OauthAntigravity,
    #[serde(rename = "oauth_claude")]
    OauthClaude,
    #[serde(rename = "custom_url")]
    CustomUrl,
    #[serde(rename = "ollama")]
    Ollama,
    #[serde(rename = "cat_platform")]
    CatPlatform,
}

impl MarketSourceKind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::OpenAiApi => "openai_api",
            Self::AnthropicApi => "anthropic_api",
            Self::GeminiApi => "gemini_api",
            Self::OauthCodex => "oauth_codex",
            Self::OauthAntigravity => "oauth_antigravity",
            Self::OauthClaude => "oauth_claude",
            Self::CustomUrl => "custom_url",
            Self::Ollama => "ollama",
            Self::CatPlatform => "cat_platform",
        }
    }

    pub(crate) fn parse(raw: &str) -> Option<Self> {
        match raw {
            "openai_api" => Some(Self::OpenAiApi),
            "anthropic_api" => Some(Self::AnthropicApi),
            "gemini_api" => Some(Self::GeminiApi),
            "oauth_codex" => Some(Self::OauthCodex),
            "oauth_antigravity" => Some(Self::OauthAntigravity),
            "oauth_claude" => Some(Self::OauthClaude),
            "custom_url" => Some(Self::CustomUrl),
            "ollama" => Some(Self::Ollama),
            "cat_platform" => Some(Self::CatPlatform),
            _ => None,
        }
    }

    pub(crate) fn check_market_allowed(
        self,
        oauth_market_allowed: bool,
    ) -> std::result::Result<Self, &'static str> {
        match self {
            Self::OpenAiApi | Self::AnthropicApi | Self::GeminiApi => Ok(self),
            Self::OauthCodex | Self::OauthAntigravity => {
                if oauth_market_allowed {
                    Ok(self)
                } else {
                    Err(ERR_OAUTH_LOCAL_ONLY)
                }
            }
            Self::OauthClaude => Err(ERR_OAUTH_LOCAL_ONLY),
            Self::CustomUrl | Self::Ollama => Err(ERR_CUSTOM_LOCAL_ONLY),
            Self::CatPlatform => Err(ERR_CAT_PLATFORM_LOCAL_ONLY),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct MarketSourceMeta {
    pub source_kind: MarketSourceKind,
    pub upstream_origin: String,
    pub source_model: String,
}

pub(crate) fn normalize_origin(raw: &str) -> Option<String> {
    let parsed = Url::parse(raw.trim()).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    parsed.host_str()?;
    Some(parsed.origin().ascii_serialization())
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Protocol {
    ChatCompletions,
    Messages,
    Responses,
    Ollama,
    GeminiApiKey,
    Antigravity,
    CatPlatform,
}

impl Protocol {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::ChatCompletions => "chat_completions",
            Self::Messages => "messages",
            Self::Responses => "responses",
            Self::Ollama => "ollama",
            Self::GeminiApiKey => "gemini_api_key",
            Self::Antigravity => "antigravity",
            Self::CatPlatform => "cat_platform",
        }
    }

    pub(crate) fn is_gemini_family(self) -> bool {
        matches!(self, Self::GeminiApiKey | Self::Antigravity)
    }

    fn offer_provider(self) -> &'static str {
        match self {
            Self::Messages => "claude",
            Self::GeminiApiKey | Self::Antigravity => "gemini",
            Self::ChatCompletions | Self::Responses | Self::Ollama => "custom",
            Self::CatPlatform => "cat_platform",
        }
    }

    pub(crate) fn wire(self) -> &'static str {
        match self {
            Self::Responses => "responses",
            Self::ChatCompletions | Self::Ollama => "chat_completions",
            Self::GeminiApiKey | Self::Antigravity => "gemini",
            Self::Messages => "messages",
            Self::CatPlatform => "",
        }
    }

    fn resource(self) -> &'static str {
        match self {
            Self::ChatCompletions | Self::Ollama => "chat/completions",
            Self::Messages => "messages",
            Self::Responses => "responses",
            Self::GeminiApiKey | Self::Antigravity => "generateContent",
            Self::CatPlatform => "",
        }
    }

    fn authenticate(self, request: reqwest::RequestBuilder, key: &str) -> reqwest::RequestBuilder {
        self.authenticate_with_headers(request, key, None)
    }

    fn authenticate_with_headers(
        self,
        request: reqwest::RequestBuilder,
        key: &str,
        incoming: Option<&axum::http::HeaderMap>,
    ) -> reqwest::RequestBuilder {
        match self {
            Self::ChatCompletions | Self::Responses | Self::Antigravity | Self::CatPlatform => {
                if key.is_empty() {
                    return request;
                }
                let mut value = HeaderValue::from_str(&format!("Bearer {}", key))
                    .expect("valid authorization header");
                value.set_sensitive(true);
                request.header(header::AUTHORIZATION, value)
            }
            Self::Ollama => request,
            Self::Messages => {
                if key.is_empty() {
                    return apply_anthropic_headers(request, incoming);
                }
                let mut value = HeaderValue::from_str(key).expect("validated API key");
                value.set_sensitive(true);
                apply_anthropic_headers(request.header("x-api-key", value), incoming)
            }
            Self::GeminiApiKey => {
                let mut value = HeaderValue::from_str(key).expect("validated Gemini API key");
                value.set_sensitive(true);
                request.header("x-goog-api-key", value)
            }
        }
    }

    fn test_body(self, prompt: String) -> Value {
        if self.is_gemini_family() {
            return json!({
                "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                "generationConfig": {"maxOutputTokens": TRIAL_OUTPUT_TOKENS}
            });
        }
        if self == Self::Responses {
            return json!({"input":prompt,"stream":false,"store":false,"max_output_tokens":TRIAL_OUTPUT_TOKENS});
        }
        let mut body = json!({"messages":[{"role":"user","content":prompt}],"stream":false});
        if matches!(self, Self::Messages | Self::Ollama) {
            body["max_tokens"] = json!(TRIAL_OUTPUT_TOKENS);
        }
        body
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CatKeyMode {
    #[default]
    Global,
    Override,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CatModelSource {
    SelfFree,
    #[default]
    MarketPaid,
}

impl CatModelSource {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::SelfFree => "self_free",
            Self::MarketPaid => "market_paid",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct CatModel {
    pub(crate) route_id: String,
    pub(crate) model: String,
    pub(crate) invoke_model: String,
    pub(crate) wire: String,
    #[serde(default)]
    pub(crate) source: CatModelSource,
    #[serde(default = "default_true")]
    pub(crate) online: bool,
    #[serde(default = "default_true")]
    pub(crate) available: bool,
    #[serde(default)]
    pub(crate) ask_input_micros_per_m: Option<i64>,
    #[serde(default)]
    pub(crate) ask_output_micros_per_m: Option<i64>,
    #[serde(default)]
    pub(crate) currency: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct PrivateBridgeOffer {
    pub(crate) connection_ref: String,
    pub(crate) model: String,
    pub(crate) upstream_model: String,
    pub(crate) provider: String,
    pub(crate) wire: String,
    pub(crate) source_kind: String,
    pub(crate) context_window: i64,
    pub(crate) max_output_tokens: i64,
    pub(crate) paused: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Connection {
    pub(crate) id: String,
    pub(crate) label: String,
    pub(crate) base: String,
    pub(crate) protocol: Protocol,
    pub(crate) models: Vec<String>,
    pub(crate) key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    oauth: Option<codex::Credential>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) antigravity: Option<antigravity::Credential>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) claude_oauth: Option<claude::Credential>,
    #[serde(default)]
    pub(crate) network_policy: AccountNetworkPolicy,
    #[serde(default = "default_true")]
    pub(crate) enabled: bool,
    #[serde(default)]
    pub(crate) private_bridge_enabled: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) cat_models: Vec<CatModel>,
    #[serde(default)]
    pub(crate) cat_key_mode: CatKeyMode,
}

#[derive(Deserialize)]
pub(crate) struct ConnectionInput {
    pub(crate) label: String,
    #[serde(default)]
    pub(crate) base: String,
    pub(crate) protocol: Protocol,
    #[serde(default)]
    pub(crate) key: String,
    #[serde(default)]
    pub(crate) network_policy: Option<AccountNetworkPolicy>,
    #[serde(default)]
    pub(crate) cat_relay_key: Option<String>,
    #[serde(default)]
    pub(crate) enabled: Option<bool>,
    #[serde(default)]
    pub(crate) cat_key_mode: Option<CatKeyMode>,
}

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

fn is_ipv6_literal_host(parsed: &Url) -> bool {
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

const CAT_PRECONNECT_RETRY_BACKOFFS: [Duration; 2] = [
    Duration::from_millis(400),
    Duration::from_millis(1000),
];

fn is_safe_cat_preconnect_error(err: &reqwest::Error, streaming: bool, elapsed: Duration) -> bool {
    if err.is_connect() {
        return true;
    }
    // Only treat pre-connect / connect-stage timeouts as retryable; strictly NEVER retry
    // post-connect non-streaming read timeouts (120s) to avoid duplicate upstream billing.
    err.is_timeout() && (streaming || elapsed < Duration::from_secs(12))
}

async fn send_cat_platform_request_with_ipv4_fallback(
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

async fn read_bounded_json_response(response: reqwest::Response, max_bytes: usize) -> Option<Value> {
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

fn parse_finite_f64(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64).filter(|n| n.is_finite())
}

fn parse_non_empty_string(v: &Value, key: &str) -> Option<String> {
    let trimmed = v.get(key).and_then(Value::as_str)?.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

fn parse_valid_currency(v: &Value) -> Option<String> {
    let raw = v.get("currency").and_then(Value::as_str)?.trim();
    if (1..=12).contains(&raw.len()) && raw.bytes().all(|b| b.is_ascii_uppercase()) {
        Some(raw.to_owned())
    } else {
        None
    }
}

fn is_cat_model_row_routable(row: &Value) -> bool {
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

fn is_tls_transport_error(err: &reqwest::Error) -> bool {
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

fn classify_cat_transport_error(err: &reqwest::Error) -> String {
    if is_tls_transport_error(err) {
        "连接 CAT 网关 TLS 校验失败，请检查系统时间或网络代理".to_owned()
    } else if err.is_timeout() || err.is_connect() {
        "连接 CAT 网关超时，请检查网络或代理设置后重试".to_owned()
    } else {
        "连接 CAT 网关失败，请检查网络或代理设置后重试".to_owned()
    }
}

fn classify_cat_http_status_error(status: StatusCode) -> String {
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

async fn fetch_cat_json_with_retry(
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

pub(crate) async fn sync_global_cat_platform_models(
    app: &App,
    gateway_origin: &str,
    fetched_api_key: &str,
    cat_models: &[CatModel],
    started_gen: u64,
) -> bool {
    let Ok(normalized_origin) = crate::cat_relay::validate_gateway_url(gateway_origin) else {
        return false;
    };
    let _guard = app.connection_setup.lock().await;
    if app
        .cat_catalog_gen
        .load(std::sync::atomic::Ordering::SeqCst)
        != started_gen
    {
        return false;
    }
    let cfg = app.config.read().await.clone();
    let (effective_gateway, _, _) = app.resolve_global_cat_relay(&cfg).await;
    if effective_gateway != normalized_origin {
        return false;
    }
    let current_global_key = app
        .global_cat_key_for_origin(&normalized_origin, &effective_gateway)
        .ok()
        .flatten();
    if current_global_key.as_deref() != Some(fetched_api_key) {
        return false;
    }
    let Ok(mut entries) = saved() else {
        return false;
    };
    let next_models: Vec<String> = cat_models.iter().map(|m| m.model.clone()).collect();
    let mut changed = false;
    for entry in &mut entries {
        if entry.protocol != Protocol::CatPlatform
            || !entry.enabled
            || entry.cat_key_mode != CatKeyMode::Global
        {
            continue;
        }
        let Ok(entry_origin) = crate::cat_relay::validate_gateway_url(&entry.base) else {
            continue;
        };
        if entry_origin != normalized_origin {
            continue;
        }
        if entry.cat_models != cat_models || entry.models != next_models {
            entry.models = next_models.clone();
            entry.cat_models = cat_models.to_vec();
            changed = true;
        }
    }
    if changed {
        if let Err(err) = persist(&entries) {
            tracing::warn!(
                gateway = %normalized_origin,
                error = %err,
                "failed to persist synced global CAT platform models"
            );
            return false;
        }
        app.cat_catalog_gen
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
    changed
}

pub(crate) fn cat_model_use_kind(model: &CatModel) -> UseKind {
    match model.source {
        CatModelSource::SelfFree => UseKind::CatBuyerSelfFree,
        CatModelSource::MarketPaid => UseKind::CatBuyerMarketPaid,
    }
}

pub(crate) async fn resolve_cat_platform_key(
    app: &App,
    conn: &Connection,
    config: &Config,
    override_input: Option<&str>,
) -> Result<String> {
    let origin = crate::cat_relay::validate_gateway_url(&conn.base)
        .map_err(anyhow::Error::msg)?;
    match conn.cat_key_mode {
        CatKeyMode::Global => {
            let (effective_gateway, _, _) = app.resolve_global_cat_relay(config).await;
            ensure!(
                origin == effective_gateway,
                "全局 CAT API Key 仅限已配置的 CAT 网关地址使用；若连接其他 CAT 网关请切换为「单独填写 CAT API Key」"
            );
            let secret = app
                .global_cat_key_for_origin(&origin, &effective_gateway)?
                .ok_or_else(|| {
                    anyhow!("尚未配置全局 CAT API Key，请先在「设置」配置全局 CAT API Key，或切换为「单独填写 CAT API Key」")
                })?;
            Ok(secret)
        }
        CatKeyMode::Override => {
            if let Some(raw) = override_input.map(str::trim).filter(|s| !s.is_empty()) {
                ensure!(
                    raw.len() <= 4096 && raw.bytes().all(|b| b.is_ascii_graphic()),
                    "CAT API Key 格式无效"
                );
                return Ok(raw.to_owned());
            }
            let secret = keychain::get(&cat_platform_key_ref(&conn.id))?
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    anyhow!("此 CAT 来源未配置 CAT API Key，请编辑来源并填写有效 CAT API Key")
                })?;
            Ok(secret)
        }
    }
}

fn parse_cat_price_micros(row: &Value, micros_keys: &[&str], per_m_keys: &[&str]) -> Option<i64> {
    for key in micros_keys {
        if let Some(v) = row.get(*key).and_then(Value::as_i64) {
            if v >= 0 {
                return Some(v);
            }
        }
    }
    for key in per_m_keys {
        let Some(raw) = row.get(*key) else {
            continue;
        };
        let parsed = raw
            .as_f64()
            .or_else(|| raw.as_str().and_then(|s| s.trim().parse::<f64>().ok()));
        if let Some(f) = parsed {
            if f.is_finite() && f >= 0.0 {
                return Some((f * 1_000_000.0).round() as i64);
            }
        }
    }
    None
}

fn extract_cat_wires(row: &Value) -> Vec<String> {
    let mut wires = Vec::new();
    if let Some(arr) = row.get("wires").and_then(Value::as_array) {
        for item in arr {
            if let Some(raw) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                let norm = normalize_cat_wire(raw).to_owned();
                if !wires.contains(&norm) {
                    wires.push(norm);
                }
            }
        }
    }
    if wires.is_empty() {
        if let Some(raw) = row.get("wire").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
            wires.push(normalize_cat_wire(raw).to_owned());
        } else {
            wires.push("chat_completions".to_owned());
        }
    }
    wires
}

fn parse_buyer_models_payload(data: &[u8]) -> Result<Vec<CatModel>> {
    let listing: Value = serde_json::from_slice(data)
        .map_err(|_| anyhow!("CAT 平台返回的模型目录格式不受支持"))?;
    parse_buyer_models_value(&listing)
}

fn parse_buyer_models_value(listing: &Value) -> Result<Vec<CatModel>> {
    let top_currency = listing
        .get("currency")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("USD");

    let mut tagged_rows: Vec<(&Value, Option<CatModelSource>)> = Vec::new();
    let has_native_lanes = listing.get("self_free").is_some_and(Value::is_array)
        || listing.get("market_paid").is_some_and(Value::is_array);
    if has_native_lanes {
        if let Some(arr) = listing.get("self_free").and_then(Value::as_array) {
            for row in arr {
                tagged_rows.push((row, Some(CatModelSource::SelfFree)));
            }
        }
        if let Some(arr) = listing.get("market_paid").and_then(Value::as_array) {
            for row in arr {
                tagged_rows.push((row, Some(CatModelSource::MarketPaid)));
            }
        }
    } else if let Some(rows) = listing
        .get("models")
        .and_then(Value::as_array)
        .or_else(|| listing.get("data").and_then(Value::as_array))
    {
        for row in rows {
            tagged_rows.push((row, None));
        }
    } else {
        return Err(anyhow!("CAT 返回的模型列表格式异常"));
    }

    let mut out = Vec::new();
    let mut seen_routes = std::collections::HashSet::new();
    for (row, default_source) in tagged_rows {
        let Some(invoke_model) = row
            .get("invoke_model")
            .or_else(|| row.get("id"))
            .or_else(|| row.get("model"))
            .or_else(|| row.get("canonical_model"))
            .or_else(|| row.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 512)
            .map(str::to_owned)
        else {
            continue;
        };
        let Some(model) = row
            .get("canonical_model")
            .or_else(|| row.get("model"))
            .or_else(|| row.get("id"))
            .or_else(|| row.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 256)
        else {
            continue;
        };
        let source = match row
            .get("lane")
            .or_else(|| row.get("source"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .as_deref()
        {
            Some("self_free" | "private_self" | "private-self" | "self") => {
                CatModelSource::SelfFree
            }
            Some("market_paid" | "market-paid" | "market") => CatModelSource::MarketPaid,
            _ => {
                if let Some(src) = default_source {
                    src
                } else if invoke_model.starts_with("my/")
                    || row.get("self_free").and_then(Value::as_bool) == Some(true)
                    || row.get("free").and_then(Value::as_bool) == Some(true)
                {
                    CatModelSource::SelfFree
                } else {
                    CatModelSource::MarketPaid
                }
            }
        };
        let online = row.get("online").and_then(Value::as_bool).unwrap_or(true);
        let paused = row.get("paused").and_then(Value::as_bool).unwrap_or(false);
        let available = row
            .get("available")
            .and_then(Value::as_bool)
            .map(|a| a && online && !paused)
            .unwrap_or(online && !paused);
        let ask_input_micros_per_m = parse_cat_price_micros(
            row,
            &["ask_input_micros_per_m", "input_micros_per_m"],
            &["input_price_per_m"],
        );
        let ask_output_micros_per_m = parse_cat_price_micros(
            row,
            &["ask_output_micros_per_m", "output_micros_per_m"],
            &["output_price_per_m"],
        );
        let currency = row
            .get("currency")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(top_currency)
            .to_owned();
        let server_route_id = row
            .get("route_id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 512);
        let wires = extract_cat_wires(row);
        let multi_wire = wires.len() > 1;
        for wire in wires {
            let route_id = match (server_route_id, multi_wire) {
                (Some(rid), false) => rid.to_owned(),
                (Some(rid), true) => format!("{rid}:{wire}"),
                (None, _) => format!("{}:{}:{}", source.as_str(), invoke_model, wire),
            };
            if !seen_routes.insert(route_id.clone()) {
                continue;
            }
            out.push(CatModel {
                route_id,
                model: model.to_owned(),
                invoke_model: invoke_model.clone(),
                wire,
                source,
                online,
                available,
                ask_input_micros_per_m,
                ask_output_micros_per_m,
                currency: currency.clone(),
            });
        }
    }
    Ok(out)
}

pub(crate) async fn discover_cat_models(origin: &str, api_key: &str) -> Result<(Vec<CatModel>, u16)> {
    let normalized_origin = crate::cat_relay::validate_gateway_url(origin)
        .map_err(anyhow::Error::msg)?;
    let http = cat_platform_client(&normalized_origin, false)?;
    let ipv4_http = cat_platform_client_ipv4(&normalized_origin, false)
        .ok()
        .flatten();
    let buyer_url = format!("{normalized_origin}/market/api/buyer/models");
    let response = send_cat_platform_request_with_ipv4_fallback(
        &http,
        ipv4_http.as_ref(),
        false,
        |client| {
            client
                .get(&buyer_url)
                .bearer_auth(api_key)
                .header(header::USER_AGENT, "ModelCat/0.2")
                .timeout(Duration::from_secs(15))
        },
    )
    .await
    .context("无法连接 CAT 平台网关，请检查地址与网络")?;

    let status = response.status();
    if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
        return Err(anyhow!(
            "CAT API Key 验证失败（HTTP {}），请检查 CAT API Key 是否有效",
            status.as_u16()
        ));
    }

    if status == StatusCode::NOT_FOUND {
        // Graceful fallback for older CAT gateways without `/market/api/buyer/models`.
        let fallback_url = format!("{normalized_origin}/v1/models");
        let fb_resp = send_cat_platform_request_with_ipv4_fallback(
            &http,
            ipv4_http.as_ref(),
            false,
            |client| {
                client
                    .get(&fallback_url)
                    .bearer_auth(api_key)
                    .header(header::USER_AGENT, "ModelCat/0.2")
                    .timeout(Duration::from_secs(15))
            },
        )
        .await
        .context("无法连接 CAT 平台模型列表接口")?;
        let fb_status = fb_resp.status();
        if matches!(fb_status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
            return Err(anyhow!(
                "CAT API Key 验证失败（HTTP {}），请检查 CAT API Key 是否有效",
                fb_status.as_u16()
            ));
        }
        ensure!(
            fb_status.is_success(),
            "读取 CAT 平台模型列表失败（HTTP {}）",
            fb_status.as_u16()
        );
        let mut stream = fb_resp.bytes_stream();
        let mut data = Vec::new();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| anyhow!("读取 CAT 模型列表失败"))?;
            ensure!(data.len() + chunk.len() <= MAX_CATALOG_BYTES, "模型列表过大");
            data.extend_from_slice(&chunk);
        }
        let listing: Value = serde_json::from_slice(&data)
            .map_err(|_| anyhow!("CAT 返回的模型列表格式异常"))?;
        let mut out = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for row in listing["data"].as_array().into_iter().flatten() {
            let Some(id) = row["id"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= 512)
            else {
                continue;
            };
            let lane_str = row
                .get("lane")
                .or_else(|| row.get("source"))
                .and_then(Value::as_str)
                .map(|s| s.trim().to_ascii_lowercase());
            let source = if matches!(
                lane_str.as_deref(),
                Some("self_free" | "private_self" | "private-self" | "self")
            ) || id.starts_with("my/")
            {
                CatModelSource::SelfFree
            } else {
                CatModelSource::MarketPaid
            };
            let model_name = row
                .get("canonical_model")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= 256)
                .unwrap_or(id);
            let currency = row
                .get("currency")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("USD")
                .to_owned();
            let online = row.get("online").and_then(Value::as_bool).unwrap_or(true);
            let paused = row.get("paused").and_then(Value::as_bool).unwrap_or(false);
            let available = row
                .get("available")
                .and_then(Value::as_bool)
                .map(|a| a && online && !paused)
                .unwrap_or(online && !paused);
            for wire in extract_cat_wires(row) {
                let route_id = format!("fallback:{}:{}:{}", source.as_str(), id, wire);
                if !seen.insert(route_id.clone()) {
                    continue;
                }
                out.push(CatModel {
                    route_id,
                    model: model_name.to_owned(),
                    invoke_model: id.to_owned(),
                    wire,
                    source,
                    online,
                    available,
                    ask_input_micros_per_m: None,
                    ask_output_micros_per_m: None,
                    currency: currency.clone(),
                });
            }
        }
        return Ok((out, fb_status.as_u16()));
    }

    ensure!(
        status.is_success(),
        "读取 CAT 平台模型列表失败（HTTP {}）",
        status.as_u16()
    );
    let mut stream = response.bytes_stream();
    let mut data = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| anyhow!("读取 CAT 模型列表失败"))?;
        ensure!(data.len() + chunk.len() <= MAX_CATALOG_BYTES, "模型列表过大");
        data.extend_from_slice(&chunk);
    }
    let models = parse_buyer_models_payload(&data)?;
    Ok((models, status.as_u16()))
}

pub(crate) fn saved() -> Result<Vec<Connection>> {
    keychain::get(CONNECTIONS)?
        .map(|raw| serde_json::from_str(&raw).context("无法读取已保存的模型来源"))
        .transpose()
        .map(Option::unwrap_or_default)
}

pub(crate) fn persist(connections: &[Connection]) -> Result<()> {
    keychain::set(CONNECTIONS, &serde_json::to_string(connections)?)
}

pub(crate) fn find_by_id(id: &str) -> Result<Connection> {
    saved()?
        .into_iter()
        .find(|entry| entry.id == id)
        .context("来源已移除")
}

pub(crate) fn gemini_connections() -> Result<Vec<Connection>> {
    Ok(saved()?
        .into_iter()
        .filter(|c| c.protocol.is_gemini_family())
        .collect())
}

pub(crate) fn pool_candidates() -> Result<Vec<PoolCandidate>> {
    Ok(saved()?
        .into_iter()
        .filter(|c| c.protocol != Protocol::CatPlatform)
        .map(|c| {
            let priority = if c.is_codex_oauth() || c.is_claude_oauth() {
                0
            } else {
                match c.protocol {
                    Protocol::Antigravity => 0,
                    Protocol::GeminiApiKey => 1,
                    _ => 2,
                }
            };
            PoolCandidate {
                id: c.id,
                label: c.label,
                protocol: c.protocol.as_str().to_owned(),
                models: c.models,
                enabled: c.enabled,
                priority,
            }
        })
        .collect())
}

pub(crate) fn redact_proxy_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Ok(mut parsed) = Url::parse(trimmed) {
        if parsed.password().is_some() {
            let _ = parsed.set_password(Some("****"));
            return parsed.into();
        }
    }
    trimmed.to_owned()
}

fn redacted_network_policy(policy: &AccountNetworkPolicy) -> AccountNetworkPolicy {
    let mut copy = policy.clone();
    match &mut copy.mode {
        EgressMode::DedicatedProxy { proxy_url } => {
            *proxy_url = redact_proxy_url(proxy_url);
        }
        EgressMode::CatRelay { auth_key_ref, .. } => {
            // Never expose internal keychain key references or secrets in API views.
            *auth_key_ref = None;
        }
        EgressMode::Direct | EgressMode::InheritWorkspace => {}
    }
    copy
}

fn egress_mode_str(mode: &EgressMode) -> &'static str {
    match mode {
        EgressMode::CatRelay { .. } => "cat_relay",
        EgressMode::DedicatedProxy { .. } => "dedicated_proxy",
        EgressMode::Direct => "direct",
        EgressMode::InheritWorkspace => "inherit_workspace",
    }
}

pub(crate) fn validate_cat_relay_key_input(raw: Option<&str>) -> Result<Option<String>> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    ensure!(
        trimmed.len() <= 4096 && trimmed.bytes().all(|b| b.is_ascii_graphic()),
        "CAT API Key 格式无效"
    );
    Ok(Some(trimmed.to_owned()))
}

pub(crate) fn local_service_host(host: &str) -> bool {
    match host.trim_start_matches('[').trim_end_matches(']').parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(ip)) => ip.is_loopback() || ip.is_private(),
        Ok(std::net::IpAddr::V6(ip)) => ip.is_loopback() || ip.is_unique_local(),
        Err(_) => matches!(host, "localhost" | "host.lima.internal" | "host.docker.internal") || host.ends_with(".localhost"),
    }
}

fn base_url(raw: &str) -> Result<Url> {
    let mut base = Url::parse(raw.trim()).map_err(|_| anyhow!("请输入有效的服务地址（含 http:// 或 https://）"))?;
    let host = base.host_str().context("请输入服务主机地址")?;
    let local = local_service_host(host);
    ensure!(base.scheme() == "https" || (base.scheme() == "http" && local),
        "公网服务请使用 HTTPS。本机和内网 IP 支持 HTTP。");
    ensure!(base.username().is_empty() && base.password().is_none() && base.query().is_none() && base.fragment().is_none(),
        "服务地址不能包含凭据、查询参数或片段");
    if base.path() == "/" {
        base.set_path("/v1/");
    } else if !base.path().ends_with('/') {
        base.path_segments_mut()
            .expect("validated service URL")
            .push("");
    }
    Ok(base)
}

pub(crate) fn client(config: &Config, base: &str) -> Result<Client> {
    let http_local = base_url(base)?.scheme() == "http";
    let proxy = match config.upstream_proxy.as_str() {
        _ if http_local => None,
        "off" => None,
        "auto" if std::env::var_os("MODELCAT_VM_WORKSPACE").is_some() => {
            let path = std::path::Path::new(&crate::state::data_dir()).join("automatic-proxy");
            match std::fs::read_to_string(path) {
                Ok(url) if !url.is_empty() => Some(url),
                Ok(_) => None,
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => asale_client_core::http::auto_proxy(),
                Err(err) => return Err(err).context("无法读取工作区自动代理"),
            }
        }
        "auto" => asale_client_core::http::auto_proxy(),
        url => Some(url.to_owned()),
    };
    let mut builder = Client::builder()
        .https_only(!http_local)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120));
    if let Some(proxy) = proxy {
        let url = proxy
            .strip_prefix("socks5://")
            .map_or(proxy.clone(), |address| format!("socks5h://{address}"));
        builder =
            builder.proxy(reqwest::Proxy::all(url).map_err(|_| anyhow!("工作区代理地址无效"))?);
    }
    Ok(builder.build()?)
}

impl Connection {
    pub(crate) fn is_claude_oauth(&self) -> bool {
        self.claude_oauth.is_some()
            || (self.protocol == Protocol::Messages && self.oauth.is_some())
    }

    pub(crate) fn is_codex_oauth(&self) -> bool {
        self.oauth.is_some() && self.protocol != Protocol::Messages
    }

    pub(crate) fn normalized_origin(&self) -> String {
        if self.protocol == Protocol::CatPlatform {
            return normalize_origin(&self.base).unwrap_or_else(|| self.base.trim().to_owned());
        }
        if self.is_claude_oauth() {
            return normalize_origin(&self.base)
                .unwrap_or_else(|| "https://api.anthropic.com".to_owned());
        }
        if self.is_codex_oauth() {
            return normalize_origin(&self.base)
                .unwrap_or_else(|| "https://chatgpt.com".to_owned());
        }
        if self.protocol == Protocol::Antigravity || self.antigravity.is_some() {
            return "https://cloudcode-pa.googleapis.com".to_owned();
        }
        if self.protocol == Protocol::GeminiApiKey {
            let normalized = gemini::normalize_base(&self.base)
                .unwrap_or_else(|_| self.base.trim().to_owned());
            return normalize_origin(&normalized).unwrap_or(normalized);
        }
        normalize_origin(&self.base).unwrap_or_else(|| self.base.trim().to_owned())
    }

    pub(crate) fn market_source_kind(&self) -> MarketSourceKind {
        if self.protocol == Protocol::CatPlatform {
            return MarketSourceKind::CatPlatform;
        }
        if self.is_claude_oauth() {
            return MarketSourceKind::OauthClaude;
        }
        if self.is_codex_oauth() {
            return MarketSourceKind::OauthCodex;
        }
        if self.protocol == Protocol::Antigravity || self.antigravity.is_some() {
            return MarketSourceKind::OauthAntigravity;
        }
        let origin = self.normalized_origin();
        match self.protocol {
            Protocol::CatPlatform => MarketSourceKind::CatPlatform,
            Protocol::Ollama => MarketSourceKind::Ollama,
            Protocol::GeminiApiKey => {
                if origin == "https://generativelanguage.googleapis.com" {
                    MarketSourceKind::GeminiApi
                } else {
                    MarketSourceKind::CustomUrl
                }
            }
            Protocol::Messages => {
                if origin == "https://api.anthropic.com" {
                    MarketSourceKind::AnthropicApi
                } else {
                    MarketSourceKind::CustomUrl
                }
            }
            Protocol::Responses | Protocol::ChatCompletions => {
                if origin == "https://api.openai.com" {
                    MarketSourceKind::OpenAiApi
                } else {
                    MarketSourceKind::CustomUrl
                }
            }
            Protocol::Antigravity => MarketSourceKind::OauthAntigravity,
        }
    }

    pub(crate) fn cat_model_id(&self, route_id: &str) -> String {
        use sha2::{Digest, Sha256};
        let digest = Sha256::digest(route_id.as_bytes());
        format!("connection/{}/{:x}", self.id, digest)
    }

    pub(crate) fn model_id_for_name(&self, model_name: &str) -> String {
        use sha2::{Digest, Sha256};
        let digest = Sha256::digest(model_name.as_bytes());
        format!("connection/{}/{:x}", self.id, digest)
    }

    pub(crate) fn model_id(&self, index: usize) -> String {
        let seed = if self.protocol == Protocol::CatPlatform {
            self.cat_models
                .get(index)
                .map(|m| m.route_id.as_str())
                .unwrap_or_else(|| self.models[index].as_str())
        } else {
            self.models[index].as_str()
        };
        self.model_id_for_name(seed)
    }

    /// Identify the official upstream vendor when this connection targets an
    /// official cloud API endpoint using an API key (never OAuth, Ollama,
    /// CAT platform, or custom third-party endpoints).
    pub(crate) fn official_catalog_provider(&self) -> Option<&'static str> {
        if self.is_codex_oauth() || self.is_claude_oauth() {
            return None;
        }
        match self.protocol {
            Protocol::GeminiApiKey => {
                let normalized = gemini::normalize_base(&self.base)
                    .unwrap_or_else(|_| self.base.trim().to_owned());
                let host = Url::parse(&normalized)
                    .ok()
                    .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
                    .unwrap_or_default();
                (host == "generativelanguage.googleapis.com").then_some("google")
            }
            Protocol::ChatCompletions | Protocol::Responses => {
                let host = Url::parse(self.base.trim())
                    .ok()
                    .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
                    .unwrap_or_default();
                (host == "api.openai.com").then_some("openai")
            }
            Protocol::Messages => {
                let host = Url::parse(self.base.trim())
                    .ok()
                    .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
                    .unwrap_or_default();
                (host == "api.anthropic.com").then_some("anthropic")
            }
            Protocol::Ollama | Protocol::CatPlatform | Protocol::Antigravity => None,
        }
    }

    pub(crate) fn view_with_pool(&self, pool: Option<&ConnectionPool>, now: i64) -> Value {
        self.view_with_context_and_origin(pool, None, None, None, now)
    }

    pub(crate) fn view_with_context_and_origin(
        &self,
        pool: Option<&ConnectionPool>,
        proxy_clients: Option<&ProxyClientCache>,
        quota_guard: Option<&crate::config::QuotaGuardConfig>,
        origin_ctx: Option<&PrivateBridgeOriginCtx>,
        now: i64,
    ) -> Value {
        let mut all = saved().unwrap_or_default();
        if let Some(slot) = all.iter_mut().find(|c| c.id == self.id) {
            *slot = self.clone();
        } else {
            all.push(self.clone());
        }
        let aliases = compute_readable_aliases(&all);
        self.view_with_context_origin_and_aliases(
            pool,
            proxy_clients,
            quota_guard,
            origin_ctx,
            Some(&aliases),
            None,
            now,
        )
    }

    pub(crate) fn view_with_context_origin_and_aliases(
        &self,
        pool: Option<&ConnectionPool>,
        proxy_clients: Option<&ProxyClientCache>,
        quota_guard: Option<&crate::config::QuotaGuardConfig>,
        origin_ctx: Option<&PrivateBridgeOriginCtx>,
        readable_aliases: Option<&ReadableModelAliases>,
        pricing: Option<&crate::pricing::Catalog>,
        now: i64,
    ) -> Value {
        let models: Vec<_> = if self.protocol == Protocol::CatPlatform {
            self.cat_models
                .iter()
                .map(|m| {
                    let canonical_id = self.cat_model_id(&m.route_id);
                    let cli_model = readable_aliases
                        .and_then(|map| map.alias_for_id(&canonical_id))
                        .unwrap_or(canonical_id.as_str());
                    let scoped =
                        readable_aliases.and_then(|map| map.scope_and_bare_for_id(&canonical_id));
                    let bare_opt = scoped.as_ref().map(|(_, bare)| *bare);
                    let auto_opt = readable_aliases
                        .and_then(|map| map.auto_model_for_id(&canonical_id))
                        .filter(|auto| Some(*auto) != bare_opt);
                    let release_date = pricing.and_then(|catalog| {
                        catalog
                            .release_date(&m.model)
                            .or_else(|| catalog.release_date(&m.invoke_model))
                    });
                    let mut row = json!({
                        "id": canonical_id,
                        "cli_model": cli_model,
                        "route_scope": scoped.as_ref().map(|(prefix, _)| prefix.as_str()),
                        "bare_model": bare_opt,
                        "name": m.model,
                        "route_id": m.route_id,
                        "invoke_model": m.invoke_model,
                        "wire": m.wire,
                        "source": m.source.as_str(),
                        "online": m.online,
                        "available": m.available,
                        "ask_input_micros_per_m": m.ask_input_micros_per_m,
                        "ask_output_micros_per_m": m.ask_output_micros_per_m,
                        "currency": m.currency,
                    });
                    if let (Some(auto), Some(obj)) = (auto_opt, row.as_object_mut()) {
                        obj.insert("auto_model".into(), json!(auto));
                    }
                    if let (Some(rd), Some(obj)) = (release_date, row.as_object_mut()) {
                        obj.insert("release_date".into(), json!(rd));
                    }
                    row
                })
                .collect()
        } else {
            let display_models = match (self.official_catalog_provider(), pricing) {
                (Some(provider), Some(catalog)) => {
                    catalog.filter_and_sort_official_models(provider, self.models.clone())
                }
                _ => self.models.clone(),
            };
            display_models
                .iter()
                .map(|name| {
                    let canonical_id = self.model_id_for_name(name);
                    let cli_model = readable_aliases
                        .and_then(|map| map.alias_for_id(&canonical_id))
                        .unwrap_or(canonical_id.as_str());
                    let scoped =
                        readable_aliases.and_then(|map| map.scope_and_bare_for_id(&canonical_id));
                    let bare_opt = scoped.as_ref().map(|(_, bare)| *bare);
                    let auto_opt = readable_aliases
                        .and_then(|map| map.auto_model_for_id(&canonical_id))
                        .filter(|auto| Some(*auto) != bare_opt);
                    let release_date = pricing.and_then(|catalog| catalog.release_date(name));
                    let mut row = json!({
                        "id": canonical_id,
                        "cli_model": cli_model,
                        "route_scope": scoped.as_ref().map(|(prefix, _)| prefix.as_str()),
                        "bare_model": bare_opt,
                        "name": name,
                    });
                    if let (Some(auto), Some(obj)) = (auto_opt, row.as_object_mut()) {
                        obj.insert("auto_model".into(), json!(auto));
                    }
                    if let (Some(rd), Some(obj)) = (release_date, row.as_object_mut()) {
                        obj.insert("release_date".into(), json!(rd));
                    }
                    row
                })
                .collect()
        };
        let plan = self
            .is_codex_oauth()
            .then(|| asale_client_core::cli_import::jwt_claims(&self.key))
            .flatten()
            .and_then(|claims| {
                claims["https://api.openai.com/auth"]["chatgpt_plan_type"]
                    .as_str()
                    .filter(|s| {
                        s.len() <= 40
                            && s.bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                    })
                    .map(str::to_owned)
            })
            .or_else(|| {
                self.antigravity
                    .as_ref()
                    .and_then(|c| c.quota_snapshot.as_ref())
                    .and_then(|q| q.tier.clone())
            });

        let antigravity_meta = self.antigravity.as_ref().map(|c| {
            let pool_quota = pool
                .and_then(|p| p.account_state(&self.id))
                .and_then(|a| a.quota_snapshot);
            let effective_quota = match (pool_quota.as_ref(), c.quota_snapshot.as_ref()) {
                (Some(pq), Some(cq)) => {
                    if pq.updated_at > cq.updated_at
                        || (pq.updated_at == cq.updated_at
                            && pq.remaining_fraction.len() > cq.remaining_fraction.len())
                    {
                        Some(pq)
                    } else {
                        Some(cq)
                    }
                }
                (Some(pq), None) => Some(pq),
                (None, Some(cq)) => Some(cq),
                (None, None) => None,
            };
            json!({
                "email": c.email,
                "project": c.project,
                "expires_at": c.expires_at,
                "tier": effective_quota
                    .and_then(|q| q.tier.as_deref())
                    .or_else(|| c.quota_snapshot.as_ref().and_then(|q| q.tier.as_deref())),
                "has_refresh": !c.refresh_token.is_empty(),
                "quota_updated_at": effective_quota.map(|q| q.updated_at),
                "remaining_fraction": effective_quota
                    .filter(|q| !q.remaining_fraction.is_empty())
                    .map(|q| &q.remaining_fraction),
                "model_resets": effective_quota
                    .filter(|q| !q.model_resets.is_empty())
                    .map(|q| &q.model_resets),
            })
        });

        let claude_meta = self.claude_oauth.as_ref().map(|c| {
            json!({
                "email": c.email,
                "account_id": c.account_id,
                "org_id": c.org_id,
                "expires_at": c.expires_at,
                "has_refresh": !c.refresh_token.is_empty(),
            })
        });

        let pool_health = pool.map(|p| {
            let acct = p.account_state(&self.id);
            let auth_failed = acct.as_ref().is_some_and(|a| a.auth_failed);
            let acct_cd = acct
                .as_ref()
                .and_then(|a| a.account_cooldown_until.filter(|t| *t > now));
            let earliest_lane_cd = acct.as_ref().and_then(|a| {
                a.lanes
                    .values()
                    .filter_map(|l| l.cooldown_until.filter(|t| *t > now))
                    .min()
            });
            let cooldown_until = acct_cd.or(earliest_lane_cd);
            let status = if !self.enabled {
                "disabled"
            } else if auth_failed {
                "auth_failed"
            } else if cooldown_until.is_some() {
                "cooldown"
            } else {
                "healthy"
            };
            json!({
                "status": status,
                "auth_failed": auth_failed,
                "cooldown_until": cooldown_until,
                "retry_after_secs": cooldown_until.map(|t| (t - now).max(1)),
                "in_use": acct.as_ref().map(|a| a.in_use).unwrap_or(0),
            })
        });

        let has_cat_relay_key = matches!(
            &self.network_policy.mode,
            EgressMode::CatRelay {
                auth_key_ref: Some(key_ref),
                ..
            } if crate::cat_relay::is_valid_cat_relay_key_ref(key_ref)
        );

        let canary = proxy_clients.and_then(|c| c.last_canary_for_policy(&self.network_policy));
        let quota_snapshot = if self.is_claude_oauth() {
            pool.and_then(|p| p.claude_quota(&self.id))
                .map(|q| q.effective_view(now))
        } else {
            pool.and_then(|p| p.codex_quota(&self.id))
                .map(|q| q.effective_view(now))
        };
        let market_quota_reserved = self.is_codex_oauth()
            && pool
                .zip(quota_guard)
                .is_some_and(|(p, g)| p.is_market_quota_reserved(&self.id, g, now));

        let source_kind = self.market_source_kind();
        let upstream_origin = self.normalized_origin();

        let (has_cat_key, cat_key_masked) = if self.protocol == Protocol::CatPlatform {
            let key_ref = match self.cat_key_mode {
                CatKeyMode::Global => crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF.to_owned(),
                CatKeyMode::Override => cat_platform_key_ref(&self.id),
            };
            let stored = keychain::get(&key_ref)
                .ok()
                .flatten()
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty());
            let masked = stored
                .as_deref()
                .and_then(crate::cat_relay::mask_api_key);
            (stored.is_some(), masked)
        } else {
            (false, None)
        };

        let private_bridge_ineligible_reason = if let Some(ctx) = origin_ctx {
            check_private_bridge_origin_with_ctx(self, ctx)
                .err()
                .map(|e| e.to_string())
        } else if self.protocol == Protocol::CatPlatform {
            Some(ERR_CAT_PLATFORM_LOCAL_ONLY.to_owned())
        } else {
            None
        };
        let private_bridge_eligible = private_bridge_ineligible_reason.is_none();

        json!({
            "plan": plan,
            "id": self.id,
            "label": self.label,
            "base": self.base.as_str(),
            "protocol": self.protocol,
            "wire": self.protocol.wire(),
            "oauth": self.oauth.is_some() || self.antigravity.is_some() || self.claude_oauth.is_some(),
            "offer_provider": self.offer_provider(),
            "source_kind": source_kind.as_str(),
            "upstream_origin": upstream_origin,
            "models": models,
            "network_policy": redacted_network_policy(&self.network_policy),
            "has_cat_relay_key": has_cat_relay_key,
            "cat_key_mode": self.cat_key_mode,
            "has_cat_key": has_cat_key,
            "cat_key_masked": cat_key_masked,
            "private_bridge_enabled": self.private_bridge_enabled && private_bridge_eligible,
            "private_bridge_eligible": private_bridge_eligible,
            "private_bridge_ineligible_reason": private_bridge_ineligible_reason,
            "enabled": self.enabled,
            "antigravity_meta": antigravity_meta,
            "claude_meta": claude_meta,
            "pool_health": pool_health,
            "quota_snapshot": quota_snapshot,
            "market_quota_reserved": market_quota_reserved,
            "egress_ip": canary.as_ref().map(|c| c.ip.as_str()),
            "egress_loc": canary.as_ref().map(|c| c.loc.as_str()),
        })
    }

    pub(crate) fn offer_provider(&self) -> &'static str {
        if self.is_codex_oauth() {
            "codex"
        } else {
            self.protocol.offer_provider()
        }
    }

    async fn http_client(&self, app: &App, config: &Config, streaming: bool) -> Result<Client> {
        self.http_client_with_token(app, config, streaming, None)
            .await
    }

    async fn http_client_with_token(
        &self,
        app: &App,
        config: &Config,
        streaming: bool,
        cat_token: Option<&str>,
    ) -> Result<Client> {
        if self.protocol.is_gemini_family()
            || self.oauth.is_some()
            || self.claude_oauth.is_some()
            || !matches!(self.network_policy.mode, EgressMode::InheritWorkspace)
        {
            return app
                .client_for_policy_with_token(&self.network_policy, config, streaming, cat_token)
                .await
                .map_err(|e| anyhow!("网络出口配置无效：{e}"));
        }
        client(config, &self.base)
    }

    async fn discover(&self, app: &App, config: &Config) -> Result<Vec<String>> {
        self.discover_with_token(app, config, None).await
    }

    async fn discover_with_token(
        &self,
        app: &App,
        config: &Config,
        cat_token: Option<&str>,
    ) -> Result<Vec<String>> {
        if self.is_claude_oauth() {
            return claude::discover_models(app, self, cat_token).await;
        }
        if self.is_codex_oauth() {
            return codex::discover(app, self, config).await;
        }
        if matches!(self.protocol, Protocol::Antigravity) {
            let endpoints = app.antigravity_endpoints().await;
            let catalog = antigravity::discover_catalog(app, self, &endpoints).await?;
            return Ok(catalog.models);
        }
        if matches!(self.protocol, Protocol::GeminiApiKey) {
            let http = app
                .client_for_policy_with_token(&self.network_policy, config, false, cat_token)
                .await
                .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
            let raw = gemini::discover(self, &http).await?;
            if let Some(provider) = self.official_catalog_provider() {
                let catalog = crate::pricing::ensure_hydrated(app).await;
                return Ok(catalog.filter_and_sort_official_models(provider, raw));
            }
            return Ok(raw);
        }
        if matches!(self.protocol, Protocol::Ollama) {
            return crate::ollama::discover(&crate::ollama::origin(&self.base)?)
                .await
                .context("工作区无法读取 Ollama 的模型列表。请确认服务已启动，再检查地址。");
        }
        let url = Url::parse(&self.base)?.join("models")?;
        let host = url.host_str().unwrap_or_default();
        let local = local_service_host(host) || host.ends_with(".local");
        let http = self.http_client_with_token(app, config, false, cat_token).await?;
        let response = self
            .protocol
            .authenticate(http.get(url), &self.key)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|error| {
                let cause = std::error::Error::source(&error);
                let network_error = std::iter::successors(cause, |&e| e.source())
                    .filter_map(|e| e.downcast_ref::<std::io::Error>())
                    .any(|e| {
                        matches!(
                            e.kind(),
                            std::io::ErrorKind::ConnectionRefused
                                | std::io::ErrorKind::ConnectionReset
                                | std::io::ErrorKind::TimedOut
                                | std::io::ErrorKind::NetworkUnreachable
                                | std::io::ErrorKind::HostUnreachable
                                | std::io::ErrorKind::PermissionDenied
                        )
                    });
                if local && (error.is_timeout() || network_error) {
                    anyhow!(LocalServiceUnavailable)
                } else {
                    anyhow!("工作区无法连接此服务")
                }
            })?;
        if matches!(
            response.status(),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
        ) {
            return Err(anyhow!(
                "服务拒绝了 API Key。请检查密钥是否有效，以及是否有读取模型的权限。"
            ));
        }
        ensure!(
            response.status().is_success(),
            "读取模型列表失败（HTTP {}）",
            response.status().as_u16()
        );
        let mut stream = response.bytes_stream();
        let mut data = Vec::new();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| anyhow!("模型列表读取失败"))?;
            ensure!(
                data.len() + chunk.len() <= MAX_CATALOG_BYTES,
                "模型列表过大"
            );
            data.extend_from_slice(&chunk);
        }
        let listing: Value = serde_json::from_slice(&data)
            .map_err(|_| anyhow!("服务返回的模型列表格式不受支持"))?;
        let mut models: Vec<String> = listing["data"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|row| row["id"].as_str())
            .filter(|id| !id.is_empty() && id.len() <= 256)
            .map(str::to_owned)
            .collect();
        models.sort_unstable();
        models.dedup();
        ensure!(!models.is_empty(), "此来源未返回可用模型");
        if let Some(provider) = self.official_catalog_provider() {
            let catalog = crate::pricing::ensure_hydrated(app).await;
            return Ok(catalog.filter_and_sort_official_models(provider, models));
        }
        Ok(models)
    }
}

pub(crate) fn views_with_context(
    pool: &ConnectionPool,
    proxy_clients: Option<&ProxyClientCache>,
    quota_guard: Option<&crate::config::QuotaGuardConfig>,
    now: i64,
) -> Result<Vec<Value>> {
    let entries = saved()?;
    let aliases = compute_readable_aliases(&entries);
    Ok(entries
        .iter()
        .map(|c| {
            c.view_with_context_origin_and_aliases(
                Some(pool),
                proxy_clients,
                quota_guard,
                None,
                Some(&aliases),
                None,
                now,
            )
        })
        .collect())
}

pub(crate) async fn views_for_app_with_entries(
    app: &App,
    cfg: &Config,
    entries: &[Connection],
    host_header: Option<&str>,
) -> Vec<Value> {
    let origin_ctx = build_private_bridge_origin_ctx(app, cfg, host_header).await;
    let pricing = app.pricing.read().await.clone();
    let now_ts = crate::state::now();
    let aliases = compute_readable_aliases(entries);
    entries
        .iter()
        .map(|c| {
            c.view_with_context_origin_and_aliases(
                Some(&app.connection_pool),
                Some(&app.proxy_clients),
                Some(&cfg.quota_guard),
                Some(&origin_ctx),
                Some(&aliases),
                Some(&pricing),
                now_ts,
            )
        })
        .collect()
}

pub(crate) async fn views_for_app(app: &App, host_header: Option<&str>) -> Result<Vec<Value>> {
    let cfg = app.config.read().await.clone();
    let entries = saved()?;
    Ok(views_for_app_with_entries(app, &cfg, &entries, host_header).await)
}

pub(crate) async fn list(
    State(app): State<Arc<App>>,
    headers: axum::http::HeaderMap,
) -> Response {
    let host_header = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    match views_for_app(&app, host_header.as_deref()).await {
        Ok(connections) => Json(json!({"connections":connections})).into_response(),
        Err(error) => failure(StatusCode::INTERNAL_SERVER_ERROR, error),
    }
}

#[derive(Debug)]
struct LocalServiceUnavailable;

impl std::fmt::Display for LocalServiceUnavailable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("工作区暂时无法连接本地服务")
    }
}

impl std::error::Error for LocalServiceUnavailable {}

#[derive(Default, Deserialize)]
pub(crate) struct ConnectionTest {
    #[serde(default)]
    probe_only: bool,
}

pub(crate) async fn connect(
    State(app): State<Arc<App>>,
    Query(test): Query<ConnectionTest>,
    Json(input): Json<ConnectionInput>,
) -> Response {
    test_and_save(&app, None, input, test).await
}

pub(crate) async fn update(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    Query(test): Query<ConnectionTest>,
    Json(input): Json<ConnectionInput>,
) -> Response {
    test_and_save(&app, Some(id), input, test).await
}

async fn test_and_save(app: &App, id: Option<String>, input: ConnectionInput, test: ConnectionTest) -> Response {
    match if test.probe_only {
        tested_connection(app, id, input)
            .await
            .map(|(connection, _, _)| connection)
    } else {
        save_connection(app, id, input).await
    } {
        Ok(connection) => {
            if !test.probe_only && connection.protocol != Protocol::CatPlatform {
                crate::gateway::sync_private_offers_now(app).await;
            }
            Json(connection.view_with_pool(Some(&app.connection_pool), crate::state::now())).into_response()
        }
        Err(error) if error.is::<LocalServiceUnavailable>() => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({"error":{"code":"local_service_unreachable","message":error.to_string()}})),
        ).into_response(),
        Err(error) => failure(StatusCode::BAD_REQUEST, error),
    }
}

pub(crate) fn merge_network_policy(
    incoming: Option<AccountNetworkPolicy>,
    original: Option<&Connection>,
) -> AccountNetworkPolicy {
    match (incoming, original) {
        (Some(mut policy), orig_opt) => {
            match &mut policy.mode {
                EgressMode::DedicatedProxy { proxy_url: inc_url } => {
                    if let Some(EgressMode::DedicatedProxy { proxy_url: orig_url }) =
                        orig_opt.map(|o| &o.network_policy.mode)
                    {
                        if inc_url.trim() == redact_proxy_url(orig_url) {
                            *inc_url = orig_url.clone();
                        }
                    }
                }
                EgressMode::CatRelay {
                    gateway_url,
                    region,
                    account_slot,
                    auth_key_ref,
                } => {
                    if let Ok(normalized) = crate::cat_relay::validate_gateway_url(gateway_url) {
                        *gateway_url = normalized;
                    } else {
                        *gateway_url = gateway_url.trim().to_owned();
                    }
                    if let Ok(normalized_region) =
                        crate::cat_relay::normalize_region(region.as_deref())
                    {
                        *region = normalized_region;
                    }
                    *account_slot = account_slot
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned);
                    // NEVER trust a client-supplied keychain key reference.
                    *auth_key_ref = orig_opt.and_then(|orig| match &orig.network_policy.mode {
                        EgressMode::CatRelay {
                            auth_key_ref: Some(orig_ref),
                            ..
                        } if crate::cat_relay::is_valid_cat_relay_key_ref(orig_ref) => {
                            Some(orig_ref.clone())
                        }
                        _ => None,
                    });
                }
                EgressMode::Direct | EgressMode::InheritWorkspace => {}
            }
            policy
        }
        (None, Some(orig)) => orig.network_policy.clone(),
        (None, None) => AccountNetworkPolicy::default(),
    }
}

async fn tested_connection(
    app: &App,
    id: Option<String>,
    input: ConnectionInput,
) -> Result<(Connection, Option<Connection>, Option<String>)> {
    let original = id
        .as_ref()
        .map(|id| {
            saved()?
                .into_iter()
                .find(|entry| entry.id == *id)
                .context("来源已移除")
        })
        .transpose()?;

    let label = input.label.trim();
    ensure!(
        !label.is_empty() && label.chars().count() <= 64,
        "来源名称须为 1–64 个字符"
    );

    let config = app.config.read().await.clone();
    let network_policy = merge_network_policy(input.network_policy, original.as_ref());
    let cat_relay_key = validate_cat_relay_key_input(input.cat_relay_key.as_deref())?;

    if input.protocol == Protocol::CatPlatform {
        ensure!(
            original
                .as_ref()
                .is_none_or(|c| c.protocol == Protocol::CatPlatform),
            "无法将已有来源修改为 CAT 平台类型，请直接添加新的 CAT 平台来源"
        );
        ensure!(
            !matches!(network_policy.mode, EgressMode::CatRelay { .. }),
            "CAT 平台来源禁止使用固定出口，避免重复转发"
        );
        let (default_gw, _, _) = app.resolve_global_cat_relay(&config).await;
        let base_raw = input.base.trim();
        let origin = if base_raw.is_empty() {
            default_gw
        } else {
            crate::cat_relay::validate_gateway_url(base_raw).map_err(anyhow::Error::msg)?
        };
        let cat_key_mode = input
            .cat_key_mode
            .or_else(|| original.as_ref().map(|c| c.cat_key_mode))
            .unwrap_or(CatKeyMode::Global);
        let override_secret = if cat_key_mode == CatKeyMode::Override {
            let trimmed = input.key.trim();
            if !trimmed.is_empty() {
                ensure!(
                    trimmed.len() <= 4096 && trimmed.bytes().all(|b| b.is_ascii_graphic()),
                    "CAT API Key 格式无效"
                );
                Some(trimmed.to_owned())
            } else {
                ensure!(
                    original
                        .as_ref()
                        .is_some_and(|old| old.base == origin && old.cat_key_mode == CatKeyMode::Override),
                    "新建 CAT 平台来源或更换网关地址时请填写有效的 CAT API Key"
                );
                None
            }
        } else {
            None
        };
        let enabled = input
            .enabled
            .or_else(|| original.as_ref().map(|c| c.enabled))
            .unwrap_or(true);
        let mut connection = Connection {
            id: id.unwrap_or_else(|| Uuid::new_v4().simple().to_string()),
            label: label.to_owned(),
            base: origin.clone(),
            protocol: Protocol::CatPlatform,
            models: vec![],
            // NEVER store plaintext CAT buyer key in Connection.key!
            key: String::new(),
            oauth: None,
            antigravity: None,
            claude_oauth: None,
            network_policy: AccountNetworkPolicy {
                mode: EgressMode::Direct,
                strict_egress_lock: false,
                ip_probe_url: None,
            },
            enabled,
            private_bridge_enabled: false,
            cat_models: vec![],
            cat_key_mode,
        };
        let api_key =
            resolve_cat_platform_key(app, &connection, &config, override_secret.as_deref()).await?;
        let (cat_models, _) = discover_cat_models(&origin, &api_key).await?;
        connection.models = cat_models.iter().map(|m| m.model.clone()).collect();
        connection.cat_models = cat_models;
        return Ok((connection, original, override_secret));
    }
    ensure!(
        original
            .as_ref()
            .is_none_or(|c| c.protocol != Protocol::CatPlatform),
        "无法更改 CAT 平台来源的协议类型"
    );

    app.resolve_effective_proxy_url_with_token(&network_policy, &config, cat_relay_key.as_deref())
        .await
        .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;

    // Updating an existing Claude OAuth connection's metadata/proxy/enabled state
    // preserves OAuth tokens & discovered models without triggering re-auth.
    if let Some(orig) = original.as_ref().filter(|c| c.is_claude_oauth()) {
        ensure!(
            input.protocol == Protocol::Messages,
            "无法更改 Claude OAuth 来源的协议类型"
        );
        let mut updated = orig.clone();
        updated.label = label.to_owned();
        updated.network_policy = network_policy;
        if let Some(enabled) = input.enabled {
            updated.enabled = enabled;
        }
        return Ok((updated, Some(orig.clone()), cat_relay_key));
    }

    // Updating an existing Codex OAuth connection's metadata/proxy/enabled state
    // preserves OAuth tokens & discovered models without triggering re-auth.
    if let Some(orig) = original.as_ref().filter(|c| c.is_codex_oauth()) {
        ensure!(
            input.protocol == Protocol::Responses,
            "无法更改 Codex OAuth 来源的协议类型"
        );
        let mut updated = orig.clone();
        updated.label = label.to_owned();
        updated.network_policy = network_policy;
        if let Some(enabled) = input.enabled {
            updated.enabled = enabled;
        }
        return Ok((updated, Some(orig.clone()), cat_relay_key));
    }

    // Updating an existing Antigravity connection's metadata/proxy/enabled state
    // preserves OAuth tokens & cached project without triggering re-auth or extra Google calls.
    if input.protocol == Protocol::Antigravity {
        let orig = original
            .clone()
            .filter(|c| c.protocol == Protocol::Antigravity)
            .context("请通过 Antigravity OAuth 登录流程添加来源")?;
        let mut updated = orig.clone();
        updated.label = label.to_owned();
        updated.network_policy = network_policy;
        if let Some(enabled) = input.enabled {
            updated.enabled = enabled;
        }
        return Ok((updated, Some(orig), cat_relay_key));
    }
    ensure!(
        original
            .as_ref()
            .is_none_or(|c| c.protocol != Protocol::Antigravity),
        "无法更改 Antigravity OAuth 来源的协议类型"
    );

    let base: String = if input.protocol == Protocol::Ollama {
        crate::ollama::origin(&input.base)?.into()
    } else if input.protocol == Protocol::GeminiApiKey {
        gemini::normalize_base(&input.base)?
    } else {
        base_url(&input.base)?.into()
    };

    let local = matches!(input.protocol, Protocol::Ollama);
    let loopback_key_optional = matches!(
        input.protocol,
        Protocol::ChatCompletions | Protocol::Responses | Protocol::Messages
    ) && is_loopback_base_url(&base);
    let key = if local {
        ""
    } else if input.key.trim().is_empty() {
        original
            .as_ref()
            .filter(|old| old.base == base && old.protocol == input.protocol)
            .map(|old| old.key.as_str())
            .unwrap_or("")
    } else {
        input.key.trim()
    };
    let key_valid = key.len() <= 4096 && key.bytes().all(|b| b.is_ascii_graphic());
    ensure!(
        local
            || (loopback_key_optional && (key.is_empty() || key_valid))
            || (!key.is_empty() && key_valid),
        "请输入有效的 API Key"
    );
    let enabled = input
        .enabled
        .or_else(|| original.as_ref().map(|c| c.enabled))
        .unwrap_or(true);
    let preserve_private_bridge = original
        .as_ref()
        .is_some_and(|old| old.private_bridge_enabled && old.base == base && old.protocol == input.protocol);
    let mut connection = Connection {
        id: id.unwrap_or_else(|| Uuid::new_v4().simple().to_string()),
        label: label.to_owned(),
        base,
        protocol: input.protocol,
        models: vec![],
        key: key.to_owned(),
        oauth: None,
        antigravity: None,
        claude_oauth: None,
        network_policy,
        enabled,
        private_bridge_enabled: preserve_private_bridge,
        cat_models: vec![],
        cat_key_mode: CatKeyMode::Global,
    };
    connection.models = connection
        .discover_with_token(app, &config, cat_relay_key.as_deref())
        .await?;
    Ok((connection, original, cat_relay_key))
}

async fn save_connection(
    app: &App,
    id: Option<String>,
    input: ConnectionInput,
) -> Result<Connection> {
    let (mut connection, original, extra_secret) = tested_connection(app, id, input).await?;
    let _guard = app.connection_setup.lock().await;
    let mut connections = saved()?;
    let mut staged_secret: Option<(String, String)> = None;
    let mut cleanup_keys: Vec<String> = Vec::new();
    if connection.protocol == Protocol::CatPlatform {
        connection.key.clear();
        connection.private_bridge_enabled = false;
        cleanup_keys.push(crate::cat_relay::cat_relay_key_ref(&connection.id));
        match connection.cat_key_mode {
            CatKeyMode::Override => {
                if let Some(secret) = extra_secret {
                    staged_secret = Some((cat_platform_key_ref(&connection.id), secret));
                }
            }
            CatKeyMode::Global => {
                cleanup_keys.push(cat_platform_key_ref(&connection.id));
            }
        }
    } else if let EgressMode::CatRelay {
        ref mut auth_key_ref,
        ..
    } = connection.network_policy.mode
    {
        if let Some(secret) = extra_secret {
            let key_ref = crate::cat_relay::cat_relay_key_ref(&connection.id);
            *auth_key_ref = Some(key_ref.clone());
            staged_secret = Some((key_ref, secret));
        }
    } else {
        cleanup_keys.push(crate::cat_relay::cat_relay_key_ref(&connection.id));
    }
    let mut endpoint_changed = false;
    let mut became_disabled = false;
    let mut private_bridge_affected = connection.private_bridge_enabled;
    if let Some(original) = original {
        let prior = connections
            .iter_mut()
            .find(|entry| entry.id == original.id)
            .context("来源已移除")?;
        ensure!(
            same_settings(prior, &original),
            "来源配置已更改，请重新打开编辑页"
        );
        endpoint_changed = prior.base != connection.base || prior.protocol != connection.protocol;
        became_disabled = prior.enabled && !connection.enabled;
        if endpoint_changed {
            connection.private_bridge_enabled = false;
        }
        private_bridge_affected =
            prior.private_bridge_enabled || connection.private_bridge_enabled;
        *prior = connection.clone();
    } else {
        ensure!(connections.len() < 128, "最多保存 128 个模型来源");
        connections.push(connection.clone());
    }
    let prior_secret = if let Some((ref key_ref, ref secret)) = staged_secret {
        let prev = keychain::get(key_ref).ok().flatten();
        keychain::set(key_ref, secret)?;
        Some((key_ref.clone(), prev))
    } else {
        None
    };
    if let Err(err) = persist(&connections) {
        if let Some((key_ref, prev)) = prior_secret {
            match prev {
                Some(old) => {
                    let _ = keychain::set(&key_ref, &old);
                }
                None => {
                    let _ = keychain::delete(&key_ref);
                }
            }
        }
        return Err(err);
    }
    if connection.protocol == Protocol::CatPlatform {
        app.cat_catalog_gen
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
    for key_ref in cleanup_keys {
        let _ = keychain::delete(&key_ref);
    }
    drop(_guard);
    if endpoint_changed || became_disabled {
        let disabled_models = disable_offers_for_connection(app, &connection.id).await?;
        let ctx = if became_disabled {
            "disable_connection"
        } else {
            "edit_connection"
        };
        app.disable_gateway_quotes(disabled_models, ctx).await;
    }
    if private_bridge_affected {
        app.private_offers_changed.notify_one();
    }
    Ok(connection)
}

/// Auto-provision a default `CAT 平台` connection reusing the global CAT API Key
/// when no `cat_platform` connection exists yet, and trigger a best-effort
/// non-blocking catalog refresh. Never fails saving the global key on transient
/// network errors.
pub(crate) async fn ensure_default_cat_platform_connection(
    app: &Arc<App>,
    gateway_url: &str,
) -> Result<Option<String>> {
    let origin =
        crate::cat_relay::validate_gateway_url(gateway_url).map_err(anyhow::Error::msg)?;
    let _guard = app.connection_setup.lock().await;
    let mut entries = saved()?;
    if entries
        .iter()
        .any(|entry| entry.protocol == Protocol::CatPlatform)
    {
        return Ok(None);
    }
    if entries.len() >= 128 {
        return Ok(None);
    }
    let connection = Connection {
        id: Uuid::new_v4().simple().to_string(),
        label: "CAT 平台".to_owned(),
        base: origin,
        protocol: Protocol::CatPlatform,
        models: vec![],
        key: String::new(),
        oauth: None,
        antigravity: None,
        claude_oauth: None,
        network_policy: AccountNetworkPolicy {
            mode: EgressMode::Direct,
            strict_egress_lock: false,
            ip_probe_url: None,
        },
        enabled: true,
        private_bridge_enabled: false,
        cat_models: vec![],
        cat_key_mode: CatKeyMode::Global,
    };
    let conn_id = connection.id.clone();
    entries.push(connection);
    persist(&entries)?;
    drop(_guard);

    let app_bg = Arc::clone(app);
    let refresh_id = conn_id.clone();
    tokio::spawn(async move {
        if let Err(err) = check_saved(&app_bg, refresh_id.clone()).await {
            tracing::debug!(
                connection_id = %refresh_id,
                error = %err,
                "best-effort initial CAT platform model refresh skipped"
            );
        }
    });
    Ok(Some(conn_id))
}

pub(crate) async fn disable_offers_for_connection(
    app: &App,
    connection_id: &str,
) -> Result<Vec<String>> {
    let _guard = app.mutation.lock().await;
    let mut cfg = app.config.read().await.clone();
    let prefix = format!("connection/{connection_id}/");
    let mut disabled = Vec::new();
    for offer in &mut cfg.offers {
        if offer.enabled && offer.upstream_model.starts_with(&prefix) {
            offer.enabled = false;
            disabled.push(offer.model.clone());
        }
    }
    if !disabled.is_empty() {
        app.save_config_locked(cfg).await?;
    }
    Ok(disabled)
}

#[derive(Deserialize)]
pub(crate) struct ConnectionName {
    label: String,
}

pub(crate) async fn rename(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    Json(input): Json<ConnectionName>,
) -> Response {
    let label = input.label.trim();
    if label.is_empty() || label.chars().count() > 64 {
        return failure(StatusCode::BAD_REQUEST, "来源名称须为 1–64 个字符");
    }
    let _guard = app.connection_setup.lock().await;
    let result = saved().and_then(|mut entries| {
        let entry = entries.iter_mut().find(|entry| entry.id == id).context("来源已移除")?;
        entry.label = label.to_owned();
        let view = entry.view_with_pool(Some(&app.connection_pool), crate::state::now());
        persist(&entries)?;
        Ok(view)
    });
    match result {
        Ok(view) => Json(view).into_response(),
        Err(error) => failure(StatusCode::BAD_REQUEST, error),
    }
}

pub(crate) async fn refresh(State(app): State<Arc<App>>, Path(id): Path<String>) -> Response {
    let conn = match find_by_id(&id) {
        Ok(c) => c,
        Err(err) => return failure(StatusCode::NOT_FOUND, err),
    };
    if conn.protocol == Protocol::CatPlatform {
        return recheck(State(app), Path(id)).await;
    }
    if conn.protocol == Protocol::Antigravity {
        let endpoints = app.antigravity_endpoints().await;
        return match antigravity::ensure_fresh(&app, &id, true, &endpoints).await {
            Ok(updated) => Json(updated.view_with_pool(Some(&app.connection_pool), crate::state::now())).into_response(),
            Err(err) => failure(StatusCode::BAD_REQUEST, format!("{err:#}")),
        };
    }
    if conn.is_claude_oauth() {
        let endpoints = app.claude_oauth_endpoints().await;
        return match claude::ensure_fresh(&app, &id, Some(conn.key.as_str()), &endpoints).await {
            Ok(updated) => Json(updated.view_with_pool(Some(&app.connection_pool), crate::state::now())).into_response(),
            Err(err) => failure(StatusCode::BAD_REQUEST, format!("{err:#}")),
        };
    }
    codex::refresh(State(app), Path(id)).await
}

pub(crate) async fn recheck(State(app): State<Arc<App>>, Path(id): Path<String>) -> Response {
    match check_saved(&app, id).await {
        Ok(connection) => {
            if connection.private_bridge_enabled {
                crate::gateway::sync_private_offers_best_effort(Arc::clone(&app));
            }
            Json(connection.view_with_pool(Some(&app.connection_pool), crate::state::now())).into_response()
        }
        Err(error) => failure(StatusCode::BAD_REQUEST, error),
    }
}

async fn check_saved(app: &App, id: String) -> Result<Connection> {
    let mut connection = saved()?
        .into_iter()
        .find(|entry| entry.id == id)
        .context("来源已移除")?;
    let config = app.config.read().await.clone();
    if connection.protocol == Protocol::CatPlatform {
        let api_key = resolve_cat_platform_key(app, &connection, &config, None).await?;
        let (cat_models, _) = discover_cat_models(&connection.base, &api_key).await?;
        let _guard = app.connection_setup.lock().await;
        let mut entries = saved()?;
        let entry = entries
            .iter_mut()
            .find(|entry| entry.id == id)
            .context("来源已移除")?;
        ensure!(same_settings(entry, &connection), "来源配置已更改，请重新检测");
        let current_config = app.config.read().await.clone();
        let current_key = resolve_cat_platform_key(app, entry, &current_config, None).await?;
        ensure!(current_key == api_key, "来源配置已更改，请重新检测");
        let next_models: Vec<String> = cat_models.iter().map(|m| m.model.clone()).collect();
        let changed = entry.cat_models != cat_models || entry.models != next_models;
        if changed {
            entry.models = next_models;
            entry.cat_models = cat_models;
        }
        let updated = entry.clone();
        if changed {
            persist(&entries)?;
            app.cat_catalog_gen
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        }
        return Ok(updated);
    }
    if connection.protocol == Protocol::Antigravity {
        let endpoints = app.antigravity_endpoints().await;
        let catalog = antigravity::discover_catalog(app, &connection, &endpoints).await?;
        let ts = crate::state::now();
        let _guard = app.connection_setup.lock().await;
        let mut entries = saved()?;
        let entry = entries
            .iter_mut()
            .find(|entry| entry.id == id)
            .context("来源已移除")?;
        entry.models = catalog.models;
        if let Some(cred) = entry.antigravity.as_mut() {
            cred.project = Some(catalog.project);
            cred.project_resolved_at = Some(ts);
            cred.models_cached_at = Some(ts);
            let prev_resets = cred
                .quota_snapshot
                .as_ref()
                .map(|q| {
                    q.model_resets
                        .iter()
                        .filter(|&(_, &reset)| reset > ts)
                        .map(|(k, &v)| (k.clone(), v))
                        .collect()
                })
                .unwrap_or_default();
            let prev_fractions = cred
                .quota_snapshot
                .as_ref()
                .map(|q| q.remaining_fraction.clone())
                .unwrap_or_default();
            let snapshot = antigravity::QuotaSnapshot {
                updated_at: ts,
                tier: catalog
                    .tier
                    .or_else(|| cred.quota_snapshot.as_ref().and_then(|q| q.tier.clone())),
                model_resets: if catalog.model_resets.is_empty() {
                    prev_resets
                } else {
                    catalog.model_resets
                },
                remaining_fraction: if catalog.remaining_fraction.is_empty() {
                    prev_fractions
                } else {
                    catalog.remaining_fraction
                },
            };
            cred.quota_snapshot = Some(snapshot.clone());
            app.connection_pool.update_quota_snapshot(&id, snapshot);
        }
        let was_private = entry.private_bridge_enabled;
        let updated = entry.clone();
        persist(&entries)?;
        drop(_guard);
        let _ = app.connection_pool.persist_state(&app.store).await;
        if was_private {
            app.private_offers_changed.notify_one();
        }
        return Ok(updated);
    }
    if connection.is_claude_oauth() {
        let endpoints = app.claude_oauth_endpoints().await;
        if connection.claude_oauth.is_some() {
            connection = claude::ensure_fresh(app, &id, None, &endpoints).await?;
        }
        let models = claude::discover_models(app, &connection, None).await?;
        let _guard = app.connection_setup.lock().await;
        let mut entries = saved()?;
        let entry = entries
            .iter_mut()
            .find(|entry| entry.id == id)
            .context("来源已移除")?;
        entry.models = models;
        let was_private = entry.private_bridge_enabled;
        let updated = entry.clone();
        persist(&entries)?;
        drop(_guard);
        if was_private {
            app.private_offers_changed.notify_one();
        }
        return Ok(updated);
    }
    if connection.is_codex_oauth() {
        connection = codex::refresh_if_needed(app, &id, false).await?;
    }
    let models = connection.discover(app, &config).await?;
    let _guard = app.connection_setup.lock().await;
    let mut entries = saved()?;
    let entry = entries
        .iter_mut()
        .find(|entry| entry.id == id)
        .context("来源已移除")?;
    ensure!(same_settings(entry, &connection), "来源配置已更改，请重新检测");
    let was_private = entry.private_bridge_enabled;
    connection.models = models;
    *entry = connection.clone();
    persist(&entries)?;
    drop(_guard);
    if was_private {
        app.private_offers_changed.notify_one();
    }
    Ok(connection)
}

fn same_settings(a: &Connection, b: &Connection) -> bool {
    a.base == b.base
        && a.label == b.label
        && a.protocol == b.protocol
        && a.key == b.key
        && a.network_policy == b.network_policy
        && a.enabled == b.enabled
        && a.private_bridge_enabled == b.private_bridge_enabled
        && a.cat_key_mode == b.cat_key_mode
}

pub(crate) async fn remove(State(app): State<Arc<App>>, Path(id): Path<String>) -> Response {
    let result = {
        let _guard = app.connection_setup.lock().await;
        let result = saved().and_then(|mut entries| {
            let had_private = entries
                .iter()
                .any(|entry| entry.id == id && entry.private_bridge_enabled);
            entries.retain(|entry| entry.id != id);
            persist(&entries).map(|()| had_private)
        });
        if result.is_ok() {
            let _ = keychain::delete(&crate::cat_relay::cat_relay_key_ref(&id));
            let _ = keychain::delete(&cat_platform_key_ref(&id));
        }
        result
    };
    match result {
        Ok(had_private) => {
            match disable_offers_for_connection(&app, &id).await {
                Ok(disabled_models) => {
                    app.disable_gateway_quotes(disabled_models, "remove_connection")
                        .await;
                }
                Err(err) => {
                    tracing::warn!(connection_id = %id, error = %err, "failed to disable offers after connection removal");
                }
            }
            if had_private {
                app.private_offers_changed.notify_one();
                crate::gateway::sync_private_offers_best_effort(Arc::clone(&app));
            }
            Json(json!({"ok":true})).into_response()
        }
        Err(error) => failure(StatusCode::INTERNAL_SERVER_ERROR, error),
    }
}

/// Map upstream model names to pinned IDs (when unique) or `pool/<name>` aliases (when offered
/// by 2+ enabled connections) while keeping every pinned `connection/<id>/<hash>` route intact.
///
/// Zero-surprise-billing invariant: `Protocol::CatPlatform` models are emitted ONLY as explicit
/// pinned IDs (`connection/<conn_id>/<sha256(route_id)>`) and NEVER registered as bare names or
/// `pool/<name>` aliases.
pub(crate) fn local_ids_from_entries(
    entries: &[Connection],
    reserved: &std::collections::HashSet<&str>,
) -> (Vec<String>, std::collections::BTreeMap<String, String>) {
    let mut ids = Vec::new();
    let mut aliases = std::collections::BTreeMap::new();
    let mut counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for connection in entries.iter().filter(|c| c.enabled) {
        if connection.protocol == Protocol::CatPlatform {
            for cat_model in &connection.cat_models {
                ids.push(connection.cat_model_id(&cat_model.route_id));
            }
            continue;
        }
        for (index, name) in connection.models.iter().enumerate() {
            let id = connection.model_id(index);
            if !is_model_id(name) && !reserved.contains(name.as_str()) {
                let count = counts.entry(name.clone()).or_insert(0);
                *count += 1;
                if *count == 1 {
                    aliases.insert(name.clone(), id.clone());
                } else {
                    aliases.insert(name.clone(), format!("pool/{name}"));
                }
            }
            ids.push(id);
        }
    }
    (ids, aliases)
}

#[cfg(test)]
pub(crate) fn local_ids(reserved: &std::collections::HashSet<&str>)
    -> (Vec<String>, std::collections::BTreeMap<String, String>)
{
    let entries = saved().unwrap_or_default();
    local_ids_from_entries(&entries, reserved)
}

pub(crate) fn resolve_cat_model(id: &str) -> Result<(Connection, CatModel)> {
    let suffix = id.strip_prefix("connection/").context("模型来源无效")?;
    let (connection_id, _) = suffix.split_once('/').context("模型来源无效")?;
    let connection = saved()?
        .into_iter()
        .find(|entry| entry.id == connection_id)
        .context("模型来源已移除")?;
    ensure!(
        connection.protocol == Protocol::CatPlatform,
        "此来源不属于 CAT 平台"
    );
    let model = connection
        .cat_models
        .iter()
        .find(|m| connection.cat_model_id(&m.route_id) == id)
        .cloned()
        .context("此 CAT 平台来源已不提供该模型")?;
    Ok((connection, model))
}

pub(crate) fn resolve_connection_model(id: &str) -> Result<(Connection, String)> {
    resolve(id)
}

fn resolve_in_entries<'a>(entries: &'a [Connection], id: &str) -> Result<(&'a Connection, String)> {
    let suffix = id.strip_prefix("connection/").context("模型来源无效")?;
    let (connection_id, _) = suffix.split_once('/').context("模型来源无效")?;
    let connection = entries
        .iter()
        .find(|entry| entry.id == connection_id)
        .context("模型来源已移除")?;
    if connection.protocol == Protocol::CatPlatform {
        let model = connection
            .cat_models
            .iter()
            .find(|m| connection.cat_model_id(&m.route_id) == id)
            .map(|m| m.model.clone())
            .context("此 CAT 平台来源已不提供该模型")?;
        return Ok((connection, model));
    }
    let model = connection
        .models
        .iter()
        .enumerate()
        .find(|(index, _)| connection.model_id(*index) == id)
        .map(|(_, model)| model.clone())
        .context("此来源已不提供该模型")?;
    Ok((connection, model))
}

fn resolve(id: &str) -> Result<(Connection, String)> {
    let entries = saved()?;
    let (connection, model) = resolve_in_entries(&entries, id)?;
    Ok((connection.clone(), model))
}

pub(crate) fn is_model_id(id: &str) -> bool {
    id.starts_with("connection/")
}

/// Maps local proxy HTTP paths to canonical ModelCat wire protocol names.
pub(crate) fn wire_for_http_path(path: &str) -> Option<&'static str> {
    match path {
        "/v1/responses" => Some("responses"),
        "/v1/chat/completions" => Some("chat_completions"),
        "/v1/messages" | "/v1/messages/count_tokens" => Some("messages"),
        p if p.starts_with("/v1beta/models") => Some("gemini"),
        _ => None,
    }
}

/// Validated routing scope extracted from `/r/{scope}/v1/...` or `/r/{scope}/v1beta/...` URLs.
///
/// Moving the ModelCat scope from the CLI `model` flag into the gateway `base_url` path
/// lets launched CLIs (`codex`, `claude`, `agy`) pass bare official model slugs such as
/// `gpt-6-luna` without losing strict CAT/pinned isolation or surprise-billing guarantees.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RouteScope {
    /// `/r/auto/...` -> smart cross-pool switching: owned/free first (never silently falling back
    /// to paid CAT on 429/failure), CAT `market_paid` only when model is absent from owned/free.
    Auto,
    /// `/r/my/...` -> `my/<model>` (CAT Platform `self_free`)
    My,
    /// `/r/cat/...` -> `cat/<model>` (single CAT Platform `market_paid`)
    Cat,
    /// `/r/cat/<slug>/...` -> `cat/<slug>/<model>` (disambiguated CAT Platform `market_paid`)
    CatSlug(String),
    /// `/r/cat/<slug>/my/...` -> `cat/<slug>/my/<model>` (disambiguated CAT Platform `self_free`)
    CatSlugMy(String),
    /// `/r/pin/<target>/...` -> `pin/<target>/<model>` (connection slug or raw direct connection ID)
    Pin(String),
}

/// Strictly validate a single `/r/...` scope segment (`slug` or `conn_id`).
///
/// Allows only `[A-Za-z0-9._-]`, length `1..=128`, and explicitly rejects `.`, `..`,
/// and any embedded `..` to prevent path traversal or URI smuggling.
pub(crate) fn is_valid_scope_segment(seg: &str) -> bool {
    !seg.is_empty()
        && seg.len() <= 128
        && seg != "."
        && seg != ".."
        && !seg.contains("..")
        && seg
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// Strictly validate a CAT connection slug inside `/r/cat/<slug>/...` or `/r/cat/<slug>/my/...`.
pub(crate) fn is_valid_cat_scope_slug(seg: &str) -> bool {
    is_valid_scope_segment(seg)
        && !matches!(
            seg,
            "my" | "cat" | "pin" | "pool" | "connection" | "models" | "v1" | "v1beta" | "r"
        )
}

impl RouteScope {
    pub(crate) fn path_prefix(&self) -> String {
        match self {
            Self::Auto => "/r/auto".to_owned(),
            Self::My => "/r/my".to_owned(),
            Self::Cat => "/r/cat".to_owned(),
            Self::CatSlug(slug) => format!("/r/cat/{slug}"),
            Self::CatSlugMy(slug) => format!("/r/cat/{slug}/my"),
            Self::Pin(target) => format!("/r/pin/{target}"),
        }
    }

    pub(crate) fn is_cat_scope(&self) -> bool {
        !matches!(self, Self::Pin(_) | Self::Auto)
    }

    /// Extract the bare model slug for a request arriving under this `RouteScope`.
    ///
    /// - Bare models (no ModelCat prefix) are returned as-is (`Some(bare)`).
    /// - Models redundantly carrying THIS EXACT scope's prefix (e.g. `my/gpt-6-luna` on `/r/my`)
    ///   have that matching prefix stripped (`Some(bare)`).
    /// - Models carrying ANY OTHER ModelCat prefix (`cat/...` on `/r/my`, `my/...` on `/r/cat`,
    ///   `pin/other/...` on `/r/pin/work`, `connection/...`, `pool/...`) return `None` so callers
    ///   fail closed with 404 — never escaping the URL's billing/account scope.
    pub(crate) fn extract_scoped_bare_model<'a>(&self, raw_model: &'a str) -> Option<&'a str> {
        let trimmed = raw_model.trim();
        if trimmed.is_empty() {
            return None;
        }
        if matches!(self, Self::Auto) {
            if is_model_id(trimmed)
                || is_readable_alias_prefix(trimmed)
                || trimmed.starts_with("pool/")
            {
                return None;
            }
            return Some(trimmed);
        }
        let own_prefix = match self {
            Self::Auto => unreachable!(),
            Self::My => "my/".to_owned(),
            Self::Cat => "cat/".to_owned(),
            Self::CatSlug(slug) => format!("cat/{slug}/"),
            Self::CatSlugMy(slug) => format!("cat/{slug}/my/"),
            Self::Pin(target) => format!("pin/{target}/"),
        };
        if let Some(rest) = trimmed.strip_prefix(&own_prefix) {
            if matches!(self, Self::CatSlug(_)) && rest.starts_with("my/") {
                return None;
            }
            if matches!(self, Self::Cat)
                && rest
                    .split_once('/')
                    .is_some_and(|(_, tail)| tail.starts_with("my/"))
            {
                return None;
            }
            return (!rest.is_empty()).then_some(rest);
        }
        if is_model_id(trimmed)
            || is_readable_alias_prefix(trimmed)
            || trimmed.starts_with("pool/")
        {
            return None;
        }
        Some(trimmed)
    }
}

#[derive(Clone, Debug)]
struct ReadableAliasTarget {
    canonical_id: String,
    wire: String,
    enabled: bool,
    scope: RouteScope,
    conn_slug: String,
    cat_source: Option<CatModelSource>,
    bare_model: String,
    auto_model: String,
}

impl ReadableAliasTarget {
    fn matches_scope(&self, scope: &RouteScope) -> bool {
        match scope {
            RouteScope::Auto => true,
            RouteScope::My => self.scope == RouteScope::My,
            RouteScope::Cat => self.scope == RouteScope::Cat,
            RouteScope::CatSlug(slug) => {
                self.cat_source == Some(CatModelSource::MarketPaid) && self.conn_slug == *slug
            }
            RouteScope::CatSlugMy(slug) => {
                self.cat_source == Some(CatModelSource::SelfFree) && self.conn_slug == *slug
            }
            RouteScope::Pin(pin_target) => {
                self.cat_source.is_none() && self.conn_slug == *pin_target
            }
        }
    }
}

/// Deterministic, human-readable CLI model aliases for all saved connections.
///
/// - CAT Platform `self_free`: `my/<model>` (or `cat/<slug>/my/<model>` when ambiguous)
/// - CAT Platform `market_paid`: `cat/<model>` (or `cat/<slug>/<model>` when ambiguous)
///   — NEVER bare `<model>` so the zero-surprise-billing invariant stays strictly intact
/// - Pinned direct connections: `pin/<slug>/<model>`
///
/// Legacy `connection/<id>/<sha256>` IDs remain the canonical internal IDs and continue
/// to be accepted everywhere for 100% backward compatibility.
pub(crate) struct ReadableModelAliases {
    by_canonical_id: std::collections::HashMap<String, String>,
    by_alias: std::collections::HashMap<String, Vec<ReadableAliasTarget>>,
}

impl ReadableModelAliases {
    pub(crate) fn alias_for_id(&self, canonical_id: &str) -> Option<&str> {
        self.by_canonical_id.get(canonical_id).map(String::as_str)
    }

    pub(crate) fn scope_and_bare_for_id(&self, canonical_id: &str) -> Option<(String, &str)> {
        let alias = self.by_canonical_id.get(canonical_id)?;
        let target = self
            .by_alias
            .get(alias)?
            .iter()
            .find(|t| t.canonical_id == canonical_id)?;
        Some((target.scope.path_prefix(), target.bare_model.as_str()))
    }

    pub(crate) fn auto_model_for_id(&self, canonical_id: &str) -> Option<&str> {
        let alias = self.by_canonical_id.get(canonical_id)?;
        let target = self
            .by_alias
            .get(alias)?
            .iter()
            .find(|t| t.canonical_id == canonical_id)?;
        Some(target.auto_model.as_str())
    }

    pub(crate) fn resolve(&self, alias: &str, expected_wire: Option<&str>) -> Option<&str> {
        let targets = self.by_alias.get(alias)?;
        if targets.len() == 1 {
            return Some(targets[0].canonical_id.as_str());
        }
        if let Some(wire) = expected_wire {
            if let Some(hit) = targets.iter().find(|t| t.enabled && t.wire == wire) {
                return Some(hit.canonical_id.as_str());
            }
            if let Some(hit) = targets.iter().find(|t| t.wire == wire) {
                return Some(hit.canonical_id.as_str());
            }
        }
        targets
            .iter()
            .find(|t| t.enabled)
            .or_else(|| targets.first())
            .map(|t| t.canonical_id.as_str())
    }
}

fn slugify_connection_label(label: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in label.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if (ch == '-' || ch == '_' || ch == '.' || ch.is_whitespace())
            && !out.is_empty()
            && !prev_dash
        {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 20 {
            break;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out
}

fn sanitized_connection_id_prefix(id: &str, max_len: usize) -> String {
    let clean: String = id
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .map(|ch| ch.to_ascii_lowercase())
        .take(max_len)
        .collect();
    if clean.is_empty() {
        "0".to_owned()
    } else {
        clean
    }
}

fn protocol_short_slug(conn: &Connection) -> &'static str {
    match conn.protocol {
        Protocol::CatPlatform => "cat",
        Protocol::Antigravity => "agy",
        Protocol::GeminiApiKey => "gemini",
        Protocol::Messages => {
            if conn.is_claude_oauth() {
                "claude"
            } else {
                "anthropic"
            }
        }
        Protocol::Responses => {
            if conn.is_codex_oauth() {
                "codex"
            } else {
                "openai"
            }
        }
        Protocol::ChatCompletions => "openai",
        Protocol::Ollama => "ollama",
    }
}

fn is_reserved_slug(slug: &str) -> bool {
    matches!(
        slug,
        "my" | "cat" | "pin" | "pool" | "connection" | "models" | "v1" | "v1beta" | "r" | "auto"
    )
}

fn is_clean_cli_model_name(name: &str, is_gemini: bool) -> bool {
    if name.is_empty() || name.len() > 160 {
        return false;
    }
    if name
        .split('/')
        .any(|seg| seg.is_empty() || seg == "." || seg == "..")
    {
        return false;
    }
    name.bytes().all(|b| {
        !b.is_ascii_control()
            && !b.is_ascii_whitespace()
            && b != b'?'
            && b != b'#'
            && b != b'%'
            && b != b'\\'
            && (!is_gemini || b != b':')
    })
}

pub(crate) fn is_readable_alias_prefix(alias: &str) -> bool {
    alias.starts_with("my/") || alias.starts_with("cat/") || alias.starts_with("pin/")
}

fn short_route_hash(seed: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = format!("{:x}", Sha256::digest(seed.as_bytes()));
    digest[..6].to_owned()
}

fn compute_connection_slugs(entries: &[Connection]) -> std::collections::HashMap<String, String> {
    use std::collections::{HashMap, HashSet};

    let mut base_slugs: Vec<(String, String, bool)> = Vec::with_capacity(entries.len());
    let mut base_counts: HashMap<String, usize> = HashMap::new();

    for conn in entries {
        let mut raw = slugify_connection_label(&conn.label);
        if conn.protocol == Protocol::CatPlatform {
            if raw == "cat" {
                raw.clear();
            } else if let Some(stripped) = raw.strip_prefix("cat-") {
                raw = stripped.to_owned();
            }
        }
        let short_id = sanitized_connection_id_prefix(&conn.id, 6);
        let (base, already_has_id) = if raw.is_empty() {
            if conn.protocol == Protocol::CatPlatform {
                (short_id, true)
            } else {
                (format!("{}-{short_id}", protocol_short_slug(conn)), true)
            }
        } else if is_reserved_slug(&raw) {
            (format!("{raw}-{short_id}"), true)
        } else {
            (raw, false)
        };
        *base_counts.entry(base.clone()).or_insert(0) += 1;
        base_slugs.push((conn.id.clone(), base, already_has_id));
    }

    let mut used: HashSet<String> = HashSet::with_capacity(entries.len());
    let mut out: HashMap<String, String> = HashMap::with_capacity(entries.len());

    for (conn_id, base, already_has_id) in base_slugs {
        let mut candidate = if base_counts.get(&base).copied().unwrap_or(0) > 1 && !already_has_id {
            let short_id = sanitized_connection_id_prefix(&conn_id, 6);
            format!("{base}-{short_id}")
        } else {
            base.clone()
        };
        if used.contains(&candidate) {
            let full_id = sanitized_connection_id_prefix(&conn_id, 32);
            candidate = format!("{base}-{full_id}");
            if used.contains(&candidate) {
                let mut suffix = 2usize;
                while used.contains(&format!("{base}-{suffix}")) {
                    suffix += 1;
                }
                candidate = format!("{base}-{suffix}");
            }
        }
        used.insert(candidate.clone());
        out.insert(conn_id, candidate);
    }

    out
}

pub(crate) fn compute_readable_aliases(entries: &[Connection]) -> ReadableModelAliases {
    use std::collections::{HashMap, HashSet};

    let slugs = compute_connection_slugs(entries);
    let mut by_canonical_id: HashMap<String, String> = HashMap::new();
    let mut by_alias: HashMap<String, Vec<ReadableAliasTarget>> = HashMap::new();
    let mut used_alias_wire: HashSet<(String, String)> = HashSet::new();

    // Collect enabled non-CAT model names so a CAT short alias never shadows a real local model.
    let mut non_cat_models: HashSet<String> = HashSet::new();
    for conn in entries
        .iter()
        .filter(|c| c.enabled && c.protocol != Protocol::CatPlatform)
    {
        for raw in &conn.models {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                non_cat_models.insert(trimmed.to_owned());
                let stripped = trimmed.trim_start_matches("models/");
                if !stripped.is_empty() {
                    non_cat_models.insert(stripped.to_owned());
                }
            }
        }
    }

    // 1. Pinned direct connections -> `pin/<slug>/<model>`
    for conn in entries.iter().filter(|c| c.protocol != Protocol::CatPlatform) {
        let slug = slugs
            .get(&conn.id)
            .map(String::as_str)
            .unwrap_or("conn");
        let wire = conn.protocol.wire().to_owned();
        let is_gemini = conn.protocol.is_gemini_family();
        for (index, raw) in conn.models.iter().enumerate() {
            let canonical_id = conn.model_id(index);
            let clean_model = if is_gemini {
                raw.trim().trim_start_matches("models/")
            } else {
                raw.trim()
            };
            let mut alias = if is_clean_cli_model_name(clean_model, is_gemini) {
                format!("pin/{slug}/{clean_model}")
            } else {
                canonical_id.clone()
            };
            if alias != canonical_id
                && (used_alias_wire.contains(&(alias.clone(), wire.clone()))
                    || non_cat_models.contains(&alias))
            {
                let disambig = format!("{alias}-{}", short_route_hash(raw));
                alias = if is_clean_cli_model_name(&disambig, is_gemini)
                    && !used_alias_wire.contains(&(disambig.clone(), wire.clone()))
                    && !non_cat_models.contains(&disambig)
                {
                    disambig
                } else {
                    canonical_id.clone()
                };
            }
            if alias != canonical_id {
                let pin_prefix = format!("pin/{slug}/");
                let bare_model = alias
                    .strip_prefix(&pin_prefix)
                    .unwrap_or(clean_model)
                    .to_owned();
                used_alias_wire.insert((alias.clone(), wire.clone()));
                by_alias
                    .entry(alias.clone())
                    .or_default()
                    .push(ReadableAliasTarget {
                        canonical_id: canonical_id.clone(),
                        wire: wire.clone(),
                        enabled: conn.enabled,
                        scope: RouteScope::Pin(slug.to_owned()),
                        conn_slug: slug.to_owned(),
                        cat_source: None,
                        bare_model,
                        auto_model: clean_model.to_owned(),
                    });
            }
            by_canonical_id.insert(canonical_id, alias);
        }
    }

    // 2. CAT Platform connections -> `my/<model>` (self_free) or `cat/<model>` (market_paid),
    //    disambiguated to `cat/<slug>/...` whenever 2+ connections/routes share `(short_alias, wire)`.
    let cat_short_parts = |cat_model: &CatModel| -> (String, String) {
        if cat_model.source == CatModelSource::SelfFree {
            let invoke = cat_model.invoke_model.trim().trim_start_matches("models/");
            let short = if invoke.starts_with("my/") && !invoke[3..].is_empty() {
                invoke.to_owned()
            } else {
                let bare = cat_model.model.trim().trim_start_matches("models/");
                format!("my/{bare}")
            };
            let tail = short.clone();
            (short, tail)
        } else {
            let invoke = cat_model.invoke_model.trim().trim_start_matches("models/");
            let bare = if !invoke.is_empty() {
                invoke
            } else {
                cat_model.model.trim().trim_start_matches("models/")
            };
            (format!("cat/{bare}"), bare.to_owned())
        }
    };

    // Count occurrences across ALL saved CAT connections (enabled and disabled) both per
    // `(short_alias, wire)` and by distinct connections owning `short_alias`, so toggling
    // enabled/disabled between two CAT connections never silently transfers credentials, and
    // two different CAT connections never share a short alias across different wires.
    let mut cat_alias_wire_counts: HashMap<(String, String), usize> = HashMap::new();
    let mut cat_alias_conns: HashMap<String, HashSet<String>> = HashMap::new();
    for conn in entries.iter().filter(|c| c.protocol == Protocol::CatPlatform) {
        for cat_model in &conn.cat_models {
            let (short_alias, _) = cat_short_parts(cat_model);
            *cat_alias_wire_counts
                .entry((short_alias.clone(), cat_model.wire.clone()))
                .or_insert(0) += 1;
            cat_alias_conns
                .entry(short_alias)
                .or_default()
                .insert(conn.id.clone());
        }
    }

    for conn in entries.iter().filter(|c| c.protocol == Protocol::CatPlatform) {
        let slug = slugs
            .get(&conn.id)
            .map(String::as_str)
            .unwrap_or("cat");
        for cat_model in &conn.cat_models {
            let canonical_id = conn.cat_model_id(&cat_model.route_id);
            let is_gemini = cat_model.wire == "gemini";
            let (short_alias, tail) = cat_short_parts(cat_model);
            let wire_count = cat_alias_wire_counts
                .get(&(short_alias.clone(), cat_model.wire.clone()))
                .copied()
                .unwrap_or(0);
            let conn_count = cat_alias_conns
                .get(&short_alias)
                .map(HashSet::len)
                .unwrap_or(0);
            let shadowed_by_local = non_cat_models.contains(&short_alias);

            let use_short = !shadowed_by_local && wire_count == 1 && conn_count == 1;

            let mut candidate = if use_short {
                short_alias.clone()
            } else {
                format!("cat/{slug}/{tail}")
            };
            if !is_clean_cli_model_name(&candidate, is_gemini) {
                candidate = canonical_id.clone();
            } else if used_alias_wire.contains(&(candidate.clone(), cat_model.wire.clone()))
                || non_cat_models.contains(&candidate)
            {
                let disambig = format!(
                    "cat/{slug}/{tail}-{}",
                    short_route_hash(&cat_model.route_id)
                );
                candidate = if is_clean_cli_model_name(&disambig, is_gemini)
                    && !used_alias_wire.contains(&(disambig.clone(), cat_model.wire.clone()))
                    && !non_cat_models.contains(&disambig)
                {
                    disambig
                } else {
                    canonical_id.clone()
                };
            }

            if candidate != canonical_id {
                let target_scope = if use_short && candidate == short_alias {
                    if cat_model.source == CatModelSource::SelfFree {
                        RouteScope::My
                    } else {
                        RouteScope::Cat
                    }
                } else if cat_model.source == CatModelSource::SelfFree {
                    RouteScope::CatSlugMy(slug.to_owned())
                } else {
                    RouteScope::CatSlug(slug.to_owned())
                };
                let bare_model = match &target_scope {
                    RouteScope::My => candidate.strip_prefix("my/").unwrap_or(&candidate),
                    RouteScope::Cat => candidate.strip_prefix("cat/").unwrap_or(&candidate),
                    RouteScope::CatSlugMy(s) => candidate
                        .strip_prefix(&format!("cat/{s}/my/"))
                        .unwrap_or(&candidate),
                    RouteScope::CatSlug(s) => candidate
                        .strip_prefix(&format!("cat/{s}/"))
                        .unwrap_or(&candidate),
                    RouteScope::Auto | RouteScope::Pin(_) => &candidate,
                }
                .to_owned();
                used_alias_wire.insert((candidate.clone(), cat_model.wire.clone()));
                by_alias
                    .entry(candidate.clone())
                    .or_default()
                    .push(ReadableAliasTarget {
                        canonical_id: canonical_id.clone(),
                        wire: cat_model.wire.clone(),
                        enabled: conn.enabled,
                        scope: target_scope,
                        conn_slug: slug.to_owned(),
                        cat_source: Some(cat_model.source),
                        bare_model,
                        auto_model: cat_model_bare_slug(cat_model).to_owned(),
                    });
            }
            by_canonical_id.insert(canonical_id, candidate);
        }
    }

    ReadableModelAliases {
        by_canonical_id,
        by_alias,
    }
}

/// Returns the readable alias for `canonical_id` only when that alias resolves back to
/// `canonical_id` on `expected_wire` (preventing legacy wrong-wire IDs from rebinding).
pub(crate) fn readable_alias_for_id_and_wire(
    canonical_id: &str,
    expected_wire: &str,
) -> Option<String> {
    let entries = saved().ok()?;
    let aliases = compute_readable_aliases(&entries);
    let alias = aliases.alias_for_id(canonical_id)?;
    if aliases.resolve(alias, Some(expected_wire)) == Some(canonical_id) {
        Some(alias.to_owned())
    } else {
        None
    }
}

pub(crate) fn resolve_readable_alias(alias: &str, expected_wire: Option<&str>) -> Option<String> {
    let trimmed = alias.trim();
    if trimmed.is_empty() || !is_readable_alias_prefix(trimmed) {
        return None;
    }
    let entries = saved().ok()?;
    let aliases = compute_readable_aliases(&entries);
    aliases.resolve(trimmed, expected_wire).map(str::to_owned)
}

pub(crate) fn resolve_readable_alias_for_path(alias: &str, path: &str) -> Option<String> {
    resolve_readable_alias(alias, wire_for_http_path(path))
}

/// Returns true iff `canonical_id` still refers to an existing, enabled CAT Platform route.
pub(crate) fn canonical_cat_route_exists(canonical_id: &str) -> bool {
    let trimmed = canonical_id.trim();
    if !is_model_id(trimmed) {
        return false;
    }
    let Ok(entries) = saved() else {
        return false;
    };
    entries.iter().any(|c| {
        c.enabled
            && c.protocol == Protocol::CatPlatform
            && c.cat_models
                .iter()
                .any(|m| c.cat_model_id(&m.route_id) == trimmed)
    })
}

/// Resolve a launcher model selection (`connection/<id>/<hash>` or readable alias) against
/// saved connections into its exact `(RouteScope, bare_model)` pair.
///
/// Returns `None` for bare/pooled models, literal local models that happen to look like an
/// alias prefix (e.g. `cat/main/g`), or unknown/unsaved models.
pub(crate) fn resolve_launcher_scope_and_model(
    raw_model: &str,
    expected_wire: &str,
) -> Option<(RouteScope, String)> {
    let trimmed = raw_model.trim();
    if trimmed.is_empty() {
        return None;
    }
    let entries = saved().ok()?;
    let aliases = compute_readable_aliases(&entries);

    let (alias_key, target_canonical) = if is_model_id(trimmed) {
        let alias = aliases.alias_for_id(trimmed)?;
        if aliases.resolve(alias, Some(expected_wire)) != Some(trimmed) {
            return None;
        }
        (alias, Some(trimmed))
    } else if is_readable_alias_prefix(trimmed) {
        (trimmed, None)
    } else {
        return None;
    };

    let targets = aliases.by_alias.get(alias_key)?;
    let chosen = if let Some(cid) = target_canonical {
        targets.iter().find(|t| t.canonical_id == cid)
    } else if targets.len() == 1 {
        targets.first()
    } else {
        targets
            .iter()
            .find(|t| t.enabled && t.wire == expected_wire)
            .or_else(|| targets.iter().find(|t| t.wire == expected_wire))
            .or_else(|| targets.iter().find(|t| t.enabled))
            .or_else(|| targets.first())
    }?;

    Some((chosen.scope.clone(), chosen.bare_model.clone()))
}

/// Returns true if an enabled non-CAT connection literally exposes `model_name` as a model.
pub(crate) fn is_literal_non_cat_model(model_name: &str) -> bool {
    let trimmed = model_name.trim();
    if trimmed.is_empty() {
        return false;
    }
    let Ok(entries) = saved() else {
        return false;
    };
    entries
        .iter()
        .filter(|c| c.enabled && c.protocol != Protocol::CatPlatform)
        .any(|c| {
            let is_gemini = c.protocol.is_gemini_family();
            c.models.iter().any(|raw| {
                let clean = raw.trim();
                clean == trimmed
                    || (is_gemini && clean.trim_start_matches("models/") == trimmed)
            })
        })
}

/// Resolve a bare model slug inside a validated `RouteScope` to a canonical `connection/...` ID.
///
/// Uses structured target metadata (`scope`, `conn_slug`, `cat_source`, `bare_model`) rather than
/// string concatenation, so namespaced model names (e.g. `vendor/model`) can never be conflated
/// with connection slugs or different billing lanes.
///
/// Never falls back to unscoped local/paid pools: callers MUST fail closed when this returns `None`.
pub(crate) fn resolve_scoped_model(
    scope: &RouteScope,
    bare_model: &str,
    expected_wire: Option<&str>,
) -> Option<String> {
    let bare = bare_model.trim();
    if bare.is_empty() {
        return None;
    }
    let entries = saved().ok()?;
    let aliases = compute_readable_aliases(&entries);

    let mut matches: Vec<&ReadableAliasTarget> = aliases
        .by_alias
        .values()
        .flatten()
        .filter(|t| t.matches_scope(scope) && t.bare_model == bare)
        .collect();
    if !matches.is_empty() {
        if matches.len() == 1 {
            return Some(matches[0].canonical_id.clone());
        }
        if let Some(wire) = expected_wire {
            if let Some(hit) = matches.iter().find(|t| t.enabled && t.wire == wire) {
                return Some(hit.canonical_id.clone());
            }
            if let Some(hit) = matches.iter().find(|t| t.wire == wire) {
                return Some(hit.canonical_id.clone());
            }
        }
        if let Some(hit) = matches.iter().find(|t| t.enabled) {
            return Some(hit.canonical_id.clone());
        }
        return matches.pop().map(|t| t.canonical_id.clone());
    }

    // For `/r/pin/<conn_id>/...`, also accept a raw direct (non-CAT) connection ID in addition
    // to its human-readable slug. CAT connections intentionally use `/r/my` and `/r/cat*` only.
    if let RouteScope::Pin(target) = scope {
        if let Some(conn) = entries
            .iter()
            .find(|c| c.protocol != Protocol::CatPlatform && c.id == *target)
        {
            let is_gemini = conn.protocol.is_gemini_family();
            let normalized_bare = if is_gemini {
                bare.trim_start_matches("models/")
            } else {
                bare
            };
            if let Some((idx, _)) = conn.models.iter().enumerate().find(|(_, raw)| {
                let candidate = if is_gemini {
                    raw.trim().trim_start_matches("models/")
                } else {
                    raw.trim()
                };
                candidate == normalized_bare
            }) {
                return Some(conn.model_id(idx));
            }
        }
    }
    None
}

pub(crate) fn resolve_scoped_model_for_path(
    scope: &RouteScope,
    bare_model: &str,
    path: &str,
) -> Option<String> {
    resolve_scoped_model(scope, bare_model, wire_for_http_path(path))
}

/// Extract the bare official model slug for a CAT Platform catalog entry.
pub(crate) fn cat_model_bare_slug(cat_model: &CatModel) -> &str {
    let invoke = cat_model.invoke_model.trim().trim_start_matches("models/");
    if cat_model.source == CatModelSource::SelfFree {
        if let Some(rest) = invoke.strip_prefix("my/") {
            if !rest.is_empty() {
                return rest;
            }
        }
        cat_model.model.trim().trim_start_matches("models/")
    } else if !invoke.is_empty() {
        invoke
    } else {
        cat_model.model.trim().trim_start_matches("models/")
    }
}

fn local_conn_matches_v1_path(conn: &Connection, path: &str) -> bool {
    let wanted_suffix = path.strip_prefix("/v1/").unwrap_or("");
    conn.enabled
        && conn.protocol != Protocol::CatPlatform
        && !conn.protocol.is_gemini_family()
        && (conn.protocol.resource() == wanted_suffix
            || (conn.protocol == Protocol::Ollama && wanted_suffix == "messages")
            || (matches!(conn.protocol, Protocol::Messages | Protocol::Ollama)
                && wanted_suffix == "messages/count_tokens"))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum AutoV1Target {
    /// Declared by at least one enabled local/owned non-CAT connection for this `/v1/...` path.
    LocalPooled,
    /// Declared by enabled CAT Platform `self_free` (`$0`) for this wire.
    CatSelfFree(String),
    /// Declared ONLY by enabled CAT Platform `market_paid` for this wire (absent from local + self_free).
    CatMarketPaid(String),
}

fn find_enabled_cat_lane_model(
    entries: &[Connection],
    bare_model: &str,
    expected_wire: &str,
    lane: CatModelSource,
) -> Option<String> {
    let bare = bare_model.trim().trim_start_matches("models/");
    if bare.is_empty() {
        return None;
    }
    let mut fallback: Option<String> = None;
    for conn in entries
        .iter()
        .filter(|c| c.enabled && c.protocol == Protocol::CatPlatform)
    {
        for cat_model in &conn.cat_models {
            if cat_model.source != lane || cat_model.wire != expected_wire {
                continue;
            }
            let slug = cat_model_bare_slug(cat_model);
            let raw_model = cat_model.model.trim().trim_start_matches("models/");
            if slug != bare && raw_model != bare {
                continue;
            }
            let canonical_id = conn.cat_model_id(&cat_model.route_id);
            if cat_model.online && cat_model.available {
                return Some(canonical_id);
            }
            if fallback.is_none() {
                fallback = Some(canonical_id);
            }
        }
    }
    fallback
}

/// Atomic single-read resolution for `/r/auto/v1/...`: reads saved connections ONCE so a
/// transient storage read error fails closed (`Err`) and can never fall through to `market_paid`.
pub(crate) fn resolve_auto_v1_route(bare_model: &str, path: &str) -> Result<Option<AutoV1Target>> {
    let bare = bare_model.trim();
    if bare.is_empty() {
        return Ok(None);
    }
    let entries = saved()?;
    if entries
        .iter()
        .any(|c| local_conn_matches_v1_path(c, path) && c.models.iter().any(|m| m.trim() == bare))
    {
        return Ok(Some(AutoV1Target::LocalPooled));
    }
    let Some(wire) = wire_for_http_path(path) else {
        return Ok(None);
    };
    if let Some(id) = find_enabled_cat_lane_model(&entries, bare, wire, CatModelSource::SelfFree) {
        return Ok(Some(AutoV1Target::CatSelfFree(id)));
    }
    if let Some(id) = find_enabled_cat_lane_model(&entries, bare, wire, CatModelSource::MarketPaid)
    {
        return Ok(Some(AutoV1Target::CatMarketPaid(id)));
    }
    Ok(None)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ThinkingEffort {
    Minimal,
    Low,
    Medium,
    High,
    XHigh,
    Max,
}

/// Extract requested thinking effort from a Gemini `/v1beta` request body's
/// `generationConfig.thinkingConfig` (`thinkingLevel` or `thinkingBudget`).
pub(crate) fn extract_gemini_thinking_effort(body: &Value) -> Option<ThinkingEffort> {
    let gen_cfg = body
        .get("generationConfig")
        .or_else(|| body.get("generation_config"))?;
    let thinking_cfg = gen_cfg
        .get("thinkingConfig")
        .or_else(|| gen_cfg.get("thinking_config"))?;

    if let Some(level) = thinking_cfg
        .get("thinkingLevel")
        .or_else(|| thinking_cfg.get("thinking_level"))
        .and_then(Value::as_str)
    {
        match level.trim().to_ascii_lowercase().as_str() {
            "minimal" => return Some(ThinkingEffort::Minimal),
            "low" => return Some(ThinkingEffort::Low),
            "medium" => return Some(ThinkingEffort::Medium),
            "high" => return Some(ThinkingEffort::High),
            "xhigh" | "extra_high" | "extra-high" | "very_high" => {
                return Some(ThinkingEffort::XHigh);
            }
            "max" => return Some(ThinkingEffort::Max),
            _ => {}
        }
    }

    if let Some(budget) = thinking_cfg
        .get("thinkingBudget")
        .or_else(|| thinking_cfg.get("thinking_budget"))
        .and_then(Value::as_i64)
    {
        return Some(match budget {
            ..=4096 => ThinkingEffort::Low,
            4097..=16384 => ThinkingEffort::Medium,
            _ => ThinkingEffort::High,
        });
    }

    None
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct AntigravityVariantMatch {
    is_preview_fallback: bool,
    requested_effort: Option<ThinkingEffort>,
    effort: Option<ThinkingEffort>,
    thinking_mismatch: bool,
    tiered_mismatch: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct DecomposedAntigravityVariant<'a> {
    base: &'a str,
    effort: Option<ThinkingEffort>,
    thinking: bool,
    tiered: bool,
    preview: bool,
}

fn strip_effort_suffix(s: &str) -> Option<(&str, ThinkingEffort)> {
    const SUFFIXES: [(&str, ThinkingEffort); 6] = [
        ("-minimal", ThinkingEffort::Minimal),
        ("-low", ThinkingEffort::Low),
        ("-medium", ThinkingEffort::Medium),
        ("-high", ThinkingEffort::High),
        ("-xhigh", ThinkingEffort::XHigh),
        ("-max", ThinkingEffort::Max),
    ];
    for (suffix, effort) in SUFFIXES {
        if let Some(prefix) = s.strip_suffix(suffix) {
            if !prefix.is_empty() {
                return Some((prefix, effort));
            }
        }
    }
    None
}

fn decompose_antigravity_variant(s: &str) -> DecomposedAntigravityVariant<'_> {
    let mut cur = s;
    let mut effort: Option<ThinkingEffort> = None;
    let mut thinking = false;
    let mut tiered = false;
    let mut preview = false;

    loop {
        if !tiered {
            if let Some(rest) = cur.strip_suffix("-tiered") {
                if !rest.is_empty() {
                    cur = rest;
                    tiered = true;
                    continue;
                }
            }
        }
        if effort.is_none() {
            if let Some((rest, matched_effort)) = strip_effort_suffix(cur) {
                cur = rest;
                effort = Some(matched_effort);
                continue;
            }
        }
        if !thinking {
            if let Some(rest) = cur.strip_suffix("-thinking") {
                if !rest.is_empty() {
                    cur = rest;
                    thinking = true;
                    continue;
                }
            }
        }
        if !preview {
            if let Some(rest) = cur.strip_suffix("-preview") {
                if !rest.is_empty() {
                    cur = rest;
                    preview = true;
                    continue;
                }
            }
        }
        break;
    }

    DecomposedAntigravityVariant {
        base: cur,
        effort,
        thinking,
        tiered,
        preview,
    }
}

/// Generically match a candidate model ID against a bare requested model in both directions
/// by stripping only known Antigravity variant qualifiers (`-minimal`, `-low`, `-medium`,
/// `-high`, `-xhigh`, `-max`, `-thinking`, `-tiered`, and `-preview` fallback). Never strips
/// arbitrary model family tokens such as `-sonar`, `-flash`, `-lite`, `-pro`, or `-image`.
fn match_antigravity_variant(
    requested_bare: &str,
    candidate: &str,
) -> Option<AntigravityVariantMatch> {
    let req = requested_bare
        .trim()
        .trim_start_matches("models/")
        .to_ascii_lowercase();
    let cand = candidate
        .trim()
        .trim_start_matches("models/")
        .to_ascii_lowercase();
    if req.is_empty() || cand.is_empty() || cand == req {
        return None;
    }

    let req_d = decompose_antigravity_variant(&req);
    let cand_d = decompose_antigravity_variant(&cand);
    if req_d.base != cand_d.base {
        return None;
    }

    Some(AntigravityVariantMatch {
        is_preview_fallback: req_d.preview != cand_d.preview,
        requested_effort: req_d.effort,
        effort: cand_d.effort,
        thinking_mismatch: req_d.thinking != cand_d.thinking,
        tiered_mismatch: req_d.tiered != cand_d.tiered,
    })
}

fn effort_preference_rank(
    candidate: Option<ThinkingEffort>,
    requested: Option<ThinkingEffort>,
) -> u8 {
    use ThinkingEffort::*;
    let order: [Option<ThinkingEffort>; 7] = match requested {
        Some(Minimal) => [
            Some(Minimal),
            None,
            Some(Low),
            Some(Medium),
            Some(High),
            Some(XHigh),
            Some(Max),
        ],
        Some(Low) => [
            Some(Low),
            None,
            Some(Minimal),
            Some(Medium),
            Some(High),
            Some(XHigh),
            Some(Max),
        ],
        Some(Medium) => [
            Some(Medium),
            None,
            Some(High),
            Some(Low),
            Some(XHigh),
            Some(Max),
            Some(Minimal),
        ],
        Some(High) => [
            Some(High),
            None,
            Some(XHigh),
            Some(Max),
            Some(Medium),
            Some(Low),
            Some(Minimal),
        ],
        Some(XHigh) => [
            Some(XHigh),
            None,
            Some(Max),
            Some(High),
            Some(Medium),
            Some(Low),
            Some(Minimal),
        ],
        Some(Max) => [
            Some(Max),
            None,
            Some(XHigh),
            Some(High),
            Some(Medium),
            Some(Low),
            Some(Minimal),
        ],
        None => [
            None,
            Some(Medium),
            Some(High),
            Some(Low),
            Some(XHigh),
            Some(Minimal),
            Some(Max),
        ],
    };
    order
        .iter()
        .position(|&entry| entry == candidate)
        .unwrap_or(order.len()) as u8
}

fn variant_sort_key(
    matched: AntigravityVariantMatch,
    requested_effort: Option<ThinkingEffort>,
) -> (bool, u8, bool, bool) {
    let effective_effort = requested_effort.or(matched.requested_effort);
    (
        matched.is_preview_fallback,
        effort_preference_rank(matched.effort, effective_effort),
        matched.tiered_mismatch,
        matched.thinking_mismatch,
    )
}

/// Pick the best concrete Gemini/Antigravity model variant for `requested_bare` from `candidates`.
/// Callers should always check exact matches first; this only matches qualified variants.
pub(crate) fn select_best_gemini_variant<'a, I>(
    requested_bare: &str,
    candidates: I,
    requested_effort: Option<ThinkingEffort>,
) -> Option<String>
where
    I: IntoIterator<Item = &'a str>,
{
    let mut best: Option<((bool, u8, bool, bool), String)> = None;
    for raw in candidates {
        let clean = raw.trim().trim_start_matches("models/");
        let Some(matched) = match_antigravity_variant(requested_bare, clean) else {
            continue;
        };
        let key = variant_sort_key(matched, requested_effort);
        let replace = match &best {
            None => true,
            Some((best_key, best_name)) => (key, clean) < (*best_key, best_name.as_str()),
        };
        if replace {
            best = Some((key, clean.to_owned()));
        }
    }
    best.map(|(_, name)| name)
}

fn find_enabled_cat_lane_gemini_variant(
    entries: &[Connection],
    bare_model: &str,
    lane: CatModelSource,
    requested_effort: Option<ThinkingEffort>,
) -> Option<String> {
    let bare = bare_model.trim().trim_start_matches("models/");
    if bare.is_empty() {
        return None;
    }
    let mut best: Option<((bool, bool, u8, bool, bool), String, String)> = None;
    for conn in entries
        .iter()
        .filter(|c| c.enabled && c.protocol == Protocol::CatPlatform)
    {
        for cat_model in &conn.cat_models {
            if cat_model.source != lane || cat_model.wire != "gemini" {
                continue;
            }
            let slug = cat_model_bare_slug(cat_model);
            let raw_model = cat_model.model.trim().trim_start_matches("models/");
            let matched = match_antigravity_variant(bare, slug)
                .or_else(|| match_antigravity_variant(bare, raw_model));
            let Some(matched) = matched else {
                continue;
            };
            let online = cat_model.online && cat_model.available;
            let (preview, rank, tiered, thinking) = variant_sort_key(matched, requested_effort);
            let key = (!online, preview, rank, tiered, thinking);
            let canonical_id = conn.cat_model_id(&cat_model.route_id);
            let replace = match &best {
                None => true,
                Some((best_key, best_slug, best_id)) => {
                    (key, slug, canonical_id.as_str())
                        < (*best_key, best_slug.as_str(), best_id.as_str())
                }
            };
            if replace {
                best = Some((key, slug.to_owned(), canonical_id));
            }
        }
    }
    best.map(|(_, _, canonical_id)| canonical_id)
}

/// Resolve a bare Gemini model slug inside a validated `RouteScope`, falling back to generic
/// Antigravity effort/variant matching when an exact match does not exist.
pub(crate) fn resolve_scoped_gemini_model(
    scope: &RouteScope,
    bare_model: &str,
    requested_effort: Option<ThinkingEffort>,
) -> Option<String> {
    if let Some(exact) = resolve_scoped_model(scope, bare_model, Some("gemini")) {
        return Some(exact);
    }
    let bare = bare_model.trim().trim_start_matches("models/");
    if bare.is_empty() {
        return None;
    }
    let entries = saved().ok()?;
    let aliases = compute_readable_aliases(&entries);

    let mut cat_online: std::collections::HashMap<String, bool> = std::collections::HashMap::new();
    for conn in entries
        .iter()
        .filter(|c| c.protocol == Protocol::CatPlatform)
    {
        for cat_model in &conn.cat_models {
            cat_online.insert(
                conn.cat_model_id(&cat_model.route_id),
                cat_model.online && cat_model.available,
            );
        }
    }

    let mut best: Option<((bool, bool, bool, u8, bool, bool), String, String)> = None;
    for target in aliases.by_alias.values().flatten() {
        if !target.matches_scope(scope) || target.wire != "gemini" {
            continue;
        }
        let Some(matched) = match_antigravity_variant(bare, &target.bare_model) else {
            continue;
        };
        let online = cat_online.get(&target.canonical_id).copied().unwrap_or(true);
        let (preview, rank, tiered, thinking) = variant_sort_key(matched, requested_effort);
        let key = (!target.enabled, !online, preview, rank, tiered, thinking);
        let replace = match &best {
            None => true,
            Some((best_key, best_bare, best_id)) => {
                (key, target.bare_model.as_str(), target.canonical_id.as_str())
                    < (*best_key, best_bare.as_str(), best_id.as_str())
            }
        };
        if replace {
            best = Some((key, target.bare_model.clone(), target.canonical_id.clone()));
        }
    }
    if let Some((_, _, canonical_id)) = best {
        return Some(canonical_id);
    }

    // For `/r/pin/<conn_id>/...`, also support raw direct connection IDs.
    if let RouteScope::Pin(target) = scope {
        if let Some(conn) = entries
            .iter()
            .find(|c| c.protocol.is_gemini_family() && c.id == *target)
        {
            let mut best_pin: Option<((bool, u8, bool, bool), String, usize)> = None;
            for (idx, raw) in conn.models.iter().enumerate() {
                let candidate = raw.trim().trim_start_matches("models/");
                let Some(matched) = match_antigravity_variant(bare, candidate) else {
                    continue;
                };
                let key = variant_sort_key(matched, requested_effort);
                let replace = match &best_pin {
                    None => true,
                    Some((best_key, best_cand, _)) => (key, candidate) < (*best_key, best_cand.as_str()),
                };
                if replace {
                    best_pin = Some((key, candidate.to_owned(), idx));
                }
            }
            if let Some((_, _, idx)) = best_pin {
                return Some(conn.model_id(idx));
            }
        }
    }

    None
}

/// Resolve an unscoped Gemini readable alias (`my/*`, `cat/*`, `pin/*`), falling back to
/// generic Antigravity variant resolution within the alias's implied scope.
pub(crate) fn resolve_readable_alias_gemini(
    alias: &str,
    requested_effort: Option<ThinkingEffort>,
) -> Option<String> {
    if let Some(exact) = resolve_readable_alias(alias, Some("gemini")) {
        return Some(exact);
    }
    let trimmed = alias.trim().trim_start_matches("models/");
    if !is_readable_alias_prefix(trimmed) {
        return None;
    }
    if let Some(bare) = trimmed.strip_prefix("my/") {
        return resolve_scoped_gemini_model(&RouteScope::My, bare, requested_effort);
    }
    if let Some(rest) = trimmed.strip_prefix("pin/") {
        let (target, bare) = rest.split_once('/')?;
        if !is_valid_scope_segment(target) {
            return None;
        }
        return resolve_scoped_gemini_model(
            &RouteScope::Pin(target.to_owned()),
            bare,
            requested_effort,
        );
    }
    if let Some(rest) = trimmed.strip_prefix("cat/") {
        if let Some((first, after_first)) = rest.split_once('/') {
            if is_valid_cat_scope_slug(first) {
                if let Some(bare) = after_first.strip_prefix("my/") {
                    return resolve_scoped_gemini_model(
                        &RouteScope::CatSlugMy(first.to_owned()),
                        bare,
                        requested_effort,
                    );
                }
                if let Some(id) = resolve_scoped_gemini_model(
                    &RouteScope::CatSlug(first.to_owned()),
                    after_first,
                    requested_effort,
                ) {
                    return Some(id);
                }
            }
        }
        return resolve_scoped_gemini_model(&RouteScope::Cat, rest, requested_effort);
    }
    None
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum AutoGeminiTarget {
    /// Declared by at least one enabled local Antigravity / GeminiApiKey connection.
    /// Contains the concrete model slug to dispatch (exact match or resolved variant).
    LocalPooled(String),
    /// Declared by enabled CAT Platform `self_free` (`$0`).
    CatSelfFree(String),
    /// Declared only by enabled CAT Platform `market_paid`.
    CatMarketPaid(String),
}

/// Atomic single-read zero-surprise-billing resolution for `/r/auto/v1beta/models/...` (Gemini wire).
/// Preserves strict tier precedence: local (exact -> variant) > CAT `self_free` (exact -> variant)
/// > CAT `market_paid` (exact -> variant), so owned/free variants are never bypassed for paid models.
pub(crate) fn resolve_auto_model_for_gemini(
    bare_model: &str,
    requested_effort: Option<ThinkingEffort>,
) -> Result<Option<AutoGeminiTarget>> {
    let bare = bare_model.trim().trim_start_matches("models/");
    if bare.is_empty() {
        return Ok(None);
    }
    let entries = saved()?;
    let has_local_exact = entries.iter().any(|c| {
        c.enabled
            && c.protocol.is_gemini_family()
            && c.models
                .iter()
                .any(|m| m.trim().trim_start_matches("models/") == bare)
    });
    if has_local_exact {
        return Ok(Some(AutoGeminiTarget::LocalPooled(bare.to_owned())));
    }
    if let Some(variant) = select_best_gemini_variant(
        bare,
        entries
            .iter()
            .filter(|c| c.enabled && c.protocol.is_gemini_family())
            .flat_map(|c| c.models.iter().map(String::as_str)),
        requested_effort,
    ) {
        return Ok(Some(AutoGeminiTarget::LocalPooled(variant)));
    }
    if let Some(id) =
        find_enabled_cat_lane_model(&entries, bare, "gemini", CatModelSource::SelfFree)
    {
        return Ok(Some(AutoGeminiTarget::CatSelfFree(id)));
    }
    if let Some(id) = find_enabled_cat_lane_gemini_variant(
        &entries,
        bare,
        CatModelSource::SelfFree,
        requested_effort,
    ) {
        return Ok(Some(AutoGeminiTarget::CatSelfFree(id)));
    }
    if let Some(id) =
        find_enabled_cat_lane_model(&entries, bare, "gemini", CatModelSource::MarketPaid)
    {
        return Ok(Some(AutoGeminiTarget::CatMarketPaid(id)));
    }
    if let Some(id) = find_enabled_cat_lane_gemini_variant(
        &entries,
        bare,
        CatModelSource::MarketPaid,
        requested_effort,
    ) {
        return Ok(Some(AutoGeminiTarget::CatMarketPaid(id)));
    }
    Ok(None)
}

/// List deduplicated bare model slugs served by enabled connections within `scope`.
pub(crate) fn list_scoped_models(
    scope: &RouteScope,
    wire_filter: Option<&str>,
) -> Result<Vec<String>> {
    let entries = saved()?;
    let mut out = std::collections::BTreeSet::new();

    if matches!(scope, RouteScope::Auto) {
        for conn in entries.iter().filter(|c| c.enabled) {
            if conn.protocol == Protocol::CatPlatform {
                for cat_model in &conn.cat_models {
                    if !(cat_model.online && cat_model.available) {
                        continue;
                    }
                    if !wire_filter.is_none_or(|expected| cat_model.wire == expected) {
                        continue;
                    }
                    let bare = cat_model_bare_slug(cat_model);
                    if !bare.is_empty() {
                        out.insert(bare.to_owned());
                    }
                }
            } else {
                let wire_ok = match wire_filter {
                    Some("gemini") => conn.protocol.is_gemini_family(),
                    Some(expected) => conn.protocol.wire() == expected,
                    None => true,
                };
                if !wire_ok {
                    continue;
                }
                let is_gemini = conn.protocol.is_gemini_family();
                for raw in &conn.models {
                    let clean = if is_gemini {
                        raw.trim().trim_start_matches("models/")
                    } else {
                        raw.trim()
                    };
                    if !clean.is_empty() {
                        out.insert(clean.to_owned());
                    }
                }
            }
        }
        return Ok(out.into_iter().collect());
    }

    let aliases = compute_readable_aliases(&entries);

    for target in aliases.by_alias.values().flatten() {
        if target.enabled
            && wire_filter.is_none_or(|expected| target.wire == expected)
            && target.matches_scope(scope)
            && !target.bare_model.is_empty()
        {
            out.insert(target.bare_model.clone());
        }
    }

    // If `/r/pin/<conn_id>` references a raw direct connection ID (rather than slug), expose
    // its enabled bare models directly too.
    if let RouteScope::Pin(pin_target) = scope {
        if let Some(conn) = entries
            .iter()
            .find(|c| c.enabled && c.protocol != Protocol::CatPlatform && c.id == *pin_target)
        {
            if wire_filter.is_none_or(|expected| conn.protocol.wire() == expected) {
                let is_gemini = conn.protocol.is_gemini_family();
                for raw in &conn.models {
                    let clean = if is_gemini {
                        raw.trim().trim_start_matches("models/")
                    } else {
                        raw.trim()
                    };
                    if !clean.is_empty() {
                        out.insert(clean.to_owned());
                    }
                }
            }
        }
    }

    Ok(out.into_iter().collect())
}

pub(crate) fn can_serve(provider: &str, id: &str) -> bool {
    resolve(id).is_ok_and(|(connection, _)| {
        connection.enabled
            && connection.protocol != Protocol::CatPlatform
            && connection.offer_provider() == provider
            && !connection.is_claude_oauth()
    })
}

pub(crate) fn can_serve_healthy_in_entries(
    entries: &[Connection],
    pool: &ConnectionPool,
    provider: &str,
    id: &str,
    quota_guard: Option<&crate::config::QuotaGuardConfig>,
    now: i64,
) -> bool {
    can_serve_healthy_with_entries(entries, pool, provider, id, quota_guard, false, false, now)
}

pub(crate) fn can_serve_market_healthy_in_entries(
    entries: &[Connection],
    pool: &ConnectionPool,
    provider: &str,
    id: &str,
    quota_guard: Option<&crate::config::QuotaGuardConfig>,
    oauth_market_allowed: bool,
    now: i64,
) -> bool {
    can_serve_healthy_with_entries(
        entries,
        pool,
        provider,
        id,
        quota_guard,
        true,
        oauth_market_allowed,
        now,
    )
}

fn can_serve_healthy_with_entries(
    entries: &[Connection],
    pool: &ConnectionPool,
    provider: &str,
    id: &str,
    quota_guard: Option<&crate::config::QuotaGuardConfig>,
    for_market: bool,
    oauth_market_allowed: bool,
    now: i64,
) -> bool {
    let Ok((connection, model)) = resolve_in_entries(entries, id) else {
        return false;
    };
    if !connection.enabled
        || connection.protocol == Protocol::CatPlatform
        || connection.offer_provider() != provider
        || connection.is_claude_oauth()
    {
        return false;
    }
    if for_market
        && connection
            .market_source_kind()
            .check_market_allowed(oauth_market_allowed)
            .is_err()
    {
        return false;
    }
    let clean_model = model.trim().trim_start_matches("models/");
    let is_conn_healthy = |conn_id: &str, is_codex_oauth: bool| -> bool {
        if is_codex_oauth
            && quota_guard.is_some_and(|guard| pool.is_market_quota_reserved(conn_id, guard, now))
        {
            return false;
        }
        let Some(acct) = pool.account_state(conn_id) else {
            return true;
        };
        if acct.auth_failed {
            return false;
        }
        if acct.account_cooldown_until.is_some_and(|t| t > now) {
            return false;
        }
        if let Some(lane) = acct
            .lanes
            .get(&model)
            .or_else(|| acct.lanes.get(clean_model))
        {
            if lane.cooldown_until.is_some_and(|t| t > now) {
                return false;
            }
        }
        true
    };
    if is_conn_healthy(&connection.id, connection.oauth.is_some()) {
        return true;
    }
    if connection.oauth.is_some() || connection.protocol == Protocol::Antigravity {
        if let Ok(all) = saved() {
            return all.iter().any(|c| {
                c.id != connection.id
                    && c.enabled
                    && c.offer_provider() == provider
                    && c.protocol == connection.protocol
                    && c.oauth.is_some() == connection.oauth.is_some()
                    && (!for_market
                        || c.market_source_kind()
                            .check_market_allowed(oauth_market_allowed)
                            .is_ok())
                    && c.models.iter().any(|m| {
                        m == &model || m.trim().trim_start_matches("models/") == clean_model
                    })
                    && is_conn_healthy(&c.id, c.oauth.is_some())
            });
        }
    }
    false
}

pub(crate) enum SaleDispatch {
    Executor(SaleRoute),
    Codex(CodexSale),
    Antigravity(AntigravitySale),
}

impl SaleDispatch {
    pub(crate) fn id(&self) -> &str {
        match self {
            Self::Executor(route) => route.id(),
            Self::Codex(sale) => sale.route.id(),
            Self::Antigravity(route) => route.id(),
        }
    }
    pub(crate) fn label(&self) -> &str {
        match self {
            Self::Executor(route) => route.label(),
            Self::Codex(sale) => sale.route.label(),
            Self::Antigravity(route) => route.label(),
        }
    }
    pub(crate) fn model(&self) -> &str {
        match self {
            Self::Executor(route) => &route.model,
            Self::Codex(sale) => &sale.route.model,
            Self::Antigravity(route) => &route.model,
        }
    }
    pub(crate) fn endpoint(&self) -> Option<String> {
        match self {
            Self::Executor(route) => route.endpoint(),
            Self::Codex(sale) => sale.route.endpoint(),
            Self::Antigravity(route) => route.endpoint(),
        }
    }
}

pub(crate) struct CodexSale {
    pub route: SaleRoute,
    pub endpoint: Url,
    pub body: Value,
    pub resolved_proxy: Option<String>,
}

impl CodexSale {
    pub(crate) async fn execute(
        self,
        payload: HttpRequestPayload,
        out: &tokio::sync::mpsc::UnboundedSender<asale_client_core::protocol::Envelope>,
        sink: Option<&dyn asale_client_core::executor::RecordSink>,
        verifier: &asale_client_core::security::QuotaVerifier,
        mut cancel: tokio::sync::oneshot::Receiver<()>,
    ) {
        use asale_client_core::{
            executor::{self, UsageScanner},
            protocol::{self, Envelope, Usage},
        };
        use base64::{engine::general_purpose::STANDARD as B64, Engine};

        let task_id = payload.task_id.clone();
        let now_ts = crate::state::now();
        if payload.quota_sig.trim().is_empty() {
            let _ = out.send(Envelope::with_id(
                &task_id,
                protocol::T_ERROR,
                json!({"task_id": task_id, "code": "QUOTA_SIG_INVALID", "message": "missing quota grant signature", "retriable": true}),
            ));
            return;
        }
        if let Err(err) = verifier.verify(
            &payload.task_id,
            &payload.model,
            payload.budget_tokens,
            payload.exp,
            &payload.quota_sig,
            now_ts,
        ) {
            let _ = out.send(Envelope::with_id(
                &task_id,
                protocol::T_ERROR,
                json!({"task_id": task_id, "code": "QUOTA_SIG_INVALID", "message": err.to_string(), "retriable": true}),
            ));
            return;
        }

        let account_id = self
            .route
            .connection
            .oauth
            .as_ref()
            .map(|c| c.account_id().to_owned())
            .filter(|s| !s.is_empty());

        let ws_attempt = tokio::select! {
            res = codex::open_ws_sse_stream_with_observer(
                &self.endpoint,
                &self.route.connection.key,
                account_id.as_deref(),
                &self.body,
                self.resolved_proxy.as_deref(),
                Some((
                    Arc::clone(&self.route.pool),
                    self.route.connection.id.clone(),
                )),
            ) => res,
            _ = &mut cancel => {
                if let Some(r) = sink {
                    r.record(&task_id, "codex", self.route.id(), &self.route.model, &Usage::default(), "canceled").await;
                }
                return;
            }
        };

        let mut ws_rx = match ws_attempt {
            Ok(rx) => rx,
            Err(reason) if reason.should_fallback_to_http() => {
                tracing::debug!(task = %task_id, ?reason, "Codex WS unavailable before submission; falling back to HTTP SSE");
                executor::execute(
                    &self.route.http,
                    &self.route,
                    payload,
                    out,
                    sink,
                    verifier,
                    cancel,
                )
                .await;
                return;
            }
            Err(reason) => {
                let msg = reason.error_message();
                tracing::warn!(task = %task_id, ?reason, "Codex WS failed after submission; refusing HTTP double-submit");
                self.route.report(
                    "codex",
                    self.route.id(),
                    &self.route.model,
                    asale_client_core::executor::TaskOutcome::ServerError,
                );
                let _ = out.send(Envelope::with_id(
                    &task_id,
                    protocol::T_ERROR,
                    json!({"task_id": task_id, "code": "UPSTREAM_5XX", "message": msg, "retriable": false}),
                ));
                if let Some(r) = sink {
                    r.record(&task_id, "codex", self.route.id(), &self.route.model, &Usage::default(), "stream_error").await;
                }
                return;
            }
        };

        // WS stream committed: emit standard SSE frames identical to HTTP executor path.
        let _ = out.send(Envelope::with_id(
            &task_id,
            protocol::T_STREAM_START,
            json!({"task_id": task_id, "status": 200, "headers": {"content-type": "text/event-stream"}}),
        ));

        let mut seq: u64 = 0;
        let mut scan = UsageScanner::new();
        let mut budget_hit = false;

        loop {
            let next = tokio::select! {
                chunk = ws_rx.recv() => chunk,
                _ = &mut cancel => {
                    let usage = scan.flush();
                    self.route.report(
                        "codex",
                        self.route.id(),
                        &self.route.model,
                        asale_client_core::executor::TaskOutcome::Success {
                            tokens_used: usage.quota_tokens().max(0) as u64,
                        },
                    );
                    if let Some(r) = sink {
                        r.record(&task_id, "codex", self.route.id(), &self.route.model, &usage, "canceled").await;
                    }
                    return;
                }
            };
            let Some(chunk) = next else { break };
            let bytes = match chunk {
                Ok(b) => b,
                Err(err) => {
                    let usage = scan.flush();
                    self.route.report(
                        "codex",
                        self.route.id(),
                        &self.route.model,
                        asale_client_core::executor::TaskOutcome::ServerError,
                    );
                    let _ = out.send(Envelope::with_id(
                        &task_id,
                        protocol::T_ERROR,
                        json!({"task_id": task_id, "code": "UPSTREAM_5XX", "message": format!("stream: {err}"), "retriable": true}),
                    ));
                    if let Some(r) = sink {
                        r.record(&task_id, "codex", self.route.id(), &self.route.model, &usage, "stream_error").await;
                    }
                    return;
                }
            };
            scan.push(&bytes);
            if scan.usage().output_tokens > payload.budget_tokens && payload.budget_tokens > 0 {
                budget_hit = true;
            }
            let _ = out.send(Envelope::with_id(
                &task_id,
                protocol::T_STREAM_CHUNK,
                json!({"task_id": task_id, "seq": seq, "data_b64": B64.encode(&bytes)}),
            ));
            seq += 1;
            if budget_hit {
                if !scan.completed() {
                    let _ = out.send(Envelope::with_id(
                        &task_id,
                        protocol::T_ERROR,
                        json!({"task_id": task_id, "code": "BUDGET_EXCEEDED", "message": "output exceeded budget", "retriable": false}),
                    ));
                }
                break;
            }
        }

        let usage = scan.flush();
        self.route.report(
            "codex",
            self.route.id(),
            &self.route.model,
            asale_client_core::executor::TaskOutcome::Success {
                tokens_used: usage.quota_tokens().max(0) as u64,
            },
        );
        let _ = out.send(Envelope::with_id(
            &task_id,
            protocol::T_STREAM_END,
            json!({
                "task_id": task_id,
                "finish_reason": if budget_hit { "budget" } else { "end_turn" },
                "usage": {
                    "input_tokens": usage.input_tokens,
                    "output_tokens": usage.output_tokens,
                    "cache_read_tokens": usage.cache_read_tokens,
                    "cache_write_tokens": usage.cache_write_tokens
                }
            }),
        ));
        if let Some(r) = sink {
            r.record(
                &task_id,
                "codex",
                self.route.id(),
                &self.route.model,
                &usage,
                if budget_hit { "budget" } else { "ok" },
            )
            .await;
        }
    }
}

pub(crate) struct SaleRoute {
    connection: Connection,
    pub model: String,
    pub http: Client,
    pool: Arc<ConnectionPool>,
    lease: std::sync::Mutex<Option<crate::connection_pool::LeaseGuard>>,
    sticky_key: Option<String>,
}

impl SaleRoute {
    pub(crate) fn id(&self) -> &str {
        &self.connection.id
    }
    pub(crate) fn label(&self) -> &str {
        &self.connection.label
    }
    pub(crate) fn endpoint(&self) -> Option<String> {
        Url::parse(&self.connection.base)
            .ok()
            .map(|url| url.authority().to_owned())
    }
}

impl TokenProvider for SaleRoute {
    fn acquire(&self, provider: &str, model: &str) -> Option<LeasedToken> {
        (provider == self.connection.offer_provider() && is_model_id(model)).then(|| {
            let is_claude_oauth = self.connection.is_claude_oauth();
            let upstream_base = if is_claude_oauth {
                None
            } else {
                Some(match self.connection.protocol {
                    Protocol::Ollama => {
                        format!("{}/v1", self.connection.base.trim_end_matches('/'))
                    }
                    Protocol::GeminiApiKey => {
                        let base = gemini::normalize_base(&self.connection.base)
                            .unwrap_or_else(|_| gemini::DEFAULT_GEMINI_BASE.to_owned());
                        format!("{base}/v1beta")
                    }
                    _ => self.connection.base.clone(),
                })
            };
            let upstream_model = if self.connection.protocol == Protocol::GeminiApiKey {
                None
            } else {
                Some(self.model.clone())
            };
            let upstream_account_id = self
                .connection
                .oauth
                .as_ref()
                .map(|c| c.account_id().to_owned())
                .filter(|s| !s.is_empty());
            let session_id = self
                .connection
                .claude_oauth
                .as_ref()
                .map(claude::Credential::effective_session_id);
            LeasedToken {
                token: self.connection.key.clone(),
                account_id: self.connection.id.clone(),
                upstream_account_id,
                upstream_base,
                upstream_model,
                upstream_wire: Some(match self.connection.protocol {
                    Protocol::Messages => asale_protocol::ids::Wire::Claude,
                    Protocol::Responses => asale_protocol::ids::Wire::Responses,
                    Protocol::GeminiApiKey | Protocol::Antigravity => {
                        asale_protocol::ids::Wire::Gemini
                    }
                    _ => asale_protocol::ids::Wire::Openai,
                }),
                session_id,
                ..Default::default()
            }
        })
    }

    fn report(
        &self,
        _provider: &str,
        _account_id: &str,
        _model: &str,
        outcome: asale_client_core::executor::TaskOutcome,
    ) {
        use asale_client_core::{executor::TaskOutcome, pool::UpstreamErrorKind};
        let Ok(mut guard) = self.lease.lock() else {
            return;
        };
        let Some(mut lease) = guard.take() else {
            return;
        };
        let now_ts = crate::state::now();
        match outcome {
            TaskOutcome::Success { .. } => {
                if let Some(sk) = self.sticky_key.as_deref() {
                    self.pool.record_success_with_ttl(
                        &mut lease,
                        Some(sk),
                        crate::connection_pool::MARKET_STICKY_TTL_SECS,
                        now_ts,
                    );
                } else {
                    self.pool.record_success(&mut lease, None, now_ts);
                }
            }
            TaskOutcome::RateLimited { reset_at }
            | TaskOutcome::QuotaExhausted { reset_at } => {
                self.pool.record_error(
                    &mut lease,
                    UpstreamErrorKind::RateLimited { reset_at },
                    "market sale rate limited",
                    false,
                    now_ts,
                );
            }
            TaskOutcome::AuthFailed => {
                self.pool.record_error(
                    &mut lease,
                    UpstreamErrorKind::AuthFailed,
                    "market sale auth failed",
                    false,
                    now_ts,
                );
            }
            TaskOutcome::Blocked | TaskOutcome::ClientUnsupported => {
                self.pool.record_error(
                    &mut lease,
                    UpstreamErrorKind::Blocked,
                    "market sale blocked",
                    false,
                    now_ts,
                );
            }
            TaskOutcome::Unsupported => {
                self.pool.record_error(
                    &mut lease,
                    UpstreamErrorKind::Unsupported,
                    "market sale unsupported",
                    false,
                    now_ts,
                );
            }
            TaskOutcome::ServerError | TaskOutcome::HandedOff => {
                self.pool.record_error(
                    &mut lease,
                    UpstreamErrorKind::ServerError,
                    "market sale server error",
                    false,
                    now_ts,
                );
            }
        }
    }
}

pub(crate) struct AntigravitySale {
    app: Arc<App>,
    connection: Connection,
    pub model: String,
    is_stream: bool,
    body_bytes: Vec<u8>,
    project: String,
    endpoints: crate::state::AntigravityEndpoints,
    http: Client,
    lease: Option<crate::connection_pool::LeaseGuard>,
    sticky_key: Option<String>,
}

impl AntigravitySale {
    pub(crate) fn id(&self) -> &str {
        &self.connection.id
    }
    pub(crate) fn label(&self) -> &str {
        &self.connection.label
    }
    #[cfg(test)]
    pub(crate) fn body_bytes(&self) -> &[u8] {
        &self.body_bytes
    }

    pub(crate) fn endpoint(&self) -> Option<String> {
        Url::parse(&self.endpoints.inference_base)
            .ok()
            .map(|url| url.authority().to_owned())
    }

    pub(crate) async fn execute(
        mut self,
        payload: HttpRequestPayload,
        out: &tokio::sync::mpsc::UnboundedSender<asale_client_core::protocol::Envelope>,
        sink: Option<&dyn asale_client_core::executor::RecordSink>,
        verifier: &asale_client_core::security::QuotaVerifier,
        mut cancel: tokio::sync::oneshot::Receiver<()>,
    ) {
        use asale_client_core::{
            executor::{usage_from_body, UsageScanner},
            pool::UpstreamErrorKind,
            protocol::{self, Envelope, Usage},
        };
        use base64::{engine::general_purpose::STANDARD as B64, Engine};

        let task_id = payload.task_id.clone();
        let now_ts = crate::state::now();
        if payload.quota_sig.trim().is_empty() {
            let _ = out.send(Envelope::with_id(
                &task_id,
                protocol::T_ERROR,
                json!({"task_id": task_id, "code": "QUOTA_SIG_INVALID", "message": "missing quota grant signature", "retriable": true}),
            ));
            return;
        }
        if let Err(err) = verifier.verify(
            &payload.task_id,
            &payload.model,
            payload.budget_tokens,
            payload.exp,
            &payload.quota_sig,
            now_ts,
        ) {
            let _ = out.send(Envelope::with_id(
                &task_id,
                protocol::T_ERROR,
                json!({"task_id": task_id, "code": "QUOTA_SIG_INVALID", "message": err.to_string(), "retriable": true}),
            ));
            return;
        }

        let wrapped = match asale_client_core::antigravity::request(
            &self.body_bytes,
            &self.model,
            &self.project,
            &task_id,
        ) {
            Ok(bytes) => bytes,
            Err(err) => {
                let _ = out.send(Envelope::with_id(
                    &task_id,
                    protocol::T_ERROR,
                    json!({"task_id": task_id, "code": protocol::codes::UPSTREAM_4XX, "message": format!("Antigravity request build failed: {err}"), "retriable": false}),
                ));
                if let Some(r) = sink {
                    r.record(&task_id, "gemini", &self.connection.id, &self.model, &Usage::default(), "upstream_400").await;
                }
                return;
            }
        };

        let req_url = asale_client_core::antigravity::url_at(
            &self.endpoints.inference_base,
            self.is_stream,
        );
        let ua = asale_client_core::antigravity::user_agent();

        let send_once = |http: &Client, token: &str, body: Vec<u8>, is_stream: bool| {
            let mut req = http
                .post(&req_url)
                .bearer_auth(token)
                .header("user-agent", &ua)
                .header(header::CONTENT_TYPE, "application/json")
                .body(body);
            if !is_stream {
                req = req.timeout(Duration::from_secs(120));
            }
            req.send()
        };

        let first = tokio::select! {
            res = send_once(&self.http, &self.connection.key, wrapped.clone(), self.is_stream) => res,
            _ = &mut cancel => {
                if let Some(r) = sink {
                    r.record(&task_id, "gemini", &self.connection.id, &self.model, &Usage::default(), "canceled").await;
                }
                return;
            }
        };

        let resp = match first {
            Ok(resp) if resp.status() == StatusCode::UNAUTHORIZED => {
                match antigravity::ensure_fresh(
                    &self.app,
                    &self.connection.id,
                    true,
                    &self.endpoints,
                )
                .await
                {
                    Ok(refreshed) => {
                        self.connection = refreshed;
                        let retry = tokio::select! {
                            res = send_once(&self.http, &self.connection.key, wrapped, self.is_stream) => res,
                            _ = &mut cancel => {
                                if let Some(r) = sink {
                                    r.record(&task_id, "gemini", &self.connection.id, &self.model, &Usage::default(), "canceled").await;
                                }
                                return;
                            }
                        };
                        match retry {
                            Ok(r) => r,
                            Err(err) => {
                                if let Some(mut lease) = self.lease.take() {
                                    self.app.connection_pool.record_error(
                                        &mut lease,
                                        UpstreamErrorKind::ServerError,
                                        &err.to_string(),
                                        false,
                                        crate::state::now(),
                                    );
                                }
                                let _ = out.send(Envelope::with_id(
                                    &task_id,
                                    protocol::T_ERROR,
                                    json!({"task_id": task_id, "code": "UPSTREAM_5XX", "message": format!("upstream send: {err}"), "retriable": true}),
                                ));
                                if let Some(r) = sink {
                                    r.record(&task_id, "gemini", &self.connection.id, &self.model, &Usage::default(), "upstream_error").await;
                                }
                                return;
                            }
                        }
                    }
                    Err(err) => {
                        if let Some(mut lease) = self.lease.take() {
                            self.app.connection_pool.record_error(
                                &mut lease,
                                UpstreamErrorKind::AuthFailed,
                                &format!("{err:#}"),
                                false,
                                crate::state::now(),
                            );
                        }
                        let _ = out.send(Envelope::with_id(
                            &task_id,
                            protocol::T_ERROR,
                            json!({"task_id": task_id, "code": protocol::codes::TOKEN_EXPIRED, "message": format!("Antigravity re-auth failed: {err:#}"), "retriable": true}),
                        ));
                        if let Some(r) = sink {
                            r.record(&task_id, "gemini", &self.connection.id, &self.model, &Usage::default(), "upstream_401").await;
                        }
                        return;
                    }
                }
            }
            Ok(resp) => resp,
            Err(err) => {
                if let Some(mut lease) = self.lease.take() {
                    self.app.connection_pool.record_error(
                        &mut lease,
                        UpstreamErrorKind::ServerError,
                        &err.to_string(),
                        false,
                        crate::state::now(),
                    );
                }
                let _ = out.send(Envelope::with_id(
                    &task_id,
                    protocol::T_ERROR,
                    json!({"task_id": task_id, "code": "UPSTREAM_5XX", "message": format!("upstream send: {err}"), "retriable": true}),
                ));
                if let Some(r) = sink {
                    r.record(&task_id, "gemini", &self.connection.id, &self.model, &Usage::default(), "upstream_error").await;
                }
                return;
            }
        };

        let status = resp.status().as_u16();
        if status >= 400 {
            let headers = resp.headers().clone();
            let err_bytes = resp.bytes().await.unwrap_or_default();
            let detail = String::from_utf8_lossy(&err_bytes);
            let now_err = crate::state::now();
            let (code, retriable, kind) = if status == 429 {
                let reset_at =
                    crate::connection_pool::parse_retry_after(&headers, &err_bytes, now_err);
                (
                    protocol::codes::UPSTREAM_RATE_LIMIT,
                    true,
                    Some(UpstreamErrorKind::RateLimited { reset_at }),
                )
            } else if matches!(status, 401 | 403) {
                (
                    protocol::codes::TOKEN_EXPIRED,
                    true,
                    Some(UpstreamErrorKind::AuthFailed),
                )
            } else if status >= 500 {
                (
                    protocol::codes::UPSTREAM_5XX,
                    true,
                    Some(UpstreamErrorKind::ServerError),
                )
            } else {
                (protocol::codes::UPSTREAM_4XX, false, None)
            };
            if let Some(mut lease) = self.lease.take() {
                if let Some(kind) = kind {
                    self.app
                        .connection_pool
                        .record_error(&mut lease, kind, &detail, false, now_err);
                } else if let Some(sk) = self.sticky_key.as_deref() {
                    self.app.connection_pool.record_success_with_ttl(
                        &mut lease,
                        Some(sk),
                        crate::connection_pool::MARKET_STICKY_TTL_SECS,
                        now_err,
                    );
                } else {
                    self.app.connection_pool.record_success(&mut lease, None, now_err);
                }
            }
            let _ = out.send(Envelope::with_id(
                &task_id,
                protocol::T_ERROR,
                json!({"task_id": task_id, "code": code, "message": format!("upstream {status}"), "retriable": retriable}),
            ));
            if let Some(r) = sink {
                r.record(
                    &task_id,
                    "gemini",
                    &self.connection.id,
                    &self.model,
                    &Usage::default(),
                    &format!("upstream_{status}"),
                )
                .await;
            }
            return;
        }

        if let Some(mut lease) = self.lease.take() {
            let now_ok = crate::state::now();
            if let Some(sk) = self.sticky_key.as_deref() {
                self.app.connection_pool.record_success_with_ttl(
                    &mut lease,
                    Some(sk),
                    crate::connection_pool::MARKET_STICKY_TTL_SECS,
                    now_ok,
                );
            } else {
                self.app.connection_pool.record_success(&mut lease, None, now_ok);
            }
        }

        if !self.is_stream {
            let raw = tokio::select! {
                b = resp.bytes() => b,
                _ = &mut cancel => {
                    if let Some(r) = sink {
                        r.record(&task_id, "gemini", &self.connection.id, &self.model, &Usage::default(), "canceled").await;
                    }
                    return;
                }
            };
            let raw = match raw {
                Ok(b) => b,
                Err(err) => {
                    let _ = out.send(Envelope::with_id(
                        &task_id,
                        protocol::T_ERROR,
                        json!({"task_id": task_id, "code": "UPSTREAM_5XX", "message": format!("body: {err}"), "retriable": true}),
                    ));
                    if let Some(r) = sink {
                        r.record(&task_id, "gemini", &self.connection.id, &self.model, &Usage::default(), "upstream_error").await;
                    }
                    return;
                }
            };
            let unwrapped = match asale_client_core::gemini::response(&raw) {
                Ok(b) => b,
                Err(err) => {
                    let _ = out.send(Envelope::with_id(
                        &task_id,
                        protocol::T_ERROR,
                        json!({"task_id": task_id, "code": "UPSTREAM_5XX", "message": format!("Antigravity envelope: {err}"), "retriable": true}),
                    ));
                    if let Some(r) = sink {
                        r.record(&task_id, "gemini", &self.connection.id, &self.model, &Usage::default(), "upstream_error").await;
                    }
                    return;
                }
            };
            let usage = usage_from_body(&unwrapped);
            let _ = out.send(Envelope::with_id(
                &task_id,
                protocol::T_HTTP_RESPONSE,
                json!({
                    "task_id": task_id,
                    "status": status,
                    "body_b64": B64.encode(&unwrapped),
                    "content_type": "application/json",
                    "usage": {
                        "input_tokens": usage.input_tokens,
                        "output_tokens": usage.output_tokens,
                        "cache_read_tokens": usage.cache_read_tokens,
                        "cache_write_tokens": usage.cache_write_tokens
                    }
                }),
            ));
            if let Some(r) = sink {
                r.record(&task_id, "gemini", &self.connection.id, &self.model, &usage, "ok").await;
            }
            return;
        }

        // Streaming path: unwrap Antigravity SSE chunks back to native Gemini SSE frames.
        let _ = out.send(Envelope::with_id(
            &task_id,
            protocol::T_STREAM_START,
            json!({"task_id": task_id, "status": status, "headers": {}}),
        ));
        let mut stream = asale_client_core::gemini::stream(resp, true);
        let mut seq: u64 = 0;
        let mut scan = UsageScanner::new();
        let mut budget_hit = false;

        loop {
            let next = tokio::select! {
                chunk = stream.next() => chunk,
                _ = &mut cancel => {
                    let usage = scan.flush();
                    if let Some(r) = sink {
                        r.record(&task_id, "gemini", &self.connection.id, &self.model, &usage, "canceled").await;
                    }
                    return;
                }
            };
            let Some(chunk) = next else { break };
            let bytes = match chunk {
                Ok(b) => b,
                Err(err) => {
                    let usage = scan.flush();
                    let _ = out.send(Envelope::with_id(
                        &task_id,
                        protocol::T_ERROR,
                        json!({"task_id": task_id, "code": "UPSTREAM_5XX", "message": format!("stream: {err}"), "retriable": true}),
                    ));
                    if let Some(r) = sink {
                        r.record(&task_id, "gemini", &self.connection.id, &self.model, &usage, "stream_error").await;
                    }
                    return;
                }
            };
            scan.push(&bytes);
            if scan.usage().output_tokens > payload.budget_tokens && payload.budget_tokens > 0 {
                budget_hit = true;
            }
            let _ = out.send(Envelope::with_id(
                &task_id,
                protocol::T_STREAM_CHUNK,
                json!({"task_id": task_id, "seq": seq, "data_b64": B64.encode(&bytes)}),
            ));
            seq += 1;
            if budget_hit {
                if !scan.completed() {
                    let _ = out.send(Envelope::with_id(
                        &task_id,
                        protocol::T_ERROR,
                        json!({"task_id": task_id, "code": "BUDGET_EXCEEDED", "message": "output exceeded budget", "retriable": false}),
                    ));
                }
                break;
            }
        }

        let usage = scan.flush();
        let _ = out.send(Envelope::with_id(
            &task_id,
            protocol::T_STREAM_END,
            json!({
                "task_id": task_id,
                "finish_reason": if budget_hit { "budget" } else { "end_turn" },
                "usage": {
                    "input_tokens": usage.input_tokens,
                    "output_tokens": usage.output_tokens,
                    "cache_read_tokens": usage.cache_read_tokens,
                    "cache_write_tokens": usage.cache_write_tokens
                }
            }),
        ));
        if let Some(r) = sink {
            r.record(
                &task_id,
                "gemini",
                &self.connection.id,
                &self.model,
                &usage,
                if budget_hit { "budget" } else { "ok" },
            )
            .await;
        }
    }
}

fn parse_gemini_sale_path(path: &str) -> Option<&'static str> {
    let rest = path.strip_prefix("/v1beta/models/")?;
    let (model_part, method) = rest.rsplit_once(':')?;
    if model_part.is_empty() {
        return None;
    }
    match method {
        "generateContent" => Some("generateContent"),
        "streamGenerateContent" => Some("streamGenerateContent"),
        _ => None,
    }
}

#[derive(Debug)]
pub(crate) struct LaneUnusable(pub(crate) String);

impl std::fmt::Display for LaneUnusable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for LaneUnusable {}

fn cap_gemini_output_tokens(body: &mut Value, budget_tokens: i64) -> Result<()> {
    let gen_cfg = body
        .as_object_mut()
        .context("任务消息格式无效")?
        .entry("generationConfig")
        .or_insert_with(|| json!({}));
    if !gen_cfg.is_object() {
        *gen_cfg = json!({});
    }
    let obj = gen_cfg.as_object_mut().expect("verified object");
    let limit = obj
        .get("maxOutputTokens")
        .and_then(Value::as_i64)
        .unwrap_or(budget_tokens);
    ensure!(limit > 0, "任务输出上限无效");
    obj.insert("maxOutputTokens".into(), json!(limit.min(budget_tokens)));
    Ok(())
}

fn market_sticky_key(affinity_key: Option<&str>) -> Option<String> {
    crate::runner::normalize_affinity_key(affinity_key).map(|key| format!("market:{key}"))
}

fn select_pool_connection(
    app: &App,
    pinned: Connection,
    model: &str,
    quota_guard: &crate::config::QuotaGuardConfig,
    affinity_key: Option<&str>,
) -> Result<(Connection, Option<crate::connection_pool::LeaseGuard>)> {
    let allow_oauth_market = app.oauth_market_allowed();
    pinned
        .market_source_kind()
        .check_market_allowed(allow_oauth_market)
        .map_err(|reason| anyhow!(reason))?;
    if pinned.oauth.is_none() && pinned.protocol != Protocol::Antigravity {
        return Ok((pinned, None));
    }
    let clean_model = model.trim().trim_start_matches("models/");
    let entries = saved()?;
    let mut matching: Vec<Connection> = entries
        .into_iter()
        .filter(|c| {
            c.enabled
                && c.protocol == pinned.protocol
                && c.oauth.is_some() == pinned.oauth.is_some()
                && c.market_source_kind()
                    .check_market_allowed(allow_oauth_market)
                    .is_ok()
                && c.models.iter().any(|m| {
                    m == model || m.trim().trim_start_matches("models/") == clean_model
                })
        })
        .collect();
    if pinned.enabled
        && pinned
            .market_source_kind()
            .check_market_allowed(allow_oauth_market)
            .is_ok()
        && !matching.iter().any(|c| c.id == pinned.id)
    {
        matching.push(pinned.clone());
    }
    let candidates: Vec<PoolCandidate> = matching
        .iter()
        .map(|c| PoolCandidate {
            id: c.id.clone(),
            label: c.label.clone(),
            protocol: c.protocol.as_str().to_owned(),
            models: c.models.clone(),
            enabled: c.enabled,
            priority: 0,
        })
        .collect();
    let now_ts = crate::state::now();
    let mut excluded = std::collections::HashSet::new();
    if pinned.oauth.is_some() {
        for c in &matching {
            if app
                .connection_pool
                .is_market_quota_reserved(&c.id, quota_guard, now_ts)
            {
                excluded.insert(c.id.clone());
            }
        }
    }
    let acquired = if let Some(sticky) = market_sticky_key(affinity_key) {
        app.connection_pool.acquire_with_ttl(
            &candidates,
            clean_model,
            Some(&sticky),
            None,
            &excluded,
            crate::connection_pool::MARKET_STICKY_TTL_SECS,
            now_ts,
        )
    } else {
        // Without a market affinity key, prefer the pinned connection when healthy and
        // below market reserve watermark, falling back to a healthy sibling in the pool.
        app.connection_pool
            .acquire(&candidates, clean_model, None, Some(&pinned.id), &excluded, now_ts)
            .or_else(|| {
                app.connection_pool
                    .acquire(&candidates, clean_model, None, None, &excluded, now_ts)
            })
    };
    if let Some((cand, lease)) = acquired {
        if let Some(conn) = matching.into_iter().find(|c| c.id == cand.id) {
            return Ok((conn, Some(lease)));
        }
    }
    if !excluded.is_empty() {
        return Err(anyhow::Error::new(LaneUnusable(
            "Codex 订阅已达自留水位线，暂停对外接单（本机自用不受影响）".to_owned(),
        )));
    }
    Err(anyhow::Error::new(LaneUnusable(format!(
        "暂无可用账号支持模型 {clean_model}"
    ))))
}

pub(crate) async fn sale_route(
    app: &Arc<App>,
    payload: &mut HttpRequestPayload,
    affinity_key: Option<&str>,
) -> Result<SaleDispatch> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    if app.is_daily_market_cap_reached().await {
        return Err(anyhow::Error::new(LaneUnusable(
            "已达今日对外 Token 上限，暂停对外接单（次日 0 点自动恢复，本机调用不受影响）"
                .to_owned(),
        )));
    }
    let sticky_key = market_sticky_key(affinity_key);
    let (pinned, model) = resolve(&payload.model)?;
    ensure!(pinned.enabled, "此模型来源已停用");
    pinned
        .market_source_kind()
        .check_market_allowed(app.oauth_market_allowed())
        .map_err(|reason| anyhow!(reason))?;
    let protocol = pinned.protocol;
    ensure!(
        payload.upstream.provider == pinned.offer_provider(),
        "任务与报价来源不符"
    );
    ensure!(payload.upstream.method == "POST", "任务协议与报价来源不符");
    let path = Url::parse(&payload.upstream.url)?.path().to_owned();

    if protocol == Protocol::Antigravity {
        let method = parse_gemini_sale_path(&path).context("任务协议与报价来源不符")?;
        let is_stream = method == "streamGenerateContent";
        let mut body: Value = serde_json::from_slice(&STANDARD.decode(&payload.upstream.body_b64)?)?;
        ensure!(body.is_object(), "任务消息格式无效");
        cap_gemini_output_tokens(&mut body, payload.budget_tokens)?;
        let clean_model = model.trim().trim_start_matches("models/").to_owned();
        let config = app.config.read().await.clone();
        let (chosen, lease) =
            select_pool_connection(app, pinned, &clean_model, &config.quota_guard, affinity_key)?;
        let endpoints = app.antigravity_endpoints().await;
        let resolved_proxy = app
            .resolve_effective_proxy_url(&chosen.network_policy, &config)
            .await
            .map_err(|e| anyhow::Error::new(LaneUnusable(format!("网络出口配置无效：{e}"))))?;
        let canary_client = app
            .proxy_clients
            .client_for_resolved(resolved_proxy.clone(), false, true)
            .map_err(|e| anyhow::Error::new(LaneUnusable(format!("网络出口配置无效：{e}"))))?;
        if let Err(err) = app
            .proxy_clients
            .verify_egress_canary(
                &chosen.network_policy,
                &canary_client,
                "antigravity",
                &endpoints.inference_base,
                resolved_proxy.as_deref(),
                None,
                None,
            )
            .await
        {
            return Err(anyhow::Error::new(LaneUnusable(err)));
        }
        let chosen = antigravity::ensure_fresh(app, &chosen.id, false, &endpoints).await?;
        let (chosen, project) = antigravity::ensure_project(app, &chosen.id, &endpoints).await?;
        let http = app
            .proxy_clients
            .client_for_resolved(resolved_proxy, is_stream, true)
            .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
        let body_bytes = serde_json::to_vec(&body)?;
        return Ok(SaleDispatch::Antigravity(AntigravitySale {
            app: Arc::clone(app),
            connection: chosen,
            model: clean_model,
            is_stream,
            body_bytes,
            project,
            endpoints,
            http,
            lease,
            sticky_key,
        }));
    }

    if protocol == Protocol::GeminiApiKey {
        let method = parse_gemini_sale_path(&path).context("任务协议与报价来源不符")?;
        let is_stream = method == "streamGenerateContent";
        let mut body: Value = serde_json::from_slice(&STANDARD.decode(&payload.upstream.body_b64)?)?;
        ensure!(body.is_object(), "任务消息格式无效");
        cap_gemini_output_tokens(&mut body, payload.budget_tokens)?;
        let clean_model = model.trim().trim_start_matches("models/").to_owned();
        payload.stream = is_stream;
        payload.upstream.body_b64 = STANDARD.encode(serde_json::to_vec(&body)?);
        payload.upstream.url = if is_stream {
            format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{clean_model}:streamGenerateContent?alt=sse"
            )
        } else {
            format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{clean_model}:generateContent"
            )
        };
        payload.upstream.headers.clear();
        payload
            .upstream
            .headers
            .insert("content-type".into(), json!("application/json"));
        let config = app.config.read().await.clone();
        let http = pinned.http_client(app, &config, is_stream).await?;
        return Ok(SaleDispatch::Executor(SaleRoute {
            connection: pinned,
            model: clean_model,
            http,
            pool: Arc::clone(&app.connection_pool),
            lease: std::sync::Mutex::new(None),
            sticky_key: None,
        }));
    }

    let path_ok = if protocol == Protocol::Responses {
        path == "/v1/responses" || path == "/backend-api/codex/responses"
    } else {
        path == format!("/v1/{}", protocol.resource())
    };
    ensure!(path_ok, "任务协议与报价来源不符");
    let mut body: Value = serde_json::from_slice(&STANDARD.decode(&payload.upstream.body_b64)?)?;
    ensure!(body.is_object(), "任务消息格式无效");

    if pinned.oauth.is_some() {
        if let Some(limit) = body["max_output_tokens"].as_i64() {
            ensure!(limit > 0, "任务输出上限无效");
            body["max_output_tokens"] = json!(limit.min(payload.budget_tokens));
        }
        crate::control::prepare_codex_body(&mut body);
        body["stream"] = json!(true);
        body["store"] = json!(false);
        if !body["instructions"].is_string() {
            body["instructions"] = json!("You are a helpful assistant.");
        }
        let config = app.config.read().await.clone();
        let (chosen, lease) =
            select_pool_connection(app, pinned, &model, &config.quota_guard, affinity_key)?;
        let resolved_proxy = app
            .resolve_effective_proxy_url(&chosen.network_policy, &config)
            .await
            .map_err(|e| anyhow::Error::new(LaneUnusable(format!("网络出口配置无效：{e}"))))?;
        let canary_client = app
            .proxy_clients
            .client_for_resolved(resolved_proxy.clone(), false, true)
            .map_err(|e| anyhow::Error::new(LaneUnusable(format!("网络出口配置无效：{e}"))))?;
        let codex_endpoint = Url::parse(&chosen.base)
            .and_then(|base| base.join("responses"))
            .unwrap_or_else(|_| {
                Url::parse("https://chatgpt.com/backend-api/codex/responses")
                    .expect("static codex responses url")
            });
        if let Err(err) = app
            .proxy_clients
            .verify_egress_canary(
                &chosen.network_policy,
                &canary_client,
                "codex",
                codex_endpoint.as_str(),
                resolved_proxy.as_deref(),
                None,
                None,
            )
            .await
        {
            return Err(anyhow::Error::new(LaneUnusable(err)));
        }
        let chosen = codex::refresh_if_needed(app, &chosen.id, false).await?;
        let mut ws_body = body.clone();
        ws_body["model"] = json!(model);
        payload.upstream.body_b64 = STANDARD.encode(serde_json::to_vec(&body)?);
        payload.upstream.url = "https://chatgpt.com/backend-api/codex/responses".into();
        payload.upstream.headers.clear();
        payload
            .upstream
            .headers
            .insert("content-type".into(), json!("application/json"));
        payload.upstream.headers.insert(
            "user-agent".into(),
            json!(asale_client_core::executor::codex_user_agent()),
        );
        let http = app
            .proxy_clients
            .client_for_resolved(resolved_proxy.clone(), true, true)
            .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
        let route = SaleRoute {
            connection: chosen,
            model,
            http,
            pool: Arc::clone(&app.connection_pool),
            lease: std::sync::Mutex::new(lease),
            sticky_key,
        };
        return Ok(SaleDispatch::Codex(CodexSale {
            route,
            endpoint: codex_endpoint,
            body: ws_body,
            resolved_proxy,
        }));
    }

    let limit_key = if protocol == Protocol::Responses {
        "max_output_tokens"
    } else if body.get("max_completion_tokens").is_some() {
        "max_completion_tokens"
    } else {
        "max_tokens"
    };
    let limit = body[limit_key].as_i64().unwrap_or(payload.budget_tokens);
    ensure!(limit > 0, "任务输出上限无效");
    body[limit_key] = json!(limit.min(payload.budget_tokens));
    if path == "/v1/chat/completions"
        && (payload.stream || body.get("stream").and_then(Value::as_bool) == Some(true))
    {
        let opts = body
            .as_object_mut()
            .expect("verified object")
            .entry("stream_options")
            .or_insert_with(|| json!({}));
        if !opts.is_object() {
            *opts = json!({});
        }
        let obj = opts.as_object_mut().expect("verified object");
        if obj.get("include_usage").is_none_or(Value::is_null) {
            obj.insert("include_usage".into(), json!(true));
        }
    }
    let preserved_beta = if protocol == Protocol::Messages {
        payload
            .upstream
            .headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("anthropic-beta"))
            .and_then(|(_, v)| v.as_str())
            .map(str::to_owned)
    } else {
        None
    };
    let preserved_version = if protocol == Protocol::Messages {
        payload
            .upstream
            .headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("anthropic-version"))
            .and_then(|(_, v)| v.as_str())
            .map(str::to_owned)
    } else {
        None
    };
    payload.upstream.body_b64 = STANDARD.encode(serde_json::to_vec(&body)?);
    payload.upstream.url = if protocol == Protocol::Messages {
        "https://api.anthropic.com/v1/messages".into()
    } else {
        format!("https://placeholder.invalid{path}")
    };
    payload.upstream.headers.clear();
    payload
        .upstream
        .headers
        .insert("content-type".into(), json!("application/json"));
    if let Some(beta) = preserved_beta {
        payload
            .upstream
            .headers
            .insert("anthropic-beta".into(), json!(beta));
    }
    if let Some(version) = preserved_version {
        payload
            .upstream
            .headers
            .insert("anthropic-version".into(), json!(version));
    }
    let config = app.config.read().await.clone();
    let pinned = if pinned.is_claude_oauth() && pinned.claude_oauth.is_some() {
        let endpoints = app.claude_oauth_endpoints().await;
        claude::ensure_fresh(app, &pinned.id, None, &endpoints).await?
    } else {
        pinned
    };
    let http = if matches!(protocol, Protocol::Ollama) {
        crate::ollama::client().clone()
    } else {
        pinned.http_client(app, &config, payload.stream).await?
    };
    Ok(SaleDispatch::Executor(SaleRoute {
        connection: pinned,
        model,
        http,
        pool: Arc::clone(&app.connection_pool),
        lease: std::sync::Mutex::new(None),
        sticky_key: None,
    }))
}

fn is_loopback_host(host: &str) -> bool {
    let bare = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.');
    bare.eq_ignore_ascii_case("localhost")
        || bare.to_ascii_lowercase().ends_with(".localhost")
        || bare
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

fn is_loopback_base_url(base: &str) -> bool {
    let Ok(url) = Url::parse(base.trim()) else {
        return false;
    };
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    url.host_str().is_some_and(is_loopback_host)
}

fn parse_loopback_host_port(raw_host: &str) -> Option<u16> {
    let trimmed = raw_host.trim();
    if trimmed.is_empty() {
        return None;
    }
    let url = Url::parse(&format!("http://{trimmed}")).ok()?;
    let host = url.host_str()?;
    if !is_loopback_host(host) {
        return None;
    }
    url.port_or_known_default()
}

pub(crate) struct PrivateBridgeOriginCtx {
    effective_cat_origin: Option<String>,
    bound_cat_origin: Option<String>,
    own_loopback_ports: Vec<u16>,
}

pub(crate) async fn build_private_bridge_origin_ctx(
    app: &App,
    cfg: &Config,
    host_header: Option<&str>,
) -> PrivateBridgeOriginCtx {
    let (effective_gw, _, _) = app.resolve_global_cat_relay(cfg).await;
    let effective_cat_origin = normalize_origin(&effective_gw);
    let bound_cat_origin = app
        .binding
        .read()
        .await
        .as_ref()
        .and_then(|b| normalize_origin(&b.gateway_url));
    let mut own_loopback_ports = Vec::new();
    if let Some(p) = app.local_listen_port() {
        own_loopback_ports.push(p);
    }
    if let Some(p) = host_header.and_then(parse_loopback_host_port) {
        if !own_loopback_ports.contains(&p) {
            own_loopback_ports.push(p);
        }
    }
    PrivateBridgeOriginCtx {
        effective_cat_origin,
        bound_cat_origin,
        own_loopback_ports,
    }
}

pub(crate) fn check_private_bridge_origin_with_ctx(
    conn: &Connection,
    ctx: &PrivateBridgeOriginCtx,
) -> Result<()> {
    ensure!(
        conn.protocol != Protocol::CatPlatform,
        ERR_CAT_PLATFORM_LOCAL_ONLY
    );
    let conn_origin = normalize_origin(&conn.normalized_origin());
    if let (Some(co), Some(gw)) = (conn_origin.as_deref(), ctx.effective_cat_origin.as_deref()) {
        ensure!(
            !co.eq_ignore_ascii_case(gw),
            "此来源指向当前 CAT 网关地址，暂不支持映射到 CAT，避免重复转发"
        );
    }
    if let (Some(co), Some(bgw)) = (conn_origin.as_deref(), ctx.bound_cat_origin.as_deref()) {
        ensure!(
            !co.eq_ignore_ascii_case(bgw),
            "此来源指向已绑定的 CAT 网关地址，暂不支持映射到 CAT，避免重复转发"
        );
    }
    if let Ok(parsed) = Url::parse(conn.base.trim()) {
        if let Some(host) = parsed.host_str() {
            if is_loopback_host(host) {
                if let Some(tp) = parsed.port_or_known_default() {
                    ensure!(
                        !ctx.own_loopback_ports.contains(&tp),
                        "此来源指向 ModelCat 本机端口，暂不支持映射到 CAT，避免重复转发"
                    );
                }
            }
        }
    }
    Ok(())
}

pub(crate) async fn validate_private_bridge_origin(
    app: &App,
    conn: &Connection,
    cfg: &Config,
    host_header: Option<&str>,
) -> Result<()> {
    let ctx = build_private_bridge_origin_ctx(app, cfg, host_header).await;
    check_private_bridge_origin_with_ctx(conn, &ctx)
}

#[derive(Deserialize)]
pub(crate) struct PrivateBridgeToggle {
    enabled: bool,
}

pub(crate) async fn set_private_bridge(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: axum::http::HeaderMap,
    Json(input): Json<PrivateBridgeToggle>,
) -> Response {
    let host_header = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let _mutation_guard = app.mutation.lock().await;
    let _guard = app.connection_setup.lock().await;
    let mut entries = match saved() {
        Ok(list) => list,
        Err(err) => return failure(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    let Some(idx) = entries.iter().position(|e| e.id == id) else {
        return failure(StatusCode::NOT_FOUND, "未找到该来源");
    };
    if entries[idx].protocol == Protocol::CatPlatform {
        return failure(StatusCode::BAD_REQUEST, ERR_CAT_PLATFORM_LOCAL_ONLY);
    }
    let cfg = app.config.read().await.clone();
    if input.enabled {
        if let Err(err) = validate_private_bridge_origin(
            &app,
            &entries[idx],
            &cfg,
            host_header.as_deref(),
        )
        .await
        {
            return failure(StatusCode::BAD_REQUEST, err);
        }
    }
    entries[idx].private_bridge_enabled = input.enabled;
    if let Err(err) = persist(&entries) {
        return failure(StatusCode::INTERNAL_SERVER_ERROR, err);
    }
    let origin_ctx = build_private_bridge_origin_ctx(&app, &cfg, host_header.as_deref()).await;
    let view = entries[idx].view_with_context_and_origin(
        Some(&app.connection_pool),
        Some(&app.proxy_clients),
        Some(&cfg.quota_guard),
        Some(&origin_ctx),
        crate::state::now(),
    );
    drop(_guard);
    drop(_mutation_guard);
    app.private_offers_changed.notify_one();
    crate::gateway::sync_private_offers_best_effort(Arc::clone(&app));
    Json(view).into_response()
}

#[derive(Deserialize)]
pub(crate) struct ConnectionEnabledToggle {
    enabled: bool,
}

pub(crate) async fn set_enabled(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: axum::http::HeaderMap,
    Json(input): Json<ConnectionEnabledToggle>,
) -> Response {
    let host_header = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let _mutation_guard = app.mutation.lock().await;
    let _guard = app.connection_setup.lock().await;
    let mut entries = match saved() {
        Ok(list) => list,
        Err(err) => return failure(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    let Some(idx) = entries.iter().position(|e| e.id == id) else {
        return failure(StatusCode::NOT_FOUND, "未找到该来源");
    };
    let became_disabled = entries[idx].enabled && !input.enabled;
    let is_cat_platform = entries[idx].protocol == Protocol::CatPlatform;
    let bridge_affected = entries[idx].private_bridge_enabled;
    entries[idx].enabled = input.enabled;
    if let Err(err) = persist(&entries) {
        return failure(StatusCode::INTERNAL_SERVER_ERROR, err);
    }
    if is_cat_platform {
        app.cat_catalog_gen
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
    let cfg = app.config.read().await.clone();
    let origin_ctx = build_private_bridge_origin_ctx(&app, &cfg, host_header.as_deref()).await;
    let aliases = compute_readable_aliases(&entries);
    let pricing = app.pricing.read().await.clone();
    let view = entries[idx].view_with_context_origin_and_aliases(
        Some(&app.connection_pool),
        Some(&app.proxy_clients),
        Some(&cfg.quota_guard),
        Some(&origin_ctx),
        Some(&aliases),
        Some(&pricing),
        crate::state::now(),
    );
    drop(_guard);
    drop(_mutation_guard);
    if became_disabled {
        match disable_offers_for_connection(&app, &id).await {
            Ok(disabled_models) => {
                app.disable_gateway_quotes(disabled_models, "disable_connection")
                    .await;
            }
            Err(err) => {
                tracing::warn!(
                    connection_id = %id,
                    error = %err,
                    "failed to disable offers after pausing connection"
                );
            }
        }
    }
    if bridge_affected {
        app.private_offers_changed.notify_one();
        crate::gateway::sync_private_offers_best_effort(Arc::clone(&app));
    }
    Json(view).into_response()
}

pub(crate) async fn reset_all_private_bridges(app: &App) -> Result<usize> {
    let _guard = app.connection_setup.lock().await;
    let mut entries = saved()?;
    let mut changed = 0usize;
    for entry in &mut entries {
        if entry.private_bridge_enabled {
            entry.private_bridge_enabled = false;
            changed += 1;
        }
    }
    if changed > 0 {
        persist(&entries)?;
    }
    Ok(changed)
}

pub(crate) async fn private_bridge_enabled_count_from_entries(
    app: &App,
    cfg: &Config,
    entries: &[Connection],
) -> usize {
    let origin_ctx = build_private_bridge_origin_ctx(app, cfg, None).await;
    entries
        .iter()
        .filter(|conn| {
            conn.enabled
                && conn.private_bridge_enabled
                && conn.protocol != Protocol::CatPlatform
                && check_private_bridge_origin_with_ctx(conn, &origin_ctx).is_ok()
        })
        .count()
}

pub(crate) async fn private_bridge_enabled_count(app: &App, cfg: &Config) -> usize {
    let entries = match saved() {
        Ok(list) => list,
        Err(_) => return 0,
    };
    private_bridge_enabled_count_from_entries(app, cfg, &entries).await
}

pub(crate) async fn private_bridge_model_summary(
    app: &App,
    cfg: &Config,
) -> (usize, Option<String>, Option<String>) {
    let offers = match private_bridge_offers(app, cfg).await {
        Ok(list) => list,
        Err(_) => return (0, None, None),
    };
    let mut unique: Vec<(String, String)> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    for offer in offers {
        if seen.insert(offer.model.clone()) {
            unique.push((offer.model, offer.wire));
        }
    }
    let sample = unique.first().map(|(m, _)| format!("my/{m}"));
    let sample_wire = unique
        .first()
        .map(|(_, w)| w.trim().to_owned())
        .filter(|w| !w.is_empty());
    (unique.len(), sample, sample_wire)
}

fn is_valid_private_bridge_model_name(canonical: &str) -> bool {
    !canonical.is_empty()
        && canonical.len() <= 128
        && !canonical.starts_with("my/")
        && !canonical.contains('/')
        && !canonical.contains('|')
        && !canonical
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
}

pub(crate) async fn private_bridge_offers(
    app: &App,
    cfg: &Config,
) -> Result<Vec<PrivateBridgeOffer>> {
    let entries = saved()?;
    let origin_ctx = build_private_bridge_origin_ctx(app, cfg, None).await;
    let non_chat_filters = app.pricing.read().await.effective_non_chat_filters();
    let mut out = Vec::new();
    let mut seen: std::collections::HashSet<(String, String, String)> =
        std::collections::HashSet::new();
    'outer: for conn in entries {
        if !conn.enabled || !conn.private_bridge_enabled || conn.protocol == Protocol::CatPlatform {
            continue;
        }
        if check_private_bridge_origin_with_ctx(&conn, &origin_ctx).is_err() {
            continue;
        }
        let provider = conn.offer_provider().to_owned();
        let wire = conn.protocol.wire().to_owned();
        if wire.is_empty() {
            continue;
        }
        let source_kind = conn.market_source_kind().as_str().to_owned();
        for (index, raw_model) in conn.models.iter().enumerate() {
            let canonical = raw_model.trim().trim_start_matches("models/");
            if !is_valid_private_bridge_model_name(canonical)
                || non_chat_filters.matches(canonical)
            {
                continue;
            }
            if !seen.insert((conn.id.clone(), canonical.to_owned(), wire.clone())) {
                continue;
            }
            let (context_window, max_output_tokens) =
                crate::model_capabilities::local_limits(canonical);
            out.push(PrivateBridgeOffer {
                connection_ref: conn.id.clone(),
                model: canonical.to_owned(),
                upstream_model: conn.model_id(index),
                provider: provider.clone(),
                wire: wire.clone(),
                source_kind: source_kind.clone(),
                context_window,
                max_output_tokens,
                paused: cfg.private_bridge_paused,
            });
            if out.len() >= MAX_PRIVATE_BRIDGE_OFFERS {
                break 'outer;
            }
        }
    }
    Ok(out)
}

async fn resolve_private_route_proxy_and_canary(
    app: &App,
    pinned: &Connection,
    config: &Config,
    provider: &str,
    target_url: &str,
) -> Result<Option<String>> {
    let resolved_proxy = app
        .resolve_effective_proxy_url(&pinned.network_policy, config)
        .await
        .map_err(|e| anyhow::Error::new(LaneUnusable(format!("网络出口配置无效：{e}"))))?;
    let is_oauth = pinned.protocol == Protocol::Antigravity
        || pinned.is_codex_oauth()
        || pinned.is_claude_oauth();
    let needs_canary = matches!(
        pinned.network_policy.mode,
        EgressMode::DedicatedProxy { .. } | EgressMode::CatRelay { .. }
    ) || (is_oauth
        && matches!(pinned.network_policy.mode, EgressMode::InheritWorkspace)
        && resolved_proxy.is_some());
    if needs_canary {
        let canary_client = app
            .proxy_clients
            .client_for_resolved(resolved_proxy.clone(), false, true)
            .map_err(|e| anyhow::Error::new(LaneUnusable(format!("网络出口配置无效：{e}"))))?;
        if let Err(err) = app
            .proxy_clients
            .verify_egress_canary(
                &pinned.network_policy,
                &canary_client,
                provider,
                target_url,
                resolved_proxy.as_deref(),
                None,
                None,
            )
            .await
        {
            return Err(anyhow::Error::new(LaneUnusable(err)));
        }
    }
    Ok(resolved_proxy)
}

/// Dedicated exact-pin dispatch for signed `private_self` jobs.
///
/// Security invariants:
/// - NEVER calls `sale_route` or `select_pool_connection` (zero sibling substitution).
/// - Bypasses `cfg.paused`, `daily_market_cap`, `quota_guard`, and public market checks.
/// - Enforces `!cfg.private_bridge_paused`, exact `conn.id == target.connection_ref`,
///   `conn.enabled && conn.private_bridge_enabled`, non-`CatPlatform`, provider & wire match,
///   anti-loop origin validation, and preserves `conn.network_policy` + `verify_egress_canary`
///   consistently across all connection types.
pub(crate) async fn private_route(
    app: &Arc<App>,
    payload: &mut HttpRequestPayload,
    target: &asale_client_core::protocol::PrivateTarget,
) -> Result<SaleDispatch> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let config = app.config.read().await.clone();
    ensure!(!config.private_bridge_paused, "远程访问已暂停");
    ensure!(is_model_id(&payload.model), "远程访问任务缺少远程调用 ID");
    let (pinned, model) = resolve(&payload.model)?;
    ensure!(
        pinned.id == target.connection_ref,
        "远程访问目标来源不匹配"
    );
    ensure!(pinned.enabled, "此模型来源已停用");
    ensure!(pinned.private_bridge_enabled, "此来源未映射到 CAT");
    ensure!(
        pinned.protocol != Protocol::CatPlatform,
        ERR_CAT_PLATFORM_LOCAL_ONLY
    );
    ensure!(
        payload.upstream.provider == pinned.offer_provider(),
        "远程访问任务与来源提供商不符"
    );
    if !target.upstream_model.trim().is_empty() {
        ensure!(
            target.upstream_model == payload.model,
            "远程访问任务模型与签名目标不符"
        );
    }
    if !target.provider.trim().is_empty() {
        ensure!(
            target.provider == payload.upstream.provider,
            "远程访问任务提供商与签名目标不符"
        );
    }
    if !target.model.trim().is_empty() {
        let target_canonical = target
            .model
            .trim()
            .strip_prefix("my/")
            .unwrap_or(target.model.trim())
            .trim_start_matches("models/");
        let resolved_canonical = model.trim().trim_start_matches("models/");
        ensure!(
            target_canonical == resolved_canonical,
            "远程访问任务模型与签名目标不符"
        );
    }
    ensure!(
        !target.wire.is_empty() && target.wire == pinned.protocol.wire(),
        "远程访问任务与来源协议不符"
    );
    ensure!(payload.upstream.method == "POST", "远程访问请求方法无效");
    validate_private_bridge_origin(app, &pinned, &config, None).await?;

    let protocol = pinned.protocol;
    let path = Url::parse(&payload.upstream.url)?.path().to_owned();

    if protocol == Protocol::Antigravity {
        let method = parse_gemini_sale_path(&path).context("请求协议与来源不匹配")?;
        let is_stream = method == "streamGenerateContent";
        let mut body: Value = serde_json::from_slice(&STANDARD.decode(&payload.upstream.body_b64)?)?;
        ensure!(body.is_object(), "任务消息格式无效");
        cap_gemini_output_tokens(&mut body, payload.budget_tokens)?;
        let clean_model = model.trim().trim_start_matches("models/").to_owned();
        let endpoints = app.antigravity_endpoints().await;
        let resolved_proxy = resolve_private_route_proxy_and_canary(
            app,
            &pinned,
            &config,
            "antigravity",
            &endpoints.inference_base,
        )
        .await?;
        let chosen = antigravity::ensure_fresh(app, &pinned.id, false, &endpoints).await?;
        let (chosen, project) = antigravity::ensure_project(app, &chosen.id, &endpoints).await?;
        let http = app
            .proxy_clients
            .client_for_resolved(resolved_proxy, is_stream, true)
            .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
        let body_bytes = serde_json::to_vec(&body)?;
        return Ok(SaleDispatch::Antigravity(AntigravitySale {
            app: Arc::clone(app),
            connection: chosen,
            model: clean_model,
            is_stream,
            body_bytes,
            project,
            endpoints,
            http,
            lease: None,
            sticky_key: None,
        }));
    }

    if protocol == Protocol::GeminiApiKey {
        let method = parse_gemini_sale_path(&path).context("请求协议与来源不匹配")?;
        let is_stream = method == "streamGenerateContent";
        let mut body: Value = serde_json::from_slice(&STANDARD.decode(&payload.upstream.body_b64)?)?;
        ensure!(body.is_object(), "任务消息格式无效");
        cap_gemini_output_tokens(&mut body, payload.budget_tokens)?;
        let clean_model = model.trim().trim_start_matches("models/").to_owned();
        let gemini_base = gemini::normalize_base(&pinned.base)
            .unwrap_or_else(|_| gemini::DEFAULT_GEMINI_BASE.to_owned());
        let resolved_proxy = resolve_private_route_proxy_and_canary(
            app,
            &pinned,
            &config,
            pinned.offer_provider(),
            &gemini_base,
        )
        .await?;
        payload.stream = is_stream;
        payload.upstream.body_b64 = STANDARD.encode(serde_json::to_vec(&body)?);
        payload.upstream.url = if is_stream {
            format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{clean_model}:streamGenerateContent?alt=sse"
            )
        } else {
            format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{clean_model}:generateContent"
            )
        };
        payload.upstream.headers.clear();
        payload
            .upstream
            .headers
            .insert("content-type".into(), json!("application/json"));
        let http = app
            .proxy_clients
            .client_for_resolved(resolved_proxy, is_stream, true)
            .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
        return Ok(SaleDispatch::Executor(SaleRoute {
            connection: pinned,
            model: clean_model,
            http,
            pool: Arc::clone(&app.connection_pool),
            lease: std::sync::Mutex::new(None),
            sticky_key: None,
        }));
    }

    let path_ok = if protocol == Protocol::Responses {
        path == "/v1/responses" || path == "/backend-api/codex/responses"
    } else {
        path == format!("/v1/{}", protocol.resource())
    };
    ensure!(path_ok, "请求协议与来源不匹配");
    let mut body: Value = serde_json::from_slice(&STANDARD.decode(&payload.upstream.body_b64)?)?;
    ensure!(body.is_object(), "任务消息格式无效");

    if pinned.is_codex_oauth() {
        if let Some(limit) = body["max_output_tokens"].as_i64() {
            ensure!(limit > 0, "任务输出上限无效");
            body["max_output_tokens"] = json!(limit.min(payload.budget_tokens));
        }
        crate::control::prepare_codex_body(&mut body);
        body["stream"] = json!(true);
        body["store"] = json!(false);
        if !body["instructions"].is_string() {
            body["instructions"] = json!("You are a helpful assistant.");
        }
        let codex_endpoint = Url::parse(&pinned.base)
            .and_then(|base| base.join("responses"))
            .unwrap_or_else(|_| {
                Url::parse("https://chatgpt.com/backend-api/codex/responses")
                    .expect("static codex responses url")
            });
        let resolved_proxy = resolve_private_route_proxy_and_canary(
            app,
            &pinned,
            &config,
            "codex",
            codex_endpoint.as_str(),
        )
        .await?;
        let chosen = codex::refresh_if_needed(app, &pinned.id, false).await?;
        let mut ws_body = body.clone();
        ws_body["model"] = json!(model);
        payload.upstream.body_b64 = STANDARD.encode(serde_json::to_vec(&body)?);
        payload.upstream.url = "https://chatgpt.com/backend-api/codex/responses".into();
        payload.upstream.headers.clear();
        payload
            .upstream
            .headers
            .insert("content-type".into(), json!("application/json"));
        payload.upstream.headers.insert(
            "user-agent".into(),
            json!(asale_client_core::executor::codex_user_agent()),
        );
        let http = app
            .proxy_clients
            .client_for_resolved(resolved_proxy.clone(), true, true)
            .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
        let route = SaleRoute {
            connection: chosen,
            model,
            http,
            pool: Arc::clone(&app.connection_pool),
            lease: std::sync::Mutex::new(None),
            sticky_key: None,
        };
        return Ok(SaleDispatch::Codex(CodexSale {
            route,
            endpoint: codex_endpoint,
            body: ws_body,
            resolved_proxy,
        }));
    }

    let limit_key = if protocol == Protocol::Responses {
        "max_output_tokens"
    } else if body.get("max_completion_tokens").is_some() {
        "max_completion_tokens"
    } else {
        "max_tokens"
    };
    let limit = body[limit_key].as_i64().unwrap_or(payload.budget_tokens);
    ensure!(limit > 0, "任务输出上限无效");
    body[limit_key] = json!(limit.min(payload.budget_tokens));
    if path == "/v1/chat/completions"
        && (payload.stream || body.get("stream").and_then(Value::as_bool) == Some(true))
    {
        let opts = body
            .as_object_mut()
            .expect("verified object")
            .entry("stream_options")
            .or_insert_with(|| json!({}));
        if !opts.is_object() {
            *opts = json!({});
        }
        let obj = opts.as_object_mut().expect("verified object");
        if obj.get("include_usage").is_none_or(Value::is_null) {
            obj.insert("include_usage".into(), json!(true));
        }
    }
    let preserved_beta = if protocol == Protocol::Messages {
        payload
            .upstream
            .headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("anthropic-beta"))
            .and_then(|(_, v)| v.as_str())
            .map(str::to_owned)
    } else {
        None
    };
    let preserved_version = if protocol == Protocol::Messages {
        payload
            .upstream
            .headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("anthropic-version"))
            .and_then(|(_, v)| v.as_str())
            .map(str::to_owned)
    } else {
        None
    };
    payload.upstream.body_b64 = STANDARD.encode(serde_json::to_vec(&body)?);
    payload.upstream.url = if protocol == Protocol::Messages {
        "https://api.anthropic.com/v1/messages".into()
    } else {
        format!("https://placeholder.invalid{path}")
    };
    payload.upstream.headers.clear();
    payload
        .upstream
        .headers
        .insert("content-type".into(), json!("application/json"));
    if let Some(beta) = preserved_beta {
        payload
            .upstream
            .headers
            .insert("anthropic-beta".into(), json!(beta));
    }
    if let Some(version) = preserved_version {
        payload
            .upstream
            .headers
            .insert("anthropic-version".into(), json!(version));
    }
    let pinned = if pinned.is_claude_oauth() && pinned.claude_oauth.is_some() {
        let endpoints = app.claude_oauth_endpoints().await;
        claude::ensure_fresh(app, &pinned.id, None, &endpoints).await?
    } else {
        pinned
    };
    let http = if matches!(protocol, Protocol::Ollama)
        && !matches!(
            pinned.network_policy.mode,
            EgressMode::DedicatedProxy { .. } | EgressMode::CatRelay { .. }
        )
    {
        crate::ollama::client().clone()
    } else {
        let resolved_proxy = resolve_private_route_proxy_and_canary(
            app,
            &pinned,
            &config,
            pinned.offer_provider(),
            &pinned.base,
        )
        .await?;
        if matches!(protocol, Protocol::Ollama) {
            app.proxy_clients
                .client_for_resolved(resolved_proxy, payload.stream, true)
                .map_err(|e| anyhow!("网络出口配置无效：{e}"))?
        } else if matches!(pinned.network_policy.mode, EgressMode::InheritWorkspace)
            && resolved_proxy.is_none()
        {
            pinned.http_client(app, &config, payload.stream).await?
        } else {
            app.proxy_clients
                .client_for_resolved(resolved_proxy, payload.stream, true)
                .map_err(|e| anyhow!("网络出口配置无效：{e}"))?
        }
    };
    Ok(SaleDispatch::Executor(SaleRoute {
        connection: pinned,
        model,
        http,
        pool: Arc::clone(&app.connection_pool),
        lease: std::sync::Mutex::new(None),
        sticky_key: None,
    }))
}

#[derive(Deserialize)]
pub(crate) struct Trial {
    model: String,
    prompt: String,
    #[serde(default)]
    stream: bool,
    #[serde(default)]
    trace: Option<String>,
}

pub(crate) async fn trial(State(app): State<Arc<App>>, Json(input): Json<Trial>) -> Response {
    let prompt = input.prompt.trim();
    if prompt.is_empty() || prompt.len() > 8192 {
        return failure(StatusCode::BAD_REQUEST, "请输入 1 到 8192 字节的测试消息");
    }
    let trace = input.trace.as_deref().and_then(|trace| Uuid::parse_str(trace).ok());
    if is_model_id(&input.model) {
        run_trial_with_trace(app, &input.model, prompt, trace, input.stream).await
    } else if let Some(resolved_id) = resolve_readable_alias(&input.model, None) {
        run_trial_with_trace(app, &resolved_id, prompt, trace, input.stream).await
    } else {
        crate::control::trial_saved_model(app, &input.model, prompt, trace, input.stream).await
    }
}

pub(crate) async fn run_trial(app: Arc<App>, id: &str, prompt: &str) -> Response {
    run_trial_with_trace(app, id, prompt, None, false).await
}

pub(crate) async fn run_trial_with_trace(app: Arc<App>, id: &str, prompt: &str, trace: Option<Uuid>, stream: bool) -> Response {
    match resolve(id) {
        Ok((connection, model)) => {
            if connection.protocol == Protocol::CatPlatform {
                let Ok((_, cat_model)) = resolve_cat_model(id) else {
                    return failure(StatusCode::NOT_FOUND, "此 CAT 平台来源已不提供该模型");
                };
                if cat_model.wire == "gemini" {
                    let body = Protocol::GeminiApiKey.test_body(prompt.to_owned());
                    let limit = body["generationConfig"]["maxOutputTokens"].as_i64();
                    return crate::gemini_wire::dispatch_trial(app, id, body, trace, stream, limit)
                        .await;
                }
                let (path, mut body) = match cat_model.wire.as_str() {
                    "responses" => (
                        "/v1/responses",
                        Protocol::Responses.test_body(prompt.to_owned()),
                    ),
                    "messages" => (
                        "/v1/messages",
                        Protocol::Messages.test_body(prompt.to_owned()),
                    ),
                    _ => (
                        "/v1/chat/completions",
                        Protocol::ChatCompletions.test_body(prompt.to_owned()),
                    ),
                };
                body["stream"] = json!(stream);
                if stream && cat_model.wire == "chat_completions" {
                    body["stream_options"] = json!({"include_usage": true});
                }
                let limit = body["max_output_tokens"]
                    .as_i64()
                    .or(body["max_tokens"].as_i64());
                let mut response =
                    forward_cat_platform(app, connection, cat_model, path, None, body, trace).await;
                if let Some(limit) = limit {
                    response
                        .headers_mut()
                        .insert("x-modelcat-output-limit", limit.into());
                }
                return response;
            }
            if connection.protocol.is_gemini_family() {
                let body = connection.protocol.test_body(prompt.to_owned());
                let limit = body["generationConfig"]["maxOutputTokens"].as_i64();
                return crate::gemini_wire::dispatch_trial(app, id, body, trace, stream, limit).await;
            }
            let mut body = connection.protocol.test_body(prompt.to_owned());
            body["stream"] = json!(stream);
            if stream && matches!(connection.protocol, Protocol::ChatCompletions | Protocol::Ollama) {
                body["stream_options"] = json!({"include_usage":true});
            }
            let limit = body["max_output_tokens"].as_i64().or(body["max_tokens"].as_i64());
            let resource = connection.protocol.resource();
            let mut response = forward(app, connection, model, resource, None, body, trace).await;
            if let Some(limit) = limit {
                response.headers_mut().insert("x-modelcat-output-limit", limit.into());
            }
            response
        }
        Err(error) => failure(StatusCode::NOT_FOUND, error),
    }
}

pub(crate) async fn proxy(
    app: Arc<App>,
    id: &str,
    path: &str,
    headers: Option<&axum::http::HeaderMap>,
    body: Value,
) -> Response {
    match resolve(id) {
        Ok((connection, model)) => {
            if !connection.enabled {
                return failure(StatusCode::SERVICE_UNAVAILABLE, "该模型来源已停用");
            }
            if connection.protocol == Protocol::CatPlatform {
                let Ok((_, cat_model)) = resolve_cat_model(id) else {
                    return failure(StatusCode::NOT_FOUND, "此 CAT 平台来源已不提供该模型");
                };
                return forward_cat_platform(app, connection, cat_model, path, headers, body, None)
                    .await;
            }
            let resource = match path.strip_prefix("/v1/") {
                Some("messages") if connection.protocol == Protocol::Ollama => "messages",
                Some("messages/count_tokens")
                    if matches!(connection.protocol, Protocol::Messages | Protocol::Ollama) =>
                {
                    "messages/count_tokens"
                }
                Some(path) if path == connection.protocol.resource() => connection.protocol.resource(),
                _ => return failure(StatusCode::BAD_REQUEST, "请求接口与模型来源协议不匹配"),
            };
            forward(app, connection, model, resource, headers, body, None).await
        }
        Err(error) => failure(StatusCode::NOT_FOUND, error),
    }
}

fn extract_pooled_session_key(
    headers: Option<&axum::http::HeaderMap>,
    body: &Value,
) -> String {
    use sha2::{Digest, Sha256};
    if let Some(raw) = headers
        .and_then(|h| h.get("x-modelcat-session"))
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 128)
    {
        return raw.to_owned();
    }
    for field in [
        "prompt_cache_key",
        "previous_response_id",
        "session_id",
        "sessionId",
        "user",
    ] {
        if let Some(raw) = body
            .get(field)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 128)
        {
            return raw.to_owned();
        }
    }
    let seed = body
        .get("input")
        .and_then(|v| v.as_array().and_then(|a| a.first()).or(Some(v)))
        .or_else(|| {
            body.get("messages")
                .and_then(Value::as_array)
                .and_then(|a| a.first())
        })
        .unwrap_or(body);
    let encoded = serde_json::to_vec(seed).unwrap_or_default();
    let digest = Sha256::digest(&encoded);
    format!("p:{:x}", digest)[..34].to_owned()
}

fn is_codex_auth_refresh_error(err: &anyhow::Error) -> bool {
    let msg = format!("{err:#}");
    msg.contains("HTTP 400")
        || msg.contains("HTTP 401")
        || msg.contains("HTTP 403")
        || msg.contains("invalid_grant")
        || msg.contains("缺少刷新令牌")
        || msg.contains("请选择 OAuth 账号")
}

fn rate_limited_failure(retry_after_secs: Option<i64>, message: impl std::fmt::Display) -> Response {
    let mut resp = failure(StatusCode::TOO_MANY_REQUESTS, message);
    if let Some(secs) = retry_after_secs {
        if let Ok(val) = HeaderValue::from_str(&secs.max(1).to_string()) {
            resp.headers_mut().insert(header::RETRY_AFTER, val);
        }
    }
    resp
}

/// Route a pooled raw model name (`pool/<model>`) on `/v1/responses`, `/v1/chat/completions`,
/// or `/v1/messages` with sticky session affinity and strictly pre-stream failover across
/// multiple connections (429 with `Retry-After` cooldown, 5xx, auth failure, and proxy outages).
pub(crate) async fn proxy_pooled(
    app: Arc<App>,
    model: &str,
    path: &str,
    headers: Option<&axum::http::HeaderMap>,
    body: Value,
) -> Response {
    use asale_client_core::pool::UpstreamErrorKind;
    use std::collections::{HashMap, HashSet};

    if app.stopping.load(std::sync::atomic::Ordering::Relaxed) {
        return failure(StatusCode::SERVICE_UNAVAILABLE, "工作区正在停止");
    }

    let entries = match saved() {
        Ok(list) => list,
        Err(err) => return failure(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    let wanted_suffix = path.strip_prefix("/v1/").unwrap_or("");
    let matching: Vec<Connection> = entries
        .into_iter()
        .filter(|c| {
            c.enabled
                && c.protocol != Protocol::CatPlatform
                && !c.protocol.is_gemini_family()
                && c.models.iter().any(|m| m.trim() == model)
                && (c.protocol.resource() == wanted_suffix
                    || (c.protocol == Protocol::Ollama && wanted_suffix == "messages")
                    || (matches!(c.protocol, Protocol::Messages | Protocol::Ollama)
                        && wanted_suffix == "messages/count_tokens"))
        })
        .collect();
    if matching.is_empty() {
        return failure(StatusCode::NOT_FOUND, "未找到支持该模型与协议的可用来源");
    }

    let mut conn_map: HashMap<String, Connection> = HashMap::with_capacity(matching.len());
    let mut candidates: Vec<PoolCandidate> = Vec::with_capacity(matching.len());
    for c in matching {
        let priority = if c.is_codex_oauth() || c.is_claude_oauth() { 0 } else { 1 };
        candidates.push(PoolCandidate {
            id: c.id.clone(),
            label: c.label.clone(),
            protocol: c.protocol.as_str().to_owned(),
            models: c.models.clone(),
            enabled: c.enabled,
            priority,
        });
        conn_map.insert(c.id.clone(), c);
    }

    let session_key = extract_pooled_session_key(headers, &body);
    let config = app.config.read().await.clone();
    let max_attempts = crate::connection_pool::MAX_FAILOVER_ATTEMPTS.min(candidates.len()).max(1);

    let mut tried: HashSet<String> = HashSet::new();
    let mut last_err_response: Option<Response> = None;
    let mut last_was_429 = false;
    let mut pool_dirty = false;

    for attempt in 0..max_attempts {
        let now_ts = crate::state::now();
        let Some((cand, mut lease)) = app.connection_pool.acquire(
            &candidates,
            model,
            Some(&session_key),
            None,
            &tried,
            now_ts,
        ) else {
            break;
        };
        tried.insert(cand.id.clone());

        let Some(mut connection) = conn_map.get(&cand.id).cloned() else {
            continue;
        };

        let has_more = (attempt + 1 < max_attempts)
            && candidates
                .iter()
                .any(|c| c.enabled && !tried.contains(&c.id) && c.serves_model(model));

        let resource = if matches!(connection.protocol, Protocol::Messages | Protocol::Ollama)
            && wanted_suffix == "messages/count_tokens"
        {
            "messages/count_tokens"
        } else if connection.protocol == Protocol::Ollama && wanted_suffix == "messages" {
            "messages"
        } else {
            connection.protocol.resource()
        };

        let oauth = connection.is_codex_oauth();
        let claude_oauth = connection.is_claude_oauth();
        let mut req_body = body.clone();
        let buffer = oauth && req_body["stream"] != true;
        let is_stream = !buffer && (oauth || req_body["stream"] == true);

        // Refresh Claude OAuth credentials BEFORE resolving proxy / HTTP client / canary so a
        // concurrently edited network_policy or base URL is always honored on the outbound call.
        if claude_oauth && connection.claude_oauth.is_some() {
            let endpoints = app.claude_oauth_endpoints().await;
            match claude::ensure_fresh(&app, &connection.id, None, &endpoints).await {
                Ok(fresh) => connection = fresh,
                Err(err) => {
                    let is_auth = claude::is_auth_refresh_error(&err);
                    let kind = if is_auth {
                        UpstreamErrorKind::AuthFailed
                    } else {
                        UpstreamErrorKind::ServerError
                    };
                    let status = if is_auth {
                        StatusCode::UNAUTHORIZED
                    } else {
                        StatusCode::BAD_GATEWAY
                    };
                    app.connection_pool.record_error(
                        &mut lease,
                        kind,
                        &format!("{err:#}"),
                        has_more && !is_auth,
                        now_ts,
                    );
                    pool_dirty = true;
                    last_was_429 = false;
                    last_err_response = Some(failure(status, err));
                    continue;
                }
            }
        }

        let route_res = async {
            let base = Url::parse(&connection.base)?;
            if matches!(connection.protocol, Protocol::Ollama) {
                return Ok::<_, anyhow::Error>((
                    crate::ollama::client().clone(),
                    base.join("v1/")?.join(resource)?,
                    None,
                ));
            }
            let resolved_proxy = app
                .resolve_effective_proxy_url(&connection.network_policy, &config)
                .await
                .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
            let http = app
                .proxy_clients
                .client_for_resolved(resolved_proxy.clone(), is_stream, true)
                .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
            Ok((http, base.join(resource)?, resolved_proxy))
        }
        .await;

        let (http, endpoint, resolved_proxy) = match route_res {
            Ok(triple) => triple,
            Err(err) => {
                app.connection_pool.record_error(
                    &mut lease,
                    UpstreamErrorKind::ServerError,
                    &err.to_string(),
                    has_more,
                    now_ts,
                );
                pool_dirty = true;
                last_was_429 = false;
                last_err_response = Some(failure(StatusCode::BAD_GATEWAY, err));
                continue;
            }
        };

        if oauth {
            let canary_client = match app
                .proxy_clients
                .client_for_resolved(resolved_proxy.clone(), false, true)
            {
                Ok(c) => c,
                Err(err) => {
                    let msg = format!("网络出口配置无效：{err}");
                    app.connection_pool.record_error(
                        &mut lease,
                        UpstreamErrorKind::ServerError,
                        &msg,
                        has_more,
                        now_ts,
                    );
                    pool_dirty = true;
                    last_was_429 = false;
                    last_err_response = Some(failure(StatusCode::BAD_GATEWAY, msg));
                    continue;
                }
            };
            if let Err(err) = app
                .proxy_clients
                .verify_egress_canary(
                    &connection.network_policy,
                    &canary_client,
                    "codex",
                    endpoint.as_str(),
                    resolved_proxy.as_deref(),
                    None,
                    None,
                )
                .await
            {
                app.connection_pool.record_error(
                    &mut lease,
                    UpstreamErrorKind::ServerError,
                    &err,
                    has_more,
                    now_ts,
                );
                pool_dirty = true;
                last_was_429 = false;
                last_err_response = Some(failure(StatusCode::BAD_GATEWAY, err));
                continue;
            }
            crate::control::prepare_codex_body(&mut req_body);
            req_body["stream"] = json!(true);
            req_body["store"] = json!(false);
            if !req_body["instructions"].is_string() {
                req_body["instructions"] = json!("You are a helpful assistant.");
            }
            match codex::refresh_if_needed(&app, &connection.id, false).await {
                Ok(fresh) => connection = fresh,
                Err(err) => {
                    let is_auth = is_codex_auth_refresh_error(&err);
                    let kind = if is_auth {
                        UpstreamErrorKind::AuthFailed
                    } else {
                        UpstreamErrorKind::ServerError
                    };
                    let status = if is_auth {
                        StatusCode::UNAUTHORIZED
                    } else {
                        StatusCode::BAD_GATEWAY
                    };
                    app.connection_pool.record_error(
                        &mut lease,
                        kind,
                        &format!("{err:#}"),
                        has_more && !is_auth,
                        now_ts,
                    );
                    pool_dirty = true;
                    last_was_429 = false;
                    last_err_response = Some(failure(status, err));
                    continue;
                }
            }
        } else if claude_oauth {
            let canary_client = match app
                .proxy_clients
                .client_for_resolved(resolved_proxy.clone(), false, true)
            {
                Ok(c) => c,
                Err(err) => {
                    let msg = format!("网络出口配置无效：{err}");
                    app.connection_pool.record_error(
                        &mut lease,
                        UpstreamErrorKind::ServerError,
                        &msg,
                        has_more,
                        now_ts,
                    );
                    pool_dirty = true;
                    last_was_429 = false;
                    last_err_response = Some(failure(StatusCode::BAD_GATEWAY, msg));
                    continue;
                }
            };
            if let Err(err) = app
                .proxy_clients
                .verify_egress_canary(
                    &connection.network_policy,
                    &canary_client,
                    "claude",
                    endpoint.as_str(),
                    resolved_proxy.as_deref(),
                    None,
                    None,
                )
                .await
            {
                app.connection_pool.record_error(
                    &mut lease,
                    UpstreamErrorKind::ServerError,
                    &err,
                    has_more,
                    now_ts,
                );
                pool_dirty = true;
                last_was_429 = false;
                last_err_response = Some(failure(StatusCode::BAD_GATEWAY, err));
                continue;
            }
            if matches!(resource, "messages" | "messages/count_tokens") {
                let sid = connection
                    .claude_oauth
                    .as_ref()
                    .map(claude::Credential::effective_session_id)
                    .unwrap_or_default();
                claude::ensure_claude_code_system(
                    &mut req_body,
                    &sid,
                    resource == "messages/count_tokens",
                );
            }
        }

        req_body["model"] = json!(model);
        let payload_bytes = req_body.to_string().into_bytes();
        let bytes_out = payload_bytes.len() as u64;

        let is_count_tokens = resource == "messages/count_tokens";
        let build_req = |http_client: &Client, req_endpoint: &Url, conn: &Connection, bytes: Vec<u8>| {
            let mut req = if oauth {
                codex::authorize(conn, http_client.post(req_endpoint.clone()))
            } else if claude_oauth {
                let sid = conn
                    .claude_oauth
                    .as_ref()
                    .map(claude::Credential::effective_session_id)
                    .unwrap_or_default();
                claude::apply_claude_oauth_headers(
                    http_client.post(req_endpoint.clone()),
                    &conn.key,
                    &sid,
                    headers,
                    is_stream,
                    is_count_tokens,
                )
            } else {
                conn.protocol.authenticate_with_headers(
                    http_client.post(req_endpoint.clone()),
                    &conn.key,
                    headers,
                )
            };
            if conn.protocol == Protocol::Ollama
                && matches!(resource, "messages" | "messages/count_tokens")
            {
                req = apply_anthropic_headers(req, headers);
            }
            req = req
                .header(header::CONTENT_TYPE, "application/json")
                .body(bytes);
            if !is_stream {
                req = req.timeout(Duration::from_secs(120));
            }
            req
        };

        let first_send = build_req(&http, &endpoint, &connection, payload_bytes.clone())
            .send()
            .await;
        let send_result = match first_send {
            Ok(resp) if oauth && resp.status() == StatusCode::UNAUTHORIZED => {
                // Single forced token refresh retry on the same Codex account before failover.
                match codex::refresh_if_needed(&app, &connection.id, true).await {
                    Ok(refreshed) => {
                        connection = refreshed;
                        build_req(&http, &endpoint, &connection, payload_bytes)
                            .send()
                            .await
                    }
                    Err(err) => {
                        app.connection_pool.record_error(
                            &mut lease,
                            UpstreamErrorKind::AuthFailed,
                            &format!("{err:#}"),
                            false,
                            crate::state::now(),
                        );
                        pool_dirty = true;
                        last_was_429 = false;
                        last_err_response = Some(failure(
                            StatusCode::UNAUTHORIZED,
                            format!("Codex 令牌刷新失败：{err:#}"),
                        ));
                        continue;
                    }
                }
            }
            Ok(resp)
                if claude_oauth
                    && connection.claude_oauth.is_some()
                    && resp.status() == StatusCode::UNAUTHORIZED =>
            {
                let failed_token = connection.key.clone();
                let old_policy = connection.network_policy.clone();
                let old_base = connection.base.clone();
                let endpoints = app.claude_oauth_endpoints().await;
                match claude::ensure_fresh(&app, &connection.id, Some(&failed_token), &endpoints)
                    .await
                {
                    Ok(refreshed) => {
                        let (retry_http, retry_endpoint) = if refreshed.network_policy != old_policy
                            || refreshed.base != old_base
                        {
                            let retry_cfg = app.config.read().await.clone();
                            let rebuilt = async {
                                let new_ep = Url::parse(&refreshed.base)?.join(resource)?;
                                let new_proxy = app
                                    .resolve_effective_proxy_url(
                                        &refreshed.network_policy,
                                        &retry_cfg,
                                    )
                                    .await
                                    .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
                                let new_canary = app
                                    .proxy_clients
                                    .client_for_resolved(new_proxy.clone(), false, true)
                                    .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
                                app.proxy_clients
                                    .verify_egress_canary(
                                        &refreshed.network_policy,
                                        &new_canary,
                                        "claude",
                                        new_ep.as_str(),
                                        new_proxy.as_deref(),
                                        None,
                                        None,
                                    )
                                    .await
                                    .map_err(|e| anyhow!(e))?;
                                let new_http = app
                                    .proxy_clients
                                    .client_for_resolved(new_proxy, is_stream, true)
                                    .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
                                Ok::<_, anyhow::Error>((new_http, new_ep))
                            }
                            .await;
                            match rebuilt {
                                Ok(pair) => pair,
                                Err(err) => {
                                    app.connection_pool.record_error(
                                        &mut lease,
                                        UpstreamErrorKind::ServerError,
                                        &format!("{err:#}"),
                                        has_more,
                                        crate::state::now(),
                                    );
                                    pool_dirty = true;
                                    last_was_429 = false;
                                    last_err_response = Some(failure(StatusCode::BAD_GATEWAY, err));
                                    continue;
                                }
                            }
                        } else {
                            (http.clone(), endpoint.clone())
                        };
                        connection = refreshed;
                        build_req(&retry_http, &retry_endpoint, &connection, payload_bytes)
                            .send()
                            .await
                    }
                    Err(err) => {
                        let is_auth = claude::is_auth_refresh_error(&err);
                        let kind = if is_auth {
                            UpstreamErrorKind::AuthFailed
                        } else {
                            UpstreamErrorKind::ServerError
                        };
                        let status = if is_auth {
                            StatusCode::UNAUTHORIZED
                        } else {
                            StatusCode::BAD_GATEWAY
                        };
                        app.connection_pool.record_error(
                            &mut lease,
                            kind,
                            &format!("{err:#}"),
                            has_more && !is_auth,
                            crate::state::now(),
                        );
                        pool_dirty = true;
                        last_was_429 = false;
                        last_err_response = Some(failure(
                            status,
                            format!("Claude 令牌刷新失败：{err:#}"),
                        ));
                        continue;
                    }
                }
            }
            other => other,
        };

        let upstream = match send_result {
            Ok(resp) => resp,
            Err(err) => {
                let status = if err.is_timeout() {
                    StatusCode::GATEWAY_TIMEOUT
                } else {
                    StatusCode::BAD_GATEWAY
                };
                let msg = if err.is_timeout() {
                    "等待模型服务响应超时"
                } else {
                    "无法连接模型服务"
                };
                app.connection_pool.record_error(
                    &mut lease,
                    UpstreamErrorKind::ServerError,
                    &err.to_string(),
                    has_more,
                    crate::state::now(),
                );
                pool_dirty = true;
                last_was_429 = false;
                last_err_response = Some(failure(status, msg));
                continue;
            }
        };

        let status = upstream.status();
        if oauth
            && codex::observe_codex_quota_headers(
                &app.connection_pool,
                &connection.id,
                upstream.headers(),
                crate::state::now(),
            )
        {
            pool_dirty = true;
        } else if claude_oauth
            && claude::observe_claude_quota_headers(
                &app.connection_pool,
                &connection.id,
                upstream.headers(),
                crate::state::now(),
            )
        {
            pool_dirty = true;
        }

        if status == StatusCode::TOO_MANY_REQUESTS {
            let resp_headers = upstream.headers().clone();
            let err_bytes = upstream.bytes().await.unwrap_or_default();
            let now_err = crate::state::now();
            let reset_at =
                crate::connection_pool::parse_retry_after(&resp_headers, &err_bytes, now_err);
            let detail = String::from_utf8_lossy(&err_bytes);
            app.connection_pool.record_error(
                &mut lease,
                UpstreamErrorKind::RateLimited { reset_at },
                &detail,
                has_more,
                now_err,
            );
            pool_dirty = true;
            last_was_429 = true;
            let retry_secs = reset_at.map(|t| (t - now_err).max(1));
            last_err_response = Some(rate_limited_failure(
                retry_secs,
                "账号请求受限（HTTP 429）",
            ));
            continue;
        }

        if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
            let err_bytes = upstream.bytes().await.unwrap_or_default();
            let detail = String::from_utf8_lossy(&err_bytes);
            app.connection_pool.record_error(
                &mut lease,
                UpstreamErrorKind::AuthFailed,
                &detail,
                false,
                crate::state::now(),
            );
            pool_dirty = true;
            last_was_429 = false;
            last_err_response = Some(failure(
                status,
                if oauth {
                    "Codex 账号授权已失效，请重新登录"
                } else if claude_oauth {
                    "Claude 账号授权已失效，请重新授权"
                } else {
                    "模型服务认证失败，请检查凭据"
                },
            ));
            continue;
        }

        if status.is_server_error() || status.is_redirection() {
            let err_bytes = upstream.bytes().await.unwrap_or_default();
            let detail = String::from_utf8_lossy(&err_bytes);
            app.connection_pool.record_error(
                &mut lease,
                UpstreamErrorKind::ServerError,
                &detail,
                has_more,
                crate::state::now(),
            );
            pool_dirty = true;
            last_was_429 = false;
            last_err_response = Some(failure(
                StatusCode::BAD_GATEWAY,
                if status.is_redirection() {
                    "模型服务返回了重定向".to_owned()
                } else {
                    format!("模型服务返回 HTTP {}", status.as_u16())
                },
            ));
            continue;
        }

        // Client 4xx (400/404/422 etc.): DO NOT fail over, DO NOT cool down account.
        if status.is_client_error() {
            app.connection_pool
                .record_success(&mut lease, Some(&session_key), crate::state::now());
            if pool_dirty {
                let app_p = Arc::clone(&app);
                tokio::spawn(async move {
                    let _ = app_p.connection_pool.persist_state(&app_p.store).await;
                });
            }
            let record = LocalRecord {
                model: model.to_owned(),
                source_id: Some(connection.id),
                source_label: Some(connection.label),
                endpoint: Some(endpoint.authority().to_owned()),
                upstream_bytes_out: bytes_out,
                ..Default::default()
            };
            return trace_response(app.clone(), record, None, async move {
                if oauth {
                    return Ok(failure(status, "Codex 调用失败，请检查模型、额度和授权状态"));
                }
                let content_type = upstream.headers().get(header::CONTENT_TYPE).cloned();
                let mut response = (status, Body::from_stream(upstream.bytes_stream())).into_response();
                if let Some(content_type) = content_type {
                    response.headers_mut().insert(header::CONTENT_TYPE, content_type);
                }
                Ok(response)
            })
            .await;
        }

        // 2xx OK — commit response downstream and bind sticky affinity!
        app.connection_pool
            .record_success(&mut lease, Some(&session_key), crate::state::now());
        if pool_dirty {
            let app_p = Arc::clone(&app);
            tokio::spawn(async move {
                let _ = app_p.connection_pool.persist_state(&app_p.store).await;
            });
        }
        let record = LocalRecord {
            model: model.to_owned(),
            source_id: Some(connection.id.clone()),
            source_label: Some(connection.label),
            endpoint: Some(endpoint.authority().to_owned()),
            upstream_bytes_out: bytes_out,
            ..Default::default()
        };
        let conn_id_for_sse = connection.id;
        return trace_response(app.clone(), record, None, async move {
            if buffer {
                let mut bytes = Vec::new();
                let mut stream = upstream.bytes_stream();
                while let Some(chunk) = stream.next().await {
                    let chunk = chunk.map_err(|_| failure(StatusCode::BAD_GATEWAY, "Codex 回复中断"))?;
                    if bytes.len() + chunk.len() > 64 << 20 {
                        return Err(failure(StatusCode::BAD_GATEWAY, "回复过大"));
                    }
                    bytes.extend_from_slice(&chunk);
                }
                if oauth
                    && codex::observe_codex_quota_sse(
                        &app.connection_pool,
                        &conn_id_for_sse,
                        &bytes,
                        crate::state::now(),
                    )
                {
                    let _ = app.connection_pool.persist_state(&app.store).await;
                }
                return crate::control::buffered_response(&bytes)
                    .map(|value| Json(value).into_response())
                    .ok_or_else(|| failure(StatusCode::BAD_GATEWAY, "Codex 回复未完成"));
            }
            let content_type = upstream
                .headers()
                .get(header::CONTENT_TYPE)
                .cloned()
                .or_else(|| oauth.then(|| HeaderValue::from_static("text/event-stream")));
            let mut response = (status, Body::from_stream(upstream.bytes_stream())).into_response();
            if let Some(content_type) = content_type {
                response.headers_mut().insert(header::CONTENT_TYPE, content_type);
            }
            Ok(response)
        })
        .await;
    }

    if pool_dirty {
        let app_p = Arc::clone(&app);
        tokio::spawn(async move {
            let _ = app_p.connection_pool.persist_state(&app_p.store).await;
        });
    }

    let now_end = crate::state::now();
    let earliest_retry = app
        .connection_pool
        .earliest_retry_after(&candidates, model, now_end);
    if let Some(mut resp) = last_err_response {
        if last_was_429 {
            if let Some(secs) = earliest_retry {
                if let Ok(val) = HeaderValue::from_str(&secs.max(1).to_string()) {
                    resp.headers_mut().insert(header::RETRY_AFTER, val);
                }
            }
        }
        return resp;
    }
    rate_limited_failure(earliest_retry, "该模型暂时不可用，请稍后重试")
}

#[derive(Default, Deserialize)]
pub(crate) struct TestConnectionInput {
    #[serde(default)]
    pub(crate) model: Option<String>,
    #[serde(default)]
    pub(crate) check_ip: Option<bool>,
    #[serde(default)]
    pub(crate) skip_inference: Option<bool>,
    #[serde(default)]
    pub(crate) ip_probe_url: Option<String>,
}

fn pick_probe_model(
    conn: &Connection,
    explicit_model: Option<&str>,
    pricing: Option<&crate::pricing::Catalog>,
) -> Option<String> {
    if let Some(explicit) = explicit_model
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.trim_start_matches("models/").to_owned())
    {
        return Some(explicit);
    }
    if let (Some(provider), Some(catalog)) = (conn.official_catalog_provider(), pricing) {
        let filtered = catalog.filter_and_sort_official_models(provider, conn.models.clone());
        if let Some(first) = filtered.into_iter().next() {
            return Some(first);
        }
    }
    conn.models.first().cloned()
}

/// Single-account targeted diagnostic probe (`POST /api/connections/:id/test`).
/// Bypasses `ConnectionPool` rotation, strictly uses `app.proxy_clients.client_for`
/// (fail-closed, AB-2), optionally probes egress IP, verifies token/project, and
/// optionally executes a minimal inference ping reporting TTFT & status diagnostics.
pub(crate) async fn test_connection(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    raw_body: Bytes,
) -> Response {
    let input: TestConnectionInput = if raw_body.trim_ascii().is_empty() {
        TestConnectionInput::default()
    } else {
        match serde_json::from_slice(&raw_body) {
            Ok(v) => v,
            Err(err) => return failure(StatusCode::BAD_REQUEST, format!("请求体 JSON 无效：{err}")),
        }
    };

    let mut conn = match find_by_id(&id) {
        Ok(c) => c,
        Err(_) => return failure(StatusCode::NOT_FOUND, "未找到该来源"),
    };

    let started = Instant::now();
    // Refresh Claude OAuth BEFORE resolving egress proxy/client so fresh credentials and any
    // updated network_policy are consistently applied across IP probe and inference test.
    let mut claude_pre_refresh: Option<Result<()>> = None;
    if conn.protocol == Protocol::Messages && conn.is_claude_oauth() && conn.claude_oauth.is_some() {
        let endpoints = app.claude_oauth_endpoints().await;
        match claude::ensure_fresh(&app, &conn.id, None, &endpoints).await {
            Ok(fresh) => {
                conn = fresh;
                claude_pre_refresh = Some(Ok(()));
            }
            Err(err) => {
                claude_pre_refresh = Some(Err(err));
            }
        }
    }

    let now_ts = crate::state::now();
    let egress_mode = egress_mode_str(&conn.network_policy.mode);
    let strict_egress_lock = conn.network_policy.strict_egress_lock;

    let pricing_catalog = if conn.official_catalog_provider().is_some() {
        Some(crate::pricing::ensure_hydrated(&app).await)
    } else {
        None
    };
    let mut model_tested = pick_probe_model(
        &conn,
        input.model.as_deref(),
        pricing_catalog.as_ref(),
    );

    let acct_state = app.connection_pool.account_state(&conn.id);
    let mut cooldown_until: Option<i64> = acct_state.as_ref().and_then(|a| {
        let acct_cd = a.account_cooldown_until.filter(|t| *t > now_ts);
        let lane_cd = model_tested
            .as_deref()
            .and_then(|m| a.lanes.get(m))
            .and_then(|l| l.cooldown_until.filter(|t| *t > now_ts))
            .or_else(|| {
                a.lanes
                    .values()
                    .filter_map(|l| l.cooldown_until.filter(|t| *t > now_ts))
                    .min()
            });
        match (acct_cd, lane_cd) {
            (Some(x), Some(y)) => Some(x.max(y)),
            (x, y) => x.or(y),
        }
    });
    let mut retry_after_secs: Option<i64> = cooldown_until.map(|t| (t - now_ts).max(1));

    let conn_id = conn.id.clone();
    let conn_label = conn.label.clone();
    let conn_protocol_str = conn.protocol.as_str();

    let mut proxy_ok: Option<bool> = None;
    let mut egress_ip: Option<String> = None;
    let mut proxy_latency_ms: Option<u64> = None;
    let mut token_valid: Option<bool>;
    let mut token_expires_at: Option<i64> = conn
        .antigravity
        .as_ref()
        .map(|c| c.expires_at)
        .or_else(|| conn.claude_oauth.as_ref().map(|c| c.expires_at))
        .or_else(|| conn.oauth.as_ref().map(|c| c.expires_at()));
    let mut project: Option<String> = conn.antigravity.as_ref().and_then(|c| c.project.clone());
    let mut http_status: Option<u16> = None;
    let mut ttft_ms: Option<u64> = None;
    let mut ok = false;
    let status: &str;
    let mut error_msg: Option<String> = None;

    let cfg = app.config.read().await.clone();

    let build_report = |ok: bool,
                        status: &str,
                        egress_proxy: Option<String>,
                        proxy_ok: Option<bool>,
                        egress_ip: Option<String>,
                        proxy_latency_ms: Option<u64>,
                        token_valid: Option<bool>,
                        token_expires_at: Option<i64>,
                        project: Option<String>,
                        model_tested: Option<String>,
                        http_status: Option<u16>,
                        ttft_ms: Option<u64>,
                        cooldown_until: Option<i64>,
                        retry_after_secs: Option<i64>,
                        error: Option<String>| {
        Json(json!({
            "connection_id": conn_id,
            "label": conn_label,
            "protocol": conn_protocol_str,
            "ok": ok,
            "status": status,
            "egress_mode": egress_mode,
            "egress_proxy": egress_proxy,
            "strict_egress_lock": strict_egress_lock,
            "proxy_ok": proxy_ok,
            "egress_ip": egress_ip,
            "proxy_latency_ms": proxy_latency_ms,
            "token_valid": token_valid,
            "token_expires_at": token_expires_at,
            "project": project,
            "model_tested": model_tested,
            "http_status": http_status,
            "ttft_ms": ttft_ms,
            "total_ms": started.elapsed().as_millis() as u64,
            "cooldown_until": cooldown_until,
            "retry_after_secs": retry_after_secs,
            "error": error,
        }))
        .into_response()
    };

    // Step 1: Resolve strict per-account proxy client (fail-closed, AB-2), including CatRelay bridge.
    if conn.protocol == Protocol::CatPlatform {
        // Read-only catalog discovery probe — NEVER executes paid inference tokens!
        let req_start = Instant::now();
        let api_key = match resolve_cat_platform_key(&app, &conn, &cfg, None).await {
            Ok(k) => k,
            Err(err) => {
                return build_report(
                    false,
                    "auth_expired",
                    None,
                    None,
                    None,
                    None,
                    Some(false),
                    None,
                    None,
                    None,
                    None,
                    None,
                    cooldown_until,
                    retry_after_secs,
                    Some(err.to_string()),
                );
            }
        };
        return match discover_cat_models(&conn.base, &api_key).await {
            Ok((models, code)) => build_report(
                true,
                "healthy",
                None,
                Some(true),
                None,
                None,
                Some(true),
                None,
                None,
                Some(format!("已发现 {} 个模型（只读）", models.len())),
                Some(code),
                Some(req_start.elapsed().as_millis() as u64),
                cooldown_until,
                retry_after_secs,
                None,
            ),
            Err(err) => {
                let msg = err.to_string();
                let is_auth = msg.contains("HTTP 401") || msg.contains("HTTP 403") || msg.contains("拒绝");
                build_report(
                    false,
                    if is_auth { "auth_expired" } else { "upstream_error" },
                    None,
                    Some(!is_auth),
                    None,
                    None,
                    Some(!is_auth),
                    None,
                    None,
                    None,
                    None,
                    Some(req_start.elapsed().as_millis() as u64),
                    cooldown_until,
                    retry_after_secs,
                    Some(msg),
                )
            }
        };
    }

    if let Some(Err(err)) = claude_pre_refresh {
        let msg = format!("{err:#}");
        let is_auth = claude::is_auth_refresh_error(&err);
        let preview_proxy = match &conn.network_policy.mode {
            EgressMode::CatRelay {
                gateway_url,
                region,
                ..
            } => Some(match region.as_deref().filter(|s| !s.is_empty()) {
                Some(r) => format!("固定出口：{gateway_url} ({r})"),
                None => format!("固定出口：{gateway_url}"),
            }),
            EgressMode::DedicatedProxy { proxy_url } => Some(redact_proxy_url(proxy_url)),
            _ => None,
        };
        return build_report(
            false,
            if is_auth {
                "auth_expired"
            } else {
                "proxy_unreachable"
            },
            preview_proxy,
            if is_auth { None } else { Some(false) },
            None,
            None,
            Some(false),
            token_expires_at,
            project,
            model_tested,
            None,
            None,
            cooldown_until,
            retry_after_secs,
            Some(msg),
        );
    }

    let resolved_proxy = match app
        .resolve_effective_proxy_url(&conn.network_policy, &cfg)
        .await
    {
        Ok(p) => p,
        Err(err) => {
            let status = if matches!(err, crate::net_policy::EgressError::CatRelayBridgeFailed(_)) {
                "proxy_unreachable"
            } else {
                "proxy_misconfigured"
            };
            return build_report(
                false,
                status,
                None,
                Some(false),
                None,
                None,
                None,
                token_expires_at,
                project,
                model_tested,
                None,
                None,
                cooldown_until,
                retry_after_secs,
                Some(err.to_string()),
            );
        }
    };
    let egress_proxy: Option<String> = match &conn.network_policy.mode {
        EgressMode::CatRelay {
            gateway_url,
            region,
            ..
        } => Some(match region.as_deref().filter(|s| !s.is_empty()) {
            Some(r) => format!("固定出口：{gateway_url} ({r})"),
            None => format!("固定出口：{gateway_url}"),
        }),
        _ => resolved_proxy.as_deref().map(redact_proxy_url),
    };

    let http = match app
        .proxy_clients
        .client_for_resolved(resolved_proxy, false, true)
    {
        Ok(c) => c,
        Err(err) => {
            return build_report(
                false,
                "proxy_misconfigured",
                egress_proxy,
                Some(false),
                None,
                None,
                None,
                token_expires_at,
                project,
                model_tested,
                None,
                None,
                cooldown_until,
                retry_after_secs,
                Some(err.to_string()),
            );
        }
    };

    // Step 2: Optional egress IP probe strictly through `http`.
    let probe_url = input
        .ip_probe_url
        .as_deref()
        .or(conn.network_policy.ip_probe_url.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if input.check_ip != Some(false) {
        if let Some(url) = probe_url {
            match ProxyClientCache::probe_egress_ip(&http, url).await {
                Ok((ip, lat_ms)) => {
                    egress_ip = Some(ip);
                    proxy_latency_ms = Some(lat_ms);
                    proxy_ok = Some(true);
                }
                Err(err) => {
                    return build_report(
                        false,
                        "proxy_unreachable",
                        egress_proxy,
                        Some(false),
                        None,
                        None,
                        None,
                        token_expires_at,
                        project,
                        model_tested,
                        None,
                        None,
                        cooldown_until,
                        retry_after_secs,
                        Some(format!("代理不可达或出口 IP 探测失败：{err}")),
                    );
                }
            }
        }
    }

    // Step 3: Protocol-specific credential / project / inference probe.
    let skip_inference = input.skip_inference == Some(true);
    match conn.protocol {
        Protocol::Antigravity => {
            let endpoints = app.antigravity_endpoints().await;
            match antigravity::ensure_fresh(&app, &conn.id, false, &endpoints).await {
                Ok(fresh) => {
                    conn = fresh;
                    token_valid = Some(true);
                    token_expires_at = conn.antigravity.as_ref().map(|c| c.expires_at);
                }
                Err(err) => {
                    let msg = format!("{err:#}");
                    let is_auth = msg.contains("被拒绝")
                        || msg.contains("HTTP 400")
                        || msg.contains("HTTP 401")
                        || msg.contains("HTTP 403")
                        || msg.contains("invalid_grant")
                        || msg.contains("缺少刷新令牌");
                    token_valid = Some(false);
                    if !is_auth {
                        proxy_ok = Some(false);
                    }
                    return build_report(
                        false,
                        if is_auth { "auth_expired" } else { "proxy_unreachable" },
                        egress_proxy,
                        proxy_ok,
                        egress_ip,
                        proxy_latency_ms,
                        token_valid,
                        token_expires_at,
                        project,
                        model_tested,
                        None,
                        None,
                        cooldown_until,
                        retry_after_secs,
                        Some(msg),
                    );
                }
            }

            let resolved_proj = match antigravity::ensure_project(&app, &conn.id, &endpoints).await {
                Ok((updated, proj)) => {
                    conn = updated;
                    project = Some(proj.clone());
                    proj
                }
                Err(err) => {
                    let msg = format!("{err:#}");
                    let st = if let Some(api_err) = err.downcast_ref::<asale_client_core::antigravity::ApiError>() {
                        http_status = Some(api_err.status);
                        match api_err.status {
                            401 | 403 => {
                                token_valid = Some(false);
                                "auth_expired"
                            }
                            429 => "rate_limited",
                            _ => "upstream_error",
                        }
                    } else {
                        proxy_ok = Some(false);
                        "proxy_unreachable"
                    };
                    return build_report(
                        false,
                        st,
                        egress_proxy,
                        proxy_ok,
                        egress_ip,
                        proxy_latency_ms,
                        token_valid,
                        token_expires_at,
                        project,
                        model_tested,
                        http_status,
                        None,
                        cooldown_until,
                        retry_after_secs,
                        Some(msg),
                    );
                }
            };

            if skip_inference {
                ok = true;
                status = "healthy";
                proxy_ok = proxy_ok.or(Some(true));
            } else {
                let model = model_tested
                    .clone()
                    .unwrap_or_else(|| "gemini-2.5-flash".to_owned());
                model_tested = Some(model.clone());
                let raw_req = serde_json::to_vec(&json!({
                    "contents": [{"role": "user", "parts": [{"text": "Reply with OK."}]}],
                    "generationConfig": {"maxOutputTokens": 8}
                }))
                .unwrap_or_default();
                let wrapped = match asale_client_core::antigravity::request(
                    &raw_req,
                    &model,
                    &resolved_proj,
                    &Uuid::new_v4().simple().to_string(),
                ) {
                    Ok(bytes) => bytes,
                    Err(err) => {
                        return build_report(
                            false,
                            "upstream_error",
                            egress_proxy,
                            proxy_ok,
                            egress_ip,
                            proxy_latency_ms,
                            token_valid,
                            token_expires_at,
                            project,
                            model_tested,
                            None,
                            None,
                            cooldown_until,
                            retry_after_secs,
                            Some(err.to_string()),
                        );
                    }
                };
                let url = asale_client_core::antigravity::url_at(&endpoints.inference_base, false);
                let req_start = Instant::now();
                match http
                    .post(&url)
                    .bearer_auth(&conn.key)
                    .header("user-agent", asale_client_core::antigravity::user_agent())
                    .header(header::CONTENT_TYPE, "application/json")
                    .timeout(Duration::from_secs(30))
                    .body(wrapped)
                    .send()
                    .await
                {
                    Ok(resp) => {
                        ttft_ms = Some(req_start.elapsed().as_millis() as u64);
                        proxy_ok = Some(true);
                        let code = resp.status();
                        http_status = Some(code.as_u16());
                        let headers = resp.headers().clone();
                        let body_bytes = resp.bytes().await.unwrap_or_default();
                        if code.is_success() {
                            ok = true;
                            status = "healthy";
                        } else if matches!(code, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
                            token_valid = Some(false);
                            status = "auth_expired";
                            error_msg = Some(format!("Antigravity 返回 HTTP {}", code.as_u16()));
                        } else if code == StatusCode::TOO_MANY_REQUESTS {
                            status = "rate_limited";
                            let now_after = crate::state::now();
                            let reset_at = crate::connection_pool::parse_retry_after(
                                &headers,
                                &body_bytes,
                                now_after,
                            );
                            if let Some(ts) = reset_at {
                                cooldown_until = Some(ts);
                                retry_after_secs = Some((ts - now_after).max(1));
                            }
                            error_msg = Some("请求受限（HTTP 429）".into());
                        } else {
                            status = "upstream_error";
                            error_msg = Some(format!("Antigravity 返回 HTTP {}", code.as_u16()));
                        }
                    }
                    Err(err) => {
                        proxy_ok = Some(false);
                        status = "proxy_unreachable";
                        error_msg = Some(format!("请求失败（无法连接代理或模型服务）：{err}"));
                    }
                }
            }
        }
        Protocol::GeminiApiKey => {
            token_valid = Some(!conn.key.is_empty());
            if skip_inference {
                ok = true;
                status = "healthy";
                proxy_ok = proxy_ok.or(Some(true));
            } else {
                let model = model_tested
                    .clone()
                    .unwrap_or_else(|| "gemini-2.5-flash".to_owned());
                model_tested = Some(model.clone());
                let url = match gemini::endpoint_url(&conn.base, &model, "generateContent", false) {
                    Ok(u) => u,
                    Err(err) => {
                        return build_report(
                            false,
                            "upstream_error",
                            egress_proxy,
                            proxy_ok,
                            egress_ip,
                            proxy_latency_ms,
                            token_valid,
                            token_expires_at,
                            project,
                            model_tested,
                            None,
                            None,
                            cooldown_until,
                            retry_after_secs,
                            Some(err.to_string()),
                        );
                    }
                };
                let body = json!({
                    "contents": [{"role": "user", "parts": [{"text": "Reply with OK."}]}],
                    "generationConfig": {"maxOutputTokens": 8}
                });
                let req_start = Instant::now();
                match http
                    .post(url)
                    .header("x-goog-api-key", &conn.key)
                    .header(header::CONTENT_TYPE, "application/json")
                    .timeout(Duration::from_secs(30))
                    .json(&body)
                    .send()
                    .await
                {
                    Ok(resp) => {
                        ttft_ms = Some(req_start.elapsed().as_millis() as u64);
                        proxy_ok = Some(true);
                        let code = resp.status();
                        http_status = Some(code.as_u16());
                        let headers = resp.headers().clone();
                        let body_bytes = resp.bytes().await.unwrap_or_default();
                        if code.is_success() {
                            ok = true;
                            status = "healthy";
                        } else if matches!(code, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
                            let parsed = gemini::format_gemini_probe_error(code, &body_bytes, &conn.key);
                            token_valid = Some(false);
                            status = "auth_expired";
                            error_msg = Some(parsed.message);
                        } else if code == StatusCode::TOO_MANY_REQUESTS {
                            status = "rate_limited";
                            let now_after = crate::state::now();
                            if let Some(ts) = crate::connection_pool::parse_retry_after(
                                &headers,
                                &body_bytes,
                                now_after,
                            ) {
                                cooldown_until = Some(ts);
                                retry_after_secs = Some((ts - now_after).max(1));
                            }
                            error_msg = Some("Gemini API 限流（HTTP 429）".into());
                        } else {
                            let parsed = gemini::format_gemini_probe_error(code, &body_bytes, &conn.key);
                            if parsed.is_invalid_key {
                                token_valid = Some(false);
                                status = "auth_expired";
                            } else {
                                status = "upstream_error";
                            }
                            error_msg = Some(parsed.message);
                        }
                    }
                    Err(err) => {
                        proxy_ok = Some(false);
                        status = "proxy_unreachable";
                        error_msg = Some(format!("请求失败（无法连接代理或模型服务）：{err}"));
                    }
                }
            }
        }
        Protocol::Messages if conn.is_claude_oauth() => {
            token_valid = Some(if conn.claude_oauth.is_some() {
                true
            } else {
                !conn.key.is_empty()
            });

            if skip_inference {
                ok = true;
                status = "healthy";
            } else {
                let model = model_tested
                    .clone()
                    .unwrap_or_else(|| "claude-sonnet-4-6".to_owned());
                model_tested = Some(model.clone());
                let endpoint = match Url::parse(&conn.base).and_then(|base| base.join("messages")) {
                    Ok(u) => u,
                    Err(err) => {
                        return build_report(
                            false,
                            "upstream_error",
                            egress_proxy,
                            proxy_ok,
                            egress_ip,
                            proxy_latency_ms,
                            token_valid,
                            token_expires_at,
                            project,
                            model_tested,
                            None,
                            None,
                            cooldown_until,
                            retry_after_secs,
                            Some(err.to_string()),
                        );
                    }
                };
                let mut body = json!({
                    "model": model,
                    "max_tokens": 16,
                    "stream": false,
                    "messages": [{"role": "user", "content": "Reply with OK."}]
                });
                let sid = conn
                    .claude_oauth
                    .as_ref()
                    .map(claude::Credential::effective_session_id)
                    .unwrap_or_default();
                claude::ensure_claude_code_system(&mut body, &sid, false);
                let send_claude_test = |http_client: &Client, ep: &Url, c: &Connection| {
                    let s = c
                        .claude_oauth
                        .as_ref()
                        .map(claude::Credential::effective_session_id)
                        .unwrap_or_default();
                    claude::apply_claude_oauth_headers(
                        http_client.post(ep.clone()),
                        &c.key,
                        &s,
                        None,
                        false,
                        false,
                    )
                    .header(header::CONTENT_TYPE, "application/json")
                    .timeout(Duration::from_secs(30))
                    .json(&body)
                    .send()
                };
                let req_start = Instant::now();
                let first_resp = send_claude_test(&http, &endpoint, &conn).await;
                let final_resp = match first_resp {
                    Ok(resp)
                        if resp.status() == StatusCode::UNAUTHORIZED
                            && conn.claude_oauth.is_some() =>
                    {
                        let failed_token = conn.key.clone();
                        let old_policy = conn.network_policy.clone();
                        let old_base = conn.base.clone();
                        let endpoints = app.claude_oauth_endpoints().await;
                        match claude::ensure_fresh(
                            &app,
                            &conn.id,
                            Some(&failed_token),
                            &endpoints,
                        )
                        .await
                        {
                            Ok(refreshed) => {
                                token_expires_at =
                                    refreshed.claude_oauth.as_ref().map(|c| c.expires_at);
                                let (retry_http, retry_ep) = if refreshed.network_policy
                                    != old_policy
                                    || refreshed.base != old_base
                                {
                                    let retry_cfg = app.config.read().await.clone();
                                    let rebuilt = async {
                                        let new_ep =
                                            Url::parse(&refreshed.base)?.join("messages")?;
                                        let new_proxy = app
                                            .resolve_effective_proxy_url(
                                                &refreshed.network_policy,
                                                &retry_cfg,
                                            )
                                            .await
                                            .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
                                        let new_http = app
                                            .proxy_clients
                                            .client_for_resolved(new_proxy, false, true)
                                            .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
                                        Ok::<_, anyhow::Error>((new_http, new_ep))
                                    }
                                    .await;
                                    match rebuilt {
                                        Ok(pair) => pair,
                                        Err(err) => {
                                            return build_report(
                                                false,
                                                "proxy_unreachable",
                                                egress_proxy,
                                                Some(false),
                                                egress_ip,
                                                proxy_latency_ms,
                                                token_valid,
                                                token_expires_at,
                                                project,
                                                model_tested,
                                                None,
                                                None,
                                                cooldown_until,
                                                retry_after_secs,
                                                Some(format!("{err:#}")),
                                            );
                                        }
                                    }
                                } else {
                                    (http.clone(), endpoint.clone())
                                };
                                conn = refreshed;
                                send_claude_test(&retry_http, &retry_ep, &conn).await
                            }
                            Err(err) => {
                                let is_auth = claude::is_auth_refresh_error(&err);
                                token_valid = Some(false);
                                if !is_auth {
                                    proxy_ok = Some(false);
                                }
                                return build_report(
                                    false,
                                    if is_auth {
                                        "auth_expired"
                                    } else {
                                        "proxy_unreachable"
                                    },
                                    egress_proxy,
                                    proxy_ok,
                                    egress_ip,
                                    proxy_latency_ms,
                                    token_valid,
                                    token_expires_at,
                                    project,
                                    model_tested,
                                    Some(StatusCode::UNAUTHORIZED.as_u16()),
                                    Some(req_start.elapsed().as_millis() as u64),
                                    cooldown_until,
                                    retry_after_secs,
                                    Some(format!("Claude 令牌刷新失败：{err:#}")),
                                );
                            }
                        }
                    }
                    other => other,
                };
                match final_resp {
                    Ok(resp) => {
                        ttft_ms = Some(req_start.elapsed().as_millis() as u64);
                        proxy_ok = Some(true);
                        let code = resp.status();
                        http_status = Some(code.as_u16());
                        let headers = resp.headers().clone();
                        if claude::observe_claude_quota_headers(
                            &app.connection_pool,
                            &conn.id,
                            &headers,
                            crate::state::now(),
                        ) {
                            let _ = app.connection_pool.persist_state(&app.store).await;
                        }
                        if code.is_success() {
                            ok = true;
                            status = "healthy";
                        } else if matches!(code, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
                            token_valid = Some(false);
                            status = "auth_expired";
                            error_msg = Some(format!("Claude OAuth 认证失败（HTTP {}）", code.as_u16()));
                        } else if code == StatusCode::TOO_MANY_REQUESTS {
                            status = "rate_limited";
                            let body_bytes = resp.bytes().await.unwrap_or_default();
                            let now_after = crate::state::now();
                            if let Some(ts) = crate::connection_pool::parse_retry_after(
                                &headers,
                                &body_bytes,
                                now_after,
                            ) {
                                cooldown_until = Some(ts);
                                retry_after_secs = Some((ts - now_after).max(1));
                            }
                            error_msg = Some("Claude 请求受限（HTTP 429）".into());
                        } else {
                            status = "upstream_error";
                            error_msg = Some(format!("Claude 返回 HTTP {}", code.as_u16()));
                        }
                    }
                    Err(err) => {
                        proxy_ok = Some(false);
                        status = "proxy_unreachable";
                        error_msg = Some(format!("请求失败（无法连接代理或模型服务）：{err}"));
                    }
                }
            }
        }
        Protocol::Responses if conn.is_codex_oauth() => {
            match codex::refresh_if_needed(&app, &conn.id, false).await {
                Ok(fresh) => {
                    conn = fresh;
                    token_valid = Some(true);
                    token_expires_at = conn.oauth.as_ref().map(|c| c.expires_at());
                }
                Err(err) => {
                    let msg = format!("{err:#}");
                    let is_auth = is_codex_auth_refresh_error(&err);
                    token_valid = Some(false);
                    if !is_auth {
                        proxy_ok = Some(false);
                    }
                    return build_report(
                        false,
                        if is_auth {
                            "auth_expired"
                        } else {
                            "proxy_unreachable"
                        },
                        egress_proxy,
                        proxy_ok,
                        egress_ip,
                        proxy_latency_ms,
                        token_valid,
                        token_expires_at,
                        project,
                        model_tested,
                        None,
                        None,
                        cooldown_until,
                        retry_after_secs,
                        Some(msg),
                    );
                }
            }

            if skip_inference {
                ok = true;
                status = "healthy";
                proxy_ok = proxy_ok.or(Some(true));
            } else {
                let model = model_tested
                    .clone()
                    .unwrap_or_else(|| "gpt-5.4".to_owned());
                model_tested = Some(model.clone());
                let endpoint = match Url::parse(&conn.base).and_then(|base| base.join("responses")) {
                    Ok(u) => u,
                    Err(err) => {
                        return build_report(
                            false,
                            "upstream_error",
                            egress_proxy,
                            proxy_ok,
                            egress_ip,
                            proxy_latency_ms,
                            token_valid,
                            token_expires_at,
                            project,
                            model_tested,
                            None,
                            None,
                            cooldown_until,
                            retry_after_secs,
                            Some(err.to_string()),
                        );
                    }
                };
                let mut body = json!({
                    "model": model,
                    "input": "Reply with OK.",
                    "instructions": "You are a helpful assistant.",
                    "stream": true,
                    "store": false,
                    "max_output_tokens": 16
                });
                crate::control::prepare_codex_body(&mut body);
                let req_start = Instant::now();
                match codex::authorize(&conn, http.post(endpoint))
                    .header(header::CONTENT_TYPE, "application/json")
                    .timeout(Duration::from_secs(30))
                    .json(&body)
                    .send()
                    .await
                {
                    Ok(resp) => {
                        ttft_ms = Some(req_start.elapsed().as_millis() as u64);
                        proxy_ok = Some(true);
                        let code = resp.status();
                        http_status = Some(code.as_u16());
                        let headers = resp.headers().clone();
                        if codex::observe_codex_quota_headers(
                            &app.connection_pool,
                            &conn.id,
                            &headers,
                            crate::state::now(),
                        ) {
                            let _ = app.connection_pool.persist_state(&app.store).await;
                        }
                        if code.is_success() {
                            ok = true;
                            status = "healthy";
                        } else if matches!(code, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
                            token_valid = Some(false);
                            status = "auth_expired";
                            error_msg = Some(format!("Codex 认证失败（HTTP {}）", code.as_u16()));
                        } else if code == StatusCode::TOO_MANY_REQUESTS {
                            status = "rate_limited";
                            let body_bytes = resp.bytes().await.unwrap_or_default();
                            let now_after = crate::state::now();
                            if let Some(ts) = crate::connection_pool::parse_retry_after(
                                &headers,
                                &body_bytes,
                                now_after,
                            ) {
                                cooldown_until = Some(ts);
                                retry_after_secs = Some((ts - now_after).max(1));
                            }
                            error_msg = Some("Codex 请求受限（HTTP 429）".into());
                        } else {
                            status = "upstream_error";
                            error_msg = Some(format!("Codex 返回 HTTP {}", code.as_u16()));
                        }
                    }
                    Err(err) => {
                        proxy_ok = Some(false);
                        status = "proxy_unreachable";
                        error_msg = Some(format!("请求失败（无法连接代理或模型服务）：{err}"));
                    }
                }
            }
        }
        _ => {
            token_valid = Some(conn.protocol == Protocol::Ollama || !conn.key.is_empty());
            if skip_inference {
                ok = true;
                status = "healthy";
                proxy_ok = proxy_ok.or(Some(true));
            } else {
                let Some(model) = model_tested.clone() else {
                    return build_report(
                        false,
                        "upstream_error",
                        egress_proxy,
                        proxy_ok,
                        egress_ip,
                        proxy_latency_ms,
                        token_valid,
                        token_expires_at,
                        project,
                        model_tested,
                        None,
                        None,
                        cooldown_until,
                        retry_after_secs,
                        Some("此来源没有可测试的模型".into()),
                    );
                };
                let resource = conn.protocol.resource();
                let endpoint = match Url::parse(&conn.base).and_then(|base| {
                    if conn.protocol == Protocol::Ollama {
                        base.join("v1/")?.join(resource)
                    } else {
                        base.join(resource)
                    }
                }) {
                    Ok(u) => u,
                    Err(err) => {
                        return build_report(
                            false,
                            "upstream_error",
                            egress_proxy,
                            proxy_ok,
                            egress_ip,
                            proxy_latency_ms,
                            token_valid,
                            token_expires_at,
                            project,
                            model_tested,
                            None,
                            None,
                            cooldown_until,
                            retry_after_secs,
                            Some(err.to_string()),
                        );
                    }
                };
                let mut body = conn.protocol.test_body("Reply with OK.".into());
                body["model"] = json!(model);
                let client_to_use = if conn.protocol == Protocol::Ollama {
                    crate::ollama::client().clone()
                } else {
                    http
                };
                let req_start = Instant::now();
                let req = conn.protocol.authenticate(client_to_use.post(endpoint), &conn.key);
                match req
                    .header(header::CONTENT_TYPE, "application/json")
                    .timeout(Duration::from_secs(30))
                    .json(&body)
                    .send()
                    .await
                {
                    Ok(resp) => {
                        ttft_ms = Some(req_start.elapsed().as_millis() as u64);
                        proxy_ok = Some(true);
                        let code = resp.status();
                        http_status = Some(code.as_u16());
                        let headers = resp.headers().clone();
                        if code.is_success() {
                            ok = true;
                            status = "healthy";
                        } else if matches!(code, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
                            token_valid = Some(false);
                            status = "auth_expired";
                            error_msg = Some(format!("模型服务认证失败（HTTP {}）", code.as_u16()));
                        } else if code == StatusCode::TOO_MANY_REQUESTS {
                            status = "rate_limited";
                            let body_bytes = resp.bytes().await.unwrap_or_default();
                            let now_after = crate::state::now();
                            if let Some(ts) = crate::connection_pool::parse_retry_after(
                                &headers,
                                &body_bytes,
                                now_after,
                            ) {
                                cooldown_until = Some(ts);
                                retry_after_secs = Some((ts - now_after).max(1));
                            }
                            error_msg = Some("请求受限（HTTP 429）".into());
                        } else {
                            status = "upstream_error";
                            error_msg = Some(format!("模型服务返回 HTTP {}", code.as_u16()));
                        }
                    }
                    Err(err) => {
                        proxy_ok = Some(false);
                        status = "proxy_unreachable";
                        error_msg = Some(format!("请求失败：{err}"));
                    }
                }
            }
        }
    }

    build_report(
        ok,
        status,
        egress_proxy,
        proxy_ok,
        egress_ip,
        proxy_latency_ms,
        token_valid,
        token_expires_at,
        project,
        model_tested,
        http_status,
        ttft_ms,
        cooldown_until,
        retry_after_secs,
        error_msg,
    )
}

fn failure(status: StatusCode, error: impl std::fmt::Display) -> Response {
    (status, Json(json!({"error":{"message":error.to_string()}}))).into_response()
}

fn gemini_rpc_error(
    status: StatusCode,
    rpc_status: &'static str,
    message: impl std::fmt::Display,
) -> Response {
    (
        status,
        Json(json!({
            "error": {
                "code": status.as_u16(),
                "message": message.to_string(),
                "status": rpc_status,
            }
        })),
    )
        .into_response()
}

#[derive(Clone, Serialize)]
pub(crate) struct ActiveRequest {
    at: i64,
    id: String,
    model: String,
    source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_id: Option<String>,
    endpoint: String,
    phase: &'static str,
    pub(crate) gateway: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) use_kind: Option<UseKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    trace: Option<String>,
}

pub(crate) struct InFlight {
    app: Arc<App>,
    id: String,
}

impl InFlight {
    pub(crate) fn start(app: &Arc<App>, record: &LocalRecord, trace: Option<Uuid>) -> Self {
        app.connection_requests
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(
                record.id.clone(),
                ActiveRequest {
                    at: crate::state::now(),
                    id: record.id.clone(),
                    model: record.model.clone(),
                    source: record.source_label.clone().unwrap_or_default(),
                    source_id: record.source_id.clone(),
                    endpoint: record.endpoint.clone().unwrap_or_default(),
                    phase: "sending",
                    gateway: record.gateway,
                    use_kind: record.use_kind,
                    trace: trace.map(|trace| trace.to_string()),
                },
            );
        Self { app: Arc::clone(app), id: record.id.clone() }
    }

    pub(crate) fn receiving(&self) {
        let mut requests = self.app.connection_requests.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(active) = requests.get_mut(&self.id) {
            active.phase = "receiving";
        }
    }
}

impl Drop for InFlight {
    fn drop(&mut self) {
        self.app
            .connection_requests
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.id);
    }
}

fn apply_anthropic_headers(
    mut request: reqwest::RequestBuilder,
    incoming: Option<&axum::http::HeaderMap>,
) -> reqwest::RequestBuilder {
    let version = incoming
        .and_then(|h| h.get("anthropic-version"))
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    request = request.header("anthropic-version", version.unwrap_or("2023-06-01"));
    if let Some(h) = incoming {
        for value in h.get_all("anthropic-beta") {
            if value.to_str().is_ok_and(|s| !s.trim().is_empty()) {
                request = request.header("anthropic-beta", value);
            }
        }
    }
    request
}

pub(crate) async fn forward_cat_platform(
    app: Arc<App>,
    connection: Connection,
    cat_model: CatModel,
    path: &str,
    headers: Option<&axum::http::HeaderMap>,
    mut body: Value,
    trace: Option<Uuid>,
) -> Response {
    if app.stopping.load(std::sync::atomic::Ordering::Relaxed) {
        return failure(StatusCode::SERVICE_UNAVAILABLE, "工作区正在停止");
    }
    if !connection.enabled {
        return failure(StatusCode::SERVICE_UNAVAILABLE, "该模型来源已停用");
    }
    if cat_model.wire == "messages" && path == "/v1/messages/count_tokens" {
        return failure(StatusCode::NOT_FOUND, "该模型不支持 Token 统计");
    }
    let wire_matches = matches!(
        (cat_model.wire.as_str(), path),
        ("responses", "/v1/responses")
            | ("chat_completions", "/v1/chat/completions")
            | ("messages", "/v1/messages")
    );
    if !wire_matches {
        return failure(StatusCode::BAD_REQUEST, "请求接口与该 CAT 模型协议不匹配");
    }
    let config = app.config.read().await.clone();
    let api_key = match resolve_cat_platform_key(&app, &connection, &config, None).await {
        Ok(k) => k,
        Err(err) => return failure(StatusCode::UNAUTHORIZED, err),
    };
    let origin = match crate::cat_relay::validate_gateway_url(&connection.base) {
        Ok(o) => o,
        Err(err) => return failure(StatusCode::BAD_GATEWAY, err),
    };
    let is_stream = body["stream"] == true;
    let http = match cat_platform_client(&origin, is_stream) {
        Ok(c) => c,
        Err(err) => return failure(StatusCode::BAD_GATEWAY, err),
    };
    let ipv4_http = cat_platform_client_ipv4(&origin, is_stream).ok().flatten();
    let endpoint_str = format!("{origin}{path}");
    let endpoint = match Url::parse(&endpoint_str) {
        Ok(u) => u,
        Err(err) => return failure(StatusCode::BAD_GATEWAY, err),
    };
    let upstream_model = if cat_model.source == CatModelSource::SelfFree
        && !cat_model.invoke_model.trim().starts_with("my/")
    {
        format!(
            "my/{}",
            cat_model
                .invoke_model
                .trim()
                .trim_start_matches("models/")
        )
    } else {
        cat_model.invoke_model.clone()
    };
    body["model"] = json!(upstream_model);
    let bytes = Bytes::from(body.to_string().into_bytes());
    let record = LocalRecord {
        model: cat_model.model.clone(),
        source_id: Some(connection.id.clone()),
        source_label: Some(connection.label.clone()),
        endpoint: Some(endpoint.authority().to_owned()),
        upstream_bytes_out: bytes.len() as u64,
        gateway: false,
        use_kind: Some(cat_model_use_kind(&cat_model)),
        ..Default::default()
    };
    let mut auth_val = match HeaderValue::from_str(&format!("Bearer {api_key}")) {
        Ok(v) => v,
        Err(_) => return failure(StatusCode::BAD_REQUEST, "CAT API Key 格式无效"),
    };
    auth_val.set_sensitive(true);
    let is_messages = matches!(path, "/v1/messages" | "/v1/messages/count_tokens");
    let key_hdr = if is_messages {
        HeaderValue::from_str(&api_key).ok().map(|mut v| {
            v.set_sensitive(true);
            v
        })
    } else {
        None
    };
    let incoming_headers = if is_messages { headers.cloned() } else { None };
    trace_response(app, record, trace, async move {
        let build_req = |client: &Client| {
            let mut request = client
                .post(endpoint.clone())
                .header(header::AUTHORIZATION, auth_val.clone())
                .header(header::USER_AGENT, "ModelCat/0.2")
                .header(header::CONTENT_TYPE, "application/json");
            if is_messages {
                if let Some(ref key_hdr) = key_hdr {
                    request = request.header("x-api-key", key_hdr.clone());
                }
                request = apply_anthropic_headers(request, incoming_headers.as_ref());
            }
            let mut request = request.body(bytes.clone());
            if !is_stream {
                request = request.timeout(Duration::from_secs(120));
            }
            request
        };
        match send_cat_platform_request_with_ipv4_fallback(
            &http,
            ipv4_http.as_ref(),
            is_stream,
            build_req,
        )
        .await
        {
            Ok(upstream) => {
                if upstream.status().is_redirection() {
                    return Ok(failure(StatusCode::BAD_GATEWAY, "CAT 平台返回了重定向"));
                }
                let content_type = upstream.headers().get(header::CONTENT_TYPE).cloned();
                let cat_lane = upstream.headers().get("x-cat-lane").cloned();
                let mut response =
                    (upstream.status(), Body::from_stream(upstream.bytes_stream())).into_response();
                if let Some(content_type) = content_type {
                    response
                        .headers_mut()
                        .insert(header::CONTENT_TYPE, content_type);
                }
                if let Some(cat_lane) = cat_lane {
                    response.headers_mut().insert("x-cat-lane", cat_lane);
                }
                Ok(response)
            }
            Err(err) if err.is_timeout() => {
                Err(failure(StatusCode::GATEWAY_TIMEOUT, "等待 CAT 平台响应超时"))
            }
            Err(_) => Err(failure(StatusCode::BAD_GATEWAY, "无法连接 CAT 平台")),
        }
    })
    .await
}

pub(crate) async fn forward_cat_platform_gemini(
    app: Arc<App>,
    connection: Connection,
    cat_model: CatModel,
    method: &str,
    want_sse: bool,
    body: Bytes,
    trace: Option<Uuid>,
) -> Response {
    if app.stopping.load(std::sync::atomic::Ordering::Relaxed) {
        return gemini_rpc_error(StatusCode::SERVICE_UNAVAILABLE, "UNAVAILABLE", "工作区正在停止");
    }
    if !connection.enabled {
        return gemini_rpc_error(StatusCode::SERVICE_UNAVAILABLE, "UNAVAILABLE", "该模型来源已停用");
    }
    let config = app.config.read().await.clone();
    let api_key = match resolve_cat_platform_key(&app, &connection, &config, None).await {
        Ok(k) => k,
        Err(err) => return gemini_rpc_error(StatusCode::UNAUTHORIZED, "UNAUTHENTICATED", err),
    };
    let origin = match crate::cat_relay::validate_gateway_url(&connection.base) {
        Ok(o) => o,
        Err(err) => return gemini_rpc_error(StatusCode::SERVICE_UNAVAILABLE, "UNAVAILABLE", err),
    };
    let is_stream = method == "streamGenerateContent";
    let streaming = is_stream || want_sse;
    let http = match cat_platform_client(&origin, streaming) {
        Ok(c) => c,
        Err(err) => return gemini_rpc_error(StatusCode::SERVICE_UNAVAILABLE, "UNAVAILABLE", err),
    };
    let ipv4_http = cat_platform_client_ipv4(&origin, streaming).ok().flatten();
    let upstream_invoke = if cat_model.source == CatModelSource::SelfFree
        && !cat_model.invoke_model.trim().starts_with("my/")
    {
        format!(
            "my/{}",
            cat_model
                .invoke_model
                .trim()
                .trim_start_matches("models/")
        )
    } else {
        cat_model.invoke_model.clone()
    };
    let encoded_model = encode_cat_gemini_model_path(&upstream_invoke);
    let url_str = if streaming {
        format!("{origin}/v1beta/models/{encoded_model}:{method}?alt=sse")
    } else {
        format!("{origin}/v1beta/models/{encoded_model}:{method}")
    };
    let endpoint = match Url::parse(&url_str) {
        Ok(u) => u,
        Err(err) => return gemini_rpc_error(StatusCode::SERVICE_UNAVAILABLE, "UNAVAILABLE", err),
    };
    let record = LocalRecord {
        model: cat_model.model.clone(),
        source_id: Some(connection.id.clone()),
        source_label: Some(connection.label.clone()),
        endpoint: Some(endpoint.authority().to_owned()),
        upstream_bytes_out: body.len() as u64,
        gateway: false,
        use_kind: Some(cat_model_use_kind(&cat_model)),
        ..Default::default()
    };
    let mut auth_val = match HeaderValue::from_str(&format!("Bearer {api_key}")) {
        Ok(v) => v,
        Err(_) => {
            return gemini_rpc_error(
                StatusCode::BAD_REQUEST,
                "INVALID_ARGUMENT",
                "CAT API Key 格式无效",
            )
        }
    };
    auth_val.set_sensitive(true);
    let mut goog_val = match HeaderValue::from_str(&api_key) {
        Ok(v) => v,
        Err(_) => {
            return gemini_rpc_error(
                StatusCode::BAD_REQUEST,
                "INVALID_ARGUMENT",
                "CAT API Key 格式无效",
            )
        }
    };
    goog_val.set_sensitive(true);
    trace_response(app, record, trace, async move {
        let build_req = |client: &Client| {
            let mut request = client
                .post(endpoint.clone())
                .header(header::AUTHORIZATION, auth_val.clone())
                .header("x-goog-api-key", goog_val.clone())
                .header(header::USER_AGENT, "ModelCat/0.2")
                .header(header::CONTENT_TYPE, "application/json")
                .body(body.clone());
            if !streaming {
                request = request.timeout(Duration::from_secs(120));
            }
            request
        };
        match send_cat_platform_request_with_ipv4_fallback(
            &http,
            ipv4_http.as_ref(),
            streaming,
            build_req,
        )
        .await
        {
            Ok(upstream) => {
                if upstream.status().is_redirection() {
                    return Ok(gemini_rpc_error(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "UNAVAILABLE",
                        "CAT 平台返回了重定向，请稍后重试",
                    ));
                }
                let content_type = upstream.headers().get(header::CONTENT_TYPE).cloned();
                let cat_lane = upstream.headers().get("x-cat-lane").cloned();
                let mut response =
                    (upstream.status(), Body::from_stream(upstream.bytes_stream())).into_response();
                if let Some(content_type) = content_type {
                    response
                        .headers_mut()
                        .insert(header::CONTENT_TYPE, content_type);
                }
                if let Some(cat_lane) = cat_lane {
                    response.headers_mut().insert("x-cat-lane", cat_lane);
                }
                Ok(response)
            }
            Err(err) if err.is_timeout() => Err(gemini_rpc_error(
                StatusCode::SERVICE_UNAVAILABLE,
                "UNAVAILABLE",
                "等待 CAT 平台响应超时，请稍后重试",
            )),
            Err(_) => Err(gemini_rpc_error(
                StatusCode::SERVICE_UNAVAILABLE,
                "UNAVAILABLE",
                "无法连接 CAT 平台，请稍后重试",
            )),
        }
    })
    .await
}

async fn forward(
    app: Arc<App>,
    connection: Connection,
    model: String,
    resource: &'static str,
    headers: Option<&axum::http::HeaderMap>,
    mut body: Value,
    trace: Option<Uuid>,
) -> Response {
    if app.stopping.load(std::sync::atomic::Ordering::Relaxed) {
        return failure(StatusCode::SERVICE_UNAVAILABLE, "工作区正在停止");
    }
    let oauth = connection.is_codex_oauth();
    let claude_oauth = connection.is_claude_oauth();
    let buffer = oauth && body["stream"] != true;
    let is_stream = !buffer && (oauth || body["stream"] == true);
    // Refresh Claude OAuth credentials BEFORE resolving proxy / HTTP client / canary so any
    // updated network_policy or base URL is always honored on the outbound request.
    let connection = if claude_oauth && connection.claude_oauth.is_some() {
        let endpoints = app.claude_oauth_endpoints().await;
        match claude::ensure_fresh(&app, &connection.id, None, &endpoints).await {
            Ok(current) => current,
            Err(error) => {
                let status = if claude::is_auth_refresh_error(&error) {
                    StatusCode::UNAUTHORIZED
                } else {
                    StatusCode::BAD_GATEWAY
                };
                return failure(status, error);
            }
        }
    } else {
        connection
    };
    let config = app.config.read().await.clone();
    let route = async {
        let base = Url::parse(&connection.base)?;
        if matches!(connection.protocol, Protocol::Ollama) {
            return Ok::<_, anyhow::Error>((
                crate::ollama::client().clone(),
                base.join("v1/")?.join(resource)?,
                None,
            ));
        }
        let resolved_proxy = app
            .resolve_effective_proxy_url(&connection.network_policy, &config)
            .await
            .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
        let client = app
            .proxy_clients
            .client_for_resolved(resolved_proxy.clone(), is_stream, true)
            .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
        Ok((client, base.join(resource)?, resolved_proxy))
    }
    .await;
    let (client, endpoint, resolved_proxy) = match route {
        Ok(value) => value,
        Err(error) => return failure(StatusCode::BAD_GATEWAY, error),
    };
    let connection = if oauth {
        let canary_client = match app
            .proxy_clients
            .client_for_resolved(resolved_proxy.clone(), false, true)
        {
            Ok(c) => c,
            Err(err) => {
                return failure(StatusCode::BAD_GATEWAY, format!("网络出口配置无效：{err}"));
            }
        };
        if let Err(err) = app
            .proxy_clients
            .verify_egress_canary(
                &connection.network_policy,
                &canary_client,
                "codex",
                endpoint.as_str(),
                resolved_proxy.as_deref(),
                None,
                None,
            )
            .await
        {
            return failure(StatusCode::BAD_GATEWAY, err);
        }
        crate::control::prepare_codex_body(&mut body);
        body["stream"] = json!(true);
        body["store"] = json!(false);
        if !body["instructions"].is_string() {
            body["instructions"] = json!("You are a helpful assistant.");
        }
        match codex::refresh_if_needed(&app, &connection.id, false).await {
            Ok(current) => current,
            Err(error) => return failure(StatusCode::BAD_GATEWAY, error),
        }
    } else if claude_oauth {
        let canary_client = match app
            .proxy_clients
            .client_for_resolved(resolved_proxy.clone(), false, true)
        {
            Ok(c) => c,
            Err(err) => {
                return failure(StatusCode::BAD_GATEWAY, format!("网络出口配置无效：{err}"));
            }
        };
        if let Err(err) = app
            .proxy_clients
            .verify_egress_canary(
                &connection.network_policy,
                &canary_client,
                "claude",
                endpoint.as_str(),
                resolved_proxy.as_deref(),
                None,
                None,
            )
            .await
        {
            return failure(StatusCode::BAD_GATEWAY, err);
        }
        if matches!(resource, "messages" | "messages/count_tokens") {
            let sid = connection
                .claude_oauth
                .as_ref()
                .map(claude::Credential::effective_session_id)
                .unwrap_or_default();
            claude::ensure_claude_code_system(
                &mut body,
                &sid,
                resource == "messages/count_tokens",
            );
        }
        connection
    } else {
        connection
    };
    let incoming_headers = headers.cloned();
    body["model"] = json!(model);
    let bytes = body.to_string().into_bytes();
    let record = LocalRecord {
        model,
        source_id: Some(connection.id.clone()),
        source_label: Some(connection.label.clone()),
        endpoint: Some(endpoint.authority().to_owned()),
        upstream_bytes_out: bytes.len() as u64,
        ..Default::default()
    };
    let ws_token = connection.key.clone();
    let ws_account_id = connection
        .oauth
        .as_ref()
        .map(|c| c.account_id().to_owned())
        .filter(|s| !s.is_empty());
    let ws_body = body;
    let ws_endpoint = endpoint.clone();
    let ws_conn_id = connection.id.clone();
    let ws_pool = Arc::clone(&app.connection_pool);
    let is_count_tokens = resource == "messages/count_tokens";
    let build_forward_request = |http_client: &Client, req_endpoint: &Url, conn: &Connection, payload: Vec<u8>| {
        let mut req = if oauth {
            codex::authorize(conn, http_client.post(req_endpoint.clone()))
        } else if claude_oauth {
            let sid = conn
                .claude_oauth
                .as_ref()
                .map(claude::Credential::effective_session_id)
                .unwrap_or_default();
            claude::apply_claude_oauth_headers(
                http_client.post(req_endpoint.clone()),
                &conn.key,
                &sid,
                incoming_headers.as_ref(),
                is_stream,
                is_count_tokens,
            )
        } else {
            conn.protocol.authenticate_with_headers(
                http_client.post(req_endpoint.clone()),
                &conn.key,
                incoming_headers.as_ref(),
            )
        };
        if conn.protocol == Protocol::Ollama
            && matches!(resource, "messages" | "messages/count_tokens")
        {
            req = apply_anthropic_headers(req, incoming_headers.as_ref());
        }
        req = req
            .header(header::CONTENT_TYPE, "application/json")
            .body(payload);
        if !is_stream {
            req = req.timeout(Duration::from_secs(120));
        }
        req
    };
    let retry_bytes = (claude_oauth && connection.claude_oauth.is_some()).then(|| bytes.clone());
    let retry_conn_id = connection.id.clone();
    let retry_failed_token = connection.key.clone();
    let retry_old_policy = connection.network_policy.clone();
    let retry_old_base = connection.base.clone();
    let retry_app = Arc::clone(&app);
    let request = build_forward_request(&client, &endpoint, &connection, bytes);
    trace_response(app, record, trace, async move {
        if oauth {
            match codex::open_ws_sse_stream_with_observer(
                &ws_endpoint,
                &ws_token,
                ws_account_id.as_deref(),
                &ws_body,
                resolved_proxy.as_deref(),
                Some((Arc::clone(&ws_pool), ws_conn_id.clone())),
            )
            .await
            {
                Ok(mut ws_rx) => {
                    if buffer {
                        let mut collected = Vec::new();
                        while let Some(chunk) = ws_rx.recv().await {
                            let chunk = chunk
                                .map_err(|_| failure(StatusCode::BAD_GATEWAY, "Codex 回复中断"))?;
                            if collected.len() + chunk.len() > 64 << 20 {
                                return Err(failure(StatusCode::BAD_GATEWAY, "回复过大"));
                            }
                            collected.extend_from_slice(&chunk);
                        }
                        return crate::control::buffered_response(&collected)
                            .map(|value| Json(value).into_response())
                            .ok_or_else(|| failure(StatusCode::BAD_GATEWAY, "Codex 回复未完成"));
                    }
                    let stream = tokio_stream::wrappers::ReceiverStream::new(ws_rx);
                    let mut response = (StatusCode::OK, Body::from_stream(stream)).into_response();
                    response.headers_mut().insert(
                        header::CONTENT_TYPE,
                        HeaderValue::from_static("text/event-stream"),
                    );
                    return Ok(response);
                }
                Err(reason) if reason.should_fallback_to_http() => {
                    tracing::debug!(?reason, "local Codex WS unavailable before submission; falling back to HTTP SSE");
                }
                Err(reason) => {
                    let msg = reason.error_message();
                    tracing::warn!(?reason, "local Codex WS failed after submission; refusing HTTP double-submit");
                    return Err(failure(StatusCode::BAD_GATEWAY, msg));
                }
            }
        }
        let first_attempt = request.send().await;
        let final_attempt = match first_attempt {
            Ok(upstream)
                if claude_oauth
                    && upstream.status() == StatusCode::UNAUTHORIZED
                    && retry_bytes.is_some() =>
            {
                let endpoints = retry_app.claude_oauth_endpoints().await;
                match claude::ensure_fresh(
                    &retry_app,
                    &retry_conn_id,
                    Some(&retry_failed_token),
                    &endpoints,
                )
                .await
                {
                    Ok(refreshed) => {
                        let (retry_client, retry_endpoint) = if refreshed.network_policy
                            != retry_old_policy
                            || refreshed.base != retry_old_base
                        {
                            let retry_cfg = retry_app.config.read().await.clone();
                            let rebuilt = async {
                                let new_ep = Url::parse(&refreshed.base)?.join(resource)?;
                                let new_proxy = retry_app
                                    .resolve_effective_proxy_url(
                                        &refreshed.network_policy,
                                        &retry_cfg,
                                    )
                                    .await
                                    .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
                                let new_canary = retry_app
                                    .proxy_clients
                                    .client_for_resolved(new_proxy.clone(), false, true)
                                    .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
                                retry_app
                                    .proxy_clients
                                    .verify_egress_canary(
                                        &refreshed.network_policy,
                                        &new_canary,
                                        "claude",
                                        new_ep.as_str(),
                                        new_proxy.as_deref(),
                                        None,
                                        None,
                                    )
                                    .await
                                    .map_err(|e| anyhow!(e))?;
                                let new_client = retry_app
                                    .proxy_clients
                                    .client_for_resolved(new_proxy, is_stream, true)
                                    .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
                                Ok::<_, anyhow::Error>((new_client, new_ep))
                            }
                            .await;
                            match rebuilt {
                                Ok(pair) => pair,
                                Err(err) => {
                                    return Ok(failure(StatusCode::BAD_GATEWAY, err));
                                }
                            }
                        } else {
                            (client.clone(), endpoint.clone())
                        };
                        build_forward_request(
                            &retry_client,
                            &retry_endpoint,
                            &refreshed,
                            retry_bytes.unwrap_or_default(),
                        )
                        .send()
                        .await
                    }
                    Err(err) => {
                        let status = if claude::is_auth_refresh_error(&err) {
                            StatusCode::UNAUTHORIZED
                        } else {
                            StatusCode::BAD_GATEWAY
                        };
                        return Ok(failure(
                            status,
                            format!("Claude 令牌刷新失败：{err:#}"),
                        ));
                    }
                }
            }
            other => other,
        };
        match final_attempt {
            Ok(upstream) => {
                if oauth {
                    codex::observe_codex_quota_headers(
                        &ws_pool,
                        &ws_conn_id,
                        upstream.headers(),
                        crate::state::now(),
                    );
                } else if claude_oauth {
                    claude::observe_claude_quota_headers(
                        &ws_pool,
                        &ws_conn_id,
                        upstream.headers(),
                        crate::state::now(),
                    );
                }
                if upstream.status().is_redirection() {
                    return Ok(failure(StatusCode::BAD_GATEWAY, "模型服务返回了重定向"));
                }
                if oauth && !upstream.status().is_success() {
                    let status = upstream.status();
                    let retry_after = upstream.headers().get(header::RETRY_AFTER).cloned();
                    let mut resp =
                        failure(status, "Codex 调用失败，请检查模型、额度和授权状态");
                    if let Some(val) = retry_after {
                        resp.headers_mut().insert(header::RETRY_AFTER, val);
                    }
                    return Ok(resp);
                }
                if buffer {
                    let mut bytes = Vec::new();
                    let mut stream = upstream.bytes_stream();
                    while let Some(chunk) = stream.next().await {
                        let chunk = chunk.map_err(|_| failure(StatusCode::BAD_GATEWAY, "Codex 回复中断"))?;
                        if bytes.len()+chunk.len()>32<<20 {return Err(failure(StatusCode::BAD_GATEWAY,"回复过大"));}
                        bytes.extend_from_slice(&chunk);
                    }
                    if oauth {
                        codex::observe_codex_quota_sse(
                            &ws_pool,
                            &ws_conn_id,
                            &bytes,
                            crate::state::now(),
                        );
                    }
                    return crate::control::buffered_response(&bytes).map(|value|Json(value).into_response())
                        .ok_or_else(||failure(StatusCode::BAD_GATEWAY,"Codex 回复未完成"));
                }
                // Codex streams Responses events even when it omits the media type.
                let content_type = upstream.headers().get(header::CONTENT_TYPE).cloned()
                    .or_else(|| oauth.then(|| HeaderValue::from_static("text/event-stream")));
                let mut response = (upstream.status(), Body::from_stream(upstream.bytes_stream())).into_response();
                if let Some(content_type) = content_type {
                    response.headers_mut().insert(header::CONTENT_TYPE, content_type);
                }
                Ok(response)
            }
            Err(error) if error.is_timeout() => Err(failure(StatusCode::GATEWAY_TIMEOUT, "等待模型服务响应超时")),
            Err(_) => Err(failure(StatusCode::BAD_GATEWAY, "无法连接模型服务")),
        }
    }).await
}

pub(crate) async fn trace_response(
    app: Arc<App>,
    mut record: LocalRecord,
    trace: Option<Uuid>,
    forward: impl std::future::Future<Output = std::result::Result<Response, Response>>,
) -> Response {
    let id = format!("local_{}", Uuid::new_v4().simple());
    let started = Instant::now();
    record.id.clone_from(&id);
    record.at = crate::state::now();
    let flight = InFlight::start(&app, &record, trace);
    let (response, failure_at) = match forward.await {
        Ok(response) => {
            flight.receiving();
            let failed = (!response.status().is_success()).then_some(FailureAt::Model);
            (response, failed)
        }
        Err(response) => (response, Some(FailureAt::ModelRoute)),
    };
    let (parts, body) = response.into_parts();
    if matches!(
        record.use_kind,
        Some(UseKind::CatBuyerSelfFree | UseKind::CatBuyerMarketPaid)
    ) {
        if let Some(lane) = parts
            .headers
            .get("x-cat-lane")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
        {
            if lane.eq_ignore_ascii_case("private-self")
                || lane.eq_ignore_ascii_case("self_free")
                || lane.eq_ignore_ascii_case("private_self")
            {
                record.use_kind = Some(UseKind::CatBuyerSelfFree);
            } else if lane.eq_ignore_ascii_case("market")
                || lane.eq_ignore_ascii_case("market-paid")
                || lane.eq_ignore_ascii_case("market_paid")
            {
                record.use_kind = Some(UseKind::CatBuyerMarketPaid);
            }
        }
    }
    record.http_status = Some(parts.status.as_u16());
    record.status = if parts.status.is_success() { "ok" } else { "upstream_error" }.into();
    record.failure_at = failure_at;
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Result<Bytes, std::io::Error>>(8);
    tokio::spawn(async move {
        let mut stream = body.into_data_stream();
        let mut snippet = Vec::new();
        while let Some(chunk) = stream.next().await {
            match chunk {
                Ok(bytes) => {
                    record.upstream_bytes_in += bytes.len() as u64;
                    let remaining = MAX_CATALOG_BYTES.saturating_sub(snippet.len());
                    snippet.extend_from_slice(&bytes[..bytes.len().min(remaining)]);
                    if tx.send(Ok(bytes)).await.is_err() {
                        record.status = "cancelled".into();
                        record.failure_at = None;
                        break;
                    }
                }
                Err(_) => {
                    record.status = "stream_error".into();
                    record.failure_at = Some(FailureAt::ModelRoute);
                    let _ = tx.send(Err(std::io::Error::other("模型回复中断"))).await;
                    break;
                }
            }
        }
        if let Ok(result) = serde_json::from_slice::<Value>(&snippet) {
            read_usage(&result, &mut record);
        } else {
            for line in snippet.split(|byte| *byte == b'\n') {
                if let Some(data) = line.strip_prefix(b"data:") {
                    if let Ok(event) = serde_json::from_slice::<Value>(data) {
                        read_usage(&event, &mut record);
                    }
                }
            }
        }
        record.duration_ms = Some(started.elapsed().as_millis() as u64);
        app.add_record(record).await;
        drop(flight);
    });
    let response_body = Body::from_stream(futures_util::stream::poll_fn(move |cx| rx.poll_recv(cx)));
    let mut response = Response::from_parts(parts, response_body);
    response.headers_mut().insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    response.headers_mut().insert(
        "x-modelcat-request-id",
        HeaderValue::from_str(&id).expect("valid request ID"),
    );
    response
}

pub(crate) fn read_usage(value: &Value, record: &mut LocalRecord) {
    if let Some(meta) = value
        .get("usageMetadata")
        .or_else(|| value.pointer("/response/usageMetadata"))
    {
        if let Some(tokens) = meta["promptTokenCount"].as_i64() {
            record.input_tokens = tokens;
        }
        if let Some(tokens) = meta["candidatesTokenCount"].as_i64() {
            record.output_tokens = tokens;
        }
        if let Some(tokens) = meta["cachedContentTokenCount"].as_i64() {
            record.cache_tokens = tokens;
        }
        return;
    }
    let usage = value.get("usage")
        .or_else(|| value.pointer("/message/usage"))
        .or_else(|| value.pointer("/response/usage"));
    let Some(usage) = usage else { return };
    if let Some(tokens) = usage["prompt_tokens"].as_i64().or(usage["input_tokens"].as_i64()) {
        record.input_tokens = tokens;
    }
    if let Some(tokens) = usage["completion_tokens"].as_i64().or(usage["output_tokens"].as_i64()) {
        record.output_tokens = tokens;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        routing::{get, post},
        Router,
    };

    async fn fixture(reply: &'static str, status: StatusCode) -> (String, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let router = Router::new()
            .route("/api/tags", get(|| async { Json(json!({"models":[{"name":"same-model"}]})) }))
            .route("/v1/chat/completions", post(move |Json(body): Json<Value>| async move {
                assert_eq!(body["model"], "same-model");
                (status, [(header::CONNECTION, "close")],
                    Json(json!({"choices":[{"message":{"content":reply}}],"usage":{"prompt_tokens":3,"completion_tokens":1}})))
            }));
        let worker = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        (address, worker)
    }

    #[test]
    fn gateway_bases_preserve_prefixes_and_scope_http_to_local_services() {
        for base in ["http://192.168.1.20:38080", "http://localhost:38080/v1", "http://[::1]:38080"] {
            assert_eq!(base_url(base).unwrap().join("responses").unwrap().path(), "/v1/responses");
        }
        assert_eq!(base_url("https://example.com/team/api").unwrap().join("messages").unwrap().path(), "/team/api/messages");
        for invalid in ["http://example.com", "http://8.8.8.8", "http://localhost:38080/?token=secret"] {
            assert!(base_url(invalid).is_err());
        }
    }

    #[test]
    fn unavailable_lan_can_be_probed_before_saving_once() {
        crate::testenv::with_temp_data_dir("lan-permission-wait", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let address = listener.local_addr().unwrap();
                drop(listener);
                let app = App::open_for_mode(true).await.unwrap();
                let input = |key: &str| ConnectionInput {
                    label: "test".into(), base: format!("http://{address}"),
                    protocol: Protocol::Responses, key: key.into(),
                    network_policy: None, cat_relay_key: None, enabled: None, cat_key_mode: None,
                };
                let save = |key: &str, probe_only| test_and_save(&app, None, input(key), ConnectionTest { probe_only });
                let response = save("fixture", false).await;
                assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
                let body = axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
                assert_eq!(serde_json::from_slice::<Value>(&body).unwrap()["error"]["code"], "local_service_unreachable");
                let listener = tokio::net::TcpListener::bind(address).await.unwrap();
                let router = Router::new().route("/v1/models", get(|headers: axum::http::HeaderMap| async move {
                    if headers[header::AUTHORIZATION] == "Bearer fixture" {
                        Json(json!({"data":[{"id":"fixture"}]})).into_response()
                    } else {
                        StatusCode::UNAUTHORIZED.into_response()
                    }
                }));
                let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
                assert_eq!(save("wrong", true).await.status(), StatusCode::BAD_REQUEST);
                assert_eq!(save("fixture", true).await.status(), StatusCode::OK);
                assert!(saved().unwrap().is_empty());
                assert_eq!(save("fixture", false).await.status(), StatusCode::OK);
                assert_eq!(saved().unwrap().len(), 1);
                server.abort();
            })
        })
    }

    #[test]
    fn local_http_gateway_discovers_models_and_routes_trial_requests() {
        crate::testenv::with_temp_data_dir("local-http-trial", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let base = format!("http://{}", listener.local_addr().unwrap());
                let router = Router::new()
                    .route("/v1/models", get(|| async { Json(json!({"data":[{"id":"local-test"}]})) }))
                    .route("/v1/responses", post(|Json(body): Json<Value>| async move {
                        assert_eq!(body["max_output_tokens"], TRIAL_OUTPUT_TOKENS);
                        Json(json!({"output_text":"long answer".repeat(500)}))
                    }));
                let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
                let app = App::open_for_mode(true).await.unwrap();
                let connection = save_connection(&app, None, ConnectionInput { label:"local".into(),
                    base, protocol:Protocol::Responses, key:"fixture".into(),
                    network_policy: None, cat_relay_key: None, enabled: None, cat_key_mode: None }).await.unwrap();
                let reply = run_trial_with_trace(app, &connection.model_id(0), "long answer", None, false).await;
                assert_eq!(reply.status(), StatusCode::OK);
                let body = axum::body::to_bytes(reply.into_body(), 65536).await.unwrap();
                let data: Value = serde_json::from_slice(&body).unwrap();
                assert_eq!(data["output_text"], "long answer".repeat(500));
                server.abort();
            })
        })
    }

    #[test]
    fn same_model_names_are_routed_by_connection_and_history_survives_edits() {
        crate::testenv::with_temp_data_dir("model-connections", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let (first, first_worker) = fixture("first endpoint", StatusCode::OK).await;
                let (second, second_worker) = fixture("second endpoint", StatusCode::OK).await;
                let input = |label: &str, base: &str| ConnectionInput {
                    label: label.into(),
                    base: base.into(),
                    protocol: Protocol::Ollama,
                    key: String::new(),
                    network_policy: None,
                    cat_relay_key: None,
                    enabled: None,
                    cat_key_mode: None,
                };
                let app = App::open_for_mode(true).await.unwrap();
                let a = save_connection(&app, None, input("First", &first))
                    .await
                    .unwrap();
                let (_, aliases) = app.local_catalog().await;
                assert_eq!(aliases.get("same-model"), Some(&a.model_id(0)));
                let (_, reserved) = local_ids(&["same-model"].into_iter().collect());
                assert!(!reserved.contains_key("same-model"));
                let b = save_connection(&app, None, input("Second", &second))
                    .await
                    .unwrap();
                assert_ne!(a.model_id(0), b.model_id(0));
                let (routes, aliases) = app.local_catalog().await;
                assert_eq!(
                    aliases.get("same-model").map(String::as_str),
                    Some("pool/same-model")
                );
                assert!(routes.contains(&a.model_id(0)) && routes.contains(&b.model_id(0)));
                let pooled_reply = proxy_pooled(
                    app.clone(),
                    "same-model",
                    "/v1/chat/completions",
                    None,
                    json!({"messages":[{"role":"user","content":"ping"}]}),
                )
                .await;
                assert_eq!(pooled_reply.status(), StatusCode::OK);
                let pooled_bytes = axum::body::to_bytes(pooled_reply.into_body(), 4096)
                    .await
                    .unwrap();
                let pooled_payload: Value = serde_json::from_slice(&pooled_bytes).unwrap();
                assert!(matches!(
                    pooled_payload["choices"][0]["message"]["content"].as_str(),
                    Some("first endpoint" | "second endpoint")
                ));
                let make_request = |connection: &Connection| {
                    let path = "/v1/chat/completions";
                    let id = connection.model_id(0);
                    let body = json!({"messages":[{"role":"user","content":"ping"}]});
                    let app = app.clone();
                    async move {
                        let response = proxy(app, &id, path, None, body).await;
                        assert_eq!(response.status(), StatusCode::OK);
                        let request_id = response.headers()["x-modelcat-request-id"]
                            .to_str()
                            .unwrap()
                            .to_owned();
                        let bytes = axum::body::to_bytes(response.into_body(), 4096)
                            .await
                            .unwrap();
                        let payload: Value = serde_json::from_slice(&bytes).unwrap();
                        (request_id, payload)
                    }
                };
                let ((first_id, first_body), (second_id, second_body)) =
                    tokio::join!(make_request(&a), make_request(&b));
                assert_eq!(
                    first_body["choices"][0]["message"]["content"],
                    "first endpoint"
                );
                assert_eq!(
                    second_body["choices"][0]["message"]["content"],
                    "second endpoint"
                );
                let renamed = save_connection(&app, Some(a.id.clone()), input("Renamed", &first))
                    .await
                    .unwrap();
                assert_eq!(a.model_id(0), renamed.model_id(0));
                let records = app.records.lock().unwrap();
                let first_record = records.iter().find(|row| row.id == first_id).unwrap();
                let second_record = records.iter().find(|row| row.id == second_id).unwrap();
                assert_eq!(first_record.source_label.as_deref(), Some("First"));
                assert_eq!(second_record.source_label.as_deref(), Some("Second"));
                assert_eq!(first_record.input_tokens, 3);
                assert_eq!(second_record.output_tokens, 1);
                first_worker.abort();
                second_worker.abort();
            });
        });
    }

    #[test]
    fn trace_distinguishes_model_http_failure_from_unreachable_endpoint() {
        crate::testenv::with_temp_data_dir("model-trace-failure", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let (address, worker) = fixture("rejected", StatusCode::UNAUTHORIZED).await;
                let app = App::open_for_mode(true).await.unwrap();
                let connection = save_connection(&app, None, ConnectionInput {
                    label: "Fixture source".into(),
                    base: address,
                    protocol: Protocol::Ollama,
                    key: String::new(),
                    network_policy: None,
                    cat_relay_key: None,
                    enabled: None,
                    cat_key_mode: None,
                }).await.unwrap();
                let model = connection.model_id(0);
                let request = json!({"messages":[{"role":"user","content":"ping"}]});
                let call = |response: Response, expected_status, expected_failure| {
                    let app = Arc::clone(&app);
                    async move {
                        assert_eq!(response.status(), expected_status);
                        let id = response.headers()["x-modelcat-request-id"].to_str().unwrap().to_owned();
                        axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
                        let records = app.records.lock().unwrap();
                        let record = records.iter().find(|record| record.id == id).unwrap();
                        assert_eq!(record.failure_at, Some(expected_failure));
                    }
                };
                let path = "/v1/chat/completions";
                call(proxy(app.clone(), &model, path, None, request.clone()).await,
                    StatusCode::UNAUTHORIZED, FailureAt::Model).await;
                worker.abort();
                assert!(worker.await.unwrap_err().is_cancelled());
                call(proxy(app.clone(), &model, path, None, request).await,
                    StatusCode::BAD_GATEWAY, FailureAt::ModelRoute).await;
            });
        });
    }

    #[test]
    fn connection_serde_is_backwards_compatible_and_reads_gemini_usage() {
        let legacy_json = json!({
            "id": "old-1",
            "label": "Legacy",
            "base": "https://api.example.com/v1/",
            "protocol": "chat_completions",
            "models": ["gpt-4o"],
            "key": "sk-test"
        });
        let conn: Connection = serde_json::from_value(legacy_json).unwrap();
        assert!(conn.enabled);
        assert!(conn.antigravity.is_none());
        assert_eq!(conn.network_policy, AccountNetworkPolicy::default());

        let mut record = LocalRecord::default();
        read_usage(
            &json!({"usageMetadata":{"promptTokenCount":42,"candidatesTokenCount":17,"cachedContentTokenCount":9}}),
            &mut record,
        );
        assert_eq!((record.input_tokens, record.output_tokens, record.cache_tokens), (42, 17, 9));

        let mut wrapped = LocalRecord::default();
        read_usage(
            &json!({"response":{"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":5}}}),
            &mut wrapped,
        );
        assert_eq!((wrapped.input_tokens, wrapped.output_tokens), (10, 5));
    }

    async fn spawn_codex_egress_proxy(
        ip_reply: &'static str,
        responses_status: &'static str,
        retry_after: Option<&'static str>,
        responses_body: &'static str,
        content_type: &'static str,
    ) -> (
        std::net::SocketAddr,
        Arc<std::sync::atomic::AtomicUsize>,
        tokio::task::JoinHandle<()>,
    ) {
        use std::sync::atomic::{AtomicUsize, Ordering};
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
                    let mut buf = [0u8; 8192];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let resp = if req.contains("/ip") {
                        let body = format!(r#"{{"ip":"{ip_reply}"}}"#);
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        )
                    } else {
                        let retry_hdr = retry_after
                            .map(|v| format!("Retry-After: {v}\r\n"))
                            .unwrap_or_default();
                        format!(
                            "HTTP/1.1 {responses_status}\r\nContent-Type: {content_type}\r\n{retry_hdr}Content-Length: {}\r\nConnection: close\r\n\r\n{responses_body}",
                            responses_body.len()
                        )
                    };
                    let _ = socket.write_all(resp.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });
        (addr, hits, handle)
    }

    #[test]
    fn codex_pooled_per_account_proxy_isolation_sticky_affinity_and_429_failover() {
        use std::sync::atomic::Ordering;
        crate::testenv::with_temp_data_dir("codex-pool-429-failover", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let sse_ok_b = "data:{\"type\":\"response.completed\",\"response\":{\"id\":\"resp_b\",\"status\":\"completed\",\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"from-codex-b\"}]}],\"usage\":{\"input_tokens\":7,\"output_tokens\":3}}}\n\n";

                let (proxy_a, hits_a, handle_a) = spawn_codex_egress_proxy(
                    "198.51.100.10",
                    "429 Too Many Requests",
                    Some("45"),
                    r#"{"error":{"message":"rate limit exceeded"}}"#,
                    "application/json",
                )
                .await;
                let (proxy_b, hits_b, handle_b) = spawn_codex_egress_proxy(
                    "203.0.113.20",
                    "200 OK",
                    None,
                    sse_ok_b,
                    "text/event-stream",
                )
                .await;

                let app = App::open_for_mode(true).await.unwrap();
                let make_codex = |id: &str, label: &str, proxy_addr: std::net::SocketAddr| {
                    let (key, cred) = codex::Credential::from_tokens(
                        &json!({"access_token": format!("tok-{id}"), "refresh_token": format!("ref-{id}"), "expires_in": 3600}),
                        None,
                    )
                    .unwrap();
                    Connection {
                        id: id.into(),
                        label: label.into(),
                        base: "http://codex.fixture.invalid/backend-api/codex/".into(),
                        protocol: Protocol::Responses,
                        models: vec!["gpt-5.4".into()],
                        key,
                        oauth: Some(cred),
                        antigravity: None,
                        claude_oauth: None,
                        network_policy: AccountNetworkPolicy {
                            mode: EgressMode::DedicatedProxy {
                                proxy_url: format!("http://{proxy_addr}"),
                            },
                            strict_egress_lock: true,
                            ip_probe_url: Some("http://probe.fixture.invalid/ip".into()),
                        },
                        enabled: true,
                        private_bridge_enabled: false,
                        cat_models: vec![],
                        cat_key_mode: CatKeyMode::Global,
                    }
                };

                let conn_a = make_codex("codex-a", "Codex A", proxy_a);
                let conn_b = make_codex("codex-b", "Codex B", proxy_b);
                persist(&[conn_a.clone(), conn_b.clone()]).unwrap();

                // Both connections advertise gpt-5.4 -> alias resolves to pool/gpt-5.4.
                let (_, aliases) = app.local_catalog().await;
                assert_eq!(aliases.get("gpt-5.4").map(String::as_str), Some("pool/gpt-5.4"));

                // Request 1: hits Codex A (429 with Retry-After: 45) -> pre-stream failover to Codex B (200 OK).
                let mut headers = axum::http::HeaderMap::new();
                headers.insert("x-modelcat-session", HeaderValue::from_static("sess-codex-1"));
                let resp1 = proxy_pooled(
                    app.clone(),
                    "gpt-5.4",
                    "/v1/responses",
                    Some(&headers),
                    json!({"model": "gpt-5.4", "input": "hello", "stream": false}),
                )
                .await;
                assert_eq!(resp1.status(), StatusCode::OK);
                let body1 = axum::body::to_bytes(resp1.into_body(), 8192).await.unwrap();
                let json1: Value = serde_json::from_slice(&body1).unwrap();
                assert_eq!(json1["id"], "resp_b");
                assert_eq!(hits_a.load(Ordering::SeqCst), 1, "Codex A should have been tried first");
                assert_eq!(hits_b.load(Ordering::SeqCst), 1, "Codex B should have served failover");

                // Codex A must now be cooling down in connection_pool.
                let now_ts = crate::state::now();
                let state_a = app.connection_pool.account_state("codex-a").unwrap();
                let cd_a = state_a
                    .lanes
                    .get("gpt-5.4")
                    .and_then(|l| l.cooldown_until)
                    .or(state_a.account_cooldown_until);
                assert!(cd_a.is_some_and(|t| t >= now_ts + 40), "expected >=40s cooldown from Retry-After: 45, got {cd_a:?}");

                // Request 2 with same session goes straight to Codex B (sticky affinity + A cooling), ZERO hits on A.
                let resp2 = proxy_pooled(
                    app.clone(),
                    "gpt-5.4",
                    "/v1/responses",
                    Some(&headers),
                    json!({"model": "gpt-5.4", "input": "follow up", "stream": false}),
                )
                .await;
                assert_eq!(resp2.status(), StatusCode::OK);
                assert_eq!(hits_a.load(Ordering::SeqCst), 1);
                assert_eq!(hits_b.load(Ordering::SeqCst), 2);

                // Targeted test_connection on Codex B verifies egress IP + token + /responses ping.
                let test_b = test_connection(
                    State(app.clone()),
                    Path("codex-b".into()),
                    Bytes::from_static(b"{}"),
                )
                .await;
                assert_eq!(test_b.status(), StatusCode::OK);
                let tb_bytes = axum::body::to_bytes(test_b.into_body(), 8192).await.unwrap();
                let tb_json: Value = serde_json::from_slice(&tb_bytes).unwrap();
                assert_eq!(tb_json["ok"], true);
                assert_eq!(tb_json["status"], "healthy");
                assert_eq!(tb_json["egress_ip"], "203.0.113.20");
                assert_eq!(tb_json["http_status"], 200);
                assert!(tb_json["ttft_ms"].as_u64().is_some());
                assert_eq!(tb_json["token_valid"], true);
                assert!(tb_json["token_expires_at"].as_i64().is_some());

                // Targeted test_connection on Codex A verifies egress IP + 429 rate_limited + cooldown_until.
                let test_a = test_connection(
                    State(app.clone()),
                    Path("codex-a".into()),
                    Bytes::from_static(b"{}"),
                )
                .await;
                assert_eq!(test_a.status(), StatusCode::OK);
                let ta_bytes = axum::body::to_bytes(test_a.into_body(), 8192).await.unwrap();
                let ta_json: Value = serde_json::from_slice(&ta_bytes).unwrap();
                assert_eq!(ta_json["ok"], false);
                assert_eq!(ta_json["status"], "rate_limited");
                assert_eq!(ta_json["egress_ip"], "198.51.100.10");
                assert_eq!(ta_json["http_status"], 429);
                assert!(ta_json["cooldown_until"].as_i64().is_some());

                // Updating Codex B's network_policy via tested_connection preserves OAuth tokens & models.
                let updated = save_connection(
                    &app,
                    Some("codex-b".into()),
                    ConnectionInput {
                        label: "Codex B Renamed".into(),
                        base: String::new(),
                        protocol: Protocol::Responses,
                        key: String::new(),
                        network_policy: Some(AccountNetworkPolicy {
                            mode: EgressMode::DedicatedProxy {
                                proxy_url: format!("http://{proxy_b}"),
                            },
                            strict_egress_lock: true,
                            ip_probe_url: Some("http://probe.fixture.invalid/ip".into()),
                        }),
                        cat_relay_key: None,
                        enabled: Some(true),
                        cat_key_mode: None,
                    },
                )
                .await
                .unwrap();
                assert_eq!(updated.label, "Codex B Renamed");
                assert!(updated.oauth.is_some());
                assert_eq!(updated.models, vec!["gpt-5.4"]);

                handle_a.abort();
                handle_b.abort();
            });
        });
    }

    #[test]
    fn codex_pooled_fails_over_prestream_on_proxy_outage() {
        use std::sync::atomic::Ordering;
        crate::testenv::with_temp_data_dir("codex-pool-proxy-outage", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let dead_addr = dead_listener.local_addr().unwrap();
                drop(dead_listener);

                let sse_ok = "data:{\"type\":\"response.completed\",\"response\":{\"id\":\"resp_healthy\",\"status\":\"completed\",\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"ok\"}]}]}}\n\n";
                let (healthy_proxy, healthy_hits, healthy_handle) = spawn_codex_egress_proxy(
                    "203.0.113.55",
                    "200 OK",
                    None,
                    sse_ok,
                    "text/event-stream",
                )
                .await;

                let app = App::open_for_mode(true).await.unwrap();
                let make_codex = |id: &str, proxy_addr: std::net::SocketAddr| {
                    let (key, cred) = codex::Credential::from_tokens(
                        &json!({"access_token": format!("tok-{id}"), "refresh_token": format!("ref-{id}"), "expires_in": 3600}),
                        None,
                    )
                    .unwrap();
                    Connection {
                        id: id.into(),
                        label: id.into(),
                        base: "http://codex.fixture.invalid/backend-api/codex/".into(),
                        protocol: Protocol::Responses,
                        models: vec!["gpt-5.4".into()],
                        key,
                        oauth: Some(cred),
                        antigravity: None,
                        claude_oauth: None,
                        network_policy: AccountNetworkPolicy {
                            mode: EgressMode::DedicatedProxy {
                                proxy_url: format!("http://{proxy_addr}"),
                            },
                            strict_egress_lock: true,
                            ip_probe_url: None,
                        },
                        enabled: true,
                        private_bridge_enabled: false,
                        cat_models: vec![],
                        cat_key_mode: CatKeyMode::Global,
                    }
                };

                persist(&[
                    make_codex("codex-1-dead", dead_addr),
                    make_codex("codex-2-ok", healthy_proxy),
                ])
                .unwrap();

                let resp = proxy_pooled(
                    app.clone(),
                    "gpt-5.4",
                    "/v1/responses",
                    None,
                    json!({"model": "gpt-5.4", "input": "ping", "stream": false}),
                )
                .await;
                assert_eq!(resp.status(), StatusCode::OK);
                let body = axum::body::to_bytes(resp.into_body(), 8192).await.unwrap();
                let payload: Value = serde_json::from_slice(&body).unwrap();
                assert_eq!(payload["id"], "resp_healthy");
                assert_eq!(healthy_hits.load(Ordering::SeqCst), 1);

                healthy_handle.abort();
            });
        });
    }

    #[test]
    fn codex_forward_falls_back_to_http_when_ws_rejected_426() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        crate::testenv::with_temp_data_dir("codex-ws-http-fallback", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let ws_rejects = Arc::new(AtomicUsize::new(0));
                let http_hits = Arc::new(AtomicUsize::new(0));
                let ws_rejects_srv = Arc::clone(&ws_rejects);
                let http_hits_srv = Arc::clone(&http_hits);

                let sse_reply = "data:{\"type\":\"response.completed\",\"response\":{\"id\":\"resp_http_fallback\",\"status\":\"completed\",\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"fallback ok\"}]}],\"usage\":{\"input_tokens\":5,\"output_tokens\":3}}}\n\n";
                let router = Router::new().route(
                    "/backend-api/codex/responses",
                    axum::routing::get({
                        let ws_rejects_srv = ws_rejects_srv.clone();
                        move || {
                            let ws_rejects_srv = ws_rejects_srv.clone();
                            async move {
                                ws_rejects_srv.fetch_add(1, Ordering::SeqCst);
                                StatusCode::UPGRADE_REQUIRED
                            }
                        }
                    })
                    .post({
                        let http_hits_srv = http_hits_srv.clone();
                        move || {
                            let http_hits_srv = http_hits_srv.clone();
                            async move {
                                http_hits_srv.fetch_add(1, Ordering::SeqCst);
                                (
                                    [(header::CONTENT_TYPE, "text/event-stream")],
                                    sse_reply,
                                )
                            }
                        }
                    }),
                );
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let addr = listener.local_addr().unwrap();
                let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

                let app = App::open_for_mode(false).await.unwrap();
                let (key, cred) = codex::Credential::from_tokens(
                    &json!({"access_token": "tok-fb", "refresh_token": "ref-fb", "expires_in": 3600}),
                    None,
                )
                .unwrap();
                let conn = Connection {
                    id: "codex-fb".into(),
                    label: "Codex Fallback".into(),
                    base: format!("http://{addr}/backend-api/codex/"),
                    protocol: Protocol::Responses,
                    models: vec!["gpt-5.4".into()],
                    key,
                    oauth: Some(cred),
                    antigravity: None,
                    claude_oauth: None,
                    network_policy: AccountNetworkPolicy {
                        mode: EgressMode::Direct,
                        strict_egress_lock: true,
                        ip_probe_url: None,
                    },
                    enabled: true,
                    private_bridge_enabled: false,
                    cat_models: vec![],
                    cat_key_mode: CatKeyMode::Global,
                };
                persist(&[conn.clone()]).unwrap();

                let resp = forward(
                    app.clone(),
                    conn,
                    "gpt-5.4".into(),
                    "responses",
                    None,
                    json!({"model": "gpt-5.4", "input": "hi", "stream": false}),
                    None,
                )
                .await;
                assert_eq!(resp.status(), StatusCode::OK);
                let bytes = axum::body::to_bytes(resp.into_body(), 8192).await.unwrap();
                let parsed: Value = serde_json::from_slice(&bytes).unwrap();
                assert_eq!(parsed["id"], "resp_http_fallback");
                assert_eq!(ws_rejects.load(Ordering::SeqCst), 1, "should have attempted WS upgrade first");
                assert_eq!(http_hits.load(Ordering::SeqCst), 1, "should have fallen back cleanly to HTTP POST");

                server.abort();
            });
        });
    }

    #[test]
    fn codex_quota_guard_enforces_market_watermark_auto_resumes_and_never_blocks_local() {
        crate::testenv::with_temp_data_dir("codex-quota-guard", || {
            crate::testenv::with_oauth_market_env(Some("1"), || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let make_codex = |id: &str, label: &str| {
                    let (key, cred) = codex::Credential::from_tokens(
                        &json!({
                            "access_token": format!("tok-{id}"),
                            "refresh_token": format!("ref-{id}"),
                            "expires_in": 3600
                        }),
                        None,
                    )
                    .unwrap();
                    Connection {
                        id: id.into(),
                        label: label.into(),
                        base: "https://chatgpt.com/backend-api/codex/".into(),
                        protocol: Protocol::Responses,
                        models: vec!["gpt-5.4".into()],
                        key,
                        oauth: Some(cred),
                        antigravity: None,
                        claude_oauth: None,
                        network_policy: Default::default(),
                        enabled: true,
                        private_bridge_enabled: false,
                        cat_models: vec![],
                        cat_key_mode: CatKeyMode::Global,
                    }
                };
                let conn_a = make_codex("codex-a", "Codex A");
                let model_id = conn_a.model_id(0);
                persist(&[conn_a.clone()]).unwrap();

                {
                    let mut cfg = app.config.write().await;
                    cfg.paused = false;
                    cfg.quota_guard = crate::config::QuotaGuardConfig {
                        enabled: true,
                        max_5h_used_percent: 70,
                        max_7d_used_percent: 85,
                        monthly_subscription_usd: 20.0,
                        daily_max_tokens: 0,
                    };
                    cfg.offers.push(crate::config::Offer {
                        model: "gpt-5.4".into(),
                        provider: "codex".into(),
                        upstream_model: model_id.clone(),
                        input_price_per_m: "1.80".into(),
                        output_price_per_m: "10.50".into(),
                        enabled: true,
                        wire: "responses".into(),
                        use_platform_bid: false,
                        source_kind: "oauth_codex".into(),
                    });
                }

                let guard = app.config.read().await.quota_guard.clone();
                let now_ts = crate::state::now();

                // Below watermark (42% < 70%): sellable on market.
                app.connection_pool.update_codex_quota(
                    "codex-a",
                    crate::connection_pool::CodexQuotaSnapshot {
                        primary_used_percent: Some(42.0),
                        primary_reset_at: Some(now_ts + 3600),
                        secondary_used_percent: Some(18.0),
                        secondary_reset_at: Some(now_ts + 86_400),
                        observed_at: now_ts,
                    },
                );
                assert!(!app.connection_pool.is_market_quota_reserved("codex-a", &guard, now_ts));
                assert_eq!(app.available_models().await, vec!["gpt-5.4"]);
                assert!(select_pool_connection(&app, conn_a.clone(), "gpt-5.4", &guard, None).is_ok());

                // At/above watermark (72% >= 70%): hidden from market `available_models` and
                // rejected with `LaneUnusable` for market dispatch, while local catalog stays open!
                app.connection_pool.update_codex_quota(
                    "codex-a",
                    crate::connection_pool::CodexQuotaSnapshot {
                        primary_used_percent: Some(72.0),
                        primary_reset_at: Some(now_ts + 3600),
                        secondary_used_percent: Some(18.0),
                        secondary_reset_at: Some(now_ts + 86_400),
                        observed_at: now_ts,
                    },
                );
                assert!(app.connection_pool.is_market_quota_reserved("codex-a", &guard, now_ts));
                assert!(
                    app.available_models().await.is_empty(),
                    "reserved Codex account must be withheld from market heartbeat"
                );
                let market_err = select_pool_connection(&app, conn_a.clone(), "gpt-5.4", &guard, None)
                    .err()
                    .expect("market sale must be refused when all Codex accounts are reserved");
                assert!(
                    market_err.downcast_ref::<LaneUnusable>().is_some(),
                    "watermark refusal must surface as LaneUnusable"
                );
                let (local_models, _) = app.local_catalog().await;
                assert!(
                    local_models.contains(&"gpt-5.4".to_string()),
                    "local personal calls must NEVER be blocked by market quota watermark"
                );

                // Adding a healthy sibling Codex account below watermark lets market sales fail over to it.
                let conn_b = make_codex("codex-b", "Codex B");
                persist(&[conn_a.clone(), conn_b.clone()]).unwrap();
                app.connection_pool.update_codex_quota(
                    "codex-b",
                    crate::connection_pool::CodexQuotaSnapshot {
                        primary_used_percent: Some(25.0),
                        primary_reset_at: Some(now_ts + 3600),
                        secondary_used_percent: Some(10.0),
                        secondary_reset_at: Some(now_ts + 86_400),
                        observed_at: now_ts,
                    },
                );
                assert_eq!(app.available_models().await, vec!["gpt-5.4"]);
                let (picked, _lease) =
                    select_pool_connection(&app, conn_a.clone(), "gpt-5.4", &guard, None)
                        .expect("should route market order to healthy non-reserved sibling");
                assert_eq!(picked.id, "codex-b");

                // Back to single account: once `now >= primary_reset_at`, account auto-resumes selling.
                persist(&[conn_a.clone()]).unwrap();
                app.connection_pool.update_codex_quota(
                    "codex-a",
                    crate::connection_pool::CodexQuotaSnapshot {
                        primary_used_percent: Some(72.0),
                        primary_reset_at: Some(now_ts - 5),
                        secondary_used_percent: Some(18.0),
                        secondary_reset_at: Some(now_ts + 86_400),
                        observed_at: now_ts - 60,
                    },
                );
                assert!(
                    !app.connection_pool.is_market_quota_reserved("codex-a", &guard, now_ts),
                    "expired 5h window must reset to 0% and resume selling automatically"
                );
                assert_eq!(app.available_models().await, vec!["gpt-5.4"]);
                let (resumed, _lease2) =
                    select_pool_connection(&app, conn_a, "gpt-5.4", &guard, None)
                        .expect("resumed account must accept market sales");
                assert_eq!(resumed.id, "codex-a");
            });
            });
        });
    }

    #[test]
    fn codex_market_affinity_pins_same_account_distributes_different_keys_and_fails_over() {
        crate::testenv::with_temp_data_dir("codex-market-affinity", || {
            crate::testenv::with_oauth_market_env(Some("1"), || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let make_codex = |id: &str, label: &str| {
                    let (key, cred) = codex::Credential::from_tokens(
                        &json!({
                            "access_token": format!("tok-{id}"),
                            "refresh_token": format!("ref-{id}"),
                            "expires_in": 3600
                        }),
                        None,
                    )
                    .unwrap();
                    Connection {
                        id: id.into(),
                        label: label.into(),
                        base: "https://chatgpt.com/backend-api/codex/".into(),
                        protocol: Protocol::Responses,
                        models: vec!["gpt-5.4".into()],
                        key,
                        oauth: Some(cred),
                        antigravity: None,
                        claude_oauth: None,
                        network_policy: Default::default(),
                        enabled: true,
                        private_bridge_enabled: false,
                        cat_models: vec![],
                        cat_key_mode: CatKeyMode::Global,
                    }
                };
                let conn_a = make_codex("codex-a", "Codex A");
                let conn_b = make_codex("codex-b", "Codex B");
                persist(&[conn_a.clone(), conn_b.clone()]).unwrap();
                let guard = crate::config::QuotaGuardConfig::default();

                // 1. Two consecutive market jobs with the same affinity_key hit the exact same account.
                let (c1, lease1) =
                    select_pool_connection(&app, conn_a.clone(), "gpt-5.4", &guard, Some("conv-1"))
                        .expect("first affinity lease");
                assert_eq!(c1.id, "codex-a");
                let mut l1 = lease1.unwrap();
                app.connection_pool.record_success_with_ttl(
                    &mut l1,
                    Some("market:conv-1"),
                    crate::connection_pool::MARKET_STICKY_TTL_SECS,
                    crate::state::now(),
                );

                let (c2, lease2) =
                    select_pool_connection(&app, conn_a.clone(), "gpt-5.4", &guard, Some("conv-1"))
                        .expect("second affinity lease");
                assert_eq!(c2.id, "codex-a", "same affinity_key must deterministically reuse codex-a");
                let mut l2 = lease2.unwrap();
                app.connection_pool.record_success_with_ttl(
                    &mut l2,
                    Some("market:conv-1"),
                    crate::connection_pool::MARKET_STICKY_TTL_SECS,
                    crate::state::now(),
                );

                // 2. A different affinity_key distributes across the pool via LRU (codex-b).
                let (c_other, lease_other) =
                    select_pool_connection(&app, conn_a.clone(), "gpt-5.4", &guard, Some("conv-2"))
                        .expect("different affinity key distributes");
                assert_eq!(c_other.id, "codex-b", "different affinity_key should pick LRU sibling codex-b");
                drop(lease_other);

                // 3. When codex-a hits 429 cooldown, conv-1 cleanly fails over to codex-b and rebinds.
                let (c3, lease3) =
                    select_pool_connection(&app, conn_a.clone(), "gpt-5.4", &guard, Some("conv-1"))
                        .expect("third lease before 429");
                assert_eq!(c3.id, "codex-a");
                let mut l3 = lease3.unwrap();
                let now_ts = crate::state::now();
                app.connection_pool.record_error(
                    &mut l3,
                    asale_client_core::pool::UpstreamErrorKind::RateLimited {
                        reset_at: Some(now_ts + 600),
                    },
                    "429 rate limited",
                    false,
                    now_ts,
                );

                let (c4, lease4) =
                    select_pool_connection(&app, conn_a.clone(), "gpt-5.4", &guard, Some("conv-1"))
                        .expect("failover to codex-b after 429");
                assert_eq!(c4.id, "codex-b");
                let mut l4 = lease4.unwrap();
                app.connection_pool.record_success_with_ttl(
                    &mut l4,
                    Some("market:conv-1"),
                    crate::connection_pool::MARKET_STICKY_TTL_SECS,
                    now_ts + 1,
                );

                // 4. Now put codex-b above quota watermark while clearing codex-a's cooldown via watermark test:
                //    conv-1 fails over cleanly when its pinned account reaches reserve watermark.
                let conn_c = make_codex("codex-c", "Codex C");
                persist(&[conn_a.clone(), conn_b.clone(), conn_c.clone()]).unwrap();
                app.connection_pool.update_codex_quota(
                    "codex-b",
                    crate::connection_pool::CodexQuotaSnapshot {
                        primary_used_percent: Some(75.0),
                        primary_reset_at: Some(now_ts + 3600),
                        secondary_used_percent: Some(20.0),
                        secondary_reset_at: Some(now_ts + 86_400),
                        observed_at: now_ts,
                    },
                );
                let (c5, lease5) =
                    select_pool_connection(&app, conn_a.clone(), "gpt-5.4", &guard, Some("conv-1"))
                        .expect("failover to codex-c when codex-b hits reserve watermark");
                assert_eq!(c5.id, "codex-c");
                drop(lease5);

                // Next turn for conv-1 stays pinned to codex-c.
                let (c6, lease6) =
                    select_pool_connection(&app, conn_a, "gpt-5.4", &guard, Some("conv-1"))
                        .expect("conv-1 now sticky on codex-c");
                assert_eq!(c6.id, "codex-c");
                drop(lease6);
            });
            });
        });
    }

    #[test]
    fn save_connection_does_not_mutate_cat_platform_key_on_same_settings_conflict() {
        crate::testenv::with_temp_data_dir("save-conn-cat-key-conflict", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let (hit_tx, hit_rx) = tokio::sync::oneshot::channel::<()>();
                let (release_tx, release_rx) = tokio::sync::oneshot::channel::<()>();
                let hit_tx = Arc::new(tokio::sync::Mutex::new(Some(hit_tx)));
                let release_rx = Arc::new(tokio::sync::Mutex::new(Some(release_rx)));

                let router = Router::new().route(
                    "/market/api/buyer/models",
                    get(move || {
                        let hit_tx = Arc::clone(&hit_tx);
                        let release_rx = Arc::clone(&release_rx);
                        async move {
                            if let Some(tx) = hit_tx.lock().await.take() {
                                let _ = tx.send(());
                            }
                            if let Some(rx) = release_rx.lock().await.take() {
                                let _ = rx.await;
                            }
                            Json(json!({
                                "currency": "USD",
                                "market_paid": [{"id": "gpt-5.4", "canonical_model": "gpt-5.4", "wires": ["responses"]}]
                            }))
                        }
                    }),
                );
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let origin = format!("http://{}", listener.local_addr().unwrap());
                let srv = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

                let app = App::open_for_mode(false).await.unwrap();
                let conn_id = "cat-conflict-1".to_owned();
                keychain::set(&cat_platform_key_ref(&conn_id), "sk-original-cat-key").unwrap();
                persist(&[Connection {
                    id: conn_id.clone(),
                    label: "CAT Initial".into(),
                    base: origin.clone(),
                    protocol: Protocol::CatPlatform,
                    models: vec!["gpt-5.4".into()],
                    key: String::new(),
                    oauth: None,
                    antigravity: None,
                    claude_oauth: None,
                    network_policy: AccountNetworkPolicy {
                        mode: EgressMode::Direct,
                        strict_egress_lock: false,
                        ip_probe_url: None,
                    },
                    enabled: true,
                    private_bridge_enabled: false,
                    cat_models: vec![],
                    cat_key_mode: CatKeyMode::Override,
                }])
                .unwrap();

                // Launch save_connection trying to overwrite cat_platform_key with a new secret
                let app_clone = Arc::clone(&app);
                let cid = conn_id.clone();
                let orig_url = origin.clone();
                let save_handle = tokio::spawn(async move {
                    save_connection(
                        &app_clone,
                        Some(cid),
                        ConnectionInput {
                            label: "CAT Edited".into(),
                            base: orig_url,
                            protocol: Protocol::CatPlatform,
                            key: "sk-new-should-not-stick".into(),
                            network_policy: None,
                            cat_relay_key: None,
                            enabled: Some(true),
                            cat_key_mode: Some(CatKeyMode::Override),
                        },
                    )
                    .await
                });

                // Wait until tested_connection is mid-flight, then concurrently mutate label on disk!
                let _ = hit_rx.await;
                {
                    let mut list = saved().unwrap();
                    list[0].label = "CAT Concurrently Renamed".into();
                    persist(&list).unwrap();
                }
                let _ = release_tx.send(());

                let err = save_handle
                    .await
                    .unwrap()
                    .err()
                    .expect("concurrent edit must fail same_settings check");
                assert!(err.to_string().contains("来源配置已更改"), "got: {err}");
                assert_eq!(
                    keychain::get(&cat_platform_key_ref(&conn_id)).unwrap().as_deref(),
                    Some("sk-original-cat-key"),
                    "failed same_settings save_connection must NOT mutate or delete cat_platform_key"
                );
                srv.abort();
            });
        });
    }

    #[test]
    fn parse_buyer_models_payload_preserves_market_paid_online_status() {
        let payload = json!({
            "currency": "USD",
            "market_paid": [
                {
                    "id": "gpt-5.4",
                    "canonical_model": "gpt-5.4",
                    "lane": "market_paid",
                    "wires": ["responses"],
                    "online": true,
                    "input_price_per_m": 2.5,
                    "output_price_per_m": 10.0
                },
                {
                    "id": "claude-sonnet-4",
                    "canonical_model": "claude-sonnet-4",
                    "lane": "market_paid",
                    "wires": ["messages"],
                    "online": false,
                    "input_price_per_m": 3.0,
                    "output_price_per_m": 15.0
                }
            ]
        });
        let raw = serde_json::to_vec(&payload).unwrap();
        let parsed = parse_buyer_models_payload(&raw).unwrap();
        assert_eq!(parsed.len(), 2);

        let online_item = parsed
            .iter()
            .find(|m| m.model == "gpt-5.4")
            .expect("gpt-5.4 parsed");
        assert_eq!(online_item.source, CatModelSource::MarketPaid);
        assert!(online_item.online);
        assert!(online_item.available);

        let offline_item = parsed
            .iter()
            .find(|m| m.model == "claude-sonnet-4")
            .expect("claude-sonnet-4 parsed");
        assert_eq!(offline_item.source, CatModelSource::MarketPaid);
        assert!(!offline_item.online, "market_paid with online:false must propagate online == false");
        assert!(!offline_item.available, "market_paid with online:false must propagate available == false");

        // Verify view serialization preserves exact online/available flags onto API JSON models.
        let conn = Connection {
            id: "cat-online-test".into(),
            label: "CAT 平台".into(),
            base: "https://token.opendot.pro".into(),
            protocol: Protocol::CatPlatform,
            models: parsed.iter().map(|m| m.model.clone()).collect(),
            key: String::new(),
            oauth: None,
            antigravity: None,
            claude_oauth: None,
            network_policy: AccountNetworkPolicy {
                mode: EgressMode::Direct,
                strict_egress_lock: false,
                ip_probe_url: None,
            },
            enabled: true,
            private_bridge_enabled: false,
            cat_models: parsed,
            cat_key_mode: CatKeyMode::Global,
        };
        let view = conn.view_with_pool(None, 1_700_000_000);
        let view_models = view["models"].as_array().expect("view models array");
        let view_online = view_models.iter().find(|m| m["name"] == "gpt-5.4").unwrap();
        let view_offline = view_models.iter().find(|m| m["name"] == "claude-sonnet-4").unwrap();
        assert_eq!(view_online["online"], json!(true));
        assert_eq!(view_online["available"], json!(true));
        assert_eq!(view_offline["online"], json!(false));
        assert_eq!(view_offline["available"], json!(false));
    }

    #[test]
    fn official_catalog_filtering_applies_only_to_official_cloud_apis_and_emits_release_dates() {
        let pricing_bytes = serde_json::to_vec(&json!({
            "currency": "USD",
            "models": [
                {
                    "model": "gemini-4-neon",
                    "release_date": "2026-11-18",
                    "official": {
                        "provider": "google",
                        "input_micros_per_m": 3000000,
                        "output_micros_per_m": 15000000,
                        "release_date": "2026-11-18"
                    }
                },
                {
                    "model": "gemini-3.1-pro-preview",
                    "release_date": "2026-02-19",
                    "official": {
                        "provider": "google",
                        "input_micros_per_m": 2000000,
                        "output_micros_per_m": 12000000,
                        "release_date": "2026-02-19"
                    }
                },
                {
                    "model": "gpt-6.2-astra",
                    "release_date": "2026-11-17",
                    "official": {
                        "provider": "openai",
                        "input_micros_per_m": 2500000,
                        "output_micros_per_m": 10000000,
                        "release_date": "2026-11-17"
                    }
                }
            ]
        }))
        .unwrap();
        let catalog = crate::pricing::Catalog::parse_cat_pricing(&pricing_bytes).unwrap();

        let make_conn = |id: &str, base: &str, protocol: Protocol, models: Vec<&str>| Connection {
            id: id.into(),
            label: id.into(),
            base: base.into(),
            protocol,
            models: models.into_iter().map(str::to_owned).collect(),
            key: "sk-test".into(),
            oauth: None,
            antigravity: None,
            claude_oauth: None,
            network_policy: AccountNetworkPolicy {
                mode: EgressMode::Direct,
                strict_egress_lock: false,
                ip_probe_url: None,
            },
            enabled: true,
            private_bridge_enabled: false,
            cat_models: vec![],
            cat_key_mode: CatKeyMode::Global,
        };

        // 1. Official Gemini API connection filters out non-text noise & sorts newest release_date first
        let official_gemini = make_conn(
            "gem-official",
            "https://generativelanguage.googleapis.com",
            Protocol::GeminiApiKey,
            vec![
                "gemini-3.1-pro-preview",
                "lyria-3-clip-preview",
                "gemini-3.1-flash-image",
                "gemini-4-neon",
            ],
        );
        assert_eq!(official_gemini.official_catalog_provider(), Some("google"));
        let expected_neon_id = official_gemini.model_id(3);
        let gem_view = official_gemini.view_with_context_origin_and_aliases(
            None,
            None,
            None,
            None,
            None,
            Some(&catalog),
            1_700_000_000,
        );
        let gem_models = gem_view["models"].as_array().unwrap();
        let gem_names: Vec<&str> = gem_models
            .iter()
            .filter_map(|m| m["name"].as_str())
            .collect();
        assert_eq!(gem_names, vec!["gemini-4-neon", "gemini-3.1-pro-preview"]);
        assert_eq!(gem_models[0]["id"], json!(expected_neon_id));
        assert_eq!(gem_models[0]["release_date"], json!("2026-11-18"));
        assert_eq!(gem_models[1]["release_date"], json!("2026-02-19"));

        // 2. Local Ollama and custom third-party endpoints are NEVER filtered
        let ollama = make_conn(
            "ollama-local",
            "http://127.0.0.1:11434",
            Protocol::Ollama,
            vec!["qwen3:32b", "deepseek-r1:14b"],
        );
        assert_eq!(ollama.official_catalog_provider(), None);
        let ollama_view = ollama.view_with_context_origin_and_aliases(
            None,
            None,
            None,
            None,
            None,
            Some(&catalog),
            1_700_000_000,
        );
        let ollama_names: Vec<&str> = ollama_view["models"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|m| m["name"].as_str())
            .collect();
        assert_eq!(ollama_names, vec!["qwen3:32b", "deepseek-r1:14b"]);

        let custom_compat = make_conn(
            "custom-vllm",
            "https://llm.internal.example.com/v1",
            Protocol::ChatCompletions,
            vec!["internal-finetune-v3", "gpt-6.2-astra"],
        );
        assert_eq!(custom_compat.official_catalog_provider(), None);
        let custom_view = custom_compat.view_with_context_origin_and_aliases(
            None,
            None,
            None,
            None,
            None,
            Some(&catalog),
            1_700_000_000,
        );
        let custom_names: Vec<&str> = custom_view["models"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|m| m["name"].as_str())
            .collect();
        assert_eq!(custom_names, vec!["internal-finetune-v3", "gpt-6.2-astra"]);

        // 3. Official OpenAI & Anthropic API endpoints resolve to openai / anthropic
        let official_openai = make_conn(
            "openai-official",
            "https://api.openai.com/v1",
            Protocol::Responses,
            vec!["gpt-6.2-astra", "whisper-1"],
        );
        assert_eq!(official_openai.official_catalog_provider(), Some("openai"));

        let official_anthropic = make_conn(
            "anthropic-official",
            "https://api.anthropic.com/v1",
            Protocol::Messages,
            vec!["claude-fable-5-2"],
        );
        assert_eq!(
            official_anthropic.official_catalog_provider(),
            Some("anthropic")
        );
    }

    #[test]
    fn gemini_probe_model_uses_curated_ssot_model_and_parses_google_400_safely() {
        let pricing_bytes = serde_json::to_vec(&json!({
            "currency": "USD",
            "models": [
                {
                    "model": "gemini-4-neon",
                    "release_date": "2026-11-18",
                    "official": {
                        "provider": "google",
                        "input_micros_per_m": 3000000,
                        "output_micros_per_m": 15000000,
                        "release_date": "2026-11-18"
                    }
                },
                {
                    "model": "gemini-2.5-flash",
                    "release_date": "2025-06-17",
                    "official": {
                        "provider": "google",
                        "input_micros_per_m": 300000,
                        "output_micros_per_m": 1200000,
                        "release_date": "2025-06-17"
                    }
                }
            ]
        }))
        .unwrap();
        let catalog = crate::pricing::Catalog::parse_cat_pricing(&pricing_bytes).unwrap();

        let conn = Connection {
            id: "gem-legacy".into(),
            label: "Gemini 官方 API".into(),
            base: "https://generativelanguage.googleapis.com".into(),
            protocol: Protocol::GeminiApiKey,
            models: vec![
                "antigravity-preview-05-2026".into(),
                "lyria-3-clip-preview".into(),
                "gemini-2.5-flash".into(),
                "gemini-4-neon".into(),
            ],
            key: "AIzaSySecretTestKey123".into(),
            oauth: None,
            antigravity: None,
            claude_oauth: None,
            network_policy: AccountNetworkPolicy::default(),
            enabled: true,
            private_bridge_enabled: false,
            cat_models: vec![],
            cat_key_mode: CatKeyMode::Global,
        };

        // Must skip stale antigravity-preview-05-2026 and pick newest curated chat model
        assert_eq!(
            pick_probe_model(&conn, None, Some(&catalog)).as_deref(),
            Some("gemini-4-neon")
        );
        // Explicit override still takes precedence
        assert_eq!(
            pick_probe_model(&conn, Some("models/gemini-2.5-flash"), Some(&catalog)).as_deref(),
            Some("gemini-2.5-flash")
        );

        // Safe bounded Google HTTP 400 parsing & API key redaction
        let invalid_key_body = br#"{"error":{"code":400,"message":"API key not valid.","details":[{"reason":"API_KEY_INVALID"}]}}"#;
        let parsed_invalid =
            gemini::format_gemini_probe_error(StatusCode::BAD_REQUEST, invalid_key_body, &conn.key);
        assert!(parsed_invalid.is_invalid_key);
        assert!(parsed_invalid.message.contains("Gemini API Key 无效"));

        let region_body = br#"{"error":{"code":400,"message":"User location is not supported for the API use."}}"#;
        let parsed_region =
            gemini::format_gemini_probe_error(StatusCode::BAD_REQUEST, region_body, &conn.key);
        assert!(!parsed_region.is_invalid_key);
        assert!(parsed_region.message.contains("地域限制"));

        let detail_body = format!(
            r#"{{"error":{{"code":400,"message":"Model antigravity-preview-05-2026 not supported for key {}"}}}}"#,
            conn.key
        );
        let parsed_detail = gemini::format_gemini_probe_error(
            StatusCode::BAD_REQUEST,
            detail_body.as_bytes(),
            &conn.key,
        );
        assert!(!parsed_detail.is_invalid_key);
        assert!(parsed_detail.message.starts_with("Gemini API 返回 HTTP 400："));
        assert!(!parsed_detail.message.contains(&conn.key));
        assert!(parsed_detail.message.contains("[REDACTED]"));
    }

    #[test]
    fn connection_view_exposes_antigravity_quota_info_and_claude_oauth_quota_snapshot() {
        let now = 1_797_080_000i64;
        let pool = crate::connection_pool::ConnectionPool::new();

        let mut agy_resets = std::collections::BTreeMap::new();
        agy_resets.insert("claude-sonnet-4-5".to_owned(), now + 7_200);
        let mut agy_fractions = std::collections::BTreeMap::new();
        agy_fractions.insert("claude-sonnet-4-5".to_owned(), 0.8);
        agy_fractions.insert("gemini-2.5-pro".to_owned(), 1.0);

        let agy_conn = Connection {
            id: "agy-quota-view".into(),
            label: "测试".into(),
            base: asale_client_core::antigravity::INFERENCE.into(),
            protocol: Protocol::Antigravity,
            models: vec!["claude-sonnet-4-5".into(), "gemini-2.5-pro".into()],
            key: "tok".into(),
            oauth: None,
            antigravity: Some(antigravity::Credential {
                refresh_token: "rt".into(),
                expires_at: now + 3_600,
                email: Some("tester@example.com".into()),
                project: Some("managed-proj".into()),
                project_resolved_at: Some(now - 60),
                models_cached_at: Some(now - 60),
                quota_snapshot: Some(antigravity::QuotaSnapshot {
                    updated_at: now - 60,
                    tier: Some("g1-ultra-tier".into()),
                    model_resets: agy_resets,
                    remaining_fraction: agy_fractions,
                }),
            }),
            claude_oauth: None,
            network_policy: Default::default(),
            enabled: true,
            private_bridge_enabled: false,
            cat_models: vec![],
            cat_key_mode: CatKeyMode::Global,
        };

        let agy_view = agy_conn.view_with_context_origin_and_aliases(
            Some(&pool),
            None,
            None,
            None,
            None,
            None,
            now,
        );
        assert_eq!(agy_view["antigravity_meta"]["tier"], "g1-ultra-tier");
        assert_eq!(agy_view["antigravity_meta"]["quota_updated_at"], now - 60);
        assert_eq!(
            agy_view["antigravity_meta"]["remaining_fraction"]["claude-sonnet-4-5"],
            0.8
        );
        assert_eq!(
            agy_view["antigravity_meta"]["remaining_fraction"]["gemini-2.5-pro"],
            1.0
        );
        assert_eq!(
            agy_view["antigravity_meta"]["model_resets"]["claude-sonnet-4-5"],
            now + 7_200
        );

        let claude_conn = Connection {
            id: "claude-quota-view".into(),
            label: "Claude Max".into(),
            base: "https://api.anthropic.com/v1/".into(),
            protocol: Protocol::Messages,
            models: vec!["claude-opus-4-6".into()],
            key: "sk-ant-oat01-test".into(),
            oauth: None,
            antigravity: None,
            claude_oauth: Some(claude::Credential {
                refresh_token: "rt-claude".into(),
                expires_at: now + 3_600,
                email: Some("max@example.com".into()),
                account_id: None,
                org_id: None,
                session_id: "sess-1".into(),
            }),
            network_policy: Default::default(),
            enabled: true,
            private_bridge_enabled: false,
            cat_models: vec![],
            cat_key_mode: CatKeyMode::Global,
        };
        pool.update_claude_quota(
            &claude_conn.id,
            crate::connection_pool::CodexQuotaSnapshot {
                primary_used_percent: Some(88.0),
                primary_reset_at: Some(now + 2_700),
                secondary_used_percent: Some(15.0),
                secondary_reset_at: Some(now + 259_200),
                observed_at: now - 15,
            },
        );
        let claude_view = claude_conn.view_with_context_origin_and_aliases(
            Some(&pool),
            None,
            None,
            None,
            None,
            None,
            now,
        );
        assert_eq!(claude_view["quota_snapshot"]["primary_used_percent"], 88.0);
        assert_eq!(claude_view["quota_snapshot"]["primary_reset_at"], now + 2_700);
        assert_eq!(claude_view["quota_snapshot"]["secondary_used_percent"], 15.0);
        assert_eq!(
            claude_view["quota_snapshot"]["secondary_reset_at"],
            now + 259_200
        );
    }

    #[test]
    fn fetch_cat_platform_remote_summary_retries_transient_503_and_skips_401() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            // Case 1: transient 503 on /market/api/balance followed by 200 succeeds cleanly.
            let balance_hits = Arc::new(AtomicUsize::new(0));
            let models_hits = Arc::new(AtomicUsize::new(0));
            let router_503 = Router::new()
                .route(
                    "/market/api/balance",
                    get({
                        let hits = Arc::clone(&balance_hits);
                        move || {
                            let hits = Arc::clone(&hits);
                            async move {
                                let attempt = hits.fetch_add(1, Ordering::SeqCst);
                                if attempt == 0 {
                                    (
                                        StatusCode::SERVICE_UNAVAILABLE,
                                        Json(json!({ "error": "temporary overload" })),
                                    )
                                } else {
                                    (
                                        StatusCode::OK,
                                        Json(json!({
                                            "balance_usd": 4.6,
                                            "remaining_usd": 4.6,
                                            "used_usd": 1.4,
                                            "total_recharged_usd": 6.0,
                                            "currency": "USD",
                                            "display_name": "creek"
                                        })),
                                    )
                                }
                            }
                        }
                    }),
                )
                .route(
                    "/market/api/buyer/models",
                    get({
                        let hits = Arc::clone(&models_hits);
                        move || {
                            let hits = Arc::clone(&hits);
                            async move {
                                hits.fetch_add(1, Ordering::SeqCst);
                                (
                                    StatusCode::OK,
                                    Json(json!({
                                        "currency": "USD",
                                        "allow_paid_fallback": true,
                                        "self_free": [{"id": "my/gpt-5.4", "canonical_model": "gpt-5.4", "wires": ["responses"]}],
                                        "market_paid": [{"id": "claude-sonnet-4-6", "canonical_model": "claude-sonnet-4-6", "wires": ["messages"]}]
                                    })),
                                )
                            }
                        }
                    }),
                );
            let listener_503 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin_503 = format!("http://{}", listener_503.local_addr().unwrap());
            let srv_503 = tokio::spawn(async move {
                axum::serve(listener_503, router_503).await.unwrap();
            });

            let summary = fetch_cat_platform_remote_summary(&origin_503, "sk-cat-test")
                .await
                .expect("summary should succeed after transient 503 retry");
            assert_eq!(balance_hits.load(Ordering::SeqCst), 2);
            assert_eq!(models_hits.load(Ordering::SeqCst), 1);
            assert!(summary.balance_ok);
            assert!(!summary.balance_auth_failed);
            assert_eq!(summary.error, None);
            assert_eq!(summary.balance_usd, Some(4.6));
            assert_eq!(summary.display_name.as_deref(), Some("creek"));
            assert!(summary.preferences_ok);
            assert_eq!(summary.self_free_count, 1);
            assert_eq!(summary.market_paid_count, 1);
            srv_503.abort();

            // Case 2: 401 Unauthorized on /market/api/balance must NOT retry.
            let unauth_hits = Arc::new(AtomicUsize::new(0));
            let router_401 = Router::new()
                .route(
                    "/market/api/balance",
                    get({
                        let hits = Arc::clone(&unauth_hits);
                        move || {
                            let hits = Arc::clone(&hits);
                            async move {
                                hits.fetch_add(1, Ordering::SeqCst);
                                (
                                    StatusCode::UNAUTHORIZED,
                                    Json(json!({ "error": "invalid api key" })),
                                )
                            }
                        }
                    }),
                )
                .route(
                    "/market/api/buyer/models",
                    get(|| async {
                        (
                            StatusCode::UNAUTHORIZED,
                            Json(json!({ "error": "invalid api key" })),
                        )
                    }),
                );
            let listener_401 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin_401 = format!("http://{}", listener_401.local_addr().unwrap());
            let srv_401 = tokio::spawn(async move {
                axum::serve(listener_401, router_401).await.unwrap();
            });

            let unauth_summary = fetch_cat_platform_remote_summary(&origin_401, "sk-bad-key")
                .await
                .expect("summary call returns parsed default on 401");
            assert_eq!(unauth_hits.load(Ordering::SeqCst), 1);
            assert!(!unauth_summary.balance_ok);
            assert!(unauth_summary.balance_auth_failed);
            assert!(!unauth_summary.preferences_ok);
            assert_eq!(
                unauth_summary.error.as_deref(),
                Some("CAT API Key 无效或已停用，请检查密钥")
            );
            srv_401.abort();
        });
    }

    #[test]
    fn fetch_cat_platform_remote_summary_propagates_503_transport_and_ipv4_fallback() {
        use std::net::{IpAddr, Ipv4Addr};
        use std::sync::atomic::{AtomicUsize, Ordering};
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            // Verify IPv4 helper skips IPv6 literals and builds for hostnames / IPv4.
            assert!(cat_platform_summary_client_ipv4("https://token.opendot.pro")
                .unwrap()
                .is_some());
            assert!(cat_platform_summary_client_ipv4("http://[::1]:8080")
                .unwrap()
                .is_none());

            // Case 1: Persistent HTTP 503 retries twice and reports server-unavailable error (never blames API Key).
            let hits_503 = Arc::new(AtomicUsize::new(0));
            let router_503 = Router::new()
                .route(
                    "/market/api/balance",
                    get({
                        let hits = Arc::clone(&hits_503);
                        move || {
                            let hits = Arc::clone(&hits);
                            async move {
                                hits.fetch_add(1, Ordering::SeqCst);
                                (
                                    StatusCode::SERVICE_UNAVAILABLE,
                                    Json(json!({ "error": "upstream overloaded" })),
                                )
                            }
                        }
                    }),
                )
                .route(
                    "/market/api/buyer/models",
                    get(|| async {
                        (
                            StatusCode::SERVICE_UNAVAILABLE,
                            Json(json!({ "error": "upstream overloaded" })),
                        )
                    }),
                );
            let listener_503 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin_503 = format!("http://{}", listener_503.local_addr().unwrap());
            let srv_503 = tokio::spawn(async move {
                axum::serve(listener_503, router_503).await.unwrap();
            });

            let summary_503 = fetch_cat_platform_remote_summary(&origin_503, "sk-valid-key")
                .await
                .expect("persistent 503 returns structured summary with error");
            assert_eq!(hits_503.load(Ordering::SeqCst), 2);
            assert!(!summary_503.balance_ok);
            assert!(!summary_503.balance_auth_failed);
            let err_503 = summary_503
                .error
                .as_deref()
                .expect("503 summary must populate error");
            assert!(err_503.contains("HTTP 503"), "got {err_503}");
            assert!(!err_503.contains("密钥"), "503 must not blame API key: {err_503}");
            srv_503.abort();

            // Case 2: Transport connect failure returns network-timeout error (never blames API Key).
            let closed_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let closed_addr = closed_listener.local_addr().unwrap();
            drop(closed_listener);
            let closed_origin = format!("http://{closed_addr}");

            let transport_summary =
                fetch_cat_platform_remote_summary(&closed_origin, "sk-valid-key")
                    .await
                    .expect("transport failure returns structured summary with error");
            assert!(!transport_summary.balance_ok);
            assert!(!transport_summary.balance_auth_failed);
            let err_net = transport_summary
                .error
                .as_deref()
                .expect("transport error must populate error");
            assert_eq!(err_net, "连接 CAT 网关超时，请检查网络或代理设置后重试");
            assert!(!err_net.contains("密钥"));

            // Case 3: Attempt 1 connect failure switches to IPv4 fallback client on attempt 2 and succeeds.
            let live_hits = Arc::new(AtomicUsize::new(0));
            let router_live = Router::new().route(
                "/market/api/balance",
                get({
                    let hits = Arc::clone(&live_hits);
                    move || {
                        let hits = Arc::clone(&hits);
                        async move {
                            hits.fetch_add(1, Ordering::SeqCst);
                            (
                                StatusCode::OK,
                                Json(json!({
                                    "balance_usd": 4.598,
                                    "remaining_usd": 4.598,
                                    "currency": "USD"
                                })),
                            )
                        }
                    }
                }),
            );
            let live_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let live_addr = live_listener.local_addr().unwrap();
            let srv_live = tokio::spawn(async move {
                axum::serve(live_listener, router_live).await.unwrap();
            });

            let bad_primary_client = Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .resolve("cat-ipv4-fallback.test", closed_addr)
                .connect_timeout(Duration::from_secs(2))
                .timeout(Duration::from_secs(4))
                .build()
                .unwrap();
            let ipv4_fallback_client = Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .local_address(Some(IpAddr::V4(Ipv4Addr::UNSPECIFIED)))
                .resolve("cat-ipv4-fallback.test", live_addr)
                .connect_timeout(Duration::from_secs(2))
                .timeout(Duration::from_secs(4))
                .build()
                .unwrap();

            let (json_opt, auth_failed, err_opt) = fetch_cat_json_with_retry(
                &bad_primary_client,
                Some(&ipv4_fallback_client),
                "http://cat-ipv4-fallback.test/market/api/balance",
                "sk-valid-key",
                256 * 1024,
            )
            .await;
            assert_eq!(live_hits.load(Ordering::SeqCst), 1);
            assert!(!auth_failed);
            assert_eq!(err_opt, None);
            assert_eq!(
                json_opt
                    .as_ref()
                    .and_then(|v| v.get("balance_usd"))
                    .and_then(Value::as_f64),
                Some(4.598)
            );
            srv_live.abort();
        });
    }

    #[test]
    fn bidirectional_antigravity_variant_matching_and_ranking() {
        // Reverse direction: effort-suffixed request matches canonical base model.
        assert!(match_antigravity_variant("gemini-4-neon-medium", "gemini-4-neon").is_some());
        assert!(match_antigravity_variant("gemini-4-neon-high", "gemini-4-neon").is_some());
        assert!(match_antigravity_variant("gemini-4-neon-low", "gemini-4-neon").is_some());
        assert!(match_antigravity_variant("claude-sonnet-5-5-high", "claude-sonnet-5-5").is_some());
        assert!(
            match_antigravity_variant("claude-sonnet-5-5-thinking-high", "claude-sonnet-5-5")
                .is_some()
        );

        // Base model match beats mismatched sibling effort variants when exact is absent.
        assert_eq!(
            select_best_gemini_variant(
                "gemini-4-neon-medium",
                ["gemini-4-neon", "gemini-4-neon-high", "gemini-4-neon-low"],
                None,
            ),
            Some("gemini-4-neon".to_owned())
        );
        assert_eq!(
            select_best_gemini_variant(
                "gemini-4-neon-high",
                [
                    "gemini-4-neon",
                    "gemini-4-neon-medium",
                    "gemini-4-neon-xhigh",
                ],
                None,
            ),
            Some("gemini-4-neon".to_owned())
        );
        assert_eq!(
            select_best_gemini_variant(
                "gemini-4-neon-low",
                ["gemini-4-neon", "gemini-4-neon-minimal", "gemini-4-neon-high"],
                None,
            ),
            Some("gemini-4-neon".to_owned())
        );

        // Sibling fallback when neither exact nor base exists derives effort from requested suffix.
        assert_eq!(
            select_best_gemini_variant(
                "gemini-4-neon-medium",
                ["gemini-4-neon-minimal", "gemini-4-neon-high"],
                None,
            ),
            Some("gemini-4-neon-high".to_owned())
        );
        assert_eq!(
            select_best_gemini_variant(
                "gemini-4-neon-low",
                ["gemini-4-neon-minimal", "gemini-4-neon-high"],
                None,
            ),
            Some("gemini-4-neon-minimal".to_owned())
        );

        // Strict negative safety: never match across different model families or non-variant tokens.
        assert_eq!(
            match_antigravity_variant("gemini-3.1-flash-lite", "gemini-3.1-flash"),
            None
        );
        assert_eq!(
            match_antigravity_variant("gemini-3.1-flash", "gemini-3.1-flash-lite"),
            None
        );
        assert_eq!(
            match_antigravity_variant("gemini-4-carbon-high", "gemini-4-neon"),
            None
        );
        assert_eq!(
            match_antigravity_variant("gemini-4-neon-medium", "gemini-4-neon-pro"),
            None
        );

        // Exact match still beats base match in scoped and auto resolution when both exist.
        crate::testenv::with_temp_data_dir("variant-exact-vs-base", || {
            let cat_conn: Connection = serde_json::from_value(json!({
                "id": "acct-cat-exact-vs-base",
                "label": "CAT",
                "base": "http://127.0.0.1:9999",
                "protocol": "cat_platform",
                "cat_key_mode": "override",
                "key": "",
                "models": [],
                "cat_models": [
                    {
                        "route_id": "self-neon-base",
                        "model": "gemini-4-neon",
                        "invoke_model": "my/gemini-4-neon",
                        "wire": "gemini",
                        "source": "self_free",
                        "online": true,
                        "available": true
                    },
                    {
                        "route_id": "self-neon-high",
                        "model": "gemini-4-neon-high",
                        "invoke_model": "my/gemini-4-neon-high",
                        "wire": "gemini",
                        "source": "self_free",
                        "online": true,
                        "available": true
                    },
                    {
                        "route_id": "self-claude-base",
                        "model": "claude-sonnet-5-5",
                        "invoke_model": "my/claude-sonnet-5-5",
                        "wire": "gemini",
                        "source": "self_free",
                        "online": true,
                        "available": true
                    }
                ],
                "enabled": true
            }))
            .unwrap();
            let exact_high_id = cat_conn.cat_model_id("self-neon-high");
            let base_neon_id = cat_conn.cat_model_id("self-neon-base");
            let base_claude_id = cat_conn.cat_model_id("self-claude-base");
            persist(&[cat_conn]).unwrap();

            // Exact `gemini-4-neon-high` beats base `gemini-4-neon`.
            assert_eq!(
                resolve_scoped_gemini_model(&RouteScope::My, "gemini-4-neon-high", None),
                Some(exact_high_id.clone())
            );
            assert_eq!(
                resolve_auto_model_for_gemini("gemini-4-neon-high", None).unwrap(),
                Some(AutoGeminiTarget::CatSelfFree(exact_high_id))
            );

            // Missing `gemini-4-neon-medium` prefers base `gemini-4-neon` over sibling `gemini-4-neon-high`.
            assert_eq!(
                resolve_scoped_gemini_model(&RouteScope::My, "gemini-4-neon-medium", None),
                Some(base_neon_id.clone())
            );
            assert_eq!(
                resolve_auto_model_for_gemini("gemini-4-neon-medium", None).unwrap(),
                Some(AutoGeminiTarget::CatSelfFree(base_neon_id))
            );

            // `claude-sonnet-5-5-high` resolves to base `my/claude-sonnet-5-5`.
            assert_eq!(
                resolve_scoped_gemini_model(&RouteScope::My, "claude-sonnet-5-5-high", None),
                Some(base_claude_id)
            );

            // Unrelated family does not match.
            assert_eq!(
                resolve_scoped_gemini_model(&RouteScope::My, "gemini-4-carbon-high", None),
                None
            );
        });
    }

    #[test]
    fn cat_platform_inference_client_ipv4_fallback() {
        use axum::{routing::post, Router};
        use std::net::{IpAddr, Ipv4Addr};
        use std::sync::atomic::{AtomicUsize, Ordering};

        // IPv4 fallback client is built for IPv4/domain origins and skipped for IPv6 literals.
        assert!(cat_platform_client_ipv4("https://token.opendot.pro", true)
            .unwrap()
            .is_some());
        assert!(cat_platform_client_ipv4("http://127.0.0.1:8080", false)
            .unwrap()
            .is_some());
        assert!(cat_platform_client_ipv4("http://[::1]:8080", true)
            .unwrap()
            .is_none());

        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let closed_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let closed_addr = closed_listener.local_addr().unwrap();
            drop(closed_listener);

            let live_hits = Arc::new(AtomicUsize::new(0));
            let router_live = Router::new().route(
                "/v1beta/models/my/gemini-4-neon:streamGenerateContent",
                post({
                    let hits = Arc::clone(&live_hits);
                    move || {
                        let hits = Arc::clone(&hits);
                        async move {
                            hits.fetch_add(1, Ordering::SeqCst);
                            (
                                [(header::CONTENT_TYPE, "text/event-stream")],
                                "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"ipv4-fallback-ok\"}]}}]}\n\n",
                            )
                        }
                    }
                }),
            );
            let live_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let live_addr = live_listener.local_addr().unwrap();
            let srv_live = tokio::spawn(async move {
                axum::serve(live_listener, router_live).await.unwrap();
            });

            let bad_primary = Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .resolve("cat-infer-ipv4.test", closed_addr)
                .connect_timeout(Duration::from_secs(2))
                .build()
                .unwrap();
            let ipv4_fallback = Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .local_address(Some(IpAddr::V4(Ipv4Addr::UNSPECIFIED)))
                .resolve("cat-infer-ipv4.test", live_addr)
                .connect_timeout(Duration::from_secs(2))
                .build()
                .unwrap();

            let endpoint = Url::parse(
                "http://cat-infer-ipv4.test/v1beta/models/my/gemini-4-neon:streamGenerateContent?alt=sse",
            )
            .unwrap();
            let payload = Bytes::from_static(br#"{"contents":[]}"#);

            let resp = send_cat_platform_request_with_ipv4_fallback(
                &bad_primary,
                Some(&ipv4_fallback),
                true,
                |client| {
                    client
                        .post(endpoint.clone())
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(payload.clone())
                },
            )
            .await
            .expect("connect failure on primary client must succeed via IPv4 fallback");
            assert_eq!(resp.status(), StatusCode::OK);
            assert_eq!(live_hits.load(Ordering::SeqCst), 1);
            let body_text = resp.text().await.unwrap();
            assert!(body_text.contains("ipv4-fallback-ok"), "got: {body_text}");
            srv_live.abort();
        });
    }

    #[test]
    fn cat_platform_preconnect_retries_three_attempts_total_on_connect_error() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let dead_addr = dead_listener.local_addr().unwrap();
            drop(dead_listener);

            let client = Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(2))
                .build()
                .unwrap();

            let endpoint =
                Url::parse(&format!("http://{dead_addr}/v1beta/models/test:generateContent"))
                    .unwrap();
            let attempts = Arc::new(AtomicUsize::new(0));
            let attempts_ref = Arc::clone(&attempts);

            let res = send_cat_platform_request_with_ipv4_fallback(
                &client,
                Some(&client),
                false,
                |c| {
                    attempts_ref.fetch_add(1, Ordering::SeqCst);
                    c.post(endpoint.clone()).body("{}")
                },
            )
            .await;

            assert!(res.is_err(), "unreachable port must ultimately fail");
            assert_eq!(
                attempts.load(Ordering::SeqCst),
                3,
                "expected 1 initial + 2 pre-connect retries (3 total attempts)"
            );
        });
    }

    #[test]
    fn cat_platform_non_streaming_post_connect_read_timeout_does_not_retry() {
        // Verify the safety predicate rejects post-connect non-streaming timeouts (>= 12s)
        // while allowing connect-stage timeouts.
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let slow_srv = tokio::spawn(async move {
                loop {
                    if let Ok((_sock, _)) = listener.accept().await {
                        tokio::time::sleep(Duration::from_secs(5)).await;
                    }
                }
            });
            let client = Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(2))
                .timeout(Duration::from_millis(80))
                .build()
                .unwrap();
            let err = client
                .get(format!("http://{addr}/slow"))
                .send()
                .await
                .unwrap_err();
            assert!(err.is_timeout());
            assert!(!err.is_connect());
            assert!(
                !is_safe_cat_preconnect_error(&err, false, Duration::from_secs(120)),
                "120s non-streaming post-connect timeout must NEVER be retried"
            );
            assert!(
                is_safe_cat_preconnect_error(&err, true, Duration::from_secs(6)),
                "streaming connect-only timeout is safe to retry"
            );
            slow_srv.abort();
        });
    }

    #[test]
    fn gemini_rpc_error_formats_standard_503_unavailable_payload() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let resp = gemini_rpc_error(
                StatusCode::SERVICE_UNAVAILABLE,
                "UNAVAILABLE",
                "无法连接 CAT 平台，请稍后重试",
            );
            assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
            let bytes = axum::body::to_bytes(resp.into_body(), 4096).await.unwrap();
            let parsed: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(parsed["error"]["code"], 503);
            assert_eq!(parsed["error"]["status"], "UNAVAILABLE");
            assert!(parsed["error"]["message"]
                .as_str()
                .unwrap_or("")
                .contains("无法连接 CAT 平台"));
        });
    }

    #[test]
    fn loopback_base_url_detection_and_empty_key_auth_headers() {
        assert!(is_loopback_base_url("http://127.0.0.1:8000/v1"));
        assert!(is_loopback_base_url("https://localhost:1234/v1"));
        assert!(is_loopback_base_url("http://app.localhost:1234/v1"));
        assert!(is_loopback_base_url("http://[::1]:8080/v1"));
        assert!(!is_loopback_base_url("http://0.0.0.0:8000/v1"));
        assert!(!is_loopback_base_url("https://api.openai.com/v1"));
        assert!(!is_loopback_base_url("ftp://127.0.0.1/v1"));

        let client = Client::new();
        let req_chat = Protocol::ChatCompletions
            .authenticate(client.get("http://127.0.0.1:8000/v1/models"), "")
            .build()
            .unwrap();
        assert!(req_chat.headers().get(header::AUTHORIZATION).is_none());

        let req_msg = Protocol::Messages
            .authenticate(client.get("http://127.0.0.1:8000/v1/messages"), "")
            .build()
            .unwrap();
        assert!(req_msg.headers().get("x-api-key").is_none());
        assert!(req_msg.headers().get("anthropic-version").is_some());
    }
}
