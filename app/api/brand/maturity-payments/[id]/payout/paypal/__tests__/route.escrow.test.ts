/**
 * POST /api/brand/maturity-payments/[id]/payout/paypal — the ESCROW-BACKED lane.
 *
 * This lane used to be a single unconditional 409 `ESCROW_PAYPAL_UNSUPPORTED`,
 * justified by "there is no reusable read-Ripple's-PayPal-balance call, so
 * `checkPlatformPayPalBalance` always returns UNVERIFIABLE". That premise died
 * when the real `GET /v1/reporting/balances` read landed, so the leg now
 * dispatches from PLATFORM credentials under the same treasury lock and
 * pre-check the escrow disburse router uses.
 *
 * What these tests pin is that the refusal was replaced by a REAL GATE, not
 * removed: every not-ok treasury reason still HOLDS without claiming the row,
 * both emergency stops still refuse, and a definitive provider failure still
 * reopens the escrow reservation. The one genuinely new behaviour — a verified,
 * sufficient balance lets the send happen — is asserted once, explicitly.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type Anon<T> = (...a: unknown[]) => Promise<T>;
type FingerprintCheck = { ok: true } | { ok: false; reason: string };
type BalanceCheck =
  | { ok: true; availableCents: number }
  | { ok: false; reason: string; availableCents: number | null; error?: string };

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
const mockGuardImpersonation = vi.hoisted(() =>
  vi.fn<() => Promise<Response | null>>(async () => null),
);
const mockBlockCommunity = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<Response | null>>(async () => null),
);
const mockPrisma = vi.hoisted(() => ({
  payCycleMaturityPayment: { findFirst: vi.fn(), update: vi.fn(async () => ({})) },
  creatorPayoutInfo: { findUnique: vi.fn() },
  siteSettings: { findUnique: vi.fn() },
}));

const mockDecrypt = vi.hoisted(() => vi.fn());
const mockCreateNotification = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockRecordAlert = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockSendPayPalPayout = vi.hoisted(() => vi.fn());
const mockSendWithCredentials = vi.hoisted(() => vi.fn());
const mockGetPayPalAllSendsEnabled = vi.hoisted(() => vi.fn<Anon<boolean>>(async () => true));

const mockIsEscrowBacked = vi.hoisted(() => vi.fn<Anon<boolean>>(async () => true));
const mockGetEscrowContext = vi.hoisted(() => vi.fn());
const mockAssertKillSwitch = vi.hoisted(() =>
  vi.fn<Anon<{ reason: string } | null>>(async () => null),
);
const mockClaimMaturityPayment = vi.hoisted(() => vi.fn<Anon<boolean>>(async () => true));
const mockRevertMaturityClaim = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockFreezeOrVerifyFingerprint = vi.hoisted(() =>
  vi.fn<Anon<FingerprintCheck>>(async () => ({ ok: true })),
);
const mockReopenOnFailure = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockConsumeOnRetry = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockUpsertTransaction = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));

const mockCheckPlatformPayPalBalance = vi.hoisted(() => vi.fn<Anon<BalanceCheck>>());
const mockCheckCoherence = vi.hoisted(() => vi.fn(() => ({ coherent: true })));
const mockWithTreasuryCheckLock = vi.hoisted(() =>
  vi.fn(async (_rail: string, fn: () => Promise<unknown>) => fn()),
);
const mockGetPlatformPayPalCredentials = vi.hoisted(() => vi.fn());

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
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
  }),
);
vi.mock("@/lib/payout/paypal-payouts", () => ({
  sendPayPalPayout: (...a: unknown[]) => mockSendPayPalPayout(...a),
  sendPayPalPayoutWithCredentials: (...a: unknown[]) => mockSendWithCredentials(...a),
}));
vi.mock("@/lib/site-settings", () => ({
  getPayPalAllSendsEnabled: (...a: unknown[]) => mockGetPayPalAllSendsEnabled(...a),
}));
vi.mock("@/lib/escrow/treasury", () => ({
  checkPlatformPayPalBalance: (...a: unknown[]) => mockCheckPlatformPayPalBalance(...a),
  checkPlatformCredentialModeCoherence: () => mockCheckCoherence(),
}));
vi.mock("@/lib/escrow/disburse-lock", () => ({
  withTreasuryCheckLock: (...a: unknown[]) =>
    (mockWithTreasuryCheckLock as unknown as (...a: unknown[]) => unknown)(...a),
}));
vi.mock("@/lib/payout/platform-credentials", () => ({
  getPlatformPayPalCredentials: (...a: unknown[]) => mockGetPlatformPayPalCredentials(...a),
}));
vi.mock("@/lib/escrow/maturity-dispatch", () => ({
  isEscrowBackedMaturityPayment: (...a: unknown[]) => mockIsEscrowBacked(...a),
  getMaturityEscrowContext: (...a: unknown[]) => mockGetEscrowContext(...a),
  assertEscrowMaturityDispatchAllowed: (...a: unknown[]) => mockAssertKillSwitch(...a),
  claimMaturityPayment: (...a: unknown[]) => mockClaimMaturityPayment(...a),
  revertMaturityClaim: (...a: unknown[]) => mockRevertMaturityClaim(...a),
  freezeOrVerifyMaturityRecipientFingerprint: (...a: unknown[]) =>
    mockFreezeOrVerifyFingerprint(...a),
  reopenMaturityEscrowOnFailure: (...a: unknown[]) => mockReopenOnFailure(...a),
  consumeMaturityEscrowForRetryDispatch: (...a: unknown[]) => mockConsumeOnRetry(...a),
  upsertMaturityPaymentTransaction: (...a: unknown[]) => mockUpsertTransaction(...a),
}));

import { POST } from "@/app/api/brand/maturity-payments/[id]/payout/paypal/route";
import { NextRequest } from "next/server";

function makeRequest(): NextRequest {
  return new NextRequest("http://localhost/api/brand/maturity-payments/mp-1/payout/paypal", {
    method: "POST",
  });
}
const params = { params: Promise.resolve({ id: "mp-1" }) };

const ESCROW_CONTEXT = {
  escrowAccountId: "esc-acct-1",
  settlementId: "settle-1",
  amountCents: 25_000,
};

function validPayment() {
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
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrandSession.mockResolvedValue({
    userId: "brand-1",
    brandId: "brand-1",
    teamRole: "OWNER" as const,
    error: null,
  });
  mockGuardImpersonation.mockResolvedValue(null);
  mockBlockCommunity.mockResolvedValue(null);
  mockPrisma.payCycleMaturityPayment.findFirst.mockResolvedValue(validPayment());
  mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
    creatorId: "creator-1",
    brandId: "brand-1",
    method: "PAYPAL",
    details: "enc",
  });
  mockDecrypt.mockImplementation(() => JSON.stringify({ paypalEmail: "jane@example.com" }));

  mockIsEscrowBacked.mockResolvedValue(true);
  mockGetEscrowContext.mockResolvedValue(ESCROW_CONTEXT);
  mockAssertKillSwitch.mockResolvedValue(null);
  mockClaimMaturityPayment.mockResolvedValue(true);
  mockFreezeOrVerifyFingerprint.mockResolvedValue({ ok: true });
  mockGetPayPalAllSendsEnabled.mockResolvedValue(true);
  mockCheckCoherence.mockReturnValue({ coherent: true });
  mockWithTreasuryCheckLock.mockImplementation(
    async (_rail: string, fn: () => Promise<unknown>) => fn(),
  );
  mockCheckPlatformPayPalBalance.mockResolvedValue({ ok: true, availableCents: 100_000 });
  mockGetPlatformPayPalCredentials.mockReturnValue({
    configured: true,
    value: { clientId: "cid", clientSecret: "csec", mode: "sandbox" },
  });
  mockSendWithCredentials.mockResolvedValue({ ok: true, payoutBatchId: "batch-esc-1" });
});

describe("the stale ESCROW_PAYPAL_UNSUPPORTED refusal is gone", () => {
  it("no longer answers an escrow-backed row with a permanent hold", async () => {
    const res = await POST(makeRequest(), params);
    const body = await res.json();

    expect(body.reason).not.toBe("ESCROW_PAYPAL_UNSUPPORTED");
    expect(res.status).toBe(200);
  });

  it("the route can no longer RETURN the dead reason code", async () => {
    // Structural, because a refusal that was deleted can be reintroduced by a
    // well-meaning revert. The header still NAMES the old code (it explains why
    // it went away, which is the point of this change) — what must not come
    // back is a response that emits it.
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../route.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/reason:\s*"ESCROW_PAYPAL_UNSUPPORTED"/);
    // And the premise that justified it must not be re-asserted as fact.
    expect(source).not.toMatch(/always returns UNVERIFIABLE when configured/);
  });
});

describe("escrow-backed success — platform credentials", () => {
  it("pre-checks the platform balance under the PAYPAL treasury lock, then sends", async () => {
    const res = await POST(makeRequest(), params);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, status: "SENT", payoutBatchId: "batch-esc-1" });

    // Serialized on the SAME rail key the disburse router uses.
    expect(mockWithTreasuryCheckLock).toHaveBeenCalledWith("PAYPAL", expect.any(Function));
    expect(mockCheckPlatformPayPalBalance).toHaveBeenCalledWith(25_000);

    // Sent from PLATFORM credentials, never the brand's connected account.
    expect(mockSendWithCredentials).toHaveBeenCalledTimes(1);
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
    const [creds, input] = mockSendWithCredentials.mock.calls[0];
    expect(creds).toMatchObject({ clientId: "cid", clientSecret: "csec", live: false });
    expect(input).toMatchObject({ recipientEmail: "jane@example.com", amount: 250, currency: "USD" });

    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "creator-1", type: "PAYOUT_SENT" }),
    );
  });

  it("posts NO ledger entry on success — the escrow debit already stands", async () => {
    await POST(makeRequest(), params);
    // The settle-time consume (or the pre-send one on a retry) is the debit.
    // Success only records the provider result; it must never reopen anything.
    expect(mockReopenOnFailure).not.toHaveBeenCalled();
    expect(mockUpsertTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "PAYPAL", providerStatus: "PENDING" }),
    );
  });

  it("FUNDS BEFORE SENDING — the consume is unconditional and precedes the provider call", async () => {
    const order: string[] = [];
    mockConsumeOnRetry.mockImplementation(async () => {
      order.push("consume");
    });
    mockSendWithCredentials.mockImplementation(async () => {
      order.push("send");
      return { ok: true, payoutBatchId: "batch-esc-1" };
    });

    await POST(makeRequest(), params);

    expect(order).toEqual(["consume", "send"]);
    expect(mockConsumeOnRetry).toHaveBeenCalledWith(
      expect.objectContaining({
        maturityPaymentId: "mp-1",
        escrowAccountId: "esc-acct-1",
        settlementId: "settle-1",
        amountCents: 25_000,
      }),
    );
  });
});

describe("the treasury pre-check still HOLDS on every not-ok reason", () => {
  // The point of the change was to let a VERIFIED balance through, not to stop
  // checking. UNVERIFIABLE in particular must still hold: a balance Ripple is
  // not permitted to read is not a balance it may spend against.
  it.each(["SHORT", "UNVERIFIABLE", "PROVIDER_ERROR", "NOT_CONFIGURED"])(
    "%s → 409, no claim, no send, row untouched",
    async (reason) => {
      mockCheckPlatformPayPalBalance.mockResolvedValue({
        ok: false,
        reason,
        availableCents: null,
      });

      const res = await POST(makeRequest(), params);
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body.reason).toBe(reason);
      expect(mockClaimMaturityPayment).not.toHaveBeenCalled();
      expect(mockConsumeOnRetry).not.toHaveBeenCalled();
      expect(mockSendWithCredentials).not.toHaveBeenCalled();
      expect(mockPrisma.payCycleMaturityPayment.update).not.toHaveBeenCalled();
      expect(mockRecordAlert).toHaveBeenCalledWith(
        expect.objectContaining({ severity: "CRITICAL" }),
      );
    },
  );
});

describe("emergency stops", () => {
  it("the ESCROW payout stop refuses with 503 before the balance probe", async () => {
    mockAssertKillSwitch.mockResolvedValue({ reason: "operator stop" });

    const res = await POST(makeRequest(), params);
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.reason).toBe("ESCROW_KILL_SWITCH");
    expect(mockCheckPlatformPayPalBalance).not.toHaveBeenCalled();
    expect(mockClaimMaturityPayment).not.toHaveBeenCalled();
    expect(mockSendWithCredentials).not.toHaveBeenCalled();
  });

  it("asks the escrow stop for the PAYPAL rail specifically", async () => {
    await POST(makeRequest(), params);
    expect(mockAssertKillSwitch).toHaveBeenCalledWith({
      maturityPaymentId: "mp-1",
      rail: "PAYPAL",
    });
  });

  it("the PayPal-rail brake also refuses this lane — Ripple's balance is still PayPal money", async () => {
    mockGetPayPalAllSendsEnabled.mockResolvedValue(false);

    const res = await POST(makeRequest(), params);
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.reason).toBe("PAYPAL_SENDS_HALTED");
    expect(mockClaimMaturityPayment).not.toHaveBeenCalled();
    expect(mockSendWithCredentials).not.toHaveBeenCalled();
  });

  it("reads the PayPal brake FRESH", async () => {
    await POST(makeRequest(), params);
    expect(mockGetPayPalAllSendsEnabled).toHaveBeenCalledWith({ fresh: true });
  });

  it("a live/sandbox mode MISMATCH refuses rather than paying the wrong environment", async () => {
    mockCheckCoherence.mockReturnValue({
      coherent: false,
      rail: "PAYPAL",
      appMode: "live",
      platformMode: "sandbox",
    } as never);

    const res = await POST(makeRequest(), params);
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.reason).toBe("PLATFORM_MODE_MISMATCH");
    expect(mockSendWithCredentials).not.toHaveBeenCalled();
  });
});

describe("failure paths give the escrow reservation back", () => {
  it("a definitive provider rejection → 502, claim reverted, reservation reopened", async () => {
    mockSendWithCredentials.mockResolvedValue({ ok: false, error: "RECEIVER_UNREGISTERED" });

    const res = await POST(makeRequest(), params);
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(body.error).toBe("RECEIVER_UNREGISTERED");
    expect(mockRevertMaturityClaim).toHaveBeenCalledWith(
      expect.objectContaining({ maturityPaymentId: "mp-1" }),
    );
    // Money never left, so the cents must go back to the reservation.
    expect(mockReopenOnFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        maturityPaymentId: "mp-1",
        escrowAccountId: "esc-acct-1",
        settlementId: "settle-1",
        amountCents: 25_000,
      }),
    );
    expect(mockUpsertTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ providerStatus: "FAILED" }),
    );
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "brand-1", type: "PAYOUT_FAILED" }),
    );
  });

  it("fingerprint DRIFT → 409, no send, reservation reopened", async () => {
    mockFreezeOrVerifyFingerprint.mockResolvedValue({ ok: false, reason: "destination changed" });

    const res = await POST(makeRequest(), params);

    expect(res.status).toBe(409);
    expect(mockSendWithCredentials).not.toHaveBeenCalled();
    // Bails out ABOVE the pre-send consume, so nothing new was drawn.
    expect(mockConsumeOnRetry).not.toHaveBeenCalled();
    expect(mockReopenOnFailure).toHaveBeenCalled();
  });

  it("a consume that can no longer fund the retry → 409 ESCROW_UNFUNDED, nothing sent", async () => {
    mockConsumeOnRetry.mockRejectedValue(new Error("MaturityReservationOverdrawError"));

    const res = await POST(makeRequest(), params);
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.reason).toBe("ESCROW_UNFUNDED");
    // The whole point of consuming first: the refusal happens with zero money moved.
    expect(mockSendWithCredentials).not.toHaveBeenCalled();
    expect(mockRevertMaturityClaim).toHaveBeenCalled();
  });

  it("a lost claim race → 409, no consume, no send", async () => {
    mockClaimMaturityPayment.mockResolvedValue(false);

    const res = await POST(makeRequest(), params);

    expect(res.status).toBe(409);
    expect(mockConsumeOnRetry).not.toHaveBeenCalled();
    expect(mockSendWithCredentials).not.toHaveBeenCalled();
  });
});

describe("escrow-backed but no reservation → fail closed", () => {
  it("refuses rather than silently paying from the BRAND'S credentials", async () => {
    mockGetEscrowContext.mockResolvedValue(null);

    const res = await POST(makeRequest(), params);
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.reason).toBe("ESCROW_RESERVATION_MISSING");
    // Neither lane may send: the brand-credential path is the dangerous one here.
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
    expect(mockSendWithCredentials).not.toHaveBeenCalled();
    expect(mockClaimMaturityPayment).not.toHaveBeenCalled();
  });
});
