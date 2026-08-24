/**
 * POST /api/brand/maturity-payments/[id]/payout/paypal — dispatch branching.
 *
 * The maturity-window PayPal route:
 *   - ESCROW-BACKED payments dispatch from RIPPLE'S OWN PayPal app under the
 *     "PAYPAL" treasury lock and platform-balance pre-check. That lane has its
 *     own suite (route.escrow.test.ts); here we only pin the BRANCH — an
 *     escrow-backed row must never reach the brand-credential path.
 *   - NON-ESCROW payments pay from the BRAND'S OWN PayPal credentials
 *     (claim → freeze/verify → send), ZERO escrow writes.
 *
 * The dispatch primitives are unit-tested against fake-prisma separately; here
 * they're mocked so the route contract is isolated.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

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
  // The PayPal emergency stop's store. `@/lib/site-settings` is deliberately
  // NOT module-mocked: the REAL getPayPalAllSendsEnabled policy runs in every
  // test here and only the single row read it depends on is stubbed, so
  // flipping this flips real policy rather than a test double's opinion. The
  // engaged/refusal cases live in route.kill-switch.test.ts.
  siteSettings: { findUnique: vi.fn() },
}));
type Anon<T> = (...a: unknown[]) => Promise<T>;
type FingerprintCheck = { ok: true } | { ok: false; reason: string };

const mockDecrypt = vi.hoisted(() => vi.fn());
const mockCreateNotification = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockSendPayPalPayout = vi.hoisted(() => vi.fn());

const mockIsEscrowBacked = vi.hoisted(() => vi.fn<Anon<boolean>>(async () => false));
const mockClaimMaturityPayment = vi.hoisted(() => vi.fn<Anon<boolean>>(async () => true));
const mockRevertMaturityClaim = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockFreezeOrVerifyFingerprint = vi.hoisted(() => vi.fn<Anon<FingerprintCheck>>(async () => ({ ok: true })));
const mockUpsertTransaction = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));

// ── Escrow-lane collaborators ──────────────────────────────────────────────
// Stubbed only so the escrow branch is REACHABLE without touching Postgres or
// PayPal. This suite asserts the BRANCH, not the lane's behaviour — the lane
// itself is covered by route.escrow.test.ts. The platform balance is left
// unconfigured here so the branch refuses cleanly instead of "sending".
const mockSendWithCredentials = vi.hoisted(() =>
  vi.fn<Anon<{ ok: boolean; error: string }>>(async () => ({ ok: false, error: "unused" })),
);
const mockGetEscrowContext = vi.hoisted(() =>
  vi.fn<Anon<{ escrowAccountId: string; settlementId: string; amountCents: number } | null>>(
    async () => ({ escrowAccountId: "esc-1", settlementId: "settle-1", amountCents: 25_000 }),
  ),
);
const mockAssertKillSwitch = vi.hoisted(() => vi.fn<Anon<null>>(async () => null));
const mockReopenOnFailure = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockConsumeOnRetry = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockRecordAlert = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));

vi.mock("@/lib/brand-auth", () => ({ requireBrandSession: () => mockRequireBrandSession() }));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardImpersonation(),
}));
vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: (...a: unknown[]) => mockBlockCommunity(...a),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/encrypt", () => ({ decrypt: mockDecrypt, encrypt: vi.fn((v: string) => v) }));
vi.mock("@/lib/notification-service", () => ({ createNotification: mockCreateNotification }));
vi.mock("@/lib/payout/paypal-payouts", () => ({
  sendPayPalPayout: (...a: unknown[]) => mockSendPayPalPayout(...a),
  sendPayPalPayoutWithCredentials: (...a: unknown[]) => mockSendWithCredentials(...a),
}));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
  }),
);
vi.mock("@/lib/escrow/treasury", () => ({
  checkPlatformPayPalBalance: async () => ({
    ok: false,
    reason: "NOT_CONFIGURED",
    availableCents: null,
  }),
  checkPlatformCredentialModeCoherence: () => ({ coherent: true }),
}));
vi.mock("@/lib/escrow/disburse-lock", () => ({
  withTreasuryCheckLock: async (_rail: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/payout/platform-credentials", () => ({
  getPlatformPayPalCredentials: () => ({ configured: false }),
}));
vi.mock("@/lib/escrow/maturity-dispatch", () => ({
  isEscrowBackedMaturityPayment: (...a: unknown[]) => mockIsEscrowBacked(...a),
  getMaturityEscrowContext: (...a: unknown[]) => mockGetEscrowContext(...a),
  assertEscrowMaturityDispatchAllowed: (...a: unknown[]) => mockAssertKillSwitch(...a),
  claimMaturityPayment: (...a: unknown[]) => mockClaimMaturityPayment(...a),
  revertMaturityClaim: (...a: unknown[]) => mockRevertMaturityClaim(...a),
  freezeOrVerifyMaturityRecipientFingerprint: (...a: unknown[]) => mockFreezeOrVerifyFingerprint(...a),
  reopenMaturityEscrowOnFailure: (...a: unknown[]) => mockReopenOnFailure(...a),
  consumeMaturityEscrowForRetryDispatch: (...a: unknown[]) => mockConsumeOnRetry(...a),
  upsertMaturityPaymentTransaction: (...a: unknown[]) => mockUpsertTransaction(...a),
}));

import { POST } from "@/app/api/brand/maturity-payments/[id]/payout/paypal/route";
import { NextRequest, NextResponse } from "next/server";

function makeRequest(): NextRequest {
  return new NextRequest("http://localhost/api/brand/maturity-payments/mp-1/payout/paypal", {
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
    brand: { id: "brand-1", name: "Acme", email: "brand@example.com" },
    creator: { id: "creator-1", name: "Jane Creator", email: "jane@example.com" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrandSession.mockResolvedValue(successSession());
  mockGuardImpersonation.mockResolvedValue(null);
  mockBlockCommunity.mockResolvedValue(null);
  mockPrisma.payCycleMaturityPayment.findFirst.mockResolvedValue(validPayment());
  // Production's normal state: the stop is DISENGAGED (schema default true), so
  // every pre-existing case below behaves exactly as it did before the switch.
  mockPrisma.siteSettings.findUnique.mockResolvedValue({
    id: "default",
    paypalAllSendsEnabled: true,
  });
  mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
    creatorId: "creator-1",
    brandId: "brand-1",
    method: "PAYPAL",
    details: "enc",
  });
  mockDecrypt.mockImplementation(() => JSON.stringify({ paypalEmail: "jane@example.com" }));
  mockIsEscrowBacked.mockResolvedValue(false);
  mockClaimMaturityPayment.mockResolvedValue(true);
  mockFreezeOrVerifyFingerprint.mockResolvedValue({ ok: true });
});

describe("access guards", () => {
  it("403 for a non-OWNER, before any lookup", async () => {
    mockRequireBrandSession.mockResolvedValue({ brandId: "brand-1", teamRole: "MANAGER", error: null });
    const res = await POST(makeRequest(), makeParams("mp-1"));
    expect(res.status).toBe(403);
    expect(mockPrisma.payCycleMaturityPayment.findFirst).not.toHaveBeenCalled();
  });

  it("404 when the payment is not found", async () => {
    mockPrisma.payCycleMaturityPayment.findFirst.mockResolvedValue(null);
    const res = await POST(makeRequest(), makeParams("mp-1"));
    expect(res.status).toBe(404);
  });
});

describe("escrow-backed rows take the ESCROW lane, never the brand lane", () => {
  it("never sends from BRAND credentials, whatever the escrow lane decides", async () => {
    mockIsEscrowBacked.mockResolvedValue(true);

    await POST(makeRequest(), makeParams("mp-1"));

    // `sendPayPalPayout` is the BRAND-credential entry point. Paying an
    // escrow-funded row out of the brand's own PayPal account would move the
    // wrong party's money and strand the escrow reservation, so it must never
    // be reached on this branch — this suite mocks the escrow lane's
    // collaborators away, so the lane refuses, but the assertion that matters
    // holds either way.
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
  });
});

describe("non-escrow PayPal lane", () => {
  it("success from BRAND credentials → 200 payoutBatchId, creator notified", async () => {
    mockSendPayPalPayout.mockResolvedValue({
      ok: true,
      payoutBatchId: "batch-1",
      responsePayload: { batch_header: {} },
    });

    const res = await POST(makeRequest(), makeParams("mp-1"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, payoutBatchId: "batch-1" });
    expect(mockClaimMaturityPayment).toHaveBeenCalledWith("mp-1", "PAYPAL");
    expect(mockSendPayPalPayout).toHaveBeenCalledTimes(1);
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "creator-1", type: "PAYOUT_SENT" }),
    );
  });

  it("400 when the creator's method is not PAYPAL", async () => {
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
      creatorId: "creator-1",
      brandId: "brand-1",
      method: "WISE",
      details: "enc",
    });
    const res = await POST(makeRequest(), makeParams("mp-1"));
    expect(res.status).toBe(400);
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
  });

  it("fingerprint DRIFT → 409, claim reverted, no send", async () => {
    mockFreezeOrVerifyFingerprint.mockResolvedValue({ ok: false, reason: "destination changed" });

    const res = await POST(makeRequest(), makeParams("mp-1"));
    expect(res.status).toBe(409);
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
    expect(mockRevertMaturityClaim).toHaveBeenCalled();
  });

  it("provider failure → 502, claim reverted, brand notified", async () => {
    mockSendPayPalPayout.mockResolvedValue({ ok: false, error: "PayPal declined" });

    const res = await POST(makeRequest(), makeParams("mp-1"));
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(body.error).toBe("PayPal declined");
    expect(mockRevertMaturityClaim).toHaveBeenCalledWith(
      expect.objectContaining({ maturityPaymentId: "mp-1", failureReason: "PayPal declined" }),
    );
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "brand-1", type: "PAYOUT_FAILED" }),
    );
  });

  it("a lost claim race (claim false) → 409, no send", async () => {
    mockClaimMaturityPayment.mockResolvedValue(false);
    const res = await POST(makeRequest(), makeParams("mp-1"));
    expect(res.status).toBe(409);
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
  });
});
