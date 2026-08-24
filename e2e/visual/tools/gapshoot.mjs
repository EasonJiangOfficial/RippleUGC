import { chromium } from "playwright";
import { mkdirSync, existsSync } from "node:fs";
import path from "node:path";

const BASE = "http://localhost:3477";
const OUT = process.env.SHOOT_OUT ?? "/tmp/gapshots";
const STATE = process.env.STATE ?? "/tmp/shot-state/e2e_test_example_com.json";
const CHROMIUM = "/Applications/Chromium.app/Contents/MacOS/Chromium";
const EMAIL = "e2e-test@example.com";
const PASSWORD = "TestPassword123!";
mkdirSync(OUT, { recursive: true });
mkdirSync("/tmp/shot-state", { recursive: true });

const browser = await chromium.launch({ executablePath: CHROMIUM });

if (!existsSync(STATE) || process.env.RELOGIN) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);
  if (page.url().includes("/login")) {
    await page.click('input[type="email"]');
    await page.locator('input[type="email"]').pressSequentially(EMAIL, { delay: 20 });
    await page.click('input[type="password"]');
    await page.locator('input[type="password"]').pressSequentially(PASSWORD, { delay: 20 });
    await Promise.all([
      page.waitForURL((u) => !u.pathname.includes("/login"), { timeout: 25000 }).catch(() => {}),
      page.click('button[type="submit"]'),
    ]);
    await page.waitForTimeout(2000);
  }
  console.log("login ->", page.url());
  await ctx.storageState({ path: STATE });
  await ctx.close();
}

const SURFACES = JSON.parse(process.env.SURFACES);
const THEMES = (process.env.THEMES ?? "light,dark").split(",");
const TAG = process.env.TAG ?? "x";

for (const theme of THEMES) {
  for (const s of SURFACES) {
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 1100 },
      deviceScaleFactor: 1,
      storageState: STATE,
    });
    await ctx.addInitScript((t) => { try { localStorage.setItem("theme", t); } catch {} }, theme);
    const page = await ctx.newPage();
    await page.goto(`${BASE}${s.path}`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(s.settleMs ?? 3500);

    const info = await page.evaluate(() => {
      const out = {
        dark: document.documentElement.classList.contains("dark"),
        bg: getComputedStyle(document.body).backgroundColor,
        url: location.pathname,
        grids: [],
      };
      for (const g of document.querySelectorAll('[class*="grid-cols-2"]')) {
        const cs = getComputedStyle(g);
        if (cs.display !== "grid") continue;
        const kids = [...g.children].map((k) => {
          const r = k.getBoundingClientRect();
          // content height = bottom of last visible descendant - top of card
          let maxB = r.top;
          for (const d of k.querySelectorAll("*")) {
            const dr = d.getBoundingClientRect();
            if (dr.height > 0 && dr.bottom > maxB) maxB = dr.bottom;
          }
          return {
            h: Math.round(r.height),
            content: Math.round(maxB - r.top),
            txt: (k.textContent || "").trim().slice(0, 40).replace(/\s+/g, " "),
          };
        });
        if (!kids.length) continue;
        out.grids.push({
          cls: g.className.slice(0, 110),
          align: cs.alignItems,
          cols: cs.gridTemplateColumns,
          kids,
        });
      }
      return out;
    });
    console.log(`\n### ${s.slug} ${theme} url=${info.url} dark=${info.dark} bg=${info.bg}`);
    for (const g of info.grids) {
      console.log(`  [${g.align}] cols=${g.cols} :: ${g.cls}`);
      for (const k of g.kids) console.log(`      h=${k.h} content=${k.content} blank=${k.h - k.content}  "${k.txt}"`);
    }
    await page.screenshot({ path: path.join(OUT, `${TAG}-${s.slug}-${theme}.png`), fullPage: true });
    await ctx.close();
  }
}
await browser.close();
