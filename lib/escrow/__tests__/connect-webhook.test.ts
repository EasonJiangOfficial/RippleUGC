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
    // The reversal posts the payout and its rail fee in ONE transaction, so the
    // account is restored whole or not at all. This stand-in really ROLLS BACK
    // the in-memory ledger on a throw — otherwise an "atomicity" test would be
    // asserting nothing.
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const keysBefore = [...ledgerWrites.keys];
      const insertedBefore = [...ledgerWrites.inserted];
      try {
        return await fn({});
      } catch (err) {
        ledgerWrites.keys = keysBefore;
        ledgerWrites.inserted = insertedBefore;
        throw err;
      }
    },
  },
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
  }),
);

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
  postLedgerEntryInTx: (_tx: unknown, input: unknown) => mockPostLedgerEntry(input),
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

/** The `escrow-payout-fee:pay-1` entry, or null for a rail that posts no fee. */
let feeEntry: { id: string; amountCents: number } | null = null;

/**
 * Net cents the escrow account has been moved by the entries this run posted:
 * PAYOUT/PAYOUT_FEE debit (negative), PAYOUT_REVERSAL credits back (positive).
 * Seeded with the original payout's two debits so "restored whole" is a real
 * balance assertion (net back to 0), not a count of mock calls.
 */
function netCentsAfterReversal(): number {
  const original = -5_000 + (feeEntry?.amountCents ?? 0);
  const credited = ledgerWrites.inserted.reduce<number>(
    (sum, e) => sum + (e as { amountCents: number }).amountCents,
    0,
  );
  return original + credited;
}

beforeEach(() => {
  vi.clearAllMocks();
  ledgerWrites.keys = [];
  ledgerWrites.inserted = [];
  mockPaymentFindUnique.mockResolvedValue({ id: "pay-1", payCycleId: "cycle-1" });
  mockReservationFindUnique.mockResolvedValue({ id: "resv-1", escrowAccountId: "acct-1" });
  // The TWO entries disburse.ts's Connect leg actually posts for one payout:
  // `escrow-payout:pay-1` (5000c) and `escrow-payout-fee:pay-1`
  // (payoutFeeCents(5000) = 13 + 25 = 38c). Both consume the reservation.
  feeEntry = { id: "led-fee-1", amountCents: -38 };
  mockLedgerEntryFindUnique.mockImplementation(
    async (args: { where: { idempotencyKey: string } }) => {
      if (args.where.idempotencyKey === "escrow-payout:pay-1") {
        return { id: "led-1", amountCents: -5_000 };
      }
      if (args.where.idempotencyKey === "escrow-payout-fee:pay-1") return feeEntry;
      return null;
    },
  );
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
  it("posts a PAYOUT_REVERSAL for the payout AND one for its rail fee — the account is restored WHOLE", async () => {
    const result = await handleEscrowConnectTransferReversed(
      escrowTransfer(),
      "transfer.reversed",
    );

    expect(result).toEqual({ matched: true, reversed: true });
    expect(ledgerWrites.inserted).toHaveLength(2);
    expect(ledgerWrites.inserted[0]).toMatchObject({
      escrowAccountId: "acct-1",
      type: "PAYOUT_REVERSAL",
      // Reversed at the ORIGINAL entry's amount, read back from the ledger —
      // never recomputed from Payment.amount.
      amountCents: 5_000,
      refType: "PAYOUT_TRANSFER",
      refId: "pay-1",
      reservationId: "resv-1",
      idempotencyKey: "reversal:led-1",
    });
    expect(ledgerWrites.inserted[1]).toMatchObject({
      escrowAccountId: "acct-1",
      type: "PAYOUT_REVERSAL",
      amountCents: 38,
      refType: "PAYOUT_TRANSFER",
      refId: "pay-1",
      reservationId: "resv-1",
      idempotencyKey: "reversal-fee:led-fee-1",
    });
    // THE assertion this gap is about: 5000 + 38 out, 5000 + 38 back.
    expect(netCentsAfterReversal()).toBe(0);
  });

  it("without the fee reversal the account would stay short by exactly the fee (regression pin)", async () => {
    await handleEscrowConnectTransferReversed(escrowTransfer(), "transfer.reversed");
    const feeReversals = ledgerWrites.inserted.filter((e) =>
      String((e as { idempotencyKey: string }).idempotencyKey).startsWith("reversal-fee:"),
    );
    expect(feeReversals).toHaveLength(1);
    expect((feeReversals[0] as { amountCents: number }).amountCents).toBe(38);
  });

  it("a DUPLICATE delivery of the same event posts NO second reversal — of either entry", async () => {
    await handleEscrowConnectTransferReversed(escrowTransfer(), "transfer.reversed");
    const second = await handleEscrowConnectTransferReversed(
      escrowTransfer(),
      "transfer.reversed",
    );

    // Both deliveries derived the SAME keys, so the ledger collapsed the replay.
    expect(ledgerWrites.inserted).toHaveLength(2);
    expect(mockPostLedgerEntry).toHaveBeenCalledTimes(4);
    expect(ledgerWrites.keys).toEqual(["reversal:led-1", "reversal-fee:led-fee-1"]);
    // A double reversal must not over-credit the account.
    expect(netCentsAfterReversal()).toBe(0);
    // Still reports "handled" — a replay is a success, not a failure.
    expect(second).toEqual({ matched: true, reversed: true });
  });

  it("is a clean no-op on the fee half for a rail that posts no fee (Wise / PayPal)", async () => {
    feeEntry = null;

    const result = await handleEscrowConnectTransferReversed(
      escrowTransfer(),
      "transfer.reversed",
    );

    expect(result).toEqual({ matched: true, reversed: true });
    expect(ledgerWrites.inserted).toHaveLength(1);
    expect(ledgerWrites.keys).toEqual(["reversal:led-1"]);
    expect(netCentsAfterReversal()).toBe(0);
    // A missing fee entry is a normal rail shape, NOT a failure: the handler's
    // usual informational reversal alert fires, but nothing CRITICAL.
    expect(mockRecordAlert).not.toHaveBeenCalledWith(
      expect.objectContaining({ severity: "CRITICAL" }),
    );
  });

  it("heals a payout reversed BEFORE this fix: the payout reversal replays, the missing fee reversal posts", async () => {
    // Simulate history: `reversal:led-1` already exists, `reversal-fee:` does not.
    ledgerWrites.keys.push("reversal:led-1");

    await handleEscrowConnectTransferReversed(escrowTransfer(), "transfer.reversed");

    expect(ledgerWrites.keys).toEqual(["reversal:led-1", "reversal-fee:led-fee-1"]);
    expect(ledgerWrites.inserted).toHaveLength(1);
    expect(ledgerWrites.inserted[0]).toMatchObject({
      amountCents: 38,
      idempotencyKey: "reversal-fee:led-fee-1",
    });
  });

  it("is ATOMIC: a failing fee reversal rolls back the payout reversal and leaves the Payment untouched", async () => {
    mockPostLedgerEntry.mockImplementation(async (input: { idempotencyKey: string }) => {
      if (input.idempotencyKey.startsWith("reversal-fee:")) {
        throw new Error("reservation reversal exceeds consumed");
      }
      ledgerWrites.keys.push(input.idempotencyKey);
      ledgerWrites.inserted.push(input);
      return { entry: {}, account: {}, duplicate: false };
    });

    const result = await handleEscrowConnectTransferReversed(
      escrowTransfer(),
      "transfer.reversed",
    );

    expect(result).toEqual({ matched: true, reversed: false });
    // Neither entry survived — a partial reversal is worse than none.
    expect(ledgerWrites.inserted).toHaveLength(0);
    expect(ledgerWrites.keys).toEqual([]);
    expect(mockPaymentUpdateMany).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "CRITICAL" }),
    );
  });

  it("keys the reversal off the ORIGINAL payout entry, so the key is stable across deliveries", async () => {
    await handleEscrowConnectTransferReversed(escrowTransfer(), "transfer.reversed");
    expect(ledgerWrites.inserted[0]).toMatchObject({ idempotencyKey: "reversal:led-1" });
    expect(mockLedgerEntryFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { idempotencyKey: "escrow-payout:pay-1" } }),
    );
    // The fee reversal is keyed off the FEE entry's own id, by the same rule —
    // distinct cuids under distinct prefixes, so the two can never collide.
    expect(mockLedgerEntryFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { idempotencyKey: "escrow-payout-fee:pay-1" } }),
    );
    expect(ledgerWrites.inserted[1]).toMatchObject({
      idempotencyKey: "reversal-fee:led-fee-1",
    });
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
