import { chromium } from "playwright";
const b = await chromium.launch({ executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium", headless: true });
const ctx = await b.newContext({ viewport: { width: 1600, height: 1200 }, storageState: "tmp-roadmap-probe/u.json" });
const p = await ctx.newPage();
await p.goto("http://localhost:3000/posts/create", { waitUntil: "domcontentloaded" });
await p.waitForTimeout(12000);
const items = await p.evaluate(() =>
  [...document.querySelectorAll('nav a, nav [role="button"], aside a')].map((e) => {
    const t = (e.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40);
    return `${t} | href=${e.getAttribute("href")} | title=${e.getAttribute("title") || ""} | aria-disabled=${e.getAttribute("aria-disabled")}`;
  }).filter(s => s.split("|")[0].trim())
);
console.log(items.join("\n"));
await b.close();
