use super::types::{
    normalize_origin, Connection, MarketSourceKind, Protocol, CONNECTIONS,
};
use crate::{
    config::Config,
    connection_pool::PoolCandidate,
    keychain,
    net_policy::{AccountNetworkPolicy, EgressMode},
};
use super::gemini;
use anyhow::{anyhow, ensure, Context, Result};
use reqwest::{Client, Url};
use std::time::Duration;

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

pub(super) fn redacted_network_policy(policy: &AccountNetworkPolicy) -> AccountNetworkPolicy {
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

pub(super) fn egress_mode_str(mode: &EgressMode) -> &'static str {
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

pub(super) fn base_url(raw: &str) -> Result<Url> {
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

}
