import * as T from './review-three.vendor.js?v=2.1.0'
import {silk,lacquer,hue,joint,mesh,loft,strand,plate} from './review-jade.js?v=2.3.1'

const palettes=[
 [0x607b80,0xded6c2,0xd08860],[0x527e9b,0xc2e5df,0xe4b28b],[0xb4817b,0xffeaca,0x8f607e],
 [0x4d6256,0xeee1c0,0xc57f50],[0x477367,0xd8dfbd,0xc4784b],[0xa67458,0xffdfb8,0x3f7880],
 [0x444c66,0xdfc7ad,0xd58e44],[0x658270,0xeee1c2,0x989fdb],[0x4f6569,0xd3bf94,0xaf835c],
 [0xc39464,0xf1d8a7,0x9c4f47]
]
function animalColors(family,data){
 const [a,b,c]=palettes[family], t=(Number(data.id?.split('-').at(-1))||0)%10
 const variation=hue(data.hue??family*32,.43,.48)
 const mixed=(color,v)=>new T.Color(color).lerp(variation,v)
 return {base:silk(mixed(a,t?.38:.1)),pale:silk(mixed(b,t?.18:0)),ink:silk(0x29313c),
  trim:silk(mixed(c,t?.24:.08)),gold:lacquer(0xe6b783),jade:lacquer(variation),
  dark:silk(mixed(a,.06).multiplyScalar(.44)),glow:new T.MeshBasicMaterial({color:b})}
}
function eye(head,s,x,y,z,m){
 mesh(head,'ball',m.ink,s*x,y,z,.055,.066,.041).rotation.y=s*.22
 mesh(head,'ball',m.gold,s*x-s*.008,y-.021,z+.028,.030,.035,.012)
 mesh(head,'ball',m.glow,s*x-.012,y+.019,z+.037,.017,.015,.007)
}
function saddle(root,y,z,m,width=.42){
 loft(root,[[y-.15,width+.084,.46,z],[y,width+.04,.47,z],[y+.055,width,.38,z]],m.trim)
 mesh(root,'ball',m.dark,0,y+.062,z,width,.121,.382)
 mesh(root,'ball',m.gold,0,y+.09,z+.24,width*.85,.065,.109)
 for(const s of [-1,1]){
  strand(root,[[s*width*.61,y+.14,z],[s*(width+.03),y-.075,z+.12],[s*width,y-.18,z+.23]],[.020,.045,.009],m.gold,.53,10,7)
  mesh(root,'marker',m.jade,s*(width+.072),y-.12,z+.16,.030,.085,.055)
 }
}
function horn(head,s,start,m,length){
 const [x,y,z]=start
 strand(head,[[s*x,y,z],[s*(x+.15*length),y+.035,z-.027],[s*(x+.33*length),y+.12*length,z+.016],
  [s*(x+.42*length),y+.27*length,z+.047]],[.10,.097,.049,.002],m.pale,.82,17,10)
}
function quad(root,f,m){
 const bodies={
  0:[1.15,.38,.37,.80,.50,.40],2:[.84,.36,.32,.77,.42,.47],
  3:[1.13,.57,.48,.85,.53,.50],5:[1.12,.34,.34,.69,.42,.35],
  9:[1.0,.48,.38,.79,.56,.50]
 }
 const [y,x,r,long,neck,headZ]=bodies[f]
 mesh(root,'ball',m.base,0,y,-.205,x,r,long)
 mesh(root,'ball',m.pale,0,y-r*.20,.165,x*.80,r*.80,long*.63)
 const neckPath=[[0,y-.06,.23],[0,y+.21,.40],[0,y+neck,.64]]
 strand(root,neckPath,[x*.76,x*.63,x*.47],m.base,.84,18,13)
 const head=joint(root,0,y+neck*.93,.66+headZ*.29)
 const fox=f===2, yak=f===3, lion=f===9, deer=f===5
 mesh(head,'ball',m.base,0,0,0,(yak||lion)?.376:.277,.285,(yak||lion)?.365:.300)
 mesh(head,'ball',m.pale,0,-.101,(fox||deer)?.394:.298,(yak||lion)?.321:.179,.158,fox?.252:.217)
 mesh(head,'ball',m.dark,0,-.044,fox?.622:.48,(yak||lion)?.142:.073,.073,.058)
 const eyes=[-1,1]
 for(const s of eyes){
  eye(head,s,(yak||lion)?.264:.174,.025,(yak||lion)?.252:.224,m)
  const ear=joint(head,s*(yak?.30:.21),.226,-.041)
  ear.rotation.z=s*(yak?-1.02:-.44)
  strand(ear,[[0,0,0],[0,.148,.013],[0,fox?.361:.231,.018]],[.105,.109,.004],m.base,.55,12,9)
  strand(ear,[[0,.038,.062],[0,.146,.057],[0,fox?.287:.193,.033]],[.068,.066,.002],m.trim,.54,9,7)
  if(yak)horn(head,s,[.236,.147,-.033],m,.92)
  if(deer){
   const p=[[s*.141,.199,-.079],[s*.239,.377,-.084],[s*.344,.616,-.224],[s*.410,.812,-.285]]
   strand(head,p,[.065,.050,.034,.003],m.gold,.82)
   for(let k=1;k<=2;k++){
    const [a,b,c]=p[k]
    strand(head,[[a,b,c],[a+s*.020,b+.123,c+.126],[a-s*.027,b+.233,c+.144]],
      [.042,.029,.002],m.gold,.94)
   }
  }
 }
 if(f===0)for(let k=0;k<6;k++){
  const a=.33-k*.109
  strand(head,[[0,a,-.135],[-.095,a-.112,-.26],[-.128,a-.18,-.42]],[.088,.113,.002],m.dark,.5,10)
 }
 if(lion)for(let i=0;i<12;i++){
  const a=i*Math.PI/6
  const tu=joint(head,Math.sin(a)*.30,Math.cos(a)*.30,-.098)
  tu.rotation.z=-a
  strand(tu,[[0,0,0],[0,.159,-.081],[.059,.258,-.203]],[.108,.133,.003],i%3?m.trim:m.gold,.71,13)
 }
 const legs=[]
 for(const s of [-1,1])for(const side of [-1,1]){
  const g=joint(root,s*x*.71,y-.12,side*(long*.68)-.24);legs.push(g)
  const length=y-.16
  loft(g,[[-length,.092,.104,.035],[-length*.78,.072,.082],[-length*.54,.103,.103],
   [-length*.34,.111,.115],[-.012,yak?.169:.139,yak?.166:.14]],m.base,0,0,0,16)
  mesh(g,'ball',m.dark,0,-length+.063,.048,yak?.142:.100,.063,.145)
  if(fox||lion)for(let nail=-1;nail<=1;nail++)mesh(g,'ball',m.pale,nail*.058,-length+.046,.138,.031,.027,.037)
 }
 saddle(root,y+r*.76,-.20,m,x*.77)
 const tails=[]
 const count=fox?9:1
 for(let j=0;j<count;j++){
  const off=count===1?0:j-4
  const pivot=joint(root,0,y+.045,-long*.88-.20)
  pivot.rotation.y=off*.125
  const length=fox?.90+Math.abs(off)*.035:.83
  const end=fox?.81-Math.abs(off)*.095:f===0?-.63:-.10
  strand(pivot,[[0,0,0],[0,.26,-.30],[off*.080,end*.60,-length*.68],[off*.116,end,-length]],
    fox?[.079,.159,.182,.003]:[.060,.087,.096,.002],f===0?m.dark:m.base,.78)
  if(fox)strand(pivot,[[off*.077,end*.61,-length*.68],[off*.097,end*.83,-length*.85],[off*.117,end,-length]],
    [.144,.112,.003],m.pale,.78,10)
  tails.push(pivot)
 }
 return {head,legs,tails}
}
function flight(root,m,f){
 const ocean=f===1
 const high=ocean?1.02:1.12
 const torso=joint(root,0,high,0)
 mesh(torso,'ball',m.base,0,0,-.078,ocean?.62:.351,ocean?.389:.446,ocean?.92:.68)
 mesh(torso,'ball',m.pale,0,-.193,.104,ocean?.555:.30,.281,.667)
 const head=joint(torso,0,ocean?.074:.34,ocean?.751:.462)
 mesh(head,'ball',ocean?m.base:m.pale,0,0,0,ocean?.487:.287,ocean?.318:.309,.330)
 for(const s of [-1,1])eye(head,s,ocean?.435:.193,.021,ocean?.131:.239,m)
 if(ocean)strand(head,[[-.32,-.021,.188],[0,-.122,.287],[.32,-.021,.188]],[.004,.013,.004],m.dark,.6)
 else{
  strand(head,[[0,-.04,.25],[0,-.051,.432],[0,-.179,.478],[0,-.203,.393]],[.116,.098,.052,.003],m.gold,.73,17)
  for(let j=0;j<5;j++){
   const a=j-2
   strand(head,[[a*.050,.195,-.15],[a*.081,.276,-.274],[a*.104,.260,-.408]],[.043,.067,.003],m.pale,.38)
  }
 }
 const tails=[],wings=[]
 for(const s of [-1,1]){
  const wing=joint(torso,s*(ocean?.420:.232),.037,-.161)
  wing.rotation.z=s*.13
  const length=ocean?1.25:1.80
  strand(wing,[[0,0,0],[s*.32,.135,.144],[s*length*.63,.203,.041],[s*length,.121,-.374]],
    ocean?[.255,.295,.179,.003]:[.185,.266,.179,.003],m.base,ocean?.50:.58,20)
  if(!ocean)for(let j=0;j<9;j++){
   const x=.165+j*.159, z=.063-j*.032, plume=.67+j*.02
   strand(wing,[[s*x,.065+j*.017,z],[s*(x+.130),.089+j*.017,z-plume*.56],
         [s*(x+.260),.070+j*.012,z-plume]],[.079,.114,.002],j>5?m.gold:j%2?m.pale:m.base,.33,13,8)
  }
  else for(let trail=1;trail<=3;trail++)
   strand(wing,[[s*.12,-.025,-trail*.076],[s*.445,-.016,-trail*.075],[s*.77,.033,-trail*.069]],[.011,.023,.001],m.gold,.43)
  wings.push(wing)
  const tail=joint(torso,s*.069,-.042,-.665)
  strand(tail,[[0,0,0],[s*.237,.072,-.412],[s*(ocean?.75:.48),.132,-.88]],[.175,.198,.003],ocean?m.base:m.pale,.58,18)
  tails.push(tail)
 }
 saddle(root,high+.291,-.23,m,ocean?.36:.26)
 if(ocean){
  const halo=mesh(root,'ring',m.gold,0,.21,.10,.94,.94,.76);halo.rotation.x=Math.PI/2
  halo.scale.set(1.44,1.05,.55)
 }else for(const s of [-1,1]){
  const toe=joint(torso,s*.158,-.306,.192)
  strand(toe,[[0,0,0],[s*.074,-.167,.085],[s*.095,-.224,.294]],[.064,.069,.020],m.gold)
  for(let i=-1;i<=1;i++)strand(toe,[[i*.050,-.19,.18],[i*.062,-.21,.286],[i*.065,-.247,.323]],[.030,.024,.001],m.dark,.61,8,7)
 }
 return {head,tails,wings,air:true}
}
function coils(root,m,f){
 const dragon=f===4, twist=joint(root)
 const points=dragon?
  [[-.87,.40,-.84],[-.53,.38,-.11],[.42,.59,-.16],[.78,.85,-.75],[.37,1.16,-.66],[-.16,1.35,-.20],[.14,1.52,.48]]:
  [[-1.03,.14,-.31],[-.55,.13,.61],[.49,.21,.54],[.78,.24,-.44],[.06,.29,-.68],[-.44,.53,-.10],[-.18,.91,.25],[.14,1.26,.43]]
 const sizes=dragon?[.026,.124,.171,.209,.237,.225,.174]:[.018,.135,.226,.237,.247,.24,.203,.18]
 strand(twist,points,sizes,m.base,1,37,15)
 strand(twist,points.map(([x,y,z],i)=>[x,y-sizes[i]*.46,z+.046]),sizes.map(x=>x*.70),m.pale,.67,37,13)
 for(let i=1;i<points.length-1;i++){
  const [x,y,z]=points[i]
  for(let j=0;j<2;j++){
   const spike=mesh(twist,'marker',j?m.jade:m.gold,x+.09*j,y+sizes[i]*.83,z+j*.115,.094,dragon?.165:.070,.122)
   spike.rotation.z=(i-j)*.23
  }
 }
 const [x,y,z]=points.at(-1), head=joint(twist,x,y,z+.084)
 mesh(head,'ball',m.base,0,0,0,dragon?.293:.283,dragon?.268:.205,.340)
 mesh(head,'ball',m.pale,0,-.096,.285,dragon?.235:.218,.125,.26)
 const tips=[],wings=[]
 for(const s of [-1,1]){
  eye(head,s,.199,.019,.252,m)
  if(dragon){
   horn(head,s,[.181,.159,-.094],m,.84)
   const whisker=joint(head,s*.178,-.042,.365);tips.push(whisker)
   strand(whisker,[[0,0,0],[s*.233,.079,.082],[s*.334,.276,.066],[s*.404,.418,-.087]],[.019,.027,.016,.002],m.gold,.51)
   for(let k=0;k<3;k++)strand(head,[[s*.226,.086-k*.054,-.05],[s*.373,.135-k*.065,-.141],
      [s*.441,.172-k*.090,-.283]],[.070,.080,.002],k%2?m.jade:m.trim,.53)
  }else{
   strand(head,[[0,-.094,.421],[s*.037,-.128,.563],[s*.068,-.145,.634]],[.016,.013,.001],m.trim,.55)
  }
 }
 if(dragon){
  for(const side of [-1,1]){
   const plume=joint(twist,side*.11,1.10,-.39);wings.push(plume)
   for(let f=0;f<6;f++){
    const length=.48+f*.082
    strand(plume,[[0,0,0],[side*length*.50,.24-f*.024,-.13-f*.017],[side*length,.36-f*.030,-.26-f*.060]],[.044,.066,.002],f%2?m.pale:m.gold,.39,13,7)
   }
   const leg=joint(twist,side*.34,.84,-.35)
   strand(leg,[[0,.03,0],[side*.17,-.139,.156],[side*.172,-.282,.26]],[.082,.079,.033],m.base,.85)
   for(let i=0;i<3;i++)strand(leg,[[side*.17+i*.032,-.274,.255],[side*.181+i*.032,-.334,.36]],[.029,.002],m.gold)
  }
  saddle(twist,1.00,-.52,m,.246)
 }else saddle(twist,.55,-.479,m,.25)
 return {head,tails:tips,wings,air:dragon,motionBody:twist}
}
function tortoise(root,m){
 const shell=joint(root,0,.47,-.16)
 loft(shell,[[0,.54,.79],[.08,.719,.92],[.22,.687,.858],[.46,.56,.705],[.61,.33,.47],[.67,.008,.025]],m.base)
 loft(shell,[[.016,.531,.761],[.054,.695,.882],[.10,.724,.912],[.133,.682,.894]],m.gold,0,0,0,40)
 for(let i=0;i<7;i++){
  const a=(i/7)*2*Math.PI
  const closer=mesh(shell,new T.CylinderGeometry(.174,.141,.069,6),i%3?m.jade:m.trim,
    Math.sin(a)*.387,.434+Math.cos(a)*.026,.53*Math.cos(a))
  closer.rotation.z=-Math.sin(a)*.46;closer.rotation.x=Math.cos(a)*.45
 }
 mesh(shell,new T.CylinderGeometry(.25,.194,.052,6),m.pale,0,.63,0)
 const legs=[]
 for(const s of [-1,1])for(const end of [-1,1]){
  const g=joint(root,s*.489,.364,end*.542-.17);legs.push(g)
  mesh(g,'ball',m.base,s*.09,-.151,.05,.201,.192,.272).rotation.z=s*.42
  for(let n=0;n<3;n++)mesh(g,'marker',m.pale,s*.143+n*.043,-.185,.264,.039,.038,.095)
 }
 const head=joint(root,0,.531,.821)
 mesh(head,'ball',m.base,0,.082,.096,.267,.217,.350)
 mesh(head,'ball',m.pale,0,-.022,.243,.211,.138,.241)
 for(const s of [-1,1])eye(head,s,.164,.122,.323,m)
 strand(root,[[0,.36,-.98],[.119,.39,-1.212],[.25,.46,-1.353]],[.113,.079,.003],m.dark,.76)
 saddle(shell,.731,-.025,m,.288)
 return {head,legs}
}
export function jadeMount(data={}){
 const family=(data.family??0)%10,m=animalColors(family,data),mount=new T.Group(),rig=joint(mount)
 const features=family===1||family===6?flight(rig,m,family):family===4||family===7?coils(rig,m,family):
    family===8?tortoise(rig,m):quad(rig,family,m)
 const style=(Number(data.id?.split('-').at(-1))||0)%10
 const crest=features.head
 if(style>=7){
  mesh(crest,'marker',m.jade,0,.22,.264,.073,.15,.041)
  for(const side of [-1,1])strand(crest,[[side*.07,.19,.237],[side*.137,.24,.213],[side*.173,.332,.148]],[.017,.029,.002],m.gold,.63)
 }else if(style>=4){
  for(const side of [-1,1]){
   mesh(crest,'ring',m.gold,side*.22,-.03,.154,.072,.091,.035)
   mesh(crest,'marker',m.jade,side*.22,-.136,.172,.047,.083,.031)
  }
 }
 mount.userData={rig,jadeMount:true,...features}
 return mount
}
export function settleMount(model,t){
 const d=model.userData
 d.rig.position.y=d.air?.085+Math.sin(t*2.6)*.081:Math.sin(t*2.25)*.017
 d.head.rotation.z=.049*Math.sin(t*1.59)
 if(d.motionBody)d.motionBody.rotation.y=.14*Math.sin(t*1.43)
 d.wings?.forEach((p,i)=>p.rotation.z=(i?-1:1)*(.17+.34*Math.sin(t*3.0)))
 d.tails?.forEach((p,i)=>p.rotation.x=.11*Math.sin(t*2.87+i*.25))
}
export function jadeRelic({id}={}){
 const root=new T.Group(), dark=silk(0x243447), jade=lacquer(0x66a49b), gold=lacquer(0xe4b380),
   red=silk(0xab484e), pearl=silk(0xf5e1ba), azure=lacquer(0x7898c4)
 const petal=(a,y,r,mat)=>mesh(root,'ball',mat,Math.sin(a)*r,y,Math.cos(a)*r,.112,.24,.094)
 if(id==='tonic'){
  loft(root,[[.37,.04,.04],[.45,.394,.33],[.68,.42,.36],[.88,.218,.18],[1.01,.167,.144],
    [1.15,.261,.218],[1.36,.208,.19],[1.54,.091,.081],[1.64,.068,.071]],jade)
  mesh(root,'ring',gold,0,1.009,0,.187,.187,.09).rotation.x=Math.PI/2
  strand(root,[[0,1.62,0],[.03,1.73,.013],[.13,1.79,.02],[.22,1.72,.044]],[.072,.081,.032,.002],dark,.78)
  strand(root,[[.15,1.04,.117],[.313,.856,.193],[.202,.641,.347],[.14,.375,.423]],[.014,.023,.009,.002],red,.62)
 }else if(id==='elixir'){
  loft(root,[[.35,.126,.126],[.40,.34,.34],[.51,.33,.33],[.59,.212,.212]],gold)
  for(let j=0;j<10;j++){
   const angle=j*Math.PI/5
   const p=petal(angle,.74,.235,j%2?red:pearl);p.rotation.z=-Math.sin(angle)*.51;p.rotation.x=Math.cos(angle)*.51
  }
  mesh(root,'ball',azure,0,.972,0,.235,.323,.235)
  mesh(root,'marker',pearl,0,1.34,0,.124,.188,.124)
 }else if(id==='shield'){
  for(const [z,r,h,m] of [[-.05,.68,.114,dark],[.028,.638,.088,gold],[.1,.552,.068,jade]]){
   const face=mesh(root,new T.CylinderGeometry(r,r,h,24),m,0,1,z);face.rotation.x=Math.PI/2
  }
  mesh(root,'ring',gold,0,1,.145,.409,.409,.064)
  mesh(root,'marker',pearl,0,1,.189,.24,.34,.089)
 }else if(id==='blink'){
  const drape=joint(root,0,1.23,0);drape.rotation.z=-.14
  loft(drape,[[-.92,.047,.039,.24],[-.72,.566,.19,.074],[-.45,.50,.171],[-.21,.43,.15],[0,.333,.126],[.12,.144,.083]],azure)
  for(const s of [-1,1])strand(drape,[[s*.17,.106,.07],[s*.325,-.12,.093],[s*.49,-.47,.159],[s*.416,-.71,.234]],[.035,.046,.022,.005],gold,.63)
  mesh(drape,'marker',jade,0,-.03,.145,.115,.159,.049)
 }else if(id==='blade'){
  const blade=joint(root);blade.rotation.z=-.29
  strand(blade,[[0,.27,0],[0,.55,0],[0,.88,0]],[.057,.072,.039],dark,.74)
  for(let k=0;k<5;k++)mesh(blade,'ring',gold,0,.30+k*.084,0,.070,.072,.039).rotation.x=Math.PI/2
  plate(blade,[[-.12,.804],[-.038,.964],[.106,1.751],[.162,1.994],[.168,1.531],[.113,.961],[.073,.795]],pearl,.01)
  strand(blade,[[-.031,.90,.031],[.055,1.431,.039],[.157,1.956,.012]],[.031,.040,.002],jade,.61)
  mesh(blade,'box',gold,0,.805,0,.361,.056,.097)
 }else if(id==='rune'){
  const mat=silk(0xf1c572,.77);mat.side=T.DoubleSide
  plate(root,[[-.366,.322],[.339,.388],[.284,1.672],[-.294,1.711]],mat)
  const marks=[[[0,1.56],[.12,1.26],[.01,1.17]], [[-.14,1.38],[.17,1.38]], [[-.11,1.14],[.15,1.03],[.0,.895]],
   [[-.11,1.03],[-.023,.735],[.17,.58]], [[-.13,.64],[0,.56],[.131,.66]]]
  for(const strokes of marks)strand(root,strokes.map(([a,b])=>[a,b,.027]),[.025,.032,.004],red,.45,10,7)
 }else if(id==='hint'){
  loft(root,[[.61,.327,.303],[.67,.392,.365],[.716,.38,.344]],gold)
  loft(root,[[.71,.319,.31],[.864,.405,.371],[1.105,.388,.357],[1.273,.305,.278]],pearl,0,0,0,6)
  loft(root,[[1.26,.334,.313],[1.32,.39,.33],[1.49,.10,.085],[1.51,.04,.038]],dark,0,0,0,6)
  for(let j=0;j<6;j++){
   const a=j*Math.PI/3
   strand(root,[[Math.sin(a)*.320,.7,Math.cos(a)*.310],[Math.sin(a)*.401,.94,Math.cos(a)*.371],
      [Math.sin(a)*.319,1.27,Math.cos(a)*.285]],[.025,.023,.025],gold,.75,10,7)
  }
  mesh(root,'ring',gold,0,1.56,0,.110,.134,.084)
 }else{
  mesh(root,'ring',dark,0,1,0,.63,.63,.51)
  mesh(root,'ring',gold,0,1,.047,.50,.50,.36).rotation.y=.46
  mesh(root,'ring',jade,0,1,.083,.38,.38,.33).rotation.x=.6
  mesh(root,'marker',red,0,1.010,.107,.097,.396,.099).rotation.z=-.72
 }
 return root
}
