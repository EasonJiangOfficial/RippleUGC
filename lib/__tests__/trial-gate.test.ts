/**
 * Tests for the trial-end forced pricing decision gate (lib/trial-gate.ts).
 *
 * The rule: a user who has POSTED ALL FIVE of their free videos and has not yet
 * made a pricing decision must be gated to /pricing/decide. The trial is never
 * auto-downgraded — gating keys off the post budget + decision flag, not the
 * `plan` value (a spent trial keeps plan: "MAX").
 *
 * ⚠️ UPDATED FOR THE OWNER RULING (2026-08-15): *"for trial contradctions fix
 * them it should be 5 free psots"*. These cases used to fire on
 * `trialEndsAt <= now`. There is no clock; `trialEndsAt` is only the MARKER
 * that an account HAS a trial, so the fixtures that mean "the trial is over"
 * now carry a spent budget rather than only a past date.
 */
import { describe, it, expect } from "vitest";
import { needsTrialDecision, type TrialGateUser } from "@/lib/trial-gate";

const NOW = new Date("2026-05-21T12:00:00Z");
const PAST = new Date("2026-05-14T12:00:00Z"); // a past MARKER, not an expiry
const FUTURE = new Date("2026-05-28T12:00:00Z"); // a future MARKER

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


function user(overrides: Partial<TrialGateUser> = {}): TrialGateUser {
  return {
    plan: "MAX",
    stripeSubscriptionId: null,
    trialEndsAt: PAST,
    trialDecisionMade: false,
    ...overrides,
  };
}

describe("needsTrialDecision — gate fires", () => {
  it("gates a user who has posted all five free videos and has not decided (plan still MAX)", () => {
    expect(needsTrialDecision(user({ scheduledPosts: SPENT }), NOW)).toBe(true);
  });

  it("gates a spent-budget user even if their plan reads FREE", () => {
    // Defensive: keying off plan would miss this; the rule keys off the budget.
    expect(
      needsTrialDecision(user({ plan: "FREE", scheduledPosts: SPENT }), NOW),
    ).toBe(true);
  });

  it("gates on the FIFTH video, not the sixth", () => {
    expect(
      needsTrialDecision(user({ scheduledPosts: SPENT.slice(0, 4) }), NOW),
    ).toBe(false);
    expect(needsTrialDecision(user({ scheduledPosts: SPENT }), NOW)).toBe(true);
  });
});

describe("needsTrialDecision — gate does NOT fire", () => {
  it("does not gate a user whose trial is still active", () => {
    expect(needsTrialDecision(user({ trialEndsAt: FUTURE }), NOW)).toBe(false);
  });

  it("does not gate a user who has already made a decision", () => {
    expect(
      needsTrialDecision(user({ trialDecisionMade: true }), NOW),
    ).toBe(false);
  });

  it("does not gate a paying subscriber (real sub_ id)", () => {
    expect(
      needsTrialDecision(
        user({ stripeSubscriptionId: "sub_12345" }),
        NOW,
      ),
    ).toBe(false);
  });

  it("does not gate an admin-override account", () => {
    expect(
      needsTrialDecision(
        user({ stripeSubscriptionId: "admin-override" }),
        NOW,
      ),
    ).toBe(false);
  });

  it("does not gate an ADMIN-plan user", () => {
    expect(needsTrialDecision(user({ plan: "ADMIN" }), NOW)).toBe(false);
  });

  it("does not gate a user with no trial date at all", () => {
    expect(needsTrialDecision(user({ trialEndsAt: null }), NOW)).toBe(false);
  });

  it("never gates a coaching account (team-invite provisioned: FREE plan, no trial, no subscription)", () => {
    // lib/team/provision.ts creates coaching accounts with the FREE default
    // and NO trialEndsAt — this pins that such an account can never be
    // trial-gated, so a coach-only login always reaches the org workspace.
    const coachingAccount: TrialGateUser = {
      plan: "FREE",
      stripeSubscriptionId: null,
      trialEndsAt: null,
      trialDecisionMade: false,
    };
    expect(needsTrialDecision(coachingAccount, NOW)).toBe(false);
  });
});

describe("needsTrialDecision — decision precedence", () => {
  it("a made decision overrides a spent trial", () => {
    const decided = user({ scheduledPosts: SPENT, trialDecisionMade: true });
    expect(needsTrialDecision(decided, NOW)).toBe(false);
  });

  it("a subscription overrides a not-yet-made decision", () => {
    const subbed = user({
      scheduledPosts: SPENT,
      trialDecisionMade: false,
      stripeSubscriptionId: "sub_paid",
    });
    expect(needsTrialDecision(subbed, NOW)).toBe(false);
  });
});
