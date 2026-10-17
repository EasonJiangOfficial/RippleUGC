/**
 * Tests for lib/refresh/inspiration-read.ts's getCampaignInspirationSourceByLinkId.
 *
 * Parity with the list-getter (inspiration-read-retired.test.ts): both read the
 * SAME videos include, and neither hides soft-retired rows (owner 2026-10-17).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findFirstMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaignRefreshLink: { findFirst: findFirstMock },
  },
}));

import { getCampaignInspirationSourceByLinkId } from "@/lib/refresh/inspiration-read";

beforeEach(() => {
  vi.clearAllMocks();
  findFirstMock.mockResolvedValue(null);
});

describe("getCampaignInspirationSourceByLinkId — parity with the list-getter", () => {
  it("reads the same videos include as the list-getter: no retiredAt filter", async () => {
    await getCampaignInspirationSourceByLinkId("link-1");

    const call = findFirstMock.mock.calls[0][0];
    const videosInclude = call.include.target.include.publicCreator.include.videos;
    expect(videosInclude).not.toHaveProperty("where");
    expect(videosInclude).toEqual({ orderBy: { postedAt: "desc" }, take: 200 });
  });

  it("still scopes by campaignId and PUBLIC_CREATOR target kind when campaignId is passed", async () => {
    await getCampaignInspirationSourceByLinkId("link-1", "cmp-1");
    const call = findFirstMock.mock.calls[0][0];
    expect(call.where).toEqual({
      id: "link-1",
      campaignId: "cmp-1",
      target: { kind: "PUBLIC_CREATOR", publicCreatorId: { not: null } },
    });
  });

  it("omits campaignId from the where clause when not passed", async () => {
    await getCampaignInspirationSourceByLinkId("link-1");
    const call = findFirstMock.mock.calls[0][0];
    expect(call.where).toEqual({
      id: "link-1",
      target: { kind: "PUBLIC_CREATOR", publicCreatorId: { not: null } },
    });
  });

  it("returns null when the link has no publicCreator target", async () => {
    findFirstMock.mockResolvedValueOnce({
      id: "link-orphan",
      origin: "MANUAL",
      target: { kind: "PUBLIC_CREATOR", publicCreator: null },
    });
    const result = await getCampaignInspirationSourceByLinkId("link-orphan");
    expect(result).toBeNull();
  });

  it("maps the returned video set through unchanged", async () => {
    const now = new Date("2026-07-01T00:00:00.000Z");
    findFirstMock.mockResolvedValueOnce({
      id: "link-1",
      origin: "MANUAL",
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
    });

    const result = await getCampaignInspirationSourceByLinkId("link-1");
    expect(result).not.toBeNull();
    expect(result!.videos).toHaveLength(1);
    expect(result!.videos[0].id).toBe("v-active");
  });
});
