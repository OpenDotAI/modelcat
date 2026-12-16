use std::{
    collections::VecDeque,
    ffi::OsString,
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};

use anyhow::{bail, ensure, Context, Result};
use flate2::read::GzDecoder;
use tar::{Archive, EntryType};

use super::{
    InstallTarget, UpdateInProgressError, MAX_DECOMPRESSED_STREAM_BYTES, MAX_EXTRACTED_BYTES,
    MAX_EXTRACTED_ENTRIES,
};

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

pub(super) fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

pub(super) struct CleanupDir(pub(super) PathBuf);

impl Drop for CleanupDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(super) fn create_private_dir(path: &Path) -> Result<()> {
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

pub(super) fn fsync_dir(dir: &Path) {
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
    pub(super) _file: fs::File,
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

pub(super) fn safe_extract_targz_from_reader_with_limit<R: Read>(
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
pub(super) fn swap_macos_app(target_app: &Path, staged_app: &Path) -> Result<()> {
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
