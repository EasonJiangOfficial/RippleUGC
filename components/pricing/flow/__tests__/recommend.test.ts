/**
 * THE PLAN RECOMMENDER, AS A PURE FUNCTION.
 *
 * ⚠️ NOT ONE EXPECTED VALUE IS TYPED HERE EITHER. Every assertion is computed
 * from the SAME modules `recommend.ts` reads, so this file cannot drift from
 * the rate table any more than the implementation can — and if a rate or a cap
 * moves, this suite moves with it instead of going red for the wrong reason.
 *
 * ⛔ THAT IS NOT A TAUTOLOGY, AND THE DISTINCTION MATTERS. These tests assert
 * the RULE ("the smallest tier whose caps fit", "boosting excludes Lite",
 * "a shortfall picks the smallest pack that covers it"), not the arithmetic
 * restated. A test that recomputed `credits = boosted * 1.5 + edited * 4`
 * would pass against a broken implementation that made the same mistake.
 */
import { describe, it, expect } from "vitest";

import {
  NEED_DEFAULTS,
  clampNeeds,
  parseNeeds,
  recommendPlan,
  type PlanNeeds,
} from "../recommend";
import { PLAN_LIMITS } from "@/lib/plan-features";
import {
  BOOSTED_CAMPAIGN_CEILING,
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  INCLUDED_BOOSTED_CAMPAIGNS,
} from "@/lib/plan/boosted-campaigns";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import {
  CREDIT_PACKS,
  estimateCreditsFor,
  recommendPack,
} from "@/lib/credits/packs";
import { DAYS_PER_MONTH } from "@/lib/landing/earnings-flow";
import { SOLD_TIERS } from "@/lib/pricing-display";

const needs = (over: Partial<PlanNeeds> = {}): PlanNeeds => ({
  ...NEED_DEFAULTS,
  ...over,
});

describe("clamping and parsing", () => {
  it("holds `edited` and `boosted` under `posted` — you cannot edit what you never post", () => {
    const out = clampNeeds({ posted: 10, edited: 50, boosted: 90, deals: 2 });
    expect(out.edited).toBe(10);
    expect(out.boosted).toBe(10);
  });

  it("gives a boosted month at least one deal to live in", () => {
    // Boosting is a CAMPAIGN setting. Boosted videos with zero deals is not an
    // input the product has, and quoting it would price zero boosted deals.
    expect(clampNeeds({ posted: 30, edited: 0, boosted: 30, deals: 0 }).deals)
      .toBe(1);
  });

  it("rounds and floors rather than emitting a fraction or a negative", () => {
    const out = clampNeeds({ posted: -5, edited: 2.4, boosted: 0, deals: 1.6 });
    expect(out.posted).toBe(0);
    expect(Number.isInteger(out.edited)).toBe(true);
    expect(Number.isInteger(out.deals)).toBe(true);
  });

  it("treats a missing or non-numeric field as CORRUPTION, not a default", () => {
    // ⛔ The whole point of parseNeeds being separate from clampNeeds: a
    // hand-edited localStorage value must re-run the form, never produce a
    // confident zero that a plan is then recommended from.
    expect(parseNeeds({ posted: 10, edited: 0, boosted: 0 })).toBeNull();
    expect(parseNeeds({ posted: "banana", edited: 0, boosted: 0, deals: 1 }))
      .toBeNull();
    expect(parseNeeds({ posted: Number.NaN, edited: 0, boosted: 0, deals: 1 }))
      .toBeNull();
    expect(parseNeeds(null)).toBeNull();
    expect(parseNeeds(needs())).not.toBeNull();
  });
});

describe("the smallest tier that fits", () => {
  it("recommends LITE for a month inside every one of LITE's caps", () => {
    const out = recommendPlan(
      needs({
        posted: PLAN_LIMITS.lite.postsPerDay * DAYS_PER_MONTH,
        edited: 0,
        boosted: 0,
        deals: PLAN_LIMITS.lite.campaigns,
      }),
    );
    expect(out.recommended).toBe("lite");
    expect(out.shortfall).toBe(0);
    expect(out.topUp).toBeNull();
  });

  it("steps UP when the DEAL COUNT alone is over the cap", () => {
    // Everything else identical to the LITE case above; only deals move. So a
    // change in the verdict can only be the deal cap doing its job.
    const overLite = needs({
      posted: PLAN_LIMITS.lite.postsPerDay * DAYS_PER_MONTH,
      edited: 0,
      boosted: 0,
      deals: PLAN_LIMITS.lite.campaigns + 1,
    });
    expect(recommendPlan(overLite).recommended).not.toBe("lite");
    expect(recommendPlan(overLite).tiers[0].dealsFit).toBe(false);
  });

  it("steps UP when the POSTING VOLUME alone is over the daily cap", () => {
    const overLite = needs({
      posted: (PLAN_LIMITS.lite.postsPerDay + 1) * DAYS_PER_MONTH,
      edited: 0,
      boosted: 0,
      deals: PLAN_LIMITS.lite.campaigns,
    });
    const out = recommendPlan(overLite);
    expect(out.postsPerDay).toBeGreaterThan(PLAN_LIMITS.lite.postsPerDay);
    expect(out.tiers[0].postsFit).toBe(false);
    expect(out.recommended).not.toBe("lite");
  });

  it("EXCLUDES LITE the moment any boosting is asked for", () => {
    // Not by name: LITE is excluded because its BOOSTED_CAMPAIGN_CEILING is 0,
    // which is the product fact this asserts.
    expect(BOOSTED_CAMPAIGN_CEILING.LITE).toBe(0);
    const out = recommendPlan(needs({ posted: 30, boosted: 1, deals: 1 }));
    const lite = out.tiers.find((row) => row.tier === "lite");
    expect(lite?.boostedFit).toBe(false);
    expect(out.recommended).not.toBe("lite");
  });

  it("never says LITE INCLUDES editing, even for a month with no edits", () => {
    // Owner, 2026-09-04: *"Editing is also not included in the Lite plan.
    // Editing is only included in the Pro and Max plans."* The results table
    // used to print `editingFit` in the value cell, and `editingFit` is TRUE
    // for a Lite month that asks for 0 edits — so Lite read "Editing:
    // Included". `editingIncluded` is the tier's own fact; `editingFit` stays
    // the fit, and the two are asserted apart here so they cannot be
    // conflated again.
    const out = recommendPlan(needs({ posted: 30, edited: 0, deals: 1 }));
    const byTier = Object.fromEntries(out.tiers.map((row) => [row.tier, row]));
    expect(byTier.lite.editingIncluded).toBe(false);
    expect(byTier.lite.editingFit).toBe(true); // the month fits; the plan still has no editing
    expect(byTier.pro.editingIncluded).toBe(true);
    expect(byTier.max.editingIncluded).toBe(true);
  });

  it("EXCLUDES LITE the moment any editing is asked for", () => {
    // Editing is a PLAN entitlement, not a credit purchase — the same
    // predicate the publisher routes on (PLAN_PUBLISH_ROUTING).
    const out = recommendPlan(needs({ posted: 30, edited: 1, deals: 1 }));
    expect(out.tiers.find((row) => row.tier === "lite")?.editingFit).toBe(false);
    expect(out.recommended).not.toBe("lite");
  });

  it("prefers PRO over MAX when PRO covers the month", () => {
    // A month that needs boosting and editing but stays inside PRO's caps and
    // inside PRO's included credits.
    const out = recommendPlan(needs({ posted: 30, edited: 1, boosted: 1, deals: 1 }));
    const pro = out.tiers.find((row) => row.tier === "pro");
    expect(pro?.fits).toBe(true);
    expect(out.recommended).toBe("pro");
  });

  it("reaches MAX when the month is past every one of PRO's caps", () => {
    const out = recommendPlan(
      needs({
        posted: (PLAN_LIMITS.pro.postsPerDay + 1) * DAYS_PER_MONTH,
        edited: 0,
        boosted: 0,
        deals: PLAN_LIMITS.pro.campaigns + 1,
      }),
    );
    expect(out.recommended).toBe("max");
  });

  it("returns one row per SOLD tier, in ascending order", () => {
    expect(recommendPlan(needs()).tiers.map((row) => row.tier)).toEqual([
      ...SOLD_TIERS,
    ]);
  });
});

describe("the credits, and the top-up that closes a gap", () => {
  it("prices the metered actions through the same estimator /credits uses", () => {
    const input = needs({ posted: 200, edited: 40, boosted: 20, deals: 2 });
    const out = recommendPlan(input);
    const pro = out.tiers.find((row) => row.tier === "pro")!;
    const metered = estimateCreditsFor({
      premiumPosts: input.boosted,
      edits: input.edited,
      platforms: out.platforms,
    }).totalCredits;
    const extraDeals = Math.max(
      0,
      out.boostedDeals - INCLUDED_BOOSTED_CAMPAIGNS.PRO,
    );
    expect(pro.creditsNeeded).toBe(
      metered + extraDeals * BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
    );
  });

  it("charges NOTHING for API posting — the free rail is free", () => {
    // A creator who posts hard, edits nothing and boosts nothing spends zero
    // credits. This is the asymmetry lib/credits/rates.ts states in its own
    // docblock, and quoting them a pack would be the most expensive kind of
    // wrong number.
    const out = recommendPlan(needs({ posted: 300, edited: 0, boosted: 0, deals: 1 }));
    for (const row of out.tiers) expect(row.creditsNeeded).toBe(0);
    expect(out.topUp).toBeNull();
  });

  it("recommends the SMALLEST pack that closes the shortfall", () => {
    // A month that clears PRO's caps but blows past PRO's included credits.
    const input = needs({ posted: 300, edited: 120, boosted: 60, deals: 3 });
    const out = recommendPlan(input);
    const pick = out.tiers.find((row) => row.tier === out.recommended)!;
    expect(pick.creditsNeeded).toBeGreaterThan(pick.creditsIncluded);
    expect(out.shortfall).toBe(pick.creditsNeeded - pick.creditsIncluded);
    expect(out.topUp).toEqual(recommendPack(out.shortfall));
    expect(out.topUp!.credits).toBeGreaterThanOrEqual(out.shortfall);
    // And it really is the smallest one that does.
    const smaller = CREDIT_PACKS.filter(
      (pack) => pack.credits < out.topUp!.credits,
    );
    for (const pack of smaller) {
      expect(pack.credits).toBeLessThan(out.shortfall);
    }
  });

  it("never leaves a shortfall unclosed on a tier whose caps DO fit", () => {
    const out = recommendPlan(needs({ posted: 300, edited: 300, boosted: 300, deals: 3 }));
    if (out.shortfall > 0) expect(out.topUp).not.toBeNull();
  });

  it("reads LITE's included credits as zero, because LITE is not metered", () => {
    // `monthlyCreditAllotment` returns null for LITE by design; treating that
    // as 0 is what makes "included credits cover it" answerable for LITE.
    expect("LITE" in MONTHLY_CREDIT_ALLOTMENT).toBe(false);
    expect(
      recommendPlan(needs()).tiers.find((row) => row.tier === "lite")
        ?.creditsIncluded,
    ).toBe(0);
  });
});

describe("boosted DEALS derived from boosted VIDEOS", () => {
  it("is the boosted share of the month, applied to the deals, rounded up", () => {
    const input = needs({ posted: 100, edited: 0, boosted: 50, deals: 4 });
    const out = recommendPlan(input);
    expect(out.boostedDeals).toBe(
      Math.ceil((input.deals * input.boosted) / input.posted),
    );
  });

  it("never exceeds the deals they actually run", () => {
    const out = recommendPlan(needs({ posted: 100, boosted: 100, deals: 2 }));
    expect(out.boostedDeals).toBe(2);
  });

  it("is zero when no boosting is asked for", () => {
    expect(recommendPlan(needs({ posted: 100, boosted: 0, deals: 5 })).boostedDeals)
      .toBe(0);
  });
});
