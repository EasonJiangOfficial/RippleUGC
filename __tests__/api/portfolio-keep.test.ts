/**
 * Tests for POST /api/portfolio/[id]/keep — the email-confirmation relay
 * triggered from the deployed static portfolio's "Keep this site live"
 * button.
 *
 * The deployed portfolio is a PUBLIC static site, so we cannot carry a
 * magic-link token in its HTML. This endpoint instead verifies the
 * submitted email matches the portfolio's stored email, mints a fresh
 * MANAGE magic-link for the return URLs, and creates a Stripe Checkout
 * session.
 *
 * Coverage:
 *   - Malformed portfolio id              → 401 (generic, enumeration-safe)
 *   - Missing email body                  → 401 (generic)
 *   - Missing STRIPE_PORTFOLIO_PRICE_ID   → 503
 *   - Missing / DELETED portfolio         → 401 (generic, enumeration-safe)
 *   - Wrong email (case-insensitive)      → 401 (generic, enumeration-safe)
 *   - Already PAID                        → 409
 *   - Happy path                          → 200 + checkoutUrl + persisted
 *                                            session id + Stripe payload
 *                                            carries client_reference_id
 *                                            and metadata.kind="portfolio"
 *   - Stripe.url missing                  → 500, does NOT persist session id
 *   - Per-IP rate limit                   → 429
 *   - Per-portfolio rate limit            → 429
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const portfolioFindUniqueMock = vi.fn();
const portfolioUpdateMock = vi.fn();
const createCheckoutMock = vi.fn();
const isPortfolioFreeForEmailMock = vi.fn();
const limitIpMock = vi.fn();
const limitPortfolioMock = vi.fn();
const createMagicLinkMock = vi.fn();
const buildStatusUrlMock = vi.fn(
  (t: string) => `https://rippleugc.com/portfolio-maker/status?token=${t}`,
);

vi.mock("@/lib/portfolio/magic-link", () => ({
  createMagicLink: (args: unknown) => createMagicLinkMock(args),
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
}));

vi.mock("@/lib/portfolio/rate-limit", () => ({
  limitKeepLiveByIp: (ip: string) => limitIpMock(ip),
  limitKeepLiveByPortfolio: (id: string) => limitPortfolioMock(id),
}));

import { POST } from "@/app/api/portfolio/[id]/keep/route";

const PORTFOLIO_ID = "pf_abc123def";
const STORED_EMAIL = "ava@example.com";

function makeParams() {
  return { params: Promise.resolve({ id: PORTFOLIO_ID }) };
}

function makeReq(body: unknown): NextRequest {
  return new NextRequest(
    `https://rippleugc.com/api/portfolio/${PORTFOLIO_ID}/keep`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

function makeReqRaw(body: string | null): NextRequest {
  return new NextRequest(
    `https://rippleugc.com/api/portfolio/${PORTFOLIO_ID}/keep`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body ?? undefined,
    },
  );
}

describe("POST /api/portfolio/[id]/keep", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_PORTFOLIO_PRICE_ID = "price_test_50";
    // Default: both limits allow.
    limitIpMock.mockResolvedValue({ allowed: true });
    limitPortfolioMock.mockResolvedValue({ allowed: true });
    // Default: not a free-plan owner → the paying flow these tests exercise.
    isPortfolioFreeForEmailMock.mockResolvedValue(false);
  });

  it("returns 401 (generic) when the id is malformed", async () => {
    const req = new NextRequest("https://rippleugc.com/api/portfolio/!@#/keep", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: STORED_EMAIL }),
    });
    const res = await POST(req, {
      params: Promise.resolve({ id: "!@#" }),
    });
    expect(res.status).toBe(401);
    expect(portfolioFindUniqueMock).not.toHaveBeenCalled();
  });

  it("returns 401 (generic) when the body is missing email", async () => {
    const req = makeReq({});
    const res = await POST(req, makeParams());
    expect(res.status).toBe(401);
    expect(portfolioFindUniqueMock).not.toHaveBeenCalled();
  });

  it("returns 401 (generic) when the body is not JSON", async () => {
    const req = makeReqRaw("not-json");
    const res = await POST(req, makeParams());
    expect(res.status).toBe(401);
  });

  it("returns 503 when STRIPE_PORTFOLIO_PRICE_ID is unset", async () => {
    delete process.env.STRIPE_PORTFOLIO_PRICE_ID;
    const req = makeReq({ email: STORED_EMAIL });
    const res = await POST(req, makeParams());
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.error).toMatch(/temporarily unavailable/i);
  });

  it("returns 401 (generic) when the portfolio is missing", async () => {
    portfolioFindUniqueMock.mockResolvedValue(null);
    const req = makeReq({ email: STORED_EMAIL });
    const res = await POST(req, makeParams());
    expect(res.status).toBe(401);
    expect(createCheckoutMock).not.toHaveBeenCalled();
  });

  it("returns 401 (generic) when the portfolio is DELETED", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "DELETED",
    });
    const req = makeReq({ email: STORED_EMAIL });
    const res = await POST(req, makeParams());
    expect(res.status).toBe(401);
    expect(createCheckoutMock).not.toHaveBeenCalled();
  });

  it("returns 409 when the portfolio is already PAID", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "PAID",
    });
    const req = makeReq({ email: STORED_EMAIL });
    const res = await POST(req, makeParams());
    expect(res.status).toBe(409);
    expect(createCheckoutMock).not.toHaveBeenCalled();
  });

  it("returns 401 (generic) when the email does not match the portfolio", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "LIVE_TRIAL",
    });
    const req = makeReq({ email: "wrong@example.com" });
    const res = await POST(req, makeParams());
    expect(res.status).toBe(401);
    expect(createCheckoutMock).not.toHaveBeenCalled();
    expect(createMagicLinkMock).not.toHaveBeenCalled();
  });

  it("verifies the email case-insensitively", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "LIVE_TRIAL",
    });
    createMagicLinkMock.mockResolvedValue({
      rawToken: "tok_raw_1",
      id: "lnk_1",
      expiresAt: new Date(),
    });
    createCheckoutMock.mockResolvedValue({
      id: "cs_test_1",
      url: "https://checkout.stripe.com/c/cs_test_1",
    });
    portfolioUpdateMock.mockResolvedValue({});

    const req = makeReq({ email: STORED_EMAIL.toUpperCase() });
    const res = await POST(req, makeParams());
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.checkoutUrl).toBe("https://checkout.stripe.com/c/cs_test_1");
  });

  it("creates a Stripe Checkout session on a valid email for a LIVE_TRIAL portfolio", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "LIVE_TRIAL",
    });
    createMagicLinkMock.mockResolvedValue({
      rawToken: "tok_raw_xyz",
      id: "lnk_1",
      expiresAt: new Date(),
    });
    createCheckoutMock.mockResolvedValue({
      id: "cs_test_2",
      url: "https://checkout.stripe.com/c/cs_test_2",
    });
    portfolioUpdateMock.mockResolvedValue({});

    const req = makeReq({ email: STORED_EMAIL });
    const res = await POST(req, makeParams());

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.checkoutUrl).toBe("https://checkout.stripe.com/c/cs_test_2");

    // Stripe session payload carries trusted identifiers.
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
    expect(sessionArgs.customer_email).toBe(STORED_EMAIL);
    expect(sessionArgs.success_url).toContain("tok_raw_xyz");
    expect(sessionArgs.cancel_url).toContain("tok_raw_xyz");

    // Session id persisted so the webhook can re-verify it.
    expect(portfolioUpdateMock).toHaveBeenCalledWith({
      where: { id: PORTFOLIO_ID },
      data: { stripeCheckoutSessionId: "cs_test_2" },
    });

    // A fresh MANAGE link was minted for the return URLs.
    expect(createMagicLinkMock).toHaveBeenCalledTimes(1);
    expect(createMagicLinkMock).toHaveBeenCalledWith({
      portfolioId: PORTFOLIO_ID,
      email: STORED_EMAIL,
      purpose: "MANAGE",
    });
  });

  it.each(["PENDING", "GENERATING", "GENERATION_FAILED"] as const)(
    "returns 409 (not-payable) when the portfolio is %s",
    async (status) => {
      portfolioFindUniqueMock.mockResolvedValue({
        id: PORTFOLIO_ID,
        email: STORED_EMAIL,
        status,
      });
      const req = makeReq({ email: STORED_EMAIL });
      const res = await POST(req, makeParams());
      expect(res.status).toBe(409);
      // No Stripe session or magic link is minted for a portfolio that
      // isn't actually live yet — protects against a paid-but-never-built site.
      expect(createCheckoutMock).not.toHaveBeenCalled();
      expect(createMagicLinkMock).not.toHaveBeenCalled();
    },
  );

  it("also works for a TAKEN_DOWN portfolio (restoration flow)", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "TAKEN_DOWN",
    });
    createMagicLinkMock.mockResolvedValue({
      rawToken: "tok_raw_3",
      id: "lnk_2",
      expiresAt: new Date(),
    });
    createCheckoutMock.mockResolvedValue({
      id: "cs_test_3",
      url: "https://checkout.stripe.com/c/cs_test_3",
    });
    portfolioUpdateMock.mockResolvedValue({});

    const req = makeReq({ email: STORED_EMAIL });
    const res = await POST(req, makeParams());
    expect(res.status).toBe(200);
  });

  it("returns 500 when Stripe returns a session with no URL (does not persist session id)", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "LIVE_TRIAL",
    });
    createMagicLinkMock.mockResolvedValue({
      rawToken: "tok_raw_4",
      id: "lnk_3",
      expiresAt: new Date(),
    });
    createCheckoutMock.mockResolvedValue({ id: "cs_test_4", url: null });

    const req = makeReq({ email: STORED_EMAIL });
    const res = await POST(req, makeParams());
    expect(res.status).toBe(500);
    expect(portfolioUpdateMock).not.toHaveBeenCalled();
  });

  it("returns 429 when the per-IP rate limit is exceeded", async () => {
    limitIpMock.mockResolvedValue({ allowed: false });
    const req = makeReq({ email: STORED_EMAIL });
    const res = await POST(req, makeParams());
    expect(res.status).toBe(429);
    // No DB / Stripe work at all on a rate-limited request.
    expect(portfolioFindUniqueMock).not.toHaveBeenCalled();
    expect(createCheckoutMock).not.toHaveBeenCalled();
  });

  it("returns 429 when the per-portfolio rate limit is exceeded", async () => {
    limitIpMock.mockResolvedValue({ allowed: true });
    limitPortfolioMock.mockResolvedValue({ allowed: false });
    const req = makeReq({ email: STORED_EMAIL });
    const res = await POST(req, makeParams());
    expect(res.status).toBe(429);
    expect(portfolioFindUniqueMock).not.toHaveBeenCalled();
    expect(createCheckoutMock).not.toHaveBeenCalled();
  });
});
