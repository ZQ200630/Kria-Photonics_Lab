"""Exercise the official updater against a disposable localhost HTTPS server.

The self-signed certificate exception exists only in the ignored Rust test.
This harness never installs a release or connects to a board.
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import ssl
import subprocess
import tempfile
import threading

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "src-tauri/tests/fixtures"


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/latest.json":
            data = {"version": "1.0.0", "platforms": {"linux-x86_64": {
                "url": f"https://127.0.0.1:{self.server.server_port}/test.bin",
                "signature": (FIXTURES / "update-test.bin.sig").read_text().strip(),
            }}}
            content = json.dumps(data).encode()
        elif self.path == "/test.bin":
            content = (FIXTURES / "update-test.bin").read_bytes()
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def log_message(self, *_args):
        pass


def main():
    with tempfile.TemporaryDirectory(prefix="kria-online-test-") as tmp:
        root = Path(tmp)
        cert, key = root / "cert.pem", root / "key.pem"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                        "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
                        "-keyout", str(key), "-out", str(cert)], capture_output=True, check=True)
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(cert, key)
        server.socket = tls.wrap_socket(server.socket, server_side=True)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        env = dict(os.environ, KRIA_TEST_UPDATE_ENDPOINT=f"https://127.0.0.1:{server.server_port}/latest.json")
        try:
            subprocess.run(["cargo", "test", "--offline", "--manifest-path", "src-tauri/Cargo.toml",
                            "desktop_update::tests::official_updater_checks_and_downloads_from_test_server",
                            "--", "--ignored"], cwd=ROOT, env=env, check=True)
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    main()
