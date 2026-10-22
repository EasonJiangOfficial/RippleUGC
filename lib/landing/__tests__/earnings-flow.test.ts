/**
 * THE EARNINGS MODEL — arithmetic, defaults, and the two constants that make
 * it honest.
 *
 * Every number pinned here would FAIL against the model this replaced
 * (lib/landing/earnings-calculator.ts, views x CPM): that module had no
 * concept of base pay, of a minute, or of a plan.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

import {
  AUTOMATED_CAPABILITIES,
  AUTOMATED_LEGS,
  DAYS_PER_MONTH,
  DAYS_PER_WEEK,
  FLOW_DEFAULTS,
  IDEATION_COVERED_SHARE,
  INPUT_LIMITS,
  MODELLED_BRANDS,
  PLAN_AUTOMATED_LEGS,
  VIDEO_LEGS,
  WORKDAY_MINUTES,
  computeEarningsFlow,
  computePlanCeiling,
  computePlanVideoDay,
  dealScaledMonthlyIncome,
  dealScaledVideosPerDay,
  formatHours,
  potentialDealsForPlan,
  videosPerDealPerDay,
  formatMoney,
  type EarningsFlowInput,
} from "@/lib/landing/earnings-flow";
import { SOLD_TIERS } from "@/lib/pricing-display";
import { PLAN_LIMITS } from "@/lib/plan-features";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { planEditingBudget } from "@/components/pricing/flow/recommend";

describe("the owner's defaults, verbatim", () => {
  it("is 5 videos/day, $25 base pay, and 15 / 10 / 10 / 10 minutes", () => {
    expect(FLOW_DEFAULTS.videosPerDay).toBe(5);
    expect(FLOW_DEFAULTS.basePayPerVideo).toBe(25);
    expect(FLOW_DEFAULTS.minutesPerLeg.edit).toBe(15);
    expect(FLOW_DEFAULTS.minutesPerLeg.film).toBe(10);
    expect(FLOW_DEFAULTS.minutesPerLeg.post).toBe(10);
    expect(FLOW_DEFAULTS.minutesPerLeg.ideate).toBe(10);
  });

  it("asks about all four legs of making a video", () => {
    expect([...VIDEO_LEGS].sort()).toEqual(["edit", "film", "ideate", "post"]);
  });

  it("automates edit, post and ideate — and NEVER filming", () => {
    // The owner named auto-editing, auto-posting, auto-warm-up and ideation.
    // Filming is absent from that list and a human still does it; if this
    // assertion ever flips, the page is claiming to hold a camera.
    expect([...AUTOMATED_LEGS].sort()).toEqual(["edit", "ideate", "post"]);
    expect(AUTOMATED_LEGS).not.toContain("film");
  });

  // ⬅️ 2026-10-21: "Auto-warm-up" left the list with boosted posting. Every
  // capability the page names is now a leg it actually automates.
  it("names only capabilities whose leg is automated — no warm-up", () => {
    const labels = AUTOMATED_CAPABILITIES.map((c) => c.label);
    expect(labels).toEqual(["Auto-editing", "Auto-posting", "Ideation"]);
    expect(labels.some((l) => /warm/i.test(l))).toBe(false);
    // ...and every OTHER capability maps to a leg that is actually automated.
    for (const cap of AUTOMATED_CAPABILITIES) {
      expect(AUTOMATED_LEGS).toContain(cap.leg);
    }
  });
});

describe("the month and the week are decided once", () => {
  it("is a 30-day month, 7 days a week", () => {
    expect(DAYS_PER_MONTH).toBe(30);
    expect(DAYS_PER_WEEK).toBe(7);
  });

  it("uses DAYS_PER_MONTH and never a second month length", () => {
    // The source must not contain a competing month: 4.33 weeks, 30.44 days,
    // 365/12, or a bare 31/28. A calculator that switches month length between
    // two figures is what makes the whole thing feel rigged.
    const source = readFileSync(
      join(process.cwd(), "lib/landing/earnings-flow.ts"),
      "utf8",
    );
    // Strip comments first — the docblock legitimately DISCUSSES 30.44 and
    // 4.33 to explain why they were rejected.
    const code = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^[ \t]*\/\/.*$/gm, "");
    expect(code).not.toMatch(/4\.33/);
    expect(code).not.toMatch(/30\.44/);
    expect(code).not.toMatch(/365\s*\/\s*12/);
    // The one place a month length may be written down.
    expect(code.match(/DAYS_PER_MONTH\s*=\s*30/g)).toHaveLength(1);
  });

  it("scales strictly with DAYS_PER_MONTH", () => {
    const r = computeEarningsFlow(FLOW_DEFAULTS);
    expect(r.videosPerMonth).toBe(FLOW_DEFAULTS.videosPerDay * DAYS_PER_MONTH);
  });
});

describe("computeEarningsFlow at the defaults", () => {
  const r = computeEarningsFlow(FLOW_DEFAULTS);

  it("costs a video 45 minutes today and 10 on Ripple", () => {
    expect(r.minutesPerVideoToday).toBe(45);
    expect(r.minutesSavedPerVideo).toBe(35);
    expect(r.minutesPerVideoWithRipple).toBe(10);
  });

  it("is 150 videos and $3,750 of base pay a month", () => {
    expect(r.videosPerMonth).toBe(150);
    expect(r.monthlyBasePay).toBe(3_750);
  });

  it("is 112.5 hours today, 25 with Ripple, 87.5 back", () => {
    expect(r.hoursPerMonthToday).toBe(112.5);
    expect(r.hoursPerMonthWithRipple).toBe(25);
    expect(r.hoursSavedPerMonth).toBe(87.5);
    // The three are one identity, not three independent numbers.
    expect(r.hoursPerMonthToday - r.hoursPerMonthWithRipple).toBe(
      r.hoursSavedPerMonth,
    );
  });

  it("values the reclaimed time at TODAY's pace, not the automated one", () => {
    // 87.5 hrs = 5,250 min; at 45 min a video that is 116 whole videos.
    // Dividing by the post-automation 10 min instead would say 525 videos and
    // $13,125 — arithmetically consistent and completely uncredible, because
    // there is no demand model behind it. This assertion IS that decision.
    expect(r.extraVideosPerMonth).toBe(116);
    expect(r.extraMonthlyEarnings).toBe(2_900);
    expect(r.totalMonthlyEarnings).toBe(6_650);
    expect(r.extraVideosPerMonth).toBeLessThan(
      (r.hoursSavedPerMonth * 60) / r.minutesPerVideoWithRipple,
    );
  });

  it("floors partial videos rather than rounding them up", () => {
    // 5,250 / 45 = 116.67. Rounding would say 117 and hand the headline $25 of
    // free money.
    expect(r.extraVideosPerMonth).toBe(
      Math.floor((r.hoursSavedPerMonth * 60) / r.minutesPerVideoToday),
    );
  });
});

describe("computeEarningsFlow responds to the visitor's answers", () => {
  it("doubles with the videos per day", () => {
    const r = computeEarningsFlow({
      ...FLOW_DEFAULTS,
      videosPerDay: 10,
    });
    expect(r.videosPerMonth).toBe(300);
    expect(r.monthlyBasePay).toBe(7_500);
    expect(r.hoursSavedPerMonth).toBe(175);
  });

  it("saves nothing when the automated legs take no time", () => {
    const r = computeEarningsFlow({
      ...FLOW_DEFAULTS,
      minutesPerLeg: { ideate: 0, film: 20, edit: 0, post: 0 },
    });
    expect(r.minutesSavedPerVideo).toBe(0);
    expect(r.hoursSavedPerMonth).toBe(0);
    expect(r.extraVideosPerMonth).toBe(0);
    expect(r.totalMonthlyEarnings).toBe(r.monthlyBasePay);
  });

  it("clamps hostile input instead of printing it", () => {
    const r = computeEarningsFlow({
      videosPerDay: 1e9,
      basePayPerVideo: Number.NaN,
      minutesPerLeg: { ideate: -5, film: 1e6, edit: 12.6, post: 10 },
    });
    expect(r.input.videosPerDay).toBe(INPUT_LIMITS.videosPerDay.max);
    expect(r.input.basePayPerVideo).toBe(INPUT_LIMITS.basePayPerVideo.min);
    expect(r.input.minutesPerLeg.ideate).toBe(INPUT_LIMITS.minutesPerLeg.min);
    expect(r.input.minutesPerLeg.film).toBe(INPUT_LIMITS.minutesPerLeg.max);
    expect(r.input.minutesPerLeg.edit).toBe(13); // rounded, not truncated
    expect(Number.isFinite(r.totalMonthlyEarnings)).toBe(true);
  });

  it("never divides by zero when every leg is zero", () => {
    const r = computeEarningsFlow({
      ...FLOW_DEFAULTS,
      minutesPerLeg: { ideate: 0, film: 0, edit: 0, post: 0 },
    });
    expect(r.extraVideosPerMonth).toBe(0);
    expect(r.totalMonthlyEarnings).toBe(r.monthlyBasePay);
  });
});

describe("the plan ceilings", () => {
  it("LITE automates POSTING ONLY — it has no auto-edit and no ideation", () => {
    // Owner in lib/plan-features.ts: "lite is only limited to api posting
    // without auto warmup or editing". This is the whole reason LITE's ceiling
    // is a fraction of PRO's, and it is a truthful reason.
    expect(PLAN_AUTOMATED_LEGS.lite).toEqual(["post"]);
    expect(PLAN_AUTOMATED_LEGS.pro).toEqual(AUTOMATED_LEGS);
    expect(PLAN_AUTOMATED_LEGS.max).toEqual(AUTOMATED_LEGS);
  });

  it("publishes $500 / $750 / $5,825 — recomputed, not the old figures", () => {
    // The OLD published headlines were $500 / $1,500 / $5,000, from a model
    // with 15 min saved a video, 54 min to make one and $20 a video. All three
    // constants changed; two of these three numbers therefore had to move.
    expect(computePlanCeiling("lite").monthlyEarnings).toBe(500);
    // ⬅️ $5,250 until 2026-10-21. PRO's restored cap is 10 a day, so the 9 a
    // day it is modelled at leaves 1 a day of posting headroom: $750.
    expect(computePlanCeiling("pro").monthlyEarnings).toBe(750);
    expect(computePlanCeiling("max").monthlyEarnings).toBe(5_825);
    expect(computePlanCeiling("pro").monthlyEarnings).not.toBe(1_500);
    expect(computePlanCeiling("max").monthlyEarnings).not.toBe(5_000);
  });

  it("is bounded by a real 8-hour day, and says which bound won", () => {
    expect(WORKDAY_MINUTES).toBe(480);
    // MAX is modelled on 10 brands x 3 = 30 videos a day. At 45 min a video
    // that is a 22.5-HOUR day, every day, for a month — the arithmetic lying
    // on its own. The working day is what stops it at 10.
    expect(computePlanCeiling("max").videosPerDay).toBe(10);
    expect(computePlanCeiling("max").boundBy).toBe("working-day");
    // LITE and PRO are still bounded by the brands modelled, not the clock.
    expect(computePlanCeiling("lite").videosPerDay).toBe(3);
    expect(computePlanCeiling("lite").boundBy).toBe("demand");
    expect(computePlanCeiling("pro").videosPerDay).toBe(9);
    expect(computePlanCeiling("pro").boundBy).toBe("demand");
  });

  // UI-1 (2026-10-22): the "why" panel prints hours back and minutes a video,
  // so the headline must be that arithmetic, or the stated cap that cut it.
  it("the headline is the panel's own arithmetic, and a posting-headroom cut is carried, not hidden", () => {
    const minutesPerVideo = computeEarningsFlow(FLOW_DEFAULTS).minutesPerVideoToday;
    for (const tier of ["lite", "pro", "max"] as const) {
      const c = computePlanCeiling(tier);
      expect(c.uncappedExtraVideosPerMonth, tier).toBe(Math.floor((c.hoursSavedPerMonth * 60) / minutesPerVideo));
      expect(c.extraVideosPerMonth, tier).toBe(Math.min(c.uncappedExtraVideosPerMonth, (PLAN_LIMITS[tier].postsPerDay - c.videosPerDay) * DAYS_PER_MONTH));
      expect(c.monthlyEarnings, tier).toBe(c.extraVideosPerMonth * FLOW_DEFAULTS.basePayPerVideo);
    }
    // PRO: 157.5 hours buy 210 videos; 9 of its 10 a day leave room for 30.
    expect(computePlanCeiling("pro")).toMatchObject({ uncappedExtraVideosPerMonth: 210, extraVideosPerMonth: 30, monthlyEarnings: 750 });
  });

  it("never advertises more videos than the plan lets you post", () => {
    for (const tier of ["lite", "pro", "max"] as const) {
      const c = computePlanCeiling(tier);
      const totalPerMonth =
        c.videosPerDay * DAYS_PER_MONTH + c.extraVideosPerMonth;
      expect(totalPerMonth).toBeLessThanOrEqual(
        PLAN_LIMITS[tier].postsPerDay * DAYS_PER_MONTH,
      );
    }
  });

  it("keeps the modelled brands as the only demand-side bound, and within the cap", () => {
    // This record is a marketing judgement and must NOT be re-derived from
    // PLAN_LIMITS. It stays as it is.
    expect(MODELLED_BRANDS).toEqual({ free: 1, lite: 1, pro: 3, max: 10 });
    // ⬅️ WAS `toBe(Infinity)` (2026-08), REPLACED 2026-09-02 when the owner
    // re-capped LITE at 3 and PRO at 5. The `Infinity` form was really asking
    // "does anything bound demand except this record?"; the stronger question
    // now is whether the EARNINGS CLAIM fits inside what the plan allows. A
    // card promising a Lite creator 3 brands' worth of income on a plan that
    // holds 3 UGC Deals is honest; promising 4 would not be.
    for (const tier of ["lite", "pro", "max"] as const) {
      expect(MODELLED_BRANDS[tier]).toBeLessThanOrEqual(
        PLAN_LIMITS[tier].campaigns,
      );
    }
  });

  it("hands 15 / 157.5 / 175 hours back a month", () => {
    expect(computePlanCeiling("lite").hoursSavedPerMonth).toBe(15);
    expect(computePlanCeiling("pro").hoursSavedPerMonth).toBe(157.5);
    expect(computePlanCeiling("max").hoursSavedPerMonth).toBe(175);
  });

  it("still resolves the internal `free` state without displaying it", () => {
    expect(computePlanCeiling("free").monthlyEarnings).toBe(0);
  });
});

describe("formatting", () => {
  it("prints whole dollars with separators", () => {
    expect(formatMoney(3_750)).toBe("$3,750");
    expect(formatMoney(0)).toBe("$0");
  });

  it("prints one decimal and trims a trailing .0", () => {
    expect(formatHours(112.5)).toBe("112.5");
    expect(formatHours(25)).toBe("25");
    expect(formatHours(157.5)).toBe("157.5");
  });
});

/**
 * ⛳ THE DAY ONE PLAN GETS THEM TO — the arithmetic behind the typeform's
 * headline, and the whole of the owner's correction to it.
 *
 * Owner, 2026-09-04, reading "With Ripple you could make 10 to 20": *"is the
 * 10-20 number the calculation or is the amount you set as default? You
 * shouldnt use default numbers, use calculations from the quesitons"*, then
 * naming the calculation: *"for the typeform are you calculating how many more
 * posts they could make with pro and max by using their recording time, and
 * then subtracting their editing time, warmup time, inspo time since ripple
 * covers it?"*
 *
 * ⛔ NOT ONE EXPECTED VALUE IS A MULTIPLE OF THE STATED DAY. Every assertion
 * below derives from the four minute answers and from `PLAN_LIMITS`, which is
 * what makes this suite a test of the rule rather than a restatement of a
 * constant that was just deleted.
 */
describe("computePlanVideoDay — the same hours, at a cheaper price per video", () => {
  /** Twenty minutes a video, evenly split, five a day. A 100-minute budget. */
  const even: EarningsFlowInput = {
    videosPerDay: 5,
    basePayPerVideo: 25,
    minutesPerLeg: { ideate: 5, film: 5, edit: 5, post: 5 },
  };

  it("carries the TIME BUDGET forward and nothing else", () => {
    // Ripple does not give anybody a longer day. The budget is the day they
    // stated, and it is identical on every plan.
    for (const tier of SOLD_TIERS) {
      const day = computePlanVideoDay(even, tier);
      expect(day.minutesPerDayToday).toBe(
        even.videosPerDay * day.minutesPerVideoToday,
      );
      expect(day.minutesPerVideoToday).toBe(
        VIDEO_LEGS.reduce((n, leg) => n + even.minutesPerLeg[leg], 0),
      );
    }
  });

  /**
   * ⛳ CHANGED TO THE NEW RULING, 2026-09-04, NOT WEAKENED. It asserted that
   * EVERY automated leg came off every video, editing included. Owner, on the
   * build that produced: *"I swear pro and max are different, max has more
   * features than pro that reduce time more doesnt it?"* — and the reason they
   * were not was exactly this rule. Editing is credit-metered, so it comes off
   * only the videos the plan's credits pay for; the other legs still come off
   * all of them. The old assertion is the `fullyEdited` case below.
   *
   * ⬅️ `minutesPerVideoOnPlan(input, plan)` was also asserted here and is
   * DELETED — it modelled the same too-generous rule as a second exported
   * function, which is how a screen and a recommender start quoting two costs
   * for one video.
   */
  it("re-prices one video with the legs this plan automates FOR FREE removed", () => {
    for (const tier of SOLD_TIERS) {
      const day = computePlanVideoDay(even, tier);
      // No editing budget: Ripple edits nothing, so the edit leg stays theirs.
      const free = PLAN_AUTOMATED_LEGS[tier].filter((leg) => leg !== "edit");
      /*
       * ⛳ AND FIND-IDEAS IS A SHARE, NOT A LEG (2026-09-05). Owner: *"instead
       * of, let's say, 10 minutes finding an idea, they could probably only
       * spend 5 minutes. For max bring that number down to 2.5 minutes"* —
       * `IDEATION_COVERED_SHARE`. ⛔ NOT WEAKENED: the rule asserted is still
       * "every automated leg comes off, at the share this plan covers it", and
       * it is read from the constant so a changed ruling moves the test with
       * the model rather than round it.
       */
      const saved = free.reduce(
        (n, leg) =>
          n +
          even.minutesPerLeg[leg] *
            (leg === "ideate" ? IDEATION_COVERED_SHARE[tier] : 1),
        0,
      );
      expect(day.minutesSavedPerVideo).toBe(saved);
      expect(day.minutesPerVideoOnPlan).toBe(
        Math.round(day.minutesPerVideoToday - saved),
      );
      expect(day.coverage.ideate).toBe(
        PLAN_AUTOMATED_LEGS[tier].includes("ideate")
          ? IDEATION_COVERED_SHARE[tier]
          : 0,
      );
      expect(day.editCoverage).toBe(0);
      expect(day.coverage.edit).toBe(0);
      expect(day.coverage.film).toBe(0);
    }
  });

  it("⛳ SPLITS PRO AND MAX ON FIND-IDEAS ALONE, WITH NOTHING BOUGHT", () => {
    /*
     * The owner's ruling, read back as the sentence he said it in: a
     * ten-minute find-ideas leg leaves FIVE minutes on Pro and TWO AND A HALF
     * on Max. ⛔ Asserted through the constant AND against his own arithmetic,
     * because a constant that agrees with itself proves nothing.
     */
    expect(IDEATION_COVERED_SHARE.pro).toBe(0.5);
    expect(IDEATION_COVERED_SHARE.max).toBe(0.75);
    const tenMinuteIdeas: EarningsFlowInput = {
      ...even,
      minutesPerLeg: { ideate: 10, film: 10, edit: 15, post: 10 },
    };
    const left = (tier: "pro" | "max") =>
      tenMinuteIdeas.minutesPerLeg.ideate *
      (1 - computePlanVideoDay(tenMinuteIdeas, tier).coverage.ideate);
    expect(left("pro")).toBe(5);
    expect(left("max")).toBe(2.5);
    // …and that difference alone is a bigger day on MAX, with no editing
    // budget on either side. This is the tie the ruling was given to break.
    const pro = computePlanVideoDay(tenMinuteIdeas, "pro");
    const max = computePlanVideoDay(tenMinuteIdeas, "max");
    expect(max.videosPerDayExact).toBeGreaterThan(pro.videosPerDayExact);
    // ⛔ AND IT IS THE IDEATION THAT DID IT: with a zero find-ideas leg and
    // the same everything else, the two tiers are identical again.
    const noIdeas = {
      ...tenMinuteIdeas,
      minutesPerLeg: { ...tenMinuteIdeas.minutesPerLeg, ideate: 0 },
    };
    expect(computePlanVideoDay(noIdeas, "max").videosPerDayExact).toBe(
      computePlanVideoDay(noIdeas, "pro").videosPerDayExact,
    );
  });

  it("takes the WHOLE edit leg only when the credits pay for every video", () => {
    // Every video edited, and a budget with room for all of them: this is the
    // old unconditional rule, now as the case where it is actually true.
    const fullyEdited = computePlanVideoDay(even, "pro", {
      editedShare: 1,
      maxEditedPerMonth: Number.MAX_SAFE_INTEGER,
    });
    expect(fullyEdited.editCoverage).toBe(1);
    expect(fullyEdited.coverage.edit).toBe(1);
    /*
     * ⛳ FILMING **PLUS THE FIND-IDEAS MINUTES PRO DOES NOT TAKE** (2026-09-05).
     * It asserted filming alone, which was only true while Pro removed the
     * whole ideation leg. Half of it is theirs now, so the cost of a video
     * with every edit paid for is `film + ideate x (1 - share)` — and that is
     * derived from the constant, not typed.
     */
    const proIdeasLeft =
      even.minutesPerLeg.ideate * (1 - IDEATION_COVERED_SHARE.pro);
    expect(fullyEdited.minutesPerVideoOnPlan).toBe(
      Math.round(even.minutesPerLeg.film + proIdeasLeft),
    );
    expect(fullyEdited.minutesSavedPerVideo).toBe(
      PLAN_AUTOMATED_LEGS.pro.reduce(
        (n, leg) =>
          n +
          even.minutesPerLeg[leg] *
            (leg === "ideate" ? IDEATION_COVERED_SHARE.pro : 1),
        0,
      ),
    );
    expect(fullyEdited.videosPerDay).toBeGreaterThan(
      computePlanVideoDay(even, "pro").videosPerDay,
    );
  });

  it("⛳ MAX OUT-EDITS PRO ON THE SAME ANSWERS, WHICH IS THE WHOLE RULING", () => {
    /*
     * Owner, 2026-09-04: *"I swear pro and max are different, max has more
     * features than pro that reduce time more doesnt it?"*
     *
     * ⛔ THE BUDGETS ARE NOT TYPED. `planEditingBudget` prices the visitor's
     * ask against each tier's real allotment; all this test knows is that
     * MAX's allotment is bigger than PRO's, which `MONTHLY_CREDIT_ALLOTMENT`
     * asserts for the record.
     */
    expect(MONTHLY_CREDIT_ALLOTMENT.MAX).toBeGreaterThan(
      MONTHLY_CREDIT_ALLOTMENT.PRO,
    );
    /*
     * ⚠️ A HEAVY EDIT LEG, ON PURPOSE, AND IT IS THE HONEST SHAPE OF THE RULE.
     * The credits gap is 25 videos a MONTH; against a five-minute edit leg
     * that is 125 minutes out of a month with thousands in it, and the two
     * tiers land on the same rounded day. The gap only moves the DAY for a
     * creator whose editing is the expensive leg — an hour a video here — and
     * the model must say so rather than manufacture a difference for everyone.
     * (Above PRO's posting cap they part company for the other reason; that is
     * `⛔ NEVER PROMISES MORE THAN THE PLAN CAN POST`.)
     */
    const slowEdit: EarningsFlowInput = {
      videosPerDay: 2,
      basePayPerVideo: 25,
      minutesPerLeg: { ideate: 5, film: 5, edit: 60, post: 5 },
    };
    // Every video edited, so the credits are the binding constraint on both.
    const needs = { posted: 60, edited: 60, deals: 1 };
    const pro = computePlanVideoDay(slowEdit, "pro", planEditingBudget(needs, "pro"));
    const max = computePlanVideoDay(slowEdit, "max", planEditingBudget(needs, "max"));
    expect(pro.editedPerMonth).toBe(pro.editsRequestedPerMonth);
    expect(max.editedPerMonth).toBe(max.editsRequestedPerMonth);
    expect(max.videosPerDay).toBeGreaterThan(pro.videosPerDay);
  });

  it("counts Max editing for every video they asked to have edited", () => {
    /**
     * Owner, 2026-09-19, on a Max result that printed "0 of 120 edited for
     * you": *"max covers editing im not sure why it's not being counted"*.
     */
    const asked: EarningsFlowInput = {
      videosPerDay: 4,
      basePayPerVideo: 25,
      minutesPerLeg: { ideate: 20, film: 45, edit: 30, post: 30 },
    };
    const needs = { posted: 120, edited: 120, deals: 10 };
    const max = computePlanVideoDay(
      asked,
      "max",
      planEditingBudget(needs, "max"),
    );
    expect(max.editsRequestedPerMonth).toBeGreaterThan(0);
    expect(max.editedPerMonth).toBe(max.editsRequestedPerMonth);
    expect(max.coverage.edit).toBe(1);
  });

  it("ties PRO and MAX when the visitor asked for no editing at all", () => {
    // The honest tie the plan beat states in one line. Nothing bought, nothing
    // saved, and the screen says so instead of inventing a gap.
    const none = { posted: 150, edited: 0, deals: 1 };
    const pro = computePlanVideoDay(even, "pro", planEditingBudget(none, "pro"));
    const max = computePlanVideoDay(even, "max", planEditingBudget(none, "max"));
    expect(pro.editCoverage).toBe(0);
    expect(pro.videosPerDay).toBe(max.videosPerDay);
  });

  it("gives LITE no automated editing however big the budget passed to it", () => {
    // LITE is outside the credit system, so a caller handing it a generous
    // budget must not buy it a leg the product does not sell.
    const lite = computePlanVideoDay(even, "lite", {
      editedShare: 1,
      maxEditedPerMonth: Number.MAX_SAFE_INTEGER,
    });
    expect(lite.editCoverage).toBe(0);
    expect(lite.maxEditedPerMonth).toBe(0);
    expect(lite.minutesPerVideoOnPlan).toBe(
      even.minutesPerLeg.ideate + even.minutesPerLeg.film + even.minutesPerLeg.edit,
    );
  });

  it("gives LITE a SMALLER day than PRO out of the same budget", () => {
    // Lite keeps editing and ideation. A recommender that used one number for
    // every tier would be a multiplier wearing a calculation's clothes.
    expect(PLAN_AUTOMATED_LEGS.lite).not.toEqual(PLAN_AUTOMATED_LEGS.pro);
    expect(computePlanVideoDay(even, "lite").videosPerDay).toBeLessThan(
      computePlanVideoDay(even, "pro").videosPerDay,
    );
  });

  it("is budget ÷ cost, floored — never a multiple of the stated day", () => {
    const pro = computePlanVideoDay(even, "pro");
    /*
     * ⛳ THE DIVISOR IS THE **EXACT** COST, NOT THE PRINTED ONE (2026-09-05).
     * It divided by `minutesPerVideoOnPlan`, which is ROUNDED to a whole
     * minute for the label — and that was only equal to the real divisor while
     * every leg came off whole. Half a find-ideas leg is fractional by
     * construction (12.5 minutes here, printed as 13), so dividing by the
     * label now answers a different question than the model does. The cost is
     * spelled out from the four answers and the constant instead.
     */
    const proCost =
      even.minutesPerLeg.film +
      even.minutesPerLeg.ideate * (1 - IDEATION_COVERED_SHARE.pro) +
      even.minutesPerLeg.edit;
    expect(pro.uncappedVideosPerDay).toBe(
      Math.floor(pro.minutesPerDayToday / proCost),
    );
    // ⛔ THE DELETED BAND. `GROWTH_CEILING` was 4; the answer here is 20 out of
    // a 100-minute budget at 5 minutes a video, and it coincides only because
    // this set is even. Change one leg and they part company, which is the
    // point — so assert the derivation, not the coincidence.
    const lopsided: EarningsFlowInput = {
      ...even,
      minutesPerLeg: { ideate: 10, film: 2, edit: 20, post: 10 },
    };
    const odd = computePlanVideoDay(lopsided, "pro");
    expect(odd.uncappedVideosPerDay).not.toBe(lopsided.videosPerDay * 4);
    // ⛳ THE DIVISOR IS FILM **PLUS EDIT** with no editing bought (2026-09-04)
    // **PLUS THE HALF OF THE FIND-IDEAS LEG PRO LEAVES THEM** (2026-09-05):
    // 2 + 5 + 20 out of a 5 x 42 minute day.
    const oddIdeasLeft =
      lopsided.minutesPerLeg.ideate * (1 - IDEATION_COVERED_SHARE.pro);
    expect(odd.uncappedVideosPerDay).toBe(
      Math.floor(
        (lopsided.videosPerDay * 42) /
          (lopsided.minutesPerLeg.film +
            oddIdeasLeft +
            lopsided.minutesPerLeg.edit),
      ),
    );
    // …and with the edits paid for, what is left is filming and those same
    // find-ideas minutes. ⛔ Filming ALONE is no longer the floor, and that is
    // the ruling rather than a rounding: Pro does not take the whole leg.
    expect(
      computePlanVideoDay(lopsided, "pro", {
        editedShare: 1,
        maxEditedPerMonth: Number.MAX_SAFE_INTEGER,
      }).uncappedVideosPerDay,
    ).toBe(
      Math.floor(
        (lopsided.videosPerDay * 42) /
          (lopsided.minutesPerLeg.film + oddIdeasLeft),
      ),
    );
  });

  it("⛔ NEVER PROMISES MORE THAN THE PLAN CAN POST", () => {
    // A day no plan can publish is not a bolder headline, it is a false one.
    const heavy: EarningsFlowInput = { ...even, videosPerDay: 30 };
    for (const tier of SOLD_TIERS) {
      const day = computePlanVideoDay(heavy, tier);
      expect(day.postsPerDay).toBe(PLAN_LIMITS[tier].postsPerDay);
      expect(day.videosPerDay).toBeLessThanOrEqual(day.postsPerDay);
      expect(day.cappedByPlan).toBe(
        day.uncappedVideosPerDay > day.postsPerDay,
      );
    }
    // ⛳ CHANGED TO THE NEW RULING (2026-09-04). It asserted PRO stops at 60
    // and MAX at 100 on these answers, which was only true while editing was
    // free on both. With nothing bought the two tiers reach the SAME day and
    // PRO's cap is what parts them — so the cap is asserted where it bites.
    const paid = {
      editedShare: 1,
      maxEditedPerMonth: Number.MAX_SAFE_INTEGER,
    };
    expect(computePlanVideoDay(heavy, "pro", paid).videosPerDay).toBe(
      PLAN_LIMITS.pro.postsPerDay,
    );
    expect(computePlanVideoDay(heavy, "pro", paid).cappedByPlan).toBe(true);
    /*
     * ⛳ MAX'S CAP NO LONGER BITES ON THIS SET, AND THAT IS THE 2026-09-05
     * RULING RATHER THAN A REGRESSION. Max leaves them a QUARTER of the
     * find-ideas leg, so a video costs 6.25 minutes here instead of 5 and the
     * same budget reaches 96 a day, not 128. The cap is asserted where it
     * still bites — a busier day — so this stays a test of the ceiling and not
     * of one answer set.
     */
    // ⬅️ 2026-10-21: MAX's restored cap is 40 a day, so it bites on this set
    // too (the uncapped day is far past 40).
    const maxDay = computePlanVideoDay(heavy, "max", paid);
    expect(maxDay.cappedByPlan).toBe(true);
    expect(maxDay.videosPerDay).toBe(PLAN_LIMITS.max.postsPerDay);
    expect(maxDay.uncappedVideosPerDay).toBe(
      Math.floor(
        (heavy.videosPerDay * 20) /
          (even.minutesPerLeg.film +
            even.minutesPerLeg.ideate * (1 - IDEATION_COVERED_SHARE.max)),
      ),
    );
    const busier: EarningsFlowInput = { ...even, videosPerDay: 40 };
    expect(computePlanVideoDay(busier, "max", paid).videosPerDay).toBe(
      PLAN_LIMITS.max.postsPerDay,
    );
    expect(computePlanVideoDay(busier, "max", paid).cappedByPlan).toBe(true);
  });

  it("refuses to divide by a zero cost instead of printing Infinity", () => {
    // ⛔ NOT SILENTLY DEFAULTED. The question requires a minute; an answer that
    // still arrives at zero is a hand-edited payload, and the beat asks them to
    // check their minutes rather than promising an infinite day.
    /*
     * ⛳ RETARGETED, NOT WEAKENED (2026-09-05). The guard is `handsCost <= 0`
     * and always was; what MOVED is what `handsCost` contains. Ideation is a
     * share now, so on Pro a video with no filming in it still costs half the
     * find-ideas leg and the division is finite — the honest answer, and the
     * beat prints a number rather than "check your minutes". What the guard
     * exists for is a video that costs them NOTHING, so that is the set it is
     * asserted on, and the old set is asserted as the finite one it now is.
     */
    const noCost: EarningsFlowInput = {
      ...even,
      minutesPerLeg: { ideate: 0, film: 0, edit: 5, post: 5 },
    };
    const day = computePlanVideoDay(noCost, "pro");
    expect(day.filmMissing).toBe(true);
    expect(day.videosPerDay).toBe(0);
    expect(Number.isFinite(day.uncappedVideosPerDay)).toBe(true);

    const noFilm: EarningsFlowInput = {
      ...even,
      minutesPerLeg: { ideate: 5, film: 0, edit: 5, post: 5 },
    };
    const stillFinite = computePlanVideoDay(noFilm, "pro");
    expect(stillFinite.filmMissing).toBe(false);
    expect(Number.isFinite(stillFinite.uncappedVideosPerDay)).toBe(true);
    expect(stillFinite.videosPerDay).toBeGreaterThan(0);
    // LITE still films AND edits AND ideates, so zero filming is not fatal there.
    expect(computePlanVideoDay(noFilm, "lite").filmMissing).toBe(false);
  });

  it("prices the month at THEIR base pay, on both sides", () => {
    const day = computePlanVideoDay(even, "pro");
    expect(day.monthlyEarningsToday).toBe(
      computeEarningsFlow(even).monthlyBasePay,
    );
    expect(day.monthlyEarningsOnPlan).toBe(
      day.videosPerDay * DAYS_PER_MONTH * even.basePayPerVideo,
    );
    expect(day.monthlyEarningsOnPlan).toBeGreaterThan(day.monthlyEarningsToday);
  });

  it("counts the hours back at TODAY's volume, not at the new one", () => {
    // ⛔ Not the hours freed by the extra videos — those hours are spent making
    // them. This is "the same month, minus the work Ripple took".
    const day = computePlanVideoDay(even, "pro");
    expect(day.hoursSavedPerMonth).toBe(
      (even.videosPerDay * day.minutesSavedPerVideo * DAYS_PER_MONTH) / 60,
    );
  });
});

describe("deal-scaled income — pay × videos per deal × future deals", () => {
  /**
   * Owner, 2026-09-19: the potential money figure is
   * `amount made per vid × vids per deal × potential future deals`.
   * Pro is 3 deals (5 until 2026-10-21); Max is the 10-deal illustration. They must never print
   * the same income or the same videos pumped out.
   */
  const pay = 25;
  const videosPerDay = 6;
  const deals = 3;

  it("is pay × (videos a day / deals) × the plan's future deals × 30", () => {
    expect(videosPerDealPerDay(videosPerDay, deals)).toBe(2);
    expect(potentialDealsForPlan("pro", deals)).toBe(PLAN_LIMITS.pro.campaigns);
    expect(potentialDealsForPlan("max", deals)).toBe(MODELLED_BRANDS.max);
    // ⬅️ 10 at PRO's old 5 deals; 2 × 3 deals since 2026-10-21.
    expect(dealScaledVideosPerDay(videosPerDay, deals, "pro")).toBe(
      2 * PLAN_LIMITS.pro.campaigns,
    );
    expect(dealScaledVideosPerDay(videosPerDay, deals, "max")).toBe(20);
    expect(dealScaledMonthlyIncome(pay, videosPerDay, deals, "pro")).toBe(
      pay * 2 * PLAN_LIMITS.pro.campaigns * DAYS_PER_MONTH,
    );
    expect(dealScaledMonthlyIncome(pay, videosPerDay, deals, "max")).toBe(
      pay * 2 * MODELLED_BRANDS.max * DAYS_PER_MONTH,
    );
  });

  it("never lets Pro match or beat Max on income or videos", () => {
    for (const day of [1, 4, 6, 10, 20]) {
      for (const current of [1, 3, 5, 10]) {
        const proVideos = dealScaledVideosPerDay(day, current, "pro");
        const maxVideos = dealScaledVideosPerDay(day, current, "max");
        const proPay = dealScaledMonthlyIncome(pay, day, current, "pro");
        const maxPay = dealScaledMonthlyIncome(pay, day, current, "max");
        expect(maxVideos, `${day}/day × ${current} deals`).toBeGreaterThan(
          proVideos,
        );
        expect(maxPay, `${day}/day × ${current} deals`).toBeGreaterThan(proPay);
      }
    }
  });

  it("caps each plan at its own posts-per-day limit", () => {
    expect(dealScaledVideosPerDay(50, 1, "pro")).toBe(PLAN_LIMITS.pro.postsPerDay);
    expect(dealScaledVideosPerDay(50, 1, "max")).toBe(PLAN_LIMITS.max.postsPerDay);
  });
});
