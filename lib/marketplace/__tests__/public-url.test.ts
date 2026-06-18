/**
 * Unit coverage for getPublicProfileUrls — the batch lookup that adds a
 * "View profile" link per creator on the brand/community dashboards.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  portfolio: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { getPublicProfileUrls } from "@/lib/marketplace/public-url";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.portfolio.findMany.mockResolvedValue([]);
});

describe("getPublicProfileUrls", () => {
  it("returns an empty map and runs NO query for no userIds", async () => {
    const map = await getPublicProfileUrls([]);
    expect(map.size).toBe(0);
    expect(mockPrisma.portfolio.findMany).not.toHaveBeenCalled();
  });

  it("maps listed creators to their /creators/[slug] URL", async () => {
    mockPrisma.portfolio.findMany.mockResolvedValue([
      { userId: "u1", slug: "jane" },
      { userId: "u2", slug: "max" },
    ]);
    const map = await getPublicProfileUrls(["u1", "u2", "u3"]);
    expect(map.get("u1")).toBe("/creators/jane");
    expect(map.get("u2")).toBe("/creators/max");
    // u3 has no listed portfolio -> absent.
    expect(map.has("u3")).toBe(false);
  });

  it("only queries listed, claimed, non-deleted portfolios", async () => {
    await getPublicProfileUrls(["u1"]);
    const where = mockPrisma.portfolio.findMany.mock.calls[0][0].where;
    expect(where.marketplaceListed).toBe(true);
    expect(where.userId).toEqual({ in: ["u1"] });
    expect(where.status).toEqual({ not: "DELETED" });
  });

  it("skips rows with a null userId defensively", async () => {
    mockPrisma.portfolio.findMany.mockResolvedValue([
      { userId: null, slug: "orphan" },
      { userId: "u1", slug: "jane" },
    ]);
    const map = await getPublicProfileUrls(["u1"]);
    expect(map.size).toBe(1);
    expect(map.get("u1")).toBe("/creators/jane");
  });
});
