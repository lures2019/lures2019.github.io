let model
const base = 'onnx-community/Kokoro-82M-v1.1-zh-ONNX'

async function loadModel() {
  const {KokoroTTS} = await import('https://cdn.jsdelivr.net/npm/@uzen/kokoro-js@1.2.4/+esm')
  const options = { voicePath:'https://huggingface.co/'+base+'/resolve/main/voices', dtype:'fp32' }
  if (self.navigator.gpu) {
    try { return await KokoroTTS.from_pretrained(base,{...options,device:'webgpu',dtype:'q4f16'}) } catch {}
  }
  return KokoroTTS.from_pretrained(base,{...options,device:'wasm'})
}

self.onmessage = async ({data:{id,text,speed,lang}}) => {
  try {
    model ||= loadModel().catch(error=>{model=null;throw error})
    const engine = await model
    const raw = await engine.generate(text,{voice:lang==='zh'?'zf_001':'bf_vale',speed})
    const audio = new Float32Array(raw.audio)
    if (!audio.length) throw new Error('No audio samples')
    self.postMessage({id,audio,rate:raw.sampling_rate || 24000},[audio.buffer])
  } catch (error) {
    self.postMessage({id,error:String(error.message || error)})
  }
}
