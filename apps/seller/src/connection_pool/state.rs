use super::quota::{CodexQuotaSnapshot, PoolQuotaSnapshot};
use super::STICKY_MAX_ENTRIES;
use asale_client_core::pool::PauseReason;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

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
    pub(super) fn requires_manual_clear(&self, now: i64) -> bool {
        if let Some(r) = self.pause_at(now) {
            return r.requires_user() || self.resume_at == 0;
        }
        self.has_unknown_active_pause(now) && self.resume_at == 0
    }

    /// The unix timestamp when this lane becomes automatically servable again, if currently blocked
    /// by a self-clearing cooldown or pause.
    pub(super) fn auto_ready_at(&self, now: i64) -> Option<i64> {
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
    pub(super) last_use_seq: u64,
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

    pub(super) fn is_lane_eligible(&self, model: &str, now: i64) -> bool {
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
pub(super) struct PoolInner {
    pub(super) accounts: BTreeMap<String, PoolAccountState>,
    /// Keyed by `(session_key, normalized_model)`.
    pub(super) sticky: HashMap<(String, String), StickyEntry>,
    /// Monotonic counter breaking ties when multiple acquires happen in the same unix second.
    pub(super) use_seq: u64,
}

impl PoolInner {
    pub(super) fn put_sticky_with_ttl(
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

pub(super) fn normalize_model(model: &str) -> &str {
    model.strip_prefix("models/").unwrap_or(model)
}
