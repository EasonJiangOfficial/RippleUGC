/**
 * Tests for POST /api/stripe/webhook
 *
 * Focus (post-mortem #11 — replaces the old audit P2-6 policy):
 *   - Signature failure → 400 + INVALID_SIGNATURE alert recorded.
 *   - Verified event whose handler throws → response depends on the
 *     per-event policy (see `lib/stripe/event-policy.ts`):
 *       - retry-on-failure events (e.g. customer.subscription.deleted) → 500
 *       - ack-on-failure events (e.g. charge.refunded) → 200
 *   - Verified event handled successfully → 200 + ledger row marked
 *     `succeeded: true`.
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

// ── Mock prisma ────────────────────────────────────────────────────────────
const mockUserFindFirst = vi.fn();
const mockUserFindMany = vi.fn();
const mockUserUpdate = vi.fn();
const mockUserUpdateMany = vi.fn();
const mockStripeEventUpsert = vi.fn();
const mockStripeEventUpdate = vi.fn();
const mockPortfolioFindFirst = vi.fn();
const mockFundingFindFirst = vi.fn();
const mockPayoutTransferCount = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findFirst: (...args: unknown[]) => mockUserFindFirst(...args),
      findMany: (...args: unknown[]) => mockUserFindMany(...args),
      update: (...args: unknown[]) => mockUserUpdate(...args),
      updateMany: (...args: unknown[]) => mockUserUpdateMany(...args),
    },
    portfolio: {
      findUnique: vi.fn(),
      findFirst: (...args: unknown[]) => mockPortfolioFindFirst(...args),
    },
    // Codex G11(b): charge.refunded now maps a funding by its PI + counts transfers.
    payCycleFunding: {
      findFirst: (...args: unknown[]) => mockFundingFindFirst(...args),
    },
    payoutTransfer: {
      count: (...args: unknown[]) => mockPayoutTransferCount(...args),
    },
    portfolioJob: { create: vi.fn(), update: vi.fn() },
    stripeEvent: {
      upsert: (...args: unknown[]) => mockStripeEventUpsert(...args),
      update: (...args: unknown[]) => mockStripeEventUpdate(...args),
    },
  },
}));

// ── Mock the Connect worker handlers ───────────────────────────────────────
// F3/F4: the route routes charge.refunded → handleFundingChargeRefunded and
// charge.dispute.closed → handleFundingChargeDisputeClosed BEFORE the local
// platform reversal fallback. Mocked here so this is a pure DISPATCH-routing test;
// the deep halt/alert behaviour is unit-tested in connect-payouts-worker.test.ts.
const mockHandleFundingRefunded = vi.fn();
const mockHandleFundingDisputeClosed = vi.fn();
vi.mock("@/lib/stripe/connect-payouts-worker", () => ({
  handleConnectedAccountPayoutEvent: vi.fn(),
  handleFundingChargeDisputeClosed: (...a: unknown[]) =>
    mockHandleFundingDisputeClosed(...a),
  handleFundingChargeDisputeCreated: vi.fn(async () => ({ count: 0 })),
  handleFundingChargeRefunded: (...a: unknown[]) =>
    mockHandleFundingRefunded(...a),
  handleFundingPaymentIntentFailed: vi.fn(),
  handleFundingPaymentIntentSucceeded: vi.fn(),
  handlePayoutTransferEvent: vi.fn(),
  rearmIneligibleTransfersOnAccountReady: vi.fn(),
}));

// Escrow epic U2: the webhook dispatch now ALSO calls these escrow-deposit
// handlers alongside the funding ones above (a safe no-op for every event in
// this file's test fixtures — none of them are escrow deposits). Stubbed here
// so this file's plain prisma mock (no `escrowDeposit` delegate) is never hit.
vi.mock("@/lib/escrow/deposits", () => ({
  handleEscrowDepositPaymentIntentProcessing: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositPaymentIntentSucceeded: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositPaymentIntentFailed: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositChargeRefunded: vi.fn(async () => ({ matched: false })),
  handleEscrowDepositChargeDisputeCreated: vi.fn(async () => ({ matched: false })),
}));

// ── Mock downstream side-effects ───────────────────────────────────────────
vi.mock("@/lib/portfolio/lifecycle", () => ({ markPaid: vi.fn() }));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));

const mockRecordAlert = vi.fn<(...args: unknown[]) => Promise<void>>(
  async () => {},
);
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
  }),
);

import { POST } from "../route";

function makeReq(body: string, sig: string | null): NextRequest {
  const headers = new Headers();
  if (sig !== null) headers.set("stripe-signature", sig);
  return new NextRequest("https://example.com/api/stripe/webhook", {
    method: "POST",
    headers,
    body,
  });
}

describe("POST /api/stripe/webhook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
    // Default ledger behaviour: brand-new event (not yet processed).
    mockStripeEventUpsert.mockResolvedValue({ id: "ledger_1", succeeded: false });
    mockStripeEventUpdate.mockResolvedValue({});
    mockPlanForPriceId.mockReturnValue("PRO");
    // F3/F4 default: no funding match, so a charge.refunded / dispute.closed falls
    // through to the local platform reversal fallback.
    mockHandleFundingRefunded.mockResolvedValue({ count: 0 });
    mockHandleFundingDisputeClosed.mockResolvedValue({ count: 0 });
  });

  it("returns 400 when the stripe-signature header is missing", async () => {
    const res = await POST(makeReq("{}", null));
    expect(res.status).toBe(400);
  });

  it("returns 400 when signature verification fails", async () => {
    mockConstructEvent.mockImplementation(() => {
      throw new Error("bad sig");
    });
    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(400);
  });

  it("returns 500 when a retry-on-failure event handler throws (Stripe will retry)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_1",
      type: "customer.subscription.deleted",
      data: { object: { id: "sub_1", customer: "cus_1", status: "canceled" } },
    });
    // Handler path: deactivatePro resolves the single customer via findMany,
    // then the guarded user.updateMany throws (transient DB error).
    mockUserFindMany.mockResolvedValue([{ id: "user_1" }]);
    mockUserUpdateMany.mockRejectedValue(new Error("db down"));

    const res = await POST(makeReq("{}", "sig"));

    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.handlerError).toBe(true);
    expect(json.retry).toBe(true);
  });

  it("returns 200 on a successful handled event and marks the ledger processed", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_2",
      type: "customer.subscription.deleted",
      data: { object: { id: "sub_1", customer: "cus_1", status: "canceled" } },
    });
    mockUserFindMany.mockResolvedValue([{ id: "user_1" }]);
    mockUserUpdateMany.mockResolvedValue({ count: 1 });

    const res = await POST(makeReq("{}", "sig"));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.received).toBe(true);
    expect(json.handlerError).toBeUndefined();
    // Ledger row should be marked succeeded
    expect(mockStripeEventUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "ledger_1" },
        data: expect.objectContaining({ succeeded: true }),
      }),
    );
  });

  it("returns 200 for an unhandled event type (no switch case)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_3",
      type: "charge.refunded",
      data: { object: {} },
    });
    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(200);
  });

  // ── F3: charge.refunded routed to the funding-refund handler FIRST ──
  it("F3: charge.refunded on a brand funding charge is routed to handleFundingChargeRefunded, which (on a match) SHORT-CIRCUITS the platform reversal fallback", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_fund_refund",
      type: "charge.refunded",
      // No event.account → a PLATFORM charge (the funding ACH debit).
      data: { object: { id: "ch_f", payment_intent: "pi_fund" } },
    });
    // The funding handler matched a PayCycleFunding (and, in prod, atomically
    // flipped it REFUNDED + halted its unsent transfers — see the worker unit test).
    mockHandleFundingRefunded.mockResolvedValue({ count: 1 });

    const res = await POST(makeReq("{}", "sig"));

    expect(res.status).toBe(200);
    // The handler ran with the refunded Charge object.
    expect(mockHandleFundingRefunded).toHaveBeenCalledTimes(1);
    expect(mockHandleFundingRefunded).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ch_f", payment_intent: "pi_fund" }),
    );
    // A funding match breaks the dispatch: the platform plan/user reversal fallback
    // (findFirst funding probe + user lookup) is NEVER reached.
    expect(mockFundingFindFirst).not.toHaveBeenCalled();
    expect(mockUserFindFirst).not.toHaveBeenCalled();
  });

  it("F3 NEGATIVE: charge.refunded with NO funding match falls through to the platform reversal path (silent skip when there is also no plan/user)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_unmatched",
      type: "charge.refunded",
      data: { object: { id: "ch_u", payment_intent: "pi_none", customer: "cus_x" } },
    });
    mockHandleFundingRefunded.mockResolvedValue({ count: 0 }); // no funding matched
    mockPortfolioFindFirst.mockResolvedValue(null);
    mockFundingFindFirst.mockResolvedValue(null); // not a funding charge in the fallback either
    mockUserFindFirst.mockResolvedValue(null); // not a plan customer either

    const res = await POST(makeReq("{}", "sig"));

    expect(res.status).toBe(200);
    // The funding handler was consulted first, then the fallback ran (no match → skip).
    expect(mockHandleFundingRefunded).toHaveBeenCalledTimes(1);
    expect(mockUserFindFirst).toHaveBeenCalled();
    expect(
      mockRecordAlert.mock.calls.filter(
        (c) =>
          (c[0] as { code?: string }).code ===
          "STRIPE_CONNECT_FUNDING_REFUNDED",
      ),
    ).toHaveLength(0);
  });

  // (F4 charge.dispute.closed dispatch — including the connected-account no-op — is
  // covered in charge-reversal-visibility.test.ts, which mocks getStripeConnectEnabled
  // so the Connect-gated event actually dispatches.)

  it("maps subscription price IDs to the stored plan", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_4",
      type: "checkout.session.completed",
      data: {
        object: {
          mode: "subscription",
          customer: "cus_1",
          subscription: "sub_1",
        },
      },
    });
    mockSubRetrieve.mockResolvedValue({
      id: "sub_1",
      cancel_at: null,
      items: { data: [{ price: { id: "price_max_monthly" } }] },
    });
    mockPlanForPriceId.mockReturnValue("MAX");
    mockUserFindMany.mockResolvedValue([{ id: "u1" }]);
    mockUserUpdate.mockResolvedValue({});

    const res = await POST(makeReq("{}", "sig"));

    expect(res.status).toBe(200);
    expect(mockPlanForPriceId).toHaveBeenCalledWith("price_max_monthly");
    expect(mockUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ plan: "MAX" }),
      }),
    );
  });

  // ═══ RECORD WHAT THEY ACTUALLY PAY (admin cost/revenue defect, 2026-08) ════
  // The price id says WHICH price; only the amount says HOW MUCH. Without this
  // write, admin revenue falls back to the tier's CURRENT list price, which is
  // wrong for every grandfathered subscriber (spec P4 keeps them on retired
  // prices) — a creator paying the early-bird $49/mo was reported at $349/mo.
  it("persists the REAL billed amount + interval from the subscription's price", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_amount",
      type: "checkout.session.completed",
      data: {
        object: { mode: "subscription", customer: "cus_1", subscription: "sub_1" },
      },
    });
    mockSubRetrieve.mockResolvedValue({
      id: "sub_1",
      cancel_at: null,
      items: {
        data: [
          {
            // A RETIRED early-bird MAX price: still tier MAX, but $49/mo.
            price: {
              id: "price_retired_earlybird_max",
              unit_amount: 4900,
              recurring: { interval: "month" },
            },
          },
        ],
      },
    });
    mockPlanForPriceId.mockReturnValue("MAX");
    mockUserFindMany.mockResolvedValue([{ id: "u1" }]);
    mockUserUpdate.mockResolvedValue({});

    const res = await POST(makeReq("{}", "sig"));

    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          plan: "MAX",
          stripePriceId: "price_retired_earlybird_max",
          stripePriceAmountCents: 4900,
          stripePriceInterval: "month",
        }),
      }),
    );
  });

  it("writes NULL (unknown), never 0, when the price exposes no unit_amount", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_no_amount",
      type: "checkout.session.completed",
      data: {
        object: { mode: "subscription", customer: "cus_1", subscription: "sub_1" },
      },
    });
    mockSubRetrieve.mockResolvedValue({
      id: "sub_1",
      cancel_at: null,
      items: { data: [{ price: { id: "price_max_monthly" } }] },
    });
    mockPlanForPriceId.mockReturnValue("MAX");
    mockUserFindMany.mockResolvedValue([{ id: "u1" }]);
    mockUserUpdate.mockResolvedValue({});

    await POST(makeReq("{}", "sig"));

    const { data } = mockUserUpdate.mock.calls.at(-1)![0] as {
      data: Record<string, unknown>;
    };
    // 0 would read as "this customer pays nothing" — a confident wrong number,
    // which is the precise failure this column exists to end.
    expect(data.stripePriceAmountCents).toBeNull();
    expect(data.stripePriceInterval).toBeNull();
  });
});
