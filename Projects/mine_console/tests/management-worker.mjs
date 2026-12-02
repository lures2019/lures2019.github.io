// Run after camera-evidence.cjs in a newly created, local Wrangler workspace.
import assert from "node:assert/strict";
import {fieldRoutes} from "../web/field-routes-data.js";
const worker=process.env.MINE_WORKER_TEST_URL;
if(new URL(worker).hostname!=="127.0.0.1")throw Error("Use an isolated loopback Worker.");
const request=async(path,method="GET",token,data)=>{
  const headers={};if(token)headers.Authorization="Bearer "+token;
  if(data&&!(data instanceof FormData))headers["Content-Type"]="application/json";
  const response=await fetch(worker+"/api/"+path,{method,headers,body:data instanceof FormData?data:data?JSON.stringify(data):undefined});
  return {status:response.status,body:await response.json()};
};
const getToken=async username=>(await request("login","POST",null,{username,password:"mine-trial-pass-local"})).body.token;
const safety=await getToken("safety"),driver=await getToken("driver");
const original=(await request("camera-events","GET",driver)).body.events.find(e=>e.station==="QA-desktop");assert.ok(original);
const bytes=await(await fetch(worker+"/api/camera-events/"+original.id+"/photo",{headers:{Authorization:"Bearer "+driver}})).blob();
const route=fieldRoutes.find(([,nodes])=>nodes.at(-1)==="A4")[0];
const day="2023-09-16",today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const url=(kind,day,unit="day")=>"management/"+kind+"?unit="+unit+"&date="+day;
const reportUrl=url("report",day);
assert.equal((await request(reportUrl)).status,401);
const ids=[];
for(let i=0;i<27;i++){
  const id=crypto.randomUUID(),at=new Date(Date.parse(day+"T01:00:00Z")+i*1000).toISOString();
  const metadata={...original,id,station:"PRIVATE-QA-CAB",actor:undefined,classes:[0,2],
    firstSeenAt:at,frameAt:at,triggeredAt:at,scope:undefined,frames:undefined,
    detections:[{classId:0,score:.9,box:[1,2,20,22]},{classId:0,score:.88,box:[1,2,20,22]},{classId:2,score:.83,box:[22,3,43,25]}],
    clipState:"missing",clipNote:"只有合成测试抓拍",clipSha256:null,clipStart:null,clipEnd:null,durationMs:0};
  const f=new FormData();f.set("metadata",JSON.stringify(metadata));f.set("photo",bytes,"source.jpg");
  const r=await request("camera-events","POST",driver,f);
  assert.equal(r.status,201,JSON.stringify(r));assert.equal(r.body.caseId,original.caseId);ids.push(id);
  if(i===0)assert.equal((await request("camera-events","POST",driver,f)).body.duplicate,true);
}
const path="camera-events/"+ids[0]+"/review",patch=(p,t=safety)=>request(path,"PATCH",t,p);
const pending=(await request(path,"GET",driver)).body.review;
assert.equal(pending.revision,0);assert.equal(pending.classes.length,2);
assert.deepEqual(pending.classes.map(c=>c.status),["pending","pending"]);
const caseRecord=(await request("camera-events/"+ids[0]+"/archive","GET",safety)).body.caseRecord;
await request("cases/"+caseRecord.id,"PATCH",safety,{revision:caseRecord.revision,action:"confirm",details:{note:"仅对原工单的结论",findingIndices:[0]}});
assert.equal((await request(path,"GET",safety)).body.review.revision,0);
const first={revision:0,classId:0,status:"confirmed",evidence:"现场资料 卷 A",actor:"spoofed"};
assert.equal((await patch(first,driver)).status,403);
assert.equal((await patch({...first,evidence:"  "})).status,400);
assert.equal((await patch({...first,classId:4})).status,400);
assert.equal((await patch({revision:0,classId:0,routeId:route,pathStatus:"supported",evidence:"尚未确认类别"})).status,409);
const concurrent=await Promise.all([patch(first),patch(first)]);
assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,409]);
const firstAt=concurrent.find(r=>r.status===200).body.review.history[0].at;
const supported=await patch({revision:1,classId:0,routeId:route,pathStatus:"supported",evidence:"复核时钟、调度凭证",advice:"交班复验",nodes:["FAKE"]});
assert.equal(supported.status,200);assert.equal(supported.body.review.paths[0].actor,"safety");
assert.deepEqual(supported.body.review.paths[0].nodes,fieldRoutes.find(([id])=>id===route)[1]);
const asOf=(await request(reportUrl,"GET",driver)).body.asOf;
const period=(await request(reportUrl+"&asOf="+encodeURIComponent(asOf),"GET",safety)).body;
assert.equal(period.events.total,27);assert.equal(period.events.confirmed,1);assert.equal(period.events.mixedPending,1);assert.equal(period.events.pending,26);
assert.equal(period.classes[0].triggered,27);assert.equal(period.classes[2].triggered,27);
assert.equal(period.paths[0].events,1);assert.equal(period.asOfPeriodClose.total,0);
assert.equal(period.activity.lateReviewedEvents,1);assert.equal(period.coverage.eventRate,null);
for(const secret of ["PRIVATE-QA-CAB","卷 A","safety","driver",ids[0],original.caseId,original.photoSha256])assert.ok(!JSON.stringify(period).includes(secret));
const pathEvents=url("events",day)+"&route="+encodeURIComponent(route);
assert.deepEqual((await request(pathEvents,"GET",driver)).body.items.map(e=>e.id),[ids[0]]);
assert.equal((await request(url("events",day)+"&route=BAD","GET",driver)).status,400);
const historical=(await request(reportUrl+"&asOf="+encodeURIComponent(day+"T15:59:59.999Z"),"GET",safety)).body;
assert.equal(historical.events.total,0);
const firstPage=(await request(url("events",day),"GET",driver)).body;
assert.equal(firstPage.items.length,25);assert.ok(firstPage.next);
const secondPage=(await request(url("events",day)+"&before="+encodeURIComponent(firstPage.next)+"&asOf="+encodeURIComponent(firstPage.asOf),"GET",driver)).body;
assert.equal(secondPage.items.length,2);assert.equal(secondPage.next,null);
assert.equal(new Set([...firstPage.items,...secondPage.items].map(e=>e.id)).size,27);
const invalid=await request(url("events",day)+"&before=wrong","GET",driver);assert.equal(invalid.status,400);
const reject=await patch({...first,revision:2,status:"excluded",evidence:"新的当班凭证显示停车"});assert.equal(reject.status,200);assert.deepEqual(reject.body.review.paths,[]);
assert.equal((await patch({...first,revision:3})).status,200);
assert.deepEqual((await request(reportUrl,"GET",safety)).body.paths,[]);
assert.deepEqual((await request(pathEvents,"GET",driver)).body.items,[]);
assert.deepEqual((await request(pathEvents+"&asOf="+encodeURIComponent(asOf),"GET",driver)).body.items.map(e=>e.id),[ids[0]]);
await patch({revision:4,classId:2,status:"excluded",evidence:"经调度核对为授权使用"});
const final=await request(path,"GET",safety);assert.equal(final.body.review.history.length,5);
assert.equal(final.body.review.history[0].at,firstAt);assert.ok(final.body.review.history.every(h=>h.actor==="safety"));
assert.equal((await request("camera-events/"+ids[1]+"/review","GET",safety)).body.review.revision,0);
assert.equal((await request(url("report",today),"GET",safety)).body.activity.earlierEvents,1);
for(const unit of ["week","month","quarter","year"]){
  const r=await request(url("report",day,unit),"GET",safety);assert.equal(r.body.events.total,27,JSON.stringify(r));
}
assert.equal((await request("gallery?page=1")).body.total,0);
console.log("PASS real Worker: 27 independent camera events / 1 reused case / 54 class opportunities; duplicate upload, five calendar periods, two pages, late receipt/review, evidence-backed class + path, stable cutoff, revoked paths, role and revision conflicts, no public media");
