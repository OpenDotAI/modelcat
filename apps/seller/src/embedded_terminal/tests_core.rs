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
fn vt_screen_snapshot_eliminates_1mib_differential_ink_smear_and_roundtrips_sgr_cursor_cjk_alt_screen() {
    use alacritty_terminal::grid::Dimensions;
    use alacritty_terminal::index::{Column, Line};
    use alacritty_terminal::term::TermMode;

    use super::vt_screen::VtScreen;

    fn assert_visible_grids_equal(a: &VtScreen, b: &VtScreen, label: &str) {
        let ga = a.term().grid();
        let gb = b.term().grid();
        assert_eq!(ga.screen_lines(), gb.screen_lines(), "{label}: screen_lines");
        assert_eq!(ga.columns(), gb.columns(), "{label}: columns");
        assert_eq!(ga.cursor.point, gb.cursor.point, "{label}: cursor point");
        for r in 0..ga.screen_lines() {
            for c in 0..ga.columns() {
                let ca = &ga[Line(r as i32)][Column(c)];
                let cb = &gb[Line(r as i32)][Column(c)];
                assert_eq!(ca.c, cb.c, "{label}: char mismatch at ({r},{c})");
                assert_eq!(ca.fg, cb.fg, "{label}: fg mismatch at ({r},{c})");
                assert_eq!(ca.bg, cb.bg, "{label}: bg mismatch at ({r},{c})");
                assert_eq!(ca.flags, cb.flags, "{label}: flags mismatch at ({r},{c})");
                assert_eq!(
                    ca.underline_color(),
                    cb.underline_color(),
                    "{label}: underline_color mismatch at ({r},{c})"
                );
                assert_eq!(
                    ca.zerowidth(),
                    cb.zerowidth(),
                    "{label}: zerowidth mismatch at ({r},{c})"
                );
                assert_eq!(
                    ca.hyperlink().map(|h| h.uri().to_owned()),
                    cb.hyperlink().map(|h| h.uri().to_owned()),
                    "{label}: hyperlink mismatch at ({r},{c})"
                );
            }
        }
    }

    // 1) >1 MiB of differential Ink redraws produces a tiny, exact snapshot with ZERO stacked
    //    `Reading file... 40s / 52s / 59s` history smearing!
    let mut ink = VtScreen::new(120, 36);
    ink.feed_bytes(b"\x1b[1;1HModelCat Ink Header\x1b[10;1HReading file src/main.rs ... 0s\x1b[36;1HFooter bar");
    let mut total_fed = 0usize;
    for sec in 1..=16_000u32 {
        let frame = format!(
            "\x1b[?2026h\x1b[10;1H\x1b[2K\x1b[38;2;120;200;255mReading file src/main.rs ... {sec}s\x1b[0m\x1b[?2026l"
        );
        total_fed += frame.len();
        ink.feed_bytes(frame.as_bytes());
    }
    assert!(
        total_fed > 1024 * 1024,
        "test must feed >1 MiB of differential redraws, fed {total_fed}"
    );
    let ink_snap = ink.serialize_ansi_snapshot();
    assert!(
        ink_snap.len() < 16 * 1024,
        "VT snapshot after >1 MiB differential redraws must stay compact, got {} bytes",
        ink_snap.len()
    );
    let ink_text = String::from_utf8_lossy(&ink_snap);
    assert!(ink_text.contains("Reading file src/main.rs ... 16000s"));
    assert!(!ink_text.contains("... 40s"), "must not stack stale 40s frame");
    assert!(!ink_text.contains("... 52s"), "must not stack stale 52s frame");
    assert!(!ink_text.contains("... 59s"), "must not stack stale 59s frame");

    let mut ink_replay = VtScreen::new(120, 36);
    ink_replay.feed_bytes(&ink_snap);
    assert_visible_grids_equal(&ink, &ink_replay, "ink_1mib");

    // 2) Full SGR (16-color, 256-color, TrueColor RGB, bold/dim/italic/undercurl/underline-color/
    //    inverse/strikethrough), wide CJK & Emoji, combining chars, OSC 8 hyperlink, soft-wrap
    //    WRAPLINE, scrollback history, active modes, exact cursor position, and ZERO OSC 52 leak!
    let mut rich = VtScreen::new(40, 8);
    for i in 0..12 {
        rich.feed_bytes(format!("hist-line-{i:02}\r\n").as_bytes());
    }
    // Historical OSC 52 must NEVER appear in the serialized snapshot.
    rich.feed_bytes(b"\x1b]52;c;c2VjcmV0X2NsaXBib2FyZA==\x07");
    rich.feed_bytes(
        concat!(
            "\x1b[1;31;44mBOLD_RED_BG_BLUE\x1b[0m ",
            "\x1b[2;3;4:3;58;2;255;0;128mDIM_IT_CURL\x1b[0m\r\n",
            "\x1b[38;5;208;48;5;236;7;9mIDX_256_INV_STRIKE\x1b[0m ",
            "\x1b[38;2;12;34;56;48;2;200;210;220mRGB\x1b[0m\r\n",
            "中文测试🚀 e\u{0301} ",
            "\x1b]8;;https://modelcat.dev/docs\x07Docs\x1b]8;;\x07\r\n",
            // 52 chars > 40 cols -> soft-wraps with WRAPLINE across two rows
            "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOP\r\n",
            // Active terminal modes + hidden cursor at exact row 4, col 15
            "\x1b[?1h\x1b[?1003h\x1b[?1004h\x1b[?1006h\x1b[?2004h\x1b[>4;2m\x1b[>1u\x1b[?25l\x1b[4;15H"
        )
        .as_bytes(),
    );
    let rich_snap = rich.serialize_ansi_snapshot();
    let rich_snap_str = String::from_utf8(rich_snap.clone()).expect("snapshot must be valid UTF-8");
    assert!(
        !rich_snap_str.contains("]52;") && !rich_snap_str.contains("c2VjcmV0"),
        "serialized VT snapshot must NEVER emit historical OSC 52"
    );

    let mut rich_replay = VtScreen::new(40, 8);
    rich_replay.feed_bytes(&rich_snap);
    assert_visible_grids_equal(&rich, &rich_replay, "rich_normal_screen");
    assert_eq!(
        rich.term().grid().history_size(),
        rich_replay.term().grid().history_size(),
        "scrollback history depth must round-trip"
    );
    assert_eq!(
        rich.visible_logical_lines(),
        rich_replay.visible_logical_lines(),
        "WRAPLINE logical lines must round-trip"
    );
    let replay_mode = *rich_replay.term().mode();
    assert!(!replay_mode.contains(TermMode::ALT_SCREEN));
    assert!(!replay_mode.contains(TermMode::SHOW_CURSOR));
    assert!(replay_mode.contains(TermMode::APP_CURSOR));
    assert!(replay_mode.contains(TermMode::MOUSE_MOTION));
    assert!(replay_mode.contains(TermMode::FOCUS_IN_OUT));
    assert!(replay_mode.contains(TermMode::SGR_MOUSE));
    assert!(replay_mode.contains(TermMode::BRACKETED_PASTE));
    assert!(rich_replay.kitty_keyboard_active());

    // 3) Alternate screen (`?1049h`) snapshot preserves exact alt grid, cursor, visibility & modes!
    let mut alt = VtScreen::new(80, 24);
    alt.feed_bytes(b"NORMAL_BEFORE_ALT\r\n");
    alt.feed_bytes(
        b"\x1b[?1049h\x1b[?2004h\x1b[>1u\x1b[2J\x1b[1;1H\x1b[1;38;2;80;250;123mALT_HEADER\x1b[0m\x1b[12;34H\x1b[48;5;24mCELL\x1b[0m\x1b[12;34H\x1b[?25l",
    );
    let alt_snap = alt.serialize_ansi_snapshot();
    assert!(
        alt_snap.starts_with(b"\x1b[?1049h\x1b[?2004h\x1b[>1u"),
        "alt-screen snapshot must start with active mode preamble"
    );
    let mut alt_replay = VtScreen::new(80, 24);
    alt_replay.feed_bytes(&alt_snap);
    assert!(alt_replay.term().mode().contains(TermMode::ALT_SCREEN));
    assert!(!alt_replay.term().mode().contains(TermMode::SHOW_CURSOR));
    assert_visible_grids_equal(&alt, &alt_replay, "alt_screen");
    assert!(
        !String::from_utf8_lossy(&alt_snap).contains("NORMAL_BEFORE_ALT"),
        "alt-screen snapshot must not leak normal-screen lines into alt buffer"
    );

    // 4) TerminalSession tracks live cols/rows in lockstep with resize().
    let dir = temp_dir("vt-resize-summary");
    let mgr = EmbeddedTerminalManager::new();
    let mut spec = base_spec(&dir, TerminalToolKind::Shell);
    spec.cols = 96;
    spec.rows = 28;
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
    assert_eq!(created.cols, 96);
    assert_eq!(created.rows, 28);
    let session = mgr.get_session(&created.id).unwrap();
    session.resize(140, 44).unwrap();
    let resized = session.summary();
    assert_eq!(resized.cols, 140);
    assert_eq!(resized.rows, 44);

    // 5) Same-size redraw nudge performs a guarded 1-col bounce (120 -> 119 -> 120) and
    //    suppresses spurious idle->working/unread churn for 900ms.
    let mut agy_spec = base_spec(&dir, TerminalToolKind::Agy);
    agy_spec.cols = 120;
    agy_spec.rows = 36;
    let agy_created = mgr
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
    let agy_session = mgr.get_session(&agy_created.id).unwrap();
    // Before any output has arrived, redraw nudge is skipped (brand-new session).
    assert!(
        agy_session
            .resize_with_redraw_nudge(120, 36, true)
            .unwrap()
            .is_none(),
        "brand-new session with no output must skip redraw nudge"
    );
    let t0 = chrono::Utc::now();
    agy_session.record_output_at(b"Ready\r\n> ".to_vec(), t0);
    agy_session.acknowledge();

    let plan = agy_session
        .resize_with_redraw_nudge(120, 36, true)
        .unwrap()
        .expect("running AI TUI with output at same size must schedule 1-col bounce");
    assert_eq!(plan.bounce_cols, 119);
    assert_eq!(plan.target_cols, 120);
    assert_eq!(plan.target_rows, 36);
    // Cooldown prevents an immediate second bounce.
    assert!(
        agy_session
            .resize_with_redraw_nudge(120, 36, true)
            .unwrap()
            .is_none(),
        "redraw nudge cooldown must block immediate second bounce"
    );
    assert!(
        agy_session.finish_redraw_nudge(plan).unwrap(),
        "finish_redraw_nudge must restore target cols when resize_gen matches"
    );
    // Re-applying an already-finished (stale) plan must be a safe no-op.
    assert!(
        !agy_session.finish_redraw_nudge(plan).unwrap(),
        "stale RedrawNudgePlan must be ignored"
    );

    let now = chrono::Utc::now();
    agy_session.record_output_at(
        b"\x1b[2J\x1b[HWelcome back to the idle workspace header.\r\n> ".to_vec(),
        now + chrono::Duration::milliseconds(100),
    );
    let after_nudge = agy_session.summary_at(now + chrono::Duration::milliseconds(200));
    assert_eq!(
        after_nudge.agent_state, "idle",
        "idle TUI redraw within 900ms of redraw nudge must not flip to working/done"
    );
    assert!(
        after_nudge.unread_since.is_none(),
        "idle TUI redraw within 900ms of redraw nudge must not mark unread"
    );

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn subscribe_and_resync_mid_osc52_and_active_sync_never_leak_base64() {
    use crate::native_terminal::grid::TerminalGrid;
    use crate::native_terminal::palette::ThemeKind;

    fn render_grid_text(grid: &TerminalGrid) -> String {
        let frame = grid.build_render_frame();
        let mut out = String::new();
        for r in 0..frame.rows as usize {
            let mut row = String::new();
            for c in 0..frame.cols as usize {
                let cell = frame.cells[r * frame.cols as usize + c];
                if let Some(ch) = char::from_u32(cell.codepoint) {
                    row.push(ch);
                }
            }
            let trimmed = row.trim_end();
            if !trimmed.is_empty() {
                out.push_str(trimmed);
                out.push('\n');
            }
        }
        out
    }

    let dir = temp_dir("osc52-mid-resync");
    let mgr = EmbeddedTerminalManager::new();
    let mut spec = base_spec(&dir, TerminalToolKind::Agy);
    spec.cols = 80;
    spec.rows = 24;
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

    // 1) Initial prompt rendered in row 3, col 9 ("prompt> ")
    session.record_output(b"\x1b[2J\x1b[1;1HHeader line\x1b[3;1Hprompt> ".to_vec());

    // Build a 24 KiB OSC 52 clipboard Base64 payload split into exact 4096-byte chunks
    // (mirroring `run_pty_reader_loop`'s 4096-byte PTY read buffer).
    let b64_marker = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2Nzg5";
    let mut osc52_stream = Vec::with_capacity(26 * 1024);
    osc52_stream.extend_from_slice(b"\x1b]52;c;");
    while osc52_stream.len() < 24 * 1024 {
        osc52_stream.extend_from_slice(b64_marker.as_bytes());
    }
    osc52_stream.push(0x07);
    osc52_stream.extend_from_slice(b"CLEAN_AFTER_OSC52");

    let chunks: Vec<Vec<u8>> = osc52_stream.chunks(4096).map(|c| c.to_vec()).collect();
    assert!(chunks.len() >= 6, "expected >= 6 4096-byte chunks");

    // Feed first 2 chunks (in the middle of OSC 52 Base64!)
    session.record_output(chunks[0].clone());
    session.record_output(chunks[1].clone());

    // Client A connects (`subscribe()`) mid-OSC-52!
    let mut sub_a = session.subscribe();
    assert!(!sub_a.aligner.is_aligned(), "sub_a must start unaligned mid-OSC-52");
    assert!(
        !String::from_utf8_lossy(&sub_a.scrollback).contains("QUJDREVGR0hJ"),
        "snapshot must never include OSC 52 Base64"
    );

    // Feed chunk 2, then Client B performs a lagged resync (`resync_scrollback_with_size()`) mid-OSC-52!
    session.record_output(chunks[2].clone());
    let mut resync_b = session.resync_scrollback_with_size();
    assert!(
        !resync_b.aligner.is_aligned(),
        "resync_b must start unaligned mid-OSC-52"
    );

    // Feed the remaining chunks (including `\x07CLEAN_AFTER_OSC52`)
    for ch in &chunks[3..] {
        session.record_output(ch.clone());
    }

    // Replay into two independent Native Metal `TerminalGrid` instances
    let mut grid_a = TerminalGrid::new(80, 24, ThemeKind::Dark);
    let ev_a0 = grid_a.feed(&sub_a.scrollback);
    assert!(ev_a0.clipboard_writes.is_empty());
    while let Ok(TerminalEvent::Output(bytes)) = sub_a.receiver.try_recv() {
        if let Some(filtered) = sub_a.filter_output(bytes) {
            let ev = grid_a.feed(&filtered);
            assert!(
                ev.clipboard_writes.is_empty(),
                "orphaned partial OSC 52 must NEVER emit a clipboard write"
            );
        }
    }
    assert!(sub_a.aligner.is_aligned());

    let mut grid_b = TerminalGrid::new(80, 24, ThemeKind::Dark);
    let ev_b0 = grid_b.feed(&resync_b.scrollback);
    assert!(ev_b0.clipboard_writes.is_empty());
    while let Ok(TerminalEvent::Output(bytes)) = resync_b.receiver.try_recv() {
        if let Some(filtered) = resync_b.aligner.filter(bytes) {
            let ev = grid_b.feed(&filtered);
            assert!(
                ev.clipboard_writes.is_empty(),
                "orphaned partial OSC 52 after resync must NEVER emit a clipboard write"
            );
        }
    }
    assert!(resync_b.aligner.is_aligned());

    for (label, grid) in [("subscribe", &grid_a), ("resync", &grid_b)] {
        let screen = render_grid_text(grid);
        assert!(
            !screen.contains("QUJDREVGR0hJ") && !screen.contains("52;c;"),
            "{label}: leaked OSC 52 Base64 onto screen:\n{screen}"
        );
        assert!(
            screen.contains("Header line") && screen.contains("prompt> CLEAN_AFTER_OSC52"),
            "{label}: expected clean post-OSC52 text at cursor, got:\n{screen}"
        );
        let frame = grid.build_render_frame();
        assert_eq!(frame.cursor_row, 2, "{label}: cursor row mismatch");
        assert_eq!(
            frame.cursor_col,
            ("prompt> CLEAN_AFTER_OSC52").len() as u32,
            "{label}: cursor col mismatch"
        );
    }

    // 2) Active `?2026h` synchronized update containing a cursor move + text + split OSC 52:
    //    `subscribe()` must flush the active sync frame into the snapshot so the cursor move
    //    & text before the cut point are preserved, while the aligner absorbs the OSC 52 tail!
    session.record_output(
        b"\x1b[?2026h\x1b[5;1H\x1b[2KSYNC_PREFIX: \x1b]52;c;U0VDUkVUX0JBU0U2NA==".to_vec(),
    );
    let mut sub_sync = session.subscribe();
    assert!(!sub_sync.aligner.is_aligned());
    session.record_output(b"TU9SRV9CQVNFNjQ=\x07SYNC_SUFFIX\x1b[?2026l".to_vec());

    let mut grid_sync = TerminalGrid::new(80, 24, ThemeKind::Dark);
    let _ = grid_sync.feed(&sub_sync.scrollback);
    while let Ok(TerminalEvent::Output(bytes)) = sub_sync.receiver.try_recv() {
        if let Some(filtered) = sub_sync.filter_output(bytes) {
            let ev = grid_sync.feed(&filtered);
            assert!(ev.clipboard_writes.is_empty());
        }
    }
    assert!(sub_sync.aligner.is_aligned());
    let sync_screen = render_grid_text(&grid_sync);
    assert!(
        !sync_screen.contains("U0VDUkVU") && !sync_screen.contains("TU9SRV9C"),
        "active sync + split OSC 52 must never leak Base64:\n{sync_screen}"
    );
    assert!(
        sync_screen.contains("SYNC_PREFIX: SYNC_SUFFIX"),
        "active sync frame cursor+prefix must join cleanly with post-OSC52 suffix:\n{sync_screen}"
    );
    let sync_frame = grid_sync.build_render_frame();
    assert_eq!(sync_frame.cursor_row, 4);
    assert_eq!(sync_frame.cursor_col, ("SYNC_PREFIX: SYNC_SUFFIX").len() as u32);

    drop(sub_a);
    drop(sub_sync);
    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn vt_screen_captures_osc_0_2_titles_and_resets_cleanly() {
    use super::vt_screen::{sanitize_meaningful_osc_title, VtScreen};

    let mut vt = VtScreen::new(80, 24);
    assert_eq!(vt.osc_title(), None);

    // OSC 0 terminated by BEL
    vt.feed_bytes("\x1b]0;✳ Fix auth middleware\x07".as_bytes());
    assert_eq!(vt.osc_title().as_deref(), Some("✳ Fix auth middleware"));
    assert_eq!(
        sanitize_meaningful_osc_title(
            vt.osc_title().as_deref().unwrap(),
            TerminalToolKind::Claude,
            "/Users/creek/modelcat",
        ),
        Some("Fix auth middleware".to_owned())
    );

    // OSC 2 terminated by ST (`ESC \`)
    vt.feed_bytes("\x1b]2;⠐ Refactor tab bar\x1b\\".as_bytes());
    assert_eq!(vt.osc_title().as_deref(), Some("⠐ Refactor tab bar"));
    assert_eq!(
        sanitize_meaningful_osc_title(
            vt.osc_title().as_deref().unwrap(),
            TerminalToolKind::Claude,
            "/Users/creek/modelcat",
        ),
        Some("Refactor tab bar".to_owned())
    );

    // Empty OSC 0 title resets cleanly to None
    vt.feed_bytes(b"\x1b]0;\x07");
    assert_eq!(vt.osc_title(), None);

    // Non-empty then empty OSC 2 ST resets cleanly to None
    vt.feed_bytes(b"\x1b]2;Deploy staging\x1b\\");
    assert_eq!(vt.osc_title().as_deref(), Some("Deploy staging"));
    vt.feed_bytes(b"\x1b]2;\x1b\\");
    assert_eq!(vt.osc_title(), None);
}

#[test]
fn sanitize_meaningful_osc_title_filters_boilerplate_and_caps_length() {
    use super::vt_screen::sanitize_meaningful_osc_title;

    let cwd = "/Users/creek";

    // Strips Claude Code / TUI spinner prefixes cleanly
    assert_eq!(
        sanitize_meaningful_osc_title("✳ Fix auth middleware", TerminalToolKind::Claude, cwd),
        Some("Fix auth middleware".to_owned())
    );
    assert_eq!(
        sanitize_meaningful_osc_title("⠐ Refactor tab bar", TerminalToolKind::Claude, cwd),
        Some("Refactor tab bar".to_owned())
    );
    assert_eq!(
        sanitize_meaningful_osc_title("⠋⠙⠹ Building release bundle", TerminalToolKind::Codex, cwd),
        Some("Building release bundle".to_owned())
    );
    assert_eq!(
        sanitize_meaningful_osc_title("  ●  焕搭 留存分析  ", TerminalToolKind::Agy, cwd),
        Some("焕搭 留存分析".to_owned())
    );

    // Filters user@host, generic tool/shell names, cwd, ~, ~/..., and basename(cwd)
    for noise in [
        "",
        " ",
        "a",
        "✳",
        "creek@MacBook: ~",
        "creek@MacBook:/Users/creek",
        "creek@MacBook",
        "zsh",
        "-zsh",
        "BASH",
        "fish",
        "pwsh",
        "Antigravity",
        "agy",
        "Claude",
        "Claude Code",
        "Codex",
        "Terminal",
        "ModelCat",
        "/Users/creek",
        "/Users/creek/",
        "~",
        "creek",
        "CREEK",
    ] {
        assert_eq!(
            sanitize_meaningful_osc_title(noise, TerminalToolKind::Agy, cwd),
            None,
            "expected boilerplate title {noise:?} to be filtered out"
        );
    }

    // Also filters ~/subpath matching cwd
    let sub_cwd = "/Users/creek/work/modelcat";
    assert_eq!(
        sanitize_meaningful_osc_title("~/work/modelcat", TerminalToolKind::Shell, sub_cwd),
        None
    );
    assert_eq!(
        sanitize_meaningful_osc_title("modelcat", TerminalToolKind::Shell, sub_cwd),
        None
    );
    assert_eq!(
        sanitize_meaningful_osc_title("/Users/creek/work/modelcat", TerminalToolKind::Shell, sub_cwd),
        None
    );

    // Preserves legitimate titles mentioning @ inside a sentence
    assert_eq!(
        sanitize_meaningful_osc_title("Fix @auth/core login", TerminalToolKind::Claude, sub_cwd),
        Some("Fix @auth/core login".to_owned())
    );

    // Preserves package@version strings (not user@host boilerplate)
    assert_eq!(
        sanitize_meaningful_osc_title("codex@0.2", TerminalToolKind::Codex, sub_cwd),
        Some("codex@0.2".to_owned())
    );
    assert_eq!(
        sanitize_meaningful_osc_title("react@19", TerminalToolKind::Claude, sub_cwd),
        Some("react@19".to_owned())
    );
    assert_eq!(
        sanitize_meaningful_osc_title("vite@v6.1.2", TerminalToolKind::Agy, sub_cwd),
        Some("vite@v6.1.2".to_owned())
    );
    assert_eq!(
        sanitize_meaningful_osc_title("codex@0.2 release notes", TerminalToolKind::Codex, sub_cwd),
        Some("codex@0.2 release notes".to_owned())
    );

    // Rejects space-separated user@host ~/path and user@host /path shell titles
    for host_path_title in [
        "creek@MacBook ~/work/modelcat",
        "creek@MacBook /var/log",
        "creek@MacBook ~",
        "mini@10.0.0.8 ~/backend",
    ] {
        assert_eq!(
            sanitize_meaningful_osc_title(host_path_title, TerminalToolKind::Shell, sub_cwd),
            None,
            "expected shell user@host path title {host_path_title:?} to be filtered"
        );
    }

    // Strips BiDi override & invisible zero-width format chars and preserves whitespace separators
    assert_eq!(
        sanitize_meaningful_osc_title("\u{202E}txt.exe", TerminalToolKind::Shell, sub_cwd),
        Some("txt.exe".to_owned())
    );
    assert_eq!(
        sanitize_meaningful_osc_title("\u{200B}\u{200B}", TerminalToolKind::Shell, sub_cwd),
        None
    );
    assert_eq!(
        sanitize_meaningful_osc_title("zsh\u{200B}", TerminalToolKind::Shell, sub_cwd),
        None
    );
    assert_eq!(
        sanitize_meaningful_osc_title("foo\tbar", TerminalToolKind::Claude, sub_cwd),
        Some("foo bar".to_owned())
    );
    assert_eq!(
        sanitize_meaningful_osc_title("build\n\rstep\u{FEFF} 2", TerminalToolKind::Codex, sub_cwd),
        Some("build step 2".to_owned())
    );

    // Caps cleanly at 64 Unicode chars
    let long_title = "测".repeat(80);
    let capped = sanitize_meaningful_osc_title(&long_title, TerminalToolKind::Agy, sub_cwd).unwrap();
    assert_eq!(capped.chars().count(), 64);
}
