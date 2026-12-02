from pathlib import Path
import hashlib,json
root=Path(__file__).resolve().parent
for run,spec in json.loads((root/"checkpoints/index.json").read_bytes()).items():
    raw=b"".join((root/n).read_bytes() for n in spec["parts"])
    assert hashlib.sha256(raw).hexdigest()==spec["sha256"]
    target=root/"Projects/local_4060_20261104/work_4060/runs"/run/"best.pt"
    target.parent.mkdir(parents=True,exist_ok=True)
    if target.exists() and hashlib.sha256(target.read_bytes()).hexdigest()!=spec["sha256"]:
        raise RuntimeError("Different checkpoint already exists at "+str(target))
    target.write_bytes(raw)
    print(run,spec["sha256"])
