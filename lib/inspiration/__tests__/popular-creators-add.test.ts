/**
 * Tests for the `addPublicCreator` service — verifies URL/handle parsing,
 * upsert behavior, popular-flag assignment, and niche validation.
 *
 * Prisma is fully mocked; we exercise the service in isolation.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const store = vi.hoisted(() => ({
  creators: new Map<string, {
    id: string;
    platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
    username: string;
    displayName: string | null;
    followerCount: number | null;
    isPopular: boolean;
    popularNicheId: string | null;
    popularRank: number;
    lastScrapedAt: Date | null;
    scrapeError: string | null;
    videos: number;
  }>(),
  niches: new Map<string, { id: string; name: string }>(),
  seq: 0,
}));

const keyOf = (p: string, u: string) => `${p}::${u}`;

vi.mock("@/lib/prisma", () => {
  const findByKey = (where: any) => {
    if (!where.platform_username) return null;
    const k = keyOf(
      where.platform_username.platform,
      where.platform_username.username,
    );
    for (const c of store.creators.values()) {
      if (keyOf(c.platform, c.username) === k) return c;
    }
    return null;
  };
  const buildSelect = (c: any) => ({
    id: c.id,
    platform: c.platform,
    username: c.username,
    displayName: c.displayName,
    followerCount: c.followerCount,
    isPopular: c.isPopular,
    popularNicheId: c.popularNicheId,
    popularRank: c.popularRank,
    lastScrapedAt: c.lastScrapedAt,
    scrapeError: c.scrapeError,
    _count: { videos: c.videos },
  });
  return {
    prisma: {
      publicCreator: {
        findUnique: vi.fn(async ({ where, select }: any) => {
          const row = findByKey(where);
          if (!row) return null;
          if (select?._count) return buildSelect(row);
          return row;
        }),
        upsert: vi.fn(async ({ where, create, update, select }: any) => {
          const existing = findByKey(where);
          let row: any;
          if (existing) {
            Object.assign(existing, update);
            row = existing;
          } else {
            row = {
              id: `pc-${++store.seq}`,
              platform: create.platform,
              username: create.username,
              displayName: null,
              followerCount: null,
              isPopular: create.isPopular ?? false,
              popularNicheId: create.popularNicheId ?? null,
              popularRank: create.popularRank ?? 0,
              lastScrapedAt: null,
              scrapeError: null,
              videos: 0,
            };
            store.creators.set(row.id, row);
          }
          if (select?._count) return buildSelect(row);
          return row;
        }),
      },
      niche: {
        findUnique: vi.fn(async ({ where }: any) =>
          store.niches.get(where.id) ?? null,
        ),
      },
    },
  };
});

import { addPublicCreator } from "@/lib/inspiration/popular-creators";

beforeEach(() => {
  store.creators.clear();
  store.niches.clear();
  store.seq = 0;
});

describe("addPublicCreator", () => {
  it("creates a new PublicCreator from a URL", async () => {
    const result = await addPublicCreator({
      url: "https://www.instagram.com/babblershii/",
    });
    expect(result.alreadyExisted).toBe(false);
    expect(result.creator).toMatchObject({
      platform: "INSTAGRAM",
      username: "babblershii",
      isPopular: false,
      videoCount: 0,
      lastScrapedAt: null,
    });
  });

  it("creates from handle + platform", async () => {
    const result = await addPublicCreator({
      handle: "@khaby.lame",
      platform: "TIKTOK",
    });
    expect(result.creator).toMatchObject({
      platform: "TIKTOK",
      username: "khaby.lame",
    });
  });

  it("flags alreadyExisted=true on second add", async () => {
    await addPublicCreator({
      handle: "babblershii",
      platform: "INSTAGRAM",
    });
    const second = await addPublicCreator({
      url: "https://instagram.com/babblershii",
    });
    expect(second.alreadyExisted).toBe(true);
    expect(second.creator.platform).toBe("INSTAGRAM");
  });

  it("applies markPopular + popularNicheId when a valid niche is supplied", async () => {
    store.niches.set("fitness", { id: "fitness", name: "Fitness" });
    const result = await addPublicCreator({
      handle: "babblershii",
      platform: "INSTAGRAM",
      markPopular: true,
      popularNicheId: "fitness",
      popularRank: 3,
    });
    expect(result.creator).toMatchObject({
      isPopular: true,
      popularNicheId: "fitness",
      popularRank: 3,
    });
  });

  it("throws 'Niche not found' for an invalid niche id", async () => {
    await expect(
      addPublicCreator({
        handle: "babblershii",
        platform: "INSTAGRAM",
        markPopular: true,
        popularNicheId: "missing-niche",
      }),
    ).rejects.toThrow(/Niche not found/);
  });

  it("throws when the URL can't be parsed", async () => {
    await expect(
      addPublicCreator({ url: "https://twitter.com/jack" }),
    ).rejects.toThrow(/Unsupported host/);
  });

  it("re-adding clears stale scrapeError on the row", async () => {
    // Seed an existing creator with a scrape error.
    const first = await addPublicCreator({
      handle: "babblershii",
      platform: "INSTAGRAM",
    });
    const row = store.creators.get(first.creator.id)!;
    row.scrapeError = "previous failure";

    const second = await addPublicCreator({
      url: "https://instagram.com/babblershii",
    });
    expect(second.alreadyExisted).toBe(true);
    expect(second.creator.scrapeError).toBeNull();
  });
});
