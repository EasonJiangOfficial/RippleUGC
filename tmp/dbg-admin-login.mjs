import { chromium } from "playwright";
const OUT = "/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/v2-lite-editing-lock/tmp/verify-shots/";
const b = await chromium.launch({ executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium" });
const p = await (await b.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
p.on("response", async (r) => {
  if (r.url().includes("/api/auth/")) {
    let body = "";
    try { body = (await r.text()).slice(0, 300); } catch {}
    console.log("RESP", r.status(), r.url().replace("http://localhost:3000", ""), body);
  }
});
await p.goto("http://localhost:3000/login", { waitUntil: "domcontentloaded" });
await p.waitForTimeout(1500);
await p.fill('input[type="email"]', "admin@ripple.local");
await p.fill('input[type="password"]', "ripple123");
await p.click('button[type="submit"]');
await p.waitForTimeout(9000);
console.log("URL=", p.url());
console.log("TEXT=", (await p.evaluate(() => document.body.innerText)).replace(/\s+/g, " ").slice(0, 800));
await p.screenshot({ path: OUT + "dbg-admin-login.png" });
await b.close();
