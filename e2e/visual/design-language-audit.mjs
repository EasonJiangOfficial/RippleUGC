// Structure auditor for the living design spec (successor to the grain audit —
// grain is retired; the graticule replaced it, and the same failure modes moved).
//
// THE RULES:
//   A. Graticule: "sub-display text never sits on the grid without a solid
//      shield." Same class of failure as the old grain rule — micro/mono
//      readouts on a textured surface — so the same climbing check survives,
//      now over .dl-grid surfaces.
//   B. Grain is dead: zero .dl-grain / .dl-degrain elements, zero feTurbulence
//      noise tiles anywhere. A regression re-introducing washi grain fails.
//   C. Motion is an event, never an ambience: no computed
//      animation-iteration-count of "infinite" anywhere in .dl-root, except
//      inside the sanctioned RippleLoader (.rl-motion / [data-testid^=ripple-]).
//
// WHY IT FAILS CLOSED: a zero from a broken or empty render is not a pass.
// A pass is only reported once, per theme:
//   1. HTTP 200
//   2. no uncaught page errors
//   3. the grid surfaces actually exist (>= EXPECT_GRID_SURFACES)
//   4. text leaves were actually examined (> 0)
//   5. animated elements were actually examined (> 0 — the loader guarantees
//      at least one; if the loader vanishes, this audit refuses to vouch)
//
// Usage (dev server must be running):
//   BASE=http://localhost:3000 node e2e/visual/design-language-audit.mjs

import { chromium } from "playwright";

const BASE = process.env.BASE ?? "http://localhost:3000";
/** Below this computed px, text is "sub-display" and may not sit on the grid. */
const DISPLAY_MIN = 32;
/** Masthead figure + empty state. Fewer ⇒ the page did not render. */
const EXPECT_GRID_SURFACES = 2;

let failed = false;
const fail = (msg) => {
  console.error(`FAIL — ${msg}`);
  failed = true;
};

const browser = await chromium.launch({
  executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium",
});

for (const qs of ["", "?theme=dark"]) {
  const URL = `${BASE}/review/harness/design-language${qs}`;
  const page = await (
    await browser.newContext({ viewport: { width: 1440, height: 1200 } })
  ).newPage();

  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e).split("\n")[0].slice(0, 160)));

  let res = null;
  try {
    res = await page.goto(URL, { waitUntil: "networkidle" });
  } catch (err) {
    fail(`could not load ${URL} — is the dev server running? (${String(err).split("\n")[0].slice(0, 120)})`);
  }
  if (res) await page.waitForTimeout(900);

  // ---- preconditions: prove we are looking at a real, rendered page --------
  const status = res?.status() ?? 0;
  if (res && status !== 200) fail(`HTTP ${status} from ${URL} — nothing was audited`);
  if (pageErrors.length) fail(`page errors on ${URL}: ${JSON.stringify(pageErrors.slice(0, 3))}`);
  if (failed) break; // do not audit a page we already know is not real

  const audit = await page.evaluate(
    ({ displayMin }) => {
      const root = document.querySelector(".dl-root");
      const all = root ? [...root.querySelectorAll("*")] : [];

      // B: grain must be gone, everywhere.
      const grainClasses = document.querySelectorAll(".dl-grain, .dl-degrain").length;
      let turbulence = 0;
      for (const el of all) {
        if (getComputedStyle(el).backgroundImage.includes("feTurbulence")) turbulence += 1;
      }

      // A: sub-display text on the graticule needs an opaque shield.
      const surfaces = [...document.querySelectorAll(".dl-grid")];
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

      // C: no infinite animation outside the sanctioned loader.
      let animExamined = 0;
      const infinite = [];
      for (const el of all) {
        const cs = getComputedStyle(el);
        if (cs.animationName === "none") continue;
        animExamined += 1;
        if (!cs.animationIterationCount.split(",").some((c) => c.trim() === "infinite")) continue;
        if (el.closest('.rl-motion, [data-testid^="ripple-"]')) continue; // RippleLoader owns its timeline
        infinite.push({
          tag: el.tagName.toLowerCase(),
          cls: String(el.className).slice(0, 34),
          anim: cs.animationName.slice(0, 40),
        });
      }

      return { grainClasses, turbulence, surfaces: surfaces.length, examined, violations, animExamined, infinite };
    },
    { displayMin: DISPLAY_MIN },
  );

  const label = qs || "?theme=light";
  if (audit.grainClasses > 0) fail(`${label}: ${audit.grainClasses} .dl-grain/.dl-degrain element(s) — grain is retired`);
  if (audit.turbulence > 0) fail(`${label}: ${audit.turbulence} feTurbulence background(s) — grain is retired`);
  if (audit.surfaces < EXPECT_GRID_SURFACES) {
    fail(
      `${label}: found ${audit.surfaces} .dl-grid surfaces, expected >= ${EXPECT_GRID_SURFACES} — ` +
        `the page did not render as expected, so a zero here would be meaningless`,
    );
  }
  if (audit.examined === 0) fail(`${label}: examined 0 text leaves — nothing was actually checked`);
  if (audit.animExamined === 0) fail(`${label}: examined 0 animated elements — the loader should provide at least one`);

  console.log(
    `${label} — grid surfaces: ${audit.surfaces} · text leaves: ${audit.examined} · animated els: ${audit.animExamined}`,
  );
  console.log(`${label} — sub-display text on grid WITHOUT a shield: ${audit.violations.length}`);
  for (const v of audit.violations) console.log(`  ${String(v.px).padStart(5)}px  "${v.text}"  .${v.cls}`);
  if (audit.violations.length > 0) fail(`${label}: ${audit.violations.length} graticule-rule violation(s)`);
  console.log(`${label} — infinite animations outside the loader: ${audit.infinite.length}`);
  for (const v of audit.infinite) console.log(`  <${v.tag} class=${v.cls}> ${v.anim}`);
  if (audit.infinite.length > 0) fail(`${label}: ${audit.infinite.length} ambient animation(s)`);

  await page.context().close();
}

await browser.close();

if (failed) process.exit(1);
console.log("PASS — preconditions held in both themes and no violations");
