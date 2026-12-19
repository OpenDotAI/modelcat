use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::str::FromStr;
use std::time::Duration;

use anyhow::Result;
use uuid::Uuid;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use super::terminal::{
    build_terminal_launch_spec, default_bin_dirs, find_herdr_cli_binary, posix_shell_quote,
};
use super::*;

pub(super) struct TempDirGuard(PathBuf);

impl TempDirGuard {
    pub(super) fn new(prefix: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("create temp test dir");
        Self(dir)
    }

    pub(super) fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn terminal_app_serde_and_from_str() {
    let cases = [
        (TerminalApp::Cmux, "cmux", "cmux"),
        (TerminalApp::Ghostty, "ghostty", "Ghostty"),
        (TerminalApp::ITerm2, "iterm2", "iTerm2"),
        (TerminalApp::Warp, "warp", "Warp"),
        (TerminalApp::WezTerm, "wezterm", "WezTerm"),
        (TerminalApp::Kitty, "kitty", "Kitty"),
        (TerminalApp::Herdr, "herdr", "Herdr"),
        (TerminalApp::Terminal, "terminal", "Terminal.app"),
    ];

    for (variant, expected_id, expected_display) in cases {
        assert_eq!(variant.as_str(), expected_id);
        assert_eq!(variant.to_string(), expected_id);
        assert_eq!(variant.display_name(), expected_display);
        assert_eq!(TerminalApp::from_str(expected_id).unwrap(), variant);
        assert_eq!(
            TerminalApp::from_str(&expected_id.to_ascii_uppercase()).unwrap(),
            variant
        );
        let encoded = serde_json::to_string(&variant).unwrap();
        assert_eq!(encoded, format!("\"{expected_id}\""));
        let decoded: TerminalApp = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded, variant);
    }

    // Verify serde kebab-case aliases and common FromStr aliases.
    assert_eq!(
        serde_json::from_str::<TerminalApp>("\"i-term2\"").unwrap(),
        TerminalApp::ITerm2
    );
    assert_eq!(
        serde_json::from_str::<TerminalApp>("\"wez-term\"").unwrap(),
        TerminalApp::WezTerm
    );
    assert_eq!(
        serde_json::from_str::<TerminalApp>("\"herdr-app\"").unwrap(),
        TerminalApp::Herdr
    );
    assert_eq!(TerminalApp::from_str("iTerm").unwrap(), TerminalApp::ITerm2);
    assert_eq!(
        TerminalApp::from_str("Herdr.app").unwrap(),
        TerminalApp::Herdr
    );
    assert_eq!(
        TerminalApp::from_str("herdr-app").unwrap(),
        TerminalApp::Herdr
    );
    assert_eq!(
        TerminalApp::from_str("Terminal.app").unwrap(),
        TerminalApp::Terminal
    );
    assert!(TerminalApp::from_str("unknown-term").is_err());
}

#[test]
fn detects_all_eight_terminals_in_priority_order() {
    let root = TempDirGuard::new("agy-detect-all");
    let apps = root.path().join("Applications");
    let utils = root.path().join("Utilities");
    let bins = root.path().join("bin");
    fs::create_dir_all(&apps).unwrap();
    fs::create_dir_all(&utils).unwrap();
    fs::create_dir_all(&bins).unwrap();

    fs::create_dir_all(apps.join("cmux.app")).unwrap();
    fs::create_dir_all(apps.join("Ghostty.app")).unwrap();
    fs::create_dir_all(apps.join("iTerm.app")).unwrap();
    fs::create_dir_all(apps.join("Warp.app")).unwrap();
    fs::create_dir_all(apps.join("WezTerm.app")).unwrap();
    fs::create_dir_all(apps.join("kitty.app")).unwrap();
    fs::create_dir_all(apps.join("Herdr.app")).unwrap();
    fs::create_dir_all(utils.join("Terminal.app")).unwrap();

    let detected = detect_terminals_in(&[apps.as_path(), utils.as_path()], &[bins.as_path()]);
    let ids: Vec<TerminalApp> = detected.iter().map(|t| t.id).collect();
    assert_eq!(
        ids,
        vec![
            TerminalApp::Cmux,
            TerminalApp::Ghostty,
            TerminalApp::ITerm2,
            TerminalApp::Warp,
            TerminalApp::WezTerm,
            TerminalApp::Kitty,
            TerminalApp::Herdr,
            TerminalApp::Terminal,
        ]
    );
    for item in &detected {
        assert!(item.available, "expected {} to be available", item.name);
        assert!(item.path.is_some());
        assert!(item.supports_direct_launch);
    }
    assert_eq!(default_preferred_terminal(&detected), TerminalApp::Cmux);

    // Removing cmux should promote Ghostty as default preferred terminal.
    fs::remove_dir_all(apps.join("cmux.app")).unwrap();
    let without_cmux =
        detect_terminals_in(&[apps.as_path(), utils.as_path()], &[bins.as_path()]);
    assert!(!without_cmux[0].available);
    assert_eq!(
        default_preferred_terminal(&without_cmux),
        TerminalApp::Ghostty
    );

    // Empty directories should mark all unavailable and fall back to Terminal.app.
    let empty = root.path().join("empty");
    fs::create_dir_all(&empty).unwrap();
    let none = detect_terminals_in(&[empty.as_path()], &[empty.as_path()]);
    assert!(none.iter().all(|t| !t.available && t.path.is_none()));
    assert_eq!(default_preferred_terminal(&none), TerminalApp::Terminal);
}

#[test]
fn detects_cli_binaries_when_app_bundles_absent() {
    let root = TempDirGuard::new("agy-detect-bin");
    let empty_apps = root.path().join("apps");
    let bins = root.path().join("bin");
    fs::create_dir_all(&empty_apps).unwrap();
    fs::create_dir_all(&bins).unwrap();

    fs::write(bins.join("cmux"), b"#!/bin/sh\n").unwrap();
    fs::write(bins.join("wezterm"), b"#!/bin/sh\n").unwrap();
    fs::write(bins.join("kitty"), b"#!/bin/sh\n").unwrap();
    fs::write(bins.join("herdr-app"), b"#!/bin/sh\n").unwrap();

    let detected = detect_terminals_in(&[empty_apps.as_path()], &[bins.as_path()]);
    let by_id = |id: TerminalApp| detected.iter().find(|t| t.id == id).unwrap();

    assert!(by_id(TerminalApp::Cmux).available);
    assert_eq!(
        by_id(TerminalApp::Cmux).path.as_deref(),
        Some(bins.join("cmux").to_str().unwrap())
    );
    assert!(!by_id(TerminalApp::Ghostty).available);
    assert!(!by_id(TerminalApp::ITerm2).available);
    assert!(!by_id(TerminalApp::Warp).available);
    assert!(by_id(TerminalApp::WezTerm).available);
    assert!(by_id(TerminalApp::Kitty).available);
    assert!(by_id(TerminalApp::Herdr).available);
    assert_eq!(
        by_id(TerminalApp::Herdr).path.as_deref(),
        Some(bins.join("herdr-app").to_str().unwrap())
    );
    assert!(!by_id(TerminalApp::Terminal).available);
    assert_eq!(default_preferred_terminal(&detected), TerminalApp::Cmux);
}

#[test]
fn detects_herdr_bundles_local_bin_and_ignores_legacy_herdr_or_hc() {
    let root = TempDirGuard::new("herdr-detect");
    let sys_apps = root.path().join("Applications");
    let user_apps = root.path().join("home/Applications");
    let local_bin = root.path().join("home/.local/bin");
    let empty_apps = root.path().join("empty-apps");
    fs::create_dir_all(&sys_apps).unwrap();
    fs::create_dir_all(&user_apps).unwrap();
    fs::create_dir_all(&local_bin).unwrap();
    fs::create_dir_all(&empty_apps).unwrap();

    // 1. Legacy TUI `herdr` and `hc` must NOT false-match Herdr.app.
    fs::write(local_bin.join("herdr"), b"#!/bin/sh\n").unwrap();
    fs::write(local_bin.join("hc"), b"#!/bin/sh\n").unwrap();
    let legacy_only = detect_terminals_in(&[empty_apps.as_path()], &[local_bin.as_path()]);
    let herdr_legacy = legacy_only
        .iter()
        .find(|t| t.id == TerminalApp::Herdr)
        .unwrap();
    assert!(
        !herdr_legacy.available,
        "legacy `herdr` TUI and `hc` must NOT mark Herdr as available"
    );
    assert!(find_herdr_cli_binary(&[empty_apps.as_path()], &[local_bin.as_path()]).is_none());

    // 2. Detects ~/Applications/Herdr.app and resolves <Herdr.app>/Contents/MacOS/Herdr
    //    dynamically when `herdr-app` symlink is not in bin_dirs.
    let user_bundle = user_apps.join("Herdr.app");
    let user_bundle_bin = user_bundle.join("Contents/MacOS/Herdr");
    fs::create_dir_all(user_bundle_bin.parent().unwrap()).unwrap();
    fs::write(&user_bundle_bin, b"#!/bin/sh\n").unwrap();

    let user_detected = detect_terminals_in(
        &[sys_apps.as_path(), user_apps.as_path()],
        &[local_bin.as_path()],
    );
    let herdr_user = user_detected
        .iter()
        .find(|t| t.id == TerminalApp::Herdr)
        .unwrap();
    assert!(herdr_user.available);
    assert_eq!(herdr_user.path.as_deref(), user_bundle.to_str());
    assert_eq!(
        find_herdr_cli_binary(
            &[sys_apps.as_path(), user_apps.as_path()],
            &[local_bin.as_path()]
        ),
        Some(user_bundle_bin.clone())
    );

    // 3. Detects /Applications/Herdr.app with priority over ~/Applications/Herdr.app.
    let sys_bundle = sys_apps.join("Herdr.app");
    let sys_bundle_bin = sys_bundle.join("Contents/MacOS/Herdr");
    fs::create_dir_all(sys_bundle_bin.parent().unwrap()).unwrap();
    fs::write(&sys_bundle_bin, b"#!/bin/sh\n").unwrap();

    let sys_detected = detect_terminals_in(
        &[sys_apps.as_path(), user_apps.as_path()],
        &[local_bin.as_path()],
    );
    let herdr_sys = sys_detected
        .iter()
        .find(|t| t.id == TerminalApp::Herdr)
        .unwrap();
    assert!(herdr_sys.available);
    assert_eq!(herdr_sys.path.as_deref(), sys_bundle.to_str());
    assert_eq!(
        find_herdr_cli_binary(
            &[sys_apps.as_path(), user_apps.as_path()],
            &[local_bin.as_path()]
        ),
        Some(sys_bundle_bin)
    );

    // 4. Detects ~/.local/bin/herdr-app when app bundles are absent, and prefers `herdr-app`
    //    for CLI invocation when present.
    let herdr_app_cli = local_bin.join("herdr-app");
    fs::write(&herdr_app_cli, b"#!/bin/sh\n").unwrap();
    let cli_detected = detect_terminals_in(&[empty_apps.as_path()], &[local_bin.as_path()]);
    let herdr_cli = cli_detected
        .iter()
        .find(|t| t.id == TerminalApp::Herdr)
        .unwrap();
    assert!(herdr_cli.available);
    assert_eq!(herdr_cli.path.as_deref(), herdr_app_cli.to_str());
    assert_eq!(
        find_herdr_cli_binary(
            &[sys_apps.as_path(), user_apps.as_path()],
            &[local_bin.as_path()]
        ),
        Some(herdr_app_cli)
    );

    // 5. default_bin_dirs() includes $HOME/.local/bin so ~/.local/bin/herdr-app is found
    //    even when PATH does not contain ~/.local/bin.
    {
        let _home_lock = crate::codex_catalog::HOME_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let original_home = std::env::var_os("HOME");
        std::env::set_var("HOME", root.path().join("home"));
        let bin_dirs = default_bin_dirs();
        if let Some(prev) = original_home {
            std::env::set_var("HOME", prev);
        } else {
            std::env::remove_var("HOME");
        }
        assert!(
            bin_dirs.contains(&local_bin),
            "default_bin_dirs() must include $HOME/.local/bin, got {:?}",
            bin_dirs
        );
    }
}

#[test]
fn build_launch_plan_escapes_spaces_and_single_quotes_and_masks_key() {
    let root = TempDirGuard::new("agy-plan");
    let project = root.path().join("my 'dev' proj");
    fs::create_dir_all(&project).unwrap();

    let secret = "mc-secret-'key'-12345";
    let plan = build_launch_plan(
        &project,
        "http://127.0.0.1:19701///",
        secret,
        Some("gemini-2.5-pro"),
        &["--prompt".to_string(), "hello 'world'".to_string()],
    )
    .unwrap();

    assert_eq!(plan.base_url, "http://127.0.0.1:19701");
    assert_eq!(plan.project_dir, project.to_str().unwrap());

    // Validate ephemeral --settings JSON (`gemini-2.5-pro` is non-built-in in `agy`,
    // so it is wrapped in `gemini-api://modelcat/models/`).
    let parsed: serde_json::Value = serde_json::from_str(&plan.settings_json).unwrap();
    assert_eq!(
        parsed,
        serde_json::json!({
            "modelProvider": "gemini",
            "model": "gemini-api://modelcat/models/gemini-2.5-pro"
        })
    );
    assert_eq!(
        plan.settings_json,
        r#"{"modelProvider":"gemini","model":"gemini-api://modelcat/models/gemini-2.5-pro"}"#
    );

    assert_eq!(
        plan.env.get("GEMINI_API_KEY").map(String::as_str),
        Some(secret)
    );
    assert_eq!(
        plan.env.get("GOOGLE_GEMINI_BASE_URL").map(String::as_str),
        Some("http://127.0.0.1:19701")
    );
    assert_eq!(
        plan.argv,
        vec![
            "agy",
            "--settings",
            r#"{"modelProvider":"gemini","model":"gemini-api://modelcat/models/gemini-2.5-pro"}"#,
            "--model",
            "gemini-api://modelcat/models/gemini-2.5-pro",
            "--prompt",
            "hello 'world'",
        ]
    );

    // Verify POSIX single-quote escaping on path, secret, and extra args.
    let expected_quoted_dir = posix_shell_quote(project.to_str().unwrap());
    assert!(expected_quoted_dir.contains("my '\\''dev'\\'' proj"));
    assert!(plan
        .shell_command
        .starts_with(&format!("cd {expected_quoted_dir} && ")));
    assert!(plan
        .shell_command
        .contains("GEMINI_API_KEY='mc-secret-'\\''key'\\''-12345'"));
    assert!(plan
        .shell_command
        .contains("GOOGLE_GEMINI_BASE_URL='http://127.0.0.1:19701'"));
    assert!(plan.shell_command.contains(
        r#"agy --settings '{"modelProvider":"gemini","model":"gemini-api://modelcat/models/gemini-2.5-pro"}' --model 'gemini-api://modelcat/models/gemini-2.5-pro'"#
    ));
    assert!(plan
        .shell_command
        .ends_with(" '--prompt' 'hello '\\''world'\\'''"));

    // Display command must mask the API key and NEVER leak any part of it.
    assert!(plan.display_command.contains("GEMINI_API_KEY='••••'"));
    assert!(!plan.display_command.contains(secret));
    assert!(!plan.display_command.contains("mc-secret"));
}

#[test]
fn build_launch_plan_omits_model_when_none_or_blank() {
    let root = TempDirGuard::new("agy-plan-nomodel");
    for model in [None, Some(""), Some("   ")] {
        let plan = build_launch_plan(
            root.path(),
            "https://gateway.example.com/",
            "test-api-key",
            model,
            &[],
        )
        .unwrap();
        assert_eq!(plan.base_url, "https://gateway.example.com");
        assert_eq!(plan.settings_json, r#"{"modelProvider":"gemini"}"#);
        assert_eq!(
            plan.argv,
            vec!["agy", "--settings", r#"{"modelProvider":"gemini"}"#]
        );
        assert!(!plan.argv.iter().any(|a| a == "--model"));
        assert!(!plan.shell_command.contains("--model"));
        assert!(!plan.display_command.contains("--model"));
    }
}

#[test]
fn build_launch_plan_passes_model_cli_flag_when_selected_and_omits_when_none() {
    let root = TempDirGuard::new("agy-plan-model-flag");

    let bare = build_launch_plan(
        root.path(),
        "http://127.0.0.1:19701",
        "sk-agy-flag",
        Some("gemini-4-neon"),
        &[],
    )
    .unwrap();
    assert_eq!(
        bare.argv,
        vec![
            "agy",
            "--settings",
            r#"{"modelProvider":"gemini","model":"gemini-4-neon"}"#,
            "--model",
            "gemini-4-neon",
        ]
    );
    assert!(bare.shell_command.ends_with(
        r#" agy --settings '{"modelProvider":"gemini","model":"gemini-4-neon"}' --model 'gemini-4-neon'"#
    ));
    assert!(bare.display_command.ends_with(
        r#" agy --settings '{"modelProvider":"gemini","model":"gemini-4-neon"}' --model 'gemini-4-neon'"#
    ));

    let scoped = build_launch_plan(
        root.path(),
        "http://127.0.0.1:19701",
        "sk-agy-flag",
        Some("my/gemini-4-neon"),
        &[],
    )
    .unwrap();
    assert_eq!(scoped.base_url, "http://127.0.0.1:19701/r/my");
    assert_eq!(
        scoped.argv,
        vec![
            "agy",
            "--settings",
            r#"{"modelProvider":"gemini","model":"gemini-4-neon"}"#,
            "--model",
            "gemini-4-neon",
        ]
    );
    assert!(!scoped.shell_command.contains("--model 'my/"));

    let none_plan = build_launch_plan(
        root.path(),
        "http://127.0.0.1:19701",
        "sk-agy-flag",
        None,
        &[],
    )
    .unwrap();
    assert_eq!(
        none_plan.argv,
        vec!["agy", "--settings", r#"{"modelProvider":"gemini"}"#]
    );
    assert!(!none_plan.shell_command.contains("--model"));
    assert!(!none_plan.display_command.contains("--model"));
}

#[test]
fn build_launch_plan_rejects_invalid_inputs_and_control_chars() {
    let root = TempDirGuard::new("agy-plan-invalid");
    let missing = root.path().join("does-not-exist");
    let file = root.path().join("not-a-dir.txt");
    fs::write(&file, b"hello").unwrap();

    // Missing / non-directory project_dir.
    assert!(build_launch_plan(&missing, "http://127.0.0.1:19701", "k", None, &[]).is_err());
    assert!(build_launch_plan(&file, "http://127.0.0.1:19701", "k", None, &[]).is_err());

    // Invalid base_url schemes / missing host / empty.
    for bad_url in [
        "",
        "   ",
        "ftp://127.0.0.1:19701",
        "javascript:alert(1)",
        "not-a-url",
        "http:///no-host",
    ] {
        assert!(
            build_launch_plan(root.path(), bad_url, "k", None, &[]).is_err(),
            "expected base_url '{bad_url}' to be rejected"
        );
    }

    // Empty API key.
    assert!(build_launch_plan(root.path(), "http://127.0.0.1:19701", "", None, &[]).is_err());
    assert!(
        build_launch_plan(root.path(), "http://127.0.0.1:19701", "   ", None, &[]).is_err()
    );

    // Control chars (\n, \r, \0) rejected in every string input.
    for bad in ["foo\nbar", "foo\rbar", "foo\0bar"] {
        assert!(
            build_launch_plan(Path::new(bad), "http://127.0.0.1:19701", "k", None, &[])
                .is_err()
        );
        assert!(build_launch_plan(
            root.path(),
            &format!("http://127.0.0.1:19701/{bad}"),
            "k",
            None,
            &[]
        )
        .is_err());
        assert!(build_launch_plan(
            root.path(),
            "http://127.0.0.1:19701",
            bad,
            None,
            &[]
        )
        .is_err());
        assert!(build_launch_plan(
            root.path(),
            "http://127.0.0.1:19701",
            "k",
            Some(bad),
            &[]
        )
        .is_err());
        assert!(build_launch_plan(
            root.path(),
            "http://127.0.0.1:19701",
            "k",
            None,
            &[bad.to_string()]
        )
        .is_err());
    }
}

#[test]
fn write_ephemeral_script_sets_0700_and_contains_self_delete() {
    let root = TempDirGuard::new("agy-script");
    let project = root.path().join("my 'dev' proj");
    let launchers = root.path().join("launchers");
    fs::create_dir_all(&project).unwrap();

    let plan = build_launch_plan(
        &project,
        "http://127.0.0.1:19701/",
        "sk-local-secret",
        Some("gemini-2.5-pro"),
        &["--verbose".to_string()],
    )
    .unwrap();

    let script = write_ephemeral_script(&launchers, &plan).unwrap();
    assert!(script.is_file());
    assert_eq!(script.extension().and_then(|s| s.to_str()), Some("command"));

    #[cfg(unix)]
    {
        let mode = fs::metadata(&script).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o700, "ephemeral script must be 0700, got {:o}", mode);
    }

    let content = fs::read_to_string(&script).unwrap();
    assert!(content.starts_with("#!/bin/sh\n"));
    assert!(content.contains("trap 'rm -f -- \"$0\"' EXIT\n"));
    assert!(content.contains(&format!(
        "cd {}\n",
        posix_shell_quote(project.to_str().unwrap())
    )));
    assert!(content.contains("export GEMINI_API_KEY='sk-local-secret'\n"));
    assert!(content.contains("export GOOGLE_GEMINI_BASE_URL='http://127.0.0.1:19701'\n"));
    assert!(content.contains("(sleep 3 && rm -f -- \"$0\") >/dev/null 2>&1 &\n"));
    assert!(!content.contains("\nrm -f -- \"$0\"\n"));
    assert!(content.contains(
        "exec agy --settings '{\"modelProvider\":\"gemini\",\"model\":\"gemini-api://modelcat/models/gemini-2.5-pro\"}' --model 'gemini-api://modelcat/models/gemini-2.5-pro' '--verbose'\n"
    ));

    // Confirm generated script has valid POSIX /bin/sh syntax.
    #[cfg(unix)]
    {
        let status = Command::new("/bin/sh")
            .arg("-n")
            .arg(&script)
            .status()
            .expect("run /bin/sh -n");
        assert!(status.success(), "ephemeral script failed /bin/sh -n check");
    }
}

#[test]
fn never_touches_global_agy_settings_json() {
    let _home_lock = crate::codex_catalog::HOME_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let root = TempDirGuard::new("agy-sentinel-home");
    let fake_home = root.path().join("home");
    let settings_dir = fake_home.join(".gemini").join("antigravity-cli");
    let settings_file = settings_dir.join("settings.json");
    let project = root.path().join("repo");
    let launchers = root.path().join("launchers");

    fs::create_dir_all(&settings_dir).unwrap();
    fs::create_dir_all(&project).unwrap();

    let sentinel = br#"{"sentinel":true,"modelProvider":"original"}"#;
    fs::write(&settings_file, sentinel).unwrap();
    let before_meta = fs::metadata(&settings_file).unwrap();
    let before_mtime = before_meta.modified().unwrap();

    let original_home = std::env::var_os("HOME");
    std::env::set_var("HOME", &fake_home);

    let result = (|| -> Result<()> {
        let plan = build_launch_plan(
            &project,
            "http://127.0.0.1:19701",
            "ephemeral-key-999",
            Some("gemini-2.5-pro"),
            &[],
        )?;
        let _script = write_ephemeral_script(&launchers, &plan)?;
        Ok(())
    })();

    if let Some(prev) = original_home {
        std::env::set_var("HOME", prev);
    } else {
        std::env::remove_var("HOME");
    }

    result.unwrap();

    let after_bytes = fs::read(&settings_file).unwrap();
    let after_mtime = fs::metadata(&settings_file).unwrap().modified().unwrap();
    assert_eq!(
        after_bytes.as_slice(),
        sentinel,
        "global ~/.gemini/antigravity-cli/settings.json must remain byte-for-byte untouched"
    );
    assert_eq!(after_mtime, before_mtime);
}

#[test]
fn terminal_launch_specs_cover_all_eight_terminals() {
    let root = TempDirGuard::new("agy-specs");
    let bins = root.path().join("bin");
    fs::create_dir_all(&bins).unwrap();
    fs::write(bins.join("cmux"), b"").unwrap();
    fs::write(bins.join("wezterm"), b"").unwrap();
    fs::write(bins.join("kitty"), b"").unwrap();
    fs::write(bins.join("herdr-app"), b"").unwrap();

    let script = root.path().join("agy-test \"quoted\".command");
    let project = "/tmp/my 'dev' proj";

    let cmux = build_terminal_launch_spec(TerminalApp::Cmux, project, &script, &[&bins]).unwrap();
    assert_eq!(cmux.program, bins.join("cmux").to_str().unwrap());
    assert_eq!(
        cmux.args[0..7],
        [
            "new-workspace",
            "--name",
            "Antigravity（my 'dev' proj）",
            "--cwd",
            project,
            "--focus",
            "true"
        ]
    );
    assert_eq!(cmux.args[7], "--command");

    let ghostty =
        build_terminal_launch_spec(TerminalApp::Ghostty, project, &script, &[&bins]).unwrap();
    assert_eq!(ghostty.program, "open");
    assert_eq!(ghostty.args[0..4], ["-na", "Ghostty", "--args", "-e"]);

    let iterm =
        build_terminal_launch_spec(TerminalApp::ITerm2, project, &script, &[&bins]).unwrap();
    assert_eq!(iterm.program, "osascript");
    assert!(iterm.args.iter().any(|a| a.contains("iTerm2")));
    assert!(iterm
        .args
        .iter()
        .any(|a| a.contains("\\\"quoted\\\"")));

    let warp =
        build_terminal_launch_spec(TerminalApp::Warp, project, &script, &[&bins]).unwrap();
    assert_eq!(warp.program, "open");
    assert_eq!(warp.args[0..2], ["-a", "Warp"]);

    let wezterm =
        build_terminal_launch_spec(TerminalApp::WezTerm, project, &script, &[&bins]).unwrap();
    assert_eq!(wezterm.program, bins.join("wezterm").to_str().unwrap());
    assert!(wezterm.detached);
    assert_eq!(wezterm.args[0..3], ["start", "--cwd", project]);

    let kitty =
        build_terminal_launch_spec(TerminalApp::Kitty, project, &script, &[&bins]).unwrap();
    assert_eq!(kitty.program, bins.join("kitty").to_str().unwrap());
    assert!(kitty.detached);
    assert_eq!(kitty.args[0..2], ["--directory", project]);

    let herdr =
        build_terminal_launch_spec(TerminalApp::Herdr, project, &script, &[&bins]).unwrap();
    assert_eq!(herdr.program, bins.join("herdr-app").to_str().unwrap());
    assert!(!herdr.detached);
    assert_eq!(herdr.args.len(), 3);
    assert_eq!(herdr.args[0..2], ["do", "space.new"]);
    let payload: serde_json::Value = serde_json::from_str(&herdr.args[2]).unwrap();
    assert_eq!(
        payload,
        serde_json::json!({
            "name": "Antigravity（my 'dev' proj）",
            "folder": project,
            "argv": ["/bin/sh", script.to_str().unwrap()],
            "focus": true,
        })
    );

    let terminal =
        build_terminal_launch_spec(TerminalApp::Terminal, project, &script, &[&bins]).unwrap();
    assert_eq!(terminal.program, "open");
    assert_eq!(terminal.args[0..2], ["-a", "Terminal"]);
}

#[cfg(unix)]
#[test]
fn ephemeral_script_executes_with_env_args_and_self_deletes() {
    let root = TempDirGuard::new("agy-exec-e2e");
    let project = root.path().join("my 'dev' proj");
    let launchers = root.path().join("launchers");
    let fake_bin = root.path().join("fake-bin");
    let capture = root.path().join("captured.txt");
    fs::create_dir_all(&project).unwrap();
    fs::create_dir_all(&fake_bin).unwrap();

    let fake_agy = fake_bin.join("agy");
    let fake_agy_body = format!(
        "#!/bin/sh\n\
             {{\n\
               printf 'PWD=%s\\n' \"$(pwd -P)\"\n\
               printf 'KEY=%s\\n' \"$GEMINI_API_KEY\"\n\
               printf 'URL=%s\\n' \"$GOOGLE_GEMINI_BASE_URL\"\n\
               printf 'ARGC=%s\\n' \"$#\"\n\
               for arg in \"$@\"; do\n\
                 printf 'ARG=%s\\n' \"$arg\"\n\
               done\n\
             }} > {out}\n",
        out = posix_shell_quote(capture.to_str().unwrap())
    );
    fs::write(&fake_agy, fake_agy_body).unwrap();
    fs::set_permissions(&fake_agy, fs::Permissions::from_mode(0o700)).unwrap();

    let secret = "sk-live-'quote'-xyz";
    let plan = build_launch_plan(
        &project,
        "http://127.0.0.1:19701/",
        secret,
        Some("gemini-2.5-pro"),
        &["--prompt".to_string(), "hello 'world'".to_string()],
    )
    .unwrap();
    let script = write_ephemeral_script(&launchers, &plan).unwrap();
    assert!(script.exists());

    let path_env = format!(
        "{}:{}",
        fake_bin.display(),
        std::env::var("PATH").unwrap_or_default()
    );
    let status = Command::new("/bin/sh")
        .arg(&script)
        .env("PATH", path_env)
        .status()
        .expect("execute ephemeral script");
    assert!(status.success());

    // Script uses a delayed background self-delete so LaunchServices/Finder handoff
    // never races with immediate unlink; verify it stays intact briefly and removes itself.
    let deadline = std::time::Instant::now() + Duration::from_secs(6);
    while script.exists() && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(
        !script.exists(),
        "ephemeral script should have removed itself after delayed cleanup"
    );

    let captured = fs::read_to_string(&capture).unwrap();
    let canonical_project = fs::canonicalize(&project).unwrap();
    assert!(captured.contains(&format!("PWD={}\n", canonical_project.display())));
    assert!(captured.contains(&format!("KEY={secret}\n")));
    assert!(captured.contains("URL=http://127.0.0.1:19701\n"));
    assert!(captured.contains("ARGC=6\n"));
    assert!(captured.contains("ARG=--settings\n"));
    assert!(captured.contains(
        "ARG={\"modelProvider\":\"gemini\",\"model\":\"gemini-api://modelcat/models/gemini-2.5-pro\"}\n"
    ));
    assert!(captured.contains("ARG=--model\n"));
    assert!(captured.contains("ARG=gemini-api://modelcat/models/gemini-2.5-pro\n"));
    assert!(captured.contains("ARG=--prompt\n"));
    assert!(captured.contains("ARG=hello 'world'\n"));
}

#[test]
fn build_codex_launch_plan_escapes_masks_key_and_includes_provider_and_model() {
    let root = TempDirGuard::new("codex-plan");
    let project = root.path().join("my 'codex' repo");
    fs::create_dir_all(&project).unwrap();

    let secret = "mc-codex-'secret'-98765";
    let plan = build_codex_launch_plan(
        &project,
        "http://127.0.0.1:19701///",
        secret,
        Some("gpt-5.4"),
        &["--search".to_string(), "fix 'bug'".to_string()],
    )
    .unwrap();

    assert_eq!(plan.base_url, "http://127.0.0.1:19701");
    assert_eq!(plan.project_dir, project.to_str().unwrap());
    assert_eq!(plan.env.len(), 1);
    assert_eq!(
        plan.env.get("MODELCAT_API_KEY").map(String::as_str),
        Some(secret)
    );
    assert_eq!(
        plan.argv,
        vec![
            "codex",
            "-c",
            "model_provider=\"modelcat\"",
            "-c",
            "model_providers.modelcat={ name=\"ModelCat\", base_url=\"http://127.0.0.1:19701/v1\", env_key=\"MODELCAT_API_KEY\", wire_api=\"responses\" }",
            "-m",
            "gpt-5.4",
            "--search",
            "fix 'bug'",
        ]
    );

    let expected_dir = posix_shell_quote(project.to_str().unwrap());
    assert!(plan.shell_command.starts_with(&format!("cd {expected_dir} && ")));
    assert!(plan
        .shell_command
        .contains("MODELCAT_API_KEY='mc-codex-'\\''secret'\\''-98765'"));
    assert!(plan.shell_command.contains(
        "codex -c 'model_provider=\"modelcat\"' -c 'model_providers.modelcat={ name=\"ModelCat\", base_url=\"http://127.0.0.1:19701/v1\", env_key=\"MODELCAT_API_KEY\", wire_api=\"responses\" }' -m 'gpt-5.4' '--search' 'fix '\\''bug'\\'''"
    ));

    // Display command masks the secret and NEVER leaks any part of api_key.
    assert!(plan.display_command.contains("MODELCAT_API_KEY='••••'"));
    assert!(!plan.display_command.contains(secret));
    assert!(!plan.display_command.contains("mc-codex"));
    assert!(!plan.settings_json.contains(secret));
}

#[test]
fn build_codex_launch_plan_omits_model_when_none_or_blank_and_rejects_invalid_inputs() {
    let root = TempDirGuard::new("codex-plan-nomodel");
    for model in [None, Some(""), Some("   ")] {
        let plan = build_codex_launch_plan(
            root.path(),
            "https://gateway.example.com/",
            "codex-key",
            model,
            &[],
        )
        .unwrap();
        assert_eq!(plan.base_url, "https://gateway.example.com");
        assert!(!plan.argv.iter().any(|a| a == "-m"));
        assert_eq!(plan.argv.len(), 5);
        assert!(plan.shell_command.contains("base_url=\"https://gateway.example.com/v1\""));
    }

    let missing = root.path().join("nope");
    assert!(build_codex_launch_plan(&missing, "http://127.0.0.1:19701", "k", None, &[]).is_err());
    assert!(build_codex_launch_plan(root.path(), "http://127.0.0.1:19701", "  ", None, &[]).is_err());
    assert!(build_codex_launch_plan(root.path(), "ftp://127.0.0.1:19701", "k", None, &[]).is_err());
    assert!(build_codex_launch_plan(root.path(), "http://127.0.0.1:19701", "k\n", None, &[]).is_err());
}

#[test]
fn agy_custom_model_uri_wrapping_builtin_matrix_double_wrap_and_validation() {
    let root = TempDirGuard::new("agy-custom-uri");

    // 1. Built-in Gemini models verified against agy 1.5.32 stay unwrapped.
    for builtin in [
        "gemini-4-neon",
        "gemini-4-neon-low",
        "gemini-4-neon-medium",
        "gemini-4-neon-high",
        "gemini-4-neon-xhigh",
        "gemini-4-hydrogen",
        "gemini-4-hydrogen-low",
        "gemini-4-hydrogen-medium",
        "gemini-4-hydrogen-high",
        "gemini-4-hydrogen-xhigh",
        "gemini-4-carbon",
        "gemini-4-carbon-low",
        "gemini-4-carbon-medium",
        "gemini-4-carbon-high",
        "gemini-4-argon",
        "gemini-4-argon-low",
        "gemini-4-argon-medium",
        "gemini-4-argon-high",
        "gemini-3.8-flash",
        "gemini-3.8-flash-low",
        "gemini-3.8-flash-medium",
        "gemini-3.8-flash-high",
        "gemini-3.7-flash",
        "gemini-3.7-flash-high",
        "gemini-3.6-flash",
        "gemini-3.6-flash-high",
        "gemini-3.1-pro",
        "gemini-3.1-pro-low",
        "gemini-3.1-pro-high",
    ] {
        assert!(
            is_agy_builtin_gemini_model(builtin),
            "expected {builtin} to be recognized as built-in"
        );
        assert_eq!(format_agy_cli_model_arg(builtin), builtin);
    }

    // 2. Non-built-in models (Claude on Antigravity, Gemini 2.5/3.0, preview, unsupported effort)
    //    must wrap into `gemini-api://modelcat/models/<model>`.
    for custom in [
        "claude-opus-5-5-high",
        "claude-opus-5-5-medium",
        "claude-opus-5-5-low",
        "claude-sonnet-5-5-high",
        "gemini-2.5-pro",
        "gemini-2.5-flash",
        "gemini-3-pro-high",
        "gemini-3.1-pro-medium",
        "gemini-3.1-pro-preview",
        "gemini-4-carbon-xhigh",
        "gemini-4-neon-max",
    ] {
        assert!(
            !is_agy_builtin_gemini_model(custom),
            "expected {custom} to NOT be recognized as built-in"
        );
        assert_eq!(
            format_agy_cli_model_arg(custom),
            format!("{AGY_CUSTOM_MODEL_URI_PREFIX}{custom}")
        );
    }

    // 3. Scoped models split scope into GOOGLE_GEMINI_BASE_URL and wrap only non-built-in slugs.
    let cases = [
        (
            "my/claude-opus-5-5-high",
            "http://127.0.0.1:19701/r/my",
            "gemini-api://modelcat/models/claude-opus-5-5-high",
        ),
        (
            "cat/claude-sonnet-5-5-high",
            "http://127.0.0.1:19701/r/cat",
            "gemini-api://modelcat/models/claude-sonnet-5-5-high",
        ),
        (
            "pin/work-agy/gemini-2.5-pro",
            "http://127.0.0.1:19701/r/pin/work-agy",
            "gemini-api://modelcat/models/gemini-2.5-pro",
        ),
        (
            "my/gemini-4-neon-high",
            "http://127.0.0.1:19701/r/my",
            "gemini-4-neon-high",
        ),
    ];
    for (input_model, expected_base, expected_cli_model) in cases {
        let plan = build_launch_plan(
            root.path(),
            "http://127.0.0.1:19701",
            "sk-test",
            Some(input_model),
            &[],
        )
        .unwrap();
        assert_eq!(plan.base_url, expected_base);
        assert_eq!(
            plan.env.get("GOOGLE_GEMINI_BASE_URL").map(String::as_str),
            Some(expected_base)
        );
        assert_eq!(
            plan.argv
                .windows(2)
                .find(|w| w[0] == "--model")
                .map(|w| w[1].as_str()),
            Some(expected_cli_model),
            "unexpected --model for {input_model}"
        );
        let parsed: serde_json::Value = serde_json::from_str(&plan.settings_json).unwrap();
        assert_eq!(parsed["model"], expected_cli_model);
    }

    // 4. Double-wrap guard: already-wrapped ModelCat custom URI is kept as-is.
    let prewrapped = "gemini-api://modelcat/models/claude-opus-5-5-high";
    assert_eq!(format_agy_cli_model_arg(prewrapped), prewrapped);
    let plan_prewrapped = build_launch_plan(
        root.path(),
        "http://127.0.0.1:19701",
        "sk-test",
        Some(prewrapped),
        &[],
    )
    .unwrap();
    assert_eq!(
        plan_prewrapped
            .argv
            .windows(2)
            .find(|w| w[0] == "--model")
            .map(|w| w[1].as_str()),
        Some(prewrapped)
    );

    // 5. Strict validation blocks URL smuggling, whitespace, path traversal, and invalid chars.
    for bad_model in [
        "gemini-api://evil.com/models/claude-opus-5-5-high",
        "https://evil.com/models/claude-opus-5-5-high",
        "http://127.0.0.1:9999/models/foo",
        "claude opus",
        "claude\topus",
        "../secret",
        "foo/../bar",
        "foo/./bar",
        "foo//bar",
        "/leading",
        "trailing/",
        "claude?alt=sse",
        "claude#frag",
        "claude\\bar",
        "claude:streamGenerateContent",
        "gemini-api://modelcat/models/",
        "gemini-api://modelcat/models/../escape",
        "gemini-api://modelcat/models/foo?bar=1",
    ] {
        assert!(
            build_launch_plan(
                root.path(),
                "http://127.0.0.1:19701",
                "sk-test",
                Some(bad_model),
                &[],
            )
            .is_err(),
            "expected invalid agy model '{bad_model}' to be rejected"
        );
    }

    // Codex still accepts Ollama colon tags (e.g. `qwen2.5:14b`) while rejecting URLs/traversal.
    assert!(build_codex_launch_plan(
        root.path(),
        "http://127.0.0.1:19701",
        "sk-test",
        Some("qwen2.5:14b"),
        &[],
    )
    .is_ok());
    assert!(build_codex_launch_plan(
        root.path(),
        "http://127.0.0.1:19701",
        "sk-test",
        Some("https://evil.com/model"),
        &[],
    )
    .is_err());
}

#[cfg(unix)]
#[test]
fn codex_supports_no_daemon_probes_help_output_and_handles_older_or_failing_binaries() {
    let root = TempDirGuard::new("codex-no-daemon-probe");
    let make_script = |name: &str, body: &str, executable: bool| -> PathBuf {
        let path = root.path().join(name);
        fs::write(&path, body).unwrap();
        let mode = if executable { 0o755 } else { 0o644 };
        fs::set_permissions(&path, fs::Permissions::from_mode(mode)).unwrap();
        path
    };

    // Modern codex advertising `--no-daemon` in `--help`.
    let modern = make_script(
        "codex-modern",
        "#!/bin/sh\nif [ \"$1\" = \"--help\" ]; then\n  printf 'Usage: codex [OPTIONS]\\n      --no-daemon\\n          Run without the shared background server\\n'\n  exit 0\nfi\nexit 1\n",
        true,
    );
    assert!(codex_supports_no_daemon(&modern));
    // Repeated call exercises the metadata-keyed cache.
    assert!(codex_supports_no_daemon(&modern));

    // Older codex without `--no-daemon`.
    let older = make_script(
        "codex-older",
        "#!/bin/sh\nprintf 'Usage: codex [OPTIONS]\\n  -c, --config <KEY=VALUE>\\n'\n",
        true,
    );
    assert!(!codex_supports_no_daemon(&older));

    // Similar flag prefix `--no-daemonize` must NOT false-match `--no-daemon`.
    let similar = make_script(
        "codex-similar",
        "#!/bin/sh\nprintf '      --no-daemonize   Stay in foreground\\n'\n",
        true,
    );
    assert!(!codex_supports_no_daemon(&similar));

    // Non-zero exit code fails safely to false even if stdout contains the text.
    let failing = make_script(
        "codex-fail",
        "#!/bin/sh\nprintf '      --no-daemon\\n'\nexit 2\n",
        true,
    );
    assert!(!codex_supports_no_daemon(&failing));

    // Non-executable and missing paths fail safely to false.
    let non_exec = make_script("codex-noexec", "#!/bin/sh\necho --no-daemon\n", false);
    assert!(!codex_supports_no_daemon(&non_exec));
    assert!(!codex_supports_no_daemon(&root.path().join("does-not-exist")));

    // Hanging binary times out cleanly and returns None (not cached).
    let slow = make_script("codex-slow", "#!/bin/sh\nsleep 5\n", true);
    assert_eq!(
        probe_codex_no_daemon_with_timeout(&slow, Duration::from_millis(80)),
        None
    );

    // Pure token-boundary parser sanity checks.
    assert!(help_output_supports_no_daemon("  -x, --no-daemon,  Run embedded"));
    assert!(help_output_supports_no_daemon("      --no-daemon\n"));
    assert!(!help_output_supports_no_daemon("      --no-daemonize\n"));
}
