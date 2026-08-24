/**
 * Tests for referral withdrawal — balance, request flow, and webhooks.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";

const mockIsActive = vi.fn();
const mockGetSettings = vi.fn();
const mockComputeBalance = vi.fn();
const mockCreateTransfer = vi.fn();
const mockAggregateWithdrawal = vi.fn();
const mockFindAccount = vi.fn();
const mockTransaction = vi.fn();
const mockWithdrawalUpdate = vi.fn();
const mockWithdrawalUpdateMany = vi.fn();
const mockCommissionUpdateMany = vi.fn();
// Codex D1/D6: an INDETERMINATE createTransfer failure alerts instead of
// releasing — the classifier itself is pure and NOT mocked (driven by err.type).
const mockRecordAlert = vi.fn();

vi.mock("@/lib/referral/settings", () => ({
  isReferralProgramActive: () => mockIsActive(),
  getReferralProgramSettings: () => mockGetSettings(),
}));

vi.mock("@/lib/referral/balance", () => ({
  computeAvailableBalance: (...args: unknown[]) => mockComputeBalance(...args),
}));

vi.mock("@/lib/stripe/connect", () => ({
  createTransfer: (...args: unknown[]) => mockCreateTransfer(...args),
}));

vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: vi.fn(async () => true),
  getSiteSettings: vi.fn(),
  invalidateSettingsCache: vi.fn(),
}));

vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
  }),
);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    referralWithdrawal: {
      aggregate: (...args: unknown[]) => mockAggregateWithdrawal(...args),
      update: (...args: unknown[]) => mockWithdrawalUpdate(...args),
      updateMany: (...args: unknown[]) => mockWithdrawalUpdateMany(...args),
    },
    connectedPayoutAccount: {
      findUnique: (...args: unknown[]) => mockFindAccount(...args),
    },
    referralCommission: {
      updateMany: (...args: unknown[]) => mockCommissionUpdateMany(...args),
    },
    $transaction: (...args: unknown[]) => mockTransaction(...args),
  },
}));

import {
  ReferralWithdrawalError,
  getReferralBalanceSummary,
  handleReferralTransferWebhook,
  referralWithdrawIdempotencyKey,
  requestReferralWithdrawal,
} from "@/lib/referral/withdraw";

describe("referralWithdrawIdempotencyKey", () => {
  it("prefixes the withdrawal id", () => {
    expect(referralWithdrawIdempotencyKey("wd_1")).toBe("referral:withdraw:wd_1");
  });
});

describe("getReferralBalanceSummary", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockComputeBalance.mockResolvedValue(5000);
    mockGetSettings.mockResolvedValue({ minWithdrawalCents: 2500 });
    mockAggregateWithdrawal
      .mockResolvedValueOnce({ _sum: { amountCents: 1000 } })
      .mockResolvedValueOnce({ _sum: { amountCents: 7500 } });
    mockFindAccount.mockResolvedValue({
      status: "READY",
      payoutsEnabled: true,
      transfersActive: true,
    });
  });

  it("returns available, pending, paid, and connect readiness", async () => {
    const summary = await getReferralBalanceSummary("creator_1");

    expect(summary).toEqual({
      availableCents: 5000,
      pendingCents: 1000,
      paidCents: 7500,
      minWithdrawalCents: 2500,
      connectReady: true,
    });
  });
});

describe("requestReferralWithdrawal", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockIsActive.mockResolvedValue(true);
    mockGetSettings.mockResolvedValue({ minWithdrawalCents: 2500 });
    mockComputeBalance.mockResolvedValue(5000);
    mockFindAccount.mockResolvedValue({
      stripeAccountId: "acct_123",
      status: "READY",
      payoutsEnabled: true,
      transfersActive: true,
    });
    mockCreateTransfer.mockResolvedValue({ id: "tr_123" });
    mockWithdrawalUpdate.mockResolvedValue({});
    mockCommissionUpdateMany.mockResolvedValue({ count: 1 });
    mockWithdrawalUpdateMany.mockResolvedValue({ count: 1 });
  });

  it("rejects when balance is below the minimum", async () => {
    mockComputeBalance.mockResolvedValue(1000);

    await expect(requestReferralWithdrawal("creator_1")).rejects.toMatchObject({
      code: "BELOW_MINIMUM",
    });
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("rejects when Connect is not ready", async () => {
    mockFindAccount.mockResolvedValue({
      status: "PENDING",
      payoutsEnabled: false,
      transfersActive: false,
    });

    await expect(requestReferralWithdrawal("creator_1")).rejects.toMatchObject({
      code: "CONNECT_NOT_READY",
    });
  });

  it("creates a withdrawal, links commissions, and starts a transfer", async () => {
    const created = {
      id: "wd_abc",
      userId: "creator_1",
      amountCents: 5000,
      status: "PROCESSING",
      idempotencyKey: "referral:withdraw:wd_abc",
    };

    mockTransaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn({
        referralWithdrawal: {
          count: vi.fn().mockResolvedValue(0),
          create: vi.fn().mockResolvedValue({
            ...created,
            amountCents: 0,
            status: "PENDING",
          }),
          update: vi.fn().mockResolvedValue(created),
        },
        referralCommission: {
          updateMany: vi.fn().mockResolvedValue({ count: 2 }),
          aggregate: vi.fn().mockResolvedValue({
            _sum: { amountCents: 5000 },
          }),
        },
      }),
    );

    const result = await requestReferralWithdrawal("creator_1");

    expect(result).toEqual({
      withdrawalId: "wd_abc",
      amountCents: 5000,
      status: "PROCESSING",
      stripeTransferId: "tr_123",
    });
    expect(mockCreateTransfer).toHaveBeenCalledWith(
      expect.objectContaining({
        amountCents: 5000,
        destinationAccountId: "acct_123",
        idempotencyKey: "referral:withdraw:wd_abc",
        metadata: expect.objectContaining({
          type: "referral_withdrawal",
          userId: "creator_1",
          referralWithdrawalId: "wd_abc",
        }),
      }),
    );
    expect(mockWithdrawalUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "wd_abc",
        status: "PROCESSING",
        stripeTransferId: null,
      },
      data: {
        stripeTransferId: "tr_123",
        failureReason: null,
      },
    });
  });

  it("blocks a second in-flight withdrawal", async () => {
    mockTransaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn({
        referralWithdrawal: {
          count: vi.fn().mockResolvedValue(1),
        },
      }),
    );

    await expect(requestReferralWithdrawal("creator_1")).rejects.toMatchObject({
      code: "IN_PROGRESS",
    });
  });

  it("marks failed and releases commissions when Stripe DEFINITELY rejects the transfer", async () => {
    const created = {
      id: "wd_fail",
      userId: "creator_1",
      amountCents: 5000,
      status: "PROCESSING",
      idempotencyKey: "referral:withdraw:wd_fail",
    };

    mockTransaction.mockImplementationOnce(async (fn: (tx: unknown) => unknown) =>
      fn({
        referralWithdrawal: {
          count: vi.fn().mockResolvedValue(0),
          create: vi.fn().mockResolvedValue({
            ...created,
            amountCents: 0,
            status: "PENDING",
          }),
          update: vi.fn().mockResolvedValue(created),
        },
        referralCommission: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          aggregate: vi.fn().mockResolvedValue({
            _sum: { amountCents: 5000 },
          }),
        },
      }),
    );

    const releaseCommissions = vi.fn().mockResolvedValue({ count: 1 });
    const markFailed = vi.fn().mockResolvedValue({});
    mockTransaction.mockImplementationOnce(async (fn: (tx: unknown) => unknown) =>
      fn({
        referralCommission: {
          updateMany: releaseCommissions,
        },
        referralWithdrawal: {
          update: markFailed,
        },
      }),
    );

    // Codex D1/D6: only a POSITIVE Stripe rejection (err.type set) is DEFINITE —
    // safe to fail + release the claims.
    mockCreateTransfer.mockRejectedValue(
      Object.assign(new Error("Stripe down"), { type: "StripeInvalidRequestError" }),
    );

    await expect(requestReferralWithdrawal("creator_1")).rejects.toThrow("Stripe down");
    expect(mockTransaction).toHaveBeenCalledTimes(2);
    expect(releaseCommissions).toHaveBeenCalledWith({
      where: { withdrawalId: "wd_fail" },
      data: { withdrawalId: null },
    });
    expect(markFailed).toHaveBeenCalledWith({
      where: { id: "wd_fail" },
      data: {
        status: "FAILED",
        failureReason: "Stripe down",
      },
    });
    expect(mockWithdrawalUpdateMany).not.toHaveBeenCalled();
    // A definite rejection never fires the indeterminate-hold alert.
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("Codex D1/D6 test 2: an INDETERMINATE Stripe error holds the withdrawal PROCESSING (no release) and alerts", async () => {
    const created = {
      id: "wd_indet",
      userId: "creator_1",
      amountCents: 5000,
      status: "PROCESSING",
      idempotencyKey: "referral:withdraw:wd_indet",
    };

    // Only ONE $transaction is queued — the initial claim tx. Codex D1/D6: an
    // indeterminate result must NOT open a second (release) transaction; the
    // claims stay reserved (double-pay guard) and the reconciler adopts-or-fails
    // it later against Stripe by transfer_group.
    mockTransaction.mockImplementationOnce(async (fn: (tx: unknown) => unknown) =>
      fn({
        referralWithdrawal: {
          count: vi.fn().mockResolvedValue(0),
          create: vi.fn().mockResolvedValue({
            ...created,
            amountCents: 0,
            status: "PENDING",
          }),
          update: vi.fn().mockResolvedValue(created),
        },
        referralCommission: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          aggregate: vi.fn().mockResolvedValue({
            _sum: { amountCents: 5000 },
          }),
        },
      }),
    );

    // A plain Error (no .type) — Stripe's connection/5xx/timeout/unknown class.
    mockCreateTransfer.mockRejectedValue(new Error("socket hang up"));

    await expect(requestReferralWithdrawal("creator_1")).rejects.toThrow(
      "socket hang up",
    );

    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(mockWithdrawalUpdateMany).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "ERROR",
        source: "api/referral-withdrawal",
        code: "REFERRAL_WITHDRAWAL_INDETERMINATE_HELD",
        entityType: "referralWithdrawal",
        entityId: "wd_indet",
      }),
    );
  });

  it("keeps commissions reserved when local transfer id update fails after Stripe accepts", async () => {
    const created = {
      id: "wd_confirm_pending",
      userId: "creator_1",
      amountCents: 5000,
      status: "PROCESSING",
      idempotencyKey: "referral:withdraw:wd_confirm_pending",
    };

    mockTransaction.mockImplementationOnce(async (fn: (tx: unknown) => unknown) =>
      fn({
        referralWithdrawal: {
          count: vi.fn().mockResolvedValue(0),
          create: vi.fn().mockResolvedValue({
            ...created,
            amountCents: 0,
            status: "PENDING",
          }),
          update: vi.fn().mockResolvedValue(created),
        },
        referralCommission: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          aggregate: vi.fn().mockResolvedValue({
            _sum: { amountCents: 5000 },
          }),
        },
      }),
    );
    mockWithdrawalUpdateMany.mockRejectedValueOnce(new Error("DB down"));
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await requestReferralWithdrawal("creator_1");

    expect(result.stripeTransferId).toBe("tr_123");
    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(consoleSpy).toHaveBeenCalled();
    consoleSpy.mockRestore();
  });
});

describe("handleReferralTransferWebhook", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockWithdrawalUpdateMany.mockResolvedValue({ count: 1 });
    mockCommissionUpdateMany.mockResolvedValue({ count: 2 });
    mockTransaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn({
        referralWithdrawal: {
          updateMany: (...args: unknown[]) => mockWithdrawalUpdateMany(...args),
        },
        referralCommission: {
          updateMany: (...args: unknown[]) => mockCommissionUpdateMany(...args),
        },
      }),
    );
  });

  it("ignores non-referral transfers", async () => {
    const transfer = {
      id: "tr_1",
      metadata: { type: "pay_cycle_payout" },
    } as unknown as Stripe.Transfer;

    await expect(
      handleReferralTransferWebhook(transfer, "transfer.created"),
    ).resolves.toEqual({ count: 0 });
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("marks withdrawal and commissions paid on transfer.paid", async () => {
    const transfer = {
      id: "tr_ref",
      amount: 5000,
      transfer_group: "referral_withdrawal_wd_1",
      metadata: {
        type: "referral_withdrawal",
        userId: "creator_1",
        referralWithdrawalId: "wd_1",
      },
    } as unknown as Stripe.Transfer;

    await expect(
      handleReferralTransferWebhook(transfer, "transfer.paid"),
    ).resolves.toEqual({ count: 1 });

    expect(mockWithdrawalUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "wd_1",
        userId: "creator_1",
        amountCents: 5000,
        status: { in: ["PENDING", "PROCESSING"] },
        OR: [{ stripeTransferId: null }, { stripeTransferId: "tr_ref" }],
      },
      data: expect.objectContaining({ status: "PAID", stripeTransferId: "tr_ref" }),
    });
    expect(mockCommissionUpdateMany).toHaveBeenCalledWith({
      where: { withdrawalId: "wd_1" },
      data: expect.objectContaining({ status: "PAID" }),
    });
  });

  it("releases commissions on transfer.failed", async () => {
    const transfer = {
      id: "tr_ref",
      amount: 5000,
      transfer_group: "referral_withdrawal_wd_1",
      metadata: {
        type: "referral_withdrawal",
        userId: "creator_1",
        referralWithdrawalId: "wd_1",
      },
    } as unknown as Stripe.Transfer;

    await expect(
      handleReferralTransferWebhook(transfer, "transfer.failed"),
    ).resolves.toEqual({ count: 1 });

    expect(mockWithdrawalUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "wd_1",
        userId: "creator_1",
        amountCents: 5000,
        status: { in: ["PENDING", "PROCESSING", "PAID"] },
        OR: [{ stripeTransferId: null }, { stripeTransferId: "tr_ref" }],
      },
      data: expect.objectContaining({ status: "FAILED" }),
    });
    expect(mockCommissionUpdateMany).toHaveBeenCalledWith({
      where: { withdrawalId: "wd_1" },
      data: {
        status: "APPROVED",
        withdrawalId: null,
        paidAt: null,
      },
    });
  });

  it("ignores connected-account scoped referral transfer events", async () => {
    const transfer = {
      id: "tr_ref",
      amount: 5000,
      transfer_group: "referral_withdrawal_wd_1",
      metadata: {
        type: "referral_withdrawal",
        userId: "creator_1",
        referralWithdrawalId: "wd_1",
      },
    } as unknown as Stripe.Transfer;

    await expect(
      handleReferralTransferWebhook(transfer, "transfer.created", "acct_connected"),
    ).resolves.toEqual({ count: 0 });
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("ignores referral transfer events with a mismatched transfer group", async () => {
    const transfer = {
      id: "tr_ref",
      amount: 5000,
      transfer_group: "pay_cycle_pc_1",
      metadata: {
        type: "referral_withdrawal",
        userId: "creator_1",
        referralWithdrawalId: "wd_1",
      },
    } as unknown as Stripe.Transfer;

    await expect(
      handleReferralTransferWebhook(transfer, "transfer.created"),
    ).resolves.toEqual({ count: 0 });
    expect(mockTransaction).not.toHaveBeenCalled();
  });
});
