import {escape as esc,localDay} from './core.js?v=1.5.0'
import {vocabularyBooks,loadWordbook,definitionFor} from './review-books.js?v=2.1.0'

const choice=(name,action,value='')=>'<button type="button" data-action="plan-'+action+'" data-value="'+esc(value)+'">'+name+'</button>'
const validQuota=n=>Number.isInteger(n)&&n>=1&&n<=60
const packetFor=(plan,day)=>plan?.today&&(plan.today.day===day||plan.today.practice?.seen>0&&plan.last!==plan.today.day)?plan.today:null
const calendarDate=text=>new Date(text+'T12:00:00')
export const handoffKey='echo-field.daily-export.v1'

export function finishDate(date,remaining,quota,weekdays){
 const daily=validQuota(quota)?quota:10
 let days=Math.ceil(Math.max(0,Math.min(100000,remaining))/daily), current=calendarDate(date)
 if(!days)return localDay(current)
 for(let count=0;count<days;){
  if(!weekdays||![0,6].includes(current.getDay()))count++
  if(count<days)current.setDate(current.getDate()+1)
 }
 return localDay(current)
}
function nextStudyDay(day,weekdays){
 const result=calendarDate(day)
 do{result.setDate(result.getDate()+1)}while(weekdays&&[0,6].includes(result.getDay()))
 return localDay(result)
}
export function createPlanner({save,current,render,notice,addWords,practice,reviewDue,dueCount,studyDays}){
 let books=[], loading=false, error='', words=[]
 async function open(){
  try{
   books=await vocabularyBooks()
   const item=current().plan
   words=item?await loadWordbook(item.book):[]
   error=''
  }catch(err){error=err.message}
  render()
 }
 const name=plan=>books.find(book=>book.id===plan?.book)?.name||'考试词本'
 const rows=plan=>words.slice(plan.offset,plan.offset+plan.quota)
 function html(){
  const state=current(), plan=state.plan, today=localDay(), left=plan?Math.max(0,words.length-plan.offset):0
  const done=plan?.last===today, rest=plan?.weekdays&&[0,6].includes(new Date().getDay())
  const packet=packetFor(plan,today)
  const frozen=packet&&!done&&!rest?packet.entries.length:0,later=Math.max(0,left-frozen)
  const date=plan&&left?(frozen&&!later?today:finishDate(done||frozen?nextStudyDay(today,plan.weekdays):today,later,plan.quota,plan.weekdays)):null
  const lessons=plan?Number(Boolean(frozen))+Math.ceil(later/plan.quota):0
  const todays=packet?packet.entries.map(([en])=>en):plan?rows(plan):[]
  const seen=Math.min(todays.length,packet?.practice?.seen||0), due=dueCount()
  const group=(label,frequency)=>'<optgroup label="'+label+'">'+books.filter(book=>book.frequency===frequency).map(book=>'<option value="'+esc(book.id)+'" '+(book.id===plan?.book?'selected':'')+'>'+esc(book.name)+' · '+book.count+' 词</option>').join('')+'</optgroup>'
  const otherPlans=books.filter(book=>book.id!==plan?.book&&state.plans?.[book.id])
  return '<div class="editionHead"><span class="submark">DAILY ROUTE</span><h1>词汇学习计划</h1><p class="lede">按词本安排每天的新词。错词和到期词可以在「复习与听写」单独练。</p></div>'+
   '<div class="catalogueGrid"><section class="panel"><h2>设定学习节奏</h2><form class="stack" id="plan-build">'+
   '<label>计划词本<select name="book" required>'+group('高频词本',true)+group('考试词本',false)+'</select></label>'+
   '<label>每天新词<input name="quota" type="number" min="1" max="60" step="1" inputmode="numeric" required value="'+(validQuota(plan?.quota)?plan.quota:10)+'" aria-describedby="quota-tip"><small id="quota-tip">可填写 1–60 个。时间紧，也可以只学 1 个。</small></label>'+
   '<label class="scheduleDays">学习日<select name="weekdays"><option value="no">每天</option><option value="yes" '+(plan?.weekdays?'selected':'')+'>周一至周五</option></select></label>'+
   '<button class="primary" '+(!books.length||loading?'disabled':'')+'>保存计划</button></form>'+
   (otherPlans.length?'<h3>继续其他词本</h3><div class="actions">'+otherPlans.map(book=>choice(esc(book.name),'resume',book.id)).join('')+'</div>':'')+(error?'<p class="bad">'+esc(error)+'</p>':'')+'</section>'+
   '<section class="panel planToday"><div class="spread"><div><span class="submark">今日词汇</span><h2>'+esc(plan?name(plan):'选定词本后开始')+'</h2></div>'+(plan?'<span class="pill">'+plan.offset+' / '+words.length+' 词</span>':'')+'</div>'+
   (plan?'<progress aria-label="词本计划进度" value="'+plan.offset+'" max="'+Math.max(words.length,1)+'"></progress><p>还需 '+lessons+' 个学习日'+(date?' · 预计 '+esc(date)+' 完成':' · 全部词条已走完一轮')+'</p>'+
   '<small>漏学后可以从上次进度继续。这里预计的是首轮学完日期，掌握状态由复习结果记录。</small>'+
   (frozen&&frozen!==Math.min(plan.quota,left)?'<p class="quiet-text">已生成的 '+frozen+' 个词保留，新的每日词量从下一批生效。</p>':'')+
   (rest&&!done?'<p class="quiet-text">今天是计划休息日，可复习旧词。</p>':todays.length?'<div class="dailyWords">'+todays.map(word=>'<span lang="en">'+esc(word)+'</span>').join('')+'</div>':'')+
   ((todays.length&&!rest||done)&&!loading?'<div class="actions">'+(seen<todays.length?choice(seen?(packet.day!==today?'继续上次练习':'继续练习')+' · '+seen+'/'+todays.length:'练当天的词','practice'):'<span class="pill">本轮已练 '+seen+'/'+todays.length+'</span>')+choice('看例句和释义','export','preview')+choice('导出 A4 PDF','export','pdf')+choice('导出听写音频','export','wav')+
     (!done?choice('标记学完并加入生词本','complete'):'<span class="pill">今天已打卡</span>')+'</div>':loading?'<p>正在核对当天的释义…</p>':''):'<p class="quiet-text">计划会显示每天的词、预计完成日期，以及当天的讲义和音频。</p>')+
   '<div class="planDue"><p>近 7 天学习 '+studyDays()+'/7 天 · 到期待复习 '+due+' 个</p>'+(due?choice('复习 '+Math.min(due,5)+' 个到期词','due'):'')+'<label class="quietToggle"><input type="checkbox" data-practice-quiet '+(state.practiceQuiet?'checked':'')+'>专注复习（只手动播音）</label></div></section></div>'
 }
 async function submit(fields){
  if(loading)return
  const book=fields.get('book'), quota=Number(fields.get('quota')), weekdays=fields.get('weekdays')==='yes'
  if(!books.some(item=>item.id===book)||!validQuota(quota))return
  await activate(book,{quota,weekdays})
 }
 async function activate(book,settings){
  loading=true;render()
  try{
   const chosen=await loadWordbook(book)
   save(state=>{
    state.plans ||= {}
    if(state.plan)state.plans[state.plan.book]=state.plan
    const saved=state.plans[book]
    if(!saved&&!settings)throw new Error('请先保存这个词本的计划。')
    state.plan={...(saved||{book,start:localDay(),offset:0,last:'',today:null}),...settings}
    delete state.plans[book]
   })
   words=chosen;notice('学习计划已保存在本机。')
  }catch(e){notice(e.message)}
  finally{loading=false;render()}
 }
 async function todayWords(plan){
  const today=localDay()
  if(plan.today?.day===today)return plan.today.entries
  if(plan.weekdays&&[0,6].includes(new Date().getDay()))throw new Error('今天是计划休息日。')
  const carried=packetFor(plan,today)
  if(carried){save(state=>{state.plan.today={...carried,day:today}});return carried.entries}
  const wordsToday=rows(plan)
  if(!wordsToday.length)throw new Error('这个词本的计划已完成。')
  const entries=(await Promise.all(wordsToday.map(async word=>[word,(await definitionFor(word))[0]]))).filter(([,zh])=>zh)
  if(entries.length!==wordsToday.length)throw new Error('有词条的释义未能加载，稍后可重试生成。')
  save(state=>{state.plan.today={day:today,entries,count:wordsToday.length}})
  return entries
 }
 async function act(which,mode){
  const plan=current().plan
  if(loading)return
  if(which==='due')return reviewDue()
  if(which==='resume'&&current().plans?.[mode])return activate(mode)
  if(!plan)return
  loading=true;render()
  try{
   const entries=await todayWords(plan), today=localDay()
   if(which==='export'){
    sessionStorage.setItem(handoffKey,JSON.stringify({title:name(plan)+' · '+today,action:mode,entries}))
    location.assign('workshop.html?daily='+encodeURIComponent(mode))
   }
   if(which==='complete'&&plan.last!==today){
    addWords(plan.book,name(plan),entries,today)
    save(state=>{if(state.plan.last!==today){state.plan.offset=Math.min(words.length,state.plan.offset+(state.plan.today?.count||entries.length));state.plan.last=today}})
    notice('已记录今天的学习进度并加入 '+entries.length+' 个词。')
   }
   if(which==='practice'){addWords(plan.book,name(plan),entries,today);practice()}
  }catch(e){notice(e.message||'本次操作未完成。')}
  finally{loading=false;render()}
 }
 return {html,open,submit,act}
}

