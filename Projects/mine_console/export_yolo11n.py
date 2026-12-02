"""Export formal A0/17 comparators and verify against the frozen training adapter."""
import argparse
import copy
import gzip
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile

os.environ["CUDA_VISIBLE_DEVICES"] = "-1"
os.environ.setdefault("YOLO_OFFLINE", "true")
HERE = Path(__file__).resolve().parent
BASE = HERE.parent / "local_4060_20261104"
WORK = BASE / "work_4060"
KEY = "yolo11n_A0_seed17"
CHECKPOINT = "f442d9ea7c90afa997cd83d97cb92a8df799f3b78d5611e7d1e16abb455b7f39"
REGISTERED_GRAPH = "dbf2c6d0600a8e49d52fbf5d015aeb82452394c6eeef12095ea5f6b5c5ed9260"
OPERATING_POINT = 0.74


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--export-tools", type=Path, required=True)
    parser.add_argument("--check-images", nargs="+", type=Path,
                        help="Verify on your own images; an internal dataset or archived predictions are optional in this mode")
    parser.add_argument("--checkpoint", type=Path, help="Exact released research checkpoint (its pinned SHA-256 is checked)")
    parser.add_argument("--assets", type=Path, help="Directory containing the frozen adapter's pretrained weights and model sources")
    parser.add_argument("--work", type=Path, default=WORK, help="Research work directory when available")
    parser.add_argument("--output", type=Path, help="Output kit directory; use a separate directory for your own input fixtures")
    parser.add_argument("--verify-existing", action="store_true", help="Verify the current graph against a freshly constructed formal adapter without replacing that graph")
    parser.add_argument("--model", choices=["yolov8n","yolov10n","yolo11n","yolo26n","rtdetr_l","fasterrcnn","rfdetr_s","dfine_s","retinanet"], default="yolo11n")
    args = parser.parse_args()
    spec={
        "yolov8n": ("YOLOv8n","457d51dad37163818768b598529c698b2482c020c20fed281375217d5808db94",.32,None),
        "yolov10n": ("YOLOv10n","fe5bdac70b3dbefeb8f6cbb1f912c2c4cef1adee212cdaa8922fe698d7d4bcce",.58,None),
        "yolo26n": ("YOLO26n","68e5e45750fb8749df78aa56970c6d2832c7be5ae3cde02d4f4c7632a5cc4032",.51,None),
        "rtdetr_l": ("RT-DETR-L","c42d0ba6f4d477816cd419ef99500e52c7f70205763407ef3d4cc3f8819c8adf",.20,None),
        "fasterrcnn": ("Faster R-CNN R50-FPN v2","154ed244b05b9bd0dd65ecc53e283f6d5ac9eaaecfa9bdb5039f2d0a90b6c7ee",.93,None),
        "rfdetr_s": ("RF-DETR-S (formal baseline)","9bbaa6205989cf71d877d05e0df82e4ae05f82a21357f70d9bade5f0d934a6ad",.12,None),
        "yolo11n": ("YOLO11n", CHECKPOINT, OPERATING_POINT, REGISTERED_GRAPH),
        "dfine_s": ("D-FINE-S","a6708c43c8418e29c650be419c2ee7d16a3501b0df1e377109eff30962f09d5f",.64,"45d01fb7e9faa50307a5a186aa217cc6a8d487133b19a86b947d9160e09c89f6"),
        "retinanet": ("RetinaNet R50-FPN v2","14472fea38f37f9331da116e280ade7e3227eef14af247560d57c12b6360a282",.87,"a07a7b3ea6ca69b8f27af11ab1a3ba2a8378d83e822f35c52321bb325ee01f03"),
    }
    title,checkpoint_sha,threshold,registered=spec[args.model]
    run_key=args.model+"_A0_seed17"
    sys.path.append(str(args.export_tools.resolve()))
    sys.path.insert(0, str(BASE))
    import numpy as np
    import onnx
    import onnxruntime as ort
    import torch
    from PIL import Image
    from torchvision.ops import nms
    from model_adapters import Adapter, NAMES
    from experiment import letterbox, undo_boxes

    torch.set_num_threads(2)
    if args.model=="rfdetr_s":
        torch.backends.mha.set_fastpath_enabled(False)
    run_dir = args.work / "runs" / run_key
    checkpoint = args.checkpoint or run_dir / "best.pt"
    if sha(checkpoint) != checkpoint_sha:
        raise ValueError("Frozen checkpoint changed")
    selection = args.work / "selection.json"
    if not args.check_images or selection.is_file():
        choice = json.loads(selection.read_text(encoding="utf-8"))["runs"][run_key]
        if choice["threshold"] != threshold or choice["best_sha256"] != checkpoint_sha:
            raise ValueError("Frozen selection changed")
    adapter = Adapter(args.model, args.assets or args.work / "assets", "cpu", pretrained=True)
    adapter.model.load_state_dict(torch.load(checkpoint, map_location="cpu", weights_only=False)["model"], strict=True)
    adapter.model.eval()
    location,dataset,archive=args.work/"location.json",args.work/"dataset.json",run_dir/"val_predictions.jsonl.gz"
    val_files,archived={},{}
    if not args.check_images or all(p.is_file() for p in (location,dataset,archive)):
        dataset_root=Path(json.loads(location.read_text(encoding="utf-8"))["dataset_root"])
        records=json.loads(dataset.read_text(encoding="utf-8"))["records"]
        val_files={(dataset_root/r["image"]).resolve():r for r in records if r["split"]=="val"}
        with gzip.open(archive,"rt",encoding="utf-8") as stream:
            archived={record["image_id"]:record for record in map(json.loads,stream)}
    paths = args.check_images or sorted((HERE.parents[1] / "数据集示例").glob("*.jpg"))
    if not args.check_images:
        # This file must be present for the in-house run to include an archived anchor.
        paths.append(dataset_root/"images/val/day_000879.jpg")
    if not paths:
        raise ValueError("At least one private test input is required")
    samples = []
    for path in paths:
        with Image.open(path) as image:
            array, _, geometry = letterbox(np.array(image.convert("RGB")), [], 640)
        samples.append((path, torch.from_numpy(array.transpose(2, 0, 1).copy()).unsqueeze(0),geometry))
    samples.append((None, torch.full_like(samples[0][1],114), (1.,1.,0,0,640,640)))

    class WorkingPointDetector(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.detector = adapter.model

        def forward(self, rgb):
            raw = self.detector(rgb.float() / 255)[0][0].transpose(0, 1)
            center, half_size = raw[:, :2], raw[:, 2:4] / 2
            xyxy = torch.cat((center-half_size, center+half_size), dim=1)
            # Keep multilabel anchors and the adapter's 30,000 pre-NMS cap. Lower
            # scoring candidates cannot suppress a box at the frozen operating point.
            scores, flat_indices = torch.topk(raw[:, 4:].reshape(-1), 30000)
            mask = scores >= threshold
            scores, flat_indices = scores[mask], flat_indices[mask]
            labels = flat_indices % 5
            boxes = xyxy[flat_indices // 5]
            # Some WASM operators require nonempty tensors. This out-of-class
            # sentinel always ranks below every working-point box and is filtered.
            boxes = torch.cat((boxes, raw.new_zeros((1,4))))
            labels = torch.cat((labels, labels.new_full((1,),5)))
            scores = torch.cat((scores, raw.new_tensor([0.5 if args.model=="yolo11n" else -1.])))
            indices = nms(boxes+labels[:,None].to(boxes)*7680, scores, 0.7)[:300]
            return boxes[indices], scores[indices], labels[indices].to(torch.int32)

    class ComparisonDetector(torch.nn.Module):
        def __init__(self):
            super().__init__()
            if args.model=="dfine_s":
                self.detector=copy.deepcopy(adapter.model).deploy()
                self.post=copy.deepcopy(adapter.postprocessor).deploy()
            elif args.model=="rfdetr_s":
                self.detector=copy.deepcopy(adapter.model)
                self.detector.export()
                self.post=adapter.postprocessor
                self.register_buffer("size",torch.tensor([[640,640]]))
            else:
                self.detector=adapter.model
        def forward(self, rgb):
            image=rgb.float()/255
            if args.model=="rtdetr_l":
                r=self.detector(image)[0][0]
                center,half=r[:,:2],r[:,2:4]/2
                boxes=torch.cat((center-half,center+half),1)*640
                return boxes,r[:,4],r[:,5].to(torch.int32)
            if args.model=="rfdetr_s":
                coords,logits=self.detector(adapter.rf_normalize(image))
                res=self.post({"pred_boxes":coords,"pred_logits":logits},self.size)[0]
                return res["boxes"],res["scores"],(res["labels"]-1).to(torch.int32)
            if args.model=="dfine_s":
                labels,boxes,scores=self.post(self.detector(image),image.new_full((1,2),640))
                return boxes[0],scores[0],labels[0].to(torch.int32)
            result=self.detector([image[0]])[0]
            return result["boxes"],result["scores"],(result["labels"]-1).to(torch.int32)
    if args.model in {"yolo11n","yolov8n","yolov10n","yolo26n"}:
        if adapter.model.end2end or adapter.model.model[-1].end2end:
            raise ValueError("Formal YOLO evaluation used dense predictions and multi-label NMS. Check the pinned training adapter.")
        model = WorkingPointDetector().eval()
    else:
        model = ComparisonDetector().eval()
    root = args.output or HERE / "private_kit" / run_key
    root.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root) as tmp, torch.inference_mode():
        graph = (root if args.verify_existing else Path(tmp)) / (args.model+".onnx")
        if not args.verify_existing:
            model(samples[0][1])
            torch.onnx.export(model, samples[0][1], graph, opset_version=17, dynamo=False,
                              input_names=["rgb"],output_names=["boxes","scores","labels"])
        onnx.checker.check_model(str(graph))
        opts=ort.SessionOptions()
        opts.intra_op_num_threads=2
        opts.inter_op_num_threads=1
        session=ort.InferenceSession(str(graph),sess_options=opts,providers=["CPUExecutionProvider"])
        checks=[]
        reference=[]
        for path, image, geometry in samples:
            expected=adapter.predict(image)[0]
            boxes, scores, labels=session.run(None, {"rgb":image.numpy()})
            old=(expected["scores"]>=threshold).numpy()
            keep=(scores>=threshold) & (labels>=0) & (labels<5)
            np.testing.assert_array_equal(labels[keep],expected["labels"].numpy()[old])
            np.testing.assert_allclose(scores[keep],expected["scores"].numpy()[old],rtol=0,atol=5e-4)
            np.testing.assert_allclose(boxes[keep],expected["boxes"].numpy()[old],rtol=0,atol=.02)
            checks.append(dict(sample=path.name if path else "uniform-negative-control",detections=int(old.sum()),labels=labels[keep].astype(int).tolist(),
                               max_score_error=float(np.abs(scores[keep]-expected["scores"].numpy()[old]).max(initial=0)),
                               max_box_error_640=float(np.abs(boxes[keep]-expected["boxes"].numpy()[old]).max(initial=0))))
            native_boxes=undo_boxes(expected["boxes"].numpy()[old],geometry)
            reference.append(dict(path=str(path.resolve()) if path else None, detections=[
                dict(classId=int(k),score=float(s),box=b.tolist())
                for b,s,k in zip(native_boxes,expected["scores"].numpy()[old],expected["labels"].numpy()[old])
                if b[2]>b[0] and b[3]>b[1]]))
            if path and path.resolve() in val_files:
                record=val_files[path.resolve()]
                if sha(path)!=record["image_sha256"]:
                    raise ValueError("Validation fixture changed")
                past=archived[record["id"]]
                pairs=[(s,b,int(k)) for s,b,k in zip(past["scores"],past["boxes"],past["labels"]) if s>=threshold]
                current=sorted(reference[-1]["detections"],key=lambda item:-item["score"])
                np.testing.assert_array_equal([d["classId"] for d in current],[k for _,_,k in pairs])
                delta_score=max((abs(d["score"]-s) for d,(s,_,_) in zip(current,pairs)),default=0)
                delta_box=max((abs(a-b) for d,(_,box,_) in zip(current,pairs) for a,b in zip(d["box"],box)),default=0)
                if delta_score>=.0005 or delta_box>=.03:
                    raise ValueError(f"Fresh adapter differs from saved validation results on image {record['id']}: {delta_score=} {delta_box=}")
                reference[-1]["archived_validation"]={"image_id":record["id"],"image_sha256":record["image_sha256"],
                    "count":len(pairs),"max_score_error":delta_score,"max_box_error_px":delta_box}
        archived_samples=sum("archived_validation" in item for item in reference)
        if not args.check_images and not archived_samples:
            raise ValueError("Missing archived validation comparison")
        graph_sha=sha(graph)
        if registered and graph_sha!=registered:
            raise RuntimeError("Export differs from the registered graph; retain the verified local kit and review the toolchain.")
        meta=dict(schema="drivecue-onnx-1",name=title+" / A0 · seed 17",size=640,classes=list(NAMES),
                  sha256=graph_sha,bytes=graph.stat().st_size,checkpoint_sha256=checkpoint_sha,threshold=threshold,
                  labels_policy="Frozen training adapter outputs at the validation operating point",
                  input="rgb",outputs=["boxes","scores","labels"],opset=17,checks=checks,
                  archived_validation={"compared_samples":archived_samples,
                    "status":"compared" if archived_samples else "not compared; user-supplied images only"},
                  distribution="Five-class research comparator",
                  license_url={"dfine_s":"https://github.com/Peterande/D-FINE/blob/master/LICENSE",
                               "rfdetr_s":"https://github.com/roboflow/rf-detr/blob/develop/LICENSE",
                               "retinanet":"https://github.com/pytorch/vision/blob/main/LICENSE",
                               "fasterrcnn":"https://github.com/pytorch/vision/blob/main/LICENSE"}.get(args.model,"https://www.ultralytics.com/license"))
        if args.verify_existing:
            saved=json.loads((root/"model.json").read_text(encoding="utf-8"))
            for key in ("sha256","checkpoint_sha256","threshold","classes","bytes"):
                if saved[key]!=meta[key]:
                    raise ValueError(f"Stored manifest differs from formal adapter: {key}")
        else:
            graph.replace(root/graph.name)
            staged=Path(tmp)/"model.json"
            staged.write_text(json.dumps(meta,ensure_ascii=False,indent=2),encoding="utf-8")
            staged.replace(root/"model.json")
        staged=Path(tmp)/"private_reference.json"
        staged.write_text(json.dumps(reference,ensure_ascii=False),encoding="utf-8")
        staged.replace(root/"private_reference.json")
        print(json.dumps(meta,ensure_ascii=True))


if __name__ == "__main__":
    main()
