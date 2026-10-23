/**
 * ═══ LITE IS A TIER RIPPLE SELLS, AND THE MONEY SURFACES FORGOT ═══════════
 *
 * V2 sells LITE / PRO / MAX. LITE is PAID (owner spec Q8 — paid but NOT
 * credit-metered). Four hand-written tier literals predated it and every one
 * of them said `["PRO", "MAX"]`:
 *
 *   app/api/admin/route.ts  the paying count
 *   app/api/admin/route.ts  the MRR query   → a paying Lite subscriber = $0
 *   lib/admin/costs-per-user.ts  the candidate scope
 *   lib/admin/costs-per-user.ts  `paidTierShown` → basis "none", the FREE
 *                                basis, i.e. a fake NEGATIVE margin on a
 *                                paying customer
 *
 * `SELLABLE_PLANS` (lib/plan-tiers.ts) is the one runtime list they all read
 * now. These tests pin the list AND the two behaviours it fixed in this file's
 * own module.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    postTarget: { findMany: vi.fn() },
    usageMonthly: { groupBy: vi.fn(), findMany: vi.fn() },
    scheduledPost: { groupBy: vi.fn() },
    video: { groupBy: vi.fn() },
    user: { findMany: vi.fn() },
    brandMembership: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { getCostsPerUser } from "@/lib/admin/costs-per-user";
import {
  PLAN_TIERS,
  SELLABLE_PLANS,
  isSellablePlan,
} from "@/lib/plan-tiers";

const CURRENT_MONTH = (() => {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
})();

beforeEach(() => {
  mocks.prisma.postTarget.findMany.mockReset().mockResolvedValue([]);
  mocks.prisma.usageMonthly.groupBy.mockReset().mockResolvedValue([]);
  mocks.prisma.usageMonthly.findMany.mockReset().mockResolvedValue([]);
  mocks.prisma.scheduledPost.groupBy.mockReset().mockResolvedValue([]);
  mocks.prisma.video.groupBy.mockReset().mockResolvedValue([]);
  mocks.prisma.user.findMany.mockReset().mockResolvedValue([]);
  mocks.prisma.brandMembership.findMany.mockReset().mockResolvedValue([]);
});

describe("SELLABLE_PLANS — the one runtime list of tiers money is expected from", () => {
  it("is exactly LITE, PRO, MAX", () => {
    expect([...SELLABLE_PLANS]).toEqual(["LITE", "PRO", "MAX"]);
  });

  it("excludes FREE — spec Q17 makes it a COMPUTED terminal state, never sold", () => {
    expect(isSellablePlan("FREE")).toBe(false);
  });

  it("excludes ADMIN — Ripple's own staff tier, never billed", () => {
    expect(isSellablePlan("ADMIN")).toBe(false);
  });

  it("every entry is a real tier in the canonical union", () => {
    for (const p of SELLABLE_PLANS) expect(PLAN_TIERS).toContain(p);
  });

  it("rejects untrusted input rather than coercing it", () => {
    expect(isSellablePlan("lite")).toBe(false);
    expect(isSellablePlan("ULTRA")).toBe(false);
    expect(isSellablePlan(null)).toBe(false);
    expect(isSellablePlan(undefined)).toBe(false);
  });
});

describe("costs-per-user — a paying LITE subscriber is REVENUE, not a negative margin", () => {
  it("books a real LITE sub_ holder at their price with basis 'subscription'", async () => {
    /**
     * ⛔ THE DEFECT. `isRevenueSubscriber` read
     * `hasRealSub && (u.plan === "PRO" || u.plan === "MAX")`, so this row got
     * `currentMrrCents: 0`; `paidTierShown` then excluded LITE too, so
     * `mrrBasis` fell through to "none" — the basis reserved for a FREE user
     * with no revenue at all. Their real costs were then charged against $0,
     * printing a paying customer as unprofitable on the screen whose whole job
     * is deciding who is unprofitable.
     */
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      {
        id: "u-lite",
        name: "Lite Payer",
        email: "lite@x.com",
        plan: "LITE",
        trialEndsAt: null,
        stripeSubscriptionId: "sub_real_lite",
        stripePriceId: null,
        stripePriceAmountCents: null,
        stripePriceInterval: null,
        createdAt: new Date(),
        lastActiveDate: null,
        trialDecisionMade: true,
        role: "CREATOR",
        adminRole: "USER",
      },
    ]);
    const result = await getCostsPerUser({
      month: CURRENT_MONTH,
      page: 1,
      limit: 20,
    });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].currentTier).toBe("LITE");
    expect(result.rows[0].mrrBasis).toBe("subscription");
    expect(result.rows[0].currentMrrCents).toBeGreaterThan(0);
    // The margin follows from the revenue; with zero cost it is the revenue.
    expect(result.rows[0].marginCents).toBe(result.rows[0].currentMrrCents);
  });

  it("labels a COMPED LITE creator 'granted', never 'none'", async () => {
    // "none" is the FREE basis. A comped Lite creator has a tier shown and no
    // money behind it, which is precisely what "granted" means.
    mocks.prisma.scheduledPost.groupBy.mockResolvedValueOnce([
      { userId: "u-comp-lite", _count: { _all: 1 } },
    ]);
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      {
        id: "u-comp-lite",
        name: "Comped",
        email: "comp-lite@x.com",
        plan: "LITE",
        trialEndsAt: null,
        stripeSubscriptionId: null,
        stripePriceId: null,
        stripePriceAmountCents: null,
        stripePriceInterval: null,
        createdAt: new Date(),
        lastActiveDate: null,
        trialDecisionMade: true,
        role: "CREATOR",
        adminRole: "USER",
      },
    ]);
    const result = await getCostsPerUser({
      month: CURRENT_MONTH,
      page: 1,
      limit: 20,
    });
    expect(result.rows[0].currentTier).toBe("LITE");
    expect(result.rows[0].currentMrrCents).toBe(0);
    expect(result.rows[0].mrrBasis).toBe("granted");
  });

  it("still books PRO and MAX exactly as before — nothing was traded away", async () => {
    mocks.prisma.user.findMany.mockResolvedValueOnce([
      {
        id: "u-pro",
        name: "Payer",
        email: "payer@x.com",
        plan: "PRO",
        trialEndsAt: null,
        stripeSubscriptionId: "sub_real",
        stripePriceId: null,
        stripePriceAmountCents: null,
        stripePriceInterval: null,
        createdAt: new Date(),
        lastActiveDate: null,
        trialDecisionMade: true,
        role: "CREATOR",
        adminRole: "USER",
      },
    ]);
    const result = await getCostsPerUser({
      month: CURRENT_MONTH,
      page: 1,
      limit: 20,
    });
    expect(result.rows[0].mrrBasis).toBe("subscription");
    expect(result.rows[0].currentMrrCents).toBe(4900);
  });

  it("brings LITE rows into the candidate query at all", async () => {
    await getCostsPerUser({ month: CURRENT_MONTH, page: 1, limit: 20 });
    const where = mocks.prisma.user.findMany.mock.calls[0]?.[0]?.where;
    const planClause = where.OR.find(
      (c: Record<string, unknown>) => "plan" in c,
    );
    expect(planClause.plan.in).toContain("LITE");
    expect(planClause.plan.in).toContain("ADMIN");
  });
});
