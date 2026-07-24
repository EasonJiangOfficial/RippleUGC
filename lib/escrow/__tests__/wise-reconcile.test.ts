/**
 * Escrow epic (U4, round 2 — H9) — Wise AMBIGUOUS-outcome backstop tests.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPaymentFindMany = vi.hoisted(() => vi.fn());
const mockPaymentUpdateMany = vi.hoisted(() => vi.fn());
const mockReservationFindUnique = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    payment: {
      findMany: (...a: unknown[]) => mockPaymentFindMany(...a),
      updateMany: (...a: unknown[]) => mockPaymentUpdateMany(...a),
    },
    escrowReservation: {
      findUnique: (...a: unknown[]) => mockReservationFindUnique(...a),
    },
  },
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", () => ({ recordAlert: (...a: unknown[]) => mockRecordAlert(...a) }));

const mockPostLedgerEntry = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/ledger", () => ({
  postLedgerEntry: (...a: unknown[]) => mockPostLedgerEntry(...a),
}));

const mockGetWiseTransferStatus = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/wise-payouts", () => ({
  getWiseTransferStatusWithCredentials: (...a: unknown[]) => mockGetWiseTransferStatus(...a),
}));

const mockGetPlatformWiseCredentials = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/platform-credentials", () => ({
  getPlatformWiseCredentials: (...a: unknown[]) => mockGetPlatformWiseCredentials(...a),
}));

import { reconcileEscrowWiseAmbiguousPayouts } from "@/lib/escrow/wise-reconcile";

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    id: "pay-1",
    brandId: "brand-1",
    payCycleId: "cycle-1",
    amount: 50,
    transaction: { providerPayoutId: "999" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetPlatformWiseCredentials.mockReturnValue({
    configured: true,
    value: { apiToken: "tok", profileId: 42 },
  });
  mockPaymentFindMany.mockResolvedValue([]);
  mockPaymentUpdateMany.mockResolvedValue({ count: 1 });
  mockReservationFindUnique.mockResolvedValue({ id: "resv-1", escrowAccountId: "acct-1" });
  mockPostLedgerEntry.mockResolvedValue({ entry: {}, account: {}, duplicate: false });
  mockRecordAlert.mockResolvedValue(undefined);
});

describe("reconcileEscrowWiseAmbiguousPayouts", () => {
  it("skips cleanly (never crashes) when platform Wise credentials are not configured", async () => {
    mockGetPlatformWiseCredentials.mockReturnValue({ configured: false });
    const result = await reconcileEscrowWiseAmbiguousPayouts();
    expect(result).toEqual({
      scanned: 0,
      confirmed: 0,
      failed: 0,
      stillPending: 0,
      skippedNotConfigured: true,
    });
    expect(mockPaymentFindMany).not.toHaveBeenCalled();
  });

  it("only scans SENT/WISE Payments belonging to an escrow cycle with a transfer id on file", async () => {
    mockPaymentFindMany.mockResolvedValue([]);
    await reconcileEscrowWiseAmbiguousPayouts();
    expect(mockPaymentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "SENT",
          provider: "WISE",
          payCycle: { escrowReservation: { isNot: null } },
        }),
      }),
    );
  });

  it("posts the DEFERRED PAYOUT exactly once and marks CONFIRMED when Wise confirms delivery", async () => {
    mockPaymentFindMany.mockResolvedValue([candidate()]);
    mockGetWiseTransferStatus.mockResolvedValue({ status: "outgoing_payment_sent" });

    const result = await reconcileEscrowWiseAmbiguousPayouts();

    expect(result).toMatchObject({ scanned: 1, confirmed: 1, failed: 0, stillPending: 0 });
    expect(mockPostLedgerEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "PAYOUT",
        amountCents: -5_000,
        reservationId: "resv-1",
        idempotencyKey: "escrow-payout:pay-1",
      }),
    );
    expect(mockPaymentUpdateMany).toHaveBeenCalledWith({
      where: { id: "pay-1", status: "SENT" },
      data: { status: "CONFIRMED", confirmedAt: expect.any(Date) },
    });
  });

  it("marks FAILED (no ledger entry — money never left) when Wise confirms a terminal failure", async () => {
    mockPaymentFindMany.mockResolvedValue([candidate()]);
    mockGetWiseTransferStatus.mockResolvedValue({ status: "funds_refunded" });

    const result = await reconcileEscrowWiseAmbiguousPayouts();

    expect(result).toMatchObject({ scanned: 1, confirmed: 0, failed: 1, stillPending: 0 });
    expect(mockPostLedgerEntry).not.toHaveBeenCalled();
    expect(mockPaymentUpdateMany).toHaveBeenCalledWith({
      where: { id: "pay-1", status: "SENT" },
      data: { status: "FAILED", failureReason: expect.stringContaining("funds_refunded") },
    });
  });

  it("leaves a still-non-terminal transfer alone (e.g. bounced_back / processing) — no-op, re-checked next run", async () => {
    mockPaymentFindMany.mockResolvedValue([candidate()]);
    mockGetWiseTransferStatus.mockResolvedValue({ status: "processing" });

    const result = await reconcileEscrowWiseAmbiguousPayouts();

    expect(result).toMatchObject({ scanned: 1, confirmed: 0, failed: 0, stillPending: 1 });
    expect(mockPostLedgerEntry).not.toHaveBeenCalled();
    expect(mockPaymentUpdateMany).not.toHaveBeenCalled();
  });

  it("counts as still-pending (never crashes) when Wise's status read itself fails", async () => {
    mockPaymentFindMany.mockResolvedValue([candidate()]);
    mockGetWiseTransferStatus.mockResolvedValue(null);

    const result = await reconcileEscrowWiseAmbiguousPayouts();

    expect(result).toMatchObject({ stillPending: 1, confirmed: 0, failed: 0 });
  });

  it("never flips CONFIRMED without a successfully-posted ledger entry — leaves SENT for retry on a ledger failure", async () => {
    mockPaymentFindMany.mockResolvedValue([candidate()]);
    mockGetWiseTransferStatus.mockResolvedValue({ status: "outgoing_payment_sent" });
    mockPostLedgerEntry.mockRejectedValue(new Error("reservation already consumed"));

    await reconcileEscrowWiseAmbiguousPayouts();

    expect(mockPaymentUpdateMany).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "CRITICAL", code: "ESCROW_PAYOUT_HELD" }),
    );
  });
});
