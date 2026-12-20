use super::ffi::{
    CELL_FLAG_BOLD, CELL_FLAG_LINK_HOVER, CELL_FLAG_SEARCH_CURRENT, CELL_FLAG_SEARCH_MATCH,
    CELL_FLAG_SELECTED, CELL_FLAG_WIDE, CELL_FLAG_WIDE_SPACER, CURSOR_SHAPE_BEAM,
};
use super::grid::TerminalGrid;
use super::input::{
    encode_key_event, encode_mouse_event, encode_paste, MouseButton, MouseEventKind, KEY_ENTER,
    KEY_ESCAPE, KEY_NONE, KEY_UP, MOD_ALT, MOD_CTRL, MOD_SHIFT,
};
use super::links::{
    classify_osc8_uri, extract_file_paths_in_line, find_file_path_at_offset, find_url_at_offset,
    strip_line_col_suffix, LinkTarget,
};
use super::palette::{pack_rgba, ThemeKind};
use super::selection::SelectionKind;
use super::ws_client::build_terminal_ws_url;
use super::{css_rect_to_appkit_frame, validate_loopback_control_url, AppKitRect};
use alacritty_terminal::term::TermMode;

#[test]
fn grid_feeds_truecolor_cjk_emoji_alt_screen_and_10k_scrollback() {
    let mut grid = TerminalGrid::new(40, 6, ThemeKind::Dark);

    // TrueColor fg (255, 128, 64) + bg (10, 20, 30) + CJK wide chars + multi-codepoint emoji
    grid.feed(b"\x1b[38;2;255;128;64m\x1b[48;2;10;20;30mA");
    grid.feed("中".as_bytes());
    grid.feed("\x1b[0m".as_bytes());
    // Combining acute accent e + U+0301 -> stored in extra_utf8
    grid.feed("e\u{0301}".as_bytes());

    let frame = grid.build_render_frame();
    assert_eq!(frame.cols, 40);
    assert_eq!(frame.rows, 6);
    assert_eq!(frame.bg_rgba, pack_rgba(0x14, 0x16, 0x18, 0xFF));

    // Cell 0: 'A' with TrueColor fg & bg
    let c0 = frame.cells[0];
    assert_eq!(c0.codepoint, 'A' as u32);
    assert_eq!(c0.fg_rgba, pack_rgba(255, 128, 64, 0xFF));
    assert_eq!(c0.bg_rgba, pack_rgba(10, 20, 30, 0xFF));

    // Cell 1 & 2: CJK wide char '中' + spacer
    let c1 = frame.cells[1];
    let c2 = frame.cells[2];
    assert_eq!(c1.codepoint, '中' as u32);
    assert_ne!(c1.flags & CELL_FLAG_WIDE, 0);
    assert_ne!(c2.flags & CELL_FLAG_WIDE_SPACER, 0);

    // Cell 3: combining cluster stored in extra_utf8
    let c3 = frame.cells[3];
    assert_eq!(c3.codepoint, 'e' as u32);
    assert!(c3.extra_len > 0);
    let extra_slice =
        &frame.extra_utf8[c3.extra_offset as usize..(c3.extra_offset as usize + c3.extra_len as usize)];
    assert_eq!(std::str::from_utf8(extra_slice).unwrap(), "e\u{0301}");

    // Alternate screen switch (move home and write ALT; exiting restores primary screen!)
    grid.feed(b"\x1b[?1049h\x1b[HALT");
    assert!(grid.is_alt_screen());
    let alt_frame = grid.build_render_frame();
    assert_eq!(alt_frame.cells[0].codepoint, 'A' as u32);
    assert_eq!(alt_frame.cells[1].codepoint, 'L' as u32);
    assert_eq!(alt_frame.cells[2].codepoint, 'T' as u32);
    grid.feed(b"\x1b[?1049l");
    assert!(!grid.is_alt_screen());
    // Primary screen restored with '中' at cell 1
    assert_eq!(grid.build_render_frame().cells[1].codepoint, '中' as u32);

    // 10,000-line scrollback retention & new-output indicator while scrolled up
    let mut bulk = String::new();
    for i in 0..10_050 {
        bulk.push_str(&format!("line-{i:05}\r\n"));
    }
    grid.feed(bulk.as_bytes());
    assert_eq!(grid.history_size(), 10_000);
    assert_eq!(grid.display_offset(), 0);

    grid.scroll_lines(20);
    assert_eq!(grid.display_offset(), 20);
    assert!(!grid.has_new_output());

    grid.feed(b"fresh output while scrolled up\r\n");
    assert!(grid.has_new_output());

    grid.scroll_to_bottom();
    assert_eq!(grid.display_offset(), 0);
    assert!(!grid.has_new_output());
}

#[test]
fn grid_handles_osc52_write_only_and_theme_color_queries() {
    let mut grid = TerminalGrid::new(40, 6, ThemeKind::Light);

    // OSC 11 background color query should answer with Light palette background (#f8f9fa)
    let ev = grid.feed(b"\x1b]11;?\x07");
    assert!(
        ev.pty_writes
            .iter()
            .any(|s| s.contains("rgb:f8f8/f9f9/fafa")),
        "expected light bg color reply, got: {:?}",
        ev.pty_writes
    );

    // OSC 52 write (base64("hello") = "aGVsbG8=")
    let ev_copy = grid.feed(b"\x1b]52;c;aGVsbG8=\x07");
    assert_eq!(ev_copy.clipboard_writes, vec!["hello".to_string()]);

    // OSC 52 read ("?") MUST be ignored (write-only security guardrail)
    let ev_read = grid.feed(b"\x1b]52;c;?\x07");
    assert!(ev_read.pty_writes.is_empty());
    assert!(ev_read.clipboard_writes.is_empty());
}

#[test]
fn kitty_keyboard_protocol_stack_and_input_encoding() {
    let mut grid = TerminalGrid::new(80, 24, ThemeKind::Dark);
    assert_eq!(grid.kitty_keyboard_flags(), 0);

    // Push Kitty mode 1 (DISAMBIGUATE_ESC_CODES)
    grid.feed(b"\x1b[>1u");
    assert_eq!(grid.kitty_keyboard_flags(), 1);
    assert!(grid.mode().contains(TermMode::DISAMBIGUATE_ESC_CODES));

    // Query Kitty mode -> responds with \x1b[?1u
    let query_ev = grid.feed(b"\x1b[?u");
    assert_eq!(query_ev.pty_writes, vec!["\x1b[?1u".to_string()]);

    let kitty_mode = grid.mode();

    // Shift+Enter under Kitty -> \x1b[13;2u
    assert_eq!(
        encode_key_event(KEY_ENTER, 0, MOD_SHIFT, kitty_mode),
        Some(b"\x1b[13;2u".to_vec())
    );
    // Option+[ under Kitty -> \x1b[91;3u
    assert_eq!(
        encode_key_event(KEY_NONE, '[' as u32, MOD_ALT, kitty_mode),
        Some(b"\x1b[91;3u".to_vec())
    );
    // Escape under Kitty -> \x1b[27u
    assert_eq!(
        encode_key_event(KEY_ESCAPE, 0, 0, kitty_mode),
        Some(b"\x1b[27u".to_vec())
    );
    // Chinese punctuation “ stays pure UTF-8 even while Kitty mode is active!
    assert_eq!(
        encode_key_event(KEY_NONE, '“' as u32, 0, kitty_mode),
        Some("“".as_bytes().to_vec())
    );

    // Pop Kitty stack -> back to 0
    grid.feed(b"\x1b[<u");
    assert_eq!(grid.kitty_keyboard_flags(), 0);

    let legacy_mode = grid.mode();
    // Shift+Enter without Kitty -> \x1b\r
    assert_eq!(
        encode_key_event(KEY_ENTER, 0, MOD_SHIFT, legacy_mode),
        Some(b"\x1b\r".to_vec())
    );
    // Option+[ without Kitty -> \x1b[
    assert_eq!(
        encode_key_event(KEY_NONE, '[' as u32, MOD_ALT, legacy_mode),
        Some(b"\x1b[".to_vec())
    );
    // Ctrl+C -> 0x03
    assert_eq!(
        encode_key_event(KEY_NONE, 'c' as u32, MOD_CTRL, legacy_mode),
        Some(vec![0x03])
    );

    // DECCKM app cursor
    grid.feed(b"\x1b[?1h");
    assert_eq!(
        encode_key_event(KEY_UP, 0, 0, grid.mode()),
        Some(b"\x1bOA".to_vec())
    );

    // Bracketed paste sanitizes embedded end sequence
    grid.feed(b"\x1b[?2004h");
    assert_eq!(
        encode_paste("a\nb\x1b[201~c", grid.mode()),
        b"\x1b[200~a\rbc\x1b[201~".to_vec()
    );

    // SGR mouse press/release
    grid.feed(b"\x1b[?1000h\x1b[?1006h");
    assert_eq!(
        encode_mouse_event(MouseEventKind::Press, MouseButton::Left, 4, 2, 0, grid.mode()),
        Some(b"\x1b[<0;5;3M".to_vec())
    );
    assert_eq!(
        encode_mouse_event(MouseEventKind::Release, MouseButton::Left, 4, 2, 0, grid.mode()),
        Some(b"\x1b[<0;5;3m".to_vec())
    );
}

#[test]
fn selection_extracts_wrapped_lines_and_cjk_cleanly() {
    let mut grid = TerminalGrid::new(10, 5, ThemeKind::Dark);
    // 14 chars wraps cleanly across row 0 (10 cols) and row 1 (4 cols)
    grid.feed("abcdefghij1234\r\n".as_bytes());
    grid.feed("你好World".as_bytes());

    // Select across wrapped line (row 0 col 0 -> row 1 col 3)
    grid.start_selection(0, 0, false, SelectionKind::Simple);
    grid.update_selection(3, 1, true);
    assert_eq!(grid.selected_text().as_deref(), Some("abcdefghij1234"));

    // Verify CELL_FLAG_SELECTED is set in render frame
    let frame = grid.build_render_frame();
    assert_ne!(frame.cells[0].flags & CELL_FLAG_SELECTED, 0);

    // Select CJK + ASCII line (row 2: 你(0..1) 好(2..3) W(4) o(5) r(6) l(7) d(8))
    grid.start_selection(0, 2, false, SelectionKind::Simple);
    grid.update_selection(8, 2, true);
    assert_eq!(grid.selected_text().as_deref(), Some("你好World"));

    // Triple-click line selection
    grid.start_selection(2, 2, false, SelectionKind::Lines);
    assert_eq!(grid.selected_text().as_deref(), Some("你好World\n"));
}

#[test]
fn incremental_search_spans_scrollback_and_viewport() {
    let mut grid = TerminalGrid::new(30, 4, ThemeKind::Dark);
    grid.feed(b"Alpha match one\r\n");
    grid.feed(b"filler line 1\r\n");
    grid.feed(b"filler line 2\r\n");
    grid.feed(b"filler line 3\r\n");
    grid.feed(b"filler line 4\r\n");
    grid.feed(b"filler line 5\r\n");
    grid.feed(b"second ALPHA here\r\n");
    grid.feed(b"bottom alpha!");

    assert!(grid.history_size() >= 4);

    // Case-insensitive search finds all 3 matches across scrollback + viewport
    assert!(grid.set_search_query("alpha"));
    assert_eq!(grid.search_match_count(), 3);
    assert_eq!(grid.search_current_index_one_based(), 3);

    // Frame highlights current match
    let frame = grid.build_render_frame();
    assert!(frame
        .cells
        .iter()
        .any(|c| (c.flags & CELL_FLAG_SEARCH_CURRENT) != 0));
    assert!(frame
        .cells
        .iter()
        .any(|c| (c.flags & CELL_FLAG_SEARCH_MATCH) != 0));

    // Step backward to match 2, then match 1 (in scrollback -> display_offset > 0!)
    assert!(grid.search_prev());
    assert_eq!(grid.search_current_index_one_based(), 2);
    assert!(grid.search_prev());
    assert_eq!(grid.search_current_index_one_based(), 1);
    assert!(grid.display_offset() > 0);

    // Step backward wraps to match 3, forward wraps back to match 1
    assert!(grid.search_prev());
    assert_eq!(grid.search_current_index_one_based(), 3);
    assert!(grid.search_next());
    assert_eq!(grid.search_current_index_one_based(), 1);

    grid.close_search();
    assert_eq!(grid.search_match_count(), 0);
}

#[test]
fn link_and_spaced_macos_file_path_detection() {
    let mut grid = TerminalGrid::new(100, 6, ThemeKind::Dark);

    // Row 0: OSC 8 hyperlink
    grid.feed(b"\x1b]8;;https://modelcat.dev/guide\x1b\\Open Guide\x1b]8;;\x1b\\\r\n");
    // Row 1: Plain URL with trailing punctuation
    grid.feed(b"Visit (https://example.com/a(b)/c), please.\r\n");
    // Row 2: Spaced macOS external SSD path with :line:col
    grid.feed(b"Error at /Volumes/Lexar SSD/Dev/modelcat/repo/apps/seller/src/desktop.rs:42:5 failed\r\n");
    // Row 3: Relative file path with line
    grid.feed(b"see src/native_terminal/grid.rs:120 now");

    // 1. OSC 8 detection + hover flag
    let osc8 = grid.detect_link_at(3, 0).expect("osc8 link");
    assert_eq!(
        osc8.target,
        LinkTarget::Url("https://modelcat.dev/guide".into())
    );
    assert!(grid.update_hover_link(3, 0, true));
    let frame = grid.build_render_frame();
    assert_ne!(frame.cells[3].flags & CELL_FLAG_LINK_HOVER, 0);

    // 2. Plain URL with balanced parentheses
    let url = grid.detect_link_at(15, 1).expect("plain url");
    assert_eq!(
        url.target,
        LinkTarget::Url("https://example.com/a(b)/c".into())
    );

    // 3. Spaced macOS file path
    let spaced = grid.detect_link_at(22, 2).expect("spaced macOS path");
    assert_eq!(
        spaced.target,
        LinkTarget::File("/Volumes/Lexar SSD/Dev/modelcat/repo/apps/seller/src/desktop.rs:42:5".into())
    );

    // 4. Relative path
    let rel = grid.detect_link_at(12, 3).expect("relative path");
    assert_eq!(
        rel.target,
        LinkTarget::File("src/native_terminal/grid.rs:120".into())
    );

    // Direct string parser checks
    let line = "open \"/Volumes/Lexar SSD/My Notes/test.md\" or ~/Projects/app/main.rs:9";
    let quoted = find_file_path_at_offset(line, 18).expect("quoted spaced path");
    assert_eq!(quoted.2, "/Volumes/Lexar SSD/My Notes/test.md");
    let home = find_file_path_at_offset(line, 52).expect("home path");
    assert_eq!(home.2, "~/Projects/app/main.rs:9");
    let url_direct = find_url_at_offset("url: https://foo.bar/x?a=1.", 10).expect("url");
    assert_eq!(url_direct.2, "https://foo.bar/x?a=1");
}

#[test]
fn appkit_flipped_coordinate_conversion() {
    // Window height 800, CSS top=100, height=500 -> AppKit bottom-up y = 800 - 100 - 500 = 200
    assert_eq!(
        css_rect_to_appkit_frame(800.0, 240.0, 100.0, 600.0, 500.0),
        AppKitRect {
            x: 240.0,
            y: 200.0,
            width: 600.0,
            height: 500.0,
        }
    );
    // Clamps overflow / negative dimensions safely
    assert_eq!(
        css_rect_to_appkit_frame(400.0, 10.0, 350.0, -5.0, 100.0),
        AppKitRect {
            x: 10.0,
            y: 0.0,
            width: 0.0,
            height: 100.0,
        }
    );
}

#[test]
fn loopback_control_url_validation_rejects_non_loopback() {
    assert_eq!(
        validate_loopback_control_url("http://127.0.0.1:9090/").unwrap(),
        "http://127.0.0.1:9090"
    );
    assert_eq!(
        validate_loopback_control_url("http://localhost:8080").unwrap(),
        "http://localhost:8080"
    );
    assert_eq!(
        validate_loopback_control_url("http://[::1]:9090").unwrap(),
        "http://[::1]:9090"
    );
    assert_eq!(
        build_terminal_ws_url("http://127.0.0.1:9090", "sess-1", None).unwrap(),
        "ws://127.0.0.1:9090/api/terminal/sessions/sess-1/ws"
    );
    assert_eq!(
        build_terminal_ws_url("http://127.0.0.1:9090", "sess-1", Some("tok 1")).unwrap(),
        "ws://127.0.0.1:9090/api/terminal/sessions/sess-1/ws?ticket=tok%201"
    );

    // Reject remote hosts, LAN IPs, credentials, and bad schemes
    assert!(validate_loopback_control_url("http://192.168.1.10:9090").is_err());
    assert!(validate_loopback_control_url("https://example.com").is_err());
    assert!(validate_loopback_control_url("http://0.0.0.0:9090").is_err());
    assert!(validate_loopback_control_url("http://user:pass@127.0.0.1:9090").is_err());
    assert!(validate_loopback_control_url("file:///etc/passwd").is_err());
    assert!(validate_loopback_control_url("").is_err());
}

#[test]
fn server_vt_snapshot_to_client_metal_grid_round_trip_smoke() {
    // End-to-end integration smoke test across Track 1 (server VtScreen snapshot) ->
    // Track 2 (client TerminalGrid + Metal C-ABI frame + hover link idempotency + search).
    let mut server_vt = crate::embedded_terminal::vt_screen::VtScreen::new(80, 24);
    server_vt.feed_bytes(
        concat!(
            "\x1b[38;2;255;128;64m\x1b[1mModelCat 原生终端\x1b[0m\r\n",
            "See \x1b]8;;https://modelcat.dev/docs\x1b\\docs\x1b]8;;\x1b\\ and /Volumes/Lexar SSD/Dev/test.rs\r\n",
            "\x1b[6 q", // steady beam cursor
            "prompt> "
        )
        .as_bytes(),
    );

    let snapshot = server_vt.serialize_ansi_snapshot();
    assert!(!snapshot.is_empty(), "server VT snapshot must be non-empty");

    let mut client_grid = TerminalGrid::new(80, 24, ThemeKind::Dark);
    let events = client_grid.feed(&snapshot);
    assert!(events.had_output);
    assert!(
        events.clipboard_writes.is_empty(),
        "snapshot replay must never emit OSC 52 clipboard writes"
    );

    let frame = client_grid.build_render_frame();
    assert_eq!(frame.cols, 80);
    assert_eq!(frame.rows, 24);
    assert_eq!(frame.cursor_row, 2);
    assert_eq!(frame.cursor_col, 8);
    assert_eq!(frame.cursor_shape, CURSOR_SHAPE_BEAM);
    assert!(frame.cursor_visible);

    // Row 0: truecolor orange bold "ModelCat 原生终端"
    let first_cell = frame.cells[0];
    assert_eq!(first_cell.codepoint, 'M' as u32);
    assert_eq!(first_cell.fg_rgba, 0xFF8040FF);
    assert_ne!(first_cell.flags & CELL_FLAG_BOLD, 0);

    // Wide CJK glyph '原' at col 9 + wide spacer at col 10
    assert_eq!(frame.cells[9].codepoint, '原' as u32);
    assert_ne!(frame.cells[9].flags & CELL_FLAG_WIDE, 0);
    assert_ne!(frame.cells[10].flags & CELL_FLAG_WIDE_SPACER, 0);

    // Hover link detection: OSC 8 link on row 1 col 5, and repeated hover reports changed=false (0% GPU redraw!)
    let (is_link_1, changed_1) = client_grid.update_hover_link_checked(5, 1, true);
    assert!(is_link_1 && changed_1);
    let (is_link_2, changed_2) = client_grid.update_hover_link_checked(5, 1, true);
    assert!(is_link_2 && !changed_2);
    let (is_link_3, changed_3) = client_grid.update_hover_link_checked(5, 1, false);
    assert!(!is_link_3 && changed_3);
    let (is_link_4, changed_4) = client_grid.update_hover_link_checked(5, 1, false);
    assert!(!is_link_4 && !changed_4);

    // Search round-trip on replayed content
    assert!(client_grid.set_search_query("原生终端"));
    assert_eq!(client_grid.search_match_count(), 1);
}

#[test]
fn grid_flushes_expired_synchronized_update_buffer() {
    let mut grid = TerminalGrid::new(40, 4, ThemeKind::Dark);

    // Begin ?2026h synchronized update without closing ?2026l.
    let ev1 = grid.feed(b"\x1b[?2026hSYNC_FLUSH_OK");
    assert!(ev1.had_output);
    // While within the 150ms sync window, text is still buffered inside vte's sync buffer.
    let buffered_frame = grid.build_render_frame();
    assert_eq!(
        buffered_frame.cells[0].codepoint, ' ' as u32,
        "unclosed ?2026h frame should be buffered before 150ms timeout"
    );

    // Wait past vte's 150ms SYNC_UPDATE_TIMEOUT, then feed an empty slice (or next chunk).
    std::thread::sleep(std::time::Duration::from_millis(180));
    let ev2 = grid.feed(b"");
    assert!(
        ev2.had_output,
        "flushing an expired ?2026h sync buffer must report had_output=true"
    );

    let flushed_frame = grid.build_render_frame();
    let row0: String = (0..13)
        .filter_map(|c| char::from_u32(flushed_frame.cells[c].codepoint))
        .collect();
    assert_eq!(row0, "SYNC_FLUSH_OK");
}

#[test]
fn classify_osc8_uri_strips_fragments_queries_and_line_suffixes() {
    assert_eq!(
        classify_osc8_uri(
            "file:///Users/bytedance/proj/classification/dal/internal/modelhttp/limit.go#L35-L56"
        ),
        Some(LinkTarget::File(
            "/Users/bytedance/proj/classification/dal/internal/modelhttp/limit.go".into()
        ))
    );
    assert_eq!(
        classify_osc8_uri("file:///Users/bytedance/proj/limit.go#L35"),
        Some(LinkTarget::File("/Users/bytedance/proj/limit.go".into()))
    );
    assert_eq!(
        classify_osc8_uri("file:///Users/bytedance/proj/limit.go?foo=bar"),
        Some(LinkTarget::File("/Users/bytedance/proj/limit.go".into()))
    );
    assert_eq!(
        classify_osc8_uri("file:///Users/bytedance/proj/limit.go?foo=bar#L35-L56"),
        Some(LinkTarget::File("/Users/bytedance/proj/limit.go".into()))
    );
    assert_eq!(
        classify_osc8_uri("file:///Users/bytedance/proj/limit.go:35-56"),
        Some(LinkTarget::File("/Users/bytedance/proj/limit.go".into()))
    );
    assert_eq!(
        classify_osc8_uri("file:///Users/bytedance/proj/limit.go:35:10"),
        Some(LinkTarget::File("/Users/bytedance/proj/limit.go".into()))
    );
    assert_eq!(
        classify_osc8_uri("file:///Users/bytedance/proj/limit.go:35:10-56:20"),
        Some(LinkTarget::File("/Users/bytedance/proj/limit.go".into()))
    );
    assert_eq!(
        classify_osc8_uri("file://localhost/tmp/a%20b.rs#L10-L20"),
        Some(LinkTarget::File("/tmp/a b.rs".into()))
    );
    assert_eq!(
        classify_osc8_uri("FILE://LOCALHOST/tmp//sub/../a%20b.rs?x=1#L10"),
        Some(LinkTarget::File("/tmp/a b.rs".into()))
    );
    // Percent-encoded literal `#` in filename stays intact while trailing `#L5` fragment is stripped.
    assert_eq!(
        classify_osc8_uri("file:///tmp/note%231.md#L5"),
        Some(LinkTarget::File("/tmp/note#1.md".into()))
    );
    // Reject null bytes, remote hosts, and bare root.
    assert_eq!(classify_osc8_uri("file:///tmp/evil%00.rs"), None);
    assert_eq!(classify_osc8_uri("file://evil.example.com/etc/passwd"), None);
    assert_eq!(classify_osc8_uri("file:///"), None);
    // HTTP(S) URLs remain LinkTarget::Url.
    assert_eq!(
        classify_osc8_uri("https://modelcat.dev/docs#install"),
        Some(LinkTarget::Url("https://modelcat.dev/docs#install".into()))
    );
}

#[test]
fn strip_line_col_suffix_handles_colon_and_hash_ranges() {
    let cases = [
        ("src/limit.go:35", "src/limit.go"),
        ("src/limit.go:35:10", "src/limit.go"),
        ("src/limit.go:35-56", "src/limit.go"),
        ("src/limit.go:35:10-56:20", "src/limit.go"),
        ("src/limit.go:35:10-56", "src/limit.go"),
        ("src/limit.go:35-56:20", "src/limit.go"),
        ("src/limit.go#L35", "src/limit.go"),
        ("src/limit.go#L35-L56", "src/limit.go"),
        ("src/limit.go#L35C1", "src/limit.go"),
        ("src/limit.go#L35C1-L56C20", "src/limit.go"),
        ("src/limit.go#35", "src/limit.go"),
        ("src/limit.go#35-56", "src/limit.go"),
        ("README.md#overview", "README.md#overview"),
        ("src/limit.go", "src/limit.go"),
    ];
    for (input, expected) in cases {
        assert_eq!(
            strip_line_col_suffix(input),
            expected,
            "strip_line_col_suffix({input:?})"
        );
    }
}

#[test]
fn find_file_path_at_offset_supports_ranges_anchors_and_cjk_punctuation() {
    let line = "已有的：classification/dal/internal/modelhttp/limit.go:35-56、classification/dal/model_limiter/window.lua#L10-L20）";
    let offset_colon = line.find("limit.go").unwrap();
    let hit1 = find_file_path_at_offset(line, offset_colon).expect("colon range path");
    assert_eq!(hit1.2, "classification/dal/internal/modelhttp/limit.go:35-56");

    let offset_hash = line.find("window.lua").unwrap();
    let hit2 = find_file_path_at_offset(line, offset_hash).expect("hash range path");
    assert_eq!(hit2.2, "classification/dal/model_limiter/window.lua#L10-L20");
}

#[test]
fn extract_file_paths_in_line_matches_real_world_cjk_lines_without_false_positives() {
    let line1 = "已有的模型实例配额限流：classification/dal/model_limiter/limiter.go、classification/dal/model_limiter/window.lua、classification/dal/tcc/model_rate_limit.go 及调用点 classification/dal/internal/modelhttp/limit.go:35-56 — 在发往下游模型 HTTP";
    let line2 = "trustlayer/internal/domain/tpm/limiter.go 与 trustlayer/internal/domain/tpm/redis_lua.go（对应设计文档 trustlayer/docs/plans/2026-09-21-moderatev2-tpm-limit/spec.md）";

    let mut all = extract_file_paths_in_line(line1);
    all.extend(extract_file_paths_in_line(line2));

    assert_eq!(
        all,
        vec![
            "classification/dal/model_limiter/limiter.go",
            "classification/dal/model_limiter/window.lua",
            "classification/dal/tcc/model_rate_limit.go",
            "classification/dal/internal/modelhttp/limit.go",
            "trustlayer/internal/domain/tpm/limiter.go",
            "trustlayer/internal/domain/tpm/redis_lua.go",
            "trustlayer/docs/plans/2026-09-21-moderatev2-tpm-limit/spec.md",
        ]
    );

    // Quoted spaces, /Volumes/<Name>/..., ~/..., ./..., ../..., inline file:// URI
    let mixed = concat!(
        "检查 \"/Volumes/Lexar SSD/My Notes/test.md\"、",
        "/Volumes/Lexar SSD/Dev/modelcat/repo/apps/seller/src/desktop.rs:42:5、",
        "~/Projects/app/main.rs#L9-L15、",
        "./scripts/deploy.sh、../config/settings.yaml、",
        "file:///Users/bytedance/proj/a%20b.go#L35-L56"
    );
    assert_eq!(
        extract_file_paths_in_line(mixed),
        vec![
            "/Volumes/Lexar SSD/My Notes/test.md",
            "/Volumes/Lexar SSD/Dev/modelcat/repo/apps/seller/src/desktop.rs",
            "~/Projects/app/main.rs",
            "./scripts/deploy.sh",
            "../config/settings.yaml",
            "/Users/bytedance/proj/a b.go",
        ]
    );

    // False positive checks: URLs, versions, decimals, emails, dotted identifiers, HTTP/1.1, read/write
    let noise = "See https://example.com/a/b.go http://127.0.0.1:8080/api/v1/x.json v0.3.1 12.3s 0.5ms user@foo.com foo.bar obj.method HTTP/1.1 read/write 2026/09/21 console.log";
    assert!(
        extract_file_paths_in_line(noise).is_empty(),
        "unexpected false positives: {:?}",
        extract_file_paths_in_line(noise)
    );
}

#[test]
fn search_recompute_throttles_under_rapid_flood_and_flushes_on_interval_or_step() {
    use super::grid::SEARCH_RECOMPUTE_MIN_INTERVAL;
    use std::time::{Duration, Instant};

    let mut grid = TerminalGrid::new(40, 10, ThemeKind::Dark);
    grid.feed(b"needle initial\r\n");
    assert!(grid.set_search_query("needle"));
    assert_eq!(grid.search_match_count(), 1);
    assert!(!grid.is_search_dirty());

    let t0 = Instant::now();
    // Rapid burst of 20 chunks within 20ms (< 150ms): must defer search recompute and mark dirty.
    for i in 0..20u64 {
        grid.feed_at(b"needle burst\r\n", t0 + Duration::from_millis(i));
    }
    assert!(
        grid.is_search_dirty(),
        "rapid flood with open search must defer recompute and mark search_dirty"
    );
    assert_eq!(
        grid.search_match_count(),
        1,
        "deferred flood chunks inside 150ms window must not rescan on every chunk"
    );
    assert!(
        !grid.flush_search_if_due_at(t0 + Duration::from_millis(50)),
        "flush_search_if_due_at before interval must remain throttled"
    );

    // Once the 150ms interval elapses, flush_search_if_due_at recomputes all 21 matches cleanly.
    assert!(grid.flush_search_if_due_at(t0 + SEARCH_RECOMPUTE_MIN_INTERVAL + Duration::from_millis(1)));
    assert!(!grid.is_search_dirty());
    assert_eq!(grid.search_match_count(), 21);

    // Explicit user stepping (`search_next`) must flush immediately even inside the throttle window.
    let t1 = t0 + SEARCH_RECOMPUTE_MIN_INTERVAL + Duration::from_millis(5);
    grid.feed_at(b"needle latest\r\n", t1);
    assert!(grid.is_search_dirty());
    assert_eq!(grid.search_match_count(), 21);
    assert!(grid.search_next());
    assert!(!grid.is_search_dirty());
    assert_eq!(grid.search_match_count(), 22);
}
