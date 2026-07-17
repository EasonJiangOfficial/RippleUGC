/**
 * Unit tests for getMarketplaceAbout — the PUBLIC-SAFE marketplace About source
 * (lib/marketplace/public-about.ts). Prisma is mocked; the where-clause gate,
 * precedence, truncation, and blank/malformed handling are asserted.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  portfolio: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { getMarketplaceAbout } from "@/lib/marketplace/public-about";

/** A schema-VALID minimal PortfolioFormSchema formData. */
function form(over: Record<string, unknown> = {}) {
  return {
    email: "c@example.com",
    displayName: "Creator",
    preferredSlug: "creator",
    niches: ["beauty"],
    handles: [{ platform: "TIKTOK", handle: "creator" }],
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.portfolio.findMany.mockResolvedValue([]);
});

describe("getMarketplaceAbout · visibility gate", () => {
  it("queries ONLY listed, non-deleted portfolios of non-hidden CREATOR users", async () => {
    await getMarketplaceAbout(["u1"]);
    const where = mockPrisma.portfolio.findMany.mock.calls[0][0].where;
    expect(where.marketplaceListed).toBe(true);
    expect(where.status).toEqual({ not: "DELETED" });
    // The public-safe gate: hidden creators / non-creators never surface.
    expect(where.user).toEqual({ is: { role: "CREATOR", marketplaceHidden: false } });
  });

  it("returns an empty map for an empty id list without querying", async () => {
    const map = await getMarketplaceAbout([]);
    expect(map.size).toBe(0);
    expect(mockPrisma.portfolio.findMany).not.toHaveBeenCalled();
  });
});

describe("getMarketplaceAbout · precedence + normalization", () => {
  it("headline = portfolio.headline ?? tagline; bio from formData", async () => {
    mockPrisma.portfolio.findMany.mockResolvedValue([
      { userId: "u1", headline: "Curated headline", formData: form({ tagline: "tag", bio: "my bio" }) },
      { userId: "u2", headline: null, formData: form({ tagline: "fallback tagline", bio: "u2 bio" }) },
    ]);
    const map = await getMarketplaceAbout(["u1", "u2"]);
    expect(map.get("u1")).toEqual({ headline: "Curated headline", bio: "my bio" });
    expect(map.get("u2")).toEqual({ headline: "fallback tagline", bio: "u2 bio" });
  });

  it("truncates a 1200-char marketplace bio to 1000 for display (CR-7)", async () => {
    const longBio = "x".repeat(1200);
    mockPrisma.portfolio.findMany.mockResolvedValue([
      { userId: "u1", headline: null, formData: form({ bio: longBio }) },
    ]);
    const map = await getMarketplaceAbout(["u1"]);
    expect(map.get("u1")!.bio).toHaveLength(1000);
  });

  it("blank/absent headline+bio normalize to null (not empty string)", async () => {
    mockPrisma.portfolio.findMany.mockResolvedValue([
      { userId: "u1", headline: "   ", formData: form({ tagline: "", bio: "" }) },
    ]);
    const map = await getMarketplaceAbout(["u1"]);
    expect(map.get("u1")).toEqual({ headline: null, bio: null });
  });

  it("malformed formData yields the no-about default {null,null}", async () => {
    mockPrisma.portfolio.findMany.mockResolvedValue([
      { userId: "u1", headline: null, formData: { not: "a valid brief" } },
    ]);
    const map = await getMarketplaceAbout(["u1"]);
    expect(map.get("u1")).toEqual({ headline: null, bio: null });
  });

  it("keeps the most-recent row when a creator has duplicate listed portfolios", async () => {
    // Query orders by createdAt desc — the FIRST row per userId wins.
    mockPrisma.portfolio.findMany.mockResolvedValue([
      { userId: "u1", headline: "newest", formData: form({ bio: "newest bio" }) },
      { userId: "u1", headline: "older", formData: form({ bio: "older bio" }) },
    ]);
    const map = await getMarketplaceAbout(["u1"]);
    expect(map.get("u1")).toEqual({ headline: "newest", bio: "newest bio" });
    expect(mockPrisma.portfolio.findMany.mock.calls[0][0].orderBy).toEqual({
      createdAt: "desc",
    });
  });
});
