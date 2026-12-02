import {initialRecord} from "./web/store.js";
import {detectorCatalog} from "./web/default-model.js";
import {cleanCanvasJpeg} from "./publication-relay.mjs";
import {json,fail,payload,sha} from "./workspace-http.mjs";
import {occurrenceIndex} from "./management-worker.mjs";

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const chunkSize=96*1024;
const maxClip=4*1024*1024;
const maxPhoto=384*1024;
const maxArchive=512*1024*1024;
const date=value=>typeof value==="string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString()===value;
const label=(value,max)=>typeof value==="string"&&value.trim()&&value.length<=max;
const mediaKey=(id,kind,n)=>"camBlob:"+id+":"+kind+":"+n;
const receipt=(id,caseId,duplicate,frames)=>json({id,caseId,duplicate,frameHashes:frames.map(f=>f.sha256)},duplicate?200:201);
async function writeMedia(tx,id,media){
  for(const [kind,content] of media)if(content){
    for(let i=0;i<content.length;i+=chunkSize)await tx.put(mediaKey(id,kind,i/chunkSize),content.slice(i,i+chunkSize));
  }
}

function jpegSize(bytes){
  let i=2;
  while(i+8<bytes.length){
    const tag=bytes[i+1],len=bytes[i+2]*256+bytes[i+3];
    if(tag===192||tag===194)return [bytes[i+7]*256+bytes[i+8],bytes[i+5]*256+bytes[i+6]];
    if(len<2)return [];
    i+=2+len;
  }
  return [];
}
function validate(m){
  const model=detectorCatalog.find(d=>d.sha256===m.modelSha256);
  if(!model||m.threshold!==model.threshold||!uuid.test(m.id)||!uuid.test(m.monitorSession)||
    !label(m.station,80)||!label(m.camera,160)||!label(m.zone,100)||!["device","bridge"].includes(m.source)||
    ![m.firstSeenAt,m.frameAt,m.triggeredAt].every(date)||m.firstSeenAt>m.frameAt||m.frameAt>m.triggeredAt||
    !Number.isInteger(m.offsetMinutes)||Math.abs(m.offsetMinutes)>840||
    !Array.isArray(m.classes)||!m.classes.length||new Set(m.classes).size!==m.classes.length||
    !m.classes.every(id=>Number.isInteger(id)&&id>=0&&id<5&&m.detections?.some(d=>d.classId===id&&d.score>=m.threshold)))
    throw Error("采集时间、机位、触发类别或模型信息不完整。");
  if(!["complete","interrupted","missing"].includes(m.clipState)||!label(m.clipNote,240))throw Error("缺少录像状态说明。");
  if(m.clipStart!==null&&!date(m.clipStart)||m.clipEnd!==null&&!date(m.clipEnd)||
    m.clipStart&&m.clipStart<m.triggeredAt||m.clipEnd&&(!m.clipStart||m.clipEnd<m.clipStart))throw Error("录像时间顺序无效。");
  if(!Number.isFinite(m.durationMs)||m.durationMs<0||m.durationMs>86400000)throw Error("录像时长无效。");
  if(![m.clipWidth,m.clipHeight].every(n=>n==null||Number.isInteger(n)&&n>0&&n<=16384)||
    m.codec!=null&&!label(m.codec,120))throw Error("录像参数无效。");
  return model;
}
function triggerFrame(info){
  return {kind:"photo",at:info.frameAt,sha256:info.photoSha256,bytes:info.photoBytes,width:info.width,height:info.height};
}
function displayEvent(info){
  return info.frames?info:{...info,frames:[triggerFrame(info)]};
}
async function readFrames(form,m,img){
  const first=triggerFrame({...m,photoBytes:img.length}),files=[],frames=[first];
  const allowed=["photo","frame-middle","frame-end"];
  if(m.frames===undefined){
    if(allowed.slice(1).some(kind=>form.has(kind)))throw Error("附加抓拍缺少采集清单。");
    return {files,frames};
  }
  if(!Array.isArray(m.frames)||m.frames.length<1||m.frames.length>3)throw Error("抓拍清单无效。");
  const supplied=m.frames[0];
  if(!supplied||Object.entries(first).some(([k,v])=>supplied[k]!==v))throw Error("触发帧与原始抓拍不一致。");
  for(const frame of m.frames.slice(1)){
    const previous=frames.at(-1);
    if(!frame||allowed.indexOf(frame.kind)<=allowed.indexOf(previous.kind)||!date(frame.at)||frame.at<=previous.at||
      frame.at<m.triggeredAt||frames.some(f=>f.sha256===frame.sha256))throw Error("附加抓拍的时序、类别或指纹无效。");
    const parts=form.getAll(frame.kind),file=parts[0];
    if(parts.length!==1||!file?.size||file.type!=="image/jpeg"||file.size>maxPhoto||file.size!==frame.bytes)throw Error("附加抓拍文件缺失或大小无效。");
    const bytes=new Uint8Array(await file.arrayBuffer());
    if(!cleanCanvasJpeg(bytes,960)||jpegSize(bytes).join("/")!==[frame.width,frame.height].join("/")||await sha(bytes)!==frame.sha256)
      throw Error("附加抓拍文件的尺寸或指纹不匹配。");
    frames.push({kind:frame.kind,at:frame.at,sha256:frame.sha256,bytes:file.size,width:frame.width,height:frame.height});
    files.push([frame.kind,bytes]);
  }
  if(allowed.slice(1).some(kind=>form.has(kind)&&!frames.some(f=>f.kind===kind)))throw Error("附加抓拍未列入采集清单。");
  return {files,frames};
}
export async function saveEvidence(db,request,actor){
  const receivedAt=new Date().toISOString();
  const ct=request.headers.get("Content-Type")||"";
  if(!ct.startsWith("multipart/form-data;"))return fail("证据包格式不正确。");
  const bytes=await payload(request,maxClip+3*maxPhoto+80*1024);
  const form=await new Response(bytes,{headers:{"Content-Type":ct}}).formData();
  const raw=form.get("metadata"),photo=form.get("photo"),clip=form.get("clip");
  if(typeof raw!=="string"||raw.length>64000||!photo?.size||photo.size>384*1024||clip&&(!clip.size||clip.size>maxClip))return fail("证据包超出大小限制或缺少抓拍。");
  const m=JSON.parse(raw),model=validate(m);
  const img=new Uint8Array(await photo.arrayBuffer()),video=clip?new Uint8Array(await clip.arrayBuffer()):null;
  if(!cleanCanvasJpeg(img,960)||jpegSize(img).join("/")!==[m.width,m.height].join("/"))return fail("抓拍文件与画面尺寸不匹配。");
  const videoType=clip?.type.split(";")[0]||null;
  const webm=videoType==="video/webm"&&video?.[0]===26&&video[1]===69&&video[2]===223&&video[3]===163;
  const mp4=videoType==="video/mp4"&&video?.length>=16&&String.fromCharCode(...video.slice(4,8))==="ftyp";
  if(video?(!(webm||mp4)||!m.clipStart||!m.clipEnd||m.clipState==="missing"):m.clipState!=="missing")return fail("录像与状态不匹配。");
  const imageHash=await sha(img),videoHash=video?await sha(video):null;
  if(imageHash!==m.photoSha256||videoHash!==m.clipSha256)return fail("抓拍或录像的文件指纹不一致。");
  const {files,frames}=await readFrames(form,m,img);
  const identity=await sha(new TextEncoder().encode(actor+"\n"+raw));
  const proposed=initialRecord({mode:"field",imageHash,model:model.name+" @"+model.sha256,detections:m.detections,width:m.width,height:m.height},crypto.randomUUID(),receivedAt,receivedAt,actor);
  return db.transaction(async tx=>{
    const existing=await tx.get("cam:"+m.id);
    if(existing){
      if(existing.identity!==identity)return fail("同一事件编号已对应另一份证据。",409);
      // If an older Worker acknowledged a newer payload during a rollout, restore
      // its omitted frames from the queued original without duplicating the case.
      if(m.frames&&!existing.info.frames){
        const used=await tx.get("camBytes")||0,extra=files.reduce((n,[,blob])=>n+blob.length,0);
        if(used+extra>maxArchive)return fail("工作组证据空间已满，请联系管理员归档或扩容。",507);
        await writeMedia(tx,m.id,files);
        await tx.put({["cam:"+m.id]:{...existing,info:{...existing.info,frames,schema:"mine-camera-evidence/2"}},camBytes:used+extra});
      }
      return receipt(m.id,existing.caseId,true,frames);
    }
    const used=await tx.get("camBytes")||0,added=frames.reduce((n,f)=>n+f.bytes,0)+(video?.length||0)+raw.length*4+1024;
    if(used+added>maxArchive)return fail("工作组证据空间已满，请联系管理员归档或扩容。",507);
    const linked=await tx.get("photo:"+imageHash);
    const caseId=linked||proposed.id;
    if(!linked){
      const count=await tx.get("caseCount")||0;
      if(count>=2000)return fail("工作组工单已满，请联系管理员归档。",409);
      await tx.put({["case:"+caseId]:proposed,["photo:"+imageHash]:caseId,caseCount:count+1});
    }
    const info={id:m.id,caseId,actor,receivedAt,station:m.station,camera:m.camera,source:m.source,monitorSession:m.monitorSession,
      firstSeenAt:m.firstSeenAt,frameAt:m.frameAt,triggeredAt:m.triggeredAt,zone:m.zone,offsetMinutes:m.offsetMinutes,classes:m.classes,
      schema:m.frames?"mine-camera-evidence/2":"mine-camera-evidence/1",frames,triggerRule:"same-class-in-two-consecutive-samples",
      timeBasis:"Client UTC for capture and recording; server UTC for receipt. Capture time is not an NVR timecode.",
      classOrder:["cigarette","device_low","device_head","earphone","yawn"],boxFormat:"xyxy pixels on snapshot",
      width:m.width,height:m.height,detections:proposed.detections,model:model.name,modelSha256:model.sha256,threshold:model.threshold,
      clipStart:m.clipStart,clipEnd:m.clipEnd,durationMs:m.durationMs,clipState:m.clipState,clipNote:m.clipNote,videoType,
      clipWidth:m.clipWidth??null,clipHeight:m.clipHeight??null,codec:m.codec??null,audioRequested:false,
      photoSha256:imageHash,clipSha256:videoHash,photoBytes:img.length,clipBytes:video?.length||0};
    await writeMedia(tx,m.id,[["photo",img],["clip",video],...files]);
    await tx.put({...occurrenceIndex(info),["cam:"+m.id]:{caseId,identity,info},["camIndex:"+caseId+":"+receivedAt+":"+m.id]:m.id,
      ["camRecent:"+receivedAt+":"+m.id]:m.id,camBytes:used+added});
    return receipt(m.id,caseId,false,frames);
  });
}
export async function cameraEvidence(db,path,url){
  const attached=/^\/api\/cases\/([0-9a-f-]{36})\/evidence$/.exec(path);
  if(attached||path==="/api/camera-events"){
    const prefix=attached?"camIndex:"+attached[1]+":":"camRecent:",before=url.searchParams.get("before");
    if(before&&(!before.startsWith(prefix)||before.length>150))return fail("分页位置无效。");
    const list=await db.list({prefix,reverse:true,limit:11,...(before?{end:before}:{})});
    const entries=[...list].slice(0,10);
    const events=await Promise.all(entries.map(async ([,id])=>displayEvent((await db.get("cam:"+id)).info)));
    return json({events,next:list.size>10?entries.at(-1)[0]:null});
  }
  const archive=/^\/api\/camera-events\/([0-9a-f-]{36})\/archive$/.exec(path);
  if(archive){
    const item=await db.get("cam:"+archive[1]);
    if(!item)return fail("该事件不存在。",404);
    return json({event:displayEvent(item.info),caseRecord:await db.get("case:"+item.caseId)});
  }
  const media=/^\/api\/camera-events\/([0-9a-f-]{36})\/(photo|clip|frame-middle|frame-end)$/.exec(path);
  if(!media)return null;
  const item=await db.get("cam:"+media[1]),kind=media[2];
  const size=kind.startsWith("frame-")?item?.info.frames?.find(f=>f.kind===kind)?.bytes:item?.info[kind+"Bytes"];
  if(!size)return fail("该记录没有此附件。",404);
  const pieces=[];
  for(let i=0;i*chunkSize<size;i++){
    const part=await db.get(mediaKey(media[1],kind,i));
    if(!part)throw Error("证据附件缺少分片。");
    pieces.push(part);
  }
  return new Response(new Blob(pieces),{headers:{"Content-Type":kind==="clip"?item.info.videoType:"image/jpeg",
    "Content-Length":String(size),"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
}
