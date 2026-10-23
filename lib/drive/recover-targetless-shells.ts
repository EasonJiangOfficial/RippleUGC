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
 *      f. F16 (2026-07-30 cross-review): every check in (c)/(d) is RE-RUN
 *         inside a `SELECT ... FOR UPDATE` claim transaction immediately
 *         before the Video delete, and the storage delete moved to AFTER that
 *         commit. The checks above were evaluated against the sweep's opening
 *         `findMany` snapshot, many awaits earlier — a user who recovered the
 *         shell in that window (attached a campaign, rebuilt its targets) had
 *         their post cascade-deleted from stale data. See
 *         `claimAbandonedVideoForDelete`.
 *      g. F17: a Video a PEER replica's sweep already deleted is BENIGN
 *         (`deleteMany` → `count: 0`), never a `cleanup-failed` alert.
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
import { hasEditingWorkMarker } from "@/lib/posts/active-production-marker";
import { buildDriveTargetSeeds } from "@/lib/drive/target-seeds";
import { lockDriveImportSettingsInTx } from "@/lib/swello/drive-settings";
import { hasExplicitSwelloIntent } from "@/lib/swello/instagram-settings";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { NOT_HANDED_OFF_WHERE } from "@/lib/scheduling/destination";

/** Don't touch shells younger than this — avoids racing an in-flight import. */
export const TARGETLESS_GRACE_MS = 5 * 60 * 1000;

/** Max shells healed per tick. */
const SWEEP_BATCH = 50;

/** Guarded target-insert transaction's Prisma options (F13 — no more silent 2s default maxWait under pool pressure). */
const TARGET_INSERT_TX_OPTIONS = { maxWait: 5_000, timeout: 10_000 };

/** Delete-claim transaction's Prisma options (same F13 reasoning as the insert path). */
const DELETE_CLAIM_TX_OPTIONS = { maxWait: 5_000, timeout: 10_000 };

/**
 * Fields the delete-time revalidation RE-READS inside the claim transaction
 * (F16). Deliberately a superset of everything the delete decision reads, so
 * the decision is never made from the sweep's opening snapshot — see
 * `claimAbandonedVideoForDelete`.
 */
const REVALIDATE_SELECT = {
  id: true,
  videoId: true,
  campaignId: true,
  publishJobId: true,
  ultraScriptDroppedAt: true,
  script: true,
  referenceVideoId: true,
  creativePhase: true,
  editorState: true,
  editedVideoId: true,
  editedByUserId: true,
  editStartedAt: true,
  editClaimDueAt: true,
  editDeliveryDueAt: true,
  batchEditRequestId: true,
  editTask: { select: { id: true } },
  _count: { select: { targets: true, editAssets: true, editDeliveries: true, revisionEvents: true, editBreaks: true, plannedEditRequests: true } },
} satisfies Prisma.ScheduledPostSelect;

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
  /**
   * F16: the row looked deletable in this sweep's opening snapshot, but the
   * revalidation inside the delete-claim transaction found it no longer is —
   * targets were rebuilt, a campaign/script/reference marker was attached, it
   * was dispatched, its videoId moved, its Video gained a sibling post, or the
   * whole row is already gone. NOTHING was deleted; nothing needs to be.
   */
  skippedStale: number;
  restoredIds: string[];
  publishHeldForReviewIds: string[];
  skippedIdentityUnknownIds: string[];
  skippedProtectedIds: string[];
  clearedIds: string[];
  cleanupFailedIds: string[];
  skippedStaleIds: string[];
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
  driveWatchFolderId: true,
  id: true,
  userId: true,
  campaignId: true,
  premiumRail: true,
  status: true,
  scheduledAt: true,
  publishJobId: true,
  description: true,
  videoId: true,
  ultraScriptDroppedAt: true,
  script: true,
  referenceVideoId: true,
  creativePhase: true,
  editorState: true,
  editedVideoId: true,
  editedByUserId: true,
  editStartedAt: true,
  editClaimDueAt: true,
  editDeliveryDueAt: true,
  batchEditRequestId: true,
  editTask: { select: { id: true } },
  _count: { select: { editAssets: true, editDeliveries: true, revisionEvents: true, editBreaks: true, plannedEditRequests: true } },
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
      // ⛔ Ripple V2 (spec Q4). This sweep REBUILDS targets and can dispatch the
      // row onward, so a handed-off PRO/MAX post reaching it would be given a
      // destination account and published by Ripple after staff had already been
      // asked to publish it by hand — a double post. `publishHandoff: null` is
      // the state of every row today and of every LITE/FREE/ADMIN row, so this
      // is a no-op for everyone else. Written down once in
      // lib/scheduling/destination.ts.
      ...NOT_HANDED_OFF_WHERE,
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
    skippedStale: 0,
    restoredIds: [],
    publishHeldForReviewIds: [],
    skippedIdentityUnknownIds: [],
    skippedProtectedIds: [],
    clearedIds: [],
    cleanupFailedIds: [],
    skippedStaleIds: [],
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

    // A legacy shell without provenance is ambiguous on a multi-folder deal.
    // Preserve it for review rather than reconstructing the wrong target set.
    const folders = await prisma.driveWatchFolder.findMany({
      where: { userId: post.userId, campaignId: post.campaignId, isActive: true,
        ...(post.driveWatchFolderId ? { id: post.driveWatchFolderId } : {}) },
      take: 2,
    });
    if (folders.length > 1) {
      result.skippedIdentityUnknown += 1;
      result.skippedIdentityUnknownIds.push(post.id);
      continue;
    }
    const folder = folders[0] ?? null;

    if (!folder) {
      console.warn(
        `[drive-targetless-recovery] post ${post.id} has no DriveWatchFolder for campaign ${post.campaignId}`,
      );
      const outcome = await handleUnrecoverable(post, "no-folder");
      recordUnrecoverableOutcome(result, post.id, outcome);
      continue;
    }

    // A current folder opt-in is not evidence of this old shell's consent.
    // Do not reconstruct unknown intent or delete its imported content.
    if (hasExplicitSwelloIntent(folder)) {
      await recordAlert({
        severity: "WARN", source: ALERT_SOURCES.CRON_DRIVE_TARGETLESS_RECOVERY,
        code: ALERT_CODES.DRIVE_TARGETLESS_IDENTITY_UNKNOWN,
        message: "Target-less Drive post has no recorded Swello consent. Current folder defaults cannot establish its original intent; manual review required.",
        entityType: "scheduledPost", entityId: post.id,
      });
      result.skippedIdentityUnknown += 1;
      result.skippedIdentityUnknownIds.push(post.id);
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

    if (post.premiumRail && accounts.some((account) => account.platform === "FACEBOOK")) {
      await recordAlert({
        severity: "WARN", source: ALERT_SOURCES.CRON_DRIVE_TARGETLESS_RECOVERY,
        code: ALERT_CODES.DRIVE_TARGETLESS_IDENTITY_UNKNOWN,
        message: "Boosted Facebook selection requires manual repair: use the Instagram cross-post setting. The saved selection and imported content were preserved.",
        entityType: "scheduledPost", entityId: post.id,
      });
      result.skippedIdentityUnknown += 1;
      result.skippedIdentityUnknownIds.push(post.id);
      continue;
    }
    const status =
      post.status === "PENDING_APPROVAL" ? "PENDING_APPROVAL" : "SCHEDULED";
    const youtubeTitle = (post.description || post.video.filename || "video")
      .replace(/\.[^/.]+$/, "")
      .slice(0, 100);
    // Boosted YouTube seeds stamp swelloUseAccountDefaults: true from the
    // folder's CURRENT settings. Same rule as above: that is not evidence of
    // this old shell's consent, so recovery never creates it.
    const skippedBoostedYouTube = post.premiumRail === true && accounts.some((account) => account.platform === "YOUTUBE");
    if (skippedBoostedYouTube) {
      console.warn(`[drive-targetless-recovery] post ${post.id}: skipping boosted YouTube; the current folder settings are not this shell's consent.`);
    }
    const seeds = buildDriveTargetSeeds(
      { ...folder, premiumRail: post.premiumRail },
      skippedBoostedYouTube ? accounts.filter((account) => account.platform !== "YOUTUBE") : accounts,
      status,
      youtubeTitle,
      `[drive-targetless-recovery] post=${post.id}`,
    );

    if (seeds.length === 0 && skippedBoostedYouTube) {
      // Preserve the imported content: unknown consent is manual review, not deletion.
      await recordAlert({
        severity: "WARN", source: ALERT_SOURCES.CRON_DRIVE_TARGETLESS_RECOVERY,
        code: ALERT_CODES.DRIVE_TARGETLESS_IDENTITY_UNKNOWN,
        message: "Target-less boosted Drive post targets YouTube only. Current folder settings cannot establish its Swello consent; manual review required.",
        entityType: "scheduledPost", entityId: post.id,
      });
      result.skippedIdentityUnknown += 1;
      result.skippedIdentityUnknownIds.push(post.id);
      continue;
    }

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
      await lockDriveImportSettingsInTx(tx, folder);
      await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${post.id} FOR UPDATE`;
      const still = await tx.scheduledPost.findFirst({
        where: {
          id: post.id,
          userId: post.userId,
          campaignId: post.campaignId,
          publishTransport: null,
          publishJobId: null,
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
    result.cleanupFailed > 0 ||
    result.skippedStale > 0
  ) {
    console.log(
      `[drive-targetless-recovery] scanned=${result.scanned} restored=${result.targetsRestored} ` +
        `publishHeld=${result.publishHeldForReview} identityUnknown=${result.skippedIdentityUnknown} ` +
        `protected=${result.skippedProtected} cleared=${result.clearedForRetry} cleanupFailed=${result.cleanupFailed} ` +
        `stale=${result.skippedStale}`,
    );
  }

  return result;
}

type UnrecoverableOutcome =
  | "protected"
  | "deleted"
  | "cleanup-failed"
  /** F16: revalidation inside the claim transaction says this row must NOT be deleted (or already isn't there). */
  | "stale";

function recordUnrecoverableOutcome(
  result: RecoverTargetlessResult,
  postId: string,
  outcome: UnrecoverableOutcome,
): void {
  if (outcome === "protected") {
    result.skippedProtected += 1;
    result.skippedProtectedIds.push(postId);
  } else if (outcome === "stale") {
    result.skippedStale += 1;
    result.skippedStaleIds.push(postId);
  } else if (outcome === "cleanup-failed") {
    result.cleanupFailed += 1;
    result.cleanupFailedIds.push(postId);
  } else {
    result.clearedForRetry += 1;
    result.clearedIds.push(postId);
  }
}

/**
 * Result of trying to CLAIM a genuinely-abandoned Video for deletion (F16).
 *
 *   claimed         → this call deleted the Video row (cascade dropped the
 *                     post); the caller now owns freeing its storage object.
 *   already-deleted → the Video row was gone before we got there (a peer
 *                     replica's sweep won). BENIGN — not a failure.
 *   stale           → revalidation says the row must NOT be deleted; nothing
 *                     was touched.
 */
type DeleteClaim =
  | { kind: "claimed" }
  | { kind: "already-deleted" }
  | { kind: "stale"; why: string };

/**
 * F16 (2026-07-30 cross-review, codex GPT-5.6): REVALIDATE UNDER A ROW LOCK
 * BEFORE DELETING ANYTHING.
 *
 * THE RACE THIS CLOSES. The sweep opens with one `findMany` snapshot, then
 * spends many awaits per row (a folder lookup, an account lookup, seed
 * building, `recordAlert`, and every preceding row's work) before deciding to
 * delete. In that window a user can PATCH the shell — attach a campaign, drop
 * a script, rebuild its targets — and COMMIT. The old code then acted on the
 * stale snapshot: `hasActiveProductionMarker(post)` read snapshot fields that
 * no longer described the row, `targets: { none: {} }` was never rechecked at
 * all, and `video.delete` CASCADED (`ScheduledPost.video onDelete: Cascade`,
 * prisma/schema.prisma:1355) through the just-recovered ScheduledPost and, via
 * `PostTarget.scheduledPost onDelete: Cascade` (:1459), its targets. A user's
 * recovered post was destroyed, and its S3 object with it.
 *
 * WHY THIS IS ACTUALLY ATOMIC. `SELECT ... FOR UPDATE` on the parent
 * ScheduledPost is the serialization point, not just a re-read:
 *   - A concurrent `UPDATE "ScheduledPost"` (the campaign/script attach) needs
 *     the same row's write lock, so it either committed BEFORE us — and the
 *     re-read below sees it — or it blocks until we commit.
 *   - A concurrent `INSERT INTO "PostTarget"` must take FOR KEY SHARE on this
 *     parent row to validate its FK, and FOR UPDATE conflicts with FOR KEY
 *     SHARE — so a target rebuild cannot slip in between the target count
 *     below and the delete either. A plain re-read (read-committed) would miss
 *     exactly that interleaving.
 * This mirrors the FOR UPDATE parent-lock primitive `lib/posts/retry-publish.ts`
 * already uses for its FAILED→PUBLISHING claim, so the two establish the same
 * parent→child lock order and cannot deadlock against each other.
 *
 * ORDERING CHANGE (deliberate). The storage delete now happens AFTER this
 * transaction commits, not before it. The old order ("free S3 first so the
 * Video row always outlives an orphaned object") could not be preserved: it
 * destroys the user's file BEFORE anything has confirmed the file is
 * deletable, which is the irreversible half of this very bug. The cost of
 * flipping it is a possible ORPHANED S3 object if the post-commit delete fails
 * — recoverable, and reported with its `storagePath` in the cleanup-failed
 * alert. Destroying a live user's video is not recoverable. Cost of storage
 * beats loss of content.
 *
 * `deleteMany` (not `delete`) so a Video a peer replica already removed comes
 * back as `count: 0` instead of a Prisma P2025 throw — see F17 in
 * worker/index.ts for the other half of that finding (the two destructive
 * sweep call sites now share ONE cron lock, so this should be rare; it must
 * still never be reported as a failure when it happens).
 */
async function claimAbandonedVideoForDelete(
  post: OrphanPost,
  videoId: string,
): Promise<DeleteClaim> {
  return prisma.$transaction(async (tx): Promise<DeleteClaim> => {
    // (1) Serialization point — see the block comment above.
    await tx.$queryRaw`SELECT "id" FROM "ScheduledPost" WHERE "id" = ${post.id} FOR UPDATE`;

    // (2) Re-read the row as it is NOW, never as the sweep first saw it.
    const fresh = await tx.scheduledPost.findUnique({
      where: { id: post.id },
      select: REVALIDATE_SELECT,
    });
    if (!fresh) return { kind: "stale", why: "post-already-gone" };
    if (fresh.videoId !== videoId) {
      return { kind: "stale", why: "video-reattached" };
    }
    if (fresh._count.targets > 0) {
      // The exact race in the finding: targets were rebuilt (by a user PATCH,
      // a peer sweep, or the slot-fill path) after our snapshot.
      return { kind: "stale", why: "targets-recovered" };
    }
    if (hasActiveProductionMarker(fresh) || hasEditingWorkMarker(fresh)) {
      return { kind: "stale", why: "production-marker-appeared" };
    }
    if (fresh.publishJobId !== null) {
      // Dispatched since the snapshot — F10's "identity unknown" case, which
      // the caller's own pre-check can only have evaluated against stale data.
      return { kind: "stale", why: "dispatched-since-snapshot" };
    }
    // F2b, re-checked inside the lock: `videoId` is NOT unique, and cascading
    // this delete would kill any sibling post pointing at the same Video.
    const siblingCount = await tx.scheduledPost.count({
      where: { videoId, id: { not: post.id } },
    });
    if (siblingCount > 0) return { kind: "stale", why: "shared-video" };

    const deleted = await tx.video.deleteMany({ where: { id: videoId } });
    return deleted.count === 0
      ? { kind: "already-deleted" }
      : { kind: "claimed" };
  }, DELETE_CLAIM_TX_OPTIONS);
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
  const protectedByMarker = hasActiveProductionMarker(post) || hasEditingWorkMarker(post);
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

  // Genuinely abandoned + unprotected AS OF THE SNAPSHOT. Everything above is
  // a cheap early exit; the binding decision is made by the revalidating
  // claim transaction (F16), which re-checks all of it under a row lock and is
  // the only thing allowed to actually delete. Track both the DB and the
  // storage failure independently instead of swallowing them (F12).
  let storageFailed = false;
  let videoDeleteFailed = false;

  let claim: DeleteClaim;
  try {
    claim = await claimAbandonedVideoForDelete(post, videoId);
  } catch (e) {
    // The claim transaction itself failed (P2028 pool pressure, P2034
    // deadlock, connection blip). We never claimed, so we deliberately do NOT
    // touch storage — the Video row still references it and a later tick can
    // retry the whole decision cleanly.
    videoDeleteFailed = true;
    claim = { kind: "stale", why: "claim-tx-failed" };
    console.warn(
      `[drive-targetless-recovery] delete-claim transaction failed for video ${videoId} (post ${post.id}):`,
      e,
    );
  }

  if (!videoDeleteFailed && claim.kind === "stale") {
    // F16: the row changed under us between the sweep's snapshot and now —
    // most importantly, a user may have just recovered it. Nothing deleted.
    console.warn(
      `[drive-targetless-recovery] post ${post.id} (${reason}) was NOT deleted — revalidation under the row lock ` +
        `found it is no longer deletable (${claim.why}). Snapshot was stale; nothing was touched.`,
    );
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.CRON_DRIVE_TARGETLESS_RECOVERY,
      code: ALERT_CODES.DRIVE_TARGETLESS_UNRECOVERABLE_PROTECTED,
      message: `Target-less Drive shell ${post.id} (${reason}) was about to be deleted, but revalidation under the row lock found it is no longer deletable (${claim.why}) — nothing was deleted.`,
      entityType: "scheduledPost",
      entityId: post.id,
      context: {
        reason,
        why: claim.why,
        videoId,
        campaignId: post.campaignId,
        revalidated: true,
      },
    });
    return "stale";
  }

  if (claim.kind === "already-deleted") {
    // A peer replica's sweep already removed this Video. Its storage object
    // may or may not have been freed yet; an S3 delete is idempotent, so
    // finish the job rather than risk an orphan. NOT a failure — this is
    // exactly the P2025-on-a-concurrent-delete case that used to raise a
    // spurious DRIVE_TARGETLESS_CLEANUP_FAILED alert (F17).
    console.log(
      `[drive-targetless-recovery] video ${videoId} (post ${post.id}) was already deleted by a peer sweep — benign; ensuring its storage object is freed.`,
    );
  }

  // Only ever free the object once the Video row it belongs to is provably
  // gone. If the claim transaction failed we own nothing, and the surviving
  // Video row is the only reference to `storagePath`.
  if (storagePath && !videoDeleteFailed) {
    await deleteStorageObject(storagePath).catch((e) => {
      storageFailed = true;
      console.warn(
        `[drive-targetless-recovery] failed to delete storage ${storagePath}:`,
        e,
      );
    });
  }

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
