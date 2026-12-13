#!/usr/bin/env node
/**
 * Package a client with executable modes intact; signing never bypasses Gatekeeper.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  copyTreeSync,
  isDirectory,
  isMainModule,
  isRegularFile,
  sha256FileSync,
} from './lib/fs-utils.ts';
import { serializePlist } from './lib/plist.ts';
import { collectTarEntries, createTarGz, type TarWriteEntry } from './lib/tar.ts';

export interface PackageOptions {
  readonly binary: string;
  readonly target: string;
  readonly version: string;
  readonly output: string;
  readonly identity?: string;
  readonly notary?: string;
  readonly desktop?: boolean;
  readonly singbox?: string;
  readonly singboxLicense?: string;
}

export interface PackageFileEntry {
  readonly name: string;
  readonly sha256: string;
}

export interface PackageMetadata {
  readonly version: string;
  readonly target: string;
  readonly signing: string;
  readonly singbox_bundled: boolean;
  readonly files: readonly PackageFileEntry[];
}

const VALID_VERSION_RE = /^[0-9a-zA-Z.+\-]+$/;
const UNUSED_LIMA_TOOLS = new Set([
  'lima-driver-krunkit',
  'limactl-menu',
  'limactl-mcp',
]);

function runChecked(command: string, args: readonly string[], cwd?: string): void {
  execFileSync(command, [...args], {
    cwd,
    stdio: 'inherit',
  });
}

function zipTreeMacos(sourceDir: string, outputZip: string): void {
  const absOutput = path.resolve(outputZip);
  if (fs.existsSync(absOutput)) {
    fs.unlinkSync(absOutput);
  }
  const topLevel = fs.readdirSync(sourceDir).sort();
  if (topLevel.length === 0) {
    throw new Error(`Cannot zip empty directory: ${sourceDir}`);
  }
  runChecked('/usr/bin/zip', ['-r', '-y', '-q', absOutput, ...topLevel], sourceDir);
}

export async function packageModelcat(options: PackageOptions): Promise<PackageMetadata> {
  const binary = path.resolve(options.binary);
  const output = path.resolve(options.output);
  const singbox = options.singbox ? path.resolve(options.singbox) : undefined;
  const singboxLicense = options.singboxLicense
    ? path.resolve(options.singboxLicense)
    : undefined;
  const desktop = options.desktop ?? false;
  const identity = options.identity || undefined;
  const notary = options.notary || undefined;
  const version = options.version.replace(/^v/, '');

  if (!isRegularFile(binary)) {
    throw new Error('Build the modelcat binary first');
  }
  if (singbox !== undefined && !isRegularFile(singbox)) {
    throw new Error(`Bundled sing-box binary not found: ${singbox}`);
  }
  if (singboxLicense !== undefined && !isRegularFile(singboxLicense)) {
    throw new Error(`Bundled sing-box license not found: ${singboxLicense}`);
  }

  fs.mkdirSync(output, { recursive: true });

  if (!version || !VALID_VERSION_RE.test(version)) {
    throw new Error('Invalid release version');
  }

  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'modelcat-package-'));
  try {
    const executable = path.join(stage, 'modelcat');
    fs.copyFileSync(binary, executable);
    fs.chmodSync(executable, 0o755);

    const instructions = desktop
      ? `ModelCat ${version}\n` +
        'Drag ModelCat.app into Applications and open it.\n' +
        'Closing the window hides ModelCat to the background so local proxy & private bridge stay online.\n' +
        'Click the ModelCat Dock icon to restore the window, or press Cmd+Q to quit cleanly.\n' +
        'The first unsigned/ad-hoc release requires macOS Gatekeeper approval.\n'
      : `ModelCat ${version}\n` +
        'Run ./modelcat start, then ./modelcat open.\n' +
        'macOS: extract ModelCat.app and move it into Applications before opening.\n' +
        'The first unsigned release requires macOS approval. No sudo or manual chmod is needed.\n' +
        'Credentials are imported only after an explicit action in the local UI.\n';

    fs.writeFileSync(
      path.join(stage, 'README.txt'),
      `${instructions}https://github.com/OpenDotAI/modelcat\n`,
      'utf8',
    );

    const scriptDir = path.dirname(fileURLToPath(import.meta.url));
    const project = path.resolve(scriptDir, '..');
    const licenses = path.join(stage, 'licenses');
    fs.mkdirSync(licenses);
    fs.copyFileSync(
      path.join(project, 'LICENSE'),
      path.join(licenses, 'ModelCat-LICENSE.txt'),
    );
    fs.copyFileSync(
      path.join(project, 'vendor/asale/LICENSE'),
      path.join(licenses, 'Asale-LICENSE.txt'),
    );

    let effectiveSingboxLicense = singboxLicense;
    if (effectiveSingboxLicense === undefined && singbox !== undefined) {
      const siblingLicense = path.join(path.dirname(singbox), 'sing-box-LICENSE.txt');
      if (isRegularFile(siblingLicense)) {
        effectiveSingboxLicense = siblingLicense;
      }
    }
    if (effectiveSingboxLicense !== undefined) {
      fs.copyFileSync(
        effectiveSingboxLicense,
        path.join(licenses, 'sing-box-LICENSE.txt'),
      );
    }
    fs.copyFileSync(
      path.join(project, 'THIRD_PARTY_NOTICES.md'),
      path.join(stage, 'THIRD_PARTY_NOTICES.md'),
    );

    const files: string[] = [];
    let signing = 'not-applicable';

    if (options.target.includes('apple-darwin')) {
      if (process.platform !== 'darwin') {
        throw new Error('macOS bundles must be signed and packaged on macOS');
      }

      const appName = 'ModelCat';
      const app = path.join(stage, `${appName}.app`);
      const macosDir = path.join(app, 'Contents/MacOS');
      const resourcesDir = path.join(app, 'Contents/Resources');
      fs.mkdirSync(macosDir, { recursive: true });
      fs.mkdirSync(resourcesDir, { recursive: true });

      const appExecutable = path.join(macosDir, 'modelcat');
      fs.copyFileSync(executable, appExecutable);
      fs.chmodSync(appExecutable, 0o755);

      let bundledSingbox: string | undefined;
      if (singbox !== undefined) {
        const singboxDir = path.join(resourcesDir, 'bin');
        fs.mkdirSync(singboxDir, { recursive: true });
        bundledSingbox = path.join(singboxDir, 'sing-box');
        fs.copyFileSync(singbox, bundledSingbox);
        fs.chmodSync(bundledSingbox, 0o755);
      }

      if (desktop) {
        const cliMd = path.join(project, 'CLI.md');
        if (isRegularFile(cliMd)) {
          fs.copyFileSync(cliMd, path.join(stage, 'CLI.md'));
        }
        const runtime = path.join(project, '.vm-tools');
        if (
          isDirectory(path.join(runtime, 'lima')) &&
          isDirectory(path.join(runtime, 'guest'))
        ) {
          // ModelCat uses the built-in VZ driver and invokes limactl directly when VM tools are bundled.
          copyTreeSync(
            path.join(runtime, 'lima'),
            path.join(resourcesDir, 'vm-runtime/lima'),
            { symlinks: true, ignoreNames: UNUSED_LIMA_TOOLS },
          );
          copyTreeSync(
            path.join(runtime, 'guest'),
            path.join(resourcesDir, 'vm-runtime/guest'),
          );
        }
      }

      copyTreeSync(licenses, path.join(resourcesDir, 'licenses'));
      fs.copyFileSync(
        path.join(stage, 'THIRD_PARTY_NOTICES.md'),
        path.join(resourcesDir, 'THIRD_PARTY_NOTICES.md'),
      );
      fs.copyFileSync(
        path.join(project, 'apps/seller/icons/ModelCat.icns'),
        path.join(resourcesDir, 'ModelCat.icns'),
      );

      const shortVersion = version.split('-')[0].split('+')[0];
      const infoPlist = serializePlist({
        CFBundleIdentifier: 'ai.opendot.modelcat',
        CFBundleName: appName,
        CFBundleDisplayName: appName,
        CFBundleExecutable: 'modelcat',
        CFBundlePackageType: 'APPL',
        CFBundleShortVersionString: shortVersion,
        CFBundleVersion: shortVersion,
        LSMinimumSystemVersion: desktop ? '13.0' : '12.0',
        LSUIElement: !desktop,
        NSHighResolutionCapable: true,
        NSAppleEventsUsageDescription:
          'ModelCat uses Apple Events to launch CLI sessions cleanly in Terminal and iTerm2.',
        CFBundleIconFile: 'ModelCat.icns',
      });
      fs.writeFileSync(path.join(app, 'Contents/Info.plist'), infoPlist, 'utf8');

      if (bundledSingbox !== undefined) {
        const singboxSignArgs = ['--force', '--sign', identity ?? '-'];
        if (identity) {
          singboxSignArgs.push('--options', 'runtime', '--timestamp');
        }
        singboxSignArgs.push(bundledSingbox);
        runChecked('codesign', singboxSignArgs);
      }

      const signArgs = ['--force', '--deep', '--sign', identity ?? '-'];
      let entitlementsPath: string | undefined;
      if (identity) {
        entitlementsPath = path.join(stage, 'entitlements.plist');
        fs.writeFileSync(
          entitlementsPath,
          serializePlist({
            'com.apple.security.automation.apple-events': true,
          }),
          'utf8',
        );
        signArgs.push(
          '--options',
          'runtime',
          '--timestamp',
          '--entitlements',
          entitlementsPath,
        );
      }

      try {
        runChecked('codesign', [...signArgs, app]);
      } finally {
        if (entitlementsPath && fs.existsSync(entitlementsPath)) {
          fs.unlinkSync(entitlementsPath);
        }
      }

      runChecked('codesign', ['--verify', '--deep', '--strict', app]);
      signing = identity ? 'developer-id' : 'ad-hoc; not notarized';

      if (notary) {
        if (!identity) {
          throw new Error('Notarization requires a Developer ID identity');
        }
        const notarizeZip = path.join(stage, 'notary.zip');
        runChecked('ditto', ['-c', '-k', '--keepParent', app, notarizeZip]);
        runChecked('xcrun', [
          'notarytool',
          'submit',
          notarizeZip,
          '--keychain-profile',
          notary,
          '--wait',
        ]);
        runChecked('xcrun', ['stapler', 'staple', app]);
        fs.unlinkSync(notarizeZip);
        signing = 'developer-id; notarized';
      }

      // The notarized app owns the one distributed Mach-O.
      fs.unlinkSync(executable);

      const appZip = path.join(output, `modelcat-${options.target}.zip`);
      zipTreeMacos(stage, appZip);
      files.push(appZip);

      if (desktop) {
        const appTar = path.join(output, `modelcat-${options.target}-app.tar.gz`);
        const appEntries = collectTarEntries(app, path.basename(app));
        await createTarGz(appTar, appEntries, { pax: true });
        files.push(appTar);
      }

      const dmgRoot = path.join(stage, 'disk');
      fs.mkdirSync(dmgRoot);
      const dmgApp = path.join(dmgRoot, path.basename(app));
      copyTreeSync(app, dmgApp, { symlinks: true });
      if (desktop) {
        fs.copyFileSync(
          path.join(stage, 'README.txt'),
          path.join(dmgRoot, 'README.txt'),
        );
        const stageCliMd = path.join(stage, 'CLI.md');
        if (isRegularFile(stageCliMd)) {
          fs.copyFileSync(stageCliMd, path.join(dmgRoot, 'CLI.md'));
        }
      }
      fs.symlinkSync('/Applications', path.join(dmgRoot, 'Applications'));
      runChecked('codesign', ['--verify', '--deep', '--strict', dmgApp]);

      const dmg = path.join(output, `modelcat-${options.target}.dmg`);
      runChecked('hdiutil', [
        'create',
        '-quiet',
        '-volname',
        'ModelCat',
        '-srcfolder',
        dmgRoot,
        '-ov',
        '-format',
        'UDZO',
        dmg,
      ]);

      if (identity) {
        runChecked('codesign', ['--sign', identity, '--timestamp', dmg]);
      }
      if (notary) {
        runChecked('xcrun', [
          'notarytool',
          'submit',
          dmg,
          '--keychain-profile',
          notary,
          '--wait',
        ]);
        runChecked('xcrun', ['stapler', 'staple', dmg]);
      }
      files.push(dmg);
    } else {
      let bundledSingbox: string | undefined;
      if (singbox !== undefined) {
        bundledSingbox = path.join(stage, 'sing-box');
        fs.copyFileSync(singbox, bundledSingbox);
        fs.chmodSync(bundledSingbox, 0o755);
      }

      const archive = path.join(output, `modelcat-${options.target}.tar.gz`);
      const tarEntries: TarWriteEntry[] = [
        ...collectTarEntries(executable, 'modelcat'),
        ...(bundledSingbox !== undefined
          ? collectTarEntries(bundledSingbox, 'sing-box')
          : []),
        ...collectTarEntries(path.join(stage, 'README.txt'), 'README.txt'),
        ...collectTarEntries(licenses, 'licenses'),
        ...collectTarEntries(
          path.join(stage, 'THIRD_PARTY_NOTICES.md'),
          'THIRD_PARTY_NOTICES.md',
        ),
      ];
      await createTarGz(archive, tarEntries);
      files.push(archive);
    }

    const metadata: PackageMetadata = {
      version,
      target: options.target,
      signing,
      singbox_bundled: singbox !== undefined,
      files: files.map((filePath) => ({
        name: path.basename(filePath),
        sha256: sha256FileSync(filePath),
      })),
    };

    fs.writeFileSync(
      path.join(output, `modelcat-${options.target}.json`),
      `${JSON.stringify(metadata, null, 2)}\n`,
      'utf8',
    );
    return metadata;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      desktop: { type: 'boolean', default: false },
      binary: { type: 'string' },
      target: { type: 'string' },
      version: { type: 'string' },
      output: { type: 'string', default: 'release' },
      'sign-identity': { type: 'string' },
      identity: { type: 'string' },
      'notary-profile': { type: 'string' },
      notary: { type: 'string' },
      singbox: { type: 'string' },
      'singbox-license': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    process.stdout.write(
      'Usage: node scripts/package-modelcat.ts [--desktop] --binary <path> --target <triple> --version <ver> [--output <dir>] [--sign-identity <id>] [--notary-profile <profile>] [--singbox <path>] [--singbox-license <path>]\n',
    );
    return;
  }

  if (!values.binary) {
    throw new Error('--binary is required');
  }
  if (!values.target) {
    throw new Error('--target is required');
  }
  if (!values.version) {
    throw new Error('--version is required');
  }

  const identity =
    values['sign-identity'] ?? values.identity ?? process.env.MODELCAT_SIGN_IDENTITY;
  const notary =
    values['notary-profile'] ?? values.notary ?? process.env.MODELCAT_NOTARY_PROFILE;

  const metadata = await packageModelcat({
    binary: values.binary,
    target: values.target,
    version: values.version,
    output: values.output,
    identity,
    notary,
    desktop: values.desktop,
    singbox: values.singbox,
    singboxLicense: values['singbox-license'],
  });
  process.stdout.write(`${JSON.stringify(metadata, null, 2)}\n`);
}

if (isMainModule(import.meta.url)) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${message}\n`);
    process.exit(1);
  });
}
