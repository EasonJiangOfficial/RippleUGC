/**
 * lib/drive/recover-targetless-shells.ts — #42 recovery for Drive-imported
 * ScheduledPosts that landed with a Video but zero PostTargets.
 *
 * 2026-07-29 hardening (codex-711): this sweep used to (F1) auto-publish
 * arbitrarily stale content with NO staleness bound, and (F2/F2b) silently
 * DELETE a user's S3 object + Video on rows this repo's abandoned-shell
 * policy protects (campaign/script/reference/Ultra provenance/creativePhase,
 * or a Video shared with another ScheduledPost) — the `!campaignId` branch
 * had ZERO logging. (F10) targets were rebuilt from the folder's CURRENT
 * config even for rows previously dispatched with a DIFFERENT target set.
 * (F12) both a failed S3 delete and a failed Video delete were swallowed
 * while the result still counted the row as "cleared". This suite asserts
 * the actual `where`/argument objects passed to the Prisma mocks (repo
 * history: fake-Prisma tests have passed with silently-ignored `where`
 * clauses), and every non-recoverable branch now files a `recordAlert`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  findManyPosts: vi.fn(),
  countPosts: vi.fn(),
  findFirstFolder: vi.fn(),
  findManyAccounts: vi.fn(),
  $transaction: vi.fn(),
  videoDelete: vi.fn(),
  deleteStorageObject: vi.fn(),
  reEnqueue: vi.fn(),
  recordAlert: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      findMany: (...a: unknown[]) => h.findManyPosts(...a),
      count: (...a: unknown[]) => h.countPosts(...a),
    },
    driveWatchFolder: { findFirst: (...a: unknown[]) => h.findFirstFolder(...a) },
    connectedAccount: { findMany: (...a: unknown[]) => h.findManyAccounts(...a) },
    video: { delete: (...a: unknown[]) => h.videoDelete(...a) },
    $transaction: (...a: unknown[]) => h.$transaction(...a),
  },
}));
vi.mock("@/lib/storage", () => ({
  deleteStorageObject: (...a: unknown[]) => h.deleteStorageObject(...a),
}));
// Fully self-contained mock (no real module load — avoids recover-scheduled.ts's
// own top-level `@/lib/queue` (BullMQ + Redis) and `@/lib/alerts/record` chain).
// hasActiveProductionMarker mirrors the ACTIVE_PRODUCTION_MARKERS predicate
// exactly; MAX_OVERDUE_MS mirrors the 7-day default.
vi.mock("@/lib/posts/recover-scheduled", () => ({
  MAX_OVERDUE_MS: 7 * 24 * 60 * 60 * 1000,
  hasActiveProductionMarker: (post: {
    campaignId: string | null;
    ultraScriptDroppedAt: Date | null;
    script: string | null;
    referenceVideoId: string | null;
    creativePhase: string;
  }) =>
    post.campaignId !== null ||
    post.ultraScriptDroppedAt !== null ||
    post.script !== null ||
    post.referenceVideoId !== null ||
    post.creativePhase !== "NOT_STARTED",
  reEnqueueScheduledPublish: (...a: unknown[]) => h.reEnqueue(...a),
}));
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => h.recordAlert(...a),
  resolveAlert: vi.fn(),
}));

import {
  recoverDriveTargetlessShells,
  TARGETLESS_GRACE_MS,
} from "@/lib/drive/recover-targetless-shells";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

const NOW = Date.UTC(2026, 6, 27, 12, 0, 0);
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Base fixture: a genuine never-dispatched crash orphan (publishJobId null)
 * that carries a campaignId — like every real Drive import — so tests that
 * want the "genuinely abandoned, unprotected" path must EXPLICITLY null out
 * campaignId (and every other marker). That asymmetry is intentional: it is
 * exactly what F2's fix requires — a campaign-linked shell must never be the
 * default "safe to delete" case.
 */
function orphan(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    userId: "user-1",
    campaignId: "camp-1",
    status: "SCHEDULED",
    scheduledAt: new Date(NOW + 60_000),
    publishJobId: null,
    description: "My Clip",
    videoId: "vid-1",
    ultraScriptDroppedAt: null,
    script: null,
    referenceVideoId: null,
    creativePhase: "NOT_STARTED",
    video: {
      id: "vid-1",
      storagePath: "videos/user-1/clip.mp4",
      filename: "My Clip.mp4",
      driveFileId: "drive-file-1",
    },
    ...overrides,
  };
}

/** A fixture with every ACTIVE_PRODUCTION_MARKERS signal cleared — genuinely abandoned. */
function unprotectedOrphan(overrides: Record<string, unknown> = {}) {
  return orphan({ campaignId: null, ...overrides });
}

const EMPTY_RESULT_SHAPE = {
  scanned: 0,
  targetsRestored: 0,
  publishHeldForReview: 0,
  skippedIdentityUnknown: 0,
  skippedProtected: 0,
  clearedForRetry: 0,
  cleanupFailed: 0,
  restoredIds: [] as string[],
  publishHeldForReviewIds: [] as string[],
  skippedIdentityUnknownIds: [] as string[],
  skippedProtectedIds: [] as string[],
  clearedIds: [] as string[],
  cleanupFailedIds: [] as string[],
};

function mockGuardedInsertTransaction(count = 1) {
  h.$transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<number>) => {
      const tx = {
        scheduledPost: {
          findFirst: vi.fn().mockResolvedValue({ id: "post-1" }),
        },
        postTarget: {
          createMany: vi.fn().mockResolvedValue({ count }),
        },
      };
      return fn(tx);
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  h.deleteStorageObject.mockResolvedValue(undefined);
  h.videoDelete.mockResolvedValue({ id: "vid-1" });
  h.reEnqueue.mockResolvedValue(true);
  h.recordAlert.mockResolvedValue(undefined);
  h.countPosts.mockResolvedValue(0); // no sibling ScheduledPost shares the video, by default
  h.findManyAccounts.mockResolvedValue([
    { id: "acc-ig", platform: "INSTAGRAM", username: "creator" },
  ]);
  h.findFirstFolder.mockResolvedValue({
    id: "folder-1",
    postToAccountIds: ["acc-ig"],
    youtubePrivacy: null,
    youtubeCategoryId: null,
    youtubeMadeForKids: null,
    tiktokPrivacyLevel: null,
    tiktokAllowComment: true,
    tiktokAllowDuet: true,
    tiktokAllowStitch: true,
    tiktokIsBrandOrganic: false,
    tiktokIsBrandedContent: false,
    igTrialReelType: null,
  });
});

describe("recoverDriveTargetlessShells", () => {
  it("restores targets from the watch folder and re-enqueues a fresh SCHEDULED post", async () => {
    h.findManyPosts.mockResolvedValue([orphan()]);
    mockGuardedInsertTransaction(1);

    const result = await recoverDriveTargetlessShells(NOW);

    expect(result).toEqual({
      ...EMPTY_RESULT_SHAPE,
      scanned: 1,
      targetsRestored: 1,
      restoredIds: ["post-1"],
    });
    expect(h.reEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        postId: "post-1",
        expectedPublishJobId: null,
        reason: "drive target-less shell recovery",
      }),
    );
    expect(h.videoDelete).not.toHaveBeenCalled();

    // Query must apply the grace floor so we never race an in-flight create.
    const where = h.findManyPosts.mock.calls[0][0].where;
    expect(where.createdAt.lte.getTime()).toBe(NOW - TARGETLESS_GRACE_MS);
    expect(where.video).toEqual({ driveFileId: { not: null } });
    expect(where.targets).toEqual({ none: {} });

    // F13: the guarded insert transaction must not rely on Prisma's 2s default maxWait.
    expect(h.$transaction.mock.calls[0][1]).toEqual({
      maxWait: 5_000,
      timeout: 10_000,
    });
  });

  it("does not re-enqueue PENDING_APPROVAL after restoring targets", async () => {
    h.findManyPosts.mockResolvedValue([orphan({ status: "PENDING_APPROVAL" })]);
    mockGuardedInsertTransaction(1);

    const result = await recoverDriveTargetlessShells(NOW);
    expect(result.targetsRestored).toBe(1);
    expect(h.reEnqueue).not.toHaveBeenCalled();
    expect(h.recordAlert).not.toHaveBeenCalled();
  });

  it("no-ops when there are no orphans", async () => {
    h.findManyPosts.mockResolvedValue([]);
    const result = await recoverDriveTargetlessShells(NOW);
    expect(result).toEqual({ ...EMPTY_RESULT_SHAPE, scanned: 0 });
  });

  // ── F1: never auto-publish stale content ──────────────────────────────
  describe("F1 — publish staleness floor", () => {
    it("holds a restored SCHEDULED post for review instead of publishing when scheduledAt is beyond MAX_OVERDUE_MS", async () => {
      const ancientScheduledAt = new Date(NOW - SEVEN_DAYS_MS - 60_000);
      h.findManyPosts.mockResolvedValue([
        orphan({ scheduledAt: ancientScheduledAt }),
      ]);
      mockGuardedInsertTransaction(1);

      const result = await recoverDriveTargetlessShells(NOW);

      expect(result.targetsRestored).toBe(1);
      expect(result.publishHeldForReview).toBe(1);
      expect(result.publishHeldForReviewIds).toEqual(["post-1"]);
      // The whole point of the fix: NEVER re-enqueue (which would clamp
      // delayMs to 0 and publish immediately) for a post this stale.
      expect(h.reEnqueue).not.toHaveBeenCalled();
      expect(h.recordAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          severity: "WARN",
          source: ALERT_SOURCES.CRON_DRIVE_TARGETLESS_RECOVERY,
          code: ALERT_CODES.DRIVE_TARGETLESS_PUBLISH_HELD,
          entityType: "scheduledPost",
          entityId: "post-1",
        }),
      );
    });

    it("still re-enqueues immediately when the restored post is within MAX_OVERDUE_MS", async () => {
      // Overdue but NOT beyond the floor.
      const withinFloor = new Date(NOW - 60_000);
      h.findManyPosts.mockResolvedValue([orphan({ scheduledAt: withinFloor })]);
      mockGuardedInsertTransaction(1);

      const result = await recoverDriveTargetlessShells(NOW);

      expect(result.publishHeldForReview).toBe(0);
      expect(h.reEnqueue).toHaveBeenCalledTimes(1);
    });
  });

  // ── F10: don't guess a previously-dispatched post's original targets ──
  describe("F10 — identity-unknown rows (previously dispatched)", () => {
    it("leaves a previously-dispatched row (publishJobId set) untouched instead of rebuilding from the folder's current config", async () => {
      h.findManyPosts.mockResolvedValue([
        orphan({ publishJobId: "post-1-old-job" }),
      ]);

      const result = await recoverDriveTargetlessShells(NOW);

      expect(result).toEqual({
        ...EMPTY_RESULT_SHAPE,
        scanned: 1,
        skippedIdentityUnknown: 1,
        skippedIdentityUnknownIds: ["post-1"],
      });
      // Never even attempts to look up the folder / rebuild seeds / delete.
      expect(h.findFirstFolder).not.toHaveBeenCalled();
      expect(h.$transaction).not.toHaveBeenCalled();
      expect(h.videoDelete).not.toHaveBeenCalled();
      expect(h.recordAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          severity: "WARN",
          source: ALERT_SOURCES.CRON_DRIVE_TARGETLESS_RECOVERY,
          code: ALERT_CODES.DRIVE_TARGETLESS_IDENTITY_UNKNOWN,
          entityType: "scheduledPost",
          entityId: "post-1",
        }),
      );
    });
  });

  // ── F2 / F2b: never delete silently, never delete a protected/shared row ─
  describe("F2 — protected rows are surfaced, never deleted", () => {
    it("does NOT delete a shell with no campaignId but another active-production marker (the old zero-logging branch)", async () => {
      h.findManyPosts.mockResolvedValue([
        orphan({ campaignId: null, script: "personal notes" }),
      ]);

      const result = await recoverDriveTargetlessShells(NOW);

      expect(result).toEqual({
        ...EMPTY_RESULT_SHAPE,
        scanned: 1,
        skippedProtected: 1,
        skippedProtectedIds: ["post-1"],
      });
      expect(h.videoDelete).not.toHaveBeenCalled();
      expect(h.deleteStorageObject).not.toHaveBeenCalled();
      expect(h.recordAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          severity: "WARN",
          source: ALERT_SOURCES.CRON_DRIVE_TARGETLESS_RECOVERY,
          code: ALERT_CODES.DRIVE_TARGETLESS_UNRECOVERABLE_PROTECTED,
          entityType: "scheduledPost",
          entityId: "post-1",
          context: expect.objectContaining({ reason: "no-campaign", why: "active-production-marker" }),
        }),
      );
    });

    it("does NOT delete a campaign-linked shell that has no matching DriveWatchFolder", async () => {
      // campaignId set (the realistic case) → protected by the marker, even
      // though the folder lookup itself fails.
      h.findManyPosts.mockResolvedValue([orphan()]);
      h.findFirstFolder.mockResolvedValue(null);

      const result = await recoverDriveTargetlessShells(NOW);

      expect(result.skippedProtected).toBe(1);
      expect(result.clearedForRetry).toBe(0);
      expect(h.videoDelete).not.toHaveBeenCalled();
      expect(h.recordAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          code: ALERT_CODES.DRIVE_TARGETLESS_UNRECOVERABLE_PROTECTED,
          context: expect.objectContaining({ reason: "no-folder" }),
        }),
      );
    });

    it("does NOT delete a campaign-linked shell when no publishable targets can be built", async () => {
      h.findManyPosts.mockResolvedValue([orphan()]);
      h.findManyAccounts.mockResolvedValue([
        { id: "acc-yt", platform: "YOUTUBE", username: "yt" },
      ]);
      h.findFirstFolder.mockResolvedValue({
        id: "folder-1",
        postToAccountIds: ["acc-yt"],
        youtubePrivacy: null,
        youtubeCategoryId: null,
        youtubeMadeForKids: null,
        tiktokPrivacyLevel: null,
        tiktokAllowComment: true,
        tiktokAllowDuet: true,
        tiktokAllowStitch: true,
        tiktokIsBrandOrganic: false,
        tiktokIsBrandedContent: false,
        igTrialReelType: null,
      });

      const result = await recoverDriveTargetlessShells(NOW);

      expect(result.skippedProtected).toBe(1);
      expect(result.clearedForRetry).toBe(0);
      expect(h.videoDelete).not.toHaveBeenCalled();
      expect(h.recordAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          code: ALERT_CODES.DRIVE_TARGETLESS_UNRECOVERABLE_PROTECTED,
          context: expect.objectContaining({ reason: "no-publishable-targets" }),
        }),
      );
    });

    it("deletes the Video + storage of a genuinely abandoned, unprotected shell (no campaign, no other marker)", async () => {
      h.findManyPosts.mockResolvedValue([unprotectedOrphan()]);
      h.findFirstFolder.mockResolvedValue(null); // unrecoverable via "no-folder"

      const result = await recoverDriveTargetlessShells(NOW);

      expect(result).toEqual({
        ...EMPTY_RESULT_SHAPE,
        scanned: 1,
        clearedForRetry: 1,
        clearedIds: ["post-1"],
      });
      expect(h.deleteStorageObject).toHaveBeenCalledWith("videos/user-1/clip.mp4");
      expect(h.videoDelete).toHaveBeenCalledWith({ where: { id: "vid-1" } });
      expect(h.recordAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          severity: "WARN",
          code: ALERT_CODES.DRIVE_TARGETLESS_UNRECOVERABLE_DELETED,
          entityType: "scheduledPost",
          entityId: "post-1",
        }),
      );
    });
  });

  describe("F2b — never delete a Video another ScheduledPost still references", () => {
    it("leaves the Video untouched when another ScheduledPost shares its videoId", async () => {
      h.findManyPosts.mockResolvedValue([unprotectedOrphan()]);
      h.findFirstFolder.mockResolvedValue(null);
      h.countPosts.mockResolvedValue(1); // a sibling ScheduledPost shares this video

      const result = await recoverDriveTargetlessShells(NOW);

      expect(result.skippedProtected).toBe(1);
      expect(result.clearedForRetry).toBe(0);
      expect(h.videoDelete).not.toHaveBeenCalled();
      expect(h.deleteStorageObject).not.toHaveBeenCalled();
      // The sibling check must be scoped to the SAME video, excluding this post.
      expect(h.countPosts).toHaveBeenCalledWith({
        where: { videoId: "vid-1", id: { not: "post-1" } },
      });
      expect(h.recordAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          code: ALERT_CODES.DRIVE_TARGETLESS_UNRECOVERABLE_PROTECTED,
          context: expect.objectContaining({ why: "shared-video", siblingCount: 1 }),
        }),
      );
    });
  });

  // ── F12: a failed delete must not silently count as "cleared" ─────────
  describe("F12 — cleanup failures are reported, not swallowed", () => {
    it("reports cleanupFailed (not clearedForRetry) when the Video delete throws", async () => {
      h.findManyPosts.mockResolvedValue([unprotectedOrphan()]);
      h.findFirstFolder.mockResolvedValue(null);
      h.videoDelete.mockRejectedValue(new Error("db unavailable"));

      const result = await recoverDriveTargetlessShells(NOW);

      expect(result.cleanupFailed).toBe(1);
      expect(result.cleanupFailedIds).toEqual(["post-1"]);
      expect(result.clearedForRetry).toBe(0);
      expect(h.recordAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          severity: "ERROR",
          code: ALERT_CODES.DRIVE_TARGETLESS_CLEANUP_FAILED,
          entityType: "video",
          entityId: "vid-1",
          context: expect.objectContaining({ videoDeleteFailed: true }),
        }),
      );
    });

    it("reports cleanupFailed when the storage delete throws even though the Video delete succeeds", async () => {
      h.findManyPosts.mockResolvedValue([unprotectedOrphan()]);
      h.findFirstFolder.mockResolvedValue(null);
      h.deleteStorageObject.mockRejectedValue(new Error("S3 unavailable"));

      const result = await recoverDriveTargetlessShells(NOW);

      expect(result.cleanupFailed).toBe(1);
      expect(result.clearedForRetry).toBe(0);
      // The Video delete must still be attempted even though storage failed.
      expect(h.videoDelete).toHaveBeenCalledWith({ where: { id: "vid-1" } });
      expect(h.recordAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          code: ALERT_CODES.DRIVE_TARGETLESS_CLEANUP_FAILED,
          context: expect.objectContaining({ storageFailed: true, videoDeleteFailed: false }),
        }),
      );
    });
  });
});
