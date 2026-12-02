// Run with a fresh loopback Worker and the static preview. All images and video are synthetic.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||"playwright-core");
const assert=require("node:assert/strict");
const base=process.env.MINE_TEST_URL,worker=process.env.MINE_WORKER_TEST_URL;
if(![base,worker].every(url=>new URL(url).hostname==="127.0.0.1"))throw Error("Isolated loopback services required");
const anchor="2021-04-15",at=anchor+"T05:03:02.000Z";

async function seed(page){
  return page.evaluate(async at=>{
    const db=await import("./workspace.js"),{detectorCatalog}=await import("./default-model.js");
    const model=detectorCatalog[0],canvas=document.createElement("canvas");canvas.width=160;canvas.height=90;
    const ctx=canvas.getContext("2d"),run=crypto.randomUUID();
    ctx.fillStyle="teal";ctx.fillRect(0,0,160,90);ctx.fillStyle="white";ctx.fillText(run,5,20);
    const grab=()=>new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg"));
    const photo=await grab(),additional=[];
    const stream=canvas.captureStream(10),sink=document.createElement("video");
    sink.muted=true;sink.srcObject=stream;document.body.append(sink);
    const starting=sink.play();ctx.fillRect(0,40,10,10);await starting;
    const rec=new MediaRecorder(stream,{mimeType:"video/webm;codecs=vp8"});
    const clip=new Promise(resolve=>{
      const chunks=[];rec.ondataavailable=e=>chunks.push(e.data);
      rec.onstop=()=>resolve(new Blob(chunks,{type:"video/webm"}));
    });
    rec.start(200);
    for(let i=0;i<10;i++){
      ctx.fillRect(2+i*5,50,5,5);
      if(i===3||i===8)additional.push(await grab());
      await new Promise(r=>setTimeout(r,150));
    }
    rec.stop();const video=await clip;stream.getTracks().forEach(t=>t.stop());sink.remove();
    async function hash(blob){
      const bytes=await crypto.subtle.digest("SHA-256",await blob.arrayBuffer());
      return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
    }
    const metadata={id:crypto.randomUUID(),monitorSession:crypto.randomUUID(),source:"device",camera:"合成测试摄像头",
      station:"QA-复核-"+run.slice(0,6),zone:"Asia/Shanghai",offsetMinutes:480,firstSeenAt:at,frameAt:at,triggeredAt:at,
      classes:[2,4],detections:[{classId:2,box:[2,3,24,25],score:.92},{classId:4,box:[40,30,65,50],score:.9}],
      modelSha256:model.sha256,threshold:model.threshold,width:160,height:90,photoSha256:await hash(photo),
      clipSha256:await hash(video),clipState:"complete",clipNote:"合成短片",durationMs:1500,clipStart:at,
      clipEnd:new Date(Date.parse(at)+1500).toISOString()};
    const form=new FormData(),kinds=["photo","frame-middle","frame-end"],times=[0,450,1200];
    metadata.frames=[];
    for(const [i,blob] of [photo,...additional].entries()){
      const kind=kinds[i];metadata.frames.push({kind,at:new Date(Date.parse(at)+times[i]).toISOString(),
        sha256:await hash(blob),bytes:blob.size,width:160,height:90});
      form.set(kind,blob,kind+".jpg");
    }
    form.set("metadata",JSON.stringify(metadata));form.set("clip",video,"test.webm");
    const event=await db.saveCameraEvent(form);metadata.id=crypto.randomUUID();form.set("metadata",JSON.stringify(metadata));
    const other=await db.saveCameraEvent(form);
    return {id:event.id,other:other.id,caseId:event.caseId,otherCase:other.caseId};
  },at);
}
async function openBoard(page){
  await page.click("nav [data-tab=analytics]");
  await page.click("[data-tab=reports]");
  await page.click("#openManagementReport");
  await page.getByLabel("统计周期").selectOption("day");
  await page.getByLabel("周期内日期").fill(anchor);
  await page.getByRole("button",{name:"刷新统计"}).click();
  await page.getByText(/^查看本期 .* 起原事件$/).click();
  await page.locator("[data-mg-event]").first().waitFor();
}
async function recordAction(page,action,note,extras={}){
  await page.selectOption("#action",action);await page.fill("#note",note);
  if(action==="confirm")await page.locator("#detail fieldset input[type=checkbox]").first().check();
  for(const [key,value] of Object.entries(extras))await page.fill("#"+key,value);
  await page.getByRole("button",{name:"保存处理记录"}).click();
  await page.locator("#detail ol").getByText(note,{exact:true}).waitFor();
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.EDGE_EXE||"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"});
  try{
    const errors=[];
    async function client(role,width){
      const ctx=await browser.newContext({serviceWorkers:"block",viewport:{width,height:820}});
      await ctx.route("**/*",async route=>{
        const url=route.request().url();
        if(url.startsWith(base+"/api/"))return route.fulfill({response:await route.fetch({url:url.replace(base,worker)})});
        if(url.startsWith(base+"/")||url.startsWith("blob:")||url.startsWith("data:"))return route.continue();
        return route.abort();
      });
      const page=await ctx.newPage();page.setDefaultTimeout(12000);page.on("pageerror",e=>errors.push(e.message));
      await page.goto(base+"/?site=local");
      await page.click("#openWorkspace");await page.fill("#workspaceUser",role);await page.fill("#workspacePassword","mine-trial-pass-local");
      await page.uncheck("#workspaceRemember");await page.click("#workspaceSignIn");await page.locator("#workspaceDialog").waitFor({state:"hidden"});
      return page;
    }
    const desktop=await client("safety",1360),mobile=await client("driver",360),second=await client("safety",390);
    const event=await seed(mobile);assert.equal(event.caseId,event.otherCase);assert.notEqual(event.id,event.other);
    for(const page of [desktop,mobile,second])await openBoard(page);
    const selector='[data-mg-event="'+event.id+'"]',dialog=desktop.locator("#eventReviewDialog"),driver=mobile.locator("#eventReviewDialog");
    await desktop.locator(selector).click();await mobile.locator(selector).click();
    await driver.getByText(/驾驶员可查看/).waitFor();assert.equal(await driver.locator("form").count(),0);
    await dialog.getByRole("button",{name:"查看原始抓拍"}).click();
    await desktop.waitForFunction(()=>document.querySelector("#eventReviewDialog img")?.naturalWidth===160);
    for(const title of ["过程抓拍","末段抓拍"]){
      await dialog.getByRole("button",{name:"查看"+title}).click();
      await dialog.getByRole("img",{name:new RegExp(title)}).waitFor();
      await dialog.getByText(new RegExp(title+" · .*北京时间")).waitFor();
    }
    await dialog.getByRole("button",{name:"查看原始短视频"}).click();
    await dialog.locator("video").evaluate(async video=>{video.muted=true;await video.play();});
    await desktop.waitForFunction(()=>document.querySelector("#eventReviewDialog video")?.currentTime>.05);
    await dialog.getByRole("button",{name:"收起原件"}).click();assert.equal(await dialog.locator("video,img").count(),0);
    const active=dialog.locator(".er-class:visible"),choose=id=>dialog.locator('[data-er-class="'+id+'"]').click();
    await choose(4);await active.locator("details summary").click();
    const supported=active.locator('option[value="supported"]');
    assert.equal(await supported.evaluate(n=>n.disabled),true,JSON.stringify({
      status:await dialog.locator(".er-state").textContent(),tab:await dialog.locator('[data-er-class="4"]').innerText(),
      option:await supported.evaluate(n=>n.outerHTML),errors
    }));
    await active.getByLabel("搜索路径").fill("CK-02");assert.equal(await active.getByLabel("核查路径",{exact:true}).locator("option").count(),2);
    await active.getByLabel("查找范围").selectOption("all");await active.getByLabel("搜索路径").fill("CK-04");
    assert.equal(await active.getByLabel("核查路径",{exact:true}).locator("option").count(),2);
    await choose(2);await active.getByLabel("类别结论",{exact:true}).selectOption("confirmed");
    const proof="核对当班行驶记录和车内过程画面，确认头侧设备。";await active.getByLabel("复核依据（必填）").fill(proof);
    // Cross-device save of a different class must retain the open draft.
    await second.locator(selector).click();const narrow=second.locator("#eventReviewDialog");
    await narrow.locator('[data-er-class="4"]').click();const narrowForm=narrow.locator(".er-class:visible");
    await narrowForm.getByLabel("类别结论",{exact:true}).selectOption("uncertain");
    await narrowForm.getByLabel("复核依据（必填）").fill("短片仍不足以排除说话，需核对后续录像。");
    await narrowForm.getByRole("button",{name:"保存类别结论"}).click();await narrow.locator(".er-state").getByText(/已保存/).waitFor();
    for(const p of [second,mobile]){
      assert.ok(await p.locator("#eventReviewDialog").evaluate(d=>d.clientWidth>=d.scrollWidth&&d.querySelector(".er-body").scrollWidth<=d.clientWidth));
    }
    await active.getByRole("button",{name:"保存类别结论"}).click();await dialog.locator(".er-state").getByText(/草稿已保留/).waitFor();
    assert.ok(await active.getByRole("button",{name:"保存类别结论"}).isDisabled());
    await dialog.getByRole("button",{name:"刷新当前结论"}).click();await dialog.locator(".er-state").getByText(/保留的草稿/).waitFor();
    assert.equal(await active.getByLabel("复核依据（必填）").inputValue(),proof);
    assert.match(await dialog.locator('[data-er-class="4"]').innerText(),/依据不足/);
    await active.getByRole("button",{name:"保存类别结论"}).click();await dialog.locator(".er-state").getByText(/已保存/).waitFor();
    await active.locator("details summary").click();await active.getByLabel("搜索路径").fill("CK-01");
    await active.getByLabel("核查路径",{exact:true}).selectOption("CK-01");await active.getByLabel("路径核实结果").selectOption("supported");
    await active.getByLabel("路径依据（必填）").fill("班次通信清单与外委交底记录的同一任务时段已核实。");
    await active.getByLabel("下一步安排（选填）").fill("运输班复验交底记录");
    await active.getByRole("button",{name:"保存路径核实"}).click();await dialog.locator(".er-state").getByText(/路径核实已保存/).waitFor();
    await dialog.getByRole("button",{name:"关闭",exact:true}).click();
    await desktop.locator(".mg-ranks").getByText("CK-01").waitFor();await desktop.waitForFunction(s=>document.activeElement===document.querySelector(s),selector);
    assert.match(await desktop.locator(".mg-figure").first().innerText(),/1\s*起/);
    assert.match(await desktop.locator("#mgPanel").innerText(),/仍有 1 起含待核或待补证类别/);
    await desktop.locator(selector).click();await dialog.getByRole("button",{name:"打开关联工单"}).click();
    await desktop.locator("#detail").filter({hasText:event.caseId}).waitFor();
    await recordAction(desktop,"confirm","核实工单的头侧设备框");
    await recordAction(desktop,"assign","运输班补充通信要求交底",{owner:"运输班",due:"2027-03-15"});
    await driver.getByRole("button",{name:"打开关联工单"}).click();
    await recordAction(mobile,"submit","完成交底并申请复验",{evidence:"当班交底签收单"});
    await narrow.getByRole("button",{name:"打开关联工单"}).click();
    await recordAction(second,"close","核对当班回执完成复验",{evidence:"次班抽查和责任人回执"});
    const persisted=await desktop.evaluate(async e=>{
      const db=await import("./workspace.js");
      return {thisReview:(await db.eventReview(e.id)).review,other:(await db.eventReview(e.other)).review,
        record:(await db.archiveInfo(e.id)).caseRecord};
    },event);
    assert.equal(persisted.thisReview.history.length,3);assert.deepEqual(persisted.other.history,[]);assert.equal(persisted.record.status,"closed");
    await desktop.click("[data-tab=analytics]");await desktop.locator(selector).click();
    await choose(2);await active.getByLabel("类别结论",{exact:true}).selectOption("excluded");
    await active.getByText(/改判将撤下/).waitFor();
    await active.getByLabel("复核依据（必填）").fill("新补发的调度回执证明当时为获准通信，复核后排除。");
    await active.getByRole("button",{name:"保存类别结论"}).click();
    await dialog.locator(".er-current:visible").getByText(/新补发/).waitFor();
    await choose(4);await active.getByLabel("类别结论",{exact:true}).selectOption("pending");
    await active.getByLabel("复核依据（必填）").fill("已收到新片段，交由次班重新复核。");
    await active.getByRole("button",{name:"保存类别结论"}).click();
    await dialog.locator(".er-current:visible").getByText(/已收到新片段/).waitFor();
    const revised=await desktop.evaluate(async id=>(await(await import("./workspace.js")).eventReview(id)).review,event.id);
    assert.deepEqual(revised.classes.map(c=>c.status),["excluded","pending"]);
    assert.deepEqual(revised.paths,[]);assert.equal(revised.history.length,5);
    await dialog.getByRole("button",{name:"查看原始抓拍"}).click();await dialog.locator("img").waitFor();
    const staleUrl=await dialog.locator("img").getAttribute("src");
    await desktop.evaluate(async()=>{
      await(await import("./workspace.js")).signOut();
      window.dispatchEvent(new Event("mine-session-changed"));
    });
    await dialog.waitFor({state:"detached"});assert.equal(await desktop.evaluate(url=>fetch(url).then(()=>true,()=>false),staleUrl),false);
    assert.deepEqual(errors,[]);
    console.log("PASS real loopback Worker and browser: evidence photo/video, dual-role and narrow screen, 2 events / 1 case, conflict and retained draft, path and report, assignment / driver submission / safety acceptance, logout media cleanup.");
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
