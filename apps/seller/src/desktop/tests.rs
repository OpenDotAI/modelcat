use super::menu_bar::{
    close_action, load_window_behavior, save_window_behavior, CloseAction, MenuBarState,
    WindowBehavior, WINDOW_BEHAVIOR_FILE,
};
use super::platform_ui::validate_external_http_url;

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
    ] {
        assert!(
            validate_external_http_url(rejected).is_err(),
            "expected rejection for {rejected:?}"
        );
    }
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
