"""Fetch the approved public weights and verify each fragment and the complete graph."""
import argparse
import hashlib
import json
import os
import tempfile
import time
from pathlib import Path
from urllib.request import Request, urlopen


BASE="https://lures2019.github.io/toolbox/mine-console/model/"
SHA="9ecff721e93f93c683124400c09b0ef289dbd1ab1db0eb94d61dc788c857a754"
SIZES=(41943040,41943040,32135315)


def download(dst):
    dst.mkdir(parents=True,exist_ok=True)
    with urlopen(BASE+"manifest.json",timeout=45) as r:meta=json.loads(r.read(65536))
    if meta["sha256"]!=SHA or meta["bytes"]!=sum(SIZES) or len(meta["parts"])!=3:raise ValueError("Unexpected model release")
    with tempfile.TemporaryDirectory(dir=dst) as temp:
        tmp=Path(temp);combined=hashlib.sha256()
        with (tmp/"graph").open("wb") as graph:
            for n,(spec,size) in enumerate(zip(meta["parts"],SIZES),1):
                name=f"drivecue-{n}.bin"
                if spec["file"]!=name or spec["bytes"]!=size:raise ValueError("Unexpected fragment")
                for attempt in range(3):
                    try:
                        digest=hashlib.sha256();length=0
                        req=Request(BASE+name,headers={"User-Agent":"MineEdge-Commissioning/1"})
                        with urlopen(req,timeout=75) as reader,(tmp/"part").open("wb") as part:
                            while block:=reader.read(1024*1024):
                                length+=len(block)
                                if length>size:raise ValueError("Fragment size mismatch")
                                digest.update(block);part.write(block)
                        if length!=size or digest.hexdigest()!=spec["sha256"]:raise ValueError("Fragment integrity mismatch")
                        break
                    except (OSError,ValueError):
                        if attempt==2:raise
                        time.sleep(1+attempt)
                with (tmp/"part").open("rb") as part:
                    while block:=part.read(1024*1024):graph.write(block);combined.update(block)
        if combined.hexdigest()!=SHA:raise ValueError("Full model integrity mismatch")
        (tmp/"model.json").write_text(json.dumps(meta,ensure_ascii=False),encoding="utf8")
        os.replace(tmp/"graph",dst/"drivecue-l.onnx");os.replace(tmp/"model.json",dst/"model.json")
    print(f"Verified {sum(SIZES)} bytes, SHA-256 {SHA}",flush=True)


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("destination",type=Path);download(p.parse_args().destination)
