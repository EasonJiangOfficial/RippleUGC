import { chromium } from "playwright";
const B="http://localhost:3477";
const THEME=process.env.THEME??"light";
const b = await chromium.launch({ executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium" });
const c = await b.newContext({ storageState: "/tmp/shot-state/e2e_test_example_com.json", viewport:{width:1440,height:1100}, deviceScaleFactor:2 });
await c.addInitScript((t)=>{try{localStorage.setItem("theme",t)}catch{}}, THEME);
const p = await c.newPage();
await p.goto(`${B}/campaigns/cmt0o777a0002s506flve1j9d`, { waitUntil:"domcontentloaded" });
await p.waitForTimeout(5000);
console.log("theme:", await p.evaluate(()=>({dark:document.documentElement.classList.contains("dark"),bg:getComputedStyle(document.body).backgroundColor})));

const res = await p.evaluate(()=>{
  const svgs=[...document.querySelectorAll("svg.recharts-surface")];
  const target=svgs.map(s=>[s,s.querySelectorAll("path.recharts-curve").length]).sort((a,b)=>b[1]-a[1])[0][0];
  const curves=[...target.querySelectorAll("path.recharts-curve")];
  const existing=curves.map(c=>getComputedStyle(c).stroke);
  const g=target;
  const tokens=["--chart-1","--chart-2","--chart-3","--chart-4","--chart-5"];
  const H=target.clientHeight, step=Math.min(22,H/9);
  // hide originals, draw five clearly-offset 2px strokes with the tokens
  curves.forEach(c=>c.setAttribute("opacity","0"));
  tokens.forEach((t,i)=>{
    const clone=curves[0].cloneNode(true);
    clone.setAttribute("stroke",`var(${t})`);
    clone.setAttribute("stroke-width","2");
    clone.setAttribute("fill","none");
    clone.setAttribute("opacity","1");
    clone.setAttribute("transform",`translate(0, ${(i-2)*step})`);
    clone.removeAttribute("clip-path");g.appendChild(clone);
  });
  target.closest("div").scrollIntoView({block:"center"});
  const cs=getComputedStyle(document.documentElement);
  return { existing, resolved:tokens.map(t=>[t,cs.getPropertyValue(t).trim()]),
           id: target.getAttribute("data-forced")||"" , curves: curves.length};
});
console.log(JSON.stringify(res,null,1));
await p.waitForTimeout(800);
const el = await p.$("svg.recharts-surface >> nth=-1");
const box = await p.evaluate(()=>{
  const svgs=[...document.querySelectorAll("svg.recharts-surface")];
  const t=svgs.map(s=>[s,s.querySelectorAll("path.recharts-curve").length]).sort((a,b)=>b[1]-a[1])[0][0];
  const card=t.closest("section,[class*='chart-card'],[class*='rounded']")||t;
  const r=card.getBoundingClientRect();
  return {x:r.x,y:r.y,w:r.width,h:r.height};
});
console.log("box",box);
await p.screenshot({path:`/tmp/forced-${THEME}.png`, clip:{x:Math.max(0,box.x),y:Math.max(0,box.y),width:box.w,height:box.h}});
console.log("shot /tmp/forced-"+THEME+".png");
await b.close();
