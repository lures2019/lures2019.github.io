# Mine Console · trained detector distribution

The four YOLO detectors (YOLOv8n, YOLOv10n, YOLO11n, YOLO26n), the Ultralytics implementation of RT-DETR-L, and the project's accompanying training, export and inference implementation are provided under GNU AGPL-3.0. The full license is in LICENSE. Ultralytics and upstream authors retain their copyright. This project fine-tuned these detectors on five driving cues and exports them for CPU and browser inference. The Faster R-CNN and RF-DETR files have their own notices in their model directories. Original training images, field events, account credentials and private camera recordings are excluded.

The public [web app and model selector](https://lures2019.github.io/toolbox/mine-console/) fetch the selected model on demand. Its browser application source is published in [toolbox/mine-console](https://github.com/lures2019/lures2019.github.io/tree/master/toolbox/mine-console). The four small YOLO graphs are distributed there. The three larger comparative ONNX graphs are distributed on this branch. Each manifest specifies the ordered chunks and SHA-256. Concatenating the chunks in that order restores the ONNX file. The five editable Ultralytics training checkpoints and their checksums are in checkpoints/. The formal nine-model RF-DETR-S reference and the structural A reference are separate runs with distinct learned weights.

## Source and reproduction

Use Python 3.11. Install the pinned training dependencies in Projects/local_4060_20261104/requirements.txt using the matching PyTorch CUDA 11.8 wheel index for torch packages. Ultralytics 8.4.174 is available as a [source distribution](https://pypi.org/project/ultralytics/8.4.174/#files). ONNX and ONNX Runtime are required for export. Model input is batch-one RGB uint8, letterboxed to 640 square. The outputs are boxes in model coordinates, class scores and zero-based class indices.

1. Run `python restore_checkpoints.py` from the checkout. It verifies each editable checkpoint against its frozen digest.
2. Follow the asset acquisition code in `Projects/local_4060_20261104/experiment.py assets --help` for the public initialization assets. Use the five-class schema and your own authorized images to train or verify. The original checkpoint metadata are preserved.
3. For example, run `python Projects/mine_console/export_yolo11n.py --model yolov8n --export-tools . --check-images YOUR_IMAGE.jpg`. The script verifies the frozen checkpoint and operating point, exports the ONNX graph, and checks the result against native inference. Repeat with another model ID as needed. Private study records are required only for the additional internal validation archive check.

Software and model notices for the browser runtime and other components are included alongside their respective distributions.

## Edge monitoring and shift reports

[Installation and isolated replay](Projects/mine_console/edge/README.md) · [period statistics](Projects/mine_console/web/management-metrics.js) · [local briefing assistant](Projects/mine_console/report_assistant.py). Only synthetic footage is used by CI. Field footage and workplace records stay in the private workgroup.

[Complete browser source, media notices and offline kit](https://github.com/lures2019/lures2019.github.io/tree/master/toolbox/mine-console). The static site is distributed from master; the edge collector, authenticated review backend, reporting source and architecture-specific trained weights live on this branch.
