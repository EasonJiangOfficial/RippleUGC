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
    popularCampaignId: string | null;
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
            // Mirror real Prisma semantics: a key present with value
            // `undefined` is OMITTED from the update (column left
            // unchanged), unlike `null` which explicitly nulls it. A plain
            // Object.assign would instead stomp the field with the literal
            // `undefined`, masking the `?? undefined` rank-preservation the
            // service relies on (see popular-creators-campaign.test.ts for
            // the same fix on the `update` mock).
            for (const [key, value] of Object.entries(update)) {
              if (value !== undefined) {
                (existing as Record<string, unknown>)[key] = value;
              }
            }
            row = existing;
          } else {
            // Schema defaults first, then SPREAD `create` over them. This
            // branch used to hand-list every column, which meant any column
            // the service newly wrote was silently dropped by the mock — a
            // test asserting it would fail for a reason that has nothing to
            // do with the service. (It hid exactly that: the missing
            // `promotedByAdmin` stamp on markPopular.) Spreading mirrors real
            // Prisma, where `create` is the row.
            row = {
              id: `pc-${++store.seq}`,
              displayName: null,
              followerCount: null,
              isPopular: false,
              promotedByAdmin: false,
              excludedByAdmin: false,
              popularNicheId: null,
              popularCampaignId: null,
              popularRank: 0,
              lastScrapedAt: null,
              scrapeError: null,
              videos: 0,
              ...Object.fromEntries(
                Object.entries(create).filter(([, v]) => v !== undefined),
              ),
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

  /**
   * REGRESSION (2026-07-26). `markPopular` used to write `isPopular: true`
   * and nothing durable. `isPopular` is a DERIVED column, and since the view
   * bar was retired `deriveAutoIsPopular` returns `promotedByAdmin` and
   * nothing else — so an unstamped row is reset to false by the very next
   * whole-corpus reconcile tick. The flag would expire within 24h, always.
   *
   * Asserted on the STORE, not just the returned object: the return value is
   * assembled from the service's own patch, so it would look right even if
   * the column never reached the database.
   */
  it("markPopular stamps the durable promotedByAdmin flag on create", async () => {
    store.niches.set("fitness", { id: "fitness", name: "Fitness" });
    await addPublicCreator({
      handle: "babblershii",
      platform: "INSTAGRAM",
      markPopular: true,
      popularNicheId: "fitness",
    });

    const row = [...store.creators.values()].find(
      (c) => c.username === "babblershii",
    )!;
    expect(row).toMatchObject({
      isPopular: true,
      promotedByAdmin: true,
      excludedByAdmin: false,
    });
  });

  it("re-adding a REMOVED creator with markPopular clears the exclusion", async () => {
    // excludedByAdmin beats promotedByAdmin in deriveAutoIsPopular, so if the
    // update branch failed to clear it the creator would come back
    // permanently un-promotable — silently, since isPopular is written true.
    store.niches.set("fitness", { id: "fitness", name: "Fitness" });
    store.creators.set("pc-removed", {
      id: "pc-removed",
      platform: "INSTAGRAM",
      username: "babblershii",
      displayName: null,
      followerCount: null,
      isPopular: false,
      popularNicheId: null,
      popularCampaignId: null,
      popularRank: 0,
      lastScrapedAt: null,
      scrapeError: null,
      videos: 0,
      promotedByAdmin: false,
      excludedByAdmin: true,
    } as never);

    const result = await addPublicCreator({
      handle: "babblershii",
      platform: "INSTAGRAM",
      markPopular: true,
      popularNicheId: "fitness",
    });

    expect(result.alreadyExisted).toBe(true);
    expect(store.creators.get("pc-removed")).toMatchObject({
      isPopular: true,
      promotedByAdmin: true,
      excludedByAdmin: false,
    });
  });

  it("re-adding an already-popular creator without an explicit rank preserves its curated rank", async () => {
    store.niches.set("fitness", { id: "fitness", name: "Fitness" });
    store.creators.set("pc-existing", {
      id: "pc-existing",
      platform: "INSTAGRAM",
      username: "babblershii",
      displayName: null,
      followerCount: null,
      isPopular: true,
      popularNicheId: "fitness",
      popularCampaignId: null,
      popularRank: 5,
      lastScrapedAt: null,
      scrapeError: null,
      videos: 0,
    });

    const result = await addPublicCreator({
      handle: "babblershii",
      platform: "INSTAGRAM",
      markPopular: true,
      popularNicheId: "fitness",
    });

    expect(result.alreadyExisted).toBe(true);
    expect(result.creator.popularRank).toBe(5);
    expect(store.creators.get("pc-existing")!.popularRank).toBe(5);
  });

  it("re-adding an already-popular creator with an explicit rank overwrites the curated rank", async () => {
    store.niches.set("fitness", { id: "fitness", name: "Fitness" });
    store.creators.set("pc-existing", {
      id: "pc-existing",
      platform: "INSTAGRAM",
      username: "babblershii",
      displayName: null,
      followerCount: null,
      isPopular: true,
      popularNicheId: "fitness",
      popularCampaignId: null,
      popularRank: 5,
      lastScrapedAt: null,
      scrapeError: null,
      videos: 0,
    });

    const result = await addPublicCreator({
      handle: "babblershii",
      platform: "INSTAGRAM",
      markPopular: true,
      popularNicheId: "fitness",
      popularRank: 9,
    });

    expect(result.creator.popularRank).toBe(9);
    expect(store.creators.get("pc-existing")!.popularRank).toBe(9);
  });

  it("re-adding with a manual niche clears stale campaign provenance (reload truth)", async () => {
    // The creator was previously popularized via "Assign to campaign…", so it
    // carries campaign provenance. Re-adding it through the Add-creator flow
    // with a manual niche has no campaign backing it — after the write, a
    // reload must see popularCampaignId gone, or the admin dropdown re-binds
    // to a campaign that no longer derives the niche.
    store.niches.set("fitness", { id: "fitness", name: "Fitness" });
    store.creators.set("pc-existing", {
      id: "pc-existing",
      platform: "INSTAGRAM",
      username: "babblershii",
      displayName: null,
      followerCount: null,
      isPopular: true,
      popularNicheId: "cooking",
      popularCampaignId: "camp-1",
      popularRank: 5,
      lastScrapedAt: null,
      scrapeError: null,
      videos: 0,
    });

    const result = await addPublicCreator({
      handle: "babblershii",
      platform: "INSTAGRAM",
      markPopular: true,
      popularNicheId: "fitness",
    });

    expect(result.alreadyExisted).toBe(true);
    const row = store.creators.get("pc-existing")!;
    expect(row.popularNicheId).toBe("fitness");
    expect(row.popularCampaignId).toBeNull();
    // The curated rank still survives the provenance clear.
    expect(row.popularRank).toBe(5);
  });

  it("re-adding WITHOUT markPopular leaves existing popular state (incl. campaign provenance) untouched", async () => {
    store.creators.set("pc-existing", {
      id: "pc-existing",
      platform: "INSTAGRAM",
      username: "babblershii",
      displayName: null,
      followerCount: null,
      isPopular: true,
      popularNicheId: "cooking",
      popularCampaignId: "camp-1",
      popularRank: 5,
      lastScrapedAt: null,
      scrapeError: "old error",
      videos: 0,
    });

    const result = await addPublicCreator({
      handle: "babblershii",
      platform: "INSTAGRAM",
    });

    expect(result.alreadyExisted).toBe(true);
    const row = store.creators.get("pc-existing")!;
    expect(row.isPopular).toBe(true);
    expect(row.popularNicheId).toBe("cooking");
    expect(row.popularCampaignId).toBe("camp-1");
    expect(row.popularRank).toBe(5);
    expect(row.scrapeError).toBeNull();
  });

  it("a brand-new creator added popular with no rank lands on 0 (nothing to preserve)", async () => {
    store.niches.set("fitness", { id: "fitness", name: "Fitness" });
    const result = await addPublicCreator({
      handle: "newcreator",
      platform: "INSTAGRAM",
      markPopular: true,
      popularNicheId: "fitness",
    });

    expect(result.alreadyExisted).toBe(false);
    expect(result.creator.popularRank).toBe(0);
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
