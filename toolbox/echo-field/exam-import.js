import {parseTimed, pairTimed} from './core.js?v=1.5.0'

const audioExt = /\.(?:mp3|m4a|aac|wav|ogg|opus|flac|webm|mp4)$/i
const subtitleExt = /\.(?:srt|vtt)$/i
const subtitleLanguage = /(?:[._ -])((?:zh(?:-cn)?|chs|中文)|(?:en(?:-us)?|eng|英文)|(?:bilingual|双语|auto))$/i
const keyOf = name => name.normalize('NFKC').toLowerCase().trim()

export function matchExamFiles(files) {
  const tracks = [], subtitles = new Map()
  for (const file of files) {
    if (audioExt.test(file.name)) {
      tracks.push(file)
      continue
    }
    if (!subtitleExt.test(file.name)) continue
    const stem=file.name.replace(subtitleExt,'')
    const marker=stem.match(subtitleLanguage)
    const key=keyOf(marker ? stem.slice(0,marker.index) : stem)
    const lang=marker?.[1].toLowerCase() || ''
    const type=/^(zh|chs|中文)/.test(lang) ? 'zh' : /^(en|英文)/.test(lang) ? 'en' : lang==='auto' ? 'auto' : 'both'
    if (!subtitles.has(key)) subtitles.set(key,{})
    const index=subtitles.get(key)
    index[type]=Object.prototype.hasOwnProperty.call(index,type) ? null : file
  }
  const counts = new Map()
  for (const file of tracks) {
    const key=keyOf(file.name.replace(audioExt,''))
    counts.set(key,(counts.get(key)||0)+1)
  }
  return tracks.map(file=>{
    const title=file.name.replace(audioExt,'').normalize('NFKC')
    const key=keyOf(title)
    const matches=counts.get(key)===1 ? subtitles.get(key) || {} : {}
    const automatic=!matches.both && !(matches.en && matches.zh) && Boolean(matches.auto)
    return {file,title,english:automatic?matches.auto:matches.both || matches.en,chinese:automatic?null:matches.zh,automatic}
  })
}

export function examMetadata(title, board) {
  const date=title.match(/(?:^|\D)((?:19|20)\d{2})(?:[.\s_年-]*(0?[1-9]|1[0-2])(?=月|[^0-9]|$))?(?!\d)/)
  const suite=title.match(/第\s*(\d{1,2}|[一二三四五六七八九十]+)\s*套|(?:test|set|tpo)[ _.-]*(\d{1,2})(?!\d)/i)
  const part=title.match(/(?:part|section)[ _.-]*([1-4])(?!\d)/i)
  let group=''
  if (board==='ielts' && part) group='part'+part[1]
  if (board==='toefl') {
    if (/lecture|讲座/i.test(title)) group='lecture'
    else if (/conversation|对话/i.test(title)) group='conversation'
    else if (/announcement|通知/i.test(title)) group='announcement'
  }
  return {year:date?.[1] || '',month:date?.[2] ? String(Number(date[2])) : '',
    number:suite?.[0] || '',group}
}

export async function readExamSubtitles(english, chinese) {
  if ([english,chinese].some(file=>file?.size>5*1024*1024)) throw Error('每个字幕文件需小于 5 MB。')
  const first=english?.size ? parseTimed(await english.text(),chinese?.size?'en':'auto') : []
  const second=chinese?.size ? parseTimed(await chinese.text(),'zh') : []
  const cues=pairTimed(first,second)
  if ((english?.size || chinese?.size) && !cues.length) throw Error('无法读取字幕时间轴。')
  return cues
}
