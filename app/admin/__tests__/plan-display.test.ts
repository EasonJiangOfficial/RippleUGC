import { describe, expect, it } from "vitest";
import { adminPlanDisplay } from "../plan-display";

const now = new Date("2026-09-24T12:00:00Z");
const base = { plan: "MAX", adminRole: "USER", trialDecisionMade: false, stripeSubscriptionId: null };

describe("adminPlanDisplay", () => {
  it("shows active and expired unconverted MAX trials as trials", () => {
    expect(adminPlanDisplay({ ...base, trialEndsAt: new Date("2026-09-25T00:00:00Z") }, now)).toBe("Trial");
    expect(adminPlanDisplay({ ...base, trialEndsAt: new Date("2026-09-23T00:00:00Z") }, now)).toBe("Trial over");
  });
  it("keeps a subscription, admin grant, and unverified tier distinct", () => {
    expect(adminPlanDisplay({ ...base, trialEndsAt: null, stripeSubscriptionId: "sub_123" }, now)).toBe("MAX · subscription");
    expect(adminPlanDisplay({ ...base, trialEndsAt: null, stripeSubscriptionId: "admin-override" }, now)).toBe("MAX · grant");
    expect(adminPlanDisplay({ ...base, trialEndsAt: null, stripeSubscriptionId: "dual-account-max" }, now)).toBe("MAX · grant");
    expect(adminPlanDisplay({ ...base, trialEndsAt: null, creatorTrialAcceptedAt: new Date("2026-09-23T12:00:00Z") }, now)).toBe("Trial");
    expect(adminPlanDisplay({ ...base, trialEndsAt: null }, now)).toBe("MAX · no subscription");
    expect(adminPlanDisplay({ ...base, trialEndsAt: new Date("2026-09-25T00:00:00Z"), trialDecisionMade: true }, now)).toBe("Trial");
  });
  it("does not call a completed rollout an expired unresolved trial", () => {
    expect(adminPlanDisplay({ ...base, trialEndsAt: null, creatorTrialAcceptedAt: new Date("2026-09-01T12:00:00Z"), creatorTrialCompletedAt: new Date("2026-09-02T12:00:00Z") }, now)).toBe("MAX · no subscription");
    expect(adminPlanDisplay({ ...base, trialEndsAt: new Date("2026-09-25T00:00:00Z"), creatorTrialAcceptedAt: new Date("2026-09-23T12:00:00Z"), creatorTrialCompletedAt: new Date("2026-09-24T01:00:00Z") }, now)).toBe("MAX · no subscription");
    expect(adminPlanDisplay({ ...base, plan: "FREE", trialEndsAt: null, creatorTrialAcceptedAt: new Date("2026-09-01T12:00:00Z"), creatorTrialCompletedAt: new Date("2026-09-02T12:00:00Z") }, now)).toBe("FREE");
  });
});
