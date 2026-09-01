/**
 * Unit tests for `decideCreatorTrialGrant` — the pure first-creator-enable
 * MAX-trial grant decision (owner directive #77).
 *
 * NEGATIVE-HEAVY by design: the grant must fire in exactly the narrow gap case
 * (effective plan FREE, never granted) and be a strict NO-OP everywhere else —
 * active trial, stored/effective MAX, ADMIN, a paying PRO, and any row
 * that was already granted once (the one-shot marker). Each no-op asserts
 * `grant: false` AND that NO trialEndsAt is produced.
 *
 * NOTE ON TIME: the injected `now` governs only the OUTPUT `trialEndsAt`
 * (now + TRIAL_DURATION_MS, exact). The grant DECISION delegates to
 * `effectivePlan`, which reads the real wall clock — so every fixture places
 * `trialEndsAt` days away from real "now", never at the boundary, keeping the
 * decision deterministic.
 */
import { describe, it, expect } from "vitest";
import { decideCreatorTrialGrant } from "../creator-trial-grant";
import type { CreatorTrialGrantUser } from "../creator-trial-grant";
import { TRIAL_DURATION_MS } from "@/lib/stripe";
import type { Plan } from "@/lib/plan";

const NOW = new Date("2026-07-13T12:00:00.000Z");
const TEN_DAYS = 10 * 24 * 60 * 60 * 1000;
// PAST/FUTURE still derive from the real clock so grant OUTPUT (now +
// TRIAL_DURATION_MS) stays exact. `isTrialActive` no longer compares
// trialEndsAt to Date.now() — a past date with no decision is still a trial.
const PAST = new Date(Date.now() - TEN_DAYS); // clearly expired (real clock)
const FUTURE = new Date(Date.now() + TEN_DAYS); // clearly active (real clock)
const REAL_SUB = "sub_realStripe123";

/**
 * A spent trial budget: five settled posts, the shape EFFECTIVE_PLAN_SELECT
 * produces. ⚠️ SINCE THE OWNER RULING (2026-08-15) A PAST `trialEndsAt` NO
 * LONGER ENDS A TRIAL — the trial is five posted videos and `trialEndsAt` is
 * only the marker that one exists. Every fixture below that means "this trial
 * is over" therefore carries this, not just a past date.
 */
const SPENT = Array.from({ length: 5 }, (_, i) => ({
  createdAt: new Date(2026, 0, i + 1),
}));


function user(overrides: Partial<CreatorTrialGrantUser> = {}): CreatorTrialGrantUser {
  return {
    plan: "FREE" as Plan,
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: false,
    creatorTrialGrantedAt: null,
    ...overrides,
  };
}

describe("decideCreatorTrialGrant — GRANTS a fresh MAX trial (5 free posts)", () => {
  it("downgraded-to-FREE user (decided, expired trial) → grants", () => {
    const d = decideCreatorTrialGrant(
      user({ plan: "FREE", trialDecisionMade: true, trialEndsAt: PAST, scheduledPosts: SPENT }),
      NOW,
    );
    expect(d.grant).toBe(true);
    if (!d.grant) throw new Error("expected grant");
    // EXACT trialEndsAt — not merely "some future date".
    expect(d.trialEndsAt.getTime()).toBe(NOW.getTime() + TRIAL_DURATION_MS);
    expect(d.reason).toBe("granted-free-to-max-trial");
  });

  it("recycle-dropped FREE user (plan FREE, trialEndsAt null, decided) → grants", () => {
    const d = decideCreatorTrialGrant(
      user({ plan: "FREE", trialDecisionMade: true, trialEndsAt: null }),
      NOW,
    );
    expect(d.grant).toBe(true);
    if (!d.grant) throw new Error("expected grant");
    expect(d.trialEndsAt.getTime()).toBe(NOW.getTime() + TRIAL_DURATION_MS);
  });

  it("THE GAP CASE — stored plan MAX but trial expired + undecided (effective FREE) → grants", () => {
    // Registration sets plan=MAX; a lapsed, undecided trial resolves to FREE via
    // needsTrialDecision. Keying off STORED plan would wrongly no-op this — the
    // whole point of the directive. Prove we grant.
    const d = decideCreatorTrialGrant(
      user({ plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false, scheduledPosts: SPENT }),
      NOW,
    );
    expect(d.grant).toBe(true);
    if (!d.grant) throw new Error("expected grant");
    expect(d.trialEndsAt.getTime()).toBe(NOW.getTime() + TRIAL_DURATION_MS);
  });

  it("FREE user who never had any trial (trialEndsAt null, undecided) → grants", () => {
    const d = decideCreatorTrialGrant(
      user({ plan: "FREE", trialEndsAt: null, trialDecisionMade: false }),
      NOW,
    );
    expect(d.grant).toBe(true);
  });
});

describe("decideCreatorTrialGrant — NO-OP when already MAX-or-better / active trial", () => {
  it("ACTIVE trial (stored MAX, future trialEndsAt) → no-op, no trialEndsAt produced", () => {
    const d = decideCreatorTrialGrant(
      user({ plan: "MAX", trialEndsAt: FUTURE, trialDecisionMade: false }),
      NOW,
    );
    expect(d.grant).toBe(false);
    expect((d as { trialEndsAt?: unknown }).trialEndsAt).toBeUndefined();
    if (d.grant) throw new Error("expected no grant");
    expect(d.reason).toBe("effective-plan-MAX");
  });

  it("ACTIVE trial on a stored-FREE plan (future trialEndsAt) → no-op", () => {
    // "already has an ACTIVE trial" must be a no-op even if stored plan is FREE.
    const d = decideCreatorTrialGrant(
      user({ plan: "FREE", trialEndsAt: FUTURE, trialDecisionMade: false }),
      NOW,
    );
    expect(d.grant).toBe(false);
    if (d.grant) throw new Error("expected no grant");
    expect(d.reason).toBe("effective-plan-MAX");
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-31). Owner, overriding his own 2026-08-15
  // ruling: *"When I said there was no clock, I didn't think about the system
  // enough back then. Override that and implement the seven-day trial thing
  // again"*. This case asserted that a LAPSED date was "still a trial", so the
  // grant no-op'd. With the clock back the row resolves FREE, and granting is
  // this helper's documented GAP CASE, spelled out in its own docblock: *"a
  // lapsed-trial stored-MAX user whose trial expired + no decision resolves to
  // FREE → GRANT"*. It is one-shot — the same write stamps
  // `creatorTrialGrantedAt` — so it can never re-arm on a second toggle.
  //
  // ⚠️ THIS APPLIES TO A HUMAN ASKING FOR A CREATOR ACCOUNT, NEVER TO A BULK
  // SWEEP. `scripts/migrate-pre-v2-users-to-trial.ts` refuses the same row
  // itself ("already-had-a-trial") so a backfill cannot re-issue trials.
  it("LAPSED trial on stored-FREE → GRANT (the documented gap case)", () => {
    const d = decideCreatorTrialGrant(
      user({ plan: "FREE", trialEndsAt: PAST, trialDecisionMade: false }),
      NOW,
    );
    expect(d.grant).toBe(true);
    if (!d.grant) throw new Error("expected a grant");
    expect(d.reason).toBe("granted-free-to-max-trial");
    expect(d.trialEndsAt.getTime()).toBe(NOW.getTime() + TRIAL_DURATION_MS);
  });

  it("genuine MAX user (decided, no active trial) → no-op", () => {
    const d = decideCreatorTrialGrant(
      user({ plan: "MAX", trialEndsAt: PAST, trialDecisionMade: true }),
      NOW,
    );
    expect(d.grant).toBe(false);
    if (d.grant) throw new Error("expected no grant");
    expect(d.reason).toBe("effective-plan-MAX");
  });

  it("ADMIN user → no-op", () => {
    const d = decideCreatorTrialGrant(user({ plan: "ADMIN" }), NOW);
    expect(d.grant).toBe(false);
    if (d.grant) throw new Error("expected no grant");
    expect(d.reason).toBe("effective-plan-ADMIN");
  });
});

describe("decideCreatorTrialGrant — PRO is a deliberate NO-OP (paid state undisturbed)", () => {
  it("paying PRO subscriber → no-op (never granted MAX)", () => {
    const d = decideCreatorTrialGrant(
      user({ plan: "PRO", stripeSubscriptionId: REAL_SUB, trialEndsAt: null }),
      NOW,
    );
    expect(d.grant).toBe(false);
    expect((d as { trialEndsAt?: unknown }).trialEndsAt).toBeUndefined();
    if (d.grant) throw new Error("expected no grant");
    expect(d.reason).toBe("effective-plan-PRO");
  });

  it("PRO with an expired trial but a real sub → still no-op (sub commits them to PRO)", () => {
    const d = decideCreatorTrialGrant(
      user({
        plan: "PRO",
        stripeSubscriptionId: REAL_SUB,
        trialEndsAt: PAST,
        trialDecisionMade: false,
      }),
      NOW,
    );
    expect(d.grant).toBe(false);
    if (d.grant) throw new Error("expected no grant");
    expect(d.reason).toBe("effective-plan-PRO");
  });
});

describe("decideCreatorTrialGrant — ONE-SHOT: marker set → NEVER re-grant", () => {
  it("marker set + would-be-FREE (downgraded) → no-op (already-granted)", () => {
    const d = decideCreatorTrialGrant(
      user({
        plan: "FREE",
        trialDecisionMade: true,
        trialEndsAt: PAST,
        creatorTrialGrantedAt: PAST,
      }),
      NOW,
    );
    expect(d.grant).toBe(false);
    if (d.grant) throw new Error("expected no grant");
    expect(d.reason).toBe("already-granted");
  });

  it("marker set + the gap case (stored MAX, expired, undecided) → no-op (already-granted)", () => {
    // Even though effective plan is FREE here, the marker short-circuits FIRST —
    // this is the decision-level toggle-cycle guard.
    const d = decideCreatorTrialGrant(
      user({
        plan: "MAX",
        trialEndsAt: PAST,
        trialDecisionMade: false,
        creatorTrialGrantedAt: PAST,
      }),
      NOW,
    );
    expect(d.grant).toBe(false);
    if (d.grant) throw new Error("expected no grant");
    expect(d.reason).toBe("already-granted");
  });
});
