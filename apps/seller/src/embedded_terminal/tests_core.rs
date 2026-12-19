use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use uuid::Uuid;

use super::pty_command::detect_cli_tools_in_path;
use super::mode_state::MAX_MODE_CSI_PARAMS;
use super::scrollback::ScrollbackBuffer;
use super::types::{BROADCAST_CAPACITY, NO_PROXY_ENV_KEYS, PROXY_ENV_KEYS};
#[cfg(unix)]
use super::types::kill;
use super::*;

pub(super) fn temp_dir(name: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!("modelcat-term-{name}-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&p).unwrap();
    p
}

pub(super) fn make_fake_bin(dir: &Path, name: &str) -> PathBuf {
    let p = dir.join(name);
    std::fs::write(&p, "#!/bin/sh\necho ok\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    p
}

pub(super) fn base_spec(dir: &Path, tool: TerminalToolKind) -> CreateTerminalSpec {
    CreateTerminalSpec {
        tool_kind: tool,
        cwd: dir.to_path_buf(),
        title: None,
        model_id: Some("my/gpt-5.4".into()),
        cross_pool_auto: false,
        pinned_canonical_id: None,
        launch_override: None,
        skip_permissions: false,
        extra_args: vec![],
        cols: 80,
        rows: 24,
        proxy_enabled: false,
        proxy_url: None,
        proxy_tier: None,
        proxy_region: None,
        base_url: "http://127.0.0.1:19701".into(),
        api_key: "sk-local-secret-do-not-log".into(),
    }
}


#[test]
fn pty_spawn_read_write_resize_scrollback_and_real_process_exit() {
    let dir = temp_dir("pty-io");
    let mgr = EmbeddedTerminalManager::new();
    let spec = base_spec(&dir, TerminalToolKind::Shell);
    let mut env_set = BTreeMap::new();
    env_set.insert("TERM".into(), "xterm-256color".into());
    env_set.insert("COLORTERM".into(), "truecolor".into());
    let resolved = ResolvedPtyCommand {
        program: "/bin/sh".into(),
        args: vec![],
        cwd: dir.clone(),
        env_set,
        env_remove: vec![],
    };

    let summary = mgr.create_session_with_command(spec, resolved).unwrap();
    assert_eq!(summary.status, "running");
    assert_eq!(mgr.active_count(), 1);

    let session = mgr.get_session(&summary.id).unwrap();
    let child_pid = session.child_pid();
    let mut sub1 = session.subscribe();

    // Resize works cleanly.
    mgr.resize_session(&summary.id, 132, 40).unwrap();

    // Write command to stdin and read marker from stdout.
    session
        .write_input(b"echo MODELCAT_PTY_OK_12345\n")
        .unwrap();

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let collected = rt.block_on(async {
        let mut out = Vec::new();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        while tokio::time::Instant::now() < deadline {
            match tokio::time::timeout(Duration::from_millis(200), sub1.receiver.recv()).await {
                Ok(Ok(TerminalEvent::Output(bytes))) => {
                    out.extend_from_slice(&bytes);
                    if String::from_utf8_lossy(&out).contains("MODELCAT_PTY_OK_12345") {
                        break;
                    }
                }
                Ok(Ok(TerminalEvent::Exit(_))) => break,
                _ => {}
            }
        }
        out
    });
    assert!(
        String::from_utf8_lossy(&collected).contains("MODELCAT_PTY_OK_12345"),
        "expected marker in PTY output, got: {:?}",
        String::from_utf8_lossy(&collected)
    );

    // Second subscriber immediately receives scrollback containing the marker!
    let sub2 = session.subscribe();
    assert!(
        String::from_utf8_lossy(&sub2.scrollback).contains("MODELCAT_PTY_OK_12345"),
        "second subscriber must receive scrollback replay"
    );
    drop(sub1);
    drop(sub2);
    drop(session);

    // Clean DELETE kills child process group and removes session.
    mgr.delete_session(&summary.id).unwrap();
    assert_eq!(mgr.active_count(), 0);
    assert!(mgr.get_session(&summary.id).is_none());

    // Verify the OS process actually exited (not lingering or ignoring SIGHUP).
    #[cfg(unix)]
    if let Some(pid) = child_pid.and_then(|p| std::ffi::c_int::try_from(p).ok()) {
        let mut gone = false;
        for _ in 0..20 {
            let rc = unsafe { kill(pid, 0) };
            if rc != 0 {
                gone = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        assert!(gone, "child PID {pid} must be terminated after delete_session");
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn managed_cli_lookup_never_executes_project_local_decoy_binary() {
    let project_dir = temp_dir("decoy-proj");
    let empty_path_dir = temp_dir("empty-bin");
    // Place an executable decoy named `codex` inside the project directory!
    let _decoy = make_fake_bin(&project_dir, "codex");

    let spec = base_spec(&project_dir, TerminalToolKind::Codex);
    let err = resolve_pty_command_with_path(&spec, empty_path_dir.to_str().unwrap())
        .unwrap_err();
    assert!(
        matches!(err, TerminalError::SpawnFailed(_)),
        "must reject missing codex instead of falling back to project-local decoy, got {err:?}"
    );

    // Also ensure relative `.` in PATH cannot hijack lookup.
    let err_rel = resolve_pty_command_with_path(&spec, ".").unwrap_err();
    assert!(matches!(err_rel, TerminalError::SpawnFailed(_)));

    let _ = std::fs::remove_dir_all(&project_dir);
    let _ = std::fs::remove_dir_all(&empty_path_dir);
}

#[test]
fn proxy_env_injection_and_fail_closed_when_unavailable() {
    let dir = temp_dir("proxy-env");
    let bin_dir = temp_dir("proxy-bins");
    let codex_bin = make_fake_bin(&bin_dir, "codex");
    let claude_bin = make_fake_bin(&bin_dir, "claude");
    let bin_path = bin_dir.to_str().unwrap();

    // 1) proxy_enabled = true without active proxy -> fail-closed ProxyUnavailable error!
    let mut spec_missing = base_spec(&dir, TerminalToolKind::Codex);
    spec_missing.proxy_enabled = true;
    spec_missing.proxy_url = None;
    let err = resolve_pty_command_with_path(&spec_missing, bin_path).unwrap_err();
    assert!(
        matches!(err, TerminalError::ProxyUnavailable(_)),
        "expected ProxyUnavailable, got {err:?}"
    );

    // 2) proxy_enabled = true with active proxy -> injects ALL 6 proxy vars AND NO_PROXY loopback!
    let mut spec_on = base_spec(&dir, TerminalToolKind::Codex);
    spec_on.proxy_enabled = true;
    spec_on.proxy_url = Some("http://127.0.0.1:18443".into());
    spec_on.proxy_tier = Some("shared".into());
    spec_on.proxy_region = Some("kr".into());
    let cmd_on = resolve_pty_command_with_path(&spec_on, bin_path).unwrap();
    assert_eq!(cmd_on.program, codex_bin.to_string_lossy());
    for key in PROXY_ENV_KEYS {
        assert_eq!(
            cmd_on.env_set.get(key).map(String::as_str),
            Some("http://127.0.0.1:18443"),
            "missing proxy var {key}"
        );
    }
    for key in NO_PROXY_ENV_KEYS {
        assert_eq!(
            cmd_on.env_set.get(key).map(String::as_str),
            Some("127.0.0.1,localhost,::1"),
            "missing loopback bypass {key}"
        );
    }
    assert_eq!(
        cmd_on.env_set.get("MODELCAT_API_KEY").map(String::as_str),
        Some("sk-local-secret-do-not-log")
    );
    assert_eq!(
        cmd_on.env_set.get("TERM").map(String::as_str),
        Some("xterm-256color")
    );
    assert_eq!(
        cmd_on.env_set.get("COLORTERM").map(String::as_str),
        Some("truecolor")
    );

    // 3) proxy_enabled = false -> explicitly removes proxy env vars, keeps gateway env vars.
    let spec_off = base_spec(&dir, TerminalToolKind::Claude);
    let cmd_off = resolve_pty_command_with_path(&spec_off, bin_path).unwrap();
    assert_eq!(cmd_off.program, claude_bin.to_string_lossy());
    for key in PROXY_ENV_KEYS {
        assert!(!cmd_off.env_set.contains_key(key));
        assert!(cmd_off.env_remove.contains(&key.to_owned()));
    }
    assert!(cmd_off.env_remove.contains(&"ANTHROPIC_API_KEY".to_owned()));
    assert_eq!(
        cmd_off.env_set.get("ANTHROPIC_BASE_URL").map(String::as_str),
        Some("http://127.0.0.1:19701/r/my")
    );
    assert_eq!(
        cmd_off.env_set.get("ANTHROPIC_MODEL").map(String::as_str),
        Some("gpt-5.4")
    );
    assert_eq!(cmd_off.args, vec!["--model", "gpt-5.4"]);
    assert_eq!(
        cmd_off
            .env_set
            .get("ANTHROPIC_AUTH_TOKEN")
            .map(String::as_str),
        Some("sk-local-secret-do-not-log")
    );

    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&bin_dir);
}

#[test]
fn ws_origin_and_loopback_host_security_validation() {
    assert!(is_allowed_terminal_ws_origin(
        "http://127.0.0.1:19701",
        Some("127.0.0.1:19701")
    ));
    assert!(is_allowed_terminal_ws_origin(
        "http://localhost:19701",
        Some("localhost:19701")
    ));
    assert!(is_allowed_terminal_ws_origin(
        "http://[::1]:19701",
        Some("[::1]:19701")
    ));
    assert!(is_allowed_terminal_ws_origin(
        "tauri://localhost",
        Some("127.0.0.1:19701")
    ));
    assert!(is_allowed_terminal_ws_origin(
        "http://tauri.localhost",
        Some("127.0.0.1:19701")
    ));
    assert!(is_allowed_terminal_ws_origin(
        "https://tauri.localhost",
        Some("127.0.0.1:19701")
    ));
    assert!(is_allowed_terminal_ws_origin(
        "http://127.0.0.1:19701",
        None
    ));

    // Cross-origin & spoofed origins must be rejected!
    assert!(!is_allowed_terminal_ws_origin(
        "https://evil.example.com",
        Some("127.0.0.1:19701")
    ));
    assert!(!is_allowed_terminal_ws_origin(
        "http://127.0.0.1:8888",
        Some("127.0.0.1:19701")
    ));
    assert!(!is_allowed_terminal_ws_origin(
        "http://127.0.0.1.evil.com:19701",
        Some("127.0.0.1:19701")
    ));
    assert!(!is_allowed_terminal_ws_origin(
        "null",
        Some("127.0.0.1:19701")
    ));
    assert!(!is_allowed_terminal_ws_origin(
        "file:///tmp/x.html",
        Some("127.0.0.1:19701")
    ));

    // Loopback Host header enforcement (required, single, strictly loopback).
    let h_missing = axum::http::HeaderMap::new();
    assert!(!is_loopback_request_headers(&h_missing));

    let mut h_ok = axum::http::HeaderMap::new();
    h_ok.insert("host", "127.0.0.1:19701".parse().unwrap());
    assert!(is_loopback_request_headers(&h_ok));

    let mut h_ipv6 = axum::http::HeaderMap::new();
    h_ipv6.insert("host", "[::1]:19701".parse().unwrap());
    assert!(is_loopback_request_headers(&h_ipv6));

    let mut h_localhost = axum::http::HeaderMap::new();
    h_localhost.insert("host", "localhost".parse().unwrap());
    assert!(is_loopback_request_headers(&h_localhost));

    let mut h_dup = axum::http::HeaderMap::new();
    h_dup.append("host", "127.0.0.1:19701".parse().unwrap());
    h_dup.append("host", "evil.example.com".parse().unwrap());
    assert!(!is_loopback_request_headers(&h_dup));

    let mut h_remote = axum::http::HeaderMap::new();
    h_remote.insert("host", "vps.example.com:19701".parse().unwrap());
    assert!(!is_loopback_request_headers(&h_remote));

    let mut h_fwd = axum::http::HeaderMap::new();
    h_fwd.insert("host", "127.0.0.1:19701".parse().unwrap());
    h_fwd.insert("x-forwarded-for", "203.0.113.10".parse().unwrap());
    assert!(!is_loopback_request_headers(&h_fwd));
}

#[test]
fn max_sessions_cap_and_shutdown_gate_are_enforced() {
    let dir = temp_dir("cap");
    let mgr = EmbeddedTerminalManager::with_max_sessions(2);

    let spawn_sh = || {
        let spec = base_spec(&dir, TerminalToolKind::Shell);
        let resolved = ResolvedPtyCommand {
            program: "/bin/sh".into(),
            args: vec!["-c".into(), "sleep 30".into()],
            cwd: dir.clone(),
            env_set: BTreeMap::new(),
            env_remove: vec![],
        };
        mgr.create_session_with_command(spec, resolved)
    };

    let s1 = spawn_sh().unwrap();
    let s2 = spawn_sh().unwrap();
    let third = spawn_sh();
    assert!(
        matches!(third, Err(TerminalError::TooManySessions(2))),
        "3rd session must fail with TooManySessions(2), got {third:?}"
    );

    mgr.delete_session(&s1.id).unwrap();
    let s3 = spawn_sh().unwrap();
    assert_eq!(mgr.active_count(), 2);

    mgr.shutdown_all();
    assert_eq!(mgr.active_count(), 0);
    assert!(mgr.get_session(&s2.id).is_none());
    assert!(mgr.get_session(&s3.id).is_none());

    // Creating after shutdown_all must fail cleanly.
    assert!(matches!(spawn_sh(), Err(TerminalError::SpawnFailed(_))));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn scrollback_ring_buffer_trims_partial_utf8_boundaries() {
    let mut sb = ScrollbackBuffer::new(8);
    sb.push("a你好世界".as_bytes());
    let snap = sb.snapshot();
    assert!(
        std::str::from_utf8(&snap).is_ok(),
        "snapshot must be valid UTF-8 after boundary trim"
    );
    assert_eq!(std::str::from_utf8(&snap).unwrap(), "世界");
}

#[test]
fn scrollback_ring_buffer_strips_orphaned_ansi_tails_on_truncation() {
    // 1. Truncation slicing mid-CSI (`\x1b[38` dropped, leaving `;2;101;123;131mModel unavailable\nNext line`)
    //    must advance cleanly to `Next line` with zero garbled CSI fragment.
    let payload = b"\x1b[38;2;101;123;131mModel unavailable\nNext line";
    let kept_tail = b";2;101;123;131mModel unavailable\nNext line";
    let mut sb = ScrollbackBuffer::new(kept_tail.len());
    sb.push(payload);
    let snap = String::from_utf8(sb.snapshot()).unwrap();
    assert!(
        !snap.starts_with(";2;101;123;131m"),
        "snapshot must not start with orphaned CSI tail: {snap:?}"
    );
    assert_eq!(snap, "Next line");

    // 2. Truncation slicing mid-CSI without a following newline still strips the CSI tail.
    let single_line = b"xxxx\x1b[38;2;101;123;131mModel unavailable";
    let tail_no_nl = b";2;101;123;131mModel unavailable";
    let mut sb_no_nl = ScrollbackBuffer::new(tail_no_nl.len());
    sb_no_nl.push(single_line);
    assert_eq!(
        String::from_utf8(sb_no_nl.snapshot()).unwrap(),
        "Model unavailable"
    );

    // 3. Truncation slicing right after ESC (`[38;2;...m`) also strips cleanly.
    let after_esc = b"xx\x1b[38;2;101;123;131mHello";
    let tail_bracket = b"[38;2;101;123;131mHello";
    let mut sb_bracket = ScrollbackBuffer::new(tail_bracket.len());
    sb_bracket.push(after_esc);
    assert_eq!(String::from_utf8(sb_bracket.snapshot()).unwrap(), "Hello");

    // 4. Truncation across multiple pushes (ring drain path) also sets `truncated`.
    let mut sb_multi = ScrollbackBuffer::new(kept_tail.len());
    sb_multi.push(b"prefix");
    sb_multi.push(payload);
    assert_eq!(String::from_utf8(sb_multi.snapshot()).unwrap(), "Next line");
}

#[test]
fn scrollback_ring_buffer_preserves_untruncated_digits_and_semicolons() {
    let mut sb = ScrollbackBuffer::new(1024);
    sb.push(b"123;456m\nsecond line");
    assert_eq!(
        String::from_utf8(sb.snapshot()).unwrap(),
        "123;456m\nsecond line"
    );

    // Exact-capacity initial write drops zero bytes, so it must NOT strip leading text.
    let exact = b"123;456m ok";
    let mut sb_exact = ScrollbackBuffer::new(exact.len());
    sb_exact.push(exact);
    assert_eq!(String::from_utf8(sb_exact.snapshot()).unwrap(), "123;456m ok");
}

#[test]
fn ws_ticket_is_single_use_and_bound_to_session() {
    let dir = temp_dir("ticket");
    let mgr = EmbeddedTerminalManager::new();
    let spec = base_spec(&dir, TerminalToolKind::Shell);
    let resolved = ResolvedPtyCommand {
        program: "/bin/sh".into(),
        args: vec!["-c".into(), "sleep 10".into()],
        cwd: dir.clone(),
        env_set: BTreeMap::new(),
        env_remove: vec![],
    };
    let s = mgr.create_session_with_command(spec, resolved).unwrap();
    let ticket = mgr.issue_ws_ticket(&s.id).unwrap();

    assert!(!mgr.consume_ws_ticket("other-session", &ticket));
    assert!(mgr.consume_ws_ticket(&s.id, &ticket));
    assert!(!mgr.consume_ws_ticket(&s.id, &ticket));

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn session_summary_preserves_cross_pool_auto_for_restarts() {
    let dir = temp_dir("auto_restart");
    let mgr = EmbeddedTerminalManager::new();
    let mut spec = base_spec(&dir, TerminalToolKind::Codex);
    spec.cross_pool_auto = true;
    let resolved = ResolvedPtyCommand {
        program: "/bin/sh".into(),
        args: vec!["-c".into(), "sleep 10".into()],
        cwd: dir.clone(),
        env_set: BTreeMap::new(),
        env_remove: vec![],
    };
    let summary = mgr.create_session_with_command(spec, resolved).unwrap();
    assert!(summary.cross_pool_auto, "created summary must preserve cross_pool_auto");
    let listed = mgr.list_sessions();
    assert_eq!(listed.len(), 1);
    assert!(listed[0].cross_pool_auto, "listed summary must preserve cross_pool_auto");
    let json = serde_json::to_value(&listed[0]).unwrap();
    assert_eq!(json["cross_pool_auto"], true);

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn detect_cli_tools_reports_installed_executables_and_missing_bins() {
    let dir = temp_dir("cli_tools");
    let codex_bin = dir.join("codex");
    std::fs::write(&codex_bin, "#!/bin/sh\nexit 0\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = std::fs::metadata(&codex_bin).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&codex_bin, perms).unwrap();
    }
    // Non-executable file should NOT count as installed on Unix.
    let claude_non_exec = dir.join("claude");
    std::fs::write(&claude_non_exec, "not executable").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = std::fs::metadata(&claude_non_exec).unwrap().permissions();
        perms.set_mode(0o644);
        std::fs::set_permissions(&claude_non_exec, perms).unwrap();
    }

    let detected = detect_cli_tools_in_path(&dir.to_string_lossy());
    assert_eq!(detected.len(), 3);
    assert_eq!(detected["codex"].bin, "codex");
    assert!(detected["codex"].installed);
    assert_eq!(
        detected["codex"].path.as_deref(),
        Some(codex_bin.to_string_lossy().as_ref())
    );
    assert_eq!(detected["agy"].bin, "agy");
    assert!(!detected["agy"].installed);
    assert!(detected["agy"].path.is_none());
    assert_eq!(detected["claude"].bin, "claude");
    #[cfg(unix)]
    {
        assert!(!detected["claude"].installed);
        assert!(detected["claude"].path.is_none());
    }

    let _ = std::fs::remove_dir_all(&dir);
}


#[test]
fn resolve_pty_command_and_session_summary_preserve_skip_permissions() {
    let dir = temp_dir("skip-perms-pty");
    let bin_dir = dir.join("bin");
    std::fs::create_dir_all(&bin_dir).unwrap();
    let _ = make_fake_bin(&bin_dir, "agy");
    let _ = make_fake_bin(&bin_dir, "codex");
    let _ = make_fake_bin(&bin_dir, "claude");
    let search_path = bin_dir.to_string_lossy().into_owned();

    // Default OFF emits no skip-permissions flag for any tool.
    for (tool, flag) in [
        (TerminalToolKind::Agy, crate::agy_launcher::AGY_SKIP_PERMISSIONS_ARG),
        (TerminalToolKind::Codex, crate::agy_launcher::CODEX_SKIP_PERMISSIONS_ARG),
        (TerminalToolKind::Claude, crate::agy_launcher::CLAUDE_SKIP_PERMISSIONS_ARG),
    ] {
        let off_spec = base_spec(&dir, tool);
        let off_cmd = resolve_pty_command_with_path(&off_spec, &search_path).unwrap();
        assert!(
            !off_cmd.args.iter().any(|a| a == flag),
            "tool {:?} should omit {} when skip_permissions=false",
            tool,
            flag
        );

        let mut on_spec = base_spec(&dir, tool);
        on_spec.skip_permissions = true;
        let on_cmd = resolve_pty_command_with_path(&on_spec, &search_path).unwrap();
        assert_eq!(
            on_cmd.args.iter().filter(|a| a.as_str() == flag).count(),
            1,
            "tool {:?} should emit {} once when skip_permissions=true",
            tool,
            flag
        );
    }

    // Session summary preserves `skip_permissions` for restart flows (and keeps Shell=false).
    let mgr = EmbeddedTerminalManager::new();
    let mut codex_spec = base_spec(&dir, TerminalToolKind::Codex);
    codex_spec.skip_permissions = true;
    let summary = mgr
        .create_session_with_command(
            codex_spec,
            ResolvedPtyCommand {
                program: "/bin/cat".into(),
                args: vec![],
                cwd: dir.clone(),
                env_set: BTreeMap::new(),
                env_remove: vec![],
            },
        )
        .unwrap();
    assert!(summary.skip_permissions);
    let listed = mgr.list_sessions();
    assert_eq!(listed.len(), 1);
    assert!(listed[0].skip_permissions);

    // Simulated restart carries `skip_permissions` from summary into new spec & summary.
    let mut restarted_spec = base_spec(&dir, listed[0].tool_kind);
    restarted_spec.skip_permissions = listed[0].skip_permissions;
    let restarted_cmd = resolve_pty_command_with_path(&restarted_spec, &search_path).unwrap();
    assert!(restarted_cmd
        .args
        .iter()
        .any(|a| a == crate::agy_launcher::CODEX_SKIP_PERMISSIONS_ARG));
    let restarted_summary = mgr
        .create_session_with_command(
            restarted_spec,
            ResolvedPtyCommand {
                program: "/bin/cat".into(),
                args: vec![],
                cwd: dir.clone(),
                env_set: BTreeMap::new(),
                env_remove: vec![],
            },
        )
        .unwrap();
    assert!(restarted_summary.skip_permissions);

    // Shell sessions always normalize skip_permissions to false.
    let mut shell_spec = base_spec(&dir, TerminalToolKind::Shell);
    shell_spec.skip_permissions = true;
    let shell_summary = mgr
        .create_session_with_command(
            shell_spec,
            ResolvedPtyCommand {
                program: "/bin/cat".into(),
                args: vec![],
                cwd: dir.clone(),
                env_set: BTreeMap::new(),
                env_remove: vec![],
            },
        )
        .unwrap();
    assert!(!shell_summary.skip_permissions);

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn terminal_mode_state_tracks_split_chunks_multi_param_disable_kitty_and_ris() {
    let mut modes = TerminalModeState::default();
    assert!(modes.mode_preamble().is_empty());
    assert!(!modes.kitty_keyboard_active());

    // 1) Split chunk across ESC/CSI digits: `\x1b[?20` + `04h`
    modes.feed(b"\x1b[?20");
    assert!(modes.mode_preamble().is_empty());
    modes.feed(b"04h");
    assert_eq!(modes.mode_preamble(), b"\x1b[?2004h");

    // 2) Multi-param DECSET `\x1b[?1003;1006;2004;1049;1;1004h` + ordering check
    modes.feed(b"\x1b[?1003;1006;2004;1049;1;1004h");
    assert_eq!(
        modes.mode_preamble(),
        b"\x1b[?1049h\x1b[?1h\x1b[?1003h\x1b[?1004h\x1b[?1006h\x1b[?2004h"
    );

    // 3) OSC title strings (BEL and ST terminated) must NOT clobber tracked modes
    modes.feed(b"\x1b]0;fake [?2004l title\x07\x1b]2;another title\x1b\\");
    assert!(modes.bracketed_paste);
    assert!(modes.alt_screen);

    // 4) Disable bracketed paste `\x1b[?2004l` and clear alt screen via `?47l` / `?1047l`
    modes.feed(b"\x1b[?2004l");
    assert!(!modes.bracketed_paste);
    modes.feed(b"\x1b[?47l");
    assert!(!modes.alt_screen);
    modes.feed(b"\x1b[?1049h");
    assert!(modes.alt_screen);
    modes.feed(b"\x1b[?1047l");
    assert!(!modes.alt_screen);

    // 5) Kitty keyboard protocol push/pop/set/query + modifyOtherKeys
    modes.feed(b"\x1b[>4;2m\x1b[>1u");
    assert!(modes.kitty_keyboard_active());
    assert_eq!(
        String::from_utf8(modes.mode_preamble()).unwrap(),
        "\x1b[?1h\x1b[?1003h\x1b[?1004h\x1b[?1006h\x1b[>4;2m\x1b[>1u"
    );
    modes.feed(b"\x1b[>5u");
    assert_eq!(modes.kitty_flags(), 5);
    modes.feed(b"\x1b[<u");
    assert_eq!(modes.kitty_flags(), 1);
    modes.feed(b"\x1b[=4;2u"); // OR bit 4 -> 5
    assert_eq!(modes.kitty_flags(), 5);
    modes.feed(b"\x1b[=1;3u"); // AND-NOT bit 1 -> 4
    assert_eq!(modes.kitty_flags(), 4);
    modes.feed(b"\x1b[<u\x1b[>4;0m");
    assert_eq!(modes.kitty_flags(), 0);
    assert!(modes.modify_other_keys.is_none());
    assert!(!modes.kitty_keyboard_active());

    // Kitty query `\x1b[?u` marks kitty_keyboard_active without emitting synthetic >Nu
    modes.feed(b"\x1b[?u");
    assert!(modes.kitty_keyboard_active());
    assert!(!String::from_utf8(modes.mode_preamble()).unwrap().contains(">0u"));

    // 6) RIS full reset `\x1bc` clears all tracked active modes
    modes.feed(b"\x1bc");
    assert!(modes.mode_preamble().is_empty());
    assert!(!modes.kitty_keyboard_active());

    // 7) Malformed overlong CSI (> MAX_MODE_CSI_PARAMS) must be dropped cleanly
    //    rather than applying the truncated 128-byte prefix.
    let mut overlong = b"\x1b[?2004;".to_vec();
    overlong.extend(std::iter::repeat_n(b'0', MAX_MODE_CSI_PARAMS + 16));
    overlong.push(b'h');
    modes.feed(&overlong);
    assert!(
        !modes.bracketed_paste,
        "overlong CSI (>128 param bytes) must be dropped on final byte"
    );
    // Subsequent normal CSI after an overlong sequence must still parse normally.
    modes.feed(b"\x1b[?2004h");
    assert!(modes.bracketed_paste);
}

#[test]
fn snapshot_with_modes_preserves_boot_modes_after_scrollback_eviction() {
    assert_eq!(SCROLLBACK_CAPACITY_BYTES, 512 * 1024);
    assert_eq!(BROADCAST_CAPACITY, 2048);

    let mut sb = ScrollbackBuffer::new(SCROLLBACK_CAPACITY_BYTES);
    // Pre-TUI normal-buffer output followed by TUI boot enabling alt screen, SGR mouse,
    // bracketed paste, and Kitty keyboard.
    let initial_bytes =
        b"PRE_TUI_NORMAL_LINE\n\x1b[?1049h\x1b[?1003;1006;2004h\x1b[>1uBOOT_BANNER\n";
    sb.push(initial_bytes);

    // Non-truncated: full byte history (including pre-TUI normal-buffer output before ?1049h)
    // is already verbatim inside `snap`; snapshot_with_modes MUST NOT prepend ?1049h early.
    let non_truncated_snap = sb.snapshot_with_modes();
    assert_eq!(
        non_truncated_snap, initial_bytes,
        "non-truncated snapshot_with_modes must not prepend mode preamble ahead of pre-TUI output"
    );

    // Flood > 512 KiB of output so the boot banner & original escape sequences are completely evicted.
    let chunk = "A".repeat(4095) + "\n";
    for _ in 0..160 {
        sb.push(chunk.as_bytes());
    }
    sb.push(b"FINAL_TAIL_LINE\n");

    let raw_snap = sb.snapshot();
    let raw_text = String::from_utf8_lossy(&raw_snap);
    assert!(
        !raw_text.contains("BOOT_BANNER"),
        "boot banner must be evicted after >512 KiB flood"
    );
    assert!(
        !raw_text.contains("\x1b[?2004h"),
        "raw scrollback should no longer contain evicted boot ?2004h"
    );

    let full_snap = sb.snapshot_with_modes();
    let expected_preamble = b"\x1b[?1049h\x1b[?1003h\x1b[?1006h\x1b[?2004h\x1b[>1u";
    assert!(
        full_snap.starts_with(expected_preamble),
        "snapshot_with_modes must prepend active mode preamble after >512 KiB eviction, got prefix: {:?}",
        String::from_utf8_lossy(&full_snap[..full_snap.len().min(64)])
    );
    assert!(String::from_utf8_lossy(&full_snap).contains("FINAL_TAIL_LINE"));

    // Also verify TerminalSession::subscribe(), resync_scrollback(), snapshot_with_modes(),
    // and summary().kitty_keyboard_active propagate the tracked modes end-to-end.
    let dir = temp_dir("mode-preamble-session");
    let mgr = EmbeddedTerminalManager::new();
    let spec = base_spec(&dir, TerminalToolKind::Codex);
    let created = mgr
        .create_session_with_command(
            spec,
            ResolvedPtyCommand {
                program: "/bin/cat".into(),
                args: vec![],
                cwd: dir.clone(),
                env_set: BTreeMap::new(),
                env_remove: vec![],
            },
        )
        .unwrap();
    let session = mgr.get_session(&created.id).unwrap();
    assert!(!session.summary().kitty_keyboard_active);
    session.record_output(b"\x1b[?1049h\x1b[?2004h\x1b[>1uSESSION_START\n".to_vec());
    assert!(session.summary().kitty_keyboard_active);
    for _ in 0..160 {
        session.record_output(chunk.as_bytes().to_vec());
    }
    session.record_output(b"SESSION_TAIL\n".to_vec());

    let expected_session_preamble = b"\x1b[?1049h\x1b[?2004h\x1b[>1u";
    let snap_modes = session.snapshot_with_modes();
    assert!(snap_modes.starts_with(expected_session_preamble));
    let sub = session.subscribe();
    assert!(sub.scrollback.starts_with(expected_session_preamble));
    let (resync_snap, _rx, _status) = session.resync_scrollback();
    assert!(resync_snap.starts_with(expected_session_preamble));

    drop(sub);
    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn embedded_terminal_detects_codex_no_daemon_capability_and_gates_pty_args() {
    use std::os::unix::fs::PermissionsExt;

    let project_dir = temp_dir("codex-nd-proj");
    let modern_bin_dir = temp_dir("codex-nd-modern");
    let legacy_bin_dir = temp_dir("codex-nd-legacy");

    let modern_codex = modern_bin_dir.join("codex");
    std::fs::write(
        &modern_codex,
        "#!/bin/sh\nprintf 'Usage: codex [OPTIONS]\\n      --no-daemon\\n'\n",
    )
    .unwrap();
    std::fs::set_permissions(&modern_codex, std::fs::Permissions::from_mode(0o755)).unwrap();

    let legacy_codex = legacy_bin_dir.join("codex");
    std::fs::write(
        &legacy_codex,
        "#!/bin/sh\nprintf 'Usage: codex [OPTIONS]\\n  -c, --config <KEY=VALUE>\\n'\n",
    )
    .unwrap();
    std::fs::set_permissions(&legacy_codex, std::fs::Permissions::from_mode(0o755)).unwrap();

    // 1. Modern codex: detected with supports_no_daemon=true and receives `--no-daemon` before `-c`.
    let modern_path = modern_bin_dir.to_string_lossy().into_owned();
    let modern_tools = detect_cli_tools_in_path(&modern_path);
    assert!(modern_tools["codex"].installed);
    assert!(modern_tools["codex"].supports_no_daemon);
    let modern_spec = base_spec(&project_dir, TerminalToolKind::Codex);
    let modern_cmd = resolve_pty_command_with_path(&modern_spec, &modern_path).unwrap();
    assert_eq!(modern_cmd.args.first().map(String::as_str), Some("--no-daemon"));
    assert_eq!(modern_cmd.args.get(1).map(String::as_str), Some("-c"));

    // 2. Older codex: detected with supports_no_daemon=false and omits `--no-daemon`.
    let legacy_path = legacy_bin_dir.to_string_lossy().into_owned();
    let legacy_tools = detect_cli_tools_in_path(&legacy_path);
    assert!(legacy_tools["codex"].installed);
    assert!(!legacy_tools["codex"].supports_no_daemon);
    let legacy_spec = base_spec(&project_dir, TerminalToolKind::Codex);
    let legacy_cmd = resolve_pty_command_with_path(&legacy_spec, &legacy_path).unwrap();
    assert_eq!(legacy_cmd.args.first().map(String::as_str), Some("-c"));
    assert!(!legacy_cmd.args.iter().any(|a| a == "--no-daemon"));

    let _ = std::fs::remove_dir_all(&project_dir);
    let _ = std::fs::remove_dir_all(&modern_bin_dir);
    let _ = std::fs::remove_dir_all(&legacy_bin_dir);
}

#[test]
fn scrollback_snapshot_with_modes_strips_osc52_while_preserving_visual_and_utf8_content() {
    let mut sb = ScrollbackBuffer::new(4096);
    // Mix BEL-terminated OSC 52, ST-terminated OSC 52, UTF-8 C1 OSC 52, OSC 8 hyperlink,
    // CJK UTF-8 containing 0x9D (`丝` = E4 B8 9D), and aborted OSC 52 followed by CSI color.
    let raw = concat!(
        "before ",
        "\x1b]52;c;SGVsbG8=\x07",
        "\x1b]052;c;emVybw==\x07",
        "mid ",
        "\x1b]52;;5L2g5aW9\x1b\\",
        "link ",
        "\x1b]8;;https://example.com\x07click\x1b]8;;\x07",
        " 丝52;c;not-osc ",
        "\x1b]52;c;aborted\x1b[31mred\x1b[0m",
        " after\n"
    );
    let mut payload = raw.as_bytes().to_vec();
    payload.extend_from_slice(b"\xc2\x9d52;c;c1payload\xc2\x9c\xc2\x9d0052;c;c1zero\xc2\x9cTAIL");
    sb.push(&payload);

    let replayed = sb.snapshot_with_modes();
    let text = String::from_utf8(replayed).expect("replayed scrollback must remain valid UTF-8");
    assert_eq!(
        text,
        "before mid link \x1b]8;;https://example.com\x07click\x1b]8;;\x07 丝52;c;not-osc \x1b[31mred\x1b[0m after\nTAIL"
    );
}

#[test]
fn session_summary_tracks_live_pty_dimensions_and_serde_defaults() {
    let dir = temp_dir("pty-dims");
    let mgr = EmbeddedTerminalManager::new();
    let mut spec = base_spec(&dir, TerminalToolKind::Agy);
    spec.cols = 132;
    spec.rows = 42;
    let summary = mgr
        .create_session_with_command(
            spec,
            ResolvedPtyCommand {
                program: "/bin/cat".into(),
                args: vec![],
                cwd: dir.clone(),
                env_set: BTreeMap::new(),
                env_remove: vec![],
            },
        )
        .unwrap();
    assert_eq!(summary.cols, 132);
    assert_eq!(summary.rows, 42);

    let session = mgr.get_session(&summary.id).unwrap();
    let sub1 = session.subscribe();
    assert_eq!(sub1.cols, 132);
    assert_eq!(sub1.rows, 42);
    assert!(!sub1.truncated);
    drop(sub1);

    mgr.resize_session(&summary.id, 148, 46).unwrap();
    let updated = session.summary();
    assert_eq!(updated.cols, 148);
    assert_eq!(updated.rows, 46);
    assert_eq!(mgr.list_sessions()[0].cols, 148);
    assert_eq!(mgr.list_sessions()[0].rows, 46);

    let resync = session.resync_scrollback_detailed();
    assert_eq!(resync.cols, 148);
    assert_eq!(resync.rows, 46);
    assert!(!resync.truncated);

    // Backwards-compatibility: older JSON payloads omitting cols/rows deserialize cleanly to 0.
    let mut val = serde_json::to_value(&updated).unwrap();
    val.as_object_mut().unwrap().remove("cols");
    val.as_object_mut().unwrap().remove("rows");
    let legacy: TerminalSessionSummary = serde_json::from_value(val).unwrap();
    assert_eq!(legacy.cols, 0);
    assert_eq!(legacy.rows, 0);

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn resize_with_redraw_nudge_guards_cooldown_supersede_and_min_cols() {
    let dir = temp_dir("redraw-nudge");
    let mgr = EmbeddedTerminalManager::new();

    // 1. Brand-new Agy session with 0 output must NOT bounce.
    let mut agy_spec = base_spec(&dir, TerminalToolKind::Agy);
    agy_spec.cols = 120;
    agy_spec.rows = 36;
    let agy_summary = mgr
        .create_session_with_command(
            agy_spec,
            ResolvedPtyCommand {
                program: "/bin/cat".into(),
                args: vec![],
                cwd: dir.clone(),
                env_set: BTreeMap::new(),
                env_remove: vec![],
            },
        )
        .unwrap();
    let agy = mgr.get_session(&agy_summary.id).unwrap();
    assert_eq!(
        agy.resize_with_redraw_nudge(120, 36, true).unwrap(),
        None,
        "brand-new session with 0 output must not bounce"
    );

    // 2. Once Agy has output, same-size redraw request initiates a 1-col shrink bounce while
    //    preserving logical target dimensions in summary().
    agy.record_output(b"Reading file... 40s\r\n".to_vec());
    let plan = agy
        .resize_with_redraw_nudge(120, 36, true)
        .unwrap()
        .expect("running Agy with output at same size should schedule redraw nudge");
    assert_eq!(plan.bounce_cols, 119);
    assert_eq!(plan.target_cols, 120);
    assert_eq!(plan.target_rows, 36);
    assert_eq!(agy.summary().cols, 120);
    assert_eq!(agy.summary().rows, 36);

    // Immediate second nudge is suppressed by cooldown.
    assert_eq!(
        agy.resize_with_redraw_nudge(120, 36, true).unwrap(),
        None,
        "cooldown must suppress rapid consecutive redraw nudges"
    );

    // A concurrent real resize supersedes the pending restore plan so finish_redraw_nudge no-ops.
    agy.resize(140, 44).unwrap();
    assert!(
        !agy.finish_redraw_nudge(plan).unwrap(),
        "stale redraw plan must not overwrite newer resize"
    );
    assert_eq!(agy.summary().cols, 140);
    assert_eq!(agy.summary().rows, 44);

    // Different target size with allow_redraw_nudge=true resizes directly without bounce.
    assert_eq!(agy.resize_with_redraw_nudge(110, 34, true).unwrap(), None);
    assert_eq!(agy.summary().cols, 110);
    assert_eq!(agy.summary().rows, 34);

    // 3. Plain Shell session with normal output must NOT bounce; enabling alt-screen makes it eligible.
    let mut shell_spec = base_spec(&dir, TerminalToolKind::Shell);
    shell_spec.cols = 120;
    shell_spec.rows = 36;
    let shell_summary = mgr
        .create_session_with_command(
            shell_spec,
            ResolvedPtyCommand {
                program: "/bin/cat".into(),
                args: vec![],
                cwd: dir.clone(),
                env_set: BTreeMap::new(),
                env_remove: vec![],
            },
        )
        .unwrap();
    let shell = mgr.get_session(&shell_summary.id).unwrap();
    shell.record_output(b"user@host ~ % ls\r\n".to_vec());
    assert_eq!(
        shell.resize_with_redraw_nudge(120, 36, true).unwrap(),
        None,
        "plain shell without TUI modes must not bounce"
    );

    shell.record_output(b"\x1b[?1049hVIM_SCREEN".to_vec());
    let shell_plan = shell
        .resize_with_redraw_nudge(120, 36, true)
        .unwrap()
        .expect("shell running alt-screen TUI must schedule redraw nudge");
    assert_eq!(shell_plan.bounce_cols, 119);
    assert!(
        shell.finish_redraw_nudge(shell_plan).unwrap(),
        "uninterrupted redraw plan must restore cleanly"
    );

    // 4. Minimum-width terminal (cols=20) bounces UP to 21 instead of underflowing below 20.
    let mut tiny_spec = base_spec(&dir, TerminalToolKind::Codex);
    tiny_spec.cols = 20;
    tiny_spec.rows = 10;
    let tiny_summary = mgr
        .create_session_with_command(
            tiny_spec,
            ResolvedPtyCommand {
                program: "/bin/cat".into(),
                args: vec![],
                cwd: dir.clone(),
                env_set: BTreeMap::new(),
                env_remove: vec![],
            },
        )
        .unwrap();
    let tiny = mgr.get_session(&tiny_summary.id).unwrap();
    tiny.record_output(b"tiny frame\r\n".to_vec());
    let tiny_plan = tiny
        .resize_with_redraw_nudge(20, 10, true)
        .unwrap()
        .expect("minimum-width Codex session should bounce upward");
    assert_eq!(tiny_plan.bounce_cols, 21);
    assert!(tiny.finish_redraw_nudge(tiny_plan).unwrap());
    assert_eq!(tiny.summary().cols, 20);
    assert_eq!(tiny.summary().rows, 10);

    // 5. Truncation flag propagates through subscribe() and resync_scrollback_detailed().
    let flood = "X".repeat(4095) + "\n";
    for _ in 0..160 {
        tiny.record_output(flood.as_bytes().to_vec());
    }
    let sub_trunc = tiny.subscribe();
    assert!(sub_trunc.truncated);
    assert_eq!(sub_trunc.cols, 20);
    assert_eq!(sub_trunc.rows, 10);
    drop(sub_trunc);
    let resync_trunc = tiny.resync_scrollback_detailed();
    assert!(resync_trunc.truncated);

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn redraw_nudge_delivers_real_sigwinch_column_change_to_pty_child() {
    let dir = temp_dir("redraw-sigwinch");
    let mgr = EmbeddedTerminalManager::new();
    let mut spec = base_spec(&dir, TerminalToolKind::Agy);
    spec.cols = 120;
    spec.rows = 36;
    let summary = mgr
        .create_session_with_command(
            spec,
            ResolvedPtyCommand {
                program: "/bin/sh".into(),
                args: vec![
                    "-c".into(),
                    "trap 'echo WINCH:$(stty size)' WINCH; echo CHILD_READY; while :; do sleep 0.05; done".into(),
                ],
                cwd: dir.clone(),
                env_set: BTreeMap::new(),
                env_remove: vec![],
            },
        )
        .unwrap();
    let session = mgr.get_session(&summary.id).unwrap();
    let mut sub = session.subscribe();

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let output = rt.block_on(async {
        let mut buf = Vec::new();
        let ready_deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        while tokio::time::Instant::now() < ready_deadline {
            if String::from_utf8_lossy(&session.snapshot_scrollback()).contains("CHILD_READY") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert!(
            String::from_utf8_lossy(&session.snapshot_scrollback()).contains("CHILD_READY"),
            "child shell must print CHILD_READY"
        );

        let plan = session
            .resize_with_redraw_nudge(120, 36, true)
            .unwrap()
            .expect("expected redraw nudge plan");
        assert_eq!(plan.bounce_cols, 119);
        tokio::time::sleep(Duration::from_millis(90)).await;
        assert!(session.finish_redraw_nudge(plan).unwrap());

        let deadline = tokio::time::Instant::now() + Duration::from_secs(4);
        while tokio::time::Instant::now() < deadline {
            match tokio::time::timeout(Duration::from_millis(120), sub.receiver.recv()).await {
                Ok(Ok(TerminalEvent::Output(bytes))) => {
                    buf.extend_from_slice(&bytes);
                    let text = String::from_utf8_lossy(&buf);
                    if text.contains("WINCH:36 120") {
                        break;
                    }
                }
                Ok(Ok(TerminalEvent::Exit(_))) => break,
                _ => {
                    if String::from_utf8_lossy(&session.snapshot_scrollback())
                        .contains("WINCH:36 120")
                    {
                        break;
                    }
                }
            }
        }
        String::from_utf8_lossy(&session.snapshot_scrollback()).into_owned()
    });

    assert!(
        output.contains("WINCH:36 119") && output.contains("WINCH:36 120"),
        "redraw nudge must deliver both bounced (36 119) and restored (36 120) SIGWINCH events, got: {output:?}"
    );

    drop(sub);
    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn redraw_nudge_repaint_on_idle_ai_session_does_not_flip_agent_state_to_working_or_done() {
    let dir = temp_dir("redraw-idle-state");
    let mgr = EmbeddedTerminalManager::new();
    let mut spec = base_spec(&dir, TerminalToolKind::Agy);
    spec.cols = 120;
    spec.rows = 36;
    let summary = mgr
        .create_session_with_command(
            spec,
            ResolvedPtyCommand {
                program: "/bin/cat".into(),
                args: vec![],
                cwd: dir.clone(),
                env_set: BTreeMap::new(),
                env_remove: vec![],
            },
        )
        .unwrap();
    let session = mgr.get_session(&summary.id).unwrap();

    // Seed initial output and acknowledge -> session is calm `idle`.
    session.record_output(b"Antigravity ready\r\n> \r\n".to_vec());
    session.acknowledge();
    assert_eq!(session.summary().agent_state, "idle");
    assert!(session.summary().unread_since.is_none());

    // Trigger redraw nudge bounce + restore, then feed a large (>32 byte) full-screen idle repaint.
    let plan = session
        .resize_with_redraw_nudge(120, 36, true)
        .unwrap()
        .expect("expected redraw nudge plan");
    assert!(session.finish_redraw_nudge(plan).unwrap());
    session.record_output(
        b"--------------------------------------------------------------------------------\r\nAntigravity CLI v1.0 - Use /model to switch models\r\n> \r\n".to_vec(),
    );
    let after_repaint = session.summary();
    assert_eq!(
        after_repaint.agent_state, "idle",
        "synthetic redraw repaint on idle AI session must not falsely flip to working/done"
    );
    assert!(
        after_repaint.unread_since.is_none(),
        "synthetic redraw repaint must not mark session unread"
    );

    // Even during the suppression window, an explicit active-working indicator MUST still report `working`.
    session.record_output(b"\r\nReading file src/main.rs... 3s (esc to cancel)\r\n".to_vec());
    assert_eq!(session.summary().agent_state, "working");

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}
