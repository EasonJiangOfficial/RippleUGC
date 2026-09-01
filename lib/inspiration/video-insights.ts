/**
 * Video insights — computed metrics for VideoInsightsPanel, the side panel
 * beside the video in VideoPreviewSlideout (Popular Creators / Trending
 * Formats) AND, as of the TREND_VIDEO branch below, AddToPlannerSlideout
 * (Trending Now / InspirationCard). Owner's explicit ask, verbatim: "where
 * are the metrics on the side I wanted you to add to the slideout?" —
 * performance numbers, why a video is trending, post details, and the
 * transcript.
 *
 * ── Three sources now, not two ───────────────────────────────────────────────
 * Originally this module covered only `"PUBLIC_CREATOR_VIDEO" |
 * "TRENDING_FORMAT_EXAMPLE"` (VideoPreviewSlideout's two sources) — TrendVideo
 * was deliberately left out because, at the time, nothing rendering a
 * TrendVideo-backed item ever reached VideoInsightsPanel. That premise turned
 * out to be the SAME bug the owner was complaining about: AddToPlannerSlideout
 * (the OTHER inspiration slide-out, opened by Trending Now / InspirationCard)
 * renders TrendVideo-backed items and had NO metrics UI at all — the owner
 * kept clicking that slide-out, not the one this module already served. See
 * AddToPlannerSlideout.tsx's module doc for the full story. `TREND_VIDEO` is
 * now a real branch below, backed by the `TrendVideo` model (see its own
 * per-field notes inline in `getTrendVideoInsights`).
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
 *     display — surfaced as `null`, never a rendered "0". TrendVideo's
 *     likeCount/commentCount are the SAME non-nullable `Int @default(0)`
 *     shape, so `presentCount` applies to it identically.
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
 *   - TrendVideo has a `creatorHandle` STRING column (no creator relation, no
 *     `PublicCreator` row behind it) — so `creatorHandle` is populated but
 *     `followerCount` is ALWAYS null for this source too (there is no
 *     follower-count column anywhere on TrendVideo or reachable from it).
 *   - Neither PublicCreatorVideo nor TrendingFormatExampleVideo has a
 *     metrics-HISTORY table (no PublicCreatorVideoMetric model exists at all;
 *     TrendingFormatExampleVideo has no metrics table either). TrendVideo DOES
 *     have one (TrendVideoMetric), but even there just 8 of 3750 rows (0.2%)
 *     have the >=2 samples a rate-of-change needs — "how fast it's
 *     accelerating" is therefore UNCOMPUTABLE for all three sources this
 *     module serves, so there is deliberately no acceleration field anywhere
 *     in this module, not a null one.
 *   - shares/saves: no PublicCreatorVideo/TrendingFormatExampleVideo/TrendVideo
 *     column stores them anywhere (`shareCount`/`savedCount` exist only on the
 *     unrelated `PlatformPost` model, a user's own connected-account posts) —
 *     there is deliberately no shares field anywhere in this module either.
 */
import { prisma } from "@/lib/prisma";
import { engagementVelocity } from "@/lib/inspiration/trends";
import { safeExternalHref } from "@/lib/planner/reference-video";

export type VideoInsightsSource =
  | "PUBLIC_CREATOR_VIDEO"
  | "TRENDING_FORMAT_EXAMPLE"
  | "TREND_VIDEO";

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
  /**
   * Link to the ORIGINAL post on Instagram/TikTok/YouTube. Owner, 2026-09-01:
   * *"on inspriatoin posts there should be a link to the actual post on the
   * social media platform"*.
   *
   * Served from here rather than threaded as a prop because all THREE backing
   * models carry a `postUrl` column and every panel that shows post details
   * already fetches this payload — one field here reaches every surface.
   *
   * The column is non-nullable in the schema, but a scraped row can still
   * hold an empty string or junk, so it is passed through `safeExternalHref`:
   * `null` here means "no usable link", and the panel renders nothing rather
   * than a dead anchor.
   */
  readonly postUrl: string | null;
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
      postUrl: true,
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
    postUrl: safeExternalHref(row.postUrl ?? null),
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
      postUrl: true,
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
    postUrl: safeExternalHref(row.postUrl ?? null),
    // No transcript/enrichment columns on this model at all.
    transcript: null,
  };
}

async function getTrendVideoInsights(
  id: string,
  now: Date,
): Promise<VideoInsights | null> {
  const row = await prisma.trendVideo.findUnique({
    where: { id },
    select: {
      viewCount: true,
      likeCount: true,
      commentCount: true,
      postedAt: true,
      caption: true,
      transcript: true,
      postUrl: true,
      creatorHandle: true,
      platform: true,
    },
  });
  if (!row) return null;

  // Rank within the same creatorHandle + platform. TrendVideo has no creator
  // RELATION (no creatorId, no PublicCreator row behind it) — only a plain
  // `creatorHandle` string column (see module doc) — so "this creator's own
  // videos" is scoped by the (creatorHandle, platform) pair rather than a
  // foreign key. A read-only production probe (2026-07-25) found 3750 total
  // TrendVideo rows across only 148 distinct (creatorHandle, platform)
  // pairs, so a fresh COUNT scoped by that pair — even without a dedicated
  // index — is cheap; this mirrors the PublicCreatorVideo rank convention
  // (a fresh count, never a stored/derived aggregate) rather than returning
  // null outright for every TrendVideo row.
  const [totalForCreator, higherViewed] = await Promise.all([
    prisma.trendVideo.count({
      where: { creatorHandle: row.creatorHandle, platform: row.platform },
    }),
    prisma.trendVideo.count({
      where: {
        creatorHandle: row.creatorHandle,
        platform: row.platform,
        viewCount: { gt: row.viewCount },
      },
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
    creatorHandle: row.creatorHandle,
    // No creator RELATION on this model at all (see module doc) — no
    // follower-count column anywhere on or reachable from TrendVideo.
    followerCount: null,
    postUrl: safeExternalHref(row.postUrl ?? null),
    transcript: row.transcript,
  };
}

/**
 * Dispatches to the right table by source. `now` is injectable (defaults to
 * the real clock) so the viewsPerHour computation is deterministically
 * testable; the API route never passes it, so production behavior is
 * unaffected.
 */
export async function getVideoInsights(
  id: string,
  source: VideoInsightsSource,
  now: Date = new Date(),
): Promise<VideoInsights | null> {
  if (source === "TRENDING_FORMAT_EXAMPLE") {
    return getTrendingFormatExampleInsights(id, now);
  }
  if (source === "TREND_VIDEO") {
    return getTrendVideoInsights(id, now);
  }
  return getPublicCreatorVideoInsights(id, now);
}
