import { describe, expect, it } from "vitest";
import {
  computePlanEarnings,
  formatPrice,
  formatUSD,
  FLOW_DEFAULTS,
  PRICING,
  YEARLY_MONTHLY_PRICE,
} from "@/lib/pricing-display";
import { computePlanCeiling } from "@/lib/landing/earnings-flow";

/**
 * The public "Make up to $X/mo" figures on the pricing cards.
 *
 * ⚠️ REWRITTEN 2026-08-10. The old model — 3 videos/brand/day, 15 min saved a
 * video, 54 min to make one, $20 a video — was replaced wholesale by the
 * owner's own figures ($25 base pay; 15/10/10/10 minutes to edit, film, post,
 * ideate), which now live in lib/landing/earnings-flow.ts and also drive the
 * landing flow. This file's job is unchanged: a headline may not move without
 * a test moving with it.
 *
 * The published figures went from $1,500 (Pro) / $5,000 (Max) to $5,250 /
 * $5,825, and LITE — a landing card again — gets $500. Two of the three
 * constants that produced the old numbers changed by more than 2x, so this is
 * a recomputation, not a tweak.
 */
describe("computePlanEarnings", () => {
  it("is the one model — the same function the landing flow uses", () => {
    // Not "agrees with"; IS. If these two ever diverge, the landing page can
    // contradict itself and nothing else in the suite would notice.
    for (const tier of ["free", "lite", "pro", "max"] as const) {
      expect(computePlanEarnings(tier)).toEqual(computePlanCeiling(tier));
    }
  });

  it("models every plan on the same $25 video the flow defaults to", () => {
    // ⬅️ INVERTED 2026-09-10. The second line was
    // `expect(UGC_VIDEO_RATE).toBe(FLOW_DEFAULTS.basePayPerVideo)` — which is
    // the tell that `UGC_VIDEO_RATE` was a DUPLICATE of this constant and never
    // an independent figure. The duplicate is deleted; `FLOW_DEFAULTS` is the
    // one base-pay number the earnings model and the typeform both read, and
    // this asserts it directly.
    expect(FLOW_DEFAULTS.basePayPerVideo).toBe(25);
  });

  it("computes Lite: 3 videos/day, POSTING ONLY automated → $500/mo", () => {
    const e = computePlanEarnings("lite");
    expect(e.brands).toBe(1);
    expect(e.videosPerDay).toBe(3);
    // 10 min, not 35: Lite has no auto-edit, no auto-warm-up and no ideation.
    expect(e.minutesSavedPerVideo).toBe(10);
    expect(e.hoursSavedPerMonth).toBe(15); // 3 × 10 × 30 / 60
    expect(e.extraVideosPerMonth).toBe(20); // floor(900 / 45)
    expect(e.monthlyEarnings).toBe(500); // 20 × $25
  });

  it("⬅️ 2026-10-21 — computes Pro: 9 videos/day, but the restored 10/day cap leaves room for 1 more → $750/mo", () => {
    // The model is unchanged; its INPUT moved. Owner, 2026-10-21: "Old plans
    // exactly" puts PRO back at 10 posts a day (was 60), so the extra videos
    // the saved time could film are capped by the 1 post a day of headroom
    // left after the base 9: 30 a month, not 210. The headline falls from
    // $5,250 to $750 and is pinned so it cannot move silently again.
    const e = computePlanEarnings("pro");
    expect(e.brands).toBe(3);
    expect(e.videosPerDay).toBe(9);
    expect(e.minutesSavedPerVideo).toBe(35); // edit 15 + post 10 + ideate 10
    expect(e.hoursSavedPerMonth).toBe(157.5); // 9 × 35 × 30 / 60
    expect(e.extraVideosPerMonth).toBe(30); // (10 − 9) × 30
    expect(e.monthlyEarnings).toBe(750);
    expect(e.monthlyEarnings).not.toBe(5250); // the V2 headline
  });

  it("computes Max: 10 videos/day — the 8-hour day, not 30 → $5,825/mo", () => {
    const e = computePlanEarnings("max");
    expect(e.brands).toBe(10);
    // 10 brands x 3 = 30 videos a day would be a 22.5-hour day at 45 min each.
    expect(e.videosPerDay).toBe(10);
    expect(e.boundBy).toBe("working-day");
    expect(e.hoursSavedPerMonth).toBe(175);
    expect(e.extraVideosPerMonth).toBe(233); // floor(10500 / 45)
    expect(e.monthlyEarnings).toBe(5825);
    expect(e.monthlyEarnings).not.toBe(5000); // the stale headline
  });

  it("⬅️ 2026-10-21 — puts Max well above Pro: the restored posting caps are a real gap again", () => {
    // Under V2 (60 vs 100 a day) filming time bound long before either cap,
    // so MAX earned barely more than PRO. With the pre-V2 caps (10 vs 40 a
    // day) PRO's cap binds and MAX's does not, so the gap is large. Pinned as
    // a direction, with Max still bound by the working day.
    const pro = computePlanEarnings("pro").monthlyEarnings;
    const max = computePlanEarnings("max").monthlyEarnings;
    expect(max).toBeGreaterThan(pro);
    expect(max / pro).toBeGreaterThan(5);
    expect(computePlanEarnings("max").boundBy).toBe("working-day");
  });

  it("formats USD with thousands separators and no cents", () => {
    expect(formatUSD(7000)).toBe("$7,000");
    expect(formatUSD(1000)).toBe("$1,000");
  });
});

/**
 * Locks the CURRENT prices — the figures every pricing surface prints as its
 * headline since 2026-09-10 (owner: *"just use the actual price"*).
 *
 * ⬅️ THIS DESCRIBED "the UGC-video framing ... (Max = 14 UGC videos/mo at $25
 * each)". That framing is gone from all three surfaces and the helpers behind
 * it are deleted; see the inverted case at the bottom of this describe.
 *
 * Updated 2026-07-31 for the V2 restructure (Lite $49 / Pro $129 / Max $349,
 * annual = 2 months free). The previous expectations pinned the 2026-07-02
 * raise ($69/$99) and are what caught this change — which is the point. The
 * DERIVATION of the yearly figures is asserted separately, in
 * lib/__tests__/pricing-v2-tiers.test.ts; these are the literal values, kept so
 * a price move can never land silently on the marketing surfaces.
 */
describe("the price framing", () => {
  it("locks the current MONTHLY list prices, and checks yearly against its own declared input", () => {
    // ⚠️ 2026-08-14: yearly prices moved to per-tier hand-entered inputs
    // (YEARLY_MONTHLY_PRICE in lib/pricing-display.ts) instead of one shared
    // discount rule, so the yearly halves here are asserted for
    // self-consistency rather than pinned as literals — the drift guard that
    // replaces the old "one rule" protection lives in `annualise()` and in
    // lib/__tests__/pricing-v2-tiers.test.ts (ascending-discount invariant).
    for (const tier of ["lite", "pro", "max"] as const) {
      expect(PRICING[tier].yearlyMonthly).toBe(YEARLY_MONTHLY_PRICE[tier]);
      expect(PRICING[tier].yearlyTotal).toBe(YEARLY_MONTHLY_PRICE[tier] * 12);
    }
    // ⬅️ 2026-10-21: the pre-V2 prices are back (owner: "Old plans exactly").
    // ⬅️ 2026-10-23: LITE is a sold plan again, at $49 ($44 a month yearly).
    expect(PRICING.lite.monthly).toBe(49);
    expect(PRICING.pro.monthly).toBe(69);
    expect(PRICING.max.monthly).toBe(99);
  });

  it("⬅️ INVERTED 2026-09-10 — the headline figure is the PRICE, and it is exact", () => {
    // This test PINNED the deleted framing:
    //
    //     expect(UGC_VIDEO_RATE).toBe(25);
    //     expect(vidsForPrice(PRICING.lite.monthly)).toBe(2);   // $49  ≈ 2 vids
    //     expect(vidsForPrice(PRICING.pro.monthly)).toBe(6);    // $149 ≈ 6 vids
    //     expect(vidsForPrice(PRICING.max.monthly)).toBe(14);   // $349 ≈ 14 vids
    //
    // ⚠️ READ THE ROUNDING IN ITS OWN OLD COMMENTS. Every one of those lines
    // says "≈". `2 × $25` is $50 and Lite is $49; `14 × $25` is $350 and Max is
    // $349. The cards printed that approximation as a statement of fact — "the
    // price of 14 UGC videos at $25 each" — beside the exact price it
    // contradicted. Owner, 2026-09-04: *"instead of framing it as charging per
    // UGC video, just use the actual price"*.
    //
    // So the assertion inverts: the number a surface prints IS the price, with
    // no derivation between the constant and the glass.
    for (const tier of ["lite", "pro", "max"] as const) {
      expect(formatPrice(PRICING[tier].monthly)).toBe(
        String(PRICING[tier].monthly),
      );
    }
    expect(formatPrice(PRICING.max.monthly)).toBe("99");

    // And the arithmetic that was being asserted as true is measurably false —
    // in all six tier x interval cases, never off by zero.
    const RATE = FLOW_DEFAULTS.basePayPerVideo; // $25
    for (const tier of ["lite", "pro", "max"] as const) {
      for (const price of [PRICING[tier].monthly, PRICING[tier].yearlyMonthly]) {
        expect(Math.max(1, Math.round(price / RATE)) * RATE, `${tier} ${price}`)
          .not.toBe(price);
      }
    }
  });
});
