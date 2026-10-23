/**
 * Tests for the trial-end forced pricing decision gate (lib/trial-gate.ts).
 *
 * The rule: a user whose SEVEN DAYS have run out and who has not yet made a
 * pricing decision must be gated to /pricing/decide. The gate works before
 * the plan-status read persists FREE, so it keys off the trial clock and
 * decision flag rather than waiting for the saved plan to change.
 *
 * === THE RULE MOVED TWICE ON 2026-08-31. BOTH ARE RECORDED. ===============
 * 1. SUPERSEDED (2026-08-15): *"for trial contradctions fix them it should be
 *    5 free psots"*. The clock was DELETED; `trialEndsAt` was only a marker.
 * 2. SUPERSEDED (2026-08-31, earlier): *"When I said there was no clock, I
 *    didn't think about the system enough back then. Override that and
 *    implement the seven-day trial thing again"*. The clock came back BESIDE
 *    the post budget, so `isTrialOver` was a disjunction and this file was
 *    rewritten to pin "whichever comes first" (~55 assertions, 73c65aee8).
 * 3. CURRENT (2026-08-31, later): *"shorten this to trial ends in 7 days, also
 *    what do you mean whichever one comes first, it should be 7 days, theres
 *    no 5 posts and the trial is over, the person can use normal api posting,
 *    they have enough credits for 5 boosted posts"*.
 *
 * So the clock is the ONLY bound. Every case revision 2 wrote to prove the
 * count gates is INVERTED here to prove it does not — none is deleted, because
 * "five published videos do NOT end a live trial" is exactly the regression a
 * future reader is most likely to reintroduce. The sweep at the bottom is the
 * real guard: it fails if any second condition is added back.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import {
  isTrialFunded,
  needsFreePlanUpgrade,
  needsTrialDecision,
  unpaidTrialOverAt,
  TRIAL_FREE_EDITS,
  TRIAL_FREE_POSTS,
  type TrialGateUser,
} from "@/lib/trial-gate";
import { effectivePlan } from "@/lib/plan-entitlement";

const NOW = new Date("2026-05-21T12:00:00Z");
const PAST = new Date("2026-05-14T12:00:00Z"); // the seven days are UP
const FUTURE = new Date("2026-05-28T12:00:00Z"); // still inside the seven days

/**
 * A spent trial budget: five settled posts, the shape EFFECTIVE_PLAN_SELECT
 * produces. It is the USAGE bound on its own, which is why every fixture that
 * uses it also carries a FUTURE `trialEndsAt` — otherwise the case would pass
 * on the clock and prove nothing about the count.
 */
const SPENT = Array.from({ length: 5 }, (_, i) => ({
  createdAt: new Date(2026, 0, i + 1),
}));


/**
 * ⚠️ THE DEFAULT `trialEndsAt` IS `FUTURE`, i.e. A LIVE TRIAL (changed
 * 2026-08-31). It was `PAST` while a date ended nothing, so every case in this
 * file inherited an expired clock harmlessly. With the clock back that default
 * would end the trial in the base fixture and make every USAGE case below pass
 * for the wrong reason — a vacuous suite is worse than a failing one. Cases
 * that want an expired clock say so with {@link expired}.
 */
function user(overrides: Partial<TrialGateUser> = {}): TrialGateUser {
  return {
    plan: "MAX",
    stripeSubscriptionId: null,
    trialEndsAt: FUTURE,
    trialDecisionMade: false,
    // ⛔ NO `trialPostsPublished: 0` DEFAULT. It is the PRE-COMPUTED form of the
    // budget and it SHORT-CIRCUITS `scheduledPosts` (see `budgetSpent`), so
    // baking a zero in here made every rows-based case below read "nothing
    // spent" and the gate never fire. Cases that want the pre-computed form
    // pass it explicitly; cases that want the real derivation pass rows.
    ...overrides,
  };
}

/** A LIVE trial — inside the seven days. Only the COUNT can gate one of these. */
function trialing(overrides: Partial<TrialGateUser> = {}): TrialGateUser {
  return user({ trialEndsAt: FUTURE, ...overrides });
}

/** A trial whose SEVEN DAYS have run out. The clock bound, isolated. */
function expired(overrides: Partial<TrialGateUser> = {}): TrialGateUser {
  return user({ trialEndsAt: PAST, ...overrides });
}

describe("needsTrialDecision — gate fires", () => {
  // ⛳ THESE TWO CAME FROM `main` AND NOW SAY `expired()` INSTEAD OF `user()`
  // (v2/catchup <- main merge, 2026-08-31). On `main` the fixture default was a
  // PAST `trialEndsAt`, so `user()` alone WAS an expired trial. This branch
  // defaults to FUTURE (a LIVE trial, so a case that means to test the COUNT
  // cannot pass on the clock by accident), which left both cases asserting that
  // a still-running trial gates — the opposite of their names. Naming the bound
  // explicitly restores exactly what each was written to prove.
  it("gates an expired-trial user who has not decided (plan still MAX)", () => {
    expect(needsTrialDecision(expired(), NOW)).toBe(true);
  });

  it("gates an expired-trial user even if their plan reads FREE", () => {
    // Defensive: keying off plan would miss this; the rule keys off the bounds.
    expect(needsTrialDecision(expired({ plan: "FREE" }), NOW)).toBe(true);
  });

  it("gates exactly at the moment the trial ends", () => {
    expect(needsTrialDecision(user({ trialEndsAt: NOW }), NOW)).toBe(true);
  });
});

describe("needsTrialDecision — gate does NOT fire", () => {
  it("does not gate a user whose trial is still active", () => {
    expect(needsTrialDecision(user({ trialEndsAt: FUTURE }), NOW)).toBe(false);
  });

  // ⚠️ RE-INVERTED 2026-08-31, NOT ADDED FROM NOTHING. The 2026-08-15 pass
  // turned this into "an idle account whose date has passed is NOT gated"
  // (below, in the COUNT-only block, now also re-inverted). The owner has since
  // overridden that ruling in his own words, so the pre-08-15 assertion is the
  // live one again: the seven days ending IS a trigger, on its own.
  it("GATES an idle account whose seven days ran out — the clock is a trigger", () => {
    expect(needsTrialDecision(expired({ trialPostsPublished: 0 }), NOW)).toBe(true);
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

  it.each(["admin-override", "dual-account-max"])(
    "keeps a %s grant out of rollout decision, funding, and publish holds",
    (marker) => {
      const acceptedAt = new Date(NOW.getTime() - 8 * 86_400_000);
      const granted = user({
        plan: "MAX", stripeSubscriptionId: marker,
        creatorTrialAcceptedAt: acceptedAt, creatorTrialCompletedAt: null,
        trialEndsAt: new Date(NOW.getTime() - 86_400_000),
        trialDecisionMade: true,
      });
      expect(needsTrialDecision(granted, NOW)).toBe(false);
      expect(isTrialFunded(granted, NOW)).toBe(false);
      expect(unpaidTrialOverAt(granted, NOW)).toBe(false);
      expect(effectivePlan({ ...granted, plan: "MAX" })).toBe("MAX");

      const stillInside = { ...granted, creatorTrialAcceptedAt: new Date(NOW.getTime() - 2 * 86_400_000) };
      expect(isTrialFunded(stillInside, NOW)).toBe(false);
      expect(unpaidTrialOverAt(stillInside, new Date(NOW.getTime() + 8 * 86_400_000))).toBe(false);
    },
  );

  it("does not treat an unknown subscription marker as an explicit grant", () => {
    const unknown = user({
      plan: "MAX", stripeSubscriptionId: "unverified-marker",
      creatorTrialAcceptedAt: new Date(NOW.getTime() - 8 * 86_400_000),
      creatorTrialCompletedAt: null,
    });
    expect(needsTrialDecision(unknown, NOW)).toBe(true);
    expect(unpaidTrialOverAt(unknown, NOW)).toBe(true);
  });

  it("does not gate an ADMIN-plan user", () => {
    expect(needsTrialDecision(user({ plan: "ADMIN" }), NOW)).toBe(false);
  });

  it("does not gate a real full admin whose stored creator plan and trial are stale", () => {
    const fullAdmin = expired({ plan: "LITE", adminRole: "ADMIN" });

    expect(needsTrialDecision(fullAdmin, NOW)).toBe(false);
    expect(isTrialFunded(fullAdmin, NOW)).toBe(false);
    expect(unpaidTrialOverAt(fullAdmin, NOW)).toBe(false);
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

// INVERTED 2026-08-31 (later), NOT DELETED. This block was "the POST-COUNT
// trigger (5 free videos)" and every case in it asserted that publishing five
// videos ends a live trial. The owner struck that ending: *"theres no 5 posts
// and the trial is over, the person can use normal api posting, they have
// enough credits for 5 boosted posts"*. Posting on the API rail is free on
// every plan, so it costs Ripple nothing and cannot end a subsidy.
//
// The cases stay, asserting the OPPOSITE, because this is the exact case the
// owner described and the exact regression a reader who finds the 08-15 or the
// early-08-31 patch in history would reintroduce.
describe("needsTrialDecision — the post count ends NOTHING", () => {
  it("TRIAL_FREE_POSTS is 5 — the SIZE of the credit grant, not a bound", () => {
    // Still pinned: 27.5 trial credits are derived from this number and the
    // copy describes it. Changing it is a product decision. Nothing may GATE
    // on it — the cases below are what enforce that.
    expect(TRIAL_FREE_POSTS).toBe(5);
  });

  it("does NOT gate at 4 posts", () => {
    expect(needsTrialDecision(trialing({ trialPostsPublished: 4 }), NOW)).toBe(false);
  });

  it("does NOT gate at exactly 5 posts — this is the owner's own case", () => {
    expect(needsTrialDecision(trialing({ trialPostsPublished: 5 }), NOW)).toBe(false);
  });

  it("does NOT gate at 6, or at 500 — publication is not a budget", () => {
    expect(needsTrialDecision(trialing({ trialPostsPublished: 6 }), NOW)).toBe(false);
    expect(needsTrialDecision(trialing({ trialPostsPublished: 500 }), NOW)).toBe(false);
  });

  it("a trial with 5+ published videos and days left is STILL LIVE", () => {
    // THE CASE THE OWNER DESCRIBED, PINNED. The date decides, and it is ahead.
    const u = trialing({ trialPostsPublished: TRIAL_FREE_POSTS });
    expect(u.trialEndsAt!.getTime()).toBeGreaterThan(NOW.getTime());
    expect(needsTrialDecision(u, NOW)).toBe(false);
    expect(isTrialFunded(u, NOW)).toBe(true);
  });

  it("…and the SAME account IS gated once its seven days run out", () => {
    // The count did not change; only the clock did. That is the whole rule.
    expect(
      needsTrialDecision(expired({ trialPostsPublished: TRIAL_FREE_POSTS }), NOW),
    ).toBe(true);
  });

  it("treats an ABSENT trialPostsPublished as 0 (caller did not select the column)", () => {
    // The field is optional so the many callers that build this from a Prisma
    // `select` (and cannot run a COUNT) still compile. Absent reads as 0.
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

// INVERTED THREE TIMES, NEVER DELETED.
//   · originally: "the two triggers are INDEPENDENT" (clock OR count).
//   · 2026-08-15: "the COUNT is the only trigger".
//   · 2026-08-31 (earlier): back to two triggers, by the owner's own override.
//   · 2026-08-31 (later): *"it should be 7 days, theres no 5 posts and the
//     trial is over"* — the CLOCK is the only trigger.
// One bound, in exactly one place, `isTrialOver`. These cases pin that the
// count cannot gate on its own and cannot suppress the clock either.
describe("needsTrialDecision — ONE trigger: the clock", () => {
  it("the CLOCK gates an idle account that posted nothing", () => {
    expect(needsTrialDecision(expired({ trialPostsPublished: 0 }), NOW)).toBe(true);
  });

  it("the COUNT never gates an account still inside its seven days", () => {
    expect(needsTrialDecision(trialing({ trialPostsPublished: 5 }), NOW)).toBe(false);
  });

  it("the verdict tracks the DATE alone, at every count", () => {
    for (const spent of [0, 4, 5, 6, 500]) {
      expect(needsTrialDecision(trialing({ trialPostsPublished: spent }), NOW)).toBe(false);
      expect(needsTrialDecision(expired({ trialPostsPublished: spent }), NOW)).toBe(true);
    }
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

  it("an unspent trial with no subscription is trial-funded", () => {
    expect(isTrialFunded(funded, NOW)).toBe(true);
  });

  // ⚠️ INVERTED TWICE, NEVER DELETED. Originally "an EXPIRED trial is not —
  // there is nothing left to fund"; 2026-08-15 flipped it to "the date ends
  // nothing"; 2026-08-31 the owner overrode his own ruling — *"When I said
  // there was no clock, I didn't think about the system enough back then.
  // Override that and implement the seven-day trial thing again"* — so the
  // ORIGINAL assertion is live again. This is the STRICT direction: Ripple
  // stops paying, which is the only direction an error here is affordable in.
  it("a PAST trialEndsAt is NOT funded — the seven days ended the subsidy", () => {
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: PAST }, NOW),
    ).toBe(false);
  });

  // ⚠️ INVERTED TWICE, NEVER DELETED. Was "the boundary instant is NOT funded",
  // then "is still funded", now back. `<=`, not `<`: at the exact instant the
  // seven days are up the trial is over.
  it("the boundary instant is NOT funded — the bound is <=, not <", () => {
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: NOW }, NOW),
    ).toBe(false);
    // …and one millisecond earlier it still is.
    expect(
      isTrialFunded(
        { stripeSubscriptionId: null, trialEndsAt: new Date(NOW.getTime() + 1) },
        NOW,
      ),
    ).toBe(true);
  });

  // INVERTED 2026-08-31 (later), NOT DELETED. It read "a SPENT post budget
  // ends it". The owner struck that: posting is free on every plan, so a
  // published video costs Ripple nothing and cannot end the subsidy. The
  // subsidy's real dollar bound is `TRIAL_FREE_EDITS`, enforced in
  // lib/editor/trial-subsidy.ts, and it did not move by a cent.
  it("a SPENT post budget does NOT end it — publication costs Ripple nothing", () => {
    expect(
      isTrialFunded(
        {
          stripeSubscriptionId: null,
          trialEndsAt: FUTURE,
          trialPostsPublished: TRIAL_FREE_POSTS,
        },
        NOW,
      ),
    ).toBe(true);
    expect(
      isTrialFunded(
        {
          stripeSubscriptionId: null,
          trialEndsAt: FUTURE,
          trialPostsPublished: TRIAL_FREE_POSTS + 1,
        },
        NOW,
      ),
    ).toBe(true);
    // …and the CLOCK still ends it, at the same counts.
    expect(
      isTrialFunded(
        {
          stripeSubscriptionId: null,
          trialEndsAt: PAST,
          trialPostsPublished: TRIAL_FREE_POSTS,
        },
        NOW,
      ),
    ).toBe(false);
  });

  it("one post short of the budget is still funded", () => {
    expect(
      isTrialFunded(
        {
          stripeSubscriptionId: null,
          trialEndsAt: FUTURE,
          trialPostsPublished: TRIAL_FREE_POSTS - 1,
        },
        NOW,
      ),
    ).toBe(true);
  });

  it("an ABSENT or NULL count reads as 0 — the dozen select-only callers", () => {
    // Documented and BOUNDED: `assertTrialEditBudget` caps such an account at
    // TRIAL_FREE_EDITS lifetime, so the dollar ceiling is unchanged. See the
    // docblock on isTrialFunded. ⚠️ THE DATE HAD TO MOVE TO `FUTURE` HERE
    // (2026-08-31): with the clock back, a PAST date answers the question
    // before the count is ever consulted, and the case would have proved
    // nothing about an absent count.
    expect(isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: FUTURE }, NOW)).toBe(
      true,
    );
    expect(
      isTrialFunded(
        { stripeSubscriptionId: null, trialEndsAt: FUTURE, trialPostsPublished: null },
        NOW,
      ),
    ).toBe(true);
    // …and the clock is the backstop on exactly that permissive default: an
    // absent count no longer means "funded forever".
    expect(isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: PAST }, NOW)).toBe(
      false,
    );
  });

  // ⚠️ REWRITTEN 2026-08-31 — THE PREMISE WAS FIXED IN THE CODE, NOT HERE.
  // `scripts/migrate-pre-v2-users-to-trial.ts` used to stamp `trialEndsAt = now`
  // as a bare marker, which under a clock is an ALREADY-EXPIRED trial. That
  // script now stamps `now + TRIAL_DURATION_MS`, so the cohort it flags gets a
  // real seven days. What survives here is the boundary rule the old case was
  // really about: a marker AT `now` is over, one in the future is not.
  it("a marker at `now` is over; a real seven-day window is funded", () => {
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: NOW, plan: "PRO" }, NOW),
    ).toBe(false);
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: FUTURE, plan: "PRO" }, NOW),
    ).toBe(true);
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: null, plan: "PRO" }, NOW),
    ).toBe(false);
  });

  it("no trial date at all is not — an operator-provisioned seat is not a trial", () => {
    // lib/team/provision.ts writes exactly this shape: stored MAX, no trial.
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: null }, NOW),
    ).toBe(false);
    // …and the count cannot resurrect it.
    expect(
      isTrialFunded(
        { stripeSubscriptionId: null, trialEndsAt: null, trialPostsPublished: 0 },
        NOW,
      ),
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

// ═══════════════════════════════════════════════════════════════════════════
// ⛔ THE CLOCK IS THE ONLY BOUND — NO SECOND CONDITION MAY RETURN
// ═══════════════════════════════════════════════════════════════════════════
//
// THIS BLOCK HAS NOW BEEN ALL THREE THINGS, AND WAS NEVER DELETED:
//   · "⛔ THE CLOCK MUST NOT COME BACK" (2026-08-15).
//   · "⛔ both trial bounds must stay wired" (2026-08-31, earlier).
//   · this (2026-08-31, later) — the clock, and nothing beside it. Owner:
//     *"what do you mean whichever one comes first, it should be 7 days,
//     theres no 5 posts and the trial is over"*.
//
// The sweep is what makes it real: it evaluates EVERY post-count shape against
// a century of clocks and demands the answer depend on the clock ALONE. A
// second condition re-added inside `isTrialOver` — a count, a credit balance,
// anything — fails this immediately, at whichever shape trips it, which no
// fixed fixture could promise.
describe("⛔ the clock must stay the only trial bound", () => {
  // Every shape the two predicates accept, minus the date, which is swept.
  const shapes: ReadonlyArray<{ trialPostsPublished?: number | null }> = [
    { trialPostsPublished: 0 },
    { trialPostsPublished: 1 },
    { trialPostsPublished: TRIAL_FREE_POSTS - 1 },
    { trialPostsPublished: TRIAL_FREE_POSTS },
    { trialPostsPublished: TRIAL_FREE_POSTS + 1 },
    { trialPostsPublished: null },
    {}, // the select-only callers: absent reads as 0
  ];

  // A century either side of `trialEndsAt`, plus the boundary instant itself.
  const ANCHOR = new Date("2026-05-21T12:00:00Z");
  const YEAR = 365 * 24 * 60 * 60 * 1000;
  const clocks = [
    new Date(ANCHOR.getTime() - 100 * YEAR),
    new Date(ANCHOR.getTime() - 1),
    ANCHOR,
    new Date(ANCHOR.getTime() + 1),
    new Date(ANCHOR.getTime() + 100 * YEAR),
  ];

  /** The rule, written out once: the clock, and nothing else. */
  const over = (_spent: number | null | undefined, now: Date) =>
    now.getTime() >= ANCHOR.getTime();

  it("needsTrialDecision answers the CLOCK alone at every `now`", () => {
    for (const shape of shapes) {
      const u = user({ trialEndsAt: ANCHOR, ...shape }) as TrialGateUser;
      for (const now of clocks) {
        expect(
          needsTrialDecision(u, now),
          `${JSON.stringify(shape)} @ ${now.toISOString()}`,
        ).toBe(over(shape.trialPostsPublished, now));
      }
      // ⛔ ANTI-VACUITY, IN BOTH DIRECTIONS NOW. Every shape — including the
      // ones that used to be "spent" — must still flip with `now`. A count
      // re-added to `isTrialOver` would pin the spent shapes to `true` and
      // collapse this set to one.
      const answers = clocks.map((now) => needsTrialDecision(u, now));
      expect(new Set(answers).size, "the clock stopped being the rule").toBe(2);
    }
  });

  it("isTrialFunded answers the CLOCK alone at every `now`", () => {
    for (const shape of shapes) {
      const u = { stripeSubscriptionId: null, trialEndsAt: ANCHOR, ...shape };
      for (const now of clocks) {
        expect(
          isTrialFunded(u, now),
          `${JSON.stringify(shape)} @ ${now.toISOString()}`,
        ).toBe(!over(shape.trialPostsPublished, now));
      }
      const answers = clocks.map((now) => isTrialFunded(u, now));
      expect(new Set(answers).size, "the clock stopped being the rule").toBe(2);
    }
  });

  it("the default `now` argument reads the real clock, not a frozen one", () => {
    // Both predicates default `now` to `new Date()`. A caller that omits it must
    // get the SAME answer as one that passes the wall clock — this is the hole
    // the 08-15 version of this case guarded in the opposite direction.
    const LONG_PAST = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
    const LONG_FUTURE = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);

    // Clock run out, nothing posted → decision owed, subsidy over.
    expect(needsTrialDecision(user({ trialEndsAt: LONG_PAST, trialPostsPublished: 0 }))).toBe(true);
    expect(isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: LONG_PAST })).toBe(false);

    // Clock running, nothing posted → still Ripple's money.
    expect(needsTrialDecision(user({ trialEndsAt: LONG_FUTURE, trialPostsPublished: 0 }))).toBe(false);
    expect(isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: LONG_FUTURE })).toBe(true);

    // Clock running, five videos published → STILL RUNNING. There is no
    // second bound left to end it, which is the owner's own case.
    expect(
      needsTrialDecision(
        user({ trialEndsAt: LONG_FUTURE, trialPostsPublished: TRIAL_FREE_POSTS }),
      ),
    ).toBe(false);
    expect(
      isTrialFunded({
        stripeSubscriptionId: null,
        trialEndsAt: LONG_FUTURE,
        trialPostsPublished: TRIAL_FREE_POSTS,
      }),
    ).toBe(true);
  });

  it("the trial-end email cron selects on the CLOCK, never on a post count", () => {
    // ⚠️ THE ONE SURFACE THAT REACHES A REAL INBOX. INVERTED 2026-08-31
    // (later), NOT DELETED — it asserted the opposite, and its own comment
    // admitted the resulting under-coverage: an account whose seven days ran
    // out with videos to spare was walled and never emailed. With the count
    // gone the cron watches the only bound there is, so that gap is closed and
    // the guard now fails if a post count is wired back into a real inbox.
    const src = readFileSync(new URL("../../worker/index.ts", import.meta.url), "utf8");
    const start = src.indexOf('safeWithCronLock("trial-end-alerts"');
    expect(start, "the trial-end cron block moved or was renamed").toBeGreaterThan(-1);
    const block = src
      .slice(start, start + 3000)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(block).toMatch(/trialEndsAt/);
    expect(block).toMatch(/sendTrialEndingEmail/);
    expect(block).not.toMatch(/countTrialPostsPublished/);
    expect(block).not.toMatch(/TRIAL_FREE_POSTS/);
    expect(block).not.toMatch(/sendTrialExpiryEmail/);
  });

  it("lib/trial-gate.ts DOES compare the trial date to `now` — in one place", () => {
    // ⚠️ INVERTED, NOT DELETED. This case used to assert the file contained NO
    // date comparison at all. It now asserts the opposite, and asserts it is
    // NOT scattered: the clock must live inside `isTrialOver` and nowhere else,
    // or the two bounds start being combined differently in two functions.
    // Comments discuss `trialEndsAt <= now` at length by design, so only live
    // source counts — same stripper convention as app/__tests__/trial-copy.test.ts.
    const src = readFileSync(new URL("../trial-gate.ts", import.meta.url), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    // The clock exists…
    expect(src).toMatch(/trialEndsAt[\s\S]{0,60}?getTime\s*\(/);
    expect(src).toMatch(/<=\s*now\.getTime\s*\(\)/);
    // …exactly once, and inside `isTrialOver`.
    const comparisons = src.match(/now\.getTime\s*\(\)/g) ?? [];
    expect(comparisons, "the clock leaked out of isTrialOver").toHaveLength(1);
    const fn = src.slice(src.indexOf("export function isTrialOver"));
    expect(fn.slice(0, fn.indexOf("\n}"))).toMatch(/now\.getTime\s*\(\)/);
    // Still no wall-clock read: `now` is injected, the module stays pure.
    expect(src).not.toMatch(/Date\.now\s*\(/);
  });
});

describe("isTrialFunded — ADMIN is operator-granted, never trial-funded", () => {
  // ⚠️ REGRESSION GUARD, added 2026-08-15. While this predicate was date-based,
  // an ADMIN row carrying a stale `trialEndsAt` fell out at `trialEndsAt > now`.
  // With the clock gone it would have read as trial-funded FOREVER, and every
  // `isTrialFunded`-guarded gate (isProTierFeatureEligible, requirePlanAccess,
  // evaluateDriveWatchPlan) DENIES when it is true — so an operator would have
  // been locked out of the Pro-tier feature set on their own admin account.
  // ⚠️ STILL LOAD-BEARING AFTER 2026-08-31. The clock coming back does NOT make
  // this case redundant: the FUTURE half below would read as trial-funded on
  // the clock alone, and every isTrialFunded-guarded gate DENIES when true, so
  // an operator would be locked out of their own admin account.
  it("an ADMIN with a stale trial date and no subscription is NOT trial-funded", () => {
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: PAST, plan: "ADMIN" }, NOW),
    ).toBe(false);
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: FUTURE, plan: "ADMIN" }, NOW),
    ).toBe(false);
  });

  it("mirrors needsTrialDecision's ADMIN exemption exactly", () => {
    const shape = { trialEndsAt: FUTURE, stripeSubscriptionId: null, plan: "ADMIN" };
    expect(isTrialFunded(shape, NOW)).toBe(false);
    expect(
      needsTrialDecision(
        { ...shape, trialDecisionMade: false, trialPostsPublished: 500 },
        NOW,
      ),
    ).toBe(false);
  });

  it("a non-ADMIN plan, or an absent one, is unaffected", () => {
    // ⚠️ THE DATE MOVED TO `FUTURE` (2026-08-31). The point of the case is that
    // the ADMIN carve-out does not leak to other plans, and with the clock back
    // a PAST date would deny every plan for the WRONG reason.
    expect(
      isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: FUTURE, plan: "MAX" }, NOW),
    ).toBe(true);
    expect(isTrialFunded({ stripeSubscriptionId: null, trialEndsAt: FUTURE }, NOW)).toBe(
      true,
    );
  });
});
