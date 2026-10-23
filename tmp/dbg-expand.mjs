import { login, OUT } from "./lib.mjs";
const { browser, page } = await login("admin@ripple.local");
await page.goto("http://localhost:3000/admin?tab=creator-roadmap", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(7000);
const btns = await page.$$eval("button", (els) =>
  els.map((e, i) => ({ i, t: (e.textContent || "").trim().replace(/\s+/g, " ").slice(0, 60), title: e.getAttribute("title") })).filter((b) => b.t || b.title),
);
console.log(JSON.stringify(btns, null, 1));
const n = await page.locator('button[title="Edit step"]').count();
console.log("edit-step buttons:", n);
if (n > 0) {
  await page.locator('button[title="Edit step"]').nth(5).click();
  await page.waitForTimeout(2500);
  const tids = await page.$$eval("[data-testid]", (els) => els.map((e) => e.getAttribute("data-testid")).slice(0, 40));
  console.log("TESTIDS:", JSON.stringify(tids));
  await page.screenshot({ path: OUT + "dbg-expand.png", fullPage: false });
}
await browser.close();
