/**
 * Durability tests for the dual-account PERMANENT-MAX placement (owner
 * directive). A qualifying enable writes plan="MAX",
 * stripeSubscriptionId=DUAL_ACCOUNT_SUBSCRIPTION_ID, trialDecisionMade=true.
 *
 * The whole point of the sentinel (vs the old 7-day trial): effectivePlan must
 * resolve to MAX *forever* — never demote to FREE at trial-end — so the account
 * keeps the MAX campaign limit (10) indefinitely. These tests pin that with the
 * wall clock advanced well beyond any 7-day trial window.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import {
  DUAL_ACCOUNT_SUBSCRIPTION_ID,
  effectivePlan,
  PLAN_LIMITS,
  type EffectivePlanUser,
} from "@/lib/plan";
import { needsTrialDecision } from "@/lib/trial-gate";

/** A row exactly as the enable-creator MAX placement writes it. */
const placed: EffectivePlanUser = {
  plan: "MAX",
  trialEndsAt: null,
  stripeSubscriptionId: DUAL_ACCOUNT_SUBSCRIPTION_ID,
  trialDecisionMade: true,
};

afterEach(() => {
  vi.useRealTimers();
});

describe("dual-account permanent MAX — effectivePlan never demotes", () => {
  it("resolves to MAX immediately after placement", () => {
    expect(effectivePlan(placed)).toBe("MAX");
  });

  it("STILL resolves to MAX with the clock 30 days out (well past any 7-day trial)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.now() + 30 * 24 * 60 * 60 * 1000));
    expect(effectivePlan(placed)).toBe("MAX");
  });

  it("still MAX even if a stale future trialEndsAt is also present, then expires", () => {
    // Belt-and-suspenders: even a stored trialEndsAt that later expires can't
    // demote, because the sentinel sub makes needsTrialDecision false and the
    // plan stays MAX.
    const withTrial: EffectivePlanUser = {
      ...placed,
      trialEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    };
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.now() + 60 * 24 * 60 * 60 * 1000));
    expect(effectivePlan(withTrial)).toBe("MAX");
  });
});

describe("dual-account permanent MAX — trial gate never fires", () => {
  it("needsTrialDecision is false (sentinel sub is treated as subscribed)", () => {
    expect(needsTrialDecision(placed)).toBe(false);
    // ...and still false far in the future.
    expect(
      needsTrialDecision(placed, new Date(Date.now() + 90 * 24 * 60 * 60 * 1000)),
    ).toBe(false);
  });
});

describe("dual-account permanent MAX — campaign limit is the MAX limit", () => {
  it("⬅️ 2026-08-08: MAX's campaign cap is UNLIMITED, and that is what a placed account resolves to", () => {
    // Was `toBe(10)`. Normal campaigns cost Ripple nothing, so every sold tier
    // is uncapped; the cost that DOES exist moved to BOOSTED campaigns, a
    // separate axis (lib/plan/boosted-campaigns.ts). What this test is FOR is
    // unchanged and is the second assertion: a dual-account placement resolves
    // to the MAX limit, whatever that limit happens to be.
    expect(PLAN_LIMITS.MAX.campaigns).toBe(Infinity);
    const plan = effectivePlan(placed);
    expect(PLAN_LIMITS[plan].campaigns).toBe(PLAN_LIMITS.MAX.campaigns);
  });
});
