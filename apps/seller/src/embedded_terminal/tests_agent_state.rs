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
        // Screenshot 1 exact wide active subagent line (>120 chars), preview-truncated (120 chars), and short (<=100 chars).
        "● Agent(self: Admin Web shadcn/ui Frontend Architect &...) · Gemini 4 Neon Targeting the feature pages implementation next. Ensuring all charting components adopt theme-awar... · 5m0s",
        "● Agent(self: Admin Web shadcn/ui Frontend Architect &...) · Gemini 4 Neon Targeting the feature pages implementation n…",
        "● Agent(self: Frontend Architect) · Gemini 4 Neon Building charts... · 5m0s",
        "● Agent(research: Codebase Audit) · 12s",
        "● Agent(self: Fix Failed Tests) · Gemini 4 Neon Running cargo test... · 1m20s",
        "● Agent(self: Fix CI) · Gemini 4 Neon Investigating why the unit test failed... · 2m15s",
        "● Agent(self: Refactor) · Gemini 4 Neon Almost done with dark mode... · 4m20s",
        // Screenshot 1 exact agy live subagent footer bars.
        "? for shortcuts Gemini 4 Neon · high · 1 subagent · /agents",
        "? for shortcuts   Gemini 4 Neon · high · 1 subagent · /agents",
        "? for shortcuts   1 subagent · /agents",
        "Gemini 4 Neon · high · 2 subagents · /agents",
        "~/fix-done-toast · 1 subagent · /agents",
        "1 subagent · /ag…",
        "2 subagents · /agents",
        "1 subagent · /agents",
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
        // Scrollback spawn banner, zero-count footers, completed agent rows, and normal prose.
        "● Spawned 1 subagent (ctrl+o to expand)",
        "Spawned 1 subagent (ctrl+o to expand)",
        "0 subagents · /agents",
        "? for shortcuts Gemini 4 Neon · high · 0 subagents · /agents",
        "0 subagents running",
        "1 subagent finished",
        "1 subagent completed",
        "Agent(self: ...) completed in 5m0s",
        "● Agent(self: ...) completed in 5m0s",
        "● Agent(self: ...) finished · 5m0s",
        "● Agent(self: ...) · done",
        "● Agent(self: ...)",
        "I launched 1 subagent to inspect the repo.",
        "The 1 subagent returned its summary.",
        "Notes · 1 subagent",
        "1 subagent · ctrl+o to expand",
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
        Some("esc to cancel"),
        "TUI footer bar must not pollute last_line when better status/output exists above it"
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

#[test]
fn is_differential_timer_tick_line_matches_only_short_timer_and_spinner_fragments() {
    for tick in [
        "0s",
        "4s",
        "04s",
        "12s",
        "1.2s",
        "1m04s",
        "2m",
        "1h",
        "1h02m03s",
        "1m 04s",
        "1h 02m 03s",
        "00:12",
        "01:02:03",
        "· 4s",
        "• 1m04s",
        "(4s)",
        "[12s]",
        "⠋",
        "⠙",
        "◐",
        "✳",
        "⠋ 4s",
        "⠙ 1m04s",
    ] {
        assert!(
            is_differential_timer_tick_line(tick),
            "expected differential timer tick match for: {tick:?}"
        );
    }

    for non_tick in [
        "",
        "   ",
        "42",
        "4",
        "0",
        "Done",
        "ok",
        ">",
        "Generating · 4s",
        "Working · 4s",
        "Thought for 4s",
        "Took 4s",
        "4s ago",
        "4s 5s",
        "2ms",
        "·",
        "Allow? [y/n]",
        "esc to cancel",
        "0123456789012345s",
        "... · 5m11",
        "… · 5m11s",
    ] {
        assert!(
            !is_differential_timer_tick_line(non_tick),
            "must NOT match non-timer output as differential timer tick: {non_tick:?}"
        );
    }
}

#[test]
fn differential_timer_ticks_keep_working_alive_preserve_last_line_and_never_rearm_done() {
    let dir = temp_dir("diff_timer_ticks");
    let mgr = EmbeddedTerminalManager::new();
    let spec = base_spec(&dir, TerminalToolKind::Agy);
    let resolved = ResolvedPtyCommand {
        program: "/bin/cat".into(),
        args: vec![],
        cwd: dir.clone(),
        env_set: BTreeMap::new(),
        env_remove: vec![],
    };
    let created = mgr.create_session_with_command(spec, resolved).unwrap();
    let session = mgr.get_session(&created.id).unwrap();

    let t0 = Utc::now();
    // 1) Initial active working line from agy TUI.
    session.record_output_at(b"\x1b[30;1HGenerating \xc2\xb7 0m01s".to_vec(), t0);
    let init_sum = session.summary_at(t0 + chrono::Duration::milliseconds(200));
    assert_eq!(init_sum.agent_state, "working");
    assert_eq!(init_sum.last_line.as_deref(), Some("Generating · 0m01s"));

    // 2) 20 sequential differential timer ticks (2s..=21s) with 1s–4s spacing AND a 5s gap!
    let mut cursor = t0;
    for sec in 2..=21 {
        let gap_ms = match sec {
            10 => 5000, // 5s gap (> WORKING_SETTLE_MS) between ticks must STILL stay working!
            s if s % 3 == 0 => 4000,
            s if s % 2 == 0 => 1000,
            _ => 2000,
        };
        // Check right before this tick arrives (especially during the 5s gap).
        let before_tick = session.summary_at(cursor + chrono::Duration::milliseconds(gap_ms - 50));
        assert_eq!(
            before_tick.agent_state, "working",
            "must remain working before tick {sec}s (gap={gap_ms}ms)"
        );
        assert_eq!(
            before_tick.last_line.as_deref(),
            Some("Generating · 0m01s"),
            "last_line must stay Generating · 0m01s before tick {sec}s"
        );

        cursor += chrono::Duration::milliseconds(gap_ms);
        let chunk = format!("\x1b[30;90H{sec}s");
        session.record_output_at(chunk.into_bytes(), cursor);

        let after_tick = session.summary_at(cursor + chrono::Duration::milliseconds(500));
        assert_eq!(
            after_tick.agent_state, "working",
            "differential timer tick {sec}s must keep agent_state == working"
        );
        assert_eq!(
            after_tick.last_line.as_deref(),
            Some("Generating · 0m01s"),
            "differential timer tick {sec}s must NOT overwrite last_line"
        );
    }

    // Even 5s after the 20th tick, active_working_indicator is still fresh -> working!
    let after_all_ticks = session.summary_at(cursor + chrono::Duration::seconds(5));
    assert_eq!(after_all_ticks.agent_state, "working");
    assert_eq!(
        after_all_ticks.last_line.as_deref(),
        Some("Generating · 0m01s")
    );

    // 3) Real completion output + 3.6s settle transitions cleanly to "done" with meaningful last_line.
    let t_done = cursor + chrono::Duration::seconds(6);
    session.record_output_at(b"\x1b[31;1HDone! All changes saved.\r\n> ".to_vec(), t_done);
    assert_eq!(
        session
            .summary_at(t_done + chrono::Duration::seconds(1))
            .agent_state,
        "working"
    );
    let settled = session.summary_at(t_done + chrono::Duration::milliseconds(3600));
    assert_eq!(settled.agent_state, "done");
    assert_eq!(
        settled.last_line.as_deref(),
        Some("Done! All changes saved."),
        "completed turn must expose meaningful last_line (not bare prompt or timer)"
    );

    // Stray timer tick while already "done" must NOT flicker back to "working" or overwrite last_line.
    let t_stray_done = t_done + chrono::Duration::seconds(5);
    session.record_output_at(b"\x1b[30;90H4s".to_vec(), t_stray_done);
    let still_done = session.summary_at(t_stray_done + chrono::Duration::milliseconds(100));
    assert_eq!(still_done.agent_state, "done");
    assert_eq!(
        still_done.last_line.as_deref(),
        Some("Done! All changes saved.")
    );

    // 4) After acknowledge(), 20 isolated "4s" timer ticks (>32 visible bytes total) must stay "idle"!
    session.acknowledge();
    let mut t_idle = t_stray_done + chrono::Duration::seconds(1);
    assert_eq!(session.summary_at(t_idle).agent_state, "idle");
    for i in 0..20 {
        t_idle += chrono::Duration::seconds(1);
        session.record_output_at(b"\x1b[30;90H4s".to_vec(), t_idle);
        let sum = session.summary_at(t_idle + chrono::Duration::milliseconds(200));
        assert_eq!(
            sum.agent_state, "idle",
            "idle session must stay idle on isolated timer tick #{i}"
        );
        assert_eq!(
            sum.last_line.as_deref(),
            Some("Done! All changes saved."),
            "isolated timer tick #{i} must not overwrite last_line"
        );
    }
    assert_eq!(
        session
            .summary_at(t_idle + chrono::Duration::milliseconds(3600))
            .agent_state,
        "idle",
        "20 isolated timer ticks after acknowledge() must NEVER re-trigger done"
    );

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn is_midline_differential_timer_fragment_matches_timer_cells_and_rejects_prose() {
    for frag in [
        "0",
        "8",
        "9",
        "08",
        "18",
        "123",
        "1234",
        ":08",
        ":8",
        ".3",
        ".3s",
        "1.2",
        "31.6",
        "m08",
        "m08s",
        "h02",
        "h02m",
        "1m08",
        "1h02m08",
        "0:08",
        "1m 08",
        "1h 02",
        "1h 02m 08",
        "1 00",
        "10 00",
        "1 0",
        "1 00 00",
        "1 00s",
        "8%",
        "45%",
        "100%",
        "12.3%",
        "·",
        ")",
        "⠋ 8",
        "· 8",
        "8s",
        "1m04s",
        "... · 5m11",
        "… · 5m11s",
        "... · 1m04",
        "... 5m11",
        "… 5m11",
        "... · 5m11s",
        ".. · 5m11",
        ". · 5m11",
        "... · 1m 04s",
        "... · 1h02m03s",
        "...",
        "…",
    ] {
        assert!(
            is_midline_differential_timer_fragment(frag),
            "expected mid-line differential timer fragment match for: {frag:?}"
        );
    }

    for non_frag in [
        "",
        "done",
        "ok",
        "yes",
        "Allow? [y/n]",
        "Generating · 8s",
        "1 Subagent · /agents",
        "42 files",
        "0.2.2",
        "2ms",
        "v2",
        "#8",
        "$8",
        "12345",
        "foo.rs",
        "s1m",
        "m1m",
        "sh",
        "100KB",
        "100 200",
        "1 2 3 4",
        "... done",
        "... · done",
        "... 42 files",
        "../42",
        "..3",
        "... · 0.2.2",
    ] {
        assert!(
            !is_midline_differential_timer_fragment(non_frag),
            "must NOT match non-timer mid-line output: {non_frag:?}"
        );
    }
}

#[test]
fn midline_bare_digit_differential_ticks_never_overwrite_last_line_or_false_trigger_done() {
    let dir = temp_dir("midline_bare_digit_ticks");
    let mgr = EmbeddedTerminalManager::new();
    let spawn_session = |kind: TerminalToolKind| {
        let spec = base_spec(&dir, kind);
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

    let session = spawn_session(TerminalToolKind::Agy);
    let t0 = Utc::now();

    // 1) Active working line starts at column 1.
    session.record_output_at(b"\x1b[30;1HGenerating \xc2\xb7 0m07s".to_vec(), t0);
    let init_sum = session.summary_at(t0 + chrono::Duration::milliseconds(200));
    assert_eq!(init_sum.agent_state, "working");
    assert_eq!(init_sum.last_line.as_deref(), Some("Generating · 0m07s"));

    // 2) Diverse mid-line differential repaints (CUP, CHA, HPA, CUU+CUF+CUD, CR+CUF, CUB,
    //    split mid-line EL + digit, cell-by-cell CUP) must keep working alive and NEVER
    //    overwrite last_line with "8" or fire a false "done".
    let ticks: &[&[u8]] = &[
        b"\x1b[30;91H8",
        b"\x1b[30;91H9",
        b"\x1b[30;90H1\x1b[30;91H0",
        b"\x1b[91G12",
        b"\x1b[91`13",
        b"\x1b[30;88H:08",
        b"\x1b[30;90H.4",
        b"\x1b[30;88Hm08",
        b"\x1b[2A\x1b[90C8\x1b[2B",
        b"\r\x1b[90C9",
        b"\x1b[2D8",
        b"\x1b[30;91H\x1b[K",
        b"8",
        b"\x1b[s\x1b[30;91H8\x1b[u",
        // Minute/clock/decimal rollovers across 1-col unchanged separator (`m`, `:`, `.`)
        b"\x1b[30;14H1\x1b[30;16H00",
        b"\x1b[30;14H1\x1b[1C00",
        b"\x1b[14G1\x1b[16G00",
        b"\x1b[30;14H1\x1b[30;16H0",
        // Same-row col-1 box border or spinner + mid-line digit in one chunk
        b"\x1b[30;1H\xe2\x94\x82\x1b[30;91H8",
        b"\x1b[30;1H\xe2\x9c\xb3\x1b[30;91H8",
        b"\r\x1b[2K\xe2\x94\x82\x1b[89C8",
        b"\r\x1b[2K\xe2\x9c\xb3\x1b[89C8",
        b"\n\x1b[1G\xe2\x9c\xb3\x1b[91G8",
        // Coalesced CUB overwrites in one chunk
        b"\x1b[30;90H7s\x1b[2D8s",
        b"\x1b[30;90H07\x1b[2D08\x1b[2D09",
    ];
    let mut cursor = t0;
    for (idx, chunk) in ticks.iter().enumerate() {
        let gap_ms = if idx == 4 { 5000 } else { 1500 };
        let before = session.summary_at(cursor + chrono::Duration::milliseconds(gap_ms - 50));
        assert_eq!(
            before.agent_state, "working",
            "must stay working before mid-line tick #{idx}"
        );
        assert_eq!(
            before.last_line.as_deref(),
            Some("Generating · 0m07s"),
            "last_line must stay intact before mid-line tick #{idx}"
        );

        cursor += chrono::Duration::milliseconds(gap_ms);
        session.record_output_at(chunk.to_vec(), cursor);

        let after = session.summary_at(cursor + chrono::Duration::milliseconds(200));
        assert_eq!(
            after.agent_state, "working",
            "mid-line tick #{idx} must keep working alive"
        );
        assert_eq!(
            after.last_line.as_deref(),
            Some("Generating · 0m07s"),
            "mid-line tick #{idx} must NEVER overwrite last_line with bare digit"
        );
    }

    // Even 5s after the last mid-line tick, active_working_indicator is fresh -> still working.
    assert_eq!(
        session
            .summary_at(cursor + chrono::Duration::seconds(5))
            .agent_state,
        "working"
    );

    // 3) Real completion output transitions cleanly to "done" with meaningful last_line.
    let t_done = cursor + chrono::Duration::seconds(6);
    session.record_output_at(b"\x1b[31;1HDone! All checks passed.\r\n> ".to_vec(), t_done);
    let settled = session.summary_at(t_done + chrono::Duration::milliseconds(3600));
    assert_eq!(settled.agent_state, "done");
    assert_eq!(
        settled.last_line.as_deref(),
        Some("Done! All checks passed.")
    );

    // Stray mid-line bare digit while already "done" preserves "done" and real last_line.
    let t_stray = t_done + chrono::Duration::seconds(5);
    session.record_output_at(b"\x1b[30;91H8".to_vec(), t_stray);
    let still_done = session.summary_at(t_stray + chrono::Duration::milliseconds(200));
    assert_eq!(still_done.agent_state, "done");
    assert_eq!(
        still_done.last_line.as_deref(),
        Some("Done! All checks passed.")
    );

    // Zero-visible-byte control-only chunks (e.g. DEC sync output or split mid-line EL) while
    // already "done" must NOT bump last_output_at or flicker `done -> working -> done`!
    let t_ctrl = t_stray + chrono::Duration::seconds(2);
    session.record_output_at(b"\x1b[?2026h\x1b[30;91H\x1b[K\x1b[?2026l".to_vec(), t_ctrl);
    let still_done_after_ctrl = session.summary_at(t_ctrl + chrono::Duration::milliseconds(100));
    assert_eq!(
        still_done_after_ctrl.agent_state, "done",
        "control-only chunk while done must not flicker back to working"
    );
    assert_eq!(
        still_done_after_ctrl.last_line.as_deref(),
        Some("Done! All checks passed.")
    );

    // 4) After acknowledge(), 24+ bare-digit mid-line ticks while idle MUST stay "idle"
    //    and NEVER re-trigger "done" or overwrite last_line!
    session.acknowledge();
    let mut t_idle = t_stray + chrono::Duration::seconds(1);
    assert_eq!(session.summary_at(t_idle).agent_state, "idle");
    let idle_ticks: &[&[u8]] = &[
        b"\x1b[30;91H8",
        b"\x1b[91G12",
        b"\x1b[30;88H:08",
        b"\x1b[2A\x1b[90C9\x1b[2B",
    ];
    for i in 0..24 {
        t_idle += chrono::Duration::seconds(1);
        session.record_output_at(idle_ticks[i % idle_ticks.len()].to_vec(), t_idle);
        let sum = session.summary_at(t_idle + chrono::Duration::milliseconds(200));
        assert_eq!(
            sum.agent_state, "idle",
            "idle session must stay idle on mid-line bare-digit tick #{i}"
        );
        assert_eq!(
            sum.last_line.as_deref(),
            Some("Done! All checks passed."),
            "idle mid-line tick #{i} must not overwrite last_line"
        );
    }
    assert_eq!(
        session
            .summary_at(t_idle + chrono::Duration::milliseconds(3600))
            .agent_state,
        "idle",
        "24+ bare-digit mid-line ticks after acknowledge() must NEVER re-trigger done"
    );

    // 5) Real column-1 / newline-delimited numeric output (`42\r\n> `) MUST NOT be suppressed!
    let spawn_silent_shell = || {
        let spec = base_spec(&dir, TerminalToolKind::Shell);
        let resolved = ResolvedPtyCommand {
            program: "/bin/sh".into(),
            args: vec![
                "-c".into(),
                "stty -echo 2>/dev/null; printf '__READY__\\n'; exec sleep 60".into(),
            ],
            cwd: dir.clone(),
            env_set: BTreeMap::new(),
            env_remove: vec![],
        };
        let created = mgr.create_session_with_command(spec, resolved).unwrap();
        let sess = mgr.get_session(&created.id).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        while !String::from_utf8_lossy(&sess.snapshot_scrollback()).contains("__READY__") {
            assert!(
                std::time::Instant::now() < deadline,
                "timed out waiting for PTY stty -echo readiness marker"
            );
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        sess.acknowledge();
        sess
    };

    let shell = spawn_silent_shell();
    shell.write_input(b"echo 42\r").unwrap();
    let t_shell = Utc::now();
    shell.record_output_at(
        b"42\r\n> ".to_vec(),
        t_shell + chrono::Duration::milliseconds(80),
    );
    assert_eq!(
        shell
            .summary_at(t_shell + chrono::Duration::milliseconds(500))
            .agent_state,
        "working",
        "real column-1 numeric output must enter working"
    );
    let shell_done = shell.summary_at(t_shell + chrono::Duration::milliseconds(3700));
    assert_eq!(shell_done.agent_state, "done");
    assert_eq!(
        shell_done.last_line.as_deref(),
        Some("42"),
        "real column-1 numeric output must preserve last_line == 42"
    );

    // 5b) Isolated mid-line timer tick right after Enter must NOT prematurely mark done
    //     even when `command_armed` is true with an older `last_output_at`.
    let shell2 = spawn_silent_shell();
    shell2.record_output_at(b"creek@mac % ".to_vec(), t0);
    shell2.acknowledge();
    shell2.write_input(b"\r").unwrap();
    let t_enter = Utc::now();
    shell2.record_output_at(
        b"\x1b[30;91H8".to_vec(),
        t_enter + chrono::Duration::milliseconds(10),
    );
    assert_eq!(
        shell2
            .summary_at(t_enter + chrono::Duration::milliseconds(50))
            .agent_state,
        "idle",
        "isolated mid-line timer tick before real command output must not prematurely mark done"
    );
    shell2.record_output_at(
        b"\r\n8\r\n> ".to_vec(),
        t_enter + chrono::Duration::milliseconds(80),
    );
    let shell2_done = shell2.summary_at(t_enter + chrono::Duration::milliseconds(3700));
    assert_eq!(shell2_done.agent_state, "done");
    assert_eq!(
        shell2_done.last_line.as_deref(),
        Some("8"),
        "real column-1 single digit output after newline must preserve last_line == 8"
    );

    // 6) Centered modal approval prompt starting at col > 1 still triggers "blocked",
    //    and cancelling it with Esc + bare `> ` clears the stale blocked prompt!
    let modal = spawn_session(TerminalToolKind::Agy);
    let t_modal = Utc::now();
    modal.record_output_at(b"\x1b[10;5HAllow running bash? [y/N]".to_vec(), t_modal);
    let modal_sum = modal.summary_at(t_modal + chrono::Duration::milliseconds(450));
    assert_eq!(modal_sum.agent_state, "blocked");
    assert_eq!(
        modal_sum.last_line.as_deref(),
        Some("Allow running bash? [y/N]")
    );
    modal.write_input(b"\x1b").unwrap();
    let t_cancel = Utc::now();
    modal.record_output_at(b"\r\n> ".to_vec(), t_cancel + chrono::Duration::milliseconds(20));
    let after_cancel = modal.summary_at(t_cancel + chrono::Duration::milliseconds(600));
    assert_eq!(
        after_cancel.agent_state, "idle",
        "bare prompt after cancelling a blocked dialog must clear stale blocked state"
    );
    assert_eq!(after_cancel.last_line.as_deref(), Some(">"));

    // 7) Non-CUP trailing `\x1b[K` at end of an active working line must not wipe active_working_indicator.
    let non_cup = spawn_session(TerminalToolKind::Agy);
    let t_nc = Utc::now();
    non_cup.record_output_at(b"Generating \xc2\xb7 0m07s".to_vec(), t_nc);
    non_cup.record_output_at(b"\x1b[K".to_vec(), t_nc + chrono::Duration::milliseconds(250));
    assert_eq!(
        non_cup
            .summary_at(t_nc + chrono::Duration::seconds(5))
            .agent_state,
        "working",
        "trailing EL 0 at end of active working line must not clear working indicator"
    );

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn agy_subagent_wide_status_line_footer_and_ellipsis_timer_ticks_full_lifecycle() {
    // 1) Verify PtyOutputTracker classifies mid-line `... · 5m11` variants via CUP/CHA/CUF/CUU
    //    as differential timer ticks without polluting chunk_lines, while NOT suppressing column-1 output.
    let mut tracker = PtyOutputTracker::default();
    let init = tracker.feed(
        "● Agent(self: Admin Web shadcn/ui Frontend Architect &...) · Gemini 4 Neon  Targeting the feature pages implementation next. Ensuring all charting components adopt theme-awar... · 5m0s\r\n"
            .as_bytes(),
    );
    assert!(!init.has_differential_timer_tick);
    assert_eq!(init.chunk_lines.len(), 1);
    assert!(
        is_active_working_line(&init.chunk_lines[0]),
        "preview-truncated 120-char Agent(...) status line must still match is_active_working_line: {:?}",
        init.chunk_lines[0]
    );

    for midline_chunk in [
        "\x1b[28;168H... · 5m11\x1b[30;3H".as_bytes(),
        "\x1b[28;168H… · 5m11s\x1b[30;3H".as_bytes(),
        "\x1b[168G... · 1m04".as_bytes(),
        "\x1b[2A\r\x1b[167C... 5m11\x1b[2B".as_bytes(),
        "\x1b[28;168H... · 5m12\x1b[K\x1b[30;3H".as_bytes(),
    ] {
        let scan = tracker.feed(midline_chunk);
        assert!(
            scan.has_differential_timer_tick,
            "mid-line ellipsis timer chunk must set has_differential_timer_tick: {:?}",
            String::from_utf8_lossy(midline_chunk)
        );
        assert!(
            scan.chunk_lines.is_empty(),
            "mid-line ellipsis timer chunk must not enter chunk_lines: {:?}",
            scan.chunk_lines
        );
    }

    // Column-1 `... · 5m11` must NOT be suppressed as a mid-line differential fragment.
    let mut col1_tracker = PtyOutputTracker::default();
    let col1 = col1_tracker.feed("... · 5m11\r\n".as_bytes());
    assert!(
        !col1.has_differential_timer_tick,
        "column-1 output must never be suppressed by mid-line ellipsis timer filter"
    );
    assert_eq!(col1.chunk_lines, vec!["... · 5m11".to_owned()]);

    // 2) Full TerminalSession lifecycle: parent replies + spawns subagent -> runs >5 minutes
    //    with periodic `... · 5m11` ticks -> stays `working` -> completes cleanly to `done`!
    let dir = temp_dir("agy_subagent_lifecycle");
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

    let session = spawn_agy();
    let t0 = Utc::now();
    session.record_output_at(
        concat!(
            "I delegated the frontend architecture to a subagent.\r\n",
            "● Spawned 1 subagent (ctrl+o to expand)\r\n",
            "● Agent(self: Admin Web shadcn/ui Frontend Architect &...) · Gemini 4 Neon  Targeting the feature pages implementation next. Ensuring all charting components adopt theme-awar... · 0m01s\r\n",
            "────────────────────────────────────────────────────────\r\n",
            "> Type your message...\r\n",
            "? for shortcuts                                                                        Gemini 4 Neon · high · 1 subagent · /agents"
        )
        .as_bytes()
        .to_vec(),
        t0,
    );

    let s_init = session.summary_at(t0 + chrono::Duration::seconds(5));
    assert_eq!(
        s_init.agent_state, "working",
        "running agy subagent must stay working after 5s silence"
    );
    let initial_last_line = s_init.last_line.clone().unwrap_or_default();
    assert!(
        initial_last_line.starts_with("● Agent(self: Admin Web"),
        "last_line should reflect active Agent(...) row instead of footer chrome, got: {initial_last_line:?}"
    );

    // Simulate >5 minutes (315s) of periodic mid-line `... · XmYY` ticks and occasional footer repaints.
    let mut cursor = t0;
    for step in 1..=21 {
        let gap_secs = 15; // 15s >> WORKING_SETTLE_MS (3.5s); total 315s >> ACTIVE_WORKING_STALL_TIMEOUT_MS (120s)
        let before = session.summary_at(cursor + chrono::Duration::seconds(gap_secs - 1));
        assert_eq!(
            before.agent_state, "working",
            "must stay working before tick #{step} (elapsed {}s)",
            step * gap_secs - 1
        );
        assert_eq!(
            before.last_line.as_deref(),
            Some(initial_last_line.as_str()),
            "last_line must remain intact before tick #{step}"
        );

        cursor += chrono::Duration::seconds(gap_secs);
        let mins = (step * gap_secs) / 60;
        let secs = (step * gap_secs) % 60;
        let chunk = match step % 4 {
            0 => format!("\x1b[28;168H... · {mins}m{secs:02}\x1b[30;3H"),
            1 => format!("\x1b[28;168H… · {mins}m{secs:02}s\x1b[30;3H"),
            2 => format!("\x1b[2A\r\x1b[167C... {mins}m{secs:02}\x1b[2B"),
            _ => "\x1b[30;1H\x1b[2K? for shortcuts   Gemini 4 Neon · high · 1 subagent · /agents"
                .to_owned(),
        };
        session.record_output_at(chunk.into_bytes(), cursor);

        let after = session.summary_at(cursor + chrono::Duration::seconds(4));
        assert_eq!(
            after.agent_state, "working",
            "must stay working after tick #{step}"
        );
        assert_eq!(
            after.last_line.as_deref(),
            Some(initial_last_line.as_str()),
            "tick #{step} must never overwrite last_line with timer fragment or footer chrome"
        );
    }

    // Subagent finishes: `● Agent(...)` is cleared, footer drops `1 subagent · /agents`,
    // and parent prints final summary.
    let t_finish = cursor + chrono::Duration::seconds(5);
    session.record_output_at(
        concat!(
            "\x1b[28;1H\x1b[2KAll 6 feature pages are implemented with theme-aware charts.\r\n",
            "\x1b[29;1H\x1b[2K> Type your message...\r\n",
            "\x1b[30;1H\x1b[2K? for shortcuts   Gemini 4 Neon · high"
        )
        .as_bytes()
        .to_vec(),
        t_finish,
    );
    assert_eq!(
        session
            .summary_at(t_finish + chrono::Duration::seconds(1))
            .agent_state,
        "working"
    );
    let done_sum = session.summary_at(t_finish + chrono::Duration::milliseconds(3600));
    assert_eq!(
        done_sum.agent_state, "done",
        "must transition cleanly to done after subagent finishes and parent prints summary"
    );
    assert_eq!(
        done_sum.last_line.as_deref(),
        Some("All 6 feature pages are implemented with theme-aware charts."),
        "Toast last_line must show substantive summary, not footer chrome"
    );

    // Subsequent footer-only repaint or bare ellipsis must not pollute last_line.
    let t_footer = t_finish + chrono::Duration::seconds(6);
    session.record_output_at(
        "\x1b[30;1H\x1b[2K? for shortcuts   Gemini 4 Neon · high"
            .as_bytes()
            .to_vec(),
        t_footer,
    );
    session.record_output_at(b"\r\n...\r\n".to_vec(), t_footer + chrono::Duration::seconds(1));
    assert_eq!(
        session
            .summary_at(t_footer + chrono::Duration::seconds(5))
            .last_line
            .as_deref(),
        Some("All 6 feature pages are implemented with theme-aware charts."),
        "footer/ellipsis redraw must not overwrite substantive last_line"
    );

    // After acknowledge(), stray `... · 5m11` mid-line ticks must stay `idle` and NEVER fire false `done`!
    session.acknowledge();
    let mut t_idle = t_footer + chrono::Duration::seconds(6);
    assert_eq!(session.summary_at(t_idle).agent_state, "idle");
    for i in 0..10 {
        t_idle += chrono::Duration::seconds(1);
        session.record_output_at(
            format!("\x1b[28;168H... · 5m{:02}\x1b[30;3H", 11 + i).into_bytes(),
            t_idle,
        );
        let sum = session.summary_at(t_idle + chrono::Duration::milliseconds(300));
        assert_eq!(
            sum.agent_state, "idle",
            "idle session must stay idle on stray ellipsis timer tick #{i}"
        );
        assert_eq!(
            sum.last_line.as_deref(),
            Some("All 6 feature pages are implemented with theme-aware charts."),
            "stray ellipsis timer tick #{i} must not overwrite last_line"
        );
    }
    assert_eq!(
        session
            .summary_at(t_idle + chrono::Duration::milliseconds(3600))
            .agent_state,
        "idle",
        "stray ellipsis timer ticks after acknowledge() must never re-trigger done"
    );

    // 3) Scrollback `● Spawned 1 subagent (ctrl+o to expand)` alone (after footer drops count)
    //    must NOT pin `working`!
    let s_spawn_only = spawn_agy();
    s_spawn_only.record_output_at(
        concat!(
            "● Spawned 1 subagent (ctrl+o to expand)\r\n",
            "> Type your message...\r\n",
            "? for shortcuts   Gemini 4 Neon · high"
        )
        .as_bytes()
        .to_vec(),
        t0,
    );
    assert_eq!(
        s_spawn_only
            .summary_at(t0 + chrono::Duration::milliseconds(3600))
            .agent_state,
        "done",
        "scrollback Spawned 1 subagent banner without active footer/Agent row must settle to done"
    );

    // 4) Blocked prompts followed by TUI footer (single-chunk AND split-chunk) or containing ` · `
    //    must remain `blocked`!
    let s_blocked_footer = spawn_agy();
    s_blocked_footer.record_output_at(
        b"Allow running bash? [y/N]\r\n? for shortcuts   Gemini 4 Neon \xc2\xb7 high".to_vec(),
        t0,
    );
    let bf_sum = s_blocked_footer.summary_at(t0 + chrono::Duration::milliseconds(450));
    assert_eq!(bf_sum.agent_state, "blocked");
    assert_eq!(bf_sum.last_line.as_deref(), Some("Allow running bash? [y/N]"));

    let s_blocked_split = spawn_agy();
    s_blocked_split.record_output_at(b"Allow running bash? [y/N]".to_vec(), t0);
    s_blocked_split.record_output_at(
        "\x1b[30;1H\x1b[2K? for shortcuts   Gemini 4 Neon · high"
            .as_bytes()
            .to_vec(),
        t0 + chrono::Duration::milliseconds(100),
    );
    let bs_sum = s_blocked_split.summary_at(t0 + chrono::Duration::milliseconds(600));
    assert_eq!(
        bs_sum.agent_state, "blocked",
        "split-chunk footer redraw with no user input must not clear blocked state"
    );
    assert_eq!(bs_sum.last_line.as_deref(), Some("Allow running bash? [y/N]"));

    let s_blocked_dot = spawn_agy();
    s_blocked_dot.record_output_at(b"Enter to confirm \xc2\xb7 Esc to cancel".to_vec(), t0);
    let bd_sum = s_blocked_dot.summary_at(t0 + chrono::Duration::milliseconds(450));
    assert_eq!(bd_sum.agent_state, "blocked");
    assert_eq!(
        bd_sum.last_line.as_deref(),
        Some("Enter to confirm · Esc to cancel")
    );

    // 5) Completed `● Agent(...) finished · 5m0s` must stop active-working scan (not treated as chrome).
    let s_agent_done = spawn_agy();
    s_agent_done.record_output_at(
        "Generating · 0m12s\r\n● Agent(self: Audit) finished · 5m0s\r\n"
            .as_bytes()
            .to_vec(),
        t0,
    );
    assert_eq!(
        s_agent_done
            .summary_at(t0 + chrono::Duration::milliseconds(3600))
            .agent_state,
        "done",
        "completed Agent row with middle dot must not be skipped as chrome"
    );

    // 6) Substantive shell paths, git diff --stat pipes, and prose mentioning `tokens`
    //    must update last_line rather than being dropped as TUI chrome.
    let s_substantive = spawn_agy();
    s_substantive.record_output_at(b"Initial line\r\n".to_vec(), t0);
    for expected in [
        "/Users/creek/proj",
        "session.rs | 10 +-",
        "- Updated OAuth refresh tokens",
    ] {
        s_substantive.record_output_at(
            format!("\r\n{expected}\r\n> ").into_bytes(),
            t0 + chrono::Duration::seconds(1),
        );
        assert_eq!(
            s_substantive
                .summary_at(t0 + chrono::Duration::seconds(2))
                .last_line
                .as_deref(),
            Some(expected),
            "substantive output must update last_line: {expected:?}"
        );
    }

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

