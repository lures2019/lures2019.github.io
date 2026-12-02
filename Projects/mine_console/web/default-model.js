// Retrieve the frozen deployment graph in independently verifiable blocks.
// Caching each completed block allows retries without fetching the earlier blocks again.
// Entries are added only after the model export, operating point and licence are verified.
import {formalComparators} from "./baseline-models.js";
export const detectorCatalog = Object.freeze([Object.freeze({
  id:"rfdetr-l",label:"默认模型",schema:"drivecue-onnx-1",name:"RF-DETR-S L / Aboth · seed 17",
  root:"./model/",sha256:"9ecff721e93f93c683124400c09b0ef289dbd1ab1db0eb94d61dc788c857a754",
  checkpoint:"9db9e9268e82a3c39842bcdf8987d5955a53bd01e51503ec70a34ff1bac21093",threshold:.21,bytes:116021395
}), Object.freeze({
  id:"rfdetr-a",label:"RF-DETR-S · 原始基线（结构对照 A）",schema:"drivecue-onnx-1",name:"RF-DETR-S A / A0 · seed 17",
  root:"./model-a/",sha256:"8463283147cb7a427421a466d87faf66a0953f475f2178d8f0bc7b3c38a781bd",
  checkpoint:"4db34550c2436f7343bef6a6fce4672556b422980c4262addb1a2da4a41447cd",threshold:.47,bytes:115294204
}), Object.freeze({
  id:"dfine_s",label:"D-FINE-S",schema:"drivecue-onnx-1",name:"D-FINE-S / A0 · seed 17",
  root:"./model-dfine/",sha256:"45d01fb7e9faa50307a5a186aa217cc6a8d487133b19a86b947d9160e09c89f6",checkpoint:"a6708c43c8418e29c650be419c2ee7d16a3501b0df1e377109eff30962f09d5f",threshold:0.64,bytes:41651405
}), Object.freeze({
  id:"retinanet",label:"RetinaNet R50-FPN v2",schema:"drivecue-onnx-1",name:"RetinaNet R50-FPN v2 / A0 · seed 17",
  root:"./model-retina/",sha256:"a07a7b3ea6ca69b8f27af11ab1a3ba2a8378d83e822f35c52321bb325ee01f03",checkpoint:"14472fea38f37f9331da116e280ade7e3227eef14af247560d57c12b6360a282",threshold:0.87,bytes:146050816
}), ...formalComparators.map(entry=>Object.freeze({schema:"drivecue-onnx-1",...entry}))]);
const BLOCK = 40 * 1024 * 1024;
const assetHost="https://raw.githubusercontent.com/lures2019/lures2019.github.io/mine-models-20261202/";

function validate(meta,registered) {
  const block=registered.blockBytes||BLOCK;
  if (meta.sha256 !== registered.sha256 || meta.bytes !== registered.bytes || !Array.isArray(meta.parts) ||
      meta.parts.length !== Math.ceil(registered.bytes/block) || meta.parts.some((part, i) =>
        part.file !== "drivecue-" + (i + 1) + ".bin" || part.bytes !== Math.min(block, registered.bytes - i * block) ||
        !/^[a-f0-9]{64}$/.test(part.sha256))) throw Error("默认模型清单与本版不一致，请刷新后重试。");
}
async function verifyPart(blob, part) {
  if (blob.size !== part.bytes) return false;
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,"0")).join("") === part.sha256;
}
async function downloadPart(url, part, onProgress) {
  const controller=new AbortController();
  let timer,reader;
  const watch=()=>{clearTimeout(timer);timer=setTimeout(()=>controller.abort(),60000);};
  watch();
  try {
    const response = await fetch(url,{cache:"no-store",credentials:"omit",referrerPolicy:"no-referrer",signal:controller.signal});
    if (!response.ok) throw Error("模型分片下载未完成（HTTP "+response.status+"），可点击重试。");
    if (!response.body) return await response.blob();
    reader=response.body.getReader();
    const chunks=[];
    let length=0;
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      watch();
      length += value.byteLength;
      if (length > part.bytes) { await reader.cancel(); throw Error("分片长度与清单不符。"); }
      chunks.push(value);
      onProgress(length);
    }
    return new Blob(chunks);
  } catch(err) {
    if(controller.signal.aborted)throw Error("网络超过一分钟没有传回模型数据，可点击重试。");
    throw err;
  } finally { clearTimeout(timer);reader?.releaseLock(); }
}
export async function loadDefaultModel(onProgress,id="rfdetr-l") {
  if (!globalThis.crypto?.subtle) throw Error("请在 HTTPS 或 localhost 打开工作台。");
  const registered=detectorCatalog.find(entry=>entry.id===id&&entry.root);
  if(!registered)throw Error("此模型尚无已核验的浏览器发布版本。");
  const ROOT=new URL(registered.root,import.meta.url),BYTES=registered.bytes;
  const manifestURL=new URL("manifest.json",ROOT).href,cacheName="drivecue-model:"+ROOT.href+registered.sha256;
  let cache;
  try { cache = await caches.open(cacheName); } catch { /* Private browsing may disable storage. */ }
  let meta;
  try {
    const cached = await cache?.match(manifestURL);
    if (cached) {meta = await cached.json();validate(meta,registered);}
  } catch { meta = null; }
  if (!meta) {
    const response = await fetch(manifestURL,{cache:"no-cache"});
    if (!response.ok) throw Error("无法取得默认模型清单（HTTP "+response.status+"）。");
    meta = await response.json();validate(meta,registered);
    try { await cache?.put(manifestURL,new Response(JSON.stringify(meta))); } catch {}
  }
  let completed = 0, downloaded = 0, persisted = Boolean(cache);
  const blocks = [];
  for (const part of meta.parts) {
    const url = new URL(part.file,ROOT).href;
    let blob;
    try {
      const stored = await cache?.match(url);
      if (stored) {
        const candidate = await stored.blob();
        if (await verifyPart(candidate,part)) blob = candidate;
        else await cache.delete(url);
      }
    } catch {}
    if (!blob) {
      const tick = n => onProgress(completed+n,BYTES,"下载模型");
      const local=["localhost","127.0.0.1"].includes(location.hostname);
      const remote=new URL(registered.root+part.file,assetHost).href;
      tick(0);
      if(registered.external && local){
        try{blob=await downloadPart(url,part,tick);}
        catch(err){if(!err.message.includes("HTTP 404"))throw err;blob=await downloadPart(remote,part,tick);}
      }else blob=await downloadPart(registered.external?remote:url,part,tick);
      if (!(await verifyPart(blob,part))) throw Error("下载不完整或分片指纹错误，请重试。");
      downloaded += blob.size;
      try { await cache?.put(url,new Response(blob)); } catch { persisted=false; }
    }
    blocks.push(blob);completed+=blob.size;
    onProgress(completed,BYTES,"校验模型");
  }
  onProgress(BYTES,BYTES,"正在初始化本机推理");
  const {loadDetector}=await import("./infer.js");
  const model=await loadDetector(new Blob([JSON.stringify(meta)]),new Blob(blocks));
  return {model,downloaded,persisted};
}
