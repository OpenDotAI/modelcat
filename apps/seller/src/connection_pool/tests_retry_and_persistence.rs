use super::tests::{cand, FLASH, PRO};
use super::*;
use asale_client_core::pool::UpstreamErrorKind;
use asale_client_core::store::LocalStore;
use reqwest::header::{HeaderMap, HeaderValue, RETRY_AFTER};
use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;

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
