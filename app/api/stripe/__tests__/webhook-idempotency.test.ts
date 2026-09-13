/**
 * Tests for the Stripe webhook idempotency + per-event policy (post-mortem #11).
 *
 * Covers:
 *   - Same event_id arriving twice → second call returns 200 immediately,
 *     side effects do NOT re-run.
 *   - `invoice.paid` handler throws → 500 returned (retry-on-failure policy).
 *   - Ack-on-failure event handler throws → 200 (policy switch). Exercised
 *     by mocking `getStripeEventPolicy` so the well-known retry event is
 *     treated as ack-on-failure for the duration of the test.
 *   - Unknown event type → defaults to ack-on-failure (200, no retry).
 *   - Signature failure → 400 + INVALID_SIGNATURE alert recorded.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mock stripe ────────────────────────────────────────────────────────────
const mockConstructEvent = vi.fn();
const mockSubRetrieve = vi.fn();
const mockPlanForPriceId = vi.fn();
vi.mock("@/lib/stripe", () => ({
  isWarmupPriceId: () => false,
  planForPriceId: (...args: unknown[]) => mockPlanForPriceId(...args),
  stripe: {
    webhooks: {
      constructEvent: (...args: unknown[]) => mockConstructEvent(...args),
    },
    subscriptions: {
      retrieve: (...args: unknown[]) => mockSubRetrieve(...args),
    },
  },
}));

// ── Mock prisma — keep an in-memory ledger so two POSTs see each other ─────
interface LedgerRow {
  id: string;
  stripeEventId: string;
  type: string;
  succeeded: boolean;
  attemptCount: number;
}
const ledger = new Map<string, LedgerRow>();

const mockUserFindFirst = vi.fn();
const mockUserFindMany = vi.fn();
const mockUserUpdate = vi.fn();
const mockUserUpdateMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findFirst: (...args: unknown[]) => mockUserFindFirst(...args),
      findMany: (...args: unknown[]) => mockUserFindMany(...args),
      update: (...args: unknown[]) => mockUserUpdate(...args),
      updateMany: (...args: unknown[]) => mockUserUpdateMany(...args),
    },
    portfolio: { findUnique: vi.fn() },
    portfolioJob: { create: vi.fn(), update: vi.fn() },
    stripeEvent: {
      upsert: vi.fn(async (args: {
        where: { stripeEventId: string };
        create: { stripeEventId: string; type: string; attemptCount: number };
        update: { attemptCount: { increment: number } };
      }) => {
        const existing = ledger.get(args.where.stripeEventId);
        if (existing) {
          existing.attemptCount += args.update.attemptCount.increment;
          return { id: existing.id, succeeded: existing.succeeded };
        }
        const row: LedgerRow = {
          id: `ledger_${ledger.size + 1}`,
          stripeEventId: args.create.stripeEventId,
          type: args.create.type,
          succeeded: false,
          attemptCount: args.create.attemptCount,
        };
        ledger.set(row.stripeEventId, row);
        return { id: row.id, succeeded: row.succeeded };
      }),
      update: vi.fn(async (args: { where: { id: string }; data: Record<string, unknown> }) => {
        for (const row of ledger.values()) {
          if (row.id === args.where.id) {
            if (args.data.succeeded === true) {
              row.succeeded = true;
            }
            return row;
          }
        }
        throw new Error(`Ledger row ${args.where.id} not found`);
      }),
    },
  },
}));

// ── Mock event-policy so tests can flip retry vs ack mid-suite ─────────────
const mockGetPolicy = vi.fn();
vi.mock("@/lib/stripe/event-policy", () => ({
  getStripeEventPolicy: (...args: unknown[]) => mockGetPolicy(...args),
  // These tests exercise the BILLING path only — none of their events are
  // Connect events, so the route's Connect lane is always skipped.
  isStripeConnectEventType: () => false,
}));

// ── Mock alert recording ──────────────────────────────────────────────────
const mockRecordAlert = vi.fn();
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
  }),
);

vi.mock("@/lib/portfolio/lifecycle", () => ({ markPaid: vi.fn() }));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));

// payment_failed handler dynamically imports this — make the send throw so we
// can assert the error propagates (Stripe should retry, not be told to stop).
const mockSendPaymentFailedEmail = vi.fn();
vi.mock("@/lib/notifications", () => ({
  sendPaymentFailedEmail: (...args: unknown[]) =>
    mockSendPaymentFailedEmail(...args),
}));

import { POST } from "../webhook/route";
import { ALERT_CODES } from "@/lib/alerts/registry";

function makeReq(sig: string | null): NextRequest {
  const headers = new Headers();
  if (sig !== null) headers.set("stripe-signature", sig);
  return new NextRequest("https://example.com/api/stripe/webhook", {
    method: "POST",
    headers,
    body: "{}",
  });
}

describe("Stripe webhook idempotency + per-event policy", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    ledger.clear();
    mockPlanForPriceId.mockReturnValue("PRO");
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
    // Default: real-policy behaviour
    mockGetPolicy.mockImplementation((type: string) => {
      const retryTypes = new Set([
        "invoice.paid",
        "invoice.payment_failed",
        "checkout.session.completed",
        "customer.subscription.created",
        "customer.subscription.updated",
        "customer.subscription.deleted",
        "customer.subscription.trial_will_end",
        "payout.paid",
        "payout.failed",
      ]);
      return retryTypes.has(type) ? "retry-on-failure" : "ack-on-failure";
    });
  });

  it("returns 400 + INVALID_SIGNATURE alert when signature verification fails", async () => {
    mockConstructEvent.mockImplementation(() => {
      throw new Error("bad sig");
    });

    const res = await POST(makeReq("sig"));

    expect(res.status).toBe(400);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ALERT_CODES.STRIPE_WEBHOOK_INVALID_SIGNATURE,
        severity: "WARN",
      }),
    );
  });

  it("dedups a redelivered event — second call short-circuits with 200 and does NOT re-run side effects", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_dup",
      type: "customer.subscription.deleted",
      data: { object: { id: "sub_1", customer: "cus_1", status: "canceled" } },
    });
    // deactivatePro now resolves the (unique) customer via findMany, then
    // downgrades the single match with a guarded updateMany (only when the
    // deleted sub is the user's current one).
    mockUserFindMany.mockResolvedValue([{ id: "user_1" }]);
    mockUserUpdateMany.mockResolvedValue({ count: 1 });

    // First delivery
    const res1 = await POST(makeReq("sig"));
    expect(res1.status).toBe(200);
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1);

    // Second delivery — handler must NOT run again
    const res2 = await POST(makeReq("sig"));
    expect(res2.status).toBe(200);
    const body = await res2.json();
    expect(body.alreadyProcessed).toBe(true);
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1); // unchanged
  });

  it("returns 500 when invoice.paid handler throws (retry-on-failure)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_invoice_paid",
      type: "invoice.paid",
      data: {
        object: {
          customer: "cus_1",
          parent: {
            subscription_details: { subscription: "sub_123" },
          },
        },
      },
    });
    mockSubRetrieve.mockRejectedValue(new Error("stripe 5xx"));

    const res = await POST(makeReq("sig"));

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.handlerError).toBe(true);
    expect(body.retry).toBe(true);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ALERT_CODES.STRIPE_WEBHOOK_HANDLER_FAILED,
      }),
    );
  });

  it("returns 200 when an ack-on-failure event handler throws", async () => {
    // Override the policy so this invoice.paid event is treated as
    // ack-on-failure. This is the cleanest way to exercise the
    // ack-on-failure throw branch — most real ack-on-failure events
    // (customer.created, charge.refunded) have no switch case, so
    // the handler can't throw for them in the normal control flow.
    mockGetPolicy.mockReturnValue("ack-on-failure");

    mockConstructEvent.mockReturnValue({
      id: "evt_ack_throw",
      type: "invoice.paid",
      data: {
        object: {
          customer: "cus_1",
          parent: { subscription_details: { subscription: "sub_xyz" } },
        },
      },
    });
    mockSubRetrieve.mockRejectedValue(new Error("stripe 5xx"));

    const res = await POST(makeReq("sig"));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.handlerError).toBe(true);
    expect(body.retry).toBeUndefined();
  });

  it("returns 200 for an unknown event type (defaults to ack-on-failure)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_unknown",
      type: "some.future.unhandled.event",
      data: { object: {} },
    });

    const res = await POST(makeReq("sig"));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.received).toBe(true);
  });

  it("alerts and refuses to mass-downgrade when >1 user shares a stripeCustomerId", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_multi_user",
      type: "customer.subscription.deleted",
      data: { object: { customer: "cus_shared", status: "canceled" } },
    });
    // Two users mapped to the same customer (data drift). deactivatePro must
    // NOT downgrade either of them.
    mockUserFindMany.mockResolvedValue([{ id: "user_a" }, { id: "user_b" }]);

    const res = await POST(makeReq("sig"));

    expect(res.status).toBe(200);
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ALERT_CODES.STRIPE_MULTIPLE_USERS_PER_CUSTOMER,
        severity: "ERROR",
      }),
    );
  });

  it("records STRIPE_INVOICE_PAID_NO_SUBSCRIPTION when invoice.paid has no subscription reference", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_paid_nosub",
      type: "invoice.paid",
      data: { object: { customer: "cus_1", id: "in_1", parent: {} } },
    });

    const res = await POST(makeReq("sig"));

    expect(res.status).toBe(200);
    expect(mockSubRetrieve).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ALERT_CODES.STRIPE_INVOICE_PAID_NO_SUBSCRIPTION,
      }),
    );
  });

  it("records STRIPE_UNMAPPED_PRICE_ID when a subscription price has no plan mapping", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_unmapped_price",
      type: "checkout.session.completed",
      data: {
        object: { mode: "subscription", customer: "cus_1", subscription: "sub_x" },
      },
    });
    mockSubRetrieve.mockResolvedValue({
      id: "sub_x",
      cancel_at: null,
      items: { data: [{ price: { id: "price_unknown" } }] },
    });
    mockUserFindMany.mockResolvedValue([{ id: "user_1" }]);
    mockPlanForPriceId.mockReturnValue(null); // unmapped

    const res = await POST(makeReq("sig"));

    expect(res.status).toBe(200);
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ALERT_CODES.STRIPE_UNMAPPED_PRICE_ID,
      }),
    );
  });

  it("returns 500 (Stripe will retry) when the payment-failed email send throws", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_pay_failed",
      type: "invoice.payment_failed",
      data: { object: { customer: "cus_1" } },
    });
    mockUserFindFirst.mockResolvedValue({ email: "u@example.com" });
    mockSendPaymentFailedEmail.mockRejectedValue(new Error("resend down"));

    const res = await POST(makeReq("sig"));

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.retry).toBe(true);
  });

  it("returns 500 + SECRET_MISSING alert when STRIPE_WEBHOOK_SECRET is unset", async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET;
    delete process.env.STRIPE_CONNECT_WEBHOOK_SECRET;

    const res = await POST(makeReq("sig"));

    expect(res.status).toBe(500);
    expect(mockConstructEvent).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ALERT_CODES.STRIPE_WEBHOOK_SECRET_MISSING,
        severity: "CRITICAL",
      }),
    );
  });

  it("after a successful retry, the redelivery is fast-pathed (no third handler call)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_retry",
      type: "invoice.paid",
      data: {
        object: {
          customer: "cus_1",
          parent: { subscription_details: { subscription: "sub_xyz" } },
        },
      },
    });

    // Attempt 1 — handler throws → 500
    mockSubRetrieve.mockRejectedValueOnce(new Error("transient"));
    const res1 = await POST(makeReq("sig"));
    expect(res1.status).toBe(500);

    // Attempt 2 — handler succeeds → 200, ledger marks succeeded.
    // status:"active" so the new invoice.paid guard re-grants the plan. The
    // A1 neutralizer AND activatePro each resolve the customer via findMany, so
    // the mock must answer BOTH calls (persistent value, like the other tests).
    // A non-ULTRA user (no plan field) makes the neutralizer no-op and lets
    // activatePro grant, exactly as in production.
    mockSubRetrieve.mockResolvedValueOnce({
      id: "sub_xyz",
      status: "active",
      items: { data: [{ price: { id: "price_1" } }] },
      cancel_at: null,
    });
    mockUserFindMany.mockResolvedValue([{ id: "user_1" }]);
    mockUserUpdate.mockResolvedValueOnce({});

    const res2 = await POST(makeReq("sig"));
    expect(res2.status).toBe(200);
    expect(mockSubRetrieve).toHaveBeenCalledTimes(2);

    // Attempt 3 — should fast-path; subscriptions.retrieve should NOT run again.
    const res3 = await POST(makeReq("sig"));
    expect(res3.status).toBe(200);
    const body3 = await res3.json();
    expect(body3.alreadyProcessed).toBe(true);
    expect(mockSubRetrieve).toHaveBeenCalledTimes(2);
  });
});
