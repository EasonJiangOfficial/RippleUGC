import { beforeEach, describe, expect, it, vi } from "vitest";

const updateMany = vi.fn();
vi.mock("@/lib/prisma", () => ({ prisma: { user: { updateMany: (...args: unknown[]) => updateMany(...args) } } }));

import { downgradeExpiredUnpaidMax } from "../unpaid-trial-downgrade";

describe("expired unpaid MAX persistence", () => {
  beforeEach(() => updateMany.mockReset());

  it("atomically changes only an expired unpaid trial to FREE", async () => {
    updateMany.mockResolvedValueOnce({ count: 1 });
    const now = new Date("2026-09-24T20:00:00.000Z");
    await expect(downgradeExpiredUnpaidMax("creator", now)).resolves.toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: "creator", plan: "MAX", OR: [{ role: "CREATOR" }, { role: "BRAND", isCreatorEnabled: true }], adminRole: { not: "ADMIN" },
        isCoachingAccount: false, stripeSubscriptionId: null, stripeCustomerId: null,
        AND: [{ OR: [
          { creatorTrialAcceptedAt: { lte: new Date("2026-09-17T20:00:00.000Z") } },
          { creatorTrialAcceptedAt: null, trialEndsAt: { lte: now } },
          {
            creatorTrialAcceptedAt: null,
            creatorTrialCompletedAt: null,
            creatorTrialOfferAt: { lte: now },
          },
        ] }],
      },
      data: { plan: "FREE" },
    });
  });

  it("is a no-op after a concurrent subscription, grant, or prior downgrade wins", async () => {
    updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(downgradeExpiredUnpaidMax("creator")).resolves.toBe(false);
  });

  it("pins a verified Stripe customer to the atomic write", async () => {
    updateMany.mockResolvedValueOnce({ count: 1 });
    await downgradeExpiredUnpaidMax("creator", new Date("2026-09-24T20:00:00Z"), "cus_verified");
    expect(updateMany.mock.calls[0][0].where.stripeCustomerId).toBe("cus_verified");
    expect(updateMany.mock.calls[0][0].where.stripeSubscriptionId).toBeNull();
  });
});
