// Camera events and human reviews only. The caller supplies the reporting cutoff.
import {factorChecks} from "./field-routes-data.js";
const HOUR=3600000, DAY=24*HOUR, BEIJING=8*HOUR;
const classStates=new Set(["pending","confirmed","excluded","uncertain"]);
const pathStates=new Set(["supported","excluded","uncertain"]);
const periods=new Set(["day","week","month","quarter","year"]);
const nonempty=value=>typeof value==="string"&&value.trim().length>0;
const instant=value=>typeof value==="string"&&/T.*(?:Z|[+-]\d\d:\d\d)$/i.test(value)?Date.parse(value):NaN;
const iso=millis=>new Date(millis).toISOString();
const dayLabel=value=>iso(value).slice(0,10);

export function periodWindow(period,anchor){
  if(!periods.has(period)||!/^\d{4}-\d{2}-\d{2}$/.test(anchor))throw Error("请选择正确的统计周期和日期。");
  const start=new Date(anchor+"T00:00:00Z");
  if(!Number.isFinite(+start)||dayLabel(+start)!==anchor)throw Error("统计日期无效。");
  if(period==="week")start.setUTCDate(start.getUTCDate()-(start.getUTCDay()+6)%7);
  if(["month","quarter","year"].includes(period))start.setUTCDate(1);
  if(period==="quarter")start.setUTCMonth(Math.floor(start.getUTCMonth()/3)*3);
  if(period==="year")start.setUTCMonth(0);
  const end=new Date(start);
  if(period==="day"||period==="week")end.setUTCDate(end.getUTCDate()+(period==="week"?7:1));
  else end.setUTCMonth(end.getUTCMonth()+({month:1,quarter:3,year:12})[period]);
  return {period,anchor,from:dayLabel(+start),to:dayLabel(+end-DAY),start:iso(+start-BEIJING),
    endExclusive:iso(+end-BEIJING),timeZone:"Asia/Shanghai"};
}

// Server projections carry verified=true only after validating the reviewer and evidence.
function reviewed(action){
  return action.verified===true || (nonempty(action.actor)&&nonempty(action.evidence));
}
function summarizeClasses(states){
  const values=[...states.values()];
  if(values.includes("confirmed"))return "confirmed";
  return values.length&&values.every(s=>s==="excluded")?"excluded":"pending";
}
function countCategories(){
  return {total:0,confirmed:0,excluded:0,pending:0,mixedPending:0};
}
function countEvent(aggregate,states){
  const status=summarizeClasses(states);
  aggregate.total++;
  aggregate[status]++;
  if(status==="confirmed"&&[...states.values()].some(s=>s==="pending"||s==="uncertain"))aggregate.mixedPending++;
  return status;
}
// Nearest rank is well-defined for a single observation. Empty series have no quantile.
function quantile(sorted,p){return sorted.length?sorted[Math.ceil(p*sorted.length)-1]:null;}

export function managementReport(events,reviews,{period,anchor,asOf}){
  const window=periodWindow(period,anchor), cutoff=instant(asOf);
  if(!Number.isFinite(cutoff))throw Error("统计截止时间须含时区。");
  const start=instant(window.start),end=instant(window.endExclusive);
  const inWindow=ms=>ms>=start&&ms<end;
  const aggregate=countCategories(), atPeriodEnd=countCategories();
  const classes=Array.from({length:5},(_,classId)=>({classId,triggered:0,confirmed:0,excluded:0,pending:0,uncertain:0}));
  const activity={reviewedEvents:0,earlierEvents:0,changes:0,lateReviewedEvents:0};
  const uniqueEvents=new Map(),latestReviews=new Map(),routeCounts=new Map(),durations=[];
  const quality={invalidEvents:0,duplicateEvents:0,invalidReviewEntries:0,clockOrderConflicts:0};
  let pathEvidenceEvents=0,withoutFirstReview=0;
  for(const event of events){
    const occurred=instant(event?.frameAt),received=instant(event?.receivedAt);
    const ids=Array.isArray(event?.classes)?[...new Set(event.classes)].filter(i=>Number.isInteger(i)&&i>=0&&i<5):[];
    if(!nonempty(event?.id)||!Number.isFinite(occurred)||!Number.isFinite(received)||!ids.length){quality.invalidEvents++;continue;}
    if(received>cutoff||occurred>cutoff)continue;
    if(uniqueEvents.has(event.id)){quality.duplicateEvents++;continue;}
    uniqueEvents.set(event.id,{occurred,received,ids});
  }
  for(const review of reviews){
    const previous=latestReviews.get(review?.eventId);
    if(review&&(!previous||review.revision>previous.revision))latestReviews.set(review.eventId,review);
  }
  for(const [id,{occurred,received,ids}] of uniqueEvents){
    const states=new Map(ids.map(classId=>[classId,"pending"])),closedStates=new Map(states);
    const history=latestReviews.get(id)?.history||[],routes=new Map();
    let touched=false,late=false,firstReviewTime=null;
    // Revision is the authoritative order of transitions. Multiple class entries can share a timestamp.
    const ordered=[...history].sort((a,b)=>a.revision-b.revision||instant(a.at)-instant(b.at));
    for(const action of ordered){
      const stamp=instant(action?.at);
      if(!Number.isFinite(stamp)||!states.has(action?.classId)||!reviewed(action)){quality.invalidReviewEntries++;continue;}
      if(stamp>cutoff)continue;
      if(action.kind==="class"&&classStates.has(action.status)){
        states.set(action.classId,action.status);
        if(action.status!=="confirmed"){
          for(const [key,path] of routes)if(path.classId===action.classId)routes.delete(key);
        }
        if(stamp<end)closedStates.set(action.classId,action.status);
        if(action.status!=="pending"&&firstReviewTime===null)firstReviewTime=stamp;
      }else if(action.kind==="path"&&pathStates.has(action.status)&&nonempty(action.routeId)&&Array.isArray(action.nodes)&&action.nodes.length>=2){
        if(action.status!=="supported"||states.get(action.classId)==="confirmed")routes.set(action.classId+"|"+action.routeId,action);
      }else{quality.invalidReviewEntries++;continue;}
      if(inWindow(stamp)){touched=true;activity.changes++;}
      if(stamp>=end)late=true;
    }
    if(touched){activity.reviewedEvents++;if(occurred<start)activity.earlierEvents++;}
    if(!inWindow(occurred))continue;
    countEvent(aggregate,states);
    // A late-arriving event was not yet available to the team at period close.
    if(received<end)countEvent(atPeriodEnd,closedStates);
    if(late)activity.lateReviewedEvents++;
    if(firstReviewTime===null)withoutFirstReview++;
    else if(firstReviewTime<occurred)quality.clockOrderConflicts++;
    else durations.push((firstReviewTime-occurred)/HOUR);
    for(const [classId,status] of states){classes[classId].triggered++;classes[classId][status]++;}
    const supported=new Map();
    for(const path of routes.values()){
      if(path.status==="supported"&&states.get(path.classId)==="confirmed")supported.set(path.routeId,path);
    }
    if(supported.size)pathEvidenceEvents++;
    for(const [routeId,path] of supported){
      const item=routeCounts.get(routeId)||{routeId,nodes:[...path.nodes],events:0};
      item.events++;routeCounts.set(routeId,item);
    }
  }
  durations.sort((a,b)=>a-b);
  const paths=[...routeCounts.values()].sort((a,b)=>b.events-a.events||(a.routeId<b.routeId?-1:a.routeId>b.routeId?1:0));
  paths.forEach((p,index)=>{p.rank=index&&p.events===paths[index-1].events?paths[index-1].rank:index+1;});
  const recommendations=[];
  if(aggregate.pending||aggregate.mixedPending)recommendations.push({kind:"review",count:aggregate.pending+aggregate.mixedPending,
    text:"逐项核对待审类别的原图、短片和当班记录，并登记复核结论。"});
  const missingPaths=aggregate.confirmed-pathEvidenceEvents;
  if(missingPaths)recommendations.push({kind:"material",count:missingPaths,text:"有已确认事件缺少核实路径。请调取当班材料，记录支持或排除的理由。"});
  for(const route of paths.filter(p=>p.rank===1)){
    const check=route.nodes.map(node=>Object.hasOwn(factorChecks,node)?factorChecks[node]:null).find(Boolean);
    recommendations.push({kind:"path",count:route.events,routeIds:[route.routeId],
      text:(check?check+"。":"请调取该路径对应的支持材料。")+"安排责任岗位复查并记录复验结果。"});
  }
  return {window,asOf:iso(cutoff),periodClosed:cutoff>=end,events:aggregate,asOfPeriodClose:atPeriodEnd,classes,activity,
    lag:{reviewedEvents:durations.length,missing:withoutFirstReview,clockConflicts:quality.clockOrderConflicts,
      p50Hours:quantile(durations,.5),p90Hours:quantile(durations,.9)},
    paths,pathEvidenceEvents,confirmedWithoutSupportedPath:missingPaths,recommendations,quality,
    coverage:{known:false,eventRate:null,reason:"尚无完整的值守覆盖、驾驶工时和里程分母。仅统计已登记事件。"}};
}
