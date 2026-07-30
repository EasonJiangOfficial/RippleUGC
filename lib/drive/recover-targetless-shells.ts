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
 * A SECOND way these rows form (found in the 2026-07-29 hardening review,
 * codex-711): `app/api/auth/instagram-delete/route.ts` hard-deletes a
 * ConnectedAccount, which cascades and removes its PostTarget rows
 * (`PostTarget.connectedAccount onDelete: Cascade`) — leaving a PREVIOUSLY
 * DISPATCHED post (one that already had a real target set the user picked)
 * target-less. Unlike a crash orphan, this post's original target set is NOT
 * recoverable from the folder's current config, and it is much more likely to
 * carry live production markers. See `identity-unknown` handling below.
 *
 * THE FIX (two layers)
 * ────────────────────
 * 1. The write path now creates the post + targets in one prisma.$transaction
 *    (see worker/index.ts) so new crash orphans cannot form.
 * 2. This sweeper heals any that already exist (or that form via the slot-fill
 *    path before its own transactional wrap) — SAFELY:
 *      a. Only auto-REBUILDS targets (from the campaign's active
 *         DriveWatchFolder + postToAccountIds, same seed builder as the
 *         poller) for rows whose `publishJobId` is null — the signal that
 *         distinguishes a genuine never-dispatched crash orphan (safe to seed
 *         from current folder config) from a previously-dispatched row whose
 *         real target set the current config might not match (F10). Rows with
 *         a non-null `publishJobId` are left untouched and alerted
 *         (`identity-unknown`) instead of guessed at.
 *      b. Never auto-publishes stale content: after a rebuild, a SCHEDULED
 *         post whose `scheduledAt` is more than `MAX_OVERDUE_MS` in the past
 *         (the SAME floor `lib/posts/recover-scheduled.ts` enforces) is held
 *         for a human instead of being re-enqueued immediately (F1 — the
 *         previous code had no staleness bound at all here, and
 *         `reEnqueueScheduledPublish` clamps a past `scheduledAt` to
 *         `delayMs = 0`, i.e. publish NOW with no review).
 *      c. Never deletes a row this repo's abandoned-shell policy protects
 *         (F2): before deleting anything, checks the SAME
 *         `ACTIVE_PRODUCTION_MARKERS` signal (campaign/script/reference/Ultra
 *         provenance/creativePhase) `lib/posts/recover-scheduled.ts` and
 *         `scripts/cleanup-abandoned-shells.ts` use, via the shared
 *         `hasActiveProductionMarker` export — every branch that used to
 *         delete silently (most notably the `!campaignId` branch, which had
 *         ZERO logging) now alerts instead when the row is protected.
 *      d. Never deletes a Video another ScheduledPost still points at (F2b) —
 *         `videoId` is NOT unique (`@@index([videoId])`), so cascading its
 *         delete could kill a healthy sibling post. Checked with a live count
 *         immediately before any delete decision.
 *      e. If, after all the above, a shell is genuinely abandoned and
 *         unprotected, its Video + storage object are deleted (cascade drops
 *         the post) — freeing the driveFileId dedupe marker so the next
 *         2-min poll re-imports. BOTH the storage delete and the Prisma
 *         delete are tracked independently and reported truthfully (F12 —
 *         previously both failures were swallowed while the result still
 *         counted the row as "cleared").
 *
 * ALERTING: every non-recoverable branch now files a `recordAlert` under
 * `ALERT_SOURCES.CRON_DRIVE_TARGETLESS_RECOVERY` — this sweep used to run
 * completely silently outside a few `console.warn` lines nobody watches.
 *
 * Grace window: skip rows younger than TARGETLESS_GRACE_MS so we never race an
 * in-flight transactional create.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { deleteStorageObject } from "@/lib/storage";
import {
  reEnqueueScheduledPublish,
  MAX_OVERDUE_MS,
  hasActiveProductionMarker,
} from "@/lib/posts/recover-scheduled";
import { buildDriveTargetSeeds } from "@/lib/drive/target-seeds";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

/** Don't touch shells younger than this — avoids racing an in-flight import. */
export const TARGETLESS_GRACE_MS = 5 * 60 * 1000;

/** Max shells healed per tick. */
const SWEEP_BATCH = 50;

/** Guarded target-insert transaction's Prisma options (F13 — no more silent 2s default maxWait under pool pressure). */
const TARGET_INSERT_TX_OPTIONS = { maxWait: 5_000, timeout: 10_000 };

export interface RecoverTargetlessResult {
  /** Target-less rows examined this tick (after the grace cutoff, before the cap). */
  scanned: number;
  /** Rows whose targets were successfully rebuilt from the folder's current config. */
  targetsRestored: number;
  /**
   * Targets were restored but `scheduledAt` is more than MAX_OVERDUE_MS in the
   * past — held for a human instead of auto-publishing stale content (F1).
   */
  publishHeldForReview: number;
  /**
   * Row was previously dispatched (`publishJobId` non-null) — its original
   * target set can't be safely reconstructed from the folder's CURRENT
   * config, so it was left untouched instead of guessed at (F10).
   */
  skippedIdentityUnknown: number;
  /**
   * Row is unrecoverable (no campaign / no folder / no publishable seeds) but
   * PROTECTED — it carries an active-production marker and/or its Video is
   * shared with another ScheduledPost — so it was left untouched rather than
   * deleted (F2 / F2b).
   */
  skippedProtected: number;
  /**
   * Row was unrecoverable, unprotected, and genuinely abandoned — its Video +
   * storage object were deleted, freeing the dedupe marker for retry.
   */
  clearedForRetry: number;
  /**
   * A delete was ATTEMPTED for a genuinely abandoned row but the storage
   * delete and/or the Prisma delete THREW (F12) — NOT folded into
   * `clearedForRetry`, since the outcome is unverified and needs a human to
   * check storage/DB state directly.
   */
  cleanupFailed: number;
  restoredIds: string[];
  publishHeldForReviewIds: string[];
  skippedIdentityUnknownIds: string[];
  skippedProtectedIds: string[];
  clearedIds: string[];
  cleanupFailedIds: string[];
}

/**
 * `satisfies Prisma.ScheduledPostSelect` (not a bare object literal) so
 * `OrphanPost` below is derived from the ACTUAL Prisma payload shape
 * (enum literal types for `status`/`creativePhase`, exact nullability) —
 * a hand-written interface previously drifted from Prisma's inferred types
 * (e.g. `status` as a bare `string`, which doesn't satisfy the `PostStatus`
 * enum a `where` filter expects) and only surfaced as a `tsc` error.
 */
const ORPHAN_SELECT = {
  id: true,
  userId: true,
  campaignId: true,
  status: true,
  scheduledAt: true,
  publishJobId: true,
  description: true,
  videoId: true,
  ultraScriptDroppedAt: true,
  script: true,
  referenceVideoId: true,
  creativePhase: true,
  video: {
    select: { id: true, storagePath: true, filename: true, driveFileId: true },
  },
} satisfies Prisma.ScheduledPostSelect;

type OrphanPost = Prisma.ScheduledPostGetPayload<{ select: typeof ORPHAN_SELECT }>;

export async function recoverDriveTargetlessShells(
  now: number = Date.now(),
): Promise<RecoverTargetlessResult> {
  const createdBefore = new Date(now - TARGETLESS_GRACE_MS);

  const orphans: OrphanPost[] = await prisma.scheduledPost.findMany({
    where: {
      status: { in: ["SCHEDULED", "PENDING_APPROVAL"] },
      videoId: { not: null },
      targets: { none: {} },
      createdAt: { lte: createdBefore },
      video: { driveFileId: { not: null } },
    },
    orderBy: { createdAt: "asc" },
    take: SWEEP_BATCH,
    select: ORPHAN_SELECT,
  });

  const result: RecoverTargetlessResult = {
    scanned: orphans.length,
    targetsRestored: 0,
    publishHeldForReview: 0,
    skippedIdentityUnknown: 0,
    skippedProtected: 0,
    clearedForRetry: 0,
    cleanupFailed: 0,
    restoredIds: [],
    publishHeldForReviewIds: [],
    skippedIdentityUnknownIds: [],
    skippedProtectedIds: [],
    clearedIds: [],
    cleanupFailedIds: [],
  };

  for (const post of orphans) {
    if (!post.video) {
      // Defensive only — the query's `videoId: { not: null }` + the FK
      // constraint mean a resolvable Video should always exist here. If it
      // somehow doesn't, we still can't safely guess a target set for it.
      const outcome = await handleUnrecoverable(post, "video-relation-missing");
      recordUnrecoverableOutcome(result, post.id, outcome);
      continue;
    }

    if (post.publishJobId !== null) {
      // F10: this row was previously dispatched (a real publish job existed),
      // so it once had a REAL target set the user picked. Rebuilding from the
      // folder's CURRENT postToAccountIds could silently post to a different
      // set of accounts than the user scheduled — most plausible cause is
      // instagram-delete's hard-delete cascading out the PostTarget rows.
      // Leave it untouched for a human instead of guessing.
      console.warn(
        `[drive-targetless-recovery] post ${post.id} is target-less but was previously dispatched ` +
          `(publishJobId=${post.publishJobId}) — its original target set can't be safely reconstructed ` +
          `from the folder's current config; leaving untouched for manual review.`,
      );
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.CRON_DRIVE_TARGETLESS_RECOVERY,
        code: ALERT_CODES.DRIVE_TARGETLESS_IDENTITY_UNKNOWN,
        message: `Target-less Drive shell ${post.id} was previously dispatched (publishJobId set) — its original target set is unknown, so it was left untouched instead of being rebuilt from the folder's current config.`,
        entityType: "scheduledPost",
        entityId: post.id,
        context: {
          campaignId: post.campaignId,
          publishJobId: post.publishJobId,
          scheduledAt: post.scheduledAt.toISOString(),
        },
      });
      result.skippedIdentityUnknown += 1;
      result.skippedIdentityUnknownIds.push(post.id);
      continue;
    }

    if (!post.campaignId) {
      // Drive imports always set campaignId; a null here means we can't
      // rebuild seeds safely. NOT auto-deleted anymore without checking
      // whether the row is protected (F2 — this branch used to delete with
      // ZERO logging).
      const outcome = await handleUnrecoverable(post, "no-campaign");
      recordUnrecoverableOutcome(result, post.id, outcome);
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
        `[drive-targetless-recovery] post ${post.id} has no DriveWatchFolder for campaign ${post.campaignId}`,
      );
      const outcome = await handleUnrecoverable(post, "no-folder");
      recordUnrecoverableOutcome(result, post.id, outcome);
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
        `[drive-targetless-recovery] post ${post.id} still has no publishable targets`,
      );
      const outcome = await handleUnrecoverable(post, "no-publishable-targets");
      recordUnrecoverableOutcome(result, post.id, outcome);
      continue;
    }

    // Guarded createMany: only insert if the post is STILL target-less in the
    // same status (another tick / a concurrent repair may have won). F13:
    // explicit maxWait/timeout so this never relies on Prisma's 2s default
    // maxWait under pool pressure (P2028).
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
    }, TARGET_INSERT_TX_OPTIONS);

    if (inserted === 0) continue;

    result.targetsRestored += 1;
    result.restoredIds.push(post.id);
    console.log(
      `[drive-targetless-recovery] restored ${inserted} target(s) on post ${post.id}`,
    );

    // Auto-approved SCHEDULED posts need a live publish job. Mint/swap via the
    // same CAS helper the overdue sweep uses — safe even when publishJobId is
    // already set (stale / never-enqueued). F1: never auto-publish content
    // that is already stale beyond the sibling sweep's own floor — surface it
    // for a human instead. (A held row here is also picked up by the NEXT
    // tick of `recoverOverdueScheduledPosts`'s ancient-publishable bucket,
    // which fires its own SCHEDULED_POSTS_STRANDED alert — this alert is
    // deliberately redundant with that one for robustness against reordering.)
    if (status === "SCHEDULED") {
      const floor = now - MAX_OVERDUE_MS;
      if (post.scheduledAt.getTime() < floor) {
        const overdueDays = Math.round(
          (now - post.scheduledAt.getTime()) / (24 * 60 * 60 * 1000),
        );
        const floorDays = Math.round(MAX_OVERDUE_MS / (24 * 60 * 60 * 1000));
        console.warn(
          `[drive-targetless-recovery] post ${post.id} had targets restored but is ${overdueDays}d overdue ` +
            `(beyond the ${floorDays}d floor) — NOT auto-publishing; held for manual review.`,
        );
        await recordAlert({
          severity: "WARN",
          source: ALERT_SOURCES.CRON_DRIVE_TARGETLESS_RECOVERY,
          code: ALERT_CODES.DRIVE_TARGETLESS_PUBLISH_HELD,
          message: `Target-less Drive shell ${post.id} had its targets restored but scheduledAt is ${overdueDays}d in the past — held for a manual publish/cancel decision instead of auto-publishing stale content.`,
          entityType: "scheduledPost",
          entityId: post.id,
          context: {
            scheduledAt: post.scheduledAt.toISOString(),
            overdueDays,
            floorDays,
          },
        });
        result.publishHeldForReview += 1;
        result.publishHeldForReviewIds.push(post.id);
      } else {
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
  }

  if (
    result.targetsRestored > 0 ||
    result.publishHeldForReview > 0 ||
    result.skippedIdentityUnknown > 0 ||
    result.skippedProtected > 0 ||
    result.clearedForRetry > 0 ||
    result.cleanupFailed > 0
  ) {
    console.log(
      `[drive-targetless-recovery] scanned=${result.scanned} restored=${result.targetsRestored} ` +
        `publishHeld=${result.publishHeldForReview} identityUnknown=${result.skippedIdentityUnknown} ` +
        `protected=${result.skippedProtected} cleared=${result.clearedForRetry} cleanupFailed=${result.cleanupFailed}`,
    );
  }

  return result;
}

type UnrecoverableOutcome = "protected" | "deleted" | "cleanup-failed";

function recordUnrecoverableOutcome(
  result: RecoverTargetlessResult,
  postId: string,
  outcome: UnrecoverableOutcome,
): void {
  if (outcome === "protected") {
    result.skippedProtected += 1;
    result.skippedProtectedIds.push(postId);
  } else if (outcome === "cleanup-failed") {
    result.cleanupFailed += 1;
    result.cleanupFailedIds.push(postId);
  } else {
    result.clearedForRetry += 1;
    result.clearedIds.push(postId);
  }
}

/**
 * Decide what to do with a target-less shell this sweep cannot (or should
 * not) rebuild targets for. NEVER deletes silently:
 *
 *   1. F2: if the row carries an ACTIVE_PRODUCTION_MARKERS signal (campaign,
 *      script, reference video, Ultra provenance, or a creativePhase past
 *      NOT_STARTED — the SAME predicate `lib/posts/recover-scheduled.ts` and
 *      `scripts/cleanup-abandoned-shells.ts` use), it is left untouched and
 *      alerted as `protected`.
 *   2. F2b: if any OTHER ScheduledPost still points at the same Video
 *      (`videoId` is not unique — `@@index([videoId])`), deleting it would
 *      cascade-kill a healthy sibling post. Also left untouched + alerted.
 *   3. Otherwise the row is genuinely abandoned and unprotected: its Video +
 *      storage object are deleted (cascade drops the ScheduledPost), freeing
 *      the driveFileId dedupe marker for retry. F12: the storage delete and
 *      the Prisma delete are tracked INDEPENDENTLY — if either throws, the
 *      outcome is reported as `cleanup-failed`, never silently folded into a
 *      "cleared" count that the caller can't trust.
 */
async function handleUnrecoverable(
  post: OrphanPost,
  reason: string,
): Promise<UnrecoverableOutcome> {
  const videoId = post.video?.id ?? post.videoId;
  const storagePath = post.video?.storagePath ?? null;

  if (!videoId) {
    // No video reference at all to act on (should be unreachable given the
    // sweep's own query, but never delete/guess when we truly have nothing).
    console.warn(
      `[drive-targetless-recovery] post ${post.id} (${reason}) has no videoId to act on — leaving untouched.`,
    );
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.CRON_DRIVE_TARGETLESS_RECOVERY,
      code: ALERT_CODES.DRIVE_TARGETLESS_UNRECOVERABLE_PROTECTED,
      message: `Target-less Drive shell ${post.id} (${reason}) has no videoId to act on — left untouched; needs manual triage.`,
      entityType: "scheduledPost",
      entityId: post.id,
      context: { reason },
    });
    return "protected";
  }

  const siblingCount = await prisma.scheduledPost.count({
    where: { videoId, id: { not: post.id } },
  });
  const protectedByMarker = hasActiveProductionMarker(post);
  const protectedBySharedVideo = siblingCount > 0;

  if (protectedByMarker || protectedBySharedVideo) {
    const why = protectedBySharedVideo
      ? "shared-video"
      : "active-production-marker";
    console.warn(
      `[drive-targetless-recovery] post ${post.id} is target-less (${reason}) but PROTECTED (${why}) — ` +
        `leaving it (and its video) untouched for manual review instead of deleting.`,
    );
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.CRON_DRIVE_TARGETLESS_RECOVERY,
      code: ALERT_CODES.DRIVE_TARGETLESS_UNRECOVERABLE_PROTECTED,
      message: `Target-less Drive shell ${post.id} (${reason}) carries an active-production marker or a video shared with another post — NOT deleted; needs manual triage.`,
      entityType: "scheduledPost",
      entityId: post.id,
      context: {
        reason,
        why,
        videoId,
        campaignId: post.campaignId,
        siblingCount,
      },
    });
    return "protected";
  }

  // Genuinely abandoned + unprotected: delete storage first (so the Video row
  // — the only remaining reference to `storagePath` once it's gone — always
  // outlives an orphaned object), then the Video (cascade drops the post).
  // Track both failures independently instead of swallowing them (F12).
  let storageFailed = false;
  let videoDeleteFailed = false;
  if (storagePath) {
    await deleteStorageObject(storagePath).catch((e) => {
      storageFailed = true;
      console.warn(
        `[drive-targetless-recovery] failed to delete storage ${storagePath}:`,
        e,
      );
    });
  }
  await prisma.video.delete({ where: { id: videoId } }).catch((e) => {
    videoDeleteFailed = true;
    console.warn(
      `[drive-targetless-recovery] failed to delete video ${videoId}:`,
      e,
    );
  });

  if (storageFailed || videoDeleteFailed) {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.CRON_DRIVE_TARGETLESS_RECOVERY,
      code: ALERT_CODES.DRIVE_TARGETLESS_CLEANUP_FAILED,
      message: `Target-less Drive shell ${post.id} (${reason}) cleanup FAILED — storageFailed=${storageFailed} videoDeleteFailed=${videoDeleteFailed}. Storage/DB state needs manual verification; this row can no longer be trusted as "cleared".`,
      entityType: "video",
      entityId: videoId,
      context: {
        postId: post.id,
        reason,
        storagePath,
        storageFailed,
        videoDeleteFailed,
      },
    });
    return "cleanup-failed";
  }

  await recordAlert({
    severity: "WARN",
    source: ALERT_SOURCES.CRON_DRIVE_TARGETLESS_RECOVERY,
    code: ALERT_CODES.DRIVE_TARGETLESS_UNRECOVERABLE_DELETED,
    message: `Target-less Drive shell ${post.id} (${reason}) was genuinely abandoned (no production marker, no shared video) — Video + storage deleted, dedupe marker freed for retry.`,
    entityType: "scheduledPost",
    entityId: post.id,
    context: { reason, videoId, campaignId: post.campaignId },
  });
  return "deleted";
}
