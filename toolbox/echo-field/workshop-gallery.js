const repo = 'lures2019/treehouse-todo'
const path = 'echo-workshop/'
const api = 'https://api.github.com'
const raw = 'https://raw.githubusercontent.com/'+repo+'/main/'
let publisher

async function github(url,{token,method='GET',data}={}) {
  const response=await fetch(api+url,{method,cache:'no-store',credentials:'omit',redirect:'error',
    referrerPolicy:'no-referrer',headers:{Accept:'application/vnd.github+json',...(token && {Authorization:'Bearer '+token}),
      ...(data && {'Content-Type':'application/json'})},body:data && JSON.stringify(data),signal:AbortSignal.timeout?.(90000)})
  if(!response.ok) throw Object.assign(new Error(response.status===401?'GitHub 令牌无效或已过期。':
    response.status===403?'GitHub 拒绝访问，请检查仓库和 Contents 权限。':
    response.status===409?'作品区已有更新，请重试。':'GitHub 请求未完成。'),{status:response.status})
  return response.json()
}

export async function verifyPublisher(token) {
  if(!/^github_pat_[A-Za-z0-9_]{30,}$/.test(token))throw new Error('请输入 GitHub Fine-grained 令牌。')
  const account=await github('/user',{token})
  if(account.id!==58651127)throw new Error('只有 lures2019 可以发布。')
  const repository=await github('/repos/'+repo,{token})
  if(repository.private || repository.permissions?.push===false)throw new Error('请检查公开仓库的写入权限。')
  publisher=token
}
export const publishingAllowed = ()=>Boolean(publisher)

export async function works() {
  const resp=await fetch(raw+path+'index.json?t='+Math.floor(Date.now()/30000),{cache:'no-store',referrerPolicy:'no-referrer'})
  if(resp.status===404)return []
  if(!resp.ok)throw new Error('公开作品暂时无法读取。')
  const data=await resp.json()
  return Array.isArray(data.works)?data.works:[]
}

export const workLink = name => /^echo-workshop\/\d{4}-\d{2}\/[a-f0-9-]+\.(pdf|wav)$/.test(name) ? raw+name:''

async function encoded(blob) {
  const bytes=new Uint8Array(await blob.arrayBuffer())
  let binary=''
  for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768))
  return btoa(binary)
}

const put = (name,content,sha) => github('/repos/'+repo+'/contents/'+name,{token:publisher,method:'PUT',
  data:{branch:'main',content,sha,message:'发布回声岛学习作品'}})

export async function publishWork(title,files) {
  if(!publisher)throw new Error('请先验证站主身份。')
  if(!files.length)throw new Error('请先导出一个文件。')
  if(files.some(file=>file.blob.size>48000000))throw new Error('请分批导出。单个公开文件上限为 48 MB。')
  const day=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'})
  const id=crypto.randomUUID()
  const month=day.slice(0,7)
  const base=path+month+'/'+id
  const entry={id,title,date:day,files:[]}
  for (const file of files) {
    const name=base+'.'+file.type
    await put(name,await encoded(file.blob))
    entry.files.push({path:name,type:file.type,label:file.label})
  }
  for(let attempt=0;attempt<3;attempt+=1){
    try{
      const old=await github('/repos/'+repo+'/contents/'+path+'index.json?ref=main',{token:publisher}).catch(error=>{if(error.status!==404)throw error})
      const current=old?JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(old.content.replace(/\s/g,'')),c=>c.charCodeAt(0)))):{works:[]}
      if(!current.works.some(row=>row.id===id))current.works.unshift(entry)
      await put(path+'index.json',await encoded(new Blob([JSON.stringify({version:1,works:current.works})])),old?.sha)
      return entry
    }catch(error){if(attempt===2 || ![409,422].includes(error.status))throw error}
  }
}
