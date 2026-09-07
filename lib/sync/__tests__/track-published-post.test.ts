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
const mockRecordAlert = vi.fn();

vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
  }),
);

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

  it("persists permalinkUrl on CREATE when the caller supplies one", async () => {
    await trackPublishedPost({
      postTargetId: "tgt-1",
      connectedAccountId: "acc-1",
      platform: "TIKTOK",
      platformPostId: "7412345678901234567",
      caption: "x",
      permalinkUrl: "https://www.tiktok.com/@tt_handle/video/7412345678901234567",
    });

    const { create } = mockPlatformPostUpsert.mock.calls[0][0];
    expect(create.permalinkUrl).toBe(
      "https://www.tiktok.com/@tt_handle/video/7412345678901234567",
    );
  });

  it("backfills permalinkUrl on UPDATE when the caller supplies one", async () => {
    mockPlatformPostFindUnique.mockResolvedValueOnce({
      paymentPerVideoSnapshot: new Prisma.Decimal("20.00"),
      viewBonusesSnapshot: null,
    });

    await trackPublishedPost({
      postTargetId: "tgt-9",
      connectedAccountId: "acc-1",
      platform: "TIKTOK",
      platformPostId: "7412345678901234567",
      caption: "x",
      permalinkUrl: "https://www.tiktok.com/@tt_handle/video/7412345678901234567",
    });

    const { update } = mockPlatformPostUpsert.mock.calls[0][0];
    expect(update.permalinkUrl).toBe(
      "https://www.tiktok.com/@tt_handle/video/7412345678901234567",
    );
    expect(update.scheduledPostTargetId).toBe("tgt-9");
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

// ── Prisma payload schema conformance (incident 2026-07-23) ─────────────────
//
// ROOT CAUSE THIS PINS: `loadCampaignPaySnapshot` returns snapshot COLUMNS
// plus non-column "ride-alongs" (campaignViewFreezeDays — the campaign's LIVE
// counting-window policy, deliberately never snapshotted). This writer spread
// the whole object into `create`/`update`, so Prisma rejected the entire
// upsert with `Unknown argument \`campaignViewFreezeDays\`` — a
// PrismaClientValidationError, which is NOT a PrismaClientKnownRequestError
// and so falls straight past the P2002 recovery to the callers, all of which
// swallow it. Publishing succeeded; the post got no view/earnings tracking.
//
// The guard is driven by the REAL Prisma DMMF rather than a hand-copied field
// list, so it fails for ANY future non-column field added to the snapshot
// interface — not just this one. That is the durable fix; the destructure in
// the source is only the instance repair.
const PLATFORM_POST_FIELDS: ReadonlySet<string> = new Set(
  Prisma.dmmf.datamodel.models
    .find((m) => m.name === "PlatformPost")!
    .fields.map((f) => f.name),
);

/** Keys in `payload` that are not real PlatformPost model fields. */
function unknownArgs(payload: Record<string, unknown>): string[] {
  return Object.keys(payload).filter((k) => !PLATFORM_POST_FIELDS.has(k));
}

describe("trackPublishedPost — Prisma payload contains only real columns", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPlatformPostUpsert.mockResolvedValue({ id: "pp-1" });
    mockPlatformPostFindUnique.mockResolvedValue(null);
    mockConnectedAccountFindUnique.mockResolvedValue({
      campaign: {
        paymentPerVideo: new Prisma.Decimal("35.00"),
        basePayMinViews: 1000,
        viewBonuses: [{ views: 10000, bonus: 5 }],
        viewBonusMode: "REPLACE",
        // The ride-along that broke the mint: a LIVE campaign policy that has
        // no PlatformPost column and must never reach the Prisma payload.
        viewFreezeDays: 30,
      },
    });
  });

  // Sanity: the guard is only meaningful if the field genuinely is not a
  // column. If someone ever adds it to the schema this test tells them the
  // guard has gone vacuous rather than silently passing forever.
  it("campaignViewFreezeDays is not a PlatformPost column (guard is not vacuous)", () => {
    expect(PLATFORM_POST_FIELDS.has("campaignViewFreezeDays")).toBe(false);
    expect(PLATFORM_POST_FIELDS.has("paymentPerVideoSnapshot")).toBe(true);
  });

  // Every platform, because the ride-along is platform-independent: it is
  // present on EVERY snapshot (including the no-campaign EMPTY_SNAPSHOT), so
  // the mint failed 100% of the time on all four platforms — which is exactly
  // what production showed (TIKTOK/INSTAGRAM/YOUTUBE/FACEBOOK all affected).
  it.each(["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"] as const)(
    "CREATE payload for %s carries no non-column args",
    async (platform) => {
      await trackPublishedPost({
        postTargetId: "tgt-1",
        connectedAccountId: "acc-1",
        platform,
        platformPostId: `${platform}-1`,
        caption: "x",
      });

      const { create } = mockPlatformPostUpsert.mock.calls[0][0];
      expect(unknownArgs(create)).toEqual([]);
    },
  );

  it("UPDATE payload carries no non-column args when backfilling a snapshot", async () => {
    // Existing row with NO snapshot → the update branch spreads the snapshot
    // too, so the ride-along leaked into BOTH payloads.
    mockPlatformPostFindUnique.mockResolvedValueOnce({
      paymentPerVideoSnapshot: null,
      viewBonusesSnapshot: null,
    });

    await trackPublishedPost({
      postTargetId: "tgt-1",
      connectedAccountId: "acc-1",
      platform: "YOUTUBE",
      platformPostId: "yt-1",
      caption: "x",
    });

    const { update } = mockPlatformPostUpsert.mock.calls[0][0];
    expect(unknownArgs(update)).toEqual([]);
  });

  it("the P2002 recovery update also carries no non-column args", async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError(
      "Unique constraint failed",
      { code: "P2002", clientVersion: "test" },
    );
    mockPlatformPostFindUnique.mockResolvedValueOnce(null);
    mockPlatformPostUpsert.mockRejectedValueOnce(p2002);
    mockPlatformPostFindUnique.mockResolvedValueOnce({
      id: "pp-racer",
      paymentPerVideoSnapshot: null,
      viewBonusesSnapshot: null,
    });
    mockPlatformPostUpdate.mockResolvedValueOnce({ id: "pp-racer" });

    await trackPublishedPost({
      postTargetId: "tgt-1",
      connectedAccountId: "acc-1",
      platform: "TIKTOK",
      platformPostId: "tt-1",
      caption: "x",
    });

    expect(unknownArgs(mockPlatformPostUpdate.mock.calls[0][0].data)).toEqual(
      [],
    );
  });

  // End-to-end reproduction: a schema-AWARE mock that rejects unknown args the
  // way real Prisma does. The pre-existing suite's mock accepts any object, so
  // it could never have caught this — that is why the bug shipped green.
  it("mint succeeds against a schema-aware Prisma mock (the production failure)", async () => {
    mockPlatformPostUpsert.mockImplementation((args: Record<string, never>) => {
      for (const branch of ["create", "update"] as const) {
        const bad = unknownArgs(
          (args[branch] ?? {}) as Record<string, unknown>,
        );
        if (bad.length > 0) {
          return Promise.reject(
            new Prisma.PrismaClientValidationError(
              `Unknown argument \`${bad[0]}\`. Available options are marked with ?.`,
              { clientVersion: "test" },
            ),
          );
        }
      }
      return Promise.resolve({ id: "pp-1" });
    });

    await expect(
      trackPublishedPost({
        postTargetId: "tgt-1",
        connectedAccountId: "acc-1",
        platform: "TIKTOK",
        platformPostId: "tt-1",
        caption: "x",
      }),
    ).resolves.toEqual({ platformPostRowId: "pp-1" });
  });
});

// ── Failed mints must be LOUD (incident 2026-07-23) ─────────────────────────
//
// Every caller swallows a tracking failure so the already-live post is still
// reported published. That is why this ran two days unnoticed. The helper now
// files a durable SystemAlert before re-throwing.
describe("trackPublishedPost — records an alert when the mint genuinely fails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPlatformPostUpsert.mockResolvedValue({ id: "pp-1" });
    mockPlatformPostFindUnique.mockResolvedValue(null);
    mockConnectedAccountFindUnique.mockResolvedValue({ campaign: null });
    mockRecordAlert.mockResolvedValue(undefined);
  });

  it("files an alert with the ids needed to reconcile, then re-throws", async () => {
    const boom = new Prisma.PrismaClientValidationError("Unknown argument `x`", {
      clientVersion: "test",
    });
    mockPlatformPostFindUnique.mockResolvedValueOnce(null);
    mockPlatformPostUpsert.mockRejectedValueOnce(boom);

    await expect(
      trackPublishedPost({
        postTargetId: "tgt-77",
        connectedAccountId: "acc-1",
        platform: "TIKTOK",
        platformPostId: "tt-9",
        caption: "secret caption",
      }),
    ).rejects.toBe(boom);

    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    const alert = mockRecordAlert.mock.calls[0][0];
    expect(alert.severity).toBe("ERROR");
    expect(alert.code).toBe("PUBLISH_PLATFORM_POST_MINT_FAILED");
    expect(alert.entityType).toBe("PostTarget");
    expect(alert.entityId).toBe("tgt-77");
    expect(alert.error).toBe(boom);
    expect(alert.context).toEqual({
      platform: "TIKTOK",
      platformPostId: "tt-9",
      connectedAccountId: "acc-1",
    });
    // The alert is admin-visible: user content must not ride along in it.
    expect(JSON.stringify(alert.context)).not.toContain("secret caption");
  });

  it("does NOT alert when the P2002 race was recovered (that is not a failure)", async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError(
      "Unique constraint failed",
      { code: "P2002", clientVersion: "test" },
    );
    mockPlatformPostFindUnique.mockResolvedValueOnce(null);
    mockPlatformPostUpsert.mockRejectedValueOnce(p2002);
    mockPlatformPostFindUnique.mockResolvedValueOnce({
      id: "pp-racer",
      paymentPerVideoSnapshot: null,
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

    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("alerts when a P2002 fires but the racer row cannot be re-read", async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError(
      "Unique constraint failed",
      { code: "P2002", clientVersion: "test" },
    );
    mockPlatformPostFindUnique.mockResolvedValueOnce(null);
    mockPlatformPostUpsert.mockRejectedValueOnce(p2002);
    // Recovery re-read finds nothing (row deleted between insert and re-read).
    mockPlatformPostFindUnique.mockResolvedValueOnce(null);

    await expect(
      trackPublishedPost({
        postTargetId: "tgt-1",
        connectedAccountId: "acc-1",
        platform: "INSTAGRAM",
        platformPostId: "ig-1",
        caption: "x",
      }),
    ).rejects.toBe(p2002);

    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockPlatformPostUpdate).not.toHaveBeenCalled();
  });
});
