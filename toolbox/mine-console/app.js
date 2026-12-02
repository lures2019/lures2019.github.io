import * as db from "./workspace.js";
import {detectorCatalog} from "./default-model.js";
import {mountCamera} from "./camera.js";
import {mountVideoReview} from "./video-review.js";
import {evidencePanel,releaseEvidenceView,sendPending} from "./camera-evidence.js";
import {fieldRoutes} from "./field-routes-data.js";
import {renderDashboard} from "./dashboard.js";
import {mountManagement} from "./management-panel.js";
import {renderAnalytics} from "./analytics.js";
import {worklist,periodReport,scopes} from "./worklists.js";
import {branches,names,fieldLabels,fieldProfile as profile} from "./paths.js";
import {mountArchiveDirectory} from "./archive-directory.js";
const $=id=>document.getElementById(id);
const androidVersion=navigator.userAgent.match(/\bMineConsoleAndroid\/(\d+(?:\.\d+)*)/)?.[1];
const inAndroidApp=Boolean(androidVersion);
const refreshArchiveDirectory=mountArchiveDirectory();
const mode="field";
const management=mountManagement($("mgPanel"),{onLogin:openWorkspace,onEvent:showEvent,onCase:goToCase});
async function goToCase(caseId){
 await refresh();
 const record=rows.find(r=>r.id===caseId);
 if(record)focusCase(record);else info("当前账户未找到对应工单，请刷新工作组。");
}
async function showEvent(id){
 const {openEventReview}=await import("./event-review.js");
 await openEventReview(id,{onCase:goToCase,onSave:()=>{if(tab==="analytics")management.refresh();}});
}
window.addEventListener("mine-review-event",e=>perform(()=>showEvent(e.detail)));
when("openManagementReport","click",()=>{displayTab("analytics");$("mgPanel").scrollIntoView({block:"start"});});
let tab="overview", rows=[], active=null, branch="ALL", model=null, photo=null;
let inputsLocked=false, noticeTimer, cameraController,videoReview;
function el(tag,text,cls){const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n}
function btn(text,action,cls="secondary"){const n=el("button",text,cls);n.type="button";n.addEventListener("click",()=>perform(action));return n}
function info(message){$("notice").textContent=message;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>{$("notice").textContent=""},6500)}
async function perform(fn){try{await fn()}catch(err){info(err.message||String(err))}}
function when(id,event,fn){$(id).addEventListener(event,e=>perform(()=>fn(e)))}
function date(v){return new Date(v).toLocaleString("zh-CN",{hour12:false})}
function modeLabel(){return db.account()?"工作组台账":"本机台账"}
function displayModel(value){const [name,sha]=(value||"").split(" @");return detectorCatalog.find(entry=>entry.sha256===sha)?.label||name||"尚未加载";}
function equipment(){return {platform:inAndroidApp?"矿安循迹 Android / "+androidVersion:"矿安循迹 Web",workspace:mode,storage:db.account()?"工作组":inAndroidApp?"本机应用":"本机浏览器",runtime:"ONNX Runtime Web 1.22.0 · WASM",model:model?displayModel(model.name+" @"+model.sha256):"尚未加载",modelSha256:model?.sha256||null,threshold:model?.threshold??null,geometry:"640 × 640 · 等比填边",profile:"核对原图和当班记录。证据不足时，标为「待补证」。",network:navigator.onLine?"设备报告联网":"设备报告离线",recordUnit:"每张去重图片，不等于独立行为事件"}}
function showEquipment(){
  const a=equipment();
  const pick=$("pickDetector");
  const fields=[["检测器",a.model],["工作阈值",a.threshold??"加载后显示"],["输入规格",a.geometry],
    ["图片推理端",a.runtime],["保存位置",a.storage],["复核方法",a.profile]];
  $("equipment").replaceChildren(...fields.map(([label,value])=>{
    const row=el("div"),dd=el("dd");dd.append(el("span",String(value),"device-value"));
    if(label==="检测器"){dd.className="detector-value";dd.append(pick);}
    row.append(el("dt",label),dd);return row;
  }));
}
when("exportEquipment","click",()=>download("矿安循迹-本机配置.json",equipment()));
if(inAndroidApp){
 $("offline").textContent="打开检测，准备离线模型";
 $("offlineState").textContent="计算组件已随应用安装。首次联网加载所选模型，看到「模型已缓存」后，可断网试测一张。";
}
when("offline","click",async()=>{const target=$("offlineState");if(inAndroidApp){displayTab("capture");$("modelChoice").scrollIntoView({block:"center"});return}if(!("serviceWorker" in navigator)){target.textContent="当前环境不支持离线缓存，请使用本机解压版。";return}
 $("offline").disabled=true;target.textContent="正在准备离线计算组件…";try{const reg=await navigator.serviceWorker.getRegistration("./");if(!reg?.active)throw Error("请稍候刷新，再准备离线组件。");const channel=new MessageChannel();
 await new Promise((resolve,reject)=>{const t=setTimeout(()=>{channel.port1.close();reject(Error("网络超时，请联网重试。"))},90000);channel.port1.onmessage=e=>{clearTimeout(t);channel.port1.close();e.data==="ok"?resolve():reject(Error("缓存写入失败，请检查网络和可用空间。"))};reg.active.postMessage("prepare-runtime",[channel.port2])});
 target.textContent="计算组件已就绪。请联网完成一次默认模型加载，再断网试测一张。"}catch(e){target.textContent=e.message}finally{$("offline").disabled=false}});
function recordTitle(r){return [...new Set(r.detections.map(d=>names[d.classId]))].join("、")||"当前阈值下无候选框"}
function candidateLabel(record,index){return "#"+(index+1)+" "+names[record.detections[index].classId]}
function confirmedBoxes(record,event){
 if(event.action!=="confirm")return "";
 const indices=(event.findingIndices||[]).filter(i=>Number.isInteger(i)&&record.detections[i]);
 return indices.length?"本次人工确认："+indices.map(i=>candidateLabel(record,i)).join("、"):"本次未记录具体确认框号";
}
function download(name,payload){const a=el("a");const u=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:"application/json"}));a.href=u;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(u),1000)}
async function digest(blob){
 const {IMAGE_LIMITS}=await import("./image-input.js");
 if(!blob.size||blob.size>IMAGE_LIMITS.bytes)throw Error("请选择 64 MiB 以内的 JPEG、PNG 或 WebP。");
 return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",await blob.arrayBuffer())),v=>v.toString(16).padStart(2,"0")).join("");
}
function displayTab(value){if(inputsLocked && value!=="capture"){info(videoReview?.busy()?"请先完成或取消录像分析，再切换页面。":"正在处理图片，完成后即可切换。");return}if(tab==="cases" && value!=="cases")analyticsOrigin=null;if(value!=="capture"){cameraController?.stop();$("videoPlayer").pause();}tab=value;for(const s of ["overview","capture","cases","map","analytics","reports"])$(s).hidden=value!==s;
 if(value==="analytics"){renderAnalytics(rows,mode,focusCase,modeLabel());management.refresh();}
 if(value==="capture" && mode==="field")ensureDefault();
 if(value==="map")renderMap();
 document.querySelectorAll("[data-tab]").forEach(b=>{if(b.dataset.tab===value)b.setAttribute("aria-current","page");else b.removeAttribute("aria-current")});window.scrollTo(0,0)}
document.querySelectorAll("[data-tab],[data-go]").forEach(b=>b.addEventListener("click",()=>displayTab(b.dataset.tab||b.dataset.go)));
if(inAndroidApp)window.mineConsoleBack=()=>{
 const dialog=Array.from(document.querySelectorAll("dialog[open]")).pop();
 if(dialog){dialog.close();return true}
 if(tab==="cases" && $("cases").dataset.pane==="detail" && (caseOnPhone()||analyticsOrigin)){backToCaseList();return true}
 if(tab==="overview")return false;
 displayTab(tab==="reports"?"analytics":"overview");
 return true;
};
let workScope="all", workPage=1,driverScope="all";
let analyticsOrigin=null;
const caseOnPhone=()=>matchMedia("(max-width:760px)").matches;
function backToCaseList(){
 const source=analyticsOrigin;analyticsOrigin=null;
 if(source && source.account===db.account()){
   displayTab("analytics");source.restore();return;
 }
 $("cases").dataset.pane="list";
 const origin=Array.from($("caseList").querySelectorAll("[data-case-id]")).find(node=>node.dataset.caseId===active)||$("caseQueueTitle");
 origin.focus({preventScroll:true});origin.scrollIntoView({block:"center"});
}
document.querySelector('nav [data-tab="cases"]').addEventListener("click",()=>{
 analyticsOrigin=null;$("cases").dataset.pane="list";renderCases();
});
function resetWorkFilters(){workScope=driverScope="all";workPage=1;$("statusFilter").value="";$("caseQuery").value=""}
function currentWorklist(){
 const member=db.account();
 let available=rows;
 if(member?.role==="driver"&&driverScope==="appeals")available=rows.filter(r=>r.history.some(h=>h.actor===member.name&&h.action==="appeal"));
 if(member?.role==="driver"&&driverScope==="statement")
   available=rows.filter(r=>["pending","uncertain"].includes(r.status)&&!r.history.some(h=>h.actor===member.name&&h.action==="comment"));
 return worklist(available,{scope:workScope,status:$("statusFilter").value,query:$("caseQuery").value,page:workPage,pageSize:Number($("casePageSize").value)});
}
function focusCase(r,restoreAnalytics){
 analyticsOrigin=typeof restoreAnalytics==="function"?{restore:restoreAnalytics,account:db.account()}:null;
 active=r.id;
 if(tab!=="cases"||!currentWorklist().visible.some(item=>item.id===r.id)){
  resetWorkFilters();
  const list=currentWorklist(),index=rows.findIndex(x=>x.id===r.id);
  workPage=Math.floor(Math.max(0,index)/list.pageSize)+1;
 }
 renderCases();displayTab("cases");$("cases").dataset.pane="detail";
 $("detail").focus({preventScroll:true});if(caseOnPhone())$("detail").scrollIntoView({block:"start"})
}
function entry(r){
 const b=btn("",()=>focusCase(r),"entry"+(r.id===active?" selected":""));b.dataset.caseId=r.id;
 if(r.id===active)b.setAttribute("aria-current","true");
 b.append(el("b",recordTitle(r)),el("span",db.STATUS_LABELS[r.status],"pill "+r.status),el("small",date(r.createdAt)+" · "+r.id.slice(0,8)));return b;
}
let refreshTicket=0,lastShownTicket=0;
async function refresh(){
 const ticket=++refreshTicket,session=db.account();
 let records;
 try{records=await db.listCases(mode);}
 catch(error){
   if(!session||!error.workspaceUnavailable||inputsLocked)throw error;
   if(session!==db.account()||ticket!==refreshTicket)return;
   await switchToLocalLedger("工作组未连通，已打开本机台账。");
   return;
 }
 if(session!==db.account()||ticket<lastShownTicket)return;
 lastShownTicket=ticket;
 presentRecords(records);
}
function presentRecords(records){
 rows=records;if(!rows.some(r=>r.id===active))active=rows[0]?.id||null;
 const s=db.stats(rows);
 $("scopeTag").textContent=modeLabel();
 $("scopeExplain").textContent="查看待复核线索、近期工单与处置进度。";
 $("reportMode").textContent=modeLabel();$("reportStats").textContent=s.total+" 条记录，"+s.boxes+" 个候选框，"+s.rectificationClosed+" 条整改已复验通过。";updatePeriodPreview();
 $("kpis").replaceChildren(...[["已登记图片",s.total],["待复核",s.statusCounts.pending],["待补证",s.statusCounts.uncertain],["整改已闭环",s.rectificationClosed]].map(([k,v])=>{const d=el("div",null,"kpi");d.append(el("span",k),el("strong",String(v)));return d}));
 renderDashboard(s,names);
 if(tab==="analytics")renderAnalytics(rows,mode,focusCase,modeLabel());
 $("latest").replaceChildren(...(rows.length?rows.slice(0,3).map(entry):[el("p","当前台账还没有记录。")]));$("deadlineState").textContent="整改中 "+s.statusCounts.assigned+" 条　·　待复验 "+s.statusCounts.submitted+" 条　·　已过期限 "+s.overdue+" 条";renderCases();showEquipment();
}
when("primary","click",()=>displayTab("cases"));
function startDetection(){displayTab("capture")}
when("startDetection","click",startDetection);
when("pickDetector","click",()=>{displayTab("capture");$("detectorTitle").focus();$("detectorTitle").scrollIntoView({block:"center"});});
for(const [key,v] of Object.entries(db.STATUS_LABELS))$("statusFilter").append(new Option(v,key));
function newWorkSearch(){workPage=1;analyticsOrigin=null;$("cases").dataset.pane="list";renderCases()}
when("statusFilter","change",newWorkSearch);when("caseQuery","input",newWorkSearch);
when("casePageSize","change",newWorkSearch);
document.querySelectorAll("[data-work]").forEach(b=>b.addEventListener("click",()=>{workScope=b.dataset.work;$("statusFilter").value="";newWorkSearch()}));
document.querySelectorAll("[data-driver-work]").forEach(b=>b.addEventListener("click",()=>{
 driverScope=b.dataset.driverWork;workScope="all";$("statusFilter").value="";newWorkSearch();
}));
function moveCasePage(delta){workPage+=delta;analyticsOrigin=null;renderCases()}
const compactQueue=matchMedia("(max-width:700px)");
function setQueueTools(){ $("caseSearchTools").open=!compactQueue.matches||Boolean($("caseQuery").value||$("statusFilter").value); }
setQueueTools();compactQueue.addEventListener("change",setQueueTools);
when("casePrev","click",()=>moveCasePage(-1));when("caseNext","click",()=>moveCasePage(1));
function renderCases(){
 releaseEvidenceView();
 const list=currentWorklist();
 workPage=list.page;
 document.querySelectorAll("[data-work]").forEach(b=>{b.textContent=scopes[b.dataset.work]+" "+list.counts[b.dataset.work];b.setAttribute("aria-pressed",String(b.dataset.work===workScope))});
 const selected=list.visible.find(x=>x.id===active);
 if(!selected && $("cases").dataset.pane==="detail")$("cases").dataset.pane="list";
 const r=selected||list.visible[0];active=r?.id||null;
 const empty=rows.length===0;
 $("driverScopes").hidden=db.account()?.role!=="driver";
 for(const button of $("driverScopes").children)button.setAttribute("aria-pressed",String(button.dataset.driverWork===driverScope));
 $("cases").classList.toggle("case-no-selection",!r);
 $("caseFilters").hidden=empty;$("caseLedger").textContent=modeLabel();
 $("caseCount").hidden=empty;
 $("caseCount").textContent="命中 "+list.matched.length+" / 本台账 "+rows.length+" 张"+(workScope==="archived"?" · 含合规、误检与复验通过":workScope==="overdue"?" · 截止日在今天之前且仍在整改或待复验":"");
 const entries=$("caseList");entries.replaceChildren(...list.visible.map(entry));
 if(!r){
   $("cases").dataset.pane="list";
   const panel=el("div",null,"case-empty");
   panel.append(el("h3",empty?"暂无登记工单":"没有符合条件的工单"),
     el("p",empty?"在图像检测中登记一张图片后，可在这里核对线索并跟进处理。":"可以清除当前筛选，查看完整队列。"),
     empty?btn("去检测图片",startDetection,""):btn("清除筛选",()=>{resetWorkFilters();newWorkSearch();$("caseQuery").focus()}));
   entries.append(panel);
 }
 $("casePrev").disabled=list.page<=1;$("caseNext").disabled=list.page>=list.pages;$("casePages").hidden=!r||list.matched.length<=20;
 $("casePages").querySelector(".case-paging").hidden=list.pages<=1;
 $("casePageNumber").textContent=(list.visible.length?list.first+1:0)+"–"+(list.first+list.visible.length)+" / "+list.matched.length+" 条 · "+list.page+" / "+Math.max(1,list.pages)+" 页";
 const d=$("detail");d.hidden=!r;d.replaceChildren();if(!r)return;
 if(analyticsOrigin && analyticsOrigin.account!==db.account())analyticsOrigin=null;
 const back=btn(analyticsOrigin?"← 返回统计明细":"← 返回工单队列",backToCaseList,
   "case-back secondary"+(analyticsOrigin?" from-analytics":""));
 const head=el("header",null,"case-detail-heading"),title=el("div",null,"case-title-line");
 title.append(el("h2",recordTitle(r)),el("span",db.STATUS_LABELS[r.status],"pill "+r.status));
 head.append(title,el("p","登记于 "+date(r.createdAt)),el("small","工单号 "+r.id));
 if(r.owner)head.append(el("p",r.owner+" · 整改期限 "+r.due,"case-owner"));
 const isDriver=db.account()?.role==="driver";
 function reviewStep(n,label){
  const h=el("h3",null,"review-step");
  h.append(el("span",String(n)),document.createTextNode(label));return h;
 }
 const proof=el("section",null,"case-proof");proof.append(reviewStep(1,"查看现场证据"),el("p",r.detections.length+" 个候选框 · "+r.width+" × "+r.height+" · "+displayModel(r.model),"case-meta"));
 if(r.detections.length){
   const candidates=el("details"),items=el("ul");
   for(const [i,det] of r.detections.entries())items.append(el("li",candidateLabel(r,i)+" · "+(det.score*100).toFixed(1)+"%"));
   candidates.append(el("summary","查看候选框与置信度"),items);proof.append(candidates);
 }
 d.append(back,head,proof);
 const cat=new Set(r.detections.map(b=>b.classId===4?"A5":"A4"));const links=el("div",null,"actions");
 for(const c of cat)links.append(btn("追溯 "+c+" "+branches[c].name,()=>openRiskBranch(c)));
 if(r.detections.some(v=>v.classId===2))proof.append(el("p","头侧设备请核对调度用途及停车状态。","context"));
 if(r.detections.some(v=>v.classId===4))proof.append(el("p","哈欠线索可结合连续画面、休息和排班记录核实。","context"));
 if(mode==="field"){
   const member=db.account();
   const label=el("label",member?"选择同一原图核对，缺图时自动补到工作组":"选择同一原图核对候选框");
   const input=el("input"),canvas=el("canvas"),message=el("p");
   const original=el("details",null,"review-original");original.append(el("summary","打开或补充原图"));
   input.type="file";input.accept="image/jpeg,image/png,image/webp";canvas.hidden=true;
   message.setAttribute("role","status");label.append(input);original.append(label,message,canvas);
   // Retain file controls in the evidence card. On a local ticket the original is its only view.
   original.open=!member;proof.append(original);
   input.onchange=async()=>{
     const file=input.files[0];if(!file)return;
     input.disabled=true;canvas.hidden=true;message.textContent="正在核对原图…";
     try{
       if(await digest(file)!==r.imageHash)throw Error("这张图片与工单原图不同，请重新选择。");
       const view=await bitmap(file);
       try{
         if(!input.isConnected||member!==db.account())return;
         draw(canvas,view.bm,r.detections,r.width,r.height);
         if(!member){message.textContent="已显示工单登记时的候选框。";return;}
         const {imageHash,model,detections,width,height}=r;
         const result=await db.createCase({mode,imageHash,model,detections,width,height,preview:reviewPreview(view.bm)});
         message.textContent=result.attached?"原工单已补图，工作组成员可查看。":"工单已有复核图，已显示原图。";
       }finally{view.bm.close();}
     }catch(error){message.textContent=error.message;}
     finally{input.disabled=false;input.value="";}
   };
 }
 if(db.account()){
   proof.append(evidencePanel(r));
   const image=el("canvas"),message=el("p");image.hidden=true;message.setAttribute("role","status");
   const open=btn("查看工作组复核图",async()=>{open.disabled=true;try{
     const view=await createImageBitmap(await db.privatePreview(r.id));try{if(image.isConnected)draw(image,view,r.detections,r.width,r.height);}finally{view.close();}
     message.textContent="工单缩略图。核对细小物体时可重选原件。";
   }catch(e){message.textContent=e.message;}finally{open.disabled=false;}});proof.append(open,message,image);
 }
 const history=el("section",null,"case-history");history.append(el("h3","处理经过"));
 const latestHistory=el("ol"),previousHistory=el("ol");
 for(const [i,h] of [...r.history].reverse().entries()){
   const li=el("li");li.append(el("strong",(db.ACTION_LABELS[h.action]||"登记")+" · "+h.actor),el("small",date(h.at)),el("div",h.note));
   if(h.action==="confirm")li.append(el("div",confirmedBoxes(r,h)));
   if(h.evidence)li.append(el("div","复验材料："+h.evidence));
   if(h.pathReview)li.append(el("div",pathText(h.pathReview),"context"));
   (i===0?latestHistory:previousHistory).append(li);
 }
 history.append(latestHistory);
 if(previousHistory.children.length){
   const older=el("details");
   older.append(el("summary","查看此前 "+previousHistory.children.length+" 条记录"),previousHistory);history.append(older);
 }
 const tools=el("details",null,"case-tools");
 const direction=pathForm(r);
 direction.addEventListener("toggle",()=>{
   if(direction.open && tab==="cases" && caseOnPhone() && $("cases").dataset.pane!=="detail"){
     $("cases").dataset.pane="detail";$("pathContext").focus();
   }
 });
 tools.append(el("summary","现场核查工具"),checklistForm(r),direction,links);
 const form=el("form",null,"case-decision");
 form.append(reviewStep(2,isDriver?"选择说明或提交复验":"选择复核结论"));
 const reasonStage=reviewStep(3,isDriver?"写明情况并保存":"填写依据并保存");
 const field=(label,id,kind="input")=>{const lab=el("label",label);const input=el(kind);input.id=id;lab.append(input);form.append(lab);return input};
 const allowed=db.allowedActions(r),perBox=r.detections.length>1 && allowed.includes("compliant");
 const action=field(isDriver?"处理动作":"全部复核选项","action","select");
 if(perBox)action.append(new Option("登记单个候选框意见","box-review"));
 for(const a of allowed)action.append(new Option((a==="compliant"||a==="dismiss"?"整单":"")+db.ACTION_LABELS[a],a));
 action.value="comment";
 const quick=el("div",null,"review-outcomes");
 const preferred=isDriver?["comment","appeal","submit"]:["confirm","uncertain","compliant","dismiss","assign","submit","close","reject"];
 for(const key of preferred.filter(k=>allowed.includes(k))){
  const quickLabel={confirm:"确认线索",uncertain:"请求补证",compliant:"整单合规",dismiss:"整单误检",comment:"司机补充说明",appeal:"提出申诉"}[key]||db.ACTION_LABELS[key];
  const item=btn(quickLabel,()=>{action.value=key;toggle();},"secondary");item.dataset.reviewAction=key;quick.append(item);
 }
 if(quick.childElementCount)form.insertBefore(quick,action.parentNode);
 const actionHint=el("p",null,"context");actionHint.id="reviewActionHint";action.setAttribute("aria-describedby",actionHint.id);form.append(actionHint);
 const actor=field("操作人代号（避免真名）","actor"),note=field("理由或现场补充","note","textarea"),owner=field("整改责任岗位","owner"),due=field("整改期限","due"),ev=field("执行 / 复验依据（材料编号或记录摘要）","evidence","textarea");due.type="date";fillAccount(actor);
 const choice=field("核查哪一个候选框","boxReviewTarget","select"),judgment=field("该框的核查意见","boxReviewJudgment","select");
 choice.append(new Option("选择框号与类别",""));
 r.detections.forEach((det,i)=>choice.append(new Option(candidateLabel(r,i),String(i))));
 judgment.append(new Option("选择核查意见",""));
 for(const verdict of ["符合现场规定","模型误识别","疑似异常，待补证","有证据支持线索"])judgment.append(new Option(verdict,verdict));
 form.insertBefore(choice.parentNode,note.parentNode);form.insertBefore(judgment.parentNode,note.parentNode);
 form.insertBefore(reasonStage,actor.parentNode);
 if(db.account())actor.parentNode.hidden=true;
 const ackLabel=el("label",null,"check"),ack=el("input");ack.id="caseArchiveAck";ack.type="checkbox";
 ackLabel.append(ack,document.createTextNode(r.detections.length?"已逐一核对全部 "+r.detections.length+" 个候选框，确认可以整单归档。":"已核对原图，确认本工单可以归档。"));
 form.append(ackLabel);
 const boxes=el("fieldset");boxes.append(el("legend","本次人工确认可见的框"));r.detections.forEach((b,i)=>{const l=el("label",null,"check"),ch=el("input");ch.type="checkbox";ch.value=i;l.append(ch,document.createTextNode(candidateLabel(r,i)+" · "+(b.score*100).toFixed(1)+"%"));boxes.append(l)});form.append(boxes);
 const save=el("button","保存处理记录");save.type="submit";
 const archiving=()=>["compliant","dismiss"].includes(action.value);
 const syncSave=()=>{save.disabled=archiving()&&!ack.checked;};
 ack.onchange=syncSave;
 const toggle=()=>{owner.parentNode.hidden=due.parentNode.hidden=action.value!=="assign";ev.parentNode.hidden=!["submit","close"].includes(action.value);boxes.hidden=action.value!=="confirm";
  const single=action.value==="box-review";
  for(const item of quick.children)item.setAttribute("aria-pressed",String(item.dataset.reviewAction===action.value));
  note.maxLength=600;
  choice.disabled=judgment.disabled=!single;choice.required=judgment.required=single;
  choice.parentNode.hidden=judgment.parentNode.hidden=!single;
  ackLabel.hidden=!archiving();ack.required=archiving();ack.disabled=!archiving();ack.checked=false;syncSave();
  actionHint.textContent=archiving()?"保存后整张图片将以“"+(action.value==="dismiss"?"误检":"合规")+"”归档。"+(perBox?"仍有待查框时，请选“登记单个候选框意见”，继续处理其他线索。":"请先核对现场证据。"):
   single?"本次只登记所选框的意见，整单状态保持原值，其余候选框可继续复核。":
   action.value==="confirm"?"按原图上的编号勾选有证据支持的候选框。可在理由中说明哪些框属于误认、哪些还需补证。":"";
  actionHint.hidden=!actionHint.textContent;if(action.value==="appeal"||action.value==="comment")note.placeholder="可说明车辆状态、调度用途、误认或其他情境";else note.placeholder="简要记录依据，避免姓名、车牌等个人信息"};action.onchange=toggle;toggle();
 const message=el("p",null,"statusmsg");message.setAttribute("role","status");form.append(save,message);
 const shortcuts=el("div",null,"case-shortcuts actions");
 if(!isDriver){
  shortcuts.append(btn("司机补充说明",()=>{action.value="comment";toggle();note.focus()}));
  if(allowed.includes("appeal"))shortcuts.append(btn("对结果提出申诉",()=>{action.value="appeal";toggle();note.focus()}));
 }
 form.append(shortcuts);d.append(form,history,tools);
 form.onsubmit=async event=>{event.preventDefault();save.disabled=true;try{const details={actor:actor.value,note:note.value,owner:owner.value,due:due.value,evidence:ev.value,findingIndices:[...boxes.querySelectorAll("input:checked")].map(c=>Number(c.value))};
 let command=action.value;
 if(archiving()&&!ack.checked)throw Error("请逐一核对候选框后再归档。");
 if(command==="box-review"){
   const index=Number(choice.value);
   if(!perBox || !db.allowedActions(r).includes("compliant") || choice.value==="" || !r.detections[index] ||
      !judgment.value || !details.note.trim())throw Error("请选择候选框、核查意见，并填写现场依据。");
   details.note="逐框核查 · "+candidateLabel(r,index)+" · "+judgment.value+"。依据："+details.note.trim();
   if(details.note.length>600)throw Error("框号、意见与现场依据合计最多 600 个字符，请缩短现场依据。");
   command="comment";
 }
 await db.transition(r.id,r.revision,command,details);await refresh();
 const updated=$("detail").querySelector(".case-decision .statusmsg");if(updated)updated.textContent="已保存 · "+(db.ACTION_LABELS[command]||"复核记录");
 }catch(e){message.textContent=e.message}finally{syncSave()}};
}
import {renderRiskTree,renderCatalog,renderRiskSearch,factorIndex} from "./risk-tree.js";
import {renderFieldRoutes} from "./field-routes.js";
import {riskCatalog} from "./risk-catalog.js";
let riskManualOpen=false;
function chooseRiskView(manual,focus=false){
 riskManualOpen=manual;
 $("riskLookup").hidden=$("riskManual").hidden=!manual;
 $("riskDiagram").hidden=manual;
 $("openRiskManual").setAttribute("aria-pressed",String(manual));
 $("jumpFieldRoutes").setAttribute("aria-pressed",String(!manual));
 if(focus){
   const heading=manual?$("riskLookup").querySelector("h2"):$("riskDiagram").querySelector("h3");
   if(heading){heading.tabIndex=-1;heading.focus({preventScroll:true});heading.scrollIntoView({block:"nearest"})}
 }
}
function showFieldMap(){chooseRiskView(false,true)}
function openRiskBranch(code){
 branch=code;riskManualOpen=true;displayTab("map");
 const heading=$("riskManual").querySelector("h2");
 if(heading){heading.tabIndex=-1;heading.focus({preventScroll:true});heading.scrollIntoView({block:"nearest"})}
}
function renderMap(){
 const view=$("riskManual"),all=$("allRiskRoots");
 $("profileState").textContent=riskCatalog.length+" 种现场情况可查。输入关键词，或选择下方的行为。";
 $("jumpFieldRoutes").onclick=showFieldMap;
 $("openRiskManual").onclick=()=>chooseRiskView(true,true);
 all.setAttribute("aria-pressed",String(branch==="ALL"));all.onclick=()=>{branch="ALL";renderMap();all.focus()};
 $("branches").replaceChildren(...Object.entries(branches).map(([key,description])=>{
   const b=btn("",()=>{branch=key;renderMap();$("branches").querySelector('[aria-pressed="true"]').focus()});
   b.setAttribute("aria-pressed",String(key===branch));b.append(el("b",key+" "+description.name),el("small",description.coverage));return b;
 }));
 const reveal=node=>{if(!node)return;for(let d=node;d;d=d.parentElement)if(d.tagName==="DETAILS")d.open=true;
   const summary=node.querySelector(":scope > summary");summary?.focus({preventScroll:true});summary?.scrollIntoView({block:"center"})};
 const follow=(next,factor,number)=>{branch=next;renderMap();const path=view.querySelector('.rt-path[data-chain="'+number+'"]');
   reveal(path?.closest('details[data-factor="'+CSS.escape(factor)+'"]'))};
 renderRiskSearch(riskCatalog,branches,(next,id)=>{branch=next;renderMap();reveal(view.querySelector('details[data-scenario="'+CSS.escape(id)+'"]'))});
 view.replaceChildren();
 const other=el("details",null,"rt-other"),otherTitle=el("summary","没找到合适的情况？");
 other.append(otherTitle,el("p","可记录其他作业情况。写清时间、地点和司机说明，再写需要调度、机务或班组补查什么。"));
 if(rows.length)other.append(btn("到工单登记其他情况",()=>{
   displayTab("cases");const section=$("caseDirection");if(!section){info("先选择本台账中的一张工单。");return}
   section.closest(".case-tools").open=true;section.open=true;
   $("pathBranch").value="OTHER";$("pathBranch").dispatchEvent(new Event("change"));$("pathContext").focus();
 }));
 else other.append(el("p","本台账目前没有工单；登记图像后，可在工单内保存其他现场情况。"));
 if(!$("riskDiagram").firstElementChild)$("riskDiagram").append(renderFieldRoutes(profile,"ALL",riskCatalog));
 if(branch==="ALL"){
   view.append(el("h2","按行为查核查办法"));
   for(const [code,v] of Object.entries(branches)){
      const d=el("details",null,"rt-root-group"),summary=el("summary");
      summary.append(el("strong",v.name),el("span",v.coverage));
      d.append(summary,renderRiskTree(profile,code,follow),btn("查看"+v.name+"的现场情境",()=>{
         branch=code;renderMap();view.querySelector(".rt-catalog").scrollIntoView({block:"start"});view.querySelector(".rt-stage > summary")?.focus({preventScroll:true});
      }));view.append(d);
   }
   view.append(factorIndex(profile,follow));
 }else{
   const v=branches[branch];view.append(el("h2",v.name),el("span",v.coverage,"coverage"),el("p",v.need),renderCatalog(riskCatalog.filter(item=>item.branch===branch)));
   const upstream=el("details",null,"rt-manual-section"),measures=el("details",null,"rt-manual-section");
   upstream.append(el("summary","逐层核查上游因素"),renderRiskTree(profile,branch,follow));
   const actions=el("ol");v.checks.forEach(x=>actions.append(el("li",x)));
   measures.append(el("summary","现场核实与建议"),actions);view.append(upstream,measures);
 }
 view.append(other,el("p","核查意见请与当班资料一起登记。缺少材料时，可先标为待补证。","rule"));
 chooseRiskView(riskManualOpen);
}
const opinions={unknown:"待补证",supported:"材料支持该核查方向",contradicted:"材料与该假设不符",unrelated:"与本案无关"};
function pathText(p){
 const route=p.nodes.map(key=>fieldLabels[key]||key).join(" → ");
 const source={paper:"既有核查记录",check:"现场核查",field:"现场排查 "+p.source,demo:"历史示例模板",manual:"现场记录",custom:"自行填写"}[p.kind];
 return [source,p.context,p.direction||route||branches[p.branch]?.name||"其他现场情况",opinions[p.disposition],"材料："+p.evidence,"下一步："+p.advice].filter(Boolean).join(" ｜ ");
}
function checklistForm(r){
 const section=el("details"),form=el("form");
 section.append(el("summary","按现场模板核查"),form);
 form.append(el("p","按现场情境选择模板。缺少证据的项目可留为“待补证”。保存会追加核查记录，案件状态保持原值。"));
 const field=(text,node)=>{const label=el("label",text);label.append(node);return label};
 const type=el("select");type.id="checkType";
 type.append(new Option("请选择现场情境",""));
 for(const [key,t] of Object.entries(db.CHECKLISTS))type.append(new Option(t.name,key));
 const items=el("fieldset"),actor=el("input"),evidence=el("textarea"),message=el("p");
 actor.id="checkActor";actor.maxLength=64;evidence.id="checkEvidence";evidence.maxLength=320;
 actor.required=evidence.required=type.required=true;fillAccount(actor);
 message.setAttribute("role","status");
 const save=el("button","保存模板核查");save.type="submit";
 form.append(field("现场情境",type),items,field("核查人代号",actor),field("材料编号、核查依据或还需补取的证据",evidence),save,message);
 const fill=()=>{items.replaceChildren(el("legend","逐项核查")); const t=db.CHECKLISTS[type.value];
   items.hidden=!t;save.disabled=!t;
   for(const item of t?.items||[]){const choice=el("select");
     for(const [key,name] of Object.entries(db.CHECK_RESPONSES))choice.append(new Option(name,key));
     items.append(field(item,choice))}
 };
 type.onchange=fill;fill();
 form.onsubmit=async ev=>{ev.preventDefault();save.disabled=true;try{
   const checklist={key:type.value,answers:[...items.querySelectorAll("select")].map(x=>x.value),evidence:evidence.value};
   await db.transition(r.id,r.revision,"comment",{actor:actor.value,note:db.checklistNote(checklist),checklist});
   await refresh();info("已保存逐项意见和依据，可在处理经过与报告中查看。");
 }catch(e){message.textContent=e.message}finally{save.disabled=!type.value}};
 return section;
}
function pathForm(r){
 const section=el("details");section.id="caseDirection";
 section.append(el("summary","登记本案核查路径与管理建议"));const form=el("form");section.append(form);
 form.append(el("p","先写看到的事情，再记下要找谁、要看什么。保存后可在本案处理经过和交班报告里查看。"));
 const input=(label,tag,id)=>{const l=el("label",label),x=el(tag);x.id=id;l.append(x);form.append(l);return x};
 const b=input("现场情况","select","pathBranch");
 for(const [k,v] of Object.entries(branches))b.append(new Option(v.name,k));
 b.append(new Option("其他情况 / 暂不确定","OTHER"));
 b.value=r.detections.length?(r.detections[0].classId===4?"A5":"A4"):"OTHER";
 const scenario=input("作业情境","select","pathScenario");
 const context=input("请写当时的作业情境","textarea","pathContext");context.maxLength=240;context.placeholder="如停在交班点等调度通知";
 const chain=input("这次准备怎样核查","select","pathChain");
 const custom=input("具体要核查什么","textarea","pathDirection");custom.maxLength=200;custom.placeholder="如查清司机接听对讲时，车辆是否已经停稳";
 const hint=el("p","","context");form.append(hint);
 const op=input("目前判断","select","pathOpinion");for(const [key,val] of Object.entries(opinions))op.append(new Option(val,key));
 const actor=input("核查人代号","input","pathActor"),evidence=input("已取得的材料，或还需要什么","textarea","pathEvidence"),advice=input("谁负责下一步、准备怎么做","textarea","pathAdvice");
 actor.required=evidence.required=advice.required=true;fillAccount(actor);actor.maxLength=64;evidence.maxLength=advice.maxLength=800;
 const save=el("button","关联到本案并保存");save.type="submit";const msg=el("p");msg.setAttribute("role","status");form.append(save,msg);
 const selectedScene=()=>riskCatalog.find(s=>s.id===scenario.value);
 const display=()=>{
   const own=chain.value==="manual";
   custom.parentElement.hidden=!own;custom.disabled=!own;custom.required=own;
   const other=scenario.value==="other";context.parentElement.hidden=!other;context.disabled=!other;context.required=other;
   const scene=selectedScene(),step=profile.chains.find(c=>c.id===chain.value);
   hint.textContent=scene?"可先查："+scene.evidence:step?.action||"";
   hint.hidden=!hint.textContent;
 };
 const populate=()=>{
   chain.replaceChildren(new Option("自行填写核查方向","manual"));
   if(scenario.value==="general"){
     for(const c of profile.chains.filter(c=>c.path.at(-1)===b.value))chain.append(new Option(c.title,c.id));
   }else{
     for(const [id,nodes,operation] of fieldRoutes)if(operation===scenario.value)
       chain.append(new Option(nodes.map(k=>fieldLabels[k]).join(" → "),id));
   }
   display();
 };
 const fill=()=>{
   scenario.replaceChildren();
   if(b.value!=="OTHER"){
     scenario.append(new Option("尚未确定具体环节","general"));
     for(const row of riskCatalog.filter(s=>s.branch===b.value))scenario.append(new Option(row.stage+" · "+row.title,row.id));
   }
   scenario.append(new Option("其他情境（自行填写）","other"));populate();
 };
 b.onchange=fill;scenario.onchange=populate;chain.onchange=display;fill();
 form.onsubmit=async ev=>{ev.preventDefault();save.disabled=true;try{
   const field=fieldRoutes.find(([id])=>id===chain.value),step=profile.chains.find(c=>c.id===chain.value);
   const review={branch:b.value,nodes:field?.[1]||step?.path||[],kind:field?"field":step?"check":"custom",source:field?.[0]||step?.id||"manual",disposition:op.value,evidence:evidence.value,advice:advice.value};
   if(review.kind==="custom")review.direction=custom.value;
   if(scenario.value==="other")review.context=context.value;
   else if(selectedScene())review.context=selectedScene().title;
   await db.transition(r.id,r.revision,"comment",{actor:actor.value,note:"登记核查："+(branches[b.value]?.name||"其他现场情况"),pathReview:review});
   await refresh();info("已保存核查方向、材料和下一步安排。");
 }catch(e){msg.textContent=e.message}finally{save.disabled=false}};
 return section;
}
function releasePhoto(){
  const original=$("saveCaptureOriginal");
  if(original.hasAttribute("href"))URL.revokeObjectURL(original.href);
  original.removeAttribute("href");original.hidden=true;
  photoTicket++;photo?.bm?.close();photo=null;resetCandidates();
  const c=$("preview");c.hidden=true;c.width=c.height=1;
  $("photo").value=$("snap").value="";$("imgState").textContent="";
  $("imageViewTools").hidden=true;$("lightPreview").checked=false;
  updateDetectorControls();
}
let photoTicket=0,selectedCandidate=-1;
function resetCandidates(){
  selectedCandidate=-1;
  $("darkReview").open=false;$("darkStatus").textContent="";$("darkCandidates").replaceChildren();$("darkCanvas").hidden=true;
  $("candidateResults").hidden=true;$("found").replaceChildren();
  $("captureContext").value="";$("contextState").textContent="";
  $("registerCase").disabled=true;$("openRegistered").hidden=true;
}
async function bitmap(file){return (await import("./image-input.js")).prepareImage(file)}
function reviewPreview(bitmap){
  const canvas=el("canvas"),factor=Math.min(1,900/Math.max(bitmap.width,bitmap.height));
  canvas.width=Math.max(1,Math.round(bitmap.width*factor));canvas.height=Math.max(1,Math.round(bitmap.height*factor));
  try{
    canvas.getContext("2d").drawImage(bitmap,0,0,canvas.width,canvas.height);
    for(const quality of [.86,.70,.52,.34,.22,.12]){
      const encoded=canvas.toDataURL("image/jpeg",quality).split(",")[1];
      if(encoded&&encoded.length<=120000)return encoded;
    }
    canvas.width=Math.max(1,Math.round(canvas.width/2));canvas.height=Math.max(1,Math.round(canvas.height/2));
    canvas.getContext("2d").drawImage(bitmap,0,0,canvas.width,canvas.height);
    const smaller=canvas.toDataURL("image/jpeg",.48).split(",")[1];
    if(smaller&&smaller.length<=120000)return smaller;
    throw Error("复核图过大，请缩小图片后再登记。");
  }finally{canvas.width=canvas.height=1;}
}
async function chooseCaptureFile(file,fromCamera=true){
  if(inputsLocked || !file)return;
  releasePhoto();
  const ticket=photoTicket;
  $("imgState").textContent="正在读取尺寸并准备本机预览…";
  try{
    const view=await bitmap(file);
    if(ticket!==photoTicket){view.bm.close();return}
    photo={...view,file,result:null,record:null};drawPhoto();
    if(fromCamera){
      const original=$("saveCaptureOriginal");
      const suffix={jpeg:"jpg",png:"png",webp:"webp"}[file.type.split("/")[1]]||"jpg";
      original.href=URL.createObjectURL(file);
      original.download="驾驶室原图-"+new Date().toISOString().replace(/[:.]/g,"-")+"."+suffix;
      original.hidden=false;
    }
    $("imageViewTools").hidden=false;
    const {width,height,bm}=photo;
    $("imageSizing").textContent="原图 "+width+" × "+height+
      (width!==bm.width||height!==bm.height?" · 等比预缩至 "+bm.width+" × "+bm.height:"")+
      " · 模型输入 640 × 640。微小烟支、耳机可能在缩放中失去细节。";
    $("imgState").textContent="图片就绪。检测后可核对每个候选框。";
  }catch(error){if(ticket===photoTicket)$("imgState").textContent="读取失败："+error.message}
  updateDetectorControls();
}
function choosePhoto(id){return chooseCaptureFile($(id).files[0],id==="snap")}
function draw(c,bm,boxes,width=bm.width,height=bm.height,selected=-1,bright=false){
  const scale=Math.min(1,1200/Math.max(bm.width,bm.height));
  c.width=Math.max(1,Math.round(bm.width*scale));c.height=Math.max(1,Math.round(bm.height*scale));
  const g=c.getContext("2d"),sx=c.width/width,sy=c.height/height;
  g.filter=bright?"brightness(1.7)":"none";g.drawImage(bm,0,0,c.width,c.height);g.filter="none";
  const font=Math.max(10,Math.min(24,Math.round(c.width/43)));
  g.font="bold "+font+"px sans-serif";g.lineWidth=Math.max(2,font/7);
  boxes.forEach((box,i)=>{
    if(selected!==-1&&selected!==i)return;
    const [x,y,x2,y2]=box.box.map((v,j)=>v*(j%2?sy:sx));
    const label="#"+(i+1)+(selected===i?" "+names[box.classId]:""),w=g.measureText(label).width+8;
    g.strokeStyle="#ffbe4c";g.strokeRect(x,y,x2-x,y2-y);
    const left=Math.max(0,Math.min(x,c.width-w)),top=Math.max(0,Math.min(y-font-6,c.height-font-6));
    g.fillStyle="#163d34";g.fillRect(left,top,w,font+6);g.fillStyle="white";g.fillText(label,left+4,top+font);
  });
  c.hidden=false;
}
function drawPhoto(){
  if(photo)draw($("preview"),photo.bm,photo.result?.boxes||[],photo.width,photo.height,selectedCandidate,$("lightPreview").checked);
}
function highlightBox(index){
  selectedCandidate=index;
  Array.from($("found").querySelectorAll("button")).forEach((b,i)=>b.setAttribute("aria-pressed",String(i===index)));
  $("boxFeedback").hidden=index<0;
  $("showBoxes").textContent=index<0?"显示全部候选框":"恢复显示全部候选框";
  drawPhoto();
}
function showCandidates(){
  const boxes=photo.result.boxes,items=boxes.map((b,i)=>{
    const row=el("li"),choice=btn("#"+(i+1)+"　"+names[b.classId]+"　"+(100*b.score).toFixed(1)+"%",()=>highlightBox(i));
    choice.setAttribute("aria-pressed","false");row.append(choice);return row;
  });
  if(!items.length)items.push(el("li","在当前工作阈值下未检出候选框。"));
  $("found").replaceChildren(...items);$("showBoxes").hidden=!boxes.length;
  $("boxFeedback").hidden=true;$("feedbackState").textContent="";
  $("candidateResults").hidden=false;drawPhoto();updateContext();
}
function updateContext(){
  const value=$("captureContext").value;
  $("sharePreviewOption").hidden=!db.account()||value!=="cab"||Boolean(photo?.record);
  $("contextState").textContent=photo?.record?modeLabel()+"已有这张图片的工单。":value==="cab"?"登记后由人工判定误检、合规情境或需处理情况。":value==="outside"?"此图超出驾驶室应用范围，即使出现高分候选也只保留本次屏幕预览。":value==="uncertain"?"可先核对来源和现场情境，再决定是否登记。":"请核实场景，再决定是否登记。";
  $("registerCase").disabled=inputsLocked||!photo?.result||Boolean(photo.record)||value!=="cab";
 $("registerCase").textContent=db.account()?"登记并同步到工作组":"登记到本机台账";
}
when("photo","change",()=>choosePhoto("photo"));when("snap","change",()=>choosePhoto("snap"));
when("runDark","click",async()=>{
  if(!photo?.result||inputsLocked||cameraController.busy())return;
  if(model?.name+" @"+model?.sha256!==photo.result.model)throw Error("请先使用当前模型重新检测原图。");
  let adjusted;lockInput(true);$("darkStatus").textContent="正在检测提亮副本…";
  try{
    const {brightenForReview,originalBoxes}=await import("./image-input.js");
    adjusted=await brightenForReview(photo.bm);
    const {detectImage}=await import("./infer.js");const predictions=await detectImage(adjusted);
    const boxes=originalBoxes(predictions,adjusted,photo.width,photo.height);
    draw($("darkCanvas"),adjusted,boxes,photo.width,photo.height);
    if(photo.feedback?.source==="dark")photo.feedback=null;
    $("darkCandidates").replaceChildren(...boxes.map((b,i)=>{
      const li=el("li"),label="提亮副本 #"+(i+1)+" · "+names[b.classId]+" · "+(b.score*100).toFixed(1)+"%";
      const choice=btn(label+"　补充说明",()=>{
        photo.feedback={source:"dark",label,box:b.box.map(Math.round).join(", ")};
        if(photo.record){$("openRegistered").click();return;}
        $("darkStatus").textContent="已选"+label+"。选择驾驶室情境并登记，打开工单即可补充现场说明。";
      });
      choice.className="secondary";li.append(choice);return li;
    }));
    $("darkStatus").textContent="原图 "+photo.result.boxes.length+" 框 · 提亮副本 "+boxes.length+" 框。请结合原图判断。";
  }catch(e){$("darkStatus").textContent="复测未完成。"+e.message;}finally{adjusted?.close();lockInput(false);}
});
when("lightPreview","change",drawPhoto);when("showBoxes","click",()=>highlightBox(-1));when("captureContext","change",updateContext);
when("boxFeedback","click",()=>{
  const box=photo?.result?.boxes[selectedCandidate];if(!box)return;
  photo.feedback=selectedCandidate;
  $("feedbackState").textContent="已选 #"+(selectedCandidate+1)+" "+names[box.classId]+" 待核对。登记并打开工单后可补充实际物体或说明误认原因。";
});
let loadingModel=null,defaultAttempted=false;
function updateDetectorControls(){
 for(const id of ["photo","snap","runDark"])$(id).disabled=inputsLocked;
 for(const id of ["modelChoice","localModel","retryModel","modelInfo","weights"])$(id).disabled=inputsLocked||Boolean(loadingModel);
 $("infer").disabled=inputsLocked||Boolean(loadingModel)||!model||!photo;
 videoReview?.update();
 updateContext();
}
function lockInput(value){inputsLocked=value;updateDetectorControls()}
function ensureDefault(){
 if(!model&&!loadingModel&&!defaultAttempted)prepareModel();
}
function supportsModelSimd(){
 // Keep this module identical to the standard SIMD validation in our bundled ONNX Runtime.
 const probe=new Uint8Array([
  0,97,115,109,1,0,0,0,1,4,1,96,0,0,3,2,1,0,10,30,1,28,0,65,0,253,15,253,12,
  0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,253,186,1,26,11
 ]);
 try{return WebAssembly.validate(probe)}catch{return false}
}
function prepareModel(manual=false){
 if(loadingModel)return loadingModel;
 defaultAttempted=true;
 if(photo?.result){photo.result=null;photo.record=null;photo.feedback=null;resetCandidates();drawPhoto();}
 const state=$("modelState"),meter=$("modelMeter");
 $("retryModel").hidden=true;meter.hidden=manual;meter.value=0;
 state.textContent=manual?"正在校验所选模型…":"正在查找本设备的模型缓存…";
 loadingModel=Promise.resolve().then(async()=>{
   const nativeDefault=inAndroidApp && window.mineNativeCamera && !manual && $("modelChoice").value==="rfdetr-l";
   if(!nativeDefault){
     if(typeof WebAssembly==="undefined")throw Error("WebAssembly is not supported");
     if(!supportsModelSimd())throw Error("WebAssembly SIMD is not supported");
   }
   const {detectorCatalog,loadDefaultModel}=await import("./default-model.js");
   const select=$("modelChoice"),choiceId=select.value;
   select.replaceChildren(...detectorCatalog.map(entry=>{
     const option=new Option(entry.label,entry.id,false,entry.id===choiceId);
     option.disabled=!entry.root&&!entry.sha256;return option;
   }));
   let suffix="";
   if(manual){
     const files=[$("modelInfo").files[0],$("weights").files[0]];
     if(files.some(file=>!file))throw Error("手动导入需选清单和ONNX；也可以点击“重试当前模型”。");
     const {loadDetector}=await import("./infer.js");
     model=await loadDetector(...files);
   }else{
     let lastPercent=-1,lastStage="";
     const result=await loadDefaultModel((bytes,total,stage)=>{
       const percent=Math.floor(100*bytes/total);
       if(percent!==lastPercent||stage!==lastStage){
         meter.value=percent;state.textContent=stage+" · "+percent+"%";
         lastPercent=percent;lastStage=stage;
       }
     },choiceId);
     model=result.model;
     suffix=result.persisted?(result.downloaded?"模型已缓存":"已使用本机缓存"):"本次会话可用，浏览器未能保留完整缓存";
   }
   const current=detectorCatalog.find(entry=>entry.sha256===model.sha256);
   select.value=current.id;
   state.textContent="已就绪 · "+current.label+(suffix?" · "+suffix:"");
   showEquipment();
 }).catch(e=>{
   model=null;showEquipment();
   if(/SIMD|WebAssembly.*not supported/i.test(e.message)){
     const missing=typeof WebAssembly==="undefined"?"WebAssembly":"WebAssembly SIMD";
     state.textContent=(inAndroidApp?"手机的系统 WebView 缺少 "+missing+"，请在系统应用商店更新 Android System WebView，重新打开矿安循迹。":"当前浏览器缺少 "+missing+"，无法运行图像检测。请用新版 Chrome 或 Edge 打开工作台。")+"你仍可查看台账、处理工单和浏览统计。";return;
   }
   state.textContent="加载失败："+(e.message==="Failed to fetch"?"网络暂时不可用，请联网重试。已校验的分片可复用。":e.message);
   $("retryModel").hidden=false;
 }).finally(()=>{loadingModel=null;meter.hidden=true;updateDetectorControls()});
 updateDetectorControls();return loadingModel;
}
when("retryModel","click",()=>prepareModel());when("localModel","click",()=>prepareModel(true));
when("modelChoice","change",()=>{cameraController?.stop();return prepareModel()});
when("infer","click",async()=>{
  if(cameraController.busy())throw Error("请先暂停监测，再检测这张图片。");
  if(!model||!photo||loadingModel)throw Error("请先加载模型并选择图片。");
  resetCandidates();photo.result=null;photo.record=null;photo.feedback=null;drawPhoto();lockInput(true);
  $("imgState").textContent="推理中，请保持页面打开…";
  try{
    const {bm,file,width,height}=photo;
    const [{detectImage},{originalBoxes}]=await Promise.all([import("./infer.js"),import("./image-input.js")]);
    const predictions=await detectImage(bm);
    const boxes=originalBoxes(predictions,bm,width,height);
    photo.result={boxes,hash:await digest(file),model:model.name+" @"+model.sha256};
    showCandidates();$("imgState").textContent="检测结束 · "+boxes.length+" 个候选框，尚未登记。";
  }catch(e){$("imgState").textContent="检测失败："+e.message}finally{lockInput(false)}
});
when("registerCase","click",async()=>{
  if(mode!=="field"||!photo?.result||photo.record||$("captureContext").value!=="cab"||inputsLocked)return;
  lockInput(true);
  try{
    const {width,height,result}=photo;
    const input={mode,imageHash:result.hash,model:result.model,detections:result.boxes,width,height};
    if(db.account())input.preview=reviewPreview(photo.bm);
    const {record,duplicate,attached}=await db.createCase(input);
    photo.record=record;active=record.id;$("openRegistered").hidden=false;
    $("imgState").textContent=attached?"已给原工单补上复核图，工作组成员可查看。":duplicate?"此图已有工单，打开可核对原登记的模型与候选。":db.account()?"图片和工单已同步到工作组。":$("saveCaptureOriginal").hidden?"已登记到本机台账，仅本机可见。请保留原图；交班时联网登录工作组，重选原图并登记。":"已登记到本机台账，仅本机可见。请先点画面下方的「保存拍摄原图」。交班时联网登录工作组，从保存位置重选原图并登记。";
    await refresh();
  }finally{lockInput(false)}
});
when("openRegistered","click",()=>{
  if(!photo?.record)return;
  const {record,result,feedback}=photo;focusCase(record);
  if(feedback?.source==="dark"){
    const note=$("note");
    if(note){
      note.value=feedback.label+"（原图坐标 "+feedback.box+"；仅供复核）。现场说明：";
      note.focus();info("已带入提亮副本框号，补充说明后保存。");
    }
    return;
  }
  if(!Number.isInteger(feedback))return;
  const original=record.detections[feedback],flagged=result.boxes[feedback];
  if(record.model!==result.model||!original||original.classId!==flagged.classId||
      original.box.some((v,j)=>Math.abs(v-flagged.box[j])>.2)){
    info("此工单保存的是较早一遍模型输出，请按工单中的原框核对。");return;
  }
  const note=$("note");
  if(note){note.value="请复核候选 #"+(feedback+1)+"（"+names[flagged.classId]+"）的类别或位置。";note.focus();info("已带入框号，补充现场所见并保存即可留痕。")}
});
when("exportReview","click",()=>download("矿安循迹-"+mode+"-工作报告.json",db.reportData(rows,mode)));
when("exportQueue","click",()=>{const candidates=rows.filter(r=>["uncertain","dismissed"].includes(r.status)||r.history.some(h=>h.action==="appeal"));download("矿安循迹-"+mode+"-待复标.json",{schema:"drivecue-relabel/1",mode,generatedAt:new Date().toISOString(),status:"待授权原件与独立人工重标",samples:candidates.map(r=>({imageSha256:r.imageHash,sourceCase:r.id,model:r.model,width:r.width,height:r.height,predictions:r.detections,reason:r.status}))})});
function printCases(records,title,scopeNote){
 const p=$("paper"),s=db.stats(records);
 p.replaceChildren(el("h1",title),el("p",modeLabel()+" · 生成于 "+date(Date.now())),el("p",scopeNote),
  el("p","候选框 "+s.boxes+" 个，整改复验通过 "+s.rectificationClosed+" 条。 "+names.map((n,i)=>n+" "+s.classCounts[i]).join(" / ")));
 for(const r of records){
  const a=el("article");a.append(el("h2",recordTitle(r)+" · "+db.STATUS_LABELS[r.status]),el("p","记录 "+r.id+" · "+displayModel(r.model)+" · 登记于 "+date(r.createdAt)),el("small","责任岗位 "+(r.owner||"尚未派发")+" · 期限 "+(r.due||"—")));
  for(const h of r.history){a.append(el("p",date(h.at)+" "+h.actor+" · "+(db.ACTION_LABELS[h.action]||"登记")+" · "+h.note+(h.evidence?" · "+h.evidence:"")));if(h.action==="confirm")a.append(el("p",confirmedBoxes(r,h)));if(h.pathReview)a.append(el("p",pathText(h.pathReview)))}
  p.append(a)
 }
 window.print()
}
when("print","click",()=>printCases(rows,"运输安全复核报告",modeLabel()+"共 "+rows.length+" 张去重图片。"));
function reportOptions(){return {from:$("periodFrom").value,to:$("periodTo").value,scope:$("periodScope").value}}
function periodNote(report){
 const n=report.denominator;
 return report.from+" 至 "+report.to+" · "+report.scopeLabel+"。本台账 "+n.workspaceImages+" 张，期间登记 "+n.periodImages+" 张，入选 "+n.selectedImages+" 张。登记日期按本地时区 "+report.timeZone+"，含起日和止日；状态及超期按生成时记录。";
}
function updatePeriodPreview(){
 try{const report=periodReport(rows,mode,reportOptions());$("periodPreview").textContent=periodNote(report);$("periodJSON").disabled=$("periodPDF").disabled=false}
 catch(e){$("periodPreview").textContent=e.message;$("periodJSON").disabled=$("periodPDF").disabled=true}
}
function selectReportYear(offset){const year=new Date().getFullYear()+offset;$("periodFrom").value=year+"-01-01";$("periodTo").value=year+"-12-31";updatePeriodPreview()}
selectReportYear(0);
for(const id of ["periodFrom","periodTo","periodScope"])when(id,"input",updatePeriodPreview);
when("periodYear","click",()=>selectReportYear(0));when("periodPreviousYear","click",()=>selectReportYear(-1));
async function exportPeriod(format){
 const workspace=mode,opts=reportOptions(),snapshot=await db.listCases(workspace);
 if(workspace!==mode)throw Error("台账已切换，请重新生成报告。");
 const report=periodReport(snapshot,workspace,opts);
 $("periodPreview").textContent=periodNote(report);
 if(format==="pdf")printCases(report.cases,"运输安全期间报告",periodNote(report));
 else download("矿安循迹-"+workspace+"-"+report.from+"_"+report.to+"-"+report.scope+"-期间报告.json",report);
}
when("periodJSON","click",()=>exportPeriod("json"));when("periodPDF","click",()=>exportPeriod("pdf"));
let backupReport=null;
function clearBackup(){backupReport=null;$("backup").value="";$("backupPreview").textContent="";$("restore").disabled=true}
when("backup","change",async()=>{backupReport=null;$("restore").disabled=true;const f=$("backup").files[0];if(!f)return;
 try{if(f.size>32*1024*1024)throw Error("备份超过32 MiB");const v=JSON.parse(await f.text());if(v.schema!=="drivecue-local-report/1"||v.mode!==mode||!Array.isArray(v.cases))throw Error("文件类型或台账不匹配，请检查当前台账。");
 backupReport=v;$("backupPreview").textContent="即将核验 "+v.cases.length+" 条"+modeLabel()+"记录。确认后才写入。";$("restore").disabled=false}catch(e){$("backupPreview").textContent=e.message}});
when("restore","click",async()=>{if(!backupReport)return;$("restore").disabled=true;try{const result=await db.restoreReport(backupReport,mode);clearBackup();await refresh();$("backupPreview").textContent="恢复完成：新增 "+result.added+" 条，相同跳过 "+result.unchanged+" 条。"}catch(e){$("backupPreview").textContent=e.message;$("restore").disabled=false}});
function fillAccount(input){const member=db.account();if(member){input.value=member.name;input.readOnly=true;}}
function reflectWorkspace(){
 const member=db.account(),saved=db.savedAccount(),paused=saved&&!member;
 const groupStats=$("mgPanel");
 if(member)$("localStatsTitle").before(groupStats);
 else $("analytics").querySelector(".an-range").after(groupStats);
 const workspaceLabel=member?"我的工作组":paused?"恢复工作组连接":"工作组登录";
 $("openWorkspace").setAttribute("aria-label",workspaceLabel);
 $("openWorkspace").replaceChildren(el("span",workspaceLabel,"tool-full"),el("span",saved?"工作组":"登录","tool-short"));
 $("workspaceLogin").hidden=Boolean(saved);
 $("workspaceMember").hidden=!saved;
 $("workspaceLive").hidden=!member;
 $("workspaceUseLocal").hidden=!member;
 $("workspaceRefresh").textContent=paused?"重新连接工作组":"刷新处置动态";
 $("overviewWorkspace").textContent=member?"查看工作组动态":paused?"重新连接工作组":"连接工作组";
 $("workspaceIntro").textContent=member?"电脑与手机使用同一份工单。":paused?"当前显示本机台账，工作组同步已暂停。":"登录后在电脑和手机查看同一批记录。";
 $("workspaceStatus").textContent=member?
   member.name+" · "+(member.role==="safety"?"安全员":"驾驶员")+"。登录有效至 "+date(db.expiresAt())+"。":
   paused?"当前使用本机台账。此设备保留 "+saved.name+" 的登录，重新连接后可继续查看工作组记录。":"可直接使用本机检测。登录后可查看工作组工单、共享复核图和处置消息。";
 $("publicationPanel").hidden=true;
}
async function loadActivity(){
 if(!db.account())return;
 const member=db.account();
 const [{entries},{events}]=await Promise.all([db.activity(),db.recentEvidence()]);if(member!==db.account())return;
 const recent=$("workspaceEvidence");recent.replaceChildren();
 for(const event of events){
   const li=el("li");li.append(btn(event.station+" · "+event.classes.map(i=>names[i]).join("、"),async()=>{
     await refresh();const record=rows.find(r=>r.id===event.caseId);
     if(record){$("workspaceDialog").close();focusCase(record);}
   },"link"),el("small",date(event.frameAt)+(event.clipBytes?" · 有录像":" · 仅抓拍")));li.append(btn("逐项复核",()=>{$("workspaceDialog").close();return showEvent(event.id);},"secondary"));recent.append(li);
 }
 if(!events.length)recent.append(el("li","还没有摄像头自动留证。"));
 const list=$("workspaceActivity");list.replaceChildren();
 for(const update of entries){
   const item=el("li");const b=btn((db.ACTION_LABELS[update.action]||"新登记")+" · "+update.actor,async()=>{
     await refresh();
     const record=rows.find(r=>r.id===update.id);if(record){$("workspaceDialog").close();focusCase(record);}
   },"link");
   item.append(b,el("small",date(update.updatedAt)));list.append(item);
 }
 if(!entries.length)list.append(el("li","还没有处置动态。"));
}
async function openWorkspace(){
 if(inputsLocked){info("请先等当前操作完成。");return}
 reflectWorkspace();$("workspaceDialog").showModal();
 if(db.account()){
   try{await loadActivity()}
   catch(e){$("workspaceStatus").textContent=e.message}
 }
}
async function workspaceChanged({preservePhoto=false}={}){window.dispatchEvent(new Event("mine-workspace-reset"));management.reset();if(tab==="analytics")management.refresh();refreshArchiveDirectory();
 cameraController?.stop();
 if(preservePhoto&&photo){photo.record=null;$("openRegistered").hidden=true;}else releasePhoto();
 active=null;rows=[];clearBackup();resetWorkFilters();reflectWorkspace();updateContext();
 for(const id of ["paper","workspaceActivity","workspaceEvidence","publicationResult"])$(id).replaceChildren();
 $("publicationPhoto").value="";$("publicationConsent").checked=false;
 presentRecords([]);
 await refresh();
 if(db.account())sendPending();
 if(tab==="analytics")renderAnalytics(rows,mode,focusCase,modeLabel());
}
async function switchToLocalLedger(message){
 db.useLocalLedger();await workspaceChanged({preservePhoto:true});
 if(message)info(message);
}
for(const id of ["openWorkspace","overviewWorkspace","captureWorkspace"])when(id,"click",openWorkspace);
when("closeWorkspace","click",()=>$("workspaceDialog").close());
when("workspaceLogin","submit",async(event)=>{
 event.preventDefault();$("workspaceSignIn").disabled=true;
 try{
   await db.signIn($("workspaceUser").value.trim(),$("workspacePassword").value,$("workspaceRemember").checked);
   await workspaceChanged();if(db.account())$("workspaceDialog").close();
 }catch(e){$("workspaceStatus").textContent=e.message;}
 finally{$("workspacePassword").value="";$("workspaceSignIn").disabled=false}
});
when("workspaceSignOut","click",async()=>{try{await db.signOut()}finally{await workspaceChanged();$("workspaceDialog").close()}});
when("workspaceUseLocal","click",async()=>{await switchToLocalLedger("当前显示本机台账。");$("workspaceDialog").close()});
when("workspaceRefresh","click",async()=>{
 const button=$("workspaceRefresh");
 if(inputsLocked){$("workspaceStatus").textContent="请等当前操作完成后再切换。";return;}
 button.disabled=true;$("workspaceStatus").textContent="正在检查工作组连接…";
 try{
   if(!db.account()){if(!await db.resumeWorkspace())return;await workspaceChanged();}
   else await refresh();
   if(db.account()){reflectWorkspace();await loadActivity();}
 }catch(error){$("workspaceStatus").textContent=error.message;}
 finally{button.disabled=false;}
});
when("publicationSubmit","click",async()=>{
 const status=$("publicationResult"),button=$("publicationSubmit"),file=$("publicationPhoto").files[0];
 if(!$("publicationConsent").checked||!file){status.textContent="请选择图片并确认有权公开。";return}
 button.disabled=true;
 let image;
 try{
   image=(await bitmap(file)).bm;
   const canvas=document.createElement("canvas");
   const size=Math.min(1,900/Math.max(image.width,image.height));
   canvas.width=Math.max(1,Math.round(image.width*size));canvas.height=Math.max(1,Math.round(image.height*size));
   const ctx=canvas.getContext("2d");ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
   const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",.86));
   if(!blob)throw Error("图片转换失败。");
   const submitted=await db.publishPhoto(blob);
   if(submitted.status==="queued"){status.textContent="已进入公开发布队列，归档后即可在公开图片中查看。";}else{const url=submitted.url;
   const link=el("a","查看已公开图片");link.href=url;link.target="_blank";link.rel="noopener noreferrer";status.replaceChildren(link);}
   $("publicationPhoto").value="";$("publicationConsent").checked=false;
 }catch(e){status.textContent=e.message}finally{image?.close();button.disabled=false}
});
window.addEventListener("mine-session-expired",()=>perform(workspaceChanged));
window.addEventListener("mine-session-changed",()=>perform(workspaceChanged));
setInterval(()=>{if(db.account()&&!document.hidden&&!inputsLocked&&["overview","analytics"].includes(tab))refresh().catch(()=>{});},15000);
window.addEventListener("focus",()=>{if(!inputsLocked&&["overview","analytics"].includes(tab))perform(refresh)});
if(!inAndroidApp&&"serviceWorker" in navigator)navigator.serviceWorker.register("./sw.js").catch(()=>{});
cameraController=mountCamera({currentModel:()=>!inputsLocked&&!loadingModel&&model,canStart:()=>!inputsLocked,choosePhoto:chooseCaptureFile,draw,labels:names});
videoReview=mountVideoReview({currentModel:()=>loadingModel?null:model,unavailable:()=>inputsLocked||cameraController.busy(),lock:lockInput,actor:()=>db.account()?.name||"本机复核",labels:names});
$("snapOption").hidden=!(/Android|iPhone|iPad/i.test(navigator.userAgent)||navigator.userAgentData?.mobile===true);
reflectWorkspace();
let galleryPage=1,galleryTicket=0;
async function showGallery(page=1){
 const dialog=$("galleryDialog"),grid=$("galleryGrid"),state=$("galleryState"),ticket=++galleryTicket;
 if(!dialog.open)dialog.showModal();
 $("publicationPanel").hidden=!db.account();
 grid.replaceChildren();state.textContent="正在读取公开图片…";
 $("galleryPrev").disabled=$("galleryNext").disabled=true;
 try{
   const entries=await db.publicGallery(page);if(ticket!==galleryTicket||!dialog.open)return;
   galleryPage=entries.page;
   for(const item of entries.items){
     if(!/^[a-f0-9]{64}$/.test(item.sha))continue;
     const file="https://raw.githubusercontent.com/lures2019/lures2019.github.io/mine-approved-media/approved-images/"+item.sha+".jpg";
     const link=el("a"),img=el("img");link.href=file;link.target="_blank";link.rel="noopener noreferrer";
     img.loading="lazy";img.alt="公开图片，另开查看原尺寸";img.src=file;link.append(img,el("small",date(item.publishedAt)));grid.append(link);
   }
   state.textContent=entries.total?"共 "+entries.total+" 张 · 第 "+entries.page+" 页":"暂时没有公开图片。工作组成员可以提交已获授权的副本。";
   $("galleryPrev").disabled=entries.page<=1;$("galleryNext").disabled=entries.page>=entries.pages;
 }catch(e){if(ticket===galleryTicket)state.textContent=e.message;}
}
when("openGallery","click",()=>showGallery());when("closeGallery","click",()=>$("galleryDialog").close());
when("galleryPrev","click",()=>showGallery(galleryPage-1));when("galleryNext","click",()=>showGallery(galleryPage+1));
function openLinkedView(){
 if(["#videoPanel","#videoRecords"].includes(location.hash)){displayTab("capture");document.querySelector(location.hash).scrollIntoView();return;}
 if(location.hash==="#cameraPanel"){displayTab("capture");$("cameraPanel").scrollIntoView();return;}
 if(location.hash==="#public-gallery")return showGallery();
 if(location.hash==="#detect")return startDetection();
 if(location.hash==="#stats")displayTab("analytics");
 if(location.hash==="#field-routes"){displayTab("map");showFieldMap();return;}
 if(location.hash==="#risk-map")displayTab("map");
}
window.addEventListener("hashchange",()=>perform(openLinkedView));
for(const link of document.querySelectorAll('a[href="#videoRecords"],a[href="#videoPanel"]')){
 link.addEventListener("click",e=>{if(location.hash===link.hash){e.preventDefault();openLinkedView();}});
}
// A native select keeps its system picker. Show the full selected value when its closed face is too narrow.
function followSelectLabels(){
 const measure=document.createElement("canvas").getContext("2d"),seen=new WeakSet();
 const selector="label select:not([multiple])";
 function fit(select){
   if(!select.isConnected||!select.clientWidth)return;
   const text=select.selectedOptions[0]?.textContent||"",style=getComputedStyle(select);
   measure.font=style.font;
   const space=select.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)-24;
   const clipped=measure.measureText(text).width>space;
   let note=select.nextElementSibling;
   if(!note?.classList.contains("selected-full")){
     if(!clipped)return;
     note=el("small",null,"selected-full");note.setAttribute("aria-hidden","true");select.after(note);
   }
   if(note.textContent!==text)note.textContent=text;
   note.hidden=!clipped;
 }
 const sizes=new ResizeObserver(entries=>entries.forEach(({target})=>fit(target)));
 function watch(select){
   if(!seen.has(select)){seen.add(select);sizes.observe(select);}
   fit(select);
 }
 document.querySelectorAll(selector).forEach(watch);
 new MutationObserver(records=>{
   for(const {target,addedNodes,removedNodes} of records){
     const owner=target.matches?.("option,optgroup")?target.closest("select"):target;
     if(owner?.matches?.(selector))watch(owner);
     for(const n of addedNodes){if(n.matches?.(selector))watch(n);else n.querySelectorAll?.(selector).forEach(watch);}
     for(const n of removedNodes){
       if(n.isConnected)continue;
       if(seen.has(n)){sizes.unobserve(n);seen.delete(n);}
       n.querySelectorAll?.(selector).forEach(s=>{sizes.unobserve(s);seen.delete(s);});
     }
   }
 }).observe(document.body,{childList:true,subtree:true});
 document.addEventListener("change",e=>{if(e.target.matches?.(selector))fit(e.target);});
}
followSelectLabels();
perform(openLinkedView);
refresh().catch(e=>info("台账读取失败。"+e.message));
