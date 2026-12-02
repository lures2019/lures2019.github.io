import {body,fail,json} from "./workspace-http.mjs";
import {fieldRoutes} from "./web/field-routes-data.js";
import {fieldProfile} from "./web/paths.js";
import {managementReport,periodWindow} from "./web/management-metrics.js";

const sequences=new Map([...fieldRoutes.map(([id,nodes])=>[id,nodes]),...fieldProfile.chains.map(chain=>[chain.id,chain.path])]);
const classStates=new Set(["confirmed","excluded","uncertain","pending"]);
const pathStates=new Set(["supported","excluded","uncertain"]);
const briefKey=e=>"occurrence:"+e.frameAt+":"+e.id;
const revKey=id=>"eventReviewRevision:"+id;
const logPrefix=id=>"eventReviewLog:"+id+":";
const frozenTime=t=>typeof t==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(t)&&Number.isFinite(Date.parse(t))&&new Date(t).toISOString()===t;
const stampKey=n=>String(n).padStart(12,"0");
function brief(e){
  const {id,caseId,station,frameAt,firstSeenAt,triggeredAt,receivedAt,classes,clipState}=e;
  return {id,caseId,station,frameAt,firstSeenAt,triggeredAt,receivedAt,classes,clipState};
}
// Written in the same storage transaction as the original event. No pixels, boxes or media in this index.
export const occurrenceIndex=e=>({[briefKey(e)]:brief(e)});
async function *batches(storage,prefix,range={}){
  let after;
  for(;;){
    const options={prefix,limit:64,...range};
    if(after){delete options.start;options.startAfter=after;}
    const batch=await storage.list(options);
    yield batch;
    if(batch.size<64)return;
    after=[...batch.keys()].at(-1);
  }
}
async function indexExisting(storage){
  if(await storage.get("management:indexed-v1"))return;
  // Older deployments already have a receive-time index. Fill the new capture-time index
  // from the original evidence. A retry may write the same immutable keys again.
  let after=await storage.get("management:backfill-cursor");
  for(;;){
    const page=await storage.list({prefix:"camRecent:",limit:24,...after?{startAfter:after}:{}});
    if(!page.size)break;
    const records=await storage.get([...page.values()].map(id=>"cam:"+id));
    const patch={};
    for(const id of page.values()){
      const item=records.get("cam:"+id);
      if(!item?.info)throw Error("历史事件索引与留证不一致，请检查后重试。");
      Object.assign(patch,occurrenceIndex(item.info));
    }
    after=[...page.keys()].at(-1);
    await storage.put({...patch,"management:backfill-cursor":after});
    if(page.size<24)break;
  }
  await storage.put("management:indexed-v1",true);
}
function measuredText(value,label,max,required=true){
  if(value==null&&!required)return "";
  if(typeof value!=="string"||value.trim().length>max||(required&&!value.trim()))throw Error("请填写"+label+"（最多 "+max+" 字）。");
  return value.trim();
}
function snapshot(info,revision,history){
  const classes=new Map(info.classes.map(classId=>[classId,{classId,status:"pending",at:null,actor:"",evidence:""}]));
  const paths=new Map();
  for(const entry of history){
    if(entry.kind==="class"){
      classes.set(entry.classId,entry);
      if(entry.status!=="confirmed")for(const [key,p] of paths){if(p.classId===entry.classId)paths.delete(key);}
    }else paths.set(entry.classId+"|"+entry.routeId,entry);
  }
  return {eventId:info.id,caseId:info.caseId,revision,classes:[...classes.values()],paths:[...paths.values()],history};
}
async function readReview(storage,info){
  const history=[];
  for await(const page of batches(storage,logPrefix(info.id)))history.push(...page.values());
  return snapshot(info,history.at(-1)?.revision||0,history);
}
function compact(entry){
  const {kind,classId,status,revision,at,routeId,nodes}=entry;
  return {kind,classId,status,revision,at,verified:true,...kind==="path"?{routeId,nodes}:{}};
}
const routeIndexKey=(routeId,e)=>"routeOccurrence:"+routeId+":"+e.frameAt+":"+e.id;
async function ensureRouteIndex(storage){
  if(await storage.get("management:route-indexed-v1"))return;
  const prefix="eventReviewFacts:";
  const cursor=await storage.get("management:route-cursor");
  for await(const page of batches(storage,prefix,cursor?{startAfter:cursor}:{})){
    if(!page.size)break;
    const patch={};
    for(const [key,entry] of page){
      if(entry.kind!=="path"||entry.status!=="supported")continue;
      const id=key.slice(prefix.length).split(":")[0];
      const info=(await storage.get("cam:"+id))?.info;
      if(info)patch[routeIndexKey(entry.routeId,info)]=brief(info);
    }
    await storage.put({...patch,"management:route-cursor":[...page.keys()].at(-1)});
  }
  await storage.put("management:route-indexed-v1",true);
}
async function supportedAt(storage,event,route,params){
  const history=[];
  for await(const page of batches(storage,"eventReviewFacts:"+event.id+":"))history.push(...page.values());
  const result=managementReport([event],[{eventId:event.id,revision:history.at(-1)?.revision||0,history}],params);
  return result.paths.some(row=>row.routeId===route);
}
async function saveReview(storage,id,request,actor){
  const input=await body(request,12288);
  return storage.transaction(async tx=>{
    const info=(await tx.get("cam:"+id))?.info;
    if(!info)return fail("摄像头事件不存在。",404);
    const revision=await tx.get(revKey(id))||0;
    if(!Number.isSafeInteger(input.revision)||input.revision<0)return fail("复核版本无效。");
    if(revision!==input.revision)return fail("此事件已在另一台设备复核。请刷新当前结论后再提交。",409);
    if(!Number.isInteger(input.classId)||!info.classes.includes(input.classId))return fail("请选择这起事件实际触发的类别。");
    const classId=input.classId,evidence=measuredText(input.evidence,"现场观察或材料依据",800);
    const entry={classId,evidence,actor,at:new Date().toISOString(),revision:revision+1};
    const statusKey="eventClass:"+id+":"+classId;
    if(Object.hasOwn(input,"routeId")||Object.hasOwn(input,"pathStatus")){
      if(!sequences.has(input.routeId)||!pathStates.has(input.pathStatus))return fail("请选择内置核查路径及核实结论。");
      if(input.pathStatus==="supported"&&(await tx.get(statusKey))!=="confirmed")return fail("请先确认本事件对应类别，再用现场材料核实路径。",409);
      if(input.pathStatus==="supported")await tx.put(routeIndexKey(input.routeId,info),brief(info));
      Object.assign(entry,{kind:"path",routeId:input.routeId,nodes:sequences.get(input.routeId),status:input.pathStatus,
        advice:measuredText(input.advice,"下一步安排",600,false)});
    }else{
      if(!classStates.has(input.status))return fail("复核结论无效。");
      entry.kind="class";entry.status=input.status;
      await tx.put(statusKey,entry.status);
    }
    const number=stampKey(entry.revision);
    await tx.put({[revKey(id)]:entry.revision,[logPrefix(id)+number]:entry,
      ["eventReviewTime:"+entry.at+":"+id+":"+number]:id,
      ["eventReviewFacts:"+id+":"+number]:compact(entry)});
    return json({review:await readReview(tx,info)});
  });
}
function periodParams(url){
  const q=url.searchParams,period=q.get("unit")||"month",anchor=q.get("date");
  const now=new Date().toISOString(),asOf=q.get("asOf")||now;
  if(!frozenTime(asOf)||asOf>now)throw Error("统计截至时间须为有效的 UTC 时间，且不能晚于服务端当前时间。");
  return {period,anchor,asOf,window:periodWindow(period,anchor)};
}
async function eventsForReport(storage,params){
  const {window,asOf}=params;
  const events=new Map(),reviews=[];
  for await(const page of batches(storage,"occurrence:",{start:"occurrence:"+window.start,end:"occurrence:"+window.endExclusive})){
    for(const event of page.values())if(event.receivedAt<=asOf&&event.frameAt<=asOf)events.set(event.id,event);
  }
  const older=new Set();
  for await(const page of batches(storage,"eventReviewTime:",{start:"eventReviewTime:"+window.start,end:"eventReviewTime:"+window.endExclusive})){
    for(const [key,id] of page)if(!events.has(id)&&key.slice("eventReviewTime:".length,"eventReviewTime:".length+24)<=asOf)older.add(id);
  }
  // Current-period review work may relate to an event that occurred many periods ago.
  for(const id of older){
    const info=(await storage.get("cam:"+id))?.info;
    if(info&&info.receivedAt<=asOf&&info.frameAt<=asOf)events.set(id,brief(info));
  }
  const ids=[...events.keys()];
  for(let i=0;i<ids.length;i+=64){
    const revisions=await storage.get(ids.slice(i,i+64).map(revKey));
    for(const [key] of revisions){
      const id=key.slice("eventReviewRevision:".length),history=[];
      for await(const page of batches(storage,"eventReviewFacts:"+id+":")){
        for(const entry of page.values())if(entry.at<=asOf)history.push(entry);
      }
      if(history.length)reviews.push({eventId:id,revision:history.at(-1).revision,history});
    }
  }
  return managementReport([...events.values()],reviews,params);
}
async function listEvents(storage,url,params){
  const {window,asOf}=params,route=url.searchParams.get("route");
  if(route&&!sequences.has(route))return fail("未知的核查路径。");
  if(route)await ensureRouteIndex(storage);
  const prefix=route?"routeOccurrence:"+route+":":"occurrence:";
  const low=prefix+window.start,high=prefix+window.endExclusive;
  const before=url.searchParams.get("before");
  if(before&&(!before.startsWith(prefix)||!/^\d{4}-\d{2}-\d{2}T[\d:.]+Z:[0-9a-f-]{36}$/.test(before.slice(prefix.length))||before<low||before>=high))return fail("事件翻页位置无效。");
  const rows=[];
  let end=before||high;
  while(rows.length<26){
    const page=await storage.list({prefix,start:low,end,reverse:true,limit:48});
    for(const [key,event] of page){
      if(event.frameAt<=asOf&&event.receivedAt<=asOf&&(!route||await supportedAt(storage,event,route,params)))rows.push([key,event]);
      if(rows.length===26)break;
    }
    if(page.size<48)break;
    end=[...page.keys()].at(-1);
  }
  return json({items:rows.slice(0,25).map(([,event])=>event),next:rows.length>25?rows[24][0]:null,asOf});
}
export async function handleManagement(storage,request,url,{name,role}){
  const match=/^\/api\/camera-events\/([0-9a-f-]{36})\/review$/.exec(url.pathname);
  if(match){
    const id=match[1];
    if(request.method==="PATCH"){
      if(role!=="safety")return fail("请由当前工作组安全员复核。",403);
      return saveReview(storage,id,request,name);
    }
    if(request.method==="GET"){
      const item=await storage.get("cam:"+id);
      return item?json({review:await readReview(storage,item.info)}):fail("摄像头事件不存在。",404);
    }
    return fail("不支持的请求方式。",405);
  }
  if(!["/api/management/report","/api/management/events"].includes(url.pathname))return null;
  if(request.method!=="GET")return fail("不支持的请求方式。",405);
  const params=periodParams(url);
  await indexExisting(storage);
  if(url.pathname.endsWith("/events"))return listEvents(storage,url,params);
  return json(await storage.transaction(tx=>eventsForReport(tx,params)));
}
