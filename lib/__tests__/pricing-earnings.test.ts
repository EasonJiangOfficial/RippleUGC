import { describe, expect, it } from "vitest";
import {
  computePlanEarnings,
  formatUSD,
  EARNINGS_ASSUMPTIONS,
} from "@/lib/pricing-display";

/**
 * Locks the public "earning potential" figures shown on the pricing cards +
 * landing page. Model: campaigns × 3 videos/day (capped at the daily post
 * limit) → 15 min saved/video → reinvested at 10 min/film → $25/video.
 */
describe("computePlanEarnings", () => {
  it("uses the product-confirmed assumptions", () => {
    expect(EARNINGS_ASSUMPTIONS.videosPerBrandPerDay).toBe(3);
    expect(EARNINGS_ASSUMPTIONS.filmMinutesPerVideo).toBe(10);
    expect(EARNINGS_ASSUMPTIONS.minutesSavedPerVideo).toBe(15);
    expect(EARNINGS_ASSUMPTIONS.payPerVideo).toBe(25);
    expect(EARNINGS_ASSUMPTIONS.daysPerMonth).toBe(30);
  });

  it("computes Free: 1 brand → 3 videos/day → $3,375/mo", () => {
    const e = computePlanEarnings("free");
    expect(e.brands).toBe(1);
    expect(e.videosPerDay).toBe(3);
    expect(e.hoursSavedPerMonth).toBe(23); // round(1350/60)
    expect(e.extraVideosPerMonth).toBe(135);
    expect(e.monthlyEarnings).toBe(3375);
  });

  it("computes Pro: 3 brands → 9 videos/day → $10,125/mo", () => {
    const e = computePlanEarnings("pro");
    expect(e.brands).toBe(3);
    expect(e.videosPerDay).toBe(9); // min(9, 10)
    expect(e.hoursSavedPerMonth).toBe(68); // round(4050/60)
    expect(e.extraVideosPerMonth).toBe(405);
    expect(e.monthlyEarnings).toBe(10125);
  });

  it("computes Max: 7 brands → 21 videos/day → $23,625/mo", () => {
    const e = computePlanEarnings("max");
    expect(e.brands).toBe(7);
    expect(e.videosPerDay).toBe(21); // min(21, 25)
    expect(e.hoursSavedPerMonth).toBe(158); // round(9450/60)
    expect(e.extraVideosPerMonth).toBe(945);
    expect(e.monthlyEarnings).toBe(23625);
  });

  it("formats USD with thousands separators and no cents", () => {
    expect(formatUSD(23625)).toBe("$23,625");
    expect(formatUSD(3375)).toBe("$3,375");
  });
});
