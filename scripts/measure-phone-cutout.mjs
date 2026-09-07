import fs from "node:fs";
import { decodePNG } from "./png-decode.mjs";
const buf=fs.readFileSync("public/landing/devices/phone-frame.png");
const img=decodePNG(buf);
console.log("intrinsic", img.w, "x", img.h, "channels", img.ch);
if(img.ch!==4){ console.log("NO ALPHA — cannot measure a cut-out"); process.exit(0); }
const A=(x,y)=>img.data[(y*img.w+x)*4+3];
// The screen hole is the transparent region NOT connected to the outside.
// Flood fill transparency from the border to mark "outside".
const outside=new Uint8Array(img.w*img.h);
const st=[];
for(let x=0;x<img.w;x++){ st.push([x,0],[x,img.h-1]); }
for(let y=0;y<img.h;y++){ st.push([0,y],[img.w-1,y]); }
while(st.length){ const [x,y]=st.pop();
  if(x<0||y<0||x>=img.w||y>=img.h) continue;
  const i=y*img.w+x; if(outside[i]) continue; if(A(x,y)>16) continue;
  outside[i]=1; st.push([x+1,y],[x-1,y],[x,y+1],[x,y-1]);
}
let minX=1e9,minY=1e9,maxX=-1,maxY=-1;
for(let y=0;y<img.h;y++) for(let x=0;x<img.w;x++){
  const i=y*img.w+x;
  if(A(x,y)<=16 && !outside[i]){ if(x<minX)minX=x; if(x>maxX)maxX=x; if(y<minY)minY=y; if(y>maxY)maxY=y; }
}
const w=maxX-minX+1, h=maxY-minY+1;
console.log("screen hole bbox  x",minX,"y",minY,"w",w,"h",h);
console.log("as % of device    left",(minX/img.w*100).toFixed(3),"top",(minY/img.h*100).toFixed(3),
            "width",(w/img.w*100).toFixed(3),"height",(h/img.h*100).toFixed(3));
// corner radius: on the hole's top row, how far in does the hole start?
// Walk down from minY and find where the hole's left edge reaches minX.
let r=0;
for(let y=minY;y<minY+Math.floor(h/2);y++){
  let x=minX; while(x<=maxX && !(A(x,y)<=16 && !outside[y*img.w+x])) x++;
  if(x<=minX+1){ r=y-minY; break; }
}
console.log("corner radius ~",r,"px  ->",(r/w*100).toFixed(3),"% of screen width /",(r/h*100).toFixed(3),"% of screen height");
