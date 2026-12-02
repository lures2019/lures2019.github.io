"""Durable local evidence, post-trigger video and the private workgroup wire protocol."""
from __future__ import annotations

import hashlib
import json
import logging
import sqlite3
import subprocess
import tempfile
import time
import uuid
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

import cv2
import requests


def stamp(sec):
    return datetime.fromtimestamp(sec, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def plain(obj):
    return json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def photograph(frame, when):
    for quality in (88, 70, 48, 28):
        good, encoded = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, quality])
        if good and encoded.nbytes <= 384 * 1024:
            image = encoded.tobytes()
            return {"at": stamp(when), "sha256": sha(image), "width": frame.shape[1],
                    "height": frame.shape[0], "bytes": len(image)}, image
    raise RuntimeError("Unable to encode evidence JPEG")


def open_db(path):
    db = sqlite3.connect(path, timeout=15)
    db.execute("PRAGMA synchronous=FULL")
    return db


def initialize(db):
    db.execute("PRAGMA journal_mode=WAL")
    db.executescript("""
      CREATE TABLE IF NOT EXISTS evidence(
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, state TEXT NOT NULL,
        meta TEXT NOT NULL, photo BLOB NOT NULL, middle BLOB, ending BLOB, clip BLOB,
        attempts INTEGER DEFAULT 0, retry REAL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY, case_id TEXT NOT NULL, received TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS coverage(session TEXT PRIMARY KEY,station TEXT,shift_start TEXT,
        opened TEXT,last_frame TEXT,last_distinct TEXT,ended TEXT,reason TEXT,inferred INTEGER DEFAULT 0);
    """)
    # A trigger photo + a conservative missing-video status are committed before encoding.
    with db:
        db.execute("UPDATE evidence SET state='ready' WHERE state='draft'")
        db.execute("UPDATE coverage SET reason='unclean_restart',ended=last_distinct WHERE reason='active'")


class Event:
    def __init__(self, db, config, manifest, session, origin, triggered, hits, dets, frame, first_at, captured):
        self.times = []
        self.samples = []
        self.first, photo = photograph(frame, captured)
        self.first["kind"] = "photo"
        self.triggered = triggered
        self.id = str(uuid.uuid4())
        self.meta = {
            "id": self.id, "monitorSession": session, "station": config["station"], "source": origin,
            "camera": config["camera_name"], "zone": config["timezone"],
            "offsetMinutes": int(datetime.fromtimestamp(captured, config["_tz"]).utcoffset().total_seconds()/60),
            "firstSeenAt": stamp(first_at), "frameAt": stamp(captured), "triggeredAt": stamp(triggered),
            "classes": sorted(hits), "detections": dets, "width": frame.shape[1], "height": frame.shape[0],
            "modelSha256": manifest["sha256"], "threshold": manifest["threshold"],
            "clipState": "missing", "clipStart": None, "clipEnd": None, "durationMs": 0,
            "clipWidth": None, "clipHeight": None, "codec": None, "clipSha256": None,
            "clipNote": "记录在录像提交前中断，已保留触发抓拍。",
            "photoSha256": self.first["sha256"], "frames": [self.first],
        }
        with db:
            db.execute("INSERT INTO evidence(id,owner,state,meta,photo) VALUES(?,?,'draft',?,?)",
                       (self.id, config["_owner"], plain(self.meta), photo))

    def add(self, when, picture):
        if when < self.triggered or when > self.triggered + 6.3 or self.times and when <= self.times[-1]:
            return
        self.times.append(when)
        self.samples.append(picture)

    def finish(self, dbfile, reason):
        m = self.meta
        extra = [(t,f,b) for t,(f,b) in zip(self.times,self.samples) if f["sha256"] != self.first["sha256"]]
        extras = {}
        if extra:
            t_end, f_end, b_end = extra[-1]
            mid = [entry for entry in extra[:-1] if entry[1]["sha256"] != f_end["sha256"]]
            if mid:
                _, f, b = min(mid, key=lambda e: abs(e[0]-(t_end+self.triggered)/2))
                m["frames"].append({**f,"kind":"frame-middle"})
                extras["middle"] = b
            m["frames"].append({**f_end,"kind":"frame-end"})
            extras["ending"] = b_end
        video = None
        if len(self.times) >= 2:
            try:
                video, w, h = real_time_clip(self.times, self.samples)
                duration = round((self.times[-1]-self.times[0])*1000)
                coverage_gap = any(b-a>2.2 for a,b in zip(self.times,self.times[1:]))
                complete = reason == "window" and duration >= 5500 and not coverage_gap
                m.update(clipStart=stamp(self.times[0]),clipEnd=stamp(self.times[-1]),durationMs=duration,
                         clipState="complete" if complete else "interrupted",clipSha256=sha(video),
                         codec="video/mp4;codecs=avc1",clipWidth=w,clipHeight=h,
                         clipNote="触发后连续采集完成。" if complete else "已保存可用时段。"+("采集中途出现长时间缺帧。" if coverage_gap else REASONS.get(reason,"采集时段不足。")))
            except (OSError, ValueError, subprocess.SubprocessError) as exc:
                logging.warning("Event %s encoder failed (%s)", self.id,type(exc).__name__)
                m["clipNote"] = "录像编码失败，现场抓拍已保留。"
        else:
            m["clipNote"] = "连续有效画面不足，现场抓拍已保留。"+REASONS.get(reason,"")
        with closing(open_db(dbfile)) as db, db:
            db.execute("UPDATE evidence SET state='ready',meta=?,middle=?,ending=?,clip=? WHERE id=?",
                       (plain(m),extras.get("middle"),extras.get("ending"),video,self.id))


REASONS = {"stop":"服务停止。", "disconnect":"摄像头断流。", "frozen":"画面连续冻结。",
           "end":"视频结束。", "off_shift":"本次班次结束。","capacity":"本地存储空间不足。"}


def real_time_clip(times, samples):
    # JPEGs and their measured time offsets feed the concat demuxer. No invented fixed source FPS.
    width,height=samples[0][0]["width"],samples[0][0]["height"]
    if any((s["width"],s["height"])!=(width,height) for s,_ in samples):
        raise ValueError("Camera geometry changed")
    with tempfile.TemporaryDirectory(prefix="mine-clip-") as tmp:
        root=Path(tmp)
        lines=["ffconcat version 1.0"]
        for idx, (_,data) in enumerate(samples):
            name=f"frame_{idx:03d}.jpg"
            (root/name).write_bytes(data)
            lines.extend(["file "+name,"option framerate 1000"])
            if idx+1<len(times):
                lines.append(f"duration {times[idx+1]-times[idx]:.6f}")
        (root/"timeline.txt").write_text("\n".join(lines)+"\n",encoding="ascii")
        result=subprocess.run(["ffmpeg","-nostdin","-v","error","-f","concat","-safe","0","-i","timeline.txt",
                               "-fps_mode","vfr","-an","-c:v","libx264","-threads","1","-preset","veryfast",
                               "-vf","pad=ceil(iw/2)*2:ceil(ih/2)*2","-pix_fmt","yuv420p","-b:v","550k",
                               "-maxrate","800k","-bufsize","1000k","-movflags","+faststart","event.mp4"],
                              cwd=root,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,timeout=30)
        if result.returncode:raise ValueError("FFmpeg encoding failure")
        clip=(root/"event.mp4").read_bytes()
        if not 16<=len(clip)<=4*1024*1024:raise ValueError("Video size outside service limits")
        return clip,(width+1)//2*2,(height+1)//2*2


def verify_endpoint(base):
    p=urlsplit(base)
    if p.username or p.password or p.query or p.fragment or p.path not in ("","/") or not p.hostname:
        raise ValueError("workspace must be an origin without credentials")
    if p.scheme!="https" and not(p.scheme=="http" and p.hostname in {"localhost","127.0.0.1","::1"}):
        raise ValueError("workspace must use HTTPS, or loopback for local acceptance")


class Sender:
    def __init__(self, config, dbfile):
        self.cfg,self.dbfile=config,dbfile
        self.session=requests.Session()
        self.token=None
        self.last_receipt=None
        self.state="waiting"

    def send_one(self,db):
        row=db.execute("""SELECT id,meta,photo,middle,ending,clip,attempts FROM evidence
                       WHERE owner=? AND state='ready' AND retry<=? ORDER BY retry,rowid LIMIT 1""",
                       (self.cfg["_owner"],time.time())).fetchone()
        if row is None:return False
        ident,raw,photo,middle,end,clip,attempts=row
        try:
            if not self.token:
                auth=self.session.post(self.cfg["workspace"]+"/api/login",json={"username":self.cfg["account"],
                    "password":self.cfg["password"]},timeout=(5,12),allow_redirects=False)
                auth.raise_for_status()
                self.token=auth.json()["token"]
            files={"metadata":(None,raw),"photo":("trigger.jpg",photo,"image/jpeg")}
            for kind,content in (("frame-middle",middle),("frame-end",end)):
                if content:files[kind]=(kind+".jpg",content,"image/jpeg")
            if clip:files["clip"]=("event.mp4",clip,"video/mp4")
            resp=self.session.post(self.cfg["workspace"]+"/api/camera-events",files=files,
                        headers={"Authorization":"Bearer "+self.token},timeout=(5,35),allow_redirects=False)
            if resp.status_code==401:self.token=None
            resp.raise_for_status()
            ack=resp.json();m=json.loads(raw)
            if ack.get("id")!=ident or not ack.get("caseId") or ack.get("frameHashes")!=[f["sha256"] for f in m["frames"]]:
                raise ValueError("Receipt mismatch")
            self.last_receipt=stamp(time.time())
            with db:
                db.execute("INSERT OR REPLACE INTO receipts VALUES (?,?,?)",(ident,ack["caseId"],self.last_receipt))
                db.execute("DELETE FROM evidence WHERE id=?",(ident,))
            self.state="connected"
            return True
        except (requests.RequestException, OSError, ValueError, KeyError) as e:
            status=getattr(getattr(e,"response",None),"status_code",None)
            self.state="upload_pending_"+str(status or type(e).__name__)
            delay=min(300,2**min(attempts+1,8))
            if status in (401,403,429):delay=300
            with db:db.execute("UPDATE evidence SET retry=?,attempts=attempts+1 WHERE id=?",(time.time()+delay,ident))
            return False

    def run(self,stop):
        with closing(open_db(self.dbfile)) as db:
            row=db.execute("SELECT MAX(received) FROM receipts").fetchone()
            self.last_receipt=row[0] if row else None
            while not stop.is_set():
                if not self.send_one(db):stop.wait(1)
