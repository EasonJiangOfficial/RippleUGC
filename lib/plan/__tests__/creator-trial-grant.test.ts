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
// PAST/FUTURE anchor to the REAL wall clock (Date.now()), NOT the fixed `NOW`
// above. effectivePlan() -> isTrialActive() compares trialEndsAt against
// Date.now() directly (lib/plan.ts), so anchoring these to a fixed date is a
// calendar time-bomb: once real time passes NOW + TEN_DAYS, "clearly active"
// silently becomes past and the GAP-CASE/no-op tests flip. Deriving from
// Date.now() at test-run time keeps PAST/FUTURE correct forever. NOW itself
// stays a fixed literal because it only feeds the exact-trialEndsAt-output
// equality assertions (now + TRIAL_DURATION_MS), which need a stable value,
// not a real-clock relation.
const PAST = new Date(Date.now() - TEN_DAYS); // clearly expired (real clock)
const FUTURE = new Date(Date.now() + TEN_DAYS); // clearly active (real clock)
const REAL_SUB = "sub_realStripe123";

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

describe("decideCreatorTrialGrant — GRANTS a fresh 7-day MAX trial", () => {
  it("downgraded-to-FREE user (decided, expired trial) → grants", () => {
    const d = decideCreatorTrialGrant(
      user({ plan: "FREE", trialDecisionMade: true, trialEndsAt: PAST }),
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

  it("genuine MAX user (decided, no active trial) → no-op", () => {
    const d = decideCreatorTrialGrant(
      user({ plan: "MAX", trialEndsAt: PAST, trialDecisionMade: true }),
      NOW,
    );
    expect(d.grant).toBe(false);
    if (d.grant) throw new Error("expected no grant");
    expect(d.reason).toBe("effective-plan-MAX");
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "THE GAP CASE — stored plan MAX
  // but trial expired + undecided (effective FREE) → grants", in the GRANTS
  // describe above — a lapsed `trialEndsAt` used to resolve `effectivePlan` to
  // FREE via the old date-based `needsTrialDecision`, opening a real gap the
  // directive closed. Owner ruling: `needsTrialDecision` now fires only on a
  // SPENT post budget, and `EffectivePlanUser` (this predicate's whole input,
  // same shape `effectivePlan` takes) carries no post count — so a lapsed date
  // alone can no longer flip anyone to FREE here. The stored-MAX, undecided,
  // past-trialEndsAt user resolves to MAX and is correctly a no-op: this gap
  // is now closed BY CONSTRUCTION, not opened, so the test moved out of the
  // GRANTS describe and into this one.
  it("a stored-MAX, undecided user with a lapsed trialEndsAt still resolves MAX — the gap is closed, not opened", () => {
    const d = decideCreatorTrialGrant(
      user({ plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
      NOW,
    );
    expect(d.grant).toBe(false);
    if (d.grant) throw new Error("expected no grant");
    expect(d.reason).toBe("effective-plan-MAX");
  });

  it("a residual ULTRA row → no-op, reported as MAX", () => {
    // Spec Q17 deleted the tier; the column value narrows to MAX at the DB
    // boundary, so this row is caught by the MAX case. Still correctly DENIED a
    // fresh trial — the outcome that matters — but the reason string reflects
    // the tier it actually resolved to, since "ULTRA" is no longer a PlanTier.
    const d = decideCreatorTrialGrant(user({ plan: "ULTRA" }), NOW);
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
