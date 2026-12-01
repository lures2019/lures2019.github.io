"""Serve the public kit locally; optionally fetch and verify the published ONNX fragments."""
import argparse
import hashlib
import json
import os
import tempfile
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parent
PUBLIC_MODEL_URL = "https://lures2019.github.io/toolbox/mine-console/model/"
GRAPH_SHA = "9ecff721e93f93c683124400c09b0ef289dbd1ab1db0eb94d61dc788c857a754"
CHECKPOINT_SHA = "9db9e9268e82a3c39842bcdf8987d5955a53bd01e51503ec70a34ff1bac21093"
EXPECTED_SIZES = (41943040, 41943040, 32135315)


def file_hash(path, aggregate=None):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
            if aggregate is not None:
                aggregate.update(block)
    return digest.hexdigest()


def fetch_model():
    model_dir = ROOT / "model"
    manifest = json.loads((model_dir / "manifest.json").read_text(encoding="utf-8"))
    parts = manifest["parts"]
    if (manifest.get("sha256") != GRAPH_SHA or manifest.get("checkpoint_sha256") != CHECKPOINT_SHA
            or manifest.get("bytes") != sum(EXPECTED_SIZES) or len(parts) != len(EXPECTED_SIZES)):
        raise ValueError("Model manifest does not match this release")
    for index, (part, size) in enumerate(zip(parts, EXPECTED_SIZES), 1):
        name = f"drivecue-{index}.bin"
        if part.get("file") != name or part.get("bytes") != size:
            raise ValueError("Unexpected fragment identity")
        target = model_dir / name
        if target.is_file() and target.stat().st_size == size and file_hash(target) == part["sha256"]:
            print(f"Verified existing fragment {index}/{len(parts)}", flush=True)
            continue
        request = Request(PUBLIC_MODEL_URL + name, headers={"User-Agent": "Mine-Console-Offline/1"})
        with tempfile.TemporaryDirectory(dir=model_dir) as scratch:
            tmp = Path(scratch) / name
            print(f"Downloading and verifying {name} ({size:,} bytes) ...", flush=True)
            with urlopen(request, timeout=60) as response, tmp.open("wb") as out:
                remaining = size
                while remaining:
                    block = response.read(min(1024 * 1024, remaining))
                    if not block:
                        raise IOError("Incomplete response; retry the same command")
                    out.write(block)
                    remaining -= len(block)
                if response.read(1):
                    raise IOError("Fragment larger than expected")
            if file_hash(tmp) != part["sha256"]:
                raise ValueError("Downloaded fragment checksum mismatch; retry the same command")
            os.replace(tmp, target)
    whole = hashlib.sha256()
    for index in range(1, len(parts) + 1):
        file_hash(model_dir / f"drivecue-{index}.bin", whole)
    if whole.hexdigest() != GRAPH_SHA:
        raise ValueError("Assembled model does not match the registered export")
    print(f"All {sum(EXPECTED_SIZES):,} bytes verified. ONNX SHA-256: {GRAPH_SHA}", flush=True)

class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".mjs":"text/javascript", ".js":"text/javascript",
                      ".wasm":"application/wasm", ".webmanifest":"application/manifest+json"}

    def list_directory(self, path):
        self.send_error(404)
        return None

if __name__ == "__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--port", default=18765, type=int)
    parser.add_argument("--fetch-model", action="store_true", help="Verify/download the official ONNX fragments before serving")
    parser.add_argument("--fetch-only", action="store_true", help="Verify/download the model, then exit")
    args=parser.parse_args()
    if args.fetch_model or args.fetch_only:
        try:
            fetch_model()
        except (OSError, ValueError, KeyError, TypeError) as error:
            parser.exit(1, f"Model preparation failed: {error}\n")
    if args.fetch_only:
        parser.exit()
    with ThreadingHTTPServer(("127.0.0.1",args.port),partial(Handler,directory=str(ROOT))) as server:
        print(f"http://127.0.0.1:{args.port}/", flush=True)
        server.serve_forever()
