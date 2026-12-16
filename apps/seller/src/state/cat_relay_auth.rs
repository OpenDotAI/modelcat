use super::App;
use crate::{
    config::{Binding, Config},
    keychain,
};
use anyhow::Result;

impl App {
    /// Compute the effective workspace-global CAT gateway origin given `cfg` and `binding`.
    pub(crate) fn effective_global_cat_gateway(
        &self,
        cfg: &Config,
        binding: Option<&Binding>,
    ) -> String {
        if !cfg.cat_relay.gateway_url.trim().is_empty() {
            crate::cat_relay::validate_gateway_url(&cfg.cat_relay.gateway_url)
                .unwrap_or_else(|_| crate::cat_relay::DEFAULT_CAT_GATEWAY_URL.to_owned())
        } else if let Some(bound_gw) =
            binding.and_then(|b| crate::cat_relay::validate_gateway_url(&b.gateway_url).ok())
        {
            bound_gw
        } else {
            crate::cat_relay::DEFAULT_CAT_GATEWAY_URL.to_owned()
        }
    }

    /// Return the stored global CAT key ONLY if it is bound to `target_origin`.
    /// When `CAT_RELAY_GLOBAL_KEY_ORIGIN_REF` is present, its normalized origin must match
    /// `target_origin`; when absent (legacy key), `effective_global_origin` must match `target_origin`.
    pub(crate) fn global_cat_key_for_origin(
        &self,
        target_origin: &str,
        effective_global_origin: &str,
    ) -> Result<Option<String>> {
        let Some(secret) = keychain::get(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF)?
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
        else {
            return Ok(None);
        };
        let bound_origin = keychain::get(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF)?
            .and_then(|s| crate::cat_relay::validate_gateway_url(&s).ok());
        let allowed_origin = bound_origin.as_deref().unwrap_or(effective_global_origin);
        if allowed_origin == target_origin {
            Ok(Some(secret))
        } else {
            Ok(None)
        }
    }

    /// Resolve the workspace-global CAT relay gateway URL, effective Bearer token, and token source:
    /// - `effective_gateway_url`: `cfg.cat_relay.gateway_url` (if non-empty & valid)
    ///   -> `Binding.gateway_url` (if bound & valid) -> `"https://token.opendot.pro"`.
    /// - `effective_token`: `keychain[CAT_RELAY_GLOBAL_KEY_REF]` bound to `effective_gateway_url` (`"global_key"`)
    ///   -> `Binding.node_secret` when `Binding.gateway_url` matches `effective_gateway_url` (`"bound_node"`)
    ///   -> `None` (`"none"`).
    pub(crate) async fn resolve_global_cat_relay(
        &self,
        cfg: &Config,
    ) -> (String, Option<String>, &'static str) {
        let binding = self.binding.read().await.clone();
        let effective_gateway_url = self.effective_global_cat_gateway(cfg, binding.as_ref());

        if let Ok(Some(secret)) =
            self.global_cat_key_for_origin(&effective_gateway_url, &effective_gateway_url)
        {
            return (effective_gateway_url, Some(secret), "global_key");
        }

        if let Some(bound) = binding {
            if crate::cat_relay::validate_gateway_url(&bound.gateway_url)
                .ok()
                .as_deref()
                == Some(effective_gateway_url.as_str())
                && !bound.node_secret.trim().is_empty()
            {
                return (
                    effective_gateway_url,
                    Some(bound.node_secret.trim().to_owned()),
                    "bound_node",
                );
            }
        }

        (effective_gateway_url, None, "none")
    }

    /// Resolve the CAT relay Bearer token: explicit override -> legacy per-account keychain
    /// (`cat_relay_key.<conn_id>`) -> workspace-global keychain (`cat_relay.global_key`)
    /// -> bound node's `Binding.node_secret` when bound to the same CAT gateway origin.
    pub async fn resolve_cat_relay_token(
        &self,
        gateway_url: &str,
        auth_key_ref: Option<&str>,
        override_token: Option<&str>,
    ) -> std::result::Result<String, crate::net_policy::EgressError> {
        self.resolve_cat_relay_auth(gateway_url, auth_key_ref, override_token)
            .await
            .map(|(token, _)| token)
    }

    /// Resolve CAT relay credentials as `(bearer_token, optional_seller_node_id)`.
    /// When falling back to `Binding.node_secret`, also returns `Some(bound.node_id)` so
    /// `/market/api/egress/profile` can authenticate bound seller nodes with `X-Node-ID`.
    pub async fn resolve_cat_relay_auth(
        &self,
        gateway_url: &str,
        auth_key_ref: Option<&str>,
        override_token: Option<&str>,
    ) -> std::result::Result<(String, Option<String>), crate::net_policy::EgressError> {
        use crate::net_policy::EgressError;

        let normalized_gateway = crate::cat_relay::validate_gateway_url(gateway_url)
            .map_err(EgressError::InvalidProxyUrl)?;

        if let Some(raw) = override_token.map(str::trim).filter(|s| !s.is_empty()) {
            return Ok((raw.to_owned(), None));
        }

        if let Some(key_ref) = auth_key_ref.map(str::trim).filter(|s| !s.is_empty()) {
            if crate::cat_relay::is_valid_cat_relay_key_ref(key_ref) {
                let stored = keychain::get(key_ref).map_err(|e| {
                    EgressError::CatRelayBridgeFailed(format!("无法读取钥匙串：{e}"))
                })?;
                if let Some(secret) = stored
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty())
                {
                    return Ok((secret, None));
                }
            }
        }

        let cfg = self.config.read().await.clone();
        let binding = self.binding.read().await.clone();
        let effective_global_gw = self.effective_global_cat_gateway(&cfg, binding.as_ref());

        let global_stored = self
            .global_cat_key_for_origin(&normalized_gateway, &effective_global_gw)
            .map_err(|e| EgressError::CatRelayBridgeFailed(format!("无法读取凭据库：{e}")))?;
        if let Some(secret) = global_stored {
            return Ok((secret, None));
        }

        if let Some(bound) = binding {
            if crate::cat_relay::validate_gateway_url(&bound.gateway_url)
                .ok()
                .as_deref()
                == Some(normalized_gateway.as_str())
                && !bound.node_secret.trim().is_empty()
            {
                let node_id = (!bound.node_id.trim().is_empty())
                    .then(|| bound.node_id.trim().to_owned());
                return Ok((bound.node_secret.trim().to_owned(), node_id));
            }
        }

        Err(EgressError::CatRelayAuthMissing)
    }

    /// Resolve effective proxy URL for any `AccountNetworkPolicy`, starting or reusing
    /// a local loopback CAT relay bridge (`http://127.0.0.1:<port>`) for `EgressMode::CatRelay`.
    pub async fn resolve_effective_proxy_url(
        &self,
        policy: &crate::net_policy::AccountNetworkPolicy,
        config: &Config,
    ) -> std::result::Result<Option<String>, crate::net_policy::EgressError> {
        self.resolve_effective_proxy_url_with_token(policy, config, None)
            .await
    }

    /// Same as [`resolve_effective_proxy_url`], with an optional in-memory CAT token override
    /// (used during OAuth setup or pre-save probe before persisting to keychain).
    pub async fn resolve_effective_proxy_url_with_token(
        &self,
        policy: &crate::net_policy::AccountNetworkPolicy,
        config: &Config,
        override_token: Option<&str>,
    ) -> std::result::Result<Option<String>, crate::net_policy::EgressError> {
        use crate::net_policy::{EgressError, EgressMode, ProxyClientCache};

        match &policy.mode {
            EgressMode::CatRelay {
                gateway_url,
                region,
                account_slot,
                auth_key_ref,
            } => {
                let normalized_gateway = if !gateway_url.trim().is_empty() {
                    crate::cat_relay::validate_gateway_url(gateway_url)
                        .map_err(EgressError::InvalidProxyUrl)?
                } else if !config.cat_relay.gateway_url.trim().is_empty() {
                    crate::cat_relay::validate_gateway_url(&config.cat_relay.gateway_url)
                        .map_err(EgressError::InvalidProxyUrl)?
                } else {
                    self.resolve_global_cat_relay(config).await.0
                };
                let normalized_region =
                    crate::cat_relay::normalize_region(region.as_deref())
                        .map_err(EgressError::InvalidProxyUrl)?;
                let (token, node_id) = self
                    .resolve_cat_relay_auth(
                        &normalized_gateway,
                        auth_key_ref.as_deref(),
                        override_token,
                    )
                    .await?;
                let bridge_url = self
                    .cat_relays
                    .ensure_proxy_with_node(
                        &normalized_gateway,
                        &token,
                        normalized_region.as_deref(),
                        account_slot.as_deref(),
                        node_id.as_deref(),
                    )
                    .await
                    .map_err(EgressError::CatRelayBridgeFailed)?;
                Ok(Some(bridge_url))
            }
            _ => ProxyClientCache::resolve_proxy(policy, config),
        }
    }

    /// Return a cached strict `reqwest::Client` for `policy` (supporting `CatRelay` via
    /// cached loopback bridge and `bypass_loopback = true`).
    pub async fn client_for_policy(
        &self,
        policy: &crate::net_policy::AccountNetworkPolicy,
        config: &Config,
        streaming: bool,
    ) -> std::result::Result<reqwest::Client, crate::net_policy::EgressError> {
        self.client_for_policy_with_token(policy, config, streaming, None)
            .await
    }

    /// Same as [`client_for_policy`], with an optional in-memory CAT token override.
    pub async fn client_for_policy_with_token(
        &self,
        policy: &crate::net_policy::AccountNetworkPolicy,
        config: &Config,
        streaming: bool,
        override_token: Option<&str>,
    ) -> std::result::Result<reqwest::Client, crate::net_policy::EgressError> {
        let proxy_url = self
            .resolve_effective_proxy_url_with_token(policy, config, override_token)
            .await?;
        self.proxy_clients
            .client_for_resolved(proxy_url, streaming, true)
    }

    pub fn shutdown_cat_relays(&self) {
        self.cat_relays.shutdown();
        self.singbox.shutdown();
        self.proxy_clients.clear_canaries();
        if let Ok(mut guard) = self.egress_policy_block.lock() {
            *guard = None;
        }
    }

    pub fn set_egress_policy_block(&self, generation: u64, reason: &str, message: &str) {
        if self.cat_relays.current_generation() != generation {
            return;
        }
        if let Ok(mut guard) = self.egress_policy_block.lock() {
            *guard = Some((generation, reason.to_owned(), message.to_owned()));
        }
    }

    pub fn clear_egress_policy_block(&self, generation: u64) {
        if self.cat_relays.current_generation() != generation {
            return;
        }
        if let Ok(mut guard) = self.egress_policy_block.lock() {
            if guard
                .as_ref()
                .is_some_and(|(stored_gen, _, _)| *stored_gen == generation)
            {
                *guard = None;
            }
        }
    }

    pub fn current_egress_policy_block(&self) -> Option<(String, String)> {
        let gen = self.cat_relays.current_generation();
        let guard = self.egress_policy_block.lock().ok()?;
        let (stored_gen, reason, message) = guard.as_ref()?;
        if *stored_gen == gen {
            Some((reason.clone(), message.clone()))
        } else {
            None
        }
    }
}
