/**
 * Escrow — Stripe Connect `transfer.reversed` escrow-reversal handler tests.
 *
 * The defect these cover: a reversed ESCROW Connect transfer posted NO escrow
 * reversal at all. `handlePayoutTransferEvent` only matches `PayoutTransfer`
 * rows, and lib/escrow/disburse.ts's Connect leg never creates one — so the
 * brand's escrow stayed debited for money already back in Ripple's balance.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";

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
  },
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", () => ({ recordAlert: (...a: unknown[]) => mockRecordAlert(...a) }));

/**
 * A ledger stand-in that reproduces the REAL `postLedgerEntry` idempotency
 * contract: a repeated `idempotencyKey` is a no-op replay that returns the
 * existing row (`duplicate: true`) instead of inserting a second one. Without
 * this the "duplicate delivery" test would only be asserting that a mock was
 * called twice, which proves nothing about double-posting.
 */
const ledgerWrites = vi.hoisted(() => ({ keys: [] as string[], inserted: [] as unknown[] }));
const mockPostLedgerEntry = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/ledger", () => ({
  postLedgerEntry: (...a: unknown[]) => mockPostLedgerEntry(...a),
}));

import { handleEscrowConnectTransferReversed } from "@/lib/escrow/connect-webhook";

/** The shape lib/escrow/disburse.ts's Connect leg actually produces. */
function escrowTransfer(overrides: Partial<Stripe.Transfer> = {}): Stripe.Transfer {
  return {
    id: "tr_escrow_1",
    amount: 5_000,
    amount_reversed: 5_000,
    reversed: true,
    metadata: { escrowPaymentId: "pay-1", payCycleId: "cycle-1" },
    ...overrides,
  } as unknown as Stripe.Transfer;
}

beforeEach(() => {
  vi.clearAllMocks();
  ledgerWrites.keys = [];
  ledgerWrites.inserted = [];
  mockPaymentFindUnique.mockResolvedValue({ id: "pay-1", payCycleId: "cycle-1" });
  mockReservationFindUnique.mockResolvedValue({ id: "resv-1", escrowAccountId: "acct-1" });
  // The original PAYOUT entry disburse.ts posted (`escrow-payout:pay-1`).
  mockLedgerEntryFindUnique.mockResolvedValue({ id: "led-1", amountCents: -5_000 });
  mockPaymentUpdateMany.mockResolvedValue({ count: 1 });
  mockRecordAlert.mockResolvedValue(undefined);
  mockPostLedgerEntry.mockImplementation(async (input: { idempotencyKey: string }) => {
    if (ledgerWrites.keys.includes(input.idempotencyKey)) {
      return { entry: {}, account: {}, duplicate: true };
    }
    ledgerWrites.keys.push(input.idempotencyKey);
    ledgerWrites.inserted.push(input);
    return { entry: {}, account: {}, duplicate: false };
  });
});

describe("handleEscrowConnectTransferReversed", () => {
  it("posts exactly ONE PAYOUT_REVERSAL for a reversed escrow Connect transfer", async () => {
    const result = await handleEscrowConnectTransferReversed(
      escrowTransfer(),
      "transfer.reversed",
    );

    expect(result).toEqual({ matched: true, reversed: true });
    expect(ledgerWrites.inserted).toHaveLength(1);
    expect(ledgerWrites.inserted[0]).toMatchObject({
      escrowAccountId: "acct-1",
      type: "PAYOUT_REVERSAL",
      // Reversed at the ORIGINAL entry's amount, read back from the ledger —
      // never recomputed from Payment.amount.
      amountCents: 5_000,
      refType: "PAYOUT_TRANSFER",
      refId: "pay-1",
      reservationId: "resv-1",
    });
  });

  it("a DUPLICATE delivery of the same event posts NO second reversal", async () => {
    await handleEscrowConnectTransferReversed(escrowTransfer(), "transfer.reversed");
    const second = await handleEscrowConnectTransferReversed(
      escrowTransfer(),
      "transfer.reversed",
    );

    // Both deliveries derived the SAME key, so the ledger collapsed the replay.
    expect(ledgerWrites.inserted).toHaveLength(1);
    expect(mockPostLedgerEntry).toHaveBeenCalledTimes(2);
    expect(ledgerWrites.keys).toEqual(["reversal:led-1"]);
    // Still reports "handled" — a replay is a success, not a failure.
    expect(second).toEqual({ matched: true, reversed: true });
  });

  it("keys the reversal off the ORIGINAL payout entry, so the key is stable across deliveries", async () => {
    await handleEscrowConnectTransferReversed(escrowTransfer(), "transfer.reversed");
    expect(ledgerWrites.inserted[0]).toMatchObject({ idempotencyKey: "reversal:led-1" });
    expect(mockLedgerEntryFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { idempotencyKey: "escrow-payout:pay-1" } }),
    );
  });

  it("marks the Payment FAILED (not PENDING) — the deterministic transfer idempotency key makes an auto-retry a no-op", async () => {
    await handleEscrowConnectTransferReversed(escrowTransfer(), "transfer.reversed");

    expect(mockPaymentUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pay-1", status: { notIn: ["FAILED"] } },
        data: expect.objectContaining({ status: "FAILED", confirmedAt: null }),
      }),
    );
  });

  it("IGNORES a transfer with no escrowPaymentId — the legacy PayoutTransfer lane owns those", async () => {
    const result = await handleEscrowConnectTransferReversed(
      escrowTransfer({ metadata: { payoutTransferId: "pt-1" } as Stripe.Metadata }),
      "transfer.reversed",
    );

    expect(result).toEqual({ matched: false, reversed: false });
    expect(ledgerWrites.inserted).toHaveLength(0);
    expect(mockPaymentUpdateMany).not.toHaveBeenCalled();
  });

  it("does NOT post a reversal for a PARTIAL reversal — alerts for manual reconciliation instead of over-crediting", async () => {
    const result = await handleEscrowConnectTransferReversed(
      escrowTransfer({ reversed: false, amount: 5_000, amount_reversed: 2_000 }),
      "transfer.reversed",
    );

    expect(result).toEqual({ matched: true, reversed: false });
    expect(ledgerWrites.inserted).toHaveLength(0);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("PARTIALLY reversed") }),
    );
  });

  it("alerts rather than reversing when no PAYOUT was ever ledgered for the payment", async () => {
    mockLedgerEntryFindUnique.mockResolvedValue(null);

    const result = await handleEscrowConnectTransferReversed(
      escrowTransfer(),
      "transfer.reversed",
    );

    expect(result).toEqual({ matched: true, reversed: false });
    expect(ledgerWrites.inserted).toHaveLength(0);
    // The Payment must NOT be touched without a successful reversal.
    expect(mockPaymentUpdateMany).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("nothing to reverse") }),
    );
  });

  it("leaves the Payment alone when the reversal fails to post", async () => {
    mockPostLedgerEntry.mockRejectedValue(new Error("ledger down"));

    const result = await handleEscrowConnectTransferReversed(
      escrowTransfer(),
      "transfer.reversed",
    );

    expect(result).toEqual({ matched: true, reversed: false });
    expect(mockPaymentUpdateMany).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "CRITICAL" }),
    );
  });

  it("never throws — the webhook route must still ack", async () => {
    mockPaymentFindUnique.mockRejectedValue(new Error("db down"));
    await expect(
      handleEscrowConnectTransferReversed(escrowTransfer(), "transfer.reversed"),
    ).resolves.toEqual({ matched: false, reversed: false });
  });
});
