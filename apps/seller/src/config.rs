use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};

fn deserialize_optional_u64<'de, D>(deserializer: D) -> std::result::Result<Option<u64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum U64OrString {
        Num(u64),
        Str(String),
    }
    let opt = Option::<U64OrString>::deserialize(deserializer)?;
    match opt {
        None => Ok(None),
        Some(U64OrString::Num(n)) => Ok(Some(n)),
        Some(U64OrString::Str(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                Ok(None)
            } else {
                trimmed
                    .parse::<u64>()
                    .map(Some)
                    .map_err(serde::de::Error::custom)
            }
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Binding {
    pub gateway_url: String,
    pub node_id: String,
    pub node_secret: String,
    pub gateway_public_key: String,
    pub currency: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_u64"
    )]
    pub owner_user_id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_name: Option<String>,
}
impl Binding {
    pub fn validate(&self) -> Result<()> {
        let url = reqwest::Url::parse(&self.gateway_url)?;
        let local = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
        ensure!(
            url.scheme() == "https" || (local && url.scheme() == "http"),
            "远程网关必须使用 HTTPS"
        );
        ensure!(
            url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
                && url.path() == "/",
            "请只填写网关协议和主机地址"
        );
        ensure!(
            !self.node_id.is_empty() && !self.node_secret.is_empty(),
            "缺少节点身份配置"
        );
        let _ =
            asale_client_core::security::QuotaVerifier::from_pubkey_b64(&self.gateway_public_key)?;
        ensure!(
            matches!(self.currency.as_str(), "USD" | "USDT"),
            "不支持的结算币种"
        );
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Offer {
    pub model: String,
    pub provider: String,
    pub upstream_model: String,
    pub input_price_per_m: String,
    pub output_price_per_m: String,
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default)]
    pub wire: String,
    #[serde(default)]
    pub use_platform_bid: bool,
    #[serde(default)]
    pub source_kind: String,
}
fn yes() -> bool {
    true
}
impl Offer {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            !self.model.is_empty() && self.model.len() <= 128 && !self.upstream_model.is_empty(),
            "缺少模型名称"
        );
        ensure!(
            matches!(
                self.provider.as_str(),
                "claude" | "codex" | "gemini" | "custom" | "kiro"
            ),
            "不支持的模型提供商"
        );
        ensure!(
            matches!(
                self.wire.as_str(),
                "" | "responses" | "chat_completions" | "gemini" | "messages"
            ),
            "不支持的协议类型"
        );
        ensure!(
            matches!(
                self.source_kind.as_str(),
                "" | "openai_api"
                    | "anthropic_api"
                    | "gemini_api"
                    | "oauth_codex"
                    | "oauth_antigravity"
                    | "oauth_claude"
                    | "custom_url"
                    | "ollama"
            ),
            "不支持的来源类型"
        );
        for price in [&self.input_price_per_m, &self.output_price_per_m] {
            let parts: Vec<_> = price.split('.').collect();
            ensure!(
                parts.len() <= 2
                    && !parts[0].is_empty()
                    && parts
                        .iter()
                        .all(|p| !p.is_empty() && p.bytes().all(|c| c.is_ascii_digit()))
                    && parts.get(1).is_none_or(|s| s.len() <= 6),
                "价格须为最多 6 位小数的非负数"
            );
            let value: f64 = price.parse()?;
            ensure!((0.0..=1000.0).contains(&value), "价格超出允许范围");
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProxyMode {
    #[default]
    Rules,
    Global,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct CatRelayConfig {
    pub gateway_url: String,
}

fn default_warmup_hours() -> Vec<u8> {
    vec![8, 13, 18]
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct WarmupConfig {
    pub enabled: bool,
    #[serde(default = "default_warmup_hours")]
    pub hours: Vec<u8>,
}

impl Default for WarmupConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            hours: default_warmup_hours(),
        }
    }
}

fn default_quota_guard_enabled() -> bool {
    true
}

fn default_max_5h_used_percent() -> u8 {
    70
}

fn default_max_7d_used_percent() -> u8 {
    85
}

fn default_monthly_subscription_usd() -> f64 {
    20.0
}

pub const MAX_DAILY_MARKET_TOKENS: u64 = 100_000_000_000;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct QuotaGuardConfig {
    #[serde(default = "default_quota_guard_enabled")]
    pub enabled: bool,
    #[serde(default = "default_max_5h_used_percent")]
    pub max_5h_used_percent: u8,
    #[serde(default = "default_max_7d_used_percent")]
    pub max_7d_used_percent: u8,
    #[serde(default = "default_monthly_subscription_usd")]
    pub monthly_subscription_usd: f64,
    #[serde(default)]
    pub daily_max_tokens: u64,
}

impl Default for QuotaGuardConfig {
    fn default() -> Self {
        Self {
            enabled: default_quota_guard_enabled(),
            max_5h_used_percent: default_max_5h_used_percent(),
            max_7d_used_percent: default_max_7d_used_percent(),
            monthly_subscription_usd: default_monthly_subscription_usd(),
            daily_max_tokens: 0,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    pub name: String,
    pub paused: bool,
    #[serde(default)]
    pub private_bridge_paused: bool,
    pub concurrency: usize,
    pub offers: Vec<Offer>,
    pub upstream_proxy: String,
    pub proxy_mode: ProxyMode,
    pub claude_api_direct: bool,
    pub cat_relay: CatRelayConfig,
    pub warmup: WarmupConfig,
    pub quota_guard: QuotaGuardConfig,
}
impl Default for Config {
    fn default() -> Self {
        Self {
            name: "ModelCat".into(),
            paused: true,
            private_bridge_paused: false,
            concurrency: 2,
            offers: vec![],
            upstream_proxy: "auto".into(),
            proxy_mode: ProxyMode::Rules,
            claude_api_direct: false,
            cat_relay: CatRelayConfig::default(),
            warmup: WarmupConfig::default(),
            quota_guard: QuotaGuardConfig::default(),
        }
    }
}
impl Config {
    pub fn dedicated_proxy(&self) -> Option<&str> {
        let setting = self.upstream_proxy.as_str();
        (!matches!(setting, "" | "auto" | "off")).then_some(setting)
    }

    pub fn claude_api_proxy_setting(&self) -> &str {
        if self.proxy_mode == ProxyMode::Rules && self.claude_api_direct {
            "off"
        } else {
            &self.upstream_proxy
        }
    }

    pub fn validate(&self) -> Result<()> {
        ensure!(
            (1..=32).contains(&self.concurrency),
            "并发数须为 1–32"
        );
        ensure!(self.offers.len() <= 128, "报价数量不能超过 128 个");
        let mut seen = std::collections::HashSet::new();
        for o in &self.offers {
            o.validate()?;
            ensure!(seen.insert(o.model.clone()), "存在重复的公开模型名称");
        }
        ensure!(
            self.proxy_mode != ProxyMode::Global || self.dedicated_proxy().is_some(),
            "全局代理模式需要填写代理地址"
        );
        if !matches!(self.upstream_proxy.as_str(), "auto" | "off") {
            asale_client_core::http::validate(&self.upstream_proxy).map_err(anyhow::Error::msg)?;
        }
        if !self.cat_relay.gateway_url.trim().is_empty() {
            crate::cat_relay::validate_gateway_url(&self.cat_relay.gateway_url)
                .map_err(anyhow::Error::msg)?;
        }
        ensure!(self.warmup.hours.len() <= 24, "预热时段数量不能超过 24 个");
        ensure!(
            self.warmup.hours.iter().all(|&h| h <= 23),
            "预热时段须为 0–23"
        );
        ensure!(
            (10..=100).contains(&self.quota_guard.max_5h_used_percent),
            "5 小时用量上限须为 10–100%"
        );
        ensure!(
            (10..=100).contains(&self.quota_guard.max_7d_used_percent),
            "7 天用量上限须为 10–100%"
        );
        ensure!(
            self.quota_guard.monthly_subscription_usd.is_finite()
                && (0.0..=10000.0).contains(&self.quota_guard.monthly_subscription_usd),
            "月订阅费用须为 0–10000"
        );
        ensure!(
            self.quota_guard.daily_max_tokens <= MAX_DAILY_MARKET_TOKENS,
            "每日 Token 上限超出允许范围"
        );
        Ok(())
    }
    pub fn apply_proxy(&self) {
        use asale_client_core::http::{set_preference, ProxyPref};
        let pref = match self.upstream_proxy.as_str() {
            "auto" => ProxyPref::Auto,
            "off" => ProxyPref::Direct,
            url => ProxyPref::Manual(url.to_string()),
        };
        set_preference(pref);
    }
}
