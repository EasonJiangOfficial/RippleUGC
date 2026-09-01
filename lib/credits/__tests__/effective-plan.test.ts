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

// Every plan the DB column can hold.
//
// ⬅️ `ULTRA` REMOVED 2026-08-26. Owner ruling: *"ultra tier shouldn't exist
// anywhere."* The label was dropped from the Prisma enum after production was
// checked read-only and held ZERO ULTRA rows, so it is no longer an input this
// mirror can be handed.
const ALL_PLANS: readonly Plan[] = ["FREE", "LITE", "PRO", "MAX", "ADMIN"];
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
  // ⚠️ INVERTED TWICE, NEVER DELETED. Original: "a LAPSED trial resolves to
  // FREE even though the column still says MAX". 2026-08-15 flipped it to "a
  // date resolves nothing". 2026-08-31 it is back, by *"When I said there was no clock, I didn't think about the
  // system enough back then. Override that and implement the seven-day trial
  // thing again"* (owner, 2026-08-31, overriding his own 2026-08-15 ruling).
  //
  // ⚠️ THIS IS THE MIRROR THE BILLING SEAM READS. `CreditEffectivePlanUser`
  // carries no post count, so between 08-15 and 08-31 this shape could not end
  // a trial AT ALL — the count was always absent and the date was ignored. The
  // clock is the one bound this shape CAN evaluate, which makes it the only
  // thing standing between a lapsed row and MAX-tier billing treatment here.
  it("a LAPSED trial resolves FREE even though the column still says MAX", () => {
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
    ).toBe("FREE");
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

  // ⚠️ INVERTED, NOT DELETED (2026-08-31), same override as above.
  it("an EXISTING trial with a PAST date resolves FREE — the seven days ended it", () => {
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
    ).toBe("FREE");
    // …and inside the window it is still MAX, which is what makes the case
    // above about the DATE rather than about the stored FREE column.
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

  // ⚠️ INVERTED 2026-08-31 (later), NOT DELETED. Owner: *"it should be 7 days,
  // theres no 5 posts and the trial is over, the person can use normal api
  // posting, they have enough credits for 5 boosted posts"*.
  it("five posted videos stay MAX while trialEndsAt is still future", () => {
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
    ).toBe("MAX");
    // …and the PAST date resolves FREE at the same count.
    expect(
      resolveEffectivePlan(
        {
          plan: "MAX",
          trialEndsAt: PAST,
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

  // ⚠️ INVERTED TWICE, NEVER DELETED.
  //
  // 2026-08-15: was "a residual ULTRA row is NOT trial-exempt — it folds to MAX
  // and then obeys the trial rule", i.e. a lapsed, undecided, unsubscribed row
  // resolved to FREE on the date alone. Owner ruling: the trial ends on 5
  // posted videos, not a date, and `CreditEffectivePlanUser` carries no post
  // count — so the trial branch can never fire from a date.
  //
  // 2026-08-26: the ULTRA half is gone with the tier (owner: *"ultra tier
  // shouldn't exist anywhere"*). What the case was really pinning survives, on
  // the plan the tombstone used to fold INTO: a lapsed-by-date MAX row keeps
  // MAX, both bare and behind the operator sentinel. Coverage for a spent
  // budget actually ending that trial lives where a real count exists —
  // `lib/plan.ts#canCreatePost`.
  // ⚠️ INVERTED A THIRD TIME (2026-08-31), still never deleted. The date is a
  // bound again, so a bare lapsed MAX row downgrades — while the OPERATOR
  // SENTINEL half is unchanged and is the real content of the case: a comped
  // account is somebody's deliberate decision and no clock may touch it.
  it("a lapsed trial DATE downgrades a bare MAX row, but never a comped one", () => {
    const lapsed = { trialEndsAt: PAST, trialDecisionMade: false } as const;
    expect(
      resolveEffectivePlan({ plan: "MAX", ...lapsed, stripeSubscriptionId: null }, NOW),
    ).toBe("FREE");
    expect(
      resolveEffectivePlan(
        { plan: "MAX", ...lapsed, stripeSubscriptionId: "admin-override" },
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
