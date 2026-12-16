use std::cmp::Ordering;

use anyhow::{anyhow, bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::{Signature, VerifyingKey};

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
pub(super) struct ParsedVersion {
    major: u64,
    minor: u64,
    patch: u64,
    track: ReleaseTrack,
}

pub(super) fn parse_version(raw: &str) -> Result<ParsedVersion> {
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

pub(super) fn is_loopback_host(host: &str) -> bool {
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
