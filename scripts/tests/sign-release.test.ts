import assert from 'node:assert/strict';
import { verify as cryptoVerify } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  canonicalSigningMessage,
  createEd25519PublicKeyFromRaw,
  deriveEd25519Keypair,
  extractConciseNotes,
  signRelease,
} from '../sign-release.ts';

describe('sign-release.ts', () => {
  it('builds canonical signing message matching updater.rs', () => {
    const msg = canonicalSigningMessage(
      ' v0.2.1-build.4 ',
      ' aarch64-apple-darwin ',
      ' macos-app ',
      'ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789',
    );
    assert.equal(
      msg.toString('utf8'),
      'modelcat-update-v1\n0.2.1-build.4\naarch64-apple-darwin\nmacos-app\nabcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789\n',
    );
  });

  it('extracts concise notes stripping leading title and Build section', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'modelcat-notes-test-'));
    try {
      const notesPath = path.join(tmp, 'notes.md');
      fs.writeFileSync(
        notesPath,
        '# ModelCat 0.2.5\n\n- Feature A\n- Feature B\n\n## Build\n\nCommit abc\n',
        'utf8',
      );
      assert.equal(
        extractConciseNotes(notesPath, '0.2.5'),
        '- Feature A\n- Feature B',
      );
      assert.equal(
        extractConciseNotes(path.join(tmp, 'missing.md'), '0.2.5'),
        'ModelCat v0.2.5',
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('signs latest.json and verifies Ed25519 signatures round-trip', () => {
    const seed = Buffer.alloc(32, 42);
    const seedB64 = seed.toString('base64');
    const { rawPublicKey } = deriveEd25519Keypair(seed);
    const pubB64 = rawPublicKey.toString('base64');

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'modelcat-sign-test-'));
    try {
      const rel = path.join(tmp, 'release');
      fs.mkdirSync(rel);
      fs.writeFileSync(
        path.join(rel, 'modelcat-aarch64-apple-darwin-app.tar.gz'),
        'fake-mac-app-payload',
      );
      fs.writeFileSync(
        path.join(rel, 'modelcat-x86_64-unknown-linux-gnu.tar.gz'),
        'fake-linux-payload',
      );

      const res = signRelease({
        releaseDir: rel,
        version: 'v0.2.9-build.7',
        pubDate: '2026-12-13T00:00:00Z',
        verifyPubkey: pubB64,
        requireTargets: ['aarch64-apple-darwin', 'x86_64-unknown-linux-gnu'],
        signingKeyB64: seedB64,
      });

      assert.equal(res.manifest.version, '0.2.9-build.7');
      assert.equal(res.derivedPubkeyB64, pubB64);
      assert.equal(Object.keys(res.manifest.platforms).length, 2);

      const pubObj = createEd25519PublicKeyFromRaw(rawPublicKey);
      for (const [target, asset] of Object.entries(res.manifest.platforms)) {
        const msg = canonicalSigningMessage(
          res.manifest.version,
          target,
          asset.kind,
          asset.sha256,
        );
        const sig = Buffer.from(asset.signature, 'base64');
        assert.equal(sig.length, 64);
        assert.equal(cryptoVerify(null, msg, pubObj, sig), true);
      }

      // Rejects missing required target
      assert.throws(
        () =>
          signRelease({
            releaseDir: rel,
            version: '0.2.9-build.7',
            verifyPubkey: pubB64,
            requireTargets: ['aarch64-apple-darwin', 'x86_64-apple-darwin'],
            signingKeyB64: seedB64,
          }),
        /Missing required release archive/,
      );

      // Rejects mismatched verify-pubkey
      const wrongPubB64 = Buffer.alloc(32, 7).toString('base64');
      assert.throws(
        () =>
          signRelease({
            releaseDir: rel,
            version: '0.2.9-build.7',
            verifyPubkey: wrongPubB64,
            signingKeyB64: seedB64,
          }),
        /public key mismatch/,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
