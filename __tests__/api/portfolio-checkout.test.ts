/**
 * Tests for POST /api/portfolio/[id]/checkout
 *
 * The route is public + authorized only by a MANAGE magic-link token. It
 * creates a Stripe Checkout session for the $50 "keep my portfolio" flow.
 * We mock magic-link verification, Prisma, and Stripe so the handler can be
 * exercised directly without a DB or live Stripe API.
 *
 * Coverage:
 *   - Missing token → 401
 *   - Invalid / mismatched token → 401
 *   - Missing STRIPE_PORTFOLIO_PRICE_ID → 503
 *   - DELETED / missing portfolio → 404
 *   - Already PAID portfolio → 409 (idempotency guard at endpoint level)
 *   - Happy path → returns checkout URL, records session id, includes
 *     `client_reference_id` + `metadata.kind = "portfolio"`
 *   - Stripe session.url missing → 500
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Mocks ──────────────────────────────────────────────────────────────────

const verifyManageLinkMock = vi.fn();
const buildStatusUrlMock = vi.fn(
  (t: string) => `https://example.com/portfolio-maker/status?token=${t}`,
);
const portfolioFindUniqueMock = vi.fn();
const portfolioUpdateMock = vi.fn();
const createCheckoutMock = vi.fn();
const isPortfolioFreeForEmailMock = vi.fn();

vi.mock("@/lib/portfolio/magic-link", () => ({
  verifyManageLink: (t: string) => verifyManageLinkMock(t),
  buildStatusUrl: (t: string) => buildStatusUrlMock(t),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    portfolio: {
      findUnique: (args: unknown) => portfolioFindUniqueMock(args),
      update: (args: unknown) => portfolioUpdateMock(args),
    },
  },
}));

// Plan-entitlement gate (added post-mortem): MAX/ADMIN owners skip payment.
// Default to false (the paying flow these tests exercise); a dedicated test
// flips it to assert the free-portfolio short-circuit.
vi.mock("@/lib/portfolio/entitlement", () => ({
  isPortfolioFreeForEmail: (email: string) => isPortfolioFreeForEmailMock(email),
}));

vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    checkout: {
      sessions: {
        create: (args: unknown) => createCheckoutMock(args),
      },
    },
  }),
}));

vi.mock("@/lib/rate-limit", () => ({
  getClientIp: () => "127.0.0.1",
  checkRateLimit: async () => ({ allowed: true }),
}));

import { POST } from "@/app/api/portfolio/[id]/checkout/route";

// ─── Helpers ────────────────────────────────────────────────────────────────

function makeReq(url: string): NextRequest {
  return new NextRequest(url, { method: "POST" });
}

const PORTFOLIO_ID = "pf_123";
const TOKEN = "tok_abc";

function makeParams() {
  return { params: Promise.resolve({ id: PORTFOLIO_ID }) };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("POST /api/portfolio/[id]/checkout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_PORTFOLIO_PRICE_ID = "price_test_50";
    isPortfolioFreeForEmailMock.mockResolvedValue(false);
  });

  it("returns 401 when the token is missing", async () => {
    const req = makeReq(
      `https://example.com/api/portfolio/${PORTFOLIO_ID}/checkout`,
    );
    const res = await POST(req, makeParams());
    expect(res.status).toBe(401);
    expect(verifyManageLinkMock).not.toHaveBeenCalled();
  });

  it("returns 401 when the magic-link verification fails", async () => {
    verifyManageLinkMock.mockResolvedValue(null);
    const req = makeReq(
      `https://example.com/api/portfolio/${PORTFOLIO_ID}/checkout?token=${TOKEN}`,
    );
    const res = await POST(req, makeParams());
    expect(res.status).toBe(401);
  });

  it("returns 401 when the token authorizes a different portfolio (no ownership)", async () => {
    verifyManageLinkMock.mockResolvedValue({
      portfolioId: "pf_other",
      email: "x@y.com",
      purpose: "MANAGE",
      linkId: "lnk_1",
    });
    const req = makeReq(
      `https://example.com/api/portfolio/${PORTFOLIO_ID}/checkout?token=${TOKEN}`,
    );
    const res = await POST(req, makeParams());
    expect(res.status).toBe(401);
  });

  it("returns 503 when STRIPE_PORTFOLIO_PRICE_ID is not configured", async () => {
    delete process.env.STRIPE_PORTFOLIO_PRICE_ID;
    verifyManageLinkMock.mockResolvedValue({
      portfolioId: PORTFOLIO_ID,
      email: "a@b.com",
      purpose: "MANAGE",
      linkId: "lnk_1",
    });
    const req = makeReq(
      `https://example.com/api/portfolio/${PORTFOLIO_ID}/checkout?token=${TOKEN}`,
    );
    const res = await POST(req, makeParams());
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.error).toMatch(/temporarily unavailable/i);
  });

  it("returns 404 when the portfolio does not exist", async () => {
    verifyManageLinkMock.mockResolvedValue({
      portfolioId: PORTFOLIO_ID,
      email: "a@b.com",
      purpose: "MANAGE",
      linkId: "lnk_1",
    });
    portfolioFindUniqueMock.mockResolvedValue(null);
    const req = makeReq(
      `https://example.com/api/portfolio/${PORTFOLIO_ID}/checkout?token=${TOKEN}`,
    );
    const res = await POST(req, makeParams());
    expect(res.status).toBe(404);
  });

  it("returns 404 when the portfolio is DELETED", async () => {
    verifyManageLinkMock.mockResolvedValue({
      portfolioId: PORTFOLIO_ID,
      email: "a@b.com",
      purpose: "MANAGE",
      linkId: "lnk_1",
    });
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: "a@b.com",
      status: "DELETED",
    });
    const req = makeReq(
      `https://example.com/api/portfolio/${PORTFOLIO_ID}/checkout?token=${TOKEN}`,
    );
    const res = await POST(req, makeParams());
    expect(res.status).toBe(404);
  });

  it("returns 409 when the portfolio is already PAID (idempotency)", async () => {
    verifyManageLinkMock.mockResolvedValue({
      portfolioId: PORTFOLIO_ID,
      email: "a@b.com",
      purpose: "MANAGE",
      linkId: "lnk_1",
    });
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: "a@b.com",
      status: "PAID",
    });
    const req = makeReq(
      `https://example.com/api/portfolio/${PORTFOLIO_ID}/checkout?token=${TOKEN}`,
    );
    const res = await POST(req, makeParams());
    expect(res.status).toBe(409);
    // Critical: do NOT create a Stripe session for an already-paid portfolio.
    expect(createCheckoutMock).not.toHaveBeenCalled();
  });

  it("creates a Stripe Checkout session and returns the URL for a LIVE_TRIAL portfolio", async () => {
    verifyManageLinkMock.mockResolvedValue({
      portfolioId: PORTFOLIO_ID,
      email: "a@b.com",
      purpose: "MANAGE",
      linkId: "lnk_1",
    });
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: "a@b.com",
      status: "LIVE_TRIAL",
    });
    createCheckoutMock.mockResolvedValue({
      id: "cs_test_1",
      url: "https://checkout.stripe.com/c/cs_test_1",
    });
    portfolioUpdateMock.mockResolvedValue({});

    const req = makeReq(
      `https://example.com/api/portfolio/${PORTFOLIO_ID}/checkout?token=${TOKEN}`,
    );
    const res = await POST(req, makeParams());

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.checkoutUrl).toBe("https://checkout.stripe.com/c/cs_test_1");

    // The session payload carries trusted identifiers and the right price.
    expect(createCheckoutMock).toHaveBeenCalledTimes(1);
    const sessionArgs = createCheckoutMock.mock.calls[0][0] as {
      mode: string;
      line_items: { price: string; quantity: number }[];
      client_reference_id: string;
      metadata: { portfolioId: string; kind: string };
      payment_intent_data: { metadata: { portfolioId: string; kind: string } };
      success_url: string;
      cancel_url: string;
      customer_email: string;
    };
    expect(sessionArgs.mode).toBe("payment");
    expect(sessionArgs.line_items).toEqual([
      { price: "price_test_50", quantity: 1 },
    ]);
    expect(sessionArgs.client_reference_id).toBe(PORTFOLIO_ID);
    expect(sessionArgs.metadata).toEqual({
      portfolioId: PORTFOLIO_ID,
      kind: "portfolio",
    });
    expect(sessionArgs.payment_intent_data.metadata).toEqual({
      portfolioId: PORTFOLIO_ID,
      kind: "portfolio",
    });
    expect(sessionArgs.customer_email).toBe("a@b.com");

    // The session id is persisted so the webhook can re-verify it.
    expect(portfolioUpdateMock).toHaveBeenCalledWith({
      where: { id: PORTFOLIO_ID },
      data: { stripeCheckoutSessionId: "cs_test_1" },
    });
  });

  it("returns 500 when Stripe returns a session with no URL", async () => {
    verifyManageLinkMock.mockResolvedValue({
      portfolioId: PORTFOLIO_ID,
      email: "a@b.com",
      purpose: "MANAGE",
      linkId: "lnk_1",
    });
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: "a@b.com",
      status: "LIVE_TRIAL",
    });
    createCheckoutMock.mockResolvedValue({ id: "cs_test_2", url: null });

    const req = makeReq(
      `https://example.com/api/portfolio/${PORTFOLIO_ID}/checkout?token=${TOKEN}`,
    );
    const res = await POST(req, makeParams());
    expect(res.status).toBe(500);
    // Don't persist a half-built session id when Stripe returned no URL.
    expect(portfolioUpdateMock).not.toHaveBeenCalled();
  });

  it("returns 429 when the rate limit is exceeded", async () => {
    // Re-import the route with rate-limit returning not-allowed for this test.
    vi.resetModules();
    vi.doMock("@/lib/rate-limit", () => ({
      getClientIp: () => "127.0.0.1",
      checkRateLimit: async () => ({ allowed: false }),
    }));
    vi.doMock("@/lib/portfolio/magic-link", () => ({
      verifyManageLink: verifyManageLinkMock,
      buildStatusUrl: buildStatusUrlMock,
    }));
    vi.doMock("@/lib/prisma", () => ({
      prisma: {
        portfolio: {
          findUnique: portfolioFindUniqueMock,
          update: portfolioUpdateMock,
        },
      },
    }));
    vi.doMock("@/lib/stripe", () => ({
      getStripe: () => ({
        checkout: { sessions: { create: createCheckoutMock } },
      }),
    }));

    const { POST: PostLimited } = await import(
      "@/app/api/portfolio/[id]/checkout/route"
    );

    const req = makeReq(
      `https://example.com/api/portfolio/${PORTFOLIO_ID}/checkout?token=${TOKEN}`,
    );
    const res = await PostLimited(req, makeParams());
    expect(res.status).toBe(429);

    vi.resetModules();
  });
});
