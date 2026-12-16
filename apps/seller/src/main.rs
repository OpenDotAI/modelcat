mod cli;
#[cfg(feature = "desktop")]
mod codex_login;
#[cfg(feature = "desktop")]
mod desktop;
#[cfg(unix)]
mod tool_api;
#[cfg(feature = "desktop")]
mod vm;

#[cfg(feature = "desktop")]
pub(crate) use cli::ToolAction;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    cli::run().await
}
