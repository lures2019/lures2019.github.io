export const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char])
export const normalized = value => String(value ?? '').toLowerCase().replace(/[’]/g, "'").replace(/[^a-z0-9']+/g, ' ').trim()
export const clock = value => !Number.isFinite(value) || value < 0 ? '0:00' : Math.floor(value / 60) + ':' + String(Math.floor(value % 60)).padStart(2, '0')
export const safeLink = value => {
  try { const url = new URL(value); return url.protocol === 'https:' ? escape(url.href) : '' } catch { return '' }
}
export function localDay(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((v, i) => String(v).padStart(i ? 2 : 4, '0')).join('-')
}
export function dayOffset(offset, now = new Date()) {
  const date = new Date(now)
  date.setDate(date.getDate() + offset)
  return localDay(date)
}
const stamp = value => value.replace(',', '.').split(':').reduce((sum, n) => sum * 60 + Number(n), 0)
export function parseTimed(input, lang) {
  const lines = input.replace(/^\uFEFF/, '').replace(/\r/g, '').split('\n')
  const cues = []
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^\s*((?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3})\s+-->\s+((?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3})/)
    if (!match) continue
    const start = stamp(match[1])
    const end = stamp(match[2])
    if (end <= start) continue
    const text = []
    while (i + 1 < lines.length && lines[i + 1].trim() && !lines[i + 1].includes(' --> ')) {
      const next = lines[++i].replace(/<[^>]*>/g, '').trim()
      if (next) text.push(next.replace(/&(?:amp|lt|gt|quot|nbsp|#39);/g, value => ({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&nbsp;':' ','&#39;':"'"})[value]))
    }
    const en = lang === 'zh' ? '' : text.filter(line => lang === 'en' || /[a-z]/i.test(line) && !/[\u3400-\u9fff]/.test(line)).join(' ')
    const zh = lang === 'en' ? '' : text.filter(line => lang === 'zh' || /[\u3400-\u9fff]/.test(line)).join(' ')
    if (en || zh) cues.push({start, end, en, zh})
  }
  return cues.sort((a, b) => a.start - b.start || a.end - b.end)
}
export function pairTimed(en, zh) {
  if (!en.length || !zh.length) return en.length ? en : zh
  let first = 0
  return en.map(cue => {
    while (first < zh.length && zh[first].end <= cue.start) first++
    const matched = []
    for (let i = first; i < zh.length && zh[i].start < cue.end; i++) {
      if (Math.min(cue.end, zh[i].end) - Math.max(cue.start, zh[i].start) >= .05) matched.push(zh[i].zh)
    }
    return {...cue, zh: matched.join(' ') || cue.zh}
  })
}
const contractions = {
  "i'm":"i am", "you're":"you are", "we're":"we are", "they're":"they are",
  "it's":"it is", "that's":"that is", "there's":"there is", "what's":"what is",
  "can't":"can not", "cannot":"can not", "won't":"will not", "let's":"let us"
}
function spokenWords(text) {
  return normalized(text).split(' ').filter(Boolean).flatMap(word => {
    const expanded = Object.prototype.hasOwnProperty.call(contractions, word) ? contractions[word] :
      word.replace(/n't$/, ' not').replace(/'ll$/, ' will').replace(/'ve$/, ' have')
    return expanded.split(' ')
  })
}
export function wordFeedback(expected, spoken) {
  const reference = spokenWords(expected)
  const answer = spokenWords(spoken)
  if (!reference.length) return {score:0, words:[], extra:[]}
  const distances = Array.from({length:reference.length+1}, (_, i) => [i])
  for (let j=1;j<=answer.length;j++) distances[0][j]=j
  for (let i=1;i<=reference.length;i++) {
    for (let j=1;j<=answer.length;j++) {
      distances[i][j]=Math.min(distances[i-1][j]+1,distances[i][j-1]+1,
        distances[i-1][j-1]+Number(reference[i-1]!==answer[j-1]))
    }
  }
  const words=[], extra=[]
  let i=reference.length, j=answer.length
  const errors=distances[i][j]
  while (i || j) {
    if (i && j && distances[i][j]===distances[i-1][j-1]+Number(reference[i-1]!==answer[j-1])) {
      const word=reference[--i], heard=answer[--j]
      words.push({word, heard, status:word===heard?'match':'different'})
    } else if (i && distances[i][j]===distances[i-1][j]+1) {
      words.push({word:reference[--i], status:'missing'})
    } else extra.push(answer[--j])
  }
  return {score:Math.max(0,Math.round(100*(1-errors/reference.length))),words:words.reverse(),extra:extra.reverse()}
}
export const wordScore = (expected, spoken) => wordFeedback(expected, spoken).score

export function listeningBlanks(sentence, mode) {
  const tokens = sentence.split(/(\s+)/).filter(Boolean)
  const eligible = tokens.flatMap((text, index) => /^[a-z]+$/i.test(text) ? [{text,index}] : [])
  const selected = mode === 'gap' ? [...eligible].sort((a,b) => b.text.length - a.text.length).slice(0,1) : eligible
  const answers = selected.map(token => token.text)
  const positions = new Map(selected.map((token,index) => [token.index,index]))
  return {answers, tokens:tokens.map((text,index) => ({text, blank:positions.get(index)}))}
}
export function wordTokens(sentence) {
  let start = 0
  return String(sentence || '').split(/([a-zA-Z]+(?:['’\-][a-zA-Z]+)*)/g).map((text,index) => {
    const token = {text,start,word:index % 2 === 1}
    start += text.length
    return token
  })
}
