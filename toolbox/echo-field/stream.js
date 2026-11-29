import {readSource,readCaptions,alignCaptions,cueAt,timeLabel} from './stream-format.js?v=1.0.0'
import {lookup} from './workshop-words.js?v=2.1.0'
import {profileKey,saveProfile,readProfile} from './review-engine.js?v=2.1.0'
import {localDay,normalized} from './core.js?v=1.5.0'

const $=id=>document.getElementById(id), state=text=>{$('video-state').textContent=text}
const picture=$('picture'), lines=$('lines'), loopButton=$('loop'), speed=$('speed'), watch=$('watch')
const historyKey='echo-field.streaming-position.v1', nativeRates=[.5,.75,1,1.25,1.5,1.75,2]
const errors={2:'视频链接不完整。',5:'浏览器没能播放这段视频。',100:'视频已被移除或设为私密。',101:'发布者限制了嵌入播放。',150:'发布者限制了嵌入播放。',153:'该环境的嵌入播放器无法识别来源。'}
let source, control, player, frame, apiReady, sourceStamp=0, lastSaved=0
let tracks={en:[],zh:[]}, map=[], listItems=[], active=-1, chosen=-1, looping=-1, selectedCue=-1, selection, clipsStamp=0
const history=()=>{
 try{return JSON.parse(localStorage.getItem(historyKey)||'{}')||{}}catch{return {}}
}
function remember(){
 if(!control||!source)return
 const now=control.time()
 if(!Number.isFinite(now)||Math.abs(now-lastSaved)<5)return
 lastSaved=now
 try{
  const prior=history()
  delete prior[source.key];prior[source.key]=Math.floor(now)
  localStorage.setItem(historyKey,JSON.stringify(Object.fromEntries(Object.entries(prior).slice(-24))))
 }catch{}
}
function controls(next,rates=nativeRates){
 control=next; speed.disabled=$('rewind').disabled=!next
 speed.replaceChildren(...rates.map(rate=>new Option(rate+'×',String(rate),false,rate===1)))
 loopButton.disabled=!control||chosen<0&&active<0
}
function definitionText(text){
 return text.replace(/^(?:\[[^\]]+\]\s*)/,'').replace(/^(?:[a-z]{1,5}\.)+\s*/i,'')
}
function renderLines(){
 map=alignCaptions(tracks.en,tracks.zh);listItems=[]
 active=chosen=looping=selectedCue=-1
 loopButton.disabled=true;loopButton.setAttribute('aria-pressed','false');loopButton.textContent='循环本句'
 $('save-word').hidden=true;$('definition').textContent='';selection=null
 const mode=$('subtitle-mode').value, visible=mode!=='off'
 const empty=document.createElement('li');empty.className='empty'
 if(!map.length||!visible){
  empty.textContent=visible?'有字幕文件时，可以点一句跳转并反复听。YouTube 自带的字幕显示在视频内。':'已隐藏导入的字幕。'
  lines.replaceChildren(empty)
 }else{
  const fragment=document.createDocumentFragment()
  for(const [i,line] of map.entries()){
   const li=document.createElement('li'), time=document.createElement('button')
   li.className='line';time.type='button';time.dataset.cue=i;time.textContent=timeLabel(line.start)
   time.setAttribute('aria-label','从 '+time.textContent+' 播放本句');li.append(time)
   for(const [id,locale] of [['en','en'],['zh','zh-CN']]){
    if((mode===id||mode==='both')&&line[id]){
     const text=document.createElement('p');text.lang=locale;text.textContent=line[id]
     if(id==='zh')text.className='translation'
     li.append(text)
    }
   }
   fragment.append(li);listItems.push(li)
  }
  lines.replaceChildren(fragment)
 }
 $('context').hidden=!visible||!map.some(line=>line.en)
}
function highlight(index){
 if(index===active)return
 listItems[active]?.removeAttribute('aria-current');active=index
 const item=listItems[index]
 if(item){
  item.setAttribute('aria-current','true')
  if(item.offsetTop-lines.offsetTop<lines.scrollTop || item.offsetTop-lines.offsetTop+item.offsetHeight>lines.scrollTop+lines.clientHeight){
   lines.scrollTop=item.offsetTop-lines.offsetTop-12
  }
 }
 loopButton.disabled=!control||chosen<0&&active<0
}
function jump(index){
 const line=map[index]
 if(!line||!control){state('请先打开视频并等待播放器就绪。');return}
 chosen=index
 if(looping>=0)looping=index
 control.seek(line.start);control.play();highlight(index)
}
function tick(){
 if(!control||document.hidden)return
 const now=control.time(), cue=map[looping]
 if(!Number.isFinite(now))return
 if(cue&&now>=cue.end-.06&&control.playing())control.seek(cue.start)
 else highlight(cueAt(map,now))
 remember()
}
function youtubeApi(){
 if(window.YT?.Player)return Promise.resolve(window.YT)
 if(apiReady)return apiReady
 apiReady=new Promise((yes,no)=>{
  const script=document.createElement('script')
  const timeout=setTimeout(fail,12500)
  function fail(){clearTimeout(timeout);script.remove();apiReady=null;no(new Error('无法连接 YouTube 控制服务。'))}
  window.onYouTubeIframeAPIReady=()=>{clearTimeout(timeout);yes(window.YT)}
  script.src='https://www.youtube.com/iframe_api';script.async=true;script.onerror=fail
  document.head.append(script)
 })
 return apiReady
}
function openYouTube(clip,stamp){
 const start=clip.start||history()[clip.key]||0
 const url=new URL('https://www.youtube-nocookie.com/embed/'+clip.id)
 const args={enablejsapi:1,playsinline:1,rel:0,cc_load_policy:1,cc_lang_pref:'en',origin:location.origin}
 if(start>0)args.start=Math.floor(start)
 Object.entries(args).forEach(([key,val])=>url.searchParams.set(key,val))
 const host=document.createElement('iframe')
 host.id='youtube-player-'+stamp;host.src=url;host.title='YouTube 视频播放器'
 host.allow='accelerometer; encrypted-media; gyroscope; picture-in-picture; fullscreen'
 host.allowFullscreen=true;host.referrerPolicy='strict-origin-when-cross-origin'
 picture.replaceChildren(host);frame=host
 watch.href=clip.watch;watch.hidden=false
 state('正在连接 YouTube。直接点播放器可播放。')
 youtubeApi().then(YT=>{
  if(stamp!==sourceStamp)return
  player=new YT.Player(host,{events:{
    onReady({target}){
     if(stamp!==sourceStamp)return
     const rates=target.getAvailablePlaybackRates()
     controls({time:()=>target.getCurrentTime(),seek:t=>target.seekTo(t,true),play:()=>target.playVideo(),rate:n=>target.setPlaybackRate(n),playing:()=>target.getPlayerState()===1},rates.length?rates:[1])
     state('播放器已就绪。有 CC 的视频可在播放器中选字幕。')
    },
    onPlaybackRateChange({data}){if(stamp===sourceStamp)speed.value=String(data)},
    onError({data}){if(stamp===sourceStamp){controls(null,[1]);state((errors[data]||'该视频暂时播不了。')+' 可试试在 YouTube 打开。')}}
  }})
 }).catch(()=>{
  if(stamp===sourceStamp)state('暂时连不上 YouTube 控制服务。可试用播放器自带的控件或在 YouTube 打开。')
 })
}
function openDirect(clip,stamp){
 const video=document.createElement('video')
 video.controls=true;video.preload='metadata';video.playsInline=true
 video.setAttribute('aria-label','在线视频播放器')
 picture.replaceChildren(video);frame=video
 state('正在读取视频。')
 video.addEventListener('loadedmetadata',()=>{
  if(stamp!==sourceStamp)return
  const saved=history()[clip.key]||0
  if(Number.isFinite(video.duration)&&saved>0&&saved<video.duration)video.currentTime=saved
  controls({time:()=>video.currentTime,seek:t=>{video.currentTime=Math.min(t,video.duration||t)},play:()=>video.play().catch(()=>state('请在视频画面上点播放。')),rate:n=>{video.playbackRate=n},playing:()=>!video.paused})
  state('视频已就绪。可直接播放，或导入字幕逐句练。')
 })
 video.addEventListener('ratechange',()=>{if(stamp===sourceStamp)speed.value=String(video.playbackRate)})
 video.addEventListener('error',()=>{if(stamp===sourceStamp){controls(null,[1]);state('视频地址暂时无法在线播放，或浏览器不支持此格式。')}})
 video.src=clip.url
}
$('open-video').addEventListener('submit',event=>{
 event.preventDefault()
 let next
 try{next=readSource($('video-url').value,location.origin)}catch(error){state(error.message);return}
 remember();controls(null,[1]);watch.hidden=true;watch.removeAttribute('href')
 const stamp=++sourceStamp
 if(player){player.destroy();player=null}
 if(frame?.tagName==='VIDEO'){frame.pause();frame.removeAttribute('src');frame.load()}
 if(source&&source.key!==next.key){
  tracks={en:[],zh:[]};clipsStamp++
  for(const code of ['en','zh'])$('captions-'+code).value=''
  $('file-state').textContent='已切换视频，可导入这一段的字幕。'
  renderLines()
 }
 source=next;lastSaved=next.start||history()[next.key]||0
 if(next.type==='youtube')openYouTube(next,stamp)
 else openDirect(next,stamp)
})
for(const code of ['en','zh'])$('captions-'+code).addEventListener('change',async event=>{
 const file=event.target.files[0], stamp=clipsStamp
 if(!file)return
 try{
  if(file.size>4*1024*1024)throw new Error('字幕文件太大，请按集导入 4 MB 以内的字幕。')
  const scan=readCaptions(await file.text())
  if(stamp!==clipsStamp||file!==event.target.files[0])return
  tracks[code]=scan
  $('file-state').textContent='已读入 '+[tracks.en.length?'英文 '+tracks.en.length+' 句':'',tracks.zh.length?'中文 '+tracks.zh.length+' 句':''].filter(Boolean).join(' · ')
  renderLines()
 }catch(error){if(stamp===clipsStamp){$('file-state').textContent=error.message;event.target.value=''}}
})
$('subtitle-mode').addEventListener('change',renderLines)
lines.addEventListener('click',event=>{const time=event.target.closest('[data-cue]');if(time)jump(Number(time.dataset.cue))})
function pickWord(){
 const selected=document.getSelection(), picked=selected?.toString().trim()
 const anchor=selected?.anchorNode, line=(anchor?.nodeType===1?anchor:anchor?.parentElement)?.closest('.line')
 if(line&&lines.contains(line)&&picked&&/^[A-Za-z][A-Za-z '’\-]{0,78}$/.test(picked)){
  $('word').value=picked
  selectedCue=Number(line.querySelector('[data-cue]').dataset.cue)
 }
}
lines.addEventListener('pointerup',pickWord)
lines.addEventListener('keyup',pickWord)
$('word').addEventListener('input',()=>{selectedCue=-1})
$('rewind').addEventListener('click',()=>{if(control)control.seek(Math.max(0,control.time()-5))})
speed.addEventListener('change',()=>control?.rate(Number(speed.value)))
loopButton.addEventListener('click',()=>{
 if(!control)return
 if(looping>=0)looping=-1
 else{
  const index=active>=0?active:chosen
  if(index<0)return
  looping=index;jump(index)
 }
 loopButton.setAttribute('aria-pressed',String(looping>=0))
 loopButton.textContent=looping>=0?'停止循环':'循环本句'
})
$('lookup-word').addEventListener('submit',async event=>{
 event.preventDefault()
 const word=$('word').value.trim().toLowerCase()
 if(!/^[a-z][a-z '’\-]{0,78}$/.test(word)){$('definition').textContent='请输入英文单词或短语。';return}
 $('definition').textContent='查词中…';$('save-word').hidden=true
 const row=map[selectedCue>=0?selectedCue:active>=0?active:chosen]
 const stamp=clipsStamp
 const record=await lookup(word)
 if(stamp!==clipsStamp||word!==$('word').value.trim().toLowerCase())return
 const translations=Array.isArray(record?.[1])?record[1].filter(text=>/[\u3400-\u9fff]/.test(text)):[]
 $('definition').textContent=[record?.[0]?'/'+record[0]+'/':'',...translations.slice(0,3)].join(' · ')||'词典未收录这一条，可以手动填写中文。'
 selection={word,example:row?.en||''}
 $('meaning').value=translations.length?definitionText(translations[0]).slice(0,90):''
 const {books}=readProfile()
 $('book').replaceChildren(...books.map(book=>new Option(book.name,book.id)))
 if(!books.some(book=>book.id==='stream-clips'))$('book').append(new Option('新建视频生词本','stream-clips'))
 $('book').value='stream-clips'
 $('save-word').hidden=false
})
$('save-word').addEventListener('submit',event=>{
 event.preventDefault()
 if(!selection)return
 const zh=$('meaning').value.trim(), id=$('book').value, today=localDay()
 if(!zh)return
 try{
  saveProfile(profileKey(),profile=>{
   let book=profile.books.find(book=>book.id===id)
   if(!book){book={id:'stream-clips',name:'视频生词本',items:[]};profile.books.push(book)}
   const item=(book.items||=[]).find(item=>normalized(item.en)===normalized(selection.word)&&item.zh===zh)
   if(item){if(!item.example)item.example=selection.example;return}
   book.items.push({id:crypto.randomUUID(),en:selection.word,zh,example:selection.example,due:today,added:today,reviews:0,speak:0,dictate:0,interval:0})
  })
  $('save-word').hidden=true;$('definition').textContent='已保存「'+selection.word+'」。'
 }catch{$('definition').textContent='本机存储暂时不可写。'}
})
setInterval(tick,230)
window.addEventListener('pagehide',remember)
