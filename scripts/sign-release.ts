#!/usr/bin/env node
/**
 * Generate and Ed25519-sign ModelCat's unified auto-update manifest (latest.json).
 *
 * Uses Node's built-in `node:crypto` Ed25519 signing/verification (zero external deps,
 * works identically on macOS and Linux without needing OpenSSL CLI).
 * Reads the 32-byte raw Ed25519 private seed (base64) from env `MODELCAT_UPDATE_SIGNING_KEY`.
 */
import {
  createPrivateKey,
  createPublicKey,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject,
} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  decodeStrictBase64,
  isDirectory,
  isMainModule,
  isRegularFile,
  sha256FileSync,
} from './lib/fs-utils.ts';

export const PKCS8_ED25519_PREFIX = Buffer.from(
  '302e020100300506032b657004220420',
  'hex',
);
export const SPKI_ED25519_PREFIX = Buffer.from(
  '302a300506032b6570032100',
  'hex',
);

export const VERSION_REGEX =
  /^\d+\.\d+\.\d+(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?$/;

export interface PlatformPattern {
  readonly target: string;
  readonly kind: 'macos-app' | 'unix-binary';
  readonly filename: string;
}

export const PLATFORM_PATTERNS: readonly PlatformPattern[] = [
  {
    target: 'aarch64-apple-darwin',
    kind: 'macos-app',
    filename: 'modelcat-aarch64-apple-darwin-app.tar.gz',
  },
  {
    target: 'x86_64-apple-darwin',
    kind: 'macos-app',
    filename: 'modelcat-x86_64-apple-darwin-app.tar.gz',
  },
  {
    target: 'x86_64-unknown-linux-gnu',
    kind: 'unix-binary',
    filename: 'modelcat-x86_64-unknown-linux-gnu.tar.gz',
  },
  {
    target: 'aarch64-unknown-linux-gnu',
    kind: 'unix-binary',
    filename: 'modelcat-aarch64-unknown-linux-gnu.tar.gz',
  },
];

const KNOWN_TARGETS = new Set(PLATFORM_PATTERNS.map((p) => p.target));

export interface PlatformManifestAsset {
  readonly url: string;
  readonly sha256: string;
  readonly signature: string;
  readonly kind: string;
}

export interface UpdateManifest {
  readonly version: string;
  readonly notes: string;
  readonly pub_date: string;
  readonly platforms: Record<string, PlatformManifestAsset>;
}

export interface SignReleaseOptions {
  readonly releaseDir: string;
  readonly version: string;
  readonly repo?: string;
  readonly notesFile?: string;
  readonly pubDate?: string;
  readonly verifyPubkey?: string;
  readonly requireTargets?: readonly string[];
  readonly signingKeyB64?: string;
}

export interface SignReleaseResult {
  readonly outPath: string;
  readonly manifest: UpdateManifest;
  readonly derivedPubkeyB64: string;
}

export function canonicalSigningMessage(
  version: string,
  target: string,
  kind: string,
  sha256Hex: string,
): Buffer {
  const cleanVersion = version.trim().replace(/^[vV]+/, '');
  return Buffer.from(
    `modelcat-update-v1\n${cleanVersion}\n${target.trim()}\n${kind.trim()}\n${sha256Hex.trim().toLowerCase()}\n`,
    'utf8',
  );
}

export function extractConciseNotes(
  notesFile: string | undefined,
  version: string,
): string {
  if (!notesFile || !isRegularFile(notesFile)) {
    return `ModelCat v${version}`;
  }
  let raw = fs.readFileSync(notesFile, 'utf8').trim();
  raw = raw.split(/\n## Build\b/)[0].trim();
  let lines = raw.split(/\r?\n/).map((line) => line.replace(/[ \t\r]+$/, ''));
  if (lines.length > 0 && lines[0].trimStart().startsWith('# ModelCat')) {
    lines = lines.slice(1);
  }
  let cleaned = lines.join('\n').trim();
  if (!cleaned) {
    return `ModelCat v${version}`;
  }
  if (cleaned.length > 1200) {
    cleaned = `${cleaned.slice(0, 1197).trimEnd()}...`;
  }
  return cleaned;
}

export function deriveEd25519Keypair(seed: Buffer): {
  readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;
  readonly rawPublicKey: Buffer;
} {
  if (seed.length !== 32) {
    throw new Error(
      `MODELCAT_UPDATE_SIGNING_KEY must decode to 32 bytes (got ${seed.length})`,
    );
  }
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  });
  const publicKey = createPublicKey(privateKey);
  const spkiDer = publicKey.export({ format: 'der', type: 'spki' });
  if (
    !Buffer.isBuffer(spkiDer) ||
    spkiDer.length !== 44 ||
    !spkiDer.subarray(0, SPKI_ED25519_PREFIX.length).equals(SPKI_ED25519_PREFIX)
  ) {
    throw new Error('Unexpected SPKI DER format from node:crypto');
  }
  const rawPublicKey = Buffer.from(spkiDer.subarray(SPKI_ED25519_PREFIX.length));
  return { privateKey, publicKey, rawPublicKey };
}

export function createEd25519PublicKeyFromRaw(rawPublicKey: Buffer): KeyObject {
  if (rawPublicKey.length !== 32) {
    throw new Error('--verify-pubkey must decode to 32 bytes');
  }
  return createPublicKey({
    key: Buffer.concat([SPKI_ED25519_PREFIX, rawPublicKey]),
    format: 'der',
    type: 'spki',
  });
}

export function signRelease(options: SignReleaseOptions): SignReleaseResult {
  const version = options.version.trim().replace(/^[vV]/, '');
  if (!VERSION_REGEX.test(version)) {
    throw new Error(`Invalid release version: ${JSON.stringify(options.version)}`);
  }

  const requiredTargets = (options.requireTargets ?? [])
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  const unknown = requiredTargets.filter((t) => !KNOWN_TARGETS.has(t));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown target(s) in --require-targets: ${unknown.join(', ')}`,
    );
  }

  const seedB64 = (
    options.signingKeyB64 ??
    process.env.MODELCAT_UPDATE_SIGNING_KEY ??
    ''
  ).trim();
  if (!seedB64) {
    throw new Error(
      'MODELCAT_UPDATE_SIGNING_KEY environment variable is required',
    );
  }
  const seed = decodeStrictBase64(seedB64, 'MODELCAT_UPDATE_SIGNING_KEY');
  const { privateKey, rawPublicKey } = deriveEd25519Keypair(seed);
  const derivedPubkeyB64 = rawPublicKey.toString('base64');

  if (!isDirectory(options.releaseDir)) {
    throw new Error(`Release directory does not exist: ${options.releaseDir}`);
  }

  let verifyPubKey: KeyObject | undefined;
  if (options.verifyPubkey) {
    const expectedPubB64 = options.verifyPubkey.trim();
    const expectedPub = decodeStrictBase64(expectedPubB64, '--verify-pubkey');
    if (expectedPub.length !== 32) {
      throw new Error('--verify-pubkey must decode to 32 bytes');
    }
    if (!rawPublicKey.equals(expectedPub)) {
      throw new Error(
        `Signing key public key mismatch! derived=${derivedPubkeyB64} expected=${expectedPubB64}`,
      );
    }
    verifyPubKey = createEd25519PublicKeyFromRaw(expectedPub);
  }

  const repo = options.repo ?? 'OpenDotAI/modelcat';
  const pubDate =
    options.pubDate ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const notes = extractConciseNotes(options.notesFile, version);

  const platforms: Record<string, PlatformManifestAsset> = {};
  for (const { target, kind, filename } of PLATFORM_PATTERNS) {
    const artifact = path.join(options.releaseDir, filename);
    if (!isRegularFile(artifact)) {
      continue;
    }
    const digest = sha256FileSync(artifact);
    const msg = canonicalSigningMessage(version, target, kind, digest);
    const sig = cryptoSign(null, msg, privateKey);
    if (sig.length !== 64) {
      throw new Error(
        `Expected 64-byte Ed25519 signature, got ${sig.length} bytes`,
      );
    }
    if (verifyPubKey !== undefined && !cryptoVerify(null, msg, verifyPubKey, sig)) {
      throw new Error(`Self-verification failed for target ${target}`);
    }
    platforms[target] = {
      url: `https://github.com/${repo}/releases/download/v${version}/${filename}`,
      sha256: digest,
      signature: sig.toString('base64'),
      kind,
    };
  }

  if (requiredTargets.length > 0) {
    const missing = requiredTargets.filter((t) => !(t in platforms));
    if (missing.length > 0) {
      throw new Error(
        `Missing required release archive(s) in ${options.releaseDir}: ${missing.join(', ')}`,
      );
    }
  }

  if (Object.keys(platforms).length === 0) {
    throw new Error(
      `No signable ModelCat release archives found in ${options.releaseDir}`,
    );
  }

  const manifest: UpdateManifest = {
    version,
    notes,
    pub_date: pubDate,
    platforms,
  };

  const outPath = path.join(options.releaseDir, 'latest.json');
  fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  // Re-read and self-verify every entry in the written latest.json when --verify-pubkey is set.
  if (verifyPubKey !== undefined) {
    const reloaded = JSON.parse(
      fs.readFileSync(outPath, 'utf8'),
    ) as UpdateManifest;
    for (const [target, entry] of Object.entries(reloaded.platforms)) {
      const msg = canonicalSigningMessage(
        reloaded.version,
        target,
        entry.kind,
        entry.sha256,
      );
      const sig = decodeStrictBase64(entry.signature, `signature(${target})`);
      if (!cryptoVerify(null, msg, verifyPubKey, sig)) {
        throw new Error(
          `Reloaded latest.json signature verification failed for ${target}`,
        );
      }
    }
  }

  return { outPath, manifest, derivedPubkeyB64 };
}

function main(): void {
  const { values } = parseArgs({
    options: {
      'release-dir': { type: 'string' },
      version: { type: 'string' },
      repo: { type: 'string', default: 'OpenDotAI/modelcat' },
      'notes-file': { type: 'string' },
      'pub-date': { type: 'string' },
      'verify-pubkey': { type: 'string' },
      'require-targets': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    process.stdout.write(
      'Usage: node scripts/sign-release.ts --release-dir <dir> --version <ver> [--repo <owner/repo>] [--notes-file <path>] [--pub-date <iso>] [--verify-pubkey <b64>] [--require-targets <csv>]\n',
    );
    return;
  }

  if (!values['release-dir']) {
    throw new Error('--release-dir is required');
  }
  if (!values.version) {
    throw new Error('--version is required');
  }

  const requireTargets = values['require-targets']
    ? values['require-targets'].split(',')
    : undefined;

  const result = signRelease({
    releaseDir: values['release-dir'],
    version: values.version,
    repo: values.repo,
    notesFile: values['notes-file'],
    pubDate: values['pub-date'],
    verifyPubkey: values['verify-pubkey'],
    requireTargets,
  });

  process.stdout.write(
    `Signed ${result.outPath} for v${result.manifest.version} (${Object.keys(result.manifest.platforms).length} platforms, pubkey=${result.derivedPubkeyB64}, engine=node:crypto)\n`,
  );
}

if (isMainModule(import.meta.url)) {
  try {
    main();
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${message}\n`);
    process.exit(1);
  }
}
