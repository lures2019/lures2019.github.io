import {escape as esc, localDay} from './core.js?v=1.5.0'
import {lookup} from './workshop-words.js?v=2.1.0'

const general='https://www.newgeneralservicelist.com/'
const books=[['ngsl','通用高频词 NGSL','new-general-service-list'],['ngsl1','通用高频前 1000','new-general-service-list'],['spoken','口语高频 NGSL-S','ngsl-spoken'],['nawl','学术高频 NAWL','new-academic-word-list'],['tsl','托业高频 TSL','toeic-service-list'],['bsl','商务高频 BSL','business-service-list'],['zk','中考'],['gk','高考'],['cet4','大学英语四级'],['cet6','大学英语六级'],['ky','考研英语'],['ielts','雅思'],['toefl','托福'],['gre','GRE']]
const path='./review-wordbook-'
const title=id=>books.find(row=>row[0]===id)?.[1]||'词本'
const btn=(text,action,val='',disabled=false)=>'<button type="button" data-action="shelf-'+action+'" data-value="'+esc(val)+'" '+(disabled?'disabled':'')+'>'+text+'</button>'
const isChinese=text=>/[\u3400-\u9fff]/.test(text)
const commonOrder=info=>Array.isArray(info?.[1])?info[1].filter(value=>typeof value==='string'&&isChinese(value)):[]
const clean=text=>text.replace(/^\s*\[(?:[a-z. ]+)\]\s*/i,'').replace(/^\s*(?:n|adj|v|vt|vi|adv|prep|pron|conj|det|num)\.\s*/i,'').trim()
const ink=d=>[...new Set(commonOrder(d).map(clean).filter(isChinese))]
const coreMeanings={the:'定冠词',be:'是；在',and:'和；并且',of:'……的',to:'到；向',a:'一个；一',in:'在……里面',have:'有',it:'它',you:'你；你们',he:'他',for:'给；为了',they:'他们；她们',not:'不；没有',that:'那个',we:'我们',on:'在……上面',with:'和……一起',do:'做',as:'作为',can:'能；会',at:'在',this:'这个',but:'但是',from:'从；来自',say:'说',will:'将；会',or:'或；或者',she:'她',one:'一；一个'}
const pageSize=28
async function read(part){
 const got=await fetch(path+part+'.json?v=2.1.0')
 if(!got.ok)throw new Error('词本暂时无法读取。')
 return got.json()
}
export async function vocabularyBooks(){const {counts}=await read('index');return books.filter(([id])=>Number.isInteger(counts[id])).map(([id,name,source])=>({id,name,count:counts[id],frequency:!!source}))}
export const loadWordbook=id=>{if(!books.some(row=>row[0]===id))throw new Error('找不到这个词本。');return read(id)}
export const definitionFor=async word=>[...new Set([coreMeanings[word],...ink(await lookup(word))].filter(Boolean))]
export function createShelf({write,render,notice}){
 let book='ngsl1', table={}, words=[], search='', picked='', meanings=[], ipa='', page=0, bad='', busy=false, revision='', stamp=0
 const cache=new Map()
 const selected=new Map()
 const rows=()=>search?words.filter(word=>word.includes(search)):words
 const onpage=()=>rows().slice(page*pageSize,(page+1)*pageSize)
 async function open(id=book){
  const elected=++stamp
  if(id!==book){book=id;search='';page=0;picked='';selected.clear()}
  bad=''
  try{
   if(!Object.keys(table).length){const index=await read('index');table=index.counts;revision=index.revision;if(!table[book])book='cet4'}
   if(!cache.has(book)){const target=book;cache.set(target,read(target).catch(error=>{cache.delete(target);throw error}))}
   const data=await cache.get(book)
   if(elected!==stamp)return
   words=data
  }catch(error){if(elected===stamp)bad=error.message}
  render()
 }
 async function inspect(word){
  picked=word
  meanings=[];ipa=''
  render()
  const data=await lookup(word)
  if(picked!==word)return
  ipa=String(data?.[0]||'').replace(/[‘'’]/g,'ˈ').replace(/ә/g,'ə').replace(/:/g,'ː');meanings=[...new Set([coreMeanings[word],...ink(data)].filter(Boolean))]
  render()
 }
 function tip(){
  const link=books.find(row=>row[0]===book)?.[2]
  return '<p class="quiet-text">'+(link?'词序取自 NGSL Project，释义用 ECDICT 核对。 词表许可 CC BY-SA 4.0。 <a href="'+general+link+'" target="_blank" rel="noopener noreferrer">项目和版本</a> ':'按 ECDICT 的考试标签整理。 '+(revision?'<a href="https://github.com/skywind3000/ECDICT/tree/'+esc(revision)+'" target="_blank" rel="noopener noreferrer">查看词本版本</a> ':''))+'点击词条可选择要练的具体义项。</p>'
 }
 function html(){
  const data=rows(), list=onpage(), max=Math.max(1,Math.ceil(data.length/pageSize))
  const group=(name,frequency)=>'<p class="shelfGroup">'+name+'</p>'+books.filter(([id,,source])=>Number.isInteger(table[id])&&!!source===frequency).map(([id,name])=>
   '<button type="button" data-action="shelf-open" data-value="'+id+'" aria-pressed="'+(id===book)+'">'+name+' <small>'+table[id]+'</small></button>').join('')
  const preview=picked?'<div class="wordInspect"><h2 lang="en">'+esc(picked)+'</h2>'+(ipa?'<p class="quiet-text">/'+esc(ipa)+'/</p>':'')+
   (meanings.length?'<p>选择要练的义项</p>'+meanings.map((meaning,i)=>btn(esc(meaning),'sense',String(i),busy)).join(''):'<p class="quiet-text">正在读取释义，或该词的释义暂缺。</p>')+'</div>':
   '<div class="wordInspect"><h2>词条预览</h2><p class="quiet-text">点开一个词，可以核对音标和义项。</p></div>'
  return '<div class="editionHead"><span class="submark">LEXICON</span><h1>词本航图</h1>'+tip()+'</div>'+
   '<div class="shelfGrid"><aside class="panel shelfTabs" aria-label="可用词本">'+group('高频词本',true)+group('考试词本',false)+'</aside>'+
   '<section class="panel shelfList"><div class="spread"><h2>'+title(book)+'</h2><span class="pill">已选 '+selected.size+'</span></div><form id="shelf-search" class="answer"><input type="search" name="query" value="'+esc(search)+'" placeholder="如 bank 或 improve" aria-label="搜索当前词本"><button>搜索</button></form>'+
   (bad?'<p class="bad">'+esc(bad)+'</p>':'')+
   '<div class="lexemes">'+list.map(word=>'<button type="button" data-action="shelf-inspect" data-value="'+esc(word)+'" lang="en" aria-pressed="'+(word===picked)+'">'+(selected.has(word)?'✓ ':'')+esc(word)+'</button>').join('')+'</div>'+
   '<div class="spread"><div class="actions">'+btn('上一页','page','prev',page<=0)+btn('下一页','page','next',page+1>=max)+'</div><span>'+String(page+1)+' / '+String(max)+'</span></div>'+
   '<div class="actions">'+btn('将所选义项加入生词本','add','selected',!selected.size||busy)+btn('本页常用释义加入生词本','add','page',!list.length||busy)+'</div></section>'+
   '<aside class="panel shelfPreview">'+preview+'</aside></div>'
 }
 async function add(mode){
  if(busy)return
  const target=book, terms=onpage(), chosen=[...selected]
  busy=true
  render()
  try{
   const entries=mode==='selected'?chosen:await Promise.all(terms.map(async word=>[word,(await definitionFor(word))[0]]))
   const valid=entries.filter(([,zh])=>Boolean(zh))
   const count=write(target,title(target),valid,localDay())
   if(book===target)selected.clear()
   notice(count?'已加入 '+count+' 条。可切换到「复习与听写」或进入训练。':'这些词已在词本里，或暂无可用中文释义。')
  }catch(error){notice(error.message||'本次加入词本未完成。')}
  finally{busy=false;render()}
 }
 function action(which,value){
  if(which==='open')open(value)
  if(which==='inspect')inspect(value)
  if(which==='page'){page+=value==='next'?1:-1;picked='';render()}
  if(which==='sense'&&meanings[Number(value)]){selected.set(picked,meanings[Number(value)]);render();notice('已选 '+picked+' · '+meanings[Number(value)])}
  if(which==='add')add(value)
 }
 function filter(value){search=value.trim().toLowerCase().slice(0,60);page=0;picked='';render()}
 return {html,open,action,filter}
}

