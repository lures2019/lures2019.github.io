const api='https://treehouse-vault.vault-cloud.workers.dev/api/echo/'
const keyName='echo-field.arena.device.v1'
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
  const token=identifier()
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))
  const publicId='EF-'+Array.from(new Uint8Array(digest).slice(0,6),value=>value.toString(16).padStart(2,'0')).join('').toUpperCase()
  async function request(path,method='GET',body){
    const abort=new AbortController(), timer=setTimeout(()=>abort.abort(),12000)
    try{
      const headers={Authorization:'Bearer QR1-'+token}
      if(body!==undefined)headers['Content-Type']='application/json'
      const response=await fetch(api+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),cache:'no-store',signal:abort.signal})
      const result=await response.json()
      if(!response.ok)throw new Error(result.error||'联机服务暂时无法连接。')
      return result
    }catch(error){if(error.name==='AbortError'||error instanceof TypeError)throw new Error('联机服务暂时无法连接。');throw error}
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
  return {publicId,request}
}

