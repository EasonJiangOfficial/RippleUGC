/**
 * THE OWNER'S TRIAL RULING, PINNED.
 *
 * ⚠️ REWRITTEN 2026-08-31, NOTHING DELETED. Owner, overriding his own
 * 2026-08-15 ruling in his own words: *"When I said there was no clock, I
 * didn't think about the system enough back then. Override that and implement
 * the seven-day trial thing again"*, and *"It should still be a 7-day free
 * trial and it should be a 7-day free trial with the Max plan."*
 *
 * So the trial is FIVE POSTED VIDEOS **or** SEVEN DAYS, whichever comes first.
 * This file still pins the FIVE-VIDEO half — that half is unchanged and is
 * still the half most of the product reads — and the fixtures now carry a LIVE
 * clock so each case proves the count, not the date. The clock half is pinned
 * next door in lib/__tests__/trial-gate.test.ts.
 *
 * SUPERSEDED, kept for the history: *"for trial contradctions fix them it
 * should be 5 free psots"* (2026-08-15), under which there was no clock at all.
 *
 * Every test below is named so its intent is readable cold. If one of them
 * fails, the product has started contradicting the ruling again.
 */
import { describe, expect, it } from "vitest";
import {
  countTrialPostsPublished,
  isTrialFunded,
  needsTrialDecision,
  TRIAL_COUNTED_POST_STATUSES,
  TRIAL_FREE_POSTS,
  TRIAL_POSTS_SELECT,
} from "@/lib/trial-gate";
import { effectivePlan, type EffectivePlanUser } from "@/lib/plan";

/**
 * A LIVE seven-day window. ⚠️ IT USED TO BE A PAST DATE (2026-01-01), which was
 * harmless while a date ended nothing and would now end every trial in this
 * file before its post count was ever consulted — every case below would pass
 * for the wrong reason. It is far enough ahead that the calls which take the
 * REAL clock (`effectivePlan`, which defaults `now`) also see a live trial.
 */
const MARKER = new Date("2027-06-01T00:00:00Z");
const LONG_AGO = new Date("2020-01-01T00:00:00Z");
const NOW = new Date("2026-08-20T00:00:00Z");

/** n settled posts, all created inside whatever window the user has. */
function posts(n: number, at: Date = new Date("2026-06-01T00:00:00Z")) {
  return Array.from({ length: n }, () => ({ createdAt: at }));
}

function trialUser(over: Partial<EffectivePlanUser> = {}): EffectivePlanUser {
  return {
    plan: "MAX",
    trialEndsAt: MARKER,
    stripeSubscriptionId: null,
    trialDecisionMade: false,
    creatorTrialGrantedAt: null,
    scheduledPosts: [],
    ...over,
  };
}

describe("the trial is five posted videos", () => {
  it("the trial's one number is 5", () => {
    expect(TRIAL_FREE_POSTS).toBe(5);
  });

  it("a user with 0 published posts is ON TRIAL and resolves to MAX", () => {
    const u = trialUser({ scheduledPosts: posts(0) });
    expect(needsTrialDecision(u, NOW)).toBe(false);
    expect(isTrialFunded({ ...u, trialPostsPublished: 0 })).toBe(true);
    expect(effectivePlan(u)).toBe("MAX");
  });

  it("a user with 4 published posts is STILL ON TRIAL (the fifth is theirs)", () => {
    const u = trialUser({ scheduledPosts: posts(4) });
    expect(countTrialPostsPublished(u)).toBe(4);
    expect(needsTrialDecision(u, NOW)).toBe(false);
    expect(effectivePlan(u)).toBe("MAX");
  });

  it("a user with 5 published posts is NO LONGER ON TRIAL and is walled at the decision page", () => {
    const u = trialUser({ scheduledPosts: posts(5) });
    expect(countTrialPostsPublished(u)).toBe(5);
    expect(needsTrialDecision(u, NOW)).toBe(true);
    expect(isTrialFunded({ ...u, trialPostsPublished: 5 })).toBe(false);
    expect(effectivePlan(u)).toBe("FREE");
  });

  it("an account with NO trial marker is never gated, however many posts it makes", () => {
    // A team/coaching seat (lib/team/provision.ts) never gets a trialEndsAt.
    const u = trialUser({ trialEndsAt: null, scheduledPosts: posts(50) });
    expect(needsTrialDecision(u, NOW)).toBe(false);
    expect(isTrialFunded({ ...u, trialPostsPublished: 50 })).toBe(false);
  });
});

describe("what spends a trial slot — publication, never intent", () => {
  it("only PUBLISHED and PARTIALLY_PUBLISHED count", () => {
    expect([...TRIAL_COUNTED_POST_STATUSES]).toEqual([
      "PUBLISHED",
      "PARTIALLY_PUBLISHED",
    ]);
  });

  it("a FAILED publish does NOT consume a slot — the query never selects one", () => {
    // The budget is a count of ROWS filtered by status in the database, so a
    // FAILED / SCHEDULED / PENDING_APPROVAL / CANCELLED / REJECTED row can
    // never reach `countTrialPostsPublished` at all. Pin the filter itself.
    const statuses = TRIAL_POSTS_SELECT.where.status.in;
    expect(statuses).not.toContain("FAILED");
    expect(statuses).not.toContain("SCHEDULED");
    expect(statuses).not.toContain("PENDING_APPROVAL");
    expect(statuses).not.toContain("PUBLISHING");
    expect(statuses).not.toContain("CANCELLED");
    expect(statuses).not.toContain("REJECTED");
  });

  it("a double-publish or a retry cannot double-count, because the row is the same row", () => {
    // The settle path is deliberately re-entrant: a PARTIALLY_PUBLISHED post
    // repaired to PUBLISHED runs the outcome effects again. A counter would
    // have incremented twice. Counting rows is idempotent by construction —
    // settling the same post N times still yields ONE row.
    const onePost = [{ createdAt: new Date("2026-06-01T00:00:00Z") }];
    const u = trialUser({ scheduledPosts: onePost });
    expect(countTrialPostsPublished(u)).toBe(1);
    // Re-settling changes the row's status, not its identity.
    expect(countTrialPostsPublished(trialUser({ scheduledPosts: onePost }))).toBe(1);
  });

  it("the budget read is bounded to five rows, so a huge account is still cheap", () => {
    expect(TRIAL_POSTS_SELECT.take).toBe(TRIAL_FREE_POSTS);
    expect(countTrialPostsPublished(trialUser({ scheduledPosts: posts(5) }))).toBe(5);
  });
});

describe("the trial window — a fresh grant is genuinely fresh", () => {
  it("with no creatorTrialGrantedAt marker the whole history counts (a fresh signup)", () => {
    const u = trialUser({ creatorTrialGrantedAt: null, scheduledPosts: posts(3, LONG_AGO) });
    expect(countTrialPostsPublished(u)).toBe(3);
  });

  it("posts created BEFORE the creator-trial grant do NOT spend the new trial", () => {
    // Otherwise the documented "gap case" in lib/plan/creator-trial-grant.ts —
    // a lapsed-trial creator enabling the creator facet — is handed five posts
    // and instantly told they have used five.
    const u = trialUser({
      creatorTrialGrantedAt: new Date("2026-07-01T00:00:00Z"),
      scheduledPosts: posts(5, LONG_AGO),
    });
    expect(countTrialPostsPublished(u)).toBe(0);
    expect(needsTrialDecision(u, NOW)).toBe(false);
  });

  it("posts created AFTER the grant do spend it", () => {
    const u = trialUser({
      creatorTrialGrantedAt: new Date("2026-07-01T00:00:00Z"),
      scheduledPosts: posts(5, new Date("2026-07-02T00:00:00Z")),
    });
    expect(countTrialPostsPublished(u)).toBe(5);
    expect(needsTrialDecision(u, NOW)).toBe(true);
  });
});

// ⚠️ INVERTED, NOT DELETED (2026-08-31). This block was "THERE IS NO CLOCK —
// do not add one back", and its first case asserted that a lapsed date left the
// five videos owed. The owner reversed that himself: *"When I said there was no
// clock, I didn't think about the system enough back then. Override that and
// implement the seven-day trial thing again"*. Both bounds are live, so the
// block now pins that EACH ONE ends the trial ON ITS OWN — which is the whole
// content of "whichever comes first" and the thing a combined fixture hides.
describe("EITHER bound ends it — seven days, or five videos", () => {
  it("a trialEndsAt far in the PAST ends the trial even with all five videos left", () => {
    // The case this reverses: someone whose seven days lapsed having published
    // NOTHING. Under the 08-15 ruling they kept five videos indefinitely. Under
    // the owner's override the seven days are the promise, so the trial is over
    // and they are asked to choose a plan — with everything they made intact.
    const u = trialUser({ trialEndsAt: LONG_AGO, scheduledPosts: posts(0) });
    expect(needsTrialDecision(u, NOW)).toBe(true);
    expect(effectivePlan(u)).toBe("FREE");
  });

  it("a trialEndsAt far in the FUTURE does not keep a trial alive once five are posted", () => {
    // Migration case: someone on day 2 who already published six. Their trial
    // was live under the clock; under the ruling it is over. They received
    // exactly what the trial promises.
    const u = trialUser({
      trialEndsAt: new Date("2027-01-01T00:00:00Z"),
      scheduledPosts: posts(5),
    });
    expect(needsTrialDecision(u, NOW)).toBe(true);
    expect(effectivePlan(u)).toBe("FREE");
  });

  // ⚠️ INVERTED, NOT DELETED. Was "the verdict does not change when `now` moves
  // by a decade" — the guard that a clock had not crept back in. It now guards
  // the opposite failure, the clock being taken back OUT: with two videos
  // posted, only the date can decide, so the verdict MUST move with `now`.
  it("the verdict DOES move with `now` once only the clock can decide", () => {
    const u = trialUser({ scheduledPosts: posts(2) });
    // Inside the window: two videos spent, three left, trial alive.
    expect(needsTrialDecision(u, NOW)).toBe(false);
    // Past it: the seven days ended it, unspent videos and all.
    expect(needsTrialDecision(u, new Date("2036-01-01T00:00:00Z"))).toBe(true);
    // …and the count still ends it on its own, inside the window.
    expect(needsTrialDecision(trialUser({ scheduledPosts: posts(5) }), NOW)).toBe(true);
  });
});

describe("migration of meaning — who is affected the day this deploys", () => {
  it("a user who already made their decision is NEVER re-gated, whatever the count", () => {
    const u = trialUser({ trialDecisionMade: true, scheduledPosts: posts(5) });
    expect(needsTrialDecision(u, NOW)).toBe(false);
  });

  it("a user with a real Stripe subscription is NEVER gated, whatever the count", () => {
    const u = trialUser({ stripeSubscriptionId: "sub_live_123", scheduledPosts: posts(5) });
    expect(needsTrialDecision(u, NOW)).toBe(false);
    expect(isTrialFunded({ ...u, trialPostsPublished: 5 })).toBe(false);
    expect(effectivePlan(u)).toBe("MAX");
  });

  it("an operator-granted ADMIN is never gated and is never on trial money", () => {
    const u = trialUser({ plan: "ADMIN", scheduledPosts: posts(5) });
    expect(needsTrialDecision(u, NOW)).toBe(false);
    expect(isTrialFunded({ ...u, trialPostsPublished: 5 })).toBe(false);
    expect(effectivePlan(u)).toBe("ADMIN");
  });

  it("an admin-comped account (sentinel subscription id) is never gated", () => {
    const u = trialUser({ stripeSubscriptionId: "admin-override", scheduledPosts: posts(5) });
    expect(needsTrialDecision(u, NOW)).toBe(false);
  });
});

describe("the dead counter column is not the meter", () => {
  it("`User.trialPostsUsed` is not consulted — an absent budget reads as unspent", () => {
    // The column was frozen in production (1 of 188 users non-zero, max value
    // 2) because `incrementPostUsage` has been an empty no-op. Wiring the gate
    // to it would have handed everybody an unlimited trial.
    const u = trialUser({ scheduledPosts: undefined });
    expect(countTrialPostsPublished(u)).toBe(0);
    expect(needsTrialDecision(u, NOW)).toBe(false);
  });
});
