/**
 * Tests for lib/refresh/inspiration-read.ts's getCampaignInspirationSourceByLinkId
 * — verifier round 1, item 7 (correctness F1).
 *
 * listCampaignInspirationSourcesFromTargets (the list-getter, see
 * inspiration-read-retired.test.ts for its dedicated coverage) filters out
 * soft-retired videos via `where: { retiredAt: null }` on the videos
 * include. getCampaignInspirationSourceByLinkId (the single-link getter used
 * by the campaign inspiration GET-by-linkId surface) queried the SAME
 * publicCreator.videos relation WITHOUT that filter, so a single-source GET
 * could return a divergent DTO that surfaced stale-metric retired rows the
 * list surface deliberately excludes. This suite proves the getter now
 * mirrors the list-getter's filter exactly.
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

describe("getCampaignInspirationSourceByLinkId — retiredAt parity with the list-getter (verifier round 1, item 7)", () => {
  it("queries videos with a `where: { retiredAt: null }` filter inside the include, matching the list-getter", async () => {
    await getCampaignInspirationSourceByLinkId("link-1");

    const call = findFirstMock.mock.calls[0][0];
    const videosInclude = call.include.target.include.publicCreator.include.videos;
    expect(videosInclude.where).toEqual({ retiredAt: null });
    expect(videosInclude.orderBy).toEqual({ postedAt: "desc" });
  });

  it("MUTATION SMOKE: dropping the where clause (the pre-fix shape) would fail the assertion above", async () => {
    await getCampaignInspirationSourceByLinkId("link-1");
    const call = findFirstMock.mock.calls[0][0];
    const videosInclude = call.include.target.include.publicCreator.include.videos;
    // The pre-fix shape was `{ orderBy: { postedAt: "desc" } }` with no
    // `where` key at all — assert the key is present, not just falsy.
    expect(videosInclude).toHaveProperty("where");
    expect(Object.keys(videosInclude)).toContain("where");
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

  it("maps an already-filtered (retiredAt-excluded) video set through unchanged", async () => {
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
