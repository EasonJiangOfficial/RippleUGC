/**
 * worker/clip-retention-sweep.ts — delete a video's S3 bytes once the post
 * that used it is genuinely published on BOTH rails.
 *
 * Owner ruling, 2026-08-31: *"video clips should not stay in S3 forever after
 * posting. That's dumb. Delete them after the video has already been posted
 * because after that point the video clips don't matter anymore. Once the video
 * has been actually posted, obviously posted is going to be different using
 * boosted posting versus normal posting so make sure both systems work."*
 *
 * Before this, `deleteStorageObject` had ~30 callers and every single one was
 * event-driven (a user deletes a video, an upload aborts, a logo is replaced).
 * Nothing was age- or lifecycle-driven, so posted footage accumulated forever.
 *
 * ── WHAT IS DELETED, AND WHAT IS KEPT ──────────────────────────────────────
 * DELETED: `Video.storagePath` — the object the publish path actually posted.
 * KEPT:
 *   • the `Video` ROW (PlatformPost links, duration, filename, analytics);
 *   • `Video.thumbnailPath` — kilobytes, and it is what the planner and the
 *     post detail page render for a published post. Deleting it would blank
 *     the creator's history for no meaningful saving;
 *   • `EditRequestAsset.storagePath` (the editor's ingredient bundle).
 *     `EditRequest.scheduledPostId` is NULLABLE and usually null, so "has this
 *     been posted?" is unanswerable for most of them. A separate sweep with
 *     its own predicate, not a guess bolted onto this one.
 *
 * ── "POSTED" IS TWO DIFFERENT THINGS, AND BOTH ARE HANDLED ─────────────────
 *   • NORMAL rail (AUTO_PUBLISH): the worker publishes through Post for Me and
 *     writes `PostTarget.status = PUBLISHED` + `publishedAt`. `publishHandoff`
 *     stays NULL.
 *   • BOOSTED rail (EXTERNAL_HANDOFF): the row goes to the staff Google Sheet.
 *     `lib/sheets/handoff-writeback.ts` settles it ONLY when a human filled the
 *     "Posted at (UTC)" cell — that transition sets the targets PUBLISHED with
 *     a `publishedAt` and moves `publishHandoff` to SHEET_PUBLISHED.
 *
 * ⛔ `SHEET_WRITTEN` IS NOT POSTED. It means the row reached the sheet and the
 * partner has not acted yet — the footage is exactly what they are about to
 * post with, and `lib/sheets/handoff-video-link.ts` hands them a signed URL to
 * that same object. Deleting there would destroy the file mid-handoff. Only
 * NULL (normal rail, settled by us) and SHEET_PUBLISHED (boosted rail, settled
 * by a human) are accepted; SHEET_PENDING and SHEET_WRITTEN are refused by
 * name in `postBlocksClipDeletion`.
 *
 * ── SWEEP, NOT A PUBLISH-PATH HOOK ────────────────────────────────────────
 * Deleting inside the publish path would mean a multi-platform post that
 * half-fails could end up published on one platform with its footage already
 * gone — and the publish path is a money-adjacent hot path. A sweep asks the
 * question after the fact, is re-runnable, and its predicate is unit-testable
 * without a publish.
 *
 * Worker-only (Railway). Never import this from the Next.js app.
 */
import { prisma } from "@/lib/prisma";
import { deleteStorageObject } from "@/lib/storage";

/**
 * How long after the LAST target published before the bytes may go.
 *
 * Owner ruling 2026-08-31 said "after posting" with no number, so this is the
 * conservative reading: a week covers a failed-republish, a support ticket, a
 * creator asking an editor for one more pass off the posted cut, and the
 * 24h TikTok cap-retry window several times over. It is deliberately a named
 * constant so raising it is a one-line, reviewable change.
 */
export const CLIP_RETENTION_GRACE_DAYS = 7;
const GRACE_MS = CLIP_RETENTION_GRACE_DAYS * 24 * 60 * 60 * 1000;

/** Bounded per tick so one backlog cannot monopolize the worker loop. */
const MAX_PER_TICK = 200;

/** Handoff states in which the footage is still needed by a human. */
const HANDOFF_NOT_POSTED = ["SHEET_PENDING", "SHEET_WRITTEN"] as const;
/** Edit-request states that mean a round trip is still in flight. */
const EDIT_IN_FLIGHT = ["AVAILABLE", "CLAIMED"] as const;

export interface RetentionPostRow {
  status: string;
  publishHandoff: string | null;
  creativePhase: string | null;
  targets: { status: string; publishedAt: Date | null }[];
  plannedEditRequests: { status: string }[];
}

/**
 * The single predicate. Returns a REASON the video must be kept, or `null`
 * when this post no longer needs the bytes.
 *
 * Every referencing post must return `null` — one post keeping the file keeps
 * it for all of them, because a `Video` can be attached to many `ScheduledPost`
 * rows (`storagePath` is `@unique`, so the object itself is never shared
 * between two Video rows).
 */
export function postBlocksClipDeletion(
  post: RetentionPostRow,
  now: Date,
): string | null {
  if (post.status !== "PUBLISHED") return `status=${post.status}`;

  // Rail check, deny-list FIRST so the dangerous states are refused by name
  // even if someone later loosens the allow-list below.
  if (
    post.publishHandoff !== null &&
    (HANDOFF_NOT_POSTED as readonly string[]).includes(post.publishHandoff)
  ) {
    return `handoff=${post.publishHandoff}`;
  }
  // NULL = normal rail (we published it); SHEET_PUBLISHED = a human did.
  if (post.publishHandoff !== null && post.publishHandoff !== "SHEET_PUBLISHED") {
    return `handoff=${post.publishHandoff}`;
  }

  // Out at an editor, or a revision round is open — the editor is working from
  // these bytes right now.
  if (post.creativePhase === "EDITING") return "out-at-editor";
  if (
    post.plannedEditRequests.some((r) =>
      (EDIT_IN_FLIGHT as readonly string[]).includes(r.status),
    )
  ) {
    return "edit-in-flight";
  }

  // Multi-platform: EVERY target must have actually published. A FAILED or
  // still-SCHEDULED target is retryable and `lib/posts/retry-publish.ts` reads
  // `post.video.storagePath` to do it.
  if (post.targets.length === 0) return "no-targets";
  const cutoff = new Date(now.getTime() - GRACE_MS);
  for (const t of post.targets) {
    if (t.status !== "PUBLISHED") return `target=${t.status}`;
    if (!t.publishedAt) return "target-missing-publishedAt";
    if (t.publishedAt > cutoff) return "within-grace";
  }
  return null;
}

export interface ClipRetentionSweepResult {
  /** Candidate videos examined this tick. */
  scanned: number;
  /** Videos whose S3 object was deleted and row stamped. */
  deleted: number;
  /** Candidates a referencing post still needs. */
  kept: number;
  /** Deletions that threw (the row is NOT stamped; the next tick retries). */
  failed: number;
}

const POST_SELECT = {
  status: true,
  publishHandoff: true,
  creativePhase: true,
  targets: { select: { status: true, publishedAt: true } },
  plannedEditRequests: { select: { status: true } },
} as const;

function toRow(p: {
  status: string;
  publishHandoff: string | null;
  creativePhase: string | null;
  targets: { status: string; publishedAt: Date | null }[];
  plannedEditRequests: { status: string }[];
}): RetentionPostRow {
  return p;
}

export async function runClipRetentionSweep(
  now: Date = new Date(),
): Promise<ClipRetentionSweepResult> {
  // Coarse SQL filter only — "never swept, and at least one published post
  // uses it". The real decision is `postBlocksClipDeletion` below, so the
  // query stays readable instead of encoding the whole rule in nested NOTs.
  const candidates = await prisma.video.findMany({
    where: {
      clipsDeletedAt: null,
      scheduledPosts: { some: { status: "PUBLISHED" } },
    },
    select: {
      id: true,
      storagePath: true,
      scheduledPosts: { select: POST_SELECT },
      deliveredForPosts: { select: POST_SELECT },
    },
    orderBy: { createdAt: "asc" },
    take: MAX_PER_TICK,
  });

  const result: ClipRetentionSweepResult = {
    scanned: candidates.length,
    deleted: 0,
    kept: 0,
    failed: 0,
  };

  for (const video of candidates) {
    // `deliveredForPosts` matters: this Video may also be an editor's cut that
    // another post has NOT accepted yet. That post keeps it.
    const posts = [...video.scheduledPosts, ...video.deliveredForPosts];
    const blocker = posts
      .map((p) => postBlocksClipDeletion(toRow(p), now))
      .find((r) => r !== null);
    if (blocker) {
      result.kept += 1;
      continue;
    }

    try {
      // S3 `DeleteObject` is a no-op 204 for a key that is already gone, so a
      // second run over an already-deleted object succeeds and deletes nothing
      // twice. The stamp below is what actually stops the re-read.
      await deleteStorageObject(video.storagePath);
    } catch (err) {
      if (!isMissingObject(err)) {
        result.failed += 1;
        console.error(`[clip-retention] ${video.id} delete failed:`, err);
        continue;
      }
    }

    // Guarded on the marker still being NULL so two ticks cannot both count it.
    const stamped = await prisma.video.updateMany({
      where: { id: video.id, clipsDeletedAt: null },
      data: { clipsDeletedAt: now },
    });
    if (stamped.count > 0) result.deleted += 1;
  }

  return result;
}

/** An S3 404 on a second run is success, not an error. */
function isMissingObject(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as {
    name?: string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    e.name === "NoSuchKey" ||
    e.name === "NotFound" ||
    e.Code === "NoSuchKey" ||
    e.$metadata?.httpStatusCode === 404
  );
}
