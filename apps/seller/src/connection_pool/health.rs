use super::state::normalize_model;
use super::{
    ConnectionPool, LeaseGuard, PoolCandidate, PoolLaneState, ACCOUNT_COOLDOWN_CAP_SECS,
    COOLDOWN_RATE_LIMIT_SECS, SERVER_ERROR_BACKOFF,
};
use asale_client_core::pool::{
    PauseReason, UpstreamErrorKind, COOLDOWN_UNSUPPORTED_SECS, LANE_COOLDOWN_LADDER,
};
use serde_json::{json, Value};

impl ConnectionPool {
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
