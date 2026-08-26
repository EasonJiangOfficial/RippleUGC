/**
 * Tests for POST /api/portfolio/[id]/keep — the email-confirmation relay
 * triggered from the deployed static portfolio's "Keep this site live" button.
 *
 * The deployed portfolio is a PUBLIC static site, so we cannot carry a
 * magic-link token in its HTML. This endpoint instead verifies the submitted
 * email matches the portfolio's stored email, grants the portfolio permanently
 * for FREE, and mints a fresh MANAGE magic-link for the return URL.
 *
 * There is no payment here since 2026-08-08 — the portfolio is included on
 * every plan. The prisma mock below deliberately exposes NO `user` delegate:
 * if anyone re-introduces a plan lookup (charging a FREE or PRO creator again),
 * these tests crash rather than pass.
 *
 * Coverage:
 *   - Malformed portfolio id              → 401 (generic, enumeration-safe)
 *   - Missing / non-JSON email body       → 401 (generic)
 *   - Missing / DELETED portfolio         → 401 (generic, enumeration-safe)
 *   - Wrong email (case-insensitive)      → 401 (generic, enumeration-safe)
 *   - Already permanent                   → 409
 *   - Happy path (LIVE_TRIAL, TAKEN_DOWN) → 200 + granted + statusUrl, and
 *                                            never writes paidAt
 *   - PENDING / GENERATING / FAILED       → 409, no grant, no magic link
 *   - Per-IP and per-portfolio limits     → 429
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const portfolioFindUniqueMock = vi.fn();
const grantFreePortfolioMock = vi.fn();
const limitIpMock = vi.fn();
const limitPortfolioMock = vi.fn();

vi.mock("@/lib/portfolio/magic-link", () => ({
  verifyManageLink: (t: string) => verifyManageLinkMock(t),
}));

// No `user` delegate on purpose — see the file header.
vi.mock("@/lib/prisma", () => ({
  prisma: {
    portfolio: { findUnique: (args: unknown) => portfolioFindUniqueMock(args) },
  },
}));

vi.mock("@/lib/portfolio/grant-free", () => ({
  grantFreePortfolio: (id: string) => grantFreePortfolioMock(id),
}));

vi.mock("@/lib/rate-limit", () => ({ getClientIp: () => "127.0.0.1" }));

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
    grantFreePortfolioMock.mockResolvedValue({
      granted: true,
      alreadyPermanent: false,
      restored: false,
    });
    createMagicLinkMock.mockResolvedValue({
      rawToken: "tok_raw_xyz",
      id: "lnk_1",
      expiresAt: new Date(),
    });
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
    const res = await POST(makeReq({}), makeParams());
    expect(res.status).toBe(401);
    expect(grantFreePortfolioMock).not.toHaveBeenCalled();
  });

  it("returns 401 (generic) when the body is not JSON", async () => {
    const res = await POST(makeReqRaw("not-json"), makeParams());
    expect(res.status).toBe(401);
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

  it("returns 409 when the portfolio is already permanent", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "PAID",
    });
    const res = await POST(makeReq({ email: STORED_EMAIL }), makeParams());
    expect(res.status).toBe(409);
    const json = await res.json();
    // No price, no payment language.
    expect(json.error).not.toMatch(/\$|pay|paid|checkout/i);
    expect(grantFreePortfolioMock).not.toHaveBeenCalled();
  });

  it("returns 401 (generic) when the email does not match the portfolio", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "LIVE_TRIAL",
    });
    const res = await POST(makeReq({ email: "wrong@example.com" }), makeParams());
    expect(res.status).toBe(401);
    expect(grantFreePortfolioMock).not.toHaveBeenCalled();
    expect(createMagicLinkMock).not.toHaveBeenCalled();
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
    await expect(res.json()).resolves.toMatchObject({ granted: true });
  });

  it("grants the portfolio for free on a valid email, with no plan lookup", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "LIVE_TRIAL",
    });

    const res = await POST(makeReq({ email: STORED_EMAIL }), makeParams());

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
    expect(json).toMatchObject({ granted: true, restored: false });
    expect(json.statusUrl).toContain("tok_raw_xyz");
    // No Stripe URL of any kind comes back.
    expect(JSON.stringify(json)).not.toContain("checkout.stripe.com");

    // The grant is delegated to the one shared writer, which never sets paidAt.
    expect(grantFreePortfolioMock).toHaveBeenCalledWith(PORTFOLIO_ID);

    expect(createMagicLinkMock).toHaveBeenCalledWith({
      portfolioId: PORTFOLIO_ID,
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
    "returns 409 (not ready) when the portfolio is %s",
    async (status) => {
      portfolioFindUniqueMock.mockResolvedValue({
        id: PORTFOLIO_ID,
        email: STORED_EMAIL,
        status,
      });
      const res = await POST(makeReq({ email: STORED_EMAIL }), makeParams());
      expect(res.status).toBe(409);
      expect(grantFreePortfolioMock).not.toHaveBeenCalled();
      expect(createMagicLinkMock).not.toHaveBeenCalled();
    },
  );

  it("restores a TAKEN_DOWN portfolio and reports it", async () => {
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
    await expect(res.json()).resolves.toMatchObject({ granted: true, restored: true });
  });

  it("returns 401 (generic) when the row vanished in the write race", async () => {
    portfolioFindUniqueMock.mockResolvedValue({
      id: PORTFOLIO_ID,
      email: STORED_EMAIL,
      status: "LIVE_TRIAL",
    });
    grantFreePortfolioMock.mockResolvedValue({ granted: false, reason: "not-found" });
    const res = await POST(makeReq({ email: STORED_EMAIL }), makeParams());
    expect(res.status).toBe(401);
    expect(createMagicLinkMock).not.toHaveBeenCalled();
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
