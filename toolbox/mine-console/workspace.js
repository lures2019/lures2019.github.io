import * as local from "./store.js";
export * from "./store.js";
const cloud="https://mine-console-workspace-direct.pages.dev";
// The public host changed, but pending evidence still belongs to the same
// workspace and must keep its original queue identity across upgrades.
const cloudScope="https://mine-console-workspace.vault-cloud.workers.dev";
const base=["127.0.0.1","localhost"].includes(location.hostname)&&new URLSearchParams(location.search).get("site")==="local"?"":cloud;
const key="mine-work-session";
const deviceKey=key+":device:"+base;
let session;
let localLedger=false;
let caseSnapshot=null;
export const account=()=>localLedger?undefined:session?.account;
export const savedAccount=()=>session?.account;
export const expiresAt=()=>session?.expires;
export function useLocalLedger(){
  localLedger=true;
  caseSnapshot=null;
}
function validSaved(raw){
  const value=JSON.parse(raw);
  return value?.base===base && value.expires>Date.now() && value.account ? value : null;
}
function forget(value){
  if(session!==value)return;
  session=null;
  caseSnapshot=null;
  try{
    if(value?.binding){
      if(JSON.parse(localStorage.getItem(deviceKey))?.binding===value.binding)localStorage.removeItem(deviceKey);
    }else sessionStorage.removeItem(key);
  }catch{}
}
try{
  session=validSaved(sessionStorage.getItem(key)) || validSaved(localStorage.getItem(deviceKey));
}catch{}
window.addEventListener("storage",event=>{
  if((event.key!==deviceKey&&event.key!==null)||session?.token)return;
  const next=validSaved(localStorage.getItem(deviceKey));
  if(next?.binding===session?.binding)return;
  session=next;
  window.dispatchEvent(new Event("mine-session-changed"));
});
async function request(path,{method="GET",data,photo,form,authenticated=true,binary=false,identity=localLedger?null:session,deviceLogin=false}={}){
  const sent=authenticated?identity:null;
  const headers={};
  if(sent?.token)headers.Authorization="Bearer "+sent.token;
  if(sent?.binding)headers["X-Work-Session"]=sent.binding;
  if(data)headers["Content-Type"]="application/json";
  if(photo){headers["Content-Type"]="image/jpeg";headers["X-Approved-Public"]="yes";}
  let response;
  try{
    const timeout=form?90000:binary?45000:method==="GET"?5500:14000;
    response=await fetch(base+"/api/"+path,{method,headers,credentials:sent?.binding||deviceLogin?"include":"omit",body:form??photo??(data?JSON.stringify(data):undefined),cache:"no-store",signal:AbortSignal.timeout(timeout)});
  }catch{throw Object.assign(Error("工作组连接失败。本机检测与台账仍可使用。"),{workspaceUnavailable:true});}
  if(binary&&response.ok&&/^(image\/jpeg|video\/mp4|video\/webm)\b/.test(response.headers.get("Content-Type")||""))return response.blob();
  let result;
  try{result=await response.json();}catch{throw Object.assign(Error("工作组未返回有效响应。"),{workspaceUnavailable:true});}
  if(!response.ok){
    if(response.status===401&&sent&&sent===session){forget(sent);window.dispatchEvent(new Event("mine-session-expired"));}
    const error=Error(result.error||"工作组暂时不可用。");
    error.status=response.status;
    if(response.status>=500)error.workspaceUnavailable=true;
    throw error;
  }
  return result;
}
export const service=()=>request("health",{authenticated:false});
export async function signIn(username,password,rememberDevice=false){
  const value=await request("login",{method:"POST",data:{username,password,rememberDevice},authenticated:false,deviceLogin:rememberDevice});
  if(rememberDevice){
    if(!value.binding)throw Error("服务正在更新，请稍后重试。");
    try{
      await request("session",{identity:value});
      localStorage.setItem(deviceKey,JSON.stringify({base,account:value.account,expires:value.expires,binding:value.binding}));
    }catch{
      await request("logout",{method:"POST",data:{},identity:value}).catch(()=>{});
      throw Error("未能保留本机登录。请确认网络可用，或取消勾选后临时登录。");
    }
    try{sessionStorage.removeItem(key);}catch{}
  }else{
    try{sessionStorage.setItem(key,JSON.stringify({...value,base}));}catch{}
  }
  session=value;localLedger=false;return account();
}
export async function resumeWorkspace(){
  const identity=session;
  if(!identity)return false;
  await request("session",{identity});
  if(session!==identity)return false;
  localLedger=false;return true;
}
export async function signOut(){
  if(!session)return;
  const sent=session;
  try{await request("logout",{method:"POST",data:{},identity:sent});}finally{forget(sent);}
}
export const privatePreview=id=>request("cases/"+id+"/preview",{binary:true});
export const evidenceScope=()=>base?cloudScope:base;
export function saveCameraEvent(form){if(!account())throw Error("工作组登录已失效。");return request("camera-events",{method:"POST",form});}
export const cameraEvents=(id,before)=>request("cases/"+id+"/evidence"+(before?"?before="+encodeURIComponent(before):""));
export const recentEvidence=()=>request("camera-events");
export const shiftCoverage=date=>request("device-coverage?date="+encodeURIComponent(date));
export const eventReview=id=>request("camera-events/"+encodeURIComponent(id)+"/review");
export const saveEventReview=(id,patch)=>request("camera-events/"+encodeURIComponent(id)+"/review",{method:"PATCH",data:patch});
function managementQuery(unit,date,asOf,before){
  const q=new URLSearchParams({unit,date});if(asOf)q.set("asOf",asOf);if(before)q.set("before",before);return q;
}
export const managementReport=(unit,date,asOf)=>request("management/report?"+managementQuery(unit,date,asOf));
export const managementEvents=(unit,date,before,asOf,routeId,cohort)=>{
  const query=managementQuery(unit,date,asOf,before);
  if(routeId)query.set("route",routeId);
  if(cohort)query.set("cohort",cohort);
  return request("management/events?"+query);
};
export const archiveInfo=id=>request("camera-events/"+encodeURIComponent(id)+"/archive");
export const eventMedia=(id,kind)=>request("camera-events/"+id+"/"+kind,{binary:true});
export const activity=()=>request("activity");
export const publicGallery=page=>request("gallery?page="+page,{authenticated:false});
export const publishPhoto=photo=>request("publication",{method:"POST",photo});
export async function listCases(mode){
  if(!account()||mode!=="field")return local.listCases(mode);
  const identity=session;
  const order=records=>records.sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||a.id.localeCompare(b.id));
  for(let attempt=0;attempt<2;attempt++){
    const cached=caseSnapshot?.identity===identity?caseSnapshot:null;
    const params=new URLSearchParams({limit:"100"});
    if(cached)params.set("known",cached.version);
    const all=[];
    try{
      for(;;){
        if(session!==identity||localLedger)throw Error("工作组登录状态已更改。");
        const page=await request("cases?"+params,{identity});
        if(session!==identity||localLedger)throw Error("工作组登录状态已更改。");
        if(page.unchanged&&cached&&cached.version===page.snapshot)return cached.records;
        if(!page.snapshot)return order(page.cases); // Previous service versions send one complete result.
        all.push(...page.cases);
        if(!page.next){
          if(all.length!==page.total||new Set(all.map(row=>row.id)).size!==all.length)throw Error("工作组分页不完整，请刷新重试。");
          const records=order(all);
          caseSnapshot={identity,version:page.snapshot,records};return records;
        }
        params.delete("known");
        params.set("snapshot",page.snapshot);params.set("after",page.next);
      }
    }catch(error){if(error.status!==409)throw error;}
  }
  throw Error("工作组正在连续更新。请稍后刷新，已显示的列表会保留。");
}
export async function createCase(input){
  if(!account()||input.mode!=="field")return local.createCase(input);
  return request("cases",{method:"POST",data:input});
}
export async function transition(id,revision,action,details){
  if(!account())return local.transition(id,revision,action,details);
  return (await request("cases/"+id,{method:"PATCH",data:{revision,action,details}})).record;
}
export function restoreReport(report,mode){
  if(account())throw Error("切换到本机台账后可恢复完整备份。");
  return local.restoreReport(report,mode);
}
export function allowedActions(record){
  const actions=local.allowedActions(record);
  return account()?.role==="driver"?actions.filter(a=>!["confirm","compliant","dismiss","assign","reject","close"].includes(a)):actions;
}
