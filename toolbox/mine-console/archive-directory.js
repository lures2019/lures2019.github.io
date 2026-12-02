import {account, evidenceScope, archiveInfo} from "./workspace.js";
import {exportEventFiles} from "./event-archive.js";

let database;
function db(){
  if(!database)database=new Promise((resolve,reject)=>{
    const request=indexedDB.open("mine-local-archive",1);
    request.onupgradeneeded=()=>{
      request.result.createObjectStore("destinations");
      request.result.createObjectStore("receipts",{keyPath:"id"});
    };
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>{database=null;reject(request.error)};
  });
  return database;
}
async function transaction(store,mode,action){
  const connection=await db();
  return new Promise((resolve,reject)=>{
    const tx=connection.transaction(store,mode);
    const request=action(tx.objectStore(store));
    tx.oncomplete=()=>resolve(request.result);
    tx.onabort=()=>reject(tx.error||Error("无法保存本机归档设置"));
  });
}
const owner=()=>account()&&JSON.stringify([evidenceScope(),account().name]);
const destination=key=>transaction("destinations","readonly",s=>s.get(key));
const message=t=>{const el=document.querySelector("#archiveStatus");if(el)el.textContent=t;};
const supported=()=>typeof window.showDirectoryPicker==="function" && !!navigator.locks && !!window.indexedDB;

// Called after the private server acknowledges the upload. Persist the small receipt
// before removing the upload queue item, so a page reload can finish the local copy.
export async function rememberArchiveReceipt(detail){
  const key=JSON.stringify([detail.scope,detail.actor]);
  if(!supported()||key!==owner()||!await destination(key))return;
  const connection=await db();
  await new Promise((resolve,reject)=>{
    const tx=connection.transaction("receipts","readwrite"),store=tx.objectStore("receipts");
    const read=store.get(detail.id);
    read.onsuccess=()=>{if(!read.result)store.add({id:detail.id,caseId:detail.caseId,owner:key});};
    tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
  });
}
async function hasDirectory(parent,name){
  try{await parent.getDirectoryHandle(name);return true;}
  catch(error){if(error.name==="NotFoundError")return false;throw error;}
}
async function writeEvent(root,item,key){
  const {event,caseRecord}=await archiveInfo(item.id);
  if(event.id!==item.id||caseRecord.id!==item.caseId||event.caseId!==item.caseId)throw Error("事件与工单编号不一致");
  const {folder,files}=await exportEventFiles(event,caseRecord);
  if(owner()!==key)return false;
  if(!item.folder){
    let selected=folder,number=1;
    while(await hasDirectory(root,selected))selected=folder+" ("+(++number)+")";
    item.folder=selected;
    await transaction("receipts","readwrite",s=>s.put(item));
  }
  const parent=await root.getDirectoryHandle(item.folder,{create:true});
  for(const {name,blob} of files){
    if(owner()!==key)return false;
    const file=await parent.getFileHandle(name,{create:true});
    const writer=await file.createWritable();
    try{await writer.write(blob);await writer.close();}
    catch(error){await writer.abort().catch(()=>{});throw error;}
  }
  return true;
}
let busy=false;
async function drain(){
  if(!supported()||busy||!owner()||!navigator.onLine)return;
  busy=true;
  const key=owner();
  try{
    await navigator.locks.request("mine-archive-write",{ifAvailable:true},async lock=>{
      if(!lock||key!==owner())return;
      const root=await destination(key);
      if(!root)return;
      const receipts=await transaction("receipts","readonly",s=>s.getAll());
      const pending=receipts.filter(r=>r.owner===key);
      if(!pending.length)return;
      if(await root.queryPermission({mode:"readwrite"})!=="granted"){
        message("有 "+pending.length+" 件等待写入。请点“选择保存目录”重新授权。");return;
      }
      for(const item of pending){
        if(owner()!==key||!await destination(key))break;
        if(!await writeEvent(root,item,key))break;
        await transaction("receipts","readwrite",s=>s.delete(item.id));
        message("已保存至 "+root.name+" / "+item.folder);
      }
    });
  }catch(error){if(owner()===key)message("电脑归档待重试。"+error.message+"。也可以从工单下载。");}
  finally{busy=false;}
}

export function mountArchiveDirectory(){
  const panel=document.querySelector("#archiveSettings");
  if(!panel||!supported())return ()=>{};
  const choose=document.querySelector("#archiveChoose"),disable=document.querySelector("#archiveDisable");
  async function refresh(){
    const key=owner();
    panel.hidden=!key;
    if(!key){message("");return;}
    try{
      const root=await destination(key);if(key!==owner())return;
      disable.hidden=!root;
      message(root?"当前归档目录："+root.name:"尚未选择本机目录。");
      drain();
    }catch(error){message(error.message);}
  }
  choose.onclick=async()=>{
    const key=owner();if(!key)return;
    try{
      const root=await window.showDirectoryPicker({id:"mine-evidence",mode:"readwrite"});
      if(owner()!==key||await root.requestPermission({mode:"readwrite"})!=="granted")return;
      await navigator.locks.request("mine-archive-write",async()=>{
        if(owner()!==key)return;
        const previous=await destination(key);
        if(previous&&!await previous.isSameEntry(root)){
          const items=await transaction("receipts","readonly",s=>s.getAll());
          for(const row of items.filter(r=>r.owner===key&&r.folder)){
            delete row.folder;await transaction("receipts","readwrite",s=>s.put(row));
          }
        }
        await transaction("destinations","readwrite",s=>s.put(root,key));
      });
      await refresh();
    }catch(error){if(error.name!=="AbortError")message("无法使用该目录。"+error.message);}
  };
  disable.onclick=async()=>{
    const key=owner();if(!key)return;
    try{await navigator.locks.request("mine-archive-write",async()=>{
      await transaction("destinations","readwrite",s=>s.delete(key));
      const rows=await transaction("receipts","readonly",s=>s.getAll());
      for(const item of rows.filter(r=>r.owner===key))await transaction("receipts","readwrite",s=>s.delete(item.id));
    });await refresh();}catch(error){message(error.message);}
  };
  window.addEventListener("mine-evidence-received",drain);
  window.addEventListener("online",drain);
  setInterval(drain,30000);
  refresh();
  return refresh;
}
