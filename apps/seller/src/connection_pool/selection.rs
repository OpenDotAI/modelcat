use super::state::normalize_model;
use super::{ConnectionPool, LeaseGuard, PoolAccountState, PoolCandidate, STICKY_TTL_SECS};
use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;

impl ConnectionPool {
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
}
