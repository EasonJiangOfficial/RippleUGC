/**
 * Escrow Wise leg — the creator's chosen DELIVERY currency must reach the
 * PROVIDER, not merely the candidate object.
 *
 * `sendWisePayoutWithCredentials` is deliberately NOT mocked here (unlike
 * lib/escrow/__tests__/disburse.test.ts, which stubs it): the REAL Wise client
 * runs and only `global.fetch` is stubbed, so every assertion below is about the
 * ACTUAL HTTP request bodies Ripple would put on the wire. A test that only
 * checked "the router passed a field named targetCurrency" would have passed
 * just as happily before this fix, because the field existed on
 * `WisePayoutInput` the whole time — what was missing was the projection that
 * fills it, which is invisible one layer up.
 *
 * Two properties, and the second is the one that makes the first safe to ship:
 *   1. A creator who CHOSE a currency has it reach `POST /v1/accounts`
 *      (the recipient is scoped to the delivery currency) and
 *      `POST /v3/profiles/{id}/quotes` (`targetCurrency`).
 *   2. A creator who chose NOTHING produces a byte-identical request sequence
 *      to the pre-uncap escrow send — asserted with EXACT object equality on
 *      the full ordered call list, so a stray key, a reordered flow, or an
 *      eagerly-defaulted "USD" leaking out of the router all fail.
 */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => s }));

const mockRecipientFingerprint = vi.hoisted(() =>
  vi.fn((details: Record<string, unknown>) => JSON.stringify(details)),
);
vi.mock("@/lib/payout/recipient-fingerprint", () => ({
  recipientFingerprint: (...a: [Record<string, unknown>]) => mockRecipientFingerprint(...a),
}));

const mockComputeDestinationDigest = vi.hoisted(() => vi.fn());
// C9 — see the note in disburse.test.ts: the Connect-lane resolver now lives in
// cycle-close.ts so close and disburse share ONE definition.
const mockResolveConnectLane = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => new Set<string>()),
);
vi.mock("@/lib/escrow/cycle-close", () => ({
  computePayoutDestinationDigest: (...a: unknown[]) => mockComputeDestinationDigest(...a),
  resolveConnectLaneCreatorIds: (...a: unknown[]) => mockResolveConnectLane(...a),
}));

const mockPayCycleEntryFindMany = vi.hoisted(() => vi.fn());
const mockReservationFindUnique = vi.hoisted(() => vi.fn());
const mockReservationFindUniqueOrThrow = vi.hoisted(() => vi.fn());
const mockPaymentFindMany = vi.hoisted(() => vi.fn());
const mockPaymentUpdateMany = vi.hoisted(() => vi.fn());
const mockPaymentFindUnique = vi.hoisted(() => vi.fn());
const mockPaymentUpdate = vi.hoisted(() => vi.fn());
const mockCreatorPayoutInfoFindMany = vi.hoisted(() => vi.fn());
const mockConnectedPayoutAccountFindMany = vi.hoisted(() => vi.fn());
const mockConnectedPayoutAccountFindUnique = vi.hoisted(() => vi.fn());
const mockPaymentTransactionUpsert = vi.hoisted(() => vi.fn());
const mockLedgerEntryFindUnique = vi.hoisted(() => vi.fn());
const mockKillSwitchFindUnique = vi.hoisted(() => vi.fn());
const mockTransaction = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    escrowReservation: {
      findUnique: (...a: unknown[]) => mockReservationFindUnique(...a),
      findUniqueOrThrow: (...a: unknown[]) => mockReservationFindUniqueOrThrow(...a),
    },
    payment: {
      findMany: (...a: unknown[]) => mockPaymentFindMany(...a),
      updateMany: (...a: unknown[]) => mockPaymentUpdateMany(...a),
      findUnique: (...a: unknown[]) => mockPaymentFindUnique(...a),
      update: (...a: unknown[]) => mockPaymentUpdate(...a),
    },
    creatorPayoutInfo: { findMany: (...a: unknown[]) => mockCreatorPayoutInfoFindMany(...a) },
    connectedPayoutAccount: {
      findMany: (...a: unknown[]) => mockConnectedPayoutAccountFindMany(...a),
      findUnique: (...a: unknown[]) => mockConnectedPayoutAccountFindUnique(...a),
    },
    paymentTransaction: { upsert: (...a: unknown[]) => mockPaymentTransactionUpsert(...a) },
    escrowLedgerEntry: { findUnique: (...a: unknown[]) => mockLedgerEntryFindUnique(...a) },
    payCycleEntry: { findMany: (...a: unknown[]) => mockPayCycleEntryFindMany(...a) },
    escrowKillSwitch: { findUnique: (...a: unknown[]) => mockKillSwitchFindUnique(...a) },
    $transaction: (...a: unknown[]) => mockTransaction(...a),
  },
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
    resolveAlert: vi.fn().mockResolvedValue(0),
    resolveAlertClass: vi.fn().mockResolvedValue(0),
  }),
);

const mockPostLedgerEntry = vi.hoisted(() => vi.fn());
const mockPostLedgerEntryInTx = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/ledger", () => ({
  postLedgerEntry: (...a: unknown[]) => mockPostLedgerEntry(...a),
  postLedgerEntryInTx: (...a: unknown[]) => mockPostLedgerEntryInTx(...a),
}));

const mockRecordBrandDebt = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/debt", () => ({
  recordBrandDebt: (...a: unknown[]) => mockRecordBrandDebt(...a),
}));

vi.mock("@/lib/escrow/tx", () => ({
  ESCROW_TX_OPTIONS: { maxWait: 5_000, timeout: 10_000 },
}));

const mockReleaseReservation = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/reservation", () => ({
  releaseEscrowReservation: (...a: unknown[]) => mockReleaseReservation(...a),
}));

// NOTE: "@/lib/payout/wise-payouts" is intentionally NOT mocked — that is the
// entire point of this file. PayPal is stubbed only because disburse.ts imports
// it; no PayPal candidate exists in any test here.
const mockSendPayPal = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/paypal-payouts", () => ({
  sendPayPalPayoutWithCredentials: (...a: unknown[]) => mockSendPayPal(...a),
}));

const mockGetPlatformWiseCreds = vi.hoisted(() => vi.fn());
const mockGetPlatformPayPalCreds = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/platform-credentials", () => ({
  getPlatformWiseCredentials: (...a: unknown[]) => mockGetPlatformWiseCreds(...a),
  getPlatformPayPalCredentials: (...a: unknown[]) => mockGetPlatformPayPalCreds(...a),
}));

const mockCheckStripe = vi.hoisted(() => vi.fn());
const mockCheckWise = vi.hoisted(() => vi.fn());
const mockCheckPayPal = vi.hoisted(() => vi.fn());
const mockCheckCoherence = vi.hoisted(() => vi.fn());
const mockCheckAccountEnvCoherence = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/treasury", () => ({
  checkPlatformStripeBalance: (...a: unknown[]) => mockCheckStripe(...a),
  checkPlatformWiseBalance: (...a: unknown[]) => mockCheckWise(...a),
  checkPlatformPayPalBalance: (...a: unknown[]) => mockCheckPayPal(...a),
  checkPlatformCredentialModeCoherence: (...a: unknown[]) => mockCheckCoherence(...a),
  checkEscrowAccountEnvironmentCoherence: (...a: unknown[]) => mockCheckAccountEnvCoherence(...a),
}));

const mockGetPayoutLaunchAllowlist = vi.hoisted(() => vi.fn());
vi.mock("@/lib/site-settings", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/site-settings")>("@/lib/site-settings");
  return {
    ...actual,
    getPayoutLaunchAllowlist: (...a: unknown[]) => mockGetPayoutLaunchAllowlist(...a),
  };
});

const mockCreateTransfer = vi.hoisted(() => vi.fn());
vi.mock("@/lib/stripe/connect", () => ({
  createTransfer: (...a: unknown[]) => mockCreateTransfer(...a),
  transferIdempotencyKey: (payCycleId: string, userId: string) => `payout:${payCycleId}:${userId}`,
}));
vi.mock("@/lib/stripe/connect-constants", () => ({ CONNECT_PAYMENT_PROVIDER: "STRIPE_CONNECT" }));
vi.mock("@/lib/stripe/connect-payouts-worker", () => ({
  payoutFeeCents: (amountCents: number) => Math.round((amountCents * 25) / 10_000) + 25,
}));

import { disburseEscrowCycle } from "@/lib/escrow/disburse";
import { __resetEscrowKillSwitchStateForTests } from "@/lib/escrow/kill-switch";

/**
 * PAYMENT_MODE is unset in the unit suite, so `getWiseBase` resolves to the
 * SANDBOX host regardless of the platform credential's `live` flag. That is the
 * real rule (live requires BOTH), so the pinned URLs below use the sandbox base
 * deliberately — pinning them proves the router did not quietly change hosts.
 */
const WISE_BASE = "https://api.sandbox.transferwise.tech";
const PROFILE_ID = 42;

interface RecordedCall {
  method: string;
  url: string;
  body: unknown;
}

let calls: RecordedCall[];

function jsonResponse(payload: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
  } as unknown as Response;
}

/**
 * Routes the REAL Wise client's requests to canned 2xx responses and records
 * every one, in order, with its parsed JSON body.
 */
function installWiseFetchStub(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = (init.method ?? "GET").toUpperCase();
      calls.push({
        method,
        url,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      });

      if (url.endsWith("/v1/accounts")) return jsonResponse({ id: 777 });
      if (url.endsWith(`/v3/profiles/${PROFILE_ID}/quotes`)) {
        return jsonResponse({
          id: "quote-1",
          rate: 0.91,
          paymentOptions: [
            {
              payIn: "BALANCE",
              payOut: "BALANCE",
              disabled: false,
              targetAmount: { currency: "EUR", value: 91 },
            },
          ],
        });
      }
      if (url.endsWith("/account-requirements")) return jsonResponse([{ type: "email" }]);
      if (url.endsWith("/v1/transfers")) return jsonResponse({ id: 555 });
      if (url.endsWith("/payments")) return jsonResponse({ status: "COMPLETED" });
      throw new Error(`unexpected Wise call: ${method} ${url}`);
    }),
  );
}

function reservation(overrides: Record<string, unknown> = {}) {
  return {
    id: "resv-1",
    escrowAccountId: "acct-1",
    brandId: "brand-1",
    payCycleId: "cycle-1",
    amountCents: 1_000_000,
    consumedCents: 0,
    releasedCents: 0,
    status: "OPEN",
    createdAt: new Date(),
    resolvedAt: null,
    account: { providerEnvironment: "LIVE" },
    payCycle: { escrowDestinationDigest: "digest-abc" },
    ...overrides,
  };
}

function payment(overrides: Record<string, unknown> = {}) {
  return {
    id: "pay-w1",
    brandId: "brand-1",
    creatorId: "creator-1",
    campaignId: "camp-1",
    amount: 100,
    status: "PENDING",
    creator: { id: "creator-1", name: "Creator One", email: "c1@example.com" },
    ...overrides,
  };
}

/** `@/lib/encrypt` is stubbed to identity, so `details` is plain JSON here. */
function wisePayoutInfo(details: Record<string, unknown>) {
  return {
    creatorId: "creator-1",
    brandId: "brand-1",
    method: "WISE",
    details: JSON.stringify(details),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  calls = [];
  installWiseFetchStub();

  mockReservationFindUnique.mockResolvedValue(reservation());
  mockReservationFindUniqueOrThrow.mockResolvedValue(reservation());
  mockPaymentFindMany.mockResolvedValue([payment()]);
  mockPaymentUpdateMany.mockResolvedValue({ count: 1 });
  mockPaymentFindUnique.mockResolvedValue({ recipientFingerprint: null });
  mockPaymentUpdate.mockResolvedValue({});
  mockConnectedPayoutAccountFindMany.mockResolvedValue([]);
  mockConnectedPayoutAccountFindUnique.mockResolvedValue(null);
  mockPaymentTransactionUpsert.mockResolvedValue({});
  mockLedgerEntryFindUnique.mockResolvedValue(null);
  mockTransaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
    fn({
      payment: { update: (...a: unknown[]) => mockPaymentUpdate(...a) },
      paymentTransaction: { upsert: (...a: unknown[]) => mockPaymentTransactionUpsert(...a) },
    }),
  );
  mockRecordAlert.mockResolvedValue(undefined);
  mockPostLedgerEntry.mockResolvedValue({ entry: {}, account: {}, duplicate: false });
  mockPostLedgerEntryInTx.mockResolvedValue({ entry: {}, account: {}, duplicate: false });
  mockReleaseReservation.mockResolvedValue({ reservation: {}, account: {} });
  mockGetPlatformWiseCreds.mockReturnValue({
    configured: true,
    value: { apiToken: "tok", profileId: PROFILE_ID },
  });
  mockGetPlatformPayPalCreds.mockReturnValue({
    configured: true,
    value: { clientId: "cid", clientSecret: "sec", mode: "live" },
  });
  mockCheckCoherence.mockReturnValue({ coherent: true });
  mockCheckAccountEnvCoherence.mockReturnValue({ coherent: true });
  mockCheckWise.mockResolvedValue({ ok: true, availableCents: 1_000_000 });
  mockPayCycleEntryFindMany.mockResolvedValue([{ creatorId: "creator-1", totalPay: 100 }]);
  mockComputeDestinationDigest.mockResolvedValue("digest-abc");
  mockRecordBrandDebt.mockResolvedValue({ ledgerEntry: {}, debt: null, account: {} });
  mockGetPayoutLaunchAllowlist.mockResolvedValue([]);
  mockKillSwitchFindUnique.mockResolvedValue(null);
  __resetEscrowKillSwitchStateForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("escrow Wise leg — the creator's delivery currency reaches Wise", () => {
  it("sends the creator's chosen currency to the PROVIDER: recipient scoped to EUR + quote targetCurrency EUR", async () => {
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      wisePayoutInfo({ wiseEmail: "c1@example.com", wisePayoutCurrency: "EUR" }),
    ]);

    const result = await disburseEscrowCycle("cycle-1");
    expect(result.legs[0]).toMatchObject({ rail: "WISE", paidCount: 1, paidCents: 10_000 });

    // Cross-currency order: quote FIRST (the requirements probe is keyed by
    // quoteId), then the email-support probe, then the recipient.
    const quote = calls.find((c) => c.url === `${WISE_BASE}/v3/profiles/${PROFILE_ID}/quotes`);
    expect(quote?.body).toEqual({
      sourceCurrency: "USD",
      targetCurrency: "EUR",
      sourceAmount: 100,
      payOut: "BALANCE",
      preferredPayIn: "BALANCE",
    });

    const recipient = calls.find((c) => c.url === `${WISE_BASE}/v1/accounts`);
    expect(recipient?.body).toEqual({
      currency: "EUR",
      type: "email",
      profile: PROFILE_ID,
      accountHolderName: "Creator One",
      details: { email: "c1@example.com" },
    });

    // The corridor probe only exists on the cross-currency path.
    expect(
      calls.some((c) => c.url === `${WISE_BASE}/v1/quotes/quote-1/account-requirements`),
    ).toBe(true);
  });

  it("normalises a lower-case stored currency before it reaches Wise", async () => {
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      wisePayoutInfo({ wiseEmail: "c1@example.com", wisePayoutCurrency: " gbp " }),
    ]);

    await disburseEscrowCycle("cycle-1");

    const quote = calls.find((c) => c.url === `${WISE_BASE}/v3/profiles/${PROFILE_ID}/quotes`);
    expect((quote?.body as { targetCurrency: string }).targetCurrency).toBe("GBP");
  });

  it("REFUSES a corridor Wise cannot pay by email — and no transfer is created", async () => {
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      wisePayoutInfo({ wiseEmail: "c1@example.com", wisePayoutCurrency: "INR" }),
    ]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        calls.push({
          method: (init.method ?? "GET").toUpperCase(),
          url,
          body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
        });
        if (url.endsWith(`/v3/profiles/${PROFILE_ID}/quotes`)) {
          return jsonResponse({ id: "quote-1", paymentOptions: [] });
        }
        if (url.endsWith("/account-requirements")) return jsonResponse([{ type: "iban" }]);
        throw new Error(`unexpected Wise call: ${url}`);
      }),
    );

    const result = await disburseEscrowCycle("cycle-1");

    expect(result.legs[0]).toMatchObject({ rail: "WISE", paidCount: 0, failedCount: 1 });
    expect(calls.some((c) => c.url.endsWith("/v1/transfers"))).toBe(false);
    expect(calls.some((c) => c.url === `${WISE_BASE}/v1/accounts`)).toBe(false);
  });

  it("keeps the currency OUT of the recipient fingerprint (it changes what is delivered, not where)", async () => {
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      wisePayoutInfo({ wiseEmail: "c1@example.com", wisePayoutCurrency: "EUR" }),
    ]);

    await disburseEscrowCycle("cycle-1");

    // Exact equality: a currency key here would invalidate every fingerprint
    // frozen on an in-flight payment and raise spurious "destination changed"
    // refusals on retry.
    expect(mockRecipientFingerprint).toHaveBeenCalledWith({
      method: "WISE",
      wiseEmail: "c1@example.com",
      paypalEmail: undefined,
    });
  });
});

describe("escrow Wise leg — no chosen currency is byte-identical to the legacy USD send", () => {
  /**
   * The full ordered wire trace of a pre-uncap escrow Wise payout. Pinned as
   * literals and compared with EXACT object equality: a stray key, a changed
   * key set, a reordered flow, or an extra provider round-trip all fail here.
   */
  const LEGACY_USD_TRACE = [
    {
      method: "POST",
      url: `${WISE_BASE}/v1/accounts`,
      body: {
        currency: "USD",
        type: "email",
        profile: PROFILE_ID,
        accountHolderName: "Creator One",
        details: { email: "c1@example.com" },
      },
    },
    {
      method: "POST",
      url: `${WISE_BASE}/v3/profiles/${PROFILE_ID}/quotes`,
      body: {
        sourceCurrency: "USD",
        targetCurrency: "USD",
        sourceAmount: 100,
        payOut: "BALANCE",
        preferredPayIn: "BALANCE",
      },
    },
    {
      method: "POST",
      url: `${WISE_BASE}/v1/transfers`,
      body: {
        targetAccount: 777,
        quoteUuid: "quote-1",
        // Deterministic sha256-derived UUID of the paymentId — asserted as a
        // string so this pin does not restate the hash, while `toEqual` still
        // rejects any ADDITIONAL key in the body.
        customerTransactionId: expect.any(String),
        details: {
          reference: "RippleUGC-pay-w1",
          transferPurpose: "verification.transfers.purpose.other",
        },
      },
    },
    {
      method: "POST",
      url: `${WISE_BASE}/v3/profiles/${PROFILE_ID}/transfers/555/payments`,
      body: { type: "BALANCE" },
    },
  ];

  it("a creator with NO stored currency produces the exact legacy request sequence", async () => {
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      wisePayoutInfo({ wiseEmail: "c1@example.com" }),
    ]);

    const result = await disburseEscrowCycle("cycle-1");
    expect(result.legs[0]).toMatchObject({ rail: "WISE", paidCount: 1 });

    expect(calls).toEqual(LEGACY_USD_TRACE);
  });

  it("an EMPTY / whitespace stored currency is treated as no choice — same legacy sequence", async () => {
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      wisePayoutInfo({ wiseEmail: "c1@example.com", wisePayoutCurrency: "   " }),
    ]);

    await disburseEscrowCycle("cycle-1");

    expect(calls).toEqual(LEGACY_USD_TRACE);
  });

  it("an explicit USD choice also produces the legacy sequence (no extra corridor probe)", async () => {
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      wisePayoutInfo({ wiseEmail: "c1@example.com", wisePayoutCurrency: "USD" }),
    ]);

    await disburseEscrowCycle("cycle-1");

    expect(calls).toEqual(LEGACY_USD_TRACE);
  });

  it("undecryptable / corrupt details never fabricate a currency (leg is simply not Wise-payable)", async () => {
    mockCreatorPayoutInfoFindMany.mockResolvedValue([
      { creatorId: "creator-1", brandId: "brand-1", method: "WISE", details: "not-json" },
    ]);

    const result = await disburseEscrowCycle("cycle-1");

    // No usable wiseEmail ⇒ never partitioned onto the Wise rail at all.
    expect(result).toMatchObject({ skipped: true, skipReason: "NO_CANDIDATES" });
    expect(calls).toEqual([]);
  });
});
