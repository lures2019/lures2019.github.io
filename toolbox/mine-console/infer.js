// Fixed-shape CPU/WASM inference. The model and images never leave this device.
const CLASS_KEYS = ["cigarette", "device_low", "device_head", "earphone", "yawn"];
import {detectorCatalog} from "./default-model.js";
import {IMAGE_LIMITS} from "./image-input.js";
let active = null;
let runtime = null;
let busy = false;
const vendorRoot = new URL("./vendor/", import.meta.url).href;

async function ortRuntime() {
  if (!runtime) {
    runtime = await import("./vendor/ort.wasm.min.mjs");
    runtime.env.wasm.wasmPaths = vendorRoot;
    runtime.env.wasm.numThreads = 1;  // GitHub Pages does not require COOP/COEP.
    runtime.env.wasm.proxy = false;
  }
  return runtime;
}

async function openSession(data) {
  const ort=await ortRuntime();
  const session=await ort.InferenceSession.create(new Uint8Array(data),{executionProviders:["wasm"],graphOptimizationLevel:"all"});
  if(session.inputNames.join(",")!=="rgb"||session.outputNames.join(",")!=="boxes,scores,labels"){
    await session.release();
    throw Error("模型输入输出接口不匹配。");
  }
  return session;
}

async function loadLocal(manifestFile, onnxFile, androidCamera=false) {
  if (busy) throw new Error("请等待当前识别或模型载入完成。");
  if (!manifestFile || !onnxFile) throw new Error("请选择 model.json 和配套的 ONNX 文件。");
  busy = true;
  try {
    if (manifestFile.size > 65536) throw new Error("模型说明文件过大。");
    const meta = JSON.parse(await manifestFile.text());
    const entry=detectorCatalog.find(option=>option.sha256 && option.sha256===meta.sha256);
    if (!entry || meta.schema !== entry.schema || meta.name !== entry.name ||
        meta.checkpoint_sha256 !== entry.checkpoint || meta.size !== 640 ||
        meta.threshold !== entry.threshold || JSON.stringify(meta.classes) !== JSON.stringify(CLASS_KEYS) ||
        meta.bytes !== entry.bytes || meta.bytes !== onnxFile.size ||
        onnxFile.size < 1024 || onnxFile.size > 250 * 1024 * 1024) {
      throw new Error("模型说明、类别、工作阈值或文件大小与试点协议不符。");
    }
    if (!globalThis.crypto?.subtle) throw new Error("模型校验需要 HTTPS 或本机 localhost。");
    const data = await onnxFile.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", data);
    const actual = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
    if (actual !== meta.sha256) throw new Error("模型文件指纹不匹配，请重新选择配套文件。");
    if (active?.meta.sha256 === actual) return { ...active.meta };
    if (active) { await active.session?.release(); active = null; }
    const deferred=androidCamera && actual===detectorCatalog[0].sha256;
    active = {meta,session:deferred?null:await openSession(data),file:deferred?onnxFile:null};
    return { ...meta };
  } finally { busy = false; }
}

function evenRound(x) {
  const base = Math.floor(x);
  return x - base === .5 ? base + base % 2 : Math.round(x);
}

// Match Pillow RGB bilinear downsampling, including the enlarged support of its
// anti-aliasing kernel, quantized weights and rounding after each separable pass.
const FIX = 2 ** 22;
function taps(src, dst) {
  const scale = src / dst, support = Math.max(1, scale);
  return Array.from({length:dst}, (_, i) => {
    const center = (i + .5) * scale;
    const start = Math.max(0, Math.floor(center - support + .5));
    const stop = Math.min(src, Math.floor(center + support + .5));
    const w = Array.from({length:stop-start}, (_, j) => Math.max(0, 1 - Math.abs((start+j+.5-center)/support)));
    const sum = w.reduce((a,b) => a+b, 0);
    return {start, weights:w.map(x => Math.floor(.5 + x/sum*FIX))};
  });
}

export function letterboxRGB(rgba, w, h) {
  const size = 640, scale = Math.min(size/w, size/h);
  const nw = Math.max(1,evenRound(w*scale)), nh = Math.max(1,evenRound(h*scale));
  const left = Math.floor((size-nw)/2), top = Math.floor((size-nh)/2);
  const horiz = taps(w,nw), vert = taps(h,nh);
  const tmp = new Uint8Array(h*nw*3), data = new Uint8Array(3*size*size);
  for (let y=0; y<h; y++) {
    for (let x=0; x<nw; x++) {
      const {start, weights} = horiz[x];
      for (let c=0;c<3;c++) {
        let sum = FIX/2;
        for (let j=0;j<weights.length;j++) sum += weights[j]*rgba[(y*w + start+j)*4+c];
        tmp[(y*nw+x)*3+c] = Math.min(255, Math.floor(sum/FIX));
      }
    }
  }
  data.fill(114);
  for (let y=0; y<nh; y++) {
    const {start,weights} = vert[y];
    for (let x=0; x<nw; x++) for (let c=0; c<3; c++) {
      let sum = FIX/2;
      for (let j=0;j<weights.length;j++) sum += weights[j]*tmp[((start+j)*nw+x)*3+c];
      data[c*size*size+(y+top)*size+x+left] = Math.min(255,Math.floor(sum/FIX));
    }
  }
  return { data, nw, nh, left, top };
}

function prepareLocal(bitmap) {
  const w=bitmap.width, h=bitmap.height;
  if (!(w>0 && h>0 && w*h<=IMAGE_LIMITS.workPixels && Math.max(w,h)<=IMAGE_LIMITS.workSide)) throw new Error("推理画面无效，请通过图像入口重新选择以完成等比预缩。");
  const canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(w,h) : document.createElement("canvas");
  canvas.width=w; canvas.height=h;
  try {
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    ctx.drawImage(bitmap,0,0);
    return letterboxRGB(ctx.getImageData(0,0,w,h).data,w,h);
  } finally {canvas.width=canvas.height=1;}
}

async function detectLocal(bitmap, threshold) {
  if (!active) throw new Error("请先等默认模型准备完成。");
  if (busy) throw new Error("请等待当前识别或模型载入完成。");
  const cutoff = threshold ?? active.meta.threshold;
  if (!Number.isFinite(cutoff) || cutoff < 0.01 || cutoff > 1) throw Error("置信度阈值超出范围。");
  const w=bitmap.width, h=bitmap.height;
  busy = true;
  let input, result;
  try {
    if(!active.session)active.session=await openSession(await active.file.arrayBuffer());
    const {data,nw,nh,left,top} = prepareLocal(bitmap);
    const ort = await ortRuntime();
    input = new ort.Tensor("uint8", data, [1,3,640,640]);
    result = await active.session.run({rgb:input});
    const detections=[];
    for (let i=0; i<result.scores.data.length; i++) {
      const classId = Number(result.labels.data[i]), score = result.scores.data[i];
      if (classId<0 || classId>=5 || !(score>=cutoff)) continue;
      const coords = result.boxes.data.subarray(i*4,i*4+4);
      const box = Array.from(coords,(v,j) => j%2
        ? Math.min(h, Math.max(0,(v-top)*h/nh)) : Math.min(w,Math.max(0,(v-left)*w/nw)));
      if (box.every(Number.isFinite) && box[2]>box[0] && box[3]>box[1]) detections.push({classId,score,box});
    }
    return detections;
  } finally {
    input?.dispose();
    if (result) Object.values(result).forEach(tensor => tensor.dispose());
    busy = false;
  }
}

let worker;
let sequence = 0;
const requests = new Map();

function useWorker() {
  return typeof window !== "undefined" && typeof Worker !== "undefined" &&
    typeof OffscreenCanvas !== "undefined" && typeof createImageBitmap === "function";
}

function remote(command, args, transfer = []) {
  if (!worker) {
    worker = new Worker(new URL("./infer.js", import.meta.url), {type:"module",name:"drivecue-inference"});
    worker.onmessage = ({data}) => {
      const request = requests.get(data.id);
      if (!request) return;
      requests.delete(data.id);
      if (data.error) request.reject(new Error(data.error)); else request.resolve(data.value);
    };
    worker.onerror = () => {
      for (const request of requests.values()) request.reject(new Error("设备推理线程已停止。请重新载入模型，或在内存更大的设备复核。"));
      requests.clear();
      worker?.terminate();
      worker = null;
    };
  }
  return new Promise((resolve,reject) => {
    const id = ++sequence;
    requests.set(id,{resolve,reject});
    try { worker.postMessage({id,command,args},transfer); }
    catch (error) { requests.delete(id); reject(error); }
  });
}

let nativeWeights;
export function androidModelBlob(sha){return nativeWeights?.sha===sha?nativeWeights.file:null;}
export async function loadDetector(manifestFile, onnxFile) {
  const apk=/\bMineConsoleAndroid\//.test(navigator.userAgent);
  const args=[manifestFile,onnxFile,apk];
  const meta=await (useWorker() ? remote("load",args) : loadLocal(...args));
  nativeWeights=meta.sha256===detectorCatalog[0].sha256 && apk
    ? {sha:meta.sha256,file:onnxFile} : null;
  return meta;
}

async function onBitmap(command,bitmap,threshold) {
  if (!useWorker()) return command==="prepare"?prepareLocal(bitmap):detectLocal(bitmap,threshold);
  // Keep the original bitmap available for displaying the boxes in the UI.
  const clone = await createImageBitmap(bitmap);
  try { return await remote(command,[clone,threshold],[clone]); }
  finally { clone.close(); }
}
export const detectImage=(bitmap,threshold)=>onBitmap("detect",bitmap,threshold);
export const prepareCameraTensor=bitmap=>onBitmap("prepare",bitmap);
async function releasePhotoSession(sha){
  if(busy||active?.meta.sha256!==sha||!active.file||!active.session)return;
  const session=active.session;active.session=null;
  await session.release();
}
export const releasePhotoEngine=sha=>useWorker()?remote("idle",[sha]):releasePhotoSession(sha);

if (typeof DedicatedWorkerGlobalScope !== "undefined" && self instanceof DedicatedWorkerGlobalScope) {
  self.onmessage = async ({data}) => {
    const {id,command,args} = data;
    try {
      const value = command === "load" ? await loadLocal(...args) : command==="idle"?await releasePhotoSession(args[0]):
        command==="prepare"?prepareLocal(args[0]):await detectLocal(args[0],args[1]);
      self.postMessage({id,value},command==="prepare"?[value.data.buffer]:[]);
    } catch (error) {
      self.postMessage({id,error:String(error?.message ?? error)});
    } finally {
      if (command === "detect"||command==="prepare") args[0].close();
    }
  };
}
