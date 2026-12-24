use super::manager::ChildKillGuard;
use super::probe::{
    build_remote_probe_command, build_ssh_forward_args_with_options,
    build_ssh_probe_args_with_options, format_ssh_stderr_error, ssh_supports_fork_after_auth,
};
use super::*;
use std::{
    io::Read,
    net::TcpListener,
    process::{Command, Stdio},
};

#[test]
fn validate_ssh_target_accepts_valid_and_rejects_injection() {
    assert_eq!(validate_ssh_target("macmini").unwrap(), "macmini");
    assert_eq!(
        validate_ssh_target("creek@192.168.1.10").unwrap(),
        "creek@192.168.1.10"
    );
    assert_eq!(
        validate_ssh_target("user@host.example.com").unwrap(),
        "user@host.example.com"
    );
    assert_eq!(
        validate_ssh_target("  dev_1@10.0.0.8  ").unwrap(),
        "dev_1@10.0.0.8"
    );

    assert!(validate_ssh_target("").is_err());
    assert!(validate_ssh_target("   ").is_err());
    assert!(validate_ssh_target("-oProxyCommand=id").is_err());
    assert!(validate_ssh_target("-F/tmp/evil").is_err());
    assert!(validate_ssh_target("host name").is_err());
    assert!(validate_ssh_target("host\tname").is_err());
    assert!(validate_ssh_target("host\nname").is_err());
    assert!(validate_ssh_target("host\0name").is_err());
    assert!(validate_ssh_target(&"a".repeat(256)).is_err());
}

#[test]
fn parse_ssh_config_aliases_filters_wildcards_and_deduplicates() {
    let sample = r#"
# Global defaults
Host *
    ServerAliveInterval 30

Host macmini mac-mini-2
    HostName 192.168.1.10
    User creek

host seoul !seoul-bad prod-* test-?
    HostName 203.0.113.5

Host=macmini
    Port 2222

Host -badflag "gpu-box" # inline comment
    HostName 10.0.0.9
"#;
    let aliases = parse_ssh_config_aliases_from_str(sample);
    assert_eq!(aliases, vec!["macmini", "mac-mini-2", "seoul", "gpu-box"]);
}

#[test]
fn ssh_host_store_persists_atomically_with_0600_and_redacts_token() {
    let dir = std::env::temp_dir().join(format!("modelcat-ssh-store-{}", uuid::Uuid::new_v4()));
    let path = dir.join(SSH_HOSTS_FILE);
    let mgr = SshTunnelManager::new(path.clone());

    let saved = mgr
        .save_host(SshHostSaveInput {
            id: None,
            name: "Mac Mini".into(),
            ssh_target: "macmini".into(),
            ssh_port: Some(2222),
            remote_port: Some(19701),
            connect_timeout_secs: None,
            remote_token: Some("super-secret-remote-token".into()),
            clear_token: false,
        })
        .unwrap();
    assert_eq!(saved.hosts.len(), 1);
    assert_eq!(saved.hosts[0].id, saved.id);
    assert_eq!(saved.hosts[0].name, "Mac Mini");
    assert_eq!(saved.hosts[0].ssh_target, "macmini");
    assert_eq!(saved.hosts[0].ssh_port, Some(2222));
    assert_eq!(saved.hosts[0].remote_port, Some(19701));
    assert!(saved.hosts[0].has_saved_token);

    // Serialized view returned to frontend must never leak raw remote_token.
    let view_json = serde_json::to_string(&saved).unwrap();
    assert!(!view_json.contains("super-secret-remote-token"));

    // Debug representation of profile must redact token.
    let raw_profile = mgr.store().get(&saved.id).unwrap();
    let debug_str = format!("{raw_profile:?}");
    assert!(!debug_str.contains("super-secret-remote-token"));
    assert!(debug_str.contains("[REDACTED]"));

    // Unix permissions must be 0o600.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "ssh_hosts.json must be 0o600, got {mode:o}");
    }

    // Update without supplying token preserves saved token.
    let updated = mgr
        .save_host(SshHostSaveInput {
            id: Some(saved.id.clone()),
            name: "Studio Mac Mini".into(),
            ssh_target: "creek@192.168.1.10".into(),
            ssh_port: None,
            remote_port: None,
            connect_timeout_secs: None,
            remote_token: None,
            clear_token: false,
        })
        .unwrap();
    assert_eq!(updated.hosts.len(), 1);
    assert_eq!(updated.hosts[0].name, "Studio Mac Mini");
    assert_eq!(updated.hosts[0].ssh_target, "creek@192.168.1.10");
    assert!(updated.hosts[0].has_saved_token);
    assert_eq!(
        mgr.store().get(&saved.id).unwrap().remote_token.as_deref(),
        Some("super-secret-remote-token")
    );

    // Clearing token explicitly removes it.
    let cleared = mgr
        .save_host(SshHostSaveInput {
            id: Some(saved.id.clone()),
            name: "Studio Mac Mini".into(),
            ssh_target: "creek@192.168.1.10".into(),
            ssh_port: None,
            remote_port: None,
            connect_timeout_secs: None,
            remote_token: None,
            clear_token: true,
        })
        .unwrap();
    assert!(!cleared.hosts[0].has_saved_token);

    // Delete removes the host.
    let rt = tokio::runtime::Runtime::new().unwrap();
    let after_del = rt.block_on(mgr.delete_host(&saved.id)).unwrap();
    assert!(after_del.hosts.is_empty());

    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn build_ssh_forward_args_enforces_security_options_and_separator() {
    let args = build_ssh_forward_args("macmini", None, 41234, 19701).unwrap();
    assert!(args.contains(&"-N".to_string()));
    assert!(args.contains(&"-T".to_string()));
    assert!(args.contains(&"BatchMode=yes".to_string()));
    assert!(
        args.windows(2).any(|w| w == ["-o", "Compression=yes"]),
        "expected -o Compression=yes in ssh forward args: {args:?}"
    );
    assert!(args.contains(&"ExitOnForwardFailure=yes".to_string()));
    assert!(args.contains(&"127.0.0.1:41234:127.0.0.1:19701".to_string()));
    let sep_idx = args.iter().position(|a| a == "--").unwrap();
    assert_eq!(args[sep_idx + 1], "macmini");
    assert!(!args.contains(&"-p".to_string()));

    let args_with_port =
        build_ssh_forward_args("creek@192.168.1.10", Some(2222), 51000, 19700).unwrap();
    let p_idx = args_with_port.iter().position(|a| a == "-p").unwrap();
    assert_eq!(args_with_port[p_idx + 1], "2222");
    let sep_idx2 = args_with_port.iter().position(|a| a == "--").unwrap();
    assert_eq!(args_with_port[sep_idx2 + 1], "creek@192.168.1.10");

    // Reject leading dash target & zero ports.
    assert!(build_ssh_forward_args("-oProxyCommand=id", None, 41234, 19701).is_err());
    assert!(build_ssh_forward_args("macmini", Some(0), 41234, 19701).is_err());
    assert!(build_ssh_forward_args("macmini", None, 0, 19701).is_err());
    assert!(build_ssh_forward_args("macmini", None, 41234, 0).is_err());
}

#[cfg(unix)]
#[test]
fn remote_probe_command_discovers_port_and_token_under_sh() {
    use std::io::Write;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let expected_token = "probe-secret-token-xyz";
    let server = std::thread::spawn(move || {
        for _ in 0..4 {
            let Ok((mut stream, _)) = listener.accept() else {
                break;
            };
            let mut req = [0u8; 2048];
            let n = stream.read(&mut req).unwrap_or(0);
            let text = String::from_utf8_lossy(&req[..n]);
            let first_line = text.lines().next().unwrap_or("");
            let (status, body) = if first_line.contains("GET /healthz ") {
                ("200 OK", r#"{"ok":true,"name":"channel-node"}"#)
            } else if first_line.contains("GET /api/status ") {
                let authed = text.lines().any(|line| {
                    line.eq_ignore_ascii_case(&format!("authorization: Bearer {expected_token}"))
                });
                if authed {
                    ("200 OK", r#"{"ok":true}"#)
                } else {
                    ("401 Unauthorized", r#"{"error":"unauthorized"}"#)
                }
            } else {
                ("404 Not Found", r#"{"error":"not_found"}"#)
            };
            let resp = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes());
            let _ = stream.flush();
            if first_line.contains("GET /api/status ")
                && text.lines().any(|line| {
                    line.eq_ignore_ascii_case(&format!("authorization: Bearer {expected_token}"))
                })
            {
                break;
            }
        }
    });

    let base = std::env::temp_dir().join(format!("modelcat-probe-{}", uuid::Uuid::new_v4()));
    let stale_dir = base.join("stale");
    let active_dir = base.join("active");
    std::fs::create_dir_all(&stale_dir).unwrap();
    std::fs::create_dir_all(&active_dir).unwrap();
    // Put a stale token in CHANNEL_NODE_DATA (checked first) and the valid token in MODELCAT_DATA
    // whose control.port matches the live port.
    std::fs::write(stale_dir.join("control.port"), "19999\n").unwrap();
    std::fs::write(stale_dir.join("control.token"), "stale-old-token-401\n").unwrap();
    std::fs::write(active_dir.join("control.port"), format!("{port}\n")).unwrap();
    std::fs::write(active_dir.join("control.token"), format!("{expected_token}\n")).unwrap();

    let cmd_str = build_remote_probe_command(Some(port), true);
    let output = Command::new("/bin/sh")
        .arg("-c")
        .arg(&cmd_str)
        .env("HOME", &base)
        .env("CHANNEL_NODE_DATA", &stale_dir)
        .env("MODELCAT_DATA", &active_dir)
        .output()
        .unwrap();
    let _ = server.join();
    let _ = std::fs::remove_dir_all(&base);

    assert!(
        output.status.success(),
        "probe script failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        stdout.contains(&format!("MODELCAT_PORT={port}")),
        "expected port {port} in stdout: {stdout}"
    );
    assert!(
        stdout.contains(&format!("MODELCAT_TOKEN={expected_token}")),
        "expected verified active token (skipping stale token) in stdout: {stdout}"
    );
}

#[cfg(unix)]
#[test]
fn child_kill_guard_kills_and_reaps_on_drop_and_disarms_on_take() {
    let child = Command::new("/bin/sleep")
        .arg("30")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn sleep");
    let pid = child.id() as libc::pid_t;
    {
        let _guard = ChildKillGuard::new(child);
        assert_eq!(
            unsafe { libc::kill(pid, 0) },
            0,
            "child should be alive before drop"
        );
    }
    // After Drop, child must be killed and reaped (ESRCH).
    assert_ne!(
        unsafe { libc::kill(pid, 0) },
        0,
        "ChildKillGuard must kill and reap child on drop"
    );

    // Disarming via take() must NOT kill the child when the guard drops.
    let child2 = Command::new("/bin/sleep")
        .arg("30")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn sleep 2");
    let pid2 = child2.id() as libc::pid_t;
    let mut taken = {
        let mut guard = ChildKillGuard::new(child2);
        guard.take().expect("taken child")
    };
    assert_eq!(
        unsafe { libc::kill(pid2, 0) },
        0,
        "disarmed guard must leave taken child alive"
    );
    let _ = taken.kill();
    let _ = taken.wait();
}

#[test]
fn deterministic_local_port_is_stable_and_in_range() {
    let samples = [
        "mac-mini-studio",
        "00000000-0000-0000-0000-000000000001",
        "a9c4b218-6d3e-4f10-81c9-2b9f3a11e704",
        "gpu-box",
        "",
    ];
    for id in samples {
        let p1 = deterministic_local_port(id);
        let p2 = deterministic_local_port(id);
        assert_eq!(p1, p2, "port must be deterministic for profile {id:?}");
        assert!(
            (29100..=29999).contains(&p1),
            "port {p1} out of expected 29100..=29999 range for {id:?}"
        );
    }
    assert_ne!(
        deterministic_local_port("host-alpha"),
        deterministic_local_port("host-beta")
    );
}

#[test]
fn allocate_local_tunnel_port_prefers_deterministic_and_falls_back_when_occupied() {
    let profile_id = "test-profile-stable-port-check";
    let preferred = deterministic_local_port(profile_id);
    // Occupy the preferred port to test fallback cleanly even if something else is on it.
    if let Ok(blocker) = TcpListener::bind(("127.0.0.1", preferred)) {
        let fallback = allocate_local_tunnel_port(profile_id).unwrap();
        assert_ne!(fallback, preferred);
        assert!(fallback > 0);
        drop(blocker);

        let reclaimed = allocate_local_tunnel_port(profile_id).unwrap();
        assert_eq!(reclaimed, preferred);
    } else {
        let fallback = allocate_local_tunnel_port(profile_id).unwrap();
        assert!(fallback > 0);
    }
}

#[cfg(unix)]
#[test]
fn same_host_reconnect_reuses_healthy_live_tunnel_with_rotated_token_and_keeps_origin_allowed() {
    use std::io::Write;

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let local_port = listener.local_addr().unwrap().port();
    let rotated_token = "rotated-control-token-after-restart";
    let server = std::thread::spawn(move || {
        for _ in 0..4 {
            let Ok((mut stream, _)) = listener.accept() else {
                break;
            };
            let mut req = [0u8; 2048];
            let n = stream.read(&mut req).unwrap_or(0);
            let text = String::from_utf8_lossy(&req[..n]);
            let first_line = text.lines().next().unwrap_or("");
            let (status, body) = if first_line.contains("GET /healthz ") {
                ("200 OK", r#"{"ok":true,"name":"channel-node"}"#)
            } else if first_line.contains("GET /api/status ") {
                let authed = text.lines().any(|line| {
                    line.eq_ignore_ascii_case(&format!("authorization: Bearer {rotated_token}"))
                });
                if authed {
                    ("200 OK", r#"{"ok":true}"#)
                } else {
                    ("401 Unauthorized", r#"{"error":"unauthorized"}"#)
                }
            } else {
                ("404 Not Found", r#"{"error":"not_found"}"#)
            };
            let resp = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes());
            let _ = stream.flush();
            if first_line.contains("GET /api/status ") {
                break;
            }
        }
    });

    let dir = std::env::temp_dir().join(format!("modelcat-ssh-reuse-{}", uuid::Uuid::new_v4()));
    let mgr = SshTunnelManager::new(dir.join(SSH_HOSTS_FILE));
    let child = Command::new("/bin/sleep")
        .arg("30")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn sleep");
    let pid = child.id() as libc::pid_t;
    mgr.install_test_tunnel(
        "host-macmini",
        "macmini",
        local_port,
        19701,
        "old-pre-restart-token",
        child,
    );

    let origin = format!("http://127.0.0.1:{local_port}");
    assert!(mgr.is_origin_allowed(&origin));

    let profile = SshHostProfile {
        id: "host-macmini".into(),
        name: "Mac mini".into(),
        ssh_target: "macmini".into(),
        ssh_port: None,
        remote_port: Some(19701),
        connect_timeout_secs: None,
        remote_token: None,
        last_connected_at: None,
    };

    let rt = tokio::runtime::Runtime::new().unwrap();
    let http = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .unwrap();
    let reused = rt
        .block_on(mgr.try_reuse_or_reap_same_host_tunnel(&profile, 19701, rotated_token, &http))
        .expect("healthy live same-host tunnel should be reused in place");

    assert_eq!(reused.origin, origin);
    assert_eq!(reused.local_port, local_port);
    assert_eq!(reused.token, rotated_token);
    assert!(
        mgr.is_origin_allowed(&origin),
        "allowed_origin must remain enabled immediately on reconnect return"
    );
    let (ep_origin, ep_token, is_loopback) = mgr.active_endpoint().expect("active endpoint");
    assert_eq!(ep_origin, origin);
    assert_eq!(ep_token, rotated_token);
    assert!(is_loopback);
    assert_eq!(
        unsafe { libc::kill(pid, 0) },
        0,
        "reused tunnel child must remain alive"
    );

    mgr.disconnect_sync();
    assert!(!mgr.is_origin_allowed(&origin));
    let _ = server.join();
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn same_host_reconnect_reaps_stale_live_tunnel_when_remote_port_changes_or_health_fails() {
    let dir = std::env::temp_dir().join(format!("modelcat-ssh-reap-{}", uuid::Uuid::new_v4()));
    let mgr = SshTunnelManager::new(dir.join(SSH_HOSTS_FILE));
    let child = Command::new("/bin/sleep")
        .arg("30")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn sleep");
    let pid = child.id() as libc::pid_t;
    // Bind and drop an unused port so healthz fails immediately (simulating stale forward).
    let unused_port = {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    mgr.install_test_tunnel(
        "host-macmini",
        "macmini",
        unused_port,
        19701,
        "old-token",
        child,
    );

    let profile = SshHostProfile {
        id: "host-macmini".into(),
        name: "Mac mini".into(),
        ssh_target: "macmini".into(),
        ssh_port: None,
        remote_port: Some(19701),
        connect_timeout_secs: None,
        remote_token: None,
        last_connected_at: None,
    };

    let rt = tokio::runtime::Runtime::new().unwrap();
    let http = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_millis(500))
        .build()
        .unwrap();
    let reused = rt.block_on(mgr.try_reuse_or_reap_same_host_tunnel(
        &profile,
        19701,
        "new-token",
        &http,
    ));
    assert!(
        reused.is_none(),
        "unhealthy same-host tunnel must not be reused"
    );
    assert_ne!(
        unsafe { libc::kill(pid, 0) },
        0,
        "stale same-host tunnel child must be killed & reaped before reclaiming deterministic port"
    );
    assert!(
        !mgr.is_origin_allowed(&format!("http://127.0.0.1:{unused_port}")),
        "stale origin must be cleared after reaping"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn probe_active_web_assets_etag_detects_upgrade_and_survives_transient_errors() {
    use std::sync::{
        atomic::{AtomicU8, Ordering},
        Arc,
    };

    let dir = std::env::temp_dir().join(format!(
        "modelcat-ssh-probe-etag-{}",
        uuid::Uuid::new_v4()
    ));
    let mgr = SshTunnelManager::new(dir.join("ssh-hosts.json"));
    let child = Command::new("/bin/sleep")
        .arg("30")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn sleep");

    let phase = Arc::new(AtomicU8::new(0));
    let phase_srv = Arc::clone(&phase);
    let rt = tokio::runtime::Runtime::new().unwrap();
    let port = rt.block_on(async {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = axum::Router::new().route(
            "/healthz",
            axum::routing::get(move || {
                let phase = Arc::clone(&phase_srv);
                async move {
                    match phase.load(Ordering::SeqCst) {
                        0 => (
                            axum::http::StatusCode::OK,
                            axum::Json(serde_json::json!({
                                "ok": true,
                                "name": "channel-node",
                                "web_assets_etag": "1111111111111111",
                            })),
                        ),
                        1 => (
                            axum::http::StatusCode::SERVICE_UNAVAILABLE,
                            axum::Json(serde_json::json!({ "ok": false })),
                        ),
                        _ => (
                            axum::http::StatusCode::OK,
                            axum::Json(serde_json::json!({
                                "ok": true,
                                "name": "channel-node",
                                "web_assets_etag": "2222222222222222",
                            })),
                        ),
                    }
                }
            }),
        );
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        addr.port()
    });

    mgr.install_test_tunnel("host-macmini", "macmini", port, 19701, "tok", child);

    rt.block_on(async {
        assert_eq!(
            mgr.probe_active_web_assets_etag().await.as_deref(),
            Some("1111111111111111")
        );
        assert_eq!(
            mgr.list_response().web_assets_etag.as_deref(),
            Some("1111111111111111")
        );

        // Transient 503 during remote restart must NOT drop connection or wipe last etag.
        phase.store(1, Ordering::SeqCst);
        assert_eq!(mgr.probe_active_web_assets_etag().await, None);
        let list_mid = mgr.list_response();
        assert!(list_mid.connected);
        assert_eq!(
            list_mid.web_assets_etag.as_deref(),
            Some("1111111111111111")
        );

        // Upgraded daemon returns a new web_assets_etag.
        phase.store(2, Ordering::SeqCst);
        assert_eq!(
            mgr.probe_active_web_assets_etag().await.as_deref(),
            Some("2222222222222222")
        );
        let list_after = mgr.list_response();
        assert!(list_after.connected);
        assert_eq!(
            list_after.web_assets_etag.as_deref(),
            Some("2222222222222222")
        );
    });

    mgr.disconnect_sync();
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn multi_tunnel_concurrent_hosts_select_local_disconnect_host_and_delete() {
    let dir = std::env::temp_dir().join(format!(
        "modelcat-ssh-multitunnel-{}",
        uuid::Uuid::new_v4()
    ));
    let mgr = SshTunnelManager::new(dir.join(SSH_HOSTS_FILE));

    let saved_a = mgr
        .save_host(SshHostSaveInput {
            id: Some("host-a".into()),
            name: "Mac Mini".into(),
            ssh_target: "macmini".into(),
            ssh_port: None,
            remote_port: Some(19701),
            connect_timeout_secs: None,
            remote_token: Some("tok-a".into()),
            clear_token: false,
        })
        .unwrap();
    assert_eq!(saved_a.id, "host-a");

    let saved_b = mgr
        .save_host(SshHostSaveInput {
            id: Some("host-b".into()),
            name: "Linux GPU".into(),
            ssh_target: "gpu-box".into(),
            ssh_port: Some(2222),
            remote_port: Some(19702),
            connect_timeout_secs: None,
            remote_token: Some("tok-b".into()),
            clear_token: false,
        })
        .unwrap();
    assert_eq!(saved_b.id, "host-b");

    let spawn_sleep = || {
        Command::new("/bin/sleep")
            .arg("30")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn sleep")
    };

    let child_a = spawn_sleep();
    let pid_a = child_a.id() as libc::pid_t;
    let child_b = spawn_sleep();
    let pid_b = child_b.id() as libc::pid_t;

    // Connect Host A as active sidebar host, then connect Host B in background (activate_sidebar = false).
    mgr.install_test_tunnel_with_mode("host-a", "macmini", 29111, 19701, "tok-a", child_a, true);
    mgr.install_test_tunnel_with_mode("host-b", "gpu-box", 29222, 19702, "tok-b", child_b, false);

    // Both origins must be allowed simultaneously!
    assert!(mgr.is_origin_allowed("http://127.0.0.1:29111"));
    assert!(mgr.is_origin_allowed("http://127.0.0.1:29222"));

    // Active sidebar host remains Host A.
    let (active_origin, active_token, _) = mgr.active_endpoint().expect("active host A");
    assert_eq!(active_origin, "http://127.0.0.1:29111");
    assert_eq!(active_token, "tok-a");

    // Per-host endpoints resolve independently.
    assert_eq!(
        mgr.endpoint_for_host("host-a"),
        Some(("http://127.0.0.1:29111".into(), "tok-a".into(), true))
    );
    assert_eq!(
        mgr.endpoint_for_host("host-b"),
        Some(("http://127.0.0.1:29222".into(), "tok-b".into(), true))
    );

    let list = mgr.list_response();
    assert_eq!(list.active_host_id.as_deref(), Some("host-a"));
    assert!(list.connected);
    assert_eq!(
        list.connected_host_ids,
        vec!["host-a".to_string(), "host-b".to_string()]
    );
    assert_eq!(list.tunnels.len(), 2);
    assert!(list.hosts.iter().all(|h| h.connected));

    // select_local() clears active_host_id WITHOUT killing either background tunnel!
    let local_list = mgr.select_local();
    assert_eq!(local_list.active_host_id, None);
    assert!(!local_list.connected);
    assert_eq!(
        local_list.connected_host_ids,
        vec!["host-a".to_string(), "host-b".to_string()]
    );
    assert!(mgr.is_origin_allowed("http://127.0.0.1:29111"));
    assert!(mgr.is_origin_allowed("http://127.0.0.1:29222"));
    assert!(mgr.active_endpoint().is_none());
    assert!(mgr.endpoint_for_host("host-a").is_some());
    assert!(mgr.endpoint_for_host("host-b").is_some());
    assert_eq!(unsafe { libc::kill(pid_a, 0) }, 0);
    assert_eq!(unsafe { libc::kill(pid_b, 0) }, 0);

    // disconnect_host(host-a) kills ONLY Host A; Host B stays alive!
    let rt = tokio::runtime::Runtime::new().unwrap();
    let after_disc_a = rt.block_on(mgr.disconnect_host("host-a"));
    assert_eq!(after_disc_a.connected_host_ids, vec!["host-b".to_string()]);
    assert!(!mgr.is_origin_allowed("http://127.0.0.1:29111"));
    assert!(mgr.is_origin_allowed("http://127.0.0.1:29222"));
    assert!(mgr.endpoint_for_host("host-a").is_none());
    assert!(mgr.endpoint_for_host("host-b").is_some());
    assert_ne!(unsafe { libc::kill(pid_a, 0) }, 0, "Host A child must be killed & reaped");
    assert_eq!(unsafe { libc::kill(pid_b, 0) }, 0, "Host B child must stay alive");

    // delete_host(host-b) kills Host B & removes it from store while Host A profile stays saved.
    let after_del_b = rt.block_on(mgr.delete_host("host-b")).unwrap();
    assert!(after_del_b.connected_host_ids.is_empty());
    assert_eq!(after_del_b.hosts.len(), 1);
    assert_eq!(after_del_b.hosts[0].id, "host-a");
    assert!(!mgr.is_origin_allowed("http://127.0.0.1:29222"));
    assert_ne!(unsafe { libc::kill(pid_b, 0) }, 0, "Host B child must be killed & reaped on delete");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn ssh_host_store_upsert_edit_rename_update_and_clear_token() {
    let dir = std::env::temp_dir().join(format!(
        "modelcat-ssh-edit-{}",
        uuid::Uuid::new_v4()
    ));
    let store = SshHostStore::new(dir.join(SSH_HOSTS_FILE));

    let (id, _) = store
        .upsert(SshHostSaveInput {
            id: None,
            name: "Mac Mini".into(),
            ssh_target: "macmini".into(),
            ssh_port: Some(22),
            remote_port: Some(19701),
            connect_timeout_secs: None,
            remote_token: Some("initial-secret".into()),
            clear_token: false,
        })
        .unwrap();

    // Rename only: preserves saved token and ports.
    let (same_id, hosts) = store
        .upsert(SshHostSaveInput {
            id: Some(id.clone()),
            name: "Office Mac Mini".into(),
            ssh_target: "macmini".into(),
            ssh_port: Some(22),
            remote_port: Some(19701),
            connect_timeout_secs: None,
            remote_token: None,
            clear_token: false,
        })
        .unwrap();
    assert_eq!(same_id, id);
    assert_eq!(hosts.len(), 1);
    assert_eq!(hosts[0].name, "Office Mac Mini");
    assert_eq!(hosts[0].remote_token.as_deref(), Some("initial-secret"));

    // Update token explicitly.
    let (_, hosts2) = store
        .upsert(SshHostSaveInput {
            id: Some(id.clone()),
            name: "Office Mac Mini".into(),
            ssh_target: "macmini".into(),
            ssh_port: Some(2222),
            remote_port: Some(19705),
            connect_timeout_secs: None,
            remote_token: Some("rotated-secret".into()),
            clear_token: false,
        })
        .unwrap();
    assert_eq!(hosts2[0].ssh_port, Some(2222));
    assert_eq!(hosts2[0].remote_port, Some(19705));
    assert_eq!(hosts2[0].remote_token.as_deref(), Some("rotated-secret"));

    // Clear token explicitly.
    let (_, hosts3) = store
        .upsert(SshHostSaveInput {
            id: Some(id.clone()),
            name: "Office Mac Mini".into(),
            ssh_target: "macmini".into(),
            ssh_port: Some(2222),
            remote_port: Some(19705),
            connect_timeout_secs: Some(30),
            remote_token: None,
            clear_token: true,
        })
        .unwrap();
    assert_eq!(hosts3[0].remote_token, None);
    assert_eq!(hosts3[0].connect_timeout_secs, Some(30));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn connect_timeout_secs_validation_persistence_and_ssh_args() {
    let dir = std::env::temp_dir().join(format!(
        "modelcat-ssh-timeout-{}",
        uuid::Uuid::new_v4()
    ));
    let path = dir.join(SSH_HOSTS_FILE);
    let mgr = SshTunnelManager::new(path.clone());

    // Reject out-of-range values (< 5 or > 120).
    for invalid in [0u16, 1, 4, 121, 999] {
        let err = mgr
            .save_host(SshHostSaveInput {
                id: None,
                name: "Slow Host".into(),
                ssh_target: "slow-box".into(),
                ssh_port: None,
                remote_port: None,
                connect_timeout_secs: Some(invalid),
                remote_token: None,
                clear_token: false,
            })
            .unwrap_err();
        assert!(
            err.to_string().contains("5 到 120"),
            "expected range error for {invalid}, got: {err}"
        );
    }

    // Persist valid custom timeout (25s) and verify list_response exposes it.
    let saved = mgr
        .save_host(SshHostSaveInput {
            id: Some("slow-host".into()),
            name: "Tailscale Box".into(),
            ssh_target: "ts-box".into(),
            ssh_port: None,
            remote_port: None,
            connect_timeout_secs: Some(25),
            remote_token: None,
            clear_token: false,
        })
        .unwrap();
    assert_eq!(saved.hosts[0].connect_timeout_secs, Some(25));

    // Legacy JSON without connect_timeout_secs still loads cleanly as None.
    std::fs::write(
        &path,
        r#"[{"id":"legacy-1","name":"Legacy","ssh_target":"legacy-box"}]"#,
    )
    .unwrap();
    let loaded = mgr.store().load();
    assert_eq!(loaded.len(), 1);
    assert_eq!(loaded[0].connect_timeout_secs, None);

    // Default args use DEFAULT_CONNECT_TIMEOUT_SECS (15), custom args use specified value (25).
    let default_probe = build_ssh_probe_args("macmini", None, "true").unwrap();
    assert!(
        default_probe
            .windows(2)
            .any(|w| w == ["-o", "ConnectTimeout=15"]),
        "expected ConnectTimeout=15 in default probe args: {default_probe:?}"
    );
    let default_fwd = build_ssh_forward_args("macmini", None, 29111, 19701).unwrap();
    assert!(
        default_fwd
            .windows(2)
            .any(|w| w == ["-o", "ConnectTimeout=15"]),
        "expected ConnectTimeout=15 in default forward args: {default_fwd:?}"
    );

    let custom_probe = build_ssh_probe_args_with_timeout("ts-box", None, 25, "true").unwrap();
    assert!(
        custom_probe
            .windows(2)
            .any(|w| w == ["-o", "ConnectTimeout=25"]),
        "expected ConnectTimeout=25 in custom probe args: {custom_probe:?}"
    );
    let custom_fwd =
        build_ssh_forward_args_with_timeout("ts-box", Some(2222), 29111, 19701, 25).unwrap();
    assert!(
        custom_fwd
            .windows(2)
            .any(|w| w == ["-o", "ConnectTimeout=25"]),
        "expected ConnectTimeout=25 in custom forward args: {custom_fwd:?}"
    );
    assert!(build_ssh_probe_args_with_timeout("ts-box", None, 4, "true").is_err());
    assert!(build_ssh_forward_args_with_timeout("ts-box", None, 29111, 19701, 121).is_err());

    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn cancel_connect_aborts_in_flight_attempt_without_blocking_other_hosts() {
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    let dir = std::env::temp_dir().join(format!(
        "modelcat-ssh-cancel-{}",
        uuid::Uuid::new_v4()
    ));
    let mgr = Arc::new(SshTunnelManager::new(dir.join(SSH_HOSTS_FILE)));

    // Use a TEST-NET-2 blackhole IP (198.51.100.1) with a long 60s timeout so ssh hangs on TCP SYN
    // unless cancelled promptly.
    mgr.save_host(SshHostSaveInput {
        id: Some("unreachable-host".into()),
        name: "Unreachable".into(),
        ssh_target: "198.51.100.1".into(),
        ssh_port: Some(22),
        remote_port: None,
        connect_timeout_secs: Some(60),
        remote_token: None,
        clear_token: false,
    })
    .unwrap();

    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        let mgr_connect = Arc::clone(&mgr);
        let handle = tokio::spawn(async move {
            mgr_connect.connect_with_mode("unreachable-host", true).await
        });

        // Wait briefly for connect to enter the in-flight map & spawn ssh.
        tokio::time::sleep(Duration::from_millis(120)).await;

        // While unreachable-host is connecting, select_local() and another host's operations must NOT block!
        let op_start = Instant::now();
        let list = mgr.select_local();
        assert_eq!(list.active_host_id, None);
        assert!(
            op_start.elapsed() < Duration::from_millis(150),
            "select_local must not block while another host connects"
        );

        // Cancel the in-flight connect and verify it terminates quickly (< 1s vs 60s timeout).
        let cancel_start = Instant::now();
        let cancelled = mgr.cancel_connect(Some("unreachable-host"));
        let res = handle.await.expect("connect task join");
        let elapsed = cancel_start.elapsed();

        assert!(res.is_err(), "cancelled/blackhole connect must fail");
        if cancelled {
            assert!(
                elapsed < Duration::from_secs(2),
                "cancelling in-flight connect took too long: {elapsed:?}"
            );
            assert!(
                res.unwrap_err().to_string().contains("已取消连接"),
                "cancelled connect should report 已取消连接"
            );
        }
    });

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn ssh_host_store_upsert_validates_host_id() {
    let dir = std::env::temp_dir().join(format!(
        "modelcat-ssh-host-id-val-{}",
        uuid::Uuid::new_v4()
    ));
    let store = SshHostStore::new(dir.join(SSH_HOSTS_FILE));

    let too_long = "a".repeat(65);
    for bad_id in [
        "local",
        "LOCAL",
        "Local",
        "host:1",
        "host/sub",
        "host\\sub",
        "..",
        "a..b",
        "host name",
        "host\nid",
        too_long.as_str(),
    ] {
        let res = store.upsert(SshHostSaveInput {
            id: Some(bad_id.to_owned()),
            name: "Bad Host".into(),
            ssh_target: "macmini".into(),
            ssh_port: None,
            remote_port: None,
            connect_timeout_secs: None,
            remote_token: None,
            clear_token: false,
        });
        assert!(res.is_err(), "expected host id {bad_id:?} to be rejected");
    }

    let (ok_id, hosts) = store
        .upsert(SshHostSaveInput {
            id: Some("host-mini_01".into()),
            name: "Mac Mini".into(),
            ssh_target: "macmini".into(),
            ssh_port: None,
            remote_port: None,
            connect_timeout_secs: None,
            remote_token: None,
            clear_token: false,
        })
        .expect("valid host id must succeed");
    assert_eq!(ok_id, "host-mini_01");
    assert_eq!(hosts.len(), 1);

    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn atomic_commit_rejects_cancelled_or_superseded_attempt_and_reaps_child() {
    let dir = std::env::temp_dir().join(format!(
        "modelcat-ssh-toctou-{}",
        uuid::Uuid::new_v4()
    ));
    let mgr = SshTunnelManager::new(dir.join(SSH_HOSTS_FILE));

    let (gen1, rx1) = mgr.begin_connect_attempt("host-race");
    // Cancel before commit -> atomic commit must reject and kill/reap the child process.
    assert!(mgr.cancel_connect(Some("host-race")));
    let child1 = Command::new("/bin/sleep")
        .arg("30")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn sleep");
    let pid1 = child1.id() as libc::pid_t;
    let err1 = mgr
        .commit_test_tunnel_if_attempt_active(
            "host-race",
            gen1,
            &rx1,
            "macmini",
            29441,
            19701,
            "tok-1",
            child1,
            true,
        )
        .unwrap_err();
    assert!(err1.to_string().contains("已取消连接"));
    assert_ne!(
        unsafe { libc::kill(pid1, 0) },
        0,
        "rejected cancelled tunnel child must be killed & reaped"
    );
    assert!(mgr.endpoint_for_host("host-race").is_none());

    // Superseded attempt: gen2 replaced by gen3 -> gen2 must fail, gen3 must commit cleanly!
    let (gen2, rx2) = mgr.begin_connect_attempt("host-race");
    let (gen3, rx3) = mgr.begin_connect_attempt("host-race");

    let child2 = Command::new("/bin/sleep")
        .arg("30")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn sleep");
    let pid2 = child2.id() as libc::pid_t;
    assert!(mgr
        .commit_test_tunnel_if_attempt_active(
            "host-race",
            gen2,
            &rx2,
            "macmini",
            29442,
            19701,
            "tok-2",
            child2,
            true,
        )
        .is_err());
    assert_ne!(
        unsafe { libc::kill(pid2, 0) },
        0,
        "superseded tunnel child must be killed & reaped"
    );

    let child3 = Command::new("/bin/sleep")
        .arg("30")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn sleep");
    mgr.commit_test_tunnel_if_attempt_active(
        "host-race",
        gen3,
        &rx3,
        "macmini",
        29443,
        19701,
        "tok-3",
        child3,
        true,
    )
    .expect("active attempt must commit cleanly");
    assert_eq!(
        mgr.endpoint_for_host("host-race"),
        Some(("http://127.0.0.1:29443".into(), "tok-3".into(), true))
    );

    mgr.disconnect_sync();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn ssh_probe_and_forward_args_disable_multiplexing_and_gate_fork_after_auth() {
    // 1) When OpenSSH supports ForkAfterAuthentication (OpenSSH >= 8.9): option IS included.
    let probe_with_fork =
        build_ssh_probe_args_with_options("macmini", Some(2222), 20, "echo ok", true).unwrap();
    let probe_sep = probe_with_fork.iter().position(|a| a == "--").unwrap();
    let probe_opts = &probe_with_fork[..probe_sep];
    for opt in [
        "ControlMaster=no",
        "ControlPath=none",
        "ControlPersist=no",
        "ForkAfterAuthentication=no",
        "RemoteCommand=none",
        "RequestTTY=no",
    ] {
        assert!(
            probe_opts.windows(2).any(|w| w == ["-o", opt]),
            "expected -o {opt} before `--` in probe args: {probe_with_fork:?}"
        );
    }
    assert_eq!(probe_with_fork[probe_sep + 1], "macmini");
    assert_eq!(probe_with_fork[probe_sep + 2], "echo ok");

    let fwd_with_fork =
        build_ssh_forward_args_with_options("macmini", Some(2222), 29111, 19701, 20, true).unwrap();
    let fwd_l_idx = fwd_with_fork.iter().position(|a| a == "-L").unwrap();
    let fwd_sep = fwd_with_fork.iter().position(|a| a == "--").unwrap();
    assert!(fwd_l_idx < fwd_sep);
    let fwd_opts = &fwd_with_fork[..fwd_l_idx];
    for opt in [
        "ControlMaster=no",
        "ControlPath=none",
        "ControlPersist=no",
        "ClearAllForwardings=no",
        "ForkAfterAuthentication=no",
        "RemoteCommand=none",
        "RequestTTY=no",
    ] {
        assert!(
            fwd_opts.windows(2).any(|w| w == ["-o", opt]),
            "expected -o {opt} before `-L` in forward args: {fwd_with_fork:?}"
        );
    }
    assert_eq!(fwd_with_fork[fwd_sep + 1], "macmini");

    // 2) When OpenSSH does NOT support ForkAfterAuthentication (e.g. OpenSSH < 8.9): option is omitted
    //    while all other multiplexing/TTY/RemoteCommand guards remain intact!
    let probe_no_fork =
        build_ssh_probe_args_with_options("macmini", Some(2222), 20, "echo ok", false).unwrap();
    assert!(
        !probe_no_fork.iter().any(|a| a.contains("ForkAfterAuthentication")),
        "probe args must omit ForkAfterAuthentication when unsupported: {probe_no_fork:?}"
    );
    for opt in [
        "ControlMaster=no",
        "ControlPath=none",
        "ControlPersist=no",
        "RemoteCommand=none",
        "RequestTTY=no",
    ] {
        assert!(
            probe_no_fork.windows(2).any(|w| w == ["-o", opt]),
            "expected -o {opt} in probe_no_fork: {probe_no_fork:?}"
        );
    }

    let fwd_no_fork =
        build_ssh_forward_args_with_options("macmini", Some(2222), 29111, 19701, 20, false)
            .unwrap();
    assert!(
        !fwd_no_fork.iter().any(|a| a.contains("ForkAfterAuthentication")),
        "forward args must omit ForkAfterAuthentication when unsupported: {fwd_no_fork:?}"
    );
    for opt in [
        "ControlMaster=no",
        "ControlPath=none",
        "ControlPersist=no",
        "ClearAllForwardings=no",
        "RemoteCommand=none",
        "RequestTTY=no",
    ] {
        assert!(
            fwd_no_fork.windows(2).any(|w| w == ["-o", opt]),
            "expected -o {opt} in fwd_no_fork: {fwd_no_fork:?}"
        );
    }

    // 3) Default public builders match the cached host probe result consistently.
    let expected_fork = ssh_supports_fork_after_auth();
    let probe_default = build_ssh_probe_args_with_timeout("macmini", None, 20, "echo ok").unwrap();
    let fwd_default = build_ssh_forward_args_with_timeout("macmini", None, 29111, 19701, 20).unwrap();
    assert_eq!(
        probe_default
            .windows(2)
            .any(|w| w == ["-o", "ForkAfterAuthentication=no"]),
        expected_fork
    );
    assert_eq!(
        fwd_default
            .windows(2)
            .any(|w| w == ["-o", "ForkAfterAuthentication=no"]),
        expected_fork
    );
}

#[test]
fn format_ssh_stderr_error_explains_unexpected_exit_code_zero() {
    let expected = "SSH 隧道进程意外提前退出（退出码 0），请检查远端 sshd 是否开启 AllowTcpForwarding 或本机 ~/.ssh/config 转发配置";
    assert_eq!(format_ssh_stderr_error("macmini", "", Some(0)), expected);
    assert_eq!(
        format_ssh_stderr_error(
            "macmini",
            "Warning: Permanently added 'macmini' (ED25519) to the list of known hosts.\n",
            Some(0)
        ),
        expected
    );
    assert_eq!(
        format_ssh_stderr_error("macmini", "", Some(255)),
        "SSH 连接失败（退出码 255）"
    );
    assert_eq!(
        format_ssh_stderr_error("macmini", "", None),
        "SSH 连接意外中断"
    );
}

#[cfg(unix)]
#[test]
fn probe_all_tunnels_detects_dead_background_tunnel_and_preserves_healthy_tunnels() {
    use std::io::Write;

    let dir = std::env::temp_dir().join(format!(
        "modelcat-ssh-probe-all-{}",
        uuid::Uuid::new_v4()
    ));
    let mgr = SshTunnelManager::new(dir.join(SSH_HOSTS_FILE));

    mgr.save_host(SshHostSaveInput {
        id: Some("host-healthy".into()),
        name: "Healthy BG".into(),
        ssh_target: "healthy-box".into(),
        ssh_port: None,
        remote_port: Some(19701),
        connect_timeout_secs: None,
        remote_token: None,
        clear_token: false,
    })
    .unwrap();
    mgr.save_host(SshHostSaveInput {
        id: Some("host-dead".into()),
        name: "Dead BG".into(),
        ssh_target: "dead-box".into(),
        ssh_port: None,
        remote_port: Some(19701),
        connect_timeout_secs: None,
        remote_token: None,
        clear_token: false,
    })
    .unwrap();

    // Start a tiny loopback HTTP server answering /healthz for host-healthy.
    let healthy_listener = TcpListener::bind("127.0.0.1:0").expect("bind healthy server");
    let healthy_port = healthy_listener.local_addr().unwrap().port();
    let server_handle = std::thread::spawn(move || {
        if let Ok((mut stream, _)) = healthy_listener.accept() {
            let mut req_buf = [0u8; 1024];
            let _ = stream.read(&mut req_buf);
            let body = r#"{"ok":true,"name":"channel-node","web_assets_etag":"etag-bg-1"}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes());
        }
    });

    // Allocate and immediately drop a loopback port for host-dead so /healthz fails immediately,
    // while its SSH child process is still alive (simulating a half-open/stale tunnel after sleep/wake).
    let dead_port = {
        let l = TcpListener::bind("127.0.0.1:0").expect("bind ephemeral port");
        l.local_addr().unwrap().port()
    };

    let (gen_h, rx_h) = mgr.begin_connect_attempt("host-healthy");
    let child_h = Command::new("/bin/sleep")
        .arg("30")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn sleep healthy");
    mgr.commit_test_tunnel_if_attempt_active(
        "host-healthy",
        gen_h,
        &rx_h,
        "healthy-box",
        healthy_port,
        19701,
        "tok-healthy",
        child_h,
        false, // background tunnel (active_host_id remains None!)
    )
    .expect("commit healthy background tunnel");

    let (gen_d, rx_d) = mgr.begin_connect_attempt("host-dead");
    let child_d = Command::new("/bin/sleep")
        .arg("30")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn sleep dead");
    let dead_pid = child_d.id() as libc::pid_t;
    mgr.commit_test_tunnel_if_attempt_active(
        "host-dead",
        gen_d,
        &rx_d,
        "dead-box",
        dead_port,
        19701,
        "tok-dead",
        child_d,
        false, // background tunnel (active_host_id remains None!)
    )
    .expect("commit dead background tunnel");

    // Before probe, both background tunnels appear connected because their processes are still alive.
    assert!(mgr.endpoint_for_host("host-healthy").is_some());
    assert!(mgr.endpoint_for_host("host-dead").is_some());
    assert!(mgr.is_origin_allowed(&format!("http://127.0.0.1:{dead_port}")));

    let rt = tokio::runtime::Runtime::new().unwrap();
    let res = rt.block_on(mgr.probe_all_tunnels());
    let _ = server_handle.join();

    let healthy_view = res
        .hosts
        .iter()
        .find(|h| h.id == "host-healthy")
        .expect("host-healthy view");
    assert!(healthy_view.connected, "healthy background tunnel must remain connected");
    assert_eq!(healthy_view.error, None);

    let healthy_tunnel = res
        .tunnels
        .iter()
        .find(|t| t.host_id.as_deref() == Some("host-healthy"))
        .expect("host-healthy tunnel status");
    assert_eq!(healthy_tunnel.web_assets_etag.as_deref(), Some("etag-bg-1"));

    let dead_view = res
        .hosts
        .iter()
        .find(|h| h.id == "host-dead")
        .expect("host-dead view");
    assert!(!dead_view.connected, "dead background tunnel must be marked disconnected immediately");
    assert!(dead_view.error.is_some(), "dead background tunnel should report an error");
    assert!(mgr.endpoint_for_host("host-dead").is_none());
    assert!(
        !mgr.is_origin_allowed(&format!("http://127.0.0.1:{dead_port}")),
        "dead tunnel origin must be removed from allowed_origins"
    );
    assert_ne!(
        unsafe { libc::kill(dead_pid, 0) },
        0,
        "dead background tunnel child must be killed & reaped"
    );

    mgr.disconnect_sync();
    let _ = std::fs::remove_dir_all(&dir);
}
