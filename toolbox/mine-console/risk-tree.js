// Each edge comes from a complete source chain. A shared factor is never used
// to splice the upstream part of one chain onto a different downstream chain.
const layers = {O:"组织", S:"监督", P:"前提", A:"行为"};
const element = (tag, cls, text) => {
  const item=document.createElement(tag);
  if(cls)item.className=cls;
  if(text!==undefined)item.textContent=text;
  return item;
};

function indexPaths(profile){
  const entries=profile.chains.map((chain,i)=>({...chain,number:i+1}));
  const uses=new Map();
  for(const entry of entries)for(const id of entry.path){
    if(!uses.has(id))uses.set(id,[]);
    uses.get(id).push(entry);
  }
  return {entries,uses};
}

function reverseTree(id, entries){
  const node=key=>({id:key,children:new Map(),ends:[]});
  const root=node(id);
  for(const entry of entries){
    let parent=root;
    for(const factor of entry.path.slice(0,-1).reverse()){
      if(!parent.children.has(factor))parent.children.set(factor,node(factor));
      parent=parent.children.get(factor);
    }
    parent.ends.push(entry);
  }
  return root;
}

const chainId=number=>String(number).padStart(2,"0");
function action(text,fn,css){
  const b=element("button",css,text);
  b.type="button";b.addEventListener("click",fn);
  return b;
}
function pathCard(entry){
  const card=element("div","rt-path path");
  card.dataset.chain=entry.number;
  card.append(element("span","rt-path-label","表6 · 路径 "+chainId(entry.number)),
    element("strong","rt-path-name",entry.theme),
    element("p","rt-forward",entry.path.join(" → ")));
  const weight=element("small","rt-weight","瓶颈强度 "+entry.strength.toFixed(4));
  weight.title="路径中所有相邻边的最低综合影响值";
  card.append(weight);
  return card;
}

function keyNavigation(e, root){
  const s=e.target.closest("summary");
  if(!s || !root.contains(s) || e.altKey || e.ctrlKey || e.metaKey)return;
  const d=s.parentElement;
  // Native Enter/Space handles disclosure, Tab remains unrestricted.
  const visible=[...root.querySelectorAll("summary")].filter(n=>n.checkVisibility ? n.checkVisibility() : n.getBoundingClientRect().height>0);
  const pos=visible.indexOf(s);
  const firstChild=d.querySelector(":scope > .rt-body > ul > li > details > summary");
  const parent=d.parentElement.closest("details")?.querySelector(":scope > summary");
  const keys={
    ArrowDown:()=>visible[Math.min(visible.length-1,pos+1)]?.focus(),
    ArrowUp:()=>visible[Math.max(0,pos-1)]?.focus(),
    ArrowRight:()=>{if(!d.open)d.open=true;else firstChild?.focus()},
    ArrowLeft:()=>{if(d.open)d.open=false;else parent?.focus()},
    Home:()=>visible[0]?.focus(),End:()=>visible.at(-1)?.focus()
  };
  if(Object.hasOwn(keys,e.key)){e.preventDefault();keys[e.key]()}
}

export function renderRiskTree(profile,branch,follow){
  const {entries,uses}=indexPaths(profile);
  const chosen=entries.filter(c=>c.path.at(-1)===branch);
  const frame=element("section","rt-frame");
  frame.setAttribute("aria-label","从行为逐层回溯的核查树");
  const head=element("div","rt-heading");
  const heading=element("div");
  const guide="从行为向上游展开核查。末端卡片按原始影响方向列出完整路径。";
  heading.append(element("h3",null,"上游核查树"),element("p","rt-guidance",guide+"瓶颈强度取路径内最弱相邻边的综合影响值。"));
  head.append(heading);frame.append(head);
  if(!chosen.length){
    frame.append(element("p","rt-empty","返修稿表6没有以此分支为终点的代表链。该分支仍可人工核查。"));
    return frame;
  }
  const tools=element("div","rt-tools"),tree=element("div","rt-tree");
  tools.append(action("展开全部",()=>tree.querySelectorAll("details").forEach(d=>{d.open=true}),"secondary"),
     action("收起全部",()=>tree.querySelectorAll("details").forEach(d=>{d.open=false}),"secondary"));
  head.append(tools);
  function draw(current,depth){
    const id=current.id,det=element("details","rt-disclosure");
    det.open=true;det.dataset.factor=id;
    const summary=element("summary","rt-summary");
    summary.append(element("span","rt-chevron"));
    summary.firstChild.setAttribute("aria-hidden","true");
    const text=element("span","rt-node-text");
    const label=layers[id[0]]+" · "+id;
    text.append(element("small","rt-code",label),element("strong",null,profile.nodes[id]));
    summary.append(text);det.append(summary);
    const body=element("div","rt-body");
    const others=(uses.get(id)||[]).filter(c=>c.path.at(-1)!==branch);
    if(others.length){
      const refs=element("div","rt-refs");
      refs.append(element("span",null,"同一因素也见于"));
      for(const other of others){
        const dest=other.path.at(-1);
        refs.append(action(dest+" · 路径 "+chainId(other.number),
            ()=>follow(dest,id,other.number),"rt-reference"));
      }
      body.append(refs);
    }
    if(current.children.size){
      const list=element("ul",depth===0?"rt-children rt-first":"rt-children");
      list.setAttribute("aria-label","直接上游节点");
      for(const child of current.children.values()){
        const li=element("li");
        li.append(draw(child,depth+1));list.append(li);
      }
      body.append(list);
    }
    for(const entry of current.ends)body.append(pathCard(entry));
    det.append(body);return det;
  }
  tree.classList.toggle("rt-multiple",reverseCount(chosen)>1);
  tree.append(draw(reverseTree(branch,chosen),0));frame.append(tree);
  frame.addEventListener("keydown",e=>keyNavigation(e,tree));
  return frame;
}

function reverseCount(entries){return new Set(entries.map(c=>c.path.at(-2))).size}

export function factorIndex(profile,follow){
  const section=element("details","rt-factor-index"),summary=element("summary");
  summary.textContent="查看研究因素索引（"+Object.keys(profile.nodes).length+" 项）";
  section.append(summary,element("p",null,"按论文中的层别查阅。只有实际出现在表6代表链中的因素才链接到对应路径。"));
  const {uses}=indexPaths(profile);
  for(const [prefix,layer] of Object.entries(layers)){
    const group=element("div","rt-factor-group");group.append(element("h3",null,layer));
    for(const [id,label] of Object.entries(profile.nodes).filter(([id])=>id.startsWith(prefix))){
      const row=element("div","rt-factor-row");row.dataset.indexFactor=id;
      row.append(element("strong",null,id+" · "+label));const refs=element("div","rt-factor-links");
      const matches=uses.get(id)||[];
      if(!matches.length)refs.append(element("small",null,"未列入表6代表链"));
      for(const item of matches)refs.append(action(item.path.at(-1)+" · 路径 "+chainId(item.number),()=>follow(item.path.at(-1),id,item.number),"rt-reference"));
      row.append(refs);group.append(row);
    }
    section.append(group);
  }
  return section;
}

const asText=value=>Array.isArray(value)?value.join("；"):String(value??"");
export function renderCatalog(items){
  const section=element("section","rt-catalog");
  const header=element("div","rt-heading"),caption=element("div");
  caption.append(element("h3",null,"现场作业情境"),element("p",null,"按作业环节展开取证与处置建议。此清单与论文代表链分别登记，可随矿区规程补充。"));
  header.append(caption);section.append(header);
  const stages=new Map();
  for(const item of items){
    let list=stages.get(item.stage);
    if(!list){
      const stage=element("details","rt-stage"),summary=element("summary");
      summary.textContent=item.stage;
      list=element("div","rt-inside");stage.append(summary,list);
      section.append(stage);stages.set(item.stage,list);
    }
    const occurrence=element("details","rt-occurrence"),summary=element("summary");
    occurrence.dataset.scenario=item.id;
    summary.textContent=item.title;
    const dl=element("dl");
    for(const [term,body] of [["视觉覆盖",item.clues.length?"仅提供候选线索："+item.clues.join("、"):"需要现场或外部记录；当前模型无对应检测类别。"],
       ["核查证据",asText(item.evidence)],["管理措施",asText(item.action)]]){
      dl.append(element("dt",null,term),element("dd",null,body));
    }
    occurrence.append(summary,dl);list.append(occurrence);
  }
  if(!items.length)section.append(element("p",null,"此分支暂未登记扩展作业情境。"));
  return section;
}
export function renderRiskSearch(catalog,branches,follow){
  const input=document.getElementById("riskQuery"),hits=document.getElementById("riskHits"),count=document.getElementById("riskHitCount");
  const update=()=>{
    const terms=input.value.normalize("NFKC").trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    hits.replaceChildren();count.textContent="";
    if(!terms.length)return;
    const matches=catalog.filter(item=>{
      const body=[item.id,item.branch,branches[item.branch]?.name,item.stage,item.title,...item.clues,asText(item.evidence),asText(item.action)].join(" ").normalize("NFKC").toLocaleLowerCase();
      return terms.every(t=>body.includes(t));
    });
    count.textContent=matches.length?"共 "+matches.length+" 个作业情境，选择后定位到对应分支。":"未找到匹配情境，可换用设备、动作或作业环节名称。";
    for(const item of matches)hits.append(action(item.branch+" · "+item.stage+"　"+item.title,
        ()=>follow(item.branch,item.id),"rt-result"));
  };
  input.oninput=update;update();
}
