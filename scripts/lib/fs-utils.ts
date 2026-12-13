import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

export function isMainModule(metaUrl: string): boolean {
  const invoked = process.argv[1];
  if (!invoked) {
    return false;
  }
  try {
    return fs.realpathSync(invoked) === fs.realpathSync(fileURLToPath(metaUrl));
  } catch {
    return path.resolve(invoked) === path.resolve(fileURLToPath(metaUrl));
  }
}

export function sha256Buffer(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

export function sha256FileSync(filePath: string): string {
  const hash = createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (;;) {
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, null);
      if (bytesRead === 0) {
        break;
      }
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk: string | Buffer) => {
      hash.update(chunk);
    });
    stream.on('error', reject);
    stream.on('end', resolve);
  });
  return hash.digest('hex');
}

export function makeTempPath(dir: string, prefix: string, suffix = ''): string {
  const token = randomBytes(8).toString('hex');
  return path.join(dir, `${prefix}${token}${suffix}`);
}

export function atomicWriteFileSync(
  destination: string,
  data: Buffer | string,
  mode?: number,
): void {
  const parent = path.dirname(destination);
  fs.mkdirSync(parent, { recursive: true });
  const tmpPath = makeTempPath(parent, `.${path.basename(destination)}-`, '.tmp');
  const fd = fs.openSync(tmpPath, 'wx', mode ?? 0o644);
  try {
    const payload = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    let offset = 0;
    while (offset < payload.length) {
      offset += fs.writeSync(fd, payload, offset, payload.length - offset);
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    if (mode !== undefined) {
      fs.chmodSync(tmpPath, mode);
    }
    // Replacing with a fresh inode avoids macOS code-signature cache issues on in-place overwrites.
    fs.renameSync(tmpPath, destination);
  } catch (err) {
    try {
      fs.closeSync(fd);
    } catch {
      // Ignore if already closed.
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore if already removed.
    }
    throw err;
  }
}

export async function atomicWriteStream(
  source: Readable,
  destination: string,
  mode: number,
): Promise<void> {
  const parent = path.dirname(destination);
  fs.mkdirSync(parent, { recursive: true });
  const tmpPath = makeTempPath(parent, '.extract-', '.tmp');
  try {
    const out = fs.createWriteStream(tmpPath, { flags: 'wx', mode });
    await pipeline(source, out);
    const fd = fs.openSync(tmpPath, 'r+');
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.chmodSync(tmpPath, mode);
    fs.renameSync(tmpPath, destination);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure.
    }
    throw err;
  }
}

export async function downloadToFile(
  url: string,
  destination: string,
  options?: { timeoutMs?: number; userAgent?: string },
): Promise<void> {
  const parent = path.dirname(destination);
  fs.mkdirSync(parent, { recursive: true });
  const partial = makeTempPath(parent, '.download-', '.partial');
  try {
    const headers: Record<string, string> = {};
    if (options?.userAgent) {
      headers['User-Agent'] = options.userAgent;
    }
    const response = await fetch(url, {
      headers,
      redirect: 'follow',
      signal:
        options?.timeoutMs !== undefined
          ? AbortSignal.timeout(options.timeoutMs)
          : undefined,
    });
    if (!response.ok || response.body === null) {
      throw new Error(`HTTP ${response.status} downloading ${url}`);
    }
    const nodeStream = Readable.fromWeb(
      response.body as import('node:stream/web').ReadableStream<Uint8Array>,
    );
    const out = fs.createWriteStream(partial, { flags: 'wx' });
    await pipeline(nodeStream, out);
    fs.renameSync(partial, destination);
  } catch (err) {
    try {
      fs.unlinkSync(partial);
    } catch {
      // Ignore cleanup failure.
    }
    throw err;
  }
}

export function copyTreeSync(
  source: string,
  destination: string,
  options?: { symlinks?: boolean; ignoreNames?: ReadonlySet<string> },
): void {
  const preserveSymlinks = options?.symlinks ?? false;
  const ignoreNames = options?.ignoreNames;

  fs.mkdirSync(destination, { recursive: true });
  const entries = fs.readdirSync(source, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    if (ignoreNames?.has(entry.name)) {
      continue;
    }
    const srcPath = path.join(source, entry.name);
    const dstPath = path.join(destination, entry.name);
    const lstat = fs.lstatSync(srcPath);

    if (lstat.isSymbolicLink()) {
      if (preserveSymlinks) {
        const target = fs.readlinkSync(srcPath);
        fs.symlinkSync(target, dstPath);
      } else {
        const stat = fs.statSync(srcPath);
        if (stat.isDirectory()) {
          copyTreeSync(srcPath, dstPath, options);
        } else {
          fs.copyFileSync(srcPath, dstPath);
          fs.chmodSync(dstPath, stat.mode & 0o777);
        }
      }
    } else if (lstat.isDirectory()) {
      copyTreeSync(srcPath, dstPath, options);
    } else if (lstat.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
      fs.chmodSync(dstPath, lstat.mode & 0o777);
    }
  }
}

export function isRegularFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function isDirectory(dirPath: string): boolean {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

export function decodeStrictBase64(value: string, label: string): Buffer {
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(trimmed)
  ) {
    throw new Error(`${label} is not valid base64`);
  }
  const decoded = Buffer.from(trimmed, 'base64');
  if (decoded.toString('base64') !== trimmed) {
    throw new Error(`${label} is not valid canonical base64`);
  }
  return decoded;
}
