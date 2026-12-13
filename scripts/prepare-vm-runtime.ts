#!/usr/bin/env node
/**
 * Prepare pinned, checksum-verified VM resources.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  downloadToFile,
  isMainModule,
  isRegularFile,
  sha256File,
} from './lib/fs-utils.ts';
import {
  iterateTarGz,
  validateSafeTarLink,
  validateSafeTarPath,
} from './lib/tar.ts';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(SCRIPT_DIR, '..');
const ROOT = path.join(PROJECT_ROOT, '.vm-tools');
const IMAGE = path.join(ROOT, 'images', 'ubuntu-arm64.img');

interface VmArtifactSpec {
  readonly name: string;
  readonly url: string;
  readonly sha256: string;
}

const ARTIFACTS: readonly VmArtifactSpec[] = [
  {
    name: 'lima',
    url: 'https://github.com/lima-vm/lima/releases/download/v2.3.0/lima-2.3.0-Darwin-arm64.tar.gz',
    sha256: 'b7af444bd8f91d3c307477e562f2cf3bd7595d62b9429185e4fa841563578cfc',
  },
  {
    name: 'guest',
    url: 'https://github.com/OpenDotAI/modelcat/releases/download/v0.2.0-build.2/modelcat-aarch64-unknown-linux-gnu.tar.gz',
    sha256: 'f2cfce70f5423e75cc4c709302f92f9470486d4055e5b83a33e8e5bedb5c65ac',
  },
];

export async function prepareImage(localSource?: string): Promise<void> {
  const config = fs.readFileSync(
    path.join(PROJECT_ROOT, 'apps/seller/vm.yaml'),
    'utf8',
  );
  const pinned =
    /^images:\n- location: (https:\/\/\S+)\n  arch: aarch64\n  digest: sha256:([0-9a-f]{64})$/m.exec(
      config,
    );
  if (!pinned) {
    throw new Error('Missing pinned ARM64 image in apps/seller/vm.yaml');
  }
  const [, url, expected] = pinned;
  if (isRegularFile(IMAGE) && (await sha256File(IMAGE)) === expected) {
    process.stdout.write('Ubuntu VM image: already verified\n');
    return;
  }

  fs.mkdirSync(path.dirname(IMAGE), { recursive: true });
  const stage = fs.mkdtempSync(path.join(path.dirname(IMAGE), '.image-'));
  try {
    const temporary = path.join(stage, path.basename(IMAGE));
    if (localSource === undefined) {
      await downloadToFile(url, temporary, { timeoutMs: 60_000 });
    } else {
      fs.copyFileSync(localSource, temporary);
    }
    if ((await sha256File(temporary)) !== expected) {
      throw new Error('Ubuntu VM image checksum mismatch');
    }
    fs.renameSync(temporary, IMAGE);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  process.stdout.write(`Ubuntu VM image: verified ${expected}\n`);
}

async function extractValidatedTarGz(
  archivePath: string,
  destinationDir: string,
): Promise<void> {
  // Pass 1: validate every member header before touching disk.
  await iterateTarGz(archivePath, (member) => {
    const normalized = validateSafeTarPath(member.name);
    if (member.type === 'device') {
      throw new Error(`Unsafe archive member: ${member.name}`);
    }
    if (member.type === 'symlink' || member.type === 'link') {
      validateSafeTarLink(normalized, member.linkname, member.type === 'symlink');
    }
  });

  // Pass 2: extract validated entries safely into destinationDir.
  const absRoot = path.resolve(destinationDir);
  const hardlinks: Array<{ readonly dest: string; readonly target: string }> = [];

  await iterateTarGz(archivePath, (member) => {
    const normalized = validateSafeTarPath(member.name);
    const outPath = path.resolve(absRoot, normalized);
    if (outPath !== absRoot && !outPath.startsWith(`${absRoot}${path.sep}`)) {
      throw new Error(`Unsafe archive destination: ${member.name}`);
    }

    if (member.type === 'directory') {
      fs.mkdirSync(outPath, { recursive: true });
      if (member.mode) {
        fs.chmodSync(outPath, member.mode & 0o777);
      }
    } else if (member.type === 'file') {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, member.data);
      fs.chmodSync(outPath, (member.mode & 0o777) || 0o644);
    } else if (member.type === 'symlink') {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      if (fs.existsSync(outPath)) {
        fs.unlinkSync(outPath);
      }
      fs.symlinkSync(member.linkname, outPath);
    } else if (member.type === 'link') {
      const targetPath = path.resolve(absRoot, validateSafeTarPath(member.linkname));
      hardlinks.push({ dest: outPath, target: targetPath });
    }
  });

  for (const link of hardlinks) {
    fs.mkdirSync(path.dirname(link.dest), { recursive: true });
    if (fs.existsSync(link.dest)) {
      fs.unlinkSync(link.dest);
    }
    fs.linkSync(link.target, link.dest);
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      image: { type: 'boolean', default: false },
      'image-from': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    process.stdout.write(
      'Usage: node scripts/prepare-vm-runtime.ts [--image] [--image-from <path>]\n',
    );
    return;
  }

  fs.mkdirSync(ROOT, { recursive: true });

  for (const artifact of ARTIFACTS) {
    const archive = path.join(ROOT, `${artifact.name}.tar.gz`);
    if (!fs.existsSync(archive)) {
      await downloadToFile(artifact.url, archive, { timeoutMs: 180_000 });
    }
    if ((await sha256File(archive)) !== artifact.sha256) {
      throw new Error(`Checksum mismatch: ${archive}`);
    }

    const destination = path.join(ROOT, artifact.name);
    const verifiedMarker = path.join(destination, '.verified-sha256');
    if (
      isRegularFile(verifiedMarker) &&
      fs.readFileSync(verifiedMarker, 'utf8') === artifact.sha256
    ) {
      process.stdout.write(`${artifact.name}: already prepared\n`);
      continue;
    }

    const stage = fs.mkdtempSync(path.join(ROOT, '.prepare-'));
    try {
      const staging = path.join(stage, artifact.name);
      fs.mkdirSync(staging, { recursive: true });
      await extractValidatedTarGz(archive, staging);
      fs.writeFileSync(
        path.join(staging, '.verified-sha256'),
        artifact.sha256,
        'utf8',
      );
      // New inodes avoid macOS code-signature cache invalidation from in-place writes.
      const previous = path.join(ROOT, `${artifact.name}.previous`);
      if (fs.existsSync(previous)) {
        throw new Error(`Previous runtime still retained: ${previous}`);
      }
      if (fs.existsSync(destination)) {
        fs.renameSync(destination, previous);
      }
      fs.renameSync(staging, destination);
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
    process.stdout.write(`${artifact.name}: verified ${artifact.sha256}\n`);
  }

  if (values.image || values['image-from'] !== undefined) {
    await prepareImage(values['image-from']);
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${message}\n`);
    process.exit(1);
  });
}
