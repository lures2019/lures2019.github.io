import {lookup} from './workshop-words.js?v=2.1.0'

const partsOfSpeech=new Map(Object.entries({
 n:'名词',v:'动词',vt:'及物动词',vi:'不及物动词',adj:'形容词',adv:'副词',
 pron:'代词',prep:'介词',conj:'连词',interj:'感叹词',int:'感叹词',det:'限定词',art:'冠词',
 num:'数词',abbr:'缩略语',aux:'助动词',phr:'短语',a:'形容词',ad:'副词',
}))
const tags=/^((?:[a-z]{1,6}\.)+(?:\s*(?:&|\/)\s*(?:[a-z]{1,6}\.)+)*)\s*/i
const coreForms=Object.freeze({the:['art'],a:['art'],an:['art'],be:['v'],and:['conj'],or:['conj'],of:['prep'],this:['det','pron']})
const cleanMandarin=text=>String(text||'').replace(/（[^）]*）|\([^)]*\)/g,'')
 .split(/[、,，;；\/｜|]/u).map(part=>part.replace(/[^\p{Script=Han}]/gu,'')).filter(Boolean)
function normalizeIPA(raw){
 return String(raw||'').trim().replace(/^\[|\]$/g,'').replace(/^\/|\/$/g,'')
  .replaceAll('ә','ə').replace(/[‘’']/g,'ˈ').replaceAll(':','ː')
  .replace(/ai/g,'aɪ').replace(/au/g,'aʊ').replace(/ei/g,'eɪ')
}
const partTokens=label=>(label?.match(/[a-z]+/gi)||[]).map(token=>token.toLowerCase())
export function describeWord(card,record){
 const ipa=normalizeIPA(record?.[0])
 const definitions=(Array.isArray(record?.[1])?record[1]:[]).flatMap(raw=>{
  const label=raw.match(tags)
  const matched=partTokens(label?.[1]).filter(pos=>partsOfSpeech.has(pos))
  const text=raw.slice(label?.[0].length||0).trim()
  return text&&matched.length?[{tags:matched,text}]:[]
 })
 const own=cleanMandarin(card.zh)
 const specific=definitions.filter(line=>cleanMandarin(line.text).some(term=>own.some(sense=>term===sense)))
 const selected=specific.length?specific:definitions
 const key=card.en.toLowerCase()
 const special=Object.prototype.hasOwnProperty.call(coreForms,key)?coreForms[key]:[]
 const resultTags=[...new Set([...(special||[]),...selected.flatMap(row=>row.tags)])].map(pos=>{
  const code=pos==='a'?'adj':pos==='ad'?'adv':pos
  return code+'. '+partsOfSpeech.get(pos)
 })
 return {ipa,pos:[...new Set(resultTags)]}
}
export async function detailsFor(card){return describeWord(card,await lookup(card.en))}
