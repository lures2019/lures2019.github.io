import {escape as esc, localDay, dayOffset} from './core.js?v=1.5.0'
import {SCENES, ENEMIES, BOSSES, ITEMS, AVATARS, SKINS, PEOPLE, MOUNTS} from './review-world.js?v=2.0.0'
import {profileKey, readProfile, saveProfile, allCards, accepts, questions, weeklyCards, weekStart, weekIndex, orderCards, gradeWord, growth} from './review-engine.js?v=2.0.0'

const $=id=>document.getElementById(id)
const out=$('stage'), id=profileKey()
let profile=readProfile(id), pane='', game=null, stage=0, shop='items', mountFamily=0, sequence=0, audioContext
let network, team, rank, networkError=''
const artStyles=new Map()
function artStyle(name){
  if(artStyles.has(name))return
  const sheet=document.createElement('link')
  sheet.rel='stylesheet';sheet.href='review-'+name+'.css?v=2.0.0'
  sheet.onerror=()=>{sheet.remove();artStyles.delete(name)}
  artStyles.set(name,sheet);document.head.append(sheet)
}
const q=()=>profile.reviewQuest
const cards=()=>allCards(profile)
const save=fn=>{profile=saveProfile(id,state=>{fn(state.reviewQuest,state);state.reviewQuest.last=localDay()});return q()}
const notice=text=>{$('notices').textContent=text}
const titles={normal:'普通闯关',endless:'无尽远征',boss:'每周首领',dictation:'在线听写'}
const button=(text,action,value='',style='')=>'<button type="button" class="'+style+'" data-action="'+action+'" data-value="'+esc(value)+'">'+text+'</button>'
const panel=(head,inside,style='')=>'<article class="panel '+style+'"><h2>'+head+'</h2>'+inside+'</article>'
const header=(title,lead)=>'<h1>'+title+'</h1><p class="lede">'+lead+'</p>'
const week=()=>weekStart()
const weakCards=()=>cards().filter(card=>q().weak[card.id]?.pending)
const dueCards=()=>cards().filter(card=>!card.due || card.due<=localDay())
const find=(list,key)=>list.find(row=>row.id===key)
const allowedAvatar=a=>a.cost===0||q().characters.includes(a.id)
const avatar=()=>find(AVATARS,q().avatar)||AVATARS[0]
const skin=()=>find(SKINS,q().skin)||SKINS[0]
const petNames=['幼年','探索者','航海伙伴','星岛守护者','极光长伴']
const dayLines=['先挑一个昨天不太熟的词，试着用它造一句话。','听见熟悉的词时，先停一下，把那句完整说出来。','今天带我走一小段航路吧。','翻开一个旧词，看看它在原句里做了什么。','挑一个觉得难的词，先听一次，再写一次。','把今天想记住的单词说给我听。','试试先看中文，再闭着眼想英文。','给喜欢的句子留个记号，下次精听时从那里开始。','如果时间紧，复习手边最容易忘的三个词。','读得慢一点，注意单词之间连起来是什么声音。','回想一下今天出现过哪个新词。','把同一个词放进两种不同的生活场景。','听完一段，试着用中文说说刚才发生了什么。','用昨天的一个词描述今天早上的事。','做一道再去休息，记住刚才那个答案就够了。','在词条里留一条例句，下次遇到会更快想起来。','先猜意思，再打开答案核对。','挑一段最喜欢的音频，重听其中一句。','跟我复习几个易混词，看看这次能分清几个。','先从一个你想实际开口用的词开始。','把不太熟的词放进自然的短句。']
const weather=['今天的小任务','上船前试试看','写给现在的你','今天的练习建议','口袋便签','我想到一个办法','今天的航行提示','海风带来一句话','今天一起试试','开个小头','今日回声','给你留一张便签','今天组一个短句','给自己一点时间','走到下一站之前','今天记下一句','我们从手边开始','就做一件小事','留在值班台上的话','翻开今日任务卡','我陪你练一会儿']
const voice=text=>{
  if(window.EchoAndroid?.say){window.EchoAndroid.say(text);return true}
  if(!window.speechSynthesis)return false
  const line=new SpeechSynthesisUtterance(text)
  line.lang='en-GB';line.rate=.88
  const accents=speechSynthesis.getVoices()
  line.voice=accents.find(item=>item.lang==='en-GB')||null
  speechSynthesis.cancel();speechSynthesis.speak(line)
  return true
}
function sound(type) {
  if(!q().sound)return
  try{
    const Context=window.AudioContext||window.webkitAudioContext
    if(!Context)return
    audioContext ||= new Context()
    audioContext.resume().catch(()=>{})
    const notes={hit:[290,420,570],big:[250,460,680,920],miss:[230,157],heal:[490,650,820],coin:[660,910],win:[350,470,590,790,1040]}[type]||[540]
    const at=audioContext.currentTime
    notes.forEach((hz,i)=>{
      const wave=audioContext.createOscillator(), amp=audioContext.createGain(), start=at+i*.065
      wave.type=['miss','big'].includes(type)?'triangle':'sine'
      wave.frequency.setValueAtTime(hz,start);wave.frequency.exponentialRampToValueAtTime(hz*.86,start+.13)
      amp.gain.setValueAtTime(.0001,start);amp.gain.exponentialRampToValueAtTime(.15,start+.02)
      amp.gain.exponentialRampToValueAtTime(.0001,start+.21)
      wave.connect(amp).connect(audioContext.destination);wave.start(start);wave.stop(start+.24)
    })
  }catch{}
}
function portrait(a=avatar(), tint=0) {
  return '<span class="portrait" style="--portrait:'+((a.hue+tint)%360)+'" data-gender="'+a.gender+'" aria-label="'+a.name+'"><span class="face"></span></span>'
}
const power=()=>{const g=growth(profile);return 70+g.words*18+Math.floor(g.minutes/3)+q().best*30+q().wins*6}
function daily(){
  const date=Math.floor(Date.parse(localDay()+'T00:00:00Z')/86400000)
  return weather[Math.floor(date/dayLines.length)%weather.length]+'。'+dayLines[date%dayLines.length]
}
function drawCurve(){
  const plot=out.querySelector('#forgetting-curve')
  if(!plot)return
  const width=plot.getBoundingClientRect().width, height=118, ratio=Math.min(devicePixelRatio||1,2)
  if(!width)return
  plot.width=width*ratio;plot.height=height*ratio
  const ctx=plot.getContext('2d')
  if(!ctx)return
  ctx.scale(ratio,ratio)
  const marks=[100,68,52,42,34,28,23], x=i=>14+i*(width-28)/(marks.length-1), y=value=>height-9-value*(height-20)/100
  ctx.strokeStyle='#43576a';ctx.lineWidth=1
  for(const tick of [0,25,50,75,100]){ctx.beginPath();ctx.moveTo(14,y(tick));ctx.lineTo(width-14,y(tick));ctx.stroke()}
  ctx.strokeStyle='#9be3d6';ctx.lineWidth=3;ctx.beginPath();ctx.moveTo(x(0),y(marks[0]))
  for(let i=1;i<marks.length;i++){
    const middle=(x(i-1)+x(i))/2
    ctx.bezierCurveTo(middle,y(marks[i-1]),middle,y(marks[i]),x(i),y(marks[i]))
  }
  ctx.stroke();ctx.fillStyle='#ffcd7c'
  marks.forEach((value,i)=>{ctx.beginPath();ctx.arc(x(i),y(value),3.5,0,Math.PI*2);ctx.fill()})
}
function hero(){
  artStyle('pet')
  const g=growth(profile), weekWords=weeklyCards(cards()).length
  return '<section class="panel hero"><div class="stack"><span class="pill">复盘、听写与双向记忆</span><h1>回声群岛</h1><p>'+esc(daily())+'</p><p class="quiet-text">小汐 · '+petNames[g.level-1]+'　累计收听 '+g.minutes+' 分钟 · 双向掌握 '+g.words+' 词'+(g.next?'　下阶段 '+g.next[0]+' 分钟 / '+g.next[1]+' 词':'')+'</p><p class="quiet-text">本周新增 '+weekWords+' 词 · 星币 '+q().coins+'　'+(q().mount?'当前坐骑 '+esc(find(MOUNTS,q().mount)?.name||''):'')+'</p><div class="actions">'+(q().avatar?button('进入普通关','start','normal','primary'):'<a href="#archive">创建角色</a>')+button(q().sound?'静音':'打开音效','sound')+'<button data-action="effects">'+(q().compact?'开启动效':'低耗模式')+'</button></div></div><button class="pet" data-action="pet" data-level="'+g.level+'" style="--pet-hue:'+skin().hue+'deg" aria-label="和小汐互动"><div class="pet-picture" aria-hidden="true"></div><span>摸摸小汐</span></button></section>'
}
function study(){
  const due=dueCards(), all=cards(), upcoming=Array.from({length:7},(_,i)=>all.filter(card=>i===0?!card.due||card.due<=localDay():card.due===dayOffset(i)).length)
  const maximum=Math.max(1,...upcoming)
  const bars=(numbers,max,days)=>'<div class="chart" aria-hidden="true">'+numbers.map((number,i)=>'<div style="--bar:'+number/max*100+'%"><span>'+days[i]+'</span></div>').join('')+'</div>'
  const schedule=panel('未来 7 天复习量',bars(upcoming,maximum,['今天','明天','+2 天','+3 天','+4 天','+5 天','+6 天'])+'<p class="quiet-text">'+upcoming.map((number,i)=>dayOffset(i).slice(5)+' '+number+'词').join(' · ')+'</p>')
  const curve=panel('艾宾浩斯遗忘曲线','<canvas id="forgetting-curve" role="img" aria-label="从刚学到一周后，随时间下降的记忆强度示意曲线" style="width:100%;height:118px"></canvas><small style="display:flex;justify-content:space-between">'+['刚学','20 分','1 小时','9 小时','1 天','2 天','7 天'].map(x=>'<span>'+x+'</span>').join('')+'</small><p class="quiet-text">曲线示意记忆随时间下降。每次答对逐步拉长间隔，从 1 天排到 60 天。答错的词会提前回到复习队列。</p>')
  return header('复习与听写','先听，再写。中途可以重听，答完再看词义。')+'<div class="stack"><div class="grid">'+
    panel('在线听写','<p class="quiet-text">当前生词本 '+all.length+' 词，'+due.length+' 词到期，'+weakCards().length+' 个错词待重练。</p><div class="actions">'+button('听写到期词','start','dictation','primary')+button('听写错词','start','weak')+button('听写所有词','start','all')+'</div>'+(all.length?'':'<a href="./#books">去生词本添加词条</a>')+'<small>听写使用设备里的英语语音。题目和结果保存在当前档案。</small>')+schedule+'</div><div class="grid">'+curve+panel('最近需要再练的词',weakCards().slice(0,16).map(card=>'<p><strong>'+esc(card.en)+'</strong> · '+esc(card.zh)+' <small>错 '+q().weak[card.id].count+' 次</small></p>').join('')||'<p class="quiet-text">答错的词会出现在这里。</p>')+'</div></div>'
}
function lobby(){
  artStyle('npc')
  const modes=[['normal','普通闯关','每一关检查一组词的两个方向。'],['endless','无尽远征','每波换场景和怪物。连续打过的波数计入战绩。'],['boss','每周首领','本周新增词全部双向复盘，断点续打。']]
  return hero()+'<div class="stack">'+(q().checkpoint?'<div>'+button('继续上次战斗','resume','','primary')+'</div>':'')+'<div class="cards">'+modes.map(([key,title,line])=>'<article><h2>'+title+'</h2><p class="quiet-text">'+line+'</p>'+button('开始'+title,'start',key)+'</article>').join('')+'</div>'+
    panel('探索地图','<div class="map">'+SCENES.map((scene,i)=>'<button data-action="scene" data-value="'+i+'" aria-pressed="'+(i===stage)+'"><strong>'+scene.name+'</strong><small>'+(i<q().unlocked?scene.detail:'待解锁 · '+scene.detail)+'</small></button>').join('')+'</div>')+
    panel('港口营地','<div class="cards npc-cards">'+PEOPLE.map((npc,i)=>'<article><div class="npc-portrait" style="--npc-position:'+(i*50)+'% 50%" aria-hidden="true"></div><h3>'+npc.name+'</h3><small>'+npc.role+'</small>'+button('交谈','talk',npc.id)+'</article>').join('')+'</div><p class="npc-talk" id="npc-line" role="status"></p>')+'</div>'
}
const box=(name,note,coin,value,icon,owned,chosen=false)=>'<article>'+icon+'<h3>'+name+'</h3><small>'+esc(note)+'</small>'+button(chosen?'已装备':owned?'装备':coin+' 星币','buy',value,chosen?'quiet':'')+'</article>'
function market(){
  const tabs=[['items','道具'],['avatars','角色'],['skins','皮肤'],['mounts','坐骑']]
  const data={
    items:()=>ITEMS.map(item=>'<article><b>'+item.icon+'</b><h3>'+item.name+'</h3><small>'+item.kind+' · '+item.detail+'　持有 '+(q().inventory[item.id]||0)+'</small>'+button(item.cost+' 星币','buy','items:'+item.id)+'</article>').join(''),
    avatars:()=>AVATARS.map(a=>box(a.name,a.gender,a.cost,'avatars:'+a.id,portrait(a),allowedAvatar(a),q().avatar===a.id)).join(''),
    skins:()=>SKINS.map(s=>box(s.name,'小汐外观',s.cost,'skins:'+s.id,portrait(avatar(),s.hue),!s.cost||q().skins.includes(s.id),q().skin===s.id)).join(''),
    mounts:()=>MOUNTS.filter(m=>m.family===mountFamily).map(m=>box(m.name,m.detail,m.cost,'mounts:'+m.id,'<b style="color:hsl('+m.hue+',70%,70%)">'+m.icon+'</b>',q().mounts?.includes(m.id),q().mount===m.id)).join('')
  }
  return header('星币商城','通过词汇练习获得星币，用来扩展角色、伙伴外观、坐骑和航路。')+panel('余额 '+q().coins+' 星币','<div class="actions">'+tabs.map(([key,label])=>button(label,'shop',key,shop===key?'primary':'')).join('')+'</div>'+
    (shop==='mounts'?'<label>坐骑家族<select id="mount-family">'+MOUNTS.filter(m=>m.id.endsWith('0')).map((m,i)=>'<option value="'+i+'" '+(i===mountFamily?'selected':'')+'>'+m.name.slice(2)+'</option>').join('')+'</select></label>':'')+'<div class="cards">'+data[shop]()+'</div>')
}
function archive(){
  const a=avatar(), g=growth(profile)
  return header('航行档案','角色、进度和道具会随当前学习档案自动保存。')+
    '<section class="panel archive">'+
    (q().avatar?'<div class="actions">'+portrait(a,skin().hue)+'<div><h2>'+esc(q().name||a.name)+'</h2><small>'+a.name+' · '+a.gender+' · '+(network?.publicId||'正在读取角色 ID')+'</small></div></div>':'<h2>选择初始角色</h2>')+
    '<form id="avatar-form" class="stack"><div class="actions">'+AVATARS.filter(allowedAvatar).map(x=>'<label style="display:flex;align-items:center"><input type="radio" name="avatar" value="'+x.id+'" '+(x.id===a.id?'checked':'')+'>'+portrait(x)+' '+x.name+' · '+x.gender+'</label>').join('')+'</div>'+
    '<label>角色名<input name="name" maxlength="20" value="'+esc(q().name)+'" placeholder="留空使用角色原名"></label><div><button class="primary">'+(q().avatar?'保存角色':'创建角色')+'</button></div></form>'+
    '<div class="cards">'+[['战力',power()],['双向掌握',g.words],['无尽最佳',q().best+' 波'],['普通通关',q().wins],['恢复点',q().last||'尚未存档']].map(([label,value])=>'<article><small>'+label+'</small><b>'+esc(value)+'</b></article>').join('')+'</div>'+
    '<div class="actions">'+button('导出角色存档','backup')+'<label class="pill">导入角色存档<input id="restore" type="file" accept=".json,application/json" aria-label="导入角色存档"></label></div></section>'
}
const silhouettes=['polygon(0 75%,6% 18%,50% 59%,93% 0,100% 74%,56% 100%)','polygon(0 19%,27% 14%,43% 49%,73% 27%,100% 15%,85% 72%,57% 100%,32% 88%)','polygon(0 35%,24% 0,46% 48%,56% 48%,75% 0,100% 36%,84% 100%,16% 100%)','polygon(5% 0,39% 34%,70% 34%,95% 0,90% 100%,14% 100%)','polygon(0 45%,12% 0,30% 17%,36% 82%,62% 80%,73% 13%,93% 0,100% 82%,21% 100%)','polygon(0 76%,14% 14%,30% 10%,43% 70%,62% 28%,80% 0,100% 70%,77% 100%)','ellipse(48% 45% at 50% 60%)','polygon(0 100%,10% 3%,38% 26%,64% 10%,88% 0,100% 100%)','polygon(0 0,40% 41%,51% 12%,61% 51%,100% 0,87% 65%,55% 100%,17% 70%)','polygon(0 0,14% 0,19% 53%,40% 62%,66% 63%,80% 48%,88% 0,100% 0,94% 78%,53% 100%,6% 75%)']
function monster(e,boss=''){
  const p=e.mark, width=25+p*4, shape=silhouettes[e.family]
  return '<div class="enemy" aria-hidden="true" '+(boss?'data-boss="'+boss+'"':'')+' style="--hue:'+e.hue+';--angle:'+(p-4)*4+'deg;--body:'+width+'% '+(75-width)+'% '+(36+p*5)+'% 44%;--ears:'+shape+';--base:'+silhouettes[(e.family+p)%10]+'"><span></span><em></em><i></i><b></b></div>'
}
const viewedMonster=game=>game.boss||ENEMIES[(game.scene*5+game.wave*11+game.total)%ENEMIES.length]
function current(){
  const x=game?.pool[0]
  if(!x)return null
  const field=game.mode==='dictation'?'dictation':x.dir
  const scene=SCENES[game.scene]
  const useChoices=game.mode!=='dictation' && (scene.rule==='choices'&&game.total%3===2 || game.boss?.style==='frost'&&game.total%4===1)
  const useVoice=game.mode==='dictation'||x.dir==='en-zh'&&(scene.rule==='echo'||game.boss?.style==='clock')
  return {...x,field,useChoices,useVoice}
}
function options(x){
  const field=x.dir==='en-zh'?'zh':'en', target=x.card[field]
  const others=[...new Set(cards().map(card=>card[field]).filter(value=>value!==target))].slice(0,3)
  if(others.length<2)return ''
  others.splice(game.total%(others.length+1),0,target)
  return '<div class="choice-grid">'+others.map(value=>button(esc(value),'choice',value,'choice')).join('')+'</div>'
}
function gameView(){
  const scene=SCENES[game.scene], monsterData=viewedMonster(game), art=game.mode!=='dictation'
  const atlas=Math.floor(scene.id/4)
  if(art)artStyle('atlas-'+atlas)
  const pos=['0 0','100% 0','0 100%','100% 100%'][scene.id%4]
  const x=current()
  const title=game.over?'本轮结束':titles[game.mode]+(game.mode==='endless'?' · 第 '+game.wave+' 波':'')
  let sky=art?'<section class="panel arena" style="--hue:'+scene.hue+';--atlas:var(--review-atlas-'+atlas+');--position:'+pos+'"><div class="arena-title"><strong>'+scene.name+'</strong><span class="pill">'+monsterData.name+' · '+(game.boss?.title||monsterData.trait)+'</span></div>'+
    monster(monsterData,game.boss?.style)+'<div class="bars"><div><label for="player-life">生命 '+game.hp+(game.guard?' · 护盾 '+game.guard:'')+'</label><progress id="player-life" max="'+game.maxHp+'" value="'+game.hp+'"></progress></div><div><label for="monster-life">'+(game.boss?'首领':'本波')+'生命 '+game.pool.length+' / '+game.total+'</label><progress id="monster-life" class="enemy-health" max="'+Math.max(game.total,1)+'" value="'+game.pool.length+'"></progress></div></div></section>':''
  if(game.over){
    return header(title,esc(game.feedback||'练习结果已保存。'))+sky+panel('本轮记录','<p>答对 '+game.correct+' · 答错 '+game.errors+' · 剩余 '+game.pool.length+'</p><div class="actions">'+(game.mode==='endless'&&game.pass?button('进入下一波','next-wave','','primary'):'')+(game.mode==='dictation'&&game.errors?button('重练错词','start','weak','primary'):'')+button('返回','stop')+'</div>')
  }
  const showPrompt=x.useVoice?'听音后作答':x.dir==='en-zh'?x.card.en:x.card.zh
  const controls=x.useChoices?options(x):''
  let turn='<section class="panel turn"><div class="spread"><span class="pill">'+(x.dir==='dictation'?'听音写英文':x.dir==='en-zh'?'英文回忆中文':'中文回忆英文')+'</span><span>'+(game.total-game.pool.length+1)+' / '+game.total+'</span></div><div class="prompt">'+esc(showPrompt)+'</div>'+
    (x.useVoice?button('▶ 重听','listen','','quiet'):'')+
    (controls||'<form id="answer" class="answer"><input name="answer" aria-label="输入答案" required spellcheck="false" autocomplete="off" maxlength="220"><button class="primary">确认答案</button></form>')+
    '<p class="feedback '+(game.ok===false?'bad':'good')+'" id="feedback" role="status">'+esc(game.feedback||'')+'</p>'+
    '<div class="actions">'+button('看答案','reveal')+button(game.mode==='dictation'?'结束听写':'存档并返回','stop')+'</div></section>'
  const belt=art?'<div class="toolbelt" aria-label="战斗道具">'+ITEMS.filter(i=>i.id!=='compass').map(item=>button(item.icon+' '+item.name+' · '+(q().inventory[item.id]||0),'use',item.id)).join('')+'</div>':''
  return header(title,game.boss?game.boss.rule:'')+'<div class="stack">'+sky+turn+belt+'</div>'
}
function start(mode,wave=1,carry=0) {
  profile=readProfile(id)
  const exercise=['dictation','weak','all'].includes(mode)
  if(!exercise && !q().avatar){location.hash='archive';notice('请先选择初始角色。');return}
  const all=cards()
  const source={
    dictation:()=>dueCards(), weak:()=>weakCards(), all:()=>all,
    normal:()=>orderCards(all,q().weak).slice((stage*7)%Math.max(all.length,1),(stage*7)%Math.max(all.length,1)+8),
    endless:()=>orderCards(all,q().weak).sort((a,b)=>((a.en.charCodeAt(0)+wave*11)%51)-((b.en.charCodeAt(0)+wave*11)%51)).slice(0,Math.min(wave+6,14)),
    boss:()=>weeklyCards(all)
  }[mode]||(()=>[])
  const list=source()
  if(!list.length){notice(mode==='boss'?'本周还没有新增词条。新收藏的词会进入下一场首领战。':'当前范围没有可练习的词。请确认生词本里有英文和中文义项。');return}
  const set=exercise?'dictation':mode
  const boss=set==='boss'?BOSSES[weekIndex()%BOSSES.length]:null
  const queue=questions(list,set,wave)
  const known=q().weekly[week()]||[]
  const pool=boss?queue.filter(x=>!known.includes(x.key)):queue
  const mount=find(MOUNTS,q().mount), bonus=mount?.family%5
  const grown=growth(profile)
  const hp=(boss?Math.max(8,Math.ceil(queue.length/8)):6)+(bonus===1?1:0)+(grown.level>=3?1:0)
  game={mode:set,boss,pool,total:queue.length,wave,scene:boss?(weekIndex()+wave*4)%SCENES.length:set==='endless'?(stage+wave-1)%SCENES.length:stage,hp,maxHp:hp,guard:(bonus===0?1:0)+(grown.level>=2?1:0),armor:boss?.style==='tide'?2:0,critical:0,bonus:0,correct:0,errors:0,streak:0,ok:true,feedback:'',over:pool.length===0,pass:pool.length===0,encountered:new Set(),freeHint:bonus===2?1:0,mountBonus:bonus,carry}
  if(!pool.length)game.feedback='本周首领的双向复盘已经完成。'
  if(location.hash!==(exercise?'#study':'#quest')) location.hash=exercise?'study':'quest'
  render()
  checkpoint()
  if(current()?.useVoice && exercise) voice(current().card.en)
}
function playAnswer(value, reveal=false) {
  if(!game || game.over || !value?.trim())return
  const x=current(), ok=!reveal&&accepts(x.card,x.dir,value), was=game.encountered.has(x.key)
  let critical=false
  game.encountered.add(x.key)
  game.ok=ok
  save((state,data)=>{
    gradeWord(data,x,ok,was)
    if(ok && game.mode==='boss') state.weekly[week()]=[...new Set([...(state.weekly[week()]||[]),x.key])]
    if(ok && game.mode!=='dictation'){
      if(game.critical){state.coins+=3;game.critical-=1;critical=true}
      if(game.bonus){state.coins+=1;game.bonus-=1}
      if(game.mountBonus===3 && game.correct===0)state.coins+=1
    }
  })
  game.pool.shift()
  if(ok){
    game.correct++
    game.streak++
    game.feedback=(critical?'暴击！':'正确。')+' '+x.card.en+' · '+x.card.zh
    if(game.boss?.style==='tide')game.armor=game.correct%3===0?2:Math.max(0,game.armor-1)
    if(game.streak%4===0 && growth(profile).level>=4){game.guard++;game.feedback+=' 小汐补上了护盾。'}
    if(game.boss?.style==='aurora'&&game.correct%4===0)game.scene=(game.scene+1)%SCENES.length
  }else{
    game.errors++
    game.streak=0
    game.feedback='记入错词。参考答案 '+(x.dir==='en-zh'?x.card.zh:x.card.en)
    if(game.mode!=='dictation'){
      game.pool.push(x)
      if(game.guard){game.guard--;game.feedback+=' 护盾挡住反击。'}
      else game.hp=Math.max(0,game.hp-((game.boss?.style==='ember'||game.armor>0||viewedMonster(game).trait==='反击')?2:1))
    }
  }
  if(!game.hp || !game.pool.length){
    game.over=true;game.pass=!game.pool.length
    if(game.pass && game.mode!=='dictation'){
      save(state=>{
        state.coins+=game.mode==='boss'?12:5
        if(game.mode==='normal'){state.wins++;state.unlocked=Math.max(state.unlocked,Math.min(game.scene+(game.mountBonus===4?3:2),SCENES.length))}
        if(game.mode==='endless') state.best=Math.max(state.best,game.wave)
      })
      game.feedback+=' '+(game.boss?'本周首领已击败。':'本波完成。')
    }else if(!game.pass)game.feedback+=' 生命耗尽，可从错词再练。'
  }
  sound(game.over&&game.pass?'win':ok?(critical?'big':'hit'):'miss')
  checkpoint()
  render()
  if(!game.over){out.querySelector('.enemy')?.classList.add(critical?'critical':ok?'hit':'');out.querySelector('#answer input')?.focus({preventScroll:true})}
}
function checkpoint(){
  if(!game||game.mode==='dictation')return
  save(state=>{
    state.checkpoint=game.over?null:{...game,boss:undefined,week:week(),encountered:[...game.encountered],
      pool:game.pool.map(({card,dir})=>({id:card.id,dir}))}
  })
}
function resumeBattle(){
  const stored=q().checkpoint
  if(!stored||!['normal','endless','boss'].includes(stored.mode)||!Number.isInteger(stored.scene)||!SCENES[stored.scene]||
    stored.mode==='boss'&&stored.week!==week()||!Array.isArray(stored.pool)){
    save(state=>state.checkpoint=null);render();notice('这场战斗的存档已失效，可以开新一轮。');return
  }
  const byId=new Map(cards().map(card=>[card.id,card]))
  const pool=stored.pool.filter(row=>byId.has(row?.id)&&['en-zh','zh-en'].includes(row.dir)).map(row=>({card:byId.get(row.id),dir:row.dir,key:row.id+':'+row.dir}))
  if(!pool.length){save(state=>state.checkpoint=null);render();notice('存档中的词条已不在生词本。');return}
  const numbers={}
  for(const f of ['total','wave','hp','maxHp','guard','armor','critical','bonus','correct','errors','streak','freeHint','mountBonus'])numbers[f]=Number.isSafeInteger(stored[f])&&stored[f]>=0?Math.min(stored[f],100000):0
  numbers.total=Math.max(numbers.total,pool.length);numbers.wave=Math.max(numbers.wave,1);numbers.maxHp=Math.max(numbers.maxHp,1);numbers.hp=Math.min(numbers.maxHp,Math.max(numbers.hp,1))
  game={...numbers,mode:stored.mode,scene:stored.scene,pool,encountered:new Set(Array.isArray(stored.encountered)?stored.encountered:[]),
    boss:stored.mode==='boss'?BOSSES[weekIndex()%BOSSES.length]:null,feedback:'已从存档继续。',ok:true}
  render()
}

function useItem(key) {
  const item=find(ITEMS,key), x=current()
  if(!item||!game||game.over||!x)return
  if(['tonic','elixir'].includes(key)&&game.hp===game.maxHp){notice('生命是满的。');return}
  if(key==='blink'&&game.pool.length<2){notice('只剩最后一题。');return}
  const free=key==='hint'&&game.freeHint>0
  if(!free&&!(q().inventory[key]>0)){notice('这件道具已经用完，可以到商城补充。');return}
  if(free)game.freeHint--
  else save(state=>state.inventory[key]--)
  const actions={
    tonic:()=>{game.hp=Math.min(game.maxHp,game.hp+3);sound('heal')},
    elixir:()=>{game.hp=game.maxHp;sound('heal')},
    shield:()=>{game.guard+=2;sound('heal')},
    blade:()=>{game.critical++;sound('big')},
    rune:()=>{game.bonus+=2;game.armor=0;sound('big')},
    blink:()=>{game.pool.push(game.pool.shift());sound('hit')},
    hint:()=>{game.feedback='答案开头 '+(x.dir==='en-zh'?x.card.zh[0]:x.card.en.slice(0,2))+'…';sound('coin')}
  }
  game.feedback=item.name+'已生效。'
  game.ok=true
  actions[key]?.()
  checkpoint()
  render()
}
function buy(selection){
  const [group,key]=selection.split(':')
  const list={items:ITEMS,avatars:AVATARS,skins:SKINS,mounts:MOUNTS}[group]
  const item=list&&find(list,key)
  if(!item)return
  const owned=group==='avatars'?allowedAvatar(item):group==='skins'?item.cost===0||q().skins.includes(key):group==='mounts'?q().mounts?.includes(key):false
  if(!owned&&q().coins<item.cost){notice('还差 '+(item.cost-q().coins)+' 枚星币。');return}
  if(key==='compass'&&q().unlocked>=SCENES.length){notice('所有航路都已解锁。');return}
  save(state=>{
    if(!owned)state.coins-=item.cost
    if(key==='compass')state.unlocked++
    else if(group==='items')state.inventory[key]=(state.inventory[key]||0)+1
    else if(group==='avatars'){if(!owned)state.characters.push(key);state.avatar=key}
    else if(group==='skins'){if(!owned)state.skins.push(key);state.skin=key}
    else if(group==='mounts'){state.mounts ||= [];if(!owned)state.mounts.push(key);state.mount=key}
  })
  render();sound('coin');notice((owned?'已装备 ':'已购买 ')+item.name)
}
function talk(value){
  const npc=find(PEOPLE,value), output=$('npc-line')
  if(!npc||!output)return
  const day=localDay(), prior=q().dialogs[value]
  const first=prior?.day!==day
  const index=first?0:prior.line+1
  save(state=>{
    state.dialogs[value]={day,line:index}
    if(first)state.inventory[npc.gift]=(state.inventory[npc.gift]||0)+1
  })
  output.textContent=npc.name+'　'+npc.lines[index%npc.lines.length]+(first?' 今天送你 '+find(ITEMS,npc.gift).name+'。':'')
  if(first)sound('coin')
}
function backup(){
  const body=JSON.stringify({type:'echo-field-game',version:1,profile:{books:profile.books,reviewQuest:q()}},null,2)
  if(window.EchoAndroid?.saveBackup){window.EchoAndroid.saveBackup(body);return}
  const url=URL.createObjectURL(new Blob([body],{type:'application/json'}))
  Object.assign(document.createElement('a'),{href:url,download:'回声岛-角色存档-'+localDay()+'.json'}).click()
  setTimeout(()=>URL.revokeObjectURL(url),2000)
}
async function restore(file){
  if(!file)return
  if(file.size>3_000_000)throw new Error('请选用小于 3 MB 的回声岛角色存档。')
  const backup=JSON.parse(await file.text()), data=backup.profile, state=data?.reviewQuest
  if(backup.type!=='echo-field-game'||backup.version!==1||!find(AVATARS,state?.avatar)||!Number.isInteger(state.coins)||
    state.coins<0||state.coins>900000||!Array.isArray(data?.books)||data.books.length>250||
    !Array.isArray(state.characters)||!Array.isArray(state.skins)||!state.weak||!state.mastered||!state.inventory||!state.weekly||!state.dialogs||
    !Number.isInteger(state.unlocked)||state.unlocked<1||state.unlocked>SCENES.length)throw new Error('这个文件不是有效的角色存档。')
  if (!window.confirm('用此存档覆盖当前角色进度，并合并生词本？'))return
  profile=saveProfile(id,local=>{
    local.reviewQuest={...local.reviewQuest,...state}
    for(const book of data.books){
      if(typeof book?.id!=='string'||typeof book.name!=='string'||!Array.isArray(book.items))continue
      let destination=local.books.find(row=>row.id===book.id)
      if(!destination){destination={id:book.id,name:book.name,items:[]};local.books.push(destination)}
      for(const card of book.items){
        if(!card||!['id','en','zh','due'].every(field=>typeof card[field]==='string')||destination.items.some(row=>row.id===card.id))continue
        destination.items.push(card)
      }
    }
  })
  render();notice('角色存档已经恢复。')
}
function rankHtml(){
  return header('战绩排行','使用固定角色 ID 发布战绩，榜上显示头像、战力与无尽进度。')+
    panel('我的战力 '+power(),'<p>ID <strong>'+esc(network?.publicId||'正在读取')+'</strong></p>'+
      '<div class="actions">'+button('刷新排行榜','rank')+button('发布我的战绩','publish-rank','','primary')+'</div>'+
      (rank?.length?'<div class="table"><table class="rank"><thead><tr><th>名次</th><th>角色 / ID</th><th>战力</th><th>无尽</th><th>通关</th></tr></thead><tbody>'+rank.map((row,i)=>'<tr><td>'+ (i+1)+'</td><td>'+portrait(find(AVATARS,row.avatar)||AVATARS[0],find(SKINS,row.skin)?.hue||0)+' '+esc(row.id)+'</td><td>'+row.power+'</td><td>'+row.best+' 波</td><td>'+row.wins+'</td></tr>').join('')+'</tbody></table></div>':
      '<p class="quiet-text">'+esc(networkError||(rank?'还没有公开战绩。':'正在读取公开战绩。'))+'</p>'))
}
function render(){
  const next=(location.hash.slice(1)||'study')
  pane=['study','quest','shop','archive','team','rank'].includes(next)?next:'study'
  if(game && ![game.mode==='dictation'?'study':'quest'].includes(pane))game=null
  document.documentElement.classList.toggle('compact',Boolean(q().compact))
  document.querySelectorAll('[data-pane]').forEach(a=>a.setAttribute('aria-current',a.dataset.pane===pane?'page':'false'))
  const views={study,quest:lobby,shop:market,archive,rank:rankHtml,team:()=>team?.html()||header('邀请组队','正在准备邀请和语音服务。')}
  out.innerHTML=game?gameView():views[pane]()
  drawCurve()
}
async function getNetwork() {
  if(network)return network
  const {createNetwork}=await import('./review-network.js?v=2.0.0')
  network=await createNetwork(({online})=>{$('online').textContent=Number.isFinite(online)?online+' 人在线':'在线人数暂不可用'})
  return network
}
async function getTeam(){
  if(!team){
    const api=await getNetwork(), {createTeam}=await import('./review-team.js?v=2.0.0')
    team=createTeam(api,{cards,notice,voice,artStyle,render:()=>{if(pane==='team')render()}})
  }
  team.resume()
}
async function rankings(publish=false){
  try{
    const api=await getNetwork()
    if(publish){
      if(!q().avatar)throw new Error('请先创建角色。')
      const stats=growth(profile)
      await api.request('arena','PUT',{avatar:avatar().id,skin:skin().id,mastered:stats.words,minutes:stats.minutes,best:q().best,wins:q().wins})
      notice('战绩已发布。')
    }
    rank=(await api.request('arena')).ranks
    networkError=''
  }catch(error){networkError=error.message;notice(error.message)}
  if(pane==='rank')render()
}
function changed(){
  profile=readProfile(id);notice('');render()
  if(pane==='rank')rankings()
  if(pane==='team')getTeam().then(()=>{if(pane==='team')render()}).catch(error=>notice(error.message))
  else team?.pause()
  if(pane==='archive')getNetwork().then(()=>{if(pane==='archive')render()}).catch(()=>{})
}
window.addEventListener('hashchange',changed)
window.addEventListener('resize',drawCurve,{passive:true})
window.addEventListener('storage',event=>{if(event.key===id&&!game){profile=readProfile(id);render()}})
out.addEventListener('click',event=>{
  const control=event.target.closest('[data-action]')
  if(!control)return
  const {action,value}=control.dataset
  const actions={
    start:()=>start(value),stop:()=>{checkpoint();game=null;render()},resume:resumeBattle,listen:()=>{const x=current();if(x&&!voice(x.card.en))notice('系统英语语音不可用。')},
    reveal:()=>playAnswer('查看答案',true),
    choice:()=>playAnswer(value),'next-wave':()=>start('endless',game.wave+1),use:()=>useItem(value),
    pet:()=>{control.classList.remove('cheer');requestAnimationFrame(()=>control.classList.add('cheer'));notice(['小汐朝你摇摇尾巴。','小汐蹭了蹭你的手。','小汐把海玻璃放到了口袋里。'][sequence++%3])},
    scene:()=>{const picked=Number(value);if(picked>=q().unlocked){notice('打通上一站或在商城购买航路罗盘。');return}stage=picked;render();notice('已选择 '+SCENES[stage].name)},
    talk:()=>talk(value),shop:()=>{shop=value;render()},buy:()=>buy(value),backup,
    sound:()=>{save(state=>state.sound=!state.sound);render()},effects:()=>{save(state=>state.compact=!state.compact);render()},
    rank:()=>rankings(),'publish-rank':()=>rankings(true)
  }
  if(action?.startsWith('team-'))team?.act(action.slice(5),value)
  else actions[action]?.()
})
out.addEventListener('submit',event=>{
  event.preventDefault()
  const form=event.target, data=new FormData(form)
  if(form.id==='answer')playAnswer(data.get('answer'))
  if(form.id==='avatar-form'){
    const selected=find(AVATARS,data.get('avatar'))
    if(!selected||!allowedAvatar(selected))return
    save(state=>{state.avatar=selected.id;state.name=data.get('name').trim().slice(0,20)||selected.name})
    render();notice('角色档案已保存。')
  }
  if(form.id.startsWith('team-'))team?.submit(form.id.slice(5),data)
})
out.addEventListener('change',event=>{
  if(event.target.id==='mount-family'){mountFamily=Number(event.target.value);render()}
  if(event.target.id==='restore')restore(event.target.files[0]).catch(error=>notice(error.message))
})
changed()
getNetwork().catch(()=>{$('online').textContent='在线人数暂不可用'})


