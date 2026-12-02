export const json=(body,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
export const fail=(message,status=400)=>json({error:message},status);
export const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
export const sha=async data=>hex(await crypto.subtle.digest("SHA-256",data));
const maxSize=256*1024;

export async function payload(request,max=maxSize){
  const raw=await request.body?.getReader();
  if(!raw)throw Error("没有提交内容。");
  let size=0;
  const chunks=[];
  for(;;){
    const {done,value}=await raw.read();
    if(done)break;
    size+=value.length;
    if(size>max){await raw.cancel();throw Error("提交内容超过本次限制。");}
    chunks.push(value);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}
export async function body(request,max){
  if(!request.headers.get("Content-Type")?.startsWith("application/json"))throw Error("需要 JSON 请求。");
  const value=JSON.parse(new TextDecoder().decode(await payload(request,max)));
  if(!value||typeof value!=="object"||Array.isArray(value))throw Error("提交格式不正确。");
  return value;
}
