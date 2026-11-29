import * as T from './review-three.vendor.js?v=2.1.0'

const use=new Map()
const asset=(name,ext)=>new URL('./review-human-'+name+'.'+ext+'?v=2.3.1',import.meta.url).href
let ready

function decode(binary){
 const view=new DataView(binary)
 if(view.getUint32(0,false)!==0x45464832)throw new Error('Unsupported character geometry.')
 let offset=4
 const count=()=>{const value=view.getUint32(offset,true);offset+=4;return value}
 const array=(length,factor,signed=true,indices=false)=>{
  const data=indices?new Uint16Array(length):new Float32Array(length)
  for(let i=0;i<length;i++,offset+=2)data[i]=(signed?view.getInt16(offset,true):view.getUint16(offset,true))/factor
  return data
 }
 const parts=[]
 for(let part=0;part<5;part++){
  const vertices=count(), entries=count(), blink=count()
  const surface=new T.BufferGeometry()
  surface.setAttribute('position',new T.BufferAttribute(array(vertices*3,20000),3))
  surface.setAttribute('uv',new T.BufferAttribute(array(vertices*2,65535,false),2))
  surface.setAttribute('normal',new T.BufferAttribute(array(vertices*3,32767),3))
  surface.setIndex(new T.BufferAttribute(array(entries,1,false,true),1))
  if(blink){
   surface.morphAttributes.position=[new T.BufferAttribute(array(vertices*3,20000),3)]
   surface.morphTargetsRelative=true
  }
  parts.push(surface)
 }
 if(offset!==binary.byteLength)throw new Error('Incomplete character geometry.')
 return parts
}
function texture(loader,name){
 return loader.loadAsync(asset(name,'webp')).then(map=>{
  map.colorSpace=T.SRGBColorSpace
  map.anisotropy=2
  return map
 }).catch(()=>null)
}
export function loadHumanMeshes(){
 if(ready)return ready
 const loader=new T.TextureLoader(), eyes=texture(loader,'eyes'), brows=texture(loader,'brows'), lashes=texture(loader,'lashes')
 ready=Promise.all(['f','m'].map(async letter=>{
  const geometry=fetch(asset(letter,'bin')).then(response=>{
   if(!response.ok)throw new Error('Character mesh could not be loaded.')
   return response.arrayBuffer()
  }).then(decode)
  const [parts,skin,iris,hair,brow,lash]=await Promise.all([geometry,texture(loader,'skin-'+letter),eyes,texture(loader,'hair-'+letter),brows,lashes])
  use.set(letter,{parts,skin,iris,hair,brow,lash})
 }))
 return ready
}
export function humanHead(parent,feminine,style){
 const {parts,skin,iris,hair,brow,lash}=use.get(feminine?'f':'m')
 const skinTint=[0xffeee3,0xfff7ed,0xffedf0,0xe7c9b9,0xfff1ef,0xf2dfd0,0xffe9dd,0xf2dad5][style]
 const skinMaterial=new T.MeshStandardMaterial({map:skin,color:skin?skinTint:0xe9bca5,roughness:.74,
  emissive:0xffc9b4,emissiveMap:skin,emissiveIntensity:.062})
 const eyeMaterial=new T.MeshStandardMaterial({map:iris,color:0xfff6ec,alphaTest:.48,roughness:.32})
 const hairMaterial=new T.MeshStandardMaterial({map:hair,color:0xb6afad,alphaTest:.30,alphaToCoverage:true,
  side:T.DoubleSide,roughness:.67})
 const browMaterial=new T.MeshStandardMaterial({map:brow,color:feminine?0xe1d4cd:0xcac2bb,alphaTest:.29,alphaToCoverage:true,side:T.DoubleSide,roughness:.97})
 const lashMaterial=new T.MeshStandardMaterial({map:lash,color:feminine?0xbfb1ad:0xd2c4be,alphaTest:.28,alphaToCoverage:true,side:T.DoubleSide,roughness:.91})
 const meshes=[skinMaterial,eyeMaterial,hairMaterial,browMaterial,lashMaterial].map((material,index)=>{
  const item=new T.Mesh(parts[index],material)
  item.userData.sharedModelGeometry=true;parent.add(item);return item
 })
 const width=[1.01,.99,.977,1.069,.962,1.027,1.02,.98][style]
 const height=[1.026,1.01,1.041,1.012,1.058,1.023,1.00,1.057][style]
 parent.scale.set(width,height,1)
 return {face:meshes[0],hair:meshes[2],lashes:meshes[4]}
}
