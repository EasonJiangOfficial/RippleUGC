import { chromium } from "playwright";
export const OUT = "/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/v2-lite-editing-lock/tmp/verify-shots/";
export async function login(email, pw = "ripple123") {
  const browser = await chromium.launch({ executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium" });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1100 } });
  const page = await ctx.newPage();
  await page.goto("http://localhost:3000/login", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2500);
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', pw);
  await page.click('button[type="submit"]');
  for (let i = 0; i < 60 && new URL(page.url()).pathname.startsWith("/login"); i++) await page.waitForTimeout(500);
  if (new URL(page.url()).pathname.startsWith("/login")) {
    const t = (await page.evaluate(() => document.body.innerText)).replace(/\s+/g, " ").slice(0, 300);
    throw new Error("LOGIN FAILED for " + email + " :: " + t);
  }
  return { browser, page };
}
