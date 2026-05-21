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
const mockPlatformPostFindUnique = vi.fn();
const mockConnectedAccountFindUnique = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    platformPost: {
      upsert: (...args: unknown[]) => mockPlatformPostUpsert(...args),
      findUnique: (...args: unknown[]) =>
        mockPlatformPostFindUnique(...args),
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
    // Default: no pre-existing PlatformPost row (the publish path wins the
    // race) — the CREATE branch runs.
    mockPlatformPostFindUnique.mockResolvedValue(null);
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

  it("UPDATE branch backfills only the target link when the existing row already has a snapshot", async () => {
    // Feed sync (IG/TikTok/PFM) created the row first WITH a snapshot.
    mockPlatformPostFindUnique.mockResolvedValueOnce({
      paymentPerVideoSnapshot: new Prisma.Decimal("20.00"),
      viewBonusesSnapshot: null,
    });

    await trackPublishedPost({
      postTargetId: "tgt-9",
      connectedAccountId: "acc-1",
      platform: "INSTAGRAM",
      platformPostId: "ig-1",
      caption: "from publish",
      mediaUrl: "https://cdn/x.jpg",
    });

    const { update } = mockPlatformPostUpsert.mock.calls[0][0];
    // Existing row already has a snapshot → only the link is backfilled,
    // metrics/caption/mediaUrl untouched, snapshot NOT overwritten.
    expect(update).toEqual({ scheduledPostTargetId: "tgt-9" });
    expect(update).not.toHaveProperty("viewCount");
    expect(update).not.toHaveProperty("caption");
    expect(update).not.toHaveProperty("paymentPerVideoSnapshot");
  });

  it("UPDATE branch backfills the pay snapshot when the existing row has none (YouTube sync race)", async () => {
    // The YouTube feed sync's create path writes NO snapshot fields, so a
    // row it created first has a null snapshot. trackPublishedPost must
    // backfill the publish-time snapshot so earnings stay locked.
    mockPlatformPostFindUnique.mockResolvedValueOnce({
      paymentPerVideoSnapshot: null,
      viewBonusesSnapshot: null,
    });

    await trackPublishedPost({
      postTargetId: "tgt-9",
      connectedAccountId: "acc-1",
      platform: "YOUTUBE",
      platformPostId: "yt-1",
      caption: "x",
    });

    const { update } = mockPlatformPostUpsert.mock.calls[0][0];
    expect(update.scheduledPostTargetId).toBe("tgt-9");
    expect(update.paymentPerVideoSnapshot.toString()).toBe("35");
    expect(update.basePayMinViewsSnapshot).toBe(1000);
    expect(update.viewBonusModeSnapshot).toBe("REPLACE");
    // Still never touches metrics.
    expect(update).not.toHaveProperty("viewCount");
    expect(update).not.toHaveProperty("caption");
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
