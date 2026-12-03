import json
from pathlib import Path
import plistlib
import tarfile
import zipfile

import pytest

from prepare_signed_release import prepare


def bundles(root):
    files = {
        'kria-remote-linux-x86_64/appimage/Kria Remote Control_1.0.1_amd64.AppImage': b'linux',
        'kria-remote-windows-x86_64/nsis/Kria Remote Control_1.0.1_x64-setup.exe': b'windows',
        'kria-remote-macos-arm64/macos/Kria Remote Control.app/Contents/MacOS/app': b'arm',
        'kria-remote-macos-x86_64/macos/Kria Remote Control.app/Contents/MacOS/app': b'intel',
    }
    for name, data in files.items():
        p = root / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)
        p.chmod(0o755)
    for arch in ('arm64', 'x86_64'):
        info = root / f'kria-remote-macos-{arch}/macos/Kria Remote Control.app/Contents/Info.plist'
        info.write_bytes(plistlib.dumps({'CFBundleShortVersionString': '1.0.1'}))


def test_signed_manifest_and_offline_files_cover_all_platforms(tmp_path):
    artifacts, output = tmp_path / 'build', tmp_path / 'out'
    bundles(artifacts)
    signed = []
    def sign(path, version):
        signed.append((path.name, version))
        return 'signature-for-' + path.name
    prepare(artifacts, output, '1.0.1', sign)
    manifest = json.loads((output / 'latest.json').read_text())
    assert manifest['version'] == '1.0.1'
    assert set(manifest['platforms']) == {'linux-x86_64', 'windows-x86_64', 'darwin-aarch64', 'darwin-x86_64'}
    assert len(signed) == 4
    for target, details in manifest['platforms'].items():
        assert details['url'].startswith('https://github.com/ZQ200630/kria-updates/releases/download/desktop-stable/')
        name = details['url'].rsplit('/', 1)[1]
        assert details['signature'] == 'signature-for-' + name
        with zipfile.ZipFile(output / (target + '-1.0.1.kria-update')) as z:
            assert json.loads(z.read('release.json')) == manifest
            assert z.read('update.bin') == (output / name).read_bytes()
    with tarfile.open(output / 'Kria-Remote-Control-1.0.1-macos-apple-silicon.app.tar.gz') as tar:
        member = tar.getmember('Kria Remote Control.app/Contents/MacOS/app')
        assert member.mode & 0o111


def test_wrong_version_or_incomplete_build_does_not_publish(tmp_path):
    artifacts = tmp_path / 'build'
    bundles(artifacts)
    with pytest.raises(ValueError, match='missing|version'):
        prepare(artifacts, tmp_path / 'out', '1.0.2', lambda *_: 'sig')
    assert not (tmp_path / 'out' / 'latest.json').exists()


def test_macos_bundle_version_must_match_manifest(tmp_path):
    artifacts = tmp_path / 'build'
    bundles(artifacts)
    info = artifacts / 'kria-remote-macos-arm64/macos/Kria Remote Control.app/Contents/Info.plist'
    info.write_bytes(plistlib.dumps({'CFBundleShortVersionString': '1.0.0'}))
    with pytest.raises(ValueError, match='version'):
        prepare(artifacts, tmp_path / 'out', '1.0.1', lambda *_: 'sig')
