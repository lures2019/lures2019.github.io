import {fieldRoutes,factorChecks} from "./field-routes-data.js";
import {fieldLabels} from "./paths.js";

const pageSize=6;
const layerNames={A:"驾驶行为",P:"人车与环境",S:"班组监督",O:"管理安排"};
const normalize=text=>text.normalize("NFKC").toLocaleLowerCase().trim();
const routeLabel=row=>row.nodes.slice().reverse().map(code=>fieldLabels[code]).join(" › ");

function element(tag,text,cls){
  const item=document.createElement(tag);
  if(text!==undefined)item.textContent=text;
  if(cls)item.className=cls;
  return item;
}
function button(text,cls){
  const item=element("button",text,cls);
  item.type="button";
  return item;
}
function labelled(text,input){
  const label=element("label",text);
  input.setAttribute("aria-label",text);
  label.append(input);
  return label;
}
function disclosure(title){
  const details=element("details");
  details.append(element("summary",title));
  return details;
}

// A node belongs to a complete downstream prefix within one scenario. Identically
// named factors further up different branches must not create a new route.
function scenarioTree(rows){
  const root={children:new Map()};
  for(const row of rows){
    let parent=root;
    for(const code of row.nodes.slice().reverse()){
      if(!parent.children.has(code)){
        const prefix=parent.prefix?parent.prefix+"/"+code:code;
        parent.children.set(code,{code,prefix,children:new Map(),first:row});
      }
      parent=parent.children.get(code);
    }
    parent.terminal=row;
  }
  return root.children.values().next().value;
}

export function renderFieldRoutes(profile,branch,catalog){
  const panel=element("section",undefined,"fr-panel");
  panel.setAttribute("aria-label","现场排查路径");
  const byId=new Map(catalog.map(s=>[s.id,s]));
  const indexed=fieldRoutes.filter(([,nodes])=>branch==="ALL"||nodes.at(-1)===branch).map(([id,nodes,scenarioId])=>{
    const s=byId.get(scenarioId);
    const search=normalize([id,...nodes.map(code=>[code,profile.nodes[code],fieldLabels[code],factorChecks[code]].join(" ")),
      s.stage,s.title,s.evidence,s.action,...s.clues].join(" "));
    return {id,nodes,s,search};
  });
  const title=element("h3","现场排查路径");
  const intro=element("p","选择现场情境，从驾驶行为沿分支向上游核查。点一个节点可查看该查的记录。","fr-intro");
  const controls=element("div",undefined,"fr-filters");
  const query=element("input"),branchChoice=element("select"),stageChoice=element("select"),sceneChoice=element("select");
  query.type="search";query.maxLength=100;query.autocomplete="off";query.placeholder="输入情境、因素或路径编号";
  branchChoice.append(new Option("全部行为",""));
  for(const code of Object.keys(profile.nodes).filter(code=>code.startsWith("A")))branchChoice.append(new Option(fieldLabels[code],code));
  if(branch!=="ALL"){branchChoice.value=branch;branchChoice.disabled=true}
  function updateOptions(select,all,entries){
    const previous=select.value;
    select.replaceChildren(new Option(all,""),...Array.from(entries,([value,text])=>new Option(text,value)));
    if([...select.options].some(opt=>opt.value===previous))select.value=previous;
  }
  function configureStages(){
    const rows=indexed.filter(row=>!branchChoice.value||row.nodes.at(-1)===branchChoice.value);
    const stages=new Map(rows.map(({s})=>[s.stage,s.stage]));
    updateOptions(stageChoice,"全部环节",stages);
    configureScenes();
  }
  function relevant(row){
    return (!branchChoice.value||row.nodes.at(-1)===branchChoice.value)&&(!stageChoice.value||row.s.stage===stageChoice.value);
  }
  function configureScenes(){
    const scenes=new Map(indexed.filter(relevant).map(({s})=>[s.id,s.title]));
    updateOptions(sceneChoice,"全部情境",scenes);
  }
  configureStages();
  controls.append(labelled("查找路径",query),labelled("行为分支",branchChoice),
    labelled("作业环节",stageChoice),labelled("现场情境",sceneChoice));

  const line=element("p",undefined,"fr-count"),results=element("div",undefined,"fr-list"),pages=element("div",undefined,"fr-pages");
  const graph=element("section",undefined,"fr-mindmap"),directory=disclosure("按列表查看匹配路径");
  directory.className="fr-directory";
  graph.setAttribute("aria-label","核查思维导图");
  line.setAttribute("role","status");
  const prev=button("上一页","secondary"),next=button("下一页","secondary"),pageText=element("span");
  pages.append(prev,pageText,next);
  directory.append(results,pages);
  panel.append(title,intro,controls,line,graph,directory);

  let selected=[],active=null,sceneRows=[],root=null,page=0;
  let inspected="",opened=new Set();
  function activate(row,focusPrefix){
    // The map reflects the filtered set, even if the same scenario is still selected.
    active=row;
    sceneRows=selected.filter(other=>other.s.id===row.s.id);
    root=scenarioTree(sceneRows);
    const path=row.nodes.slice().reverse();
    opened=new Set(path.map((_,i)=>path.slice(0,i+1).join("/")));
    inspected=focusPrefix||path[0];
  }
  function markDirectory(){
    for(const card of results.children)card.dataset.active=String(card.dataset.fieldRoute===active?.id);
  }
  function drawMap(focusPrefix){
    graph.hidden=!active;
    if(!active){graph.replaceChildren();delete graph.dataset.activeRoute;return}
    graph.dataset.activeRoute=active.id;
    graph.dataset.scenarioId=active.s.id;
    graph.toggleAttribute("data-compact-depth",sceneRows.every(row=>row.nodes.length<=4));
    const header=element("div",undefined,"fr-map-head"),caption=element("div");
    caption.append(element("small",active.s.stage+" · "+sceneRows.length+" 条路径","fr-stage"),element("h4",active.s.title));
    const choice=element("select");
    choice.append(...sceneRows.map(row=>new Option(routeLabel(row),row.id)));
    choice.value=active.id;
    choice.addEventListener("change",()=>{
      const target=sceneRows.find(row=>row.id===choice.value);
      activate(target);page=Math.floor(selected.indexOf(target)/pageSize);drawMap();drawDirectory();
      graph.querySelector(".fr-map-head select").focus({preventScroll:true});
    });
    header.append(caption,labelled("当前路径",choice));

    const canvas=element("div",undefined,"fr-canvas"),tree=element("ul",undefined,"fr-tree");
    tree.setAttribute("aria-label","从驾驶行为回溯上游因素");
    const currentPath=active.nodes.slice().reverse().join("/");
    let inspectionCode=root.code;
    function focusNode(prefix){
      tree.querySelector('[data-prefix="'+prefix+'"] > .fr-map-node')?.focus({preventScroll:true});
    }
    function checkNote(code,cls){
      const note=element("div",undefined,cls);
      note.setAttribute("role","status");
      note.dataset.nodeCode=code;
      note.append(element("strong",fieldLabels[code]+"怎么查"),element("p",factorChecks[code]));
      return note;
    }
    function drawNode(node,parentPrefix){
      const onPath=currentPath===node.prefix||currentPath.startsWith(node.prefix+"/");
      const li=element("li",undefined,"fr-map-branch");
      li.dataset.prefix=node.prefix;li.dataset.layer=node.code[0];li.dataset.onPath=String(onPath);
      if(node.terminal)li.dataset.terminalRoute=node.terminal.id;
      const target=button(undefined,"fr-map-node");
      target.dataset.nodeCode=node.code;target.dataset.layer=node.code[0];target.dataset.onPath=String(onPath);
      const inspecting=node.prefix===inspected;
      if(inspecting)inspectionCode=node.code;
      target.setAttribute("aria-pressed",String(inspecting));
      target.append(element("small",layerNames[node.code[0]]),element("strong",fieldLabels[node.code]));
      li.append(target);
      if(inspecting)li.append(checkNote(node.code,"fr-inline-check"));
      if(node.children.size){
        target.setAttribute("aria-expanded",String(opened.has(node.prefix)));
        const children=element("ul");
        children.hidden=!opened.has(node.prefix);
        for(const child of node.children.values())children.append(drawNode(child,node.prefix));
        li.append(children);
      }
      function toggleOrInspect(){
        if(!onPath){
          const row=node.terminal||node.first;
          activate(row,node.prefix);page=Math.floor(selected.indexOf(row)/pageSize);drawDirectory();
        }else{
          const alreadyInspected=inspected===node.prefix;
          inspected=node.prefix;
          if(node.children.size){
            if(alreadyInspected&&opened.has(node.prefix))opened.delete(node.prefix);
            else opened.add(node.prefix);
          }
        }
        drawMap(node.prefix);
      }
      target.addEventListener("click",toggleOrInspect);
      target.addEventListener("keydown",event=>{
        if(event.altKey||event.metaKey||event.ctrlKey)return;
        const visible=[...tree.querySelectorAll(".fr-map-node")].filter(item=>!item.closest("[hidden]"));
        const pos=visible.indexOf(target);
        switch(event.key){
          case "ArrowDown":visible[Math.min(pos+1,visible.length-1)]?.focus();break;
          case "ArrowUp":visible[Math.max(pos-1,0)]?.focus();break;
          case "Home":visible[0]?.focus();break;
          case "End":visible.at(-1)?.focus();break;
          case "ArrowRight":
            if(node.children.size&&!opened.has(node.prefix))toggleOrInspect();
            else if(node.children.size)focusNode(node.children.values().next().value.prefix);
            break;
          case "ArrowLeft":
            if(node.children.size&&opened.has(node.prefix)){inspected=node.prefix;opened.delete(node.prefix);drawMap(node.prefix)}
            else if(parentPrefix)focusNode(parentPrefix);
            break;
          default:return;
        }
        event.preventDefault();
      });
      return li;
    }
    tree.append(drawNode(root,null));canvas.append(tree);
    const note=checkNote(inspectionCode,"fr-node-check");
    const material=disclosure("现场依据与处置建议");material.className="fr-guidance";
    material.open=graph.querySelector(".fr-guidance")?.open??false;
    const dl=element("dl");
    for(const [heading,text] of [["可见线索",active.s.clues.length?active.s.clues.join("、"):"需调阅现场或车辆记录。"],
      ["先看现场",active.s.evidence],["下一步",active.s.action]])dl.append(element("dt",heading),element("dd",text));
    material.append(dl);
    const workspace=element("div",undefined,"fr-workarea"),inspection=element("div",undefined,"fr-inspection");
    inspection.append(note,material);
    workspace.append(canvas,inspection);graph.replaceChildren(header,workspace);
    if(focusPrefix){
      focusNode(focusPrefix);
      const hint=tree.querySelector(".fr-inline-check");
      if(hint?.getBoundingClientRect().height)hint.scrollIntoView({block:"nearest",inline:"nearest"});
    }
  }
  function drawDirectory(){
    const start=page*pageSize;
    results.replaceChildren();
    for(const row of selected.slice(start,start+pageSize)){
      const {id,nodes,s}=row;
      const card=element("details",undefined,"fr-route"),summary=element("summary"),head=element("span",undefined,"fr-card-head");
      card.dataset.fieldRoute=id;
      head.append(element("small",s.stage),element("strong",s.title));
      summary.append(head,element("span",nodes.slice(0,-1).map(code=>fieldLabels[code]).join(" → "),"fr-origin"));
      const body=element("div",undefined,"fr-body"),list=element("ol");
      for(const code of nodes)list.append(element("li",factorChecks[code]));
      const material=element("p"),advice=element("p");
      material.append(element("b","先看现场　"),document.createTextNode(s.evidence));
      advice.append(element("b","下一步　"),document.createTextNode(s.action));
      const locate=button("在图中定位","secondary");
      locate.onclick=()=>{
        const prefix=nodes.slice().reverse().join("/");
        activate(row,prefix);drawMap(prefix);markDirectory();
        graph.querySelector('[data-prefix="'+prefix+'"] > button').scrollIntoView({block:"center",inline:"nearest"});
      };
      body.append(material,element("h4","逐段核实"),list,advice,element("small","路径编号 "+id),locate);
      card.append(summary,body);
      summary.addEventListener("click",()=>{
        if(!card.open&&active.id!==id){activate(row);drawMap();markDirectory()}
      });
      results.append(card);
    }
    markDirectory();
    const count=Math.max(1,Math.ceil(selected.length/pageSize));
    pages.hidden=count<=1;prev.disabled=page===0;next.disabled=page+1>=count;pageText.textContent=(page+1)+" / "+count;
    line.textContent=selected.length?"匹配 "+selected.length+" 条，显示第 "+(start+1)+"–"+Math.min(start+pageSize,selected.length)+" 条。":"没有匹配的现场排查路径。可清空关键词或改选情境。";
    directory.hidden=!selected.length;
  }
  function filter(){
    const terms=normalize(query.value).split(/\s+/).filter(Boolean);
    selected=indexed.filter(row=>relevant(row)&&(!sceneChoice.value||row.s.id===sceneChoice.value)&&terms.every(term=>row.search.includes(term)));
    page=0;
    if(selected.length)activate(selected[0]);else active=null;
    drawMap();drawDirectory();
  }
  query.addEventListener("input",filter);
  stageChoice.addEventListener("change",()=>{configureScenes();filter()});
  branchChoice.addEventListener("change",()=>{configureStages();filter()});
  sceneChoice.addEventListener("change",filter);
  function turn(delta){
    page+=delta;activate(selected[page*pageSize]);drawMap();drawDirectory();
    results.querySelector("summary")?.focus({preventScroll:true});results.scrollIntoView({block:"start"});
  }
  prev.onclick=()=>turn(-1);next.onclick=()=>turn(1);
  filter();return panel;
}
