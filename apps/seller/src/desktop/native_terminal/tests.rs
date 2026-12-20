//! Unit tests for the desktop native terminal controller, warm session pool,
//! replay alignment, layout sync DTOs, smart paste classification, and
//! post-resize clear-screen coalescing.

use super::slot::{
    compute_render_delay, plan_pool_reconcile, PoolEntryMeta, SlotInner, RENDER_MIN_INTERVAL,
};
use super::{
    NativeTerminalLayoutSync, NativeTerminalSlotRect, MAX_WARM_NATIVE_SESSIONS,
    RESIZE_HOLD_INITIAL_SETTLE_MS, RESIZE_HOLD_SUBSEQUENT_SETTLE_MS,
};
use channel_node::native_terminal::grid::TerminalGrid;
use channel_node::native_terminal::palette::ThemeKind;
use channel_node::native_terminal::ws_client::WsInbound;
use channel_node::native_terminal::{classify_smart_paste, SmartPasteAction};
use serde_json::json;
use std::collections::HashMap;
use std::time::{Duration, Instant};

fn make_slot_inner(viewport_cols: usize, viewport_rows: usize) -> SlotInner {
    SlotInner {
        slot_id: "slot-0".to_string(),
        grid: TerminalGrid::new(viewport_cols, viewport_rows, ThemeKind::Dark),
        viewport_cols,
        viewport_rows,
        visible: true,
        focused: true,
        replaying: true,
        expects_replay_done: false,
        exit_notice_shown: false,
        font_size: 13.0,
        last_active_seq: 1,
        show_fps_hud: false,
        last_pty_resize_at: None,
        resize_hold_until: None,
        resize_hold_saw_blank: false,
        resize_flush_gen: 0,
        resize_flush_task: None,
        #[cfg(target_os = "macos")]
        view_ptr: 0,
        #[cfg(target_os = "macos")]
        ctx_ptr: 0,
    }
}

fn make_slot_rect(slot_id: &str, session_id: &str, focused: bool) -> NativeTerminalSlotRect {
    NativeTerminalSlotRect {
        slot_id: slot_id.to_string(),
        session_id: session_id.to_string(),
        x: 0.0,
        y: 0.0,
        width: 800.0,
        height: 600.0,
        focused,
        visible: true,
    }
}

fn grid_visible_row_text(grid: &TerminalGrid, row_idx: usize) -> String {
    let frame = grid.build_render_frame();
    let cols = frame.cols as usize;
    let start = row_idx * cols;
    let end = (start + cols).min(frame.cells.len());
    let mut out = String::new();
    for cell in &frame.cells[start..end] {
        if let Some(ch) = char::from_u32(cell.codepoint) {
            if ch != '\0' {
                out.push(ch);
            }
        }
    }
    out.trim_end().to_string()
}

#[test]
fn replay_aligns_grid_to_server_dims_and_resizes_to_small_viewport_on_replay_done() {
    // User opens an existing 108-col session inside a narrow 90x28 window!
    let mut inner = make_slot_inner(90, 28);

    // 1) Ready arrives with server PTY dims (108x30) and replay_bytes barrier.
    let fx_ready = inner.apply_ws_inbound(WsInbound::Ready {
        cols: Some(108),
        rows: Some(30),
        expects_replay_done: true,
    });
    assert_eq!(inner.grid.cols(), 108, "grid must align to server cols during replay");
    assert_eq!(inner.grid.rows(), 30, "grid must align to server rows during replay");
    assert!(inner.replaying);
    assert_eq!(
        fx_ready.resize_to_send, None,
        "must NOT send premature resize before ReplayDone"
    );

    // 2) Server streams a 108-col VtScreen snapshot (108-char separator + footer line).
    let sep_108: String = "─".repeat(108);
    let footer_108 = format!(
        "? for shortcuts{:>89}Gemi",
        "Gemini 4 Neon | high | "
    );
    assert_eq!(footer_108.chars().count(), 108);
    let snapshot = format!("\x1b[2J\x1b[1;1H{sep_108}\x1b[2;1H{footer_108}");
    let fx_snap = inner.apply_ws_inbound(WsInbound::Output(snapshot.into_bytes()));
    assert!(fx_snap.pty_writes.is_empty());
    assert!(inner.replaying);
    // While replaying at 108 cols, row 0 has the full 108-char separator with ZERO wrap onto row 1!
    assert_eq!(grid_visible_row_text(&inner.grid, 0).chars().count(), 108);
    assert!(
        grid_visible_row_text(&inner.grid, 1).starts_with("? for shortcuts"),
        "108-col separator must NOT wrap onto row 1 during replay"
    );

    // If user resizes the small window to 86x26 mid-replay, viewport dims update without
    // disturbing the in-flight 108-col replay or sending a premature resize.
    assert!(!inner.apply_viewport_resize(86, 26));
    assert_eq!(inner.grid.cols(), 108);
    assert_eq!(inner.viewport_cols, 86);
    assert_eq!(inner.viewport_rows, 26);

    // 3) ReplayDone arrives: grid resizes to (86, 26) and immediately sends Resize(86, 26, redraw=true)!
    let fx_done = inner.apply_ws_inbound(WsInbound::ReplayDone);
    assert!(!inner.replaying);
    assert_eq!(inner.grid.cols(), 86);
    assert_eq!(inner.grid.rows(), 26);
    assert_eq!(
        fx_done.resize_to_send,
        Some((86, 26, true)),
        "ReplayDone must send viewport resize with redraw=true"
    );

    // 4) Subsequent live window resize applies immediately.
    assert!(inner.apply_viewport_resize(112, 34));
    assert_eq!(inner.grid.cols(), 112);
    assert_eq!(inner.grid.rows(), 34);
}

#[test]
fn layout_sync_deserializes_show_fps_hud_and_live_resizing_defaults() {
    let omitted: NativeTerminalLayoutSync = serde_json::from_value(json!({
        "enabled": true,
        "overlayBlocked": false,
        "theme": "dark",
        "fontSize": 13.0,
        "slots": []
    }))
    .expect("deserialize layout sync without optional flags");
    assert!(!omitted.show_fps_hud, "showFpsHud must default to false");
    assert!(!omitted.live_resizing, "liveResizing must default to false");

    let explicit: NativeTerminalLayoutSync = serde_json::from_value(json!({
        "enabled": true,
        "overlayBlocked": false,
        "theme": "light",
        "fontSize": 14.0,
        "showFpsHud": true,
        "liveResizing": true,
        "slots": []
    }))
    .expect("deserialize layout sync with showFpsHud=true and liveResizing=true");
    assert!(explicit.show_fps_hud, "showFpsHud=true must deserialize to true");
    assert!(explicit.live_resizing, "liveResizing=true must deserialize to true");
}

#[test]
fn legacy_ready_without_replay_done_sends_viewport_resize_immediately() {
    let mut inner = make_slot_inner(90, 28);
    let fx = inner.apply_ws_inbound(WsInbound::Ready {
        cols: None,
        rows: None,
        expects_replay_done: false,
    });
    assert_eq!(fx.resize_to_send, Some((90, 28, true)));
    assert!(fx.schedule_render);
    let fx_out = inner.apply_ws_inbound(WsInbound::Output(b"hello\r\n".to_vec()));
    assert!(!inner.replaying);
    assert!(fx_out.schedule_render);
    assert_eq!(inner.grid.cols(), 90);
    assert_eq!(inner.grid.rows(), 28);
}

#[test]
fn replay_suppresses_intermediate_renders_until_replay_done() {
    let mut inner = make_slot_inner(80, 24);

    let fx_ready = inner.apply_ws_inbound(WsInbound::Ready {
        cols: Some(80),
        rows: Some(24),
        expects_replay_done: true,
    });
    assert!(
        !fx_ready.schedule_render,
        "Ready with replay_done barrier should wait to render"
    );

    let fx_chunk1 = inner.apply_ws_inbound(WsInbound::Output(b"line 1\r\nline 2\r\n".to_vec()));
    assert!(
        !fx_chunk1.schedule_render,
        "intermediate replay chunk must NOT trigger render"
    );
    assert!(fx_chunk1.emit_activity_throttled);

    let fx_chunk2 = inner.apply_ws_inbound(WsInbound::Output(b"line 3\r\nline 4\r\n".to_vec()));
    assert!(
        !fx_chunk2.schedule_render,
        "second replay chunk must NOT trigger render"
    );

    let fx_done = inner.apply_ws_inbound(WsInbound::ReplayDone);
    assert!(
        fx_done.schedule_render,
        "ReplayDone must trigger single clean render"
    );
    assert!(!inner.replaying);

    // Live output after ReplayDone renders normally.
    let fx_live = inner.apply_ws_inbound(WsInbound::Output(b"live\r\n".to_vec()));
    assert!(fx_live.schedule_render);

    // Reset with expects_replay_done=true suppresses blank flash, and mid-replay disconnect flushes.
    let fx_reset = inner.apply_ws_inbound(WsInbound::Reset {
        cols: Some(80),
        rows: Some(24),
        expects_replay_done: true,
    });
    assert!(!fx_reset.schedule_render);
    let _ = inner.apply_ws_inbound(WsInbound::Output(b"partial\r\n".to_vec()));
    let fx_disc = inner.apply_ws_inbound(WsInbound::Disconnected);
    assert!(
        fx_disc.schedule_render,
        "mid-replay disconnect must flush partial output"
    );
    assert!(!inner.replaying);
}

#[test]
fn post_resize_blank_clear_screen_coalesces_until_settle_or_hard_cap_and_cancels_on_input() {
    let mut inner = make_slot_inner(100, 24);
    inner.replaying = false;

    // Populate screen with visible content first.
    let t0 = Instant::now();
    let fx_init = inner.apply_ws_inbound_at(
        WsInbound::Output(b"\x1b[1;1HWelcome to ModelCat TUI\r\n> prompt ".to_vec()),
        t0,
    );
    assert!(fx_init.schedule_render);
    assert!(!inner.grid.is_visible_screen_blank());

    // 1) Simulate drawer open resizing pane from 100x24 -> 72x24.
    assert!(inner.apply_viewport_resize(72, 24));
    inner.note_pty_resize_sent(t0);
    assert!(!inner.grid.is_visible_screen_blank());

    // 2) 15ms later, TUI emits `\x1b[2J\x1b[H` clear-screen prior to repainting -> MUST suppress render & arm 45ms timer!
    let t1 = t0 + Duration::from_millis(15);
    let fx_clear = inner.apply_ws_inbound_at(WsInbound::Output(b"\x1b[2J\x1b[H".to_vec()), t1);
    assert!(inner.grid.is_visible_screen_blank());
    assert!(
        !fx_clear.schedule_render,
        "blank clear-screen right after resize must NOT flash to GPU"
    );
    let (gen1, delay1) = fx_clear
        .arm_resize_flush
        .expect("must arm initial settle flush timer");
    assert_eq!(delay1, RESIZE_HOLD_INITIAL_SETTLE_MS);
    assert_eq!(gen1, inner.resize_flush_gen);
    assert!(inner.is_holding_resize_repaint_at(t1));

    // 3) 10ms later, TUI streams partial chunk 1 -> still held, debounced with 35ms settle timer!
    let t2 = t1 + Duration::from_millis(10);
    let fx_part1 = inner.apply_ws_inbound_at(
        WsInbound::Output(b"Header row 1\r\n".to_vec()),
        t2,
    );
    assert!(!inner.grid.is_visible_screen_blank());
    assert!(
        !fx_part1.schedule_render,
        "partial repaint chunk during hold must stay coalesced"
    );
    let (gen2, delay2) = fx_part1
        .arm_resize_flush
        .expect("partial chunk must reset settle debounce to 35ms");
    assert_eq!(delay2, RESIZE_HOLD_SUBSEQUENT_SETTLE_MS);
    assert!(gen2 > gen1, "subsequent arm must bump flush generation");

    // 4) 225ms after t1 (past 220ms hard cap), next chunk MUST flush immediately & clear hold!
    let t_cap = t1 + Duration::from_millis(225);
    let fx_cap = inner.apply_ws_inbound_at(WsInbound::Output(b"Footer row\r\n".to_vec()), t_cap);
    assert!(fx_cap.schedule_render, "hard cap expiry must flush immediately");
    assert!(inner.resize_flush_gen > gen2, "hard cap flush must invalidate prior timer gen");
    assert!(!inner.is_holding_resize_repaint_at(t_cap));

    // 5) New resize + blank clear-screen followed by immediate user input -> cancel_resize_hold clears immediately!
    let t3 = t_cap + Duration::from_millis(10);
    inner.note_pty_resize_sent(t3);
    let fx_clear2 = inner.apply_ws_inbound_at(
        WsInbound::Output(b"\x1b[2J\x1b[H".to_vec()),
        t3 + Duration::from_millis(20),
    );
    assert!(!fx_clear2.schedule_render);
    let gen_before_cancel = inner.resize_flush_gen;
    assert!(inner.is_holding_resize_repaint_at(t3 + Duration::from_millis(20)));
    assert!(
        inner.cancel_resize_hold(),
        "user input must cancel active resize hold immediately"
    );
    assert!(
        inner.resize_flush_gen > gen_before_cancel,
        "cancel_resize_hold must atomically invalidate flush generation"
    );
    assert!(!inner.is_holding_resize_repaint_at(t3 + Duration::from_millis(25)));

    // 6) Clear-screen > 600ms after resize (e.g. user ran `clear`) renders immediately with ZERO hold!
    let t4 = t3 + Duration::from_millis(50);
    inner.note_pty_resize_sent(t4);
    let t_late = t4 + Duration::from_millis(700);
    let fx_late = inner.apply_ws_inbound_at(WsInbound::Output(b"\x1b[2J\x1b[H".to_vec()), t_late);
    assert!(
        fx_late.schedule_render,
        "clear-screen outside 600ms resize window must render immediately"
    );
    assert_eq!(fx_late.arm_resize_flush, None);
}

#[test]
fn warm_pool_keeps_sessions_alive_across_tab_switches_and_preserves_scroll() {
    let base_url = "http://127.0.0.1:19701";
    let token = "tok-local";
    let mut pooled: HashMap<String, PoolEntryMeta> = HashMap::new();
    let mut inners: HashMap<String, SlotInner> = HashMap::new();

    // Step 1: Open Session A in slot-0 (active sessions: [A, B])
    let active_ab = vec!["sess-a".to_string(), "sess-b".to_string()];
    let plan1 = plan_pool_reconcile(
        &pooled,
        &[make_slot_rect("slot-0", "sess-a", true)],
        Some(&active_ab),
        base_url,
        token,
        MAX_WARM_NATIVE_SESSIONS,
    );
    assert!(plan1.teardown_ids.is_empty());
    assert!(plan1.hide_ids.is_empty());
    assert!(plan1.reuse_slots.is_empty());
    assert_eq!(plan1.create_slots.len(), 1);
    assert_eq!(plan1.create_slots[0].session_id, "sess-a");

    // Simulate Session A receiving scrollback and user scrolling up 5 lines.
    let mut inner_a = make_slot_inner(80, 10);
    inner_a.replaying = false;
    let scrollback: String = (1..=40).map(|i| format!("line-{i}\r\n")).collect();
    let _ = inner_a.apply_ws_inbound(WsInbound::Output(scrollback.into_bytes()));
    inner_a.grid.scroll_lines(5);
    assert_eq!(inner_a.grid.build_render_frame().display_offset, 5);
    inners.insert("sess-a".to_string(), inner_a);
    pooled.insert(
        "sess-a".to_string(),
        PoolEntryMeta {
            control_base_url: base_url.to_string(),
            control_token: token.to_string(),
            last_active_seq: 1,
        },
    );

    // Step 2: Switch to Session B in slot-0 -> Session A is HIDDEN, NOT torn down!
    let plan2 = plan_pool_reconcile(
        &pooled,
        &[make_slot_rect("slot-0", "sess-b", true)],
        Some(&active_ab),
        base_url,
        token,
        MAX_WARM_NATIVE_SESSIONS,
    );
    assert!(
        plan2.teardown_ids.is_empty(),
        "switching tab must NOT tear down Session A"
    );
    assert_eq!(plan2.hide_ids, vec!["sess-a".to_string()]);
    assert_eq!(plan2.create_slots.len(), 1);
    assert_eq!(plan2.create_slots[0].session_id, "sess-b");

    pooled.insert(
        "sess-b".to_string(),
        PoolEntryMeta {
            control_base_url: base_url.to_string(),
            control_token: token.to_string(),
            last_active_seq: 2,
        },
    );

    // Step 3: Switch BACK to Session A -> Session A is REUSED (zero create/teardown) & B is hidden!
    let plan3 = plan_pool_reconcile(
        &pooled,
        &[make_slot_rect("slot-0", "sess-a", true)],
        Some(&active_ab),
        base_url,
        token,
        MAX_WARM_NATIVE_SESSIONS,
    );
    assert!(plan3.teardown_ids.is_empty());
    assert!(
        plan3.create_slots.is_empty(),
        "returning to Session A must reuse warm view"
    );
    assert_eq!(plan3.reuse_slots.len(), 1);
    assert_eq!(plan3.reuse_slots[0].session_id, "sess-a");
    assert_eq!(plan3.hide_ids, vec!["sess-b".to_string()]);
    // Session A's scroll offset and grid content remain intact!
    assert_eq!(
        inners["sess-a"].grid.build_render_frame().display_offset,
        5,
        "warm pooled session must retain exact scroll offset across tab switches"
    );

    // Step 4: Close Session B (removed from active_session_ids) -> Session B IS torn down!
    let active_a_only = vec!["sess-a".to_string()];
    let plan4 = plan_pool_reconcile(
        &pooled,
        &[make_slot_rect("slot-0", "sess-a", true)],
        Some(&active_a_only),
        base_url,
        token,
        MAX_WARM_NATIVE_SESSIONS,
    );
    assert_eq!(plan4.teardown_ids, vec!["sess-b".to_string()]);
    assert!(plan4.hide_ids.is_empty());
    assert_eq!(plan4.reuse_slots.len(), 1);

    // Step 5: Host/token change tears down everything and recreates cleanly.
    let plan5 = plan_pool_reconcile(
        &pooled,
        &[make_slot_rect("slot-0", "sess-a", true)],
        Some(&active_ab),
        "http://127.0.0.1:29999",
        "tok-ssh",
        MAX_WARM_NATIVE_SESSIONS,
    );
    assert_eq!(
        plan5.teardown_ids,
        vec!["sess-a".to_string(), "sess-b".to_string()]
    );
    assert_eq!(plan5.create_slots.len(), 1);

    // Step 6: Pool cap evicts oldest hidden session (lowest last_active_seq).
    let mut full_pool: HashMap<String, PoolEntryMeta> = HashMap::new();
    for (idx, sid) in ["s1", "s2", "s3"].iter().enumerate() {
        full_pool.insert(
            (*sid).to_string(),
            PoolEntryMeta {
                control_base_url: base_url.to_string(),
                control_token: token.to_string(),
                last_active_seq: (idx as u64) + 10,
            },
        );
    }
    let all_four: Vec<String> = ["s1", "s2", "s3", "s4"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let plan_cap = plan_pool_reconcile(
        &full_pool,
        &[make_slot_rect("slot-0", "s4", true)],
        Some(&all_four),
        base_url,
        token,
        3,
    );
    assert_eq!(
        plan_cap.teardown_ids,
        vec!["s1".to_string()],
        "oldest hidden session evicted"
    );
    assert_eq!(plan_cap.hide_ids, vec!["s2".to_string(), "s3".to_string()]);
    assert_eq!(plan_cap.create_slots.len(), 1);

    // Step 7: Backward compatibility when active_session_ids is None tears down hidden slots.
    let plan_legacy = plan_pool_reconcile(
        &pooled,
        &[make_slot_rect("slot-0", "sess-a", true)],
        None,
        base_url,
        token,
        MAX_WARM_NATIVE_SESSIONS,
    );
    assert_eq!(plan_legacy.teardown_ids, vec!["sess-b".to_string()]);
    assert_eq!(plan_legacy.reuse_slots.len(), 1);
}

#[test]
fn smart_paste_classification_handles_finder_files_and_mixed_pasteboards() {
    // Finder single image file (with Finder icon TIFF & filename string) -> ImageFile!
    assert_eq!(
        classify_smart_paste(
            &["/Users/me/Desktop/screenshot.png"],
            true,
            Some("screenshot.png")
        ),
        SmartPasteAction::ImageFile
    );
    assert_eq!(
        classify_smart_paste(
            &["/Users/me/Screen Shot 2026.HEIC"],
            true,
            Some("Screen Shot 2026.HEIC")
        ),
        SmartPasteAction::ImageFile
    );
    // Finder paths containing literal '#' or '?' must NOT truncate the extension!
    assert_eq!(
        classify_smart_paste(&["/Users/me/issue#42/shot.png"], true, Some("shot.png")),
        SmartPasteAction::ImageFile
    );
    assert_eq!(
        classify_smart_paste(&["/Users/me/bug#1?.png"], true, Some("bug#1?.png")),
        SmartPasteAction::ImageFile
    );

    // Finder non-image files (with synthesized Finder icon TIFF!) -> Text (NEVER image!)
    assert_eq!(
        classify_smart_paste(&["/Users/me/notes.pdf"], true, Some("notes.pdf")),
        SmartPasteAction::Text
    );
    assert_eq!(
        classify_smart_paste(&["/Users/me/archive.zip"], true, Some("archive.zip")),
        SmartPasteAction::Text
    );
    assert_eq!(
        classify_smart_paste(&["/Users/me/README.md"], true, Some("README.md")),
        SmartPasteAction::Text
    );
    // Multiple files -> Text
    assert_eq!(
        classify_smart_paste(
            &["/Users/me/a.png", "/Users/me/b.png"],
            true,
            Some("a.png\nb.png")
        ),
        SmartPasteAction::Text
    );

    // Screenshot PNG without text -> ImageData
    assert_eq!(
        classify_smart_paste(&[], true, None),
        SmartPasteAction::ImageData
    );
    assert_eq!(
        classify_smart_paste(&[], true, Some("   ")),
        SmartPasteAction::ImageData
    );

    // Copied image from browser/chat with single image URL or image filename -> ImageData
    assert_eq!(
        classify_smart_paste(&[], true, Some("https://cdn.example.com/img?id=99")),
        SmartPasteAction::ImageData
    );
    assert_eq!(
        classify_smart_paste(&[], true, Some("diagram.webp")),
        SmartPasteAction::ImageData
    );

    // Copied multi-word rich text (even if app also puts TIFF on pasteboard) -> Text!
    assert_eq!(
        classify_smart_paste(&[], true, Some("Hello world from document")),
        SmartPasteAction::Text
    );
    assert_eq!(
        classify_smart_paste(&[], true, Some("Please review screenshot.png")),
        SmartPasteAction::Text
    );
    assert_eq!(
        classify_smart_paste(&[], true, Some("https://a.com/1\nhttps://b.com/2")),
        SmartPasteAction::Text
    );

    // Plain text & empty clipboard
    assert_eq!(
        classify_smart_paste(&[], false, Some("git status")),
        SmartPasteAction::Text
    );
    assert_eq!(classify_smart_paste(&[], false, None), SmartPasteAction::None);
}

#[test]
fn compute_render_delay_paces_bursts_at_120fps_and_renders_immediately_when_idle() {
    let min_interval = RENDER_MIN_INTERVAL;
    assert_eq!(min_interval, Duration::from_millis(8));
    let t0 = Instant::now();

    // First frame ever renders immediately (0ms).
    assert_eq!(
        compute_render_delay(None, t0, min_interval),
        Duration::ZERO
    );

    // Burst right after a frame must wait the exact remaining budget to enforce 120 FPS cap.
    assert_eq!(
        compute_render_delay(Some(t0), t0, min_interval),
        Duration::from_millis(8)
    );
    assert_eq!(
        compute_render_delay(Some(t0), t0 + Duration::from_millis(3), min_interval),
        Duration::from_millis(5)
    );
    assert_eq!(
        compute_render_delay(Some(t0), t0 + Duration::from_millis(7), min_interval),
        Duration::from_millis(1)
    );

    // Idle >= 8ms renders immediately (0ms latency for interactive typing).
    assert_eq!(
        compute_render_delay(Some(t0), t0 + Duration::from_millis(8), min_interval),
        Duration::ZERO
    );
    assert_eq!(
        compute_render_delay(Some(t0), t0 + Duration::from_millis(25), min_interval),
        Duration::ZERO
    );
}
