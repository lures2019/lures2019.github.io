// Local Linux CI fixture. Bundle the production Worker and execute it in real workerd.
const path=require("node:path");
const {createRequire}=require("node:module");
const {randomBytes,pbkdf2Sync}=require("node:crypto");
const fs=require("node:fs");
const {tmpdir}=require("node:os");

(async()=>{
  const url=new URL(process.env.MINE_WORKER_TEST_URL);
  const password=process.env.MINE_EDGE_TEST_PASSWORD;
  if(url.hostname!=="127.0.0.1"||url.protocol!=="http:"||!url.port||!password)throw Error("Isolated loopback configuration required");
  const deps=createRequire(path.resolve(process.argv[2],"wrangler","package.json"));
  const {Miniflare,convertV4MiniflareOptions}=deps("miniflare"),{build}=deps("esbuild");
  const root=path.resolve(__dirname,".."),store=fs.mkdtempSync(path.join(tmpdir(),"mine-edge-workerd-"));
  console.log("Bundling production Worker entry and Durable Object classes");
  const bundle=await build({entryPoints:[path.join(root,"workspace-worker.mjs")],bundle:true,write:false,
    format:"esm",platform:"neutral",target:"es2022",external:["cloudflare:*","node:*"]});
  const salt=randomBytes(16).toString("hex"),digest=pbkdf2Sync(password,salt,100000,32,"sha256").toString("hex");
  const bindings={SITE_ORIGIN:url.origin,WORKSPACE_ACCOUNTS:JSON.stringify({driver:{role:"driver",salt,digest}})};
  console.log("Starting workerd directly with an isolated SQLite Durable Object");
  const options=convertV4MiniflareOptions({modules:true,script:bundle.outputFiles[0].text,compatibilityDate:"2026-11-10",
    host:url.hostname,port:Number(url.port),cf:false,bindings,durableObjects:{MINE_WORKSPACE:{className:"MineWorkspace",useSQLite:true}},
    durableObjectsPersist:store});
  const mf=new Miniflare(options);
  const stop=async()=>{await mf.dispose();process.exit(0);};
  process.once("SIGTERM",stop);process.once("SIGINT",stop);
  const ready=await mf.ready;console.log("Runtime listening on",ready.origin);
  const response=await mf.dispatchFetch(url.origin+"/api/health");
  console.log("Local production route health:",response.status);if(!response.ok)throw Error("Unhealthy route");
})().catch(err=>{console.error("Fixture failed:",err.message);process.exit(1);});
