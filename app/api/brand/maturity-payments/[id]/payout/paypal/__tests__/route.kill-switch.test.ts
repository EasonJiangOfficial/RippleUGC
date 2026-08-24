/**
 * POST /api/brand/maturity-payments/[id]/payout/paypal — the PayPal EMERGENCY
 * STOP (`SiteSettings.paypalAllSendsEnabled`).
 *
 * This route dispatches real brand-credentialed PayPal money and, before this,
 * had NO runtime stop of any kind: halting it required a deploy. The switch is
 * a BRAKE, not a launch gate — three properties, in priority order:
 *
 *   1. DEFAULT = ALLOW. The owner uncapped PayPal deliberately; shipping the
 *      brake must not block anything that works today. This is asserted from
 *      the schema default, from an absent settings row, and from a row that
 *      predates the column.
 *   2. ENGAGED = refuse, cleanly. A refusal leaves the row completely
 *      untouched — no claim, no fingerprint freeze, no PaymentTransaction, no
 *      provider call — so it pays normally once the stop is lifted, with zero
 *      operator cleanup.
 *   3. A read failure at the pre-send hook FAILS CLOSED. A kill switch that
 *      cannot be read is never permission to send.
 *
 * `@/lib/site-settings` is deliberately NOT module-mocked: the REAL policy runs
 * and only the single SiteSettings row read is stubbed, so these tests exercise
 * the actual rule rather than a restatement of it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type Anon<T> = (...a: unknown[]) => Promise<T>;
type FingerprintCheck = { ok: true } | { ok: false; reason: string };

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
const mockGuardImpersonation = vi.hoisted(() =>
  vi.fn<() => Promise<Response | null>>(async () => null),
);
const mockBlockCommunity = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<Response | null>>(async () => null),
);
const mockSiteSettingsFindUnique = vi.hoisted(() => vi.fn());
const mockPrisma = vi.hoisted(() => ({
  payCycleMaturityPayment: { findFirst: vi.fn(), update: vi.fn(async () => ({})) },
  creatorPayoutInfo: { findUnique: vi.fn() },
  siteSettings: { findUnique: (...a: unknown[]) => mockSiteSettingsFindUnique(...a) },
}));

const mockDecrypt = vi.hoisted(() => vi.fn());
const mockCreateNotification = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockSendPayPalPayout = vi.hoisted(() => vi.fn());
const mockIsEscrowBacked = vi.hoisted(() => vi.fn<Anon<boolean>>(async () => false));
const mockClaimMaturityPayment = vi.hoisted(() => vi.fn<Anon<boolean>>(async () => true));
const mockRevertMaturityClaim = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
const mockFreezeOrVerifyFingerprint = vi.hoisted(() =>
  vi.fn<Anon<FingerprintCheck>>(async () => ({ ok: true })),
);
const mockUpsertTransaction = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));

// ── Escrow-lane collaborators ──────────────────────────────────────────────
// The escrow lane consults the SAME `paypalAllSendsEnabled` brake this suite
// exercises, so it has to be reachable here. Its treasury pre-check is left
// unsatisfiable (no platform credentials) — this file is about the BRAKE, not
// about escrow dispatch, which route.escrow.test.ts owns.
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
  freezeOrVerifyMaturityRecipientFingerprint: (...a: unknown[]) =>
    mockFreezeOrVerifyFingerprint(...a),
  reopenMaturityEscrowOnFailure: (...a: unknown[]) => mockReopenOnFailure(...a),
  consumeMaturityEscrowForRetryDispatch: (...a: unknown[]) => mockConsumeOnRetry(...a),
  upsertMaturityPaymentTransaction: (...a: unknown[]) => mockUpsertTransaction(...a),
}));

import { POST } from "@/app/api/brand/maturity-payments/[id]/payout/paypal/route";
import { invalidateSettingsCache } from "@/lib/site-settings";
import { NextRequest } from "next/server";

function makeRequest(): NextRequest {
  return new NextRequest("http://localhost/api/brand/maturity-payments/mp-1/payout/paypal", {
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
    brand: { id: "brand-1", name: "Acme", email: "brand@example.com" },
    creator: { id: "creator-1", name: "Jane Creator", email: "jane@example.com" },
  };
}

/** Sets the stored switch state (undefined ⇒ a row predating the column). */
function storedSwitch(paypalAllSendsEnabled: boolean | undefined) {
  mockSiteSettingsFindUnique.mockResolvedValue({ id: "default", paypalAllSendsEnabled });
}

beforeEach(() => {
  vi.clearAllMocks();
  invalidateSettingsCache();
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
  mockIsEscrowBacked.mockResolvedValue(false);
  mockClaimMaturityPayment.mockResolvedValue(true);
  mockFreezeOrVerifyFingerprint.mockResolvedValue({ ok: true });
  mockSendPayPalPayout.mockResolvedValue({ ok: true, payoutBatchId: "batch-1" });
  storedSwitch(true);
});

describe("DEFAULT: the stop is DISENGAGED and sends flow normally", () => {
  it("a settings row at its schema default (true) SENDS", async () => {
    storedSwitch(true);

    const res = await POST(makeRequest(), params);

    expect(res.status).toBe(200);
    expect(mockSendPayPalPayout).toHaveBeenCalledTimes(1);
  });

  it("an ABSENT settings row still SENDS — shipping the brake cannot halt payouts on its own", async () => {
    mockSiteSettingsFindUnique.mockResolvedValue(null);

    const res = await POST(makeRequest(), params);

    expect(res.status).toBe(200);
    expect(mockSendPayPalPayout).toHaveBeenCalledTimes(1);
  });

  it("a row PREDATING the column still SENDS — an unread brake is not an engaged brake", async () => {
    storedSwitch(undefined);

    const res = await POST(makeRequest(), params);

    expect(res.status).toBe(200);
    expect(mockSendPayPalPayout).toHaveBeenCalledTimes(1);
  });

  it("this route is NOT re-gated by the payout LAUNCH GATE (the owner uncapped PayPal)", async () => {
    // A kill switch and a launch gate are not interchangeable: the sibling
    // per-Payment route calls `assertPayoutLaunchAllowed`, and adding it here
    // would re-block the very path the owner asked to unblock — an empty-but-
    // then-populated allowlist would start refusing brands that pay fine today.
    // Asserted structurally, at the IMPORT, because there is no behavioural
    // trace of a gate that was never consulted: a future edit that wires it in
    // fails here instead of shipping silently.
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../route.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/from\s+"@\/lib\/payout\/launch-gate"/);
    expect(source).not.toMatch(/assertPayoutLaunchAllowed\s*\(/);
  });
});

describe("ENGAGED: the pre-dispatch gate refuses without touching the row", () => {
  it("403 PAYPAL_SENDS_HALTED before the payout-info read, the claim and the send", async () => {
    storedSwitch(false);

    const res = await POST(makeRequest(), params);
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.reason).toBe("PAYPAL_SENDS_HALTED");
    // Nothing about this payment changed — it pays on retry once lifted.
    expect(mockPrisma.creatorPayoutInfo.findUnique).not.toHaveBeenCalled();
    expect(mockClaimMaturityPayment).not.toHaveBeenCalled();
    expect(mockFreezeOrVerifyFingerprint).not.toHaveBeenCalled();
    expect(mockUpsertTransaction).not.toHaveBeenCalled();
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
    expect(mockPrisma.payCycleMaturityPayment.update).not.toHaveBeenCalled();
  });

  it("reads the switch FRESH, so an operator flip lands within one payment", async () => {
    storedSwitch(false);
    await POST(makeRequest(), params);

    // A 30 s cached read would let sends continue for up to half a minute after
    // the flip; every call the route makes must bypass it.
    for (const call of mockSiteSettingsFindUnique.mock.calls) {
      expect(call[0]).toEqual({ where: { id: "default" } });
    }
    expect(mockSiteSettingsFindUnique).toHaveBeenCalled();
  });

  it("the ESCROW lane honours this brake too — Ripple's own balance is still PayPal money", async () => {
    // The escrow lane pays from PLATFORM credentials, so it does not pass
    // through the brand-lane check above; it asks the same switch itself. An
    // operator pulling the PayPal rail expects BOTH lanes to stop, so this
    // asserts the escrow branch reaches the identical refusal rather than
    // sliding past a brake that only ever guarded brand money.
    mockIsEscrowBacked.mockResolvedValue(true);
    storedSwitch(false);

    const res = await POST(makeRequest(), params);
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.reason).toBe("PAYPAL_SENDS_HALTED");
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
    expect(mockSendWithCredentials).not.toHaveBeenCalled();
    expect(mockClaimMaturityPayment).not.toHaveBeenCalled();
  });
});

describe("the pre-send hook — the second enforcement point", () => {
  it("arms a beforeSend hook that reflects the CURRENT switch state", async () => {
    storedSwitch(true);
    await POST(makeRequest(), params);

    const opts = mockSendPayPalPayout.mock.calls[0][2] as {
      beforeSend: () => Promise<boolean>;
    };
    expect(typeof opts.beforeSend).toBe("function");
    await expect(opts.beforeSend()).resolves.toBe(true);

    // The operator pulls the brake mid-dispatch — the SAME hook now refuses,
    // which is the window the claim + fingerprint round-trips opened.
    storedSwitch(false);
    await expect(opts.beforeSend()).resolves.toBe(false);
  });

  it("FAILS CLOSED when the switch read throws at the hook", async () => {
    storedSwitch(true);
    await POST(makeRequest(), params);
    const opts = mockSendPayPalPayout.mock.calls[0][2] as {
      beforeSend: () => Promise<boolean>;
    };

    mockSiteSettingsFindUnique.mockRejectedValue(new Error("pool timeout"));

    // The hook itself rejects; `sendPayPalPayout` catches that and treats it as
    // `false` (proven in lib/payout/__tests__/paypal-payouts.before-send.test.ts),
    // so an unreadable brake never becomes permission to send.
    await expect(opts.beforeSend()).rejects.toThrow("pool timeout");
  });

  it("a halted send walks the claim back, notifies nobody of a 'failure', and 503s", async () => {
    storedSwitch(true);
    mockSendPayPalPayout.mockResolvedValue({
      ok: false,
      haltedBeforeSend: true,
      error: "PayPal sending is halted by the emergency stop — no payout was sent",
    });

    const res = await POST(makeRequest(), params);
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.reason).toBe("PAYPAL_SENDS_HALTED");
    // Nothing was attempted at the provider: no transaction row, no failure
    // notification, and the claim is released so a retry works once lifted.
    expect(mockRevertMaturityClaim).toHaveBeenCalledWith(
      expect.objectContaining({ maturityPaymentId: "mp-1" }),
    );
    expect(mockUpsertTransaction).not.toHaveBeenCalled();
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("a genuine PayPal rejection still takes the ordinary 502 failure path", async () => {
    storedSwitch(true);
    mockSendPayPalPayout.mockResolvedValue({ ok: false, error: "RECEIVER_UNREGISTERED" });

    const res = await POST(makeRequest(), params);

    expect(res.status).toBe(502);
    expect(mockUpsertTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ providerStatus: "FAILED" }),
    );
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: "PAYOUT_FAILED" }),
    );
  });
});
