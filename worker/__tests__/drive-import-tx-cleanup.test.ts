/**
 * Tests for the drive-watch poller's new-row import transaction cleanup
 * (worker/index.ts, ~line 4833) — F4 + F13 of the 2026-07-29 sweeper
 * hardening (codex-711).
 *
 * F4: the ScheduledPost+targets transaction runs AFTER the Video row (and its
 * (userId, driveFileId) dedupe marker) has already been created. Postgres
 * guarantees a full rollback of the transaction on any thrown error (P2028
 * maxWait exceeded, P2034 deadlock/serialization conflict, a connection
 * blip) — but the Video created BEFORE the transaction is untouched by that
 * rollback. Previously a failure here just logged "Failed to process",
 * stranding the Video + its dedupe marker forever: the marker blocks every
 * future poll from re-importing this file, silently losing the delivery
 * with no ScheduledPost, no cleanup, and no alert. The fix cleans up
 * unconditionally on failure (best-effort storage delete + Video delete)
 * and records a DRIVE_IMPORT_TX_FAILED alert, then signals the caller to
 * skip downstream dispatch/sync/tracking (`post === null`).
 *
 * F13: the transaction now passes explicit `{ maxWait: 5_000, timeout:
 * 10_000 }` instead of relying on Prisma's 2s default maxWait, which was
 * observed to throw P2028 under pool pressure.
 *
 * worker/index.ts has top-level side effects (BullMQ Workers registered on
 * import), so this test mirrors the transaction+cleanup block rather than
 * importing the module — the same pattern as drive-watch-archived-skip.test.ts
 * and drive-slot-fill.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  $transaction: vi.fn(),
  videoDelete: vi.fn(),
  deleteStorageObject: vi.fn(),
  recordAlert: vi.fn(),
}));

/** The exact options the real transaction call passes (F13). */
export const DRIVE_IMPORT_TX_OPTIONS = { maxWait: 5_000, timeout: 10_000 };

/**
 * Mirror of the worker/index.ts new-row-import block: runs the create
 * transaction, and on failure cleans up the pre-created Video + storage
 * object (best effort, independently) before recording an alert. Returns
 * the created post, or null on failure (the real code `continue`s the file
 * loop on null — never runs dispatch/sync/tracking for it).
 */
async function createScheduledPostWithTargetsTx(opts: {
  fileName: string;
  folderId: string;
  campaignId: string;
  creatorUserId: string;
  videoId: string;
  storagePath: string;
  runTx: () => Promise<{ id: string }>;
}): Promise<{ id: string } | null> {
  const post = await h
    .$transaction(opts.runTx, DRIVE_IMPORT_TX_OPTIONS)
    .catch(async (err: unknown) => {
      await h.deleteStorageObject(opts.storagePath).catch(() => {});
      await h.videoDelete({ where: { id: opts.videoId } }).catch(() => {});
      await h.recordAlert({
        severity: "ERROR",
        source: "cron/drive-watch",
        code: "drive/import-tx-failed",
        message: `Drive import transaction FAILED for "${opts.fileName}" (folder ${opts.folderId}) after its Video was pre-created — cleaned up the stranded video so the next poll re-imports it instead of silently losing the delivery.`,
        error: err,
        entityType: "video",
        entityId: opts.videoId,
        context: {
          fileName: opts.fileName,
          folderId: opts.folderId,
          campaignId: opts.campaignId,
          creatorUserId: opts.creatorUserId,
        },
      });
      return null;
    });
  return post;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.deleteStorageObject.mockResolvedValue(undefined);
  h.videoDelete.mockResolvedValue({ id: "vid-1" });
  h.recordAlert.mockResolvedValue(undefined);
});

describe("drive-watch new-row import transaction — F4 cleanup on failure", () => {
  it("returns the created post and does NOT clean up when the transaction succeeds", async () => {
    h.$transaction.mockImplementation(async (fn: () => Promise<{ id: string }>) =>
      fn(),
    );
    const runTx = vi.fn().mockResolvedValue({ id: "post-1" });

    const post = await createScheduledPostWithTargetsTx({
      fileName: "clip.mp4",
      folderId: "folder-1",
      campaignId: "camp-1",
      creatorUserId: "user-1",
      videoId: "vid-1",
      storagePath: "videos/user-1/clip.mp4",
      runTx,
    });

    expect(post).toEqual({ id: "post-1" });
    expect(h.deleteStorageObject).not.toHaveBeenCalled();
    expect(h.videoDelete).not.toHaveBeenCalled();
    expect(h.recordAlert).not.toHaveBeenCalled();
  });

  it("cleans up the pre-created Video + storage and alerts, returning null, when the transaction throws", async () => {
    const txError = new Error("Transaction already closed: A query cannot be executed on an expired transaction (P2028)");
    h.$transaction.mockRejectedValue(txError);

    const post = await createScheduledPostWithTargetsTx({
      fileName: "clip.mp4",
      folderId: "folder-1",
      campaignId: "camp-1",
      creatorUserId: "user-1",
      videoId: "vid-1",
      storagePath: "videos/user-1/clip.mp4",
      runTx: vi.fn(),
    });

    expect(post).toBeNull();
    expect(h.deleteStorageObject).toHaveBeenCalledWith("videos/user-1/clip.mp4");
    expect(h.videoDelete).toHaveBeenCalledWith({ where: { id: "vid-1" } });
    expect(h.recordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "ERROR",
        code: "drive/import-tx-failed",
        entityType: "video",
        entityId: "vid-1",
        error: txError,
        context: expect.objectContaining({
          fileName: "clip.mp4",
          folderId: "folder-1",
          campaignId: "camp-1",
          creatorUserId: "user-1",
        }),
      }),
    );
  });

  it("still records the alert (and still returns null) even when the storage delete ALSO throws during cleanup", async () => {
    h.$transaction.mockRejectedValue(new Error("deadlock detected (P2034)"));
    h.deleteStorageObject.mockRejectedValue(new Error("S3 unavailable"));

    const post = await createScheduledPostWithTargetsTx({
      fileName: "clip.mp4",
      folderId: "folder-1",
      campaignId: "camp-1",
      creatorUserId: "user-1",
      videoId: "vid-1",
      storagePath: "videos/user-1/clip.mp4",
      runTx: vi.fn(),
    });

    expect(post).toBeNull();
    // The Video delete must still be attempted even though storage cleanup failed.
    expect(h.videoDelete).toHaveBeenCalledWith({ where: { id: "vid-1" } });
    expect(h.recordAlert).toHaveBeenCalledTimes(1);
  });

  it("F13: the transaction is called with explicit maxWait/timeout, not Prisma's 2s default", async () => {
    h.$transaction.mockImplementation(async (fn: () => Promise<{ id: string }>) =>
      fn(),
    );
    await createScheduledPostWithTargetsTx({
      fileName: "clip.mp4",
      folderId: "folder-1",
      campaignId: "camp-1",
      creatorUserId: "user-1",
      videoId: "vid-1",
      storagePath: "videos/user-1/clip.mp4",
      runTx: vi.fn().mockResolvedValue({ id: "post-1" }),
    });

    expect(h.$transaction.mock.calls[0][1]).toEqual({
      maxWait: 5_000,
      timeout: 10_000,
    });
  });
});
