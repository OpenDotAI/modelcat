//! Unit tests for the desktop native terminal controller, warm session pool,
//! replay alignment, layout sync DTOs, smart paste classification, and
//! post-resize clear-screen coalescing.

use super::slot::{
    compute_render_delay, is_post_resize_sparse, plan_pool_reconcile, PoolEntryMeta, SlotInner,
    RENDER_MIN_INTERVAL,
};
use super::{
    compute_slot_local_cutouts, normalize_host_id, normalize_native_shortcut_bindings,
    normalize_native_shortcut_key, parse_active_session_key,
    resolve_endpoint_for_host_with_lookup, sanitize_overlay_cutouts, NativeShortcutBinding,
    NativeTerminalCutoutRect, NativeTerminalLayoutSync, NativeTerminalManager,
    NativeTerminalSlotRect, SlotPoolKey, MAX_NATIVE_OVERLAY_CUTOUTS, MAX_WARM_NATIVE_SESSIONS,
    RESIZE_HOLD_MAX_DURATION, RESIZE_HOLD_SPARSE_MAX_DURATION, RESIZE_HOLD_SUBSEQUENT_SETTLE_MS,
};
use channel_node::native_terminal::ffi::NativeCutoutRect;
use channel_node::native_terminal::grid::TerminalGrid;
use channel_node::native_terminal::palette::ThemeKind;
use channel_node::native_terminal::ws_client::WsInbound;
use channel_node::native_terminal::{
    classify_smart_paste, css_rect_to_appkit_frame, SmartPasteAction,
};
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
        pre_resize_non_blank_rows: 0,
        resize_hold_until: None,
        resize_hold_content_started_at: None,
        resize_hold_saw_blank: false,
        resize_flush_gen: 0,
        resize_flush_task: None,
        live_resizing: false,
        #[cfg(target_os = "macos")]
        view_ptr: 0,
        #[cfg(target_os = "macos")]
        ctx_ptr: 0,
    }
}

fn make_slot_rect_for_host(
    slot_id: &str,
    host_id: Option<&str>,
    session_id: &str,
    focused: bool,
) -> NativeTerminalSlotRect {
    NativeTerminalSlotRect {
        slot_id: slot_id.to_string(),
        host_id: host_id.map(str::to_string),
        session_id: session_id.to_string(),
        x: 0.0,
        y: 0.0,
        width: 800.0,
        height: 600.0,
        focused,
        visible: true,
    }
}

fn make_slot_rect(slot_id: &str, session_id: &str, focused: bool) -> NativeTerminalSlotRect {
    make_slot_rect_for_host(slot_id, Some("local"), session_id, focused)
}

fn key_for(host_id: &str, session_id: &str) -> SlotPoolKey {
    SlotPoolKey {
        host_id: host_id.to_string(),
        session_id: session_id.to_string(),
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
fn layout_sync_deserializes_show_fps_hud_live_resizing_and_seq_defaults() {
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
    assert_eq!(omitted.seq, None, "seq must default to None");

    let explicit: NativeTerminalLayoutSync = serde_json::from_value(json!({
        "enabled": true,
        "overlayBlocked": false,
        "theme": "light",
        "fontSize": 14.0,
        "showFpsHud": true,
        "liveResizing": true,
        "seq": 42,
        "slots": []
    }))
    .expect("deserialize layout sync with showFpsHud=true, liveResizing=true, seq=42");
    assert!(explicit.show_fps_hud, "showFpsHud=true must deserialize to true");
    assert!(explicit.live_resizing, "liveResizing=true must deserialize to true");
    assert_eq!(explicit.seq, Some(42), "seq=42 must deserialize to Some(42)");
}

#[test]
fn layout_sync_seq_drops_stale_out_of_order_payloads_and_resets_on_detach() {
    let mgr = NativeTerminalManager::default();

    // Legacy payloads without seq are always accepted.
    assert!(mgr.accept_sync_seq(None));

    // Monotonic sequence numbers are accepted.
    assert!(mgr.accept_sync_seq(Some(10)));
    assert!(mgr.accept_sync_seq(Some(11)));

    // Out-of-order stale payload (e.g. delayed liveResizing=true arriving after liveResizing=false)
    // MUST be dropped immediately!
    assert!(!mgr.accept_sync_seq(Some(10)));
    assert!(!mgr.accept_sync_seq(Some(1)));

    // Equal or newer seq continues to be accepted.
    assert!(mgr.accept_sync_seq(Some(11)));
    assert!(mgr.accept_sync_seq(Some(12)));
    assert!(!mgr.accept_sync_seq(Some(11)));

    // After detach_all (e.g. shell reload), seq resets cleanly so seq=1 is accepted again.
    mgr.detach_all();
    assert!(mgr.accept_sync_seq(Some(1)));
    assert!(!mgr.accept_sync_seq(Some(0)));
}

#[test]
fn is_holding_resize_repaint_at_matches_effective_until_after_late_content_arrival() {
    let mut inner = make_slot_inner(100, 24);
    inner.replaying = false;

    let t0 = Instant::now();
    let full_tui: String = (1..=20)
        .map(|i| format!("\x1b[{i};1HRow {i:02} content"))
        .collect();
    let _ = inner.apply_ws_inbound_at(WsInbound::Output(full_tui.into_bytes()), t0);
    let pre_rows = inner.grid.visible_non_blank_row_count();
    inner.note_pty_resize_sent_with_pre_rows(t0, pre_rows);

    // Clear-screen arrives at t0 + 20ms -> sparse cap is t0 + 1220ms.
    let t_clear = t0 + Duration::from_millis(20);
    let _ = inner.apply_ws_inbound_at(WsInbound::Output(b"\x1b[2J\x1b[H".to_vec()), t_clear);
    assert!(inner.is_holding_resize_repaint_at(t_clear + Duration::from_millis(900)));

    // Slow TUI starts streaming repainted content at t0 + 1000ms (just before the 1220ms sparse cap).
    // effective_until becomes content_started (t0 + 1000ms) + 450ms = t0 + 1450ms.
    let t_content = t0 + Duration::from_millis(1000);
    let partial_repaint: String = (1..=10)
        .map(|i| format!("\x1b[{i};1HRepainted {i:02}"))
        .collect();
    let fx = inner.apply_ws_inbound_at(WsInbound::Output(partial_repaint.into_bytes()), t_content);
    assert!(fx.arm_resize_flush.is_some());

    // At t0 + 1250ms (past original 1220ms sparse cap, but within 450ms of content arrival),
    // is_holding_resize_repaint_at MUST still return true to match apply_ws_inbound_at!
    assert!(
        inner.is_holding_resize_repaint_at(t0 + Duration::from_millis(1250)),
        "must remain holding until content_started + RESIZE_HOLD_MAX_DURATION"
    );
    // Past t0 + 1450ms it MUST return false.
    assert!(!inner.is_holding_resize_repaint_at(t0 + Duration::from_millis(1460)));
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

    // Populate screen with visible content first (2 rows).
    let t0 = Instant::now();
    let fx_init = inner.apply_ws_inbound_at(
        WsInbound::Output(b"\x1b[1;1HWelcome to ModelCat TUI\r\n> prompt ".to_vec()),
        t0,
    );
    assert!(fx_init.schedule_render);
    assert!(!inner.grid.is_visible_screen_blank());
    assert_eq!(inner.grid.visible_non_blank_row_count(), 2);

    // 1) Simulate drawer open resizing pane from 100x24 -> 72x24.
    let pre_rows = inner.grid.visible_non_blank_row_count();
    assert!(inner.apply_viewport_resize(72, 24));
    inner.note_pty_resize_sent_with_pre_rows(t0, pre_rows);
    assert!(!inner.grid.is_visible_screen_blank());

    // 2) 15ms later, TUI emits `\x1b[2J\x1b[H` clear-screen prior to repainting ->
    //    MUST suppress render & arm full 1200ms sparse safety cap (NOT 45ms!).
    let t1 = t0 + Duration::from_millis(15);
    let fx_clear = inner.apply_ws_inbound_at(WsInbound::Output(b"\x1b[2J\x1b[H".to_vec()), t1);
    assert!(inner.grid.is_visible_screen_blank());
    assert!(
        !fx_clear.schedule_render,
        "blank clear-screen right after resize must NOT flash to GPU"
    );
    let (gen1, delay1) = fx_clear
        .arm_resize_flush
        .expect("must arm sparse safety-cap flush timer while blank");
    assert_eq!(delay1, RESIZE_HOLD_SPARSE_MAX_DURATION.as_millis() as u64);
    assert_eq!(gen1, inner.resize_flush_gen);
    assert!(inner.is_holding_resize_repaint_at(t1));

    // 3) 120ms later (well past the old 45ms premature flush!), real repainted content arrives ->
    //    still coalesced with short 35ms settle timer!
    let t2 = t1 + Duration::from_millis(120);
    assert!(
        inner.is_holding_resize_repaint_at(t2),
        "must remain held at 120ms while waiting for Ink/Node SIGWINCH repaint"
    );
    let fx_part1 = inner.apply_ws_inbound_at(
        WsInbound::Output(b"Header row 1\r\nRow 2\r\n".to_vec()),
        t2,
    );
    assert!(!inner.grid.is_visible_screen_blank());
    assert!(
        !fx_part1.schedule_render,
        "repainted chunk during hold must coalesce for 35ms settle"
    );
    let (gen2, delay2) = fx_part1
        .arm_resize_flush
        .expect("non-sparse chunk must switch timer to 35ms settle");
    assert_eq!(delay2, RESIZE_HOLD_SUBSEQUENT_SETTLE_MS);
    assert!(gen2 > gen1, "subsequent arm must bump flush generation");

    // 4) 460ms after non-sparse content started (past 450ms non-sparse hard cap), next chunk MUST flush immediately & clear hold!
    let t_cap = t2 + Duration::from_millis(460);
    let fx_cap = inner.apply_ws_inbound_at(WsInbound::Output(b"Footer row\r\n".to_vec()), t_cap);
    assert!(
        fx_cap.schedule_render,
        "450ms non-sparse hard cap expiry must flush immediately"
    );
    assert!(inner.resize_flush_gen > gen2, "hard cap flush must invalidate prior timer gen");
    assert!(!inner.is_holding_resize_repaint_at(t_cap));

    // 5) New resize + blank clear-screen followed by immediate user input -> cancel_resize_hold clears immediately!
    let t3 = t_cap + Duration::from_millis(10);
    let pre_rows2 = inner.grid.visible_non_blank_row_count();
    inner.note_pty_resize_sent_with_pre_rows(t3, pre_rows2);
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

    // 6) Clear-screen > 800ms after resize (e.g. user ran `clear`) renders immediately with ZERO hold!
    let t4 = t3 + Duration::from_millis(50);
    let _ = inner.apply_ws_inbound_at(WsInbound::Output(b"prompt $ ".to_vec()), t4);
    inner.note_pty_resize_sent(t4);
    let t_late = t4 + Duration::from_millis(900);
    let fx_late = inner.apply_ws_inbound_at(WsInbound::Output(b"\x1b[2J\x1b[H".to_vec()), t_late);
    assert!(
        fx_late.schedule_render,
        "clear-screen outside 800ms resize window must render immediately"
    );
    assert_eq!(fx_late.arm_resize_flush, None);
}

#[test]
fn post_resize_sparse_ink_transitional_frame_holds_until_full_repaint() {
    assert!(is_post_resize_sparse(10, 0));
    assert!(is_post_resize_sparse(4, 1));
    assert!(is_post_resize_sparse(4, 2));
    assert!(is_post_resize_sparse(20, 1));
    assert!(is_post_resize_sparse(20, 2));
    assert!(is_post_resize_sparse(20, 4)); // 4 * 4 = 16 < 20
    assert!(!is_post_resize_sparse(20, 5)); // 5 * 4 = 20
    assert!(!is_post_resize_sparse(20, 18));
    assert!(!is_post_resize_sparse(0, 0));

    let mut inner = make_slot_inner(110, 30);
    inner.replaying = false;

    // Populate a realistic 25-row Ink/Antigravity TUI screen before clicking split-pane (1x1 -> 1x2).
    let t0 = Instant::now();
    let full_tui: String = (1..=25)
        .map(|i| format!("\x1b[{i};1HLine {i:02}: Antigravity TUI content"))
        .collect();
    let fx_init = inner.apply_ws_inbound_at(WsInbound::Output(full_tui.into_bytes()), t0);
    assert!(fx_init.schedule_render);
    assert_eq!(inner.grid.visible_non_blank_row_count(), 25);

    // User clicks split-pane (1x1 -> 1x2) -> narrows cols from 110 -> 54.
    let pre_rows = inner.grid.visible_non_blank_row_count();
    assert!(inner.apply_viewport_resize(54, 30));
    inner.note_pty_resize_sent_with_pre_rows(t0, pre_rows);
    assert_eq!(inner.pre_resize_non_blank_rows, 25);

    // At t=40ms, Ink clears the screen and emits ONLY the 1-line footer (`? for shortcuts ...`)!
    let t1 = t0 + Duration::from_millis(40);
    let sparse_footer = b"\x1b[2J\x1b[1;1H? for shortcuts                Gemini 4 Neon | high";
    let fx_sparse = inner.apply_ws_inbound_at(WsInbound::Output(sparse_footer.to_vec()), t1);
    assert_eq!(inner.grid.visible_non_blank_row_count(), 1);
    assert!(
        !fx_sparse.schedule_render,
        "1-line sparse Ink footer after split-pane resize must NOT flash 98%-blank screen to GPU"
    );
    let (gen_sparse, delay_sparse) = fx_sparse
        .arm_resize_flush
        .expect("sparse transitional frame must arm full 1200ms sparse cap timer");
    assert_eq!(delay_sparse, RESIZE_HOLD_SPARSE_MAX_DURATION.as_millis() as u64);
    assert!(inner.is_holding_resize_repaint_at(t1));

    // Even at t=500ms (past the old 450ms cap!) and t=700ms while Ink is still computing narrow
    // Markdown wrap, the hold MUST stay active so the 1-line sparse screen never flashes!
    assert!(
        inner.is_holding_resize_repaint_at(t1 + Duration::from_millis(500)),
        "must stay held at 500ms while still sparse"
    );
    assert!(
        inner.is_holding_resize_repaint_at(t1 + Duration::from_millis(700)),
        "must stay held at 700ms while still sparse"
    );

    // Second resize arrives mid-hold while still 1-line sparse -> pre_resize_non_blank_rows MUST stay 25!
    let t_mid = t1 + Duration::from_millis(30);
    let cur_mid = inner.grid.visible_non_blank_row_count();
    assert_eq!(cur_mid, 1);
    inner.note_pty_resize_sent_with_pre_rows(t_mid, cur_mid);
    assert_eq!(
        inner.pre_resize_non_blank_rows, 25,
        "second resize during active hold must preserve the larger pre-resize row count"
    );
    let hold_after_mid = inner.begin_sparse_resize_hold_if_needed(t_mid);
    assert!(
        hold_after_mid.is_some(),
        "begin_sparse_resize_hold_if_needed must keep hold active when still sparse"
    );

    // At t=750ms after split, Ink finishes rendering all 25 rows at the new narrow width ->
    // switches immediately to crisp 35ms settle debounce for atomic Metal present!
    let t2 = t0 + Duration::from_millis(750);
    let repainted_tui: String = (1..=25)
        .map(|i| format!("\x1b[{i};1HRepainted {i:02}: narrow layout"))
        .collect();
    let fx_full = inner.apply_ws_inbound_at(WsInbound::Output(repainted_tui.into_bytes()), t2);
    assert_eq!(inner.grid.visible_non_blank_row_count(), 25);
    assert!(!fx_full.schedule_render);
    let (gen_settle, delay_settle) = fx_full
        .arm_resize_flush
        .expect("full repaint at 750ms must arm 35ms settle flush");
    assert_eq!(delay_settle, RESIZE_HOLD_SUBSEQUENT_SETTLE_MS);
    assert!(gen_settle > gen_sparse);

    // Verify 450ms non-sparse cap still releases after content arrival, and 1200ms sparse cap releases if never repainted.
    let t_non_sparse_cap = t2 + RESIZE_HOLD_MAX_DURATION + Duration::from_millis(10);
    assert!(!inner.is_holding_resize_repaint_at(t_non_sparse_cap));
    let t_sparse_cap = t_mid + RESIZE_HOLD_SPARSE_MAX_DURATION + Duration::from_millis(10);
    assert!(!inner.is_holding_resize_repaint_at(t_sparse_cap));
}

#[test]
fn warm_pool_keeps_sessions_alive_across_tab_switches_and_preserves_scroll() {
    let base_url = "http://127.0.0.1:19701";
    let token = "tok-local";
    let mut pooled: HashMap<SlotPoolKey, PoolEntryMeta> = HashMap::new();
    let mut inners: HashMap<String, SlotInner> = HashMap::new();

    let key_a = key_for("local", "sess-a");
    let key_b = key_for("local", "sess-b");
    let endpoints_local: HashMap<SlotPoolKey, (String, String)> = [
        (key_a.clone(), (base_url.to_string(), token.to_string())),
        (key_b.clone(), (base_url.to_string(), token.to_string())),
    ]
    .into_iter()
    .collect();

    // Step 1: Open Session A in slot-0 (active sessions: [A, B])
    let active_ab = vec![key_a.clone(), key_b.clone()];
    let plan1 = plan_pool_reconcile(
        &pooled,
        &[make_slot_rect("slot-0", "sess-a", true)],
        Some(&active_ab),
        &endpoints_local,
        MAX_WARM_NATIVE_SESSIONS,
    );
    assert!(plan1.teardown_keys.is_empty());
    assert!(plan1.hide_keys.is_empty());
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
        key_a.clone(),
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
        &endpoints_local,
        MAX_WARM_NATIVE_SESSIONS,
    );
    assert!(
        plan2.teardown_keys.is_empty(),
        "switching tab must NOT tear down Session A"
    );
    assert_eq!(plan2.hide_keys, vec![key_a.clone()]);
    assert_eq!(plan2.create_slots.len(), 1);
    assert_eq!(plan2.create_slots[0].session_id, "sess-b");

    pooled.insert(
        key_b.clone(),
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
        &endpoints_local,
        MAX_WARM_NATIVE_SESSIONS,
    );
    assert!(plan3.teardown_keys.is_empty());
    assert!(
        plan3.create_slots.is_empty(),
        "returning to Session A must reuse warm view"
    );
    assert_eq!(plan3.reuse_slots.len(), 1);
    assert_eq!(plan3.reuse_slots[0].session_id, "sess-a");
    assert_eq!(plan3.hide_keys, vec![key_b.clone()]);
    // Session A's scroll offset and grid content remain intact!
    assert_eq!(
        inners["sess-a"].grid.build_render_frame().display_offset,
        5,
        "warm pooled session must retain exact scroll offset across tab switches"
    );

    // Step 4: Close Session B (removed from active_keys) -> Session B IS torn down!
    let active_a_only = vec![key_a.clone()];
    let plan4 = plan_pool_reconcile(
        &pooled,
        &[make_slot_rect("slot-0", "sess-a", true)],
        Some(&active_a_only),
        &endpoints_local,
        MAX_WARM_NATIVE_SESSIONS,
    );
    assert_eq!(plan4.teardown_keys, vec![key_b.clone()]);
    assert!(plan4.hide_keys.is_empty());
    assert_eq!(plan4.reuse_slots.len(), 1);

    // Step 5: Host/token change tears down everything and recreates cleanly.
    let endpoints_rotated: HashMap<SlotPoolKey, (String, String)> = [
        (
            key_a.clone(),
            ("http://127.0.0.1:29999".to_string(), "tok-ssh".to_string()),
        ),
        (
            key_b.clone(),
            ("http://127.0.0.1:29999".to_string(), "tok-ssh".to_string()),
        ),
    ]
    .into_iter()
    .collect();
    let plan5 = plan_pool_reconcile(
        &pooled,
        &[make_slot_rect("slot-0", "sess-a", true)],
        Some(&active_ab),
        &endpoints_rotated,
        MAX_WARM_NATIVE_SESSIONS,
    );
    assert_eq!(plan5.teardown_keys, vec![key_a.clone(), key_b.clone()]);
    assert_eq!(plan5.create_slots.len(), 1);

    // Step 6: Pool cap evicts oldest hidden session (lowest last_active_seq).
    let mut full_pool: HashMap<SlotPoolKey, PoolEntryMeta> = HashMap::new();
    let mut endpoints_four: HashMap<SlotPoolKey, (String, String)> = HashMap::new();
    for (idx, sid) in ["s1", "s2", "s3"].iter().enumerate() {
        let k = key_for("local", sid);
        full_pool.insert(
            k.clone(),
            PoolEntryMeta {
                control_base_url: base_url.to_string(),
                control_token: token.to_string(),
                last_active_seq: (idx as u64) + 10,
            },
        );
        endpoints_four.insert(k, (base_url.to_string(), token.to_string()));
    }
    endpoints_four.insert(
        key_for("local", "s4"),
        (base_url.to_string(), token.to_string()),
    );
    let all_four: Vec<SlotPoolKey> = ["s1", "s2", "s3", "s4"]
        .iter()
        .map(|s| key_for("local", s))
        .collect();
    let plan_cap = plan_pool_reconcile(
        &full_pool,
        &[make_slot_rect("slot-0", "s4", true)],
        Some(&all_four),
        &endpoints_four,
        3,
    );
    assert_eq!(
        plan_cap.teardown_keys,
        vec![key_for("local", "s1")],
        "oldest hidden session evicted"
    );
    assert_eq!(
        plan_cap.hide_keys,
        vec![key_for("local", "s2"), key_for("local", "s3")]
    );
    assert_eq!(plan_cap.create_slots.len(), 1);

    // Step 7: Backward compatibility when active_keys is None tears down hidden slots.
    let plan_legacy = plan_pool_reconcile(
        &pooled,
        &[make_slot_rect("slot-0", "sess-a", true)],
        None,
        &endpoints_local,
        MAX_WARM_NATIVE_SESSIONS,
    );
    assert_eq!(plan_legacy.teardown_keys, vec![key_b.clone()]);
    assert_eq!(plan_legacy.reuse_slots.len(), 1);
}

#[test]
fn composite_host_pool_isolates_identical_session_ids_and_handles_ssh_disconnect_gracefully() {
    assert_eq!(normalize_host_id(None), "local");
    assert_eq!(normalize_host_id(Some("")), "local");
    assert_eq!(normalize_host_id(Some("LOCAL")), "local");
    assert_eq!(normalize_host_id(Some("host-mini")), "host-mini");

    assert_eq!(
        parse_active_session_key("sess-1"),
        Some(key_for("local", "sess-1"))
    );
    assert_eq!(
        parse_active_session_key("ssh:host-mini:sess-1"),
        Some(key_for("host-mini", "sess-1"))
    );

    let local_key = key_for("local", "sess-1");
    let ssh_key = key_for("host-mini", "sess-1");

    let mut pooled: HashMap<SlotPoolKey, PoolEntryMeta> = HashMap::new();
    pooled.insert(
        local_key.clone(),
        PoolEntryMeta {
            control_base_url: "http://127.0.0.1:19701".into(),
            control_token: "tok-local".into(),
            last_active_seq: 1,
        },
    );
    pooled.insert(
        ssh_key.clone(),
        PoolEntryMeta {
            control_base_url: "http://127.0.0.1:29123".into(),
            control_token: "tok-mini".into(),
            last_active_seq: 2,
        },
    );

    let endpoints_both: HashMap<SlotPoolKey, (String, String)> = [
        (
            local_key.clone(),
            ("http://127.0.0.1:19701".into(), "tok-local".into()),
        ),
        (
            ssh_key.clone(),
            ("http://127.0.0.1:29123".into(), "tok-mini".into()),
        ),
    ]
    .into_iter()
    .collect();

    // Cross-host split pane: left = local sess-1, right = host-mini sess-1 -> BOTH reused with zero collision!
    let split_slots = vec![
        make_slot_rect_for_host("slot-0", Some("local"), "sess-1", true),
        make_slot_rect_for_host("slot-1", Some("host-mini"), "sess-1", false),
    ];
    let plan_split = plan_pool_reconcile(
        &pooled,
        &split_slots,
        Some(&[local_key.clone(), ssh_key.clone()]),
        &endpoints_both,
        MAX_WARM_NATIVE_SESSIONS,
    );
    assert!(plan_split.teardown_keys.is_empty());
    assert!(plan_split.hide_keys.is_empty());
    assert!(plan_split.create_slots.is_empty());
    assert_eq!(plan_split.reuse_slots.len(), 2);

    // If SSH host disconnects, ONLY host-mini slot is torn down & skipped; local slot stays intact!
    let endpoints_local_only: HashMap<SlotPoolKey, (String, String)> = [(
        local_key.clone(),
        ("http://127.0.0.1:19701".into(), "tok-local".into()),
    )]
    .into_iter()
    .collect();
    let plan_after_drop = plan_pool_reconcile(
        &pooled,
        &split_slots,
        Some(&[local_key.clone(), ssh_key.clone()]),
        &endpoints_local_only,
        MAX_WARM_NATIVE_SESSIONS,
    );
    assert_eq!(plan_after_drop.teardown_keys, vec![ssh_key.clone()]);
    assert_eq!(plan_after_drop.reuse_slots.len(), 1);
    assert_eq!(
        plan_after_drop.reuse_slots[0].host_id.as_deref(),
        Some("local")
    );
    assert!(plan_after_drop.create_slots.is_empty());
}

#[test]
fn per_host_endpoint_resolution_routes_local_and_ssh_independently() {
    use channel_node::local_host::LocalHostState;

    let dir = std::env::temp_dir().join(format!(
        "modelcat-native-ep-test-{}",
        uuid::Uuid::new_v4()
    ));
    let local_host = LocalHostState::from_config_path(dir.join("target-mode.json"));
    let vm_state = crate::vm::VmState::default();

    let lookup = |id: &str| -> Option<(String, String, bool)> {
        if id == "host-mini" {
            Some(("http://127.0.0.1:29333".into(), "tok-mini".into(), true))
        } else {
            None
        }
    };
    let active_ssh = || -> Option<(String, String, bool)> {
        Some(("http://127.0.0.1:29333".into(), "tok-mini".into(), true))
    };

    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        let ssh_ep = resolve_endpoint_for_host_with_lookup(
            &local_host,
            &vm_state,
            Some("host-mini"),
            None,
            None,
            lookup,
            active_ssh,
        )
        .await
        .expect("ssh host endpoint must resolve");
        assert_eq!(ssh_ep, ("http://127.0.0.1:29333".into(), "tok-mini".into()));

        let missing_err = resolve_endpoint_for_host_with_lookup(
            &local_host,
            &vm_state,
            Some("host-missing"),
            None,
            None,
            lookup,
            active_ssh,
        )
        .await
        .expect_err("disconnected ssh host must fail");
        assert!(missing_err.contains("SSH"));

        // Explicit "local" must NEVER resolve to the active SSH tunnel origin!
        if let Ok((origin, _)) = resolve_endpoint_for_host_with_lookup(
            &local_host,
            &vm_state,
            Some("local"),
            None,
            None,
            lookup,
            active_ssh,
        )
        .await
        {
            assert_ne!(origin, "http://127.0.0.1:29333");
        }

        // Legacy None host_id still falls back to active SSH tunnel!
        let legacy_ep = resolve_endpoint_for_host_with_lookup(
            &local_host,
            &vm_state,
            None,
            None,
            None,
            lookup,
            active_ssh,
        )
        .await
        .expect("legacy fallback should use active ssh");
        assert_eq!(
            legacy_ep,
            ("http://127.0.0.1:29333".into(), "tok-mini".into())
        );
    });

    let _ = std::fs::remove_dir_all(&dir);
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

#[test]
fn sparse_resize_hold_expiry_clears_detect_window_and_never_double_holds() {
    let mut inner = make_slot_inner(100, 24);
    inner.replaying = false;

    // Seed 10 visible non-blank rows so pre_resize_non_blank_rows >= 6.
    let mut seed = String::new();
    for idx in 1..=10 {
        seed.push_str(&format!("line {idx} content\r\n"));
    }
    let _ = inner.apply_ws_inbound(WsInbound::Output(seed.into_bytes()));
    assert!(inner.grid.visible_non_blank_row_count() >= 10);

    let t0 = Instant::now();
    inner.note_pty_resize_sent(t0);

    // 1) At t0 + 10ms, TUI clears screen and draws 1 sparse footer line -> enters hold until t0 + 1210ms.
    let fx1 = inner.apply_ws_inbound_at(
        WsInbound::Output(b"\x1b[2J\x1b[Hfooter".to_vec()),
        t0 + Duration::from_millis(10),
    );
    assert!(!fx1.schedule_render);
    assert!(fx1.arm_resize_flush.is_some());
    assert!(inner.resize_hold_saw_blank);

    // 2) At t0 + 1215ms (past the 1200ms sparse hold cap), sparse output arrives ->
    //    hold expires, renders immediately, AND clears last_pty_resize_at + pre_resize_non_blank_rows!
    let fx2 = inner.apply_ws_inbound_at(
        WsInbound::Output(b"\x1b[2J\x1b[Hfooter2".to_vec()),
        t0 + RESIZE_HOLD_SPARSE_MAX_DURATION + Duration::from_millis(15),
    );
    assert!(fx2.schedule_render, "expired hold must render immediately");
    assert!(fx2.arm_resize_flush.is_none());
    assert!(!inner.resize_hold_saw_blank);
    assert_eq!(inner.last_pty_resize_at, None);
    assert_eq!(inner.pre_resize_non_blank_rows, 0);

    // 3) Immediately after expiry, another sparse chunk arrives ->
    //    MUST render immediately without re-entering a second hold!
    let fx3 = inner.apply_ws_inbound_at(
        WsInbound::Output(b"\x1b[2J\x1b[Hfooter3".to_vec()),
        t0 + RESIZE_HOLD_SPARSE_MAX_DURATION + Duration::from_millis(50),
    );
    assert!(
        fx3.schedule_render,
        "subsequent sparse chunk after cap expiry must NOT re-enter a second hold"
    );
    assert!(fx3.arm_resize_flush.is_none());
    assert!(!inner.resize_hold_saw_blank);
}

#[test]
fn native_shortcut_bindings_deserialize_normalize_and_filter_unsafe_combos() {
    assert_eq!(normalize_native_shortcut_key(" "), Some("Space".into()));
    assert_eq!(normalize_native_shortcut_key("enter"), Some("Enter".into()));
    assert_eq!(normalize_native_shortcut_key("f12"), Some("F12".into()));
    assert_eq!(normalize_native_shortcut_key("{"), Some("[".into()));
    assert_eq!(normalize_native_shortcut_key("+"), Some("=".into()));
    assert_eq!(normalize_native_shortcut_key("P"), Some("p".into()));
    assert_eq!(normalize_native_shortcut_key(""), None);

    let payload: NativeTerminalLayoutSync = serde_json::from_value(json!({
        "enabled": true,
        "overlayBlocked": false,
        "theme": "dark",
        "fontSize": 13.0,
        "slots": [],
        "shortcuts": [
            { "action": "jump_palette", "key": "J", "cmd": true, "ctrl": false, "alt": false, "shift": false },
            { "action": "prev_tab", "key": "{", "cmd": true, "ctrl": false, "alt": false, "shift": true },
            { "action": "toggle_zoom", "key": "enter", "cmd": true, "ctrl": false, "alt": false, "shift": true },
            { "action": "unsafe_ctrl_c", "key": "c", "cmd": false, "ctrl": true, "alt": false, "shift": false },
            { "action": "unsafe_bare_opt", "key": "[", "cmd": false, "ctrl": false, "alt": true, "shift": false },
            { "action": "unsafe_unmodified", "key": "k", "cmd": false, "ctrl": false, "alt": false, "shift": false },
            { "action": "ctrl_alt_custom", "key": "f5", "cmd": false, "ctrl": true, "alt": true, "shift": false },
            { "action": "duplicate_combo", "key": "j", "cmd": true, "ctrl": false, "alt": false, "shift": false }
        ]
    }))
    .expect("deserialize layout sync with shortcuts");

    let raw = payload.shortcuts.expect("shortcuts present");
    let normalized = normalize_native_shortcut_bindings(&raw);
    assert_eq!(
        normalized,
        vec![
            NativeShortcutBinding {
                action: "jump_palette".into(),
                key: "j".into(),
                cmd: true,
                ctrl: false,
                alt: false,
                shift: false,
            },
            NativeShortcutBinding {
                action: "prev_tab".into(),
                key: "[".into(),
                cmd: true,
                ctrl: false,
                alt: false,
                shift: true,
            },
            NativeShortcutBinding {
                action: "toggle_zoom".into(),
                key: "Enter".into(),
                cmd: true,
                ctrl: false,
                alt: false,
                shift: true,
            },
            NativeShortcutBinding {
                action: "ctrl_alt_custom".into(),
                key: "F5".into(),
                cmd: false,
                ctrl: true,
                alt: true,
                shift: false,
            },
        ]
    );

    let mgr = NativeTerminalManager::default();
    let (none_before, changed_none) = mgr.update_shortcuts(None);
    assert_eq!(none_before, None);
    assert!(!changed_none);

    let (first, changed1) = mgr.update_shortcuts(Some(&raw));
    assert!(changed1);
    assert_eq!(first.as_deref(), Some(normalized.as_slice()));

    // Identical update is deduplicated (changed = false).
    let (second, changed2) = mgr.update_shortcuts(Some(&raw));
    assert!(!changed2);
    assert_eq!(second, first);

    // Omitting shortcuts preserves the previously synced table.
    let (omitted, changed_omitted) = mgr.update_shortcuts(None);
    assert!(!changed_omitted);
    assert_eq!(omitted, first);
}

#[test]
fn compute_slot_local_cutouts_handles_y_flip_partial_overlap_cap_and_invalid_rects() {
    // Window content height = 800pt.
    // Terminal slot in CSS coords: x=220, y=64, w=980, h=736 -> AppKit rect: x=220, y=0, w=980, h=736.
    let content_h = 800.0;
    let slot_ak = css_rect_to_appkit_frame(content_h, 220.0, 64.0, 980.0, 736.0);
    assert_eq!(slot_ak.x, 220.0);
    assert_eq!(slot_ak.y, 0.0);
    assert_eq!(slot_ak.width, 980.0);
    assert_eq!(slot_ak.height, 736.0);

    // 1) Sidebar #sidebar-host-menu starts at CSS x=8, y=56, w=280, h=220 (extends 68pt into slot x=220..288,
    //    and overlaps slot vertically across CSS y=64..276 => AppKit y=524..744).
    //    Must preserve unclipped slot-relative coordinates (x < 0, top > slot_h) so edges crossing the
    //    terminal slot boundary stay flush/straight via masksToBounds while real outer corners stay rounded!
    let host_menu = NativeTerminalCutoutRect {
        x: 8.0,
        y: 56.0,
        width: 280.0,
        height: 220.0,
        radius: 12.0,
    };
    let local = compute_slot_local_cutouts(content_h, slot_ak, &[host_menu]);
    assert_eq!(
        local,
        vec![NativeCutoutRect {
            x: -212.0,
            y: 524.0,
            width: 280.0,
            height: 220.0,
            radius: 12.0,
        }]
    );
    assert!(local[0].x < 0.0, "crossing left edge must preserve negative slot-local x");

    // 2) Fully interior floating menu (#term-layout-menu) at CSS x=960, y=100, w=200, h=180
    //    -> AppKit y = 800 - 100 - 180 = 520; slot-local x = 960 - 220 = 740, y = 520 - 0 = 520.
    let layout_menu = NativeTerminalCutoutRect {
        x: 960.0,
        y: 100.0,
        width: 200.0,
        height: 180.0,
        radius: 30.0, // clamped to 24.0
    };
    let local_interior = compute_slot_local_cutouts(content_h, slot_ak, &[layout_menu]);
    assert_eq!(
        local_interior,
        vec![NativeCutoutRect {
            x: 740.0,
            y: 520.0,
            width: 200.0,
            height: 180.0,
            radius: 24.0,
        }]
    );

    // 3) Non-overlapping cutout completely inside sidebar (CSS x=8..200) is ignored.
    let sidebar_only = NativeTerminalCutoutRect {
        x: 8.0,
        y: 100.0,
        width: 192.0,
        height: 120.0,
        radius: 12.0,
    };
    assert!(compute_slot_local_cutouts(content_h, slot_ak, &[sidebar_only]).is_empty());

    // 4) Bottom-edge shadow padding extending past content_h preserves unclipped AppKit y < 0
    //    and full height so top corners stay aligned at y=20 while bottom edge clips straight at y=0.
    let bottom_clipped = NativeTerminalCutoutRect {
        x: 300.0,
        y: 780.0,
        width: 100.0,
        height: 40.0,
        radius: 12.0,
    };
    assert_eq!(
        compute_slot_local_cutouts(content_h, slot_ak, &[bottom_clipped]),
        vec![NativeCutoutRect {
            x: 80.0,
            y: -20.0,
            width: 100.0,
            height: 40.0,
            radius: 12.0,
        }]
    );

    // 5) Invalid / NaN / Inf / negative / zero-size cutouts are rejected cleanly.
    let invalid = vec![
        NativeTerminalCutoutRect { x: f64::NAN, y: 100.0, width: 50.0, height: 50.0, radius: 8.0 },
        NativeTerminalCutoutRect { x: 300.0, y: f64::INFINITY, width: 50.0, height: 50.0, radius: 8.0 },
        NativeTerminalCutoutRect { x: -5.0, y: 100.0, width: 50.0, height: 50.0, radius: 8.0 },
        NativeTerminalCutoutRect { x: 300.0, y: -1.0, width: 50.0, height: 50.0, radius: 8.0 },
        NativeTerminalCutoutRect { x: 300.0, y: 100.0, width: 0.0, height: 50.0, radius: 8.0 },
        NativeTerminalCutoutRect { x: 300.0, y: 100.0, width: 50.0, height: -10.0, radius: 8.0 },
    ];
    assert!(sanitize_overlay_cutouts(&invalid).is_empty());
    assert!(compute_slot_local_cutouts(content_h, slot_ak, &invalid).is_empty());

    // 6) Multiple overlapping cutouts are capped strictly at MAX_NATIVE_OVERLAY_CUTOUTS (16).
    let many: Vec<NativeTerminalCutoutRect> = (0..24)
        .map(|i| NativeTerminalCutoutRect {
            x: 240.0 + (i as f64) * 10.0,
            y: 100.0,
            width: 40.0,
            height: 40.0,
            radius: 8.0,
        })
        .collect();
    assert_eq!(sanitize_overlay_cutouts(&many).len(), MAX_NATIVE_OVERLAY_CUTOUTS);
    assert_eq!(
        compute_slot_local_cutouts(content_h, slot_ak, &many).len(),
        MAX_NATIVE_OVERLAY_CUTOUTS
    );
}

#[test]
fn layout_sync_deserializes_overlay_cutouts_with_defaults() {
    let omitted: NativeTerminalLayoutSync = serde_json::from_value(json!({
        "enabled": true,
        "overlayBlocked": false,
        "theme": "dark",
        "fontSize": 13.0,
        "slots": []
    }))
    .expect("deserialize layout sync without overlayCutouts");
    assert!(omitted.overlay_cutouts.is_empty());
    assert!(!omitted.overlay_dimmed, "overlayDimmed must default to false");
    assert!(!omitted.suspend_focus);

    let explicit: NativeTerminalLayoutSync = serde_json::from_value(json!({
        "enabled": true,
        "overlayBlocked": false,
        "overlayDimmed": true,
        "suspendFocus": true,
        "overlayCutouts": [
            { "x": 12.5, "y": 48.0, "width": 260.0, "height": 180.0, "radius": 12.0 },
            { "x": 400.0, "y": 60.0, "width": 180.0, "height": 90.0 }
        ],
        "theme": "light",
        "fontSize": 14.0,
        "slots": []
    }))
    .expect("deserialize layout sync with overlayCutouts");
    assert!(explicit.overlay_dimmed, "overlayDimmed=true must deserialize to true");
    assert!(explicit.suspend_focus);
    assert_eq!(
        explicit.overlay_cutouts,
        vec![
            NativeTerminalCutoutRect {
                x: 12.5,
                y: 48.0,
                width: 260.0,
                height: 180.0,
                radius: 12.0,
            },
            NativeTerminalCutoutRect {
                x: 400.0,
                y: 60.0,
                width: 180.0,
                height: 90.0,
                radius: 0.0,
            },
        ]
    );
}

#[test]
fn modal_overlay_dimmed_objc_and_host_contracts() {
    let manifest_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));

    let header = std::fs::read_to_string(
        manifest_dir.join("src/native_terminal/macos/metal_terminal_bridge.h"),
    )
    .expect("read metal_terminal_bridge.h");
    assert!(
        header.contains("void modelcat_metal_view_set_overlay_dimmed(void *view_ptr, bool dimmed);"),
        "C FFI header must declare modelcat_metal_view_set_overlay_dimmed"
    );

    let objc = std::fs::read_to_string(
        manifest_dir.join("src/native_terminal/macos/metal_terminal_view.m"),
    )
    .expect("read metal_terminal_view.m");
    assert!(objc.contains("BOOL _overlayDimmed;"));
    assert!(objc.contains("CALayer *_backdropDimLayer;"));
    assert!(objc.contains("_backdropDimLayer.zPosition = 1000.0;"));
    assert!(objc.contains("void modelcat_metal_view_set_overlay_dimmed(void *view_ptr, bool dimmed)"));

    let hit_test_start = objc.find("- (NSView *)hitTest:(NSPoint)point").expect("hitTest:");
    let hit_test_end = objc.find("- (BOOL)acceptsFirstResponder").expect("acceptsFirstResponder");
    let hit_test_body = &objc[hit_test_start..hit_test_end];
    assert!(
        hit_test_body.contains("_overlayDimmed"),
        "hitTest: must return nil when _overlayDimmed is YES"
    );

    let cursor_start = objc.find("- (void)cursorUpdate:(NSEvent *)event").expect("cursorUpdate:");
    let mouse_down_start = objc.find("- (void)mouseDown:(NSEvent *)event").expect("mouseDown:");
    let pointer_body = &objc[cursor_start..mouse_down_start];
    assert!(
        pointer_body.matches("_overlayDimmed").count() >= 3,
        "cursorUpdate:, mouseEntered:, and mouseMoved: must all bail when _overlayDimmed is YES"
    );

    let mod_rs =
        std::fs::read_to_string(manifest_dir.join("src/desktop/native_terminal/mod.rs"))
            .expect("read desktop/native_terminal/mod.rs");
    assert!(
        mod_rs.contains("let block_focus = has_floating_overlay || suspend_focus || overlay_dimmed;"),
        "desktop host must block Metal focus while overlay_dimmed is active"
    );
    assert!(
        mod_rs.matches("modelcat_metal_view_set_overlay_dimmed(").count() >= 4,
        "desktop host must wire modelcat_metal_view_set_overlay_dimmed in hide_all, create_slot, to_hide, and updates"
    );
}

#[test]
fn focus_suspended_flag_tracks_unfocus_and_resets_on_detach() {
    let mgr = NativeTerminalManager::default();
    assert!(!mgr.is_focus_suspended());
    mgr.set_focus_suspended(true);
    assert!(mgr.is_focus_suspended());
    mgr.set_focus_suspended(false);
    assert!(!mgr.is_focus_suspended());
    mgr.set_focus_suspended(true);
    mgr.detach_all();
    assert!(
        !mgr.is_focus_suspended(),
        "detach_all must clear focus_suspended so fresh views can receive focus"
    );
}

#[test]
fn should_suppress_render_at_enforces_visibility_live_resize_and_active_resize_hold() {
    let mut inner = make_slot_inner(100, 24);
    inner.replaying = false;

    let t0 = Instant::now();
    let full_tui: String = (1..=12)
        .map(|i| format!("\x1b[{i};1HRow {i:02} content"))
        .collect();
    let _ = inner.apply_ws_inbound_at(WsInbound::Output(full_tui.into_bytes()), t0);

    // Normal visible, idle slot renders freely.
    assert!(!inner.should_suppress_render_at(t0));

    // Hidden or live-resizing slot suppresses renders.
    inner.visible = false;
    assert!(inner.should_suppress_render_at(t0));
    inner.visible = true;
    inner.live_resizing = true;
    assert!(inner.should_suppress_render_at(t0));
    inner.live_resizing = false;
    assert!(!inner.should_suppress_render_at(t0));

    // Arm a post-resize blank hold -> should_suppress_render_at MUST return true during the hold
    // so in-flight 8ms-paced renders and passive focus/hover callbacks cannot flash blank white.
    let pre_rows = inner.grid.visible_non_blank_row_count();
    assert!(inner.apply_viewport_resize(68, 24));
    inner.note_pty_resize_sent_with_pre_rows(t0, pre_rows);
    let t_clear = t0 + Duration::from_millis(15);
    let _ = inner.apply_ws_inbound_at(WsInbound::Output(b"\x1b[2J\x1b[H".to_vec()), t_clear);
    assert!(
        inner.should_suppress_render_at(t_clear + Duration::from_millis(5)),
        "active sparse resize hold must suppress renders"
    );
    assert!(
        inner.should_suppress_render_at(t_clear + Duration::from_millis(600)),
        "active sparse resize hold must keep suppressing while waiting for slow TUI repaint"
    );

    // Once sparse cap expires, renders are no longer suppressed.
    assert!(
        !inner.should_suppress_render_at(
            t_clear + RESIZE_HOLD_SPARSE_MAX_DURATION + Duration::from_millis(1)
        ),
        "renders must resume after sparse hold cap settles"
    );

    // Real user input cancelling hold immediately unsuppresses rendering.
    assert!(inner.should_suppress_render_at(t_clear + Duration::from_millis(20)));
    assert!(inner.cancel_resize_hold());
    assert!(
        !inner.should_suppress_render_at(t_clear + Duration::from_millis(21)),
        "cancelling resize hold on user input must immediately allow renders"
    );
}

#[test]
fn preview_drawer_zero_flash_and_release_workflow_contracts() {
    let manifest_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let repo_root = manifest_dir
        .parent()
        .and_then(|p| p.parent())
        .expect("apps/seller -> repo root");

    // 1. metal_terminal_view.m: suppress orphaned mouseDragged:/mouseUp: after Cmd+Click link
    let objc = std::fs::read_to_string(
        manifest_dir.join("src/native_terminal/macos/metal_terminal_view.m"),
    )
    .expect("read metal_terminal_view.m");
    assert!(
        objc.contains("BOOL _consumedLinkClick;"),
        "ModelCatMetalTerminalView must declare _consumedLinkClick ivar"
    );
    let mouse_down_start = objc.find("- (void)mouseDown:(NSEvent *)event").expect("mouseDown:");
    let mouse_drag_start = objc.find("- (void)mouseDragged:(NSEvent *)event").expect("mouseDragged:");
    let mouse_up_start = objc.find("- (void)mouseUp:(NSEvent *)event").expect("mouseUp:");
    let right_down_start = objc.find("- (void)rightMouseDown:(NSEvent *)event").expect("rightMouseDown:");
    let mouse_down_body = &objc[mouse_down_start..mouse_drag_start];
    let mouse_drag_body = &objc[mouse_drag_start..mouse_up_start];
    let mouse_up_body = &objc[mouse_up_start..right_down_start];
    assert!(
        mouse_down_body.contains("_consumedLinkClick = NO;")
            && mouse_down_body.contains("_consumedLinkClick = YES;"),
        "mouseDown: must reset _consumedLinkClick and set YES on Cmd+Click link"
    );
    assert!(
        mouse_drag_body.contains("_consumedLinkClick"),
        "mouseDragged: must return early when _consumedLinkClick is YES"
    );
    assert!(
        mouse_up_body.contains("if (_consumedLinkClick)")
            && mouse_up_body.contains("_consumedLinkClick = NO;"),
        "mouseUp: must reset _consumedLinkClick and skip on_mouse_event"
    );

    // 2. slot.rs: dispatch_render_to_main_thread enforces active resize-hold
    let slot_rs =
        std::fs::read_to_string(manifest_dir.join("src/desktop/native_terminal/slot.rs"))
            .expect("read slot.rs");
    let dispatch_start = slot_rs
        .find("fn dispatch_render_to_main_thread")
        .expect("dispatch_render_to_main_thread");
    let render_now_start = slot_rs
        .find("pub(super) fn render_now_on_main_thread")
        .expect("render_now_on_main_thread");
    let dispatch_body = &slot_rs[dispatch_start..render_now_start];
    assert!(
        dispatch_body.contains("is_holding_resize_repaint_at")
            && dispatch_body.contains("should_suppress_render_at")
            && dispatch_body.contains("slot.is_holding_resize_repaint()"),
        "dispatch_render_to_main_thread must enforce resize-hold and re-schedule if hold ended concurrently"
    );

    // 3. callbacks.rs: passive on_focus and on_link_hover use render_if_not_holding_on_main_thread
    let callbacks_rs =
        std::fs::read_to_string(manifest_dir.join("src/desktop/native_terminal/callbacks.rs"))
            .expect("read callbacks.rs");
    let on_focus_start = callbacks_rs.find("pub extern \"C\" fn on_focus").expect("on_focus");
    let on_shortcut_start = callbacks_rs
        .find("pub extern \"C\" fn on_shortcut")
        .expect("on_shortcut");
    let on_focus_body = &callbacks_rs[on_focus_start..on_shortcut_start];
    assert!(
        on_focus_body.contains("slot.render_if_not_holding_on_main_thread()")
            && !on_focus_body.contains("slot.render_now_on_main_thread()"),
        "on_focus must respect active resize-hold"
    );
    let on_hover_start = callbacks_rs
        .find("pub extern \"C\" fn on_link_hover")
        .expect("on_link_hover");
    let on_peek_start = callbacks_rs
        .find("pub extern \"C\" fn on_paste_peek_action")
        .expect("on_paste_peek_action");
    let on_hover_body = &callbacks_rs[on_hover_start..on_peek_start];
    assert!(
        on_hover_body.contains("slot.render_if_not_holding_on_main_thread()")
            && !on_hover_body.contains("slot.render_now_on_main_thread()"),
        "on_link_hover must respect active resize-hold"
    );

    // 4. .github/workflows/release.yml: macos-15-intel removed, exact 3 --require-targets
    let release_yml = std::fs::read_to_string(repo_root.join(".github/workflows/release.yml"))
        .expect("read release.yml");
    assert!(
        !release_yml.contains("macos-15-intel"),
        "release.yml must not reference deprecated macos-15-intel runner"
    );
    assert!(
        !release_yml.contains("x86_64-apple-darwin"),
        "release.yml must not require or build x86_64-apple-darwin"
    );
    assert!(
        release_yml.contains(
            "--require-targets \"aarch64-apple-darwin,x86_64-unknown-linux-gnu,aarch64-unknown-linux-gnu\""
        ),
        "release.yml must require the exact 3 supported targets"
    );
}
