import fs from 'node:fs';
import path from 'node:path';
import posixPath from 'node:path/posix';
import { createGunzip, createGzip } from 'node:zlib';

const BLOCK_SIZE = 512;

export type TarEntryType =
  | 'file'
  | 'directory'
  | 'symlink'
  | 'link'
  | 'device'
  | 'other';

export interface TarReadEntry {
  readonly name: string;
  readonly type: TarEntryType;
  readonly mode: number;
  readonly size: number;
  readonly mtime: number;
  readonly linkname: string;
  readonly data: Buffer;
}

export interface TarWriteEntry {
  readonly name: string;
  readonly type: 'file' | 'directory' | 'symlink';
  readonly mode: number;
  readonly mtime: number;
  readonly size?: number;
  readonly sourcePath?: string;
  readonly data?: Buffer;
  readonly linkname?: string;
}

export function validateSafeTarPath(rawName: string): string {
  if (!rawName || rawName.includes('\0')) {
    throw new Error(`Unsafe archive member path: ${JSON.stringify(rawName)}`);
  }
  const normalized = posixPath.normalize(rawName);
  const parts = normalized.split('/').filter((segment) => segment.length > 0);
  if (
    rawName.startsWith('/') ||
    rawName.startsWith('\\') ||
    /^[A-Za-z]:/.test(rawName) ||
    parts.length === 0 ||
    parts.includes('..')
  ) {
    throw new Error(`Unsafe archive member path: ${JSON.stringify(rawName)}`);
  }
  return normalized;
}

export function validateSafeTarLink(
  entryName: string,
  linkname: string,
  isSymlink: boolean,
): void {
  if (!linkname || linkname.includes('\0')) {
    throw new Error(`Unsafe archive link: ${JSON.stringify(linkname)}`);
  }
  const baseDir = isSymlink ? posixPath.dirname(entryName) : '';
  const combined = isSymlink ? posixPath.join(baseDir, linkname) : linkname;
  const resolved = posixPath.normalize(combined);
  const parts = resolved.split('/').filter((segment) => segment.length > 0);
  if (
    linkname.startsWith('/') ||
    resolved.startsWith('/') ||
    /^[A-Za-z]:/.test(linkname) ||
    parts.includes('..')
  ) {
    throw new Error(`Unsafe archive link: ${entryName} -> ${linkname}`);
  }
}

function isZeroBlock(block: Buffer): boolean {
  for (let i = 0; i < block.length; i += 1) {
    if (block[i] !== 0) {
      return false;
    }
  }
  return true;
}

function readCString(buf: Buffer, start: number, end: number): string {
  let stop = start;
  while (stop < end && buf[stop] !== 0) {
    stop += 1;
  }
  return buf.subarray(start, stop).toString('utf8');
}

function parseTarNumber(buf: Buffer, start: number, length: number): number {
  const slice = buf.subarray(start, start + length);
  if (slice.length > 0 && (slice[0] & 0x80) !== 0) {
    // GNU/POSIX base-256 encoding (positive integers only).
    let value = 0;
    for (let i = 1; i < slice.length; i += 1) {
      value = value * 256 + slice[i];
    }
    return value;
  }
  const raw = readCString(buf, start, start + length).trim();
  if (!raw) {
    return 0;
  }
  const parsed = Number.parseInt(raw, 8);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid tar numeric field: ${JSON.stringify(raw)}`);
  }
  return parsed;
}

function verifyHeaderChecksum(block: Buffer): void {
  const expected = parseTarNumber(block, 148, 8);
  let unsignedSum = 0;
  for (let i = 0; i < BLOCK_SIZE; i += 1) {
    unsignedSum += i >= 148 && i < 156 ? 0x20 : block[i];
  }
  if (unsignedSum !== expected) {
    throw new Error(
      `Invalid tar header checksum: expected ${expected}, computed ${unsignedSum}`,
    );
  }
}

function parsePaxRecords(data: Buffer): Map<string, string> {
  const result = new Map<string, string>();
  let offset = 0;
  while (offset < data.length) {
    const spaceIdx = data.indexOf(0x20, offset);
    if (spaceIdx === -1) {
      break;
    }
    const lenStr = data.subarray(offset, spaceIdx).toString('ascii');
    const recordLen = Number.parseInt(lenStr, 10);
    if (!Number.isFinite(recordLen) || recordLen <= 0 || offset + recordLen > data.length) {
      break;
    }
    const record = data
      .subarray(spaceIdx + 1, offset + recordLen)
      .toString('utf8')
      .replace(/\n$/, '');
    const eqIdx = record.indexOf('=');
    if (eqIdx !== -1) {
      result.set(record.slice(0, eqIdx), record.slice(eqIdx + 1));
    }
    offset += recordLen;
  }
  return result;
}

function mapTypeFlag(flag: string): TarEntryType {
  switch (flag) {
    case '0':
    case '\0':
      return 'file';
    case '1':
      return 'link';
    case '2':
      return 'symlink';
    case '3':
    case '4':
    case '6':
      return 'device';
    case '5':
      return 'directory';
    default:
      return 'other';
  }
}

export async function iterateTarGz(
  archivePath: string,
  onEntry: (entry: TarReadEntry) => Promise<void> | void,
): Promise<void> {
  const gunzip = createGunzip();
  const fileStream = fs.createReadStream(archivePath);
  const stream = fileStream.pipe(gunzip);

  // Propagate fileStream errors onto gunzip stream.
  fileStream.on('error', (err) => {
    gunzip.destroy(err);
  });

  const chunks: Buffer[] = [];
  let bufferedBytes = 0;

  const consumeBytes = (n: number): Buffer => {
    const out = Buffer.allocUnsafe(n);
    let written = 0;
    while (written < n) {
      const head = chunks[0];
      const take = Math.min(head.length, n - written);
      head.copy(out, written, 0, take);
      written += take;
      bufferedBytes -= take;
      if (take === head.length) {
        chunks.shift();
      } else {
        chunks[0] = head.subarray(take);
      }
    }
    return out;
  };

  let state: 'header' | 'data' | 'pad' = 'header';
  let currentHeader: {
    rawName: string;
    mode: number;
    size: number;
    mtime: number;
    typeFlag: string;
    linkname: string;
  } | null = null;
  let currentData: Buffer = Buffer.alloc(0);
  let padNeeded = 0;

  let globalPax = new Map<string, string>();
  let nextPax: Map<string, string> | null = null;
  let nextGnuLongName: string | null = null;
  let nextGnuLongLink: string | null = null;
  let eofReached = false;

  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    chunks.push(buf);
    bufferedBytes += buf.length;

    while (!eofReached) {
      if (state === 'header') {
        if (bufferedBytes < BLOCK_SIZE) {
          break;
        }
        const block = consumeBytes(BLOCK_SIZE);
        if (isZeroBlock(block)) {
          eofReached = true;
          break;
        }
        verifyHeaderChecksum(block);

        const namePart = readCString(block, 0, 100);
        const prefixPart = readCString(block, 345, 500);
        const rawName = prefixPart ? `${prefixPart}/${namePart}` : namePart;
        const mode = parseTarNumber(block, 100, 8);
        const size = parseTarNumber(block, 124, 12);
        const mtime = parseTarNumber(block, 136, 12);
        const typeFlag = String.fromCharCode(block[156]);
        const linkname = readCString(block, 157, 257);

        let effectiveSize = size;
        const paxSize = nextPax?.get('size') ?? globalPax.get('size');
        if (
          typeFlag !== 'x' &&
          typeFlag !== 'g' &&
          typeFlag !== 'L' &&
          typeFlag !== 'K' &&
          paxSize !== undefined
        ) {
          const parsedPaxSize = Number.parseInt(paxSize, 10);
          if (Number.isFinite(parsedPaxSize) && parsedPaxSize >= 0) {
            effectiveSize = parsedPaxSize;
          }
        }

        currentHeader = {
          rawName,
          mode,
          size: effectiveSize,
          mtime,
          typeFlag,
          linkname,
        };
        padNeeded = (BLOCK_SIZE - (effectiveSize % BLOCK_SIZE)) % BLOCK_SIZE;
        state = 'data';
      }

      if (state === 'data' && currentHeader !== null) {
        if (bufferedBytes < currentHeader.size) {
          break;
        }
        currentData =
          currentHeader.size > 0 ? consumeBytes(currentHeader.size) : Buffer.alloc(0);
        state = 'pad';
      }

      if (state === 'pad' && currentHeader !== null) {
        if (bufferedBytes < padNeeded) {
          break;
        }
        if (padNeeded > 0) {
          consumeBytes(padNeeded);
        }

        const hdr = currentHeader;
        const data = currentData;
        currentHeader = null;
        currentData = Buffer.alloc(0);
        padNeeded = 0;
        state = 'header';

        if (hdr.typeFlag === 'x') {
          nextPax = parsePaxRecords(data);
          continue;
        }
        if (hdr.typeFlag === 'g') {
          const parsed = parsePaxRecords(data);
          for (const [k, v] of parsed) {
            globalPax.set(k, v);
          }
          continue;
        }
        if (hdr.typeFlag === 'L') {
          nextGnuLongName = data.toString('utf8').replace(/\0+$/, '');
          continue;
        }
        if (hdr.typeFlag === 'K') {
          nextGnuLongLink = data.toString('utf8').replace(/\0+$/, '');
          continue;
        }

        const resolvedName =
          nextPax?.get('path') ??
          nextGnuLongName ??
          globalPax.get('path') ??
          hdr.rawName;
        const resolvedLink =
          nextPax?.get('linkpath') ??
          nextGnuLongLink ??
          globalPax.get('linkpath') ??
          hdr.linkname;

        nextPax = null;
        nextGnuLongName = null;
        nextGnuLongLink = null;

        await onEntry({
          name: resolvedName,
          type: mapTypeFlag(hdr.typeFlag),
          mode: hdr.mode,
          size: hdr.size,
          mtime: hdr.mtime,
          linkname: resolvedLink,
          data,
        });
      }
    }
  }
}

function writeOctal(
  buf: Buffer,
  offset: number,
  length: number,
  value: number,
): void {
  const digits = Math.max(0, Math.floor(value)).toString(8);
  const maxDigits = length - 1;
  const padded = digits.length > maxDigits ? digits.slice(-maxDigits) : digits.padStart(maxDigits, '0');
  buf.write(padded, offset, maxDigits, 'ascii');
  buf[offset + maxDigits] = 0;
}

function encodePaxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`;
  const bodyBytes = Buffer.byteLength(body, 'utf8');
  let len = bodyBytes + String(bodyBytes).length;
  while (Buffer.byteLength(`${len}${body}`, 'utf8') !== len) {
    len = Buffer.byteLength(`${len}${body}`, 'utf8');
  }
  return Buffer.from(`${len}${body}`, 'utf8');
}

function splitUstarName(name: string): { prefix: string; base: string } | null {
  if (Buffer.byteLength(name, 'utf8') <= 100) {
    return { prefix: '', base: name };
  }
  const slashIdx = name.lastIndexOf('/');
  if (slashIdx <= 0) {
    return null;
  }
  let splitAt = slashIdx;
  while (splitAt > 0) {
    const prefix = name.slice(0, splitAt);
    const base = name.slice(splitAt + 1);
    if (
      Buffer.byteLength(prefix, 'utf8') <= 155 &&
      Buffer.byteLength(base, 'utf8') <= 100
    ) {
      return { prefix, base };
    }
    splitAt = name.lastIndexOf('/', splitAt - 1);
  }
  return null;
}

function isAscii(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0x7f) {
      return false;
    }
  }
  return true;
}

function buildUstarHeader(params: {
  name: string;
  mode: number;
  size: number;
  mtime: number;
  typeFlag: string;
  linkname: string;
}): Buffer {
  const block = Buffer.alloc(BLOCK_SIZE, 0);
  const split = splitUstarName(params.name);
  const baseName = split ? split.base : params.name.slice(-100);
  const prefix = split ? split.prefix : '';

  block.write(baseName, 0, 100, 'utf8');
  writeOctal(block, 100, 8, params.mode & 0o7777);
  writeOctal(block, 108, 8, 0);
  writeOctal(block, 116, 8, 0);
  writeOctal(block, 124, 12, params.size);
  writeOctal(block, 136, 12, Math.floor(params.mtime));
  block.fill(0x20, 148, 156);
  block[156] = params.typeFlag.charCodeAt(0);
  if (params.linkname) {
    block.write(params.linkname.slice(0, 100), 157, 100, 'utf8');
  }
  block.write('ustar\0', 257, 6, 'ascii');
  block.write('00', 263, 2, 'ascii');
  if (prefix) {
    block.write(prefix, 345, 155, 'utf8');
  }

  let sum = 0;
  for (let i = 0; i < BLOCK_SIZE; i += 1) {
    sum += block[i];
  }
  const chkStr = sum.toString(8).padStart(6, '0');
  block.write(chkStr, 148, 6, 'ascii');
  block[154] = 0;
  block[155] = 0x20;
  return block;
}

function writeBufferChunk(stream: NodeJS.WritableStream, data: Buffer): Promise<void> {
  if (stream.write(data)) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onDrain = (): void => {
      stream.off('error', onError);
      resolve();
    };
    const onError = (err: Error): void => {
      stream.off('drain', onDrain);
      reject(err);
    };
    stream.once('drain', onDrain);
    stream.once('error', onError);
  });
}

async function writeFileToTarStream(
  stream: NodeJS.WritableStream,
  filePath: string,
  expectedSize: number,
): Promise<void> {
  let written = 0;
  const reader = fs.createReadStream(filePath);
  for await (const chunk of reader) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    written += buf.length;
    await writeBufferChunk(stream, buf);
  }
  if (written !== expectedSize) {
    throw new Error(
      `File size changed while archiving ${filePath}: expected ${expectedSize}, wrote ${written}`,
    );
  }
}

export async function createTarGz(
  outputPath: string,
  entries: ReadonlyArray<TarWriteEntry>,
  options?: { pax?: boolean },
): Promise<void> {
  const forcePax = options?.pax ?? false;
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const gzip = createGzip({ level: 6 });
  const out = fs.createWriteStream(outputPath);

  const done = new Promise<void>((resolve, reject) => {
    out.on('finish', resolve);
    out.on('error', reject);
    gzip.on('error', reject);
  });
  gzip.pipe(out);

  try {
    for (const entry of entries) {
      const normalizedName = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
      const tarName =
        entry.type === 'directory' && !normalizedName.endsWith('/')
          ? `${normalizedName}/`
          : normalizedName;
      const linkname = entry.linkname ?? '';
      const size =
        entry.type === 'file'
          ? (entry.data?.length ?? entry.size ?? 0)
          : 0;

      const needsPax =
        forcePax ||
        splitUstarName(tarName) === null ||
        !isAscii(tarName) ||
        Buffer.byteLength(linkname, 'utf8') > 100 ||
        !isAscii(linkname) ||
        size > 0o77777777777;

      if (needsPax) {
        const paxParts: Buffer[] = [];
        if (forcePax || splitUstarName(tarName) === null || !isAscii(tarName)) {
          paxParts.push(encodePaxRecord('path', tarName));
        }
        if (linkname && (forcePax || Buffer.byteLength(linkname, 'utf8') > 100 || !isAscii(linkname))) {
          paxParts.push(encodePaxRecord('linkpath', linkname));
        }
        if (size > 0o77777777777) {
          paxParts.push(encodePaxRecord('size', String(size)));
        }
        if (paxParts.length > 0) {
          const paxPayload = Buffer.concat(paxParts);
          const paxHeader = buildUstarHeader({
            name: `PaxHeaders.0/${posixPath.basename(tarName.replace(/\/$/, '')).slice(0, 80)}`,
            mode: 0o644,
            size: paxPayload.length,
            mtime: entry.mtime,
            typeFlag: 'x',
            linkname: '',
          });
          await writeBufferChunk(gzip, paxHeader);
          await writeBufferChunk(gzip, paxPayload);
          const paxPad = (BLOCK_SIZE - (paxPayload.length % BLOCK_SIZE)) % BLOCK_SIZE;
          if (paxPad > 0) {
            await writeBufferChunk(gzip, Buffer.alloc(paxPad, 0));
          }
        }
      }

      const typeFlag =
        entry.type === 'directory'
          ? '5'
          : entry.type === 'symlink'
            ? '2'
            : '0';

      const header = buildUstarHeader({
        name: tarName,
        mode: entry.mode,
        size,
        mtime: entry.mtime,
        typeFlag,
        linkname,
      });
      await writeBufferChunk(gzip, header);

      if (entry.type === 'file' && size > 0) {
        if (entry.data !== undefined) {
          await writeBufferChunk(gzip, entry.data);
        } else if (entry.sourcePath !== undefined) {
          await writeFileToTarStream(gzip, entry.sourcePath, size);
        }
        const pad = (BLOCK_SIZE - (size % BLOCK_SIZE)) % BLOCK_SIZE;
        if (pad > 0) {
          await writeBufferChunk(gzip, Buffer.alloc(pad, 0));
        }
      }
    }

    // Two 512-byte zero blocks terminate a POSIX tar archive.
    await writeBufferChunk(gzip, Buffer.alloc(BLOCK_SIZE * 2, 0));
    gzip.end();
    await done;
  } catch (err) {
    gzip.destroy();
    out.destroy();
    throw err;
  }
}

export function collectTarEntries(
  sourcePath: string,
  arcname: string,
): TarWriteEntry[] {
  const entries: TarWriteEntry[] = [];
  const walk = (currentSrc: string, currentArc: string): void => {
    const stat = fs.lstatSync(currentSrc);
    const mtime = Math.floor(stat.mtimeMs / 1000);
    if (stat.isSymbolicLink()) {
      entries.push({
        name: currentArc,
        type: 'symlink',
        mode: 0o777,
        mtime,
        linkname: fs.readlinkSync(currentSrc),
      });
      return;
    }
    if (stat.isDirectory()) {
      entries.push({
        name: currentArc,
        type: 'directory',
        mode: stat.mode & 0o777,
        mtime,
      });
      const children = fs.readdirSync(currentSrc).sort();
      for (const child of children) {
        walk(path.join(currentSrc, child), `${currentArc}/${child}`);
      }
      return;
    }
    if (stat.isFile()) {
      entries.push({
        name: currentArc,
        type: 'file',
        mode: stat.mode & 0o777,
        mtime,
        size: stat.size,
        sourcePath: currentSrc,
      });
    }
  };

  walk(sourcePath, arcname);
  return entries;
}
