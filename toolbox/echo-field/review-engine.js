import {dayOffset,localDay,normalized} from './core.js?v=1.5.0'

export const intervals=[1,2,4,7,15,30,60]
export const newQuest = () => ({avatar:'',name:'',skin:'natural',coins:0,unlocked:1,characters:[],skins:[],inventory:{tonic:2,shield:1,blade:1,hint:1},weak:{},mastered:{},weekly:{},dialogs:{},wins:0,best:0,sound:true,last:null})
export function profileKey() {
  try {
    const active=JSON.parse(localStorage.getItem('echo-field.profiles.v1'))?.active
    return 'echo-field.v1'+(active && active!=='owner'?'.'+active:'')
  } catch {return 'echo-field.v1'}
}
export function readProfile(key=profileKey()) {
  try {
    const value=JSON.parse(localStorage.getItem(key)||'{}') || {}
    return {...value,books:Array.isArray(value.books)?value.books:[],events:value.events||{},reviewQuest:{...newQuest(),...value.reviewQuest}}
  } catch {return {books:[],events:{},reviewQuest:newQuest()}}
}
export function saveProfile(key, edit) {
  const profile=readProfile(key)
  edit(profile)
  localStorage.setItem(key,JSON.stringify(profile))
  return profile
}
export function allCards(profile) {
  const entries=new Map()
  for(const book of profile.books) for(const item of book.items || []) {
    if (!item?.id || !item.en?.trim() || !item.zh?.trim()) continue
    const key=book.id+'|'+normalized(item.en)+'|'+item.zh.trim().toLowerCase()
    if (!entries.has(key)) entries.set(key,{...item,book:book.name,bookId:book.id})
  }
  return [...entries.values()]
}
const trimEn = text => normalized(text).replace(/^to /,'')
const trimZh = text => String(text||'').toLowerCase().normalize('NFKC').replace(/[\p{P}\p{Z}]/gu,'').replace(/^\s*|\s*$/g,'')
export function accepts(card,mode,answer) {
  const english=mode!=='en-zh'
  const tidy=english?trimEn:trimZh
  const value=tidy(answer)
  if(!value)return false
  const alternate=!english&&Array.isArray(card.reviewAliases)?card.reviewAliases.filter(text=>typeof text==='string'):[]
  const raw=[...(english?card.en:card.zh).split(/[、，,；;\/｜|]+/),...alternate].map(part=>part.replace(/^(?:n|adj|v|vi|vt|adv)\.\s*/i,''))
  const variants=(english?raw:raw.flatMap(part=>[part,part.replace(/（[^）]*）|\([^)]*\)/g,'')])).map(tidy).filter(Boolean)
  return value===tidy(english?card.en:card.zh) || variants.includes(value)
}
export const weekStart = (date=new Date()) => dayOffset(-((date.getDay()+6)%7),date)
export const weekIndex = date => Math.floor(Date.parse(weekStart(date)+'T00:00:00Z')/604800000)
export function weeklyCards(cards,date=new Date()) {
  const start=weekStart(date), end=localDay(date)
  return cards.filter(card=>typeof card.added==='string' && card.added>=start && card.added<=end)
}
export function orderCards(cards,weak={}) {
  return cards.slice().sort((a,b)=>(weak[b.id]?.count||0)-(weak[a.id]?.count||0) ||
    (a.due||'').localeCompare(b.due||'') || a.en.localeCompare(b.en))
}
export function questions(cards,mode,offset=0) {
  if(mode==='dictation')return cards.map(card=>({card,dir:'dictation',key:card.id+':dictation'}))
  const first=cards.map((card,i)=>question(card,(i+offset)%2?'en-zh':'zh-en'))
  return [...first,...first.map(q=>question(q.card,q.dir==='en-zh'?'zh-en':'en-zh'))]
}
function question(card,dir){return {card,dir,key:card.id+':'+dir}}
export function gradeWord(profile,q,correct,repeat=false) {
  const quest=profile.reviewQuest, today=localDay()
  const day=profile.events[today] || {seconds:0,xp:0,attempts:0,goal:profile.goal || 12}
  day.attempts=(day.attempts||0)+1
  const target=profile.books.flatMap(book=>book.items||[]).find(item=>item.id===q.card.id)
  if(correct){
    if(!repeat){
      const prior=quest.mastered[q.card.id]
      const direction=q.dir==='dictation'?'en':q.dir==='en-zh'?'zh':'en'
      quest.mastered[q.card.id]={...prior,[direction]:true}
      if(!prior?.[direction]) day.xp=(day.xp||0)+4
      quest.coins+=1
    }
    const wrong=quest.weak[q.card.id]
    if(wrong?.pending){
      const dirs=(wrong.dirs||[wrong.dir]).filter(dir=>dir!==q.dir)
      wrong.dirs=dirs
      wrong.pending=dirs.length>0
    }
  } else {
    const prior=quest.weak[q.card.id]
    const dirs=prior?.pending?(prior.dirs||[prior.dir]):[]
    quest.weak[q.card.id]={count:(prior?.count||0)+1,date:today,dir:q.dir,pending:true,dirs:[...new Set([...dirs,q.dir])]}
  }
  if(target){
    target.reviews=(target.reviews||0)+1
    if(q.dir==='dictation')target.dictate=(target.dictate||0)+1
    if(!correct){target.interval=0;target.due=today}
    if(correct && quest.weak[q.card.id]?.pending)target.due=today
    else if(correct && (!target.due || target.due<=today)){
      target.interval=intervals.find(days=>days>(target.interval||0)) || intervals[intervals.length-1]
      target.due=dayOffset(target.interval)
    }
  }
  profile.events[today]=day
}
export function growth(profile) {
  const minutes=Math.floor(Object.values(profile.events).reduce((sum,day)=>sum+(Number(day?.seconds)||0),0)/60)
  const words=new Set(allCards(profile).filter(card=>profile.reviewQuest.mastered[card.id]?.en && profile.reviewQuest.mastered[card.id]?.zh)
   .map(card=>normalized(card.en)+'|'+trimZh(card.zh))).size
  const gate=[[0,0],[10,3],[30,10],[90,25],[180,55]]
  const level=gate.filter(([min,known])=>minutes>=min && words>=known).length
  return {level,minutes,words,next:gate[level]||null}
}

