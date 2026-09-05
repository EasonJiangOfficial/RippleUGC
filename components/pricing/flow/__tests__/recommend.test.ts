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
  GROWTH_CEILING,
  GROWTH_FLOOR,
  NEED_DEFAULTS,
  NEED_LIMITS,
  RECOMMENDABLE_TIERS,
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
  /*
   * ⬅️ THIS TEST USED TO PIN A LITE RECOMMENDATION, and it was the only place
   * a Lite verdict was asserted. Owner, 2026-09-04, verbatim: *"For
   * recommending plans the light plan should never really be recommended. How
   * this app works is that it scales UGC creators. Let's say they're making 5
   * videos a day, Ripple will help them make 10 videos, 20 videos a day, so it
   * should never recommend the light plan."* The month below is unchanged; the
   * RULING is. It now lands on PRO, and Lite keeps its column and its card.
   */
  it("lands on PRO for the DEFAULT month, which used to land on LITE", () => {
    // The answers a visitor gets by just pressing Next: five videos a day and
    // the entry tier's deal count, no editing, no boosting. Inside every one
    // of Lite's caps, and Lite is still not the answer.
    const out = recommendPlan(needs());
    expect(out.needs.deals).toBeLessThanOrEqual(PLAN_LIMITS.lite.campaigns);
    expect(out.postsPerDay).toBeLessThanOrEqual(PLAN_LIMITS.lite.postsPerDay);
    expect(out.recommended).toBe("pro");
    // ⛔ AND LITE IS STILL ON SCREEN. It loses the badge, not the column.
    expect(out.tiers.map((row) => row.tier)).toContain("lite");
  });

  it("keeps a small month on PRO rather than dropping it to LITE", () => {
    // The smallest month anybody can describe and still be recommended
    // something: one post, one deal, no editing, no boosting.
    const out = recommendPlan(needs({ posted: 1, edited: 0, boosted: 0, deals: 1 }));
    expect(out.recommended).toBe("pro");
    expect(out.shortfall).toBe(0);
    expect(out.topUp).toBeNull();
  });

  it("steps UP when the DEAL COUNT alone is over the cap", () => {
    // Everything else identical to the case above; only deals move. So a
    // change in the verdict can only be the deal cap doing its job.
    const overLite = needs({
      posted: PLAN_LIMITS.lite.postsPerDay * DAYS_PER_MONTH,
      edited: 0,
      boosted: 0,
      deals: PLAN_LIMITS.lite.campaigns + 1,
    });
    expect(recommendPlan(overLite).tiers[0].dealsFit).toBe(false);
  });

  it("steps UP to MAX when the SCALED posting volume is past PRO's daily cap", () => {
    // ⛳ THE THRESHOLD THE OWNER'S FRAMING CREATES. PRO posts 60 a day, and the
    // plan is sized at GROWTH_CEILING times the stated day, so one video a day
    // past 60 / GROWTH_CEILING is a MAX month even with no editing, no
    // boosting and one deal.
    const perDay =
      Math.floor(PLAN_LIMITS.pro.postsPerDay / GROWTH_CEILING) + 1;
    const out = recommendPlan(
      needs({ posted: perDay * DAYS_PER_MONTH, edited: 0, boosted: 0, deals: 1 }),
    );
    expect(out.postsPerDay).toBe(perDay);
    expect(out.growthCeilingPerDay).toBeGreaterThan(PLAN_LIMITS.pro.postsPerDay);
    expect(out.tiers.find((row) => row.tier === "pro")?.postsFit).toBe(false);
    expect(out.recommended).toBe("max");
  });

  it("sizes the plan for the month Ripple gets them to, not the one stated", () => {
    const out = recommendPlan(needs({ posted: 30, edited: 0, boosted: 0, deals: 1 }));
    expect(out.growthFloorPerDay).toBe(out.postsPerDay * GROWTH_FLOOR);
    expect(out.growthCeilingPerDay).toBe(out.postsPerDay * GROWTH_CEILING);
    expect(GROWTH_CEILING).toBeGreaterThan(GROWTH_FLOOR);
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

/* ══════════════════════════════════════════════════════════════════════════
   ⛳ THE OWNER'S RULING, AS A PROPERTY
   ══════════════════════════════════════════════════════════════════════════ */

describe("LITE is never the recommendation, for any answer the flow can give", () => {
  it("excludes LITE from the candidates while keeping it a sold tier", () => {
    expect(RECOMMENDABLE_TIERS).not.toContain("lite");
    expect(SOLD_TIERS).toContain("lite");
  });

  /**
   * A sweep of the answer SPACE, not a handful of cases. Every value below is
   * an edge of the real controls: the slider floor, the slider ceiling, the
   * default, the deal chips, and the boundaries either side of each plan cap.
   * The cross product is every month the four screens can produce in shape,
   * and the ruling has to hold on all of it.
   */
  const axis = (max: number) => [
    0,
    1,
    NEED_DEFAULTS.posted,
    PLAN_LIMITS.lite.postsPerDay * DAYS_PER_MONTH,
    PLAN_LIMITS.pro.postsPerDay * DAYS_PER_MONTH,
    max,
  ];
  const POSTED = axis(NEED_LIMITS.posted.max);
  const SUBSETS = [0, 1, NEED_DEFAULTS.posted, NEED_LIMITS.edited.max];
  const DEALS = [
    NEED_LIMITS.deals.min,
    PLAN_LIMITS.lite.campaigns,
    PLAN_LIMITS.pro.campaigns,
    PLAN_LIMITS.lite.campaigns + PLAN_LIMITS.pro.campaigns,
    NEED_LIMITS.deals.max,
  ];

  it("never returns LITE across the whole answer space", () => {
    const offenders: PlanNeeds[] = [];
    let checked = 0;
    for (const posted of POSTED) {
      for (const edited of SUBSETS) {
        for (const boosted of SUBSETS) {
          for (const deals of DEALS) {
            const input = { posted, edited, boosted, deals };
            checked += 1;
            if (recommendPlan(input).recommended === "lite") {
              offenders.push(input);
            }
          }
        }
      }
    }
    expect(checked).toBe(
      POSTED.length * SUBSETS.length * SUBSETS.length * DEALS.length,
    );
    expect(offenders).toEqual([]);
  });

  it("always names a tier that is actually for sale", () => {
    for (const posted of POSTED) {
      for (const deals of DEALS) {
        const out = recommendPlan({ posted, edited: 0, boosted: 0, deals });
        expect(RECOMMENDABLE_TIERS).toContain(out.recommended);
        // And the table still shows all three, so the reader sees Lite lose.
        expect(out.tiers.map((row) => row.tier)).toEqual([...SOLD_TIERS]);
      }
    }
  });
});
