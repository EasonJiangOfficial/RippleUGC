/**
 * POST /api/brand/maturity-payments/[id]/payout/wise — dispatch branching.
 *
 * The maturity-window Wise route has TWO money lanes chosen by the FROZEN
 * settlement state (getMaturityEscrowContext != null):
 *   - ESCROW-BACKED: platform credentials under the "WISE" treasury lock +
 *     platform-balance pre-check. A short/unknown balance HOLDS (409, no
 *     claim). A first-attempt success posts NO escrow ledger op; an AMBIGUOUS
 *     outcome (or a transferId that came back) stays SENT → 202 with NO
 *     reversal; a definitive REJECTED → 502, reverts the claim AND reopens the
 *     reservation; a success AFTER a prior reversal re-consumes.
 *   - NON-ESCROW: brand credentials, launch gate + Wise kill-switch + manual
 *     spend reservation, ZERO escrow writes.
 *
 * The dispatch primitives (lib/escrow/maturity-dispatch.ts) are unit-tested
 * directly against fake-prisma in lib/escrow/__tests__/maturity-dispatch.test.ts;
 * here they're MOCKED so the route's branching/status-code contract is isolated
 * (mirrors app/api/brand/payments/[id]/payout/wise/__tests__/route.test.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Hoisted mocks ──────────────────────────────────────────────────────────
const mockRequireBrandSession = vi.hoisted(() => vi.fn());
const mockGuardImpersonation = vi.hoisted(() =>
  vi.fn<() => Promise<Response | null>>(async () => null),
);
const mockBlockCommunity = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<Response | null>>(async () => null),
);

const mockPrisma = vi.hoisted(() => ({
  payCycleMaturityPayment: {
    findFirst: vi.fn(),
    update: vi.fn(async () => ({})),
  },
  creatorPayoutInfo: { findUnique: vi.fn() },
}));

const mockDecrypt = vi.hoisted(() => vi.fn());
const mockCreateNotification = vi.hoisted(() => vi.fn(async () => {}));

type Anon<T> = (...a: unknown[]) => Promise<T>;
type BalanceProbe = { ok: true; availableUsd: number } | { ok: false; error: string };
type Reservation =
  | { ok: true; reservationId: string; availableCents: number; reservedByOthersCents: number }
  | { ok: false; reason: string; availableCents: number | null; requiredCents: number; reservedByOthersCents: number };
type TreasuryCheck = { ok: true } | { ok: false; reason: string };
type FingerprintCheck = { ok: true } | { ok: false; reason: string };
/**
 * ROUTING ONLY. There is deliberately no `needsConsume`/funded hint here
 * (round 5, FIX 3): `getMaturityEscrowContext` runs before the claim and
 * outside every lock, so any funded/unfunded verdict it returned would be
 * stale by construction. The route now calls the consume unconditionally on
 * this lane and lets the callee decide under its own lock.
 */
type EscrowCtx = {
  escrowAccountId: string;
  settlementId: string;
  amountCents: number;
};

const mockSendWisePayout = vi.hoisted(() => vi.fn());
const mockSendWisePayoutWithCredentials = vi.hoisted(() => vi.fn());
const mockGetWiseAvailableBalance = vi.hoisted(() =>
  vi.fn<Anon<BalanceProbe>>(async () => ({ ok: true, availableUsd: 100_000 })),
);

const mockAcquireManualReservation = vi.hoisted(() =>
  vi.fn<Anon<Reservation>>(async () => ({
    ok: true,
    reservationId: "resv-1",
    availableCents: 10_000_000,
    reservedByOthersCents: 0,
  })),
);
const mockCommitReservation = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockReleaseReservation = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));

const mockRecordAlert = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockGetWiseAllSendsEnabled = vi.hoisted(() => vi.fn<Anon<boolean>>(async () => true));

// Escrow-lane collaborators.
const mockCheckPlatformWiseBalance = vi.hoisted(() =>
  vi.fn<Anon<TreasuryCheck>>(async () => ({ ok: true })),
);
const mockWithTreasuryCheckLock = vi.hoisted(() =>
  vi.fn(async (_rail: string, fn: () => Promise<unknown>) => fn()),
);
const mockGetPlatformWiseCredentials = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => { configured: boolean; value: { apiToken: string; profileId: string } }>(
    () => ({ configured: true, value: { apiToken: "tok", profileId: "prof" } }),
  ),
);

// maturity-dispatch helpers.
// The escrow payout EMERGENCY STOP guard. Defaults to null = "may dispatch",
// so every pre-existing case behaves exactly as it did before the switch.
const mockAssertKillSwitch = vi.hoisted(() =>
  vi.fn<Anon<{ reason: string } | null>>(async () => null),
);
const mockGetMaturityEscrowContext = vi.hoisted(() => vi.fn<Anon<EscrowCtx | null>>(async () => null));
const mockClaimMaturityPayment = vi.hoisted(() => vi.fn<Anon<boolean>>(async () => true));
const mockRevertMaturityClaim = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockFreezeOrVerifyFingerprint = vi.hoisted(() =>
  vi.fn<Anon<FingerprintCheck>>(async () => ({ ok: true })),
);
const mockReopenOnFailure = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockConsumeOnRetry = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockUpsertTransaction = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));

const { mockAssertLaunchAllowed, MockPayoutLaunchBlockedError } = vi.hoisted(() => {
  class MockPayoutLaunchBlockedError extends Error {
    rail: string;
    reason: string;
    constructor(rail: string, reason: string) {
      super(`This brand is not enabled for ${rail} payouts.`);
      this.name = "PayoutLaunchBlockedError";
      this.rail = rail;
      this.reason = reason;
    }
  }
  return {
    mockAssertLaunchAllowed: vi.fn<(...a: unknown[]) => Promise<void>>(async () => undefined),
    MockPayoutLaunchBlockedError,
  };
});

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardImpersonation(),
}));
vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: (...a: unknown[]) => mockBlockCommunity(...a),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/encrypt", () => ({ decrypt: mockDecrypt, encrypt: vi.fn((v: string) => v) }));
vi.mock("@/lib/notification-service", () => ({ createNotification: mockCreateNotification }));
vi.mock("@/lib/payout/wise-payouts", () => ({
  sendWisePayout: (...a: unknown[]) => mockSendWisePayout(...a),
  sendWisePayoutWithCredentials: (...a: unknown[]) => mockSendWisePayoutWithCredentials(...a),
  getWiseAvailableBalance: (...a: unknown[]) => mockGetWiseAvailableBalance(...a),
}));
vi.mock("@/lib/payout/wise-spend-reservation", () => ({
  acquireManualSpendReservation: (...a: unknown[]) => mockAcquireManualReservation(...a),
  commitReservation: (...a: unknown[]) => mockCommitReservation(...a),
  releaseReservation: (...a: unknown[]) => mockReleaseReservation(...a),
}));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
  }),
);
vi.mock("@/lib/site-settings", () => ({
  getWiseAllSendsEnabled: (...a: unknown[]) => mockGetWiseAllSendsEnabled(...a),
}));
vi.mock("@/lib/payout/launch-gate", () => ({
  assertPayoutLaunchAllowed: (...a: unknown[]) => mockAssertLaunchAllowed(...a),
  PayoutLaunchBlockedError: MockPayoutLaunchBlockedError,
}));
vi.mock("@/lib/escrow/treasury", () => ({
  checkPlatformWiseBalance: (...a: unknown[]) => mockCheckPlatformWiseBalance(...a),
}));
vi.mock("@/lib/escrow/disburse-lock", () => ({
  withTreasuryCheckLock: (...a: unknown[]) =>
    (mockWithTreasuryCheckLock as unknown as (...a: unknown[]) => unknown)(...a),
}));
vi.mock("@/lib/payout/platform-credentials", () => ({
  getPlatformWiseCredentials: (...a: unknown[]) => mockGetPlatformWiseCredentials(...a),
}));
vi.mock("@/lib/escrow/maturity-dispatch", () => ({
  assertEscrowMaturityDispatchAllowed: (...a: unknown[]) => mockAssertKillSwitch(...a),
  getMaturityEscrowContext: (...a: unknown[]) => mockGetMaturityEscrowContext(...a),
  claimMaturityPayment: (...a: unknown[]) => mockClaimMaturityPayment(...a),
  revertMaturityClaim: (...a: unknown[]) => mockRevertMaturityClaim(...a),
  freezeOrVerifyMaturityRecipientFingerprint: (...a: unknown[]) => mockFreezeOrVerifyFingerprint(...a),
  reopenMaturityEscrowOnFailure: (...a: unknown[]) => mockReopenOnFailure(...a),
  consumeMaturityEscrowForRetryDispatch: (...a: unknown[]) => mockConsumeOnRetry(...a),
  upsertMaturityPaymentTransaction: (...a: unknown[]) => mockUpsertTransaction(...a),
}));

// ── Import under test ──────────────────────────────────────────────────────
import { POST } from "@/app/api/brand/maturity-payments/[id]/payout/wise/route";
import { NextRequest, NextResponse } from "next/server";

function makeRequest(): NextRequest {
  return new NextRequest("http://localhost/api/brand/maturity-payments/mp-1/payout/wise", {
    method: "POST",
  });
}
function makeParams(id: string) {
  return { params: Promise.resolve({ id }) };
}
function successSession(brandId = "brand-1") {
  return { userId: brandId, brandId, teamRole: "OWNER" as const, error: null };
}
function validPayment(overrides: Record<string, unknown> = {}) {
  return {
    id: "mp-1",
    settlementId: "settle-1",
    brandId: "brand-1",
    creatorId: "creator-1",
    status: "PENDING",
    amount: 250,
    currency: "USD",
    creator: { id: "creator-1", name: "Jane Creator", email: "jane@example.com" },
    ...overrides,
  };
}
function validPayoutInfo(overrides: Record<string, unknown> = {}) {
  return { creatorId: "creator-1", brandId: "brand-1", method: "WISE", details: "enc", ...overrides };
}
/** amountCents for amount 250 is 25000. */
function escrowContext(overrides: Record<string, unknown> = {}) {
  return {
    escrowAccountId: "acct-1",
    settlementId: "settle-1",
    amountCents: 25_000,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrandSession.mockResolvedValue(successSession());
  mockGuardImpersonation.mockResolvedValue(null);
  mockBlockCommunity.mockResolvedValue(null);
  mockPrisma.payCycleMaturityPayment.findFirst.mockResolvedValue(validPayment());
  mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(validPayoutInfo());
  mockDecrypt.mockImplementation(() => JSON.stringify({ wiseEmail: "jane@example.com" }));
  mockGetMaturityEscrowContext.mockResolvedValue(null);
  mockClaimMaturityPayment.mockResolvedValue(true);
  mockFreezeOrVerifyFingerprint.mockResolvedValue({ ok: true });
  mockCheckPlatformWiseBalance.mockResolvedValue({ ok: true });
  mockWithTreasuryCheckLock.mockImplementation(async (_rail: string, fn: () => Promise<unknown>) => fn());
  mockGetPlatformWiseCredentials.mockReturnValue({
    configured: true,
    value: { apiToken: "tok", profileId: "prof" },
  });
  mockGetWiseAllSendsEnabled.mockResolvedValue(true);
  mockAssertLaunchAllowed.mockResolvedValue(undefined);
  mockAcquireManualReservation.mockResolvedValue({
    ok: true,
    reservationId: "resv-1",
    availableCents: 10_000_000,
    reservedByOthersCents: 0,
  });
});

// ── Access guards (smoke) ──────────────────────────────────────────────────
describe("access guards", () => {
  it("401 when unauthenticated (session carries an error response)", async () => {
    mockRequireBrandSession.mockResolvedValue({
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await POST(makeRequest(), makeParams("mp-1"));
    expect(res.status).toBe(401);
  });

  it("403 for a non-OWNER, BEFORE any payment lookup or send", async () => {
    mockRequireBrandSession.mockResolvedValue({
      brandId: "brand-1",
      teamRole: "MANAGER",
      error: null,
    });
    const res = await POST(makeRequest(), makeParams("mp-1"));
    expect(res.status).toBe(403);
    expect(mockPrisma.payCycleMaturityPayment.findFirst).not.toHaveBeenCalled();
    expect(mockSendWisePayoutWithCredentials).not.toHaveBeenCalled();
    expect(mockSendWisePayout).not.toHaveBeenCalled();
  });

  it("404 when the maturity payment is not found (or belongs to another brand)", async () => {
    mockPrisma.payCycleMaturityPayment.findFirst.mockResolvedValue(null);
    const res = await POST(makeRequest(), makeParams("mp-1"));
    expect(res.status).toBe(404);
  });
});

// ── ESCROW-BACKED lane ─────────────────────────────────────────────────────
describe("escrow-backed Wise lane", () => {
  beforeEach(() => {
    mockGetMaturityEscrowContext.mockResolvedValue(escrowContext());
  });

  it("treasury short/unknown balance HOLDS: 409, NO claim, NO send, CRITICAL alert", async () => {
    mockCheckPlatformWiseBalance.mockResolvedValue({ ok: false, reason: "UNKNOWN_BALANCE" });

    const res = await POST(makeRequest(), makeParams("mp-1"));
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.reason).toBe("UNKNOWN_BALANCE");
    expect(mockClaimMaturityPayment).not.toHaveBeenCalled();
    expect(mockSendWisePayoutWithCredentials).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "CRITICAL", entityId: "mp-1" }),
    );
  });

  it("first-attempt SUCCESS → 200 SENT, claim taken, consume ALWAYS attempted before the send", async () => {
    mockSendWisePayoutWithCredentials.mockResolvedValue({
      ok: true,
      transferId: 5555,
      quoteId: "q",
      recipientId: 7,
    });
    // Money must never move before the debit attempt has completed.
    let consumeSettledBeforeSend = false;
    mockSendWisePayoutWithCredentials.mockImplementation(async () => {
      consumeSettledBeforeSend = mockConsumeOnRetry.mock.calls.length > 0;
      return { ok: true, transferId: 5555, quoteId: "q", recipientId: 7 };
    });

    const res = await POST(makeRequest(), makeParams("mp-1"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, status: "SENT", transferId: 5555 });
    expect(mockClaimMaturityPayment).toHaveBeenCalledWith("mp-1", "WISE");
    // Paid from PLATFORM creds, not the brand lane.
    expect(mockSendWisePayoutWithCredentials).toHaveBeenCalledTimes(1);
    expect(mockSendWisePayout).not.toHaveBeenCalled();
    // Round 5, FIX 3: the consume is UNCONDITIONAL on this lane. On a
    // first-attempt success the reservation is already CONSUMED, so the callee
    // no-ops under its own lock — but the route no longer decides that for
    // itself from a pre-lock, pre-claim hint that could be stale. Exactly one
    // call, and it is fully settled before the provider is touched.
    expect(mockConsumeOnRetry).toHaveBeenCalledTimes(1);
    expect(consumeSettledBeforeSend).toBe(true);
    expect(mockReopenOnFailure).not.toHaveBeenCalled();
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "creator-1", type: "PAYOUT_SENT" }),
    );
  });

  it("RETRY after a prior reversal RE-CONSUMES the reopened reservation BEFORE it sends", async () => {
    // Record whether the escrow debit was already posted at the instant the
    // provider call is made. Money must never move before the debit exists.
    let consumedBeforeSend = false;
    mockSendWisePayoutWithCredentials.mockImplementation(async () => {
      consumedBeforeSend = mockConsumeOnRetry.mock.calls.length > 0;
      return { ok: true, transferId: 6001 };
    });

    const res = await POST(makeRequest(), makeParams("mp-1"));
    expect(res.status).toBe(200);
    expect(mockConsumeOnRetry).toHaveBeenCalledWith(
      expect.objectContaining({
        maturityPaymentId: "mp-1",
        escrowAccountId: "acct-1",
        settlementId: "settle-1",
        amountCents: 25_000,
      }),
    );
    expect(consumedBeforeSend).toBe(true);
  });

  it("RETRY whose re-consume THROWS never sends: 409 ESCROW_UNFUNDED, claim reverted, no reversal", async () => {
    // `Once` — vi.clearAllMocks() in beforeEach clears CALLS, not queued
    // implementations, so a persistent rejection would leak into later tests.
    mockConsumeOnRetry.mockRejectedValueOnce(
      new Error("EscrowMaturityReservation mresv_1 is CONSUMED, not OPEN"),
    );

    const res = await POST(makeRequest(), makeParams("mp-1"));
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.reason).toBe("ESCROW_UNFUNDED");
    // THE point of the fix: the provider was never called.
    expect(mockSendWisePayoutWithCredentials).not.toHaveBeenCalled();
    expect(mockSendWisePayout).not.toHaveBeenCalled();
    // The claim is handed back so the row does not sit SENT against nothing…
    expect(mockRevertMaturityClaim).toHaveBeenCalledWith(
      expect.objectContaining({ maturityPaymentId: "mp-1" }),
    );
    // …and NO reversal is posted: the consume rolled back, there is nothing to
    // give back, and a reversal here would credit cents this payment never held.
    expect(mockReopenOnFailure).not.toHaveBeenCalled();
  });

  it("a send that THROWS is treated as a definitive failure — reversal posted, row FAILED", async () => {
    mockSendWisePayoutWithCredentials.mockRejectedValue(new Error("socket hang up"));

    const res = await POST(makeRequest(), makeParams("mp-1"));
    expect(res.status).toBe(502);
    // The pre-send consume stands until it is explicitly reversed — symmetric.
    expect(mockConsumeOnRetry).toHaveBeenCalledTimes(1);
    expect(mockReopenOnFailure).toHaveBeenCalledWith(
      expect.objectContaining({ maturityPaymentId: "mp-1", amountCents: 25_000 }),
    );
    expect(mockRevertMaturityClaim).toHaveBeenCalled();
  });

  it("AMBIGUOUS funding → 202, row STAYS SENT, NO reversal, NO revert", async () => {
    mockSendWisePayoutWithCredentials.mockResolvedValue({
      ok: false,
      fundingOutcome: "AMBIGUOUS",
      transferId: null,
      error: "Wise timed out",
    });

    const res = await POST(makeRequest(), makeParams("mp-1"));
    const body = await res.json();

    expect(res.status).toBe(202);
    expect(body).toMatchObject({ ok: true, status: "SENT", reconciling: true });
    // Never guessed FAILED — no reversal, no claim revert (money may have moved).
    expect(mockReopenOnFailure).not.toHaveBeenCalled();
    expect(mockRevertMaturityClaim).not.toHaveBeenCalled();
    // Creator NOT told "on the way" on an indeterminate outcome.
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("a create that still returned a transferId (transferId != null) also stays SENT → 202", async () => {
    mockSendWisePayoutWithCredentials.mockResolvedValue({
      ok: false,
      transferId: 8080,
      error: "post-create error",
    });

    const res = await POST(makeRequest(), makeParams("mp-1"));
    expect(res.status).toBe(202);
    expect(mockReopenOnFailure).not.toHaveBeenCalled();
  });

  it("definitive REJECTED → 502, claim reverted AND reservation reopened", async () => {
    mockSendWisePayoutWithCredentials.mockResolvedValue({
      ok: false,
      fundingOutcome: "REJECTED",
      transferId: null,
      error: "Wise rejected",
      errorCode: "transfer.insufficient_funds",
    });

    const res = await POST(makeRequest(), makeParams("mp-1"));
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(body.error).toBe("Wise rejected");
    expect(mockRevertMaturityClaim).toHaveBeenCalledWith(
      expect.objectContaining({ maturityPaymentId: "mp-1", failureReason: "Wise rejected" }),
    );
    expect(mockReopenOnFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        maturityPaymentId: "mp-1",
        escrowAccountId: "acct-1",
        settlementId: "settle-1",
        amountCents: 25_000,
      }),
    );
  });

  it("fingerprint DRIFT → 409, no send, claim reverted AND reservation reopened", async () => {
    mockFreezeOrVerifyFingerprint.mockResolvedValue({
      ok: false,
      reason: "Payout destination changed since it was first committed for dispatch",
    });

    const res = await POST(makeRequest(), makeParams("mp-1"));
    expect(res.status).toBe(409);
    expect(mockSendWisePayoutWithCredentials).not.toHaveBeenCalled();
    expect(mockRevertMaturityClaim).toHaveBeenCalled();
    expect(mockReopenOnFailure).toHaveBeenCalled();
  });

  it("a lost claim race (count 0 → claim false) → 409, no send", async () => {
    mockClaimMaturityPayment.mockResolvedValue(false);

    const res = await POST(makeRequest(), makeParams("mp-1"));
    expect(res.status).toBe(409);
    expect(mockSendWisePayoutWithCredentials).not.toHaveBeenCalled();
  });
});

// ── NON-ESCROW lane ────────────────────────────────────────────────────────
describe("non-escrow Wise lane", () => {
  // getMaturityEscrowContext → null by default (beforeEach), so this lane runs.

  it("Wise kill-switch OFF → 403, NO claim, ZERO sends (brief item 7)", async () => {
    mockGetWiseAllSendsEnabled.mockResolvedValue(false);

    const res = await POST(makeRequest(), makeParams("mp-1"));
    expect(res.status).toBe(403);
    expect(mockClaimMaturityPayment).not.toHaveBeenCalled();
    expect(mockSendWisePayout).not.toHaveBeenCalled();
    // The escrow rail is never touched on a non-escrow payment.
    expect(mockSendWisePayoutWithCredentials).not.toHaveBeenCalled();
  });

  it("launch gate blocked → 403 BEFORE the claim", async () => {
    mockAssertLaunchAllowed.mockRejectedValue(
      new MockPayoutLaunchBlockedError("MANUAL_WISE", "NOT_ALLOWLISTED"),
    );

    const res = await POST(makeRequest(), makeParams("mp-1"));
    const body = await res.json();
    expect(res.status).toBe(403);
    expect(body.reason).toBe("NOT_ALLOWLISTED");
    expect(mockClaimMaturityPayment).not.toHaveBeenCalled();
  });

  it("success from BRAND credentials → 200 SENT, reservation committed, ZERO escrow writes", async () => {
    mockSendWisePayout.mockResolvedValue({ ok: true, transferId: 42 });

    const res = await POST(makeRequest(), makeParams("mp-1"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, status: "SENT", transferId: 42 });
    expect(mockSendWisePayout).toHaveBeenCalledTimes(1);
    expect(mockSendWisePayoutWithCredentials).not.toHaveBeenCalled();
    expect(mockCommitReservation).toHaveBeenCalledWith("resv-1");
    // Non-escrow writes NO escrow ledger entries.
    expect(mockReopenOnFailure).not.toHaveBeenCalled();
    expect(mockConsumeOnRetry).not.toHaveBeenCalled();
  });

  it("reservation DECLINED (insufficient) → 409, no claim, no send", async () => {
    mockAcquireManualReservation.mockResolvedValue({
      ok: false,
      reason: "insufficient",
      availableCents: 100,
      requiredCents: 25_000,
      reservedByOthersCents: 0,
    });

    const res = await POST(makeRequest(), makeParams("mp-1"));
    expect(res.status).toBe(409);
    expect(mockClaimMaturityPayment).not.toHaveBeenCalled();
    expect(mockSendWisePayout).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────
// EMERGENCY STOP — the brand "Pay Now" path must not route around it.
// ─────────────────────────────────────────────────────────────────────────
describe("escrow payout kill switch — brand-initiated escrow-backed dispatch", () => {
  beforeEach(() => {
    mockGetMaturityEscrowContext.mockResolvedValue({
      escrowAccountId: "acct-1",
      settlementId: "settle-1",
      amountCents: 100_000,
    } as EscrowCtx);
  });

  it("returns 503 and sends NOTHING when the switch is engaged", async () => {
    mockAssertKillSwitch.mockResolvedValue({ reason: "kill switch is ENGAGED (engaged by eason)" });

    const res = await POST(makeRequest(), { params: Promise.resolve({ id: "mp-1" }) });

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toMatchObject({ reason: "ESCROW_KILL_SWITCH" });
    expect(mockSendWisePayoutWithCredentials).not.toHaveBeenCalled();
  });

  it("refuses BEFORE the claim — the row is left untouched and stays payable", async () => {
    mockAssertKillSwitch.mockResolvedValue({ reason: "kill switch is ENGAGED" });

    await POST(makeRequest(), { params: Promise.resolve({ id: "mp-1" }) });

    // No claim, no fingerprint freeze, no reversal, no re-consume: nothing to
    // unwind when the switch is lifted.
    expect(mockClaimMaturityPayment).not.toHaveBeenCalled();
    expect(mockFreezeOrVerifyFingerprint).not.toHaveBeenCalled();
    expect(mockReopenOnFailure).not.toHaveBeenCalled();
    expect(mockConsumeOnRetry).not.toHaveBeenCalled();
  });

  it("is consulted BEFORE the treasury balance probe — the stop short-circuits everything", async () => {
    mockAssertKillSwitch.mockResolvedValue({ reason: "kill switch is ENGAGED" });

    await POST(makeRequest(), { params: Promise.resolve({ id: "mp-1" }) });

    expect(mockCheckPlatformWiseBalance).not.toHaveBeenCalled();
  });

  it("dispatches normally once disengaged", async () => {
    mockAssertKillSwitch.mockResolvedValue(null);
    mockSendWisePayoutWithCredentials.mockResolvedValue({
      ok: true,
      transferId: 777,
      fundingOutcome: "COMPLETED",
    });

    const res = await POST(makeRequest(), { params: Promise.resolve({ id: "mp-1" }) });

    expect(res.status).toBe(200);
    expect(mockSendWisePayoutWithCredentials).toHaveBeenCalledTimes(1);
  });
});
