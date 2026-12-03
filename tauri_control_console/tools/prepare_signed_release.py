"""Prepare signed desktop update assets from the four reviewed CI builds.

This command does not upload or install anything. Keep the private key outside
the source tree and use only builds made from the declared version.
"""
import argparse
import json
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tarfile

from create_offline_update import create as create_offline

BASE = 'https://github.com/ZQ200630/kria-updates/releases/download/desktop-stable/'


def prepare(artifacts, output, version, sign):
    artifacts, output = Path(artifacts), Path(output)
    if not re.fullmatch(r'\d+\.\d+\.\d+', version):
        raise ValueError('Invalid version')
    linux = artifacts / f'kria-remote-linux-x86_64/appimage/Kria Remote Control_{version}_amd64.AppImage'
    windows = artifacts / f'kria-remote-windows-x86_64/nsis/Kria Remote Control_{version}_x64-setup.exe'
    mac_arm = artifacts / 'kria-remote-macos-arm64/macos/Kria Remote Control.app'
    mac_intel = artifacts / 'kria-remote-macos-x86_64/macos/Kria Remote Control.app'
    if not linux.is_file() or not windows.is_file() or not mac_arm.is_dir() or not mac_intel.is_dir():
        raise ValueError('Missing build artifact or mismatched version')
    for app in (mac_arm, mac_intel):
        if any(p.is_symlink() for p in (app, *app.rglob('*'))):
            raise ValueError('Unexpected symlink in macOS application')
        try:
            with (app / 'Contents/Info.plist').open('rb') as info:
                actual_version = plistlib.load(info).get('CFBundleShortVersionString')
        except (OSError, plistlib.InvalidFileException) as exc:
            raise ValueError('Unable to read macOS application version') from exc
        if actual_version != version:
            raise ValueError('macOS application version does not match release version')
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    try:
        targets = {
            'linux-x86_64': (linux, f'Kria-Remote-Control-{version}-linux-x86_64.AppImage'),
            'windows-x86_64': (windows, f'Kria-Remote-Control-{version}-windows-x86_64-setup.exe'),
            'darwin-aarch64': (mac_arm, f'Kria-Remote-Control-{version}-macos-apple-silicon.app.tar.gz'),
            'darwin-x86_64': (mac_intel, f'Kria-Remote-Control-{version}-macos-intel.app.tar.gz'),
        }
        platforms = {}
        for target, (source, name) in targets.items():
            destination = output / name
            if source.is_dir():
                with tarfile.open(destination, 'w:gz') as archive:
                    archive.add(source, arcname=source.name)
            else:
                shutil.copyfile(source, destination)
            signature = sign(destination, version)
            if not isinstance(signature, str) or not signature.strip():
                raise ValueError('Signer did not return a signature')
            platforms[target] = {'url': BASE + name, 'signature': signature.strip()}
        manifest = output / 'latest.json'
        manifest.write_text(json.dumps({'version': version, 'platforms': platforms}, indent=2) + '\n')
        for target, (_, name) in targets.items():
            create_offline(manifest, output / name, output / f'{target}-{version}.kria-update', target)
    except BaseException:
        shutil.rmtree(output)
        raise
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--artifacts', required=True)
    parser.add_argument('--output', required=True)
    parser.add_argument('--version', required=True)
    parser.add_argument('--node', required=True)
    parser.add_argument('--tauri-cli', required=True)
    parser.add_argument('--private-key', required=True)
    args = parser.parse_args()

    def sign(path, version):
        result = subprocess.run([args.node, args.tauri_cli, 'signer', 'sign',
            '--private-key-path', args.private_key, '--password', '', '--app-version', version, str(path)],
            stdin=subprocess.DEVNULL, capture_output=True, timeout=120, check=False)
        signature = Path(str(path) + '.sig')
        if result.returncode or not signature.is_file():
            raise ValueError('Unable to sign the update artifact')
        return signature.read_text()

    print(prepare(args.artifacts, args.output, args.version, sign))


if __name__ == '__main__':
    main()
