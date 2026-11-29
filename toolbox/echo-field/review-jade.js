import * as T from './review-three.vendor.js?v=2.1.0'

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
export function jadeAvatar(data={},skin={},role=''){
 const i=profile(data,role)
 const [ink,ivory,warm,hairInk,jade]=coat[i]
 const root=new T.Group(), rig=joint(root)
 const pale=silk(ivory), dark=silk(ink), stitch=lacquer(0xe0b981), lining=silk(warm,.62),
  hair=silk(hairInk,.43), gleam=silk(new T.Color(hairInk).lerp(new T.Color(jade),.28),.44),
  skinTone=silk([0xf0bea1,0xffcfb7,0xf5c1b1,0xdfa486][i%4],.82), warmSkin=silk(0xcd8b7c,.75),
  gem=lacquer(skin.id&&skin.id!=='natural'?hue((skin.hue||24)+16,.56,.54):jade)
 const subtle=silk(new T.Color(ivory).lerp(new T.Color(0xbcb7a8),.36),.76)
 const feminine=data.gender==='女生'&&role!=='smith'||[1,2,4,6].includes(i)
 const waist=feminine?.18:.21
 loft(rig,[[.81,.128,.09],[.94,.20,.127],[1.13,waist,.122],[1.36,.235,.15],[1.49,.275,.133],[1.59,.16,.10],[1.65,.068,.064]],pale)
 loft(rig,[[.83,.171,.104],[.97,.209,.13],[1.10,.213,.146],[1.18,.205,.145],[1.21,.191,.136]],dark)
 loft(rig,[[1.08,.205,.146],[1.10,.225,.151],[1.19,.215,.151],[1.20,.20,.139]],lining)
 for(const side of [-1,1]){
  strand(rig,[[side*.184,1.54,.131],[side*.097,1.41,.167],[-side*.104,1.25,.155]],[.023,.049,.019],side>0?stitch:dark,.55)
  strand(rig,[[side*.085,1.64,.067],[side*.11,1.56,.138],[side*.144,1.51,.153]],[.025,.033,.012],dark,.75)
 }
 const charm=joint(rig,.031,1.145,.158)
 mesh(charm,'ring',stitch,0,0,0,.076,.076,.045)
 mesh(charm,'marker',gem,0,0,.023,.048,.073,.022)
 for(const side of [1,-1])strand(charm,[[side*.035,-.01,.009],[side*.081,-.078,.027],[side*.094,-.269,.035]],[.009,.016,.002],side>0?stitch:lining,.66)
 const cloak=joint(rig,0,1.41,-.124)
 const ribbons=[]
 for(const side of [-1,1]){
  const rear=hem(cloak,side>0?dark:subtle,i%3===0?.71:.87,[side*.12,-.18,0],side*.23)
  const strip=hem(rig,side>0?pale:dark,feminine?.47:.40,[side*.144,1.085,.08],side*.17)
  strand(rear,[[side*.073,-.02,-.056],[side*.11,-.49,-.045],[side*.059,-.72,-.027]],[.010,.011,.002],stitch,.55,11,6)
  ribbons.push(rear,strip)
 }
 const legs=[],knees=[],arms=[],elbows=[]
 for(const side of [-1,1]){
  const hip=joint(rig,side*.135,.96,0);legs.push(hip)
  loft(hip,[[-.50,.069,.077],[-.42,.076,.088],[-.16,.111,.104],[.025,.112,.093]],dark)
  const knee=joint(hip,0,-.44,0);knees.push(knee)
  loft(knee,[[-.44,.068,.093,.032],[-.36,.073,.082],[-.17,.078,.078],[.03,.082,.077]],silk(0x222b39,.48))
  mesh(knee,'ball',silk(0x29323a),0,-.423,.078,.080,.058,.133)
  strand(knee,[[side*.052,-.12,.049],[side*.065,-.22,.049],[side*.055,-.36,.066]],[.008,.012,.007],stitch)
  const arm=joint(rig,side*.247,1.48,0);arms.push(arm)
  arm.rotation.z=side*.18
  loft(arm,[[-.27,.067,.070],[-.19,.10,.099],[-.076,.112,.118],[.033,.082,.087],[.067,.022,.025]],pale)
  const elbow=joint(arm,0,-.246,0);elbows.push(elbow)
  loft(elbow,[[-.195,.072,.076],[-.166,.092,.092],[-.063,.144,.116],[.012,.075,.074]],side<0&&i%2===0?lining:dark)
  loft(elbow,[[-.171,.079,.085],[-.150,.095,.096],[-.124,.114,.102]],stitch)
  mesh(elbow,'ball',skinTone,0,-.244,.012,.061,.082,.051)
  mesh(elbow,'ball',skinTone,-side*.046,-.227,.038,.024,.047,.035)
 }
 loft(rig,[[1.57,.058,.057],[1.73,.068,.057],[1.79,.079,.070]],skinTone)
 const head=joint(rig,0,1.91,0)
 loft(head,[[-.20,.039,.047,.059],[-.176,.090,.077,.049],[-.124,.151,.119,.024],[-.050,.190,.139,.013],
  [.033,.199,.147,.009],[.122,.191,.136,0],[.186,.148,.112,-.005],[.220,.07,.053,-.012],[.225,.005,.006,-.012]],skinTone)
 mesh(head,'ball',hair,0,.062,-.064,.212,.232,.165)
 mesh(head,'ball',hair,0,.161,-.018,.205,.119,.176)
 mesh(head,'ball',skinTone,0,-.061,.158,.025,.037,.024)
 strand(head,[[-.044,-.119,.149],[-.014,-.124,.164],[.012,-.124,.164],[.037,-.115,.151]],[.003,.007,.003],warmSkin,.54,9,7)
 const eyes=[],hairTips=[]
 for(const side of [-1,1]){
  eyes.push(iris(head,side*.084,-.017,.150,jade,side))
  strand(head,[[side*.031,.052,.163],[side*.075,.064,.160],[side*.132,.052,.143]],[.003,.010,.003],hair,.60,9,7)
  mesh(head,'ball',skinTone,side*.19,-.049,-.016,.033,.065,.032)
  mesh(head,'ball',warmSkin,side*.202,-.049,.004,.011,.032,.015)
  mesh(head,'ring',stitch,side*.204,-.112,.003,.026,.036,.027)
  const lock=joint(head,side*.156,.19,-.035)
  const long=i%2===1||feminine
  strand(lock,[[0,0,0],[side*.051,-.090,-.028],[side*.063,-.251,-.035],[side*.048,long?-.57:-.33,-.01]],
      [.094,.083,.058,.002],hair,.72)
  strand(lock,[[side*.014,-.013,.044],[side*.055,-.14,.021],[side*.064,long?-.41:-.27,.009]],
      [.024,.028,.002],gleam,.45)
  hairTips.push(lock)
  if(i===1||i===4||i===6||role==='keeper'){
   mesh(head,'marker',gem,side*.136,.144,.124,.039,.063,.026).rotation.z=side*.28
   strand(head,[[side*.09,.16,.109],[side*.197,.203,.08],[side*.259,.231,.075]],[.006,.011,.004],stitch,.45)
  }
 }
 for(let f=0;f<6;f++){
  const n=f-2.4
  strand(head,[[n*.044+.024,.197,-.031],[n*.063+.038,.203,.078],[n*.058-.011,.142,.155],
      [n*.071-.054,.030+Math.abs(n)*.009,.155]],[.087,.068,.042,.002],f===1||f===4?gleam:hair,.65)
 }
 if([0,3,5,7].includes(i)){
  mesh(head,'ball',hair,0,.207,-.123,.113,.142,.104)
  mesh(head,'ring',stitch,0,.284,-.126,.087,.041,.05)
 }else{
  const ornament=joint(head,.12,.20,-.076);ornament.rotation.z=.42
  for(let f=0;f<5;f++){
   const angle=f*2*Math.PI/5
   mesh(ornament,'ball',f%2?lining:pale,Math.sin(angle)*.046,Math.cos(angle)*.045,.043,.025,.041,.023).rotation.z=-angle
  }
  mesh(ornament,'ball',gem,0,0,.062,.024,.024,.019)
 }
 const staff=joint(elbows[1],.042,-.26,.044)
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
 root.userData={rig,head,arms,legs,knees,elbows,cloak,staff,eyes,hairTips,ribbons,jadeAvatar:true}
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
 r.rig.position.y=ease(r.rig.position.y,Math.abs(step)*.063-dodge*.36-wind*.12+cast*.075)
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
 r.hairTips.forEach((strand,i)=>{strand.rotation.x=ease(strand.rotation.x,pace*.21+wind*.38+.048*Math.sin(t*4+i))})
 const blink=.11+Math.min(1,Math.abs(Math.sin(t*.77))*16)*.89
 r.eyes.forEach(eye=>eye.scale.y=blink)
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
