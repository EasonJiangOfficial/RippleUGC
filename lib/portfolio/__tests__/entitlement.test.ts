/**
 * Who gets the creator portfolio free? EVERYONE, since 2026-08-08.
 *
 * ⚠️ THIS FILE IS AN INVERSION, NOT A REWRITE-FOR-CONVENIENCE. It previously
 * pinned the opposite contract — "PAYING MAX (real Stripe sub) is entitled",
 * "MAX TRIAL is NOT entitled — pays $50 or uses a coupon", "PRO (even paying)
 * is NOT entitled — portfolio-free is a MAX perk", "FREE is NOT entitled" —
 * and a long note explaining that spec Q17 §3 was deliberately left OPEN
 * because widening the waiver was real money. The owner closed it:
 *
 *   "For the free portfolio just include that in the plans. It shouldn't cost
 *    anything. Remove the $50 or payment thing."
 *
 * Each of those assertions is kept here, flipped, so the old policy cannot come
 * back by accident. Re-gating on MAX, on a real Stripe subscription, or on the
 * ULTRA operator sentinel now fails HERE, loudly.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { isFreePortfolioPlan, isPortfolioFreeForEmail, isPortfolioFreeForId } from "@/lib/portfolio/entitlement";
import { planTierFromDb } from "@/lib/plan-tiers";
import { PLAN_TIERS } from "@/lib/plan-tiers";

const portfolioFindUniqueMock = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    portfolio: {
      findUnique: (args: unknown) => portfolioFindUniqueMock(args),
    },
  },
}));

const REAL_SUB = "sub_123abc";

describe("isFreePortfolioPlan — every tier is entitled", () => {
  it("has tiers to check (precondition — this cannot pass vacuously)", () => {
    expect(PLAN_TIERS.length).toBeGreaterThan(3);
  });

  it.each(PLAN_TIERS)(
    "%s is entitled with NO subscription (was: only paying MAX)",
    (plan) => {
      expect(
        isFreePortfolioPlan({
          plan,
          stripeSubscriptionId: null,
          adminRole: "USER",
        }),
      ).toBe(true);
    },
  );

  it.each(PLAN_TIERS)("%s is entitled WITH a real subscription too", (plan) => {
    expect(
      isFreePortfolioPlan({
        plan,
        stripeSubscriptionId: REAL_SUB,
        adminRole: "USER",
      }),
    ).toBe(true);
  });

  it("FREE and LITE are entitled — the two the old policy explicitly refused", () => {
    expect(
      isFreePortfolioPlan({
        plan: "FREE",
        stripeSubscriptionId: null,
        adminRole: "USER",
      }),
    ).toBe(true);
    expect(
      isFreePortfolioPlan({
        plan: "LITE",
        stripeSubscriptionId: REAL_SUB,
        adminRole: "USER",
      }),
    ).toBe(true);
  });

  it("a MAX TRIAL (no real sub, and the 'trialing' placeholder) is entitled", () => {
    // The whole point of the old rule was to make a trialing MAX pay $50.
    expect(
      isFreePortfolioPlan({
        plan: "MAX",
        stripeSubscriptionId: null,
        adminRole: "USER",
      }),
    ).toBe(true);
    expect(
      isFreePortfolioPlan({
        plan: "MAX",
        stripeSubscriptionId: "trialing",
        adminRole: "USER",
      }),
    ).toBe(true);
  });

  it("a re-homed ULTRA row (MAX + operator sentinel) is entitled", () => {
    expect(planTierFromDb("ULTRA")).toBe("MAX");
    expect(
      isFreePortfolioPlan({
        plan: planTierFromDb("ULTRA"),
        stripeSubscriptionId: "admin-override",
        adminRole: "USER",
      }),
    ).toBe(true);
  });

  it("role is irrelevant — ADMIN, REVIEWER and plain USER all get it", () => {
    for (const adminRole of ["ADMIN", "REVIEWER", "USER"]) {
      expect(
        isFreePortfolioPlan({
          plan: "FREE",
          stripeSubscriptionId: null,
          adminRole,
        }),
      ).toBe(true);
    }
  });

  it("answers true with no owner at all (a logged-out, account-less creator)", () => {
    // The Portfolio Maker is a no-login funnel. "No Ripple account" must not be
    // the one cohort that still has to pay.
    expect(isFreePortfolioPlan()).toBe(true);
  });
});

describe("isPortfolioFreeForEmail — free regardless of who (or whether) the owner is", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("is true for an email with no matching User row", async () => {
    await expect(isPortfolioFreeForEmail("nobody@example.com")).resolves.toBe(
      true,
    );
  });

  it("is true for no email at all", async () => {
    await expect(isPortfolioFreeForEmail()).resolves.toBe(true);
  });

  it("reads no User row to decide — there is no plan gate left to consult", async () => {
    // The old implementation ran prisma.user.findMany and answered from the
    // rows. If a plan lookup ever comes back, this is where it shows up.
    const src = isPortfolioFreeForEmail.toString();
    expect(src).not.toMatch(/prisma/);
    expect(src).not.toMatch(/findMany|findFirst/);
  });
});

describe("isPortfolioFreeForId — an existence precondition, not a plan gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("is true for any portfolio that exists", async () => {
    portfolioFindUniqueMock.mockResolvedValue({ id: "pf_1" });
    await expect(isPortfolioFreeForId("pf_1")).resolves.toBe(true);
  });

  it("is false for a portfolio that does not exist (the caller updates by id)", async () => {
    portfolioFindUniqueMock.mockResolvedValue(null);
    await expect(isPortfolioFreeForId("pf_gone")).resolves.toBe(false);
  });
});
