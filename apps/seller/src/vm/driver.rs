use super::{
    management_token, remember_workspace_root, saved_resources, workspace_host_port,
    RuntimeHealth, CONFIG, CONFIG_OVERRIDE, PREPARE_TOOL, START_NODE, TOOL,
};
use anyhow::{ensure, Context, Result};
use std::{
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
};

#[derive(Clone)]
pub(super) struct Driver {
    pub(super) root: PathBuf,
    pub(super) runtime: PathBuf,
}

impl Driver {
    pub(super) fn command(&self) -> Command {
        let mut command = Command::new(self.runtime.join("lima/bin/limactl"));
        command
            // Finder-launched Lima resolves its current directory before reading LIMA_HOME.
            .current_dir("/")
            .env("HOME", self.root.join("host-home"))
            .env("LIMA_HOME", self.root.join("lima"))
            .env("XDG_CACHE_HOME", self.root.join("cache"))
            .env("TMPDIR", self.root.join("tmp"))
            .env_remove("SSH_AUTH_SOCK")
            .env_remove("LIMA_AUTOSTART_IDENTIFIER");
        command
    }

    pub(super) fn call(&self, args: &[&str]) -> Result<Output> {
        let output = self
            .command()
            .args(args)
            .output()
            .context("无法运行工作区服务")?;
        self.check_output(args[0], output)
    }

    fn check_output(&self, action: &str, output: Output) -> Result<Output> {
        if !output.status.success() {
            std::fs::write(self.root.join("vm-error.log"), &output.stderr)?;
            anyhow::bail!(
                "工作区操作 {} 失败：{}。详细信息：{}",
                action,
                String::from_utf8_lossy(&output.stderr)
                    .chars()
                    .take(1200)
                    .collect::<String>(),
                self.root.join("vm-error.log").display()
            );
        }
        Ok(output)
    }

    pub(super) fn start_monitor(&self) {
        let args = [
            "shell",
            "modelcat",
            "--",
            "sh",
            "-c",
            include_str!("../../vm-usage.sh"),
            "modelcat-monitor",
            include_str!("../../vm-monitor.py"),
        ];
        if let Err(error) = self.call(&args) {
            eprintln!("无法启动资源监控：{error:#}");
        }
    }

    fn start_node(&self, stage: &str) -> Result<()> {
        // Loopback in the node is the VM. Resolve the Mac endpoint inside Lima.
        let mut proxy = asale_client_core::http::auto_proxy().unwrap_or_default();
        if let Ok(mut url) = reqwest::Url::parse(&proxy) {
            let local = match url.host_str() {
                Some(host) => {
                    host.eq_ignore_ascii_case("localhost")
                        || host
                            .trim_matches(['[', ']'])
                            .parse::<std::net::IpAddr>()
                            .is_ok_and(|ip| ip.is_loopback())
                }
                None => false,
            };
            if local {
                let hosts = self.call(&[
                    "shell",
                    "modelcat",
                    "--",
                    "getent",
                    "ahostsv4",
                    "host.lima.internal",
                ])?;
                let hosts = std::str::from_utf8(&hosts.stdout)?;
                let ip: std::net::Ipv4Addr = hosts
                    .split_whitespace()
                    .next()
                    .context("无法解析工作区的 Mac 代理地址")?
                    .parse()?;
                url.set_ip_host(ip.into())
                    .map_err(|_| anyhow::anyhow!("无法设置工作区代理"))?;
                proxy = url.into();
            }
        }
        let mut node = self
            .command()
            .args([
                "shell",
                "modelcat",
                "--",
                "sh",
                "-c",
                START_NODE,
                "modelcat-start-node",
                stage,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        // A proxy URL may contain credentials. Keep it out of command arguments and logs.
        let write = writeln!(
            node.stdin.take().context("无法传递代理设置")?,
            "{proxy}"
        );
        self.check_output("shell", node.wait_with_output()?)?;
        write?;
        Ok(())
    }

    pub(super) fn start(&self, was_running: bool, report: impl Fn(&str)) -> Result<tauri::Url> {
        let has_disk = self.root.join("lima/modelcat/disk").is_file();
        report(if has_disk {
            "正在启动工作区…"
        } else {
            "正在下载首次启动所需的工作区镜像…"
        });
        let file = self.root.join("modelcat.yaml");
        let config = CONFIG.replace(
            "hostPort: 19701",
            &format!("hostPort: {}", workspace_host_port()),
        );
        std::fs::write(&file, config)?;
        // Apply the bootstrap network policy to existing workspaces on restart as well.
        let config_dir = self.root.join("lima/_config");
        std::fs::create_dir_all(&config_dir)?;
        let mut overrides = CONFIG_OVERRIDE.to_owned();
        if let Some(limits) = saved_resources(&self.root)? {
            if !was_running {
                overrides.push_str(&format!(
                    "\ncpus: {}\nmemory: {}GiB\ndisk: {}GiB\n",
                    limits.cpus, limits.memory_gib, limits.disk_gib
                ));
            } else if let Ok(previous) =
                std::fs::read_to_string(config_dir.join("override.yaml"))
            {
                for line in previous.lines().filter(|l| {
                    ["cpus:", "memory:", "disk:"]
                        .iter()
                        .any(|k| l.starts_with(k))
                }) {
                    overrides.push_str(&format!("\n{line}\n"));
                }
            }
        }
        std::fs::write(config_dir.join("override.yaml"), overrides)?;
        let exists = self.root.join("lima/modelcat/lima.yaml").exists();
        let timeout = if has_disk { "--timeout=3m" } else { "--timeout=15m" };
        if exists {
            self.call(&["start", "--tty=false", timeout, "modelcat"])?;
        } else {
            self.call(&[
                "start",
                "--tty=false",
                timeout,
                "--name=modelcat",
                file.to_str().context("目录名称无法编码")?,
            ])?;
        }
        report("正在载入工作区…");
        let stage = self.call(&[
            "shell",
            "modelcat",
            "--",
            "mktemp",
            "-d",
            "/tmp/modelcat.XXXXXXXXXX",
        ])?;
        let stage = String::from_utf8(stage.stdout)?;
        let stage = stage.trim();
        ensure!(
            stage.strip_prefix("/tmp/modelcat.").is_some_and(|suffix| {
                suffix.len() == 10 && suffix.bytes().all(|byte| byte.is_ascii_alphanumeric())
            }),
            "工作区返回了异常临时目录"
        );
        let binary =
            if cfg!(debug_assertions) && std::env::var_os("MODELCAT_OAUTH_PREVIEW").is_some() {
                self.runtime.join("oauth-preview/modelcat")
            } else {
                self.runtime.join("guest/modelcat")
            };
        self.call(&[
            "copy",
            binary.to_str().context("程序路径无法编码")?,
            &format!("modelcat:{stage}/modelcat"),
        ])?;
        report("正在准备工作区…");
        self.start_node(stage)?;
        self.start_monitor();
        if !was_running {
            report("正在检查自启动工具…");
            self.autostart_tools();
        }
        report("正在验证本地连接…");
        let url = self.management_url()?;
        let token = management_token(&url)?;
        tokio::runtime::Runtime::new()?.block_on(async {
            let http = reqwest::Client::builder().no_proxy().build()?;
            let health = url.join("api/status")?;
            for _ in 0..60 {
                if http
                    .get(health.clone())
                    .bearer_auth(token)
                    .timeout(std::time::Duration::from_secs(1))
                    .send()
                    .await
                    .is_ok_and(|r| r.status().is_success())
                {
                    return Ok(());
                }
                tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            }
            anyhow::bail!(
                "工作区已启动，但管理接口尚未连接。请检查 {port} 端口是否被占用",
                port = workspace_host_port()
            )
        })?;
        Ok(url)
    }

    pub(super) fn management_url(&self) -> Result<tauri::Url> {
        let output = self.call(&[
            "shell",
            "modelcat",
            "--",
            "sudo",
            "-n",
            "docker",
            "exec",
            "modelcat-node",
            "modelcat",
            "url",
        ])?;
        let guest: tauri::Url = String::from_utf8(output.stdout)?.trim().parse()?;
        ensure!(
            guest.scheme() == "http"
                && guest.host_str() == Some("127.0.0.1")
                && guest.port() == Some(19700)
                && guest.username().is_empty()
                && guest.password().is_none()
                && guest.path() == "/"
                && guest.query().is_none(),
            "工作区返回了异常管理地址"
        );
        let mut url = guest;
        let port = workspace_host_port();
        url.set_port(Some(port))
            .map_err(|_| anyhow::anyhow!("无法配置本地连接端口"))?;
        Ok(url)
    }

    pub(super) fn open_workspace(
        &self,
        default: &Path,
        was_running: bool,
        report: impl Fn(&str),
    ) -> Result<tauri::Url> {
        let url = self.start(was_running, report)?;
        remember_workspace_root(default, &self.root)?;
        Ok(url)
    }

    pub(super) fn tool(&self, action: &str, tool: &str, extra: &[&str]) -> Result<String> {
        ensure!(
            channel_node::tool_config::TOOLS.contains(&tool),
            "unknown tool {tool}"
        );
        let mut args = vec![
            "shell",
            "modelcat",
            "--",
            "sh",
            "-c",
            TOOL,
            "modelcat-tool",
            action,
            tool,
        ];
        args.extend(extra);
        Ok(String::from_utf8(self.call(&args)?.stdout)?)
    }

    pub(super) fn launch_tool(&self, tool: &str, action: &str) -> Result<()> {
        self.launch_tool_progress(tool, action, |_| {})
    }

    pub(super) fn launch_tool_progress(
        &self,
        tool: &str,
        action: &str,
        report: impl Fn(&str),
    ) -> Result<()> {
        report("正在检查工作目录和可用资源");
        let stage = self.tool("stage", tool, &[])?;
        let stage = stage.trim();
        if stage.is_empty() {
            report("正在启动工具并检查版本");
            self.tool(action, tool, &[])?;
            return Ok(());
        }
        ensure!(
            stage.strip_prefix("/tmp/modelcat-tool.").is_some_and(|suffix| {
                suffix.len() == 10 && suffix.bytes().all(|byte| byte.is_ascii_alphanumeric())
            }),
            "invalid tool staging directory"
        );
        let result = (|| {
            report("正在准备安装文件（首次使用需要下载）");
            let payload = self.tool_assets(tool)?;
            report("正在将安装文件传入工作区");
            let program_kib = payload.join(tool).metadata()?.len().div_ceil(1024);
            let base_file = payload.join("ubuntu-base.tar.gz");
            // Our pinned Ubuntu base is a single gzip member below 4 GiB.
            use std::io::{Read, Seek, SeekFrom};
            let mut archive = std::fs::File::open(&base_file)?;
            archive.seek(SeekFrom::End(-4))?;
            let mut length = [0u8; 4];
            archive.read_exact(&mut length)?;
            let base_kib = (archive.metadata()?.len()
                + u64::from(u32::from_le_bytes(length)))
            .div_ceil(1024);
            let base_needed = self.tool(
                "install-space",
                tool,
                &[&program_kib.to_string(), &base_kib.to_string()],
            )?;
            let mut files = vec![(tool, "program")];
            if base_needed.trim() == "base" {
                files.push(("ubuntu-base.tar.gz", "ubuntu-base.tar.gz"));
            }
            for (source, name) in files {
                let source = payload.join(source);
                self.call(&[
                    "copy",
                    source.to_str().context("invalid tool path")?,
                    &format!("modelcat:{stage}/{name}"),
                ])?;
            }
            report("正在安装并检查工具版本");
            self.tool(action, tool, &[stage])?;
            Ok(())
        })();
        if result.is_err() {
            let _ = self.call(&["shell", "modelcat", "--", "rm", "-rf", "--", stage]);
        }
        result
    }

    fn tool_assets(&self, tool: &str) -> Result<PathBuf> {
        let prepared = self.runtime.join("tools");
        if prepared.join(tool).is_file() && prepared.join("ubuntu-base.tar.gz").is_file() {
            return Ok(prepared);
        }
        let directory = self.root.join("tool-assets");
        let output = Command::new("/bin/sh")
            .args(["-c", PREPARE_TOOL, "modelcat-prepare-vm-tools", tool])
            .env("MODELCAT_TOOL_DATA", &directory)
            .env("HOME", self.root.join("host-home"))
            .env("TMPDIR", self.root.join("tmp"))
            .output()
            .context("无法准备工具运行文件")?;
        ensure!(
            output.status.success(),
            "准备 {tool} 运行文件失败：{}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
        Ok(directory)
    }

    fn autostart_tools(&self) {
        for tool in channel_node::tool_config::TOOLS {
            let result = (|| -> Result<()> {
                let status =
                    serde_json::from_str::<serde_json::Value>(&self.tool("status", tool, &[])?)?;
                if status["autostart"] == true {
                    self.launch_tool(tool, "start")?;
                }
                Ok(())
            })();
            if let Err(error) = result {
                eprintln!("Could not start {tool}: {error}");
            }
        }
    }

    pub(super) fn is_running(&self) -> Result<bool> {
        let output = self.call(&["list", "--format", "{{.Status}}", "modelcat"])?;
        Ok(String::from_utf8(output.stdout)?.trim() == "Running")
    }

    async fn bounded_call(
        &self,
        args: &[&str],
        seconds: u64,
        timeout_message: &str,
    ) -> Result<Output> {
        let mut command = tokio::process::Command::from(self.command());
        command.args(args).kill_on_drop(true);
        let output = tokio::time::timeout(
            std::time::Duration::from_secs(seconds),
            command.output(),
        )
        .await
        .map_err(|_| anyhow::anyhow!("{timeout_message}"))?
        .context("无法运行工作区服务")?;
        self.check_output(args[0], output)
    }

    async fn probe(&self, args: &[&str]) -> Result<Output> {
        self.bounded_call(args, 12, "检查工作区状态超时，请重试").await
    }

    async fn instance_status(&self) -> Result<String> {
        let format = r#"{{if eq .Name "modelcat"}}{{.Status}}{{end}}"#;
        let output = self.probe(&["list", "--format", format]).await?;
        Ok(String::from_utf8(output.stdout)?.trim().to_owned())
    }

    pub(super) async fn inspect_running(&self) -> Result<bool> {
        Ok(self.instance_status().await? == "Running")
    }

    pub(super) async fn inspect_health(&self) -> RuntimeHealth {
        let mut health = RuntimeHealth::default();
        match self.inspect_running().await {
            Ok(false) => {
                health.vm_running = Some(false);
                health.agent_running = Some(false);
                health.docker_ready = Some(false);
                health.node_running = Some(false);
                return health;
            }
            Ok(true) => health.vm_running = Some(true),
            Err(_) => {
                health.issue = Some("无法读取工作区状态，请检查工作区目录访问权限");
                return health;
            }
        }

        let check = r#"
if ! sudo -n docker info --format '{{.ServerVersion}}' >/dev/null 2>&1; then
    printf '%s\n' docker-unavailable
    exit 0
fi
sudo -n docker ps --format '{{.Names}}'
"#;
        match self
            .probe(&["shell", "modelcat", "--", "sh", "-c", check])
            .await
        {
            Ok(output) => match String::from_utf8_lossy(&output.stdout).trim() {
                "docker-unavailable" => {
                    health.docker_ready = Some(false);
                    health.issue = Some("工作区服务未就绪");
                }
                names => {
                    health.docker_ready = Some(true);
                    health.node_running = Some(names.lines().any(|name| name == "modelcat-node"));
                    health.agent_running = Some(names.lines().any(|name| {
                        matches!(name, "modelcat-tool-claude" | "modelcat-tool-codex")
                    }));
                }
            },
            Err(_) => health.issue = Some("无法连接工作区检查服务状态"),
        }
        health
    }

    pub(super) async fn shutdown(&self) -> Result<()> {
        if self.root.join("lima/modelcat/lima.yaml").is_file() && self.inspect_running().await? {
            self.bounded_call(
                &[
                    "shell",
                    "modelcat",
                    "--",
                    "sh",
                    "-c",
                    r#"
set -eu
if ! command -v docker >/dev/null || ! sudo -n systemctl is-active --quiet docker; then
    exit 0
fi
node=$(sudo -n docker ps --quiet --filter 'name=^/modelcat-node$')
if [ -n "$node" ]; then
    sudo -n docker stop --timeout -1 "$node" >/dev/null
    exit_code=$(sudo -n docker inspect --format '{{.State.ExitCode}}' "$node")
    if [ "$exit_code" -ne 0 ]; then
        printf 'ModelCat node exited with code %s during shutdown\n' "$exit_code" >&2
        exit 1
    fi
fi
"#,
                ],
                90,
                "节点仍在处理请求。工作区仍在运行，请稍后重试停止",
            )
            .await?;
        }
        self.stop_if_running().await
    }

    pub(super) async fn stop_if_running(&self) -> Result<()> {
        if self.root.join("lima/modelcat/lima.yaml").is_file()
            && self.instance_status().await? != "Stopped"
        {
            self.bounded_call(&["stop", "--tty=false", "modelcat"], 90, "停止工作区超时")
                .await?;
            let status = self.instance_status().await?;
            ensure!(
                status == "Stopped",
                "无法确认工作区是否已停止，当前状态：{status}"
            );
        }
        Ok(())
    }

    #[cfg(test)]
    pub(super) fn node_started_at(&self) -> Result<Vec<u8>> {
        let output = self.call(&[
            "shell",
            "modelcat",
            "--",
            "sudo",
            "-n",
            "docker",
            "inspect",
            "--format",
            "{{.State.StartedAt}}",
            "modelcat-node",
        ])?;
        Ok(output.stdout)
    }
}
