import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindFirst = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: { portfolio: { findFirst: (a: unknown) => mockFindFirst(a) } },
}));

import {
  portfolioLiveUrl,
  resolveMemberPortfolioUrl,
} from "@/lib/community/creator-info";

describe("portfolioLiveUrl", () => {
  it("prefers a VERIFIED custom domain over everything", () => {
    expect(
      portfolioLiveUrl({
        status: "PAID",
        customDomain: "jane.com",
        customDomainVerified: true,
        subdomain: "jane.rippleugc.com",
        vercelDeploymentUrl: "https://x.vercel.app",
      }),
    ).toBe("https://jane.com");
  });

  it("ignores an UNVERIFIED custom domain and falls to the subdomain", () => {
    expect(
      portfolioLiveUrl({
        status: "PAID",
        customDomain: "jane.com",
        customDomainVerified: false,
        subdomain: "jane.rippleugc.com",
        vercelDeploymentUrl: null,
      }),
    ).toBe("https://jane.rippleugc.com");
  });

  it("falls back to the vercel deployment url", () => {
    expect(
      portfolioLiveUrl({
        status: "LIVE_TRIAL",
        customDomain: null,
        customDomainVerified: false,
        subdomain: null,
        vercelDeploymentUrl: "https://x.vercel.app",
      }),
    ).toBe("https://x.vercel.app");
  });

  it("returns null when nothing is deployed", () => {
    expect(
      portfolioLiveUrl({
        status: "PENDING",
        customDomain: null,
        customDomainVerified: false,
        subdomain: null,
        vercelDeploymentUrl: null,
      }),
    ).toBeNull();
  });
});

describe("resolveMemberPortfolioUrl", () => {
  beforeEach(() => vi.clearAllMocks());

  it("queries by userId OR lowercased email, live statuses only, most-recent", async () => {
    mockFindFirst.mockResolvedValue({
      status: "PAID",
      subdomain: "jane.rippleugc.com",
      customDomain: null,
      customDomainVerified: false,
      vercelDeploymentUrl: null,
    });
    const url = await resolveMemberPortfolioUrl({ id: "u1", email: "Jane@X.com" });
    expect(url).toBe("https://jane.rippleugc.com");
    const arg = mockFindFirst.mock.calls[0][0];
    expect(arg.where.OR).toEqual([{ userId: "u1" }, { email: "jane@x.com" }]);
    expect(arg.where.status).toEqual({ in: ["LIVE_TRIAL", "PAID"] });
    expect(arg.orderBy).toEqual({ createdAt: "desc" });
  });

  it("omits the email clause when the member has no email", async () => {
    mockFindFirst.mockResolvedValue(null);
    await resolveMemberPortfolioUrl({ id: "u1", email: null });
    expect(mockFindFirst.mock.calls[0][0].where.OR).toEqual([{ userId: "u1" }]);
  });

  it("returns null when the member has no live portfolio", async () => {
    mockFindFirst.mockResolvedValue(null);
    expect(
      await resolveMemberPortfolioUrl({ id: "u1", email: "a@b.com" }),
    ).toBeNull();
  });
});
