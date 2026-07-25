/**
 * Integration tests for POST /api/brand/payments/[id]/payout/paypal.
 * Mocks brand-auth, Prisma, encrypt, notification-service, and
 * sendPayPalPayout. Verifies auth, state-machine, provider gating,
 * payout info requirements, happy-path state updates, and failure handling.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mock brand-auth ────────────────────────────────────────────────────────
const mockRequireBrandSession = vi.hoisted(() => vi.fn());

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: (...args: unknown[]) => mockRequireBrandSession(...args),
  requireBrandOwner: (...args: unknown[]) => mockRequireBrandSession(...args),
}));

// Codex G13(b): the Pay-Now route gained an OWNER check + admin-impersonation guard.
const mockGuardImpersonation = vi.hoisted(() =>
  vi.fn<() => Promise<Response | null>>(async () => null),
);
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardImpersonation(),
}));

// ── Mock Prisma ────────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => {
  // The settle claim now runs inside prisma.$transaction under the campaign
  // boundary lock. updateMany is SHARED between the tx client and the top-level
  // client so existing `mockPrisma.payment.updateMany` assertions still observe
  // the claim. txExecuteRaw records the advisory-lock statement.
  const paymentUpdateMany = vi.fn(async (_args?: unknown) => ({ count: 1 }));
  const txExecuteRaw = vi.fn(async (_q?: unknown) => 0);
  const tx = {
    payment: { updateMany: paymentUpdateMany },
    $executeRaw: txExecuteRaw,
  };
  return {
    __tx: tx,
    payment: {
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: paymentUpdateMany,
    },
    creatorPayoutInfo: {
      findUnique: vi.fn(),
    },
    paymentTransaction: {
      upsert: vi.fn(),
    },
    // Consumed by the community gating guard (blockIfCommunityOrg). Default to a
    // normal BRAND org so the guard passes through.
    user: {
      findUnique: vi.fn(async () => ({ orgType: "BRAND" })),
    },
    // Consumed by the Connect double-pay guard (isConnectManagedPayout).
    payoutTransfer: { findUnique: vi.fn() },
    // The PayPal emergency stop's store. `@/lib/site-settings` is deliberately
    // NOT module-mocked (see below): the REAL getPayPalAllSendsEnabled policy
    // runs in every test in this file and only the single row read it depends
    // on is stubbed, so flipping this flips real policy. The engaged/refusal
    // cases live in route.kill-switch.test.ts.
    siteSettings: { findUnique: vi.fn() },
    $transaction: vi.fn(async (fn: (db: typeof tx) => Promise<unknown>) => fn(tx)),
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

// ── Mock encrypt ───────────────────────────────────────────────────────────
const mockDecrypt = vi.hoisted(() => vi.fn());

vi.mock("@/lib/encrypt", () => ({
  decrypt: (...args: unknown[]) => mockDecrypt(...args),
  encrypt: vi.fn(),
}));

// ── Mock notification-service ──────────────────────────────────────────────
const mockCreateNotification = vi.hoisted(() => vi.fn());

vi.mock("@/lib/notification-service", () => ({
  createNotification: (...args: unknown[]) => mockCreateNotification(...args),
}));

// ── Mock sendPayPalPayout ──────────────────────────────────────────────────
const mockSendPayPalPayout = vi.hoisted(() => vi.fn());

vi.mock("@/lib/payout/paypal-payouts", () => ({
  sendPayPalPayout: (...args: unknown[]) => mockSendPayPalPayout(...args),
}));

// ── The payout launch gate is NOT stubbed out ──────────────────────────────
// The REAL policy (lib/payout/launch-gate.ts) runs in every test in this file;
// only the SiteSettings read it depends on is mocked. So the gate tests below
// assert the actual rule rather than a restatement of it, and flipping the
// allowlist flips real policy. The default is production's actual config — an
// EMPTY allowlist, which allows every brand — so the tests that predate the
// gate keep covering what they were written for (auth, state machine, provider
// gating, send/failure handling) instead of collapsing into identical refusals.
const mockGetPayoutLaunchAllowlist = vi.hoisted(() => vi.fn());
vi.mock("@/lib/site-settings", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/site-settings")>("@/lib/site-settings");
  return {
    ...actual,
    getPayoutLaunchAllowlist: (...a: unknown[]) => mockGetPayoutLaunchAllowlist(...a),
  };
});

// ── Imports (after mocks) ──────────────────────────────────────────────────
import { POST } from "@/app/api/brand/payments/[id]/payout/paypal/route";

// ── Fixtures ───────────────────────────────────────────────────────────────
const brandSession = {
  userId: "brand-1",
  brandId: "brand-1",
  teamRole: "OWNER" as const,
  error: null,
};

function basePayment(overrides: Record<string, unknown> = {}) {
  return {
    id: "pay-1",
    brandId: "brand-1",
    creatorId: "creator-1",
    amount: 50,
    currency: "USD",
    status: "PENDING",
    provider: null,
    providerPayoutId: null,
    approvedAt: null,
    sentAt: null,
    failureReason: null,
    brand: { id: "brand-1", name: "Acme", email: "brand@acme.com" },
    creator: { id: "creator-1", name: "Jane", email: "jane@example.com" },
    campaign: { id: "camp-1", name: "Summer UGC" },
    ...overrides,
  };
}

function ctx(id: string) {
  return { params: Promise.resolve({ id }) };
}

function req(): NextRequest {
  return new NextRequest("http://localhost/api/brand/payments/pay-1/payout/paypal", {
    method: "POST",
  });
}

// ───────────────────────────────────────────────────────────────────────────

describe("POST /api/brand/payments/[id]/payout/paypal", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mockGuardImpersonation.mockResolvedValue(null); // not impersonating by default
    // See the launch-gate mock above: these tests exercise the paths BEYOND the
    // gate, so they run with PayPal allowed.
    mockGetPayoutLaunchAllowlist.mockResolvedValue([]);
    // Production's normal state: the PayPal emergency stop is DISENGAGED
    // (schema default true), so every pre-existing case below behaves exactly
    // as it did before the switch. Engaged/refusal cases live in
    // route.kill-switch.test.ts.
    mockPrisma.siteSettings.findUnique.mockResolvedValue({
      id: "default",
      paypalAllSendsEnabled: true,
    });
    mockRequireBrandSession.mockResolvedValue(brandSession);
    mockPrisma.payment.findUnique.mockResolvedValue(basePayment());
    mockPrisma.payment.update.mockResolvedValue({});
    // Default: creator is NOT Connect-managed (legacy PayPal/Wise path).
    mockPrisma.payoutTransfer.findUnique.mockResolvedValue(null);
    mockPrisma.paymentTransaction.upsert.mockResolvedValue({});
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
      creatorId: "creator-1",
      brandId: "brand-1",
      method: "PAYPAL",
      details: "enc-details",
    });

    mockDecrypt.mockImplementation((v: string) => {
      if (v === "enc-details") {
        return JSON.stringify({ paypalEmail: "creator-paypal@example.com" });
      }
      return v;
    });

    mockCreateNotification.mockResolvedValue(undefined);
    mockSendPayPalPayout.mockResolvedValue({
      ok: true,
      payoutBatchId: "BATCH-1",
      requestPayload: { safe: true },
      responsePayload: { batch_header: { payout_batch_id: "BATCH-1" } },
    });
  });

  it("returns 401 when unauthenticated", async () => {
    mockRequireBrandSession.mockResolvedValueOnce({
      userId: null,
      brandId: null,
      teamRole: null,
      error: new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
      }),
    });

    const res = await POST(req(), ctx("pay-1"));
    expect(res.status).toBe(401);
    expect(mockPrisma.payment.findUnique).not.toHaveBeenCalled();
  });

  it("S3: a stored non-USD currency is rejected 422 BEFORE the claim or PayPal call", async () => {
    mockPrisma.payment.findUnique.mockResolvedValue(
      basePayment({ currency: "JPY" }),
    );

    const res = await POST(req(), ctx("pay-1"));
    expect(res.status).toBe(422);
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
  });

  it("G13(b): a MANAGER (non-OWNER) is 403'd BEFORE any payment lookup or PayPal call", async () => {
    mockRequireBrandSession.mockResolvedValueOnce({
      userId: "brand-1",
      brandId: "brand-1",
      teamRole: "MANAGER",
      error: null,
    });

    const res = await POST(req(), ctx("pay-1"));
    expect(res.status).toBe(403);
    expect(mockPrisma.payment.findUnique).not.toHaveBeenCalled();
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
    expect(mockGuardImpersonation).not.toHaveBeenCalled();
  });

  it("G13(b): an admin acting-AS a brand (impersonation guard 403) cannot Pay-Now", async () => {
    mockGuardImpersonation.mockResolvedValue(
      new Response(JSON.stringify({ error: "impersonation" }), { status: 403 }),
    );

    const res = await POST(req(), ctx("pay-1"));
    expect(res.status).toBe(403);
    expect(mockPrisma.payment.findUnique).not.toHaveBeenCalled();
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
  });

  it("returns 403 for non-brand users", async () => {
    mockRequireBrandSession.mockResolvedValueOnce({
      userId: null,
      brandId: null,
      teamRole: null,
      error: new Response(JSON.stringify({ error: "Forbidden" }), {
        status: 403,
      }),
    });

    const res = await POST(req(), ctx("pay-1"));
    expect(res.status).toBe(403);
    expect(mockPrisma.payment.findUnique).not.toHaveBeenCalled();
  });

  it("returns 404 when payment not found", async () => {
    mockPrisma.payment.findUnique.mockResolvedValueOnce(null);

    const res = await POST(req(), ctx("missing"));
    expect(res.status).toBe(404);
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
  });

  it("returns 404 when payment belongs to a different brand (don't leak existence)", async () => {
    mockPrisma.payment.findUnique.mockResolvedValueOnce(
      basePayment({ brandId: "other-brand" }),
    );

    const res = await POST(req(), ctx("pay-1"));
    expect(res.status).toBe(404);
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
  });

  it("returns 400 when payment status is CONFIRMED", async () => {
    mockPrisma.payment.findUnique.mockResolvedValueOnce(
      basePayment({ status: "CONFIRMED" }),
    );

    const res = await POST(req(), ctx("pay-1"));
    expect(res.status).toBe(400);
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
  });

  it("returns 400 when payment status is SENT", async () => {
    mockPrisma.payment.findUnique.mockResolvedValueOnce(
      basePayment({ status: "SENT" }),
    );

    const res = await POST(req(), ctx("pay-1"));
    expect(res.status).toBe(400);
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
  });

  it("returns 409 and refuses payout when the pay cycle is Connect-managed (double-pay guard)", async () => {
    mockPrisma.payment.findUnique.mockResolvedValueOnce(
      basePayment({ payCycleId: "pc-1" }),
    );
    // A non-INELIGIBLE PayoutTransfer marks them as paid via Stripe Connect.
    mockPrisma.payoutTransfer.findUnique.mockResolvedValueOnce({
      transferStatus: "PENDING",
    });

    const res = await POST(req(), ctx("pay-1"));

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/Stripe Connect/i);
    // Neither the provider call nor the atomic SENT claim must run.
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
  });

  it("returns 400 when creator has no CreatorPayoutInfo", async () => {
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValueOnce(null);

    const res = await POST(req(), ctx("pay-1"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/PayPal info/i);
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
  });

  it("returns 400 when creator's payout method is WISE (not PAYPAL)", async () => {
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValueOnce({
      creatorId: "creator-1",
      brandId: "brand-1",
      method: "WISE",
      details: "enc-details",
    });

    const res = await POST(req(), ctx("pay-1"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/PayPal info/i);
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
  });

  it("settle claim takes the campaign boundary lock (panel C3) keyed on the cycle's campaignId", async () => {
    // The payment's OWNING cycle is on campaign camp-9 — the lock key.
    mockPrisma.payment.findUnique.mockResolvedValue(
      basePayment({ payCycleId: "pc-1", payCycle: { campaignId: "camp-9" } }),
    );

    const res = await POST(req(), ctx("pay-1"));
    expect(res.status).toBe(200);

    // The advisory lock was taken on the tx client with the campaign key, inside
    // the same $transaction as the claim's updateMany.
    expect(mockPrisma.__tx.$executeRaw).toHaveBeenCalledTimes(1);
    const lockArg = mockPrisma.__tx.$executeRaw.mock.calls[0]?.[0] as unknown as {
      values: unknown[];
    };
    expect(lockArg.values).toContain("pay-cycle-boundary:camp-9");
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledTimes(1);
  });

  it("happy path: updates Payment to SENT, sets providerPayoutId, upserts PaymentTransaction, notifies creator", async () => {
    const res = await POST(req(), ctx("pay-1"));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      ok: true,
      payoutBatchId: "BATCH-1",
    });

    expect(mockSendPayPalPayout).toHaveBeenCalledTimes(1);
    expect(mockSendPayPalPayout.mock.calls[0]![0]).toBe("brand-1");
    expect(mockSendPayPalPayout.mock.calls[0]![1]).toMatchObject({
      paymentId: "pay-1",
      recipientEmail: "creator-paypal@example.com",
      amount: 50,
      currency: "USD",
    });

    // Payment.updateMany (atomic claim) called first with SENT, provider=PAYPAL
    expect(mockPrisma.payment.updateMany).toHaveBeenCalledTimes(1);
    const claimArgs = mockPrisma.payment.updateMany.mock.calls[0]?.[0] as
      | { where: { id: string; status: { in: string[] } }; data: Record<string, unknown> }
      | undefined;
    expect(claimArgs?.where.id).toBe("pay-1");
    expect(claimArgs?.where.status.in).toEqual(["PENDING", "APPROVED"]);
    expect(claimArgs?.data).toMatchObject({
      status: "SENT",
      provider: "PAYPAL",
    });

    // Payment.update then attaches providerPayoutId (status already claimed)
    expect(mockPrisma.payment.update).toHaveBeenCalledTimes(1);
    const updateArgs = mockPrisma.payment.update.mock.calls[0]![0];
    expect(updateArgs.where).toEqual({ id: "pay-1" });
    expect(updateArgs.data).toMatchObject({
      providerPayoutId: "BATCH-1",
      failureReason: null,
    });

    // PaymentTransaction upserted
    expect(mockPrisma.paymentTransaction.upsert).toHaveBeenCalledTimes(1);
    const upsertArgs = mockPrisma.paymentTransaction.upsert.mock.calls[0]![0];
    expect(upsertArgs.where).toEqual({ paymentId: "pay-1" });
    expect(upsertArgs.update).toMatchObject({
      provider: "PAYPAL",
      providerPayoutId: "BATCH-1",
      providerStatus: "PENDING",
    });

    // Creator notification
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);
    expect(mockCreateNotification.mock.calls[0]![0]).toMatchObject({
      userId: "creator-1",
      type: "PAYOUT_SENT",
    });
  });

  it("failure path: sendPayPalPayout returns ok:false → Payment FAILED, brand notified, 500 status", async () => {
    mockSendPayPalPayout.mockResolvedValueOnce({
      ok: false,
      error: "Receiver is unregistered",
      requestPayload: { items: [{ receiver: "***redacted***" }] },
      responsePayload: { name: "VALIDATION_ERROR" },
    });

    const res = await POST(req(), ctx("pay-1"));

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toMatch(/unregistered/i);

    // Payment marked FAILED with failureReason + provider=PAYPAL
    expect(mockPrisma.payment.update).toHaveBeenCalledTimes(1);
    const updateArgs = mockPrisma.payment.update.mock.calls[0]![0];
    expect(updateArgs.data).toMatchObject({
      status: "FAILED",
      provider: "PAYPAL",
    });
    expect(updateArgs.data.failureReason).toMatch(/unregistered/i);

    // Brand notification (not creator) on failure
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);
    expect(mockCreateNotification.mock.calls[0]![0]).toMatchObject({
      userId: "brand-1",
      type: "PAYOUT_FAILED",
    });

    // PaymentTransaction still upserted with FAILED status
    expect(mockPrisma.paymentTransaction.upsert).toHaveBeenCalledTimes(1);
    const upsertArgs = mockPrisma.paymentTransaction.upsert.mock.calls[0]![0];
    expect(upsertArgs.update).toMatchObject({
      provider: "PAYPAL",
      providerStatus: "FAILED",
    });
  });
});

/**
 * Task #75 (self-payment 422) + #830 (detached 409) money-movement backstops.
 * The two guards run in order: #830's detached-row guard FIRST, then the
 * self-payment guard — so neither an org-root self-payment nor a detached audit
 * row can ever trigger a real PayPal transfer.
 */
describe("POST /api/brand/payments/[id]/payout/paypal — self-payment + detached guards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGuardImpersonation.mockResolvedValue(null); // not impersonating by default
    // See the launch-gate mock above: these tests exercise the paths BEYOND the
    // gate, so they run with PayPal allowed.
    mockGetPayoutLaunchAllowlist.mockResolvedValue([]);
    // Production's normal state: the PayPal emergency stop is DISENGAGED
    // (schema default true), so every pre-existing case below behaves exactly
    // as it did before the switch. Engaged/refusal cases live in
    // route.kill-switch.test.ts.
    mockPrisma.siteSettings.findUnique.mockResolvedValue({
      id: "default",
      paypalAllSendsEnabled: true,
    });
    mockRequireBrandSession.mockResolvedValue(brandSession);
    mockPrisma.payment.update.mockResolvedValue({});
    mockPrisma.payoutTransfer.findUnique.mockResolvedValue(null);
    mockPrisma.paymentTransaction.upsert.mockResolvedValue({});
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
      creatorId: "creator-1",
      brandId: "brand-1",
      method: "PAYPAL",
      details: "enc-details",
    });
    mockDecrypt.mockImplementation((v: string) =>
      v === "enc-details"
        ? JSON.stringify({ paypalEmail: "creator-paypal@example.com" })
        : v,
    );
    mockSendPayPalPayout.mockResolvedValue({
      ok: true,
      payoutBatchId: "BATCH-1",
      requestPayload: {},
      responsePayload: {},
    });
  });

  it("returns 422 and moves NO money on an org-root self-payment (creatorId === brandId)", async () => {
    mockPrisma.payment.findUnique.mockResolvedValueOnce(
      basePayment({ creatorId: "brand-1" }), // === brandId → org-root self-payment
    );

    const res = await POST(req(), ctx("pay-1"));

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toMatch(/not payable/i);
    // No provider call and no atomic SENT claim.
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
  });

  // Ordering/presence smoke target: a detached row (creator deleted → creatorId
  // + creator relation null) must return #830's 409 and NEVER attempt a payout.
  // Removing the #830 detached guard makes this attempt a real PayPal transfer
  // (200) → RED.
  it("returns 409 (#830 detached guard) and moves NO money for a detached row (creator deleted)", async () => {
    mockPrisma.payment.findUnique.mockResolvedValueOnce(
      basePayment({ creatorId: null, creator: null }),
    );

    const res = await POST(req(), ctx("pay-1"));

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/no longer exists/i);
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
  });

  it("a normal creator payment (creatorId ≠ brandId) still proceeds to a real payout (200)", async () => {
    mockPrisma.payment.findUnique.mockResolvedValueOnce(basePayment()); // creator-1 ≠ brand-1

    const res = await POST(req(), ctx("pay-1"));

    expect(res.status).toBe(200);
    expect(mockSendPayPalPayout).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/brand/payments/[id]/payout/paypal — payout launch gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGuardImpersonation.mockResolvedValue(null);
    mockPrisma.siteSettings.findUnique.mockResolvedValue({
      id: "default",
      paypalAllSendsEnabled: true,
    });
    mockRequireBrandSession.mockResolvedValue(brandSession);
    mockPrisma.payment.findUnique.mockResolvedValue(basePayment());
    mockPrisma.payment.update.mockResolvedValue({});
    mockPrisma.payoutTransfer.findUnique.mockResolvedValue(null);
    mockPrisma.paymentTransaction.upsert.mockResolvedValue({});
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({
      creatorId: "creator-1",
      brandId: "brand-1",
      method: "PAYPAL",
      details: "enc-details",
    });
    mockDecrypt.mockImplementation((v: string) =>
      v === "enc-details"
        ? JSON.stringify({ paypalEmail: "creator-paypal@example.com" })
        : v,
    );
    mockSendPayPalPayout.mockResolvedValue({
      ok: true,
      payoutBatchId: "BATCH-1",
      requestPayload: {},
      responsePayload: {},
    });
    // THE REAL POLICY — not a restatement. A NON-EMPTY allowlist that excludes
    // this brand is the control that genuinely still refuses PayPal now that the
    // blanket rail ban is gone.
    mockGetPayoutLaunchAllowlist.mockResolvedValue(["some-other-brand"]);
  });

  it("SENDS when the gate allows — the default empty allowlist no longer refuses PayPal", async () => {
    mockGetPayoutLaunchAllowlist.mockResolvedValue([]);

    const res = await POST(req(), ctx("pay-1"));

    expect(res.status).toBe(200);
    expect(mockSendPayPalPayout).toHaveBeenCalledTimes(1);
  });

  it("returns the gate's refusal instead of sending when the allowlist excludes the brand", async () => {
    const res = await POST(req(), ctx("pay-1"));

    expect(res.status).toBe(409);
    const body = await res.json();
    // The gate's OWN machine-readable reason code, not a bespoke string — this
    // is what distinguishes a launch-gate 409 from this route's two other 409s.
    expect(body.reason).toBe("NOT_ALLOWLISTED");

    // No PayPal API call — every other precondition for a real payout is met.
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
  });

  it("refuses BEFORE any read, decrypt or claim — a blocked call does zero DB/provider work", async () => {
    await POST(req(), ctx("pay-1"));

    expect(mockPrisma.payment.findUnique).not.toHaveBeenCalled();
    expect(mockDecrypt).not.toHaveBeenCalled();
    // The claim is what flips PENDING -> SENT; it must never run.
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
  });

  it("consults the gate FRESH — an allowlist narrowed mid-incident takes effect on the next call", async () => {
    await POST(req(), ctx("pay-1"));
    expect(mockGetPayoutLaunchAllowlist).toHaveBeenCalledWith({ fresh: true });
  });
});
