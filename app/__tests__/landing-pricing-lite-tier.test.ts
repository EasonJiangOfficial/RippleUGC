/**
 * Landing pricing cards — TWO tiers are sold here, not three (2026-08-04).
 *
 * History: the Free card became the entry-tier card on 2026-07-31, and on
 * 2026-08-04 the owner pulled that entry tier off the landing page entirely —
 * "don't even mention [it]. It's legacy for legacy people." So this file
 * INVERTED: it used to assert the card was present, and now asserts it is
 * absent. The tier itself is untouched — still priced in lib/pricing-display.ts,
 * still billable, still settable from the admin plan switcher. Only ACQUISITION
 * changed, which is why the PRICING assertions at the bottom still stand.
 *
 * `app/page.tsx` is a heavy "use client" component (three.js Brain3D,
 * framer-motion, several `ssr:false` dynamic imports), so a full jsdom render is
 * slow and fragile. This follows the repo's established static-source guard
 * convention for that file (app/__tests__/landing-no-ultra-tier.test.ts,
 * landing-no-ai-feedback.test.ts) and pairs it with assertions on the DATA the
 * cards render, which is where the actual numbers live.
 *
 * What is deliberately NOT asserted here: layout, spacing, dark mode. Those were
 * verified visually at 1440x900 and 390px in both themes.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

import {
  PLAN_LANDING_INCLUDED,
  PLAN_LANDING_NOT_INCLUDED_LITE,
  PRICING,
  SOLD_TIERS,
  vidsForPrice,
} from "@/lib/pricing-display";

const source = readFileSync(new URL("../page.tsx", import.meta.url), "utf8");

// The pricing section only — so an unrelated "Free" elsewhere on a very long
// marketing page (e.g. "7-day free trial", which is real and must survive)
// cannot make these assertions pass or fail for the wrong reason.
const pricingSection = source.slice(
  source.indexOf("{/* ── Pricing ─"),
  // The "Brand / enterprise band" (FOR BRANDS / "Brand: Custom Pricing") that
  // used to close this section was removed outright 2026-08-04 (owner: "get
  // rid of this") — not just its copy, the whole band. The boundary marker
  // moves to the next stable comment right after the section's closing tag.
  source.indexOf('{/* (removed: "How we stack up"'),
);

describe("landing pricing section renders three SOLD tiers", () => {
  it("extracted a non-trivial pricing section (guards the slice itself)", () => {
    // If the section markers are ever renamed, every other test here would
    // vacuously pass against an empty string. Fail loudly instead.
    expect(pricingSection.length).toBeGreaterThan(1000);
    expect(pricingSection).toContain("Toggle yearly billing");
  });

  it("sells Pro and Max here, and does not name the legacy entry tier", () => {
    expect(pricingSection).toContain(">Pro<");
    expect(pricingSection).toContain(">Max<");
    // ⚠️ THE ASSERTION THIS FILE EXISTS FOR NOW. Case-insensitive and applied
    // to the whole slice — comments included — because a stray mention in a
    // code comment is still the word appearing where a reviewer greps.
    //
    // \b…\b, not a bare substring: an unbounded /lite/i also matches "literal",
    // "elite" and "satellite", and it did — it failed on the word "literal" in
    // the very comment explaining this guard. Bounded, it still catches every
    // form that matters (">Lite<", "PRICING.lite", "PLAN_LANDING_INCLUDED.lite")
    // without booby-trapping ordinary prose.
    expect(pricingSection).not.toMatch(/\blite\b/i);
    // The tier is still SOLD as a concept (existing subscribers, admin
    // switcher, Stripe prices); it is only unadvertised. If SOLD_TIERS ever
    // drops to 2, that is a different and much bigger change than this one.
    expect(SOLD_TIERS).toHaveLength(3);
  });

  it("renders exactly TWO cards, and the grid says so", () => {
    // A three-column grid holding two cards leaves a visible gap. Removing the
    // card without retuning the grid is the likely half-done edit.
    expect(pricingSection).toContain("md:grid-cols-2 gap-6");
    expect(pricingSection).not.toContain("lg:grid-cols-3");
  });

  it("has no orphaned Free / $0 / forever copy left from the old card", () => {
    expect(pricingSection).not.toContain("$0");
    expect(pricingSection).not.toContain("/forever");
    expect(pricingSection).not.toContain(">Free<");
    expect(pricingSection).not.toContain("After your 7-day trial ends");
    expect(pricingSection).not.toContain("Your plan when the trial ends");
    // The trial itself is still real and must NOT have been scrubbed.
    expect(pricingSection).toContain("7-day free trial");
  });

  it("drives every card from PRICING rather than hard-coded dollars", () => {
    // Only the tiers actually rendered here — SOLD_TIERS still includes the
    // unadvertised entry tier, which by design no longer appears on this page.
    for (const tier of ["pro", "max"] as const) {
      expect(pricingSection).toContain(`PRICING.${tier}.monthly`);
      expect(pricingSection).toContain(`PRICING.${tier}.yearlyMonthly`);
      expect(pricingSection).toContain(`PRICING.${tier}.yearlyTotal`);
    }
  });

  it("formats prices through formatPrice so cents never render as '107.5'", () => {
    expect(pricingSection).toContain("formatPrice(");
    // Every price interpolation should be wrapped; none should interpolate a
    // raw yearlyMonthly directly after a '$'.
    expect(pricingSection).not.toMatch(/\$\{yearly \? PRICING\.\w+\.yearlyMonthly/);
  });

  it("states the annual offer as the derived rule, not a stale percentage", () => {
    expect(pricingSection).not.toContain("Save up to 29%");
    expect(pricingSection).toContain("ANNUAL_MONTHS_FREE");
    expect(pricingSection).toContain("months free");
  });

  it("does not render the removed brand/enterprise custom-pricing band (2026-08-04)", () => {
    // Owner, verbatim: "get rid of this." The whole band — chip, heading, body
    // copy, "Contact Sales" link — was deleted, not just reworded. Inverted
    // from an earlier version of this guard that treated the band's own
    // comment as a slice boundary (see pricingSection above); assert the band
    // can't silently come back.
    expect(pricingSection).not.toContain("FOR BRANDS");
    expect(pricingSection).not.toContain("Brand: Custom Pricing");
    expect(pricingSection).not.toContain("Per-seat pricing for your team");
  });

  it("no entry-tier bullet lists are still wired into the page", () => {
    // The constants still EXIST and are still exported — /pricing renders the
    // tier, and lib/pricing-display.ts documents it. What must be gone is any
    // reference from the landing page.
    expect(source).not.toContain("PLAN_LANDING_NOT_INCLUDED_LITE");
    expect(source).not.toContain("PLAN_LANDING_NOT_INCLUDED_FREE");
    expect(pricingSection).not.toContain("PLAN_LANDING_INCLUDED.lite");
    expect(pricingSection).not.toContain("PLAN_LANDING_INCLUDED.free");
  });
});

describe("the numbers those cards will print", () => {
  it("Lite reads $49/mo, $40.83/mo yearly, $490/year", () => {
    expect(PRICING.lite.monthly).toBe(49);
    expect(PRICING.lite.yearlyMonthly).toBe(40.83);
    expect(PRICING.lite.yearlyTotal).toBe(490);
  });

  it("the UGC-video headline is recomputed, not stale", () => {
    // Pro was "2 UGC videos" and Max "3" at the old $69/$99 prices, then 5 at
    // $129. At $149 (owner, 2026-08-08) it is 6, which is exactly what this
    // pins: the headline is COMPUTED from the price, never written down.
    expect(vidsForPrice(PRICING.lite.monthly)).toBe(2);
    expect(vidsForPrice(PRICING.pro.monthly)).toBe(6);
    expect(vidsForPrice(PRICING.max.monthly)).toBe(14);
  });

  it("the Lite bullet list is non-empty and free of Pro-gated promises", () => {
    expect(PLAN_LANDING_INCLUDED.lite.length).toBeGreaterThan(2);
    expect([...PLAN_LANDING_NOT_INCLUDED_LITE]).toEqual(
      expect.arrayContaining([
        "Google Drive batch import",
        "Video inspiration scraper",
        "Research agent",
      ]),
    );
  });
});

describe("the in-app pricing surfaces match", () => {
  const decide = readFileSync(
    new URL("../pricing/decide/page.tsx", import.meta.url),
    "utf8",
  );
  const pricing = readFileSync(
    new URL("../pricing/page.tsx", import.meta.url),
    "utf8",
  );

  it("/pricing/decide sells Lite and keeps a decline path", () => {
    expect(decide).toContain("Continue with Lite");
    expect(decide).toContain("/api/pricing/decision/free");
    // The decline is a link, not a $0 card.
    expect(decide).not.toContain("$0");
    expect(decide).not.toContain("Downgrade to Free");
  });

  it("/pricing offers the Lite tier to logged-in users", () => {
    expect(pricing).toContain('tier: "LITE"');
    expect(pricing).toContain("Ripple Lite");
    // The old "you drop to the Free plan, which includes…" note is gone: FREE
    // grants no access, so listing features for it was false advertising.
    expect(pricing).not.toContain("You drop to the Free plan");
  });
});
