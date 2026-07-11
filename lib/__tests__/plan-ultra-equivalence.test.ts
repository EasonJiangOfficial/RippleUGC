/**
 * lib/__tests__/plan-ultra-equivalence.test.ts — task #30, R5.
 *
 * The whole debrand rests on ONE invariant: the stored DB field
 * `user.plan === "ULTRA"` is EXACTLY equivalent to `effectivePlan(user) ===
 * "ULTRA"`. That equivalence is what lets every seam filter on a Prisma DB join
 * (`user: { plan: ULTRA_MANAGED_PLAN }`) instead of resolving each creator's
 * effective plan in JS. If someone ever adds a trial/downgrade path that
 * resolves a stored ULTRA to a non-ULTRA effective plan (or, worse, resolves a
 * non-ULTRA stored plan UP to ULTRA), the DB-join seams and the JS predicate
 * would silently disagree — this test fails FIRST, before that ships.
 *
 * Pure — no DB. Exercises every Plan enum value across every trial/subscription
 * permutation.
 */
import { describe, it, expect } from "vitest";
import { effectivePlan, type EffectivePlanUser } from "@/lib/plan";
import { ULTRA_MANAGED_PLAN, isUltraManagedCreator } from "@/lib/ultra/managed";

const ALL_PLANS = ["FREE", "PRO", "MAX", "ULTRA", "ADMIN"] as const;

const PAST = new Date(Date.now() - 24 * 60 * 60 * 1000);
const FUTURE = new Date(Date.now() + 24 * 60 * 60 * 1000);

/** Every trial/subscription permutation that could perturb effectivePlan. */
function permutations(plan: EffectivePlanUser["plan"]): EffectivePlanUser[] {
  const out: EffectivePlanUser[] = [];
  for (const trialEndsAt of [null, PAST, FUTURE]) {
    for (const stripeSubscriptionId of [null, "sub_live_123", "not_a_real_sub"]) {
      for (const trialDecisionMade of [true, false]) {
        out.push({ plan, trialEndsAt, stripeSubscriptionId, trialDecisionMade });
      }
    }
  }
  return out;
}

describe("plan ↔ effectivePlan ULTRA equivalence (R5 invariant)", () => {
  it("ULTRA_MANAGED_PLAN is exactly 'ULTRA'", () => {
    expect(ULTRA_MANAGED_PLAN).toBe("ULTRA");
  });

  it("a STORED ULTRA plan ALWAYS resolves to ULTRA (never trial-downgraded)", () => {
    for (const user of permutations("ULTRA")) {
      expect(effectivePlan(user)).toBe("ULTRA");
      expect(isUltraManagedCreator(user)).toBe(true);
    }
  });

  it("NO non-ULTRA stored plan EVER resolves UP to ULTRA (any trial/sub state)", () => {
    for (const plan of ALL_PLANS) {
      if (plan === "ULTRA") continue;
      for (const user of permutations(plan)) {
        expect(effectivePlan(user)).not.toBe("ULTRA");
        expect(isUltraManagedCreator(user)).toBe(false);
      }
    }
  });

  it("the DB-join predicate (plan === ULTRA) ⇔ the JS predicate for every plan/permutation", () => {
    for (const plan of ALL_PLANS) {
      for (const user of permutations(plan)) {
        const dbJoinMatch = user.plan === ULTRA_MANAGED_PLAN;
        const jsPredicate = isUltraManagedCreator(user);
        expect(jsPredicate).toBe(dbJoinMatch);
      }
    }
  });

  it("a null/undefined user is never managed (fail-closed)", () => {
    expect(isUltraManagedCreator(null)).toBe(false);
    expect(isUltraManagedCreator(undefined)).toBe(false);
  });
});
