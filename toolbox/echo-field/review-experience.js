import {escape as esc} from './core.js?v=1.5.0'

const click=(label,key,value='',extended='')=>'<button type="button" data-action="'+key+'" data-value="'+esc(value)+'" '+extended+'>'+label+'</button>'

const navPad=()=>'<div class="movePad" aria-label="场景移动">'+
  ['up','left','down','right'].map((v,i)=>'<button type="button" class="pad-'+v+'" data-move="'+v+'" aria-label="'+['向前','向左','向后','向右'][i]+'">'+['▲','◀','▼','▶'][i]+'</button>').join('')+'</div>'
const minimap=()=>'<div class="minimap" role="group" aria-label="航线地图"><span class="map-grid"></span>'+[
 ['one','keeper','港口向导'],['two','smith','船长'],['three','scribe','档案馆'],['gate','portal','出航传送门']
 ].map(([place,id,name])=>click('', 'approach',id,'class="map-node '+place+'" aria-label="导航到'+name+'" title="'+name+'"')).join('')+'<i data-map-player></i></div>'

export function worldFrame({scene,title,people,battle,phase}){
 const markers=people?.map(p=>'<button type="button" data-marker="'+p.id+'" data-action="approach" data-value="'+p.id+'">'+esc(p.name)+'</button>').join('')||''
 return '<section class="worldFrame '+(battle?'battleFrame':'lobbyFrame')+'"><div class="worldTitle"><span class="submark">'+(battle?'实战演习':'探索营地')+'</span>'+
  '<h2>'+esc(title||scene.name)+'</h2><small>'+esc(scene.detail||'')+'</small></div><div class="worldSurface" data-scene>'+
  '<p class="sceneLoader" role="status">正在进入 3D 场景…</p><div class="worldMarkers">'+markers+'</div></div>'+
  '<div class="worldOverlay">'+(people?minimap():'<span class="rangeReadout" data-range>锁定距离</span>')+click('复位视角','reset-view','','class="resetView"')+
  '<div class="gameControls">'+navPad()+(battle?'<div class="attackStrip" aria-label="战斗动作">'+
    click('<b>旋斩</b><small>近战 · Q</small>','attack','sweep')+click('<b>潮汐术</b><small>远程 · E</small>','attack','cast')+
    click('<b>闪避</b><small>空格</small>','evade','','class="evade"'+(phase==='danger'?' aria-describedby="feedback"':''))+'</div>':
    '<div class="interactStrip">'+click('附近互动 · F','interact')+'</div>')+'</div></div></section>'
}
export function previewFrame(kind='model',portrait=null){
 return '<div class="showcase3d '+(kind==='pet'?'habitat':'')+'"><div class="worldSurface" data-scene><p class="sceneLoader" role="status">正在载入 3D 展台…</p></div>'+
  (portrait===null?'':click(portrait?'看全身':'面部特写','portrait-view','','class="portraitToggle" aria-pressed="'+portrait+'"'))+'<span class="turnHint">拖动旋转</span></div>'
}
export function director(){
 let canvas=null, pending, failed=false, lastHost
 async function prepare(){
  if(canvas||failed)return canvas
  pending ||= import('./review-3d.js?v=2.3.1').then(({createScene})=>createScene()).then(scene=>canvas=scene).catch(()=>{failed=true;return null})
  return pending
 }
 function mount(host,spec){
  lastHost=host
  if(!host){canvas?.detach();return}
  const error=()=>{
   if(!host.isConnected)return
   failed=true;canvas?.detach();canvas=null
   delete host.dataset.ready
   host.dataset.failed='true'
   const status=host.querySelector('.sceneLoader')
   if(status)status.textContent='此设备暂时无法渲染 3D。可继续使用动作按钮、地图和生词练习。'
   spec.onFailure?.()
  }
  prepare().then(live=>{
   if(lastHost!==host||!host.isConnected)return
   if(!live){error();return}
   try{live.mount(host,{...spec,onError:error})}catch{error()}
  })
 }
 return {mount,get live(){return lastHost?.dataset.ready==='true'?canvas:null}}
}

export function petActions(data={}){
 const asleep=data.action==='sleep'&&data.until>Date.now()
 return '<div class="petActions">'+[
  ['feed','喂点心'],['play','玩接球'],['groom','梳毛'],['pet','摸摸头'],[asleep?'wake':'sleep',asleep?'叫醒小汐':'让它睡会儿']
 ].map(([key,label])=>click(label,'animal',key,asleep&&key!=='wake'?'disabled':'')).join('')+'</div>'
}

