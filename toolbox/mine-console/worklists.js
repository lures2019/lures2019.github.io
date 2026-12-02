import {names} from "./paths.js";
import {stats} from "./store.js";

export const scopes = Object.freeze({all:"全部", todo:"待办", archived:"已归档", overdue:"超期"});
const archived = new Set(["closed", "compliant", "dismissed"]);
const aliases = ["香烟 烟枝", "手机 低位操作", "手机通话 接电话 对讲机", "耳塞 耳机", "打哈欠"];

export function localDay(value = new Date()) {
  const d = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(d.valueOf())) throw Error("登记时间无效。");
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");
}
function validDay(s) {
  if (typeof s!=="string" || !/^\d{4}-\d\d-\d\d$/.test(s)) return false;
  const t = new Date(s+"T12:00:00Z");
  return Number.isFinite(t.valueOf()) && t.toISOString().slice(0,10)===s;
}
function inScope(row, scope, today) {
  if (scope==="all") return true;
  if (scope==="todo") return !archived.has(row.status);
  if (scope==="archived") return archived.has(row.status);
  if (scope==="overdue") return ["assigned","submitted"].includes(row.status) && !!row.due && row.due<today;
  throw Error("请选择有效的台账范围。");
}
const folded = s => String(s||"").normalize("NFKC").toLocaleLowerCase();
function matches(row, terms) {
  if (!terms.length) return true;
  const classes = [...new Set(row.detections.map(x=>x.classId))];
  const roles = row.history.flatMap(h=>[h.actor,h.owner]).filter(Boolean);
  const text = folded([row.id,row.owner,...roles,...classes.map(i=>names[i]+" "+aliases[i])].join(" "));
  return terms.every(t=>text.includes(t));
}

export function worklist(rows, {scope="all",status="",query="",page=1,pageSize=20}, today=localDay()) {
  if (![20,50,100].includes(pageSize)) pageSize=20;
  const terms = folded(query).trim().split(/\s+/).filter(Boolean);
  const counts={all:rows.length,todo:0,archived:0,overdue:0};
  const matched=[];
  for(const row of rows){
    counts[archived.has(row.status)?"archived":"todo"]++;
    if(inScope(row,"overdue",today)) counts.overdue++;
    if(inScope(row,scope,today) && (!status || row.status===status) && matches(row,terms)) matched.push(row);
  }
  const pages=Math.ceil(matched.length/pageSize);
  const number=Math.max(1,Math.min(pages || 1,Number.isInteger(page)?page:1));
  const first=(number-1)*pageSize;
  return {counts,page:number,pages,first,matched,visible:matched.slice(first,first+pageSize),pageSize};
}

export function periodReport(rows, mode, {from,to,scope}, now=new Date()){
  if(!validDay(from)||!validDay(to)||from>to) throw Error("请填写有效的起止日期，结束日期须等于或晚于开始日期。");
  if(!Object.hasOwn(scopes,scope)) throw Error("请选择报告范围。");
  const total=rows.filter(r=>r.mode===mode), today=localDay(now);
  const period=total.filter(r=>{const day=localDay(r.createdAt);return from<=day && day<=to});
  const included=period.filter(r=>inScope(r,scope,today));
  return {schema:"drivecue-period-report/1",mode,generatedAt:now.toISOString(),dateBasis:"登记时间，本设备当地自然日，含首尾",
    timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,from,to,scope,scopeLabel:scopes[scope],statusAsOf:today,
    denominator:{workspaceImages:total.length,periodImages:period.length,selectedImages:included.length},
    classOrder:names,stats:stats(included),cases:included,
    interpretation:"单位为所选台账中的去重图像。状态和超期按生成时的台账快照统计，不能据此重建历史日期的状态。"};
}
