import { login, OUT } from "./lib.mjs";

const MARKER = "VERIFY-TITLE-" + Date.now();
const NOTES = "VERIFY-NOTES-marker-body";
const LINK_LABEL = "VERIFY-LINK";
const LINK_URL = "https://example.com/verify-roadmap";

const { browser, page } = await login("admin@ripple.local");
page.on("response", (r) => {
  const u = r.url();
  if (u.includes("/api/admin/creator-roadmap") || u.includes("/api/admin/site-settings") || u.includes("lesson")) {
    console.log("  API", r.request().method(), r.status(), u.replace("http://localhost:3000", ""));
  }
});

await page.goto("http://localhost:3000/admin?tab=creator-roadmap", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(6000);

// expand the publish step
await page.locator('button[title="Edit step"]').nth(5).click();
await page.waitForTimeout(1500);

const titleSel = '[data-testid="creator-roadmap-publish-title"]';
console.log("title before:", await page.inputValue(titleSel));
await page.fill(titleSel, MARKER);

// links
await page.fill('[data-testid="creator-roadmap-publish-link-label"]', LINK_LABEL);
await page.fill('[data-testid="creator-roadmap-publish-link-url"]', LINK_URL);
await page.getByRole("button", { name: "Add link" }).first().click();
await page.waitForTimeout(4000);

// notes
await page.fill('[data-testid="creator-roadmap-publish-notes"]', NOTES);
await page.getByRole("button", { name: "Save notes" }).first().click();
await page.waitForTimeout(4000);

await page.screenshot({ path: OUT + "04-admin-before-save.png", fullPage: false });

await page.getByRole("button", { name: "Save roadmap" }).first().click();
await page.waitForTimeout(5000);
const afterSave = await page.evaluate(() => document.body.innerText);
console.log("SAVED-BANNER:", /saved|Saved/.test(afterSave));
await page.screenshot({ path: OUT + "05-admin-after-save.png", fullPage: false });

// ---- reload and re-read ----
await page.goto("http://localhost:3000/admin?tab=creator-roadmap", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(7000);
const rowText = await page.evaluate(() => document.body.innerText);
console.log("ROW SHOWS MARKER AFTER RELOAD:", rowText.includes(MARKER), "| MARKER =", MARKER);
await page.locator('button[title="Edit step"]').nth(5).click();
await page.waitForTimeout(2500);
console.log("title after reload:", await page.inputValue(titleSel));
console.log("notes after reload:", await page.inputValue('[data-testid="creator-roadmap-publish-notes"]'));
const bodyNow = await page.evaluate(() => document.body.innerText);
console.log("LINK PERSISTED:", bodyNow.includes(LINK_URL));
await page.screenshot({ path: OUT + "06-admin-after-reload.png", fullPage: false });
await browser.close();
console.log("MARKER=" + MARKER);
