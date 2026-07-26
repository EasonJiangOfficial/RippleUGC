/**
 * POST /api/brand/payments/[id]/payout/paypal — the PayPal EMERGENCY STOP
 * (`SiteSettings.paypalAllSendsEnabled`).
 *
 * This is the manual "Pay Now" route for a legacy Payment row. Until this
 * change it dispatched real brand-credentialed PayPal money with NO runtime
 * stop of any kind — the sibling maturity-payments PayPal route already had
 * one (paypalAllSendsEnabled, added alongside the column) but this route was
 * never wired to it, an oversight left over from that change. The switch is
 * a BRAKE, not a launch gate — three properties, in priority order, mirroring
 * app/api/brand/maturity-payments/[id]/payout/paypal/__tests__/route.kill-switch.test.ts:
 *
 *   1. DEFAULT = ALLOW. The owner uncapped PayPal deliberately; shipping the
 *      brake must not block anything that works today. Asserted from the
 *      schema default, from an absent settings row, and from a row that
 *      predates the column.
 *   2. ENGAGED = refuse, cleanly. A refusal leaves the row completely
 *      untouched — no payout-info read, no claim, no PaymentTransaction, no
 *      provider call — so it pays normally once the stop is lifted.
 *   3. A read failure at the pre-send hook FAILS CLOSED. A kill switch that
 *      cannot be read is never permission to send.
 *
 * `@/lib/site-settings` is deliberately NOT fully module-mocked: the REAL
 * getPayPalAllSendsEnabled policy runs and only the single SiteSettings row
 * read it depends on is stubbed, so these tests exercise the actual rule
 * rather than a restatement of it. (getPayoutLaunchAllowlist IS stubbed —
 * this route's separate, unrelated launch gate — to an empty/allow-all array
 * so these tests isolate the emergency stop from that gate.)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

type Anon<T> = (...a: unknown[]) => Promise<T>;

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: (...args: unknown[]) => mockRequireBrandSession(...args),
}));

const mockGuardImpersonation = vi.hoisted(() =>
  vi.fn<() => Promise<Response | null>>(async () => null),
);
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardImpersonation(),
}));

const mockPrisma = vi.hoisted(() => {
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
      update: vi.fn(async () => ({})),
      updateMany: paymentUpdateMany,
    },
    creatorPayoutInfo: { findUnique: vi.fn() },
    paymentTransaction: { upsert: vi.fn(async () => ({})) },
    user: { findUnique: vi.fn(async () => ({ orgType: "BRAND" })) },
    payoutTransfer: { findUnique: vi.fn(async () => null) },
    // The PayPal emergency stop's store — see the file doc comment.
    siteSettings: { findUnique: vi.fn() },
    $transaction: vi.fn(async (fn: (db: typeof tx) => Promise<unknown>) => fn(tx)),
  };
});
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockDecrypt = vi.hoisted(() => vi.fn());
vi.mock("@/lib/encrypt", () => ({
  decrypt: (...a: unknown[]) => mockDecrypt(...a),
  encrypt: vi.fn((v: string) => v),
}));

const mockCreateNotification = vi.hoisted(() => vi.fn<Anon<void>>(async () => {}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: (...a: unknown[]) => mockCreateNotification(...a),
}));

const mockSendPayPalPayout = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/paypal-payouts", () => ({
  sendPayPalPayout: (...a: unknown[]) => mockSendPayPalPayout(...a),
}));

// This route's OWN, unrelated launch gate (assertPayoutLaunchAllowed) reads
// getPayoutLaunchAllowlist — stub it to allow-all so these tests isolate the
// emergency stop. getPayPalAllSendsEnabled is left as the REAL implementation.
const mockGetPayoutLaunchAllowlist = vi.hoisted(() => vi.fn<Anon<string[]>>(async () => []));
vi.mock("@/lib/site-settings", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/site-settings")>("@/lib/site-settings");
  return {
    ...actual,
    getPayoutLaunchAllowlist: (...a: unknown[]) => mockGetPayoutLaunchAllowlist(...a),
  };
});

import { POST } from "@/app/api/brand/payments/[id]/payout/paypal/route";

function req(): NextRequest {
  return new NextRequest("http://localhost/api/brand/payments/pay-1/payout/paypal", {
    method: "POST",
  });
}
function ctx(id: string) {
  return { params: Promise.resolve({ id }) };
}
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
    payCycleId: null,
    brand: { id: "brand-1", name: "Acme", email: "brand@acme.com" },
    creator: { id: "creator-1", name: "Jane", email: "jane@example.com" },
    campaign: { id: "camp-1", name: "Summer UGC" },
    ...overrides,
  };
}

/** Sets the stored switch state (undefined ⇒ a row predating the column). */
function storedSwitch(paypalAllSendsEnabled: boolean | undefined) {
  mockPrisma.siteSettings.findUnique.mockResolvedValue({
    id: "default",
    paypalAllSendsEnabled,
  });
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
  mockGetPayoutLaunchAllowlist.mockResolvedValue([]);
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
  storedSwitch(true);
});

describe("DEFAULT: the stop is DISENGAGED and sends flow normally", () => {
  it("a settings row at its schema default (true) SENDS", async () => {
    storedSwitch(true);

    const res = await POST(req(), ctx("pay-1"));

    expect(res.status).toBe(200);
    expect(mockSendPayPalPayout).toHaveBeenCalledTimes(1);
  });

  it("an ABSENT settings row still SENDS — shipping the brake cannot halt payouts on its own", async () => {
    mockPrisma.siteSettings.findUnique.mockResolvedValue(null);

    const res = await POST(req(), ctx("pay-1"));

    expect(res.status).toBe(200);
    expect(mockSendPayPalPayout).toHaveBeenCalledTimes(1);
  });

  it("a row PREDATING the column still SENDS — an unread brake is not an engaged brake", async () => {
    storedSwitch(undefined);

    const res = await POST(req(), ctx("pay-1"));

    expect(res.status).toBe(200);
    expect(mockSendPayPalPayout).toHaveBeenCalledTimes(1);
  });
});

describe("ENGAGED: the pre-dispatch gate refuses without touching the row", () => {
  it("403 PAYPAL_SENDS_HALTED before the payout-info read, the claim and the send", async () => {
    storedSwitch(false);

    const res = await POST(req(), ctx("pay-1"));
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.reason).toBe("PAYPAL_SENDS_HALTED");
    // Nothing about this payment changed — it pays on retry once lifted.
    expect(mockPrisma.creatorPayoutInfo.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.payment.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
    expect(mockSendPayPalPayout).not.toHaveBeenCalled();
  });

  it("reads the switch FRESH, so an operator flip lands within one payment", async () => {
    storedSwitch(false);
    await POST(req(), ctx("pay-1"));

    for (const call of mockPrisma.siteSettings.findUnique.mock.calls) {
      expect(call[0]).toEqual({ where: { id: "default" } });
    }
    expect(mockPrisma.siteSettings.findUnique).toHaveBeenCalled();
  });
});

describe("the pre-send hook — the second enforcement point", () => {
  it("arms a beforeSend hook that reflects the CURRENT switch state", async () => {
    storedSwitch(true);
    await POST(req(), ctx("pay-1"));

    const opts = mockSendPayPalPayout.mock.calls[0]![2] as {
      beforeSend: () => Promise<boolean>;
    };
    expect(typeof opts.beforeSend).toBe("function");
    await expect(opts.beforeSend()).resolves.toBe(true);

    // The operator pulls the brake mid-dispatch — the SAME hook now refuses,
    // which is the window the claim round-trip opened.
    storedSwitch(false);
    await expect(opts.beforeSend()).resolves.toBe(false);
  });

  it("FAILS CLOSED when the switch read throws at the hook", async () => {
    storedSwitch(true);
    await POST(req(), ctx("pay-1"));
    const opts = mockSendPayPalPayout.mock.calls[0]![2] as {
      beforeSend: () => Promise<boolean>;
    };

    mockPrisma.siteSettings.findUnique.mockRejectedValue(new Error("pool timeout"));

    // The hook itself rejects; sendPayPalPayout catches that and treats it as
    // `false` (proven in lib/payout/__tests__/paypal-payouts.before-send.test.ts
    // and the real implementation exercised here), so an unreadable brake
    // never becomes permission to send.
    await expect(opts.beforeSend()).rejects.toThrow("pool timeout");
  });

  it("a halted send walks the atomic claim back, notifies nobody of a 'failure', and 503s", async () => {
    storedSwitch(true);
    mockSendPayPalPayout.mockResolvedValue({
      ok: false,
      haltedBeforeSend: true,
      error: "PayPal sending is halted by the emergency stop — no payout was sent",
    });

    const res = await POST(req(), ctx("pay-1"));
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.reason).toBe("PAYPAL_SENDS_HALTED");
    // The atomic claim already flipped the row to SENT before the send call —
    // it must be walked back to its pre-claim status/provider so a retry
    // works once the stop is lifted.
    expect(mockPrisma.payment.update).toHaveBeenCalledWith({
      where: { id: "pay-1" },
      data: { status: "PENDING", provider: null, sentAt: null },
    });
    // Nothing was attempted at the provider: no transaction row, no failure
    // notification.
    expect(mockPrisma.paymentTransaction.upsert).not.toHaveBeenCalled();
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("a genuine PayPal rejection still takes the ordinary FAILED/500 path (untouched by the switch)", async () => {
    storedSwitch(true);
    mockSendPayPalPayout.mockResolvedValue({
      ok: false,
      error: "Receiver is unregistered",
    });

    const res = await POST(req(), ctx("pay-1"));

    expect(res.status).toBe(500);
    expect(mockPrisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pay-1" },
        data: expect.objectContaining({ status: "FAILED", provider: "PAYPAL" }),
      }),
    );
    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: "PAYOUT_FAILED" }),
    );
  });
});
