use std::time::Duration;

use chrono::{TimeZone, Utc};
use serde_json::json;

use crate::embedded_terminal::{TerminalSessionSummary, TerminalToolKind};

use super::client::TermApiClient;
use super::*;

#[allow(clippy::too_many_arguments)]
fn sample_session(
    id: &str,
    tool_kind: TerminalToolKind,
    title: &str,
    cwd: &str,
    status: &str,
    agent_state: &str,
    exit_code: Option<i32>,
    proxy_enabled: bool,
    proxy_region: Option<&str>,
    proxy_tier: Option<&str>,
    last_output_at: &str,
    unread_since: Option<&str>,
    last_line: Option<&str>,
) -> TerminalSessionSummary {
    TerminalSessionSummary {
        id: id.to_owned(),
        title: title.to_owned(),
        osc_title: None,
        tool_kind,
        cwd: cwd.to_owned(),
        model_id: None,
        cross_pool_auto: false,
        pinned_canonical_id: None,
        skip_permissions: false,
        created_at: "2026-12-13T10:00:00Z".to_owned(),
        status: status.to_owned(),
        agent_state: agent_state.to_owned(),
        exit_code,
        proxy_enabled,
        proxy_url: proxy_enabled.then(|| "http://127.0.0.1:19888".to_owned()),
        proxy_tier: proxy_tier.map(str::to_owned),
        proxy_region: proxy_region.map(str::to_owned),
        last_output_at: last_output_at.to_owned(),
        unread_since: unread_since.map(str::to_owned),
        last_line: last_line.map(str::to_owned),
        kitty_keyboard_active: false,
        cols: 120,
        rows: 36,
    }
}

#[test]
fn resolve_session_target_handles_exact_prefix_ambiguous_missing_and_default() {
    let s1 = sample_session(
        "3f9a1b2c-1111-4000-8000-000000000001",
        TerminalToolKind::Agy,
        "Antigravity proj-a",
        "/Users/alice/proj-a",
        "running",
        "working",
        None,
        true,
        Some("kr"),
        Some("shared"),
        "2026-12-13T12:00:10Z",
        None,
        Some("Running cargo test..."),
    );
    let s2 = sample_session(
        "3f9a9999-2222-4000-8000-000000000002",
        TerminalToolKind::Codex,
        "Codex proj-b",
        "/Users/alice/proj-b",
        "running",
        "blocked",
        None,
        true,
        Some("us"),
        Some("dedicated"),
        "2026-12-13T12:05:00Z",
        Some("2026-12-13T12:04:00Z"),
        Some("Allow action? [y/N]"),
    );
    let s3 = sample_session(
        "99887766-3333-4000-8000-000000000003",
        TerminalToolKind::Shell,
        "Shell home",
        "/Users/alice",
        "exited",
        "exited",
        Some(0),
        false,
        None,
        None,
        "2026-12-13T12:10:00Z",
        None,
        None,
    );
    let all = vec![s1.clone(), s2.clone(), s3.clone()];

    // Exact ID match.
    assert_eq!(
        resolve_session_target(&all, Some(&s1.id)).unwrap().id,
        s1.id
    );

    // Unique ID prefix (case-insensitive).
    assert_eq!(
        resolve_session_target(&all, Some("3F9A1B")).unwrap().id,
        s1.id
    );
    assert_eq!(
        resolve_session_target(&all, Some("9988")).unwrap().id,
        s3.id
    );

    // Ambiguous ID prefix -> clear error mentioning both candidates.
    let amb = resolve_session_target(&all, Some("3f9a")).unwrap_err();
    let amb_msg = amb.to_string();
    assert!(
        amb_msg.contains("匹配到多个会话"),
        "unexpected err: {amb_msg}"
    );
    assert!(amb_msg.contains("3f9a1b2c"));
    assert!(amb_msg.contains("3f9a9999"));

    // Unique title / tool substring match.
    assert_eq!(
        resolve_session_target(&all, Some("codex")).unwrap().id,
        s2.id
    );
    assert_eq!(
        resolve_session_target(&all, Some("proj-a")).unwrap().id,
        s1.id
    );

    // Missing target -> clear error.
    let missing = resolve_session_target(&all, Some("deadbeef")).unwrap_err();
    assert!(missing.to_string().contains("未找到匹配"));

    // Default (None): picks most recently active *running* session (ignores exited s3 even if newer).
    assert_eq!(resolve_session_target(&all, None).unwrap().id, s2.id);

    // Default with single running session picks that session.
    let only_one = vec![s1.clone(), s3.clone()];
    assert_eq!(resolve_session_target(&only_one, None).unwrap().id, s1.id);

    // Default with no running sessions returns empty hint.
    let no_running = vec![s3];
    let err = resolve_session_target(&no_running, None).unwrap_err();
    assert!(err.to_string().contains("当前没有运行中的终端会话"));
}

#[test]
fn stdin_chunker_detects_detach_and_buffers_split_cjk_utf8() {
    let mut chunker = StdinChunker::default();
    // "你好!" in UTF-8:
    // '你' = [0xE4, 0xBD, 0xA0], '好' = [0xE5, 0xA5, 0xBD], '!' = [0x21]
    assert_eq!(chunker.push(&[0xE4, 0xBD]), vec![]);
    assert_eq!(
        chunker.push(&[0xA0, 0xE5]),
        vec![StdinChunk::Text("你".into())]
    );
    assert_eq!(
        chunker.push(&[0xA5, 0xBD, b'!', DETACH_BYTE, b'x']),
        vec![StdinChunk::Text("好!".into()), StdinChunk::Detach]
    );

    // Invalid UTF-8 bytes sandwiched between valid ASCII are forwarded raw without corruption.
    let mut chunker2 = StdinChunker::default();
    assert_eq!(
        chunker2.push(&[b'a', 0xFF, b'b']),
        vec![
            StdinChunk::Text("a".into()),
            StdinChunk::RawBytes(vec![0xFF]),
            StdinChunk::Text("b".into()),
        ]
    );

    // Standalone Ctrl+] immediately detaches with no extra chunks.
    let mut chunker3 = StdinChunker::default();
    assert_eq!(chunker3.push(&[DETACH_BYTE]), vec![StdinChunk::Detach]);
}

#[test]
fn table_and_egress_formatting_match_spec_without_middle_dots() {
    let sessions = vec![
        sample_session(
            "3f9a1b2c-1111-4000-8000-000000000001",
            TerminalToolKind::Agy,
            "Antigravity",
            "/Users/alice/Downloads",
            "running",
            "done",
            None,
            true,
            Some("kr"),
            Some("shared"),
            "2026-12-13T12:04:58Z",
            Some("2026-12-13T12:04:58Z"),
            Some("Build succeeded in 4.2s"),
        ),
        sample_session(
            "b2c3d4e5-4444-4000-8000-000000000004",
            TerminalToolKind::Codex,
            "Codex",
            "/Users/alice/app",
            "running",
            "blocked",
            None,
            true,
            Some("jp"),
            Some("shared"),
            "2026-12-13T12:04:50Z",
            None,
            Some("Allow running bash command? [y/N]"),
        ),
        sample_session(
            "a1b2c3d4-2222-4000-8000-000000000002",
            TerminalToolKind::Claude,
            "Claude",
            "/Users/alice",
            "exited",
            "exited",
            Some(0),
            true,
            Some("us"),
            Some("dedicated"),
            "2026-12-13T12:02:00Z",
            None,
            None,
        ),
        sample_session(
            "f0e1d2c3-3333-4000-8000-000000000003",
            TerminalToolKind::Shell,
            "Shell",
            "/tmp/work",
            "running",
            "idle",
            None,
            false,
            None,
            None,
            "2026-12-13T10:05:00Z",
            None,
            Some("alice@mac %"),
        ),
        sample_session(
            "c4d5e6f7-5555-4000-8000-000000000005",
            TerminalToolKind::Agy,
            "Antigravity",
            "/tmp/build",
            "running",
            "working",
            None,
            false,
            None,
            None,
            "2026-12-13T12:04:59Z",
            None,
            Some("Compiling crate..."),
        ),
    ];
    let now = Utc.with_ymd_and_hms(2026, 12, 13, 12, 5, 0).unwrap();
    let table = format_sessions_table_with_options(
        &sessions,
        Some(std::path::Path::new("/Users/alice")),
        now,
        false,
    );
    assert!(
        !table.contains('·'),
        "table must not contain decorative middle dot: {table}"
    );
    assert!(table.contains("3f9a1b2c"));
    assert!(table.contains("Antigravity"));
    assert!(table.contains("已完成*"));
    assert!(table.contains("待确认!"));
    assert!(table.contains("运行中"));
    assert!(table.contains("空闲"));
    assert!(table.contains("KR 共享"));
    assert!(table.contains("~/Downloads"));
    assert!(table.contains("刚刚"));
    assert!(table.contains("Claude"));
    assert!(table.contains("已退出(0)"));
    assert!(table.contains("US 独享"));
    assert!(table.contains("3m前"));
    assert!(table.contains("直连"));
    assert!(table.contains("2h前"));

    let wide_table = format_sessions_table_with_options(
        &sessions,
        Some(std::path::Path::new("/Users/alice")),
        now,
        true,
    );
    assert!(wide_table.contains("LAST LINE"));
    assert!(wide_table.contains("Allow running bash command? [y/N]"));
    assert!(wide_table.contains("Build succeeded in 4.2s"));
    assert!(!wide_table.contains('·'));
}

#[test]
fn parse_tool_arg_state_filters_wait_until_and_clap_send_wait_args_work() {
    use clap::Parser;

    #[derive(Parser, Debug)]
    struct TestCli {
        #[command(subcommand)]
        action: TermAction,
    }

    assert_eq!(parse_tool_arg("shell").unwrap(), TerminalToolKind::Shell);
    assert_eq!(parse_tool_arg("agy").unwrap(), TerminalToolKind::Agy);
    assert_eq!(
        parse_tool_arg("Antigravity").unwrap(),
        TerminalToolKind::Agy
    );
    assert_eq!(parse_tool_arg("CODEX").unwrap(), TerminalToolKind::Codex);
    assert_eq!(parse_tool_arg("claude").unwrap(), TerminalToolKind::Claude);
    assert!(parse_tool_arg("vim").is_err());

    assert_eq!(parse_state_filter_arg("BLOCKED").unwrap(), "blocked");
    assert_eq!(parse_state_filter_arg("working").unwrap(), "working");
    assert_eq!(parse_state_filter_arg("done").unwrap(), "done");
    assert_eq!(parse_state_filter_arg("idle").unwrap(), "idle");
    assert_eq!(parse_state_filter_arg("exited").unwrap(), "exited");
    assert!(parse_state_filter_arg("unknown").is_err());

    let settled = WaitUntilState::parse("settled").unwrap();
    assert!(settled.matches("done"));
    assert!(settled.matches("blocked"));
    assert!(settled.matches("exited"));
    assert!(!settled.matches("working"));
    assert!(!settled.matches("idle"));
    assert_eq!(WaitUntilState::parse("DONE").unwrap(), WaitUntilState::Done);
    assert_eq!(
        WaitUntilState::parse("blocked").unwrap(),
        WaitUntilState::Blocked
    );
    assert_eq!(WaitUntilState::parse("idle").unwrap(), WaitUntilState::Idle);
    assert_eq!(
        WaitUntilState::parse("exited").unwrap(),
        WaitUntilState::Exited
    );
    assert!(WaitUntilState::parse("bogus").is_err());

    // Clap parsing for `send` (default Enter vs --no-enter, multi-word text)
    let parsed_send =
        TestCli::try_parse_from(["term", "send", "codex", "cargo", "test"]).unwrap();
    match parsed_send.action {
        TermAction::Send {
            target,
            text,
            no_enter,
        } => {
            assert_eq!(target, "codex");
            assert_eq!(text, vec!["cargo", "test"]);
            assert!(!no_enter);
        }
        other => panic!("expected Send, got {other:?}"),
    }

    let parsed_send_raw =
        TestCli::try_parse_from(["term", "send", "3f9a", "y", "--no-enter"]).unwrap();
    match parsed_send_raw.action {
        TermAction::Send {
            target,
            text,
            no_enter,
        } => {
            assert_eq!(target, "3f9a");
            assert_eq!(text, vec!["y"]);
            assert!(no_enter);
        }
        other => panic!("expected Send, got {other:?}"),
    }

    // Clap parsing for `wait` (defaults & explicit flags)
    let parsed_wait_default = TestCli::try_parse_from(["term", "wait", "agy"]).unwrap();
    match parsed_wait_default.action {
        TermAction::Wait {
            target,
            until,
            pattern,
            timeout,
            json,
        } => {
            assert_eq!(target, "agy");
            assert_eq!(until, "settled");
            assert!(pattern.is_none());
            assert_eq!(timeout, 300);
            assert!(!json);
        }
        other => panic!("expected Wait, got {other:?}"),
    }

    let parsed_wait_custom = TestCli::try_parse_from([
        "term",
        "wait",
        "codex",
        "--until",
        "blocked",
        "--pattern",
        "[y/N]",
        "--timeout",
        "45",
        "--json",
    ])
    .unwrap();
    match parsed_wait_custom.action {
        TermAction::Wait {
            target,
            until,
            pattern,
            timeout,
            json,
        } => {
            assert_eq!(target, "codex");
            assert_eq!(until, "blocked");
            assert_eq!(pattern.as_deref(), Some("[y/N]"));
            assert_eq!(timeout, 45);
            assert!(json);
        }
        other => panic!("expected Wait, got {other:?}"),
    }

    assert_eq!(tail_lines("a\nb\nc\nd\n", Some(2)), "c\nd");
    assert_eq!(tail_lines("a\nb\n", None), "a\nb\n");
    assert_eq!(tail_lines("a\nb\n", Some(0)), "");
}

#[test]
fn term_cli_send_and_wait_drive_loopback_http_server_and_timeout_cleanly() {
    crate::testenv::with_temp_data_dir("modelcat-term-cli-send-wait", || {
        let project_dir = std::path::PathBuf::from(crate::state::data_dir()).join("cli-proj");
        std::fs::create_dir_all(&project_dir).unwrap();

        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = std::sync::Arc::new(crate::state::App::open().await.unwrap());
                let router = crate::control::router(std::sync::Arc::clone(&app));
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let addr = listener.local_addr().unwrap();
                let srv = tokio::spawn(async move {
                    let _ = axum::serve(listener, router).await;
                });
                let origin = format!("http://{addr}");
                let token = app.token.clone();

                let client = TermApiClient::new(&origin, &token).unwrap();
                let created = client
                    .create_session(&json!({
                        "tool": "shell",
                        "cwd": project_dir.display().to_string(),
                        "proxy_enabled": false,
                        "cols": 100,
                        "rows": 30,
                    }))
                    .await
                    .unwrap();
                let short = short_id(&created.id).to_owned();

                // Wait for login shell initialization
                let init_deadline = tokio::time::Instant::now() + Duration::from_millis(1200);
                while tokio::time::Instant::now() < init_deadline {
                    if let Some(sess) = app.embedded_terminals.get_session(&created.id) {
                        if !sess.snapshot_scrollback().is_empty() {
                            break;
                        }
                    }
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;

                // 1) `term send` an interactive prompt, then `term wait --until blocked --pattern "[y/N]"`
                run(
                    &origin,
                    &token,
                    &TermAction::Send {
                        target: short.clone(),
                        text: vec![
                            "printf 'Allow CLI action? [y/N] '; read ans && echo CLI_WAIT_DONE"
                                .to_owned(),
                        ],
                        no_enter: false,
                    },
                )
                .await
                .unwrap();

                run(
                    &origin,
                    &token,
                    &TermAction::Wait {
                        target: short.clone(),
                        until: "blocked".to_owned(),
                        pattern: Some("[y/N]".to_owned()),
                        timeout: 6,
                        json: true,
                    },
                )
                .await
                .unwrap();

                // 2) Timeout returns non-zero Err when waiting for `done` while still `blocked`
                let timeout_err = run(
                    &origin,
                    &token,
                    &TermAction::Wait {
                        target: short.clone(),
                        until: "done".to_owned(),
                        pattern: None,
                        timeout: 1,
                        json: false,
                    },
                )
                .await
                .unwrap_err();
                assert!(
                    timeout_err.to_string().contains("超时"),
                    "expected timeout error, got: {timeout_err}"
                );

                // 3) Answer `y` via `term send` -> `term wait` (default `settled`) wakes on `done`!
                run(
                    &origin,
                    &token,
                    &TermAction::Send {
                        target: short.clone(),
                        text: vec!["y".to_owned()],
                        no_enter: false,
                    },
                )
                .await
                .unwrap();

                run(
                    &origin,
                    &token,
                    &TermAction::Wait {
                        target: short.clone(),
                        until: "settled".to_owned(),
                        pattern: Some("CLI_WAIT_DONE".to_owned()),
                        timeout: 8,
                        json: false,
                    },
                )
                .await
                .unwrap();

                run(
                    &origin,
                    &token,
                    &TermAction::Kill { target: short },
                )
                .await
                .unwrap();

                srv.abort();
            });
    });
}
