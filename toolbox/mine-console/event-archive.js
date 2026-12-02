import {zipSync} from "./vendor/fflate-zip.js";
import {fieldLabels,names} from "./paths.js";
import {STATUS_LABELS,ACTION_LABELS} from "./store.js";
import {eventMedia} from "./workspace.js";

const encode=s=>new TextEncoder().encode(s);
const jsonBlob=data=>new Blob([JSON.stringify(data,null,2)+"\n"],{type:"application/json"});
const zipOptions={mtime:new Date(2000,0,1),level:0}; // Stable for the same event and case revision.
const workbookMime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const ns="http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packageRel="http://schemas.openxmlformats.org/package/2006/relationships";
const hashBytes=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),n=>n.toString(16).padStart(2,"0")).join("");
const frameNames={"photo":"触发抓拍","frame-middle":"过程抓拍","frame-end":"末段抓拍"};
const clipStates={complete:"完整",interrupted:"提前结束",missing:"未保存录像"};
const pathOpinions={unknown:"待补证",supported:"材料支持该核查方向",contradicted:"材料与该假设不符",unrelated:"与本案无关"};

function safePart(text,max){
  const part=Array.from(String(text??"").normalize("NFC").replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,"_")).slice(0,max).join("");
  return part.replace(/^\.+|[. ]+$/g,"").trim()||"机位";
}
function localStamp(utc,offset){
  if(!utc)return "";
  const value=new Date(Date.parse(utc)+offset*60000).toISOString();
  const zone=(offset<0?"-":"+")+String(Math.floor(Math.abs(offset)/60)).padStart(2,"0")+":"+String(Math.abs(offset)%60).padStart(2,"0");
  return value.slice(0,-1).replace("T"," ")+" "+zone;
}
function xml(value){
  return String(value??"").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g," ")
    .replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}
function cell(value,row,col,numericPercent){
  const ref=String.fromCharCode(65+col)+row;
  const style=row===1?1:numericPercent?2:0;
  if(typeof value==="number"&&Number.isFinite(value))return '<c r="'+ref+'" s="'+style+'"><v>'+value+'</v></c>';
  // Inline strings keep job IDs, account names and human comments literal in Excel.
  const text=xml(String(value??"").replace(/_x[0-9a-f]{4}_/gi,match=>"_x005F_"+match.slice(1)));
  return '<c r="'+ref+'" s="'+style+'" t="inlineStr"><is><t xml:space="preserve">'+text+'</t></is></c>';
}
function worksheet({widths,rows,percentage}){
  const cols=widths.map((width,i)=>'<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+width+'" customWidth="1"/>').join("");
  const data=rows.map((r,i)=>'<row r="'+(i+1)+'"'+(i===0?' ht="27" customHeight="1"':'')+'>'+
    r.map((v,j)=>cell(v,i+1,j,i>0&&j===percentage)).join("")+'</row>').join("");
  const end=String.fromCharCode(64+widths.length)+rows.length;
  return '<worksheet xmlns="'+ns+'"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'+
    '<cols>'+cols+'</cols><sheetData>'+data+'</sheetData><autoFilter ref="A1:'+end+'"/></worksheet>';
}
const styles='<styleSheet xmlns="'+ns+'"><fonts count="2"><font><sz val="11"/><name val="Microsoft YaHei"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Microsoft YaHei"/></font></fonts>'+
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF15554B"/><bgColor indexed="64"/></patternFill></fill></fills>'+
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'+
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'+
  '<cellXfs count="3"><xf xfId="0" numFmtId="0" fontId="0" fillId="0" borderId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>'+
  '<xf xfId="0" numFmtId="0" fontId="1" fillId="2" borderId="0" applyFont="1" applyFill="1"/><xf xfId="0" numFmtId="10" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/></cellXfs>'+
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
function workbook(sheets){
  const parts={},types=[],links=[],index=[];
  const put=(name,text)=>{parts[name]=encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+text);};
  const relationship=(id,kind,target)=>'<Relationship Id="rId'+id+'" Type="'+rel+'/'+kind+'" Target="'+target+'"/>';
  const override=(path,type)=>'<Override PartName="/'+path+'" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.'+type+'+xml"/>';
  sheets.forEach((sheet,i)=>{
    const id=i+1,path="worksheets/sheet"+id+".xml";
    put("xl/"+path,worksheet(sheet));types.push(override("xl/"+path,"worksheet"));
    index.push('<sheet name="'+xml(sheet.name)+'" sheetId="'+id+'" r:id="rId'+id+'"/>');
    links.push(relationship(id,"worksheet",path));
  });
  put("xl/styles.xml",styles);
  put("xl/workbook.xml",'<workbook xmlns="'+ns+'" xmlns:r="'+rel+'"><bookViews><workbookView/></bookViews><sheets>'+index.join("")+'</sheets></workbook>');
  put("_rels/.rels",'<Relationships xmlns="'+packageRel+'">'+relationship(1,"officeDocument","xl/workbook.xml")+'</Relationships>');
  put("xl/_rels/workbook.xml.rels",'<Relationships xmlns="'+packageRel+'">'+links.join("")+relationship(sheets.length+1,"styles","styles.xml")+'</Relationships>');
  put("[Content_Types].xml",'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'+override("xl/workbook.xml","sheet.main")+override("xl/styles.xml","styles")+types.join("")+'</Types>');
  return new Blob([zipSync(parts,{...zipOptions,level:6})],{type:workbookMime});
}
function getFrames(e){
  const main={kind:"photo",at:e.frameAt,sha256:e.photoSha256,bytes:e.photoBytes,width:e.width,height:e.height};
  const frames=e.frames??(e.schema==="mine-camera-evidence/2"?null:[main]);
  if(!Array.isArray(frames)||!frames.length||frames.length>3||frames[0].kind!=="photo"||
    new Set(frames.map(f=>f.kind)).size!==frames.length||frames.some((f,i)=>!Object.hasOwn(frameNames,f.kind)||
      !Number.isFinite(Date.parse(f.at))||!Number.isInteger(f.width)||f.width<1||!Number.isInteger(f.height)||f.height<1||
      (i>0&&Date.parse(f.at)<=Date.parse(frames[i-1].at)))||
    Object.keys(main).some(k=>frames[0][k]!==main[k]))throw Error("抓拍清单与事件不一致，请重新读取留证。");
  return frames;
}
async function verifiedMedia(read,id,kind,size,sha,mime){
  if(!Number.isSafeInteger(size)||size<=0||!/^[0-9a-f]{64}$/.test(sha||""))throw Error("附件缺少有效的大小或工作组指纹。");
  const blob=await read(id,kind);
  if(blob?.size!==size||blob.type.split(";")[0]!==mime)throw Error("附件大小或格式与工作组记录不符。");
  const bytes=new Uint8Array(await blob.arrayBuffer());
  const validHeader=mime==="image/jpeg"?bytes[0]===255&&bytes[1]===216&&bytes.at(-2)===255&&bytes.at(-1)===217:
    mime==="video/webm"?bytes[0]===26&&bytes[1]===69&&bytes[2]===223&&bytes[3]===163:
    mime==="video/mp4"&&bytes.length>=16&&String.fromCharCode(...bytes.subarray(4,8))==="ftyp";
  if(!validHeader||await hashBytes(bytes)!==sha)throw Error("附件格式或 SHA-256 校验失败，请重新获取。");
  return blob;
}
export async function exportEventFiles(event,caseRecord,readMedia=eventMedia,review=null){
  if(!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(event?.id||"")||!caseRecord||caseRecord.id!==event.caseId||
    !Array.isArray(event.classes)||!event.classes.length||event.classes.some(c=>!Number.isInteger(c)||!names[c])||
    !Number.isInteger(event.offsetMinutes)||Math.abs(event.offsetMinutes)>840||!Object.hasOwn(clipStates,event.clipState)||
    !Number.isSafeInteger(event.clipBytes)||event.clipBytes<0||Boolean(event.clipBytes)===(event.clipState==="missing"))throw Error("工单与事件或录像状态不一致，请重新读取留证。");
  const frames=getFrames(event),files=[],manifest=[];
  const local=utc=>localStamp(utc,event.offsetMinutes);
  const classLabels=event.classes.map(i=>names[i]).join("、");
  const stamp=local(event.frameAt).slice(0,23).replace(/[ :]/g,"-");
  const folder=safePart(event.station,28)+"_"+classLabels+"_"+stamp+"_"+event.id.slice(0,8);
  async function add(name,blob,kind,sha){
    files.push({name,blob});
    manifest.push({name,kind,bytes:blob.size,sha:sha||await hashBytes(await blob.arrayBuffer())});
  }
  for(const [i,frame] of frames.entries()){
    const blob=await verifiedMedia(readMedia,event.id,frame.kind,frame.bytes,frame.sha256,"image/jpeg");
    await add("抓拍"+String(i+1).padStart(2,"0")+"_"+frameNames[frame.kind]+".jpg",blob,frameNames[frame.kind],frame.sha256);
  }
  if(event.clipBytes){
    const mime=event.videoType;
    if(!["video/mp4","video/webm"].includes(mime))throw Error("这条录像缺少支持的原始容器格式。");
    const blob=await verifiedMedia(readMedia,event.id,"clip",event.clipBytes,event.clipSha256,mime);
    await add("现场录像."+(mime==="video/mp4"?"mp4":"webm"),blob,"原始录像",event.clipSha256);
  }
  await add("采集元数据.json",jsonBlob(event),"工作组事件记录");
  await add("处置快照.json",jsonBlob(caseRecord),"工单修订 "+caseRecord.revision);
  if(review?.revision>0){
    if(review.eventId!==event.id||review.caseId!==caseRecord.id)throw Error("事件核查记录不匹配，请重新导出。");
    await add("逐项核查.json",jsonBlob(review),"事件核查修订 "+review.revision);
  }
  const timeRows=[["首次命中",event.firstSeenAt],...frames.map(f=>[frameNames[f.kind],f.at]),["触发留证",event.triggeredAt],
    ["录像开始",event.clipStart],["录像结束",event.clipEnd],["工作组接收",event.receivedAt]];
  const sheets=[
    {name:"事件概况",widths:[24,82],rows:[["字段","记录值"],["事件编号",event.id],["关联工单",event.caseId],["车辆或机位",event.station],["摄像头",event.camera],
      ["来源",event.source==="bridge"?"监控桥接":"设备摄像头"],["监测会话",event.monitorSession],["登记账号",event.actor],
      ["触发类别",classLabels],["抓拍张数",frames.length],["录像状态",clipStates[event.clipState]],["录像说明",event.clipNote],
      ["录像时长（毫秒）",event.durationMs],["录像容器",event.videoType],["录像编码",event.codec],["模型",event.model],["工作阈值（0–1）",event.threshold],["模型 SHA-256",event.modelSha256],
      ["触发帧宽（像素）",event.width],["触发帧高（像素）",event.height],["采集设备时区",event.zone],["采集设备 UTC 偏移（分钟）",event.offsetMinutes],
      ["时间来源","画面时间来自采集端时钟，接收时间来自工作组服务。"],["识别范围","候选框坐标基于触发抓拍。人工处置见单独工作表。"]]},
    {name:"采集时间线",widths:[20,36,32,11,11],rows:[["时间点","采集地时间（带 UTC 偏移）","UTC 时间","宽（像素）","高（像素）"],
      ...timeRows.filter(([,t])=>t).map(([label,t])=>{const frame=frames.find(f=>frameNames[f.kind]===label);return [label,local(t),t,frame?.width,frame?.height];})]},
    {name:"模型候选框",widths:[10,16,12,14,12,12,12,12,16],percentage:3,rows:[["框号","候选类别","类别 ID","置信度","左 x","上 y","右 x","下 y","属于触发类别"],
      ...event.detections.map((d,i)=>[i+1,names[d.classId],d.classId,d.score,...d.box,event.classes.includes(d.classId)?"是":"否"])]},
    {name:"工单处置",widths:[14,20,26,36,32,22,18,58,36,15,22,18,18,38,48,26,58,58,68],rows:[
      ["快照修订号","当前工单状态","动作","采集地时间","UTC 时间","操作人","动作后状态","理由或说明","依据","确认框号","责任岗位","期限","动作前状态","现场情境","工单核查方向","核查判断","核查材料或待取证说明","下一步安排","完整工单操作记录（JSON）"],
      ...caseRecord.history.map(h=>{
        const path=h.pathReview;
        const direction=path?.direction||path?.nodes?.map(id=>fieldLabels[id]||id).join(" → ");
        return [caseRecord.revision,STATUS_LABELS[caseRecord.status],ACTION_LABELS[h.action]||"登记",local(h.at),h.at,h.actor,STATUS_LABELS[h.to]||"",
          h.note,h.evidence,(h.findingIndices||[]).map(i=>i+1).join("、"),h.owner,h.due,STATUS_LABELS[h.from]||"",
          path?.context,direction,pathOpinions[path?.disposition],path?.evidence,path?.advice,JSON.stringify(h)];
      })]},
    {name:"文件核对",widths:[35,25,16,72],rows:[["文件名","内容","字节数","SHA-256"],...manifest.map(m=>[m.name,m.kind,m.bytes,m.sha]),
      ["事件核查.xlsx","本工作簿的哈希见 SHA256SUMS.txt"]]}
  ];
  if(review?.revision>0){
    const states={confirmed:"已确认",excluded:"已排除",uncertain:"待补证",pending:"待复核",supported:"有材料支持"};
    sheets.splice(sheets.length-1,0,{name:"逐项核查历史",widths:[12,20,14,28,20,50,58,25,32],
      rows:[["事件修订","核查项目","类别","路径编号","结论","现场依据","下一步安排","操作人","UTC 时间"],
        ...review.history.map(h=>[h.revision,h.kind==="path"?"路径核实":"行为复核",names[h.classId],h.routeId,
          states[h.status],h.evidence,h.advice,h.actor,h.at])]});
  }
  await add("事件核查.xlsx",workbook(sheets),"核查工作簿");
  const checksums=manifest.map(m=>m.sha+"  "+m.name+"\n").join("");
  files.push({name:"SHA256SUMS.txt",blob:new Blob([checksums],{type:"text/plain;charset=utf-8"})});
  return {folder,files};
}
export async function zipEventFiles({folder,files}){
  const entries=Object.create(null);
  for(const {name,blob} of files)entries[folder+"/"+name]=new Uint8Array(await blob.arrayBuffer());
  return new Blob([zipSync(entries,zipOptions)],{type:"application/zip"});
}
