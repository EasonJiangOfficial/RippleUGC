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
  readonly platform: string | null;
  readonly createdAt: string; // ISO 8601 — when the source row was created
}

/**
 * Build the snapshot for a TrendVideo. `caption` is treated as the
 * display title (we don't have a separate title column).
 */
function snapshotFromTrendVideo(v: {
  caption: string | null;
  thumbnailUrl: string | null;
  mediaUrl: string | null;
  platform: string;
  createdAt: Date;
}): ReferenceVideoSnapshot {
  return {
    title: v.caption,
    thumbnailUrl: v.thumbnailUrl,
    videoUrl: v.mediaUrl,
    platform: v.platform,
    createdAt: v.createdAt.toISOString(),
  };
}

/**
 * Build the snapshot for a PublicCreatorVideo. The platform comes from
 * the parent PublicCreator row — callers must include it.
 */
function snapshotFromPublicCreatorVideo(v: {
  caption: string | null;
  thumbnailUrl: string | null;
  mediaUrl: string | null;
  platform: string;
  createdAt: Date;
}): ReferenceVideoSnapshot {
  return {
    title: v.caption,
    thumbnailUrl: v.thumbnailUrl,
    videoUrl: v.mediaUrl,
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
 * Returns the updated post (raw Prisma row).
 */
export async function linkReferenceVideo(
  postId: string,
  type: ReferenceVideoType,
  refId: string,
  userId: string,
): Promise<ScheduledPost> {
  // Ownership check first — never trust the caller's claim about the post.
  const post = await prisma.scheduledPost.findFirst({
    where: { id: postId, userId },
    select: { id: true },
  });
  if (!post) throw new PostNotFoundError();

  // Look up the reference row and build a snapshot. Both source models
  // are Pro-gated inspiration content — the route layer enforces that
  // gate before calling us, so we only need to confirm the row exists.
  let snapshot: ReferenceVideoSnapshot;
  if (type === ReferenceVideoType.TREND_VIDEO) {
    const trend = await prisma.trendVideo.findUnique({
      where: { id: refId },
      select: {
        caption: true,
        thumbnailUrl: true,
        mediaUrl: true,
        platform: true,
        createdAt: true,
      },
    });
    if (!trend) throw new ReferenceVideoNotFoundError();
    snapshot = snapshotFromTrendVideo(trend);
  } else {
    const pcv = await prisma.publicCreatorVideo.findUnique({
      where: { id: refId },
      select: {
        caption: true,
        thumbnailUrl: true,
        mediaUrl: true,
        createdAt: true,
        creator: { select: { platform: true } },
      },
    });
    if (!pcv) throw new ReferenceVideoNotFoundError();
    snapshot = snapshotFromPublicCreatorVideo({
      caption: pcv.caption,
      thumbnailUrl: pcv.thumbnailUrl,
      mediaUrl: pcv.mediaUrl,
      platform: pcv.creator.platform,
      createdAt: pcv.createdAt,
    });
  }

  return prisma.scheduledPost.update({
    where: { id: postId },
    data: {
      referenceVideoType: type,
      referenceVideoId: refId,
      // Cast through `unknown` because Prisma's JsonValue type is broad —
      // our snapshot interface is a strict subset and is safe to store.
      referenceVideoSnapshot: snapshot as unknown as Prisma.InputJsonValue,
    },
  });
}

/**
 * Remove the reference-video link from a scheduled post. Idempotent —
 * unlinking an already-unlinked post is a no-op success.
 *
 * Throws `PostNotFoundError` if the post does not exist or is not owned
 * by `userId`.
 */
export async function unlinkReferenceVideo(
  postId: string,
  userId: string,
): Promise<ScheduledPost> {
  const post = await prisma.scheduledPost.findFirst({
    where: { id: postId, userId },
    select: { id: true },
  });
  if (!post) throw new PostNotFoundError();

  return prisma.scheduledPost.update({
    where: { id: postId },
    data: {
      referenceVideoType: null,
      referenceVideoId: null,
      referenceVideoSnapshot: Prisma.JsonNull,
    },
  });
}
