/**
 * Pins the trial's V2.1 entitlement scope (owner, 2026-08-14, verbatim: "the
 * trial shouldnt give the max capability for seven days... the trial is
 * changing to posting five videos... with auto-posting, auto-warm up, and
 * auto editing").
 *
 * `effectivePlan` still resolves an active, undecided trial to "MAX" — that is
 * UNCHANGED and covered by the existing trial-gate/premium-rail-gate suites.
 * This file pins the NARROWER question: `isProTierFeatureEligible`
 * (lib/plan-entitlement.ts), the predicate that stops a trial-funded MAX from
 * also reaching the PRO/MAX FEATURE SET (Drive import, inspiration/research
 * agent, AI Video Feedback, Discord/Slack auto-feedback) that was never part
 * of the five-video promise.
 */
import { describe, it, expect } from "vitest";

import {
  isProTierFeatureEligible,
  type EffectivePlanUser,
} from "@/lib/plan-entitlement";

const DAY = 24 * 60 * 60 * 1000;
const future = () => new Date(Date.now() + 5 * DAY);
const past = () => new Date(Date.now() - 5 * DAY);

function activeTrial(plan: EffectivePlanUser["plan"] = "MAX"): EffectivePlanUser {
  return {
    plan,
    trialEndsAt: future(),
    stripeSubscriptionId: null,
    trialDecisionMade: false,
  };
}

describe("isProTierFeatureEligible", () => {
  it("DENIES an active, undecided trial even though effectivePlan resolves MAX", () => {
    expect(isProTierFeatureEligible(activeTrial())).toBe(false);
  });

  it("DENIES a trial that already declined but is still within trialEndsAt (isTrialFunded ignores trialDecisionMade)", () => {
    expect(
      isProTierFeatureEligible({
        plan: "MAX",
        trialEndsAt: future(),
        stripeSubscriptionId: null,
        trialDecisionMade: true,
      }),
    ).toBe(false);
  });

  it("ALLOWS a genuinely paying PRO subscriber", () => {
    expect(
      isProTierFeatureEligible({
        plan: "PRO",
        trialEndsAt: null,
        stripeSubscriptionId: "sub_live123",
        trialDecisionMade: true,
      }),
    ).toBe(true);
  });

  it("ALLOWS a genuinely paying MAX subscriber, even with a stale future trialEndsAt", () => {
    // A real subscription always wins — isTrialFunded is false the moment
    // stripeSubscriptionId is truthy, regardless of trialEndsAt.
    expect(
      isProTierFeatureEligible({
        plan: "MAX",
        trialEndsAt: future(),
        stripeSubscriptionId: "sub_live456",
        trialDecisionMade: true,
      }),
    ).toBe(true);
  });

  it("ALLOWS ADMIN unconditionally", () => {
    expect(
      isProTierFeatureEligible({
        plan: "ADMIN",
        trialEndsAt: null,
        stripeSubscriptionId: null,
        trialDecisionMade: false,
      }),
    ).toBe(true);
  });

  it("DENIES a lapsed trial (effectivePlan falls to FREE, not admitted by isProTierPlan either)", () => {
    expect(
      isProTierFeatureEligible({
        plan: "MAX",
        trialEndsAt: past(),
        stripeSubscriptionId: null,
        trialDecisionMade: false,
      }),
    ).toBe(false);
  });

  it("DENIES LITE (a paid tier since V2, but not a PRO-tier feature member)", () => {
    // Cast, not a contextual literal: this worktree's generated Prisma client
    // predates the LITE tier (a pre-existing environment staleness — every
    // other "LITE" plan literal in this tree hits the same DbPlan mismatch),
    // so an inline object literal fails structural typing against
    // EffectivePlanUser.plan's raw DbPlan type. The assertion is a type-only
    // workaround; the runtime value and the behaviour under test are real.
    expect(
      isProTierFeatureEligible({
        plan: "LITE",
        trialEndsAt: null,
        stripeSubscriptionId: "sub_lite",
        trialDecisionMade: true,
      } as unknown as EffectivePlanUser),
    ).toBe(false);
  });
});
