#[cfg(feature = "desktop")]
use crate::{codex_login, vm};
use anyhow::{ensure, Result};
use clap::{Parser, Subcommand};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Parser)]
#[command(
    name = "modelcat",
    version = option_env!("MODELCAT_VERSION").unwrap_or(env!("CARGO_PKG_VERSION")),
    about = "ModelCat local AI gateway CLI and WebUI"
)]
pub(super) struct Cli {
    #[arg(long, default_value = if cfg!(feature = "desktop") { "127.0.0.1:19701" } else { "127.0.0.1:19700" }, global = true)]
    pub(super) bind: String,
    #[arg(long, global = true)]
    pub(super) data_dir: Option<PathBuf>,
    #[command(subcommand)]
    pub(super) command: Option<Action>,
}

#[derive(Subcommand)]
pub(super) enum Action {
    /// Check a platform key against the gateway model catalogue without making an inference request.
    VerifyPlatform {
        #[arg(long)]
        gateway: String,
        /// Read the key from standard input when this argument is omitted.
        #[arg(long)]
        key_file: Option<PathBuf>,
    },
    /// Create/update an isolated buyer gateway app; fetches models without inference.
    SetupClient {
        #[arg(long, value_parser = ["codex", "claude", "dsh"])]
        client: String,
        #[arg(long)]
        gateway: String,
        #[arg(long)]
        key_file: Option<PathBuf>,
        #[arg(long)]
        no_launch: bool,
    },
    /// Start the local service and open its management UI (the default for ModelCat.app).
    Launch,
    Serve,
    #[cfg(unix)]
    #[command(hide = true)]
    ToolRelay,
    Start,
    Stop,
    Restart,
    /// Stop the Mac workspace VM after closing its window.
    #[cfg(feature = "desktop")]
    WorkspaceStop,
    /// Manage an isolated programming tool in the Mac workspace VM.
    #[cfg(feature = "desktop")]
    Tool {
        #[command(subcommand)]
        action: ToolAction,
    },
    Status,
    Logs {
        #[arg(long, default_value_t = 100)]
        lines: usize,
    },
    Open,
    Url,
    /// Print the local model API key; it cannot access management endpoints.
    ApiKey,
    /// Discover and register local Ollama models in a running workspace.
    Upstream {
        #[command(subcommand)]
        action: UpstreamAction,
    },
    /// Check cloud provider access from the workspace without sending credentials.
    Network {
        #[command(subcommand)]
        action: NetworkAction,
    },
    /// Inspect and verify CAT managed egress (embedded sing-box anytls or WSS relay).
    Egress {
        #[command(subcommand)]
        action: EgressAction,
    },
    Bind {
        #[arg(long)]
        file: PathBuf,
    },
    Import {
        provider: String,
    },
    Config {
        #[arg(long)]
        file: PathBuf,
    },
    /// List catalog candidates and reference prices.
    OfferList,
    /// Save a quote. An omitted price uses the catalog reference for that side.
    OfferSave {
        model: String,
        #[arg(long)]
        upstream: Option<String>,
        #[arg(long)]
        input: Option<String>,
        #[arg(long)]
        output: Option<String>,
    },
    /// Submit saved quotes, optionally limiting submission to the named models.
    Quotes {
        #[arg(long = "model")]
        models: Vec<String>,
    },
    /// Access a local management endpoint. Use --body FILE (or - for stdin) to POST JSON.
    Api {
        endpoint: String,
        #[arg(long)]
        body: Option<PathBuf>,
    },
    /// Make a local model call with your own prompt.
    Trial {
        model: String,
        prompt: String,
        #[arg(long)]
        stream: bool,
    },
    /// View the bound node's earnings and quote review history.
    Earnings,
    /// Read request history or the detail for one request.
    Requests {
        #[arg(conflicts_with_all = ["since", "before", "source", "status"])]
        id: Option<String>,
        #[arg(long)]
        since: Option<i64>,
        #[arg(long)]
        before: Option<i64>,
        #[arg(long)]
        source: Option<String>,
        #[arg(long, value_parser = ["ok", "failed", "cancelled"])]
        status: Option<String>,
    },
    /// Manage model provider connections in the running workspace.
    Connections {
        #[command(subcommand)]
        action: ConnectionAction,
    },
    /// Manage and attach to live ModelCat terminal sessions (synced with Desktop).
    #[command(alias = "t")]
    Term {
        #[command(subcommand)]
        action: channel_node::term_cli::TermAction,
    },
    /// Launch Antigravity CLI (agy) in a project directory pointed at local ModelCat (zero global settings mutation).
    LaunchAgy {
        #[arg(long)]
        dir: PathBuf,
        #[arg(long)]
        model: Option<String>,
        #[arg(long)]
        terminal: Option<String>,
        #[arg(long)]
        print_only: bool,
    },
    /// Sign in to the Mac workspace using a platform key from stdin or a file.
    #[cfg(feature = "desktop")]
    Login {
        #[arg(long)]
        key_file: Option<PathBuf>,
    },
    /// Manage the same Codex account profiles used by the Mac app.
    #[cfg(feature = "desktop")]
    Account {
        #[arg(long, default_value = "default")]
        profile: String,
        #[command(subcommand)]
        action: codex_login::AccountAction,
    },
    /// Manage the Mac virtual machine without opening a window.
    #[cfg(feature = "desktop")]
    Workspace {
        #[command(subcommand)]
        action: vm::WorkspaceAction,
    },
    /// Make one small local model call; consumes the provider's own subscription.
    Probe {
        model: String,
    },
    Pause,
    Resume,
    Autostart {
        #[arg(value_parser = ["enable", "disable"])]
        action: String,
    },
    /// Check for and install signed ModelCat updates.
    Update {
        /// Only check whether a newer release is available without installing.
        #[arg(long)]
        check: bool,
        /// Install update without asking for confirmation.
        #[arg(long, short = 'y')]
        yes: bool,
        /// Override update manifest URL (still enforced against allowed HTTPS hosts).
        #[arg(long)]
        manifest_url: Option<String>,
    },
    /// Explicitly configured API-key upstream, also used for local end-to-end tests.
    AddUpstream {
        #[arg(long)]
        name: String,
        #[arg(long)]
        base_url: String,
        #[arg(long)]
        key_file: PathBuf,
        #[arg(long)]
        allow_loopback_http: bool,
    },
}

#[derive(Subcommand)]
pub(super) enum ConnectionAction {
    List,
    /// Authorize a Codex connection with a device code, or renew one by ID.
    Authorize {
        label: String,
        #[arg(long)]
        id: Option<String>,
    },
    /// Read JSON containing label, base, protocol and optionally key. Use - for stdin.
    Save {
        file: PathBuf,
        #[arg(long)]
        id: Option<String>,
        #[arg(long)]
        check_only: bool,
    },
    Check {
        id: String,
    },
    /// Test a single connection directly (bypassing pool rotation) with egress & latency diagnostics.
    Test {
        id: String,
        #[arg(long)]
        model: Option<String>,
        #[arg(long)]
        no_ip: bool,
        #[arg(long)]
        skip_inference: bool,
    },
    Rename {
        id: String,
        label: String,
    },
    Refresh {
        id: String,
    },
    Remove {
        id: String,
    },
}

impl ConnectionAction {
    pub(super) fn request(&self) -> Result<(String, Option<serde_json::Value>)> {
        let base = "/api/connections";
        let (id, suffix, body) = match self {
            Self::List => return Ok((base.into(), None)),
            Self::Authorize { .. } => anyhow::bail!("authorization requires the device flow"),
            Self::Save {
                file,
                id,
                check_only,
            } => {
                let input = read_json(file)?;
                (
                    id.as_deref(),
                    if *check_only { "?probe_only=true" } else { "" },
                    input,
                )
            }
            Self::Check { id } => (Some(id.as_str()), "/check", serde_json::json!({})),
            Self::Test {
                id,
                model,
                no_ip,
                skip_inference,
            } => (
                Some(id.as_str()),
                "/test",
                serde_json::json!({
                    "model": model,
                    "check_ip": !*no_ip,
                    "skip_inference": *skip_inference,
                }),
            ),
            Self::Rename { id, label } => (
                Some(id.as_str()),
                "/rename",
                serde_json::json!({"label": label}),
            ),
            Self::Refresh { id } => (Some(id.as_str()), "/refresh", serde_json::json!({})),
            Self::Remove { id } => (Some(id.as_str()), "/remove", serde_json::json!({})),
        };
        let path = if let Some(id) = id {
            ensure!(
                !id.is_empty()
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')),
                "invalid connection id"
            );
            format!("{base}/{id}{suffix}")
        } else {
            format!("{base}{suffix}")
        };
        Ok((path, Some(body)))
    }
}

pub(super) fn read_json(path: &Path) -> Result<serde_json::Value> {
    if path == Path::new("-") {
        Ok(serde_json::from_reader(std::io::stdin().lock())?)
    } else {
        Ok(serde_json::from_reader(fs::File::open(path)?)?)
    }
}

#[derive(Subcommand)]
pub(super) enum UpstreamAction {
    /// List the models reachable by the workspace at an Ollama origin.
    Discover { url: String },
    /// Register one Ollama model for local inference.
    Register { url: String, model: String },
}

#[derive(Subcommand)]
pub(super) enum NetworkAction {
    /// Check the Claude API or the Claude OAuth server endpoints.
    Check {
        #[arg(value_parser = ["claude", "claude-oauth"])]
        provider: String,
    },
}

#[derive(Subcommand)]
pub(super) enum EgressAction {
    /// Fetch and print the CAT egress profile (passwords masked).
    Profile {
        #[arg(long)]
        gateway: Option<String>,
        #[arg(long)]
        key: Option<String>,
        #[arg(long)]
        region: Option<String>,
        #[arg(long)]
        seat_id: Option<String>,
    },
    /// Fetch profile, launch local sing-box (or WSS relay fallback), verify cdn-cgi/trace canary, and shut down.
    Check {
        #[arg(long)]
        gateway: Option<String>,
        #[arg(long)]
        key: Option<String>,
        #[arg(long)]
        region: Option<String>,
        #[arg(long)]
        seat_id: Option<String>,
        #[arg(long)]
        canary_url: Option<String>,
    },
    /// Check whether another VPN/proxy virtual interface owns global routes.
    TunCheck,
}

#[cfg(feature = "desktop")]
#[derive(Subcommand)]
pub(crate) enum ToolAction {
    /// Authorize a private working directory inside the workspace VM.
    Authorize { tool: String },
    /// Change internet access for a stopped tool.
    Network {
        tool: String,
        #[arg(value_parser = ["online", "offline"])]
        mode: String,
    },
    Start {
        tool: String,
    },
    Stop {
        tool: String,
    },
    Restart {
        tool: String,
    },
    Status {
        tool: String,
    },
    Logs {
        tool: String,
    },
    Autostart {
        tool: String,
        #[arg(value_parser = ["enable", "disable"])]
        state: String,
    },
    /// Run the CLI in its existing container.
    Run {
        tool: String,
        #[arg(last = true)]
        args: Vec<String>,
    },
}
