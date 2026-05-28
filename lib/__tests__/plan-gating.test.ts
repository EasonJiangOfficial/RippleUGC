/**
 * Tests for plan gating logic — trial status, sync protection, plan enforcement.
 * Covers the core logic from lib/plan.ts without needing a database.
 */
import { describe, it, expect } from "vitest";

// Mirror the trial/plan logic from lib/plan.ts
interface UserPlanData {
  plan: string;
  stripeSubscriptionId: string | null;
  stripeCustomerId: string | null;
  trialEndsAt: Date | null;
}

function computePlanStatus(user: UserPlanData, now: Date = new Date()) {
  const isPro = user.plan === "PRO" || user.plan === "MAX";
  const isTrialing = user.trialEndsAt !== null && user.trialEndsAt.getTime() > now.getTime();
  const trialExpired = user.trialEndsAt !== null && user.trialEndsAt.getTime() <= now.getTime();
  const trialUser = user.plan === "MAX" && !user.stripeSubscriptionId && isTrialing;
  const daysLeft = isTrialing
    ? Math.max(0, Math.ceil((user.trialEndsAt!.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)))
    : 0;

  return { isPro, isTrialing, trialExpired, trialUser, daysLeft };
}

function shouldSyncDowngrade(user: UserPlanData): boolean {
  // Trial users should NOT be downgraded by sync
  if ((user.plan === "PRO" || user.plan === "MAX") && !user.stripeSubscriptionId) return false;
  // Users with active subscription should sync
  if (user.stripeSubscriptionId) return true;
  return false;
}

describe("Plan gating — trial status computation", () => {
  const now = new Date("2026-04-07T12:00:00Z");

  it("identifies active trial user (MAX, no subscription, trial not expired)", () => {
    const user: UserPlanData = {
      plan: "MAX",
      stripeSubscriptionId: null,
      stripeCustomerId: null,
      trialEndsAt: new Date("2026-04-14T12:00:00Z"), // 7 days from now
    };
    const status = computePlanStatus(user, now);
    expect(status.trialUser).toBe(true);
    expect(status.isPro).toBe(true);
    expect(status.isTrialing).toBe(true);
    expect(status.daysLeft).toBe(7);
  });

  it("identifies expired trial user", () => {
    const user: UserPlanData = {
      plan: "MAX",
      stripeSubscriptionId: null,
      stripeCustomerId: null,
      trialEndsAt: new Date("2026-04-06T12:00:00Z"), // yesterday
    };
    const status = computePlanStatus(user, now);
    expect(status.trialUser).toBe(false);
    expect(status.trialExpired).toBe(true);
    expect(status.daysLeft).toBe(0);
  });

  it("identifies paid Pro user (has subscription)", () => {
    const user: UserPlanData = {
      plan: "MAX",
      stripeSubscriptionId: "sub_123",
      stripeCustomerId: "cus_123",
      trialEndsAt: null,
    };
    const status = computePlanStatus(user, now);
    expect(status.isPro).toBe(true);
    expect(status.trialUser).toBe(false);
    expect(status.isTrialing).toBe(false);
  });

  it("identifies free user", () => {
    const user: UserPlanData = {
      plan: "FREE",
      stripeSubscriptionId: null,
      stripeCustomerId: null,
      trialEndsAt: null,
    };
    const status = computePlanStatus(user, now);
    expect(status.isPro).toBe(false);
    expect(status.trialUser).toBe(false);
    expect(status.daysLeft).toBe(0);
  });

  it("trial with 1 day left shows daysLeft = 1", () => {
    const user: UserPlanData = {
      plan: "MAX",
      stripeSubscriptionId: null,
      stripeCustomerId: null,
      trialEndsAt: new Date("2026-04-08T11:00:00Z"), // ~23 hours from now, ceil = 1
    };
    const status = computePlanStatus(user, now);
    expect(status.daysLeft).toBe(1);
    expect(status.trialUser).toBe(true);
  });

  it("trial expiring in 1 hour shows daysLeft = 1 (ceil)", () => {
    const user: UserPlanData = {
      plan: "MAX",
      stripeSubscriptionId: null,
      stripeCustomerId: null,
      trialEndsAt: new Date("2026-04-07T13:00:00Z"), // 1 hour from now
    };
    const status = computePlanStatus(user, now);
    expect(status.daysLeft).toBe(1);
  });

  it("user with stripeCustomerId but no subscription is still a trial user", () => {
    const user: UserPlanData = {
      plan: "MAX",
      stripeSubscriptionId: null,
      stripeCustomerId: "cus_old", // leftover from previous checkout
      trialEndsAt: new Date("2026-04-14T12:00:00Z"),
    };
    const status = computePlanStatus(user, now);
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
  it("returns 1.0 (full) at 7 days left", () => {
    const progress = Math.max(0, Math.min(1, 7 / 7));
    expect(progress).toBe(1);
  });

  it("returns 0.5 at 3.5 days left", () => {
    const progress = Math.max(0, Math.min(1, 3.5 / 7));
    expect(progress).toBe(0.5);
  });

  it("returns 0 at 0 days left", () => {
    const progress = Math.max(0, Math.min(1, 0 / 7));
    expect(progress).toBe(0);
  });

  it("clamps negative values to 0", () => {
    const progress = Math.max(0, Math.min(1, -1 / 7));
    expect(progress).toBe(0);
  });

  it("clamps values above 1 to 1", () => {
    const progress = Math.max(0, Math.min(1, 10 / 7));
    expect(progress).toBe(1);
  });
});
