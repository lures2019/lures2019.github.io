// Hash the entire original without buffering it in the WebView. Cancelling terminates this worker.
importScripts("./vendor/sha256.min.js");
self.onmessage=async ({data:file})=>{
  try{
    const fingerprint=self.sha256.create(),block=2*1024*1024;
    for(let at=0;at<file.size;at+=block){
      fingerprint.update(await file.slice(at,at+block).arrayBuffer());
      self.postMessage({done:Math.min(file.size,at+block)});
    }
    self.postMessage({sha:fingerprint.hex()});
  }catch(error){self.postMessage({error:error.message||"无法读取原录像。"});}
};
