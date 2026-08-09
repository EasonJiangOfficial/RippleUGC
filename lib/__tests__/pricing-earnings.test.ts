import { describe, expect, it } from "vitest";
import {
  computePlanEarnings,
  formatUSD,
  EARNINGS_ASSUMPTIONS,
  PRICING,
  UGC_VIDEO_RATE,
  vidsForPrice,
} from "@/lib/pricing-display";

/**
 * Locks the public "earning potential" figures shown on the pricing cards +
 * landing page. Model: campaigns × 3 videos/day (capped at the plan's daily
 * post limit) → 15 min saved/video → reinvested at 54 min/film → $20/video.
 *
 * The campaign/post caps come from the CANONICAL PLAN_LIMITS (Free 1/3,
 * Pro 3/10, Max 10/30), so these expectations move in lockstep with the
 * marketed limits — recompute here if either the limits or the assumptions
 * change. Yields roughly $500 (Free) / $1,500 (Pro) / $5,000 (Max) per month.
 */
describe("computePlanEarnings", () => {
  it("uses the product-confirmed assumptions", () => {
    expect(EARNINGS_ASSUMPTIONS.videosPerBrandPerDay).toBe(3);
    expect(EARNINGS_ASSUMPTIONS.filmMinutesPerVideo).toBe(54);
    expect(EARNINGS_ASSUMPTIONS.minutesSavedPerVideo).toBe(15);
    expect(EARNINGS_ASSUMPTIONS.payPerVideo).toBe(20);
    expect(EARNINGS_ASSUMPTIONS.daysPerMonth).toBe(30);
  });

  it("computes Free: 1 brand → 3 videos/day → $500/mo", () => {
    const e = computePlanEarnings("free");
    expect(e.brands).toBe(1);
    expect(e.videosPerDay).toBe(3); // min(3, 3)
    expect(e.hoursSavedPerMonth).toBe(23); // round(1350/60)
    expect(e.extraVideosPerMonth).toBe(25); // round(1350/54)
    expect(e.monthlyEarnings).toBe(500); // 25 × $20
  });

  it("computes Pro: 3 brands → 9 videos/day → $1,500/mo", () => {
    const e = computePlanEarnings("pro");
    expect(e.brands).toBe(3);
    expect(e.videosPerDay).toBe(9); // min(9, 10)
    expect(e.hoursSavedPerMonth).toBe(68); // round(4050/60)
    expect(e.extraVideosPerMonth).toBe(75); // round(4050/54)
    expect(e.monthlyEarnings).toBe(1500); // 75 × $20
  });

  it("computes Max: 10 brands → 30 videos/day → $5,000/mo", () => {
    const e = computePlanEarnings("max");
    expect(e.brands).toBe(10);
    expect(e.videosPerDay).toBe(30); // min(10×3=30, 30)
    expect(e.hoursSavedPerMonth).toBe(225); // round(13500/60)
    expect(e.extraVideosPerMonth).toBe(250); // round(13500/54)
    expect(e.monthlyEarnings).toBe(5000); // 250 × $20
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
  it("locks the current prices", () => {
    expect(PRICING.lite).toEqual({ monthly: 49, yearlyMonthly: 40.83, yearlyTotal: 490 });
    expect(PRICING.pro).toEqual({ monthly: 149, yearlyMonthly: 124.17, yearlyTotal: 1490 });
    expect(PRICING.max).toEqual({ monthly: 349, yearlyMonthly: 290.83, yearlyTotal: 3490 });
  });

  it("rounds monthly prices to whole UGC videos at $25", () => {
    expect(UGC_VIDEO_RATE).toBe(25);
    expect(vidsForPrice(PRICING.lite.monthly)).toBe(2); // $49  ≈ 2 vids
    expect(vidsForPrice(PRICING.lite.yearlyMonthly)).toBe(2); // $40.83 ≈ 2 vids
    expect(vidsForPrice(PRICING.pro.monthly)).toBe(6); // $149 ≈ 6 vids
    expect(vidsForPrice(PRICING.pro.yearlyMonthly)).toBe(5); // $124.17 ≈ 5 vids
    expect(vidsForPrice(PRICING.max.monthly)).toBe(14); // $349 ≈ 14 vids
    expect(vidsForPrice(PRICING.max.yearlyMonthly)).toBe(12); // $290.83 ≈ 12 vids
    expect(vidsForPrice(1)).toBe(1); // never advertises zero videos
  });
});
