use anyhow::{anyhow, bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::{Signature, VerifyingKey};
use flate2::read::GzDecoder;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    cmp::Ordering,
    collections::{BTreeMap, VecDeque},
    ffi::OsString,
    fs,
    io::{Read, Seek, SeekFrom, Write},
    path::{Component, Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering as AtomicOrdering},
    time::{Duration, Instant},
};
use tar::{Archive, EntryType};
use tokio::sync::Mutex;

/// Embedded Ed25519 verifying key (32-byte raw public key, standard base64).
///
/// SECURITY INVARIANT: Production builds ALWAYS verify update manifests and archives
/// against this compiled-in public key. No environment variable may ever override it.
pub const DEFAULT_UPDATE_PUBLIC_KEY_B64: &str = "AvJGjfwhEtnpv86L5FntKZjDpzv4Tn/dh3YtMvFQtQk=";

/// Default GitHub Releases manifest URL for the latest signed ModelCat release.
pub const DEFAULT_UPDATE_MANIFEST_URL: &str =
    "https://github.com/OpenDotAI/modelcat/releases/latest/download/latest.json";

/// Maximum accepted manifest payload size (256 KiB).
pub const MAX_MANIFEST_BYTES: usize = 256 * 1024;

/// Maximum accepted update archive download size (128 MiB).
pub const MAX_ARCHIVE_BYTES: u64 = 128 * 1024 * 1024;

/// Maximum total uncompressed bytes allowed during tar.gz extraction (256 MiB).
pub const MAX_EXTRACTED_BYTES: u64 = 256 * 1024 * 1024;

/// Maximum total decompressed gzip stream bytes allowed before aborting (256 MiB).
/// Guards against PAX header / zero-block decompression bombs that bypass per-file limits.
pub const MAX_DECOMPRESSED_STREAM_BYTES: u64 = 256 * 1024 * 1024;

/// Maximum total entries allowed inside a single update tar.gz archive.
pub const MAX_EXTRACTED_ENTRIES: usize = 4096;

/// Maximum HTTP redirect hops followed when downloading manifest or archive.
const MAX_REDIRECTS: usize = 5;

/// In-memory check cache TTL (10 minutes).
pub const UPDATE_CHECK_CACHE_TTL: Duration = Duration::from_secs(600);

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const MANIFEST_TIMEOUT: Duration = Duration::from_secs(20);
const ARCHIVE_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpdateManifest {
    pub version: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub pub_date: String,
    pub platforms: BTreeMap<String, PlatformAsset>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlatformAsset {
    pub url: String,
    pub sha256: String,
    pub signature: String,
    pub kind: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum InstallTarget {
    MacApp { app_path: PathBuf, exe_path: PathBuf },
    UnixBinary { exe_path: PathBuf },
}

impl InstallTarget {
    pub fn expected_kind(&self) -> &'static str {
        match self {
            Self::MacApp { .. } => "macos-app",
            Self::UnixBinary { .. } => "unix-binary",
        }
    }

    pub fn parent_dir(&self) -> Option<&Path> {
        match self {
            Self::MacApp { app_path, .. } => app_path.parent(),
            Self::UnixBinary { exe_path } => exe_path.parent(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RestartTarget {
    MacApp(PathBuf),
    Binary(PathBuf),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct UpdateCheckReport {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub platform_supported: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_sha256: Option<String>,
    pub target: String,
    pub install_kind: String,
    pub can_apply: bool,
    pub cannot_apply_reason: Option<String>,
    pub notes: String,
    pub pub_date: String,
    pub checked_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Optional parameters when checking for updates.
#[derive(Clone, Debug, Default)]
pub struct CheckOptions {
    /// ModelCat's configured `config.upstream_proxy` (`"auto"`, `"off"`, or explicit proxy URL).
    pub upstream_proxy: Option<String>,
}

/// Optional pinning & verification parameters when applying an update.
#[derive(Clone, Debug)]
pub struct ApplyOptions {
    /// If set, abort if the fetched manifest version no longer matches what the user confirmed.
    pub expected_version: Option<String>,
    /// If set, abort if the fetched asset SHA-256 no longer matches what the user confirmed.
    pub expected_sha256: Option<String>,
    /// On macOS, verify staged `ModelCat.app` via `/usr/bin/codesign --verify --deep --strict`.
    /// Always `true` in production; may be set `false` only for synthetic mock-bundle tests.
    pub verify_codesign: bool,
    /// ModelCat's configured `config.upstream_proxy` (`"auto"`, `"off"`, or explicit proxy URL).
    pub upstream_proxy: Option<String>,
}

impl Default for ApplyOptions {
    fn default() -> Self {
        Self {
            expected_version: None,
            expected_sha256: None,
            verify_codesign: true,
            upstream_proxy: None,
        }
    }
}

/// Typed error returned when another process or task already holds the update apply lock.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UpdateInProgressError;

impl std::fmt::Display for UpdateInProgressError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("正在下载并安装更新，请稍候")
    }
}

impl std::error::Error for UpdateInProgressError {}

pub fn is_update_in_progress_error(err: &anyhow::Error) -> bool {
    err.downcast_ref::<UpdateInProgressError>().is_some()
}

#[derive(Clone, Debug)]
pub struct ApplyOutcome {
    pub previous_version: String,
    pub updated_to: String,
    pub restart_target: RestartTarget,
}

struct CachedCheck {
    fetched_at: Instant,
    upstream_proxy: Option<String>,
    report: UpdateCheckReport,
}

/// Shared runtime state for update checks (10-minute cache) and single-flight apply locking.
#[derive(Default)]
pub struct UpdaterState {
    cache: Mutex<Option<CachedCheck>>,
    apply_in_flight: AtomicBool,
}

pub struct ApplyLockGuard<'a> {
    flag: &'a AtomicBool,
    keep_locked: bool,
}

impl<'a> ApplyLockGuard<'a> {
    /// Keep the lock set when the process is about to shut down and restart.
    pub fn keep_locked_for_restart(&mut self) {
        self.keep_locked = true;
    }
}

impl Drop for ApplyLockGuard<'_> {
    fn drop(&mut self) {
        if !self.keep_locked {
            self.flag.store(false, AtomicOrdering::SeqCst);
        }
    }
}

impl UpdaterState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn try_begin_apply(&self) -> Option<ApplyLockGuard<'_>> {
        if self
            .apply_in_flight
            .compare_exchange(false, true, AtomicOrdering::SeqCst, AtomicOrdering::SeqCst)
            .is_ok()
        {
            Some(ApplyLockGuard {
                flag: &self.apply_in_flight,
                keep_locked: false,
            })
        } else {
            None
        }
    }

    pub async fn check(&self, force: bool, options: CheckOptions) -> UpdateCheckReport {
        if !force {
            let guard = self.cache.lock().await;
            if let Some(cached) = guard.as_ref() {
                if cached.fetched_at.elapsed() < UPDATE_CHECK_CACHE_TTL
                    && cached.upstream_proxy == options.upstream_proxy
                {
                    return cached.report.clone();
                }
            }
        }
        let report = check_for_update_report(None, &options).await;
        if report.error.is_none() {
            *self.cache.lock().await = Some(CachedCheck {
                fetched_at: Instant::now(),
                upstream_proxy: options.upstream_proxy,
                report: report.clone(),
            });
        }
        report
    }

    pub async fn invalidate_cache(&self) {
        *self.cache.lock().await = None;
    }
}

/// Current compiled-in ModelCat version (`MODELCAT_VERSION` if set at build time, else `CARGO_PKG_VERSION`).
pub fn current_version() -> &'static str {
    option_env!("MODELCAT_VERSION")
        .filter(|v| !v.trim().is_empty())
        .unwrap_or(env!("CARGO_PKG_VERSION"))
}

/// Current compile-time release target triple.
pub fn current_target() -> &'static str {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "aarch64-apple-darwin"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "x86_64-apple-darwin"
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64", target_env = "gnu"))]
    {
        "x86_64-unknown-linux-gnu"
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64", target_env = "gnu"))]
    {
        "aarch64-unknown-linux-gnu"
    }
    #[cfg(not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "x86_64", target_env = "gnu"),
        all(target_os = "linux", target_arch = "aarch64", target_env = "gnu")
    )))]
    {
        "unknown"
    }
}

/// Resolve the production manifest URL (`override_url` -> `MODELCAT_UPDATE_URL` -> default GitHub Releases URL).
/// Note: The returned URL is STILL validated against `validate_update_url(..., false)`.
pub fn resolve_manifest_url(override_url: Option<&str>) -> String {
    if let Some(url) = override_url.map(str::trim).filter(|s| !s.is_empty()) {
        return url.to_owned();
    }
    if let Ok(env_url) = std::env::var("MODELCAT_UPDATE_URL") {
        let trimmed = env_url.trim();
        if !trimmed.is_empty() {
            return trimmed.to_owned();
        }
    }
    DEFAULT_UPDATE_MANIFEST_URL.to_owned()
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum PreIdent {
    Num(u64),
    Alpha(String),
}

impl Ord for PreIdent {
    fn cmp(&self, other: &Self) -> Ordering {
        match (self, other) {
            (Self::Num(a), Self::Num(b)) => a.cmp(b),
            (Self::Num(_), Self::Alpha(_)) => Ordering::Less,
            (Self::Alpha(_), Self::Num(_)) => Ordering::Greater,
            (Self::Alpha(a), Self::Alpha(b)) => a.cmp(b),
        }
    }
}

impl PartialOrd for PreIdent {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// ModelCat release track ordering within the same `major.minor.patch`:
///
/// - Standard prereleases (`-alpha.1`, `-beta.2`, `-rc.1`) sort BEFORE the base release.
/// - ModelCat's continuous release workflow tags build #1 as `v0.2.0` and subsequent builds
///   as `v0.2.0-build.2`, `v0.2.0-build.8`, `v0.2.0-build.10`, etc. Therefore `-build.<N>` is
///   ordered as a post-release build counter (`Release(N)`) where base `0.2.0` has `N = 0`:
///   `0.2.0-rc.1 < 0.2.0 < 0.2.0-build.2 < 0.2.0-build.8 < 0.2.0-build.10 < 0.2.1 < 0.3.0`.
#[derive(Clone, Debug, PartialEq, Eq)]
enum ReleaseTrack {
    PreRelease(Vec<PreIdent>),
    Release(u64),
}

impl Ord for ReleaseTrack {
    fn cmp(&self, other: &Self) -> Ordering {
        match (self, other) {
            (Self::PreRelease(a), Self::PreRelease(b)) => {
                for (ia, ib) in a.iter().zip(b.iter()) {
                    let ord = ia.cmp(ib);
                    if ord != Ordering::Equal {
                        return ord;
                    }
                }
                a.len().cmp(&b.len())
            }
            (Self::PreRelease(_), Self::Release(_)) => Ordering::Less,
            (Self::Release(_), Self::PreRelease(_)) => Ordering::Greater,
            (Self::Release(a), Self::Release(b)) => a.cmp(b),
        }
    }
}

impl PartialOrd for ReleaseTrack {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct ParsedVersion {
    major: u64,
    minor: u64,
    patch: u64,
    track: ReleaseTrack,
}

fn parse_version(raw: &str) -> Result<ParsedVersion> {
    let trimmed = raw.trim();
    ensure!(
        !trimmed.is_empty() && trimmed.is_ascii(),
        "invalid version string {raw:?}"
    );
    let stripped = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    ensure!(
        !stripped.is_empty()
            && stripped
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-'),
        "invalid version characters in {raw:?}"
    );

    let (core, suffix) = match stripped.split_once('-') {
        Some((c, s)) => (c, Some(s)),
        None => (stripped, None),
    };

    let mut nums = core.split('.');
    let major_str = nums.next().context("missing major version")?;
    let minor_str = nums.next().context("missing minor version")?;
    let patch_str = nums.next().context("missing patch version")?;
    ensure!(
        nums.next().is_none(),
        "too many version components in {raw:?}"
    );
    for part in [major_str, minor_str, patch_str] {
        ensure!(
            !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()),
            "invalid numeric version component in {raw:?}"
        );
    }
    let major: u64 = major_str
        .parse()
        .with_context(|| format!("invalid major version in {raw:?}"))?;
    let minor: u64 = minor_str
        .parse()
        .with_context(|| format!("invalid minor version in {raw:?}"))?;
    let patch: u64 = patch_str
        .parse()
        .with_context(|| format!("invalid patch version in {raw:?}"))?;

    let track = match suffix {
        None => ReleaseTrack::Release(0),
        Some(s) => {
            ensure!(!s.is_empty(), "empty prerelease suffix in {raw:?}");
            if let Some(build_str) = s.strip_prefix("build.") {
                if !build_str.is_empty() && build_str.bytes().all(|b| b.is_ascii_digit()) {
                    let build_num: u64 = build_str
                        .parse()
                        .with_context(|| format!("invalid build number in {raw:?}"))?;
                    ReleaseTrack::Release(build_num)
                } else {
                    ReleaseTrack::PreRelease(parse_prerelease_idents(s)?)
                }
            } else {
                ReleaseTrack::PreRelease(parse_prerelease_idents(s)?)
            }
        }
    };

    Ok(ParsedVersion {
        major,
        minor,
        patch,
        track,
    })
}

fn parse_prerelease_idents(s: &str) -> Result<Vec<PreIdent>> {
    let mut out = Vec::new();
    for part in s.split('.') {
        ensure!(!part.is_empty(), "empty prerelease identifier in {s:?}");
        ensure!(
            part.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-'),
            "invalid prerelease identifier in {s:?}"
        );
        if part.bytes().all(|b| b.is_ascii_digit()) {
            let n: u64 = part
                .parse()
                .with_context(|| format!("invalid numeric prerelease {part:?}"))?;
            out.push(PreIdent::Num(n));
        } else {
            out.push(PreIdent::Alpha(part.to_owned()));
        }
    }
    Ok(out)
}

/// Compare two ModelCat version strings strictly (no lexicographic fallback).
///
/// Treats `-build.<N>` as a post-release build counter (`0.2.0 < 0.2.0-build.2 < 0.2.0-build.10 < 0.2.1`)
/// while preserving SemVer 2.0 ordering for other prereleases (`0.2.1-rc.1 < 0.2.1`).
pub fn compare_versions(a: &str, b: &str) -> Result<Ordering> {
    let pa = parse_version(a)?;
    let pb = parse_version(b)?;
    Ok(pa.cmp(&pb))
}

/// Strip ANSI escape sequences and non-printable control characters (keeping `\n` and `\t`)
/// from untrusted release notes before printing to a terminal.
pub fn sanitize_terminal_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            match chars.peek().copied() {
                Some('[') => {
                    chars.next();
                    // CSI: parameter bytes 0x30..=0x3F, intermediate 0x20..=0x2F, final 0x40..=0x7E
                    while let Some(c) = chars.next() {
                        if ('@'..='~').contains(&c) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    // OSC: terminated by BEL (\x07) or ST (\x1b\\)
                    while let Some(c) = chars.next() {
                        if c == '\x07' {
                            break;
                        }
                        if c == '\x1b' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                Some(next) if ('@'..='_').contains(&next) => {
                    chars.next();
                }
                _ => {}
            }
            continue;
        }
        if ch == '\u{009b}' {
            // 8-bit CSI
            while let Some(c) = chars.next() {
                if ('@'..='~').contains(&c) {
                    break;
                }
            }
            continue;
        }
        if ch == '\n' || ch == '\t' {
            out.push(ch);
        } else if !ch.is_control() {
            out.push(ch);
        }
    }
    out
}

/// Construct the canonical Ed25519 signing message binding version, target, kind, and archive SHA-256.
pub fn canonical_signing_message(
    version: &str,
    target: &str,
    kind: &str,
    sha256_hex: &str,
) -> String {
    format!(
        "modelcat-update-v1\n{}\n{}\n{}\n{}\n",
        version.trim().trim_start_matches(['v', 'V']),
        target.trim(),
        kind.trim(),
        sha256_hex.trim().to_ascii_lowercase()
    )
}

/// Verify an Ed25519 signature over the canonical update artifact message using strict verification.
pub fn verify_artifact_signature(
    version: &str,
    target: &str,
    kind: &str,
    sha256_hex: &str,
    signature_b64: &str,
    public_key_b64: &str,
) -> Result<()> {
    let sha_trimmed = sha256_hex.trim();
    ensure!(
        sha_trimmed.len() == 64 && sha_trimmed.bytes().all(|b| b.is_ascii_hexdigit()),
        "无效的 SHA-256 摘要格式"
    );
    let pk_raw = B64
        .decode(public_key_b64.trim())
        .context("更新公钥 Base64 格式无效")?;
    let pk_bytes: [u8; 32] = pk_raw
        .try_into()
        .map_err(|_| anyhow!("更新公钥长度必须为 32 字节"))?;
    let verifying_key =
        VerifyingKey::from_bytes(&pk_bytes).context("无法解析更新公钥")?;

    let sig_raw = B64
        .decode(signature_b64.trim())
        .context("更新签名 Base64 格式无效")?;
    let sig_bytes: [u8; 64] = sig_raw
        .try_into()
        .map_err(|_| anyhow!("更新签名长度必须为 64 字节"))?;
    let signature = Signature::from_bytes(&sig_bytes);

    let msg = canonical_signing_message(version, target, kind, sha_trimmed);
    verifying_key
        .verify_strict(msg.as_bytes(), &signature)
        .map_err(|_| anyhow!("更新包数字签名校验失败，已中止安装"))?;
    Ok(())
}

fn is_loopback_host(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost")
        || host
            .trim_matches(['[', ']'])
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

fn decode_url_segment(seg: &str) -> Result<String> {
    let bytes = seg.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            ensure!(i + 2 < bytes.len(), "更新地址包含非法百分号编码");
            let hi = (bytes[i + 1] as char)
                .to_digit(16)
                .context("更新地址包含非法百分号编码")?;
            let lo = (bytes[i + 2] as char)
                .to_digit(16)
                .context("更新地址包含非法百分号编码")?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).context("更新地址路径编码无效")
}

/// Strictly validate an update manifest or artifact download URL against the allowed HTTPS hosts.
///
/// `allow_loopback` is ALWAYS `false` in production and may only be enabled in tests.
pub fn validate_update_url(raw: &str, allow_loopback: bool) -> Result<reqwest::Url> {
    let trimmed = raw.trim();
    ensure!(!trimmed.is_empty(), "更新地址不能为空");
    ensure!(
        !trimmed.chars().any(|c| c.is_control()),
        "更新地址包含非法控制字符"
    );
    let url = reqwest::Url::parse(trimmed).context("更新地址格式无效")?;
    ensure!(
        url.username().is_empty() && url.password().is_none(),
        "更新地址不允许包含认证信息"
    );
    let host = url
        .host_str()
        .context("更新地址缺少主机名")?
        .to_ascii_lowercase();

    if allow_loopback && is_loopback_host(&host) {
        ensure!(
            matches!(url.scheme(), "http" | "https"),
            "回环测试地址仅支持 http 或 https"
        );
        return Ok(url);
    }

    ensure!(url.scheme() == "https", "更新地址必须使用 HTTPS");
    ensure!(
        matches!(url.port(), None | Some(443)),
        "更新地址不允许使用非标准端口"
    );

    if let Some(segs) = url.path_segments() {
        for seg in segs {
            let decoded = decode_url_segment(seg)?;
            ensure!(
                decoded != ".."
                    && !decoded.contains('/')
                    && !decoded.contains('\\')
                    && !decoded.contains('\0'),
                "更新地址路径非法"
            );
        }
    }

    match host.as_str() {
        "github.com" => {
            ensure!(
                url.path()
                    .to_ascii_lowercase()
                    .starts_with("/opendotai/modelcat/releases/"),
                "GitHub 更新地址必须属于 OpenDotAI/modelcat Releases"
            );
        }
        "objects.githubusercontent.com"
        | "release-assets.githubusercontent.com"
        | "token.opendot.pro" => {}
        _ => bail!("不允许从不受信任的主机下载更新：{host}"),
    }

    Ok(url)
}

fn format_scutil_proxy(scheme: &str, host: Option<&str>, port: Option<&str>) -> Option<String> {
    let host = host?.trim();
    if host.is_empty()
        || host
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '/' | '@' | '?' | '#'))
    {
        return None;
    }
    let port: u16 = port?.trim().parse().ok().filter(|&p| p > 0)?;
    let formatted_host = if host.contains(':') && !(host.starts_with('[') && host.ends_with(']')) {
        format!("[{host}]")
    } else {
        host.to_owned()
    };
    let candidate = format!("{scheme}://{formatted_host}:{port}");
    reqwest::Url::parse(&candidate).ok()?;
    Some(candidate)
}

/// Parse `/usr/sbin/scutil --proxy` output and return the preferred proxy URL.
///
/// Priority: HTTPS (`http://host:port`) -> SOCKS (`socks5h://host:port`) -> HTTP (`http://host:port`).
pub fn parse_scutil_proxy_output(output: &str) -> Option<String> {
    let mut fields = BTreeMap::new();
    for line in output.lines() {
        if let Some((raw_k, raw_v)) = line.split_once(':') {
            let k = raw_k.trim();
            let v = raw_v.trim();
            if !k.is_empty() && !v.is_empty() {
                fields.insert(k, v);
            }
        }
    }

    if fields.get("HTTPSEnable").copied() == Some("1") {
        if let Some(url) = format_scutil_proxy(
            "http",
            fields.get("HTTPSProxy").copied(),
            fields.get("HTTPSPort").copied(),
        ) {
            return Some(url);
        }
    }
    if fields.get("SOCKSEnable").copied() == Some("1") {
        if let Some(url) = format_scutil_proxy(
            "socks5h",
            fields.get("SOCKSProxy").copied(),
            fields.get("SOCKSPort").copied(),
        ) {
            return Some(url);
        }
    }
    if fields.get("HTTPEnable").copied() == Some("1") {
        if let Some(url) = format_scutil_proxy(
            "http",
            fields.get("HTTPProxy").copied(),
            fields.get("HTTPPort").copied(),
        ) {
            return Some(url);
        }
    }
    None
}

const MACOS_SYSTEM_PROXY_CACHE_TTL: Duration = Duration::from_secs(15);
const MACOS_SYSTEM_PROXY_PROBE_TIMEOUT: Duration = Duration::from_secs(2);
static MACOS_SYSTEM_PROXY_CACHE: std::sync::OnceLock<
    std::sync::Mutex<Option<(std::time::Instant, Option<String>)>>,
> = std::sync::OnceLock::new();

#[cfg(target_os = "macos")]
fn detect_macos_system_proxy_uncached() -> Option<String> {
    let output = std::process::Command::new("/usr/sbin/scutil")
        .arg("--proxy")
        .stdin(std::process::Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    parse_scutil_proxy_output(&text)
}

#[cfg(not(target_os = "macos"))]
fn detect_macos_system_proxy_uncached() -> Option<String> {
    None
}

fn detect_macos_system_proxy() -> Option<String> {
    let cache = MACOS_SYSTEM_PROXY_CACHE.get_or_init(|| std::sync::Mutex::new(None));
    {
        let guard = cache.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((checked_at, cached)) = guard.as_ref() {
            if checked_at.elapsed() < MACOS_SYSTEM_PROXY_CACHE_TTL {
                return cached.clone();
            }
        }
    }
    let detected = detect_macos_system_proxy_uncached();
    let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
    *guard = Some((std::time::Instant::now(), detected.clone()));
    detected
}

async fn detect_macos_system_proxy_async() -> Option<String> {
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
    #[cfg(target_os = "macos")]
    {
        let cache = MACOS_SYSTEM_PROXY_CACHE.get_or_init(|| std::sync::Mutex::new(None));
        {
            let guard = cache.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((checked_at, cached)) = guard.as_ref() {
                if checked_at.elapsed() < MACOS_SYSTEM_PROXY_CACHE_TTL {
                    return cached.clone();
                }
            }
        }
        match tokio::time::timeout(
            MACOS_SYSTEM_PROXY_PROBE_TIMEOUT,
            tokio::task::spawn_blocking(detect_macos_system_proxy_uncached),
        )
        .await
        {
            Ok(Ok(detected)) => {
                let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
                *guard = Some((std::time::Instant::now(), detected.clone()));
                detected
            }
            Ok(Err(_)) | Err(_) => None,
        }
    }
}

fn has_proxy_env_var() -> bool {
    [
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
        "ALL_PROXY",
        "all_proxy",
    ]
    .iter()
    .any(|key| std::env::var(key).ok().is_some_and(|v| !v.trim().is_empty()))
}

/// Resolved proxy strategy for update manifest and archive downloads.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum UpdateProxyDecision {
    /// Standard proxy env var (`HTTPS_PROXY`, etc.) is set; defer to `reqwest` built-in env proxy handling.
    EnvDefault,
    /// Explicitly connect directly without a proxy (e.g., `upstream_proxy = "off"` or no proxy available).
    Direct,
    /// Route through a validated explicit proxy URL (from `config.upstream_proxy` or macOS system proxy).
    Explicit(String),
}

fn validate_explicit_proxy_url(raw: &str) -> Option<String> {
    if raw.chars().any(|c| c.is_control()) {
        return None;
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return None;
    }
    let parsed = reqwest::Url::parse(trimmed).ok()?;
    if !matches!(parsed.scheme(), "http" | "https" | "socks5" | "socks5h") {
        return None;
    }
    if !parsed.host_str().is_some_and(|h| !h.is_empty()) {
        return None;
    }
    reqwest::Proxy::all(trimmed).ok()?;
    Some(trimmed.to_owned())
}

fn resolve_update_proxy_with<F>(
    has_env_proxy: bool,
    configured_proxy: Option<&str>,
    detect_system_proxy: F,
) -> UpdateProxyDecision
where
    F: FnOnce() -> Option<String>,
{
    if has_env_proxy {
        return UpdateProxyDecision::EnvDefault;
    }
    let raw = configured_proxy.unwrap_or("");
    let configured = raw.trim();
    if configured.eq_ignore_ascii_case("off") {
        return UpdateProxyDecision::Direct;
    }
    if !configured.is_empty() && !configured.eq_ignore_ascii_case("auto") {
        if let Some(valid) = validate_explicit_proxy_url(raw) {
            return UpdateProxyDecision::Explicit(valid);
        }
        tracing::warn!("ignoring invalid upstream_proxy value for updater");
        return UpdateProxyDecision::Direct;
    }
    match detect_system_proxy().and_then(|s| validate_explicit_proxy_url(&s)) {
        Some(url) => UpdateProxyDecision::Explicit(url),
        None => UpdateProxyDecision::Direct,
    }
}

/// Resolve the proxy strategy for updater HTTP requests.
///
/// Priority:
/// 1. Any non-empty standard proxy env var (`HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, lowercase variants)
///    -> `EnvDefault` so `reqwest` uses its built-in env proxy handling.
/// 2. ModelCat's configured `upstream_proxy`:
///    - `"off"` (case-insensitive) -> `Direct` (does NOT fall back to macOS system proxy).
///    - Non-empty and not `"auto"` (case-insensitive) -> `Explicit(url)` if scheme is
///      `http://`, `https://`, `socks5://`, or `socks5h://`; invalid values are ignored cleanly (`Direct`).
/// 3. Empty / `None` / `"auto"` -> fall back to macOS system proxy (or `Direct` if none).
pub fn resolve_update_proxy(configured_proxy: Option<&str>) -> UpdateProxyDecision {
    resolve_update_proxy_with(
        has_proxy_env_var(),
        configured_proxy,
        detect_macos_system_proxy,
    )
}

async fn resolve_update_proxy_async(configured_proxy: Option<&str>) -> UpdateProxyDecision {
    if has_proxy_env_var() {
        return UpdateProxyDecision::EnvDefault;
    }
    let raw = configured_proxy.unwrap_or("");
    let configured = raw.trim();
    if configured.eq_ignore_ascii_case("off") {
        return UpdateProxyDecision::Direct;
    }
    if !configured.is_empty() && !configured.eq_ignore_ascii_case("auto") {
        if let Some(valid) = validate_explicit_proxy_url(raw) {
            return UpdateProxyDecision::Explicit(valid);
        }
        tracing::warn!("ignoring invalid upstream_proxy value for updater");
        return UpdateProxyDecision::Direct;
    }
    match detect_macos_system_proxy_async()
        .await
        .and_then(|s| validate_explicit_proxy_url(&s))
    {
        Some(url) => UpdateProxyDecision::Explicit(url),
        None => UpdateProxyDecision::Direct,
    }
}

fn build_http_client_with_decision(
    timeout: Duration,
    no_proxy: bool,
    decision: UpdateProxyDecision,
) -> Result<reqwest::Client> {
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(timeout)
        .user_agent(format!("ModelCat/{}", current_version()));
    if no_proxy {
        builder = builder.no_proxy();
    } else {
        match decision {
            UpdateProxyDecision::EnvDefault => {}
            UpdateProxyDecision::Direct => {
                builder = builder.no_proxy();
            }
            UpdateProxyDecision::Explicit(proxy_url) => {
                let effective = if proxy_url
                    .get(..9)
                    .is_some_and(|prefix| prefix.eq_ignore_ascii_case("socks5://"))
                {
                    format!("socks5h://{}", &proxy_url[9..])
                } else {
                    proxy_url
                };
                if let Ok(proxy) = reqwest::Proxy::all(&effective) {
                    builder = builder.no_proxy().proxy(proxy);
                }
            }
        }
    }
    builder.build().context("无法初始化更新下载客户端")
}

#[cfg(test)]
fn build_http_client(
    timeout: Duration,
    no_proxy: bool,
    upstream_proxy: Option<&str>,
) -> Result<reqwest::Client> {
    let decision = if no_proxy {
        UpdateProxyDecision::Direct
    } else {
        resolve_update_proxy(upstream_proxy)
    };
    build_http_client_with_decision(timeout, no_proxy, decision)
}

async fn build_http_client_async(
    timeout: Duration,
    no_proxy: bool,
    upstream_proxy: Option<&str>,
) -> Result<reqwest::Client> {
    let decision = if no_proxy {
        UpdateProxyDecision::Direct
    } else {
        resolve_update_proxy_async(upstream_proxy).await
    };
    build_http_client_with_decision(timeout, no_proxy, decision)
}

async fn get_following_allowed_redirects(
    initial_url: &str,
    allow_loopback: bool,
    timeout: Duration,
    not_found_message: Option<&str>,
    upstream_proxy: Option<&str>,
) -> Result<reqwest::Response> {
    let mut current = validate_update_url(initial_url, allow_loopback)?;
    let use_no_proxy = allow_loopback && current.host_str().is_some_and(is_loopback_host);
    let client = build_http_client_async(timeout, use_no_proxy, upstream_proxy).await?;

    for hop in 0..=MAX_REDIRECTS {
        let resp = client
            .get(current.clone())
            .send()
            .await
            .map_err(|e| anyhow!("网络请求失败：{}", sanitize_network_error(&e)))?;
        let status = resp.status();
        if matches!(
            status,
            reqwest::StatusCode::MOVED_PERMANENTLY
                | reqwest::StatusCode::FOUND
                | reqwest::StatusCode::SEE_OTHER
                | reqwest::StatusCode::TEMPORARY_REDIRECT
                | reqwest::StatusCode::PERMANENT_REDIRECT
        ) {
            ensure!(hop < MAX_REDIRECTS, "更新地址重定向次数过多");
            let loc = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .context("重定向响应缺少 Location 头")?;
            let resolved = current.join(loc).context("无法解析重定向地址")?;
            current = validate_update_url(resolved.as_str(), allow_loopback)?;
            continue;
        }
        if !status.is_success() {
            if status == reqwest::StatusCode::NOT_FOUND {
                if let Some(msg) = not_found_message {
                    bail!("{msg}");
                }
            }
            bail!("更新服务器返回 HTTP {}", status.as_u16());
        }
        return Ok(resp);
    }

    bail!("更新地址重定向次数过多")
}

fn sanitize_network_error(err: &reqwest::Error) -> &'static str {
    if err.is_timeout() {
        "连接超时，请检查网络或代理设置"
    } else if err.is_connect() {
        "无法连接到更新服务器，请检查网络连接"
    } else {
        "无法读取更新信息，请稍后重试"
    }
}

/// Fetch and parse `latest.json` enforcing URL allowlist, redirect allowlist, and 256 KiB cap.
pub async fn fetch_manifest(
    manifest_url: &str,
    allow_loopback: bool,
    upstream_proxy: Option<&str>,
) -> Result<UpdateManifest> {
    let mut resp = get_following_allowed_redirects(
        manifest_url,
        allow_loopback,
        MANIFEST_TIMEOUT,
        Some("当前版本渠道暂未发布自动更新清单，待下次正式发版后即可在线更新"),
        upstream_proxy,
    )
    .await?;
    if let Some(len) = resp.content_length() {
        ensure!(
            len <= MAX_MANIFEST_BYTES as u64,
            "更新清单文件过大（超过 256 KiB）"
        );
    }
    let mut buf = Vec::with_capacity(4096);
    while let Some(chunk) = resp.chunk().await.context("读取更新清单失败")? {
        ensure!(
            buf.len().saturating_add(chunk.len()) <= MAX_MANIFEST_BYTES,
            "更新清单文件过大（超过 256 KiB）"
        );
        buf.extend_from_slice(&chunk);
    }
    let manifest: UpdateManifest =
        serde_json::from_slice(&buf).context("更新清单 JSON 格式无效")?;
    ensure!(!manifest.version.trim().is_empty(), "更新清单缺少版本号");
    parse_version(&manifest.version).context("更新清单版本号格式无效")?;
    Ok(manifest)
}

/// Detect whether `exe_path` belongs to a macOS `.app` bundle or a standalone Unix binary.
pub fn detect_install_target_from_exe(exe_path: &Path) -> InstallTarget {
    let resolved = fs::canonicalize(exe_path).unwrap_or_else(|_| exe_path.to_path_buf());
    if let Some(macos_dir) = resolved.parent() {
        if macos_dir.file_name().and_then(|n| n.to_str()) == Some("MacOS") {
            if let Some(contents_dir) = macos_dir.parent() {
                if contents_dir.file_name().and_then(|n| n.to_str()) == Some("Contents") {
                    if let Some(app_dir) = contents_dir.parent() {
                        if app_dir.extension().and_then(|e| e.to_str()) == Some("app") {
                            return InstallTarget::MacApp {
                                app_path: app_dir.to_path_buf(),
                                exe_path: resolved,
                            };
                        }
                    }
                }
            }
        }
    }
    InstallTarget::UnixBinary { exe_path: resolved }
}

/// Detect the install target of the currently running executable.
pub fn detect_install_target() -> Result<InstallTarget> {
    let exe = std::env::current_exe().context("无法定位当前程序路径")?;
    Ok(detect_install_target_from_exe(&exe))
}

/// Check whether `target` can be atomically updated in place (detects read-only DMG, AppTranslocation, etc.).
pub fn check_install_writability(target: &InstallTarget) -> std::result::Result<(), String> {
    match target {
        InstallTarget::MacApp { app_path, .. } => {
            let path_str = app_path.to_string_lossy();
            if path_str.contains("/AppTranslocation/") {
                return Err(
                    "请先将 ModelCat.app 拖入「应用程序」文件夹后再使用应用内更新".into(),
                );
            }
            let Some(parent) = app_path.parent() else {
                return Err(
                    "请先将 ModelCat.app 拖入「应用程序」文件夹后再使用应用内更新".into(),
                );
            };
            if probe_dir_writable(parent).is_err() {
                return Err(
                    "请先将 ModelCat.app 拖入「应用程序」文件夹后再使用应用内更新".into(),
                );
            }
            Ok(())
        }
        InstallTarget::UnixBinary { exe_path } => {
            let Some(parent) = exe_path.parent() else {
                return Err("当前安装目录不可写，请检查权限或手动下载新版本".into());
            };
            if probe_dir_writable(parent).is_err() {
                return Err("当前安装目录不可写，请检查权限或手动下载新版本".into());
            }
            Ok(())
        }
    }
}

fn probe_dir_writable(dir: &Path) -> Result<()> {
    let probe = dir.join(format!(".modelcat-update-probe-{}", uuid::Uuid::new_v4()));
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)?;
    let _ = f.write_all(b"");
    drop(f);
    let _ = fs::remove_file(&probe);
    Ok(())
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

struct CleanupDir(PathBuf);

impl Drop for CleanupDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn create_private_dir(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new()
            .mode(0o700)
            .create(path)
            .with_context(|| format!("无法创建私密临时目录 {}", path.display()))?;
    }
    #[cfg(not(unix))]
    {
        fs::create_dir(path)
            .with_context(|| format!("无法创建临时目录 {}", path.display()))?;
    }
    Ok(())
}

fn fsync_dir(dir: &Path) {
    #[cfg(unix)]
    {
        if let Ok(d) = fs::File::open(dir) {
            let _ = d.sync_all();
        }
    }
    #[cfg(not(unix))]
    {
        let _ = dir;
    }
}

/// Cross-process non-blocking advisory file lock (`flock`) stored at `<parent_dir>/.modelcat-update.lock`.
/// Guarantees Desktop Tauri, HTTP API, and CLI `modelcat update` share ONE single-flight mutex.
pub struct CrossProcessUpdateLock {
    _file: fs::File,
}

#[cfg(unix)]
extern "C" {
    fn flock(fd: std::ffi::c_int, operation: std::ffi::c_int) -> std::ffi::c_int;
}

#[cfg(unix)]
const LOCK_EX: std::ffi::c_int = 2;
#[cfg(unix)]
const LOCK_NB: std::ffi::c_int = 4;
#[cfg(unix)]
const LOCK_UN: std::ffi::c_int = 8;

impl Drop for CrossProcessUpdateLock {
    fn drop(&mut self) {
        #[cfg(unix)]
        {
            use std::os::unix::io::AsRawFd;
            // Explicitly unlock before closing so a concurrent fork()/exec() child
            // momentarily sharing this open file description cannot keep the flock held.
            // SAFETY: `self._file.as_raw_fd()` is a valid open file descriptor owned by `self`.
            unsafe {
                let _ = flock(self._file.as_raw_fd(), LOCK_UN);
            }
        }
    }
}

pub fn acquire_cross_process_lock(parent_dir: &Path) -> Result<CrossProcessUpdateLock> {
    let lock_path = parent_dir.join(".modelcat-update.lock");
    let mut opts = fs::OpenOptions::new();
    opts.read(true).write(true).create(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let file = opts
        .open(&lock_path)
        .with_context(|| format!("无法打开更新锁文件 {}", lock_path.display()))?;

    #[cfg(unix)]
    {
        use std::os::unix::io::AsRawFd;
        // SAFETY: `file.as_raw_fd()` is a valid open file descriptor owned by `file`.
        let rc = unsafe { flock(file.as_raw_fd(), LOCK_EX | LOCK_NB) };
        if rc != 0 {
            let err = std::io::Error::last_os_error();
            if err.kind() == std::io::ErrorKind::WouldBlock {
                return Err(anyhow::Error::new(UpdateInProgressError));
            }
            return Err(err).context("无法获取更新进程锁");
        }
    }

    Ok(CrossProcessUpdateLock { _file: file })
}

struct LimitedDecompressReader<R> {
    inner: R,
    remaining: u64,
}

impl<R> LimitedDecompressReader<R> {
    fn new(inner: R, limit: u64) -> Self {
        Self {
            inner,
            remaining: limit,
        }
    }
}

impl<R: Read> Read for LimitedDecompressReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        if self.remaining == 0 {
            let mut probe = [0u8; 1];
            let n = self.inner.read(&mut probe)?;
            if n > 0 {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "更新压缩包解压流体积超过安全上限",
                ));
            }
            return Ok(0);
        }
        let max_to_read = (buf.len() as u64).min(self.remaining.saturating_add(1)) as usize;
        let n = self.inner.read(&mut buf[..max_to_read])?;
        if (n as u64) > self.remaining {
            self.remaining = 0;
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "更新压缩包解压流体积超过安全上限",
            ));
        }
        self.remaining -= n as u64;
        Ok(n)
    }
}

fn sanitize_tar_rel_path(path: &Path) -> Result<PathBuf> {
    ensure!(!path.is_absolute(), "更新包包含非法绝对路径");
    let mut clean = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Normal(seg) => clean.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                bail!("更新包包含不安全的文件路径：{}", path.display());
            }
        }
    }
    ensure!(!clean.as_os_str().is_empty(), "更新包包含空路径条目");
    Ok(clean)
}

fn validate_symlink_target_within_root(entry_rel: &Path, link_target: &Path) -> Result<()> {
    ensure!(
        !link_target.is_absolute(),
        "更新包包含指向外部绝对路径的符号链接"
    );
    let mut depth: isize = 0;
    if let Some(parent) = entry_rel.parent() {
        for comp in parent.components() {
            if matches!(comp, Component::Normal(_)) {
                depth += 1;
            }
        }
    }
    for comp in link_target.components() {
        match comp {
            Component::Normal(_) => depth += 1,
            Component::CurDir => {}
            Component::ParentDir => {
                depth -= 1;
                ensure!(depth >= 0, "更新包包含越界符号链接");
            }
            Component::RootDir | Component::Prefix(_) => {
                bail!("更新包包含指向外部绝对路径的符号链接");
            }
        }
    }
    Ok(())
}

fn ensure_no_symlink_ancestors(root: &Path, rel: &Path) -> Result<()> {
    let mut cur = root.to_path_buf();
    for comp in rel.components() {
        if let Component::Normal(seg) = comp {
            cur.push(seg);
            match fs::symlink_metadata(&cur) {
                Ok(meta) => {
                    ensure!(
                        !meta.file_type().is_symlink(),
                        "更新包路径包含非法符号链接目录"
                    );
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
                Err(e) => return Err(e.into()),
            }
        }
    }
    Ok(())
}

const MAX_SYMLINK_HOPS: usize = 16;

fn resolve_within_boundary(boundary_root: &Path, start_rel: &Path) -> Result<PathBuf> {
    let mut queue: VecDeque<OsString> = VecDeque::new();
    for comp in start_rel.components() {
        match comp {
            Component::Normal(seg) => queue.push_back(seg.to_os_string()),
            Component::CurDir => {}
            Component::ParentDir => queue.push_back(OsString::from("..")),
            Component::RootDir | Component::Prefix(_) => {
                bail!("更新包包含指向外部绝对路径的符号链接");
            }
        }
    }

    let mut current: Vec<OsString> = Vec::new();
    let mut hops: usize = 0;

    while let Some(seg) = queue.pop_front() {
        if seg == "." {
            continue;
        }
        if seg == ".." {
            if current.pop().is_none() {
                bail!("更新包包含越界符号链接");
            }
            continue;
        }
        current.push(seg);
        let mut candidate = boundary_root.to_path_buf();
        for part in &current {
            candidate.push(part);
        }
        match fs::symlink_metadata(&candidate) {
            Ok(meta) if meta.file_type().is_symlink() => {
                hops += 1;
                ensure!(hops <= MAX_SYMLINK_HOPS, "更新包包含无效的符号链接");
                let target = fs::read_link(&candidate).context("读取符号链接目标失败")?;
                ensure!(
                    !target.is_absolute(),
                    "更新包包含指向外部绝对路径的符号链接"
                );
                current.pop();
                let mut expanded: Vec<OsString> = Vec::new();
                for comp in target.components() {
                    match comp {
                        Component::Normal(s) => expanded.push(s.to_os_string()),
                        Component::CurDir => {}
                        Component::ParentDir => expanded.push(OsString::from("..")),
                        Component::RootDir | Component::Prefix(_) => {
                            bail!("更新包包含指向外部绝对路径的符号链接");
                        }
                    }
                }
                for s in expanded.into_iter().rev() {
                    queue.push_front(s);
                }
            }
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }

    let mut resolved = PathBuf::new();
    for part in current {
        resolved.push(part);
    }
    Ok(resolved)
}

fn validate_symlink_chains_within_root(walk_dir: &Path, boundary_root: &Path) -> Result<()> {
    let mut stack = vec![walk_dir.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry_res in fs::read_dir(&dir)? {
            let entry = entry_res?;
            let path = entry.path();
            let meta = fs::symlink_metadata(&path)?;
            if meta.file_type().is_symlink() {
                let rel = path
                    .strip_prefix(boundary_root)
                    .context("符号链接不在预期根目录内")?;
                resolve_within_boundary(boundary_root, rel)?;
            } else if meta.is_dir() {
                stack.push(path);
            }
        }
    }
    Ok(())
}

/// Safely extract a `.tar.gz` archive into `dest_dir` from an already-opened verified reader
/// (avoiding pathname reopen TOCTOU), rejecting path traversal, absolute paths, escaping/chained/cyclic
/// symlinks, hardlinks, special files, and gzip/PAX decompression bombs.
pub fn safe_extract_targz_from_reader<R: Read>(reader: R, dest_dir: &Path) -> Result<()> {
    safe_extract_targz_from_reader_with_limit(reader, dest_dir, MAX_DECOMPRESSED_STREAM_BYTES)
}

fn safe_extract_targz_from_reader_with_limit<R: Read>(
    reader: R,
    dest_dir: &Path,
    max_stream_bytes: u64,
) -> Result<()> {
    if !dest_dir.exists() {
        if let Some(parent) = dest_dir.parent() {
            fs::create_dir_all(parent)?;
        }
        create_private_dir(dest_dir)?;
    }

    let gz = GzDecoder::new(reader);
    let limited = LimitedDecompressReader::new(gz, max_stream_bytes);
    let mut archive = Archive::new(limited);
    archive.set_preserve_permissions(false);
    archive.set_unpack_xattrs(false);

    let mut total_bytes: u64 = 0;
    let mut entry_count: usize = 0;

    for entry_res in archive.entries().context("无法解析更新压缩包")? {
        let mut entry = entry_res.context("读取更新压缩包条目失败")?;
        entry_count += 1;
        ensure!(
            entry_count <= MAX_EXTRACTED_ENTRIES,
            "更新压缩包条目数量超过安全上限"
        );

        let raw_path = entry.path().context("读取压缩包条目路径失败")?.into_owned();
        let entry_type = entry.header().entry_type();

        // Ignore harmless root "." directory entries produced by some tar tools.
        if entry_type == EntryType::Directory
            && raw_path
                .components()
                .all(|c| matches!(c, Component::CurDir))
        {
            continue;
        }

        let rel_path = sanitize_tar_rel_path(&raw_path)?;
        let out_path = dest_dir.join(&rel_path);
        let mode = entry.header().mode().unwrap_or(0o644) & 0o777;

        match entry_type {
            EntryType::Directory => {
                ensure_no_symlink_ancestors(dest_dir, &rel_path)?;
                fs::create_dir_all(&out_path)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let dir_mode = (mode | 0o700) & 0o777;
                    let _ = fs::set_permissions(&out_path, fs::Permissions::from_mode(dir_mode));
                }
            }
            EntryType::Regular | EntryType::Continuous => {
                if let Some(parent) = rel_path.parent() {
                    if !parent.as_os_str().is_empty() {
                        ensure_no_symlink_ancestors(dest_dir, parent)?;
                        fs::create_dir_all(dest_dir.join(parent))?;
                    }
                }
                ensure_no_symlink_ancestors(dest_dir, &rel_path)?;

                let declared_size = entry.header().size().unwrap_or(0);
                ensure!(
                    total_bytes.saturating_add(declared_size) <= MAX_EXTRACTED_BYTES,
                    "更新压缩包解压体积超过安全上限"
                );

                let remaining = MAX_EXTRACTED_BYTES - total_bytes;
                let mut out_file = fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&out_path)
                    .with_context(|| format!("无法创建解压文件 {}", rel_path.display()))?;

                let mut bounded = (&mut entry).take(remaining.saturating_add(1));
                let copied = std::io::copy(&mut bounded, &mut out_file)
                    .with_context(|| format!("解压文件失败 {}", rel_path.display()))?;
                ensure!(copied <= remaining, "更新压缩包解压体积超过安全上限");
                total_bytes = total_bytes.saturating_add(copied);

                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let file_mode = if mode == 0 { 0o644 } else { mode };
                    fs::set_permissions(&out_path, fs::Permissions::from_mode(file_mode))?;
                }
            }
            EntryType::Symlink => {
                let link_target = entry
                    .link_name()
                    .context("读取符号链接目标失败")?
                    .context("符号链接条目缺少目标")?
                    .into_owned();
                validate_symlink_target_within_root(&rel_path, &link_target)?;
                if let Some(parent) = rel_path.parent() {
                    if !parent.as_os_str().is_empty() {
                        ensure_no_symlink_ancestors(dest_dir, parent)?;
                        fs::create_dir_all(dest_dir.join(parent))?;
                    }
                }
                ensure_no_symlink_ancestors(dest_dir, &rel_path)?;
                ensure!(
                    fs::symlink_metadata(&out_path).is_err(),
                    "更新包包含重复的路径条目：{}",
                    rel_path.display()
                );
                #[cfg(unix)]
                {
                    std::os::unix::fs::symlink(&link_target, &out_path).with_context(|| {
                        format!("无法创建符号链接 {}", rel_path.display())
                    })?;
                }
                #[cfg(not(unix))]
                {
                    bail!("当前平台不支持符号链接更新条目");
                }
            }
            EntryType::Link => {
                bail!("更新包包含不被允许的硬链接条目");
            }
            other => {
                bail!("更新包包含不支持的文件类型：{other:?}");
            }
        }
    }

    // Drain any trailing compressed bytes through the same LimitedDecompressReader so trailing
    // zero-block / gzip bombs appended after tar EOF blocks are also rejected.
    let mut tail = archive.into_inner();
    std::io::copy(&mut tail, &mut std::io::sink())
        .context("更新压缩包解压流体积超过安全上限")?;

    // Resolve all extracted symlinks multi-hop to catch chained escapes and cycles.
    validate_symlink_chains_within_root(dest_dir, dest_dir)?;

    Ok(())
}

/// Safely extract a `.tar.gz` archive path into `dest_dir`.
pub fn safe_extract_targz(archive_path: &Path, dest_dir: &Path) -> Result<()> {
    let file = fs::File::open(archive_path).context("无法打开更新压缩包")?;
    safe_extract_targz_from_reader(file, dest_dir)
}

fn extract_plist_string_value<'a>(plist_xml: &'a str, key: &str) -> Option<&'a str> {
    let key_tag = format!("<key>{key}</key>");
    let idx = plist_xml.find(&key_tag)?;
    let after_key = plist_xml[idx + key_tag.len()..].trim_start();
    let rest = after_key.strip_prefix("<string>")?;
    let end = rest.find("</string>")?;
    Some(rest[..end].trim())
}

/// Validate a staged macOS `.app` bundle before swapping it into place.
pub fn validate_macos_app_bundle(staged_app: &Path, verify_codesign: bool) -> Result<()> {
    let staged_meta =
        fs::symlink_metadata(staged_app).context("更新包中未找到 ModelCat.app")?;
    ensure!(
        staged_meta.is_dir() && !staged_meta.file_type().is_symlink(),
        "更新包中的 ModelCat.app 结构无效"
    );

    for rel_dir in ["Contents", "Contents/MacOS"] {
        let dir_path = staged_app.join(rel_dir);
        let meta = fs::symlink_metadata(&dir_path)
            .with_context(|| format!("更新包中缺少 ModelCat.app/{rel_dir}"))?;
        ensure!(
            meta.is_dir() && !meta.file_type().is_symlink(),
            "更新包中的 ModelCat.app/{rel_dir} 不是合法目录"
        );
    }

    let plist_path = staged_app.join("Contents/Info.plist");
    let plist_meta = fs::symlink_metadata(&plist_path)
        .context("更新包中缺少 ModelCat.app/Contents/Info.plist")?;
    ensure!(
        plist_meta.is_file() && !plist_meta.file_type().is_symlink(),
        "更新包中的应用配置无效"
    );
    let plist_text = fs::read_to_string(&plist_path).context("无法读取更新包中的应用配置")?;
    let cf_exec = extract_plist_string_value(&plist_text, "CFBundleExecutable")
        .context("更新包中的应用配置缺少可执行程序信息")?;
    ensure!(
        cf_exec == "modelcat",
        "更新包中的应用配置无效"
    );
    let cf_id = extract_plist_string_value(&plist_text, "CFBundleIdentifier")
        .context("更新包中的应用配置缺少应用标识")?;
    ensure!(
        !cf_id.is_empty(),
        "更新包中的应用配置无效"
    );

    let staged_bin = staged_app.join("Contents/MacOS/modelcat");
    let bin_meta = fs::symlink_metadata(&staged_bin)
        .context("更新包中缺少 ModelCat.app/Contents/MacOS/modelcat")?;
    ensure!(
        bin_meta.is_file() && !bin_meta.file_type().is_symlink() && bin_meta.len() > 0,
        "更新包中的主程序文件无效"
    );

    // Ensure every symlink inside ModelCat.app resolves strictly within ModelCat.app itself.
    validate_symlink_chains_within_root(staged_app, staged_app)?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if (bin_meta.permissions().mode() & 0o111) != 0o111 {
            fs::set_permissions(&staged_bin, fs::Permissions::from_mode(0o755))?;
        }
    }

    #[cfg(target_os = "macos")]
    if verify_codesign {
        let output = std::process::Command::new("/usr/bin/codesign")
            .args(["--verify", "--deep", "--strict"])
            .arg(staged_app)
            .output()
            .context("无法执行 macOS codesign 校验")?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            bail!(
                "更新包代码签名校验失败，已中止安装：{}",
                stderr.trim()
            );
        }
    }

    #[cfg(not(target_os = "macos"))]
    let _ = verify_codesign;

    Ok(())
}

/// Atomically replace `target_path` (a file or directory) with `staged_path` on the same filesystem.
/// If moving `staged_path` into place fails after moving `target_path` aside, immediately restores
/// the backup so the existing installation stays intact.
pub fn atomic_swap_with_rollback(target_path: &Path, staged_path: &Path, is_dir: bool) -> Result<()> {
    let parent = target_path
        .parent()
        .context("无法确定安装目标父目录")?;
    let name = target_path
        .file_name()
        .and_then(|n| n.to_str())
        .context("无法确定安装目标名称")?;
    let backup_path = parent.join(format!(".{name}.update-backup-{}", uuid::Uuid::new_v4()));

    fs::rename(target_path, &backup_path)
        .with_context(|| format!("无法备份当前安装路径 {}", target_path.display()))?;

    if let Err(swap_err) = fs::rename(staged_path, target_path) {
        let restore_res = fs::rename(&backup_path, target_path);
        fsync_dir(parent);
        if let Err(restore_err) = restore_res {
            bail!(
                "安装更新失败（{swap_err}），且恢复原版本失败（{restore_err}）；备份仍保留在 {}",
                backup_path.display()
            );
        }
        return Err(swap_err).context("替换新版本失败，已自动恢复原版本");
    }
    fsync_dir(parent);

    // Best-effort cleanup of backup after successful atomic swap.
    let cleanup = if is_dir {
        fs::remove_dir_all(&backup_path)
    } else {
        fs::remove_file(&backup_path)
    };
    if let Err(err) = cleanup {
        tracing::warn!(
            "failed to clean up update backup {}: {err}",
            backup_path.display()
        );
    }

    Ok(())
}

/// Replace a macOS `.app` bundle atomically. On macOS APFS/HFS+, prefers `renamex_np(..., RENAME_SWAP)`
/// for a zero-gap atomic directory exchange (the previous bundle lands at `staged_path` inside the
/// private staging dir and is cleaned up automatically), falling back to `atomic_swap_with_rollback`
/// if the filesystem does not support `RENAME_SWAP`.
fn swap_macos_app(target_app: &Path, staged_app: &Path) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        extern "C" {
            fn renamex_np(
                from: *const std::ffi::c_char,
                to: *const std::ffi::c_char,
                flags: std::ffi::c_uint,
            ) -> std::ffi::c_int;
        }
        const RENAME_SWAP: std::ffi::c_uint = 0x0000_0002;
        if let (Ok(from_c), Ok(to_c)) = (
            CString::new(staged_app.as_os_str().as_bytes()),
            CString::new(target_app.as_os_str().as_bytes()),
        ) {
            // SAFETY: both pointers are valid NUL-terminated C strings.
            let rc = unsafe { renamex_np(from_c.as_ptr(), to_c.as_ptr(), RENAME_SWAP) };
            if rc == 0 {
                if let Some(parent) = target_app.parent() {
                    fsync_dir(parent);
                }
                return Ok(());
            }
            let err = std::io::Error::last_os_error();
            let raw = err.raw_os_error();
            // Fallback only when filesystem doesn't support RENAME_SWAP (ENOTSUP=45, EINVAL=22).
            if !matches!(raw, Some(45) | Some(22)) {
                return Err(err).context("原子交换 ModelCat.app 失败");
            }
        }
    }
    atomic_swap_with_rollback(target_app, staged_app, true)
}

/// Evaluate whether an update can be applied for the given install target and platform asset.
fn evaluate_apply_eligibility(
    install_target: &InstallTarget,
    asset: Option<&PlatformAsset>,
) -> (bool, Option<String>) {
    let Some(asset) = asset else {
        return (false, Some("当前平台暂未发布更新包".into()));
    };
    let expected = install_target.expected_kind();
    if asset.kind != expected {
        let msg = if asset.kind == "macos-app" {
            "当前未以 ModelCat.app 方式运行，请从发布页下载 ModelCat.app 后使用应用内更新"
        } else {
            "当前安装方式与发布包类型不匹配，请手动下载对应安装包"
        };
        return (false, Some(msg.into()));
    }
    match check_install_writability(install_target) {
        Ok(()) => (true, None),
        Err(reason) => (false, Some(reason)),
    }
}

/// Full check returning a structured report (safe for HTTP/Desktop UI — never leaks secrets).
pub async fn check_for_update_report(
    manifest_url_override: Option<&str>,
    options: &CheckOptions,
) -> UpdateCheckReport {
    let current = current_version().to_owned();
    let target = current_target().to_owned();
    let install_target = detect_install_target().ok();
    let install_kind = install_target
        .as_ref()
        .map(|t| t.expected_kind().to_owned())
        .unwrap_or_else(|| "unknown".into());
    let checked_at = crate::state::now();
    let manifest_url = resolve_manifest_url(manifest_url_override);

    match check_for_update_with_options(
        &manifest_url,
        &current,
        &target,
        install_target.as_ref(),
        DEFAULT_UPDATE_PUBLIC_KEY_B64,
        false,
        options,
    )
    .await
    {
        Ok(report) => report,
        Err(err) => UpdateCheckReport {
            current_version: current,
            latest_version: None,
            update_available: false,
            platform_supported: target != "unknown",
            asset_sha256: None,
            target,
            install_kind,
            can_apply: false,
            cannot_apply_reason: None,
            notes: String::new(),
            pub_date: String::new(),
            checked_at,
            error: Some(format!("检查更新失败：{err}")),
        },
    }
}

/// Parameterized check used by both production wrappers and isolated unit/integration tests.
pub async fn check_for_update_with_options(
    manifest_url: &str,
    current_ver: &str,
    target: &str,
    install_target: Option<&InstallTarget>,
    public_key_b64: &str,
    allow_loopback: bool,
    options: &CheckOptions,
) -> Result<UpdateCheckReport> {
    let manifest =
        fetch_manifest(manifest_url, allow_loopback, options.upstream_proxy.as_deref()).await?;
    let asset = manifest.platforms.get(target);
    if let Some(a) = asset {
        // Validate URL & Ed25519 signature immediately so forged manifests fail closed even during check!
        validate_update_url(&a.url, allow_loopback)?;
        verify_artifact_signature(
            &manifest.version,
            target,
            &a.kind,
            &a.sha256,
            &a.signature,
            public_key_b64,
        )?;
    }

    let platform_supported = asset.is_some();
    let update_available = platform_supported
        && compare_versions(&manifest.version, current_ver)? == Ordering::Greater;
    let (install_kind, can_apply, cannot_apply_reason) = match install_target {
        Some(it) => {
            let (ok, reason) = evaluate_apply_eligibility(it, asset);
            (it.expected_kind().to_owned(), ok, reason)
        }
        None => (
            "unknown".into(),
            false,
            Some("无法定位当前程序安装路径".into()),
        ),
    };

    Ok(UpdateCheckReport {
        current_version: current_ver.to_owned(),
        latest_version: Some(manifest.version),
        update_available,
        platform_supported,
        asset_sha256: asset.map(|a| a.sha256.trim().to_ascii_lowercase()),
        target: target.to_owned(),
        install_kind,
        can_apply,
        cannot_apply_reason,
        notes: manifest.notes,
        pub_date: manifest.pub_date,
        checked_at: crate::state::now(),
        error: None,
    })
}

/// Download, cryptographically verify (SHA-256 + Ed25519), extract, and atomically install
/// the latest release using the compiled-in production public key.
pub async fn apply_update(
    manifest_url_override: Option<&str>,
    options: ApplyOptions,
) -> Result<ApplyOutcome> {
    let manifest_url = resolve_manifest_url(manifest_url_override);
    let current = current_version();
    let target = current_target();
    let install_target = detect_install_target()?;
    let prod_options = ApplyOptions {
        verify_codesign: true,
        ..options
    };
    apply_update_with_options(
        &manifest_url,
        current,
        target,
        &install_target,
        DEFAULT_UPDATE_PUBLIC_KEY_B64,
        false,
        &prod_options,
    )
    .await
}

/// Parameterized apply implementation used by production wrappers and isolated tests.
pub async fn apply_update_with_options(
    manifest_url: &str,
    current_ver: &str,
    target: &str,
    install_target: &InstallTarget,
    public_key_b64: &str,
    allow_loopback: bool,
    options: &ApplyOptions,
) -> Result<ApplyOutcome> {
    if let Err(reason) = check_install_writability(install_target) {
        bail!("{reason}");
    }

    let parent_dir = install_target
        .parent_dir()
        .context("无法确定安装目录")?;

    // Acquire cross-process non-blocking file lock BEFORE fetching manifest and rechecking version,
    // so Desktop, HTTP API, and CLI share one authoritative single-flight mutex.
    let _process_lock = acquire_cross_process_lock(parent_dir)?;

    let manifest =
        fetch_manifest(manifest_url, allow_loopback, options.upstream_proxy.as_deref()).await?;
    let asset = manifest
        .platforms
        .get(target)
        .with_context(|| format!("当前平台（{target}）暂未发布更新包"))?;

    if compare_versions(&manifest.version, current_ver)? != Ordering::Greater {
        bail!("当前已是最新版本（v{}）", current_ver.trim_start_matches('v'));
    }

    if let Some(exp_ver) = options
        .expected_version
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let got_clean = manifest.version.trim().trim_start_matches(['v', 'V']);
        let exp_clean = exp_ver.trim_start_matches(['v', 'V']);
        ensure!(
            got_clean == exp_clean,
            "最新版本已变更为 v{got_clean}（预期 v{exp_clean}），请重新检查更新后再确认"
        );
    }
    if let Some(exp_sha) = options
        .expected_sha256
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        ensure!(
            asset.sha256.trim().eq_ignore_ascii_case(exp_sha),
            "更新包校验摘要已变更，请重新检查更新后再确认"
        );
    }

    let (can_apply, reason) = evaluate_apply_eligibility(install_target, Some(asset));
    if !can_apply {
        bail!(
            "{}",
            reason.unwrap_or_else(|| "当前安装环境不支持应用内更新".into())
        );
    }

    // Verify manifest URL and signature BEFORE downloading any archive bytes.
    validate_update_url(&asset.url, allow_loopback)?;
    verify_artifact_signature(
        &manifest.version,
        target,
        &asset.kind,
        &asset.sha256,
        &asset.signature,
        public_key_b64,
    )?;

    let staging_dir = parent_dir.join(format!(".modelcat-update-staging-{}", uuid::Uuid::new_v4()));
    create_private_dir(&staging_dir)
        .with_context(|| format!("无法在 {} 创建临时更新目录", parent_dir.display()))?;
    let _cleanup = CleanupDir(staging_dir.clone());

    let archive_path = staging_dir.join("archive.tar.gz");
    let (archive_file, actual_sha256) = download_archive_and_hash(
        &asset.url,
        &archive_path,
        allow_loopback,
        options.upstream_proxy.as_deref(),
    )
    .await?;

    // Verify BOTH SHA-256 and Ed25519 signature over the ACTUAL downloaded bytes before extracting.
    ensure!(
        actual_sha256.eq_ignore_ascii_case(asset.sha256.trim()),
        "更新包 SHA-256 校验不匹配，已中止安装"
    );
    verify_artifact_signature(
        &manifest.version,
        target,
        &asset.kind,
        &actual_sha256,
        &asset.signature,
        public_key_b64,
    )?;

    // Extract directly from the already-opened verified file descriptor (zero pathname reopen TOCTOU).
    let extracted_dir = staging_dir.join("extracted");
    safe_extract_targz_from_reader(archive_file, &extracted_dir)?;

    let restart_target = match install_target {
        InstallTarget::MacApp { app_path, .. } => {
            let staged_app = extracted_dir.join("ModelCat.app");
            validate_macos_app_bundle(&staged_app, options.verify_codesign)?;
            swap_macos_app(app_path, &staged_app)?;
            RestartTarget::MacApp(app_path.clone())
        }
        InstallTarget::UnixBinary { exe_path } => {
            let staged_bin = extracted_dir.join("modelcat");
            let bin_meta = fs::symlink_metadata(&staged_bin)
                .context("更新包中未找到 modelcat 可执行文件")?;
            ensure!(
                bin_meta.is_file() && !bin_meta.file_type().is_symlink() && bin_meta.len() > 0,
                "更新包中的 modelcat 文件无效"
            );
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&staged_bin, fs::Permissions::from_mode(0o755))?;
            }
            if let Ok(f) = fs::File::open(&staged_bin) {
                let _ = f.sync_all();
            }
            // Single POSIX atomic rename directly over `exe_path` — zero window where binary is missing.
            fs::rename(&staged_bin, exe_path)
                .with_context(|| format!("无法原子替换 {}", exe_path.display()))?;
            fsync_dir(parent_dir);
            RestartTarget::Binary(exe_path.clone())
        }
    };

    Ok(ApplyOutcome {
        previous_version: current_ver.to_owned(),
        updated_to: manifest.version,
        restart_target,
    })
}

async fn download_archive_and_hash(
    url: &str,
    dest_path: &Path,
    allow_loopback: bool,
    upstream_proxy: Option<&str>,
) -> Result<(fs::File, String)> {
    let resp = get_following_allowed_redirects(
        url,
        allow_loopback,
        ARCHIVE_TIMEOUT,
        None,
        upstream_proxy,
    )
    .await?;
    if let Some(len) = resp.content_length() {
        ensure!(len <= MAX_ARCHIVE_BYTES, "更新包体积超过安全上限（128 MiB）");
    }

    let mut opts = fs::OpenOptions::new();
    opts.read(true).write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts
        .open(dest_path)
        .context("无法创建更新包临时文件")?;
    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut stream = resp.bytes_stream();

    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.context("下载更新包中断")?;
        downloaded = downloaded.saturating_add(chunk.len() as u64);
        ensure!(
            downloaded <= MAX_ARCHIVE_BYTES,
            "更新包体积超过安全上限（128 MiB）"
        );
        hasher.update(&chunk);
        file.write_all(&chunk).context("写入更新包临时文件失败")?;
    }
    file.flush().context("刷新更新包临时文件失败")?;
    file.sync_all().context("落盘更新包临时文件失败")?;
    file.seek(SeekFrom::Start(0))
        .context("重置更新包文件指针失败")?;

    Ok((file, hex_encode(&hasher.finalize())))
}

/// Schedule a detached macOS `.app` relaunch strictly via LaunchServices (`/usr/bin/open -n -a`),
/// deterministically waiting for `wait_pid` to exit before launching so port 19701 is released cleanly.
#[cfg(target_os = "macos")]
pub fn schedule_macos_app_relaunch(app_path: &Path, wait_pid: u32) -> Result<()> {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};

    let script = r#"i=0; while kill -0 "$2" 2>/dev/null && [ "$i" -lt 60 ]; do sleep 0.25; i=$((i+1)); done; /usr/bin/open -n -a "$1""#;
    let mut cmd = Command::new("/bin/sh");
    cmd.args(["-c", script, "_"])
        .arg(app_path)
        .arg(wait_pid.to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0);
    cmd.spawn().context("无法启动应用重启助手")?;
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn schedule_macos_app_relaunch(_app_path: &Path, _wait_pid: u32) -> Result<()> {
    bail!("当前平台不支持 macOS .app 重启")
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{routing::get, Router};
    use ed25519_dalek::{Signer, SigningKey};
    use flate2::{write::GzEncoder, Compression};
    use std::sync::Arc;
    use tar::{Builder, Header};
    use tokio::net::TcpListener;

    fn test_keypair() -> (SigningKey, String) {
        let seed = [42u8; 32];
        let sk = SigningKey::from_bytes(&seed);
        let pk_b64 = B64.encode(sk.verifying_key().to_bytes());
        (sk, pk_b64)
    }

    fn sign_for_test(
        sk: &SigningKey,
        version: &str,
        target: &str,
        kind: &str,
        sha256_hex: &str,
    ) -> String {
        let msg = canonical_signing_message(version, target, kind, sha256_hex);
        B64.encode(sk.sign(msg.as_bytes()).to_bytes())
    }

    fn sha256_bytes(data: &[u8]) -> String {
        hex_encode(&Sha256::digest(data))
    }

    fn build_targz(entries: Vec<(&str, EntryType, Vec<u8>, u32, Option<&str>)>) -> Vec<u8> {
        let enc = GzEncoder::new(Vec::new(), Compression::default());
        let mut tar = Builder::new(enc);
        for (path, kind, data, mode, link_target) in entries {
            let mut header = Header::new_gnu();
            header.set_entry_type(kind);
            header.set_mode(mode);
            header.set_size(if kind == EntryType::Regular {
                data.len() as u64
            } else {
                0
            });
            header.set_cksum();
            if let Some(target) = link_target {
                tar.append_link(&mut header, path, target).unwrap();
            } else {
                tar.append_data(&mut header, path, data.as_slice()).unwrap();
            }
        }
        let enc = tar.into_inner().unwrap();
        enc.finish().unwrap()
    }

    #[test]
    fn version_comparison_handles_modelcat_build_counter_and_semver() {
        let ordered = [
            "0.2.0-alpha.1",
            "0.2.0-rc.1",
            "0.2.0",
            "0.2.0-build.2",
            "0.2.0-build.8",
            "0.2.0-build.10",
            "0.2.1-rc.1",
            "0.2.1",
            "0.2.1-build.1",
            "0.3.0",
        ];
        for i in 0..ordered.len() {
            assert_eq!(
                compare_versions(ordered[i], ordered[i]).unwrap(),
                Ordering::Equal,
                "self-cmp {}",
                ordered[i]
            );
            for j in (i + 1)..ordered.len() {
                assert_eq!(
                    compare_versions(ordered[i], ordered[j]).unwrap(),
                    Ordering::Less,
                    "expected {} < {}",
                    ordered[i],
                    ordered[j]
                );
                assert_eq!(
                    compare_versions(ordered[j], ordered[i]).unwrap(),
                    Ordering::Greater,
                    "expected {} > {}",
                    ordered[j],
                    ordered[i]
                );
            }
        }
        assert_eq!(
            compare_versions("v0.2.0-build.8", "0.2.0-build.8").unwrap(),
            Ordering::Equal
        );
        assert_eq!(
            compare_versions("v0.2.0-build.10", "v0.2.0-build.8").unwrap(),
            Ordering::Greater
        );
        // Reject malformed versions strictly (no lexicographic fallback)
        for bad in [
            "",
            "0.2",
            "0.2.0.1",
            "0.2.0-",
            "0.2.0-.1",
            "0.2.0-rc..1",
            "0.2.0-rc.1.",
            "0.2.0+meta",
            "0.2.0-测试",
            "not-a-version",
        ] {
            assert!(
                compare_versions(bad, "0.2.0").is_err(),
                "expected invalid version {bad:?} to be rejected"
            );
        }
    }

    #[test]
    fn embedded_public_key_decodes_as_valid_ed25519_key() {
        let raw = B64.decode(DEFAULT_UPDATE_PUBLIC_KEY_B64).unwrap();
        assert_eq!(raw.len(), 32);
        let arr: [u8; 32] = raw.try_into().unwrap();
        assert!(VerifyingKey::from_bytes(&arr).is_ok());
    }

    #[test]
    fn url_allowlist_accepts_official_hosts_and_rejects_untrusted_or_http() {
        assert!(validate_update_url(DEFAULT_UPDATE_MANIFEST_URL, false).is_ok());
        assert!(validate_update_url(
            "https://github.com/OpenDotAI/modelcat/releases/download/v0.2.0-build.9/modelcat-aarch64-apple-darwin-app.tar.gz",
            false
        ).is_ok());
        assert!(validate_update_url(
            "https://objects.githubusercontent.com/github-production-release-asset/123",
            false
        ).is_ok());
        assert!(validate_update_url(
            "https://release-assets.githubusercontent.com/github-production-release-asset/123",
            false
        ).is_ok());
        assert!(validate_update_url(
            "https://token.opendot.pro/updates/latest.json",
            false
        ).is_ok());

        // Reject HTTP, foreign repos, non-release GitHub paths, percent-encoded dotdot, arbitrary hosts, credentials, loopback in prod
        for bad in [
            "http://github.com/OpenDotAI/modelcat/releases/latest/download/latest.json",
            "https://github.com/evil/modelcat/releases/latest/download/latest.json",
            "https://github.com/OpenDotAI/modelcat/raw/main/latest.json",
            "https://github.com/OpenDotAI/modelcat/../../evil/repo/latest.json",
            "https://github.com/OpenDotAI/modelcat/releases/.%2e/evil/latest.json",
            "https://github.com/OpenDotAI/modelcat/releases/%2e./evil/latest.json",
            "https://github.com/OpenDotAI/modelcat/releases/%2e%2e/evil/latest.json",
            "https://github.com/OpenDotAI/modelcat/releases/%2E%2E/evil/latest.json",
            "https://token.opendot.pro/updates/%2f..%2fsecret",
            "https://evil.example.com/latest.json",
            "http://127.0.0.1:8080/latest.json",
            "https://user:pass@token.opendot.pro/latest.json",
            "https://token.opendot.pro:8443/latest.json",
        ] {
            assert!(
                validate_update_url(bad, false).is_err(),
                "expected production allowlist to reject {bad}"
            );
        }

        // Loopback allowed ONLY when explicitly enabled in tests
        assert!(validate_update_url("http://127.0.0.1:18080/latest.json", true).is_ok());
        assert!(validate_update_url("https://evil.example.com/latest.json", true).is_err());
    }

    #[test]
    fn signature_verification_passes_valid_and_rejects_tampering() {
        let (sk, pk_b64) = test_keypair();
        let sha = sha256_bytes(b"real archive bytes");
        let sig = sign_for_test(
            &sk,
            "0.2.0-build.9",
            "aarch64-apple-darwin",
            "macos-app",
            &sha,
        );

        assert!(verify_artifact_signature(
            "0.2.0-build.9",
            "aarch64-apple-darwin",
            "macos-app",
            &sha,
            &sig,
            &pk_b64
        )
        .is_ok());

        // Tampered archive SHA-256
        let bad_sha = sha256_bytes(b"tampered bytes");
        assert!(verify_artifact_signature(
            "0.2.0-build.9",
            "aarch64-apple-darwin",
            "macos-app",
            &bad_sha,
            &sig,
            &pk_b64
        )
        .is_err());

        // Wrong version (rollback / version swap)
        assert!(verify_artifact_signature(
            "0.2.0-build.8",
            "aarch64-apple-darwin",
            "macos-app",
            &sha,
            &sig,
            &pk_b64
        )
        .is_err());

        // Wrong target (cross-platform swap)
        assert!(verify_artifact_signature(
            "0.2.0-build.9",
            "x86_64-apple-darwin",
            "macos-app",
            &sha,
            &sig,
            &pk_b64
        )
        .is_err());

        // Wrong kind
        assert!(verify_artifact_signature(
            "0.2.0-build.9",
            "aarch64-apple-darwin",
            "unix-binary",
            &sha,
            &sig,
            &pk_b64
        )
        .is_err());

        // Wrong public key
        let wrong_pk = B64.encode(SigningKey::from_bytes(&[7u8; 32]).verifying_key().to_bytes());
        assert!(verify_artifact_signature(
            "0.2.0-build.9",
            "aarch64-apple-darwin",
            "macos-app",
            &sha,
            &sig,
            &wrong_pk
        )
        .is_err());
    }

    #[test]
    fn safe_extract_rejects_traversal_absolute_and_escaping_symlinks() {
        let root = std::env::temp_dir().join(format!("modelcat-tar-sec-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let _cleanup = CleanupDir(root.clone());

        // 1. Path traversal `../escape` — build raw tar header manually since tar::Builder rejects `..`
        let traversal_tar = {
            let mut raw_header = [0u8; 512];
            let name = b"../escape.txt";
            raw_header[..name.len()].copy_from_slice(name);
            raw_header[100..108].copy_from_slice(b"0000644\0");
            raw_header[108..116].copy_from_slice(b"0000000\0");
            raw_header[116..124].copy_from_slice(b"0000000\0");
            raw_header[124..136].copy_from_slice(b"00000000004\0");
            raw_header[136..148].copy_from_slice(b"00000000000\0");
            raw_header[148..156].copy_from_slice(b"        ");
            raw_header[156] = b'0';
            raw_header[257..263].copy_from_slice(b"ustar\0");
            raw_header[263..265].copy_from_slice(b"00");
            let cksum: u32 = raw_header.iter().map(|&b| b as u32).sum();
            let cksum_str = format!("{cksum:06o}\0 ");
            raw_header[148..156].copy_from_slice(cksum_str.as_bytes());
            let mut body = [0u8; 512];
            body[..4].copy_from_slice(b"evil");
            let mut enc = GzEncoder::new(Vec::new(), Compression::default());
            enc.write_all(&raw_header).unwrap();
            enc.write_all(&body).unwrap();
            enc.write_all(&[0u8; 1024]).unwrap();
            enc.finish().unwrap()
        };
        let p1 = root.join("traversal.tar.gz");
        fs::write(&p1, traversal_tar).unwrap();
        assert!(safe_extract_targz(&p1, &root.join("out1")).is_err());
        assert!(!root.join("escape.txt").exists());

        // 2. Absolute path `/tmp/evil`
        let abs_tar = {
            let mut raw_header = [0u8; 512];
            let name = b"/tmp/modelcat-evil.txt";
            raw_header[..name.len()].copy_from_slice(name);
            raw_header[100..108].copy_from_slice(b"0000644\0");
            raw_header[108..116].copy_from_slice(b"0000000\0");
            raw_header[116..124].copy_from_slice(b"0000000\0");
            raw_header[124..136].copy_from_slice(b"00000000004\0");
            raw_header[136..148].copy_from_slice(b"00000000000\0");
            raw_header[148..156].copy_from_slice(b"        ");
            raw_header[156] = b'0';
            raw_header[257..263].copy_from_slice(b"ustar\0");
            raw_header[263..265].copy_from_slice(b"00");
            let cksum: u32 = raw_header.iter().map(|&b| b as u32).sum();
            let cksum_str = format!("{cksum:06o}\0 ");
            raw_header[148..156].copy_from_slice(cksum_str.as_bytes());
            let mut body = [0u8; 512];
            body[..4].copy_from_slice(b"evil");
            let mut enc = GzEncoder::new(Vec::new(), Compression::default());
            enc.write_all(&raw_header).unwrap();
            enc.write_all(&body).unwrap();
            enc.write_all(&[0u8; 1024]).unwrap();
            enc.finish().unwrap()
        };
        let p2 = root.join("abs.tar.gz");
        fs::write(&p2, abs_tar).unwrap();
        assert!(safe_extract_targz(&p2, &root.join("out2")).is_err());

        // 3. Escaping relative symlink
        let escape_sym_tar = build_targz(vec![(
            "a/link",
            EntryType::Symlink,
            vec![],
            0o777,
            Some("../../etc/passwd"),
        )]);
        let p3 = root.join("sym-escape.tar.gz");
        fs::write(&p3, escape_sym_tar).unwrap();
        assert!(safe_extract_targz(&p3, &root.join("out3")).is_err());

        // 4. Internal safe symlink succeeds
        let safe_sym_tar = build_targz(vec![
            ("ModelCat.app/Contents/MacOS/modelcat", EntryType::Regular, b"bin".to_vec(), 0o755, None),
            ("ModelCat.app/Contents/MacOS/current", EntryType::Symlink, vec![], 0o777, Some("modelcat")),
        ]);
        let p4 = root.join("sym-safe.tar.gz");
        fs::write(&p4, safe_sym_tar).unwrap();
        let out4 = root.join("out4");
        safe_extract_targz(&p4, &out4).unwrap();
        assert!(out4.join("ModelCat.app/Contents/MacOS/current").symlink_metadata().unwrap().file_type().is_symlink());
    }

    #[test]
    fn atomic_swap_rolls_back_cleanly_on_failure_and_detects_readonly_dir() {
        let root = std::env::temp_dir().join(format!("modelcat-swap-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let _cleanup = CleanupDir(root.clone());

        // Rollback when staged source is missing
        let bin = root.join("modelcat");
        fs::write(&bin, b"old-binary").unwrap();
        let missing_staged = root.join("does-not-exist");
        assert!(atomic_swap_with_rollback(&bin, &missing_staged, false).is_err());
        assert_eq!(fs::read(&bin).unwrap(), b"old-binary");

        // AppTranslocation detection
        let translocated = InstallTarget::MacApp {
            app_path: PathBuf::from("/private/var/folders/xx/AppTranslocation/ABC/d/ModelCat.app"),
            exe_path: PathBuf::from(
                "/private/var/folders/xx/AppTranslocation/ABC/d/ModelCat.app/Contents/MacOS/modelcat",
            ),
        };
        let err = check_install_writability(&translocated).unwrap_err();
        assert!(err.contains("应用程序"));

        // Read-only directory detection (skip if running as root)
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let ro_dir = root.join("ro-mount");
            let ro_app = ro_dir.join("ModelCat.app");
            fs::create_dir_all(ro_app.join("Contents/MacOS")).unwrap();
            fs::set_permissions(&ro_dir, fs::Permissions::from_mode(0o555)).unwrap();
            let ro_target = InstallTarget::MacApp {
                app_path: ro_app.clone(),
                exe_path: ro_app.join("Contents/MacOS/modelcat"),
            };
            let res = check_install_writability(&ro_target);
            // Restore permissions before cleanup!
            fs::set_permissions(&ro_dir, fs::Permissions::from_mode(0o755)).unwrap();
            // Non-root users get the clean DMG guidance message.
            if unsafe { libc_geteuid_is_nonzero() } {
                assert!(res.unwrap_err().contains("应用程序"));
            }
        }
    }

    #[cfg(unix)]
    unsafe fn libc_geteuid_is_nonzero() -> bool {
        // Avoid adding libc dependency: check `id -u`
        std::process::Command::new("id")
            .arg("-u")
            .output()
            .ok()
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .map(|s| s.trim() != "0")
            .unwrap_or(true)
    }

    #[tokio::test]
    async fn end_to_end_mock_server_updates_unix_binary_and_macos_app_and_rejects_bad_redirect() {
        let (sk, pk_b64) = test_keypair();
        let root = std::env::temp_dir().join(format!("modelcat-e2e-upd-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let _cleanup = CleanupDir(root.clone());

        // Prepare both mock archives
        let unix_tar = Arc::new(build_targz(vec![(
            "modelcat",
            EntryType::Regular,
            b"#!/bin/sh\necho new-unix-v0.2.0-build.9\n".to_vec(),
            0o755,
            None,
        )]));
        let valid_plist = b"<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<plist version=\"1.0\"><dict><key>CFBundleExecutable</key><string>modelcat</string><key>CFBundleIdentifier</key><string>ai.opendot.modelcat</string></dict></plist>";
        let mac_tar = Arc::new(build_targz(vec![
            (
                "ModelCat.app/Contents/Info.plist",
                EntryType::Regular,
                valid_plist.to_vec(),
                0o644,
                None,
            ),
            (
                "ModelCat.app/Contents/MacOS/modelcat",
                EntryType::Regular,
                b"new-macos-app-binary-v0.2.0-build.9".to_vec(),
                0o755,
                None,
            ),
        ]));

        let unix_sha = sha256_bytes(&unix_tar);
        let mac_sha = sha256_bytes(&mac_tar);

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let base = format!("http://{addr}");

        let mut platforms = BTreeMap::new();
        platforms.insert(
            "x86_64-unknown-linux-gnu".to_owned(),
            PlatformAsset {
                url: format!("{base}/download/unix.tar.gz"),
                sha256: unix_sha.clone(),
                signature: sign_for_test(
                    &sk,
                    "0.2.0-build.9",
                    "x86_64-unknown-linux-gnu",
                    "unix-binary",
                    &unix_sha,
                ),
                kind: "unix-binary".to_owned(),
            },
        );
        platforms.insert(
            "aarch64-apple-darwin".to_owned(),
            PlatformAsset {
                url: format!("{base}/redirect-ok"),
                sha256: mac_sha.clone(),
                signature: sign_for_test(
                    &sk,
                    "0.2.0-build.9",
                    "aarch64-apple-darwin",
                    "macos-app",
                    &mac_sha,
                ),
                kind: "macos-app".to_owned(),
            },
        );
        let manifest_json = Arc::new(
            serde_json::to_string(&UpdateManifest {
                version: "0.2.0-build.9".to_owned(),
                notes: "修复自动更新并优化体验".to_owned(),
                pub_date: "2026-12-08T00:00:00Z".to_owned(),
                platforms,
            })
            .unwrap(),
        );

        let m_clone = Arc::clone(&manifest_json);
        let u_clone = Arc::clone(&unix_tar);
        let a_clone = Arc::clone(&mac_tar);
        let app = Router::new()
            .route(
                "/latest.json",
                get(move || {
                    let body = (*m_clone).clone();
                    async move { body }
                }),
            )
            .route(
                "/download/unix.tar.gz",
                get(move || {
                    let body = (*u_clone).clone();
                    async move { body }
                }),
            )
            .route(
                "/redirect-ok",
                get(|| async move {
                    (
                        axum::http::StatusCode::FOUND,
                        [(axum::http::header::LOCATION, "/download/mac-app.tar.gz")],
                    )
                }),
            )
            .route(
                "/redirect-evil",
                get(|| async move {
                    (
                        axum::http::StatusCode::FOUND,
                        [(axum::http::header::LOCATION, "https://evil.example.com/pwn.tar.gz")],
                    )
                }),
            )
            .route(
                "/download/mac-app.tar.gz",
                get(move || {
                    let body = (*a_clone).clone();
                    async move { body }
                }),
            );
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        // 1. Untrusted redirect hop must be rejected!
        assert!(fetch_manifest(&format!("{base}/redirect-evil"), true, None).await.is_err());

        // 2. Unix binary end-to-end check + atomic swap
        let unix_bin = root.join("bin/modelcat");
        fs::create_dir_all(unix_bin.parent().unwrap()).unwrap();
        fs::write(&unix_bin, b"old-unix-v0.2.0-build.8").unwrap();
        let unix_target = detect_install_target_from_exe(&unix_bin);
        assert!(matches!(unix_target, InstallTarget::UnixBinary { .. }));

        let check_unix = check_for_update_with_options(
            &format!("{base}/latest.json"),
            "0.2.0-build.8",
            "x86_64-unknown-linux-gnu",
            Some(&unix_target),
            &pk_b64,
            true,
            &CheckOptions::default(),
        )
        .await
        .unwrap();
        assert!(check_unix.update_available);
        assert!(check_unix.platform_supported);
        assert!(check_unix.can_apply);
        assert_eq!(check_unix.latest_version.as_deref(), Some("0.2.0-build.9"));
        assert_eq!(check_unix.asset_sha256.as_deref(), Some(unix_sha.as_str()));

        // Missing platform is explicitly reported (platform_supported == false)
        let check_missing_platform = check_for_update_with_options(
            &format!("{base}/latest.json"),
            "0.2.0-build.8",
            "aarch64-unknown-linux-gnu",
            Some(&unix_target),
            &pk_b64,
            true,
            &CheckOptions::default(),
        )
        .await
        .unwrap();
        assert!(!check_missing_platform.platform_supported);
        assert!(!check_missing_platform.update_available);
        assert!(!check_missing_platform.can_apply);
        assert!(check_missing_platform
            .cannot_apply_reason
            .as_deref()
            .unwrap_or("")
            .contains("当前平台暂未发布更新包"));

        // Pinned expected_version / expected_sha256 mismatch is rejected before download
        let pin_ver_err = apply_update_with_options(
            &format!("{base}/latest.json"),
            "0.2.0-build.8",
            "x86_64-unknown-linux-gnu",
            &unix_target,
            &pk_b64,
            true,
            &ApplyOptions {
                expected_version: Some("0.2.0-build.10".into()),
                expected_sha256: None,
                verify_codesign: false,
                upstream_proxy: None,
            },
        )
        .await
        .unwrap_err();
        assert!(pin_ver_err.to_string().contains("最新版本已变更"));

        let pin_sha_err = apply_update_with_options(
            &format!("{base}/latest.json"),
            "0.2.0-build.8",
            "x86_64-unknown-linux-gnu",
            &unix_target,
            &pk_b64,
            true,
            &ApplyOptions {
                expected_version: Some("0.2.0-build.9".into()),
                expected_sha256: Some("0".repeat(64)),
                verify_codesign: false,
                upstream_proxy: None,
            },
        )
        .await
        .unwrap_err();
        assert!(pin_sha_err.to_string().contains("校验摘要已变更"));

        let outcome_unix = apply_update_with_options(
            &format!("{base}/latest.json"),
            "0.2.0-build.8",
            "x86_64-unknown-linux-gnu",
            &unix_target,
            &pk_b64,
            true,
            &ApplyOptions {
                expected_version: check_unix.latest_version.clone(),
                expected_sha256: check_unix.asset_sha256.clone(),
                verify_codesign: false,
                upstream_proxy: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(outcome_unix.updated_to, "0.2.0-build.9");
        assert!(matches!(outcome_unix.restart_target, RestartTarget::Binary(_)));
        assert_eq!(
            fs::read(&unix_bin).unwrap(),
            b"#!/bin/sh\necho new-unix-v0.2.0-build.9\n"
        );

        // 3. macOS .app bundle end-to-end check + redirect + atomic swap
        let mac_app = root.join("Apps/ModelCat.app");
        let mac_exe = mac_app.join("Contents/MacOS/modelcat");
        fs::create_dir_all(mac_exe.parent().unwrap()).unwrap();
        fs::write(&mac_exe, b"old-mac-v0.2.0-build.8").unwrap();
        let mac_target = detect_install_target_from_exe(&mac_exe);
        assert!(matches!(mac_target, InstallTarget::MacApp { .. }));

        let outcome_mac = apply_update_with_options(
            &format!("{base}/latest.json"),
            "0.2.0-build.8",
            "aarch64-apple-darwin",
            &mac_target,
            &pk_b64,
            true,
            &ApplyOptions {
                expected_version: Some("0.2.0-build.9".into()),
                expected_sha256: Some(mac_sha.clone()),
                verify_codesign: false,
                upstream_proxy: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(outcome_mac.updated_to, "0.2.0-build.9");
        assert!(matches!(outcome_mac.restart_target, RestartTarget::MacApp(_)));
        assert_eq!(
            fs::read(&mac_exe).unwrap(),
            b"new-macos-app-binary-v0.2.0-build.9"
        );
        assert_eq!(
            fs::read(mac_app.join("Contents/Info.plist")).unwrap(),
            valid_plist
        );

        srv.abort();
    }

    #[tokio::test]
    async fn tampered_download_bytes_fail_before_extraction_and_keep_original_binary() {
        let (sk, pk_b64) = test_keypair();
        let root = std::env::temp_dir().join(format!("modelcat-tamper-upd-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let _cleanup = CleanupDir(root.clone());

        let expected_sha = sha256_bytes(b"legitimate archive");
        let sig = sign_for_test(
            &sk,
            "0.2.0-build.9",
            "x86_64-unknown-linux-gnu",
            "unix-binary",
            &expected_sha,
        );

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let base = format!("http://{addr}");

        let mut platforms = BTreeMap::new();
        platforms.insert(
            "x86_64-unknown-linux-gnu".to_owned(),
            PlatformAsset {
                url: format!("{base}/tampered.tar.gz"),
                sha256: expected_sha,
                signature: sig,
                kind: "unix-binary".to_owned(),
            },
        );
        let manifest_json = serde_json::to_string(&UpdateManifest {
            version: "0.2.0-build.9".to_owned(),
            notes: "test".to_owned(),
            pub_date: "2026-12-08T00:00:00Z".to_owned(),
            platforms,
        })
        .unwrap();

        let app = Router::new()
            .route("/latest.json", get(move || async move { manifest_json }))
            .route(
                "/tampered.tar.gz",
                get(|| async move { b"TAMPERED BYTES".to_vec() }),
            );
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let bin = root.join("modelcat");
        fs::write(&bin, b"untouched-original").unwrap();
        let target = detect_install_target_from_exe(&bin);

        let err = apply_update_with_options(
            &format!("{base}/latest.json"),
            "0.2.0-build.8",
            "x86_64-unknown-linux-gnu",
            &target,
            &pk_b64,
            true,
            &ApplyOptions {
                verify_codesign: false,
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        assert!(err.to_string().contains("SHA-256"), "unexpected error: {err}");
        assert_eq!(fs::read(&bin).unwrap(), b"untouched-original");

        srv.abort();
    }

    #[test]
    fn updater_state_apply_lock_prevents_concurrent_updates() {
        let state = UpdaterState::new();
        {
            let guard = state.try_begin_apply().expect("first lock should succeed");
            assert!(state.try_begin_apply().is_none(), "concurrent lock must fail");
            drop(guard);
        }
        let mut restart_guard = state.try_begin_apply().expect("lock should release on drop");
        restart_guard.keep_locked_for_restart();
        drop(restart_guard);
        assert!(
            state.try_begin_apply().is_none(),
            "restart lock must remain held"
        );
    }

    #[test]
    fn ts_sign_release_roundtrip_verifies_in_rust() {
        let script = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../scripts/sign-release.ts");
        if !script.is_file() {
            panic!("missing scripts/sign-release.ts at {}", script.display());
        }
        let node_bin = std::env::var_os("PATH")
            .and_then(|paths| {
                std::env::split_paths(&paths)
                    .map(|dir| dir.join("node"))
                    .find(|candidate| candidate.is_file())
            })
            .unwrap_or_else(|| PathBuf::from("node"));

        let seed = [99u8; 32];
        let sk = SigningKey::from_bytes(&seed);
        let seed_b64 = B64.encode(seed);
        let pk_b64 = B64.encode(sk.verifying_key().to_bytes());

        let root = std::env::temp_dir().join(format!("modelcat-ts-sign-{}", uuid::Uuid::new_v4()));
        let rel = root.join("release");
        fs::create_dir_all(&rel).unwrap();
        let _cleanup = CleanupDir(root.clone());

        fs::write(rel.join("modelcat-aarch64-apple-darwin-app.tar.gz"), b"fake mac app tarball").unwrap();
        fs::write(rel.join("modelcat-x86_64-unknown-linux-gnu.tar.gz"), b"fake linux tarball").unwrap();
        let notes_file = root.join("notes.md");
        fs::write(&notes_file, "# ModelCat 0.2.0-build.9\n\n- 新增统一自动更新功能\n").unwrap();

        let output = std::process::Command::new(&node_bin)
            .arg(&script)
            .args([
                "--release-dir",
                rel.to_str().unwrap(),
                "--version",
                "0.2.0-build.9",
                "--notes-file",
                notes_file.to_str().unwrap(),
                "--verify-pubkey",
                &pk_b64,
            ])
            .env("MODELCAT_UPDATE_SIGNING_KEY", &seed_b64)
            .output()
            .expect("failed to execute sign-release.ts");
        assert!(
            output.status.success(),
            "sign-release.ts failed: stdout={} stderr={}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );

        let manifest_text = fs::read_to_string(rel.join("latest.json")).unwrap();
        let manifest: UpdateManifest = serde_json::from_str(&manifest_text).unwrap();
        assert_eq!(manifest.version, "0.2.0-build.9");
        assert!(manifest.notes.contains("新增统一自动更新功能"));
        assert_eq!(manifest.platforms.len(), 2);

        for (target, asset) in &manifest.platforms {
            verify_artifact_signature(
                &manifest.version,
                target,
                &asset.kind,
                &asset.sha256,
                &asset.signature,
                &pk_b64,
            )
            .unwrap_or_else(|e| panic!("rust verification failed for {target}: {e}"));
            validate_update_url(&asset.url, false).unwrap();
        }

        // Verify --require-targets fails closed when a required platform archive is missing
        let missing_req = std::process::Command::new(&node_bin)
            .arg(&script)
            .args([
                "--release-dir",
                rel.to_str().unwrap(),
                "--version",
                "0.2.0-build.9",
                "--verify-pubkey",
                &pk_b64,
                "--require-targets",
                "aarch64-apple-darwin,x86_64-apple-darwin",
            ])
            .env("MODELCAT_UPDATE_SIGNING_KEY", &seed_b64)
            .output()
            .expect("failed to execute sign-release.ts");
        assert!(
            !missing_req.status.success(),
            "sign-release.ts must fail when --require-targets has missing archive"
        );

        // Verify signing works via built-in node:crypto with /usr/bin-only PATH (no external OpenSSL CLI needed)
        let path_order_test = std::process::Command::new(&node_bin)
            .arg(&script)
            .args([
                "--release-dir",
                rel.to_str().unwrap(),
                "--version",
                "0.2.0-build.9",
                "--verify-pubkey",
                &pk_b64,
                "--require-targets",
                "aarch64-apple-darwin,x86_64-unknown-linux-gnu",
            ])
            .env("MODELCAT_UPDATE_SIGNING_KEY", &seed_b64)
            .env("PATH", "/usr/bin:/bin")
            .output()
            .expect("failed to execute sign-release.ts with /usr/bin-only PATH");
        assert!(
            path_order_test.status.success(),
            "sign-release.ts should sign natively with /usr/bin-only PATH: stderr={}",
            String::from_utf8_lossy(&path_order_test.stderr)
        );
    }

    #[test]
    fn cross_process_flock_blocks_concurrent_acquire_and_releases_on_drop() {
        let root = std::env::temp_dir().join(format!("modelcat-flock-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let _cleanup = CleanupDir(root.clone());

        // Released on drop even if a duplicated fd (e.g. concurrent fork() before exec())
        // momentarily still references the same open file description.
        let dup_fd;
        {
            let lock1 = acquire_cross_process_lock(&root).expect("first flock should succeed");
            dup_fd = lock1._file.try_clone().expect("try_clone lock file");
            let err = acquire_cross_process_lock(&root)
                .err()
                .expect("second concurrent flock must fail");
            assert!(
                is_update_in_progress_error(&err),
                "expected UpdateInProgressError, got {err:?}"
            );
        }

        // Released on drop while `dup_fd` is still alive
        let _lock2 = acquire_cross_process_lock(&root)
            .expect("flock should re-acquire immediately after drop even with dup_fd alive");
        drop(dup_fd);
    }

    #[test]
    fn safe_extract_rejects_gzip_stream_bomb_and_chained_or_cyclic_symlinks() {
        let root = std::env::temp_dir().join(format!("modelcat-hardened-tar-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let _cleanup = CleanupDir(root.clone());

        // 1. Decompressed stream bomb (single gzip stream with huge trailing zero blocks beyond stream limit)
        let bomb_raw = {
            let enc = GzEncoder::new(Vec::new(), Compression::best());
            let mut tar = Builder::new(enc);
            let mut header = Header::new_gnu();
            header.set_entry_type(EntryType::Regular);
            header.set_mode(0o755);
            header.set_size(5);
            header.set_cksum();
            tar.append_data(&mut header, "modelcat", &b"small"[..])
                .unwrap();
            let mut enc = tar.into_inner().unwrap();
            enc.write_all(&vec![0u8; 128 * 1024]).unwrap();
            enc.finish().unwrap()
        };
        let bomb_err = safe_extract_targz_from_reader_with_limit(
            std::io::Cursor::new(&bomb_raw),
            &root.join("bomb-out"),
            64 * 1024,
        );
        assert!(bomb_err.is_err(), "oversized decompressed stream must be rejected");

        // 2. Multi-hop chained symlink escape (passes naive per-entry depth check, caught by chain resolver)
        let chain_tar = build_targz(vec![
            ("a/b/link1", EntryType::Symlink, vec![], 0o777, Some("..")),
            (
                "a/b/link2",
                EntryType::Symlink,
                vec![],
                0o777,
                Some("link1/../../etc/passwd"),
            ),
        ]);
        let chain_err =
            safe_extract_targz_from_reader(std::io::Cursor::new(&chain_tar), &root.join("chain-out"));
        assert!(
            chain_err.is_err(),
            "multi-hop chained symlink escape must be rejected"
        );

        // 3. Symlink cycle must be rejected
        let cycle_tar = build_targz(vec![
            ("a/l1", EntryType::Symlink, vec![], 0o777, Some("l2")),
            ("a/l2", EntryType::Symlink, vec![], 0o777, Some("l1")),
        ]);
        let cycle_err =
            safe_extract_targz_from_reader(std::io::Cursor::new(&cycle_tar), &root.join("cycle-out"));
        assert!(cycle_err.is_err(), "symlink cycle must be rejected");
    }

    #[test]
    fn validate_macos_app_bundle_rejects_bad_plist_and_bundle_escaping_symlinks() {
        let root = std::env::temp_dir().join(format!("modelcat-bundle-val-{}", uuid::Uuid::new_v4()));
        let app = root.join("ModelCat.app");
        fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
        let _cleanup = CleanupDir(root.clone());

        fs::write(app.join("Contents/MacOS/modelcat"), b"fake-macho").unwrap();
        // Missing Info.plist fails
        assert!(validate_macos_app_bundle(&app, false).is_err());

        // Bad CFBundleExecutable fails
        fs::write(
            app.join("Contents/Info.plist"),
            "<plist><dict><key>CFBundleExecutable</key><string>evil</string><key>CFBundleIdentifier</key><string>ai.opendot.modelcat</string></dict></plist>",
        )
        .unwrap();
        assert!(validate_macos_app_bundle(&app, false).is_err());

        // Valid plist passes (with verify_codesign=false for synthetic mock bundle)
        fs::write(
            app.join("Contents/Info.plist"),
            "<plist><dict><key>CFBundleExecutable</key><string>modelcat</string><key>CFBundleIdentifier</key><string>ai.opendot.modelcat</string></dict></plist>",
        )
        .unwrap();
        assert!(validate_macos_app_bundle(&app, false).is_ok());

        // Symlink inside ModelCat.app escaping ModelCat.app fails
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("../../outside", app.join("Contents/escape")).unwrap();
            assert!(validate_macos_app_bundle(&app, false).is_err());
        }
    }

    #[test]
    fn sanitize_terminal_text_strips_ansi_and_control_chars_keeping_newlines() {
        let dirty = "\x1b[31mRed\x1b[0m\x1b]0;pwned title\x07\r\n\t修复\u{009b}2J更新\x07成功";
        let clean = sanitize_terminal_text(dirty);
        assert_eq!(clean, "Red\n\t修复更新成功");
    }

    #[test]
    fn parse_scutil_proxy_output_prefers_https_and_handles_fallbacks_and_edge_cases() {
        // HTTPS preferred over SOCKS and HTTP
        let all_enabled = r#"
<dictionary> {
  HTTPEnable : 1
  HTTPPort : 8080
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 7898
  SOCKSProxy : 127.0.0.1
}
"#;
        assert_eq!(
            parse_scutil_proxy_output(all_enabled),
            Some("http://127.0.0.1:7897".to_owned())
        );

        // Fallback to SOCKS when HTTPS disabled
        let socks_only = r#"
<dictionary> {
  HTTPEnable : 1
  HTTPPort : 8080
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 0
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 1080
  SOCKSProxy : ::1
}
"#;
        assert_eq!(
            parse_scutil_proxy_output(socks_only),
            Some("socks5h://[::1]:1080".to_owned())
        );

        // Fallback to HTTP when HTTPS & SOCKS disabled
        let http_only = r#"
<dictionary> {
  HTTPEnable : 1
  HTTPPort : 8888
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 0
  SOCKSEnable : 0
}
"#;
        assert_eq!(
            parse_scutil_proxy_output(http_only),
            Some("http://127.0.0.1:8888".to_owned())
        );

        // All disabled returns None
        let disabled = r#"
<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 0
  SOCKSEnable : 0
}
"#;
        assert_eq!(parse_scutil_proxy_output(disabled), None);

        // Malformed / zero ports ignored; falls back to next valid proxy or None
        let bad_ports = r#"
<dictionary> {
  HTTPSEnable : 1
  HTTPSPort : notaport
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 0
  SOCKSProxy : 127.0.0.1
  HTTPEnable : 1
  HTTPPort : 99999
  HTTPProxy : 127.0.0.1
}
"#;
        assert_eq!(parse_scutil_proxy_output(bad_ports), None);
    }

    #[tokio::test]
    async fn fetch_manifest_404_returns_friendly_unreleased_message() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let base = format!("http://{addr}");

        let app = Router::new().route(
            "/latest.json",
            get(|| async { axum::http::StatusCode::NOT_FOUND }),
        );
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let err = fetch_manifest(&format!("{base}/latest.json"), true, None)
            .await
            .unwrap_err();
        assert_eq!(
            err.to_string(),
            "当前版本渠道暂未发布自动更新清单，待下次正式发版后即可在线更新"
        );

        // Archive download 404 still returns HTTP 404
        let archive_err = get_following_allowed_redirects(
            &format!("{base}/latest.json"),
            true,
            MANIFEST_TIMEOUT,
            None,
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(archive_err.to_string(), "更新服务器返回 HTTP 404");

        srv.abort();
    }

    #[test]
    fn resolve_update_proxy_respects_priority_and_validates_schemes() {
        // 1. Standard proxy env var always wins over configured upstream_proxy and system proxy
        let mut system_called = false;
        assert_eq!(
            resolve_update_proxy_with(true, Some("http://127.0.0.1:7890"), || {
                system_called = true;
                Some("http://127.0.0.1:7897".to_owned())
            }),
            UpdateProxyDecision::EnvDefault
        );
        assert_eq!(
            resolve_update_proxy_with(true, Some("off"), || {
                system_called = true;
                Some("http://127.0.0.1:7897".to_owned())
            }),
            UpdateProxyDecision::EnvDefault
        );
        assert!(
            !system_called,
            "system proxy detection should not run when env proxy is set"
        );

        // 2. Explicit configured upstream_proxy (http, https, socks5, socks5h) takes priority over system proxy
        for valid in [
            "http://127.0.0.1:7890",
            "https://proxy.example.com:8443",
            "socks5://127.0.0.1:1080",
            "socks5h://127.0.0.1:1080",
        ] {
            let mut called = false;
            let padded = format!("  {valid}  ");
            assert_eq!(
                resolve_update_proxy_with(false, Some(&padded), || {
                    called = true;
                    Some("http://127.0.0.1:7897".to_owned())
                }),
                UpdateProxyDecision::Explicit(valid.to_owned()),
                "expected valid explicit proxy {valid}"
            );
            assert!(
                !called,
                "system proxy detection should not run when explicit upstream_proxy is configured"
            );
            assert!(
                build_http_client(MANIFEST_TIMEOUT, false, Some(valid)).is_ok(),
                "build_http_client should accept valid proxy {valid}"
            );
        }

        // 3. "off" (case-insensitive) explicitly bypasses macOS system proxy
        for off_val in ["off", "OFF", " Off "] {
            let mut called = false;
            assert_eq!(
                resolve_update_proxy_with(false, Some(off_val), || {
                    called = true;
                    Some("http://127.0.0.1:7897".to_owned())
                }),
                UpdateProxyDecision::Direct
            );
            assert!(
                !called,
                "upstream_proxy='off' must NOT fall back to system proxy"
            );
        }

        // 4. "auto" / empty / None falls back to macOS system proxy (or Direct if none)
        for auto_val in [Some("auto"), Some("AUTO"), Some("  auto  "), Some(""), Some("   "), None] {
            assert_eq!(
                resolve_update_proxy_with(false, auto_val, || Some("http://127.0.0.1:7897".to_owned())),
                UpdateProxyDecision::Explicit("http://127.0.0.1:7897".to_owned()),
                "expected {auto_val:?} to fall back to system proxy"
            );
            assert_eq!(
                resolve_update_proxy_with(false, auto_val, || None),
                UpdateProxyDecision::Direct,
                "expected {auto_val:?} without system proxy to return Direct"
            );
        }

        // 5. Invalid proxy strings are ignored cleanly (no panic, no error, Direct fallback)
        for invalid in [
            "ftp://127.0.0.1:21",
            "socks4://127.0.0.1:1080",
            "not-a-proxy-url",
            "http://",
            "http://127.0.0.1:7890\n",
            "file:///etc/passwd",
        ] {
            let mut called = false;
            assert_eq!(
                resolve_update_proxy_with(false, Some(invalid), || {
                    called = true;
                    Some("http://127.0.0.1:7897".to_owned())
                }),
                UpdateProxyDecision::Direct,
                "expected invalid proxy {invalid:?} to be ignored cleanly"
            );
            assert!(!called);
            assert!(
                build_http_client(MANIFEST_TIMEOUT, false, Some(invalid)).is_ok(),
                "build_http_client should ignore invalid proxy {invalid:?} cleanly"
            );
        }
    }
}
