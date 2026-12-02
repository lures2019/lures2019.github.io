import {detectImage} from "./infer.js";
import {armEvidence,captureEvidence,deviceFrameKey,stopEvidence,sendPending} from "./camera-evidence.js";
import {account} from "./workspace.js";

export function mountCamera({currentModel,choosePhoto,draw,labels}){
  const get=id=>document.getElementById(id);
  const video=get("cameraVideo"),preview=get("cameraOverlay"),state=get("cameraStatus");
  const camera=get("cameraDevice"),source=get("cameraSource"),facing=get("cameraFacing");
  const phone=/Android|iPhone|iPad/i.test(navigator.userAgent)||navigator.userAgentData?.mobile===true;
  camera.closest("label").hidden=phone;
  facing.closest("label").hidden=!phone;
  if(location.hostname!=="localhost"&&location.hostname!=="127.0.0.1")source.querySelector('[value="bridge"]').disabled=true;
  if(phone){
    source.closest("label").hidden=true;
    get("cameraHelp").textContent="停车后启动。首次使用请允许相机权限。可以切换前后镜头，离开此页会停止监测。";
  }
  const canvas=document.createElement("canvas");
  const context=canvas.getContext("2d");
  let stream,running=false,inFlight=false,epoch=0,timer,lastFrame,lastResult,sourceName,deviceText="";
  let evidence,lastFrameKey;
  const firstSeen=new Map(),quietFrames=new Map();
  function stop(message="摄像头已停止。"){
    epoch++;running=false;clearTimeout(timer);
    if(evidence){
      const draining=stopEvidence(evidence);
      const status=get("evidenceStatus"),last=status.textContent;
      status.textContent=draining?"已停止采集，正在保存已触发的证据。":"自动留证已停止。"+(last.startsWith("自动留证已开启")?"":last);
      evidence=null;
    }
    get("autoEvidence").disabled=false;get("evidenceStation").disabled=false;
    stream?.getTracks().forEach(track=>track.stop());stream=null;
    video.srcObject=null;preview.hidden=true;video.hidden=true;lastFrame=null;lastResult=null;deviceText="";
    get("cameraStart").disabled=inFlight;get("cameraStop").disabled=true;get("cameraReview").disabled=true;
    state.textContent=message;
  }
  async function devices(){
    if(phone||!navigator.mediaDevices?.enumerateDevices)return;
    const selected=camera.value;
    const devices=await navigator.mediaDevices.enumerateDevices();
    camera.replaceChildren(new Option("系统默认",""));
    for(const d of devices.filter(d=>d.kind==="videoinput"&&d.deviceId))camera.append(new Option(d.label||"摄像头 "+camera.options.length,d.deviceId));
    if([...camera.options].some(o=>o.value===selected))camera.value=selected;
  }
  devices().catch(()=>{});
  navigator.mediaDevices?.addEventListener?.("devicechange",()=>devices().catch(()=>{}));
  async function frame(){
    let picture=video;
    if(sourceName==="bridge"){
      const url=new URL("./api/camera-frame",location.href);
      const response=await fetch(url,{cache:"no-store",signal:AbortSignal.timeout(3500)});
      if(!response.ok||!response.headers.get("Content-Type")?.startsWith("image/jpeg"))throw Error("监控画面未就绪，请检查站点采集服务。");
      const key=response.headers.get("X-Camera-Frame-Id");
      if(evidence&&!key)throw Error("请更新监控室本地服务，以便区分连续采集的画面。");
      if(key&&key===lastFrameKey)return null;
      lastFrameKey=key;
      picture=await createImageBitmap(await response.blob());
    }else{
      const key=deviceFrameKey(video);
      if(key===lastFrameKey)return null;
      lastFrameKey=key;
    }
    try{
      const width=picture.videoWidth||picture.width,height=picture.videoHeight||picture.height;
      if(!width||!height)throw Error("摄像头没有输出画面。");
      const scale=Math.min(1,960/Math.max(width,height));
      canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
      context.drawImage(picture,0,0,canvas.width,canvas.height);
      return await createImageBitmap(canvas);
    }finally{if(picture!==video)picture.close();}
  }
  const counts=new Map();
  async function tick(guard){
    if(guard!==epoch||!running)return;
    inFlight=true;
    let image;
    try{
      image=await frame();
      const frameAt=new Date().toISOString();
      if(guard!==epoch)return;
      if(!image){state.textContent=deviceText+" · 等待摄像头更新画面";timer=setTimeout(()=>tick(guard),300);return;}
      const t=performance.now();
      const detector=currentModel(),detectorReady=Boolean(detector);
      const output=detectorReady?await detectImage(image):[];
      if(guard!==epoch)return;
      const detections=Array.isArray(output)?output:output.detections;
      const hits=new Set(detections.map(d=>d.classId));
      for(const [id] of counts)if(!hits.has(id)){counts.delete(id);firstSeen.delete(id);}
      for(const id of hits){if(!counts.has(id))firstSeen.set(id,frameAt);counts.set(id,(counts.get(id)||0)+1);}
      for(const [id,missing] of quietFrames){
        if(hits.has(id))quietFrames.set(id,0);
        else if(missing>=1)quietFrames.delete(id);else quietFrames.set(id,missing+1);
      }
      draw(preview,image,detections);
      video.hidden=true;
      let captured=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",.88));
      if(evidence){
        for(const quality of [.7,.48,.28]){if(captured&&captured.size<=384*1024)break;captured=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",quality));}
        if(!captured||captured.size>384*1024)throw Error("摄像头抓拍编码失败，已暂停自动留证。");
      }
      if(guard!==epoch)return;
      lastFrame=captured;
      for(const segment of evidence?.segments||[])segment.sample(canvas,lastFrameKey,frameAt,captured);
      const triggered=[...hits].filter(id=>counts.get(id)>=2&&!quietFrames.has(id));
      if(evidence&&evidence.actor!==account()?.name){stop("工作组身份已改变，监测已暂停。");return;}
      if(evidence&&triggered.length&&captured&&detector){
        for(const id of triggered)quietFrames.set(id,0);
        captureEvidence(evidence,{photo:captured,canvas,video,stream,model:detector,camera:deviceText,frameKey:lastFrameKey,
          firstSeenAt:triggered.map(id=>firstSeen.get(id)).sort()[0],frameAt,triggeredAt:new Date().toISOString(),
          classes:triggered,detections}).catch(e=>{if(guard===epoch)stop("证据暂存失败，已暂停监测。"+e.message);});
      }
      lastResult=[...counts].filter(([,n])=>n>=2).map(([id])=>labels[id]);
      get("cameraReview").disabled=!lastFrame;
      const duration=Math.round(performance.now()-t);
      state.textContent=deviceText+" · "+(detectorReady?
        (lastResult.length?"连续两帧检测到"+lastResult.join("、")+"，请人工核对":"正在监测")+" · 本帧推理与绘制 "+duration+" ms":
        "仅预览，检测模型尚未就绪");
      timer=setTimeout(()=>tick(guard),Math.max(180,750-duration));
    }catch(e){
      if(guard===epoch)stop(e.message);
    }finally{image?.close();inFlight=false;if(!running)get("cameraStart").disabled=false;}
  }
  get("cameraStart").onclick=async()=>{
    if(running)return;
    if(inFlight){state.textContent="正在释放上一帧，请稍候再启动。";return;}
    running=true;const guard=++epoch;
    sourceName=source.value;lastFrameKey=null;counts.clear();firstSeen.clear();quietFrames.clear();
    get("cameraStart").disabled=true;get("cameraStop").disabled=false;
    state.textContent="正在连接摄像头…";
    try{
      evidence=armEvidence(sourceName);
      if(evidence&&!currentModel())throw Error("请先等检测器加载完成，再启动自动留证。");
      get("autoEvidence").disabled=true;get("evidenceStation").disabled=true;
      if(evidence){
        get("evidenceStatus").textContent="自动留证已开启 · "+evidence.station+(evidence.canRecord?"":" · 此设备仅支持抓拍");
        sendPending();
      }
      if(sourceName==="device"){
        if(!navigator.mediaDevices?.getUserMedia)throw Error("请用 HTTPS 或 localhost 打开，并允许摄像头。");
        const lens=phone?{facingMode:{ideal:facing.value}}:camera.value?{deviceId:{exact:camera.value}}:{};
        const opened=await navigator.mediaDevices.getUserMedia({audio:false,video:{...lens,width:{ideal:960},height:{ideal:540}}});
        if(guard!==epoch){opened.getTracks().forEach(t=>t.stop());return;}
        stream=opened;video.srcObject=opened;video.hidden=false;await video.play();
        const track=opened.getVideoTracks()[0],settings=track.getSettings();
        deviceText=phone?({user:"前置镜头",environment:"后置镜头"}[settings.facingMode]||track.label||"手机摄像头"):track.label||"本机摄像头";
        if(!phone){await devices();if(settings.deviceId&&[...camera.options].some(o=>o.value===settings.deviceId))camera.value=settings.deviceId;}
        opened.getTracks().forEach(track=>track.onended=()=>{if(guard===epoch)stop("摄像头已断开，可重新连接。");});
      }else deviceText="监控室采集";
      if(guard===epoch)tick(guard);
    }catch(e){if(guard===epoch)stop(e.name==="NotAllowedError"?"浏览器未授权摄像头。允许后可重试。":e.message);}
  };
  get("cameraStop").onclick=()=>stop();
  function selectionChanged(){
    const active=running||inFlight;
    if(active)stop("已释放上一台摄像头。点击开始监测以使用新镜头。");
    camera.disabled=facing.disabled=source.value!=="device";
  }
  source.onchange=camera.onchange=facing.onchange=selectionChanged;
  get("cameraReview").onclick=async()=>{
    if(!lastFrame)return;
    const captured=lastFrame;stop("已暂停监测，可复核刚才的画面。");
    try{
      await choosePhoto(new File([captured],"camera-frame.jpg",{type:"image/jpeg"}));
      get("photo").scrollIntoView({block:"center"});
      get("infer").focus({preventScroll:true});
    }catch(e){state.textContent=e.message;}
  };
  document.addEventListener("visibilitychange",()=>{if(document.hidden&&running)stop("页面离开前台，监测已暂停。");});
  window.addEventListener("pagehide",()=>{if(running)stop();});
  return {stop:()=>{if(running)stop();},busy:()=>running||inFlight};
}
