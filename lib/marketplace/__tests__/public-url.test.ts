/**
 * Unit coverage for getPublicProfileUrls — the batch lookup that adds a
 * "View portfolio" link per creator on the brand/community dashboards.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { getPublicProfileUrls } from "@/lib/marketplace/public-url";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.user.findMany.mockResolvedValue([]);
});

describe("getPublicProfileUrls", () => {
  it("returns an empty map and runs NO query for no userIds", async () => {
    const map = await getPublicProfileUrls([]);
    expect(map.size).toBe(0);
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled();
  });

  it("maps a non-hidden creator with marketplaceSlug to /portfolio/[slug]", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "u1", marketplaceSlug: "jane" },
      { id: "u2", marketplaceSlug: "max" },
    ]);
    const map = await getPublicProfileUrls(["u1", "u2", "u3"]);
    expect(map.get("u1")).toBe("/portfolio/jane");
    expect(map.get("u2")).toBe("/portfolio/max");
    expect(map.has("u3")).toBe(false);
  });

  it("returns a URL for a creator with a marketplaceSlug and NO listed Portfolio", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "solo", marketplaceSlug: "solo-katie" },
    ]);
    const map = await getPublicProfileUrls(["solo"]);
    expect(map.get("solo")).toBe("/portfolio/solo-katie");
  });

  it("queries non-hidden CREATORs with a marketplaceSlug, never a listed Portfolio", async () => {
    await getPublicProfileUrls(["u1"]);
    const where = mockPrisma.user.findMany.mock.calls[0][0].where;
    expect(where.id).toEqual({ in: ["u1"] });
    expect(where.role).toBe("CREATOR");
    expect(where.marketplaceHidden).toBe(false);
    expect(where.marketplaceSlug).toEqual({ not: null });
  });

  it("skips a blank marketplaceSlug defensively", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "u1", marketplaceSlug: "   " },
      { id: "u2", marketplaceSlug: "jane" },
    ]);
    const map = await getPublicProfileUrls(["u1", "u2"]);
    expect(map.size).toBe(1);
    expect(map.get("u2")).toBe("/portfolio/jane");
    expect(map.has("u1")).toBe(false);
  });
});
