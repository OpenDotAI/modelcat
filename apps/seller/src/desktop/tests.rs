use super::downloads::{
    candidate_filename_for_attempt, finalize_download_part_without_overwrite,
    format_display_path_with_home, load_download_settings, resolve_download_dir_info,
    resolve_download_endpoint_with_lookup, sanitize_download_file_name, save_download_settings,
    split_filename_stem_and_ext, stream_response_to_download_dir, validate_revealable_path,
    verify_directory_writable, DownloadSettings, RevealAllowlist, DOWNLOAD_SETTINGS_FILE,
};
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

    // App shell, blank iframe unload, and sandboxed HTML preview srcdoc iframes are always allowed in-webview.
    assert_eq!(
        classify_webview_navigation(&url("tauri://localhost/vm.html"), |_| false, None),
        WebviewNavigationDecision::Allow
    );
    assert_eq!(
        classify_webview_navigation(&url("about:blank"), |_| false, None),
        WebviewNavigationDecision::Allow
    );
    assert_eq!(
        classify_webview_navigation(&url("about:srcdoc"), |_| false, None),
        WebviewNavigationDecision::Allow
    );
    assert_eq!(
        classify_webview_navigation(&url("about:srcdoc#architecture"), |_| false, None),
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
        "about:srcdoc?leak=1",
        "about://evil/srcdoc",
        "about:settings",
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

    // Defense-in-depth contract: `.on_navigation` in desktop.rs must NEVER call `open_login`
    // so sandboxed `about:srcdoc` scripts/meta-refresh cannot trigger drive-by browser launches,
    // while `.on_new_window` continues opening explicit `target="_blank"` external links.
    let desktop_rs = include_str!("../desktop.rs");
    let on_nav_start = desktop_rs
        .find(".on_navigation(")
        .expect("desktop.rs must define .on_navigation");
    let on_new_win_start = desktop_rs[on_nav_start..]
        .find(".on_new_window(")
        .map(|off| on_nav_start + off)
        .expect("desktop.rs must define .on_new_window after .on_navigation");
    let on_nav_body = &desktop_rs[on_nav_start..on_new_win_start];
    assert!(
        !on_nav_body.contains("open_login("),
        ".on_navigation must block OpenExternal silently without calling open_login: {on_nav_body}"
    );
    let on_page_load_start = desktop_rs[on_new_win_start..]
        .find(".on_page_load(")
        .map(|off| on_new_win_start + off)
        .expect("desktop.rs must define .on_page_load after .on_new_window");
    let on_new_win_body = &desktop_rs[on_new_win_start..on_page_load_start];
    assert!(
        on_new_win_body.contains("open_login("),
        ".on_new_window must still open legitimate target=_blank external links"
    );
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

#[test]
fn download_filename_deduplication_preserves_extensions_and_never_overwrites() {
    assert_eq!(
        split_filename_stem_and_ext("ModelCat-Preview-arm64.dmg"),
        ("ModelCat-Preview-arm64", ".dmg")
    );
    assert_eq!(
        split_filename_stem_and_ext("archive.tar.gz"),
        ("archive", ".tar.gz")
    );
    assert_eq!(
        split_filename_stem_and_ext("backup.TAR.XZ"),
        ("backup", ".TAR.XZ")
    );
    assert_eq!(
        split_filename_stem_and_ext("types.d.ts"),
        ("types", ".d.ts")
    );
    assert_eq!(split_filename_stem_and_ext("README"), ("README", ""));
    assert_eq!(split_filename_stem_and_ext(".gitignore"), (".gitignore", ""));
    assert_eq!(
        split_filename_stem_and_ext(".env.example"),
        (".env", ".example")
    );

    assert_eq!(
        candidate_filename_for_attempt("foo.dmg", 0),
        "foo.dmg"
    );
    assert_eq!(
        candidate_filename_for_attempt("foo.dmg", 1),
        "foo (1).dmg"
    );
    assert_eq!(
        candidate_filename_for_attempt("archive.tar.gz", 1),
        "archive (1).tar.gz"
    );
    assert_eq!(
        candidate_filename_for_attempt("README", 2),
        "README (2)"
    );

    assert_eq!(
        sanitize_download_file_name(Some("../evil\r\n/report.pdf"), "/tmp/x"),
        "report.pdf"
    );
    assert_eq!(
        sanitize_download_file_name(None, "/Volumes/Lexar SSD/测试 包.dmg"),
        "测试 包.dmg"
    );
    assert_eq!(sanitize_download_file_name(Some(".."), ".."), "download");

    // Long multi-byte CJK filename stays within 220-byte budget and preserves compound extension
    let long_cjk = format!("{}.tar.gz", "中文导出包".repeat(40));
    let clipped = sanitize_download_file_name(Some(&long_cjk), "/tmp/x");
    assert!(clipped.len() <= 220);
    assert!(clipped.ends_with(".tar.gz"));

    // Verify atomic collision avoidance preserves all existing files verbatim
    let dir = unique_test_dir("download-dedup");
    std::fs::create_dir_all(&dir).unwrap();

    let part1 = dir.join(".modelcat-dl-1.part");
    std::fs::write(&part1, b"first-payload").unwrap();
    let (p1, n1) = finalize_download_part_without_overwrite(&part1, &dir, "pkg.dmg").unwrap();
    assert_eq!(n1, "pkg.dmg");
    assert_eq!(std::fs::read(&p1).unwrap(), b"first-payload");
    assert!(!part1.exists());

    let part2 = dir.join(".modelcat-dl-2.part");
    std::fs::write(&part2, b"second-payload").unwrap();
    let (p2, n2) = finalize_download_part_without_overwrite(&part2, &dir, "pkg.dmg").unwrap();
    assert_eq!(n2, "pkg (1).dmg");
    assert_eq!(std::fs::read(&p1).unwrap(), b"first-payload");
    assert_eq!(std::fs::read(&p2).unwrap(), b"second-payload");
    assert!(!part2.exists());

    let part3 = dir.join(".modelcat-dl-3.part");
    std::fs::write(&part3, b"third-payload").unwrap();
    let (p3, n3) = finalize_download_part_without_overwrite(&part3, &dir, "pkg.dmg").unwrap();
    assert_eq!(n3, "pkg (2).dmg");
    assert_eq!(std::fs::read(&p3).unwrap(), b"third-payload");

    let tar1 = dir.join(".modelcat-dl-tar1.part");
    std::fs::write(&tar1, b"tar-v1").unwrap();
    let (_, tn1) = finalize_download_part_without_overwrite(&tar1, &dir, "src.tar.gz").unwrap();
    assert_eq!(tn1, "src.tar.gz");
    let tar2 = dir.join(".modelcat-dl-tar2.part");
    std::fs::write(&tar2, b"tar-v2").unwrap();
    let (_, tn2) = finalize_download_part_without_overwrite(&tar2, &dir, "src.tar.gz").unwrap();
    assert_eq!(tn2, "src (1).tar.gz");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn download_dir_settings_persist_reset_and_fallback_when_deleted() {
    let root = unique_test_dir("download-settings");
    let settings_file = root.join(DOWNLOAD_SETTINGS_FILE);
    let default_dir = root.join("Downloads");
    let custom_dir = root.join("CustomOut");
    std::fs::create_dir_all(&default_dir).unwrap();
    std::fs::create_dir_all(&custom_dir).unwrap();

    // Display formatting replaces HOME prefix with ~/
    assert_eq!(
        format_display_path_with_home(&default_dir, Some(&root)),
        "~/Downloads"
    );
    assert_eq!(format_display_path_with_home(&root, Some(&root)), "~");

    // Missing config file defaults cleanly
    let info0 = resolve_download_dir_info(&settings_file, &default_dir);
    assert!(info0.is_default);
    assert_eq!(info0.path, default_dir.to_string_lossy());

    // Saving custom existing directory updates active path
    save_download_settings(
        &settings_file,
        &DownloadSettings {
            download_dir: Some(custom_dir.to_string_lossy().into_owned()),
        },
    )
    .unwrap();
    assert_eq!(
        load_download_settings(&settings_file).download_dir.as_deref(),
        Some(custom_dir.to_string_lossy().as_ref())
    );
    let info1 = resolve_download_dir_info(&settings_file, &default_dir);
    assert!(!info1.is_default);
    assert_eq!(info1.path, custom_dir.to_string_lossy());

    // Deleting the custom directory on disk triggers clean fallback to default_dir
    std::fs::remove_dir_all(&custom_dir).unwrap();
    let info2 = resolve_download_dir_info(&settings_file, &default_dir);
    assert!(info2.is_default);
    assert_eq!(info2.path, default_dir.to_string_lossy());

    // Explicit reset clears stored override
    save_download_settings(&settings_file, &DownloadSettings { download_dir: None }).unwrap();
    assert_eq!(load_download_settings(&settings_file).download_dir, None);

    // Relative paths in manually edited settings are rejected in favor of default_dir
    save_download_settings(
        &settings_file,
        &DownloadSettings {
            download_dir: Some(".".to_owned()),
        },
    )
    .unwrap();
    let info_rel = resolve_download_dir_info(&settings_file, &default_dir);
    assert!(info_rel.is_default);
    assert_eq!(info_rel.path, default_dir.to_string_lossy());

    // verify_directory_writable succeeds on writable directory and rejects files
    verify_directory_writable(&default_dir).unwrap();
    let regular_file = default_dir.join("not-a-dir.txt");
    std::fs::write(&regular_file, b"ok").unwrap();
    assert!(verify_directory_writable(&regular_file).is_err());

    // Reveal allowlist blocks arbitrary existing local files and permits recorded downloads only
    let allowlist = RevealAllowlist::default();
    assert!(validate_revealable_path(&regular_file.to_string_lossy(), &allowlist).is_err());
    allowlist.record(&regular_file);
    assert!(validate_revealable_path(&regular_file.to_string_lossy(), &allowlist).is_ok());
    assert!(validate_revealable_path("relative/file.txt", &allowlist).is_err());

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn stream_response_to_download_dir_streams_dedups_and_cleans_up_part_on_error() {
    tokio::runtime::Runtime::new()
        .unwrap()
        .block_on(async {
            use axum::{routing::get, Router};

            let payload: Vec<u8> = (0..(180 * 1024usize))
                .map(|i| ((i * 13 + 7) & 0xFF) as u8)
                .collect();
            let payload_arc = std::sync::Arc::new(payload.clone());

            let router = Router::new()
                .route(
                    "/ok",
                    get({
                        let data = std::sync::Arc::clone(&payload_arc);
                        move || {
                            let body = (*data).clone();
                            async move { body }
                        }
                    }),
                )
                .route(
                    "/too-big",
                    get(|| async move { vec![0xABu8; 4096] }),
                );

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                let _ = axum::serve(listener, router).await;
            });

            let target_dir = unique_test_dir("stream-download");
            let client = reqwest::Client::builder().no_proxy().build().unwrap();

            // 1) First streaming save creates exact file
            let resp1 = client
                .get(format!("http://{addr}/ok"))
                .send()
                .await
                .unwrap();
            let res1 = stream_response_to_download_dir(
                resp1,
                &target_dir,
                "artifact.bin",
                10 * 1024 * 1024,
            )
            .await
            .unwrap();
            assert_eq!(res1.file_name, "artifact.bin");
            assert_eq!(res1.bytes_written, payload.len() as u64);
            assert_eq!(std::fs::read(&res1.saved_path).unwrap(), payload);

            // 2) Second streaming save auto-numbers without overwriting
            let resp2 = client
                .get(format!("http://{addr}/ok"))
                .send()
                .await
                .unwrap();
            let res2 = stream_response_to_download_dir(
                resp2,
                &target_dir,
                "artifact.bin",
                10 * 1024 * 1024,
            )
            .await
            .unwrap();
            assert_eq!(res2.file_name, "artifact (1).bin");
            assert_eq!(std::fs::read(&res2.saved_path).unwrap(), payload);

            // 3) Oversized stream fails cleanly and leaves ZERO `.part` files behind
            let resp3 = client
                .get(format!("http://{addr}/too-big"))
                .send()
                .await
                .unwrap();
            let err = stream_response_to_download_dir(resp3, &target_dir, "big.bin", 1024)
                .await
                .expect_err("expected size limit rejection");
            assert!(err.contains("2 GiB"));
            let leftover_parts: Vec<_> = std::fs::read_dir(&target_dir)
                .unwrap()
                .filter_map(|e| e.ok())
                .filter(|e| e.file_name().to_string_lossy().ends_with(".part"))
                .collect();
            assert!(
                leftover_parts.is_empty(),
                "failed downloads must never leave .part files behind"
            );

            server.abort();
            let _ = std::fs::remove_dir_all(&target_dir);
        });
}

#[test]
fn download_endpoint_resolution_routes_by_host_id_and_rejects_invalid_ids() {
    use channel_node::local_host::LocalHostState;

    let dir = unique_test_dir("download-host-routing");
    let local_host = LocalHostState::from_config_path(dir.join("target-mode.json"));
    let vm_state = crate::vm::VmState::default();

    let lookup = |id: &str| -> Option<(String, String, bool)> {
        if id == "host-mini" {
            Some(("http://127.0.0.1:29444".into(), "tok-mini".into(), true))
        } else {
            None
        }
    };
    let active_ssh = || -> (Option<(String, String, bool)>, bool) {
        (
            Some(("http://127.0.0.1:29444".into(), "tok-mini".into(), true)),
            true,
        )
    };

    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let ssh_ep = resolve_download_endpoint_with_lookup(
                &local_host,
                &vm_state,
                Some("host-mini"),
                lookup,
                active_ssh,
            )
            .await
            .expect("explicit ssh host must resolve");
            assert_eq!(
                ssh_ep,
                ("http://127.0.0.1:29444".into(), "tok-mini".into(), true)
            );

            let missing_err = resolve_download_endpoint_with_lookup(
                &local_host,
                &vm_state,
                Some("host-offline"),
                lookup,
                active_ssh,
            )
            .await
            .expect_err("offline ssh host must fail");
            assert!(missing_err.contains("SSH"));

            let bad_id = resolve_download_endpoint_with_lookup(
                &local_host,
                &vm_state,
                Some("../etc"),
                lookup,
                active_ssh,
            )
            .await
            .expect_err("traversal host_id must be rejected");
            assert!(bad_id.contains("无效"));

            // Explicit "local" must NEVER resolve to the active SSH tunnel!
            if let Ok((origin, _, _)) = resolve_download_endpoint_with_lookup(
                &local_host,
                &vm_state,
                Some("local"),
                lookup,
                active_ssh,
            )
            .await
            {
                assert_ne!(origin, "http://127.0.0.1:29444");
            }

            // Legacy None falls back to active SSH tunnel.
            let legacy = resolve_download_endpoint_with_lookup(
                &local_host,
                &vm_state,
                None,
                lookup,
                active_ssh,
            )
            .await
            .expect("legacy None must fall back to active ssh");
            assert_eq!(legacy.0, "http://127.0.0.1:29444");
        });

    let _ = std::fs::remove_dir_all(&dir);
}
