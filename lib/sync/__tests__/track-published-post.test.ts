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
const mockPlatformPostUpdate = vi.fn();
const mockConnectedAccountFindUnique = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    postViewSnapshot: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "snap-mock" }),
    },
    platformPost: {
      upsert: (...args: unknown[]) => mockPlatformPostUpsert(...args),
      findUnique: (...args: unknown[]) =>
        mockPlatformPostFindUnique(...args),
      update: (...args: unknown[]) => mockPlatformPostUpdate(...args),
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
    // NEGATIVE (test 12): the publish mint writes viewCount 0 with NO provider
    // view fetch, so it must NOT stamp the freshness watermark viewsSyncedAt —
    // only a real provider view pull stamps it.
    expect(create.viewsSyncedAt).toBeUndefined();
  });

  it("seeds a null milestone marker on CREATE (0 views = eligible for future crossings)", async () => {
    await trackPublishedPost({
      postTargetId: "tgt-1",
      connectedAccountId: "acc-1",
      platform: "TIKTOK",
      platformPostId: "tt-123",
      caption: "x",
    });

    const { create, update } = mockPlatformPostUpsert.mock.calls[0][0];
    // A Ripple-published post starts at ~0 views, so the seed is null — the
    // post must still get congrats emails when it genuinely crosses 5k+.
    expect(create).toHaveProperty("milestoneEmailedViews", null);
    // The UPDATE branch never touches the marker (markTierEmailed owns it).
    expect(update).not.toHaveProperty("milestoneEmailedViews");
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

  // ─── P2002 race recovery ──────────────────────────────────────────────────
  //
  // A concurrent feed sync can insert the same (connectedAccountId,
  // platformPostId) row between our findUnique and the upsert's create
  // branch. Prisma's upsert is not atomic against that racing insert, so the
  // create branch can still throw P2002 on this hot publish path. The helper
  // must recover by re-reading the racer's row and applying the conditional
  // backfill via a plain update — not let the P2002 escape.
  it("recovers from a concurrent-create P2002 by updating the racer's row (no snapshot → backfill)", async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError(
      "Unique constraint failed",
      { code: "P2002", clientVersion: "test" },
    );
    // findUnique #1 (snapshot decision): we won the read, so no row yet.
    mockPlatformPostFindUnique.mockResolvedValueOnce(null);
    // upsert's create branch loses the race → P2002.
    mockPlatformPostUpsert.mockRejectedValueOnce(p2002);
    // findUnique #2 (recovery re-read): the racer's row, snapshot still null.
    mockPlatformPostFindUnique.mockResolvedValueOnce({
      id: "pp-racer",
      paymentPerVideoSnapshot: null,
      viewBonusesSnapshot: null,
    });
    mockPlatformPostUpdate.mockResolvedValueOnce({ id: "pp-racer" });

    const result = await trackPublishedPost({
      postTargetId: "tgt-1",
      connectedAccountId: "acc-1",
      platform: "YOUTUBE",
      platformPostId: "yt-1",
      caption: "x",
    });

    expect(result.platformPostRowId).toBe("pp-racer");
    const updateArg = mockPlatformPostUpdate.mock.calls[0][0];
    expect(updateArg.where).toEqual({ id: "pp-racer" });
    expect(updateArg.data.scheduledPostTargetId).toBe("tgt-1");
    // Racer had no snapshot → publish-time snapshot is backfilled.
    expect(updateArg.data.paymentPerVideoSnapshot.toString()).toBe("35");
    // Never touches metrics.
    expect(updateArg.data).not.toHaveProperty("viewCount");
  });

  it("recovers from P2002 and does NOT overwrite the racer's existing snapshot", async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError(
      "Unique constraint failed",
      { code: "P2002", clientVersion: "test" },
    );
    mockPlatformPostFindUnique.mockResolvedValueOnce(null);
    mockPlatformPostUpsert.mockRejectedValueOnce(p2002);
    // Racer row already carries a snapshot.
    mockPlatformPostFindUnique.mockResolvedValueOnce({
      id: "pp-racer",
      paymentPerVideoSnapshot: new Prisma.Decimal("20.00"),
      viewBonusesSnapshot: null,
    });
    mockPlatformPostUpdate.mockResolvedValueOnce({ id: "pp-racer" });

    await trackPublishedPost({
      postTargetId: "tgt-1",
      connectedAccountId: "acc-1",
      platform: "INSTAGRAM",
      platformPostId: "ig-1",
      caption: "x",
    });

    const updateArg = mockPlatformPostUpdate.mock.calls[0][0];
    expect(updateArg.data).toEqual({ scheduledPostTargetId: "tgt-1" });
    expect(updateArg.data).not.toHaveProperty("paymentPerVideoSnapshot");
  });

  it("re-throws a non-P2002 error untouched", async () => {
    const boom = new Error("connection lost");
    mockPlatformPostFindUnique.mockResolvedValueOnce(null);
    mockPlatformPostUpsert.mockRejectedValueOnce(boom);

    await expect(
      trackPublishedPost({
        postTargetId: "tgt-1",
        connectedAccountId: "acc-1",
        platform: "INSTAGRAM",
        platformPostId: "ig-1",
        caption: "x",
      }),
    ).rejects.toThrow("connection lost");
    expect(mockPlatformPostUpdate).not.toHaveBeenCalled();
  });
});

// ── Milestone marker seeding (incident 2026-06-11) ──────────────────────────

describe("trackPublishedPost — milestone marker seeding", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPlatformPostUpsert.mockResolvedValue({ id: "pp-1" });
    mockPlatformPostFindUnique.mockResolvedValue(null);
    mockConnectedAccountFindUnique.mockResolvedValue({ campaign: null });
  });

  it("a Ripple-published post (0 views) seeds a null marker so future crossings email", async () => {
    await trackPublishedPost({
      postTargetId: "tgt-1",
      connectedAccountId: "acc-1",
      platform: "TIKTOK",
      platformPostId: "tt-1",
      caption: "fresh",
    });

    const arg = mockPlatformPostUpsert.mock.calls[0][0];
    // Explicit null (not absent): uniform with the sync paths, and pinned so
    // a future refactor can't accidentally seed a fake "already emailed" tier.
    expect(arg.create.milestoneEmailedViews).toBeNull();
  });

  it("the UPDATE branch never touches the marker", async () => {
    await trackPublishedPost({
      postTargetId: "tgt-1",
      connectedAccountId: "acc-1",
      platform: "TIKTOK",
      platformPostId: "tt-1",
      caption: "fresh",
    });

    const arg = mockPlatformPostUpsert.mock.calls[0][0];
    expect(arg.update).not.toHaveProperty("milestoneEmailedViews");
  });
});
