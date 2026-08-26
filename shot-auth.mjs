import { chromium } from "playwright";
const b = await chromium.launch({ executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium" });
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
const log = [];
p.on("console", m => { if (m.type() === "error") log.push(m.text().slice(0, 160)); });
p.on("response", r => { if (r.status() >= 500) log.push(`HTTP ${r.status()} ${r.url().replace("http://localhost:3000","")}`); });
await p.goto("http://localhost:3000/login", { waitUntil: "domcontentloaded" });
await p.fill('input[type="email"]', "max@ripple.local");
await p.fill('input[type="password"]', "ripple123");
await Promise.all([p.waitForLoadState("networkidle").catch(()=>{}), p.click('button[type="submit"]')]);
await p.waitForTimeout(6000);
console.log("after login URL:", p.url());
await p.screenshot({ path: "/tmp/shots/after-login.png", fullPage: false });
for (const [name, path] of [["dashboard","/dashboard"],["campaigns","/campaigns"],["settings","/settings"]]) {
  try {
    await p.goto(`http://localhost:3000${path}`, { waitUntil: "domcontentloaded", timeout: 45000 });
    await p.waitForTimeout(4500);
    await p.screenshot({ path: `/tmp/shots/${name}.png` });
    console.log(`${name}: ${p.url()}`);
  } catch (e) { console.log(`${name}: FAILED ${String(e).slice(0,90)}`); }
}
console.log("--- errors ---");
console.log([...new Set(log)].slice(0, 12).join("\n") || "(none)");
await b.close();
