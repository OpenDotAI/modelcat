mod args;
mod egress;
mod rpc;
mod server;
mod update;

#[cfg(test)]
mod tests;

#[cfg(feature = "desktop")]
pub(crate) use args::ToolAction;

#[cfg(unix)]
use crate::tool_api;
#[cfg(feature = "desktop")]
use crate::{codex_login, desktop, vm};
use anyhow::{ensure, Context, Result};
use args::{read_json, Action, Cli, ConnectionAction, NetworkAction, UpstreamAction};
use channel_node::{
    config::{Binding, Config},
    state::{self, App},
};
use clap::Parser;
use egress::run_egress_cli;
#[cfg(feature = "desktop")]
use rpc::rpc_authenticated;
use rpc::{healthy, management_rpc, management_target, print_response, read_token, rpc};
#[cfg(not(feature = "desktop"))]
use server::open_ui;
use server::{autostart, lock_profile, serve, start};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};
use update::run_update_cli;

async fn authorize_connection(
    base: &str,
    directory: Option<&Path>,
    label: &str,
    id: Option<&str>,
) -> Result<()> {
    let start = serde_json::json!({"label": label, "id": id});
    let session = management_rpc(base, directory, "/api/connections/codex/start", Some(start)).await?;
    let attempt = uuid::Uuid::parse_str(session["id"].as_str().context("missing attempt id")?)?;
    let code = session["code"].as_str().context("missing device code")?;
    eprintln!("打开 https://auth.openai.com/codex/device 并输入设备码 {code}");
    let interval = Duration::from_secs(session["interval"].as_u64().unwrap_or(5).clamp(1, 60));
    let endpoint = format!("/api/connections/codex/{attempt}");
    let wait = async {
        loop {
            tokio::time::sleep(interval).await;
            let result = management_rpc(
                base,
                directory,
                &format!("{endpoint}/poll"),
                Some(serde_json::json!({})),
            )
            .await?;
            if result["pending"] != true {
                println!("{}", result);
                return Ok(());
            }
        }
    };
    tokio::select! {
        result = wait => result,
        signal = tokio::signal::ctrl_c() => {
            signal?;
            management_rpc(
                base,
                directory,
                &format!("{endpoint}/cancel"),
                Some(serde_json::json!({})),
            )
            .await?;
            anyhow::bail!("授权已取消")
        }
    }
}

pub(crate) async fn run() -> Result<()> {
    let cli = Cli::parse();
    if let Some(dir) = &cli.data_dir {
        std::env::set_var("CHANNEL_NODE_DATA", dir);
        std::env::set_var("MODELCAT_DATA", dir);
    }
    let addr: std::net::SocketAddr = cli.bind.parse()?;
    ensure!(
        addr.ip().is_loopback(),
        "control service must bind loopback; use an SSH tunnel for remote WebUI access"
    );
    let base = format!("http://{}", cli.bind);
    let action = cli.command.unwrap_or(Action::Launch);
    match &action {
        #[cfg(unix)]
        Action::ToolRelay => tool_api::relay().await,
        #[cfg(feature = "desktop")]
        Action::Tool { action } => vm::run_tool_command(cli.data_dir.as_deref(), action),
        #[cfg(feature = "desktop")]
        Action::WorkspaceStop => vm::stop_workspace_command(cli.data_dir.as_deref()).await,
        Action::VerifyPlatform { gateway, key_file } => {
            use std::io::Read;
            let mut key = String::new();
            match key_file {
                Some(path) => key = std::fs::read_to_string(path)?,
                None => {
                    std::io::stdin().take(1024).read_to_string(&mut key)?;
                }
            }
            channel_node::onboarding::verify_platform(gateway, &key).await
        }
        Action::SetupClient {
            client,
            gateway,
            key_file,
            no_launch,
        } => {
            channel_node::onboarding::setup(client, gateway, key_file.as_deref(), *no_launch).await
        }
        Action::Launch => {
            #[cfg(feature = "desktop")]
            {
                desktop::run()
            }
            #[cfg(not(feature = "desktop"))]
            {
                if !healthy(&base).await {
                    start(&cli.bind).await?;
                }
                open_ui(&base)
            }
        }
        Action::Serve => serve(&cli.bind).await,
        Action::Start => start(&cli.bind).await,
        Action::Restart => {
            let _ = rpc(&base, "/api/shutdown", Some(serde_json::json!({}))).await;
            let mut released = false;
            for _ in 0..300 {
                if !healthy(&base).await {
                    if let Ok(lock) = lock_profile() {
                        drop(lock);
                        released = true;
                        break;
                    }
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            ensure!(
                released,
                "node is still draining or its profile is busy; retry later"
            );
            start(&cli.bind).await
        }
        Action::Stop => {
            println!(
                "{}",
                rpc(&base, "/api/shutdown", Some(serde_json::json!({}))).await?
            );
            Ok(())
        }
        Action::Status => {
            let status =
                management_rpc(&base, cli.data_dir.as_deref(), "/api/status", None).await?;
            println!("{}", serde_json::to_string_pretty(&status)?);
            Ok(())
        }
        Action::Upstream { action } => {
            let (path, body) = match action {
                UpstreamAction::Discover { url } => (
                    "/api/ollama/discover",
                    serde_json::json!({"origin": url}),
                ),
                UpstreamAction::Register { url, model } => (
                    "/api/ollama/register",
                    serde_json::json!({"origin": url, "model": model}),
                ),
            };
            println!(
                "{}",
                management_rpc(&base, cli.data_dir.as_deref(), path, Some(body)).await?
            );
            Ok(())
        }
        Action::Network {
            action: NetworkAction::Check { provider },
        } => {
            let path = if provider == "claude-oauth" {
                "/api/proxy/claude-oauth"
            } else {
                "/api/proxy/test"
            };
            let body = Some(serde_json::json!({}));
            println!(
                "{}",
                management_rpc(&base, cli.data_dir.as_deref(), path, body).await?
            );
            Ok(())
        }
        Action::Egress { action } => run_egress_cli(action).await,
        Action::Logs { lines } => {
            let text = fs::read_to_string(PathBuf::from(state::data_dir()).join("node.log"))?;
            let rows: Vec<_> = text.lines().collect();
            println!("{}", rows[rows.len().saturating_sub(*lines)..].join("\n"));
            Ok(())
        }
        Action::Url | Action::Open => {
            let token = read_token()?;
            let url = format!("{base}/#token={token}");
            if matches!(action, Action::Open) {
                #[cfg(target_os = "macos")]
                let opener = "open";
                #[cfg(target_os = "linux")]
                let opener = "xdg-open";
                ensure!(
                    Command::new(opener).arg(&url).status()?.success(),
                    "could not open browser"
                );
            } else {
                println!("{url}");
            }
            Ok(())
        }
        Action::ApiKey => {
            if let Ok(local_key) =
                fs::read_to_string(PathBuf::from(state::data_dir()).join("local-api.token"))
            {
                let trimmed = local_key.trim();
                if !trimmed.is_empty() {
                    println!("{trimmed}");
                    return Ok(());
                }
            }
            #[cfg(feature = "desktop")]
            if let Ok(Some((origin, token))) = vm::workspace_connection(cli.data_dir.as_deref()) {
                let response = rpc_authenticated(&origin, "/api/local-key", None, &token).await?;
                let key = response["key"]
                    .as_str()
                    .ok_or_else(|| anyhow::anyhow!("workspace did not return a local gateway key"))?;
                println!("{key}");
                return Ok(());
            }
            println!(
                "{}",
                fs::read_to_string(PathBuf::from(state::data_dir()).join("local-api.token"))?
                    .trim()
            );
            Ok(())
        }
        Action::Bind { file } => {
            let b: Binding = serde_json::from_slice(&fs::read(file)?)?;
            b.validate()?;
            management_rpc(
                &base,
                cli.data_dir.as_deref(),
                "/api/bind",
                Some(serde_json::to_value(b)?),
            )
            .await?;
            println!("Node bound. Remove or securely store the binding file.");
            Ok(())
        }
        Action::Import { provider } => {
            println!(
                "{}",
                rpc(
                    &base,
                    "/api/import",
                    Some(serde_json::json!({"provider": provider}))
                )
                .await?
            );
            Ok(())
        }
        Action::Config { file } => {
            let cfg: Config = serde_json::from_slice(&fs::read(file)?)?;
            cfg.validate()?;
            management_rpc(
                &base,
                cli.data_dir.as_deref(),
                "/api/config",
                Some(serde_json::to_value(cfg)?),
            )
            .await?;
            println!("Configuration saved.");
            Ok(())
        }
        #[cfg(feature = "desktop")]
        Action::Account { profile, action } => {
            codex_login::account_cli(cli.data_dir.as_deref(), action, profile).await
        }
        #[cfg(feature = "desktop")]
        Action::Workspace { action } => vm::workspace_cli(cli.data_dir.as_deref(), action).await,
        #[cfg(feature = "desktop")]
        Action::Login { key_file } => {
            use std::io::Read;
            let mut key = String::new();
            if let Some(path) = key_file {
                key = fs::read_to_string(path)?;
            } else {
                std::io::stdin().take(1024).read_to_string(&mut key)?;
            }
            vm::login_platform(&key, &vm::profile_root(cli.data_dir.as_deref())?).await?;
            println!("CAT API Key verified. Workspace login saved.");
            Ok(())
        }
        Action::Api { endpoint, body } => {
            ensure!(
                endpoint.starts_with("/api/"),
                "expected a local /api/ endpoint"
            );
            let payload = body.as_deref().map(read_json).transpose()?;
            print_response(&base, cli.data_dir.as_deref(), endpoint, payload).await
        }
        Action::Trial {
            model,
            prompt,
            stream,
        } => {
            let body = serde_json::json!({"model": model, "prompt": prompt, "stream": stream});
            print_response(
                &base,
                cli.data_dir.as_deref(),
                "/api/inference/test",
                Some(body),
            )
            .await
        }
        Action::Earnings => {
            print_response(&base, cli.data_dir.as_deref(), "/api/earnings", None).await
        }
        Action::Requests {
            id,
            since,
            before,
            source,
            status,
        } => {
            let mut url = reqwest::Url::parse("http://localhost/api/request-history")?;
            if let Some(id) = id {
                url.path_segments_mut().unwrap().push(id);
            } else {
                let mut query = url.query_pairs_mut();
                if let Some(value) = since {
                    query.append_pair("since", &value.to_string());
                }
                if let Some(value) = before {
                    query.append_pair("before", &value.to_string());
                }
                if let Some(value) = source {
                    query.append_pair("source", value);
                }
                if let Some(value) = status {
                    query.append_pair("status", value);
                }
            }
            print_response(
                &base,
                cli.data_dir.as_deref(),
                &url.as_str()[url.origin().ascii_serialization().len()..],
                None,
            )
            .await
        }
        Action::Connections {
            action: ConnectionAction::Authorize { label, id },
        } => authorize_connection(&base, cli.data_dir.as_deref(), label, id.as_deref()).await,
        Action::Connections { action } => {
            let (path, body) = action.request()?;
            print_response(&base, cli.data_dir.as_deref(), &path, body).await
        }
        Action::Term { action } => {
            let (origin, token) = management_target(&base, cli.data_dir.as_deref()).with_context(
                || "未找到本机控制令牌，请先启动 ModelCat 桌面应用或执行 modelcat start",
            )?;
            channel_node::term_cli::run(&origin, &token, action).await
        }
        Action::LaunchAgy {
            dir,
            model,
            terminal,
            print_only,
        } => {
            let api_key = match fs::read_to_string(
                PathBuf::from(state::data_dir()).join("local-api.token"),
            ) {
                Ok(raw) if !raw.trim().is_empty() => raw.trim().to_owned(),
                _ => {
                    let response =
                        management_rpc(&base, cli.data_dir.as_deref(), "/api/local-key", None)
                            .await?;
                    response["key"]
                        .as_str()
                        .context("node did not return a local gateway key")?
                        .to_owned()
                }
            };
            let plan = channel_node::agy_launcher::build_launch_plan(
                dir,
                &base,
                &api_key,
                model.as_deref(),
                &[],
            )?;
            if *print_only {
                println!("{}", plan.shell_command);
                return Ok(());
            }
            let target_terminal = match terminal {
                Some(raw) => raw.parse::<channel_node::agy_launcher::TerminalApp>()?,
                None => {
                    let detected = channel_node::agy_launcher::detect_terminals();
                    channel_node::agy_launcher::default_preferred_terminal(&detected)
                }
            };
            let launchers_dir = PathBuf::from(state::data_dir()).join("launchers");
            channel_node::agy_launcher::launch_in_terminal(
                target_terminal,
                &plan,
                &launchers_dir,
            )?;
            println!(
                "Launched Antigravity in {} for {}",
                target_terminal.display_name(),
                plan.project_dir
            );
            Ok(())
        }
        Action::OfferList => {
            let snapshot =
                management_rpc(&base, cli.data_dir.as_deref(), "/api/status", None).await?;
            ensure!(
                snapshot["quote_candidates"].is_array(),
                "update the workspace node for quote catalog support"
            );
            println!(
                "{}",
                serde_json::json!({
                    "models": snapshot["quote_candidates"],
                    "references": snapshot["reference_prices"],
                    "saved": snapshot["config"]["offers"],
                })
            );
            Ok(())
        }
        Action::OfferSave {
            model,
            upstream,
            input,
            output,
        } => {
            let edit = serde_json::json!([{
                "model": model,
                "upstream": upstream,
                "input": input,
                "output": output,
            }]);
            print_response(&base, cli.data_dir.as_deref(), "/api/quotes/save", Some(edit)).await
        }
        Action::Quotes { models } => {
            let selection = if models.is_empty() {
                serde_json::json!({})
            } else {
                serde_json::json!({"models": models})
            };
            println!(
                "{}",
                management_rpc(
                    &base,
                    cli.data_dir.as_deref(),
                    "/api/quotes/submit",
                    Some(selection),
                )
                .await?
            );
            Ok(())
        }
        Action::Probe { model } => {
            println!(
                "{}",
                management_rpc(
                    &base,
                    cli.data_dir.as_deref(),
                    "/api/probe",
                    Some(serde_json::json!({"model": model})),
                )
                .await?
            );
            Ok(())
        }
        Action::Pause | Action::Resume => {
            management_rpc(
                &base,
                cli.data_dir.as_deref(),
                "/api/pause",
                Some(serde_json::json!({"paused": matches!(action, Action::Pause)})),
            )
            .await?;
            println!("State updated; running requests are allowed to drain.");
            Ok(())
        }
        Action::Autostart { action } => autostart(&cli.bind, action == "enable"),
        Action::Update {
            check,
            yes,
            manifest_url,
        } => run_update_cli(&base, *check, *yes, manifest_url.as_deref()).await,
        Action::AddUpstream {
            name,
            base_url,
            key_file,
            allow_loopback_http,
        } => {
            let _profile_lock = lock_profile()?;
            ensure!(
                !healthy(&base).await,
                "stop the node before adding a direct upstream"
            );
            channel_node::accounts::validate_custom_base(base_url, *allow_loopback_http)?;
            let key = fs::read_to_string(key_file)?.trim().to_string();
            ensure!(!key.is_empty(), "empty upstream key");
            let app = App::open().await?;
            app.persist_credential(
                asale_client_core::cli_import::CliCred {
                    provider: "custom".into(),
                    access_token: key,
                    refresh_token: None,
                    expires_at: None,
                    account_hint: Some(name.clone()),
                    plan: None,
                    upstream_account_id: None,
                },
                "api_key",
                Some(base_url.clone()),
            )
            .await?;
            println!("Upstream added; configure a custom model offer before starting.");
            Ok(())
        }
    }
}
