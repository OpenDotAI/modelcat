use std::io::{self, Write};
use std::time::Duration;

use anyhow::{bail, Result};
use chrono::Utc;
use serde_json::json;

use crate::embedded_terminal::{
    TerminalSessionSummary, TerminalToolKind, DEFAULT_COLS, DEFAULT_ROWS,
};

use super::args::{
    parse_state_filter_arg, parse_tool_arg, resolve_launch_dir, TermAction, WaitUntilState,
};
use super::attach::attach_live;
use super::client::{is_bad_request_error, TermApiClient};
use super::format::{
    effective_agent_state, format_egress, format_sessions_table_with_options, format_status,
    resolve_session_target, short_id, shorten_home_dir, tail_lines, tool_label, unique_short_id,
};
use super::tty::current_tty_size;
use super::EMPTY_SESSIONS_HINT;

pub async fn run(origin: &str, token: &str, action: &TermAction) -> Result<()> {
    let client = TermApiClient::new(origin, token)?;
    match action {
        TermAction::Ls { state, wide, json } => {
            cmd_ls(&client, state.as_deref(), *wide, *json).await
        }
        TermAction::Run {
            tool,
            dir,
            model,
            proxy,
            no_proxy,
            detach,
        } => {
            cmd_run(
                &client,
                tool,
                dir.as_deref(),
                model.as_deref(),
                *proxy,
                *no_proxy,
                *detach,
            )
            .await
        }
        TermAction::Attach { target } => cmd_attach(&client, target.as_deref()).await,
        TermAction::Logs { target, lines } => cmd_logs(&client, target, *lines).await,
        TermAction::Send {
            target,
            text,
            no_enter,
        } => cmd_send(&client, target, text, *no_enter).await,
        TermAction::Wait {
            target,
            until,
            pattern,
            timeout,
            json,
        } => {
            cmd_wait(
                &client,
                target,
                until,
                pattern.as_deref(),
                *timeout,
                *json,
            )
            .await
        }
        TermAction::Kill { target } => cmd_kill(&client, target).await,
    }
}

async fn cmd_ls(
    client: &TermApiClient,
    state_filter: Option<&str>,
    wide: bool,
    raw_json: bool,
) -> Result<()> {
    let normalized_filter = state_filter.map(parse_state_filter_arg).transpose()?;
    let (raw, sessions) = client.list_sessions_raw().await?;
    let filtered: Vec<TerminalSessionSummary> = match normalized_filter {
        Some(want) => sessions
            .into_iter()
            .filter(|s| effective_agent_state(s) == want)
            .collect(),
        None => sessions,
    };
    if raw_json {
        if normalized_filter.is_some() {
            println!(
                "{}",
                serde_json::to_string_pretty(&json!({ "sessions": filtered }))?
            );
        } else {
            println!("{}", serde_json::to_string_pretty(&raw)?);
        }
        return Ok(());
    }
    if filtered.is_empty() {
        if let Some(want) = normalized_filter {
            println!("当前没有状态为 {want} 的终端会话。");
        } else {
            println!("{EMPTY_SESSIONS_HINT}");
        }
        return Ok(());
    }
    let home = crate::state::home_dir();
    println!(
        "{}",
        format_sessions_table_with_options(&filtered, home.as_deref(), Utc::now(), wide)
    );
    Ok(())
}

async fn cmd_run(
    client: &TermApiClient,
    tool_raw: &str,
    dir: Option<&std::path::Path>,
    model: Option<&str>,
    force_proxy: bool,
    force_no_proxy: bool,
    detach: bool,
) -> Result<()> {
    let tool = parse_tool_arg(tool_raw)?;
    let cwd = resolve_launch_dir(dir)?;
    let (cols, rows) = current_tty_size().unwrap_or((DEFAULT_COLS, DEFAULT_ROWS));

    let (want_proxy, allow_direct_fallback) = if force_proxy {
        (true, false)
    } else if force_no_proxy {
        (false, false)
    } else {
        let available = client
            .proxy_status()
            .await
            .map(|st| st.available)
            .unwrap_or(false);
        (available, tool == TerminalToolKind::Shell && available)
    };

    let build_payload = |proxy_enabled: bool| {
        let mut obj = json!({
            "tool": tool.as_str(),
            "cwd": cwd.display().to_string(),
            "proxy_enabled": proxy_enabled,
            "cols": cols,
            "rows": rows,
        });
        if let Some(m) = model.map(str::trim).filter(|s| !s.is_empty()) {
            obj["model_id"] = json!(m);
        }
        obj
    };

    let session = match client.create_session(&build_payload(want_proxy)).await {
        Ok(s) => s,
        Err(err) if allow_direct_fallback && is_bad_request_error(&err) => {
            eprintln!("[modelcat] 固定出口暂不可用（{err}），已自动回退直连启动 Shell");
            client.create_session(&build_payload(false)).await?
        }
        Err(err) => return Err(err),
    };

    if detach {
        let home = crate::state::home_dir();
        let short = short_id(&session.id);
        let dir_label = shorten_home_dir(&session.cwd, home.as_deref());
        let egress = format_egress(&session);
        println!(
            "已创建后台终端会话 {short} ({} {}, {egress})",
            tool_label(session.tool_kind),
            dir_label
        );
        println!("完整 ID: {}", session.id);
        println!("重新接入: modelcat term attach {short}");
        return Ok(());
    }

    attach_live(client, &session, short_id(&session.id)).await
}

async fn cmd_attach(client: &TermApiClient, target: Option<&str>) -> Result<()> {
    let (_, sessions) = client.list_sessions_raw().await?;
    let session = resolve_session_target(&sessions, target)?.clone();
    let sid = unique_short_id(&sessions, &session.id);
    attach_live(client, &session, &sid).await
}

async fn cmd_logs(client: &TermApiClient, target: &str, lines: Option<usize>) -> Result<()> {
    let (_, sessions) = client.list_sessions_raw().await?;
    let session = resolve_session_target(&sessions, Some(target))?;
    let sb = client.get_scrollback(&session.id).await?;
    let output = tail_lines(&sb.text, lines);
    let mut stdout = io::stdout().lock();
    stdout.write_all(output.as_bytes())?;
    if !output.is_empty() && !output.ends_with('\n') {
        stdout.write_all(b"\n")?;
    }
    stdout.flush()?;
    Ok(())
}

async fn cmd_send(
    client: &TermApiClient,
    target: &str,
    text_parts: &[String],
    no_enter: bool,
) -> Result<()> {
    let payload_text = text_parts.join(" ");
    let (_, sessions) = client.list_sessions_raw().await?;
    let session = resolve_session_target(&sessions, Some(target))?.clone();
    let sid = unique_short_id(&sessions, &session.id);
    let updated = client
        .send_input(&session.id, &payload_text, !no_enter)
        .await?;
    let home = crate::state::home_dir();
    let dir_label = shorten_home_dir(&updated.cwd, home.as_deref());
    let mode_note = if no_enter {
        "（原始文本，未发送回车）"
    } else {
        ""
    };
    println!(
        "已向终端会话 {sid} ({} {dir_label}) 发送输入{mode_note}",
        tool_label(updated.tool_kind)
    );
    Ok(())
}

async fn session_matches_pattern(
    client: &TermApiClient,
    session: &TerminalSessionSummary,
    pattern: &str,
) -> Result<bool> {
    if pattern.is_empty() {
        return Ok(true);
    }
    if session
        .last_line
        .as_deref()
        .is_some_and(|line| line.contains(pattern))
    {
        return Ok(true);
    }
    let sb = client.get_scrollback(&session.id).await?;
    if sb.text.contains(pattern) {
        return Ok(true);
    }
    let (stripped, _) = crate::embedded_terminal::strip_ansi_to_plain_text(sb.text.as_bytes());
    Ok(stripped.contains(pattern))
}

async fn cmd_wait(
    client: &TermApiClient,
    target: &str,
    until_raw: &str,
    pattern: Option<&str>,
    timeout_secs: u64,
    output_json: bool,
) -> Result<()> {
    let wait_until = WaitUntilState::parse(until_raw)?;
    let pattern_filter = pattern.filter(|p| !p.is_empty());
    let (_, initial_sessions) = client.list_sessions_raw().await?;
    let initial = resolve_session_target(&initial_sessions, Some(target))?.clone();
    let session_id = initial.id.clone();
    let sid = unique_short_id(&initial_sessions, &session_id);

    let timeout_dur = Duration::from_secs(timeout_secs);
    let started = tokio::time::Instant::now();
    let deadline = started + timeout_dur;

    // Brief 300ms settle before first poll when waiting on a live running process so a command
    // sent right before `modelcat term wait` has time to start producing PTY output.
    if effective_agent_state(&initial) != "exited" && timeout_dur > Duration::ZERO {
        let settle = Duration::from_millis(300).min(timeout_dur);
        tokio::time::sleep(settle).await;
    }

    loop {
        let (_, sessions) = client.list_sessions_raw().await?;
        let Some(current) = sessions.iter().find(|s| s.id == session_id) else {
            bail!("等待期间终端会话 {sid} 已关闭或被移除");
        };
        let state = effective_agent_state(current);
        let state_ok = wait_until.matches(state);
        let matched_pattern = match pattern_filter {
            Some(pat) if state_ok || state == "exited" => {
                session_matches_pattern(client, current, pat).await?
            }
            _ => false,
        };
        let pattern_ok = match pattern_filter {
            Some(_) => matched_pattern,
            None => true,
        };

        if state_ok && pattern_ok {
            if output_json {
                let out = json!({
                    "id": current.id,
                    "agent_state": state,
                    "status": current.status,
                    "exit_code": current.exit_code,
                    "last_line": current.last_line,
                    "matched_pattern": matched_pattern,
                });
                println!("{}", serde_json::to_string_pretty(&out)?);
            } else {
                let preview = current
                    .last_line
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .map(|line| format!(" — {line}"))
                    .unwrap_or_default();
                println!(
                    "终端会话 {sid} 已到达状态：{state} ({}){preview}",
                    format_status(current)
                );
            }
            return Ok(());
        }

        if state == "exited" {
            if !state_ok {
                bail!(
                    "终端会话 {sid} 已退出（{}），未进入目标状态 `{until_raw}`",
                    format_status(current)
                );
            }
            if let Some(pat) = pattern_filter {
                bail!("终端会话 {sid} 已退出，输出中未匹配到 `{pat}`");
            }
        }

        let now = tokio::time::Instant::now();
        if now >= deadline {
            bail!(
                "等待终端会话 {sid} 超时（{timeout_secs}s，当前状态：{}）",
                format_status(current)
            );
        }
        let next_sleep = Duration::from_millis(250).min(deadline.saturating_duration_since(now));
        tokio::time::sleep(next_sleep).await;
    }
}

async fn cmd_kill(client: &TermApiClient, target: &str) -> Result<()> {
    let (_, sessions) = client.list_sessions_raw().await?;
    let session = resolve_session_target(&sessions, Some(target))?.clone();
    let sid = unique_short_id(&sessions, &session.id);
    client.delete_session(&session.id).await?;
    let home = crate::state::home_dir();
    let dir_label = shorten_home_dir(&session.cwd, home.as_deref());
    println!(
        "已终止终端会话 {sid} ({} {dir_label})",
        tool_label(session.tool_kind)
    );
    Ok(())
}
