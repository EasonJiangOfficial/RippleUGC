import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    payoutTransfer: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { isConnectManagedPayout } from "@/lib/stripe/connect-guard";

describe("isConnectManagedPayout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.payoutTransfer.findUnique.mockResolvedValue(null);
  });

  it("returns false for a null/undefined payCycleId without touching the DB (ad-hoc payment)", async () => {
    await expect(isConnectManagedPayout(null, "u1")).resolves.toBe(false);
    await expect(isConnectManagedPayout(undefined, "u1")).resolves.toBe(false);
    expect(prismaMock.payoutTransfer.findUnique).not.toHaveBeenCalled();
  });

  it("returns false when the creator has no PayoutTransfer for the cycle (ineligible / legacy)", async () => {
    await expect(isConnectManagedPayout("pc_1", "u1")).resolves.toBe(false);
    expect(prismaMock.payoutTransfer.findUnique).toHaveBeenCalledWith({
      where: { payCycleId_userId: { payCycleId: "pc_1", userId: "u1" } },
      select: { transferStatus: true },
    });
  });

  it("returns true when a non-INELIGIBLE PayoutTransfer row exists for this creator + cycle", async () => {
    prismaMock.payoutTransfer.findUnique.mockResolvedValue({
      transferStatus: "PENDING",
    });
    await expect(isConnectManagedPayout("pc_1", "u1")).resolves.toBe(true);
  });

  it("returns false when the creator's only row is INELIGIBLE (never paid via Connect → payable via legacy)", async () => {
    prismaMock.payoutTransfer.findUnique.mockResolvedValue({
      transferStatus: "INELIGIBLE",
    });
    await expect(isConnectManagedPayout("pc_1", "u1")).resolves.toBe(false);
  });
});
