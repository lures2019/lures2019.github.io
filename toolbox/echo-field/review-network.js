const api='https://treehouse-vault.vault-cloud.workers.dev/api/echo/'
const keyName='echo-field.arena.device.v1'
const supportedOrigins=new Set(['https://lures2019.github.io','https://appassets.androidplatform.net'])
const official='https://lures2019.github.io/toolbox/echo-field/review.html#team'
function failure(message,kind,status=0){return Object.assign(new Error(message),{kind,httpStatus:status})}
function identifier(){
  let token
  try{token=localStorage.getItem(keyName)}catch{}
  if(!/^[A-Za-z0-9_-]{43}$/.test(token || '')){
    const bytes=crypto.getRandomValues(new Uint8Array(32))
    token=btoa(String.fromCharCode(...bytes)).replace(/=+$/,'').replaceAll('+','-').replaceAll('/','_')
    try{localStorage.setItem(keyName,token)}catch{}
  }
  return token
}
export async function createNetwork(onPresence){
  const compatible=supportedOrigins.has(location.origin)&&Boolean(globalThis.crypto?.subtle)
  if(!compatible){
    onPresence({online:null})
    return {publicId:'',compatible,official,request:async()=>{throw failure('当前页面地址无法使用联机。请从正式网页或安卓应用打开。','origin')}}
  }
  const token=identifier()
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))
  const publicId='EF-'+Array.from(new Uint8Array(digest).slice(0,6),value=>value.toString(16).padStart(2,'0')).join('').toUpperCase()
  async function request(path,method='GET',body){
    const abort=new AbortController(), timer=setTimeout(()=>abort.abort(),20000)
    try{
      const headers={Authorization:'Bearer QR1-'+token}
      if(body!==undefined)headers['Content-Type']='application/json'
      const response=await fetch(api+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),cache:'no-store',signal:abort.signal})
      const result=await response.json().catch(()=>null)
      if(!response.ok){
        if(response.status>=500&&!result?.error)throw failure('联机服务暂时没有正常响应，请检查连接后重试。','service',response.status)
        throw failure(result?.error||'联机请求未完成（'+response.status+'）。','request',response.status)
      }
      if(!result||typeof result!=='object')throw failure('联机服务返回了无法读取的内容。','service',response.status)
      return result
    }catch(error){
      if(error.name==='AbortError')throw failure('联机请求等待超时，请先检查连接，再用原邀请码重试。','timeout')
      if(error instanceof TypeError)throw failure(navigator.onLine===false?'设备当前离线，联网后即可重试。':'当前网络未能访问联机服务，请换一个网络后重试。','network')
      throw error
    }
    finally{clearTimeout(timer)}
  }
  let last=0
  async function heartbeat(){
    if(document.hidden || Date.now()-last<30000)return
    last=Date.now()
    try{onPresence(await request('presence','POST'))}catch{onPresence({online:null})}
  }
  document.addEventListener('visibilitychange',heartbeat)
  setInterval(heartbeat,47000)
  heartbeat()
  return {publicId,request,compatible,official}
}

