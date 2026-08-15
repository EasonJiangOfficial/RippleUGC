import { describe, expect, it } from "vitest";
import {
  computePlanEarnings,
  formatUSD,
  FLOW_DEFAULTS,
  PRICING,
  UGC_VIDEO_RATE,
  YEARLY_MONTHLY_PRICE,
  vidsForPrice,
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
    expect(FLOW_DEFAULTS.basePayPerVideo).toBe(25);
    expect(UGC_VIDEO_RATE).toBe(FLOW_DEFAULTS.basePayPerVideo);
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

  it("computes Pro: 9 videos/day, 35 min automated → $5,250/mo", () => {
    const e = computePlanEarnings("pro");
    expect(e.brands).toBe(3);
    expect(e.videosPerDay).toBe(9);
    expect(e.minutesSavedPerVideo).toBe(35); // edit 15 + post 10 + ideate 10
    expect(e.hoursSavedPerMonth).toBe(157.5); // 9 × 35 × 30 / 60
    expect(e.extraVideosPerMonth).toBe(210); // floor(9450 / 45)
    expect(e.monthlyEarnings).toBe(5250);
    expect(e.monthlyEarnings).not.toBe(1500); // the stale headline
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

  it("puts Max above Pro, but only just — and that is the honest gap", () => {
    // MAX's differentiator is a 100/day posting cap. Filming time binds long
    // before 60/day does, so the cap buys almost nothing at any credible
    // working day. Reported as a finding rather than papered over.
    const pro = computePlanEarnings("pro").monthlyEarnings;
    const max = computePlanEarnings("max").monthlyEarnings;
    expect(max).toBeGreaterThan(pro);
    expect(max / pro).toBeLessThan(1.3);
    expect(computePlanEarnings("pro").boundBy).not.toBe("plan-posting-cap");
    expect(computePlanEarnings("max").boundBy).not.toBe("plan-posting-cap");
  });

  it("formats USD with thousands separators and no cents", () => {
    expect(formatUSD(7000)).toBe("$7,000");
    expect(formatUSD(1000)).toBe("$1,000");
  });
});

/**
 * Locks the CURRENT prices + the UGC-video framing used on every pricing
 * surface ("Max = 14 UGC videos/mo at $25 each").
 *
 * Updated 2026-07-31 for the V2 restructure (Lite $49 / Pro $129 / Max $349,
 * annual = 2 months free). The previous expectations pinned the 2026-07-02
 * raise ($69/$99) and are what caught this change — which is the point. The
 * DERIVATION of the yearly figures is asserted separately, in
 * lib/__tests__/pricing-v2-tiers.test.ts; these are the literal values, kept so
 * a price move can never land silently on the marketing surfaces.
 */
describe("UGC-video price framing", () => {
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
    expect(PRICING.lite.monthly).toBe(49);
    expect(PRICING.pro.monthly).toBe(149);
    expect(PRICING.max.monthly).toBe(349);
  });

  it("rounds monthly prices to whole UGC videos at $25", () => {
    expect(UGC_VIDEO_RATE).toBe(25);
    expect(vidsForPrice(PRICING.lite.monthly)).toBe(2); // $49  ≈ 2 vids
    expect(vidsForPrice(PRICING.pro.monthly)).toBe(6); // $149 ≈ 6 vids
    expect(vidsForPrice(PRICING.max.monthly)).toBe(14); // $349 ≈ 14 vids
    expect(vidsForPrice(1)).toBe(1); // never advertises zero videos
  });
});
