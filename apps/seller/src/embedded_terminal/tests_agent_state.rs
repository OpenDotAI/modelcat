use std::collections::BTreeMap;

use chrono::Utc;

use super::ansi::PtyOutputTracker;
use super::state_detect::{is_terminal_protocol_report, LAST_LINE_MAX_CHARS, ROLLING_TAIL_MAX_CHARS};
use super::tests_core::{base_spec, temp_dir};
use super::*;

#[test]
fn ansi_osc_stripper_extracts_clean_last_line_and_detects_attention_bells() {
    // 1) Window title OSC 0/2/7 ending with BEL `\x07` must NOT false-trigger attention_bell!
    let mut tracker = PtyOutputTracker::default();
    let osc_title = tracker.feed(b"\x1b]0;zsh - ~/workspace\x07\x1b]7;file://mac/Users/alice\x07\x1b[32mcreek@mac %\x1b[0m ");
    assert!(!osc_title.attention_bell, "OSC 0/7 window title BEL must not trigger attention_bell");
    assert_eq!(osc_title.last_line.as_deref(), Some("creek@mac %"));

    // 2) Outside-OSC BEL `\x07`, OSC 9 (`;\x07` and `\x1b\\`), and OSC 777 MUST trigger attention_bell!
    let raw_bel = tracker.feed(b"Allow running bash command? [y/N] \x07");
    assert!(raw_bel.attention_bell, "outside-OSC BEL must trigger attention_bell");
    assert!(
        raw_bel
            .last_line
            .as_deref()
            .unwrap_or("")
            .contains("Allow running bash command? [y/N]")
    );

    let osc9_bel = tracker.feed(b"\x1b]9;Waiting for user confirmation\x07");
    assert!(osc9_bel.attention_bell, "OSC 9 with BEL must trigger attention_bell");

    let osc9_st = tracker.feed(b"\x1b]9;Task finished\x1b\\");
    assert!(osc9_st.attention_bell, "OSC 9 with ST must trigger attention_bell");

    let osc777 = tracker.feed(b"\x1b]777;notify;Codex;Approval needed\x07");
    assert!(osc777.attention_bell, "OSC 777 must trigger attention_bell");

    // 3) Split UTF-8 CJK + TUI box-drawing borders + CSI cursor-forward `\x1b[1C` + `\r` overwrite.
    let mut tui = PtyOutputTracker::default();
    tui.feed(b"\r\x1b[2KThinking...");
    // Split '确' ([0xE7, 0xA1, 0xAE]) across two chunks inside a boxed TUI prompt:
    tui.feed(b"\r\x1b[2K\xe2\x94\x82 \x1b[1;33m\xe7\xa1");
    let fin = tui.feed(b"\xae\xe8\xae\xa4\x1b[1C\xe6\x89\xa7\xe8\xa1\x8c\xef\xbc\x9f[y/N]\x1b[0m \xe2\x94\x82\r\n\xe2\x95\xb0\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x95\xaf");
    assert_eq!(
        fin.last_line.as_deref(),
        Some("确认 执行？[y/N]"),
        "must decode split UTF-8, convert CSI CUF to space, and skip pure box-drawing footer"
    );
    assert!(tui.rolling_tail_text().len() <= ROLLING_TAIL_MAX_CHARS + 128);

    // 4) UTF-8 safe truncation to <= 120 chars on long multibyte CJK lines.
    let long_cjk = "测".repeat(200);
    let truncated = sanitize_preview_line(&long_cjk).unwrap();
    assert_eq!(truncated.chars().count(), LAST_LINE_MAX_CHARS);
    assert!(truncated.ends_with('…'));
}

#[test]
fn is_blocked_prompt_recognizes_common_interactive_approval_prompts() {
    for prompt in [
        "Allow running bash command? [y/N]",
        "Apply patch to 3 files? (y/n)",
        "Continue installation? (yes/no)",
        "Allow `cargo test` in /workspace?",
        "Please approve tool execution",
        "Do you want to proceed with changes?",
        "Ready to deploy. Proceed?",
        " overwrite existing config? Continue?",
        "Press Enter to continue",
        "❯ 1. Yes, allow once",
        "是否确认执行此操作？",
        "Password:",
        "Enter passphrase for key '/Users/alice/.ssh/id_ed25519':",
    ] {
        assert!(
            is_blocked_prompt(prompt),
            "expected blocked prompt match for: {prompt:?}"
        );
    }

    for non_prompt in [
        "",
        "creek@MacBook-Pro modelcat %",
        "Compiling channel-node v0.2.2",
        "DONE_WORK",
        "test result: ok. 42 passed; 0 failed",
        "All changes approved.",
        "已确认所有测试通过",
        "esc to cancel",
        "Esc to cancel",
        "Generating · 8m27s",
        "Running command...",
    ] {
        assert!(
            !is_blocked_prompt(non_prompt),
            "must NOT match normal output as blocked: {non_prompt:?}"
        );
    }

    // Automated terminal protocol reports must be recognized and ignored as user input.
    assert!(is_terminal_protocol_report(b"\x1b[I"));
    assert!(is_terminal_protocol_report(b"\x1b[O"));
    assert!(is_terminal_protocol_report(b"\x1b[24;1R"));
    assert!(is_terminal_protocol_report(b"\x1b[?62;4c"));
    assert!(is_terminal_protocol_report(b"\x1b[<0;45;12M"));
    assert!(is_terminal_protocol_report(b"\x1b]11;rgb:1414/1616/1818\x07"));
    assert!(!is_terminal_protocol_report(b"y"));
    assert!(!is_terminal_protocol_report(b"\x1b"));
    assert!(!is_terminal_protocol_report(b"\x1b[A"));
}

#[test]
fn semantic_agent_state_lifecycle_shell_echo_blocked_working_done_ack_idle_and_exited() {
    let dir = temp_dir("agent_states");
    let mgr = EmbeddedTerminalManager::new();
    let spec = base_spec(&dir, TerminalToolKind::Shell);
    // Use `stty -echo` + `sleep` so the live PTY never echoes stdin back asynchronously
    // between `write_input(...)` and `summary_at(...)` on loaded CI runners.
    let resolved = ResolvedPtyCommand {
        program: "/bin/sh".into(),
        args: vec![
            "-c".into(),
            "stty -echo 2>/dev/null; printf '__READY__'; exec sleep 60".into(),
        ],
        cwd: dir.clone(),
        env_set: BTreeMap::new(),
        env_remove: vec![],
    };
    let created = mgr.create_session_with_command(spec, resolved).unwrap();
    assert_eq!(created.agent_state, "idle");

    let session = mgr.get_session(&created.id).unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
    while !String::from_utf8_lossy(&session.snapshot_scrollback()).contains("__READY__") {
        assert!(
            std::time::Instant::now() < deadline,
            "timed out waiting for PTY stty -echo readiness marker"
        );
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    session.acknowledge();
    let t0 = Utc::now();

    // 1) Initial shell prompt output before any submitted command stays `idle`.
    session.record_output_at(b"creek@mac % ".to_vec(), t0);
    assert_eq!(session.summary_at(t0 + chrono::Duration::milliseconds(100)).agent_state, "idle");
    assert_eq!(session.summary_at(t0 + chrono::Duration::seconds(3)).agent_state, "idle");

    // 2) Typing single characters (`l`, `s`) WITHOUT `\r` does NOT arm working/done on echo!
    session.write_input(b"ls").unwrap();
    let t1 = Utc::now();
    session.record_output_at(b"ls".to_vec(), t1 + chrono::Duration::milliseconds(10));
    assert_eq!(
        session.summary_at(t1 + chrono::Duration::milliseconds(200)).agent_state,
        "idle",
        "typing at shell prompt without Enter must stay idle"
    );
    assert_eq!(
        session.summary_at(t1 + chrono::Duration::seconds(3)).agent_state,
        "idle",
        "settled keystroke echo without Enter must not mark done"
    );

    // 3) Submitting a command (`\r`) arms turn -> output marks `working`, then `blocked` on approval prompt!
    session.write_input(b"\r").unwrap();
    let t2 = Utc::now();
    session.record_output_at(
        b"\r\nAllow action? [y/N] ".to_vec(),
        t2 + chrono::Duration::milliseconds(20),
    );
    // Within <350ms settle window (and no bell), state is `working`.
    assert_eq!(
        session.summary_at(t2 + chrono::Duration::milliseconds(120)).agent_state,
        "working"
    );
    // After >=350ms settle, prompt is recognized as `blocked`!
    let s_blocked = session.summary_at(t2 + chrono::Duration::milliseconds(450));
    assert_eq!(s_blocked.agent_state, "blocked");
    assert_eq!(s_blocked.last_line.as_deref(), Some("Allow action? [y/N]"));

    // 4) User answers `y\r` -> immediately clears `blocked`, subsequent output transitions `working` -> `done`!
    session.write_input(b"y\r").unwrap();
    let t3 = Utc::now();
    assert_eq!(
        session.summary_at(t3 + chrono::Duration::milliseconds(10)).agent_state,
        "idle",
        "user input after blocked output must immediately clear blocked state"
    );
    session.record_output_at(
        b"y\r\nBuilding artifact...\r\nDONE_WORK\r\n".to_vec(),
        t3 + chrono::Duration::milliseconds(40),
    );
    assert_eq!(
        session.summary_at(t3 + chrono::Duration::milliseconds(600)).agent_state,
        "working"
    );
    assert_eq!(
        session.summary_at(t3 + chrono::Duration::milliseconds(2100)).agent_state,
        "working",
        "output within WORKING_SETTLE_MS (3500ms) must remain working"
    );
    let s_done = session.summary_at(t3 + chrono::Duration::milliseconds(3700));
    assert_eq!(s_done.agent_state, "done");
    assert_eq!(s_done.last_line.as_deref(), Some("DONE_WORK"));

    // 5) `acknowledge()` transitions `done` -> `idle` ("seen -> idle").
    session.acknowledge();
    assert_eq!(
        session.summary_at(t3 + chrono::Duration::milliseconds(3800)).agent_state,
        "idle"
    );

    // 6) AI tool (`Codex`) burst >32 visible bytes transitions `working` -> `done` even without `\r` input.
    let ai_spec = base_spec(&dir, TerminalToolKind::Codex);
    let ai_resolved = ResolvedPtyCommand {
        program: "/bin/cat".into(),
        args: vec![],
        cwd: dir.clone(),
        env_set: BTreeMap::new(),
        env_remove: vec![],
    };
    let ai_created = mgr.create_session_with_command(ai_spec, ai_resolved).unwrap();
    let ai_session = mgr.get_session(&ai_created.id).unwrap();
    let t4 = Utc::now();
    ai_session.record_output_at(
        b"Analyzing repository and running test suite across crates...\r\nAll checks passed.\r\n"
            .to_vec(),
        t4 + chrono::Duration::milliseconds(100),
    );
    assert_eq!(
        ai_session.summary_at(t4 + chrono::Duration::milliseconds(2500)).agent_state,
        "working"
    );
    assert_eq!(
        ai_session.summary_at(t4 + chrono::Duration::milliseconds(3800)).agent_state,
        "done"
    );

    // 7) Exited session reports `agent_state == "exited"`.
    ai_session.record_exit(Some(0));
    assert_eq!(
        ai_session.summary_at(t4 + chrono::Duration::milliseconds(3900)).agent_state,
        "exited"
    );

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn is_active_working_line_matches_agent_indicators_and_ignores_completed_prose() {
    for active in [
        "Generating · 8m27s",
        "Generating...",
        "Generating…",
        "Running command...",
        "Running tool · 12s",
        "Thinking...",
        "Thinking · 1m05s",
        "Reasoning...",
        "Working · 4s",
        "Compacting conversation…",
        "Waiting for subagent...",
        "esc to cancel",
        "Esc to cancel",
        "Press Esc to cancel",
        "Running command... (esc to cancel)",
        "esc to interrupt · ctrl+t to hide",
        "ctrl+c to interrupt",
        "ctrl-c to interrupt",
        "1 subagent running",
        "2 subagents running · 3m12s",
        "Subagent working...",
        "Waiting for subagent",
        "⠋ Working...",
        "⠙ Generating · 12s",
        "⠹ Reading src/main.rs",
        "✳ Thinking…",
        "✻ Brewing… (1m 12s · esc to interrupt)",
    ] {
        assert!(
            is_active_working_line(active),
            "expected active working line match for: {active:?}"
        );
    }

    for inactive in [
        "",
        "Thought for 31.6s",
        "Worked for 2m 15s",
        "Generated 3 files.",
        "I finished generating the report.",
        "Finished running command.",
        "Done! All tests passed.",
        "Here is the answer.",
        "Working directory: /Users/creek/proj",
        "Reading the documentation helped.",
        "Gemini 4 Neon · medium",
        "~/proj",
        "> ",
        "1 subagent finished in 12s",
        "Subagent completed.",
        "Subagent took 12s",
        "Subagent ran in 4.2s",
        "- Running tests · passed",
        "- Editing config.toml · done",
        "You can press Esc to cancel the operation.",
        "Enter to confirm · Esc to cancel",
        "Allow running rm -rf? [y/n]",
        "请确认是否执行",
    ] {
        assert!(
            !is_active_working_line(inactive),
            "must NOT match inactive/completed/prompt line as active working: {inactive:?}"
        );
    }
}

#[test]
fn agent_state_stays_working_during_subagent_and_transitions_cleanly_on_completion_or_approval() {
    let dir = temp_dir("subagent_working");
    let mgr = EmbeddedTerminalManager::new();
    let spawn_agy = || {
        let spec = base_spec(&dir, TerminalToolKind::Agy);
        let resolved = ResolvedPtyCommand {
            program: "/bin/cat".into(),
            args: vec![],
            cwd: dir.clone(),
            env_set: BTreeMap::new(),
            env_remove: vec![],
        };
        let created = mgr.create_session_with_command(spec, resolved).unwrap();
        mgr.get_session(&created.id).unwrap()
    };

    // 1) "Generating · 8m27s" after 5s silence stays "working" (NOT "done").
    let s1 = spawn_agy();
    let t0 = Utc::now();
    s1.record_output_at(b"\r\x1b[2KGenerating \xc2\xb7 8m27s".to_vec(), t0);
    assert_eq!(
        s1.summary_at(t0 + chrono::Duration::seconds(5)).agent_state,
        "working",
        "Generating · 8m27s must remain working after 5s silence"
    );
    // Safety stall cap (>120s total silence) prevents a frozen spinner from pinning working forever.
    assert_eq!(
        s1.summary_at(t0 + chrono::Duration::seconds(125)).agent_state,
        "done",
        "stale spinner past stall cap must fall back to done"
    );

    // 2) "Running command..." + "esc to cancel" (even above a footer bar) stays "working"
    //    after 5s silence (NOT "blocked" and NOT "done").
    let s2 = spawn_agy();
    let t1 = Utc::now();
    s2.record_output_at(
        b"Running command...\r\nesc to cancel\r\n\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\r\nGemini 4 Neon \xc2\xb7 medium   ~/proj"
            .to_vec(),
        t1,
    );
    let sum2 = s2.summary_at(t1 + chrono::Duration::seconds(5));
    assert_eq!(
        sum2.agent_state, "working",
        "Running command... + esc to cancel above footer must stay working, not blocked/done"
    );
    assert_eq!(
        sum2.last_line.as_deref(),
        Some("Gemini 4 Neon · medium ~/proj")
    );

    // Also verify bare "Running command...\r\nesc to cancel" where `last_line` IS "esc to cancel".
    let s2b = spawn_agy();
    s2b.record_output_at(b"Running command...\r\nesc to cancel".to_vec(), t1);
    assert_eq!(
        s2b.summary_at(t1 + chrono::Duration::seconds(5)).agent_state,
        "working",
        "esc to cancel must stay working (NOT blocked and NOT done)"
    );

    // 3) "1 subagent running" and Braille spinner "⠋ Working..." after 5s silence stay "working".
    let s3 = spawn_agy();
    s3.record_output_at(b"1 subagent running\r\nGemini 4 Neon \xc2\xb7 medium".to_vec(), t1);
    assert_eq!(
        s3.summary_at(t1 + chrono::Duration::seconds(5)).agent_state,
        "working"
    );
    let s3b = spawn_agy();
    s3b.record_output_at("⠋ Working...".as_bytes().to_vec(), t1);
    assert_eq!(
        s3b.summary_at(t1 + chrono::Duration::seconds(5)).agent_state,
        "working"
    );

    // 4) Completed turn ("Done! All tests passed.\n> ") after WORKING_SETTLE_MS transitions cleanly to "done",
    //    even right after an active working spinner.
    let s4 = spawn_agy();
    s4.record_output_at(b"Generating \xc2\xb7 0m12s\r\nesc to cancel\r\n".to_vec(), t1);
    assert_eq!(
        s4.summary_at(t1 + chrono::Duration::seconds(5)).agent_state,
        "working"
    );
    let t_finish = t1 + chrono::Duration::seconds(6);
    s4.record_output_at(b"Done! All tests passed.\r\n> ".to_vec(), t_finish);
    assert_eq!(
        s4.summary_at(t_finish + chrono::Duration::seconds(1)).agent_state,
        "working"
    );
    assert_eq!(
        s4.summary_at(t_finish + chrono::Duration::milliseconds(3600)).agent_state,
        "done",
        "completed turn must transition cleanly to done after WORKING_SETTLE_MS"
    );

    // 4b) TUI redraw that clears spinner and renders only idle prompt + footer also clears working indicator.
    let s4b = spawn_agy();
    s4b.record_output_at(b"Generating \xc2\xb7 0m12s\r\nesc to cancel\r\n".to_vec(), t1);
    let t_redraw = t1 + chrono::Duration::milliseconds(600);
    s4b.record_output_at(
        b"\x1b[20;1H\x1b[2K> \r\n\x1b[2KGemini 4 Neon \xc2\xb7 medium".to_vec(),
        t_redraw,
    );
    assert_eq!(
        s4b.summary_at(t_redraw + chrono::Duration::milliseconds(3600)).agent_state,
        "done",
        "idle prompt/footer redraw without spinner must transition cleanly to done"
    );

    // 5) Past-tense "Thought for 31.6s\nHere is the answer." transitions cleanly to "done" (NOT stuck in working).
    let s5 = spawn_agy();
    s5.record_output_at(b"Thought for 31.6s\r\nHere is the answer.\r\n".to_vec(), t1);
    assert_eq!(
        s5.summary_at(t1 + chrono::Duration::milliseconds(3600)).agent_state,
        "done",
        "past-tense Thought for 31.6s must not stick in working"
    );

    // 6) Real interactive approval prompts still transition cleanly to "blocked".
    let s6 = spawn_agy();
    s6.record_output_at(b"Allow running rm -rf? [y/n]".to_vec(), t1);
    assert_eq!(
        s6.summary_at(t1 + chrono::Duration::milliseconds(450)).agent_state,
        "blocked"
    );

    let s6b = spawn_agy();
    s6b.record_output_at("请确认是否执行".as_bytes().to_vec(), t1);
    assert_eq!(
        s6b.summary_at(t1 + chrono::Duration::milliseconds(450)).agent_state,
        "blocked"
    );

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

