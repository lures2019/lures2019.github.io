import {fieldRoutes,factorChecks} from "./field-routes-data.js";
import {fieldLabels} from "./paths.js";

const pageSize=6;
function element(tag,text,cls){
  const item=document.createElement(tag);
  if(text!==undefined)item.textContent=text;
  if(cls)item.className=cls;
  return item;
}
function labelled(text,input){
  const label=element("label",text);
  label.append(input);
  return label;
}
const normalize=text=>text.normalize("NFKC").toLocaleLowerCase().trim();

export function renderFieldRoutes(profile,branch,catalog){
  const panel=element("section",undefined,"fr-panel");
  panel.setAttribute("aria-label","现场排查路径");
  const byId=new Map(catalog.map(s=>[s.id,s]));
  const scope=fieldRoutes.filter(([,nodes])=>branch==="ALL"||nodes.at(-1)===branch);
  const indexed=scope.map(([id,nodes,scenarioId])=>{
    const s=byId.get(scenarioId);
    const search=normalize([id,...nodes.map(node=>node+" "+profile.nodes[node]+" "+fieldLabels[node]),s.stage,s.title,s.evidence,s.action,...s.clues].join(" "));
    return {id,nodes,s,search};
  });
  const title=element("h3","现场排查路径");
  const intro=element("p","同一情况可能有几种查法。选一条，看看要调哪份记录、找谁核实。");
  const controls=element("div",undefined,"fr-filters");
  const query=element("input"),branchChoice=element("select"),stageChoice=element("select");
  query.type="search";query.maxLength=100;query.placeholder="输入因素、作业情境或路径编号";
  query.autocomplete="off";
  branchChoice.append(new Option("全部行为",""));
  for(const code of Object.keys(profile.nodes).filter(code=>code.startsWith("A"))){
    branchChoice.append(new Option(fieldLabels[code],code));
  }
  if(branch!=="ALL"){branchChoice.value=branch;branchChoice.disabled=true}
  const configureStages=()=>{
    const previously=stageChoice.value;
    const stages=[...new Set(indexed.filter(row=>!branchChoice.value||row.nodes.at(-1)===branchChoice.value).map(row=>row.s.stage))];
    stageChoice.replaceChildren(new Option("全部环节",""),...stages.map(stage=>new Option(stage,stage)));
    if(stages.includes(previously))stageChoice.value=previously;
  };
  configureStages();
  controls.append(labelled("查找路径",query),labelled("行为分支",branchChoice),labelled("作业环节",stageChoice));
  const line=element("p",undefined,"fr-count"),results=element("div",undefined,"fr-list"),pages=element("div",undefined,"fr-pages");
  line.setAttribute("role","status");line.setAttribute("aria-live","polite");
  const prev=element("button","上一页","secondary"),next=element("button","下一页","secondary"),pageText=element("span");
  prev.type=next.type="button";pages.append(prev,pageText,next);
  panel.append(title,intro,controls,line,results,pages);
  let page=0;
  function draw(){
    const terms=normalize(query.value).split(/\s+/).filter(Boolean);
    const selected=indexed.filter(row=>(!branchChoice.value||row.nodes.at(-1)===branchChoice.value)&&
      (!stageChoice.value||row.s.stage===stageChoice.value)&&terms.every(term=>row.search.includes(term)));
    const numPages=Math.max(1,Math.ceil(selected.length/pageSize));
    page=Math.min(page,numPages-1);
    line.textContent=selected.length?"匹配 "+selected.length+" 条，显示第 "+(page*pageSize+1)+"–"+Math.min((page+1)*pageSize,selected.length)+" 条。":"没有匹配的现场排查路径。可清空关键词或改选作业环节。";
    results.replaceChildren();
    for(const {id,nodes,s} of selected.slice(page*pageSize,(page+1)*pageSize)){
      const card=element("details",undefined,"fr-route"),summary=element("summary");
      card.dataset.fieldRoute=id;
      const head=element("span",undefined,"fr-card-head");
      head.append(element("small",s.stage),element("strong",s.title));
      const path=element("span",undefined,"fr-flow");
      for(const [i,code] of nodes.entries()){
        if(i)path.append(element("span","→","fr-arrow"));
        path.append(element("span",fieldLabels[code],"fr-factor"));
      }
      summary.append(head,path);
      const body=element("div",undefined,"fr-body"),list=element("ol");
      for(const code of nodes)list.append(element("li",factorChecks[code]));
      const material=element("p");material.append(element("b","先看现场　"),document.createTextNode(s.evidence));
      const act=element("p");act.append(element("b","下一步　"),document.createTextNode(s.action));
      body.append(material,element("h4","逐段核实"),list,act,element("small","路径编号 "+id));
      card.append(summary,body);results.append(card);
    }
    pages.hidden=selected.length<=pageSize;
    prev.disabled=page===0;next.disabled=page+1>=numPages;pageText.textContent=(page+1)+" / "+numPages;
  }
  function reset(){page=0;draw()}
  query.addEventListener("input",reset);stageChoice.addEventListener("change",reset);
  branchChoice.addEventListener("change",()=>{configureStages();reset()});
  function turn(delta){
    page+=delta;draw();
    results.querySelector("summary")?.focus({preventScroll:true});
    results.scrollIntoView({block:"start"});
  }
  prev.onclick=()=>turn(-1);next.onclick=()=>turn(1);
  draw();return panel;
}
