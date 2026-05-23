/**
 * Tests for the portfolio-payment branch of POST /api/stripe/webhook.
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
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mock stripe ────────────────────────────────────────────────────────────
const mockConstructEvent = vi.fn();
const mockSubRetrieve = vi.fn();
vi.mock("@/lib/stripe", () => ({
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
const userUpdateMock = vi.fn();
const userUpdateManyMock = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    portfolio: { findUnique: (a: unknown) => portfolioFindUniqueMock(a) },
    portfolioJob: {
      create: (a: unknown) => portfolioJobCreateMock(a),
      update: (a: unknown) => portfolioJobUpdateMock(a),
    },
    user: {
      findFirst: (a: unknown) => userFindFirstMock(a),
      update: (a: unknown) => userUpdateMock(a),
      updateMany: (a: unknown) => userUpdateManyMock(a),
    },
  },
}));

// ── Mock downstream side-effects ───────────────────────────────────────────
const markPaidMock = vi.fn();
const enqueuePortfolioJobMock = vi.fn();
vi.mock("@/lib/portfolio/lifecycle", () => ({
  markPaid: (args: unknown) => markPaidMock(args),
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

  it("rejects a session whose id does NOT match the portfolio's stored stripeCheckoutSessionId", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_pf_4",
      type: "checkout.session.completed",
      data: { object: makePortfolioSession({ id: "cs_attacker" }) },
    });
    portfolioFindUniqueMock.mockResolvedValue({
      id: "pf_123",
      stripeCheckoutSessionId: "cs_pf_real", // different
    });

    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(200);
    expect(markPaidMock).not.toHaveBeenCalled();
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
      items: { data: [{ price: { id: "price_pro" } }] },
      cancel_at: null,
    });
    userFindFirstMock.mockResolvedValue({ id: "u_1" });
    userUpdateMock.mockResolvedValue({});

    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(200);
    expect(markPaidMock).not.toHaveBeenCalled();
  });
});
