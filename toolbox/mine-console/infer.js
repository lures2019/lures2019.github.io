// Fixed-shape CPU/WASM inference. The model and images never leave this device.
const CLASS_KEYS = ["cigarette", "device_low", "device_head", "earphone", "yawn"];
// Freeze the verified deployment artifact; a replacement model needs a reviewed version update.
const REGISTERED_GRAPH = "9ecff721e93f93c683124400c09b0ef289dbd1ab1db0eb94d61dc788c857a754";
const REGISTERED_CHECKPOINT = "9db9e9268e82a3c39842bcdf8987d5955a53bd01e51503ec70a34ff1bac21093";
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

async function loadLocal(manifestFile, onnxFile) {
  if (busy) throw new Error("请等待当前识别或模型载入完成。");
  if (!manifestFile || !onnxFile) throw new Error("请选择 model.json 和配套的 ONNX 文件。");
  busy = true;
  try {
    if (manifestFile.size > 65536) throw new Error("模型说明文件过大。");
    const meta = JSON.parse(await manifestFile.text());
    if (meta.schema !== "drivecue-onnx-1" || meta.name !== "RF-DETR-S L / Aboth · seed 17" ||
        meta.checkpoint_sha256 !== REGISTERED_CHECKPOINT || meta.size !== 640 ||
        meta.threshold !== .21 || JSON.stringify(meta.classes) !== JSON.stringify(CLASS_KEYS) ||
        meta.sha256 !== REGISTERED_GRAPH || meta.bytes !== onnxFile.size ||
        onnxFile.size < 1024 || onnxFile.size > 250 * 1024 * 1024) {
      throw new Error("模型说明、类别、工作阈值或文件大小与试点协议不符。");
    }
    if (!globalThis.crypto?.subtle) throw new Error("模型校验需要 HTTPS 或本机 localhost。");
    const data = await onnxFile.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", data);
    const actual = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
    if (actual !== meta.sha256) throw new Error("模型文件指纹不匹配，请重新选择配套文件。");
    if (active?.meta.sha256 === actual) return { ...active.meta };
    const ort = await ortRuntime();
    if (active) { await active.session.release(); active = null; }
    const session = await ort.InferenceSession.create(new Uint8Array(data), {
      executionProviders: ["wasm"], graphOptimizationLevel: "all",
    });
    if (session.inputNames.join(",") !== "rgb" || session.outputNames.join(",") !== "boxes,scores,labels") {
      await session.release();
      throw new Error("模型输入输出接口不匹配。");
    }
    active = { meta, session };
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

async function detectLocal(bitmap) {
  if (!active) throw new Error("请先等默认模型准备完成。");
  if (busy) throw new Error("请等待当前识别或模型载入完成。");
  const w=bitmap.width, h=bitmap.height;
  if (!(w>0 && h>0 && w*h<=16000000 && w<=16384 && h<=16384)) throw new Error("图片过大或无效，请选择不超过1600万像素的画面。");
  busy = true;
  let input, result;
  try {
    const canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(w,h) : document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d", {willReadFrequently:true});
    ctx.drawImage(bitmap,0,0);
    const {data,nw,nh,left,top} = letterboxRGB(ctx.getImageData(0,0,w,h).data,w,h);
    canvas.width = canvas.height = 1;
    const ort = await ortRuntime();
    input = new ort.Tensor("uint8", data, [1,3,640,640]);
    result = await active.session.run({rgb:input});
    const detections=[];
    for (let i=0; i<result.scores.data.length; i++) {
      const classId = Number(result.labels.data[i]), score = result.scores.data[i];
      if (classId<0 || classId>=5 || !(score>=active.meta.threshold)) continue;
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

export function loadDetector(manifestFile, onnxFile) {
  return useWorker() ? remote("load",[manifestFile,onnxFile]) : loadLocal(manifestFile,onnxFile);
}

export async function detectImage(bitmap) {
  if (!useWorker()) return detectLocal(bitmap);
  // Keep the original bitmap available for displaying the boxes in the UI.
  const clone = await createImageBitmap(bitmap);
  try { return await remote("detect",[clone],[clone]); }
  finally { clone.close(); }
}

if (typeof DedicatedWorkerGlobalScope !== "undefined" && self instanceof DedicatedWorkerGlobalScope) {
  self.onmessage = async ({data}) => {
    const {id,command,args} = data;
    try {
      const value = command === "load" ? await loadLocal(...args) : await detectLocal(args[0]);
      self.postMessage({id,value});
    } catch (error) {
      self.postMessage({id,error:String(error?.message ?? error)});
    } finally {
      if (command === "detect") args[0].close();
    }
  };
}
