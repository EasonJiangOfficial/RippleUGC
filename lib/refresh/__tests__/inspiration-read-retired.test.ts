/**
 * Tests for lib/refresh/inspiration-read.ts's listCampaignInspirationSourcesFromTargets
 * — PR-A item 8 (inspiration read hygiene): the videos include must exclude
 * soft-retired rows (`retiredAt: null`), matching the metric-refresh worker's
 * own retiredAt: null filter (worker/popular-creator-metric-refresh.ts) so
 * this campaign-inspiration surface never ranks a stale-metric retired video
 * above a fresh one.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findManyLinks = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaignRefreshLink: { findMany: findManyLinks },
  },
}));

import { listCampaignInspirationSourcesFromTargets } from "@/lib/refresh/inspiration-read";

beforeEach(() => {
  vi.clearAllMocks();
  findManyLinks.mockResolvedValue([]);
});

describe("listCampaignInspirationSourcesFromTargets — retiredAt hygiene (PR-A item 8)", () => {
  it("queries videos with a `where: { retiredAt: null }` filter inside the include", async () => {
    await listCampaignInspirationSourcesFromTargets("cmp-1");

    const call = findManyLinks.mock.calls[0][0];
    const videosInclude =
      call.include.target.include.publicCreator.include.videos;
    expect(videosInclude.where).toEqual({ retiredAt: null });
    expect(videosInclude.orderBy).toEqual({ postedAt: "desc" });
  });

  it("MUTATION SMOKE: dropping the where clause (reverting to the pre-PR shape) would fail the assertion above", async () => {
    await listCampaignInspirationSourcesFromTargets("cmp-1");
    const call = findManyLinks.mock.calls[0][0];
    const videosInclude =
      call.include.target.include.publicCreator.include.videos;
    // The OLD shape was `{ orderBy: { postedAt: "desc" } }` with no `where`
    // key at all — assert the key is present, not just falsy/undefined.
    expect(videosInclude).toHaveProperty("where");
    expect(Object.keys(videosInclude)).toContain("where");
  });

  it("does NOT apply a take cap — retention already bounds the active row count per creator", async () => {
    await listCampaignInspirationSourcesFromTargets("cmp-1");
    const call = findManyLinks.mock.calls[0][0];
    const videosInclude =
      call.include.target.include.publicCreator.include.videos;
    expect(videosInclude.take).toBeUndefined();
  });

  it("maps returned (already-filtered) video rows through unchanged, ordering preserved", async () => {
    const now = new Date("2026-07-01T00:00:00.000Z");
    findManyLinks.mockResolvedValueOnce([
      {
        id: "link-1",
        origin: "MANUAL",
        createdAt: now,
        target: {
          publicCreator: {
            id: "pc-1",
            platform: "INSTAGRAM",
            username: "creator1",
            popularNicheId: null,
            lastScrapedAt: now,
            scrapeError: null,
            videos: [
              {
                id: "v-active",
                platformVideoId: "pv1",
                caption: "c",
                thumbnailUrl: null,
                postUrl: "https://x/1",
                viewCount: 10,
                likeCount: 1,
                commentCount: 0,
                postedAt: now,
                transcript: null,
              },
            ],
          },
        },
      },
    ]);

    const result = await listCampaignInspirationSourcesFromTargets("cmp-1");
    expect(result).toHaveLength(1);
    expect(result[0].videos).toHaveLength(1);
    expect(result[0].videos[0].id).toBe("v-active");
  });
});
