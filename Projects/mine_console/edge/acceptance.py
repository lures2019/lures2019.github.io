"""Finite synthetic video replay and optional authenticated loopback Worker acceptance."""
import argparse
import faulthandler
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
from contextlib import closing
from pathlib import Path
from urllib.parse import urlsplit

import requests

from edge_agent import Detector, Episodes, load_config, on_shift, run
from evidence import Sender, initialize, open_db


class Cue:
    def __init__(self,config):self.meta=json.loads(Path(config["manifest"]).read_text(encoding="utf8"))
    def detect(self,frame):return [{"classId":0,"score":.91,"box":[12.,15.,40.,29.]}],0.25


def lifecycle(config,root):
    """POSIX: stop an owned process group during a real recording, then recover its draft."""
    import sqlite3
    results={}
    for sig,kind in ((signal.SIGTERM,"graceful"),(signal.SIGKILL,"hard")):
        print(f"POSIX lifecycle: {kind}",flush=True)
        c={**config,"state_dir":str(root/kind),"workspace":"http://127.0.0.1:1"}
        path=root/(kind+".json");path.write_text(json.dumps(c),encoding="utf8")
        dbfile=Path(c["state_dir"])/"evidence.sqlite3"
        child=subprocess.Popen([sys.executable,__file__,"--child-config",str(path)],start_new_session=True)
        try:
            ident=None
            for _ in range(120):
                if child.poll() is not None:raise RuntimeError("Synthetic capture exited before termination test")
                if dbfile.exists():
                    try:
                        with closing(open_db(dbfile)) as db:row=db.execute("SELECT id FROM evidence WHERE state='draft'").fetchone()
                        if row:ident=row[0];break
                    except sqlite3.OperationalError:pass
                time.sleep(.1)
            assert ident
            time.sleep(1.25)
            if kind=="graceful":child.send_signal(sig)
            else:os.killpg(child.pid,sig)
            child.wait(timeout=20)
            with closing(open_db(dbfile)) as db:
                if kind=="hard":initialize(db)
                raw,photo,clip=db.execute("SELECT meta,photo,clip FROM evidence WHERE id=? AND state='ready'",(ident,)).fetchone()
                m=json.loads(raw);assert photo and m["id"]==ident
                if kind=="graceful":assert child.returncode==0 and clip and m["clipState"]=="interrupted"
                else:assert child.returncode==-signal.SIGKILL and not clip and m["clipState"]=="missing"
                results[kind]=m["clipState"]
        finally:
            if child.poll() is None:os.killpg(child.pid,signal.SIGKILL);child.wait(10)
    return results


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kit",type=Path,help="Approved drivecue-l.onnx + model.json")
    parser.add_argument("--child-config",type=Path,help=argparse.SUPPRESS)
    parser.add_argument("--upload-only",action="store_true",help="Test the local Worker after independent CPU/lifecycle acceptance")
    args=parser.parse_args()
    if os.environ.get("CI")=="true":
        faulthandler.dump_traceback_later(55,repeat=True)
    if args.child_config:
        c=load_config(args.child_config)
        if c["source_type"]!="file":raise ValueError("Controlled cue requires an isolated file replay")
        run(c,detector=Cue(c));return
    if not args.kit:parser.error("--kit is required")
    api=os.environ.get("MINE_WORKER_TEST_URL")
    if args.upload_only and not api:raise ValueError("An isolated local Worker is required")
    if api and urlsplit(api).hostname not in {"localhost","127.0.0.1"}:raise ValueError("Loopback fixtures only")
    ep=Episodes();assert ep.step([{"classId":0}],1)[0]==[] and ep.step([{"classId":0}],2)[0]==[0]
    assert ep.step([],3)[0]==[] and ep.step([{"classId":0}],4)[0]==[]
    ep.step([],5);ep.step([],6);assert ep.step([{"classId":0}],7)[0]==[] and ep.step([{"classId":0}],8)[0]==[0]
    with tempfile.TemporaryDirectory(prefix="mine-edge-qa-") as temp:
        root=Path(temp);video=root/"input.mp4"
        subprocess.run(["ffmpeg","-nostdin","-v","error","-f","lavfi","-i","testsrc2=size=640x360:rate=10",
                        "-t","9","-threads","1","-c:v","libx264","-pix_fmt","yuv420p",str(video)],check=True)
        cfg={"station":"EDGE-TEST-"+str(time.time_ns()),"camera_name":"合成视频 QA","timezone":"Asia/Shanghai",
             "source":str(video),"source_type":"file","state_dir":str(root/"records"),"threads":2,
             "model":str(args.kit/"drivecue-l.onnx"),"manifest":str(args.kit/"model.json"),
             "workspace":api or "http://127.0.0.1:1","account":"driver","password":os.environ.get("MINE_EDGE_TEST_PASSWORD","mine-trial-pass-local")}
        cfgfile=root/"config.json";cfgfile.write_text(json.dumps(cfg),encoding="utf8")
        c=load_config(cfgfile);live=c["workspace"]
        # Keep uploads unreachable during capture; preserve the destination owner in SQLite to replay after recovery.
        c["workspace"]="http://127.0.0.1:1"
        detector=None;real={}
        if not args.upload_only:
            print("Loading the verified ONNX graph on CPU",flush=True)
            detector=Detector(c)
            real=run(c,limit=5,detector=detector)
            assert real["inferred"]>=1 and real["frames"]>=2, real
            print(f"Actual CPU detector completed {real['inferred']} inferences",flush=True)
        print("Recording a controlled camera cue",flush=True)
        # Use a controlled positive cue to force archive paths independently from real model accuracy.
        run(c,detector=Cue(c));dbfile=Path(c["state_dir"])/"evidence.sqlite3"
        with closing(open_db(dbfile)) as db:
            initialize(db);row=db.execute("SELECT id,meta,photo,middle,ending,clip FROM evidence WHERE meta LIKE '%0.91%'").fetchone()
            assert row, "Missing cue event";ident,raw,photo,middle,end,clip=row;m=json.loads(raw)
            assert m["clipState"]=="complete" and len(m["frames"])==3 and clip
            assert [m["frames"][i]["bytes"] for i in range(3)]==[len(b) for b in (photo,middle,end)]
            out=root/"clip.mp4";out.write_bytes(clip)
            probe=json.loads(subprocess.check_output(["ffprobe","-v","error","-show_entries","stream=codec_name,duration",
                "-of","json",str(out)]))["streams"]
            assert len(probe)==1 and probe[0]["codec_name"]=="h264" and 5.4<float(probe[0]["duration"])<6.4,probe
            # Recover an unfinished committed trigger after a hard restart (snapshot stored before clip encoding).
            testid="qa-restart"
            db.execute("INSERT INTO evidence(id,owner,state,meta,photo) VALUES (?,?,'draft',?,?)",
                       (testid,"other-test-owner",raw,photo));db.commit();initialize(db)
            assert db.execute("SELECT state FROM evidence WHERE id=?",(testid,)).fetchone()[0]=="ready"
            if api:
                print("Checking authenticated upload, exact replay and private archive",flush=True)
                c["workspace"]=live
                with db:db.execute("UPDATE evidence SET retry=0")
                sender=Sender(c,dbfile)
                while sender.send_one(db):pass
                ack=db.execute("SELECT case_id FROM receipts WHERE id=?",(ident,)).fetchone()
                assert ack and not db.execute("SELECT 1 FROM evidence WHERE id=?",(ident,)).fetchone(),sender.state
                # Replay the exact packet after a missing receipt. This must return the same event and case.
                with db:db.execute("INSERT INTO evidence(id,owner,state,meta,photo,middle,ending,clip) VALUES(?,?,'ready',?,?,?,?,?)",
                                   (ident,c["_owner"],raw,photo,middle,end,clip))
                assert sender.send_one(db) and db.execute("SELECT case_id FROM receipts WHERE id=?",(ident,)).fetchone()==ack
                archive=requests.get(api+"/api/camera-events/"+ident+"/archive",headers={"Authorization":"Bearer "+sender.token},timeout=10).json()
                assert archive["event"]["frames"]==m["frames"] and archive["event"]["clipBytes"]==len(clip)
            c["_shift"]=(22*60,6*60)
            from datetime import datetime
            assert on_shift(c,datetime(2026,12,2,2,0,tzinfo=c["_tz"]).timestamp())
            assert not on_shift(c,datetime(2026,12,2,12,0,tzinfo=c["_tz"]).timestamp())
        process_checks=lifecycle(cfg,root) if os.name=="posix" and not args.upload_only else {"status":"Separate Linux CPU/lifecycle step"}
        print(json.dumps({"provider":detector.session.get_providers() if detector else None,"realModelFrames":real.get("inferred"),"process":process_checks,
               "lastInferenceMs":real.get("last_inference_ms"),"controlledClipMs":m["durationMs"],"ffprobe":probe,
               "controlledFrames":len(m["frames"]),"offlineAndRestart":True,"sameIdRetry":bool(api)},ensure_ascii=True))


if __name__=="__main__":main()
