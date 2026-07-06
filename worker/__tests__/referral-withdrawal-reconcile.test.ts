/**
 * Tests for referral withdrawal reconciliation worker.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  referralWithdrawal: { findMany: vi.fn() },
}));

const withdrawMock = vi.hoisted(() => ({
  markUnsentWithdrawalFailed: vi.fn(),
  handleReferralTransferWebhook: vi.fn(),
}));

const stripeMock = vi.hoisted(() => ({
  transfers: { retrieve: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/referral/withdraw", () => withdrawMock);
vi.mock("@/lib/stripe", () => ({ stripe: stripeMock }));

import { recoverStuckReferralWithdrawals } from "@/worker/referral-withdrawal-reconcile";

beforeEach(() => {
  vi.clearAllMocks();
  withdrawMock.markUnsentWithdrawalFailed.mockResolvedValue(undefined);
  withdrawMock.handleReferralTransferWebhook.mockResolvedValue({ count: 1 });
});

describe("recoverStuckReferralWithdrawals", () => {
  it("marks stuck withdrawals without transfer id as failed", async () => {
    mockPrisma.referralWithdrawal.findMany.mockResolvedValue([
      { id: "wd-1", stripeTransferId: null },
    ]);

    const result = await recoverStuckReferralWithdrawals();

    expect(result).toEqual({ failed: 1, reconciled: 0 });
    expect(withdrawMock.markUnsentWithdrawalFailed).toHaveBeenCalledWith(
      "wd-1",
      "Timed out without Stripe transfer id",
    );
  });

  it("reconciles stuck withdrawals with transfer id via Stripe", async () => {
    mockPrisma.referralWithdrawal.findMany.mockResolvedValue([
      { id: "wd-2", stripeTransferId: "tr_1" },
    ]);
    stripeMock.transfers.retrieve.mockResolvedValue({
      id: "tr_1",
      reversed: false,
    });

    const result = await recoverStuckReferralWithdrawals();

    expect(result).toEqual({ failed: 0, reconciled: 1 });
    expect(stripeMock.transfers.retrieve).toHaveBeenCalledWith("tr_1");
    expect(withdrawMock.handleReferralTransferWebhook).toHaveBeenCalledWith(
      expect.objectContaining({ id: "tr_1" }),
      "transfer.created",
    );
  });
});
