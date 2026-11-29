import {escape as esc} from './core.js?v=1.5.0'

const modes={duo:'双人合作',couple:'情侣同行',family:'亲子陪练'}
const button=(label,action,value='')=>'<button type="button" data-action="team-'+action+'" data-value="'+esc(value)+'">'+label+'</button>'
const stories={date:['约会','你们沿着灯塔边的旧路散步，记下了新的共同回忆。'],marriage:['举行婚礼','灯海亮起，你们在港口互相许下承诺。'],private:['共度亲密夜晚','窗灯渐暗，你们度过了一个只属于彼此的夜晚。'],family:['计划组成家庭','你们决定开启家庭故事，明天可以继续下一章。'],welcome:['迎接孩子','摇篮备好了，你们一起迎来了家庭的新成员。'],home:['共同安排家务','你们分担了日常事务，给彼此留出了学习和休息时间。']}
function couple(rel){
 const proposals=['date','home']
 if(rel.bothAdult){
  if(!rel.married&&rel.bond>=8)proposals.push('marriage')
  if(rel.married&&rel.bond>=20)proposals.push('private')
  if(rel.married&&rel.bond>=25&&!rel.family)proposals.push('family')
  if(rel.canWelcome)proposals.push('welcome')
 }
 const pending=rel.pending
 const actions=pending?(pending.mine?'<p>等待对方确认 '+esc(stories[pending.kind][0])+'</p>':button('同意 '+stories[pending.kind][0],'relationship','accept:'+pending.kind))+button('取消邀请','relationship','cancel'):
   proposals.filter(key=>!rel.used.includes(key)).map(key=>button(stories[key][0],'relationship','propose:'+key)).join('')
 return '<section class="panel coupleSuite"><div class="spread"><h2>海湾小屋</h2><span class="pill">'+(rel.married?'已结婚':'情侣同行')+' · 亲密度 '+rel.bond+' / 100</span></div><progress aria-label="亲密度" value="'+rel.bond+'" max="100"></progress>'+
  (rel.event?'<p>'+esc(stories[rel.event][1])+'</p>':'<p>先从约会和共同安排家务开始，两个人分别确认每段故事。</p>')+(rel.family==='child'?'<p class="good">家庭故事 · 共同养育</p>':rel.family==='planned'?'<p>家庭故事 · 期待新的成员</p>':'')+
  '<div class="actions">'+actions+(!rel.adult?button('成人剧情确认','relationship','adult'):rel.bothAdult?'':'<small>等待对方自行确认成人剧情。</small>')+'</div></section>'
}
export function createTeam(api,{cards,notice,render,voice,artStyle}){
  let room=null, timer, polling=false, lastSignal=0, peer, mic, pendingOffer, incoming=[], audio, fingerprint='', visible=false
  let joining=false, checking=false, link=''
  const request=(action,data={})=>api.request('team','POST',{action,code:room?.code,...data})
  functions()
  function functions(){
    document.addEventListener('visibilitychange',()=>{if(visible&&!document.hidden)poll()})
    window.addEventListener('pagehide',()=>stopVoice(false))
  }
  function reset(){
    room=null;lastSignal=0;fingerprint='';pendingOffer=null;incoming=[]
    stopVoice(false)
    render()
  }
  async function apply(next){
    room=next
    const reconnected=Boolean(link)
    link=''
    for(const signal of next.signals||[]){
      if(signal.id<=lastSignal)continue
      lastSignal=signal.id
      if(signal.kind==='offer'){
        if(peer?.signalingState==='have-local-offer' && next.role==='guest'){
          await peer.setLocalDescription({type:'rollback'})
          await answerOffer(signal.payload)
        }else if(!peer)pendingOffer=signal.payload
      }
      if(signal.kind==='answer'&&peer?.signalingState==='have-local-offer'){
        await peer.setRemoteDescription(signal.payload);await drain()
      }
      if(signal.kind==='ice'){if(peer?.remoteDescription)await peer.addIceCandidate(signal.payload).catch(()=>{});else incoming.push(signal.payload)}
    }
    const mark=JSON.stringify([next.code,next.paired,next.index,next.feedback,next.note,next.scores,next.relationship,Boolean(pendingOffer),peer?.connectionState])
    if(mark!==fingerprint||reconnected){fingerprint=mark;render()}
  }
  async function poll(){
    if(!room||polling||document.hidden)return
    polling=true
    try{await apply(await request('status',{after:lastSignal}))}
    catch(error){
      if(error.kind==='request'&&/房间.*(?:不存在|已过期|已关闭)|已经离开|未加入/.test(error.message)){
        reset();notice(error.message)
      }else if(!link){link='连接中断，房间已保留。'+error.message;render()}
    }
    finally{polling=false}
  }
  function resume(){
    visible=true
    if(!timer)timer=setInterval(poll,2800)
    poll()
  }
  function pause(){
    visible=false
    clearInterval(timer);timer=null
    if(mic||peer)stopVoice(false)
  }
  async function signal(kind,payload){if(room)await request('signal',{kind,payload})}
  async function drain(){
    if(!peer?.remoteDescription)return
    const backlog=incoming;incoming=[]
    for(const candidate of backlog)await peer.addIceCandidate(candidate).catch(()=>{})
  }
  async function answerOffer(offer){
    await peer.setRemoteDescription(offer)
    pendingOffer=null
    await peer.setLocalDescription(await peer.createAnswer())
    await signal('answer',peer.localDescription.toJSON())
    await drain()
  }
  async function startVoice(){
    if(!room?.paired)throw new Error('队友加入后才能开启语音。')
    if(!navigator.mediaDevices?.getUserMedia||!window.RTCPeerConnection)throw new Error('当前浏览器暂不支持双人语音。')
    if(peer)return
    const accept=Boolean(pendingOffer)
    mic=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true},video:false})
    peer=new RTCPeerConnection({iceServers:[{urls:'stun:stun.l.google.com:19302'}]})
    mic.getTracks().forEach(track=>peer.addTrack(track,mic))
    peer.onicecandidate=event=>{if(event.candidate)signal('ice',event.candidate.toJSON()).catch(()=>{})}
    peer.ontrack=event=>{
      audio ||= document.createElement('audio')
      audio.autoplay=true;audio.srcObject=event.streams[0]||new MediaStream([event.track])
      audio.play().catch(()=>notice('点击语音按钮后重试播放远端声音。'))
    }
    peer.onconnectionstatechange=()=>{render();if(peer?.connectionState==='failed')notice('语音直连未建立，可以继续答题。')}
    if(accept){
      await answerOffer(pendingOffer)
    }else{
      await peer.setLocalDescription(await peer.createOffer())
      await signal('offer',peer.localDescription.toJSON())
    }
    render()
  }
  function stopVoice(update=true){
    peer?.close();peer=null
    mic?.getTracks().forEach(track=>track.stop());mic=null
    if(audio)audio.srcObject=null
    if(update)render()
  }
  function html(){
    let section='<h1>邀请组队</h1><p class="lede">用邀请码邀请熟人。组队时可分别开启自己的麦克风。</p>'
    if(!api.compatible)return section+'<section class="panel"><h2>此地址暂不支持联机</h2><p>请用正式网页或安卓应用进入组队。</p><a class="pill" href="'+esc(api.official)+'" target="_blank" rel="noopener">打开正式组队页面</a></section>'
    section+='<div class="teamConnection"><span role="status">'+esc(link||'同一个邀请链接支持手机和电脑。')+'</span>'+button(checking?'检查中…':'检查联机连接','check')+'</div>'
    if(!room)return section+'<div class="grid"><section class="panel"><h2>创建房间</h2><form class="stack" id="team-create"><label>组队模式<select name="mode">'+Object.entries(modes).map(([key,label])=>'<option value="'+key+'">'+label+'</option>').join('')+'</select></label><p class="quiet-text">从当前生词本选取最多 12 个词，仅加入房间的队友可见。亲子模式由创建者当家长。</p><button class="primary">创建邀请</button></form></section><section class="panel"><h2>加入房间</h2><form class="stack" id="team-join"><label>队友的邀请码<input name="code" required maxlength="12" autocomplete="off" spellcheck="false"></label><button>加入</button></form></section></div>'
    section+='<div class="stack"><section class="panel"><div class="spread"><div><h2>'+modes[room.mode]+'</h2><p>邀请码 <strong>'+esc(room.code)+'</strong> · '+(room.paired?'队友已加入':'等待队友')+'</p></div><div class="actions">'+button('复制邀请码','copy')+button('离开房间','leave')+'</div></div>'+
      (room.paired?'<div class="actions">'+(peer?button('关闭语音','mute'):button(pendingOffer?'接受语音邀请':'开启语音','voice'))+(peer?'<span class="pill">'+(peer.connectionState==='connected'?'语音已连接':'语音连接中')+'</span>':'')+'</div>':'')+'</section>'
    if(room.paired){
      if(room.mode==='couple'&&room.relationship)section+=couple(room.relationship)
      if(room.mode==='family'){artStyle('npc');section+='<div class="panel family-npc"><div class="npc-portrait" style="--npc-position:100% 50%" aria-hidden="true"></div><p>苏禾在档案馆等你们。遇到难词时，家长可以给孩子留一点思考时间。</p></div>'}
      const feedback=room.feedback?'<p class="'+(room.feedback.correct?'good':'bad')+'" role="status">'+(room.feedback.correct?'答对了。':'再试一次。参考答案 ') + esc(room.feedback.answer)+'</p>':''
      section+='<section class="panel"><div class="spread"><h2>双向词汇挑战</h2><span class="pill">'+room.index+' / '+room.total+'</span></div><progress value="'+room.index+'" max="'+room.total+'"></progress>'+
        (room.active?'<p class="prompt">'+esc(room.active.text)+'</p>':'<p class="good">本轮正反两个方向都已完成。</p>')+
        (room.active?.dir==='en-zh'?button('▶ 听英文','listen'):'')+
        (room.canAnswer?'<form class="answer" id="team-answer"><input name="answer" aria-label="组队答案" required maxlength="220" placeholder="'+(room.active.dir==='en-zh'?'写下中文':'写下英文')+'"><button class="primary">提交</button></form>':room.active?'<p class="quiet-text">等待队友作答。</p>':'')+
        (room.mode==='family'&&room.role==='host'&&room.active?'<div>'+button('给孩子加油','cheer')+'</div>':'')+
        '<p>'+esc(room.note||'')+'</p>'+feedback+'<small>你的正确答案 '+(room.scores[room.role]||0)+' · 队友 '+(room.scores[room.role==='host'?'guest':'host']||0)+'</small></section>'
    }
    return section+'</div>'
  }
  async function act(action,value){
    try{
      if(action==='check'){
        if(checking)return
        checking=true;render()
        try{
          await api.request('presence','POST')
          link='已连接联机服务。'
          if(room)await poll()
        }catch(error){link=error.message}
        finally{checking=false;render()}
      }
      if(action==='copy'){await navigator.clipboard.writeText(room.code);notice('已复制邀请码。')}
      if(action==='leave'){await request('leave');reset()}
      if(action==='cheer')await apply(await request('cheer'))
      if(action==='listen'&&room.active)voice(room.active.text)
      if(action==='voice')await startVoice()
      if(action==='mute')stopVoice()
      if(action==='relationship'){
        const [operation,kind]=value.split(':')
        if(operation==='adult'&&!confirm('你已年满 18 岁，愿意开启本房间的虚构成人关系剧情吗？'))return
        await apply(await request('relationship',{operation,kind,confirm:operation==='adult',after:lastSignal}))
      }
    }catch(error){if(action==='voice')stopVoice();notice(error.message||'本次操作未完成。')}
  }
  async function submit(action,data){
    if(joining)return
    joining=true
    notice(action==='create'?'正在创建邀请…':action==='join'?'正在加入房间…':'正在提交答案…')
    try{
      if(action==='create'){
        const words=cards().filter(word=>word.en.length<=100&&word.zh.length<=220).slice(0,12).map(word=>[word.en,word.zh])
        if(!words.length)throw new Error('请先添加至少一个带中文义项的生词。')
        await apply(await request('create',{mode:data.get('mode'),words}))
      }
      if(action==='join')await apply(await request('join',{code:data.get('code').trim().toUpperCase()}))
      if(action==='answer')await apply(await request('answer',{answer:data.get('answer').trim(),index:room.index}))
      notice(action==='create'?'房间已创建。':action==='join'?'已加入房间。':'已提交。')
    }catch(error){notice(error.message||'组队操作没有完成。');poll()}
    finally{joining=false}
  }
  return {html,act,submit,resume,pause}
}

