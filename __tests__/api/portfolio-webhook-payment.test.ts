/**
 * Tests for the LEGACY portfolio-payment branch of POST /api/stripe/webhook.
 *
 * The creator portfolio has been FREE on every plan since 2026-08-08 and
 * nothing in the tree opens a portfolio Checkout session any more, so this
 * branch only ever sees an in-flight / replayed session created before the
 * charge was removed. It is retained — and tested — precisely so a real payment
 * that lands late is RECONCILED against its row rather than orphaned.
 *
 * Covers the LIVE_TRIAL → PAID flip via `checkout.session.completed` for
 * `mode: "payment"` + `metadata.kind = "portfolio"`. Verifies:
 *
 *   - Happy path: paid session → markPaid called with the session/payment_intent
 *   - Missing metadata.portfolioId → no-op (do not touch other checkouts)
 *   - Unpaid session (payment_status !== "paid") → no flip
 *   - Session-id mismatch with stored stripeCheckoutSessionId → ignored
 *   - Wrong kind (e.g. subscription Pro flow) → routed to subscription, not portfolio
 *   - Already-PAID idempotency: markPaid returns { updated: false } → no enqueue
 *   - Restore-after-takedown: markPaid wasTakenDown=true → enqueues redeploy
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
const mockPlanForPriceId = vi.fn((..._args: unknown[]) => "PRO" as string | null);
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
const portfolioFindUniqueMock = vi.fn();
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
    portfolio: { findUnique: (a: unknown) => portfolioFindUniqueMock(a) },
    portfolioJob: {
      create: (a: unknown) => portfolioJobCreateMock(a),
      update: (a: unknown) => portfolioJobUpdateMock(a),
    },
    user: {
      findFirst: (a: unknown) => userFindFirstMock(a),
      // activatePro resolves the customer via findMany — needed by the
      // subscription-checkout branch exercised below.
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
const enqueuePortfolioJobMock = vi.fn();
vi.mock("@/lib/portfolio/lifecycle", () => ({
  markPaid: (args: unknown) => markPaidMock(args),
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

function makePortfolioSession(overrides: Partial<{
  id: string;
  payment_status: string;
  payment_intent: string | null;
  metadata: Record<string, string> | null;
  mode: string;
}> = {}) {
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
    // Re-establish default mock implementations cleared by clearAllMocks.
    mockPlanForPriceId.mockReturnValue("PRO");
    stripeEventUpsertMock.mockResolvedValue({ id: "ledger_1", succeeded: false });
    stripeEventUpdateMock.mockResolvedValue({});
    // The portfolio-payment branch USED to consult plan entitlement
    // (isPortfolioFreeForEmail → prisma.user.findMany) and auto-refund an
    // entitled owner. That branch is gone (see the guards at the bottom of this
    // file), so this mock is now only here for the subscription cases below.
    userFindManyMock.mockResolvedValue([]);
  });

  it("preserves signature verification (no signature → 400)", async () => {
    const res = await POST(makeReq("{}", null));
    expect(res.status).toBe(400);
    expect(markPaidMock).not.toHaveBeenCalled();
  });

  it("happy path: paid portfolio session flips LIVE_TRIAL → PAID via markPaid", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_pf_1",
      type: "checkout.session.completed",
      data: { object: makePortfolioSession() },
    });
    portfolioFindUniqueMock.mockResolvedValue({
      id: "pf_123",
      stripeCheckoutSessionId: "cs_pf_1",
    });
    markPaidMock.mockResolvedValue({ updated: true, wasTakenDown: false });

    const res = await POST(makeReq("{}", "sig"));

    expect(res.status).toBe(200);
    expect(markPaidMock).toHaveBeenCalledWith({
      portfolioId: "pf_123",
      stripeCheckoutSessionId: "cs_pf_1",
      stripePaymentIntentId: "pi_pf_1",
    });
    // No redeploy when the portfolio was still LIVE_TRIAL.
    expect(portfolioJobCreateMock).not.toHaveBeenCalled();
    expect(enqueuePortfolioJobMock).not.toHaveBeenCalled();
  });

  it("ignores a checkout session with missing metadata.portfolioId (no-op)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_pf_2",
      type: "checkout.session.completed",
      data: {
        object: makePortfolioSession({
          metadata: { kind: "portfolio" }, // no portfolioId
        }),
      },
    });

    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(200);
    expect(markPaidMock).not.toHaveBeenCalled();
  });

  it("does NOT flip when the session payment_status is not 'paid' (async PMs)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_pf_3",
      type: "checkout.session.completed",
      data: {
        object: makePortfolioSession({ payment_status: "unpaid" }),
      },
    });

    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(200);
    expect(markPaidMock).not.toHaveBeenCalled();
  });

  it("HONORS a paid session whose id was superseded by a later stored stripeCheckoutSessionId (no lost $50)", async () => {
    // Scenario: user opened a second Checkout (stored id = cs_pf_second), then
    // actually PAID the FIRST one (cs_pf_first). The signature-verified event +
    // metadata.portfolioId binding must still flip the portfolio to PAID — the
    // stale stored id must NOT cause us to drop a real payment.
    mockConstructEvent.mockReturnValue({
      id: "evt_pf_4",
      type: "checkout.session.completed",
      data: { object: makePortfolioSession({ id: "cs_pf_first" }) },
    });
    portfolioFindUniqueMock.mockResolvedValue({
      id: "pf_123",
      stripeCheckoutSessionId: "cs_pf_second", // later session overwrote the stored id
    });
    markPaidMock.mockResolvedValue({ updated: true, wasTakenDown: false });

    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(200);
    expect(markPaidMock).toHaveBeenCalledWith({
      portfolioId: "pf_123",
      stripeCheckoutSessionId: "cs_pf_first",
      stripePaymentIntentId: "pi_pf_1",
    });
  });

  it("does not double-fire restore enqueue when markPaid says updated=false (already PAID)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_pf_5",
      type: "checkout.session.completed",
      data: { object: makePortfolioSession() },
    });
    portfolioFindUniqueMock.mockResolvedValue({
      id: "pf_123",
      stripeCheckoutSessionId: "cs_pf_1",
    });
    markPaidMock.mockResolvedValue({ updated: false, wasTakenDown: false });

    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(200);
    expect(portfolioJobCreateMock).not.toHaveBeenCalled();
    expect(enqueuePortfolioJobMock).not.toHaveBeenCalled();
  });

  it("enqueues a REGENERATION redeploy when paying restores a TAKEN_DOWN portfolio", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_pf_6",
      type: "checkout.session.completed",
      data: { object: makePortfolioSession() },
    });
    portfolioFindUniqueMock.mockResolvedValue({
      id: "pf_123",
      stripeCheckoutSessionId: "cs_pf_1",
    });
    markPaidMock.mockResolvedValue({ updated: true, wasTakenDown: true });
    portfolioJobCreateMock.mockResolvedValue({ id: "job_1" });
    enqueuePortfolioJobMock.mockResolvedValue("bull_1");
    portfolioJobUpdateMock.mockResolvedValue({});

    const res = await POST(makeReq("{}", "sig"));

    expect(res.status).toBe(200);
    expect(portfolioJobCreateMock).toHaveBeenCalledTimes(1);
    const jobCreateArgs = portfolioJobCreateMock.mock.calls[0][0] as {
      data: { portfolioId: string; type: string; status: string };
    };
    expect(jobCreateArgs.data.portfolioId).toBe("pf_123");
    expect(jobCreateArgs.data.type).toBe("REGENERATION");
    expect(enqueuePortfolioJobMock).toHaveBeenCalledWith({
      portfolioId: "pf_123",
      jobId: "job_1",
      type: "REGENERATION",
    });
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
