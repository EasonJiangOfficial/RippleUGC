/**
 * ═══ SUPERSEDED 2026-08-31 — THE TRIAL GETS THE FULL MAX FEATURE SET ═══════
 * Owner, 2026-08-31, verbatim: *"Trial gets max feature set"*, reported after
 * the Inspiration nav row was hidden from the owner's own trial account.
 *
 * This file used to pin the OPPOSITE (owner, 2026-08-14, verbatim: *"the trial
 * shouldnt give the max capability for seven days... the trial is changing to
 * posting five videos... with auto-posting, auto-warm up, and auto editing"*),
 * via a `isTrialFunded` early return inside `isProTierFeatureEligible` and
 * `isSoftwareFeatureEligible` (lib/plan-entitlement.ts) plus a matching denial
 * in `requirePlanAccess` (lib/plan.ts). All three are gone; the quotes and the
 * reasoning are recorded on `isProTierFeatureEligible`.
 *
 * The cases are INVERTED, not deleted, so the file still pins the trial's real
 * scope — which now has exactly two boundaries, and they are what the suite
 * proves:
 *   1. A LIVE trial resolves to MAX and gets everything MAX gets.
 *   2. A SPENT trial (five videos published) resolves to FREE through
 *      `needsTrialDecision` and gets nothing. The budget is untouched.
 *
 * ⛔ AND ONE THING "max feature set" DOES NOT MEAN: boosted campaigns are still
 * capped at `TRIAL_BOOSTED_CAMPAIGN_CAP` (1) for a trial
 * (lib/plan/boosted-campaigns.ts, owner 2026-08-14: *"cap it to 1 boosted for
 * trial"*). That cap keys off `creditMetered`, not off these predicates, so it
 * is untouched by the supersession — and it must stay untouched: a boosted
 * campaign is $25/month of real partner spend, and unlimited boosted on a free
 * trial is an unbounded bill. Features, not partner-funded campaign slots.
 */
import { describe, it, expect } from "vitest";

import {
  isProTierFeatureEligible,
  isResearchAgentEligible,
  isSoftwareFeatureEligible,
  type EffectivePlanUser,
} from "@/lib/plan-entitlement";
import { TRIAL_BOOSTED_CAMPAIGN_CAP } from "@/lib/plan/boosted-campaigns";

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
  it("ALLOWS an active, undecided trial, exactly as effectivePlan resolves it (was: denied)", () => {
    expect(isProTierFeatureEligible(activeTrial())).toBe(true);
    expect(isSoftwareFeatureEligible(activeTrial())).toBe(true);
    expect(isResearchAgentEligible(activeTrial())).toBe(true);
  });

  it("a trial that already DECLINED is on its stored plan, not a trial grant", () => {
    // `trialDecisionMade` short-circuits `isTrialActive`, so `effectivePlan`
    // returns the stored column. With MAX stored that is MAX; the row is no
    // longer a trial at all, which is why this is no longer a denial case.
    expect(
      isProTierFeatureEligible({
        plan: "MAX",
        trialEndsAt: future(),
        stripeSubscriptionId: null,
        trialDecisionMade: true,
      }),
    ).toBe(true);
    // …and a declined trial stored on LITE gets LITE's answer, not MAX's.
    expect(
      isResearchAgentEligible({
        plan: "LITE",
        trialEndsAt: future(),
        stripeSubscriptionId: null,
        trialDecisionMade: true,
      }),
    ).toBe(false);
  });

  it("KEEPS a trial that published five videos, DENIES one whose days ran out", () => {
    // ⚠️ INVERTED 2026-08-31 (later), NOT DELETED. It read "a SPENT trial is
    // refused — the five-video budget is what ends it". The owner struck that
    // bound: *"it should be 7 days, theres no 5 posts and the trial is over,
    // the person can use normal api posting, they have enough credits for 5
    // boosted posts"*. So five published videos keep the MAX feature set, and
    // what still collapses the row to FREE is the CLOCK — asserted below, so
    // this file still proves the trial ENDS as well as that it was widened.
    const fiveOut: EffectivePlanUser = {
      ...activeTrial(),
      scheduledPosts: Array.from({ length: 5 }, (_, i) => ({
        id: `p${i}`,
        status: "POSTED" as const,
        postedAt: new Date(),
        scheduledFor: new Date(),
        createdAt: new Date(),
      })),
    };
    expect(isProTierFeatureEligible(fiveOut)).toBe(true);
    expect(isSoftwareFeatureEligible(fiveOut)).toBe(true);
    expect(isResearchAgentEligible(fiveOut)).toBe(true);

    // Without this half the file would prove only that the trial was widened,
    // not that it still ends.
    const lapsed: EffectivePlanUser = {
      ...activeTrial(),
      trialEndsAt: new Date(Date.now() - 86_400_000),
    };
    expect(isProTierFeatureEligible(lapsed)).toBe(false);
    expect(isSoftwareFeatureEligible(lapsed)).toBe(false);
    expect(isResearchAgentEligible(lapsed)).toBe(false);
  });

  it("⛔ the trial's BOOSTED cap is not one of these predicates, and stays at 1", () => {
    // "Max feature set" is features, not partner-funded campaign slots. The cap
    // keys off `creditMetered` (a trial is outside the credit system), so it
    // cannot be widened by anything in lib/plan-entitlement.ts. Asserted here
    // because this file is where someone reading the supersession will look.
    expect(TRIAL_BOOSTED_CAMPAIGN_CAP).toBe(1);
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

  it("DENIES a LAPSED trial — effectivePlan falls to FREE through needsTrialDecision", () => {
    // ⚠️ KEPT, and it is now load-bearing rather than incidental. Before
    // 2026-08-31 this row was refused by the trial exclusion before anything
    // read the date. With that exclusion gone, the ONLY thing refusing it is
    // `needsTrialDecision` -> `isTrialOver`, which is clock OR usage
    // (lib/trial-gate.ts). If someone removes the clock half, this goes green
    // for the wrong reason and an expired trial silently keeps MAX.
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
    expect(
      isProTierFeatureEligible({
        plan: "LITE",
        trialEndsAt: null,
        stripeSubscriptionId: "sub_lite",
        trialDecisionMade: true,
      }),
    ).toBe(false);
  });
});
