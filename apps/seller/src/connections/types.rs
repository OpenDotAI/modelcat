use super::antigravity;
use super::claude;
use super::codex;
use super::forward::apply_anthropic_headers;
use crate::net_policy::AccountNetworkPolicy;
use axum::http::{header, HeaderValue};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub(crate) const TRIAL_OUTPUT_TOKENS: i64 = 4096;
pub(crate) const MAX_PRIVATE_BRIDGE_OFFERS: usize = 256;
pub(super) const CONNECTIONS: &str = "node.model_connections";
pub(super) const MAX_CATALOG_BYTES: usize = 2 << 20;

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

pub(super) fn default_true() -> bool {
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

    pub(super) fn offer_provider(self) -> &'static str {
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

    pub(super) fn resource(self) -> &'static str {
        match self {
            Self::ChatCompletions | Self::Ollama => "chat/completions",
            Self::Messages => "messages",
            Self::Responses => "responses",
            Self::GeminiApiKey | Self::Antigravity => "generateContent",
            Self::CatPlatform => "",
        }
    }

    pub(super) fn authenticate(self, request: reqwest::RequestBuilder, key: &str) -> reqwest::RequestBuilder {
        self.authenticate_with_headers(request, key, None)
    }

    pub(super) fn authenticate_with_headers(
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

    pub(super) fn test_body(self, prompt: String) -> Value {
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
    pub(super) oauth: Option<codex::Credential>,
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

