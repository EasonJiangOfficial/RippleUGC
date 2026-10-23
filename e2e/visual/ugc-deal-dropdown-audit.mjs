// Real-browser audit for the planner slide-out's "UGC Deal" dropdown.
//
// THE BUG THIS EXISTS FOR (2026-08-10): the picker was swapped from a stacked
// list of buttons to the repo's shadcn `Select`. Radix portals `SelectContent`
// onto `document.body`, where shadcn's stock `z-50` put it BELOW the
// `SlideoutPanel` panel (`z-[101]`). The menu opened correctly — `data-state=
// "open"`, `aria-expanded="true"`, three `role="option"` nodes in the DOM,
// fully hit-testable — but it PAINTED behind the opaque panel. The user
// clicked and saw nothing.
//
// WHY A jsdom TEST CANNOT CATCH THIS: jsdom has no layout, no stacking
// contexts and no paint. Every DOM-level assertion you could write ("one
// combobox", "no options before opening", "choosing an option fires the
// handler") passes on the broken code. It did — see
// components/posts/__tests__/planner-slideout-ugc-deal-dropdown.test.tsx,
// which was green throughout. Only a real browser can tell "open" from
// "visible".
//
// SO THIS AUDIT ASSERTS PAINTED PIXELS, not DOM state. It opens the menu,
// locates the colour dot of the first option, screenshots the page, and reads
// that pixel back with sharp. On the broken code the pixel is the panel's
// background; on the fixed code it is the campaign's colour. There is no way
// to satisfy that without the menu actually being visible to a human.
//
// WHY IT FAILS CLOSED: a zero from a broken or empty render is not a pass. A
// pass is only reported once, per (theme, viewport):
//   1. HTTP 200
//   2. no uncaught page errors
//   3. the trigger exists and is enabled
//   4. no listbox BEFORE the click (so we know the click caused it)
//   5. the expected number of options AFTER the click
//   6. a colour dot with a non-zero rect was actually found and sampled
//
// Usage (starts nothing — a dev server for THIS worktree must be running):
//   BASE=http://localhost:3311 node e2e/visual/ugc-deal-dropdown-audit.mjs

import { chromium } from "playwright";
import sharp from "sharp";

const BASE = process.env.BASE ?? "http://localhost:3311";
const URL = `${BASE}/review/harness/planner-ugc-deal-picker`;
/** Matches CAMPAIGNS[0].color in the harness component. */
const FIRST_OPTION_COLOR = [0x3b, 0x82, 0xf6];
/** Per-channel tolerance — the dot is flat-filled, so this is generous. */
const COLOR_TOLERANCE = 24;
const EXPECT_OPTIONS = 3;

let failed = false;
const fail = (msg) => {
  console.error(`FAIL — ${msg}`);
  failed = true;
};
const pass = (msg) => console.log(`ok   — ${msg}`);

const browser = await chromium.launch({
  executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium",
});

for (const theme of ["light", "dark"]) {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    const label = `${theme} ${viewport.width}x${viewport.height}`;
    const ctx = await browser.newContext({ viewport });
    await ctx.addInitScript((t) => {
      try {
        localStorage.setItem("theme", t);
      } catch {}
    }, theme);
    const page = await ctx.newPage();

    const pageErrors = [];
    page.on("pageerror", (e) =>
      pageErrors.push(String(e).split("\n")[0].slice(0, 160)),
    );

    let res = null;
    try {
      res = await page.goto(URL, { waitUntil: "domcontentloaded" });
    } catch (err) {
      fail(
        `${label}: could not load ${URL} — is a dev server running for THIS worktree? (${String(err).split("\n")[0].slice(0, 120)})`,
      );
      await ctx.close();
      continue;
    }
    if (!res || res.status() !== 200) {
      fail(`${label}: expected HTTP 200, got ${res && res.status()}`);
      await ctx.close();
      continue;
    }

    try {
      await page.waitForSelector('[role="dialog"]', { timeout: 60000 });
    } catch {
      fail(`${label}: the slide-out never rendered`);
      await ctx.close();
      continue;
    }
    // Let the panel's entry spring settle so geometry is final.
    await page.waitForTimeout(1200);

    const trigger = page.locator('button[role="combobox"]').first();
    if ((await page.locator('button[role="combobox"]').count()) !== 1) {
      fail(`${label}: expected exactly one combobox trigger`);
      await ctx.close();
      continue;
    }
    if (await trigger.isDisabled()) {
      fail(`${label}: the UGC Deal trigger is disabled`);
      await ctx.close();
      continue;
    }
    if ((await page.locator('[role="listbox"]').count()) !== 0) {
      fail(`${label}: a listbox existed BEFORE the click`);
      await ctx.close();
      continue;
    }

    await trigger.click();
    await page.waitForTimeout(700);

    const optionCount = await page.locator('[role="option"]').count();
    if (optionCount !== EXPECT_OPTIONS) {
      fail(
        `${label}: expected ${EXPECT_OPTIONS} options after the click, got ${optionCount}`,
      );
      await ctx.close();
      continue;
    }

    // The colour dot of the first option — the thing that must be VISIBLE.
    const dot = await page.evaluate(() => {
      const option = document.querySelector('[role="option"]');
      if (!option) return null;
      const el = Array.from(option.querySelectorAll("span")).find((s) => {
        const cs = getComputedStyle(s);
        return (
          cs.borderRadius.includes("9999") &&
          cs.backgroundColor !== "rgba(0, 0, 0, 0)"
        );
      });
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        cx: Math.round(r.x + r.width / 2),
        cy: Math.round(r.y + r.height / 2),
        w: Math.round(r.width),
        h: Math.round(r.height),
        backgroundColor: getComputedStyle(el).backgroundColor,
      };
    });
    if (!dot || dot.w < 4 || dot.h < 4) {
      fail(
        `${label}: could not find a non-degenerate colour dot on the first option (${JSON.stringify(dot)})`,
      );
      await ctx.close();
      continue;
    }

    // Paint check. `deviceScaleFactor` defaults to 1, so CSS px == image px.
    const shot = await page.screenshot();
    const { data, info } = await sharp(shot)
      .extract({ left: dot.cx, top: dot.cy, width: 1, height: 1 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const [r, g, b] = [data[0], data[1], data[2]];
    const off = FIRST_OPTION_COLOR.map((c, i) => Math.abs(c - [r, g, b][i]));
    const worst = Math.max(...off);

    if (worst > COLOR_TOLERANCE) {
      fail(
        `${label}: the first option's colour dot is NOT painted at (${dot.cx},${dot.cy}). ` +
          `Expected ~rgb(${FIRST_OPTION_COLOR}) (the element's own computed ${dot.backgroundColor}), ` +
          `saw rgb(${r},${g},${b}) in channels=${info.channels}. The menu is open in the DOM but ` +
          `something is painted over it — check the portalled menu's z-index against the ` +
          `SlideoutPanel layers in components/ui/SlideoutPanel.tsx.`,
      );
    } else {
      pass(`${label}: menu painted — dot visible at (${dot.cx},${dot.cy})`);
    }

    if (pageErrors.length) {
      fail(`${label}: uncaught page errors — ${pageErrors.join(" | ")}`);
    }

    await ctx.close();
  }
}

await browser.close();

if (failed) {
  console.error("\nUGC Deal dropdown audit FAILED");
  process.exit(1);
}
console.log("\nUGC Deal dropdown audit passed");
