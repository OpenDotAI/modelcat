import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { installBinary } from '../install-binary.ts';
import { createOAuthPreviewProxyServer } from '../oauth-preview-proxy.ts';
import { packageModelcat } from '../package-modelcat.ts';
import { prepareSingbox } from '../prepare-singbox.ts';
import {
  generateReleaseNotes,
  generateSha256Sums,
  resolveReleaseVersion,
} from '../release-meta.ts';
import { iterateTarGz } from '../lib/tar.ts';

function proxyRequest(
  port: number,
  method: string,
  targetUrl: string,
  headers?: Record<string, string>,
  body?: string,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: targetUrl,
        headers: {
          ...headers,
          ...(body !== undefined
            ? { 'Content-Length': String(Buffer.byteLength(body, 'utf8')) }
            : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

describe('scripts end-to-end contracts', () => {
  it('installBinary atomically replaces with 0755 permissions and fresh inode', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'modelcat-install-test-'));
    try {
      const src1 = path.join(tmp, 'v1');
      const src2 = path.join(tmp, 'v2');
      const dst = path.join(tmp, 'bin', 'modelcat');
      fs.writeFileSync(src1, 'binary-v1');
      fs.writeFileSync(src2, 'binary-v2');

      installBinary(src1, dst);
      const stat1 = fs.statSync(dst);
      assert.equal(stat1.mode & 0o777, 0o755);
      assert.equal(fs.readFileSync(dst, 'utf8'), 'binary-v1');

      installBinary(src2, dst);
      const stat2 = fs.statSync(dst);
      assert.equal(stat2.mode & 0o777, 0o755);
      assert.equal(fs.readFileSync(dst, 'utf8'), 'binary-v2');
      assert.notEqual(stat1.ino, stat2.ino);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('packageModelcat packages Linux tar.gz with sing-box and metadata JSON', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'modelcat-pkg-linux-'));
    try {
      const dummyBin = path.join(tmp, 'modelcat');
      const dummySb = path.join(tmp, 'sing-box');
      const dummyLic = path.join(tmp, 'sing-box-LICENSE.txt');
      const outDir = path.join(tmp, 'out');
      fs.writeFileSync(dummyBin, '#!/bin/sh\nexit 0\n');
      fs.writeFileSync(dummySb, '#!/bin/sh\nexit 0\n');
      fs.writeFileSync(dummyLic, 'GPL-3.0-or-later\n');

      const meta = await packageModelcat({
        binary: dummyBin,
        target: 'x86_64-unknown-linux-gnu',
        version: 'v0.2.3-test.1',
        output: outDir,
        singbox: dummySb,
        singboxLicense: dummyLic,
      });

      assert.equal(meta.version, '0.2.3-test.1');
      assert.equal(meta.signing, 'not-applicable');
      assert.equal(meta.singbox_bundled, true);
      assert.equal(meta.files.length, 1);
      assert.equal(meta.files[0].name, 'modelcat-x86_64-unknown-linux-gnu.tar.gz');

      const modes = new Map<string, number>();
      await iterateTarGz(path.join(outDir, meta.files[0].name), (entry) => {
        modes.set(entry.name, entry.mode);
      });
      assert.ok((modes.get('modelcat') ?? 0) & 0o111);
      assert.ok((modes.get('sing-box') ?? 0) & 0o111);
      assert.ok(modes.has('licenses/sing-box-LICENSE.txt'));
      assert.ok(modes.has('licenses/ModelCat-LICENSE.txt'));
      assert.ok(modes.has('THIRD_PARTY_NOTICES.md'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('packageModelcat packages macOS desktop .app, .zip, -app.tar.gz, and .dmg on darwin', async (t) => {
    if (process.platform !== 'darwin') {
      t.skip('macOS packaging requires darwin');
      return;
    }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'modelcat-pkg-mac-'));
    try {
      // Use real Mach-O binary (/usr/bin/true) so codesign --deep --strict validates real Mach-O signatures.
      const dummyBin = path.join(tmp, 'modelcat');
      const dummySb = path.join(tmp, 'sing-box');
      const dummyLic = path.join(tmp, 'sing-box-LICENSE.txt');
      const outDir = path.join(tmp, 'out');
      fs.copyFileSync('/usr/bin/true', dummyBin);
      fs.copyFileSync('/usr/bin/true', dummySb);
      fs.writeFileSync(dummyLic, 'GPL-3.0-or-later\n');

      const meta = await packageModelcat({
        binary: dummyBin,
        target: 'aarch64-apple-darwin',
        version: '0.2.4-test.1',
        output: outDir,
        desktop: true,
        singbox: dummySb,
        singboxLicense: dummyLic,
      });

      assert.equal(meta.signing, 'ad-hoc; not notarized');
      assert.equal(meta.singbox_bundled, true);
      const names = meta.files.map((f) => f.name);
      assert.deepEqual(names, [
        'modelcat-aarch64-apple-darwin.zip',
        'modelcat-aarch64-apple-darwin-app.tar.gz',
        'modelcat-aarch64-apple-darwin.dmg',
      ]);

      // Extract -app.tar.gz and verify Info.plist with plutil -lint and codesign
      const extractDir = path.join(tmp, 'extracted');
      fs.mkdirSync(extractDir);
      execFileSync(
        'tar',
        ['-xzf', path.join(outDir, 'modelcat-aarch64-apple-darwin-app.tar.gz'), '-C', extractDir],
        { stdio: 'pipe' },
      );
      const plistPath = path.join(extractDir, 'ModelCat.app/Contents/Info.plist');
      execFileSync('/usr/bin/plutil', ['-lint', plistPath], { stdio: 'pipe' });
      execFileSync('codesign', ['--verify', '--deep', '--strict', path.join(extractDir, 'ModelCat.app')], {
        stdio: 'pipe',
      });
      const sbStat = fs.statSync(
        path.join(extractDir, 'ModelCat.app/Contents/Resources/bin/sing-box'),
      );
      assert.ok((sbStat.mode & 0o111) !== 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('release-meta resolves version, enforces Cargo/Tauri parity, generates release-notes and SHA256SUMS', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'modelcat-relmeta-'));
    try {
      const cargoToml = path.join(tmp, 'Cargo.toml');
      const tauriConf = path.join(tmp, 'tauri.conf.json');
      const ghOut = path.join(tmp, 'github_output');
      fs.writeFileSync(cargoToml, '[package]\nname = "modelcat"\nversion = "0.3.1"\n');
      fs.writeFileSync(tauriConf, JSON.stringify({ productName: 'ModelCat', version: '0.3.1' }));

      // Default: exact 3-part SemVer from Cargo.toml (no -build.<runNumber> suffix)
      const v1 = resolveReleaseVersion({
        cargoTomlPath: cargoToml,
        tauriConfPath: tauriConf,
        githubOutputPath: ghOut,
      });
      assert.equal(v1, '0.3.1');
      assert.equal(fs.readFileSync(ghOut, 'utf8'), 'version=0.3.1\n');

      // Explicit workflow_dispatch override (e.g. prerelease)
      const vRc = resolveReleaseVersion({
        cargoTomlPath: cargoToml,
        tauriConfPath: tauriConf,
        requested: ' 0.4.0-rc.1 ',
      });
      assert.equal(vRc, '0.4.0-rc.1');

      // Invalid requested version rejected
      for (const bad of ['v0.4.0', '0.4', '0.4.0.1', '0.4.0+meta', 'not-a-version']) {
        assert.throws(
          () =>
            resolveReleaseVersion({
              cargoTomlPath: cargoToml,
              tauriConfPath: tauriConf,
              requested: bad,
            }),
          /Invalid version/,
        );
      }

      // Cargo.toml vs tauri.conf.json mismatch rejected
      const mismatchedTauri = path.join(tmp, 'tauri-mismatch.conf.json');
      fs.writeFileSync(mismatchedTauri, JSON.stringify({ productName: 'ModelCat', version: '0.3.0' }));
      assert.throws(
        () =>
          resolveReleaseVersion({
            cargoTomlPath: cargoToml,
            tauriConfPath: mismatchedTauri,
          }),
        /Version mismatch/,
      );

      // Missing version in tauri.conf.json rejected
      const emptyTauri = path.join(tmp, 'tauri-empty.conf.json');
      fs.writeFileSync(emptyTauri, JSON.stringify({ productName: 'ModelCat' }));
      assert.throws(
        () =>
          resolveReleaseVersion({
            cargoTomlPath: cargoToml,
            tauriConfPath: emptyTauri,
          }),
        /Could not find version/,
      );

      // Real repository Cargo.toml and tauri.conf.json stay in parity
      const repoRoot = path.resolve(import.meta.dirname, '../..');
      const repoVersion = resolveReleaseVersion({
        cargoTomlPath: path.join(repoRoot, 'apps/seller/Cargo.toml'),
        tauriConfPath: path.join(repoRoot, 'apps/seller/tauri.conf.json'),
      });
      assert.match(repoVersion, /^\d+\.\d+\.\d+$/);

      const relDir = path.join(tmp, 'release');
      fs.mkdirSync(relDir);
      fs.writeFileSync(
        path.join(relDir, 'modelcat-aarch64-apple-darwin.json'),
        JSON.stringify({ target: 'aarch64-apple-darwin', signing: 'ad-hoc; not notarized' }),
      );
      fs.writeFileSync(path.join(relDir, 'latest.json'), JSON.stringify({ version: v1 }));
      fs.writeFileSync(path.join(relDir, 'artifact.tar.gz'), 'payload');

      const changelog = path.join(tmp, 'CHANGELOG.md');
      fs.writeFileSync(changelog, '## Changes\n- Migrated scripts to TS');
      const notesOut = path.join(tmp, 'release-notes.md');
      const notes = generateReleaseNotes({
        releaseDir: relDir,
        version: v1,
        sha: 'deadbeef',
        changelogPath: changelog,
        outputPath: notesOut,
      });
      assert.ok(notes.includes('# ModelCat 0.3.1'));
      assert.ok(notes.includes('- aarch64-apple-darwin: ad-hoc; not notarized'));
      assert.ok(notes.includes('Client source commit: `deadbeef`'));

      const sums = generateSha256Sums({ releaseDir: relDir });
      assert.ok(sums.includes('  artifact.tar.gz\n'));
      assert.ok(!sums.includes('SHA256SUMS'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('prepareSingbox rejects unsupported target and corrupted cached archive', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'modelcat-sb-test-'));
    try {
      await assert.rejects(
        () => prepareSingbox('mips-unknown-none', path.join(tmp, 'out')),
        /Unsupported target/,
      );
      const cacheDir = path.join(tmp, 'cache');
      fs.mkdirSync(cacheDir);
      fs.writeFileSync(
        path.join(cacheDir, 'sing-box-1.13.21-darwin-arm64.tar.gz'),
        'corrupted-bytes',
      );
      await assert.rejects(
        () => prepareSingbox('aarch64-apple-darwin', path.join(tmp, 'out'), cacheDir),
        /checksum mismatch/,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('oauth-preview-proxy completes full PKCE OAuth + inference flow', async () => {
    const server = createOAuthPreviewProxyServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const ready = await proxyRequest(port, 'GET', 'http://claude-oauth.fixture.invalid/ready');
      assert.equal(ready.status, 200);
      assert.deepEqual(JSON.parse(ready.body), { ready: true });

      const verifier = 'modelcat-test-verifier-1234567890';
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      const callback = 'http://127.0.0.1:19701/oauth-preview/0123456789abcdef0123456789abcdef/callback';
      const qs = new URLSearchParams({
        client_id: 'modelcat-oauth-preview',
        response_type: 'code',
        code_challenge_method: 'S256',
        state: 'state-xyz',
        code_challenge: challenge,
        redirect_uri: callback,
      });

      const authPage = await proxyRequest(
        port,
        'GET',
        `http://claude-oauth.fixture.invalid/authorize?${qs.toString()}`,
      );
      assert.equal(authPage.status, 200);
      assert.ok(authPage.body.includes('确认模拟授权'));

      const approve = await proxyRequest(
        port,
        'GET',
        `http://claude-oauth.fixture.invalid/approve?${qs.toString()}`,
      );
      assert.equal(approve.status, 303);
      assert.ok(approve.headers.location?.startsWith('http://claude-redirect.fixture.invalid/complete?'));

      const complete = await proxyRequest(port, 'GET', approve.headers.location ?? '');
      assert.equal(complete.status, 303);
      const callbackUrl = new URL(complete.headers.location ?? '');
      assert.equal(callbackUrl.searchParams.get('state'), 'state-xyz');
      const code = callbackUrl.searchParams.get('code');
      assert.ok(code);

      const tokenRes = await proxyRequest(
        port,
        'POST',
        'http://claude-oauth.fixture.invalid/token',
        { 'Content-Type': 'application/json' },
        JSON.stringify({
          client_id: 'modelcat-oauth-preview',
          grant_type: 'authorization_code',
          code,
          state: 'state-xyz',
          redirect_uri: callback,
          code_verifier: verifier,
        }),
      );
      assert.equal(tokenRes.status, 200);
      const tokens = JSON.parse(tokenRes.body) as {
        access_token: string;
        refresh_token: string;
      };
      assert.ok(tokens.access_token.startsWith('preview-access-'));

      const msgRes = await proxyRequest(
        port,
        'POST',
        'http://claude-oauth.fixture.invalid/v1/messages',
        {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokens.access_token}`,
        },
        JSON.stringify({ model: 'claude-oauth-preview', stream: false }),
      );
      assert.equal(msgRes.status, 200);
      assert.ok(msgRes.body.includes('ModelCat OAuth preview OK.'));

      const sseRes = await proxyRequest(
        port,
        'POST',
        'http://claude-oauth.fixture.invalid/v1/messages',
        {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokens.access_token}`,
        },
        JSON.stringify({ model: 'claude-oauth-preview', stream: true }),
      );
      assert.equal(sseRes.status, 200);
      assert.equal(sseRes.headers['content-type'], 'text/event-stream');
      assert.ok(sseRes.body.includes('event: message_stop'));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
