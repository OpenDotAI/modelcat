import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { serializePlist } from '../lib/plist.ts';
import {
  collectTarEntries,
  createTarGz,
  iterateTarGz,
  validateSafeTarLink,
  validateSafeTarPath,
} from '../lib/tar.ts';

describe('plist & tar libraries', () => {
  it('serializes XML plist accepted by macOS plutil -lint', () => {
    const xml = serializePlist({
      CFBundleIdentifier: 'ai.opendot.modelcat',
      CFBundleName: 'ModelCat',
      LSUIElement: false,
      NSHighResolutionCapable: true,
      NSAppleEventsUsageDescription: 'Launch <Terminal> & "iTerm2".',
    });
    assert.match(xml, /<key>CFBundleIdentifier<\/key>/);
    assert.match(xml, /<string>Launch &lt;Terminal&gt; &amp; "iTerm2"\.<\/string>/);
    assert.match(xml, /<false\/>/);
    assert.match(xml, /<true\/>/);

    if (process.platform === 'darwin') {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'modelcat-plist-test-'));
      try {
        const plistPath = path.join(tmp, 'Info.plist');
        fs.writeFileSync(plistPath, xml, 'utf8');
        execFileSync('/usr/bin/plutil', ['-lint', plistPath], { stdio: 'pipe' });
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
  });

  it('rejects unsafe tar paths and link targets', () => {
    assert.throws(() => validateSafeTarPath('../etc/passwd'), /Unsafe/);
    assert.throws(() => validateSafeTarPath('/etc/passwd'), /Unsafe/);
    assert.throws(() => validateSafeTarPath('a/../../b'), /Unsafe/);
    assert.throws(() => validateSafeTarPath('foo\0bar'), /Unsafe/);
    assert.equal(validateSafeTarPath('dir/bin/sing-box'), 'dir/bin/sing-box');

    assert.throws(() => validateSafeTarLink('a/link', '../../outside', true), /Unsafe/);
    assert.throws(() => validateSafeTarLink('a/link', '/etc/hosts', true), /Unsafe/);
    assert.doesNotThrow(() => validateSafeTarLink('a/b/link', '../file', true));
  });

  it('creates PAX tar.gz with long paths, symlinks, and exec modes readable by system tar', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'modelcat-tar-test-'));
    try {
      const src = path.join(tmp, 'tree');
      const deepDir = path.join(
        src,
        'Contents/Resources/very-long-directory-name-segment-one/very-long-directory-name-segment-two/very-long-directory-name-segment-three',
      );
      fs.mkdirSync(deepDir, { recursive: true });
      const binFile = path.join(deepDir, 'tool');
      fs.writeFileSync(binFile, '#!/bin/sh\necho ok\n', 'utf8');
      fs.chmodSync(binFile, 0o755);
      fs.symlinkSync('tool', path.join(deepDir, 'tool-link'));

      const outTar = path.join(tmp, 'bundle.tar.gz');
      const entries = collectTarEntries(src, 'ModelCat.app');
      await createTarGz(outTar, entries, { pax: true });

      const readBack = new Map<string, { type: string; mode: number; linkname: string }>();
      await iterateTarGz(outTar, (entry) => {
        readBack.set(entry.name, {
          type: entry.type,
          mode: entry.mode,
          linkname: entry.linkname,
        });
      });

      const expectedBin =
        'ModelCat.app/Contents/Resources/very-long-directory-name-segment-one/very-long-directory-name-segment-two/very-long-directory-name-segment-three/tool';
      const expectedLink = `${expectedBin}-link`;
      assert.equal(readBack.get(expectedBin)?.type, 'file');
      assert.equal((readBack.get(expectedBin)?.mode ?? 0) & 0o777, 0o755);
      assert.equal(readBack.get(expectedLink)?.type, 'symlink');
      assert.equal(readBack.get(expectedLink)?.linkname, 'tool');

      // Cross-check with system tar CLI
      const listed = execFileSync('tar', ['-tzf', outTar], { encoding: 'utf8' });
      assert.ok(listed.includes(expectedBin));
      assert.ok(listed.includes(expectedLink));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
