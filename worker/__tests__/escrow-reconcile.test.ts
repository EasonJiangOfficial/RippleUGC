/**
 * Tests for the escrow reconciliation worker job (U7).
 *
 * Every provider call (Stripe, Wise, PayPal) is mocked — this suite never
 * touches a real API. Mirrors the mocking idiom used by
 * worker/__tests__/referral-withdrawal-reconcile.test.ts and
 * lib/stripe/__tests__/reconcile.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  EscrowInvariantViolationError,
  EscrowConsumptionMismatchError,
} from "@/lib/escrow/errors";

// Distinct sentinel object standing in for the interactive-transaction client
// ($transaction's callback argument) — distinct identity from `mockPrisma`
// itself so tests can prove the invariant check runs INSIDE the transaction
// (M6: snapshot-consistent read) rather than against the bare client.
const mockTx = vi.hoisted(
  () =>
    ({
      __isTx: true,
      escrowAccount: { findUniqueOrThrow: vi.fn() },
    }) as unknown as Record<string, unknown> & {
      escrowAccount: { findUniqueOrThrow: ReturnType<typeof vi.fn> };
    },
);

const mockPrisma = vi.hoisted(() => ({
  escrowAccount: { findMany: vi.fn(), aggregate: vi.fn() },
  escrowReservation: { findMany: vi.fn() },
  escrowMaturityReservation: { findMany: vi.fn() },
  escrowLedgerEntry: { aggregate: vi.fn() },
  $transaction: vi.fn(),
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());

const mockAssertEscrowInvariant = vi.hoisted(() => vi.fn());

const mockAcquireEscrowAccountLock = vi.hoisted(() => vi.fn());

const mockDeposits = vi.hoisted(() => ({
  deriveEscrowPendingCentsFromDeposits: vi.fn(),
  releaseDueEscrowDeposits: vi.fn(),
}));

const mockStripe = vi.hoisted(() => ({
  balance: { retrieve: vi.fn() },
}));

const mockPlatformCredentials = vi.hoisted(() => ({
  getPlatformWiseCredentials: vi.fn(),
  getPlatformPayPalCredentials: vi.fn(),
  verifyPlatformPayPalCredentials: vi.fn(),
}));

const mockWiseClient = vi.hoisted(() => ({
  wiseGetBalances: vi.fn(),
  sumAvailableBalance: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: mockRecordAlert,
  }),
);
vi.mock("@/lib/escrow/ledger", () => ({
  assertEscrowInvariant: mockAssertEscrowInvariant,
}));
vi.mock("@/lib/escrow/tx", () => ({
  acquireEscrowAccountLock: mockAcquireEscrowAccountLock,
  // Real value (not behavior-under-test) — sweepEscrowInvariants spreads this
  // into its $transaction options object, matching U1's own escrow tx idiom.
  ESCROW_TX_OPTIONS: { maxWait: 5_000, timeout: 10_000 },
}));
vi.mock("@/lib/escrow/deposits", () => mockDeposits);
vi.mock("@/lib/stripe", () => ({ getStripe: () => mockStripe }));
vi.mock("@/lib/payout/platform-credentials", () => mockPlatformCredentials);
vi.mock("@/lib/payout/wise-client", () => mockWiseClient);

import {
  sweepEscrowInvariants,
  checkEscrowTreasury,
  findStaleEscrowReservations,
  findStaleMaturityReservations,
  runEscrowReconciliation,
  runEscrowDepositReleaseTick,
} from "@/worker/escrow-reconcile";

beforeEach(() => {
  vi.clearAllMocks();
  mockPlatformCredentials.getPlatformWiseCredentials.mockReturnValue({ configured: false });
  mockPlatformCredentials.getPlatformPayPalCredentials.mockReturnValue({ configured: false });
  mockPrisma.escrowAccount.aggregate.mockResolvedValue({
    _sum: { availableCents: 0, reservedCents: 0 },
  });
  mockPrisma.escrowReservation.findMany.mockResolvedValue([]);
  mockPrisma.escrowMaturityReservation.findMany.mockResolvedValue([]);
  // No PAYOUT_FEE volume by default — modeled fee residue is 0 (matches
  // production reality today: U4/disbursement router doesn't exist yet).
  mockPrisma.escrowLedgerEntry.aggregate.mockResolvedValue({
    _sum: { amountCents: null },
  });
  mockPrisma.$transaction.mockImplementation(
    async (fn: (tx: Record<string, unknown>) => unknown) => fn(mockTx),
  );
  // Default: cached pendingCents (0) matches the derived replay (0) — no
  // mismatch unless a test overrides one side.
  mockTx.escrowAccount.findUniqueOrThrow.mockResolvedValue({ pendingCents: 0 });
  mockDeposits.deriveEscrowPendingCentsFromDeposits.mockResolvedValue(0);
  mockStripe.balance.retrieve.mockResolvedValue({ available: [{ amount: 0, currency: "usd" }] });
});

describe("sweepEscrowInvariants", () => {
  it("returns clean when there are no escrow accounts", async () => {
    mockPrisma.escrowAccount.findMany.mockResolvedValue([]);

    const result = await sweepEscrowInvariants();

    expect(result).toEqual({
      accountsChecked: 0,
      violations: [],
      pendingMismatches: [],
      consumptionMismatches: [],
      checkErrors: 0,
    });
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("records no alert and no violation for a healthy account", async () => {
    mockPrisma.escrowAccount.findMany.mockResolvedValue([
      { id: "acct_1", brandId: "brand_1" },
    ]);
    mockAssertEscrowInvariant.mockResolvedValue({ availableCents: 500, reservedCents: 0 });

    const result = await sweepEscrowInvariants();

    expect(result.accountsChecked).toBe(1);
    expect(result.violations).toEqual([]);
    expect(result.checkErrors).toBe(0);
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("(M6) runs the check inside a transaction, taking the per-account advisory lock BEFORE reading, and passes the transaction client (not bare prisma) to assertEscrowInvariant", async () => {
    mockPrisma.escrowAccount.findMany.mockResolvedValue([
      { id: "acct_1", brandId: "brand_1" },
    ]);
    const callOrder: string[] = [];
    mockAcquireEscrowAccountLock.mockImplementation(async () => {
      callOrder.push("lock");
    });
    mockAssertEscrowInvariant.mockImplementation(async () => {
      callOrder.push("read");
      return { availableCents: 0, reservedCents: 0 };
    });

    await sweepEscrowInvariants();

    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockAcquireEscrowAccountLock).toHaveBeenCalledWith(mockTx, "acct_1");
    // assertEscrowInvariant must read through the SAME lock-holding tx, not
    // the bare `prisma` client — otherwise the lock buys nothing.
    expect(mockAssertEscrowInvariant).toHaveBeenCalledWith("acct_1", mockTx);
    // The lock must be acquired before the read it protects.
    expect(callOrder).toEqual(["lock", "read"]);
  });

  it("(M6) a lock/transaction failure is treated as a check error, not a false invariant violation", async () => {
    mockPrisma.escrowAccount.findMany.mockResolvedValue([
      { id: "acct_1", brandId: "brand_1" },
    ]);
    mockPrisma.$transaction.mockRejectedValue(new Error("could not acquire lock: deadlock detected"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await sweepEscrowInvariants();

    expect(result.violations).toEqual([]);
    expect(result.checkErrors).toBe(1);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "ERROR", code: "WORKER_UNHANDLED_ERROR" }),
    );
    errorSpy.mockRestore();
  });

  it("records a CRITICAL ESCROW_LEDGER_DRIFT alert on an invariant violation, and never auto-corrects", async () => {
    mockPrisma.escrowAccount.findMany.mockResolvedValue([
      { id: "acct_1", brandId: "brand_1" },
    ]);
    mockAssertEscrowInvariant.mockRejectedValue(
      new EscrowInvariantViolationError(
        "acct_1",
        { availableCents: 1000, reservedCents: 200 },
        { availableCents: 900, reservedCents: 200 },
      ),
    );

    const result = await sweepEscrowInvariants();

    expect(result.accountsChecked).toBe(1);
    expect(result.violations).toEqual([
      {
        escrowAccountId: "acct_1",
        brandId: "brand_1",
        cached: { availableCents: 1000, reservedCents: 200 },
        derived: { availableCents: 900, reservedCents: 200 },
      },
    ]);
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "CRITICAL",
        code: "ESCROW_LEDGER_DRIFT",
        entityType: "EscrowAccount",
        entityId: "acct_1",
        context: expect.objectContaining({
          brandId: "brand_1",
          deltaAvailableCents: 100,
          deltaReservedCents: 0,
        }),
      }),
    );
    // Nothing in this module ever writes to the account/ledger/reservation —
    // only findMany + the (mocked) read-only assertEscrowInvariant were called.
    expect(mockPrisma.escrowAccount.findMany).toHaveBeenCalledTimes(1);
  });

  it("isolates a per-account check error (DB blip) from the rest of the sweep", async () => {
    mockPrisma.escrowAccount.findMany.mockResolvedValue([
      { id: "acct_bad", brandId: "brand_bad" },
      { id: "acct_ok", brandId: "brand_ok" },
    ]);
    mockAssertEscrowInvariant
      .mockRejectedValueOnce(new Error("connection reset"))
      .mockResolvedValueOnce({ availableCents: 0, reservedCents: 0 });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await sweepEscrowInvariants();

    expect(result.accountsChecked).toBe(2);
    expect(result.violations).toEqual([]);
    expect(result.checkErrors).toBe(1);
    expect(mockAssertEscrowInvariant).toHaveBeenCalledTimes(2);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "ERROR", code: "WORKER_UNHANDLED_ERROR" }),
    );
    errorSpy.mockRestore();
  });

  it("(M11) records no alert when cached pendingCents matches the EscrowDeposit replay", async () => {
    mockPrisma.escrowAccount.findMany.mockResolvedValue([
      { id: "acct_1", brandId: "brand_1" },
    ]);
    mockAssertEscrowInvariant.mockResolvedValue({ availableCents: 0, reservedCents: 0 });
    mockTx.escrowAccount.findUniqueOrThrow.mockResolvedValue({ pendingCents: 4200 });
    mockDeposits.deriveEscrowPendingCentsFromDeposits.mockResolvedValue(4200);

    const result = await sweepEscrowInvariants();

    expect(mockDeposits.deriveEscrowPendingCentsFromDeposits).toHaveBeenCalledWith("acct_1");
    expect(result.pendingMismatches).toEqual([]);
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("(M11) records a CRITICAL ESCROW_LEDGER_DRIFT alert when cached pendingCents diverges from the EscrowDeposit replay", async () => {
    mockPrisma.escrowAccount.findMany.mockResolvedValue([
      { id: "acct_1", brandId: "brand_1" },
    ]);
    mockAssertEscrowInvariant.mockResolvedValue({ availableCents: 0, reservedCents: 0 });
    mockTx.escrowAccount.findUniqueOrThrow.mockResolvedValue({ pendingCents: 5000 });
    mockDeposits.deriveEscrowPendingCentsFromDeposits.mockResolvedValue(3000);

    const result = await sweepEscrowInvariants();

    expect(result.pendingMismatches).toEqual([
      {
        escrowAccountId: "acct_1",
        brandId: "brand_1",
        cachedPendingCents: 5000,
        derivedPendingCents: 3000,
      },
    ]);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "CRITICAL",
        code: "ESCROW_LEDGER_DRIFT",
        entityType: "EscrowAccount",
        entityId: "acct_1",
        context: expect.objectContaining({
          brandId: "brand_1",
          cachedPendingCents: 5000,
          derivedPendingCents: 3000,
          deltaPendingCents: 2000,
        }),
      }),
    );
  });

  it("(M11) a pendingCents mismatch is checked under the SAME lock-holding transaction as the bucket check", async () => {
    mockPrisma.escrowAccount.findMany.mockResolvedValue([
      { id: "acct_1", brandId: "brand_1" },
    ]);
    mockAssertEscrowInvariant.mockResolvedValue({ availableCents: 0, reservedCents: 0 });
    mockDeposits.deriveEscrowPendingCentsFromDeposits.mockResolvedValue(0);

    await sweepEscrowInvariants();

    // Only ONE transaction (and ONE lock acquire) per account — the pendingCents
    // check reuses the bucket check's lock rather than opening a second one.
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockAcquireEscrowAccountLock).toHaveBeenCalledTimes(1);
    expect(mockTx.escrowAccount.findUniqueOrThrow).toHaveBeenCalledWith({
      where: { id: "acct_1" },
      select: { pendingCents: true },
    });
  });

  it("(M7/H1) consumes U1's native EscrowConsumptionMismatchError rather than re-implementing the consumed-vs-ledger cross-check", async () => {
    mockPrisma.escrowAccount.findMany.mockResolvedValue([
      { id: "acct_1", brandId: "brand_1" },
    ]);
    mockAssertEscrowInvariant.mockRejectedValue(
      new EscrowConsumptionMismatchError("acct_1", 5000, 4500),
    );

    const result = await sweepEscrowInvariants();

    expect(result.consumptionMismatches).toEqual([
      {
        escrowAccountId: "acct_1",
        brandId: "brand_1",
        reservationConsumedCents: 5000,
        ledgerPayoutDebitCents: 4500,
      },
    ]);
    expect(result.violations).toEqual([]);
    expect(result.checkErrors).toBe(0);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "CRITICAL",
        code: "ESCROW_LEDGER_DRIFT",
        entityType: "EscrowAccount",
        entityId: "acct_1",
        context: expect.objectContaining({
          brandId: "brand_1",
          reservationConsumedCents: 5000,
          ledgerPayoutDebitCents: 4500,
          deltaCents: 500,
        }),
      }),
    );
  });
});

describe("checkEscrowTreasury", () => {
  it("is OK when Stripe balance matches the ledger obligation within tolerance (Wise/PayPal unconfigured)", async () => {
    mockPrisma.escrowAccount.aggregate.mockResolvedValue({
      _sum: { availableCents: 8000, reservedCents: 2000 },
    });
    mockStripe.balance.retrieve.mockResolvedValue({
      available: [{ amount: 10000, currency: "usd" }],
    });

    const result = await checkEscrowTreasury();

    expect(result).toEqual({
      ok: true,
      skipped: false,
      ledgerObligationCents: 10000,
      totalOutstandingDebtCents: 0,
      stripeAvailableCents: 10000,
      wiseAvailableCents: null,
      wiseConfigured: false,
      paypalConfigured: false,
      paypalVerified: null,
      driftCents: 0,
      modeledFeeResidueCents: 0,
      effectiveToleranceCents: 100,
    });
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("sums Wise into the physical total when platform Wise creds are configured", async () => {
    mockPrisma.escrowAccount.aggregate.mockResolvedValue({
      _sum: { availableCents: 15000, reservedCents: 0 },
    });
    mockStripe.balance.retrieve.mockResolvedValue({
      available: [{ amount: 10000, currency: "usd" }],
    });
    mockPlatformCredentials.getPlatformWiseCredentials.mockReturnValue({
      configured: true,
      value: { apiToken: "tok", profileId: 42 },
    });
    mockWiseClient.wiseGetBalances.mockResolvedValue([{ currency: "USD", amount: { value: 50, currency: "USD" } }]);
    mockWiseClient.sumAvailableBalance.mockReturnValue(50); // dollars

    const result = await checkEscrowTreasury();

    expect(mockWiseClient.wiseGetBalances).toHaveBeenCalledWith("tok", true, 42);
    expect(result.wiseAvailableCents).toBe(5000);
    expect(result.ledgerObligationCents).toBe(15000);
    expect(result.driftCents).toBe(0);
    expect(result.ok).toBe(true);
  });

  it("(H4) subtracts recorded brand debt from the ledger obligation — a frozen account with recorded debt is not drift", async () => {
    // Ledger says $1000 available+reserved, but $50 of that is recorded
    // EscrowBrandDebt (a post-payout clawback the account couldn't fully
    // absorb) — Ripple's physical cash is legitimately $50 short of the RAW
    // obligation, and that's fully explained/tracked, not a data-integrity
    // drift.
    mockPrisma.escrowAccount.aggregate.mockResolvedValue({
      _sum: { availableCents: 100000, reservedCents: 0, outstandingDebtCents: 5000 },
    });
    mockStripe.balance.retrieve.mockResolvedValue({
      available: [{ amount: 95000, currency: "usd" }],
    });

    const result = await checkEscrowTreasury();

    expect(result.totalOutstandingDebtCents).toBe(5000);
    expect(result.ledgerObligationCents).toBe(95000); // 100000 - 5000 debt
    expect(result.driftCents).toBe(0);
    expect(result.ok).toBe(true);
    expect(mockRecordAlert).not.toHaveBeenCalledWith(
      expect.objectContaining({ code: "ESCROW_TREASURY_SHORT" }),
    );
  });

  it("fires a CRITICAL ESCROW_TREASURY_SHORT alert with a per-rail breakdown when drift exceeds tolerance", async () => {
    mockPrisma.escrowAccount.aggregate.mockResolvedValue({
      _sum: { availableCents: 100000, reservedCents: 0 },
    });
    mockStripe.balance.retrieve.mockResolvedValue({
      available: [{ amount: 50000, currency: "usd" }],
    });

    const result = await checkEscrowTreasury();

    expect(result.ok).toBe(false);
    expect(result.skipped).toBe(false);
    expect(result.driftCents).toBe(50000);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "CRITICAL",
        code: "ESCROW_TREASURY_SHORT",
        context: expect.objectContaining({
          ledgerObligationCents: 100000,
          stripeAvailableCents: 50000,
          driftCents: 50000,
        }),
      }),
    );
  });

  it("(M17) folds a modeled fee/FX residue allowance into the effective tolerance so estimate-vs-actual noise doesn't false-positive", async () => {
    mockPrisma.escrowAccount.aggregate.mockResolvedValue({
      _sum: { availableCents: 100000, reservedCents: 0 },
    });
    // Ledger obligation $1000.00, Stripe physical $998.50 — a $1.50 drift that
    // would trip CRITICAL under the flat $1.00 base tolerance alone.
    mockStripe.balance.retrieve.mockResolvedValue({
      available: [{ amount: 99850, currency: "usd" }],
    });
    // $100.00 of PAYOUT_FEE volume ever posted -> 2% default model = $2.00
    // residue allowance, comfortably covering the $1.50 drift.
    mockPrisma.escrowLedgerEntry.aggregate.mockResolvedValue({
      _sum: { amountCents: -10000 },
    });

    const result = await checkEscrowTreasury();

    expect(mockPrisma.escrowLedgerEntry.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { type: "PAYOUT_FEE" } }),
    );
    expect(result.modeledFeeResidueCents).toBe(200);
    expect(result.effectiveToleranceCents).toBe(300); // 100 base + 200 modeled
    expect(result.driftCents).toBe(150);
    expect(result.ok).toBe(true);
    expect(mockRecordAlert).not.toHaveBeenCalledWith(
      expect.objectContaining({ code: "ESCROW_TREASURY_SHORT" }),
    );
  });

  it("(M17) a genuine drift far larger than fee volume still trips CRITICAL despite the modeled allowance", async () => {
    mockPrisma.escrowAccount.aggregate.mockResolvedValue({
      _sum: { availableCents: 100000, reservedCents: 0 },
    });
    mockStripe.balance.retrieve.mockResolvedValue({
      available: [{ amount: 50000, currency: "usd" }],
    });
    // Only $1.00 of fee volume ever posted -> 2 cents of modeled allowance —
    // nowhere near enough to absorb a $500 drift.
    mockPrisma.escrowLedgerEntry.aggregate.mockResolvedValue({
      _sum: { amountCents: -100 },
    });

    const result = await checkEscrowTreasury();

    expect(result.modeledFeeResidueCents).toBe(2);
    expect(result.ok).toBe(false);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "ESCROW_TREASURY_SHORT",
        context: expect.objectContaining({ modeledFeeResidueCents: 2, effectiveToleranceCents: 102 }),
      }),
    );
  });

  it("never auto-corrects and does not falsely assert green when the Stripe balance fetch fails", async () => {
    mockPrisma.escrowAccount.aggregate.mockResolvedValue({
      _sum: { availableCents: 5000, reservedCents: 0 },
    });
    mockStripe.balance.retrieve.mockRejectedValue(new Error("stripe 500"));

    const result = await checkEscrowTreasury();

    expect(result.ok).toBe(false);
    expect(result.skipped).toBe(true);
    expect(result.driftCents).toBeNull();
    expect(result.stripeAvailableCents).toBeNull();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "WARN", code: "ESCROW_TREASURY_CHECK_FAILED" }),
    );
    // Must NOT also fire the CRITICAL drift alert when the check was skipped.
    expect(mockRecordAlert).not.toHaveBeenCalledWith(
      expect.objectContaining({ code: "ESCROW_TREASURY_SHORT" }),
    );
  });

  it("skips (does not silently pass) when Wise is configured but the balance fetch returns null", async () => {
    mockPrisma.escrowAccount.aggregate.mockResolvedValue({
      _sum: { availableCents: 0, reservedCents: 0 },
    });
    mockStripe.balance.retrieve.mockResolvedValue({ available: [{ amount: 0, currency: "usd" }] });
    mockPlatformCredentials.getPlatformWiseCredentials.mockReturnValue({
      configured: true,
      value: { apiToken: "tok", profileId: 1 },
    });
    mockWiseClient.wiseGetBalances.mockResolvedValue(null);

    const result = await checkEscrowTreasury();

    expect(result.skipped).toBe(true);
    expect(result.wiseAvailableCents).toBeNull();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ code: "ESCROW_TREASURY_CHECK_FAILED" }),
    );
  });

  it("verifies PayPal connectivity but never includes it in the physical total (documented deviation)", async () => {
    mockPrisma.escrowAccount.aggregate.mockResolvedValue({
      _sum: { availableCents: 10000, reservedCents: 0 },
    });
    mockStripe.balance.retrieve.mockResolvedValue({
      available: [{ amount: 10000, currency: "usd" }],
    });
    mockPlatformCredentials.getPlatformPayPalCredentials.mockReturnValue({
      configured: true,
      value: { clientId: "id", clientSecret: "secret", mode: "sandbox" },
    });
    mockPlatformCredentials.verifyPlatformPayPalCredentials.mockResolvedValue({
      configured: true,
      status: "VERIFIED",
    });

    const result = await checkEscrowTreasury();

    expect(result.paypalConfigured).toBe(true);
    expect(result.paypalVerified).toBe(true);
    // PayPal balance never enters the physical total — Stripe alone matches.
    expect(result.driftCents).toBe(0);
    expect(result.ok).toBe(true);
  });
});

describe("findStaleEscrowReservations", () => {
  it("returns nothing when there are no OPEN reservations past the threshold", async () => {
    mockPrisma.escrowReservation.findMany.mockResolvedValue([]);

    const result = await findStaleEscrowReservations(new Date("2026-07-23T00:00:00Z"));

    expect(result).toEqual([]);
    expect(mockPrisma.escrowReservation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: "OPEN" }),
      }),
    );
  });

  it("maps a stale reservation row, computing remaining amount + age", async () => {
    const now = new Date("2026-07-23T12:00:00Z");
    mockPrisma.escrowReservation.findMany.mockResolvedValue([
      {
        id: "resv_1",
        escrowAccountId: "acct_1",
        brandId: "brand_1",
        payCycleId: "cycle_1",
        amountCents: 10000,
        consumedCents: 4000,
        releasedCents: 1000,
        createdAt: new Date("2026-07-19T12:00:00Z"), // 4 days old
        payCycle: { status: "CLOSED" },
      },
    ]);

    const result = await findStaleEscrowReservations(now);

    expect(result).toEqual([
      {
        reservationId: "resv_1",
        escrowAccountId: "acct_1",
        brandId: "brand_1",
        payCycleId: "cycle_1",
        remainingCents: 5000,
        ageMs: 4 * 24 * 60 * 60 * 1000,
        payCycleStatus: "CLOSED",
      },
    ]);
  });
});

describe("findStaleMaturityReservations", () => {
  /** An OPEN maturity reservation row as the leftover finder reads it. */
  function maturityRow(over: Record<string, unknown> = {}) {
    return {
      id: "mresv_1",
      escrowAccountId: "acct_1",
      brandId: "brand_1",
      settlementId: "settle_1",
      amountCents: 5000,
      consumedCents: 0,
      releasedCents: 0,
      status: "OPEN",
      createdAt: new Date("2026-07-19T12:00:00Z"), // 4 days before `now`
      settlement: { status: "SETTLED", payments: [{ status: "FAILED" }] },
      ...over,
    };
  }
  const now = new Date("2026-07-23T12:00:00Z");

  it("SURFACES a stranded maturity reservation — the close-time sweep is blind to these", async () => {
    // The whole gap: findStaleEscrowReservations only ever queried
    // `escrowReservation`, so this row produced no signal at all.
    mockPrisma.escrowMaturityReservation.findMany.mockResolvedValue([maturityRow()]);

    const result = await findStaleMaturityReservations(now);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      reservationId: "mresv_1",
      settlementId: "settle_1",
      remainingCents: 5000,
      ageMs: 4 * 24 * 60 * 60 * 1000,
    });
    expect(result[0].classification.kind).toBe("RELEASABLE");
  });

  it("surfaces an in-flight hold but does NOT mark it releasable", async () => {
    mockPrisma.escrowMaturityReservation.findMany.mockResolvedValue([
      maturityRow({ settlement: { status: "SETTLED", payments: [{ status: "SENT" }] } }),
    ]);

    const result = await findStaleMaturityReservations(now);

    expect(result).toHaveLength(1);
    expect(result[0].classification.kind).toBe("PAYMENT_IN_FLIGHT");
  });

  it("ignores a reservation younger than the staleness threshold", async () => {
    mockPrisma.escrowMaturityReservation.findMany.mockResolvedValue([
      maturityRow({ createdAt: new Date("2026-07-23T11:00:00Z") }), // 1h old
    ]);
    expect(await findStaleMaturityReservations(now)).toEqual([]);
  });

  it("ignores a fully-consumed reservation", async () => {
    mockPrisma.escrowMaturityReservation.findMany.mockResolvedValue([
      maturityRow({ consumedCents: 5000, settlement: { status: "SETTLED", payments: [] } }),
    ]);
    expect(await findStaleMaturityReservations(now)).toEqual([]);
  });

  it("alerts per stranded reservation, and the alert says whether releasing is allowed", async () => {
    mockPrisma.escrowAccount.findMany.mockResolvedValue([]);
    mockPrisma.escrowMaturityReservation.findMany.mockResolvedValue([
      maturityRow(),
      maturityRow({
        id: "mresv_2",
        settlementId: "settle_2",
        settlement: { status: "SETTLED", payments: [{ status: "SENT" }] },
      }),
    ]);

    const summary = await runEscrowReconciliation(now);

    expect(summary.staleMaturityReservations).toBe(2);
    // Only the abandoned one is actionable; the in-flight one must never be.
    expect(summary.releasableMaturityReservations).toBe(1);

    const maturityAlerts = mockRecordAlert.mock.calls
      .map((c) => c[0])
      .filter((a) => a.code === "ESCROW_MATURITY_RESERVATION_STALE");
    expect(maturityAlerts).toHaveLength(2);
    expect(maturityAlerts.every((a) => a.severity === "WARN")).toBe(true);

    const inFlight = maturityAlerts.find((a) => a.context.classification === "PAYMENT_IN_FLIGHT");
    expect(inFlight?.context.releasable).toBe(false);
    expect(inFlight?.message).toMatch(/DO NOT RELEASE/);

    const releasable = maturityAlerts.find((a) => a.context.classification === "RELEASABLE");
    expect(releasable?.context.releasable).toBe(true);
  });
});

describe("runEscrowReconciliation", () => {
  it("orchestrates all three checks and returns a clean summary with no alerts on an all-green run", async () => {
    mockPrisma.escrowAccount.findMany.mockResolvedValue([]);
    mockPrisma.escrowReservation.findMany.mockResolvedValue([]);

    const summary = await runEscrowReconciliation(new Date("2026-07-23T00:00:00Z"));

    expect(summary).toEqual({
      accountsChecked: 0,
      invariantViolations: 0,
      pendingMismatches: 0,
      invariantCheckErrors: 0,
      treasuryOk: true,
      treasurySkipped: false,
      treasuryDriftCents: 0,
      staleReservations: 0,
      staleMaturityReservations: 0,
      releasableMaturityReservations: 0,
    });
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("fires a WARN ESCROW_RESERVATION_STALE alert per stale reservation and rolls it into the summary", async () => {
    mockPrisma.escrowAccount.findMany.mockResolvedValue([]);
    const now = new Date("2026-07-23T00:00:00Z");
    mockPrisma.escrowReservation.findMany.mockResolvedValue([
      {
        id: "resv_stale",
        escrowAccountId: "acct_1",
        brandId: "brand_1",
        payCycleId: "cycle_1",
        amountCents: 5000,
        consumedCents: 0,
        releasedCents: 0,
        createdAt: new Date("2026-07-15T00:00:00Z"),
        payCycle: { status: "CLOSED" },
      },
    ]);

    const summary = await runEscrowReconciliation(now);

    expect(summary.staleReservations).toBe(1);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "WARN",
        code: "ESCROW_RESERVATION_STALE",
        entityType: "EscrowReservation",
        entityId: "resv_stale",
      }),
    );
  });

  it("aggregates invariant violations and treasury drift into one summary without letting either abort the run", async () => {
    mockPrisma.escrowAccount.findMany.mockResolvedValue([
      { id: "acct_1", brandId: "brand_1" },
    ]);
    mockAssertEscrowInvariant.mockRejectedValue(
      new EscrowInvariantViolationError(
        "acct_1",
        { availableCents: 100, reservedCents: 0 },
        { availableCents: 0, reservedCents: 0 },
      ),
    );
    mockPrisma.escrowAccount.aggregate.mockResolvedValue({
      _sum: { availableCents: 100000, reservedCents: 0 },
    });
    mockStripe.balance.retrieve.mockResolvedValue({ available: [{ amount: 0, currency: "usd" }] });

    const summary = await runEscrowReconciliation(new Date("2026-07-23T00:00:00Z"));

    expect(summary.invariantViolations).toBe(1);
    expect(summary.treasuryOk).toBe(false);
    expect(summary.treasuryDriftCents).toBe(100000);
    expect(mockRecordAlert).toHaveBeenCalledWith(expect.objectContaining({ code: "ESCROW_LEDGER_DRIFT" }));
    expect(mockRecordAlert).toHaveBeenCalledWith(expect.objectContaining({ code: "ESCROW_TREASURY_SHORT" }));
  });
});

describe("runEscrowDepositReleaseTick", () => {
  it("releases due deposits and returns the count/ids from releaseDueEscrowDeposits", async () => {
    mockDeposits.releaseDueEscrowDeposits.mockResolvedValue({
      released: 3,
      depositIds: ["dep_1", "dep_2", "dep_3"],
    });

    const result = await runEscrowDepositReleaseTick(new Date("2026-07-23T00:00:00Z"));

    expect(mockDeposits.releaseDueEscrowDeposits).toHaveBeenCalledWith(
      new Date("2026-07-23T00:00:00Z"),
    );
    expect(result).toEqual({ failed: false, released: 3, depositIds: ["dep_1", "dep_2", "dep_3"] });
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("skips (releases nothing) when no deposits are due — not undue deposits, releaseDueEscrowDeposits' own query filters those", async () => {
    mockDeposits.releaseDueEscrowDeposits.mockResolvedValue({ released: 0, depositIds: [] });

    const result = await runEscrowDepositReleaseTick();

    expect(result).toEqual({ failed: false, released: 0, depositIds: [] });
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("isolates a release-tick failure: catches it, fires an ERROR ESCROW_DEPOSIT_RELEASE_FAILED alert, and returns a clean failed result instead of throwing into the cron scheduler", async () => {
    mockDeposits.releaseDueEscrowDeposits.mockRejectedValue(
      new Error("EscrowAccount acct_1 pendingCents would go negative"),
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await runEscrowDepositReleaseTick();

    expect(result).toEqual({ failed: true, released: 0, depositIds: [] });
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "ERROR",
        code: "ESCROW_DEPOSIT_RELEASE_FAILED",
        message: expect.stringContaining("pendingCents would go negative"),
      }),
    );
    errorSpy.mockRestore();
  });
});

describe("BigInt safety (coordinator finding, U1's lifetime counters)", () => {
  // EscrowAccount.lifetimeDepositedCents / .lifetimePaidOutCents are BigInt
  // (U1 round 2). JSON.stringify (which recordAlert's context serialization
  // uses) throws on an unconverted BigInt. This suite proves the module never
  // selects those fields (so no BigInt can flow into an alert context), and
  // stays resilient even if a mocked/real query response carries them anyway
  // (e.g. a future `select` widened by mistake, or a test double returning a
  // full row instead of a narrow one).

  it("never selects the BigInt lifetime fields when listing EscrowAccounts for the invariant sweep", async () => {
    mockPrisma.escrowAccount.findMany.mockResolvedValue([]);

    await sweepEscrowInvariants();

    const selectArg = mockPrisma.escrowAccount.findMany.mock.calls[0][0].select;
    expect(selectArg).not.toHaveProperty("lifetimeDepositedCents");
    expect(selectArg).not.toHaveProperty("lifetimePaidOutCents");
  });

  it("never sums the BigInt lifetime fields in the treasury check's aggregate", async () => {
    await checkEscrowTreasury();

    const sumArg = mockPrisma.escrowAccount.aggregate.mock.calls[0][0]._sum;
    expect(sumArg).not.toHaveProperty("lifetimeDepositedCents");
    expect(sumArg).not.toHaveProperty("lifetimePaidOutCents");
  });

  it("survives a BigInt-bearing account row (defense in depth) — every recordAlert context stays JSON.stringify-safe", async () => {
    // Simulate a row that carries extra BigInt fields beyond what this
    // module's `select` asked for (a defensive case: even if a future ORM
    // quirk or a widened `select` let one through, sweepEscrowInvariants
    // never reads/forwards those two properties, only `id`/`brandId`).
    mockPrisma.escrowAccount.findMany.mockResolvedValue([
      {
        id: "acct_1",
        brandId: "brand_1",
        lifetimeDepositedCents: BigInt(500000),
        lifetimePaidOutCents: BigInt(0),
      },
    ]);
    mockAssertEscrowInvariant.mockRejectedValue(
      new EscrowInvariantViolationError(
        "acct_1",
        { availableCents: 100, reservedCents: 0 },
        { availableCents: 0, reservedCents: 0 },
      ),
    );

    await expect(sweepEscrowInvariants()).resolves.not.toThrow();

    expect(mockRecordAlert).toHaveBeenCalled();
    for (const call of mockRecordAlert.mock.calls) {
      const [input] = call;
      expect(() => JSON.stringify(input.context)).not.toThrow();
    }
  });
});
