const WIDTH = 595.28
const HEIGHT = 841.89
const SCALE = 4
const serif = 'Georgia, "Noto Serif CJK SC", "Songti SC", SimSun, serif'
const sans = '"Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif'
const ink = '#18332c'
const muted = '#475b53'
const accent = '#245d4e'
const rule = '#d3dfd9'
const utf = new TextEncoder()

function write(ctx, value, x, y, font, color) {
  ctx.font = font
  ctx.fillStyle = color
  ctx.fillText(value, x, y)
}

function wrap(ctx, value, font, limit) {
  ctx.font = font
  const segments = String(value || '').match(/[A-Za-z0-9'’/-]+|./gu) || []
  const lines = []
  let line = ''
  for (const part of segments) {
    if (line && ctx.measureText(line + part).width > limit) {
      lines.push(line.trim())
      line = part.trimStart()
    } else {
      line += part
    }
  }
  if (line.trim()) lines.push(line.trim())
  return lines
}

function assetsToPdf(jpegs, width, height) {
  const parts = []
  const offsets = [0]
  let length = 0
  const append = input => {
    const bytes = typeof input === 'string' ? utf.encode(input) : input
    parts.push(bytes)
    length += bytes.byteLength
  }
  const object = (i, ...data) => {
    offsets[i] = length
    append(i + ' 0 obj\n')
    data.forEach(append)
    append('\nendobj\n')
  }
  append('%PDF-1.4\n% Echo Field\n')
  object(1, '<< /Type /Catalog /Pages 2 0 R >>')
  const pages = jpegs.map((_, i) => i * 3 + 3)
  object(2, '<< /Type /Pages /Count ' + pages.length + ' /Kids [' + pages.map(i => i+' 0 R').join(' ') + '] >>')
  jpegs.forEach((image, i) => {
    const page = pages[i], draw = page + 1, photo = page + 2
    const stream = 'q\n'+WIDTH+' 0 0 '+HEIGHT+' 0 0 cm\n/Pg Do\nQ\n'
    object(page, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+WIDTH+' '+HEIGHT+'] /Resources << /XObject << /Pg '+photo+' 0 R >> >> /Contents '+draw+' 0 R >>')
    object(draw, '<< /Length '+stream.length+' >>\nstream\n'+stream+'endstream')
    object(photo, '<< /Type /XObject /Subtype /Image /Width '+width+' /Height '+height+
      ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+image.byteLength+' >>\nstream\n', image, '\nendstream')
  })
  const xref = length
  append('xref\n0 '+offsets.length+'\n0000000000 65535 f \n')
  offsets.slice(1).forEach(offset => append(String(offset).padStart(10,'0')+' 00000 n \n'))
  append('trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n')
  return new Blob(parts, {type:'application/pdf'})
}

export async function printableVocabulary(title, entries, makeCanvas=()=>document.createElement('canvas'), options={}) {
  if (!entries.length) throw new Error('请先生成词汇表。')
  const width = Math.round(WIDTH*SCALE), height = Math.round(HEIGHT*SCALE)
  const canvas = makeCanvas()
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  ctx.scale(SCALE,SCALE)
  const sentenceFont = '13.5px '+serif
  const translationFont = '11px '+sans
  const items = entries.map(row=>{
    const meaning = wrap(ctx,row.meaning || '释义待补', '11.5px '+sans, 436)
    const sentence = wrap(ctx,row.sentence || '例句待补',sentenceFont,436)
    const translation = wrap(ctx,row.translation,translationFont,436)
    const notes = wrap(ctx,[row.difficult,row.credit].filter(Boolean).join('  ·  '),translationFont,436)
    return {row,meaning,sentence,translation,notes,height:45+15*meaning.length+17*sentence.length+15*translation.length+15*notes.length}
  })
  const pages = [[]]
  let used = 0
  for (const item of items) {
    if (used + item.height > 590 && pages.at(-1).length) {pages.push([]);used=0}
    pages.at(-1).push(item)
    used += item.height
  }
  const images = []
  const capture = async () => {
    const jpeg=await new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('无法生成 PDF 页面。')),'image/jpeg',.96))
    images.push(new Uint8Array(await jpeg.arrayBuffer()))
  }
  const practicePages=options.practice?Math.ceil(entries.length/13):0
  const pageCount=practicePages+pages.length
  if(options.practice)for(let page=0;page<practicePages;page++){
    ctx.fillStyle='#fff';ctx.fillRect(0,0,WIDTH,HEIGHT)
    ctx.fillStyle=accent;ctx.fillRect(43,39,23,4)
    write(ctx,'回声岛  /  每日听写',75,45,'700 10.5px '+sans,accent)
    const headline=wrap(ctx,title,'700 25px '+serif,509).slice(0,2)
    headline.forEach((line,i)=>write(ctx,line,43,91+i*30,'700 25px '+serif,ink))
    const y=147+(headline.length-1)*27
    write(ctx,'姓名 _______________________    日期 ________________',43,y-14,'11px '+sans,muted)
    write(ctx,'播放同日音频，按编号写下英文。参考词义、音标与例句见后页。',43,y+8,'11px '+sans,muted)
    for(const [i] of entries.slice(page*13,(page+1)*13).entries()){
      const baseline=y+47+i*43
      write(ctx,String(page*13+i+1).padStart(2,'0'),45,baseline-5,'700 10px '+sans,accent)
      ctx.strokeStyle=rule;ctx.lineWidth=.8;ctx.beginPath();ctx.moveTo(79,baseline);ctx.lineTo(550,baseline);ctx.stroke()
    }
    write(ctx,'听写页 · '+(page+1)+' / '+pageCount,43,812,'10px '+sans,muted)
    await capture()
  }
  let count = 0
  for (const [page,group] of pages.entries()) {
    ctx.fillStyle = '#fff'
    ctx.fillRect(0,0,WIDTH,HEIGHT)
    ctx.fillStyle = accent
    ctx.fillRect(43,39,23,4)
    write(ctx,options.practice?'回声岛  /  参考答案与例句':'回声岛  /  词汇讲义',75,45,'700 10.5px '+sans,accent)
    const heading=wrap(ctx,title,'700 28px '+serif,509).slice(0,2)
    heading.forEach((line,i)=>write(ctx,line,43,92+i*30,'700 28px '+serif,ink))
    const metaY=111+(heading.length-1)*30
    write(ctx,entries.length+' 词',43,metaY,'11px '+sans,muted)
    write(ctx,'姓名 ____________________    日期 ______________',270,metaY,'10.5px '+sans,muted)
    ctx.strokeStyle=accent
    ctx.lineWidth=1.1
    ctx.beginPath();ctx.moveTo(43,metaY+13);ctx.lineTo(552,metaY+13);ctx.stroke()
    let y=155+(heading.length-1)*28
    for(const {row,meaning,sentence,translation,notes,height:rowHeight} of group) {
      count += 1
      write(ctx,String(count).padStart(2,'0'),44,y+1,'700 10px '+sans,accent)
      const wordFont = '700 20px '+serif
      write(ctx,row.word,77,y+2,wordFont,ink)
      const right = Math.min(465,77+ctx.measureText(row.word).width+13)
      ctx.font='12px '+sans
      if(row.ipa){
        ctx.fillStyle=muted
        ctx.fillText('/'+row.ipa+'/',right,y+1,552-right)
      }
      let baseline=y+22
      for(const line of meaning){write(ctx,line,78,baseline,'11.5px '+sans,ink);baseline+=15}
      for(const line of sentence){write(ctx,line,78,baseline+2,sentenceFont,ink);baseline+=17}
      for(const line of translation){write(ctx,line,78,baseline,translationFont,muted);baseline+=15}
      for(const line of notes){write(ctx,line,78,baseline,translationFont,accent);baseline+=15}
      ctx.strokeStyle = rule
      ctx.lineWidth = .7
      ctx.beginPath();ctx.moveTo(77,y+rowHeight-16);ctx.lineTo(552,y+rowHeight-16);ctx.stroke()
      y+=rowHeight
    }
    ctx.strokeStyle=rule
    ctx.beginPath();ctx.moveTo(43,793);ctx.lineTo(552,793);ctx.stroke()
    write(ctx,'回声岛 · 英语词汇',43,812,'10px '+sans,muted)
    ctx.textAlign='right'
    write(ctx,(practicePages+page+1)+' / '+pageCount,552,812,'700 10px '+sans,accent)
    ctx.textAlign='left'
    await capture()
  }
  return assetsToPdf(images,width,height)
}
