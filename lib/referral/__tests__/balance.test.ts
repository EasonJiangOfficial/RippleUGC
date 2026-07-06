/**
 * Tests for referral available balance math.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const aggregateCommission = vi.fn();
const aggregateWithdrawal = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    referralCommission: {
      aggregate: (...args: unknown[]) => aggregateCommission(...args),
    },
    referralWithdrawal: {
      aggregate: (...args: unknown[]) => aggregateWithdrawal(...args),
    },
  },
}));

import { computeAvailableBalance } from "@/lib/referral/balance";

describe("computeAvailableBalance", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns approved commissions when no withdrawals are reserved", async () => {
    aggregateCommission.mockResolvedValue({ _sum: { amountCents: 7500 } });
    aggregateWithdrawal.mockResolvedValue({ _sum: { amountCents: null } });

    await expect(computeAvailableBalance("ref_1")).resolves.toBe(7500);

    expect(aggregateCommission).toHaveBeenCalledWith({
      where: { referrerId: "ref_1", status: "APPROVED" },
      _sum: { amountCents: true },
    });
    expect(aggregateWithdrawal).toHaveBeenCalledWith({
      where: {
        userId: "ref_1",
        status: { in: ["PENDING", "PROCESSING"] },
      },
      _sum: { amountCents: true },
    });
  });

  it("subtracts pending and processing withdrawal batches", async () => {
    aggregateCommission.mockResolvedValue({ _sum: { amountCents: 10_000 } });
    aggregateWithdrawal.mockResolvedValue({ _sum: { amountCents: 3500 } });

    await expect(computeAvailableBalance("ref_1")).resolves.toBe(6500);
  });

  it("never returns a negative balance", async () => {
    aggregateCommission.mockResolvedValue({ _sum: { amountCents: 1000 } });
    aggregateWithdrawal.mockResolvedValue({ _sum: { amountCents: 5000 } });

    await expect(computeAvailableBalance("ref_1")).resolves.toBe(0);
  });
});
