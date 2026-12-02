"""Headless, single-camera CPU reference for a mine cab. Run with --config PATH."""
from __future__ import annotations

import argparse
import hashlib
import json
import logging
import math
import multiprocessing as mp
import os
import queue
import shutil
import signal
import sys
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image

from evidence import Event, Sender, initialize, open_db, photograph, plain, stamp, verify_endpoint


CLASSES=["cigarette","device_low","device_head","earphone","yawn"]
MODEL_SHA="9ecff721e93f93c683124400c09b0ef289dbd1ab1db0eb94d61dc788c857a754"


def load_config(path):
    c=json.loads(path.read_text(encoding="utf-8-sig"))
    for k in ("station","camera_name","source","timezone","state_dir","model","manifest","workspace","account","password"):
        if not isinstance(c.get(k),str) or not c[k].strip():raise ValueError("Missing "+k)
    if len(c["station"])>80 or len(c["camera_name"])>160:raise ValueError("Camera name/station too long")
    c["workspace"]=c["workspace"].rstrip("/")
    verify_endpoint(c["workspace"])
    c["_owner"]=c["workspace"]+"\n"+c["account"].lower()
    c["_tz"]=ZoneInfo(c["timezone"])
    c["_shift"]=None
    if c.get("shift"):
        start,end=c["shift"].split("-")
        def minute(s):
            t=datetime.strptime(s,"%H:%M");return t.hour*60+t.minute
        c["_shift"]=minute(start),minute(end)
        if c["_shift"][0]==c["_shift"][1]:raise ValueError("Use null for a 24-hour shift")
    kind=c.get("source_type","usb")
    if kind not in {"usb","rtsp","file"}:raise ValueError("Invalid source_type")
    c["source_type"]=kind
    if kind=="file" and urlsplit(c["workspace"]).hostname not in {"127.0.0.1","localhost","::1"}:
        raise ValueError("Video replay is limited to an isolated loopback workspace")
    if kind=="file" and not Path(c["source"]).is_file():raise ValueError("Replay requires a local video file")
    if kind=="rtsp" and urlsplit(c["source"]).scheme not in {"rtsp","rtsps"}:raise ValueError("RTSP URL required")
    for k,default,lo,hi in (("threads",2,1,32),("reserve_mib",512,32,1000000),("max_pending",200,1,10000)):
        c[k]=int(c.get(k,default))
        if not lo<=c[k]<=hi:raise ValueError("Value outside range: "+k)
    return c


def on_shift(c,ts):
    if c["_shift"] is None:return True
    now=datetime.fromtimestamp(ts,c["_tz"])
    shift_start,shift_end=c["_shift"];minute=60*now.hour+now.minute
    return shift_start<=minute<shift_end if shift_start<shift_end else minute>=shift_start or minute<shift_end


def shift_start(c,ts):
    day=datetime.fromtimestamp(ts,c["_tz"])
    start,end=c["_shift"] or (0,0)
    if start>end and day.hour*60+day.minute<end:day-=timedelta(days=1)
    return day.replace(hour=start//60,minute=start%60,second=0,microsecond=0).isoformat()


class Detector:
    def __init__(self,c):
        self.meta=json.loads(Path(c["manifest"]).read_text(encoding="utf-8-sig"))
        model=Path(c["model"])
        with model.open("rb") as f:actual=hashlib.file_digest(f,"sha256").hexdigest()
        if (self.meta.get("sha256")!=actual or actual!=MODEL_SHA or self.meta["classes"]!=CLASSES or
                self.meta.get("size")!=640 or self.meta.get("threshold")!=.21 or model.stat().st_size!=self.meta["bytes"]):
            raise ValueError("Model or manifest differs from the approved five-class deployment")
        opts=ort.SessionOptions();opts.intra_op_num_threads=c["threads"];opts.inter_op_num_threads=1
        opts.add_session_config_entry("session.intra_op.allow_spinning","0")
        self.session=ort.InferenceSession(str(model),sess_options=opts,providers=["CPUExecutionProvider"])
        if [(x.name,x.type,x.shape) for x in self.session.get_inputs()]!=[("rgb","tensor(uint8)",[1,3,640,640])]:
            raise ValueError("Unexpected ONNX input")
        if [x.name for x in self.session.get_outputs()]!=["boxes","scores","labels"]:raise ValueError("Unexpected outputs")

    def detect(self,frame):
        started=time.perf_counter()
        h,w=frame.shape[:2];ratio=min(640/w,640/h)
        nw,nh=max(1,round(w*ratio)),max(1,round(h*ratio));x,y=(640-nw)//2,(640-nh)//2
        rgb=Image.fromarray(cv2.cvtColor(frame,cv2.COLOR_BGR2RGB)).resize((nw,nh),Image.Resampling.BILINEAR)
        data=np.full((640,640,3),114,np.uint8);data[y:y+nh,x:x+nw]=np.asarray(rgb)
        boxes,scores,labels=self.session.run(None,{"rgb":np.ascontiguousarray(data.transpose(2,0,1)[None])})
        dets=[]
        for box,score,kind in zip(boxes.reshape(-1,4),scores.ravel(),labels.ravel()):
            if not (float(score)>=self.meta["threshold"] and 0<=int(kind)<len(CLASSES) and np.isfinite(box).all()):continue
            b=[min(w,max(0.,(float(v)-x)*w/nw)) if i%2==0 else min(h,max(0.,(float(v)-y)*h/nh)) for i,v in enumerate(box)]
            if b[2]>b[0] and b[3]>b[1]:dets.append({"classId":int(kind),"score":float(score),"box":b})
        return dets,round((time.perf_counter()-started)*1000,1)


class Episodes:
    def __init__(self):
        self.hits={};self.quiet={}

    def step(self,dets,at):
        ids={d["classId"] for d in dets};triggered=[]
        for k in list(self.hits):
            if k not in ids:self.hits.pop(k)
        for k in list(self.quiet):
            self.quiet[k]=0 if k in ids else self.quiet[k]+1
            if self.quiet[k]>=2:del self.quiet[k]
        for k in sorted(ids):
            n,first=self.hits.get(k,(0,at));self.hits[k]=(n+1,first)
            if n>=1 and k not in self.quiet:triggered.append(k);self.quiet[k]=0
        return triggered,min((self.hits[k][1] for k in triggered),default=at)


def reader(kind,source,out,stop):
    """Isolate any blocked vendor driver in a replaceable input process."""
    if kind=="rtsp":
        # Some vendor/FFmpeg error strings echo the complete authenticated RTSP URL.
        with open(os.devnull,"wb") as sink:os.dup2(sink.fileno(),2)
    cv2.setNumThreads(1)
    parent=mp.parent_process()
    def push(value):
        while not stop.is_set() and (parent is None or parent.is_alive()):
            try:out.put(value,timeout=.1);return
            except queue.Full:
                try:out.get_nowait()
                except queue.Empty:pass
    if kind=="usb":
        dev=int(source) if source.isdigit() else source
        cap=cv2.VideoCapture(dev,cv2.CAP_V4L2 if sys.platform.startswith("linux") else cv2.CAP_ANY)
        cap.set(cv2.CAP_PROP_BUFFERSIZE,1)
    else:
        cap=cv2.VideoCapture(source,cv2.CAP_FFMPEG,[cv2.CAP_PROP_OPEN_TIMEOUT_MSEC,4000,cv2.CAP_PROP_READ_TIMEOUT_MSEC,4000])
    try:
        if not cap.isOpened():push(("disconnect",None,None));return
        rawfps=cap.get(cv2.CAP_PROP_FPS);fps=rawfps if math.isfinite(rawfps) and rawfps>0 else 25
        due=0.;first=time.monotonic();index=0
        while not stop.is_set() and (parent is None or parent.is_alive()):
            ok,f=cap.read()
            if not ok:push(("end" if kind=="file" else "disconnect",None,None));return
            if kind=="file":
                if stop.wait(max(0,first+index/fps-time.monotonic())):return
                index+=1
            now=time.monotonic()
            if now<due:continue
            due=now+.16
            w,h=f.shape[1],f.shape[0];scale=min(1,960/max(w,h))
            if scale<1:f=cv2.resize(f,(max(1,round(w*scale)),max(1,round(h*scale))),interpolation=cv2.INTER_AREA)
            push(("frame",time.time(),f))
    finally:cap.release()


class Lock:
    def __init__(self,path):
        self.f=path.open("a+b")
        if os.name=="nt":
            import msvcrt
            if path.stat().st_size==0:self.f.write(b"0");self.f.flush()
            self.f.seek(0);msvcrt.locking(self.f.fileno(),msvcrt.LK_NBLCK,1)
        else:
            import fcntl
            fcntl.flock(self.f,fcntl.LOCK_EX|fcntl.LOCK_NB)


def atomic_health(path,data):
    tmp=path.with_suffix(".tmp")
    tmp.write_text(plain(data),encoding="utf8");os.replace(tmp,path)


def monitor(c,detector,db,dbfile,sender,stop,started,limit):
    ctx=mp.get_context("spawn");healthfile=dbfile.parent/"health.json"
    state={"schema":1,"station":c["station"],"source":c["source_type"],"camera":"connecting",
           "inference":"ready","frames":0,"inferred":0,"last_frame":None,"last_distinct_frame":None,"last_inference_ms":None,
           "model_sha256":detector.meta["sha256"],"processed_fps":0.,"started":stamp(time.time()),
           "ffmpeg":bool(shutil.which("ffmpeg")),"coverage_basis":"实际接收到的画面；缺帧期间覆盖未知"}
    def health():
        atomic_health(healthfile,{**state,"at":stamp(time.time()),"upload":sender.state,"last_receipt":sender.last_receipt,
                    "pending":db.execute("SELECT count(*) FROM evidence").fetchone()[0],
                    "disk_free_mib":shutil.disk_usage(dbfile.parent).free//1048576})
    def capacity():
        return (shutil.disk_usage(dbfile.parent).free>=c["reserve_mib"]*1048576 and
                db.execute("SELECT count(*) FROM evidence").fetchone()[0]<c["max_pending"])
    jobs=[]
    with ThreadPoolExecutor(max_workers=1) as infer, ThreadPoolExecutor(max_workers=1) as encoder:
        while not stop.is_set() and (not limit or time.monotonic()-started<limit):
            for job in jobs[:]:
                if job.done():job.result();jobs.remove(job)
            if not on_shift(c,time.time()) or not capacity():
                state["camera"]="off_shift" if not on_shift(c,time.time()) else "capacity";health();stop.wait(2);continue
            q=ctx.Queue(maxsize=2);end=ctx.Event();p=ctx.Process(target=reader,args=(c["source_type"],c["source"],q,end),daemon=True)
            p.start();session=str(uuid.uuid4());episodes=Episodes();active=[];reason="disconnect";future=None
            state["camera"]="connecting";state["monitor_session"]=session
            state["last_frame"]=state["last_distinct_frame"]=None
            state["shift_start"]=shift_start(c,time.time());session_inferred=state["inferred"]
            with db:db.execute("INSERT INTO coverage(session,station,shift_start,opened,reason) VALUES(?,?,?,?,'active')",
                               (session,c["station"],state["shift_start"],stamp(time.time())))
            last_arrival=time.monotonic();last_motion=last_arrival;last_hash=None;last_infer=-1.;last_health=0;last_at=None
            def accept_result():
                nonlocal future
                if future is None:return
                dets,ms=future.result();future=None
                state["last_inference_ms"]=ms;state["inferred"]+=1
                state["processed_fps"]=round(state["inferred"]/max(1,time.monotonic()-started),2)
                ids,first=episodes.step(dets,observed)
                if ids:
                    if not capacity():state["camera"]="capacity";return
                    if time.time()<observed:state["camera"]="clock_jump";return
                    active.append(Event(db,c,detector.meta,session,"bridge" if c["source_type"]=="rtsp" else "device",
                                        time.time(),ids,dets,inference_frame,first,observed))
            try:
                while not stop.is_set():
                    now=time.monotonic()
                    if limit and now-started>=limit:reason="stop";break
                    if not on_shift(c,time.time()):reason="off_shift";break
                    if future is not None and future.done():accept_result()
                    if now-last_health>=1:
                        health();last_health=now
                        with db:db.execute("UPDATE coverage SET last_frame=?,last_distinct=?,inferred=? WHERE session=?",
                                (state["last_frame"],state["last_distinct_frame"],state["inferred"]-session_inferred,session))
                    for job in jobs[:]:
                        if job.done():job.result();jobs.remove(job)
                    if state["camera"] in {"capacity","clock_jump"}:reason=state["camera"];break
                    try:kind,at,frame=q.get(timeout=.15)
                    except queue.Empty:
                        if not p.is_alive() or now-last_arrival>8:break
                        continue
                    if kind!="frame":reason=kind;break
                    if last_at is not None and at<last_at:reason="clock_jump";break
                    last_at=at;last_arrival=now;state["frames"]+=1;state["last_frame"]=stamp(at)
                    image_hash=hashlib.blake2s(memoryview(frame),digest_size=12).digest()
                    if image_hash==last_hash:
                        if now-last_motion>=4:reason="frozen";break
                        continue
                    last_motion=now;last_hash=image_hash;state["last_distinct_frame"]=stamp(at);state["camera"]="streaming"
                    pic=photograph(frame,at) if active else None
                    for event in active[:]:
                        event.add(at,pic)
                        if at>=event.triggered+6:
                            active.remove(event);jobs.append(encoder.submit(event.finish,dbfile,"window"))
                    if future is None and now-last_infer>=.75:
                        observed,inference_frame=at,frame;future=infer.submit(detector.detect,frame);last_infer=now
                if stop.is_set():reason="stop"
                if future is not None:accept_result()
            finally:
                end.set();p.join(1)
                if p.is_alive():p.terminate();p.join(3)
                q.cancel_join_thread();q.close()
                for event in active:jobs.append(encoder.submit(event.finish,dbfile,reason))
                state["camera"]=reason;state["last_session_end"]=stamp(time.time());state["last_end_reason"]=reason;health()
                with db:db.execute("UPDATE coverage SET last_frame=?,last_distinct=?,ended=?,reason=?,inferred=? WHERE session=?",
                       (state["last_frame"],state["last_distinct_frame"],state["last_session_end"],reason,
                        state["inferred"]-session_inferred,session))
            if reason=="end" or c["source_type"]=="file":break
            if reason in {"disconnect","frozen"}:stop.wait(2)
        for job in jobs:job.result()
        state["camera"]="stopped";health()
    return state


def run(c,limit=0,detector=None):
    os.umask(0o077)
    root=Path(c["state_dir"]);root.mkdir(parents=True,exist_ok=True);dbfile=root/"evidence.sqlite3"
    guard=Lock(root/"service.lock");stop=threading.Event();sender_stop=threading.Event()
    for sig in (signal.SIGINT,signal.SIGTERM):signal.signal(sig,lambda *_:stop.set())
    try:
        with closing(open_db(dbfile)) as db:
            initialize(db);sender=Sender(c,dbfile)
            uploader=threading.Thread(target=sender.run,args=(sender_stop,),daemon=True);uploader.start()
            try:
                atomic_health(root/"health.json",{"at":stamp(time.time()),"station":c["station"],"camera":"waiting","inference":"loading"})
                try:detector=detector or Detector(c)
                except Exception as exc:
                    atomic_health(root/"health.json",{"at":stamp(time.time()),"station":c["station"],"camera":"waiting",
                                "inference":"failed","reason":type(exc).__name__})
                    raise
                return monitor(c,detector,db,dbfile,sender,stop,time.monotonic(),limit)
            finally:
                sender_stop.set();uploader.join(1)
    finally:guard.f.close()


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument("--config",type=Path,required=True)
    parser.add_argument("--seconds",type=float,default=0,help="Bound the run for commissioning; 0 uses the configured shift")
    args=parser.parse_args()
    logging.basicConfig(level=logging.INFO)
    try:run(load_config(args.config),args.seconds)
    except Exception as exc:
        logging.error("Edge process stopped (%s). Inspect configuration, space, camera, model and health.json.",type(exc).__name__)
        sys.exit(1)
