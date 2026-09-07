import { describe, expect, it, vi } from "vitest";
const execute = vi.hoisted(() => vi.fn(async () => 1));
vi.mock("@/lib/prisma", () => ({ prisma: { $executeRaw: execute } }));
import { completeCreatorTrialPlanChoice } from "../creator-trial-plan-choice";
describe("explicit paid-plan completion", () => {
  it("CAS marks only an effective uncompleted offer and preserves all billing anchors", async () => {
    await completeCreatorTrialPlanChoice("creator");
    const [parts, id] = execute.mock.calls[0] as unknown as [string[], string];
    const sql = parts.join("?");
    expect(id).toBe("creator");
    expect(sql).toContain('"creatorTrialOfferAt" <= NOW()');
    expect(sql).toContain('"creatorTrialCompletedAt" IS NULL');
    expect(sql).not.toMatch(/stripeSubscriptionId|trialEndsAt|creatorTrialAcceptedAt/);
  });
});
