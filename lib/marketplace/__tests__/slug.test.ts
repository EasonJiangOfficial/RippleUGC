/**
 * Tests for the per-creator marketplace slug helper.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn() },
  portfolio: { findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  slugifyName,
  generateUniqueMarketplaceSlug,
  getOrCreateMarketplaceSlug,
} from "@/lib/marketplace/slug";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.user.findUnique.mockResolvedValue(null);
  mockPrisma.user.update.mockResolvedValue({});
  mockPrisma.portfolio.findFirst.mockResolvedValue(null);
});

describe("slugifyName", () => {
  it("lowercases + hyphenates a display name", () => {
    expect(slugifyName("Jane Doe")).toBe("jane-doe");
    expect(slugifyName("TikTok Star 123")).toBe("tiktok-star-123");
  });
  it("strips diacritics", () => {
    expect(slugifyName("Crème Brûlée")).toBe("creme-brulee");
  });
  it("collapses junk + trims hyphens", () => {
    expect(slugifyName("  @@@hello___world!!!  ")).toBe("hello-world");
  });
  it("falls back to 'creator' for empty/symbol-only input", () => {
    expect(slugifyName("!!!")).toBe("creator");
    expect(slugifyName("")).toBe("creator");
  });
  it("caps length at 40", () => {
    expect(slugifyName("a".repeat(60)).length).toBeLessThanOrEqual(40);
  });
});

describe("generateUniqueMarketplaceSlug", () => {
  it("returns the root when free", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    expect(await generateUniqueMarketplaceSlug("Jane Doe")).toBe("jane-doe");
  });

  it("appends -2 when the root is taken", async () => {
    mockPrisma.user.findUnique.mockImplementation(({ where }: { where: { marketplaceSlug: string } }) =>
      Promise.resolve(where.marketplaceSlug === "jane-doe" ? { id: "other" } : null),
    );
    expect(await generateUniqueMarketplaceSlug("Jane Doe")).toBe("jane-doe-2");
  });

  it("treats a reserved slug as taken (skips to a suffix, no DB hit needed)", async () => {
    // "admin" is reserved → first candidate rejected before any free suffix.
    const result = await generateUniqueMarketplaceSlug("admin");
    expect(result).toBe("admin-2");
  });

  it("lets a user keep its own slug via exceptUserId", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: "me" });
    expect(await generateUniqueMarketplaceSlug("Jane Doe", "me")).toBe("jane-doe");
  });

  it("treats a live Portfolio.slug as taken even when no User.marketplaceSlug matches", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    mockPrisma.portfolio.findFirst.mockImplementation(
      ({ where }: { where: { slug: string } }) =>
        Promise.resolve(where.slug === "jane-doe" ? { id: "p-other" } : null),
    );
    expect(await generateUniqueMarketplaceSlug("Jane Doe")).toBe("jane-doe-2");
  });

  it("lets a user keep a slug that belongs to their own Portfolio row", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    expect(await generateUniqueMarketplaceSlug("Jane Doe", "me")).toBe("jane-doe");
    const pfWhere = mockPrisma.portfolio.findFirst.mock.calls[0][0].where;
    expect(pfWhere.slug).toBe("jane-doe");
    expect(pfWhere.status).toEqual({ not: "DELETED" });
    expect(pfWhere.NOT).toEqual({ userId: "me" });
  });
});

describe("getOrCreateMarketplaceSlug", () => {
  it("returns null when the user is missing", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    expect(await getOrCreateMarketplaceSlug("u1")).toBeNull();
  });

  it("returns the existing slug without writing", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      marketplaceSlug: "jane-doe",
      name: "Jane",
      email: "j@x.com",
    });
    expect(await getOrCreateMarketplaceSlug("u1")).toBe("jane-doe");
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("generates + persists a slug from the name when missing", async () => {
    // First findUnique = the user lookup (no slug); subsequent = uniqueness checks (free).
    mockPrisma.user.findUnique
      .mockResolvedValueOnce({ marketplaceSlug: null, name: "Max Power", email: "m@x.com" })
      .mockResolvedValue(null);
    const slug = await getOrCreateMarketplaceSlug("u1");
    expect(slug).toBe("max-power");
    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: { marketplaceSlug: "max-power" },
    });
  });

  it("falls back to the email local-part when name is empty", async () => {
    mockPrisma.user.findUnique
      .mockResolvedValueOnce({ marketplaceSlug: null, name: null, email: "coolcreator@x.com" })
      .mockResolvedValue(null);
    expect(await getOrCreateMarketplaceSlug("u1")).toBe("coolcreator");
  });
});
