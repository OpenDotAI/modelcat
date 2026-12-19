use std::fs;
use std::process::Command;
use std::time::Duration;

use anyhow::{bail, Result};

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use super::terminal::{
    build_terminal_cold_start_spec, execute_launch_spec_with_timeout,
    is_terminal_running_from_pgrep_code, launch_herdr_with, launch_terminal_app_with,
    posix_shell_quote, LaunchCommandSpec, HERDR_SETUP_INCOMPLETE_ERROR,
};
use super::tests_detection::TempDirGuard;
use super::*;

#[test]
fn codex_and_agy_launch_plans_emit_scoped_base_url_and_bare_model_slug() {
    let root = TempDirGuard::new("scoped-launch-plans");
    for (model, expected_scope_base, expected_bare) in [
        ("my/gpt-6-luna", "http://127.0.0.1:19701/r/my", "gpt-6-luna"),
        ("cat/gpt-6-luna", "http://127.0.0.1:19701/r/cat", "gpt-6-luna"),
        (
            "cat/main/gpt-6-luna",
            "http://127.0.0.1:19701/r/cat/main",
            "gpt-6-luna",
        ),
        (
            "cat/main/my/gpt-6-luna",
            "http://127.0.0.1:19701/r/cat/main/my",
            "gpt-6-luna",
        ),
        (
            "pin/conn_1/gpt-6-luna",
            "http://127.0.0.1:19701/r/pin/conn_1",
            "gpt-6-luna",
        ),
    ] {
        let codex = build_codex_launch_plan(
            root.path(),
            "http://127.0.0.1:19701",
            "sk-test",
            Some(model),
            &[],
        )
        .unwrap();
        assert_eq!(codex.base_url, expected_scope_base);
        assert!(
            codex
                .argv
                .iter()
                .any(|a| a.contains(&format!("base_url=\"{expected_scope_base}/v1\""))),
            "codex argv must embed scoped /v1 base_url for {model}: {:?}",
            codex.argv
        );
        assert_eq!(
            codex.argv.windows(2).find(|w| w[0] == "-m").map(|w| w[1].as_str()),
            Some(expected_bare),
            "codex -m must be bare model slug for {model}"
        );
        assert!(codex
            .settings_json
            .contains(&format!(r#""base_url":"{expected_scope_base}/v1""#)));
        assert!(codex
            .settings_json
            .contains(&format!(r#""model":"{expected_bare}""#)));
    }

    for (model, expected_scope_base, expected_cli_model) in [
        (
            "my/antigravity-preview-05-2026",
            "http://127.0.0.1:19701/r/my",
            "gemini-api://modelcat/models/antigravity-preview-05-2026",
        ),
        (
            "cat/gemini-2.5-pro",
            "http://127.0.0.1:19701/r/cat",
            "gemini-api://modelcat/models/gemini-2.5-pro",
        ),
        (
            "pin/conn_1/gemini-2.5-pro",
            "http://127.0.0.1:19701/r/pin/conn_1",
            "gemini-api://modelcat/models/gemini-2.5-pro",
        ),
        (
            "my/gemini-4-neon-high",
            "http://127.0.0.1:19701/r/my",
            "gemini-4-neon-high",
        ),
    ] {
        let agy = build_launch_plan(
            root.path(),
            "http://127.0.0.1:19701",
            "sk-test",
            Some(model),
            &[],
        )
        .unwrap();
        assert_eq!(agy.base_url, expected_scope_base);
        assert_eq!(
            agy.env.get("GOOGLE_GEMINI_BASE_URL").map(String::as_str),
            Some(expected_scope_base)
        );
        assert!(agy
            .settings_json
            .contains(&format!(r#""model":"{expected_cli_model}""#)));
        assert_eq!(
            agy.argv
                .windows(2)
                .find(|w| w[0] == "--model")
                .map(|w| w[1].as_str()),
            Some(expected_cli_model),
            "agy --model mismatch for {model}: {:?}",
            agy.argv
        );
        assert!(agy
            .shell_command
            .contains(&format!("--model '{expected_cli_model}'")));
        assert!(agy
            .display_command
            .contains(&format!("--model '{expected_cli_model}'")));
    }
}

#[test]
fn build_claude_launch_plan_omits_model_when_none_or_blank_and_rejects_invalid_inputs() {
    let root = TempDirGuard::new("claude-plan-nomodel");
    for model in [None, Some(""), Some("   ")] {
        let plan = build_claude_launch_plan(
            root.path(),
            "https://gateway.example.com/",
            "claude-key",
            model,
            &[],
        )
        .unwrap();
        assert_eq!(plan.base_url, "https://gateway.example.com");
        assert_eq!(plan.env.len(), 3);
        assert!(!plan.env.contains_key("ANTHROPIC_MODEL"));
        assert!(!plan.env.contains_key("ANTHROPIC_API_KEY"));
        assert_eq!(plan.argv, vec!["claude"]);
        assert!(plan
            .shell_command
            .contains("env -u ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN='claude-key'"));
        assert!(plan
            .shell_command
            .contains("ANTHROPIC_BASE_URL='https://gateway.example.com'"));
        assert!(plan
            .shell_command
            .contains("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1'"));
        assert!(plan.shell_command.ends_with(" claude"));
        assert!(plan.display_command.contains("ANTHROPIC_AUTH_TOKEN='••••'"));
        assert!(!plan.display_command.contains("claude-key"));
    }

    let missing = root.path().join("nope");
    let file = root.path().join("not-a-dir.txt");
    fs::write(&file, b"hello").unwrap();
    assert!(build_claude_launch_plan(&missing, "http://127.0.0.1:19701", "k", None, &[]).is_err());
    assert!(build_claude_launch_plan(&file, "http://127.0.0.1:19701", "k", None, &[]).is_err());
    assert!(build_claude_launch_plan(root.path(), "http://127.0.0.1:19701", "  ", None, &[]).is_err());
    assert!(build_claude_launch_plan(root.path(), "ftp://127.0.0.1:19701", "k", None, &[]).is_err());
    assert!(build_claude_launch_plan(root.path(), "http://127.0.0.1:19701", "k\n", None, &[]).is_err());
    assert!(build_claude_launch_plan(root.path(), "http://127.0.0.1:19701", "k", Some("bad\0model"), &[]).is_err());
}

#[cfg(unix)]
#[test]
fn ephemeral_script_executes_claude_plan_and_never_touches_claude_settings() {
    let _home_lock = crate::codex_catalog::HOME_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let root = TempDirGuard::new("claude-exec-e2e");
    let fake_home = root.path().join("home");
    let claude_dir = fake_home.join(".claude");
    let settings_file = claude_dir.join("settings.json");
    let project = root.path().join("claude 'proj'");
    let launchers = root.path().join("launchers");
    let fake_bin = root.path().join("fake-bin");
    let capture = root.path().join("captured.txt");
    fs::create_dir_all(&claude_dir).unwrap();
    fs::create_dir_all(&project).unwrap();
    fs::create_dir_all(&fake_bin).unwrap();

    let sentinel = br#"{"sentinel":true,"model":"original"}"#;
    fs::write(&settings_file, sentinel).unwrap();

    let fake_claude = fake_bin.join("claude");
    let fake_claude_body = format!(
        "#!/bin/sh\n\
             {{\n\
               printf 'PWD=%s\\n' \"$(pwd -P)\"\n\
               printf 'API_KEY=%s\\n' \"${{ANTHROPIC_API_KEY:-UNSET}}\"\n\
               printf 'TOKEN=%s\\n' \"$ANTHROPIC_AUTH_TOKEN\"\n\
               printf 'URL=%s\\n' \"$ANTHROPIC_BASE_URL\"\n\
               printf 'MODEL=%s\\n' \"$ANTHROPIC_MODEL\"\n\
               printf 'HAIKU=%s\\n' \"$ANTHROPIC_DEFAULT_HAIKU_MODEL\"\n\
               printf 'SMALL=%s\\n' \"$ANTHROPIC_SMALL_FAST_MODEL\"\n\
               printf 'NONESS=%s\\n' \"$CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC\"\n\
               printf 'ARGC=%s\\n' \"$#\"\n\
               for arg in \"$@\"; do\n\
                 printf 'ARG=%s\\n' \"$arg\"\n\
               done\n\
             }} > {out}\n",
        out = posix_shell_quote(capture.to_str().unwrap())
    );
    fs::write(&fake_claude, fake_claude_body).unwrap();
    fs::set_permissions(&fake_claude, fs::Permissions::from_mode(0o700)).unwrap();

    let original_home = std::env::var_os("HOME");
    std::env::set_var("HOME", &fake_home);

    let secret = "sk-claude-'quote'-77";
    let run_res = (|| -> Result<(PathBuf, std::process::ExitStatus)> {
        let plan = build_claude_launch_plan(
            &project,
            "http://127.0.0.1:19701/",
            secret,
            Some("connection/cat1/abc"),
            &["--verbose".to_string()],
        )?;
        let script = write_ephemeral_script(&launchers, &plan)?;
        assert!(script.is_absolute(), "ephemeral script path must be canonicalized absolute");
        let mode = fs::metadata(&script)?.permissions().mode() & 0o777;
        assert_eq!(mode, 0o700);
        assert!(
            script
                .file_name()
                .and_then(|s| s.to_str())
                .is_some_and(|n| n.starts_with("claude-") && n.ends_with(".command"))
        );
        let script_text = fs::read_to_string(&script)?;
        assert!(script_text.contains("unset ANTHROPIC_API_KEY\n"));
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
            .env("ANTHROPIC_API_KEY", "stale-shell-key-must-be-unset")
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
    assert!(!script.exists(), "ephemeral claude script must self-delete");
    assert_eq!(
        fs::read(&settings_file).unwrap().as_slice(),
        sentinel,
        "~/.claude/settings.json must remain untouched"
    );

    let captured = fs::read_to_string(&capture).unwrap();
    let canonical_project = fs::canonicalize(&project).unwrap();
    assert!(captured.contains(&format!("PWD={}\n", canonical_project.display())));
    assert!(captured.contains("API_KEY=UNSET\n"));
    assert!(captured.contains(&format!("TOKEN={secret}\n")));
    assert!(captured.contains("URL=http://127.0.0.1:19701\n"));
    assert!(captured.contains("MODEL=connection/cat1/abc\n"));
    assert!(captured.contains("HAIKU=connection/cat1/abc\n"));
    assert!(captured.contains("SMALL=connection/cat1/abc\n"));
    assert!(captured.contains("NONESS=1\n"));
    assert!(captured.contains("ARGC=3\n"));
    assert!(captured.contains("ARG=--model\n"));
    assert!(captured.contains("ARG=connection/cat1/abc\n"));
    assert!(captured.contains("ARG=--verbose\n"));
}

#[test]
fn write_ephemeral_script_canonicalizes_relative_launchers_dir() {
    let root = TempDirGuard::new("agy-relative-dir");
    let project = root.path().join("proj");
    fs::create_dir_all(&project).unwrap();
    let plan = build_launch_plan(
        &project,
        "http://127.0.0.1:19701",
        "sk-rel-test",
        None,
        &[],
    )
    .unwrap();

    let rel_dir = PathBuf::from(".").join("target-rel-launchers-test");
    // Use a non-canonical path with `..` components so we don't mutate process CWD across parallel tests.
    let non_canonical = root.path().join("sub").join("..").join("launchers");
    let _ = rel_dir;
    let script = write_ephemeral_script(&non_canonical, &plan).unwrap();
    assert!(script.is_absolute());
    assert!(!script.to_string_lossy().contains(".."));
    assert!(script.is_file());
}

#[test]
fn terminal_running_pgrep_exit_code_interpretation() {
    assert!(!is_terminal_running_from_pgrep_code(Some(1)));
    assert!(is_terminal_running_from_pgrep_code(Some(0)));
    assert!(is_terminal_running_from_pgrep_code(Some(2)));
    assert!(is_terminal_running_from_pgrep_code(None));
}

#[test]
fn terminal_app_running_uses_open_without_osascript() {
    let script = Path::new("/tmp/codex-warm.command");
    let mut calls: Vec<LaunchCommandSpec> = Vec::new();
    let res = launch_terminal_app_with(
        script,
        || true,
        |spec| {
            calls.push(spec.clone());
            Ok(())
        },
    );
    assert!(res.is_ok());
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].program, "open");
    assert_eq!(calls[0].args, vec!["-a", "Terminal", "/tmp/codex-warm.command"]);
    assert!(!calls[0].detached);
}

#[test]
fn terminal_app_cold_start_uses_single_window_applescript_with_escaping() {
    let script = Path::new(r#"/tmp/目录 with space/a'b "c" \d/codex-cold.command"#);
    let mut calls: Vec<LaunchCommandSpec> = Vec::new();
    let res = launch_terminal_app_with(
        script,
        || false,
        |spec| {
            calls.push(spec.clone());
            Ok(())
        },
    );
    assert!(res.is_ok());
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].program, "osascript");
    assert!(!calls[0].detached);

    // Verify `on run argv` argument passing (no AppleScript source interpolation)
    // and POSIX single-quote escaping of the script path.
    let expected_shell_cmd = format!(
        "exec /bin/sh {}",
        posix_shell_quote(script.to_str().unwrap())
    );
    assert_eq!(calls[0].args.len(), 4);
    assert_eq!(calls[0].args[0], "-e");
    assert_eq!(calls[0].args[2], "--");
    assert_eq!(calls[0].args[3], expected_shell_cmd);
    assert!(calls[0].args[3].contains(r#"a'\''b "c" \d"#));

    let applescript = &calls[0].args[1];
    assert!(applescript
        .contains(r#"if application id "com.apple.Terminal" is running then error number 1"#));
    assert!(applescript.contains(r#"tell application id "com.apple.Terminal""#));
    assert!(applescript.contains("if not (busy of candidateTab) then"));
    assert!(applescript.contains("do script shellCmd in targetTab"));
    assert!(applescript.contains("do script shellCmd\n"));

    // Control characters in script_path must be rejected before building the spec.
    let bad_script = Path::new("/tmp/bad\nscript.command");
    assert!(build_terminal_cold_start_spec(bad_script).is_err());

    // On macOS, verify the generated AppleScript compiles cleanly with `osacompile`
    // without launching Terminal.app, and that `-- <shell_cmd>` round-trips via `on run argv`.
    #[cfg(target_os = "macos")]
    {
        let tmp = TempDirGuard::new("terminal-cold-osacompile");
        let compiled = tmp.path().join("cold-start.scpt");
        let status = Command::new("osacompile")
            .arg("-o")
            .arg(&compiled)
            .arg("-e")
            .arg(applescript)
            .status()
            .expect("run osacompile");
        assert!(
            status.success(),
            "generated Terminal.app cold-start AppleScript failed osacompile"
        );

        let echo = Command::new("osascript")
            .args(["-e", "on run argv\nreturn item 1 of argv\nend run", "--"])
            .arg(&calls[0].args[3])
            .output()
            .expect("run osascript argv echo");
        assert!(echo.status.success());
        assert_eq!(
            String::from_utf8_lossy(&echo.stdout).trim_end_matches('\n'),
            expected_shell_cmd
        );
    }
}

#[test]
fn terminal_app_cold_start_falls_back_to_open_when_osascript_fails() {
    let script = Path::new("/tmp/codex-fallback.command");

    // 1. osascript fails pre-dispatch (e.g. macOS TCC Automation denied -1743)
    //    -> immediately falls back to `open -a Terminal`.
    let mut calls: Vec<LaunchCommandSpec> = Vec::new();
    let res = launch_terminal_app_with(
        script,
        || false,
        |spec| {
            calls.push(spec.clone());
            if spec.program == "osascript" {
                bail!("osascript exited with status 1: Not authorized to send Apple events to Terminal (-1743)")
            } else {
                Ok(())
            }
        },
    );
    assert!(res.is_ok());
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].program, "osascript");
    assert_eq!(calls[1].program, "open");
    assert_eq!(
        calls[1].args,
        vec!["-a", "Terminal", "/tmp/codex-fallback.command"]
    );

    // 2. AppleEvent reply timeout (-1712) does NOT double-launch via `open`.
    let mut timeout_calls: Vec<LaunchCommandSpec> = Vec::new();
    let res_timeout = launch_terminal_app_with(
        script,
        || false,
        |spec| {
            timeout_calls.push(spec.clone());
            bail!("osascript exited with status 1: Terminal got an error: AppleEvent timed out. (-1712)")
        },
    );
    assert!(res_timeout.is_err());
    assert_eq!(timeout_calls.len(), 1);
    assert_eq!(timeout_calls[0].program, "osascript");

    // 3. If both osascript and fallback `open` fail, propagate the fallback error.
    let res_both_fail = launch_terminal_app_with(
        script,
        || false,
        |spec| bail!("{} failed", spec.program),
    );
    assert!(res_both_fail.is_err());
    assert!(res_both_fail.unwrap_err().to_string().contains("open failed"));
}

#[test]
fn skip_permissions_defaults_off_and_emits_exact_per_tool_flag_without_duplication() {
    let dir = TempDirGuard::new("skip-perms");

    // Deserialization defaults `skip_permissions` to false.
    let req: AgyLaunchRequest = serde_json::from_str(&format!(
        r#"{{"project_dir":"{}"}}"#,
        dir.path().display()
    ))
    .unwrap();
    assert!(!req.skip_permissions);

    // 1) Antigravity: default OFF omits flag; ON adds `--dangerously-skip-permissions`; no duplicate.
    let agy_off = build_launch_plan_with_options(
        dir.path(),
        "http://127.0.0.1:19701",
        "sk-secret",
        Some("gemini-2.5-pro"),
        &[],
        true,
        false,
    )
    .unwrap();
    assert!(!agy_off.argv.iter().any(|a| a == AGY_SKIP_PERMISSIONS_ARG));
    assert!(!agy_off.shell_command.contains(AGY_SKIP_PERMISSIONS_ARG));
    assert!(!agy_off.display_command.contains(AGY_SKIP_PERMISSIONS_ARG));

    let agy_on = build_launch_plan_with_options(
        dir.path(),
        "http://127.0.0.1:19701",
        "sk-secret",
        Some("gemini-2.5-pro"),
        &[],
        true,
        true,
    )
    .unwrap();
    assert_eq!(
        agy_on.argv.iter().filter(|a| a.as_str() == AGY_SKIP_PERMISSIONS_ARG).count(),
        1
    );
    assert!(agy_on.shell_command.contains(AGY_SKIP_PERMISSIONS_ARG));
    assert!(agy_on.display_command.contains(AGY_SKIP_PERMISSIONS_ARG));

    let agy_dedup = build_launch_plan_with_options(
        dir.path(),
        "http://127.0.0.1:19701",
        "sk-secret",
        None,
        &[AGY_SKIP_PERMISSIONS_ARG.to_string(), "--debug".to_string()],
        true,
        true,
    )
    .unwrap();
    assert_eq!(
        agy_dedup.argv.iter().filter(|a| a.as_str() == AGY_SKIP_PERMISSIONS_ARG).count(),
        1
    );

    // 2) Codex: default OFF omits flag; ON adds `--dangerously-bypass-approvals-and-sandbox`; no duplicate.
    let codex_off = build_codex_launch_plan_with_options(
        dir.path(),
        "http://127.0.0.1:19701",
        "sk-secret",
        Some("gpt-5.4"),
        &[],
        true,
        false,
        false,
    )
    .unwrap();
    assert!(!codex_off.argv.iter().any(|a| a == CODEX_SKIP_PERMISSIONS_ARG));
    assert!(!codex_off.shell_command.contains(CODEX_SKIP_PERMISSIONS_ARG));
    assert!(!codex_off.display_command.contains(CODEX_SKIP_PERMISSIONS_ARG));

    let codex_on = build_codex_launch_plan_with_options(
        dir.path(),
        "http://127.0.0.1:19701",
        "sk-secret",
        Some("gpt-5.4"),
        &[],
        true,
        true,
        false,
    )
    .unwrap();
    assert_eq!(
        codex_on.argv.iter().filter(|a| a.as_str() == CODEX_SKIP_PERMISSIONS_ARG).count(),
        1
    );
    assert!(codex_on.shell_command.contains(CODEX_SKIP_PERMISSIONS_ARG));
    assert!(codex_on.display_command.contains(CODEX_SKIP_PERMISSIONS_ARG));

    let codex_dedup = build_codex_launch_plan_with_options(
        dir.path(),
        "http://127.0.0.1:19701",
        "sk-secret",
        Some("gpt-5.4"),
        &[CODEX_SKIP_PERMISSIONS_ARG.to_string()],
        true,
        true,
        false,
    )
    .unwrap();
    assert_eq!(
        codex_dedup.argv.iter().filter(|a| a.as_str() == CODEX_SKIP_PERMISSIONS_ARG).count(),
        1
    );

    // 3) Claude Code: default OFF omits flag; ON adds `--dangerously-skip-permissions`; no duplicate.
    let claude_off = build_claude_launch_plan_with_options(
        dir.path(),
        "http://127.0.0.1:19701",
        "sk-secret",
        Some("claude-sonnet-4-5"),
        &[],
        true,
        false,
        false,
    )
    .unwrap();
    assert!(!claude_off.argv.iter().any(|a| a == CLAUDE_SKIP_PERMISSIONS_ARG));
    assert!(!claude_off.shell_command.contains(CLAUDE_SKIP_PERMISSIONS_ARG));
    assert!(!claude_off.display_command.contains(CLAUDE_SKIP_PERMISSIONS_ARG));

    let claude_on = build_claude_launch_plan_with_options(
        dir.path(),
        "http://127.0.0.1:19701",
        "sk-secret",
        Some("claude-sonnet-4-5"),
        &[],
        true,
        false,
        true,
    )
    .unwrap();
    assert_eq!(
        claude_on.argv.iter().filter(|a| a.as_str() == CLAUDE_SKIP_PERMISSIONS_ARG).count(),
        1
    );
    assert!(claude_on.shell_command.contains(CLAUDE_SKIP_PERMISSIONS_ARG));
    assert!(claude_on.display_command.contains(CLAUDE_SKIP_PERMISSIONS_ARG));

    let claude_dedup = build_claude_launch_plan_with_options(
        dir.path(),
        "http://127.0.0.1:19701",
        "sk-secret",
        None,
        &[CLAUDE_SKIP_PERMISSIONS_ARG.to_string()],
        true,
        false,
        true,
    )
    .unwrap();
    assert_eq!(
        claude_dedup.argv.iter().filter(|a| a.as_str() == CLAUDE_SKIP_PERMISSIONS_ARG).count(),
        1
    );
}

#[cfg(unix)]
#[test]
fn herdr_warm_launch_executes_space_new_json_and_focuses_via_open() {
    let root = TempDirGuard::new("herdr-warm-exec");
    let apps = root.path().join("Applications");
    let herdr_app = apps.join("Herdr.app");
    let bins = root.path().join("bin");
    let launchers = root.path().join("launchers");
    let project = root.path().join("my \"herdr\" 项目");
    fs::create_dir_all(&herdr_app).unwrap();
    fs::create_dir_all(&bins).unwrap();
    fs::create_dir_all(&project).unwrap();

    let log_file = root.path().join("calls.log");
    let payload_file = root.path().join("payload.json");

    let fake_herdr = bins.join("herdr-app");
    let fake_herdr_body = format!(
        "#!/bin/sh\n\
         printf 'HERDR:%s|%s\\n' \"$1\" \"$2\" >> {log}\n\
         printf '%s' \"$3\" > {payload}\n\
         exit 0\n",
        log = posix_shell_quote(log_file.to_str().unwrap()),
        payload = posix_shell_quote(payload_file.to_str().unwrap()),
    );
    fs::write(&fake_herdr, fake_herdr_body).unwrap();
    fs::set_permissions(&fake_herdr, fs::Permissions::from_mode(0o700)).unwrap();

    let fake_open = root.path().join("fake-open");
    let fake_open_body = format!(
        "#!/bin/sh\n\
         printf 'OPEN:%s|%s\\n' \"$1\" \"$2\" >> {log}\n\
         exit 0\n",
        log = posix_shell_quote(log_file.to_str().unwrap()),
    );
    fs::write(&fake_open, fake_open_body).unwrap();
    fs::set_permissions(&fake_open, fs::Permissions::from_mode(0o700)).unwrap();

    let plan = build_codex_launch_plan(
        &project,
        "http://127.0.0.1:19701",
        "sk-herdr-warm",
        Some("gpt-5.4"),
        &[],
    )
    .unwrap();
    let script = write_ephemeral_script(&launchers, &plan).unwrap();

    launch_herdr_with(
        &plan.project_dir,
        &script,
        &[apps.as_path()],
        &[bins.as_path()],
        fake_open.to_str().unwrap(),
        |spec| execute_launch_spec_with_timeout(spec, Duration::from_secs(2)),
        Duration::ZERO,
        5,
    )
    .unwrap();

    assert!(
        script.exists(),
        "ephemeral script must stay intact on successful launch so Herdr can execute it"
    );

    let log_lines: Vec<String> = fs::read_to_string(&log_file)
        .unwrap()
        .lines()
        .map(String::from)
        .collect();
    assert_eq!(
        log_lines,
        vec![
            "HERDR:do|space.new".to_string(),
            format!("OPEN:-a|{}", herdr_app.display()),
        ]
    );

    let payload: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&payload_file).unwrap()).unwrap();
    assert_eq!(
        payload,
        serde_json::json!({
            "name": "Codex（my \"herdr\" 项目）",
            "folder": plan.project_dir,
            "argv": ["/bin/sh", script.to_str().unwrap()],
            "focus": true,
        })
    );
}

#[cfg(unix)]
#[test]
fn herdr_cold_launch_opens_app_polls_until_ready_and_focuses() {
    let root = TempDirGuard::new("herdr-cold-exec");
    let user_apps = root.path().join("home/Applications");
    let herdr_app = user_apps.join("Herdr.app");
    let bundle_bin = herdr_app.join("Contents/MacOS/Herdr");
    let empty_bins = root.path().join("empty-bin");
    let launchers = root.path().join("launchers");
    let project = root.path().join("herdr-cold-proj");
    fs::create_dir_all(bundle_bin.parent().unwrap()).unwrap();
    fs::create_dir_all(&empty_bins).unwrap();
    fs::create_dir_all(&project).unwrap();

    let log_file = root.path().join("calls.log");
    let opened_marker = root.path().join("opened.marker");
    let count_file = root.path().join("poll.count");
    let payload_file = root.path().join("payload.json");

    // Put fake CLI binary at `<~/Applications/Herdr.app>/Contents/MacOS/Herdr` with empty bin_dirs
    // to verify dynamic fallback resolution AND cold-boot polling together.
    let fake_herdr_body = format!(
        "#!/bin/sh\n\
         printf 'HERDR:%s|%s\\n' \"$1\" \"$2\" >> {log}\n\
         if [ ! -f {marker} ]; then\n\
           echo 'no Herdr window available' >&2\n\
           exit 1\n\
         fi\n\
         count=0\n\
         if [ -f {count} ]; then count=$(cat {count}); fi\n\
         count=$((count + 1))\n\
         printf '%s' \"$count\" > {count}\n\
         if [ \"$count\" -lt 2 ]; then\n\
           echo 'socket not ready yet' >&2\n\
           exit 1\n\
         fi\n\
         printf '%s' \"$3\" > {payload}\n\
         exit 0\n",
        log = posix_shell_quote(log_file.to_str().unwrap()),
        marker = posix_shell_quote(opened_marker.to_str().unwrap()),
        count = posix_shell_quote(count_file.to_str().unwrap()),
        payload = posix_shell_quote(payload_file.to_str().unwrap()),
    );
    fs::write(&bundle_bin, fake_herdr_body).unwrap();
    fs::set_permissions(&bundle_bin, fs::Permissions::from_mode(0o700)).unwrap();

    let fake_open = root.path().join("fake-open");
    let fake_open_body = format!(
        "#!/bin/sh\n\
         printf 'OPEN:%s|%s\\n' \"$1\" \"$2\" >> {log}\n\
         touch {marker}\n\
         exit 0\n",
        log = posix_shell_quote(log_file.to_str().unwrap()),
        marker = posix_shell_quote(opened_marker.to_str().unwrap()),
    );
    fs::write(&fake_open, fake_open_body).unwrap();
    fs::set_permissions(&fake_open, fs::Permissions::from_mode(0o700)).unwrap();

    let plan = build_launch_plan(
        &project,
        "http://127.0.0.1:19701",
        "sk-herdr-cold",
        None,
        &[],
    )
    .unwrap();
    let script = write_ephemeral_script(&launchers, &plan).unwrap();

    launch_herdr_with(
        &plan.project_dir,
        &script,
        &[user_apps.as_path()],
        &[empty_bins.as_path()],
        fake_open.to_str().unwrap(),
        |spec| execute_launch_spec_with_timeout(spec, Duration::from_secs(2)),
        Duration::from_millis(10),
        10,
    )
    .unwrap();

    assert!(script.exists());
    let log_lines: Vec<String> = fs::read_to_string(&log_file)
        .unwrap()
        .lines()
        .map(String::from)
        .collect();
    assert_eq!(
        log_lines,
        vec![
            "HERDR:do|space.new".to_string(),
            format!("OPEN:-a|{}", herdr_app.display()),
            "HERDR:do|space.new".to_string(),
            "HERDR:do|space.new".to_string(),
            format!("OPEN:-a|{}", herdr_app.display()),
        ]
    );

    let payload: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&payload_file).unwrap()).unwrap();
    assert_eq!(
        payload,
        serde_json::json!({
            "name": "Antigravity（herdr-cold-proj）",
            "folder": plan.project_dir,
            "argv": ["/bin/sh", script.to_str().unwrap()],
            "focus": true,
        })
    );
}

#[cfg(unix)]
#[test]
fn herdr_launch_failures_cleanup_ephemeral_script_and_surface_clear_errors() {
    let root = TempDirGuard::new("herdr-fail-exec");
    let empty_apps = root.path().join("empty-apps");
    let bins = root.path().join("bin");
    let launchers = root.path().join("launchers");
    let project = root.path().join("herdr-fail-proj");
    fs::create_dir_all(&empty_apps).unwrap();
    fs::create_dir_all(&bins).unwrap();
    fs::create_dir_all(&project).unwrap();

    let fake_open = root.path().join("fake-open");
    let open_log = root.path().join("open.log");
    fs::write(
        &fake_open,
        format!(
            "#!/bin/sh\nprintf 'OPEN:%s|%s\\n' \"$1\" \"$2\" >> {}\nexit 0\n",
            posix_shell_quote(open_log.to_str().unwrap())
        ),
    )
    .unwrap();
    fs::set_permissions(&fake_open, fs::Permissions::from_mode(0o700)).unwrap();

    let plan = build_claude_launch_plan(
        &project,
        "http://127.0.0.1:19701",
        "sk-herdr-fail",
        None,
        &[],
    )
    .unwrap();

    // 1. Always-unavailable Herdr exhausts retries, cleans up ephemeral script,
    //    falls back to `open -a Herdr` when no `.app` bundle exists, and returns Chinese error.
    let fake_herdr = bins.join("herdr-app");
    fs::write(&fake_herdr, "#!/bin/sh\necho 'no Herdr window' >&2\nexit 1\n").unwrap();
    fs::set_permissions(&fake_herdr, fs::Permissions::from_mode(0o700)).unwrap();

    let script_retry_fail = write_ephemeral_script(&launchers, &plan).unwrap();
    let err = launch_herdr_with(
        &plan.project_dir,
        &script_retry_fail,
        &[empty_apps.as_path()],
        &[bins.as_path()],
        fake_open.to_str().unwrap(),
        |spec| execute_launch_spec_with_timeout(spec, Duration::from_secs(1)),
        Duration::ZERO,
        3,
    )
    .unwrap_err();
    assert!(
        !script_retry_fail.exists(),
        "ephemeral script must be deleted when Herdr never becomes ready"
    );
    assert!(err.to_string().contains("Herdr 启动超时或未就绪"));
    assert!(err.to_string().contains("no Herdr window"));
    assert_eq!(fs::read_to_string(&open_log).unwrap().trim(), "OPEN:-a|Herdr");

    // 2. Uninitialized `herdr-core` setup error surfaces the exact actionable Chinese error
    //    and cleans up the ephemeral script immediately without spawning `open`.
    let _ = fs::remove_file(&open_log);
    fs::write(
        &fake_herdr,
        "#!/bin/sh\necho 'herdr-core is not installed; complete setup first' >&2\nexit 1\n",
    )
    .unwrap();
    fs::set_permissions(&fake_herdr, fs::Permissions::from_mode(0o700)).unwrap();

    let script_setup_fail = write_ephemeral_script(&launchers, &plan).unwrap();
    let setup_err = launch_herdr_with(
        &plan.project_dir,
        &script_setup_fail,
        &[empty_apps.as_path()],
        &[bins.as_path()],
        fake_open.to_str().unwrap(),
        |spec| execute_launch_spec_with_timeout(spec, Duration::from_secs(1)),
        Duration::ZERO,
        3,
    )
    .unwrap_err();
    assert!(
        !script_setup_fail.exists(),
        "ephemeral script must be deleted when Herdr setup is incomplete"
    );
    assert_eq!(setup_err.to_string(), HERDR_SETUP_INCOMPLETE_ERROR);
    assert!(
        !open_log.exists(),
        "setup-incomplete error on warm check should short-circuit without calling open"
    );

    // 3. Uninitialized `herdr-core` setup error appearing during cold-boot polling
    //    short-circuits immediately, surfaces the exact Chinese error, and cleans up script.
    let cold_marker = root.path().join("cold-setup.marker");
    fs::write(
        &fake_open,
        format!(
            "#!/bin/sh\ntouch {}\nexit 0\n",
            posix_shell_quote(cold_marker.to_str().unwrap())
        ),
    )
    .unwrap();
    fs::set_permissions(&fake_open, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(
        &fake_herdr,
        format!(
            "#!/bin/sh\n\
             if [ ! -f {} ]; then\n\
               echo 'no Herdr window' >&2\n\
               exit 1\n\
             fi\n\
             echo 'herdr-core missing' >&2\n\
             exit 1\n",
            posix_shell_quote(cold_marker.to_str().unwrap())
        ),
    )
    .unwrap();
    fs::set_permissions(&fake_herdr, fs::Permissions::from_mode(0o700)).unwrap();

    let script_cold_setup = write_ephemeral_script(&launchers, &plan).unwrap();
    let cold_setup_err = launch_herdr_with(
        &plan.project_dir,
        &script_cold_setup,
        &[empty_apps.as_path()],
        &[bins.as_path()],
        fake_open.to_str().unwrap(),
        |spec| execute_launch_spec_with_timeout(spec, Duration::from_secs(1)),
        Duration::ZERO,
        5,
    )
    .unwrap_err();
    assert!(!script_cold_setup.exists());
    assert_eq!(cold_setup_err.to_string(), HERDR_SETUP_INCOMPLETE_ERROR);

    // 4. Hanging `herdr-app` is terminated cleanly by bounded timeout and cleans up script.
    fs::write(&fake_open, "#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(&fake_open, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(&fake_herdr, "#!/bin/sh\nsleep 5\n").unwrap();
    fs::set_permissions(&fake_herdr, fs::Permissions::from_mode(0o700)).unwrap();

    let script_timeout = write_ephemeral_script(&launchers, &plan).unwrap();
    let timeout_err = launch_herdr_with(
        &plan.project_dir,
        &script_timeout,
        &[empty_apps.as_path()],
        &[bins.as_path()],
        fake_open.to_str().unwrap(),
        |spec| execute_launch_spec_with_timeout(spec, Duration::from_millis(80)),
        Duration::ZERO,
        1,
    )
    .unwrap_err();
    assert!(
        !script_timeout.exists(),
        "ephemeral script must be deleted when herdr-app times out"
    );
    assert!(timeout_err.to_string().contains("timed out"));
}
