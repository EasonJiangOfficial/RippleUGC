import { chromium } from "playwright";
const b = await chromium.launch({ executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium", headless: true });
const ctx = await b.newContext({ storageState: process.env.STATE || "tmp-roadmap-probe/max.json" });
const p = await ctx.newPage();
await p.goto("http://localhost:3000/api/creator/onboarding-roadmap", { waitUntil: "domcontentloaded" });
const j = JSON.parse(await p.locator("body").innerText());
console.log("done/total/pct:", j.done, j.total, j.pct, "focusMode:", j.focusMode);
console.log(j.steps.map(s => `${s.id} completed=${s.completed} skipped=${s.skipped} optional=${s.optional} media=${!!s.media}`).join("\n"));
await b.close();
