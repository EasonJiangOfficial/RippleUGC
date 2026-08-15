/**
 * V2 pricing decision (owner, 2026-07-31, discount scheme revised 2026-08-14) —
 * the invariants, not the pixels.
 *
 * Two things are pinned here, and they fail for different reasons:
 *
 *   1. ⬅️ INVERTED 2026-08-14. The annual discount used to be ONE shared rule
 *      (yearly = monthly × 10 ÷ 12, "2 months free" on every tier). The owner
 *      retired that: yearly per-month prices are now hand-entered PER TIER
 *      ({@link YEARLY_MONTHLY_PRICE}) and the discount they imply is
 *      DELIBERATELY UNEQUAL and ASCENDING — lite < pro < max, so a higher
 *      tier earns a bigger annual incentive. This is what the pre-2026-07-31
 *      scheme broke on by ACCIDENT (Pro ~29% off, Max only ~20% — unranked,
 *      nobody chose that order, nothing caught it because there was no rule
 *      to violate). The guard now is two-part: `annualise()` in
 *      pricing-display.ts throws at import time if a tier's declared discount
 *      doesn't match what its price actually implies, and THIS test pins the
 *      ascending-order product decision, since that is a relationship, not a
 *      single number, and relationships are exactly what silently inverts
 *      when someone edits one tier without checking the other two.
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
  ANNUAL_DISCOUNT_PERCENT_MAX,
  MONTHLY_LIST_PRICE,
  MONTHS_PER_YEAR,
  PLAN_CARD_HIGHLIGHTS,
  PLAN_CARD_TAGLINES,
  PLAN_LANDING_INCLUDED,
  PRICING,
  SOLD_TIERS,
  YEARLY_MONTHLY_PRICE,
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

describe("annual pricing is per-tier and self-consistent", () => {
  it("MONTHS_PER_YEAR is 12 — the only shared constant left", () => {
    expect(MONTHS_PER_YEAR).toBe(12);
  });

  it.each(SOLD_TIERS)(
    "%s: yearlyMonthly matches the declared input, and yearlyTotal === yearlyMonthly × 12",
    (tier) => {
      const price = PRICING[tier];
      // The declared yearly per-month figure IS what the card displays —
      // no silent rounding or re-derivation between the input and the display.
      expect(price.yearlyMonthly).toBe(YEARLY_MONTHLY_PRICE[tier]);
      // yearlyTotal is always DERIVED (× 12), never a second hand-typed
      // number — that half of the old rule still stands.
      expect(price.yearlyTotal).toBe(price.yearlyMonthly * MONTHS_PER_YEAR);
    },
  );

  it.each(SOLD_TIERS)(
    "%s: the declared discount matches what the price actually implies (the drift guard)",
    (tier) => {
      const price = PRICING[tier];
      const impliedDiscountPercent = Math.round(
        (1 - price.yearlyTotal / (price.monthly * MONTHS_PER_YEAR)) * 100,
      );
      expect(price.annualDiscountPercent).toBe(ANNUAL_DISCOUNT_PERCENT[tier]);
      expect(price.annualDiscountPercent).toBe(impliedDiscountPercent);
    },
  );

  it("⬅️ INVERTED 2026-08-14 — discounts are UNEQUAL and STRICTLY ASCENDING by tier, not identical", () => {
    // The old version of this test asserted all three discounts were equal
    // (the shared-rule scheme). The owner retired that: higher tiers now earn
    // a deliberately bigger annual incentive. Asserting "ascending" instead of
    // "equal" is the whole point of the rewrite — a relationship, not a
    // number, so it is exactly what would silently invert if a later edit
    // touched one tier's figures without checking the other two.
    expect(ANNUAL_DISCOUNT_PERCENT.lite).toBeLessThan(ANNUAL_DISCOUNT_PERCENT.pro);
    expect(ANNUAL_DISCOUNT_PERCENT.pro).toBeLessThan(ANNUAL_DISCOUNT_PERCENT.max);
    // Not equal, unlike the pre-2026-08-14 scheme.
    expect(new Set(SOLD_TIERS.map((t) => ANNUAL_DISCOUNT_PERCENT[t])).size).toBe(3);
  });

  it("ANNUAL_DISCOUNT_PERCENT_MAX is the biggest of the three declared discounts", () => {
    // This is what shared copy ("save up to N%") is now allowed to claim —
    // never a single flat number implying every tier gets the same cut.
    expect(ANNUAL_DISCOUNT_PERCENT_MAX).toBe(ANNUAL_DISCOUNT_PERCENT.max);
    expect(ANNUAL_DISCOUNT_PERCENT_MAX).toBeGreaterThanOrEqual(ANNUAL_DISCOUNT_PERCENT.lite);
    expect(ANNUAL_DISCOUNT_PERCENT_MAX).toBeGreaterThanOrEqual(ANNUAL_DISCOUNT_PERCENT.pro);
  });

  it("renders cents without dropping a trailing zero", () => {
    // The bug this guards: `${107.5}` renders "107.5", which reads as a typo on
    // a pricing card. Whole dollars must NOT gain ".00".
    for (const tier of SOLD_TIERS) {
      expect(formatPrice(PRICING[tier].monthly)).toBe(String(PRICING[tier].monthly));
      expect(formatPrice(PRICING[tier].yearlyMonthly)).toBe(
        Number.isInteger(PRICING[tier].yearlyMonthly)
          ? String(PRICING[tier].yearlyMonthly)
          : PRICING[tier].yearlyMonthly.toFixed(2),
      );
    }
  });

  it("the UGC-video framing recomputes honestly off the monthly list prices", () => {
    // "$X/mo — the price of N UGC videos at $25 each". These are the numbers
    // the landing + decide cards print; stale video-count math was the
    // specific failure mode called out when the prices changed.
    expect(vidsForPrice(PRICING.lite.monthly)).toBe(2); // $49  ≈ 2 × $25
    expect(vidsForPrice(PRICING.pro.monthly)).toBe(6); // $149 ≈ 6 × $25
    expect(vidsForPrice(PRICING.max.monthly)).toBe(14); // $349 ≈ 14 × $25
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
