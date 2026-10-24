/**
 * THE PERSONALISED PER-PLAN PROJECTION.
 *
 * Two of these tests exist because a REVIEWER reproduced the defect, not
 * because they were nice to have:
 *
 *   • `total >= basePay`, always. The first draft of this model capped BASE
 *     PAY by the plan's posting limit, which at 50 videos a day projected
 *     LITE at $30,000 against a stated current income of $37,500 — a
 *     projection that goes DOWN when you buy the product. The cap moved onto
 *     the uplift; this is the assertion that keeps it there.
 *   • `NaN`. Every leg's `INPUT_LIMITS.minutesPerLeg.min` is `0`, so all four
 *     at zero is a LEGAL answer and `floor(0 / 0)` is `NaN`. Without the
 *     short-circuit every plan card renders `$NaN` and the invariant above is
 *     silently false rather than red.
 */
import { describe, it, expect } from "vitest";

import {
  FLOW_DEFAULTS,
  INPUT_LIMITS,
  computeEarnings,
  computePersonalizedPlanProjection,
  type EarningsInput,
  type VideoLeg,
} from "@/lib/landing/earnings-flow";
import { PLAN_LIMITS } from "@/lib/plan-features";
import { SOLD_TIERS } from "@/lib/pricing-display";

/** A full answer set from a partial override — legs merge leg by leg, so a
 *  fixture can say `{ film: 0 }` without restating the other three. */
const answers = (
  over: Partial<Omit<EarningsInput, "minutesPerLeg">> & {
    minutesPerLeg?: Partial<Record<VideoLeg, number>>;
  } = {},
): EarningsInput => ({
  ...FLOW_DEFAULTS,
  ...over,
  minutesPerLeg: { ...FLOW_DEFAULTS.minutesPerLeg, ...(over.minutesPerLeg ?? {}) },
});

describe("at the owner's defaults — 5 a day, $25, 10/10/15/10", () => {
  it("LITE automates POSTING ONLY, so it saves 10 of the 45 minutes", () => {
    const lite = computePersonalizedPlanProjection(FLOW_DEFAULTS, "lite");
    expect(lite.minutesPerVideoToday).toBe(45);
    expect(lite.minutesSavedPerVideo).toBe(10);
    expect(lite.monthlyBasePay).toBe(3_750);
    expect(lite.hoursSavedPerMonth).toBe(25);
    // 2026-10-23 ruling: Lite posts 5 a day, so the visitor's own 5 fill it.
    // The saved hours have nowhere to go: flat, never down.
    expect(lite.postingHeadroom).toBe(0);
    expect(lite.extraVideosPerMonth).toBe(0);
    expect(lite.extraMonthlyEarnings).toBe(0);
    expect(lite.totalMonthlyEarnings).toBe(3_750);
    expect(lite.boundBy).toBe("posting-headroom");
  });

  it("PRO and MAX automate the identical legs and tie at this volume", () => {
    const pro = computePersonalizedPlanProjection(FLOW_DEFAULTS, "pro");
    const max = computePersonalizedPlanProjection(FLOW_DEFAULTS, "max");
    expect(pro.minutesSavedPerVideo).toBe(35);
    expect(pro.extraVideosPerMonth).toBe(116);
    expect(pro.totalMonthlyEarnings).toBe(6_650);
    // The page must SAY they tie rather than manufacture a gap between them.
    expect(max.totalMonthlyEarnings).toBe(pro.totalMonthlyEarnings);
    expect(pro.boundBy).toBe("none");
    expect(max.boundBy).toBe("none");
  });

  it("does not reuse the modelled brand count that drives the generic ceiling", () => {
    // `computePlanCeiling` puts MAX on 10 videos a day via MODELLED_BRANDS.
    // The visitor said 5, and 5 is what the projection must use.
    expect(computePersonalizedPlanProjection(FLOW_DEFAULTS, "max").videosAutomatedPerDay).toBe(5);
  });
});

describe("50 a day — the volume that clips, and the defect that made this rule", () => {
  const fifty = answers({ videosPerDay: 50 });
  const basePay = computeEarnings(fifty).monthlyBasePay;

  it("LITE goes FLAT, never DOWN: the 10 it cannot post stay manual and still earn", () => {
    const lite = computePersonalizedPlanProjection(fifty, "lite");
    expect(basePay).toBe(37_500);
    // 2026-10-23 ruling: Lite posts 5 a day, so 45 stay manual.
    expect(lite.videosAutomatedPerDay).toBe(PLAN_LIMITS.lite.postsPerDay);
    expect(lite.videosManualPerDay).toBe(50 - PLAN_LIMITS.lite.postsPerDay);
    expect(lite.monthlyBasePay).toBe(37_500); // ⛔ NOT capped to the posting cap
    expect(lite.postingHeadroom).toBe(0);
    expect(lite.extraMonthlyEarnings).toBe(0);
    expect(lite.totalMonthlyEarnings).toBe(37_500);
    // The posting cap wins the explanation over the headroom, by stated
    // precedence: it is the one the visitor can act on.
    expect(lite.boundBy).toBe("posting-cap");
  });

  // ⬅️ RE-DERIVED 2026-10-21. With the pre-V2 caps back (PRO 10, MAX 40 a
  // day — owner: "Old plans exactly"), 50 a day is past BOTH sold caps, so PRO
  // and MAX go flat exactly like LITE: never DOWN, the overflow stays manual
  // and still earns. Was "PRO's headroom binds and MAX's does not" at 60 / 100.
  it("PRO and MAX both hit the posting cap, and go FLAT, never DOWN", () => {
    const pro = computePersonalizedPlanProjection(fifty, "pro");
    const max = computePersonalizedPlanProjection(fifty, "max");
    expect(pro.videosAutomatedPerDay).toBe(PLAN_LIMITS.pro.postsPerDay);
    expect(pro.videosManualPerDay).toBe(50 - PLAN_LIMITS.pro.postsPerDay);
    expect(pro.postingHeadroom).toBe(0);
    expect(pro.extraVideosPerMonth).toBe(0);
    expect(pro.totalMonthlyEarnings).toBe(basePay);
    expect(pro.boundBy).toBe("posting-cap");

    expect(max.videosAutomatedPerDay).toBe(PLAN_LIMITS.max.postsPerDay);
    expect(max.videosManualPerDay).toBe(50 - PLAN_LIMITS.max.postsPerDay);
    expect(max.postingHeadroom).toBe(0);
    expect(max.totalMonthlyEarnings).toBe(basePay);
    expect(max.boundBy).toBe("posting-cap");
  });
});

describe("no threshold may be hard-coded in copy — the crossover moves", () => {
  // ⬅️ 33 / 34 at PRO's old 60-a-day cap; 5 / 6 at 10 a day; 11 / 12 at the
  // 2026-10-23 ruling's 20 a day.
  it("PRO and MAX are EQUAL at 11 a day and PRO first binds at 12", () => {
    // Three drafts of the plan printed a different wrong threshold here. The
    // rule is now: compute the leader at the visitor's own volume. This test
    // is what makes a hard-coded number in copy indefensible.
    const at = (n: number, plan: "pro" | "max") =>
      computePersonalizedPlanProjection(answers({ videosPerDay: n }), plan)
        .extraVideosPerMonth;
    expect(at(11, "pro")).toBe(at(11, "max"));
    expect(at(12, "pro")).toBeLessThan(at(12, "max"));
  });
});

// SPEC CHANGE 2026-10-23: pickBestPlanNetOfPrice and exceedsPhysicalDay were typeform-only and are deleted.
describe("THE INVARIANT — it can be flat, it can never go down, it is never NaN", () => {
  /** The corners of INPUT_LIMITS, plus the answers that broke earlier drafts. */
  const L = INPUT_LIMITS;
  const legValues = [L.minutesPerLeg.min, 10, L.minutesPerLeg.max];
  const corners: EarningsInput[] = [];
  for (const videosPerDay of [L.videosPerDay.min, 5, 33, 34, 40, L.videosPerDay.max]) {
    for (const basePayPerVideo of [L.basePayPerVideo.min, 25, L.basePayPerVideo.max]) {
      for (const m of legValues) {
        corners.push(
          answers({
            videosPerDay,
            basePayPerVideo,
            minutesPerLeg: { ideate: m, film: m, edit: m, post: m },
          }),
        );
      }
      // …and the mixed answers a real person gives, including a zero leg.
      corners.push(
        answers({
          videosPerDay,
          basePayPerVideo,
          minutesPerLeg: { ideate: 0, film: 20, edit: 0, post: 5 },
        }),
      );
    }
  }

  it.each(SOLD_TIERS)("%s: total >= basePay and always finite", (plan) => {
    for (const input of corners) {
      const p = computePersonalizedPlanProjection(input, plan);
      expect(Number.isFinite(p.totalMonthlyEarnings), JSON.stringify(input)).toBe(true);
      expect(Number.isFinite(p.extraMonthlyEarnings), JSON.stringify(input)).toBe(true);
      expect(
        p.totalMonthlyEarnings,
        `${plan} projected below current income for ${JSON.stringify(input)}`,
      ).toBeGreaterThanOrEqual(p.monthlyBasePay);
    }
  });

  it("ALL FOUR LEGS AT ZERO is a legal answer and yields no NaN", () => {
    const allZero = answers({
      minutesPerLeg: { ideate: 0, film: 0, edit: 0, post: 0 },
    });
    for (const plan of SOLD_TIERS) {
      const p = computePersonalizedPlanProjection(allZero, plan);
      expect(p.minutesPerVideoToday).toBe(0);
      expect(p.extraVideosPerMonth).toBe(0);
      expect(p.totalMonthlyEarnings).toBe(p.monthlyBasePay);
      expect(Number.isNaN(p.totalMonthlyEarnings)).toBe(false);
    }
  });

  it("`film: 0` with the automated legs non-zero keeps working", () => {
    // Not the same case as all-zero, and a perfectly sensible answer from
    // somebody filming on a phone in one take.
    const p = computePersonalizedPlanProjection(
      answers({ minutesPerLeg: { film: 0 } }),
      "pro",
    );
    expect(p.minutesPerVideoToday).toBe(35);
    expect(p.extraVideosPerMonth).toBeGreaterThan(0);
  });
});

describe("the missing-leg reason is generated from MINUTES, never from a plan name", () => {
  it("is suppressed when edit and ideate are answered 0 — every plan then saves the same", () => {
    const noEditNoIdeate = answers({
      minutesPerLeg: { ideate: 0, film: 20, edit: 0, post: 10 },
    });
    const lite = computePersonalizedPlanProjection(noEditNoIdeate, "lite");
    const pro = computePersonalizedPlanProjection(noEditNoIdeate, "pro");
    expect(lite.minutesSavedPerVideo).toBe(pro.minutesSavedPerVideo);
    expect(lite.boundBy).not.toBe("missing-leg");
  });
});

describe("the posting caps come from the product, not from this file", () => {
  it("reads PLAN_LIMITS.postsPerDay — 40 / 60 / 100", () => {
    for (const plan of SOLD_TIERS) {
      expect(
        computePersonalizedPlanProjection(answers({ videosPerDay: 50 }), plan)
          .postsPerDay,
      ).toBe(PLAN_LIMITS[plan].postsPerDay);
    }
  });
});
