import { isOutAtEditor } from "@/lib/posts/editor-hold";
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
 * DELETED: `Video.storagePath` — the object the publish path actually posted —
 *   AND the Instagram-compat encode cached beside it at
 *   `instagramCompatPath(storagePath)`. That sibling is derived, never stored
 *   in a column, so a sweep that deleted only `storagePath` would strand it in
 *   the bucket with nothing left able to name it. `deleteVideoObject` in
 *   lib/storage.ts owns both halves; there is exactly one copy of the naming
 *   rule and this file must not grow a second.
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
import { deleteStorageObject, deleteVideoObject } from "@/lib/storage";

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
  editClaimDueAt?: Date | null;
  editDeliveryDueAt?: Date | null;
  targets: { status: string; publishedAt: Date | null }[];
  plannedEditRequests: { status: string }[];
  batchEditRequest?: { status: string } | null;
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
  if (
    post.publishHandoff !== null &&
    post.publishHandoff !== "SHEET_PUBLISHED"
  ) {
    return `handoff=${post.publishHandoff}`;
  }

  // Out at an editor, or a revision round is open — the editor is working from
  // these bytes right now.
  if (isOutAtEditor(post)) return "out-at-editor";
  if (
    post.plannedEditRequests.some((r) =>
      (EDIT_IN_FLIGHT as readonly string[]).includes(r.status),
    ) || (post.batchEditRequest && (EDIT_IN_FLIGHT as readonly string[]).includes(post.batchEditRequest.status))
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
  /**
   * Bytes freed (or, in a dry run, that WOULD be freed) — **ORIGINALS ONLY**.
   *
   * This is the sum of `Video.sizeBytes` / `EditRequestAsset.sizeBytes`, the
   * sizes we already hold in the DB. The Instagram-compat sibling IS deleted
   * (see the file docblock) but its size is stored nowhere, so counting it
   * truthfully would cost a `HeadObject` per swept video on every cron tick,
   * forever, to make a REPORTING number prettier. The deletion is exactly as
   * complete either way, so the number is scoped instead of approximated: real
   * bytes reclaimed are this figure or a little more, never less.
   */
  bytes: number;
  /** `postBlocksClipDeletion` reason -> how many candidates it kept. */
  keptReasons: Record<string, number>;
}

/**
 * ⚠️ DRY RUN IS THE DEFAULT EVERYWHERE A HUMAN CAN INVOKE THIS.
 *
 * There is no separate dev bucket: `S3_BUCKET_NAME` is production from every
 * checkout. `worker/clip-retention-dry-run.ts` therefore refuses to delete
 * unless it is passed `--delete` explicitly. The CRON tick is the one caller
 * that passes `dryRun: false`, and it does so by name.
 */
export interface SweepOptions {
  /** When true, nothing is deleted and nothing is stamped; counts still add up. */
  dryRun?: boolean;
}

function tally(reasons: Record<string, number>, reason: string): void {
  reasons[reason] = (reasons[reason] ?? 0) + 1;
}

const POST_SELECT = {
  status: true,
  publishHandoff: true,
  creativePhase: true, editClaimDueAt: true, editDeliveryDueAt: true,
  targets: { select: { status: true, publishedAt: true } },
  plannedEditRequests: { select: { status: true } },
  batchEditRequest: { select: { status: true } },
} as const;

function toRow(p: {
  status: string;
  publishHandoff: string | null;
  creativePhase: string | null;
  editClaimDueAt?: Date | null;
  editDeliveryDueAt?: Date | null;
  targets: { status: string; publishedAt: Date | null }[];
  plannedEditRequests: { status: string }[];
  batchEditRequest?: { status: string } | null;
}): RetentionPostRow {
  return p;
}

export async function runClipRetentionSweep(
  now: Date = new Date(),
  { dryRun = false }: SweepOptions = {},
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
      sizeBytes: true,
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
    bytes: 0,
    keptReasons: {},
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
      tally(result.keptReasons, blocker);
      continue;
    }

    if (dryRun) {
      result.deleted += 1;
      result.bytes += Number(video.sizeBytes);
      continue;
    }

    try {
      // `deleteVideoObject`, not `deleteStorageObject`: an Instagram publish
      // caches a compatible encode beside the original and nothing else ever
      // names that key. The helper deletes the original STRICTLY (a real
      // failure throws into the catch below and the row stays un-stamped for
      // the next tick) and the sibling BEST-EFFORT — most videos never went to
      // Instagram and so have no sibling, which is the normal case, not a
      // failure, and never stops the original from going.
      //
      // S3 `DeleteObject` is a no-op 204 for a key that is already gone, so a
      // second run over an already-deleted object succeeds and deletes nothing
      // twice. The stamp below is what actually stops the re-read.
      await deleteVideoObject(video.storagePath);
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
    if (stamped.count > 0) {
      result.deleted += 1;
      result.bytes += Number(video.sizeBytes);
    }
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

/* ══════════════════════════════════════════════════════════════════════════
 * PART TWO — THE RAW CLIPS (`EditRequestAsset.storagePath`)
 *
 * The half above deletes ONE file per post: the finished cut that was actually
 * published. This half deletes the pile that made it — every clip, image and
 * audio bed the creator uploaded and handed to an editor. There are many per
 * job and they are unedited, so this is the bigger saving of the two.
 *
 * ── THE LINK THE FIRST HALF COULD NOT FIND ────────────────────────────────
 * `EditRequest.scheduledPostId` is NULLABLE and is set ONLY when the New-video
 * composer's Plan path raised the request. The common /editing flow leaves it
 * NULL forever, so "was this posted?" is genuinely unanswerable through that
 * column — which is exactly why the first half deferred this.
 *
 * The real link runs through the DELIVERED CUT, and it already exists in this
 * codebase — `lib/editor/request-performance.ts` and
 * `addDeliveredEditToPlanner` both walk it:
 *
 *     EditRequest.deliveredAssetPath  ──@unique──▶  Video.storagePath
 *     Video ──▶ ScheduledPost.videoId (scheduledPosts)
 *           └─▶ ScheduledPost.editedVideoId (deliveredForPosts)
 *     ScheduledPost ──▶ PostTarget.status/publishedAt  ── "is it posted?"
 *
 * So the raw clips inherit the finished cut's publish state, and the ENTIRE
 * "what counts as posted" question — both rails, the grace period, the
 * SHEET_WRITTEN refusal — is answered by the SAME `postBlocksClipDeletion`
 * predicate above. No second definition of "posted", no second grace constant.
 *
 * `EditRequest.scheduledPost` (the composer planner row) is unioned in on top,
 * so a composer-raised job is judged by its planner row as well as by whatever
 * the cut ended up on. More posts can only ever mean more blockers.
 *
 * ── WHAT HAS NO LINK, AND IS THEREFORE NEVER TOUCHED ──────────────────────
 * A request that is not DELIVERED (AVAILABLE, CLAIMED, CANCELLED), a DELIVERED
 * request whose cut never became a `Video`, and a cut whose `Video` no post
 * ever used: all of these have NO traceable path to a publish, so they are
 * kept, forever, by design. Raw footage is the creator's only copy — an honest
 * partial that frees most of the bytes beats a complete one that eats
 * somebody's work.
 *
 * ── THE REVISION WINDOW, WHICH IS THE DANGEROUS ONE ───────────────────────
 * A revision needs the ORIGINAL clips, not the cut, so getting this wrong is
 * the case most likely to destroy real work. Two facts, both verified against
 * `requestEditRevision` (lib/editor/requests.ts):
 *
 *   1. It refuses unless `status = DELIVERED`. A round already in flight has
 *      flipped the request back to CLAIMED, so `status !== "DELIVERED"` below
 *      blocks every open round — including the second, third and nth.
 *   2. There is NO time bound and NO round cap on it. A DELIVERED request can
 *      be sent back for a remake at any point, forever.
 *
 * (2) means the window cannot be closed by the edit-request lifecycle alone —
 * nothing ever closes it. The only thing that does is the post going LIVE and
 * staying live: once the cut is published and `CLIP_RETENTION_GRACE_DAYS` have
 * passed, the creator has posted the thing and moved on. That is the exact
 * scenario the grace constant was written for ("a creator asking an editor for
 * one more pass off the posted cut"), so it is reused rather than re-invented.
 * A remake asked for after that gets the posted cut as its source, not the raw
 * clips — the same trade the first half already made for `Video.storagePath`.
 *
 * ── STILL NOT COVERED (a real follow-up, not a silent gap) ────────────────
 * `EditRequestRevision.supersededAssetPath` — a REJECTED cut's object — and a
 * superseded `Video` that no post references any more are both untouched. The
 * first half's candidate query requires `scheduledPosts: { some: PUBLISHED }`,
 * and a superseded video is unhooked from its post by `requestEditRevision`,
 * so it can never become a candidate. Deleting an orphan is a different
 * predicate ("nothing references this") from this one ("everything that
 * references this is done"), and it gets its own sweep.
 * ══════════════════════════════════════════════════════════════════════════ */

/** The only edit-request state in which a delivered cut exists and is settled. */
const EDIT_REQUEST_DELIVERED = "DELIVERED";

export interface EditAssetRetentionRow {
  status: string;
  deliveredAssetPath: string | null;
  /** The composer planner row plus every post carrying the delivered cut. */
  posts: RetentionPostRow[];
}

/**
 * Returns a REASON the raw clips must be kept, or `null` when the job is done
 * with them. Pure, so every branch below is unit-testable without a publish.
 */
export function editRequestBlocksAssetDeletion(
  request: EditAssetRetentionRow,
  now: Date,
): string | null {
  // A revision round in flight is CLAIMED, not DELIVERED — see the docblock.
  // AVAILABLE/CLAIMED/CANCELLED all land here and all keep the clips.
  if (request.status !== EDIT_REQUEST_DELIVERED) {
    return `request=${request.status}`;
  }
  // Delivered with nothing stored: there is no cut to trace, so no link.
  if (!request.deliveredAssetPath) return "no-delivered-cut";
  // The delivered cut never became a Video, or no post ever used it.
  if (request.posts.length === 0) return "no-linked-post";

  // Every post carrying the cut must be genuinely published, on either rail,
  // past the same grace. One blocker keeps the whole bundle.
  return (
    request.posts
      .map((p) => postBlocksClipDeletion(p, now))
      .find((r) => r !== null) ?? null
  );
}

export interface EditAssetRetentionSweepResult extends ClipRetentionSweepResult {
  /** Edit requests examined this tick (`scanned` counts ASSET rows). */
  requestsScanned: number;
}

export async function runEditAssetRetentionSweep(
  now: Date = new Date(),
  { dryRun = false }: SweepOptions = {},
): Promise<EditAssetRetentionSweepResult> {
  // Coarse SQL filter only — "delivered, and still has un-swept assets". The
  // real decision is `editRequestBlocksAssetDeletion`.
  const requests = await prisma.editRequest.findMany({
    where: {
      status: EDIT_REQUEST_DELIVERED,
      deliveredAssetPath: { not: null },
      assets: { some: { clipsDeletedAt: null } },
    },
    select: {
      id: true,
      status: true,
      deliveredAssetPath: true,
      scheduledPost: { select: POST_SELECT },
      assets: {
        where: { clipsDeletedAt: null },
        select: { id: true, storagePath: true, sizeBytes: true },
      },
    },
    orderBy: { deliveredAt: "asc" },
    take: MAX_PER_TICK,
  });

  const result: EditAssetRetentionSweepResult = {
    requestsScanned: requests.length,
    scanned: 0,
    deleted: 0,
    kept: 0,
    failed: 0,
    bytes: 0,
    keptReasons: {},
  };
  if (requests.length === 0) return result;

  // ONE join for the whole page: delivered path -> Video -> its posts. Doing
  // this per request would be MAX_PER_TICK round trips inside a cron tick.
  const paths = requests
    .map((r) => r.deliveredAssetPath)
    .filter((p): p is string => typeof p === "string" && p.length > 0);
  const videos = await prisma.video.findMany({
    where: { storagePath: { in: paths } },
    select: {
      storagePath: true,
      scheduledPosts: { select: POST_SELECT },
      deliveredForPosts: { select: POST_SELECT },
    },
  });
  const postsByPath = new Map<string, RetentionPostRow[]>(
    videos.map((v) => [
      v.storagePath,
      [...v.scheduledPosts, ...v.deliveredForPosts].map(toRow),
    ]),
  );

  for (const request of requests) {
    result.scanned += request.assets.length;
    const posts = [
      ...(request.scheduledPost ? [toRow(request.scheduledPost)] : []),
      ...(request.deliveredAssetPath
        ? (postsByPath.get(request.deliveredAssetPath) ?? [])
        : []),
    ];
    const blocker = editRequestBlocksAssetDeletion(
      {
        status: request.status,
        deliveredAssetPath: request.deliveredAssetPath,
        posts,
      },
      now,
    );
    if (blocker) {
      result.kept += request.assets.length;
      for (let i = 0; i < request.assets.length; i += 1) {
        tally(result.keptReasons, blocker);
      }
      continue;
    }

    for (const asset of request.assets) {
      if (dryRun) {
        result.deleted += 1;
        result.bytes += asset.sizeBytes;
        continue;
      }
      try {
        // Plain `deleteStorageObject`, unlike the finished-cut half above: a
        // raw ingredient clip is never handed to Instagram, so no compat
        // encode is ever cached beside it and there is no sibling to name.
        //
        // A DeleteObject on a key that is already gone is a 204, and a 404 from
        // any other shape is treated as success too — a re-run must not fail.
        await deleteStorageObject(asset.storagePath);
      } catch (err) {
        if (!isMissingObject(err)) {
          result.failed += 1;
          console.error(
            `[clip-retention] asset ${asset.id} delete failed:`,
            err,
          );
          continue;
        }
      }
      const stamped = await prisma.editRequestAsset.updateMany({
        where: { id: asset.id, clipsDeletedAt: null },
        data: { clipsDeletedAt: now },
      });
      if (stamped.count > 0) {
        result.deleted += 1;
        result.bytes += asset.sizeBytes;
      }
    }
  }

  return result;
}
