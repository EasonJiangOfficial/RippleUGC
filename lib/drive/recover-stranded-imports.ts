/**
 * Recovery for Drive-imported Videos that landed WITH a driveFileId dedupe
 * marker but WITHOUT any ScheduledPost.
 *
 * HOW THEY FORM
 * ─────────────
 * The drive-watch new-row path creates the Video (+ S3 object + driveFileId)
 * BEFORE calling resolveDriveNextScheduleTime. When that helper returned null
 * (historically: far-future lastScheduledAt + dense-interval walk anchored on
 * `now` only; still possible: every slot occupied for 366 days), the worker
 * logged "skipping post creation" and `continue`d — leaving the marker in
 * place. Every future poll then treated the Drive file as already imported,
 * so the video never got a post and never retried.
 *
 * THE FIX (two layers)
 * ────────────────────
 * 1. The write path now deletes the Video + storage on a null scheduleTime
 *    (same cleanup as the empty-targets branch) so the next poll re-imports.
 * 2. This sweeper heals any that already exist: free storage, delete the
 *    Video (clearing the marker). The next 2-min Drive poll re-downloads and
 *    schedules once a slot is available.
 *
 * Ultra READY holds intentionally keep an unattached Video with a driveFileId
 * (including no-code / non-RUGC names — see importUltraReadyFile fail-closed).
 * Ultra creators never hit the schedule-null new-row path (READY import
 * `continue`s first; RAW is metadata-only), so excluding `plan: ULTRA` is the
 * correct gate — a filename prefix alone would miss `final_cut.mp4` holds and
 * re-import / re-alert forever.
 *
 * Grace window: skip rows younger than STRANDED_GRACE_MS so we never race an
 * in-flight import still between Video.create and ScheduledPost.create.
 */
import { prisma } from "@/lib/prisma";
import { deleteStorageObject } from "@/lib/storage";

/** Don't touch imports younger than this — avoids racing an in-flight poll. */
export const STRANDED_GRACE_MS = 5 * 60 * 1000;

/** Max stranded Videos cleared per tick. */
const SWEEP_BATCH = 50;

export interface RecoverStrandedImportsResult {
  scanned: number;
  clearedForRetry: number;
  clearedIds: string[];
}

export async function recoverDriveStrandedImports(
  now: number = Date.now(),
): Promise<RecoverStrandedImportsResult> {
  const createdBefore = new Date(now - STRANDED_GRACE_MS);

  const orphans = await prisma.video.findMany({
    where: {
      driveFileId: { not: null },
      scheduledPosts: { none: {} },
      createdAt: { lte: createdBefore },
      // Ultra READY holds are intentional unattached Videos — never clear them.
      user: { plan: { not: "ULTRA" } },
    },
    orderBy: { createdAt: "asc" },
    take: SWEEP_BATCH,
    select: {
      id: true,
      storagePath: true,
      filename: true,
      driveFileId: true,
    },
  });

  const result: RecoverStrandedImportsResult = {
    scanned: orphans.length,
    clearedForRetry: 0,
    clearedIds: [],
  };

  for (const video of orphans) {
    await deleteStorageObject(video.storagePath).catch((e) =>
      console.warn(
        `[drive-stranded-recovery] failed to delete storage ${video.storagePath}:`,
        e,
      ),
    );
    const deleted = await prisma.video
      .delete({ where: { id: video.id } })
      .catch((e) => {
        console.warn(
          `[drive-stranded-recovery] failed to delete video ${video.id}:`,
          e,
        );
        return null;
      });
    if (!deleted) continue;

    result.clearedForRetry++;
    result.clearedIds.push(video.id);
  }

  if (result.clearedForRetry > 0) {
    console.log(
      `[drive-stranded-recovery] scanned=${result.scanned} cleared=${result.clearedForRetry}`,
    );
  }

  return result;
}
