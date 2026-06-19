/**
 * Tests for the brand shortlist (SavedCreator) repository — lib/marketplace/saved.ts.
 *
 * The slug→creatorId resolver (`resolveCreatorIdBySlug`) and the directory card
 * builder (`buildDirectoryCardsByUserId`) are mocked so these tests pin
 * saved.ts's OWN logic: the 404 (unknown slug) / 400 (self-save) guards, the
 * idempotent upsert + deleteMany, the saved-order preservation, and the
 * silent-omit of a since-hidden creator. `@/lib/prisma` is mocked for the
 * savedCreator delegate.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { MarketplaceDirectoryCard } from "@/lib/marketplace/types";

const mockPrisma = vi.hoisted(() => ({
  savedCreator: {
    upsert: vi.fn(),
    deleteMany: vi.fn(),
    findMany: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockResolveCreatorIdBySlug = vi.hoisted(() => vi.fn());
vi.mock("@/lib/marketplace/slug", () => ({
  resolveCreatorIdBySlug: (slug: string) => mockResolveCreatorIdBySlug(slug),
}));

const mockBuildDirectoryCardsByUserId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/marketplace/directory", () => ({
  buildDirectoryCardsByUserId: (ids: readonly string[]) =>
    mockBuildDirectoryCardsByUserId(ids),
}));

import {
  saveCreator,
  unsaveCreator,
  listSavedCreators,
  getSavedCreatorSlugs,
} from "@/lib/marketplace/saved";

const BRAND = "brand-1";

function card(slug: string): MarketplaceDirectoryCard {
  return {
    slug,
    displayName: slug,
    headline: null,
    avatarUrl: null,
    tags: [],
    totalViews: 0,
    followers: 0,
    videoCount: 0,
    platforms: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.savedCreator.upsert.mockResolvedValue({});
  mockPrisma.savedCreator.deleteMany.mockResolvedValue({ count: 1 });
  mockPrisma.savedCreator.findMany.mockResolvedValue([]);
  mockResolveCreatorIdBySlug.mockResolvedValue(null);
  mockBuildDirectoryCardsByUserId.mockResolvedValue(new Map());
});

// ─── saveCreator ─────────────────────────────────────────────────────────────

describe("saveCreator", () => {
  it("upserts the edge and returns ok on a valid slug", async () => {
    mockResolveCreatorIdBySlug.mockResolvedValue("creator-9");
    const result = await saveCreator(BRAND, "katie");
    expect(result).toEqual({ ok: true });
    expect(mockPrisma.savedCreator.upsert).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: BRAND, creatorId: "creator-9" } },
      create: { brandId: BRAND, creatorId: "creator-9" },
      update: {},
    });
  });

  it("returns 404 for an unknown / hidden slug, without writing", async () => {
    mockResolveCreatorIdBySlug.mockResolvedValue(null);
    const result = await saveCreator(BRAND, "ghost");
    expect(result).toEqual({ ok: false, status: 404, error: expect.any(String) });
    expect(mockPrisma.savedCreator.upsert).not.toHaveBeenCalled();
  });

  it("returns 400 when a brand tries to save itself, without writing", async () => {
    mockResolveCreatorIdBySlug.mockResolvedValue(BRAND);
    const result = await saveCreator(BRAND, "myself");
    expect(result).toEqual({ ok: false, status: 400, error: expect.any(String) });
    expect(mockPrisma.savedCreator.upsert).not.toHaveBeenCalled();
  });

  it("is idempotent — a double save is a no-op success (upsert)", async () => {
    mockResolveCreatorIdBySlug.mockResolvedValue("creator-9");
    const a = await saveCreator(BRAND, "katie");
    const b = await saveCreator(BRAND, "katie");
    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: true });
    expect(mockPrisma.savedCreator.upsert).toHaveBeenCalledTimes(2);
  });
});

// ─── unsaveCreator ───────────────────────────────────────────────────────────

describe("unsaveCreator", () => {
  it("deletes the edge and returns ok on a valid slug", async () => {
    mockResolveCreatorIdBySlug.mockResolvedValue("creator-9");
    const result = await unsaveCreator(BRAND, "katie");
    expect(result).toEqual({ ok: true });
    expect(mockPrisma.savedCreator.deleteMany).toHaveBeenCalledWith({
      where: { brandId: BRAND, creatorId: "creator-9" },
    });
  });

  it("is idempotent — deleting a non-existent edge is a success", async () => {
    mockResolveCreatorIdBySlug.mockResolvedValue("creator-9");
    mockPrisma.savedCreator.deleteMany.mockResolvedValue({ count: 0 });
    const result = await unsaveCreator(BRAND, "katie");
    expect(result).toEqual({ ok: true });
  });

  it("returns 404 for an unknown slug, without writing", async () => {
    mockResolveCreatorIdBySlug.mockResolvedValue(null);
    const result = await unsaveCreator(BRAND, "ghost");
    expect(result).toEqual({ ok: false, status: 404, error: expect.any(String) });
    expect(mockPrisma.savedCreator.deleteMany).not.toHaveBeenCalled();
  });
});

// ─── listSavedCreators ───────────────────────────────────────────────────────

describe("listSavedCreators", () => {
  it("returns [] when the brand has saved nothing (no card build)", async () => {
    mockPrisma.savedCreator.findMany.mockResolvedValue([]);
    const out = await listSavedCreators(BRAND);
    expect(out).toEqual([]);
    expect(mockBuildDirectoryCardsByUserId).not.toHaveBeenCalled();
  });

  it("maps saved creatorIds to cards in saved-order (createdAt desc preserved)", async () => {
    // findMany already orders desc; saved.ts must preserve THAT order.
    mockPrisma.savedCreator.findMany.mockResolvedValue([
      { creatorId: "c-new", createdAt: new Date("2026-02-01") },
      { creatorId: "c-old", createdAt: new Date("2026-01-01") },
    ]);
    mockBuildDirectoryCardsByUserId.mockResolvedValue(
      new Map([
        ["c-old", card("old-slug")],
        ["c-new", card("new-slug")],
      ]),
    );
    const out = await listSavedCreators(BRAND);
    expect(out.map((c) => c.slug)).toEqual(["new-slug", "old-slug"]);
    // Builder is fed the saved creatorIds.
    expect(mockBuildDirectoryCardsByUserId).toHaveBeenCalledWith(["c-new", "c-old"]);
  });

  it("silently omits a saved creator who has since gone private (no card)", async () => {
    mockPrisma.savedCreator.findMany.mockResolvedValue([
      { creatorId: "c-visible", createdAt: new Date("2026-02-01") },
      { creatorId: "c-hidden", createdAt: new Date("2026-01-01") },
    ]);
    // The hidden creator is absent from the builder's map.
    mockBuildDirectoryCardsByUserId.mockResolvedValue(
      new Map([["c-visible", card("visible-slug")]]),
    );
    const out = await listSavedCreators(BRAND);
    expect(out.map((c) => c.slug)).toEqual(["visible-slug"]);
  });
});

// ─── getSavedCreatorSlugs ────────────────────────────────────────────────────

describe("getSavedCreatorSlugs", () => {
  it("returns [] when nothing is saved", async () => {
    mockPrisma.savedCreator.findMany.mockResolvedValue([]);
    expect(await getSavedCreatorSlugs(BRAND)).toEqual([]);
  });

  it("returns the saved slugs (saved-order), omitting now-hidden creators", async () => {
    mockPrisma.savedCreator.findMany.mockResolvedValue([
      { creatorId: "c-new", createdAt: new Date("2026-02-01") },
      { creatorId: "c-hidden", createdAt: new Date("2026-01-15") },
      { creatorId: "c-old", createdAt: new Date("2026-01-01") },
    ]);
    mockBuildDirectoryCardsByUserId.mockResolvedValue(
      new Map([
        ["c-new", card("new-slug")],
        ["c-old", card("old-slug")],
      ]),
    );
    expect(await getSavedCreatorSlugs(BRAND)).toEqual(["new-slug", "old-slug"]);
  });
});
