const video=document.querySelector("#trainingVideo");
const status=document.querySelector("#trainingStatus");
const bundled=/\bMineConsoleAndroid\//.test(navigator.userAgent);
let prepared,url;
function useBundledVideo(){
  if(!bundled)return;
  if(!prepared){
    // The APK holds this small film. A blob lets WebView seek locally without
    // relying on Range behavior in intercepted WebResourceResponse streams.
    prepared=fetch(video.querySelector("source").src).then(async response=>{
      if(!response.ok)throw Error("无法读取安装包内的视频。");
      url=URL.createObjectURL(await response.blob());
      video.src=url;
    }).catch(error=>{prepared=null;throw error;});
  }
  return prepared;
}
if(bundled)useBundledVideo().catch(()=>{status.textContent="暂时无法读取内置视频。可重试章节，或阅读下方文字稿。";});
window.addEventListener("pagehide",event=>{if(url&&!event.persisted)URL.revokeObjectURL(url);});
let pending;
function seekChapter(){
  if(pending===undefined || !video.seekable.length || video.seekable.end(video.seekable.length-1)<pending)return;
  video.currentTime=pending;
  pending=undefined;
}
for(const event of ["loadedmetadata","progress","canplay"])video.addEventListener(event,seekChapter);
document.querySelector("#trainingChapters").addEventListener("click",async event=>{
  const chapter=event.target.closest("button[data-start]");
  if(!chapter)return;
  status.textContent="正在打开「"+chapter.querySelector("strong").textContent+"」。";
  try{
    if(bundled)await useBundledVideo();
    pending=Number(chapter.dataset.start);
    seekChapter();
    await video.play();
    seekChapter();status.textContent="";
  }catch{
    status.textContent="视频尚未就绪。可重试播放，或打开下方文字稿。";
  }
});
video.addEventListener("error",()=>{status.textContent="暂时无法播放。可重新打开播放器，或阅读下方文字稿。";});
