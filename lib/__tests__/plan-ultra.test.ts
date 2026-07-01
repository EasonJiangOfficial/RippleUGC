/**
 * ULTRA tier — Phase-0 plan-gate pins (the audit's exit-gate tests: the
 * `satisfies Record<Plan>` only guards lib/plan.ts, so behavior must be
 * pinned explicitly).
 */
import { describe, it, expect } from "vitest";
import { effectivePlan, PLAN_LIMITS } from "@/lib/plan";
import { PLAN_LIMITS as MARKETED } from "@/lib/plan-features";

describe("ULTRA plan limits", () => {
  it("backend ULTRA limits mirror the marketed (enforcement-only) ultra entry", () => {
    expect(PLAN_LIMITS.ULTRA).toEqual(MARKETED.ultra);
  });

  it("ULTRA disables bot warmups outright (VA-managed on Ultra)", () => {
    expect(PLAN_LIMITS.ULTRA.warmupsPerDay).toBe(0);
  });
});

describe("effectivePlan — ULTRA passthrough", () => {
  it("passes ULTRA through untouched", () => {
    expect(
      effectivePlan({
        plan: "ULTRA",
        trialEndsAt: null,
        stripeSubscriptionId: null,
        trialDecisionMade: false,
      }),
    ).toBe("ULTRA");
  });

  it("an EXPIRED trial + undecided user stays ULTRA (never trial-downgraded to FREE)", () => {
    // Branch-ordering pin: the ULTRA check must run BEFORE needsTrialDecision —
    // an apply-approved Ultra creator whose original signup trial lapsed must
    // not fall into the FREE trial-decision gate.
    expect(
      effectivePlan({
        plan: "ULTRA",
        trialEndsAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
        stripeSubscriptionId: null,
        trialDecisionMade: false,
      }),
    ).toBe("ULTRA");
  });

  it("an ACTIVE trial does not mask ULTRA down to MAX", () => {
    expect(
      effectivePlan({
        plan: "ULTRA",
        trialEndsAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        stripeSubscriptionId: null,
        trialDecisionMade: false,
      }),
    ).toBe("ULTRA");
  });
});
