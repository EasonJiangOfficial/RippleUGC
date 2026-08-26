/**
 * Integration tests for POST /api/brand/payments/[id]/payout/wise.
 *
 * Mocks auth, Prisma, `@/lib/encrypt`, `@/lib/notification-service`, and the
 * `sendWisePayout` function directly so the route logic can be exercised in
 * isolation.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Hoisted mocks ──────────────────────────────────────────────────────────

const mockRequireBrandSession = vi.hoisted(() => vi.fn());

const mockPrisma = vi.hoisted(() => {
  // The settle claim now runs inside prisma.$transaction under the campaign
  // boundary lock. updateMany is SHARED between the tx client and the top-level
  // client so existing `mockPrisma.payment.updateMany` assertions still observe
  // the claim. txExecuteRaw records the advisory-lock statement (the real
  // acquirePayCycleBoundaryLock calls tx.$executeRaw).
  const paymentUpdateMany = vi.fn(async () => ({ count: 1 }));
  const txExecuteRaw = vi.fn(async (_q?: unknown) => 0);
  const tx = {
    payment: { update: vi.fn(), updateMany: paymentUpdateMany },
    paymentTransaction: { upsert: vi.fn() },
    $executeRaw: txExecuteRaw,
  };
  return {
    __tx: tx,
    payment: {
      findFirst: vi.fn(),
      updateMany: paymentUpdateMany,
    },
    creatorPayoutInfo: { findUnique: vi.fn() },
    // The haltedBeforeFund branch stamps the row's provider transaction
    // HALTED_BEFORE_FUND directly (a single atomic upsert, no surrounding tx).
    paymentTransaction: { upsert: vi.fn() },
    // Consumed by the Connect double-pay guard (isConnectManagedPayout).
    payoutTransfer: { findUnique: vi.fn() },
    // Consumed by the community gating guard (blockIfCommunityOrg). Default to
    // a normal BRAND org so the guard passes through.
    user: { findUnique: vi.fn(async () => ({ orgType: "BRAND" })) },
    $transaction: vi.fn(async (fn: (db: typeof tx) => Promise<unknown>) => fn(tx)),
  };
});

const mockDecrypt = vi.hoisted(() => vi.fn());
const mockCreateNotification = vi.hoisted(() => vi.fn(async () => {}));
const mockSendWisePayout = vi.hoisted(() => vi.fn());

// G5 closure: the manual lane now preflights the Wise balance and takes a per-brand
// spend RESERVATION (shared with the batch) before the send. Default to a large balance
// + a granted reservation so the pre-existing tests still reach the claim/send.
type BalanceProbe = { ok: true; availableUsd: number } | { ok: false; error: string };
type ManualReservationResult =
  | { ok: true; reservationId: string; availableCents: number; reservedByOthersCents: number }
  | {
      ok: false;
      reason: "insufficient" | "unknown_balance";
      availableCents: number | null;
      requiredCents: number;
      reservedByOthersCents: number;
    };
const mockGetWiseAvailableBalance = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<BalanceProbe>>(async () => ({
    ok: true,
    availableUsd: 100_000,
  })),
);
const mockAcquireManualReservation = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<ManualReservationResult>>(async () => ({
    ok: true,
    reservationId: "resv-1",
    availableCents: 10_000_000,
    reservedByOthersCents: 0,
  })),
);
const mockCommitReservation = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => {}),
);
const mockReleaseReservation = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => {}),
);

const mockGuardImpersonation = vi.hoisted(() =>
  vi.fn<() => Promise<Response | null>>(async () => null),
);

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));

// Codex G13(b): the Pay-Now route gained an OWNER check + admin-impersonation guard.
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardImpersonation(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

vi.mock("@/lib/encrypt", () => ({
  decrypt: mockDecrypt,
  encrypt: vi.fn((v: string) => v),
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: mockCreateNotification,
}));

vi.mock("@/lib/payout/wise-payouts", () => ({
  sendWisePayout: mockSendWisePayout,
  getWiseAvailableBalance: (...a: unknown[]) => mockGetWiseAvailableBalance(...a),
}));

vi.mock("@/lib/payout/wise-spend-reservation", () => ({
  acquireManualSpendReservation: (...a: unknown[]) =>
    mockAcquireManualReservation(...a),
  commitReservation: (...a: unknown[]) => mockCommitReservation(...a),
  releaseReservation: (...a: unknown[]) => mockReleaseReservation(...a),
}));

const mockRecordAlert = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => {}));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
  }),
);

// C1 (spec 3.1): the manual route now calls the launch gate (allowlist) BEFORE any read/
// decrypt, and consults the wiseAllSendsEnabled emergency stop as a pre-send gate + a
// beforeFund hook. Mock both; the launch-gate mock exports a REAL PayoutLaunchBlockedError
// class so the route's `instanceof` check binds to the SAME constructor.
const { mockAssertLaunchAllowed, MockPayoutLaunchBlockedError } = vi.hoisted(() => {
  class MockPayoutLaunchBlockedError extends Error {
    rail: string;
    reason: string;
    constructor(rail: string, reason: string) {
      super(
        reason === "PAYPAL_BLOCKED"
          ? "PayPal payouts are not available in this launch."
          : `This brand is not enabled for ${rail} payouts.`,
      );
      this.name = "PayoutLaunchBlockedError";
      this.rail = rail;
      this.reason = reason;
    }
  }
  return {
    mockAssertLaunchAllowed: vi.fn(async (..._a: unknown[]) => undefined),
    MockPayoutLaunchBlockedError,
  };
});
vi.mock("@/lib/payout/launch-gate", () => ({
  assertPayoutLaunchAllowed: (...a: unknown[]) => mockAssertLaunchAllowed(...a),
  PayoutLaunchBlockedError: MockPayoutLaunchBlockedError,
}));

const mockGetWiseAllSendsEnabled = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => true),
);
vi.mock("@/lib/site-settings", () => ({
  getWiseAllSendsEnabled: (...a: unknown[]) => mockGetWiseAllSendsEnabled(...a),
}));

// ── Import under test ──────────────────────────────────────────────────────
import { POST } from "@/app/api/brand/payments/[id]/payout/wise/route";
import { NextRequest, NextResponse } from "next/server";

function makeRequest(): NextRequest {
  return new NextRequest("http://localhost/api/brand/payments/pay-1/payout/wise", {
    method: "POST",
  });
}

function makeParams(id: string) {
  return { params: Promise.resolve({ id }) };
}

function successSession(brandId = "brand-1") {
  return {
    userId: brandId,
    brandId,
    teamRole: "OWNER" as const,
    error: null,
  };
}

function validPayment(overrides: Record<string, unknown> = {}) {
  return {
    id: "pay-1",
    brandId: "brand-1",
    creatorId: "creator-1",
    status: "APPROVED",
    amount: 150,
    currency: "USD",
    creator: {
      id: "creator-1",
      name: "Jane Creator",
      email: "jane@example.com",
    },
    ...overrides,
  };
}

function validPayoutInfo(overrides: Record<string, unknown> = {}) {
  return {
    creatorId: "creator-1",
    brandId: "brand-1",
    method: "WISE",
    details: "encrypted-payload",
    ...overrides,
  };
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe("POST /api/brand/payments/[id]/payout/wise", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGuardImpersonation.mockResolvedValue(null); // not impersonating by default
    mockAssertLaunchAllowed.mockResolvedValue(undefined); // brand allowlisted by default
    mockGetWiseAllSendsEnabled.mockResolvedValue(true); // emergency stop ON (sends allowed)
    // G5: balance covers the send + reservation is granted by default.
    mockGetWiseAvailableBalance.mockResolvedValue({ ok: true, availableUsd: 100_000 });
    mockAcquireManualReservation.mockResolvedValue({
      ok: true,
      reservationId: "resv-1",
      availableCents: 10_000_000,
      reservedByOthersCents: 0,
    });
    mockDecrypt.mockImplementation(() =>
      JSON.stringify({ wiseEmail: "jane@example.com" }),
    );
  });

  it("returns 401 when unauthenticated", async () => {
    mockRequireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(401);
  });

  // ── Codex G13(b): OWNER-only + admin-impersonation guard on the Pay-Now route ──
  it("G13(b): a MANAGER (non-OWNER) is 403'd BEFORE any payment lookup or Wise call", async () => {
    mockRequireBrandSession.mockResolvedValue({
      userId: "brand-1",
      brandId: "brand-1",
      teamRole: "MANAGER",
      error: null,
    });

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(403);
    expect(mockPrisma.payment.findFirst).not.toHaveBeenCalled();
    expect(mockSendWisePayout).not.toHaveBeenCalled();
    // OWNER check precedes the impersonation guard.
    expect(mockGuardImpersonation).not.toHaveBeenCalled();
  });

  it("G13(b): an admin acting-AS a brand (impersonation guard 403) cannot Pay-Now", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockGuardImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonation" }, { status: 403 }),
    );

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(403);
    expect(mockPrisma.payment.findFirst).not.toHaveBeenCalled();
    expect(mockSendWisePayout).not.toHaveBeenCalled();
  });

  it("returns 403 when authenticated user is not a brand", async () => {
    mockRequireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(403);
  });

  it("returns 404 when the payment is not found", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(null);

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(404);
  });

  it("returns 404 when the payment belongs to a different brand", async () => {
    // The findFirst query includes { brandId } — so a payment owned by another
    // brand will return null → 404.
    mockRequireBrandSession.mockResolvedValue(successSession("brand-1"));
    mockPrisma.payment.findFirst.mockResolvedValue(null);

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(404);
  });

  it("returns 409 when payment is already CONFIRMED (not payable)", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(
      validPayment({ status: "CONFIRMED" }),
    );

    const res = await POST(makeRequest(), makeParams("pay-1"));

    // Implementation returns 409 Conflict for non-PENDING/APPROVED statuses.
    // (The task described 400, but the code uses 409 — we lock in actual
    // behavior so regressions surface.)
    expect(res.status).toBe(409);
  });

  it("returns 409 and refuses payout when the pay cycle is Connect-managed (double-pay guard)", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(
      validPayment({ payCycleId: "pc-1" }),
    );
    // A non-INELIGIBLE PayoutTransfer marks them as paid via Stripe Connect.
    mockPrisma.payoutTransfer.findUnique.mockResolvedValue({
      transferStatus: "PENDING",
    });

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/Stripe Connect/i);
    // The atomic SENT claim and the Wise call must never run.
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
    expect(mockSendWisePayout).not.toHaveBeenCalled();
  });

  it("returns 400 when creator has no CreatorPayoutInfo", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment());
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(null);

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(400);
  });

  it("returns 400 when creator's method is PAYPAL (wrong provider)", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment());
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(
      validPayoutInfo({ method: "PAYPAL" }),
    );

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(400);
  });

  it("returns 400 when wiseEmail is missing from decrypted details", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment());
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockDecrypt.mockImplementation(() => JSON.stringify({}));

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(400);
  });

  it("happy path: Payment SENT, provider=WISE, providerPayoutId set, creator notified", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment());
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockSendWisePayout.mockResolvedValue({
      ok: true,
      transferId: 5555,
      quoteId: "quote-1",
      recipientId: 777,
    });

    const res = await POST(makeRequest(), makeParams("pay-1"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual(
      expect.objectContaining({
        ok: true,
        paymentId: "pay-1",
        status: "SENT",
        transferId: 5555,
      }),
    );

    // Atomic claim flips status to SENT first (outside the $transaction)
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "pay-1" }),
        data: expect.objectContaining({ status: "SENT", provider: "WISE" }),
      }),
    );

    // Then the transaction attaches providerPayoutId (status already set)
    expect(mockPrisma.__tx.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pay-1" },
        data: expect.objectContaining({
          providerPayoutId: "5555",
        }),
      }),
    );

    // Transaction log upserted
    expect(mockPrisma.__tx.paymentTransaction.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { paymentId: "pay-1" },
      }),
    );

    // Creator notified
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "creator-1",
        type: "PAYMENT_SENT",
      }),
    );
  });

  // ── C1 (spec 3.1 / §6.1): launch gate + emergency-stop on the manual Wise lane ──
  it("C1: a brand NOT in the launch allowlist is 403'd BEFORE any Payment read or decrypt", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockAssertLaunchAllowed.mockRejectedValue(
      new MockPayoutLaunchBlockedError("MANUAL_WISE", "NOT_ALLOWLISTED"),
    );

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.reason).toBe("NOT_ALLOWLISTED");
    // Fail-closed BEFORE any Payment read, credential decrypt, or provider call.
    expect(mockPrisma.payment.findFirst).not.toHaveBeenCalled();
    expect(mockDecrypt).not.toHaveBeenCalled();
    expect(mockSendWisePayout).not.toHaveBeenCalled();
  });

  it("C1: the wiseAllSendsEnabled emergency stop OFF → 403 BEFORE the SENT claim, ZERO sends", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment());
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockGetWiseAllSendsEnabled.mockResolvedValue(false);

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(403);
    // The pre-send "before transfer create" gate halts BEFORE the atomic SENT claim.
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
    expect(mockSendWisePayout).not.toHaveBeenCalled();
  });

  it("C1/M1: passes a beforeFund hook arming wiseAllSendsEnabled + stamps providerEnvironment on SENT", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment());
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockSendWisePayout.mockResolvedValue({
      ok: true,
      transferId: 6001,
      quoteId: "q",
      recipientId: 7,
      providerEnvironment: "LIVE",
    });

    const res = await POST(makeRequest(), makeParams("pay-1"));
    expect(res.status).toBe(200);

    // sendWisePayout received a beforeFund hook that REFLECTS the fresh emergency-stop read.
    const opts = mockSendWisePayout.mock.calls[0][2] as {
      beforeFund?: () => Promise<boolean>;
    };
    expect(typeof opts.beforeFund).toBe("function");
    mockGetWiseAllSendsEnabled.mockResolvedValue(false);
    await expect(opts.beforeFund!()).resolves.toBe(false);
    mockGetWiseAllSendsEnabled.mockResolvedValue(true);
    await expect(opts.beforeFund!()).resolves.toBe(true);

    // M1/M2 (S4): providerEnvironment stamped on the Payment + PaymentTransaction.
    expect(mockPrisma.__tx.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ providerEnvironment: "LIVE" }),
      }),
    );
    expect(mockPrisma.__tx.paymentTransaction.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ providerEnvironment: "LIVE" }),
      }),
    );
  });

  it("C1: haltedBeforeFund (emergency stop flipped mid-send) → 202, row LEFT SENT, NO creator notice", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment());
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockSendWisePayout.mockResolvedValue({
      ok: false,
      haltedBeforeFund: true,
      transferId: 7001,
      providerEnvironment: "LIVE",
    });

    const res = await POST(makeRequest(), makeParams("pay-1"));
    const body = await res.json();

    expect(res.status).toBe(202);
    expect(body).toMatchObject({
      ok: true,
      status: "SENT",
      reconciling: true,
      halted: true,
    });
    // Never guessed FAILED; creator NOT notified (money unconfirmed); ops alert raised.
    expect(mockCreateNotification).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "WARN", entityId: "pay-1" }),
    );
  });

  it("C1: haltedBeforeFund stamps HALTED_BEFORE_FUND so the row can never read as PAID", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment());
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockSendWisePayout.mockResolvedValue({
      ok: false,
      haltedBeforeFund: true,
      transferId: 7001,
      providerEnvironment: "LIVE",
    });

    const res = await POST(makeRequest(), makeParams("pay-1"));
    expect(res.status).toBe(202);

    // Leaving the hook's "CREATED" here would be indistinguishable from the escrow
    // lane's TERMINAL success marker, and lib/payout-status.ts would show the brand
    // "Paid" — with the amount dropped from total owed — for a transfer that exists
    // at Wise UNFUNDED. The explicit marker is what makes it read PROCESSING.
    expect(mockPrisma.paymentTransaction.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { paymentId: "pay-1" },
        create: expect.objectContaining({
          providerStatus: "HALTED_BEFORE_FUND",
          providerPayoutId: "7001",
        }),
        update: expect.objectContaining({
          providerStatus: "HALTED_BEFORE_FUND",
          providerPayoutId: "7001",
        }),
      }),
    );
    // The operator alert must say plainly that nothing will resolve this on its own.
    const alert = mockRecordAlert.mock.calls.find(
      (c) => (c[0] as { entityId?: string }).entityId === "pay-1",
    )?.[0] as { message: string } | undefined;
    expect(alert?.message).toContain("MANUAL RECONCILIATION REQUIRED");
  });

  it("settle claim takes the campaign boundary lock (panel C3) keyed on the cycle's campaignId", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(
      // The payment's OWNING cycle is on campaign camp-9 — the lock key.
      validPayment({ payCycleId: "pc-1", payCycle: { campaignId: "camp-9" } }),
    );
    // Not Connect-managed → the legacy Wise lane proceeds to the claim.
    mockPrisma.payoutTransfer.findUnique.mockResolvedValue(null);
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockSendWisePayout.mockResolvedValue({ ok: true, transferId: 1 });

    const res = await POST(makeRequest(), makeParams("pay-1"));
    expect(res.status).toBe(200);

    // The advisory lock was taken on the tx client with the campaign key, and
    // BEFORE the claim's updateMany (both run inside the same $transaction).
    expect(mockPrisma.__tx.$executeRaw).toHaveBeenCalledTimes(1);
    const lockArg = mockPrisma.__tx.$executeRaw.mock.calls[0]?.[0] as unknown as {
      values: unknown[];
    };
    expect(lockArg.values).toContain("pay-cycle-boundary:camp-9");
    expect(mockPrisma.payment.updateMany).toHaveBeenCalled();
  });

  it("502 with FAILED status when sendWisePayout returns ok=false; brand notified", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment());
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockSendWisePayout.mockResolvedValue({
      ok: false,
      error: "Insufficient balance",
    });

    const res = await POST(makeRequest(), makeParams("pay-1"));
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(body.error).toBe("Insufficient balance");

    expect(mockPrisma.__tx.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "FAILED",
          provider: "WISE",
          failureReason: "Insufficient balance",
        }),
      }),
    );

    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "brand-1",
        type: "PAYMENT_FAILED",
      }),
    );
  });

  // Codex G3(b)(F4): the manual lane must classify funding outcomes exactly like the
  // batch lane — a definitive REJECTED marks FAILED + alerts; an AMBIGUOUS leaves the
  // row SENT for reconciliation; both suppress the "on the way" creator notice.
  it("definitive REJECTED → 502 FAILED + WISE_FUND_REJECTED alert (errorCode) + NO creator notice", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment());
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockSendWisePayout.mockResolvedValue({
      ok: false,
      fundingOutcome: "REJECTED",
      errorCode: "transfer.insufficient_funds",
      transferId: 9001,
      error: "Wise funding REJECTED",
    });

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(502);
    expect(mockPrisma.__tx.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
    const rejected = mockRecordAlert.mock.calls.filter(
      (c) => (c[0] as { code: string }).code === "WISE_FUND_REJECTED",
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0][0]).toMatchObject({
      context: expect.objectContaining({ errorCode: "transfer.insufficient_funds" }),
    });
    // Creator NOT told "on the way"; brand IS notified of the failure.
    expect(mockCreateNotification).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "PAYMENT_SENT" }),
    );
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "brand-1", type: "PAYMENT_FAILED" }),
    );
  });

  it("AMBIGUOUS + transferId → 202, row LEFT SENT (never FAILED), indeterminate alert, NO creator notice", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment());
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockSendWisePayout.mockResolvedValue({
      ok: false,
      fundingOutcome: "AMBIGUOUS",
      transferId: 9002,
      error: "Wise request timed out",
    });

    const res = await POST(makeRequest(), makeParams("pay-1"));
    const body = await res.json();

    expect(res.status).toBe(202);
    expect(body).toMatchObject({ ok: true, status: "SENT", reconciling: true });
    // Never flipped FAILED.
    const failed = mockPrisma.__tx.payment.update.mock.calls.filter(
      (c) => (c[0] as { data?: { status?: string } }).data?.status === "FAILED",
    );
    expect(failed).toHaveLength(0);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ code: "WISE_FUND_INDETERMINATE" }),
    );
    expect(mockCreateNotification).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "PAYMENT_SENT" }),
    );
  });

  // ── S3 belt-and-braces: a stored non-USD payment is never paid out ────────────
  it("S3: a stored non-USD currency is rejected 422 BEFORE the claim, balance probe, or send", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(
      validPayment({ currency: "JPY" }),
    );
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());

    const res = await POST(makeRequest(), makeParams("pay-1"));
    expect(res.status).toBe(422);
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
    expect(mockGetWiseAvailableBalance).not.toHaveBeenCalled();
    expect(mockSendWisePayout).not.toHaveBeenCalled();
  });

  // ── G5 closure: per-brand spend serialization on the MANUAL lane ──────────────
  it("G5: acquires a manual spend reservation keyed on paymentId with the preflighted balance BEFORE the claim", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment()); // amount 150 → 15000 cents
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockGetWiseAvailableBalance.mockResolvedValue({ ok: true, availableUsd: 500 });
    mockSendWisePayout.mockResolvedValue({ ok: true, transferId: 42 });

    const res = await POST(makeRequest(), makeParams("pay-1"));
    expect(res.status).toBe(200);

    expect(mockGetWiseAvailableBalance).toHaveBeenCalledWith("brand-1", "USD");
    expect(mockAcquireManualReservation).toHaveBeenCalledWith(
      expect.objectContaining({
        brandId: "brand-1",
        paymentId: "pay-1",
        amountCents: 15000,
        availableBalanceCents: 50000, // 500 USD → 50000 cents
      }),
    );
  });

  it("G5: reservation DECLINED (insufficient balance) → 409, ZERO claim, ZERO sends", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment());
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockAcquireManualReservation.mockResolvedValue({
      ok: false,
      reason: "insufficient",
      availableCents: 100,
      requiredCents: 15000,
      reservedByOthersCents: 0,
    });

    const res = await POST(makeRequest(), makeParams("pay-1"));
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.reason).toBe("insufficient");
    // Truthful copy: NOT a promise that money moved.
    expect(body.error).toMatch(/no money was sent|top up/i);
    // No claim, no transfer, no false commit.
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
    expect(mockSendWisePayout).not.toHaveBeenCalled();
    expect(mockCommitReservation).not.toHaveBeenCalled();
  });

  it("G5: reservation DECLINED (unknown balance) fails CLOSED → 409, ZERO sends", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment());
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockGetWiseAvailableBalance.mockResolvedValue({ ok: false, error: "probe failed" });
    mockAcquireManualReservation.mockResolvedValue({
      ok: false,
      reason: "unknown_balance",
      availableCents: null,
      requiredCents: 15000,
      reservedByOthersCents: 0,
    });

    const res = await POST(makeRequest(), makeParams("pay-1"));
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.reason).toBe("unknown_balance");
    // The preflight passed a NULL balance to the reservation (fail-closed).
    expect(mockAcquireManualReservation).toHaveBeenCalledWith(
      expect.objectContaining({ availableBalanceCents: null }),
    );
    expect(mockSendWisePayout).not.toHaveBeenCalled();
  });

  it("G5: on SUCCESS the reservation is COMMITTED (durable hold until reconciliation)", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment());
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockSendWisePayout.mockResolvedValue({ ok: true, transferId: 42 });

    const res = await POST(makeRequest(), makeParams("pay-1"));
    expect(res.status).toBe(200);
    expect(mockCommitReservation).toHaveBeenCalledWith("resv-1");
    expect(mockReleaseReservation).not.toHaveBeenCalled();
  });

  it("G5: on definitive REJECTED (money did NOT move) the reservation is RELEASED", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment());
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockSendWisePayout.mockResolvedValue({
      ok: false,
      fundingOutcome: "REJECTED",
      transferId: 9001,
      error: "Wise funding REJECTED",
    });

    const res = await POST(makeRequest(), makeParams("pay-1"));
    expect(res.status).toBe(502);
    expect(mockReleaseReservation).toHaveBeenCalledWith("resv-1");
    expect(mockCommitReservation).not.toHaveBeenCalled();
  });

  it("G5: an AMBIGUOUS in-flight outcome COMMITS the reservation (money may have moved)", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment());
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockSendWisePayout.mockResolvedValue({
      ok: false,
      fundingOutcome: "AMBIGUOUS",
      transferId: 9002,
      error: "timeout",
    });

    const res = await POST(makeRequest(), makeParams("pay-1"));
    expect(res.status).toBe(202);
    expect(mockCommitReservation).toHaveBeenCalledWith("resv-1");
    expect(mockReleaseReservation).not.toHaveBeenCalled();
  });

  it("G5: a lost claim race (count 0) RELEASES the reservation and returns 409", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment());
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockPrisma.payment.updateMany.mockResolvedValueOnce({ count: 0 });

    const res = await POST(makeRequest(), makeParams("pay-1"));
    expect(res.status).toBe(409);
    expect(mockReleaseReservation).toHaveBeenCalledWith("resv-1");
    expect(mockSendWisePayout).not.toHaveBeenCalled();
  });

  it("passes an onTransferCreated hook into sendWisePayout (G3(c) — persist id before fund)", async () => {
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment());
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockSendWisePayout.mockResolvedValue({ ok: true, transferId: 1 });

    await POST(makeRequest(), makeParams("pay-1"));

    // The 3rd arg carries the pre-fund persist hook (matches the batch lane).
    expect(mockSendWisePayout).toHaveBeenCalledWith(
      "brand-1",
      expect.objectContaining({ paymentId: "pay-1" }),
      expect.objectContaining({ onTransferCreated: expect.any(Function) }),
    );
  });
});

/**
 * Task #75 (self-payment 422) + #830 (detached 409) money-movement backstops.
 * The two guards run in order: #830's detached-row guard FIRST, then the
 * self-payment guard — so neither an org-root self-payment nor a detached audit
 * row can ever trigger a real Wise transfer.
 */
describe("POST /api/brand/payments/[id]/payout/wise — self-payment + detached guards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGuardImpersonation.mockResolvedValue(null); // not impersonating by default
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payoutTransfer.findUnique.mockResolvedValue(null);
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockDecrypt.mockImplementation(() =>
      JSON.stringify({ wiseEmail: "jane@example.com" }),
    );
    mockSendWisePayout.mockResolvedValue({ ok: true, transferId: 1 });
  });

  it("returns 422 and moves NO money on an org-root self-payment (creatorId === brandId)", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(
      validPayment({ creatorId: "brand-1" }), // === brandId → org-root self-payment
    );

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toMatch(/not payable/i);
    expect(mockSendWisePayout).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
  });

  // Ordering/presence smoke target: a detached row (creator deleted → creatorId
  // + creator relation null) must return #830's 409 and NEVER attempt a payout.
  // Removing the #830 detached guard makes this attempt a real Wise transfer
  // (200) → RED.
  it("returns 409 (#830 detached guard) and moves NO money for a detached row (creator deleted)", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(
      validPayment({ creatorId: null, creator: null }),
    );

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/no longer exists/i);
    expect(mockSendWisePayout).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
  });

  it("a normal creator payment (creatorId ≠ brandId) still proceeds to a real payout (200)", async () => {
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment()); // creator-1 ≠ brand-1

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(200);
    expect(mockSendWisePayout).toHaveBeenCalledTimes(1);
  });
});

/**
 * The creator's DELIVERY currency reaching the rail.
 *
 * #1040 gave `sendWisePayout` a `targetCurrency`, but this route — the manual
 * "Pay Now" lane — never passed one, so every send resolved to USD. These tests
 * assert the exact INPUT OBJECT the route hands the rail, because that object is
 * the whole difference between a working uncap and dead code.
 */
describe("POST /api/brand/payments/[id]/payout/wise — creator payout currency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGuardImpersonation.mockResolvedValue(null);
    mockAssertLaunchAllowed.mockResolvedValue(undefined);
    mockGetWiseAllSendsEnabled.mockResolvedValue(true);
    mockGetWiseAvailableBalance.mockResolvedValue({ ok: true, availableUsd: 100_000 });
    mockAcquireManualReservation.mockResolvedValue({
      ok: true,
      reservationId: "resv-1",
      availableCents: 10_000_000,
      reservedByOthersCents: 0,
    });
    mockRequireBrandSession.mockResolvedValue(successSession());
    mockPrisma.payment.findFirst.mockResolvedValue(validPayment());
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
    mockPrisma.payoutTransfer.findUnique.mockResolvedValue(null);
    mockSendWisePayout.mockResolvedValue({
      ok: true,
      transferId: 999,
      quoteId: "q-1",
      recipientId: 7,
      providerEnvironment: "SANDBOX",
      fundingOutcome: "COMPLETED",
    });
  });

  /** The `WisePayoutInput` the route built for the rail. */
  function sentInput(): Record<string, unknown> {
    return mockSendWisePayout.mock.calls[0][1] as Record<string, unknown>;
  }

  /** Point the route's decrypt at a specific stored details blob. */
  function storedDetails(details: Record<string, unknown>) {
    mockDecrypt.mockImplementation(() => JSON.stringify(details));
  }

  it("passes the creator's stored currency through as targetCurrency", async () => {
    storedDetails({ wiseEmail: "jane@example.com", wisePayoutCurrency: "PHP" });

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(200);
    expect(sentInput().targetCurrency).toBe("PHP");
    // The DEBIT side is untouched — the USD amount remains the obligation.
    expect(sentInput().currency).toBe("USD");
    expect(sentInput().amount).toBe(150);
  });

  it("a creator with NO stored currency produces the byte-identical legacy input", async () => {
    // THE regression test. Every creator alive today is in this state.
    storedDetails({ wiseEmail: "jane@example.com" });

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(200);
    // Exact payload equality, not a subset match: a stray key would fail here.
    expect(sentInput()).toEqual({
      paymentId: "pay-1",
      recipientEmail: "jane@example.com",
      recipientWiseLink: undefined,
      recipientName: "Jane Creator",
      amount: 150,
      currency: "USD",
      targetCurrency: undefined,
    });
  });

  it("a blank stored currency is treated as no choice, not as an error", async () => {
    storedDetails({ wiseEmail: "jane@example.com", wisePayoutCurrency: "   " });

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(200);
    expect(sentInput().targetCurrency).toBeUndefined();
  });

  it("refuses a legacy unsupported currency BEFORE claiming the row or reserving spend", async () => {
    // Save-time validation blocks this now, so reaching here means legacy or
    // side-channel data. It must not cost a SENT claim we then walk back.
    storedDetails({ wiseEmail: "jane@example.com", wisePayoutCurrency: "EUR" });

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(422);
    expect(mockSendWisePayout).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
    expect(mockAcquireManualReservation).not.toHaveBeenCalled();

    const body = await res.json();
    expect(body.error).toContain("IBAN");
    expect(body.error).toContain("US Dollar");
  });

  it("refuses a malformed legacy currency the same way", async () => {
    storedDetails({ wiseEmail: "jane@example.com", wisePayoutCurrency: "EUROS" });

    const res = await POST(makeRequest(), makeParams("pay-1"));

    expect(res.status).toBe(422);
    expect(mockSendWisePayout).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
  });
});
