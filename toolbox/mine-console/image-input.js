// Read dimensions before decoding. Bitmap and canvas memory are bounded independently of source pixels.
export const IMAGE_LIMITS = Object.freeze({bytes:64*1024*1024, pixels:180000000, side:65535, workPixels:4194304, workSide:3072});
const formats = ["image/jpeg","image/png","image/webp"];
const ascii = (view,offset,n) => String.fromCharCode(...new Uint8Array(view.buffer,view.byteOffset+offset,n));
const u24 = (view,k) => view.getUint16(k,true) + 65536*view.getUint8(k+2);

function orientation(data,offset=0) {
  if(data.byteLength-offset<8)return 1;
  if(ascii(data,offset,4)==="Exif")offset+=6;
  if(data.byteLength-offset<8)return 1;
  const word=data.getUint16(offset),little=word===0x4949;
  if((!little&&word!==0x4d4d)||data.getUint16(offset+2,little)!==42)return 1;
  const ifd=offset+data.getUint32(offset+4,little);
  if(ifd+2>data.byteLength)return 1;
  const end=Math.min(data.byteLength,ifd+2+data.getUint16(ifd,little)*12);
  for(let i=ifd+2;i+12<=end;i+=12) {
    if(data.getUint16(i,little)===274 && data.getUint16(i+2,little)===3 && data.getUint32(i+4,little)===1){
      const value=data.getUint16(i+8,little);
      return value>=1 && value<=8 ? value : 1;
    }
  }
  return 1;
}

async function dimensions(file) {
  const first = new DataView(await file.slice(0,65536).arrayBuffer());
  async function read(at,n) {
    if(at+n>file.size)throw Error("图片数据截断，请重新选择完整原件。");
    if(at+n<=first.byteLength)return new DataView(first.buffer,at,n);
    return new DataView(await file.slice(at,at+n).arrayBuffer());
  }
  if(first.byteLength<16)throw Error("图片内容过短。");
  let width=0,height=0,rotation=1;
  if(first.getUint16(0)===0xffd8) {
    let at=2;
    for(let i=0;i<4096 && at+4<=file.size;i++){
      const tag=await read(at,4);
      if(tag.getUint8(0)!==255)break;
      const marker=tag.getUint8(1);
      if(marker===255){at++;continue;}
      if(marker===0xda||marker===0xd9)break;
      const len=tag.getUint16(2);
      if(len<2)break;
      if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)){
        const sof=await read(at+4,5);height=sof.getUint16(1);width=sof.getUint16(3);
      } else if(marker===225 && len>=14) {
        const hd=await read(at+4,6);
        if(ascii(hd,0,4)==="Exif")rotation=orientation(await read(at+4,len-2));
      }
      at+=len+2;
    }
  } else if(first.byteLength>=24 && first.getUint32(0)===0x89504e47 && first.getUint32(4)===0x0d0a1a0a && ascii(first,12,4)==="IHDR"){
    width=first.getUint32(16);height=first.getUint32(20);
    for(let at=8,i=0;at+12<=file.size && i<8192;i++){
      const header=await read(at,8),len=header.getUint32(0),tag=ascii(header,4,4);
      if(tag==="eXIf" && len<=65536){rotation=orientation(await read(at+8,len));break;}
      if(tag==="IEND")break;
      at+=len+12;
    }
  } else if(ascii(first,0,4)==="RIFF" && ascii(first,8,4)==="WEBP"){
    for(let at=12,i=0;at+8<=file.size && i<8192;i++){
      const hd=await read(at,8),tag=ascii(hd,0,4),len=hd.getUint32(4,true);
      if(tag==="VP8X"){const h=await read(at+8,10);width=1+u24(h,4);height=1+u24(h,7);}
      else if(!width&&tag==="VP8 "){const h=await read(at+8,10);width=h.getUint16(6,true)&0x3fff;height=h.getUint16(8,true)&0x3fff;}
      else if(!width&&tag==="VP8L"){const h=await read(at+8,5),dims=h.getUint32(1,true);width=1+(dims&0x3fff);height=1+((dims>>>14)&0x3fff);}
      else if(tag==="EXIF"&&len<=65536)rotation=orientation(await read(at+8,len));
      at+=8+len+(len%2);
    }
  }
  if(!width||!height)throw Error("无法读取 JPEG、PNG 或 WebP 尺寸，请在相册另存后重试。");
  return rotation>=5 ? {width:height,height:width,swapsAxes:true} : {width,height,swapsAxes:false};
}

export async function prepareImage(file) {
  if(!file || !file.size || file.size>IMAGE_LIMITS.bytes)throw Error("请选择 64 MiB 以内的 JPEG、PNG 或 WebP。");
  if(file.type&&!formats.includes(file.type))throw Error("支持 JPEG、PNG、WebP，请先转换格式。");
  const {width,height,swapsAxes}=await dimensions(file);
  if(Math.max(width,height)>IMAGE_LIMITS.side || width*height>IMAGE_LIMITS.pixels)throw Error("图片超过 1.8 亿像素或单边 65,535 像素，请先在相册等比缩小。");
  const scale=Math.min(1,IMAGE_LIMITS.workSide/Math.max(width,height),Math.sqrt(IMAGE_LIMITS.workPixels/(width*height)));
  const workWidth=Math.max(1,Math.round(width*scale)),workHeight=Math.max(1,Math.floor(height*scale));
  const safeWidth=Math.max(1,Math.min(workWidth,Math.floor(IMAGE_LIMITS.workPixels/workHeight)));
  // Keep the decoder's default EXIF handling. Older Android WebView rejects
  // the explicit "from-image" enum even when it applies orientation by default.
  const opts={resizeQuality:"high"};
  if(scale<1){opts.resizeWidth=safeWidth;opts.resizeHeight=workHeight;}
  let bm;
  try {
    bm=await createImageBitmap(file,opts);
    // WebView 110 can resize before rotating. Retry only if the two measured
    // axes are exactly reversed, without increasing the pixel budget.
    if(swapsAxes && scale<1 && safeWidth!==workHeight && bm.width===workHeight && bm.height===safeWidth){
      bm.close();
      bm=await createImageBitmap(file,{...opts,resizeWidth:workHeight,resizeHeight:safeWidth});
    }
  }
  catch {throw Error("本机无法解码这张图片，请重选完整原件或在相册缩小后重试。");}
  if(bm.width!==safeWidth||bm.height!==workHeight){
    bm.close();throw Error("浏览器解码的图片方向或尺寸异常，请在相册按当前方向另存后重试。");
  }
  return {bm,width,height};
}

export function originalBoxes(detections,bm,width,height) {
  return detections.map(d=>({...d,box:d.box.map((x,i)=>{
    const original=i%2?height:width,work=i%2?bm.height:bm.width;
    return Math.min(original,Math.max(0,x*original/work));
  })}));
}

export async function brightenForReview(bitmap){
  const canvas=document.createElement("canvas");
  canvas.width=bitmap.width;canvas.height=bitmap.height;
  const context=canvas.getContext("2d",{willReadFrequently:true});
  context.drawImage(bitmap,0,0);
  const pixels=context.getImageData(0,0,canvas.width,canvas.height);
  const lut=Uint8Array.from({length:256},(_,i)=>Math.round(255*(i/255)**.7));
  for(let i=0;i<pixels.data.length;i+=4){
    for(let c=0;c<3;c++)pixels.data[i+c]=lut[pixels.data[i+c]];
  }
  context.putImageData(pixels,0,0);
  try{return await createImageBitmap(canvas);}
  finally{canvas.width=canvas.height=1;}
}
