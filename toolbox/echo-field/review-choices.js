import {normalized} from './core.js?v=1.5.0'
import {accepts} from './review-engine.js?v=2.1.0'

const unrelated=[
 ['umbrella','雨伞'],['library','图书馆'],['tomato','番茄'],['bridge','桥梁'],['forest','森林'],
 ['blanket','毯子'],['violin','小提琴'],['elephant','大象'],['window','窗户'],['bicycle','自行车'],
 ['moon','月亮'],['bottle','瓶子'],['doctor','医生'],['calendar','日历'],['bread','面包'],
 ['desert','沙漠'],['hammer','锤子'],['notebook','笔记本'],['winter','冬季'],['island','岛屿'],
 ['purple','紫色'],['kitchen','厨房'],['garden','花园'],['diamond','钻石'],['chicken','鸡'],
 ['teacher','教师'],['compass','指南针'],['cloud','云朵'],['shoe','鞋子'],['pencil','铅笔']
].map(([en,zh])=>({en,zh}))

const han=text=>String(text||'').normalize('NFKC').replace(/[^\p{Script=Han}]/gu,'')
const spelling=text=>normalized(text).replace(/^to /,'')
const meaningParts=card=>[card.zh,...(Array.isArray(card.reviewAliases)?card.reviewAliases:[])]
 .flatMap(text=>String(text||'').replace(/（[^）]*）|\([^)]*\)/gu,'').split(/[、，,；;／/｜|。]+/u))
 .map(han).filter(Boolean)
const near=(a,b)=>a===b||a.length>1&&b.length>1&&(a.includes(b)||b.includes(a))||
 a.length===2&&b.length===2&&(a[0]===b[0]||a[1]===b[1])
const overlap=(left,right)=>left.some(a=>right.some(b=>near(a,b)))

function mixedKey(value){
 let n=7
 for(const char of value)n=(Math.imul(n,31)+char.codePointAt(0))>>>0
 return n
}

export function recallChoices(question,known=[]){
 const {card,dir,key}=question
 const english=dir==='zh-en'
 const answer=english?card.en:card.zh
 const either=meaningParts(card)
 const sameWord=known.filter(row=>spelling(row.en)===spelling(card.en))
 const synonyms=new Set(known.filter(row=>overlap(either,meaningParts(row))).map(row=>spelling(row.en)))
 const otherMeanings=english?either:[...either,...sameWord.flatMap(meaningParts)]
 const seed=mixedKey(key||card.en+'|'+dir)
 const candidates=[]
 const values=new Set([english?spelling(answer):han(answer)])
 const follow=[...unrelated.slice(seed%unrelated.length),...unrelated.slice(0,seed%unrelated.length),...known]
 for(const distractor of follow){
  const word=spelling(distractor.en), parts=meaningParts(distractor)
  const value=english?distractor.en:distractor.zh
  const signature=english?word:han(value)
  if(!signature||values.has(signature)||word===spelling(card.en)||english&&synonyms.has(word)||
    overlap(otherMeanings,parts)||accepts(card,dir,value)||candidates.some(other=>overlap(other.parts,parts)))continue
  candidates.push({value,parts})
  values.add(signature)
  if(candidates.length===3)break
 }
 const choices=candidates.map(row=>row.value)
 choices.splice(seed%(choices.length+1),0,answer)
 return choices
}