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
  deleteStorageObject: vi.fn(),
  reEnqueue: vi.fn(),
  recordAlert: vi.fn(),
  // ── inside the guarded target-INSERT transaction ──
  txFindFirst: vi.fn(),
  txCreateMany: vi.fn(),
  // ── inside the F16 delete-CLAIM transaction ──
  txQueryRaw: vi.fn(),
  txFindUnique: vi.fn(),
  txCountPosts: vi.fn(),
  txVideoDeleteMany: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      findMany: (...a: unknown[]) => h.findManyPosts(...a),
      count: (...a: unknown[]) => h.countPosts(...a),
    },
    driveWatchFolder: { findMany: async (...a: unknown[]) => { const folder = await h.findFirstFolder(...a); return folder ? [folder] : []; } },
    connectedAccount: { findMany: (...a: unknown[]) => h.findManyAccounts(...a) },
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
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => h.recordAlert(...a),
    resolveAlert: vi.fn(),
  }),
);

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
    editorState: "NOT_STARTED",
    editedVideoId: null,
    editedByUserId: null,
    editStartedAt: null,
    editClaimDueAt: null,
    editDeliveryDueAt: null,
    batchEditRequestId: null,
    editTask: null,
    _count: { editAssets: 0, editDeliveries: 0, revisionEvents: 0, editBreaks: 0, plannedEditRequests: 0 },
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
  skippedStale: 0,
  restoredIds: [] as string[],
  publishHeldForReviewIds: [] as string[],
  skippedIdentityUnknownIds: [] as string[],
  skippedProtectedIds: [] as string[],
  clearedIds: [] as string[],
  cleanupFailedIds: [] as string[],
  skippedStaleIds: [] as string[],
};

/**
 * The row the F16 delete-claim transaction RE-READS under its FOR UPDATE lock.
 * Defaults describe a still-abandoned, still-target-less, still-unprotected
 * row — i.e. "the snapshot was accurate, the delete is safe". Tests that model
 * the race override the field that changed under the sweep.
 */
function freshRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    videoId: "vid-1",
    campaignId: null,
    publishJobId: null,
    ultraScriptDroppedAt: null,
    script: null,
    referenceVideoId: null,
    creativePhase: "NOT_STARTED",
    editorState: "NOT_STARTED",
    editedVideoId: null,
    editedByUserId: null,
    editStartedAt: null,
    editClaimDueAt: null,
    editDeliveryDueAt: null,
    batchEditRequestId: null,
    editTask: null,
    _count: { targets: 0, editAssets: 0, editDeliveries: 0, revisionEvents: 0, editBreaks: 0, plannedEditRequests: 0 },
    ...overrides,
  };
}

/**
 * ONE `$transaction` mock for BOTH interactive transactions the module opens —
 * the guarded target insert and the F16 delete claim — since the real module
 * calls the same `prisma.$transaction`. Each hoisted mock below is the tx-scoped
 * client method the real code calls, so a test can drive either path.
 */
function mockTransactions() {
  h.$transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        driveWatchFolder: { findUnique: () => h.findFirstFolder() },
        connectedAccount: { findMany: () => h.findManyAccounts() },
        campaign: { findUnique: async () => ({ userId: "user-1", archivedAt: null, fulfilment: "NORMAL" }) },
        $queryRaw: (...a: unknown[]) => h.txQueryRaw(...a),
        scheduledPost: {
          findFirst: (...a: unknown[]) => h.txFindFirst(...a),
          findUnique: (...a: unknown[]) => h.txFindUnique(...a),
          count: (...a: unknown[]) => h.txCountPosts(...a),
        },
        postTarget: { createMany: (...a: unknown[]) => h.txCreateMany(...a) },
        video: { deleteMany: (...a: unknown[]) => h.txVideoDeleteMany(...a) },
      };
      return fn(tx);
    },
  );
}

/** Back-compat shim for the pre-F16 tests: sets the insert tx's created count. */
function mockGuardedInsertTransaction(count = 1) {
  mockTransactions();
  h.txCreateMany.mockResolvedValue({ count });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockTransactions();
  h.deleteStorageObject.mockResolvedValue(undefined);
  h.txQueryRaw.mockResolvedValue([{ id: "post-1" }]);
  h.txFindFirst.mockResolvedValue({ id: "post-1" });
  h.txCreateMany.mockResolvedValue({ count: 1 });
  h.txFindUnique.mockResolvedValue(freshRow());
  h.txCountPosts.mockResolvedValue(0);
  h.txVideoDeleteMany.mockResolvedValue({ count: 1 });
  h.reEnqueue.mockResolvedValue(true);
  h.recordAlert.mockResolvedValue(undefined);
  h.countPosts.mockResolvedValue(0); // no sibling ScheduledPost shares the video, by default
  h.findManyAccounts.mockResolvedValue([
    { id: "acc-ig", platform: "INSTAGRAM", username: "creator" },
  ]);
  h.findFirstFolder.mockResolvedValue({
    id: "folder-1",
    userId: "user-1", campaignId: "camp-1", updatedAt: new Date(NOW), isActive: true, premiumRail: null,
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
  it("holds a legacy boosted Facebook selection without aborting the next shell", async () => {
    h.findManyPosts.mockResolvedValue([orphan({ premiumRail: true }), orphan({ id: "post-2" })]);
    h.findManyAccounts.mockResolvedValueOnce([{ id: "fb", platform: "FACEBOOK", username: "creator" }]);
    const result = await recoverDriveTargetlessShells(NOW);
    expect(result.skippedIdentityUnknownIds).toContain("post-1");
    expect(result.targetsRestored).toBe(1);
    expect(h.deleteStorageObject).not.toHaveBeenCalled();
    expect(h.recordAlert).toHaveBeenCalledWith(expect.objectContaining({ entityId: "post-1", message: expect.stringContaining("Instagram") }));
  });
  it("restores a boosted shell's Instagram target as NULL: it follows the deal until Swello authorization", async () => {
    h.findManyPosts.mockResolvedValue([orphan({ premiumRail: true })]);
    // The insert tx has no postTarget.findMany/updateMany: a recovery-time stamp would throw here.
    const result = await recoverDriveTargetlessShells(NOW);
    expect(result.targetsRestored).toBe(1);
    expect(h.txCreateMany).toHaveBeenCalledWith({ data: [{ connectedAccountId: "acc-ig", status: "SCHEDULED", scheduledPostId: "post-1" }], skipDuplicates: true });
  });
  it("never creates boosted YouTube Swello consent from the folder's current settings", async () => {
    h.findManyPosts.mockResolvedValue([orphan({ premiumRail: true })]);
    h.findManyAccounts.mockResolvedValueOnce([{ id: "acc-ig", platform: "INSTAGRAM", username: "creator" }, { id: "acc-yt", platform: "YOUTUBE", username: "yt" }]);
    const folder = await h.findFirstFolder();
    h.findFirstFolder.mockResolvedValue({ ...folder, youtubePrivacy: "public", youtubeMadeForKids: false });
    const result = await recoverDriveTargetlessShells(NOW);
    expect(result.targetsRestored).toBe(1);
    expect(h.txCreateMany).toHaveBeenCalledWith({ data: [{ connectedAccountId: "acc-ig", status: "SCHEDULED", scheduledPostId: "post-1" }], skipDuplicates: true });
  });
  it("holds a boosted YouTube-only shell for review instead of deleting it", async () => {
    h.findManyPosts.mockResolvedValue([orphan({ premiumRail: true })]);
    h.findManyAccounts.mockResolvedValueOnce([{ id: "acc-yt", platform: "YOUTUBE", username: "yt" }]);
    const folder = await h.findFirstFolder();
    h.findFirstFolder.mockResolvedValue({ ...folder, youtubePrivacy: "public", youtubeMadeForKids: false });
    const result = await recoverDriveTargetlessShells(NOW);
    expect(result.skippedIdentityUnknownIds).toContain("post-1");
    expect(h.txCreateMany).not.toHaveBeenCalled();
    expect(h.deleteStorageObject).not.toHaveBeenCalled();
  });
  it("holds unknown historical intent instead of inheriting current folder consent", async () => {
    h.findManyPosts.mockResolvedValue([orphan()]);
    const folder = await h.findFirstFolder();
    h.findFirstFolder.mockResolvedValue({ ...folder, swelloUseAccountDefaults: true });
    const result = await recoverDriveTargetlessShells(NOW);
    expect(result.skippedIdentityUnknown).toBe(1);
    expect(h.txCreateMany).not.toHaveBeenCalled();
    expect(h.reEnqueue).not.toHaveBeenCalled();
    expect(h.deleteStorageObject).not.toHaveBeenCalled();
  });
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
    expect(h.txVideoDeleteMany).not.toHaveBeenCalled();

    // Query must apply the grace floor so we never race an in-flight create.
    const where = h.findManyPosts.mock.calls[0][0].where;
    expect(h.findManyPosts.mock.calls[0][0].select.premiumRail).toBe(true);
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
      expect(h.txVideoDeleteMany).not.toHaveBeenCalled();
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
    it("protects creator footage even when the planner phase was never moved", async () => {
      h.findManyPosts.mockResolvedValue([unprotectedOrphan({ _count: { editAssets: 1, editDeliveries: 0, revisionEvents: 0, editBreaks: 0, plannedEditRequests: 0 } })]);
      const result = await recoverDriveTargetlessShells(NOW);
      expect(result.skippedProtected).toBe(1);
      expect(h.txVideoDeleteMany).not.toHaveBeenCalled();
    });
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
      expect(h.txVideoDeleteMany).not.toHaveBeenCalled();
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
      expect(h.txVideoDeleteMany).not.toHaveBeenCalled();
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
      expect(h.txVideoDeleteMany).not.toHaveBeenCalled();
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
      expect(h.txVideoDeleteMany).toHaveBeenCalledWith({ where: { id: "vid-1" } });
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
      expect(h.txVideoDeleteMany).not.toHaveBeenCalled();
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
      h.txVideoDeleteMany.mockRejectedValue(new Error("db unavailable"));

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
      // The Video row is claimed FIRST now (F16), so it is gone even though the
      // storage delete that follows the commit failed — reported, not swallowed.
      expect(h.txVideoDeleteMany).toHaveBeenCalledWith({ where: { id: "vid-1" } });
      expect(h.recordAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          code: ALERT_CODES.DRIVE_TARGETLESS_CLEANUP_FAILED,
          context: expect.objectContaining({ storageFailed: true, videoDeleteFailed: false }),
        }),
      );
    });
  });

  // ── F16: the delete must revalidate under a row lock, never act on the
  //         sweep's opening snapshot (2026-07-30 cross-review) ─────────────
  //
  // Every test here drives the SAME interleaving: the sweep's `findMany`
  // snapshot said "abandoned, unprotected, target-less", and then — during the
  // many awaits before the delete decision — the row changed and COMMITTED.
  // The old code deleted the Video from the stale snapshot and the cascade
  // (`ScheduledPost.video onDelete: Cascade`) destroyed the recovered post and
  // its targets. Nothing may be deleted in any of these.
  describe("F16 — revalidate under FOR UPDATE before deleting", () => {
    /** The unprotected-snapshot setup every test below starts from. */
    function abandonedSnapshot() {
      h.findManyPosts.mockResolvedValue([unprotectedOrphan()]);
      h.findFirstFolder.mockResolvedValue(null); // unrecoverable via "no-folder"
    }

    it("takes a FOR UPDATE lock on the post BEFORE re-reading it, and re-reads before deleting", async () => {
      abandonedSnapshot();

      await recoverDriveTargetlessShells(NOW);

      expect(h.txQueryRaw).toHaveBeenCalledTimes(1);
      // The lock must be a real FOR UPDATE on THIS post — a plain re-read under
      // read-committed would still miss a concurrent PostTarget insert.
      const [strings, ...values] = h.txQueryRaw.mock.calls[0] as [
        string[],
        ...unknown[],
      ];
      expect(strings.join("?")).toMatch(/SELECT [\s\S]*FROM "ScheduledPost"[\s\S]*FOR UPDATE/);
      expect(values).toEqual(["post-1"]);
      // Lock → re-read → delete, in that order.
      expect(h.txQueryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        h.txFindUnique.mock.invocationCallOrder[0],
      );
      expect(h.txFindUnique.mock.invocationCallOrder[0]).toBeLessThan(
        h.txVideoDeleteMany.mock.invocationCallOrder[0],
      );
      // And the storage object is only freed AFTER the row is claimed — the old
      // order destroyed the user's file before anything confirmed it was safe.
      expect(h.txVideoDeleteMany.mock.invocationCallOrder[0]).toBeLessThan(
        h.deleteStorageObject.mock.invocationCallOrder[0],
      );
      // The claim tx must not rely on Prisma's 2s default maxWait either.
      expect(h.$transaction.mock.calls[0][1]).toEqual({
        maxWait: 5_000,
        timeout: 10_000,
      });
    });

    it("does NOT delete when the user rebuilt the post's targets after the snapshot", async () => {
      abandonedSnapshot();
      // The concurrent PATCH committed: this post has targets again.
      h.txFindUnique.mockResolvedValue(freshRow({ _count: { targets: 2 } }));

      const result = await recoverDriveTargetlessShells(NOW);

      expect(result).toEqual({
        ...EMPTY_RESULT_SHAPE,
        scanned: 1,
        skippedStale: 1,
        skippedStaleIds: ["post-1"],
      });
      expect(h.txVideoDeleteMany).not.toHaveBeenCalled();
      expect(h.deleteStorageObject).not.toHaveBeenCalled();
      expect(h.recordAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          severity: "WARN",
          code: ALERT_CODES.DRIVE_TARGETLESS_UNRECOVERABLE_PROTECTED,
          context: expect.objectContaining({
            why: "targets-recovered",
            revalidated: true,
          }),
        }),
      );
    });

    it("does NOT delete when a campaign was attached after the snapshot", async () => {
      abandonedSnapshot();
      h.txFindUnique.mockResolvedValue(freshRow({ campaignId: "camp-9" }));

      const result = await recoverDriveTargetlessShells(NOW);

      expect(result.skippedStale).toBe(1);
      expect(result.clearedForRetry).toBe(0);
      expect(h.txVideoDeleteMany).not.toHaveBeenCalled();
      expect(h.deleteStorageObject).not.toHaveBeenCalled();
      expect(h.recordAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({ why: "production-marker-appeared" }),
        }),
      );
    });

    it("does NOT delete when an editing request was linked after the snapshot", async () => {
      abandonedSnapshot();
      h.txFindUnique.mockResolvedValue(freshRow({ batchEditRequestId: "edit-request-1" }));
      const result = await recoverDriveTargetlessShells(NOW);
      expect(result.skippedStale).toBe(1);
      expect(h.txVideoDeleteMany).not.toHaveBeenCalled();
      expect(h.deleteStorageObject).not.toHaveBeenCalled();
    });

    it("does NOT delete when a script was dropped on the row after the snapshot", async () => {
      abandonedSnapshot();
      h.txFindUnique.mockResolvedValue(freshRow({ script: "hook / body / cta" }));

      const result = await recoverDriveTargetlessShells(NOW);

      expect(result.skippedStale).toBe(1);
      expect(h.txVideoDeleteMany).not.toHaveBeenCalled();
    });

    it("does NOT delete when the row was dispatched after the snapshot", async () => {
      abandonedSnapshot();
      h.txFindUnique.mockResolvedValue(freshRow({ publishJobId: "job-9" }));

      const result = await recoverDriveTargetlessShells(NOW);

      expect(result.skippedStale).toBe(1);
      expect(h.txVideoDeleteMany).not.toHaveBeenCalled();
      expect(h.recordAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({ why: "dispatched-since-snapshot" }),
        }),
      );
    });

    it("does NOT delete when the post's videoId moved to a different Video", async () => {
      abandonedSnapshot();
      h.txFindUnique.mockResolvedValue(freshRow({ videoId: "vid-other" }));

      const result = await recoverDriveTargetlessShells(NOW);

      expect(result.skippedStale).toBe(1);
      expect(h.txVideoDeleteMany).not.toHaveBeenCalled();
      expect(h.recordAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({ why: "video-reattached" }),
        }),
      );
    });

    it("does NOT delete when the whole row disappeared between the snapshot and the claim", async () => {
      abandonedSnapshot();
      h.txFindUnique.mockResolvedValue(null);

      const result = await recoverDriveTargetlessShells(NOW);

      expect(result.skippedStale).toBe(1);
      expect(result.cleanupFailed).toBe(0);
      expect(h.txVideoDeleteMany).not.toHaveBeenCalled();
      expect(h.deleteStorageObject).not.toHaveBeenCalled();
      expect(h.recordAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({ why: "post-already-gone" }),
        }),
      );
    });

    it("re-checks F2b INSIDE the lock — a sibling post that appeared after the pre-check still saves the Video", async () => {
      abandonedSnapshot();
      h.countPosts.mockResolvedValue(0); // pre-check saw no sibling…
      h.txCountPosts.mockResolvedValue(1); // …but one committed before the claim

      const result = await recoverDriveTargetlessShells(NOW);

      expect(result.skippedStale).toBe(1);
      expect(h.txVideoDeleteMany).not.toHaveBeenCalled();
      expect(h.txCountPosts).toHaveBeenCalledWith({
        where: { videoId: "vid-1", id: { not: "post-1" } },
      });
      expect(h.recordAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({ why: "shared-video" }),
        }),
      );
    });

    it("does NOT touch storage when the claim transaction itself fails (nothing was claimed)", async () => {
      abandonedSnapshot();
      h.txQueryRaw.mockRejectedValue(
        new Error("Transaction already closed (P2028)"),
      );

      const result = await recoverDriveTargetlessShells(NOW);

      expect(result.cleanupFailed).toBe(1);
      expect(result.cleanupFailedIds).toEqual(["post-1"]);
      expect(result.clearedForRetry).toBe(0);
      // The Video row still references storagePath, so the object must survive.
      expect(h.deleteStorageObject).not.toHaveBeenCalled();
      expect(h.recordAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          severity: "ERROR",
          code: ALERT_CODES.DRIVE_TARGETLESS_CLEANUP_FAILED,
          context: expect.objectContaining({ videoDeleteFailed: true }),
        }),
      );
    });
  });

  // ── F17: a peer replica winning the same delete is BENIGN ──────────────
  describe("F17 — a Video a peer sweep already deleted is not a failure", () => {
    it("counts an already-deleted Video as cleared, frees its storage, and files NO cleanup-failed alert", async () => {
      h.findManyPosts.mockResolvedValue([unprotectedOrphan()]);
      h.findFirstFolder.mockResolvedValue(null);
      // A peer replica's sweep deleted the row first: deleteMany matches nothing
      // instead of throwing Prisma P2025 (which used to raise a spurious
      // DRIVE_TARGETLESS_CLEANUP_FAILED ERROR alert).
      h.txVideoDeleteMany.mockResolvedValue({ count: 0 });

      const result = await recoverDriveTargetlessShells(NOW);

      expect(result.clearedForRetry).toBe(1);
      expect(result.cleanupFailed).toBe(0);
      expect(result.skippedStale).toBe(0);
      expect(h.deleteStorageObject).toHaveBeenCalledWith("videos/user-1/clip.mp4");
      expect(h.recordAlert).not.toHaveBeenCalledWith(
        expect.objectContaining({
          code: ALERT_CODES.DRIVE_TARGETLESS_CLEANUP_FAILED,
        }),
      );
    });
  });
});
