import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ update: vi.fn(async () => ({})), execute: vi.fn(async (..._args: unknown[]) => 1), transaction: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: mocks.transaction } }));
import { persistCreatorTrialPlanChoice } from "../creator-trial-plan-choice";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.update.mockResolvedValue({});
  mocks.transaction.mockImplementation(async (body) => body({ user: { update: mocks.update }, $executeRaw: mocks.execute }));
});
describe("atomic paid-plan completion", () => {
  it("writes paid entitlement before the marker on the same transaction client", async () => {
    await persistCreatorTrialPlanChoice("creator", { plan: "MAX", stripeSubscriptionId: "sub_paid" });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.update).toHaveBeenCalledWith({ where: { id: "creator" }, data: { plan: "MAX", stripeSubscriptionId: "sub_paid" } });
    expect(mocks.update.mock.invocationCallOrder[0]).toBeLessThan(mocks.execute.mock.invocationCallOrder[0]);
    const [parts, id] = mocks.execute.mock.calls[0] as unknown as [string[], string];
    const sql = parts.join("?");
    expect(id).toBe("creator");
    expect(sql).toContain('"creatorTrialOfferAt" <= NOW()');
    expect(sql).toContain('"creatorTrialCompletedAt" IS NULL');
    expect(sql).not.toMatch(/stripeSubscriptionId|trialEndsAt|creatorTrialAcceptedAt/);
  });
  it("never completes a trial if persisting the purchased plan fails", async () => {
    mocks.update.mockRejectedValueOnce(new Error("write failed"));
    await expect(persistCreatorTrialPlanChoice("creator", { plan: "MAX" })).rejects.toThrow("write failed");
    expect(mocks.execute).not.toHaveBeenCalled();
  });
});
