#!/usr/bin/env python3
"""Package a client with executable modes intact; signing never bypasses Gatekeeper."""
import argparse, hashlib, json, os, plistlib, shutil, subprocess, sys, tarfile, tempfile, zipfile
from pathlib import Path


def zip_tree(source, output):
    with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as archive:
        for path in sorted(source.rglob('*')):
            if path.is_file() or path.is_symlink():
                info = zipfile.ZipInfo(path.relative_to(source).as_posix()) if path.is_symlink() else zipfile.ZipInfo.from_file(path, path.relative_to(source).as_posix())
                info.compress_type = zipfile.ZIP_DEFLATED
                if path.is_symlink():
                    info.create_system = 3
                    info.external_attr = 0o120777 << 16
                    archive.writestr(info, os.readlink(path))
                else:
                    archive.writestr(info, path.read_bytes())


def package(binary, target, version, output, identity=None, notary=None, desktop=False, singbox=None, singbox_license=None):
    if not binary.is_file():
        raise ValueError('Build the modelcat binary first')
    if singbox is not None and not singbox.is_file():
        raise ValueError(f'Bundled sing-box binary not found: {singbox}')
    if singbox_license is not None and not singbox_license.is_file():
        raise ValueError(f'Bundled sing-box license not found: {singbox_license}')
    output.mkdir(parents=True, exist_ok=True)
    if not version or any(c not in '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-+' for c in version):
        raise ValueError('Invalid release version')
    with tempfile.TemporaryDirectory(prefix='modelcat-package-') as directory:
        stage = Path(directory)
        executable = stage / 'modelcat'
        shutil.copyfile(binary, executable)
        executable.chmod(0o755)
        if desktop:
            instructions = (
                'ModelCat ' + version + '\n'
                'Drag ModelCat.app into Applications and open it.\n'
                'Closing the window hides ModelCat to the background so local proxy & private bridge stay online.\n'
                'Click the ModelCat Dock icon to restore the window, or press Cmd+Q to quit cleanly.\n'
                'The first unsigned/ad-hoc release requires macOS Gatekeeper approval.\n'
            )
        else:
            instructions = (
                'ModelCat ' + version + '\n'
                'Run ./modelcat start, then ./modelcat open.\n'
                'macOS: extract ModelCat.app and move it into Applications before opening.\n'
                'The first unsigned release requires macOS approval. No sudo or manual chmod is needed.\n'
                'Credentials are imported only after an explicit action in the local UI.\n'
            )
        (stage / 'README.txt').write_text(instructions + 'https://github.com/OpenDotAI/modelcat\n', encoding='utf-8')
        project = Path(__file__).resolve().parents[1]
        licenses = stage / 'licenses'
        licenses.mkdir()
        shutil.copyfile(project / 'LICENSE', licenses / 'ModelCat-LICENSE.txt')
        shutil.copyfile(project / 'vendor/asale/LICENSE', licenses / 'Asale-LICENSE.txt')
        effective_singbox_license = singbox_license
        if effective_singbox_license is None and singbox is not None:
            sibling_license = singbox.parent / 'sing-box-LICENSE.txt'
            if sibling_license.is_file():
                effective_singbox_license = sibling_license
        if effective_singbox_license is not None:
            shutil.copyfile(effective_singbox_license, licenses / 'sing-box-LICENSE.txt')
        shutil.copyfile(project / 'THIRD_PARTY_NOTICES.md', stage / 'THIRD_PARTY_NOTICES.md')
        files = []
        signing = 'not-applicable'
        if 'apple-darwin' in target:
            if sys.platform != 'darwin':
                raise ValueError('macOS bundles must be signed and packaged on macOS')
            app_name = 'ModelCat'
            app = stage / (app_name + '.app')
            macos = app / 'Contents/MacOS'
            macos.mkdir(parents=True)
            shutil.copyfile(executable, macos / 'modelcat')
            (macos / 'modelcat').chmod(0o755)
            resources = app / 'Contents/Resources'
            resources.mkdir(parents=True, exist_ok=True)
            bundled_singbox = None
            if singbox is not None:
                singbox_dir = resources / 'bin'
                singbox_dir.mkdir(parents=True, exist_ok=True)
                bundled_singbox = singbox_dir / 'sing-box'
                shutil.copyfile(singbox, bundled_singbox)
                bundled_singbox.chmod(0o755)
            if desktop:
                if (project / 'CLI.md').is_file():
                    shutil.copyfile(project / 'CLI.md', stage / 'CLI.md')
                runtime = project / '.vm-tools'
                if (runtime / 'lima').is_dir() and (runtime / 'guest').is_dir():
                    # ModelCat uses the built-in VZ driver and invokes limactl directly when VM tools are bundled.
                    unused = shutil.ignore_patterns('lima-driver-krunkit', 'limactl-menu', 'limactl-mcp')
                    shutil.copytree(runtime / 'lima', resources / 'vm-runtime/lima', symlinks=True, ignore=unused)
                    shutil.copytree(runtime / 'guest', resources / 'vm-runtime/guest')
            shutil.copytree(licenses, resources / 'licenses')
            shutil.copyfile(stage / 'THIRD_PARTY_NOTICES.md', resources / 'THIRD_PARTY_NOTICES.md')
            shutil.copyfile(project / 'apps/seller/icons/ModelCat.icns', resources / 'ModelCat.icns')
            plist = {
                'CFBundleIdentifier': 'ai.opendot.modelcat',
                'CFBundleName': app_name,
                'CFBundleDisplayName': app_name,
                'CFBundleExecutable': 'modelcat',
                'CFBundlePackageType': 'APPL',
                'CFBundleShortVersionString': version.split('-')[0].split('+')[0],
                'CFBundleVersion': version.split('-')[0].split('+')[0],
                'LSMinimumSystemVersion': ('13.0' if desktop else '12.0'),
                'LSUIElement': not desktop,
                'NSHighResolutionCapable': True,
                'NSAppleEventsUsageDescription': 'ModelCat uses Apple Events to launch CLI sessions cleanly in Terminal and iTerm2.',
            }
            plist['CFBundleIconFile'] = 'ModelCat.icns'
            (app / 'Contents/Info.plist').write_bytes(plistlib.dumps(plist))
            if bundled_singbox is not None:
                singbox_sign_args = ['codesign', '--force', '--sign', identity or '-']
                if identity:
                    singbox_sign_args += ['--options', 'runtime', '--timestamp']
                subprocess.run(singbox_sign_args + [str(bundled_singbox)], check=True)
            sign_args = ['codesign', '--force', '--deep', '--sign', identity or '-']
            entitlements_path = None
            if identity:
                entitlements_path = stage / 'entitlements.plist'
                entitlements_path.write_bytes(plistlib.dumps({
                    'com.apple.security.automation.apple-events': True,
                }))
                sign_args += ['--options', 'runtime', '--timestamp', '--entitlements', str(entitlements_path)]
            try:
                subprocess.run(sign_args + [str(app)], check=True)
            finally:
                if entitlements_path and entitlements_path.exists():
                    entitlements_path.unlink()
            subprocess.run(['codesign', '--verify', '--deep', '--strict', str(app)], check=True)
            signing = 'developer-id' if identity else 'ad-hoc; not notarized'
            if notary:
                if not identity:
                    raise ValueError('Notarization requires a Developer ID identity')
                notarize_zip = stage / 'notary.zip'
                subprocess.run(['ditto', '-c', '-k', '--keepParent', str(app), str(notarize_zip)], check=True)
                subprocess.run(['xcrun', 'notarytool', 'submit', str(notarize_zip), '--keychain-profile', notary, '--wait'], check=True)
                subprocess.run(['xcrun', 'stapler', 'staple', str(app)], check=True)
                notarize_zip.unlink()
                signing = 'developer-id; notarized'
            executable.unlink()  # The notarized app owns the one distributed Mach-O.
            app_zip = output / f'modelcat-{target}.zip'
            zip_tree(stage, app_zip)
            files.append(app_zip)
            if desktop:
                app_tar = output / f'modelcat-{target}-app.tar.gz'
                with tarfile.open(app_tar, 'w:gz', format=tarfile.PAX_FORMAT) as tar:
                    tar.add(app, arcname=app.name)
                files.append(app_tar)
            dmg_root = stage / 'disk'
            dmg_root.mkdir()
            shutil.copytree(app, dmg_root / app.name, symlinks=True)
            if desktop:
                shutil.copyfile(stage / 'README.txt', dmg_root / 'README.txt')
                if (stage / 'CLI.md').is_file():
                    shutil.copyfile(stage / 'CLI.md', dmg_root / 'CLI.md')
            (dmg_root / 'Applications').symlink_to('/Applications')
            subprocess.run(['codesign', '--verify', '--deep', '--strict', str(dmg_root / app.name)], check=True)
            dmg = output / f'modelcat-{target}.dmg'
            subprocess.run(['hdiutil', 'create', '-quiet', '-volname', 'ModelCat', '-srcfolder', str(dmg_root), '-ov', '-format', 'UDZO', str(dmg)], check=True)
            if identity:
                subprocess.run(['codesign', '--sign', identity, '--timestamp', str(dmg)], check=True)
            if notary:
                subprocess.run(['xcrun', 'notarytool', 'submit', str(dmg), '--keychain-profile', notary, '--wait'], check=True)
                subprocess.run(['xcrun', 'stapler', 'staple', str(dmg)], check=True)
            files.append(dmg)
        else:
            bundled_singbox = None
            if singbox is not None:
                bundled_singbox = stage / 'sing-box'
                shutil.copyfile(singbox, bundled_singbox)
                bundled_singbox.chmod(0o755)
            archive = output / f'modelcat-{target}.tar.gz'
            with tarfile.open(archive, 'w:gz') as tar:
                tar.add(executable, arcname='modelcat')
                if bundled_singbox is not None:
                    tar.add(bundled_singbox, arcname='sing-box')
                tar.add(stage / 'README.txt', arcname='README.txt')
                tar.add(licenses, arcname='licenses')
                tar.add(stage / 'THIRD_PARTY_NOTICES.md', arcname='THIRD_PARTY_NOTICES.md')
            files.append(archive)
        metadata = {'version': version, 'target': target, 'signing': signing, 'singbox_bundled': singbox is not None, 'files': [{'name': p.name, 'sha256': hashlib.sha256(p.read_bytes()).hexdigest()} for p in files]}
        (output / f'modelcat-{target}.json').write_text(json.dumps(metadata, indent=2) + '\n')
        return metadata


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--desktop', action='store_true', help='Package the desktop-feature binary as the ModelCat app')
    p.add_argument('--binary', type=Path, required=True)
    p.add_argument('--target', required=True)
    p.add_argument('--version', required=True)
    p.add_argument('--output', type=Path, default=Path('release'))
    p.add_argument('--sign-identity', default=os.environ.get('MODELCAT_SIGN_IDENTITY'))
    p.add_argument('--notary-profile', default=os.environ.get('MODELCAT_NOTARY_PROFILE'))
    p.add_argument('--singbox', type=Path, default=None, help='Optional sing-box executable to bundle alongside modelcat')
    p.add_argument('--singbox-license', type=Path, default=None, help='Optional sing-box LICENSE text to include in licenses/')
    args = p.parse_args()
    print(json.dumps(package(args.binary, args.target, args.version.removeprefix('v'), args.output, args.sign_identity, args.notary_profile, args.desktop, args.singbox, args.singbox_license), indent=2))
