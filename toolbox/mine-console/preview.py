"""Serve the public kit locally; optionally fetch and verify the published ONNX fragments."""
import argparse
import hashlib
import io
import json
import math
import os
import re
import sys
import threading
import tempfile
import time
import shutil
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parent
PUBLIC_BASE = "https://lures2019.github.io/toolbox/mine-console/"
GRAPH_SHA = "9ecff721e93f93c683124400c09b0ef289dbd1ab1db0eb94d61dc788c857a754"
CHECKPOINT_SHA = "9db9e9268e82a3c39842bcdf8987d5955a53bd01e51503ec70a34ff1bac21093"
EXPECTED_SIZES = (41943040, 41943040, 32135315)
MODEL_BRANCH = "https://raw.githubusercontent.com/lures2019/lures2019.github.io/mine-models-20261202/"

def formal_comparators():
    text=(ROOT/"baseline-models.js").read_text(encoding="utf-8").strip()
    return json.loads(text.removeprefix("export const formalComparators = ").removesuffix(";"))


def file_hash(path, aggregate=None):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
            if aggregate is not None:
                aggregate.update(block)
    return digest.hexdigest()


def fetch_model(folder="model"):
    legacy = {
        "model": (GRAPH_SHA, CHECKPOINT_SHA, EXPECTED_SIZES),
        "model-a": ("8463283147cb7a427421a466d87faf66a0953f475f2178d8f0bc7b3c38a781bd",
                    "4db34550c2436f7343bef6a6fce4672556b422980c4262addb1a2da4a41447cd",
                    (41943040, 41943040, 31408124)),
        "model-dfine": ("45d01fb7e9faa50307a5a186aa217cc6a8d487133b19a86b947d9160e09c89f6", "a6708c43c8418e29c650be419c2ee7d16a3501b0df1e377109eff30962f09d5f", (41651405,)),
        "model-retina": ("a07a7b3ea6ca69b8f27af11ab1a3ba2a8378d83e822f35c52321bb325ee01f03", "14472fea38f37f9331da116e280ade7e3227eef14af247560d57c12b6360a282", (41943040, 41943040, 41943040, 20221696)),
    }
    base = PUBLIC_BASE
    if folder in legacy:
        graph,checkpoint,sizes=legacy[folder]
    else:
        model=next(row for row in formal_comparators() if row["root"].strip("./")==folder)
        graph,checkpoint=model["sha256"],model["checkpoint"]
        sizes=[min(model["blockBytes"],model["bytes"]-offset) for offset in range(0,model["bytes"],model["blockBytes"])]
        if model["external"]:base=MODEL_BRANCH
    model_dir = ROOT / folder
    manifest = json.loads((model_dir / "manifest.json").read_text(encoding="utf-8"))
    parts = manifest["parts"]
    if (manifest.get("sha256") != graph or manifest.get("checkpoint_sha256") != checkpoint
            or manifest.get("bytes") != sum(sizes) or len(parts) != len(sizes)):
        raise ValueError("Model manifest does not match this release")
    for index, (part, size) in enumerate(zip(parts, sizes), 1):
        name = f"drivecue-{index}.bin"
        if part.get("file") != name or part.get("bytes") != size:
            raise ValueError("Unexpected fragment identity")
        target = model_dir / name
        if target.is_file() and target.stat().st_size == size and file_hash(target) == part["sha256"]:
            print(f"Verified existing fragment {index}/{len(parts)}", flush=True)
            continue
        request = Request(base + folder + "/" + name, headers={"User-Agent": "Mine-Console-Offline/1"})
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
    if whole.hexdigest() != graph:
        raise ValueError("Assembled model does not match the registered export")
    print(f"All {sum(sizes):,} bytes verified. ONNX SHA-256: {graph}", flush=True)

class PreviewServer(ThreadingHTTPServer):
    # Each browser opens several connections for modules, charts and model fragments.
    request_queue_size = 64


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".mjs":"text/javascript", ".js":"text/javascript",
                      ".wasm":"application/wasm", ".webmanifest":"application/manifest+json"}

    def list_directory(self, path):
        self.send_error(404)
        return None

    def camera_origin_ok(self):
        port = self.server.server_port
        host = self.headers.get("Host", "").lower()
        allowed = {f"127.0.0.1:{port}", f"localhost:{port}"}
        if port == 80:
            allowed.update({"127.0.0.1", "localhost"})
        origin = self.headers.get("Origin")
        return (host in allowed and self.headers.get("Sec-Fetch-Site") == "same-origin"
                and (origin is None or origin == "http://" + host))

    def camera_json(self, status, data):
        body = json.dumps(data, allow_nan=False, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def log_request(self, code="-", size="-"):
        # A healthy camera makes many calls during a shift.
        if code == 200 and self.path.partition("?")[0] == "/api/camera-infer":
            return
        super().log_request(code, size)

    def do_POST(self):
        url = urlsplit(self.path)
        if url.path != "/api/camera-infer":
            self.send_error(404)
            return
        if not self.camera_origin_ok():
            return self.camera_json(403, {"error": "same_origin_required"})
        if self.server.camera_engine is None:
            return self.camera_json(503, {"available": False})
        try:
            query = parse_qs(url.query, strict_parsing=True, keep_blank_values=True, max_num_fields=1)
            if set(query) - {"threshold"}:
                raise ValueError()
            threshold = float(query.get("threshold", [".21"])[0])
            if not math.isfinite(threshold) or not 0 <= threshold <= 1:
                raise ValueError()
        except ValueError:
            return self.camera_json(400, {"error": "invalid_threshold"})
        if self.headers.get_content_type() != "application/octet-stream":
            return self.camera_json(415, {"error": "expected_uint8_tensor"})
        expected_bytes = 3 * 640 * 640
        if self.headers.get_all("Content-Length") != [str(expected_bytes)] or self.headers.get("Transfer-Encoding"):
            return self.camera_json(400, {"error": "invalid_tensor_size"})
        if not self.server.camera_lock.acquire(blocking=False):
            return self.camera_json(429, {"error": "camera_engine_busy"})
        try:
            self.connection.settimeout(5)
            payload = self.rfile.read(expected_bytes)
            if len(payload) != expected_bytes:
                return self.camera_json(400, {"error": "incomplete_tensor"})
            import numpy as np
            rgb = np.frombuffer(payload, dtype=np.uint8).reshape(1, 3, 640, 640)
            engine = self.server.camera_engine
            start = time.perf_counter()
            detections = engine.detect(rgb, threshold)
            elapsed = round((time.perf_counter() - start) * 1000, 2)
        except (TimeoutError, ConnectionError):
            self.close_connection = True
            return
        except Exception as exc:
            self.log_error("Native camera run failed (%s)", type(exc).__name__)
            return self.camera_json(503, {"error": "native_camera_run_failed"})
        finally:
            self.server.camera_lock.release()
        return self.camera_json(200, {"backend": engine.backend, "modelSha256": GRAPH_SHA,
                                      "threshold": threshold, "elapsedMs": elapsed, "detections": detections})

    def send_head(self):
        # Neither the APK nor the ZIP itself is nested in the desktop kit.
        path = self.path.partition("?")[0]
        if path == "/guide/training.mp4" and self.headers.get("Range") is not None:
            return self.training_range(path)
        if path in {"/downloads/mine-console.apk", "/downloads/mine-console-web.zip"}:
            if not Path(self.translate_path(path)).is_file():
                self.send_response(302)
                self.send_header("Location", PUBLIC_BASE + path.lstrip("/"))
                self.send_header("Content-Length", "0")
                self.end_headers()
                return None
        return super().send_head()

    def training_range(self, path):
        try:
            with Path(self.translate_path(path)).open("rb") as video:
                size = os.fstat(video.fileno()).st_size
                match = re.fullmatch(r"bytes=([0-9]{0,18})-([0-9]{0,18})", self.headers["Range"])
                if match and any(match.groups()):
                    first, last = match.groups()
                    start = int(first) if first else max(0, size - int(last))
                    end = min(size - 1, int(last)) if first and last else size - 1
                    if start <= end:
                        self.send_response(206)
                        self.send_header("Content-Type", "video/mp4")
                        self.send_header("Content-Length", str(end - start + 1))
                        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
                        self.send_header("Accept-Ranges", "bytes")
                        self.end_headers()
                        video.seek(start)
                        return io.BytesIO(video.read(end - start + 1) if self.command == "GET" else b"")
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.send_header("Content-Length", "0")
            self.end_headers()
        except FileNotFoundError:
            self.send_error(404)
        return None

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/camera-engine":
            if not self.camera_origin_ok():
                return self.camera_json(403, {"error": "same_origin_required"})
            engine = self.server.camera_engine
            if engine is None:
                return self.camera_json(200, {"available": False})
            return self.camera_json(200, {"available": True, "backend": engine.backend,
                                          "modelSha256": GRAPH_SHA, "threshold": .21})
        if path.startswith("/local-model/") or path == "/api/camera-frame":
            if self.headers.get("Host", "").partition(":")[0].lower() not in {"localhost", "127.0.0.1"}:
                self.send_error(403)
                return
        if path.startswith("/local-model/yolo11n/"):
            name = path.removeprefix("/local-model/yolo11n/")
            if self.headers.get("Sec-Fetch-Site") != "same-origin":
                self.send_error(403)
                return
            if name not in {"model.json", "yolo11n.onnx"}:
                self.send_error(404)
                return
            try:
                file = (self.server.local_yolo / name).open("rb")
            except OSError:
                self.send_error(404, "Local model has not been installed")
                return
            with file:
                self.send_response(200)
                self.send_header("Content-Type", "application/json" if name.endswith(".json") else "application/octet-stream")
                self.send_header("Content-Length", str(os.fstat(file.fileno()).st_size))
                self.send_header("Cache-Control", "private, no-store")
                self.send_header("Cross-Origin-Resource-Policy", "same-origin")
                self.end_headers()
                shutil.copyfileobj(file, self.wfile)
            return
        if self.path.split("?", 1)[0] != "/api/camera-frame":
            return super().do_GET()
        if self.headers.get("Sec-Fetch-Site") != "same-origin":
            self.send_error(403)
            return
        feed = self.server.camera_jpeg
        try:
            if not feed or time.time() - feed.stat().st_mtime > 5:
                raise OSError("Camera frame is stale")
            with feed.open("rb") as source:
                frame_id = str(os.fstat(source.fileno()).st_mtime_ns)
                frame = source.read(1024 * 1024 + 1)
            if not frame.startswith(b"\xff\xd8") or not frame.endswith(b"\xff\xd9") or len(frame) > 1024 * 1024:
                raise OSError("Invalid camera frame")
        except OSError:
            self.send_error(503, "Camera frame not available")
            return
        self.send_response(200)
        self.send_header("Content-Type", "image/jpeg")
        self.send_header("Content-Length", str(len(frame)))
        self.send_header("X-Camera-Frame-Id", frame_id)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.end_headers()
        self.wfile.write(frame)

if __name__ == "__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--port", default=18765, type=int)
    parser.add_argument("--camera-jpeg", type=Path, help="Loopback-only JPEG from your monitor's frame bridge.")
    parser.add_argument("--camera-engine", choices=("auto", "cpu", "cuda"),
                        help="Enable native camera inference. auto verifies GPU execution then falls back to CPU.")
    parser.add_argument("--camera-threads", default=4, type=int, choices=range(1, 33), metavar="1..32")
    parser.add_argument("--local-yolo", type=Path, default=ROOT.parent / "private_kit/yolo11n_A0_seed17",
                        help="Folder with your authorized model.json and yolo11n.onnx")
    parser.add_argument("--fetch-model", action="store_true", help="Verify/download the official ONNX fragments before serving")
    parser.add_argument("--fetch-only", action="store_true", help="Verify/download the model, then exit")
    parser.add_argument("--include-baseline",action="store_true",help="Also prepare the second public RF model for offline use")
    parser.add_argument("--include-comparators", action="store_true", help="Prepare all nine formal study baselines for offline use")
    args=parser.parse_args()
    if args.fetch_model or args.fetch_only:
        try:
            fetch_model()
            if args.include_comparators:
                for name in ["model-dfine","model-retina",*(r["root"].strip("./") for r in formal_comparators())]:
                    fetch_model(name)
            if args.include_baseline:
                fetch_model("model-a")
        except (OSError, ValueError, KeyError, TypeError) as error:
            parser.exit(1, f"Model preparation failed: {error}\n")
    if args.fetch_only:
        parser.exit()
    with PreviewServer(("127.0.0.1",args.port),partial(Handler,directory=str(ROOT))) as server:
        server.camera_jpeg=args.camera_jpeg.resolve() if args.camera_jpeg else None
        server.local_yolo=args.local_yolo.resolve()
        server.camera_lock=threading.Lock()
        server.camera_engine=None
        if args.camera_engine:
            try:
                # The downloaded desktop kit places the module next to this launcher.
                if not (ROOT / "native_camera.py").is_file():
                    sys.path.insert(0, str(ROOT.parent / "edge"))
                from native_camera import CameraRuntime, load_fragments
                server.camera_engine=CameraRuntime(load_fragments(ROOT / "model", EXPECTED_SIZES),
                                                   args.camera_engine, args.camera_threads)
            except (ImportError, OSError, RuntimeError, ValueError, KeyError, TypeError) as error:
                parser.exit(1, f"Camera engine setup failed: {error}\nUse --fetch-model to prepare weights and install a compatible native ORT package.\n")
            print("Verified native camera engine:", server.camera_engine.backend, flush=True)
        print(f"http://127.0.0.1:{server.server_port}/", flush=True)
        server.serve_forever()
