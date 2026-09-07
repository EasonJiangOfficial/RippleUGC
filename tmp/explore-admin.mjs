import { login, OUT } from "./lib.mjs";
const { browser, page } = await login("admin@ripple.local");
console.log("logged in ->", page.url());
const r = await page.goto("http://localhost:3000/admin?tab=creator-roadmap", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(7000);
console.log("status", r && r.status(), "url", page.url());
const txt = await page.evaluate(() => document.body.innerText);
console.log("TEXT:", txt.replace(/\s+/g, " ").slice(0, 2500));
await page.screenshot({ path: OUT + "03-admin-roadmap.png", fullPage: false });
const inputs = await page.$$eval("input,textarea,select", (els) =>
  els.slice(0, 60).map((e) => ({ tag: e.tagName, type: e.type, name: e.name, ph: e.placeholder, val: (e.value || "").slice(0, 40), aria: e.getAttribute("aria-label"), id: e.id })),
);
console.log("INPUTS=", JSON.stringify(inputs, null, 1));
await browser.close();
