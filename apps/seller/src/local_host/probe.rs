use super::mode::{is_loopback_host, read_local_control_token};
use anyhow::{anyhow, bail, ensure, Result};
use std::{net::SocketAddr, sync::Arc, time::Duration};

pub(super) fn loopback_http_client(timeout: Duration) -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .build()?)
}

fn remote_http_client(base_url: &str, timeout: Duration) -> Result<reqwest::Client> {
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout);
    if reqwest::Url::parse(base_url)
        .ok()
        .and_then(|u| u.host_str().map(is_loopback_host))
        .unwrap_or(false)
    {
        builder = builder.no_proxy();
    }
    Ok(builder.build()?)
}

pub(super) async fn verify_remote_target(base_url: &str, token: Option<&str>) -> Result<()> {
    let token = token
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("请输入远程节点的管理令牌（control.token）"))?;
    let http = remote_http_client(base_url, Duration::from_secs(5))?;
    let url = format!("{}/api/status", base_url.trim_end_matches('/'));
    let resp = http.get(url).bearer_auth(token).send().await.map_err(|e| {
        if e.is_timeout() {
            anyhow!("连接远程节点超时，请检查地址、端口或防火墙设置")
        } else {
            anyhow!("无法连接到远程节点，请检查地址、HTTPS 证书或服务状态")
        }
    })?;
    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        bail!("远程节点认证失败，请检查管理令牌");
    }
    if !status.is_success() {
        bail!(
            "远程节点返回异常状态（HTTP {}），请确认该地址为有效的 ModelCat 节点",
            status.as_u16()
        );
    }
    let payload = resp
        .json::<serde_json::Value>()
        .await
        .map_err(|_| anyhow!("远程节点响应格式异常，请确认该地址为 ModelCat 节点"))?;
    ensure!(
        payload.is_object()
            && (payload.get("version").is_some() || payload.get("runtime").is_some()),
        "远程节点响应格式异常，请确认该地址为 ModelCat 节点"
    );
    Ok(())
}

pub(super) enum LocalNodeProbe {
    NotFound,
    Ready { origin: String, token: String },
    NotPaused { addr: SocketAddr },
}

pub(super) async fn probe_local_channel_node(addr: SocketAddr) -> LocalNodeProbe {
    if addr.port() == 0 {
        return LocalNodeProbe::NotFound;
    }
    let origin = format!("http://{addr}");
    let Ok(http) = loopback_http_client(Duration::from_secs(1)) else {
        return LocalNodeProbe::NotFound;
    };
    let Ok(health) = http.get(format!("{origin}/healthz")).send().await else {
        return LocalNodeProbe::NotFound;
    };
    if !health.status().is_success() {
        return LocalNodeProbe::NotFound;
    }
    let Ok(health_json) = health.json::<serde_json::Value>().await else {
        return LocalNodeProbe::NotFound;
    };
    if health_json["ok"] != true || health_json["name"] != "channel-node" {
        return LocalNodeProbe::NotFound;
    }
    let Some(token) = read_local_control_token() else {
        return LocalNodeProbe::NotFound;
    };
    let Ok(status) = http
        .get(format!("{origin}/api/status"))
        .bearer_auth(&token)
        .send()
        .await
    else {
        return LocalNodeProbe::NotFound;
    };
    if !status.status().is_success() {
        return LocalNodeProbe::NotFound;
    }
    let Ok(status_json) = status.json::<serde_json::Value>().await else {
        return LocalNodeProbe::NotFound;
    };
    if status_json["config"]["paused"].as_bool() != Some(true) {
        return LocalNodeProbe::NotPaused { addr };
    }
    LocalNodeProbe::Ready { origin, token }
}

pub(super) struct RunningLocalHost {
    pub(super) app: Arc<crate::state::App>,
    pub(super) configured_bind: String,
    pub(super) actual_bind: String,
    pub(super) origin: String,
    pub(super) token: String,
    pub(super) handle: tokio::task::JoinHandle<()>,
    pub(super) gateway_handle: tokio::task::JoinHandle<()>,
    pub(super) pricing_handle: tokio::task::JoinHandle<()>,
    pub(super) warmup_handle: tokio::task::JoinHandle<()>,
    pub(super) egress_warmup_handle: tokio::task::JoinHandle<()>,
    pub(super) stop_traffic: Option<tokio::sync::oneshot::Sender<()>>,
    pub(super) traffic_handle: tokio::task::JoinHandle<Result<()>>,
}

pub(super) async fn stop_running_server(mut srv: RunningLocalHost) {
    srv.pricing_handle.abort();
    srv.egress_warmup_handle.abort();
    srv.warmup_handle.abort();
    srv.gateway_handle.abort();
    let _ = srv.gateway_handle.await;
    // gateway_handle was aborted above, so mark the gateway connection drained before
    // triggering App::drain(); otherwise drain() spins until timeout waiting for gateway.
    srv.app.runtime.write().await.connection = "drained".into();
    srv.app.shutdown_requested.notify_one();
    let mut handle = srv.handle;
    if tokio::time::timeout(Duration::from_secs(1), &mut handle)
        .await
        .is_err()
    {
        handle.abort();
        let _ = handle.await;
    }
    srv.app.embedded_terminals.shutdown_all();
    srv.app.shutdown_cat_relays();
    if let Some(stop_tx) = srv.stop_traffic.take() {
        let _ = stop_tx.send(());
    }
    let _ = tokio::time::timeout(Duration::from_secs(1), srv.traffic_handle).await;
}
