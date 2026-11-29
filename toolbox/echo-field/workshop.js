import {escape as esc} from './core.js?v=1.5.0'
import {parseWords,prepareVocabulary} from './workshop-words.js?v=2.1.0'
import {printableVocabulary} from './workshop-pdf.js?v=2.1.0'
import {verifyPublisher,publishingAllowed,works,workLink,publishWork} from './workshop-gallery.js'

const $=id=>document.getElementById(id)
let active='words', rows=[], image, imageUrl, outputUrl
let activeOcr, tts, speechId=0, transferringExport=false
let gallery=[], pendingExports=[]
let dailyPacket=false
const jobs=new Map()
const status=text=>{$('workshop-status').textContent=text}

function view(name) {
  active=name
  for(const section of ['words','reader','gallery'])$(section).hidden=section!==name
  document.querySelectorAll('[data-tab]').forEach(button=>button.setAttribute('aria-pressed', String(button.dataset.tab===name)))
  $('publish-region').hidden=!publishingAllowed()
  if(name==='gallery')refreshGallery().catch(error=>status(error.message))
}
document.querySelectorAll('[data-tab]').forEach(button=>button.addEventListener('click',()=>view(button.dataset.tab)))

async function working(button, label, task) {
  if(button.disabled)return
  button.disabled=true
  status(label)
  try{await task()}catch(error){status(error.message || '处理未完成，请重试。')}
  finally{button.disabled=false}
}

function previewWords() {
  $('word-preview').innerHTML=rows.map((row,index)=>'<article class="word-card"><strong class="term">'+esc(row.word)+'</strong><span class="ipa">'+(row.ipa?'/'+esc(row.ipa)+'/':'音标待补')+'</span>'+
    '<label>释义<input data-row="'+index+'" data-field="meaning" maxlength="80" value="'+esc(row.meaning)+'"></label>'+
    '<label>例句<input data-row="'+index+'" data-field="sentence" maxlength="180" value="'+esc(row.sentence)+'" placeholder="此义项待补例句"></label>'+
    '<label>例句译文<input data-row="'+index+'" data-field="translation" maxlength="120" value="'+esc(row.translation)+'"></label>'+
    (row.difficult?'<p class="help">难词 '+esc(row.difficult)+'</p>':'')+
    (row.credit?'<p class="help">'+esc(row.credit)+'</p>':'')+'</article>').join('')
  $('word-count').textContent=rows.length+' 词'
  $('export-pdf').disabled=$('export-dictation').disabled=!rows.length
  $('save-review-words').disabled=!rows.length
  const pending=rows.filter(row=>!row.sentence).length
  status(pending?'已生成 '+rows.length+' 个词条，'+pending+' 个义项待补例句。':'已生成 '+rows.length+' 个词条。')
}

$('make-words').onclick=()=>working($('make-words'),'正在匹配音标和例句…',async()=>{
  dailyPacket=false
  const input=parseWords($('source-words').value)
  if(!input.length)throw new Error('请先填写至少一个单词。')
  rows=await prepareVocabulary(input)
  pendingExports=[]
  $('publish-current').disabled=true
  previewWords()
})
$('word-preview').oninput=event=>{
  const field=event.target.dataset.field
  if(field)rows[Number(event.target.dataset.row)][field]=event.target.value
}

$('save-review-words').onclick=()=>working($('save-review-words'),'正在加入生词本…',async()=>{
  const {profileKey,saveProfile}=await import('./review-engine.js?v=2.0.0')
  const date=new Date()
  const today=[date.getFullYear(),date.getMonth()+1,date.getDate()].map((part,i)=>String(part).padStart(i?2:4,'0')).join('-')
  let added=0
  saveProfile(profileKey(),data=>{
    let book=data.books.find(book=>book.id==='workshop')
    if(!book){book={id:'workshop',name:'工作台词汇',items:[]};data.books.push(book)}
    for(const row of rows){
      if(!row.meaning.trim()||book.items.some(word=>word.en.toLowerCase()===row.word.toLowerCase()&&word.zh===row.meaning.trim()))continue
      book.items.push({id:crypto.randomUUID?.()||Date.now().toString(36)+'-'+Math.random().toString(36).slice(2),en:row.word,zh:row.meaning.trim(),example:row.sentence,due:today,added:today,reviews:0,speak:0,dictate:0,interval:0})
      added++
    }
  })
  status(added?'已将 '+added+' 个词加入「工作台词汇」。':'没有可加入的新词，请检查中文释义。')
})

async function saveOnAndroid(bridge,blob,filename,type) {
  if(transferringExport)throw new Error('请等待当前文件生成完毕。')
  const mime=type==='pdf'?'application/pdf':'audio/wav'
  if(!bridge.startExport(filename,mime,blob.size))throw new Error('请先关闭上一次的保存窗口，或缩短本次导出的内容。')
  transferringExport=true
  try{
    const size=256*1024
    for(let offset=0;offset<blob.size;offset+=size){
      const base64=await new Promise((resolve,reject)=>{
        const reader=new FileReader()
        reader.onload=()=>resolve(reader.result.split(',')[1])
        reader.onerror=()=>reject(new Error('无法读取导出文件。'))
        reader.readAsDataURL(blob.slice(offset,offset+size,mime))
      })
      if(!bridge.appendExport(base64))throw new Error('无法写入导出文件。')
    }
    if(!bridge.finishExport())throw new Error('无法打开系统保存窗口。')
  }catch(error){bridge.cancelExport();throw error}
  finally{transferringExport=false}
}

async function download(blob,filename,type,label,category) {
  if(window.EchoAndroid?.startExport)await saveOnAndroid(window.EchoAndroid,blob,filename,type)
  else{
    const url=URL.createObjectURL(blob)
    Object.assign(document.createElement('a'),{href:url,download:filename}).click()
    setTimeout(()=>URL.revokeObjectURL(url),2000)
  }
  pendingExports=pendingExports.filter(file=>file.category===category && file.type!==type)
  pendingExports.push({blob,type,label,category})
  $('publish-current').disabled=false
  if(type==='wav'){
    if(outputUrl)URL.revokeObjectURL(outputUrl)
    outputUrl=URL.createObjectURL(blob)
    $('workshop-audio').src=outputUrl
    $('workshop-audio').hidden=false
  }
}

$('export-pdf').onclick=()=>working($('export-pdf'),'正在排版 A4 讲义…',async()=>{
  const title=$('sheet-title').value.trim() || '英语词汇听写'
  await document.fonts?.ready
  await download(await printableVocabulary(title,rows,undefined,{practice:dailyPacket}),title+'.pdf','pdf','A4 讲义','words')
  status('A4 PDF 已生成。')
})

function setImage(file) {
  if(!file?.type.startsWith('image/'))throw new Error('请选择图片文件。')
  if(file.size>16000000)throw new Error('图片超过 16 MB，请先裁剪。')
  if(imageUrl)URL.revokeObjectURL(imageUrl)
  image=file
  imageUrl=URL.createObjectURL(file)
  $('ocr-preview').src=imageUrl
  $('ocr-preview').hidden=false
  $('image-tip').hidden=true
  $('recognize').disabled=false
  status('')
}
$('ocr-file').onchange=event=>{try{setImage(event.target.files[0])}catch(error){status(error.message)}}
document.addEventListener('paste',event=>{
  if(active!=='reader')return
  const file=[...event.clipboardData.files].find(f=>f.type.startsWith('image/'))
  if(file){event.preventDefault();try{setImage(file)}catch(error){status(error.message)}}
})

$('recognize').onclick=()=>working($('recognize'),'正在加载英文文字识别…',async()=>{
  activeOcr ||= import('./workshop-tesseract.vendor.js')
    .then(module=>(module.createWorker || module.default.createWorker)('eng',1,{logger:info=>{
      if(info.status==='recognizing text')status('正在识别 '+Math.round(info.progress*100)+'%。')
    }})).catch(error=>{activeOcr=null;throw error})
  const source=image
  const prior=$('reader-text').value
  const {data}=await (await activeOcr).recognize(source)
  const text=data.text.replace(/-\n(?=\w)/g,'').split(/\n{2,}/).map(p=>p.replace(/\n/g,' ').trim()).filter(Boolean).join('\n\n')
  if(!text)throw new Error('没有识别到英文文字。请换一张更清晰的截图。')
  if(image!==source || $('reader-text').value!==prior){status('输入内容已有变化，请再次识别。');return}
  $('reader-text').value=text
  status('已识别，可在右侧复核和修改。')
})

function browserVoice(text,lang,speed) {
  if(!tts){
    tts=new Worker(new URL('./workshop-speech.worker.js',import.meta.url),{type:'module'})
    tts.onmessage=({data})=>{
      const job=jobs.get(data.id)
      if (!job)return
      jobs.delete(data.id);clearTimeout(job.timeout)
      if(data.error)job.reject(new Error('语音模型暂时无法生成。'+data.error))
      else job.resolve(data.audio)
    }
    tts.onerror=()=>{
      for(const item of jobs.values()){clearTimeout(item.timeout);item.reject(new Error('语音模型暂时无法加载。'))}
      jobs.clear()
      tts.terminate();tts=null
    }
  }
  return new Promise((resolve,reject)=>{
    const id=++speechId
    jobs.set(id,{resolve,reject,timeout:setTimeout(()=>{jobs.delete(id);reject(new Error('语音模型加载超时。'))},240000)})
    tts.postMessage({id,text,lang,speed})
  })
}

async function speech(text,lang,speed) {
  if(['127.0.0.1','localhost'].includes(location.hostname)){
    const response=await fetch('./workshop-voice',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({text,lang,speed})})
    if(response.ok){
      const samples=new Int16Array((await response.arrayBuffer()).slice(44))
      return Float32Array.from(samples,s=>s/32768)
    }
  }
  return browserVoice(text,lang,speed)
}

function wave(parts) {
  const rate=24000, length=parts.reduce((sum,part)=>sum+(typeof part==='number'?Math.round(rate*part):part.length),0)
  const bytes=new Uint8Array(44+length*2)
  const data=new DataView(bytes.buffer)
  const tag=(index,text)=>bytes.set(new TextEncoder().encode(text),index)
  tag(0,'RIFF'); data.setUint32(4,bytes.length-8,true);tag(8,'WAVE');tag(12,'fmt ')
  data.setUint32(16,16,true);data.setUint16(20,1,true);data.setUint16(22,1,true)
  data.setUint32(24,rate,true);data.setUint32(28,rate*2,true);data.setUint16(32,2,true);data.setUint16(34,16,true)
  tag(36,'data');data.setUint32(40,length*2,true)
  let offset=44
  for(const part of parts){
    if(typeof part==='number'){offset+=Math.round(rate*part)*2;continue}
    for(const sample of part){data.setInt16(offset,Math.round(Math.max(-1,Math.min(.999969,sample))*32768),true);offset+=2}
  }
  return new Blob([bytes],{type:'audio/wav'})
}

$('export-dictation').onclick=()=>working($('export-dictation'),'正在准备英式语音和中文语音…',async()=>{
  if(rows.some(row=>!row.meaning))throw new Error('请先填好每个词的中文义项。')
  const speed=Number($('word-speed').value), gap=Number($('word-gap').value)
  const parts=[]
  for(const [index,row] of rows.entries()){
    status('听写音频 '+(index+1)+' / '+rows.length+' · '+row.word)
    const en=await speech(row.word,'en',speed)
    const zh=await speech(row.meaning,'zh',1)
    parts.push(en,gap,en,gap,en,gap,zh,gap+1)
  }
  const title=dailyPacket?$('sheet-title').value.trim()+' · 听写':'词汇听写'
  await download(wave(parts),title+'.wav','wav','听写音频','words')
  status('听写音频已生成，每个英文词三遍，中文一遍。')
})

function passageParts(text) {
  const chunks=[]
  for(const paragraph of text.split(/\n\s*\n/)){
    let current=''
    const sentences=paragraph.replace(/\n/g,' ').match(/[^.!?]+[.!?]?/g)||[]
    for(const block of sentences){
      const phrases=block.match(/.{1,310}(?:\s+|$)|.{1,310}/gu)||[]
      for(const sentence of phrases){
      if(current&&current.length+sentence.length>320){chunks.push({text:current.trim(),pause:.22});current=''}
      current+=sentence
      }
    }
    if(current.trim())chunks.push({text:current.trim(),pause:.6})
  }
  return chunks
}

$('export-reader').onclick=()=>working($('export-reader'),'正在准备英式朗读…',async()=>{
  const text=$('reader-text').value.trim()
  if(!/[a-z]{2}/i.test(text))throw new Error('请先填写要朗读的英文。')
  const sections=passageParts(text)
  const rate=Number($('reader-speed').value)
  const parts=[]
  for(const [index,part] of sections.entries()){
    status('正在朗读 '+(index+1)+' / '+sections.length)
    parts.push(await speech(part.text,'en',rate),part.pause)
  }
  await download(wave(parts),'英式短文朗读.wav','wav','英式朗读','reader')
  status('英式朗读音频已生成。')
})

function displayGallery() {
  const month=$('gallery-month').value
  const rows=gallery.filter(row=>!month||row.date?.startsWith(month))
  let previous=''
  $('gallery-list').innerHTML=rows.map(row=>{
    const group=row.date.slice(0,7)
    const label=group!==previous?'<h3 class="month-group">'+esc(group.slice(0,4))+' 年 '+esc(group.slice(5))+' 月</h3>':''
    previous=group
    const links=row.files.filter(file=>workLink(file.path)).map(file=>'<a href="'+esc(workLink(file.path))+'" target="_blank" rel="noopener noreferrer">'+esc(file.label)+'</a>').join(' · ')
    return label+'<article class="gallery-row"><div><strong>'+esc(row.title)+'</strong> <small class="hint">'+esc(row.date)+'</small></div><div>'+links+'</div></article>'
  }).join('')||'<p class="help">这个月份还没有公开作品。</p>'
}
async function refreshGallery(){
  gallery=(await works()).filter(row=>row&&typeof row.title==='string'&&/^\d{4}-\d\d-\d\d$/.test(row.date)&&Array.isArray(row.files)).sort((a,b)=>b.date.localeCompare(a.date))
  const select=$('gallery-month'), previous=select.value
  select.innerHTML='<option value="">全部月份</option>'+[...new Set(gallery.map(row=>row.date.slice(0,7)))].map(month=>'<option>'+esc(month)+'</option>').join('')
  if([...select.options].some(option=>option.value===previous))select.value=previous
  displayGallery()
}
$('gallery-month').onchange=displayGallery
$('publish-login').onsubmit=async event=>{
  event.preventDefault()
  const input=event.currentTarget.elements.token, token=input.value.trim()
  input.value=''
  try{await verifyPublisher(token);$('publish-region').hidden=false;status('已验证站主账号。')}
  catch(error){status(error.message)}
}
$('publish-current').onclick=()=>working($('publish-current'),'正在发布到 GitHub…',async()=>{
  const title=$('publish-title').value.trim()
  if(!title)throw new Error('请输入公开作品标题。')
  await publishWork(title,pendingExports.slice())
  status('发布成功。访客现在可以在公开作品里查看。')
  await refreshGallery()
})
async function loadDaily(){
 const action=new URL(location.href).searchParams.get('daily')
 if(!['preview','pdf','wav'].includes(action))return
 let packet
 try{packet=JSON.parse(sessionStorage.getItem('echo-field.daily-export.v1')||'null')}catch{}
 if(!packet||!Array.isArray(packet.entries)||!packet.entries.length)return
 $('sheet-title').value=packet.title
 $('source-words').value=packet.entries.map(([en,zh])=>en+' | '+zh).join('\n')
 $('daily-return').hidden=false
 await working($('make-words'),'正在匹配当天的音标与例句…',async()=>{
  rows=await prepareVocabulary(packet.entries.map(([word,meaning])=>({word,meaning})))
  dailyPacket=true
  previewWords()
  if(action==='pdf')await $('export-pdf').onclick()
  if(action==='wav')await $('export-dictation').onclick()
 })
}
loadDaily().catch(error=>status(error.message||'每日词表无法载入。'))
