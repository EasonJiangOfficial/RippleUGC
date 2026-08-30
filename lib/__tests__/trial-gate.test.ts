/**
 * Tests for the trial-end forced pricing decision gate (lib/trial-gate.ts).
 *
 * The rule: a user whose 7-day trial has expired and who has not yet made a
 * pricing decision must be gated to /pricing/decide. The trial is never
 * auto-downgraded — gating keys off the trial dates + decision flag, not the
 * `plan` value (an expired trial keeps plan: "MAX").
 */
import { describe, it, expect } from "vitest";
import { needsTrialDecision, type TrialGateUser } from "@/lib/trial-gate";

const NOW = new Date("2026-05-21T12:00:00Z");
const PAST = new Date("2026-05-14T12:00:00Z"); // 7 days ago — trial expired
const FUTURE = new Date("2026-05-28T12:00:00Z"); // 7 days out — trial active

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
  it("gates an expired-trial user who has not decided (plan still MAX)", () => {
    expect(needsTrialDecision(user(), NOW)).toBe(true);
  });

  it("gates an expired-trial user even if their plan reads FREE", () => {
    // Defensive: keying off plan would miss this; the rule keys off dates.
    expect(needsTrialDecision(user({ plan: "FREE" }), NOW)).toBe(true);
  });

  it("gates exactly at the moment the trial ends", () => {
    expect(needsTrialDecision(user({ trialEndsAt: NOW }), NOW)).toBe(true);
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
  it("a made decision overrides an expired trial", () => {
    const decided = user({ trialEndsAt: PAST, trialDecisionMade: true });
    expect(needsTrialDecision(decided, NOW)).toBe(false);
  });

  it("a subscription overrides a not-yet-made decision", () => {
    const subbed = user({
      trialEndsAt: PAST,
      trialDecisionMade: false,
      stripeSubscriptionId: "sub_paid",
    });
    expect(needsTrialDecision(subbed, NOW)).toBe(false);
  });
});
