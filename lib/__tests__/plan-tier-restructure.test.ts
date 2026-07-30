/**
 * Ripple V2 TIER RESTRUCTURE — LITE / PRO / MAX, with ULTRA folded into MAX.
 *
 * Owner spec: Q4 (Sheet handoff for PRO/MAX, LITE keeps auto-posting),
 * Q5 (LITE/PRO/MAX; ULTRA folds into MAX), Q7 (0/100/500 credits),
 * Q8 (LITE is NOT credit-metered at all).
 *
 * The four invariants this file exists to pin — each one is a defect that would
 * otherwise ship silently, because LITE is a brand-new enum value that every
 * pre-existing gate classifies by ACCIDENT ("not PRO, not MAX, not ULTRA"):
 *
 *   1. A LITE user NEVER reaches a credit check. LITE's "0 credits" is not a
 *      zero balance — it is being outside the credit system. Modelling it as a
 *      zero balance would permanently block every LITE user with
 *      INSUFFICIENT_CREDITS the moment the credit gate goes live.
 *   2. A LITE user IS still metered — by the OLD plan-quota path. Two metering
 *      systems coexist by design; the old one must not be deleted or bypassed.
 *   3. MAX receives every ULTRA entitlement that is a pure ENTITLEMENT, and
 *      deliberately does NOT receive the ones that would commit Ripple staff to
 *      human work (see the fold table in the unit report).
 *   4. ULTRA itself keeps working. Production has 0 ULTRA users, so the customer
 *      migration is a no-op — but the code paths must still compile and behave.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    scheduledPost: { count: vi.fn() },
    campaign: { count: vi.fn() },
    engagementSession: { count: vi.fn() },
    connectedAccount: { updateMany: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/stripe", async () => {
  const actual = await vi.importActual<typeof import("@/lib/stripe")>(
    "@/lib/stripe",
  );
  return { ...actual, stripe: {} };
});

import { isCreditMeteredPlan, monthlyCreditAllotment } from "@/lib/credits/plans";
import { isFreePortfolioPlan } from "@/lib/portfolio/entitlement";
import { isBotWarmupAllowed } from "@/lib/posts/warmup-gate";
import { PLAN_TIERS, isPlanTier, type PlanTier } from "@/lib/plan-tiers";
import {
  PLAN_LIMITS,
  canCreateCampaign,
  canCreatePost,
  canCreateWarmupSession,
  effectivePlan,
  isMaxTierPlan,
  isProTierPlan,
} from "@/lib/plan";
import { PLAN_LIMITS as MARKETED_LIMITS } from "@/lib/plan-features";
import {
  PLAN_PUBLISH_ROUTING,
  isExternalHandoffPlan,
  publishRoutingForPlan,
} from "@/lib/plan/publish-routing";

/** A settled (non-trialing, non-subscribed) user on `plan`. */
function settled(plan: PlanTier) {
  return {
    plan,
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: false,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ───────────────────────────────────────────────────────────────────────────
// 1. LITE IS OUTSIDE THE CREDIT SYSTEM
// ───────────────────────────────────────────────────────────────────────────
describe("LITE never reaches a credit check (spec Q8)", () => {
  it("is not a credit-metered plan", () => {
    expect(isCreditMeteredPlan("LITE")).toBe(false);
  });

  it("has NO allotment — null, never the number 0", () => {
    // `0` would be treated as a real balance by any numeric caller and would
    // materialise a permanently-empty CreditAccount. `null` cannot.
    const allotment = monthlyCreditAllotment("LITE");
    expect(allotment).toBeNull();
    expect(allotment).not.toBe(0);
  });

  it("PRO and MAX ARE metered, at the owner's Q7 numbers", () => {
    expect(isCreditMeteredPlan("PRO")).toBe(true);
    expect(isCreditMeteredPlan("MAX")).toBe(true);
    expect(monthlyCreditAllotment("PRO")).toBe(100);
    expect(monthlyCreditAllotment("MAX")).toBe(500);
  });

  it("every non-metered tier resolves to null, not 0", () => {
    for (const plan of ["FREE", "LITE", "ULTRA", "ADMIN"] as const) {
      expect(monthlyCreditAllotment(plan)).toBeNull();
    }
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 2. LITE IS METERED BY THE OLD PLAN-QUOTA PATH
// ───────────────────────────────────────────────────────────────────────────
describe("LITE IS limited by the OLD plan-quota path (spec Q8)", () => {
  it("resolves to LITE — it is not trial-downgraded or promoted", () => {
    expect(effectivePlan(settled("LITE"))).toBe("LITE");
  });

  it("has a REAL postsPerDay cap, and canCreatePost enforces it", async () => {
    const cap = PLAN_LIMITS.LITE.postsPerDay;
    expect(cap).toBeGreaterThan(0);
    expect(cap).toBeLessThan(Infinity);

    prismaMock.user.findUnique.mockResolvedValue(settled("LITE"));
    prismaMock.scheduledPost.count.mockResolvedValue(cap);

    const result = await canCreatePost("lite-user");
    expect(result.allowed).toBe(false);
    expect(prismaMock.scheduledPost.count).toHaveBeenCalledTimes(1);
  });

  it("allows a LITE post below the cap", async () => {
    prismaMock.user.findUnique.mockResolvedValue(settled("LITE"));
    prismaMock.scheduledPost.count.mockResolvedValue(
      PLAN_LIMITS.LITE.postsPerDay - 1,
    );
    expect((await canCreatePost("lite-user")).allowed).toBe(true);
  });

  it("enforces a campaign cap for LITE", async () => {
    const cap = PLAN_LIMITS.LITE.campaigns;
    expect(cap).toBeGreaterThan(0);
    expect(cap).toBeLessThan(Infinity);

    prismaMock.user.findUnique.mockResolvedValue(settled("LITE"));
    prismaMock.campaign.count.mockResolvedValue(cap);
    expect((await canCreateCampaign("lite-user")).allowed).toBe(false);
  });

  it("refuses auto-warmup for LITE (warmupsPerDay 0 — provisional, see report)", async () => {
    prismaMock.user.findUnique.mockResolvedValue(settled("LITE"));
    const result = await canCreateWarmupSession("lite-user");
    expect(result.allowed).toBe(false);
    // Fail-closed: the 0 cap short-circuits BEFORE any counting query runs.
    expect(prismaMock.engagementSession.count).not.toHaveBeenCalled();
  });
});

describe("LITE's limits are an INDEPENDENT row, not an alias of FREE", () => {
  it("is its own object — a future FREE change must not silently move LITE", () => {
    // The placeholder this replaces was literally `LITE: MARKETED.free`, so
    // identity is the assertion that matters, not the values.
    expect(PLAN_LIMITS.LITE).not.toBe(PLAN_LIMITS.FREE);
    expect(PLAN_LIMITS.LITE).not.toBe(MARKETED_LIMITS.free);
  });

  it("backend LITE re-exports the canonical marketed LITE row (no drift)", () => {
    expect(PLAN_LIMITS.LITE).toBe(MARKETED_LIMITS.lite);
  });

  it("sits at or below PRO on every dimension (LITE is the entry tier)", () => {
    for (const key of [
      "campaigns",
      "postsPerDay",
      "refreshesPerDay",
      "warmupsPerDay",
    ] as const) {
      expect(PLAN_LIMITS.LITE[key]).toBeLessThanOrEqual(PLAN_LIMITS.PRO[key]);
    }
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 3. ULTRA → MAX FOLD (and the deliberate NON-folds)
// ───────────────────────────────────────────────────────────────────────────
describe("ULTRA entitlements that MAX receives (folded)", () => {
  it("MAX passes every membership set ULTRA passes", () => {
    expect(isProTierPlan("MAX")).toBe(true);
    expect(isMaxTierPlan("MAX")).toBe(true);
    expect(isProTierPlan("ULTRA")).toBe(true);
    expect(isMaxTierPlan("ULTRA")).toBe(true);
  });

  it("LITE passes NEITHER — it is below PRO", () => {
    expect(isProTierPlan("LITE")).toBe(false);
    expect(isMaxTierPlan("LITE")).toBe(false);
  });

  it("MAX and ULTRA route scheduled posts identically (Q4 + Q5 fold)", () => {
    expect(publishRoutingForPlan("ULTRA")).toBe(publishRoutingForPlan("MAX"));
  });
});

describe("ULTRA entitlements deliberately NOT folded into MAX", () => {
  it("PLAN_LIMITS.ULTRA stays ABOVE MAX — folding would silently raise a MARKETED cap", () => {
    expect(PLAN_LIMITS.ULTRA.campaigns).toBeGreaterThan(
      PLAN_LIMITS.MAX.campaigns,
    );
    expect(PLAN_LIMITS.ULTRA.postsPerDay).toBeGreaterThan(
      PLAN_LIMITS.MAX.postsPerDay,
    );
  });

  it("the warmup-bot rule is an ULTRA RESTRICTION, not an entitlement — MAX keeps the bot", () => {
    // Folding this would DISABLE the warmup bot for all 139 MAX users.
    expect(isBotWarmupAllowed(settled("ULTRA"))).toBe(false);
    expect(isBotWarmupAllowed(settled("MAX"))).toBe(true);
    expect(isBotWarmupAllowed(settled("LITE"))).toBe(true);
  });

  it("the free-portfolio real-subscription waiver stays ULTRA-only", () => {
    // ULTRA is operator-granted and usually carries a non-Stripe sentinel, so
    // it is exempt from the real-sub requirement. Folding that waiver would
    // hand a free $50 portfolio to every trial MAX user (83 in production).
    const noSub = { adminRole: "USER", stripeSubscriptionId: null };
    expect(isFreePortfolioPlan({ ...noSub, plan: "ULTRA" })).toBe(true);
    expect(isFreePortfolioPlan({ ...noSub, plan: "MAX" })).toBe(false);
    expect(
      isFreePortfolioPlan({
        adminRole: "USER",
        plan: "MAX",
        stripeSubscriptionId: "sub_real",
      }),
    ).toBe(true);
  });

  it("LITE never gets a free portfolio", () => {
    expect(
      isFreePortfolioPlan({
        adminRole: "USER",
        plan: "LITE",
        stripeSubscriptionId: "sub_real",
      }),
    ).toBe(false);
  });
});

describe("ULTRA still works after the restructure", () => {
  it("stays in the Plan tier list and resolves through effectivePlan untouched", () => {
    expect(PLAN_TIERS).toContain("ULTRA");
    expect(effectivePlan(settled("ULTRA"))).toBe("ULTRA");
    // ULTRA is never trial-downgraded, even with an expired trial + no decision.
    expect(
      effectivePlan({
        plan: "ULTRA",
        trialEndsAt: new Date(Date.now() - 1000),
        stripeSubscriptionId: null,
        trialDecisionMade: false,
      }),
    ).toBe("ULTRA");
  });

  it("keeps its own enforcement limits", async () => {
    prismaMock.user.findUnique.mockResolvedValue(settled("ULTRA"));
    prismaMock.scheduledPost.count.mockResolvedValue(
      PLAN_LIMITS.ULTRA.postsPerDay - 1,
    );
    expect((await canCreatePost("ultra-user")).allowed).toBe(true);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 4. THE AUTO-PUBLISH vs HANDOFF PREDICATE (Q4) — INERT
// ───────────────────────────────────────────────────────────────────────────
describe("publishRoutingForPlan — the single Q4 tier predicate", () => {
  it("PRO and MAX hand off to the external destination", () => {
    expect(publishRoutingForPlan("PRO")).toBe("EXTERNAL_HANDOFF");
    expect(publishRoutingForPlan("MAX")).toBe("EXTERNAL_HANDOFF");
    expect(isExternalHandoffPlan("PRO")).toBe(true);
    expect(isExternalHandoffPlan("MAX")).toBe(true);
  });

  it("LITE keeps auto-posting via Post-for-Me", () => {
    expect(publishRoutingForPlan("LITE")).toBe("AUTO_PUBLISH");
    expect(isExternalHandoffPlan("LITE")).toBe(false);
  });

  it("FREE and ADMIN keep today's auto-publish behaviour", () => {
    expect(publishRoutingForPlan("FREE")).toBe("AUTO_PUBLISH");
    expect(publishRoutingForPlan("ADMIN")).toBe("AUTO_PUBLISH");
  });

  it("covers EVERY tier — a new Plan value cannot silently default to auto-publish", () => {
    for (const plan of PLAN_TIERS) {
      expect(PLAN_PUBLISH_ROUTING[plan]).toMatch(
        /^(AUTO_PUBLISH|EXTERNAL_HANDOFF)$/,
      );
    }
    expect(Object.keys(PLAN_PUBLISH_ROUTING).sort()).toEqual(
      [...PLAN_TIERS].sort(),
    );
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 5. ONE SOURCE OF TRUTH FOR THE PLAN UNION
// ───────────────────────────────────────────────────────────────────────────
describe("PLAN_TIERS is the single source of truth for the Plan union", () => {
  it("lists exactly the schema's Plan enum values", () => {
    expect([...PLAN_TIERS].sort()).toEqual(
      ["ADMIN", "FREE", "LITE", "MAX", "PRO", "ULTRA"].sort(),
    );
  });

  it("PLAN_LIMITS has an entry for every tier — no tier can be unmetered", () => {
    for (const plan of PLAN_TIERS) {
      expect(PLAN_LIMITS[plan]).toBeDefined();
      expect(typeof PLAN_LIMITS[plan].postsPerDay).toBe("number");
    }
  });

  it("isPlanTier is a real runtime guard", () => {
    expect(isPlanTier("LITE")).toBe(true);
    expect(isPlanTier("lite")).toBe(false);
    expect(isPlanTier("PLATINUM")).toBe(false);
    expect(isPlanTier(null)).toBe(false);
  });
});
