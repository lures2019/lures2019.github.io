import * as T from './review-three.vendor.js?v=2.1.0'
import {humanHead} from './review-human.js?v=2.3.1'

const ball=new T.SphereGeometry(1,24,16)
const ring=new T.TorusGeometry(1,.075,8,36)
const box=new T.BoxGeometry(1,1,1)
const marker=new T.OctahedronGeometry(1,0)
const shared={ball,ring,box,marker}
export const silk=(color,roughness=.68,metalness=0)=>new T.MeshStandardMaterial({color,roughness,metalness})
export const lacquer=color=>silk(color,.30,.16)
const light=color=>new T.MeshBasicMaterial({color})
export const hue=(h,s,l)=>new T.Color().setHSL(((h%360)+360)%360/360,s,l,T.SRGBColorSpace)
const clamp=T.MathUtils.clamp
export function joint(root,x=0,y=0,z=0){
 const node=new T.Group()
 node.position.set(x,y,z)
 root.add(node)
 return node
}
export function mesh(root,form,mat,x=0,y=0,z=0,sx=1,sy=1,sz=1){
 const obj=new T.Mesh(shared[form]||form,mat)
 if(shared[form])obj.userData.sharedModelGeometry=true
 obj.position.set(x,y,z);obj.scale.set(sx,sy,sz)
 root.add(obj)
 return obj
}
export function loft(root,rows,mat,x=0,y=0,z=0,n=28){
 const p=[], ix=[]
 for(const [height,wide,deep,offset=0] of rows){
  for(let i=0;i<=n;i++){
   const theta=2*Math.PI*i/n
   p.push(wide*Math.sin(theta),height,deep*Math.cos(theta)+offset)
  }
 }
 for(let j=0;j<rows.length-1;j++)for(let i=0;i<n;i++){
  const a=j*(n+1)+i,b=a+n+1
  ix.push(a,a+1,b,b,a+1,b+1)
 }
 const geo=new T.BufferGeometry()
 geo.setAttribute('position',new T.Float32BufferAttribute(p,3))
 geo.setIndex(ix);geo.computeVertexNormals()
 return mesh(root,geo,mat,x,y,z)
}
export function strand(root,points,widths,mat,flat=1,steps=16,sides=9){
 const curve=new T.CatmullRomCurve3(points.map(p=>new T.Vector3(...p)))
 const frames=curve.computeFrenetFrames(steps,false), p=[], ix=[]
 for(let j=0;j<=steps;j++){
  const t=j/steps, center=curve.getPointAt(t)
  const place=t*(widths.length-1), index=Math.min(widths.length-2,Math.floor(place))
  const r=T.MathUtils.lerp(widths[index],widths[index+1],place-index)
  for(let k=0;k<=sides;k++){
   const a=2*Math.PI*k/sides
   const at=center.clone().addScaledVector(frames.normals[j],Math.cos(a)*r)
      .addScaledVector(frames.binormals[j],Math.sin(a)*r*flat)
   p.push(at.x,at.y,at.z)
  }
 }
 for(let j=0;j<steps;j++)for(let k=0;k<sides;k++){
  const a=j*(sides+1)+k,b=a+sides+1
  ix.push(a,a+1,b,b,a+1,b+1)
 }
 const geo=new T.BufferGeometry()
 geo.setAttribute('position',new T.Float32BufferAttribute(p,3))
 geo.setIndex(ix);geo.computeVertexNormals()
 return mesh(root,geo,mat)
}
export function plate(root,pts,material,z=0){
 const s=new T.Shape()
 pts.forEach(([x,y],i)=>i?s.lineTo(x,y):s.moveTo(x,y))
 return mesh(root,new T.ShapeGeometry(s),material,0,0,z)
}
const coat=[
 [0x183b47,0xf2ddbb,0xce714c,0x17383d,0x6bad96],
 [0x315259,0xe5f2e5,0xed8b79,0x252238,0x8bc8ac],
 [0x473661,0xf4e3ef,0xe4a850,0x292342,0x9d80c5],
 [0x4b292b,0xf6dbc0,0xce9162,0x251a29,0xd88e67],
 [0x3a4764,0xe3f2ee,0xe5ad6a,0x29324b,0x6da3cf],
 [0x43523b,0xe4dcc2,0xd98b62,0x202923,0x74aa81],
 [0x693448,0xf4ecdd,0xe4b08f,0x38293f,0xc98ba1],
 [0x252f48,0xdddfeb,0xe3b577,0x20263f,0x759cb7]
]
const avatars=['ren','lan','yu','han','mo','zhu','ling','hei']
function profile(data,role){
 if(role==='keeper')return 5
 if(role==='smith')return 3
 if(role==='scribe')return 2
 return Math.max(0,avatars.indexOf(data.id))
}
function iris(head,x,y,z,color,side,pet=false){
 const eye=joint(head,x,y,z)
 eye.rotation.y=side*(pet?.21:.33)
 const w=pet?.081:.072,h=pet?.102:.048
 const shape=new T.Shape()
 shape.moveTo(-w,-h*.08);shape.bezierCurveTo(-w*.49,h*.92,w*.54,h*.88,w,h*.04)
 shape.bezierCurveTo(w*.57,-h*.84,-w*.61,-h*.76,-w,-h*.08)
 mesh(eye,new T.ShapeGeometry(shape),light(pet?0xfff7ee:0xfff9ee))
 const dark=silk(pet?0x362129:0x302334,.44)
 if(!pet)strand(eye,[[-w*.99,0,.001],[-w*.49,h*.66,.006],[w*.34,h*.68,.006],[w*.99,h*.03,.001]],[.004,.011,.004],dark,.66,10,7)
 mesh(eye,'ball',dark,side*.004,pet?.002:-.001,.011,w*.52,h*.71,.023)
 mesh(eye,'ball',lacquer(color),side*.004,-h*.14,.029,w*.44,h*.45,.009)
 mesh(eye,'ball',light(0x201829),side*.006,h*.09,.034,w*.25,h*.49,.009)
 mesh(eye,'ball',light(0xfff9f2),-w*.19,h*.30,.043,w*.19,h*.16,.008)
 mesh(eye,'ball',light(0xffe3bb),w*.17,-h*.27,.038,w*.085,h*.08,.006)
 return eye
}
function hem(parent,mat,size,at,swing){
 const [x,y,z]=at
 const n=joint(parent,x,y,z)
 loft(n,[[-size,0.004,.015,.035],[-size*.89,.159,.033,.013],[-size*.37,.142,.054],[-.015,.109,.052],[.025,.055,.024]],mat,0,0,0,16)
 n.rotation.z=swing
 return n
}
function pleatedSkirt(parent,color){
 const strips=72, positions=[], colors=[], index=[]
 const rows=[[.594,.295,.201],[.621,.291,.199],[.739,.258,.176],[.908,.219,.143],[.985,.197,.126]]
 const main=new T.Color(color), lining=main.clone().lerp(new T.Color(0x080e1c),.45), stripe=new T.Color(0xa3a5a9)
 for(let j=0;j<rows.length;j++){
  const [y,width,depth]=rows[j]
  for(let i=0;i<=strips;i++){
   const angle=i/strips*Math.PI*2, valley=i%4===1, radius=valley?.938:1
   positions.push(radius*width*Math.sin(angle),y,radius*depth*Math.cos(angle))
   const tint=(valley?lining:main).clone()
   if((j===1||i%9===0)&&j<rows.length-1)tint.lerp(stripe,valley?.09:.19)
   colors.push(tint.r,tint.g,tint.b)
   if(j<rows.length-1&&i<strips){const a=j*(strips+1)+i,b=a+strips+1;index.push(a,a+1,b,b,a+1,b+1)}
  }
 }
 const geometry=new T.BufferGeometry()
 geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3))
 geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3))
 geometry.setIndex(index);geometry.computeVertexNormals()
 const fabric=silk(0xffffff,.91);fabric.vertexColors=true;fabric.side=T.DoubleSide
 return mesh(parent,geometry,fabric)
}
export function jadeAvatar(data={},skin={},role=''){
 const i=profile(data,role)
 const [ink,ivory,warm,,jade]=coat[i]
 const root=new T.Group(), rig=joint(root)
 const pale=silk(ivory), dark=silk(ink), stitch=lacquer(0xe0b981), lining=silk(warm,.62),
  tone=[0xebbd9f,0xffd5bf,0xf4c4b5,0xdfa98f][i%4],
  skinTone=silk(tone,.82),
  gem=lacquer(skin.id&&skin.id!=='natural'?hue((skin.hue||24)+16,.56,.54):jade)
 const subtle=silk(new T.Color(ivory).lerp(new T.Color(0xbcb7a8),.36),.76)
 const feminine=data.gender==='女生'&&role!=='smith'||[1,2,4,6].includes(i)
 const academy=feminine&&!role, waist=feminine?.173:.211
 const blouse=silk(academy?0xf0efe6:ivory,.82), jacket=silk(ink,.79)
 const stockings=silk(0xe9e5dc,.86), shoe=silk(academy?0x252224:0x263038,.60)
 loft(rig,[[.90,.147,.10],[.98,.20,.124],[1.13,waist,.110],[1.31,.213,.128],[1.43,.244,.143],[1.52,feminine?.246:.287,.122],[1.61,.152,.090],[1.665,.065,.063]],blouse)
 if(academy){
  pleatedSkirt(rig,[0x293747,0x313a4d,0x40344d,0x3c3540,0x34455a,0x3e493c,0x56364a][i]||0x313a4d)
  loft(rig,[[.945,.205,.126],[.971,.211,.131],[.994,.201,.127]],jacket)
  const bow=joint(rig,0,1.441,.145)
  for(const side of [-1,1]){
   strand(bow,[[0,0,0],[side*.068,.030,.010],[side*.10,.025,.003]],[.012,.030,.010],jacket,.31,15,8)
   strand(bow,[[0,-.008,0],[side*.030,-.063,.006],[side*.056,-.105,-.011]],[.014,.025,.008],jacket,.34,13,7)
  }
  mesh(bow,'ball',jacket,0,0,.015,.021,.025,.012)
 }else{
  loft(rig,[[.86,.155,.095],[.99,.215,.131],[1.14,.217,.146],[1.22,.212,.14]],dark)
  loft(rig,[[1.06,.211,.147],[1.084,.223,.150],[1.15,.214,.151],[1.16,.201,.136]],lining)
 }
 for(const side of [-1,1]){
  if(!academy)strand(rig,[[side*.184,1.54,.121],[side*.097,1.41,.153],[-side*.104,1.25,.132]],[.023,.037,.019],side>0?stitch:dark,.55)
  strand(rig,[[side*.063,1.65,.063],[side*.109,1.566,.118],[side*.148,1.506,.138]],[.016,.030,.010],academy?subtle:dark,.62)
 }
 if(!academy){
  const charm=joint(rig,.031,1.114,.151)
  mesh(charm,'ring',stitch,0,0,0,.063,.063,.039)
  mesh(charm,'marker',gem,0,0,.023,.043,.061,.022)
  for(const side of [1,-1])strand(charm,[[side*.035,-.01,.009],[side*.081,-.078,.027],[side*.094,-.269,.035]],[.009,.012,.002],side>0?stitch:lining,.66)
 }
 const cloak=joint(rig,0,1.41,-.124)
 if(!academy)for(const side of [-1,1]){
  const rear=hem(cloak,side>0?dark:subtle,i%3===0?.71:.87,[side*.12,-.18,0],side*.23)
  hem(rig,side>0?pale:dark,.40,[side*.144,1.085,.08],side*.17)
  strand(rear,[[side*.073,-.02,-.056],[side*.11,-.49,-.045],[side*.059,-.72,-.027]],[.010,.011,.002],stitch,.55,11,6)
 }
 const legs=[],knees=[],arms=[],elbows=[]
 for(const side of [-1,1]){
  const hip=joint(rig,side*(academy?.115:.135),academy?1.015:.965,0);legs.push(hip)
  if(academy)hip.scale.y=1.063
  loft(hip,[[-.474,.062,.065],[-.405,.069,.078],[-.182,.084,.092],[.025,.105,.086]],academy?stockings:dark)
  const knee=joint(hip,0,-.44,0);knees.push(knee)
  loft(knee,[[-.425,.049,.059,.015],[-.35,.052,.057],[-.205,.057,.067],[-.10,.066,.074],[.03,.067,.066]],academy?stockings:shoe)
  mesh(knee,'ball',shoe,0,-.417,.065,.069,.057,.124)
  if(academy){
   mesh(knee,'ball',shoe,0,-.379,.051,.071,.016,.065)
   mesh(knee,'box',stitch,.041*side,-.361,.054,.017,.008,.022)
  }else strand(knee,[[side*.052,-.12,.049],[side*.061,-.22,.046],[side*.048,-.36,.056]],[.007,.008,.006],stitch)
  const arm=joint(rig,side*(academy?.233:.258),1.48,0);arms.push(arm)
  arm.rotation.z=side*.18
  loft(arm,[[-.251,.052,.059],[-.19,.061,.065],[-.075,.077,.087],[.019,.093,.089],[.053,.053,.050],[.067,.015,.016]],blouse)
  const elbow=joint(arm,0,-.246,0);elbows.push(elbow)
  loft(elbow,[[-.204,.039,.045],[-.143,.044,.047],[-.061,.061,.065],[.018,.060,.064]],academy?blouse:jacket)
  loft(elbow,[[-.213,.042,.049],[-.185,.045,.05],[-.167,.047,.051]],academy?subtle:stitch)
  mesh(elbow,'ball',skinTone,0,-.245,.010,.043,.065,.028)
  mesh(elbow,'ball',skinTone,-side*.033,-.231,.030,.014,.034,.018)
 }
 loft(rig,[[1.57,.104,.077],[1.657,.101,.074],[feminine?1.725:1.690,.086,.069]],blouse)
 const head=joint(rig,0,1.91,0), {face,hair,lashes}=humanHead(head,feminine,i)
 if(feminine){
  for(const side of [-1,1])mesh(head,'ball',stitch,side*.133,-.111,.018,.010,.015,.009)
  if(i===2||i===4||i===6){
   const pin=joint(head,.125,.086,.112);pin.rotation.z=.31
   mesh(pin,'marker',gem,0,0,0,.012,.043,.009)
   mesh(pin,'ball',stitch,0,.041,0,.010,.010,.008)
  }
 }
 const staff=joint(elbows[1],.032,-.26,.040)
 staff.rotation.z=-.28
 if(!role){
  if(i%3===0){
   strand(staff,[[0,-.20,0],[0,.17,0],[0,.82,.07]],[.026,.036,.004],stitch,.55)
   mesh(staff,'marker',gem,0,.65,.021,.058,.43,.026)
   mesh(staff,'box',stitch,0,.176,0,.20,.038,.059)
  }else if(i%3===1){
   strand(staff,[[0,-.43,0],[0,.23,0],[0,.79,0]],[.022,.027,.023],dark,1)
   mesh(staff,'ring',stitch,0,.90,0,.125,.137,.099)
   mesh(staff,'marker',gem,0,.90,0,.064,.109,.059)
  }else{
   for(let fan=0;fan<9;fan++){
    const a=(fan-4)*.153
    strand(staff,[[0,0,0],[Math.sin(a)*.29,Math.cos(a)*.31,0],[Math.sin(a)*.54,Math.cos(a)*.53,0]],[.009,.037,.026],fan%2?lining:pale,.24,11,6)
   }
   mesh(staff,'marker',gem,0,.08,.01,.038,.065,.024)
  }
 }
 root.userData={rig,head,arms,legs,knees,elbows,cloak,staff,face,hair,lashes,jadeAvatar:true}
 return root
}

export function settleAvatar(model,t,dt,pace=0,move=null){
 const r=model.userData
 if(!r.jadeAvatar)return
 const phase=move?clamp(move.phase,0,1):0
 const wind=move?.name==='sweep'?Math.sin(phase*Math.PI):0
 const cast=move?.name==='cast'?Math.sin(phase*Math.PI):0
 const dodge=move?.name==='dodge'?Math.sin(phase*Math.PI):0
 const step=Math.sin(t*12.5)*pace
 const ease=(x,y,rate=13)=>T.MathUtils.damp(x,y,rate,dt)
 r.rig.rotation.y=ease(r.rig.rotation.y,wind*(-1.02+phase*2.2)+cast*.19)
 r.rig.rotation.z=ease(r.rig.rotation.z,dodge*.43+wind*(phase-.45)*.48+step*.065)
 r.rig.rotation.x=ease(r.rig.rotation.x,pace*.10+wind*.18+dodge*.23-cast*.12)
 r.rig.position.y=ease(r.rig.position.y,Math.abs(step)*.063-dodge*.36-wind*.12+cast*.075+Math.sin(t*2.1)*.008)
 r.head.rotation.y=ease(r.head.rotation.y,Math.sin(t*1.2)*.039*(1-pace))
 r.legs.forEach((leg,i)=>{
  const s=i?1:-1,progress=step*s
  leg.rotation.x=ease(leg.rotation.x,progress*.55+s*(wind*.22+dodge*.22))
  r.knees[i].rotation.x=ease(r.knees[i].rotation.x,Math.max(0,-progress)*.67+dodge*.70+wind*.13)
 })
 r.arms.forEach((arm,i)=>{
  const s=i?1:-1
  arm.rotation.x=ease(arm.rotation.x,-step*s*.39+(i?-wind*.88:-wind*.26)-cast*(i?1.04:.79))
  arm.rotation.z=ease(arm.rotation.z,s*(.18+cast*.50+dodge*.37)+(i?wind*(1.04-2.74*phase):wind*.33),20)
  r.elbows[i].rotation.x=ease(r.elbows[i].rotation.x,-.15-Math.abs(step)*.09-wind*(i?.68:.30)-cast*.53)
 })
 r.staff.rotation.z=ease(r.staff.rotation.z,-.28+wind*(phase*3.79-.59)-cast*.33,19)
 r.cloak.rotation.x=ease(r.cloak.rotation.x,.04+pace*.36+wind*.31+.046*Math.sin(t*3.9))
 const blink=.11+Math.min(1,Math.abs(Math.sin(t*.77))*16)*.89
 r.face.morphTargetInfluences[0]=r.lashes.morphTargetInfluences[0]=1-blink
 r.hair.rotation.x=ease(r.hair.rotation.x,pace*.015+wind*.021)
}

const petPalettes={
 natural:[0xc98a64,0xffeee0,0xc65554,0x744b46],
 sea:[0x7aaaa6,0xe9f5e9,0x518f9a,0x425869],
 ember:[0xdc8861,0xffdcbb,0xa63547,0x7b4c43],
 glacier:[0xb9c7df,0xfeeff4,0x626bb3,0x777da4],
 aurora:[0xa687c5,0xffe4f3,0x6389b4,0x68587d],
}
export function jadePet(skin={}){
 const id=skin.id||'natural'
 const [base,white,trim,brown]=petPalettes[id]||petPalettes.natural
 const fur=silk(base,.89), milk=silk(white,.89), shadow=silk(brown,.83), cheeks=silk(0xe99588,.79),
  scarf=silk(trim,.69), gold=lacquer(0xe1b681), gem=lacquer(id==='sea'?0x88d1bf:0xf5c090),
  muzzle=silk(0x45343f,.53)
 const root=new T.Group(), rig=joint(root)
 mesh(rig,'ball',fur,0,.45,-.18,.483,.473,.551)
 mesh(rig,'ball',milk,0,.443,.153,.379,.365,.366)
 const paws=[]
 for(const sign of [-1,1])for(const front of [-1,1]){
  const paw=joint(rig,sign*.28,.155,front*.315)
  mesh(paw,'ball',front>0?milk:fur,0,0,.026,.179,.141,.212)
  mesh(paw,'ball',cheeks,0,.027,.188,.104,.068,.039)
  paws.push(paw)
 }
 const head=joint(rig,0,.89,.238)
 mesh(head,'ball',fur,0,0,0,.559,.433,.433)
 for(const s of [-1,1]){
  const ear=joint(head,s*.36,.304,-.04);ear.rotation.z=-s*.30
  mesh(ear,'ball',fur,0,.039,0,.222,.221,.121)
  mesh(ear,'ball',shadow,0,.047,.076,.149,.153,.070)
  mesh(ear,'ball',milk,0,.028,.125,.082,.107,.028)
  mesh(head,'ball',milk,s*.255,-.118,.216,.275,.266,.238).rotation.z=s*.29
  strand(head,[[s*.354,-.078,.237],[s*.445,-.118,.220],[s*.489,-.166,.183]],[.079,.060,.002],milk,.64,10)
  mesh(head,'ball',cheeks,s*.267,-.128,.407,.081,.043,.019)
  for(let dots=0;dots<3;dots++)mesh(head,'ball',gold,s*(.237+dots*.031),-.116+dots*.006,.421,.007,.007,.006)
 }
 mesh(head,'ball',milk,0,-.149,.343,.242,.144,.184)
 mesh(head,'ball',muzzle,0,-.09,.51,.065,.044,.036)
 mesh(head,'ball',light(0xffeed9),-.016,-.079,.539,.017,.010,.005)
 for(const s of [-1,1])strand(head,[[0,-.124,.52],[s*.054,-.184,.511],[s*.098,-.175,.495]],[.005,.011,.003],muzzle,.67,9,7)
 const eyes=[-1,1].map(s=>iris(head,s*.205,.043,.432,0x9e6857,s,true))
 const tail=joint(rig,0,.38,-.61)
 strand(tail,[[0,0,0],[.29,.17,-.18],[.56,.42,-.13],[.66,.69,.08],[.67,.83,.188]],
     [.112,.171,.223,.172,.006],fur,.88,22,13)
 strand(tail,[[.56,.525,-.075],[.65,.696,.097],[.67,.83,.191]],[.146,.16,.003],milk,.89,11,12)
 loft(rig,[[.585,.296,.270,.239],[.613,.338,.285,.234],[.686,.319,.275,.238],[.704,.287,.255,.240]],scarf)
 mesh(rig,'ball',gold,.062,.593,.518,.067,.072,.031)
 mesh(rig,'marker',gem,.062,.589,.55,.039,.054,.023)
 if(id==='sea'){
  for(let fin=0;fin<3;fin++)mesh(rig,'ball',gem,-.273-fin*.046,.64-fin*.034,.448,.073,.019,.13).rotation.z=.57
 }else if(id==='ember'){
  plate(rig,[[-.14,.63],[.08,.60],[-.017,.36],[-.071,.42],[-.129,.38]],scarf,.535)
 }else if(id==='glacier'){
  for(let ray=0;ray<6;ray++){
   const angle=ray*Math.PI/3
   mesh(head,'marker',gem,Math.sin(angle)*.07,.42+Math.cos(angle)*.07,-.033,.021,.088,.016).rotation.z=-angle
  }
 }else if(id==='aurora'){
  const crescent=mesh(head,new T.TorusGeometry(.105,.025,8,28,Math.PI*1.63),gold,-.164,.399,.11)
  crescent.rotation.z=.91
  mesh(head,'marker',milk,-.299,.449,.131,.031,.042,.025)
 }
 root.userData={rig,head,eyes,tail,paws,jadePet:true}
 return root
}
export function settlePet(model,state,t,active){
 const d=model.userData, sleep=state==='sleep'
 const bounce=active&&state==='play'?Math.abs(Math.sin(t*8.3))*.36:0
 d.rig.position.y=sleep?-.18:bounce+.012*Math.sin(t*3.3)
 d.rig.scale.y=sleep?.8:1+.025*Math.sin(t*3.5)
 d.rig.rotation.z=sleep?-.20:0
 d.tail.rotation.y=sleep?-.43:Math.sin(t*(active?7:2.8))*(active?.31:.13)
 d.head.rotation.x=sleep?.19:active&&state==='feed'?.22+.15*Math.sin(t*8):.03*Math.sin(t*2.2)
 d.head.rotation.z=active&&['groom','pet'].includes(state)?.19*Math.sin(t*5.3):-.045*Math.sin(t*1.8)
 const blink=.11+Math.min(1,Math.abs(Math.sin(t*.68))*12)*.89
 d.eyes.forEach(eye=>eye.scale.y=sleep?.09:blink)
 d.paws.forEach((paw,i)=>{paw.rotation.x=bounce*Math.sin(t*8+i*4)*1.4})
}
