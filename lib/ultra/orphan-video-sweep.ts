/**
 * lib/ultra/orphan-video-sweep.ts — reconciliation sweep for LEAKED Video rows
 * (F2). When a VA requests a revision on an Ultra SCRIPT row, `clearVideoOnRevision`
 * (lib/va/brand-decision.ts) nulls `ScheduledPost.videoId` so the editor's
 * re-exported READY cut can re-fill it. The OLD Video row + its storage object
 * are intentionally NOT deleted inline (an inline delete would cascade-remove a
 * post that a racing re-attach just pointed back at the row — see the FK notes
 * below). Instead this GUARDED sweep collects Video rows that no longer belong
 * to anything and reclaims them + their storage, best-effort.
 *
 * WHY A SWEEP, NOT AN INLINE DELETE (the gate's preferred shape): the delete
 * must be atomic w.r.t. "does any row still reference this Video?", and that
 * question can only be answered safely at reclaim time, not at revision time.
 *
 * VIDEO HAS TWO REFERRERS — the orphan check MUST consider BOTH:
 *   • ScheduledPost.videoId  — onDelete: Cascade. Deleting a Video that a post
 *     references would CASCADE-DELETE the post (silent data loss). This is the
 *     exact race the in-tx re-check + row lock below close.
 *   • UnifiedVideo.videoId   — onDelete: SetNull. Deleting a Video a library
 *     entry references would silently null it (a broken "unified video"). Not a
 *     crash, but still data loss — so a UnifiedVideo referrer protects the row
 *     just as a ScheduledPost does.
 *
 * SAFETY WINDOW: only Videos older than ORPHAN_VIDEO_SAFETY_WINDOW_MS are
 * eligible, so a freshly-created Video that is between "row created" and "post
 * attached" (the drive-import ordering) is never reclaimed out from under an
 * in-flight attach.
 *
 * lib/-only: imported by the worker cron (worker/index.ts). NEVER imports app /
 * Next.js code.
 */
import { prisma } from "@/lib/prisma";
import { deleteStorageObject } from "@/lib/storage";

/**
 * A Video younger than this is NEVER swept. The drive-import + Ultra dispatch
 * flows create the Video row BEFORE attaching it to a post, so a young,
 * unreferenced Video is very likely an attach in progress, not a leak. 24h is
 * far longer than any attach path and matches the gate's suggested window.
 */
export const ORPHAN_VIDEO_SAFETY_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface OrphanVideoSweepSummary {
  /** Candidate orphans examined (zero referrers + older than the window). */
  readonly scanned: number;
  /** Video rows actually deleted. */
  readonly deleted: number;
  /** Candidates the in-tx re-check saved (a referrer appeared mid-sweep). */
  readonly skipped: number;
  /** Storage objects (video + thumbnail) successfully deleted. */
  readonly storageDeleted: number;
  /** Storage objects whose delete failed (row already gone — dangling object). */
  readonly storageFailed: number;
}

type ReclaimOutcome = "deleted" | "skipped" | "gone";

/**
 * Reclaim Video rows referenced by ZERO ScheduledPost AND ZERO UnifiedVideo
 * rows and older than the safety window: delete the row inside a transaction
 * that RE-CHECKS the referrers (so a concurrent re-attach can never lose its
 * media), then delete the storage object(s) best-effort.
 *
 * @param now the sweep instant (injectable for tests); default `new Date()`.
 */
export async function sweepOrphanedVideos(
  now: Date = new Date(),
): Promise<OrphanVideoSweepSummary> {
  const cutoff = new Date(now.getTime() - ORPHAN_VIDEO_SAFETY_WINDOW_MS);

  // Cheap pre-filter: `none: {}` compiles to a NOT EXISTS on each relation, so
  // only rows with zero live referrers older than the window are considered.
  // This is NOT authoritative — a re-attach can land between this scan and the
  // per-row transaction, which is exactly why each delete re-checks in-tx.
  const candidates = await prisma.video.findMany({
    where: {
      createdAt: { lt: cutoff },
      scheduledPosts: { none: {} },
      unifiedVideos: { none: {} },
    },
    select: { id: true, storagePath: true, thumbnailPath: true },
  });

  let deleted = 0;
  let skipped = 0;
  let storageDeleted = 0;
  let storageFailed = 0;

  for (const video of candidates) {
    const outcome: ReclaimOutcome = await prisma.$transaction(async (tx) => {
      // (a) Lock THIS Video row FOR UPDATE. A concurrent write that attaches the
      // video to a ScheduledPost must acquire a FK KEY-SHARE lock on this exact
      // row, which conflicts with FOR UPDATE — so it BLOCKS until this tx ends.
      // That makes the re-check below authoritative under READ COMMITTED: a
      // re-attach either committed BEFORE we locked (its referrer is counted →
      // we skip) or is forced to wait and then FK-fails against the deleted row
      // (a loud, retryable error — never a silent cascade of a live post).
      // Returns 0 rows if a prior sweep already reclaimed it → "gone".
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Video" WHERE "id" = ${video.id} FOR UPDATE`;
      if (locked.length === 0) return "gone";

      // (b) Authoritative re-check across BOTH referrers (see file header). A
      // nonzero count on EITHER means the video is no longer an orphan.
      // REMOVING THIS RE-CHECK is the self-mutation the F2 test guards: the
      // concurrent-re-attach case would then delete a now-referenced Video.
      const [postRefs, unifiedRefs] = await Promise.all([
        tx.scheduledPost.count({ where: { videoId: video.id } }),
        tx.unifiedVideo.count({ where: { videoId: video.id } }),
      ]);
      if (postRefs > 0 || unifiedRefs > 0) return "skipped";

      await tx.video.delete({ where: { id: video.id } });
      return "deleted";
    });

    if (outcome === "skipped") {
      skipped++;
      continue;
    }
    if (outcome === "gone") continue;

    deleted++;

    // Storage is deleted ONLY AFTER the row-delete transaction commits. Doing it
    // here (not before the tx) is what makes a re-attach safe: if the in-tx
    // re-check had found a referrer we would have returned "skipped" WITHOUT
    // reaching this line, so we never destroy the media of a video that is still
    // referenced. Best-effort per object — a dangling storage object (row gone,
    // file lingering) is cheap and self-evident; losing a referenced file is not.
    for (const path of [video.storagePath, video.thumbnailPath]) {
      if (!path) continue;
      try {
        await deleteStorageObject(path);
        storageDeleted++;
      } catch (err) {
        storageFailed++;
        console.warn(
          `[orphan-video-sweep] storage delete failed for ${path} (row ${video.id} already removed):`,
          err,
        );
      }
    }
  }

  return {
    scanned: candidates.length,
    deleted,
    skipped,
    storageDeleted,
    storageFailed,
  };
}
