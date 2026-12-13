#!/usr/bin/env python3
"""Download, SHA-256 verify, and extract the pinned official sing-box binary."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import posixpath
import shutil
import tarfile
import tempfile
import urllib.request
from pathlib import Path

SINGBOX_VERSION = "1.13.21"
SINGBOX_RELEASE_BASE = f"https://github.com/SagerNet/sing-box/releases/download/v{SINGBOX_VERSION}"

TARGETS: dict[str, dict[str, str]] = {
    "aarch64-apple-darwin": {
        "asset": f"sing-box-{SINGBOX_VERSION}-darwin-arm64.tar.gz",
        "url": f"{SINGBOX_RELEASE_BASE}/sing-box-{SINGBOX_VERSION}-darwin-arm64.tar.gz",
        "sha256": "62bca85bf08b9145288729cf010c98ea9877b8086f7369cde9e127012d509424",
    },
    "x86_64-apple-darwin": {
        "asset": f"sing-box-{SINGBOX_VERSION}-darwin-amd64.tar.gz",
        "url": f"{SINGBOX_RELEASE_BASE}/sing-box-{SINGBOX_VERSION}-darwin-amd64.tar.gz",
        "sha256": "61093d79211a6ae7b707d30f07be35b1167ca8366bf0dbc06ee5fb35c90dc9e8",
    },
    "x86_64-unknown-linux-gnu": {
        "asset": f"sing-box-{SINGBOX_VERSION}-linux-amd64.tar.gz",
        "url": f"{SINGBOX_RELEASE_BASE}/sing-box-{SINGBOX_VERSION}-linux-amd64.tar.gz",
        "sha256": "24f9ef8e7234e13e71e74c3598a4164c5fe07b7b67ccc6e96cf68b54789f72cd",
    },
    "aarch64-unknown-linux-gnu": {
        "asset": f"sing-box-{SINGBOX_VERSION}-linux-arm64.tar.gz",
        "url": f"{SINGBOX_RELEASE_BASE}/sing-box-{SINGBOX_VERSION}-linux-arm64.tar.gz",
        "sha256": "3e30b876c9a93c19e503e2a2d6249cf05e6a26766553d4b61e1daf48223f304f",
    },
}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def download_verified(url: str, expected_sha256: str, destination: Path) -> Path:
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.is_file():
        actual = sha256_file(destination)
        if actual == expected_sha256:
            return destination
        raise ValueError(
            f"Cached archive checksum mismatch for {destination}: expected {expected_sha256}, got {actual}"
        )

    partial_fd, partial_raw = tempfile.mkstemp(prefix=".singbox-", suffix=".partial", dir=destination.parent)
    os.close(partial_fd)
    partial = Path(partial_raw)
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "ModelCat-Build/0.2"})
        with urllib.request.urlopen(req, timeout=120) as response, partial.open("wb") as out:
            shutil.copyfileobj(response, out)
        actual = sha256_file(partial)
        if actual != expected_sha256:
            raise ValueError(
                f"Downloaded archive checksum mismatch for {url}: expected {expected_sha256}, got {actual}"
            )
        partial.replace(destination)
        return destination
    except Exception:
        if partial.exists():
            partial.unlink()
        raise


def validate_member_path(name: str) -> str:
    normalized = posixpath.normpath(name)
    parts = Path(normalized).parts
    if not parts or Path(name).is_absolute() or ".." in parts:
        raise ValueError(f"Unsafe archive member path: {name!r}")
    return normalized


def atomic_write_stream(stream, destination: Path, mode: int) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    tmp_fd, tmp_raw = tempfile.mkstemp(prefix=".extract-", dir=destination.parent)
    os.close(tmp_fd)
    tmp_path = Path(tmp_raw)
    try:
        with tmp_path.open("wb") as out:
            shutil.copyfileobj(stream, out)
        tmp_path.chmod(mode)
        # Replacing with a fresh inode avoids macOS code-signature cache issues on in-place overwrites.
        tmp_path.replace(destination)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink()
        raise


def prepare_singbox(target: str, output_dir: Path, cache_dir: Path | None = None) -> dict[str, object]:
    if target not in TARGETS:
        supported = ", ".join(sorted(TARGETS))
        raise ValueError(f"Unsupported target {target!r}; expected one of: {supported}")
    spec = TARGETS[target]
    output_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="singbox-dl-", dir=output_dir) as tmp_dl:
        archive_path = (cache_dir / spec["asset"]) if cache_dir is not None else (Path(tmp_dl) / spec["asset"])
        download_verified(spec["url"], spec["sha256"], archive_path)

        binary_dest = output_dir / "sing-box"
        license_dest = output_dir / "sing-box-LICENSE.txt"
        extracted_binary = False
        extracted_license = False

        with tarfile.open(archive_path, "r:gz") as archive:
            for member in archive.getmembers():
                validate_member_path(member.name)
                if member.isdev() or member.issym() or member.islnk():
                    continue
                if not member.isfile():
                    continue
                basename = Path(member.name).name
                if basename == "sing-box" and not extracted_binary:
                    extracted = archive.extractfile(member)
                    if extracted is None:
                        raise ValueError("Failed to read sing-box binary from archive")
                    atomic_write_stream(extracted, binary_dest, 0o755)
                    extracted_binary = True
                elif basename == "LICENSE" and not extracted_license:
                    extracted = archive.extractfile(member)
                    if extracted is not None:
                        atomic_write_stream(extracted, license_dest, 0o644)
                        extracted_license = True

        if not extracted_binary or not binary_dest.is_file():
            raise ValueError(f"Archive {spec['asset']} did not contain a sing-box executable")

    return {
        "version": SINGBOX_VERSION,
        "target": target,
        "asset": spec["asset"],
        "sha256": spec["sha256"],
        "binary": str(binary_dest),
        "binary_sha256": sha256_file(binary_dest),
        "license": str(license_dest) if extracted_license else None,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True, choices=sorted(TARGETS), help="Rust target triple")
    parser.add_argument("--output", type=Path, required=True, help="Output directory for extracted sing-box binary")
    parser.add_argument("--cache-dir", type=Path, default=None, help="Optional directory to cache downloaded release archives")
    args = parser.parse_args()
    result = prepare_singbox(args.target, args.output, args.cache_dir)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
