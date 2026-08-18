import { chromium } from "playwright";
const b = await chromium.launch({ executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium" });
for (const [state, theme] of [["draft-off","dark"],["draft-fresh","dark"],["draft-fresh","light"]]) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript((t) => { try { localStorage.setItem("theme", t); } catch {} }, theme);
  const p = await ctx.newPage();
  await p.goto(`http://localhost:3311/review/harness/planner-creator-approval?state=${state}`, { waitUntil: "domcontentloaded" });
  await p.waitForSelector('[role="dialog"]', { timeout: 60000 });
  await p.waitForTimeout(1500);
  const t = p.getByTestId("creator-require-approval-toggle");
  const n = await t.count();
  console.log(state, theme, "compose-toggle count:", n, "aria-checked:", n ? await t.first().getAttribute("aria-checked") : "n/a");
  if (n) await t.first().scrollIntoViewIfNeeded();
  await p.waitForTimeout(300);
  await p.screenshot({ path: `/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/tmp/dropdown-repro/approval-${state}-${theme}.png` });
  await ctx.close();
}
await b.close();
