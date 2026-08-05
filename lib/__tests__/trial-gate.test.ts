/**
 * Tests for the trial-end forced pricing decision gate (lib/trial-gate.ts).
 *
 * The rule: a user who has used up EITHER half of the trial — its 5 free videos
 * or its 7 days — and who has not yet made a pricing decision must be gated to
 * /pricing/decide. The trial is never auto-downgraded — gating keys off the
 * trial budgets + decision flag, not the `plan` value (an expired trial keeps
 * plan: "MAX").
 */
import { describe, it, expect } from "vitest";
import {
  needsTrialDecision,
  TRIAL_FREE_POSTS,
  type TrialGateUser,
} from "@/lib/trial-gate";

const NOW = new Date("2026-05-21T12:00:00Z");
const PAST = new Date("2026-05-14T12:00:00Z"); // 7 days ago — trial expired
const FUTURE = new Date("2026-05-28T12:00:00Z"); // 7 days out — trial active

function user(overrides: Partial<TrialGateUser> = {}): TrialGateUser {
  return {
    plan: "MAX",
    stripeSubscriptionId: null,
    trialEndsAt: PAST,
    trialDecisionMade: false,
    trialPostsUsed: 0,
    ...overrides,
  };
}

/** An ACTIVE trial (days left), so only the POST COUNT can fire the gate. */
function trialing(overrides: Partial<TrialGateUser> = {}): TrialGateUser {
  return user({ trialEndsAt: FUTURE, ...overrides });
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

describe("needsTrialDecision — the POST-COUNT trigger (5 free videos)", () => {
  it("the trial budget is 5 posts", () => {
    // Pinned: the credit grant is derived from this number, and the decide page
    // tells the creator they used "5". Changing it is a product decision.
    expect(TRIAL_FREE_POSTS).toBe(5);
  });

  it("does NOT gate at 4 posts — one video still free", () => {
    expect(needsTrialDecision(trialing({ trialPostsUsed: 4 }), NOW)).toBe(false);
  });

  it("GATES at exactly 5 posts — the budget is spent", () => {
    expect(needsTrialDecision(trialing({ trialPostsUsed: 5 }), NOW)).toBe(true);
  });

  it("GATES at 6 posts — the boundary is >=, not ===", () => {
    // A racing double-post can land the counter past the cap; `> 5` would let
    // such an account post free forever.
    expect(needsTrialDecision(trialing({ trialPostsUsed: 6 }), NOW)).toBe(true);
  });

  it("gates a trial with SIX DAYS LEFT once the 5 videos are used", () => {
    // The whole point of the usage trigger: time remaining is irrelevant.
    const u = trialing({ trialPostsUsed: TRIAL_FREE_POSTS });
    expect(u.trialEndsAt!.getTime()).toBeGreaterThan(NOW.getTime());
    expect(needsTrialDecision(u, NOW)).toBe(true);
  });

  it("treats an ABSENT trialPostsUsed as 0 (caller did not select the column)", () => {
    // The field is optional so the many callers that do not select it keep
    // today's date-only behaviour instead of failing to compile.
    const { trialPostsUsed: _omitted, ...noCount } = trialing();
    expect(needsTrialDecision(noCount as TrialGateUser, NOW)).toBe(false);
  });

  it("treats a NULL trialPostsUsed as 0", () => {
    expect(needsTrialDecision(trialing({ trialPostsUsed: null }), NOW)).toBe(false);
  });

  it("never gates a PAYING subscriber, however many posts they have made", () => {
    expect(
      needsTrialDecision(
        trialing({ trialPostsUsed: 500, stripeSubscriptionId: "sub_12345" }),
        NOW,
      ),
    ).toBe(false);
  });

  it("never gates an ADMIN, however many posts they have made", () => {
    expect(
      needsTrialDecision(trialing({ plan: "ADMIN", trialPostsUsed: 500 }), NOW),
    ).toBe(false);
  });

  it("never gates a user who already decided, however many posts they have made", () => {
    expect(
      needsTrialDecision(
        trialing({ trialPostsUsed: 500, trialDecisionMade: true }),
        NOW,
      ),
    ).toBe(false);
  });

  it("never gates an account that never had a trial (coaching seat), however many posts", () => {
    // `trialEndsAt: null` is checked BEFORE the count — a seat with no trial has
    // no trial budget to exhaust.
    expect(
      needsTrialDecision(
        user({ plan: "FREE", trialEndsAt: null, trialPostsUsed: 500 }),
        NOW,
      ),
    ).toBe(false);
  });
});

describe("needsTrialDecision — the two triggers are INDEPENDENT", () => {
  it("the DATE still gates an idle account that posted nothing", () => {
    // The regression this pins: replacing the date trigger with the count would
    // let a signup that never posts sit on MAX forever.
    expect(needsTrialDecision(user({ trialPostsUsed: 0 }), NOW)).toBe(true);
  });

  it("whichever budget runs out FIRST wins — both spent still gates", () => {
    expect(needsTrialDecision(user({ trialPostsUsed: 5 }), NOW)).toBe(true);
  });

  it("neither spent → no gate", () => {
    expect(needsTrialDecision(trialing({ trialPostsUsed: 0 }), NOW)).toBe(false);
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
