import { chromium } from "playwright";
const EXE = "/Applications/Chromium.app/Contents/MacOS/Chromium";
const OUT = new URL("./verify-shots/", import.meta.url).pathname;

const browser = await chromium.launch({ executablePath: EXE });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error") errs.push("console: " + m.text().slice(0, 200)); });

await page.goto("http://localhost:3000/login", { waitUntil: "domcontentloaded" });
await page.fill('input[type="email"]', "max@ripple.local");
await page.fill('input[type="password"]', "ripple123");
await page.click('button[type="submit"]');
for (let i=0;i<60 && new URL(page.url()).pathname.startsWith("/login");i++) await page.waitForTimeout(500);
console.log("after login URL:", page.url());
await page.waitForTimeout(2500);
await page.screenshot({ path: OUT + "01-after-login.png", fullPage: false });

// Dump every sidebar/nav anchor + its lock state
const nav = await page.evaluate(() => {
  const out = [];
  document.querySelectorAll("nav a, aside a, nav [role=link], aside [role=link], nav button, aside button").forEach((el) => {
    const t = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40);
    if (!t) return;
    out.push({
      tag: el.tagName,
      text: t,
      href: el.getAttribute("href"),
      ariaDisabled: el.getAttribute("aria-disabled"),
      title: el.getAttribute("title"),
      cls: (el.getAttribute("class") || "").slice(0, 90),
      hasSvgLock: !!el.querySelector("svg"),
    });
  });
  return out;
});
console.log("NAV=" + JSON.stringify(nav, null, 1));
const body = await page.evaluate(() => document.body.innerText);
console.log("HAS_LOCKED_STRING:", /Locked:/i.test(body), "| HAS_LOCK_WORD:", /\bLocked\b/.test(body));

for (const [name, path] of [["inspiration", "/inspiration"], ["analytics", "/dashboard"], ["portfolio", "/dashboard/portfolio"], ["finances", "/finances"]]) {
  const r = await page.goto("http://localhost:3000" + path, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2500);
  const txt = await page.evaluate(() => document.body.innerText);
  console.log(`PAGE ${path} status=${r && r.status()} url=${page.url()} buildErr=${/Build Error|Unhandled Runtime Error|Application error/i.test(txt)} len=${txt.length}`);
  console.log(`  head: ${txt.replace(/\s+/g, " ").slice(0, 220)}`);
  await page.screenshot({ path: OUT + "02-" + name + ".png", fullPage: false });
}
console.log("ERRORS=" + JSON.stringify(errs.slice(0, 15), null, 1));
await browser.close();
