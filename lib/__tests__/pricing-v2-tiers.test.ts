/**
 * V2 pricing decision (owner, 2026-07-31) — the invariants, not the pixels.
 *
 * Two things are pinned here, and they fail for different reasons:
 *
 *   1. **The annual discount is a RULE.** Yearly == monthly × 10 ("2 months
 *      free") on EVERY tier. The scheme this replaced hard-coded three
 *      unrelated yearly literals and had silently drifted to a different
 *      discount per tier (Pro ~29% off, Max ~20%) — there was no rule, so
 *      nothing could detect the drift. Now there is one.
 *
 *   2. **FREE is never SOLD, but is still a valid INTERNAL state.** Both halves
 *      matter. Asserting only "no free tier" would pass just as well if someone
 *      deleted FREE from `PLAN_LIMITS`, which would crash every limit lookup for
 *      a lapsed trial (`effectivePlan` returns FREE) and for provisioned
 *      coaching accounts. So each half is asserted explicitly.
 */
import { describe, expect, it } from "vitest";

import {
  ANNUAL_DISCOUNT_PERCENT,
  ANNUAL_MONTHS_CHARGED,
  ANNUAL_MONTHS_FREE,
  MONTHLY_LIST_PRICE,
  MONTHS_PER_YEAR,
  PLAN_CARD_HIGHLIGHTS,
  PLAN_CARD_TAGLINES,
  PLAN_LANDING_INCLUDED,
  PRICING,
  SOLD_TIERS,
  formatPrice,
  vidsForPrice,
} from "@/lib/pricing-display";
import { PLAN_FEATURES, PLAN_LIMITS } from "@/lib/plan-features";
import { PLAN_TIERS, isPlanTier } from "@/lib/plan-tiers";

describe("V2 sold tiers", () => {
  it("sells exactly lite / pro / max, in ascending order", () => {
    expect(SOLD_TIERS).toEqual(["lite", "pro", "max"]);
  });

  it("⬅️ INVERTED 2026-08-08 — carries the owner's monthly list prices: 49 / 149 / 349", () => {
    // Owner, verbatim: *"im willing to increase price to 149 and 349"*. PRO went
    // UP ($129 → $149); MAX is unchanged at $349. One half of the pricing-ladder
    // change — the other half is the credit allotments, re-derived from the
    // partner's and the editor's real costs (lib/credits/plans.ts). At $129 with
    // 1 bundled $25/month boosted campaign, PRO's worst-case floor was under
    // 20%; $149 puts it at 30%.
    // INVERTED, NOT DELETED: this is still the ratchet that says the prices are
    // the OWNER's, so it still names all three explicitly.
    expect(MONTHLY_LIST_PRICE.lite).toBe(49);
    expect(MONTHLY_LIST_PRICE.pro).toBe(149);
    expect(MONTHLY_LIST_PRICE.max).toBe(349);
    // The ladder must stay a ladder.
    expect(MONTHLY_LIST_PRICE.lite).toBeLessThan(MONTHLY_LIST_PRICE.pro);
    expect(MONTHLY_LIST_PRICE.pro).toBeLessThan(MONTHLY_LIST_PRICE.max);
  });
});

describe("annual pricing is DERIVED from the 2-months-free rule", () => {
  it("the rule itself is 10 charged / 12 delivered", () => {
    expect(ANNUAL_MONTHS_CHARGED).toBe(10);
    expect(MONTHS_PER_YEAR).toBe(12);
    expect(ANNUAL_MONTHS_FREE).toBe(2);
    expect(ANNUAL_DISCOUNT_PERCENT).toBe(17);
  });

  it.each(SOLD_TIERS)(
    "%s: yearlyTotal === monthly × 10, and the per-month figure is that / 12",
    (tier) => {
      const price = PRICING[tier];
      expect(price.yearlyTotal).toBe(price.monthly * ANNUAL_MONTHS_CHARGED);
      expect(price.yearlyMonthly).toBeCloseTo(
        price.yearlyTotal / MONTHS_PER_YEAR,
        2,
      );
    },
  );

  it("gives EVERY tier the identical discount — the drift this rule prevents", () => {
    const discounts = SOLD_TIERS.map(
      (tier) => PRICING[tier].yearlyTotal / (PRICING[tier].monthly * 12),
    );
    // All three equal, and equal to 10/12. Under the old hand-written scheme
    // these came out as three different numbers.
    for (const d of discounts) {
      expect(d).toBeCloseTo(ANNUAL_MONTHS_CHARGED / MONTHS_PER_YEAR, 10);
    }
    expect(new Set(discounts).size).toBe(1);
  });

  it("produces exactly the numbers the owner signed off", () => {
    expect(PRICING.lite).toEqual({
      monthly: 49,
      yearlyMonthly: 40.83,
      yearlyTotal: 490,
    });
    expect(PRICING.pro).toEqual({
      monthly: 149,
      yearlyMonthly: 124.17,
      yearlyTotal: 1490,
    });
    expect(PRICING.max).toEqual({
      monthly: 349,
      yearlyMonthly: 290.83,
      yearlyTotal: 3490,
    });
  });

  it("renders cents without dropping a trailing zero", () => {
    // The bug this guards: `${107.5}` renders "107.5", which reads as a typo on
    // a pricing card. Whole dollars must NOT gain ".00".
    expect(formatPrice(PRICING.pro.yearlyMonthly)).toBe("124.17");
    expect(formatPrice(PRICING.lite.yearlyMonthly)).toBe("40.83");
    expect(formatPrice(PRICING.max.yearlyMonthly)).toBe("290.83");
    expect(formatPrice(PRICING.lite.monthly)).toBe("49");
    expect(formatPrice(PRICING.pro.monthly)).toBe("149");
    expect(formatPrice(PRICING.max.monthly)).toBe("349");
  });

  it("the UGC-video framing recomputes honestly for the new prices", () => {
    // "$X/mo — the price of N UGC videos at $25 each". These are the numbers
    // the landing + decide cards print; stale video-count math was the
    // specific failure mode called out when the prices changed.
    expect(vidsForPrice(PRICING.lite.monthly)).toBe(2); // $49  ≈ 2 × $25
    expect(vidsForPrice(PRICING.pro.monthly)).toBe(6); // $149 ≈ 6 × $25
    expect(vidsForPrice(PRICING.max.monthly)).toBe(14); // $349 ≈ 14 × $25
    expect(vidsForPrice(PRICING.lite.yearlyMonthly)).toBe(2);
    expect(vidsForPrice(PRICING.pro.yearlyMonthly)).toBe(5);
    expect(vidsForPrice(PRICING.max.yearlyMonthly)).toBe(12);
  });
});

describe("FREE is never displayed as a purchasable tier", () => {
  it("is absent from SOLD_TIERS", () => {
    expect(SOLD_TIERS as readonly string[]).not.toContain("free");
    expect(SOLD_TIERS as readonly string[]).not.toContain("FREE");
  });

  it.each([
    ["PRICING", PRICING],
    ["PLAN_CARD_TAGLINES", PLAN_CARD_TAGLINES],
    ["PLAN_CARD_HIGHLIGHTS", PLAN_CARD_HIGHLIGHTS],
    ["PLAN_LANDING_INCLUDED", PLAN_LANDING_INCLUDED],
  ])("%s is keyed by exactly the sold tiers — no free key", (_name, record) => {
    expect(Object.keys(record).sort()).toEqual([...SOLD_TIERS].sort());
  });

  it("the marketed comparison table has a lite column and no free column", () => {
    expect(PLAN_FEATURES.length).toBeGreaterThan(0);
    for (const row of PLAN_FEATURES) {
      expect(row).toHaveProperty("lite");
      expect(row).not.toHaveProperty("free");
    }
  });
});

describe("FREE survives as an internal-only state", () => {
  it("is still a real plan tier the app can resolve", () => {
    // `effectivePlan` returns FREE for a lapsed trial and lib/team/provision.ts
    // puts coaching accounts on it. Deleting it would not be "cleanup".
    expect(PLAN_TIERS as readonly string[]).toContain("FREE");
    expect(isPlanTier("FREE")).toBe(true);
  });

  it("still has enforceable limits, so a lapsed trial can't crash a lookup", () => {
    expect(PLAN_LIMITS.free).toBeDefined();
    expect(typeof PLAN_LIMITS.free.postsPerDay).toBe("number");
    expect(typeof PLAN_LIMITS.free.campaigns).toBe("number");
  });
});

describe("LITE's marketed bullets match what the code actually enforces", () => {
  it("never advertises a Pro-gated feature", () => {
    // LITE is NOT in PRO_TIER_PLANS (spec Q8), so requireProUser() refuses it.
    // Advertising these on the Lite card would promise a 403.
    const bullets = PLAN_LANDING_INCLUDED.lite.join(" | ").toLowerCase();
    expect(bullets).not.toContain("drive");
    expect(bullets).not.toContain("inspiration");
    expect(bullets).not.toContain("research agent");
    expect(bullets).not.toContain("view refresh");
  });

  it("quotes LITE's real caps rather than hand-written numbers", () => {
    expect(PLAN_LANDING_INCLUDED.lite).toContain(
      `${PLAN_LIMITS.lite.postsPerDay} video uploads per day`,
    );
    // Pinned so a caps change can't leave the card stale.
    expect(PLAN_LIMITS.lite.refreshesPerDay).toBe(0);
  });

  it("every Pro-gated row is false for lite in the comparison table", () => {
    const proGated = [
      "Google Drive batch auto-import",
      "Video inspiration scraper",
      "Research agent",
    ];
    for (const name of proGated) {
      const row = PLAN_FEATURES.find((f) => f.name === name);
      expect(row, `missing row: ${name}`).toBeDefined();
      expect(row!.lite).toBe(false);
    }
  });
});
