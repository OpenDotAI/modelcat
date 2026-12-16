use super::rpc::healthy;
use anyhow::Result;
use channel_node::{config::Config, state};
use std::{io::IsTerminal, path::PathBuf};

pub(super) fn require_cli_update_confirmation(assume_yes: bool, is_tty: bool) -> Result<bool> {
    if assume_yes {
        return Ok(false);
    }
    if !is_tty {
        anyhow::bail!("非交互终端请添加 --yes 确认更新");
    }
    Ok(true)
}

async fn read_saved_upstream_proxy() -> Option<String> {
    let db_path = PathBuf::from(state::data_dir()).join("node.db");
    if !db_path.is_file() {
        return None;
    }
    let store = asale_client_core::store::LocalStore::open(&db_path.display().to_string())
        .await
        .ok()?;
    let cfg_str = store.get_setting("node.config").await.ok()??;
    let cfg = serde_json::from_str::<Config>(&cfg_str).ok()?;
    let trimmed = cfg.upstream_proxy.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

pub(super) async fn run_update_cli(
    base: &str,
    check_only: bool,
    assume_yes: bool,
    manifest_url: Option<&str>,
) -> Result<()> {
    let upstream_proxy = read_saved_upstream_proxy().await;
    let check_options = channel_node::updater::CheckOptions {
        upstream_proxy: upstream_proxy.clone(),
    };
    let report =
        channel_node::updater::check_for_update_report(manifest_url, &check_options).await;
    if let Some(err) = report.error {
        anyhow::bail!("{err}");
    }
    let current = format!("v{}", report.current_version.trim_start_matches('v'));
    let latest = report
        .latest_version
        .as_deref()
        .map(|v| format!("v{}", v.trim_start_matches('v')))
        .unwrap_or_else(|| "未知".to_owned());

    println!("当前版本：{current}（{}）", report.target);
    println!("最新版本：{latest}");
    let clean_notes = channel_node::updater::sanitize_terminal_text(report.notes.trim());
    if !clean_notes.trim().is_empty() {
        println!("\n更新说明：\n{}", clean_notes.trim());
    }

    if !report.platform_supported {
        if check_only {
            println!("\n当前平台暂未发布更新包。");
            return Ok(());
        }
        anyhow::bail!("当前平台暂未发布更新包");
    }

    if !report.update_available {
        println!("\n当前已是最新版本。");
        return Ok(());
    }

    if check_only {
        println!("\n发现新版本 {latest}，可运行 `modelcat update` 进行更新。");
        return Ok(());
    }

    if !report.can_apply {
        anyhow::bail!(
            "{}",
            report
                .cannot_apply_reason
                .unwrap_or_else(|| "当前安装环境不支持原地更新".to_owned())
        );
    }

    if require_cli_update_confirmation(assume_yes, std::io::stdin().is_terminal())? {
        use std::io::Write;
        print!("\n是否立即下载、校验并更新至 {latest}？[y/N] ");
        std::io::stdout().flush()?;
        let mut answer = String::new();
        std::io::stdin().read_line(&mut answer)?;
        let normalized = answer.trim().to_ascii_lowercase();
        if !matches!(normalized.as_str(), "y" | "yes") {
            println!("已取消更新。");
            return Ok(());
        }
    }

    println!("\n正在下载并校验更新包…");
    let options = channel_node::updater::ApplyOptions {
        expected_version: report.latest_version.clone(),
        expected_sha256: report.asset_sha256.clone(),
        verify_codesign: true,
        upstream_proxy,
    };
    let outcome = channel_node::updater::apply_update(manifest_url, options).await?;
    let updated_label = format!("v{}", outcome.updated_to.trim_start_matches('v'));
    println!("更新成功：已安装 {updated_label}。");
    match outcome.restart_target {
        channel_node::updater::RestartTarget::MacApp(_) => {
            println!("如 ModelCat 正在运行，请重启应用以加载新版本。");
        }
        channel_node::updater::RestartTarget::Binary(_) => {
            if healthy(base).await {
                println!("检测到后台服务正在运行，请执行 `modelcat restart` 使新版本生效。");
            }
        }
    }
    Ok(())
}
