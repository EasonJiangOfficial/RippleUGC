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
  // Codex D6: the reconciler now searches Stripe by transfer_group before
  // failing a null-stripeTransferId row — it imports this real helper's shape.
  referralTransferGroup: vi.fn((id: string) => `referral_withdrawal_${id}`),
}));

const stripeMock = vi.hoisted(() => ({
  transfers: { retrieve: vi.fn(), list: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/referral/withdraw", () => withdrawMock);
vi.mock("@/lib/stripe", () => ({ stripe: stripeMock }));

import { recoverStuckReferralWithdrawals } from "@/worker/referral-withdrawal-reconcile";

beforeEach(() => {
  vi.clearAllMocks();
  withdrawMock.markUnsentWithdrawalFailed.mockResolvedValue(undefined);
  withdrawMock.handleReferralTransferWebhook.mockResolvedValue({ count: 1 });
  withdrawMock.referralTransferGroup.mockImplementation(
    (id: string) => `referral_withdrawal_${id}`,
  );
});

describe("recoverStuckReferralWithdrawals", () => {
  it("marks stuck withdrawals without transfer id as failed", async () => {
    mockPrisma.referralWithdrawal.findMany.mockResolvedValue([
      { id: "wd-1", stripeTransferId: null },
    ]);
    // Codex D6: before failing, the reconciler searches Stripe by transfer_group.
    // No match → safe to fail.
    stripeMock.transfers.list.mockResolvedValue({ data: [] });

    const result = await recoverStuckReferralWithdrawals();

    expect(result).toEqual({ failed: 1, reconciled: 0 });
    expect(stripeMock.transfers.list).toHaveBeenCalledWith(
      expect.objectContaining({
        transfer_group: "referral_withdrawal_wd-1",
        limit: 100,
      }),
    );
    expect(withdrawMock.markUnsentWithdrawalFailed).toHaveBeenCalledWith(
      "wd-1",
      "Timed out without Stripe transfer id",
    );
  });

  it("Codex D6: adopts a matching Stripe transfer instead of failing when Stripe confirms one exists", async () => {
    mockPrisma.referralWithdrawal.findMany.mockResolvedValue([
      { id: "wd-3", stripeTransferId: null },
    ]);
    stripeMock.transfers.list.mockResolvedValue({
      data: [
        {
          id: "tr_adopted",
          reversed: false,
          metadata: { type: "referral_withdrawal", referralWithdrawalId: "wd-3" },
        },
      ],
    });

    const result = await recoverStuckReferralWithdrawals();

    expect(result).toEqual({ failed: 0, reconciled: 1 });
    expect(withdrawMock.handleReferralTransferWebhook).toHaveBeenCalledWith(
      expect.objectContaining({ id: "tr_adopted" }),
      "transfer.created",
    );
    expect(withdrawMock.markUnsentWithdrawalFailed).not.toHaveBeenCalled();
  });

  it("Codex D6: a transfers.list lookup failure leaves the row PROCESSING (neither failed nor reconciled)", async () => {
    mockPrisma.referralWithdrawal.findMany.mockResolvedValue([
      { id: "wd-4", stripeTransferId: null },
    ]);
    stripeMock.transfers.list.mockRejectedValue(new Error("stripe 500"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await recoverStuckReferralWithdrawals();

    expect(result).toEqual({ failed: 0, reconciled: 0 });
    expect(withdrawMock.markUnsentWithdrawalFailed).not.toHaveBeenCalled();
    expect(withdrawMock.handleReferralTransferWebhook).not.toHaveBeenCalled();
    errorSpy.mockRestore();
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
