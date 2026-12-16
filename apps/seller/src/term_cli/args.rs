use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
use clap::Subcommand;

use crate::embedded_terminal::TerminalToolKind;

#[derive(Subcommand, Debug, Clone)]
pub enum TermAction {
    /// List active and exited ModelCat terminal sessions.
    #[command(aliases = ["list", "ps"])]
    Ls {
        /// Filter by semantic agent state: blocked, working, done, idle, or exited.
        #[arg(long)]
        state: Option<String>,
        /// Include latest visible terminal line preview column.
        #[arg(short = 'w', long)]
        wide: bool,
        /// Output JSON response from /api/terminal/sessions.
        #[arg(long)]
        json: bool,
    },
    /// Start a new managed terminal session and attach immediately (unless --detach is set).
    Run {
        /// Tool to launch: shell (default), agy, antigravity, codex, or claude.
        #[arg(default_value = "shell")]
        tool: String,
        /// Working directory (defaults to the current directory).
        #[arg(short = 'd', long)]
        dir: Option<PathBuf>,
        /// Optional model override for agy, codex, or claude.
        #[arg(short = 'm', long)]
        model: Option<String>,
        /// Force fixed egress proxy on (fails closed if unavailable).
        #[arg(long, conflicts_with = "no_proxy")]
        proxy: bool,
        /// Disable fixed egress proxy (direct connection).
        #[arg(long, conflicts_with = "proxy")]
        no_proxy: bool,
        /// Start in the background without attaching.
        #[arg(short = 'D', long)]
        detach: bool,
    },
    /// Attach interactively to an existing terminal session (press Ctrl+] to detach).
    #[command(alias = "a")]
    Attach {
        /// Session ID, unique ID prefix, or unique title/tool substring.
        target: Option<String>,
    },
    /// Print buffered scrollback output of a terminal session.
    Logs {
        /// Session ID, unique ID prefix, or unique title/tool substring.
        target: String,
        /// Show only the last N lines of buffered output (defaults to full scrollback).
        #[arg(short = 'n', long)]
        lines: Option<usize>,
    },
    /// Send text or keystrokes directly to a terminal session's PTY input.
    Send {
        /// Session ID, unique ID prefix, or unique title/tool substring.
        target: String,
        /// Text to write to the terminal (multiple arguments are joined by a single space).
        #[arg(required = true, num_args = 1..)]
        text: Vec<String>,
        /// Do not append Enter (\r) after the text.
        #[arg(long)]
        no_enter: bool,
    },
    /// Wait until a terminal session reaches a semantic state or output pattern.
    Wait {
        /// Session ID, unique ID prefix, or unique title/tool substring.
        target: String,
        /// Target state: settled (default: done, blocked, or exited), done, blocked, idle, or exited.
        #[arg(long, default_value = "settled")]
        until: String,
        /// Optional substring to match against terminal output (last_line or scrollback).
        #[arg(long)]
        pattern: Option<String>,
        /// Maximum seconds to wait before returning a timeout error.
        #[arg(long, default_value_t = 300)]
        timeout: u64,
        /// Output structured JSON result.
        #[arg(long)]
        json: bool,
    },
    /// Terminate and remove a terminal session.
    #[command(alias = "rm")]
    Kill {
        /// Session ID, unique ID prefix, or unique title/tool substring.
        target: String,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WaitUntilState {
    Settled,
    Done,
    Blocked,
    Idle,
    Exited,
}

impl WaitUntilState {
    pub fn parse(raw: &str) -> Result<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "settled" => Ok(Self::Settled),
            "done" => Ok(Self::Done),
            "blocked" => Ok(Self::Blocked),
            "idle" => Ok(Self::Idle),
            "exited" => Ok(Self::Exited),
            other => bail!(
                "不支持的等待状态 `{other}`，可选：settled, done, blocked, idle, exited"
            ),
        }
    }

    pub fn matches(self, agent_state: &str) -> bool {
        match self {
            Self::Settled => matches!(agent_state, "done" | "blocked" | "exited"),
            Self::Done => agent_state == "done",
            Self::Blocked => agent_state == "blocked",
            Self::Idle => agent_state == "idle",
            Self::Exited => agent_state == "exited",
        }
    }
}

pub fn parse_tool_arg(raw: &str) -> Result<TerminalToolKind> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "shell" => Ok(TerminalToolKind::Shell),
        "agy" | "antigravity" => Ok(TerminalToolKind::Agy),
        "codex" => Ok(TerminalToolKind::Codex),
        "claude" => Ok(TerminalToolKind::Claude),
        other => bail!("不支持的工具 `{other}`，可选：shell, agy, antigravity, codex, claude"),
    }
}

pub(super) fn resolve_launch_dir(dir: Option<&Path>) -> Result<PathBuf> {
    let cwd = std::env::current_dir().context("无法获取当前工作目录")?;
    match dir {
        Some(path) if path.is_absolute() => Ok(path.to_path_buf()),
        Some(path) => Ok(cwd.join(path)),
        None => Ok(cwd),
    }
}

pub fn parse_state_filter_arg(raw: &str) -> Result<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "blocked" => Ok("blocked"),
        "working" => Ok("working"),
        "done" => Ok("done"),
        "idle" => Ok("idle"),
        "exited" => Ok("exited"),
        other => bail!(
            "不支持的状态筛选 `{other}`，可选：blocked, working, done, idle, exited"
        ),
    }
}
