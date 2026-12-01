/* The two plots deliberately use different units: model boxes and reviewed images. */
const NS = "http://www.w3.org/2000/svg";
const digits = new Intl.NumberFormat("zh-CN");
const statusPalette = ["#f1c579", "#8ac5e4", "#c7aedc", "#b5c4c5", "#82d8b6"];

function html(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value != null) node.textContent = value;
  return node;
}
function svg(tag, attributes) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

function ticksFor(highest) {
  const target = Math.max(1, highest / 3);
  const power = 10 ** Math.floor(Math.log10(target));
  const stride = [1, 2, 5, 10].find(factor => factor * power >= target) * power;
  const top = Math.ceil(highest / stride) * stride;
  const ticks = [];
  for (let n = 0; n <= top; n += stride) ticks.push(n);
  return ticks;
}
function plotText(canvas, value, attributes) {
  const node = svg("text", attributes);
  node.textContent = value;
  canvas.append(node);
}
function emptyCuePlot(names, hasImages) {
  const box = html("div", "cue-empty");
  box.append(html("strong", null, hasImages ? "当前阈值下未检出候选框" : "尚无检测记录"),
    html("small", null, hasImages ? "已有图片计入右侧处置统计。" : "登记图片后将在此比较五类线索。"));
  const labels = html("div", "cue-empty-labels");
  for (const name of names) labels.append(html("span", null, name));
  box.append(labels);
  return box;
}
function cuePlot(counts, names, width) {
  const high = Math.max(...counts);
  const ticks = ticksFor(high);
  const max = ticks.at(-1);
  const height = 174;
  const left = Math.max(23, digits.format(max).length * 7.5 + 9);
  const right = 4;
  const slot = (width - left - right) / names.length;
  const floor = 146;
  const y = n => floor - n / max * 116;
  const canvas = svg("svg", {viewBox:"0 0 "+width+" "+height, "aria-hidden":"true", class:"cue-plot"});
  for (const tick of ticks) {
    const lineY = y(tick);
    canvas.append(svg("line", {x1:left, x2:width-right, y1:lineY, y2:lineY, class: tick ? "plot-grid" : "plot-base"}));
    plotText(canvas, digits.format(tick), {x:left-7,y:lineY+4,"text-anchor":"end",class:"axis-tick"});
  }
  for (let i=0; i<counts.length; i++) {
    const x = left + slot * (i+.5), value = counts[i], barWidth = Math.min(37, slot*.54);
    if (value) {
      const rect = svg("rect", {x:x-barWidth/2,y:y(value),width:barWidth,height:floor-y(value),rx:3,class:"cue-column"});
      canvas.append(rect);
    }
    plotText(canvas, digits.format(value), {x,y:y(value)-7,"text-anchor":"middle",class:"bar-number"});
    plotText(canvas, names[i], {x,y:floor+21,"text-anchor":"middle",class:"axis-label"});
  }
  return canvas;
}

let observer;
let currentCue;
function updateCue() {
  if (!currentCue) return;
  const {slot, counts, names} = currentCue;
  const width = Math.floor(slot.getBoundingClientRect().width);
  if (width > 150) slot.replaceChildren(cuePlot(counts, names, width));
}
function renderCues(stats, names) {
  const slot = document.getElementById("bars");
  const total = stats.boxes;
  document.getElementById("cueTotal").textContent = digits.format(total);
  slot.setAttribute("role", "img");
  if (!total) {
    currentCue = null;
    const empty=emptyCuePlot(names,stats.total>0);
    slot.setAttribute("aria-label",empty.textContent);
    slot.replaceChildren(empty);
    return;
  }
  slot.setAttribute("aria-label", "候选框共"+total+"个。"+names.map((name,i)=>name+" "+stats.classCounts[i]+" 个").join("，"));
  currentCue = {slot, counts: stats.classCounts, names};
  if (!observer) {
    observer = new ResizeObserver(updateCue);
    observer.observe(slot);
  }
  updateCue();
}

function renderStages(stats) {
  const c = stats.statusCounts;
  const stages = [
    ["待复核 / 补证", c.pending+c.uncertain],
    ["已确认待处理", c.confirmed],
    ["整改 / 待复验", c.assigned+c.submitted],
    ["合规 / 误检", c.compliant+c.dismissed],
    ["复验已闭环", c.closed]
  ];
  const root = document.getElementById("flow");
  const wheel = html("div", "stage-wheel");
  const chart = svg("svg", {viewBox:"0 0 148 148","aria-hidden":"true"});
  chart.append(svg("circle",{cx:74,cy:74,r:62, class:stats.total ? "stage-track" : "stage-track stage-empty"}));
  let phase = 0;
  for (let i=0; i<stages.length; i++) {
    const count = stages[i][1];
    if (!count) continue;
    const span = 100*count/stats.total;
    chart.append(svg("circle", {cx:74,cy:74,r:62,pathLength:100,fill:"none",stroke:statusPalette[i],
      "stroke-width":12,"stroke-dasharray":span+" "+(100-span),"stroke-dashoffset":-phase,
      transform:"rotate(-90 74 74)"}));
    phase += span;
  }
  const center = html("div",stats.total>9999 ? "stage-center stage-large-number" : "stage-center");
  center.append(html("b",null,digits.format(stats.total)), html("small",null,stats.total ? "张图片" : "尚无工单"));
  wheel.append(chart,center);
  const legend = html("ul","stage-legend");
  for (let i=0; i<stages.length; i++) {
    const [label,count] = stages[i], li=html("li","stage-key stage-"+i);
    const ratio = stats.total ? (100*count/stats.total).toLocaleString("zh-CN",{maximumFractionDigits:1})+"%" : "—";
    li.append(html("span","stage-name",label), html("b","stage-count",digits.format(count)),html("span","stage-ratio",ratio));
    legend.append(li);
  }
  legend.setAttribute("aria-label","各处置状态的图片数与占比");
  root.replaceChildren(wheel,legend);
  document.getElementById("stageNote").textContent = stats.total
    ? "每张图片归入一个当前状态，占比按登记图片数计算。"
    : "登记图片后显示各状态占比。";
}

export function renderDashboard(stats, names) {
  renderCues(stats,names);
  renderStages(stats);
}
