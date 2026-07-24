/**
 * Tests for the escrow reconciliation worker job (U7).
 *
 * Every provider call (Stripe, Wise, PayPal) is mocked — this suite never
 * touches a real API. Mirrors the mocking idiom used by
 * worker/__tests__/referral-withdrawal-reconcile.test.ts and
 * lib/stripe/__tests__/reconcile.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EscrowInvariantViolationError } from "@/lib/escrow/errors";

const mockPrisma = vi.hoisted(() => ({
  escrowAccount: { findMany: vi.fn(), aggregate: vi.fn() },
  escrowReservation: { findMany: vi.fn() },
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());

const mockAssertEscrowInvariant = vi.hoisted(() => vi.fn());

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
vi.mock("@/lib/alerts/record", () => ({ recordAlert: mockRecordAlert }));
vi.mock("@/lib/escrow/ledger", () => ({
  assertEscrowInvariant: mockAssertEscrowInvariant,
}));
vi.mock("@/lib/stripe", () => ({ getStripe: () => mockStripe }));
vi.mock("@/lib/payout/platform-credentials", () => mockPlatformCredentials);
vi.mock("@/lib/payout/wise-client", () => mockWiseClient);

import {
  sweepEscrowInvariants,
  checkEscrowTreasury,
  findStaleEscrowReservations,
  runEscrowReconciliation,
} from "@/worker/escrow-reconcile";

beforeEach(() => {
  vi.clearAllMocks();
  mockPlatformCredentials.getPlatformWiseCredentials.mockReturnValue({ configured: false });
  mockPlatformCredentials.getPlatformPayPalCredentials.mockReturnValue({ configured: false });
  mockPrisma.escrowAccount.aggregate.mockResolvedValue({
    _sum: { availableCents: 0, reservedCents: 0 },
  });
  mockPrisma.escrowReservation.findMany.mockResolvedValue([]);
  mockStripe.balance.retrieve.mockResolvedValue({ available: [{ amount: 0, currency: "usd" }] });
});

describe("sweepEscrowInvariants", () => {
  it("returns clean when there are no escrow accounts", async () => {
    mockPrisma.escrowAccount.findMany.mockResolvedValue([]);

    const result = await sweepEscrowInvariants();

    expect(result).toEqual({ accountsChecked: 0, violations: [], checkErrors: 0 });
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
      stripeAvailableCents: 10000,
      wiseAvailableCents: null,
      wiseConfigured: false,
      paypalConfigured: false,
      paypalVerified: null,
      driftCents: 0,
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

describe("runEscrowReconciliation", () => {
  it("orchestrates all three checks and returns a clean summary with no alerts on an all-green run", async () => {
    mockPrisma.escrowAccount.findMany.mockResolvedValue([]);
    mockPrisma.escrowReservation.findMany.mockResolvedValue([]);

    const summary = await runEscrowReconciliation(new Date("2026-07-23T00:00:00Z"));

    expect(summary).toEqual({
      accountsChecked: 0,
      invariantViolations: 0,
      invariantCheckErrors: 0,
      treasuryOk: true,
      treasurySkipped: false,
      treasuryDriftCents: 0,
      staleReservations: 0,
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
