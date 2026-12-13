#!/usr/bin/env node
/**
 * Download, SHA-256 verify, and extract the pinned official sing-box binary.
 */
import fs from 'node:fs';
import path from 'node:path';
import posixPath from 'node:path/posix';
import { parseArgs } from 'node:util';
import {
  atomicWriteFileSync,
  downloadToFile,
  isMainModule,
  isRegularFile,
  makeTempPath,
  sha256File,
} from './lib/fs-utils.ts';
import { iterateTarGz, validateSafeTarPath } from './lib/tar.ts';

export const SINGBOX_VERSION = '1.13.21';
const SINGBOX_RELEASE_BASE = `https://github.com/SagerNet/sing-box/releases/download/v${SINGBOX_VERSION}`;

export interface SingboxTargetSpec {
  readonly asset: string;
  readonly url: string;
  readonly sha256: string;
}

export const TARGETS: Readonly<Record<string, SingboxTargetSpec>> = {
  'aarch64-apple-darwin': {
    asset: `sing-box-${SINGBOX_VERSION}-darwin-arm64.tar.gz`,
    url: `${SINGBOX_RELEASE_BASE}/sing-box-${SINGBOX_VERSION}-darwin-arm64.tar.gz`,
    sha256: '62bca85bf08b9145288729cf010c98ea9877b8086f7369cde9e127012d509424',
  },
  'x86_64-apple-darwin': {
    asset: `sing-box-${SINGBOX_VERSION}-darwin-amd64.tar.gz`,
    url: `${SINGBOX_RELEASE_BASE}/sing-box-${SINGBOX_VERSION}-darwin-amd64.tar.gz`,
    sha256: '61093d79211a6ae7b707d30f07be35b1167ca8366bf0dbc06ee5fb35c90dc9e8',
  },
  'x86_64-unknown-linux-gnu': {
    asset: `sing-box-${SINGBOX_VERSION}-linux-amd64.tar.gz`,
    url: `${SINGBOX_RELEASE_BASE}/sing-box-${SINGBOX_VERSION}-linux-amd64.tar.gz`,
    sha256: '24f9ef8e7234e13e71e74c3598a4164c5fe07b7b67ccc6e96cf68b54789f72cd',
  },
  'aarch64-unknown-linux-gnu': {
    asset: `sing-box-${SINGBOX_VERSION}-linux-arm64.tar.gz`,
    url: `${SINGBOX_RELEASE_BASE}/sing-box-${SINGBOX_VERSION}-linux-arm64.tar.gz`,
    sha256: '3e30b876c9a93c19e503e2a2d6249cf05e6a26766553d4b61e1daf48223f304f',
  },
};

export interface PrepareSingboxResult {
  readonly version: string;
  readonly target: string;
  readonly asset: string;
  readonly sha256: string;
  readonly binary: string;
  readonly binary_sha256: string;
  readonly license: string | null;
}

export async function downloadVerified(
  url: string,
  expectedSha256: string,
  destination: string,
): Promise<string> {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  if (isRegularFile(destination)) {
    const actual = await sha256File(destination);
    if (actual === expectedSha256) {
      return destination;
    }
    throw new Error(
      `Cached archive checksum mismatch for ${destination}: expected ${expectedSha256}, got ${actual}`,
    );
  }

  const partial = makeTempPath(path.dirname(destination), '.singbox-', '.partial');
  try {
    await downloadToFile(url, partial, {
      timeoutMs: 120_000,
      userAgent: 'ModelCat-Build/0.2',
    });
    const actual = await sha256File(partial);
    if (actual !== expectedSha256) {
      throw new Error(
        `Downloaded archive checksum mismatch for ${url}: expected ${expectedSha256}, got ${actual}`,
      );
    }
    fs.renameSync(partial, destination);
    return destination;
  } catch (err) {
    try {
      fs.unlinkSync(partial);
    } catch {
      // Ignore cleanup errors.
    }
    throw err;
  }
}

export async function prepareSingbox(
  target: string,
  outputDir: string,
  cacheDir?: string,
): Promise<PrepareSingboxResult> {
  const spec = TARGETS[target];
  if (!spec) {
    const supported = Object.keys(TARGETS).sort().join(', ');
    throw new Error(`Unsupported target ${JSON.stringify(target)}; expected one of: ${supported}`);
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(outputDir, 'singbox-dl-'));
  const binaryDest = path.join(outputDir, 'sing-box');
  const licenseDest = path.join(outputDir, 'sing-box-LICENSE.txt');

  let extractedBinary = false;
  let extractedLicense = false;

  try {
    const archivePath =
      cacheDir !== undefined
        ? path.join(cacheDir, spec.asset)
        : path.join(tmpDir, spec.asset);
    await downloadVerified(spec.url, spec.sha256, archivePath);

    await iterateTarGz(archivePath, (member) => {
      validateSafeTarPath(member.name);
      if (member.type !== 'file') {
        return;
      }
      const base = posixPath.basename(member.name);
      if (base === 'sing-box' && !extractedBinary) {
        atomicWriteFileSync(binaryDest, member.data, 0o755);
        extractedBinary = true;
      } else if (base === 'LICENSE' && !extractedLicense) {
        atomicWriteFileSync(licenseDest, member.data, 0o644);
        extractedLicense = true;
      }
    });

    if (!extractedBinary || !isRegularFile(binaryDest)) {
      throw new Error(`Archive ${spec.asset} did not contain a sing-box executable`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return {
    version: SINGBOX_VERSION,
    target,
    asset: spec.asset,
    sha256: spec.sha256,
    binary: binaryDest,
    binary_sha256: await sha256File(binaryDest),
    license: extractedLicense ? licenseDest : null,
  };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      target: { type: 'string' },
      output: { type: 'string' },
      'cache-dir': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    process.stdout.write(
      'Usage: node scripts/prepare-singbox.ts --target <triple> --output <dir> [--cache-dir <dir>]\n',
    );
    return;
  }

  if (!values.target) {
    throw new Error('--target is required');
  }
  if (!values.output) {
    throw new Error('--output is required');
  }

  const result = await prepareSingbox(
    values.target,
    values.output,
    values['cache-dir'],
  );
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (isMainModule(import.meta.url)) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${message}\n`);
    process.exit(1);
  });
}
