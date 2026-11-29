import {parseTimed} from './core.js?v=1.5.0'

const origin = 'https://lures2019.github.io'
const service = 'https://treehouse-vault.vault-cloud.workers.dev'
const keyName = 'echo-field-personal-access'
const encoding = new TextEncoder()

export const mobileStudy = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent) || Boolean(window.EchoAndroid)
export const ownerAccess = () => !mobileStudy && location.origin === origin ? sessionStorage.getItem('treehouse-vault-session') : ''
const keyStore = () => mobileStudy ? localStorage : sessionStorage
export function studyAccess() {
  try { return keyStore().getItem(keyName) || sessionStorage.getItem(keyName) || ownerAccess() }
  catch { return ownerAccess() }
}
export const forgetStudyKey = () => { keyStore().removeItem(keyName); sessionStorage.removeItem(keyName) }

const url64 = bytes => btoa(Array.from(bytes, v=>String.fromCharCode(v)).join('')).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')

async function request(path, token, options={}) {
  const response = await fetch(service + '/api/' + path, {
    ...options, headers:{...options.headers,...(token && {Authorization:'Bearer '+token})},
    cache:'no-store', credentials:'omit', redirect:'error',
    signal:AbortSignal.timeout?.(options.method==='PUT'?240000:90000)
  })
  if (!response.ok) {
    const error = await response.json().catch(()=>null)
    throw new Error(error?.error || '私人听力暂时无法连接。')
  }
  return response
}

export async function verifyDesktop() {
  if (mobileStudy || location.origin !== origin) throw new Error('请在博客的电脑浏览器完成 GitHub 验证。')
  const {clientId} = await (await request('config')).json()
  const state = url64(crypto.getRandomValues(new Uint8Array(32)))
  const verifier = url64(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = url64(new Uint8Array(await crypto.subtle.digest('SHA-256', encoding.encode(verifier))))
  sessionStorage.setItem('treehouse-vault-login',JSON.stringify({state, verifier, expires:Date.now()+600000}))
  sessionStorage.setItem('echo-field-after-github',state)
  location.assign('https://github.com/login/oauth/authorize?' + new URLSearchParams({
    client_id:clientId, state, code_challenge:challenge, code_challenge_method:'S256',
    redirect_uri:origin+'/private/', allow_signup:'false', login:'lures2019'
  }))
}

export async function privateCatalog(key=studyAccess()) {
  if (!key) return []
  const rows = await (await request('echo/library',key)).json()
  if (!Array.isArray(rows)) throw new Error('私人目录无法读取。')
  return rows
}

export async function unlockPrivate(raw) {
  const key=raw.trim()
  if (!/^EF1-[0-9a-z]{7,12}\.[\w-]{43}$/.test(key)) throw new Error('请输入电脑上生成的完整密钥。')
  const rows = await privateCatalog(key)
  try { keyStore().setItem(keyName,key) } catch { sessionStorage.setItem(keyName,key) }
  return rows
}

export const newStudyKey = async () => (await request('echo/key',ownerAccess(),{method:'POST'})).json()
export async function privateAudio(id) {
  const response=await request('echo/audio/'+encodeURIComponent(id),studyAccess(),{headers:{Accept:'application/json'}})
  if (response.headers.get('Content-Type')?.includes('application/json')) {
    const media=await response.json()
    if (typeof media.url!=='string' || !media.url.startsWith('https://') || !Number.isFinite(media.validUntil))
      throw new Error('私人听力播放地址无效。')
    return media
  }
  return {blob:await response.blob()}
}
export const privateCaptions = async id => (await request('echo/captions/'+encodeURIComponent(id),studyAccess())).json()
export const savePrivateReview = (id,rows) => request('echo/captions/'+encodeURIComponent(id),ownerAccess(), {
  method:'PUT', headers:{'Content-Type':'application/json','X-Echo-Metadata':'reviewed'}, body:JSON.stringify(rows)
})

async function audioMime(file) {
  const header = new Uint8Array(await file.slice(0,12).arrayBuffer())
  const word = (start,end) => String.fromCharCode(...header.slice(start,end))
  if (word(4,8)==='ftyp') return 'audio/mp4'
  if (word(0,4)==='RIFF' && word(8,12)==='WAVE') return 'audio/wav'
  if (word(0,4)==='OggS') return 'audio/ogg'
  if (word(0,4)==='fLaC') return 'audio/flac'
  if (word(0,3)==='ID3' || header[0]===255 && (header[1]&224)===224) return 'audio/mpeg'
  throw new Error('无法识别音频格式。')
}

export async function syncLibrary(files, progress, quota=Infinity) {
  const token = ownerAccess()
  if (!token) throw new Error('请先通过 GitHub 验证。')
  const paths = new Map(Array.from(files,f=>[f.webkitRelativePath.split('/').slice(1).join('/'),f]))
  const existing = new Map((await privateCatalog(token)).map(row=>[row.remoteId,row]))
  const items = new Map()
  for (const [path,file] of paths) {
    if (!/^downloaded[^/]*\.json$/.test(path)) continue
    for (const row of JSON.parse(await file.text())) {
      if (/^[a-z0-9-]{4,80}$/.test(row.id) && typeof row.relative==='string') items.set(row.id,row)
    }
  }
  if (!items.size) throw new Error('请选择完整的「回声岛考试听力」文件夹。')
  const errors = []
  let synced = 0
  let attempted = 0
  const prioritized = [...items.values()].sort((a,b)=>Number(!existing.get(b.id))-Number(!existing.get(a.id)))
  for (const row of prioritized) {
    const path = row.relative.replaceAll('\\','/')
    const file = paths.get(path)
    if (!file) continue
    const remote = existing.get(row.id)
    const name = path.replace(/\.[^.]+$/,'')
    let caption
    for (const extension of ['.srt','.auto.srt']) {
      const source=paths.get(name+extension)
      if (source && parseTimed(await source.text()).some(cue=>cue.en && cue.zh)) {caption=source;break}
    }
    if (remote && (!remote.captionsPending || !caption)) continue
    if (attempted >= quota) break
    attempted += 1
    progress(synced,items.size,row.title)
    try {
      if (!remote) {
        if (file.size>48000000) throw new Error('文件超过 48 MB。')
        const meta = {title:row.title,board:row.board,duration:Number(row.duration),year:row.year,group:row.group,
          volume:row.board==='ielts' ? /剑桥雅思\s+(\d+)/.exec(row.title)?.[1] : ''}
        const headers={'Content-Type':await audioMime(file),'X-Echo-Metadata':url64(encoding.encode(JSON.stringify(meta)))}
        await request('echo/audio/'+row.id,token,{method:'PUT',headers,body:file})
      }
      if (caption) await request('echo/captions/'+row.id,token,{method:'PUT',headers:{'Content-Type':'text/plain; charset=utf-8'},body:caption})
      synced += 1
    } catch (error) {
      errors.push(row.title+'：'+error.message)
    }
    await new Promise(resolve=>setTimeout(resolve,800))
  }
  return {synced,errors,rows:await privateCatalog(token)}
}
