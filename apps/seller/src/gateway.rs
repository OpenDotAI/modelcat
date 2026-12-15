use crate::{
    config::Binding,
    runner::{self, SignedJob},
    state::{now, App},
};
use anyhow::{ensure, Result};
use asale_client_core::protocol::Envelope;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Arc, time::Duration};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{
        client::IntoClientRequest,
        http::HeaderValue,
        protocol::WebSocketConfig,
        Message,
    },
};

fn same_binding(a: &Binding, b: &Binding) -> bool {
    a.node_id == b.node_id
        && a.gateway_url == b.gateway_url
        && a.node_secret == b.node_secret
}

pub async fn supervise(app: Arc<App>) {
    let mut backoff = 1;
    loop {
        if app.stopping.load(std::sync::atomic::Ordering::SeqCst) {
            app.runtime.write().await.connection = "drained".into();
            return;
        }
        let binding = app.binding.read().await.clone();
        let Some(binding) = binding else {
            {
                let mut rt = app.runtime.write().await;
                rt.connection = "unbound".into();
                rt.connected_at = 0;
                rt.connecting_since = 0;
                rt.retry_at = 0;
                rt.last_error.clear();
            }
            #[cfg(test)]
            let unbound_wait = Duration::from_secs(1);
            #[cfg(not(test))]
            let unbound_wait = Duration::from_secs(30);
            tokio::select! {
                _ = tokio::time::sleep(unbound_wait) => {}
                _ = app.private_offers_changed.notified() => {}
                _ = app.network_stop.notified() => {}
            }
            continue;
        };
        {
            let mut rt = app.runtime.write().await;
            rt.connection = "connecting".into();
            rt.connecting_since = now();
            rt.retry_at = 0;
            rt.last_error.clear();
        }
        let result = connect(app.clone(), &binding).await;
        if app.stopping.load(std::sync::atomic::Ordering::SeqCst) {
            app.runtime.write().await.connection = "drained".into();
            return;
        }
        let current_binding = app.binding.read().await.clone();
        if current_binding.is_none() {
            let mut rt = app.runtime.write().await;
            rt.connection = "unbound".into();
            rt.connected_at = 0;
            rt.connecting_since = 0;
            rt.retry_at = 0;
            rt.last_error.clear();
            backoff = 1;
            continue;
        }
        if !current_binding.as_ref().is_some_and(|b| same_binding(b, &binding)) {
            backoff = 1;
            continue;
        }
        {
            let mut rt = app.runtime.write().await;
            rt.connection = "reconnecting".into();
            rt.retry_at = now() + backoff as i64;
            if result.is_err() {
                rt.last_error =
                    "请检查网络和平台绑定".into();
            }
        }
        let woke_early = tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(backoff)) => false,
            _ = app.network_stop.notified() => true,
            _ = app.private_offers_changed.notified() => true,
        };
        if app.stopping.load(std::sync::atomic::Ordering::SeqCst) {
            app.runtime.write().await.connection = "drained".into();
            return;
        }
        if woke_early {
            let latest = app.binding.read().await.clone();
            if !latest.as_ref().is_some_and(|b| same_binding(b, &binding)) {
                backoff = 1;
                continue;
            }
        }
        backoff = (backoff * 2).min(15);
        if result.is_ok() {
            backoff = 1;
        }
    }
}
const GATEWAY_WRITE_TIMEOUT: Duration = Duration::from_secs(15);

async fn send_ws_message<S>(writer: &mut S, msg: Message) -> Result<()>
where
    S: futures_util::Sink<Message, Error = tokio_tungstenite::tungstenite::Error> + Unpin,
{
    tokio::time::timeout(GATEWAY_WRITE_TIMEOUT, writer.send(msg))
        .await
        .map_err(|_| anyhow::anyhow!("GW write timeout"))??;
    Ok(())
}

async fn send_envelope_direct<S>(app: &App, writer: &mut S, event: &Envelope) -> Result<()>
where
    S: futures_util::Sink<Message, Error = tokio_tungstenite::tungstenite::Error> + Unpin,
{
    let data = serde_json::to_string(event)?;
    app.runtime.write().await.gw_bytes_out += data.len() as u64;
    send_ws_message(writer, Message::Text(data)).await
}

async fn drive_gateway_session<W, R>(
    app: Arc<App>,
    binding: &Binding,
    writer: &mut W,
    reader: &mut R,
    discover_ip: bool,
    out: mpsc::Sender<Envelope>,
    mut rx: mpsc::Receiver<Envelope>,
) -> Result<()>
where
    W: futures_util::Sink<Message, Error = tokio_tungstenite::tungstenite::Error> + Unpin,
    R: futures_util::Stream<
            Item = std::result::Result<Message, tokio_tungstenite::tungstenite::Error>,
        > + Unpin,
{
    let ip_lookup = discover_public_ip();
    tokio::pin!(ip_lookup);
    let mut lookup_pending = discover_ip;
    let mut public_ip = None;
    let (completed, mut done) = mpsc::channel::<String>(64);
    let mut active: HashMap<String, Option<oneshot::Sender<()>>> = HashMap::new();
    let mut last_private_offers: Vec<String> = Vec::new();
    let mut heartbeat = tokio::time::interval(Duration::from_secs(10));
    let result: Result<()> = async {
        loop {
            tokio::select! {
                ip = &mut ip_lookup, if lookup_pending => {
                    public_ip = ip;
                    lookup_pending = false;
                }
                _ = app.network_stop.notified() => {
                    if app.stopping.load(std::sync::atomic::Ordering::SeqCst) {
                        let _ = tokio::time::timeout(GATEWAY_WRITE_TIMEOUT, writer.close()).await;
                        break;
                    }
                    let current = app.binding.read().await.clone();
                    if !current.as_ref().is_some_and(|b| same_binding(b, binding)) {
                        let _ = tokio::time::timeout(GATEWAY_WRITE_TIMEOUT, writer.close()).await;
                        break;
                    }
                }
                _ = app.private_offers_changed.notified() => {
                    let current = app.binding.read().await.clone();
                    if current.as_ref().is_some_and(|b| same_binding(b, binding)) {
                        let cfg = app.config.read().await.clone();
                        let private_offers = if cfg.private_bridge_paused {
                            last_private_offers.clear();
                            Vec::new()
                        } else {
                            match crate::connections::private_bridge_offers(&app, &cfg).await {
                                Ok(list) => {
                                    let keys = format_private_offer_keys(&list);
                                    last_private_offers = keys.clone();
                                    keys
                                }
                                Err(err) => {
                                    tracing::warn!(error = %err, "failed to load private bridge offers for heartbeat");
                                    last_private_offers.clone()
                                }
                            }
                        };
                        let data = json!({"id":"","type":"heartbeat","payload":{"protocol_version":2,"models":app.available_models().await,"paused":cfg.paused,"private_paused":cfg.private_bridge_paused,"private_offers":private_offers,"version":option_env!("MODELCAT_VERSION").unwrap_or(env!("CARGO_PKG_VERSION")),"public_ip":public_ip,"output_budget_ceiling":1048576}}).to_string();
                        app.runtime.write().await.gw_bytes_out += data.len() as u64;
                        send_ws_message(writer, Message::Text(data)).await?;
                    } else {
                        let _ = tokio::time::timeout(GATEWAY_WRITE_TIMEOUT, writer.close()).await;
                        break;
                    }
                }
                _ = heartbeat.tick() => {
                    let current = app.binding.read().await.clone();
                    ensure!(current.as_ref().is_some_and(|b| b.node_id == binding.node_id && b.gateway_url == binding.gateway_url && b.node_secret == binding.node_secret), "binding changed");
                    let cfg = app.config.read().await.clone();
                    let private_offers = if cfg.private_bridge_paused {
                        last_private_offers.clear();
                        Vec::new()
                    } else {
                        match crate::connections::private_bridge_offers(&app, &cfg).await {
                            Ok(list) => {
                                let keys = format_private_offer_keys(&list);
                                last_private_offers = keys.clone();
                                keys
                            }
                            Err(err) => {
                                tracing::warn!(error = %err, "failed to load private bridge offers for heartbeat");
                                last_private_offers.clone()
                            }
                        }
                    };
                    let data = json!({"id":"","type":"heartbeat","payload":{"protocol_version":2,"models":app.available_models().await,"paused":cfg.paused,"private_paused":cfg.private_bridge_paused,"private_offers":private_offers,"version":option_env!("MODELCAT_VERSION").unwrap_or(env!("CARGO_PKG_VERSION")),"public_ip":public_ip,"output_budget_ceiling":1048576}}).to_string();
                    app.runtime.write().await.gw_bytes_out += data.len() as u64;
                    send_ws_message(writer, Message::Text(data)).await?;
                }
                Some(id) = done.recv() => { active.remove(&id); }
                Some(event) = rx.recv() => {
                    send_envelope_direct(&app, writer, &event).await?;
                }
                message = reader.next() => {
                    let message = message.ok_or_else(|| anyhow::anyhow!("GW disconnected"))??;
                    match message {
                        Message::Text(data) => {
                            ensure!(data.len() <= 64 << 20, "GW frame too large");
                            app.runtime.write().await.gw_bytes_in += data.len() as u64;
                            let frame: Value = serde_json::from_str(&data)?;
                            let id = frame["id"].as_str().unwrap_or("").to_string();
                            match frame["type"].as_str().unwrap_or("") {
                                "job" => {
                                    if active.len() >= app.config.read().await.concurrency || active.contains_key(&id) {
                                        // Write rejection directly through `writer` so a saturated
                                        // `out`/`rx` queue can never self-deadlock this loop.
                                        let reject = Envelope::with_id(&id, "error", json!({"code":"JOB_REJECTED","message":"node busy"}));
                                        send_envelope_direct(&app, writer, &reject).await?;
                                        continue;
                                    }
                                    let job: SignedJob = serde_json::from_value(frame["payload"].clone())?;
                                    match runner::verify_job(&app, &id, job).await {
                                        Ok(verified) => {
                                            let (cancel, cancel_rx) = oneshot::channel();
                                            active.insert(id.clone(), Some(cancel));
                                            let app = app.clone();
                                            let tx = out.clone();
                                            let done = completed.clone();
                                            tokio::spawn(async move {
                                                runner::execute_verified_job(app, verified, tx, cancel_rx).await;
                                                let _ = done.send(id).await;
                                            });
                                        }
                                        Err(_) => {
                                            let reject = Envelope::with_id(&id, "error", json!({"code":"JOB_REJECTED","message":"invalid, replayed or unavailable job"}));
                                            send_envelope_direct(&app, writer, &reject).await?;
                                        }
                                    }
                                }
                                "cancel" => {
                                    if let Some(cancel) = active.get_mut(&id).and_then(Option::take) {
                                        let _ = cancel.send(());
                                    }
                                }
                                "heartbeat.ack" => {}
                                _ => {}
                            }
                        }
                        Message::Ping(data) => send_ws_message(writer, Message::Pong(data)).await?,
                        Message::Close(_) => break,
                        _ => {}
                    }
                }
            }
            if app.stopping.load(std::sync::atomic::Ordering::SeqCst)
                && active.is_empty()
                && rx.is_empty()
            {
                let _ = tokio::time::timeout(GATEWAY_WRITE_TIMEOUT, writer.close()).await;
                break;
            }
        }
        Ok(())
    }
    .await;
    for (_, cancel) in active {
        if let Some(cancel) = cancel {
            let _ = cancel.send(());
        }
    }
    result
}

async fn connect(app: Arc<App>, binding: &Binding) -> Result<()> {
    binding.validate()?;
    let mut url = reqwest::Url::parse(&binding.gateway_url)?;
    url.set_scheme(if url.scheme() == "https" { "wss" } else { "ws" })
        .map_err(|_| anyhow::anyhow!("invalid GW scheme"))?;
    url.set_path("/market/node/connect");
    url.query_pairs_mut()
        .append_pair("node_id", &binding.node_id);
    let mut request = url.as_str().into_client_request()?;
    request.headers_mut().insert(
        "authorization",
        HeaderValue::from_str(&format!("Bearer {}", binding.node_secret))?,
    );
    request
        .headers_mut()
        .insert("user-agent", HeaderValue::from_static("ModelCat/0.2"));
    let ws_config = WebSocketConfig {
        max_message_size: Some(64 << 20),
        max_frame_size: Some(64 << 20),
        ..Default::default()
    };
    let handshake = tokio::time::timeout(
        Duration::from_secs(15),
        connect_async_with_config(request, Some(ws_config), false),
    );
    tokio::pin!(handshake);
    let (socket, _) = loop {
        tokio::select! {
            res = &mut handshake => break res??,
            _ = app.network_stop.notified() => {
                if app.stopping.load(std::sync::atomic::Ordering::SeqCst) {
                    return Ok(());
                }
                let current = app.binding.read().await.clone();
                if !current.as_ref().is_some_and(|b| same_binding(b, binding)) {
                    return Ok(());
                }
            }
        }
    };
    let (mut writer, mut reader) = socket.split();
    let discover_ip = !matches!(url.host_str(), Some("127.0.0.1" | "[::1]"));
    {
        let mut rt = app.runtime.write().await;
        rt.connection = "online".into();
        rt.connected_at = now();
        rt.last_error.clear();
    }
    if app.has_pending_quote_disables() {
        let retry_app = app.clone();
        tokio::spawn(async move {
            retry_app.flush_pending_quote_disables().await;
        });
    }
    sync_private_offers_best_effort(app.clone());
    let (out, rx) = mpsc::channel::<Envelope>(64);
    drive_gateway_session(app, binding, &mut writer, &mut reader, discover_ip, out, rx).await
}

pub(crate) fn format_private_offer_keys(
    offers: &[crate::connections::PrivateBridgeOffer],
) -> Vec<String> {
    offers
        .iter()
        .filter(|o| !o.paused)
        .take(crate::connections::MAX_PRIVATE_BRIDGE_OFFERS)
        .map(|o| format!("{}|{}|{}", o.connection_ref, o.model, o.wire))
        .collect()
}

pub(crate) async fn sync_private_offers(
    b: &crate::config::Binding,
    offers: &[crate::connections::PrivateBridgeOffer],
) -> Result<()> {
    let resp = asale_client_core::http::plain()
        .put(format!(
            "{}/market/api/node/private-offers",
            b.gateway_url.trim_end_matches('/')
        ))
        .bearer_auth(&b.node_secret)
        .header("X-Node-ID", &b.node_id)
        .header(reqwest::header::USER_AGENT, "ModelCat/0.2")
        .timeout(Duration::from_secs(10))
        .json(&json!({
            "offers": offers,
        }))
        .send()
        .await?;
    ensure!(
        resp.status().is_success(),
        "GW rejected private-offers sync (HTTP {})",
        resp.status().as_u16()
    );
    Ok(())
}

pub(crate) async fn sync_private_offers_now(app: &App) {
    let _sync_guard = app.private_offers_sync.lock().await;
    let Some(binding) = app.binding.read().await.clone() else {
        return;
    };
    let cfg = app.config.read().await.clone();
    let offers = match crate::connections::private_bridge_offers(app, &cfg).await {
        Ok(list) => list,
        Err(err) => {
            tracing::warn!(error = %err, "skipping CAT private-offers sync because saved connections could not be read");
            return;
        }
    };
    if let Err(err) = sync_private_offers(&binding, &offers).await {
        tracing::warn!(error = %err, "CAT private-offers sync failed");
    }
}

pub(crate) fn sync_private_offers_best_effort(app: Arc<App>) {
    tokio::spawn(async move {
        sync_private_offers_now(&app).await;
    });
}

pub async fn submit_quote(b: &crate::config::Binding, offer: &crate::config::Offer) -> Result<Value> {
    submit_quote_with_bid(b, offer, offer.use_platform_bid, None).await
}

pub(crate) async fn submit_quote_with_bid(
    b: &crate::config::Binding,
    offer: &crate::config::Offer,
    use_platform_bid: bool,
    meta: Option<&crate::connections::MarketSourceMeta>,
) -> Result<Value> {
    offer.validate()?;
    let mut body = json!({
        "model": offer.model,
        "provider": offer.provider,
        "upstream_model": offer.upstream_model,
        "input_price_per_m": offer.input_price_per_m,
        "output_price_per_m": offer.output_price_per_m,
    });
    if !offer.wire.is_empty() {
        body["wire"] = json!(offer.wire);
    }
    if use_platform_bid {
        body["use_platform_bid"] = json!(true);
    }
    if let Some(meta) = meta {
        body["source_kind"] = json!(meta.source_kind.as_str());
        body["upstream_origin"] = json!(meta.upstream_origin);
        body["source_model"] = json!(meta.source_model);
    }
    let resp = asale_client_core::http::plain()
        .post(format!(
            "{}/market/api/node/quotes",
            b.gateway_url.trim_end_matches('/')
        ))
        .bearer_auth(&b.node_secret)
        .header("X-Node-ID", &b.node_id)
        .timeout(Duration::from_secs(15))
        .json(&body)
        .send()
        .await?;
    let status = resp.status();
    if !status.is_success() {
        let status_code = status.as_u16();
        let body = read_error_body_bounded(resp, MAX_ERROR_BODY_BYTES).await;
        let message = extract_gateway_error_message(&body).unwrap_or_else(|| {
            format!("网关拒绝报价（HTTP {status_code}），请检查节点绑定与价格配置")
        });
        return Err(anyhow::Error::new(GatewayHttpError {
            status: status_code,
            message,
        }));
    }
    Ok(resp.json().await?)
}

pub async fn disable_quote(b: &crate::config::Binding, model: &str) -> Result<()> {
    let resp = asale_client_core::http::plain()
        .post(format!(
            "{}/market/api/node/quotes/disable",
            b.gateway_url.trim_end_matches('/')
        ))
        .bearer_auth(&b.node_secret)
        .header("X-Node-ID", &b.node_id)
        .timeout(Duration::from_secs(5))
        .json(&json!({ "model": model }))
        .send()
        .await?;
    let status = resp.status();
    if !status.is_success() {
        let status_code = status.as_u16();
        let body = read_error_body_bounded(resp, MAX_ERROR_BODY_BYTES).await;
        let message = extract_gateway_error_message(&body)
            .unwrap_or_else(|| format!("网关拒绝关闭报价（HTTP {status_code}）"));
        return Err(anyhow::Error::new(GatewayHttpError {
            status: status_code,
            message,
        }));
    }
    Ok(())
}

pub async fn market_pricing(b: &crate::config::Binding) -> Result<Value> {
    let resp = asale_client_core::http::plain()
        .get(format!(
            "{}/market/api/node/pricing",
            b.gateway_url.trim_end_matches('/')
        ))
        .bearer_auth(&b.node_secret)
        .header("X-Node-ID", &b.node_id)
        .timeout(Duration::from_secs(15))
        .send()
        .await?;
    match resp.status().as_u16() {
        401 => anyhow::bail!("节点凭据无效，请在卖家中心重新绑定。"),
        403 => anyhow::bail!("网关拒绝读取收购价，请检查节点审核状态。"),
        _ => ensure!(
            resp.status().is_success(),
            "网关暂时无法提供平台收购价，请稍后重试。"
        ),
    }
    Ok(resp.json().await?)
}

pub async fn account(app: &App) -> Result<Value> {
    let b = app
        .binding
        .read()
        .await
        .clone()
        .ok_or_else(|| anyhow::anyhow!("bind node first"))?;
    bound_account(&b).await
}

pub async fn bound_account(b: &crate::config::Binding) -> Result<Value> {
    let resp = asale_client_core::http::plain()
        .get(format!(
            "{}/market/api/node/account",
            b.gateway_url.trim_end_matches('/')
        ))
        .bearer_auth(&b.node_secret)
        .header("X-Node-ID", &b.node_id)
        .timeout(Duration::from_secs(15))
        .send()
        .await?;
    match resp.status().as_u16() {
        401 => anyhow::bail!("节点凭据无效，请在卖家中心重新绑定。"),
        403 => {
            return Err(anyhow::Error::new(GatewayHttpError {
                status: 403,
                message: "网关拒绝读取账单，请检查节点所属卖家的审核状态。".into(),
            }));
        }
        _ => ensure!(resp.status().is_success(), "网关暂时无法提供账单，请稍后重试。"),
    }
    Ok(resp.json().await?)
}

/// Structured HTTP error from CAT gateway so `control.rs` can preserve status codes (e.g., 400 / 409).
#[derive(Debug)]
pub struct GatewayHttpError {
    pub status: u16,
    pub message: String,
}

impl std::fmt::Display for GatewayHttpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for GatewayHttpError {}

const MAX_ERROR_BODY_BYTES: usize = 8 * 1024;
const MAX_ERROR_MESSAGE_CHARS: usize = 240;

async fn read_error_body_bounded(mut resp: reqwest::Response, max_bytes: usize) -> String {
    let mut buf = Vec::with_capacity(max_bytes.min(1024));
    while buf.len() < max_bytes {
        match resp.chunk().await {
            Ok(Some(chunk)) => {
                let remaining = max_bytes - buf.len();
                let take = chunk.len().min(remaining);
                buf.extend_from_slice(&chunk[..take]);
            }
            Ok(None) | Err(_) => break,
        }
    }
    String::from_utf8_lossy(&buf).into_owned()
}

fn looks_like_html(s: &str) -> bool {
    let trimmed = s.trim_start();
    if trimmed.starts_with('<') {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower.contains("<!doctype") || lower.contains("<html")
}

fn sanitize_gateway_error_text(s: &str) -> Option<String> {
    let trimmed = s.trim();
    if trimmed.is_empty() || looks_like_html(trimmed) {
        return None;
    }
    Some(trimmed.chars().take(MAX_ERROR_MESSAGE_CHARS).collect())
}

fn extract_gateway_error_message(body: &str) -> Option<String> {
    if body.trim().is_empty() {
        return None;
    }
    if let Ok(val) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = val
            .get("error")
            .and_then(|e| e.get("message").or(Some(e)))
            .and_then(|v| v.as_str())
            .and_then(sanitize_gateway_error_text)
        {
            return Some(msg);
        }
        if let Some(msg) = val
            .get("message")
            .and_then(|v| v.as_str())
            .and_then(sanitize_gateway_error_text)
        {
            return Some(msg);
        }
        if let Some(msg) = val.as_str().and_then(sanitize_gateway_error_text) {
            return Some(msg);
        }
        return None;
    }
    sanitize_gateway_error_text(body)
}

fn contains_cjk(s: &str) -> bool {
    s.chars()
        .any(|c| ('\u{4E00}'..='\u{9FFF}').contains(&c))
}

fn localize_withdrawal_error(status: u16, raw: Option<String>) -> String {
    match status {
        401 => "节点凭据无效，请在卖家中心重新绑定。".to_owned(),
        403 => "网关拒绝发起提现，请检查节点审核状态。".to_owned(),
        404 => "当前 CAT 网关暂不支持自助提现接口，请升级网关或前往平台门户操作。".to_owned(),
        _ => {
            if let Some(msg) = raw {
                if contains_cjk(&msg) {
                    return msg;
                }
                let lower = msg.to_ascii_lowercase();
                if lower.contains("payout") || lower.contains("alipay") || lower.contains("usdt") {
                    return "请先在平台门户设置收款账号（支付宝或 USDT）后再申请提现。".to_owned();
                }
                if status == 409
                    || lower.contains("open invoice")
                    || lower.contains("existing invoice")
                    || lower.contains("already")
                    || lower.contains("pending invoice")
                    || lower.contains("draft invoice")
                {
                    return "已有待处理的提现账单，请等待审核与付款完成后再提交。".to_owned();
                }
                if lower.contains("minimum")
                    || lower.contains("below")
                    || lower.contains("floor")
                    || lower.contains("threshold")
                {
                    return "当前可提现余额低于平台最低起提门槛，累计达标后即可提现。".to_owned();
                }
                if lower.contains("no pending")
                    || lower.contains("nothing to withdraw")
                    || lower.contains("no unsettled")
                    || lower.contains("zero")
                    || lower.contains("insufficient")
                {
                    return "当前没有可提现的待付款余额。".to_owned();
                }
                return msg;
            }
            match status {
                409 => "已有待处理的提现账单，请等待审核与付款完成后再提交。".to_owned(),
                400 => "提现参数或收款配置无效，请先在平台门户检查收款账号。".to_owned(),
                _ => format!("网关暂时无法处理提现申请（HTTP {status}），请稍后重试。"),
            }
        }
    }
}

pub async fn request_withdrawal(b: &crate::config::Binding) -> Result<Value> {
    let resp = asale_client_core::http::plain()
        .post(format!(
            "{}/market/api/node/withdraw",
            b.gateway_url.trim_end_matches('/')
        ))
        .bearer_auth(&b.node_secret)
        .header("X-Node-ID", &b.node_id)
        .header(reqwest::header::USER_AGENT, "ModelCat/0.2")
        .timeout(Duration::from_secs(15))
        .json(&json!({}))
        .send()
        .await?;
    let status = resp.status().as_u16();
    if !resp.status().is_success() {
        let body = read_error_body_bounded(resp, MAX_ERROR_BODY_BYTES).await;
        let raw = extract_gateway_error_message(&body);
        let message = localize_withdrawal_error(status, raw);
        return Err(anyhow::Error::new(GatewayHttpError { status, message }));
    }
    Ok(resp.json().await?)
}

// No provider credentials are sent. Fixture runs never contact an external service.
async fn discover_public_ip() -> Option<String> {
    if let Ok(raw) = std::env::var("MODELCAT_PUBLIC_IP") {
        if let Ok(ip) = raw.parse::<std::net::IpAddr>() {
            if !ip.is_loopback() && !ip.is_unspecified() && !ip.is_multicast() {
                return Some(ip.to_string());
            }
        }
    }
    if std::env::var("MODELCAT_DISABLE_IP_DISCOVERY").is_ok_and(|s| s == "1") {
        return None;
    }
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(3))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .ok()?;
    let response = client.get("https://api.ipify.org").send().await.ok()?;
    if !response.status().is_success() || response.content_length().is_some_and(|n| n > 64) {
        return None;
    }
    let text = response.text().await.ok()?;
    let ip: std::net::IpAddr = text.trim().parse().ok()?;
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return None;
    }
    Some(ip.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Binding, Offer};
    use axum::{http::StatusCode, routing::post, Json, Router};
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn test_binding(gateway_url: String) -> Binding {
        Binding {
            gateway_url,
            node_id: "node-test-1".into(),
            node_secret: "secret-test-1".into(),
            gateway_public_key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=".into(),
            currency: "USD".into(),
            owner_user_id: None,
            node_name: None,
        }
    }

    fn test_offer() -> Offer {
        Offer {
            model: "gpt-4o".into(),
            provider: "custom".into(),
            upstream_model: "gpt-4o".into(),
            wire: "chat_completions".into(),
            input_price_per_m: "1.50".into(),
            output_price_per_m: "6.00".into(),
            use_platform_bid: true,
            enabled: true,
            source_kind: "openai_api".into(),
        }
    }

    #[test]
    fn extract_gateway_error_message_handles_json_shapes_and_empty() {
        assert_eq!(
            extract_gateway_error_message(r#"{"error":{"message":"node pending approval"}}"#),
            Some("node pending approval".into())
        );
        assert_eq!(
            extract_gateway_error_message(r#"{"error":"model disabled by platform"}"#),
            Some("model disabled by platform".into())
        );
        assert_eq!(
            extract_gateway_error_message(r#"{"message":"quote rejected"}"#),
            Some("quote rejected".into())
        );
        assert_eq!(extract_gateway_error_message("{}"), None);
        assert_eq!(extract_gateway_error_message("   "), None);
        assert_eq!(
            extract_gateway_error_message("plain text gateway error"),
            Some("plain text gateway error".into())
        );
        assert_eq!(
            extract_gateway_error_message("<!DOCTYPE html><html><body>502 Bad Gateway</body></html>"),
            None
        );
        assert_eq!(
            extract_gateway_error_message("  <html><head><title>502</title></head></html>"),
            None
        );
        assert_eq!(
            extract_gateway_error_message("prefix <!doctype html><body>err</body>"),
            None
        );
        let long_msg = "x".repeat(300);
        let capped = extract_gateway_error_message(&json!({ "error": long_msg }).to_string())
            .expect("capped message");
        assert_eq!(capped.chars().count(), MAX_ERROR_MESSAGE_CHARS);
    }

    #[tokio::test]
    async fn submit_quote_html_502_body_uses_clean_fallback() {
        let html_body = format!(
            "<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body><h1>502 Bad Gateway</h1>{}</body></html>",
            "<!-- pad -->".repeat(1200)
        );
        let router = Router::new().route(
            "/market/api/node/quotes",
            post(move || {
                let body = html_body.clone();
                async move { (StatusCode::BAD_GATEWAY, body) }
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        let err = submit_quote_with_bid(&test_binding(base_url), &test_offer(), true, None)
            .await
            .unwrap_err();
        let http = err.downcast_ref::<GatewayHttpError>().unwrap();
        assert_eq!(http.status, 502);
        let msg = err.to_string();
        assert!(msg.contains("网关拒绝报价（HTTP 502）"), "got: {msg}");
        assert!(!msg.contains('<') && !msg.contains("html"), "leaked HTML: {msg}");

        server.abort();
    }

    #[tokio::test]
    async fn submit_quote_with_bid_surfaces_gateway_json_error_and_fallback() {
        let step = Arc::new(AtomicUsize::new(0));
        let step_srv = step.clone();
        let router = Router::new().route(
            "/market/api/node/quotes",
            post(move || {
                let idx = step_srv.fetch_add(1, Ordering::SeqCst);
                async move {
                    match idx {
                        0 => (
                            StatusCode::FORBIDDEN,
                            Json(json!({
                                "error": { "message": "node is awaiting platform approval" }
                            }))
                            .to_string(),
                        ),
                        1 => (
                            StatusCode::BAD_REQUEST,
                            Json(json!({ "error": "model not in platform bid catalog" }))
                                .to_string(),
                        ),
                        _ => (StatusCode::BAD_GATEWAY, String::new()),
                    }
                }
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        let binding = test_binding(base_url);
        let offer = test_offer();

        let err1 = submit_quote_with_bid(&binding, &offer, true, None)
            .await
            .unwrap_err();
        let http1 = err1.downcast_ref::<GatewayHttpError>().unwrap();
        assert_eq!(http1.status, 403);
        assert_eq!(err1.to_string(), "node is awaiting platform approval");

        let err2 = submit_quote_with_bid(&binding, &offer, true, None)
            .await
            .unwrap_err();
        let http2 = err2.downcast_ref::<GatewayHttpError>().unwrap();
        assert_eq!(http2.status, 400);
        assert_eq!(err2.to_string(), "model not in platform bid catalog");

        let err3 = submit_quote_with_bid(&binding, &offer, true, None)
            .await
            .unwrap_err();
        let http3 = err3.downcast_ref::<GatewayHttpError>().unwrap();
        assert_eq!(http3.status, 502);
        assert!(err3.to_string().contains("HTTP 502"), "got: {err3}");

        server.abort();
    }

    #[tokio::test]
    async fn disable_quote_surfaces_gateway_json_error_and_fallback() {
        let step = Arc::new(AtomicUsize::new(0));
        let step_srv = step.clone();
        let router = Router::new().route(
            "/market/api/node/quotes/disable",
            post(move || {
                let idx = step_srv.fetch_add(1, Ordering::SeqCst);
                async move {
                    match idx {
                        0 => (
                            StatusCode::FORBIDDEN,
                            Json(json!({
                                "error": { "message": "node has been revoked" }
                            }))
                            .to_string(),
                        ),
                        _ => (StatusCode::INTERNAL_SERVER_ERROR, "{}".to_string()),
                    }
                }
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        let binding = test_binding(base_url);

        let err1 = disable_quote(&binding, "gpt-4o").await.unwrap_err();
        let http1 = err1.downcast_ref::<GatewayHttpError>().unwrap();
        assert_eq!(http1.status, 403);
        assert_eq!(err1.to_string(), "node has been revoked");

        let err2 = disable_quote(&binding, "gpt-4o").await.unwrap_err();
        let http2 = err2.downcast_ref::<GatewayHttpError>().unwrap();
        assert_eq!(http2.status, 500);
        assert!(err2.to_string().contains("HTTP 500"), "got: {err2}");

        server.abort();
    }

    #[test]
    fn job_rejection_does_not_deadlock_when_outbound_channel_is_saturated() {
        crate::testenv::with_temp_data_dir("gateway-saturated-reject", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let app = App::open().await.unwrap();
                let binding = test_binding("http://127.0.0.1:18080".into());
                *app.binding.write().await = Some(binding.clone());
                // Force `active.len() >= concurrency` so incoming jobs hit the busy rejection path.
                app.config.write().await.concurrency = 0;

                // Pre-fill the bounded outbound channel to full capacity (64) to simulate
                // a saturated queue before `drive_gateway_session` handles a rejected job.
                let (out, rx) = mpsc::channel::<Envelope>(64);
                for i in 0..64 {
                    out.try_send(Envelope::with_id(
                        &format!("queued-{i}"),
                        "chunk",
                        json!({"n": i}),
                    ))
                    .expect("queue should accept 64 frames");
                }
                assert!(
                    out.try_send(Envelope::with_id("overflow", "chunk", json!({})))
                        .is_err(),
                    "outbound channel must be saturated"
                );

                struct VecSink(Vec<Message>);
                impl futures_util::Sink<Message> for VecSink {
                    type Error = tokio_tungstenite::tungstenite::Error;
                    fn poll_ready(
                        self: std::pin::Pin<&mut Self>,
                        _cx: &mut std::task::Context<'_>,
                    ) -> std::task::Poll<std::result::Result<(), Self::Error>> {
                        std::task::Poll::Ready(Ok(()))
                    }
                    fn start_send(
                        mut self: std::pin::Pin<&mut Self>,
                        item: Message,
                    ) -> std::result::Result<(), Self::Error> {
                        self.0.push(item);
                        Ok(())
                    }
                    fn poll_flush(
                        self: std::pin::Pin<&mut Self>,
                        _cx: &mut std::task::Context<'_>,
                    ) -> std::task::Poll<std::result::Result<(), Self::Error>> {
                        std::task::Poll::Ready(Ok(()))
                    }
                    fn poll_close(
                        self: std::pin::Pin<&mut Self>,
                        _cx: &mut std::task::Context<'_>,
                    ) -> std::task::Poll<std::result::Result<(), Self::Error>> {
                        std::task::Poll::Ready(Ok(()))
                    }
                }

                let mut writer = VecSink(Vec::new());
                let busy_job = json!({
                    "id": "job-busy-1",
                    "type": "job",
                    "payload": {}
                })
                .to_string();
                let mut reader = futures_util::stream::iter(vec![
                    Ok(Message::Text(busy_job)),
                    Ok(Message::Close(None)),
                ]);

                // Must finish quickly without deadlocking on the full `out` channel.
                tokio::time::timeout(
                    Duration::from_secs(2),
                    drive_gateway_session(
                        app.clone(),
                        &binding,
                        &mut writer,
                        &mut reader,
                        false,
                        out,
                        rx,
                    ),
                )
                .await
                .expect("gateway session must not deadlock on saturated outbound queue")
                .expect("session should exit cleanly on Close");

                let saw_rejection = writer.0.into_iter().any(|msg| {
                    if let Message::Text(txt) = msg {
                        serde_json::from_str::<Value>(&txt).is_ok_and(|v| {
                            v["id"] == "job-busy-1"
                                && v["type"] == "error"
                                && v["payload"]["code"] == "JOB_REJECTED"
                        })
                    } else {
                        false
                    }
                });
                assert!(
                    saw_rejection,
                    "direct rejection frame must be emitted even when outbound queue is full"
                );
            });
        });
    }
}
