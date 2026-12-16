use super::{shaping::is_claude_code_user_id, *};
use crate::{net_policy::AccountNetworkPolicy, state::ClaudeOAuthEndpoints};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use base64::Engine;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::time::Instant;
use uuid::Uuid;

#[test]
fn pkce_generation_and_code_state_parsing_enforce_csrf_protection() {
    let (verifier, challenge) = generate_pkce();
    assert_eq!(verifier.len(), 43);
    let expected_challenge = B64URL.encode(Sha256::digest(verifier.as_bytes()));
    assert_eq!(challenge, expected_challenge);

    let state = generate_state();
    assert_eq!(state.len(), 32);
    assert!(constant_time_eq(&state, &state));
    assert!(!constant_time_eq(&state, "wrong-state"));

    // 1. code#state exact match passes; mismatch or empty state rejected.
    assert_eq!(
        parse_claude_callback_input(
            &format!("auth_code_123#{state}"),
            &state,
            CLAUDE_OAUTH_REDIRECT_URI,
        )
        .unwrap(),
        "auth_code_123"
    );
    assert!(parse_claude_callback_input(
        "auth_code_123#wrong_state",
        &state,
        CLAUDE_OAUTH_REDIRECT_URI,
    )
    .is_err());
    assert!(
        parse_claude_callback_input("auth_code_123#", &state, CLAUDE_OAUTH_REDIRECT_URI,).is_err()
    );

    // 2. Full callback URL match passes; missing state, wrong origin, wrong path, or error rejected.
    assert_eq!(
        parse_claude_callback_input(
            &format!(
                "https://console.anthropic.com/oauth/code/callback?code=url_code_9&state={state}"
            ),
            &state,
            CLAUDE_OAUTH_REDIRECT_URI,
        )
        .unwrap(),
        "url_code_9"
    );
    // Missing state in callback URL MUST be rejected!
    assert!(parse_claude_callback_input(
        "https://console.anthropic.com/oauth/code/callback?code=url_code_9",
        &state,
        CLAUDE_OAUTH_REDIRECT_URI,
    )
    .is_err());
    // Wrong origin MUST be rejected!
    assert!(parse_claude_callback_input(
        &format!("https://evil.example/oauth/code/callback?code=url_code_9&state={state}"),
        &state,
        CLAUDE_OAUTH_REDIRECT_URI,
    )
    .is_err());
    // Wrong path MUST be rejected!
    assert!(parse_claude_callback_input(
        &format!("https://console.anthropic.com/other/path?code=url_code_9&state={state}"),
        &state,
        CLAUDE_OAUTH_REDIRECT_URI,
    )
    .is_err());
    assert!(parse_claude_callback_input(
        "https://console.anthropic.com/oauth/code/callback?code=url_code_9&state=evil",
        &state,
        CLAUDE_OAUTH_REDIRECT_URI,
    )
    .is_err());
    assert!(parse_claude_callback_input(
        &format!(
            "https://console.anthropic.com/oauth/code/callback?error=access_denied&state={state}"
        ),
        &state,
        CLAUDE_OAUTH_REDIRECT_URI,
    )
    .is_err());
    // Conflicting duplicate state/code parameters rejected.
    assert!(parse_claude_callback_input(
        &format!(
            "https://console.anthropic.com/oauth/code/callback?code=a&code=b&state={state}"
        ),
        &state,
        CLAUDE_OAUTH_REDIRECT_URI,
    )
    .is_err());

    // 3. Bare code without #state MUST be rejected with clear Chinese hint!
    let bare_err =
        parse_claude_callback_input("bare_code_token_42", &state, CLAUDE_OAUTH_REDIRECT_URI)
            .unwrap_err();
    assert!(
        bare_err.to_string().contains("code#state"),
        "bare code error should hint code#state, got: {bare_err}"
    );
    assert!(
        parse_claude_callback_input("bad code with space", &state, CLAUDE_OAUTH_REDIRECT_URI,)
            .is_err()
    );
    assert!(parse_claude_callback_input("   ", &state, CLAUDE_OAUTH_REDIRECT_URI).is_err());
}

#[test]
fn beta_headers_stainless_identity_count_tokens_and_redaction() {
    let mut incoming = HeaderMap::new();
    incoming.insert(
        "anthropic-beta",
        HeaderValue::from_static(
            "oauth-2025-04-20, prompt-caching-2024-07-31, bad flag!, custom-beta-1",
        ),
    );
    let merged = merge_claude_oauth_betas(Some(&incoming), false);
    let parts: Vec<&str> = merged.split(',').collect();
    assert!(parts.contains(&"oauth-2025-04-20"));
    assert!(parts.contains(&"claude-code-20250219"));
    assert!(parts.contains(&"prompt-caching-2024-07-31"));
    assert!(parts.contains(&"custom-beta-1"));
    assert!(!parts.iter().any(|p| p.contains("bad")));
    assert_eq!(
        parts.iter().filter(|&&p| p == "oauth-2025-04-20").count(),
        1
    );

    // count_tokens beta profile includes token-counting-2024-11-01 and omits effort/scope flags.
    let ct_betas = merge_claude_oauth_betas(None, true);
    let ct_parts: Vec<&str> = ct_betas.split(',').collect();
    assert!(ct_parts.contains(&"claude-code-20250219"));
    assert!(ct_parts.contains(&"oauth-2025-04-20"));
    assert!(ct_parts.contains(&"token-counting-2024-11-01"));
    assert!(!ct_parts.contains(&"effort-2025-11-24"));

    // Verify all x-stainless-* and Claude Code CLI identity headers are attached.
    let client = reqwest::Client::new();
    let built = apply_claude_oauth_headers(
        client.post("https://api.anthropic.com/v1/messages"),
        "tok-secret-1",
        "sess-1",
        Some(&incoming),
        false,
        false,
    )
    .build()
    .unwrap();
    let h = built.headers();
    assert_eq!(h.get("x-api-key"), None);
    assert_eq!(h.get(header::USER_AGENT).unwrap(), CLAUDE_CLI_USER_AGENT);
    assert_eq!(h.get("x-app").unwrap(), "cli");
    assert_eq!(h.get("x-stainless-retry-count").unwrap(), "0");
    assert_eq!(h.get("x-stainless-runtime").unwrap(), "node");
    assert_eq!(h.get("x-stainless-lang").unwrap(), "js");
    assert_eq!(h.get("x-stainless-timeout").unwrap(), "600");
    assert_eq!(
        h.get("x-stainless-package-version").unwrap(),
        CLAUDE_SDK_VERSION
    );
    assert_eq!(
        h.get("x-stainless-runtime-version").unwrap(),
        CLAUDE_NODE_VERSION
    );
    assert_eq!(h.get("x-stainless-os").unwrap(), "MacOS");
    assert_eq!(h.get("x-stainless-arch").unwrap(), "arm64");
    assert!(Uuid::parse_str(
        h.get("x-claude-code-session-id")
            .unwrap()
            .to_str()
            .unwrap()
    )
    .is_ok());

    // Verify system + metadata shaping on messages vs count_tokens.
    let mut msg_body = json!({
        "model": "claude-sonnet-4-6",
        "system": "Be concise.",
        "messages": [{"role": "user", "content": "Hello from ModelCat test!"}]
    });
    ensure_claude_code_system(&mut msg_body, "sess-1", false);
    let sys = msg_body["system"].as_array().unwrap();
    assert!(sys[0]["text"]
        .as_str()
        .unwrap()
        .starts_with(CLAUDE_BILLING_PREFIX));
    assert_eq!(sys[1]["text"].as_str().unwrap(), CLAUDE_CODE_SYSTEM_PREFIX);
    assert_eq!(sys[2]["text"].as_str().unwrap(), "Be concise.");
    let uid = msg_body["metadata"]["user_id"].as_str().unwrap();
    assert!(is_claude_code_user_id(uid));

    let mut ct_body = json!({
        "model": "claude-sonnet-4-6",
        "messages": [{"role": "user", "content": "Count me"}]
    });
    ensure_claude_code_system(&mut ct_body, "sess-1", true);
    let ct_sys = ct_body["system"].as_array().unwrap();
    assert!(ct_sys[0]["text"]
        .as_str()
        .unwrap()
        .starts_with(CLAUDE_BILLING_PREFIX));
    assert_eq!(
        ct_sys[1]["text"].as_str().unwrap(),
        CLAUDE_CODE_SYSTEM_PREFIX
    );
    assert!(
        ct_body.get("metadata").is_none(),
        "count_tokens must NOT inject metadata"
    );

    let cred = Credential {
        refresh_token: "super-secret-refresh-token-xyz".into(),
        expires_at: 9_999_999,
        account_id: Some("acct-1".into()),
        email: Some("dev@example.com".into()),
        org_id: Some("org-1".into()),
        session_id: "sess-1".into(),
    };
    let dbg = format!("{cred:?}");
    assert!(!dbg.contains("super-secret-refresh-token-xyz"));
    assert!(dbg.contains("[REDACTED]"));
}

#[test]
fn claim_complete_while_in_flight_returns_conflict_without_removing_session() {
    let mut store = PendingStore::default();
    store
        .insert(PendingSession {
            session_id: "sess-dup".into(),
            label: "Claude".into(),
            connection_id: None,
            code_verifier: "v".repeat(43),
            state: "s".repeat(32),
            authorize_url: "https://claude.ai/oauth/authorize".into(),
            redirect_uri: CLAUDE_OAUTH_REDIRECT_URI.into(),
            network_policy: AccountNetworkPolicy::default(),
            cat_relay_key: None,
            endpoints: ClaudeOAuthEndpoints::default(),
            created_at: Instant::now(),
            completing: false,
            code_redeemed: false,
        })
        .unwrap();

    let _claimed = store.claim_complete("sess-dup").unwrap();
    // Simulate token exchange succeeded and marked code_redeemed while discovery is still in flight.
    store.mark_code_redeemed("sess-dup");

    // Second concurrent submit MUST get 409 Conflict and MUST NOT delete the active session!
    let err = store.claim_complete("sess-dup").err().unwrap();
    assert_eq!(err.0, StatusCode::CONFLICT);
    assert!(
        store.is_active("sess-dup"),
        "active in-flight session must survive duplicate submit"
    );
    assert_eq!(store.len(), 1);
}

#[test]
fn parse_claude_unified_rate_limit_headers_handles_epoch_and_rfc3339() {
    let now_ts = 1_797_080_000i64;
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert(
        "anthropic-ratelimit-unified-5h-utilization",
        HeaderValue::from_static("0.88"),
    );
    headers.insert(
        "anthropic-ratelimit-unified-5h-reset",
        HeaderValue::from_static("1797087600"),
    );
    headers.insert(
        "anthropic-ratelimit-unified-7d-utilization",
        HeaderValue::from_static("0.15"),
    );
    headers.insert(
        "anthropic-ratelimit-unified-7d-reset",
        HeaderValue::from_static("2026-12-19T15:00:00Z"),
    );

    let snap = parse_claude_quota_headers(&headers, now_ts).expect("should parse quota");
    assert_eq!(snap.primary_used_percent, Some(88.0));
    assert_eq!(snap.primary_reset_at, Some(1_797_087_600));
    assert_eq!(snap.secondary_used_percent, Some(15.0));
    assert_eq!(snap.secondary_reset_at, Some(1_797_692_400));
    assert_eq!(snap.observed_at, now_ts);

    let pool = crate::connection_pool::ConnectionPool::new();
    assert!(observe_claude_quota_headers(
        &pool, "claude-1", &headers, now_ts
    ));
    let stored = pool.claude_quota("claude-1").expect("stored claude quota");
    assert_eq!(stored.primary_used_percent, Some(88.0));
    assert_eq!(stored.secondary_used_percent, Some(15.0));

    // Unrelated headers return None / false.
    let empty = reqwest::header::HeaderMap::new();
    assert!(parse_claude_quota_headers(&empty, now_ts).is_none());
    assert!(!observe_claude_quota_headers(
        &pool, "claude-2", &empty, now_ts
    ));
}
