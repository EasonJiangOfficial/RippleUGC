import { describe, expect, it } from "vitest";
import {
  computePlanEarnings,
  formatUSD,
  EARNINGS_ASSUMPTIONS,
} from "@/lib/pricing-display";

/**
 * Locks the public "earning potential" figures shown on the pricing cards +
 * landing page. Model: campaigns × 3 videos/day (capped at the daily post
 * limit) → 15 min saved/video → reinvested at 54 min/film → $40/video,
 * yielding ~$1,000 (Free) / $3,000 (Pro) / $7,000 (Max) per month.
 */
describe("computePlanEarnings", () => {
  it("uses the product-confirmed assumptions", () => {
    expect(EARNINGS_ASSUMPTIONS.videosPerBrandPerDay).toBe(3);
    expect(EARNINGS_ASSUMPTIONS.filmMinutesPerVideo).toBe(54);
    expect(EARNINGS_ASSUMPTIONS.minutesSavedPerVideo).toBe(15);
    expect(EARNINGS_ASSUMPTIONS.payPerVideo).toBe(40);
    expect(EARNINGS_ASSUMPTIONS.daysPerMonth).toBe(30);
  });

  it("computes Free: 1 brand → 3 videos/day → $1,000/mo", () => {
    const e = computePlanEarnings("free");
    expect(e.brands).toBe(1);
    expect(e.videosPerDay).toBe(3);
    expect(e.hoursSavedPerMonth).toBe(23); // round(1350/60)
    expect(e.extraVideosPerMonth).toBe(25); // round(1350/54)
    expect(e.monthlyEarnings).toBe(1000); // 25 × $40
  });

  it("computes Pro: 3 brands → 9 videos/day → $3,000/mo", () => {
    const e = computePlanEarnings("pro");
    expect(e.brands).toBe(3);
    expect(e.videosPerDay).toBe(9); // min(9, 10)
    expect(e.hoursSavedPerMonth).toBe(68); // round(4050/60)
    expect(e.extraVideosPerMonth).toBe(75); // round(4050/54)
    expect(e.monthlyEarnings).toBe(3000); // 75 × $40
  });

  it("computes Max: 10 brands → 30 videos/day → $10,000/mo", () => {
    const e = computePlanEarnings("max");
    expect(e.brands).toBe(10);
    expect(e.videosPerDay).toBe(30); // min(30, 30)
    expect(e.hoursSavedPerMonth).toBe(225); // round(13500/60)
    expect(e.extraVideosPerMonth).toBe(250); // round(13500/54)
    expect(e.monthlyEarnings).toBe(10000); // 250 × $40
  });

  it("formats USD with thousands separators and no cents", () => {
    expect(formatUSD(7000)).toBe("$7,000");
    expect(formatUSD(1000)).toBe("$1,000");
  });
});
