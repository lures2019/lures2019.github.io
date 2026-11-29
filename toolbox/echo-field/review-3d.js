import * as T from './review-three.vendor.js?v=2.1.0'
import {creature,platform,destroy} from './review-models.js?v=2.2.0'
import {installRig,animateRig} from './review-rigged.js?v=2.2.0'
import {jadeAvatar,jadePet,settleAvatar,settlePet} from './review-jade.js?v=2.3.1'
import {jadeMount,jadeRelic,settleMount} from './review-beasts.js?v=2.3.1'
import {loadHumanMeshes} from './review-human.js?v=2.3.1'

const bound=(v,min,max)=>Math.max(min,Math.min(max,v))
const flat=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z)
const lat=(color,glow=false)=>new T.MeshStandardMaterial({color,roughness:.8,emissive:glow?color:0,emissiveIntensity:glow?.65:0})
function part(root,geo,material,x,y,z){
 const node=new T.Mesh(geo,material);node.position.set(x,y,z);root.add(node);return node
}
const tone=(h,s,l)=>new T.Color().setHSL((((h||0)%360+360)%360)/360,s,l).convertSRGBToLinear()
let paving
let exhibition
function backdrop(){
 if(exhibition)return exhibition
 const raster=document.createElement('canvas');raster.width=512;raster.height=256
 const ctx=raster.getContext('2d')
 if(!ctx)return new T.Color(0x263b45)
 const base=ctx.createLinearGradient(0,0,0,256)
 base.addColorStop(0,'#1a3442');base.addColorStop(.56,'#527273');base.addColorStop(1,'#233845')
 ctx.fillStyle=base;ctx.fillRect(0,0,512,256)
 const light=ctx.createRadialGradient(263,102,9,263,102,211)
 light.addColorStop(0,'#f9d5ac30');light.addColorStop(1,'#f9d5ac00')
 ctx.fillStyle=light;ctx.fillRect(0,0,512,256)
 ctx.lineWidth=1.5;ctx.strokeStyle='#e6c9a030'
 for(const [x,y] of [[27,42],[67,61],[425,72],[471,103],[26,183],[442,190]]){
  ctx.beginPath();ctx.moveTo(x-35,y+7);ctx.quadraticCurveTo(x-11,y+9,x-7,y-1)
  ctx.quadraticCurveTo(x-1,y-19,x+14,y-8);ctx.quadraticCurveTo(x+32,y-15,x+37,y-1)
  ctx.lineTo(x+54,y-1);ctx.stroke()
 }
 exhibition=new T.CanvasTexture(raster);exhibition.colorSpace=T.SRGBColorSpace
 return exhibition
}
function stoneMap(){
 if(paving)return paving
 const surface=document.createElement('canvas');surface.width=surface.height=192
 const ink=surface.getContext('2d')
 if(!ink)return null
 ink.fillStyle='#737675';ink.fillRect(0,0,192,192)
 const chance=i=>((Math.sin(i*86.315)*8719.81)%1+1)%1
 for(let j=0;j<6;j++)for(let i=-1;i<6;i++){
  const n=j*8+i+2,x=i*39+(j%2)*19,y=j*32,shade=Math.round(155+chance(n)*43)
  ink.fillStyle='rgb('+shade+' '+(shade+1)+' '+(shade-3)+')'
  ink.fillRect(x+1,y+1,37,30)
  ink.strokeStyle='#acafaa';ink.beginPath();ink.moveTo(x+2,y+29);ink.lineTo(x+2,y+2);ink.lineTo(x+35,y+2);ink.stroke()
 }
 for(let i=0;i<1700;i++){
  ink.fillStyle=i%2?'#373d3b36':'#f3f2e02a';ink.fillRect(chance(i*7)*192,chance(i*7+3)*192,1+chance(i*5)*2,1)
 }
 paving=new T.CanvasTexture(surface);paving.colorSpace=T.SRGBColorSpace;paving.wrapS=paving.wrapT=T.RepeatWrapping;paving.repeat.set(16,16)
 return paving
}
function shadow(root,size){
 const mark=part(root,new T.CircleGeometry(size,24),new T.MeshBasicMaterial({color:0x0a1322,transparent:true,opacity:.22,depthWrite:false}),0,.013,0)
 mark.rotation.x=-Math.PI/2
 return mark
}
function light(scene,bay,portrait){
 if(portrait){
  scene.add(new T.HemisphereLight(0xe6f1f9,0xa28b85,1.70))
  const key=new T.DirectionalLight(0xffeadb,2.05)
  key.position.set(-3.7,4.8,6.9);scene.add(key)
  const fill=new T.DirectionalLight(0xeef3fb,1.10)
  fill.position.set(4.5,1.5,5.7);scene.add(fill)
  const rim=new T.DirectionalLight(0xcce7f0,1.92)
  rim.position.set(4,4,-6);scene.add(rim)
  return
 }
 scene.add(new T.HemisphereLight(bay?0xb7d8ee:0xd1ebf8,0x776056,1.87))
 const key=new T.DirectionalLight(0xffd2a2,2.88)
 key.position.set(-5.8,8.5,7.7);scene.add(key)
 const rim=new T.DirectionalLight(0xa3eaff,2.2);rim.position.set(5,4,-6);scene.add(rim)
}
function terrain(root,map){
 const id=map.id||0,h=map.hue||177, ruin=id%4===1, snow=id%5===3, desert=id%5===2
 const stone=lat(tone(h,.21,snow?.66:.34)), road=lat(tone(h+24,.25,.39)), gold=lat(0xb98e61), lantern=lat(0xffb575,true)
 const earth=lat(tone(h,.25,desert?.46:snow?.66:.38));earth.map=stoneMap()
 const floor=part(root,new T.CircleGeometry(28,80),earth,0,-.025,0)
 floor.rotation.x=-Math.PI/2
 const paths=[[-5.5,-.02,-2,1.05,15.4,.62],[5.8,-.019,-.5,.9,15.4,-.48],[0,-.018,-4,1.57,16,0]]
 paths.forEach(([x,y,z,w,length,angle])=>{
   part(root,new T.BoxGeometry(w,.024,length),road,x,y,z).rotation.y=angle
 })
 const ring=part(root,new T.RingGeometry(3.63,3.77,48),gold,0,.008,-1.8)
 ring.rotation.x=-Math.PI/2
 const rule=(n,step)=>((Math.sin((n+id*77)*91.37+step)*44576.49)%1+1)%1
 const geometries=[new T.DodecahedronGeometry(1,0),new T.ConeGeometry(1,2.7,6),new T.CylinderGeometry(.58,.78,2.9,6)]
 const cluster=[[],[],[]]
 for(let i=0;i<95;i++){
  const angle=i*2.39996323, radius=12.7+rule(i,.4)*12.9
  cluster[i%3].push([Math.cos(angle)*radius,Math.sin(angle)*radius,rule(i,2.4),rule(i,3.3)])
 }
 const dummy=new T.Object3D()
 cluster.forEach((list,index)=>{
  const base=lat(index===1&&!ruin?tone(h+18,.37,snow?.56:.34):tone(h+(index===2?-10:10),.25,.33))
  const mesh=new T.InstancedMesh(geometries[index],base,list.length);root.add(mesh)
  list.forEach(([x,z,a,b],i)=>{
   const tall=.7+a*3.1, wide=.6+b*2.0
   dummy.position.set(x,tall*(index===0?.48:1.08)-.09,z)
   dummy.scale.set(wide,tall,wide);dummy.rotation.set(index===1?0:a*.16,i*.62,0);dummy.updateMatrix()
   mesh.setMatrixAt(i,dummy.matrix)
   mesh.setColorAt(i,new T.Color().setScalar(.72+b*.27))
  })
 })
 for(const sign of [-1,1]){
  for(let i=0;i<5;i++){
    const x=sign*(4.4+.3*(i%2)), z=2-i*2.66
    part(root,new T.CylinderGeometry(.087,.125,.81,9),stone,x,.412,z)
    part(root,new T.OctahedronGeometry(.119),lantern,x,.902,z)
  }
  const pier=part(root,new T.CylinderGeometry(.45,.62,2.8,8),stone,sign*2.8,1.35,-10.7)
  pier.rotation.z=sign*.073
  part(root,new T.BoxGeometry(.95,.17,.9),gold,sign*2.8,2.66,-10.7)
 }
 const gate=part(root,new T.TorusGeometry(2.8,.144,8,28,Math.PI),stone,0,1.43,-10.7)
 gate.rotation.y=.02
 part(root,new T.OctahedronGeometry(.37),lantern,0,4.1,-10.69)
 for(const sign of [-1,1]){
  for(let i=0;i<4;i++){
   const slab=part(root,new T.BoxGeometry(.15,.026,.76),gold,sign*(.83+i*.46),.001,-4.8-i*.46)
   slab.rotation.y=sign*.81
  }
 }
 const type=id%5
 if(type===0||type===1){
  const water=part(root,new T.PlaneGeometry(11,30),new T.MeshStandardMaterial({color:tone(h+22,.4,.33),metalness:.41,roughness:.35}),-14,.018,-2)
  water.rotation.x=-Math.PI/2
  for(let i=0;i<11;i++)part(root,new T.BoxGeometry(4.9,.12,.31),lat(0x5c4a3b),-11,.084,-3+i*.31)
 }else if(type===2){
  for(let i=0;i<5;i++)part(root,new T.CylinderGeometry(.59,.69,3.3+i*.25,6),stone,-10.6+i*.7,1.6,-6.7-i*.73)
  const obelisk=part(root,new T.ConeGeometry(.87,3.8,4),gold,9,1.3,-7.6);obelisk.rotation.y=.42
 }else if(type===3){
  for(let i=0;i<6;i++)part(root,new T.OctahedronGeometry(1.05+i*.17),lat(0x7eacb6),11.6-i*.46,1.29+i*.31,-7.3-i*.87).rotation.z=.33+i*.19
 }else{
  const monolith=part(root,new T.BoxGeometry(1.9,4.9,1.5),stone,-9.3,2.2,-7.1);monolith.rotation.set(.14,.63,.12)
  part(root,new T.TorusGeometry(2.03,.12,10,40),lantern,-9.2,2.86,-7.06).rotation.y=.5
 }
 return floor
}
function effect(color,type){
 const node = new T.Group()
 const material=new T.MeshBasicMaterial({color,transparent:true,opacity:.9,depthWrite:false,side:T.DoubleSide,blending:T.AdditiveBlending})
 if(type==='sweep'||type==='enemy'){
  const arc=part(node,new T.RingGeometry(1.08,1.58,38,1,-.25,Math.PI*1.34),material,0,0,0)
  arc.rotation.x=-Math.PI*.49
 }else if(type==='shot'){
  part(node,new T.OctahedronGeometry(.2),material,0,0,0)
  const tail=part(node,new T.ConeGeometry(.17,1.09,10),material,0,0,-.55)
  tail.rotation.x=-Math.PI/2
 }else{
  const arc=part(node,new T.TorusGeometry(.62,.05,8,28),material,0,0,0)
  arc.rotation.x=Math.PI/2
 }
 return node
}
export async function createScene(){
 await loadHumanMeshes()
 const touch=matchMedia('(pointer:coarse)').matches
 const reduced=matchMedia('(prefers-reduced-motion: reduce)')
 const renderer=new T.WebGLRenderer({antialias:!touch,alpha:false,powerPreference:'low-power'})
 renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=1.18
 renderer.outputColorSpace=T.SRGBColorSpace
 const canvas=renderer.domElement
 canvas.className='sceneCanvas';canvas.setAttribute('aria-label','可交互 3D 场景');canvas.tabIndex=0
 const camera=new T.PerspectiveCamera(48,1,.12,95)
 const focus=new T.Vector3(), projection=new T.Vector3(), mouse=new T.Vector2(), ray=new T.Raycaster()
 const keys=new Set(), groundKeys={w:'up',arrowup:'up',s:'down',arrowdown:'down',a:'left',arrowleft:'left',d:'right',arrowright:'right'}
 const waypoints={
  keeper:{position:[-6.1,0,-3.7],hue:171,gender:'女生'},smith:{position:[5.9,0,-6.4],hue:189,gender:'女生'},
  scribe:{position:[5.4,0,4.4],hue:101,gender:'女生'},portal:{position:[0,0,-9.25]}
 }
 let host,spec,scene,root,floor,player,rival,pet,model,prop,displayHeight=1.1,displayRadius=1.4,npcs={},marks={},target,targetNpc,rotation,drag,observer,
  strike,parry,dodge,flash,lastFrame=0,frame=0,lastWidth=0,lastHeight=0,yaw=.33,lastHud=0
 const particles=[]
 const show=()=>Boolean(host?.isConnected&&canvas.isConnected&&!document.hidden)
 function clear(){
  if(root)destroy(root)
  keys.clear();target=null;targetNpc='';particles.length=0;strike=parry=dodge=flash=null
 }
 function setup(next){
  clear();scene=new T.Scene()
  const preview=next.kind==='preview'||next.kind==='pet'
  const hue=next.map?.hue||203
  scene.background=preview?backdrop():tone(hue,.27,.40)
  camera.fov=preview?37:48;camera.updateProjectionMatrix()
  scene.fog=preview?null:new T.FogExp2(tone(hue,.29,.36),.039)
  light(scene,next.kind==='battle',next.faceClose)
  root=new T.Group();scene.add(root);marks={};npcs={}
  player=rival=pet=model=prop=null
  if(preview){
   platform(root)
   const {type,data={},skin}=next.subject||{}
   model=next.kind==='pet'?jadePet(skin):type==='item'?jadeRelic(data):type==='mount'?jadeMount(data):type==='skin'?jadePet(data):jadeAvatar(data,skin)
   root.add(model);rotation=type==='mount'?-.51:next.faceClose?-.10:-.30
   const box=new T.Box3().setFromObject(model), dim=box.getSize(new T.Vector3())
   displayHeight=box.getCenter(new T.Vector3()).y
   displayRadius=Math.hypot(dim.x,dim.z)*.44
   if(next.kind==='pet'||type==='skin')shadow(model,.59)
   if(type==='mount')shadow(model,.89)
   if(next.kind==='pet')prop=part(root,new T.IcosahedronGeometry(.16,1),lat(0xffb982,true),.4,.25,1.03)
   return
  }
  floor=terrain(root,next.map||{})
  player=jadeAvatar(next.avatar,next.skin);root.add(player);shadow(player,.5)
  player.position.set(-.75,0,next.kind==='battle'?2.2:4.5)
  player.rotation.y=Math.PI
  if(next.kind==='battle'){
   const bossSpecies={tide:1,clock:8,frost:3,ember:9,aurora:4}[next.boss]
   rival=bossSpecies===undefined?creature(next.enemy||{},false):jadeMount({...next.enemy,family:bossSpecies})
   root.add(rival);shadow(rival,.95)
   if(!rival.userData.jadeMount)installRig(rival,'foe',next.enemy,{boss:next.boss})
   rival.position.set(.34,0,-1.56)
  }else{
   for(const [id,npc] of Object.entries(waypoints)){
    const person=id==='portal'?new T.Group():jadeAvatar(npc,{},id)
    person.position.set(...npc.position)
    root.add(person);npcs[id]=person
    if(id!=='portal')shadow(person,.51)
    else {
      const ring=part(person,new T.CylinderGeometry(.71,.71,.035,28),lat(0x9be0d2,true),0,.05,0)
      ring.material.transparent=true;ring.material.opacity=.65
    }
   }
   pet=jadePet(next.skin);pet.scale.setScalar(.58);pet.position.set(-1.7,0,5.5);root.add(pet)
  }
  yaw=.28
 }
 function resize(){
  if(!host)return
  const {width,height}=host.getBoundingClientRect()
  if(width<2||height<2)return
  const density=Math.min(window.devicePixelRatio||1,spec?.compact?1:1.42)
  const w=Math.round(width*density),h=Math.round(height*density)
  if(lastWidth===w&&lastHeight===h)return
  lastWidth=w;lastHeight=h
  renderer.setSize(w,h,false)
  camera.aspect=w/h;camera.updateProjectionMatrix()
 }
 function mount(holder,next){
  host=holder
  observer?.disconnect()
  if(window.ResizeObserver){observer=new ResizeObserver(resize);observer.observe(holder)}
  if(next.key!==spec?.key){setup(next);lastWidth=lastHeight=0}
  spec=next
  if(!canvas.isConnected || canvas.parentNode!==holder)holder.prepend(canvas)
  holder.dataset.ready='true';resize()
  marks=Object.fromEntries(Array.from(holder.querySelectorAll('[data-marker]')).map(n=>[n.dataset.marker,n]))
  if(!frame)frame=requestAnimationFrame(step)
 }
 function detach(){
  if(frame)cancelAnimationFrame(frame)
  frame=0;host=null
  observer?.disconnect();canvas.remove();keys.clear();target=null
 }
 function move(tag,on){if(on)keys.add(tag);else keys.delete(tag)}
 function closeBy(){
  return Object.keys(npcs).find(id=>flat(player.position,npcs[id].position)<2.08)
 }
 function approach(id){
  if(!npcs[id]||!player)return
  if(flat(player.position,npcs[id].position)<2.08){spec.onInteract?.(id);return}
  target=npcs[id].position.clone();targetNpc=id
 }
 function action(kind,finish){
  if(!player||!rival||strike||parry)return 'busy'
  const distance=flat(player.position,rival.position)
  if(kind==='sweep'&&distance>4.4)return 'range'
  const origin=player.position.clone(), end=rival.position.clone()
  const angle=Math.atan2(end.x-origin.x,end.z-origin.z)
  player.rotation.y=angle
  strike={kind,start:performance.now(),end,origin,finish,angle}
  const trail=effect(kind==='sweep'?0xffbd68:0x86f5f3,kind==='sweep'?'sweep':'shot')
  root.add(trail)
  particles.push({node:trail,start:strike.start,type:kind,origin,end,angle,life:kind==='sweep'?540:645})
  return 'playing'
 }
 function counter(finish){
  if(!player||!rival||strike||parry)return false
  const origin=rival.position.clone(), end=player.position.clone()
  const area=effect(0xf84b36,'enemy');area.position.copy(end);area.position.y=.05;root.add(area)
  const start=performance.now()
  particles.push({node:area,start,type:'enemy',origin:end,angle:0,life:1080})
  parry={origin,end,start,finish}
  return true
 }
 function evade(){
  if(!player||!rival||dodge||strike)return false
  const distance=flat(player.position,rival.position)||1
  const sign=keys.has('left')?-1:1
  const perpX=(player.position.z-rival.position.z)/distance*sign,perpZ=-(player.position.x-rival.position.x)/distance*sign
  dodge={start:performance.now(),x:bound(player.position.x+perpX*2.5,-10.5,10.5),z:bound(player.position.z+perpZ*2.5,-10.8,10.7),origin:player.position.clone()}
  return true
 }
 function animateParticles(now){
  for(let i=particles.length-1;i>=0;i--){
   const p=particles[i], f=(now-p.start)/p.life
   if(f>=1){root.remove(p.node);destroy(p.node);particles.splice(i,1);continue}
   p.node.position.copy(p.origin)
   if(p.type==='shot'){
    p.node.position.lerp(p.end,bound((f-.17)/.56,0,1));p.node.position.y=1.1
    p.node.rotation.y=p.angle;p.node.scale.setScalar(1+f*.32)
   }else if(p.type==='sweep'){
    p.node.position.x+=Math.sin(p.angle)*.8;p.node.position.z+=Math.cos(p.angle)*.8
    p.node.position.y=.86;p.node.rotation.y=p.angle+Math.PI*.75-f*2
    p.node.scale.setScalar(1+f*.59);p.node.rotation.z=.17-f*.5
   }else{p.node.position.y=.066;p.node.scale.setScalar(.72+f*.83)}
   p.node.children.forEach(mesh=>{mesh.material.opacity=Math.sin(Math.PI*bound(f,.05,.96))*.82})
  }
 }
 function animateActor(actor,now,speed=0){
  const rig=actor.userData, stride=Math.sin(now*.012)*speed
  rig.rig.position.y=(Math.sin(now*.004)+1)*.016+Math.abs(stride)*.044
  rig.legs?.forEach((leg,i)=>leg.rotation.x=stride*(i?1:-1)*.62)
  rig.arms?.forEach((arm,i)=>arm.rotation.x=-stride*(i?1:-1)*.43)
  if(rig.cloak)rig.cloak.rotation.x=.08+Math.abs(speed)*.19+Math.sin(now*.006)*.045
 }
 function walking(dt){
  let dx=Number(keys.has('right'))-Number(keys.has('left'))
  let dz=Number(keys.has('down'))-Number(keys.has('up'))
  if(dx||dz){
   target=null;targetNpc=''
   const side=dx, cosine=Math.cos(yaw), sine=Math.sin(yaw)
   dx=side*cosine+dz*sine;dz=dz*cosine-side*sine
  }
  else if(target){
   dx=target.x-player.position.x;dz=target.z-player.position.z
   if(Math.hypot(dx,dz)<(targetNpc?1.30:.23)){
    const id=targetNpc;target=null;targetNpc=''
    if(id)spec.onInteract?.(id)
    return 0
   }
  }
  const length=Math.hypot(dx,dz)
  if(!length)return 0
  const speed=spec.kind==='battle'?4.4:5.32
  player.position.x=bound(player.position.x+dx/length*speed*dt,-11.1,11.1)
  player.position.z=bound(player.position.z+dz/length*speed*dt,-11.0,10.8)
  const angle=Math.atan2(dx,dz)-player.rotation.y
  player.rotation.y+=Math.atan2(Math.sin(angle),Math.cos(angle))*Math.min(1,dt*18)
  return 1
 }
 function battle(now){
  if(dodge){
   const f=bound((now-dodge.start)/330,0,1), v=Math.sin(f*Math.PI/2)
   player.position.x=T.MathUtils.lerp(dodge.origin.x,dodge.x,v)
   player.position.z=T.MathUtils.lerp(dodge.origin.z,dodge.z,v)
   if(f===1)dodge=null
  }
  if(strike){
   const state=strike, f=(now-state.start)/(state.kind==='sweep'?510:620)
   if(state.kind==='sweep'){
    const surge=Math.sin(Math.PI*bound((f-.16)/.84,0,1))
    player.position.copy(state.origin).lerp(state.end,surge*.58)
   }
   if(f>=.77&&!state.hit){state.hit=true;flash=now;state.finish?.()}
   if(f>=1)strike=null
  }
  if(parry){
   const a=parry,f=(now-a.start)/1080
   const leap=Math.sin(Math.PI*bound((f-.32)*1.47,0,1))
   rival.position.copy(a.origin).lerp(a.end,leap*.72);rival.userData.rig.position.y=leap*.48
   if(f>=.68&&!a.hit){
    a.hit=true
    a.finish?.(flat(player.position,a.end)>1.2)
   }
   if(f>=1){rival.position.copy(a.origin);parry=null}
  }
  if(flash){
   const f=(now-flash)/270
   rival.userData.rig.rotation.z=Math.sin(bound(f,0,1)*Math.PI)*.28
   if(f>=1)flash=null
  }
 }
 function step(now){
  frame=0
  if(!show()){if(host?.isConnected)frame=requestAnimationFrame(step);return}
  frame=requestAnimationFrame(step)
  if(now-lastFrame<(spec.compact?41:touch?29:model?27:0))return
  const dt=bound((now-(lastFrame||now))/1000,0,.05);lastFrame=now
  if(model){
   const sleep=spec.kind==='pet'&&spec.pet?.action==='sleep'&&spec.pet.until>Date.now()
   const recent=spec.kind==='pet'&&Date.now()-(spec.pet?.at||0)<3600
   if(!drag&&!spec.compact&&!spec.faceClose&&!reduced.matches)rotation+=dt*.24
   model.rotation.y=rotation
   const rig=model.userData
   if(rig.jadePet)settlePet(model,sleep?'sleep':recent?spec.pet.action:'idle',now/1000,recent)
   if(rig.jadeMount)settleMount(model,now/1000)
   if(rig.jadeAvatar)settleAvatar(model,now/1000,dt)
   if(prop){
    prop.visible=recent && (spec.pet.action==='play'||spec.pet.action==='feed')
    if(prop.visible){prop.position.y=spec.pet.action==='play'?.19+Math.abs(Math.sin(now*.008))*.67:.21;prop.rotation.z=now*.005}
   }
   if(spec.faceClose){
    const distance=Math.max(1.02,.86/camera.aspect)
    camera.position.set(distance*.06,1.975,distance);camera.lookAt(0,1.904,0)
   }else{
    const dolly=Math.max(rig.jadePet?3.12:4.19,displayRadius/(.34*Math.max(.64,camera.aspect)))
    camera.position.set(dolly*.24,displayHeight+dolly*.24,dolly*.96)
    camera.lookAt(0,displayHeight,0)
   }
  }else{
   const speed=!strike&&!dodge?walking(dt):0
   const actionState=strike?{name:strike.kind,phase:(now-strike.start)/(strike.kind==='sweep'?510:620)}:
    dodge?{name:'dodge',phase:(now-dodge.start)/330}:null
   settleAvatar(player,now/1000,dt,speed,actionState)
   if(rival){
    rival.rotation.y=Math.atan2(player.position.x-rival.position.x,player.position.z-rival.position.z)
    if(rival.userData.jadeMount)settleMount(rival,now/1000)
    else animateActor(rival,now)
    const leap=parry&&(now-parry.start)>320
    animateRig(rival,leap?'counter':flash?'hurt':'idle',dt,leap?0.76:undefined)
    battle(now)
   }else if(pet){
    const vector=projection.set(player.position.x-.8,0,player.position.z+.92)
    pet.position.lerp(vector,Math.min(dt*3.4,.19))
    settlePet(pet,'idle',now/1000,false)
    for(const actor of Object.values(npcs))settleAvatar(actor,now/1000,dt)
   }
   focus.set(player.position.x*.86,1.20,player.position.z*.88-.67)
   const battleView=spec.kind==='battle'
   const attackPush=battleView&&!reduced.matches&&!spec.compact&&strike?Math.sin(Math.PI*bound((now-strike.start)/580,0,1))*.74:0
   projection.set(focus.x+Math.sin(yaw)*(battleView?6.70:9),battleView?3.72-attackPush*.18:7.0,focus.z+Math.cos(yaw)*(battleView?6.3-attackPush:9.8))
   camera.position.lerp(projection,lastFrame&&camera.position.length()>1?.14:1);camera.lookAt(focus)
   camera.updateMatrixWorld()
   if(now-lastHud>115&&rival){
    host.dataset.heroRig='jade'
    host.dataset.foeRig=rival.userData.motion?.key||(rival.userData.jadeMount?'legend':'')
   }
   if(now-lastHud>115){
    for(const [id,node] of Object.entries(marks)){
     const actor=npcs[id];if(!actor)continue
     projection.copy(actor.position);projection.y+=id==='portal'?.9:2.24;projection.project(camera)
     node.hidden=Math.abs(projection.x)>1.10||Math.abs(projection.y)>1.05||projection.z>1
     node.style.left=((projection.x+1)*50)+'%';node.style.top=((1-projection.y)*50)+'%'
    }
    spec.onPosition?.(player.position.x,player.position.z,rival?flat(player.position,rival.position):0,closeBy())
    lastHud=now
   }
  }
  animateParticles(now);renderer.render(scene,camera)
 }
 function nearestPoint(e){
  const box=canvas.getBoundingClientRect()
  mouse.set((e.clientX-box.left)/box.width*2-1,1-(e.clientY-box.top)/box.height*2)
  ray.setFromCamera(mouse,camera)
  return floor?ray.intersectObject(floor)[0]?.point:null
 }
 canvas.addEventListener('pointerdown',event=>{
  if(!spec)return
  drag={x:event.clientX,y:event.clientY,base:model?rotation:yaw}
  try{canvas.setPointerCapture(event.pointerId)}catch{}
 })
 canvas.addEventListener('pointermove',event=>{
  if(!drag)return
  const dx=event.clientX-drag.x
  if(model)rotation=drag.base+dx*.011
  else if(Math.abs(dx)>8){yaw=drag.base-dx*.006;drag.moved=true}
 })
 canvas.addEventListener('pointerup',event=>{
  if(drag&&!drag.moved&&!model&&event.button===0){
   const point=nearestPoint(event)
   if(point){target=point;target.setX(bound(target.x,-10.9,10.9));target.setZ(bound(target.z,-10.85,10.65));targetNpc=''}
  }
  drag=null
 })
 canvas.addEventListener('pointercancel',()=>drag=null)
 canvas.addEventListener('webglcontextlost',event=>{event.preventDefault();detach();spec?.onError?.()})
 return {mount,detach,move,approach,action,counter,evade,resetView:()=>{yaw=.28},near:()=>player?closeBy():'',key:e=>groundKeys[e]}
}

