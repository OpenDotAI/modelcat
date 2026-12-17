use crate::helpers::*;
use axum::{
    body::Body,
    http::{header, HeaderMap, Request, StatusCode, Uri},
    response::IntoResponse,
    routing::any,
    Json, Router,
};
use channel_node::{
    agy_launcher::{
        build_launch_plan, default_preferred_terminal, detect_terminals_in, write_ephemeral_script,
        TerminalApp,
    },
    connection_pool::PoolCandidate,
    control,
    local_host::{LocalHostState, TargetMode},
    state::{now, App},
};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::Duration,
};
use tower::ServiceExt;

/// T8: `acct-A` cooling in pool, `acct-B` healthy. `POST /api/connections/acct-A/test` bypasses
/// pool rotation, hits `acct-A` exclusively via `MockProxyA`, and returns `egress_ip`,
/// `ttft_ms`, `project`, `token_expires_at`, and `cooldown_until`.
#[tokio::test]
async fn t8_targeted_connection_test_bypasses_pool_and_reports_diagnostics() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t8-targeted-test");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");

    let upstream_hits_a = Arc::new(AtomicUsize::new(0));
    let upstream_hits_b = Arc::new(AtomicUsize::new(0));
    let ha = Arc::clone(&upstream_hits_a);
    let hb = Arc::clone(&upstream_hits_b);

    let upstream = MockUpstream::start(Router::new().fallback(any(
        move |uri: Uri, headers: HeaderMap| {
            let ha = Arc::clone(&ha);
            let hb = Arc::clone(&hb);
            async move {
                assert_eq!(uri.path(), "/v1internal:generateContent");
                let auth = headers
                    .get(header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                if auth == "Bearer tok-a" {
                    ha.fetch_add(1, Ordering::SeqCst);
                    Json(agy_ok_envelope("probe-a-ok", 3, 1)).into_response()
                } else if auth == "Bearer tok-b" {
                    hb.fetch_add(1, Ordering::SeqCst);
                    Json(agy_ok_envelope("probe-b-ok", 3, 1)).into_response()
                } else {
                    StatusCode::UNAUTHORIZED.into_response()
                }
            }
        },
    )))
    .await;

    let proxy_a =
        MockHttpProxy::start("proxy-a", Some(upstream.addr), Some("198.51.100.7")).await;
    let proxy_b =
        MockHttpProxy::start("proxy-b", Some(upstream.addr), Some("203.0.113.8")).await;

    let app = App::open_for_mode(false).await.expect("open app");
    app.set_antigravity_endpoints(Some(fixture_endpoints()))
        .await;

    let exp_a = now() + 3600;
    save_connections(&[
        antigravity_conn_json(
            "acct-A",
            "AGY-Cooling",
            &["gemini-2.5-pro"],
            "tok-a",
            "rt-a",
            exp_a,
            Some("proj-a"),
            &proxy_a.url(),
            Some("http://ip-probe.fixture.invalid/ip"),
        ),
        antigravity_conn_json(
            "acct-B",
            "AGY-Healthy",
            &["gemini-2.5-pro"],
            "tok-b",
            "rt-b",
            now() + 3600,
            Some("proj-b"),
            &proxy_b.url(),
            Some("http://ip-probe.fixture.invalid/ip"),
        ),
    ]);

    // Put acct-A into active cooldown in ConnectionPool while acct-B stays healthy.
    let now_ts = now();
    let cand_a = vec![PoolCandidate {
        id: "acct-A".into(),
        label: "AGY-Cooling".into(),
        protocol: "antigravity".into(),
        models: vec!["gemini-2.5-pro".into()],
        enabled: true,
        priority: 0,
    }];
    let (_, mut lease) = app
        .connection_pool
        .acquire(
            &cand_a,
            "gemini-2.5-pro",
            None,
            Some("acct-A"),
            &HashSet::new(),
            now_ts,
        )
        .expect("acquire acct-A");
    let expected_cooldown = now_ts + 300;
    app.connection_pool.record_error(
        &mut lease,
        asale_client_core::pool::UpstreamErrorKind::RateLimited {
            reset_at: Some(expected_cooldown),
        },
        "429 cooling",
        false,
        now_ts,
    );

    let router = control::router(app.clone());
    let resp = router
        .oneshot(
            Request::post("/api/connections/acct-A/test")
                .header(header::AUTHORIZATION, format!("Bearer {}", app.token))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "check_ip": true }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let report = read_json_body(resp).await;

    assert_eq!(report["ok"], true);
    assert_eq!(report["status"], "healthy");
    assert_eq!(report["connection_id"], "acct-A");
    assert_eq!(report["egress_ip"], "198.51.100.7");
    assert_eq!(report["proxy_ok"], true);
    assert!(report["ttft_ms"].as_u64().is_some());
    assert_eq!(report["project"], "proj-a");
    assert_eq!(report["token_expires_at"], exp_a);
    assert_eq!(report["cooldown_until"], expected_cooldown);

    // Strictly bypassed pool: hit acct-A via MockProxyA (IP probe + inference), 0 hits on MockProxyB / acct-B.
    assert_eq!(upstream_hits_a.load(Ordering::SeqCst), 1);
    assert_eq!(upstream_hits_b.load(Ordering::SeqCst), 0);
    assert_eq!(proxy_a.hit_count(), 2);
    assert_eq!(proxy_b.hit_count(), 0);
}

/// T9: Temp app dirs with `cmux.app` & `Ghostty.app`, project dir with spaces & single quotes,
/// sentinel `$HOME/.gemini/antigravity-cli/settings.json` remains byte-for-byte untouched.
#[tokio::test]
async fn t9_agy_launcher_command_construction_and_zero_config_mutation() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t9-agy-launcher");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");

    let fake_home = env.path().join("home");
    let agy_cfg_dir = fake_home.join(".gemini").join("antigravity-cli");
    std::fs::create_dir_all(&agy_cfg_dir).unwrap();
    let sentinel_path = agy_cfg_dir.join("settings.json");
    let sentinel_bytes = b"{\"sentinel\":true}\n";
    std::fs::write(&sentinel_path, sentinel_bytes).unwrap();
    let mtime_before = std::fs::metadata(&sentinel_path)
        .unwrap()
        .modified()
        .unwrap();
    env.env.set("HOME", &fake_home);

    // Mock macOS Applications dir with cmux.app & Ghostty.app, plus empty bin dir.
    let apps_dir = env.path().join("Applications");
    let bin_dir = env.path().join("bin");
    std::fs::create_dir_all(apps_dir.join("cmux.app")).unwrap();
    std::fs::create_dir_all(apps_dir.join("Ghostty.app")).unwrap();
    std::fs::create_dir_all(&bin_dir).unwrap();

    let detected = detect_terminals_in(&[apps_dir.as_path()], &[bin_dir.as_path()]);
    let cmux = detected
        .iter()
        .find(|t| t.id == TerminalApp::Cmux)
        .expect("Cmux entry");
    let ghostty = detected
        .iter()
        .find(|t| t.id == TerminalApp::Ghostty)
        .expect("Ghostty entry");
    let iterm = detected
        .iter()
        .find(|t| t.id == TerminalApp::ITerm2)
        .expect("ITerm2 entry");
    assert!(cmux.available);
    assert!(ghostty.available);
    assert!(!iterm.available);
    assert_eq!(default_preferred_terminal(&detected), TerminalApp::Cmux);

    // Project directory containing both spaces and single quotes.
    let project_dir = env.path().join("my 'repo' dir");
    std::fs::create_dir_all(&project_dir).unwrap();

    let api_key = "mc-local-secret-key-999";
    let plan = build_launch_plan(
        &project_dir,
        "http://127.0.0.1:19701/",
        api_key,
        Some("gemini-2.5-pro"),
        &["--verbose".into()],
    )
    .expect("build launch plan");

    assert_eq!(plan.base_url, "http://127.0.0.1:19701");
    let settings: Value = serde_json::from_str(&plan.settings_json).expect("valid settings JSON");
    assert_eq!(
        settings,
        json!({
            "modelProvider": "gemini",
            "model": "gemini-api://modelcat/models/gemini-2.5-pro"
        })
    );
    assert_eq!(
        plan.env.get("GEMINI_API_KEY").map(String::as_str),
        Some(api_key)
    );
    assert_eq!(
        plan.env.get("GOOGLE_GEMINI_BASE_URL").map(String::as_str),
        Some("http://127.0.0.1:19701")
    );
    assert_eq!(
        plan.argv,
        vec![
            "agy".to_string(),
            "--settings".to_string(),
            plan.settings_json.clone(),
            "--model".to_string(),
            "gemini-api://modelcat/models/gemini-2.5-pro".to_string(),
            "--verbose".to_string()
        ]
    );
    assert!(
        plan.shell_command.contains("my '\\''repo'\\'' dir"),
        "POSIX single-quote escaping required in shell_command: {}",
        plan.shell_command
    );
    assert!(plan.shell_command.contains(api_key));
    assert!(
        !plan.display_command.contains(api_key),
        "display_command must mask api_key"
    );
    assert!(plan.display_command.contains("GEMINI_API_KEY='••••'"));

    // Write ephemeral 0700 script and exercise HTTP `/api/launcher/agy/preview` as well.
    let script_path =
        write_ephemeral_script(&env.path().join("launchers"), &plan).expect("write script");
    assert!(script_path.is_file());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&script_path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o700);
    }

    let app = App::open_for_mode(false).await.expect("open app");
    let router = control::router(app.clone());
    let preview_resp = router
        .oneshot(
            Request::post("/api/launcher/agy/preview")
                .header(header::AUTHORIZATION, format!("Bearer {}", app.token))
                .header(header::HOST, "127.0.0.1:19701")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "project_dir": project_dir.to_string_lossy(),
                        "model": "gemini-2.5-pro",
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(preview_resp.status(), StatusCode::OK);
    let preview_json = read_json_body(preview_resp).await;
    assert_eq!(preview_json["base_url"], "http://127.0.0.1:19701");

    // Sentinel `$HOME/.gemini/antigravity-cli/settings.json` must remain byte-for-byte untouched.
    let actual_bytes = std::fs::read(&sentinel_path).unwrap();
    let mtime_after = std::fs::metadata(&sentinel_path)
        .unwrap()
        .modified()
        .unwrap();
    assert_eq!(actual_bytes, sentinel_bytes);
    assert_eq!(mtime_after, mtime_before);
}

/// T10: Empty data dir (no `platform-verified`, no Lima on `PATH`, `HTTPS_PROXY=http://127.0.0.1:1`).
/// `LocalHostState` starts cleanly on loopback, `/healthz` returns `200`, and `/api/status`
/// reports `vm_workspace == false`.
#[tokio::test]
async fn t10_lightweight_local_host_mode_boots_without_vm_or_platform_gate() {
    let _lock = TEST_LOCK.lock().await;
    let env = IsolatedEnv::new("t10-local-host");
    env.env.set("HTTPS_PROXY", "http://127.0.0.1:1");
    env.env.set("HTTP_PROXY", "http://127.0.0.1:1");

    // Strip PATH to an empty directory so `limactl` / external platform binaries cannot exist.
    let empty_bin = env.path().join("empty-bin");
    std::fs::create_dir_all(&empty_bin).unwrap();
    env.env.set("PATH", &empty_bin);

    // Ensure data dir starts completely empty (no platform-verified, no VM files).
    assert!(!env.path().join("platform-verified").exists());

    let cfg_path = env.path().join("target-mode.json");
    let local_host = LocalHostState::from_config_path(cfg_path);
    assert_eq!(
        local_host.current_mode(),
        TargetMode::LocalHost {
            bind: "127.0.0.1:19701".into(),
        }
    );

    // Boot in-process LocalHost server on an ephemeral loopback port (`127.0.0.1:0`).
    let view = local_host
        .set_target_mode(
            TargetMode::LocalHost {
                bind: "127.0.0.1:0".into(),
            },
            None,
        )
        .await
        .expect("LocalHostState must start cleanly without Lima or platform gate");

    assert_eq!(view.mode, "local_host");
    assert!(view.healthy);
    let active_url = view.active_url.expect("active_url must be present");
    let token = view.token.expect("control token must be present");
    assert!(active_url.starts_with("http://127.0.0.1:"));

    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .expect("build loopback client");

    // 1. `/healthz` returns 200 OK.
    let health = client
        .get(format!("{active_url}/healthz"))
        .send()
        .await
        .expect("GET /healthz");
    assert_eq!(health.status(), StatusCode::OK);
    let health_json: Value = health.json().await.expect("parse /healthz JSON");
    assert_eq!(health_json["ok"], true);
    assert_eq!(health_json["name"], "channel-node");

    // 2. `/api/status` returns 200 OK with `vm_workspace == false`.
    let status = client
        .get(format!("{active_url}/api/status"))
        .bearer_auth(&token)
        .send()
        .await
        .expect("GET /api/status");
    assert_eq!(status.status(), StatusCode::OK);
    let status_json: Value = status.json().await.expect("parse /api/status JSON");
    assert_eq!(status_json["vm_workspace"], false);

    // Graceful shutdown.
    local_host.shutdown_local_host().await;
}
