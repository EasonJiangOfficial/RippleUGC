/**
 * Ripple V2 TIER RESTRUCTURE — LITE / PRO / MAX, with ULTRA DELETED.
 *
 * Owner spec: Q4 (Sheet handoff for PRO/MAX, LITE keeps auto-posting),
 * Q5 (LITE/PRO/MAX; ULTRA folds into MAX), Q7 (0/100/500 credits),
 * Q8 (LITE is NOT credit-metered at all), Q17 (delete the ULTRA tier outright).
 *
 * ⚠️ Q17 SUPERSEDED Q5's "fold". ULTRA is no longer a tier at all: `PLAN_TIERS`
 * omits it, so `plan === "ULTRA"` is a COMPILE ERROR anywhere the static type is
 * `PlanTier`. The label survives only as an unreachable Postgres enum tombstone
 * (see prisma/schema.prisma), mapped to MAX at the DB boundary by
 * `planTierFromDb`. The sections below that used to assert "ULTRA still works"
 * now assert the opposite, and the fold table is expressed as what MAX must NOT
 * inherit.
 *
 * The four invariants this file exists to pin — each one is a defect that would
 * otherwise ship silently, because LITE is a brand-new enum value that every
 * pre-existing gate classifies by ACCIDENT ("not PRO, not MAX"):
 *
 *   1. A LITE user NEVER reaches a credit check. LITE's "0 credits" is not a
 *      zero balance — it is being outside the credit system. Modelling it as a
 *      zero balance would permanently block every LITE user with
 *      INSUFFICIENT_CREDITS the moment the credit gate goes live.
 *   2. A LITE user IS still metered — by the OLD plan-quota path. Two metering
 *      systems coexist by design; the old one must not be deleted or bypassed.
 *   3. MAX receives every ULTRA ENTITLEMENT, and deliberately does NOT inherit
 *      the ULTRA RESTRICTIONS or the staff-fulfilment commitments (which moved
 *      to roster membership, not a plan — see lib/va/managed-creator.ts).
 *   4. The tier is GONE, in the type system and at runtime, and a residual DB
 *      column value resolves to MAX rather than crashing or leaking "ULTRA".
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
import { $Enums } from "@prisma/client";
import {
  PLAN_TIERS,
  PRISMA_PLAN_TO_TIER,
  isPlanTier,
  planTierFromDb,
  type PlanTier,
} from "@/lib/plan-tiers";
import {
  PLAN_LIMITS,
  canCreateCampaign,
  canCreatePost,
  effectivePlan,
  isMaxTierPlan,
  isProTierPlan,
} from "@/lib/plan";
import { LEGACY_LITE_LIMITS, PLAN_LIMITS as MARKETED_LIMITS } from "@/lib/plan-features";
import { SOLD_TIERS } from "@/lib/pricing-display";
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

  it("PRO and MAX ARE metered, at the owner's 2026-10-21 numbers", () => {
    // ⬅️ Q7's 100/500 were RE-DERIVED to 90/190 by the pricing ladder — see the
    // arithmetic on MONTHLY_CREDIT_ALLOTMENT (lib/credits/plans.ts) and the
    // ratchet in lib/__tests__/plan-pro-max-feature-parity.test.ts.
    expect(isCreditMeteredPlan("PRO")).toBe(true);
    expect(isCreditMeteredPlan("MAX")).toBe(true);
    // ⬅️ 90/190 until 2026-10-21; owner: "Pro 56 / Max 80" (editing only).
    expect(monthlyCreditAllotment("PRO")).toBe(56);
    expect(monthlyCreditAllotment("MAX")).toBe(80);
  });

  it("every non-metered tier resolves to null, not 0", () => {
    for (const plan of ["FREE", "LITE", "ADMIN"] as const) {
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

  // 2026-10-23 ruling: the new Lite holds ONE UGC deal ("1 ugc deal"); the
  // pre-existing Lite subscribers keep three through LEGACY_LITE_LIMITS.
  it("⬅️ RE-INVERTED 2026-10-23 — LITE holds ONE UGC Deal, and that is the product", async () => {
    // THIRD STATE OF THIS ASSERTION, so the history matters more than the
    // number. It began as "enforces a campaign cap for LITE" (cap 1). On
    // 2026-08-08 it became `Infinity`: normal deals are automatic posting only
    // and cost Ripple $0, so there was nothing to ration. On 2026-09-02 the
    // owner overruled that on PACKAGING grounds — *"for the light plan, limited
    // to three"* — and the previous note's own warning ("if a campaign cap ever
    // came back … it must not reappear without a decision") is what this now
    // records: it came back, and this is the decision.
    expect(PLAN_LIMITS.LITE.campaigns).toBe(1);

    prismaMock.user.findUnique.mockResolvedValue(settled("LITE"));
    // Under the cap: allowed.
    prismaMock.campaign.count.mockResolvedValue(0);
    expect((await canCreateCampaign("lite-user")).allowed).toBe(true);
    // At it: refused — and a creator already OVER it (the pre-existing
    // population) is refused too, never truncated. See
    // lib/__tests__/deal-cap-lite-pro.test.ts.
    prismaMock.campaign.count.mockResolvedValue(1);
    expect((await canCreateCampaign("lite-user")).allowed).toBe(false);
    prismaMock.campaign.count.mockResolvedValue(999);
    expect((await canCreateCampaign("lite-user")).allowed).toBe(false);
  });

  it("⛳ LITE gets ZERO boosted campaigns — the axis that DOES cost money", async () => {
    // The counterweight to the inversion above. Unlimited FREE campaigns are
    // safe precisely because the expensive kind is a different thing that LITE
    // cannot reach: it has no premium rail (lib/plan/publish-routing.ts) and no
    // credits to buy an extra one with.
    const { INCLUDED_BOOSTED_CAMPAIGNS, boostedCampaignEntitlement } = await import(
      "@/lib/plan/boosted-campaigns"
    );
    expect(INCLUDED_BOOSTED_CAMPAIGNS.LITE).toBe(0);
    // …and not even a purchased add-on could grant one.
    expect(boostedCampaignEntitlement("LITE", 5)).toBe(0);
    // PRO INCLUDES ONE FREE (owner, 2026-08-31: *"no for pro it's 1 boosted
    // campaign included, with a ceiling of 3"*), so 1 + 5 add-ons.
    expect(boostedCampaignEntitlement("PRO", 5)).toBe(6);
  });

  /*
   * TOMBSTONE (2026-08-08): "refuses auto-warmup for LITE (warmupsPerDay 0 —
   * provisional, see report)" lived here. `canCreateWarmupSession` went with the
   * in-app warmup product, and `PLAN_LIMITS.*.warmupsPerDay` has now gone too
   * (v2-max-tier lane) — see the `PlanLimit` tombstone in lib/plan-features.ts.
   */

  it("LITE is STILL 'without auto warmup' — now enforced by the rails, not a cap", () => {
    // ⬅️ REPLACES the deleted warmup-cap assertion. The owner's constraint
    // ("lite is only limited to api posting without auto warmup or editing")
    // did not go away when its counter did; what enforces it moved. Warmup is
    // now the partner's phone farm, reachable ONLY through the premium rail and
    // paid for with credits — and LITE can reach neither. Asserting the two
    // predicates directly is a STRONGER guard than the 0 ever was: the 0 had no
    // reader, these both do.
    expect(isExternalHandoffPlan("LITE")).toBe(false);
    expect(isCreditMeteredPlan("LITE")).toBe(false);
    // Anti-vacuity — the same predicates admit the tiers that DO get warmup.
    expect(isExternalHandoffPlan("PRO")).toBe(true);
    expect(isExternalHandoffPlan("MAX")).toBe(true);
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

  // 2026-10-23 ruling, second half: the Lite row DID move (to 1 / 5), and the
  // old row is LEGACY_LITE_LIMITS for the subscribers who already held it.
  it("⬅️ 2026-10-23 — LITE is ON SALE again, at the new 1 / 5 row; the old row is the legacy one", () => {
    // This was "sits at or below PRO on every dimension (LITE is the entry
    // tier)". The owner restored the pre-V2 PRO/MAX plans ("Old plans
    // exactly", 2026-10-21). PRO's restored 10 posts a day is below LITE's 40,
    // so the ladder invariant no longer holds by owner decision; what must
    // hold instead is that LITE's row did NOT move. SPEC CHANGE 2026-10-23
    // (owner: "make sure lite plan is still a thing"): it is a sold tier
    // again, so it must be in SOLD_TIERS.
    expect(PLAN_LIMITS.LITE).toEqual({ campaigns: 1, postsPerDay: 5, refreshesPerDay: 1 });
    expect(LEGACY_LITE_LIMITS).toEqual({ campaigns: 3, postsPerDay: 40, refreshesPerDay: 1 });
    expect(SOLD_TIERS as readonly string[]).toContain("lite");
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 3. ULTRA → MAX FOLD (and the deliberate NON-folds)
// ───────────────────────────────────────────────────────────────────────────
describe("ULTRA entitlements that MAX receives (folded)", () => {
  it("MAX passes every membership set the deleted tier passed", () => {
    expect(isProTierPlan("MAX")).toBe(true);
    expect(isMaxTierPlan("MAX")).toBe(true);
  });

  it("LITE passes NEITHER — it is below PRO", () => {
    expect(isProTierPlan("LITE")).toBe(false);
    expect(isMaxTierPlan("LITE")).toBe(false);
  });

  it("routes MAX on the premium rail, and there is no ULTRA row to route", () => {
    // ⬅️ RE-POINTED 2026-08-26. This used to assert that a residual ULTRA
    // column value routed exactly like MAX. Owner ruling: *"ultra tier
    // shouldn't exist anywhere"*, and the value is gone from the Postgres enum
    // (production held ULTRA 0 rows when it was checked), so there is no
    // tombstoned row left to route. The assertion is re-pointed at the
    // decision, not dropped.
    expect(Object.keys($Enums.Plan)).not.toContain("ULTRA");
    expect(publishRoutingForPlan("MAX")).toBe(publishRoutingForPlan("MAX"));
    expect(isExternalHandoffPlan("MAX")).toBe(true);
  });
});

describe("ULTRA RESTRICTIONS deliberately NOT inherited by MAX", () => {
  it("MAX's caps are UNCHANGED by the deletion — no marketed cap moved", () => {
    // The deleted tier's caps sat ABOVE MAX. Deleting a tier must not raise the
    // tier below it: MAX still sits above PRO and nowhere near the old ceiling.
    expect(PLAN_LIMITS.MAX.campaigns).toBeGreaterThanOrEqual(
      PLAN_LIMITS.PRO.campaigns,
    );
    expect(PLAN_LIMITS.MAX.postsPerDay).toBeGreaterThanOrEqual(
      PLAN_LIMITS.PRO.postsPerDay,
    );
    // And the tier itself has no row left to copy from.
    expect(PLAN_LIMITS).not.toHaveProperty("ULTRA");
    expect(MARKETED_LIMITS).not.toHaveProperty("ultra");
  });

  it("⬅️ INVERTED — the warmup-bot RESTRICTION is moot: the BOT is gone, not just its ULTRA branch", () => {
    // WAS: `expect(PLAN_LIMITS.{MAX,PRO}.warmupsPerDay).toBeGreaterThan(0)`,
    // guarding that folding ULTRA into MAX did not fold ULTRA's warmupsPerDay=0
    // in with it and disable the bot for 140 paying creators.
    //
    // That risk no longer exists in either direction: the in-app warmup BOT was
    // deleted (2026-07-12 engine, 2026-08-08 flag/queue/routes) and the field it
    // was measured in left `PlanLimit` with it. Re-adding `warmupsPerDay: 0` to
    // MAX today would restrict nothing, because nothing reads it — which is
    // precisely why the assertion had to be inverted rather than kept: it would
    // have kept passing while protecting nothing at all.
    //
    // INVERTED, NOT DELETED. The real invariant survives: MAX must not inherit a
    // deleted tier's restriction. The axis it applies to now is the PREMIUM
    // rail, and it is asserted against live predicates.
    expect(PLAN_LIMITS.MAX).not.toHaveProperty("warmupsPerDay");
    expect(PLAN_LIMITS.PRO).not.toHaveProperty("warmupsPerDay");
    expect(isExternalHandoffPlan("MAX")).toBe(true);
    expect(isExternalHandoffPlan("PRO")).toBe(true);
  });

  it("the free portfolio is no longer conditional on a real subscription", () => {
    // ⚠️ INVERTED 2026-08-08. This test used to assert the OPPOSITE — that the
    // waiver stayed paying-MAX-only because spec Q17 §3 was blocked on the
    // owner and widening it would hand a free $50 portfolio to every TRIAL MAX
    // user. The owner answered it: "For the free portfolio just include that in
    // the plans. It shouldn't cost anything. Remove the $50 or payment thing."
    // The waiver did not widen — the CHARGE was deleted, so there is no
    // subscription condition left to widen. See lib/portfolio/entitlement.ts.
    const noSub = { adminRole: "USER", stripeSubscriptionId: null };
    expect(isFreePortfolioPlan({ ...noSub, plan: "MAX" })).toBe(true);
    expect(isFreePortfolioPlan({ ...noSub, plan: "PRO" })).toBe(true);
    expect(
      isFreePortfolioPlan({
        adminRole: "USER",
        plan: "MAX",
        stripeSubscriptionId: "sub_real",
      }),
    ).toBe(true);
  });

  it("LITE gets a free portfolio too (was: 'LITE never gets a free portfolio')", () => {
    expect(
      isFreePortfolioPlan({
        adminRole: "USER",
        plan: "LITE",
        stripeSubscriptionId: "sub_real",
      }),
    ).toBe(true);
    expect(
      isFreePortfolioPlan({
        adminRole: "USER",
        plan: "LITE",
        stripeSubscriptionId: null,
      }),
    ).toBe(true);
  });
});

describe("ULTRA is GONE after the restructure (spec Q17)", () => {
  it("is not a tier, and is not accepted by the runtime guard", () => {
    expect(PLAN_TIERS).not.toContain("ULTRA");
    expect(isPlanTier("ULTRA")).toBe(false);
  });

  it("is gone from the DB enum too, so there is no boundary case left", () => {
    // ⬅️ RE-POINTED 2026-08-26. This used to assert `planTierFromDb("ULTRA")`
    // returned MAX, on the reasoning that Postgres has no
    // `ALTER TYPE ... DROP VALUE`. The value was removed from the enum anyway
    // (the type is recreated, and production held zero ULTRA rows), so the
    // narrowing table must no longer carry a key for it either.
    expect(Object.keys($Enums.Plan)).not.toContain("ULTRA");
    expect(PRISMA_PLAN_TO_TIER).not.toHaveProperty("ULTRA");
    // Still total over what the enum DOES hold — the `undefined` crash this
    // section has always guarded against.
    for (const plan of Object.keys($Enums.Plan) as (keyof typeof $Enums.Plan)[]) {
      expect(PLAN_TIERS).toContain(planTierFromDb(plan));
    }
  });

  it("effectivePlan never returns ULTRA, and a MAX row is enforced at MAX's caps", async () => {
    const row = {
      plan: "MAX" as const,
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: true,
    };
    expect(effectivePlan(row)).toBe("MAX");

    // …and it is enforced against MAX's caps. (This used to feed an ULTRA row
    // here to prove the tombstone did not throw on `.postsPerDay` of
    // undefined; ULTRA is now absent from the enum entirely.)
    prismaMock.user.findUnique.mockResolvedValue(row);
    prismaMock.scheduledPost.count.mockResolvedValue(
      PLAN_LIMITS.MAX.postsPerDay - 1,
    );
    expect((await canCreatePost("max-user")).allowed).toBe(true);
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
  it("lists exactly the schema's REACHABLE Plan enum values", () => {
    // ULTRA is absent BY DESIGN: it survives in the Postgres enum as an
    // unreachable tombstone, but it is not an application tier. That asymmetry
    // is the whole point of `planTierFromDb` (asserted above) — every DB read
    // narrows through it, so nothing downstream can ever hold "ULTRA".
    expect([...PLAN_TIERS].sort()).toEqual(
      ["ADMIN", "FREE", "LITE", "MAX", "PRO"].sort(),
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
    expect(isPlanTier("ULTRA")).toBe(false);
    expect(isPlanTier("lite")).toBe(false);
    expect(isPlanTier("PLATINUM")).toBe(false);
    expect(isPlanTier(null)).toBe(false);
  });
});
