"""Common COCO evaluation, retained numeric data and publication figure exports."""
from __future__ import annotations

import copy
import csv
import gzip
import io
import json
import math
import os
import contextlib
import time
from pathlib import Path

import numpy as np
from PIL import Image
import torch


def save_predictions(path, values):
    path = Path(path)
    tmp = path.with_suffix(".tmp")
    with gzip.open(tmp, "wt", encoding="utf-8") as f:
        for value in values:
            f.write(json.dumps(value, separators=(",", ":"), allow_nan=False) + "\n")
    tmp.replace(path)


def read_predictions(path):
    with gzip.open(path, "rt", encoding="utf-8") as f:
        return [json.loads(line) for line in f]


@torch.no_grad()
def infer_dataset(adapter, model, root, records, protocol, device, workers=0, loader=None):
    if loader is None: loader = evaluation_loader(root, records, protocol, adapter.name, workers)
    output = []
    for images, targets in loader:
        predictions = adapter.predict(images.to(device, non_blocking=True), model=model)
        for t, pred in zip(targets, predictions):
            scores = pred["scores"].detach().float().cpu().numpy()
            labels = pred["labels"].detach().cpu().numpy().astype(int)
            from experiment import undo_boxes
            boxes = undo_boxes(pred["boxes"].detach().float().cpu().numpy(), t["geometry"])
            valid = (np.isfinite(scores) & np.isfinite(boxes).all(1) & (scores >= protocol["evaluation"]["conf_min"])
                     & (labels >= 0) & (labels < 5) & (boxes[:, 2] > boxes[:, 0]) & (boxes[:, 3] > boxes[:, 1]))
            order = np.flatnonzero(valid)[np.argsort(-scores[valid], kind="stable")][:protocol["evaluation"]["stored_candidates"]]
            output.append({"image_id": t["id"], "boxes": boxes[order].tolist(), "scores": scores[order].tolist(),
                           "labels": labels[order].tolist()})
    if len(output) != len(records) or {x["image_id"] for x in output} != {r["id"] for r in records}:
        raise RuntimeError("Prediction/image identity mismatch")
    return output


def evaluation_loader(root, records, protocol, name, workers=None):
    from experiment import MineDataset, make_loader, undo_boxes
    from experiment import runtime_spec
    runtime = runtime_spec(protocol, name); cfg = protocol.get("loader", {})
    workers = runtime["val_workers"] if workers is None else workers
    ds = MineDataset(root, records, protocol["size"], uint8_ipc=cfg.get("uint8_ipc", False))
    if runtime["ram_cache"]:
        if os.name == "nt" and workers: raise ValueError("Windows spawned RAM-cache workers duplicate memory")
        ds.preload()
    batch = protocol.get("models", {}).get(name, {}).get("eval_batch", 1)
    return make_loader(ds, batch, workers, persistent=cfg.get("persistent_workers", False),
                       prefetch=cfg.get("prefetch_factor", 2))


def coco_metrics(records, predictions, max_dets):
    if not records:
        return {**{k: None for k in ["AP50_95", "AP50", "AP75", "AP_small", "AP_medium", "AP_large",
                   "AR1", "AR10", "AR100", "AR_small", "AR_medium", "AR_large"]}, "per_class_AP50_95": [None]*5}, {}
    from pycocotools.coco import COCO
    from pycocotools.cocoeval import COCOeval
    images = [{"id": r["id"], "width": r["width"], "height": r["height"]} for r in records]
    annotations, result = [], []
    ids = {r["id"] for r in records}
    for r in records:
        for c, x1, y1, x2, y2 in r["boxes"]:
            annotations.append({"id": len(annotations)+1, "image_id": r["id"], "category_id": int(c)+1,
                                "bbox": [x1, y1, x2-x1, y2-y1], "area": (x2-x1)*(y2-y1), "iscrowd": 0})
    for pred in predictions:
        if pred["image_id"] not in ids:
            continue
        for b, score, c in zip(pred["boxes"], pred["scores"], pred["labels"]):
            result.append({"image_id": pred["image_id"], "category_id": int(c)+1,
                           "bbox": [b[0], b[1], b[2]-b[0], b[3]-b[1]], "score": float(score)})
    gt = COCO()
    gt.dataset = {"images": images, "annotations": annotations, "categories": [{"id": i+1, "name": str(i)} for i in range(5)], "info": {}}
    with contextlib.redirect_stdout(io.StringIO()):
        gt.createIndex()
        if result:
            dt = gt.loadRes(result)
        else:
            dt = COCO()
            dt.dataset = {**gt.dataset, "annotations": []}
            dt.createIndex()
        evaluator = COCOeval(gt, dt, "bbox")
        evaluator.params.imgIds = sorted(ids)
        evaluator.params.catIds = [1, 2, 3, 4, 5]
        evaluator.params.maxDets = max_dets
        evaluator.evaluate()
        evaluator.accumulate()
        evaluator.summarize()
    def value(x):
        return float(x) if x >= 0 else None
    metrics = dict(zip(["AP50_95", "AP50", "AP75", "AP_small", "AP_medium", "AP_large", "AR1", "AR10", "AR100",
                        "AR_small", "AR_medium", "AR_large"], map(value, evaluator.stats)))
    precision = evaluator.eval["precision"]  # IoU, recall, category, area, maxDets
    per_class = []
    for c in range(5):
        a = precision[:, :, c, 0, -1]
        per_class.append(float(a[a >= 0].mean()) if (a >= 0).any() else None)
    metrics["per_class_AP50_95"] = per_class
    arrays = {"coco_precision": precision, "coco_recall": evaluator.eval["recall"],
              "coco_scores": evaluator.eval["scores"], "iou_thresholds": evaluator.params.iouThrs,
              "recall_thresholds": evaluator.params.recThrs}
    return metrics, arrays


def iou_one(box, boxes):
    boxes = np.asarray(boxes, dtype=float).reshape(-1, 4)
    a = np.maximum(box[:2], boxes[:, :2])
    b = np.minimum(box[2:], boxes[:, 2:])
    intersect = np.maximum(b-a, 0).prod(axis=1)
    area = np.maximum(box[2:]-box[:2], 0).prod()
    other = np.maximum(boxes[:, 2:]-boxes[:, :2], 0).prod(axis=1)
    return intersect / np.maximum(area+other-intersect, 1e-12)


def threshold_metrics(records, predictions, grid, match_iou=0.5, fixed=None):
    by_id = {r["id"]: r for r in records}
    truth = np.zeros(5, int)
    scores, classes, correct, image_ids = [], [], [], []
    for record in records:
        for row in record["boxes"]:
            truth[row[0]] += 1
    for pred in predictions:
        gt = by_id[pred["image_id"]]["boxes"]
        used = set()
        order = np.argsort(-np.asarray(pred["scores"]), kind="stable")
        for index in order:
            box = np.array(pred["boxes"][index], dtype=float)
            c = pred["labels"][index]
            candidates = [i for i, row in enumerate(gt) if row[0] == c and i not in used]
            hit = False
            if candidates:
                overlaps = iou_one(box, [gt[i][1:] for i in candidates])
                j = int(np.argmax(overlaps))
                if overlaps[j] >= match_iou:
                    used.add(candidates[j])
                    hit = True
            scores.append(pred["scores"][index]); classes.append(c)
            correct.append(hit); image_ids.append(pred["image_id"])
    scores, classes, correct = np.array(scores), np.array(classes, int), np.array(correct, bool)
    image_ids = np.array(image_ids, int)
    thresholds = np.asarray(grid if fixed is None else [fixed], dtype=float)
    values = []
    for threshold in thresholds:
        keep = scores >= threshold
        tp = np.array([np.sum(keep & correct & (classes == c)) for c in range(5)])
        fp = np.array([np.sum(keep & ~correct & (classes == c)) for c in range(5)])
        fn = truth - tp
        precision = tp / np.maximum(tp+fp, 1)
        recall = tp / np.maximum(truth, 1)
        f1 = 2*tp / np.maximum(2*tp+fp+fn, 1)
        present = truth > 0
        macro = float(f1[present].mean()) if present.any() else None
        backgrounds = {r["id"] for r in records if not r["boxes"]}
        fp_images = set(image_ids[keep]) & backgrounds
        values.append({"threshold": float(threshold), "macro_F1": macro,
                       "macro_P": float(precision[present].mean()) if present.any() else None,
                       "macro_R": float(recall[present].mean()) if present.any() else None,
                       "TP": tp.tolist(), "FP": fp.tolist(), "FN": fn.tolist(), "per_class_F1": f1.tolist(),
                       "background_images": len(backgrounds), "background_FP_images": len(fp_images),
                       "background_FPR": len(fp_images)/len(backgrounds) if backgrounds else None})
    # Predeclared tie breaker: higher threshold at the same macro-F1.
    best = max(values, key=lambda v: (-1 if v["macro_F1"] is None else v["macro_F1"], v["threshold"]))
    arrays = {"thresholds": thresholds, "macro_F1": np.array([np.nan if v["macro_F1"] is None else v["macro_F1"] for v in values]),
              "ranked_scores": scores, "ranked_class": classes, "ranked_TP": correct, "ranked_image_id": image_ids}
    return best, arrays


def evaluate_predictions(records, predictions, protocol, extended=False, threshold=None):
    metrics, arrays = coco_metrics(records, predictions, protocol["evaluation"]["coco_maxDets"])
    metrics.update(images=len(records), boxes=sum(len(r["boxes"]) for r in records),
                   background_images=sum(not r["boxes"] for r in records),
                   candidate_conf_min=protocol["evaluation"]["conf_min"],
                   stored_candidate_limit=protocol["evaluation"]["stored_candidates"],
                   coco_maxDets=protocol["evaluation"]["coco_maxDets"])
    metrics["class_box_counts"] = [sum(b[0] == c for r in records for b in r["boxes"]) for c in range(5)]
    metrics["class_positive_image_counts"] = [sum(any(b[0] == c for b in r["boxes"]) for r in records) for c in range(5)]
    if extended:
        point, curve = threshold_metrics(records, predictions, protocol["evaluation"]["threshold_grid"],
                                        protocol["evaluation"]["match_iou"], threshold)
        metrics["operating_point"] = point
        metrics["operating_point_source"] = "val selected" if threshold is None else "frozen val threshold"
        arrays.update(curve)
        arrays["confusion_counts"] = confusion_counts(records, predictions, point["threshold"], protocol["evaluation"]["match_iou"])
        metrics["confusion_definition"] = "GT rows / prediction columns, 0..4 foreground; index5 unmatched. Same-class TP assigned first, then unmatched wrong-class IoU matches. Bottom-right is undefined, not true negatives."
        for light in ["day", "night"]:
            subset = [r for r in records if r["light"] == light]
            m, _ = coco_metrics(subset, predictions, protocol["evaluation"]["coco_maxDets"])
            op, _ = threshold_metrics(subset, [x for x in predictions if x["image_id"] in {r["id"] for r in subset}],
                                      [], protocol["evaluation"]["match_iou"], point["threshold"])
            counts = [sum(b[0] == c for r in subset for b in r["boxes"]) for c in range(5)]
            metrics[light] = {**m, "images": len(subset), "boxes": sum(len(r["boxes"]) for r in subset),
                "background_images": sum(not r["boxes"] for r in subset), "class_box_counts": counts,
                "class_positive_image_counts": [sum(any(b[0] == c for b in r["boxes"]) for r in subset) for c in range(5)],
                "small_GT_diagnostic_flags": [n < 30 for n in counts], "operating_point": op,
                "interpretation": "descriptive subgroup diagnostic; GT<30 flag is a project reporting rule, not a significance threshold; composition and source confounding prevent causal lighting claims"}
    return metrics, arrays


def confusion_counts(records, predictions, threshold, match_iou):
    by_id = {r["id"]: r for r in records}
    matrix = np.zeros((6, 6), dtype=np.int64)
    for pred in predictions:
        gt = by_id[pred["image_id"]]["boxes"]
        keep = [i for i in np.argsort(-np.array(pred["scores"]), kind="stable") if pred["scores"][i] >= threshold]
        used_gt, used_pred = set(), set()
        for same_class in [True, False]:
            for i in keep:
                if i in used_pred: continue
                candidates = [j for j, row in enumerate(gt) if j not in used_gt and (
                    row[0] == pred["labels"][i] if same_class else row[0] != pred["labels"][i])]
                if not candidates: continue
                overlaps = iou_one(np.array(pred["boxes"][i]), [gt[j][1:] for j in candidates])
                best = int(np.argmax(overlaps))
                if overlaps[best] >= match_iou:
                    j = candidates[best];used_gt.add(j);used_pred.add(i)
                    matrix[gt[j][0], pred["labels"][i]] += 1
        for i in keep:
            if i not in used_pred: matrix[5, pred["labels"][i]] += 1
        for j, row in enumerate(gt):
            if j not in used_gt: matrix[row[0], 5] += 1
    return matrix


def plotting(protocol):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib import font_manager
    family = protocol["font_family"]
    font_path = font_manager.findfont(font_manager.FontProperties(family=family), fallback_to_default=False)
    matplotlib.rcParams.update({"font.family": family, "font.size": protocol["font_size"],
        "axes.labelsize": 9, "xtick.labelsize": 8, "ytick.labelsize": 8, "legend.fontsize": 8,
        "pdf.fonttype": 42, "ps.fonttype": 42, "svg.fonttype": "none", "axes.spines.top": False,
        "axes.spines.right": False, "savefig.facecolor": "white",
        "axes.formatter.use_mathtext": True, "mathtext.fontset": "dejavusans"})
    return plt, Path(font_path)


def export_figure(fig, folder, name, protocol, extra=None):
    from experiment import write_json, sha
    plt, font = plotting(protocol)
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    fig.savefig(folder / (name + ".pdf"))
    fig.savefig(folder / (name + ".svg"))
    fig.savefig(folder / (name + ".png"), dpi=protocol["figure_dpi"])
    write_json(folder / (name + "_figure.json"), {"font": str(font), "font_sha256": sha(font),
               "font_family": protocol["font_family"], "raster_dpi": protocol["figure_dpi"],
               "designed_width_mm": fig.get_size_inches()[0]*25.4,
               "svg_note": "Editable SVG text requires the font; PDF embeds TrueType fonts",
               "data": extra or {}})
    plt.close(fig)


def preview(args):
    from experiment import load_work, photo, read_json, write_json
    work, p, data, root = load_work(args.work)
    plt, _ = plotting(p)
    train = [r for r in data["records"] if r["split"] == "train"]
    seed = 42
    cache = work / "augmentation" / f"seed{seed}"
    schedule = dict(np.load(cache / "schedule.npz"))
    # Deterministic stratified representatives, including all classes and empty
    # backgrounds. Choose small objects first in each class/light group.
    selected = []
    for light in ["day", "night"]:
        for c in range(6):
            candidates = [(i, r) for i, r in enumerate(train) if r["light"] == light and (
                not r["boxes"] if c == 5 else any(b[0] == c for b in r["boxes"]))]
            candidates.sort(key=lambda pair: min(((b[3]-b[1])*(b[4]-b[2]) for b in pair[1]["boxes"] if b[0] == c), default=0))
            for pair in candidates[:3]:
                if pair[0] not in [i for i, _ in selected]:
                    selected.append(pair)
    samples = []
    folder = work / "preview"
    folder.mkdir(exist_ok=True)
    for index, (i, r) in enumerate(selected):
        with Image.open(root / r["image"]) as im:
            raw = np.array(im.convert("RGB"))
        off = photo(raw, schedule["off_op"][i], schedule["off_value"][i])
        on = photo(raw, schedule["on_op"][0, i], schedule["on_value"][0, i])
        both = photo(off, schedule["on_op"][0, i], schedule["on_value"][0, i])
        fig, axes = plt.subplots(2, 4, figsize=(150/25.4, 70/25.4), constrained_layout=True)
        if r["boxes"]:
            b = min(r["boxes"], key=lambda b: (b[3]-b[1])*(b[4]-b[2]))[1:]
            x1, y1, x2, y2 = [int(v) for v in b]
            pad = 8
            roi = (max(0, x1-pad), max(0, y1-pad), min(raw.shape[1], x2+pad), min(raw.shape[0], y2+pad))
        else:
            roi = (0, 0, raw.shape[1], raw.shape[0])
        for j, (title, rgb) in enumerate(zip(["Original", "Offline", "Online (epoch 1)", "Offline then online"], [raw, off, on, both])):
            axes[0, j].imshow(rgb); axes[0, j].set_title(title, fontsize=8)
            axes[1, j].imshow(rgb[roi[1]:roi[3], roi[0]:roi[2]], interpolation="nearest")
            for row in range(2): axes[row, j].axis("off")
        fig.suptitle(r["light"] + " | " + str(r["id"]), fontsize=9)
        parameters = {"image_id": r["id"], "image": r["image"], "light": r["light"], "roi": roi,
                      "off_operation": int(schedule["off_op"][i]), "off_value": float(schedule["off_value"][i]),
                      "on_operation": int(schedule["on_op"][0, i]), "on_value": float(schedule["on_value"][0, i]),
                      "example_is_forced_for_display": True}
        export_figure(fig, folder, f"augmentation_{index+1:02d}", p, parameters)
        # Check allowed extreme compositions, including same operation twice.
        amp = p["augment"][r["light"] + "_amplitude"]
        extreme_rows = []
        for op in range(3):
            for factor in [1-amp, 1+amp]:
                x = photo(photo(raw, op, factor), op, factor)
                extreme_rows.append(x[roi[1]:roi[3], roi[0]:roi[2]])
        fig, axes = plt.subplots(2, 3, figsize=(150/25.4, 65/25.4), constrained_layout=True)
        for ax, rgb, title in zip(axes.flat, extreme_rows, ["Brightness low x2", "Brightness high x2", "Contrast low x2", "Contrast high x2", "Gamma low x2", "Gamma high x2"]):
            ax.imshow(rgb, interpolation="nearest"); ax.set_title(title, fontsize=8); ax.axis("off")
        export_figure(fig, folder, f"extremes_{index+1:02d}", p, parameters)
        samples.append(parameters)
    write_json(folder / "samples.json", samples)
    # One compact panel explicitly demonstrates fresh online draws across epochs.
    chosen=[]
    for light in ["day","night"]:
        chosen.append(next((pair for pair in selected if pair[1]["light"]==light),None))
    if all(pair is not None for pair in chosen):
        fig,axes=plt.subplots(2,5,figsize=(150/25.4,75/25.4),constrained_layout=True)
        epoch_ids=[0,p["epochs"]//2,p["epochs"]-1]
        identities=[]
        for row,(i,r) in enumerate(chosen):
            with Image.open(root/r["image"]) as im:raw=np.array(im.convert("RGB"))
            example=next(x for x in samples if x["image_id"]==r["id"]);roi=example["roi"]
            views=[raw,photo(raw,schedule["off_op"][i],schedule["off_value"][i])]+[
                photo(raw,schedule["on_op"][e,i],schedule["on_value"][e,i]) for e in epoch_ids]
            titles=["Original","Offline (fixed)"]+["Online e"+str(e+1) for e in epoch_ids]
            for col,(rgb,title) in enumerate(zip(views,titles)):
                axes[row,col].imshow(rgb[roi[1]:roi[3],roi[0]:roi[2]],interpolation="nearest")
                axes[row,col].set_title(title,fontsize=8);axes[row,col].axis("off")
            identities.append({"image_id":r["id"],"light":r["light"],"roi":roi,"online_epochs":[e+1 for e in epoch_ids]})
        export_figure(fig,folder,"online_epoch_examples",p,{"examples":identities,"display":"forced transforms for visual quality control, independent of epoch mask"})
    print("Representative train previews including tiny-object ROIs:", len(samples), flush=True)


def doctor_models(work, p, data, root, device, models):
    from experiment import MineDataset, collate, move_targets, seed_all, write_json, read_json, sha, environment, script_hashes
    from model_adapters import Adapter, tensor_hash
    train = [r for r in data["records"] if r["split"] == "train"]
    chosen = [next(r for r in train if r["boxes"]), next(r for r in train if not r["boxes"])]
    ds = MineDataset(root, chosen, p["size"], uint8_ipc=p.get("loader", {}).get("uint8_ipc", False))
    identity = {"protocol_sha256": sha(work / "protocol.json"), "environment": environment(), "scripts": script_hashes()}
    prior = read_json(work / "doctor.json") if (work / "doctor.json").exists() else {}
    results = prior.get("models", {}) if prior.get("identity") == identity else {}
    for name in models:
        from experiment import setup_device, runtime_spec
        setup_device(str(device), p, runtime_spec(p, name))
        count = p["models"][name]["microbatch"]
        images, targets = collate([ds[i%2] for i in range(count)])
        images, targets = images.to(device), move_targets(targets, device)
        seed_all(42)
        a = Adapter(name, work / "assets", device, p["loss_schedule_epochs"], p["size"])
        initial = tensor_hash(a.model)
        ema = copy.deepcopy(a.model).eval()
        optimizer = a.optimizer(p["models"][name])
        a.model.train()
        amp = p["amp"] and device.type == "cuda"
        with torch.autocast(device_type=device.type, enabled=amp):
            loss, items = a.loss(images, targets)
        if not torch.isfinite(loss): raise AssertionError("Mixed empty/positive loss not finite")
        loss.backward()
        gradients = [x.grad for x in a.model.parameters() if x.grad is not None]
        if not gradients or not all(torch.isfinite(x).all() for x in gradients):
            raise AssertionError("Invalid backward gradients")
        optimizer.step()
        ema.load_state_dict(a.model.state_dict())
        a.model.zero_grad(set_to_none=True)
        empty = [{**t, "boxes": t["boxes"][:0], "labels": t["labels"][:0]} for t in targets]
        with torch.autocast(device_type=device.type, enabled=amp):
            empty_loss, _ = a.loss(images, empty)
        if not torch.isfinite(empty_loss): raise AssertionError("All-background loss not finite")
        empty_loss.backward()
        if not all(torch.isfinite(x.grad).all() for x in a.model.parameters() if x.grad is not None):
            raise AssertionError("All-background backward produced nonfinite gradients")
        a.model.zero_grad(set_to_none=True)
        a.model.eval()
        predictions = a.predict(images, model=ema)
        for r in predictions:
            if r["boxes"].shape[-1] != 4 or not torch.isfinite(r["boxes"]).all(): raise AssertionError("Bad decoded boxes")
            if len(r["labels"]) and not ((r["labels"] >= 0) & (r["labels"] < 5)).all(): raise AssertionError("Bad class mapping")
        results[name] = {"mixed_loss": float(loss.detach()), "empty_loss": float(empty_loss.detach()),
                         "prediction_counts": [len(r["scores"]) for r in predictions],
                         "initial_tensor_sha256": initial, "input_shape": list(images.shape),
                         "pretrained_load": a.load_report, "optimizer_step_and_ema_copy": True}
        write_json(work / "doctor.json", {"identity": identity, "models": results})
        print("PASS model interface (not an accuracy experiment):", name, flush=True)
        del a, ema, optimizer, loss, empty_loss, gradients, predictions, items
        if device.type == "cuda": torch.cuda.empty_cache()


def write_csv(path, records):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fields = list(dict.fromkeys(k for r in records for k in r))
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader(); writer.writerows({k:json.dumps(v) if isinstance(v,(list,dict)) else v for k,v in r.items()} for r in records)


def profile_optimizer_step(scaler, optimizer, parameters, clip_grad, amp):
    """Use GradScaler's skip/backoff semantics; a real non-AMP failure stays fatal."""
    scaler.unscale_(optimizer)
    norm = torch.nn.utils.clip_grad_norm_(parameters, clip_grad)
    finite = bool(torch.isfinite(norm))
    if not finite and not amp:
        raise FloatingPointError("Nonfinite profiling gradient without AMP")
    old = scaler.get_scale()
    scaler.step(optimizer)
    scaler.update()
    new = scaler.get_scale()
    skipped = new < old
    optimizer.zero_grad(set_to_none=True)
    if not finite and not skipped:
        raise FloatingPointError("Nonfinite gradient norm not rejected by GradScaler; inspect true gradient range")
    return {"gradient_norm": float(norm) if finite else None, "scale_before": old,
            "scale_after": new, "skipped": skipped}


def profile(args):
    """Staged, retained performance probes; never accuracy-based selection."""
    import gc
    import itertools
    from experiment import (load_work, setup_device, MineDataset, make_loader, move_targets,
        write_json, seed_all, environment, script_hashes, digest, resource_limits, runtime_spec,
        shm_estimate, timestamp, sha, EpochSampler, train_one, reduced_loss_values, vram_budget,
        AdaptiveSchedule, is_resource_error, smaller_runtime, ResourceUnavailableError, active_models, defer_model)
    from model_adapters import Adapter, MODEL_IDS
    work, p, data, root = load_work(args.work)
    if (work / "frozen.json").exists(): raise ValueError("Tune only before freeze; use a new work directory")
    if min(args.warmup_updates, args.measure_updates, args.repeats, args.recheck_top) < 1: raise ValueError("Probe counts must be positive")
    if not 0 <= args.min_seconds <= 60: raise ValueError("min-seconds must be between0 and60")
    if args.ram_cache == "both" and args.stage != "loader": raise ValueError("Compare RAM on/off in the loader stage")
    if any(b < 1 or p["target_batch"] % b for b in args.microbatches): raise ValueError("Training microbatches must divide target_batch")
    if any(w < 0 for w in args.worker_counts) or any(t < 1 for t in args.cpu_threads): raise ValueError("Invalid worker/thread candidate")
    if any(b < 1 for b in args.eval_batches): raise ValueError("Invalid eval batch")
    device = setup_device(args.device, p)
    if device.type != "cuda": raise ValueError("Profile on the intended CUDA GPU")
    limits = resource_limits()
    train = [r for r in data["records"] if r["split"] == "train"]
    val = [r for r in data["records"] if r["split"] == "val"]
    cache = work / "augmentation/seed42"
    schedule = dict(np.load(cache / "schedule.npz"))
    models = args.models or active_models(work)
    proposals = {}
    if getattr(args, "resume_latest", False):
        # Old recommendations are only proposals: new measurements, AMP handling,
        # headroom checks and finalist repeats are mandatory under the current source.
        for previous in sorted((work / "profiling").glob(args.stage + "_*.json")):
            old = json.loads(previous.read_text(encoding="utf-8"))
            tag = old.get("identity", {})
            if tag.get("data") == data["fingerprint"] and tag.get("environment") == environment() and tag.get("assets") == sha(work / "assets/assets.json"):
                for name, value in old.get("recommendations", {}).items():
                    proposals[name] = {"trial": value["trial"], "source": str(previous), "sha256": sha(previous)}
    identity = {"protocol": digest(p), "data": data["fingerprint"], "scripts": script_hashes(),
                "environment": environment(), "assets": sha(work / "assets/assets.json"),
                "arguments": {k: v for k, v in vars(args).items() if k != "work"}}
    stamp = timestamp().replace(":", "").replace(".", "")
    report_path = work / "profiling" / (args.stage+"_"+stamp+"_"+digest(identity)[:8]+".json")
    report = {"identity": identity, "resources": limits, "results": [], "recommendations": {},
        "revalidated_proposals": proposals,
        "scope": "engineering only; no AP-based tuning; strongest tested throughput is not a global optimum",
        "training_policy": "Aboth actual shared 50% mask, same effective batch32/AMP/EMA/native losses; steady probe excludes startup and cache loading",
        "eval_policy": "FP32 forward/native postprocess/CPU prediction conversion; resident training model, EMA and optimizer states; no AP in timing"}
    write_json(report_path, report)

    decoded_training = None
    candidate_diagnostics = {}

    def candidate(name, trial):
        nonlocal decoded_training, candidate_diagnostics
        candidate_diagnostics = {"model": name, "trial": trial, "updates": []}
        q = copy.deepcopy(p); q["models"][name].update(trial)
        runtime = runtime_spec(q, name); cfg = q.get("loader", {})
        setup_device(args.device, q, runtime); seed_all(42)
        budget = vram_budget(q, device)
        ds = MineDataset(root, train, q["size"], "Aboth", schedule, cache,
                         uint8_ipc=cfg.get("uint8_ipc", False))
        if runtime["ram_cache"]:
            if decoded_training is None:
                ds.preload()
                for pixels in ds.pixels.values(): pixels.setflags(write=False)
                decoded_training = ds.pixels
            else:
                ds.pixels = decoded_training
        batch = trial["microbatch"]
        updates = args.warmup_updates + max(args.measure_updates, 500) + 20 if args.stage != "eval" else 20
        order = [int(schedule["order"][0, i % len(train)]) for i in range(q["target_batch"]*updates)]
        sampler = EpochSampler(); sampler.set_epoch(0, order)
        loader = make_loader(ds, batch, runtime["workers"], sampler, 42,
            persistent=cfg.get("persistent_workers", False), prefetch=cfg.get("prefetch_factor", 2))
        adapter = Adapter(name, work / "assets", device, q["loss_schedule_epochs"], q["size"])
        optimizer = adapter.optimizer(q["models"][name])
        candidate_diagnostics["learning_rates"] = AdaptiveSchedule(optimizer, q).begin(1)
        ema = copy.deepcopy(adapter.model).eval().requires_grad_(False)
        scaler = torch.amp.GradScaler("cuda", enabled=q["amp"], init_scale=128.)
        adapter.model.train(); optimizer.zero_grad(set_to_none=True)
        iterator = iter(loader); wait = 0.; start = None
        accumulate = q["target_batch"] // batch
        successful = stable = amp_skips = 0
        warmup_target = 1 if args.stage == "eval" else args.warmup_updates
        for update in range(updates):
            if stable >= warmup_target and start is None and args.stage != "eval":
                torch.cuda.synchronize(device); torch.cuda.reset_peak_memory_stats(device); start = time.perf_counter()
                wait = 0.
            native_losses = {}
            for micro in range(accumulate):
                tick = time.perf_counter(); images, targets = next(iterator)
                if start is not None: wait += time.perf_counter()-tick
                images = images.to(device, non_blocking=True); targets = move_targets(targets, device)
                with torch.autocast("cuda", enabled=q["amp"]): loss, items = adapter.loss(images, targets, 0, update*accumulate+micro)
                if not torch.isfinite(loss): raise FloatingPointError("Nonfinite profiling loss")
                scaler.scale(loss/accumulate).backward()
                for key, value in reduced_loss_values(items).items():
                    native_losses[key] = native_losses.get(key, 0.) + value/accumulate
            step = profile_optimizer_step(scaler, optimizer, adapter.model.parameters(), q["clip_grad"], q["amp"])
            candidate_diagnostics["updates"].append({"attempt": update+1, "native_losses": native_losses, **step})
            if step["skipped"]:
                amp_skips += 1
                if amp_skips > 10:
                    raise FloatingPointError("More than10 AMP overflows in profiling; persistent instability is not accepted")
                # Allow bounded calibration, then require a new uninterrupted finite
                # warmup+timing window. Skipped updates never enter throughput or EMA.
                stable = 0; start = None; wait = 0.
                continue
            successful += 1; stable += 1
            with torch.no_grad():
                source = adapter.model.state_dict(); decay = .9999*(1-math.exp(-successful/2000))
                for key, target in ema.state_dict().items():
                    target.mul_(decay).add_(source[key].detach(), alpha=1-decay) if target.is_floating_point() else target.copy_(source[key])
            if args.stage == "eval": break
            if start is not None and stable-warmup_target >= args.measure_updates and time.perf_counter()-start >= args.min_seconds:
                break
        if not successful:
            raise FloatingPointError("No successful optimizer update in profiling")
        if args.stage == "eval":
            # Keep training-state VRAM resident, just as at formal epoch validation.
            # Formal validation retains the last training batch/loss references.
            # Keep those here too, so an eval batch is not selected with unrealistically free VRAM.
            del iterator, loader
            adapter.model.eval(); ema.eval()
            records = [val[i] for i in np.linspace(0, len(val)-1, min(128, len(val)), dtype=int)]
            evaluation = evaluation_loader(root, records, q, name, runtime["val_workers"])
            with torch.inference_mode():
                infer_dataset(adapter, ema, root, records, q, device, loader=evaluation)
                torch.cuda.synchronize(device); torch.cuda.reset_peak_memory_stats(device); start = time.perf_counter()
                outputs = infer_dataset(adapter, ema, root, records, q, device, loader=evaluation)
            visits = len(outputs)
        else:
            visits = (stable-warmup_target)*q["target_batch"]
            if start is None or visits <= 0 or time.perf_counter()-start < args.min_seconds:
                raise RuntimeError("Probe hit its bounded update limit before minimum duration")
        torch.cuda.synchronize(device); seconds = time.perf_counter()-start
        peak = torch.cuda.max_memory_reserved(device); total = torch.cuda.get_device_properties(device).total_memory
        return {"status": "ok", "images_per_second": visits/seconds, "seconds": seconds, "images": visits,
            "host_next_batch_wait_ms": wait*1000 if args.stage != "eval" else None,
            "peak_allocated_bytes": torch.cuda.max_memory_allocated(device), "peak_reserved_bytes": peak,
            "vram_budget_bytes": budget, "safe_headroom": peak <= budget*q.get("runtime", {}).get("profile_budget_fraction", .9),
            "finite_gradients": True, "successful_updates": successful, "AMP_skipped_groups": amp_skips,
            "timing_policy": "uninterrupted finite window after bounded AMP calibration; excludes calibration time",
            "diagnostics": candidate_diagnostics}

    def measure_trial(name, trial, phase, repeats):
        measured = []
        for repeat in range(repeats):
            if (work / "stop.request.json").exists(): raise KeyboardInterrupt("User stop request between engineering candidates")
            try:
                result = candidate(name, trial)
            except FloatingPointError as exc:
                result = {"status": "numerically_unstable", "error": str(exc), "diagnostics": candidate_diagnostics}
            except Exception as exc:
                if not is_resource_error(exc): raise
                result = {"status": "oom" if isinstance(exc, torch.cuda.OutOfMemoryError) else "host_resource", "error": str(exc)}
            finally:
                gc.collect(); torch.cuda.empty_cache()
            row = {"model": name, "phase": phase, "trial": trial, "repeat": repeat+1, **result}
            measured.append(row); report["results"].append(row); write_json(report_path, report)
            print(json.dumps({k:v for k,v in row.items() if k != "diagnostics"}), flush=True)
            if row["status"] != "ok" or not row["safe_headroom"]: break
        if len(measured) == repeats and all(r["status"] == "ok" and r["safe_headroom"] for r in measured):
            return {"trial": trial, "median_images_per_second": float(np.median([r["images_per_second"] for r in measured])),
                    "samples": [r["images_per_second"] for r in measured]}

    def screen_and_recheck(name, trials):
        groups = []
        for trial in trials:
            required = shm_estimate(trial["microbatch"], trial["workers"], p["size"],
                                    p["loader"]["prefetch_factor"], p["loader"].get("uint8_ipc", False))
            if args.stage == "eval":
                required = max(required, shm_estimate(trial["eval_batch"], trial["val_workers"], p["size"],
                    p["loader"]["prefetch_factor"], p["loader"].get("uint8_ipc", False)))
            reason = None
            if max(trial["cpu_threads"], trial["workers"], trial["val_workers"]) > limits["effective_cpus"]: reason = "CPU allocation exceeded"
            if limits["shm_free_bytes"] is not None and required > .8*limits["shm_free_bytes"]: reason = "shared memory estimate exceeds safe availability; workers0 remains valid"
            if os.name == "nt" and max(trial["workers"], trial["val_workers"]) and trial["ram_cache"]: reason = "Windows spawn duplicates RAM caches"
            available = resource_limits().get("available_ram_bytes")
            cache_bytes = sum(r["width"]*r["height"]*3 for r in train)*2 if trial["ram_cache"] and decoded_training is None else 0
            # Formal epoch validation keeps persistent training workers resident.
            host_workers = trial["workers"]+trial["val_workers"] if args.stage == "eval" else trial["workers"]
            host_need = cache_bytes+(2+host_workers*.5+p.get("runtime", {}).get("ram_reserve_gib", 4.))*1024**3
            if available is not None and available < host_need: reason = "host RAM reserve would be exceeded; close other applications or reduce workers/cache"
            if reason:
                report["results"].append({"model": name, "trial": trial, "status": "skipped_resource", "reason": reason})
                write_json(report_path, report); continue
            group = measure_trial(name, trial, "screen", args.repeats)
            if group: groups.append(group)
        if not groups: return None
        # Recheck the fastest candidates with longer windows to limit short-probe noise.
        # If the first two fail, test the next measured safe candidate rather than aborting.
        finalists = sorted(groups, key=lambda g: g["median_images_per_second"], reverse=True)
        groups = []
        original_counts = args.measure_updates, args.min_seconds
        args.measure_updates, args.min_seconds = max(6, args.measure_updates*2), max(5., args.min_seconds)
        try:
            for finalist in finalists:
                group = measure_trial(name, finalist["trial"], "finalist", max(2, args.repeats))
                if group: groups.append(group)
                if len(groups) >= args.recheck_top: break
        finally:
            args.measure_updates, args.min_seconds = original_counts
        return max(groups, key=lambda g: g["median_images_per_second"]) if groups else None

    for name in models:
        if args.stage == "confirm":
            while True:
                q = copy.deepcopy(p); q.update(epochs=2, checkpoint_milestones=[])
                q["early_stop"]["enabled"] = False
                q["models"] = {name: copy.deepcopy(p["models"][name])}
                signature = digest({"protocol": q, "data": data["fingerprint"], "scripts": script_hashes(),
                                    "environment": environment(), "assets": identity["assets"]})
                destination = work / "engineering_checks_NOT_formal" / ("full_epoch_"+name+"_"+signature[:16])
                run_path = destination / "runs" / f"{name}_Aboth_seed42"
                try:
                    status_path = run_path / "status.json"
                    previous = json.loads(status_path.read_text()) if status_path.exists() else {}
                    valid = previous.get("status") == "completed" and previous.get("image_visits") == 2*len(train)
                    valid = valid and bool(previous.get("artifacts")) and all((run_path/file).exists() and sha(run_path/file) == value for file,value in previous.get("artifacts", {}).items())
                    if not valid:
                        train_one(destination, q, data, root, "ENGINEERING_FULL_EPOCH_"+signature, name, "Aboth", 42, device,
                            assets_root=work / "assets", augmentation_root=work / "augmentation", control_root=work)
                    history = json.loads((run_path / "history.json").read_text())
                    status = json.loads(status_path.read_text())
                    row = {"model": name, "status": "ok", "path": str(destination), "epochs": 2,
                        "recipe": p["models"][name], "recipe_signature": signature,
                        "second_epoch_train_plus_val_seconds": history[-1]["epoch_seconds"],
                        "total_accounted_wall_seconds": status["accounted_wall_seconds"],
                        "last_resume_bytes": (run_path / "last_resume.pt").stat().st_size,
                        "scope": "full train2748/val604 engineering confirmation; never thesis accuracy results"}
                    report["results"].append(row)
                    break
                except Exception as exc:
                    if not is_resource_error(exc): raise
                    safer = smaller_runtime({**runtime_spec(p, name), **p["models"][name]})
                    report.setdefault("resource_fallbacks", []).append({"model": name, "error": str(exc),
                        "before": copy.deepcopy(p["models"][name]), "after": safer, "failed_path_retained": str(destination)})
                    write_json(report_path, report)
                    if safer is None:
                        defer_model(work, name, exc, "full_confirmation")
                        report["results"].append({"model": name, "status": "deferred_resource", "epochs": 0})
                        break
                    p["models"][name] = safer
                    write_json(work / "protocol.json", p)
                    print("Resource fallback before freeze:", name, safer, flush=True)
                    gc.collect(); torch.cuda.empty_cache()
            report["identity"]["protocol"] = digest(p)
            write_json(report_path, report)
            continue
        while True:
            runtime = runtime_spec(p, name); batch = p["models"][name]["microbatch"]
            cache_options = [runtime["ram_cache"]] if args.ram_cache == "current" else ([False, True] if args.ram_cache == "both" else [args.ram_cache == "on"])
            default = {"microbatch": batch, "workers": runtime["workers"], "cpu_threads": runtime["cpu_threads"],
                       "ram_cache": runtime["ram_cache"], "eval_batch": p["models"][name]["eval_batch"], "val_workers": runtime["val_workers"]}
            if args.stage == "batch":
                trials = [{**default, "microbatch": b, "workers": runtime["workers"] if args.batch_workers == "current" else 0,
                    "ram_cache": cache_options[0], "val_workers": 0} for b in sorted(set(args.microbatches))]
            elif args.stage == "loader":
                trials = [{**default, "workers": w, "cpu_threads": t, "ram_cache": ram, "val_workers": 0}
                    for w,t,ram in itertools.product(sorted(set(args.worker_counts)), sorted(set(args.cpu_threads)), cache_options)]
            else:
                trials = [{**default, "eval_batch": b, "val_workers": w, "ram_cache": cache_options[0]}
                    for b,w in itertools.product(sorted(set(args.eval_batches)), sorted(set(args.worker_counts)))]
            np.random.default_rng(42).shuffle(trials)
            proposal = proposals.pop(name, None)
            chosen = None
            if proposal:
                trial = proposal["trial"]
                required_same = ["microbatch"] if args.stage == "loader" else ["workers", "cpu_threads", "ram_cache"]
                if args.stage == "eval": required_same += ["microbatch"]
                if all(trial.get(key) == default[key] for key in required_same):
                    print("Revalidating retained proposal:", name, flush=True)
                    chosen = screen_and_recheck(name, [trial])
            begin_rows = len(report["results"])
            if chosen is None: chosen = screen_and_recheck(name, trials)
            if chosen is not None: break
            failures = report["results"][begin_rows:]
            if any(row["status"] == "numerically_unstable" for row in failures) and not any(row["status"] == "ok" for row in failures):
                raise FloatingPointError("Persistent numerical instability for "+name+"; see diagnostics in "+str(report_path))
            safer = smaller_runtime({**runtime, **p["models"][name]})
            report.setdefault("resource_fallbacks", []).append({"model": name, "before": p["models"][name], "after": safer,
                "reason": "No candidate passed repeated finite-window/resource/headroom checks"})
            write_json(report_path, report)
            if safer is None:
                defer_model(work, name, "No safe batch1/workers0 candidate; see "+str(report_path), "profile_"+args.stage)
                report["results"].append({"model": name, "status": "deferred_resource"})
                break
            p["models"][name] = safer
            decoded_training = None
            # Include a conservative fallback even if the user's grid omitted it.
            if args.stage == "batch": args.microbatches = sorted(set(args.microbatches+[safer["microbatch"]]))
            if args.stage == "loader": args.worker_counts = sorted(set(args.worker_counts+[0])); args.ram_cache = "both"
            if args.stage == "eval": args.worker_counts = sorted(set(args.worker_counts+[0])); args.ram_cache = "current"
            if args.apply: write_json(work / "protocol.json", p)
        if chosen is None: continue
        report["recommendations"][name] = chosen
        if args.apply:
            p["models"][name].update(chosen["trial"])
            # Commit each model, so an interrupted later model cannot lose prior work.
            write_json(work / "protocol.json", p)
        write_json(report_path, report)
    if args.apply and args.stage != "confirm": write_json(work / "protocol.json", p)
    report.update(applied=args.apply and args.stage != "confirm", resulting_protocol=digest(p))
    write_json(report_path, report); write_json(work / "profile.json", {"latest_report": str(report_path), **report})
    print("Saved performance evidence:", report_path, flush=True)


def benchmark(args):
    from experiment import verify_frozen, read_json, write_json, MineDataset, setup_device, sha, environment, selection_value, checked_run
    from model_adapters import Adapter, MODEL_IDS
    work, p, data, root, lock_id = verify_frozen(args.work)
    if args.a0:
        selection = {"selected_common_arm": "A0", "runs": {}}
        for name in MODEL_IDS:
            for seed in p["seeds"]:
                run, state, metric = checked_run(work, name, "A0", seed, lock_id)
                selection["runs"][run.name] = {"best_sha256": state["best_sha256"]}
    else:
        selection = read_json(work / "selection.json")
        if selection != selection_value(work, p, lock_id): raise ValueError("Frozen selection changed")
    device = setup_device(args.device, p)
    val = [r for r in data["records"] if r["split"] == "val"]
    ids = np.linspace(0, len(val)-1, 8, dtype=int)
    ds = MineDataset(root, [val[i] for i in ids], p["size"])
    images = [ds[i][0].unsqueeze(0).to(device) for i in range(len(ds))]
    for rid, chosen in selection["runs"].items():
        if (work / "stop.request.json").exists(): raise KeyboardInterrupt("User stop request between benchmark runs")
        status = read_json(work / "runs" / rid / "status.json")
        if status["arm"] not in {"A0", selection["selected_common_arm"]}: continue
        path = work / "runs" / rid / "benchmark.json"
        best = work / "runs" / rid / "best.pt"
        if sha(best) != chosen["best_sha256"]: raise ValueError("Benchmark weight changed")
        identity = {"study": lock_id, "weight_sha256": chosen["best_sha256"], "environment": environment(),
                    "input_image_ids": [val[i]["id"] for i in ids], "batch": 1, "precision": "FP32",
                    "warmup": 50, "samples": 200, "input_size": p["size"]}
        if path.exists():
            if read_json(path).get("identity") != identity:
                raise ValueError("Cached benchmark uses another environment/weight/input; do not mix machines")
            continue
        adapter = Adapter(status["model"], work / "assets", device, p["loss_schedule_epochs"], p["size"])
        adapter.model.load_state_dict(torch.load(best, map_location="cpu", weights_only=False)["model"])
        adapter.model.eval()
        times = []
        with torch.inference_mode():
            for i in range(250):
                if device.type == "cuda": torch.cuda.synchronize(device)
                start = time.perf_counter()
                result = adapter.predict(images[i % len(images)])
                if device.type == "cuda": torch.cuda.synchronize(device)
                seconds = time.perf_counter()-start
                if i >= 50: times.append(seconds*1000)
        write_json(path, {"identity": identity, "latency_ms": times, "median_ms": float(np.median(times)),
                         "p95_ms": float(np.percentile(times, 95)), "mean_ms": float(np.mean(times)),
                         "parameters": sum(x.numel() for x in adapter.model.parameters()),
                         "input_image_ids": [val[i]["id"] for i in ids], "batch": 1, "precision": "FP32",
                         "backend": "PyTorch eager", "scope": "model forward and native postprocess; preloaded GPU input; excludes decode/letterbox/H2D",
                         "warmup": 50, "samples": 200, "device": str(device), "weight_sha256": chosen["best_sha256"]})
        print("Benchmarked", rid, flush=True)
        del adapter, result
        if device.type == "cuda": torch.cuda.empty_cache()


def report(args):
    from experiment import load_work, read_json, write_json, ARMS, manifest_valid, deferred_models, digest
    from model_adapters import MODEL_IDS, NAMES
    work, p, data, root = load_work(args.work)
    if args.split == "test" and not (work / "selection.json").exists():
        raise RuntimeError("No frozen test selection")
    folder = work / "reports" / args.split
    folder.mkdir(parents=True, exist_ok=True)
    plt, font = plotting(p)
    rows, histories, completeness, fixed_budget = [], [], [], []
    denominators = []
    for split in ["train", "val", "test"]:
        for light in ["day", "night"]:
            subset = [r for r in data["records"] if r["split"] == split and r["light"] == light]
            for c, cls in enumerate(NAMES):
                count = sum(b[0] == c for r in subset for b in r["boxes"])
                denominators.append({"split": split, "light": light, "class": cls, "images": len(subset),
                    "background_images": sum(not r["boxes"] for r in subset), "GT_boxes": count,
                    "positive_images": sum(any(b[0] == c for b in r["boxes"]) for r in subset), "small_GT_diagnostic": count < 30})
    write_csv(folder / "class_light_denominators.csv", denominators)
    benchmark_common = None
    for seed in p["seeds"]:
        for name in MODEL_IDS:
            for arm in ARMS:
                run = work / "runs" / f"{name}_{arm}_seed{seed}"
                status = read_json(run / "status.json") if (run / "status.json").exists() else {"status": "pending"}
                completeness.append({"model": name, "arm": arm, "seed": seed,
                    "status": "deferred_resource" if name in deferred_models(work) else status["status"]})
                if (run / "history.json").exists():
                    for h in read_json(run / "history.json"):
                        row = {"model": name, "arm": arm, "seed": seed, **{k: v for k, v in h.items() if k not in ["losses", "lr_next"]}}
                        row.update(h["losses"]); row["lr_next"] = json.dumps(h["lr_next"])
                        histories.append(row)
                metric_file = run / (args.split + "_metrics.json")
                if name in deferred_models(work) or status["status"] != "completed" or not metric_file.exists(): continue
                if args.split == "test" and not manifest_valid(run, "test_manifest.json"): continue
                m = read_json(metric_file)
                row = {"model": name, "arm": arm, "seed": seed, "epochs": status["epoch"],
                       "best_epoch": status.get("best_epoch"), "cap_hit": status.get("cap_hit"),
                       "optimizer_updates": status.get("optimizer_updates"), "image_visits": status.get("image_visits"),
                       "pretraining_group": "extra_data" if name == "rfdetr_s" else "COCO_detection",
                       "stop_reason": status["stop_reason"], **{k: m[k] for k in ["AP50_95", "AP50", "AP75", "AP_small", "AP_medium", "AP_large"]},
                       **{f"AP_{c}": v for c, v in zip(NAMES, m["per_class_AP50_95"])},
                       "day_AP": m["day"]["AP50_95"], "night_AP": m["night"]["AP50_95"],
                       **{k: m["operating_point"][k] for k in ["threshold", "macro_F1", "macro_P", "macro_R", "background_FPR"]}}
                history = read_json(run / "history.json")
                milestone = run / "milestones/epoch100/val_metrics.json"
                if milestone.exists():
                    fixed_budget.append({"model": name, "arm": arm, "seed": seed, "epoch": 100,
                        "val_AP50_95": read_json(milestone)["AP50_95"],
                        "note": "fixed input-visit budget auxiliary comparison; not equal FLOPs or wall time"})
                row["training_hours"] = status.get("accounted_wall_seconds", history[-1]["elapsed_seconds"] if history else 0)/3600
                train_environment = read_json(run/"provenance.json")["environment"]
                row.update(training_GPU=train_environment.get("gpu"), training_platform=train_environment.get("platform"),
                           training_environment_sha256=digest(train_environment))
                if (run / "benchmark.json").exists():
                    b = read_json(run / "benchmark.json")
                    common = {k:v for k,v in b["identity"].items() if k != "weight_sha256"}
                    if b["identity"]["weight_sha256"] != status["best_sha256"]:
                        raise ValueError("Benchmark weight and result differ")
                    if benchmark_common is not None and benchmark_common != common:
                        raise ValueError("Benchmarks use different environments or timing protocols")
                    benchmark_common = common
                    row.update(latency_median_ms=b["median_ms"], latency_p95_ms=b["p95_ms"], parameters=b["parameters"])
                rows.append(row)
    write_csv(folder / "runs.csv", rows)
    write_csv(folder / "fixed_epoch100_val.csv", fixed_budget)
    write_csv(folder / "training_history.csv", histories)
    write_csv(folder / "completeness.csv", completeness)
    summary, deltas = [], []
    for name in MODEL_IDS:
        for arm in ARMS:
            group = [r for r in rows if r["model"] == name and r["arm"] == arm]
            if not group: continue
            values = np.array([r["AP50_95"] for r in group])
            summary.append({"model": name, "arm": arm, "n": len(group), "AP50_95_mean": float(values.mean()),
                            "AP50_95_SD": float(values.std(ddof=1)) if len(group)>1 else None})
            for r in group:
                baseline = next((b for b in rows if b["model"] == name and b["arm"] == "A0" and b["seed"] == r["seed"]), None)
                if baseline and arm != "A0":
                    deltas.append({"model": name, "arm": arm, "seed": r["seed"], "delta_AP_points": 100*(r["AP50_95"]-baseline["AP50_95"])})
    write_csv(folder / "summary.csv", summary)
    write_csv(folder / "paired_augmentation_deltas.csv", deltas)
    combination = []
    for name in MODEL_IDS:
        for seed in p["seeds"]:
            group = {r["arm"]: r for r in rows if r["model"] == name and r["seed"] == seed}
            if all(arm in group for arm in ARMS):
                ap = {arm: group[arm]["AP50_95"] for arm in ARMS}
                combination.append({"model": name, "seed": seed,
                    "both_minus_off_points": 100*(ap["Aboth"]-ap["Aoff"]),
                    "both_minus_on_points": 100*(ap["Aboth"]-ap["Aon"]),
                    "interaction_points": 100*(ap["Aboth"]-ap["Aoff"]-ap["Aon"]+ap["A0"])})
    write_csv(folder / "combination_increments.csv", combination)
    try:
        import openpyxl
        wb = openpyxl.Workbook(); wb.remove(wb.active)
        for name, values in [("runs", rows), ("summary", summary), ("paired_deltas", deltas), ("combination", combination), ("denominators", denominators), ("fixed_epoch100", fixed_budget), ("completeness", completeness), ("history", histories)]:
            ws = wb.create_sheet(name)
            fields = list(dict.fromkeys(k for r in values for k in r))
            ws.append(fields)
            for r in values: ws.append([json.dumps(r.get(k)) if isinstance(r.get(k),(list,dict)) else r.get(k) for k in fields])
            ws.freeze_panes = "A2"; ws.auto_filter.ref = ws.dimensions
        wb.save(folder / "results.xlsx")
    except ImportError:
        raise RuntimeError("Install pinned openpyxl to create the requested consolidated workbook")
    colors = {"A0": "#333333", "Aoff": "#0072B2", "Aon": "#009E73", "Aboth": "#D55E00"}
    markers = {"A0": "o", "Aoff": "s", "Aon": "^", "Aboth": "D"}
    # Paired class/day/night differences, including negative values and missing cells.
    paired = []
    fields = ["AP_"+n for n in NAMES]+["day_AP", "night_AP"]
    for r in rows:
        if r["arm"] != "Aboth": continue
        base = next((x for x in rows if x["model"] == r["model"] and x["seed"] == r["seed"] and x["arm"] == "A0"), None)
        if base:
            paired.append({"model": r["model"], "seed": r["seed"], **{f: 100*(r[f]-base[f]) if r[f] is not None and base[f] is not None else None for f in fields}})
    write_csv(folder / "class_light_paired_deltas.csv", paired)
    if paired:
        values = np.full((len(MODEL_IDS),7), np.nan)
        for i, name in enumerate(MODEL_IDS):
            for j, field in enumerate(fields):
                v = [r[field] for r in paired if r["model"] == name and r[field] is not None]
                if v: values[i,j] = np.mean(v)
        limit = max(1., float(np.nanmax(np.abs(values))))
        fig, axes = plt.subplots(1,2,figsize=(150/25.4,95/25.4),constrained_layout=True,gridspec_kw={"width_ratios":[5,2]})
        for ax, block, labels in [(axes[0], values[:,:5], NAMES),(axes[1], values[:,5:], ["day","night"])]:
            heat = ax.imshow(np.ma.masked_invalid(block),cmap="RdBu_r",vmin=-limit,vmax=limit,aspect="auto")
            ax.set_xticks(range(len(labels)), labels, rotation=45,ha="right")
            ax.set_yticks(range(len(MODEL_IDS)),MODEL_IDS if ax is axes[0] else [""]*len(MODEL_IDS))
            for i in range(len(MODEL_IDS)):
                for j in range(len(labels)):
                    val=block[i,j]
                    ax.text(j,i,"N/A" if np.isnan(val) else f"{val:+.1f}",ha="center",va="center",fontsize=8,
                            color="white" if np.isfinite(val) and abs(val)>.6*limit else "black")
        fig.colorbar(heat,ax=axes,shrink=.7,label="Aboth - A0 (AP percentage points)")
        export_figure(fig,folder,"class_light_deltas",p,{"source":"class_light_paired_deltas.csv","aggregation":"available paired-seed means; missing cells N/A"})
    if deltas:
        fig, ax = plt.subplots(figsize=(150/25.4, 85/25.4), constrained_layout=True)
        for j, arm in enumerate(ARMS[1:]):
            ax.scatter([], [], marker=markers[arm], color=colors[arm], label=arm, s=13)
            for i, name in enumerate(MODEL_IDS):
                vals = [r["delta_AP_points"] for r in deltas if r["model"] == name and r["arm"] == arm]
                if not vals: continue
                x = i + (j-1)*0.23
                ax.scatter(np.full(len(vals), x)+np.linspace(-0.04, .04, len(vals)), vals, s=13, color=colors[arm], marker=markers[arm])
                ax.errorbar(x, np.mean(vals), yerr=np.std(vals, ddof=1) if len(vals)>1 else 0,
                            fmt="_", capsize=2, color=colors[arm])
        ax.axhline(0, color="gray", linewidth=.8)
        ax.set_xticks(range(len(MODEL_IDS)), MODEL_IDS, rotation=35, ha="right")
        ax.set_ylabel("AP50-95 change (percentage points)"); ax.legend()
        export_figure(fig, folder, "augmentation_deltas", p, {"source": "paired_augmentation_deltas.csv", "uncertainty": "sample SD across paired seeds; points are individual seeds"})
    # Every run and every metric has its own figure; no four-arm learning overlay.
    for name in MODEL_IDS:
        for arm in ARMS:
            for seed in p["seeds"]:
                hs = [h for h in histories if h["model"] == name and h["arm"] == arm and h["seed"] == seed]
                if not hs: continue
                destination = folder / "per_run" / f"{name}_{arm}_seed{seed}"
                for field, label in [("AP50_95", "Validation AP50-95 (%)"), ("AP50", "Validation AP50 (%)"),
                                     ("AP75", "Validation AP75 (%)")]:
                    fig, ax = plt.subplots(figsize=(150/25.4, 80/25.4), constrained_layout=True)
                    ax.plot([h["epoch"] for h in hs], [100*h[field] for h in hs], color=colors[arm],
                            marker="o" if len(hs) == 1 else None)
                    ax.set(xlabel="Epoch", ylabel=label, title=f"{name} {arm} seed{seed}")
                    ax.set_ylim(0, 100)
                    export_figure(fig, destination, "learning_"+field, p, {"source": "training_history.csv", "smoothing": "none", "no_padding_after_stopping": True})
                losses = sorted({k for h in hs for k in h if k.startswith("loss") or k == "total_loss_reduced"})
                for field in losses:
                    values = [h for h in hs if field in h]
                    fig, ax = plt.subplots(figsize=(150/25.4, 80/25.4), constrained_layout=True)
                    ax.plot([h["epoch"] for h in values], [h[field] for h in values], color=colors[arm])
                    ax.set(xlabel="Epoch", ylabel=field, title=f"{name} {arm} seed{seed}")
                    export_figure(fig, destination, field, p, {"source": "training_history.csv", "comparability": "native losses differ across model families"})
                for group in range(len(json.loads(hs[0]["lr_next"]))):
                    fig, ax = plt.subplots(figsize=(150/25.4, 80/25.4), constrained_layout=True)
                    ax.plot([h["epoch"] for h in hs], [h.get("lr_used", json.loads(h["lr_next"]))[group] for h in hs])
                    ax.set(xlabel="Epoch", ylabel="Learning rate", title=f"{name} {arm} seed{seed} group{group}")
                    export_figure(fig, destination, f"learning_rate_group{group}", p, {"source": "training_history.csv"})
    speed = [r for r in rows if "latency_median_ms" in r]
    if speed:
        from matplotlib.lines import Line2D
        arm_handles = [Line2D([], [], color=colors[arm], marker=markers[arm], linestyle="none", label=arm)
                       for arm in ARMS if any(r["arm"] == arm for r in speed)]
        fig, ax = plt.subplots(figsize=(150/25.4, 85/25.4), constrained_layout=True)
        for r in speed:
            ax.scatter(r["latency_median_ms"], 100*r["AP50_95"], color=colors[r["arm"]], marker=markers[r["arm"]], s=16)
            if r["seed"] == 42: ax.annotate(r["model"]+" "+r["arm"], (r["latency_median_ms"], 100*r["AP50_95"]), fontsize=7)
        ax.set(xlabel="Batch-1 FP32 model + postprocess latency (ms)", ylabel="AP50-95 (%)")
        ax.legend(handles=arm_handles, ncol=len(arm_handles))
        export_figure(fig, folder, "accuracy_latency", p, {"source": "runs.csv", "timing": "200 samples after 50 warmup; synchronized; excludes image IO/preprocess"})
        for field,label,name in [("parameters","Parameters (million)","accuracy_parameters"),
                                 ("training_hours","Accounted run wall time (h)","accuracy_training_time")]:
            environments=sorted({r["training_environment_sha256"] for r in speed})
            groups=[speed] if field!="training_hours" or len(environments)==1 else [[r for r in speed if r["training_environment_sha256"]==env] for env in environments]
            for group in groups:
                fig,ax=plt.subplots(figsize=(150/25.4,85/25.4),constrained_layout=True)
                for r in group:
                    x=r[field]/1e6 if field=="parameters" else r[field]
                    ax.scatter(x,100*r["AP50_95"],color=colors[r["arm"]],marker=markers[r["arm"]],s=16)
                    if r["seed"]==42 and r["arm"]=="A0":ax.annotate(r["model"],(x,100*r["AP50_95"]),fontsize=8)
                ax.set(xlabel=label,ylabel="AP50-95 (%)")
                if len(groups)>1:ax.set_title(str(group[0]["training_GPU"]),fontsize=9)
                ax.legend(handles=arm_handles, ncol=len(arm_handles))
                output=name if len(groups)==1 else name+"_env_"+group[0]["training_environment_sha256"][:8]
                export_figure(fig,folder,output,p,{"source":"runs.csv","cost_note":"Training wall-time figures separated by training environment; timings from different GPUs are not directly ranked"})
    # Common-evaluator PR and confusion matrices for every measured run.
    for row in rows:
        name, arm, seed = row["model"], row["arm"], row["seed"]
        run = work / "runs" / f"{name}_{arm}_seed{seed}"
        curve = run / (args.split+"_curves.npz")
        if not curve.exists(): continue
        destination = folder / "per_run" / run.name
        a = np.load(curve)
        fig, ax = plt.subplots(figsize=(100/25.4, 85/25.4), constrained_layout=True)
        for c, cls in enumerate(NAMES):
            y = a["coco_precision"][0, :, c, 0, -1]; valid = y >= 0
            ax.plot(a["recall_thresholds"][valid], y[valid], label=cls,
                    linestyle=["-", "--", "-.", ":", (0, (4, 1, 1, 1, 1, 1))][c],
                    marker=["o", "s", "^", "D", "v"][c], markersize=2, markevery=20)
        ax.set(xlim=(0,1), ylim=(0,1), xlabel="Recall", ylabel="Precision", title=f"{name} {arm} seed{seed}")
        ax.legend(fontsize=8)
        export_figure(fig, destination, "PR", p, {"source": str(curve.relative_to(work)), "IoU": .5})
        if "confusion_counts" in a:
            matrix = a["confusion_counts"].astype(float); matrix[5,5] = np.nan
            fig, ax = plt.subplots(figsize=(100/25.4, 90/25.4), constrained_layout=True)
            ax.imshow(np.ma.masked_invalid(matrix), cmap="Blues")
            ax.set_xticks(range(6), ["0","1","2","3","4","U"]); ax.set_yticks(range(6), ["0","1","2","3","4","U"])
            for i in range(6):
                for j in range(6):
                    value = matrix[i,j]
                    ax.text(j,i,"N/A" if np.isnan(value) else str(int(value)), ha="center",va="center",fontsize=8,
                            color="white" if np.isfinite(value) and value > .6*np.nanmax(matrix) else "black")
            ax.set(xlabel="Prediction",ylabel="Ground truth",title=f"{name} {arm} seed{seed}")
            export_figure(fig, destination, "confusion", p, {"source": str(curve.relative_to(work)),
                "class_key": dict(enumerate(NAMES+["unmatched"])), "bottom_right": "undefined; not true negatives"})
    qualitative_examples(work,p,data,root,folder,args.split)
    write_json(folder / "report_manifest.json", {"split": args.split, "completed_with_metrics": len(rows),
                "planned_runs": len(MODEL_IDS)*len(ARMS)*len(p["seeds"]), "incomplete_results_are_not_zero": True,
                "figures_are_generated_only_from_available_measured_results": True})
    print("Generated retained CSV/XLSX and PDF/SVG/600dpi PNG figures:", folder, flush=True)


def qualitative_examples(work,p,data,root,folder,split):
    from experiment import ARMS, read_json, manifest_valid
    from model_adapters import NAMES
    choice=work/"base_selection.json"
    if not choice.exists(): return
    base=read_json(choice)["selected_base_model"]
    paths=[work/"runs"/f"{base}_{arm}_seed42"/(split+"_predictions.jsonl.gz") for arm in ARMS]
    if not all(path.exists() for path in paths): return
    if split == "test" and not all(manifest_valid(path.parent,"test_manifest.json") for path in paths): return
    predictions=[{x["image_id"]:x for x in read_predictions(path)} for path in paths]
    thresholds=[read_json(path.parent/(split+"_metrics.json"))["operating_point"]["threshold"] for path in paths]
    candidates=[r for r in data["records"] if r["split"]==split]
    selected=[]
    for light in ["day","night"]:
        for cls in range(6):
            r=next((r for r in candidates if r["light"]==light and (not r["boxes"] if cls==5 else any(b[0]==cls for b in r["boxes"]))),None)
            if r and r["id"] not in {x["id"] for x in selected}: selected.append(r)
    plt,_=plotting(p)
    from matplotlib.patches import Rectangle
    for k,r in enumerate(selected):
        with Image.open(root/r["image"]) as im: rgb=np.array(im.convert("RGB"))
        if r["boxes"]:
            b=min(r["boxes"],key=lambda b:(b[3]-b[1])*(b[4]-b[2]))[1:]
            roi=(max(0,int(b[0])-10),max(0,int(b[1])-10),min(r["width"],int(b[2])+10),min(r["height"],int(b[3])+10))
        else:roi=(0,0,r["width"],r["height"])
        fig,axes=plt.subplots(2,4,figsize=(150/25.4,80/25.4),constrained_layout=True)
        for j,arm in enumerate(ARMS):
            pred=predictions[j][r["id"]]
            for row in [0,1]:
                ax=axes[row,j];ax.imshow(rgb)
                for c,x1,y1,x2,y2 in r["boxes"]:
                    ax.add_patch(Rectangle((x1,y1),x2-x1,y2-y1,fill=False,edgecolor="#009E73",linestyle="--",linewidth=.8))
                for b,s,c in zip(pred["boxes"],pred["scores"],pred["labels"]):
                    if s<thresholds[j]:continue
                    ax.add_patch(Rectangle((b[0],b[1]),b[2]-b[0],b[3]-b[1],fill=False,edgecolor="#D55E00",linewidth=.8))
                    ax.text(b[0],b[1],f"{c}:{s:.2f}",fontsize=8,color="#D55E00",clip_on=True)
                if row==1:ax.set_xlim(roi[0],roi[2]);ax.set_ylim(roi[3],roi[1])
                ax.axis("off")
            axes[0,j].set_title(arm,fontsize=8)
        export_figure(fig,folder,f"examples_{k+1:02d}",p,{"image_id":r["id"],"roi":roi,"selection":"first ID in each predefined light/class/background group; no outcome ranking",
            "GT_color":"green","GT_style":"dashed","prediction_color":"orange","prediction_style":"solid",
            "thresholds":dict(zip(ARMS,thresholds)),"class_key":dict(enumerate(NAMES))})
