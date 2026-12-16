use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use serde::Deserialize;
use serde_json::json;

use crate::embedded_terminal::{TerminalProxyStatus, TerminalSessionSummary};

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
pub(super) struct ScrollbackResponse {
    #[serde(default)]
    pub(super) text: String,
}

pub(super) struct TermApiClient {
    http: reqwest::Client,
    pub(super) origin: String,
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
    pub(super) fn new(origin: &str, token: &str) -> Result<Self> {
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

    pub(super) async fn list_sessions_raw(
        &self,
    ) -> Result<(serde_json::Value, Vec<TerminalSessionSummary>)> {
        let raw = self.get_json("/api/terminal/sessions").await?;
        let parsed: SessionsListResponse =
            serde_json::from_value(raw.clone()).context("解析终端会话列表失败")?;
        Ok((raw, parsed.sessions))
    }

    pub(super) async fn proxy_status(&self) -> Result<TerminalProxyStatus> {
        let raw = self.get_json("/api/terminal/proxy-status").await?;
        serde_json::from_value(raw).context("解析出口代理状态失败")
    }

    pub(super) async fn create_session(
        &self,
        payload: &serde_json::Value,
    ) -> Result<TerminalSessionSummary> {
        let raw = self
            .post_json(
                "/api/terminal/sessions",
                Some(payload),
                Duration::from_secs(35),
            )
            .await?;
        serde_json::from_value(raw).context("解析新建终端会话响应失败")
    }

    pub(super) async fn issue_ws_ticket(&self, id: &str) -> Result<String> {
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

    pub(super) async fn get_scrollback(&self, id: &str) -> Result<ScrollbackResponse> {
        let raw = self
            .get_json(&format!("/api/terminal/sessions/{id}/scrollback"))
            .await?;
        serde_json::from_value(raw).context("解析终端输出缓存失败")
    }

    pub(super) async fn send_input(
        &self,
        id: &str,
        data: &str,
        press_enter: bool,
    ) -> Result<TerminalSessionSummary> {
        let payload = json!({
            "data": data,
            "press_enter": press_enter,
        });
        let raw = self
            .post_json(
                &format!("/api/terminal/sessions/{id}/input"),
                Some(&payload),
                Duration::from_secs(15),
            )
            .await?;
        serde_json::from_value(raw["session"].clone()).context("解析终端输入响应失败")
    }

    pub(super) async fn delete_session(&self, id: &str) -> Result<()> {
        let _ = self
            .delete_json(&format!("/api/terminal/sessions/{id}"))
            .await?;
        Ok(())
    }

    pub(super) fn ws_url(&self, id: &str, ticket: &str) -> Result<String> {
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

pub(super) fn is_bad_request_error(err: &anyhow::Error) -> bool {
    err.downcast_ref::<ApiHttpError>()
        .is_some_and(|e| e.status == reqwest::StatusCode::BAD_REQUEST)
}
