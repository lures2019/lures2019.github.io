import {account, managementReport, managementEvents, shiftCoverage} from "./workspace.js";
import {fieldLabels, names} from "./paths.js";

const periods = {day:"日", week:"周", month:"月", quarter:"季", year:"年"};
const digits = new Intl.NumberFormat("zh-CN");
const count = value => digits.format(value);
const formatter = new Intl.DateTimeFormat("zh-CN", {
  timeZone:"Asia/Shanghai", year:"numeric", month:"2-digit", day:"2-digit",
  hour:"2-digit", minute:"2-digit", second:"2-digit", hourCycle:"h23"
});
const beijing = value => formatter.format(new Date(value));
const today = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const routeName = nodes => nodes.map(key => fieldLabels[key] || key).join(" → ");
const workLabels = {review:"核对原事件", material:"补齐路径材料", path:"复查核实路径"};
const statuses = [["triggered","触发"],["confirmed","确认"],["excluded","排除"],["pending","待核"],["uncertain","待补证"]];

function el(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value != null) node.textContent = value;
  return node;
}
function button(label, onClick, className = "secondary") {
  const node = el("button", className, label);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}
function section(title, description) {
  const node = el("section","mg-section");
  node.append(el("h2",null,title));
  if (description) node.append(el("p","mg-intro",description));
  return node;
}
function statusLine() {
  const node = el("p","mg-status");
  node.setAttribute("role","status");
  return node;
}
function detail(label, children) {
  const node = el("details","mg-more");
  node.append(el("summary", null, label), ...children);
  return node;
}
function fact(list, label, value) {
  const item = el("div");
  item.append(el("dt",null,label),el("dd",null,value));
  list.append(item);
}
const cameraState={connecting:"正在连接",streaming:"采集中",disconnect:"摄像头断流",frozen:"画面冻结",clock_jump:"设备时钟异常",
  capacity:"本机存储不足",off_shift:"本班结束",stop:"采集已停止",end:"录像结束"};
function observedTime(ms){
  const seconds=Math.floor(ms/1000),minutes=Math.floor(seconds/60),hours=Math.floor(minutes/60);
  return hours?hours+" 小时 "+minutes%60+" 分":minutes?minutes+" 分 "+seconds%60+" 秒":seconds+" 秒";
}
function mountShifts(){
  const panel=section("机位与班次","按北京时间选择起班日期，查看每个机位实际取得的连续检测时长。");
  panel.id="deviceShifts";
  const controls=el("form","mg-filters"),label=el("label",null,"起班日期"),day=el("input");
  day.type="date";day.required=true;label.append(day);
  const go=el("button",null,"刷新机位");go.type="submit";controls.append(label,go);
  const status=statusLine(),view=el("div","device-shift-list");
  panel.append(controls,status,view,el("p","mg-note","长时间断流、冻结或推理中断形成的空档不计入有效监测。此处只显示已上报机位。"));
  let owner,token=0;
  function reset(){
    token++;owner=account();panel.hidden=owner?.role!=="safety";day.value=today();view.replaceChildren();
    go.disabled=false;status.textContent="";
  }
  async function refresh(){
    if(account()!==owner)reset();
    if(panel.hidden)return;
    const ticket=++token;go.disabled=true;status.textContent="正在读取机位记录…";view.replaceChildren();
    try{
      const {records,more}=await shiftCoverage(day.value);
      if(ticket!==token||account()!==owner)return;
      status.textContent=records.length?(more?"显示前 200 条机位班次。":"共 "+records.length+" 条机位班次。"):"该日期还没有上报记录。";
      for(const row of records){
        const card=el("article","device-shift-card"),meta=el("dl","device-shift-facts");
        const quiet=Date.now()-Date.parse(row.reportedAt)>90000;
        const state=quiet&&["streaming","connecting"].includes(row.state)?"暂未收到新状态":cameraState[row.state]||"状态待核对";
        const heading=el("div","device-shift-heading");
        heading.append(el("h3",null,row.station),el("span","pill",state));card.append(heading);
        fact(meta,"起班",beijing(row.shiftStart));
        fact(meta,"有效监测",observedTime(row.observedMs));
        fact(meta,"断流 / 冻结",row.disconnects+" / "+row.freezes+" 次");
        fact(meta,"待补传证据",row.pending+" 条");
        fact(meta,"最后上报",beijing(row.reportedAt));card.append(meta);view.append(card);
      }
    }catch(error){
      if(ticket===token)status.textContent="机位数据暂时无法读取。"+error.message;
    }finally{if(ticket===token)go.disabled=false;}
  }
  controls.addEventListener("submit",event=>{event.preventDefault();refresh();});
  day.addEventListener("change",()=>refresh());
  reset();
  return {panel,reset,refresh};
}
function hours(value) {
  return value == null ? "暂无样本" : count(Math.round(value * 100) / 100) + " 小时";
}
function rangeText({from,to}) {
  return from === to ? from : from + " 至 " + to;
}

function eventSummary(report,showEarlierReviews) {
  const {events, window, asOf, periodClosed} = report;
  const node = el("section","mg-ledger");
  const header = el("div","mg-ledger-header");
  header.append(el("h2",null,"事件复核概况"),el("span",null,periods[window.period] + "报　" + rangeText(window)));
  const figures = el("dl","mg-figures");
  for (const [key,label,note] of [
    ["confirmed","已确认事件","本期采集，截至统计时至少一个类别已确认"],
    ["pending","待核事件","待核，未确认"],
    ["excluded","已排除事件","所有类别均排除"]
  ]) {
    const item = el("div","mg-figure");
    const value = el("dd",null,count(events[key]));
    value.append(el("small",null,"起"));
    item.append(el("dt",null,label),value,el("dd","mg-figure-note",note));
    figures.append(item);
  }
  const footer = el("div","mg-ledger-footer");
  const registration = events.total ? "登记 " + count(events.total) + " 起，按采集时间归期。" : "本期暂无已登记事件。值守覆盖时长未知。";
  footer.append(el("span",null,registration),
    el("span",null,(periodClosed ? "已结束周期" : "未结束周期") + " · 统计截至 " + beijing(asOf) + "（北京时间）"));
  if(report.activity.earlierEvents){
    const earlier=button("查看本期复核的往期事件（"+count(report.activity.earlierEvents)+" 起）",showEarlierReviews);
    earlier.setAttribute("aria-controls","mg-source-events");
    footer.append(earlier);
  }
  node.append(header,figures,footer);
  return node;
}

function classDistribution(report) {
  const node = section("五类线索复核","每起事件在同一类别计一次，可同时触发多类。待补证指已复核但依据不足。");
  const table = el("table","mg-table");
  table.createCaption().textContent = "按触发类别统计的事件数，单位为起";
  const head = table.createTHead().insertRow();
  for (const text of ["线索",...statuses.map(([,name]) => name)]) {
    const cell = el("th",null,text);
    cell.scope = "col";
    head.append(cell);
  }
  const rows = table.createTBody();
  const max = Math.max(1,...report.classes.map(item => item.triggered));
  for (const item of report.classes) {
    const row = rows.insertRow();
    const label = el("th");
    label.scope = "row";
    label.append(el("span",null,names[item.classId]));
    const bar = el("progress","mg-bar");
    bar.max = max;
    bar.value = item.triggered;
    bar.setAttribute("aria-hidden","true");
    label.append(bar);
    row.append(label);
    for (const [key] of statuses) row.insertCell().textContent = count(item[key]);
  }
  node.append(table);
  if (report.events.mixedPending) {
    node.append(el("p","mg-note","已确认事件中，仍有 " + count(report.events.mixedPending) + " 起含待核或待补证类别。"));
  }
  return node;
}
function rankedPaths(report,selectPath) {
  const node = section("已核实路径排名","按支持该路径的独立事件数排名。同一起事件可支持多条路径。");
  const {paths} = report;
  const ranks = new Map();
  for (const p of paths) ranks.set(p.rank, (ranks.get(p.rank) || 0) + 1);
  function list(items) {
    const rows = el("ul","mg-ranks");
    for (const item of items) {
      const row = el("li");
      const name = el("div","mg-route");
      name.append(el("strong",null,routeName(item.nodes)),el("small",null,item.routeId));
      const drilldown = button(count(item.events) + " 起",() => selectPath(item),"mg-amount");
      drilldown.dataset.mgRoute = item.routeId;
      drilldown.setAttribute("aria-label","查看支持" + routeName(item.nodes) + "的 " + count(item.events) + " 起原事件（" + item.routeId + "）");
      drilldown.setAttribute("aria-controls","mg-source-events");
      row.append(el("span","mg-rank", (ranks.get(item.rank) > 1 ? "并列 " : "第 ") + count(item.rank)),
        name,drilldown);
      rows.append(row);
    }
    return rows;
  }
  if (paths.length) {
    node.append(list(paths.slice(0,4)));
    if (paths.length > 4) node.append(detail("其余 " + count(paths.length-4) + " 条路径",[list(paths.slice(4))]));
  } else {
    node.append(el("p","mg-blank","本期暂无已核实路径。安全员在原事件中确认类别并登记路径依据后，此处会显示排名。"));
  }
  node.append(el("p","mg-note","已有路径依据 " + count(report.pathEvidenceEvents) + " 起，已确认但待补路径材料 " + count(report.confirmedWithoutSupportedPath) + " 起。"));
  return node;
}
function reviewWork(report) {
  const node = section("闭环建议","根据仍待处理的类别、缺少的路径材料及本期居首的核实路径生成。");
  const {recommendations, paths} = report;
  if (!recommendations.length) {
    node.append(el("p","mg-blank",report.events.total ? "当前汇总未产生待办建议。" : "本期尚未登记摄像头事件。可更换日期查看其他周期。"));
  } else {
    const rows = el("ul","mg-work");
    const byId = new Map(paths.map(p => [p.routeId,p]));
    for (const item of recommendations) {
      const row = el("li");
      const label = el("div","mg-work-label");
      label.append(el("strong",null,workLabels[item.kind]),el("span",null,count(item.count) + " 起"));
      const copy = el("div");
      for (const key of item.routeIds || []) {
        const path = byId.get(key);
        copy.append(el("strong","mg-work-route",path ? routeName(path.nodes) : key));
      }
      copy.append(el("p",null,item.text));
      row.append(label,copy);
      rows.append(row);
    }
    node.append(rows);
  }
  const stats = el("dl","mg-facts");
  fact(stats,"本期复核涉及",count(report.activity.reviewedEvents) + " 起");
  fact(stats,"其中往期事件",count(report.activity.earlierEvents) + " 起");
  fact(stats,"期后补核本期事件",count(report.activity.lateReviewedEvents) + " 起");
  fact(stats,"期末已确认",count(report.asOfPeriodClose.confirmed) + " 起");
  fact(stats,"首次复核中位数",hours(report.lag.p50Hours));
  fact(stats,"首次复核第 90 百分位",hours(report.lag.p90Hours));
  const lagNote = "首次复核自采集时刻起算。计时样本 " + count(report.lag.reviewedEvents) + " 起，尚无首次复核 " +
    count(report.lag.missing) + " 起，时间顺序异常 " + count(report.lag.clockConflicts) + " 起。";
  node.append(detail("查看统计口径与复核时效",[
    stats, el("p","mg-note",lagNote), el("p","mg-note",report.coverage.reason),
    el("p","mg-note",report.periodClosed ? "期末数按当时可见的登记与结论计算，期后补核计入当前汇总。" : "本期尚未结束，期末栏为截至当前统计时刻的暂计值。")
  ]));
  return node;
}

function pick(record, keys) {
  return Object.fromEntries(keys.map(key => [key,record[key]]));
}
// Export aggregate fields explicitly. The source event list and review records stay in the workspace.
function exportSummary(report) {
  const eventFields = ["total","confirmed","excluded","pending","mixedPending"];
  return {
    window:pick(report.window,["period","anchor","from","to","start","endExclusive","timeZone"]),
    asOf:report.asOf,periodClosed:report.periodClosed,events:pick(report.events,eventFields),
    asOfPeriodClose:pick(report.asOfPeriodClose,eventFields),
    classes:report.classes.map(item => pick(item,["classId",...statuses.map(([key]) => key)])),
    paths:report.paths.map(item => ({...pick(item,["rank","routeId","events"]),nodes:[...item.nodes]})),
    pathEvidenceEvents:report.pathEvidenceEvents,confirmedWithoutSupportedPath:report.confirmedWithoutSupportedPath,
    activity:pick(report.activity,["reviewedEvents","earlierEvents","changes","lateReviewedEvents"]),
    lag:pick(report.lag,["reviewedEvents","missing","clockConflicts","p50Hours","p90Hours"]),
    recommendations:report.recommendations.map(item => ({...pick(item,["kind","count","text"]),...(item.routeIds ? {routeIds:[...item.routeIds]} : {})})),
    coverage:pick(report.coverage,["known","eventRate","reason"]),
    quality:pick(report.quality,["invalidEvents","duplicateEvents","invalidReviewEntries","clockOrderConflicts"])
  };
}
function markdown(r) {
  const event = r.events;
  return [
    "# 摄像头事件" + periods[r.window.period] + "报","",
    "统计期间　" + rangeText(r.window) + "（北京时间）",
    "统计截止　" + beijing(r.asOf) + "（北京时间）　" + (r.periodClosed ? "周期已结束" : "本期尚未结束"),"",
    "## 事件复核概况","",
    "按采集时间归期。共登记 " + event.total + " 起，已确认 " + event.confirmed + " 起，待核 " + event.pending + " 起，已排除 " + event.excluded + " 起。",
    "已确认事件中仍有待核或待补证类别 " + event.mixedPending + " 起。","",
    "## 五类线索复核","",
    "每起事件在同一类别计一次，跨类别可重复。","",
    "| 线索 | 触发 | 确认 | 排除 | 待核 | 待补证 |","| --- | ---: | ---: | ---: | ---: | ---: |",
    ...r.classes.map(item => "| " + [names[item.classId],...statuses.map(([key])=>item[key])].join(" | ") + " |"),"",
    "## 已核实路径","",
    "已有路径依据 " + r.pathEvidenceEvents + " 起，已确认但待补路径材料 " + r.confirmedWithoutSupportedPath + " 起。相同位次为并列，同一事件可以支持多条路径。","",
    ...(r.paths.length ? r.paths.map(p=>"- 第 " + p.rank + " 名 · " + p.events + " 起 · " + routeName(p.nodes) + "（" + p.routeId + "）") : ["本期暂无已核实路径。"]),"",
    "## 闭环建议","",
    ...(r.recommendations.length ? r.recommendations.map(a=>"- " + workLabels[a.kind] + "（" + a.count + " 起）" + (a.routeIds?.length ? " " + a.routeIds.join("、") + " " : "") + a.text) : ["本期汇总未产生待办建议。"]),"",
    "## 统计口径与复核时效","",
    "本期复核涉及 " + r.activity.reviewedEvents + " 起，其中往期事件 " + r.activity.earlierEvents + " 起。本期事件在期后补核 " + r.activity.lateReviewedEvents + " 起。",
    (r.periodClosed ? "期末已确认 " : "截至统计时刻暂计已确认 ") + r.asOfPeriodClose.confirmed + " 起。",
    "采集至首次复核中位数为 " + hours(r.lag.p50Hours) + "，第 90 百分位为 " + hours(r.lag.p90Hours) + "。计时样本 " + r.lag.reviewedEvents + " 起，尚无首次复核 " + r.lag.missing + " 起，时钟顺序异常 " + r.lag.clockConflicts + " 起。",
    r.coverage.reason,""
  ].join("\n");
}
function download(report, format) {
  const data = exportSummary(report);
  const json = format === "json";
  const blob = new Blob([json ? JSON.stringify(data,null,2) : markdown(data)],{
    type:(json ? "application/json" : "text/markdown") + ";charset=utf-8"
  });
  const url = URL.createObjectURL(blob);
  const link = el("a");
  link.href = url;
  link.download = "矿安循迹-摄像头事件" + periods[data.window.period] + "报-" + data.window.from + "-summary." + format;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url),60000);
}

export function mountManagement(container, {onLogin,onEvent,onCase}) {
  container.classList.add("mg-panel");
  const form = el("form","mg-filters");
  const periodLabel = el("label",null,"统计周期");
  const units = el("select");
  units.name = "reportPeriod";
  for (const [key,value] of Object.entries(periods)) units.add(new Option("按" + value,key));
  periodLabel.append(units);
  const dateLabel = el("label",null,"周期内日期");
  const date = el("input");
  date.type = "date";
  date.name = "reportDate";
  date.required = true;
  dateLabel.append(date);
  const update = el("button",null,"刷新统计");
  update.type = "submit";
  form.append(periodLabel,dateLabel,update);
  const notice = statusLine();
  const body = el("div","mg-body");
  const shifts=mountShifts();
  container.replaceChildren(shifts.panel,form,notice,body);
  let generation = 0;
  let report = null;
  let owner = null;
  const eventPages = new Map();
  let selectedPath = null;
  let selectedCohort = null;
  let selectionKey = "";
  let sourceGeneration = 0;
  let sourceOpen = false;
  function canUse(ticket) {
    return ticket === generation && owner === account() && Boolean(owner);
  }
  function login() {
    const box = section("登录工作组查看管理统计","使用工作组账号查看摄像头事件、人工复核结论和已核实路径。");
    box.append(button("工作组登录",onLogin,""));
    body.replaceChildren(box);
  }
  function reset() {
    generation++;
    owner = account();
    shifts.reset();
    report = null;
    eventPages.clear();
    selectedPath = null;
    selectedCohort = null;
    selectionKey = "";
    sourceOpen = false;
    units.value = "month";
    date.value = today();
    form.hidden = !owner;
    notice.textContent = "";
    notice.classList.remove("mg-sr-status");
    body.replaceChildren();
    if (!owner) login();
  }
  function exportBox(ticket) {
    const node = section("导出本期报告","两种格式均仅含汇总数据。JSON 可交给离线 AI 助手，Markdown 便于阅读和归档。");
    node.id = "mg-report-export";
    const actions = el("div","mg-export-actions");
    const feedback = statusLine();
    for (const [label,format] of [["下载 Markdown 报告","md"],["下载脱敏 JSON","json"]]) {
      actions.append(button(label,() => {
        if (!canUse(ticket)) return;
        try {
          download(report,format);
          feedback.textContent = "已发起" + (format === "md" ? " Markdown" : " JSON") + " 下载。";
        } catch {
          feedback.textContent = "下载未能开始。请检查浏览器的下载权限后重试。";
        }
      },format === "md" ? "" : "secondary"));
    }
    node.append(actions,feedback);
    return node;
  }
  function sourceEvents(ticket,selectPath) {
    const sourceTicket = ++sourceGeneration;
    const listOwner = owner;
    const current = () => canUse(ticket) && sourceTicket === sourceGeneration;
    const routeId = selectedPath?.routeId;
    const earlier = selectedCohort === "earlierReviewed";
    const node = section(earlier ? "本期复核的往期事件" : "原事件明细",earlier ?
      "按本期最后一次复核时间从新到旧排列，时间均为北京时间。打开原事件可查看最新记录。" :
      "按采集时间从新到旧排列。打开原事件可查看最新的逐类复核记录。");
    node.id = "mg-source-events";
    const heading = node.querySelector("h2");
    heading.tabIndex = -1;
    let matches = earlier ? report.activity.earlierEvents : report.events.total;
    if(earlier)node.append(button("返回本期采集事件",() => selectPath(null)));
    if (selectedPath) {
      matches = report.paths.find(p => p.routeId === routeId)?.events || 0;
      const filter = el("div","mg-source-filter");
      const label = el("div");
      label.append(el("strong",null,"当前路径　" + routeName(selectedPath.nodes)),
        el("small",null,routeId + " · " + count(matches) + " 起支持事件"),
        el("small",null,"统计截至 " + beijing(report.asOf) + "（北京时间）"));
      filter.append(label,button("返回全部原事件",() => selectPath(null)));
      node.append(filter);
    }
    if (!matches) {
      node.append(el("p","mg-blank",earlier ? "本期没有复核往期事件。" : routeId ? "截至本次统计，已无事件支持该路径。" : "所选周期暂无登记事件。"));
      return {node,ready:Promise.resolve()};
    }
    const state = statusLine();
    const rows = el("ul","mg-events");
    const pager = el("div","mg-pages");
    const pageKey = selectedCohort || routeId;
    const saved = eventPages.get(pageKey);
    const history = saved ? [...saved.history] : [null];
    let page = saved?.index || 0, next = null, loading = false, loaded = false;
    const prevButton = button("上一页",() => load(page - 1,history[page - 1],true));
    const nextButton = button("下一页",() => load(page + 1,next,true));
    const position = el("span");
    const retry = button("重试此页",() => load(failedPage.index,failedPage.cursor,true));
    let failedPage;
    retry.hidden = true;
    pager.append(prevButton,position,nextButton,retry);
    const disclosure = detail((earlier ? "查看本期复核的 " : routeId ? "查看支持该路径的 " : "查看本期 ") + count(matches) + " 起原事件",[state,rows,pager]);
    disclosure.open = sourceOpen;
    disclosure.addEventListener("toggle",() => {
      if (!current()) return;
      sourceOpen = disclosure.open;
      if (sourceOpen && !loaded && !failedPage) load(page,history[page]);
    });
    node.append(disclosure);
    async function openWork(handler,id) {
      // A same-period refresh keeps this list visible until its successor is ready.
      // The visible row still refers to the exact event or case in the same account.
      if (!node.isConnected || !listOwner || account() !== listOwner) return;
      try { await handler(id); }
      catch (error) {
        if (current()) state.textContent = "未能打开记录。" + error.message + " 请重试。";
      }
    }
    async function load(index,cursor,focusResult = false) {
      if (loading || index < 0 || !current()) return;
      loading = true;
      prevButton.disabled = nextButton.disabled = true;
      retry.hidden = true;
      state.textContent = "正在读取第 " + (index+1) + " 页…";
      try {
        const result = await managementEvents(report.window.period,report.window.anchor,cursor,report.asOf,routeId,selectedCohort);
        if (!current()) return;
        if (result.asOf !== report.asOf) throw Error("明细统计截止时间已变化，请刷新统计。");
        const fragment = document.createDocumentFragment();
        for (const event of result.items) {
          const row = el("li");
          const info = el("div");
          const when = el("time",null,beijing(event.frameAt));
          when.dateTime = event.frameAt;
          if(earlier){
            const reviewed = el("time",null,"本期最后复核 "+beijing(event.reviewedAt));
            reviewed.dateTime=event.reviewedAt;
            const line=el("div");
            line.append(reviewed);
            info.append(line);
            when.prepend("采集 ");
          }
          info.append(when,el("span","mg-event-classes",event.classes.map(id=>names[id]).join("、")),
            el("small","mg-source-ref",(event.station || "未登记机位") + " · 事件 " + (earlier ? event.id : event.id.slice(-8))));
          const actions = el("div","mg-event-actions");
          const open = button("查看事件",() => openWork(onEvent,event.id));
          open.dataset.mgEvent = event.id;
          open.setAttribute("aria-label","查看 " + when.textContent + " 的事件 " + event.id);
          actions.append(open);
          if (event.caseId && onCase) {
            const toCase = button("关联工单",() => openWork(onCase,event.caseId));
            toCase.setAttribute("aria-label","打开事件 " + event.id + " 的关联工单");
            actions.append(toCase);
          }
          row.append(info,actions);
          fragment.append(row);
        }
        rows.replaceChildren(fragment);
        loaded = true;
        history[index] = cursor;
        page = index;
        eventPages.set(pageKey,{index,history:[...history]});
        next = result.next;
        position.textContent = "第 " + (page+1) + " 页";
        state.textContent = "第 " + (page+1) + " 页，共显示 " + count(result.items.length) + " 起。";
        if (focusResult && disclosure.open) rows.querySelector("[data-mg-event]")?.focus();
      } catch (error) {
        if (!current()) return;
        failedPage = {index,cursor};
        state.textContent = "第 " + (index+1) + " 页读取失败。" + error.message;
        retry.hidden = false;
        if (focusResult && disclosure.open) retry.focus();
      } finally {
        loading = false;
        prevButton.disabled = page === 0;
        nextButton.disabled = !next;
      }
    }
    return {node,ready:sourceOpen ? load(page,history[page]) : Promise.resolve()};
  }
  async function refresh() {
    if (!account()) { reset(); return; }
    if (owner !== account()) reset();
    const ticket = ++generation;
    const key = units.value + "/" + date.value;
    const samePeriod = key === selectionKey;
    if (!samePeriod) {
      eventPages.clear();
      selectedPath = null;
      selectedCohort = null;
      selectionKey = key;
      body.replaceChildren();
    }
    report = null;
    form.hidden = false;
    if (!date.validity.valid || !date.value) {
      notice.textContent = "请选择有效的周期内日期。";
      return;
    }
    notice.textContent = "正在读取工作组统计…";
    try {
      const result = await managementReport(units.value,date.value);
      if (!canUse(ticket)) return;
      report = result;
      const split = el("div","mg-split");
      let source = sourceEvents(ticket,selectPath);
      function selectPath(path,cohort=null) {
        if (!canUse(ticket)) return;
        selectedPath = path;
        selectedCohort = cohort;
        sourceOpen = true;
        const replacement = sourceEvents(ticket,selectPath);
        source.node.replaceWith(replacement.node);
        source = replacement;
        source.node.querySelector("h2").focus({preventScroll:true});
        source.node.scrollIntoView({block:"start"});
      }
      split.append(classDistribution(report),rankedPaths(report,selectPath));
      // When returning from a review, keep the active row in place until its replacement is ready.
      if (samePeriod) await source.ready;
      if (!canUse(ticket)) return;
      const lastFocus = document.activeElement?.dataset.mgEvent;
      body.replaceChildren(eventSummary(report,()=>selectPath(null,"earlierReviewed")),split,reviewWork(report),exportBox(ticket),source.node);
      if (lastFocus) source.node.querySelector('[data-mg-event="' + CSS.escape(lastFocus) + '"]')?.focus({preventScroll:true});
      notice.textContent = "已更新" + periods[report.window.period] + "报。";
      notice.classList.add("mg-sr-status");
    } catch (error) {
      if (!canUse(ticket)) return;
      report = null;
      body.replaceChildren();
      notice.textContent = "未能读取本期统计。" + error.message + " 可选择其他日期或刷新统计。";
    }
  }
  function reload() {
    notice.classList.remove("mg-sr-status");
    return refresh();
  }
  units.addEventListener("change",reload);
  date.addEventListener("change",reload);
  form.addEventListener("submit",event => { event.preventDefault(); reload(); });
  reset();
  return {refresh(){shifts.refresh();return reload();},reset};
}
