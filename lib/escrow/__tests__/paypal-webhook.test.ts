/**
 * Escrow epic (U4, round 2 — H7/H8) — platform PayPal webhook handler tests.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPaymentFindUnique = vi.hoisted(() => vi.fn());
const mockPaymentUpdateMany = vi.hoisted(() => vi.fn());
const mockReservationFindUnique = vi.hoisted(() => vi.fn());
const mockLedgerEntryFindUnique = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    payment: {
      findUnique: (...a: unknown[]) => mockPaymentFindUnique(...a),
      updateMany: (...a: unknown[]) => mockPaymentUpdateMany(...a),
    },
    escrowReservation: { findUnique: (...a: unknown[]) => mockReservationFindUnique(...a) },
    escrowLedgerEntry: { findUnique: (...a: unknown[]) => mockLedgerEntryFindUnique(...a) },
    // The reversal now posts the payout and its rail fee in ONE transaction.
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({}),
  },
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
  }),
);

const mockPostLedgerEntry = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/ledger", () => ({
  postLedgerEntry: (...a: unknown[]) => mockPostLedgerEntry(...a),
  postLedgerEntryInTx: (_tx: unknown, input: unknown) => mockPostLedgerEntry(input),
}));

import { handlePlatformPayPalWebhookEvent, extractPlatformPaymentId } from "@/lib/escrow/paypal-webhook";

beforeEach(() => {
  vi.clearAllMocks();
  mockPaymentFindUnique.mockResolvedValue({
    id: "pay-1",
    status: "SENT",
    payCycleId: "cycle-1",
    provider: "PAYPAL",
  });
  mockReservationFindUnique.mockResolvedValue({ id: "resv-1", escrowAccountId: "acct-1" });
  // Keyed lookup: the PAYOUT entry exists; the PayPal rail posts NO fee entry,
  // so the fee key must resolve to null — the reversal's fee half is a no-op.
  mockLedgerEntryFindUnique.mockImplementation(
    async (args: { where: { idempotencyKey: string } }) =>
      args.where.idempotencyKey === "escrow-payout:pay-1"
        ? { id: "led-1", amountCents: -5_000 }
        : null,
  );
  mockPostLedgerEntry.mockResolvedValue({ entry: {}, account: {}, duplicate: false });
  mockPaymentUpdateMany.mockResolvedValue({ count: 1 });
  mockRecordAlert.mockResolvedValue(undefined);
});

describe("extractPlatformPaymentId", () => {
  it("extracts from sender_item_id", () => {
    expect(extractPlatformPaymentId({ resource: { sender_item_id: "pay-1" } })).toBe("pay-1");
  });
  it("extracts from the ripple-prefixed sender_batch_id", () => {
    expect(
      extractPlatformPaymentId({ resource: { sender_batch_id: "ripple-pay-1" } }),
    ).toBe("pay-1");
  });
  it("returns null for an unattributable resource", () => {
    expect(extractPlatformPaymentId({ resource: {} })).toBeNull();
  });
});

describe("handlePlatformPayPalWebhookEvent", () => {
  it("ignores an event with no resolvable payment id", async () => {
    await handlePlatformPayPalWebhookEvent({ event_type: "PAYMENT.PAYOUTS-ITEM.DENIED" });
    expect(mockPaymentFindUnique).not.toHaveBeenCalled();
  });

  it("ignores a payment that isn't provider=PAYPAL (not this rail)", async () => {
    mockPaymentFindUnique.mockResolvedValue({ id: "pay-1", status: "SENT", payCycleId: "cycle-1", provider: "WISE" });
    await handlePlatformPayPalWebhookEvent({
      event_type: "PAYMENT.PAYOUTS-ITEM.DENIED",
      resource: { sender_item_id: "pay-1" },
    });
    expect(mockPostLedgerEntry).not.toHaveBeenCalled();
  });

  it("SUCCEEDED: bumps SENT -> CONFIRMED with no ledger action", async () => {
    await handlePlatformPayPalWebhookEvent({
      event_type: "PAYMENT.PAYOUTS-ITEM.SUCCEEDED",
      resource: { sender_item_id: "pay-1" },
    });
    expect(mockPaymentUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "CONFIRMED" }) }),
    );
    expect(mockPostLedgerEntry).not.toHaveBeenCalled();
  });

  it("UNCLAIMED: alerts only, no status/ledger change", async () => {
    await handlePlatformPayPalWebhookEvent({
      event_type: "PAYMENT.PAYOUTS-ITEM.UNCLAIMED",
      resource: { sender_item_id: "pay-1" },
    });
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "ERROR", code: "ESCROW_PAYOUT_HELD" }),
    );
    expect(mockPostLedgerEntry).not.toHaveBeenCalled();
    expect(mockPaymentUpdateMany).not.toHaveBeenCalled();
  });

  it.each(["DENIED", "RETURNED", "FAILED", "BLOCKED"])(
    "%s: posts a PAYOUT_REVERSAL reopening the reservation and marks the Payment FAILED (never PENDING — an auto-retry could not be ledgered)",
    async (kind) => {
      await handlePlatformPayPalWebhookEvent({
        event_type: `PAYMENT.PAYOUTS-ITEM.${kind}`,
        resource: { sender_item_id: "pay-1" },
      });

      expect(mockPostLedgerEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "PAYOUT_REVERSAL",
          amountCents: 5_000, // positive credit — undoes the original -5000 PAYOUT
          reservationId: "resv-1",
          idempotencyKey: "reversal:led-1",
        }),
      );
      expect(mockPaymentUpdateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "pay-1", status: { notIn: ["FAILED"] } },
          data: expect.objectContaining({ status: "FAILED", confirmedAt: null }),
        }),
      );
    },
  );

  it("REVERSAL event with no original PAYOUT ledger entry: alerts, never fabricates a reversal", async () => {
    mockLedgerEntryFindUnique.mockResolvedValue(null);
    await handlePlatformPayPalWebhookEvent({
      event_type: "PAYMENT.PAYOUTS-ITEM.DENIED",
      resource: { sender_item_id: "pay-1" },
    });
    expect(mockPostLedgerEntry).not.toHaveBeenCalled();
    expect(mockPaymentUpdateMany).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "ERROR", code: "ESCROW_PAYOUT_HELD" }),
    );
  });

  it("REVERSAL event: does NOT revert Payment status when the PAYOUT_REVERSAL itself fails to post", async () => {
    mockPostLedgerEntry.mockRejectedValue(new Error("db down"));
    await handlePlatformPayPalWebhookEvent({
      event_type: "PAYMENT.PAYOUTS-ITEM.DENIED",
      resource: { sender_item_id: "pay-1" },
    });
    expect(mockPaymentUpdateMany).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "CRITICAL", code: "ESCROW_PAYOUT_HELD" }),
    );
  });

  it("never throws — a downstream error is caught and swallowed (webhook route always acks 200)", async () => {
    mockPaymentFindUnique.mockRejectedValue(new Error("boom"));
    await expect(
      handlePlatformPayPalWebhookEvent({
        event_type: "PAYMENT.PAYOUTS-ITEM.DENIED",
        resource: { sender_item_id: "pay-1" },
      }),
    ).resolves.toBeUndefined();
  });

  it("ignores an unrecognized event type (ack, no state change)", async () => {
    await handlePlatformPayPalWebhookEvent({
      event_type: "PAYMENT.PAYOUTSBATCH.PROCESSING",
      resource: { sender_item_id: "pay-1" },
    });
    expect(mockPostLedgerEntry).not.toHaveBeenCalled();
    expect(mockPaymentUpdateMany).not.toHaveBeenCalled();
  });
});
