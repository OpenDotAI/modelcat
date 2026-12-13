#!/usr/bin/env node
/**
 * Replace a binary atomically, without rewriting a running executable inode.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isMainModule, makeTempPath } from './lib/fs-utils.ts';

export function installBinary(source: string, destination: string): void {
  const parent = path.dirname(destination);
  fs.mkdirSync(parent, { recursive: true });
  const temporary = makeTempPath(parent, `.${path.basename(destination)}-`, '.tmp');
  let dstFd: number | undefined;
  let srcFd: number | undefined;
  try {
    srcFd = fs.openSync(source, 'r');
    dstFd = fs.openSync(temporary, 'wx', 0o755);
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const read = fs.readSync(srcFd, buffer, 0, buffer.length, null);
      if (read === 0) {
        break;
      }
      let offset = 0;
      while (offset < read) {
        offset += fs.writeSync(dstFd, buffer, offset, read - offset);
      }
    }
    fs.fsyncSync(dstFd);
    fs.closeSync(dstFd);
    dstFd = undefined;
    fs.closeSync(srcFd);
    srcFd = undefined;
    fs.chmodSync(temporary, 0o755);
    fs.renameSync(temporary, destination);
  } finally {
    if (dstFd !== undefined) {
      try {
        fs.closeSync(dstFd);
      } catch {
        // Ignore close errors.
      }
    }
    if (srcFd !== undefined) {
      try {
        fs.closeSync(srcFd);
      } catch {
        // Ignore close errors.
      }
    }
    if (fs.existsSync(temporary)) {
      try {
        fs.unlinkSync(temporary);
      } catch {
        // Ignore cleanup errors.
      }
    }
  }
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length !== 2) {
    throw new Error('Usage: node scripts/install-binary.ts <source> <destination>');
  }
  installBinary(args[0], args[1]);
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
