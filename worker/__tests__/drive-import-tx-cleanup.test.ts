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
  /** The F17 commit witness: "does a ScheduledPost point at the pre-created Video?" */
  findFirstPost: vi.fn(),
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
      // F17: CONFIRM the rollback before compensating for it. A rejected
      // $transaction does not prove nothing committed — Postgres can COMMIT and
      // then lose the ack (dropped connection, pooler restart, client timeout
      // after the server committed), which rejects identically.
      const committed: { id: string } | null | undefined = await h
        .findFirstPost({ where: { videoId: opts.videoId } })
        .catch(() => undefined);

      if (committed) {
        // It DID commit. Adopt it; deleting the Video here would cascade
        // (ScheduledPost.video onDelete: Cascade) and destroy the committed
        // post plus its targets.
        await h.recordAlert({
          severity: "WARN",
          source: "cron/drive-watch",
          code: "drive/import-tx-failed",
          message: `Drive import transaction for "${opts.fileName}" (folder ${opts.folderId}) rejected, but its ScheduledPost ${committed.id} DID commit (lost commit ack) — adopted the committed post; NO cleanup was performed.`,
          error: err,
          entityType: "scheduledPost",
          entityId: committed.id,
          context: {
            fileName: opts.fileName,
            folderId: opts.folderId,
            campaignId: opts.campaignId,
            creatorUserId: opts.creatorUserId,
            videoId: opts.videoId,
            outcome: "committed-adopted",
          },
        });
        return committed;
      }

      // `undefined` = the witness read itself failed, so we cannot prove the
      // rollback. Leave the Video in place: a stranded delivery is recoverable
      // and alerted; cascade-deleting a committed post is not.
      const unverified = committed === undefined;
      if (!unverified) {
        await h.deleteStorageObject(opts.storagePath).catch(() => {});
        await h.videoDelete({ where: { id: opts.videoId } }).catch(() => {});
      }
      await h.recordAlert({
        severity: "ERROR",
        source: "cron/drive-watch",
        code: "drive/import-tx-failed",
        message: unverified
          ? `Drive import transaction FAILED for "${opts.fileName}" (folder ${opts.folderId}) and the follow-up read that would confirm whether it committed ALSO failed — the pre-created video was deliberately left in place.`
          : `Drive import transaction FAILED for "${opts.fileName}" (folder ${opts.folderId}) after its Video was pre-created — confirmed nothing committed, so the stranded video was cleaned up and the next poll will re-import it instead of silently losing the delivery.`,
        error: err,
        entityType: "video",
        entityId: opts.videoId,
        context: {
          fileName: opts.fileName,
          folderId: opts.folderId,
          campaignId: opts.campaignId,
          creatorUserId: opts.creatorUserId,
          outcome: unverified ? "unverified-left-in-place" : "rollback-confirmed-cleaned",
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
  // Default: the rollback is real — no ScheduledPost references the Video.
  h.findFirstPost.mockResolvedValue(null);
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

/**
 * F17 (2026-07-30 cross-review, codex GPT-5.6) — compensating cleanup must
 * CONFIRM what it is compensating for.
 *
 * The failure mode: Postgres COMMITS the ScheduledPost + its targets, then the
 * commit acknowledgement is lost (connection drop, pooler restart, a
 * client-side timeout that fires after the server committed). `$transaction`
 * rejects exactly as it would for a genuine rollback. The old catch inferred
 * "nothing committed" from the rejection and deleted the pre-created Video —
 * and `ScheduledPost.video onDelete: Cascade` (prisma/schema.prisma:1355) took
 * the committed post down with it, plus its PostTargets via
 * `PostTarget.scheduledPost onDelete: Cascade` (:1459). A post that published
 * fine was destroyed by its own cleanup path.
 */
describe("drive-watch new-row import transaction — F17 confirm-before-compensate", () => {
  const args = {
    fileName: "clip.mp4",
    folderId: "folder-1",
    campaignId: "camp-1",
    creatorUserId: "user-1",
    videoId: "vid-1",
    storagePath: "videos/user-1/clip.mp4",
  };

  it("does NOT delete anything when the transaction rejected but the post actually COMMITTED (lost commit ack)", async () => {
    h.$transaction.mockRejectedValue(
      new Error("Server has closed the connection."),
    );
    // The commit landed; only the acknowledgement was lost.
    h.findFirstPost.mockResolvedValue({ id: "post-committed" });

    const post = await createScheduledPostWithTargetsTx({
      ...args,
      runTx: vi.fn(),
    });

    // Adopted, not destroyed — and the caller carries on dispatching it.
    expect(post).toEqual({ id: "post-committed" });
    expect(h.videoDelete).not.toHaveBeenCalled();
    expect(h.deleteStorageObject).not.toHaveBeenCalled();
    // The witness must be scoped to the Video this iteration just created.
    expect(h.findFirstPost).toHaveBeenCalledWith({ where: { videoId: "vid-1" } });
    expect(h.recordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "WARN",
        entityType: "scheduledPost",
        entityId: "post-committed",
        context: expect.objectContaining({ outcome: "committed-adopted" }),
      }),
    );
  });

  it("still cleans up when the rollback is CONFIRMED (no post references the video)", async () => {
    h.$transaction.mockRejectedValue(new Error("deadlock detected (P2034)"));
    h.findFirstPost.mockResolvedValue(null);

    const post = await createScheduledPostWithTargetsTx({
      ...args,
      runTx: vi.fn(),
    });

    expect(post).toBeNull();
    expect(h.deleteStorageObject).toHaveBeenCalledWith("videos/user-1/clip.mp4");
    expect(h.videoDelete).toHaveBeenCalledWith({ where: { id: "vid-1" } });
    expect(h.recordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "ERROR",
        context: expect.objectContaining({ outcome: "rollback-confirmed-cleaned" }),
      }),
    );
  });

  it("leaves the video in place (and alerts) when the commit witness read ALSO fails — never deletes on an unproven rollback", async () => {
    h.$transaction.mockRejectedValue(new Error("connection terminated"));
    h.findFirstPost.mockRejectedValue(new Error("db unreachable"));

    const post = await createScheduledPostWithTargetsTx({
      ...args,
      runTx: vi.fn(),
    });

    expect(post).toBeNull();
    // Unknown state ⇒ fail SAFE. A stranded video + dedupe marker is
    // recoverable and alerted; a cascade-deleted committed post is not.
    expect(h.videoDelete).not.toHaveBeenCalled();
    expect(h.deleteStorageObject).not.toHaveBeenCalled();
    expect(h.recordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "ERROR",
        entityType: "video",
        entityId: "vid-1",
        context: expect.objectContaining({ outcome: "unverified-left-in-place" }),
      }),
    );
  });

  it("never reaches the witness read at all when the transaction succeeds", async () => {
    h.$transaction.mockImplementation(async (fn: () => Promise<{ id: string }>) =>
      fn(),
    );

    const post = await createScheduledPostWithTargetsTx({
      ...args,
      runTx: vi.fn().mockResolvedValue({ id: "post-1" }),
    });

    expect(post).toEqual({ id: "post-1" });
    expect(h.findFirstPost).not.toHaveBeenCalled();
    expect(h.videoDelete).not.toHaveBeenCalled();
  });
});
