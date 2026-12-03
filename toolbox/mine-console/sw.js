const PREFIX = "mine-console-"+new URL(self.registration.scope).pathname+"-";
const CACHE = PREFIX+"20261202-r26";
const shell = ["./","./index.html","./guide/","./guide/index.html","./app.js","./paths.js","./infer.js","./default-model.js","./store.js","./worklists.js","./app.css","./risk-tree.js","./risk-tree.css","./risk-catalog.js","./dashboard.js","./dashboard.css","./workspace.js","./camera.js","./camera-evidence.js","./image-input.js","./mine-night.webp","./haul-truck.webp","./manifest.webmanifest","./icon192.png","./icon512.png"];
shell.push("./guide/training-cover.webp","./guide/training.js");
shell.push("./analytics.js","./analytics.css","./vendor/echarts.min.js","./vendor/LICENSE-echarts.txt","./vendor/NOTICE-echarts.txt");
shell.push("./video-review.js","./video-ledger.js","./video-fingerprint.js","./vendor/sha256.min.js","./vendor/LICENSE-js-sha256.txt");
shell.push("./field-ui.css","./mobile-field.css","./field-theme.css","./field-routes-data.js","./field-routes.js");
shell.push("./baseline-models.js","./archive-directory.js","./event-archive.js","./vendor/fflate-zip.js","./vendor/LICENSE-fflate.txt");
shell.push("./management-panel.js","./management.css","./event-review.js","./event-review.css","./management-metrics.js");
const runtime = ["./vendor/ort.wasm.min.mjs","./vendor/ort-wasm-simd-threaded.mjs","./vendor/ort-wasm-simd-threaded.wasm"];
function typed(response,url){
 const type=url.endsWith(".mjs")?"text/javascript":url.endsWith(".wasm")?"application/wasm":null;
 if(!type||!response.ok||response.headers.get("content-type")?.split(";")[0]===type)return response;
 const headers=new Headers(response.headers);headers.set("Content-Type",type);
 return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
}
self.addEventListener("message",event=>{
 if(event.data!=="prepare-runtime"||!event.ports[0])return;
 event.waitUntil((async()=>{try{const c=await caches.open(CACHE);await c.addAll(runtime);event.ports[0].postMessage("ok")}catch{event.ports[0].postMessage("error")}})());
});
self.addEventListener("install", event=>event.waitUntil(caches.open(CACHE).then(c=>c.addAll(shell.map(path=>new Request(new URL(path,self.registration.scope),{cache:"reload"}))))));
self.addEventListener("activate", event=>event.waitUntil((async()=>{
 const keys=await caches.keys();
 // These releases shipped the same runtime files.
 const previous=["r25","r24","r23","r22","r21","r20","r19","r18","r17","r16","r15","r14","r13","r12","r11","r10","r9"].map(version=>PREFIX+"20261202-"+version).find(k=>keys.includes(k));
 if(previous){
  const from=await caches.open(previous), to=await caches.open(CACHE);
  for(const path of runtime){
   const req=new Request(new URL(path,self.registration.scope));
   const res=await from.match(req);
   if(res?.ok)await to.put(req,res);
  }
 }
 await Promise.all(keys.filter(k=>k.startsWith(PREFIX)&&k!==CACHE).map(k=>caches.delete(k)));
 await self.clients.claim();
})()));
self.addEventListener("fetch", event=>{
 let req=event.request;
 const url=new URL(req.url),scope=self.registration.scope;
 if(req.method!=="GET"||!req.url.startsWith(scope))return;
 if(url.search){
  // Navigation options are read by the page. The same static HTML serves all of them.
  if(req.mode!=="navigate")return;
  const page=url.pathname.slice(new URL(scope).pathname.length);
  if(!["","index.html","guide/","guide/index.html"].includes(page))return;
  url.search="";
  req=new Request(url.href);
 }
 const rel=req.url.slice(scope.length);
 if(!shell.includes("./"+rel)&&!/^vendor\/ort[\w.-]+\.(wasm|mjs)$/.test(rel))return;
 event.respondWith((async()=>{let c;
 try{c=await caches.open(CACHE);const cached=await c.match(req);if(cached)return typed(cached,url.pathname)}catch{}
 const res=await fetch(req);if(c&&res.ok&&res.type==="basic"){try{await c.put(req,res.clone())}catch{}}return typed(res,url.pathname)})());
});
