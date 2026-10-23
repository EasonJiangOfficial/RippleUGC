import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { sessionMock, prismaMock, createMagicLinkMock } = vi.hoisted(() => ({
  sessionMock: vi.fn(),
  prismaMock: {
    portfolio: { findFirst: vi.fn() },
    user: { findUnique: vi.fn() },
  },
  createMagicLinkMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: sessionMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/portfolio/magic-link", () => ({ createMagicLink: createMagicLinkMock }));

import { GET, POST } from "@/app/api/portfolio/mine/route";

beforeEach(() => {
  vi.clearAllMocks();
  sessionMock.mockResolvedValue({ userId: "u1", error: null });
  prismaMock.user.findUnique.mockResolvedValue({ email: "Jane@X.com" });
});

describe("GET /api/portfolio/mine", () => {
  it("returns { portfolio: null } when the creator has no portfolio", async () => {
    prismaMock.portfolio.findFirst.mockResolvedValue(null);
    const res = await GET();
    expect(await res.json()).toEqual({ portfolio: null });
    // matched on the lowercased account email
    expect(prismaMock.portfolio.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ email: "jane@x.com" }) }),
    );
  });

  it("summarizes a LIVE portfolio with its subdomain URL", async () => {
    prismaMock.portfolio.findFirst.mockResolvedValue({
      id: "p1",
      slug: "jane",
      status: "LIVE_TRIAL",
      subdomain: "jane.rippleugc.com",
      customDomain: null,
      customDomainVerified: false,
      vercelDeploymentUrl: null,
      regenerationCount: 1,
      regenLimit: 5,
      paidAt: null,
      trialEndsAt: new Date("2026-07-01T00:00:00.000Z"),
    });
    const { portfolio } = await (await GET()).json();
    expect(portfolio.isLive).toBe(true);
    expect(portfolio.liveUrl).toBe("https://jane.rippleugc.com");
    expect(portfolio.regenerationCount).toBe(1);
    expect(portfolio.regenLimit).toBe(5);
    expect(portfolio.paid).toBe(false);
  });

  it("prefers a VERIFIED custom domain over the subdomain", async () => {
    prismaMock.portfolio.findFirst.mockResolvedValue({
      id: "p1", slug: "jane", status: "PAID",
      subdomain: "jane.rippleugc.com",
      customDomain: "janedoe.com", customDomainVerified: true,
      vercelDeploymentUrl: null, regenerationCount: 0, regenLimit: 5,
      paidAt: new Date(), trialEndsAt: null,
    });
    const { portfolio } = await (await GET()).json();
    expect(portfolio.liveUrl).toBe("https://janedoe.com");
    expect(portfolio.paid).toBe(true);
  });

  it("hides the live URL until the site is deployed", async () => {
    prismaMock.portfolio.findFirst.mockResolvedValue({
      id: "p1", slug: "jane", status: "GENERATING",
      subdomain: "jane.rippleugc.com", customDomain: null, customDomainVerified: false,
      vercelDeploymentUrl: null, regenerationCount: 0, regenLimit: 5, paidAt: null, trialEndsAt: null,
    });
    const { portfolio } = await (await GET()).json();
    expect(portfolio.isLive).toBe(false);
    expect(portfolio.liveUrl).toBeNull();
  });
});

describe("POST /api/portfolio/mine (mint MANAGE link)", () => {
  it("404s when the creator has no portfolio", async () => {
    prismaMock.portfolio.findFirst.mockResolvedValue(null);
    const res = await POST(new NextRequest("http://localhost/api/portfolio/mine", { method: "POST" }));
    expect(res.status).toBe(404);
    expect(createMagicLinkMock).not.toHaveBeenCalled();
  });

  it("mints a MANAGE link and returns absolute edit + status URLs with the token", async () => {
    prismaMock.portfolio.findFirst.mockResolvedValue({ id: "p1", slug: "jane" });
    createMagicLinkMock.mockResolvedValue({ rawToken: "deadbeef", id: "ml1", expiresAt: new Date() });

    const { editUrl, statusUrl } = await (await POST(new NextRequest("http://localhost/api/portfolio/mine", { method: "POST" }))).json();
    expect(createMagicLinkMock).toHaveBeenCalledWith({
      portfolioId: "p1",
      email: "jane@x.com",
      purpose: "MANAGE",
    });
    expect(editUrl).toBe(`${process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL ?? "https://www.rippleugc.com"}/portfolio-maker/edit?id=p1&token=deadbeef`);
    expect(statusUrl).toBe(`${process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL ?? "https://www.rippleugc.com"}/portfolio-maker/status?token=deadbeef`);
  });
});
