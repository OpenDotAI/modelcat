//! Multi-account connection pool, sticky session affinity, cooldown engine,
//! `Retry-After` / Google RPC error delay parser, and SQLite state persistence.
//!
//! Designed as a standalone pure state machine decoupled from `connections.rs`
//! so callers pass lightweight [`PoolCandidate`] descriptors and receive RAII
//! [`LeaseGuard`] leases that automatically release `in_use` on cancellation.

use asale_client_core::pool::{
    PauseReason, UpstreamErrorKind, COOLDOWN_UNSUPPORTED_SECS, LANE_COOLDOWN_LADDER,
};
use asale_client_core::store::LocalStore;
use chrono::{DateTime, NaiveDateTime};
use reqwest::header::{HeaderMap, RETRY_AFTER};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;
use std::sync::{Arc, Mutex};

/// Sliding TTL for local sticky session affinity (30 minutes).
pub const STICKY_TTL_SECS: i64 = 1800;
/// Sliding TTL for CAT market multi-account sticky affinity (1 hour).
pub const MARKET_STICKY_TTL_SECS: i64 = 3600;
/// Hard upper bound on entries retained in the in-memory sticky session map.
pub const STICKY_MAX_ENTRIES: usize = 1024;
/// Maximum pre-stream failover attempts across distinct accounts.
pub const MAX_FAILOVER_ATTEMPTS: usize = 3;
/// Default rate-limit cooldown when upstream does not provide a reset instant (15 minutes).
pub const COOLDOWN_RATE_LIMIT_SECS: i64 = 900;
/// Maximum account-wide cooldown duration (1 hour); lane-level cooldowns keep the full upstream reset.
pub const ACCOUNT_COOLDOWN_CAP_SECS: i64 = 3600;
/// Escalating backoff ladder (seconds) for upstream 5xx / transport errors.
pub const SERVER_ERROR_BACKOFF: [i64; 3] = [30, 120, 600];
/// SQLite `settings` key storing serialized [`PoolAccountState`] entries.
pub const POOL_STATE_SETTING_KEY: &str = "node.connection_pool_state";

/// Standalone quota snapshot stored per account in the pool.
///
/// Re-exportable by `connections::antigravity` so `connection_pool.rs` stays
/// decoupled from connection storage definitions.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
pub struct PoolQuotaSnapshot {
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tier: Option<String>,
    #[serde(default)]
    pub model_resets: BTreeMap<String, i64>,
    #[serde(default)]
    pub remaining_fraction: BTreeMap<String, f64>,
}

/// Observed Codex subscription rolling-window quota usage (5h primary & 7d secondary).
///
/// Used exclusively to enforce the seller's market-order watermark (`QuotaGuardConfig`)
/// while never blocking local personal calls.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
pub struct CodexQuotaSnapshot {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary_used_percent: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary_reset_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_used_percent: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_reset_at: Option<i64>,
    #[serde(default)]
    pub observed_at: i64,
}

impl CodexQuotaSnapshot {
    /// Effective 5h window usage percentage at `now`.
    /// Once `now >= primary_reset_at`, the window has rolled over and resets to `0.0%`.
    pub fn effective_primary_used_percent(&self, now: i64) -> Option<f64> {
        let pct = self.primary_used_percent?;
        if !pct.is_finite() {
            return None;
        }
        if self.primary_reset_at.is_some_and(|reset| now >= reset) {
            return Some(0.0);
        }
        Some(pct.clamp(0.0, 100.0))
    }

    /// Effective 7d window usage percentage at `now`.
    /// Once `now >= secondary_reset_at`, the window has rolled over and resets to `0.0%`.
    pub fn effective_secondary_used_percent(&self, now: i64) -> Option<f64> {
        let pct = self.secondary_used_percent?;
        if !pct.is_finite() {
            return None;
        }
        if self.secondary_reset_at.is_some_and(|reset| now >= reset) {
            return Some(0.0);
        }
        Some(pct.clamp(0.0, 100.0))
    }

    pub fn effective_primary_reset_at(&self, now: i64) -> Option<i64> {
        self.primary_reset_at.filter(|&reset| reset > now)
    }

    pub fn effective_secondary_reset_at(&self, now: i64) -> Option<i64> {
        self.secondary_reset_at.filter(|&reset| reset > now)
    }

    /// Whether either window has reached or exceeded the seller's self-use reserve watermark.
    pub fn is_reserved(&self, guard: &crate::config::QuotaGuardConfig, now: i64) -> bool {
        if !guard.enabled {
            return false;
        }
        let primary_hit = self
            .effective_primary_used_percent(now)
            .is_some_and(|pct| pct >= f64::from(guard.max_5h_used_percent));
        let secondary_hit = self
            .effective_secondary_used_percent(now)
            .is_some_and(|pct| pct >= f64::from(guard.max_7d_used_percent));
        primary_hit || secondary_hit
    }

    /// Merge newer observed window readings without clobbering an unreported window.
    pub fn merge(&mut self, incoming: CodexQuotaSnapshot) {
        if let Some(pct) = incoming.primary_used_percent.filter(|p| p.is_finite()) {
            self.primary_used_percent = Some(pct.clamp(0.0, 100.0));
            self.primary_reset_at = incoming
                .primary_reset_at
                .or_else(|| self.primary_reset_at.filter(|&r| r > incoming.observed_at));
        } else if incoming.primary_reset_at.is_some() {
            self.primary_reset_at = incoming.primary_reset_at;
        }
        if let Some(pct) = incoming.secondary_used_percent.filter(|p| p.is_finite()) {
            self.secondary_used_percent = Some(pct.clamp(0.0, 100.0));
            self.secondary_reset_at = incoming
                .secondary_reset_at
                .or_else(|| self.secondary_reset_at.filter(|&r| r > incoming.observed_at));
        } else if incoming.secondary_reset_at.is_some() {
            self.secondary_reset_at = incoming.secondary_reset_at;
        }
        self.observed_at = self.observed_at.max(incoming.observed_at);
    }

    /// Strip windows whose `reset_at` is already in the past (at or before `now`),
    /// or whose rolling window has elapsed when no explicit `reset_at` was reported.
    ///
    /// Returns `None` if no fresh (non-expired) window reading remains.
    pub fn prune_expired(mut self, now: i64) -> Option<Self> {
        const PRIMARY_MAX_AGE_SECS: i64 = 5 * 3600;
        const SECONDARY_MAX_AGE_SECS: i64 = 7 * 86_400;

        let primary_expired = self.primary_reset_at.is_some_and(|reset| reset <= now)
            || (self.primary_reset_at.is_none()
                && self.observed_at > 0
                && now.saturating_sub(self.observed_at) >= PRIMARY_MAX_AGE_SECS);
        if primary_expired || self.primary_used_percent.is_some_and(|p| !p.is_finite()) {
            self.primary_used_percent = None;
            self.primary_reset_at = None;
        }

        let secondary_expired = self.secondary_reset_at.is_some_and(|reset| reset <= now)
            || (self.secondary_reset_at.is_none()
                && self.observed_at > 0
                && now.saturating_sub(self.observed_at) >= SECONDARY_MAX_AGE_SECS);
        if secondary_expired || self.secondary_used_percent.is_some_and(|p| !p.is_finite()) {
            self.secondary_used_percent = None;
            self.secondary_reset_at = None;
        }

        if self.primary_used_percent.is_none()
            && self.secondary_used_percent.is_none()
            && self.primary_reset_at.is_none()
            && self.secondary_reset_at.is_none()
        {
            None
        } else {
            Some(self)
        }
    }

    /// JSON view with reset-expired windows automatically normalised to `0.0`.
    pub fn effective_view(&self, now: i64) -> Value {
        json!({
            "primary_used_percent": self.effective_primary_used_percent(now),
            "primary_reset_at": self.effective_primary_reset_at(now),
            "secondary_used_percent": self.effective_secondary_used_percent(now),
            "secondary_reset_at": self.effective_secondary_reset_at(now),
            "observed_at": self.observed_at,
        })
    }
}

/// Lightweight routing descriptor for a connection participating in the pool.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PoolCandidate {
    pub id: String,
    pub label: String,
    pub protocol: String,
    pub models: Vec<String>,
    pub enabled: bool,
    /// Lower value means higher priority (e.g., `0` = Antigravity OAuth, `1` = GeminiApiKey).
    pub priority: u8,
}

impl PoolCandidate {
    /// Whether this candidate advertises `model` (ignoring any leading `models/` prefix).
    pub fn serves_model(&self, model: &str) -> bool {
        let target = normalize_model(model);
        self.models.iter().any(|m| normalize_model(m) == target)
    }
}

/// Per-`(connection, model)` serving and cooldown state.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct PoolLaneState {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cooldown_until: Option<i64>,
    /// Serialized [`PauseReason::as_str`] value when paused.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paused: Option<String>,
    /// Unix seconds when a self-clearing pause expires; `0` means manual/operator action required.
    #[serde(default)]
    pub resume_at: i64,
    #[serde(default)]
    pub fail_streak: u32,
    #[serde(default)]
    pub last_error: String,
}

impl PoolLaneState {
    /// Parse `paused` into a structured [`PauseReason`], if recognized.
    pub fn pause_reason(&self) -> Option<PauseReason> {
        self.paused.as_deref().and_then(PauseReason::parse)
    }

    /// The active pause reason in effect at `now`, if any.
    ///
    /// Self-clearing pauses (`RateLimit`, `Quota`, `Unsupported`) expire automatically
    /// once `now >= resume_at`.
    pub fn pause_at(&self, now: i64) -> Option<PauseReason> {
        match self.pause_reason() {
            Some(r) if r.requires_user() || self.resume_at == 0 || self.resume_at > now => Some(r),
            _ => None,
        }
    }

    /// Whether an unrecognized custom pause string is still holding this lane at `now`.
    fn has_unknown_active_pause(&self, now: i64) -> bool {
        self.paused.is_some()
            && self.pause_reason().is_none()
            && (self.resume_at == 0 || self.resume_at > now)
    }

    /// Whether this lane is actively cooling at `now`.
    pub fn is_cooling(&self, now: i64) -> bool {
        self.cooldown_until.is_some_and(|until| until > now)
    }

    /// Whether this lane can serve traffic at `now`.
    pub fn is_available(&self, now: i64) -> bool {
        self.pause_at(now).is_none()
            && !self.has_unknown_active_pause(now)
            && !self.is_cooling(now)
    }

    /// Whether this lane requires operator intervention before serving again.
    fn requires_manual_clear(&self, now: i64) -> bool {
        if let Some(r) = self.pause_at(now) {
            return r.requires_user() || self.resume_at == 0;
        }
        self.has_unknown_active_pause(now) && self.resume_at == 0
    }

    /// The unix timestamp when this lane becomes automatically servable again, if currently blocked
    /// by a self-clearing cooldown or pause.
    fn auto_ready_at(&self, now: i64) -> Option<i64> {
        let cd = self.cooldown_until.filter(|t| *t > now);
        let pause_until = match self.pause_at(now) {
            Some(r) if !r.requires_user() && self.resume_at > now => Some(self.resume_at),
            _ if self.has_unknown_active_pause(now) && self.resume_at > now => Some(self.resume_at),
            _ => None,
        };
        match (cd, pause_until) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (a, b) => a.or(b),
        }
    }
}

/// Per-connection runtime and persisted pool state.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
pub struct PoolAccountState {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_cooldown_until: Option<i64>,
    #[serde(default)]
    pub auth_failed: bool,
    #[serde(default)]
    pub last_used: i64,
    #[serde(skip)]
    pub in_use: u32,
    #[serde(skip)]
    last_use_seq: u64,
    #[serde(default)]
    pub lanes: BTreeMap<String, PoolLaneState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quota_snapshot: Option<PoolQuotaSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub codex_quota: Option<CodexQuotaSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub claude_quota: Option<CodexQuotaSnapshot>,
}

impl PoolAccountState {
    fn is_account_cooling(&self, now: i64) -> bool {
        self.account_cooldown_until.is_some_and(|until| until > now)
    }

    fn is_lane_eligible(&self, model: &str, now: i64) -> bool {
        if self.auth_failed || self.is_account_cooling(now) {
            return false;
        }
        self.lanes
            .get(model)
            .is_none_or(|lane| lane.is_available(now))
    }
}

/// Sticky affinity binding a `(session_key, model)` pair to a specific connection.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StickyEntry {
    pub connection_id: String,
    pub expires_at: i64,
}

#[derive(Default)]
struct PoolInner {
    accounts: BTreeMap<String, PoolAccountState>,
    /// Keyed by `(session_key, normalized_model)`.
    sticky: HashMap<(String, String), StickyEntry>,
    /// Monotonic counter breaking ties when multiple acquires happen in the same unix second.
    use_seq: u64,
}

impl PoolInner {
    fn put_sticky_with_ttl(
        &mut self,
        session_key: &str,
        model: &str,
        conn_id: &str,
        ttl_secs: i64,
        now: i64,
    ) {
        let ttl = ttl_secs.max(1);
        let key = (session_key.to_string(), model.to_string());
        let entry = StickyEntry {
            connection_id: conn_id.to_string(),
            expires_at: now.saturating_add(ttl),
        };
        if self.sticky.contains_key(&key) {
            self.sticky.insert(key, entry);
            return;
        }
        if self.sticky.len() >= STICKY_MAX_ENTRIES {
            // First drop expired entries.
            self.sticky.retain(|_, v| v.expires_at > now);
            // If still at capacity, evict the soonest-to-expire entry (deterministic tie-break).
            while self.sticky.len() >= STICKY_MAX_ENTRIES {
                let oldest_key = self
                    .sticky
                    .iter()
                    .min_by(|(ka, va), (kb, vb)| va.expires_at.cmp(&vb.expires_at).then_with(|| ka.cmp(kb)))
                    .map(|(k, _)| k.clone());
                match oldest_key {
                    Some(k) => {
                        self.sticky.remove(&k);
                    }
                    None => break,
                }
            }
        }
        self.sticky.insert(key, entry);
    }
}

/// Multi-account connection pool with sticky session affinity, priority + LRU selection,
/// lane/account cooldowns, and SQLite state persistence.
pub struct ConnectionPool {
    inner: Arc<Mutex<PoolInner>>,
    store: Mutex<Option<Arc<LocalStore>>>,
    persist_lock: Arc<tokio::sync::Mutex<()>>,
}

impl Default for ConnectionPool {
    fn default() -> Self {
        Self::new()
    }
}

/// RAII lease guard returned by [`ConnectionPool::acquire`].
///
/// Automatically decrements `in_use` on [`Drop`] if neither [`ConnectionPool::record_success`]
/// nor [`ConnectionPool::record_error`] was called (e.g., cancelled or dropped requests).
pub struct LeaseGuard {
    pool: Arc<ConnectionPool>,
    pub connection_id: String,
    pub model: String,
    settled: bool,
}

impl LeaseGuard {
    /// Whether this lease has already been settled via `record_success` or `record_error`.
    pub fn is_settled(&self) -> bool {
        self.settled
    }
}

impl fmt::Debug for LeaseGuard {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("LeaseGuard")
            .field("connection_id", &self.connection_id)
            .field("model", &self.model)
            .field("settled", &self.settled)
            .finish()
    }
}

impl Drop for LeaseGuard {
    fn drop(&mut self) {
        if !self.settled {
            self.settled = true;
            let mut inner = self.pool.lock_inner();
            if let Some(acct) = inner.accounts.get_mut(&self.connection_id) {
                acct.in_use = acct.in_use.saturating_sub(1);
            }
        }
    }
}

impl ConnectionPool {
    /// Create an empty in-memory connection pool.
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(PoolInner::default())),
            store: Mutex::new(None),
            persist_lock: Arc::new(tokio::sync::Mutex::new(())),
        }
    }

    /// Attach a [`LocalStore`] so quota snapshot updates automatically persist to disk.
    pub fn attach_store(&self, store: Arc<LocalStore>) {
        *self.store.lock().unwrap_or_else(|e| e.into_inner()) = Some(store);
    }

    fn lock_inner(&self) -> std::sync::MutexGuard<'_, PoolInner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    async fn persist_inner_to_store(
        inner: &Arc<Mutex<PoolInner>>,
        persist_lock: &Arc<tokio::sync::Mutex<()>>,
        store: &LocalStore,
    ) -> anyhow::Result<()> {
        let _guard = persist_lock.lock().await;
        let snapshot = {
            let guard = inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.accounts.clone()
        };
        let encoded = serde_json::to_string(&snapshot)?;
        store.set_setting(POOL_STATE_SETTING_KEY, &encoded).await?;
        Ok(())
    }

    fn schedule_background_persist(&self) {
        let store = self
            .store
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let Some(store) = store else {
            return;
        };
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let inner = Arc::clone(&self.inner);
        let persist_lock = Arc::clone(&self.persist_lock);
        handle.spawn(async move {
            if let Err(err) = Self::persist_inner_to_store(&inner, &persist_lock, &store).await {
                tracing::debug!(error = %err, "background connection_pool persist failed");
            }
        });
    }

    /// Load previously persisted [`PoolAccountState`] map from SQLite `settings`,
    /// discarding stale `codex_quota` windows whose `reset_at` is already in the past.
    pub async fn load_persisted(&self, store: &LocalStore) -> anyhow::Result<()> {
        self.load_persisted_at(store, crate::state::now()).await
    }

    /// Deterministic variant of [`Self::load_persisted`] evaluating staleness at `now`.
    pub async fn load_persisted_at(&self, store: &LocalStore, now: i64) -> anyhow::Result<()> {
        let Some(raw) = store.get_setting(POOL_STATE_SETTING_KEY).await? else {
            return Ok(());
        };
        if raw.trim().is_empty() {
            return Ok(());
        }
        let mut loaded: BTreeMap<String, PoolAccountState> = serde_json::from_str(&raw)?;
        for acct in loaded.values_mut() {
            acct.in_use = 0;
            acct.last_use_seq = 0;
            acct.codex_quota = acct.codex_quota.take().and_then(|q| q.prune_expired(now));
            acct.claude_quota = acct.claude_quota.take().and_then(|q| q.prune_expired(now));
        }
        let mut inner = self.lock_inner();
        inner.accounts = loaded;
        Ok(())
    }

    /// Persist the current [`PoolAccountState`] map to SQLite `settings`.
    pub async fn persist_state(&self, store: &LocalStore) -> anyhow::Result<()> {
        Self::persist_inner_to_store(&self.inner, &self.persist_lock, store).await
    }

    /// Acquire a connection lease for `model`.
    ///
    /// Selection precedence:
    /// 1. If `pinned_conn_id` is `Some(id)`, ONLY that candidate is considered (no rotation).
    /// 2. Else if `session_key` hits an unexpired sticky entry whose candidate is eligible and not
    ///    in `exclude`, reuse it and refresh its sliding TTL.
    /// 3. Else choose the highest-priority (lowest `priority`), least-recently-used eligible
    ///    candidate not in `exclude`.
    ///
    /// Increments `in_use` and returns an RAII [`LeaseGuard`] that releases `in_use` on drop if
    /// not explicitly settled.
    pub fn acquire(
        self: &Arc<Self>,
        candidates: &[PoolCandidate],
        model: &str,
        session_key: Option<&str>,
        pinned_conn_id: Option<&str>,
        exclude: &HashSet<String>,
        now: i64,
    ) -> Option<(PoolCandidate, LeaseGuard)> {
        self.acquire_with_ttl(
            candidates,
            model,
            session_key,
            pinned_conn_id,
            exclude,
            STICKY_TTL_SECS,
            now,
        )
    }

    /// Acquire a connection lease for `model` with an explicit sticky affinity TTL (`ttl_secs`).
    #[allow(clippy::too_many_arguments)]
    pub fn acquire_with_ttl(
        self: &Arc<Self>,
        candidates: &[PoolCandidate],
        model: &str,
        session_key: Option<&str>,
        pinned_conn_id: Option<&str>,
        exclude: &HashSet<String>,
        ttl_secs: i64,
        now: i64,
    ) -> Option<(PoolCandidate, LeaseGuard)> {
        let norm_model = normalize_model(model);
        let session = session_key.map(str::trim).filter(|s| !s.is_empty());

        let mut inner = self.lock_inner();

        let is_eligible = |c: &PoolCandidate, accounts: &BTreeMap<String, PoolAccountState>| -> bool {
            if !c.enabled || exclude.contains(&c.id) || !c.serves_model(norm_model) {
                return false;
            }
            accounts
                .get(&c.id)
                .is_none_or(|acct| acct.is_lane_eligible(norm_model, now))
        };

        // 1. Pinned connection: strict single-account routing with zero failover rotation.
        if let Some(pin) = pinned_conn_id {
            let cand = candidates
                .iter()
                .find(|c| c.id == pin && is_eligible(c, &inner.accounts))?
                .clone();
            inner.use_seq = inner.use_seq.wrapping_add(1);
            let seq = inner.use_seq;
            let acct = inner.accounts.entry(cand.id.clone()).or_default();
            acct.in_use = acct.in_use.saturating_add(1);
            acct.last_used = now;
            acct.last_use_seq = seq;
            return Some((
                cand.clone(),
                LeaseGuard {
                    pool: Arc::clone(self),
                    connection_id: cand.id,
                    model: norm_model.to_string(),
                    settled: false,
                },
            ));
        }

        // 2. Sticky session affinity lookup (automatically evicts expired or ineligible entries).
        let mut chosen_idx: Option<usize> = None;
        if let Some(sk) = session {
            let key = (sk.to_string(), norm_model.to_string());
            let mut should_evict = false;
            if let Some(entry) = inner.sticky.get(&key) {
                if entry.expires_at > now {
                    if let Some(idx) = candidates
                        .iter()
                        .position(|c| c.id == entry.connection_id && is_eligible(c, &inner.accounts))
                    {
                        chosen_idx = Some(idx);
                    } else {
                        should_evict = true;
                    }
                } else {
                    should_evict = true;
                }
            }
            if should_evict {
                inner.sticky.remove(&key);
            }
        }

        // 3. Priority + LRU RoundRobin fallback.
        if chosen_idx.is_none() {
            let mut best: Option<(usize, (u8, i64, u64, u32))> = None;
            for (idx, c) in candidates.iter().enumerate() {
                if !is_eligible(c, &inner.accounts) {
                    continue;
                }
                let (last_used, last_seq, in_use) = inner
                    .accounts
                    .get(&c.id)
                    .map(|a| (a.last_used, a.last_use_seq, a.in_use))
                    .unwrap_or((0, 0, 0));
                let rank = (c.priority, last_used, last_seq, in_use);
                match best {
                    None => best = Some((idx, rank)),
                    Some((_, best_rank)) if rank < best_rank => best = Some((idx, rank)),
                    _ => {}
                }
            }
            chosen_idx = best.map(|(idx, _)| idx);
        }

        let cand = candidates[chosen_idx?].clone();
        inner.use_seq = inner.use_seq.wrapping_add(1);
        let seq = inner.use_seq;
        let acct = inner.accounts.entry(cand.id.clone()).or_default();
        acct.in_use = acct.in_use.saturating_add(1);
        acct.last_used = now;
        acct.last_use_seq = seq;

        if let Some(sk) = session {
            inner.put_sticky_with_ttl(sk, norm_model, &cand.id, ttl_secs, now);
        }

        Some((
            cand.clone(),
            LeaseGuard {
                pool: Arc::clone(self),
                connection_id: cand.id,
                model: norm_model.to_string(),
                settled: false,
            },
        ))
    }

    /// Settle a lease as successful: release `in_use`, reset lane failure streak and
    /// transient cooldowns, and refresh sticky session affinity (if `session_key` is present).
    pub fn record_success(&self, guard: &mut LeaseGuard, session_key: Option<&str>, now: i64) {
        self.record_success_with_ttl(guard, session_key, STICKY_TTL_SECS, now);
    }

    /// Settle a lease as successful and refresh sticky affinity with an explicit `ttl_secs`.
    pub fn record_success_with_ttl(
        &self,
        guard: &mut LeaseGuard,
        session_key: Option<&str>,
        ttl_secs: i64,
        now: i64,
    ) {
        let mut inner = self.lock_inner();
        let acct = inner
            .accounts
            .entry(guard.connection_id.clone())
            .or_default();
        if !guard.settled {
            acct.in_use = acct.in_use.saturating_sub(1);
            guard.settled = true;
        }
        acct.last_used = now;
        acct.account_cooldown_until = None;

        let lane = acct.lanes.entry(guard.model.clone()).or_default();
        lane.fail_streak = 0;
        lane.cooldown_until = None;
        lane.last_error.clear();
        if lane.pause_reason().is_some_and(|r| !r.requires_user()) {
            lane.paused = None;
            lane.resume_at = 0;
        }

        if let Some(sk) = session_key.map(str::trim).filter(|s| !s.is_empty()) {
            inner.put_sticky_with_ttl(sk, &guard.model, &guard.connection_id, ttl_secs, now);
        }
    }

    /// Settle a lease as failed, apply cooldown/pause rules matching `asale_client_core::pool`,
    /// and evict sticky entries pointing to this `(connection_id, model)`.
    ///
    /// Rules:
    /// - `RateLimited { reset_at }`: lane cools until `until = reset_at.unwrap_or(now + 900)`;
    ///   account cools until `min(until, now + 3600)` unless `detail` indicates a model-scoped
    ///   quota exhaustion (in which case only the lane cools with `PauseReason::Quota`).
    /// - `ServerError`: when `handed_off == true`, applies a short `30s` lane cooldown without
    ///   advancing `fail_streak`; otherwise climbs `[30, 120, 600]` by `fail_streak`.
    /// - `AuthFailed`: sets `auth_failed = true` and pauses all lanes of the account until
    ///   [`ConnectionPool::clear_auth_failure`] is called.
    pub fn record_error(
        &self,
        guard: &mut LeaseGuard,
        kind: UpstreamErrorKind,
        detail: &str,
        handed_off: bool,
        now: i64,
    ) {
        let mut inner = self.lock_inner();
        let acct = inner
            .accounts
            .entry(guard.connection_id.clone())
            .or_default();
        if !guard.settled {
            acct.in_use = acct.in_use.saturating_sub(1);
            guard.settled = true;
        }

        match kind {
            UpstreamErrorKind::RateLimited { reset_at } => {
                let until = reset_at
                    .filter(|r| *r > now)
                    .unwrap_or_else(|| now.saturating_add(COOLDOWN_RATE_LIMIT_SECS));
                let model_scoped = is_model_scoped_quota(detail);
                if !model_scoped {
                    let account_until = until.min(now.saturating_add(ACCOUNT_COOLDOWN_CAP_SECS));
                    acct.account_cooldown_until =
                        Some(account_until.max(acct.account_cooldown_until.unwrap_or(0)));
                }
                let lane = acct.lanes.entry(guard.model.clone()).or_default();
                lane.last_error = detail.to_string();
                let reason = if model_scoped {
                    PauseReason::Quota
                } else {
                    PauseReason::RateLimit
                };
                lane.paused = Some(reason.as_str().to_string());
                lane.resume_at = until;
                lane.cooldown_until = Some(until);
            }
            UpstreamErrorKind::ServerError => {
                let lane = acct.lanes.entry(guard.model.clone()).or_default();
                lane.last_error = detail.to_string();
                if handed_off {
                    let handoff_until = now.saturating_add(SERVER_ERROR_BACKOFF[0]);
                    lane.cooldown_until = Some(lane.cooldown_until.unwrap_or(0).max(handoff_until));
                } else {
                    lane.fail_streak = lane.fail_streak.saturating_add(1);
                    let rung = (lane.fail_streak as usize)
                        .saturating_sub(1)
                        .min(SERVER_ERROR_BACKOFF.len() - 1);
                    lane.cooldown_until = Some(now.saturating_add(SERVER_ERROR_BACKOFF[rung]));
                }
            }
            UpstreamErrorKind::AuthFailed => {
                acct.auth_failed = true;
                acct.lanes.entry(guard.model.clone()).or_default();
                for lane in acct.lanes.values_mut() {
                    lane.paused = Some(PauseReason::Auth.as_str().to_string());
                    lane.resume_at = 0;
                }
                if let Some(lane) = acct.lanes.get_mut(&guard.model) {
                    lane.last_error = detail.to_string();
                }
            }
            UpstreamErrorKind::Blocked => {
                let lane = acct.lanes.entry(guard.model.clone()).or_default();
                lane.last_error = detail.to_string();
                lane.fail_streak = lane.fail_streak.saturating_add(1);
                match LANE_COOLDOWN_LADDER.get((lane.fail_streak as usize).saturating_sub(1)) {
                    Some(secs) => {
                        lane.cooldown_until = Some(now.saturating_add(*secs));
                    }
                    None => {
                        lane.paused = Some(PauseReason::Blocked.as_str().to_string());
                        lane.resume_at = 0;
                        lane.cooldown_until = None;
                    }
                }
            }
            UpstreamErrorKind::Unsupported => {
                let until = now.saturating_add(COOLDOWN_UNSUPPORTED_SECS);
                let lane = acct.lanes.entry(guard.model.clone()).or_default();
                lane.last_error = detail.to_string();
                lane.paused = Some(PauseReason::Unsupported.as_str().to_string());
                lane.resume_at = until;
            }
            UpstreamErrorKind::ClientUnsupported => {
                acct.lanes.entry(guard.model.clone()).or_default();
                for lane in acct.lanes.values_mut() {
                    lane.paused = Some(PauseReason::ClientUnsupported.as_str().to_string());
                    lane.resume_at = 0;
                    lane.last_error = detail.to_string();
                }
            }
        }

        // Evict sticky entries referencing this failed connection/model.
        if matches!(
            kind,
            UpstreamErrorKind::AuthFailed | UpstreamErrorKind::ClientUnsupported
        ) {
            inner
                .sticky
                .retain(|_, entry| entry.connection_id != guard.connection_id);
        } else {
            inner
                .sticky
                .retain(|(_, m), entry| !(entry.connection_id == guard.connection_id && m == &guard.model));
        }
    }

    /// Explicitly record a quota-exhausted error with caller-specified scope (`model_scoped`).
    ///
    /// - When `model_scoped == true`: cools only the failing lane (`PauseReason::Quota`) without
    ///   applying an account-wide cooldown.
    /// - When `model_scoped == false`: cools both the lane (`until`) and the account
    ///   (`min(until, now + ACCOUNT_COOLDOWN_CAP_SECS)`).
    pub fn record_quota_exhausted(
        &self,
        guard: &mut LeaseGuard,
        reset_at: Option<i64>,
        detail: &str,
        model_scoped: bool,
        now: i64,
    ) {
        let mut inner = self.lock_inner();
        let acct = inner
            .accounts
            .entry(guard.connection_id.clone())
            .or_default();
        if !guard.settled {
            acct.in_use = acct.in_use.saturating_sub(1);
            guard.settled = true;
        }
        let until = reset_at
            .filter(|r| *r > now)
            .unwrap_or_else(|| now.saturating_add(COOLDOWN_RATE_LIMIT_SECS));
        if !model_scoped {
            let account_until = until.min(now.saturating_add(ACCOUNT_COOLDOWN_CAP_SECS));
            acct.account_cooldown_until =
                Some(account_until.max(acct.account_cooldown_until.unwrap_or(0)));
        }
        let lane = acct.lanes.entry(guard.model.clone()).or_default();
        lane.last_error = detail.to_string();
        lane.paused = Some(PauseReason::Quota.as_str().to_string());
        lane.resume_at = until;
        lane.cooldown_until = Some(until);

        inner
            .sticky
            .retain(|(_, m), entry| !(entry.connection_id == guard.connection_id && m == &guard.model));
    }

    /// Clear `auth_failed` and release all `Auth`-paused lanes for `conn_id` after re-auth/refresh.
    pub fn clear_auth_failure(&self, conn_id: &str) {
        let mut inner = self.lock_inner();
        let Some(acct) = inner.accounts.get_mut(conn_id) else {
            return;
        };
        acct.auth_failed = false;
        for lane in acct.lanes.values_mut() {
            if lane.pause_reason() == Some(PauseReason::Auth) {
                *lane = PoolLaneState::default();
            }
        }
    }

    /// Store or update the cached quota snapshot for `conn_id`.
    pub fn update_quota_snapshot(&self, conn_id: &str, snapshot: PoolQuotaSnapshot) {
        let mut inner = self.lock_inner();
        let acct = inner.accounts.entry(conn_id.to_string()).or_default();
        acct.quota_snapshot = Some(snapshot);
    }

    /// Merge and store the latest observed Codex rolling-window quota snapshot for `conn_id`.
    pub fn update_codex_quota(&self, conn_id: &str, snapshot: CodexQuotaSnapshot) {
        if snapshot.primary_used_percent.is_none()
            && snapshot.secondary_used_percent.is_none()
            && snapshot.primary_reset_at.is_none()
            && snapshot.secondary_reset_at.is_none()
        {
            return;
        }
        let changed = {
            let mut inner = self.lock_inner();
            let acct = inner.accounts.entry(conn_id.to_string()).or_default();
            let before = acct.codex_quota.clone();
            match acct.codex_quota.as_mut() {
                Some(existing) => existing.merge(snapshot),
                None => {
                    let mut fresh = CodexQuotaSnapshot::default();
                    fresh.merge(snapshot);
                    acct.codex_quota = Some(fresh);
                }
            }
            acct.codex_quota != before
        };
        if changed {
            self.schedule_background_persist();
        }
    }

    /// Read the latest observed Codex rolling-window quota snapshot for `conn_id`.
    pub fn codex_quota(&self, conn_id: &str) -> Option<CodexQuotaSnapshot> {
        self.lock_inner()
            .accounts
            .get(conn_id)
            .and_then(|a| a.codex_quota.clone())
    }

    /// Merge and store the latest observed Claude OAuth rolling-window (5h/7d) quota snapshot.
    pub fn update_claude_quota(&self, conn_id: &str, snapshot: CodexQuotaSnapshot) {
        if snapshot.primary_used_percent.is_none()
            && snapshot.secondary_used_percent.is_none()
            && snapshot.primary_reset_at.is_none()
            && snapshot.secondary_reset_at.is_none()
        {
            return;
        }
        let changed = {
            let mut inner = self.lock_inner();
            let acct = inner.accounts.entry(conn_id.to_string()).or_default();
            let before = acct.claude_quota.clone();
            match acct.claude_quota.as_mut() {
                Some(existing) => existing.merge(snapshot),
                None => {
                    let mut fresh = CodexQuotaSnapshot::default();
                    fresh.merge(snapshot);
                    acct.claude_quota = Some(fresh);
                }
            }
            acct.claude_quota != before
        };
        if changed {
            self.schedule_background_persist();
        }
    }

    /// Read the latest observed Claude OAuth rolling-window quota snapshot for `conn_id`.
    pub fn claude_quota(&self, conn_id: &str) -> Option<CodexQuotaSnapshot> {
        self.lock_inner()
            .accounts
            .get(conn_id)
            .and_then(|a| a.claude_quota.clone())
    }

    /// Returns `true` when `guard.enabled` and `conn_id`'s observed Codex 5h or 7d usage has
    /// reached or exceeded the seller's market watermark (taking window reset expiry into account).
    ///
    /// Strictly for CAT market sales — NEVER used to block local user calls.
    pub fn is_market_quota_reserved(
        &self,
        conn_id: &str,
        guard: &crate::config::QuotaGuardConfig,
        now: i64,
    ) -> bool {
        if !guard.enabled {
            return false;
        }
        self.lock_inner()
            .accounts
            .get(conn_id)
            .and_then(|a| a.codex_quota.as_ref())
            .is_some_and(|q| q.is_reserved(guard, now))
    }

    /// Return the earliest unix timestamp (`> now`) at which any matching enabled candidate will
    /// automatically recover from cooldown/pause.
    ///
    /// Returns `None` if:
    /// - No enabled candidate serves `model`, OR
    /// - At least one matching enabled candidate is already available right now, OR
    /// - All matching enabled candidates require manual recovery (e.g. `auth_failed`).
    pub fn earliest_resume_at(
        &self,
        candidates: &[PoolCandidate],
        model: &str,
        now: i64,
    ) -> Option<i64> {
        let norm_model = normalize_model(model);
        let inner = self.lock_inner();

        let mut earliest: Option<i64> = None;
        for c in candidates {
            if !c.enabled || !c.serves_model(norm_model) {
                continue;
            }
            let Some(acct) = inner.accounts.get(&c.id) else {
                // Fresh account with no state -> immediately available.
                return None;
            };
            if acct.auth_failed {
                continue;
            }
            let lane = acct.lanes.get(norm_model);
            if lane.is_some_and(|l| l.requires_manual_clear(now)) {
                continue;
            }
            let acct_until = acct.account_cooldown_until.filter(|t| *t > now);
            let lane_until = lane.and_then(|l| l.auto_ready_at(now));
            let ready_at = match (acct_until, lane_until) {
                (Some(a), Some(b)) => Some(a.max(b)),
                (a, b) => a.or(b),
            };
            match ready_at {
                None => return None, // Immediately available.
                Some(t) => {
                    earliest = Some(earliest.map_or(t, |cur| cur.min(t)));
                }
            }
        }
        earliest
    }

    /// Return the relative `Retry-After` delay in seconds (`>= 1`) until the earliest cooling
    /// candidate serving `model` becomes available again.
    ///
    /// Returns `None` if a candidate is currently available, no enabled candidate serves `model`,
    /// or all matching candidates require manual intervention (e.g., `auth_failed`).
    pub fn earliest_retry_after(
        &self,
        candidates: &[PoolCandidate],
        model: &str,
        now: i64,
    ) -> Option<i64> {
        self.earliest_resume_at(candidates, model, now)
            .map(|until| (until - now).max(1))
    }

    /// Snapshot live pool state for `/api/pool/status` and UI diagnostics.
    pub fn status_snapshot(&self, candidates: &[PoolCandidate], now: i64) -> Value {
        let inner = self.lock_inner();
        let active_sticky = inner.sticky.values().filter(|e| e.expires_at > now).count();

        let accounts: Vec<Value> = candidates
            .iter()
            .map(|c| {
                let acct = inner.accounts.get(&c.id);
                let auth_failed = acct.is_some_and(|a| a.auth_failed);
                let acct_cd = acct.and_then(|a| a.account_cooldown_until.filter(|t| *t > now));
                let acct_status = if !c.enabled {
                    "disabled"
                } else if auth_failed {
                    "auth_failed"
                } else if acct_cd.is_some() {
                    "cooldown"
                } else {
                    "available"
                };

                let mut model_names: Vec<String> = c
                    .models
                    .iter()
                    .map(|m| normalize_model(m).to_string())
                    .collect();
                if let Some(a) = acct {
                    for m in a.lanes.keys() {
                        if !model_names.iter().any(|existing| existing == m) {
                            model_names.push(m.clone());
                        }
                    }
                }
                model_names.sort();
                model_names.dedup();

                let mut lanes_map = serde_json::Map::new();
                for m in model_names {
                    let lane = acct.and_then(|a| a.lanes.get(&m));
                    let active_pause = lane.and_then(|l| l.pause_at(now));
                    let lane_cd = lane.and_then(|l| l.cooldown_until.filter(|t| *t > now));
                    let lane_ready = if !c.enabled || auth_failed {
                        None
                    } else if lane.is_some_and(|l| l.requires_manual_clear(now)) {
                        None
                    } else {
                        match (acct_cd, lane.and_then(|l| l.auto_ready_at(now))) {
                            (Some(a), Some(b)) => Some(a.max(b)),
                            (a, b) => a.or(b),
                        }
                    };
                    let lane_status = if !c.enabled {
                        "disabled"
                    } else if auth_failed {
                        "auth_failed"
                    } else if active_pause.is_some() {
                        "paused"
                    } else if lane_cd.is_some() || acct_cd.is_some() {
                        "cooldown"
                    } else {
                        "available"
                    };

                    lanes_map.insert(
                        m,
                        json!({
                            "status": lane_status,
                            "cooldown_until": lane_cd,
                            "paused": active_pause.map(|r| r.as_str()),
                            "resume_at": lane.map(|l| l.resume_at).unwrap_or(0),
                            "retry_after_secs": lane_ready.map(|t| (t - now).max(1)),
                            "fail_streak": lane.map(|l| l.fail_streak).unwrap_or(0),
                            "last_error": lane.map(|l| l.last_error.as_str()).unwrap_or(""),
                        }),
                    );
                }

                json!({
                    "id": c.id,
                    "label": c.label,
                    "protocol": c.protocol,
                    "enabled": c.enabled,
                    "priority": c.priority,
                    "status": acct_status,
                    "auth_failed": auth_failed,
                    "account_cooldown_until": acct_cd,
                    "retry_after_secs": acct_cd.map(|t| (t - now).max(1)),
                    "last_used": acct.map(|a| a.last_used).unwrap_or(0),
                    "in_use": acct.map(|a| a.in_use).unwrap_or(0),
                    "quota_snapshot": acct.and_then(|a| a.quota_snapshot.as_ref()),
                    "codex_quota": acct.and_then(|a| a.codex_quota.as_ref()).map(|q| q.effective_view(now)),
                    "claude_quota": acct.and_then(|a| a.claude_quota.as_ref()).map(|q| q.effective_view(now)),
                    "lanes": Value::Object(lanes_map),
                })
            })
            .collect();

        json!({
            "generated_at": now,
            "sticky_entries": active_sticky,
            "accounts": accounts,
        })
    }

    /// Inspect an account's current state (cloned) for callers/diagnostics.
    pub fn account_state(&self, conn_id: &str) -> Option<PoolAccountState> {
        self.lock_inner().accounts.get(conn_id).cloned()
    }

    /// Current number of entries in the sticky affinity map (including not-yet-pruned expired entries).
    pub fn sticky_len(&self) -> usize {
        self.lock_inner().sticky.len()
    }
}

/// Parse an upstream rate-limit reset instant (absolute unix seconds) from HTTP headers or a
/// Google RPC / Gemini JSON error body.
///
/// Supported formats (in precedence order):
/// 1. `Retry-After` header: integer seconds (e.g. `"120"`)
/// 2. `Retry-After` header: RFC 7231 HTTP-date (e.g. `"Wed, 21 Oct 2015 07:28:00 GMT"`)
/// 3. Google JSON `error.details[].retryDelay` (e.g. `"37s"`, `"1.5s"`, `"500ms"`, `"2m30s"`)
/// 4. Google JSON `quotaResetDelay` / `quotaResetTimeStamp` (either directly on `error.details[]`,
///    inside `error.details[].metadata`, or directly on `error`).
pub fn parse_retry_after(headers: &HeaderMap, body: &[u8], now: i64) -> Option<i64> {
    if let Some(raw) = headers.get(RETRY_AFTER).and_then(|v| v.to_str().ok()) {
        if let Some(ts) = parse_retry_after_header(raw, now) {
            return Some(ts);
        }
    }
    parse_google_error_retry_after(body, now)
}

fn normalize_model(model: &str) -> &str {
    model.strip_prefix("models/").unwrap_or(model)
}

fn is_model_scoped_quota(detail: &str) -> bool {
    let lower = detail.to_ascii_lowercase();
    lower.contains("model_capacity_exhausted")
        || lower.contains("model_quota")
        || lower.contains("per_model")
        || lower.contains("per-model")
        || lower.contains("model-scoped")
        || lower.contains("model_scoped")
        || (lower.contains("quota") && lower.contains("model"))
}

fn parse_retry_after_header(raw: &str, now: i64) -> Option<i64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    // 1. Delta-seconds (integer).
    if let Ok(secs) = trimmed.parse::<i64>() {
        if secs >= 0 {
            return Some(now.saturating_add(secs));
        }
        return None;
    }
    // 2. RFC 7231 HTTP-date (IMF-fixdate, RFC 850, asctime).
    parse_http_date(trimmed)
}

fn parse_http_date(s: &str) -> Option<i64> {
    if let Ok(dt) = DateTime::parse_from_rfc2822(s) {
        return Some(dt.timestamp());
    }
    for fmt in [
        "%a, %d %b %Y %H:%M:%S GMT",
        "%a, %d %b %Y %H:%M:%S UTC",
        "%A, %d-%b-%y %H:%M:%S GMT",
        "%a %b %e %H:%M:%S %Y",
    ] {
        if let Ok(ndt) = NaiveDateTime::parse_from_str(s, fmt) {
            return Some(ndt.and_utc().timestamp());
        }
    }
    None
}

fn parse_google_error_retry_after(body: &[u8], now: i64) -> Option<i64> {
    if body.is_empty() {
        return None;
    }
    let val: Value = serde_json::from_slice(body).ok()?;
    let error = val
        .get("error")
        .or_else(|| val.as_array().and_then(|a| a.first()).and_then(|v| v.get("error")))?;

    if let Some(details) = error.get("details").and_then(|d| d.as_array()) {
        for detail in details {
            if let Some(ts) = extract_retry_from_object(detail, now) {
                return Some(ts);
            }
            if let Some(meta) = detail.get("metadata") {
                if let Some(ts) = extract_retry_from_object(meta, now) {
                    return Some(ts);
                }
            }
        }
    }

    extract_retry_from_object(error, now)
}

fn extract_retry_from_object(obj: &Value, now: i64) -> Option<i64> {
    if let Some(delay) = obj.get("retryDelay").and_then(|v| v.as_str()) {
        if let Some(secs) = parse_duration_secs(delay) {
            return Some(now.saturating_add(secs));
        }
    }
    if let Some(ts_val) = obj.get("quotaResetTimeStamp") {
        if let Some(ts) = parse_timestamp_value(ts_val) {
            return Some(ts);
        }
    }
    if let Some(delay) = obj.get("quotaResetDelay").and_then(|v| v.as_str()) {
        if let Some(secs) = parse_duration_secs(delay) {
            return Some(now.saturating_add(secs));
        }
    }
    None
}

fn parse_timestamp_value(val: &Value) -> Option<i64> {
    if let Some(n) = val.as_i64() {
        return Some(if n > 10_000_000_000 { n / 1000 } else { n });
    }
    let s = val.as_str()?.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return Some(dt.timestamp());
    }
    if let Ok(n) = s.parse::<i64>() {
        return Some(if n > 10_000_000_000 { n / 1000 } else { n });
    }
    parse_http_date(s)
}

/// Parse protobuf / Go duration strings (`"37s"`, `"1.5s"`, `"500ms"`, `"2m30s"`, `"1h2m3.5s"`)
/// into whole seconds, rounding fractional durations upward (`ceil`) so callers do not retry early.
fn parse_duration_secs(raw: &str) -> Option<i64> {
    let s = raw.trim();
    if s.is_empty() || s.starts_with('-') {
        return None;
    }
    let bytes = s.as_bytes();
    let mut i = 0usize;
    let mut total_secs = 0.0_f64;
    let mut matched_any = false;

    while i < bytes.len() {
        let num_start = i;
        let mut saw_dot = false;
        let mut saw_digit = false;
        while i < bytes.len() {
            let b = bytes[i];
            if b.is_ascii_digit() {
                saw_digit = true;
                i += 1;
            } else if b == b'.' && !saw_dot {
                saw_dot = true;
                i += 1;
            } else {
                break;
            }
        }
        if !saw_digit {
            return None;
        }
        let num: f64 = s[num_start..i].parse().ok()?;
        if !num.is_finite() || num < 0.0 {
            return None;
        }

        let unit_start = i;
        while i < bytes.len() && !bytes[i].is_ascii_digit() && bytes[i] != b'.' {
            i += 1;
        }
        let unit = &s[unit_start..i];
        let part_secs = match unit {
            "h" => num * 3600.0,
            "m" => num * 60.0,
            "s" => num,
            "ms" => num / 1_000.0,
            "us" | "µs" | "μs" => num / 1_000_000.0,
            "ns" => num / 1_000_000_000.0,
            _ => return None,
        };
        total_secs += part_secs;
        matched_any = true;
    }

    if !matched_any || !total_secs.is_finite() || total_secs < 0.0 {
        return None;
    }
    let ceil = total_secs.ceil();
    if ceil > i64::MAX as f64 {
        return Some(i64::MAX);
    }
    Some(ceil as i64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::header::HeaderValue;

    const PRO: &str = "gemini-2.5-pro";
    const FLASH: &str = "gemini-2.5-flash";

    fn cand(id: &str, protocol: &str, models: &[&str], priority: u8) -> PoolCandidate {
        PoolCandidate {
            id: id.to_string(),
            label: format!("Label-{id}"),
            protocol: protocol.to_string(),
            models: models.iter().map(|m| m.to_string()).collect(),
            enabled: true,
            priority,
        }
    }

    #[test]
    fn sticky_session_reuses_same_account_and_slides_ttl() {
        let pool = Arc::new(ConnectionPool::new());
        let candidates = vec![
            cand("agy-1", "antigravity", &[PRO, FLASH], 0),
            cand("agy-2", "antigravity", &[PRO, FLASH], 0),
        ];
        let empty = HashSet::new();

        let (c1, mut g1) = pool
            .acquire(&candidates, PRO, Some("sess-alpha"), None, &empty, 1_000)
            .expect("first lease");
        assert_eq!(c1.id, "agy-1");
        pool.record_success(&mut g1, Some("sess-alpha"), 1_001);

        // Consecutive requests in the same session reuse agy-1 even though agy-2 is LRU.
        let (c2, mut g2) = pool
            .acquire(&candidates, PRO, Some("sess-alpha"), None, &empty, 1_500)
            .expect("sticky reuse");
        assert_eq!(c2.id, "agy-1");
        pool.record_success(&mut g2, Some("sess-alpha"), 1_501);

        // Sliding TTL was refreshed at 1_501 -> expires at 3_301, so still sticky at 3_000.
        let (c3, mut g3) = pool
            .acquire(&candidates, PRO, Some("sess-alpha"), None, &empty, 3_000)
            .expect("slid ttl still active");
        assert_eq!(c3.id, "agy-1");
        pool.record_success(&mut g3, Some("sess-alpha"), 3_001);

        // After TTL expires (> 3_001 + 1800 = 4_801), LRU rotates to agy-2.
        let (c4, mut g4) = pool
            .acquire(&candidates, PRO, Some("sess-alpha"), None, &empty, 5_000)
            .expect("post-expiry fallback");
        assert_eq!(c4.id, "agy-2");
        pool.record_success(&mut g4, Some("sess-alpha"), 5_001);
    }

    #[test]
    fn market_sticky_affinity_uses_one_hour_ttl_and_evicts_ineligible_accounts() {
        let pool = Arc::new(ConnectionPool::new());
        let candidates = vec![
            cand("codex-a", "responses", &["gpt-5.4"], 0),
            cand("codex-b", "responses", &["gpt-5.4"], 0),
        ];
        let empty = HashSet::new();

        let (c1, mut g1) = pool
            .acquire_with_ttl(
                &candidates,
                "gpt-5.4",
                Some("market:thread-1"),
                None,
                &empty,
                MARKET_STICKY_TTL_SECS,
                10_000,
            )
            .expect("first lease");
        assert_eq!(c1.id, "codex-a");
        pool.record_success_with_ttl(&mut g1, Some("market:thread-1"), MARKET_STICKY_TTL_SECS, 10_005);

        // Still sticky at +3500s (beyond local 1800s TTL, within 3600s market TTL).
        let (c2, mut g2) = pool
            .acquire_with_ttl(
                &candidates,
                "gpt-5.4",
                Some("market:thread-1"),
                None,
                &empty,
                MARKET_STICKY_TTL_SECS,
                13_505,
            )
            .expect("1h sticky still active");
        assert_eq!(c2.id, "codex-a");
        pool.record_success_with_ttl(&mut g2, Some("market:thread-1"), MARKET_STICKY_TTL_SECS, 13_506);

        // If pinned account is excluded (e.g. quota watermark) and no alternate is available,
        // stale sticky entry is evicted rather than left dangling.
        let both_excluded: HashSet<String> = ["codex-a", "codex-b"]
            .into_iter()
            .map(String::from)
            .collect();
        assert!(pool
            .acquire_with_ttl(
                &candidates,
                "gpt-5.4",
                Some("market:thread-1"),
                None,
                &both_excluded,
                MARKET_STICKY_TTL_SECS,
                13_600,
            )
            .is_none());
        assert_eq!(pool.sticky_len(), 0);

        // Re-bind to codex-b, then verify expiry after > 3600s rotates back to codex-a.
        let (c3, mut g3) = pool
            .acquire_with_ttl(
                &candidates,
                "gpt-5.4",
                Some("market:thread-1"),
                None,
                &empty,
                MARKET_STICKY_TTL_SECS,
                13_700,
            )
            .expect("bind codex-b via LRU");
        assert_eq!(c3.id, "codex-b");
        pool.record_success_with_ttl(&mut g3, Some("market:thread-1"), MARKET_STICKY_TTL_SECS, 13_701);

        let (c4, _g4) = pool
            .acquire_with_ttl(
                &candidates,
                "gpt-5.4",
                Some("market:thread-1"),
                None,
                &empty,
                MARKET_STICKY_TTL_SECS,
                13_701 + MARKET_STICKY_TTL_SECS + 1,
            )
            .expect("post-1h-expiry rotates");
        assert_eq!(c4.id, "codex-a");
    }

    #[test]
    fn sticky_entry_is_evicted_on_429_and_failover_selects_alternate() {
        let pool = Arc::new(ConnectionPool::new());
        let candidates = vec![
            cand("agy-1", "antigravity", &[PRO], 0),
            cand("agy-2", "antigravity", &[PRO], 0),
        ];
        let empty = HashSet::new();

        let (c1, mut g1) = pool
            .acquire(&candidates, PRO, Some("sess-1"), None, &empty, 10_000)
            .unwrap();
        assert_eq!(c1.id, "agy-1");
        pool.record_success(&mut g1, Some("sess-1"), 10_001);
        assert_eq!(pool.sticky_len(), 1);

        // Next request hits 429 on agy-1.
        let (c2, mut g2) = pool
            .acquire(&candidates, PRO, Some("sess-1"), None, &empty, 10_010)
            .unwrap();
        assert_eq!(c2.id, "agy-1");
        pool.record_error(
            &mut g2,
            UpstreamErrorKind::RateLimited {
                reset_at: Some(10_310),
            },
            "429 Too Many Requests",
            true,
            10_010,
        );
        // Sticky entry pointing to (agy-1, PRO) was evicted.
        assert_eq!(pool.sticky_len(), 0);

        // Failover immediately picks agy-2.
        let mut exclude = HashSet::new();
        exclude.insert("agy-1".to_string());
        let (c3, mut g3) = pool
            .acquire(&candidates, PRO, Some("sess-1"), None, &exclude, 10_010)
            .unwrap();
        assert_eq!(c3.id, "agy-2");
        pool.record_success(&mut g3, Some("sess-1"), 10_011);

        // Even after agy-1 cooldown expires, sess-1 is now bound to agy-2.
        let (c4, _g4) = pool
            .acquire(&candidates, PRO, Some("sess-1"), None, &empty, 10_500)
            .unwrap();
        assert_eq!(c4.id, "agy-2");
    }

    #[test]
    fn sticky_map_is_bounded_to_max_entries() {
        let pool = Arc::new(ConnectionPool::new());
        let candidates = vec![cand("agy-1", "antigravity", &[PRO], 0)];
        let empty = HashSet::new();

        for i in 0..(STICKY_MAX_ENTRIES + 50) {
            let sess = format!("sess-{i:04}");
            let (_, mut g) = pool
                .acquire(&candidates, PRO, Some(&sess), None, &empty, 1_000 + i as i64)
                .unwrap();
            pool.record_success(&mut g, Some(&sess), 1_000 + i as i64);
        }
        assert_eq!(pool.sticky_len(), STICKY_MAX_ENTRIES);
    }

    #[test]
    fn priority_and_lru_round_robin_and_pinned_routing() {
        let pool = Arc::new(ConnectionPool::new());
        let candidates = vec![
            cand("api-fallback", "gemini_api_key", &[PRO], 1),
            cand("agy-1", "antigravity", &[PRO], 0),
            cand("agy-2", "antigravity", &[PRO], 0),
        ];
        let empty = HashSet::new();

        // Priority 0 beats Priority 1, and rotates between agy-1 and agy-2 even at same timestamp.
        let (c1, mut g1) = pool
            .acquire(&candidates, PRO, None, None, &empty, 100)
            .unwrap();
        assert_eq!(c1.id, "agy-1");
        pool.record_success(&mut g1, None, 100);

        let (c2, mut g2) = pool
            .acquire(&candidates, PRO, None, None, &empty, 100)
            .unwrap();
        assert_eq!(c2.id, "agy-2");
        pool.record_success(&mut g2, None, 100);

        let (c3, mut g3) = pool
            .acquire(&candidates, PRO, None, None, &empty, 100)
            .unwrap();
        assert_eq!(c3.id, "agy-1");
        pool.record_success(&mut g3, None, 100);

        // Pinned routing targets api-fallback directly regardless of priority.
        let (pinned, mut gp) = pool
            .acquire(&candidates, PRO, None, Some("api-fallback"), &empty, 100)
            .unwrap();
        assert_eq!(pinned.id, "api-fallback");
        pool.record_success(&mut gp, None, 100);

        // When both Priority 0 accounts are excluded, falls back to Priority 1.
        let exclude: HashSet<String> = ["agy-1", "agy-2"].into_iter().map(String::from).collect();
        let (fb, _gf) = pool
            .acquire(&candidates, PRO, None, None, &exclude, 100)
            .unwrap();
        assert_eq!(fb.id, "api-fallback");
    }

    #[test]
    fn lane_cooldown_keeps_full_reset_while_account_cooldown_is_capped() {
        let pool = Arc::new(ConnectionPool::new());
        let candidates = vec![cand("agy-1", "antigravity", &[PRO, FLASH], 0)];
        let empty = HashSet::new();
        let now = 20_000;

        // 429 with a 24-hour reset on PRO.
        let long_reset = now + 24 * 3600;
        let (_, mut g) = pool
            .acquire(&candidates, PRO, None, None, &empty, now)
            .unwrap();
        pool.record_error(
            &mut g,
            UpstreamErrorKind::RateLimited {
                reset_at: Some(long_reset),
            },
            "429 rate limit exceeded",
            false,
            now,
        );

        let st = pool.account_state("agy-1").unwrap();
        assert_eq!(
            st.account_cooldown_until,
            Some(now + ACCOUNT_COOLDOWN_CAP_SECS),
            "account-wide cooldown must be capped at 3600s"
        );
        assert_eq!(
            st.lanes.get(PRO).unwrap().cooldown_until,
            Some(long_reset),
            "lane cooldown keeps full upstream reset"
        );

        // While within the 1h account cap, neither PRO nor FLASH is eligible.
        assert!(pool
            .acquire(&candidates, FLASH, None, None, &empty, now + 1800)
            .is_none());
        assert!(pool
            .acquire(&candidates, PRO, None, None, &empty, now + 1800)
            .is_none());

        // After the 1h account cap expires, FLASH recovers while PRO remains cooling.
        assert!(pool
            .acquire(&candidates, FLASH, None, None, &empty, now + ACCOUNT_COOLDOWN_CAP_SECS)
            .is_some());
        assert!(pool
            .acquire(&candidates, PRO, None, None, &empty, now + ACCOUNT_COOLDOWN_CAP_SECS)
            .is_none());

        // After full 24h reset, PRO recovers too.
        assert!(pool
            .acquire(&candidates, PRO, None, None, &empty, long_reset)
            .is_some());
    }

    #[test]
    fn model_scoped_quota_cools_only_lane_not_account() {
        let pool = Arc::new(ConnectionPool::new());
        let candidates = vec![cand("agy-1", "antigravity", &[PRO, FLASH], 0)];
        let empty = HashSet::new();
        let now = 30_000;

        let (_, mut g) = pool
            .acquire(&candidates, PRO, None, None, &empty, now)
            .unwrap();
        pool.record_error(
            &mut g,
            UpstreamErrorKind::RateLimited { reset_at: None },
            "MODEL_CAPACITY_EXHAUSTED for gemini-2.5-pro",
            false,
            now,
        );

        let st = pool.account_state("agy-1").unwrap();
        assert_eq!(st.account_cooldown_until, None);
        assert_eq!(
            st.lanes.get(PRO).unwrap().paused.as_deref(),
            Some(PauseReason::Quota.as_str())
        );
        assert_eq!(
            st.lanes.get(PRO).unwrap().cooldown_until,
            Some(now + COOLDOWN_RATE_LIMIT_SECS)
        );

        // PRO is cooling, but FLASH remains immediately usable.
        assert!(pool
            .acquire(&candidates, PRO, None, None, &empty, now + 10)
            .is_none());
        assert!(pool
            .acquire(&candidates, FLASH, None, None, &empty, now + 10)
            .is_some());
    }

    #[test]
    fn server_error_backoff_ladder_and_handoff_behavior() {
        let pool = Arc::new(ConnectionPool::new());
        let candidates = vec![cand("agy-1", "antigravity", &[PRO], 0)];
        let empty = HashSet::new();

        // Handoff error applies 30s cooldown without advancing fail_streak.
        let (_, mut gh) = pool
            .acquire(&candidates, PRO, None, None, &empty, 1_000)
            .unwrap();
        pool.record_error(&mut gh, UpstreamErrorKind::ServerError, "503 transient", true, 1_000);
        let st = pool.account_state("agy-1").unwrap();
        assert_eq!(st.lanes[PRO].fail_streak, 0);
        assert_eq!(st.lanes[PRO].cooldown_until, Some(1_030));

        // Non-handed-off 5xx climbs [30, 120, 600] and caps at 600.
        let times = [2_000, 3_000, 4_000, 5_000];
        let expected_delays = [30, 120, 600, 600];
        for (idx, (&t, &delay)) in times.iter().zip(expected_delays.iter()).enumerate() {
            let (_, mut g) = pool
                .acquire(&candidates, PRO, None, None, &empty, t)
                .unwrap();
            pool.record_error(&mut g, UpstreamErrorKind::ServerError, "502 bad gateway", false, t);
            let lane = &pool.account_state("agy-1").unwrap().lanes[PRO];
            assert_eq!(lane.fail_streak, (idx + 1) as u32);
            assert_eq!(lane.cooldown_until, Some(t + delay));
        }

        // A subsequent success resets fail_streak to 0.
        let (_, mut gs) = pool
            .acquire(&candidates, PRO, None, None, &empty, 6_000)
            .unwrap();
        pool.record_success(&mut gs, None, 6_000);
        let lane = &pool.account_state("agy-1").unwrap().lanes[PRO];
        assert_eq!(lane.fail_streak, 0);
        assert_eq!(lane.cooldown_until, None);
    }

    #[test]
    fn auth_failed_pauses_all_lanes_until_clear_auth_failure() {
        let pool = Arc::new(ConnectionPool::new());
        let candidates = vec![cand("agy-1", "antigravity", &[PRO, FLASH], 0)];
        let empty = HashSet::new();

        // Prime both lanes so FLASH exists in lanes map too.
        let (_, mut gf) = pool
            .acquire(&candidates, FLASH, Some("s-flash"), None, &empty, 1_000)
            .unwrap();
        pool.record_success(&mut gf, Some("s-flash"), 1_001);

        let (_, mut gp) = pool
            .acquire(&candidates, PRO, Some("s-pro"), None, &empty, 1_002)
            .unwrap();
        pool.record_error(&mut gp, UpstreamErrorKind::AuthFailed, "401 invalid_grant", false, 1_002);

        let st = pool.account_state("agy-1").unwrap();
        assert!(st.auth_failed);
        assert_eq!(st.lanes[PRO].paused.as_deref(), Some("auth"));
        assert_eq!(st.lanes[FLASH].paused.as_deref(), Some("auth"));
        assert_eq!(pool.sticky_len(), 0, "all sticky entries for auth-failed account evicted");

        // Neither lane is eligible even far in the future.
        assert!(pool
            .acquire(&candidates, PRO, None, None, &empty, 999_999)
            .is_none());
        assert!(pool
            .acquire(&candidates, FLASH, None, None, &empty, 999_999)
            .is_none());

        // Clearing auth failure restores both lanes immediately.
        pool.clear_auth_failure("agy-1");
        let st2 = pool.account_state("agy-1").unwrap();
        assert!(!st2.auth_failed);
        assert!(st2.lanes[PRO].paused.is_none());
        assert!(st2.lanes[FLASH].paused.is_none());
        assert!(pool
            .acquire(&candidates, PRO, None, None, &empty, 1_010)
            .is_some());
        assert!(pool
            .acquire(&candidates, FLASH, None, None, &empty, 1_010)
            .is_some());
    }

    #[test]
    fn raii_lease_guard_drop_releases_in_use_without_leaking() {
        let pool = Arc::new(ConnectionPool::new());
        let candidates = vec![cand("agy-1", "antigravity", &[PRO], 0)];
        let empty = HashSet::new();

        {
            let (_, g1) = pool
                .acquire(&candidates, PRO, None, None, &empty, 100)
                .unwrap();
            let (_, g2) = pool
                .acquire(&candidates, PRO, None, None, &empty, 100)
                .unwrap();
            assert_eq!(pool.account_state("agy-1").unwrap().in_use, 2);
            assert!(!g1.is_settled());
            drop(g1);
            assert_eq!(pool.account_state("agy-1").unwrap().in_use, 1);
            drop(g2);
        }
        assert_eq!(pool.account_state("agy-1").unwrap().in_use, 0);

        // Settled guard does not double-decrement on drop.
        let (_, mut g3) = pool
            .acquire(&candidates, PRO, None, None, &empty, 101)
            .unwrap();
        assert_eq!(pool.account_state("agy-1").unwrap().in_use, 1);
        pool.record_success(&mut g3, None, 101);
        assert!(g3.is_settled());
        assert_eq!(pool.account_state("agy-1").unwrap().in_use, 0);
        drop(g3);
        assert_eq!(pool.account_state("agy-1").unwrap().in_use, 0);
    }

    #[test]
    fn parse_retry_after_handles_all_four_formats() {
        let now = 1_700_000_000;

        // 1. Integer Retry-After header.
        let mut h_int = HeaderMap::new();
        h_int.insert(RETRY_AFTER, HeaderValue::from_static("120"));
        assert_eq!(parse_retry_after(&h_int, b"", now), Some(now + 120));

        // 2. RFC 7231 HTTP-date Retry-After header.
        let mut h_date = HeaderMap::new();
        h_date.insert(
            RETRY_AFTER,
            HeaderValue::from_static("Wed, 21 Oct 2015 07:28:00 GMT"),
        );
        assert_eq!(parse_retry_after(&h_date, b"", now), Some(1_445_412_480));

        // 3a. Google JSON error.details[].retryDelay (integer seconds).
        let empty_headers = HeaderMap::new();
        let body_retry_delay_int = br#"{
            "error": {
                "code": 429,
                "status": "RESOURCE_EXHAUSTED",
                "details": [
                    {"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "37s"}
                ]
            }
        }"#;
        assert_eq!(
            parse_retry_after(&empty_headers, body_retry_delay_int, now),
            Some(now + 37)
        );

        // 3b. Google JSON error.details[].retryDelay (fractional seconds -> rounded up).
        let body_retry_delay_frac = br#"{
            "error": {
                "details": [
                    {"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "1.5s"}
                ]
            }
        }"#;
        assert_eq!(
            parse_retry_after(&empty_headers, body_retry_delay_frac, now),
            Some(now + 2)
        );

        // 4a. Google JSON quotaResetDelay inside ErrorInfo.metadata.
        let body_quota_delay = br#"{
            "error": {
                "details": [
                    {
                        "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                        "metadata": {"quotaResetDelay": "2m30s"}
                    }
                ]
            }
        }"#;
        assert_eq!(
            parse_retry_after(&empty_headers, body_quota_delay, now),
            Some(now + 150)
        );

        // 4b. Google JSON quotaResetTimeStamp (RFC 3339 inside metadata and array-wrapped error).
        let body_quota_ts = br#"[{
            "error": {
                "details": [
                    {
                        "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                        "metadata": {"quotaResetTimeStamp": "2026-12-01T06:00:00Z"}
                    }
                ]
            }
        }]"#;
        assert_eq!(
            parse_retry_after(&empty_headers, body_quota_ts, now),
            Some(1_796_104_800)
        );

        // Invalid / missing returns None.
        assert_eq!(parse_retry_after(&empty_headers, b"not json", now), None);
    }

    #[test]
    fn earliest_retry_after_returns_minimum_across_cooling_accounts() {
        let pool = Arc::new(ConnectionPool::new());
        let candidates = vec![
            cand("agy-1", "antigravity", &[PRO], 0),
            cand("agy-2", "antigravity", &[PRO], 0),
            cand("agy-3", "antigravity", &[PRO], 0),
        ];
        let empty = HashSet::new();
        let now = 50_000;

        // While accounts are healthy, earliest_retry_after is None.
        assert_eq!(pool.earliest_retry_after(&candidates, PRO, now), None);

        // Cool agy-1 for 600s, agy-2 for 180s, and mark agy-3 auth_failed.
        let (_, mut g1) = pool
            .acquire(&candidates, PRO, None, Some("agy-1"), &empty, now)
            .unwrap();
        pool.record_error(
            &mut g1,
            UpstreamErrorKind::RateLimited {
                reset_at: Some(now + 600),
            },
            "429",
            false,
            now,
        );

        let (_, mut g2) = pool
            .acquire(&candidates, PRO, None, Some("agy-2"), &empty, now)
            .unwrap();
        pool.record_error(
            &mut g2,
            UpstreamErrorKind::RateLimited {
                reset_at: Some(now + 180),
            },
            "429",
            false,
            now,
        );

        let (_, mut g3) = pool
            .acquire(&candidates, PRO, None, Some("agy-3"), &empty, now)
            .unwrap();
        pool.record_error(&mut g3, UpstreamErrorKind::AuthFailed, "401", false, now);

        // Earliest recovery across all matching accounts is agy-2 in 180s.
        assert_eq!(pool.earliest_retry_after(&candidates, PRO, now), Some(180));
        assert_eq!(pool.earliest_resume_at(&candidates, PRO, now), Some(now + 180));

        // 50 seconds later, remaining Retry-After is 130s.
        assert_eq!(pool.earliest_retry_after(&candidates, PRO, now + 50), Some(130));

        // Once agy-2 recovers at now + 180, earliest_retry_after is None again.
        assert_eq!(pool.earliest_retry_after(&candidates, PRO, now + 180), None);

        // Unknown model with no matching candidates returns None.
        assert_eq!(pool.earliest_retry_after(&candidates, "unknown-model", now), None);
    }

    #[tokio::test]
    async fn sqlite_persistence_round_trip_and_status_snapshot() {
        let store = LocalStore::open_memory().await.expect("in-memory sqlite");
        let pool = Arc::new(ConnectionPool::new());
        let candidates = vec![
            cand("agy-1", "antigravity", &[PRO, FLASH], 0),
            cand("agy-2", "antigravity", &[PRO], 0),
        ];
        let empty = HashSet::new();
        let now = 80_000;

        // Mutate state: rate limit agy-1, auth fail agy-2, attach quota snapshot, hold an in-flight lease.
        let (_, mut g1) = pool
            .acquire(&candidates, PRO, Some("s1"), Some("agy-1"), &empty, now)
            .unwrap();
        pool.record_error(
            &mut g1,
            UpstreamErrorKind::RateLimited {
                reset_at: Some(now + 7_200),
            },
            "429 quota",
            false,
            now,
        );

        let mut model_resets = BTreeMap::new();
        model_resets.insert(PRO.to_string(), now + 7_200);
        let mut remaining_fraction = BTreeMap::new();
        remaining_fraction.insert(FLASH.to_string(), 0.75);
        pool.update_quota_snapshot(
            "agy-1",
            PoolQuotaSnapshot {
                updated_at: now,
                tier: Some("pro".to_string()),
                model_resets,
                remaining_fraction,
            },
        );

        let (_, mut g2) = pool
            .acquire(&candidates, PRO, None, Some("agy-2"), &empty, now)
            .unwrap();
        pool.record_error(&mut g2, UpstreamErrorKind::AuthFailed, "401 expired", false, now);

        // Status snapshot reflects current states cleanly.
        let snap = pool.status_snapshot(&candidates, now);
        assert_eq!(snap["generated_at"], now);
        assert_eq!(snap["accounts"][0]["status"], "cooldown");
        assert_eq!(snap["accounts"][0]["lanes"][PRO]["status"], "paused");
        assert_eq!(snap["accounts"][0]["quota_snapshot"]["tier"], "pro");
        assert_eq!(snap["accounts"][1]["status"], "auth_failed");

        // Persist and reload into a fresh ConnectionPool instance.
        pool.persist_state(&store).await.expect("persist_state");
        assert!(store
            .get_setting(POOL_STATE_SETTING_KEY)
            .await
            .unwrap()
            .is_some());

        let reloaded = Arc::new(ConnectionPool::new());
        reloaded
            .load_persisted(&store)
            .await
            .expect("load_persisted");

        let a1 = reloaded.account_state("agy-1").expect("agy-1 reloaded");
        assert_eq!(a1.account_cooldown_until, Some(now + ACCOUNT_COOLDOWN_CAP_SECS));
        assert_eq!(a1.lanes[PRO].cooldown_until, Some(now + 7_200));
        assert_eq!(a1.lanes[PRO].paused.as_deref(), Some("rate_limit"));
        assert_eq!(a1.in_use, 0, "transient in_use must reset to 0 on reload");
        assert_eq!(
            a1.quota_snapshot.as_ref().and_then(|q| q.tier.as_deref()),
            Some("pro")
        );

        let a2 = reloaded.account_state("agy-2").expect("agy-2 reloaded");
        assert!(a2.auth_failed);
        assert_eq!(a2.lanes[PRO].paused.as_deref(), Some("auth"));
    }

    #[tokio::test]
    async fn codex_quota_snapshot_persists_across_restarts_and_prunes_expired_resets() {
        let store = Arc::new(LocalStore::open_memory().await.expect("in-memory sqlite"));
        let pool = Arc::new(ConnectionPool::new());
        pool.attach_store(Arc::clone(&store));

        let now = 1_700_000_000_i64;
        let guard = crate::config::QuotaGuardConfig {
            enabled: true,
            max_5h_used_percent: 70,
            max_7d_used_percent: 85,
            monthly_subscription_usd: 20.0,
            daily_max_tokens: 0,
        };

        // 1. Fresh snapshot: both 5h and 7d resets in the future (75% >= 70% -> reserved).
        pool.update_codex_quota(
            "codex-fresh",
            CodexQuotaSnapshot {
                primary_used_percent: Some(75.0),
                primary_reset_at: Some(now + 3_600),
                secondary_used_percent: Some(22.0),
                secondary_reset_at: Some(now + 86_400),
                observed_at: now - 30,
            },
        );
        // 2. Partially stale snapshot: 5h reset already elapsed, 7d still active at 88% (>= 85%).
        pool.update_codex_quota(
            "codex-partial",
            CodexQuotaSnapshot {
                primary_used_percent: Some(90.0),
                primary_reset_at: Some(now - 60),
                secondary_used_percent: Some(88.0),
                secondary_reset_at: Some(now + 172_800),
                observed_at: now - 120,
            },
        );
        // 3. Fully stale snapshot: both resets already in the past.
        pool.update_codex_quota(
            "codex-stale",
            CodexQuotaSnapshot {
                primary_used_percent: Some(95.0),
                primary_reset_at: Some(now - 10),
                secondary_used_percent: Some(92.0),
                secondary_reset_at: Some(now - 5),
                observed_at: now - 300,
            },
        );

        // Flush state explicitly and reload into a fresh pool at `now`.
        pool.persist_state(&store).await.expect("persist_state");

        let reloaded = Arc::new(ConnectionPool::new());
        reloaded
            .load_persisted_at(&store, now)
            .await
            .expect("load_persisted_at");

        let fresh = reloaded
            .codex_quota("codex-fresh")
            .expect("fresh snapshot must survive restart");
        assert_eq!(fresh.primary_used_percent, Some(75.0));
        assert_eq!(fresh.primary_reset_at, Some(now + 3_600));
        assert_eq!(fresh.secondary_used_percent, Some(22.0));
        assert_eq!(fresh.secondary_reset_at, Some(now + 86_400));
        assert_eq!(fresh.observed_at, now - 30);
        assert!(
            reloaded.is_market_quota_reserved("codex-fresh", &guard, now),
            "persisted fresh watermark must still block market sales after restart"
        );

        let partial = reloaded
            .codex_quota("codex-partial")
            .expect("active 7d window must survive when only 5h window expired");
        assert_eq!(partial.primary_used_percent, None);
        assert_eq!(partial.primary_reset_at, None);
        assert_eq!(partial.secondary_used_percent, Some(88.0));
        assert_eq!(partial.secondary_reset_at, Some(now + 172_800));
        assert!(
            reloaded.is_market_quota_reserved("codex-partial", &guard, now),
            "active 7d watermark must remain reserved after restart"
        );

        assert!(
            reloaded.codex_quota("codex-stale").is_none(),
            "stale snapshot with all reset_at in the past must be ignored on load"
        );
        assert!(
            !reloaded.is_market_quota_reserved("codex-stale", &guard, now),
            "ignored stale snapshot must not reserve market sales"
        );
    }

    #[tokio::test]
    async fn claude_quota_snapshot_persists_across_restarts_and_prunes_expired_resets() {
        let store = LocalStore::open_memory().await.expect("in-memory sqlite");
        let pool = ConnectionPool::new();
        let now = 1_797_100_000i64;

        pool.update_claude_quota(
            "claude-live",
            CodexQuotaSnapshot {
                primary_used_percent: Some(88.0),
                primary_reset_at: Some(now + 3_600),
                secondary_used_percent: Some(15.0),
                secondary_reset_at: Some(now + 86_400),
                observed_at: now - 10,
            },
        );
        pool.update_claude_quota(
            "claude-partial",
            CodexQuotaSnapshot {
                primary_used_percent: Some(92.0),
                primary_reset_at: Some(now - 60),
                secondary_used_percent: Some(40.0),
                secondary_reset_at: Some(now + 172_800),
                observed_at: now - 300,
            },
        );
        pool.update_claude_quota(
            "claude-expired",
            CodexQuotaSnapshot {
                primary_used_percent: Some(100.0),
                primary_reset_at: Some(now - 10),
                secondary_used_percent: Some(90.0),
                secondary_reset_at: Some(now - 5),
                observed_at: now - 600,
            },
        );

        pool.persist_state(&store).await.unwrap();

        let reloaded = ConnectionPool::new();
        reloaded.load_persisted_at(&store, now).await.unwrap();

        let live = reloaded.claude_quota("claude-live").expect("live claude quota must reload");
        assert_eq!(live.primary_used_percent, Some(88.0));
        assert_eq!(live.primary_reset_at, Some(now + 3_600));
        assert_eq!(live.secondary_used_percent, Some(15.0));
        assert_eq!(live.secondary_reset_at, Some(now + 86_400));

        let partial = reloaded.claude_quota("claude-partial").expect("7d window must survive");
        assert_eq!(partial.primary_used_percent, None);
        assert_eq!(partial.primary_reset_at, None);
        assert_eq!(partial.secondary_used_percent, Some(40.0));
        assert_eq!(partial.secondary_reset_at, Some(now + 172_800));

        assert!(reloaded.claude_quota("claude-expired").is_none());
    }
}
