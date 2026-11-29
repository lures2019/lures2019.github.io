import * as T from './review-three.vendor.js?v=2.1.0'

const kit={
 ball:new T.SphereGeometry(1,16,12), box:new T.BoxGeometry(1,1,1),
 taper:new T.CylinderGeometry(.73,1,1,12), tube:new T.CylinderGeometry(1,1,1,12),
 cone:new T.ConeGeometry(1,1,10), crystal:new T.OctahedronGeometry(1),
 hoop:new T.TorusGeometry(1,.09,8,36), fin:new T.TetrahedronGeometry(1)
}
const metal=0xcaa16a
const mat=(color,metalness=.12,roughness=.58,glowing=false)=>new T.MeshStandardMaterial({color,metalness,roughness,
 ...(glowing?{emissive:color,emissiveIntensity:.75}:{})})
const color=(h,s,l)=>new T.Color().setHSL((((Number(h)||0)%360)+360)%360/360,s,l)
const place=(parent,geometry,material,x,y,z,sx=1,sy=1,sz=1)=>{
 const piece=new T.Mesh(kit[geometry]||geometry,material)
 piece.position.set(x,y,z);piece.scale.set(sx,sy,sz);parent.add(piece)
 return piece
}
function group(parent,x,y,z){
 const node=new T.Group();node.position.set(x,y,z);parent.add(node);return node
}
const makeRing=(parent,material,y,radius)=>{const ring=place(parent,'hoop',material,0,y,0,radius,radius,radius);ring.rotation.x=Math.PI/2;return ring}
export function humanoid(data={},skin={},role=''){
 const root=new T.Group(), cloth=mat(color(data.hue,.56,.25)), trim=mat(metal,.7,.32),
  armor=mat(color((data.hue||190)+(skin.hue||0),.48,.45),.51,.32), undersuit=mat(0x16242e),
  leather=mat(0x312a33), skinTone=mat(role==='scribe'?0xe7b991:0xcb936c,.03,.87), hair=mat(role==='keeper'?0x652e28:0x232334),
  bright=mat(color((data.hue||190)+30,.8,.7),.36,.3,true), iris=mat(0x182327,.16,.34)
 const woman=data.gender==='女生', waist=woman?.25:.31
 const rig=group(root,0,0,0)
 place(rig,'taper',leather,0,.92,0,waist,.25,.24)
 place(rig,'ball',cloth,0,1.24,0,.405,.46,.265)
 const chest=place(rig,'taper',armor,0,1.29,.071,.325,.45,.23);chest.rotation.x=.08
 place(rig,'taper',trim,0,1.045,0,.331,.073,.264)
 place(rig,'crystal',bright,0,1.43,.272,.108,.134,.065)
 place(rig,'box',trim,0,1.045,.25,.17,.10,.051)
 for(const direction of [-1,1]){
  const lapel=place(rig,'box',trim,direction*.14,1.43,.214,.06,.35,.088);lapel.rotation.z=direction*.38
  const skirt=place(rig,'fin',cloth,direction*.205,.83,-.18,.34,.58,.20);skirt.rotation.z=direction*.29
  place(rig,'crystal',trim,direction*.27,1.03,-.08,.073,.095,.08)
 }
 const cloak=group(rig,0,1.56,-.25)
 for(let i=-2;i<=2;i++){
  const fold=place(cloak,'box',i%2?cloth:undersuit,i*.13,-.38,Math.abs(i)*.06,.16,.74,.046);fold.rotation.z=i*.075
 }
 const neck=place(rig,'tube',undersuit,0,1.65,0,.122,.15,.126)
 neck.rotation.z=.02
 const head=group(rig,0,1.86,.014)
 place(head,'ball',hair,0,.017,-.038,.243,.29,.226)
 place(head,'ball',skinTone,0,-.045,.06,.195,.237,.17)
 place(head,'ball',skinTone,0,-.068,.22,.046,.058,.044)
 place(head,'ball',hair,-.083,.105,.135,.141,.13,.087)
 for(const sign of [-1,1]){
  place(head,'ball',iris,sign*.082,-.022,.206,.027,.013,.021)
  place(head,'ball',skinTone,sign*.19,-.059,.021,.03,.068,.032)
  place(head,'crystal',trim,sign*.204,-.097,.056,.029,.07,.024)
  if(woman)place(head,'ball',hair,sign*.155,-.12,-.085,.092,.278,.126)
 }
 const crest=place(head,'ball',hair,.094,.177,-.01,.137,.13,.124);crest.rotation.z=.42
 if(role==='keeper'){
  for(const sign of [-1,1]){
   place(head,'ball',leather,sign*.12,.343,-.02,.067,.205,.073).rotation.z=sign*.21
   place(head,'ball',trim,sign*.12,.37,.015,.04,.128,.025)
  }
 }else if(role==='smith'){
  place(head,'ball',undersuit,0,.204,-.055,.331,.048,.29)
  place(head,'taper',cloth,0,.286,-.062,.24,.15,.195)
  place(head,'crystal',trim,0,.291,.15,.072,.082,.04)
 }else if(role==='scribe'){
  place(head,'ball',cloth,0,.118,-.12,.268,.25,.252)
 }
 const legs=[], arms=[]
 for(const side of [-1,1]){
  const leg=group(rig,side*.18,.9,0);legs.push(leg)
  place(leg,'ball',undersuit,0,-.245,0,.128,.294,.139)
  place(leg,'taper',armor,0,-.535,.044,.126,.368,.128)
  place(leg,'box',trim,0,-.43,.166,.15,.13,.04)
  place(leg,'ball',leather,0,-.81,.109,.142,.112,.243)
  const arm=group(rig,side*.4,1.49,0);arms.push(arm)
  arm.rotation.z=side*.105
  place(arm,'ball',cloth,side*.042,-.129,0,.132,.262,.137)
  place(arm,'ball',armor,side*.035,-.006,.021,.183,.123,.176)
  place(arm,'taper',trim,side*.049,-.284,.025,.112,.153,.111)
  place(arm,'ball',leather,side*.049,-.409,.056,.085,.098,.09)
 }
 let staff
 if(!role){
   staff=group(arms[1],.115,-.43,.069)
   staff.rotation.z=-.17
   place(staff,'tube',leather,0,-.016,0,.044,1.64,.048)
   place(staff,'tube',trim,0,.32,0,.07,.18,.072)
   place(staff,'tube',trim,0,-.74,0,.06,.11,.06)
   place(staff,'crystal',bright,0,.858,0,.141,.18,.137)
   place(staff,'hoop',trim,0,.85,0,.174,.174,.174)
 }
 if(role==='scribe')root.scale.setScalar(.82)
 if(!role){
  const motif={ren:0,lan:1,yu:2,han:3,mo:4,zhu:5,ling:6,hei:7}[data.id]||0
  if([0,3,7].includes(motif)){
   for(const side of [-1,1]){
    const shield=place(rig,'crystal',armor,side*.53,1.49,-.067,.21,.19+motif*.014,.23)
    shield.rotation.z=side*.37;place(rig,'crystal',trim,side*.59,1.55,.039,.095,.114,.088)
   }
  }else if([1,4,6].includes(motif)){
   for(const side of [-1,1])place(head,'fin',trim,side*.155,.21,-.035,.105,.27,.122).rotation.z=side*.48
   const mantle=place(cloak,'fin',cloth,0,-.46,-.115,.56,.68,.21);mantle.rotation.z=.22
  }else{
   place(head,'ball',cloth,0,.22,-.032,.34,.053,.29)
   place(head,'taper',armor,0,.30,-.062,.205,.14,.17)
   place(rig,'box',trim,0,1.38,-.382,.12,.55,.058).rotation.z=1.05
  }
 }
 root.userData={rig,legs,arms,cloak,staff,head}
 return root
}
export function creature(data,boss){
 const root=new T.Group(), hue=data.hue||170, mark=data.mark||0, family=data.family||0,
  armor=mat(color(hue,.42,.29),.36,.43), edges=mat(color(hue+26,.49,.49),.58,.35), flare=mat(color(hue+14,.89,.67),.2,.33,true),
  ground=mat(0x212730)
 const rig=group(root,0,0,0)
 place(rig,'ball',armor,0,.92,-.28,.66,.59,.84)
 place(rig,'ball',armor,0,1.22,.43,.58,.54,.48)
 place(rig,'ball',edges,0,1.068,.755,.36,.23,.25)
 for(const dir of [-1,1]){
  const horn=place(rig,family%3===1?'crystal':'cone',edges,dir*.43,1.6,.45,.22,.7+mark*.018,.24);horn.rotation.z=dir*(-.4-mark*.035)
  place(rig,'ball',flare,dir*.244,1.282,.79,.091,.049,.043)
  const wing=place(rig,'fin',edges,dir*.57,1.009,-.32,.57,.4+family*.034,.56);wing.rotation.z=dir*.5
  for(let i=0;i<2;i++) {
   const z=i*.82-.44
   const knee=place(rig,'ball',armor,dir*.48,.493,z,.23,.4,.22);knee.rotation.z=dir*.27
   place(rig,'ball',ground,dir*.586,.137,z+.17,.218,.139,.27)
   place(rig,'crystal',edges,dir*.66,.415,z,.172,.234,.21)
  }
 }
 for(let i=0;i<3+mark%3;i++){
  const spine=place(rig,'crystal',i===0?flare:edges,0,1.4-i*.071,-.051-i*.232,.143,.24+(i%2)*.075,.159);spine.rotation.y=i*.44
 }
 if(boss){
  root.scale.setScalar(1.22)
  const halo=place(rig,'hoop',flare,0,1.88,-.38,.8,.8,.65);halo.rotation.x=-.22
  place(rig,'crystal',flare,0,1.25,.81,.12,.17,.08)
 }
 root.userData={rig}
 return root
}
export function quadruped(data={},pet=false) {
 const root=new T.Group(), rig=group(root,0,0,0), family=data.family??0, hue=data.hue??26
 const plush=mat(pet?color(hue,.51,.47):color(hue,.44,.32),.07,.75), light=mat(pet?0xe5c9a1:color(hue+18,.47,.54),.18,.66),
  dark=mat(0x25232d), brass=mat(0xbf9163,.62,.38), accent=mat(color(hue+57,.8,.65),.36,.4,true)
 const tall=pet?.62:1.0+(family%3)*.15, width=pet?.4:.6, wings=[1,4,6].includes(family)
 const limbs=[]
 place(rig,'ball',plush,0,tall,-.21,width,.47,pet?.61:.96)
 place(rig,'ball',light,0,tall+.01,.14,width+.007,.36,.63)
 const head=group(rig,0,tall+.23,pet?.51:.71)
 place(head,'ball',plush,0,0,0,pet?.395:.44,.39,.38)
 place(head,'ball',light,0,-.115,.239,.31,.185,.278)
 place(head,'ball',dark,0,-.07,.476,.089,.061,.074)
 for(const sign of [-1,1]){
  place(head,'ball',dark,sign*.185,.032,.293,.067,.084,.055)
  place(head,'ball',mat(0xffffff),sign*.174,.061,.337,.021,.021,.015)
  const ear=place(head,'cone',plush,sign*.235,.34,-.05,pet?.15:.18,pet?.36:.52,.15)
  ear.rotation.z=sign*-.32
  if(!pet&&family%2===0)place(head,'cone',brass,sign*.29,.5,-.039,.09,.4,.09).rotation.z=sign*-.5
  if(wings&&!pet)place(rig,'fin',light,sign*.78,tall+.38,-.34,1.0,.65,.77).rotation.z=sign*.56
  for(const d of [-1,1]){
   const leg=group(rig,sign*width*.67,tall-.19,d*(pet?.30:.59)-.04);limbs.push(leg)
   place(leg,'ball',plush,0,pet?-.14:-.29,0,.145,pet?.24:.56,.17)
   place(leg,'ball',dark,0,pet?-.32:-.78,.075,.151,.098,.21)
  }
 }
 const tail=group(rig,0,tall,-.71)
 place(tail,'ball',plush,0,.208,-.28,pet?.23:.17,.24,.46).rotation.x=.52
 place(tail,'ball',light,0,.4,-.54,.13,.15,.18).rotation.x=.42
 if(pet)place(rig,'crystal',accent,0,tall-.04,.736,.104,.139,.07)
 else {
  place(rig,'ball',dark,0,tall+.43,-.22,.49,.198,.62)
  place(rig,'box',brass,0,tall+.59,-.18,.51,.046,.45)
  if(family===8)place(rig,'ball',brass,0,tall+.19,-.28,.73,.45,.82)
  if(family===0){
   for(let i=0;i<5;i++)place(head,'fin',light,0,.39-i*.025,-.10-i*.09,.19,.27-i*.016,.13).rotation.x=.37
   head.scale.set(.77,1.33,.96)
  }
  if(family===1){
   const fin=place(tail,'fin',light,0,.16,-.59,.77,.13,.51);fin.rotation.y=.43
   head.scale.set(1.24,.67,1.04);limbs.forEach(node=>node.visible=false);rig.position.y=.21
  }
  if(family===2)for(const sign of [-1,1])place(tail,'ball',light,sign*.27,.15,-.3,.18,.19,.54).rotation.y=sign*.45
  if(family===3){
   place(head,'cone',brass,0,.13,.45,.13,.41,.15).rotation.x=.62;head.scale.set(1.20,1.12,1.20);rig.scale.set(1.15,.91,1.13)
  }
  if(family===4)for(let i=0;i<5;i++)place(rig,'crystal',accent,0,tall+.53-i*.01,-.16-i*.23,.115,.14,.112)
  if(family===5)for(const side of [-1,1])for(let i=0;i<3;i++)place(head,'cone',brass,side*(.28+i*.11),.44+i*.108,-.115,.076,.30,.082).rotation.z=side*(-.61+i*.13)
  if(family===6){
   place(head,'cone',brass,0,-.103,.49,.145,.34,.15).rotation.x=1.74;head.scale.set(1.27,1.14,.84)
  }
  if(family===7){head.scale.set(.94,.88,1.29);place(rig,'ball',light,0,tall+.03,.51,.51,.48,.42)}
  if(family===8){head.scale.set(.82,.66,1.07);rig.scale.set(1.23,.68,1.19)}
  if(family===9){head.scale.set(.94,1.17,.77);tail.scale.set(.73,.65,1.59)}
 }
 root.userData={rig,limbs,head,tail,tall}
 return root
}
export function relic(item={}) {
 const root=new T.Group(), type=item.id, hues={tonic:164,elixir:350,shield:199,blink:275,blade:27,rune:45,hint:44,compass:184}
 const hue=hues[type]||170, glow=mat(color(hue,.75,.61),.38,.3,true), gold=mat(0xbf9463,.74,.23), stone=mat(0x24334a,.32,.44)
 if(type==='blade'){
  const blade=place(root,'crystal',glow,0,1.05,0,.22,.92,.115);blade.rotation.z=-.24
  place(root,'tube',gold,0,.31,0,.072,.51,.075).rotation.z=-.24
  place(root,'box',gold,.047,.57,0,.55,.075,.11)
 }else if(type==='shield'||type==='rune'){
  place(root,'crystal',stone,0,.86,0,.61,.8,.20)
  place(root,'crystal',gold,0,.91,.1,.54,.7,.15)
  place(root,'crystal',glow,0,.91,.219,.33,.52,.11)
 }else if(type==='compass'||type==='hint'){
  place(root,'hoop',gold,0,.91,0,.53,.53,.53)
  place(root,'crystal',glow,0,.91,0,.25,.47,.27)
  place(root,'taper',gold,0,.38,0,.35,.16,.35)
 }else if(type==='blink'){
  const cloth=place(root,'ball',stone,0,.78,0,.46,.77,.21);cloth.rotation.y=.5
  place(root,'crystal',glow,0,.94,.176,.265,.49,.105)
  place(root,'hoop',gold,0,1.24,.156,.255,.229,.245)
 }else {
  place(root,'ball',glow,0,.57,0,.42,.49,.42)
  place(root,'taper',gold,0,.945,0,.205,.2,.205)
  place(root,'tube',stone,0,1.100,0,.164,.162,.164)
  makeRing(root,gold,.595,.431)
 }
 return root
}
export function platform(parent){
 const metalDark=mat(0x242c37,.47,.56), gold=mat(0x8e6e50,.65,.42), aqua=mat(0x59a7ab,.33,.47,true)
 place(parent,'tube',metalDark,0,-.17,0,1.73,.32,1.73)
 makeRing(parent,gold,-.03,1.55)
 makeRing(parent,aqua,-.01,1.14)
}
export function destroy(root){
 const materials=new Set()
 root.traverse(o=>{
  o.userData.disposed=true
  if(o.userData.motion){o.userData.motion.mixer.stopAllAction();o.userData.motion.mixer.uncacheRoot(o.userData.motion.mixer.getRoot())}
  if(o.material&&!o.userData.sharedModelMaterial)for(const m of Array.isArray(o.material)?o.material:[o.material])materials.add(m)
  if(o.geometry&&!o.userData.sharedModelGeometry&&!Object.values(kit).includes(o.geometry))o.geometry.dispose()
 })
 for(const o of materials)o.dispose()
}

