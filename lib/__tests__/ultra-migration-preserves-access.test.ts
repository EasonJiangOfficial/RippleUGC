/**
 * lib/__tests__/plan-ultra.test.ts — WHAT THE ULTRA MIGRATION MUST PRESERVE.
 *
 * ═══ THIS FILE WAS REWRITTEN, NOT DELETED (spec Q17) ═══════════════════════
 * It used to pin the ULTRA tier itself: `PLAN_LIMITS.ULTRA` mirrors the marketed
 * entry, ULTRA disables bot warmups, and `effectivePlan` passes ULTRA through
 * untouched ahead of the trial branch. Q17 deleted the tier, so the first two
 * behaviours are gone by intent (the warmup restriction was removed outright —
 * owner: "Just remove the ULTRA branch").
 *
 * The THIRD one did not vanish; it MOVED, and it is the reason the migration has
 * a step 1 at all. The old passthrough was doing hidden work: ULTRA was resolved
 * BEFORE `needsTrialDecision`, so an operator-granted creator with no Stripe
 * subscription and a long-lapsed signup trial still resolved to ULTRA. Fold that
 * same row to MAX and the trial branch now applies — it resolves to **FREE**,
 * silently stripping the access the fold was supposed to preserve.
 *
 * `prisma/migrations/20260731140000_delete_ultra_plan_tier/migration.sql` closes
 * that hole by stamping `stripeSubscriptionId = 'admin-override'` on every
 * subscription-less ULTRA row BEFORE flipping the plan. The tests below pin the
 * exact resolution facts that make the ordering of those two statements correct;
 * if `needsTrialDecision` or `effectivePlan` ever stops honouring the sentinel,
 * the migration becomes silently wrong and these go red.
 *
 * (The tombstone mapping itself — no permutation resolves to "ULTRA", a residual
 * column value reads as MAX — lives in plan-tombstone-and-membership.ts.)
 */
import { describe, it, expect } from "vitest";
import { effectivePlan, PLAN_LIMITS, ADMIN_OVERRIDE_SUBSCRIPTION_ID } from "@/lib/plan";
import { PLAN_LIMITS as MARKETED } from "@/lib/plan-features";
import { needsTrialDecision } from "@/lib/trial-gate";

const LAPSED = new Date(Date.now() - 24 * 60 * 60 * 1000);
const ACTIVE = new Date(Date.now() + 24 * 60 * 60 * 1000);

describe("the tier is gone from BOTH limit tables", () => {
  it("neither the enforcement nor the marketed table has an ultra row", () => {
    expect(PLAN_LIMITS).not.toHaveProperty("ULTRA");
    expect(MARKETED).not.toHaveProperty("ultra");
  });

  it("MAX carries a real bot-warmup allowance — the ULTRA restriction is NOT inherited", () => {
    // The deleted tier set warmupsPerDay to 0 because a VA did the warmups by
    // hand. Folding ULTRA into MAX must not fold that RESTRICTION in with it —
    // that would take the warmup bot away from 140 paying creators.
    expect(PLAN_LIMITS.MAX.warmupsPerDay).toBeGreaterThan(0);
    expect(PLAN_LIMITS.PRO.warmupsPerDay).toBeGreaterThan(0);
  });
});

describe("MIGRATION STEP 1 — why the operator-grant sentinel is stamped first", () => {
  const grantedCreator = {
    // Post-migration the column reads MAX; step 1 ran while it still read ULTRA.
    plan: "MAX" as const,
    trialEndsAt: LAPSED,
    trialDecisionMade: false,
  };

  it("WITHOUT the sentinel a re-homed operator grant collapses to FREE (the bug step 1 prevents)", () => {
    const user = { ...grantedCreator, stripeSubscriptionId: null };
    expect(needsTrialDecision(user)).toBe(true);
    expect(effectivePlan(user)).toBe("FREE");
  });

  it("WITH the sentinel the same row keeps MAX", () => {
    const user = {
      ...grantedCreator,
      stripeSubscriptionId: ADMIN_OVERRIDE_SUBSCRIPTION_ID,
    };
    expect(needsTrialDecision(user)).toBe(false);
    expect(effectivePlan(user)).toBe("MAX");
  });

  it("the sentinel the SQL writes is exactly the constant the resolver honours", () => {
    // The migration hard-codes the string 'admin-override'. If the constant is
    // ever renamed, the already-applied SQL cannot be edited — so pin the value.
    expect(ADMIN_OVERRIDE_SUBSCRIPTION_ID).toBe("admin-override");
  });

  it("a row that already held a REAL Stripe subscription needed no stamp", () => {
    // Step 1 is `WHERE stripeSubscriptionId IS NULL` precisely so Stripe-owned
    // rows are left alone; they were never at risk.
    const user = { ...grantedCreator, stripeSubscriptionId: "sub_live_123" };
    expect(needsTrialDecision(user)).toBe(false);
    expect(effectivePlan(user)).toBe("MAX");
  });
});

describe("MIGRATION STEP 2 — the fold to MAX is lateral, never a downgrade", () => {
  it("an ACTIVE trial still resolves to MAX, exactly as before the fold", () => {
    expect(
      effectivePlan({
        plan: "MAX",
        trialEndsAt: ACTIVE,
        stripeSubscriptionId: null,
        trialDecisionMade: false,
      }),
    ).toBe("MAX");
  });

  it("MAX is the top non-operator tier, so nothing above it was lost in the fold", () => {
    expect(PLAN_LIMITS.MAX.postsPerDay).toBeGreaterThanOrEqual(
      PLAN_LIMITS.PRO.postsPerDay,
    );
    expect(PLAN_LIMITS.MAX.campaigns).toBeGreaterThanOrEqual(PLAN_LIMITS.PRO.campaigns);
  });
});
