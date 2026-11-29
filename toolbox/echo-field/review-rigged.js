import * as T from './review-three.vendor.js?v=2.1.0'
import {GLTFLoader} from './review-gltf-loader.js?v=2.2.0'
import {clone} from './review-gltf-skeleton.js?v=2.2.0'

const packs = new Map()
const loader = new GLTFLoader()
const names = {
  idle:['idle','flying_idle','fly'],
  walk:['run','walk','fast_flying','fly'],
  sweep:['sword_attack','dagger_attack','staff_attack','attack','attack1','attack_1','bow_shoot'],
  cast:['spell1','bow_shoot','attack','sword_attack','dagger_attack','staff_attack'],
  counter:['attack','attack1','attack_1','headbutt','punch','jump'],
  dodge:['roll','jump','run'],
  hurt:['recievehit','receivehit','hitreact','hitrecieve','hit'],
  sleep:['sleep','sit','idle'],
  play:['jump','run','walk'],
  feed:['eat','idle'],
}
const loop = new Set(['idle','walk','sleep','play','feed'])
const adult = {
  ren:'warrior', lan:'rogue', yu:'ranger', han:'warrior',
  mo:'cleric', zhu:'ranger', ling:'rogue', hei:'warrior',
}
const villagers={keeper:'ranger',smith:'rogue',scribe:'cleric'}
const foes=['cactoro','dragon_evolved','goleling_evolved','orc_skull','goleling_evolved','dragon_evolved','ghost_skull','orc_skull','ghost_skull','cactoro']

function source(key){
  if(!packs.has(key)){
    packs.set(key,loader.loadAsync('./review-asset-'+key+'.glb?v=2.2.0')
      .catch(error=>{packs.delete(key);throw error}))
  }
  return packs.get(key)
}

export function installRig(actor,type,spec={},options={}){
  const key=type==='person'?villagers[options.role]||adult[spec.id]||'warrior':
    type==='pet'?'dog':foes[spec.family%foes.length]||'cactoro'
  const height=type==='person'?2.28:type==='pet'?1.63:options.boss?2.74:2.24
  source(key).then(gltf=>{
    if(actor.userData.disposed)return
    const visual=clone(gltf.scene)
    visual.updateMatrixWorld(true)
    const box=new T.Box3().setFromObject(visual), dimensions=box.getSize(new T.Vector3())
    if(!Number.isFinite(dimensions.y)||dimensions.y<.05)return
    const factor=height/dimensions.y, center=box.getCenter(new T.Vector3())
    visual.scale.multiplyScalar(factor)
    visual.position.set(-center.x*factor,-box.min.y*factor,-center.z*factor)
    const coloring=options.skin?.hue||0
    visual.traverse(node=>{
      if(!node.isMesh)return
      node.userData.sharedModelGeometry=true
      node.frustumCulled=false
      if(coloring&&type==='person'){
        const tint=mat=>{
          const recolor=mat.clone()
          if(recolor.color)recolor.color.setHSL(((coloring%360)+360)%360/360,.34,.74)
          return recolor
        }
        node.material=Array.isArray(node.material)?node.material.map(tint):tint(node.material)
      }else node.userData.sharedModelMaterial=true
    })
    actor.userData.rig.visible=false
    actor.add(visual)
    const mixer=new T.AnimationMixer(visual)
    const clips=new Map(gltf.animations.map(clip=>[clip.name.toLowerCase(),clip]))
    actor.userData.motion={mixer,clips,active:null,state:'',key,visual}
    animateRig(actor,'idle',0)
  }).catch(()=>{})
}

export function animateRig(actor,state,dt,duration){
  const track=actor?.userData?.motion
  if(!track)return false
  if(track.state!==state){
    const clip=names[state]?.map(name=>track.clips.get(name)).find(Boolean)||
      (state==='counter'?[...track.clips.values()].find(a=>/attack/i.test(a.name)):null)||
      track.clips.get('idle')||track.clips.values().next().value
    if(clip){
      const action=track.mixer.clipAction(clip)
      if(action!==track.active){
        const prev=track.active
        action.reset().setEffectiveTimeScale(duration?clip.duration/duration:1)
        action.setLoop(loop.has(state)?T.LoopRepeat:T.LoopOnce,loop.has(state)?Infinity:1)
        action.clampWhenFinished=true
        action.play()
        if(prev)action.crossFadeFrom(prev,.13,false)
      }
      track.active=action
    }
    track.state=state
  }
  track.mixer.update(dt)
  return true
}
