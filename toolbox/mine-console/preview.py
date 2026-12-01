"""Serve this public kit on loopback with consistent module MIME types on Windows."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import argparse

class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".mjs":"text/javascript", ".js":"text/javascript",
                      ".wasm":"application/wasm", ".webmanifest":"application/manifest+json"}

    def list_directory(self, path):
        self.send_error(404)
        return None

if __name__ == "__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--port", default=18765, type=int)
    port=parser.parse_args().port
    with ThreadingHTTPServer(("127.0.0.1",port),partial(Handler,directory=str(Path(__file__).resolve().parent))) as server:
        print(f"http://127.0.0.1:{port}/", flush=True)
        server.serve_forever()
