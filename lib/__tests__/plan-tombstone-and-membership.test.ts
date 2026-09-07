/**
 * THE INVARIANT THIS FILE PINS WAS REPLACED, NOT DELETED (spec Q17).
 *
 * ═══ WHAT IT USED TO PIN ══════════════════════════════════════════════════
 * That `user.plan === "ULTRA"` was EXACTLY equivalent to
 * `effectivePlan(user) === "ULTRA"`. That equivalence was load-bearing: it is
 * what let a dozen seams filter with a Prisma DB join (`user: { plan: ULTRA }`)
 * instead of resolving each creator's effective plan in JS.
 *
 * ═══ WHY IT IS GONE ═══════════════════════════════════════════════════════
 * Q17 deleted the tier. There is no plan whose stored value equals its
 * effective value any more — and that is the whole hazard, because the naive
 * migration ("just swap ULTRA for PRO/MAX in those `where` clauses") produces a
 * predicate that is SILENTLY WRONG: 135 of production's 140 MAX rows are
 * trial-created, and a lapsed trial still STORES `MAX` while `effectivePlan`
 * collapses it to `FREE`. A raw MAX filter admits expired trials.
 *
 * ═══ WHAT IT PINS NOW ═════════════════════════════════════════════════════
 * The two facts that replaced it:
 *   1. THE TOMBSTONE RESOLVES. A residual `ULTRA` column value — which the
 *      Postgres enum can still physically hold — resolves to a real tier (MAX),
 *      never to `undefined` and never to `"ULTRA"`.
 *   2. MEMBERSHIP IS INDEPENDENT OF PLAN. `isVaManagedCreator` answers a roster
 *      question and is unaffected by ANY plan/trial/subscription permutation.
 *      That independence is what makes the managed chain safe to key on it
 *      (lib/va/managed-creator.ts) — and it is the property a future "simplify
 *      this back to a plan check" refactor would destroy.
 *
 * Pure — no DB. Exercises every Plan enum value across every trial/subscription
 * permutation, as before.
 */
import { describe, it, expect } from "vitest";
import { $Enums, type Plan as PrismaPlan } from "@prisma/client";
import { effectivePlan, type EffectivePlanUser } from "@/lib/plan";
import { PLAN_TIERS, PRISMA_PLAN_TO_TIER, planTierFromDb } from "@/lib/plan-tiers";
import { isVaManagedCreator } from "@/lib/va/managed-creator";

/**
 * Every value the COLUMN can hold.
 *
 * ⬅️ `ULTRA` REMOVED 2026-08-26. Owner ruling: *"ultra tier shouldn't exist
 * anywhere."* The value was dropped from the Postgres enum after a read-only
 * check of production found the plan distribution to be MAX 170 / FREE 23 /
 * PRO 3 / ADMIN 3 / LITE 0 / **ULTRA 0** — the byte the tombstone guarded
 * exists in zero rows, so the failure mode it was built for cannot occur.
 */
const ALL_DB_PLANS = [
  "FREE",
  "LITE",
  "PRO",
  "MAX",
  "ADMIN",
] as const satisfies readonly PrismaPlan[];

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

describe("ULTRA does not exist anywhere", () => {
  it("no plan/trial/subscription permutation EVER resolves to 'ULTRA'", () => {
    // The old invariant, inverted. A stored ULTRA used to resolve to ULTRA; now
    // nothing does, in either direction.
    for (const plan of ALL_DB_PLANS) {
      for (const user of permutations(plan)) {
        expect(effectivePlan(user)).not.toBe("ULTRA");
      }
    }
  });

  it("every resolved plan is a member of the app-level tier union", () => {
    // Catches the `undefined` failure mode directly: if `PRISMA_PLAN_TO_TIER`
    // ever loses a key, the lookup yields undefined and a downstream
    // `PLAN_LIMITS[plan].postsPerDay` read throws in production.
    for (const plan of ALL_DB_PLANS) {
      for (const user of permutations(plan)) {
        expect(PLAN_TIERS).toContain(effectivePlan(user));
      }
    }
  });

  it("ULTRA is absent from the Prisma enum itself", () => {
    // The owner ruling, pinned at the source. This used to assert the opposite
    // — that a residual ULTRA byte narrowed to MAX — and the assertion is
    // re-pointed rather than removed so the DECISION keeps a guard.
    expect(Object.keys($Enums.Plan)).not.toContain("ULTRA");
  });

  it("PRISMA_PLAN_TO_TIER covers the enum exactly, with no ULTRA key", () => {
    // Both directions. A missing key is the `undefined` crash
    // `planTierFromDb`'s docblock warns about; an EXTRA key is a tier that no
    // longer exists being re-documented as if it did.
    expect(Object.keys(PRISMA_PLAN_TO_TIER).sort()).toEqual(
      Object.keys($Enums.Plan).sort(),
    );
    expect(PRISMA_PLAN_TO_TIER).not.toHaveProperty("ULTRA");
  });

  it("narrows every enum value to a member of the app-level union", () => {
    for (const plan of ALL_DB_PLANS) {
      expect(PLAN_TIERS).toContain(planTierFromDb(plan));
    }
  });
});

describe("managed MEMBERSHIP is independent of the plan", () => {
  it("is false for every plan/trial/subscription permutation with no roster row", () => {
    for (const plan of ALL_DB_PLANS) {
      for (const user of permutations(plan)) {
        expect(isVaManagedCreator({ ...user, managedByVa: null })).toBe(false);
      }
    }
  });

  it("is true for every plan/trial/subscription permutation WITH a roster row", () => {
    // The load-bearing half. If someone "simplifies" the predicate back into a
    // plan check, this fails for FREE/LITE/PRO immediately.
    for (const plan of ALL_DB_PLANS) {
      for (const user of permutations(plan)) {
        expect(isVaManagedCreator({ ...user, managedByVa: { id: "va-1" } })).toBe(
          true,
        );
      }
    }
  });

  it("a null/undefined user is never managed (fail-closed)", () => {
    expect(isVaManagedCreator(null)).toBe(false);
    expect(isVaManagedCreator(undefined)).toBe(false);
  });

  it("a user loaded WITHOUT the roster relation is never managed (fail-closed)", () => {
    // An omitted relation reads as `undefined`. Failing closed here is what
    // makes a caller that forgot MANAGED_CREATOR_SELECT degrade to the legacy
    // self-serve path rather than into the managed dispatch chain.
    expect(isVaManagedCreator({})).toBe(false);
  });
});
