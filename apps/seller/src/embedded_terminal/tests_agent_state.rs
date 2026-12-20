use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;

use chrono::Utc;

use super::ansi::PtyOutputTracker;
use super::state_detect::{
    is_active_subagent_line, is_active_working_line_for_tool, is_preview_chrome_line,
    is_preview_chrome_line_for_tool, is_terminal_protocol_report, LAST_LINE_MAX_CHARS,
    ROLLING_TAIL_MAX_CHARS,
};
use super::tests_core::{base_spec, temp_dir};
use super::tool_indicators::{
    is_active_background_line_for_tool, is_live_background_footer_for_tool,
};
use super::vt_screen::VtScreen;
use super::*;

/// Spawn a live PTY session with `ECHO` and `ECHOCTL` disabled (`stty -echo`, `stty -echoctl`),
/// wait until the readiness marker has been processed through both `vt_screen` and `meta`, and
/// reset `vt_screen` + `meta` to a clean idle state.
///
/// Use this for any test that mixes `write_input(...)` with deterministic `record_output_at(...)`
/// assertions so the macOS/POSIX PTY line discipline never echoes input/control bytes (such as
/// `^[` for Esc) asynchronously back to the PTY reader thread mid-assertion.
fn spawn_silent_session(
    mgr: &EmbeddedTerminalManager,
    dir: &Path,
    tool_kind: TerminalToolKind,
    cols: u16,
    rows: u16,
) -> Arc<TerminalSession> {
    let mut spec = base_spec(dir, tool_kind);
    spec.cols = cols;
    spec.rows = rows;
    let resolved = ResolvedPtyCommand {
        program: "/bin/sh".into(),
        args: vec![
            "-c".into(),
            "stty -echo 2>/dev/null; stty -echoctl 2>/dev/null; printf '__READY__'; exec sleep 60"
                .into(),
        ],
        cwd: dir.to_path_buf(),
        env_set: BTreeMap::new(),
        env_remove: vec![],
    };
    let created = mgr.create_session_with_command(spec, resolved).unwrap();
    let sess = mgr.get_session(&created.id).unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while sess.summary_at(Utc::now()).last_line.as_deref() != Some("__READY__") {
        assert!(
            std::time::Instant::now() < deadline,
            "timed out waiting for PTY stty -echo readiness marker"
        );
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    {
        let mut vt = sess.vt_screen.lock().unwrap_or_else(|e| e.into_inner());
        *vt = VtScreen::new(sess.cols(), sess.rows());
    }
    {
        let now = Utc::now();
        let mut meta = sess.meta.lock().unwrap_or_else(|e| e.into_inner());
        meta.last_output_at = now;
        meta.last_input_at = now;
        meta.input_after_last_output = false;
        meta.last_line = None;
        meta.prev_screen_lines.clear();
        meta.pending_sync_visible_bytes = 0;
        meta.pending_sync_had_erase = false;
        meta.pending_sync_timer_tick = false;
        meta.pending_sync_chunk_lines.clear();
        meta.acknowledged = true;
        meta.attention_bell = false;
        meta.has_worked_since_ack = false;
        meta.command_armed = false;
        meta.visible_bytes_since_input = 0;
        meta.active_working_indicator = false;
        meta.last_working_indicator_at = None;
        meta.active_background_task_indicator = false;
        meta.last_background_task_indicator_at = None;
        meta.unread_since = None;
    }
    sess.reset_flood_scan_throttle();
    sess
}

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
    let session = spawn_silent_session(&mgr, &dir, TerminalToolKind::Shell, 80, 24);
    assert_eq!(session.summary_at(Utc::now()).agent_state, "idle");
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
        let mut spec = base_spec(&dir, TerminalToolKind::Agy);
    spec.cols = 120;
    spec.rows = 36;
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
        Some("Running command..."),
        "last_line should skip TUI footer chrome and cancel hint to show real status"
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
    let mut spec = base_spec(&dir, TerminalToolKind::Agy);
    spec.cols = 120;
    spec.rows = 36;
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
        let mut spec = base_spec(&dir, kind);
        spec.cols = 120;
        spec.rows = 36;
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
    session.record_output_at(b"\x1b[31;1H\x1b[2KDone! All checks passed.\r\n> ".to_vec(), t_done);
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
    let shell = spawn_silent_session(&mgr, &dir, TerminalToolKind::Shell, 120, 36);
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
    let shell2 = spawn_silent_session(&mgr, &dir, TerminalToolKind::Shell, 120, 36);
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
    //    Use a silent PTY (`stty -echo -echoctl`) so `write_input(b"\x1b")` never echoes
    //    `^[` asynchronously back to the PTY reader thread mid-assertion.
    let modal = spawn_silent_session(&mgr, &dir, TerminalToolKind::Agy, 120, 36);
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
fn agy_wide_subagent_rows_midline_timer_patches_and_live_agents_footer_state_detection() {
    // 1) Unit checks for wide >120-char `● Agent(...)` rows and `· N subagent(s) · /agents` footer.
    let wide_agent_row = "● Agent(self: Track 1 Server-Side alacritty_terminal VT Screen Engine & Snapshot Serializer) · Gemini 4 Neon (High) · Running cargo test --workspace · 5m0s";
    assert!(wide_agent_row.chars().count() > 120);
    assert!(
        is_active_working_line(wide_agent_row),
        "wide >120-char agy Agent(...) row must match as active working"
    );
    for active in [
        "● Agent(research: Codebase Explorer) ... · 5m11s",
        "· 1 subagent · /agents",
        "· 2 subagents · /agents",
        "? for shortcuts · Gemini 4 Neon · high · 1 subagent · /agents",
        "Gemini 4 Neon · high · 3 subagents · /agents",
    ] {
        assert!(
            is_active_working_line(active),
            "expected active working match for: {active:?}"
        );
    }
    for inactive in [
        "· 0 subagents · /agents",
        "? for shortcuts · Gemini 4 Neon · high · 0 subagents · /agents",
        "● Spawned 1 subagent (ctrl+o to expand)",
        "● Spawned 2 subagents (ctrl+o to expand)",
        "● Agent(self: Track 1 Server-Side VT) · completed in 5m12s",
        "● Agent(self: Track 1 Server-Side VT) · finished",
        "● Agent(self: Track 1 Server-Side VT) · failed",
        "? for shortcuts · Gemini 4 Neon · high · /agents",
    ] {
        assert!(
            !is_active_working_line(inactive),
            "must NOT match inactive/zero/spawned line as active working: {inactive:?}"
        );
    }

    // 2) Full VT screen-row simulation of a >5-minute agy subagent run with mid-line
    //    `... · 5m11` differential patches!
    let dir = temp_dir("agy_vt_subagent_5min");
    let mgr = EmbeddedTerminalManager::new();
    let mut spec = base_spec(&dir, TerminalToolKind::Agy);
    spec.cols = 160;
    spec.rows = 40;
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

    let t0 = Utc::now();
    // Row 34: wide >120-char active subagent status line ending in `... · 5m10s`
    // Row 36: border
    // Row 37: bare input prompt `> `
    // Row 38: border
    // Row 39: live footer `? for shortcuts · Gemini 4 Neon · high · 1 subagent · /agents`
    let prefix = "● Agent(self: Track 1 Server-Side alacritty_terminal VT Screen Engine) · Gemini 4 Neon (High) · Running cargo test ";
    let initial_row = format!("{prefix}... · 5m10s");
    assert!(initial_row.chars().count() > 120);
    let patch_col = prefix.chars().count() + 1; // 1-indexed column of `... · 5m10s`
    let initial_frame = format!(
        "\x1b[34;1H\x1b[2K{initial_row}\
         \x1b[36;1H────────────────────────────────────────────────────────────\
         \x1b[37;1H> \
         \x1b[38;1H────────────────────────────────────────────────────────────\
         \x1b[39;1H? for shortcuts · Gemini 4 Neon · high · 1 subagent · /agents"
    );
    session.record_output_at(initial_frame.into_bytes(), t0);

    let s_init = session.summary_at(t0 + chrono::Duration::milliseconds(200));
    assert_eq!(s_init.agent_state, "working");
    let initial_last_line = s_init.last_line.clone().unwrap();
    assert!(
        initial_last_line.starts_with("● Agent(self: Track 1"),
        "last_line must skip TUI footer chrome and show real agent row, got: {initial_last_line:?}"
    );

    // Send 30+ mid-line differential timer patches (including `... · 5m11` through `6m02`,
    // matching real Ink mid-line patches where the trailing `s` is untouched!).
    let mut cursor = t0;
    let patches = [
        ("5m11", 1000i64),
        ("5m12", 1000),
        ("5m17", 5000), // > WORKING_SETTLE_MS gap!
        ("5m18", 1000),
        ("5m25", 4500),
        ("5m59", 2000),
        ("6m00", 1000),
        ("6m01", 1000),
        ("6m06", 5000),
    ];
    for (timer_head, gap_ms) in patches {
        let before = session.summary_at(cursor + chrono::Duration::milliseconds(gap_ms - 50));
        assert_eq!(
            before.agent_state, "working",
            "must stay working across gap before patch {timer_head}"
        );
        assert_eq!(
            before.last_line.as_deref(),
            Some(initial_last_line.as_str()),
            "last_line must remain intact before patch {timer_head}"
        );

        cursor += chrono::Duration::milliseconds(gap_ms);
        // Mid-line patch overwriting `... · 5m10` (leaving existing `s` in place on the VT grid!).
        let patch = format!("\x1b[34;{patch_col}H... · {timer_head}");
        session.record_output_at(patch.into_bytes(), cursor);

        let after = session.summary_at(cursor + chrono::Duration::milliseconds(300));
        assert_eq!(
            after.agent_state, "working",
            "mid-line patch `... · {timer_head}` must stay working"
        );
        assert_eq!(
            after.last_line.as_deref(),
            Some(initial_last_line.as_str()),
            "mid-line patch `... · {timer_head}` must NEVER overwrite last_line"
        );
    }

    // Even 5s after the last patch, screen still shows active subagent -> stays working!
    assert_eq!(
        session
            .summary_at(cursor + chrono::Duration::seconds(5))
            .agent_state,
        "working"
    );

    // Subagent finishes: screen updates with completed summary, final answer, and idle footer
    // (no active subagents, plus bare ellipsis fragment & footer chrome below).
    let t_finish = cursor + chrono::Duration::seconds(6);
    let finish_frame = concat!(
        "\x1b[34;1H\x1b[2K● Agent(self: Track 1 Server-Side VT) · completed in 6m07s",
        "\x1b[35;1H\x1b[2KAll 42 tests passed! Ready for review.",
        "\x1b[37;1H\x1b[2K> ",
        "\x1b[39;1H\x1b[2K? for shortcuts · Gemini 4 Neon · high · 0 subagents · /agents"
    );
    session.record_output_at(finish_frame.as_bytes().to_vec(), t_finish);
    assert_eq!(
        session
            .summary_at(t_finish + chrono::Duration::seconds(1))
            .agent_state,
        "working"
    );
    let settled = session.summary_at(t_finish + chrono::Duration::milliseconds(3700));
    assert_eq!(
        settled.agent_state, "done",
        "completed subagent with 0 subagents footer must transition cleanly to done"
    );
    assert_eq!(
        settled.last_line.as_deref(),
        Some("All 42 tests passed! Ready for review."),
        "Toast summary last_line must skip footer chrome and bare prompt"
    );

    // Historical `● Spawned 1 subagent (ctrl+o to expand)` must NOT falsely pin working!
    let s_spawned = mgr
        .create_session_with_command(
            {
                let mut sp = base_spec(&dir, TerminalToolKind::Agy);
                sp.cols = 120;
                sp.rows = 36;
                sp
            },
            ResolvedPtyCommand {
                program: "/bin/cat".into(),
                args: vec![],
                cwd: dir.clone(),
                env_set: BTreeMap::new(),
                env_remove: vec![],
            },
        )
        .unwrap();
    let sess_spawned = mgr.get_session(&s_spawned.id).unwrap();
    let t_sp = Utc::now();
    sess_spawned.record_output_at(
        "● Spawned 1 subagent (ctrl+o to expand)\r\nSummary written.\r\n> \r\n? for shortcuts · Gemini 4 Neon · high · /agents"
            .as_bytes()
            .to_vec(),
        t_sp,
    );
    let sp_done = sess_spawned.summary_at(t_sp + chrono::Duration::milliseconds(3700));
    assert_eq!(sp_done.agent_state, "done");
    assert_eq!(sp_done.last_line.as_deref(), Some("Summary written."));

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn split_sync_2026_frames_kitty_query_reply_and_multiline_blocked_prompts_behave_cleanly() {
    let dir = temp_dir("sync2026");
    let mgr = EmbeddedTerminalManager::new();

    // 1) Kitty keyboard query reply `\x1b[?0u` is recognized as a protocol report.
    assert!(super::state_detect::is_terminal_protocol_report(b"\x1b[?0u"));
    assert!(super::state_detect::is_terminal_protocol_report(b"\x1b[?15u"));
    assert!(!super::state_detect::is_terminal_protocol_report(b"hello"));

    // 2) Split `?2026h ... ?2026l` synchronized update across two PTY chunks must NOT be
    //    misclassified as control-only when the closing `?2026l` chunk has 0 visible bytes.
    //    Use a silent PTY so the Kitty protocol reply `write_input(b"\x1b[?0u")` below never
    //    echoes `^[[?0u` asynchronously back through the PTY reader thread.
    let session = spawn_silent_session(&mgr, &dir, TerminalToolKind::Claude, 100, 30);
    let t0 = Utc::now();
    session.record_output_at(
        b"\x1b[?2026h\x1b[2J\x1b[HFinished refactoring the Metal glyph atlas.\r\n".to_vec(),
        t0,
    );
    session.record_output_at(b"\x1b[?2026l".to_vec(), t0 + chrono::Duration::milliseconds(20));

    let working = session.summary_at(t0 + chrono::Duration::milliseconds(200));
    assert_eq!(
        working.agent_state, "working",
        "split ?2026h/?2026l frame must record substantive output as working"
    );
    let done = session.summary_at(t0 + chrono::Duration::milliseconds(3700));
    assert_eq!(
        done.agent_state, "done",
        "split ?2026h/?2026l frame must transition cleanly to done"
    );
    assert_eq!(
        done.last_line.as_deref(),
        Some("Finished refactoring the Metal glyph atlas.")
    );

    // Kitty `\x1b[?0u` protocol reply must NOT acknowledge or clear `done`!
    session.write_input(b"\x1b[?0u").unwrap();
    let after_kitty = session.summary_at(t0 + chrono::Duration::milliseconds(3800));
    assert_eq!(
        after_kitty.agent_state, "done",
        "Kitty ? u protocol reply must not clear done state"
    );

    // 3) Multi-line approval dialog with trailing option rows must still classify as `blocked`.
    let t_blk = t0 + chrono::Duration::seconds(5);
    session.record_output_at(
        "\x1b[2J\x1b[HDo you want to run `rm -rf build`? [y/N]\r\n❯ 1. Yes\r\n  2. No\r\n"
            .as_bytes()
            .to_vec(),
        t_blk,
    );
    let blk = session.summary_at(t_blk + chrono::Duration::milliseconds(500));
    assert_eq!(
        blk.agent_state, "blocked",
        "multi-line approval prompt followed by option rows must classify as blocked"
    );

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn agy_ellipsis_timer_fragments_truncated_footer_and_preview_chrome_edge_cases() {
    // 1) Truncated narrow viewport footer (`1 subagent · /ag…`) & ellipsis midline timer fragments.
    assert!(is_active_working_line("1 subagent · /ag…"));
    assert!(is_active_working_line("2 subagents · /agent…"));
    assert!(!is_active_working_line("0 subagents · /ag…"));
    for frag in [
        "... · 5m11",
        "… · 5m11s",
        "... · 1m04",
        "... 5m11",
        "… 5m11",
        ".. · 5m11",
        ". · 5m11",
        "... · 1m 04s",
        "... · 1h02m03s",
        "...",
        "…",
    ] {
        assert!(
            is_midline_differential_timer_fragment(frag),
            "expected ellipsis midline timer fragment match for {frag:?}"
        );
    }
    for non_frag in ["... done", "... failed", "../foo", "..3", "100KB"] {
        assert!(
            !is_midline_differential_timer_fragment(non_frag),
            "must NOT treat {non_frag:?} as midline timer fragment"
        );
    }

    let dir = temp_dir("agy_f15d092_edges");
    let mgr = EmbeddedTerminalManager::new();
    let spawn_agy = || {
        let mut spec = base_spec(&dir, TerminalToolKind::Agy);
        spec.cols = 180;
        spec.rows = 36;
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
        mgr.get_session(&created.id).unwrap()
    };

    let t0 = Utc::now();

    // 2) Stray `... · 5m11` after acknowledge() on an idle session must stay idle & keep last_line.
    let s_idle = spawn_agy();
    s_idle.record_output_at(
        b"All 6 feature pages are implemented with theme-aware charts.\r\n> ".to_vec(),
        t0,
    );
    s_idle.acknowledge();
    let mut t_idle = t0 + chrono::Duration::seconds(5);
    assert_eq!(s_idle.summary_at(t_idle).agent_state, "idle");
    for i in 0..5 {
        t_idle += chrono::Duration::seconds(1);
        s_idle.record_output_at(
            format!("\x1b[28;168H... · 5m{:02}\x1b[30;3H", 11 + i).into_bytes(),
            t_idle,
        );
        let sum = s_idle.summary_at(t_idle + chrono::Duration::milliseconds(300));
        assert_eq!(sum.agent_state, "idle", "stray ellipsis tick #{i} must stay idle");
        assert_eq!(
            sum.last_line.as_deref(),
            Some("All 6 feature pages are implemented with theme-aware charts.")
        );
    }

    // 3) Blocked prompt followed by TUI footer (single-chunk and split-chunk) or containing ` · `.
    let s_blk_footer = spawn_agy();
    s_blk_footer.record_output_at(
        b"Allow running bash? [y/N]\r\n? for shortcuts   Gemini 4 Neon \xc2\xb7 high".to_vec(),
        t0,
    );
    let bf_sum = s_blk_footer.summary_at(t0 + chrono::Duration::milliseconds(450));
    assert_eq!(bf_sum.agent_state, "blocked");
    assert_eq!(bf_sum.last_line.as_deref(), Some("Allow running bash? [y/N]"));

    let s_blk_split = spawn_agy();
    s_blk_split.record_output_at(b"Allow running bash? [y/N]".to_vec(), t0);
    s_blk_split.record_output_at(
        "\x1b[30;1H\x1b[2K? for shortcuts   Gemini 4 Neon · high"
            .as_bytes()
            .to_vec(),
        t0 + chrono::Duration::milliseconds(100),
    );
    let bs_sum = s_blk_split.summary_at(t0 + chrono::Duration::milliseconds(600));
    assert_eq!(bs_sum.agent_state, "blocked");
    assert_eq!(bs_sum.last_line.as_deref(), Some("Allow running bash? [y/N]"));

    let s_blk_dot = spawn_agy();
    s_blk_dot.record_output_at(b"Enter to confirm \xc2\xb7 Esc to cancel".to_vec(), t0);
    let bd_sum = s_blk_dot.summary_at(t0 + chrono::Duration::milliseconds(450));
    assert_eq!(bd_sum.agent_state, "blocked");
    assert_eq!(bd_sum.last_line.as_deref(), Some("Enter to confirm · Esc to cancel"));

    // 4) Completed `● Agent(...) finished · 5m0s` must stop active-working scan (not skipped as chrome).
    let s_agent_done = spawn_agy();
    s_agent_done.record_output_at(
        "Generating · 0m12s\r\n● Agent(self: Audit) finished · 5m0s\r\n"
            .as_bytes()
            .to_vec(),
        t0,
    );
    assert_eq!(
        s_agent_done
            .summary_at(t0 + chrono::Duration::milliseconds(3700))
            .agent_state,
        "done",
        "completed Agent row with middle dot must not be skipped as chrome"
    );

    // 5) Substantive shell paths, git diff --stat pipes, and prose mentioning `tokens`
    //    must update last_line rather than being dropped as TUI chrome.
    let s_sub = spawn_agy();
    s_sub.record_output_at(b"Initial line\r\n".to_vec(), t0);
    for (idx, expected) in [
        "/Users/creek/proj",
        "session.rs | 10 +-",
        "- Updated OAuth refresh tokens",
    ]
    .into_iter()
    .enumerate()
    {
        let ts = t0 + chrono::Duration::seconds((idx as i64) + 1);
        s_sub.record_output_at(format!("\r\n{expected}\r\n> ").into_bytes(), ts);
        assert_eq!(
            s_sub
                .summary_at(ts + chrono::Duration::milliseconds(400))
                .last_line
                .as_deref(),
            Some(expected),
            "substantive output must update last_line: {expected:?}"
        );
    }

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn is_differential_timer_tick_line_fast_path_rejects_non_digit_flood_and_keeps_spinners() {
    // Non-digit flood lines (e.g. `yes`) must fast-reject cleanly.
    for non_digit in ["y", "yes", "hello world", "abc def", "ok", "··", "()"] {
        assert!(
            !is_differential_timer_tick_line(non_digit),
            "non-digit line must be rejected: {non_digit:?}"
        );
    }

    // Standalone spinners (no digits) AND spaced/compound timers MUST still match.
    for tick in [
        "⠋",
        "⠙",
        "◐",
        "✳",
        "4s",
        "1m04s",
        "1m 04s",
        "1h 02m 03s",
        "00:12",
        "⠋ 4s",
    ] {
        assert!(
            is_differential_timer_tick_line(tick),
            "timer/spinner tick must still match: {tick:?}"
        );
    }
}

#[test]
fn pty_output_tracker_bounds_chunk_lines_under_yes_flood() {
    use super::ansi::PtyOutputTracker;

    let mut tracker = PtyOutputTracker::default();
    let flood = "y\n".repeat(2048);
    assert_eq!(flood.len(), 4096);
    let outcome = tracker.feed(flood.as_bytes());
    assert!(
        outcome.chunk_lines.len() <= 128,
        "4KB yes flood must keep chunk_lines bounded (got {})",
        outcome.chunk_lines.len()
    );
    assert!(
        outcome.chunk_lines.len() >= 64,
        "chunk_lines must retain recent tail lines (got {})",
        outcome.chunk_lines.len()
    );
    assert_eq!(outcome.last_line.as_deref(), Some("y"));
    assert!(!outcome.has_differential_timer_tick);

    // Verify tail order is preserved when lines are distinct (e.g. 300 numbered lines).
    let mut tracker2 = PtyOutputTracker::default();
    let mut numbered = String::new();
    for i in 0..300 {
        numbered.push_str(&format!("line-{i}\n"));
    }
    let out2 = tracker2.feed(numbered.as_bytes());
    assert!(out2.chunk_lines.len() <= 128);
    assert_eq!(out2.chunk_lines.last().map(String::as_str), Some("line-299"));
}

#[test]
fn sustained_output_flood_throttles_full_screen_scans_and_resumes_on_input_bell_or_interval() {
    let dir = temp_dir("flood_scan_throttle");
    let mgr = EmbeddedTerminalManager::new();
    let session = spawn_silent_session(&mgr, &dir, TerminalToolKind::Shell, 80, 24);

    // Arm a shell command (`yes\r`) so the session enters `working` on output.
    session.write_input(b"yes\r").unwrap();
    let baseline_scans = session.full_screen_scan_count();
    let t0 = Utc::now() + chrono::Duration::milliseconds(50);

    // Feed 50 rapid 4KB flood chunks 1ms apart (50ms total < 100ms throttle window).
    let flood_chunk = "y\n".repeat(2048).into_bytes();
    for i in 0..50i64 {
        session.record_output_at(flood_chunk.clone(), t0 + chrono::Duration::milliseconds(i));
    }

    let scans_during_burst = session.full_screen_scan_count() - baseline_scans;
    assert_eq!(
        scans_during_burst, 4,
        "only the 4-chunk burst grace window should run full-screen scans during a 50ms flood (got {scans_during_burst})"
    );
    assert_eq!(
        session
            .summary_at(t0 + chrono::Duration::milliseconds(60))
            .agent_state,
        "working",
        "flood-throttled session must remain working"
    );

    // After >= 100ms elapses, the next flood chunk performs 1 periodic full-screen scan,
    // and subsequent rapid chunks within the new 100ms window stay throttled!
    let t_periodic = t0 + chrono::Duration::milliseconds(160);
    session.record_output_at(flood_chunk.clone(), t_periodic);
    assert_eq!(session.full_screen_scan_count() - baseline_scans, 5);
    for i in 1..=10i64 {
        session.record_output_at(
            flood_chunk.clone(),
            t_periodic + chrono::Duration::milliseconds(i),
        );
    }
    assert_eq!(
        session.full_screen_scan_count() - baseline_scans,
        5,
        "sustained flood after periodic scan must stay throttled to once per 100ms"
    );

    // Attention bell MUST bypass flood throttling immediately and detect blocked prompt.
    let t_bell = t_periodic + chrono::Duration::milliseconds(15);
    session.record_output_at(b"Allow running bash command? [y/N]\x07".to_vec(), t_bell);
    assert_eq!(session.full_screen_scan_count() - baseline_scans, 6);
    assert_eq!(
        session
            .summary_at(t_bell + chrono::Duration::milliseconds(10))
            .agent_state,
        "blocked"
    );

    // User input (`Ctrl+C`) immediately resets flood throttle so the very next chunk scans.
    session.write_input(b"\x03").unwrap();
    let t_after_ctrlc = Utc::now() + chrono::Duration::milliseconds(5);
    session.record_output_at(b"^C\r\ncreek@mac % ".to_vec(), t_after_ctrlc);
    assert_eq!(session.full_screen_scan_count() - baseline_scans, 7);

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn silent_background_subagent_stays_working_past_2min_caps_at_30min_and_handles_narrow_footers() {
    // 1) Unit checks for `is_active_subagent_line`, consistency with `is_active_working_line`,
    //    and `is_preview_chrome_line` on narrow-truncated footers.
    for live_footer in [
        "? for shortcuts · Gemini 4 Neon · high · 1 subagent · /agents",
        "? for shortcuts · 1 subagent",
        "? for shortcuts   1 subagent",
        "Gemini 4 Neon · high · 1 subagent",
        "Gemini 4 Neon · high · 2 subagents",
        "· 2 subagents",
        "• 1 subagent",
        "| 1 subagent",
        "1 subagent · /ag…",
        "1 subagent · /ag",
        "1 subagent · /",
    ] {
        assert!(
            is_active_subagent_line(live_footer),
            "expected active subagent match for footer: {live_footer:?}"
        );
        assert!(
            is_active_working_line(live_footer),
            "every active subagent footer must also match is_active_working_line: {live_footer:?}"
        );
        assert!(
            is_preview_chrome_line(live_footer),
            "live subagent footer must be treated as preview chrome: {live_footer:?}"
        );
    }

    for live_status in [
        "● Agent(self: Build Verification) ... · 5m0s",
        "● Agent(research: Codebase Audit) running...",
        "1 subagent running",
        "2 subagents working",
        "Waiting for subagent",
    ] {
        assert!(
            is_active_subagent_line(live_status),
            "expected active subagent match for status: {live_status:?}"
        );
        assert!(
            is_active_working_line(live_status),
            "every active subagent status must also match is_active_working_line: {live_status:?}"
        );
        assert!(
            !is_preview_chrome_line(live_status),
            "non-footer active subagent status must remain visible in preview: {live_status:?}"
        );
    }

    // Ordinary spinners are active working lines, NOT active subagent lines.
    for non_subagent_working in [
        "Generating · 1m10s",
        "Running command...",
        "esc to cancel",
        "⠋ Thinking...",
    ] {
        assert!(is_active_working_line(non_subagent_working));
        assert!(
            !is_active_subagent_line(non_subagent_working),
            "ordinary working spinner must not get 30-min subagent timeout: {non_subagent_working:?}"
        );
    }

    // Strict rejections: 0 subagents, done/spawned words, transcript lines, and ordinary prose.
    for rejected in [
        "0 subagents",
        "? for shortcuts · 0 subagents",
        "Gemini 4 Neon · high · 0 subagents",
        "· 0 subagents",
        "· 0 subagents · /agents",
        "● Spawned 1 subagent (ctrl+o to expand)",
        "● 1 subagent · /agents",
        "1 subagent finished",
        "? for shortcuts · 1 subagent finished",
        "1 subagent completed",
        "1 subagent done",
        "1 subagent stopped",
        "1 subagent failed",
        "we launched 1 subagent",
        "we launched 1 subagent to inspect",
        "We launched 1 subagent to inspect the repo.",
        "Summary · we launched 1 subagent to inspect",
        "1 subagent",
    ] {
        assert!(
            !is_active_subagent_line(rejected),
            "must NOT match rejected line as active subagent: {rejected:?}"
        );
        assert!(
            !is_active_working_line(rejected),
            "must NOT match rejected line as active working: {rejected:?}"
        );
    }

    let dir = temp_dir("silent_bg_subagent");
    let mgr = EmbeddedTerminalManager::new();
    let spawn_agy = |cols: u16| {
        let mut spec = base_spec(&dir, TerminalToolKind::Agy);
        spec.cols = cols;
        spec.rows = 36;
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
        mgr.get_session(&created.id).unwrap()
    };

    let t0 = Utc::now();

    // 2) Main agent replies and goes completely silent while footer shows `1 subagent · /agents`:
    //    must stay `working` at +3m (180s > 120s) and +15m (900s), and cap at 30m (>= 1800s).
    let s_silent = spawn_agy(120);
    s_silent.record_output_at(
        concat!(
            "\x1b[32;1HDispatched background subagent to run integration tests.",
            "\x1b[34;1H> ",
            "\x1b[36;1H? for shortcuts · Gemini 4 Neon · high · 1 subagent · /agents"
        )
        .as_bytes()
        .to_vec(),
        t0,
    );
    let at_3m = s_silent.summary_at(t0 + chrono::Duration::seconds(180));
    assert_eq!(
        at_3m.agent_state, "working",
        "silent background subagent must remain working at +3 min (> 2 min spinner cap)"
    );
    assert_eq!(
        at_3m.last_line.as_deref(),
        Some("Dispatched background subagent to run integration tests.")
    );
    assert_eq!(
        s_silent
            .summary_at(t0 + chrono::Duration::seconds(900))
            .agent_state,
        "working",
        "silent background subagent must remain working at +15 min"
    );
    // Safety cap at 30 minutes (>= 1800s) prevents an orphaned/hung process from sticking forever.
    assert_eq!(
        s_silent
            .summary_at(t0 + chrono::Duration::seconds(1800))
            .agent_state,
        "done",
        "silent background subagent must fall back to done once 30-min safety cap elapses"
    );

    // 3) Narrow-truncated footer without `/agents` keeps `working` past 2 min and hides chrome
    //    from `last_line`, while prose `"we launched 1 subagent"` settles cleanly to `done`.
    let s_narrow = spawn_agy(60);
    s_narrow.record_output_at(
        concat!(
            "\x1b[32;1HRunning narrow-pane subagent build.",
            "\x1b[34;1H> ",
            "\x1b[36;1H? for shortcuts · 1 subagent"
        )
        .as_bytes()
        .to_vec(),
        t0,
    );
    let narrow_3m = s_narrow.summary_at(t0 + chrono::Duration::seconds(180));
    assert_eq!(
        narrow_3m.agent_state, "working",
        "narrow-truncated `? for shortcuts · 1 subagent` footer must keep working past 2 min"
    );
    assert_eq!(
        narrow_3m.last_line.as_deref(),
        Some("Running narrow-pane subagent build."),
        "narrow-truncated live subagent footer must be skipped as preview chrome"
    );

    let s_narrow2 = spawn_agy(60);
    s_narrow2.record_output_at(
        concat!(
            "\x1b[32;1HWaiting on parallel verification tasks.",
            "\x1b[34;1H> ",
            "\x1b[36;1HGemini 4 Neon · high · 2 subagents"
        )
        .as_bytes()
        .to_vec(),
        t0,
    );
    assert_eq!(
        s_narrow2
            .summary_at(t0 + chrono::Duration::seconds(180))
            .agent_state,
        "working",
        "narrow-truncated `Gemini 4 Neon · high · 2 subagents` footer must keep working past 2 min"
    );

    let s_prose = spawn_agy(120);
    s_prose.record_output_at(
        "Earlier we launched 1 subagent to inspect the build.\r\nAll done now.\r\n> \r\n? for shortcuts · Gemini 4 Neon · high"
            .as_bytes()
            .to_vec(),
        t0,
    );
    assert_eq!(
        s_prose
            .summary_at(t0 + chrono::Duration::milliseconds(3700))
            .agent_state,
        "done",
        "normal prose mentioning `1 subagent` must transition cleanly to done after settle"
    );

    // 4) Subagent completes: `agy` removes `1 subagent · /agents` from footer and prints final
    //    output -> `active_subagent_indicator` clears and transitions cleanly to `done` after 3.5s.
    let s_complete = spawn_agy(120);
    s_complete.record_output_at(
        concat!(
            "\x1b[32;1HStarted subagent for full workspace check.",
            "\x1b[34;1H> ",
            "\x1b[36;1H? for shortcuts · Gemini 4 Neon · high · 1 subagent · /agents"
        )
        .as_bytes()
        .to_vec(),
        t0,
    );
    assert_eq!(
        s_complete
            .summary_at(t0 + chrono::Duration::seconds(240))
            .agent_state,
        "working"
    );
    let t_done = t0 + chrono::Duration::seconds(245);
    s_complete.record_output_at(
        concat!(
            "\x1b[33;1HSubagent completed: all 128 tests green.",
            "\x1b[34;1H\x1b[2K> ",
            "\x1b[36;1H\x1b[2K? for shortcuts · Gemini 4 Neon · high"
        )
        .as_bytes()
        .to_vec(),
        t_done,
    );
    assert_eq!(
        s_complete
            .summary_at(t_done + chrono::Duration::seconds(1))
            .agent_state,
        "working"
    );
    let s_complete_done = s_complete.summary_at(t_done + chrono::Duration::milliseconds(3600));
    assert_eq!(
        s_complete_done.agent_state, "done",
        "removing `1 subagent · /agents` and printing final reply must settle to done after 3.5s"
    );
    assert_eq!(
        s_complete_done.last_line.as_deref(),
        Some("Subagent completed: all 128 tests green.")
    );

    // 5) Ordinary spinner (`Generating · 1m10s`) STILL hits the 2-minute (120s) stall timeout.
    let s_spinner = spawn_agy(120);
    s_spinner.record_output_at(b"\x1b[32;1HGenerating \xc2\xb7 1m10s".to_vec(), t0);
    assert_eq!(
        s_spinner
            .summary_at(t0 + chrono::Duration::seconds(115))
            .agent_state,
        "working",
        "ordinary spinner must stay working before 2-min cap"
    );
    assert_eq!(
        s_spinner
            .summary_at(t0 + chrono::Duration::seconds(125))
            .agent_state,
        "done",
        "ordinary spinner must still hit the 2-min (120s) stall timeout"
    );

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn claude_code_background_agents_tasks_shells_stay_working_past_2min_and_clear_cleanly() {
    let tool = TerminalToolKind::Claude;

    for live_footer in [
        "1 background agent · ↓ to manage",
        "2 local agents · ctrl+b",
        "1 background task · ↓ to view",
        "1 background shell · ↓ to view",
        "2 running agents · ctrl+b",
        "1 background task",
        "2 local agents",
        "1 background agent (↓ to manage)",
        "? for shortcuts · 1 background agent",
        "? for shortcuts · 1 subagent",
        "· 2 subagents",
        "2 agents running · ↓ to manage",
    ] {
        let lower = live_footer.to_lowercase();
        assert!(
            is_live_background_footer_for_tool(tool, &lower),
            "expected Claude live background footer match for: {live_footer:?}"
        );
        assert!(
            is_active_background_line_for_tool(tool, live_footer),
            "expected Claude active background match for footer: {live_footer:?}"
        );
        assert!(
            is_active_working_line_for_tool(tool, live_footer),
            "expected Claude active working match for footer: {live_footer:?}"
        );
        assert!(
            is_preview_chrome_line_for_tool(tool, live_footer),
            "Claude live background footer must be treated as preview chrome: {live_footer:?}"
        );
    }

    for live_status in [
        "Running 2 agents…",
        "Running 1 agent...",
        "2 agents running",
        "1 agent active · 2m05s",
        "1 background agent running",
        "2 background tasks running",
        "1 subagent running",
        "2 subagents working",
        "Waiting for 1 agent",
        "Waiting for agents",
    ] {
        assert!(
            is_active_background_line_for_tool(tool, live_status),
            "expected Claude active background status match for: {live_status:?}"
        );
        assert!(
            is_active_working_line_for_tool(tool, live_status),
            "expected Claude active working match for status: {live_status:?}"
        );
        assert!(
            !is_preview_chrome_line_for_tool(tool, live_status),
            "Claude non-footer background status must stay visible in preview: {live_status:?}"
        );
    }

    for rejected in [
        "0 background tasks",
        "0 background agents · ↓ to manage",
        "0 local agents · ctrl+b",
        "0 agents running",
        "1 background agent finished",
        "1 background task completed",
        "2 local agents done",
        "1 background shell exited",
        "● 1 background agent · ↓ to manage",
        "● Spawned 1 background agent",
        "I started 1 background task.",
        "I launched 1 background task to check.",
        "we started 1 background agent",
        "Summary · we started 1 background task",
        "1 subagent",
        "1 background terminal",
    ] {
        assert!(
            !is_active_background_line_for_tool(tool, rejected),
            "Claude must NOT match rejected line as active background: {rejected:?}"
        );
        assert!(
            !is_active_working_line_for_tool(tool, rejected),
            "Claude must NOT match rejected line as active working: {rejected:?}"
        );
    }

    let dir = temp_dir("claude_bg_tasks");
    let mgr = EmbeddedTerminalManager::new();
    let spawn_claude = || {
        let mut spec = base_spec(&dir, TerminalToolKind::Claude);
        spec.cols = 120;
        spec.rows = 36;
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
        mgr.get_session(&created.id).unwrap()
    };

    let t0 = Utc::now();

    // 1) Silent Claude footers stay `working` at +5m (300s > 120s), hide footer chrome in
    //    `last_line`, and cap cleanly at 30m (1800s).
    for (msg, footer) in [
        (
            "Delegated repo audit to background agent.",
            "1 background agent · ↓ to manage",
        ),
        (
            "Running two local agents in parallel.",
            "2 local agents · ctrl+b",
        ),
        (
            "Started test runner in background.",
            "1 background task · ↓ to view",
        ),
    ] {
        let s = spawn_claude();
        let frame = format!("\x1b[32;1H{msg}\x1b[34;1H> \x1b[36;1H{footer}");
        s.record_output_at(frame.into_bytes(), t0);
        let at_5m = s.summary_at(t0 + chrono::Duration::seconds(300));
        assert_eq!(
            at_5m.agent_state, "working",
            "Claude footer {footer:?} must stay working at +5 min"
        );
        assert_eq!(
            at_5m.last_line.as_deref(),
            Some(msg),
            "Claude footer {footer:?} must be skipped as preview chrome"
        );
        assert_eq!(
            s.summary_at(t0 + chrono::Duration::seconds(1800)).agent_state,
            "done",
            "Claude background task must still respect 30-min safety cap"
        );
    }

    // 2) Status line `2 agents running` stays `working` at +5m and remains visible in `last_line`.
    let s_status = spawn_claude();
    s_status.record_output_at(
        b"\x1b[32;1HCoordinating verification.\x1b[34;1H2 agents running\x1b[36;1H? for shortcuts"
            .to_vec(),
        t0,
    );
    let status_5m = s_status.summary_at(t0 + chrono::Duration::seconds(300));
    assert_eq!(status_5m.agent_state, "working");
    assert_eq!(status_5m.last_line.as_deref(), Some("2 agents running"));

    // 3) Footer disappears when background agent completes -> clears cleanly to `done` after 3.5s.
    let s_complete = spawn_claude();
    s_complete.record_output_at(
        concat!(
            "\x1b[32;1HDispatched background agent.",
            "\x1b[34;1H> ",
            "\x1b[36;1H1 background agent · ↓ to manage"
        )
        .as_bytes()
        .to_vec(),
        t0,
    );
    assert_eq!(
        s_complete
            .summary_at(t0 + chrono::Duration::seconds(300))
            .agent_state,
        "working"
    );
    let t_done = t0 + chrono::Duration::seconds(305);
    s_complete.record_output_at(
        concat!(
            "\x1b[33;1HBackground agent finished: all checks passed.",
            "\x1b[34;1H\x1b[2K> ",
            "\x1b[36;1H\x1b[2K? for shortcuts"
        )
        .as_bytes()
        .to_vec(),
        t_done,
    );
    assert_eq!(
        s_complete
            .summary_at(t_done + chrono::Duration::seconds(1))
            .agent_state,
        "working"
    );
    let done_summary = s_complete.summary_at(t_done + chrono::Duration::milliseconds(3600));
    assert_eq!(done_summary.agent_state, "done");
    assert_eq!(
        done_summary.last_line.as_deref(),
        Some("Background agent finished: all checks passed.")
    );

    // 4) Ordinary prose `"I started 1 background task."` must settle cleanly to `done`.
    let s_prose = spawn_claude();
    s_prose.record_output_at(
        b"I started 1 background task.\r\nAll done.\r\n> \r\n? for shortcuts".to_vec(),
        t0,
    );
    assert_eq!(
        s_prose
            .summary_at(t0 + chrono::Duration::milliseconds(3600))
            .agent_state,
        "done"
    );

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn codex_background_agents_and_terminals_stay_working_past_2min_and_clear_cleanly() {
    let tool = TerminalToolKind::Codex;

    for live_footer in [
        "1 background terminal",
        "2 background terminals · ? for shortcuts",
        "1 background agent · ctrl+t",
        "1 background task",
        "? for shortcuts · 2 agents running",
        "gpt-5.4 · high · 2 agents running",
    ] {
        let lower = live_footer.to_lowercase();
        assert!(
            is_live_background_footer_for_tool(tool, &lower),
            "expected Codex live background footer match for: {live_footer:?}"
        );
        assert!(
            is_active_background_line_for_tool(tool, live_footer),
            "expected Codex active background match for footer: {live_footer:?}"
        );
        assert!(
            is_active_working_line_for_tool(tool, live_footer),
            "expected Codex active working match for footer: {live_footer:?}"
        );
        assert!(
            is_preview_chrome_line_for_tool(tool, live_footer),
            "Codex live background footer must be treated as preview chrome: {live_footer:?}"
        );
    }

    for live_status in [
        "2 agents running",
        "1 agent active · 3m10s",
        "1 agent working",
        "1 background terminal running",
        "2 subagents running",
        "Waiting for 1 agent",
        "Waiting for agents",
        "Waiting for subagent",
    ] {
        assert!(
            is_active_background_line_for_tool(tool, live_status),
            "expected Codex active background status match for: {live_status:?}"
        );
        assert!(
            is_active_working_line_for_tool(tool, live_status),
            "expected Codex active working match for status: {live_status:?}"
        );
        assert!(
            !is_preview_chrome_line_for_tool(tool, live_status),
            "Codex non-footer background status must stay visible in preview: {live_status:?}"
        );
    }

    for rejected in [
        "0 agents running",
        "0 background terminals",
        "0 background agents",
        "1 background terminal exited",
        "1 agent finished",
        "2 agents completed",
        "● 1 background terminal",
        "● 2 agents running",
        "There is 1 background terminal.",
        "There is 1 background terminal",
        "Summary · we opened 1 background terminal",
        "2 local agents · ctrl+b",
    ] {
        assert!(
            !is_active_background_line_for_tool(tool, rejected),
            "Codex must NOT match rejected line as active background: {rejected:?}"
        );
        assert!(
            !is_active_working_line_for_tool(tool, rejected),
            "Codex must NOT match rejected line as active working: {rejected:?}"
        );
    }

    let dir = temp_dir("codex_bg_tasks");
    let mgr = EmbeddedTerminalManager::new();
    let spawn_codex = || {
        let mut spec = base_spec(&dir, TerminalToolKind::Codex);
        spec.cols = 120;
        spec.rows = 36;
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
        mgr.get_session(&created.id).unwrap()
    };

    let t0 = Utc::now();

    // 1) Silent `1 background terminal` footer stays `working` at +5m, skips footer chrome, caps at 30m.
    let s_term = spawn_codex();
    s_term.record_output_at(
        concat!(
            "\x1b[32;1HStarted dev server in background terminal.",
            "\x1b[34;1H> ",
            "\x1b[36;1H1 background terminal"
        )
        .as_bytes()
        .to_vec(),
        t0,
    );
    let term_5m = s_term.summary_at(t0 + chrono::Duration::seconds(300));
    assert_eq!(term_5m.agent_state, "working");
    assert_eq!(
        term_5m.last_line.as_deref(),
        Some("Started dev server in background terminal.")
    );
    assert_eq!(
        s_term
            .summary_at(t0 + chrono::Duration::seconds(1800))
            .agent_state,
        "done"
    );

    // 2) Silent status lines (`2 agents running`, `Waiting for 1 agent`, `1 agent active · 3m10s`)
    //    all stay `working` past 2m (+5m).
    for status_line in [
        "2 agents running",
        "Waiting for 1 agent",
        "1 agent active · 3m10s",
    ] {
        let s = spawn_codex();
        let frame = format!("\x1b[32;1H{status_line}\x1b[36;1H? for shortcuts");
        s.record_output_at(frame.into_bytes(), t0);
        let at_5m = s.summary_at(t0 + chrono::Duration::seconds(300));
        assert_eq!(
            at_5m.agent_state, "working",
            "Codex status {status_line:?} must remain working at +5 min"
        );
        assert_eq!(at_5m.last_line.as_deref(), Some(status_line));
    }

    // 3) Clearing the background terminal footer transitions cleanly to `done` after 3.5s.
    let t_done = t0 + chrono::Duration::seconds(305);
    s_term.record_output_at(
        concat!(
            "\x1b[33;1HBackground terminal exited cleanly.",
            "\x1b[34;1H\x1b[2K> ",
            "\x1b[36;1H\x1b[2K? for shortcuts · gpt-5.4 · high"
        )
        .as_bytes()
        .to_vec(),
        t_done,
    );
    let done_summary = s_term.summary_at(t_done + chrono::Duration::milliseconds(3600));
    assert_eq!(done_summary.agent_state, "done");
    assert_eq!(
        done_summary.last_line.as_deref(),
        Some("Background terminal exited cleanly.")
    );

    // 4) Prose `"There is 1 background terminal."` settles cleanly to `done`.
    let s_prose = spawn_codex();
    s_prose.record_output_at(
        b"There is 1 background terminal.\r\n> \r\n? for shortcuts".to_vec(),
        t0,
    );
    assert_eq!(
        s_prose
            .summary_at(t0 + chrono::Duration::milliseconds(3600))
            .agent_state,
        "done"
    );

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn shell_sessions_strictly_ignore_ai_background_task_indicators() {
    let tool = TerminalToolKind::Shell;
    for ai_indicator in [
        "1 background agent · ↓ to manage",
        "2 local agents · ctrl+b",
        "1 background task · ↓ to view",
        "1 subagent · /agents",
        "? for shortcuts · 1 subagent",
        "● Agent(self: Audit) ... · 5m0s",
        "1 background terminal",
        "2 agents running",
        "1 agent active · 3m10s",
        "Waiting for 1 agent",
        "1 subagent running",
    ] {
        assert!(
            !is_live_background_footer_for_tool(tool, &ai_indicator.to_lowercase()),
            "Shell must NEVER treat {ai_indicator:?} as a live background footer"
        );
        assert!(
            !is_active_background_line_for_tool(tool, ai_indicator),
            "Shell must NEVER treat {ai_indicator:?} as an active background indicator"
        );
        assert!(
            !is_active_working_line_for_tool(tool, ai_indicator),
            "Shell must NEVER treat {ai_indicator:?} as an active working line"
        );
    }

    let dir = temp_dir("shell_bg_isolation");
    let mgr = EmbeddedTerminalManager::new();
    let shell = spawn_silent_session(&mgr, &dir, TerminalToolKind::Shell, 120, 36);

    shell.write_input(b"echo \"1 background agent\"\r").unwrap();
    let t0 = Utc::now() + chrono::Duration::milliseconds(5);
    shell.record_output_at(
        b"1 background agent \xc2\xb7 \xe2\x86\x93 to manage\r\n1 subagent \xc2\xb7 /agents\r\n"
            .to_vec(),
        t0,
    );

    // Must NOT stick in `working` for 2m or 30m — settles cleanly to `done` after 3.5s!
    assert_eq!(
        shell
            .summary_at(t0 + chrono::Duration::milliseconds(3600))
            .agent_state,
        "done",
        "Shell outputting AI background indicators must settle to done after 3.5s"
    );

    mgr.shutdown_all();
    let _ = std::fs::remove_dir_all(&dir);
}


