#!/usr/bin/env node
/**
 * Release workflow metadata helpers replacing inline Python blocks in .github/workflows/release.yml.
 *
 * Subcommands:
 *   version        Resolve & validate release version from apps/seller/Cargo.toml (with tauri.conf.json parity check)
 *   release-notes  Generate release-notes.md from CHANGELOG.md and per-target metadata JSONs
 *   sha256sums     Generate release/SHA256SUMS for all release artifacts
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isMainModule, isRegularFile, sha256FileSync } from './lib/fs-utils.ts';
import { VERSION_REGEX } from './sign-release.ts';

interface TargetMetadata {
  readonly target: string;
  readonly signing: string;
}

export function resolveReleaseVersion(options: {
  readonly cargoTomlPath?: string;
  readonly tauriConfPath?: string;
  readonly requested?: string;
  readonly githubOutputPath?: string;
}): string {
  const cargoTomlPath = options.cargoTomlPath ?? 'apps/seller/Cargo.toml';
  const tauriConfPath =
    options.tauriConfPath ??
    (options.cargoTomlPath === undefined
      ? 'apps/seller/tauri.conf.json'
      : undefined);

  const cargoToml = fs.readFileSync(cargoTomlPath, 'utf8');
  const match = /^version = "([^"]+)"/m.exec(cargoToml);
  if (!match) {
    throw new Error(`Could not find version in ${cargoTomlPath}`);
  }
  const base = match[1].trim();
  if (!VERSION_REGEX.test(base)) {
    throw new Error(`Invalid version in ${cargoTomlPath}: ${base}`);
  }

  if (tauriConfPath !== undefined) {
    const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8')) as {
      version?: unknown;
    };
    if (typeof tauriConf.version !== 'string' || !tauriConf.version.trim()) {
      throw new Error(`Could not find version in ${tauriConfPath}`);
    }
    const tauriVersion = tauriConf.version.trim();
    if (tauriVersion !== base) {
      throw new Error(
        `Version mismatch: ${cargoTomlPath} has "${base}" but ${tauriConfPath} has "${tauriVersion}"`,
      );
    }
  }

  const requested = (options.requested ?? '').trim();
  const version = requested || base;

  if (!VERSION_REGEX.test(version)) {
    throw new Error(`Invalid version: ${version}`);
  }

  if (options.githubOutputPath) {
    fs.appendFileSync(options.githubOutputPath, `version=${version}\n`, 'utf8');
  }
  return version;
}

export function generateReleaseNotes(options: {
  readonly releaseDir: string;
  readonly version: string;
  readonly sha: string;
  readonly changelogPath?: string;
  readonly outputPath?: string;
}): string {
  const changelogPath = options.changelogPath ?? 'CHANGELOG.md';
  const outputPath = options.outputPath ?? 'release-notes.md';

  const entries = fs
    .readdirSync(options.releaseDir)
    .sort()
    .map((name) => path.join(options.releaseDir, name))
    .filter((filePath) => isRegularFile(filePath));

  const metadata: TargetMetadata[] = entries
    .filter((filePath) => {
      const name = path.basename(filePath);
      return name.endsWith('.json') && name !== 'latest.json';
    })
    .map((filePath) => JSON.parse(fs.readFileSync(filePath, 'utf8')) as TargetMetadata);

  const status = metadata
    .map((item) => `- ${item.target}: ${item.signing}`)
    .join('\n');
  const changelog = fs.readFileSync(changelogPath, 'utf8');

  const content =
    `# ModelCat ${options.version}\n\n` +
    `${changelog}\n\n` +
    `## Build\n\n` +
    `Client source commit: \`${options.sha}\`\n\n` +
    `## Signing status\n\n` +
    `${status}\n\n` +
    'Downloads preserve executable permissions. Unsigned/ad-hoc macOS builds still require Gatekeeper approval. Verify downloads against SHA256SUMS.\n';

  fs.writeFileSync(outputPath, content, 'utf8');
  return content;
}

export function generateSha256Sums(options: {
  readonly releaseDir: string;
  readonly outputPath?: string;
}): string {
  const outputPath =
    options.outputPath ?? path.join(options.releaseDir, 'SHA256SUMS');

  const files = fs
    .readdirSync(options.releaseDir)
    .sort()
    .filter((name) => name !== 'SHA256SUMS')
    .map((name) => path.join(options.releaseDir, name))
    .filter((filePath) => isRegularFile(filePath));

  const content = files
    .map((filePath) => `${sha256FileSync(filePath)}  ${path.basename(filePath)}\n`)
    .join('');

  fs.writeFileSync(outputPath, content, 'utf8');
  return content;
}

function main(): void {
  const [subcommand, ...rest] = process.argv.slice(2);
  if (!subcommand || subcommand === '-h' || subcommand === '--help') {
    process.stdout.write(
      'Usage: node scripts/release-meta.ts <version|release-notes|sha256sums> [options]\n',
    );
    return;
  }

  if (subcommand === 'version') {
    const { values } = parseArgs({
      args: rest,
      options: {
        'cargo-toml': { type: 'string' },
        'tauri-conf': { type: 'string' },
        requested: { type: 'string' },
        'github-output': { type: 'string' },
      },
      strict: true,
      allowPositionals: false,
    });
    const version = resolveReleaseVersion({
      cargoTomlPath: values['cargo-toml'],
      tauriConfPath: values['tauri-conf'],
      requested: values.requested ?? process.env.REQUESTED,
      githubOutputPath: values['github-output'] ?? process.env.GITHUB_OUTPUT,
    });
    process.stdout.write(`${version}\n`);
    return;
  }

  if (subcommand === 'release-notes') {
    const { values } = parseArgs({
      args: rest,
      options: {
        'release-dir': { type: 'string', default: 'release' },
        version: { type: 'string' },
        sha: { type: 'string' },
        changelog: { type: 'string', default: 'CHANGELOG.md' },
        output: { type: 'string', default: 'release-notes.md' },
      },
      strict: true,
      allowPositionals: false,
    });
    const version = values.version ?? process.env.VERSION;
    const sha = values.sha ?? process.env.GITHUB_SHA;
    if (!version) {
      throw new Error('--version (or VERSION env) is required');
    }
    if (!sha) {
      throw new Error('--sha (or GITHUB_SHA env) is required');
    }
    generateReleaseNotes({
      releaseDir: values['release-dir'],
      version,
      sha,
      changelogPath: values.changelog,
      outputPath: values.output,
    });
    return;
  }

  if (subcommand === 'sha256sums') {
    const { values } = parseArgs({
      args: rest,
      options: {
        'release-dir': { type: 'string', default: 'release' },
        output: { type: 'string' },
      },
      strict: true,
      allowPositionals: false,
    });
    generateSha256Sums({
      releaseDir: values['release-dir'],
      outputPath: values.output,
    });
    return;
  }

  throw new Error(`Unknown subcommand: ${subcommand}`);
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
