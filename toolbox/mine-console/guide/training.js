const video=document.querySelector("#trainingVideo");
const status=document.querySelector("#trainingStatus");
let pending;
function seekChapter(){
  if(pending===undefined || !video.seekable.length || video.seekable.end(video.seekable.length-1)<pending)return;
  video.currentTime=pending;
  pending=undefined;
}
for(const event of ["loadedmetadata","progress","canplay"])video.addEventListener(event,seekChapter);
document.querySelector("#trainingChapters").addEventListener("click",event=>{
  const chapter=event.target.closest("button[data-start]");
  if(!chapter)return;
  pending=Number(chapter.dataset.start);
  seekChapter();
  status.textContent="正在打开「"+chapter.querySelector("strong").textContent+"」。";
  video.play().then(()=>{seekChapter();status.textContent="";}).catch(()=>{
    status.textContent="视频尚未就绪。可重试播放，或打开下方文字稿。";
  });
});
video.addEventListener("error",()=>{status.textContent="暂时无法播放。可重新打开播放器，或阅读下方文字稿。";});
