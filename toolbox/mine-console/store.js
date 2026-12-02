// Local records describe image-level cues. The audit trail is kept on this device.
import {fieldRoutes} from "./field-routes-data.js";
import {fieldProfile} from "./paths.js";
const fieldRoutePaths=new Map(fieldRoutes.map(([id,nodes])=>[id,nodes.join("/")]));
const checkRoutePaths=new Map(fieldProfile.chains.map(c=>[c.id,c.path.join("/")]));
const DB_NAME = "drivecue-mine-console-v1";
const TABLE = "cases";
export const STATUS_LABELS = Object.freeze({
  pending: "待复核", confirmed: "已确认线索", uncertain: "待补证", compliant: "合规",
  dismissed: "误检", assigned: "整改中", submitted: "待复验", closed: "已闭环"
});
export const ACTION_LABELS = Object.freeze({
  confirm: "确认可见线索", compliant: "判为合规", uncertain: "请求补证", dismiss: "标记误检",
  assign: "派发整改", submit: "提交复验", close: "复验通过", reject: "退回整改",
  comment: "补充说明", appeal: "申诉并重开"
});
const NEXT = {
  pending: ["confirm", "compliant", "uncertain", "dismiss"],
  uncertain: ["confirm", "compliant", "dismiss"],
  confirmed: ["assign", "compliant", "uncertain", "dismiss", "appeal"],
  assigned: ["submit", "appeal"], submitted: ["close", "reject", "appeal"],
  closed: ["appeal"], compliant: ["appeal"], dismissed: ["appeal"]
};
const RESULT = {
  confirm: "confirmed", compliant: "compliant", uncertain: "uncertain", dismiss: "dismissed",
  assign: "assigned", submit: "submitted", close: "closed", reject: "assigned", appeal: "pending"
};
const FINAL = new Set(["closed", "compliant", "dismissed"]);

function checkMode(mode) {
  if (mode !== "field") throw new Error("此记录不属于实测台账。");
  return mode;
}
function cleanText(value, label, max = 600) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new Error(`请填写${label}，最多 ${max} 个字符。`);
  }
  return value.trim();
}
function datetime() { return new Date().toISOString(); }
function dayLocal() {
  const now = new Date();
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
}
function cleanDue(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("请填写有效的整改截止日期。");
  const parsed = new Date(value + "T12:00:00Z");
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value) throw new Error("截止日期无效。");
  return value;
}
function audit(action, actor, note, extra = {}) {
  return {at: datetime(), action, actor, note, ...extra};
}

let opening;
function database() {
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(TABLE, {keyPath: "id"});
      store.createIndex("image", ["mode", "imageHash"], {unique: true});
      store.createIndex("mode", "mode");
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); opening = undefined; };
      resolve(db);
    };
    request.onerror = () => { opening = undefined; reject(new Error("无法打开本机台账，请检查浏览器的站点存储权限。")); };
  });
  return opening;
}

// All read/modify/write operations run in a single IDB transaction, including the revision check.
async function transaction(access, work) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(TABLE, access);
    let result, failure;
    const set = value => { result = value; };
    const fail = error => { failure = error; try { tx.abort(); } catch { /* already completed */ } };
    const read = (query, callback) => {
      query.onsuccess = () => { try { callback(query.result); } catch (error) { fail(error); } };
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure || tx.error || new Error("本机台账事务未提交，请检查剩余空间。"));
    try { work(tx.objectStore(TABLE), read, set); } catch (error) { fail(error); }
  });
}
function cleanDetection(item, width, height) {
  if (!item || !Number.isInteger(item.classId) || item.classId < 0 || item.classId > 4 ||
      !Number.isFinite(item.score) || item.score < 0 || item.score > 1 ||
      !Array.isArray(item.box) || item.box.length !== 4 || !item.box.every(Number.isFinite)) {
    throw new Error("预测框的类别、置信度或坐标不符合五类协议。");
  }
  const [x1, y1, x2, y2] = item.box;
  if (x1 < 0 || y1 < 0 || x2 > width || y2 > height || x1 >= x2 || y1 >= y2) throw new Error("预测框超出原图或面积为零。");
  return {classId: item.classId, score: item.score, box: [x1, y1, x2, y2]};
}

export function initialRecord({mode, imageHash, model, detections, width, height}, id, stamp, firstAt = stamp, creator = "系统") {
  checkMode(mode);
  if (typeof imageHash !== "string" || !/^[0-9a-f]{64}$/i.test(imageHash)) throw new Error("图片缺少 SHA-256 身份。");
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 65535)) throw new Error("原图尺寸无效。");
  if (!Array.isArray(detections) || detections.length > 300) throw new Error("每张图最多保存 300 个检测框。");
  const boxes = detections.map(item => cleanDetection(item, width, height));
  return {
    id, mode, imageHash: imageHash.toLowerCase(), model: cleanText(model, "模型版本", 180),
    width, height, detections: boxes, status: "pending", revision: 1, createdAt: stamp, updatedAt: stamp,
    owner: "", due: "", findingIndices: [],
    history: [audit("create", cleanText(creator,"登记人",64), boxes.length ? "预测已登记，等待人工复核。" : "已登记图像，模型在当前阈值下未给出目标。", {at: firstAt})]
  };
}
export async function createCase(input) {
  const record = initialRecord(input, crypto.randomUUID(), datetime());
  return transaction("readwrite", (store, read, set) => {
    read(store.index("image").get([record.mode, record.imageHash]), existing => {
      if (existing) return set({record: existing, duplicate: true});
      store.add(record);
      set({record, duplicate: false});
    });
  });
}
export function getCase(id) {
  return transaction("readonly", (store, read, set) => read(store.get(id), record => set(record?.mode === "field" ? record : null)));
}
export function listCases(mode) {
  checkMode(mode);
  return transaction("readonly", (store, read, set) => {
    read(store.index("mode").getAll(mode), rows => set(rows.sort((a,b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))));
  });
}
export function allowedActions(record) {
  if (!Object.hasOwn(NEXT, record?.status)) return [];
  return [...NEXT[record.status].filter(action => action !== "confirm" || record.detections.length), "comment"];
}
function cleanPathReview(value, replay) {
  if (!value || typeof value !== "object" || typeof value.branch !== "string" || !/^(A[1-5]|OTHER)$/.test(value.branch) ||
      !["demo","paper","field","manual","custom","check"].includes(value.kind) ||
      (value.branch==="OTHER" && value.kind!=="custom") ||
      !["unknown","supported","contradicted","unrelated"].includes(value.disposition)) {
    throw new Error("请选择有效的现场情况和核查意见。");
  }
  const source = cleanText(value.source, "路径来源", 64);
  if ((value.kind === "paper" && !/^[0-9a-f]{64}$/.test(source)) ||
      (value.kind === "demo" && (!replay || source !== "public-demo")) ||
      (["manual","custom"].includes(value.kind) && source !== "manual")) throw new Error("核查方向与所选条目不一致。");
  if(value.kind==="manual" && !replay)throw new Error("请填写具体的自定义核查方向。");
  const nodes = value.nodes;
  if (!Array.isArray(nodes) || nodes.length > 5 || new Set(nodes).size !== nodes.length ||
      nodes.some(node => typeof node !== "string" || !/^(?:O[1-5]|S[1-4]|P[1-7]|A[1-5])$/.test(node)) ||
      (nodes.length > 0 && (nodes.at(-1) !== value.branch || nodes.slice(0,-1).some(n => n.startsWith("A")))) ||
      (value.kind === "paper" && nodes.length === 1) ||
      (value.kind === "custom" && nodes.length!==0) ||
      (value.kind === "check" && checkRoutePaths.get(source)!==nodes.join("/")) ||
      (value.kind === "field" && fieldRoutePaths.get(source)!==nodes.join("/"))) throw new Error("路径编号、因素节点或末端行为与登记的分支不一致。");
  const extra={};
  if(value.kind==="custom")extra.direction=cleanText(value.direction,"要核查的具体问题",200);
  if(value.context!==undefined)extra.context=cleanText(value.context,"现场情境",240);
  return {branch:value.branch, nodes:[...nodes], kind:value.kind, source, disposition:value.disposition,
    ...extra,
    evidence:cleanText(value.evidence, "核查证据或待取证说明", 800), advice:cleanText(value.advice, "管理建议", 800)};
}
// Keep published template revisions available so an older handover can be replayed.
export const CHECKLISTS = {
  "RADIO/1": {name:"头侧设备与调度通信", items:["设备可辨为对讲机","现场记录支持当时承担调度通联任务","车辆状态及本矿相应通信要求已核实"]},
  "PHONE/1": {name:"低位设备与手机操作", items:["可见手持或操作低位设备","停车或行驶状态有独立材料","使用目的有司机说明或相应作业记录"]},
  "EAR/1": {name:"耳机与听力防护", items:["可见物确实佩戴于耳部","可区分耳机与劳保听力防护用品","本岗位的听力防护和通信要求已核实"]},
  "SMOKE/1": {name:"烟支与相似细物", items:["手部或口部可辨认出烟支","已核查笔、反光和背景细线等相似物","有补充视角或人员说明佐证当时情境"]},
  "YAWN/1": {name:"哈欠与班次情境", items:["前后画面支持哈欠动作","已核查说话等张口动作","已获得班次休息记录或司机补充说明"]}
};
export const CHECK_RESPONSES = {unknown:"待补证", supported:"材料支持", contrary:"材料相反"};
function checkTemplate(input) {
  if (!input || typeof input.key !== "string" || !Object.hasOwn(CHECKLISTS,input.key) ||
      !Array.isArray(input.answers) || input.answers.length !== CHECKLISTS[input.key].items.length ||
      input.answers.some(x => typeof x !== "string" || !Object.hasOwn(CHECK_RESPONSES,x))) {
    throw new Error("模板版本或现场核查选项无效。");
  }
  return {key:input.key, answers:[...input.answers], evidence:cleanText(input.evidence,"现场材料或待取证说明",320)};
}
export function checklistNote(input) {
  const v=checkTemplate(input), t=CHECKLISTS[v.key];
  const lines=t.items.map((item,i)=>item+"（"+CHECK_RESPONSES[v.answers[i]]+"）");
  return [t.name+" ["+v.key+"]", ...lines, "材料或待补证据："+v.evidence].join(" ｜ ");
}
export function applyAction(record, action, details, at, replay=false) {
  const actor = cleanText(details.actor, "操作人代号", 64);
  const note = cleanText(details.note, "复核理由或说明");
  if (!allowedActions(record).includes(action)) throw new Error("此操作不适用于当前状态。");
  const extra = {from: record.status, to: RESULT[action] || record.status, at};
  if (details.checklist !== undefined) {
    if (action !== "comment" || details.pathReview !== undefined) throw new Error("现场模板须单独登记为核查说明。");
    extra.checklist=checkTemplate(details.checklist);
    if (note !== checklistNote(extra.checklist)) throw new Error("显示记录与模板快照不一致。");
  }
  if (details.pathReview !== undefined) {
    if (action !== "comment") throw new Error("请通过补充说明保存人工路径核查。");
    extra.pathReview = cleanPathReview(details.pathReview,replay);
  }
  if (action === "confirm") {
    const indices = details.findingIndices ?? [];
    if(!replay && !indices.length)throw new Error("请至少勾选一个有证据支持的候选框。");
    if (!Array.isArray(indices) || indices.some(i => !Number.isInteger(i) || i < 0 || i >= record.detections.length)) throw new Error("复核框索引无效。");
    record.findingIndices = [...new Set(indices)].sort((a,b) => a-b);
    extra.findingIndices = record.findingIndices;
  }
  if (action === "assign") {
    record.owner = extra.owner = cleanText(details.owner, "整改责任岗位或代号", 80);
    record.due = extra.due = cleanDue(details.due);
  }
  if (["submit", "close", "reject"].includes(action)) {
    extra.evidence = cleanText(details.evidence || (action === "reject" ? note : ""), "整改或复验凭据说明", 800);
  }
  if (action === "close") {
    const submitter = record.history.slice().reverse().find(h => h.action === "submit")?.actor;
    if (!submitter || submitter.toLocaleLowerCase() === actor.toLocaleLowerCase()) throw new Error("请由整改提交人以外的人员填写复验结果。");
  }
  if (action === "appeal") { record.owner = ""; record.due = ""; record.findingIndices = []; }
  record.status = extra.to;
  record.history.push(audit(action, actor, note, extra));
  record.updatedAt = at;
  record.revision += 1;
}
export async function transition(id, revision, action, details = {}) {
  return transaction("readwrite", (store, read, set) => {
    read(store.get(id), record => {
      if (record?.mode !== "field") throw new Error("找不到这份实测台账记录。");
      if (!Number.isSafeInteger(revision) || revision !== record.revision) throw new Error("记录已在其他窗口更新，请刷新后重试。");
      applyAction(record, action, details, datetime());
      store.put(record);
      set(record);
    });
  });
}
export function stats(records) {
  const statusCounts = Object.fromEntries(Object.keys(STATUS_LABELS).map(key => [key, 0]));
  const classCounts = [0,0,0,0,0], classImages = [0,0,0,0,0];
  let boxes = 0, closed = 0, overdue = 0;
  const today = dayLocal();
  for (const record of records) {
    statusCounts[record.status] += 1;
    if (FINAL.has(record.status)) closed++;
    if (["assigned", "submitted"].includes(record.status) && record.due && record.due < today) overdue++;
    const found = new Set();
    for (const box of record.detections) { classCounts[box.classId]++; boxes++; found.add(box.classId); }
    for (const id of found) classImages[id]++;
  }
  return {total: records.length, boxes, classCounts, classImages, statusCounts, open: records.length-closed,
    closed, rectificationClosed: statusCounts.closed, overdue};
}
export function reportData(records, mode) {
  checkMode(mode);
  const rows = records.filter(r => r.mode === mode);
  return {schema: "drivecue-local-report/1", mode, generatedAt: datetime(), stats: stats(rows), cases: rows,
    interpretation: "单位为本机去重图片与检测框。复核、整改与复验为人工工作记录。该报告包含内部信息。"};
}

function isoStamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error("备份时间字段无效。");
  return value;
}
function sameJSON(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameJSON(a[key], b[key]));
}
function replayCase(input, mode) {
  if (!input || input.mode !== mode || typeof input.id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(input.id)) {
    throw new Error("备份记录的台账或 ID 无效。");
  }
  if (!Array.isArray(input.history) || !input.history.length || input.revision !== input.history.length) {
    throw new Error("备份记录的版本与审计步骤数不一致。");
  }
  const record = initialRecord(input, input.id, isoStamp(input.createdAt), isoStamp(input.history[0]?.at),input.history[0]?.actor);
  // Replay exactly the same rules as a live user edit; reconstructed fields are the only ones saved.
  for (const entry of input.history.slice(1)) {
    if (!entry || typeof entry !== "object") throw new Error("备份审计项无效。");
    applyAction(record, entry.action, entry, isoStamp(entry.at),true);
  }
  if (!sameJSON(record, input)) throw new Error("备份记录与逐项重放的审核历史不一致。");
  return record;
}
export async function restoreReport(report, mode) {
  checkMode(mode);
  if (!report || report.schema !== "drivecue-local-report/1" || report.mode !== mode || !Array.isArray(report.cases) ||
      !report.stats || report.cases.length > 10000 || Object.keys(report).some(k =>
        !["schema","mode","generatedAt","stats","cases","interpretation"].includes(k))) {
    throw new Error("请选择当前台账的完整工作报告（单次最多一万案）。");
  }
  if (new Blob([JSON.stringify(report)]).size > 32 * 1024 * 1024) throw new Error("单次恢复上限为 32 MiB。");
  isoStamp(report.generatedAt);
  const records = report.cases.map(input => replayCase(input, mode));
  if (new Set(records.map(r => r.id)).size !== records.length || new Set(records.map(r => r.imageHash)).size !== records.length) {
    throw new Error("备份内有重复记录或重复图片。");
  }
  const recomputed = stats(records);
  // Overdue is a date-dependent badge. An old report may have a different value on the day of restore.
  const overdue = report.stats.overdue;
  if (!Number.isInteger(overdue) || overdue < 0 || overdue > recomputed.statusCounts.assigned + recomputed.statusCounts.submitted ||
      !sameJSON(report.stats, {...recomputed, overdue})) throw new Error("备份统计与逐案记录不符。");
  return transaction("readwrite", (store, read, set) => {
    const result = {added: 0, unchanged: 0, total: records.length};
    let next = 0;
    const visit = () => {
      if (next === records.length) return set(result);
      const r = records[next++];
      read(store.get(r.id), existing => {
        if (existing) {
          if (!sameJSON(existing, r)) throw new Error("同一记录有不同版本或内容，整批恢复已撤回。请先分别保留两份原报告。");
          result.unchanged++;
          visit();
        } else {
          read(store.index("image").get([mode, r.imageHash]), other => {
            if (other) throw new Error("同图对应不同的记录 ID，整批恢复已撤回。");
            store.add(r);
            result.added++;
            visit();
          });
        }
      });
    };
    visit();
  });
}

// Suppress small cells and round observations before any aggregate leaves the device.
// Snapshot counts overlap. They are dashboard snapshots and cannot be summed across devices or time.
export function publicSummary(records, mode) {
  checkMode(mode);
  const rows = records.filter(r => r.mode === mode);
  const s = stats(rows);
  const coarse = count => count >= 10 && s.total - count >= 10 ? 10 * Math.floor(count / 10) : null;
  return {
    schema: "drivecue-coarse-summary/1", mode, eligible: s.total >= 10,
    imageCountLowerBound: 10 * Math.floor(s.total / 10),
    cueImageLowerBounds: s.classImages.map(coarse),
    resolvedImageLowerBound: coarse(s.closed),
    unit: "unique images per device, rounded down to tens",
    interpretation: "null means suppressed. Snapshots may overlap. Excludes personal data and detailed case counts."
  };
}
function githubAddress(repo) {
  if (typeof repo !== "string" || !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(repo) ||
      [".",".."].includes(repo.split("/")[1])) throw new Error("请输入私有仓库的 owner/repo。");
  return "https://api.github.com/repos/" + repo;
}
function hex(buffer) {
  return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, "0")).join("");
}
export async function syncSummary({repo, token, mode, confirmed, preview}) {
  checkMode(mode);
  if (confirmed !== true) throw new Error("请先核对汇总预览并确认本次同步。");
  const summary = publicSummary(await listCases(mode), mode);
  if (!summary.eligible) throw new Error("至少登记 10 张去重图片才能同步汇总。");
  if (JSON.stringify(summary) !== JSON.stringify(preview)) throw new Error("汇总已变化，请重新预览并确认。");
  const url = githubAddress(repo);
  if (typeof token !== "string" || !token.trim() || /\s/.test(token)) throw new Error("请输入本次使用的细粒度仓库令牌。");
  const payload = JSON.stringify(summary, null, 2) + "\n";
  const bytes = new TextEncoder().encode(payload);
  const sha = hex(await crypto.subtle.digest("SHA-256", bytes));
  const content = btoa(String.fromCharCode(...bytes));
  const path = `drivecue-summaries/v1/${mode}/${sha}.json`;
  const api = (endpoint, method = "GET", body) => fetch(url + endpoint, {
    method, body: body && JSON.stringify(body), credentials: "omit", redirect: "error",
    referrerPolicy: "no-referrer", cache: "no-store", headers: {
      Authorization: "Bearer " + token, Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28", ...(body ? {"Content-Type": "application/json"} : {})
    }
  });
  try {
    const meta = await api("");
    if (!meta.ok) throw new Error("无法验证仓库，请检查名称、令牌的有效期及仓库授权。");
    const target = await meta.json();
    if (target.private !== true || target.full_name?.toLowerCase() !== repo.toLowerCase()) {
      throw new Error("请使用所选的私有仓库。");
    }
    const endpoint = "/contents/" + path;
    async function exists() {
      const response = await api(endpoint);
      if (response.status === 404) return false;
      if (!response.ok) throw new Error("无法验证已存汇总，未提交。");
      const doc = await response.json();
      if (doc.type !== "file" || doc.encoding !== "base64" || doc.content?.replace(/\s/g, "") !== content) {
        throw new Error("同路径内容不一致，已保留远端原件。");
      }
      return true;
    }
    if (await exists()) return {path, unchanged: true};
    const write = await api(endpoint, "PUT", {message: "Save de-identified DriveCue snapshot", content});
    if (write.status === 201) return {path, unchanged: false};
    if ([409,422].includes(write.status) && await exists()) return {path, unchanged: true};
    throw new Error(`汇总未提交（GitHub ${write.status}）。请检查 Contents 写权限、仓库规则及网络。`);
  } finally {
    token = ""; // The caller also clears its password field. No credential is stored in IndexedDB.
  }
}
