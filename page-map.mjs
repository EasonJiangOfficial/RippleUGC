import { chromium } from "playwright";
const b = await chromium.launch({ executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium" });
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto("http://localhost:3000/login", { waitUntil: "domcontentloaded" });
await p.waitForSelector('input[type="email"]', { timeout: 60000 });
await p.fill('input[type="email"]', "max@ripple.local");
await p.fill('input[type="password"]', "ripple123");
await p.click('button[type="submit"]');
await p.waitForTimeout(8000);
const PAGES = ["/dashboard","/posts/create","/campaigns","/accounts","/calendar","/inspiration","/editing","/analytics","/finances","/settings","/pricing","/admin"];
const ok = [], bad = [];
for (const path of PAGES) {
  try {
    await p.goto(`http://localhost:3000${path}`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await p.waitForTimeout(3500);
    const body = await p.innerText("body").catch(() => "");
    const broken = /Build Error|Unhandled Runtime Error|Ecmascript file had an error|Module not found|is not defined/i.test(body);
    (broken ? bad : ok).push(path);
    if (broken) {
      const first = (body.match(/(Build Error|Unhandled Runtime Error)[\s\S]{0,220}/) || [""])[0].replace(/\s+/g, " ");
      console.log(`BROKEN ${path} :: ${first.slice(0, 200)}`);
    }
  } catch (e) { bad.push(path); console.log(`BROKEN ${path} :: ${String(e).slice(0,100)}`); }
}
console.log("\nWORKS:", ok.join(" "));
console.log("BROKEN:", bad.join(" "));
await p.goto("http://localhost:3000/dashboard", { waitUntil: "domcontentloaded" }).catch(()=>{});
await p.waitForTimeout(4000);
await p.screenshot({ path: "/tmp/shots/dash.png" });
await b.close();
