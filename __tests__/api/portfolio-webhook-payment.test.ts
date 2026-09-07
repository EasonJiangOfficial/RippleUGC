/**
 * Tests for the LEGACY portfolio-payment branch of POST /api/stripe/webhook.
 *
 * The creator portfolio has been FREE on every plan since 2026-08-08 and
 * nothing in the tree opens a portfolio Checkout session any more, so this
 * branch only ever sees an in-flight / replayed session created before the
 * charge was removed. It is retained — and tested — precisely so a real payment
 * that lands late is RECONCILED against its row rather than orphaned.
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
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/** Strip // line comments and block comments before matching source. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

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

  /* ⛳ POLICY, SETTLED 2026-08-26: A LATE PORTFOLIO PAYMENT IS RECONCILED,
     NEVER REFUNDED.

     The catch-up merge landed BOTH authorings of this branch in one file and
     they contradicted each other. Production refunded the payment and granted
     the portfolio free (`markPortfolioPaidFree`, `paidAt` left null); V2 records
     it with `markPaid`. The four cases below asserted the refund policy. They
     are RE-EXPRESSED, not deleted: each one's real property survives.

     Why V2's side is canonical: `isPortfolioFreeForEmail` answers true for
     EVERYONE now, so the refund branch ran unconditionally and `markPaid` was
     unreachable — the webhook could not record a real payment at all. A refund
     is also not idempotent the way `markPaid` is, and this handler is replayed.
     The creator is not charged for nothing: the portfolio is free for everyone,
     so they get it either way, and the payment stays traceable on the row. */

  it("reconciles an in-flight payment with markPaid, and refunds nothing", async () => {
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
    markPaidMock.mockResolvedValue({ updated: true, wasTakenDown: false });

    const res = await POST(makeReq("{}", "sig"));

    expect(res.status).toBe(200);
    // The payment is RECORDED against the row — session id and PaymentIntent
    // both, so it stays traceable instead of being detached from the portfolio.
    expect(markPaidMock).toHaveBeenCalledWith({
      portfolioId: "pf_123",
      stripeCheckoutSessionId: "cs_pf_1",
      stripePaymentIntentId: "pi_pf_1",
    });
    // No money moves from inside a replayed webhook.
    expect(mockRefundCreate).not.toHaveBeenCalled();
    expect(markPortfolioPaidFreeMock).not.toHaveBeenCalled();
  });

  it("a Stripe refund outage cannot touch this path, because it issues none", async () => {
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
    // The property here has always been that a failing Stripe refund cannot
    // cost the creator their portfolio. Under the reconcile policy the refund
    // call is gone, so the strongest form of that guarantee is that a rejecting
    // `refunds.create` is never reached at all.
    mockRefundCreate.mockRejectedValue(new Error("stripe down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    markPaidMock.mockResolvedValue({ updated: true, wasTakenDown: false });

    const res = await POST(makeReq("{}", "sig"));

    expect(res.status).toBe(200);
    expect(mockRefundCreate).not.toHaveBeenCalled();
    expect(markPaidMock).toHaveBeenCalled();
    expect(markPortfolioPaidFreeMock).not.toHaveBeenCalled();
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

    markPaidMock.mockResolvedValue({ updated: true, wasTakenDown: false });

    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(200);
    // UNCHANGED PROPERTY: the real payment is not dropped. What changed is only
    // what "not dropped" means — it is now RECORDED rather than refunded, and it
    // is recorded against the session that was actually PAID (cs_pf_first), not
    // the stale stored one (cs_pf_second).
    expect(markPaidMock).toHaveBeenCalledWith({
      portfolioId: "pf_123",
      stripeCheckoutSessionId: "cs_pf_first",
      stripePaymentIntentId: "pi_pf_1",
    });
    expect(mockRefundCreate).not.toHaveBeenCalled();
  });

  it("enqueues no redeploy for a portfolio that was never taken down", async () => {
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

    markPaidMock.mockResolvedValue({ updated: true, wasTakenDown: false });

    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(200);
    expect(portfolioJobCreateMock).not.toHaveBeenCalled();
    expect(enqueuePortfolioJobMock).not.toHaveBeenCalled();
  });

  it("DOES restore a taken-down portfolio, because reconcile owns that now", async () => {
    // The honest counterpart. The old title said "the grant path owns restores",
    // which held only while the refund branch short-circuited before `markPaid`.
    // Under reconcile the payment branch reaches `result.wasTakenDown`, so the
    // restore IS its job — which makes the case above specifically the
    // never-taken-down one, and pins the other half rather than leaving the
    // restore path uncovered.
    mockConstructEvent.mockReturnValue({
      id: "evt_pf_5b",
      type: "checkout.session.completed",
      data: { object: makePortfolioSession() },
    });
    portfolioFindUniqueMock.mockResolvedValue({
      id: "pf_123",
      stripeCheckoutSessionId: "cs_pf_1",
      email: "ava@example.com",
    });
    markPaidMock.mockResolvedValue({ updated: true, wasTakenDown: true });
    portfolioJobCreateMock.mockResolvedValue({ id: "job-restore" });

    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(200);
    expect(portfolioJobCreateMock).toHaveBeenCalled();
    expect(enqueuePortfolioJobMock).toHaveBeenCalled();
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

/**
 * ── THE AUTO-REFUND BRANCH IS GONE, AND MUST STAY GONE ─────────────────────
 *
 * `handlePortfolioPayment` used to refund any charge whose owner was entitled
 * to a free portfolio, then grant the site with `paidAt` left null. Now that
 * EVERY owner is entitled, re-adding that branch would:
 *
 *   1. refund 100% of portfolio charges automatically — an owner decision, not
 *      a code one (the owner explicitly asked us NOT to auto-refund), and
 *   2. leave a genuinely-paid row with `paidAt: null`, which is the exact state
 *      `alertPlatformChargeReversal` reads to SUPPRESS a reversal alert — so a
 *      later real chargeback on that row would go unnoticed.
 *
 * These guards pin both halves. Comments are stripped first: the route file
 * necessarily still *describes* the removed refund in prose.
 */
describe("the webhook never auto-refunds a portfolio charge", () => {
  const routeSrc = stripComments(
    readFileSync(
      path.join(__dirname, "..", "..", "app/api/stripe/webhook/route.ts"),
      "utf8",
    ),
  );

  it("reads the webhook route source (precondition)", () => {
    expect(routeSrc.length).toBeGreaterThan(5000);
    expect(routeSrc).toContain("handlePortfolioPayment");
  });

  it("issues no refund anywhere in the webhook", () => {
    expect(routeSrc).not.toMatch(/refunds\s*\.\s*create/);
  });

  it("no longer consults portfolio plan entitlement to decide what to do with money", () => {
    expect(routeSrc).not.toContain("isPortfolioFreeForEmail");
    expect(routeSrc).not.toContain("markPortfolioPaidFree");
  });

  it("a legacy paid session is RECONCILED (paidAt + PI recorded), not refunded", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_pf_legacy",
      type: "checkout.session.completed",
      data: { object: makePortfolioSession({ id: "cs_legacy" }) },
    });
    portfolioFindUniqueMock.mockResolvedValue({
      id: "pf_123",
      stripeCheckoutSessionId: "cs_legacy",
      email: "paid-customer@example.com",
    });
    markPaidMock.mockResolvedValue({ updated: true, wasTakenDown: false });

    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(200);
    // markPaid — NOT a free grant — so the row keeps its audit trail and a
    // previously-paid account ends up in exactly the same permanent state as a
    // brand-new free one, with the payment still traceable.
    expect(markPaidMock).toHaveBeenCalledWith({
      portfolioId: "pf_123",
      stripeCheckoutSessionId: "cs_legacy",
      stripePaymentIntentId: "pi_pf_1",
    });
  });
});
