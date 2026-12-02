import {account,cameraEvents,eventMedia,evidenceScope,saveCameraEvent} from "./workspace.js";
import {names} from "./paths.js";

const $=id=>document.getElementById(id);
const iso=()=>new Date().toISOString();
const digest=async blob=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",await blob.arrayBuffer())),n=>n.toString(16).padStart(2,"0")).join("");
const describe=msg=>{$("evidenceStatus").textContent=msg;};
let opened,uploading=false;
function queue(){
  if(!opened)opened=new Promise((resolve,reject)=>{
    const req=indexedDB.open("mine-camera-upload-v1",1);
    req.onupgradeneeded=()=>req.result.createObjectStore("events",{keyPath:"id"});
    req.onsuccess=()=>{req.result.onversionchange=()=>{req.result.close();opened=null;};resolve(req.result);};
    req.onerror=()=>{opened=null;reject(Error("暂存区不可用，请检查浏览器存储权限。"));};
  });
  return opened;
}
async function transact(access,run){
  const db=await queue();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction("events",access),store=tx.objectStore("events");let value,error;
    tx.oncomplete=()=>resolve(value);tx.onabort=()=>reject(error||tx.error||Error("证据暂存失败。"));
    run(store,v=>{value=v;},e=>{error=e;tx.abort();});
  });
}
function write(item,first=false){
  return transact("readwrite",(s,set,abort)=>{
    if(!first){s.put(item);return;}
    const count=s.count();count.onsuccess=()=>{if(count.result>=24)abort(Error("本机已暂存24条待传证据，请联网补传后再开启自动留证。"));else s.add(item);};
  });
}
async function nextItems(){
  const keys=await transact("readonly",(s,set)=>{const r=s.getAllKeys();r.onsuccess=()=>set(r.result);});
  return keys;
}
export async function sendPending(){
  const who=account();if(!who||uploading||!navigator.onLine)return;
  uploading=true;
  try{
    for(const key of await nextItems()){
      if(account()!==who)break;
      const item=await transact("readonly",(s,set)=>{const r=s.get(key);r.onsuccess=()=>set(r.result);});
      if(account()!==who)break;
      if(!item||item.actor!==who.name||item.scope!==evidenceScope()||item.readyAt>Date.now()||activeIds.has(key))continue;
      const f=new FormData();f.set("metadata",JSON.stringify(item.info));f.set("photo",item.photo,"capture.jpg");
      if(item.clip)f.set("clip",item.clip,item.clip.type.startsWith("video/mp4")?"event.mp4":"event.webm");
      for(const frame of item.frames||[])f.set(frame.kind,frame.blob,frame.kind+".jpg");
      const receipt=await saveCameraEvent(f);
      if(receipt.id!==key||!receipt.caseId)throw Error("工作组回执不完整。");
      if(item.info.frames&&JSON.stringify(receipt.frameHashes)!==JSON.stringify(item.info.frames.map(f=>f.sha256)))
        throw Error("工作组尚未确认全部抓拍文件，将保留本机证据并重试。");
      if(account()!==who||item.scope!==evidenceScope())break;
      const ack={id:key,caseId:receipt.caseId,actor:who.name,scope:item.scope};
      await (await import("./archive-directory.js")).rememberArchiveReceipt(ack);
      await transact("readwrite",s=>s.delete(key));
      if(account()===who&&item.scope===evidenceScope()){
        describe("工作组已收到"+(item.clip?"抓拍和短视频":"抓拍，录像缺失")+" · 机位 "+item.info.station+" · "+new Date(item.info.frameAt).toLocaleTimeString());
        window.dispatchEvent(new CustomEvent("mine-evidence-received",{detail:ack}));
      }
    }
  }catch(e){describe("证据仍在本机待传。"+e.message);}
  finally{uploading=false;}
}
const activeIds=new Set();
window.addEventListener("online",()=>sendPending());
setInterval(()=>sendPending(),30000);

function recorderType(){
  return ["video/webm;codecs=vp8","video/webm","video/mp4"].find(t=>globalThis.MediaRecorder?.isTypeSupported?.(t));
}
export function armEvidence(source){
  if(!$("autoEvidence").checked)return null;
  const actor=account()?.name,station=$("evidenceStation").value.trim();
  if(!actor||!station)throw Error("自动留证需要登录工作组，并填写车辆或机位编号。");
  const canRecord=Boolean(recorderType())&&(source!=="bridge"||Boolean(HTMLCanvasElement.prototype.captureStream));
  return {actor,station,monitorSession:crypto.randomUUID(),source,scope:evidenceScope(),stopped:false,canRecord,segments:new Set()};
}
export function stopEvidence(unit){
  if(!unit)return false;
  unit.stopped=true;
  for(const segment of unit.segments){segment.finish?.("停止监测，录像提前结束");segment.cancelWait?.();}
  return unit.segments.size>0;
}
async function record(unit,segment,stream,canvas,lastKey){
  let owned,bridgeTimer,closed=false,updates=0,copy,lastUpdate=performance.now();
  const type=recorderType();
  try{
    if(unit.source==="bridge"){
      const out=document.createElement("canvas");out.width=canvas.width;out.height=canvas.height;
      const ctx=out.getContext("2d");ctx.drawImage(canvas,0,0);
      owned=out.captureStream(5);stream=owned;
      copy=async()=>{
        try{
          const res=await fetch("./api/camera-frame",{cache:"no-store",signal:AbortSignal.timeout(2200)});
          if(!res.ok)throw Error("监控画面中断");
          const image=await createImageBitmap(await res.blob());
          const key=res.headers.get("X-Camera-Frame-Id");
          try{if(!closed&&key&&key!==lastKey){ctx.drawImage(image,0,0,out.width,out.height);updates++;lastKey=key;lastUpdate=performance.now();segment.sample(out,key,iso());}}finally{image.close();}
          if(!closed)bridgeTimer=setTimeout(copy,200);
        }catch{if(!closed)segment.finish?.("监控画面中断");}
      };
    }
    const settings=stream.getVideoTracks()[0]?.getSettings()||{};
    const rec=new MediaRecorder(stream,{mimeType:type,videoBitsPerSecond:650000});
    const chunks=[];let size=0,timer,drainTimer,note="",damaged=false;
    const start=iso(),t=performance.now();
    const output=await new Promise((resolve,reject)=>{
      segment.finish=reason=>{
        if(note)return;
        note=reason;clearTimeout(timer);
        // Some mobile encoders stall before their final dataavailable/stop event.
        drainTimer=setTimeout(()=>reject(Error("编码器未返回可播放的录像")),2500);
        try{if(rec.state!=="inactive")rec.stop();}catch(e){reject(e);}
      };
      rec.ondataavailable=e=>{
        if(e.data.size){size+=e.data.size;if(size<=4*1024*1024)chunks.push(e.data);else{damaged=true;segment.finish("录像超出单段上限");}}
      };
      rec.onerror=()=>{damaged=true;segment.finish("编码器中断");};
      rec.onstop=()=>{
        const ms=Math.round(performance.now()-t);
        if(damaged||!size||unit.source==="bridge"&&updates<2){reject(Error(damaged?note:"未取得可用的连续录像"));return;}
        if(!note)note="摄像头或编码器提前结束";
        if(note==="已录满触发后片段"&&unit.source==="bridge"&&performance.now()-lastUpdate>2200)note="监控画面停止更新，录像仅覆盖部分时段";
        resolve({clip:new Blob(chunks,{type:type.split(";")[0]}),clipStart:start,clipEnd:iso(),durationMs:ms,
          clipWidth:settings.width||null,clipHeight:settings.height||null,codec:rec.mimeType,
          clipState:note==="已录满触发后片段"&&ms>=5500?"complete":"interrupted",clipNote:note});
      };
      rec.start(500);if(copy)copy();
      timer=setTimeout(()=>segment.finish("已录满触发后片段"),6000);
    }).finally(()=>{clearTimeout(timer);clearTimeout(drainTimer);rec.ondataavailable=rec.onerror=rec.onstop=null;});
    return output;
  }finally{closed=true;clearTimeout(bridgeTimer);owned?.getTracks().forEach(t=>t.stop());segment.finish=null;}
}
export function deviceFrameKey(video){
  const ordinal=video.getVideoPlaybackQuality?.().totalVideoFrames;
  return ordinal>0?"frame-"+ordinal:"time-"+video.currentTime;
}
async function sampledJpeg(picture,width,height){
  const c=document.createElement("canvas");c.width=width;c.height=height;c.getContext("2d").drawImage(picture,0,0,width,height);
  for(const quality of [.88,.7,.48,.28]){
    const blob=await new Promise(resolve=>c.toBlob(resolve,"image/jpeg",quality));
    if(blob&&blob.size<=384*1024)return blob;
  }
  return null;
}
function sampleScenes(unit,segment,video,triggerKey,triggerAt){
  const samples=[],started=performance.now();
  let key=triggerKey,timer,last=started,closed=false;
  segment.sample=(picture,frameKey,at,encoded)=>{
    const now=performance.now();
    if(closed||unit.stopped||account()?.name!==unit.actor||evidenceScope()!==unit.scope||
      !frameKey||frameKey===key||at<=triggerAt||now-last<700||samples.length>=9)return;
    const w=picture.videoWidth||picture.width,h=picture.videoHeight||picture.height;
    if(!w||!h)return;
    const ratio=Math.min(1,960/Math.max(w,h)),width=Math.max(1,Math.round(w*ratio)),height=Math.max(1,Math.round(h*ratio));
    key=frameKey;last=now;
    samples.push((async()=>{
      const blob=encoded||await sampledJpeg(picture,width,height);
      return blob?{at,width,height,blob,bytes:blob.size,sha256:await digest(blob)}:null;
    })().catch(()=>null));
  };
  if(video&&unit.source==="device"){
    timer=setInterval(()=>{if(video.readyState>=2)segment.sample(video,deviceFrameKey(video),iso());},750);
  }
  return {
    async waitForCamera(){
      if(unit.stopped)return;
      await new Promise(resolve=>{
        const timeout=setTimeout(resolve,Math.max(0,6000-(performance.now()-started)));
        segment.cancelWait=()=>{clearTimeout(timeout);resolve();};
      });
      segment.cancelWait=null;
    },
    async finish(first,clipEnd){
      closed=true;clearInterval(timer);segment.sample=()=>{};
      const ordered=(await Promise.all(samples)).filter(s=>s&&s.sha256!==first.sha256&&s.at>first.at&&(!clipEnd||s.at<=clipEnd))
        .sort((a,b)=>a.at.localeCompare(b.at));
      if(!ordered.length)return [];
      const end=ordered.pop(),midpoint=(Date.parse(triggerAt)+Date.parse(end.at))/2;
      const middle=ordered.filter(s=>s.sha256!==end.sha256&&s.at<end.at)
        .sort((a,b)=>Math.abs(Date.parse(a.at)-midpoint)-Math.abs(Date.parse(b.at)-midpoint))[0];
      return [...(middle?[{kind:"frame-middle",...middle}]:[]),{kind:"frame-end",...end}];
    },
    dispose(){closed=true;clearInterval(timer);segment.cancelWait?.();}
  };
}
export async function captureEvidence(unit,{photo,canvas,video,stream,model,camera,frameKey,firstSeenAt,frameAt,triggeredAt,classes,detections}){
  if(!unit||unit.stopped)return;
  // Keep the requested post-trigger window for every distinct episode. A device that
  // actually refuses another encoder still has this incident's durable snapshot.
  const useEncoder=unit.canRecord;
  const segment={};unit.segments.add(segment);
  const scenes=sampleScenes(unit,segment,video,frameKey,triggeredAt);
  const id=crypto.randomUUID();activeIds.add(id);
  const info={id,monitorSession:unit.monitorSession,station:unit.station,source:unit.source,camera,
    zone:Intl.DateTimeFormat().resolvedOptions().timeZone||"UTC",offsetMinutes:-new Date().getTimezoneOffset(),
    firstSeenAt,frameAt,triggeredAt,classes,detections,width:canvas.width,height:canvas.height,
    modelSha256:model.sha256,threshold:model.threshold,clipState:"missing",clipStart:null,clipEnd:null,durationMs:0,
    clipWidth:null,clipHeight:null,codec:null,
    clipNote:"只有抓拍完成持久保存，未取得完整录像。",clipSha256:null,photoSha256:null};
  const item={id,scope:unit.scope,actor:unit.actor,photo,clip:null,info,readyAt:Date.now()+90000};
  try{
    info.photoSha256=await digest(photo);
    const trigger={kind:"photo",at:frameAt,sha256:info.photoSha256,bytes:photo.size,width:info.width,height:info.height};
    info.frames=[trigger];
    await write(item,true);
    if(unit.stopped)info.clipNote="抓拍已保存，停止监测时录像尚未开始。";
    else if(!useEncoder){info.clipNote="此设备不支持当前视频编码，已保留抓拍。";await scenes.waitForCamera();}
    else try{
      describe("已暂存抓拍，正在录制触发后的6秒画面…");
      const {clip,...fields}=await record(unit,segment,stream,canvas,frameKey);
      Object.assign(info,fields,{clipSha256:await digest(clip)});item.clip=clip;
    }catch(e){info.clipNote="录像未完成："+String(e.message).slice(0,210);await scenes.waitForCamera();}
    for(const {blob,...frame} of await scenes.finish(trigger,info.clipEnd)){
      info.frames.push(frame);(item.frames??=[]).push({kind:frame.kind,blob});
    }
    item.readyAt=0;await write(item);describe(navigator.onLine?"证据已暂存，正在上传工作组。":"当前离线，已暂存，联网后自动上传。");
  }finally{scenes.dispose();activeIds.delete(id);unit.segments.delete(segment);sendPending();}
}

const mediaUrls=new Set();
export function releaseEvidenceView(){for(const url of mediaUrls)URL.revokeObjectURL(url);mediaUrls.clear();}
export function evidencePanel(record){
  const make=(tag,text,cls)=>{
    const node=document.createElement(tag);
    if(text!==undefined)node.textContent=text;
    if(cls)node.className=cls;
    return node;
  };
  const formatter=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit",
    hour:"2-digit",minute:"2-digit",second:"2-digit",fractionalSecondDigits:3,hourCycle:"h23"});
  const clock=(stamp)=>{
    const time=make("time",formatter.format(new Date(stamp)).replace(",","."));
    time.dateTime=stamp;
    return time;
  };
  const button=make("button","查看摄像头留证","secondary");
  const section=make("section",undefined,"camera-proof");
  const status=make("p"),zone=make("small","以下均为北京时间","proof-zone"),list=make("div");
  status.setAttribute("role","status");
  status.tabIndex=-1;
  zone.hidden=true;
  section.setAttribute("aria-label","摄像头留证");
  button.type="button";
  section.append(button,status,zone,list);
  let before=null,loading=false;

  function eventCard(event){
    const card=make("article",undefined,"proof-event");
    card.dataset.eventId=event.id;
    const title=make("h4",event.station+" · "+event.classes.map(i=>names[i]).join("、"));
    const stamp=make("p","抓拍于 ","proof-summary");
    title.id="proof-title-"+event.id;
    stamp.id="proof-time-"+event.id;
    stamp.append(clock(event.frameAt));
    title.tabIndex=-1;
    card.setAttribute("aria-labelledby",title.id+" "+stamp.id);

    const duration=(event.durationMs/1000).toFixed(1)+" 秒";
    const state=event.clipBytes?(event.clipState==="complete"?"录像完整":"录像提前结束")+" · "+duration:"仅有抓拍";
    const frames=event.frames||[{kind:"photo",at:event.frameAt,sha256:event.photoSha256}];
    const flag=make("span",state+" · "+frames.length+" 张抓拍","proof-state");
    flag.dataset.state=event.clipState;
    const actions=make("div",undefined,"proof-actions");
    const media=make("div",undefined,"proof-media");
    card.append(title,stamp,flag,actions,media);
    const review=make("button","逐项复核本次事件","secondary");
    review.type="button";review.addEventListener("click",()=>window.dispatchEvent(new CustomEvent("mine-review-event",{detail:event.id})));actions.append(review);
    for(const [kind,label] of [["photo","查看抓拍"],["clip","播放短视频"]]){
      if(kind==="clip"&&!event.clipBytes)continue;
      const action=make("button",label,"secondary");
      const slot=make("div");
      slot.id="proof-"+event.id+"-"+kind;slot.hidden=true;
      action.type="button";action.setAttribute("aria-controls",slot.id);
      action.setAttribute("aria-expanded","false");action.setAttribute("aria-describedby",title.id+" "+stamp.id);
      actions.append(action);media.append(slot);
      action.onclick=async()=>{
        if(action.getAttribute("aria-busy")==="true")return;
        if(!slot.hidden){
          slot.querySelector("video")?.pause();slot.hidden=true;
          action.setAttribute("aria-expanded","false");action.textContent=label;return;
        }
        try{
          if(!slot.hasChildNodes()){
            action.setAttribute("aria-busy","true");
            status.textContent=kind==="photo"?"正在读取抓拍…":"正在读取录像…";
            const parts=kind==="photo"?frames:[{kind:"clip",sha256:event.clipSha256}];
            const blobs=[];
            for(const part of parts){
              const blob=await eventMedia(event.id,part.kind);
              if(await digest(blob)!==part.sha256)throw Error("文件指纹校验失败");
              blobs.push(blob);
            }
            if(!slot.isConnected)return;
            for(const [i,blob] of blobs.entries()){
              const part=parts[i],view=make(kind==="photo"?"img":"video"),url=URL.createObjectURL(blob);
              mediaUrls.add(url);view.src=url;
              if(kind==="clip"){view.controls=true;view.playsInline=true;view.setAttribute("aria-label",event.station+" 现场录像");}
              else{
                const caption=make("p","抓拍 "+(i+1)+" / "+frames.length+" · ");
                caption.append(clock(part.at));slot.append(caption);
                view.alt=event.station+" · "+caption.textContent;
              }
              const save=make("a",kind==="photo"?"下载抓拍 "+(i+1):"下载录像");save.href=url;
              save.download=event.id+(kind==="photo"?"-"+part.kind+".jpg":event.videoType==="video/mp4"?".mp4":".webm");
              slot.append(view,save);
            }
          }
          slot.hidden=false;action.setAttribute("aria-expanded","true");action.textContent=kind==="photo"?"收起抓拍":"收起录像";
          status.textContent=kind==="photo"?"抓拍已打开。":"录像已就绪，可使用播放器控件。";
        }catch(e){status.textContent=label+"失败。"+e.message+"。可再次选择重试。";}
        finally{action.removeAttribute("aria-busy");}
      };
    }
    const details=make("details",undefined,"proof-timeline");
    const archive=make("button","下载事件包（ZIP）","secondary"),download=make("a","再次下载事件包");
    archive.type="button";download.hidden=true;actions.append(archive,download);
    archive.onclick=async()=>{
      if(archive.disabled)return;
      archive.disabled=true;archive.setAttribute("aria-busy","true");
      if(download.hasAttribute("href")){URL.revokeObjectURL(download.href);mediaUrls.delete(download.href);download.removeAttribute("href");}
      download.hidden=true;
      status.textContent="正在核验抓拍和录像，整理 Excel…";
      const member=account();
      try{
        if(!member)throw Error("请重新登录工作组。");
        const {exportEventFiles,zipEventFiles}=await import("./event-archive.js");
        const api=await import("./workspace.js");
        const [{caseRecord},{review}]=await Promise.all([api.archiveInfo(event.id),api.eventReview(event.id)]);
        const bundle=await exportEventFiles(event,caseRecord,api.eventMedia,review),zip=await zipEventFiles(bundle);
        if(!card.isConnected||member!==account())return;
        const url=URL.createObjectURL(zip);mediaUrls.add(url);
        download.href=url;download.download=bundle.folder+".zip";download.hidden=false;download.click();
        status.textContent="事件包已准备好。若未开始下载，请选择「再次下载事件包」。";
      }catch(error){status.textContent="事件包生成失败。"+error.message;}
      finally{archive.disabled=false;archive.removeAttribute("aria-busy");}
    };
    details.append(make("summary","时间线与采集信息"));
    const dl=make("dl");
    function field(label,value){
      const dd=make("dd");dd.append(value);dl.append(make("dt",label),dd);
    }
    for(const [label,t] of [["首次命中",event.firstSeenAt],["采集抓拍",event.frameAt],["触发留证",event.triggeredAt],
      ["录像开始",event.clipStart],["录像结束",event.clipEnd],["工作组接收",event.receivedAt]]){
      if(t)field(label,clock(t));
    }
    field("设备",event.camera);field("登记账号",event.actor);
    field("模型",event.model);field("工作阈值",String(event.threshold));field("录像说明",event.clipNote);
    details.append(dl);
    const meta=make("a","下载完整时间线与文件指纹");
    const metaUrl=URL.createObjectURL(new Blob([JSON.stringify(event,null,2)],{type:"application/json"}));mediaUrls.add(metaUrl);
    meta.href=metaUrl;meta.download="camera-"+event.id+".json";details.append(meta);card.append(details);
    return {card,title};
  }
  button.onclick=async()=>{
    if(loading)return;
    loading=true;button.setAttribute("aria-busy","true");status.textContent="正在读取留证…";
    try{
      const {events,next}=await cameraEvents(record.id,before);if(!section.isConnected)return;
      const cards=events.map(eventCard);
      list.append(...cards.map(item=>item.card));
      before=next;
      const focusButton=document.activeElement===button;
      button.hidden=!next;button.textContent="查看更多留证";
      const count=list.children.length;
      zone.hidden=!count;
      status.textContent=count?"已显示 "+count+" 条留证。":"这条工单没有摄像头自动留证。";
      if(focusButton)(cards[0]?.title||status).focus();
    }catch(e){status.textContent="读取失败。"+e.message+"。请重试。";}
    finally{loading=false;button.removeAttribute("aria-busy");}
  };
  return section;
}
