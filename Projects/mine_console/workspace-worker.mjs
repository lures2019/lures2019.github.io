import {initialRecord,applyAction} from "./web/store.js";
import {saveEvidence,cameraEvidence} from "./camera-evidence.mjs";
import {handleManagement} from "./management-worker.mjs";

import {json,fail,hex,sha,body} from "./workspace-http.mjs";
import {submitPublication,listPublicGallery,relayRequest,cleanCanvasJpeg} from "./publication-relay.mjs";

const encode=new TextEncoder();
const seconds=1000;
const rememberedDays=210;
const deviceCookie="__Host-mine-work";
function setDeviceCookie(response,token,age){
  response.headers.set("Set-Cookie",deviceCookie+"="+token+"; Path=/; Secure; HttpOnly; SameSite=None; Partitioned; Max-Age="+age);
  return response;
}
const teamOrigin="https://lures2019.github.io";
const originOf=env=>env.SITE_ORIGIN || teamOrigin;
const userPattern=/^[a-z0-9][a-z0-9_.-]{2,31}$/;
const idPattern=/^[0-9a-f-]{36}$/;
const manageable=new Set(["confirm","compliant","dismiss","assign","reject","close"]);
async function teamPreview(encoded){
  if(typeof encoded!=="string"||encoded.length>120000)throw Error("工作组预览图过大或格式不符。");
  const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
  const clean=cleanCanvasJpeg(bytes);
  if(!clean)throw Error("请重新选择原图以生成工作组预览。");
  return await clean.arrayBuffer();
}
async function casesFrom(storage){
  const rows=[];
  let startAfter;
  while(rows.length<2000){
    const batch=await storage.list({prefix:"case:",limit:64,...(startAfter?{startAfter}:{})});
    rows.push(...batch.values());
    if(batch.size<64)break;
    startAfter=[...batch.keys()].at(-1);
  }
  return rows;
}
export async function derive(password,salt){
  const key=await crypto.subtle.importKey("raw",encode.encode(password),"PBKDF2",false,["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({name:"PBKDF2",salt:encode.encode(salt),iterations:100000,hash:"SHA-256"},key,256));
}
function sameHash(a,b){
  let delta=a.length^b.length;
  for(let i=0;i<64;i++)delta|=(a.charCodeAt(i)||0)^(b.charCodeAt(i)||0);
  return delta===0;
}
const subject=(name,role)=>({name,role});

export class MineWorkspace {
  constructor(state,env){this.db=state.storage;this.env=env}
  async who(request){
    const bearer=/^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("Authorization")||"")?.[1];
    const cookie=request.headers.get("Cookie")?.split(/;\s*/).find(v=>v.startsWith(deviceCookie+"="))?.slice(deviceCookie.length+1);
    const token=bearer || (/^[a-f0-9]{64}$/.test(cookie||"") ? cookie : null);
    if(!token)return null;
    const key="session:"+await sha(encode.encode(token)),value=await this.db.get(key);
    if(!value||value.exp<=Date.now())return null;
    if(value.binding ? (bearer || request.headers.get("X-Work-Session")!==value.binding) : !bearer)return null;
    const member=this.members()[value.name];
    if(!member||member.digest!==value.digest||!["driver","safety"].includes(member.role))return null;
    return {value:{...value,role:member.role},key};
  }
  members(){return JSON.parse(this.env.WORKSPACE_ACCOUNTS||"{}")}
  async login(request){
    const {username,password,rememberDevice}=await body(request,4096);
    const name=typeof username==="string"?username.toLowerCase():"";
    if(!userPattern.test(name)||typeof password!=="string"||password.length<10||password.length>160)return fail("账号或密码不正确。",401);
    const ip=request.headers.get("CF-Connecting-IP")||"local";
    const period=Math.floor(Date.now()/(900*seconds));
    const limitKey="try:"+await sha(encode.encode(ip));
    const limited=await this.db.transaction(async tx=>{
      const seen=await tx.get(limitKey);
      const count=seen?.period===period?seen.count:0;
      if(count>=12)return true;
      await tx.put(limitKey,{period,count:count+1});
      return false;
    });
    if(limited)return fail("尝试次数过多，请稍后再试。",429);
    const member=this.members()[name];
    const salt=member?.salt||"a0000000000000000000000000000000";
    const digest=await derive(password,salt);
    if(!member||!sameHash(digest,member.digest)||!["driver","safety"].includes(member.role))return fail("账号或密码不正确。",401);
    const active=await this.db.list({prefix:"session:",limit:1000});
    for(const [key,value] of active)if(value.exp<=Date.now())await this.db.delete(key);
    const age=rememberDevice===true?rememberedDays*86400:12*3600;
    const binding=rememberDevice===true?crypto.randomUUID():null;
    const token=hex(crypto.getRandomValues(new Uint8Array(32))), exp=Date.now()+age*seconds;
    await this.db.put("session:"+await sha(encode.encode(token)),{...subject(name,member.role),digest:member.digest,exp,binding});
    if(binding)return setDeviceCookie(json({binding,account:subject(name,member.role),expires:exp}),token,age);
    return json({token,account:subject(name,member.role),expires:exp});
  }
  async fetch(request){
    try{
      const path=new URL(request.url).pathname, method=request.method;
      if(path==="/api/health"&&method==="GET")return json({service:"mine-workspace",version:3,cameraEvidence:true,publication:true,relayCheckedAt:await this.db.get("relay:checked")||null});
      if(path==="/api/gallery"&&method==="GET")return await listPublicGallery(this.db,new URL(request.url));
      if(path.startsWith("/api/publication-relay/"))return await relayRequest(this.db,request);
      if(path==="/api/login"&&method==="POST")return await this.login(request);
      const auth=await this.who(request);
      if(!auth)return fail("请登录工作组。",401);
      const {name,role}=auth.value;
      if(path.startsWith("/api/management/")||path.endsWith("/review")){
        const result=await handleManagement(this.db,request,new URL(request.url),{name,role});if(result)return result;
      }
      if(path==="/api/camera-events"&&method==="POST")return await saveEvidence(this.db,request,name);
      if(method==="GET"&&(path.endsWith("/evidence")||path==="/api/camera-events"||path.startsWith("/api/camera-events/"))){
        const result=await cameraEvidence(this.db,path,new URL(request.url));if(result)return result;
      }
      if(path==="/api/logout"&&method==="POST"){
        await this.db.delete(auth.key);
        const done=json({ok:true});
        return auth.value.binding?setDeviceCookie(done,"",0):done;
      }
      if(path==="/api/session"&&method==="GET")return json({account:subject(name,role)});
      if(path==="/api/cases"&&method==="GET"){
        return json({cases:await casesFrom(this.db),limit:2000});
      }
      if(path==="/api/cases"&&method==="POST"){
        const data=await body(request);
        const preview=data.preview===undefined?null:await teamPreview(data.preview);
        const stamp=new Date().toISOString();
        const record=initialRecord({...data,mode:"field"},crypto.randomUUID(),stamp,stamp,name);
        const key="photo:"+record.imageHash;
        return await this.db.transaction(async tx=>{
          const id=await tx.get(key);
          if(id){
            let attached=false;
            if(preview&&!await tx.get("private-preview:"+id)){await tx.put("private-preview:"+id,preview);attached=true;}
            return json({record:await tx.get("case:"+id),duplicate:true,attached});
          }
          const count=await tx.get("caseCount")||0;
          if(count>=2000)return fail("工作组已达到2000条记录，请联系管理员归档。",409);
          if(preview)await tx.put("private-preview:"+record.id,preview);
          await tx.put({[key]:record.id,["case:"+record.id]:record,caseCount:count+1});
          return json({record,duplicate:false},201);
        });
      }
      const previewId=/^\/api\/cases\/([0-9a-f-]{36})\/preview$/.exec(path)?.[1];
      if(previewId&&method==="GET"){
        const bytes=await this.db.get("private-preview:"+previewId);
        if(!bytes){
          const matches=await this.db.list({prefix:"camIndex:"+previewId+":",reverse:true,limit:1});
          if(matches.size)return await cameraEvidence(this.db,"/api/camera-events/"+[...matches.values()][0]+"/photo",new URL(request.url));
          return fail("这条工单还没有复核图。请在工单详情选择登记时的原图，工作组会自动补图。",404);
        }
        return new Response(bytes,{headers:{"Content-Type":"image/jpeg","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
      }
      const id=/^\/api\/cases\/([^/]+)$/.exec(path)?.[1];
      if(id&&idPattern.test(id)&&method==="PATCH"){
        const {revision,action,details}=await body(request,24576);
        if(manageable.has(action)&&role!=="safety")return fail("这项处置由安全员完成。",403);
        return await this.db.transaction(async tx=>{
          const key="case:"+id,r=await tx.get(key);
          if(!r)return fail("记录不存在。",404);
          if(r.revision!==revision)return fail("记录已在另一台设备更新。请刷新再操作。",409);
          if(r.history.length>=100)return fail("这条记录已达到100次处置，请由管理员归档。",409);
          applyAction(r,action,{...details,actor:name},new Date().toISOString());
          await tx.put(key,r);
          return json({record:r});
        });
      }
      if(path==="/api/activity"&&method==="GET"){
        const rows=await casesFrom(this.db);
        const recent=rows.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).slice(0,30);
        const events=recent.flatMap(r=>r.history.slice(-30).reverse().map(h=>({id:r.id,updatedAt:h.at,status:h.to||"pending",actor:h.actor,action:h.action})));
        return json({entries:events.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).slice(0,30)});
      }
      if(path==="/api/publication"&&method==="POST")return await submitPublication(this.db,request,name);
      return fail("接口不存在。",404);
    }catch(e){return fail(e instanceof SyntaxError?"提交格式不正确。":e.message);}
  }
}
export default {async fetch(request,env){
  const origin=request.headers.get("Origin");
  const allowed=origin===originOf(env)||/^http:\/\/(127\.0\.0\.1|localhost):8765$/.test(origin||"");
  if(origin&&!allowed)return fail("来源不匹配。",403);
  const headers={"Access-Control-Allow-Origin":allowed?origin:originOf(env),"Access-Control-Allow-Methods":"GET, POST, PATCH, OPTIONS",
    "Access-Control-Allow-Headers":"Authorization, Content-Type, X-Approved-Public, X-Work-Session","Access-Control-Allow-Credentials":"true","Vary":"Origin"};
  if(request.method==="OPTIONS")return new Response(null,{status:204,headers});
  const stub=env.MINE_WORKSPACE.get(env.MINE_WORKSPACE.idFromName("default"));
  const result=await stub.fetch(request);
  return new Response(result.body,{status:result.status,headers:{...Object.fromEntries(result.headers),...headers}});
}};
