/**
 * Tests for lib/refresh/inspiration-read.ts's listCampaignInspirationSourcesFromTargets.
 *
 * Owner 2026-10-17 ("some creators only have 2 vids ... is it wiping old
 * posts"): this surface used to filter `retiredAt: null`, and the daily sync
 * stamps `retiredAt` on every video older than 7 days, so it hid most of each
 * creator's library. Soft-retired rows are now SHOWN; `retiredAt` stays a
 * metric-refresh marker only.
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

describe("listCampaignInspirationSourcesFromTargets — retired videos stay visible (2026-10-17)", () => {
  it("never filters on retiredAt, newest first, payload-capped at 200", async () => {
    await listCampaignInspirationSourcesFromTargets("cmp-1");

    const call = findManyLinks.mock.calls[0][0];
    const videosInclude =
      call.include.target.include.publicCreator.include.videos;
    expect(videosInclude).not.toHaveProperty("where");
    expect(videosInclude.orderBy).toEqual({ postedAt: "desc" });
    expect(videosInclude.take).toBe(200);
  });

  it("maps returned video rows through unchanged, ordering preserved", async () => {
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
