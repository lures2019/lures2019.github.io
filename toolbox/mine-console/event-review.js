import {account,archiveInfo,eventMedia,eventReview,saveEventReview} from "./workspace.js";
import {fieldProfile,fieldLabels,names} from "./paths.js";
import {fieldRoutes} from "./field-routes-data.js";
import {riskCatalog} from "./risk-catalog.js";

const classStates={pending:"待复核",confirmed:"已确认",excluded:"已排除",uncertain:"依据不足"};
const pathStates={supported:"材料支持",excluded:"已排除",uncertain:"依据不足"};
const frameNames={photo:"触发抓拍","frame-middle":"过程抓拍","frame-end":"末段抓拍"};
const scenarios=new Map(riskCatalog.map(row=>[row.id,row]));
const routes=[
  ...fieldProfile.chains.map(c=>({id:c.id,nodes:c.path,title:c.title,check:c.action})),
  ...fieldRoutes.map(([id,nodes,scenario])=>{
    const item=scenarios.get(scenario);
    return {id,nodes,title:item.title,check:item.evidence};
  })
].map(row=>({...row,flow:row.nodes.map(n=>fieldLabels[n]).join(" → ")}));
const routeIndex=new Map(routes.map(row=>[row.id,row]));
const time=new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai",dateStyle:"medium",timeStyle:"medium",hour12:false});
const stamp=value=>time.format(new Date(value));
let activeClose;

function el(tag,text,cls){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  if(cls)node.className=cls;
  return node;
}
function button(text,handler,cls="secondary"){
  const node=el("button",text,cls);
  node.type="button";node.addEventListener("click",handler);
  return node;
}
function label(text,control){
  control.setAttribute("aria-label",text);
  const node=el("label",text);node.append(control);return node;
}
function select(choices,placeholder){
  const node=el("select");
  if(placeholder)node.add(new Option(placeholder,""));
  for(const [value,text] of Object.entries(choices))node.add(new Option(text,value));
  node.required=Boolean(placeholder);
  return node;
}
function note(max,placeholder){
  const node=el("textarea");node.rows=2;node.maxLength=max;node.placeholder=placeholder;
  return node;
}
function details(title){
  const node=el("details");node.append(el("summary",title));return node;
}
function logItem(entry){
  const path=entry.kind==="path"?routeIndex.get(entry.routeId):null;
  const item=el("li");
  item.append(el("strong",names[entry.classId]+" · "+(path?pathStates:classStates)[entry.status]));
  if(path)item.append(el("div",path.flow+" · "+path.id,"er-flow"));
  item.append(el("div",entry.evidence));
  if(entry.advice)item.append(el("div","下一步　"+entry.advice));
  item.append(el("small",entry.actor+" · "+stamp(entry.at)+" 北京时间 · 修订 "+entry.revision));
  return item;
}

function routePicker(classId){
  const branch=classId===4?"A5":"A4";
  const scope=select({[branch]:"与"+fieldLabels[branch]+"相关",all:"全部行为分支"});
  const search=el("input");search.type="search";search.maxLength=100;search.placeholder="如休息、对讲机或路径编号";
  const choice=el("select");choice.required=true;
  const detail=el("p",null,"er-route-detail"),count=el("small");
  function describe(){
    const row=routeIndex.get(choice.value);
    detail.hidden=!row;
    if(row)detail.replaceChildren(el("strong",row.title),el("span",row.flow),el("span","核对材料　"+row.check),el("small",row.id));
  }
  function filter(){
    const current=choice.value,terms=search.value.normalize("NFKC").toLowerCase().trim().split(/\s+/).filter(Boolean);
    const matches=routes.filter(row=>(scope.value==="all"||row.nodes.at(-1)===branch)&&
      terms.every(t=>[row.id,row.flow,row.title,row.check,...row.nodes].join(" ").toLowerCase().includes(t)));
    choice.replaceChildren(new Option("请选择已核查的路径",""),...matches.map(r=>new Option(r.title+" · "+r.flow+" · "+r.id,r.id)));
    if(matches.some(row=>row.id===current))choice.value=current;
    count.textContent=matches.length?"匹配 "+matches.length+" 条":"没有匹配路径，可修改关键词或选择全部行为分支。";
    describe();
  }
  scope.onchange=filter;search.oninput=filter;choice.onchange=describe;filter();
  const filters=el("div",null,"er-filters");
  filters.append(label("查找范围",scope),label("搜索路径",search));
  const panel=el("div");panel.append(filters,label("核查路径",choice),count,detail);
  return {panel,choice,reset(){choice.value="";describe();}};
}

function classEditor(classId,submit){
  const editor=el("div");
  const status=select(classStates,"请选择结论"),evidence=note(800,"写明画面所见、当班记录或仍缺少的材料");evidence.required=true;
  const form=el("form"),fields=el("fieldset"),save=el("button","保存类别结论");
  const warning=el("p",null,"er-warning");warning.hidden=true;
  fields.append(label("类别结论",status),label("复核依据（必填）",evidence),warning,save);
  form.append(fields);
  const pathBox=details("登记现场核查路径"),pathForm=el("form"),pathFields=el("fieldset");
  const picker=routePicker(classId),pathStatus=select(pathStates,"请选择核实结果");
  const pathEvidence=note(800,"写明材料出处、时间及其支持或排除的具体环节"),advice=note(600,"如责任岗位、完成时间或复验安排");
  pathEvidence.required=true;
  const hint=el("p",null,"er-note"),savePath=el("button","保存路径核实");
  pathFields.append(picker.panel,label("路径核实结果",pathStatus),hint,label("路径依据（必填）",pathEvidence),label("下一步安排（选填）",advice),savePath);
  pathForm.append(pathFields);pathBox.append(pathForm);
  editor.append(form,pathBox);
  form.onsubmit=e=>{e.preventDefault();submit({classId,status:status.value,evidence:evidence.value},()=>{status.value="";evidence.value="";});};
  pathForm.onsubmit=e=>{e.preventDefault();submit({classId,routeId:picker.choice.value,pathStatus:pathStatus.value,evidence:pathEvidence.value,advice:advice.value},()=>{
    picker.reset();pathStatus.value="";pathEvidence.value="";advice.value="";
  });};
  let hasPaths=false;
  function showWarning(){
    warning.hidden=!hasPaths||!status.value||status.value==="confirmed";
    warning.textContent="改判将撤下本类别当前关联的路径结论。原依据保留在复核历史中。";
  }
  status.onchange=showWarning;
  return {editor,update(current,paths,busy,stale){
    fields.disabled=pathFields.disabled=busy;
    save.disabled=savePath.disabled=stale;
    pathStatus.querySelector('[value="supported"]').disabled=current.status!=="confirmed";
    if(current.status!=="confirmed"&&pathStatus.value==="supported")savePath.disabled=true;
    pathStatus.onchange=()=>{savePath.disabled=stale||(pathStatus.value==="supported"&&current.status!=="confirmed");};
    hint.textContent=current.status==="confirmed"?"材料支持的路径将进入周期统计。":"如需登记「材料支持」，先保存本类别的「已确认」结论。";
    hasPaths=paths.length>0;showWarning();
  }};
}

export async function openEventReview(id,{onCase,onSave}={}){
  activeClose?.(false);
  const member=account();
  if(!member)throw Error("请先登录工作组再打开现场事件。");
  const opener=document.activeElement;
  const dialog=el("dialog");dialog.id="eventReviewDialog";dialog.setAttribute("aria-labelledby","er-title");
  const head=el("div",null,"er-head"),headText=el("div"),title=el("h2","事件逐类复核");title.id="er-title";
  const subtitle=el("small","正在读取现场留证…");headText.append(title,subtitle);
  const body=el("div",null,"er-body"),state=el("p",null,"er-state");state.setAttribute("role","status");
  const toolbar=el("div",null,"er-toolbar"),reload=button("刷新当前结论",refreshReview);
  toolbar.append(state,reload);
  let info,review,busy=false,stale=false,closed=false,mediaURL,mediaTicket=0;
  const tabs=el("div",null,"er-class-list"),sections=el("div"),history=details("复核历史"),historyList=el("ol",null,"er-records");
  const media=el("div",null,"er-media"),classViews=new Map(),mediaState=el("small");
  const releases=new AbortController();
  function releaseMedia(){
    mediaTicket++;
    const video=media.querySelector("video");
    if(video){video.pause();video.removeAttribute("src");video.load();}
    media.replaceChildren();mediaState.textContent="";
    if(mediaURL){URL.revokeObjectURL(mediaURL);mediaURL=null;}
  }
  function close(restore=true){
    if(closed)return;
    closed=true;releaseMedia();releases.abort();
    if(dialog.open)dialog.close();
    dialog.replaceChildren();dialog.remove();
    classViews.clear();info=review=null;
    if(activeClose===close)activeClose=null;
    if(restore&&account()===member){
      const target=opener?.isConnected?opener:document.querySelector('[data-mg-event="'+CSS.escape(id)+'"]');
      target?.focus({preventScroll:true});
    }
  }
  activeClose=close;
  for(const event of ["mine-session-expired","mine-session-changed","mine-workspace-reset","pagehide"]){
    window.addEventListener(event,()=>close(false),{signal:releases.signal});
  }
  dialog.addEventListener("cancel",e=>{e.preventDefault();close();});
  dialog.addEventListener("close",()=>close());
  head.append(headText,button("关闭",()=>close()));dialog.append(head,body,toolbar);
  document.body.append(dialog);dialog.showModal();
  function current(){
    if(account()!==member)close(false);
    return !closed;
  }
  async function showMedia(kind){
    if(!current())return;
    releaseMedia();const ticket=mediaTicket;
    mediaState.textContent="正在读取工作组原件…";
    try{
      const blob=await eventMedia(id,kind);
      if(!current()||ticket!==mediaTicket)return;
      const frame=info.frames?.find(f=>f.kind===kind);
      const expected=kind==="clip"?info.clipSha256:frame?.sha256||info.photoSha256;
      const digest=await crypto.subtle.digest("SHA-256",await blob.arrayBuffer());
      if(!current()||ticket!==mediaTicket)return;
      if(Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("")!==expected)throw Error("原件与工作组指纹不一致，请重新读取。");
      mediaURL=URL.createObjectURL(blob);
      const item=el(kind==="clip"?"video":"img");
      if(kind==="clip"){item.controls=true;item.playsInline=true;item.setAttribute("aria-label","现场原始短视频");}
      else item.alt=info.station+" · "+frameNames[kind]+"原图";
      item.addEventListener("error",()=>{if(current()&&ticket===mediaTicket)mediaState.textContent="浏览器未能解码原件，可重试或从工单导出查看。";});
      item.src=mediaURL;
      media.replaceChildren(item,button("收起原件",releaseMedia));
      const offset=(Date.parse(info.triggeredAt)-Date.parse(info.clipStart))/1000;
      if(kind==="clip"&&offset>0){
        const locate=button("定位触发点",()=>{item.currentTime=Math.min(item.duration,offset);});
        locate.disabled=true;item.addEventListener("loadedmetadata",()=>{locate.disabled=false;},{once:true});media.append(locate);
      }
      mediaState.textContent=kind==="clip"?"录像开始于 "+stamp(info.clipStart)+" 北京时间"+(offset>0?" · 第 "+offset.toFixed(1)+" 秒触发":""):
        frameNames[kind]+" · "+stamp(frame?.at||info.frameAt)+" 北京时间"+(kind==="photo"?" · 模型候选框对应此帧":" · 过程画面");
    }catch(e){if(current()&&ticket===mediaTicket)mediaState.textContent=e.message;}
  }
  function renderEvidence(){
    const source=el("section",null,"er-source"),actions=el("div",null,"er-media-actions");
    source.append(el("h3","现场留证"));
    actions.append(button("查看原始抓拍",()=>showMedia("photo")));
    for(const frame of info.frames||[]){
      if(frame.kind!=="photo"&&frameNames[frame.kind])actions.append(button("查看"+frameNames[frame.kind],()=>showMedia(frame.kind)));
    }
    if(info.clipBytes)actions.append(button("查看原始短视频",()=>showMedia("clip")));
    const clip=info.clipState==="interrupted"?"已留存可用时段":info.clipBytes?"已留存短视频":"仅有抓拍";
    source.append(el("p",clip+(info.clipNote?" · "+info.clipNote:"")),actions,mediaState,media);
    const more=details("事件与工单编号");
    more.append(el("p","事件　"+id),el("p","工单　"+info.caseId));
    if(onCase)source.append(button("打开关联工单",async()=>{
      if(!current())return;
      try{
        await onCase(info.caseId);
        if(current()){close(false);document.getElementById("detail")?.focus({preventScroll:true});}
      }catch(e){if(current())state.textContent="工单未能打开。"+e.message;}
    },"link"));
    source.append(more);return source;
  }
  function activate(classId){
    for(const [key,view] of classViews){
      view.tab.setAttribute("aria-pressed",String(classId===key));view.section.hidden=classId!==key;
    }
  }
  function build(){
    subtitle.textContent=info.station+" · "+stamp(info.frameAt)+" 北京时间";
    const main=el("section",null,"er-review");
    main.append(el("h3","按触发类别复核"),el("p",member.role==="safety"?"选择类别，核对原件和当班材料后记录结论。":"驾驶员可查看当班依据与复核历史。结论由工作组安全员登记。"),tabs,sections);
    for(const {classId} of review.classes){
      const tab=button("",()=>activate(classId)),section=el("section",null,"er-class"),summary=el("div",null,"er-current"),paths=el("ul",null,"er-records");
      tab.dataset.erClass=classId;tabs.append(tab);
      const clue=classId===4?"核对连续画面、当班时长与休息记录，区分哈欠和说话等动作。":"核实车辆是否正在作业、物品用途及适用的当班规程。";
      section.append(summary,el("p",clue,"er-note"),paths);
      const edit=member.role==="safety"?classEditor(classId,save):null;
      if(edit)section.append(edit.editor);
      classViews.set(classId,{tab,section,summary,paths,edit});sections.append(section);
    }
    const layout=el("div",null,"er-layout");layout.append(renderEvidence(),main);
    history.append(historyList);body.replaceChildren(layout,history);
    activate(review.classes[0].classId);sync();
  }
  function sync(){
    reload.disabled=busy;
    for(const current of review.classes){
      const {classId}=current,view=classViews.get(classId),label=classStates[current.status];
      view.tab.replaceChildren(el("strong",names[classId]),el("span",label));view.tab.dataset.status=current.status;
      view.summary.replaceChildren(el("strong",names[classId]+" · "+label));
      if(current.at)view.summary.append(el("div",current.evidence),el("small",current.actor+" · "+stamp(current.at)+" 北京时间"));
      const paths=review.paths.filter(p=>p.classId===classId);
      view.paths.hidden=!paths.length;view.paths.replaceChildren(...paths.map(logItem));
      view.edit?.update(current,paths,busy,stale);
    }
    history.firstChild.textContent="复核历史（"+review.history.length+"）";
    historyList.replaceChildren(...review.history.slice().reverse().map(logItem));
    if(!review.history.length)historyList.append(el("li","暂未登记人工复核。"));
  }
  async function refreshReview(){
    if(busy||!current())return;
    busy=true;reload.disabled=true;if(review)sync();
    state.textContent="正在读取最新复核…";
    try{
      if(!info){
        const [archive,latest]=await Promise.all([archiveInfo(id),eventReview(id)]);
        if(!current())return;
        info=archive.event;review=latest.review;build();
      }else{
        const latest=await eventReview(id);if(!current())return;
        review=latest.review;
      }
      state.textContent=stale?"已刷新至修订 "+review.revision+"，请将最新结论与保留的草稿核对后再提交。":"已读取修订 "+review.revision+"。";
      stale=false;
    }catch(e){if(current()){if(!info)subtitle.textContent="现场留证暂未载入";state.textContent=e.message;}}
    finally{if(current()){busy=false;reload.disabled=false;if(review)sync();}}
  }
  async function save(patch,clear){
    if(busy||stale||!current())return;
    if(!patch.evidence.trim()){state.textContent="请填写能核对的现场观察或材料依据。";return;}
    busy=true;state.textContent="正在保存…";sync();
    try{
      const result=await saveEventReview(id,{...patch,revision:review.revision});
      Promise.resolve().then(()=>{if(account()===member)return onSave?.();}).catch(()=>{if(current())state.textContent+=" 请刷新看板以查看最新汇总。";});
      if(!current())return;
      review=result.review;clear();
      state.textContent=names[patch.classId]+"的"+(patch.routeId?"路径核实":"类别结论")+"已保存 · 修订 "+review.revision+"。";
    }catch(e){
      if(!current())return;
      stale=e.status===409||/另一台设备|版本冲突|刷新当前结论/.test(e.message);
      state.textContent=stale?"其他设备已更新此事件。草稿已保留，请刷新当前结论后核对。":e.message;
    }finally{if(current()){busy=false;sync();}}
  }
  await refreshReview();
}
