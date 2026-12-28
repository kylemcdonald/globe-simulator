"""Serve only the static simulator. Run from a checkout with Python 3.9+."""

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import ClassVar


class Server(ThreadingHTTPServer):
    request_queue_size = 48


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    extensions_map: ClassVar[dict[str, str]] = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".frag": "text/plain",
        ".glsl": "text/plain",
        ".js": "text/javascript",
        ".webp": "image/webp",
    }

    def list_directory(self, path):
        self.send_error(404)

    def end_headers(self):
        path = self.path.partition("?")[0]
        if path.endswith((".frag", ".glsl")):
            self.send_header("Cache-Control", "no-store")
        elif path.startswith(("/assets/", "/photos/", "/thumbs/", "/controls/", "/sky/")):
            self.send_header("Cache-Control", "private, max-age=3600")
        else:
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, default=4178)
    args = p.parse_args()
    static = partial(Handler, directory=str(Path(__file__).parent / "app"))
    Server(("0.0.0.0", args.port), static).serve_forever()
