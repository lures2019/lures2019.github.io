import {detectorCatalog} from "./default-model.js";
import {periodWindow} from "./management-metrics.js";

// Runs and their evidence thumbnails are committed together. Listing runs for
// statistics never reads the image blobs or the source video.
const RUNS="runs", PHOTOS="thumbnails", DB_NAME="mine-console-video-ledger-v1";
const reviewStates=new Set(["pending","confirmed","uncertain","dismissed"]);
const shaPattern=/^[a-f0-9]{64}$/;
let connection;
export const VIDEO_POLICY=Object.freeze({
  version:"video-sampling-1",intervalMs:1000,consecutiveHits:2,consecutiveMisses:2,maxFrameSide:1600
});

function openLedger() {
  if(!connection) connection=new Promise((resolve,reject)=>{
    const req=indexedDB.open(DB_NAME,1);
    req.onupgradeneeded=()=>{
      req.result.createObjectStore(RUNS,{keyPath:"id"});
      req.result.createObjectStore(PHOTOS);
    };
    req.onsuccess=()=>{
      const db=req.result;
      db.onversionchange=()=>{db.close();connection=null;};
      resolve(db);
    };
    req.onerror=()=>{connection=null;reject(req.error||Error("无法打开本机录像记录。"));};
  });
  return connection;
}
async function readOne(store,method,key) {
  const db=await openLedger();
  return new Promise((resolve,reject)=>{
    const records=db.transaction(store).objectStore(store);
    const req=method==="getAll"?records.getAll():records.get(key);
    req.onsuccess=()=>resolve(req.result??null);
    req.onerror=()=>reject(req.error);
  });
}
function formalKey(sha) {return "formal/"+sha;}
function trialKey(sha,modelSha,threshold) {return ["trial",sha,modelSha,threshold,VIDEO_POLICY.version].join("/");}
export const getVideoRun=id=>readOne(RUNS,"get",id);
export const findFormalVideo=sha=>getVideoRun(formalKey(sha));
export const findTrialVideo=(sha,modelSha,threshold)=>getVideoRun(trialKey(sha,modelSha,threshold));
export const getVideoThumbnail=(runId,eventId)=>readOne(PHOTOS,"get",[runId,eventId]);
export async function listVideoRuns() {
  const runs=await readOne(RUNS,"getAll");
  return runs.sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||a.id.localeCompare(b.id));
}
async function writeRun(id,withEvidence,change) {
  const db=await openLedger();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(withEvidence?[RUNS,PHOTOS]:[RUNS],"readwrite");
    const runs=tx.objectStore(RUNS);
    let value,failure;
    const get=runs.get(id);
    get.onsuccess=()=>{
      try { value=change(get.result,runs,withEvidence?tx.objectStore(PHOTOS):null); }
      catch(error){failure=error;tx.abort();}
    };
    tx.onabort=()=>reject(failure||tx.error||Error("未能保存录像结果，请检查本机剩余空间。"));
    tx.oncomplete=()=>resolve(value);
  });
}
function timestamp(value) {
  if(value==null||value==="") return null;
  const m=typeof value==="string" && /^(\d{4}-\d\d-\d\d)T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if(!m||!Number.isFinite(Date.parse(value))||new Date(m[1]+"T00:00:00Z").toISOString().slice(0,10)!==m[1]) {
    throw Error("拍摄起始时间需要是真实日期，并包含时区。");
  }
  return value;
}
function textValue(value,label) {
  if(typeof value!=="string"||!value.trim()) throw Error("缺少"+label+"。");
  return value.trim();
}
const validMs=value=>Number.isSafeInteger(value)&&value>=0;
const validScore=value=>typeof value==="number"&&Number.isFinite(value)&&value>=0&&value<=1;

export async function saveVideoRun(input) {
  const {mode,fileSha256,modelSha256,threshold,durationMs}=input;
  const fileName=textValue(input.fileName,"录像名称");
  const model=detectorCatalog.find(m=>m.sha256===modelSha256);
  if(!shaPattern.test(fileSha256)||!model||!["formal","trial"].includes(mode)||
     !validScore(threshold)||!validMs(durationMs)||durationMs===0||!Array.isArray(input.events)) {
    throw Error("录像标识、模型、时长或分析参数无效。");
  }
  if(mode==="formal"&&threshold!==model.threshold) throw Error("正式记录需要使用所选模型的默认置信度。");
  const recordedAt=timestamp(input.recordedAt);
  const id=mode==="formal"?formalKey(fileSha256):trialKey(fileSha256,modelSha256,threshold);
  const evidence=[];
  const events=input.events.map(item=>{
    const {classId,startMs,endMs,peakScore}=item;
    if(!Number.isInteger(classId)||classId<0||classId>4||!validMs(startMs)||!validMs(endMs)||
       startMs>endMs||endMs>durationMs||!validScore(peakScore)||peakScore<threshold) throw Error("录像候选的类别、时段或置信度无效。");
    const eventId=classId+"@"+startMs;
    let thumbnailMs=null,thumbnailScore=null;
    if(item.thumbnail!=null) {
      if(!(item.thumbnail instanceof Blob)||item.thumbnail.type!=="image/jpeg"||!item.thumbnail.size) throw Error("录像抓拍需要有效的 JPEG 图像。");
      thumbnailMs=item.thumbnailMs??null;thumbnailScore=item.thumbnailScore??null;
      if(thumbnailMs!==null&&(!validMs(thumbnailMs)||thumbnailMs<startMs||thumbnailMs>endMs)) throw Error("录像抓拍时间超出事件时段。");
      if(thumbnailScore!==null&&(!validScore(thumbnailScore)||thumbnailScore<threshold||thumbnailScore>peakScore)) throw Error("录像抓拍分数不在该事件范围内。");
      evidence.push([eventId,item.thumbnail]);
    }
    return {id:eventId,classId,startMs,endMs,peakScore,hasThumbnail:item.thumbnail!=null,thumbnailMs,thumbnailScore,status:"pending",revision:0,history:[]};
  }).sort((a,b)=>a.startMs-b.startMs||a.classId-b.classId);
  const ends=new Map();
  for(const e of events) {
    if(ends.has(e.classId)&&ends.get(e.classId)>=e.startMs) throw Error("同类候选时段重复或重叠，请先合并连续事件。");
    ends.set(e.classId,e.endMs);
  }
  const createdAt=new Date().toISOString();
  const run={id,fileSha256,fileName,durationMs,mode,modelSha256,modelName:model.name,
    threshold,defaultThreshold:model.threshold,policy:{...VIDEO_POLICY},recordedAt,createdAt,revision:0,timeHistory:[],events};
  const result=await writeRun(id,true,(previous,runs,photos)=>{
    if(previous) return {run:previous,created:false};
    runs.add(run);
    for(const [eventId,blob] of evidence) photos.add(blob,[id,eventId]);
    return {run,created:true};
  });
  if(result.created) signalChange();
  return result;
}
function signalChange() { globalThis.dispatchEvent(new Event("mine-video-ledger-change")); }
export async function reviewVideoEvent(runId,eventId,status,expectedRevision,actor="本机复核人员") {
  if(!reviewStates.has(status)) throw Error("请选择有效的复核结果。");
  const reviewer=textValue(actor,"复核人");
  const result=await writeRun(runId,false,(run,runs)=>{
    if(!run||run.mode!=="formal") throw Error("只能复核正式录像记录。");
    const event=run.events.find(e=>e.id===eventId);
    if(!event||event.revision!==expectedRevision) throw Error("该事件已更新，请重新打开后复核。");
    if(event.status!==status) {
      event.history.push({from:event.status,to:status,at:new Date().toISOString(),actor:reviewer});
      event.status=status;event.revision++;run.revision++;runs.put(run);
    }
    return run;
  });
  signalChange();return result;
}
export async function setVideoRecordedAt(runId,value,expectedRevision) {
  const recordedAt=timestamp(value);
  const result=await writeRun(runId,false,(run,runs)=>{
    if(!run||run.revision!==expectedRevision) throw Error("录像记录已更新，请重新打开后补录拍摄时间。");
    if(run.recordedAt!==recordedAt) {
      run.timeHistory.push({from:run.recordedAt,to:recordedAt,at:new Date().toISOString()});
      run.recordedAt=recordedAt;run.revision++;runs.put(run);
    }
    return run;
  });
  signalChange();return result;
}

export function videoEventTotals(runs,period="all",date="") {
  const window=period==="all"?null:periodWindow(period,date);
  const start=window?Date.parse(window.start):-Infinity, end=window?Date.parse(window.endExclusive):Infinity;
  const counts=Array(5).fill(0),unknownCounts=Array(5).fill(0);
  const sources=new Set();
  for(const run of runs) {
    if(run.mode!=="formal"||sources.has(run.fileSha256)) continue;
    sources.add(run.fileSha256);
    const first=run.recordedAt===null?NaN:Date.parse(run.recordedAt);
    for(const event of run.events) {
      if(event.status!=="confirmed") continue;
      const at=first+event.startMs;
      if(!Number.isFinite(at)) unknownCounts[event.classId]++;
      else if(at>=start&&at<end) counts[event.classId]++;
    }
  }
  return {window,counts,unknownCounts,total:counts.reduce((a,b)=>a+b,0),unknown:unknownCounts.reduce((a,b)=>a+b,0)};
}
