import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import path from "node:path";
const BASE = "http://localhost:3477";
const OUT = process.env.SHOOT_OUT ?? "/tmp/gapshots";
mkdirSync(OUT, { recursive: true });
const b = await chromium.launch({ executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium" });
const SURFACES = JSON.parse(process.env.SURFACES);
const TAG = process.env.TAG ?? "full";
const STATE = process.env.STATE ?? "/tmp/shot-state/e2e_test_example_com.json";
for (const theme of (process.env.THEMES ?? "light,dark").split(",")) {
  for (const s of SURFACES) {
    const ctx = await b.newContext({ viewport: { width: 1440, height: 1100 }, storageState: STATE, deviceScaleFactor: 1 });
    await ctx.addInitScript((t) => { try { localStorage.setItem("theme", t); } catch {} }, theme);
    const p = await ctx.newPage();
    await p.goto(`${BASE}${s.path}`, { waitUntil: "domcontentloaded" });
    await p.waitForTimeout(s.settleMs ?? 4000);
    const h = await p.evaluate(() => {
      let best = document.documentElement, max = 0;
      for (const el of document.querySelectorAll("*")) {
        const cs = getComputedStyle(el);
        if (!/auto|scroll/.test(cs.overflowY)) continue;
        const d = el.scrollHeight - el.clientHeight;
        if (d > max) { max = d; best = el; }
      }
      return Math.min(best.scrollHeight + 80, 9000);
    });
    await p.setViewportSize({ width: 1440, height: Math.max(1100, h) });
    await p.waitForTimeout(1500);
    const st = await p.evaluate(() => ({ dark: document.documentElement.classList.contains("dark"), bg: getComputedStyle(document.body).backgroundColor, url: location.pathname }));
    const f = path.join(OUT, `${TAG}-${s.slug}-${theme}.png`);
    await p.screenshot({ path: f });
    console.log(f, JSON.stringify(st), "h=" + h);
    await ctx.close();
  }
}
await b.close();
