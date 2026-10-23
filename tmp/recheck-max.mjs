import { login, OUT } from "./lib.mjs";
const { browser, page } = await login("max@ripple.local");
await page.waitForTimeout(3000);
const nav = await page.$$eval("aside a, nav a", (els) =>
  els.map((e) => ({ t: (e.textContent || "").trim().slice(0, 24), href: e.getAttribute("href"), dis: e.getAttribute("aria-disabled"), title: e.getAttribute("title") })).filter((x) => x.t),
);
console.log("HEAD-RECHECK NAV:", JSON.stringify(nav));
const txt = await page.evaluate(() => document.body.innerText);
console.log("HAS 'Locked:':", txt.includes("Locked:"));
await page.screenshot({ path: OUT + "08-max-sidebar-newhead.png", fullPage: false });
await browser.close();
