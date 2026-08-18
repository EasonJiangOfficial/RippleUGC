import { chromium } from "playwright";

const BASE = "http://localhost:3311";
const URL = `${BASE}/review/harness/planner-ugc-deal-picker`;
const THEME = process.env.THEME ?? "light";
const V = process.env.VIEWPORT === "mobile"
  ? { width: 390, height: 844 }
  : { width: 1440, height: 900 };
const TAG = process.env.TAG ?? "flow";

const browser = await chromium.launch({
  executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium",
});
const ctx = await browser.newContext({ viewport: V });
await ctx.addInitScript((t) => { try { localStorage.setItem("theme", t); } catch {} }, THEME);
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log("[pageerror]", String(e).split("\n")[0]));

await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForSelector('[role="dialog"]');
await page.waitForTimeout(1200);

const overflow = async (where) => {
  const o = await page.evaluate(() => ({
    docScrollW: document.documentElement.scrollWidth,
    docClientW: document.documentElement.clientWidth,
    bodyScrollW: document.body.scrollWidth,
    panelScrollW: document.querySelector('[role="dialog"]')?.scrollWidth ?? null,
    panelClientW: document.querySelector('[role="dialog"]')?.clientWidth ?? null,
  }));
  console.log(`overflow@${where}`, JSON.stringify(o),
    o.docScrollW > o.docClientW ? "*** HORIZONTAL OVERFLOW ***" : "(no h-overflow)");
};

await overflow("closed");
await page.screenshot({ path: `/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/tmp/dropdown-repro/${TAG}-1-closed.png` });

await page.locator('button[role="combobox"]').first().click();
await page.waitForTimeout(600);
await overflow("open");
await page.screenshot({ path: `/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/tmp/dropdown-repro/${TAG}-2-open.png` });

// Select the SECOND deal (Hydra Mist, TikTok account, #hydration).
await page.locator('[role="option"]', { hasText: "Hydra Mist" }).click({ timeout: 5000 });
await page.waitForTimeout(900);

const after = await page.evaluate(() => {
  const hashtagInput = Array.from(document.querySelectorAll("input,textarea"))
    .find((el) => (el.placeholder ?? "").includes("#brand"));
  return {
    comboboxesLeft: document.querySelectorAll('button[role="combobox"]').length,
    listboxesLeft: document.querySelectorAll('[role="listbox"]').length,
    hashtags: hashtagInput ? hashtagInput.value : null,
    validationStillShown: document.body.innerText.includes("Select a campaign to continue"),
    campaignLabelShown: document.body.innerText.includes("Hydra Mist"),
    warningsShown: document.body.innerText.includes("Hydra Mist — Always On"),
  };
});
console.log("AFTER SELECT:", JSON.stringify(after, null, 2));
await overflow("selected");
await page.screenshot({ path: `/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/tmp/dropdown-repro/${TAG}-3-selected.png` });

await browser.close();
