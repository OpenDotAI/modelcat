//! Seller scheduled window warm-up (opt-in 5h rolling quota window awakening).
//!
//! When explicitly enabled by the seller (`config.warmup.enabled == true`), sends
//! a minimal 1-token Responses ping to healthy enabled Codex OAuth accounts at
//! configured local clock hours so their 5-hour rolling quota windows start early.
//!
//! Security & anti-ban invariants:
//! - Strictly opt-in (`enabled: false` by default).
//! - Every account strictly uses its own `AccountNetworkPolicy` (`client_for_policy`)
//!   and passes the fail-closed pre-flight egress canary BEFORE touching OpenAI.
//! - Runtime execution markers (`last_run_hour_key`, `last_run_at`, `last_result`)
//!   live strictly in memory (`App.warmup_state`) and never churn `config.json`.

use std::sync::Arc;
use std::time::Duration;

use chrono::{Datelike, Local, Timelike};
use reqwest::header;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    config::{Config, WarmupConfig},
    connections,
    state::{now, App},
};

const TICK_INTERVAL: Duration = Duration::from_secs(60);
const WARMUP_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct WarmupAccountResult {
    pub id: String,
    pub label: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub http_status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct WarmupRunSummary {
    pub trigger: String,
    pub ok: bool,
    pub attempted: usize,
    pub succeeded: usize,
    pub failed: usize,
    pub skipped: usize,
    pub message: String,
    pub accounts: Vec<WarmupAccountResult>,
}

#[derive(Clone, Debug, Default)]
pub struct WarmupRuntimeState {
    pub last_run_hour_key: Option<String>,
    pub last_run_at: Option<i64>,
    pub last_result: Option<WarmupRunSummary>,
    pub running: bool,
}

/// Normalize configured local hours (`0..=23`), sorted and deduplicated.
pub fn normalize_hours(hours: &[u8]) -> Vec<u8> {
    let mut out: Vec<u8> = hours.iter().copied().filter(|&h| h <= 23).collect();
    out.sort_unstable();
    out.dedup();
    out
}

/// Format a local date+hour dedup key (`YYYY-MM-DD-HH`).
pub fn hour_key(year: i32, month: u32, day: u32, hour: u8) -> String {
    format!("{year:04}-{month:02}-{day:02}-{hour:02}")
}

/// Pure predicate deciding whether scheduled warm-up should fire for `(local_hour, current_hour_key)`.
pub fn should_run_scheduled(
    cfg: &WarmupConfig,
    local_hour: u8,
    current_hour_key: &str,
    last_run_hour_key: Option<&str>,
) -> bool {
    cfg.enabled
        && local_hour <= 23
        && cfg.hours.contains(&local_hour)
        && last_run_hour_key != Some(current_hour_key)
}

/// Render the `warmup_status` JSON payload for `GET /api/status` and `POST /api/warmup/run`.
pub fn status_view(app: &App, cfg: &Config) -> Value {
    let state = app
        .warmup_state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    json!({
        "enabled": cfg.warmup.enabled,
        "hours": normalize_hours(&cfg.warmup.hours),
        "running": state.running,
        "last_run_at": state.last_run_at,
        "last_result": state.last_result,
    })
}

/// Background supervisor loop checking once per minute whether scheduled warm-up should fire.
pub async fn supervise(app: Arc<App>) {
    let mut interval = tokio::time::interval(TICK_INTERVAL);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            _ = interval.tick() => {}
            _ = app.shutdown_requested.notified() => return,
        }
        if app.stopping.load(std::sync::atomic::Ordering::SeqCst) {
            return;
        }
        let warmup_cfg = app.config.read().await.warmup.clone();
        if !warmup_cfg.enabled || warmup_cfg.hours.is_empty() {
            continue;
        }
        let local_now = Local::now();
        let local_hour = local_now.hour() as u8;
        let key = hour_key(
            local_now.year(),
            local_now.month(),
            local_now.day(),
            local_hour,
        );
        let should_fire = {
            let mut state = app.warmup_state.lock().unwrap_or_else(|e| e.into_inner());
            if should_run_scheduled(
                &warmup_cfg,
                local_hour,
                &key,
                state.last_run_hour_key.as_deref(),
            ) {
                state.last_run_hour_key = Some(key.clone());
                true
            } else {
                false
            }
        };
        if should_fire {
            let _ = run_once(&app, "scheduled").await;
        }
    }
}

/// Execute one warm-up pass across all healthy, enabled Codex OAuth connections.
pub async fn run_once(app: &Arc<App>, trigger: &'static str) -> WarmupRunSummary {
    let Ok(_run_guard) = app.warmup_run_lock.try_lock() else {
        return WarmupRunSummary {
            trigger: trigger.to_owned(),
            ok: false,
            attempted: 0,
            succeeded: 0,
            failed: 0,
            skipped: 0,
            message: "预热任务正在执行中，请稍候".into(),
            accounts: vec![],
        };
    };

    {
        let mut state = app.warmup_state.lock().unwrap_or_else(|e| e.into_inner());
        state.running = true;
    }

    let summary = execute_warmup_pass(app, trigger).await;

    {
        let mut state = app.warmup_state.lock().unwrap_or_else(|e| e.into_inner());
        state.running = false;
        state.last_run_at = Some(now());
        state.last_result = Some(summary.clone());
    }

    tracing::info!(
        trigger = %summary.trigger,
        attempted = summary.attempted,
        succeeded = summary.succeeded,
        failed = summary.failed,
        skipped = summary.skipped,
        "codex warmup pass finished: {}",
        summary.message
    );
    summary
}

async fn execute_warmup_pass(app: &Arc<App>, trigger: &'static str) -> WarmupRunSummary {
    let cfg = app.config.read().await.clone();
    let all = match connections::saved() {
        Ok(list) => list,
        Err(err) => {
            return WarmupRunSummary {
                trigger: trigger.to_owned(),
                ok: false,
                attempted: 0,
                succeeded: 0,
                failed: 1,
                skipped: 0,
                message: format!("无法读取已保存连接：{err}"),
                accounts: vec![],
            };
        }
    };

    let codex_conns: Vec<_> = all
        .into_iter()
        .filter(|c| c.enabled && c.is_codex_oauth())
        .collect();

    if codex_conns.is_empty() {
        return WarmupRunSummary {
            trigger: trigger.to_owned(),
            ok: true,
            attempted: 0,
            succeeded: 0,
            failed: 0,
            skipped: 0,
            message: "暂无启用的 Codex OAuth 账号".into(),
            accounts: vec![],
        };
    }

    let now_ts = now();
    let mut attempted = 0usize;
    let mut succeeded = 0usize;
    let mut failed = 0usize;
    let mut skipped = 0usize;
    let mut accounts = Vec::with_capacity(codex_conns.len());

    for conn in codex_conns {
        if let Some(acct_state) = app.connection_pool.account_state(&conn.id) {
            if acct_state.auth_failed
                || acct_state
                    .account_cooldown_until
                    .is_some_and(|until| until > now_ts)
            {
                skipped += 1;
                continue;
            }
        }

        attempted += 1;
        let res = warmup_single_codex(app, &cfg, &conn).await;
        if res.ok {
            succeeded += 1;
        } else {
            failed += 1;
        }
        accounts.push(res);
    }

    let ok = failed == 0;
    let message = if attempted == 0 {
        format!("跳过 {skipped} 个冷却或未就绪的 Codex 账号")
    } else if failed == 0 {
        format!("已预热 {succeeded} 个 Codex 账号")
    } else {
        format!("预热完成：{succeeded} 成功，{failed} 失败")
    };

    WarmupRunSummary {
        trigger: trigger.to_owned(),
        ok,
        attempted,
        succeeded,
        failed,
        skipped,
        message,
        accounts,
    }
}

fn extract_sse_error_message(val: &Value) -> String {
    for ptr in [
        "/response/error/message",
        "/error/message",
        "/message",
        "/response/error",
        "/error",
    ] {
        if let Some(s) = val.pointer(ptr).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
            return s.to_owned();
        }
    }
    "Codex 预热响应返回错误事件".to_owned()
}

fn inspect_warmup_sse_body(body: &str) -> Result<(), String> {
    let mut saw_failed_event_header = false;
    for raw_line in body.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(ev) = line.strip_prefix("event:") {
            let ev = ev.trim();
            if ev == "response.failed" || ev == "error" {
                saw_failed_event_header = true;
            }
            continue;
        }
        let json_slice = line
            .strip_prefix("data:")
            .map(str::trim)
            .or_else(|| line.starts_with('{').then_some(line));
        let Some(json_slice) = json_slice else {
            continue;
        };
        if json_slice == "[DONE]" {
            continue;
        }
        if let Ok(val) = serde_json::from_str::<Value>(json_slice) {
            let kind = val.get("type").and_then(Value::as_str);
            let resp_status = val.pointer("/response/status").and_then(Value::as_str);
            let has_error = val.get("error").is_some_and(|v| !v.is_null())
                || val.pointer("/response/error").is_some_and(|v| !v.is_null());
            if matches!(kind, Some("response.failed" | "error"))
                || resp_status == Some("failed")
                || has_error
            {
                return Err(extract_sse_error_message(&val));
            }
        }
    }
    if saw_failed_event_header {
        return Err("Codex 预热流返回失败事件".to_owned());
    }
    Ok(())
}

async fn warmup_single_codex(
    app: &App,
    cfg: &Config,
    conn: &connections::Connection,
) -> WarmupAccountResult {
    let endpoint = match reqwest::Url::parse(&conn.base).and_then(|base| base.join("responses")) {
        Ok(url) => url,
        Err(err) => {
            return WarmupAccountResult {
                id: conn.id.clone(),
                label: conn.label.clone(),
                ok: false,
                http_status: None,
                error: Some(format!("上游地址无效：{err}")),
            };
        }
    };

    let resolved_proxy = match app
        .resolve_effective_proxy_url(&conn.network_policy, cfg)
        .await
    {
        Ok(p) => p,
        Err(err) => {
            return WarmupAccountResult {
                id: conn.id.clone(),
                label: conn.label.clone(),
                ok: false,
                http_status: None,
                error: Some(format!("出口代理策略错误：{err}")),
            };
        }
    };

    let http = match app
        .proxy_clients
        .client_for_resolved(resolved_proxy.clone(), false, true)
    {
        Ok(c) => c,
        Err(err) => {
            return WarmupAccountResult {
                id: conn.id.clone(),
                label: conn.label.clone(),
                ok: false,
                http_status: None,
                error: Some(format!("出口代理策略错误：{err}")),
            };
        }
    };

    if let Err(err) = app
        .proxy_clients
        .verify_egress_canary(
            &conn.network_policy,
            &http,
            "codex",
            endpoint.as_str(),
            resolved_proxy.as_deref(),
            None,
            None,
        )
        .await
    {
        return WarmupAccountResult {
            id: conn.id.clone(),
            label: conn.label.clone(),
            ok: false,
            http_status: None,
            error: Some(err),
        };
    }

    let fresh = match connections::codex::refresh_if_needed(app, &conn.id, false).await {
        Ok(c) => c,
        Err(err) => {
            return WarmupAccountResult {
                id: conn.id.clone(),
                label: conn.label.clone(),
                ok: false,
                http_status: None,
                error: Some(format!("令牌刷新失败：{err}")),
            };
        }
    };

    let model = fresh
        .models
        .first()
        .cloned()
        .unwrap_or_else(|| "gpt-5.4".to_owned());
    let mut body = json!({
        "model": model,
        "input": "hi",
        "instructions": "Reply with ok.",
        "stream": true,
        "store": false
    });
    crate::control::prepare_codex_body(&mut body);

    let send_res = connections::codex::authorize(&fresh, http.post(endpoint))
        .header(header::CONTENT_TYPE, "application/json")
        .header("user-agent", asale_client_core::executor::codex_user_agent())
        .timeout(WARMUP_TIMEOUT)
        .json(&body)
        .send()
        .await;

    match send_res {
        Ok(resp) => {
            let now_ts = crate::state::now();
            let mut quota_observed = connections::codex::observe_codex_quota_headers(
                &app.connection_pool,
                &fresh.id,
                resp.headers(),
                now_ts,
            );
            let status = resp.status();
            let code = status.as_u16();
            if status.is_success() {
                match tokio::time::timeout(WARMUP_TIMEOUT, resp.text()).await {
                    Ok(Ok(text)) => {
                        if connections::codex::observe_codex_quota_sse(
                            &app.connection_pool,
                            &fresh.id,
                            text.as_bytes(),
                            crate::state::now(),
                        ) {
                            quota_observed = true;
                        }
                        if quota_observed {
                            let _ = app.connection_pool.persist_state(&app.store).await;
                        }
                        match inspect_warmup_sse_body(&text) {
                            Ok(()) => WarmupAccountResult {
                                id: fresh.id,
                                label: fresh.label,
                                ok: true,
                                http_status: Some(code),
                                error: None,
                            },
                            Err(err) => WarmupAccountResult {
                                id: fresh.id,
                                label: fresh.label,
                                ok: false,
                                http_status: Some(code),
                                error: Some(err),
                            },
                        }
                    }
                    Ok(Err(err)) => WarmupAccountResult {
                        id: fresh.id,
                        label: fresh.label,
                        ok: false,
                        http_status: Some(code),
                        error: Some(format!("读取预热响应失败：{err}")),
                    },
                    Err(_) => WarmupAccountResult {
                        id: fresh.id,
                        label: fresh.label,
                        ok: false,
                        http_status: Some(code),
                        error: Some("读取预热响应超时".into()),
                    },
                }
            } else {
                if quota_observed {
                    let _ = app.connection_pool.persist_state(&app.store).await;
                }
                WarmupAccountResult {
                    id: fresh.id,
                    label: fresh.label,
                    ok: false,
                    http_status: Some(code),
                    error: Some(format!("Codex 返回 HTTP {code}")),
                }
            }
        }
        Err(err) => WarmupAccountResult {
            id: fresh.id,
            label: fresh.label,
            ok: false,
            http_status: None,
            error: Some(format!("预热请求失败：{err}")),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;

    #[test]
    fn schedule_hour_matching_and_dedup_per_hour_key() {
        let mut cfg = WarmupConfig::default();
        assert!(!cfg.enabled);
        assert_eq!(cfg.hours, vec![8, 13, 18]);

        let key_08 = hour_key(2026, 12, 2, 8);
        assert_eq!(key_08, "2026-12-02-08");
        assert!(!should_run_scheduled(&cfg, 8, &key_08, None));

        cfg.enabled = true;
        assert!(should_run_scheduled(&cfg, 8, &key_08, None));
        assert!(
            !should_run_scheduled(&cfg, 8, &key_08, Some(&key_08)),
            "must not re-fire within the same YYYY-MM-DD-HH"
        );
        assert!(!should_run_scheduled(&cfg, 9, "2026-12-02-09", Some(&key_08)));
        assert!(should_run_scheduled(&cfg, 13, "2026-12-02-13", Some(&key_08)));

        assert_eq!(normalize_hours(&[18, 8, 25, 13, 8, 0]), vec![0, 8, 13, 18]);
    }

    #[test]
    fn config_warmup_defaults_serialization_and_validation() {
        // Legacy configs without `warmup` deserialize cleanly to defaults.
        let cfg: Config = serde_json::from_str(r#"{"name":"node"}"#).unwrap();
        assert!(!cfg.warmup.enabled);
        assert_eq!(cfg.warmup.hours, vec![8, 13, 18]);
        assert!(cfg.validate().is_ok());

        // Invalid hour > 23 is rejected.
        let bad = Config {
            warmup: WarmupConfig {
                enabled: true,
                hours: vec![8, 24],
            },
            ..Config::default()
        };
        assert!(bad.validate().is_err());

        // Round-trip preserves custom hours.
        let custom = Config {
            warmup: WarmupConfig {
                enabled: true,
                hours: vec![7, 12, 17],
            },
            ..Config::default()
        };
        assert!(custom.validate().is_ok());
        let encoded = serde_json::to_string(&custom).unwrap();
        let decoded: Config = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded.warmup, custom.warmup);
    }

    #[test]
    fn manual_warmup_pings_healthy_codex_and_respects_canary() {
        use axum::{routing::post, Json, Router};
        use std::sync::atomic::{AtomicUsize, Ordering};

        crate::testenv::with_temp_data_dir("warmup-run-once", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let hits = Arc::new(AtomicUsize::new(0));
                let hits_srv = hits.clone();
                let router = Router::new().route(
                    "/backend-api/codex/responses",
                    post(move |Json(body): Json<Value>| {
                        let hits_srv = hits_srv.clone();
                        async move {
                            hits_srv.fetch_add(1, Ordering::SeqCst);
                            assert!(
                                body.get("max_output_tokens").is_none(),
                                "Codex backend rejects max_output_tokens; warmup must omit it"
                            );
                            assert_eq!(body["store"], false);
                            (
                                [(axum::http::header::CONTENT_TYPE, "text/event-stream")],
                                "data:{\"type\":\"response.completed\",\"response\":{\"id\":\"w1\",\"status\":\"completed\"}}\n\n",
                            )
                        }
                    }),
                );
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let addr = listener.local_addr().unwrap();
                let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

                let app = App::open_for_mode(false).await.unwrap();
                let conn_json = json!([{
                    "id": "codex-warm-1",
                    "label": "Codex Warm",
                    "base": format!("http://{addr}/backend-api/codex/"),
                    "protocol": "responses",
                    "models": ["gpt-5.4"],
                    "key": "tok-warm",
                    "oauth": {
                        "refresh": "ref-warm",
                        "expires": now() + 7200,
                        "account": "acct-warm"
                    },
                    "network_policy": { "mode": "direct" },
                    "enabled": true
                }]);
                let conns: Vec<connections::Connection> = serde_json::from_value(conn_json).unwrap();
                connections::persist(&conns).unwrap();

                let summary = run_once(&app, "manual").await;
                assert!(summary.ok);
                assert_eq!(summary.attempted, 1);
                assert_eq!(summary.succeeded, 1);
                assert_eq!(summary.failed, 0);
                assert_eq!(hits.load(Ordering::SeqCst), 1);

                let cfg = app.config.read().await.clone();
                let view = status_view(&app, &cfg);
                assert_eq!(view["last_result"]["succeeded"], 1);
                assert!(view["last_run_at"].as_i64().is_some());

                server.abort();
            });
        });
    }

    #[test]
    fn warmup_detects_response_failed_in_http_200_sse_stream() {
        assert!(inspect_warmup_sse_body(
            "event: response.completed\ndata:{\"type\":\"response.completed\",\"response\":{\"status\":\"completed\"}}\n\n"
        )
        .is_ok());

        let failed = inspect_warmup_sse_body(
            "event: response.failed\ndata:{\"type\":\"response.failed\",\"response\":{\"status\":\"failed\",\"error\":{\"message\":\"quota exhausted\"}}}\n\n",
        )
        .unwrap_err();
        assert!(failed.contains("quota exhausted"));

        let err_ev = inspect_warmup_sse_body(
            "data:{\"type\":\"error\",\"error\":{\"message\":\"upstream overloaded\"}}\n\n",
        )
        .unwrap_err();
        assert!(err_ev.contains("upstream overloaded"));
    }
}
