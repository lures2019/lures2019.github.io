import {names} from "./paths.js";
import {STATUS_LABELS} from "./store.js";
import {localDay, periodReport} from "./worklists.js";

const DAY = 86400000;
const PAGE = 12;
const statuses = Object.keys(STATUS_LABELS);
const colours = ["#267b83","#63549c","#c18221","#2d866f","#84949f","#ad5860","#3673a5","#32764e"];
const $ = id => document.getElementById(id);
const epochDay = s => Date.parse(s + "T00:00:00Z") / DAY;
const dayText = d => new Date(d * DAY).toISOString().slice(0,10);
const monday = d => d - ((d + 3) % 7 + 7) % 7;

// The time axis uses local registration dates. UTC day numbers only step between
// calendar labels; they never reinterpret a timestamp as a UTC registration date.
export function dateWindow(records, mode, from, to) {
  const ledger = records.filter(record => record.mode === mode);
  const dates = ledger.map(record => localDay(record.createdAt)).sort();
  const earliest = from || dates[0] || to || localDay();
  const latest = to || dates.at(-1) || from || localDay();
  const lo = !from && earliest > latest ? latest : earliest;
  const hi = !to && latest < lo ? lo : latest;
  return periodReport(ledger, mode, {from:lo, to:hi, scope:"all"});
}

export function trendPage(report, unit, offset) {
  const step = unit === "week" ? 7 : 1;
  const bucket = step === 7 ? monday : n => n;
  const start = bucket(epochDay(report.from));
  const end = bucket(epochDay(report.to));
  const count = Math.floor((end - start) / step) + 1;
  const pages = Math.ceil(count / PAGE);
  const page = Math.max(0, Math.min(offset, pages-1));
  const last = end - page * PAGE * step;
  const first = Math.max(start, last - (PAGE-1)*step);
  const bins = new Map();
  for (let i=first; i<=last; i+=step) {
    const left = dayText(Math.max(epochDay(report.from), i));
    const right = dayText(Math.min(epochDay(report.to), i+step-1));
    bins.set(i,{key:dayText(i), label:left===right ? left : left+" 至 "+right, cases:[]});
  }
  for (const record of report.cases) bins.get(bucket(epochDay(localDay(record.createdAt))))?.cases.push(record);
  return {bins:[...bins.values()],page,pages};
}

let engine, panel;
function loadCharts() {
  if (!engine) engine = new Promise((resolve, reject) => {
    if (globalThis.echarts) { resolve(globalThis.echarts); return; }
    const script = document.createElement("script");
    script.src = new URL("./vendor/echarts.min.js",import.meta.url).href;
    script.onload = () => globalThis.echarts ? resolve(globalThis.echarts) : reject(Error("图表引擎不可用"));
    script.onerror = () => {engine=null; script.remove(); reject(Error("图表运行库未加载，仍可查看各项数值。"));};
    document.head.append(script);
  });
  return engine;
}
function node(tag, text, cls) {
  const item=document.createElement(tag);
  if (text!=null) item.textContent=text;
  if (cls) item.className=cls;
  return item;
}
function button(text, click) {
  const item=node("button",text,"an-choice");
  item.type="button"; item.addEventListener("click",click); return item;
}

class Analytics {
  constructor() {
    this.graphs=new Map(); this.mode=null; this.offset=0; this.selected=null; this.limit=PAGE; this.rev=0;
    for (const id of ["anFrom","anTo","anUnit"]) $(id).addEventListener("change",()=>this.reset());
    $("anAll").onclick=()=>{ $("anFrom").value=""; $("anTo").value=""; this.reset(); };
    $("anRecent").onclick=()=>{
      const today=localDay(); $("anTo").value=today; $("anFrom").value=dayText(epochDay(today)-29); this.reset();
    };
    $("anOlder").onclick=()=>{this.offset++; this.selected=null; this.limit=PAGE; this.draw();};
    $("anNewer").onclick=()=>{this.offset--; this.selected=null; this.limit=PAGE; this.draw();};
    $("anClear").onclick=()=>{this.selected=null; this.limit=PAGE; this.drill();};
    $("anMore").onclick=()=>{this.limit+=PAGE;this.drill();};
    this.observer=new ResizeObserver(entries=>{
      for(const {target,contentRect} of entries) if(contentRect.width>0) this.graphs.get(target.id)?.resize();
    });
    for (const id of ["anTrend","anClasses","anStates"]) this.observer.observe($(id));
  }
  reset() { this.offset=0; this.selected=null; this.limit=PAGE; this.draw(); }
  update(rows, mode, open, scope) {
    if(this.mode!==mode||this.scope!==scope) {
      this.offset=0; this.selected=null; this.limit=PAGE;
      $("anFrom").value=""; $("anTo").value=""; $("anUnit").value="day";
    }
    this.rows=rows; this.mode=mode; this.open=open; this.scope=scope;
    $("analysisLedger").textContent=scope;
    this.draw();
  }
  select(type, key, label) {
    this.selected={type,key,label};this.limit=PAGE;this.drill();
    const target=$("anDrill");target.focus({preventScroll:true});target.scrollIntoView({block:"nearest"});
  }
  subset() {
    if (!this.report) return [];
    if (!this.selected) return this.report.cases;
    const {type,key}=this.selected;
    if (type==="time") return this.bins.find(i=>i.key===key)?.cases || [];
    if (type==="class") return this.report.cases.filter(r=>r.detections.some(d=>d.classId===key));
    return this.report.cases.filter(r=>r.status===key);
  }
  drill() {
    const list=this.subset();
    $("anSubset").textContent=this.report ? (this.selected?.label||"所选期间")+" · "+list.length+" 张去重图片" : "请先选择有效期间。";
    const items=list.slice(0,this.limit).map(row=>{
      const name=[...new Set(row.detections.map(d=>names[d.classId]))].join("、")||"无候选框";
      const item=button("",()=>this.open(row));
      item.className="an-case";item.append(node("b",name),node("span",STATUS_LABELS[row.status]),
        node("small",localDay(row.createdAt)+" · 工单 "+row.id.slice(0,8)));
      return item;
    });
    $("anCases").replaceChildren(...(items.length?items:[node("p","该条件下没有工单。","an-note")]));
    $("anMore").hidden=list.length<=this.limit;
    $("anClear").disabled=!this.selected;
  }
  async draw() {
    const revision=++this.rev;
    try { this.report=dateWindow(this.rows,this.mode,$("anFrom").value,$("anTo").value); }
    catch(e) {
      this.report=null;this.bins=[];this.selected=null;
      $("anScope").textContent=e.message;
      for(const id of ["anKpis","anTrendList","anClassList","anStateList"]) $(id).replaceChildren();
      for(const graph of this.graphs.values()) graph.clear();
      $("anWindow").textContent="";$("anOlder").disabled=true;$("anNewer").disabled=true;this.drill();return;
    }
    const {stats:s,denominator:d}=this.report;
    $("anScope").textContent=this.scope+" · 按登记日期统计 · 期间 "+s.total+" / 全台账 "+d.workspaceImages+" 张图片";
    const fields=[["登记图片",s.total,"张"],["候选框",s.boxes,"个"],["待处理",s.open,"张"],["整改已闭环",s.rectificationClosed,"张"]];
    $("anKpis").replaceChildren(...fields.map(([k,v,u])=>{
      const part=node("div");part.append(node("span",k),node("strong",v.toLocaleString("zh-CN")),node("small",u));return part;
    }));
    const window=trendPage(this.report,$("anUnit").value,this.offset);
    this.bins=window.bins;this.offset=window.page;
    $("anOlder").disabled=window.page+1>=window.pages;$("anNewer").disabled=!window.page;
    $("anWindow").textContent=this.bins[0].label.split(" 至 ")[0]+" — "+this.bins.at(-1).label.split(" 至 ").at(-1);
    const pickTime=i=>this.select("time",this.bins[i].key,this.bins[i].label);
    const pickClass=i=>this.select("class",i,names[i]);
    const pickStatus=key=>this.select("status",key,STATUS_LABELS[key]);
    $("anTrendList").replaceChildren(...this.bins.map((b,i)=>button(b.label+" · "+b.cases.length+" 张",()=>pickTime(i))));
    $("anClassList").replaceChildren(...names.map((label,i)=>button(label+" · "+s.classImages[i]+" 张 / "+s.classCounts[i]+" 框",()=>pickClass(i))));
    $("anStateList").replaceChildren(...statuses.map(key=>button(STATUS_LABELS[key]+" · "+s.statusCounts[key]+" 张",()=>pickStatus(key))));
    this.drill();
    let ec;
    try { ec=await loadCharts(); } catch(e) {
      if (revision===this.rev) $("anScope").textContent+=" · "+e.message;
      return;
    }
    if(revision!==this.rev || $("analytics").hidden) return;
    const graph=(id,option,onClick)=>{
      let chart=this.graphs.get(id);
      if(!chart) {chart=ec.init($(id),null,{renderer:"canvas"});this.graphs.set(id,chart);}
      chart.setOption({animation:false,textStyle:{fontFamily:"system-ui, sans-serif",color:"#264343"},
        tooltip:{renderMode:"richText",confine:true},...option},{notMerge:true});
      chart.resize();chart.off("click");chart.on("click",p=>{if(p.componentType==="series")onClick(p);});
    };
    const numberAxis={type:"value",minInterval:1,splitLine:{lineStyle:{color:"#dae4de",type:"dashed"}}};
    graph("anTrend",{grid:{left:45,right:15,top:28,bottom:44},tooltip:{trigger:"axis",renderMode:"richText",confine:true},
      xAxis:{type:"category",data:this.bins.map(b=>b.key),axisLabel:{formatter:s=>s.slice(5),hideOverlap:true}},
      yAxis:{...numberAxis,name:"张"},series:[{name:"登记图片（张）",type:"bar",barMaxWidth:35,
        itemStyle:{color:"#307968",borderRadius:[3,3,0,0]},data:this.bins.map(b=>b.cases.length)}]},p=>pickTime(p.dataIndex));
    graph("anClasses",{legend:{top:0,selectedMode:false},grid:{left:76,right:20,top:37,bottom:27},
      xAxis:numberAxis,yAxis:{type:"category",inverse:true,data:names,axisTick:{show:false}},
      series:[{name:"图片（张）",type:"bar",data:s.classImages,itemStyle:{color:"#47867a"}},
        {name:"候选框（个）",type:"bar",data:s.classCounts,itemStyle:{color:"#ba793a"}}]},p=>pickClass(p.dataIndex));
    const present=statuses.filter(key=>s.statusCounts[key]>0);
    const pie=present.map(key=>({name:STATUS_LABELS[key],value:s.statusCounts[key],key,itemStyle:{color:colours[statuses.indexOf(key)]}}));
    graph("anStates",{title:{text:s.total.toLocaleString("zh-CN"),subtext:"登记图片（张）",left:"center",top:"36%",textStyle:{fontSize:24,color:"#254b43"},subtextStyle:{fontSize:12}},
      series:[{type:"pie",radius:["52%","75%"],label:{show:false},showEmptyCircle:true,emptyCircleStyle:{color:"#e2eae6"},
        itemStyle:{borderWidth:1,borderColor:"#fff"},data:pie}]},p=>pickStatus(p.data.key));
  }
}
export function renderAnalytics(rows,mode,openCase,scope="本机台账") {
  panel ||= new Analytics();
  panel.update(rows,mode,openCase,scope);
}
