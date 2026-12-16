use std::{
    cmp::Ordering,
    fs,
    io::{Seek, SeekFrom, Write},
    path::Path,
};

use anyhow::{bail, ensure, Context, Result};
use futures_util::StreamExt;
use sha2::{Digest, Sha256};

use super::archive::{
    acquire_cross_process_lock, check_install_writability, create_private_dir,
    detect_install_target, fsync_dir, hex_encode, safe_extract_targz_from_reader, swap_macos_app,
    validate_macos_app_bundle, CleanupDir,
};
use super::network::{fetch_manifest, get_following_allowed_redirects};
use super::verify::{compare_versions, validate_update_url, verify_artifact_signature};
use super::{
    current_target, current_version, resolve_manifest_url, ApplyOptions, ApplyOutcome,
    CheckOptions, InstallTarget, PlatformAsset, RestartTarget, UpdateCheckReport, ARCHIVE_TIMEOUT,
    DEFAULT_UPDATE_PUBLIC_KEY_B64, MAX_ARCHIVE_BYTES,
};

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
