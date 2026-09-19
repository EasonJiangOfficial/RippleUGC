import { describe, expect, it } from "vitest";
import { MONTHLY_LIST_PRICE } from "@/lib/pricing-display";
import {
  BUFFER_ESSENTIALS_PER_CHANNEL_USD,
  competitorCompare,
  REPURPOSE_STARTER_USD,
} from "@/lib/landing/competitor-compare";

describe("competitorCompare", () => {
  it("prices Buffer as $6 per channel times the four warmup platforms", () => {
    expect(BUFFER_ESSENTIALS_PER_CHANNEL_USD).toBe(6);
    expect(competitorCompare.platforms).toBe(4);
    expect(competitorCompare.bufferMonthUsd).toBe(24);
  });

  it("uses Repurpose Starter and Ripple Pro list prices", () => {
    expect(REPURPOSE_STARTER_USD).toBe(35);
    expect(competitorCompare.repurposeMonthUsd).toBe(35);
    expect(competitorCompare.rippleMonthUsd).toBe(MONTHLY_LIST_PRICE.pro);
    expect(competitorCompare.rippleMonthUsd).toBe(149);
  });

  it("lets Ripple cost more than both schedulers", () => {
    expect(competitorCompare.rippleMonthUsd).toBeGreaterThan(
      competitorCompare.repurposeMonthUsd,
    );
    expect(competitorCompare.rippleMonthUsd).toBeGreaterThan(
      competitorCompare.bufferMonthUsd,
    );
  });
});
