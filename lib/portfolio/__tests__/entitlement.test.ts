/**
 * Re-gate guard for the portfolio entitlement decision.
 *
 * The owner ruled on 2026-08-08 that the creator portfolio is included on every
 * plan and the $50 charge is removed. `isFreePortfolioPlan` is the one place a
 * plan gate could be re-introduced, so this file asserts `true` for EVERY tier
 * and role. If someone re-gates the portfolio on MAX, on a real Stripe
 * subscription, or on anything else, these fail loudly instead of quietly
 * re-charging creators.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findUniqueMock = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: { portfolio: { findUnique: (a: unknown) => findUniqueMock(a) } },
}));

import {
  isFreePortfolioPlan,
  isPortfolioFreeForEmail,
  isPortfolioFreeForId,
} from "@/lib/portfolio/entitlement";

const REAL_SUB = "sub_123abc";

describe("isFreePortfolioPlan — every plan gets the portfolio", () => {
  it("FREE is entitled", () => {
    expect(
      isFreePortfolioPlan({ plan: "FREE", stripeSubscriptionId: null, adminRole: "USER" }),
    ).toBe(true);
  });

  it("PRO is entitled — paying or not", () => {
    expect(
      isFreePortfolioPlan({ plan: "PRO", stripeSubscriptionId: null, adminRole: "USER" }),
    ).toBe(true);
    expect(
      isFreePortfolioPlan({ plan: "PRO", stripeSubscriptionId: REAL_SUB, adminRole: "USER" }),
    ).toBe(true);
  });

  it("MAX is entitled — including a MAX TRIAL with no real subscription", () => {
    expect(
      isFreePortfolioPlan({
        plan: "MAX",
        stripeSubscriptionId: REAL_SUB,
        adminRole: "USER",
      }),
    ).toBe(true);
    // The old gate returned false here and sent a trialing user to a $50
    // checkout. There is no checkout left to send them to.
    expect(
      isFreePortfolioPlan({ plan: "MAX", stripeSubscriptionId: null, adminRole: "USER" }),
    ).toBe(true);
    expect(
      isFreePortfolioPlan({ plan: "MAX", stripeSubscriptionId: "trialing", adminRole: "USER" }),
    ).toBe(true);
  });

  it("ADMIN and REVIEWER are entitled, like everyone else", () => {
    expect(
      isFreePortfolioPlan({ plan: "ADMIN", stripeSubscriptionId: null, adminRole: "USER" }),
    ).toBe(true);
    expect(
      isFreePortfolioPlan({
        plan: "MAX",
        stripeSubscriptionId: null,
        adminRole: "USER",
      }),
    ).toBe(true);
    expect(
      isFreePortfolioPlan({ plan: "FREE", stripeSubscriptionId: null, adminRole: "REVIEWER" }),
    ).toBe(true);
  });

  it("answers true with no owner at all", () => {
    expect(isFreePortfolioPlan()).toBe(true);
  });
});

describe("isPortfolioFreeForEmail — no plan lookup left", () => {
  beforeEach(() => {
    findUniqueMock.mockReset();
  });

  it("is true for a logged-out visitor with no Ripple account", async () => {
    await expect(isPortfolioFreeForEmail("nobody@example.com")).resolves.toBe(true);
    await expect(isPortfolioFreeForEmail()).resolves.toBe(true);
  });
});

describe("isPortfolioFreeForId — existence precondition, not a gate", () => {
  beforeEach(() => {
    findUniqueMock.mockReset();
  });

  it("is true for a portfolio that exists", async () => {
    findUniqueMock.mockResolvedValue({ id: "pf-1" });
    await expect(isPortfolioFreeForId("pf-1")).resolves.toBe(true);
  });

  it("is false for a row that vanished mid-build", async () => {
    findUniqueMock.mockResolvedValue(null);
    await expect(isPortfolioFreeForId("pf-gone")).resolves.toBe(false);
  });
});
