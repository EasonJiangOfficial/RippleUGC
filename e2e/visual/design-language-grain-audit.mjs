// Texture-rule auditor for the living design spec.
//
// THE RULE: "never under text blocks smaller than display sizes."
//
// WHY THIS EXISTS: twice a human pass plated the blocks that LOOKED like body
// copy and missed 11px micro text (an eyebrow, an inactive theme-toggle label
// whose active twin already carried a fill). Eyes are not the assertion. This
// walks every text leaf inside every .dl-grain surface, measures computed
// font-size, and climbs to the surface looking for an opaque backing.
//
// WHY IT FAILS CLOSED: the FIRST version of this script would have passed a 500
// or an empty render — no .dl-grain elements found means no violations found
// means exit 0. That is precisely the "measured a broken page and reported its
// zero as proof" mistake this audit was written to prevent, reproduced inside
// the auditor itself. A pass is now only reported once all of these hold:
//
//   1. HTTP 200
//   2. no uncaught page errors
//   3. the grained surfaces actually exist (>= EXPECT_GRAIN_SURFACES)
//   4. text leaves were actually examined (> 0)
//
// Any failure exits non-zero, so a green run means something was genuinely
// inspected and found clean — not that nothing was there to inspect.
//
// Usage (dev server must be running):
//   BASE=http://localhost:3142 node e2e/visual/design-language-grain-audit.mjs

import { chromium } from "playwright";

const BASE = process.env.BASE ?? "http://localhost:3142";
const URL = `${BASE}/review/harness/design-language`;
/** Below this computed px, text is "sub-display" and may not sit on grain. */
const DISPLAY_MIN = 32;
/** Masthead, empty state, footer. Fewer than this ⇒ the page did not render. */
const EXPECT_GRAIN_SURFACES = 3;

let failed = false;
const fail = (msg) => {
  console.error(`FAIL — ${msg}`);
  failed = true;
};

const browser = await chromium.launch({
  executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium",
});
const page = await (
  await browser.newContext({ viewport: { width: 1440, height: 1200 } })
).newPage();

const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e).split("\n")[0].slice(0, 160)));

// A refused connection throws rather than returning a response. Catch it so an
// unreachable server is a clean, readable FAIL rather than an uncaught stack —
// it still exits non-zero either way, but the operator should be told WHY.
let res = null;
try {
  res = await page.goto(URL, { waitUntil: "networkidle" });
} catch (err) {
  fail(`could not load ${URL} — is the dev server running? (${String(err).split("\n")[0].slice(0, 120)})`);
}
if (res) await page.waitForTimeout(900);

// ---- preconditions: prove we are looking at a real, rendered page ----------
const status = res?.status() ?? 0;
if (res && status !== 200) fail(`HTTP ${status} from ${URL} — nothing was audited`);
if (pageErrors.length) fail(`page errors: ${JSON.stringify(pageErrors.slice(0, 3))}`);

if (failed) {
  // Do not run the audit against a page we already know is not real; a zero
  // from here is exactly the false green this script exists to prevent.
  await browser.close();
  process.exit(1);
}

const audit = await page.evaluate(
  ({ displayMin }) => {
    const surfaces = [...document.querySelectorAll(".dl-grain")];
    const violations = [];
    let examined = 0;
    for (const surf of surfaces) {
      for (const el of surf.querySelectorAll("*")) {
        const txt = [...el.childNodes]
          .filter((n) => n.nodeType === 3 && n.textContent.trim())
          .map((n) => n.textContent.trim())
          .join(" ");
        if (!txt) continue;
        examined += 1;
        const px = parseFloat(getComputedStyle(el).fontSize);
        if (px >= displayMin) continue;
        let shielded = false;
        for (let n = el; n && n !== surf; n = n.parentElement) {
          const bg = getComputedStyle(n).backgroundColor;
          if (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") {
            shielded = true;
            break;
          }
        }
        if (!shielded) {
          violations.push({ text: txt.slice(0, 40), px, cls: String(el.className).slice(0, 34) });
        }
      }
    }
    return { surfaces: surfaces.length, examined, violations };
  },
  { displayMin: DISPLAY_MIN },
);

if (audit.surfaces < EXPECT_GRAIN_SURFACES) {
  fail(
    `found ${audit.surfaces} .dl-grain surfaces, expected >= ${EXPECT_GRAIN_SURFACES} — ` +
      `the page did not render as expected, so a zero here would be meaningless`,
  );
}
if (audit.examined === 0) fail("examined 0 text leaves — nothing was actually checked");

// ---- the finding, trustworthy only because the above passed ---------------
console.log(`surfaces: ${audit.surfaces} · text leaves examined: ${audit.examined}`);
console.log(`sub-display text on grain WITHOUT an opaque plate: ${audit.violations.length}`);
for (const v of audit.violations) {
  console.log(`  ${String(v.px).padStart(5)}px  "${v.text}"  .${v.cls}`);
}
if (audit.violations.length > 0) fail(`${audit.violations.length} texture-rule violation(s)`);

await browser.close();

if (failed) process.exit(1);
console.log("PASS — preconditions held and no violations");
