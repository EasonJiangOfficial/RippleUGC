// Texture-rule auditor for the living design spec.
//
// The rule: "never under text blocks smaller than display sizes". Twice now a
// human pass plated the blocks that LOOKED like body copy and missed 11px
// micro text -- an eyebrow and an inactive toggle label. This walks every text
// leaf inside a .dl-grain surface, measures its computed font-size, and walks
// up to the surface looking for an opaque backing. It is the assertion; eyes
// are not.
//
// Usage: dev server on 3142, then `node e2e/visual/design-language-grain-audit.mjs`.
// Exits non-zero on any violation so it can gate.

import { chromium } from "playwright";
const b = await chromium.launch({ executablePath:"/Applications/Chromium.app/Contents/MacOS/Chromium" });
const p = await (await b.newContext({viewport:{width:1440,height:1200}})).newPage();
await p.goto("http://localhost:3142/review/harness/design-language",{waitUntil:"networkidle"});
await p.waitForTimeout(900);
const out = await p.evaluate(()=>{
  const DISPLAY_MIN = 32; // below this is "sub-display" per the texture rule
  const bad = [];
  for (const surf of document.querySelectorAll(".dl-grain")) {
    for (const el of surf.querySelectorAll("*")) {
      // leaf text nodes only
      const txt = [...el.childNodes].filter(n=>n.nodeType===3 && n.textContent.trim()).map(n=>n.textContent.trim()).join(" ");
      if (!txt) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs >= DISPLAY_MIN) continue;
      // walk up to the grain surface looking for an opaque backing
      let shielded = false;
      for (let n = el; n && n !== surf; n = n.parentElement) {
        const bg = getComputedStyle(n).backgroundColor;
        if (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") { shielded = true; break; }
      }
      if (!shielded) bad.push({ text: txt.slice(0,40), px: fs, cls: String(el.className).slice(0,34) });
    }
  }
  return bad;
});
console.log("sub-display text on grain WITHOUT an opaque plate:", out.length);
for (const r of out) console.log(`  ${String(r.px).padStart(5)}px  "${r.text}"  .${r.cls}`);
await b.close();
if (out.length > 0) process.exit(1);
