/**
 * ⛳ ALL THREE PRICING SURFACES SAY THE PRICE. ONE ASSERTION, ONE LIST.
 *
 * ═══ WHY THIS FILE EXISTS ══════════════════════════════════════════════════
 * Owner, 2026-09-04 (verbatim, commit c7866a6f): *"Honestly instead of framing
 * it as charging per UGC video, just use the actual price because if they
 * filled out the form they can see the potential earnings they have. They can
 * easily just compare the potential earnings to the cost of the
 * subscription."*
 *
 * `git show --stat c7866a6f` touches app/LandingClient.tsx and its tests, AND
 * NOTHING ELSE. There is no shared plan-card component — the JSX is hand-rolled
 * three times — so one surface was fixed and two were not. On 2026-09-10 the
 * owner said *"I thought I told you"*. He had. This is the guard that makes
 * "and the other two" impossible to forget, and it is deliberately ONE loop
 * over a LIST OF FILES rather than three separate tests: a fourth surface is
 * added by adding a path here, and it cannot silently opt out.
 *
 * ⚠️ A SOURCE-LEVEL GUARD, ON PURPOSE. Two of these three files are heavy
 * "use client" pages (three.js, framer-motion, `ssr:false` dynamic imports) and
 * a full jsdom render of them is slow and fragile — the repo's existing
 * convention for exactly this, see app/__tests__/landing-typeform.test.ts.
 * Rendering is covered where it is cheap; this pins the framing.
 *
 * Paths resolve from `process.cwd()`, never `import.meta.url`: this repo's
 * checkout path contains spaces and a file:// URL mangles them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

import {
  ANNUAL_DISCOUNT_PERCENT_MAX,
  PRICING,
  SOLD_TIERS,
} from "@/lib/pricing-display";

/**
 * EVERY surface that prints a plan's headline figure. Adding a fourth pricing
 * page means adding it here; that is the whole mechanism.
 */
const SURFACES = [
  "app/LandingClient.tsx",
  "app/pricing/decide/page.tsx",
  "app/pricing/page.tsx",
] as const;

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

/**
 * A surface's RENDERED source — comments removed.
 *
 * ⚠️ STRIPPING IS LOAD-BEARING, NOT TIDINESS. These files carry long docblocks
 * that QUOTE the deleted framing to explain why it went ("the price of N UGC
 * videos at $25 each", "Save up to 29%"). Matching raw text would fail on the
 * very comments that stop the next reader putting it back. What must not
 * survive is the JSX.
 */
const jsxOf = (p: string) =>
  read(p)
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");

describe("the plan cards say the PRICE, on every surface that has them", () => {
  it("no surface frames a plan as a count of UGC videos", () => {
    // ⛔ ONE ASSERTION ACROSS ALL THREE. The helper is deleted from
    // lib/pricing-display.ts, so `vidsForPrice` cannot even be imported — but a
    // fourth surface could hand-roll `Math.round(price / 25)` and re-add the
    // words, which is what the second half of this catches.
    //
    for (const surface of SURFACES) {
      const jsx = jsxOf(surface);
      expect(jsx, `${surface}: vidsForPrice`).not.toContain("vidsForPrice");
      expect(jsx, `${surface}: UGC videos`).not.toContain("UGC videos");
      expect(jsx, `${surface}: UGC_VIDEO_RATE`).not.toContain("UGC_VIDEO_RATE");
    }
  });

  it("no surface repeats the false '$X = N videos at $25 each' comparison", () => {
    // MEASURED, and it was false in ALL SIX tier x interval cases because the
    // count was ROUNDED: $349 was called 14 x $25 = $350, $119 was called
    // 5 x $25 = $125, $49 was called 2 x $25 = $50. The honest comparison is
    // PlanEarningsBadge, which computes from the visitor's OWN answers.
    for (const tier of SOLD_TIERS) {
      for (const price of [PRICING[tier].monthly, PRICING[tier].yearlyMonthly]) {
        expect(Math.round(price / 25) * 25, `${tier} $${price}`).not.toBe(price);
      }
    }
    // ⚠️ MATCH "the price of", NOT "at $25 each". The literal `at $25 each`
    // NEVER APPEARED IN THE SOURCE — the JSX read `at ${"$"}{UGC_VIDEO_RATE}
    // each`, i.e. the rate was interpolated, so a guard on the rendered
    // sentence would have passed against the very code it exists to forbid.
    // Caught by running this file against the pre-fix tree, which is the only
    // reason it is written this way.
    for (const surface of SURFACES) {
      expect(jsxOf(surface), `${surface}: "the price of"`).not.toContain(
        "the price of",
      );
      expect(jsxOf(surface), `${surface}: "$25 each"`).not.toContain("$25 each");
    }
  });

  it("no surface hard-codes a 'Save up to N%' figure — it is read from the prices", () => {
    // 29% was Pro's annual discount when Pro cost $129, then 26 at $149. Since
    // 2026-10-21 the pre-V2 prices are back ($69 or $49/mo yearly), so the real
    // maximum is 29% again — which is exactly why no surface may type it.
    expect(ANNUAL_DISCOUNT_PERCENT_MAX).toBe(29);
    for (const surface of SURFACES) {
      expect(jsxOf(surface), surface).not.toMatch(/Save up to \d+%/);
    }
  });
});
