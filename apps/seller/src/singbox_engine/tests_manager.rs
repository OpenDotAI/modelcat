use std::fs;
use std::net::TcpListener as StdTcpListener;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::config::{detect_tun_conflict_with, TunConflictCacheEntry};
use super::manager::{
    pick_listen_port, pick_listen_port_prefer, unix_pid_is_alive, SingBoxPidMeta,
};
use super::tests_profile::sample_profile;
use super::*;

#[cfg(unix)]
#[tokio::test]
async fn singbox_manager_enforces_0600_config_reuses_live_instance_and_cleans_up_on_shutdown() {
    use std::os::unix::fs::PermissionsExt;

    let tmp = std::env::temp_dir().join(format!("mc-sb-test-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&tmp).unwrap();

    // Create a tiny mock sing-box executable (Python 3) that parses `-c <cfg>`,
    // binds 127.0.0.1:<listen_port>, and stays alive until killed.
    let mock_bin = tmp.join("mock-sing-box");
    let script = r#"#!/usr/bin/env python3
import json, socket, sys, time
cfg_path = sys.argv[sys.argv.index("-c") + 1]
with open(cfg_path, "r") as f:
    cfg = json.load(f)
port = cfg["inbounds"][0]["listen_port"]
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", port))
s.listen(8)
while True:
    try:
        conn, _ = s.accept()
        conn.close()
    except Exception:
        time.sleep(0.05)
"#;
    fs::write(&mock_bin, script).unwrap();
    fs::set_permissions(&mock_bin, fs::Permissions::from_mode(0o755)).unwrap();

    let runtime_dir = tmp.join("runtime");
    fs::create_dir_all(&runtime_dir).unwrap();
    let stale_cfg = runtime_dir.join("modelcat-singbox-stale.json");
    let stale_log = runtime_dir.join("modelcat-singbox-stale.log");
    fs::write(&stale_cfg, b"{}").unwrap();
    fs::write(&stale_log, b"old").unwrap();

    let manager = SingBoxManager::with_runtime_dir(runtime_dir.clone());
    assert!(!stale_cfg.exists(), "stale config should be swept on init");
    assert!(!stale_log.exists(), "stale log should be swept on init");
    let profile = sample_profile();

    let proxy1 = manager
        .ensure_proxy_with_binary(
            &mock_bin,
            "https://token.opendot.pro",
            &profile,
            EngineMode::LocalProxy,
        )
        .await
        .expect("mock sing-box should start");
    assert!(proxy1.starts_with("http://127.0.0.1:"));
    assert_eq!(manager.active_count(), 1);
    assert!(manager.is_proxy_url_alive(&proxy1));

    // Verify strict 0700 runtime dir and 0600 config file permissions.
    let dir_mode = fs::metadata(&runtime_dir).unwrap().permissions().mode() & 0o777;
    assert_eq!(dir_mode, 0o700, "runtime dir must be 0700");

    let cfg_paths = manager.active_config_paths();
    assert_eq!(cfg_paths.len(), 1);
    let cfg_path = cfg_paths[0].clone();
    let file_mode = fs::metadata(&cfg_path).unwrap().permissions().mode() & 0o777;
    assert_eq!(file_mode, 0o600, "sing-box config must be 0600");

    let pid_path = cfg_path.with_extension("pid");
    assert!(pid_path.exists(), "sing-box pid sidecar must be created on spawn");
    let pid_mode = fs::metadata(&pid_path).unwrap().permissions().mode() & 0o777;
    assert_eq!(pid_mode, 0o600, "sing-box pid sidecar must be 0600");
    let pid_meta: SingBoxPidMeta =
        serde_json::from_str(&fs::read_to_string(&pid_path).unwrap()).unwrap();
    assert_eq!(pid_meta.parent_pid, std::process::id());
    assert_eq!(pid_meta.config_path, cfg_path.to_string_lossy());
    assert!(unix_pid_is_alive(pid_meta.pid));

    // Second call with identical key reuses the exact same instance.
    let proxy2 = manager
        .ensure_proxy_with_binary(
            &mock_bin,
            "https://token.opendot.pro",
            &profile,
            EngineMode::LocalProxy,
        )
        .await
        .expect("should reuse cached instance");
    assert_eq!(proxy1, proxy2);
    assert_eq!(manager.active_count(), 1);

    // Rotating SNI/rules for the same seat_id spawns a new instance and stops the superseded one.
    let mut rotated = profile.clone();
    rotated.anytls.sni = "rotated-sni.example.net".into();
    let proxy3 = manager
        .ensure_proxy_with_binary(
            &mock_bin,
            "https://token.opendot.pro",
            &rotated,
            EngineMode::LocalProxy,
        )
        .await
        .expect("rotated sni should spawn new instance");
    assert_ne!(proxy3, proxy1);
    assert_eq!(manager.active_count(), 1);
    assert!(!manager.is_proxy_url_alive(&proxy1));
    assert!(!cfg_path.exists(), "superseded config must be deleted");
    assert!(!pid_path.exists(), "superseded pid sidecar must be deleted");

    let rotated_cfg_path = manager.active_config_paths()[0].clone();
    let rotated_pid_path = rotated_cfg_path.with_extension("pid");
    assert!(rotated_pid_path.exists(), "rotated pid sidecar must exist");

    // Shutdown terminates child and removes temp config & pid files.
    manager.shutdown();
    assert_eq!(manager.active_count(), 0);
    assert!(
        !rotated_cfg_path.exists(),
        "temp config must be deleted on shutdown"
    );
    assert!(
        !rotated_pid_path.exists(),
        "temp pid sidecar must be deleted on shutdown"
    );

    let _ = fs::remove_dir_all(&tmp);
}

#[cfg(unix)]
#[test]
fn reap_orphaned_singbox_processes_reaps_dead_parent_orphan_and_protects_live_or_unrelated() {
    use std::os::unix::fs::PermissionsExt;

    let tmp = std::env::temp_dir().join(format!("mc-sb-reap-{}", uuid::Uuid::new_v4()));
    let runtime_dir = tmp.join("runtime");
    fs::create_dir_all(&runtime_dir).unwrap();

    // Obtain a guaranteed-dead PID by spawning and immediately waiting on `true`.
    let mut short_lived = Command::new("/usr/bin/true")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn /usr/bin/true");
    let dead_parent_pid = short_lived.id();
    let _ = short_lived.wait();

    // 1) Genuine orphaned mock sing-box whose parent_pid is dead -> MUST be reaped.
    let mock_singbox = tmp.join("mock-sing-box");
    fs::write(&mock_singbox, "#!/usr/bin/env python3\nimport time\ntime.sleep(30)\n").unwrap();
    fs::set_permissions(&mock_singbox, fs::Permissions::from_mode(0o755)).unwrap();
    let orphan_cfg = runtime_dir.join("modelcat-singbox-orphan1.json");
    let orphan_pid_file = runtime_dir.join("modelcat-singbox-orphan1.pid");
    fs::write(&orphan_cfg, b"{}").unwrap();
    let mut orphan_child = Command::new(&mock_singbox)
        .args(["run", "-c"])
        .arg(&orphan_cfg)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn orphan mock sing-box");
    let orphan_pid = orphan_child.id();
    assert!(unix_pid_is_alive(orphan_pid));
    fs::write(
        &orphan_pid_file,
        serde_json::to_vec(&SingBoxPidMeta {
            pid: orphan_pid,
            parent_pid: dead_parent_pid,
            config_path: orphan_cfg.to_string_lossy().into_owned(),
        })
        .unwrap(),
    )
    .unwrap();

    // 2) Unrelated process (PID reuse simulation) with dead parent_pid -> MUST NOT be killed,
    //    but stale .pid metadata must still be removed.
    let mut unrelated_child = Command::new("/bin/sleep")
        .arg("30")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn unrelated sleep");
    let unrelated_pid = unrelated_child.id();
    let unrelated_cfg = runtime_dir.join("modelcat-singbox-reused.json");
    let unrelated_pid_file = runtime_dir.join("modelcat-singbox-reused.pid");
    fs::write(&unrelated_cfg, b"{}").unwrap();
    fs::write(
        &unrelated_pid_file,
        serde_json::to_vec(&SingBoxPidMeta {
            pid: unrelated_pid,
            parent_pid: dead_parent_pid,
            config_path: unrelated_cfg.to_string_lossy().into_owned(),
        })
        .unwrap(),
    )
    .unwrap();

    // 3) Live parent (current process) -> MUST NOT be reaped and its files MUST remain protected.
    let live_cfg = runtime_dir.join("modelcat-singbox-liveparent.json");
    let live_pid_file = runtime_dir.join("modelcat-singbox-liveparent.pid");
    fs::write(&live_cfg, b"{}").unwrap();
    fs::write(
        &live_pid_file,
        serde_json::to_vec(&SingBoxPidMeta {
            pid: unrelated_pid,
            parent_pid: std::process::id(),
            config_path: live_cfg.to_string_lossy().into_owned(),
        })
        .unwrap(),
    )
    .unwrap();

    // Trigger reaping + sweep via SingBoxManager::with_runtime_dir.
    let _manager = SingBoxManager::with_runtime_dir(runtime_dir.clone());

    // Reap zombie status of our test child so kill(pid, 0) reflects real exit.
    let orphan_status = orphan_child.wait().expect("orphan should have been terminated");
    assert!(!orphan_status.success(), "orphan mock sing-box must be terminated");
    assert!(!orphan_pid_file.exists(), "orphan pid file must be removed");
    assert!(!orphan_cfg.exists(), "orphan config file must be swept");

    // Unrelated PID must STILL be alive!
    assert!(
        matches!(unrelated_child.try_wait(), Ok(None)),
        "unrelated PID must never be killed on PID-reuse mismatch"
    );
    assert!(!unrelated_pid_file.exists(), "stale unrelated pid file must be removed");
    assert!(!unrelated_cfg.exists(), "stale unrelated config must be swept");

    // Live-parent metadata and config must remain untouched!
    assert!(live_pid_file.exists(), "live parent pid file must be protected");
    assert!(live_cfg.exists(), "live parent config file must be protected");

    // Clean up unrelated test child and temp dir.
    let _ = unrelated_child.kill();
    let _ = unrelated_child.wait();
    let _ = fs::remove_dir_all(&tmp);
}

#[test]
fn pick_listen_port_prefers_free_port_and_falls_back_when_occupied() {
    // Claim an ephemeral port, release it to get a known free port, then test both free & occupied cases.
    let probe = StdTcpListener::bind("127.0.0.1:0").expect("bind probe");
    let target_port = probe.local_addr().unwrap().port();

    // While occupied, pick_listen_port_prefer must fall back to a different ephemeral port.
    let fallback = pick_listen_port_prefer(Some(target_port)).expect("fallback port");
    assert_ne!(fallback, 0);
    assert_ne!(
        fallback, target_port,
        "occupied preferred port must fall back to another free loopback port"
    );

    // Once released, pick_listen_port_prefer should select the preferred port.
    drop(probe);
    let chosen = pick_listen_port_prefer(Some(target_port)).expect("preferred port");
    assert_eq!(
        chosen, target_port,
        "unoccupied preferred port should be chosen deterministically"
    );

    // Under #[cfg(test)], pick_listen_port() binds :0 directly so parallel tests never race on 19708.
    let test_port = pick_listen_port().expect("test ephemeral port");
    assert_ne!(test_port, 0);
}

#[tokio::test]
async fn detect_existing_tun_conflict_async_caches_within_ttl_and_times_out_non_blocking() {
    use std::sync::atomic::AtomicUsize;
    use std::sync::Arc;

    let cache: Mutex<Option<TunConflictCacheEntry>> = Mutex::new(None);
    let calls = Arc::new(AtomicUsize::new(0));

    // 1) First call executes probe and caches result.
    let calls1 = Arc::clone(&calls);
    let first = detect_tun_conflict_with(
        &cache,
        Duration::from_secs(15),
        Duration::from_secs(2),
        move || {
            calls1.fetch_add(1, Ordering::SeqCst);
            Some("conflict utun9".to_owned())
        },
    )
    .await;
    assert_eq!(first.as_deref(), Some("conflict utun9"));
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    // 2) Second call within TTL hits cache without spawning probe again.
    let calls2 = Arc::clone(&calls);
    let second = detect_tun_conflict_with(
        &cache,
        Duration::from_secs(15),
        Duration::from_secs(2),
        move || {
            calls2.fetch_add(1, Ordering::SeqCst);
            Some("should-not-run".to_owned())
        },
    )
    .await;
    assert_eq!(second.as_deref(), Some("conflict utun9"));
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    // 3) Expired TTL refreshes cache via new probe.
    let calls3 = Arc::clone(&calls);
    let refreshed = detect_tun_conflict_with(
        &cache,
        Duration::ZERO,
        Duration::from_secs(2),
        move || {
            calls3.fetch_add(1, Ordering::SeqCst);
            None
        },
    )
    .await;
    assert_eq!(refreshed, None);
    assert_eq!(calls.load(Ordering::SeqCst), 2);

    // 4) Hanging probe times out cleanly without stalling concurrent async tasks.
    let fresh_cache: Mutex<Option<TunConflictCacheEntry>> = Mutex::new(None);
    let started = Instant::now();
    let ticker = tokio::spawn(async {
        tokio::time::sleep(Duration::from_millis(20)).await;
        42_u32
    });
    let timed_out = detect_tun_conflict_with(
        &fresh_cache,
        Duration::from_secs(15),
        Duration::from_millis(80),
        || {
            std::thread::sleep(Duration::from_millis(350));
            Some("late".to_owned())
        },
    )
    .await;
    assert_eq!(timed_out, None);
    assert!(
        started.elapsed() < Duration::from_millis(300),
        "timeout should bound slow probe promptly"
    );
    assert_eq!(ticker.await.expect("concurrent task completes"), 42);
}

#[test]
fn singbox_config_passes_binary_check_when_available() {
    let Some(bin) = find_singbox_binary() else {
        return;
    };
    let profile = EgressProfile {
        mode: "anytls".into(),
        seat_id: "seat-check-1".into(),
        node_id: "node-check-1".into(),
        region: "JP".into(),
        ip_type: "isp".into(),
        tier: "dedicated".into(),
        node_status: "online".into(),
        quota_bytes: None,
        bonus_quota_bytes: None,
        used_bytes: None,
        bandwidth_mbps: None,
        expires_at: None,
        seat_status: None,
        provisioned: Some(true),
        anytls: AnyTlsSpec {
            server: "egress.example.com".into(),
            server_port: 443,
            sni: "egress.example.com".into(),
            username: String::new(),
            password: "check-only-password".into(),
            insecure: false,
        },
        rules: EgressRules {
            ai_processes: vec!["claude".into(), "codex".into()],
            ai_domains: vec!["openai.com".into(), "anthropic.com".into()],
        },
        fallback_wss_relay: false,
    };
    let tmp = std::env::temp_dir().join(format!(
        "modelcat-singbox-check-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&tmp).expect("create temp dir");
    let mut fallback_profile = profile.clone();
    fallback_profile.rules.ai_domains.clear();
    for (label, target_profile, mode) in [
        ("local-proxy", &profile, EngineMode::LocalProxy),
        ("local-proxy-fallback", &fallback_profile, EngineMode::LocalProxy),
        ("process-tun", &profile, EngineMode::ProcessTun),
    ] {
        let cfg_path = tmp.join(format!("{label}.json"));
        let cfg_bytes =
            serde_json::to_vec_pretty(&build_singbox_config(target_profile, 19708, mode))
                .expect("serialize singbox config");
        fs::write(&cfg_path, cfg_bytes).expect("write config");
        let output = Command::new(&bin)
            .args(["check", "-c"])
            .arg(&cfg_path)
            .stdin(Stdio::null())
            .output()
            .expect("run sing-box check");
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(
            output.status.success(),
            "sing-box check failed for {label}: stdout={stdout} stderr={stderr}"
        );
        assert!(
            stdout.trim().is_empty() && stderr.trim().is_empty(),
            "sing-box check emitted warnings/deprecations for {label}: stdout={stdout:?} stderr={stderr:?}"
        );
    }
    let _ = fs::remove_dir_all(&tmp);
}

#[test]
fn package_modelcat_script_bundles_singbox_for_linux() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let project_root = manifest_dir
        .parent()
        .and_then(|p| p.parent())
        .expect("project root");
    let script = project_root.join("scripts/package-modelcat.ts");
    if !script.is_file() {
        panic!("missing scripts/package-modelcat.ts at {}", script.display());
    }
    let tmp = std::env::temp_dir().join(format!(
        "modelcat-pkg-singbox-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&tmp).expect("create temp dir");
    let dummy_bin = tmp.join("modelcat-dummy");
    let dummy_sb = tmp.join("sing-box");
    let dummy_lic = tmp.join("sing-box-LICENSE.txt");
    let out_dir = tmp.join("out");
    fs::write(&dummy_bin, b"#!/bin/sh\nexit 0\n").unwrap();
    fs::write(&dummy_sb, b"#!/bin/sh\nexit 0\n").unwrap();
    fs::write(&dummy_lic, b"GPL-3.0-or-later\n").unwrap();

    let status = Command::new("node")
        .arg(&script)
        .args(["--binary"])
        .arg(&dummy_bin)
        .args([
            "--target",
            "x86_64-unknown-linux-gnu",
            "--version",
            "0.2.0-test.1",
            "--output",
        ])
        .arg(&out_dir)
        .args(["--singbox"])
        .arg(&dummy_sb)
        .args(["--singbox-license"])
        .arg(&dummy_lic)
        .stdin(Stdio::null())
        .output()
        .expect("run package-modelcat.ts");
    assert!(
        status.status.success(),
        "package-modelcat.ts failed: {}",
        String::from_utf8_lossy(&status.stderr)
    );
    let archive_path = out_dir.join("modelcat-x86_64-unknown-linux-gnu.tar.gz");
    assert!(archive_path.is_file(), "linux archive must be created");

    let file = fs::File::open(&archive_path).expect("open linux archive");
    let decoder = flate2::read::GzDecoder::new(file);
    let mut archive = tar::Archive::new(decoder);
    let mut modes = std::collections::BTreeMap::new();
    for entry in archive.entries().expect("read tar entries") {
        let entry = entry.expect("tar entry");
        let path = entry.path().expect("tar entry path").to_string_lossy().into_owned();
        let mode = entry.header().mode().expect("tar entry mode");
        modes.insert(path, mode);
    }
    assert!(modes.contains_key("modelcat"), "missing modelcat: {modes:?}");
    assert!(
        (modes.get("modelcat").copied().unwrap_or(0) & 0o111) != 0,
        "modelcat must be executable"
    );
    assert!(modes.contains_key("sing-box"), "missing sing-box: {modes:?}");
    assert!(
        (modes.get("sing-box").copied().unwrap_or(0) & 0o111) != 0,
        "sing-box must be executable"
    );
    assert!(
        modes.contains_key("licenses/sing-box-LICENSE.txt"),
        "missing sing-box license: {modes:?}"
    );
    let _ = fs::remove_dir_all(&tmp);
}
