"""Pinned detection interfaces for experiment.py.

The common loop is a disclosed fine-tuning recipe, not a claim to reproduce each
upstream trainer. Targets here are pixel xyxy, foreground labels 0..4.
"""
from __future__ import annotations

import copy
import hashlib
import os
import sys
from pathlib import Path

import torch
from torch import nn
# Ultralytics selects compiled torchvision NMS only when torchvision is already
# imported. Otherwise its Python loop can be very slow on dense initial outputs.
import torchvision

DFINE_COMMIT = "956d1709314c2c6a4df6f34de232054578a7449f"
RFDETR_COMMIT = "48062d9374294fd58f7a2ad9ee8e183c182f4953"  # official 1.4.0; compatible with Transformers 4.51
NAMES = ["cigarette", "device_low", "device_head", "earphone", "yawn"]
YOLO_IDS = {"yolov8n", "yolov10n", "yolo11n", "yolo26n"}
TRANSFORMER_IDS = {"rtdetr_l", "dfine_s", "rfdetr_s"}
MODEL_IDS = ["yolov8n", "yolov10n", "yolo11n", "yolo26n", "fasterrcnn", "retinanet", "rtdetr_l", "dfine_s", "rfdetr_s"]


def _record_loss_terms(module, inputs, output):
    module.retained_loss_terms = {k: v.detach() for k, v in output.items()}


def tensor_hash(model):
    h = hashlib.sha256()
    for name, value in sorted(model.state_dict().items()):
        h.update(name.encode())
        h.update(str(tuple(value.shape)).encode())
        h.update(value.detach().cpu().contiguous().numpy().tobytes())
    return h.hexdigest()


def xyxy_to_cxcywh(boxes):
    result = boxes.clone()
    result[:, :2] = (boxes[:, :2] + boxes[:, 2:]) / 2
    result[:, 2:] = boxes[:, 2:] - boxes[:, :2]
    return result


def load_compatible(model, state):
    target = model.state_dict()
    matched = {k: v for k, v in state.items() if k in target and target[k].shape == v.shape}
    skipped = {k: list(v.shape) for k, v in state.items() if k not in matched}
    missing = model.load_state_dict(matched, strict=False).missing_keys
    return {"loaded_tensors": len(matched), "skipped": skipped, "missing": missing}


class Adapter:
    def __init__(self, name, assets, device, epochs=100, size=640, pretrained=True):
        if name not in MODEL_IDS:
            raise ValueError(name)
        self.name, self.device, self.size = name, torch.device(device), size
        self.load_report = {}
        assets = Path(assets)
        os.environ["TORCH_HOME"] = str(assets.resolve() / "torch")
        if name in YOLO_IDS or name == "rtdetr_l":
            import ultralytics
            from ultralytics import YOLO, RTDETR
            from ultralytics.cfg import get_cfg
            from ultralytics.nn.tasks import DetectionModel, RTDETRDetectionModel
            if ultralytics.__version__ != "8.4.174":
                raise RuntimeError("Requires ultralytics==8.4.174; do not silently change model/loss APIs")
            weight = assets / ("rtdetr-l.pt" if name == "rtdetr_l" else name + ".pt")
            if pretrained:
                source = (RTDETR if name == "rtdetr_l" else YOLO)(str(weight)).model
                cfg = copy.deepcopy(source.yaml)
            else:
                source = None
                cfg = "rtdetr-l.yaml" if name == "rtdetr_l" else name + ".yaml"
            cls = RTDETRDetectionModel if name == "rtdetr_l" else DetectionModel
            if name == "yolov10n":
                from ultralytics.nn.modules.head import v10Detect
                # parse_model sets Detect.legacy for v8/11/26, but not v10Detect.
                # v10's super().__init__ allocates (then replaces) a temporary
                # classifier, so inherited legacy changes RNG consumption even
                # though the final v10 head has the same structure. All existing
                # A0 seeds were built after v11/v26 (legacy=False); preserve that
                # exact initialization and isolate it from previous models.
                had_own_legacy = "legacy" in v10Detect.__dict__
                previous_legacy = v10Detect.__dict__.get("legacy")
                try:
                    v10Detect.legacy = False
                    self.model = cls(cfg, ch=3, nc=5, verbose=False)
                finally:
                    if had_own_legacy:
                        v10Detect.legacy = previous_legacy
                    else:
                        delattr(v10Detect, "legacy")
                self.model.model[-1].legacy = False
            else:
                self.model = cls(cfg, ch=3, nc=5, verbose=False)
            self.model.names = dict(enumerate(NAMES))
            if source is not None:
                self.load_report = load_compatible(self.model, source.float().state_dict())
                del source
            if name == "yolov10n":
                self.load_report["constructor_legacy"] = False
            self.model.args = get_cfg(overrides={"epochs": epochs, "box": 7.5, "cls": 0.5, "dfl": 1.5})
            self.model.nc = 5
            self.model.to(self.device)
            if name == "yolov10n":
                # Its published dual assignment uses fixed 1+1 branch weights.
                # New Ultralytics init_criterion otherwise selects YOLO26's schedule.
                from ultralytics.utils.loss import E2EDetectLoss
                self.model.criterion = E2EDetectLoss(self.model)
            else:
                self.model.criterion = self.model.init_criterion()
            if name == "rtdetr_l":
                self.model.criterion.register_forward_hook(_record_loss_terms)
        elif name in {"fasterrcnn", "retinanet"}:
            from torchvision.models.detection import (
                FasterRCNN_ResNet50_FPN_V2_Weights, RetinaNet_ResNet50_FPN_V2_Weights,
                fasterrcnn_resnet50_fpn_v2, retinanet_resnet50_fpn_v2,
            )
            from torchvision.models.detection.faster_rcnn import FastRCNNPredictor
            from torchvision.models.detection.retinanet import RetinaNetClassificationHead
            from functools import partial
            kwargs = {"min_size": size, "max_size": size, "box_score_thresh": 0.001,
                      "box_detections_per_img": 300} if name == "fasterrcnn" else {
                          "min_size": size, "max_size": size, "score_thresh": 0.001,
                          "detections_per_img": 300, "nms_thresh": 0.7}
            if name == "fasterrcnn":
                w = FasterRCNN_ResNet50_FPN_V2_Weights.COCO_V1
                self.model = fasterrcnn_resnet50_fpn_v2(weights=w if pretrained else None,
                                                     weights_backbone=None, **kwargs)
                dim = self.model.roi_heads.box_predictor.cls_score.in_features
                self.model.roi_heads.box_predictor = FastRCNNPredictor(dim, 6)
            else:
                w = RetinaNet_ResNet50_FPN_V2_Weights.COCO_V1
                self.model = retinanet_resnet50_fpn_v2(weights=w if pretrained else None,
                                                     weights_backbone=None, **kwargs)
                anchors = self.model.anchor_generator.num_anchors_per_location()[0]
                self.model.head.classification_head = RetinaNetClassificationHead(
                    self.model.backbone.out_channels, anchors, 6, norm_layer=partial(nn.GroupNorm, 32))
            # Inputs already have the common square canvas. The transform only
            # normalizes and batches; min=max=size makes its resize an identity.
            self.model.to(self.device)
            self.load_report = {"pretrained": pretrained, "weights_url": w.url,
                                "new_foreground_ids": [1, 2, 3, 4, 5], "background_id": 0}
        elif name == "dfine_s":
            vendor = assets / "D-FINE"
            if not (vendor / "src" / "core" / "yaml_config.py").is_file():
                raise FileNotFoundError(f"Run assets first: {vendor}")
            sys.path.insert(0, str(vendor.resolve()))
            from src.core import YAMLConfig
            config = YAMLConfig(str(vendor / "configs/dfine/dfine_hgnetv2_s_coco.yml"),
                                num_classes=5, remap_mscoco_category=False,
                                HGNetv2={"pretrained": False},
                                eval_spatial_size=[size, size])
            self.model = config.model.to(self.device)
            self.criterion = config.criterion.to(self.device)
            self.postprocessor = config.postprocessor.to(self.device)
            if pretrained:
                checkpoint = torch.load(assets / "dfine_s_coco.pth", map_location="cpu", weights_only=False)
                state = checkpoint["ema"]["module"] if "ema" in checkpoint else checkpoint["model"]
                self.load_report = load_compatible(self.model, state)
                unexpected = [k for k in self.load_report["missing"] if not any(
                    x in k for x in ("score_head", "denoising_class_embed"))]
                if unexpected:
                    raise RuntimeError(f"D-FINE unexpected missing pretrained tensors: {unexpected}")
            assert self.model.decoder.num_classes == self.criterion.num_classes == self.postprocessor.num_classes == 5
        elif name == "rfdetr_s":
            vendor = assets / "RF-DETR"
            if not (vendor / "rfdetr" / "models" / "lwdetr.py").is_file():
                raise FileNotFoundError(f"Run assets first: {vendor}")
            sys.path.insert(0, str(vendor.resolve()))
            from rfdetr.config import RFDETRSmallConfig
            from rfdetr.main import populate_args
            from rfdetr.models.lwdetr import build_model, build_criterion_and_postprocessors
            # Retain checkpoint PE grid 32; upstream interpolates it to 40 at 640.
            cfg = RFDETRSmallConfig(num_classes=5, resolution=size, device=self.device.type,
                                   pretrain_weights=str(assets / "rfdetr_s_coco.pth"))
            args = populate_args(**cfg.model_dump())
            self.model = build_model(args).to(self.device)
            self.criterion, post = build_criterion_and_postprocessors(args)
            self.criterion = self.criterion.to(self.device)
            self.postprocessor = post.to(self.device)
            if pretrained:
                checkpoint = torch.load(assets / "rfdetr_s_coco.pth", map_location="cpu", weights_only=False)
                # Build a fresh six-column head, never slice the COCO classes.
                state = {k: v for k, v in checkpoint["model"].items()
                         if not (k.startswith("class_embed.") or "enc_out_class_embed" in k)}
                self.load_report = load_compatible(self.model, state)
                unexpected = [k for k in self.load_report["missing"]
                              if not (k.startswith("class_embed.") or "enc_out_class_embed" in k)]
                if unexpected or self.load_report["skipped"]:
                    raise RuntimeError(f"RF-DETR non-head checkpoint mismatch: {self.load_report}")
            self.load_report.update(source_commit=RFDETR_COMMIT, positional_encoding_size=32,
                input_resolution=size, pretraining_group="extra_data",
                pretraining="DINOv2 LVD-142M SSL -> Objects365 -> COCO; not COCO-only",
                foreground_ids=[1, 2, 3, 4, 5], unused_sigmoid_column=0)
        else:
            raise ValueError(f"No adapter for {name}")

    def loss(self, images, targets, epoch=0, step=0):
        images = self.prepare_images(images)
        if images.shape[2:] != (self.size, self.size):
            raise ValueError("Actual model input is not the protocol square canvas")
        if self.name in {"fasterrcnn", "retinanet"}:
            tv_targets = [{"boxes": t["boxes"], "labels": t["labels"] + 1} for t in targets]
            values = self.model(list(images), tv_targets)
            total = sum(values.values())
            return total, {**values, "total_loss_reduced": total.detach()}
        if self.name == "dfine_s":
            gt = [{"boxes": xyxy_to_cxcywh(t["boxes"]) / self.size, "labels": t["labels"]} for t in targets]
            outputs = self.model(images, targets=gt)
            # Official implementation evaluates criterion outside autocast.
            with torch.autocast(device_type=self.device.type, enabled=False):
                values = self.criterion(outputs, gt, epoch=epoch, step=step)
            total = sum(values.values())
            return total, {**values, "total_loss_reduced": total.detach()}  # already weighted
        if self.name == "rfdetr_s":
            gt = [{"boxes": xyxy_to_cxcywh(t["boxes"]) / self.size, "labels": t["labels"] + 1} for t in targets]
            outputs = self.model(self.rf_normalize(images), targets=gt)
            with torch.autocast(device_type=self.device.type, enabled=False):
                values = self.criterion(outputs, gt)
                total = sum(v * self.criterion.weight_dict[k] for k, v in values.items()
                            if k in self.criterion.weight_dict)
            return total, {**values, "total_loss_reduced": total.detach()}
        indices, classes, boxes = [], [], []
        for i, t in enumerate(targets):
            count = len(t["labels"])
            indices.append(torch.full((count,), i, device=self.device, dtype=torch.long))
            classes.append(t["labels"].reshape(-1, 1).float())
            boxes.append(xyxy_to_cxcywh(t["boxes"]) / self.size)
        batch = {"img": images, "batch_idx": torch.cat(indices),
                 "cls": torch.cat(classes), "bboxes": torch.cat(boxes)}
        total, items = self.model.loss(batch)
        # YOLO's criterion explicitly returns batch_size * loss. RT-DETR does
        # not have this convention. This normalization defines our common loop.
        total = total.sum() / len(images) if self.name != "rtdetr_l" else total.sum()
        if self.name == "rtdetr_l":
            items = self.model.criterion.retained_loss_terms
        if not isinstance(items, dict):
            items = {f"loss_{i}": value for i, value in enumerate(items.detach().flatten())}
        return total, {**items, "total_loss_reduced": total.detach()}

    @torch.no_grad()
    def predict(self, images, model=None):
        images = self.prepare_images(images)
        model = self.model if model is None else model
        if self.name in {"fasterrcnn", "retinanet"}:
            result = model(list(images))
            output = []
            for r in result:
                keep = (r["labels"] >= 1) & (r["labels"] <= 5)
                output.append({"boxes": r["boxes"][keep], "scores": r["scores"][keep],
                               "labels": r["labels"][keep] - 1})
            return output
        if self.name == "dfine_s":
            sizes = torch.full((len(images), 2), self.size, device=images.device)
            return self.postprocessor(model(images), sizes)
        if self.name == "rfdetr_s":
            sizes = torch.full((len(images), 2), self.size, device=images.device)
            result = self.postprocessor(model(self.rf_normalize(images)), sizes)
            return [{"boxes": r["boxes"][keep], "scores": r["scores"][keep], "labels": r["labels"][keep]-1}
                    for r in result for keep in [(r["labels"] >= 1) & (r["labels"] <= 5)]]
        raw = model(images)
        raw = raw[0] if isinstance(raw, tuple) else raw
        if self.name == "rtdetr_l":
            if raw.ndim != 3 or raw.shape[-1] != 6:
                raise RuntimeError(f"Pinned RT-DETR output changed: {raw.shape}")
            from torchvision.ops import box_convert
            return [{"boxes": box_convert(r[:, :4], "cxcywh", "xyxy") * self.size,
                     "scores": r[:, 4], "labels": r[:, 5].long()} for r in raw]
        from ultralytics.utils.nms import non_max_suppression
        result = non_max_suppression(raw, conf_thres=0.001, iou_thres=0.7,
                                     nc=5, multi_label=True, max_det=300,
                                     max_time_img=60.0,
                                     end2end=self.model.end2end)
        return [{"boxes": r[:, :4], "scores": r[:, 4], "labels": r[:, 5].long()} for r in result]

    @staticmethod
    def prepare_images(images):
        return images.float() / 255 if images.dtype == torch.uint8 else images

    @staticmethod
    def rf_normalize(images):
        mean = images.new_tensor([.485, .456, .406])[None, :, None, None]
        std = images.new_tensor([.229, .224, .225])[None, :, None, None]
        return (images-mean)/std

    def epoch_end(self):
        criterion = getattr(self.model, "criterion", None)
        if criterion is not None and hasattr(criterion, "update"):
            criterion.update()

    def loss_state(self):
        c = getattr(self.model, "criterion", None)
        return {k: copy.deepcopy(getattr(c, k)) for k in
                ["updates", "o2m", "o2o", "total", "o2m_copy", "final_o2m"] if hasattr(c, k)}

    def restore_loss_state(self, state):
        c = getattr(self.model, "criterion", None)
        for key, value in state.items():
            if c is None or not hasattr(c, key):
                raise RuntimeError(f"Cannot restore criterion state: {key}")
            setattr(c, key, value)

    def optimizer(self, spec):
        # Bias and normalization parameters do not receive weight decay.
        groups = {"decay": [], "no_decay": [], "backbone_decay": [], "backbone_no_decay": []}
        for name, p in self.model.named_parameters():
            if not p.requires_grad:
                continue
            key = "no_decay" if p.ndim <= 1 else "decay"
            if self.name in TRANSFORMER_IDS and ("backbone" in name or (
                    self.name == "rtdetr_l" and name.startswith("model.") and int(name.split(".")[1]) < 10)):
                key = "backbone_" + key
            groups[key].append(p)
        params = [{"params": values, "lr": spec["lr"] * (0.1 if key.startswith("backbone") else 1),
                   "weight_decay": 0.0 if key.endswith("no_decay") else spec["weight_decay"]}
                  for key, values in groups.items() if values]
        if spec["optimizer"] == "SGD":
            return torch.optim.SGD(params, momentum=0.937, nesterov=True)
        return torch.optim.AdamW(params, betas=(0.9, 0.999))
