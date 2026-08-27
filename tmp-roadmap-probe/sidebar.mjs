import { chromium } from "playwright";
const b = await chromium.launch({ executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium", headless: true });
const ctx = await b.newContext({ viewport: { width: 1600, height: 1200 }, storageState: "tmp-roadmap-probe/u.json" });
const p = await ctx.newPage();
p.on("pageerror", (e) => console.log("PERR:", String(e).slice(0,400)));
await p.goto("http://localhost:3000/posts/create", { waitUntil: "domcontentloaded" });
await p.waitForTimeout(12000);
const nav = p.locator("nav").first();
const editing = p.getByText("Editing", { exact: true }).first();
console.log("Editing item count:", await editing.count());
if (await editing.count()) {
  const box = await editing.evaluateHandle((el) => el.closest("a,button,div[title]") || el.parentElement);
  console.log("title/aria:", await box.evaluate((e) => `${e.tagName} title="${e.getAttribute("title")||""}" aria-disabled=${e.getAttribute("aria-disabled")} cls=${(e.className||"").toString().slice(0,120)}`));
  console.log("outer:", (await box.evaluate((e) => e.outerHTML)).slice(0, 500));
}
await p.screenshot({ path: "tmp-roadmap-probe/sidebar-locked.png" });
await b.close();
