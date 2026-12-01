"""Wrap a Tauri release manifest and platform artifact into one offline file.

The installed application performs the cryptographic signature and version
checks. This utility does not sign or publish a release.
"""
import argparse
import json
import os
from pathlib import Path
import tempfile
import zipfile

MAX_METADATA = 64 * 1024
MAX_ARTIFACT = 256 * 1024 * 1024


def create(manifest, artifact, output, target):
    manifest, artifact, output = Path(manifest), Path(artifact), Path(output)
    raw = manifest.read_bytes()
    if len(raw) > MAX_METADATA:
        raise ValueError("Release metadata exceeds limit")
    data = json.loads(raw)
    selected = data.get("platforms", {}).get(target, {})
    if (not isinstance(data.get("version"), str) or not isinstance(selected, dict) or
        not isinstance(selected.get("signature"), str) or not selected["signature"] or
        not isinstance(selected.get("url"), str)):
        raise ValueError("Release metadata does not describe the requested target")
    size = artifact.stat().st_size
    if size <= 0 or size > MAX_ARTIFACT:
        raise ValueError("Artifact size outside supported limit")
    if output.exists():
        raise FileExistsError("Refusing to overwrite update file")
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(prefix=".kria-update-", dir=output.parent, delete=False) as stream:
            temporary = Path(stream.name)
        with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_STORED) as archive:
            archive.writestr("release.json", raw)
            archive.write(artifact, "update.bin")
        os.link(temporary, output)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return output


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--artifact", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--target", required=True)
    args = parser.parse_args()
    print(create(args.manifest, args.artifact, args.output, args.target))
