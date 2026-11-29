import {escape as esc, clock} from './core.js?v=1.5.0'

function stamp(value) {
  const time = Math.round(value * 1000)
  const pad = (n, places = 2) => String(n).padStart(places, '0')
  return pad(Math.floor(time / 3600000)) + ':' + pad(Math.floor(time / 60000) % 60) + ':' +
    pad(Math.floor(time / 1000) % 60) + ',' + pad(time % 1000, 3)
}

export const srtText = rows => rows.map((row, index) =>
  [index + 1, stamp(row.start) + ' --> ' + stamp(row.end), row.en, row.zh].filter(Boolean).join('\n')
).join('\n\n') + '\n'

export function editSubtitles(host, input, settings) {
  const rows = input.map(row => ({...row}))
  if (!rows.length) rows.push({start: settings.position || 0, end: (settings.position || 0) + 4, en:'', zh:''})
  let selected = Math.max(0, rows.findIndex(row => row.end > settings.position))
  let filter = ''
  host.innerHTML = '<div class="caption-editor"><div class="ce-list"><label class="field">定位字幕<input type="search" id="ce-search" placeholder="搜英文或中文"></label><div id="ce-lines"></div></div><div id="ce-detail"></div></div>'
  const $ = key => host.querySelector(key)
  const lines = $('#ce-lines')
  const detail = $('#ce-detail')
  function showLines() {
    const start = Math.max(0, selected - 12)
    const matching = filter ? rows.map((row,i)=>[row,i]).filter(([r])=>(r.en+' '+r.zh).toLowerCase().includes(filter)).slice(0,80) :
      rows.slice(start,start + 29).map((row,i)=>[row,i+start])
    lines.innerHTML = matching.map(([row,i])=>'<button type="button" data-ce-row="'+i+'" aria-pressed="'+(i===selected)+'"><time>'+clock(row.start)+'</time> <span>'+esc(row.en || row.zh || '新增字幕')+'</span></button>').join('') || '<p>当前搜索没有匹配。</p>'
  }
  function showRow(focus) {
    const row = rows[selected]
    detail.innerHTML = '<div class="actions"><button type="button" class="btn outline" data-ce-act="prev" '+(selected===0?'disabled':'')+'>上一句</button><button type="button" class="btn outline" data-ce-act="next" '+(selected===rows.length-1?'disabled':'')+'>下一句</button><button type="button" class="btn outline" data-ce-act="listen">试听本句</button><span>'+ (selected+1)+' / '+rows.length+'</span></div>'+
      '<div class="ce-times"><label class="field">起点（秒）<input type="number" min="0" step="0.001" inputmode="decimal" data-ce-field="start" value="'+row.start+'"></label><label class="field">终点（秒）<input type="number" min="0" step="0.001" inputmode="decimal" data-ce-field="end" value="'+row.end+'"></label></div>'+
      '<label class="field">英文原文<textarea data-ce-field="en" rows="3" lang="en" maxlength="2000">'+esc(row.en)+'</textarea></label>'+
      '<label class="field">中文译文<textarea data-ce-field="zh" rows="3" maxlength="2000">'+esc(row.zh)+'</textarea></label>'+
      '<div class="actions"><button type="button" class="btn outline" data-ce-act="insert">插入一句</button><button type="button" class="btn outline" data-ce-act="remove" '+(rows.length<2?'disabled':'')+'>删除本句</button></div>'+
      '<div class="actions ce-save"><button type="button" class="btn primary" data-ce-act="save">保存到本机</button>'+(settings.cloud?'<button type="button" class="btn outline" data-ce-act="cloud">保存到私仓</button>':'')+'<button type="button" class="btn quiet" data-ce-act="export">导出 SRT</button></div>'+
      '<p id="ce-result" role="status"></p>'
    if (focus) $('[data-ce-field="en"]').focus()
    showLines()
  }
  const status = message => { const here = $('#ce-result'); if (here) here.textContent = message }
  host.oninput = event => {
    if (event.target.id === 'ce-search') { filter=event.target.value.trim().toLowerCase(); showLines(); return }
    const field=event.target.dataset.ceField
    if (field) rows[selected][field]=event.target.type==='number' ? event.target.valueAsNumber : event.target.value
  }
  host.onclick = async event => {
    const button=event.target.closest('button')
    if (!button) return
    const action=button.dataset.ceAct
    if (button.dataset.ceRow !== undefined) { selected=Number(button.dataset.ceRow); showRow(true); return }
    if (action === 'prev' || action === 'next') { selected+=action==='next'?1:-1; showRow(true); return }
    if (action === 'listen') { const row=rows[selected]; if (row.end>row.start) settings.play(row); else status('请先检查这句的起止时间。'); return }
    if (action === 'insert') {
      const prior=rows[selected]
      const next=rows[selected+1]
      const start=Number.isFinite(prior.end)?prior.end:0
      rows.splice(++selected,0,{start,end:next?.start>start?Math.min(start+4,next.start):start+4,en:'',zh:''})
      showRow(true)
      return
    }
    if (action === 'remove') { rows.splice(selected,1); selected=Math.min(selected,rows.length-1); showRow(true); return }
    if (!['save','cloud','export'].includes(action)) return
    const normalized=rows.map(row=>({...row,en:row.en.trim().replace(/\s+/g,' '),zh:row.zh.trim().replace(/\s+/g,' ')}))
    const invalid=normalized.findIndex(row=>!Number.isFinite(row.start) || row.start<0 || !(row.end>row.start) || !(row.en || row.zh))
    if (invalid!==-1) {selected=invalid; showRow(true);status('请补充文字并检查这一句的起止时间。');return}
    normalized.sort((a,b)=>a.start-b.start)
    button.disabled=true
    try { status(await settings.save(normalized, action)) } catch (error) { status(error.message || '保存未完成，请重试。') }
    finally { button.disabled=false }
  }
  showRow(false)
}

