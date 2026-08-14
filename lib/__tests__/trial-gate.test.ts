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
  isTrialFunded,
  needsFreePlanUpgrade,
  needsTrialDecision,
  TRIAL_FREE_EDITS,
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
    trialPostsPublished: 0,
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
    expect(needsTrialDecision(trialing({ trialPostsPublished: 4 }), NOW)).toBe(false);
  });

  it("GATES at exactly 5 posts — the budget is spent", () => {
    expect(needsTrialDecision(trialing({ trialPostsPublished: 5 }), NOW)).toBe(true);
  });

  it("GATES at 6 posts — the boundary is >=, not ===", () => {
    // A racing double-post can land the counter past the cap; `> 5` would let
    // such an account post free forever.
    expect(needsTrialDecision(trialing({ trialPostsPublished: 6 }), NOW)).toBe(true);
  });

  it("gates a trial with SIX DAYS LEFT once the 5 videos are used", () => {
    // The whole point of the usage trigger: time remaining is irrelevant.
    const u = trialing({ trialPostsPublished: TRIAL_FREE_POSTS });
    expect(u.trialEndsAt!.getTime()).toBeGreaterThan(NOW.getTime());
    expect(needsTrialDecision(u, NOW)).toBe(true);
  });

  it("treats an ABSENT trialPostsPublished as 0 (caller did not select the column)", () => {
    // The field is optional so the many callers that do not select it keep
    // today's date-only behaviour instead of failing to compile.
    const { trialPostsPublished: _omitted, ...noCount } = trialing();
    expect(needsTrialDecision(noCount as TrialGateUser, NOW)).toBe(false);
  });

  it("treats a NULL trialPostsPublished as 0", () => {
    expect(needsTrialDecision(trialing({ trialPostsPublished: null }), NOW)).toBe(false);
  });

  it("never gates a PAYING subscriber, however many posts they have made", () => {
    expect(
      needsTrialDecision(
        trialing({ trialPostsPublished: 500, stripeSubscriptionId: "sub_12345" }),
        NOW,
      ),
    ).toBe(false);
  });

  it("never gates an ADMIN, however many posts they have made", () => {
    expect(
      needsTrialDecision(trialing({ plan: "ADMIN", trialPostsPublished: 500 }), NOW),
    ).toBe(false);
  });

  it("never gates a user who already decided, however many posts they have made", () => {
    expect(
      needsTrialDecision(
        trialing({ trialPostsPublished: 500, trialDecisionMade: true }),
        NOW,
      ),
    ).toBe(false);
  });

  it("never gates an account that never had a trial (coaching seat), however many posts", () => {
    // `trialEndsAt: null` is checked BEFORE the count — a seat with no trial has
    // no trial budget to exhaust.
    expect(
      needsTrialDecision(
        user({ plan: "FREE", trialEndsAt: null, trialPostsPublished: 500 }),
        NOW,
      ),
    ).toBe(false);
  });
});

describe("needsTrialDecision — the two triggers are INDEPENDENT", () => {
  it("the DATE still gates an idle account that posted nothing", () => {
    // The regression this pins: replacing the date trigger with the count would
    // let a signup that never posts sit on MAX forever.
    expect(needsTrialDecision(user({ trialPostsPublished: 0 }), NOW)).toBe(true);
  });

  it("whichever budget runs out FIRST wins — both spent still gates", () => {
    expect(needsTrialDecision(user({ trialPostsPublished: 5 }), NOW)).toBe(true);
  });

  it("neither spent → no gate", () => {
    expect(needsTrialDecision(trialing({ trialPostsPublished: 0 }), NOW)).toBe(false);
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

// ═══════════════════════════════════════════════════════════════════════════
// isTrialFunded — "is this account running on RIPPLE'S money right now?"
// ═══════════════════════════════════════════════════════════════════════════
//
// A DIFFERENT question from `needsTrialDecision`, which asks whether the trial
// is OVER. This one decides who the owner is SUBSIDISING, and it is what the
// nightly cycle driver reads to grant the trial allotment instead of a paid
// month, and what the editing marketplace reads to cap the 5 subsidised edits.
// Getting it wrong in the permissive direction costs $3.50 a job; getting it
// wrong in the strict direction blocks a paying customer, which is worse.
describe("isTrialFunded — TRUE only while Ripple is paying", () => {
  const funded = { stripeSubscriptionId: null, trialEndsAt: FUTURE };

  it("an active trial with no subscription is trial-funded", () => {
    expect(isTrialFunded(funded, NOW)).toBe(true);
  });

  it("an EXPIRED trial is not — there is nothing left to fund", () => {
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: PAST }, NOW),
    ).toBe(false);
  });

  it("the boundary instant is NOT funded (same `<=` sense as the gate)", () => {
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: NOW }, NOW),
    ).toBe(false);
  });

  it("no trial date at all is not — an operator-provisioned seat is not a trial", () => {
    // lib/team/provision.ts writes exactly this shape: stored MAX, no trial.
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: null }, NOW),
    ).toBe(false);
  });
});

describe("isTrialFunded — ANY subscription id means committed, not trialing", () => {
  it("a real sub_ id is not trial-funded even mid-trial", () => {
    // ⚠️ THE FALSE POSITIVE THAT WOULD HURT MOST. Converting mid-trial does NOT
    // clear `trialEndsAt` (only `deactivatePro` does), so a paying subscriber
    // routinely carries a future trial date for days. A date-only rule would
    // cut their monthly allotment to the trial's 25 and cap their editing at 5.
    expect(
      isTrialFunded(
        { stripeSubscriptionId: "sub_live_123", trialEndsAt: FUTURE },
        NOW,
      ),
    ).toBe(false);
  });

  it("the admin-override sentinel is not trial-funded", () => {
    expect(
      isTrialFunded(
        { stripeSubscriptionId: "admin-override", trialEndsAt: FUTURE },
        NOW,
      ),
    ).toBe(false);
  });

  it("the dual-account-max sentinel is not trial-funded either", () => {
    // Truthiness, not a `sub_` prefix test — the same rule `needsTrialDecision`
    // applies two functions up. A comped seat is a deliberate decision.
    expect(
      isTrialFunded(
        { stripeSubscriptionId: "dual-account-max", trialEndsAt: FUTURE },
        NOW,
      ),
    ).toBe(false);
  });
});

describe("isTrialFunded — trialDecisionMade is DELIBERATELY not read", () => {
  it("a creator who downgraded to FREE mid-trial is STILL on Ripple's money", () => {
    // POST /api/pricing/decision/free sets trialDecisionMade = true and leaves
    // `trialEndsAt` alone, so `resolveEffectivePlan` keeps returning MAX for the
    // rest of the window. Reading the decision flag here would exempt precisely
    // the cohort that has already said it will never pay — the one most worth
    // metering. `isTrialFunded` takes no such field, so this is asserted as
    // behaviour: same inputs, same answer, decision or not.
    expect(isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: FUTURE }, NOW)).toBe(
      true,
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// needsFreePlanUpgrade — V2: the free plan was retired (owner, 2026-08-11)
// ═══════════════════════════════════════════════════════════════════════════
//
// Unconditional, UNLIKE needsTrialDecision: a made trial decision does NOT
// exempt a genuinely-stored-FREE creator. The one thing it must still respect
// is the coaching-account carve-out, because that population is documented
// (lib/team/provision.ts) to "never consume or require a plan tier".
//
// ⚠️ THE CARVE-OUT KEYS ON `isCoachingAccount`, NOT ON `trialEndsAt === null`.
// The date used to stand in for the column, and it exempted the wrong people:
// `deactivatePro` (a CANCELLED EX-CUSTOMER) and the anti-recycle guard in
// lib/connected-account/trial-fingerprint.ts (a CAUGHT TRIAL-RECYCLER) BOTH
// write `{ plan: "FREE", trialEndsAt: null }`, so those two cohorts were the
// only FREE creators in the product that never met the upgrade wall.
describe("needsFreePlanUpgrade — gate fires", () => {
  it("gates a stored-FREE creator who already made a trial decision", () => {
    // The population this predicate exists for: declined-trial / legacy FREE
    // rows that `needsTrialDecision` alone would never re-gate again.
    expect(
      needsFreePlanUpgrade({ plan: "FREE", isCoachingAccount: false }),
    ).toBe(true);
  });

  it("gates a cancelled ex-customer — deactivatePro NULLs trialEndsAt", () => {
    expect(
      needsFreePlanUpgrade({ plan: "FREE", isCoachingAccount: false }),
    ).toBe(true);
  });

  it("gates a caught trial-recycler — the fingerprint guard NULLs it too", () => {
    expect(
      needsFreePlanUpgrade({ plan: "FREE", isCoachingAccount: false }),
    ).toBe(true);
  });
});

describe("needsFreePlanUpgrade — gate does NOT fire", () => {
  it("never gates a coaching account (the FREE org-side seat)", () => {
    // Pins the exact invariant lib/team/provision.ts documents: the FREE
    // default on a coaching seat must never consume/require a plan tier.
    expect(needsFreePlanUpgrade({ plan: "FREE", isCoachingAccount: true })).toBe(
      false,
    );
  });

  it("does not gate LITE (the V2 migration target for former PRO/MAX)", () => {
    expect(
      needsFreePlanUpgrade({ plan: "LITE", isCoachingAccount: false }),
    ).toBe(false);
  });

  it("does not gate PRO", () => {
    expect(
      needsFreePlanUpgrade({ plan: "PRO", isCoachingAccount: false }),
    ).toBe(false);
  });

  it("does not gate MAX (still mid-trial or a real subscriber)", () => {
    expect(
      needsFreePlanUpgrade({ plan: "MAX", isCoachingAccount: false }),
    ).toBe(false);
  });

  it("does not gate ADMIN — admin plans stay admin (owner, verbatim)", () => {
    expect(
      needsFreePlanUpgrade({ plan: "ADMIN", isCoachingAccount: false }),
    ).toBe(false);
    expect(
      needsFreePlanUpgrade({ plan: "ADMIN", isCoachingAccount: true }),
    ).toBe(false);
  });
});

describe("TRIAL_FREE_EDITS — the SUBSIDISED quantity", () => {
  it("is 5, matching the owner's sentence", () => {
    expect(TRIAL_FREE_EDITS).toBe(5);
  });

  it("is a SEPARATE constant from the post budget, even though both are 5", () => {
    // ⚠️ MUTATION SENTINEL against re-collapsing them. They are the same NUMBER
    // and not the same FACT: posting is covered by the owner's partnership and
    // costs nothing, while each edit accrues real cash to a human editor. A
    // future re-pricing of the free-post budget must not silently move the
    // amount of money the owner subsidises, so the two must stay nameable
    // apart. This asserts BOTH names resolve, which is what a collapse breaks.
    expect(TRIAL_FREE_EDITS).toBe(5);
    expect(TRIAL_FREE_POSTS).toBe(5);
  });
});
