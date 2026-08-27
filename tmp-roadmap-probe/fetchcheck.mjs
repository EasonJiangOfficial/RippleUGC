import { chromium } from "playwright";
const b = await chromium.launch({ executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium", headless: true });
const ctx = await b.newContext({ storageState: "tmp-roadmap-probe/u.json" });
const p = await ctx.newPage();
await p.goto("http://localhost:3000/api/creator/onboarding-roadmap", { waitUntil: "domcontentloaded" });
const j = JSON.parse(await p.locator("body").innerText());
const m = j.steps.find(s => s.id === "publish").media;
for (const [k, url] of [["video", m.videoUrl], ["pdf", m.pdfUrl]]) {
  const r = await p.request.get(url);
  const buf = await r.body();
  console.log(k, "status", r.status(), "bytes", buf.length, "type", r.headers()["content-type"]);
}
await b.close();
