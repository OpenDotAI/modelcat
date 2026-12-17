use std::fs;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use anyhow::{bail, Result};

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use super::terminal::{
    build_cmux_cli_spec, launch_cmux_with, posix_shell_quote, sweep_stale_ephemeral_scripts,
    LaunchCommandSpec, STALE_EPHEMERAL_SCRIPT_MAX_AGE,
};
use super::tests_detection::TempDirGuard;
use super::*;

#[cfg(unix)]
#[test]
fn ephemeral_script_executes_codex_plan_and_never_touches_codex_config_toml() {
    let _home_lock = crate::codex_catalog::HOME_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let root = TempDirGuard::new("codex-exec-e2e");
    let fake_home = root.path().join("home");
    let codex_dir = fake_home.join(".codex");
    let config_file = codex_dir.join("config.toml");
    let project = root.path().join("codex 'proj'");
    let launchers = root.path().join("launchers");
    let fake_bin = root.path().join("fake-bin");
    let capture = root.path().join("captured.txt");
    fs::create_dir_all(&codex_dir).unwrap();
    fs::create_dir_all(&project).unwrap();
    fs::create_dir_all(&fake_bin).unwrap();

    let sentinel = b"model_provider = \"openai\"\n";
    fs::write(&config_file, sentinel).unwrap();

    let fake_codex = fake_bin.join("codex");
    let fake_codex_body = format!(
        "#!/bin/sh\n\
             {{\n\
               printf 'PWD=%s\\n' \"$(pwd -P)\"\n\
               printf 'KEY=%s\\n' \"$MODELCAT_API_KEY\"\n\
               printf 'ARGC=%s\\n' \"$#\"\n\
               for arg in \"$@\"; do\n\
                 printf 'ARG=%s\\n' \"$arg\"\n\
               done\n\
             }} > {out}\n",
        out = posix_shell_quote(capture.to_str().unwrap())
    );
    fs::write(&fake_codex, fake_codex_body).unwrap();
    fs::set_permissions(&fake_codex, fs::Permissions::from_mode(0o700)).unwrap();

    let original_home = std::env::var_os("HOME");
    std::env::set_var("HOME", &fake_home);

    let secret = "sk-codex-'quote'-42";
    let run_res = (|| -> Result<(PathBuf, std::process::ExitStatus)> {
        let plan = build_codex_launch_plan(
            &project,
            "http://127.0.0.1:19701/",
            secret,
            Some("gpt-5.4"),
            &["--full-auto".to_string()],
        )?;
        let script = write_ephemeral_script(&launchers, &plan)?;
        let mode = fs::metadata(&script)?.permissions().mode() & 0o777;
        assert_eq!(mode, 0o700);
        assert!(
            script
                .file_name()
                .and_then(|s| s.to_str())
                .is_some_and(|n| n.starts_with("codex-") && n.ends_with(".command"))
        );
        let syntax = Command::new("/bin/sh").arg("-n").arg(&script).status()?;
        assert!(syntax.success());

        let path_env = format!(
            "{}:{}",
            fake_bin.display(),
            std::env::var("PATH").unwrap_or_default()
        );
        let status = Command::new("/bin/sh")
            .arg(&script)
            .env("PATH", path_env)
            .status()?;
        Ok((script, status))
    })();

    if let Some(prev) = original_home {
        std::env::set_var("HOME", prev);
    } else {
        std::env::remove_var("HOME");
    }

    let (script, status) = run_res.unwrap();
    assert!(status.success());
    let deadline = std::time::Instant::now() + Duration::from_secs(6);
    while script.exists() && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(!script.exists(), "ephemeral codex script must self-delete");
    assert_eq!(
        fs::read(&config_file).unwrap().as_slice(),
        sentinel,
        "~/.codex/config.toml must remain untouched"
    );

    let captured = fs::read_to_string(&capture).unwrap();
    let canonical_project = fs::canonicalize(&project).unwrap();
    assert!(captured.contains(&format!("PWD={}\n", canonical_project.display())));
    assert!(captured.contains(&format!("KEY={secret}\n")));
    assert!(captured.contains("ARGC=7\n"));
    assert!(captured.contains("ARG=-c\n"));
    assert!(captured.contains("ARG=model_provider=\"modelcat\"\n"));
    assert!(captured.contains(
        "ARG=model_providers.modelcat={ name=\"ModelCat\", base_url=\"http://127.0.0.1:19701/v1\", env_key=\"MODELCAT_API_KEY\", wire_api=\"responses\" }\n"
    ));
    assert!(captured.contains("ARG=-m\n"));
    assert!(captured.contains("ARG=gpt-5.4\n"));
    assert!(captured.contains("ARG=--full-auto\n"));
}

#[test]
fn detect_terminals_ignores_ghostty_bundled_inside_cmux_app() {
    let dir = TempDirGuard::new("cmux-ghostty-isolation");
    let apps = dir.path().join("Applications");
    let cmux_bin = apps.join("cmux.app/Contents/Resources/bin");
    fs::create_dir_all(&cmux_bin).unwrap();
    fs::write(cmux_bin.join("cmux"), b"#!/bin/sh\n").unwrap();
    fs::write(cmux_bin.join("ghostty"), b"#!/bin/sh\n").unwrap();

    let detected = detect_terminals_in(&[&apps], &[&cmux_bin]);
    let cmux = detected.iter().find(|t| t.id == TerminalApp::Cmux).unwrap();
    let ghostty = detected.iter().find(|t| t.id == TerminalApp::Ghostty).unwrap();
    assert!(cmux.available, "cmux.app should be detected");
    assert!(
        !ghostty.available,
        "ghostty binary bundled inside cmux.app must NOT mark Ghostty as installed"
    );
}

#[test]
fn cmux_cold_boot_opens_app_without_script_and_polls_focus_workspace() {
    let root = TempDirGuard::new("cmux-cold-boot");
    let bins = root.path().join("bin");
    fs::create_dir_all(&bins).unwrap();
    let cmux_bin = bins.join("cmux");
    fs::write(&cmux_bin, b"#!/bin/sh\n").unwrap();
    let script = root.path().join("agy-cold.command");
    fs::write(&script, b"#!/bin/sh\n").unwrap();
    let project = "/tmp/cmux-project";

    // 1. Cold-boot succeeds on 3rd poll after pure `open -a cmux`.
    let mut calls: Vec<LaunchCommandSpec> = Vec::new();
    let mut primary_calls = 0usize;
    let res = launch_cmux_with(
        project,
        &script,
        &[bins.as_path()],
        |spec| {
            calls.push(spec.clone());
            if spec.program == "open" {
                return Ok(());
            }
            primary_calls += 1;
            if primary_calls >= 3 {
                Ok(())
            } else {
                bail!("socket not ready")
            }
        },
        Duration::ZERO,
        5,
    );
    assert!(res.is_ok());
    assert_eq!(calls.len(), 4);
    assert_eq!(calls[0].program, cmux_bin.to_str().unwrap());
    assert_eq!(
        calls[0].args[0..7],
        [
            "new-workspace",
            "--name",
            "Antigravity（cmux-project）",
            "--cwd",
            project,
            "--focus",
            "true"
        ]
    );
    // Boot call MUST be pure `open -a cmux` with NO script path argument.
    assert_eq!(calls[1].program, "open");
    assert_eq!(calls[1].args, vec!["-a", "cmux"]);
    assert_eq!(calls[2].program, cmux_bin.to_str().unwrap());
    assert_eq!(calls[3].program, cmux_bin.to_str().unwrap());

    // 2. If polling times out, falls back to `open -a cmux <script>`.
    let mut fallback_calls: Vec<LaunchCommandSpec> = Vec::new();
    let res = launch_cmux_with(
        project,
        &script,
        &[bins.as_path()],
        |spec| {
            fallback_calls.push(spec.clone());
            if spec.program == "open" {
                Ok(())
            } else {
                bail!("socket still unavailable")
            }
        },
        Duration::ZERO,
        2,
    );
    assert!(res.is_ok());
    assert_eq!(fallback_calls.len(), 5);
    assert_eq!(fallback_calls[1].args, vec!["-a", "cmux"]);
    assert_eq!(
        fallback_calls[4].args,
        vec!["-a", "cmux", script.to_str().unwrap()]
    );
}

#[test]
fn sweep_stale_ephemeral_scripts_cleans_only_expired_command_files() {
    let root = TempDirGuard::new("agy-sweep");
    let stale = root.path().join("old.command");
    let keep_other = root.path().join("notes.txt");
    fs::write(&stale, b"#!/bin/sh\n").unwrap();
    fs::write(&keep_other, b"keep").unwrap();

    // Zero max_age sweeps *.command immediately while leaving non-.command files alone.
    sweep_stale_ephemeral_scripts(root.path(), Duration::ZERO);
    assert!(!stale.exists(), "expired .command file should be swept");
    assert!(keep_other.exists(), "non-.command file must remain untouched");

    // Fresh .command file is preserved under the 1-hour threshold.
    let fresh = root.path().join("fresh.command");
    fs::write(&fresh, b"#!/bin/sh\n").unwrap();
    sweep_stale_ephemeral_scripts(root.path(), STALE_EPHEMERAL_SCRIPT_MAX_AGE);
    assert!(fresh.exists(), "fresh .command file should not be swept");
}

#[test]
fn build_cmux_cli_spec_sets_readable_workspace_name_with_fallback() {
    let cmux_bin = Path::new("/Applications/cmux.app/Contents/Resources/bin/cmux");

    let codex_spec = build_cmux_cli_spec(
        cmux_bin,
        "/Users/creek/Downloads",
        Path::new("/tmp/codex-1234.command"),
    )
    .unwrap();
    assert_eq!(
        codex_spec.args[0..3],
        ["new-workspace", "--name", "Codex（Downloads）"]
    );

    let agy_spec = build_cmux_cli_spec(
        cmux_bin,
        "/Volumes/Lexar SSD/Dev/modelcat/repo",
        Path::new("/tmp/agy-5678.command"),
    )
    .unwrap();
    assert_eq!(
        agy_spec.args[0..3],
        ["new-workspace", "--name", "Antigravity（repo）"]
    );

    let claude_spec = build_cmux_cli_spec(
        cmux_bin,
        "/Volumes/Lexar SSD/Dev/modelcat/repo",
        Path::new("/tmp/claude-4321.command"),
    )
    .unwrap();
    assert_eq!(
        claude_spec.args[0..3],
        ["new-workspace", "--name", "Claude（repo）"]
    );

    let generic_spec = build_cmux_cli_spec(
        cmux_bin,
        "/Users/creek/workspace",
        Path::new("/tmp/launcher-9999.command"),
    )
    .unwrap();
    assert_eq!(
        generic_spec.args[0..3],
        ["new-workspace", "--name", "workspace"]
    );

    let fallback_spec = build_cmux_cli_spec(
        cmux_bin,
        "/",
        Path::new("/tmp/codex-root.command"),
    )
    .unwrap();
    assert_eq!(
        fallback_spec.args[0..3],
        ["new-workspace", "--name", "ModelCat"]
    );

    let empty_spec = build_cmux_cli_spec(
        cmux_bin,
        "",
        Path::new("/tmp/codex-empty.command"),
    )
    .unwrap();
    assert_eq!(
        empty_spec.args[0..3],
        ["new-workspace", "--name", "ModelCat"]
    );
}

#[test]
fn build_claude_launch_plan_escapes_masks_key_and_includes_base_url_and_model() {
    let root = TempDirGuard::new("claude-plan");
    let project = root.path().join("my 'claude' repo");
    fs::create_dir_all(&project).unwrap();

    let secret = "mc-claude-'secret'-54321";
    let plan = build_claude_launch_plan(
        &project,
        "http://127.0.0.1:19701///",
        secret,
        Some("claude-sonnet-4-5"),
        &["--print".to_string(), "explain 'diff'".to_string()],
    )
    .unwrap();

    assert_eq!(plan.base_url, "http://127.0.0.1:19701");
    assert_eq!(plan.project_dir, project.to_str().unwrap());
    assert_eq!(plan.env.len(), 4);
    assert!(!plan.env.contains_key("ANTHROPIC_API_KEY"));
    assert_eq!(
        plan.env.get("ANTHROPIC_AUTH_TOKEN").map(String::as_str),
        Some(secret)
    );
    assert_eq!(
        plan.env.get("ANTHROPIC_BASE_URL").map(String::as_str),
        Some("http://127.0.0.1:19701")
    );
    assert_eq!(
        plan.env.get("ANTHROPIC_MODEL").map(String::as_str),
        Some("claude-sonnet-4-5")
    );
    assert_eq!(
        plan.env
            .get("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC")
            .map(String::as_str),
        Some("1")
    );
    assert!(!plan.env.contains_key("ANTHROPIC_DEFAULT_HAIKU_MODEL"));
    assert!(!plan.env.contains_key("ANTHROPIC_SMALL_FAST_MODEL"));
    assert_eq!(
        plan.argv,
        vec![
            "claude",
            "--model",
            "claude-sonnet-4-5",
            "--print",
            "explain 'diff'",
        ]
    );

    let expected_dir = posix_shell_quote(project.to_str().unwrap());
    assert!(plan
        .shell_command
        .starts_with(&format!("cd {expected_dir} && env -u ANTHROPIC_API_KEY ")));
    assert!(plan
        .shell_command
        .contains("ANTHROPIC_AUTH_TOKEN='mc-claude-'\\''secret'\\''-54321'"));
    assert!(plan
        .shell_command
        .contains("ANTHROPIC_BASE_URL='http://127.0.0.1:19701'"));
    assert!(plan
        .shell_command
        .contains("ANTHROPIC_MODEL='claude-sonnet-4-5'"));
    assert!(plan
        .shell_command
        .contains("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1'"));
    assert!(plan.shell_command.contains(
        "claude --model 'claude-sonnet-4-5' '--print' 'explain '\\''diff'\\'''"
    ));

    // Display command masks the secret and NEVER leaks any part of api_key.
    assert!(plan
        .display_command
        .contains("env -u ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN='••••'"));
    assert!(plan
        .display_command
        .contains("ANTHROPIC_BASE_URL='http://127.0.0.1:19701'"));
    assert!(plan
        .display_command
        .contains("ANTHROPIC_MODEL='claude-sonnet-4-5'"));
    assert!(plan
        .display_command
        .contains("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1'"));
    assert!(!plan.display_command.contains(secret));
    assert!(!plan.display_command.contains("mc-claude"));
    assert!(!plan.settings_json.contains(secret));

    // Pooled local models also leave Haiku / small-fast unpinned.
    let pooled_plan = build_claude_launch_plan(
        &project,
        "http://127.0.0.1:19701",
        secret,
        Some("pool/claude-sonnet-4-5"),
        &[],
    )
    .unwrap();
    assert!(!pooled_plan.env.contains_key("ANTHROPIC_DEFAULT_HAIKU_MODEL"));
    assert!(!pooled_plan.env.contains_key("ANTHROPIC_SMALL_FAST_MODEL"));

    // Pinned / CAT models (my/*, cat/*, pin/*) move the route scope into ANTHROPIC_BASE_URL
    // and pass the bare official model slug to Claude Code (while STILL pinning background
    // Haiku / small-fast helper calls to that bare model slug so they stay inside the scope).
    for (input_model, expected_base, expected_bare) in [
        ("my/claude-sonnet-4-6", "http://127.0.0.1:19701/r/my", "claude-sonnet-4-6"),
        ("cat/claude-sonnet-4-6", "http://127.0.0.1:19701/r/cat", "claude-sonnet-4-6"),
        (
            "cat/main/claude-sonnet-4-6",
            "http://127.0.0.1:19701/r/cat/main",
            "claude-sonnet-4-6",
        ),
        (
            "cat/main/my/claude-sonnet-4-6",
            "http://127.0.0.1:19701/r/cat/main/my",
            "claude-sonnet-4-6",
        ),
        (
            "pin/work-claude/claude-sonnet-4-6",
            "http://127.0.0.1:19701/r/pin/work-claude",
            "claude-sonnet-4-6",
        ),
        // Legacy connection/* fallback cannot be reduced to a bare slug, so base_url stays unscoped.
        (
            "connection/cat1/deadbeef",
            "http://127.0.0.1:19701",
            "connection/cat1/deadbeef",
        ),
    ] {
        let pinned_plan = build_claude_launch_plan(
            &project,
            "http://127.0.0.1:19701",
            secret,
            Some(input_model),
            &[],
        )
        .unwrap();
        assert_eq!(pinned_plan.base_url, expected_base, "base_url for {input_model}");
        assert_eq!(
            pinned_plan.env.get("ANTHROPIC_BASE_URL").map(String::as_str),
            Some(expected_base),
            "ANTHROPIC_BASE_URL for {input_model}"
        );
        assert_eq!(
            pinned_plan.env.get("ANTHROPIC_MODEL").map(String::as_str),
            Some(expected_bare),
            "ANTHROPIC_MODEL for {input_model}"
        );
        assert_eq!(
            pinned_plan
                .env
                .get("ANTHROPIC_DEFAULT_HAIKU_MODEL")
                .map(String::as_str),
            Some(expected_bare),
            "expected Haiku model pin for {input_model}"
        );
        assert_eq!(
            pinned_plan
                .env
                .get("ANTHROPIC_SMALL_FAST_MODEL")
                .map(String::as_str),
            Some(expected_bare),
            "expected small-fast model pin for {input_model}"
        );
        assert_eq!(
            pinned_plan.argv,
            vec!["claude", "--model", expected_bare],
            "argv for {input_model}"
        );
        assert!(pinned_plan
            .shell_command
            .contains(&format!("ANTHROPIC_BASE_URL='{expected_base}'")));
        assert!(pinned_plan
            .shell_command
            .contains(&format!("ANTHROPIC_DEFAULT_HAIKU_MODEL='{expected_bare}'")));
        assert!(pinned_plan
            .shell_command
            .contains(&format!("ANTHROPIC_SMALL_FAST_MODEL='{expected_bare}'")));
    }
}

#[test]
fn cross_pool_auto_launch_plans_emit_r_auto_and_bare_slug_vs_locked_scope() {
    let root = TempDirGuard::new("cross-pool-auto-plans");

    // Explicit `my/*` stays locked to `/r/my` EVEN when `cross_pool_auto == true`!
    let codex_explicit_my = build_codex_launch_plan_with_auto(
        root.path(),
        "http://127.0.0.1:19701",
        "tok_secret",
        Some("my/gpt-6-luna"),
        &[],
        true,
    )
    .unwrap();
    assert_eq!(codex_explicit_my.base_url, "http://127.0.0.1:19701/r/my");
    assert!(codex_explicit_my
        .argv
        .iter()
        .any(|a| a.contains(r#"base_url="http://127.0.0.1:19701/r/my/v1""#)));
    assert_eq!(
        codex_explicit_my.argv.windows(2).find(|w| w[0] == "-m"),
        Some(&["-m".to_string(), "gpt-6-luna".to_string()][..])
    );

    // Bare unscoped model with `cross_pool_auto == true` emits `/r/auto`.
    let codex_auto = build_codex_launch_plan_with_auto(
        root.path(),
        "http://127.0.0.1:19701",
        "tok_secret",
        Some("gpt-6-luna"),
        &[],
        true,
    )
    .unwrap();
    assert_eq!(codex_auto.base_url, "http://127.0.0.1:19701/r/auto");
    assert!(codex_auto
        .argv
        .iter()
        .any(|a| a.contains(r#"base_url="http://127.0.0.1:19701/r/auto/v1""#)));
    assert_eq!(
        codex_auto.argv.windows(2).find(|w| w[0] == "-m"),
        Some(&["-m".to_string(), "gpt-6-luna".to_string()][..])
    );

    let codex_locked = build_codex_launch_plan_with_auto(
        root.path(),
        "http://127.0.0.1:19701",
        "tok_secret",
        Some("my/gpt-6-luna"),
        &[],
        false,
    )
    .unwrap();
    assert_eq!(codex_locked.base_url, "http://127.0.0.1:19701/r/my");
    assert!(codex_locked
        .argv
        .iter()
        .any(|a| a.contains(r#"base_url="http://127.0.0.1:19701/r/my/v1""#)));
    assert_eq!(
        codex_locked.argv.windows(2).find(|w| w[0] == "-m"),
        Some(&["-m".to_string(), "gpt-6-luna".to_string()][..])
    );

    // Explicit `my/*` Claude stays locked to `/r/my` and pins Haiku helpers even when `cross_pool_auto == true`.
    let claude_explicit_my = build_claude_launch_plan_with_auto(
        root.path(),
        "http://127.0.0.1:19701",
        "tok_secret",
        Some("my/claude-fable-5-2"),
        &[],
        true,
    )
    .unwrap();
    assert_eq!(claude_explicit_my.base_url, "http://127.0.0.1:19701/r/my");
    assert_eq!(
        claude_explicit_my.env.get("ANTHROPIC_BASE_URL").map(String::as_str),
        Some("http://127.0.0.1:19701/r/my")
    );
    assert_eq!(
        claude_explicit_my.env.get("ANTHROPIC_MODEL").map(String::as_str),
        Some("claude-fable-5-2")
    );
    assert_eq!(
        claude_explicit_my
            .env
            .get("ANTHROPIC_DEFAULT_HAIKU_MODEL")
            .map(String::as_str),
        Some("claude-fable-5-2")
    );

    // Bare unscoped Claude model with `cross_pool_auto == true` emits `/r/auto` and pins helpers.
    let claude_auto_bare = build_claude_launch_plan_with_auto(
        root.path(),
        "http://127.0.0.1:19701",
        "tok_secret",
        Some("claude-fable-5-2"),
        &[],
        true,
    )
    .unwrap();
    assert_eq!(claude_auto_bare.base_url, "http://127.0.0.1:19701/r/auto");
    assert_eq!(
        claude_auto_bare.env.get("ANTHROPIC_BASE_URL").map(String::as_str),
        Some("http://127.0.0.1:19701/r/auto")
    );
    assert_eq!(
        claude_auto_bare
            .env
            .get("ANTHROPIC_DEFAULT_HAIKU_MODEL")
            .map(String::as_str),
        Some("claude-fable-5-2")
    );

    // Explicit `cat/*` AGY stays locked to `/r/cat` even when `cross_pool_auto == true`.
    let agy_explicit_cat = build_launch_plan_with_auto(
        root.path(),
        "http://127.0.0.1:19701",
        "tok_secret",
        Some("cat/gemini-2.5-pro"),
        &[],
        true,
    )
    .unwrap();
    assert_eq!(agy_explicit_cat.base_url, "http://127.0.0.1:19701/r/cat");
    assert_eq!(
        agy_explicit_cat.env.get("GOOGLE_GEMINI_BASE_URL").map(String::as_str),
        Some("http://127.0.0.1:19701/r/cat")
    );
    assert!(agy_explicit_cat
        .settings_json
        .contains(r#""model":"gemini-api://modelcat/models/gemini-2.5-pro""#));
    assert_eq!(
        agy_explicit_cat.argv.windows(2).find(|w| w[0] == "--model"),
        Some(
            &[
                "--model".to_string(),
                "gemini-api://modelcat/models/gemini-2.5-pro".to_string()
            ][..]
        )
    );

    // Auto (`None`) and bare unscoped AGY model with `cross_pool_auto == true` emit `/r/auto`.
    let agy_auto_none = build_launch_plan_with_auto(
        root.path(),
        "http://127.0.0.1:19701",
        "tok_secret",
        None,
        &[],
        true,
    )
    .unwrap();
    assert_eq!(agy_auto_none.base_url, "http://127.0.0.1:19701/r/auto");
    let agy_auto_bare = build_launch_plan_with_auto(
        root.path(),
        "http://127.0.0.1:19701",
        "tok_secret",
        Some("gemini-2.5-pro"),
        &[],
        true,
    )
    .unwrap();
    assert_eq!(agy_auto_bare.base_url, "http://127.0.0.1:19701/r/auto");

    // Legacy `pool/` and `connection/` stay untouched even when `cross_pool_auto == true`.
    assert_eq!(
        apply_cross_pool_auto_scope("http://127.0.0.1:19701", Some("pool/gpt-6-luna")),
        ("http://127.0.0.1:19701".to_string(), Some("pool/gpt-6-luna".to_string()))
    );
    assert_eq!(
        apply_cross_pool_auto_scope("http://127.0.0.1:19701", Some("connection/abc/def")),
        ("http://127.0.0.1:19701".to_string(), Some("connection/abc/def".to_string()))
    );
    // Explicit `my/`, `cat/`, `pin/` scopes preserve their locked scope path (never `/r/auto`).
    assert_eq!(
        apply_cross_pool_auto_scope("http://127.0.0.1:19701/v1", Some("my/gpt-6-luna")),
        ("http://127.0.0.1:19701/r/my/v1".to_string(), Some("gpt-6-luna".to_string()))
    );
    assert_eq!(
        apply_cross_pool_auto_scope("http://127.0.0.1:19701/v1", Some("cat/alpha/my/gpt-6-luna")),
        ("http://127.0.0.1:19701/r/cat/alpha/my/v1".to_string(), Some("gpt-6-luna".to_string()))
    );
    assert_eq!(
        apply_cross_pool_auto_scope("http://127.0.0.1:19701", Some("pin/nova/gemini-4-neon")),
        ("http://127.0.0.1:19701/r/pin/nova".to_string(), Some("gemini-4-neon".to_string()))
    );
    // Bare model and `None` emit `/r/auto`.
    assert_eq!(
        apply_cross_pool_auto_scope("http://127.0.0.1:19701/v1", Some("gpt-6-luna")),
        ("http://127.0.0.1:19701/r/auto/v1".to_string(), Some("gpt-6-luna".to_string()))
    );
    assert_eq!(
        apply_cross_pool_auto_scope("http://127.0.0.1:19701/v1", None),
        ("http://127.0.0.1:19701/r/auto/v1".to_string(), None)
    );
}

#[test]
fn split_launcher_route_scope_moves_scope_to_base_url_and_preserves_bare_slug() {
    assert_eq!(
        split_launcher_route_scope("http://127.0.0.1:19701", "my/gpt-6-luna"),
        ("http://127.0.0.1:19701/r/my".to_string(), "gpt-6-luna".to_string())
    );
    assert_eq!(
        split_launcher_route_scope("http://127.0.0.1:19701/v1", "my/gpt-6-luna"),
        ("http://127.0.0.1:19701/r/my/v1".to_string(), "gpt-6-luna".to_string())
    );
    assert_eq!(
        split_launcher_route_scope("http://127.0.0.1:19701", "cat/gpt-6-luna"),
        ("http://127.0.0.1:19701/r/cat".to_string(), "gpt-6-luna".to_string())
    );
    assert_eq!(
        split_launcher_route_scope("http://127.0.0.1:19701", "cat/main/gpt-6-luna"),
        ("http://127.0.0.1:19701/r/cat/main".to_string(), "gpt-6-luna".to_string())
    );
    assert_eq!(
        split_launcher_route_scope("http://127.0.0.1:19701", "cat/main/my/gpt-6-luna"),
        ("http://127.0.0.1:19701/r/cat/main/my".to_string(), "gpt-6-luna".to_string())
    );
    assert_eq!(
        split_launcher_route_scope("http://127.0.0.1:19701", "pin/conn_1/gpt-6-luna"),
        ("http://127.0.0.1:19701/r/pin/conn_1".to_string(), "gpt-6-luna".to_string())
    );
    // Hostname literally named `v1` must never be mistaken for a `/v1` path segment.
    assert_eq!(
        split_launcher_route_scope("http://v1", "my/gpt-6-luna"),
        ("http://v1/r/my".to_string(), "gpt-6-luna".to_string())
    );
    // Pin target literally named `v1` must still receive `/v1` in Codex base_url.
    let root_v1 = TempDirGuard::new("codex-pin-v1");
    let codex_pin_v1 = build_codex_launch_plan(
        root_v1.path(),
        "http://127.0.0.1:19701",
        "sk-test",
        Some("pin/v1/gpt-5.4"),
        &[],
    )
    .unwrap();
    assert_eq!(codex_pin_v1.base_url, "http://127.0.0.1:19701/r/pin/v1");
    assert!(
        codex_pin_v1
            .argv
            .iter()
            .any(|a| a.contains(r#"base_url="http://127.0.0.1:19701/r/pin/v1/v1""#)),
        "pin target named `v1` must still append Codex `/v1` suffix: {:?}",
        codex_pin_v1.argv
    );
    // Idempotent when base_url already carries the matching scope.
    assert_eq!(
        split_launcher_route_scope("http://127.0.0.1:19701/r/my", "my/gpt-6-luna"),
        ("http://127.0.0.1:19701/r/my".to_string(), "gpt-6-luna".to_string())
    );
    // Bare, pooled, legacy connection/*, and unsafe traversal scopes stay untouched.
    for (base, model) in [
        ("http://127.0.0.1:19701", "gpt-6-luna"),
        ("http://127.0.0.1:19701", "pool/gpt-6-luna"),
        ("http://127.0.0.1:19701", "connection/conn1/abcdef"),
        ("http://127.0.0.1:19701", "pin/../gpt-6-luna"),
        ("http://127.0.0.1:19701", "cat/../gpt-6-luna"),
        ("http://127.0.0.1:19701", "cat/v1/gpt-6-luna"),
        ("http://127.0.0.1:19701", "pin/bad$id/gpt-6-luna"),
        ("http://127.0.0.1:19701", "my/"),
        ("http://127.0.0.1:19701", "my/.."),
        ("http://127.0.0.1:19701?x=1", "my/gpt-6-luna"),
        ("http://127.0.0.1:19701/r/cat", "my/gpt-6-luna"),
    ] {
        assert_eq!(
            split_launcher_route_scope(base, model),
            (base.to_string(), model.to_string()),
            "must not rewrite ({base}, {model})"
        );
    }
}

#[test]
fn agy_model_slug_validation_and_formatting_reject_percent_smuggling_foreign_urls_and_empty_inputs()
{
    let root = TempDirGuard::new("agy-slug-hardening");

    // Empty / whitespace inputs format to empty string consistently.
    assert_eq!(format_agy_cli_model_arg(""), "");
    assert_eq!(format_agy_cli_model_arg("   \t  "), "");

    // Foreign gemini-api:// URLs and percent-encoded smuggling payloads must NEVER pass through.
    for rejected in [
        "cat%2fclaude-opus-5-5-high",
        "foo%3acountTokens",
        "claude%3falt=sse",
        "claude%23frag",
        "gemini-api://evil.com/models/foo",
        "gemini-api://modelcat/models/",
        "gemini-api://modelcat/models/cat%2fclaude-opus-5-5-high",
        "gemini-api://modelcat/models/foo%3acountTokens",
    ] {
        assert_eq!(
            format_agy_cli_model_arg(rejected),
            "",
            "format_agy_cli_model_arg must reject '{rejected}'"
        );
        assert!(
            build_launch_plan(
                root.path(),
                "http://127.0.0.1:19701",
                "sk-test",
                Some(rejected),
                &[],
            )
            .is_err(),
            "build_launch_plan must reject '{rejected}'"
        );
    }

    // Percent-encoding smuggling is also rejected for Codex and Claude launch plans.
    for pct_slug in ["cat%2fclaude-opus-5-5-high", "foo%3acountTokens"] {
        assert!(
            build_codex_launch_plan(
                root.path(),
                "http://127.0.0.1:19701",
                "sk-test",
                Some(pct_slug),
                &[],
            )
            .is_err(),
            "build_codex_launch_plan must reject '{pct_slug}'"
        );
        assert!(
            build_claude_launch_plan(
                root.path(),
                "http://127.0.0.1:19701",
                "sk-test",
                Some(pct_slug),
                &[],
            )
            .is_err(),
            "build_claude_launch_plan must reject '{pct_slug}'"
        );
    }
}

#[test]
fn codex_no_daemon_flag_placement_backward_compat_and_dedup_rules() {
    let root = TempDirGuard::new("codex-no-daemon");

    // 1. codex_no_daemon = true adds `--no-daemon` immediately before `-c` and formats cleanly.
    let on = build_codex_launch_plan_with_options(
        root.path(),
        "http://127.0.0.1:19701",
        "sk-secret",
        Some("gpt-5.4"),
        &["--search".to_string()],
        true,
        true,
        true,
    )
    .unwrap();
    assert_eq!(on.argv[0], "codex");
    assert_eq!(on.argv[1], CODEX_NO_DAEMON_ARG);
    assert_eq!(on.argv[2], "-c");
    assert_eq!(on.argv[3], "model_provider=\"modelcat\"");
    assert_eq!(on.argv[4], "-c");
    assert_eq!(on.argv[6], "-m");
    assert_eq!(on.argv[7], "gpt-5.4");
    assert_eq!(on.argv[8], CODEX_SKIP_PERMISSIONS_ARG);
    assert_eq!(on.argv[9], "--search");
    assert!(
        on.shell_command.contains(
            "codex --no-daemon -c 'model_provider=\"modelcat\"' -c 'model_providers.modelcat={ name=\"ModelCat\", base_url=\"http://127.0.0.1:19701/v1\", env_key=\"MODELCAT_API_KEY\", wire_api=\"responses\" }' -m 'gpt-5.4' --dangerously-bypass-approvals-and-sandbox '--search'"
        ),
        "unexpected formatted shell_command: {}",
        on.shell_command
    );
    assert!(on.display_command.contains("codex --no-daemon -c "));
    assert!(!on.display_command.contains("sk-secret"));

    // 2. codex_no_daemon = false omits `--no-daemon` (older Codex compatibility).
    let off = build_codex_launch_plan_with_options(
        root.path(),
        "http://127.0.0.1:19701",
        "sk-secret",
        Some("gpt-5.4"),
        &[],
        true,
        false,
        false,
    )
    .unwrap();
    assert_eq!(off.argv[0], "codex");
    assert_eq!(off.argv[1], "-c");
    assert!(!off.argv.iter().any(|a| a == CODEX_NO_DAEMON_ARG));
    assert!(!off.shell_command.contains(CODEX_NO_DAEMON_ARG));
    assert!(!off.display_command.contains(CODEX_NO_DAEMON_ARG));

    // 3. extra_args already containing `--no-daemon` does NOT duplicate it.
    let dedup = build_codex_launch_plan_with_options(
        root.path(),
        "http://127.0.0.1:19701",
        "sk-secret",
        Some("gpt-5.4"),
        &[CODEX_NO_DAEMON_ARG.to_string()],
        true,
        false,
        true,
    )
    .unwrap();
    assert_eq!(
        dedup
            .argv
            .iter()
            .filter(|a| a.as_str() == CODEX_NO_DAEMON_ARG)
            .count(),
        1
    );

    // 4. extra_args containing `--remote` or `--remote=<addr>` suppresses `--no-daemon`.
    for remote_args in [
        vec!["--remote".to_string(), "ws://127.0.0.1:4500".to_string()],
        vec!["--remote=ws://127.0.0.1:4500".to_string()],
    ] {
        let remote_plan = build_codex_launch_plan_with_options(
            root.path(),
            "http://127.0.0.1:19701",
            "sk-secret",
            Some("gpt-5.4"),
            &remote_args,
            true,
            false,
            true,
        )
        .unwrap();
        assert!(
            !remote_plan.argv.iter().any(|a| a == CODEX_NO_DAEMON_ARG),
            "must omit --no-daemon when extra_args={remote_args:?}"
        );
    }

    // 5. `--remote` appearing only after `--` (positional prompt text) still allows `--no-daemon`.
    let after_dd = build_codex_launch_plan_with_options(
        root.path(),
        "http://127.0.0.1:19701",
        "sk-secret",
        Some("gpt-5.4"),
        &["--".to_string(), "--remote".to_string()],
        true,
        false,
        true,
    )
    .unwrap();
    assert_eq!(after_dd.argv[1], CODEX_NO_DAEMON_ARG);
}
