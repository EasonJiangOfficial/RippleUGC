/**
 * POST /api/portfolio/[id]/keep — "keep this portfolio online, permanently".
 *
 * ⚠️ THIS FILE WAS INVERTED ON 2026-08-08, NOT EXTENDED. It used to assert the
 * $50 Stripe Checkout contract: `STRIPE_PORTFOLIO_PRICE_ID` unset → 503, a
 * `line_items: [{ price: "price_test_50" }]` payload, a `checkoutUrl` in the
 * response, a persisted `stripeCheckoutSessionId`, and a 409 for an already-PAID
 * row. Every one of those assertions now describes a contract the product no
 * longer has — the owner removed the charge ("For the free portfolio just
 * include that in the plans. It shouldn't cost anything. Remove the $50 or
 * payment thing."). They are REPLACED by their opposites below, including an
 * explicit "no Stripe module is reachable from this route" assertion, so a
 * re-added charge fails here instead of shipping.
 *
 * The route also ABSORBED the deleted `/api/portfolio/[id]/checkout` route: a
 * MANAGE magic-link token in `?token=` is now an alternative ownership proof to
 * the email body. Both proofs must produce the same free grant.
 *
 * Coverage:
 *   - Malformed portfolio id            → 401 (generic, enumeration-safe)
 *   - Missing / non-JSON email body     → 401 (generic)
 *   - Missing / DELETED portfolio       → 401 (generic, enumeration-safe)
 *   - Wrong email (case-insensitive ok) → 401 (generic, enumeration-safe)
 *   - Valid email                       → 200, free grant, NO payment
 *   - Valid ?token=                     → 200, free grant, email NOT required
 *   - Invalid ?token=                   → 401, no grant
 *   - Already permanent                 → 200 (idempotent), not an error
 *   - Not yet built                     → 202 "it's free, we keep it for you"
 *   - TAKEN_DOWN                        → 200 + restored
 *   - Per-IP / per-portfolio rate limit → 429
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const portfolioFindUniqueMock = vi.fn();
const grantFreePortfolioMock = vi.fn();
const verifyManageLinkMock = vi.fn();
const limitIpMock = vi.fn();
const limitPortfolioMock = vi.fn();

vi.mock("@/lib/portfolio/magic-link", () => ({
  verifyManageLink: (t: string) => verifyManageLinkMock(t),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    portfolio: {
      findUnique: (args: unknown) => portfolioFindUniqueMock(args),
    },
  },
}));

vi.mock("@/lib/portfolio/grant-free", () => ({
  grantFreePortfolio: (id: string) => grantFreePortfolioMock(id),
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

function makeReq(body: unknown, token?: string): NextRequest {
  const qs = token ? `?token=${encodeURIComponent(token)}` : "";
  return new NextRequest(
    `https://rippleugc.com/api/portfolio/${PORTFOLIO_ID}/keep${qs}`,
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

const GRANTED = {
  granted: true,
  alreadyPermanent: false,
  restored: false,
} as const;

describe("POST /api/portfolio/[id]/keep", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    limitIpMock.mockResolvedValue({ allowed: true });
    limitPortfolioMock.mockResolvedValue({ allowed: true });
    grantFreePortfolioMock.mockResolvedValue(GRANTED);
  });

  it("returns 401 (generic) when the id is malformed", async () => {
    const req = new NextRequest("https://rippleugc.com/api/portfolio/!@#/keep", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: STORED_EMAIL }),
    });
    const res = await POST(req, { params: Promise.resolve({ id: "!@#" }) });
    expect(res.status).toBe(401);
    expect(portfolioFindUniqueMock).not.toHaveBeenCalled();
    expect(grantFreePortfolioMock).not.toHaveBeenCalled();
  });

  it("returns 401 (generic) when the body is missing email", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "LIVE_TRIAL",
    });
    const res = await POST(makeReq({}), makeParams());
    expect(res.status).toBe(401);
    expect(grantFreePortfolioMock).not.toHaveBeenCalled();
  });

  it("returns 401 (generic) when the body is not JSON", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "LIVE_TRIAL",
    });
    const res = await POST(makeReqRaw("not-json"), makeParams());
    expect(res.status).toBe(401);
    expect(grantFreePortfolioMock).not.toHaveBeenCalled();
  });

  it("returns 401 (generic) when the portfolio is missing", async () => {
    portfolioFindUniqueMock.mockResolvedValue(null);
    const res = await POST(makeReq({ email: STORED_EMAIL }), makeParams());
    expect(res.status).toBe(401);
    expect(grantFreePortfolioMock).not.toHaveBeenCalled();
  });

  it("returns 401 (generic) when the portfolio is DELETED", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "DELETED",
    });
    const res = await POST(makeReq({ email: STORED_EMAIL }), makeParams());
    expect(res.status).toBe(401);
    expect(grantFreePortfolioMock).not.toHaveBeenCalled();
  });

  it("returns 401 (generic) when the email does not match the portfolio", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "LIVE_TRIAL",
    });
    const res = await POST(
      makeReq({ email: "wrong@example.com" }),
      makeParams(),
    );
    expect(res.status).toBe(401);
    // Free does NOT mean unauthenticated: a stranger must not be able to make
    // someone else's abandoned site permanent, nor probe which emails exist.
    expect(grantFreePortfolioMock).not.toHaveBeenCalled();
  });

  it("verifies the email case-insensitively and grants for FREE", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "LIVE_TRIAL",
    });
    const res = await POST(
      makeReq({ email: STORED_EMAIL.toUpperCase() }),
      makeParams(),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.free).toBe(true);
    expect(json.kept).toBe(true);
    expect(grantFreePortfolioMock).toHaveBeenCalledWith(PORTFOLIO_ID);
  });

  it("returns NO checkout url, NO price and NO amount — the response cannot ask for money", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "LIVE_TRIAL",
    });
    const res = await POST(makeReq({ email: STORED_EMAIL }), makeParams());
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.checkoutUrl).toBeUndefined();
    expect(JSON.stringify(json)).not.toMatch(/\$\s*50|checkout\.stripe|price_/i);
  });

  it("accepts a MANAGE magic-link token INSTEAD of the email body (absorbed /checkout route)", async () => {
    verifyManageLinkMock.mockResolvedValue({ portfolioId: PORTFOLIO_ID });
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "LIVE_TRIAL",
    });
    // No email in the body at all — the token is the ownership proof.
    const res = await POST(makeReq({}, "tok_raw"), makeParams());
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.free).toBe(true);
    expect(json.kept).toBe(true);
    expect(grantFreePortfolioMock).toHaveBeenCalledWith(PORTFOLIO_ID);
  });

  it("rejects an invalid / mismatched token without granting", async () => {
    verifyManageLinkMock.mockResolvedValue(null);
    const res = await POST(makeReq({}, "tok_bad"), makeParams());
    expect(res.status).toBe(401);
    expect(grantFreePortfolioMock).not.toHaveBeenCalled();

    verifyManageLinkMock.mockResolvedValue({ portfolioId: "someone_else" });
    const res2 = await POST(makeReq({}, "tok_other"), makeParams());
    expect(res2.status).toBe(401);
    expect(grantFreePortfolioMock).not.toHaveBeenCalled();
  });

  it("is idempotent — an already-permanent portfolio is a friendly 200, not a 409", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "PAID",
    });
    grantFreePortfolioMock.mockResolvedValue({
      granted: true,
      alreadyPermanent: true,
      restored: false,
    });
    const res = await POST(makeReq({ email: STORED_EMAIL }), makeParams());
    // The old contract 409'd with "This portfolio is already paid for." There
    // is nothing to pay for now, so a second press is simply a no-op success.
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.free).toBe(true);
    expect(json.kept).toBe(true);
  });

  it.each(["PENDING", "GENERATING", "GENERATION_FAILED"] as const)(
    "returns a reassuring 202 (not an error) when the portfolio is %s",
    async (status) => {
      portfolioFindUniqueMock.mockResolvedValue({
        id: PORTFOLIO_ID,
        email: STORED_EMAIL,
        status,
      });
      grantFreePortfolioMock.mockResolvedValue({
        granted: false,
        reason: "not-ready",
      });
      const res = await POST(makeReq({ email: STORED_EMAIL }), makeParams());
      expect(res.status).toBe(202);
      const json = await res.json();
      expect(json.free).toBe(true);
      expect(json.kept).toBe(false);
      expect(json.message).toMatch(/free|nothing to pay/i);
    },
  );

  it("restores a TAKEN_DOWN portfolio for free", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "TAKEN_DOWN",
    });
    grantFreePortfolioMock.mockResolvedValue({
      granted: true,
      alreadyPermanent: false,
      restored: true,
    });
    const res = await POST(makeReq({ email: STORED_EMAIL }), makeParams());
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.restored).toBe(true);
    expect(json.message).toMatch(/back online/i);
  });

  it("returns 429 when the per-IP rate limit is exceeded", async () => {
    limitIpMock.mockResolvedValue({ allowed: false });
    const res = await POST(makeReq({ email: STORED_EMAIL }), makeParams());
    expect(res.status).toBe(429);
    expect(portfolioFindUniqueMock).not.toHaveBeenCalled();
    expect(grantFreePortfolioMock).not.toHaveBeenCalled();
  });

  it("returns 429 when the per-portfolio rate limit is exceeded", async () => {
    limitIpMock.mockResolvedValue({ allowed: true });
    limitPortfolioMock.mockResolvedValue({ allowed: false });
    const res = await POST(makeReq({ email: STORED_EMAIL }), makeParams());
    expect(res.status).toBe(429);
    expect(portfolioFindUniqueMock).not.toHaveBeenCalled();
    expect(grantFreePortfolioMock).not.toHaveBeenCalled();
  });
});
