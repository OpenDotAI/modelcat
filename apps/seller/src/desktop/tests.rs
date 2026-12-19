use super::host_commands::{validate_clipboard_write_text, MAX_CLIPBOARD_WRITE_BYTES};
use super::menu_bar::{
    close_action, format_egress_menu_label, format_runtime_status_label,
    format_terminal_menu_label, load_window_behavior, save_window_behavior, CloseAction,
    MenuBarState, MenuBarStatusSnapshot, WindowBehavior, WINDOW_BEHAVIOR_FILE,
};
use super::platform_ui::{
    classify_webview_navigation, is_internal_workspace_url, should_open_url_externally_with_flags,
    validate_external_http_url, WebviewNavigationDecision,
};
use super::{is_tauri_shell_url, PendingFullscreenHide};

fn unique_test_dir(label: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!("modelcat-desktop-{label}-{}", uuid::Uuid::new_v4()))
}

#[test]
fn validate_external_http_url_allows_only_http_and_https() {
    assert_eq!(
        validate_external_http_url("  https://github.com/OpenDotAI/modelcat  ")
            .unwrap()
            .as_str(),
        "https://github.com/OpenDotAI/modelcat"
    );
    assert_eq!(
        validate_external_http_url("http://127.0.0.1:3000/test")
            .unwrap()
            .as_str(),
        "http://127.0.0.1:3000/test"
    );

    for rejected in [
        "",
        "   ",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "ssh://root@example.com",
        "ftp://example.com/file",
        "not a url",
        "http://127.0.0.1:29137/?desktop=1&embedded=1&ssh=1&page=terminal&theme=light#token=deadbeef",
        "http://127.0.0.1:19701/#token=secret",
        "https://vps.example.com/?embedded=1&page=terminal",
    ] {
        assert!(
            validate_external_http_url(rejected).is_err(),
            "expected rejection for {rejected:?}"
        );
    }
}

#[test]
fn classify_webview_navigation_allows_app_and_active_origins_and_never_opens_loopback_or_tokens() {
    let url = |s: &str| tauri::Url::parse(s).unwrap();

    // App shell & blank iframe unload are always allowed in-webview.
    assert_eq!(
        classify_webview_navigation(&url("tauri://localhost/vm.html"), |_| false, None),
        WebviewNavigationDecision::Allow
    );
    assert_eq!(
        classify_webview_navigation(&url("about:blank"), |_| false, None),
        WebviewNavigationDecision::Allow
    );

    // Allowed active SSH origin loads in-webview even with embedded=1 and #token=...
    let ssh_guest = url(
        "http://127.0.0.1:29137/?desktop=1&embedded=1&ssh=1&page=terminal&theme=light#token=0123456789abcdef",
    );
    assert_eq!(
        classify_webview_navigation(
            &ssh_guest,
            |origin| origin == "http://127.0.0.1:29137",
            None
        ),
        WebviewNavigationDecision::Allow
    );

    // Disallowed SSH / loopback / embedded / tokenized URLs MUST be denied silently (NEVER OpenExternal).
    for silent_deny in [
        "http://127.0.0.1:29137/?desktop=1&embedded=1&ssh=1&page=terminal&theme=light#token=abc",
        "http://127.0.0.1:29137/",
        "http://localhost:19701/?desktop=1&embedded=1",
        "http://sub.localhost:19701/terminal",
        "http://[::1]:19701/?desktop=1&embedded=1#token=abc",
        "https://127.0.0.1:19701/api/status",
        "https://localhost/market",
        "https://[::ffff:127.0.0.1]:19701/",
        "https://0.0.0.0:19701/",
        "https://example.com/?embedded=1",
        "https://example.com/?desktop=1",
        "https://example.com/#token=secret",
        "https://example.com/#foo=1&token=secret",
        "https://example.com/?token=secret",
        "http://example.com/plain-http",
    ] {
        assert_eq!(
            classify_webview_navigation(&url(silent_deny), |_| false, None),
            WebviewNavigationDecision::DenySilently,
            "expected DenySilently for {silent_deny}"
        );
    }

    // Legitimate external HTTPS URLs (including token.opendot.pro!) open externally.
    for external in [
        "https://token.opendot.pro/market?view=account&tab=wallet",
        "https://token.opendot.pro/market?view=buyer&tab=egress",
        "https://claude.ai/oauth/authorize?client_id=abc&response_type=code&state=xyz",
        "https://accounts.google.com/o/oauth2/v2/auth?scope=openid",
    ] {
        assert_eq!(
            classify_webview_navigation(&url(external), |_| false, None),
            WebviewNavigationDecision::OpenExternal,
            "expected OpenExternal for {external}"
        );
        assert!(
            !is_internal_workspace_url(&url(external)),
            "external URL must not be treated as internal workspace URL: {external}"
        );
    }

    // Legacy VM origin is allowed only when legacy_vm_port matches.
    assert_eq!(
        classify_webview_navigation(
            &url("http://127.0.0.1:19701/?desktop=1&embedded=1"),
            |_| false,
            Some(19701)
        ),
        WebviewNavigationDecision::Allow
    );
    assert_eq!(
        classify_webview_navigation(
            &url("http://127.0.0.1:19701/?desktop=1&embedded=1"),
            |_| false,
            Some(19702)
        ),
        WebviewNavigationDecision::DenySilently
    );

    // Debug OAuth preview fixture opens externally only when debug_assertions && MODELCAT_OAUTH_PREVIEW.
    let fixture = url("http://claude-oauth.fixture.invalid/authorize?client_id=test&state=123");
    assert!(should_open_url_externally_with_flags(&fixture, true, true));
    assert!(!should_open_url_externally_with_flags(&fixture, false, true));
    assert!(!should_open_url_externally_with_flags(&fixture, true, false));
}

#[test]
fn window_behavior_defaults_on_when_missing_or_corrupt() {
    let dir = unique_test_dir("window-behavior-defaults");
    let path = dir.join(WINDOW_BEHAVIOR_FILE);

    assert!(load_window_behavior(&path).keep_in_menu_bar);

    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(&path, b"{not-valid-json").unwrap();
    assert!(load_window_behavior(&path).keep_in_menu_bar);

    std::fs::write(&path, b"{}").unwrap();
    assert!(load_window_behavior(&path).keep_in_menu_bar);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn window_behavior_round_trips_off_and_on() {
    let dir = unique_test_dir("window-behavior-roundtrip");
    let path = dir.join(WINDOW_BEHAVIOR_FILE);

    save_window_behavior(
        &path,
        WindowBehavior {
            keep_in_menu_bar: false,
        },
    )
    .unwrap();
    assert_eq!(
        load_window_behavior(&path),
        WindowBehavior {
            keep_in_menu_bar: false
        }
    );

    save_window_behavior(
        &path,
        WindowBehavior {
            keep_in_menu_bar: true,
        },
    )
    .unwrap();
    assert_eq!(
        load_window_behavior(&path),
        WindowBehavior {
            keep_in_menu_bar: true
        }
    );

    let state = MenuBarState::default();
    assert!(state.set_keep_in_menu_bar(false).is_err());
    assert!(state.keep_in_menu_bar());

    assert!(state.configure_path(path.clone()));
    state.set_keep_in_menu_bar(false).unwrap();
    assert!(!state.keep_in_menu_bar());

    let reloaded = MenuBarState::default();
    assert!(!reloaded.configure_path(path.clone()));
    assert!(!reloaded.keep_in_menu_bar());

    reloaded.set_keep_in_menu_bar(true).unwrap();
    assert!(reloaded.keep_in_menu_bar());
    assert!(load_window_behavior(&path).keep_in_menu_bar);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn close_action_matches_platform_and_menu_bar_preference() {
    assert_eq!(close_action(true, true), CloseAction::HideAccessory);
    assert_eq!(close_action(false, true), CloseAction::HideKeepDock);
    assert_eq!(close_action(true, false), CloseAction::Quit);
    assert_eq!(close_action(false, false), CloseAction::Quit);
}

#[test]
fn format_runtime_status_label_covers_local_ssh_remote_and_stopped_states() {
    assert_eq!(format_runtime_status_label(false, None, None), "未启动");
    assert_eq!(
        format_runtime_status_label(true, None, None),
        "运行中（本机）"
    );
    assert_eq!(
        format_runtime_status_label(true, None, Some("   ")),
        "运行中（本机）"
    );
    assert_eq!(
        format_runtime_status_label(true, None, Some("东京 VPS")),
        "运行中（东京 VPS）"
    );
    assert_eq!(
        format_runtime_status_label(true, Some("Mac mini"), None),
        "运行中（SSH: Mac mini）"
    );
    assert_eq!(
        format_runtime_status_label(false, Some("Mac mini"), None),
        "已断开（SSH: Mac mini）"
    );
    // SSH host takes precedence over local/remote label when active.
    assert_eq!(
        format_runtime_status_label(true, Some("  BuildBox  "), Some("东京 VPS")),
        "运行中（SSH: BuildBox）"
    );
}

#[test]
fn format_terminal_menu_label_prioritizes_blocked_then_working_then_done_then_count() {
    assert_eq!(format_terminal_menu_label(0, 0, 0, 0), "打开终端");
    assert_eq!(format_terminal_menu_label(3, 0, 0, 0), "打开终端（3）");
    assert_eq!(
        format_terminal_menu_label(3, 0, 0, 2),
        "打开终端（2 已完成）"
    );
    assert_eq!(
        format_terminal_menu_label(3, 0, 1, 2),
        "打开终端（1 运行中）"
    );
    assert_eq!(
        format_terminal_menu_label(3, 2, 1, 1),
        "打开终端（2 待确认）"
    );
    assert_eq!(
        format_terminal_menu_label(0, 1, 0, 0),
        "打开终端（1 待确认）"
    );
}

#[test]
fn format_egress_menu_label_and_snapshot_dedup_behave_cleanly() {
    assert_eq!(format_egress_menu_label(false), "固定出口");
    assert_eq!(format_egress_menu_label(true), "固定出口（已开启）");

    let state = MenuBarState::default();
    let initial = MenuBarStatusSnapshot::default();
    assert!(!state.update_status_snapshot(initial));

    let running = MenuBarStatusSnapshot {
        running: true,
        terminal_count: 2,
        terminal_working_count: 1,
        egress_active: true,
        ..MenuBarStatusSnapshot::default()
    };
    assert!(state.update_status_snapshot(running.clone()));
    assert!(!state.update_status_snapshot(running.clone()));
    assert_eq!(state.status_snapshot(), running);
}

#[test]
fn is_tauri_shell_url_matches_macos_and_windows_shell_origins() {
    let url = |s: &str| tauri::Url::parse(s).unwrap();
    assert!(is_tauri_shell_url(&url("tauri://localhost/vm.html")));
    assert!(is_tauri_shell_url(&url("tauri://localhost/vm.html?page=terminal")));
    assert!(is_tauri_shell_url(&url("http://tauri.localhost/vm.html")));
    assert!(is_tauri_shell_url(&url("https://tauri.localhost/vm.html")));
    assert!(!is_tauri_shell_url(&url("http://127.0.0.1:19701/")));
    assert!(!is_tauri_shell_url(&url("https://example.com/")));
}

#[test]
fn pending_fullscreen_hide_deduplicates_completes_and_cancels_cleanly() {
    let state = PendingFullscreenHide::default();

    // First begin allocates generation 1 and marks started=true.
    assert!(!state.is_pending());
    let (gen1, started1) = state.begin_or_reuse();
    assert_eq!(gen1, 1);
    assert!(started1);
    assert!(state.is_pending());

    // Rapid second Cmd+W while exit animation is still running reuses gen1 without re-toggling.
    let (gen1_again, started_again) = state.begin_or_reuse();
    assert_eq!(gen1_again, gen1);
    assert!(!started_again);
    assert!(state.is_pending());

    // Mismatched generation does not complete or clear pending state.
    assert!(!state.complete_if_matches(gen1 + 1));
    assert!(state.is_pending());

    // Exact generation completes once and clears pending state.
    assert!(state.complete_if_matches(gen1));
    assert!(!state.is_pending());
    assert!(!state.complete_if_matches(gen1));

    // Cancellation (e.g. show_main_window during animation) invalidates late callbacks.
    let (gen2, started2) = state.begin_or_reuse();
    assert_eq!(gen2, 2);
    assert!(started2);
    assert!(state.cancel());
    assert!(!state.cancel());
    assert!(!state.complete_if_matches(gen2));
}

#[test]
fn validate_clipboard_write_text_enforces_non_empty_and_size_limit() {
    assert!(validate_clipboard_write_text("").is_err());

    // ASCII, multiline, CJK, emoji, and embedded NUL bytes within limit are allowed.
    assert!(validate_clipboard_write_text("hello world").is_ok());
    assert!(validate_clipboard_write_text("你好，ModelCat 🐱\n第二行\r\n\t缩进").is_ok());
    assert!(validate_clipboard_write_text("before\0after").is_ok());

    let exact_max = "a".repeat(MAX_CLIPBOARD_WRITE_BYTES);
    assert!(validate_clipboard_write_text(&exact_max).is_ok());

    let over_by_one = "a".repeat(MAX_CLIPBOARD_WRITE_BYTES + 1);
    assert!(validate_clipboard_write_text(&over_by_one).is_err());

    // Multi-byte UTF-8 enforces UTF-8 byte length, not char count.
    let utf8_over = "中".repeat(MAX_CLIPBOARD_WRITE_BYTES / 3 + 1);
    assert!(utf8_over.len() > MAX_CLIPBOARD_WRITE_BYTES);
    assert!(validate_clipboard_write_text(&utf8_over).is_err());
}

#[test]
fn desktop_osc52_clipboard_bridge_contract_invariants() {
    let desktop_rs = include_str!("../desktop.rs");
    let host_commands_rs = include_str!("host_commands.rs");
    let desktop_js = include_str!("../../web/desktop.js");
    let terminal_js = include_str!("../../web/terminal.js");

    assert!(
        desktop_rs.contains("host_commands::host_write_clipboard"),
        "desktop.rs must register host_write_clipboard in invoke_handler"
    );
    assert!(
        host_commands_rs.contains("window.label() != \"main\""),
        "host_write_clipboard must restrict calls to main window"
    );
    assert!(
        desktop_js.contains("terminal-clipboard-write")
            && desktop_js.contains("host_write_clipboard"),
        "desktop.js must bridge terminal-clipboard-write messages to host_write_clipboard"
    );
    assert!(
        terminal_js.contains("registerOscHandler")
            && terminal_js.contains("terminal-clipboard-write"),
        "terminal.js must bundle OSC 52 clipboard handler"
    );
}
