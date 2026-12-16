use super::auth::error;
#[cfg(not(test))]
use super::terminal_api::spawn_egress_proxy_warmup;
use crate::{
    connections,
    config::Binding,
    gateway, keychain,
    state::App,
};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::sync::Arc;

const MAX_QUICK_BIND_RESPONSE_BYTES: usize = 256 * 1024;
const MAX_QUICK_BIND_ERROR_CHARS: usize = 240;

fn sanitize_bridge_device_name(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed: String = collapsed.chars().take(64).collect();
    let final_name = trimmed.trim();
    (!final_name.is_empty()).then(|| final_name.to_owned())
}

const BRIDGE_DEVICE_NAME_CACHE_TTL: std::time::Duration = std::time::Duration::from_secs(15);
const BRIDGE_DEVICE_NAME_PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(2);
static BRIDGE_DEVICE_NAME_CACHE: std::sync::OnceLock<
    std::sync::Mutex<Option<(std::time::Instant, Option<String>)>>,
> = std::sync::OnceLock::new();

#[cfg(target_os = "macos")]
fn detect_macos_bridge_device_name() -> Option<String> {
    for key in ["ComputerName", "LocalHostName"] {
        if let Ok(out) = std::process::Command::new("/usr/sbin/scutil")
            .args(["--get", key])
            .stdin(std::process::Stdio::null())
            .output()
        {
            if out.status.success() {
                if let Ok(text) = String::from_utf8(out.stdout) {
                    if let Some(name) = sanitize_bridge_device_name(&text) {
                        return Some(name);
                    }
                }
            }
        }
    }
    None
}

#[cfg(not(target_os = "macos"))]
fn detect_macos_bridge_device_name() -> Option<String> {
    None
}

fn default_bridge_device_name_fallback() -> String {
    for env_key in ["HOSTNAME", "COMPUTERNAME"] {
        if let Ok(val) = std::env::var(env_key) {
            if let Some(name) = sanitize_bridge_device_name(&val) {
                return name;
            }
        }
    }
    "ModelCat Desktop".to_owned()
}

async fn default_bridge_device_name_async(override_name: Option<&str>) -> String {
    if let Some(name) = override_name.and_then(sanitize_bridge_device_name) {
        return name;
    }
    #[cfg(target_os = "macos")]
    {
        let cache = BRIDGE_DEVICE_NAME_CACHE.get_or_init(|| std::sync::Mutex::new(None));
        let cached = {
            let guard = cache.lock().unwrap_or_else(|e| e.into_inner());
            guard
                .as_ref()
                .filter(|(ts, _)| ts.elapsed() < BRIDGE_DEVICE_NAME_CACHE_TTL)
                .map(|(_, val)| val.clone())
        };
        if let Some(hit) = cached {
            if let Some(name) = hit {
                return name;
            }
        } else if let Ok(Ok(detected)) = tokio::time::timeout(
            BRIDGE_DEVICE_NAME_PROBE_TIMEOUT,
            tokio::task::spawn_blocking(detect_macos_bridge_device_name),
        )
        .await
        {
            let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
            *guard = Some((std::time::Instant::now(), detected.clone()));
            if let Some(name) = detected {
                return name;
            }
        }
    }
    default_bridge_device_name_fallback()
}

fn is_valid_bridge_device_id(id: &str) -> bool {
    id.starts_with("mc_dev_")
        && id.len() > "mc_dev_".len()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn load_or_create_bridge_device_id() -> anyhow::Result<String> {
    use std::io::Write;

    let dir = std::path::PathBuf::from(crate::state::data_dir());
    let path = dir.join("bridge_device_id");
    if let Ok(existing) = std::fs::read_to_string(&path) {
        let trimmed = existing.trim();
        if is_valid_bridge_device_id(trimmed) {
            return Ok(trimmed.to_owned());
        }
    }
    std::fs::create_dir_all(&dir)?;
    let generated = format!("mc_dev_{}", uuid::Uuid::new_v4().simple());

    let mut open_opts = std::fs::OpenOptions::new();
    open_opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open_opts.mode(0o600);
    }
    match open_opts.open(&path) {
        Ok(mut file) => {
            file.write_all(format!("{generated}\n").as_bytes())?;
            file.sync_all().ok();
            return Ok(generated);
        }
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
            if let Ok(existing) = std::fs::read_to_string(&path) {
                let trimmed = existing.trim();
                if is_valid_bridge_device_id(trimmed) {
                    return Ok(trimmed.to_owned());
                }
            }
        }
        Err(err) => return Err(err.into()),
    }

    // Existing file was corrupted/invalid; replace atomically.
    let tmp = dir.join(format!("bridge_device_id.{}.tmp", uuid::Uuid::new_v4().simple()));
    std::fs::write(&tmp, format!("{generated}\n"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    if let Err(err) = std::fs::rename(&tmp, &path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err.into());
    }
    Ok(generated)
}

fn json_non_empty_str(v: &Value, path: &[&str]) -> Option<String> {
    let mut cur = v;
    for key in path {
        cur = cur.get(*key)?;
    }
    let trimmed = cur.as_str()?.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

fn parse_strict_optional_u64_at(v: &Value, path: &[&str]) -> Result<Option<u64>, &'static str> {
    let mut cur = v;
    for key in path {
        let Some(next) = cur.get(*key) else {
            return Ok(None);
        };
        cur = next;
    }
    if cur.is_null() {
        return Ok(None);
    }
    if let Some(n) = cur.as_u64() {
        return (n > 0)
            .then_some(Some(n))
            .ok_or("CAT 返回了无效的账号标识");
    }
    if let Some(s) = cur.as_str() {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            return Err("CAT 返回了无效的账号标识");
        }
        let parsed = trimmed
            .parse::<u64>()
            .map_err(|_| "CAT 返回了无效的账号标识")?;
        return (parsed > 0)
            .then_some(Some(parsed))
            .ok_or("CAT 返回了无效的账号标识");
    }
    Err("CAT 返回了无效的账号标识")
}

fn parse_quick_bind_owner_user_id(payload: &Value) -> Result<Option<u64>, &'static str> {
    for path in [
        &["owner_user_id"][..],
        &["node", "owner_user_id"][..],
        &["binding", "owner_user_id"][..],
    ] {
        if let Some(id) = parse_strict_optional_u64_at(payload, path)? {
            return Ok(Some(id));
        }
    }
    Ok(None)
}

fn normalize_quick_bind_gateway_origin(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let mut parsed =
        reqwest::Url::parse(trimmed).map_err(|_| "CAT 返回的网关地址格式无效".to_owned())?;
    let next_scheme = match parsed.scheme() {
        "https" | "wss" => "https",
        "http" | "ws" => "http",
        _ => return Err("CAT 返回的网关协议无效".to_owned()),
    };
    parsed
        .set_scheme(next_scheme)
        .map_err(|_| "CAT 返回的网关协议无效".to_owned())?;
    parsed.set_path("");
    parsed.set_query(None);
    parsed.set_fragment(None);
    crate::cat_relay::validate_gateway_url(parsed.as_str().trim_end_matches('/'))
        .map_err(|e| format!("CAT 返回的网关地址无效：{e}"))
}

fn looks_like_sensitive_secret(msg: &str, api_key: &str) -> bool {
    if !api_key.is_empty() && msg.contains(api_key) {
        return true;
    }
    let lower = msg.to_ascii_lowercase();
    lower.contains("bearer ") || lower.contains("sk-") || lower.contains("node_secret")
}

fn extract_sanitized_remote_error(body: &[u8], api_key: &str) -> Option<String> {
    let parsed = serde_json::from_slice::<Value>(body).ok()?;
    let raw = json_non_empty_str(&parsed, &["error"])
        .or_else(|| json_non_empty_str(&parsed, &["message"]))
        .or_else(|| json_non_empty_str(&parsed, &["detail"]))?;
    if looks_like_sensitive_secret(&raw, api_key) {
        return None;
    }
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let truncated: String = collapsed.chars().take(MAX_QUICK_BIND_ERROR_CHARS).collect();
    let final_msg = truncated.trim();
    (!final_msg.is_empty() && !looks_like_sensitive_secret(final_msg, api_key))
        .then(|| final_msg.to_owned())
}

async fn read_bounded_bytes(
    mut response: reqwest::Response,
    max_bytes: usize,
) -> Result<Vec<u8>, &'static str> {
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "读取 CAT 响应失败")? {
        if data.len().saturating_add(chunk.len()) > max_bytes {
            return Err("CAT 响应体过大");
        }
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}

#[derive(Clone, PartialEq, Eq)]
struct BindingFingerprint {
    gateway_url: String,
    node_id: String,
    node_secret: String,
}

impl BindingFingerprint {
    fn from_opt(binding: Option<&Binding>) -> Option<Self> {
        binding.map(|b| Self {
            gateway_url: b.gateway_url.clone(),
            node_id: b.node_id.clone(),
            node_secret: b.node_secret.clone(),
        })
    }
}

enum QuickBindSource {
    Global {
        origin: String,
        key: String,
    },
    OverrideConn {
        conn_id: String,
        origin: String,
        key: String,
    },
}

impl QuickBindSource {
    fn origin(&self) -> &str {
        match self {
            Self::Global { origin, .. } | Self::OverrideConn { origin, .. } => origin,
        }
    }
    fn key(&self) -> &str {
        match self {
            Self::Global { key, .. } | Self::OverrideConn { key, .. } => key,
        }
    }
}

struct QuickBindCommitGuard<'a> {
    source: &'a QuickBindSource,
    expected_prev_binding: &'a Option<BindingFingerprint>,
}

struct QuickBindFlightGuard {
    app: Arc<App>,
}

impl QuickBindFlightGuard {
    fn try_acquire(app: Arc<App>) -> Option<Self> {
        app.quick_bind_in_flight
            .compare_exchange(
                false,
                true,
                std::sync::atomic::Ordering::AcqRel,
                std::sync::atomic::Ordering::Acquire,
            )
            .ok()
            .map(|_| Self { app })
    }
}

impl Drop for QuickBindFlightGuard {
    fn drop(&mut self) {
        self.app
            .quick_bind_in_flight
            .store(false, std::sync::atomic::Ordering::Release);
    }
}

async fn apply_binding_internal(
    app: &Arc<App>,
    binding: Binding,
    unpause_private_bridge: bool,
    commit_guard: Option<QuickBindCommitGuard<'_>>,
) -> Result<Binding, (StatusCode, String)> {
    if let Err(e) = binding.validate() {
        return Err((StatusCode::BAD_REQUEST, e.to_string()));
    }
    let _guard = app.mutation.lock().await;
    let _setup_guard = if commit_guard.is_some() {
        Some(app.connection_setup.lock().await)
    } else {
        None
    };
    if app.runtime.read().await.active > 0 {
        return Err((
            StatusCode::CONFLICT,
            "请等待当前请求完成后再重新绑定".to_owned(),
        ));
    }
    let prev = app.binding.read().await.clone();
    let cfg = app.config.read().await.clone();
    if let Some(guard) = commit_guard {
        if &BindingFingerprint::from_opt(prev.as_ref()) != guard.expected_prev_binding {
            return Err((
                StatusCode::CONFLICT,
                "节点绑定状态已变更，请重试".to_owned(),
            ));
        }
        match guard.source {
            QuickBindSource::Global { origin, key } => {
                let current_origin = app.effective_global_cat_gateway(&cfg, prev.as_ref());
                let current_key = app
                    .global_cat_key_for_origin(&current_origin, &current_origin)
                    .ok()
                    .flatten();
                if current_origin != *origin || current_key.as_deref() != Some(key.as_str()) {
                    return Err((
                        StatusCode::CONFLICT,
                        "CAT 账号配置已变更，请重试".to_owned(),
                    ));
                }
            }
            QuickBindSource::OverrideConn {
                conn_id,
                origin,
                key,
            } => {
                let valid = connections::find_by_id(conn_id)
                    .ok()
                    .filter(|c| c.enabled && c.protocol == connections::Protocol::CatPlatform)
                    .and_then(|c| {
                        let cur_origin = crate::cat_relay::validate_gateway_url(&c.base).ok()?;
                        (cur_origin == *origin).then_some(c)
                    });
                let still_matches = match valid {
                    Some(conn) => connections::resolve_cat_platform_key(app, &conn, &cfg, None)
                        .await
                        .ok()
                        .as_deref()
                        == Some(key.as_str()),
                    None => false,
                };
                if !still_matches {
                    return Err((
                        StatusCode::CONFLICT,
                        "CAT 账号配置已变更，请重试".to_owned(),
                    ));
                }
            }
        }
    }
    let is_rebind = prev.as_ref().is_some_and(|old| {
        old.gateway_url != binding.gateway_url || old.node_id != binding.node_id
    });
    let secret_changed = prev
        .as_ref()
        .is_some_and(|old| old.node_secret != binding.node_secret);
    if is_rebind {
        if let Err(e) = connections::reset_all_private_bridges(app).await {
            return Err((
                StatusCode::BAD_REQUEST,
                format!("重置远程访问映射失败，已取消重新绑定：{e}"),
            ));
        }
    }
    let old_effective_gw = app.effective_global_cat_gateway(&cfg, prev.as_ref());
    let new_effective_gw = app.effective_global_cat_gateway(&cfg, Some(&binding));
    let clear_global_cat_key =
        cfg.cat_relay.gateway_url.trim().is_empty() && old_effective_gw != new_effective_gw;
    if unpause_private_bridge && cfg.private_bridge_paused {
        if let Err(e) = app.set_private_bridge_paused_locked(false).await {
            return Err((
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("恢复远程访问状态失败：{e}"),
            ));
        }
    }
    let serialized = serde_json::to_string(&binding)
        .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;
    if let Err(e) = keychain::set("node.binding", &serialized) {
        return Err((StatusCode::BAD_REQUEST, e.to_string()));
    }
    if clear_global_cat_key {
        match keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF) {
            Ok(()) => {
                let _ = keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF);
            }
            Err(e) => {
                tracing::warn!(error = %e, "failed to delete global CAT relay key during rebind; keeping origin ref");
            }
        }
    }
    *app.binding.write().await = Some(binding.clone());
    app.shutdown_cat_relays();
    drop(_setup_guard);
    drop(_guard);
    app.clear_all_pending_quote_disables();
    #[cfg(not(test))]
    spawn_egress_proxy_warmup(Arc::clone(app), "node_bound");
    app.private_offers_changed.notify_one();
    if is_rebind || secret_changed {
        app.network_stop.notify_one();
    }
    gateway::sync_private_offers_best_effort(Arc::clone(app));
    Ok(binding)
}

pub(super) async fn bind(State(app): State<Arc<App>>, Json(binding): Json<Binding>) -> Response {
    match apply_binding_internal(&app, binding, false, None).await {
        Ok(_) => Json(json!({"ok":true})).into_response(),
        Err((_, msg)) => error(msg),
    }
}

#[derive(Default, serde::Deserialize)]
pub(super) struct QuickBindRequest {
    #[serde(default)]
    name: Option<String>,
}

pub(super) async fn cat_platform_bridge_quick_bind(
    State(app): State<Arc<App>>,
    body: axum::body::Bytes,
) -> Response {
    let req: QuickBindRequest = if body.iter().all(|b| b.is_ascii_whitespace()) {
        QuickBindRequest::default()
    } else {
        match serde_json::from_slice(&body) {
            Ok(parsed) => parsed,
            Err(err) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": format!("请求体格式无效：{err}") })),
                )
                    .into_response();
            }
        }
    };

    let Some(_flight_guard) = QuickBindFlightGuard::try_acquire(Arc::clone(&app)) else {
        return (
            StatusCode::CONFLICT,
            Json(json!({ "error": "正在开启远程访问，请稍候" })),
        )
            .into_response();
    };

    // Snapshot CAT credentials, current binding fingerprint, and stable device_id under locks,
    // then drop locks BEFORE network I/O.
    let (source, prev_binding_fp, device_id) = {
        let _guard = app.mutation.lock().await;
        let _setup_guard = app.connection_setup.lock().await;
        if app.runtime.read().await.active > 0 {
            return (
                StatusCode::CONFLICT,
                Json(json!({ "error": "请等待当前进行中的请求完成后再开启远程访问" })),
            )
                .into_response();
        }
        let cfg = app.config.read().await.clone();
        let binding = app.binding.read().await.clone();
        let prev_fp = BindingFingerprint::from_opt(binding.as_ref());
        let effective_gateway = app.effective_global_cat_gateway(&cfg, binding.as_ref());
        let global_key = app
            .global_cat_key_for_origin(&effective_gateway, &effective_gateway)
            .ok()
            .flatten();

        let resolved = if let Some(key) = global_key {
            match crate::cat_relay::validate_gateway_url(&effective_gateway) {
                Ok(origin) => Some(QuickBindSource::Global { origin, key }),
                Err(reason) => {
                    return (StatusCode::BAD_REQUEST, Json(json!({ "error": reason })))
                        .into_response();
                }
            }
        } else {
            let mut fallback = None;
            if let Ok(saved_conns) = connections::saved() {
                for conn in saved_conns {
                    if !conn.enabled || conn.protocol != connections::Protocol::CatPlatform {
                        continue;
                    }
                    let Ok(origin) = crate::cat_relay::validate_gateway_url(&conn.base) else {
                        continue;
                    };
                    if let Ok(key) =
                        connections::resolve_cat_platform_key(&app, &conn, &cfg, None).await
                    {
                        if !key.trim().is_empty() {
                            fallback = Some(QuickBindSource::OverrideConn {
                                conn_id: conn.id.clone(),
                                origin,
                                key,
                            });
                            break;
                        }
                    }
                }
            }
            fallback
        };

        let Some(src) = resolved else {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "请先绑定 CAT 账号" })),
            )
                .into_response();
        };

        let device_id = match load_or_create_bridge_device_id() {
            Ok(id) => id,
            Err(err) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "error": format!("初始化本机设备标识失败：{err}") })),
                )
                    .into_response();
            }
        };
        (src, prev_fp, device_id)
    };

    let gateway_origin = source.origin().to_owned();
    let api_key = source.key();
    let device_name = default_bridge_device_name_async(req.name.as_deref()).await;
    let client = match connections::cat_platform_quick_bind_client(&gateway_origin) {
        Ok(c) => c,
        Err(err) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": format!("创建 CAT 请求客户端失败：{err}") })),
            )
                .into_response();
        }
    };
    let endpoint = format!("{gateway_origin}/market/api/private-bridge/quick-bind");
    let resp = match client
        .post(&endpoint)
        .bearer_auth(api_key)
        .header(reqwest::header::USER_AGENT, "ModelCat/0.2")
        .json(&json!({
            "name": device_name,
            "device_id": device_id,
            "capacity": 4,
        }))
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(json!({ "error": "无法连接到 CAT 服务，请检查网络后重试" })),
            )
                .into_response();
        }
    };

    let status = resp.status();
    let raw_bytes = match read_bounded_bytes(resp, MAX_QUICK_BIND_RESPONSE_BYTES).await {
        Ok(b) => b,
        Err(reason) => {
            return (StatusCode::BAD_GATEWAY, Json(json!({ "error": reason }))).into_response();
        }
    };

    if !status.is_success() {
        let remote_msg = extract_sanitized_remote_error(&raw_bytes, api_key);
        let (out_status, message) = match status {
            StatusCode::UNAUTHORIZED => (
                StatusCode::UNAUTHORIZED,
                "CAT API Key 无效或已过期，请前往「设置 → CAT 账号」重新配置".to_owned(),
            ),
            StatusCode::FORBIDDEN => (
                StatusCode::FORBIDDEN,
                remote_msg.unwrap_or_else(|| {
                    "当前 CAT API Key 权限受限（如限制了可用模型），请前往「设置 → CAT 账号」更换完整权限的 CAT API Key 后重试".to_owned()
                }),
            ),
            StatusCode::CONFLICT => (
                StatusCode::CONFLICT,
                remote_msg.unwrap_or_else(|| {
                    "该设备已有在线远程会话，请先断开已有连接后重试".to_owned()
                }),
            ),
            StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY => (
                StatusCode::BAD_REQUEST,
                remote_msg.unwrap_or_else(|| "CAT 拒绝了当前绑定参数，请检查后重试".to_owned()),
            ),
            StatusCode::TOO_MANY_REQUESTS => (
                StatusCode::TOO_MANY_REQUESTS,
                "请求过于频繁，请稍后重试".to_owned(),
            ),
            StatusCode::NOT_FOUND => (
                StatusCode::BAD_GATEWAY,
                "当前 CAT 网关暂不支持自动开启，请使用下方「高级：手动导入绑定配置」".to_owned(),
            ),
            _ => (
                StatusCode::BAD_GATEWAY,
                format!("CAT 服务返回异常（HTTP {}），请稍后重试", status.as_u16()),
            ),
        };
        return (out_status, Json(json!({ "error": message }))).into_response();
    }

    let payload: Value = match serde_json::from_slice::<Value>(&raw_bytes) {
        Ok(v) if v.is_object() => v,
        _ => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(json!({ "error": "CAT 返回了无效的绑定响应格式" })),
            )
                .into_response();
        }
    };

    let node_id = json_non_empty_str(&payload, &["node_id"])
        .or_else(|| json_non_empty_str(&payload, &["node", "id"]))
        .or_else(|| json_non_empty_str(&payload, &["binding", "node_id"]));
    let node_secret = json_non_empty_str(&payload, &["node_secret"])
        .or_else(|| json_non_empty_str(&payload, &["binding", "node_secret"]));
    let gateway_public_key = json_non_empty_str(&payload, &["gateway_public_key"])
        .or_else(|| json_non_empty_str(&payload, &["binding", "gateway_public_key"]));
    let (Some(node_id), Some(node_secret), Some(gateway_public_key)) =
        (node_id, node_secret, gateway_public_key)
    else {
        return (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "error": "CAT 返回的绑定配置缺少必要凭据字段" })),
        )
            .into_response();
    };

    let raw_gateway_url = json_non_empty_str(&payload, &["gateway_url"])
        .or_else(|| json_non_empty_str(&payload, &["binding", "gateway_url"]))
        .or_else(|| json_non_empty_str(&payload, &["gateway_ws_url"]))
        .or_else(|| json_non_empty_str(&payload, &["binding", "gateway_ws_url"]));
    let resolved_gateway_url = match raw_gateway_url {
        Some(raw) => match normalize_quick_bind_gateway_origin(&raw) {
            Ok(origin) if origin == gateway_origin => origin,
            Ok(_) => {
                return (
                    StatusCode::BAD_GATEWAY,
                    Json(json!({ "error": "CAT 返回的网关地址与当前账号网关不一致，已取消绑定" })),
                )
                    .into_response();
            }
            Err(msg) => {
                return (StatusCode::BAD_GATEWAY, Json(json!({ "error": msg }))).into_response();
            }
        },
        None => gateway_origin.clone(),
    };

    let currency = json_non_empty_str(&payload, &["currency"])
        .or_else(|| json_non_empty_str(&payload, &["binding", "currency"]))
        .unwrap_or_else(|| "USD".to_owned());
    let owner_user_id = match parse_quick_bind_owner_user_id(&payload) {
        Ok(id) => id,
        Err(msg) => {
            return (StatusCode::BAD_GATEWAY, Json(json!({ "error": msg }))).into_response();
        }
    };
    let node_name = json_non_empty_str(&payload, &["node_name"])
        .or_else(|| json_non_empty_str(&payload, &["node", "name"]))
        .or_else(|| json_non_empty_str(&payload, &["binding", "node_name"]))
        .and_then(|s| sanitize_bridge_device_name(&s))
        .unwrap_or_else(|| device_name.clone());
    let reused = payload
        .get("reused")
        .and_then(Value::as_bool)
        .unwrap_or(status == StatusCode::OK);

    let binding = Binding {
        gateway_url: resolved_gateway_url,
        node_id,
        node_secret,
        gateway_public_key,
        currency,
        owner_user_id,
        node_name: Some(node_name),
    };

    let commit_guard = QuickBindCommitGuard {
        source: &source,
        expected_prev_binding: &prev_binding_fp,
    };
    match apply_binding_internal(&app, binding, true, Some(commit_guard)).await {
        Ok(applied) => Json(json!({
            "ok": true,
            "node_id": applied.node_id,
            "node_name": applied.node_name,
            "gateway_url": applied.gateway_url,
            "currency": applied.currency,
            "reused": reused,
        }))
        .into_response(),
        Err((code, msg)) => (code, Json(json!({ "error": msg }))).into_response(),
    }
}
pub(super) async fn unbind(State(app): State<Arc<App>>) -> Response {
    let _guard = app.mutation.lock().await;
    if app.runtime.read().await.active > 0 {
        return (
            StatusCode::CONFLICT,
            Json(json!({ "error": "请等待当前请求完成后再解绑" })),
        )
            .into_response();
    }
    let prev = app.binding.read().await.clone();
    let persisted_present = match keychain::get("node.binding") {
        Ok(v) => v.is_some(),
        Err(e) => return error(format!("读取节点绑定失败：{e}")),
    };
    if prev.is_none() && !persisted_present {
        return Json(json!({ "ok": true, "unbound": true })).into_response();
    }
    if let Err(e) = connections::reset_all_private_bridges(&app).await {
        return error(format!("重置远程访问映射失败，已取消解绑：{e}"));
    }
    let cfg = app.config.read().await.clone();
    let old_effective_gw = app.effective_global_cat_gateway(&cfg, prev.as_ref());
    let new_effective_gw = app.effective_global_cat_gateway(&cfg, None);
    let clear_global_cat_key =
        cfg.cat_relay.gateway_url.trim().is_empty() && old_effective_gw != new_effective_gw;
    if !cfg.paused {
        if let Err(e) = app.set_paused_locked(true).await {
            return error(format!("暂停节点接单状态持久化失败，已取消解绑：{e}"));
        }
    }
    if let Err(e) = keychain::delete("node.binding") {
        return error(format!("移除节点绑定失败：{e}"));
    }
    if clear_global_cat_key {
        match keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF) {
            Ok(()) => {
                let _ = keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF);
            }
            Err(e) => {
                tracing::warn!(error = %e, "failed to delete global CAT relay key during unbind; keeping origin ref");
            }
        }
    }
    *app.binding.write().await = None;
    {
        let mut rt = app.runtime.write().await;
        if rt.connection != "drained" {
            rt.connection = "unbound".into();
            rt.connected_at = 0;
            rt.connecting_since = 0;
            rt.retry_at = 0;
            rt.last_error.clear();
        }
    }
    app.shutdown_cat_relays();
    drop(_guard);
    app.clear_all_pending_quote_disables();
    app.private_offers_changed.notify_one();
    app.network_stop.notify_one();
    Json(json!({ "ok": true, "unbound": true })).into_response()
}
