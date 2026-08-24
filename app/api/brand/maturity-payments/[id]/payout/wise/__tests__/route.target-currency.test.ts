/**
 * POST /api/brand/maturity-payments/[id]/payout/wise — the creator's chosen
 * DELIVERY currency must reach the PROVIDER, on BOTH lanes.
 *
 * `@/lib/payout/wise-payouts` is deliberately NOT mocked here (the sibling
 * route.test.ts stubs it to isolate branching): the REAL Wise client runs and
 * only `global.fetch` is stubbed, so every assertion is about the ACTUAL HTTP
 * request bodies. Asserting "the route passed an object with a targetCurrency
 * key" would have proven nothing about the bug — the key existed on
 * `WisePayoutInput` all along; what was missing was the decrypted-details
 * projection that fills it.
 *
 * Both lanes are covered because they call DIFFERENT client entrypoints with
 * DIFFERENT credentials:
 *   - ESCROW-BACKED → `sendWisePayoutWithCredentials` (Ripple's own profile)
 *   - NON-ESCROW    → `sendWisePayout` (the brand's connected integration)
 *
 * The no-choice case is pinned as an exact wire trace, so a stray key or an
 * eagerly-defaulted "USD" leaking out of the route fails.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

type Anon<T> = (...a: unknown[]) => Promise<T>;
type TreasuryCheck = { ok: true } | { ok: false; reason: string };
type FingerprintCheck = { ok: true } | { ok: false; reason: string };
type EscrowCtx = { escrowAccountId: string; settlementId: string; amountCents: number };
type Reservation =
  | { ok: true; reservationId: string }
  | { ok: false; reason: string };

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
  // Read by the REAL wise client's `loadWiseIntegration` on the NON-ESCROW lane.
  paymentIntegration: { findFirst: vi.fn() },
}));

const mockDecrypt = vi.hoisted(() => vi.fn());
const mockCreateNotification = vi.hoisted(() => vi.fn(async () => {}));
const mockAcquireManualReservation = vi.hoisted(() =>
  vi.fn<Anon<Reservation>>(async () => ({ ok: true, reservationId: "resv-1" })),
);
const mockCommitReservation = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockReleaseReservation = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockRecordAlert = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockGetWiseAllSendsEnabled = vi.hoisted(() => vi.fn<Anon<boolean>>(async () => true));
const mockCheckPlatformWiseBalance = vi.hoisted(() =>
  vi.fn<Anon<TreasuryCheck>>(async () => ({ ok: true })),
);
const mockWithTreasuryCheckLock = vi.hoisted(() =>
  vi.fn(async (_rail: string, fn: () => Promise<unknown>) => fn()),
);
const mockGetPlatformWiseCredentials = vi.hoisted(() =>
  vi.fn<
    (...a: unknown[]) => {
      configured: boolean;
      value: { apiToken: string; profileId: number };
    }
  >(() => ({ configured: true, value: { apiToken: "platform-tok", profileId: 42 } })),
);
const mockWiseGetBalances = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<unknown[]>>(async () => [{}]),
);
const mockSumAvailableBalance = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => number>(() => 100_000),
);

const mockAssertKillSwitch = vi.hoisted(() =>
  vi.fn<Anon<{ reason: string } | null>>(async () => null),
);
const mockGetMaturityEscrowContext = vi.hoisted(() =>
  vi.fn<Anon<EscrowCtx | null>>(async () => null),
);
const mockClaimMaturityPayment = vi.hoisted(() => vi.fn<Anon<boolean>>(async () => true));
const mockRevertMaturityClaim = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockFreezeOrVerifyFingerprint = vi.hoisted(() =>
  vi.fn<Anon<FingerprintCheck>>(async () => ({ ok: true })),
);
const mockReopenOnFailure = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockConsumeOnRetry = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockUpsertTransaction = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockAssertLaunchAllowed = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<void>>(async () => undefined),
);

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
// NOTE: "@/lib/payout/wise-payouts" is intentionally NOT mocked.
vi.mock("@/lib/payout/wise-client", () => ({
  wiseGetBalances: (...a: unknown[]) => mockWiseGetBalances(...a),
  sumAvailableBalance: (...a: unknown[]) => mockSumAvailableBalance(...a),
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
  PayoutLaunchBlockedError: class extends Error {},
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
  freezeOrVerifyMaturityRecipientFingerprint: (...a: unknown[]) =>
    mockFreezeOrVerifyFingerprint(...a),
  reopenMaturityEscrowOnFailure: (...a: unknown[]) => mockReopenOnFailure(...a),
  consumeMaturityEscrowForRetryDispatch: (...a: unknown[]) => mockConsumeOnRetry(...a),
  upsertMaturityPaymentTransaction: (...a: unknown[]) => mockUpsertTransaction(...a),
}));

import { POST } from "@/app/api/brand/maturity-payments/[id]/payout/wise/route";
import { NextRequest } from "next/server";

/** PAYMENT_MODE is unset in the unit suite ⇒ the client resolves to sandbox. */
const WISE_BASE = "https://api.sandbox.transferwise.tech";
const PLATFORM_PROFILE = 42;
const BRAND_PROFILE = 7;

interface RecordedCall {
  method: string;
  url: string;
  token: string | undefined;
  body: unknown;
}
let calls: RecordedCall[];

function jsonResponse(payload: unknown): Response {
  return { ok: true, status: 200, json: async () => payload } as unknown as Response;
}

function installWiseFetchStub(profileId: number): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const headers = (init.headers ?? {}) as Record<string, string>;
      calls.push({
        method: (init.method ?? "GET").toUpperCase(),
        url,
        token: headers.Authorization,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      });
      if (url.endsWith("/v1/accounts")) return jsonResponse({ id: 777 });
      if (url.endsWith(`/v3/profiles/${profileId}/quotes`)) {
        return jsonResponse({
          id: "quote-1",
          rate: 0.91,
          paymentOptions: [
            { payIn: "BALANCE", payOut: "BALANCE", disabled: false, targetAmount: 227.5 },
          ],
        });
      }
      if (url.endsWith("/account-requirements")) return jsonResponse([{ type: "email" }]);
      if (url.endsWith("/v1/transfers")) return jsonResponse({ id: 555 });
      if (url.endsWith("/payments")) return jsonResponse({ status: "COMPLETED" });
      throw new Error(`unexpected Wise call: ${url}`);
    }),
  );
}

function makeRequest(): NextRequest {
  return new NextRequest("http://localhost/api/brand/maturity-payments/mp-1/payout/wise", {
    method: "POST",
  });
}
const params = { params: Promise.resolve({ id: "mp-1" }) };

function validPayment() {
  return {
    id: "mp-1",
    settlementId: "settle-1",
    brandId: "brand-1",
    creatorId: "creator-1",
    status: "PENDING",
    amount: 250,
    currency: "USD",
    creator: { id: "creator-1", name: "Jane Creator", email: "jane@example.com" },
  };
}

/**
 * Puts the given decrypted CreatorPayoutInfo blob in front of the route.
 *
 * Input-aware, because the REAL Wise client also calls `decrypt` — on the
 * brand's stored API token (`loadWiseIntegration`). A blanket "return the
 * details blob" stub would hand that JSON back as the bearer token.
 */
function payoutDetails(details: Record<string, unknown>): void {
  mockDecrypt.mockImplementation((ciphertext: string) =>
    ciphertext === "enc" ? JSON.stringify(details) : ciphertext,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  calls = [];
  installWiseFetchStub(PLATFORM_PROFILE);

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
    method: "WISE",
    details: "enc",
  });
  mockPrisma.paymentIntegration.findFirst.mockResolvedValue({
    wiseApiToken: "brand-tok",
    wiseProfileId: BRAND_PROFILE,
    wiseLive: false,
  });
  payoutDetails({ wiseEmail: "jane@example.com" });
  mockGetMaturityEscrowContext.mockResolvedValue(null);
  mockClaimMaturityPayment.mockResolvedValue(true);
  mockFreezeOrVerifyFingerprint.mockResolvedValue({ ok: true });
  mockAssertKillSwitch.mockResolvedValue(null);
  mockCheckPlatformWiseBalance.mockResolvedValue({ ok: true });
  mockGetWiseAllSendsEnabled.mockResolvedValue(true);
  mockAcquireManualReservation.mockResolvedValue({ ok: true, reservationId: "resv-1" });
  mockGetPlatformWiseCredentials.mockReturnValue({
    configured: true,
    value: { apiToken: "platform-tok", profileId: PLATFORM_PROFILE },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The exact wire trace of a pre-uncap maturity Wise payout, for `profileId`. */
function legacyUsdTrace(profileId: number, token: string) {
  return [
    {
      method: "POST",
      url: `${WISE_BASE}/v1/accounts`,
      token: `Bearer ${token}`,
      body: {
        currency: "USD",
        type: "email",
        profile: profileId,
        accountHolderName: "Jane Creator",
        details: { email: "jane@example.com" },
      },
    },
    {
      method: "POST",
      url: `${WISE_BASE}/v3/profiles/${profileId}/quotes`,
      token: `Bearer ${token}`,
      body: {
        sourceCurrency: "USD",
        targetCurrency: "USD",
        sourceAmount: 250,
        payOut: "BALANCE",
        preferredPayIn: "BALANCE",
      },
    },
    {
      method: "POST",
      url: `${WISE_BASE}/v1/transfers`,
      token: `Bearer ${token}`,
      body: {
        targetAccount: 777,
        quoteUuid: "quote-1",
        customerTransactionId: expect.any(String),
        details: {
          reference: "RippleUGC-mp-1",
          transferPurpose: "verification.transfers.purpose.other",
        },
      },
    },
    {
      method: "POST",
      url: `${WISE_BASE}/v3/profiles/${profileId}/transfers/555/payments`,
      token: `Bearer ${token}`,
      body: { type: "BALANCE" },
    },
  ];
}

describe("ESCROW-BACKED lane (platform credentials)", () => {
  beforeEach(() => {
    mockGetMaturityEscrowContext.mockResolvedValue({
      escrowAccountId: "acct-1",
      settlementId: "settle-1",
      amountCents: 25_000,
    });
  });

  it("the creator's chosen currency reaches Wise: EUR recipient + EUR quote, paid from the PLATFORM profile", async () => {
    payoutDetails({ wiseEmail: "jane@example.com", wisePayoutCurrency: "EUR" });

    const res = await POST(makeRequest(), params);
    expect(res.status).toBe(200);

    const quote = calls.find((c) => c.url === `${WISE_BASE}/v3/profiles/42/quotes`);
    expect(quote?.body).toEqual({
      sourceCurrency: "USD",
      targetCurrency: "EUR",
      sourceAmount: 250,
      payOut: "BALANCE",
      preferredPayIn: "BALANCE",
    });
    expect(quote?.token).toBe("Bearer platform-tok");

    const recipient = calls.find((c) => c.url === `${WISE_BASE}/v1/accounts`);
    expect(recipient?.body).toEqual({
      currency: "EUR",
      type: "email",
      profile: PLATFORM_PROFILE,
      accountHolderName: "Jane Creator",
      details: { email: "jane@example.com" },
    });
  });

  it("the USD DEBIT is unchanged by the delivery currency — sourceAmount is still the full USD obligation", async () => {
    payoutDetails({ wiseEmail: "jane@example.com", wisePayoutCurrency: "PHP" });

    await POST(makeRequest(), params);

    const quote = calls.find((c) => c.url === `${WISE_BASE}/v3/profiles/42/quotes`);
    // Quoting by sourceAmount is what keeps the USD figure the obligation and
    // leaves Ripple carrying no FX risk.
    expect((quote?.body as { sourceAmount: number }).sourceAmount).toBe(250);
    expect((quote?.body as { sourceCurrency: string }).sourceCurrency).toBe("USD");
    expect(mockConsumeOnRetry).toHaveBeenCalledWith(
      expect.objectContaining({ amountCents: 25_000 }),
    );
  });

  it("no chosen currency ⇒ byte-identical to the legacy USD send", async () => {
    payoutDetails({ wiseEmail: "jane@example.com" });

    const res = await POST(makeRequest(), params);
    expect(res.status).toBe(200);

    expect(calls).toEqual(legacyUsdTrace(PLATFORM_PROFILE, "platform-tok"));
  });

  it("a blank stored currency is treated as no choice", async () => {
    payoutDetails({ wiseEmail: "jane@example.com", wisePayoutCurrency: "" });

    await POST(makeRequest(), params);

    expect(calls).toEqual(legacyUsdTrace(PLATFORM_PROFILE, "platform-tok"));
  });
});

describe("NON-ESCROW lane (brand credentials)", () => {
  beforeEach(() => {
    installWiseFetchStub(BRAND_PROFILE);
    mockGetMaturityEscrowContext.mockResolvedValue(null);
  });

  it("the creator's chosen currency reaches Wise on the brand's own profile", async () => {
    payoutDetails({ wiseEmail: "jane@example.com", wisePayoutCurrency: "gbp" });

    const res = await POST(makeRequest(), params);
    expect(res.status).toBe(200);

    const quote = calls.find((c) => c.url === `${WISE_BASE}/v3/profiles/7/quotes`);
    expect(quote?.body).toEqual({
      sourceCurrency: "USD",
      // Normalised to upper case by the client before it reaches Wise.
      targetCurrency: "GBP",
      sourceAmount: 250,
      payOut: "BALANCE",
      preferredPayIn: "BALANCE",
    });
    expect(quote?.token).toBe("Bearer brand-tok");

    const recipient = calls.find((c) => c.url === `${WISE_BASE}/v1/accounts`);
    expect((recipient?.body as { currency: string }).currency).toBe("GBP");
  });

  it("no chosen currency ⇒ byte-identical to the legacy USD send", async () => {
    payoutDetails({ wiseEmail: "jane@example.com" });

    const res = await POST(makeRequest(), params);
    expect(res.status).toBe(200);

    expect(calls).toEqual(legacyUsdTrace(BRAND_PROFILE, "brand-tok"));
  });

  it("keeps the currency OUT of the recipient fingerprint", async () => {
    payoutDetails({ wiseEmail: "jane@example.com", wisePayoutCurrency: "EUR" });

    await POST(makeRequest(), params);

    expect(mockFreezeOrVerifyFingerprint).toHaveBeenCalledWith({
      maturityPaymentId: "mp-1",
      method: "WISE",
      wiseEmail: "jane@example.com",
    });
  });
});
