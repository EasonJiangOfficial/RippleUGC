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
 * Locks the 2026-07 price raise + the UGC-video framing used on every
 * pricing surface ("Max = 4 UGC videos/mo at $25 each"). Early-bird
 * anchors are gone — prices are what they are.
 */
describe("UGC-video price framing", () => {
  it("locks the raised prices", () => {
    expect(PRICING.pro).toEqual({ monthly: 69, yearlyMonthly: 49, yearlyTotal: 588 });
    expect(PRICING.max).toEqual({ monthly: 99, yearlyMonthly: 79, yearlyTotal: 948 });
  });

  it("rounds monthly prices to whole UGC videos at $25", () => {
    expect(UGC_VIDEO_RATE).toBe(25);
    expect(vidsForPrice(PRICING.pro.monthly)).toBe(3); // $69 ≈ 3 vids
    expect(vidsForPrice(PRICING.pro.yearlyMonthly)).toBe(2); // $49 ≈ 2 vids
    expect(vidsForPrice(PRICING.max.monthly)).toBe(4); // $99 ≈ 4 vids
    expect(vidsForPrice(PRICING.max.yearlyMonthly)).toBe(3); // $79 ≈ 3 vids
    expect(vidsForPrice(1)).toBe(1); // never advertises zero videos
  });
});
