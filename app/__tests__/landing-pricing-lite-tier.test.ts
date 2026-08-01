/**
 * Landing pricing cards — the Free card became the Lite card (2026-07-31).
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
  source.indexOf("{/* Brand / enterprise band */}"),
);

describe("landing pricing section renders three SOLD tiers", () => {
  it("extracted a non-trivial pricing section (guards the slice itself)", () => {
    // If the section markers are ever renamed, every other test here would
    // vacuously pass against an empty string. Fail loudly instead.
    expect(pricingSection.length).toBeGreaterThan(1000);
    expect(pricingSection).toContain("Toggle yearly billing");
  });

  it("has a card for each sold tier and no $0 tier", () => {
    expect(pricingSection).toContain(">Lite<");
    expect(pricingSection).toContain(">Pro<");
    expect(pricingSection).toContain(">Max<");
    expect(SOLD_TIERS).toHaveLength(3);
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
    for (const tier of SOLD_TIERS) {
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

  it("the Lite card uses the Lite not-included list", () => {
    expect(pricingSection).toContain("PLAN_LANDING_NOT_INCLUDED_LITE");
    expect(source).not.toContain("PLAN_LANDING_NOT_INCLUDED_FREE");
    expect(pricingSection).toContain("PLAN_LANDING_INCLUDED.lite");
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
    // Pro was "2 UGC videos" and Max "3" at the old $69/$99 prices. At the new
    // prices those numbers are wrong, which is exactly what this pins.
    expect(vidsForPrice(PRICING.lite.monthly)).toBe(2);
    expect(vidsForPrice(PRICING.pro.monthly)).toBe(5);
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
