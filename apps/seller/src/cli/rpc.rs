#[cfg(feature = "desktop")]
use crate::vm;
use anyhow::{ensure, Result};
use channel_node::state;
use std::{fs, path::{Path, PathBuf}, time::Duration};

pub(super) async fn healthy(base: &str) -> bool {
    reqwest::Client::new()
        .get(format!("{base}/healthz"))
        .timeout(Duration::from_secs(1))
        .send()
        .await
        .ok()
        .is_some_and(|r| r.status().is_success())
}

pub(super) fn read_token() -> Result<String> {
    Ok(
        fs::read_to_string(PathBuf::from(state::data_dir()).join("control.token"))?
            .trim()
            .to_string(),
    )
}

pub(super) async fn rpc(
    base: &str,
    path: &str,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value> {
    rpc_authenticated(base, path, body, &read_token()?).await
}

pub(super) async fn management_rpc(
    base: &str,
    _directory: Option<&Path>,
    path: &str,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value> {
    let (origin, token) = management_target(base, _directory)?;
    rpc_authenticated(&origin, path, body, &token).await
}

pub(super) fn management_target(base: &str, _directory: Option<&Path>) -> Result<(String, String)> {
    // Local Host Mode (V0.1 default): prefer local control.token directly with zero VM dependency.
    if let Ok(token) = read_token() {
        return Ok((base.to_owned(), token));
    }
    #[cfg(feature = "desktop")]
    if base == "http://127.0.0.1:19701" {
        if let Ok(Some(connection)) = vm::workspace_connection(_directory) {
            return Ok(connection);
        }
    }
    Ok((base.to_owned(), read_token()?))
}

pub(super) async fn print_response(
    base: &str,
    directory: Option<&Path>,
    endpoint: &str,
    payload: Option<serde_json::Value>,
) -> Result<()> {
    let (origin, token) = management_target(base, directory)?;
    let mut response = management_request(&origin, endpoint, payload, &token).await?;
    if !response.status().is_success() {
        let status = response.status();
        let details = response
            .json::<serde_json::Value>()
            .await
            .unwrap_or_default();
        anyhow::bail!(
            "{status} {}",
            details["error"].as_str().unwrap_or("request failed")
        );
    }
    use std::io::Write;
    while let Some(chunk) = response.chunk().await? {
        let mut stdout = std::io::stdout().lock();
        stdout.write_all(&chunk)?;
        stdout.flush()?;
    }
    println!();
    Ok(())
}

async fn management_request(
    base: &str,
    path: &str,
    body: Option<serde_json::Value>,
    token: &str,
) -> Result<reqwest::Response> {
    let http = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let req = if let Some(body) = body {
        http.post(format!("{base}{path}")).json(&body)
    } else {
        http.get(format!("{base}{path}"))
    };
    let timeout_secs = if path == "/api/inference/test" {
        600
    } else if path.ends_with("/test") {
        60
    } else {
        30
    };
    Ok(req
        .bearer_auth(token)
        .timeout(Duration::from_secs(timeout_secs))
        .send()
        .await?)
}

pub(super) async fn rpc_authenticated(
    base: &str,
    path: &str,
    body: Option<serde_json::Value>,
    token: &str,
) -> Result<serde_json::Value> {
    let response = management_request(base, path, body, token).await?;
    let status = response.status();
    let value: serde_json::Value = response.json().await?;
    ensure!(
        status.is_success(),
        "{}",
        value["error"].as_str().unwrap_or("node request failed")
    );
    Ok(value)
}
