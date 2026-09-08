/**
 * Reference-video link helpers — the planner's optional pointer from a
 * ScheduledPost to an inspiration video the user is recreating.
 *
 * Two sources are supported: TrendVideo (niche-wide discovered corpus)
 * and PublicCreatorVideo (per-creator scraped video). Both are Pro-gated
 * inspiration content — access is granted to any Pro/Admin/trialing user
 * (the route layer enforces that gate before calling these helpers).
 *
 * The link is intentionally loose:
 *   * No FK — the source row can be deleted by ingestion churn without
 *     cascading into the user's post.
 *   * A snapshot of the display fields (title, thumbnail, video URL,
 *     platform, createdAt) is persisted at link time so the planner card
 *     still renders after the source row is gone.
 */
import { Prisma, ReferenceVideoType, type ScheduledPost } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import {
  clampScript,
  clampDescription,
  stripHashtags,
} from "@/lib/posts/constants";
import { TUTORIAL_DESCRIPTION_PREFIX } from "@/lib/planner/inline-reschedule";

// ─── Errors ──────────────────────────────────────────────────────────────────

export class PostNotFoundError extends Error {
  constructor() {
    super("Post not found");
    this.name = "PostNotFoundError";
  }
}

export class ReferenceVideoNotFoundError extends Error {
  constructor() {
    super("Reference video not found");
    this.name = "ReferenceVideoNotFoundError";
  }
}

// ─── Snapshot shape ──────────────────────────────────────────────────────────

/**
 * The denormalised view of an inspiration video stored on the post at
 * link time. Persisted so the planner card still renders if the source
 * row in TrendVideo / PublicCreatorVideo is later deleted.
 */
export interface ReferenceVideoSnapshot {
  readonly title: string | null;
  readonly thumbnailUrl: string | null;
  readonly videoUrl: string | null;
  /**
   * Permalink to the original post (the source row's `postUrl`). Persisted so
   * the viewer's "open original" / embed has a fallback when `videoUrl`
   * (a direct CDN media URL) is null — which is always the case for refs
   * scraped from a pasted URL, where we never have a direct media URL
   * (codex MEDIUM-3).
   */
  readonly postUrl: string | null;
  readonly platform: string | null;
  readonly createdAt: string; // ISO 8601 — when the source row was created
}

/**
 * Build the snapshot for a TrendVideo. `caption` is treated as the
 * display title (we don't have a separate title column).
 *
 * `thumbnailUrl` is stored as the self-healing `/api/thumbnail` proxy URL
 * (keyed by the source row id) rather than the raw signed CDN URL: the raw URL
 * expires within hours, so a persisted snapshot built from it would render a
 * broken image in the viewer. The proxy route fetches/recovers/mirrors on
 * access. Matches the optimistic value the picker produces via
 * lib/inspiration/videos-list, so optimistic and persisted snapshots agree.
 */
function snapshotFromTrendVideo(
  id: string,
  v: {
    caption: string | null;
    thumbnailUrl: string | null;
    mediaUrl: string | null;
    postUrl: string | null;
    platform: string;
    createdAt: Date;
  },
): ReferenceVideoSnapshot {
  return {
    title: v.caption,
    thumbnailUrl: selfHealingThumbUrl(id, "TREND_VIDEO", v.thumbnailUrl),
    videoUrl: v.mediaUrl,
    postUrl: v.postUrl,
    platform: v.platform,
    createdAt: v.createdAt.toISOString(),
  };
}

/**
 * Build the snapshot for a PublicCreatorVideo. The platform comes from
 * the parent PublicCreator row — callers must include it.
 *
 * See `snapshotFromTrendVideo` for why `thumbnailUrl` is stored as the
 * self-healing `/api/thumbnail` proxy URL rather than the raw CDN URL.
 */
function snapshotFromPublicCreatorVideo(
  id: string,
  v: {
    caption: string | null;
    thumbnailUrl: string | null;
    mediaUrl: string | null;
    postUrl: string | null;
    platform: string;
    createdAt: Date;
  },
): ReferenceVideoSnapshot {
  return {
    title: v.caption,
    thumbnailUrl: selfHealingThumbUrl(id, "PUBLIC_CREATOR_VIDEO", v.thumbnailUrl),
    videoUrl: v.mediaUrl,
    postUrl: v.postUrl,
    platform: v.platform,
    createdAt: v.createdAt.toISOString(),
  };
}

// ─── Link / Unlink ──────────────────────────────────────────────────────────

/**
 * Attach a reference video to a scheduled post.
 *
 * Validates:
 *   1. The post exists and is owned by `userId`.
 *   2. The reference video row exists (TrendVideo or PublicCreatorVideo).
 *
 * Throws `PostNotFoundError` / `ReferenceVideoNotFoundError` so the
 * route layer can map them to 404 responses.
 *
 * The update uses `updateMany({ where: { id, userId } })` so the
 * ownership predicate is part of the write — closes the TOCTOU window
 * between the initial findFirst and the update.
 *
 * Returns the updated post (raw Prisma row).
 */
export async function linkReferenceVideo(
  postId: string,
  type: ReferenceVideoType,
  refId: string,
  userId: string,
): Promise<ScheduledPost> {
  // Look up the reference row and build a snapshot. Both source models
  // are Pro-gated inspiration content — the route layer enforces that
  // gate before calling us, so we only need to confirm the row exists.
  let snapshot: ReferenceVideoSnapshot;
  // The reference video's ASR transcript — auto-filled into the post's shooting
  // `script` below when that script is still empty (never clobbers one the user
  // already wrote). Both source models carry `transcript` from enrichment.
  let transcript: string | null = null;
  // The reference video's caption — auto-filled into the post's `description`
  // (the posted caption) below, with hashtags stripped, when that description is
  // still empty. Both source models carry `caption`.
  let caption: string | null = null;
  if (type === ReferenceVideoType.TREND_VIDEO) {
    const trend = await prisma.trendVideo.findUnique({
      where: { id: refId },
      select: {
        caption: true,
        thumbnailUrl: true,
        mediaUrl: true,
        postUrl: true,
        platform: true,
        createdAt: true,
        transcript: true,
      },
    });
    if (!trend) {
      // Confirm the post exists so the caller gets the right 404 reason —
      // "reference video not found" vs "post not found". Cheap, single
      // query, only on the rare error path.
      await assertPostOwned(postId, userId);
      throw new ReferenceVideoNotFoundError();
    }
    snapshot = snapshotFromTrendVideo(refId, trend);
    transcript = trend.transcript;
    caption = trend.caption;
  } else {
    const pcv = await prisma.publicCreatorVideo.findUnique({
      where: { id: refId },
      select: {
        caption: true,
        thumbnailUrl: true,
        mediaUrl: true,
        postUrl: true,
        createdAt: true,
        transcript: true,
        creator: { select: { platform: true } },
      },
    });
    if (!pcv) {
      await assertPostOwned(postId, userId);
      throw new ReferenceVideoNotFoundError();
    }
    snapshot = snapshotFromPublicCreatorVideo(refId, {
      caption: pcv.caption,
      thumbnailUrl: pcv.thumbnailUrl,
      mediaUrl: pcv.mediaUrl,
      postUrl: pcv.postUrl,
      platform: pcv.creator.platform,
      createdAt: pcv.createdAt,
    });
    transcript = pcv.transcript;
    caption = pcv.caption;
  }

  // Atomic ownership-checked update — no TOCTOU window. If the post is
  // missing or owned by someone else, count is 0 and we throw.
  const result = await prisma.scheduledPost.updateMany({
    where: { id: postId, userId },
    data: {
      referenceVideoType: type,
      referenceVideoId: refId,
      // Cast through `unknown` because Prisma's JsonValue type is broad —
      // our snapshot interface is a strict subset and is safe to store.
      referenceVideoSnapshot: snapshot as unknown as Prisma.InputJsonValue,
    },
  });
  if (result.count === 0) throw new PostNotFoundError();

  // Auto-fill the shooting SCRIPT from the reference video's transcript — but
  // ONLY when the post's script is still empty, so attaching a reference never
  // clobbers a script the user already wrote. Ownership-scoped + atomic (the
  // OR predicate no-ops when the script is non-empty). A null/blank transcript
  // is a no-op. This is what makes "attach a reference → its script appears in
  // the planner's Script field" work.
  //
  // clampScript: transcripts are unbounded but the post routes enforce
  // `script.max(5000)` — an over-limit server write would make every later
  // autosave/Schedule PATCH 400 on data we wrote ourselves.
  if (transcript && transcript.trim().length > 0) {
    await prisma.scheduledPost.updateMany({
      where: { id: postId, userId, OR: [{ script: null }, { script: "" }] },
      data: { script: clampScript(transcript) },
    });
  }

  // Auto-fill the posted CAPTION (`description`) from the reference video's own
  // caption, HASHTAGS STRIPPED (owner ask 2026-07-07) — but ONLY when the post's
  // description is still empty, so attaching a reference never clobbers a caption
  // the user already wrote (`description = ""` predicate, scoped + atomic). A
  // caption that is null/blank or hashtag-only strips to "" and is a no-op.
  // clampDescription keeps it inside the `description.max(2200)` route contract.
  //
  // `description` is NOT a free-text column: a leading "[Tutorial] " is a
  // SYSTEM-OWNED SENTINEL. It marks a row as demo data, and three separate
  // places read it as a fact about the row rather than as text the content
  // came with — app/api/posts/[id]/route.ts refuses most mutations on such a
  // post (isExistingTutorialPost) and refuses to enqueue it for publish
  // (isTutorialPost), lib/planner/inline-reschedule hides the reschedule
  // control, and POST /api/tutorial/cleanup HARD-DELETES every post whose
  // description carries it, with none of the DELETE route's guards.
  //
  // A reference caption is EXTERNAL, ATTACKER-CONTROLLED text: anyone can
  // publish a video captioned "[Tutorial] ..." on a scraped platform and have
  // it land verbatim in TrendVideo/PublicCreatorVideo.caption, from where any
  // creator who attaches it — including a different creator, since the trend
  // corpus is niche-wide — would get the sentinel written onto their own post.
  // That post is then silently un-schedulable, un-publishable, and deletable
  // by the tutorial janitor. Never let a scraped caption mint the sentinel:
  // skip the auto-fill entirely and leave the creator to write their own
  // caption. (The user typing it themselves is a different door and is the
  // post routes' business, not ours.)
  if (caption && caption.trim().length > 0) {
    const cleaned = stripHashtags(caption);
    if (cleaned.length > 0 && !cleaned.startsWith(TUTORIAL_DESCRIPTION_PREFIX)) {
      await prisma.scheduledPost.updateMany({
        // Reference links and scripts are planner metadata. A caption is a
        // publishing input: once another transport owns the post, only its
        // confirmed change workflow may alter that input. Keep this in the
        // write predicate so an ownership change cannot race the auto-fill.
        where: { id: postId, userId, description: "", publishTransport: null },
        data: { description: clampDescription(cleaned) },
      });
    }
  }

  // Read back the row for the response. The route layer only needs the
  // link fields, but returning the full ScheduledPost keeps the helper
  // composable with anything that wants the whole record.
  const updated = await prisma.scheduledPost.findUniqueOrThrow({
    where: { id: postId },
  });
  return updated;
}

/**
 * Remove the reference-video link from a scheduled post. Idempotent —
 * unlinking an already-unlinked post is a no-op success.
 *
 * Throws `PostNotFoundError` if the post does not exist or is not owned
 * by `userId`. Uses `updateMany` with the ownership predicate so the
 * check is atomic with the write (no TOCTOU window).
 */
export async function unlinkReferenceVideo(
  postId: string,
  userId: string,
): Promise<ScheduledPost> {
  const result = await prisma.scheduledPost.updateMany({
    where: { id: postId, userId },
    data: {
      referenceVideoType: null,
      referenceVideoId: null,
      // Prisma.DbNull writes SQL NULL into the JSONB column (vs JsonNull,
      // which stores the JSON `null` literal). We want the column truly
      // cleared so `referenceVideoSnapshot IS NULL` predicates work.
      referenceVideoSnapshot: Prisma.DbNull,
    },
  });
  if (result.count === 0) throw new PostNotFoundError();

  return prisma.scheduledPost.findUniqueOrThrow({ where: { id: postId } });
}

/**
 * Cheap existence + ownership probe used only on the error-path of
 * linkReferenceVideo. Throws PostNotFoundError if the post is missing
 * or owned by someone else.
 */
async function assertPostOwned(postId: string, userId: string): Promise<void> {
  const post = await prisma.scheduledPost.findFirst({
    where: { id: postId, userId },
    select: { id: true },
  });
  if (!post) throw new PostNotFoundError();
}
