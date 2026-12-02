import * as local from "./store.js";
export * from "./store.js";
const cloud="https://mine-console-workspace.vault-cloud.workers.dev";
const base=["127.0.0.1","localhost"].includes(location.hostname)&&new URLSearchParams(location.search).get("site")==="local"?"":cloud;
const key="mine-work-session";
let session;
export const account=()=>session?.account;
function set(value){
  session=value;
  try{if(value)sessionStorage.setItem(key,JSON.stringify({...value,base}));else sessionStorage.removeItem(key);}catch{}
}
try{
  const saved=JSON.parse(sessionStorage.getItem(key));
  if(saved?.base===base&&saved.expires>Date.now())session=saved;
}catch{}
async function request(path,{method="GET",data,photo,authenticated=true,binary=false}={}){
  const sent=session;
  const headers={};
  if(authenticated&&sent)headers.Authorization="Bearer "+sent.token;
  if(data)headers["Content-Type"]="application/json";
  if(photo){headers["Content-Type"]="image/jpeg";headers["X-Approved-Public"]="yes";}
  let response;
  try{
    response=await fetch(base+"/api/"+path,{method,headers,body:photo??(data?JSON.stringify(data):undefined),cache:"no-store",signal:AbortSignal.timeout(14000)});
  }catch{throw Error("工作组暂时无法连接。请检查网络后重试。");}
  if(binary&&response.ok&&response.headers.get("Content-Type")?.startsWith("image/jpeg"))return response.blob();
  let result;
  try{result=await response.json();}catch{throw Error("这台服务器暂未开通工作组。");}
  if(!response.ok){
    if(response.status===401&&authenticated&&sent===session){set(null);window.dispatchEvent(new Event("mine-session-expired"));}
    throw Error(result.error||"工作组暂时不可用。");
  }
  return result;
}
export const service=()=>request("health",{authenticated:false});
export async function signIn(username,password){
  const value=await request("login",{method:"POST",data:{username,password},authenticated:false});
  set(value);return account();
}
export async function signOut(){
  if(!session)return;
  try{await request("logout",{method:"POST",data:{}});}finally{set(null);}
}
export const privatePreview=id=>request("cases/"+id+"/preview",{binary:true});
export const activity=()=>request("activity");
export const publicGallery=page=>request("gallery?page="+page,{authenticated:false});
export const publishPhoto=photo=>request("publication",{method:"POST",photo});
export async function listCases(mode){
  if(!session||mode!=="field")return local.listCases(mode);
  const {cases}=await request("cases");
  return cases.sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||a.id.localeCompare(b.id));
}
export async function createCase(input){
  if(!session||input.mode!=="field")return local.createCase(input);
  return request("cases",{method:"POST",data:input});
}
export async function transition(id,revision,action,details){
  if(!session)return local.transition(id,revision,action,details);
  return (await request("cases/"+id,{method:"PATCH",data:{revision,action,details}})).record;
}
export function restoreReport(report,mode){
  if(session)throw Error("完整备份可在退出工作组后恢复到本机台账。");
  return local.restoreReport(report,mode);
}
export function allowedActions(record){
  const actions=local.allowedActions(record);
  return account()?.role==="driver"?actions.filter(a=>!["confirm","compliant","dismiss","assign","reject","close"].includes(a)):actions;
}
