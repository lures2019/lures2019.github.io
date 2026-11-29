import {escape as esc} from './core.js?v=1.5.0'

const modes={duo:'双人合作',couple:'情侣同行',family:'亲子陪练'}
const button=(label,action)=>'<button type="button" data-action="team-'+action+'">'+label+'</button>'
export function createTeam(api,{cards,notice,render,voice,artStyle}){
  let room=null, timer, polling=false, lastSignal=0, peer, mic, pendingOffer, incoming=[], audio, fingerprint='', visible=false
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
    const mark=JSON.stringify([next.code,next.paired,next.index,next.feedback,next.note,next.scores,Boolean(pendingOffer),peer?.connectionState])
    if(mark!==fingerprint){fingerprint=mark;render()}
  }
  async function poll(){
    if(!room||polling||document.hidden)return
    polling=true
    try{await apply(await request('status',{after:lastSignal}))}
    catch(error){if(/房间|过期|加入/.test(error.message)){reset();notice(error.message)}}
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
    if(!room)return section+'<div class="grid"><section class="panel"><h2>创建房间</h2><form class="stack" id="team-create"><label>组队模式<select name="mode">'+Object.entries(modes).map(([key,label])=>'<option value="'+key+'">'+label+'</option>').join('')+'</select></label><p class="quiet-text">从当前生词本选取最多 12 个词，仅加入房间的队友可见。亲子模式由创建者当家长。</p><button class="primary">创建邀请</button></form></section><section class="panel"><h2>加入房间</h2><form class="stack" id="team-join"><label>队友的邀请码<input name="code" required maxlength="12" autocomplete="off" spellcheck="false"></label><button>加入</button></form></section></div>'
    section+='<div class="stack"><section class="panel"><div class="spread"><div><h2>'+modes[room.mode]+'</h2><p>邀请码 <strong>'+esc(room.code)+'</strong> · '+(room.paired?'队友已加入':'等待队友')+'</p></div><div class="actions">'+button('复制邀请码','copy')+button('离开房间','leave')+'</div></div>'+
      (room.paired?'<div class="actions">'+(peer?button('关闭语音','mute'):button(pendingOffer?'接受语音邀请':'开启语音','voice'))+(peer?'<span class="pill">'+(peer.connectionState==='connected'?'语音已连接':'语音连接中')+'</span>':'')+'</div>':'')+'</section>'
    if(room.paired){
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
  async function act(action){
    try{
      if(action==='copy'){await navigator.clipboard.writeText(room.code);notice('已复制邀请码。')}
      if(action==='leave'){await request('leave');reset()}
      if(action==='cheer')await apply(await request('cheer'))
      if(action==='listen'&&room.active)voice(room.active.text)
      if(action==='voice')await startVoice()
      if(action==='mute')stopVoice()
    }catch(error){if(action==='voice')stopVoice();notice(error.message||'本次操作未完成。')}
  }
  async function submit(action,data){
    try{
      if(action==='create'){
        const words=cards().filter(word=>word.en.length<=100&&word.zh.length<=220).slice(0,12).map(word=>[word.en,word.zh])
        if(!words.length)throw new Error('请先添加至少一个带中文义项的生词。')
        await apply(await request('create',{mode:data.get('mode'),words}))
      }
      if(action==='join')await apply(await request('join',{code:data.get('code').trim().toUpperCase()}))
      if(action==='answer')await apply(await request('answer',{answer:data.get('answer').trim(),index:room.index}))
    }catch(error){notice(error.message||'组队操作没有完成。');poll()}
  }
  return {html,act,submit,resume,pause}
}

