/**
 * Recovery for Drive-imported ScheduledPosts that landed WITH a Video but
 * WITHOUT any PostTarget rows (#42).
 *
 * HOW THEY FORM
 * ─────────────
 * The drive-watch new-row path used to `scheduledPost.create` then separately
 * `postTarget.createMany`. A crash / process kill between those awaits left a
 * SCHEDULED (or PENDING_APPROVAL) post with a video + driveFileId dedupe marker
 * and zero targets. The publish worker refuses target-less posts, and
 * `recoverOverdueScheduledPosts` only re-enqueues rows that already have
 * targets — so the shell sat forever. Drive imports always carry a campaignId,
 * so the abandoned-shell classifier also mis-filed them as "awaiting
 * production" and never cleaned them up.
 *
 * THE FIX (two layers)
 * ────────────────────
 * 1. The write path now creates the post + targets in one prisma.$transaction
 *    (see worker/index.ts) so new crash orphans cannot form.
 * 2. This sweeper heals any that already exist (or that form via the slot-fill
 *    path before its own transactional wrap):
 *      a. Rebuild targets from the campaign's active DriveWatchFolder +
 *         postToAccountIds (same seed builder as the poller).
 *      b. If no publishable targets can be built, delete the Video (cascade
 *         drops the post) + free storage — clearing the driveFileId marker so
 *         the next 2-min poll re-imports once folder defaults are configured
 *         (same outcome as the empty-targets branch in the poller).
 *
 * Grace window: skip rows younger than TARGETLESS_GRACE_MS so we never race an
 * in-flight transactional create.
 */
import { prisma } from "@/lib/prisma";
import { deleteStorageObject } from "@/lib/storage";
import { reEnqueueScheduledPublish } from "@/lib/posts/recover-scheduled";
import { buildDriveTargetSeeds } from "@/lib/drive/target-seeds";

/** Don't touch shells younger than this — avoids racing an in-flight import. */
export const TARGETLESS_GRACE_MS = 5 * 60 * 1000;

/** Max shells healed per tick. */
const SWEEP_BATCH = 50;

export interface RecoverTargetlessResult {
  scanned: number;
  targetsRestored: number;
  clearedForRetry: number;
  restoredIds: string[];
  clearedIds: string[];
}

export async function recoverDriveTargetlessShells(
  now: number = Date.now(),
): Promise<RecoverTargetlessResult> {
  const createdBefore = new Date(now - TARGETLESS_GRACE_MS);

  const orphans = await prisma.scheduledPost.findMany({
    where: {
      status: { in: ["SCHEDULED", "PENDING_APPROVAL"] },
      videoId: { not: null },
      targets: { none: {} },
      createdAt: { lte: createdBefore },
      video: { driveFileId: { not: null } },
    },
    orderBy: { createdAt: "asc" },
    take: SWEEP_BATCH,
    select: {
      id: true,
      userId: true,
      campaignId: true,
      status: true,
      scheduledAt: true,
      publishJobId: true,
      description: true,
      videoId: true,
      video: {
        select: { id: true, storagePath: true, filename: true, driveFileId: true },
      },
    },
  });

  const result: RecoverTargetlessResult = {
    scanned: orphans.length,
    targetsRestored: 0,
    clearedForRetry: 0,
    restoredIds: [],
    clearedIds: [],
  };

  for (const post of orphans) {
    if (!post.video || !post.campaignId) {
      // Drive imports always set campaignId; a null here means we can't rebuild
      // seeds safely — free the marker so the file can re-enter the poller.
      await clearOrphanImport(post.video?.id ?? post.videoId!, post.video?.storagePath ?? null);
      result.clearedForRetry += 1;
      result.clearedIds.push(post.id);
      continue;
    }

    // campaignId is @unique on DriveWatchFolder — at most one folder per campaign.
    const folder = await prisma.driveWatchFolder.findFirst({
      where: {
        userId: post.userId,
        campaignId: post.campaignId,
        isActive: true,
      },
    });

    if (!folder) {
      console.warn(
        `[drive-targetless-recovery] post ${post.id} has no DriveWatchFolder for campaign ${post.campaignId} — clearing import marker for retry`,
      );
      await clearOrphanImport(post.video.id, post.video.storagePath);
      result.clearedForRetry += 1;
      result.clearedIds.push(post.id);
      continue;
    }

    const accountIds = folder.postToAccountIds;
    const accounts =
      accountIds.length === 0
        ? []
        : await prisma.connectedAccount.findMany({
            where: {
              id: { in: accountIds },
              userId: post.userId,
              disconnectedAt: null,
            },
            select: { id: true, platform: true, username: true },
          });

    const status =
      post.status === "PENDING_APPROVAL" ? "PENDING_APPROVAL" : "SCHEDULED";
    const youtubeTitle = (post.description || post.video.filename || "video")
      .replace(/\.[^/.]+$/, "")
      .slice(0, 100);
    const seeds = buildDriveTargetSeeds(
      folder,
      accounts,
      status,
      youtubeTitle,
      `[drive-targetless-recovery] post=${post.id}`,
    );

    if (seeds.length === 0) {
      console.warn(
        `[drive-targetless-recovery] post ${post.id} still has no publishable targets — clearing Video ${post.video.id} so the Drive file can retry once folder defaults are configured`,
      );
      await clearOrphanImport(post.video.id, post.video.storagePath);
      result.clearedForRetry += 1;
      result.clearedIds.push(post.id);
      continue;
    }

    // Guarded createMany: only insert if the post is STILL target-less in the
    // same status (another tick / a concurrent repair may have won).
    const inserted = await prisma.$transaction(async (tx) => {
      const still = await tx.scheduledPost.findFirst({
        where: {
          id: post.id,
          status: post.status,
          targets: { none: {} },
        },
        select: { id: true },
      });
      if (!still) return 0;
      const created = await tx.postTarget.createMany({
        data: seeds.map((seed) => ({ ...seed, scheduledPostId: post.id })),
        skipDuplicates: true,
      });
      return created.count;
    });

    if (inserted === 0) continue;

    result.targetsRestored += 1;
    result.restoredIds.push(post.id);
    console.log(
      `[drive-targetless-recovery] restored ${inserted} target(s) on post ${post.id}`,
    );

    // Auto-approved SCHEDULED posts need a live publish job. Mint/swap via the
    // same CAS helper the overdue sweep uses — safe even when publishJobId is
    // already set (stale / never-enqueued).
    if (status === "SCHEDULED") {
      await reEnqueueScheduledPublish({
        postId: post.id,
        expectedPublishJobId: post.publishJobId,
        scheduledAt: post.scheduledAt,
        now,
        reason: "drive target-less shell recovery",
      }).catch((err) => {
        console.error(
          `[drive-targetless-recovery] re-enqueue failed for ${post.id}:`,
          err instanceof Error ? err.message : err,
        );
      });
    }
  }

  if (result.targetsRestored > 0 || result.clearedForRetry > 0) {
    console.log(
      `[drive-targetless-recovery] scanned=${result.scanned} restored=${result.targetsRestored} cleared=${result.clearedForRetry}`,
    );
  }

  return result;
}

async function clearOrphanImport(
  videoId: string,
  storagePath: string | null,
): Promise<void> {
  if (storagePath) {
    await deleteStorageObject(storagePath).catch((e) =>
      console.warn(
        `[drive-targetless-recovery] failed to delete storage ${storagePath}:`,
        e,
      ),
    );
  }
  // Cascade deletes the ScheduledPost (+ any residual targets).
  await prisma.video.delete({ where: { id: videoId } }).catch((e) =>
    console.warn(
      `[drive-targetless-recovery] failed to delete video ${videoId}:`,
      e,
    ),
  );
}
