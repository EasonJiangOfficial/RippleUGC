/**
 * Tests for plan gating logic — trial status, sync protection, plan enforcement.
 * Covers the core logic from lib/plan.ts without needing a database.
 *
 * ⚠️ INVERTED, NOT DELETED (2026-08-15). This used to mirror a DATE-based
 * `computePlanStatus` (`trialEndsAt > now`, `daysLeft` ceil). Owner ruling:
 * the trial is 5 posted videos with no clock. The helper below now matches
 * `lib/plan.ts#getPlanStatus`: a past `trialEndsAt` ends nothing; the budget
 * does. `daysLeft` is gone — clients render `postsRemaining`.
 */
import { describe, it, expect } from "vitest";
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";

interface UserPlanData {
  plan: string;
  stripeSubscriptionId: string | null;
  stripeCustomerId: string | null;
  trialEndsAt: Date | null;
  trialPostsPublished?: number;
}

function computePlanStatus(user: UserPlanData) {
  const isPro = user.plan === "PRO" || user.plan === "MAX";
  const hasTrial = user.trialEndsAt !== null;
  const posted = user.trialPostsPublished ?? 0;
  const trialBudgetSpent = hasTrial && posted >= TRIAL_FREE_POSTS;
  const isTrialing = hasTrial && !trialBudgetSpent;
  const trialExpired = trialBudgetSpent && !user.stripeSubscriptionId;
  const trialUser = isTrialing && !user.stripeSubscriptionId;
  const postsRemaining = Math.max(0, TRIAL_FREE_POSTS - posted);

  return { isPro, isTrialing, trialExpired, trialUser, postsRemaining };
}

function shouldSyncDowngrade(user: UserPlanData): boolean {
  // Trial users should NOT be downgraded by sync
  if ((user.plan === "PRO" || user.plan === "MAX") && !user.stripeSubscriptionId) return false;
  // Users with active subscription should sync
  if (user.stripeSubscriptionId) return true;
  return false;
}

describe("Plan gating — trial status computation", () => {
  const PAST = new Date("2026-04-01T12:00:00Z");
  const FUTURE = new Date("2026-04-14T12:00:00Z");

  it("identifies an active trial user even when trialEndsAt is in the past", () => {
    const user: UserPlanData = {
      plan: "MAX",
      stripeSubscriptionId: null,
      stripeCustomerId: null,
      trialEndsAt: PAST,
      trialPostsPublished: 0,
    };
    const status = computePlanStatus(user);
    expect(status.trialUser).toBe(true);
    expect(status.isPro).toBe(true);
    expect(status.isTrialing).toBe(true);
    expect(status.trialExpired).toBe(false);
    expect(status.postsRemaining).toBe(TRIAL_FREE_POSTS);
  });

  it("identifies a spent trial by the post count, not the date", () => {
    const user: UserPlanData = {
      plan: "MAX",
      stripeSubscriptionId: null,
      stripeCustomerId: null,
      trialEndsAt: FUTURE,
      trialPostsPublished: TRIAL_FREE_POSTS,
    };
    const status = computePlanStatus(user);
    expect(status.trialUser).toBe(false);
    expect(status.isTrialing).toBe(false);
    expect(status.trialExpired).toBe(true);
    expect(status.postsRemaining).toBe(0);
  });

  it("identifies paid Pro user (has subscription)", () => {
    const user: UserPlanData = {
      plan: "MAX",
      stripeSubscriptionId: "sub_123",
      stripeCustomerId: "cus_123",
      trialEndsAt: null,
    };
    const status = computePlanStatus(user);
    expect(status.isPro).toBe(true);
    expect(status.trialUser).toBe(false);
    expect(status.isTrialing).toBe(false);
    expect(status.trialExpired).toBe(false);
  });

  it("identifies free user", () => {
    const user: UserPlanData = {
      plan: "FREE",
      stripeSubscriptionId: null,
      stripeCustomerId: null,
      trialEndsAt: null,
    };
    const status = computePlanStatus(user);
    expect(status.isPro).toBe(false);
    expect(status.trialUser).toBe(false);
    expect(status.postsRemaining).toBe(TRIAL_FREE_POSTS);
  });

  it("4 of 5 posted still leaves the trial open", () => {
    const user: UserPlanData = {
      plan: "MAX",
      stripeSubscriptionId: null,
      stripeCustomerId: null,
      trialEndsAt: PAST,
      trialPostsPublished: TRIAL_FREE_POSTS - 1,
    };
    const status = computePlanStatus(user);
    expect(status.postsRemaining).toBe(1);
    expect(status.trialUser).toBe(true);
    expect(status.trialExpired).toBe(false);
  });

  it("a paid subscriber is never trialExpired even after 5 posted videos", () => {
    const user: UserPlanData = {
      plan: "MAX",
      stripeSubscriptionId: "sub_live",
      stripeCustomerId: "cus_123",
      trialEndsAt: PAST,
      trialPostsPublished: TRIAL_FREE_POSTS,
    };
    const status = computePlanStatus(user);
    expect(status.trialExpired).toBe(false);
    expect(status.trialUser).toBe(false);
  });

  it("user with stripeCustomerId but no subscription is still a trial user", () => {
    const user: UserPlanData = {
      plan: "MAX",
      stripeSubscriptionId: null,
      stripeCustomerId: "cus_old",
      trialEndsAt: FUTURE,
    };
    const status = computePlanStatus(user);
    expect(status.trialUser).toBe(true);
  });
});

describe("Plan gating — sync protection", () => {
  it("does NOT downgrade trial users (MAX, no subscription)", () => {
    const user: UserPlanData = {
      plan: "MAX",
      stripeSubscriptionId: null,
      stripeCustomerId: null,
      trialEndsAt: new Date("2026-04-14T12:00:00Z"),
    };
    expect(shouldSyncDowngrade(user)).toBe(false);
  });

  it("does NOT downgrade trial users with leftover stripeCustomerId", () => {
    const user: UserPlanData = {
      plan: "MAX",
      stripeSubscriptionId: null,
      stripeCustomerId: "cus_old",
      trialEndsAt: new Date("2026-04-14T12:00:00Z"),
    };
    expect(shouldSyncDowngrade(user)).toBe(false);
  });

  it("syncs paid Pro users normally", () => {
    const user: UserPlanData = {
      plan: "PRO",
      stripeSubscriptionId: "sub_active",
      stripeCustomerId: "cus_123",
      trialEndsAt: null,
    };
    expect(shouldSyncDowngrade(user)).toBe(true);
  });

  it("does NOT sync free users with no subscription", () => {
    const user: UserPlanData = {
      plan: "FREE",
      stripeSubscriptionId: null,
      stripeCustomerId: null,
      trialEndsAt: null,
    };
    expect(shouldSyncDowngrade(user)).toBe(false);
  });
});

describe("Plan gating — trial progress bar calculation", () => {
  it("returns 1.0 (full) with all 5 videos unspent", () => {
    const progress = Math.max(0, Math.min(1, TRIAL_FREE_POSTS / TRIAL_FREE_POSTS));
    expect(progress).toBe(1);
  });

  it("returns 0.4 with 2 of 5 videos left", () => {
    const progress = Math.max(0, Math.min(1, 2 / TRIAL_FREE_POSTS));
    expect(progress).toBe(0.4);
  });

  it("returns 0 at 0 videos left", () => {
    const progress = Math.max(0, Math.min(1, 0 / TRIAL_FREE_POSTS));
    expect(progress).toBe(0);
  });

  it("clamps negative values to 0", () => {
    const progress = Math.max(0, Math.min(1, -1 / TRIAL_FREE_POSTS));
    expect(progress).toBe(0);
  });

  it("clamps values above 1 to 1", () => {
    const progress = Math.max(0, Math.min(1, 10 / TRIAL_FREE_POSTS));
    expect(progress).toBe(1);
  });
});
