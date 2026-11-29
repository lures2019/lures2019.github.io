const videoId=/^[\w-]{11}$/
const hosts=new Set(['youtube.com','www.youtube.com','m.youtube.com','youtube-nocookie.com','www.youtube-nocookie.com','youtu.be'])
function startTime(value=''){
 if(/^\d+$/.test(value))return Math.min(Number(value),86400)
 const units=/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(value)
 return units?Math.min((Number(units[1])||0)*3600+(Number(units[2])||0)*60+(Number(units[3])||0),86400):0
}
export function readSource(input,localOrigin){
 const raw=input.trim(), candidate=/^(?:www\.|m\.|youtu\.be\/|youtube\.com\/)/i.test(raw)?'https://'+raw:raw
 let url
 try{url=new URL(candidate)}catch{throw new Error('请输入完整的 YouTube 链接或视频直链。')}
 const local=url.protocol==='http:'&&url.origin===localOrigin&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)
 if((url.protocol!=='https:'&&!local)||url.username||url.password)throw new Error('请使用 HTTPS 视频链接。')
 if(hosts.has(url.hostname)){
  const [part,id]=url.pathname.split('/').slice(1)
  const key=url.hostname==='youtu.be'?part:part==='watch'?url.searchParams.get('v'):['shorts','live','embed'].includes(part)?id:''
  if(!videoId.test(key||''))throw new Error('请贴单个 YouTube 视频的分享链接。')
  const start=startTime(url.searchParams.get('t')||url.searchParams.get('start')||url.hash.slice(1).replace(/^t=/,''))
  return {type:'youtube',key:'yt:'+key,id:key,start,watch:'https://www.youtube.com/watch?v='+key+(start?'&t='+start+'s':'')}
 }
 if(!/\.(?:mp4|webm|ogv|m4v)$/i.test(url.pathname))throw new Error('可播放 YouTube 或 MP4、WebM、OGV、M4V 直链。')
 return {type:'direct',key:'url:'+url.origin+url.pathname,start:0,url:url.href}
}
function seconds(value){
 const components=value.replace(',','.').split(':').reverse().map(Number)
 return components[0]+60*components[1]+3600*(components[2]||0)
}
const timestamp=/^((?:\d+:)?[0-5]\d:[0-5]\d[,.]\d{3})\s*-->\s*((?:\d+:)?[0-5]\d:[0-5]\d[,.]\d{3})(?:[ \t]|$)/
const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '}
export function readCaptions(contents){
 const blocks=contents.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').trim().split(/\n[ \t]*\n/)
 const cues=[]
 for(const block of blocks){
  if(/^(?:NOTE(?:\s|$)|STYLE\s|REGION\s)/.test(block))continue
  const rows=block.split('\n'), timing=rows.findIndex(line=>timestamp.test(line.trim()))
  if(timing<0)continue
  const [,a,b]=timestamp.exec(rows[timing].trim()), start=seconds(a), end=seconds(b)
  if(end<=start)continue
  const text=rows.slice(timing+1).join('\n').replace(/<[^>\n]*>/g,'').replace(/&(amp|lt|gt|quot|apos|nbsp);/g,(_,name)=>entities[name]).trim()
  if(text)cues.push({start,end,text})
 }
 if(!cues.length)throw new Error('没有读到有效字幕，请检查 SRT 或 VTT 文件里的时间轴。')
 if(cues.length>6000)throw new Error('单个字幕文件最多 6000 行，请按集导入。')
 return cues.sort((a,b)=>a.start-b.start||a.end-b.end)
}
export function alignCaptions(english,chinese){
 if(!english.length)return chinese.map(cue=>({...cue,en:'',zh:cue.text}))
 let from=0
 return english.map(cue=>{
  while(from<chinese.length&&chinese[from].end<=cue.start)from++
  const matches=[]
  for(let i=from;i<chinese.length&&chinese[i].start<cue.end;i++){
   const line=chinese[i], span=Math.min(cue.end,line.end)-Math.max(cue.start,line.start)
   if(span>=Math.min(.16,(cue.end-cue.start)*.35)||line.start===cue.start)matches.push(line.text)
  }
  return {...cue,en:cue.text,zh:[...new Set(matches)].join('\n')}
 })
}
export function cueAt(cues,now){
 let low=0, high=cues.length
 while(low<high){
  const middle=(low+high)>>1
  if(cues[middle].start<=now)low=middle+1
  else high=middle
 }
 const index=low-1
 return index>=0&&cues[index].end>now?index:-1
}
export const timeLabel=seconds=>{
 const n=Math.max(0,Math.floor(seconds)), hours=Math.floor(n/3600)
 return (hours?hours+':':'')+(hours?String(Math.floor(n/60)%60).padStart(2,'0'):Math.floor(n/60))+':'+String(n%60).padStart(2,'0')
}
