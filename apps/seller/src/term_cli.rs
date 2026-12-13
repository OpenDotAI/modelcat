//! Interactive CLI controller and live PTY attach engine (`modelcat term`).
//!
//! Connects to the locally running ModelCat control API (`127.0.0.1:<port>`) over
//! HTTP + WebSocket so sessions started from Desktop or CLI stay live-synced in
//! both directions (`Shpool` / `VibeTunnel`-style attach & detach via `Ctrl+]`).

use std::io::{self, Write};
use std::path::PathBuf;
use std::time::Duration;

use anyhow::{anyhow, bail, Context, Result};
use chrono::{DateTime, Utc};
use clap::Subcommand;
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::json;
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message as WsMessage};

use crate::embedded_terminal::{
    TerminalProxyStatus, TerminalSessionSummary, TerminalToolKind, DEFAULT_COLS, DEFAULT_ROWS,
};

/// `Ctrl+]` (`0x1d`) detaches cleanly without conflicting with `Ctrl+C`, `Ctrl+D`, `Ctrl+Z`, or `Ctrl+B`.
pub const DETACH_BYTE: u8 = 0x1d;
const EMPTY_SESSIONS_HINT: &str =
    "当前没有运行中的终端会话。可用 modelcat term run shell 或 modelcat term run agy 启动。";

#[derive(Subcommand, Debug, Clone)]
pub enum TermAction {
    /// List active and exited ModelCat terminal sessions.
    #[command(aliases = ["list", "ps"])]
    Ls {
        /// Output raw JSON response from /api/terminal/sessions.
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
    /// Terminate and remove a terminal session.
    #[command(alias = "rm")]
    Kill {
        /// Session ID, unique ID prefix, or unique title/tool substring.
        target: String,
    },
}

#[derive(Debug, Deserialize)]
struct SessionsListResponse {
    #[serde(default)]
    sessions: Vec<TerminalSessionSummary>,
}

#[derive(Debug, Deserialize)]
struct TicketResponse {
    ticket: String,
}

#[derive(Debug, Deserialize)]
struct ScrollbackResponse {
    #[serde(default)]
    text: String,
}

#[derive(Debug, Deserialize)]
struct ServerWsEvent {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    code: Option<i32>,
    #[serde(default)]
    message: Option<String>,
}

struct TermApiClient {
    http: reqwest::Client,
    origin: String,
    token: String,
}

#[derive(Debug)]
struct ApiHttpError {
    status: reqwest::StatusCode,
    message: String,
}

impl std::fmt::Display for ApiHttpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for ApiHttpError {}

impl TermApiClient {
    fn new(origin: &str, token: &str) -> Result<Self> {
        let http = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .context("无法初始化本地 HTTP 客户端")?;
        Ok(Self {
            http,
            origin: origin.trim_end_matches('/').to_owned(),
            token: token.to_owned(),
        })
    }

    fn map_send_err(&self, err: reqwest::Error) -> anyhow::Error {
        if err.is_connect() {
            anyhow!(
                "无法连接本机 ModelCat 服务（{}），请先启动 ModelCat 桌面应用或执行 modelcat start（如需指定端口可使用 --bind）",
                self.origin
            )
        } else {
            anyhow!("请求本机 ModelCat 服务失败（{}）：{err}", self.origin)
        }
    }

    async fn decode_response(&self, resp: reqwest::Response) -> Result<serde_json::Value> {
        let status = resp.status();
        if status == reqwest::StatusCode::UNAUTHORIZED {
            return Err(ApiHttpError {
                status,
                message: "本机控制令牌无效或已过期，请确认 ModelCat 正在运行并重试".to_owned(),
            }
            .into());
        }
        let body = resp.bytes().await.unwrap_or_default();
        let parsed: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
        if !status.is_success() {
            let msg = parsed["error"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| format!("请求失败（HTTP {}）", status.as_u16()));
            return Err(ApiHttpError {
                status,
                message: msg,
            }
            .into());
        }
        Ok(parsed)
    }

    async fn get_json(&self, path: &str) -> Result<serde_json::Value> {
        let resp = self
            .http
            .get(format!("{}{}", self.origin, path))
            .bearer_auth(&self.token)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| self.map_send_err(e))?;
        self.decode_response(resp).await
    }

    async fn post_json(
        &self,
        path: &str,
        body: Option<&serde_json::Value>,
        timeout: Duration,
    ) -> Result<serde_json::Value> {
        let mut req = self
            .http
            .post(format!("{}{}", self.origin, path))
            .bearer_auth(&self.token)
            .timeout(timeout);
        if let Some(payload) = body {
            req = req.json(payload);
        }
        let resp = req.send().await.map_err(|e| self.map_send_err(e))?;
        self.decode_response(resp).await
    }

    async fn delete_json(&self, path: &str) -> Result<serde_json::Value> {
        let resp = self
            .http
            .delete(format!("{}{}", self.origin, path))
            .bearer_auth(&self.token)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| self.map_send_err(e))?;
        self.decode_response(resp).await
    }

    async fn list_sessions_raw(&self) -> Result<(serde_json::Value, Vec<TerminalSessionSummary>)> {
        let raw = self.get_json("/api/terminal/sessions").await?;
        let parsed: SessionsListResponse =
            serde_json::from_value(raw.clone()).context("解析终端会话列表失败")?;
        Ok((raw, parsed.sessions))
    }

    async fn proxy_status(&self) -> Result<TerminalProxyStatus> {
        let raw = self.get_json("/api/terminal/proxy-status").await?;
        serde_json::from_value(raw).context("解析出口代理状态失败")
    }

    async fn create_session(&self, payload: &serde_json::Value) -> Result<TerminalSessionSummary> {
        let raw = self
            .post_json(
                "/api/terminal/sessions",
                Some(payload),
                Duration::from_secs(35),
            )
            .await?;
        serde_json::from_value(raw).context("解析新建终端会话响应失败")
    }

    async fn issue_ws_ticket(&self, id: &str) -> Result<String> {
        let raw = self
            .post_json(
                &format!("/api/terminal/sessions/{id}/ticket"),
                None,
                Duration::from_secs(15),
            )
            .await?;
        let parsed: TicketResponse =
            serde_json::from_value(raw).context("解析终端连接票据失败")?;
        Ok(parsed.ticket)
    }

    async fn get_scrollback(&self, id: &str) -> Result<ScrollbackResponse> {
        let raw = self
            .get_json(&format!("/api/terminal/sessions/{id}/scrollback"))
            .await?;
        serde_json::from_value(raw).context("解析终端输出缓存失败")
    }

    async fn delete_session(&self, id: &str) -> Result<()> {
        let _ = self
            .delete_json(&format!("/api/terminal/sessions/{id}"))
            .await?;
        Ok(())
    }

    fn ws_url(&self, id: &str, ticket: &str) -> Result<String> {
        let mut url = reqwest::Url::parse(&self.origin).context("无效的本地服务地址")?;
        let ws_scheme = match url.scheme() {
            "https" => "wss",
            _ => "ws",
        };
        url.set_scheme(ws_scheme)
            .map_err(|_| anyhow!("无法构建 WebSocket 地址"))?;
        url.set_path(&format!("/api/terminal/sessions/{id}/ws"));
        url.query_pairs_mut().clear().append_pair("ticket", ticket);
        Ok(url.into())
    }
}

pub async fn run(origin: &str, token: &str, action: &TermAction) -> Result<()> {
    let client = TermApiClient::new(origin, token)?;
    match action {
        TermAction::Ls { json } => cmd_ls(&client, *json).await,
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
        TermAction::Kill { target } => cmd_kill(&client, target).await,
    }
}

async fn cmd_ls(client: &TermApiClient, raw_json: bool) -> Result<()> {
    let (raw, sessions) = client.list_sessions_raw().await?;
    if raw_json {
        println!("{}", serde_json::to_string_pretty(&raw)?);
        return Ok(());
    }
    if sessions.is_empty() {
        println!("{EMPTY_SESSIONS_HINT}");
        return Ok(());
    }
    let home = crate::state::home_dir();
    println!("{}", format_sessions_table(&sessions, home.as_deref(), Utc::now()));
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

fn is_bad_request_error(err: &anyhow::Error) -> bool {
    err.downcast_ref::<ApiHttpError>()
        .is_some_and(|e| e.status == reqwest::StatusCode::BAD_REQUEST)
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

fn resolve_launch_dir(dir: Option<&std::path::Path>) -> Result<PathBuf> {
    let cwd = std::env::current_dir().context("无法获取当前工作目录")?;
    match dir {
        Some(path) if path.is_absolute() => Ok(path.to_path_buf()),
        Some(path) => Ok(cwd.join(path)),
        None => Ok(cwd),
    }
}

pub fn tool_label(kind: TerminalToolKind) -> &'static str {
    match kind {
        TerminalToolKind::Agy => "Antigravity",
        TerminalToolKind::Codex => "Codex",
        TerminalToolKind::Claude => "Claude",
        TerminalToolKind::Shell => "Shell",
    }
}

pub fn short_id(id: &str) -> &str {
    let end = id
        .char_indices()
        .nth(8)
        .map(|(idx, _)| idx)
        .unwrap_or(id.len());
    &id[..end]
}

pub fn unique_short_id(sessions: &[TerminalSessionSummary], target_id: &str) -> String {
    let chars: Vec<char> = target_id.chars().collect();
    if chars.len() <= 8 {
        return target_id.to_owned();
    }
    for len in 8..=chars.len() {
        let candidate: String = chars[..len].iter().collect();
        let matches = sessions
            .iter()
            .filter(|s| s.id.to_ascii_lowercase().starts_with(&candidate.to_ascii_lowercase()))
            .count();
        if matches <= 1 {
            return candidate;
        }
    }
    target_id.to_owned()
}

pub fn format_status(session: &TerminalSessionSummary) -> String {
    let base = if session.status.eq_ignore_ascii_case("running") {
        "running".to_owned()
    } else if let Some(code) = session.exit_code {
        format!("exited({code})")
    } else {
        session.status.clone()
    };
    if session.unread_since.is_some() {
        format!("{base}*")
    } else {
        base
    }
}

pub fn format_egress(session: &TerminalSessionSummary) -> String {
    if !session.proxy_enabled {
        return "直连".to_owned();
    }
    let tier = if session
        .proxy_tier
        .as_deref()
        .is_some_and(|t| t.eq_ignore_ascii_case("dedicated"))
    {
        "独享"
    } else {
        "共享"
    };
    match session
        .proxy_region
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(region) => format!("{} {tier}", region.to_ascii_uppercase()),
        None => format!("固定出口 {tier}"),
    }
}

pub fn shorten_home_dir(path: &str, home: Option<&std::path::Path>) -> String {
    let Some(home_str) = home.and_then(|p| p.to_str()).map(|s| s.trim_end_matches('/')) else {
        return path.to_owned();
    };
    if home_str.is_empty() {
        return path.to_owned();
    }
    if path == home_str {
        "~".to_owned()
    } else if let Some(rest) = path.strip_prefix(home_str) {
        if rest.starts_with('/') {
            format!("~{rest}")
        } else {
            path.to_owned()
        }
    } else {
        path.to_owned()
    }
}

pub fn format_relative_age(rfc3339: &str, now: DateTime<Utc>) -> String {
    let Ok(parsed) = DateTime::parse_from_rfc3339(rfc3339) else {
        return "-".to_owned();
    };
    let delta = now.signed_duration_since(parsed.with_timezone(&Utc));
    let secs = delta.num_seconds().max(0);
    if secs < 5 {
        "刚刚".to_owned()
    } else if secs < 60 {
        format!("{secs}s前")
    } else if secs < 3600 {
        format!("{}m前", secs / 60)
    } else if secs < 86_400 {
        format!("{}h前", secs / 3600)
    } else {
        format!("{}d前", secs / 86_400)
    }
}

fn char_display_width(ch: char) -> usize {
    let cp = ch as u32;
    if ch.is_control() {
        return 0;
    }
    // East Asian Wide / CJK Unified Ideographs / Fullwidth Forms.
    if matches!(
        cp,
        0x1100..=0x115F
            | 0x2E80..=0x303E
            | 0x3040..=0xA4CF
            | 0xAC00..=0xD7A3
            | 0xF900..=0xFAFF
            | 0xFE10..=0xFE19
            | 0xFE30..=0xFE6F
            | 0xFF00..=0xFF60
            | 0xFFE0..=0xFFE6
            | 0x20000..=0x3FFFD
    ) {
        2
    } else {
        1
    }
}

fn display_width(s: &str) -> usize {
    s.chars().map(char_display_width).sum()
}

fn pad_display_right(s: &str, target_width: usize) -> String {
    let w = display_width(s);
    if w >= target_width {
        s.to_owned()
    } else {
        format!("{s}{}", " ".repeat(target_width - w))
    }
}

pub fn format_sessions_table(
    sessions: &[TerminalSessionSummary],
    home: Option<&std::path::Path>,
    now: DateTime<Utc>,
) -> String {
    let headers = ["ID", "TOOL", "STATUS", "EGRESS", "DIR", "LAST OUTPUT"];
    let mut rows: Vec<[String; 6]> = Vec::with_capacity(sessions.len());
    for session in sessions {
        rows.push([
            unique_short_id(sessions, &session.id),
            tool_label(session.tool_kind).to_owned(),
            format_status(session),
            format_egress(session),
            shorten_home_dir(&session.cwd, home),
            format_relative_age(&session.last_output_at, now),
        ]);
    }

    let mut widths = [0usize; 6];
    for i in 0..6 {
        widths[i] = display_width(headers[i]);
    }
    for row in &rows {
        for i in 0..6 {
            widths[i] = widths[i].max(display_width(&row[i]));
        }
    }

    let mut out = String::new();
    for (i, h) in headers.iter().enumerate() {
        if i > 0 {
            out.push_str("  ");
        }
        if i + 1 < headers.len() {
            out.push_str(&pad_display_right(h, widths[i]));
        } else {
            out.push_str(h);
        }
    }
    for row in &rows {
        out.push('\n');
        for (i, cell) in row.iter().enumerate() {
            if i > 0 {
                out.push_str("  ");
            }
            if i + 1 < row.len() {
                out.push_str(&pad_display_right(cell, widths[i]));
            } else {
                out.push_str(cell);
            }
        }
    }
    out
}

pub fn tail_lines(text: &str, max_lines: Option<usize>) -> String {
    let Some(limit) = max_lines else {
        return text.to_owned();
    };
    if limit == 0 || text.is_empty() {
        return String::new();
    }
    let lines: Vec<&str> = text.lines().collect();
    let start = lines.len().saturating_sub(limit);
    lines[start..].join("\n")
}

/// Resolve a session from `sessions` using either an explicit ID / unique prefix /
/// unique title or tool substring, or (when `target` is `None`) the single running
/// session / most recently active running session.
pub fn resolve_session_target<'a>(
    sessions: &'a [TerminalSessionSummary],
    target: Option<&str>,
) -> Result<&'a TerminalSessionSummary> {
    let query = target.map(str::trim).filter(|s| !s.is_empty());
    let Some(q) = query else {
        let running: Vec<(usize, &TerminalSessionSummary)> = sessions
            .iter()
            .enumerate()
            .filter(|(_, s)| s.status.eq_ignore_ascii_case("running"))
            .collect();
        if running.is_empty() {
            bail!("{EMPTY_SESSIONS_HINT}");
        }
        if running.len() == 1 {
            return Ok(running[0].1);
        }
        let best = running
            .into_iter()
            .max_by(|(idx_a, a), (idx_b, b)| {
                let ts_a = parse_session_activity_ts(a);
                let ts_b = parse_session_activity_ts(b);
                ts_a.cmp(&ts_b).then_with(|| idx_a.cmp(idx_b))
            })
            .map(|(_, s)| s)
            .unwrap();
        return Ok(best);
    };

    // 1. Exact ID match.
    if let Some(exact) = sessions.iter().find(|s| s.id == q) {
        return Ok(exact);
    }

    let q_lower = q.to_ascii_lowercase();

    // 2. Unique ID prefix match (case-insensitive).
    let prefix_matches: Vec<&TerminalSessionSummary> = sessions
        .iter()
        .filter(|s| s.id.to_ascii_lowercase().starts_with(&q_lower))
        .collect();
    if prefix_matches.len() == 1 {
        return Ok(prefix_matches[0]);
    }
    if prefix_matches.len() > 1 {
        bail!(
            "会话前缀 `{q}` 匹配到多个会话，请提供更长 ID：\n{}",
            format_ambiguous_candidates(sessions, &prefix_matches)
        );
    }

    // 3. Unique title / tool substring match (case-insensitive).
    let sub_matches: Vec<&TerminalSessionSummary> = sessions
        .iter()
        .filter(|s| {
            s.title.to_ascii_lowercase().contains(&q_lower)
                || s.tool_kind.as_str().contains(&q_lower)
                || s.tool_kind.display_name().to_ascii_lowercase().contains(&q_lower)
                || tool_label(s.tool_kind).to_ascii_lowercase().contains(&q_lower)
        })
        .collect();
    if sub_matches.len() == 1 {
        return Ok(sub_matches[0]);
    }
    if sub_matches.len() > 1 {
        bail!(
            "关键词 `{q}` 匹配到多个会话，请改用会话 ID 前缀：\n{}",
            format_ambiguous_candidates(sessions, &sub_matches)
        );
    }

    bail!("未找到匹配 `{q}` 的终端会话，可用 modelcat term ls 查看列表")
}

fn parse_session_activity_ts(s: &TerminalSessionSummary) -> i64 {
    DateTime::parse_from_rfc3339(&s.last_output_at)
        .or_else(|_| DateTime::parse_from_rfc3339(&s.created_at))
        .map(|dt| dt.timestamp_nanos_opt().unwrap_or(dt.timestamp() * 1_000_000_000))
        .unwrap_or(i64::MIN)
}

fn format_ambiguous_candidates(
    all: &[TerminalSessionSummary],
    candidates: &[&TerminalSessionSummary],
) -> String {
    let home = crate::state::home_dir();
    candidates
        .iter()
        .map(|s| {
            format!(
                "  {}  {}  {}  {}",
                unique_short_id(all, &s.id),
                tool_label(s.tool_kind),
                format_status(s),
                shorten_home_dir(&s.cwd, home.as_deref())
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Chunked raw-stdin parser that detects `Ctrl+]` (`0x1d`) detach and preserves
/// multibyte UTF-8 sequences (such as CJK characters) split across reads.
#[derive(Debug, PartialEq, Eq)]
pub enum StdinChunk {
    Text(String),
    RawBytes(Vec<u8>),
    Detach,
}

#[derive(Default)]
pub struct StdinChunker {
    pending: Vec<u8>,
}

impl StdinChunker {
    pub fn push(&mut self, bytes: &[u8]) -> Vec<StdinChunk> {
        let mut out = Vec::new();
        if let Some(detach_pos) = bytes.iter().position(|&b| b == DETACH_BYTE) {
            self.drain_bytes(&bytes[..detach_pos], &mut out);
            if !self.pending.is_empty() {
                out.push(StdinChunk::RawBytes(std::mem::take(&mut self.pending)));
            }
            out.push(StdinChunk::Detach);
            return out;
        }
        self.drain_bytes(bytes, &mut out);
        out
    }

    pub fn flush(&mut self) -> Vec<StdinChunk> {
        let mut out = Vec::new();
        if !self.pending.is_empty() {
            match std::str::from_utf8(&self.pending) {
                Ok(valid) if !valid.is_empty() => out.push(StdinChunk::Text(valid.to_owned())),
                _ => out.push(StdinChunk::RawBytes(std::mem::take(&mut self.pending))),
            }
            self.pending.clear();
        }
        out
    }

    fn drain_bytes(&mut self, bytes: &[u8], out: &mut Vec<StdinChunk>) {
        if bytes.is_empty() && self.pending.is_empty() {
            return;
        }
        self.pending.extend_from_slice(bytes);
        loop {
            if self.pending.is_empty() {
                break;
            }
            match std::str::from_utf8(&self.pending) {
                Ok(valid) => {
                    if !valid.is_empty() {
                        out.push(StdinChunk::Text(valid.to_owned()));
                    }
                    self.pending.clear();
                    break;
                }
                Err(err) => {
                    let valid_up_to = err.valid_up_to();
                    if valid_up_to > 0 {
                        let valid_bytes: Vec<u8> = self.pending.drain(..valid_up_to).collect();
                        if let Ok(valid_str) = String::from_utf8(valid_bytes) {
                            out.push(StdinChunk::Text(valid_str));
                        }
                    }
                    match err.error_len() {
                        None => {
                            // Incomplete trailing multibyte UTF-8 sequence: wait for next read.
                            break;
                        }
                        Some(invalid_len) => {
                            let bad: Vec<u8> = self.pending.drain(..invalid_len).collect();
                            out.push(StdinChunk::RawBytes(bad));
                        }
                    }
                }
            }
        }
    }
}

#[cfg(unix)]
struct RawModeGuard {
    fd: libc::c_int,
    original: libc::termios,
    active: bool,
}

#[cfg(unix)]
impl RawModeGuard {
    fn enter() -> io::Result<Option<Self>> {
        let fd = libc::STDIN_FILENO;
        let is_tty = unsafe { libc::isatty(fd) };
        if is_tty == 0 {
            return Ok(None);
        }
        let mut original: libc::termios = unsafe { std::mem::zeroed() };
        if unsafe { libc::tcgetattr(fd, &mut original) } != 0 {
            return Err(io::Error::last_os_error());
        }
        let mut raw = original;
        unsafe { libc::cfmakeraw(&mut raw) };
        if unsafe { libc::tcsetattr(fd, libc::TCSANOW, &raw) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Some(Self {
            fd,
            original,
            active: true,
        }))
    }

    fn restore(&mut self) {
        if self.active {
            unsafe {
                let _ = libc::tcsetattr(self.fd, libc::TCSANOW, &self.original);
            }
            self.active = false;
        }
    }
}

#[cfg(unix)]
impl Drop for RawModeGuard {
    fn drop(&mut self) {
        self.restore();
    }
}

#[cfg(not(unix))]
struct RawModeGuard;

#[cfg(not(unix))]
impl RawModeGuard {
    fn enter() -> io::Result<Option<Self>> {
        Ok(None)
    }
    fn restore(&mut self) {}
}

#[cfg(unix)]
fn current_tty_size() -> Option<(u16, u16)> {
    for fd in [libc::STDOUT_FILENO, libc::STDIN_FILENO] {
        let mut ws: libc::winsize = unsafe { std::mem::zeroed() };
        let rc = unsafe { libc::ioctl(fd, libc::TIOCGWINSZ, &mut ws) };
        if rc == 0 && ws.ws_col > 0 && ws.ws_row > 0 {
            return Some((ws.ws_col, ws.ws_row));
        }
    }
    None
}

#[cfg(not(unix))]
fn current_tty_size() -> Option<(u16, u16)> {
    None
}

enum StdinMessage {
    Chunk(StdinChunk),
    Eof,
}

#[cfg(unix)]
struct StdinReaderHandle {
    wake_write_fd: libc::c_int,
    join: Option<std::thread::JoinHandle<()>>,
}

#[cfg(unix)]
impl StdinReaderHandle {
    fn spawn() -> io::Result<(Self, tokio::sync::mpsc::UnboundedReceiver<StdinMessage>)> {
        let mut fds = [0 as libc::c_int; 2];
        if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
            return Err(io::Error::last_os_error());
        }
        let wake_read_fd = fds[0];
        let wake_write_fd = fds[1];
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();

        let join = std::thread::Builder::new()
            .name("modelcat-term-stdin".into())
            .spawn(move || {
                let mut chunker = StdinChunker::default();
                let mut buf = [0u8; 4096];
                loop {
                    let mut poll_fds = [
                        libc::pollfd {
                            fd: libc::STDIN_FILENO,
                            events: libc::POLLIN,
                            revents: 0,
                        },
                        libc::pollfd {
                            fd: wake_read_fd,
                            events: libc::POLLIN,
                            revents: 0,
                        },
                    ];
                    let rc = unsafe { libc::poll(poll_fds.as_mut_ptr(), 2, -1) };
                    if rc < 0 {
                        let err = io::Error::last_os_error();
                        if err.kind() == io::ErrorKind::Interrupted {
                            continue;
                        }
                        break;
                    }
                    // Stop signal received via self-pipe.
                    if poll_fds[1].revents != 0 {
                        break;
                    }
                    if (poll_fds[0].revents & (libc::POLLIN | libc::POLLHUP)) != 0 {
                        let n = unsafe {
                            libc::read(
                                libc::STDIN_FILENO,
                                buf.as_mut_ptr().cast::<libc::c_void>(),
                                buf.len(),
                            )
                        };
                        if n < 0 {
                            let err = io::Error::last_os_error();
                            if err.kind() == io::ErrorKind::Interrupted {
                                continue;
                            }
                            break;
                        }
                        if n == 0 {
                            for chunk in chunker.flush() {
                                let _ = tx.send(StdinMessage::Chunk(chunk));
                            }
                            let _ = tx.send(StdinMessage::Eof);
                            break;
                        }
                        let mut detached = false;
                        for chunk in chunker.push(&buf[..n as usize]) {
                            let is_detach = matches!(chunk, StdinChunk::Detach);
                            if tx.send(StdinMessage::Chunk(chunk)).is_err() {
                                detached = true;
                                break;
                            }
                            if is_detach {
                                detached = true;
                                break;
                            }
                        }
                        if detached {
                            break;
                        }
                    } else if (poll_fds[0].revents & (libc::POLLERR | libc::POLLNVAL)) != 0 {
                        let _ = tx.send(StdinMessage::Eof);
                        break;
                    }
                }
                unsafe {
                    let _ = libc::close(wake_read_fd);
                }
            })?;

        Ok((
            Self {
                wake_write_fd,
                join: Some(join),
            },
            rx,
        ))
    }

    fn stop(mut self) {
        self.shutdown_inner();
    }

    fn shutdown_inner(&mut self) {
        if self.wake_write_fd >= 0 {
            let byte: [u8; 1] = [1];
            unsafe {
                let _ = libc::write(
                    self.wake_write_fd,
                    byte.as_ptr().cast::<libc::c_void>(),
                    1,
                );
                let _ = libc::close(self.wake_write_fd);
            }
            self.wake_write_fd = -1;
        }
        if let Some(handle) = self.join.take() {
            let _ = handle.join();
        }
    }
}

#[cfg(unix)]
impl Drop for StdinReaderHandle {
    fn drop(&mut self) {
        self.shutdown_inner();
    }
}

#[cfg(not(unix))]
struct StdinReaderHandle;

#[cfg(not(unix))]
impl StdinReaderHandle {
    fn spawn() -> io::Result<(Self, tokio::sync::mpsc::UnboundedReceiver<StdinMessage>)> {
        use std::io::Read;
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        std::thread::spawn(move || {
            let mut stdin = io::stdin();
            let mut chunker = StdinChunker::default();
            let mut buf = [0u8; 4096];
            loop {
                match stdin.read(&mut buf) {
                    Ok(0) => {
                        for chunk in chunker.flush() {
                            let _ = tx.send(StdinMessage::Chunk(chunk));
                        }
                        let _ = tx.send(StdinMessage::Eof);
                        break;
                    }
                    Ok(n) => {
                        for chunk in chunker.push(&buf[..n]) {
                            let stop = matches!(chunk, StdinChunk::Detach);
                            if tx.send(StdinMessage::Chunk(chunk)).is_err() || stop {
                                return;
                            }
                        }
                    }
                    Err(_) => break,
                }
            }
        });
        Ok((Self, rx))
    }

    fn stop(self) {}
}

enum AttachOutcome {
    Detached,
    Exited(Option<i32>),
    Disconnected,
    Error(String),
}

async fn attach_live(
    client: &TermApiClient,
    session: &TerminalSessionSummary,
    display_id: &str,
) -> Result<()> {
    let ticket = client.issue_ws_ticket(&session.id).await?;
    let ws_url = client.ws_url(&session.id, &ticket)?;

    let mut req = ws_url
        .into_client_request()
        .context("无法构造 WebSocket 请求")?;
    req.headers_mut().insert(
        "origin",
        client
            .origin
            .parse()
            .context("无法设置本地 Origin 请求头")?,
    );

    let (ws_stream, _) = tokio_tungstenite::connect_async(req)
        .await
        .context("无法建立终端 WebSocket 连接")?;

    let home = crate::state::home_dir();
    let dir_label = shorten_home_dir(&session.cwd, home.as_deref());
    eprintln!(
        "[modelcat] 已接入 {} {} (id: {}) — 按 Ctrl+] 脱离，后台继续运行",
        tool_label(session.tool_kind),
        dir_label,
        display_id
    );

    let mut raw_guard = RawModeGuard::enter().context("无法切换终端原始模式")?;
    let (stdin_handle, mut stdin_rx) =
        StdinReaderHandle::spawn().context("无法启动终端输入监听")?;

    let (mut ws_write, mut ws_read) = ws_stream.split();

    // Sync initial local TTY dimensions to PTY immediately.
    if let Some((cols, rows)) = current_tty_size() {
        let _ = ws_write
            .send(WsMessage::Text(
                json!({ "type": "resize", "cols": cols, "rows": rows }).to_string(),
            ))
            .await;
    }

    #[cfg(unix)]
    let mut winch = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::window_change())
        .context("无法监听终端窗口尺寸变化")?;

    let outcome = loop {
        #[cfg(unix)]
        let winch_fut = winch.recv();
        #[cfg(not(unix))]
        let winch_fut = std::future::pending::<Option<()>>();

        tokio::select! {
            _ = winch_fut => {
                if let Some((cols, rows)) = current_tty_size() {
                    let _ = ws_write
                        .send(WsMessage::Text(
                            json!({ "type": "resize", "cols": cols, "rows": rows }).to_string(),
                        ))
                        .await;
                }
            }
            stdin_msg = stdin_rx.recv() => {
                match stdin_msg {
                    Some(StdinMessage::Chunk(StdinChunk::Text(data))) => {
                        if !data.is_empty()
                            && ws_write
                                .send(WsMessage::Text(
                                    json!({ "type": "input", "data": data }).to_string(),
                                ))
                                .await
                                .is_err()
                        {
                            break AttachOutcome::Disconnected;
                        }
                    }
                    Some(StdinMessage::Chunk(StdinChunk::RawBytes(bytes))) => {
                        if !bytes.is_empty()
                            && ws_write.send(WsMessage::Binary(bytes)).await.is_err()
                        {
                            break AttachOutcome::Disconnected;
                        }
                    }
                    Some(StdinMessage::Chunk(StdinChunk::Detach)) => {
                        let _ = ws_write.send(WsMessage::Close(None)).await;
                        break AttachOutcome::Detached;
                    }
                    Some(StdinMessage::Eof) | None => {
                        let _ = ws_write.send(WsMessage::Close(None)).await;
                        break AttachOutcome::Detached;
                    }
                }
            }
            ws_msg = ws_read.next() => {
                match ws_msg {
                    Some(Ok(WsMessage::Binary(bytes))) => {
                        let mut stdout = io::stdout().lock();
                        if stdout.write_all(&bytes).is_err() || stdout.flush().is_err() {
                            break AttachOutcome::Disconnected;
                        }
                    }
                    Some(Ok(WsMessage::Text(text))) => {
                        if let Ok(ev) = serde_json::from_str::<ServerWsEvent>(&text) {
                            match ev.kind.as_str() {
                                "reset" => {
                                    let mut stdout = io::stdout().lock();
                                    let _ = stdout.write_all(b"\x1b[2J\x1b[H");
                                    let _ = stdout.flush();
                                }
                                "exit" => {
                                    break AttachOutcome::Exited(ev.code);
                                }
                                "error" => {
                                    if let Some(msg) = ev.message {
                                        break AttachOutcome::Error(msg);
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                    Some(Ok(WsMessage::Ping(payload))) => {
                        let _ = ws_write.send(WsMessage::Pong(payload)).await;
                    }
                    Some(Ok(WsMessage::Pong(_))) | Some(Ok(WsMessage::Frame(_))) => {}
                    Some(Ok(WsMessage::Close(_))) | None => {
                        break AttachOutcome::Disconnected;
                    }
                    Some(Err(err)) => {
                        break AttachOutcome::Error(format!("终端连接中断：{err}"));
                    }
                }
            }
        }
    };

    // Always tear down stdin reader and restore cooked terminal mode before writing status lines.
    stdin_handle.stop();
    if let Some(guard) = raw_guard.as_mut() {
        guard.restore();
    }

    match outcome {
        AttachOutcome::Detached => {
            eprint!(
                "\r\n[modelcat] 已脱离会话 {display_id}（后台继续运行，桌面端与 modelcat term attach 可随时重新接入）\n"
            );
            Ok(())
        }
        AttachOutcome::Exited(Some(code)) => {
            eprint!("\r\n[modelcat] 会话 {display_id} 已退出（退出码 {code}）\n");
            Ok(())
        }
        AttachOutcome::Exited(None) => {
            eprint!("\r\n[modelcat] 会话 {display_id} 已退出\n");
            Ok(())
        }
        AttachOutcome::Disconnected => {
            eprint!("\r\n[modelcat] 与会话 {display_id} 的连接已断开\n");
            Ok(())
        }
        AttachOutcome::Error(msg) => {
            eprint!("\r\n[modelcat] {msg}\n");
            Err(anyhow!(msg))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn sample_session(
        id: &str,
        tool_kind: TerminalToolKind,
        title: &str,
        cwd: &str,
        status: &str,
        exit_code: Option<i32>,
        proxy_enabled: bool,
        proxy_region: Option<&str>,
        proxy_tier: Option<&str>,
        last_output_at: &str,
        unread_since: Option<&str>,
    ) -> TerminalSessionSummary {
        TerminalSessionSummary {
            id: id.to_owned(),
            title: title.to_owned(),
            tool_kind,
            cwd: cwd.to_owned(),
            model_id: None,
            cross_pool_auto: false,
            pinned_canonical_id: None,
            created_at: "2026-12-13T10:00:00Z".to_owned(),
            status: status.to_owned(),
            exit_code,
            proxy_enabled,
            proxy_url: proxy_enabled.then(|| "http://127.0.0.1:19888".to_owned()),
            proxy_tier: proxy_tier.map(str::to_owned),
            proxy_region: proxy_region.map(str::to_owned),
            last_output_at: last_output_at.to_owned(),
            unread_since: unread_since.map(str::to_owned),
        }
    }

    #[test]
    fn resolve_session_target_handles_exact_prefix_ambiguous_missing_and_default() {
        let s1 = sample_session(
            "3f9a1b2c-1111-4000-8000-000000000001",
            TerminalToolKind::Agy,
            "Antigravity proj-a",
            "/Users/alice/proj-a",
            "running",
            None,
            true,
            Some("kr"),
            Some("shared"),
            "2026-12-13T12:00:10Z",
            None,
        );
        let s2 = sample_session(
            "3f9a9999-2222-4000-8000-000000000002",
            TerminalToolKind::Codex,
            "Codex proj-b",
            "/Users/alice/proj-b",
            "running",
            None,
            true,
            Some("us"),
            Some("dedicated"),
            "2026-12-13T12:05:00Z",
            Some("2026-12-13T12:04:00Z"),
        );
        let s3 = sample_session(
            "99887766-3333-4000-8000-000000000003",
            TerminalToolKind::Shell,
            "Shell home",
            "/Users/alice",
            "exited",
            Some(0),
            false,
            None,
            None,
            "2026-12-13T12:10:00Z",
            None,
        );
        let all = vec![s1.clone(), s2.clone(), s3.clone()];

        // Exact ID match.
        assert_eq!(
            resolve_session_target(&all, Some(&s1.id)).unwrap().id,
            s1.id
        );

        // Unique ID prefix (case-insensitive).
        assert_eq!(
            resolve_session_target(&all, Some("3F9A1B")).unwrap().id,
            s1.id
        );
        assert_eq!(
            resolve_session_target(&all, Some("9988")).unwrap().id,
            s3.id
        );

        // Ambiguous ID prefix -> clear error mentioning both candidates.
        let amb = resolve_session_target(&all, Some("3f9a")).unwrap_err();
        let amb_msg = amb.to_string();
        assert!(amb_msg.contains("匹配到多个会话"), "unexpected err: {amb_msg}");
        assert!(amb_msg.contains("3f9a1b2c"));
        assert!(amb_msg.contains("3f9a9999"));

        // Unique title / tool substring match.
        assert_eq!(
            resolve_session_target(&all, Some("codex")).unwrap().id,
            s2.id
        );
        assert_eq!(
            resolve_session_target(&all, Some("proj-a")).unwrap().id,
            s1.id
        );

        // Missing target -> clear error.
        let missing = resolve_session_target(&all, Some("deadbeef")).unwrap_err();
        assert!(missing.to_string().contains("未找到匹配"));

        // Default (None): picks most recently active *running* session (ignores exited s3 even if newer).
        assert_eq!(resolve_session_target(&all, None).unwrap().id, s2.id);

        // Default with single running session picks that session.
        let only_one = vec![s1.clone(), s3.clone()];
        assert_eq!(resolve_session_target(&only_one, None).unwrap().id, s1.id);

        // Default with no running sessions returns empty hint.
        let no_running = vec![s3];
        let err = resolve_session_target(&no_running, None).unwrap_err();
        assert!(err.to_string().contains("当前没有运行中的终端会话"));
    }

    #[test]
    fn stdin_chunker_detects_detach_and_buffers_split_cjk_utf8() {
        let mut chunker = StdinChunker::default();
        // "你好!" in UTF-8:
        // '你' = [0xE4, 0xBD, 0xA0], '好' = [0xE5, 0xA5, 0xBD], '!' = [0x21]
        assert_eq!(chunker.push(&[0xE4, 0xBD]), vec![]);
        assert_eq!(
            chunker.push(&[0xA0, 0xE5]),
            vec![StdinChunk::Text("你".into())]
        );
        assert_eq!(
            chunker.push(&[0xA5, 0xBD, b'!', DETACH_BYTE, b'x']),
            vec![StdinChunk::Text("好!".into()), StdinChunk::Detach]
        );

        // Invalid UTF-8 bytes sandwiched between valid ASCII are forwarded raw without corruption.
        let mut chunker2 = StdinChunker::default();
        assert_eq!(
            chunker2.push(&[b'a', 0xFF, b'b']),
            vec![
                StdinChunk::Text("a".into()),
                StdinChunk::RawBytes(vec![0xFF]),
                StdinChunk::Text("b".into()),
            ]
        );

        // Standalone Ctrl+] immediately detaches with no extra chunks.
        let mut chunker3 = StdinChunker::default();
        assert_eq!(chunker3.push(&[DETACH_BYTE]), vec![StdinChunk::Detach]);
    }

    #[test]
    fn table_and_egress_formatting_match_spec_without_middle_dots() {
        let sessions = vec![
            sample_session(
                "3f9a1b2c-1111-4000-8000-000000000001",
                TerminalToolKind::Agy,
                "Antigravity",
                "/Users/alice/Downloads",
                "running",
                None,
                true,
                Some("kr"),
                Some("shared"),
                "2026-12-13T12:04:58Z",
                Some("2026-12-13T12:04:58Z"),
            ),
            sample_session(
                "a1b2c3d4-2222-4000-8000-000000000002",
                TerminalToolKind::Claude,
                "Claude",
                "/Users/alice",
                "exited",
                Some(0),
                true,
                Some("us"),
                Some("dedicated"),
                "2026-12-13T12:02:00Z",
                None,
            ),
            sample_session(
                "f0e1d2c3-3333-4000-8000-000000000003",
                TerminalToolKind::Shell,
                "Shell",
                "/tmp/work",
                "running",
                None,
                false,
                None,
                None,
                "2026-12-13T10:05:00Z",
                None,
            ),
        ];
        let now = Utc.with_ymd_and_hms(2026, 12, 13, 12, 5, 0).unwrap();
        let table = format_sessions_table(&sessions, Some(std::path::Path::new("/Users/alice")), now);
        assert!(!table.contains('·'), "table must not contain decorative middle dot: {table}");
        assert!(table.contains("3f9a1b2c"));
        assert!(table.contains("Antigravity"));
        assert!(table.contains("running*"));
        assert!(table.contains("KR 共享"));
        assert!(table.contains("~/Downloads"));
        assert!(table.contains("刚刚"));
        assert!(table.contains("Claude"));
        assert!(table.contains("exited(0)"));
        assert!(table.contains("US 独享"));
        assert!(table.contains("3m前"));
        assert!(table.contains("直连"));
        assert!(table.contains("2h前"));
    }

    #[test]
    fn parse_tool_arg_and_tail_lines_work() {
        assert_eq!(parse_tool_arg("shell").unwrap(), TerminalToolKind::Shell);
        assert_eq!(parse_tool_arg("agy").unwrap(), TerminalToolKind::Agy);
        assert_eq!(parse_tool_arg("Antigravity").unwrap(), TerminalToolKind::Agy);
        assert_eq!(parse_tool_arg("CODEX").unwrap(), TerminalToolKind::Codex);
        assert_eq!(parse_tool_arg("claude").unwrap(), TerminalToolKind::Claude);
        assert!(parse_tool_arg("vim").is_err());

        assert_eq!(tail_lines("a\nb\nc\nd\n", Some(2)), "c\nd");
        assert_eq!(tail_lines("a\nb\n", None), "a\nb\n");
        assert_eq!(tail_lines("a\nb\n", Some(0)), "");
    }
}
