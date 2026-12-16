use super::ConnectionPool;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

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

impl ConnectionPool {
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
}
