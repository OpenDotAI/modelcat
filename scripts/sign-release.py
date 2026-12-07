#!/usr/bin/env python3
"""Generate and Ed25519-sign ModelCat's unified auto-update manifest (latest.json).

Uses only Python 3 stdlib + OpenSSL `pkeyutl -rawin` (works on Ubuntu 22.04 and macOS).
Reads the 32-byte raw Ed25519 private seed (base64) from env `MODELCAT_UPDATE_SIGNING_KEY`.
"""
from __future__ import annotations

import argparse
import base64
import datetime
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

PKCS8_ED25519_PREFIX = bytes.fromhex("302e020100300506032b657004220420")
SPKI_ED25519_PREFIX = bytes.fromhex("302a300506032b6570032100")

VERSION_REGEX = re.compile(r"\d+\.\d+\.\d+(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?")

PLATFORM_PATTERNS = [
    ("aarch64-apple-darwin", "macos-app", "modelcat-aarch64-apple-darwin-app.tar.gz"),
    ("x86_64-apple-darwin", "macos-app", "modelcat-x86_64-apple-darwin-app.tar.gz"),
    ("x86_64-unknown-linux-gnu", "unix-binary", "modelcat-x86_64-unknown-linux-gnu.tar.gz"),
    ("aarch64-unknown-linux-gnu", "unix-binary", "modelcat-aarch64-unknown-linux-gnu.tar.gz"),
]
KNOWN_TARGETS = {target for target, _, _ in PLATFORM_PATTERNS}


def supports_openssl_rawin(bin_path: str) -> bool:
    try:
        proc = subprocess.run(
            [bin_path, "pkeyutl", "-help"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    combined = (proc.stdout or "") + "\n" + (proc.stderr or "")
    return "-rawin" in combined


def discover_openssl_bin() -> str:
    raw_candidates = [
        os.environ.get("OPENSSL_BIN", "").strip(),
        "/opt/homebrew/opt/openssl@3/bin/openssl",
        "/opt/homebrew/bin/openssl",
        "/usr/local/opt/openssl@3/bin/openssl",
        shutil.which("openssl") or "",
    ]
    seen: set[str] = set()
    for candidate in raw_candidates:
        if not candidate or candidate in seen:
            continue
        seen.add(candidate)
        if not os.path.isfile(candidate) or not os.access(candidate, os.X_OK):
            continue
        if supports_openssl_rawin(candidate):
            return candidate
    raise SystemExit(
        "No OpenSSL binary supporting `pkeyutl -rawin` (Ed25519) was found. "
        "On macOS, install OpenSSL 3 (`brew install openssl@3`) or set OPENSSL_BIN."
    )


def der_to_pem(der: bytes, label: str) -> str:
    b64 = base64.b64encode(der).decode("ascii")
    lines = [b64[i : i + 64] for i in range(0, len(b64), 64)]
    return f"-----BEGIN {label}-----\n" + "\n".join(lines) + f"\n-----END {label}-----\n"


def canonical_signing_message(version: str, target: str, kind: str, sha256_hex: str) -> bytes:
    clean_version = version.strip().lstrip("vV")
    return f"modelcat-update-v1\n{clean_version}\n{target.strip()}\n{kind.strip()}\n{sha256_hex.strip().lower()}\n".encode(
        "utf-8"
    )


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def extract_concise_notes(notes_file: Path | None, version: str) -> str:
    if not notes_file or not notes_file.is_file():
        return f"ModelCat v{version}"
    raw = notes_file.read_text(encoding="utf-8").strip()
    # Strip trailing automated build/signing boilerplate sections if present.
    raw = re.split(r"\n## Build\b", raw, maxsplit=1)[0].strip()
    lines = [line.rstrip() for line in raw.splitlines()]
    # Drop leading "# ModelCat ..." title line if redundant.
    if lines and lines[0].lstrip().startswith("# ModelCat"):
        lines = lines[1:]
    cleaned = "\n".join(lines).strip()
    if not cleaned:
        return f"ModelCat v{version}"
    if len(cleaned) > 1200:
        cleaned = cleaned[:1197].rstrip() + "..."
    return cleaned


def sign_message_openssl(openssl_bin: str, priv_pem_path: Path, message: bytes, tmp_dir: Path) -> bytes:
    msg_path = tmp_dir / "msg.bin"
    sig_path = tmp_dir / "sig.bin"
    msg_path.write_bytes(message)
    subprocess.run(
        [
            openssl_bin,
            "pkeyutl",
            "-sign",
            "-rawin",
            "-inkey",
            str(priv_pem_path),
            "-in",
            str(msg_path),
            "-out",
            str(sig_path),
        ],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    sig = sig_path.read_bytes()
    if len(sig) != 64:
        raise RuntimeError(f"Expected 64-byte Ed25519 signature, got {len(sig)} bytes")
    return sig


def verify_message_openssl(
    openssl_bin: str, pub_pem_path: Path, message: bytes, sig: bytes, tmp_dir: Path
) -> None:
    msg_path = tmp_dir / "verify_msg.bin"
    sig_path = tmp_dir / "verify_sig.bin"
    msg_path.write_bytes(message)
    sig_path.write_bytes(sig)
    subprocess.run(
        [
            openssl_bin,
            "pkeyutl",
            "-verify",
            "-rawin",
            "-pubin",
            "-inkey",
            str(pub_pem_path),
            "-in",
            str(msg_path),
            "-sigfile",
            str(sig_path),
        ],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )


def derive_raw_pubkey_openssl(openssl_bin: str, priv_pem_path: Path, tmp_dir: Path) -> bytes:
    pub_der_path = tmp_dir / "derived_pub.der"
    subprocess.run(
        [
            openssl_bin,
            "pkey",
            "-in",
            str(priv_pem_path),
            "-pubout",
            "-outform",
            "DER",
            "-out",
            str(pub_der_path),
        ],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    der = pub_der_path.read_bytes()
    if len(der) != 44 or not der.startswith(SPKI_ED25519_PREFIX):
        raise RuntimeError("Unexpected SPKI DER format from openssl pkey -pubout")
    return der[len(SPKI_ED25519_PREFIX) :]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release-dir", type=Path, required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--repo", default="OpenDotAI/modelcat")
    parser.add_argument("--notes-file", type=Path, default=None)
    parser.add_argument("--pub-date", default=None)
    parser.add_argument("--verify-pubkey", default=None, help="Expected 32-byte raw Ed25519 public key (base64)")
    parser.add_argument(
        "--require-targets",
        default=None,
        help="Comma-separated list of target triples that MUST be present in --release-dir",
    )
    args = parser.parse_args()

    version = args.version.strip().removeprefix("v").removeprefix("V")
    if not VERSION_REGEX.fullmatch(version):
        raise SystemExit(f"Invalid release version: {args.version!r}")

    required_targets: list[str] = []
    if args.require_targets:
        required_targets = [t.strip() for t in args.require_targets.split(",") if t.strip()]
        unknown = [t for t in required_targets if t not in KNOWN_TARGETS]
        if unknown:
            raise SystemExit(f"Unknown target(s) in --require-targets: {', '.join(unknown)}")

    openssl_bin = discover_openssl_bin()

    seed_b64 = os.environ.get("MODELCAT_UPDATE_SIGNING_KEY", "").strip()
    if not seed_b64:
        raise SystemExit("MODELCAT_UPDATE_SIGNING_KEY environment variable is required")
    try:
        seed = base64.b64decode(seed_b64, validate=True)
    except Exception as exc:
        raise SystemExit(f"MODELCAT_UPDATE_SIGNING_KEY is not valid base64: {exc}") from exc
    if len(seed) != 32:
        raise SystemExit(f"MODELCAT_UPDATE_SIGNING_KEY must decode to 32 bytes (got {len(seed)})")

    if not args.release_dir.is_dir():
        raise SystemExit(f"Release directory does not exist: {args.release_dir}")

    pub_date = args.pub_date or datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    notes = extract_concise_notes(args.notes_file, version)

    with tempfile.TemporaryDirectory(prefix="modelcat-sign-") as td:
        tmp_dir = Path(td)
        priv_pem_path = tmp_dir / "priv.pem"
        priv_pem_path.write_text(der_to_pem(PKCS8_ED25519_PREFIX + seed, "PRIVATE KEY"), encoding="utf-8")
        os.chmod(priv_pem_path, 0o600)

        derived_pub = derive_raw_pubkey_openssl(openssl_bin, priv_pem_path, tmp_dir)
        derived_pub_b64 = base64.b64encode(derived_pub).decode("ascii")

        verify_pub_pem: Path | None = None
        if args.verify_pubkey:
            expected_pub_b64 = args.verify_pubkey.strip()
            expected_pub = base64.b64decode(expected_pub_b64, validate=True)
            if len(expected_pub) != 32:
                raise SystemExit("--verify-pubkey must decode to 32 bytes")
            if derived_pub != expected_pub:
                raise SystemExit(
                    f"Signing key public key mismatch! derived={derived_pub_b64} expected={expected_pub_b64}"
                )
            verify_pub_pem = tmp_dir / "pub.pem"
            verify_pub_pem.write_text(
                der_to_pem(SPKI_ED25519_PREFIX + expected_pub, "PUBLIC KEY"),
                encoding="utf-8",
            )

        platforms: dict[str, dict[str, str]] = {}
        for target, kind, filename in PLATFORM_PATTERNS:
            artifact = args.release_dir / filename
            if not artifact.is_file():
                continue
            digest = sha256_file(artifact)
            msg = canonical_signing_message(version, target, kind, digest)
            sig = sign_message_openssl(openssl_bin, priv_pem_path, msg, tmp_dir)
            if verify_pub_pem is not None:
                verify_message_openssl(openssl_bin, verify_pub_pem, msg, sig, tmp_dir)
            platforms[target] = {
                "url": f"https://github.com/{args.repo}/releases/download/v{version}/{filename}",
                "sha256": digest,
                "signature": base64.b64encode(sig).decode("ascii"),
                "kind": kind,
            }

        if required_targets:
            missing = [t for t in required_targets if t not in platforms]
            if missing:
                raise SystemExit(
                    f"Missing required release archive(s) in {args.release_dir}: {', '.join(missing)}"
                )

        if not platforms:
            raise SystemExit(f"No signable ModelCat release archives found in {args.release_dir}")

        manifest = {
            "version": version,
            "notes": notes,
            "pub_date": pub_date,
            "platforms": platforms,
        }
        out_path = args.release_dir / "latest.json"
        out_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

        # Re-read and self-verify every entry in the written latest.json when --verify-pubkey is set.
        if verify_pub_pem is not None:
            reloaded = json.loads(out_path.read_text(encoding="utf-8"))
            for target, entry in reloaded["platforms"].items():
                msg = canonical_signing_message(reloaded["version"], target, entry["kind"], entry["sha256"])
                sig = base64.b64decode(entry["signature"], validate=True)
                verify_message_openssl(openssl_bin, verify_pub_pem, msg, sig, tmp_dir)

        print(
            f"Signed {out_path} for v{version} ({len(platforms)} platforms, pubkey={derived_pub_b64}, openssl={openssl_bin})"
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
