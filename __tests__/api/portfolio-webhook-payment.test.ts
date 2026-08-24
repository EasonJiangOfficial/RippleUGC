/**
 * Tests for the portfolio-payment branch of POST /api/stripe/webhook.
 *
 * The $50 portfolio charge was removed on 2026-08-20 — no route creates a
 * portfolio Checkout session any more. This branch survives for exactly one
 * cohort: a creator who was ALREADY on Stripe's hosted checkout page when that
 * deploy landed and completed the payment afterwards. `isPortfolioFreeForEmail`
 * now answers true for everyone, so every such payment is REFUNDED and the
 * portfolio is granted free instead.
 *
 * Verifies:
 *   - An in-flight payment is refunded, granted free, and never markPaid-ed
 *   - `paidAt` is never written on the grant (markPortfolioPaidFree only)
 *   - The refunded PaymentIntent is stamped so the follow-on `charge.refunded`
 *     event recognises OUR refund and does not raise a false reversal alert
 *   - Missing metadata.portfolioId → no-op (do not touch other checkouts)
 *   - Unpaid session (payment_status !== "paid") → no flip, no refund
 *   - A superseded stored session id still does not drop a real payment
 *   - Wrong kind (e.g. subscription Pro flow) → routed to subscription
 *   - Signature verification still rejects (preserved)
 *
 * Side-effect modules are mocked so we never touch the real DB, Stripe, or Bull.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mock stripe ────────────────────────────────────────────────────────────
const mockConstructEvent = vi.fn();
const mockSubRetrieve = vi.fn();
const mockRefundCreate = vi.fn();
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
    refunds: {
      create: (...args: unknown[]) => mockRefundCreate(...args),
    },
  },
}));
const mockPlanForPriceId = vi.fn((..._args: unknown[]) => "PRO" as string | null);

// ── Mock prisma ────────────────────────────────────────────────────────────
const portfolioFindUniqueMock = vi.fn();
const portfolioUpdateMock = vi.fn();
const portfolioJobCreateMock = vi.fn();
const portfolioJobUpdateMock = vi.fn();
const userFindFirstMock = vi.fn();
const userFindManyMock = vi.fn();
const userUpdateMock = vi.fn();
const userUpdateManyMock = vi.fn();
const stripeEventUpsertMock = vi.fn(async (..._a: unknown[]) => ({
  id: "ledger_1",
  succeeded: false,
}));
const stripeEventUpdateMock = vi.fn(async (..._a: unknown[]) => ({}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    portfolio: {
      findUnique: (a: unknown) => portfolioFindUniqueMock(a),
      update: (a: unknown) => portfolioUpdateMock(a),
    },
    portfolioJob: {
      create: (a: unknown) => portfolioJobCreateMock(a),
      update: (a: unknown) => portfolioJobUpdateMock(a),
    },
    user: {
      findFirst: (a: unknown) => userFindFirstMock(a),
      findMany: (a: unknown) => userFindManyMock(a),
      update: (a: unknown) => userUpdateMock(a),
      updateMany: (a: unknown) => userUpdateManyMock(a),
    },
    stripeEvent: {
      upsert: (...a: unknown[]) => stripeEventUpsertMock(...a),
      update: (...a: unknown[]) => stripeEventUpdateMock(...a),
    },
  },
}));

// ── Mock downstream side-effects ───────────────────────────────────────────
const markPaidMock = vi.fn();
const markPortfolioPaidFreeMock = vi.fn();
const enqueuePortfolioJobMock = vi.fn();
vi.mock("@/lib/portfolio/lifecycle", () => ({
  markPaid: (args: unknown) => markPaidMock(args),
  markPortfolioPaidFree: (id: string) => markPortfolioPaidFreeMock(id),
}));
vi.mock("@/lib/campaign-archive", () => ({
  restoreCampaignsOnUpgrade: vi.fn(async () => {}),
}));
vi.mock("@/lib/portfolio/queue", () => ({
  enqueuePortfolioJob: (args: unknown) => enqueuePortfolioJobMock(args),
}));

import { POST } from "@/app/api/stripe/webhook/route";

// ─── Helpers ────────────────────────────────────────────────────────────────

function makeReq(body: string, sig: string | null): NextRequest {
  const headers = new Headers();
  if (sig !== null) headers.set("stripe-signature", sig);
  return new NextRequest("https://example.com/api/stripe/webhook", {
    method: "POST",
    headers,
    body,
  });
}

function makePortfolioSession(
  overrides: Partial<{
    id: string;
    payment_status: string;
    payment_intent: string | null;
    metadata: Record<string, string> | null;
    mode: string;
  }> = {},
) {
  return {
    id: overrides.id ?? "cs_pf_1",
    mode: overrides.mode ?? "payment",
    payment_status: overrides.payment_status ?? "paid",
    payment_intent: overrides.payment_intent ?? "pi_pf_1",
    metadata:
      overrides.metadata === undefined
        ? { portfolioId: "pf_123", kind: "portfolio" }
        : overrides.metadata,
  };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("POST /api/stripe/webhook — portfolio payment branch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
    mockPlanForPriceId.mockReturnValue("PRO");
    stripeEventUpsertMock.mockResolvedValue({ id: "ledger_1", succeeded: false });
    stripeEventUpdateMock.mockResolvedValue({});
    userFindManyMock.mockResolvedValue([]);
    mockRefundCreate.mockResolvedValue({ id: "re_1" });
    portfolioUpdateMock.mockResolvedValue({});
    markPortfolioPaidFreeMock.mockResolvedValue(undefined);
  });

  it("preserves signature verification (no signature → 400)", async () => {
    const res = await POST(makeReq("{}", null));
    expect(res.status).toBe(400);
    expect(markPaidMock).not.toHaveBeenCalled();
  });

  it("refunds an in-flight payment and grants the portfolio free instead of markPaid", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_pf_1",
      type: "checkout.session.completed",
      data: { object: makePortfolioSession() },
    });
    portfolioFindUniqueMock.mockResolvedValue({
      id: "pf_123",
      stripeCheckoutSessionId: "cs_pf_1",
      email: "ava@example.com",
    });

    const res = await POST(makeReq("{}", "sig"));

    expect(res.status).toBe(200);
    // The creator keeps their money.
    expect(mockRefundCreate).toHaveBeenCalledWith({ payment_intent: "pi_pf_1" });
    // And keeps the portfolio, permanently, with paidAt left null.
    expect(markPortfolioPaidFreeMock).toHaveBeenCalledWith("pf_123");
    expect(markPaidMock).not.toHaveBeenCalled();
    // The refunded PI is stamped so the follow-on charge.refunded event can
    // match this row and recognise the refund as intentional.
    expect(portfolioUpdateMock).toHaveBeenCalledWith({
      where: { id: "pf_123" },
      data: { stripePaymentIntentId: "pi_pf_1" },
    });
    // Nothing in the grant path writes paidAt.
    for (const call of portfolioUpdateMock.mock.calls) {
      expect(
        (call[0] as { data: Record<string, unknown> }).data,
      ).not.toHaveProperty("paidAt");
    }
  });

  it("still grants the portfolio when the refund itself fails", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_pf_1b",
      type: "checkout.session.completed",
      data: { object: makePortfolioSession() },
    });
    portfolioFindUniqueMock.mockResolvedValue({
      id: "pf_123",
      stripeCheckoutSessionId: "cs_pf_1",
      email: "ava@example.com",
    });
    mockRefundCreate.mockRejectedValue(new Error("stripe down"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(makeReq("{}", "sig"));

    expect(res.status).toBe(200);
    expect(markPortfolioPaidFreeMock).toHaveBeenCalledWith("pf_123");
    expect(markPaidMock).not.toHaveBeenCalled();
  });

  it("ignores a checkout session with missing metadata.portfolioId (no-op)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_pf_2",
      type: "checkout.session.completed",
      data: {
        object: makePortfolioSession({ metadata: { kind: "portfolio" } }),
      },
    });

    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(200);
    expect(markPaidMock).not.toHaveBeenCalled();
    expect(mockRefundCreate).not.toHaveBeenCalled();
  });

  it("does NOT flip or refund when the session payment_status is not 'paid'", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_pf_3",
      type: "checkout.session.completed",
      data: { object: makePortfolioSession({ payment_status: "unpaid" }) },
    });

    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(200);
    expect(markPaidMock).not.toHaveBeenCalled();
    expect(markPortfolioPaidFreeMock).not.toHaveBeenCalled();
    expect(mockRefundCreate).not.toHaveBeenCalled();
  });

  it("does not drop a paid session whose id was superseded by a later stored one", async () => {
    // Scenario: user opened a second Checkout (stored id = cs_pf_second), then
    // actually PAID the FIRST one (cs_pf_first). The signature-verified event +
    // metadata.portfolioId binding must still be acted on — the stale stored id
    // must NOT cause us to drop a real payment and leave the creator charged.
    mockConstructEvent.mockReturnValue({
      id: "evt_pf_4",
      type: "checkout.session.completed",
      data: { object: makePortfolioSession({ id: "cs_pf_first" }) },
    });
    portfolioFindUniqueMock.mockResolvedValue({
      id: "pf_123",
      stripeCheckoutSessionId: "cs_pf_second",
      email: "ava@example.com",
    });

    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(200);
    expect(mockRefundCreate).toHaveBeenCalledWith({ payment_intent: "pi_pf_1" });
    expect(markPortfolioPaidFreeMock).toHaveBeenCalledWith("pf_123");
  });

  it("does not enqueue a redeploy from the payment branch (the grant path owns restores)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_pf_5",
      type: "checkout.session.completed",
      data: { object: makePortfolioSession() },
    });
    portfolioFindUniqueMock.mockResolvedValue({
      id: "pf_123",
      stripeCheckoutSessionId: "cs_pf_1",
      email: "ava@example.com",
    });

    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(200);
    expect(portfolioJobCreateMock).not.toHaveBeenCalled();
    expect(enqueuePortfolioJobMock).not.toHaveBeenCalled();
  });

  it("does not call markPaid for a subscription checkout (Pro flow, different kind)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_sub_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_sub_1",
          mode: "subscription",
          metadata: { kind: "pro" },
          customer: "cus_1",
          subscription: "sub_1",
        },
      },
    });
    mockSubRetrieve.mockResolvedValue({
      id: "sub_1",
      status: "active",
      items: { data: [{ price: { id: "price_pro" } }] },
      cancel_at: null,
    });
    userFindManyMock.mockResolvedValue([{ id: "u_1" }]);
    userUpdateMock.mockResolvedValue({});

    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(200);
    expect(markPaidMock).not.toHaveBeenCalled();
  });
});
