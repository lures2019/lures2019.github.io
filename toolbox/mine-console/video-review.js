import {detectorCatalog} from "./default-model.js";
import {VIDEO_POLICY,saveVideoRun,findFormalVideo,findTrialVideo,listVideoRuns,getVideoRun,getVideoThumbnail,reviewVideoEvent,setVideoRecordedAt} from "./video-ledger.js";

const $=id=>document.getElementById(id);
const stepMs=VIDEO_POLICY.intervalMs,pageSize=20;
const decisions={pending:"待复核",confirmed:"已确认",uncertain:"待补证",dismissed:"误检"};
const cancelError=()=>new DOMException("分析已取消。","AbortError");
function clock(ms){
  const seconds=Math.floor(ms/1000),parts=[Math.floor(seconds/60)%60,seconds%60].map(v=>String(v).padStart(2,"0"));
  if(seconds>=3600)parts.unshift(String(Math.floor(seconds/3600)));
  return parts.join(":");
}
function element(tag,text,className){const el=document.createElement(tag);el.textContent=text;if(className)el.className=className;return el;}
function localDateInput(date){
  const local=new Date(new Date(date).getTime()-new Date(date).getTimezoneOffset()*60000);
  return local.toISOString().slice(0,19);
}
function enteredTimestamp(field=$("videoRecordedAt")){
  if(!field.value){if(field.validity.badInput)throw Error("请补全录像起始时间。");return null;}
  const date=new Date(field.value),expected=field.value.length===16?field.value+":00":field.value;
  if(!Number.isFinite(+date)||localDateInput(date)!==expected)throw Error("请核对录像起始时间及本设备时区。");
  return date.toISOString();
}
function waitMedia(video,event,signal,trigger){
  return new Promise((resolve,reject)=>{
    function end(reason){
      clearTimeout(timer);video.removeEventListener(event,ok);video.removeEventListener("error",fail);signal.removeEventListener("abort",abort);
      reason?reject(reason):resolve();
    }
    const ok=()=>end(),abort=()=>end(cancelError()),fail=()=>end(Error("此设备无法解码这段录像，请尝试 H.264 编码的 MP4。"));
    const timer=setTimeout(()=>end(Error("读取画面超时，请重新选择本机可播放的录像。")),30000);
    video.addEventListener(event,ok);video.addEventListener("error",fail);signal.addEventListener("abort",abort);
    if(signal.aborted){abort();return;}
    try{trigger();}catch(error){end(error);}
  });
}
async function sampleFrame(video,time,canvas,signal){
  if(signal.aborted)throw cancelError();
  if(Math.abs(video.currentTime-time)>.00001)
    await waitMedia(video,"seeked",signal,()=>{video.currentTime=time;});
  const scale=Math.min(1,VIDEO_POLICY.maxFrameSide/Math.max(video.videoWidth,video.videoHeight));
  const width=Math.max(1,Math.round(video.videoWidth*scale)),height=Math.max(1,Math.round(video.videoHeight*scale));
  if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
  canvas.getContext("2d").drawImage(video,0,0,width,height);
  return createImageBitmap(canvas);
}
function fingerprint(file,signal,progress){
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL("./video-fingerprint.js",import.meta.url));
    function finish(error,value){worker.terminate();signal.removeEventListener("abort",abort);error?reject(error):resolve(value);}
    const abort=()=>finish(cancelError());
    if(signal.aborted){abort();return;}
    worker.onmessage=({data})=>{if(data.sha)finish(null,data.sha);else if(data.error)finish(Error(data.error));else progress(data.done/file.size);};
    worker.onerror=()=>finish(Error("读取录像指纹失败，请重新选择原文件。"));
    signal.addEventListener("abort",abort);worker.postMessage(file);
  });
}
function thumbnail(frame,box){
  const scale=Math.min(1,960/frame.width,720/frame.height),canvas=document.createElement("canvas");
  canvas.width=Math.max(1,Math.round(frame.width*scale));canvas.height=Math.max(1,Math.round(frame.height*scale));
  const ctx=canvas.getContext("2d");ctx.drawImage(frame,0,0,canvas.width,canvas.height);
  ctx.strokeStyle="#ffbc58";ctx.lineWidth=2;
  ctx.strokeRect(box[0]*scale,box[1]*scale,(box[2]-box[0])*scale,(box[3]-box[1])*scale);
  return new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",.78));
}

// Count one continuing cue per class. A single missed sample can bridge an established event.
export function videoSegments(){
  const tracks=new Map(),events=[];
  return {events,async sample(ms,rows,frame){
    const best=new Map();
    for(const row of rows)if(!best.has(row.classId)||best.get(row.classId).score<row.score)best.set(row.classId,row);
    for(const [id,track] of tracks)if(!best.has(id)){
      track.misses++;
      if(!track.event||track.misses>=VIDEO_POLICY.consecutiveMisses)tracks.delete(id);
    }
    for(const [classId,row] of best){
      let track=tracks.get(classId);
      if(!track){tracks.set(classId,{start:ms,peak:row.score,misses:0,event:null});continue;}
      track.misses=0;track.peak=Math.max(row.score,track.peak);
      if(!track.event){
        track.event={classId,startMs:track.start,endMs:ms,peakScore:track.peak};
        const photo=await thumbnail(frame,row.box);
        if(photo)Object.assign(track.event,{thumbnail:photo,thumbnailMs:ms,thumbnailScore:row.score});
        events.push(track.event);
      }else{track.event.endMs=ms;track.event.peakScore=track.peak;}
    }
  }};
}

export function mountVideoReview({currentModel,unavailable,lock,actor,labels}){
  const player=$("videoPlayer"),history=$("videoHistory"),threshold=$("videoThreshold"),mode=$("videoMode");
  const status=text=>{$("videoStatus").textContent=text;};
  let source=null,job=null,controlKey="",shown=null,page=0,paint=0,historyToken=0,thumbUrls=[],playing=null,lastReview=null;
  const panel=$("videoPanel"),dialog=$("videoPhotoDialog");
  function markPlaying(value){
    playing=value;
    for(const button of $("videoEvents").querySelectorAll("[data-event-id]")){
      const selected=button.dataset.eventId===value?.id;
      button.setAttribute("aria-pressed",String(selected));button.querySelector("span").textContent=selected?"正在回看":"回看";
      button.closest(".replay-event").classList.toggle("is-playing",selected);
    }
  }
  player.addEventListener("pause",()=>markPlaying(null));
  player.addEventListener("timeupdate",()=>{
    if(!playing)return;
    if(player.currentTime*1000>playing.endMs+stepMs||player.currentTime*1000<playing.startMs-250)markPlaying(null);
  });
  $("videoPhotoClose").onclick=()=>dialog.close();
  dialog.addEventListener("close",()=>{$("videoPhotoLarge").removeAttribute("src");});
  function releaseThumbs(){for(const url of thumbUrls)URL.revokeObjectURL(url);thumbUrls=[];}
  function update(){
    const model=currentModel(),spec=detectorCatalog.find(m=>m.sha256===model?.sha256);
    const trial=mode.value==="trial",key=(spec?.sha256||"")+mode.value;
    // These exported graphs have no confidence mask at the frozen operating point.
    const freelyLower=spec&&["rfdetr-l","rfdetr-a","rfdetr_s","dfine_s"].includes(spec.id);
    const min=freelyLower ? .01 : (model?.threshold??.01);
    if(key!==controlKey){controlKey=key;threshold.min=String(min);threshold.value=String(model?.threshold??"");}
    $("videoThresholdLabel").hidden=!trial;
    $("videoModelNote").textContent=spec?spec.label+" · 默认置信度 "+model.threshold.toFixed(2):"等待上方识别模型就绪";
    $("videoRule").hidden=!trial;$("videoRule").textContent=trial?"可调范围 "+Number(min).toFixed(2)+"–1.00。试验另存，不计入正式次数。":"";
    const iou=spec?.id.startsWith("yolo")?"同类框去重 IoU 为 0.70，已随模型导出。":spec&&["retinanet","fasterrcnn"].includes(spec.id)?"重叠框由模型内部检测头处理。":"此检测器不额外执行重叠框去重。";
    $("videoIou").textContent=(spec?iou+" ":"")+"拍摄时间未知的事件单列，之后可补录。";
    for(const el of [$("videoFile"),mode,threshold,$("videoRecordedAt"),history])el.disabled=Boolean(job);
    $("videoStart").disabled=!source?.ready||!model||Boolean(job);
    $("videoCancel").hidden=!job;$("videoCancel").disabled=Boolean(job?.signal.aborted);
  }
  async function chooseFile(){
    if(job)return;
    const file=$("videoFile").files[0];
    if(source?.url){player.pause();player.removeAttribute("src");player.load();URL.revokeObjectURL(source.url);}
    source=null;player.hidden=true;panel.dataset.source="empty";markPlaying(null);status("");update();
    if(!file)return;
    if(!file.size){$("videoSourceState").textContent="录像文件为空，请重新选择。";return;}
    const selected={file,url:URL.createObjectURL(file),ready:false,sha:null};source=selected;
    $("videoSourceState").textContent="正在读取录像…";
    player.onloadedmetadata=()=>{
      if(source!==selected)return;
      const ms=Math.round(player.duration*1000);
      if(!Number.isSafeInteger(ms)||ms<1||!player.videoWidth){
        $("videoSourceState").textContent="无法读取有效视频时长。请另存为带时长信息的 MP4。";return;
      }
      Object.assign(selected,{durationMs:ms,ready:true});player.hidden=false;panel.dataset.source="ready";
      $("videoSourceState").textContent=file.name+" · "+clock(ms)+" · "+player.videoWidth+" × "+player.videoHeight;update();
    };
    player.onerror=()=>{if(source!==selected)return;selected.ready=false;player.hidden=true;panel.dataset.source="empty";$("videoSourceState").textContent="无法播放此录像，请选择此设备支持的 MP4 或 WebM。";update();};
    $("videoRecordedAt").value="";player.src=selected.url;player.load();
  }
  async function loadHistory(preferId){
    const token=++historyToken,runs=await listVideoRuns();
    if(token!==historyToken)return;
    history.replaceChildren(...runs.map(r=>{
      const label=detectorCatalog.find(m=>m.sha256===r.modelSha256)?.label||r.modelName;
      return new Option([r.mode==="trial"?"试验":"正式",r.fileName,label,r.threshold.toFixed(2)].join(" · "),r.id);
    }));
    if(!runs.length){history.add(new Option("尚无记录",""));shown=null;await render();return;}
    history.value=runs.some(r=>r.id===preferId)?preferId:runs[0].id;
    if(shown?.id!==history.value){markPlaying(null);lastReview=null;}
    shown=runs.find(r=>r.id===history.value);page=0;await render();
  }
  async function render(){
    const token=++paint,run=shown,list=$("videoEvents");releaseThumbs();list.replaceChildren();
    const editor=$("videoTimeEditor");
    editor.hidden=!run||run.mode!=="formal";$("videoExport").hidden=!run;
    if(run){
      if(editor.dataset.run!==run.id)editor.open=false;
      editor.dataset.run=run.id;$("videoCorrectedAt").value=run.recordedAt?localDateInput(run.recordedAt):"";
      $("videoCorrectionTarget").textContent=run.fileName+" · 起始时间";
    }
    $("videoPages").hidden=!run||run.events.length<=pageSize;
    const counts=$("videoCounts");counts.replaceChildren();$("videoRecordTools").hidden=!run;
    if(!run){counts.textContent="分析完成后，这里会按出现时间列出疑似事件。";return;}
    if(run.mode==="formal"){
      const pending=run.events.filter(e=>e.status==="pending").length,confirmed=run.events.filter(e=>e.status==="confirmed").length;
      counts.append(element("strong","待复核 "+pending+" 段","replay-pending"),element("strong","已确认 "+confirmed+" 段","replay-confirmed"),element("span","共 "+run.events.length+" 段"));
    }else counts.textContent="试验结果 · "+run.events.length+" 段候选";
    const modelLabel=detectorCatalog.find(m=>m.sha256===run.modelSha256)?.label||run.modelName;
    $("videoRunInfo").textContent=[run.fileName,modelLabel,"置信度 "+run.threshold,run.mode==="trial"?"试验对比":"正式复核",run.recordedAt?"拍摄于 "+new Date(run.recordedAt).toLocaleString():"拍摄时间未知",run.events.length+" 段候选"].join(" · ");
    if(!run.events.length){list.append(element("p","本次采样未发现连续两次出现的同类线索。","muted"));return;}
    const pages=Math.ceil(run.events.length/pageSize);page=Math.min(page,pages-1);
    $("videoPage").textContent=(page+1)+" / "+pages;$("videoPrev").disabled=page===0;$("videoNext").disabled=page+1>=pages;
    for(const ev of run.events.slice(page*pageSize,(page+1)*pageSize)){
      const card=element("div","","replay-event"),head=element("div","","replay-event-main");
      head.append(element("strong",labels[ev.classId]),element("span","最高置信度 "+(ev.peakScore*100).toFixed(1)+"%","muted"));
      const jump=element("button",clock(ev.startMs)+" – "+clock(ev.endMs)+"　","secondary");jump.dataset.seekMs=ev.startMs;jump.dataset.eventId=ev.id;
      jump.setAttribute("aria-pressed",String(playing?.id===ev.id));jump.append(element("span",playing?.id===ev.id?"正在回看":"回看"));
      if(playing?.id===ev.id)card.classList.add("is-playing");
      jump.onclick=()=>handle(async()=>{
        const selected=source;if(!selected?.ready)throw Error("请选择这条记录对应的原录像后回看。");
        if(!selected.sha)selected.sha=await fingerprint(selected.file,new AbortController().signal,()=>{});
        if(source!==selected||selected.sha!==run.fileSha256)throw Error("当前文件与记录不符，请重新选择对应原录像。");
        player.currentTime=ev.startMs/1000;player.scrollIntoView({block:"center"});player.focus();await player.play();markPlaying(ev);
      });head.append(jump);
      if(run.mode==="formal"){
        const select=document.createElement("select");select.setAttribute("aria-label",labels[ev.classId]+"复核结论");select.dataset.review=ev.id;
        for(const [value,label] of Object.entries(decisions))select.add(new Option(label,value,false,value===ev.status));
        select.dataset.disposition=ev.status;
        const saved=element("small",lastReview?.run===run.id&&lastReview?.event===ev.id?lastReview.message:"","replay-feedback");
        saved.setAttribute("role","status");
        select.onchange=()=>handle(async()=>{
          const decision=select.value;select.disabled=true;
          saved.textContent="正在保存…";
          try{const revised=await reviewVideoEvent(run.id,ev.id,decision,ev.revision,actor());if(shown?.id===run.id){lastReview={run:run.id,event:ev.id,message:"已保存 · "+decisions[decision]};shown=revised;await render();$("videoEvents").querySelector('[data-review="'+ev.id+'"]')?.focus({preventScroll:true});}status("复核结论已保存。");}
          catch(error){if(shown?.id===run.id){lastReview={run:run.id,event:ev.id,message:error.message};shown=await getVideoRun(run.id);await render();}throw error;}
        });const review=element("div","","replay-decision");review.append(select,saved);head.append(review);
      }
      card.append(head);list.append(card);
      if(ev.hasThumbnail){
        const blob=await getVideoThumbnail(run.id,ev.id);if(token!==paint)return;
        if(blob){
          const figure=document.createElement("figure"),img=document.createElement("img"),url=URL.createObjectURL(blob);thumbUrls.push(url);
          const cue=labels[ev.classId],stamp=Number.isFinite(ev.thumbnailMs)?"抓拍 "+clock(ev.thumbnailMs):"事件抓拍";
          img.src=url;img.alt=cue+"候选框抓拍";const enlarge=element("button","","replay-zoom");enlarge.type="button";enlarge.setAttribute("aria-label","放大"+cue+"抓拍");
          enlarge.append(img);enlarge.onclick=()=>{
            $("videoPhotoLarge").src=url;$("videoPhotoTitle").textContent=cue+" · "+stamp;
            $("videoPhotoCaption").textContent=run.fileName+(Number.isFinite(ev.thumbnailScore)?" · 本帧置信度 "+(ev.thumbnailScore*100).toFixed(1)+"%":"");dialog.showModal();
          };
          figure.append(enlarge,element("figcaption",stamp+" · 放大"));
          card.prepend(figure);
        }
      }
    }
  }
  const handle=fn=>Promise.resolve().then(fn).catch(error=>status(error.message||String(error)));
  async function start(){
    const model=currentModel(),selected=source;if(job||!selected?.ready||!model)return;
    if(unavailable())throw Error("请先结束当前检测，再开始录像分析。");
    const trial=mode.value==="trial",cutoff=trial?threshold.valueAsNumber:model.threshold;
    if(trial&&(!threshold.checkValidity()||!Number.isFinite(cutoff)))throw Error("请输入允许范围内的置信度阈值。");
    const recordedAt=enteredTimestamp(),controller=new AbortController(),signal=controller.signal;
    const decoder=document.createElement("video");decoder.muted=true;decoder.playsInline=true;decoder.preload="auto";
    const progress=$("videoProgress"),canvas=document.createElement("canvas");
    let detector;job=controller;lock(true);update();player.pause();progress.hidden=false;progress.value=0;
    try{
      status("正在核对原录像指纹…");
      if(!selected.sha)selected.sha=await fingerprint(selected.file,signal,n=>progress.value=Math.round(5*n));
      if(signal.aborted)throw cancelError();
      const previous=trial?await findTrialVideo(selected.sha,model.sha256,cutoff):await findFormalVideo(selected.sha);
      if(previous){await loadHistory(previous.id);status(trial?"此录像已有相同模型和阈值的试验记录。":"此录像已有正式记录，已打开原有复核结果。");return;}
      status("正在准备模型与录像画面…");
      await waitMedia(decoder,"loadeddata",signal,()=>{decoder.src=selected.url;decoder.load();});
      const {recordingDetector}=await import("./camera.js");detector=await recordingDetector(model,cutoff);
      const segments=videoSegments(),count=Math.ceil(selected.durationMs/stepMs);
      for(let index=0;index<count;index++){
        const ms=index*stepMs,frame=await sampleFrame(decoder,ms/1000,canvas,signal);
        try{
          const rows=await detector.detect(frame);if(signal.aborted)throw cancelError();
          await segments.sample(ms,rows,frame);
        }finally{frame.close();}
        progress.value=5+Math.round(94*(index+1)/count);status("已分析 "+clock(ms)+" / "+clock(selected.durationMs)+" · "+segments.events.length+" 段候选");
      }
      if(signal.aborted)throw cancelError();
      const {run,created}=await saveVideoRun({fileSha256:selected.sha,fileName:selected.file.name,durationMs:selected.durationMs,
        recordedAt,mode:trial?"trial":"formal",modelSha256:model.sha256,modelName:model.name,threshold:cutoff,events:segments.events});
      progress.value=100;await loadHistory(run.id);
      status(created?(trial?"试验完成，结果已单独保存。":"分析完成，可逐段回看并复核。"):"已打开相同录像及配方的已有记录。");
    }catch(error){status(signal.aborted?"本次分析已取消，此次未完成的结果未登记。":error.message);}
    finally{decoder.removeAttribute("src");decoder.load();await detector?.close();job=null;lock(false);update();progress.hidden=true;}
  }
  $("videoFile").onchange=()=>handle(chooseFile);mode.onchange=update;
  $("videoStart").onclick=()=>handle(start);$("videoCancel").onclick=()=>{job?.abort();update();status("正在结束当前采样…");};
  history.onchange=()=>handle(()=>loadHistory(history.value));$("videoPrev").onclick=()=>handle(()=>{page--;return render();});$("videoNext").onclick=()=>handle(()=>{page++;return render();});
  $("videoSetTime").onclick=()=>handle(async()=>{
    const run=shown;if(!run||job)return;
    const date=enteredTimestamp($("videoCorrectedAt"));
    try{
      const revised=await setVideoRecordedAt(run.id,date,run.revision);if(shown?.id===run.id){shown=revised;await render();}
    }catch(error){if(shown?.id===run.id){shown=await getVideoRun(run.id);await render();}throw error;}
    status("该记录的拍摄时间已更新。");
  });
  $("videoExport").onclick=()=>handle(()=>{
    if(!shown)return;
    const url=URL.createObjectURL(new Blob([JSON.stringify({schema:"mine-video-review-export/1",sampleIntervalMs:stepMs,run:shown},null,2)],{type:"application/json"}));
    const link=document.createElement("a");link.href=url;link.download=["录像分析",shown.mode,shown.fileSha256.slice(0,12),shown.modelSha256.slice(0,8),shown.threshold].join("-")+".json";link.click();setTimeout(()=>URL.revokeObjectURL(url),60000);
  });
  window.addEventListener("pagehide",()=>{job?.abort();player.pause();});
  document.addEventListener("visibilitychange",()=>{if(document.hidden&&job)job.abort();});
  update();handle(()=>loadHistory());
  return {update,busy:()=>Boolean(job)};
}
