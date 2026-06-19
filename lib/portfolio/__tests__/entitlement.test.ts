import { describe, it, expect } from "vitest";
import { isFreePortfolioPlan } from "@/lib/portfolio/entitlement";

const REAL_SUB = "sub_123abc";

describe("isFreePortfolioPlan — who gets the portfolio free", () => {
  it("PAYING MAX (real Stripe sub) is entitled", () => {
    expect(
      isFreePortfolioPlan({ plan: "MAX", stripeSubscriptionId: REAL_SUB, adminRole: "USER" }),
    ).toBe(true);
  });

  it("MAX TRIAL (no real sub) is NOT entitled — pays $50 or uses a coupon", () => {
    // Registration grants an immediate MAX trial; without a real sub the
    // trialing user must go through the $50 keep checkout (coupon-eligible).
    expect(
      isFreePortfolioPlan({ plan: "MAX", stripeSubscriptionId: null, adminRole: "USER" }),
    ).toBe(false);
    // A non-"sub_" placeholder (e.g. a stale/cancelled marker) is not paying.
    expect(
      isFreePortfolioPlan({ plan: "MAX", stripeSubscriptionId: "trialing", adminRole: "USER" }),
    ).toBe(false);
  });

  it("ADMIN plan is entitled (internal comp tier)", () => {
    expect(
      isFreePortfolioPlan({ plan: "ADMIN", stripeSubscriptionId: null, adminRole: "USER" }),
    ).toBe(true);
  });

  it("ADMIN role is entitled regardless of plan/sub", () => {
    expect(
      isFreePortfolioPlan({ plan: "FREE", stripeSubscriptionId: null, adminRole: "ADMIN" }),
    ).toBe(true);
    expect(
      isFreePortfolioPlan({ plan: "PRO", stripeSubscriptionId: null, adminRole: "ADMIN" }),
    ).toBe(true);
  });

  it("FREE is NOT entitled — normal $50 flow", () => {
    expect(
      isFreePortfolioPlan({ plan: "FREE", stripeSubscriptionId: null, adminRole: "USER" }),
    ).toBe(false);
  });

  it("PRO (even paying) is NOT entitled — portfolio-free is a MAX perk", () => {
    expect(
      isFreePortfolioPlan({ plan: "PRO", stripeSubscriptionId: REAL_SUB, adminRole: "USER" }),
    ).toBe(false);
  });

  it("REVIEWER role does not grant entitlement on its own", () => {
    expect(
      isFreePortfolioPlan({ plan: "FREE", stripeSubscriptionId: null, adminRole: "REVIEWER" }),
    ).toBe(false);
  });
});
