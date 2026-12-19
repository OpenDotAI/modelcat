use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime};

use anyhow::{anyhow, bail, Context, Result};
use reqwest::Url;
use uuid::Uuid;

#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

use super::{
    AgyLaunchPlan, TerminalApp, AGY_SKIP_PERMISSIONS_ARG, CLAUDE_SKIP_PERMISSIONS_ARG,
    CODEX_NO_DAEMON_ARG, CODEX_SKIP_PERMISSIONS_ARG,
};

pub(super) const STALE_EPHEMERAL_SCRIPT_MAX_AGE: Duration = Duration::from_secs(60 * 60);
pub(super) const CMUX_BOOT_POLL_INTERVAL: Duration = Duration::from_millis(250);
pub(super) const CMUX_BOOT_POLL_ATTEMPTS: usize = 20;
pub(super) const HERDR_BOOT_POLL_INTERVAL: Duration = Duration::from_millis(250);
pub(super) const HERDR_BOOT_POLL_ATTEMPTS: usize = 20;
pub(super) const HERDR_CLI_TIMEOUT: Duration = Duration::from_secs(3);
pub(super) const HERDR_OPEN_TIMEOUT: Duration = Duration::from_secs(5);
pub(super) const HERDR_SETUP_INCOMPLETE_ERROR: &str =
    "Herdr 尚未完成首次初始化，请先打开 Herdr 完成内置组件配置后再试";
const LAUNCH_CMD_POLL_INTERVAL: Duration = Duration::from_millis(10);
const LAUNCH_CMD_MAX_OUTPUT_BYTES: u64 = 64 * 1024;
pub(super) const TERMINAL_COLD_START_APPLESCRIPT: &str = r#"on run argv
    if application id "com.apple.Terminal" is running then error number 1
    set shellCmd to item 1 of argv
    tell application id "com.apple.Terminal"
        activate
        set targetTab to missing value
        repeat 20 times
            set winCount to count of windows
            if winCount > 1 then exit repeat
            if winCount = 1 then
                try
                    set tabCount to count of tabs of front window
                    if tabCount > 1 then exit repeat
                    if tabCount = 1 then
                        set candidateTab to tab 1 of front window
                        if not (busy of candidateTab) then
                            set targetTab to candidateTab
                            exit repeat
                        end if
                    end if
                end try
            end if
            delay 0.05
        end repeat
        if targetTab is not missing value then
            do script shellCmd in targetTab
        else
            do script shellCmd
        end if
    end tell
end run"#;

/// Best-effort sweep of leftover `*.command` files in `launchers_dir` older than `max_age`.
pub(super) fn sweep_stale_ephemeral_scripts(launchers_dir: &Path, max_age: Duration) {
    let Ok(entries) = fs::read_dir(launchers_dir) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("command") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let Ok(modified) = meta.modified() else {
            continue;
        };
        if now
            .duration_since(modified)
            .is_ok_and(|age| age >= max_age)
        {
            let _ = fs::remove_file(&path);
        }
    }
}

/// Write a `0700` self-deleting POSIX shell script under `launchers_dir` that
/// `cd`s into `plan.project_dir`, exports every entry in `plan.env`, schedules
/// a delayed background cleanup (`(sleep 3 && rm -f -- "$0") >/dev/null 2>&1 &`)
/// to avoid racing macOS LaunchServices / Finder handoff, and `exec`s `plan.argv`.
pub fn write_ephemeral_script(launchers_dir: &Path, plan: &AgyLaunchPlan) -> Result<PathBuf> {
    validate_no_control_chars("project_dir", &plan.project_dir)?;
    if plan.project_dir.is_empty() {
        bail!("启动配置缺少项目目录");
    }

    if !plan.base_url.is_empty() {
        validate_no_control_chars("base_url", &plan.base_url)?;
        let _ = normalize_base_url(&plan.base_url)?;
    }

    for (key, value) in &plan.env {
        validate_env_name(key)?;
        validate_no_control_chars(key, value)?;
        if value.trim().is_empty() {
            bail!("启动配置中的环境变量 {key} 不能为空");
        }
        if key == "GOOGLE_GEMINI_BASE_URL" || key == "ANTHROPIC_BASE_URL" {
            let _ = normalize_base_url(value)?;
        }
    }

    if plan.argv.is_empty() {
        bail!("启动配置缺少执行命令");
    }
    for (idx, arg) in plan.argv.iter().enumerate() {
        validate_no_control_chars(&format!("argv[{idx}]"), arg)?;
    }

    fs::create_dir_all(launchers_dir).with_context(|| {
        format!(
            "无法创建启动器目录：{}",
            launchers_dir.display()
        )
    })?;
    let launchers_dir = fs::canonicalize(launchers_dir).with_context(|| {
        format!(
            "无法解析启动器目录：{}",
            launchers_dir.display()
        )
    })?;
    #[cfg(unix)]
    {
        let _ = fs::set_permissions(&launchers_dir, fs::Permissions::from_mode(0o700));
    }

    sweep_stale_ephemeral_scripts(&launchers_dir, STALE_EPHEMERAL_SCRIPT_MAX_AGE);

    let prefix = plan
        .argv
        .first()
        .map(String::as_str)
        .filter(|s| {
            !s.is_empty()
                && s.len() <= 32
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        })
        .unwrap_or("launcher");
    let script_path = launchers_dir.join(format!("{prefix}-{}.command", Uuid::new_v4()));

    let mut script_body = format!(
        "#!/bin/sh\n\
         trap 'rm -f -- \"$0\"' EXIT\n\
         set -e\n\
         cd {project_dir}\n",
        project_dir = posix_shell_quote(&plan.project_dir),
    );
    if plan.argv.first().map(String::as_str) == Some("claude") {
        script_body.push_str("unset ANTHROPIC_API_KEY\n");
    }
    for (key, value) in &plan.env {
        script_body.push_str(&format!("export {key}={}\n", posix_shell_quote(value)));
    }
    let exec_line = format_exec_argv(&plan.argv);
    script_body.push_str(&format!(
        "(sleep 3 && rm -f -- \"$0\") >/dev/null 2>&1 &\n\
         exec {exec_line}\n"
    ));

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        opts.mode(0o700);
    }

    let mut file = opts.open(&script_path).with_context(|| {
        format!(
            "无法创建启动脚本：{}",
            script_path.display()
        )
    })?;

    if let Err(err) = file.write_all(script_body.as_bytes()) {
        drop(file);
        let _ = fs::remove_file(&script_path);
        return Err(err).context("无法写入启动脚本");
    }
    if let Err(err) = file.sync_all() {
        drop(file);
        let _ = fs::remove_file(&script_path);
        return Err(err).context("无法保存启动脚本");
    }
    drop(file);

    #[cfg(unix)]
    {
        if let Err(err) = fs::set_permissions(&script_path, fs::Permissions::from_mode(0o700)) {
            let _ = fs::remove_file(&script_path);
            return Err(err).context("无法设置启动脚本权限");
        }
    }

    Ok(script_path)
}

/// Spawn the selected macOS terminal executing an ephemeral, self-deleting AGY script.
pub fn launch_in_terminal(
    terminal: TerminalApp,
    plan: &AgyLaunchPlan,
    launchers_dir: &Path,
) -> Result<()> {
    let script_path = write_ephemeral_script(launchers_dir, plan)?;
    let app_dirs = default_app_dirs();
    let app_refs: Vec<&Path> = app_dirs.iter().map(PathBuf::as_path).collect();
    let mut bin_dirs = default_bin_dirs();
    for owned in terminal.bundle_bin_dirs() {
        let p = PathBuf::from(owned);
        if !bin_dirs.contains(&p) {
            bin_dirs.push(p);
        }
    }
    let bin_refs: Vec<&Path> = bin_dirs.iter().map(PathBuf::as_path).collect();

    let result = match terminal {
        TerminalApp::Cmux => launch_cmux(&plan.project_dir, &script_path, &bin_refs),
        TerminalApp::Herdr => launch_herdr(&plan.project_dir, &script_path, &app_refs, &bin_refs),
        TerminalApp::Terminal => launch_terminal_app(&script_path),
        other => {
            let spec = build_terminal_launch_spec(other, &plan.project_dir, &script_path, &bin_refs)?;
            execute_launch_spec(&spec)
        }
    };

    if result.is_err() {
        let _ = fs::remove_file(&script_path);
    }
    result
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct LaunchCommandSpec {
    pub(super) program: String,
    pub(super) args: Vec<String>,
    pub(super) detached: bool,
}

pub(super) fn launch_cmux(project_dir: &str, script_path: &Path, bin_dirs: &[&Path]) -> Result<()> {
    launch_cmux_with(
        project_dir,
        script_path,
        bin_dirs,
        execute_launch_spec,
        CMUX_BOOT_POLL_INTERVAL,
        CMUX_BOOT_POLL_ATTEMPTS,
    )
}

pub(super) fn launch_cmux_with<F>(
    project_dir: &str,
    script_path: &Path,
    bin_dirs: &[&Path],
    mut exec: F,
    poll_interval: Duration,
    max_attempts: usize,
) -> Result<()>
where
    F: FnMut(&LaunchCommandSpec) -> Result<()>,
{
    if let Some(cmux_bin) = find_cli_binary(TerminalApp::Cmux, bin_dirs) {
        let primary = build_cmux_cli_spec(&cmux_bin, project_dir, script_path)?;
        if exec(&primary).is_ok() {
            return Ok(());
        }
        // cmux.app may be closed (no live CLI socket yet). Launch cmux.app cleanly
        // via pure `open -a cmux` (without passing the .command file to LaunchServices)
        // and poll until its CLI socket comes up.
        let boot = build_open_app_only_spec("cmux");
        if exec(&boot).is_ok() {
            for _ in 0..max_attempts {
                if !poll_interval.is_zero() {
                    std::thread::sleep(poll_interval);
                }
                if exec(&primary).is_ok() {
                    return Ok(());
                }
            }
        }
    }
    let fallback = build_open_app_spec("cmux", script_path)?;
    exec(&fallback)
}

pub(super) fn is_herdr_setup_incomplete_error(err_msg: &str) -> bool {
    let lower = err_msg.to_ascii_lowercase();
    lower.contains("herdr-core")
        || lower.contains("herdr_core")
        || lower.contains("complete setup")
        || lower.contains("initial setup")
        || lower.contains("setup required")
        || lower.contains("setup not complete")
        || lower.contains("onboarding")
}

pub(super) fn find_herdr_cli_binary(app_dirs: &[&Path], bin_dirs: &[&Path]) -> Option<PathBuf> {
    if let Some(bin) = find_cli_binary(TerminalApp::Herdr, bin_dirs) {
        return Some(bin);
    }
    let bundle = find_app_bundle(TerminalApp::Herdr, app_dirs)?;
    for rel in ["Contents/MacOS/Herdr", "Contents/MacOS/herdr"] {
        let candidate = bundle.join(rel);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

pub(super) fn resolve_herdr_open_target(app_dirs: &[&Path], cli_bin: &Path) -> String {
    if let Some(bundle) = find_app_bundle(TerminalApp::Herdr, app_dirs) {
        if let Some(s) = bundle.to_str() {
            return s.to_string();
        }
    }
    let resolved = fs::canonicalize(cli_bin).unwrap_or_else(|_| cli_bin.to_path_buf());
    for ancestor in resolved.ancestors() {
        if let Some(name) = ancestor.file_name().and_then(|n| n.to_str()) {
            if TerminalApp::Herdr
                .app_bundle_names()
                .iter()
                .any(|bundle| bundle.eq_ignore_ascii_case(name))
                && ancestor.is_dir()
            {
                if let Some(s) = ancestor.to_str() {
                    return s.to_string();
                }
            }
        }
    }
    "Herdr".to_string()
}

pub(super) fn build_herdr_cli_spec(
    herdr_bin: &Path,
    project_dir: &str,
    script_path: &Path,
) -> Result<LaunchCommandSpec> {
    validate_no_control_chars("project_dir", project_dir)?;
    let script_str = path_to_utf8(script_path)?;
    validate_no_control_chars("script_path", script_str)?;
    let space_name = cmux_workspace_name(project_dir, script_path);
    let payload = serde_json::json!({
        "name": space_name,
        "folder": project_dir,
        "argv": ["/bin/sh", script_str],
        "focus": true,
    });
    Ok(LaunchCommandSpec {
        program: path_to_utf8(herdr_bin)?.to_string(),
        args: vec![
            "do".to_string(),
            "space.new".to_string(),
            payload.to_string(),
        ],
        detached: false,
    })
}

pub(super) fn build_open_app_only_spec_with_program(
    open_program: &str,
    app_target: &str,
) -> LaunchCommandSpec {
    LaunchCommandSpec {
        program: open_program.to_string(),
        args: vec!["-a".to_string(), app_target.to_string()],
        detached: false,
    }
}

pub(super) fn launch_herdr(
    project_dir: &str,
    script_path: &Path,
    app_dirs: &[&Path],
    bin_dirs: &[&Path],
) -> Result<()> {
    launch_herdr_with(
        project_dir,
        script_path,
        app_dirs,
        bin_dirs,
        "/usr/bin/open",
        |spec| {
            let timeout = if spec.program == "/usr/bin/open" {
                HERDR_OPEN_TIMEOUT
            } else {
                HERDR_CLI_TIMEOUT
            };
            execute_launch_spec_with_timeout(spec, timeout)
        },
        HERDR_BOOT_POLL_INTERVAL,
        HERDR_BOOT_POLL_ATTEMPTS,
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn launch_herdr_with<F>(
    project_dir: &str,
    script_path: &Path,
    app_dirs: &[&Path],
    bin_dirs: &[&Path],
    open_program: &str,
    mut exec: F,
    poll_interval: Duration,
    max_attempts: usize,
) -> Result<()>
where
    F: FnMut(&LaunchCommandSpec) -> Result<()>,
{
    let result = (|| -> Result<()> {
        let Some(herdr_bin) = find_herdr_cli_binary(app_dirs, bin_dirs) else {
            bail!("未检测到 Herdr（请确认已安装 Herdr.app 或 herdr-app 命令）");
        };
        let open_target = resolve_herdr_open_target(app_dirs, &herdr_bin);
        let primary = build_herdr_cli_spec(&herdr_bin, project_dir, script_path)?;
        let open_spec = build_open_app_only_spec_with_program(open_program, &open_target);

        // Step 1: Attempt IPC call directly when Herdr is already running.
        match exec(&primary) {
            Ok(()) => {
                // Step 4: Bring Herdr to front cleanly via LaunchServices.
                let _ = exec(&open_spec);
                return Ok(());
            }
            Err(err) => {
                if is_herdr_setup_incomplete_error(&err.to_string()) {
                    bail!("{HERDR_SETUP_INCOMPLETE_ERROR}");
                }
            }
        }

        // Step 2: Herdr is not running yet (or has no active window/socket).
        // Launch via LaunchServices (`open -a`) — never spawn `Contents/MacOS/Herdr`
        // as a GUI child process — then poll `do space.new` until ready.
        exec(&open_spec).map_err(|err| anyhow!("无法启动 Herdr：{err}"))?;

        let boot_deadline = if !poll_interval.is_zero() && max_attempts > 0 {
            Some(
                Instant::now()
                    + poll_interval
                        .saturating_mul(max_attempts as u32)
                        .saturating_add(Duration::from_secs(1)),
            )
        } else {
            None
        };

        let mut last_err: Option<anyhow::Error> = None;
        for _ in 0..max_attempts {
            if !poll_interval.is_zero() {
                std::thread::sleep(poll_interval);
            }
            match exec(&primary) {
                Ok(()) => {
                    // Step 4: Bring Herdr to front cleanly via LaunchServices.
                    let _ = exec(&open_spec);
                    return Ok(());
                }
                Err(err) => {
                    if is_herdr_setup_incomplete_error(&err.to_string()) {
                        bail!("{HERDR_SETUP_INCOMPLETE_ERROR}");
                    }
                    last_err = Some(err);
                    if boot_deadline.is_some_and(|d| Instant::now() >= d) {
                        break;
                    }
                }
            }
        }

        match last_err {
            Some(err) => bail!("Herdr 启动超时或未就绪，请先打开 Herdr 后重试（{err}）"),
            None => bail!("Herdr 启动超时或未就绪，请先打开 Herdr 后重试"),
        }
    })();

    if result.is_err() {
        let _ = fs::remove_file(script_path);
    }
    result
}

pub(super) fn is_terminal_running_from_pgrep_code(code: Option<i32>) -> bool {
    // `pgrep` exits with 1 iff it succeeded and found no matching process.
    // Exit code 0 (process found), >= 2 (error), or None (signal) conservatively
    // assumes Terminal.app is running so we use `open -a Terminal` and never
    // send commands into an existing user window.
    code != Some(1)
}

pub(super) fn is_terminal_app_running() -> bool {
    match Command::new("pgrep")
        .args(["-q", "-x", "Terminal"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
    {
        Ok(status) => is_terminal_running_from_pgrep_code(status.code()),
        Err(_) => true,
    }
}

pub(super) fn build_terminal_cold_start_spec(script_path: &Path) -> Result<LaunchCommandSpec> {
    let script_str = path_to_utf8(script_path)?;
    validate_no_control_chars("script_path", script_str)?;
    let shell_cmd = format!("exec /bin/sh {}", posix_shell_quote(script_str));
    Ok(LaunchCommandSpec {
        program: "osascript".to_string(),
        args: vec![
            "-e".to_string(),
            TERMINAL_COLD_START_APPLESCRIPT.to_string(),
            "--".to_string(),
            shell_cmd,
        ],
        detached: false,
    })
}

pub(super) fn should_fallback_terminal_cold_start_error(err: &anyhow::Error) -> bool {
    // AppleEvent reply timeout (-1712) can occur after Terminal already accepted
    // `do script`; avoid re-submitting the same one-shot `.command` file via `open`.
    !err.to_string().contains("(-1712)")
}

pub(super) fn launch_terminal_app(script_path: &Path) -> Result<()> {
    launch_terminal_app_with(script_path, is_terminal_app_running, execute_launch_spec)
}

pub(super) fn launch_terminal_app_with<R, F>(
    script_path: &Path,
    is_running: R,
    mut exec: F,
) -> Result<()>
where
    R: FnOnce() -> bool,
    F: FnMut(&LaunchCommandSpec) -> Result<()>,
{
    if !is_running() {
        let cold_start = build_terminal_cold_start_spec(script_path)?;
        match exec(&cold_start) {
            Ok(()) => return Ok(()),
            Err(err) if !should_fallback_terminal_cold_start_error(&err) => return Err(err),
            Err(_) => {}
        }
    }
    let fallback = build_open_app_spec("Terminal", script_path)?;
    exec(&fallback)
}

pub(super) fn cmux_workspace_name(project_dir: &str, script_path: &Path) -> String {
    let basename = Path::new(project_dir)
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.chars().filter(|c| !c.is_control()).collect::<String>())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let Some(folder) = basename else {
        return "ModelCat".to_string();
    };
    let tool = script_path
        .file_name()
        .and_then(|s| s.to_str())
        .and_then(|name| {
            let lower = name.to_ascii_lowercase();
            if lower.starts_with("codex-") || lower == "codex.command" {
                Some("Codex")
            } else if lower.starts_with("agy-") || lower == "agy.command" {
                Some("Antigravity")
            } else if lower.starts_with("claude-") || lower == "claude.command" {
                Some("Claude")
            } else {
                None
            }
        });
    match tool {
        Some(prefix) => format!("{prefix}（{folder}）"),
        None => folder,
    }
}

pub(super) fn build_cmux_cli_spec(
    cmux_bin: &Path,
    project_dir: &str,
    script_path: &Path,
) -> Result<LaunchCommandSpec> {
    let script_str = path_to_utf8(script_path)?;
    let workspace_name = cmux_workspace_name(project_dir, script_path);
    Ok(LaunchCommandSpec {
        program: path_to_utf8(cmux_bin)?.to_string(),
        args: vec![
            "new-workspace".to_string(),
            "--name".to_string(),
            workspace_name,
            "--cwd".to_string(),
            project_dir.to_string(),
            "--focus".to_string(),
            "true".to_string(),
            "--command".to_string(),
            format!("/bin/sh {}", posix_shell_quote(script_str)),
        ],
        detached: false,
    })
}

pub(super) fn build_open_app_only_spec(app_name: &str) -> LaunchCommandSpec {
    LaunchCommandSpec {
        program: "open".to_string(),
        args: vec!["-a".to_string(), app_name.to_string()],
        detached: false,
    }
}

pub(super) fn build_open_app_spec(app_name: &str, script_path: &Path) -> Result<LaunchCommandSpec> {
    let script_str = path_to_utf8(script_path)?;
    Ok(LaunchCommandSpec {
        program: "open".to_string(),
        args: vec![
            "-a".to_string(),
            app_name.to_string(),
            script_str.to_string(),
        ],
        detached: false,
    })
}

pub(super) fn build_terminal_launch_spec(
    terminal: TerminalApp,
    project_dir: &str,
    script_path: &Path,
    bin_dirs: &[&Path],
) -> Result<LaunchCommandSpec> {
    let script_str = path_to_utf8(script_path)?;
    match terminal {
        TerminalApp::Cmux => {
            if let Some(cmux_bin) = find_cli_binary(TerminalApp::Cmux, bin_dirs) {
                build_cmux_cli_spec(&cmux_bin, project_dir, script_path)
            } else {
                build_open_app_spec("cmux", script_path)
            }
        }
        TerminalApp::Ghostty => Ok(LaunchCommandSpec {
            program: "open".to_string(),
            args: vec![
                "-na".to_string(),
                "Ghostty".to_string(),
                "--args".to_string(),
                "-e".to_string(),
                "/bin/sh".to_string(),
                script_str.to_string(),
            ],
            detached: false,
        }),
        TerminalApp::ITerm2 => {
            let shell_cmd = format!("/bin/sh {}", posix_shell_quote(script_str));
            let escaped = applescript_escape(&shell_cmd);
            Ok(LaunchCommandSpec {
                program: "osascript".to_string(),
                args: vec![
                    "-e".to_string(),
                    "tell application \"iTerm2\"".to_string(),
                    "-e".to_string(),
                    "activate".to_string(),
                    "-e".to_string(),
                    format!("create window with default profile command \"{escaped}\""),
                    "-e".to_string(),
                    "end tell".to_string(),
                ],
                detached: false,
            })
        }
        TerminalApp::Warp => build_open_app_spec("Warp", script_path),
        TerminalApp::WezTerm => {
            if let Some(bin) = find_cli_binary(TerminalApp::WezTerm, bin_dirs) {
                Ok(LaunchCommandSpec {
                    program: path_to_utf8(&bin)?.to_string(),
                    args: vec![
                        "start".to_string(),
                        "--cwd".to_string(),
                        project_dir.to_string(),
                        "--".to_string(),
                        "/bin/sh".to_string(),
                        script_str.to_string(),
                    ],
                    detached: true,
                })
            } else {
                Ok(LaunchCommandSpec {
                    program: "open".to_string(),
                    args: vec![
                        "-na".to_string(),
                        "WezTerm".to_string(),
                        "--args".to_string(),
                        "start".to_string(),
                        "--cwd".to_string(),
                        project_dir.to_string(),
                        "--".to_string(),
                        "/bin/sh".to_string(),
                        script_str.to_string(),
                    ],
                    detached: false,
                })
            }
        }
        TerminalApp::Kitty => {
            if let Some(bin) = find_cli_binary(TerminalApp::Kitty, bin_dirs) {
                Ok(LaunchCommandSpec {
                    program: path_to_utf8(&bin)?.to_string(),
                    args: vec![
                        "--directory".to_string(),
                        project_dir.to_string(),
                        "/bin/sh".to_string(),
                        script_str.to_string(),
                    ],
                    detached: true,
                })
            } else {
                Ok(LaunchCommandSpec {
                    program: "open".to_string(),
                    args: vec![
                        "-na".to_string(),
                        "kitty".to_string(),
                        "--args".to_string(),
                        "--directory".to_string(),
                        project_dir.to_string(),
                        "/bin/sh".to_string(),
                        script_str.to_string(),
                    ],
                    detached: false,
                })
            }
        }
        TerminalApp::Herdr => {
            let app_dirs = default_app_dirs();
            let app_refs: Vec<&Path> = app_dirs.iter().map(PathBuf::as_path).collect();
            if let Some(herdr_bin) = find_herdr_cli_binary(&app_refs, bin_dirs) {
                build_herdr_cli_spec(&herdr_bin, project_dir, script_path)
            } else {
                bail!("未检测到 Herdr（请确认已安装 Herdr.app 或 herdr-app 命令）")
            }
        }
        TerminalApp::Terminal => build_open_app_spec("Terminal", script_path),
    }
}

pub(super) fn execute_launch_spec(spec: &LaunchCommandSpec) -> Result<()> {
    let mut cmd = Command::new(&spec.program);
    cmd.args(&spec.args);

    if spec.detached {
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .with_context(|| format!("无法启动 {}", spec.program))?;
        return Ok(());
    }

    let output = cmd
        .output()
        .with_context(|| format!("无法执行 {}", spec.program))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail = stderr.trim();
        if detail.is_empty() {
            bail!(
                "{} exited with status {}",
                spec.program,
                output.status
            );
        } else {
            bail!(
                "{} exited with status {}: {detail}",
                spec.program,
                output.status
            );
        }
    }
    Ok(())
}

pub(super) fn execute_launch_spec_with_timeout(
    spec: &LaunchCommandSpec,
    timeout: Duration,
) -> Result<()> {
    let mut cmd = Command::new(&spec.program);
    cmd.args(&spec.args);

    if spec.detached {
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .with_context(|| format!("无法启动 {}", spec.program))?;
        return Ok(());
    }

    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("无法执行 {}", spec.program))?;

    let stdout_handle = child.stdout.take().map(|stdout| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = stdout
                .take(LAUNCH_CMD_MAX_OUTPUT_BYTES)
                .read_to_end(&mut buf);
            buf
        })
    });
    let stderr_handle = child.stderr.take().map(|stderr| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = stderr
                .take(LAUNCH_CMD_MAX_OUTPUT_BYTES)
                .read_to_end(&mut buf);
            buf
        })
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    bail!(
                        "{} timed out after {}ms",
                        spec.program,
                        timeout.as_millis()
                    );
                }
                std::thread::sleep(LAUNCH_CMD_POLL_INTERVAL);
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(err).with_context(|| format!("等待 {} 执行结果失败", spec.program));
            }
        }
    };

    let stdout_bytes = stdout_handle
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    let stderr_bytes = stderr_handle
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();

    if !status.success() {
        let stderr = String::from_utf8_lossy(&stderr_bytes);
        let stdout = String::from_utf8_lossy(&stdout_bytes);
        let detail = match (stderr.trim(), stdout.trim()) {
            ("", "") => String::new(),
            (err, "") => err.to_string(),
            ("", out) => out.to_string(),
            (err, out) => format!("{err} | {out}"),
        };
        if detail.is_empty() {
            bail!("{} exited with status {}", spec.program, status);
        } else {
            bail!("{} exited with status {}: {detail}", spec.program, status);
        }
    }
    Ok(())
}

pub(super) fn find_app_bundle(terminal: TerminalApp, app_dirs: &[&Path]) -> Option<PathBuf> {
    for dir in app_dirs {
        for bundle in terminal.app_bundle_names() {
            let candidate = dir.join(bundle);
            if candidate.is_dir() {
                return Some(candidate);
            }
        }
    }
    None
}

pub(super) fn belongs_to_other_app_bundle(terminal: TerminalApp, candidate: &Path) -> bool {
    for component in candidate.components() {
        let Some(name) = component.as_os_str().to_str() else {
            continue;
        };
        if name.ends_with(".app") {
            let owned = terminal
                .app_bundle_names()
                .iter()
                .any(|bundle| bundle.eq_ignore_ascii_case(name));
            if !owned {
                return true;
            }
        }
    }
    false
}

pub(super) fn find_cli_binary(terminal: TerminalApp, bin_dirs: &[&Path]) -> Option<PathBuf> {
    for dir in bin_dirs {
        for bin in terminal.cli_binary_names() {
            let candidate = dir.join(bin);
            if candidate.is_file() && !belongs_to_other_app_bundle(terminal, &candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

pub(super) fn default_app_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![
        PathBuf::from("/Applications"),
        PathBuf::from("/System/Applications"),
        PathBuf::from("/System/Applications/Utilities"),
    ];
    if let Some(home) = std::env::var_os("HOME") {
        let user_apps = PathBuf::from(home).join("Applications");
        if !dirs.contains(&user_apps) {
            dirs.push(user_apps);
        }
    }
    dirs
}

pub(super) fn default_bin_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(path_var) = std::env::var_os("PATH") {
        for entry in std::env::split_paths(&path_var) {
            if !entry.as_os_str().is_empty() && !dirs.contains(&entry) {
                dirs.push(entry);
            }
        }
    }
    if let Some(home) = std::env::var_os("HOME").filter(|h| !h.is_empty()) {
        let local_bin = PathBuf::from(home).join(".local").join("bin");
        if !dirs.contains(&local_bin) {
            dirs.push(local_bin);
        }
    }
    for extra in ["/opt/homebrew/bin", "/usr/local/bin"] {
        let path = PathBuf::from(extra);
        if !dirs.contains(&path) {
            dirs.push(path);
        }
    }
    dirs
}

pub(super) fn validate_no_control_chars(field: &str, value: &str) -> Result<()> {
    if value.chars().any(char::is_control) {
        bail!("{field} 不能包含控制字符");
    }
    Ok(())
}

pub(super) fn validate_env_name(name: &str) -> Result<()> {
    let mut bytes = name.bytes();
    let Some(first) = bytes.next() else {
        bail!("启动配置中的环境变量名不能为空");
    };
    if !(first.is_ascii_alphabetic() || first == b'_')
        || !bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        bail!("启动配置包含无效的环境变量名：{name}");
    }
    Ok(())
}

pub(super) fn toml_escape_basic(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

pub(super) fn normalize_base_url(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        bail!("服务地址不能为空");
    }
    let Some((_, after_scheme)) = trimmed.split_once("://") else {
        bail!("服务地址缺少协议头：{trimmed}");
    };
    if after_scheme.is_empty() || after_scheme.starts_with('/') {
        bail!("服务地址缺少主机名：{trimmed}");
    }
    let parsed = Url::parse(trimmed).with_context(|| format!("服务地址无效：{trimmed}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        scheme => bail!("服务地址仅支持 http 或 https：{scheme}"),
    }
    if parsed.host_str().map(str::is_empty).unwrap_or(true) {
        bail!("服务地址缺少主机名：{trimmed}");
    }
    let stripped = trimmed.trim_end_matches('/').to_string();
    let reparsed =
        Url::parse(&stripped).with_context(|| format!("服务地址无效：{stripped}"))?;
    if reparsed.host_str().map(str::is_empty).unwrap_or(true) {
        bail!("服务地址缺少主机名：{stripped}");
    }
    Ok(stripped)
}

pub(super) fn posix_shell_quote(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('\'');
    for ch in value.chars() {
        if ch == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(ch);
        }
    }
    out.push('\'');
    out
}

pub(super) fn format_plan_shell_command(
    project_dir: &str,
    env: &BTreeMap<String, String>,
    argv: &[String],
) -> String {
    let mut cmd = format!("cd {} &&", posix_shell_quote(project_dir));
    if argv.first().map(String::as_str) == Some("claude") {
        cmd.push_str(" env -u ANTHROPIC_API_KEY");
    }
    for (key, value) in env {
        cmd.push(' ');
        cmd.push_str(key);
        cmd.push('=');
        cmd.push_str(&posix_shell_quote(value));
    }
    cmd.push(' ');
    cmd.push_str(&format_exec_argv(argv));
    cmd
}

pub(super) fn format_exec_argv(argv: &[String]) -> String {
    if argv.len() >= 3 && argv[0] == "agy" && argv[1] == "--settings" {
        let mut out = format!("agy --settings {}", posix_shell_quote(&argv[2]));
        let mut idx = 3;
        if argv.len() >= 5 && argv[3] == "--model" {
            out.push_str(&format!(" --model {}", posix_shell_quote(&argv[4])));
            idx = 5;
        }
        if argv.get(idx).map(String::as_str) == Some(AGY_SKIP_PERMISSIONS_ARG) {
            out.push(' ');
            out.push_str(AGY_SKIP_PERMISSIONS_ARG);
            idx += 1;
        }
        for arg in &argv[idx..] {
            out.push(' ');
            out.push_str(&posix_shell_quote(arg));
        }
        out
    } else if argv.first().map(String::as_str) == Some("codex") && {
        let start =
            1 + usize::from(argv.get(1).map(String::as_str) == Some(CODEX_NO_DAEMON_ARG));
        argv.len() >= start + 4
            && argv.get(start).map(String::as_str) == Some("-c")
            && argv.get(start + 2).map(String::as_str) == Some("-c")
    } {
        let has_no_daemon = argv.get(1).map(String::as_str) == Some(CODEX_NO_DAEMON_ARG);
        let start = if has_no_daemon { 2 } else { 1 };
        let mut out = if has_no_daemon {
            format!(
                "codex {CODEX_NO_DAEMON_ARG} -c {} -c {}",
                posix_shell_quote(&argv[start + 1]),
                posix_shell_quote(&argv[start + 3]),
            )
        } else {
            format!(
                "codex -c {} -c {}",
                posix_shell_quote(&argv[start + 1]),
                posix_shell_quote(&argv[start + 3]),
            )
        };
        let mut idx = start + 4;
        if argv.len() >= idx + 2 && argv[idx] == "-m" {
            out.push_str(&format!(" -m {}", posix_shell_quote(&argv[idx + 1])));
            idx += 2;
        }
        if argv.get(idx).map(String::as_str) == Some(CODEX_SKIP_PERMISSIONS_ARG) {
            out.push(' ');
            out.push_str(CODEX_SKIP_PERMISSIONS_ARG);
            idx += 1;
        }
        for arg in &argv[idx..] {
            out.push(' ');
            out.push_str(&posix_shell_quote(arg));
        }
        out
    } else if argv.first().map(String::as_str) == Some("claude") {
        let mut out = String::from("claude");
        let mut idx = 1;
        if argv.len() >= 3 && argv[1] == "--model" {
            out.push_str(&format!(" --model {}", posix_shell_quote(&argv[2])));
            idx = 3;
        }
        if argv.get(idx).map(String::as_str) == Some(CLAUDE_SKIP_PERMISSIONS_ARG) {
            out.push(' ');
            out.push_str(CLAUDE_SKIP_PERMISSIONS_ARG);
            idx += 1;
        }
        for arg in &argv[idx..] {
            out.push(' ');
            out.push_str(&posix_shell_quote(arg));
        }
        out
    } else {
        argv.iter()
            .map(|a| posix_shell_quote(a))
            .collect::<Vec<_>>()
            .join(" ")
    }
}

pub(super) fn applescript_escape(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

pub(super) fn path_to_utf8(path: &Path) -> Result<&str> {
    path.to_str()
        .ok_or_else(|| anyhow!("路径编码无效：{}", path.display()))
}
