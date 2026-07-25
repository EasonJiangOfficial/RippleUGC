/**
 * Video insights — computed metrics for VideoInsightsPanel, the side panel
 * beside the video in VideoPreviewSlideout (Popular Creators / Trending
 * Formats). Owner's explicit ask, verbatim: "where are the metrics on the
 * side I wanted you to add to the slideout?" — performance numbers, why a
 * video is trending, post details, and the transcript.
 *
 * ── Why only two sources, not three ──────────────────────────────────────────
 * VideoPreviewItem.source is `"PUBLIC_CREATOR_VIDEO" | "TRENDING_FORMAT_EXAMPLE"`
 * (see VideoPreviewSlideout.tsx) — the only two backing models this panel is
 * ever asked to describe. TrendVideo is a THIRD, distinct inspiration model
 * that was audited too (see this PR's description for the full field-coverage
 * numbers) because the brief that produced this file named it explicitly, but
 * it never reaches THIS panel: nothing constructs a VideoPreviewItem with a
 * TREND_VIDEO source today (AddToPlannerSlideout, which DOES render
 * TrendVideo-backed videos, has its own separate transcript/metrics UI). A
 * branch here for a source no caller can ever pass would be speculative code,
 * left out on purpose.
 *
 * ── The hard rule: never invent data ─────────────────────────────────────────
 * Every field below is either (a) a column read straight off the row, (b)
 * purely computed from OTHER stored columns on the same row (or a cheap
 * aggregate over sibling rows), or (c) explicitly `null` when the underlying
 * data isn't there. Nothing here fabricates a placeholder value. In
 * particular:
 *
 *   - likeCount/commentCount are non-nullable `Int @default(0)` columns, so
 *     the DB literally cannot distinguish "never captured" from "genuinely
 *     zero". A direct, read-only production probe (2026-07-24) found the
 *     overwhelming majority of rows DO carry a real value — PublicCreatorVideo:
 *     96.6% likeCount>0 (17365/17984), 72.5% commentCount>0 (13046/17984);
 *     TrendingFormatExampleVideo: 100% likeCount>0, 97.2% commentCount>0
 *     (103/106) — so a bare `0` on either column is far more likely to mean
 *     "not captured for this one row" than "really zero". This module follows
 *     the SAME convention lib/inspiration/viral-velocity.ts already
 *     established for its engagement gate (engagementTotal > 0 = "known", 0 =
 *     "unknown, don't assert") and treats a stored `0` as "unavailable" for
 *     display — surfaced as `null`, never a rendered "0".
 *   - PublicCreator.followerCount is nullable and, per the same production
 *     probe, is NULL for every single row surfaced as a Popular Creator
 *     (0/628 PublicCreator rows overall, 0/42 of the isPopular=true subset) —
 *     no scraper populates it today. It stays in the response shape for the
 *     day it IS populated, but is `null` in every real response right now.
 *   - TrendingFormatExampleVideo carries no creator identity at all (no
 *     creatorId / handle column anywhere on the model) and no
 *     transcript/hook/format enrichment columns — creatorHandle,
 *     followerCount, and transcript are ALWAYS null for this source, not
 *     conditionally on data quality.
 *   - Neither source has a metrics-HISTORY table (no PublicCreatorVideoMetric
 *     model exists at all; TrendingFormatExampleVideo has no metrics table
 *     either). Only TrendVideo has one (TrendVideoMetric), and even there just
 *     8 of 3750 rows (0.2%) have the >=2 samples a rate-of-change needs. "How
 *     fast it's accelerating" is therefore UNCOMPUTABLE for both sources this
 *     panel actually serves — there is deliberately no acceleration field
 *     anywhere in this module, not a null one.
 *   - shares/saves: no PublicCreatorVideo/TrendingFormatExampleVideo/TrendVideo
 *     column stores them anywhere (`shareCount`/`savedCount` exist only on the
 *     unrelated `PlatformPost` model, a user's own connected-account posts) —
 *     there is deliberately no shares field anywhere in this module either.
 */
import { prisma } from "@/lib/prisma";
import { engagementVelocity } from "@/lib/inspiration/trends";

export type VideoInsightsSource =
  | "PUBLIC_CREATOR_VIDEO"
  | "TRENDING_FORMAT_EXAMPLE";

export interface VideoRank {
  /** 1-based position by view count among the creator's videos (ties broken by count order). */
  readonly position: number;
  /** Total videos by that creator this ranking is computed over. */
  readonly of: number;
}

export interface VideoInsights {
  // ─── Performance numbers ──────────────────────────────────────────────────
  readonly viewCount: number;
  readonly likeCount: number | null;
  readonly commentCount: number | null;
  /** views / hours-since-posted (lib/inspiration/trends.ts's engagementVelocity — the SAME math behind the "Trending Now" flame figure). Null when postedAt is unknown. */
  readonly viewsPerHour: number | null;
  // ─── Why it's trending ────────────────────────────────────────────────────
  /** (likes+comments)/views, in [0,1]. Null when neither count is known (see module doc). */
  readonly engagementRate: number | null;
  /** Rank by views among the creator's own videos. Null when there's no creator identity to rank against, or only one video. */
  readonly rank: VideoRank | null;
  // ─── Post details ─────────────────────────────────────────────────────────
  readonly caption: string | null;
  /** #hashtags extracted from the caption, first-seen order, deduped case-insensitively. */
  readonly hashtags: readonly string[];
  /** ISO timestamp, or null when unknown. */
  readonly postedAt: string | null;
  readonly creatorHandle: string | null;
  readonly followerCount: number | null;
  // ─── Transcript ───────────────────────────────────────────────────────────
  readonly transcript: string | null;
}

const HASHTAG_RE = /#[\p{L}\p{N}_]+/gu;

/**
 * Extract unique `#hashtags` from a caption, first-seen order, deduped
 * case-insensitively (`#FYP` and `#fyp` count as the same tag; the
 * first-seen casing is kept). Returns `[]` for a null/empty/hashtag-free
 * caption — never invents tags that aren't literally in the text.
 */
export function extractHashtags(caption: string | null | undefined): string[] {
  if (!caption) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of caption.matchAll(HASHTAG_RE)) {
    const tag = match[0];
    const key = tag.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(tag);
    }
  }
  return out;
}

/**
 * (likes+comments)/views — the SAME "unknown, don't assert" convention as
 * lib/inspiration/viral-velocity.ts's engagement gate: computed only when at
 * least one of likes/comments is a genuinely-known positive count, and only
 * when views is positive (never divides by zero).
 */
export function computeEngagementRate(
  likeCount: number,
  commentCount: number,
  viewCount: number,
): number | null {
  const likes = likeCount > 0 ? likeCount : 0;
  const comments = commentCount > 0 ? commentCount : 0;
  const total = likes + comments;
  if (total <= 0 || viewCount <= 0) return null;
  return total / viewCount;
}

/**
 * `0` on a non-nullable counter column reads as "not captured" far more often
 * than "really zero" for these two tables (see module doc's production
 * coverage numbers) — null it out so the panel omits the stat rather than
 * rendering a misleading "0".
 */
function presentCount(n: number): number | null {
  return n > 0 ? n : null;
}

async function getPublicCreatorVideoInsights(
  id: string,
  now: Date,
): Promise<VideoInsights | null> {
  const row = await prisma.publicCreatorVideo.findUnique({
    where: { id },
    select: {
      viewCount: true,
      likeCount: true,
      commentCount: true,
      postedAt: true,
      caption: true,
      transcript: true,
      creatorId: true,
      creator: { select: { username: true, followerCount: true } },
    },
  });
  if (!row) return null;

  // Rank among this creator's OWN videos by views — a fresh, cheap count
  // scoped by creatorId (indexed via @@index([creatorId, retiredAt,
  // postedAt])), never a stored/derived aggregate that could drift.
  const [totalForCreator, higherViewed] = await Promise.all([
    prisma.publicCreatorVideo.count({ where: { creatorId: row.creatorId } }),
    prisma.publicCreatorVideo.count({
      where: { creatorId: row.creatorId, viewCount: { gt: row.viewCount } },
    }),
  ]);

  return {
    viewCount: row.viewCount,
    likeCount: presentCount(row.likeCount),
    commentCount: presentCount(row.commentCount),
    viewsPerHour: row.postedAt
      ? engagementVelocity(row.viewCount, row.postedAt, now)
      : null,
    engagementRate: computeEngagementRate(
      row.likeCount,
      row.commentCount,
      row.viewCount,
    ),
    rank:
      totalForCreator > 1
        ? { position: higherViewed + 1, of: totalForCreator }
        : null,
    caption: row.caption,
    hashtags: extractHashtags(row.caption),
    postedAt: row.postedAt ? row.postedAt.toISOString() : null,
    creatorHandle: row.creator.username,
    followerCount: row.creator.followerCount,
    transcript: row.transcript,
  };
}

async function getTrendingFormatExampleInsights(
  id: string,
  now: Date,
): Promise<VideoInsights | null> {
  const row = await prisma.trendingFormatExampleVideo.findUnique({
    where: { id },
    select: {
      viewCount: true,
      likeCount: true,
      commentCount: true,
      postedAt: true,
      caption: true,
    },
  });
  if (!row) return null;

  return {
    viewCount: row.viewCount,
    likeCount: presentCount(row.likeCount),
    commentCount: presentCount(row.commentCount),
    viewsPerHour: row.postedAt
      ? engagementVelocity(row.viewCount, row.postedAt, now)
      : null,
    engagementRate: computeEngagementRate(
      row.likeCount,
      row.commentCount,
      row.viewCount,
    ),
    // No creator identity anywhere on this model — nothing to rank against.
    rank: null,
    caption: row.caption,
    hashtags: extractHashtags(row.caption),
    postedAt: row.postedAt ? row.postedAt.toISOString() : null,
    // No creator relation on this model at all.
    creatorHandle: null,
    followerCount: null,
    // No transcript/enrichment columns on this model at all.
    transcript: null,
  };
}

/**
 * Dispatches to the right table by source — see module doc for why there is
 * no TREND_VIDEO branch. `now` is injectable (defaults to the real clock) so
 * the viewsPerHour computation is deterministically testable; the API route
 * never passes it, so production behavior is unaffected.
 */
export async function getVideoInsights(
  id: string,
  source: VideoInsightsSource,
  now: Date = new Date(),
): Promise<VideoInsights | null> {
  if (source === "TRENDING_FORMAT_EXAMPLE") {
    return getTrendingFormatExampleInsights(id, now);
  }
  return getPublicCreatorVideoInsights(id, now);
}
