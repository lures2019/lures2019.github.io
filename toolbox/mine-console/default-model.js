// Retrieve the frozen deployment graph in independently verifiable blocks.
// Caching each completed block allows retries without fetching the earlier blocks again.
const ROOT = new URL("./model/", import.meta.url);
const GRAPH = "9ecff721e93f93c683124400c09b0ef289dbd1ab1db0eb94d61dc788c857a754";
const BYTES = 116021395;
const BLOCK = 40 * 1024 * 1024;
const manifestURL = new URL("manifest.json", ROOT).href;
const cacheName = "drivecue-model:" + ROOT.href + GRAPH;

function validate(meta) {
  if (meta.sha256 !== GRAPH || meta.bytes !== BYTES || !Array.isArray(meta.parts) ||
      meta.parts.length !== 3 || meta.parts.some((part, i) =>
        part.file !== "drivecue-" + (i + 1) + ".bin" || part.bytes !== Math.min(BLOCK, BYTES - i * BLOCK) ||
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
    const response = await fetch(url,{cache:"no-store",signal:controller.signal});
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
export async function loadDefaultModel(onProgress) {
  if (!globalThis.crypto?.subtle) throw Error("请在 HTTPS 或 localhost 打开工作台。");
  let cache;
  try { cache = await caches.open(cacheName); } catch { /* Private browsing may disable storage. */ }
  let meta;
  try {
    const cached = await cache?.match(manifestURL);
    if (cached) {meta = await cached.json();validate(meta);}
  } catch { meta = null; }
  if (!meta) {
    const response = await fetch(manifestURL,{cache:"no-cache"});
    if (!response.ok) throw Error("无法取得默认模型清单（HTTP "+response.status+"）。");
    meta = await response.json();validate(meta);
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
      tick(0);blob = await downloadPart(url,part,tick);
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
