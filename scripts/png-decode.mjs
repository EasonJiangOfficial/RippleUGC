import zlib from "node:zlib";
/** Minimal PNG -> {w,h,rgba} decoder for 8-bit RGB/RGBA, no interlace. */
export function decodePNG(buf){
  let p=8, w=0,h=0,ct=0,bd=0; const idat=[];
  while(p<buf.length){
    const len=buf.readUInt32BE(p); const type=buf.toString("ascii",p+4,p+8); const d=buf.subarray(p+8,p+8+len);
    if(type==="IHDR"){ w=d.readUInt32BE(0); h=d.readUInt32BE(4); bd=d[8]; ct=d[9]; if(d[12]!==0) throw new Error("interlaced"); }
    else if(type==="IDAT") idat.push(d);
    else if(type==="IEND") break;
    p+=12+len;
  }
  if(bd!==8) throw new Error("bit depth "+bd);
  const ch = ct===6?4: ct===2?3: (()=>{throw new Error("colour type "+ct)})();
  const raw=zlib.inflateSync(Buffer.concat(idat));
  const stride=w*ch, out=Buffer.alloc(h*stride);
  let o=0;
  for(let y=0;y<h;y++){
    const f=raw[y*(stride+1)]; const line=raw.subarray(y*(stride+1)+1,(y+1)*(stride+1));
    for(let x=0;x<stride;x++){
      const a=x>=ch?out[o+x-ch]:0, b=y>0?out[o-stride+x]:0, c=(x>=ch&&y>0)?out[o-stride+x-ch]:0;
      let v=line[x];
      if(f===1)v+=a; else if(f===2)v+=b; else if(f===3)v+=(a+b)>>1;
      else if(f===4){const pa=Math.abs(b-c),pb=Math.abs(a-c),pc=Math.abs(a+b-2*c);v+=(pa<=pb&&pa<=pc)?a:(pb<=pc?b:c);}
      out[o+x]=v&255;
    }
    o+=stride;
  }
  return {w,h,ch,data:out};
}
export const px=(img,x,y)=>{const i=(y*img.w+x)*img.ch;return [img.data[i],img.data[i+1],img.data[i+2]];};
