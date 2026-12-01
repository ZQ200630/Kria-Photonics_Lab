import json
from pathlib import Path
import tempfile
import unittest
import zipfile

from create_offline_update import create


class CreateOfflineUpdateTests(unittest.TestCase):
    def test_creates_single_file_with_exact_artifact_and_metadata(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            metadata, artifact, output = root / "latest.json", root / "app.bin", root / "update.kria-update"
            data = {"version": "1.2.0", "platforms": {"linux-x86_64": {
                "signature": "test-signature", "url": "https://example.com/app"
            }}}
            metadata.write_text(json.dumps(data))
            artifact.write_bytes(b"artifact")
            create(metadata, artifact, output, "linux-x86_64")
            with zipfile.ZipFile(output) as archive:
                self.assertEqual(set(archive.namelist()), {"release.json", "update.bin"})
                self.assertEqual(json.loads(archive.read("release.json")), data)
                self.assertEqual(archive.read("update.bin"), b"artifact")
            with self.assertRaises(FileExistsError):
                create(metadata, artifact, output, "linux-x86_64")

    def test_rejects_wrong_target_without_creating_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            metadata, artifact, output = root / "latest.json", root / "app.bin", root / "update.kria-update"
            metadata.write_text('{"version":"1.2.0","platforms":{}}')
            artifact.write_bytes(b"artifact")
            with self.assertRaises(ValueError):
                create(metadata, artifact, output, "darwin-aarch64")
            self.assertFalse(output.exists())


if __name__ == "__main__":
    unittest.main()
