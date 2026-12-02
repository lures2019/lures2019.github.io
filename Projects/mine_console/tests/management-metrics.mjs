import assert from "node:assert/strict";
import {managementReport,periodWindow} from "../web/management-metrics.js";

const w=(kind,date)=>{const r=periodWindow(kind,date);return [r.from,r.to,r.start,r.endExclusive];};
assert.deepEqual(w("day","2024-02-29"),["2024-02-29","2024-02-29","2024-02-28T16:00:00.000Z","2024-02-29T16:00:00.000Z"]);
assert.deepEqual(w("week","2027-01-03").slice(0,2),["2026-12-28","2027-01-03"]);
assert.deepEqual(w("week","2027-01-04").slice(0,2),["2027-01-04","2027-01-10"]);
assert.deepEqual(w("month","2024-02-01").slice(0,2),["2024-02-01","2024-02-29"]);
assert.deepEqual(w("quarter","2026-12-31").slice(0,2),["2026-10-01","2026-12-31"]);
assert.deepEqual(w("quarter","2026-04-01").slice(0,2),["2026-04-01","2026-06-30"]);
assert.deepEqual(w("year","2026-04-01").slice(0,2),["2026-01-01","2026-12-31"]);
assert.throws(()=>w("month","2025-02-29"));assert.throws(()=>w("hour","2026-12-01"));
const start="2026-11-30T16:00:00.000Z",last="2026-12-01T15:59:59.999Z",end="2026-12-01T16:00:00.000Z";
const before="2026-11-30T15:59:59.999Z",one="2026-12-01T01:00:00+08:00";
const two="2026-12-01T02:00:00+08:00",three="2026-12-01T03:00:00+08:00",four="2026-12-01T04:00:00+08:00";
const next="2026-12-02T03:00:00+08:00",after="2026-12-03T12:00:00+08:00";
const event=(id,classes,frameAt=start,receivedAt=frameAt)=>({id,classes,frameAt,receivedAt,caseId:"shared-case"});
const cls=(classId,status,at,revision)=>({kind:"class",classId,status,at,revision,verified:true});
const path=(classId,routeId,status,at,revision)=>({kind:"path",classId,routeId,status,nodes:["O3","P1","A5"],at,revision,actor:"安全员",evidence:"调度登记单"});
const audit=(eventId,history)=>({eventId,history,revision:history.length});
const events=[event("a",[0,0,4]),event("b",[4]),event("c",[1,2]),event("d",[1],last),event("old",[0],before),
  event("future",[0],end),event("slow",[2],start,next),event("a",[0,4]),event("broken",[0],"2026-12-01")];
const reviews=[
  audit("a",[cls(0,"confirmed",one,1),cls(4,"confirmed",one,2),path(0,"X","supported",two,3),path(4,"X","supported",three,4),path(0,"Y","supported",three,5)]),
  audit("a",[cls(0,"confirmed",one,1)]),
  audit("b",[cls(4,"confirmed",one,1),path(4,"X","supported",two,2),cls(4,"excluded",three,3),cls(4,"confirmed",four,4)]),
  audit("c",[cls(1,"confirmed",one,1),cls(2,"uncertain",two,2),path(1,"Z","supported",three,3),path(1,"Z","excluded",four,4)]),
  audit("d",[cls(1,"excluded",end,1)]),audit("old",[cls(0,"excluded",two,1)]),
  audit("slow",[cls(2,"confirmed",next,1)]),
];
const report=(now,ev=events,rev=reviews)=>managementReport(ev,rev,{period:"day",anchor:"2026-12-01",asOf:now});
const r=report(after);
assert.deepEqual(r.events,{total:5,confirmed:4,excluded:1,pending:0,mixedPending:1});
assert.deepEqual(r.asOfPeriodClose,{total:4,confirmed:3,excluded:0,pending:1,mixedPending:1});
assert.equal(r.periodClosed,true);assert.equal(r.quality.invalidEvents,1);assert.equal(r.quality.duplicateEvents,1);
assert.deepEqual(r.classes[2],{classId:2,triggered:2,confirmed:1,excluded:0,pending:0,uncertain:1});
assert.equal(r.classes.reduce((s,c)=>s+c.triggered,0),7);
assert.deepEqual(r.paths.map(p=>[p.routeId,p.rank,p.events]),[["X",1,1],["Y",1,1]]);
assert.equal(r.pathEvidenceEvents,1);assert.equal(r.confirmedWithoutSupportedPath,3);
assert.ok(r.recommendations.filter(x=>x.kind==="path").every(x=>x.text.includes("排班")));
assert.equal(r.activity.reviewedEvents,4);assert.equal(r.activity.earlierEvents,1);
assert.equal(r.activity.lateReviewedEvents,2);assert.equal(r.lag.reviewedEvents,5);
assert.equal(r.lag.p50Hours,1);assert.equal(r.lag.p90Hours,27);assert.equal(r.lag.missing,0);
assert.equal(r.coverage.known,false);assert.equal(r.coverage.eventRate,null);
const inProgress=report(two);
assert.equal(inProgress.periodClosed,false);assert.equal(inProgress.events.total,3);
assert.equal(inProgress.activity.lateReviewedEvents,0);
assert.equal(report(last).events.pending,1);
// Explicit UTC offsets denote the same instant; process-local timezone has no effect.
assert.deepEqual(report("2026-12-01T08:00:00+08:00"),report("2026-12-01T00:00:00Z"));
assert.throws(()=>report("2026-12-01 08:00:00"));
const blank=report(after,[],[]);
assert.equal(blank.lag.p50Hours,null);assert.equal(blank.lag.p90Hours,null);assert.deepEqual(blank.recommendations,[]);
const bad=report(after,[event("a",[0])],[audit("a",[
  {...cls(0,"confirmed",one,1),verified:false,actor:"",evidence:""},
  path(0,"X","supported",two,2),cls(0,"uncertain",before,3),
])]);
assert.equal(bad.quality.invalidReviewEntries,1);assert.equal(bad.quality.clockOrderConflicts,1);
assert.equal(bad.events.pending,1);assert.equal(bad.lag.reviewedEvents,0);assert.deepEqual(bad.paths,[]);
const ties=report(after,[event("1",[0]),event("2",[0])],[
  audit("1",[cls(0,"confirmed",one,1),...["Z","Y","X"].map((r,i)=>path(0,r,"supported",two,i+2))]),
  audit("2",[cls(0,"confirmed",one,1),path(0,"Z","supported",two,2),path(0,"Y","supported",two,3)]),
]);
assert.deepEqual(ties.paths.map(p=>[p.routeId,p.rank,p.events]),[["Y",1,2],["Z",1,2],["X",3,1]]);
console.log("PASS Beijing periods, half-open boundaries, as-of/arrival, multi-label counts, reviews, evidence changes, tied route ranks, lag, empty and unknown coverage.");
