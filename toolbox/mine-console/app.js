import * as db from "./store.js";
import {fieldRoutes} from "./field-routes-data.js";
import {renderDashboard} from "./dashboard.js";
import {renderAnalytics} from "./analytics.js";
import {worklist,periodReport,scopes} from "./worklists.js";
import {branches,names,paperProfile as profile} from "./paths.js";
const $=id=>document.getElementById(id);
let mode="demo", tab="overview", rows=[], active=null, branch="ALL", model=null, photo=null, previewPayload=null;
let inputsLocked=false, noticeTimer;
try{mode=sessionStorage.getItem("mine-console-mode")==="field"?"field":"demo"}catch{}
$("mode").value=mode;
function el(tag,text,cls){const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n}
function btn(text,action,cls="secondary"){const n=el("button",text,cls);n.type="button";n.addEventListener("click",()=>perform(action));return n}
function info(message){$("notice").textContent=message;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>{$("notice").textContent=""},6500)}
async function perform(fn){try{await fn()}catch(err){info(err.message||String(err))}}
function when(id,event,fn){$(id).addEventListener(event,e=>perform(()=>fn(e)))}
function date(v){return new Date(v).toLocaleString("zh-CN",{hour12:false})}
function modeLabel(){return mode==="demo"?"演练台账":"实测台账"}
function equipment(){return {platform:"矿安循迹 / 1.0",workspace:mode,storage:"本设备 IndexedDB",runtime:"ONNX Runtime Web 1.22.0 · WASM",model:model?.name||"本次会话未加载",modelSha256:model?.sha256||null,threshold:model?.threshold??null,geometry:"640 × 640 · 等比填边",profile:profile.name,documentSha256:profile.documentSha256||null,network:navigator.onLine?"浏览器报告联网":"浏览器报告离线",recordUnit:"每张去重图片，不等于独立行为事件"}}
function showEquipment(){const a=equipment();$("equipment").replaceChildren(...[["推理端",a.runtime],["检测器",a.model],["输入规格",a.geometry],["工作阈值",a.threshold??"加载后显示"],["核查规则",a.profile],["数据落点",a.storage]].map(([k,v])=>{const x=el("div");x.append(el("small",k),el("b",String(v)));return x}))}
when("exportEquipment","click",()=>download("矿安循迹-本机配置.json",equipment()));
when("offline","click",async()=>{const target=$("offlineState");if(!("serviceWorker" in navigator)){target.textContent="当前环境不支持离线缓存，请使用本机解压版。";return}
 $("offline").disabled=true;target.textContent="正在准备离线计算组件…";try{const reg=await navigator.serviceWorker.getRegistration("./");if(!reg?.active)throw Error("请稍候刷新，再准备离线组件。");const channel=new MessageChannel();
 await new Promise((resolve,reject)=>{const t=setTimeout(()=>{channel.port1.close();reject(Error("网络超时，请联网重试。"))},90000);channel.port1.onmessage=e=>{clearTimeout(t);channel.port1.close();e.data==="ok"?resolve():reject(Error("缓存写入失败，请检查网络和可用空间。"))};reg.active.postMessage("prepare-runtime",[channel.port2])});
 target.textContent="计算组件已就绪。请联网完成一次默认模型加载，再断网试测一张。"}catch(e){target.textContent=e.message}finally{$("offline").disabled=false}});
function recordTitle(r){return [...new Set(r.detections.map(d=>names[d.classId]))].join("、")||"当前阈值下无候选框"}
function download(name,payload){const a=el("a");const u=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:"application/json"}));a.href=u;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(u),1000)}
async function digest(blob){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",await blob.arrayBuffer())),v=>v.toString(16).padStart(2,"0")).join("")}
function displayTab(value){if(inputsLocked && value!=="capture"){info("正在处理图片，完成后即可切换。");return}tab=value;for(const s of ["overview","capture","cases","map","analytics","reports"])$(s).hidden=value!==s;
 if(value==="analytics")renderAnalytics(rows,mode,focusCase);
 if(value==="capture" && mode==="field")ensureDefault();
 if(value==="map")renderMap();
 document.querySelectorAll("[data-tab]").forEach(b=>{if(b.dataset.tab===value)b.setAttribute("aria-current","page");else b.removeAttribute("aria-current")});window.scrollTo(0,0)}
document.querySelectorAll("[data-tab],[data-go]").forEach(b=>b.addEventListener("click",()=>displayTab(b.dataset.tab||b.dataset.go)));
let workScope="all", workPage=1;
function resetWorkFilters(){workScope="all";workPage=1;$("statusFilter").value="";$("caseQuery").value=""}
function focusCase(r){
 active=r.id;
 if(tab!=="cases"){
  resetWorkFilters();
  const list=worklist(rows,{scope:"all"}),index=rows.findIndex(x=>x.id===r.id);
  workPage=Math.floor(Math.max(0,index)/list.pageSize)+1;
 }
 renderCases();displayTab("cases");$("detail").focus({preventScroll:true});if(innerWidth<711)$("detail").scrollIntoView({block:"start"})
}
function entry(r){const b=btn("",()=>focusCase(r),"entry"+(r.id===active?" selected":""));b.append(el("b",recordTitle(r)),el("span",db.STATUS_LABELS[r.status],"pill "+r.status),el("small",date(r.createdAt)+" · "+r.id.slice(0,8)));return b}
function clearSync(){previewPayload=null;$("syncPreview").hidden=true;$("syncControls").hidden=true;$("pat").value="";$("approve").checked=false;$("syncState").textContent=""}
async function refresh(){
 const from=mode;const records=await db.listCases(from);if(from!==mode)return;
 rows=records;if(!rows.some(r=>r.id===active))active=rows[0]?.id||null;
 const s=db.stats(rows);
 $("scopeTag").textContent=modeLabel()+"  /  本设备";
 $("scopeExplain").textContent=mode==="demo"?"选一张驾驶室图片，看看模型发现了什么。初次使用也可以先走一遍演示。":"在停车或交班后选图检测。已登记的图片和处理记录可在本设备继续查看。";
 $("primary").textContent=mode==="demo"?(rows.length?"查看演示记录":"先看演示"):"查看复核记录";
 $("practice").hidden=mode!=="demo";$("detectPanel").hidden=mode!=="field";$("reportMode").textContent=modeLabel();$("reportStats").textContent=s.total+" 条记录，"+s.boxes+" 个候选框，"+s.rectificationClosed+" 条整改已复验通过。";updatePeriodPreview();
 $("kpis").replaceChildren(...[["已登记图片",s.total],["待复核",s.statusCounts.pending],["待补证",s.statusCounts.uncertain],["整改已闭环",s.rectificationClosed]].map(([k,v])=>{const d=el("div",null,"kpi");d.append(el("span",k),el("strong",String(v)));return d}));
 renderDashboard(s,names);
 if(tab==="analytics")renderAnalytics(rows,mode,focusCase);
 $("latest").replaceChildren(...(rows.length?rows.slice(0,3).map(entry):[el("p","当前台账还没有记录。")]));$("deadlineState").textContent="整改中 "+s.statusCounts.assigned+" 条　·　待复验 "+s.statusCounts.submitted+" 条　·　已过期限 "+s.overdue+" 条";renderCases();showEquipment();
}
async function practice(){
 if(mode!=="demo")throw Error("请先切换到演练台账。");
 for(const [i,c] of [2,4,3].entries()){const desc=["对讲用途待查","张口情境待查","耳侧物体待查"][i];await db.createCase({mode:"demo",imageHash:await digest(new Blob(["mine-demo-v1-"+i])),model:"虚构情境 · "+desc,width:704,height:576,detections:[{classId:c,score:[.82,.74,.63][i],box:[231,142,307,251]}]})}
 await refresh();displayTab("cases");info("三条演练记录已就绪，重复载入会复用原记录。")
}
when("primary","click",async()=>{if(mode==="field"||rows.length)displayTab("cases");else await practice()});when("demoAdd","click",practice);
async function switchWorkspace(value){
 if(inputsLocked){$("mode").value=mode;return}
 mode=value;$("mode").value=mode;
 try{sessionStorage.setItem("mine-console-mode",mode)}catch{}
 active=null;clearSync();clearBackup();resetWorkFilters();releasePhoto();await refresh();
 if(tab==="capture"&&mode==="field")ensureDefault();
}
async function startDetection(){if(mode!=="field")await switchWorkspace("field");displayTab("capture")}
when("startDetection","click",startDetection);when("demoDetect","click",startDetection);
when("mode","change",()=>switchWorkspace($("mode").value));
for(const [key,v] of Object.entries(db.STATUS_LABELS))$("statusFilter").append(new Option(v,key));
function newWorkSearch(){workPage=1;renderCases()}
$("mode").addEventListener("change",resetWorkFilters);
when("statusFilter","change",newWorkSearch);when("caseQuery","input",newWorkSearch);
document.querySelectorAll("[data-work]").forEach(b=>b.addEventListener("click",()=>{workScope=b.dataset.work;$("statusFilter").value="";newWorkSearch()}));
when("casePrev","click",()=>{workPage--;renderCases()});when("caseNext","click",()=>{workPage++;renderCases()});
function renderCases(){
 const list=worklist(rows,{scope:workScope,status:$("statusFilter").value,query:$("caseQuery").value,page:workPage});
 workPage=list.page;
 document.querySelectorAll("[data-work]").forEach(b=>{b.textContent=scopes[b.dataset.work]+" "+list.counts[b.dataset.work];b.setAttribute("aria-pressed",String(b.dataset.work===workScope))});
 const r=list.visible.find(x=>x.id===active)||list.visible[0];active=r?.id||null;
 $("caseCount").textContent="命中 "+list.matched.length+" / 本台账 "+rows.length+" 张"+(workScope==="archived"?" · 含合规、误检与复验通过":workScope==="overdue"?" · 截止日在今天之前且仍在整改或待复验":"");
 $("caseList").replaceChildren(...(list.visible.length?list.visible.map(entry):[el("p","当前条件下没有记录。")]));
 $("casePrev").disabled=list.page<=1;$("caseNext").disabled=list.page>=list.pages;$("casePages").hidden=list.pages<=1;
 $("casePageNumber").textContent="第 "+list.page+" / "+list.pages+" 页";
 const d=$("detail");d.replaceChildren();if(!r){d.append(el("h2","记录详情"),el("p","可修改筛选条件或在图像检测页登记线索。"));return}
 d.append(el("h2",recordTitle(r)),el("p",db.STATUS_LABELS[r.status]+" · "+modeLabel()+" · "+r.model),el("small","记录 "+r.id+" · "+r.width+"×"+r.height));
 const cat=new Set(r.detections.map(b=>b.classId===4?"A5":"A4"));const links=el("div",null,"actions");
 for(const c of cat)links.append(btn("追溯 "+c+" "+branches[c].name,()=>{branch=c;renderMap();displayTab("map")}));
 d.append(links);
 if(r.detections.some(v=>v.classId===2))d.append(el("p","先核实是否属于允许的调度对讲、是否停车，再判断处置。","context"));
 if(r.detections.some(v=>v.classId===4))d.append(el("p","单张张口仅是哈欠候选，应补查连续画面、休息与排班。","context"));
 if(mode==="field"){const rel=el("label","核对原图与候选框（重新选择同一文件）"),file=el("input"),canvas=el("canvas");file.type="file";file.accept="image/jpeg,image/png,image/webp";canvas.hidden=true;rel.append(file);d.append(rel,canvas);file.onchange=()=>perform(async()=>{const f=file.files[0];if(!f)return;if(await digest(f)!==r.imageHash)throw Error("这张图片与记录指纹不同，请重选原件。");const bm=await bitmap(f);draw(canvas,bm,r.detections);bm.close()})}
 const history=el("details");history.open=true;history.append(el("summary","处理经过（"+r.history.length+"）"));const auditList=el("ol");for(const h of r.history){const li=el("li");li.append(el("strong",(db.ACTION_LABELS[h.action]||"登记")+" · "+h.actor),el("div",h.note),el("small",date(h.at)));if(h.evidence)li.append(el("div","复验材料："+h.evidence));if(h.pathReview)li.append(el("div",pathText(h.pathReview),"context"));auditList.append(li)} history.append(auditList);d.append(history);
 d.append(checklistForm(r),pathForm(r));
 if(r.owner)d.append(el("p","整改责任岗位："+r.owner+"　期限："+r.due));
 const form=el("form");form.append(el("h3","登记处置或司机说明"));
 const field=(label,id,kind="input")=>{const lab=el("label",label);const input=el(kind);input.id=id;lab.append(input);form.append(lab);return input};
 const action=field("处理动作","action","select");for(const a of db.allowedActions(r))action.append(new Option(db.ACTION_LABELS[a],a));action.value="comment";
 const actor=field("操作人代号（避免真名）","actor"),note=field("理由或现场补充","note","textarea"),owner=field("整改责任岗位","owner"),due=field("整改期限","due"),ev=field("执行 / 复验依据（材料编号或记录摘要）","evidence","textarea");due.type="date";
 const boxes=el("fieldset");boxes.append(el("legend","本次人工确认可见的框"));r.detections.forEach((b,i)=>{const l=el("label",null,"check"),ch=el("input");ch.type="checkbox";ch.value=i;l.append(ch,document.createTextNode(names[b.classId]+" · "+(b.score*100).toFixed(1)+"%"));boxes.append(l)});form.append(boxes);
 const toggle=()=>{owner.parentNode.hidden=due.parentNode.hidden=action.value!=="assign";ev.parentNode.hidden=!["submit","close"].includes(action.value);boxes.hidden=action.value!=="confirm";if(action.value==="appeal"||action.value==="comment")note.placeholder="可说明车辆状态、调度用途、误认或其他情境";else note.placeholder="简要记录依据，避免姓名、车牌等个人信息"};action.onchange=toggle;toggle();
 const save=el("button","保存处理记录");save.type="submit";const message=el("p",null,"statusmsg");message.setAttribute("role","status");form.append(save,message);d.append(form);
 const shortcuts=el("div",null,"actions");shortcuts.append(btn("司机补充说明",()=>{action.value="comment";toggle();note.focus()}));if(db.allowedActions(r).includes("appeal"))shortcuts.append(btn("对结果提出申诉",()=>{action.value="appeal";toggle();note.focus()}));d.insertBefore(shortcuts,links);
 form.onsubmit=async event=>{event.preventDefault();save.disabled=true;try{const details={actor:actor.value,note:note.value,owner:owner.value,due:due.value,evidence:ev.value,findingIndices:[...boxes.querySelectorAll("input:checked")].map(c=>Number(c.value))};
 await db.transition(r.id,r.revision,action.value,details);clearSync();await refresh();info("已保存，可在处理经过中复查。")}catch(e){message.textContent=e.message}finally{save.disabled=false}};
}
import {renderRiskTree,renderCatalog,renderRiskSearch,factorIndex} from "./risk-tree.js";
import {renderFieldRoutes} from "./field-routes.js";
import {riskCatalog} from "./risk-catalog.js";
function renderMap(){
 const view=$("branchView"),all=$("allRiskRoots");
 $("profileState").textContent=Object.keys(profile.nodes).length+"项因素 · "+profile.chains.length+"条论文代表链 · "+fieldRoutes.length+"条现场排查路径";
 $("jumpFieldRoutes").onclick=()=>{const panel=view.querySelector(".fr-panel");panel.scrollIntoView({block:"start"});panel.querySelector("input").focus({preventScroll:true})};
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
 if(branch==="ALL"){
   view.append(el("h2","五类行为与论文代表链"),el("p","展开行为根节点，查看该行为的上游核查树。不同路径共用的因素可跳转对照。"));
   for(const [code,v] of Object.entries(branches)){
      const d=el("details",null,"rt-root-group"),summary=el("summary");
      const number=profile.chains.filter(c=>c.path.at(-1)===code).length;
      summary.append(el("strong",code+" · "+v.name),el("span",number+" 条代表链 · "+v.coverage));
      d.append(summary,renderRiskTree(profile,code,follow),btn("查看"+v.name+"的现场情境",()=>{
         branch=code;renderMap();view.querySelector(".rt-catalog").scrollIntoView({block:"start"});view.querySelector(".rt-stage > summary")?.focus({preventScroll:true});
      }));view.append(d);
   }
   view.append(factorIndex(profile,follow));
 }else{
   const v=branches[branch];view.append(el("h2",branch+" · "+v.name),el("span",v.coverage,"coverage"),el("p",v.need),renderRiskTree(profile,branch,follow),renderCatalog(riskCatalog.filter(item=>item.branch===branch)));
   view.append(el("h3","现场核实与建议"));const actions=el("ol");v.checks.forEach(x=>actions.append(el("li",x)));view.append(actions);
 }
 view.append(renderFieldRoutes(profile,branch,riskCatalog),el("p","路径提示核查方向。单张图像不能确定事故原因、组织责任或真实事故概率。","rule"));
}
const opinions={unknown:"待补证",supported:"材料支持该核查方向",contradicted:"材料与该假设不符",unrelated:"与本案无关"};
function pathText(p){
 const route=p.nodes.map(key=>profile.nodes[key]||key).join(" → ");
 const source={paper:"论文代表路径",field:"现场排查路径 "+p.source,demo:"早期教学示例",manual:"现场自定"}[p.kind];
 return [source,route||branches[p.branch].name,opinions[p.disposition],"材料："+p.evidence,"建议："+p.advice].join(" ｜ ");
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
 actor.required=evidence.required=type.required=true;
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
   clearSync();await refresh();info("已保存逐项意见和依据，可在处理经过与报告中查看。");
 }catch(e){message.textContent=e.message}finally{save.disabled=!type.value}};
 return section;
}
function pathForm(r){
 const section=el("details");section.append(el("summary","登记本案核查路径与管理建议"));const form=el("form");section.append(form);
 form.append(el("p","选与现场相符的分支与路线，再登记核查意见。证据不足时可保留待补证。"));
 const input=(label,tag,id)=>{const l=el("label",label),x=el(tag);x.id=id;l.append(x);form.append(l);return x};
 const b=input("行为分支","select","pathBranch");for(const [k,v] of Object.entries(branches))b.append(new Option(k+" "+v.name,k));
 b.value=r.detections[0]?.classId===4?"A5":"A4";
 const scenario=input("现场情境","select","pathScenario"),chain=input("选择核查路线","select","pathChain");
 const populate=()=>{
   chain.replaceChildren(new Option("自行填写核查方向","manual"));
   if(!scenario.value){profile.chains.forEach((c,i)=>{if(c.path.at(-1)===b.value)chain.append(new Option(c.theme,String(i)))});}
   else for(const [id,nodes,operation] of fieldRoutes){
     if(operation===scenario.value)chain.append(new Option(nodes.map(k=>profile.nodes[k]).join(" → "),id));
   }
 };
 const fill=()=>{
   scenario.replaceChildren(new Option("论文代表路径或自定",""));
   for(const row of riskCatalog.filter(s=>s.branch===b.value&&fieldRoutes.some(route=>route[2]===s.id)))scenario.append(new Option(row.title,row.id));
   populate();
 };
 b.onchange=fill;scenario.onchange=populate;fill();
 const op=input("核查意见","select","pathOpinion");for(const [key,val] of Object.entries(opinions))op.append(new Option(val,key));
 const actor=input("核查人代号","input","pathActor"),evidence=input("现场材料或待补证据","textarea","pathEvidence"),advice=input("管理建议 / 后续行动","textarea","pathAdvice");const save=el("button","关联到本案并保存");save.type="submit";const msg=el("p");msg.setAttribute("role","status");form.append(save,msg);
 form.onsubmit=async ev=>{ev.preventDefault();save.disabled=true;try{
 const field=fieldRoutes.find(([id])=>id===chain.value),c=/^\d+$/.test(chain.value)?profile.chains[Number(chain.value)]:null;
 const review={branch:b.value,nodes:field?.[1]||c?.path||[],kind:field?"field":c?"paper":"manual",source:field?.[0]|| (c?profile.documentSha256:"manual"),disposition:op.value,evidence:evidence.value,advice:advice.value};
 await db.transition(r.id,r.revision,"comment",{actor:actor.value,note:"登记路径核查："+branches[b.value].name,pathReview:review});await refresh();info("核查方向、出处、现场意见和建议已写入本案。")
 }catch(e){msg.textContent=e.message}finally{save.disabled=false}};return section;
}
function releasePhoto(){photo?.bm?.close();photo=null;$("preview").hidden=true;$("photo").value=$("snap").value="";$("imgState").textContent="";$("found").replaceChildren()}
async function bitmap(f){if(f.size>16*1024*1024)throw Error("请选16 MB以内的图片。");if(!["image/jpeg","image/png","image/webp"].includes(f.type))throw Error("支持 JPEG、PNG、WebP，请先转换格式。");const bm=await createImageBitmap(f);if(bm.width*bm.height>24000000){bm.close();throw Error("图片超过2400万像素，请缩小。")}return bm}
async function choosePhoto(id){const f=$(id).files[0];if(!f)return;releasePhoto();const bm=await bitmap(f);photo={bm,file:f};draw($("preview"),bm,[]);$("imgState").textContent="图片就绪 · "+bm.width+"×"+bm.height}
function draw(c,bm,boxes){const k=Math.min(1,960/bm.width);c.width=Math.round(bm.width*k);c.height=Math.round(bm.height*k);const g=c.getContext("2d");g.drawImage(bm,0,0,c.width,c.height);g.font="bold 15px sans-serif";g.lineWidth=2;
 for(const b of boxes){const [x,y,x2,y2]=b.box.map(x=>x*k),t=names[b.classId]+" "+b.score.toFixed(2);g.strokeStyle="#ffad36";g.strokeRect(x,y,x2-x,y2-y);const baseline=Math.max(17,y);g.fillStyle="#173832";g.fillRect(x,baseline-17,g.measureText(t).width+8,18);g.fillStyle="white";g.fillText(t,x+3,baseline-3)}c.hidden=false}
when("photo","change",()=>choosePhoto("photo"));when("snap","change",()=>choosePhoto("snap"));
let loadingModel=null,defaultAttempted=false;
function updateDetectorControls(){
 for(const id of ["mode","photo","snap"])$(id).disabled=inputsLocked;
 for(const id of ["localModel","retryModel","modelInfo","weights"])$(id).disabled=inputsLocked||Boolean(loadingModel);
 $("infer").disabled=inputsLocked||!model;
}
function lockInput(value){inputsLocked=value;updateDetectorControls()}
function ensureDefault(){
 if(!model&&!loadingModel&&!defaultAttempted)prepareModel();
}
function prepareModel(manual=false){
 if(loadingModel)return loadingModel;
 defaultAttempted=true;
 const state=$("modelState"),meter=$("modelMeter");
 $("retryModel").hidden=true;meter.hidden=manual;meter.value=0;
 state.textContent=manual?"正在校验所选模型…":"正在查找本设备的模型缓存…";
 loadingModel=Promise.resolve().then(async()=>{
   let suffix="";
   if(manual){
     const files=[$("modelInfo").files[0],$("weights").files[0]];
     if(files.some(file=>!file))throw Error("手动导入需选清单和ONNX；也可以点击“重新加载默认模型”。");
     const {loadDetector}=await import("./infer.js");
     model=await loadDetector(...files);
   }else{
     const {loadDefaultModel}=await import("./default-model.js");
     let lastPercent=-1,lastStage="";
     const result=await loadDefaultModel((bytes,total,stage)=>{
       const percent=Math.floor(100*bytes/total);
       if(percent!==lastPercent||stage!==lastStage){
         meter.value=percent;state.textContent=stage+" · "+percent+"%";
         lastPercent=percent;lastStage=stage;
       }
     });
     model=result.model;
     suffix=result.persisted?(result.downloaded?"模型已缓存":"已使用本机缓存"):"本次会话可用，浏览器未能保留完整缓存";
   }
   state.textContent="已就绪 · "+model.name+(suffix?" · "+suffix:"");
   showEquipment();
 }).catch(e=>{
   state.textContent="加载失败："+(e.message==="Failed to fetch"?"网络暂时不可用，请联网重试。已校验的分片可复用。":e.message);
   $("retryModel").hidden=false;
 }).finally(()=>{loadingModel=null;meter.hidden=true;updateDetectorControls()});
 updateDetectorControls();return loadingModel;
}
when("retryModel","click",()=>prepareModel());when("localModel","click",()=>prepareModel(true));
when("infer","click",async()=>{if(mode!=="field"||!model||!photo)throw Error("请先加载模型并选择图片。");lockInput(true);$("imgState").textContent="推理中，请保持页面打开…";try{const {bm,file}=photo;const hash=await digest(file),infer=await import("./infer.js"),detections=await infer.detectImage(bm);
 const {record,duplicate}=await db.createCase({mode,imageHash:hash,model:model.name+" @"+model.sha256,detections,width:bm.width,height:bm.height});draw($("preview"),bm,detections);$("found").replaceChildren(...detections.map(b=>el("li",names[b.classId]+" · "+(100*b.score).toFixed(1)+"%")),$("reviewResult")||btn("打开对应复核记录",()=>focusCase(record)));
 $("imgState").textContent=duplicate?"已登记过同一图片，沿用原记录。":"检测结束，已登记 "+detections.length+" 个候选框。";active=record.id;clearSync();await refresh()}catch(e){$("imgState").textContent="检测失败："+e.message}finally{lockInput(false)}});
when("exportReview","click",()=>download("矿安循迹-"+mode+"-工作报告.json",db.reportData(rows,mode)));
when("exportQueue","click",()=>{const candidates=rows.filter(r=>["uncertain","dismissed"].includes(r.status)||r.history.some(h=>h.action==="appeal"));download("矿安循迹-"+mode+"-待复标.json",{schema:"drivecue-relabel/1",mode,generatedAt:new Date().toISOString(),status:"待授权原件与独立人工重标",samples:candidates.map(r=>({imageSha256:r.imageHash,sourceCase:r.id,model:r.model,width:r.width,height:r.height,predictions:r.detections,reason:r.status}))})});
function printCases(records,title,scopeNote){
 const p=$("paper"),s=db.stats(records);
 p.replaceChildren(el("h1",title),el("p",modeLabel()+" · 生成于 "+date(Date.now())),el("p",scopeNote),
  el("p","候选框 "+s.boxes+" 个，整改复验通过 "+s.rectificationClosed+" 条。 "+names.map((n,i)=>n+" "+s.classCounts[i]).join(" / ")));
 for(const r of records){
  const a=el("article");a.append(el("h2",recordTitle(r)+" · "+db.STATUS_LABELS[r.status]),el("p","记录 "+r.id+" · "+r.model+" · 登记于 "+date(r.createdAt)),el("small","责任岗位 "+(r.owner||"尚未派发")+" · 期限 "+(r.due||"—")));
  for(const h of r.history){a.append(el("p",date(h.at)+" "+h.actor+" · "+(db.ACTION_LABELS[h.action]||"登记")+" · "+h.note+(h.evidence?" · "+h.evidence:"")));if(h.pathReview)a.append(el("p",pathText(h.pathReview)))}
  p.append(a)
 }
 window.print()
}
when("print","click",()=>printCases(rows,"运输安全复核报告","本设备完整台账，共 "+rows.length+" 张去重图片。"));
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
$("mode").addEventListener("change",clearBackup);
when("backup","change",async()=>{backupReport=null;$("restore").disabled=true;const f=$("backup").files[0];if(!f)return;
 try{if(f.size>32*1024*1024)throw Error("备份超过32 MiB");const v=JSON.parse(await f.text());if(v.schema!=="drivecue-local-report/1"||v.mode!==mode||!Array.isArray(v.cases))throw Error("文件类型或台账不匹配，请检查当前台账。");
 backupReport=v;$("backupPreview").textContent="即将核验 "+v.cases.length+" 条"+modeLabel()+"记录。确认后才写入。";$("restore").disabled=false}catch(e){$("backupPreview").textContent=e.message}});
when("restore","click",async()=>{if(!backupReport)return;$("restore").disabled=true;try{const result=await db.restoreReport(backupReport,mode);clearBackup();clearSync();await refresh();$("backupPreview").textContent="恢复完成：新增 "+result.added+" 条，相同跳过 "+result.unchanged+" 条。"}catch(e){$("backupPreview").textContent=e.message;$("restore").disabled=false}});
when("showSync","click",()=>{clearSync();previewPayload=db.publicSummary(rows,mode);$("syncPreview").textContent=JSON.stringify(previewPayload,null,2);$("syncPreview").hidden=false;$("syncControls").hidden=!previewPayload.eligible;$("syncState").textContent=previewPayload.eligible?"仅发送上方固定字段。请在自己的设备上操作。":"本台账不足10张，已限制同步。可导出本地报告。"});
when("repo","input",clearSync);when("sync","click",async()=>{const secret=$("pat").value;$("pat").value="";$("sync").disabled=true;try{const result=await db.syncSummary({repo:$("repo").value.trim(),mode,token:secret,confirmed:$("approve").checked,preview:previewPayload});$("syncState").textContent=(result.unchanged?"相同摘要已存在 · ":"已同步 · ")+result.path}catch(e){$("syncState").textContent=e.message}finally{$("sync").disabled=false;$("approve").checked=false}});
window.addEventListener("focus",()=>{if(!inputsLocked&&["overview","analytics"].includes(tab))perform(refresh)});
if("serviceWorker" in navigator)navigator.serviceWorker.register("./sw.js").catch(()=>{});
function openLinkedView(){
 if(location.hash==="#detect")return startDetection();
 if(location.hash==="#stats")displayTab("analytics");
 if(location.hash==="#risk-map")displayTab("map");
}
window.addEventListener("hashchange",()=>perform(openLinkedView));
refresh().then(openLinkedView).catch(e=>info("无法打开本机台账："+e.message));
