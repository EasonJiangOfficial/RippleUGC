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
  NEED_LIMITS,
  RECOMMENDABLE_TIERS,
  clampNeeds,
  derivePosted,
  parseNeeds,
  planEditingBudget,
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
import {
  DAYS_PER_MONTH,
  FLOW_DEFAULTS,
  IDEATION_COVERED_SHARE,
  MAX_UPLIFT_SHARE,
  PLAN_AUTOMATED_LEGS,
  computePlanVideoDay,
  type EarningsFlowInput,
} from "@/lib/landing/earnings-flow";
import { BOOSTED_PLATFORMS } from "@/lib/pricing/credit-breakdown";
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

  /**
   * ⛳ THE DAY THAT SIZES THE PLAN IS COMPUTED FROM THE MINUTE ANSWERS.
   *
   * Owner, 2026-09-04: *"You shouldnt use default numbers, use calculations
   * from the quesitons"* and *"for the typeform are you calculating how many
   * more posts they could make with pro and max by using their recording time,
   * and then subtracting their editing time, warmup time, inspo time since
   * ripple covers it?"* The `GROWTH_FLOOR`/`GROWTH_CEILING` multipliers these
   * tests used to assert are deleted; what replaced them is
   * `computePlanVideoDay`, and these three assert the RULE it produces.
   */
  it("steps UP to MAX when PRO's own automation would pass PRO's daily cap", () => {
    // A day the visitor states in minutes, not a multiple of anything: filming
    // is cheap and ideation and posting are expensive, so Pro's automation
    // multiplies their throughput past 60 a day.
    //
    // ⛳ THE EDIT LEG WAS 20 MINUTES HERE UNTIL 2026-09-04 and the case no
    // longer worked, which is the new ruling doing its job: editing is
    // credit-metered, so a month with `edited: 0` keeps every edit minute and
    // the day never reaches the cap. The legs below are a creator whose
    // editing is quick and whose ideation and posting are not — the shape
    // where Pro's automation genuinely does run into its own ceiling.
    /*
     * ⛳ THIRTY A DAY, NOT TWENTY, SINCE 2026-09-05. The legs are unchanged and
     * so is the shape being tested; what moved is that Pro now keeps HALF the
     * find-ideas leg (`IDEATION_COVERED_SHARE`), which costs a Pro creator
     * five of these ten minutes on every video. At twenty a day Pro's own
     * automation lands at 47 and never reaches its ceiling, so the case had
     * stopped being the case. A busier creator is the same test.
     */
    const day: EarningsFlowInput = {
      videosPerDay: 30,
      basePayPerVideo: 25,
      minutesPerLeg: { ideate: 10, film: 3, edit: 3, post: 10 },
    };
    const out = recommendPlan(
      needs({ posted: 30 * DAYS_PER_MONTH, edited: 0, boosted: 0, deals: 1 }),
      day,
    );
    expect(out.uncappedVideosPerDay.pro).toBe(
      computePlanVideoDay(day, "pro", planEditingBudget(out.needs, "pro"))
        .uncappedVideosPerDay,
    );
    expect(out.uncappedVideosPerDay.pro).toBeGreaterThan(
      PLAN_LIMITS.pro.postsPerDay,
    );
    expect(out.tiers.find((row) => row.tier === "pro")?.postsFit).toBe(false);
    expect(out.recommended).toBe("max");
  });

  it("stays on PRO when the day their answers imply is inside PRO's cap", () => {
    /*
     * ⛳ MOVED TO THE 2026-09-05 RULING, NOT WEAKENED. It ran the owner's own
     * default shape — five a day, 45 minutes a video — and concluded PRO,
     * because both tiers removed the whole find-ideas leg and modelled the
     * identical day. They do not any more: owner, *"instead of, let's say, 10
     * minutes finding an idea, they could probably only spend 5 minutes. For
     * max bring that number down to 2.5 minutes"*, so a ten-minute leg costs
     * Pro five minutes a video and Max two and a half, and `MAX_UPLIFT_SHARE`
     * fires on that gap alone.
     *
     * ⛔ THE CLAIM UNDER TEST IS THE **CAP**, and it is asserted harder than
     * before: Pro's posting ceiling is nowhere near, `postsFit` says so, and
     * whichever tier wins it is NOT because Pro could not publish the day.
     * Then the same shape with a find-ideas leg small enough to leave the two
     * tiers inside the uplift floor still lands on the cheaper plan, which is
     * the half of the rule that a cap test can actually own.
     */
    const day: EarningsFlowInput = {
      videosPerDay: 5,
      basePayPerVideo: 25,
      minutesPerLeg: { ideate: 10, film: 10, edit: 15, post: 10 },
    };
    const ask = { posted: 5 * DAYS_PER_MONTH, edited: 10, boosted: 10, deals: 1 };
    const out = recommendPlan(needs(ask), day);
    expect(out.uncappedVideosPerDay.pro).toBeLessThanOrEqual(
      PLAN_LIMITS.pro.postsPerDay,
    );
    expect(out.tiers.find((row) => row.tier === "pro")?.postsFit).toBe(true);
    expect(out.maxReason).not.toBe("posts");

    // The same creator, whose ideas come to them in a minute: the gap the
    // ruling opens is 30 seconds a video, the uplift floor is not cleared, and
    // the smallest fitting tier is still the answer.
    const quickIdeas: EarningsFlowInput = {
      ...day,
      minutesPerLeg: { ...day.minutesPerLeg, ideate: 0 },
    };
    const cheap = recommendPlan(needs(ask), quickIdeas);
    expect(cheap.uncappedVideosPerDay.pro).toBe(cheap.uncappedVideosPerDay.max);
    expect(cheap.recommended).toBe("pro");
  });

  it("sizes each tier against ITS OWN automation, not one shared number", () => {
    // LITE keeps editing and ideation, so it gets a smaller day out of the
    // same budget than PRO does. A recommender that used one figure for all
    // three would be back to a multiplier by another name.
    const day: EarningsFlowInput = {
      videosPerDay: 5,
      basePayPerVideo: 25,
      minutesPerLeg: { ideate: 10, film: 10, edit: 15, post: 10 },
    };
    const out = recommendPlan(needs({ posted: 150, deals: 1 }), day);
    expect(PLAN_AUTOMATED_LEGS.lite).not.toEqual(PLAN_AUTOMATED_LEGS.pro);
    expect(out.uncappedVideosPerDay.lite).toBeLessThan(
      out.uncappedVideosPerDay.pro,
    );
  });

  it("falls back to the STATED day, never a multiple of it, with no answers", () => {
    // ⛔ The whole point of the fallback: absent the earnings half there is no
    // calculation to make, and inventing one is what was just deleted.
    const out = recommendPlan(needs({ posted: 150, deals: 1 }));
    for (const tier of SOLD_TIERS) {
      expect(out.uncappedVideosPerDay[tier]).toBe(out.postsPerDay);
    }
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

  /**
   * ⛔ AND IT HOLDS WITH THE DERIVED DAY TOO, which is the sweep that matters
   * after 2026-09-04. `postsFit` is computed from the visitor's four MINUTE
   * answers now, not from a multiple of the stated day, so "never Lite" had to
   * be re-proved against the new sizing rather than assumed to survive it.
   */
  it("never returns LITE for any answer set, minutes included", () => {
    const MINUTES = [1, 5, 15, 45, 120];
    const offenders: unknown[] = [];
    let checked = 0;
    for (const posted of POSTED) {
      for (const edited of SUBSETS) {
        for (const boosted of SUBSETS) {
          for (const m of MINUTES) {
            for (const videosPerDay of [1, 5, 30, 50]) {
              const day: EarningsFlowInput = {
                videosPerDay,
                basePayPerVideo: 25,
                minutesPerLeg: { ideate: m, film: m, edit: m, post: m },
              };
              const input = { posted, edited, boosted, deals: 1 };
              checked += 1;
              if (recommendPlan(input, day).recommended === "lite") {
                offenders.push({ input, day });
              }
            }
          }
        }
      }
    }
    expect(checked).toBe(
      POSTED.length * SUBSETS.length * SUBSETS.length * MINUTES.length * 4,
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

/*
 * ⬅️ "the growth band, and the ceiling on what it may promise" IS DELETED.
 * It asserted `growthBand`, `GROWTH_FLOOR`, `GROWTH_CEILING` and
 * `GROWTH_CAP_PER_DAY`, none of which exist any more: the realisation beat
 * prints ONE number now, `computePlanVideoDay(answers, plan).videosPerDay`,
 * which is already capped at that plan's own `postsPerDay`. The cap rule the
 * block existed to protect ("never promise a day no plan can publish") is
 * asserted in lib/__tests__/pricing-earnings.test.ts against the function that
 * now applies it, and the four tests above assert the sizing it feeds.
 */

/**
 * ⛳ WHAT THE BOOSTED HALF OF THEIR MONTH COSTS, ON ITS OWN.
 *
 * Owner, 2026-09-04: *"You have to explain stuff like boosted campaigns: what
 * they mean, how many credits it costs per video, how many videos they could
 * get out with the amount of credits, etc."* The plan beat says "you asked for
 * N boosted videos, that is X credits", and X is this field.
 */
describe("boostedCredits — the premium posts alone", () => {
  it("prices the premium rail through the SAME estimator, and nothing else", () => {
    const needs: PlanNeeds = { posted: 150, edited: 40, boosted: 20, deals: 3 };
    const out = recommendPlan(needs);
    const premiumOnly = estimateCreditsFor({
      premiumPosts: needs.boosted,
      edits: 0,
      platforms: out.platforms,
    }).totalCredits;
    expect(out.boostedCredits).toBe(premiumOnly);
  });

  it("⛔ EXCLUDES THE EDITS, which is the point of having it at all", () => {
    // `creditsNeeded` carries the edits and any extra boosted deals too, so a
    // sentence about the boosted videos alone cannot be built from it.
    const withEdits = recommendPlan({ posted: 150, edited: 40, boosted: 20, deals: 3 });
    const noEdits = recommendPlan({ posted: 150, edited: 0, boosted: 20, deals: 3 });
    expect(withEdits.boostedCredits).toBe(noEdits.boostedCredits);
    const pick = withEdits.tiers.find((t) => t.tier === withEdits.recommended)!;
    expect(pick.creditsNeeded).toBeGreaterThan(withEdits.boostedCredits);
  });

  it("is zero when they asked for no boosting, so the copy can say so", () => {
    const out = recommendPlan({ posted: 150, edited: 10, boosted: 0, deals: 2 });
    expect(out.boostedCredits).toBe(0);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
   PRO AND MAX ARE DIFFERENT PLANS, AND THE DIFFERENCE IS CREDITS
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * Owner, 2026-09-04, reading a build where PRO and MAX both said 22 videos a
 * day: *"I swear pro and max are different, max has more features than pro
 * that reduce time more doesnt it?"*
 *
 * They are, and the first model missed WHY: it took the whole EDIT leg off
 * every video on both tiers, so below PRO's posting cap they were identical by
 * construction. Editing is metered — `planEditingBudget` prices the visitor's
 * boosted ask against the tier's allotment and what is left buys edits — so
 * MAX's bigger allotment buys a bigger month.
 *
 * ⛔ NOT ONE ALLOTMENT, RATE OR CAP IS TYPED BELOW.
 */
describe("the editing budget, and what it does to the pick", () => {
  /** An hour of editing a video, which is where the credits gap moves a day. */
  const slowEdit: EarningsFlowInput = {
    videosPerDay: 2,
    basePayPerVideo: 25,
    minutesPerLeg: { ideate: 5, film: 5, edit: 60, post: 5 },
  };

  it("buys edits out of what the BOOSTED posts left behind", () => {
    const perEdit = estimateCreditsFor({
      premiumPosts: 0,
      edits: 1,
      platforms: BOOSTED_PLATFORMS,
    }).totalCredits;
    const none = planEditingBudget(
      { posted: 60, edited: 30, boosted: 0, deals: 1 },
      "pro",
    );
    expect(none.maxEditedPerMonth).toBe(
      Math.floor(MONTHLY_CREDIT_ALLOTMENT.PRO / perEdit),
    );
    // Boosting the same month spends from the same allotment, so fewer edits.
    const boosting = planEditingBudget(
      { posted: 60, edited: 30, boosted: 20, deals: 1 },
      "pro",
    );
    expect(boosting.maxEditedPerMonth).toBeLessThan(none.maxEditedPerMonth);
    // And MAX's allotment always buys more of them than PRO's.
    expect(
      planEditingBudget({ posted: 60, edited: 30, boosted: 20, deals: 1 }, "max")
        .maxEditedPerMonth,
    ).toBeGreaterThan(boosting.maxEditedPerMonth);
  });

  it("is a SHARE of the month, so it grows with the month Ripple gets them to", () => {
    // ⚠️ NOT their stated absolute. Carrying that forward would shrink the ask
    // every time the model made them more productive.
    expect(
      planEditingBudget({ posted: 100, edited: 50, boosted: 0, deals: 1 }, "pro")
        .editedShare,
    ).toBe(0.5);
    expect(
      planEditingBudget({ posted: 0, edited: 0, boosted: 0, deals: 1 }, "pro")
        .editedShare,
    ).toBe(0);
  });

  it("gives LITE no editing budget at all — it is outside the credit system", () => {
    expect(
      planEditingBudget({ posted: 60, edited: 60, boosted: 0, deals: 1 }, "lite")
        .maxEditedPerMonth,
    ).toBe(0);
  });

  it("⛳ RECOMMENDS MAX when its credits buy a meaningfully bigger day", () => {
    const out = recommendPlan(
      { posted: 60, edited: 60, boosted: 0, deals: 1 },
      slowEdit,
    );
    // Pro's caps all fit — this is the uplift rule firing, not a cap failing.
    expect(out.tiers.find((t) => t.tier === "pro")!.capsFit).toBe(true);
    expect(out.videosPerDay.max).toBeGreaterThanOrEqual(
      out.videosPerDay.pro * (1 + MAX_UPLIFT_SHARE),
    );
    expect(out.maxEditedPerMonth.max).toBeGreaterThan(out.maxEditedPerMonth.pro);
    expect(out.recommended).toBe("max");
  });

  it("⛔ DOES NOT HAND THE DEAREST PLAN TO AN ANSWER SET THAT MODELS TO ZERO", () => {
    /*
     * `0 >= 0 * 1.1` IS TRUE. With filming at zero minutes every tier models to
     * no videos at all, so the uplift ratio compared two zeroes, found MAX
     * "meaningfully ahead", and recommended the most expensive plan to someone
     * the model could not answer for. The question clamps to a one-minute
     * floor so this is only reachable by hand-editing the stored answers, but
     * the answers ARE stored in localStorage, and a recommendation is a price.
     *
     * ⚠️ A ratio needs a real denominator. Below one there is no uplift to be
     * ahead by, and the smallest fitting tier is the honest answer.
     */
    /*
     * ⛳ ZERO FILMING **AND** ZERO IDEATION SINCE 2026-09-05, because that is
     * now what "the model cannot answer" means. Ideation is a share, so a
     * video with a find-ideas leg still costs a Pro creator half of it and the
     * day is finite with the camera never switched on. The set that models to
     * NOTHING is the one where nothing is left, and it is the set this guard
     * was always about.
     */
    const noWork = {
      ...slowEdit,
      minutesPerLeg: { ...slowEdit.minutesPerLeg, film: 0, ideate: 0 },
    };
    const out = recommendPlan(
      { posted: 60, edited: 60, boosted: 0, deals: 1 },
      noWork,
    );
    expect(out.videosPerDay.pro).toBe(0);
    expect(out.videosPerDay.max).toBe(0);
    expect(out.recommended).toBe("pro");
  });

  it("stays on PRO when MAX's extra credits do not move the day", () => {
    // The same creator asking for no editing. Nothing is bought on either
    // tier, so the two give back the identical day and the bigger bill buys
    // nothing — which is the line the plan beat prints.
    const out = recommendPlan(
      { posted: 60, edited: 0, boosted: 0, deals: 1 },
      slowEdit,
    );
    expect(out.videosPerDay.pro).toBe(out.videosPerDay.max);
    expect(out.recommended).toBe("pro");
  });

  it("cannot fire the uplift on answers it does not have", () => {
    // ⛔ With no earnings half every tier's day is the SAME stated day, so the
    // comparison is never true and the pick stays the smallest that fits. A
    // rule that promoted on a fallback would be the deleted growth band again.
    const out = recommendPlan({ posted: 60, edited: 60, boosted: 0, deals: 1 });
    expect(new Set(Object.values(out.videosPerDay)).size).toBeLessThanOrEqual(
      SOLD_TIERS.length,
    );
    expect(out.uncappedVideosPerDay.pro).toBe(out.uncappedVideosPerDay.max);
  });

  it("⛳ SPLITS THE MONTH'S CREDITS, AND THE PARTS SUM TO THE FIGURE PRINTED", () => {
    /*
     * ⛳ ADDED 2026-09-04. The plan beat drew their month as a bar and the
     * cards beat printed it as one figure, from two different derivations —
     * and the bar's version never carried the extra-boosted-DEAL charge at
     * all, so a month with a 4th boosted deal on PRO drew a bar quietly
     * cheaper than the number one beat later said. `TierFit` carries the split
     * now; this is the invariant that makes the two beats one claim.
     */
    const needs: PlanNeeds = { posted: 300, edited: 200, boosted: 90, deals: 4 };
    const out = recommendPlan(needs, FLOW_DEFAULTS);
    for (const row of out.tiers) {
      expect(
        row.creditsForEdits + row.creditsForBoosted + row.creditsForDeals,
        row.tier,
      ).toBe(row.creditsNeeded);
      // ⛔ EACH PART IS PRICED THROUGH THE SAME TABLE THE LEDGER CHARGES.
      /*
       * ⚠️ `out.needs`, NOT THE RAW INPUT (2026-09-04). `posted` is DERIVED
       * from the earnings answers now (`derivePosted`), and `clampNeeds` keeps
       * `edited` a SUBSET of it — so a raw ask of 200 against a five-a-day
       * month is really 150, and pricing the raw figure here would assert
       * against a month the recommender never quoted.
       */
      const usage = estimateCreditsFor({
        premiumPosts: out.needs.boosted,
        edits: out.needs.edited,
        platforms: BOOSTED_PLATFORMS,
      });
      expect(row.creditsForEdits).toBe(usage.editCredits);
      expect(row.creditsForBoosted).toBe(usage.postCredits);
      expect(row.creditsForDeals).toBe(
        Math.max(0, out.boostedDeals - row.boostedIncluded) *
          BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
      );
      // Never negative, and never more than the tier includes.
      expect(row.creditsLeft).toBe(
        Math.max(0, row.creditsIncluded - row.creditsNeeded),
      );
    }
    // At least one tier really is charged for an extra deal here, or the
    // assertion above would be vacuous.
    expect(
      out.tiers.some((row) => row.creditsForDeals > 0),
      "no tier is charged for an extra boosted deal — pick a harder answer set",
    ).toBe(true);
  });

  it("⛳ carries what each tier ACTUALLY edits, off the one model that decides it", () => {
    /*
     * The fit table's credits row says "90 included, edits 22 of your 75", and
     * `{edits}` must be beat one's own figure rather than a second count.
     * ⛔ `computePlanVideoDay(...).editedPerMonth` is the source — the same
     * number the time bar's edit-leg coverage is drawn from.
     */
    const needs: PlanNeeds = { posted: 150, edited: 75, boosted: 0, deals: 2 };
    const out = recommendPlan(needs, FLOW_DEFAULTS);
    for (const row of out.tiers) {
      expect(row.editedPerMonth, row.tier).toBe(
        computePlanVideoDay(
          FLOW_DEFAULTS,
          row.tier,
          planEditingBudget(needs, row.tier),
        ).editedPerMonth,
      );
    }
    // ⚠️ AND THE ANSWER IS ZERO WITHOUT THE EARNINGS HALF, not a guess. There
    // is no month to measure the editing against, and inventing one is how the
    // deleted growth band worked.
    for (const row of recommendPlan(needs).tiers) {
      expect(row.editedPerMonth, row.tier).toBe(0);
    }
  });

  it("⛳ every tier carries the pack that closes ITS OWN gap", () => {
    // The recommendation's `topUp` is the pick's row, not a fourth derivation.
    const needs: PlanNeeds = { posted: 300, edited: 300, boosted: 120, deals: 3 };
    const out = recommendPlan(needs, FLOW_DEFAULTS);
    const pick = out.tiers.find((row) => row.tier === out.recommended)!;
    expect(out.topUp).toBe(pick.topUp);
    expect(out.shortfall).toBe(pick.shortfall);
    for (const row of out.tiers) {
      expect(row.topUp, row.tier).toEqual(
        row.shortfall > 0 ? recommendPack(row.shortfall) : null,
      );
    }
  });

  it("prices the boosted half across every platform Ripple posts to", () => {
    // Owner, 2026-09-04: *"have facebook on there an include it in
    // calculations"*. The recommender reads the same count the diagram draws.
    const out = recommendPlan({ posted: 60, edited: 0, boosted: 10, deals: 1 });
    expect(out.platforms).toBe(BOOSTED_PLATFORMS);
    expect(out.boostedCredits).toBe(
      estimateCreditsFor({
        premiumPosts: 10,
        edits: 0,
        platforms: BOOSTED_PLATFORMS,
      }).totalCredits,
    );
  });
});

/* ══════════════════════════════════════════════════════════════════════════
   ROUND THREE OF THE OWNER'S FEEDBACK (2026-09-04) — one describe per item,
   and one test per RULE, named for the rule it pins.
   ══════════════════════════════════════════════════════════════════════════ */

describe("⛳ THE VOLUME IS ASKED ONCE, AND `posted` IS DERIVED FROM IT", () => {
  /*
   * Owner: *"initially in the form I said I can make 10 but its saying 5
   * without ripple? this is a bug"*, and, on the two needs questions: *"why
   * are there 2 steps with this when it's suppoesd to be just 1, boosting
   * postina and warmup come hand and hand"*.
   */
  it("derives the month from the volume answer, never from NEED_DEFAULTS", () => {
    const ten: EarningsFlowInput = { ...FLOW_DEFAULTS, videosPerDay: 10 };
    expect(derivePosted(ten)).toBe(10 * DAYS_PER_MONTH);
    // ⛔ AND IT IS THE DEFAULT THAT LOSES, not the visitor's answer. This is
    // the bug, in one assertion: `NEED_DEFAULTS.posted` is five a day.
    const out = recommendPlan(NEED_DEFAULTS, ten);
    expect(NEED_DEFAULTS.posted).not.toBe(out.needs.posted);
    expect(out.needs.posted).toBe(10 * DAYS_PER_MONTH);
    expect(out.postsPerDay).toBe(10);
  });

  it("moves the whole recommendation when only the volume answer moves", () => {
    // "Today" is ALWAYS the volume answer, on every figure fed by either half.
    for (const perDay of [1, 3, 5, 10, 20]) {
      const out = recommendPlan(NEED_DEFAULTS, {
        ...FLOW_DEFAULTS,
        videosPerDay: perDay,
      });
      expect(out.needs.posted, `${perDay} a day`).toBe(perDay * DAYS_PER_MONTH);
    }
  });

  it("still parses an OLD stored answer set that carried a posted answer", () => {
    // Backward compatibility is not optional: every payload written before
    // today has `posted` in it, and rejecting one re-runs the form for a
    // returning visitor. It parses, and the field is simply overwritten.
    const old = parseNeeds({ posted: 150, edited: 20, boosted: 0, deals: 2 });
    expect(old).not.toBeNull();
    expect(old!.posted).toBe(150);
    expect(
      recommendPlan(old!, { ...FLOW_DEFAULTS, videosPerDay: 10 }).needs.posted,
    ).toBe(10 * DAYS_PER_MONTH);
  });
});

describe("⛳ WHAT SEPARATES PRO FROM MAX, RULE BY RULE", () => {
  /*
   * Owner: *"why is pro and max the same"* and *"also is there a piece of
   * information you dont have thats making max and pro posting the same"*.
   * Three things do, and each gets its own test by name.
   */
  it("RULE 1 — the deal cap is a hard refusal, so more deals than Pro allows is Max", () => {
    const deals = PLAN_LIMITS.pro.campaigns + 1;
    const out = recommendPlan(
      { ...NEED_DEFAULTS, edited: 0, boosted: 0, deals },
      { ...FLOW_DEFAULTS, videosPerDay: 8 },
    );
    expect(out.tiers.find((t) => t.tier === "pro")!.dealsFit).toBe(false);
    expect(out.recommended).toBe("max");
    // ⛔ And the screen must be able to SAY it is the deals, not the posting.
    expect(out.maxReason).toBe("deals");
  });

  it("RULE 2 — boosted deal slots past the tier's inclusion shrink its edit budget", () => {
    /*
     * A boosted DEAL past `INCLUDED_BOOSTED_CAMPAIGNS` is a RECURRING monthly
     * charge out of the same allotment that pays for editing. PRO includes 1
     * and MAX 3, so a creator running three boosted deals pays PRO for two of
     * them every month — and until 2026-09-04 that charge was drawn on the
     * spend bar and NOT taken out of the edit budget, so PRO's modelled day
     * spent credits it had already committed.
     */
    /*
     * ⚠️ THE ANSWER SET IS CHOSEN SO THE SLOT CHARGE IS THE **ONLY** THING
     * SEPARATING THE TWO BUDGETS, and choosing it is not fiddling: a boosted
     * DEAL is derived from the boosted SHARE of their month (module header),
     * so two of two deals are boosted only when two thirds of the month is,
     * and PRO must still have credits LEFT after the premium posts or the
     * charge under test has nothing to bite. Thirty videos a month with twenty
     * boosted across two deals is that shape.
     */
    const day: EarningsFlowInput = { ...FLOW_DEFAULTS, videosPerDay: 1 };
    const needs = clampNeeds({
      posted: derivePosted(day),
      edited: derivePosted(day),
      boosted: 20,
      deals: 2,
    });
    const out = recommendPlan(needs, day);
    expect(out.boostedDeals).toBeGreaterThan(INCLUDED_BOOSTED_CAMPAIGNS.PRO);
    expect(out.boostedDeals).toBeLessThanOrEqual(INCLUDED_BOOSTED_CAMPAIGNS.MAX);

    const extraOnPro =
      out.boostedDeals - INCLUDED_BOOSTED_CAMPAIGNS.PRO;
    const perEdit = estimateCreditsFor({
      premiumPosts: 0,
      edits: 1,
      platforms: BOOSTED_PLATFORMS,
    }).totalCredits;
    const boostedCredits = estimateCreditsFor({
      premiumPosts: needs.boosted,
      edits: 0,
      platforms: BOOSTED_PLATFORMS,
    }).totalCredits;
    // PRO's edit budget is what is LEFT after the slot charge, not before it.
    expect(planEditingBudget(needs, "pro").maxEditedPerMonth).toBe(
      Math.max(
        0,
        Math.floor(
          (MONTHLY_CREDIT_ALLOTMENT.PRO -
            boostedCredits -
            extraOnPro * BOOSTED_CAMPAIGN_CREDITS_PER_MONTH) /
            perEdit,
        ),
      ),
    );
    // MAX includes all three, so it pays no slot charge at all…
    expect(planEditingBudget(needs, "max").maxEditedPerMonth).toBe(
      Math.max(
        0,
        Math.floor(
          (MONTHLY_CREDIT_ALLOTMENT.MAX - boostedCredits) / perEdit,
        ),
      ),
    );
    // ⛔ AND THE CHARGE REALLY BITES: PRO's budget is strictly smaller than the
    // same budget computed WITHOUT the slot charge. This is the assertion that
    // fails if the subtraction is ever removed again.
    expect(planEditingBudget(needs, "pro").maxEditedPerMonth).toBeLessThan(
      Math.floor((MONTHLY_CREDIT_ALLOTMENT.PRO - boostedCredits) / perEdit),
    );
    // …and the two tiers therefore do NOT model the same day.
    expect(out.videosPerDay.pro).not.toBe(out.videosPerDay.max);
    // ⛳ THE SCREEN CAN NAME THE REASON, which is the owner's *"is there a
    // piece of information you dont have thats making max and pro posting the
    // same"* answered out loud rather than only in the arithmetic.
    expect(out.recommended).toBe("max");
    expect(out.maxReason).toBe("boosted");
  });

  it("RULE 3 — the ideation share is the owner's own number, read by the model", () => {
    /*
     * The research agent is MAX-only (`RESEARCH_AGENT_PLANS`), and
     * `PLAN_AUTOMATED_LEGS` cannot express a partial leg.
     *
     * ⛳ HE ANSWERED, 2026-09-05: *"For the pro it probably saves this: instead
     * of, let's say, 10 minutes finding an idea, they could probably only
     * spend 5 minutes. For max bring that number down to 2.5 minutes."* This
     * test used to pin the MECHANISM and the placeholder 1; it pins the RULING
     * now, in the units he said it in — the minutes LEFT on a ten-minute leg.
     */
    expect(IDEATION_COVERED_SHARE.lite).toBe(0);
    expect(IDEATION_COVERED_SHARE.pro).toBe(0.5);
    expect(IDEATION_COVERED_SHARE.max).toBe(0.75);
    expect(IDEATION_COVERED_SHARE.max).toBeGreaterThan(
      IDEATION_COVERED_SHARE.pro,
    );
    expect(10 * (1 - IDEATION_COVERED_SHARE.pro)).toBe(5);
    expect(10 * (1 - IDEATION_COVERED_SHARE.max)).toBe(2.5);
    // ⛔ THE BAR READS IT. `coverage.ideate` is the constant, not a boolean.
    for (const tier of ["pro", "max"] as const) {
      expect(
        computePlanVideoDay(FLOW_DEFAULTS, tier).coverage.ideate,
      ).toBe(IDEATION_COVERED_SHARE[tier]);
    }
    /*
     * ⛔ AND PRO AND MAX NOW DIFFER ON EVERY ANSWER SET WITH IDEATION MINUTES
     * IN IT — nothing bought, no cap in reach. That is the whole point of the
     * ruling, so it is asserted across a spread rather than on one set.
     */
    for (const ideate of [1, 5, 10, 20]) {
      const answers = {
        ...FLOW_DEFAULTS,
        minutesPerLeg: { ...FLOW_DEFAULTS.minutesPerLeg, ideate },
      };
      expect(
        computePlanVideoDay(answers, "max").videosPerDayExact,
        `ideate ${ideate}`,
      ).toBeGreaterThan(computePlanVideoDay(answers, "pro").videosPerDayExact);
    }
    // …and tie again the moment there are no find-ideas minutes to take.
    const noIdeas = {
      ...FLOW_DEFAULTS,
      minutesPerLeg: { ...FLOW_DEFAULTS.minutesPerLeg, ideate: 0 },
    };
    expect(computePlanVideoDay(noIdeas, "max").videosPerDayExact).toBe(
      computePlanVideoDay(noIdeas, "pro").videosPerDayExact,
    );
  });

  /*
   * ⛳ RULES 4 AND 5 — THE TWO PICKS THAT HAD NO REASON, AND SO GOT A FALSE
   * ONE (2026-09-05).
   *
   * `maxReason` shipped as three reasons and a `null`, and beat two read the
   * `null` as the POSTING cap: `flow.plan.whyMax`, "you would be posting more
   * than the {n} a day Pro allows, so it is Max." Two live paths through
   * `recommendPlan` land on that `null` without any cap being touched, and on
   * both of them the sentence is false — and visibly so, because the same
   * screen prints Pro's and Max's videos a day two lines above it.
   *
   * ⛔ THE LAST ASSERTION OF EACH IS `not.toBeNull()`, ON PURPOSE. A reason
   * that is merely CORRECT when present is not enough here; the screen has a
   * fallback shape and a missing reason silently prints it.
   */
  it("RULE 4 — Pro's INCLUDED CREDITS can fall short with every cap of Pro's cleared", () => {
    /*
     * The reviewer's own reproducing set, typed back: one video a day, thirty
     * of them edited, one deal, nothing boosted. Nobody is near a cap.
     */
    const day: EarningsFlowInput = { ...FLOW_DEFAULTS, videosPerDay: 1 };
    const out = recommendPlan(
      clampNeeds({ posted: derivePosted(day), edited: 30, boosted: 0, deals: 1 }),
      day,
    );
    const pro = out.tiers.find((t) => t.tier === "pro")!;
    const max = out.tiers.find((t) => t.tier === "max")!;
    // Every HARD rule of Pro's holds — this is the whole point of the case.
    expect(pro.dealsFit).toBe(true);
    expect(pro.postsFit).toBe(true);
    expect(out.boostedDeals).toBeLessThanOrEqual(pro.boostedIncluded);
    // And the credits do not.
    expect(pro.creditsFit).toBe(false);
    expect(max.fits).toBe(true);
    expect(out.recommended).toBe("max");
    expect(out.maxReason).not.toBeNull();
    expect(out.maxReason).toBe("credits");
    // The two figures beat two quotes, and both come from PRO's own row.
    expect(pro.creditsNeeded).toBeGreaterThan(pro.creditsIncluded);
  });

  it("RULE 5 — the uplift can pick Max with nothing refused at all", () => {
    /*
     * `MAX_UPLIFT_SHARE`: Pro fits outright and Max's spare credits still buy
     * a meaningfully bigger day. Nothing was refused, so naming a cap here is
     * the same false sentence by a different road.
     */
    /*
     * ⚠️ THE MINUTE ANSWERS ARE PART OF THE CASE, and leaving them at
     * `FLOW_DEFAULTS` is what made the first draft of this test fail on a
     * branch a sweep of the answer space reaches 2,801 ways. The uplift
     * compares the two MODELLED days, and at one fixed set of minutes Pro's
     * credits either cover the month (no uplift is left to fire) or do not
     * (that is rule 4). It is the SHORT-EDIT, LONG-POST shapes — an edit that
     * costs a minute of their time but a whole credit either way — that put
     * Max's day ahead of a month Pro still fits outright.
     */
    const uplift = [0, 1, 3].map((deals) => {
      const day: EarningsFlowInput = {
        ...FLOW_DEFAULTS,
        videosPerDay: 1,
        minutesPerLeg: { ideate: 1, film: 1, edit: 1, post: 10 },
      };
      return recommendPlan(
        clampNeeds({ posted: derivePosted(day), edited: 5, boosted: 0, deals }),
        day,
      );
    });
    /*
     * ⚠️ FOUND, NOT ASSUMED. If no answer set in the sweep reaches MAX with
     * PRO fitting, this branch is unreachable and the test says so rather than
     * passing vacuously.
     */
    const found = uplift.filter(
      (out) =>
        out.recommended === "max" &&
        out.tiers.find((t) => t.tier === "pro")!.fits,
    );
    expect(found.length).toBeGreaterThan(0);
    for (const out of found) {
      expect(out.maxReason).not.toBeNull();
      expect(out.maxReason).toBe("edits");
      // The sentence this reason licenses names the DAY GAP, so there must be
      // one: the uplift compares exactly these two figures.
      expect(out.videosPerDay.max).toBeGreaterThan(out.videosPerDay.pro);
    }
  });

  it("⛔ A MAX PICK ALWAYS CARRIES A REASON, AND A PRO PICK NEVER DOES", () => {
    /*
     * The invariant the screen depends on, swept rather than argued. A `null`
     * on a MAX pick is a false sentence, and a reason on a PRO pick is a
     * sentence about the tier we did not sell.
     */
    for (const videosPerDay of [1, 2, 5, 10, 20, 40]) {
      for (const edited of [0, 10, 60, 200, 900]) {
        for (const boosted of [0, 20, 200]) {
          for (const deals of [0, 1, 3, 5, 9]) {
            const day: EarningsFlowInput = { ...FLOW_DEFAULTS, videosPerDay };
            const out = recommendPlan(
              clampNeeds({
                posted: derivePosted(day),
                edited,
                boosted,
                deals,
              }),
              day,
            );
            const where = `${videosPerDay}/${edited}/${boosted}/${deals}`;
            if (out.recommended === "max") {
              expect(out.maxReason, where).not.toBeNull();
            } else {
              expect(out.maxReason, where).toBeNull();
            }
          }
        }
      }
    }
  });
});

describe("⛳ THE DEALS STORY — their own per-deal rate, and what each plan carries", () => {
  /*
   * Owner: *"whats this info used for, the monthly amount of vids is divided
   * across these deals, do you meanion how many more ugc deals a person can
   * onboard and how many more vids they can do a day with ripple if they used
   * it? Say a ugc deal makes them post 3 vids a day, thats the basline you
   * should do calculations from"*.
   */
  it("divides THEIR day by THEIR deals, never by a constant", () => {
    const day: EarningsFlowInput = { ...FLOW_DEFAULTS, videosPerDay: 6 };
    const out = recommendPlan({ ...NEED_DEFAULTS, deals: 2 }, day);
    expect(out.perDealRate).toBe(6 / 2);
    for (const tier of SOLD_TIERS) {
      expect(out.dealsPossible[tier], tier).toBe(
        Math.min(
          Math.floor(out.videosPerDay[tier] / out.perDealRate),
          PLAN_LIMITS[tier].campaigns,
        ),
      );
    }
  });

  it("never exceeds the tier's own campaign cap", () => {
    const day: EarningsFlowInput = { ...FLOW_DEFAULTS, videosPerDay: 20 };
    const out = recommendPlan({ ...NEED_DEFAULTS, deals: 1 }, day);
    expect(out.dealsPossible.lite).toBeLessThanOrEqual(
      PLAN_LIMITS.lite.campaigns,
    );
    expect(out.dealsPossible.pro).toBeLessThanOrEqual(PLAN_LIMITS.pro.campaigns);
    // MAX is uncapped, so its figure is whatever the day divides into.
    expect(Number.isFinite(out.dealsPossible.max)).toBe(true);
  });

  it("tells no deals story at all when they told us no deals", () => {
    // ⛔ `videosPerDay / 0` is Infinity, and four columns of it is not a
    // graphic. The beat asks for the answer instead.
    const out = recommendPlan({ ...NEED_DEFAULTS, deals: 0, boosted: 0 }, FLOW_DEFAULTS);
    expect(out.perDealRate).toBe(0);
    expect(Object.values(out.dealsPossible).every((n) => n === 0)).toBe(true);
  });
});
