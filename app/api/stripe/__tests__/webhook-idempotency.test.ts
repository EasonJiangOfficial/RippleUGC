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
const mockUserUpdate = vi.fn();
const mockUserUpdateMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findFirst: (...args: unknown[]) => mockUserFindFirst(...args),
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
}));

// ── Mock alert recording ──────────────────────────────────────────────────
const mockRecordAlert = vi.fn();
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
}));

vi.mock("@/lib/portfolio/lifecycle", () => ({ markPaid: vi.fn() }));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));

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
      data: { object: { customer: "cus_1", status: "canceled" } },
    });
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

    // Attempt 2 — handler succeeds → 200, ledger marks succeeded
    mockSubRetrieve.mockResolvedValueOnce({
      id: "sub_xyz",
      items: { data: [{ price: { id: "price_1" } }] },
      cancel_at: null,
    });
    mockUserFindFirst.mockResolvedValueOnce({ id: "user_1" });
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
