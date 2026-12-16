use super::*;
use asale_client_core::pool::{PauseReason, UpstreamErrorKind};
use std::collections::HashSet;
use std::sync::Arc;

pub(super) const PRO: &str = "gemini-2.5-pro";
pub(super) const FLASH: &str = "gemini-2.5-flash";

pub(super) fn cand(id: &str, protocol: &str, models: &[&str], priority: u8) -> PoolCandidate {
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
