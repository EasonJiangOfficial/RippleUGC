import { describe, expect, it } from "vitest";

import { effectiveCreatorPlan } from "@/lib/plan-entitlement";

const settled = (over: Record<string, unknown> = {}) => ({
  plan: "LITE" as const,
  creatorTrialAcceptedAt: null,
  creatorTrialCompletedAt: null,
  trialEndsAt: null,
  stripeSubscriptionId: null,
  trialDecisionMade: true,
  ...over,
});

describe("effectiveCreatorPlan", () => {
  it("maps a real ADMIN role to MAX for features (credits are exempt, not metered)", () => {
    expect(
      effectiveCreatorPlan(settled({ adminRole: "ADMIN" })),
    ).toBe("MAX");
  });

  it("does not grant the override to ordinary users", () => {
    expect(
      effectiveCreatorPlan(settled({ adminRole: "USER" })),
    ).toBe("LITE");
  });

  it("leaves a legacy plan-only ADMIN unmetered without the real role", () => {
    expect(
      effectiveCreatorPlan(settled({ plan: "ADMIN", adminRole: "USER" })),
    ).toBe("ADMIN");
  });
});
