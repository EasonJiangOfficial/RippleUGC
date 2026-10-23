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
  computeEarningsFlow,
  computePersonalizedPlanProjection,
  exceedsPhysicalDay,
  pickBestPlanNetOfPrice,
  type EarningsFlowInput,
  type VideoLeg,
} from "@/lib/landing/earnings-flow";
import { PLAN_LIMITS } from "@/lib/plan-features";
import { MONTHLY_LIST_PRICE, SOLD_TIERS } from "@/lib/pricing-display";

/** A full answer set from a partial override — legs merge leg by leg, so a
 *  fixture can say `{ film: 0 }` without restating the other three. */
const answers = (
  over: Partial<Omit<EarningsFlowInput, "minutesPerLeg">> & {
    minutesPerLeg?: Partial<Record<VideoLeg, number>>;
  } = {},
): EarningsFlowInput => ({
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
    expect(lite.extraVideosPerMonth).toBe(33);
    expect(lite.extraMonthlyEarnings).toBe(825);
    expect(lite.totalMonthlyEarnings).toBe(4_575);
    // Nothing is FULL here — LITE's number is smaller purely because it
    // automates fewer legs, and the card has to say that instead of "full".
    expect(lite.boundBy).toBe("missing-leg");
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
  const basePay = computeEarningsFlow(fifty).monthlyBasePay;

  it("LITE goes FLAT, never DOWN: the 10 it cannot post stay manual and still earn", () => {
    const lite = computePersonalizedPlanProjection(fifty, "lite");
    expect(basePay).toBe(37_500);
    expect(lite.videosAutomatedPerDay).toBe(40); // PLAN_LIMITS.lite.postsPerDay
    expect(lite.videosManualPerDay).toBe(10);
    expect(lite.monthlyBasePay).toBe(37_500); // ⛔ NOT capped to 40 a day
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
  // ⬅️ 33 / 34 at PRO's old 60-a-day cap; 5 / 6 at the restored 10 a day.
  it("PRO and MAX are EQUAL at 5 a day and PRO first binds at 6", () => {
    // Three drafts of the plan printed a different wrong threshold here. The
    // rule is now: compute the leader at the visitor's own volume. This test
    // is what makes a hard-coded number in copy indefensible.
    const at = (n: number, plan: "pro" | "max") =>
      computePersonalizedPlanProjection(answers({ videosPerDay: n }), plan)
        .extraVideosPerMonth;
    expect(at(5, "pro")).toBe(at(5, "max"));
    expect(at(6, "pro")).toBeLessThan(at(6, "max"));
  });
});

describe("the leader is decided NET of the subscription price", () => {
  // ⬅️ Was "a $13 gain against a $200 price rise" at 34 a day and $149/$349.
  // Restored prices are $69 / $99, and PRO first binds at 6 a day.
  it("does not recommend MAX for a $20 gain against a $30 price rise", () => {
    // PRO and MAX automate identically; MAX buys posting capacity alone. At a
    // volume where MAX earns only marginally more, the cheaper plan is the
    // better buy and the page has to say so.
    const low = answers({ videosPerDay: 6, basePayPerVideo: 1 });
    const pro = computePersonalizedPlanProjection(low, "pro").totalMonthlyEarnings;
    const max = computePersonalizedPlanProjection(low, "max").totalMonthlyEarnings;
    expect(max).toBeGreaterThan(pro); // MAX wins GROSS…
    expect(max - pro).toBeLessThan(
      MONTHLY_LIST_PRICE.max - MONTHLY_LIST_PRICE.pro,
    ); // …by less than it costs.
    expect(
      pickBestPlanNetOfPrice(low, SOLD_TIERS, MONTHLY_LIST_PRICE).plan,
    ).toBe("pro");
  });

  it("recommends MAX when MAX genuinely clears its own price", () => {
    // ⬅️ Was 50 a day; at 50 both sold tiers are now posting-capped and tie,
    // so the case moved to 20 a day, where PRO is capped and MAX is not.
    const heavy = answers({ videosPerDay: 20 });
    expect(
      pickBestPlanNetOfPrice(heavy, SOLD_TIERS, MONTHLY_LIST_PRICE).plan,
    ).toBe("max");
  });

  it("resolves a tie to the CHEAPER plan and names who tied", () => {
    const tied = pickBestPlanNetOfPrice(
      FLOW_DEFAULTS,
      ["pro", "max"] as const,
      MONTHLY_LIST_PRICE,
    );
    // Identical gross at the defaults, so net is decided entirely by price.
    expect(tied.plan).toBe("pro");
    expect(tied.tiedWith).toEqual([]);
  });
});

describe("THE INVARIANT — it can be flat, it can never go down, it is never NaN", () => {
  /** The corners of INPUT_LIMITS, plus the answers that broke earlier drafts. */
  const L = INPUT_LIMITS;
  const legValues = [L.minutesPerLeg.min, 10, L.minutesPerLeg.max];
  const corners: EarningsFlowInput[] = [];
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

describe("the physical day", () => {
  it("flags 50 a day at 45 minutes — a 37.5 hour day — without rewriting it", () => {
    expect(exceedsPhysicalDay(answers({ videosPerDay: 50 }))).toBe(true);
    // The MONEY is still computed; only the hours CLAIM is withheld by the UI.
    expect(
      computePersonalizedPlanProjection(answers({ videosPerDay: 50 }), "pro")
        .monthlyBasePay,
    ).toBe(37_500);
  });

  it("is false for an ordinary answer", () => {
    expect(exceedsPhysicalDay(FLOW_DEFAULTS)).toBe(false);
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
