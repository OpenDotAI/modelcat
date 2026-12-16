use std::collections::BTreeSet;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

#[cfg(debug_assertions)]
use super::FALLBACK_DEV_SINGBOX_PATH;
use super::{
    EgressProfile, EngineMode, TUN_CONFLICT_CACHE_TTL, TUN_CONFLICT_PROBE_TIMEOUT,
};

/// Locate the embedded / trimmed `sing-box` binary in priority order:
/// 1. `MODELCAT_SINGBOX_BIN` env var (if set & exists)
/// 2. Adjacent app bundle path `Contents/Resources/bin/sing-box` relative to `current_exe()`
/// 3. Sibling binary `sing-box-trimmed` (or `sing-box`) next to `current_exe()`,
///    or `/Volumes/Lexar SSD/Dev/modelcat/builds/sing-box-trimmed`
pub fn find_singbox_binary() -> Option<PathBuf> {
    if let Some(raw) = std::env::var_os("MODELCAT_SINGBOX_BIN") {
        let p = PathBuf::from(raw);
        if !p.as_os_str().is_empty() && p.is_file() {
            return Some(p);
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            // macOS .app bundle: <App>.app/Contents/MacOS/<bin> -> ../Resources/bin/sing-box
            if let Some(contents_dir) = exe_dir.parent() {
                let bundle_bin = contents_dir.join("Resources/bin/sing-box");
                if bundle_bin.is_file() {
                    return Some(bundle_bin);
                }
            }
            // Alternate adjacent layout: <dir>/Contents/Resources/bin/sing-box
            let adj_bundle_bin = exe_dir.join("Contents/Resources/bin/sing-box");
            if adj_bundle_bin.is_file() {
                return Some(adj_bundle_bin);
            }
            // Sibling binaries next to current_exe()
            for name in ["sing-box-trimmed", "sing-box"] {
                let sibling = exe_dir.join(name);
                if sibling.is_file() {
                    return Some(sibling);
                }
            }
        }
    }

    #[cfg(debug_assertions)]
    {
        let dev_path = PathBuf::from(FALLBACK_DEV_SINGBOX_PATH);
        if dev_path.is_file() {
            return Some(dev_path);
        }
    }

    None
}

/// Canary domain used by ModelCat to verify the real `anytls-out` exit IP.
pub(super) const EGRESS_CANARY_DOMAIN: &str = "challenges.cloudflare.com";

/// Built-in fallback AI/dev allowlist used when CAT's egress profile omits `rules.ai_domains`.
pub(super) const DEFAULT_AI_DOMAINS: &[&str] = &[
    "openai.com",
    "chatgpt.com",
    "oaistatic.com",
    "oaiusercontent.com",
    "anthropic.com",
    "claude.ai",
    "claude.com",
    "clau.de",
    "generativelanguage.googleapis.com",
    "aiplatform.googleapis.com",
    "gemini.google.com",
    "aistudio.google.com",
    "oauth2.googleapis.com",
    "www.googleapis.com",
    "openidconnect.googleapis.com",
    "cloudcode-pa.googleapis.com",
    "daily-cloudcode-pa.googleapis.com",
    "daily-cloudcode-pa.sandbox.googleapis.com",
    "cloudaicompanion.googleapis.com",
    "accounts.google.com",
    "antigravity.google",
    "gstatic.com",
    "cursor.sh",
    "cursor.com",
    "cursorapi.com",
    EGRESS_CANARY_DOMAIN,
    "deepseek.com",
    "openrouter.ai",
    "x.ai",
    "api.githubcopilot.com",
    "copilot-proxy.githubusercontent.com",
    "github.com",
    "githubusercontent.com",
];

/// Compute the normalized, deduplicated AI/dev domain allowlist for `profile`.
///
/// - Trims, lowercases, and deduplicates non-empty entries from `profile.rules.ai_domains`
///   while preserving first-seen order.
/// - Falls back to [`DEFAULT_AI_DOMAINS`] when `profile.rules.ai_domains` has no valid entries
///   so `LocalProxy` never falls back to acting as a global proxy.
/// - Always ensures `challenges.cloudflare.com` is included so ModelCat's own egress canary
///   check always tests the real `anytls-out` exit IP.
pub fn effective_ai_domains(profile: &EgressProfile) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut domains = Vec::new();

    for raw in &profile.rules.ai_domains {
        let normalized = raw.trim().to_ascii_lowercase();
        if !normalized.is_empty() && seen.insert(normalized.clone()) {
            domains.push(normalized);
        }
    }

    if domains.is_empty() {
        for &fallback in DEFAULT_AI_DOMAINS {
            let normalized = fallback.to_owned();
            if seen.insert(normalized.clone()) {
                domains.push(normalized);
            }
        }
    }

    if seen.insert(EGRESS_CANARY_DOMAIN.to_owned()) {
        domains.push(EGRESS_CANARY_DOMAIN.to_owned());
    }

    domains
}

/// Generate a valid `sing-box` v1.12–v1.14 JSON configuration for `profile`.
///
/// - `EngineMode::LocalProxy`: binds `mixed-in` on `127.0.0.1:<listen_port>`, routes
///   [`effective_ai_domains`] fail-closed through `anytls-out`, and routes all other
///   non-AI traffic directly (`final: "direct-out"`). Applies to both `shared` and
///   `dedicated` tiers so `LocalProxy` never acts as a global VPN.
/// - `EngineMode::ProcessTun`: adds `tun-in` (dual-stack `172.19.0.1/30` + `fdfe:dcba:9876::1/126`,
///   `auto_route: true`, `strict_route: false`, `stack: "system"`), `dns` routing protected AI
///   domains/processes via remote DoH (`1.1.1.1` through `anytls-out`) and local fallback,
///   `route.auto_detect_interface: true`, `sniff` + `hijack-dns`, and selective rules routing
///   `mixed-in`, `ai_processes`, and `ai_domains` via `anytls-out` (`final: "direct-out"`).
pub fn build_singbox_config(
    profile: &EgressProfile,
    listen_port: u16,
    mode: EngineMode,
) -> serde_json::Value {
    let mut inbounds = vec![serde_json::json!({
        "type": "mixed",
        "tag": "mixed-in",
        "listen": "127.0.0.1",
        "listen_port": listen_port,
    })];

    if mode == EngineMode::ProcessTun {
        inbounds.push(serde_json::json!({
            "type": "tun",
            "tag": "tun-in",
            "address": ["172.19.0.1/30", "fdfe:dcba:9876::1/126"],
            "auto_route": true,
            "strict_route": false,
            "stack": "system",
        }));
    }

    let server_name = if !profile.anytls.sni.trim().is_empty() {
        profile.anytls.sni.trim()
    } else {
        profile.anytls.server.trim()
    };

    let outbounds = vec![
        serde_json::json!({
            "type": "anytls",
            "tag": "anytls-out",
            "server": profile.anytls.server.trim(),
            "server_port": profile.anytls.server_port,
            "password": profile.anytls.password,
            "tls": {
                "enabled": true,
                "server_name": server_name,
                "insecure": profile.anytls.insecure,
            },
        }),
        serde_json::json!({
            "type": "direct",
            "tag": "direct-out",
        }),
    ];

    match mode {
        EngineMode::LocalProxy => {
            let ai_domains = effective_ai_domains(profile);
            serde_json::json!({
                "log": {
                    "level": "warn",
                    "timestamp": true,
                },
                "inbounds": inbounds,
                "outbounds": outbounds,
                "route": {
                    "rules": [
                        {
                            "domain_suffix": ai_domains,
                            "outbound": "anytls-out",
                        }
                    ],
                    "final": "direct-out",
                },
            })
        }
        EngineMode::ProcessTun => {
            let ai_processes: Vec<&str> = profile
                .rules
                .ai_processes
                .iter()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .collect();
            let ai_domains: Vec<&str> = profile
                .rules
                .ai_domains
                .iter()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .collect();

            let mut dns_rules = Vec::new();
            if !ai_domains.is_empty() {
                dns_rules.push(serde_json::json!({
                    "domain_suffix": ai_domains,
                    "server": "dns-remote",
                }));
            }
            if !ai_processes.is_empty() {
                dns_rules.push(serde_json::json!({
                    "process_name": ai_processes,
                    "server": "dns-remote",
                }));
            }

            let mut route_rules = vec![
                serde_json::json!({ "action": "sniff" }),
                serde_json::json!({ "protocol": "dns", "action": "hijack-dns" }),
                serde_json::json!({
                    "inbound": ["mixed-in"],
                    "outbound": "anytls-out",
                }),
            ];
            if !ai_processes.is_empty() {
                route_rules.push(serde_json::json!({
                    "process_name": ai_processes,
                    "outbound": "anytls-out",
                }));
            }
            if !ai_domains.is_empty() {
                route_rules.push(serde_json::json!({
                    "domain_suffix": ai_domains,
                    "outbound": "anytls-out",
                }));
            }

            serde_json::json!({
                "log": {
                    "level": "warn",
                    "timestamp": true,
                },
                "dns": {
                    "servers": [
                        {
                            "type": "https",
                            "tag": "dns-remote",
                            "server": "1.1.1.1",
                            "detour": "anytls-out",
                        },
                        {
                            "type": "local",
                            "tag": "dns-local",
                        },
                    ],
                    "rules": dns_rules,
                    "final": "dns-local",
                },
                "inbounds": inbounds,
                "outbounds": outbounds,
                "route": {
                    "auto_detect_interface": true,
                    "default_domain_resolver": "dns-local",
                    "rules": route_rules,
                    "final": "direct-out",
                },
            })
        }
    }
}

/// Detect whether another VPN/proxy virtual network interface (`utun*`) already
/// owns global IPv4 routing (`0/1`, `128.0/1`, or a non-interface-scoped `default`).
///
/// Returns a clear user-facing warning message when a conflict is found so
/// `ProcessTun` mode never silently disrupts an existing VPN/proxy setup.
pub fn detect_existing_tun_conflict() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let output = Command::new("netstat")
            .args(["-rn", "-f", "inet"])
            .stdin(Stdio::null())
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&output.stdout);
        parse_netstat_tun_conflict(&text)
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

pub(super) type TunConflictCacheEntry = (Instant, Option<String>);
static TUN_CONFLICT_CACHE: OnceLock<Mutex<Option<TunConflictCacheEntry>>> = OnceLock::new();

pub(super) async fn detect_tun_conflict_with<F>(
    cache: &Mutex<Option<TunConflictCacheEntry>>,
    ttl: Duration,
    timeout: Duration,
    probe: F,
) -> Option<String>
where
    F: FnOnce() -> Option<String> + Send + 'static,
{
    {
        let guard = cache.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((checked_at, cached)) = guard.as_ref() {
            if checked_at.elapsed() < ttl {
                return cached.clone();
            }
        }
    }

    match tokio::time::timeout(timeout, tokio::task::spawn_blocking(probe)).await {
        Ok(Ok(result)) => {
            let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
            *guard = Some((Instant::now(), result.clone()));
            result
        }
        Ok(Err(err)) => {
            tracing::debug!(error = %err, "tun conflict probe blocking task failed");
            None
        }
        Err(_) => {
            tracing::debug!(
                timeout_ms = timeout.as_millis() as u64,
                "tun conflict probe timed out; skipping to avoid stalling async workers"
            );
            None
        }
    }
}

/// Non-blocking, TTL-cached, timeout-bounded wrapper around [`detect_existing_tun_conflict`].
///
/// Safe to call from Tokio async request handlers even while macOS route tables are
/// transitioning during Wi-Fi / VPN recovery.
pub async fn detect_existing_tun_conflict_async() -> Option<String> {
    let cache = TUN_CONFLICT_CACHE.get_or_init(|| Mutex::new(None));
    detect_tun_conflict_with(
        cache,
        TUN_CONFLICT_CACHE_TTL,
        TUN_CONFLICT_PROBE_TIMEOUT,
        detect_existing_tun_conflict,
    )
    .await
}

/// Pure parser for macOS `netstat -rn -f inet` output to detect non-ModelCat `utun` global route owners.
pub fn parse_netstat_tun_conflict(netstat_stdout: &str) -> Option<String> {
    let mut conflicting_ifaces: BTreeSet<String> = BTreeSet::new();

    for raw_line in netstat_stdout.lines() {
        let line = raw_line.trim();
        if line.is_empty()
            || line.starts_with("Routing")
            || line.starts_with("Internet")
            || line.starts_with("Destination")
        {
            continue;
        }
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 4 {
            continue;
        }
        let dest = cols[0];
        let flags = cols[2];
        let netif = cols[3];

        if !netif.starts_with("utun") {
            continue;
        }
        // On macOS, interface-scoped routes carry the `I` (RTF_IFSCOPE) flag
        // (e.g., Tailscale's per-interface routes) and do not hijack global traffic.
        if flags.contains('I') {
            continue;
        }

        let is_split_default = matches!(dest, "0/1" | "128.0/1" | "0.0.0.0/1" | "128.0.0.0/1");
        let is_global_default = dest == "default";

        if is_split_default || is_global_default {
            conflicting_ifaces.insert(netif.to_owned());
        }
    }

    if conflicting_ifaces.is_empty() {
        return None;
    }

    let joined = conflicting_ifaces
        .into_iter()
        .collect::<Vec<_>>()
        .join(", ");
    Some(format!(
        "检测到系统已存在其他全局代理或 VPN 虚拟网卡（{joined}），启用系统级接管可能产生路由冲突；建议先关闭现有全局虚拟网卡，或继续使用本地代理模式。"
    ))
}
