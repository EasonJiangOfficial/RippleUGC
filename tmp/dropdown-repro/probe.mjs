import { chromium } from "playwright";

const BASE = process.env.BASE ?? "http://localhost:3311";
const URL = `${BASE}/review/harness/planner-ugc-deal-picker`;
const THEME = process.env.THEME ?? "dark";
const VIEWPORT = process.env.VIEWPORT === "mobile"
  ? { width: 390, height: 844 }
  : { width: 1440, height: 900 };
const SHOT = process.env.SHOT ?? "/tmp/ugc-deal.png";

const browser = await chromium.launch({
  executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium",
});
const ctx = await browser.newContext({ viewport: VIEWPORT });
const page = await ctx.newPage();

page.on("console", (m) => console.log(`[console:${m.type()}]`, m.text()));
page.on("pageerror", (e) => console.log("[pageerror]", e.message));
page.on("requestfailed", (r) =>
  console.log("[requestfailed]", r.url(), r.failure()?.errorText),
);
page.on("response", (r) => {
  if (r.status() >= 400) console.log("[http]", r.status(), r.url());
});

await page.addInitScript((t) => {
  try { localStorage.setItem("theme", t); } catch {}
}, THEME);

await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForSelector('[role="dialog"]', { timeout: 60000 });
// Let the slide-out spring settle.
await page.waitForTimeout(1200);

const trigger = page.locator('button[role="combobox"]').first();
console.log("triggers on page:", await page.locator('button[role="combobox"]').count());
console.log("trigger text:", (await trigger.textContent())?.trim());
console.log("trigger disabled:", await trigger.isDisabled());

const before = await page.evaluate(() => ({
  listbox: document.querySelectorAll('[role="listbox"]').length,
  options: document.querySelectorAll('[role="option"]').length,
}));
console.log("BEFORE click:", JSON.stringify(before));

await trigger.click();
await page.waitForTimeout(700);

const after = await page.evaluate(() => {
  const panel = document.querySelector('[role="dialog"]');
  const trig = document.querySelector('button[role="combobox"]');
  const content = document.querySelector("[data-radix-select-content]")
    ?? document.querySelector('[role="listbox"]');

  const describe = (el, label) => {
    if (!el) return { label, present: false };
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return {
      label,
      present: true,
      parentIsBody: el.parentElement === document.body,
      parentTag: el.parentElement?.tagName,
      zIndex: cs.zIndex,
      position: cs.position,
      display: cs.display,
      visibility: cs.visibility,
      opacity: cs.opacity,
      pointerEvents: cs.pointerEvents,
      transform: cs.transform,
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
    };
  };

  // Who actually gets the pointer at the centre of the dropdown content?
  let hitTest = null;
  if (content) {
    const r = content.getBoundingClientRect();
    const cx = Math.round(r.x + r.width / 2);
    const cy = Math.round(r.y + Math.min(r.height / 2, 20));
    const top = document.elementFromPoint(cx, cy);
    hitTest = {
      point: [cx, cy],
      topElement: top?.tagName + (top?.className ? "." + String(top.className).slice(0, 60) : ""),
      topIsInsideContent: content.contains(top),
      topIsInsidePanel: !!document.querySelector('[role="dialog"]')?.contains(top),
      topZIndex: top ? getComputedStyle(top).zIndex : null,
    };
  }

  // Stacking order of the body's direct children.
  const bodyChildren = Array.from(document.body.children).map((el) => ({
    tag: el.tagName,
    cls: String(el.className || "").slice(0, 70),
    z: getComputedStyle(el).zIndex,
    pos: getComputedStyle(el).position,
  }));

  return {
    listboxCount: document.querySelectorAll('[role="listbox"]').length,
    optionCount: document.querySelectorAll('[role="option"]').length,
    triggerExpanded: trig?.getAttribute("aria-expanded"),
    triggerState: trig?.getAttribute("data-state"),
    panel: describe(panel, "slideout-panel"),
    content: describe(content, "select-content"),
    hitTest,
    bodyChildren,
    bodyPointerEvents: getComputedStyle(document.body).pointerEvents,
  };
});
console.log("AFTER click:", JSON.stringify(after, null, 2));

await page.screenshot({ path: SHOT });
console.log("screenshot ->", SHOT);

// Can a user actually pick an option by clicking where it is painted?
let clickOutcome = "n/a";
try {
  await page.locator('[role="option"]').nth(1).click({ timeout: 3000 });
  await page.waitForTimeout(400);
  clickOutcome = "clicked ok; trigger now: " +
    (await page.locator('button[role="combobox"]').first().textContent())?.trim();
} catch (e) {
  clickOutcome = "CLICK FAILED: " + String(e.message).split("\n")[0];
}
console.log("OPTION CLICK:", clickOutcome);

await browser.close();
