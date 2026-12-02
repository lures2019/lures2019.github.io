import {body,fail,hex,json,payload,sha} from "./workspace-http.mjs";

const repository="lures2019/lures2019.github.io";
const archiveBranch="mine-approved-media";
const ref="refs/heads/master";
const workflow=repository+"/.github/workflows/mine-publish.yml@"+ref;
const issuer="https://token.actions.githubusercontent.com";
const audience="https://mine-console-workspace.vault-cloud.workers.dev/api/publication-relay";
const shaPattern=/^[0-9a-f]{64}$/;
const pageSize=12;
const batchSize=5;
const maxBytes=900*1024;
const indexKey=sequence=>"pubIndex:"+String(sequence).padStart(12,"0");
const imageKey=digest=>"pubBytes:"+digest;
const stateKey=digest=>"pubState:"+digest;
const encoder=new TextEncoder();

function base64url(value){
  return Uint8Array.from(atob(value.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0));
}
function parsePart(value){
  return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(base64url(value)));
}
const subjects=new Set([
  "repo:"+repository+":ref:"+ref,
  "repo:lures2019@58651127/lures2019.github.io@848096156:ref:"+ref
]);
const events=new Set(["schedule","push","workflow_dispatch"]);
function trustedClaims(c,now){
  return c?.iss===issuer && c.aud===audience && subjects.has(c.sub) &&
    c.repository_owner==="lures2019" && c.repository_owner_id==="58651127" &&
    c.repository===repository && c.repository_id==="848096156" && c.repository_visibility==="public" &&
    c.ref===ref && c.ref_type==="branch" && c.workflow_ref===workflow && events.has(c.event_name) &&
    (!c.job_workflow_ref||c.job_workflow_ref===workflow) && Number.isSafeInteger(c.exp) && Number.isSafeInteger(c.iat) &&
    Number.isSafeInteger(c.nbf) && c.iat<=now+30 && c.nbf<=now+30 && c.exp>now &&
    c.exp>c.iat && c.exp>c.nbf && c.exp-c.iat<=900;
}
export function githubVerifier(fetchKeys=(...args)=>fetch(...args)){
  let keys=[],loadedAt=0,retryAt=0,unavailable=false;
  async function loadKeys(){
    for(const timeout of [5000,8000]){
      let response;
      try{
        response=await fetchKeys(issuer+"/.well-known/jwks",{redirect:"manual",signal:AbortSignal.timeout(timeout),
          headers:{Accept:"application/json","User-Agent":"MineWorkspace-OIDC/1.0"}});
      }catch(e){
        const kind=["AbortError","TimeoutError","TypeError"].includes(e?.name)?e.name:"NetworkError";
        console.warn("Mine relay JWKS transport",kind);
        continue;
      }
      if(response.status===200){
        const jwks=await response.json();
        return jwks.keys.filter(k=>k.kty==="RSA"&&k.use==="sig"&&k.alg==="RS256").map(({kid,kty,use,alg,n,e})=>({kid,kty,use,alg,n,e}));
      }
      console.warn("Mine relay JWKS HTTP",response.status);
      if(response.status!==429&&response.status<500)break;
    }
    throw Error("无法读取发布服务的验证密钥。");
  }
  return async function verify(request,storage){
    const auth=request.headers.get("Authorization")||"";
    if(auth.length>16384)return null;
    const parts=/^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(auth);
    if(!parts)return null;
    const now=Math.floor(Date.now()/1000);
    let header,claims,signature;
    try{
      header=parsePart(parts[1]);
      claims=parsePart(parts[2]);
      signature=base64url(parts[3]);
    }catch{return null}
    if(header?.alg!=="RS256"||header.typ!=="JWT"||!/^[-\w]{1,128}$/.test(header.kid||"")||!trustedClaims(claims,now))return null;
    // The SQLite copy survives isolate restarts. Apply the same ten-minute TTL
    // to both caches, and always verify the token and its expiry on every request.
    if(!loadedAt&&storage){
      const saved=await storage.get("relay:jwks");
      if(saved&&saved.at<=now&&now-saved.at<600){keys=saved.keys;loadedAt=saved.at}
    }
    let key=keys.find(k=>k.kid===header.kid);
    if((!key||now-loadedAt>=600)&&now>=retryAt){
      unavailable=true;
      retryAt=now+4;
      keys=await loadKeys();
      loadedAt=now;
      retryAt=now+30;
      unavailable=false;
      if(storage)await storage.put("relay:jwks",{at:loadedAt,keys});
      key=keys.find(k=>k.kid===header.kid);
    }
    if((!key||now-loadedAt>=600)&&unavailable)throw Error("无法读取发布服务的验证密钥。");
    if(!key||now-loadedAt>=600)return null;
    const algorithm={name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"};
    const publicKey=await crypto.subtle.importKey("jwk",key,algorithm,false,["verify"]);
    const valid=await crypto.subtle.verify(algorithm,publicKey,signature,encoder.encode(parts[1]+"."+parts[2]));
    return valid&&trustedClaims(claims,Math.floor(Date.now()/1000))?claims:null;
  };
}
const verifyRelay=githubVerifier();

// Accept the bounded canvas JPEG used by the website. Walk every scan through
// the final EOI, discard JFIF and ICC blocks, and reject other metadata.
export function cleanCanvasJpeg(a,maxDimension=900){
  if(a.length<64||a[0]!==255||a[1]!==216)return null;
  const parts=[a.subarray(0,2)];
  let i=2,frame=false,scan=false,quant=false,huffman=false;
  while(i<a.length){
    const start=i;
    if(a[i++]!==255)return null;
    while(a[i]===255)i++;
    const marker=a[i++];
    if(marker===217){
      if(i!==a.length||!frame||!scan||!quant||!huffman)return null;
      parts.push(a.subarray(start,i));
      return new Blob(parts,{type:"image/jpeg"});
    }
    const length=(a[i]<<8)+a[i+1],end=i+length;
    if(!Number.isInteger(length)||length<2||end>a.length)return null;
    const data=i+2;
    if(marker===224||marker===226){
      const signature=marker===224?"JFIF\0":"ICC_PROFILE\0";
      if(length<signature.length+2||!Array.from(signature).every((c,j)=>a[data+j]===c.charCodeAt(0)))return null;
      i=end;
      continue;
    }
    if(![192,194,196,219,221,218].includes(marker))return null;
    if(marker===192||marker===194){
      const height=(a[data+1]<<8)+a[data+2],width=(a[data+3]<<8)+a[data+4],components=a[data+5];
      if(frame||a[data]!==8||!height||!width||Math.max(width,height)>maxDimension||
         ![1,3].includes(components)||length!==8+3*components)return null;
      frame=true;
    }
    if(marker===219)quant=true;
    if(marker===196)huffman=true;
    parts.push(a.subarray(start,end));
    i=end;
    if(marker===218){
      const n=a[data];
      if(!frame||!quant||!huffman||n<1||n>3||length!==6+2*n)return null;
      scan=true;
      const begin=i;
      while(i<a.length){
        if(a[i]!==255){i++;continue}
        const split=i++;
        while(a[i]===255)i++;
        if(a[i]===0||(a[i]>=208&&a[i]<=215)){i++;continue}
        i=split;
        break;
      }
      if(i===begin)return null;
      parts.push(a.subarray(begin,i));
    }
  }
  return null;
}

function publicItem(digest,publishedAt,branch){
  const path="approved-images/"+digest+".jpg";
  return {sha:digest,publishedAt,url:"https://github.com/"+repository+"/blob/"+branch+"/"+path,
    imageUrl:"https://raw.githubusercontent.com/"+repository+"/"+branch+"/"+path};
}

export async function submitPublication(db,request,name){
  if(request.headers.get("X-Approved-Public")!=="yes"||request.headers.get("Content-Type")!=="image/jpeg")return fail("请确认图片已授权、脱敏并同意公开。");
  const image=cleanCanvasJpeg(await payload(request,maxBytes));
  if(!image)return fail("请上传由本系统重新编码的 JPEG，最长边为 900 像素。");
  const bytes=await image.arrayBuffer();
  const digest=await sha(bytes);
  const blobMessage=await new Blob(["blob "+bytes.byteLength+"\0",bytes]).arrayBuffer();
  const gitBlob=hex(await crypto.subtle.digest("SHA-1",blobMessage));
  const now=Date.now(),period=Math.floor(now/3600000);
  return db.transaction(async tx=>{
    const current=await tx.get(stateKey(digest));
    if(current?.publishedAt)return json({status:"published",duplicate:true,...publicItem(digest,current.publishedAt,current.branch||"master")});
    if(current)return json({status:"queued",sha:digest,duplicate:true},202);
    const rateKey="pubRate:"+name,seen=await tx.get(rateKey);
    const count=seen?.period===period?seen.count:0;
    if(count>=5)return fail("本账号本小时已提交 5 张，下一小时可继续。",429);
    const pending=await tx.get("pubPending")||0;
    if(pending>=48)return fail("发布队列已满，请稍后再试。",429);
    const queueKey="pubQueue:"+String(now).padStart(13,"0")+":"+digest;
    await tx.put({[imageKey(digest)]:bytes,[queueKey]:digest,pubPending:pending+1,
      [stateKey(digest)]:{queueKey,gitBlob,consent:"approved-public-v1",submittedBy:name,submittedAt:new Date(now).toISOString()},
      [rateKey]:{period,count:count+1}});
    return json({status:"queued",sha:digest,duplicate:false},202);
  });
}

export async function listPublicGallery(db,url){
  const raw=url.searchParams.get("page")??"1";
  if(!/^[1-9]\d{0,9}$/.test(raw))return fail("页码不正确。");
  return db.transaction(async tx=>{
    const total=await tx.get("pubTotal")||0,pages=Math.max(1,Math.ceil(total/pageSize));
    const page=Math.min(Number(raw),pages),end=total-(page-1)*pageSize;
    const keys=Array.from({length:Math.min(end,pageSize)},(_,i)=>indexKey(end-i));
    const entries=keys.length?await tx.get(keys):new Map();
    return json({items:keys.map(key=>entries.get(key)),page,pageSize,total,pages});
  });
}

async function acknowledge(db,digest,gitBlob){
  return db.transaction(async tx=>{
    const key=stateKey(digest),record=await tx.get(key);
    if(!record)return fail("发布任务不存在。",404);
    if(record.gitBlob!==gitBlob)return fail("仓库内容校验不匹配。",409);
    if(record.publishedAt)return json({ok:true});
    const pending=await tx.get("pubPending");
    const sequence=(await tx.get("pubTotal")||0)+1;
    const publishedAt=new Date().toISOString();
    const {queueKey,...audit}=record;
    await tx.put({pubPending:pending-1,pubTotal:sequence,[key]:{...audit,publishedAt,branch:archiveBranch},
      [indexKey(sequence)]:publicItem(digest,publishedAt,archiveBranch)});
    await tx.delete([queueKey,imageKey(digest)]);
    return json({ok:true});
  });
}

export async function relayRequest(db,request,verify=verifyRelay){
  let claims;
  try{claims=await verify(request,db)}catch{return fail("发布服务身份验证暂不可用。",503)}
  if(!claims)return fail("发布服务身份未通过验证。",401);
  const url=new URL(request.url);
  const route=url.pathname.slice("/api/publication-relay/".length);
  if(route==="check"&&request.method==="GET"){
    await db.put("relay:checked",new Date().toISOString());
    return json({ok:true,pending:await db.get("pubPending")||0});
  }
  if(claims.event_name==="push")return fail("工作流更新仅支持连接检查。",403);
  if(request.method==="GET"&&url.searchParams.get("branch")!==archiveBranch)return fail("请使用当前的归档分支工作流。",409);
  if(route==="queue"&&request.method==="GET"){
    return db.transaction(async tx=>{
      const now=Date.now(),items=[];
      await tx.put("relay:checked",new Date(now).toISOString());
      const rows=await tx.list({prefix:"pubQueue:",limit:batchSize});
      for(const [previous,digest] of rows){
        if(Number(previous.split(":")[1])>now)break;
        const record=await tx.get(stateKey(digest));
        const queueKey="pubQueue:"+String(now+5*60000).padStart(13,"0")+":"+digest;
        await tx.put({[queueKey]:digest,[stateKey(digest)]:{...record,queueKey}});
        await tx.delete(previous);
        items.push(digest);
      }
      return json({items});
    });
  }
  const [action,digest,...extra]=route.split("/");
  if(extra.length||!shaPattern.test(digest||""))return fail("发布任务不存在。",404);
  if(action==="image"&&request.method==="GET"){
    const bytes=await db.get(imageKey(digest));
    return bytes?new Response(bytes,{headers:{"Content-Type":"image/jpeg","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}}):fail("发布任务不存在。",404);
  }
  if(action==="ack"&&request.method==="POST"){
    const {gitBlob,branch}=await body(request,1024);
    if(branch!==archiveBranch||typeof gitBlob!=="string"||!(/^[0-9a-f]{40}$/).test(gitBlob))return fail("归档分支或仓库回执不正确。");
    return acknowledge(db,digest,gitBlob);
  }
  return fail("发布接口不存在。",404);
}
