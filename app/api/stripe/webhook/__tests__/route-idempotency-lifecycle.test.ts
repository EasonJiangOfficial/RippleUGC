/**
 * Idempotency + subscription-lifecycle edge cases for POST /api/stripe/webhook
 * that the existing route.test.ts / route-hardening.test.ts do NOT cover:
 *
 *   - Idempotent replay: a ledger row already marked `succeeded` short-circuits
 *     with 200 + alreadyProcessed and re-runs NO side effects.
 *   - subscription.updated lifecycle routing:
 *       past_due  → no plan change (dunning still running)
 *       unpaid    → guarded downgrade (dunning exhausted)
 *       canceled  → guarded downgrade
 *       active    → (re)activate
 *   - invoice.paid with NO subscription reference → STRIPE_INVOICE_PAID_NO_SUBSCRIPTION
 *     alert + no activation.
 *   - activatePro multi-user-per-customer guard → alert + refuse to activate.
 *   - activatePro unmapped price id → alert + no write.
 *   - Ledger upsert failure → handler still runs (best-effort dedup).
 *   - invoice.payment_failed → enqueues the dunning email keyed by invoice id.
 *
 * Every I/O boundary (Stripe, prisma, portfolio, alerts, notifications) is
 * mocked — no live DB, no Stripe, no Redis. event-policy.ts is pure and left
 * real so the ack/retry split is exercised end-to-end.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mock stripe ──────────────────────────────────────────────────────────────
const mockConstructEvent = vi.fn();
const mockSubRetrieve = vi.fn();
const mockPlanForPriceId = vi.fn();
vi.mock("@/lib/stripe", () => ({
  isWarmupPriceId: () => false,
  planForPriceId: (...a: unknown[]) => mockPlanForPriceId(...a),
  stripe: {
    webhooks: { constructEvent: (...a: unknown[]) => mockConstructEvent(...a) },
    subscriptions: { retrieve: (...a: unknown[]) => mockSubRetrieve(...a) },
    refunds: { create: vi.fn() },
  },
}));

// ── Mock prisma ──────────────────────────────────────────────────────────────
const mockUserFindFirst = vi.fn();
const mockUserFindMany = vi.fn();
const mockUserUpdate = vi.fn();
const mockUserUpdateMany = vi.fn();
const mockStripeEventUpsert = vi.fn();
const mockStripeEventUpdate = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findFirst: (...a: unknown[]) => mockUserFindFirst(...a),
      findMany: (...a: unknown[]) => mockUserFindMany(...a),
      update: (...a: unknown[]) => mockUserUpdate(...a),
      updateMany: (...a: unknown[]) => mockUserUpdateMany(...a),
    },
    portfolio: { findUnique: vi.fn() },
    portfolioJob: { create: vi.fn(), update: vi.fn() },
    stripeEvent: {
      upsert: (...a: unknown[]) => mockStripeEventUpsert(...a),
      update: (...a: unknown[]) => mockStripeEventUpdate(...a),
    },
  },
}));

// ── Mock downstream side-effects ─────────────────────────────────────────────
const mockMarkPaid = vi.fn();
vi.mock("@/lib/portfolio/lifecycle", () => ({
  markPaid: (...a: unknown[]) => mockMarkPaid(...a),
  markPortfolioPaidFree: vi.fn(),
}));
vi.mock("@/lib/portfolio/entitlement", () => ({
  isPortfolioFreeForEmail: vi.fn().mockResolvedValue(false),
}));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));

const mockRecordAlert = vi.fn();
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
  }),
);

const mockSendPaymentFailedEmail = vi.fn();
vi.mock("@/lib/notifications", () => ({
  sendPaymentFailedEmail: (...a: unknown[]) => mockSendPaymentFailedEmail(...a),
}));

import { POST } from "../route";
import { ALERT_CODES } from "@/lib/alerts/registry";

function makeReq(): NextRequest {
  const headers = new Headers();
  headers.set("stripe-signature", "sig");
  return new NextRequest("https://example.com/api/stripe/webhook", {
    method: "POST",
    headers,
    body: "{}",
  });
}

function sub(overrides: Record<string, unknown> = {}) {
  return {
    id: "sub_1",
    customer: "cus_1",
    status: "active",
    cancel_at: null,
    items: { data: [{ price: { id: "price_pro" } }] },
    ...overrides,
  };
}

describe("POST /api/stripe/webhook — idempotency + lifecycle edges", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
    mockStripeEventUpsert.mockResolvedValue({ id: "ledger_1", succeeded: false });
    mockStripeEventUpdate.mockResolvedValue({});
    mockPlanForPriceId.mockReturnValue("PRO");
    mockUserFindMany.mockResolvedValue([{ id: "user_1" }]);
    mockUserUpdate.mockResolvedValue({});
    mockUserUpdateMany.mockResolvedValue({ count: 1 });
  });

  // ── Idempotent replay fast-path ────────────────────────────────────────────

  it("short-circuits a redelivered event already marked succeeded (no side effects)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_replay",
      type: "customer.subscription.deleted",
      data: { object: sub({ status: "canceled" }) },
    });
    // The ledger says this exact event already succeeded in a prior delivery.
    mockStripeEventUpsert.mockResolvedValue({ id: "ledger_1", succeeded: true });

    const res = await POST(makeReq());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.alreadyProcessed).toBe(true);
    // NONE of the side-effect writes may run on a replay.
    expect(mockUserFindMany).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
    // The ledger is NOT re-marked succeeded (no second processedAt write).
    expect(mockStripeEventUpdate).not.toHaveBeenCalled();
  });

  it("still increments the attempt counter on a replay (upsert update branch)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_replay2",
      type: "charge.refunded",
      data: { object: {} },
    });
    mockStripeEventUpsert.mockResolvedValue({ id: "ledger_1", succeeded: true });

    await POST(makeReq());

    expect(mockStripeEventUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { stripeEventId: "evt_replay2" },
        update: { attemptCount: { increment: 1 } },
      }),
    );
  });

  // ── subscription.updated lifecycle routing ─────────────────────────────────

  it("does NOT change the plan on subscription.updated → past_due (dunning)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_pastdue",
      type: "customer.subscription.updated",
      data: { object: sub({ status: "past_due" }) },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    // No activate, no downgrade while Stripe is still retrying the card.
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
  });

  it("downgrades on subscription.updated → unpaid (dunning exhausted)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_unpaid",
      type: "customer.subscription.updated",
      data: { object: sub({ id: "sub_A", status: "unpaid" }) },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockUserUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "user_1",
          stripeSubscriptionId: "sub_A",
          plan: { in: ["LITE", "PRO", "MAX"] },
        },
        data: expect.objectContaining({ plan: "FREE", trialEndsAt: null }),
      }),
    );
    // It downgrades, never activates.
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("re-activates on subscription.updated → active and stores planExpiresAt from cancel_at", async () => {
    const cancelAt = 1_900_000_000; // unix seconds
    mockConstructEvent.mockReturnValue({
      id: "evt_active_cancelat",
      type: "customer.subscription.updated",
      data: { object: sub({ id: "sub_live", status: "active", cancel_at: cancelAt }) },
    });
    // S3: the updated-active lane re-retrieves the LIVE sub and activates on the
    // fresh object — planExpiresAt comes from the LIVE sub's cancel_at.
    mockSubRetrieve.mockResolvedValue(
      sub({ id: "sub_live", status: "active", cancel_at: cancelAt }),
    );

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          plan: "PRO",
          stripeSubscriptionId: "sub_live",
          planExpiresAt: new Date(cancelAt * 1000),
          trialDecisionMade: true,
        }),
      }),
    );
  });

  // ── invoice.paid with no subscription reference ────────────────────────────

  it("alerts and does not activate when invoice.paid carries no subscription reference", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_inv_nosub",
      type: "invoice.paid",
      data: {
        object: { customer: "cus_1", id: "in_99", parent: { subscription_details: {} } },
      },
    });

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockSubRetrieve).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ALERT_CODES.STRIPE_INVOICE_PAID_NO_SUBSCRIPTION,
        severity: "ERROR",
      }),
    );
  });

  // ── activatePro guards ─────────────────────────────────────────────────────

  it("refuses to activate when multiple users share one stripeCustomerId (alerts, no write)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_multi",
      type: "customer.subscription.created",
      data: { object: sub({ status: "active" }) },
    });
    mockSubRetrieve.mockResolvedValue(sub({ status: "active" }));
    mockUserFindMany.mockResolvedValue([{ id: "user_1" }, { id: "user_2" }]);

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ALERT_CODES.STRIPE_MULTIPLE_USERS_PER_CUSTOMER,
        severity: "ERROR",
      }),
    );
  });

  it("does not activate (and alerts) when the subscription price id is unmapped", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_unmapped",
      type: "customer.subscription.created",
      data: { object: sub({ status: "active", items: { data: [{ price: { id: "price_x" } }] } }) },
    });
    mockSubRetrieve.mockResolvedValue(
      sub({ status: "active", items: { data: [{ price: { id: "price_x" } }] } }),
    );
    mockPlanForPriceId.mockReturnValue(null);

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ code: ALERT_CODES.STRIPE_UNMAPPED_PRICE_ID }),
    );
  });

  it("is a no-op when no user maps to the customer (zero matches)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_nouser",
      type: "customer.subscription.created",
      data: { object: sub({ status: "active" }) },
    });
    mockSubRetrieve.mockResolvedValue(sub({ status: "active" }));
    mockUserFindMany.mockResolvedValue([]);

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  // ── ledger upsert failure → handler still runs ─────────────────────────────

  it("still runs the handler when the StripeEvent ledger upsert itself fails", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_ledgerfail",
      type: "customer.subscription.deleted",
      data: { object: sub({ id: "sub_A", status: "canceled" }) },
    });
    mockStripeEventUpsert.mockRejectedValue(new Error("ledger db down"));

    const res = await POST(makeReq());

    // ledger==null path: handler runs, succeeds, returns 200, but there is no
    // ledger row to mark processed.
    expect(res.status).toBe(200);
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1); // the downgrade ran
    expect(mockStripeEventUpdate).not.toHaveBeenCalled(); // no ledger to update
    // The ledger-write failure is surfaced as an alert.
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ code: ALERT_CODES.STRIPE_WEBHOOK_HANDLER_FAILED }),
    );
  });

  // ── invoice.payment_failed dunning email ───────────────────────────────────

  it("enqueues the dunning email keyed by invoice id on invoice.payment_failed", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_payfail",
      type: "invoice.payment_failed",
      data: { object: { customer: "cus_1", id: "in_dun_1" } },
    });
    mockUserFindFirst.mockResolvedValue({ email: "creator@example.com" });
    mockSendPaymentFailedEmail.mockResolvedValue(undefined);

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockSendPaymentFailedEmail).toHaveBeenCalledWith(
      "creator@example.com",
      "in_dun_1",
    );
  });

  it("returns 500 (retry) when the dunning-email enqueue throws (retry-on-failure event)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_payfail_throw",
      type: "invoice.payment_failed",
      data: { object: { customer: "cus_1", id: "in_dun_2" } },
    });
    mockUserFindFirst.mockResolvedValue({ email: "creator@example.com" });
    mockSendPaymentFailedEmail.mockRejectedValue(new Error("outbox down"));

    const res = await POST(makeReq());
    const json = await res.json();

    // invoice.payment_failed is retry-on-failure → 500 so Stripe redelivers
    // rather than silently dropping the dunning notice.
    expect(res.status).toBe(500);
    expect(json.retry).toBe(true);
    // The ledger must NOT be marked succeeded on a thrown handler.
    expect(mockStripeEventUpdate).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ succeeded: true }),
      }),
    );
  });

  it("does not crash invoice.payment_failed when no user maps to the customer", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_payfail_nouser",
      type: "invoice.payment_failed",
      data: { object: { customer: "cus_unknown", id: "in_dun_3" } },
    });
    mockUserFindFirst.mockResolvedValue(null);

    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(mockSendPaymentFailedEmail).not.toHaveBeenCalled();
  });
});
