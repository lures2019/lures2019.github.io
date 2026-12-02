"""Single-GPU, auditable 9-detector x 4-policy experiment. See --help.

Never modifies dataset. Training selects checkpoints on val only. Test requires
an explicit finalize command after the complete matrix has finished.
"""
from __future__ import annotations

import argparse
import contextlib
import copy
import csv
import gzip
import hashlib
import io
import json
import math
import os
import platform
import random
import shutil
import subprocess
import sys
import time
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path

# CLI and imported analysis helpers must share exception classes and state.
# Otherwise executing this file as __main__ can load a second experiment module.
if __name__ == "__main__":
    sys.modules.setdefault("experiment", sys.modules[__name__])

os.environ.setdefault("CUBLAS_WORKSPACE_CONFIG", ":4096:8")

import numpy as np
from PIL import Image
import torch
from torch.utils.data import Dataset, DataLoader

from model_adapters import Adapter, DFINE_COMMIT, RFDETR_COMMIT, MODEL_IDS, YOLO_IDS, TRANSFORMER_IDS, NAMES, tensor_hash

ARMS = ["A0", "Aoff", "Aon", "Aboth"]
VERSION = "mine-four-arm-v4-local4060"
RNG_NAMESPACE = "mine-four-arm-v3-server"  # Preserve all pre-existing schedules and paired masks.
HERE = Path(__file__).resolve().parent
LOCAL_REVISION = "20261104-adaptive-stop-resource-v2"


class ResourceUnavailableError(RuntimeError):
    """Retryable resource shortage; never an algorithmic stop or completed run."""


def is_resource_error(exc):
    if isinstance(exc, (ResourceUnavailableError, MemoryError, torch.cuda.OutOfMemoryError)):
        return True
    if isinstance(exc, OSError) and (exc.errno in (12, 28) or getattr(exc, "winerror", None) in (8, 14, 112, 1455)):
        return True
    return isinstance(exc, RuntimeError) and any(text in str(exc).lower() for text in (
        "cuda out of memory", "cudnn_status_alloc_failed", "defaultcpuallocator: not enough memory",
        "[winerror 1455]", "paging file is too small"))


def smaller_runtime(spec):
    """Only before freezing: progressively reduce resource demand, keeping effective batch fixed."""
    result = copy.deepcopy(spec)
    batch = result.get("microbatch", 1)
    if result.get("eval_batch", 1) > 1:
        result["eval_batch"] = max(1, result["eval_batch"] // 2)
    elif result.get("ram_cache", False) or result.get("workers", 0) or result.get("val_workers", 0):
        result.update(ram_cache=False, workers=0, val_workers=0)
    elif batch > 1:
        result["microbatch"] = max(1, batch // 2)
    else:
        return None
    return result


def deferred_models(work):
    path = Path(work) / "deferred_models.json"
    return read_json(path).get("models", {}) if path.exists() else {}


def active_models(work):
    deferred = deferred_models(work)
    return [name for name in MODEL_IDS if name not in deferred]


def defer_model(work, name, reason, stage):
    if name not in MODEL_IDS: raise ValueError("Unknown deferred model")
    values = deferred_models(work)
    previous = values.get(name, {})
    values[name] = {"status": "deferred_resource", "reason": str(reason), "stage": stage,
                    "updated": timestamp(), "planned_runs": 12, "previous": previous or None,
                    "rule": "Do not delete results or count as completed; remaining models continue; remote completion must be imported"}
    write_json(Path(work) / "deferred_models.json", {"models": values})
    print("DEFERRED_RESOURCE:", name, "retained as12 pending runs; continuing other models", flush=True)


def sha(path):
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def digest(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False,
                                     separators=(",", ":")).encode()).hexdigest()


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def timestamp():
    return datetime.now(timezone.utc).isoformat()


def stable_rng(*parts):
    return np.random.default_rng(int(digest(parts)[:16], 16))


def script_hashes():
    sources = list(HERE.glob("*.py")) + [HERE / "requirements.txt", HERE / "run_local.ps1"]
    return {p.name: sha(p) for p in sorted(sources)}


def seed_all(seed):
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def resource_limits():
    def read(path):
        try: return Path(path).read_text().strip()
        except OSError: return None
    affinity = len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else (os.cpu_count() or 1)
    raw = {key: read("/sys/fs/cgroup/"+key) for key in ["cpu.max", "memory.max", "memory.current", "cpuset.cpus.effective"]}
    quota = None
    if raw["cpu.max"] and raw["cpu.max"].split()[0] != "max":
        q, period = map(int, raw["cpu.max"].split()); quota = q/period
    else:
        q, period = read("/sys/fs/cgroup/cpu/cpu.cfs_quota_us"), read("/sys/fs/cgroup/cpu/cpu.cfs_period_us")
        if q and period and int(q) > 0: quota = int(q)/int(period)
    effective = min(affinity, max(1, math.floor(quota))) if quota is not None else affinity
    available = None
    total_ram = None
    if os.name == "nt":
        import psutil
        memory = psutil.virtual_memory()
        available, total_ram = memory.available, memory.total
        try: affinity = len(psutil.Process().cpu_affinity()); effective = affinity
        except (AttributeError, psutil.Error): pass
    meminfo = read("/proc/meminfo")
    if meminfo:
        values = {line.split(":")[0]: int(line.split()[1])*1024 for line in meminfo.splitlines() if len(line.split()) >= 2 and line.split()[1].isdigit()}
        available = values.get("MemAvailable")
    if raw["memory.max"] and raw["memory.max"].isdigit():
        remaining = max(0, int(raw["memory.max"])-int(raw["memory.current"] or 0))
        available = min(available, remaining) if available is not None else remaining
    shm = shutil.disk_usage("/dev/shm") if Path("/dev/shm").exists() else None
    return {"host_logical_cpus": os.cpu_count(), "affinity_cpus": affinity, "cpu_quota": quota,
            "effective_cpus": effective, "available_ram_bytes": available, "total_ram_bytes": total_ram, "cgroup": raw,
            "shm_total_bytes": shm.total if shm else None, "shm_free_bytes": shm.free if shm else None}


def vram_budget(p, device):
    free, total = torch.cuda.mem_get_info(device)
    cfg = p.get("runtime", {})
    return int(max(0, min(total*cfg.get("vram_fraction", .85),
        free+torch.cuda.memory_reserved(device)-cfg.get("vram_reserve_gib", 1.)*1024**3)))


def runtime_spec(p, name):
    spec = p.get("models", {}).get(name, {})
    return {"workers": spec.get("workers", p.get("workers", 0)),
            "val_workers": spec.get("val_workers", 0),
            "cpu_threads": spec.get("cpu_threads", p.get("runtime", {}).get("cpu_threads", min(4, resource_limits()["effective_cpus"]))),
            "ram_cache": spec.get("ram_cache", p.get("loader", {}).get("ram_cache", False))}


def shm_estimate(batch, workers, size, prefetch=2, uint8_ipc=False):
    # Conservative queue + active-batch allowance; actual availability is checked again by doctor.
    return int((workers*prefetch+2)*batch*3*size*size*(1 if uint8_ipc else 4)*1.25) if workers else 0


def setup_device(device, p=None, spec=None):
    if int(os.environ.get("WORLD_SIZE", "1")) != 1:
        raise RuntimeError("Only single GPU is supported: no sampler padding or DDP")
    cfg = (p or {}).get("runtime", {})
    threads = (spec or {}).get("cpu_threads", cfg.get("cpu_threads", min(4, resource_limits()["effective_cpus"])))
    if not 1 <= threads <= resource_limits()["effective_cpus"]:
        raise ValueError("CPU threads exceed the effective CPU allocation")
    torch.set_num_threads(threads)
    torch.backends.cudnn.benchmark = cfg.get("cudnn_benchmark", False)
    torch.backends.cudnn.deterministic = True
    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cudnn.allow_tf32 = False
    # Some native matching/backward operators do not have deterministic CUDA
    # implementations. Record warnings instead of falsely promising bit identity.
    torch.use_deterministic_algorithms(True, warn_only=True)
    d = torch.device(device)
    if d.type == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CUDA unavailable; formal training will not silently use CPU")
    if d.type == "cuda":
        # WDDM may page oversized CUDA allocations into slow shared host memory.
        # Enforce the tested budget in PyTorch's allocator before model creation.
        budget = vram_budget(p or {}, d)
        if budget <= 0: raise ResourceUnavailableError("No CUDA allocation budget after reserving display/OS headroom")
        total = torch.cuda.get_device_properties(d).total_memory
        torch.cuda.set_per_process_memory_fraction(budget/total, d)
    return d


def read_labels(path, width, height):
    rows = []
    for line in Path(path).read_text(encoding="utf-8-sig").splitlines():
        if not line.strip():
            continue
        a = list(map(float, line.split()))
        if len(a) != 5 or not all(math.isfinite(x) for x in a):
            raise ValueError(f"Invalid YOLO row: {path}: {line}")
        c, x, y, w, h = a
        if c != int(c) or not 0 <= c < 5 or not (0 < w <= 1 and 0 < h <= 1):
            raise ValueError(f"Invalid class/size: {path}")
        box = [(x-w/2)*width, (y-h/2)*height, (x+w/2)*width, (y+h/2)*height]
        if min(box[:2]) < -0.02 or box[2] > width+0.02 or box[3] > height+0.02:
            raise ValueError(f"Out-of-image annotation: {path}: {box}")
        rows.append([int(c), *box])
    return rows


def scan_dataset(root):
    root = Path(root).resolve()
    if (root / "classes.txt").read_text(encoding="utf-8-sig").split() != NAMES:
        raise ValueError("classes.txt order is not the audited five-class definition")
    meta = {}
    for filename in ["split_manifest.csv", "supplement_manifest.csv"]:
        with (root / filename).open(encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                name = row["new_name"]
                if name in meta and (meta[name]["split"], meta[name]["light"]) != (row["split"], row["light"]):
                    raise ValueError(f"Conflicting manifest: {name}")
                meta[name] = row
    train_file = root / "train_real.txt"
    train = []
    for line in train_file.read_text(encoding="utf-8-sig").splitlines():
        if line.strip():
            # The authoritative current list is relative to dataset, never to cwd.
            p = (root / line.strip().replace("\\", "/")).resolve()
            if root not in p.parents:
                raise ValueError("train_real.txt escapes dataset root")
            train.append(p)
    image_lists = {"train": train}
    for split in ["val", "test"]:
        image_lists[split] = sorted(p for p in (root / "images" / split).iterdir()
                                    if p.suffix.lower() in {".jpg", ".jpeg", ".png"})
    records, counts = [], {}
    for split, images in image_lists.items():
        if len(images) != len(set(images)):
            raise ValueError(f"Repeated original ID: {split}")
        actual = {p.resolve() for p in (root / "images" / split).iterdir()
                  if p.suffix.lower() in {".jpg", ".jpeg", ".png"}}
        if set(images) != actual:
            raise ValueError(f"Actual image folder and authoritative split disagree: {split}")
        classes, backgrounds, lights = [0]*5, 0, {"day": 0, "night": 0}
        for image in sorted(images):
            row = meta.get(image.name)
            if row is None or row["split"] != split or row["light"] not in lights:
                raise ValueError(f"Missing/incorrect manifest light or split: {image}")
            label = root / "labels" / split / (image.stem + ".txt")
            # PNG verify must precede operations such as getexif that can read
            # the stream. Reopen for a complete pixel decode and metadata.
            with Image.open(image) as im:
                im.verify()
            with Image.open(image) as im:
                im.load()
                if im.getexif().get(274, 1) != 1:
                    raise ValueError("EXIF rotation requires explicit annotation audit")
                width, height = im.size
            boxes = read_labels(label, width, height)
            for box in boxes:
                classes[box[0]] += 1
            backgrounds += not bool(boxes)
            lights[row["light"]] += 1
            records.append({"id": len(records)+1, "name": image.name, "split": split,
                            "light": row["light"], "image": image.relative_to(root).as_posix(),
                            "label": label.relative_to(root).as_posix(), "width": width, "height": height,
                            "boxes": boxes, "image_sha256": sha(image), "label_sha256": sha(label)})
        counts[split] = {"images": len(images), "background": backgrounds, "classes": classes, "light": lights}
    expected = {"train": (2748, 488, 478), "val": (604, 105, 105), "test": (587, 104, 103)}
    for split, (n, bg, cls) in expected.items():
        if (counts[split]["images"], counts[split]["background"], counts[split]["classes"]) != (n, bg, [cls]*5):
            raise ValueError(f"Dataset is not the audited five-class version: {counts}")
    if counts["train"]["light"] != {"day": 1864, "night": 884}:
        raise ValueError("Training day/night counts changed")
    # Portable identity: no machine-dependent absolute paths.
    return {"records": records, "counts": counts, "fingerprint": digest(records),
            "source_group_warning": "public_supplement is a batch label, not verified public provenance"}


def init(args):
    work, root = Path(args.work).resolve(), Path(args.data).resolve()
    if work == root or root in work.parents or work in root.parents:
        raise ValueError("Work and dataset directories must be disjoint")
    data = scan_dataset(root)
    work.mkdir(parents=True, exist_ok=True)
    if (work / "dataset.json").exists() and read_json(work / "dataset.json")["fingerprint"] != data["fingerprint"]:
        raise ValueError("Existing work directory belongs to another dataset")
    write_json(work / "dataset.json", data)
    write_json(work / "location.json", {"dataset_root": str(root)})
    if not (work / "protocol.json").exists():
        models = {}
        for name in MODEL_IDS:
            models[name] = {"microbatch": 4 if name in YOLO_IDS else 1,
                            "eval_batch": 1,
                            "optimizer": "AdamW" if name in TRANSFORMER_IDS else "SGD",
                            "lr": 0.01 if name in YOLO_IDS else (0.0001 if name in TRANSFORMER_IDS else 0.005),
                            "weight_decay": 0.0001 if name in TRANSFORMER_IDS else 0.0005}
        p = {"version": VERSION, "data_fingerprint": data["fingerprint"], "epochs": 1000,
             "size": 640, "target_batch": 32, "seeds": [17, 42, 2026], "seed_order": [42, 17, 2026],
             "arms": ARMS, "models": models, "workers": 0, "amp": True, "ema": True,
             "runtime": {"cpu_threads": min(2, resource_limits()["effective_cpus"]), "cudnn_benchmark": True,
                         "vram_fraction": 0.85, "vram_reserve_gib": 1.0, "ram_reserve_gib": 4.0,
                         "profile_budget_fraction": 0.9},
             "warmup_epochs": 3, "min_lr_ratio": 0.01, "clip_grad": 10.0,
             "loss_schedule_epochs": 100,
             "plateau": {"factor": 0.5, "patience": 15, "cooldown": 20, "threshold": 0.001},
             "early_stop": {"enabled": True, "patience": 30, "min_epoch": 0, "min_delta": 0.001, "lr_drop_grace": 10},
             "local_revision": LOCAL_REVISION,
             "execution": {"resource_fail_policy": "defer_model", "allow_remote_training": True},
             "base_selection": {"ap_tolerance": 0.005, "max_latency_ms": None,
                                "rule": "feasible A0 three-seed val AP band; lowest median FP32 batch1 latency; model order breaks exact ties"},
             "loader": {"persistent_workers": True, "ram_cache": True, "prefetch_factor": 1, "uint8_ipc": True},
             "augment": {"operations": ["brightness", "contrast", "gamma"],
                         "day_amplitude": 0.10, "night_amplitude": 0.05, "fraction": 0.5},
             "evaluation": {"conf_min": 0.001, "stored_candidates": 300, "coco_maxDets": [1, 10, 100],
                            "match_iou": 0.5, "threshold_grid": [i/100 for i in range(101)]},
             "font_family": "DejaVu Sans", "font_size": 9, "figure_dpi": 600,
             "checkpoint_milestones": [100, 300, 600, 1000]}
        write_json(work / "protocol.json", p)
    print(json.dumps(data["counts"], ensure_ascii=False, indent=2), flush=True)
    print("Initialized", work, "portable fingerprint", data["fingerprint"], flush=True)


def download(url, destination):
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.is_file():
        return
    tmp = destination.with_suffix(destination.suffix + ".download")
    print("Download", url, flush=True)
    request = urllib.request.Request(url, headers={"User-Agent": "mine-research-baselines/1"})
    with urllib.request.urlopen(request, timeout=60) as src, tmp.open("wb") as dst:
        shutil.copyfileobj(src, dst)
    os.replace(tmp, destination)


def assets(args):
    work = Path(args.work).resolve()
    a = work / "assets"
    a.mkdir(parents=True, exist_ok=True)
    # Existing official files can be copied before running this command.
    for name in ["yolov8n.pt", "yolo11n.pt", "yolo26n.pt", "rtdetr-l.pt"]:
        download("https://github.com/ultralytics/assets/releases/download/v8.4.0/" + name, a / name)
    download("https://github.com/THU-MIG/yolov10/releases/download/v1.1/yolov10n.pt", a / "yolov10n.pt")
    download("https://storage.googleapis.com/rfdetr/small_coco/checkpoint_best_regular.pth", a / "rfdetr_s_coco.pth")
    download("https://github.com/Peterande/storage/releases/download/dfinev1.0/dfine_s_coco.pth", a / "dfine_s_coco.pth")
    archive = a / ("dfine-" + DFINE_COMMIT + ".zip")
    download("https://codeload.github.com/Peterande/D-FINE/zip/" + DFINE_COMMIT, archive)
    vendor = a / "D-FINE"
    if not vendor.exists():
        with zipfile.ZipFile(archive) as z:
            base = z.namelist()[0].split("/")[0]
            for info in z.infolist():
                relative = Path(*Path(info.filename).parts[1:])
                target = (vendor / relative).resolve()
                if target != vendor.resolve() and vendor.resolve() not in target.parents:
                    raise ValueError("Unsafe source archive path")
                if info.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                else:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with z.open(info) as src, target.open("wb") as dst:
                        shutil.copyfileobj(src, dst)
    archive_rf = a / ("rfdetr-" + RFDETR_COMMIT + ".zip")
    download("https://codeload.github.com/roboflow/rf-detr/zip/" + RFDETR_COMMIT, archive_rf)
    if not (a / "RF-DETR").exists():
        with zipfile.ZipFile(archive_rf) as z:
            for info in z.infolist():
                relative = Path(*Path(info.filename).parts[1:])
                target = (a / "RF-DETR" / relative).resolve()
                if target != (a / "RF-DETR").resolve() and (a / "RF-DETR").resolve() not in target.parents:
                    raise ValueError("Unsafe RF-DETR archive path")
                if info.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                else:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with z.open(info) as src, target.open("wb") as dst:
                        shutil.copyfileobj(src, dst)
    os.environ["TORCH_HOME"] = str(a / "torch")
    from torchvision.models.detection import FasterRCNN_ResNet50_FPN_V2_Weights, RetinaNet_ResNet50_FPN_V2_Weights
    for w in [FasterRCNN_ResNet50_FPN_V2_Weights.COCO_V1, RetinaNet_ResNet50_FPN_V2_Weights.COCO_V1]:
        torch.hub.load_state_dict_from_url(w.url, model_dir=str(a / "torch/hub/checkpoints"),
                                            map_location="cpu", check_hash=True)
    write_json(a / "assets.json", {"dfine_commit": DFINE_COMMIT, "rfdetr_commit": RFDETR_COMMIT,
               "pretraining_groups": {name: "extra_data_DINOv2_Objects365_COCO" if name == "rfdetr_s" else "COCO_detection_weights" for name in MODEL_IDS},
               "files": {p.relative_to(a).as_posix(): sha(p) for p in sorted(a.rglob("*"))
                         if p.is_file() and p.name != "assets.json" and "__pycache__" not in p.parts}})
    print("Official assets cached; no training performed", flush=True)


def photo(rgb, operation, factor):
    x = np.asarray(rgb, dtype=np.uint8).astype(np.float32) / 255.0
    factor = float(factor)
    if operation == 0:
        y = x * factor
    elif operation == 1:
        # A single scalar mean preserves chromatic relationships.
        y = (x - x.mean()) * factor + x.mean()
    elif operation == 2:
        y = np.power(x, factor)
    else:
        raise ValueError(operation)
    return np.rint(np.clip(y, 0, 1) * 255).astype(np.uint8)


def make_schedule(records, protocol, seed):
    n, epochs = len(records), protocol["epochs"]
    off_op = np.zeros(n, np.uint8)
    off_value = np.zeros(n, np.float32)
    for i, r in enumerate(records):
        rng = stable_rng(RNG_NAMESPACE, "offline", seed, r["id"])
        amp = protocol["augment"][r["light"] + "_amplitude"]
        off_op[i], off_value[i] = rng.integers(3), rng.uniform(1-amp, 1+amp)
    mask = np.zeros((epochs, n), bool)
    order = np.zeros((epochs, n), np.int32)
    on_op = np.zeros((epochs, n), np.uint8)
    on_value = np.zeros((epochs, n), np.float32)
    for epoch in range(epochs):
        order[epoch] = stable_rng(RNG_NAMESPACE, "order", seed, epoch).permutation(n)
        for light in ["day", "night"]:
            ids = np.array([i for i, r in enumerate(records) if r["light"] == light], dtype=int)
            selected = stable_rng(RNG_NAMESPACE, "mask", seed, epoch, light).choice(
                ids, size=int(len(ids) * protocol["augment"]["fraction"]), replace=False)
            mask[epoch, selected] = True
        for i, r in enumerate(records):
            rng = stable_rng(RNG_NAMESPACE, "online", seed, epoch, r["id"])
            amp = protocol["augment"][r["light"] + "_amplitude"]
            on_op[epoch, i], on_value[epoch, i] = rng.integers(3), rng.uniform(1-amp, 1+amp)
    return dict(off_op=off_op, off_value=off_value, mask=mask, order=order, on_op=on_op, on_value=on_value)


def load_work(work):
    work = Path(work).resolve()
    p, data = read_json(work / "protocol.json"), read_json(work / "dataset.json")
    if digest(data["records"]) != data["fingerprint"]:
        raise ValueError("Stored dataset records were changed without a new audit")
    if p["data_fingerprint"] != data["fingerprint"]:
        raise ValueError("Protocol/data mismatch")
    root = Path(read_json(work / "location.json")["dataset_root"])
    return work, p, data, root


def prepare(args):
    work, p, data, root = load_work(args.work)
    train = [r for r in data["records"] if r["split"] == "train"]
    seeds = args.seeds or p["seed_order"]
    for seed in seeds:
        folder = work / "augmentation" / f"seed{seed}"
        folder.mkdir(parents=True, exist_ok=True)
        missing_bytes = sum(r["width"]*r["height"]*3 for r in train
                            if not (folder / "images" / (str(r["id"])+".png")).exists())
        ensure_disk_space(work, int(missing_bytes*1.1)+128*1024**2, "offline PNG/schedule preparation")
        definition = {"seed": seed, "augment": p["augment"], "epochs": p["epochs"],
                      "data": data["fingerprint"], "version": VERSION}
        if (folder / "definition.json").exists() and read_json(folder / "definition.json") != definition:
            raise ValueError("Augmentation already generated with another recipe; use a new work directory")
        write_json(folder / "definition.json", definition)
        schedule = make_schedule(train, p, seed)
        np.savez_compressed(folder / "schedule.npz", **schedule)
        hashes = {}
        for i, r in enumerate(train):
            destination = folder / "images" / (str(r["id"]) + ".png")
            destination.parent.mkdir(exist_ok=True)
            with Image.open(root / r["image"]) as im:
                expected = photo(im.convert("RGB"), schedule["off_op"][i], schedule["off_value"][i])
            if destination.exists():
                with Image.open(destination) as im:
                    if not np.array_equal(expected, np.array(im.convert("RGB"))):
                        raise ValueError(f"Corrupt or mismatched fixed variant: {destination}")
            else:
                tmp = destination.with_suffix(".tmp")
                Image.fromarray(expected).save(tmp, format="PNG")
                os.replace(tmp, destination)
            hashes[str(r["id"])] = sha(destination)
            if (i+1) % 500 == 0:
                print("Offline cache", seed, i+1, "/", len(train), flush=True)
        write_json(folder / "cache.json", {"definition": definition, "schedule_sha256": sha(folder / "schedule.npz"),
                                          "png_sha256": hashes})
    print("Prepared fixed PNGs and exact shared masks/order/two-stage parameters", flush=True)


def letterbox(rgb, boxes, size):
    image = Image.fromarray(np.asarray(rgb, dtype=np.uint8))
    w, h = image.size
    scale = min(size/w, size/h)
    nw, nh = round(w*scale), round(h*scale)
    left, top = (size-nw)//2, (size-nh)//2
    canvas = Image.new("RGB", (size, size), (114, 114, 114))
    canvas.paste(image.resize((nw, nh), Image.Resampling.BILINEAR), (left, top))
    # Use actual horizontal/vertical resize ratios, including rounding.
    geometry = (nw/w, nh/h, left, top, w, h)
    result = np.asarray(boxes, dtype=np.float32).reshape(-1, 4).copy()
    result[:, [0, 2]] = result[:, [0, 2]] * geometry[0] + left
    result[:, [1, 3]] = result[:, [1, 3]] * geometry[1] + top
    return np.array(canvas), result, geometry


def undo_boxes(boxes, geometry):
    sx, sy, left, top, w, h = geometry
    boxes = np.asarray(boxes, dtype=np.float32).reshape(-1, 4).copy()
    boxes[:, [0, 2]] = np.clip((boxes[:, [0, 2]] - left)/sx, 0, w)
    boxes[:, [1, 3]] = np.clip((boxes[:, [1, 3]] - top)/sy, 0, h)
    return boxes


class MineDataset(Dataset):
    def __init__(self, root, records, size, arm="A0", schedule=None, cache=None, epoch=0, uint8_ipc=False):
        self.root, self.records, self.size = Path(root), records, size
        self.arm, self.schedule, self.cache, self.epoch = arm, schedule, cache, epoch
        self.pixels = {}
        self.uint8_ipc = uint8_ipc

    def preload(self):
        paths = {self.root / r["image"] for r in self.records}
        if self.arm in ["Aoff", "Aboth"]:
            paths.update(Path(self.cache) / "images" / (str(r["id"])+".png") for r in self.records)
        required = sum(r["width"]*r["height"]*3 for r in self.records)*(2 if self.arm in ["Aoff", "Aboth"] else 1)
        available = resource_limits().get("available_ram_bytes")
        if available is not None and available-required < 4*1024**3:
            raise MemoryError("Not enough available host RAM for decoded cache plus4GiB reserve; use RAM cache off")
        for path in sorted(paths):
            with Image.open(path) as im:
                self.pixels[str(path)] = np.array(im.convert("RGB"))
        return sum(x.nbytes for x in self.pixels.values())

    def __len__(self):
        return len(self.records)

    def __getitem__(self, index):
        epoch = self.epoch
        if isinstance(index, tuple):
            epoch, index = index  # immutable epoch carried to persistent workers
        r = self.records[index]
        use = self.schedule is not None and self.schedule["mask"][epoch, index]
        path = (Path(self.cache) / "images" / (str(r["id"]) + ".png")) if use and self.arm in ["Aoff", "Aboth"] else self.root / r["image"]
        if str(path) in self.pixels:
            rgb = self.pixels[str(path)]
        else:
            with Image.open(path) as im:
                rgb = np.array(im.convert("RGB"))
        if use and self.arm in ["Aon", "Aboth"]:
            rgb = photo(rgb, self.schedule["on_op"][epoch, index], self.schedule["on_value"][epoch, index])
        rows = r["boxes"]
        boxes = [a[1:] for a in rows]
        rgb, boxes, geometry = letterbox(rgb, boxes, self.size)
        image = torch.from_numpy(rgb.transpose(2, 0, 1).copy())
        if not self.uint8_ipc: image = image.float() / 255
        target = {"boxes": torch.tensor(boxes), "labels": torch.tensor([a[0] for a in rows], dtype=torch.long),
                  "id": r["id"], "geometry": geometry}
        return image, target


def collate(samples):
    images, targets = zip(*samples)
    return torch.stack(images), list(targets)


def environment():
    import importlib.metadata as metadata
    packages = {}
    for name in ["torch", "torchvision", "ultralytics", "numpy", "Pillow", "scipy", "pycocotools", "matplotlib"]:
        try:
            packages[name] = metadata.version(name)
        except metadata.PackageNotFoundError:
            packages[name] = None
    all_names = sorted({d.metadata["Name"].lower().replace("_", "-") for d in metadata.distributions() if d.metadata["Name"]})
    full_lock = {name: metadata.version(name) for name in all_names}
    gpu = torch.cuda.is_available()
    driver = None
    if gpu:
        try:
            result = subprocess.run(["nvidia-smi", "--query-gpu=driver_version", "--format=csv,noheader"], capture_output=True, text=True, timeout=10)
            if result.returncode == 0: driver = result.stdout.strip().splitlines()[0]
        except (OSError, subprocess.SubprocessError): pass
    limits = resource_limits()
    return {"python": sys.version, "platform": platform.platform(), "packages": packages, "package_lock": full_lock,
            "cuda": torch.version.cuda, "gpu": torch.cuda.get_device_name(0) if gpu else None,
            "driver": driver, "cudnn": torch.backends.cudnn.version(),
            "gpu_total_bytes": torch.cuda.get_device_properties(0).total_memory if gpu else None,
            "effective_cpus": limits["effective_cpus"], "shm_total_bytes": limits["shm_total_bytes"],
            "thread_environment": {key: os.environ.get(key) for key in ["OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS"]}}


def hardware(args):
    work = Path(args.work).resolve(); work.mkdir(parents=True, exist_ok=True)
    usage = shutil.disk_usage(work)
    value = {"resources": resource_limits(), "environment": environment(),
             "work": str(work), "work_disk_total_bytes": usage.total, "work_disk_free_bytes": usage.free,
             "disk_note": "Capacity does not establish persistence; verify platform storage mount separately"}
    if torch.cuda.is_available():
        value["GPU_total_bytes"] = torch.cuda.get_device_properties(0).total_memory
        value["GPU_capability"] = list(torch.cuda.get_device_capability(0))
    write_json(work / "hardware.json", value)
    print(json.dumps(value, ensure_ascii=False, indent=2), flush=True)


def freeze(args):
    work, p, data, root = load_work(args.work)
    if (work / "frozen.json").exists():
        verify_frozen(work)
        return
    readiness = verify_ready(work, p, data)
    if p["version"] != VERSION or p["epochs"] != 1000 or p["arms"] != ARMS or list(p["models"]) != MODEL_IDS:
        raise ValueError("Formal v2 protocol requires nine models, four arms, max1000 epochs")
    if not p["early_stop"]["enabled"] or p.get("local_revision") != LOCAL_REVISION:
        raise ValueError("Run Continue or migrate-local before freezing the current local protocol")
    if p.get("execution", {}).get("resource_fail_policy") != "defer_model":
        raise ValueError("Run the updated Continue entry to declare resource deferral before freeze")
    if p["early_stop"] != {"enabled": True, "patience": 30, "min_epoch": 0, "min_delta": .001, "lr_drop_grace": 10}:
        raise ValueError("All 108 runs must share the predeclared validation-based early-stop rule")
    if p["seeds"] != [17, 42, 2026] or p["augment"]["fraction"] != 0.5:
        raise ValueError("Formal seed/mask definition changed")
    if p["augment"]["operations"] != ["brightness", "contrast", "gamma"]:
        raise ValueError("Operation names must match implemented photometric functions")
    doctor = read_json(work / "doctor.json")
    doctor_current = doctor.get("identity") == {"protocol_sha256": sha(work / "protocol.json"),
             "environment": environment(), "scripts": script_hashes()}
    if (not doctor_current and not readiness.get("audited_adoption")) or set(doctor.get("models", {})) != set(active_models(work)):
        raise ValueError("Run doctor for all nine models with this protocol/environment/source before freeze")
    now_data = scan_dataset(root)
    if now_data["fingerprint"] != data["fingerprint"]:
        raise ValueError("Dataset changed after init")
    for name, spec in p["models"].items():
        if not isinstance(spec["microbatch"], int) or spec["microbatch"] < 1 or p["target_batch"] % spec["microbatch"]:
            raise ValueError("microbatch must divide target_batch")
    asset = work / "assets/assets.json"
    if not asset.is_file():
        raise ValueError("Prepare official assets before freezing")
    cache_hash = {}
    for seed in p["seeds"]:
        folder = work / "augmentation" / f"seed{seed}"
        cache = read_json(folder / "cache.json")
        if cache["definition"] != {"seed": seed, "augment": p["augment"], "epochs": p["epochs"],
                                   "data": data["fingerprint"], "version": VERSION}:
            raise ValueError("Cache/protocol mismatch")
        cache_hash[str(seed)] = sha(folder / "cache.json")
    lock = {"protocol_sha256": sha(work / "protocol.json"), "data_fingerprint": data["fingerprint"], "environment": environment(),
            "dataset_manifest_sha256": sha(work / "dataset.json"),
            "scripts": script_hashes(), "assets_manifest_sha256": sha(asset), "cache_manifests": cache_hash}
    if (work / "frozen.json").exists() and read_json(work / "frozen.json") != lock:
        raise ValueError("Frozen study changed: use a new work directory/version")
    write_json(work / "frozen.json", lock)
    print("Frozen 108-run study", digest(lock), flush=True)


def verify_frozen(work, remote_model=None):
    work, p, data, root = load_work(work)
    lock = read_json(work / "frozen.json")
    remote_allowed = remote_model in MODEL_IDS and p.get("execution", {}).get("allow_remote_training", False) and remote_model in deferred_models(work)
    if remote_model is not None and not remote_allowed:
        raise ValueError("Remote execution must name one explicitly deferred model")
    if remote_allowed:
        actual = environment().get("package_lock", {})
        expected = lock["environment"].get("package_lock", {})
        for package in ["torch", "torchvision", "ultralytics", "numpy", "pillow", "scipy", "transformers", "timm", "peft", "pycocotools", "faster-coco-eval"]:
            if actual.get(package) != expected.get(package):
                raise ValueError("Remote core dependency differs from frozen reference: " + package)
    if environment() != lock["environment"] and not remote_allowed:
        raise ValueError("Python/packages/CUDA/GPU environment differs from the frozen study")
    if data["fingerprint"] != lock["data_fingerprint"] or sha(work / "dataset.json") != lock["dataset_manifest_sha256"]:
        raise ValueError("Dataset records differ from the frozen study")
    if sha(work / "protocol.json") != lock["protocol_sha256"]:
        raise ValueError("Protocol changed since freeze")
    current_scripts = script_hashes()
    if current_scripts != lock["scripts"]:
        amendment_path = work / "source_amendment.json"
        amendment = read_json(amendment_path) if amendment_path.exists() else {}
        if not (amendment.get("type") == "initialization_order_fix_v1"
                and amendment.get("study") == digest(lock)
                and amendment.get("original_scripts") == lock["scripts"]
                and amendment.get("approved_scripts") == current_scripts
                and amendment.get("protocol_sha256") == lock["protocol_sha256"]
                and amendment.get("data_manifest_sha256") == lock["dataset_manifest_sha256"]
                and amendment.get("assets_manifest_sha256") == lock["assets_manifest_sha256"]):
            raise ValueError("Source changed without an exact audited amendment; original freeze remains authoritative")
    assets_manifest = read_json(work / "assets/assets.json")
    if sha(work / "assets/assets.json") != lock["assets_manifest_sha256"]:
        raise ValueError("Asset manifest changed")
    for rel, value in assets_manifest["files"].items():
        if sha(work / "assets" / rel) != value:
            raise ValueError("Changed source/pretrained asset: " + rel)
    for seed in p["seeds"]:
        folder = work / "augmentation" / f"seed{seed}"
        if sha(folder / "cache.json") != lock["cache_manifests"][str(seed)]:
            raise ValueError("Cache manifest changed")
        cache = read_json(folder / "cache.json")
        if sha(folder / "schedule.npz") != cache["schedule_sha256"]:
            raise ValueError("Sampling/augmentation parameters changed")
        for rid, value in cache["png_sha256"].items():
            if sha(folder / "images" / (rid + ".png")) != value:
                raise ValueError("Fixed variant changed: " + rid)
    # Rehash original inputs at queue start; training never scans augment folders.
    if scan_dataset(root)["fingerprint"] != data["fingerprint"]:
        raise ValueError("Original data changed")
    return work, p, data, root, digest(lock)


def rng_state():
    return {"python": random.getstate(), "numpy": np.random.get_state(), "torch": torch.get_rng_state(),
            "cuda": torch.cuda.get_rng_state_all() if torch.cuda.is_available() else None}


def restore_rng(state):
    random.setstate(state["python"])
    np.random.set_state(state["numpy"])
    torch.set_rng_state(state["torch"])
    if state["cuda"] is not None and torch.cuda.is_available():
        torch.cuda.set_rng_state_all(state["cuda"])


def save_checkpoint(path, value):
    tmp = Path(path).with_suffix(".tmp")
    torch.save(value, tmp)
    os.replace(tmp, path)


def ensure_disk_space(path, required, operation):
    free = shutil.disk_usage(path).free
    if free < required:
        raise OSError(28, f"Insufficient disk for {operation}: free={free/1024**3:.2f} GiB, "
                      f"required reserve={required/1024**3:.2f} GiB. Existing committed checkpoints remain authoritative.")


def save_npz(path, **values):
    path = Path(path)
    tmp = path.with_name(path.name + ".tmp")
    with tmp.open("wb") as f:
        np.savez_compressed(f, **values)
    os.replace(tmp, path)


BEST_FILES = ["best.pt", "val_metrics.json", "val_predictions.jsonl.gz", "val_curves.npz"]


def artifact_hashes(folder, files):
    return {name: sha(Path(folder) / name) for name in files}


def manifest_valid(folder, filename, identity=None):
    try:
        manifest = read_json(Path(folder) / filename)
        if identity is not None and manifest["identity"] != identity:
            return False
        return bool(manifest["artifacts"]) and all(sha(Path(folder) / name) == value
                                      for name, value in manifest["artifacts"].items())
    except (FileNotFoundError, KeyError, json.JSONDecodeError):
        return False


class EpochSampler:
    def __init__(self):
        self.keys = []
    def set_epoch(self, epoch, order):
        self.keys = [(epoch, int(i)) for i in order]
    def __iter__(self):
        return iter(self.keys)
    def __len__(self):
        return len(self.keys)


def make_loader(dataset, batch, workers, order=None, seed=0, persistent=False, prefetch=2):
    if workers < 0: raise ValueError("workers must be nonnegative")
    free = resource_limits()["shm_free_bytes"]
    required = shm_estimate(batch, workers, dataset.size, prefetch, dataset.uint8_ipc)
    if free is not None and required > .8*free:
        raise ResourceUnavailableError(f"Insufficient shared memory: estimated {required} bytes; reduce workers before freezing")
    generator = torch.Generator().manual_seed(seed)
    return DataLoader(dataset, batch_size=batch, shuffle=False, sampler=order, num_workers=workers,
                      drop_last=False, collate_fn=collate, pin_memory=torch.cuda.is_available(),
                      persistent_workers=bool(workers and persistent), generator=generator,
                      **({"prefetch_factor": prefetch} if workers else {}))


class AdaptiveSchedule:
    """Cap-independent warmup/plateau/stop state. Epoch numbers are one-based."""
    def __init__(self, optimizer, p):
        self.optimizer, self.p = optimizer, p
        self.base_lrs = [g["lr"] for g in optimizer.param_groups]
        cfg = p.get("plateau", {"factor": .5, "patience": 15, "cooldown": 20, "threshold": .001})
        self.scheduler = torch.optim.lr_scheduler.ReduceLROnPlateau(optimizer, mode="max",
            threshold_mode="abs", min_lr=[v*p["min_lr_ratio"] for v in self.base_lrs], **cfg)
        self.last_drop = 0

    def begin(self, epoch):
        if epoch <= self.p["warmup_epochs"]:
            for group, lr in zip(self.optimizer.param_groups, self.base_lrs):
                group["lr"] = lr*epoch/self.p["warmup_epochs"]
        return [g["lr"] for g in self.optimizer.param_groups]

    def end(self, epoch, score, bad):
        before = [g["lr"] for g in self.optimizer.param_groups]
        if epoch >= self.p["warmup_epochs"]:
            self.scheduler.step(score)
        after = [g["lr"] for g in self.optimizer.param_groups]
        if any(a < b for a, b in zip(after, before)):
            self.last_drop = epoch
        es = self.p["early_stop"]
        return bool(es["enabled"] and epoch >= max(es.get("min_epoch", 0), self.p["warmup_epochs"]) and bad >= es["patience"]
                    and epoch-self.last_drop >= es.get("lr_drop_grace", 20))

    def get_last_lr(self):
        return [g["lr"] for g in self.optimizer.param_groups]

    def state_dict(self):
        return {"plateau": self.scheduler.state_dict(), "base_lrs": self.base_lrs, "last_drop": self.last_drop}

    def load_state_dict(self, state):
        self.scheduler.load_state_dict(state["plateau"])
        self.base_lrs, self.last_drop = state["base_lrs"], state["last_drop"]


def move_targets(targets, device):
    return [{k: v.to(device) if isinstance(v, torch.Tensor) else v for k, v in t.items()} for t in targets]


def reduced_loss_values(items):
    # Retain every native scalar, with one device-to-host copy instead of one per term.
    if not items: return {}
    values = torch.stack([v.detach().reshape(()) for v in items.values()]).cpu().tolist()
    return dict(zip(items, values))


def paired_initial_state(adapter, work, name, seed, study):
    """Verify old epoch0 reference and retain exact weights+RNG for paired arms.

    Existing reference hashes are never overwritten to make a mismatch pass.
    A valid cached state may restore the exact reference; architecture, study,
    payload and tensor hash must all match before training can start.
    """
    folder = Path(work)/"initializations"
    folder.mkdir(parents=True,exist_ok=True)
    reference = folder/f"{name}_seed{seed}.json"
    state_path = folder/f"{name}_seed{seed}_initial.pt"
    manifest_path = folder/f"{name}_seed{seed}_initial_manifest.json"
    observed = tensor_hash(adapter.model)
    expected = read_json(reference)["tensor_sha256"] if reference.exists() else observed
    if not reference.exists(): write_json(reference,{"tensor_sha256":expected})
    structure = digest([(key,type(module).__module__,type(module).__qualname__)
                        for key,module in adapter.model.named_modules()])
    if state_path.exists():
        if manifest_path.exists() and sha(state_path) != read_json(manifest_path)["checkpoint_sha256"]:
            raise ValueError("Canonical initialization cache is corrupted: " + str(state_path))
        cached = torch.load(state_path,map_location="cpu",weights_only=False)
        if (cached.get("study"),cached.get("name"),cached.get("seed"),cached.get("tensor_sha256"),cached.get("structure")) != (study,name,seed,expected,structure):
            raise ValueError("Canonical initialization belongs to another study/model/structure")
        adapter.model.load_state_dict(cached["state_dict"],strict=True)
        observed = tensor_hash(adapter.model)
        if observed != expected: raise ValueError("Canonical epoch0 state does not match original paired reference")
        restore_rng(cached["rng_after_initialization"])
        del cached
    elif observed != expected:
        report = {"model":name,"seed":seed,"study":study,"expected":expected,"observed":observed,
                  "constructor_legacy":adapter.load_report.get("constructor_legacy"),
                  "action":"Stopped before optimizer/data; original reference kept; no result discarded"}
        write_json(folder/"mismatches"/(f"{name}_seed{seed}_"+timestamp().replace(":","")+".json"),report)
        raise ValueError(f"Paired initialization mismatch for {name}/seed{seed}; expected={expected}, observed={observed}; original reference preserved")
    else:
        required = sum(value.numel()*value.element_size() for value in adapter.model.state_dict().values())*2+256*1024**2
        ensure_disk_space(work,required,"canonical paired epoch0 state")
        state = {key:value.detach().cpu().clone() for key,value in adapter.model.state_dict().items()}
        save_checkpoint(state_path,{"study":study,"name":name,"seed":seed,"tensor_sha256":expected,
            "structure":structure,"state_dict":state,"rng_after_initialization":rng_state(),
            "scope":"Canonical epoch0, not trained weights; exact original paired hash required"})
        del state
    if not reference.exists(): write_json(reference,{"tensor_sha256":expected})
    if not manifest_path.exists():
        write_json(manifest_path,{"study":study,"model":name,"seed":seed,"tensor_sha256":expected,
            "checkpoint_sha256":sha(state_path),"structure":structure,"created":timestamp(),
            "constructor_legacy":adapter.load_report.get("constructor_legacy")})
    return expected


def train_one(work, p, data, root, lock_id, name, arm, seed, device, assets_root=None, augmentation_root=None, control_root=None):
    from analysis_outputs import evaluate_predictions, infer_dataset, save_predictions, evaluation_loader
    invocation_start = time.perf_counter()
    run = work / "runs" / f"{name}_{arm}_seed{seed}"
    run.mkdir(parents=True, exist_ok=True)
    spec = p["models"][name]
    runtime = runtime_spec(p, name)
    device = setup_device(str(device), p, runtime)
    seed_all(seed)
    adapter = Adapter(name, Path(assets_root) if assets_root is not None else work / "assets", device, p.get("loss_schedule_epochs", 100), p["size"])
    initial_hash = paired_initial_state(adapter,work,name,seed,lock_id)
    optimizer = adapter.optimizer(spec)
    model_bytes = sum(t.numel()*t.element_size() for t in adapter.model.state_dict().values())
    scheduler = AdaptiveSchedule(optimizer, p)
    amp = p["amp"] and device.type == "cuda"
    scaler = torch.amp.GradScaler("cuda", enabled=amp, init_scale=128.0)
    ema = copy.deepcopy(adapter.model).eval() if p["ema"] else None
    if ema is not None:
        ema.requires_grad_(False)
    train = [r for r in data["records"] if r["split"] == "train"]
    val = [r for r in data["records"] if r["split"] == "val"]
    cache = (Path(augmentation_root) if augmentation_root is not None else work / "augmentation") / f"seed{seed}"
    schedule = dict(np.load(cache / "schedule.npz"))
    ds = MineDataset(root, train, p["size"], arm, schedule, cache,
                     uint8_ipc=p.get("loader", {}).get("uint8_ipc", False))
    loader_cfg = p.get("loader", {})
    if runtime["ram_cache"]:
        if os.name == "nt" and runtime["workers"]:
            raise ValueError("RAM cache with spawned Windows workers duplicates memory; use Linux fork or workers=0")
        print("Read-only decoded pixel cache bytes", ds.preload(), flush=True)
    sampler = EpochSampler()
    loader = make_loader(ds, spec["microbatch"], runtime["workers"], sampler, seed,
                         loader_cfg.get("persistent_workers", False), loader_cfg.get("prefetch_factor", 2))
    val_loader = evaluation_loader(root, val, p, name, runtime["val_workers"])
    history, best, bad, start, updates, seen, elapsed = [], -1., 0, 0, 0, 0, 0.
    early_stop_best = -1.
    best_state, best_epoch, committed_best_hashes = None, 0, {}
    resume_terminal = False
    resume_path = run / "last_resume.pt"
    provenance = {"study": lock_id, "model": name, "arm": arm, "seed": seed,
                  "initial_tensor_sha256": initial_hash, "recipe": spec, "environment": environment(),
                  "pretrained_load": adapter.load_report, "weights_selected_on": "val_AP50_95_EMA" if ema else "val_AP50_95",
                  "runtime": runtime, "uint8_ipc": loader_cfg.get("uint8_ipc", False),
                  "resume_scope": "epoch boundary; uncommitted partial epoch is rolled back",
                  "loss_normalization": "YOLO batch-scaled loss divided by microbatch; others native reduced loss; sample-weighted accumulation"}
    if (run / "provenance.json").exists():
        old = read_json(run / "provenance.json")
        for key in ["study", "model", "arm", "seed", "initial_tensor_sha256", "recipe", "environment"]:
            if old[key] != provenance[key]:
                raise ValueError(f"Resume provenance changed: {key}")
    else:
        write_json(run / "provenance.json", provenance)
    if resume_path.exists():
        ckpt = torch.load(resume_path, map_location="cpu", weights_only=False)
        if ckpt["study"] != lock_id:
            raise ValueError("Checkpoint belongs to another frozen study")
        adapter.model.load_state_dict(ckpt["model"])
        if ema is not None:
            ema.load_state_dict(ckpt["ema"])
        optimizer.load_state_dict(ckpt["optimizer"])
        scheduler.load_state_dict(ckpt["scheduler"])
        scaler.load_state_dict(ckpt["scaler"])
        adapter.restore_loss_state(ckpt["criterion"])
        history, best, bad = ckpt["history"], ckpt["best"], ckpt["bad_epochs"]
        early_stop_best = ckpt["early_stop_best"]
        best_state, best_epoch = ckpt["best_model"], ckpt["best_epoch"]
        committed_best_hashes = ckpt["best_artifacts"]
        start, updates, seen, elapsed = ckpt["next_epoch"], ckpt["updates"], ckpt["image_visits"], ckpt["elapsed_seconds"]
        restore_rng(ckpt["rng"])
        # Repair an interrupted write after the last atomic epoch commit.
        write_json(run / "history.json", history)
        if best_state is not None and any(not (run / name).is_file() or sha(run / name) != value
                                          for name, value in committed_best_hashes.items()):
            save_checkpoint(run / "best.pt", {"model": best_state, "study": lock_id,
                            "epoch": best_epoch, "AP50_95": best, "is_ema": ema is not None})
            view = ema if ema is not None else adapter.model
            view.load_state_dict(best_state)
            view.eval()
            preds = infer_dataset(adapter, view, root, val, p, device, loader=val_loader)
            repaired, arrays = evaluate_predictions(val, preds, p, extended=True)
            repaired["best_epoch"] = best_epoch
            save_predictions(run / "val_predictions.jsonl.gz", preds)
            write_json(run / "val_metrics.json", repaired)
            save_npz(run / "val_curves.npz", **arrays)
            view.load_state_dict(ckpt["ema"] if ema is not None else ckpt["model"])
            restore_rng(ckpt["rng"])
            committed_best_hashes = artifact_hashes(run, BEST_FILES)
        resume_terminal = bool(ckpt.get("early_stopped", False))
        del ckpt  # Release CPU copies of restored model/EMA/optimizer tensors; retained state has its own references.
    previous_status = read_json(run / "status.json") if (run / "status.json").exists() else {}
    previous_wall = previous_status.get("accounted_wall_seconds", 0.)
    setup_seconds = time.perf_counter()-invocation_start
    status = {"status": "training", "study": lock_id, "model": name, "arm": arm, "seed": seed, "epoch": start,
              "invocation_started": timestamp(), "accounted_wall_seconds": previous_wall,
              "accounted_setup_seconds": previous_status.get("accounted_setup_seconds", 0.)+setup_seconds}
    write_json(run / "status.json", status)
    accumulate = p["target_batch"] // spec["microbatch"]
    try:
        for epoch in range(start, start if resume_terminal else p["epochs"]):
            ensure_disk_space(work, model_bytes*8+1024**3, "atomic checkpoint/best/milestone writes")
            began = time.perf_counter()
            if device.type == "cuda":
                torch.cuda.reset_peak_memory_stats(device)
            adapter.model.train()
            sampler.set_epoch(epoch, schedule["order"][epoch])
            lr_used = scheduler.begin(epoch+1)
            optimizer.zero_grad(set_to_none=True)
            losses, batches, gradient_norms, amp_skips = {}, len(loader), [], 0
            visited = 0
            for step, (images, targets) in enumerate(loader):
                images = images.to(device, non_blocking=True)
                targets = move_targets(targets, device)
                # Last accumulation group can contain fewer images. Normalize
                # by its actual size rather than discarding/underweighting it.
                group_start = (step // accumulate) * accumulate * spec["microbatch"]
                group_images = min(p["target_batch"], len(ds)-group_start)
                with torch.autocast(device_type=device.type, enabled=amp):
                    loss, items = adapter.loss(images, targets, epoch, step)
                    objective = loss * len(images) / group_images
                if not torch.isfinite(objective):
                    raise FloatingPointError(f"Nonfinite loss epoch={epoch+1} step={step}")
                scaler.scale(objective).backward()
                visited += len(images)
                for key, value in reduced_loss_values(items).items():
                    losses[key] = losses.get(key, 0.) + value * len(images)
                if (step+1) % accumulate == 0 or step+1 == batches:
                    scaler.unscale_(optimizer)
                    norm = torch.nn.utils.clip_grad_norm_(adapter.model.parameters(), p["clip_grad"])
                    if not torch.isfinite(norm) and not amp:
                        raise FloatingPointError("Nonfinite gradient norm")
                    gradient_norms.append(float(norm) if torch.isfinite(norm) else None)
                    old_scale = scaler.get_scale()
                    scaler.step(optimizer)
                    scaler.update()
                    skipped = scaler.get_scale() < old_scale
                    amp_skips += int(skipped)
                    optimizer.zero_grad(set_to_none=True)
                    updates += int(not skipped)
                    if amp_skips > 10:
                        raise FloatingPointError("More than 10 AMP overflows in one epoch; review numerical stability")
                    if ema is not None and not skipped:
                        decay = 0.9999 * (1-math.exp(-updates/2000))
                        with torch.no_grad():
                            src = adapter.model.state_dict()
                            for key, target in ema.state_dict().items():
                                target.mul_(decay).add_(src[key].detach(), alpha=1-decay) if target.is_floating_point() else target.copy_(src[key])
            if visited != len(train):
                raise RuntimeError("Epoch did not visit every original exactly once")
            if p.get("timing_breakdown", False) and device.type == "cuda": torch.cuda.synchronize(device)
            training_seconds = time.perf_counter()-began
            seen += visited
            model_for_eval = ema if ema is not None else adapter.model
            model_for_eval.eval()
            validation_started = time.perf_counter()
            predictions = infer_dataset(adapter, model_for_eval, root, val, p, device, loader=val_loader)
            if p.get("timing_breakdown", False) and device.type == "cuda": torch.cuda.synchronize(device)
            validation_inference_seconds = time.perf_counter()-validation_started
            metrics, arrays = evaluate_predictions(val, predictions, p, extended=False)
            score = metrics["AP50_95"]
            if score is None:
                raise RuntimeError("Validation AP undefined")
            improved = score > best
            if score > early_stop_best + p["early_stop"]["min_delta"]:
                bad = 0
                early_stop_best = score
            else:
                bad += 1
            if improved:
                best = score
                best_epoch = epoch+1
                best_state = {k: v.detach().cpu().clone() for k, v in model_for_eval.state_dict().items()}
                save_checkpoint(run / "best.pt", {"model": best_state, "study": lock_id,
                                "epoch": epoch+1, "AP50_95": best, "is_ema": ema is not None})
                save_predictions(run / "val_predictions.jsonl.gz", predictions)
                full_metrics, full_arrays = evaluate_predictions(val, predictions, p, extended=True)
                full_metrics["best_epoch"] = best_epoch
                write_json(run / "val_metrics.json", full_metrics)
                save_npz(run / "val_curves.npz", **full_arrays)
                committed_best_hashes = artifact_hashes(run, BEST_FILES)
            adapter.epoch_end()  # includes YOLO26 E2ELoss scheduled branch weights
            stop_now = scheduler.end(epoch+1, score, bad)
            seconds = time.perf_counter()-began
            elapsed += seconds
            row = {"epoch": epoch+1, "AP50_95": score, "AP50": metrics["AP50"],
                   "AP75": metrics["AP75"], "per_class_AP50_95": metrics["per_class_AP50_95"],
                   "losses": {k: v/visited for k, v in losses.items()},
                   "lr_used": lr_used, "lr_next": scheduler.get_last_lr(), "last_lr_drop_epoch": scheduler.last_drop,
                   "updates": updates, "image_visits": seen,
                   "epoch_seconds": seconds, "elapsed_seconds": elapsed,
                   "training_seconds": training_seconds,
                   "validation_inference_seconds": validation_inference_seconds,
                   "evaluation_and_best_io_seconds": max(0., seconds-training_seconds-validation_inference_seconds),
                   "gpu_peak_bytes": torch.cuda.max_memory_allocated(device) if device.type == "cuda" else None,
                   "mask_sha256": digest(np.flatnonzero(schedule["mask"][epoch]).tolist())}
            row["gradient_norms"] = gradient_norms
            row["AMP_skipped_groups"] = amp_skips
            history.append(row)
            checkpoint = {"model": adapter.model.state_dict(), "ema": ema.state_dict() if ema else None,
                          "optimizer": optimizer.state_dict(), "scheduler": scheduler.state_dict(),
                          "scaler": scaler.state_dict(), "criterion": adapter.loss_state(),
                          "next_epoch": epoch+1, "updates": updates, "image_visits": seen,
                          "rng": rng_state(), "history": history, "best": best, "bad_epochs": bad,
                          "elapsed_seconds": elapsed, "study": lock_id}
            checkpoint.update(best_model=best_state, best_epoch=best_epoch, early_stop_best=early_stop_best,
                              best_artifacts=committed_best_hashes, early_stopped=stop_now)
            if epoch+1 in p["checkpoint_milestones"]:
                # Milestones store compact inference weights; last_resume remains full.
                save_checkpoint(run / f"epoch{epoch+1}.pt", {"model": model_for_eval.state_dict(),
                                "study": lock_id, "epoch": epoch+1, "is_ema": ema is not None})
                milestone = run / "milestones" / f"epoch{epoch+1}"
                milestone.mkdir(parents=True, exist_ok=True)
                save_predictions(milestone / "val_predictions.jsonl.gz", predictions)
                saved_metrics, saved_arrays = evaluate_predictions(val, predictions, p, extended=True)
                write_json(milestone / "val_metrics.json", saved_metrics)
                save_npz(milestone / "val_curves.npz", **saved_arrays)
            save_checkpoint(resume_path, checkpoint)
            write_json(run / "history.json", history)
            status.update(epoch=epoch+1, best_AP50_95=best, updated=timestamp())
            write_json(run / "status.json", status)
            print(f"{name} {arm} seed{seed} epoch {epoch+1}/{p['epochs']} AP={score:.5f} time={seconds:.1f}s", flush=True)
            if (Path(control_root or work) / "stop.request.json").exists() and not stop_now and epoch+1 < p["epochs"]:
                raise KeyboardInterrupt("User stop request after atomic epoch commit; not early stopping")
            if stop_now:
                status.update(status="completed", stop_reason="predeclared_early_stopping")
                break
        else:
            status.update(status="completed", stop_reason="full_epoch_budget")
        if start >= p["epochs"]:
            status.update(status="completed", stop_reason="full_epoch_budget")
        if resume_terminal:
            status.update(status="completed", stop_reason="predeclared_early_stopping")
        status.update(cap_hit=status["stop_reason"] == "full_epoch_budget",
                      convergence_note="inspect curve; reaching cap does not establish convergence",
                      best_epoch=best_epoch, optimizer_updates=updates, image_visits=seen)
        status.update(best_sha256=sha(run / "best.pt"), completed=timestamp())
        status["artifacts"] = artifact_hashes(run, BEST_FILES + ["history.json", "last_resume.pt"])
        write_json(run / "status.json", status)
    except BaseException as exc:
        status.update(status="interrupted" if isinstance(exc, KeyboardInterrupt) else ("resource_wait" if is_resource_error(exc) else "failed"),
                      error=repr(exc), updated=timestamp())
        write_json(run / "status.json", status)
        raise
    finally:
        status.update(accounted_wall_seconds=previous_wall+time.perf_counter()-invocation_start,
                      timing_note="Includes this invocation setup/checkpoint IO; hard-killed partial invocation may be unaccounted; provider billing is authoritative")
        write_json(run / "status.json", status)
        del adapter, ema, optimizer
        if device.type == "cuda":
            torch.cuda.empty_cache()


def train(args):
    remote = getattr(args, "remote_model", None)
    work, p, data, root, lock_id = verify_frozen(args.work, remote_model=remote)
    device = setup_device(args.device, p)
    os.environ["TORCH_HOME"] = str(work / "assets/torch")
    models, seeds = ([remote] if remote else (args.models or active_models(work))), args.seeds or p["seed_order"]
    arms = args.arms or (ARMS if (work / "base_selection.json").exists() else ["A0"])
    if remote and args.arms is None: arms = ARMS
    if any(arm != "A0" for arm in arms) and not (remote or getattr(args, "allow_pending_base", False)):
        if read_json(work / "base_selection.json") != base_selection_value(work, p, lock_id):
            raise ValueError("A0 model selection changed before augmentation")
    if not set(models) <= set(MODEL_IDS) or not set(arms) <= set(ARMS) or not set(seeds) <= set(p["seeds"]):
        raise ValueError("Requested run is outside frozen matrix")
    lockfile = work / "queue.lock"
    try:
        fd = os.open(lockfile, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except FileExistsError:
        raise RuntimeError("queue.lock exists: check old PID before removing a stale lock")
    os.write(fd, json.dumps({"pid": os.getpid(), "started": timestamp()}).encode())
    os.close(fd)
    try:
        for seed in seeds:
            jobs = [(m, a) for m in models for a in arms]
            # Predetermined random order within each paired seed block.
            stable_rng(RNG_NAMESPACE, "run_order", seed).shuffle(jobs)
            for model, arm in jobs:
                if not remote and model in deferred_models(work): continue
                if (work / "stop.request.json").exists():
                    raise KeyboardInterrupt("User stop request before next formal run")
                run = work / "runs" / f"{model}_{arm}_seed{seed}"
                if (run / "status.json").exists() and read_json(run / "status.json")["status"] == "completed":
                    if not all(sha(run / name) == value for name, value in read_json(run / "status.json")["artifacts"].items()):
                        raise ValueError("Completed artifact changed")
                    print("Skip completed", run.name, flush=True)
                    continue
                shortage = None
                for attempt in range(2):
                    try:
                        train_one(work, p, data, root, lock_id, model, arm, seed, device)
                        shortage = None
                        break
                    except Exception as exc:
                        if not is_resource_error(exc) or remote: raise
                        shortage = str(exc)
                    import gc
                    gc.collect(); torch.cuda.empty_cache()
                    if attempt == 0:
                        print("Temporary resource retry before deferral:", model, flush=True)
                        time.sleep(15)
                    if (work / "stop.request.json").exists(): raise KeyboardInterrupt("Stop during resource retry")
                if shortage is not None: defer_model(work, model, shortage, "formal_training")
    finally:
        lockfile.unlink(missing_ok=True)


def readiness_identity(work, p, data):
    return {"protocol": digest(p), "data": data["fingerprint"], "scripts": script_hashes(),
            "environment": environment(), "assets": sha(work / "assets/assets.json"), "active_models": active_models(work)}


def verify_ready(work, p, data):
    record = read_json(work / "ready.json")
    if record["identity"] != readiness_identity(work, p, data):
        raise ValueError("Local validation no longer matches source/protocol/environment; repeat Check/Tune")
    for relative, value in record["evidence"].items():
        if sha(work / relative) != value:
            raise ValueError("Local validation evidence changed: " + relative)
    return record


def critical_code_signatures():
    """Separate verified training math from metadata/launcher-only changes."""
    import ast
    selected = ['MineDataset','AdaptiveSchedule','photo','letterbox','make_schedule','make_loader',
                'train_one','train','reduced_loss_values','rng_state','restore_rng','seed_all',
                'runtime_spec','setup_device','vram_budget','scan_dataset','load_work',
                'selection_value','base_selection_value','checked_run','test']
    tree = ast.parse((HERE/'experiment.py').read_text(encoding='utf-8-sig'))
    nodes = {n.name: hashlib.sha256(ast.dump(n, include_attributes=False).encode()).hexdigest()
             for n in tree.body if isinstance(n, (ast.FunctionDef, ast.ClassDef)) and n.name in selected}
    if set(nodes) != set(selected): raise ValueError("Critical source definition missing")
    return {"experiment_nodes": nodes,
            "files": {name: sha(HERE/name) for name in ['analysis_outputs.py','model_adapters.py','selfcheck.py','requirements.txt']},
            "constants": {n.targets[0].id: ast.literal_eval(n.value) for n in tree.body if isinstance(n, ast.Assign)
                and isinstance(n.targets[0], ast.Name) and n.targets[0].id in ['ARMS','VERSION','RNG_NAMESPACE','LOCAL_REVISION']}}


def accept_existing(args):
    """Adopt audited user-run evidence; do not rerun profiling, tests or models."""
    work, p, data, root = load_work(args.work)
    if (work/'frozen.json').exists():
        verify_frozen(work)
        return
    if (work/'ready.json').exists():
        try:
            verify_ready(work, p, data)
            print("READY: existing evidence already matches current source and protocol", flush=True)
            return
        except ValueError:
            pass
    baseline_path = work/'preparation_baseline.json'
    if not baseline_path.exists():
        raise ValueError("No audited preparation baseline; use Continue to obtain real evidence")
    baseline = read_json(baseline_path)
    if critical_code_signatures() != baseline['critical_code']:
        raise ValueError("Training/data/evaluation code changed; cannot reuse old checks without new validation")
    if environment() != baseline['environment']:
        raise ValueError("Environment changed since the user-run checks; evidence cannot be adopted")
    before = copy.deepcopy(p); audited = copy.deepcopy(baseline['protocol'])
    before.pop('execution', None); audited.pop('execution', None)
    if before != audited or active_models(work) != baseline['models']:
        raise ValueError("Measured model settings, precision or active models changed; refuse stale evidence")
    if sha(work/'dataset.json') != baseline['data_manifest_sha256'] or sha(work/'assets/assets.json') != baseline['assets_manifest_sha256']:
        raise ValueError("Dataset/asset manifest changed")
    for relative, value in baseline['evidence'].items():
        path = (work/relative).resolve()
        if work not in path.parents or sha(path) != value:
            raise ValueError("Audited evidence changed or escaped work: " + relative)
    basic = read_json(work/'basic_selfcheck.json')
    doctor = read_json(work/'doctor.json')
    native = read_json(work/baseline['native_receipt'])
    report = read_json(work/baseline['confirm_report'])
    if not basic['success'] or basic['tests_run'] < 31 or set(doctor['models']) != set(baseline['models']):
        raise ValueError("User-run selfcheck/model evidence incomplete")
    if native['models'] != baseline['models'] or native['scripts'] != baseline['scripts'] or native.get('source_protocol_digest') != digest(baseline['protocol']):
        raise ValueError("Native recovery receipt does not match audited source")
    if report['identity']['scripts'] != baseline['scripts'] or report['identity']['protocol'] != digest(baseline['protocol']):
        raise ValueError("Full confirmation belongs to another protocol/source")
    expected = 2*sum(r['split']=='train' for r in data['records'])
    for row in report['results']:
        run = Path(row['path'])/'runs'/f"{row['model']}_Aboth_seed42"
        state = read_json(run/'status.json'); history = read_json(run/'history.json')
        if row['status'] != 'ok' or row['recipe'] != p['models'][row['model']] or state['status'] != 'completed' or state['image_visits'] != expected or len(history) != 2:
            raise ValueError("Incomplete measured full-data run: " + row['model'])
    # Only an execution-policy annotation changes; measured recipes/early-stop stay exact.
    migrate_local(args)
    work, p, data, root = load_work(args.work)
    after = copy.deepcopy(p); after.pop('execution', None)
    if after != audited: raise ValueError("Migration changed measured training settings")
    adoption = {"identity": readiness_identity(work,p,data), "created": timestamp(),
        "baseline_sha256": sha(baseline_path), "evidence": baseline['evidence'],
        "critical_code": critical_code_signatures(), "old_scripts": baseline['scripts'],
        "confirm_report": baseline['confirm_report'], "native_receipt": baseline['native_receipt'],
        "scope": "Adopt original user-run31 checks/nine native/nine full-data two-epoch results; no new execution; control/metadata changes only"}
    write_json(work/'preparation_adoption.json', adoption)
    evidence = {**baseline['evidence'], 'preparation_baseline.json': sha(baseline_path),
                'preparation_adoption.json': sha(work/'preparation_adoption.json')}
    write_json(work/'ready.json', {"identity": adoption['identity'], "evidence": evidence,
        "audited_adoption": True, "scope": adoption['scope'], "deferred_models": deferred_models(work)})
    print("READY: all nine measured configurations retained; original evidence verified; no tuning/tests repeated", flush=True)
    estimate(args)


def ready(args):
    work, p, data, root = load_work(args.work)
    if p.get("execution", {}).get("resource_fail_policy") != "defer_model":
        raise ValueError("This job began before the deferral update. Rerun Continue to migrate and refresh current-source gates")
    local_models = active_models(work)
    if not local_models: raise ResourceUnavailableError("No local model passed resource checks; deferred model records retained")
    identity = readiness_identity(work, p, data)
    basic = read_json(work / "basic_selfcheck.json")
    if not basic["success"] or basic["scripts"] != identity["scripts"] or basic["environment"] != identity["environment"]:
        raise ValueError("Run the current basic selfcheck with --report-json first")
    doctor = read_json(work / "doctor.json")
    if doctor["identity"]["scripts"] != identity["scripts"] or doctor["identity"]["protocol_sha256"] != sha(work / "protocol.json") or doctor["identity"]["environment"] != identity["environment"] or set(doctor["models"]) != set(local_models):
        raise ValueError("Run doctor for every model with the final local settings")
    evidence = {name: sha(work / name) for name in ["basic_selfcheck.json", "doctor.json"]}
    native = []
    for path in (work / "engineering_checks_NOT_formal").glob("*/verification.json"):
        value = read_json(path)
        if value.get("source_protocol_digest") == digest(p) and value["scripts"] == identity["scripts"] and value["environment"] == identity["environment"] and value["models"] == local_models:
            native.append(path)
    if not native: raise ValueError("Run native interrupt/resume checks for all nine models with final settings")
    evidence[native[-1].relative_to(work).as_posix()] = sha(native[-1])
    confirmations = []
    for path in (work / "profiling").glob("confirm_*.json"):
        report = read_json(path); tag = report["identity"]
        if tag["protocol"] == digest(p) and tag["scripts"] == identity["scripts"] and tag["environment"] == identity["environment"] and tag["assets"] == identity["assets"]:
            rows = report["results"]
            if {r["model"] for r in rows if r["status"] == "ok" and r["epochs"] == 2 and r["model"] in local_models} == set(local_models): confirmations.append(path)
    if not confirmations: raise ValueError("Complete full-dataset two-epoch engineering confirmation for all nine models")
    confirmation = confirmations[-1]
    for row in read_json(confirmation)["results"]:
        if row["status"] != "ok" or row["model"] not in local_models: continue
        run = Path(row["path"]) / "runs" / f"{row['model']}_Aboth_seed42"
        status = read_json(run / "status.json")
        if row.get("recipe") is not None and row["recipe"] != p["models"][row["model"]]:
            raise ValueError("Full confirmation used another model recipe: " + row["model"])
        if status["status"] != "completed" or status.get("image_visits") != 2*sum(r["split"] == "train" for r in data["records"]):
            raise ValueError("Incomplete full-dataset confirmation: " + row["model"])
        for file, value in status["artifacts"].items():
            if sha(run / file) != value: raise ValueError("Changed engineering artifact: " + str(run / file))
        evidence[(run / "status.json").relative_to(work).as_posix()] = sha(run / "status.json")
    evidence[confirmation.relative_to(work).as_posix()] = sha(confirmation)
    value = {"identity": identity, "evidence": evidence, "deferred_models": deferred_models(work),
             "scope": "Local active-model readiness only; deferred model runs remain pending in full108 matrix"}
    write_json(work / "ready.json", value)
    print(f"READY: {len(local_models)} local models passed; {len(deferred_models(work))} deferred models remain pending; formal108 unchanged", flush=True)
    estimate(args)


def estimate_probe(args):
    """Bounded two-epoch subset timing; never a formal run, model selection, or readiness proof."""
    from analysis_outputs import write_csv
    work, p, data, root = load_work(args.work)
    if p["seeds"] != [17, 42, 2026] or p["arms"] != ARMS or list(p["models"]) != MODEL_IDS:
        raise ValueError("The108-run timing budget requires the declared nine-model/four-arm/three-seed matrix")
    if args.train_samples < p["target_batch"] or args.val_samples < 12:
        raise ValueError("Use at least target_batch training images and12 validation images")
    train = [r for r in data["records"] if r["split"] == "train"]
    val = [r for r in data["records"] if r["split"] == "val"]

    def select(records, requested):
        count = min(requested, len(records)); chosen = {}
        for light in ["day", "night"]:
            for cls in range(6):
                group = [r for r in records if r["light"] == light and
                         (not r["boxes"] if cls == 5 else any(b[0] == cls for b in r["boxes"]))]
                if group: chosen[group[len(group)//2]["id"]] = group[len(group)//2]
        for index in np.linspace(0, len(records)-1, count, dtype=int):
            if len(chosen) >= count: break
            record = records[int(index)]; chosen[record["id"]] = record
        for record in records:
            if len(chosen) >= count: break
            chosen[record["id"]] = record
        return sorted(chosen.values(), key=lambda r: r["id"])

    small_train, small_val = select(train, args.train_samples), select(val, args.val_samples)
    stamp = timestamp().replace(":", "").replace(".", "")
    destination = work / "engineering_checks_NOT_formal" / ("quick_estimate_"+stamp)
    cache = destination / "augmentation/seed42"; (cache / "images").mkdir(parents=True)
    original_cache = work / "augmentation/seed42"
    full = dict(np.load(original_cache / "schedule.npz"))
    lookup = {record["id"]: i for i, record in enumerate(train)}
    indices = [lookup[record["id"]] for record in small_train]
    remap = {index: i for i, index in enumerate(indices)}
    schedule = {key: full[key][indices] for key in ["off_op", "off_value"]}
    schedule.update({key: full[key][:2, indices] for key in ["mask", "on_op", "on_value"]})
    schedule["order"] = np.asarray([[remap[int(i)] for i in full["order"][epoch] if int(i) in remap]
                                    for epoch in range(2)], dtype=np.int32)
    save_npz(cache / "schedule.npz", **schedule)
    for record in small_train:
        source = original_cache / "images" / (str(record["id"])+".png")
        target = cache / "images" / source.name
        try: os.link(source, target)
        except OSError: shutil.copy2(source, target)
    q = copy.deepcopy(p); q.update(epochs=2, checkpoint_milestones=[], timing_breakdown=True)
    q["early_stop"]["enabled"] = False
    write_json(destination / "probe_protocol.json", q)
    write_json(destination / "probe_dataset.json", {"records": small_train+small_val,
               "full_dataset_fingerprint": data["fingerprint"], "scope": "engineering timing subset only"})
    identity = readiness_identity(work, p, data)
    report = {"identity": identity, "scope": "SUBSET TIMING ONLY; never thesis accuracy or full-dataset readiness",
              "train_ids": [r["id"] for r in small_train], "val_ids": [r["id"] for r in small_val],
              "schedule_sha256": sha(cache / "schedule.npz"), "per_model": [], "scenarios": []}
    report_path = destination / "estimate_probe.json"; write_json(report_path, report)
    device = setup_device(args.device, p)
    for name in active_models(work):
        if (work / "stop.request.json").exists(): raise KeyboardInterrupt("User stop request between timing models")
        try:
            train_one(destination, q, {"records": small_train+small_val}, root,
                      "ENGINEERING_QUICK_ESTIMATE_NOT_FORMAL", name, "Aboth", 42, device,
                      assets_root=work / "assets", augmentation_root=destination / "augmentation", control_root=work)
        except Exception as exc:
            if not is_resource_error(exc): raise
            defer_model(work, name, exc, "quick_estimate")
            continue
        run = destination / "runs" / f"{name}_Aboth_seed42"
        history, state = read_json(run / "history.json"), read_json(run / "status.json")
        if len(history) != 2 or state["status"] != "completed" or state["optimizer_updates"] < 1:
            raise RuntimeError("Timing probe did not complete successful training updates: "+name)
        h = history[1]
        train_scale, val_scale = len(train)/len(small_train), len(val)/len(small_val)
        checkpoint = max(0., (state["accounted_wall_seconds"]-state["accounted_setup_seconds"]-
                              sum(row["epoch_seconds"] for row in history))/2)
        seconds = h["training_seconds"]*train_scale+h["validation_inference_seconds"]*val_scale
        seconds += h["evaluation_and_best_io_seconds"]*val_scale+checkpoint
        startup = state["accounted_setup_seconds"]+max(0., history[0]["epoch_seconds"]-h["epoch_seconds"])
        report["per_model"].append({"model": name, "microbatch": p["models"][name]["microbatch"],
            "probe_train_images": len(small_train), "probe_val_images": len(small_val),
            "full_train_images": len(train), "full_val_images": len(val),
            "second_probe_epoch": h, "checkpoint_seconds_per_epoch": checkpoint,
            "estimated_full_epoch_seconds": seconds, "estimated_startup_seconds": startup,
            "engineering_run": str(run), "artifacts": state["artifacts"]})
        write_json(report_path, report)
        print(f"QUICK ESTIMATE {name}: approximately {seconds:.1f}s per full train/val epoch", flush=True)
    report["scenarios"] = timing_scenarios({r["model"]: r["estimated_full_epoch_seconds"] for r in report["per_model"]},
        len(p["seeds"]), len(ARMS), {r["model"]: r["estimated_startup_seconds"] for r in report["per_model"]})
    report["qualification"] = ("Subset extrapolation, not measured full epochs. The second subset epoch is scaled by image counts; "
        "evaluation/best-save overhead is conservatively scaled with validation size, although some IO is fixed. "
        "Startup is counted once per run. Early-stop epochs, cooling and long-run load are unknown; "
        "15-35% margins are planning allowances, not confidence intervals. Does not authorize freeze or select accuracy.")
    write_json(report_path, report); write_json(work / "runtime_estimate_quick.json", report)
    write_csv(work / "runtime_estimate_quick_models.csv", [{k: v for k, v in row.items()
        if k not in ["second_probe_epoch", "artifacts"]} for row in report["per_model"]])
    write_csv(work / "runtime_estimate_quick_scenarios.csv", report["scenarios"])
    for row in report["scenarios"]:
        if "local_only_hours" in row:
            print("LOCAL_ONLY timing budget:", json.dumps(row), flush=True)
            continue
        print(f"E={row['epochs_per_run']}: first9={row['first_seed_A0_9_runs_hours']:.1f}h; "
              f"A0_27={row['A0_27_runs_hours']:.1f}h; all108={row['all_108_runs_hours']:.1f}h", flush=True)
    print("Saved quick timing evidence:", report_path, flush=True)


def estimate_scenarios(epoch_seconds, seeds=3, arms=4, startup_seconds=None):
    if set(epoch_seconds) != set(MODEL_IDS) or any(not math.isfinite(v) or v <= 0 for v in epoch_seconds.values()):
        raise ValueError("Timing forecast requires positive full-epoch timings for all nine models")
    if startup_seconds is None: startup_seconds = {name: 0. for name in MODEL_IDS}
    if set(startup_seconds) != set(MODEL_IDS) or any(not math.isfinite(v) or v < 0 for v in startup_seconds.values()):
        raise ValueError("Startup timings must cover nine models and be finite/nonnegative")
    return [{"epochs_per_run": epochs,
             "first_seed_A0_9_runs_hours": (sum(epoch_seconds.values())*epochs+sum(startup_seconds.values()))/3600,
             "A0_27_runs_hours": (sum(epoch_seconds.values())*epochs+sum(startup_seconds.values()))*seeds/3600,
             "all_108_runs_hours": (sum(epoch_seconds.values())*epochs+sum(startup_seconds.values()))*seeds*arms/3600,
             "planning_hours_plus15pct": (sum(epoch_seconds.values())*epochs+sum(startup_seconds.values()))*seeds*arms/3600*1.15,
             "planning_hours_plus35pct": (sum(epoch_seconds.values())*epochs+sum(startup_seconds.values()))*seeds*arms/3600*1.35}
            for epochs in [30, 60, 100, 300, 1000]]


def timing_scenarios(epoch_seconds, seeds=3, arms=4, startup_seconds=None):
    if set(epoch_seconds) == set(MODEL_IDS):
        return estimate_scenarios(epoch_seconds, seeds, arms, startup_seconds)
    if not set(epoch_seconds) <= set(MODEL_IDS) or any(not math.isfinite(v) or v <= 0 for v in epoch_seconds.values()):
        raise ValueError("Invalid partial timing inputs")
    startup_seconds = startup_seconds or {name: 0. for name in epoch_seconds}
    if set(startup_seconds) != set(epoch_seconds): raise ValueError("Partial startup/model mismatch")
    return [{"epochs_per_run": epochs, "local_models": list(epoch_seconds),
             "local_runs": len(epoch_seconds)*seeds*arms,
             "local_only_hours": (sum(epoch_seconds.values())*epochs+sum(startup_seconds.values()))*seeds*arms/3600,
             "full108_hours": None, "missing_models": [name for name in MODEL_IDS if name not in epoch_seconds],
             "scope": "Partial local budget only; deferred/server model time unknown"}
            for epochs in [30,60,100,300,1000]]


def estimate(args):
    from analysis_outputs import write_csv
    work, p, data, root = load_work(args.work)
    identity = readiness_identity(work, p, data)
    matches = []
    for path in (work / "profiling").glob("confirm_*.json"):
        report = read_json(path); tag = report["identity"]
        if tag["protocol"] == digest(p) and tag["scripts"] == identity["scripts"] and tag["environment"] == identity["environment"] and tag["assets"] == identity["assets"] and {r["model"] for r in report["results"] if r["status"] == "ok" and r["model"] in active_models(work)} == set(active_models(work)):
            matches.append(path)
    if not matches and (work/'preparation_adoption.json').exists():
        adopted = read_json(work/'preparation_adoption.json')
        verify_ready(work,p,data)
        if adopted['identity'] != identity: raise ValueError("Adopted estimate evidence no longer matches")
        matches = [work/adopted['confirm_report']]
    if not matches: raise ValueError("Finish full-dataset confirmation for all nine models before forecasting")
    report_path = sorted(matches)[-1]; timings = []
    for row in read_json(report_path)["results"]:
        if row["status"] != "ok" or row["model"] not in active_models(work): continue
        run = Path(row["path"]) / "runs" / f"{row['model']}_Aboth_seed42"
        history = read_json(run / "history.json")
        if len(history) != 2: raise ValueError("Expected two complete engineering epochs")
        status = read_json(run / "status.json")
        startup = status["accounted_setup_seconds"]
        outside = max(0., (row["total_accounted_wall_seconds"]-startup-sum(h["epoch_seconds"] for h in history))/2)
        cold_extra = max(0., history[0]["epoch_seconds"]-history[1]["epoch_seconds"])
        timings.append({"model": row["model"], "microbatch": p["models"][row["model"]]["microbatch"],
                        "second_epoch_train_val_seconds": row["second_epoch_train_plus_val_seconds"],
                         "pre_loop_setup_seconds": startup, "cold_first_epoch_extra_seconds": cold_extra,
                         "startup_seconds_per_run": startup+cold_extra, "outside_epoch_checkpoint_seconds": outside,
                        "planning_seconds_per_epoch": row["second_epoch_train_plus_val_seconds"]+outside})
    scenarios = timing_scenarios({r["model"]: r["planning_seconds_per_epoch"] for r in timings}, len(p["seeds"]), len(ARMS),
                                  {r["model"]: r["startup_seconds_per_run"] for r in timings})
    value = {"source_report": str(report_path), "identity": identity, "per_model": timings, "scenarios": scenarios,
             "qualification": "Measured engineering timings; actual early-stop epoch unknown. 200/300 are budget examples, not predictions. Buffers are planning margins, not confidence intervals. Aboth timing may overestimate lighter arms; cooling, checkpoints and operating-system load vary."}
    write_json(work / "runtime_estimate.json", value)
    write_csv(work / "runtime_estimate_models.csv", timings)
    write_csv(work / "runtime_estimate_scenarios.csv", scenarios)
    print("Measured runtime budget (hours; early stopping is unknown):", flush=True)
    for row in scenarios:
        if "local_only_hours" in row:
            print("LOCAL_ONLY timing budget:", json.dumps(row), flush=True)
            continue
        print(f"  E={row['epochs_per_run']}: first9={row['first_seed_A0_9_runs_hours']:.1f}h; A0={row['A0_27_runs_hours']:.1f}h; all108={row['all_108_runs_hours']:.1f}h; planning={row['planning_hours_plus15pct']:.1f}-{row['planning_hours_plus35pct']:.1f}h", flush=True)


def checked_run(work, name, arm, seed, lock_id):
    run = work / "runs" / f"{name}_{arm}_seed{seed}"
    status = read_json(run / "status.json")
    if status["status"] != "completed" or status["study"] != lock_id:
        raise RuntimeError("Run has not completed: " + run.name)
    if (status["model"], status["arm"], status["seed"]) != (name, arm, seed):
        raise ValueError("Run identity mismatch")
    if not all(sha(run / f) == h for f, h in status["artifacts"].items()):
        raise ValueError("Committed training artifact changed: " + run.name)
    return run, status, read_json(run / "val_metrics.json")


def choose_base(candidates, config):
    feasible = [c for c in candidates if config["max_latency_ms"] is None or c["median_latency_ms"] <= config["max_latency_ms"]]
    if not feasible:
        raise RuntimeError("No model meets the declared latency constraint")
    best = max(c["mean_val_AP50_95"] for c in feasible)
    band = [c for c in feasible if c["mean_val_AP50_95"] >= best-config["ap_tolerance"]]
    return min(band, key=lambda c: (c["median_latency_ms"], MODEL_IDS.index(c["model"])))["model"]


def base_selection_value(work, p, lock_id):
    if deferred_models(work): raise ValueError("Deferred models remain pending; import their complete results before final base selection")
    candidates, sources, common_identity = [], {}, None
    for name in MODEL_IDS:
        scores, latency = [], []
        for seed in p["seeds"]:
            run, status, metrics = checked_run(work, name, "A0", seed, lock_id)
            bench = read_json(run / "benchmark.json")
            identity = {k: v for k, v in bench["identity"].items() if k != "weight_sha256"}
            if bench["identity"]["weight_sha256"] != status["best_sha256"]:
                raise ValueError("Baseline timing belongs to another checkpoint")
            if common_identity is not None and common_identity != identity:
                raise ValueError("Baseline timings must use identical hardware, inputs and precision")
            common_identity = identity
            scores.append(metrics["AP50_95"]); latency.append(bench["median_ms"])
            sources[run.name] = {"best": sha(run / "best.pt"), "val": sha(run / "val_metrics.json"), "timing": sha(run / "benchmark.json")}
        candidates.append({"model": name, "mean_val_AP50_95": float(np.mean(scores)),
                           "SD_val_AP50_95": float(np.std(scores, ddof=1)), "median_latency_ms": float(np.median(latency)),
                           "pretraining_group": "extra_data" if name == "rfdetr_s" else "COCO_detection"})
    return {"study": lock_id, "selected_base_model": choose_base(candidates, p["base_selection"]),
            "candidates": candidates, "sources": sources, "rule": p["base_selection"],
            "qualification": "A0 selection with engineering AP tolerance; not statistical equivalence or post-augmentation optimum"}


def select_base(args):
    work, p, data, root, lock_id = verify_frozen(args.work)
    value = base_selection_value(work, p, lock_id)
    path = work / "base_selection.json"
    if path.exists() and read_json(path) != value:
        raise ValueError("Base model already frozen with different results")
    write_json(path, value)
    print("Frozen A0-selected base model:", value["selected_base_model"], flush=True)


def selection_value(work, p, lock_id):
    if deferred_models(work): raise ValueError("Deferred models remain pending; full108 study cannot be finalized")
    base = read_json(work / "base_selection.json")
    if base != base_selection_value(work, p, lock_id):
        raise ValueError("Base selection changed")
    scores, all_runs = {arm: [] for arm in ARMS}, {}
    for seed in p["seeds"]:
        for name in MODEL_IDS:
            for arm in ARMS:
                run = work / "runs" / f"{name}_{arm}_seed{seed}"
                status = read_json(run / "status.json")
                if status["status"] != "completed" or status["study"] != lock_id:
                    raise RuntimeError("Complete all 108 formal runs before finalize")
                if (status["model"], status["arm"], status["seed"]) != (name, arm, seed):
                    raise ValueError("Run key and recorded model/arm/seed disagree")
                if not all(sha(run / file) == value for file, value in status["artifacts"].items()):
                    raise ValueError("Committed training artifact changed: " + run.name)
                metric = read_json(run / "val_metrics.json")
                if name == base["selected_base_model"]:
                    scores[arm].append(metric["AP50_95"])
                all_runs[run.name] = {"best_sha256": sha(run / "best.pt"), "val_metrics_sha256": sha(run / "val_metrics.json"),
                                      "threshold": metric["operating_point"]["threshold"]}
    means = {arm: float(np.mean(values)) for arm, values in scores.items()}
    selected = max(ARMS, key=lambda a: means[a])  # ties retain earliest: A0 first
    value = {"study": lock_id, "selected_base_model": base["selected_base_model"],
             "base_selection_sha256": sha(work / "base_selection.json"),
             "selected_common_arm": selected, "base_model_val_means": means, "runs": all_runs,
             "selection_rule": "A0-selected base model three-seed val AP50-95; ties A0/Aoff/Aon/Aboth order; per-run val macro-F1 threshold"}
    return value


def finalize(args):
    work, p, data, root, lock_id = verify_frozen(args.work)
    value = selection_value(work, p, lock_id)
    if (work / "selection.json").exists() and read_json(work / "selection.json") != value:
        raise ValueError("Selection already frozen with different results")
    write_json(work / "selection.json", value)
    print("Frozen common augmentation and 108 val-derived thresholds:", value["selected_common_arm"], flush=True)


def test(args):
    from analysis_outputs import evaluate_predictions, infer_dataset, save_predictions
    work, p, data, root, lock_id = verify_frozen(args.work)
    selection = read_json(work / "selection.json")
    if selection != selection_value(work, p, lock_id):
        raise ValueError("Frozen selection or its source validation results changed")
    device = setup_device(args.device, p)
    os.environ["TORCH_HOME"] = str(work / "assets/torch")
    records = [r for r in data["records"] if r["split"] == "test"]
    for rid, chosen in selection["runs"].items():
        run = work / "runs" / rid
        if sha(run / "best.pt") != chosen["best_sha256"] or sha(run / "val_metrics.json") != chosen["val_metrics_sha256"]:
            raise ValueError("Best/val changed after test freeze")
        identity = {"study": lock_id, "best_sha256": chosen["best_sha256"],
                    "selection_sha256": sha(work / "selection.json"), "threshold": chosen["threshold"]}
        if manifest_valid(run, "test_manifest.json", identity):
            continue
        state = read_json(run / "status.json")
        runtime = runtime_spec(p, state["model"])
        setup_device(args.device, p, runtime)
        adapter = Adapter(state["model"], work / "assets", device, p["loss_schedule_epochs"], p["size"])
        ckpt = torch.load(run / "best.pt", map_location="cpu", weights_only=False)
        adapter.model.load_state_dict(ckpt["model"])
        adapter.model.eval()
        predictions = infer_dataset(adapter, adapter.model, root, records, p, device, runtime["val_workers"])
        metric, arrays = evaluate_predictions(records, predictions, p, extended=True, threshold=chosen["threshold"])
        save_predictions(run / "test_predictions.jsonl.gz", predictions)
        write_json(run / "test_metrics.json", metric)
        save_npz(run / "test_curves.npz", **arrays)
        write_json(run / "test_manifest.json", {"identity": identity,
                    "artifacts": artifact_hashes(run, ["test_predictions.jsonl.gz", "test_metrics.json", "test_curves.npz"])})
        print("Test evaluated frozen run", rid, flush=True)
        del adapter
        if device.type == "cuda":
            torch.cuda.empty_cache()


def doctor(args):
    from analysis_outputs import doctor_models
    work, p, data, root = load_work(args.work)
    os.environ["TORCH_HOME"] = str(work / "assets/torch")
    device = setup_device(args.device, p)
    for name in args.models or active_models(work):
        try: doctor_models(work, p, data, root, device, [name])
        except Exception as exc:
            if not is_resource_error(exc): raise
            defer_model(work, name, exc, "doctor")
    if (work / "doctor.json").exists():
        value = read_json(work / "doctor.json")
        value["models"] = {name: row for name,row in value["models"].items() if name in active_models(work)}
        write_json(work / "doctor.json", value)


def status(args):
    work, p, data, root = load_work(args.work)
    counts, failed, progress = {}, [], []
    for seed in p["seeds"]:
        for name in MODEL_IDS:
            for arm in ARMS:
                run = work / "runs" / f"{name}_{arm}_seed{seed}"
                state = read_json(run / "status.json") if (run / "status.json").exists() else {"status": "pending"}
                if name in deferred_models(work): state = {**state, "status": "deferred_resource"}
                counts[state["status"]] = counts.get(state["status"], 0)+1
                if state["status"] != "pending":
                    progress.append({"run": run.name, "status": state["status"], "epoch": state.get("epoch"),
                                     "best_val_AP50_95": state.get("best_AP50_95"), "updated": state.get("updated", "")})
                if state["status"] in ["failed", "interrupted", "resource_wait"]:
                    failed.append({"run": run.name, "committed_epoch": state.get("epoch"), "error": state.get("error")})
    print(json.dumps({"planned": len(MODEL_IDS)*len(ARMS)*len(p["seeds"]), "counts": counts,
                      "recent_runs": sorted(progress, key=lambda r: r["updated"], reverse=True)[:12],
                      "needs_resume": failed}, indent=2, ensure_ascii=False))


def migrate_local(args):
    work, p, data, root = load_work(args.work)
    if (work / "frozen.json").exists() or any((work / "runs").glob("*/status.json")):
        raise ValueError("Protocol migration is allowed only before formal runs/freeze")
    if p.get("local_revision") == LOCAL_REVISION and p.get("execution", {}).get("resource_fail_policy") == "defer_model":
        return
    before = copy.deepcopy(p)
    p["early_stop"] = {"enabled": True, "patience": 30, "min_epoch": 0, "min_delta": .001, "lr_drop_grace": 10}
    p["runtime"]["profile_budget_fraction"] = .9
    p["local_revision"] = LOCAL_REVISION
    p["execution"] = {"resource_fail_policy": "defer_model", "allow_remote_training": True}
    folder = work / "migrations" / (LOCAL_REVISION + "_" + digest(before)[:12])
    write_json(folder / "protocol_before.json", before)
    write_json(folder / "change.json", {"created": timestamp(), "before": digest(before), "after": digest(p),
        "reason": "User authorized removal of minimum120 epochs; shared patience30 and LR grace10; safe pre-freeze resource fallback",
        "unchanged": "original dataset, nine models, four arms, three seeds, all outputs and schedules"})
    if (work / "ready.json").exists():
        shutil.copy2(work / "ready.json", folder / "ready_before.json")
        (work / "ready.json").unlink()
    write_json(work / "protocol.json", p)
    print("Migrated local protocol: validation patience30, no minimum120; original engineering records retained", flush=True)


def continue_local(args):
    """Resume the unfinished local engineering pipeline; never starts formal training."""
    migrate_local(args)
    work, p, data, root = load_work(args.work)
    identity = readiness_identity(work, p, data)
    identity.pop("protocol")
    path = work / "continue_state.json"
    state = read_json(path) if path.exists() else {}
    if state and state.get("identity") != identity:
        write_json(work / "migrations" / ("continue_previous_" + digest(state)[:12] + ".json"), state)
        state = {}
    if not state:
        state = {"identity": identity, "completed": [], "protocol": digest(p), "started": timestamp()}
    if state["protocol"] != digest(p):
        # A resource fallback can commit a safer protocol before a child is interrupted.
        # Restart gates with the safer settings, retaining all prior evidence.
        write_json(work / "migrations" / ("continue_config_previous_" + digest(state)[:12] + ".json"), state)
        state = {"identity": identity, "completed": [], "protocol": digest(p), "started": timestamp()}
    common = ["--work", str(work)]
    steps = [
        ("loader", "experiment.py", ["profile", "--stage", "loader", "--worker-counts", "0", "2", "4", "--cpu-threads", "2", "4", "8", "--measure-updates", "3", "--ram-cache", "both", "--resume-latest", "--apply"]),
        ("coupled_batch", "experiment.py", ["profile", "--stage", "batch", "--batch-workers", "current", "--microbatches", "1", "2", "4", "8", "16", "32", "--measure-updates", "3", "--ram-cache", "current", "--resume-latest", "--apply"]),
        ("eval", "experiment.py", ["profile", "--stage", "eval", "--eval-batches", "1", "2", "4", "8", "16", "32", "--worker-counts", "0", "2", "4", "--ram-cache", "current", "--resume-latest", "--apply"]),
        ("full_confirmation", "experiment.py", ["profile", "--stage", "confirm"]),
        ("basic_checks", "selfcheck.py", ["--report-json", str(work / "basic_selfcheck.json")]),
        ("doctor", "experiment.py", ["doctor", "--device", args.device]),
        ("native_resume_checks", "selfcheck.py", ["--native", "--device", args.device]),
        ("ready_and_estimate", "experiment.py", ["ready"]),
    ]
    for key, script, argv in steps:
        if key in state["completed"]:
            print("Continue: skip completed gate", key, flush=True)
            continue
        if (work / "stop.request.json").exists():
            raise KeyboardInterrupt("User stop request between continuation gates")
        state.update(current=key, updated=timestamp())
        write_json(path, state)
        print("Continue: running", key, flush=True)
        tail = [] if key == "basic_checks" else common
        code = subprocess.run([sys.executable, "-X", "utf8", "-u", str(HERE / script), *argv, *tail], check=False).returncode
        if code == 75:
            raise ResourceUnavailableError("Continuation resource wait at " + key)
        if code == 130 or (work / "stop.request.json").exists():
            raise KeyboardInterrupt("Continuation stopped safely at " + key)
        if code:
            raise RuntimeError(f"Continuation gate {key} failed with exit code {code}; preserved state allows retry")
        state["completed"].append(key)
        state.update(protocol=digest(read_json(work / "protocol.json")), updated=timestamp())
        write_json(path, state)
    print("CONTINUE COMPLETE: local active models ready; deferred models, if any, remain pending. Run Train for local jobs.", flush=True)


def export_remote(args):
    work, p, data, root, lock_id = verify_frozen(args.work)
    if args.model not in deferred_models(work): raise ValueError("Export only a deferred model")
    destination = Path(args.output).resolve()
    if destination.exists(): raise ValueError("Export destination must be a new directory")
    if root == destination or root in destination.parents: raise ValueError("Do not export into dataset")
    destination.mkdir(parents=True)
    for name in script_hashes(): shutil.copy2(HERE/name, destination/name)
    target = destination / "work_4060"
    target.mkdir()
    for name in ["protocol.json", "dataset.json", "frozen.json", "deferred_models.json"]:
        shutil.copy2(work/name, target/name)
    if (work/"source_amendment.json").exists():
        shutil.copy2(work/"source_amendment.json",target/"source_amendment.json")
        amendment = read_json(work/"source_amendment.json")
        relative = amendment.get("audit_directory")
        if relative:
            audit_source = (work/relative).resolve()
            if work not in audit_source.parents: raise ValueError("Amendment audit path escapes work")
            shutil.copytree(audit_source,target/relative)
    for name in ["assets", "augmentation"]: shutil.copytree(work/name, target/name)
    shutil.copytree(root, destination/"dataset")
    write_json(target/"location.json", {"dataset_root": str(destination/"dataset")})
    write_json(destination/"handoff.json", {"study": lock_id, "model": args.model, "scripts": script_hashes(),
        "planned_runs": 12, "rule": "Same source/data/weights/augmentation/seed/recipe/early-stop; all12 runs of this model on remote host; no local runs copied"})
    instructions = ("Upload this entire folder, then in its Linux terminal:\n"
        "conda create -n mine-remote python=3.11 -y\nconda activate mine-remote\n"
        "python -m pip install -r requirements.txt --index-url https://pypi.org/simple --extra-index-url https://download.pytorch.org/whl/cu118\n"
        "python -m pip check\n"
        "python experiment.py remote-init --work work_4060 --data dataset\n"
        f"python -u experiment.py train --work work_4060 --remote-model {args.model} --device cuda:0\n"
        "Return work_4060/runs, work_4060/initializations, work_4060/frozen.json and work_4060/protocol.json.\n"
        "Do not change frozen model batch/recipe or package versions. Training time must retain remote hardware attribution.\n"
        "If OpenCV import reports libGL.so.1/libglib missing: install libgl1 and libglib2.0-0 using your platform's system package manager.\n")
    (destination/"REMOTE_STEPS.txt").write_text(instructions, encoding="utf-8")
    print("Remote package exported:", destination, "model:", args.model, flush=True)


def remote_init(args):
    work = Path(args.work).resolve(); root = Path(args.data).resolve()
    if scan_dataset(root)["fingerprint"] != read_json(work/"dataset.json")["fingerprint"]:
        raise ValueError("Remote dataset differs from frozen dataset")
    write_json(work/"location.json", {"dataset_root": str(root)})
    print("Remote dataset verified; run the exported model with --remote-model", flush=True)


def import_remote(args):
    work, p, data, root, lock_id = verify_frozen(args.work)
    source = Path(args.source).resolve()
    if read_json(source/"frozen.json") != read_json(work/"frozen.json") or read_json(source/"protocol.json") != p:
        raise ValueError("Remote study/protocol differs; cannot mix experiments")
    if args.model not in deferred_models(work): raise ValueError("Model is not pending remote import")
    records = []; environments = set()
    for seed in p["seeds"]:
        for arm in ARMS:
            run, state, metric = checked_run(source, args.model, arm, seed, lock_id)
            if any(path.is_symlink() for path in run.rglob("*")): raise ValueError("Refuse symlinked remote run")
            provenance = read_json(run/"provenance.json")
            if provenance["recipe"] != p["models"][args.model]: raise ValueError("Remote model recipe changed")
            environments.add(digest(provenance["environment"]))
            records.append((run, provenance["environment"]))
    if len(environments) != 1: raise ValueError("All12 imported runs must share the same remote training environment")
    stamp = timestamp().replace(":", "").replace(".", "")
    staging = work/"imports"/("stage_"+args.model+"_"+stamp)
    for run, env in records: shutil.copytree(run, staging/run.name)
    archive = work/"imports"/("previous_local_"+args.model+"_"+stamp)
    for run, env in records:
        destination = work/"runs"/run.name
        destination.parent.mkdir(parents=True, exist_ok=True)
        if destination.exists():
            archive.mkdir(parents=True, exist_ok=True)
            if work not in destination.resolve().parents or work not in archive.resolve().parents:
                raise ValueError("Import archive boundary violation")
            shutil.move(str(destination), str(archive/run.name))
        shutil.move(str(staging/run.name), str(destination))
    for seed in p["seeds"]:
        initial = source/"initializations"/f"{args.model}_seed{seed}.json"
        if initial.exists():
            target = work/"initializations"/initial.name; target.parent.mkdir(exist_ok=True)
            if target.exists():
                archive.mkdir(parents=True, exist_ok=True); shutil.copy2(target, archive/initial.name)
            shutil.copy2(initial, target)
    pending = deferred_models(work); pending.pop(args.model)
    write_json(work/"deferred_models.json", {"models": pending})
    write_json(work/"imports"/("receipt_"+args.model+"_"+stamp+".json"), {"model": args.model, "study": lock_id,
        "runs": [run.name for run,env in records], "training_environment": records[0][1], "old_local_records_retained": str(archive)})
    print("Imported12 complete runs; remote training environment retained. Run Train to continue common evaluation.", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    for command in ["init", "assets", "prepare", "preview", "hardware", "profile", "doctor", "ready", "estimate", "estimate-probe", "freeze", "status", "train", "select-base", "finalize", "test", "benchmark", "report", "migrate-local", "continue-local", "export-remote", "remote-init", "import-remote", "accept-existing"]:
        q = sub.add_parser(command)
        q.add_argument("--work", required=True, help="Persistent work directory OUTSIDE dataset")
        if command in ["init", "remote-init"]:
            q.add_argument("--data", required=True, help="Uploaded dataset root (not its parent)")
        if command in ["prepare", "train"]:
            q.add_argument("--seeds", type=int, nargs="+")
        if command in ["train", "doctor", "profile"]:
            q.add_argument("--models", choices=MODEL_IDS, nargs="+")
        if command == "train":
            q.add_argument("--arms", choices=ARMS, nargs="+")
            q.add_argument("--allow-pending-base", action="store_true", help="Train predeclared augmentation arms before complete A0 selection; no test-based tuning")
            q.add_argument("--remote-model", choices=MODEL_IDS, help="Run all12 jobs for exactly one explicitly deferred model on another host")
        if command in ["export-remote", "import-remote"]:
            q.add_argument("--model", choices=MODEL_IDS, required=True)
        if command == "export-remote": q.add_argument("--output", required=True)
        if command == "import-remote": q.add_argument("--source", required=True)
        if command in ["train", "doctor", "test", "benchmark", "profile", "estimate-probe", "continue-local"]:
            q.add_argument("--device", default="cuda:0")
        if command == "estimate-probe":
            q.add_argument("--train-samples", type=int, default=128)
            q.add_argument("--val-samples", type=int, default=64)
        if command == "report":
            q.add_argument("--split", choices=["val", "test"], default="val")
        if command == "benchmark":
            q.add_argument("--a0", action="store_true", help="Time all 27 A0 runs before base-model selection")
        if command == "profile":
            q.add_argument("--resume-latest", action="store_true", help="Revalidate old recommendations under current source; never reuse old timings as current measurements")
            q.add_argument("--microbatches", nargs="+", type=int, default=[1, 2, 4, 8])
            q.add_argument("--stage", choices=["batch", "loader", "eval", "confirm"], default="batch")
            q.add_argument("--batch-workers", choices=["zero", "current"], default="zero")
            q.add_argument("--worker-counts", type=int, nargs="+", default=[0, 2])
            q.add_argument("--cpu-threads", type=int, nargs="+", default=[2, 4])
            q.add_argument("--eval-batches", type=int, nargs="+", default=[1, 2, 4, 8])
            q.add_argument("--warmup-updates", type=int, default=3)
            q.add_argument("--measure-updates", type=int, default=10)
            q.add_argument("--min-seconds", type=float, default=2.0, help="Minimum measured training window; eval uses one warmed full prediction pass")
            q.add_argument("--repeats", type=int, default=1)
            q.add_argument("--recheck-top", type=int, default=2, help="Recheck fastest safe candidates using at least two longer probes")
            q.add_argument("--ram-cache", choices=["current", "on", "off", "both"], default="current")
            q.add_argument("--apply", action="store_true", help="Before freeze: apply fastest safe measured microbatch")
    args = parser.parse_args()
    # Keep library configuration and any downloads inside work; never dataset.
    os.environ.setdefault("YOLO_CONFIG_DIR", str(Path(args.work).resolve() / "library_config"))
    Path(os.environ["YOLO_CONFIG_DIR"]).mkdir(parents=True, exist_ok=True)
    os.environ["YOLO_AUTOINSTALL"] = "false"
    if args.command in ["preview", "report", "benchmark", "profile"]:
        import analysis_outputs
        getattr(analysis_outputs, args.command)(args)
    else:
        globals()[args.command.replace("-", "_")](args)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("Stopped at safe boundary; not algorithmic early stopping", flush=True)
        sys.exit(130)
    except Exception as exc:
        if not is_resource_error(exc):
            raise
        # The launcher retries in a fresh process, releasing all CUDA tensors/workers.
        # Frozen training keeps its batch and restores the last atomic epoch checkpoint.
        print("RESOURCE_WAIT: " + repr(exc) + "; keep records, close competing applications/free disk; retry same action", flush=True)
        sys.exit(75)
