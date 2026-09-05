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
  INPUT_LIMITS,
  MODELLED_BRANDS,
  PLAN_AUTOMATED_LEGS,
  VIDEO_LEGS,
  WORKDAY_MINUTES,
  computeEarningsFlow,
  computePlanCeiling,
  computePlanVideoDay,
  formatHours,
  formatMoney,
  minutesPerVideoOnPlan,
  type EarningsFlowInput,
} from "@/lib/landing/earnings-flow";
import { SOLD_TIERS } from "@/lib/pricing-display";
import { PLAN_LIMITS } from "@/lib/plan-features";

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

  it("names auto-warm-up on the page while counting ZERO minutes for it", () => {
    const labels = AUTOMATED_CAPABILITIES.map((c) => c.label);
    expect(labels).toEqual([
      "Auto-editing",
      "Auto-posting",
      "Auto-warm-up",
      "Ideation",
    ]);
    // It is the one capability with no leg, i.e. no saved minutes: the visitor
    // was never asked how long they spend warming accounts up.
    const warmup = AUTOMATED_CAPABILITIES.find(
      (c) => c.label === "Auto-warm-up",
    );
    expect(warmup?.leg).toBeNull();
    // ...and every OTHER capability maps to a leg that is actually automated.
    for (const cap of AUTOMATED_CAPABILITIES) {
      if (cap.leg) expect(AUTOMATED_LEGS).toContain(cap.leg);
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

  it("publishes $500 / $5,250 / $5,825 — recomputed, not the old figures", () => {
    // The OLD published headlines were $500 / $1,500 / $5,000, from a model
    // with 15 min saved a video, 54 min to make one and $20 a video. All three
    // constants changed; two of these three numbers therefore had to move.
    expect(computePlanCeiling("lite").monthlyEarnings).toBe(500);
    expect(computePlanCeiling("pro").monthlyEarnings).toBe(5_250);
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

  it("re-prices one video with THIS plan's automated legs removed", () => {
    for (const tier of SOLD_TIERS) {
      const day = computePlanVideoDay(even, tier);
      const saved = PLAN_AUTOMATED_LEGS[tier].reduce(
        (n, leg) => n + even.minutesPerLeg[leg],
        0,
      );
      expect(day.minutesSavedPerVideo).toBe(saved);
      expect(day.minutesPerVideoOnPlan).toBe(day.minutesPerVideoToday - saved);
      // …and the standalone helper agrees, so the copy and the model cannot
      // quote two different costs for the same video.
      expect(minutesPerVideoOnPlan(even, tier)).toBe(day.minutesPerVideoOnPlan);
    }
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
    expect(pro.uncappedVideosPerDay).toBe(
      Math.floor(pro.minutesPerDayToday / pro.minutesPerVideoOnPlan),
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
    expect(odd.uncappedVideosPerDay).toBe(
      Math.floor((lopsided.videosPerDay * 42) / 2),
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
    // PRO stops at 60 and MAX at 100 on the same answers, which is the ONE
    // thing MAX buys (see `PLAN_AUTOMATED_LEGS`: the legs are identical).
    expect(computePlanVideoDay(heavy, "pro").videosPerDay).toBe(
      PLAN_LIMITS.pro.postsPerDay,
    );
    expect(computePlanVideoDay(heavy, "max").videosPerDay).toBe(
      PLAN_LIMITS.max.postsPerDay,
    );
  });

  it("refuses to divide by a zero film leg instead of printing Infinity", () => {
    // ⛔ NOT SILENTLY DEFAULTED. The question requires a minute; an answer that
    // still arrives at zero is a hand-edited payload, and the beat asks them to
    // check their minutes rather than promising an infinite day.
    const noFilm: EarningsFlowInput = {
      ...even,
      minutesPerLeg: { ideate: 5, film: 0, edit: 5, post: 5 },
    };
    const day = computePlanVideoDay(noFilm, "pro");
    expect(day.filmMissing).toBe(true);
    expect(day.videosPerDay).toBe(0);
    expect(Number.isFinite(day.uncappedVideosPerDay)).toBe(true);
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
