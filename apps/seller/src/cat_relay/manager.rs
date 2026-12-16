use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::http::HeaderValue;

use super::bridge::run_bridge_listener;
use super::regions::{
    normalize_region, normalize_seat_id, sanitize_egress_user_error, validate_gateway_url,
};
use super::{ActiveLocalProxy, BridgeConfig, EnsureProxyError, PROFILE_CACHE_TTL};

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct RelayKey {
    gateway_url: String,
    token_sha256: [u8; 32],
    region: Option<String>,
    seat_id: Option<String>,
    account_slot: Option<String>,
}

struct BridgeEntry {
    proxy_url: String,
    shutdown: watch::Sender<bool>,
    accept_task: tokio::task::JoinHandle<()>,
    /// Timestamp of the last `/market/api/egress/profile` check that authorized
    /// this WSS fallback (`None` when created directly via `ensure_wss_proxy` or
    /// `MODELCAT_DISABLE_ANYTLS=1`).
    profile_checked_at: Option<Instant>,
}

#[derive(Clone, Debug)]
struct AnyTlsCacheEntry {
    proxy_url: String,
    seat_key: crate::singbox_engine::SingBoxKey,
    checked_at: Instant,
}

/// Manages cached local loopback HTTP proxy listeners backed by either
/// embedded `sing-box` (`anytls`) or CAT relay WebSockets.
pub struct CatRelayManager {
    bridges: Mutex<HashMap<RelayKey, BridgeEntry>>,
    anytls_cache: Mutex<HashMap<RelayKey, AnyTlsCacheEntry>>,
    invalidated_tokens: Mutex<HashMap<(String, [u8; 32]), u64>>,
    singbox: Arc<crate::singbox_engine::SingBoxManager>,
    profile_ttl: Duration,
    generation: AtomicU64,
    invalidation_seq: AtomicU64,
}

impl Default for CatRelayManager {
    fn default() -> Self {
        Self::new()
    }
}

fn is_anytls_disabled() -> bool {
    std::env::var("MODELCAT_DISABLE_ANYTLS")
        .ok()
        .map(|v| v.trim().to_ascii_lowercase())
        .is_some_and(|v| matches!(v.as_str(), "1" | "true" | "yes"))
}

impl CatRelayManager {
    pub fn new() -> Self {
        Self::with_singbox(Arc::new(crate::singbox_engine::SingBoxManager::new()))
    }

    pub fn with_singbox(singbox: Arc<crate::singbox_engine::SingBoxManager>) -> Self {
        Self {
            bridges: Mutex::new(HashMap::new()),
            anytls_cache: Mutex::new(HashMap::new()),
            invalidated_tokens: Mutex::new(HashMap::new()),
            singbox,
            profile_ttl: PROFILE_CACHE_TTL,
            generation: AtomicU64::new(0),
            invalidation_seq: AtomicU64::new(0),
        }
    }

    #[cfg(test)]
    pub(super) fn with_singbox_and_ttl(
        singbox: Arc<crate::singbox_engine::SingBoxManager>,
        profile_ttl: Duration,
    ) -> Self {
        Self {
            bridges: Mutex::new(HashMap::new()),
            anytls_cache: Mutex::new(HashMap::new()),
            invalidated_tokens: Mutex::new(HashMap::new()),
            singbox,
            profile_ttl,
            generation: AtomicU64::new(0),
            invalidation_seq: AtomicU64::new(0),
        }
    }

    /// Current lifecycle generation counter (incremented on every `shutdown()`).
    pub fn current_generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }

    fn token_invalidation_epoch(&self, normalized_gateway: &str, token_sha256: &[u8; 32]) -> u64 {
        self.invalidated_tokens
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&(normalized_gateway.to_owned(), *token_sha256))
            .copied()
            .unwrap_or(0)
    }

    fn stop_wss_bridge(&self, key: &RelayKey) {
        let mut guard = self.bridges.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = guard.remove(key) {
            let _ = entry.shutdown.send(true);
            entry.accept_task.abort();
        }
    }

    fn evict_anytls_and_stop(
        &self,
        key: &RelayKey,
        prev_seat_key: Option<&crate::singbox_engine::SingBoxKey>,
        force_stop_seat: bool,
    ) {
        let mut seats_to_stop = Vec::new();
        {
            let mut guard = self.anytls_cache.lock().unwrap_or_else(|e| e.into_inner());
            let mut candidates = Vec::new();
            if let Some(removed) = guard.remove(key) {
                candidates.push(removed.seat_key);
            }
            if let Some(prev) = prev_seat_key {
                if !candidates.iter().any(|k| k == prev) {
                    candidates.push(prev.clone());
                }
            }
            if force_stop_seat && !candidates.is_empty() {
                guard.retain(|_, entry| !candidates.iter().any(|c| c == &entry.seat_key));
                seats_to_stop = candidates;
            } else {
                for seat_key in candidates {
                    let still_used = guard.values().any(|entry| entry.seat_key == seat_key);
                    if !still_used {
                        seats_to_stop.push(seat_key);
                    }
                }
            }
        }
        for seat_key in seats_to_stop {
            self.singbox.stop_by_key(&seat_key);
        }
    }

    /// Immediately stop and evict cached WSS bridges and `anytls` seats matching
    /// `(gateway_url, token)` and `region` (across all `account_slot` values).
    ///
    /// When `region` is `None`, evicts all cached entries for `(gateway_url, token)`.
    /// When `region` is `Some(r)`, evicts entries matching region `Some(r)` as well as
    /// region-unspecified (`None`) entries for `(gateway_url, token)`.
    pub fn invalidate_region(&self, gateway_url: &str, token: &str, region: Option<&str>) {
        let Ok(normalized_gateway) = validate_gateway_url(gateway_url) else {
            return;
        };
        let Ok(normalized_region) = normalize_region(region) else {
            return;
        };
        let token_trimmed = token.trim();
        if token_trimmed.is_empty() {
            return;
        }
        let token_sha256: [u8; 32] = Sha256::digest(token_trimmed.as_bytes()).into();
        let next_epoch = self.invalidation_seq.fetch_add(1, Ordering::AcqRel) + 1;
        {
            let mut inv = self
                .invalidated_tokens
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            inv.insert((normalized_gateway.clone(), token_sha256), next_epoch);
        }
        let matches_key = |key: &RelayKey| -> bool {
            if key.gateway_url != normalized_gateway || key.token_sha256 != token_sha256 {
                return false;
            }
            match normalized_region.as_deref() {
                None => true,
                Some(reg) => key.region.is_none() || key.region.as_deref() == Some(reg),
            }
        };

        {
            let mut guard = self.bridges.lock().unwrap_or_else(|e| e.into_inner());
            let keys: Vec<RelayKey> = guard.keys().filter(|k| matches_key(k)).cloned().collect();
            for key in keys {
                if let Some(entry) = guard.remove(&key) {
                    let _ = entry.shutdown.send(true);
                    entry.accept_task.abort();
                }
            }
        }

        let mut seats_to_stop = Vec::new();
        {
            let mut guard = self.anytls_cache.lock().unwrap_or_else(|e| e.into_inner());
            let keys: Vec<RelayKey> = guard.keys().filter(|k| matches_key(k)).cloned().collect();
            for key in keys {
                if let Some(removed) = guard.remove(&key) {
                    if !seats_to_stop.contains(&removed.seat_key) {
                        seats_to_stop.push(removed.seat_key);
                    }
                }
            }
            if !seats_to_stop.is_empty() {
                guard.retain(|_, entry| !seats_to_stop.contains(&entry.seat_key));
            }
        }
        for seat_key in seats_to_stop {
            self.singbox.stop_by_key(&seat_key);
        }
    }

    /// Immediately stop and evict cached WSS bridges and `anytls` seats matching
    /// `(gateway_url, token)` for a specific `seat_id` without disconnecting healthy sibling seats.
    pub fn invalidate_seat(&self, gateway_url: &str, token: &str, seat_id: &str) {
        let Ok(normalized_gateway) = validate_gateway_url(gateway_url) else {
            return;
        };
        let Ok(Some(normalized_seat_id)) = normalize_seat_id(Some(seat_id)) else {
            return;
        };
        let token_trimmed = token.trim();
        if token_trimmed.is_empty() {
            return;
        }
        let token_sha256: [u8; 32] = Sha256::digest(token_trimmed.as_bytes()).into();
        let next_epoch = self.invalidation_seq.fetch_add(1, Ordering::AcqRel) + 1;
        {
            let mut inv = self
                .invalidated_tokens
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            inv.insert((normalized_gateway.clone(), token_sha256), next_epoch);
        }

        {
            let mut guard = self.bridges.lock().unwrap_or_else(|e| e.into_inner());
            let keys: Vec<RelayKey> = guard
                .keys()
                .filter(|key| {
                    key.gateway_url == normalized_gateway
                        && key.token_sha256 == token_sha256
                        && key.seat_id.as_deref() == Some(normalized_seat_id.as_str())
                })
                .cloned()
                .collect();
            for key in keys {
                if let Some(entry) = guard.remove(&key) {
                    let _ = entry.shutdown.send(true);
                    entry.accept_task.abort();
                }
            }
        }

        let mut seats_to_stop = Vec::new();
        {
            let mut guard = self.anytls_cache.lock().unwrap_or_else(|e| e.into_inner());
            let keys: Vec<RelayKey> = guard
                .iter()
                .filter(|(key, entry)| {
                    key.gateway_url == normalized_gateway
                        && key.token_sha256 == token_sha256
                        && (key.seat_id.as_deref() == Some(normalized_seat_id.as_str())
                            || entry.seat_key.seat_id() == normalized_seat_id.as_str())
                })
                .map(|(k, _)| k.clone())
                .collect();
            for key in keys {
                if let Some(removed) = guard.remove(&key) {
                    if !seats_to_stop.contains(&removed.seat_key) {
                        seats_to_stop.push(removed.seat_key);
                    }
                }
            }
            if !seats_to_stop.is_empty() {
                guard.retain(|_, entry| !seats_to_stop.contains(&entry.seat_key));
            }
        }
        for seat_key in seats_to_stop {
            self.singbox.stop_by_key(&seat_key);
        }
    }

    /// Return a cached (or newly bound) loopback proxy URL (`http://127.0.0.1:<port>`)
    /// keyed by `(gateway_url, token_sha256, region, account_slot)`.
    ///
    /// Automatically probes CAT `/market/api/egress/profile` (revalidated every 60s):
    /// - `anytls` seat + available `sing-box` binary -> embedded `sing-box` `LocalProxy`
    /// - `503 egress_node_unavailable` / `401` / `403` / transport error -> **STRICT FAIL-CLOSED `Err`**
    /// - `wss_relay`, `404`, or `MODELCAT_DISABLE_ANYTLS=1` -> loopback HTTP CONNECT -> WSS bridge
    pub async fn ensure_proxy(
        &self,
        gateway_url: &str,
        token: &str,
        region: Option<&str>,
        account_slot: Option<&str>,
    ) -> Result<String, String> {
        self.ensure_proxy_with_node(gateway_url, token, region, account_slot, None)
            .await
    }

    /// Same as [`ensure_proxy`], additionally carrying an optional Seller `X-Node-ID`
    /// header when authenticating with bound node credentials.
    pub async fn ensure_proxy_with_node(
        &self,
        gateway_url: &str,
        token: &str,
        region: Option<&str>,
        account_slot: Option<&str>,
        node_id: Option<&str>,
    ) -> Result<String, String> {
        self.ensure_proxy_with_node_inner(
            gateway_url,
            token,
            region,
            None,
            account_slot,
            node_id,
            false,
        )
        .await
        .map_err(EnsureProxyError::into_user_message)
    }

    /// Same as [`ensure_proxy_with_node`], but ALWAYS bypasses the 60s profile cache
    /// to perform a fresh live `/market/api/egress/profile` probe (used by manual checks).
    pub async fn ensure_proxy_with_node_fresh(
        &self,
        gateway_url: &str,
        token: &str,
        region: Option<&str>,
        account_slot: Option<&str>,
        node_id: Option<&str>,
    ) -> Result<String, String> {
        self.ensure_proxy_with_node_inner(
            gateway_url,
            token,
            region,
            None,
            account_slot,
            node_id,
            true,
        )
        .await
        .map_err(EnsureProxyError::into_user_message)
    }

    /// Cached (60s TTL) `/market/api/egress/profile` probe with structured error classification.
    pub async fn ensure_proxy_with_node_detailed(
        &self,
        gateway_url: &str,
        token: &str,
        region: Option<&str>,
        account_slot: Option<&str>,
        node_id: Option<&str>,
    ) -> Result<String, EnsureProxyError> {
        self.ensure_proxy_with_node_inner(
            gateway_url,
            token,
            region,
            None,
            account_slot,
            node_id,
            false,
        )
        .await
    }

    /// Fresh live `/market/api/egress/profile` probe with optional `seat_id` targeting,
    /// returning a structured [`EnsureProxyError`] so callers can distinguish `403` seat-policy
    /// rejections from `503` offline nodes and `401` API key auth failures.
    pub async fn ensure_proxy_with_node_and_seat_fresh_detailed(
        &self,
        gateway_url: &str,
        token: &str,
        region: Option<&str>,
        seat_id: Option<&str>,
        account_slot: Option<&str>,
        node_id: Option<&str>,
    ) -> Result<String, EnsureProxyError> {
        self.ensure_proxy_with_node_inner(
            gateway_url,
            token,
            region,
            seat_id,
            account_slot,
            node_id,
            true,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn ensure_proxy_with_node_inner(
        &self,
        gateway_url: &str,
        token: &str,
        region: Option<&str>,
        seat_id: Option<&str>,
        account_slot: Option<&str>,
        node_id: Option<&str>,
        force_refresh: bool,
    ) -> Result<String, EnsureProxyError> {
        let start_gen = self.generation.load(Ordering::Acquire);
        let (
            key,
            normalized_gateway,
            normalized_region,
            normalized_seat_id,
            token_trimmed,
            normalized_slot,
        ) = Self::prepare_key(gateway_url, token, region, seat_id, account_slot)
            .map_err(EnsureProxyError::Other)?;
        let start_inv = self.token_invalidation_epoch(&normalized_gateway, &key.token_sha256);

        let anytls_disabled = is_anytls_disabled();

        // Fast path 1: reuse live cached WSS bridge while within profile revalidation TTL
        // (or unconditionally when MODELCAT_DISABLE_ANYTLS=1), unless force_refresh is set.
        if !force_refresh {
            let guard = self.bridges.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(entry) = guard.get(&key) {
                if !entry.accept_task.is_finished() {
                    let fresh = anytls_disabled
                        || entry
                            .profile_checked_at
                            .is_some_and(|checked_at| checked_at.elapsed() < self.profile_ttl);
                    if fresh {
                        return Ok(entry.proxy_url.clone());
                    }
                }
            }
        }

        // Fast path 2: reuse live cached embedded sing-box (`anytls`) instance while within TTL
        // (skipped when force_refresh is set, while preserving prev_anytls_seat for clean reuse/stop).
        let mut prev_anytls_seat: Option<crate::singbox_engine::SingBoxKey> = None;
        if !anytls_disabled {
            let mut guard = self.anytls_cache.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(cached) = guard.get(&key).cloned() {
                let alive = self.singbox.is_proxy_url_alive(&cached.proxy_url);
                if alive && !force_refresh && cached.checked_at.elapsed() < self.profile_ttl {
                    return Ok(cached.proxy_url);
                }
                if alive {
                    // TTL expired or force_refresh: remember the existing seat key so we can seamlessly
                    // reuse it if unchanged, rotate cleanly if changed, or stop it on error/revocation.
                    prev_anytls_seat = Some(cached.seat_key);
                } else {
                    guard.remove(&key);
                }
            }
        }

        // Probe CAT `/market/api/egress/profile` unless disabled (manual `force_refresh`
        // always probes so 503/401/403 fail-closed takes effect even when `MODELCAT_DISABLE_ANYTLS=1`).
        let profile_checked_at = if !anytls_disabled || force_refresh {
            use crate::singbox_engine::{
                fetch_egress_profile, find_singbox_binary, EgressAuth, EgressProfileError,
                EgressProfileOutcome, EngineMode, SingBoxKey,
            };

            let auth = match node_id.map(str::trim).filter(|s| !s.is_empty()) {
                Some(nid) => EgressAuth::SellerNode {
                    node_id: nid.to_owned(),
                    node_secret: token_trimmed.clone(),
                },
                None => EgressAuth::Bearer(token_trimmed.clone()),
            };

            match fetch_egress_profile(
                &normalized_gateway,
                &auth,
                normalized_region.as_deref(),
                normalized_seat_id.as_deref(),
            )
            .await
            {
                Ok(EgressProfileOutcome::AnyTls(profile)) => {
                    if !anytls_disabled && find_singbox_binary().is_some() {
                        let new_seat_key = SingBoxKey::from_profile(
                            &normalized_gateway,
                            &profile,
                            EngineMode::LocalProxy,
                        );
                        let proxy_url = match self
                            .singbox
                            .ensure_proxy(&normalized_gateway, &profile, EngineMode::LocalProxy)
                            .await
                        {
                            Ok(u) => u,
                            Err(err) => {
                                tracing::warn!(error = %err, "embedded egress proxy failed to start");
                                self.evict_anytls_and_stop(&key, prev_anytls_seat.as_ref(), false);
                                self.stop_wss_bridge(&key);
                                return Err(EnsureProxyError::Other(sanitize_egress_user_error(
                                    &err,
                                )));
                            }
                        };

                        let mut stale_seats = Vec::new();
                        {
                            let mut guard =
                                self.anytls_cache.lock().unwrap_or_else(|e| e.into_inner());
                            let invalidated = self.generation.load(Ordering::Acquire) != start_gen
                                || self.token_invalidation_epoch(
                                    &normalized_gateway,
                                    &key.token_sha256,
                                ) != start_inv;
                            if invalidated {
                                let seat_still_used =
                                    guard.values().any(|e| e.seat_key == new_seat_key);
                                if !seat_still_used {
                                    self.singbox.stop_by_key(&new_seat_key);
                                }
                                drop(guard);
                                return Err(EnsureProxyError::Other(
                                    "CAT 出口配置已变更，请重试".into(),
                                ));
                            }
                            let replaced = guard.insert(
                                key.clone(),
                                AnyTlsCacheEntry {
                                    proxy_url: proxy_url.clone(),
                                    seat_key: new_seat_key.clone(),
                                    checked_at: Instant::now(),
                                },
                            );
                            for old in [
                                prev_anytls_seat,
                                replaced.map(|r| r.seat_key),
                            ]
                            .into_iter()
                            .flatten()
                            {
                                if old != new_seat_key
                                    && !stale_seats.contains(&old)
                                    && !guard.values().any(|e| e.seat_key == old)
                                {
                                    stale_seats.push(old);
                                }
                            }
                        }
                        for old_seat in stale_seats {
                            self.singbox.stop_by_key(&old_seat);
                        }
                        self.stop_wss_bridge(&key);
                        return Ok(proxy_url);
                    }

                    self.evict_anytls_and_stop(&key, prev_anytls_seat.as_ref(), false);
                    if !profile.fallback_wss_relay {
                        tracing::warn!(
                            seat_id = %profile.seat_id,
                            region = %profile.region,
                            "CAT returned anytls profile without fallback_wss_relay and sing-box binary is unavailable"
                        );
                        self.stop_wss_bridge(&key);
                        return Err(EnsureProxyError::Other(
                            "已分配专属固定出口节点，但内置出口组件未就绪，且服务端未允许使用备用通道"
                                .into(),
                        ));
                    }
                    tracing::warn!(
                        seat_id = %profile.seat_id,
                        region = %profile.region,
                        "CAT returned anytls profile but sing-box binary not found; falling back to WSS relay"
                    );
                    Some(Instant::now())
                }
                Ok(EgressProfileOutcome::WssRelayFallback) => {
                    // No anytls seat assigned, seat revoked, or older CAT server (404) -> stop any old sing-box child and use WSS relay bridge.
                    self.evict_anytls_and_stop(&key, prev_anytls_seat.as_ref(), false);
                    Some(Instant::now())
                }
                Err(EgressProfileError::NodeUnavailable { code, message }) => {
                    // STRICT FAIL-CLOSED: stop any cached child/bridge immediately across the region!
                    self.evict_anytls_and_stop(&key, prev_anytls_seat.as_ref(), true);
                    self.stop_wss_bridge(&key);
                    self.invalidate_region(
                        &normalized_gateway,
                        &token_trimmed,
                        normalized_region.as_deref(),
                    );
                    return Err(EnsureProxyError::NodeUnavailable { code, message });
                }
                Err(EgressProfileError::SeatForbidden { code, message, .. }) => {
                    // STRICT FAIL-CLOSED: stop sing-box + WSS bridge, invalidate cache, NEVER fall back
                    // to direct or wss_relay, and surface CAT's exact seat-policy message verbatim!
                    self.evict_anytls_and_stop(&key, prev_anytls_seat.as_ref(), true);
                    self.stop_wss_bridge(&key);
                    if let Some(ref sid) = normalized_seat_id {
                        self.invalidate_seat(&normalized_gateway, &token_trimmed, sid);
                    } else {
                        self.invalidate_region(
                            &normalized_gateway,
                            &token_trimmed,
                            normalized_region.as_deref(),
                        );
                    }
                    return Err(EnsureProxyError::SeatForbidden { code, message });
                }
                Err(EgressProfileError::AuthFailed { status, message }) => {
                    self.evict_anytls_and_stop(&key, prev_anytls_seat.as_ref(), true);
                    self.stop_wss_bridge(&key);
                    self.invalidate_region(&normalized_gateway, &token_trimmed, None);
                    return Err(EnsureProxyError::AuthFailed { status, message });
                }
                Err(other) => {
                    tracing::warn!(error = %other, "failed to fetch CAT egress profile");
                    self.evict_anytls_and_stop(&key, prev_anytls_seat.as_ref(), false);
                    self.stop_wss_bridge(&key);
                    return Err(EnsureProxyError::Other(sanitize_egress_user_error(
                        &other.to_string(),
                    )));
                }
            }
        } else {
            None
        };

        self.ensure_wss_bridge_inner(
            start_gen,
            start_inv,
            key,
            normalized_gateway,
            token_trimmed,
            normalized_region,
            normalized_slot,
            profile_checked_at,
        )
        .await
        .map_err(EnsureProxyError::Other)
    }

    /// Returns true if `proxy_url` is currently backed by a live embedded `sing-box` (`anytls`) child.
    pub fn is_anytls_proxy_url(&self, proxy_url: &str) -> bool {
        self.singbox.is_proxy_url_alive(proxy_url)
    }

    /// Directly ensure a loopback WSS relay bridge without re-querying `/market/api/egress/profile`.
    pub async fn ensure_wss_proxy(
        &self,
        gateway_url: &str,
        token: &str,
        region: Option<&str>,
        account_slot: Option<&str>,
    ) -> Result<String, String> {
        let start_gen = self.generation.load(Ordering::Acquire);
        let (key, normalized_gateway, normalized_region, _seat_id, token_trimmed, normalized_slot) =
            Self::prepare_key(gateway_url, token, region, None, account_slot)?;
        let start_inv = self.token_invalidation_epoch(&normalized_gateway, &key.token_sha256);
        self.ensure_wss_bridge_inner(
            start_gen,
            start_inv,
            key,
            normalized_gateway,
            token_trimmed,
            normalized_region,
            normalized_slot,
            None,
        )
        .await
    }

    #[allow(clippy::type_complexity)]
    fn prepare_key(
        gateway_url: &str,
        token: &str,
        region: Option<&str>,
        seat_id: Option<&str>,
        account_slot: Option<&str>,
    ) -> Result<
        (
            RelayKey,
            String,
            Option<String>,
            Option<String>,
            String,
            Option<String>,
        ),
        String,
    > {
        let normalized_gateway = validate_gateway_url(gateway_url)?;
        let normalized_region = normalize_region(region)?;
        let normalized_seat_id = normalize_seat_id(seat_id)?;
        let token_trimmed = token.trim();
        if token_trimmed.is_empty() {
            return Err("固定出口凭据不能为空".into());
        }
        HeaderValue::from_str(&format!("Bearer {token_trimmed}"))
            .map_err(|_| "固定出口凭据包含非法字符".to_string())?;
        let normalized_slot = account_slot
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);

        let token_sha256: [u8; 32] = Sha256::digest(token_trimmed.as_bytes()).into();
        let key = RelayKey {
            gateway_url: normalized_gateway.clone(),
            token_sha256,
            region: normalized_region.clone(),
            seat_id: normalized_seat_id.clone(),
            account_slot: normalized_slot.clone(),
        };
        Ok((
            key,
            normalized_gateway,
            normalized_region,
            normalized_seat_id,
            token_trimmed.to_owned(),
            normalized_slot,
        ))
    }

    #[allow(clippy::too_many_arguments)]
    async fn ensure_wss_bridge_inner(
        &self,
        start_gen: u64,
        start_inv: u64,
        key: RelayKey,
        normalized_gateway: String,
        token_trimmed: String,
        normalized_region: Option<String>,
        normalized_slot: Option<String>,
        profile_checked_at: Option<Instant>,
    ) -> Result<String, String> {
        {
            let mut guard = self.bridges.lock().unwrap_or_else(|e| e.into_inner());
            if self.generation.load(Ordering::Acquire) != start_gen
                || self.token_invalidation_epoch(&normalized_gateway, &key.token_sha256)
                    != start_inv
            {
                return Err("CAT 出口配置已变更，请重试".into());
            }
            if let Some(entry) = guard.get_mut(&key) {
                if !entry.accept_task.is_finished() {
                    if profile_checked_at.is_some() {
                        entry.profile_checked_at = profile_checked_at;
                    }
                    return Ok(entry.proxy_url.clone());
                }
            }
        }

        let listener = {
            #[cfg(not(test))]
            {
                match TcpListener::bind((
                    "127.0.0.1",
                    crate::singbox_engine::PREFERRED_LOCAL_PROXY_PORT,
                ))
                .await
                {
                    Ok(l) => l,
                    Err(_) => TcpListener::bind("127.0.0.1:0")
                        .await
                        .map_err(|e| format!("无法监听固定出口本机代理端口：{e}"))?,
                }
            }
            #[cfg(test)]
            {
                TcpListener::bind("127.0.0.1:0")
                    .await
                    .map_err(|e| format!("无法监听固定出口本机代理端口：{e}"))?
            }
        };
        let local_addr: SocketAddr = listener
            .local_addr()
            .map_err(|e| format!("无法获取固定出口本机代理地址：{e}"))?;
        let proxy_url = format!("http://{local_addr}");

        let mut guard = self.bridges.lock().unwrap_or_else(|e| e.into_inner());
        if self.generation.load(Ordering::Acquire) != start_gen
            || self.token_invalidation_epoch(&normalized_gateway, &key.token_sha256) != start_inv
        {
            drop(listener);
            return Err("CAT 出口配置已变更，请重试".into());
        }
        if let Some(entry) = guard.get_mut(&key) {
            if !entry.accept_task.is_finished() {
                if profile_checked_at.is_some() {
                    entry.profile_checked_at = profile_checked_at;
                }
                drop(listener);
                return Ok(entry.proxy_url.clone());
            }
        }

        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let cfg = Arc::new(BridgeConfig {
            gateway_url: normalized_gateway,
            token: token_trimmed,
            region: normalized_region,
            account_slot: normalized_slot,
        });
        let accept_task = tokio::spawn(run_bridge_listener(listener, cfg, shutdown_rx));

        guard.insert(
            key,
            BridgeEntry {
                proxy_url: proxy_url.clone(),
                shutdown: shutdown_tx,
                accept_task,
                profile_checked_at,
            },
        );
        Ok(proxy_url)
    }

    pub fn active_bridge_count(&self) -> usize {
        let wss_count = self
            .bridges
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .filter(|entry| !entry.accept_task.is_finished())
            .count();
        wss_count + self.singbox.active_count()
    }

    /// Return the active local CAT egress HTTP proxy if one is currently running.
    /// When `preferred_gateway` and `preferred_token` are supplied, strictly matches
    /// live proxies bound to that `(gateway_url, token)` first so terminal traffic
    /// never borrows a different account's override credentials.
    pub fn active_local_proxy(&self) -> Option<ActiveLocalProxy> {
        self.active_local_proxy_for(None, None)
    }

    pub fn active_local_proxy_for(
        &self,
        preferred_gateway: Option<&str>,
        preferred_token: Option<&str>,
    ) -> Option<ActiveLocalProxy> {
        let filter: Option<(String, [u8; 32])> = match (preferred_gateway, preferred_token) {
            (Some(gw), Some(tok)) => {
                let tok_trimmed = tok.trim();
                if tok_trimmed.is_empty() {
                    None
                } else {
                    validate_gateway_url(gw).ok().map(|norm_gw| {
                        let hash: [u8; 32] = Sha256::digest(tok_trimmed.as_bytes()).into();
                        (norm_gw, hash)
                    })
                }
            }
            _ => None,
        };

        if let Some((ref gw, token_sha256)) = filter {
            // 1. Check anytls_cache entries matching the user's global CAT credentials.
            {
                let guard = self.anytls_cache.lock().unwrap_or_else(|e| e.into_inner());
                let mut matched_fallback: Option<ActiveLocalProxy> = None;
                for (key, entry) in guard.iter() {
                    if key.gateway_url == *gw
                        && key.token_sha256 == token_sha256
                        && self.singbox.is_proxy_url_alive(&entry.proxy_url)
                    {
                        if let Some(sb) = self.singbox.active_proxy_snapshot_for_url(&entry.proxy_url) {
                            let is_dedicated = sb.tier.eq_ignore_ascii_case("dedicated");
                            let candidate = ActiveLocalProxy {
                                proxy_url: sb.proxy_url,
                                region: (!sb.region.trim().is_empty()).then_some(sb.region).or_else(|| key.region.clone()),
                                tier: (!sb.tier.trim().is_empty()).then_some(sb.tier),
                            };
                            if is_dedicated {
                                return Some(candidate);
                            }
                            if matched_fallback.is_none() {
                                matched_fallback = Some(candidate);
                            }
                        }
                    }
                }
                if matched_fallback.is_some() {
                    return matched_fallback;
                }
            }
            // 2. Check live WSS relay bridges matching the user's global CAT credentials.
            {
                let guard = self.bridges.lock().unwrap_or_else(|e| e.into_inner());
                for (key, entry) in guard.iter() {
                    if key.gateway_url == *gw
                        && key.token_sha256 == token_sha256
                        && !entry.accept_task.is_finished()
                    {
                        return Some(ActiveLocalProxy {
                            proxy_url: entry.proxy_url.clone(),
                            region: key.region.clone(),
                            tier: Some("shared".to_owned()),
                        });
                    }
                }
            }
            return None;
        }

        if let Some(sb) = self.singbox.active_proxy_snapshot() {
            let region = (!sb.region.trim().is_empty()).then_some(sb.region);
            let tier = (!sb.tier.trim().is_empty()).then_some(sb.tier);
            return Some(ActiveLocalProxy {
                proxy_url: sb.proxy_url,
                region,
                tier,
            });
        }
        let guard = self.bridges.lock().unwrap_or_else(|e| e.into_inner());
        for (key, entry) in guard.iter() {
            if !entry.accept_task.is_finished() {
                return Some(ActiveLocalProxy {
                    proxy_url: entry.proxy_url.clone(),
                    region: key.region.clone(),
                    tier: Some("shared".to_owned()),
                });
            }
        }
        None
    }

    /// Gracefully stop all local CAT relay listeners, embedded `sing-box` instances, and active tunnel tasks.
    pub fn shutdown(&self) {
        self.generation.fetch_add(1, Ordering::AcqRel);
        let mut guard = self.bridges.lock().unwrap_or_else(|e| e.into_inner());
        for (_, entry) in guard.drain() {
            let _ = entry.shutdown.send(true);
            entry.accept_task.abort();
        }
        self.anytls_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        self.invalidated_tokens
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        self.singbox.shutdown();
    }
}

impl Drop for CatRelayManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}
