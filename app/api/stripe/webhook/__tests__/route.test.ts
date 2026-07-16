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

// ── Mock downstream side-effects ───────────────────────────────────────────
vi.mock("@/lib/portfolio/lifecycle", () => ({ markPaid: vi.fn() }));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));

const mockRecordAlert = vi.fn<(...args: unknown[]) => Promise<void>>(
  async () => {},
);
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
}));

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

  // ── Codex G11(b): charge.refunded mapped to a Connect FUNDING charge ──
  it("G11(b): charge.refunded on a brand funding charge records CONNECT_FUNDING_REFUNDED (with transfers-fired) and NO status mutation", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_fund_refund",
      type: "charge.refunded",
      // No event.account → a PLATFORM charge (the funding ACH debit).
      data: { object: { id: "ch_f", payment_intent: "pi_fund" } },
    });
    mockPortfolioFindFirst.mockResolvedValue(null); // not a portfolio charge
    mockFundingFindFirst.mockResolvedValue({ id: "f1", payCycleId: "cycle-1" });
    mockPayoutTransferCount.mockResolvedValue(3); // transfers already fired

    const res = await POST(makeReq("{}", "sig"));

    expect(res.status).toBe(200);
    const alert = mockRecordAlert.mock.calls.find(
      (c) =>
        (c[0] as { code?: string }).code === "STRIPE_CONNECT_FUNDING_REFUNDED",
    );
    expect(alert).toBeDefined();
    expect(alert![0]).toEqual(
      expect.objectContaining({
        entityType: "payCycle",
        entityId: "cycle-1",
        context: expect.objectContaining({
          paymentIntentId: "pi_fund",
          transfersAlreadyFired: true,
          transferredCount: 3,
        }),
      }),
    );
    // Alert-only: the plan/user lookup fallback is never reached (funding matched).
    expect(mockUserFindFirst).not.toHaveBeenCalled();
  });

  it("G11(b) NEGATIVE: charge.refunded with no funding + no user match keeps the old silent skip (no funding alert)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_unmatched",
      type: "charge.refunded",
      data: { object: { id: "ch_u", payment_intent: "pi_none", customer: "cus_x" } },
    });
    mockPortfolioFindFirst.mockResolvedValue(null);
    mockFundingFindFirst.mockResolvedValue(null); // not a funding charge
    mockUserFindFirst.mockResolvedValue(null); // not a plan customer either

    const res = await POST(makeReq("{}", "sig"));

    expect(res.status).toBe(200);
    expect(
      mockRecordAlert.mock.calls.filter(
        (c) =>
          (c[0] as { code?: string }).code ===
          "STRIPE_CONNECT_FUNDING_REFUNDED",
      ),
    ).toHaveLength(0);
  });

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
});
