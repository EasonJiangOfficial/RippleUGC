import { chromium } from "playwright";
const browser = await chromium.launch({ executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium" });
for (const email of ["lite@ripple.local", "free@ripple.local"]) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto("http://localhost:3000/login", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2500);
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', "ripple123");
  await page.click('button[type="submit"]');
  await page.waitForTimeout(12000);
  const url = page.url();
  const txt = (await page.evaluate(() => document.body.innerText)).replace(/\s+/g, " ").slice(0, 200);
  process.stderr.write(`${email} -> ${url} | ${new URL(url).pathname.startsWith("/login") ? "FAIL :: " + txt : "OK"}\n`);
  await ctx.close();
}
await browser.close();
