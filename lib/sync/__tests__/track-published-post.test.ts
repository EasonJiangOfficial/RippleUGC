/**
 * Tests for trackPublishedPost — the helper that registers a post published
 * THROUGH RippleUGC as a PlatformPost the instant it goes live, so it is
 * tracked (views / earnings / matching) identically to a scraped post.
 *
 * Verifies:
 *  - upsert is keyed on (connectedAccountId, platformPostId) so the later
 *    feed sync dedupes onto the same row instead of double-counting
 *  - a brand-new post starts at viewCount 0
 *  - the pay-rate snapshot is written on CREATE
 *  - IG posts get mediaType REEL; TikTok / YouTube get VIDEO
 *  - the originating PostTarget is linked via scheduledPostTargetId
 *  - the UPDATE branch only backfills the target link (never metrics)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

const mockPlatformPostUpsert = vi.fn();
const mockConnectedAccountFindUnique = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    platformPost: {
      upsert: (...args: unknown[]) => mockPlatformPostUpsert(...args),
    },
    connectedAccount: {
      findUnique: (...args: unknown[]) =>
        mockConnectedAccountFindUnique(...args),
    },
  },
}));

import { trackPublishedPost } from "@/lib/sync/track-published-post";

describe("trackPublishedPost", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPlatformPostUpsert.mockResolvedValue({ id: "pp-1" });
    // Account with a campaign → snapshot has real values.
    mockConnectedAccountFindUnique.mockResolvedValue({
      campaign: {
        paymentPerVideo: new Prisma.Decimal("35.00"),
        basePayMinViews: 1000,
        viewBonuses: [{ views: 10000, bonus: 5 }],
        viewBonusMode: "REPLACE",
      },
    });
  });

  it("upserts keyed on (connectedAccountId, platformPostId) for dedupe", async () => {
    await trackPublishedPost({
      postTargetId: "tgt-1",
      connectedAccountId: "acc-1",
      platform: "INSTAGRAM",
      platformPostId: "ig-media-123",
      caption: "hello",
      mediaUrl: "https://cdn/thumb.jpg",
    });

    const arg = mockPlatformPostUpsert.mock.calls[0][0];
    expect(arg.where.connectedAccountId_platformPostId).toEqual({
      connectedAccountId: "acc-1",
      platformPostId: "ig-media-123",
    });
  });

  it("creates a brand-new post at viewCount 0 with the target link", async () => {
    await trackPublishedPost({
      postTargetId: "tgt-1",
      connectedAccountId: "acc-1",
      platform: "INSTAGRAM",
      platformPostId: "ig-media-123",
      caption: "hello",
    });

    const { create } = mockPlatformPostUpsert.mock.calls[0][0];
    expect(create.viewCount).toBe(0);
    expect(create.likeCount).toBe(0);
    expect(create.commentCount).toBe(0);
    expect(create.scheduledPostTargetId).toBe("tgt-1");
    expect(create.platformPostId).toBe("ig-media-123");
    expect(create.platform).toBe("INSTAGRAM");
  });

  it("writes the campaign pay-rate snapshot on CREATE", async () => {
    await trackPublishedPost({
      postTargetId: "tgt-1",
      connectedAccountId: "acc-1",
      platform: "TIKTOK",
      platformPostId: "tt-456",
      caption: "x",
    });

    const { create } = mockPlatformPostUpsert.mock.calls[0][0];
    expect(create.paymentPerVideoSnapshot.toString()).toBe("35");
    expect(create.basePayMinViewsSnapshot).toBe(1000);
    expect(create.viewBonusModeSnapshot).toBe("REPLACE");
  });

  it("uses mediaType REEL for Instagram", async () => {
    await trackPublishedPost({
      postTargetId: "tgt-1",
      connectedAccountId: "acc-1",
      platform: "INSTAGRAM",
      platformPostId: "ig-1",
      caption: "x",
    });
    expect(mockPlatformPostUpsert.mock.calls[0][0].create.mediaType).toBe(
      "REEL",
    );
  });

  it("uses mediaType VIDEO for TikTok and YouTube", async () => {
    await trackPublishedPost({
      postTargetId: "tgt-1",
      connectedAccountId: "acc-1",
      platform: "TIKTOK",
      platformPostId: "tt-1",
      caption: "x",
    });
    expect(mockPlatformPostUpsert.mock.calls[0][0].create.mediaType).toBe(
      "VIDEO",
    );

    mockPlatformPostUpsert.mockClear();
    await trackPublishedPost({
      postTargetId: "tgt-2",
      connectedAccountId: "acc-1",
      platform: "YOUTUBE",
      platformPostId: "yt-1",
      caption: "x",
    });
    expect(mockPlatformPostUpsert.mock.calls[0][0].create.mediaType).toBe(
      "VIDEO",
    );
  });

  it("UPDATE branch only backfills the target link, never metrics", async () => {
    await trackPublishedPost({
      postTargetId: "tgt-9",
      connectedAccountId: "acc-1",
      platform: "INSTAGRAM",
      platformPostId: "ig-1",
      caption: "from publish",
      mediaUrl: "https://cdn/x.jpg",
    });

    const { update } = mockPlatformPostUpsert.mock.calls[0][0];
    expect(update).toEqual({ scheduledPostTargetId: "tgt-9" });
    expect(update).not.toHaveProperty("viewCount");
    expect(update).not.toHaveProperty("caption");
    expect(update).not.toHaveProperty("paymentPerVideoSnapshot");
  });

  it("returns the upserted PlatformPost row id", async () => {
    mockPlatformPostUpsert.mockResolvedValueOnce({ id: "pp-99" });
    const result = await trackPublishedPost({
      postTargetId: "tgt-1",
      connectedAccountId: "acc-1",
      platform: "INSTAGRAM",
      platformPostId: "ig-1",
      caption: "x",
    });
    expect(result.platformPostRowId).toBe("pp-99");
  });

  it("falls back to an empty snapshot when the account has no campaign", async () => {
    mockConnectedAccountFindUnique.mockResolvedValueOnce({ campaign: null });
    await trackPublishedPost({
      postTargetId: "tgt-1",
      connectedAccountId: "acc-1",
      platform: "INSTAGRAM",
      platformPostId: "ig-1",
      caption: "x",
    });
    const { create } = mockPlatformPostUpsert.mock.calls[0][0];
    expect(create.paymentPerVideoSnapshot).toBeNull();
    expect(create.basePayMinViewsSnapshot).toBe(0);
  });
});
