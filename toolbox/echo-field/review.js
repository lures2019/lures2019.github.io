import {escape as esc, localDay, dayOffset} from './core.js?v=1.5.0'
import {SCENES, ENEMIES, BOSSES, ITEMS, AVATARS, SKINS, PEOPLE, MOUNTS} from './review-world.js?v=2.3.0'
import {profileKey, readProfile, saveProfile, allCards, accepts, questions, weeklyCards, weekStart, weekIndex, orderCards, gradeWord, growth} from './review-engine.js?v=2.1.0'
import {worldFrame, previewFrame, director, petActions} from './review-experience.js?v=2.3.1'
import {recallChoices} from './review-choices.js?v=2.3.0'
import {dailyRange,dailyPracticeSize,trackPractice} from './review-plan.js?v=2.3.0'
import {detailsFor} from './review-word-fact.js?v=2.3.0'

const $=id=>document.getElementById(id)
const out=$('stage'), id=profileKey()
let profile=readProfile(id), pane='', game=null, stage=0, shop='items', mountFamily=0, audioContext
let network, networkPending, team, rank, networkError=''
const stageDirector=director()
let shelf, planner, focusShop='', rankFocus='', draftAvatar='', portraitClose=false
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
const dictationStyles={audio:'只听发音',meaning:'释义＋发音',mixed:'两种交替'}
const button=(text,action,value='',style='')=>'<button type="button" class="'+style+'" data-action="'+action+'" data-value="'+esc(value)+'">'+text+'</button>'
const panel=(head,inside,style='')=>'<article class="panel '+style+'"><h2>'+head+'</h2>'+inside+'</article>'
const header=(title,lead)=>'<h1>'+title+'</h1><p class="lede">'+lead+'</p>'
const week=()=>weekStart()
const practiceCards=()=>q().bookScope?cards().filter(card=>card.bookId===q().bookScope):cards()
const weakCards=()=>practiceCards().filter(card=>q().weak[card.id]?.pending)
const dueCards=()=>practiceCards().filter(card=>!card.due || card.due<=localDay() || q().weak[card.id]?.pending)
const todayDue=()=>orderCards(cards().filter(card=>q().weak[card.id]?.pending||card.added!==localDay()&&(!card.due||card.due<=localDay())),q().weak)
const focusAnswer=()=>{if(matchMedia('(any-pointer: fine)').matches)out.querySelector('#answer input')?.focus({preventScroll:true})}
const quietToggle=()=>'<label class="quietToggle"><input type="checkbox" data-practice-quiet '+(q().practiceQuiet?'checked':'')+'>专注复习（只手动播音）</label>'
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
  const accents=speechSynthesis.getVoices().filter(item=>item.lang.replace('_','-').toLowerCase()==='en-gb')
  line.voice=accents.find(item=>/natural|neural|google/i.test(item.name))||accents[0]||null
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
function study(){
  const due=dueCards(), all=practiceCards(), upcoming=[due.length,...Array.from({length:6},(_,i)=>all.filter(card=>!q().weak[card.id]?.pending&&card.due===dayOffset(i+1)).length)]
  const maximum=Math.max(1,...upcoming)
  const sum=upcoming.reduce((total,n)=>total+n,0)
  const schedule='<article class="panel weekSchedule"><div class="weekScheduleHead"><h2>未来 7 天复习量</h2><span class="weekTotal">共 <b>'+sum+'</b> 词</span></div><div class="weekScroll" tabindex="0" aria-label="未来七天复习日期，窄屏可横向浏览"><ol class="weekRail">'+upcoming.map((number,i)=>{
   const date=dayOffset(i);return '<li class="weekDay '+(!i?'today':'')+'"><small>'+(!i?'今天':i===1?'明天':new Date(date+'T12:00:00').toLocaleDateString('zh-CN',{weekday:'short'}))+'</small><div class="weekTrack" aria-hidden="true"><div style="--fill:'+Math.max(0,number/maximum*100)+'%"></div></div><div class="weekNumbers"><time datetime="'+date+'">'+date.slice(5)+'</time><strong>'+number+'<span>词</span></strong></div></li>'
  }).join('')+'</ol></div></article>'
  const curve=panel('艾宾浩斯遗忘曲线','<canvas id="forgetting-curve" role="img" aria-label="从刚学到一周后，随时间下降的记忆强度示意曲线" style="width:100%;height:118px"></canvas><small style="display:flex;justify-content:space-between">'+['刚学','20 分','1 小时','9 小时','1 天','2 天','7 天'].map(x=>'<span>'+x+'</span>').join('')+'</small><p class="quiet-text">曲线示意记忆随时间下降。每次答对逐步拉长间隔，从 1 天排到 60 天。答错的词会提前回到复习队列。</p>')
  const practice=panel('在线听写',scopeControl()+'<p class="quiet-text">当前范围 '+all.length+' 词，'+due.length+' 词到期，'+weakCards().length+' 个错词待重练。</p><div class="actions">'+button('听写到期词','start','dictation','primary')+button('定向复盘错词','start','weak')+button('听写所有词','start','all')+'</div>'+(all.length?'':'<a href="#words">选择一个词本</a>')+quietToggle()+'<small>听写使用设备里的英语语音。题目和结果保存在当前档案。</small>')
  const recent=panel('最近需要再练的词',weakCards().sort((a,b)=>(q().weak[b.id].date||'').localeCompare(q().weak[a.id].date||'')).slice(0,16).map(card=>'<p><strong>'+esc(card.en)+'</strong> · '+esc(card.zh)+' <small>错 '+q().weak[card.id].count+' 次 · '+esc(q().weak[card.id].date||'')+'</small></p>').join('')||'<p class="quiet-text">答错的词会出现在这里。</p>')
  return header('复习与听写','先听发音，再输入英文。提交后查看音标、词性和释义。')+'<div class="stack">'+schedule+'<div class="studyOverview">'+practice+'<div class="stack">'+curve+recent+'</div></div></div>'
}
function scopeControl(){return '<div class="scopeBar"><label>练习词本<select id="scope-book"><option value="">全部生词本</option>'+profile.books.map(book=>'<option value="'+esc(book.id)+'" '+(q().bookScope===book.id?'selected':'')+'>'+esc(book.name)+'</option>').join('')+'</select></label>'+
  (pane==='study'?'<label>每轮词数<select id="study-length">'+[5,10,20].map(n=>'<option value="'+n+'" '+((q().studyCount||10)===n?'selected':'')+'>'+n+' 词</option>').join('')+'</select></label>'+dictationControl():'')+'</div>'}
function dictationControl(){return '<label>听写提示<select data-dictation-style>'+Object.entries(dictationStyles).map(([id,label])=>'<option value="'+id+'" '+((q().dictationStyle||'audio')===id?'selected':'')+'>'+label+'</option>').join('')+'</select></label>'}
function lobby(){
  const modes=[['normal','普通闯关','每一关检查一组词的两个方向。'],['endless','无尽远征','每波换场景和怪物。连续打过的波数计入战绩。'],['boss','每周首领','本周新增词全部双向复盘，断点续打。']]
  return '<div class="editionHead missionHead"><div><span class="submark">ECHO FIELD / ADVENTURE</span><h1>回声群岛</h1><p class="lede">靠近营地人物交谈，穿过传送门进入实战。</p></div><div class="actions">'+(q().avatar ? (practiceCards().length?button('进入实战','start','normal','primary'):'<a class="textCta" href="#words">选择词本</a>') : '<a class="textCta" href="#archive">设定探险者</a>')+(q().checkpoint?button('继续战斗','resume'):'')+'</div></div>'+
    worldFrame({scene:SCENES[stage],title:SCENES[stage].name,people:[...PEOPLE,{id:'portal',name:'出航传送门'}]})+
    '<div class="worldLedger"><p id="npc-line" class="npc-talk" role="status"></p><div class="actions">'+button(q().sound?'关闭音效':'打开音效','sound')+button(q().compact?'标准性能':'低耗模式','effects')+'<a href="#pet">小汐的营地</a></div></div>'+
    '<div class="stack">'+(!cards().length?panel('准备你的第一场战斗','<div class="actions"><a href="#words">挑选四六级等词本</a>'+button('加入 6 个入门词','starter','','primary')+'</div>'):'')+'<div class="matchDeck">'+modes.map(([key,title,line],i)=>'<article><span class="submark">0'+(i+1)+'</span><h2>'+title+'</h2><p class="quiet-text">'+line+'</p>'+button('开始'+title,'start',key)+'</article>').join('')+'</div>'+
    panel('航路和练习范围',scopeControl()+'<div class="map">'+SCENES.map((scene,i)=>'<button data-action="scene" data-value="'+i+'" aria-pressed="'+(i===stage)+'"><strong>'+scene.name+'</strong><small>'+(i<q().unlocked?scene.detail:'待解锁 · '+scene.detail)+'</small></button>').join('')+'</div>')+'</div>'
}
function storeList(){
  return {items:ITEMS,avatars:AVATARS,skins:SKINS,mounts:MOUNTS.filter(m=>m.family===mountFamily)}[shop]
}
function selectedStock(){
 return find(storeList(),focusShop)||storeList()[0]
}
function stockState(item){
 if(shop==='items')return {detail:item.kind+' · '+item.detail,own:false,current:false,count:q().inventory[item.id]||0}
 if(shop==='avatars')return {detail:item.gender,own:allowedAvatar(item),current:q().avatar===item.id}
 if(shop==='skins')return {detail:item.detail,own:!item.cost||q().skins.includes(item.id),current:q().skin===item.id}
 return {detail:item.model+' · '+item.detail,own:q().mounts?.includes(item.id),current:q().mount===item.id}
}
function market(){
 const tabs=[['items','道具'],['avatars','角色'],['skins','皮肤'],['mounts','坐骑']]
 const item=selectedStock(), selected=stockState(item)
 const price=selected.current?'已装备':selected.own?'装备':item.cost+' 星币 · 购买'
 return '<div class="editionHead missionHead"><div><span class="submark">ECHO FIELD / ATELIER</span><h1>航行装备室</h1><p class="lede">选中装备即可旋转预览。</p></div><span class="pill balance">星币 '+q().coins+'</span></div>'+
  '<div class="catalogueGrid"><section class="panel catalogue"><div class="itemTabs">'+tabs.map(([tag,label])=>button(label,'shop',tag,shop===tag?'primary':'')).join('')+'</div>'+
  (shop==='mounts'?'<label>坐骑家族<select id="mount-family">'+MOUNTS.filter(m=>m.id.endsWith('0')).map((m,i)=>'<option value="'+i+'" '+(i===mountFamily?'selected':'')+'>'+m.kind+'</option>').join('')+'</select></label>':'')+
  '<div class="stockList">'+storeList().map(entry=>'<button type="button" data-action="inspect" data-value="'+entry.id+'" aria-pressed="'+(entry.id===item.id)+'"><strong>'+entry.name+'</strong><small>'+ (stockState(entry).current?'已装备':stockState(entry).own?'已拥有':entry.cost+' 星币')+'</small></button>').join('')+'</div></section>'+
  '<section class="panel displayCase">'+previewFrame()+'<div class="spread"><div><h2>'+item.name+'</h2><small>'+selected.detail+(selected.count!==undefined?' · 持有 '+selected.count:'')+'</small></div><button type="button" class="primary" data-action="buy" data-value="'+shop+':'+item.id+'" '+(selected.current||!selected.own&&q().coins<item.cost?'disabled':'')+'>'+price+'</button></div></section></div>'
}
function archive(){
  const a=avatar(), g=growth(profile)
  return header('航行档案','角色、进度和道具会随当前学习档案自动保存。')+
    '<section class="panel archive">'+previewFrame('model',portraitClose)+
    (q().avatar?'<div class="actions">'+portrait(a,skin().hue)+'<div><h2>'+esc(q().name||a.name)+'</h2><small>'+a.name+' · '+a.gender+' · '+(network?.publicId||'正在读取角色 ID')+'</small></div></div>':'<h2>选择初始角色</h2>')+
    '<form id="avatar-form" class="stack"><div class="actions">'+AVATARS.filter(allowedAvatar).map(x=>'<label style="display:flex;align-items:center"><input type="radio" name="avatar" value="'+x.id+'" '+(x.id===(draftAvatar||a.id)?'checked':'')+'>'+portrait(x)+' '+x.name+' · '+x.gender+'</label>').join('')+'</div>'+
    '<label>角色名<input name="name" maxlength="20" value="'+esc(q().name)+'" placeholder="留空使用角色原名"></label><div><button class="primary">'+(q().avatar?'保存角色':'创建角色')+'</button></div></form>'+
    '<div class="cards">'+[['战力',power()],['双向掌握',g.words],['无尽最佳',q().best+' 波'],['普通通关',q().wins],['恢复点',q().last||'尚未存档']].map(([label,value])=>'<article><small>'+label+'</small><b>'+esc(value)+'</b></article>').join('')+'</div>'+
    '<div class="actions">'+button('导出角色存档','backup')+'<label class="pill">导入角色存档<input id="restore" type="file" accept=".json,application/json" aria-label="导入角色存档"></label></div></section>'
}
const viewedMonster=game=>game.boss||ENEMIES[(game.scene*5+game.wave*11+game.total)%ENEMIES.length]
function current(){
  const x=game?.pool[0]
  if(!x)return null
  const useChoices=x.dir!=='dictation'&&!(x.dir==='zh-en'&&game.spelling)
  return {...x,useChoices,useVoice:x.dir==='dictation'}
}
const choiceCache=new WeakMap()
function options(x){
  if(!choiceCache.has(x.card))choiceCache.set(x.card,{})
  const cached=choiceCache.get(x.card)
  const values=cached[x.dir]??=recallChoices(x,cards())
  return '<div class="choice-grid" role="group" aria-label="候选答案">'+values.map((value,i)=>button('<span class="choiceLetter" aria-hidden="true">'+String.fromCharCode(65+i)+'</span><span lang="'+(x.dir==='zh-en'?'en':'zh')+'">'+esc(value)+'</span>','choice',value,'choice')).join('')+'</div>'
}
function toolSlot(item){
 const count=q().inventory[item.id]||0, info='tool-effect-'+item.id
 return '<div class="toolSlot"><button type="button" class="toolUse" data-action="use" data-value="'+item.id+'" aria-describedby="'+info+'"><span aria-hidden="true">'+item.icon+'</span> '+esc(item.name)+' <small>×'+count+'</small></button><span class="toolEffect" id="'+info+'" role="tooltip">'+esc(item.detail)+'</span></div>'
}
function wordFact(card){
 if(!card)return ''
 return '<aside class="wordFact" aria-label="词条解析"><div class="wordFactTitle"><strong lang="en">'+esc(card.en)+'</strong>'+button('▶ 重听','listen-fact','','quiet')+'</div><div class="wordFactMeta"><span><small>音标</small> <span data-ipa>读取中</span></span><span><small>词性</small> <span data-pos>读取中</span></span></div><p><small>释义</small> '+esc(card.zh)+'</p>'+(card.example?'<p class="contextLine" lang="en">'+esc(card.example)+'</p>'+button('▶ 听例句','listen-fact','example','quiet'):'')+'</aside>'
}
function spellingDifference(item){
 if(item.dir!=='dictation'||!item.input||item.correct||!/^[a-z]+$/i.test(item.card.en))return ''
 const answer=item.input.trim().toLowerCase(), expected=item.card.en.toLowerCase()
 let i=0
 while(i<expected.length&&answer[i]===expected[i])i++
 const explanation=i===expected.length?'正确单词后还有多余字符。':i===answer.length?'从第 '+(i+1)+' 个字母起还没写。':'从第 '+(i+1)+' 个字母起有出入。'
 return '<p class="letterNote">'+explanation+'</p>'
}
function populateFact(slot,card){
 if(!slot||!card)return
 detailsFor(card).then(({ipa,pos})=>{
   if(!slot.isConnected)return
   slot.querySelector('[data-ipa]').textContent=ipa?'/'+ipa+'/':'词典暂缺'
   slot.querySelector('[data-pos]').textContent=pos.join(' · ')||'词典暂缺'
 }).catch(()=>{
   if(slot.isConnected){slot.querySelector('[data-ipa]').textContent='暂时读不到';slot.querySelector('[data-pos]').textContent='暂时读不到'}
 })
}
function trackedUnit(scope){
 const plan=q().plan
 return scope&&plan?.book===scope.book&&plan.today?.day===scope.day?plan.today.practice?.units?.[scope.unit]:null
}
function repeatMisses(scope=game?.daily||game?.repair){
 const fromPlan=trackedUnit(scope)?.misses
 const all=new Map(cards().map(card=>[card.id,card]))
 const pool=fromPlan?fromPlan.map(id=>all.get(id)).filter(Boolean).map(card=>({card,dir:'dictation',key:card.id+':dictation'})):
   (game.misses||[]).filter(row=>all.has(row.card.id)).map(row=>({...row,card:all.get(row.card.id)}))
 if(!pool.length){notice('这一组已经没有待订正的词。');return}
 start('repair',1,0,{pool,scope})
}
function gameView(){
 const here=SCENES[game.scene], enemy=viewedMonster(game), art=game.mode!=='dictation'
 const x=current(), title=game.over?(art?'战斗结算':'学习小结'):titles[game.mode]+(game.mode==='endless'?' · 第 '+game.wave+' 波':'')
 const phase=game.incoming?'danger':game.pending?'armed':'answer'
 const answered=game.total-game.pool.length+(game.daily?.offset||0), goal=game.daily?.goal||game.total
 const progressText='已答 '+answered+'/'+goal+' · 剩余 '+(goal-answered)
 const hp='<div class="bars combatHud"><div><label for="player-life"><b>'+esc(q().name||avatar().name)+'</b><span>'+game.hp+' / '+game.maxHp+(game.guard?' · 盾 '+game.guard:'')+'</span></label><progress id="player-life" max="'+game.maxHp+'" value="'+game.hp+'"></progress></div><div><label for="monster-life"><b>'+esc(enemy.name)+'</b><span>'+game.pool.length+' / '+game.total+'</span></label><progress id="monster-life" class="enemy-health" max="'+Math.max(game.total,1)+'" value="'+game.pool.length+'"></progress></div></div>'
 const sky=art?'<div class="battleViewport" data-phase="'+phase+'">'+worldFrame({scene:here,title:enemy.name,battle:true,phase})+hp+'</div>':''
 if(game.correction){
  const item=game.correction, reference=item.dir==='en-zh'?item.card.zh:item.card.en
  return header(item.correct?'拼写正确':'核对这一词',progressText)+panel(item.correct?'词条解析':'听写订正',
   (!item.correct?'<div class="correctionPair"><div><small>你的答案</small><p>'+esc(item.input||'查看答案')+'</p></div><div><small>正确写法</small><p>'+esc(reference)+'</p></div></div>':'')+
   spellingDifference(item)+wordFact(item.card)+'<div class="actions">'+button(game.over?'看本轮小结':'下一题','next-word','','primary')+(game.daily?button('稍后续练','stop'):'')+'</div>'+quietToggle(),'practiceCorrection')
 }
 if(game.over){
  const unit=trackedUnit(game.daily||game.repair), misses=unit?.misses?.length??game.misses?.length??0
  const medal=Boolean(unit?.medal)||!unit&&game.spellingRound&&!misses&&game.correct===game.total
  const more=game.daily&&answered<goal||game.repair&&(q().plan?.today?.practice?.seen||0)<(q().plan?.today?.entries?.length||0)
  const totalAttempts=game.correct+game.errors
  return header(title,esc(game.feedback||'练习结果已保存。'))+sky+panel('本轮记录','<p>答对 '+game.correct+' · 答错 '+game.errors+(art?' · 剩余 '+game.pool.length:totalAttempts?' · 正确率 '+Math.round(game.correct/totalAttempts*100)+'%':'')+'</p>'+(game.daily?'<p>'+progressText+'</p>':'')+
   (medal?'<p class="spellingMedal">✦ 本组拼写全部通过 · 获得金章</p>':'')+
   '<div class="actions">'+(game.mode==='endless'&&game.pass?button('进入下一波','next-wave','','primary'):'')+
   (!art&&misses?button('只练本组 '+misses+' 个错词','repeat-misses','','primary'):'')+
   (more?button('继续下一组','plan-practice','',misses?'':'primary'):'')+
   (game.daily||game.fromPlan?'<a class="pill" href="#plan">返回今日词汇</a>':button('返回','stop'))+'</div>')
 }
 const style=q().dictationStyle||'audio'
 const showMeaning=x.useVoice&&(style==='meaning'||style==='mixed'&&answered%2===0)
 const showPrompt=x.useVoice&&!showMeaning?'听音后作答':x.dir==='en-zh'?x.card.en:x.card.zh
 const input=x.useChoices?options(x):''
 const context=x.dir==='en-zh'&&x.card.example?'<p class="contextLine" lang="en">'+esc(x.card.example)+'</p>':''
 const tools='<div class="promptTools">'+button('▶ 听英文发音','listen','','quiet')+(x.card.example?button('朗读例句','listen-context','','quiet'):'')+
   (x.dir==='zh-en'?button(x.useChoices?'听音拼写':'切回选择题','spelling','','quiet'):'')+'</div>'
 const turn='<section class="panel turn battlePrompt" data-phase="'+phase+'"><div class="spread"><span class="pill">'+(x.dir==='dictation'?(showMeaning?'看释义、听音写英文':'听音写英文'):x.dir==='en-zh'?'选中文释义':x.useChoices?'选英文词':'听音拼写')+'</span><span>'+(art?(game.total-game.pool.length+1)+' / '+game.total:progressText)+'</span></div>'+
   (game.pending||game.incoming?'<div class="prompt">'+(game.pending?'蓄势完成':'敌人反击')+'</div><small>'+(game.pending?'用 Q 旋斩，或用 E 施放远程潮汐术。':'移出红色区域，或用空格闪避。')+'</small>':
   '<div class="prompt">'+esc(showPrompt)+'</div>'+context+tools+
   (input||'<form id="answer" class="answer"><input name="answer" aria-label="输入答案" required spellcheck="false" autocomplete="off" maxlength="220"><button class="primary">确认答案</button></form>'))+
   '<p class="feedback '+(game.ok===false?'bad':'good')+'" id="feedback" role="status">'+esc(game.feedback||'')+'</p>'+
   wordFact(game.wordFact)+
   '<div class="actions">'+(!game.pending&&!game.incoming?button('看答案','reveal'):'')+(game.lastWrong?button('确认本次译法','accept-alias'):'')+
   (game.mode==='dictation'||!game.incoming?button(game.daily?'稍后续练':game.mode==='dictation'?'结束练习':'存档并返回','stop'):'')+'</div>'+(art?'':quietToggle()+(x.useVoice?'<div class="practiceMode">'+dictationControl()+'</div>':''))+'</section>'
 const belt=art?'<details class="panel inventory" '+(game.beltOpen?'open':'')+'><summary>战斗道具</summary><div class="toolbelt">'+ITEMS.filter(i=>i.id!=='compass').map(toolSlot).join('')+'</div></details>':''
 return '<div class="battleTop"><div><h1>'+title+'</h1>'+(art?'<p>'+esc(here.name)+' · '+esc(here.detail)+'</p>':'')+'</div>'+(art?'<span class="battleStatus '+phase+'">'+({answer:'回忆词义',armed:'可以出招',danger:'闪避预警'}[phase])+'</span>':'')+'</div>'+(game.boss?'<p class="lede">'+esc(game.boss.rule)+'</p>':'')+'<div class="encounterGrid '+(art?'combatLayout':'soloPractice')+'">'+sky+turn+'</div>'+belt
}
function start(mode,wave=1,carry=0,repair=null) {
  profile=readProfile(id)
  const exercise=['dictation','weak','all','daily','daily-weak','plan-due','repair'].includes(mode)
  if(!exercise && !q().avatar){location.hash='archive';notice('请先选择初始角色。');return}
  const all=practiceCards()
  const plan=q().plan
  const entries=plan?.today?.entries||[]
  const prior=mode==='daily'?plan?.today?.practice:null
  const range=dailyRange(entries.length,prior?.seen)
  const plannedCards=terms=>{
   const book=cards().filter(card=>card.bookId==='source:'+plan?.book)
   const saved=new Map(book.map(card=>[JSON.stringify([card.en,card.zh]),card]))
   return terms.map(term=>saved.get(JSON.stringify(term))).filter(Boolean)
  }
  const source={
    dictation:()=>dueCards(), weak:()=>weakCards(), all:()=>orderCards(all,q().weak),
    daily:()=>plannedCards(entries.slice(range.start,range.end)),
    'daily-weak':()=>plannedCards(entries).filter(card=>q().weak[card.id]?.pending).slice(0,dailyPracticeSize),
    'plan-due':()=>todayDue().slice(0,5),
    normal:()=>orderCards(all,q().weak).slice((stage*7)%Math.max(all.length,1),(stage*7)%Math.max(all.length,1)+8),
    endless:()=>orderCards(all,q().weak).sort((a,b)=>((a.en.charCodeAt(0)+wave*11)%51)-((b.en.charCodeAt(0)+wave*11)%51)).slice(0,Math.min(wave+6,14)),
    boss:()=>weeklyCards(cards())
  }[mode]||(()=>[])
  const list=repair?repair.pool.map(row=>row.card):exercise&&!['daily','daily-weak','plan-due'].includes(mode)?source().slice(0,q().studyCount||10):source()
  if(!list.length){notice(mode==='boss'?'本周还没有新增词条。新收藏的词会进入下一场首领战。':'当前范围没有可练习的词。请确认生词本里有英文和中文义项。');return}
  const set=exercise?'dictation':mode
  const boss=set==='boss'?BOSSES[weekIndex()%BOSSES.length]:null
  const queue=repair?repair.pool:mode==='weak'?list.flatMap(card=>[...new Set(q().weak[card.id].dirs||[q().weak[card.id].dir])]
    .filter(dir=>['en-zh','zh-en','dictation'].includes(dir)).map(dir=>({card,dir,key:card.id+':'+dir}))):questions(list,set,wave)
  const known=q().weekly[week()]||[]
  const daily=mode==='daily'&&plan?.today?.day===localDay()?{book:plan.book,day:plan.today.day,offset:range.start,goal:entries.length,unit:Math.floor(range.start/dailyPracticeSize)}:null
  const pool=boss?queue.filter(x=>!known.includes(x.key)):queue
  const mount=find(MOUNTS,q().mount), bonus=mount?.family%5
  const grown=growth(profile)
  const hp=(boss?Math.max(8,Math.ceil(queue.length/8)):6)+(bonus===1?1:0)+(grown.level>=3?1:0)
  game={mode:set,boss,pool,total:queue.length,wave,scene:boss?(weekIndex()+wave*4)%SCENES.length:set==='endless'?(stage+wave-1)%SCENES.length:stage,hp,maxHp:hp,guard:(bonus===0?1:0)+(grown.level>=2?1:0),armor:boss?.style==='tide'?2:0,critical:0,bonus:0,correct:0,errors:0,streak:0,ok:true,feedback:'',over:pool.length===0,pass:pool.length===0,encountered:new Set(),freeHint:bonus===2?1:0,mountBonus:bonus,carry}
  Object.assign(game,{daily,repair:repair?.scope,fromPlan:Boolean(repair?.scope)||['plan-due','daily-weak'].includes(mode),misses:[],spellingRound:queue.every(row=>row.dir==='dictation')})
  if(!pool.length)game.feedback=daily?'今天的听写已完成。':'本周首领的双向复盘已经完成。'
  if(location.hash!==(exercise?'#study':'#quest')) location.hash=exercise?'study':'quest'
  render()
  checkpoint()
  if(exercise){focusAnswer();if(current()?.useVoice&&!q().practiceQuiet)voice(current().card.en)}
}
function playAnswer(value, reveal=false, impact=null) {
  if(!game || game.over || game.correction || !value?.trim() || !impact && (game.pending || game.incoming))return
  const x=current(), ok=!reveal&&accepts(x.card,x.dir,value), was=game.encountered.has(x.key)
  const typed=x.dir==='dictation'||x.dir==='zh-en'&&game.spelling
  if(game.mode!=='dictation'&&!impact){
    game.wordFact=x.dir==='zh-en'&&game.spelling?x.card:null
    if(ok){game.pending=value;game.feedback='词义命中，选择招式完成进攻。';checkpoint();render();out.querySelector('[data-action="attack"]')?.focus({preventScroll:true});return}
    const round=game
    const reaction=evaded=>{if(game===round){delete round.incoming;playAnswer(value,reveal,{evaded})}}
    if(stageDirector.live?.counter(reaction)){game.incoming={value,reveal};game.feedback='注意脚下预警。';render();return}
  }
  let critical=false
  game.encountered.add(x.key)
  game.ok=ok
  game.lastWrong=!ok&&!reveal&&x.dir==='en-zh'&&/[\u3400-\u9fff]/.test(value)?{id:x.card.id,value:value.trim().slice(0,90)}:null
  save((state,data)=>{
    const scope=game.daily||game.repair
    const packet=scope&&state.plan?.book===scope.book&&state.plan?.today?.day===scope.day?state.plan.today:null
    const index=game.daily?game.daily.offset+game.total-game.pool.length:null
    if(packet&&!trackPractice(packet,scope.unit,x.card.id,ok,index))return
    gradeWord(data,x,ok,was)
    if(ok && game.mode==='boss') state.weekly[week()]=[...new Set([...(state.weekly[week()]||[]),x.key])]
    if(ok && game.mode!=='dictation'){
      if(game.critical){state.coins+=3;game.critical-=1;critical=true}
      if(game.bonus){state.coins+=1;game.bonus-=1}
      if(game.mountBonus===3 && game.correct===0)state.coins+=1
    }
  })
  game.pool.shift()
  game.spelling=false
  if(ok){
    game.correct++
    game.streak++
    game.feedback=(critical?'暴击！':'正确。')+' '+x.card.en+' · '+x.card.zh
    if(game.boss?.style==='tide')game.armor=game.correct%3===0?2:Math.max(0,game.armor-1)
    if(game.streak%4===0 && growth(profile).level>=4){game.guard++;game.feedback+=' 小汐补上了护盾。'}
    if(game.boss?.style==='aurora'&&game.correct%4===0)game.scene=(game.scene+1)%SCENES.length
  }else{
    game.errors++
    if(game.mode==='dictation')game.misses.push({card:x.card,dir:x.dir,key:x.key})
    game.streak=0
    game.feedback='记入错词。参考答案 '+(x.dir==='en-zh'?x.card.zh:x.card.en)
    if(game.mode!=='dictation'){
      game.pool.push(x)
      if(impact?.evaded)game.feedback+=' 已闪避反击。'
      else if(game.guard){game.guard--;game.feedback+=' 护盾挡住反击。'}
      else game.hp=Math.max(0,game.hp-((game.boss?.style==='ember'||game.armor>0||viewedMonster(game).trait==='反击')?2:1))
    }
  }
  if(game.mode==='dictation'&&(!ok||typed)){
    game.correction={card:x.card,dir:x.dir,input:reveal?'':value.trim(),correct:ok}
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
  if(game.mode!=='dictation'||!q().practiceQuiet)sound(game.over&&game.pass?'win':ok?(critical?'big':'hit'):'miss')
  checkpoint()
  render()
  if(game.correction)out.querySelector('[data-action="next-word"]')?.focus({preventScroll:true})
  else if(!game.over)focusAnswer()
}
function doAttack(skill){
  const round=game
  if(!round||round.over||round.mode==='dictation')return
  if(round.incoming){notice('先避开反击。');return}
  if(!round.pending){notice('先作答，蓄势后可用旋斩或潮汐术。');return}
  if(round.attacking)return
  const finish=()=>{if(game===round&&round.pending){const reply=round.pending;delete round.pending;delete round.attacking;playAnswer(reply,false,{skill})}}
  const view=stageDirector.live
  if(!view){finish();return}
  const outcome=view.action(skill,finish)
  if(outcome==='range'){notice('旋斩距离不足。向前靠近目标，或使用潮汐术。');return}
  if(outcome==='playing'){round.attacking=true;notice(skill==='sweep'?'旋斩发动':'潮汐术发动')}
}
function evade(){if(game?.mode!=='dictation'&&stageDirector.live?.evade())sound('coin')}
function acceptAlias(){
 const wrong=game?.lastWrong
 if(!wrong||!confirm('将「'+wrong.value+'」记为这个义项的另一种正确译法？'))return
 save((state,data)=>{
  const item=data.books.flatMap(book=>book.items).find(row=>row.id===wrong.id)
  if(!item)return
  item.reviewAliases=[...new Set([...(item.reviewAliases||[]),wrong.value])]
  const pending=state.weak[wrong.id]
  if(pending){pending.dirs=(pending.dirs||[pending.dir]).filter(dir=>dir!=='en-zh');pending.pending=pending.dirs.length>0}
 })
 for(const entry of game.pool)if(entry.card.id===wrong.id)entry.card.reviewAliases=[...new Set([...(entry.card.reviewAliases||[]),wrong.value])]
 game.lastWrong=null;game.feedback='已保存你的译法，从本轮开始生效。';render()
}
function checkpoint(){
  if(!game||game.mode==='dictation')return
  save(state=>{
    state.checkpoint=game.over?null:{...game,boss:undefined,pending:Boolean(game.pending),incoming:undefined,attacking:undefined,lastWrong:undefined,wordFact:undefined,week:week(),encountered:[...game.encountered],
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
  if(stored.pending===true){game.pending=pool[0].dir==='en-zh'?pool[0].card.zh:pool[0].card.en;game.feedback='已恢复蓄势，可以继续出招。'}
  render()
}

function useItem(key) {
  const item=find(ITEMS,key), x=current()
  if(!item||!game||game.over||!x)return
  if(key==='blink'&&(game.pending||game.incoming||game.attacking)){notice('招式结算后才能换题。');return}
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
    blink:()=>{game.pool.push(game.pool.shift());game.spelling=false;game.wordFact=null;sound('hit')},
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
 const list=rank||[], leaders=list.slice(0,3)
 const cardsHtml=leaders.length?leaders.map((row,i)=>'<button class="leader leader-'+i+'" type="button" data-action="rank-focus" data-value="'+esc(row.id)+'" aria-pressed="'+(row.id===(rankFocus||leaders[0]?.id))+'"><span class="placeMark">0'+(i+1)+'</span><span class="leaderId">'+esc(row.id)+'</span><strong>'+row.power.toLocaleString()+'</strong><small>战力 · '+row.best+' 波</small></button>').join(''):'<p class="quiet-text">'+esc(networkError||(rank?'还没有公开成绩。':'正在读取公开成绩。'))+'</p>'
 const rows=list.slice(3).map((row,i)=>'<button type="button" class="rankRow" data-action="rank-focus" data-value="'+esc(row.id)+'"><span>'+ (i+4)+'</span><strong>'+esc(row.id)+'</strong><span>'+row.power.toLocaleString()+'</span><small>第 '+row.best+' 波</small></button>').join('')
 return '<div class="editionHead missionHead"><div><span class="submark">ECHO FIELD / HALL OF RECORDS</span><h1>航行荣誉殿</h1><p class="lede">公开提交的本机战绩。</p></div><button data-action="rank">刷新战绩</button></div>'+
  '<div class="rankGrid"><section class="panel rankStage">'+previewFrame()+'<div class="crowns">'+cardsHtml+'</div></section>'+
  '<aside class="panel personalRank"><span class="submark">我的航行档案</span><h2>'+esc(q().name||avatar().name)+'</h2><span class="scoreBig">'+power().toLocaleString()+'</span><small>综合战力</small><p>ID '+esc(network?.publicId||'正在读取')+'</p><p>最快远征 '+q().best+' 波 · 普通通关 '+q().wins+'</p>'+button('发布我的战绩','publish-rank','','primary')+'</aside></div>'+
  (rows?'<section class="panel rankRows"><h2>冒险者战绩</h2>'+rows+'</section>':'')
}
function petRoom(){
 const pet=q().pet||{}, asleep=pet.action==='sleep'&&pet.until>Date.now(), g=growth(profile)
 return '<div class="editionHead"><span class="submark">ECHO FIELD / COMPANION</span><h1>小汐的营地</h1><p class="lede">'+esc(daily())+'</p></div>'+
  '<div class="catalogueGrid"><section class="panel displayCase">'+previewFrame('pet')+'</section><aside class="panel petCare"><h2>'+petNames[g.level-1]+' · 小汐</h2><div class="careState" aria-live="polite">'+(asleep?'睡着了，醒来大约在 '+new Date(pet.until).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):'目前清醒')+'</div>'+
  '<p>亲近 '+(pet.bond||0)+' · 累计收听 '+g.minutes+' 分钟 · 双向掌握 '+g.words+' 词</p>'+petActions(pet)+'</aside></div>'
}
function animal(action){
 if(!['pet','feed','play','groom','sleep','wake'].includes(action))return
 const now=Date.now(), previous=q().pet||{}
 if(previous.action==='sleep'&&previous.until>now&&action!=='wake'){notice('小汐正在睡觉。');return}
 if(now-(previous.at||0)<950&&action!=='wake')return
 save(state=>{state.pet={...previous,action,at:now,until:action==='sleep'?now+20*60000:0,bond:(previous.bond||0)+(action==='sleep'||action==='wake'?0:1)}})
 render()
 notice({pet:'小汐摇了摇尾巴。',feed:'小汐吃掉了海盐饼。',play:'小汐跳起来接球。',groom:'小汐眯起眼，靠了过来。',sleep:'小汐蜷成一团睡着了。',wake:'小汐伸了个懒腰。'}[action])
}
function attachWorld(){
 const holder=out.querySelector('[data-scene]')
 if(!holder){stageDirector.mount(null);return}
 const base={avatar:avatar(),skin:skin(),compact:Boolean(q().compact),onInteract:arrive,onPosition:updateHud,
   onFailure:()=>{
    if(!game)return
    if(game.incoming){const cue=game.incoming;delete game.incoming;playAnswer(cue.value,cue.reveal,{evaded:false})}
    else if(game.attacking){delete game.attacking;doAttack('cast')}
   }}
 if(pane==='quest'){
  const active=game?.mode!=='dictation'&&game
  const map=SCENES[active?game.scene:stage], enemy=active?viewedMonster(game):null
  stageDirector.mount(holder,{...base,kind:active?'battle':'world',key:[active?'battle':'world',map.id,active?game.wave:0,enemy?.name,avatar().id].join('|'),map,enemy,boss:game?.boss?.style})
 }else if(pane==='pet'){
  stageDirector.mount(holder,{...base,kind:'pet',key:'pet:'+skin().id,pet:q().pet,subject:{skin:skin()}})
 }else{
  let item,type='avatar',accent=skin()
  if(pane==='shop'){
   item=selectedStock();type={items:'item',avatars:'avatar',skins:'skin',mounts:'mount'}[shop]
  }else if(pane==='rank'){
   const row=rank?.find(entry=>entry.id===rankFocus)||rank?.[0]
   item=find(AVATARS,row?.avatar)||avatar();accent=find(SKINS,row?.skin)||accent
  }else item=find(AVATARS,draftAvatar)||avatar()
  const faceClose=pane==='archive'&&portraitClose
  stageDirector.mount(holder,{...base,kind:'preview',key:[pane,type,item.id,accent?.id,faceClose].join('|'),faceClose,subject:{type,data:item,skin:accent}})
 }
}
function updateHud(x,z,distance,near){
 const range=out.querySelector('[data-range]')
 if(range)range.textContent='锁定距离 '+distance.toFixed(1)+' m'
 const dot=out.querySelector('[data-map-player]')
 if(dot){dot.style.left=(50+x*3.6)+'%';dot.style.top=(53+z*3.6)+'%'}
 const button=out.querySelector('[data-action="interact"]')
 if(button && button.dataset.near!==(near||'')){
  button.dataset.near=near||''
  button.textContent=near?'互动 · F':'靠近 NPC 后按 F'
 }
}
function arrive(location){
 if(location==='portal'){start('normal');return}
 talk(location)
}
function approach(location){
 if(stageDirector.live)stageDirector.live.approach(location)
 else arrive(location)
}
function beginShelf(){
 if(shelf){shelf.open();return}
 import('./review-books.js?v=2.1.0').then(({createShelf})=>{
  shelf=createShelf({write:addWords,notice,render:()=>{if(pane==='words')render()}})
  return shelf.open()
 }).catch(error=>notice(error.message||'词本暂时无法载入。'))
}
function beginPlan(){
 if(planner){planner.open();return}
 import('./review-plan.js?v=2.3.0').then(({createPlanner})=>{
  const studyDays=()=>Array.from({length:7},(_,i)=>profile.events[dayOffset(-i)]).filter(event=>event?.seconds>0||event?.attempts>0).length
  planner=createPlanner({save,current:q,addWords:(...args)=>addWords(...args,false),notice,practice:()=>start('daily'),repair:repeatMisses,reviewDue:()=>start('plan-due'),dueCount:()=>todayDue().length,studyDays,render:()=>{if(pane==='plan')render()}})
  return planner.open()
 }).catch(error=>notice(error.message||'学习计划暂时无法载入。'))
}
function addWords(book,label,words,day=localDay(),select=true){
 let count=0
 save((state,data)=>{
  const id='source:'+book
  let list=data.books.find(x=>x.id===id)
  if(!list){list={id,name:label,items:[]};data.books.push(list)}
  const existing=new Set(list.items.map(item=>JSON.stringify([item.en,item.zh])))
  for(const [en,zh] of words){
   const key=JSON.stringify([en,zh]);if(existing.has(key))continue
   existing.add(key)
   list.items.push({id:crypto.randomUUID?.()||Date.now().toString(36)+Math.random().toString(36).slice(2),en,zh,example:'',due:day,added:day,reviews:0,speak:0,dictate:0,interval:0})
   count++
  }
  if(select)state.bookScope=id
 })
 return count
}
function render(){
  const next=(location.hash.slice(1)||'study')
  pane=['study','quest','shop','archive','team','rank','pet','words','plan'].includes(next)?next:'study'
  if(game && ![game.mode==='dictation'?'study':'quest'].includes(pane))game=null
  document.documentElement.classList.toggle('compact',Boolean(q().compact))
  document.querySelectorAll('[data-pane]').forEach(a=>a.setAttribute('aria-current',a.dataset.pane===pane?'page':'false'))
  const views={study,quest:lobby,shop:market,archive,rank:rankHtml,pet:petRoom,words:()=>shelf?.html()||header('词本航图','正在载入词本。'),plan:()=>planner?.html()||header('词汇学习计划','正在载入可用词本。'),team:()=>team?.html()||header('邀请组队','正在准备邀请和语音服务。')}
  out.innerHTML=game?gameView():views[pane]()
  populateFact(out.querySelector('.wordFact'),game?.correction?.card||game?.wordFact)
  const inventory=out.querySelector('.inventory')
  if(game&&inventory){const active=game;inventory.ontoggle=()=>{active.beltOpen=inventory.open}}
  drawCurve()
  attachWorld()
}
async function getNetwork() {
  if(network)return network
  networkPending ||= import('./review-network.js?v=2.3.0').then(({createNetwork})=>
   createNetwork(({online})=>{$('online').textContent=Number.isFinite(online)?online+' 人在线':'在线人数暂不可用'}))
   .then(api=>network=api).catch(error=>{networkPending=null;throw error})
  return networkPending
}
async function getTeam(){
  if(!team){
    const api=await getNetwork(), {createTeam}=await import('./review-team.js?v=2.3.0')
    team=createTeam(api,{cards:practiceCards,notice,voice,artStyle,render:()=>{if(pane==='team')render()}})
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
  if(game?.mode==='dictation'&&!game.correction)focusAnswer()
  if(pane==='rank')rankings()
  if(pane==='words')beginShelf()
  if(pane==='plan')beginPlan()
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
    start:()=>start(value),stop:()=>{const daily=game?.daily||game?.fromPlan;checkpoint();game=null;if(daily)location.hash='plan';render()},resume:resumeBattle,listen:()=>{const card=game?.correction?.card||current()?.card;if(card&&!voice(card.en))notice('系统英语语音不可用。')},
    'listen-context':()=>{const line=current()?.card.example;if(line&&!voice(line))notice('系统英语语音不可用。')},
    'listen-fact':()=>{const card=game?.correction?.card||game?.wordFact,line=value==='example'?card?.example:card?.en;if(line&&!voice(line))notice('系统英语语音不可用。')},
    'repeat-misses':()=>{if(game?.over)repeatMisses()},
    spelling:()=>{const x=current();if(!x||x.dir!=='zh-en')return;game.spelling=!game.spelling;render();if(game.spelling){focusAnswer();if(!voice(x.card.en))notice('系统英语语音不可用，可以切回选择题。')}},
    'next-word':()=>{delete game.correction;render();focusAnswer();if(current()?.useVoice&&!q().practiceQuiet)voice(current().card.en)},
    reveal:()=>playAnswer('查看答案',true),
    choice:()=>playAnswer(value),'next-wave':()=>start('endless',game.wave+1),use:()=>useItem(value),
    animal:()=>animal(value),attack:()=>doAttack(value),evade,'reset-view':()=>stageDirector.live?.resetView(),
    approach:()=>approach(value),interact:()=>{const name=stageDirector.live?.near();if(name)arrive(name);else notice('靠近地图上的 NPC 后再互动。')},
    inspect:()=>{focusShop=value;render()},'accept-alias':acceptAlias,
    starter:()=>{addWords('starter','冒险入门',[['bank','河岸'],['apple','苹果'],['improve','改善；提高'],['careful','小心的；谨慎的'],['river','河流'],['remember','记得']]);render();notice('已选入门词本。')},
    scene:()=>{const picked=Number(value);if(picked>=q().unlocked){notice('打通上一站或在商城购买航路罗盘。');return}stage=picked;render();notice('已选择 '+SCENES[stage].name)},
    talk:()=>talk(value),shop:()=>{shop=value;focusShop='';render()},buy:()=>buy(value),backup,
    'portrait-view':()=>{portraitClose=!portraitClose;render();out.querySelector('.portraitToggle')?.focus({preventScroll:true})},
    sound:()=>{save(state=>state.sound=!state.sound);render()},effects:()=>{save(state=>state.compact=!state.compact);render()},
    rank:()=>rankings(),'publish-rank':()=>rankings(true),'rank-focus':()=>{rankFocus=value;render()}
  }
  if(action?.startsWith('team-'))team?.act(action.slice(5),value)
  else if(action?.startsWith('shelf-'))shelf?.action(action.slice(6),value)
  else if(action?.startsWith('plan-'))planner?.act(action.slice(5),action==='plan-repair'?out.querySelector('#plan-repair-group')?.value:value)
  else actions[action]?.()
})
out.addEventListener('submit',event=>{
  event.preventDefault()
  const form=event.target, data=new FormData(form)
  if(form.id==='answer')playAnswer(data.get('answer'))
  if(form.id==='shelf-search')shelf?.filter(data.get('query'))
  if(form.id==='plan-build')planner?.submit(data)
  if(form.id==='avatar-form'){
    const selected=find(AVATARS,data.get('avatar'))
    if(!selected||!allowedAvatar(selected))return
    save(state=>{state.avatar=selected.id;state.name=data.get('name').trim().slice(0,20)||selected.name})
    draftAvatar=''
    render();notice('角色档案已保存。')
  }
  if(form.id.startsWith('team-'))team?.submit(form.id.slice(5),data)
})
out.addEventListener('change',event=>{
  if(event.target.matches('[data-plan-group]'))planner?.act('group',event.target.value)
  if(event.target.matches('[data-practice-quiet]')){save(state=>state.practiceQuiet=event.target.checked);if(event.target.checked)window.speechSynthesis?.cancel()}
  if(event.target.matches('[data-dictation-style]')&&Object.prototype.hasOwnProperty.call(dictationStyles,event.target.value)){
   const draft=out.querySelector('#answer input')?.value
   save(state=>state.dictationStyle=event.target.value);render()
   if(draft)out.querySelector('#answer input').value=draft
   out.querySelector('[data-dictation-style]')?.focus({preventScroll:true})
  }
  if(event.target.id==='mount-family'){mountFamily=Number(event.target.value);focusShop='';render()}
  if(event.target.id==='scope-book'){save(state=>state.bookScope=event.target.value);render()}
  if(event.target.id==='study-length'){save(state=>state.studyCount=Number(event.target.value));render()}
  if(event.target.name==='avatar'){draftAvatar=event.target.value;attachWorld()}
  if(event.target.id==='restore')restore(event.target.files[0]).catch(error=>notice(error.message))
})
const heldPointers=new Map()
out.addEventListener('pointerdown',event=>{
 const pad=event.target.closest('[data-move]'), view=stageDirector.live
 if(!pad||!view)return
 event.preventDefault();const tag=pad.dataset.move
 view.move(tag,true);heldPointers.set(event.pointerId,[view,tag])
 try{pad.setPointerCapture(event.pointerId)}catch{}
})
for(const name of ['pointerup','pointercancel'])window.addEventListener(name,event=>{
 const held=heldPointers.get(event.pointerId)
 if(held){held[0].move(held[1],false);heldPointers.delete(event.pointerId)}
})
window.addEventListener('keydown',event=>{
 if(pane!=='quest'||event.altKey||event.ctrlKey||event.metaKey||['INPUT','TEXTAREA','SELECT'].includes(event.target.tagName))return
 const key=event.key.toLowerCase(), view=stageDirector.live, direction=view?.key(key)
 if(direction){event.preventDefault();view.move(direction,true);return}
 if(event.repeat)return
 if(['q','e',' '].includes(key)&&game){event.preventDefault();if(key===' ')evade();else doAttack(key==='q'?'sweep':'cast')}
 if(key==='f'&&!game){event.preventDefault();const near=view?.near();if(near)arrive(near)}
})
window.addEventListener('keyup',event=>{const view=stageDirector.live, direction=view?.key(event.key.toLowerCase());if(direction)view.move(direction,false)})
window.addEventListener('blur',()=>{for(const tag of ['up','down','left','right'])stageDirector.live?.move(tag,false)})
changed()
getNetwork().catch(()=>{$('online').textContent='在线人数暂不可用'})


