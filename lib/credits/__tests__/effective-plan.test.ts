/**
 * ANTI-DRIFT SENTINEL — the worker-safe plan mirror must equal the real thing.
 *
 * `lib/credits/effective-plan.ts` re-expresses `effectivePlan` (lib/plan.ts:150)
 * so that `lib/scheduling/` and the Railway worker can resolve a user's tier
 * without importing `lib/plan.ts`, which pulls `next/server` and `next-auth`.
 *
 * A mirror is only safe while it is exact, and the failure mode is silent and
 * expensive in both directions: a mirror that says PRO where the product says
 * FREE charges credits to someone the product treats as unpaid; one that says
 * FREE where the product says MAX hands out free posts. So this suite imports
 * BOTH implementations and runs them over an exhaustive matrix of the four
 * inputs the rule reads. It is the reason duplicating the branch is acceptable
 * at all.
 *
 * ⚠️ IF THIS SUITE GOES RED, DO NOT "FIX" THE MIRROR TO MATCH A NEW EXPECTED
 * VALUE. It compares two implementations, so red means they disagree — decide
 * which one is right, change that one, and let the comparison confirm it.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import type { Plan } from "@prisma/client";

import { effectivePlan, EFFECTIVE_PLAN_SELECT } from "@/lib/plan";
import {
  CREDIT_EFFECTIVE_PLAN_SELECT,
  resolveEffectivePlan,
  type CreditEffectivePlanUser,
} from "@/lib/credits/effective-plan";

const NOW = new Date("2026-07-31T12:00:00.000Z");
const PAST = new Date("2026-07-01T00:00:00.000Z");
const FUTURE = new Date("2026-08-30T00:00:00.000Z");

// Every plan the DB column can hold, INCLUDING the ULTRA tombstone: spec Q17
// deleted the tier from the application, but Postgres has no
// `ALTER TYPE ... DROP VALUE`, so the label survives in the physical enum and a
// residual row is exactly the input this mirror must not diverge on.
const ALL_PLANS: readonly Plan[] = ["FREE", "LITE", "PRO", "MAX", "ULTRA", "ADMIN"];
const TRIAL_ENDS: readonly (Date | null)[] = [null, PAST, FUTURE, NOW];
const SUBSCRIPTIONS: readonly (string | null)[] = [null, "sub_live_1", "admin-override"];
const DECISIONS: readonly boolean[] = [true, false];

function matrix(): CreditEffectivePlanUser[] {
  const out: CreditEffectivePlanUser[] = [];
  for (const plan of ALL_PLANS)
    for (const trialEndsAt of TRIAL_ENDS)
      for (const stripeSubscriptionId of SUBSCRIPTIONS)
        for (const trialDecisionMade of DECISIONS)
          out.push({ plan, trialEndsAt, stripeSubscriptionId, trialDecisionMade });
  return out;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("lib/credits/effective-plan mirrors lib/plan.ts exactly", () => {
  it("reads the SAME four columns — an omitted one would silently change the answer", () => {
    // `effectivePlan` warns that an omitted `stripeSubscriptionId` reads as "no
    // subscription" and can wrongly downgrade a PAYING user, which is why both
    // sides name their select rather than inlining it.
    expect(Object.keys(CREDIT_EFFECTIVE_PLAN_SELECT).sort()).toEqual(
      Object.keys(EFFECTIVE_PLAN_SELECT).sort(),
    );
  });

  it("agrees with effectivePlan on all 144 combinations of plan x trial x subscription x decision", () => {
    // Both read wall-clock time (`effectivePlan` via `Date.now()` /
    // `new Date()`), so the clock is frozen — otherwise a case sitting exactly
    // ON the boundary could resolve differently between the two calls.
    vi.useFakeTimers();
    vi.setSystemTime(NOW);

    const cases = matrix();
    expect(cases).toHaveLength(
      ALL_PLANS.length * TRIAL_ENDS.length * SUBSCRIPTIONS.length * DECISIONS.length,
    );

    const disagreements: string[] = [];
    for (const user of cases) {
      const real = effectivePlan(user);
      const mirrored = resolveEffectivePlan(user, NOW);
      if (real !== mirrored) {
        disagreements.push(
          `plan=${user.plan} trialEndsAt=${user.trialEndsAt?.toISOString() ?? "null"} ` +
            `sub=${user.stripeSubscriptionId ?? "null"} decided=${user.trialDecisionMade}: ` +
            `lib/plan.ts said ${real}, lib/credits said ${mirrored}`,
        );
      }
    }

    expect(
      disagreements,
      disagreements.length
        ? `the worker-safe mirror has DRIFTED from effectivePlan:\n  ${disagreements.join("\n  ")}`
        : "",
    ).toEqual([]);
  });

  it("the matrix is non-vacuous: it produces every plan the rule can return", () => {
    // Guards the guard. If the matrix only ever produced one outcome, agreement
    // would prove nothing.
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const outcomes = new Set(matrix().map((u) => resolveEffectivePlan(u, NOW)));
    // "ULTRA" is absent from the OUTCOMES even though it is present in the
    // INPUTS — the tombstone narrows to MAX at the boundary and can never be
    // returned. That asymmetry is the assertion, not an omission.
    expect([...outcomes].sort()).toEqual(["ADMIN", "FREE", "LITE", "MAX", "PRO"]);
  });
});

describe("the specific cases that make this rule load-bearing for billing", () => {
  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "a LAPSED trial resolves to FREE
  // even though the column still says MAX", which asserted that a past
  // `trialEndsAt` alone downgrades a stored-MAX row. Owner ruling: the trial
  // ends on 5 posted videos, not a date, so a past date now resolves NOTHING
  // here — `CreditEffectivePlanUser` carries no post count, `needsTrialDecision`
  // reads the absent count as 0 (< 5) and stays false, and the row falls
  // through to the stored plan unchanged. The 135-of-139 population this used
  // to protect is now protected by `canCreatePost`'s `countTrialPostBudgetUsed`
  // read (lib/plan.ts), which DOES have a real count.
  it("a LAPSED trial keeps MAX — resolveEffectivePlan has no post count, so a date resolves nothing", () => {
    // Registration sets plan="MAX" and never auto-downgrades. With no count on
    // this shape, a past trialEndsAt alone can no longer end the trial.
    expect(
      resolveEffectivePlan(
        {
          plan: "MAX",
          trialEndsAt: PAST,
          stripeSubscriptionId: null,
          trialDecisionMade: false,
        },
        NOW,
      ),
    ).toBe("MAX");
  });

  it("a declined FREE user stays FREE even with a FUTURE trialEndsAt — decision, not date", () => {
    expect(
      resolveEffectivePlan(
        {
          plan: "FREE",
          trialEndsAt: FUTURE,
          stripeSubscriptionId: null,
          trialDecisionMade: true,
        },
        NOW,
      ),
    ).toBe("FREE");
  });

  it("an EXISTING trial with a PAST date still resolves MAX — videos left, not a clock", () => {
    expect(
      resolveEffectivePlan(
        {
          plan: "FREE",
          trialEndsAt: PAST,
          stripeSubscriptionId: null,
          trialDecisionMade: false,
        },
        NOW,
      ),
    ).toBe("MAX");
  });

  it("five posted videos resolve to FREE even when trialEndsAt is still future", () => {
    expect(
      resolveEffectivePlan(
        {
          plan: "MAX",
          trialEndsAt: FUTURE,
          stripeSubscriptionId: null,
          trialDecisionMade: false,
          trialPostsPublished: 5,
        },
        NOW,
      ),
    ).toBe("FREE");
  });

  it("an ACTIVE trial resolves to MAX regardless of the stored column", () => {
    expect(
      resolveEffectivePlan(
        {
          plan: "FREE",
          trialEndsAt: FUTURE,
          stripeSubscriptionId: null,
          trialDecisionMade: false,
        },
        NOW,
      ),
    ).toBe("MAX");
  });

  it("a real paid subscription is never trial-downgraded", () => {
    expect(
      resolveEffectivePlan(
        {
          plan: "PRO",
          trialEndsAt: PAST,
          stripeSubscriptionId: "sub_live_1",
          trialDecisionMade: false,
        },
        NOW,
      ),
    ).toBe("PRO");
  });

  it("ADMIN passes through untouched — the operator tier is never trial-gated", () => {
    expect(
      resolveEffectivePlan(
        { plan: "ADMIN", trialEndsAt: PAST, stripeSubscriptionId: null, trialDecisionMade: false },
        NOW,
      ),
    ).toBe("ADMIN");
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "a residual ULTRA row is NOT
  // trial-exempt — it folds to MAX and then obeys the trial rule", which
  // asserted that a lapsed, undecided, unsubscribed ULTRA row resolves to
  // FREE on the date alone. Owner ruling: the trial ends on 5 posted videos,
  // not a date. `resolveEffectivePlan` narrows ULTRA to MAX exactly as before
  // (spec Q17's behaviour change stands — ULTRA no longer short-circuits ahead
  // of the trial branch), but `CreditEffectivePlanUser` carries no post count,
  // so the trial branch it now "obeys" can never fire from a date alone: both
  // the bare-null-subscription row and the admin-override-sentinel row keep
  // MAX. Coverage for a spent budget actually ending an ULTRA-turned-MAX trial
  // lives where a real count exists — `lib/plan.ts#canCreatePost`.
  it("a residual ULTRA row folds to MAX regardless of trial date — no post count means the trial rule never fires from a date", () => {
    const lapsed = { trialEndsAt: PAST, trialDecisionMade: false } as const;
    expect(
      resolveEffectivePlan({ plan: "ULTRA", ...lapsed, stripeSubscriptionId: null }, NOW),
    ).toBe("MAX");
    expect(
      resolveEffectivePlan(
        { plan: "ULTRA", ...lapsed, stripeSubscriptionId: "admin-override" },
        NOW,
      ),
    ).toBe("MAX");
  });
});

describe("MIRROR FIDELITY — an ABSENT trialEndsAt behaves like a null one", () => {
  /**
   * The original is `isTrialActive` (lib/plan.ts:123-127), whose body is
   * `if (!trialEndsAt) return false`. This mirror used `!== null`, which agrees
   * with it on every value the TYPE admits and CRASHES on an absent field where
   * the original returns false.
   *
   * That divergence was invisible until `loadEffectivePlan` started being
   * reached from the credit seam in `PATCH /api/posts/[id]`: a caller handing
   * over a partially-selected user turned a plan read into a 500 on the
   * promotion path. The differential matrix above cannot catch it, because it
   * constructs TYPED inputs and `Date | null` has no third case — so the claim
   * needs its own test, stated at the untyped boundary the crash came from.
   */
  const partial = { plan: "FREE", stripeSubscriptionId: null, trialDecisionMade: false };

  it("does not throw when the field was never selected", () => {
    expect(() =>
      resolveEffectivePlan(partial as unknown as CreditEffectivePlanUser, NOW),
    ).not.toThrow();
  });

  it("reads as NO TRIAL, exactly as `isTrialActive` does", () => {
    expect(resolveEffectivePlan(partial as unknown as CreditEffectivePlanUser, NOW)).toBe("FREE");
    // Same answer as the well-formed `null` spelling of the same fact.
    expect(
      resolveEffectivePlan({ ...partial, trialEndsAt: null } as CreditEffectivePlanUser, NOW),
    ).toBe("FREE");
  });

  it("still resolves a REAL active trial to MAX — the fix is not a blanket false", () => {
    expect(
      resolveEffectivePlan(
        { plan: "FREE", trialEndsAt: FUTURE, stripeSubscriptionId: null, trialDecisionMade: false },
        NOW,
      ),
    ).toBe("MAX");
  });
});
