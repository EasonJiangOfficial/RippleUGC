import { describe, it, expect, vi, afterEach } from "vitest";
import { creatorRolloutTrialEndsAt, isCreatorRolloutTrialActive, needsCreatorTrialOffer } from "../creator-trial-rollout";
import { isTrialFunded, needsTrialDecision, unpaidTrialOverAt } from "@/lib/trial-gate";
import { effectivePlan } from "@/lib/plan-entitlement";
import { needsExpiredPlanDecision } from "@/lib/plan-expiry";
const start = new Date("2026-09-07T12:00:00Z");
const end = new Date("2026-09-14T12:00:00Z");
const user = {
  plan: "FREE" as const, stripeSubscriptionId: "sub_catalyst",
  trialDecisionMade: false, creatorTrialAcceptedAt: start,
  // A legacy expiry must not shorten the new entitlement.
  trialEndsAt: new Date("2026-08-01T00:00:00Z"),
};
afterEach(() => vi.useRealTimers());
describe("creator rollout entitlement", () => {
  it("offers once and begins only on acceptance", () => {
    expect(needsCreatorTrialOffer({ creatorTrialOfferAt: start }, start)).toBe(true);
    expect(isCreatorRolloutTrialActive({ creatorTrialOfferAt: start }, start)).toBe(false);
    expect(needsCreatorTrialOffer({ creatorTrialOfferAt: start }, new Date(start.getTime() - 1))).toBe(false);
    expect(needsCreatorTrialOffer({ creatorTrialOfferAt: start, creatorTrialAcceptedAt: start })).toBe(false);
    expect(
      needsCreatorTrialOffer({
        creatorTrialOfferAt: start,
        stripeSubscriptionId: "sub_lite",
      }, start),
    ).toBe(false);
  });
  it("a fresh FREE signup has no MAX entitlement until acceptance", () => {
    vi.useFakeTimers(); vi.setSystemTime(start);
    const fresh = { plan: "FREE" as const, stripeSubscriptionId: null, trialEndsAt: null,
      creatorTrialOfferAt: start, creatorTrialAcceptedAt: null, trialDecisionMade: false };
    expect(effectivePlan(fresh)).toBe("FREE");
    expect(isTrialFunded(fresh, start)).toBe(false);
    expect(needsCreatorTrialOffer(fresh, start)).toBe(true);
    expect(effectivePlan({ ...fresh, creatorTrialAcceptedAt: start })).toBe("MAX");
  });
  it("keeps seven exact days through legacy subscription and expiry state", () => {
    expect(creatorRolloutTrialEndsAt(user)).toEqual(end);
    expect(isTrialFunded(user, start)).toBe(true);
    expect(needsExpiredPlanDecision({ ...user, isCoachingAccount: false, planExpiresAt: start }, start)).toBe(false);
    vi.useFakeTimers(); vi.setSystemTime(start);
    expect(effectivePlan(user, { communityWoundDown: true })).toBe("MAX");
    expect(isCreatorRolloutTrialActive({ ...user, creatorTrialCompletedAt: start }, start)).toBe(false);
  });
  it("expires exactly at the boundary and pauses unpublished work", () => {
    expect(isTrialFunded(user, new Date(end.getTime() - 1))).toBe(true);
    expect(isTrialFunded(user, end)).toBe(false);
    expect(needsTrialDecision(user, end)).toBe(true);
    expect(unpaidTrialOverAt(user, end)).toBe(true);
    expect(unpaidTrialOverAt({ ...user, creatorTrialCompletedAt: end }, end)).toBe(false);
  });
  it("does not change admins or ordinary paid users", () => {
    expect(isTrialFunded({ ...user, plan: "ADMIN" }, start)).toBe(false);
    expect(needsTrialDecision({ ...user, plan: "ADMIN" }, end)).toBe(false);
    expect(isTrialFunded({ ...user, creatorTrialAcceptedAt: null }, start)).toBe(false);
  });
});
