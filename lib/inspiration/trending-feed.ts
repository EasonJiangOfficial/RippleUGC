/**
 * The Inspiration page's "Trending Now" feed — velocity-ranked TrendVideos,
 * padded with admin-curated popular-creator videos when the primary corpus
 * is thin.
 *
 * ─── Defect fixed here (2026-07-26) ─────────────────────────────────────────
 * The original implementation — still present, UNEDITED, in
 * `lib/inspiration/search.ts` (that file is owned by the concurrent
 * `fix/inspiration-picker-tabs` branch / PR #1091, so this fix could not be
 * made in place; see the bottom of this file's comment for what that means
 * for callers) — scored and diversified the PRIMARY TrendVideo rows, then
 * unconditionally APPENDED the popular-creator pad AFTER them whenever the
 * primary pool came up short of `limit`. Concatenating after ranking rather
 * than folding the pad INTO the ranking meant a 102-view TrendVideo could
 * render above a 2.2M-view popular-creator video — the pad was never scored
 * against the primary rows, only used as filler.
 *
 * PR #1091's `lib/inspiration/videos-list.ts` already fixed the equivalent
 * bug for its own "Trending" tab (the planner's reference-video picker):
 * fetch both pools, score EVERY row — TrendVideo and PublicCreatorVideo
 * alike — with the same `trendScore`, sort the UNION, THEN cap per creator.
 * This module ports that approach to the Inspiration page's feed instead of
 * duplicating a third scorer.
 *
 * `trendScore` / `engagementVelocity` / `trendDirection` are re-used
 * directly from `./trends` — that module is shared already (owned by
 * neither branch), so no duplication was needed for the scorer itself.
 * `diversifyByCreator` / `MAX_VIDEOS_PER_CREATOR` are re-used from
 * `./search` by IMPORT ONLY (search.ts is never edited here — see the
 * ownership note above). Once #1091 merges, those two move to
 * `./diversify` and `search.ts` re-exports them for compatibility, so this
 * import keeps resolving unchanged either way.
 *
 * ─── Callers ────────────────────────────────────────────────────────────────
 * `app/api/inspiration/trending/route.ts` and
 * `components/inspiration/TrendingNowSection.tsx` now use THIS module's
 * `getTrendingFeed`, not `search.ts`'s. `search.ts`'s own `getTrendingFeed`
 * / `getPopularCreatorFallback` are consequently dead code as of this
 * change — left in place only because that file is off-limits to edit here;
 * whoever integrates this branch alongside #1091 should delete them.
 */
import { prisma } from "@/lib/prisma";
import {
  trendScore,
  engagementVelocity,
  trendDirection,
  type TrendDirection,
} from "./trends";
import { diversifyByCreator, MAX_VIDEOS_PER_CREATOR } from "./search";
import { selectPopularCreatorTrendVideoIds } from "./trending-creator-filter";

/** Origin of a trending feed item — primary corpus vs. admin-curated fallback. */
export type TrendingFeedSource = "TREND_VIDEO" | "PUBLIC_CREATOR";

export interface TrendingFeedItem {
  id: string;
  nicheId: string;
  platform: string;
  creatorHandle: string;
  caption: string | null;
  hook: string | null;
  format: string | null;
  thumbnailUrl: string | null;
  postUrl: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  /**
   * When the video was actually POSTED (not when we scraped it). Both
   * TrendVideo.postedAt and PublicCreatorVideo.postedAt are NOT NULL in the
   * schema, and a read-only production probe on 2026-07-26 found 0 nulls and
   * 0 pre-2015 (garbage/epoch) values across 2,280 TrendVideo + 13,141
   * PublicCreatorVideo rows. This stays nullable anyway: `normalisePostedAt`
   * is a defensive boundary against a future nullable migration or a
   * corrupted row, not a signal that null is expected today. Consumers MUST
   * treat null as "unknown" (omit the date), never fall back to a scrape
   * timestamp or render an epoch-derived "56 years ago".
   */
  postedAt: Date | null;
  velocity: number;
  trendScore: number;
  direction: TrendDirection;
  /**
   * Which corpus this row came from. Lets the UI optionally render a "from
   * popular creators" sub-label when TrendVideo is empty.
   */
  source: TrendingFeedSource;
}

/** Candidate rows pulled per source table before scoring — plenty for a
 *  top-N feed; matches the pool size `videos-list.ts`'s trending tab uses. */
const CANDIDATE_POOL = 300;

/**
 * Coerce a raw DB value to a valid `Date`, or `null` if missing/unparsable.
 * See the `postedAt` doc comment above for why this stays defensive despite
 * the column being NOT NULL in the schema today.
 */
function normalisePostedAt(raw: Date | string | null | undefined): Date | null {
  if (!raw) return null;
  const d = raw instanceof Date ? raw : new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * A row with no reliable `postedAt` can't have a meaningful velocity or
 * recency decay — score it 0 (lowest priority) rather than crash on
 * `Invalid Date` math or let NaN/Infinity sort unpredictably.
 */
function scoreRow(
  viewCount: number,
  postedAt: Date | null,
  now: Date,
): { velocity: number; trendScore: number } {
  if (!postedAt) return { velocity: 0, trendScore: 0 };
  return {
    velocity: engagementVelocity(viewCount, postedAt, now),
    trendScore: trendScore(viewCount, postedAt, now),
  };
}

/**
 * The "Trending Now" feed — recent TrendVideos ranked by trendScore, unioned
 * with PublicCreatorVideos from admin-marked popular creators. THE FIX (2026-
 * 07-26): both pools are scored with the identical `trendScore` and sorted
 * TOGETHER before the per-creator cap is applied — a low-view primary row can
 * no longer outrank a high-view pad row just because it happened to come from
 * the primary corpus.
 *
 * ─── POPULAR CREATORS ONLY (owner ruling, 2026-07-26) ───────────────────────
 * BOTH pools are now restricted to creators who are CURRENTLY popular:
 *   - the PublicCreatorVideo pool already was, via `creator.isPopular` — a
 *     real relation filter, so it needs nothing new;
 *   - the TrendVideo pool is restricted by an id prefilter that semi-joins
 *     `TrendVideo.creatorHandle` back onto `PublicCreator` on
 *     `lower(btrim(...))`, platform-scoped. See
 *     ./trending-creator-filter.ts for why the match folds case/whitespace
 *     and why this is a live join rather than a denormalized flag.
 *
 * Nothing is deleted — a TrendVideo row from a non-popular creator stays in
 * the table (it still feeds Inspiration Ask retrieval, semantic search and
 * format discovery), it just never reaches this feed. Relaxing the rule later
 * is a one-line revert of the prefilter, with no backfill.
 *
 * MEASURED CONSEQUENCE (production, read-only probe, 2026-07-26): of 2,662
 * TrendVideo rows, 2,095 (78.7%) are from popular creators — but ALL of those
 * arrived through the admin seed-from-creators tool, and every one of the 514
 * rows that hashtag discovery actually ingested is from a NON-popular creator
 * (0 hits in each of the last-7d / 7-30d / older buckets). Inside the feed's
 * short recency windows the surviving TrendVideo contribution is therefore
 * currently ZERO (7d: 0 of 42; 14d: 0 of 54; 30d: 0 of 105) and the feed is
 * served entirely by the popular-creator pool, which is healthy in the same
 * windows (7d: 791 videos, 14d: 1,477, 30d: 3,049). The section does not go
 * empty. lib/inspiration/ingest.ts is what re-points ingestion so the primary
 * corpus stops being 100% unusable content.
 */
export async function getTrendingFeed(
  options: {
    nicheId?: string;
    recencyDays?: number;
    limit?: number;
    /**
     * UGC deal filter (owner, 2026-10-28: *"for sorting videos on the
     * inspiration page, allow it to be per UGC deal"*): only videos from
     * popular creators attached to one of these deals. The picked deal plus
     * its master, see ./deal-scope.ts. Strict: an empty set returns nothing,
     * it never widens to the whole corpus.
     */
    campaignIds?: readonly string[];
  } = {},
): Promise<TrendingFeedItem[]> {
  const campaignIds = options.campaignIds;
  if (campaignIds && campaignIds.length === 0) return [];
  const recencyDays = options.recencyDays ?? 14;
  const limit = Math.min(Math.max(options.limit ?? 24, 1), 60);
  const since = new Date(Date.now() - recencyDays * 24 * 60 * 60 * 1000);
  const now = new Date();

  // Popular-creator gate for the primary pool. Resolved to ids first because
  // the handle→creator match needs SQL (`lower(btrim(...))` on both sides,
  // platform-scoped) that Prisma's query builder cannot express, and because
  // the CANDIDATE_POOL cap must be applied AFTER the gate — capping first and
  // filtering in JS would hand back a pool made mostly of rows we then throw
  // away. The typed `findMany` below still owns every other filter.
  const popularTrendVideoIds = await selectPopularCreatorTrendVideoIds({
    since,
    nicheId: options.nicheId,
    campaignIds,
    limit: CANDIDATE_POOL,
  });

  const fetchTrendRows = () =>
    prisma.trendVideo.findMany({
      where: {
        // The popularity gate. Redundant-looking alongside the filters below
        // — the prefilter applied them too — but they are deliberately kept
        // in BOTH places: this typed `where` stays the single readable
        // statement of what the feed shows, and it keeps holding even if the
        // prefilter is ever relaxed or replaced.
        id: { in: popularTrendVideoIds },
        postedAt: { gte: since },
        ...(options.nicheId ? { nicheId: options.nicheId } : {}),
        // Exclude rows CONFIRMED permanently unrecoverable — see
        // lib/inspiration/thumbnail-dead-state.ts.
        thumbnailDeadAt: null,
      },
      // Cap the candidate pool — score in JS, then slice. 300 is plenty.
      orderBy: { postedAt: "desc" },
      take: CANDIDATE_POOL,
      include: {
        metrics: {
          orderBy: { capturedAt: "asc" },
          select: { viewCount: true, capturedAt: true },
        },
      },
    });

  // Skip the round-trip entirely when the gate admitted nothing — an
  // `id IN ()` query returns the same empty result at the cost of a query, and
  // an empty gate is the common case today (see the docstring).
  const trendRowsPromise: Promise<Awaited<ReturnType<typeof fetchTrendRows>>> =
    popularTrendVideoIds.length === 0 ? Promise.resolve([]) : fetchTrendRows();

  const [trendRows, pcvRows] = await Promise.all([
    trendRowsPromise,
    prisma.publicCreatorVideo.findMany({
      where: {
        postedAt: { gte: since },
        creator: {
          isPopular: true,
          ...(options.nicheId ? { popularNicheId: options.nicheId } : {}),
          ...(campaignIds ? { popularCampaignId: { in: [...campaignIds] } } : {}),
        },
        thumbnailDeadAt: null,
      },
      include: {
        creator: {
          select: { platform: true, username: true, popularNicheId: true },
        },
      },
      orderBy: [{ viewCount: "desc" }, { postedAt: "desc" }],
      take: CANDIDATE_POOL,
    }),
  ]);

  const primary: TrendingFeedItem[] = trendRows.map((v) => toTrendFeedItem(v, now));

  // Avoid showing the same row twice if a TrendVideo and a
  // PublicCreatorVideo happen to share a postUrl — primary wins.
  const primaryPostUrls = new Set(primary.map((p) => p.postUrl));

  const pad: TrendingFeedItem[] = pcvRows
    .filter((v) => !primaryPostUrls.has(v.postUrl))
    .map((v) => toPublicCreatorFeedItem(v, now));

  // ─── THE FIX: score-sort the UNION, not primary-then-append-pad ─────────
  const merged = [...primary, ...pad];
  merged.sort((a, b) => {
    if (b.trendScore !== a.trendScore) return b.trendScore - a.trendScore;
    // Deterministic tiebreak so ordering never depends on sort stability.
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });

  // Spread videos across creators so one prolific creator can't flood the
  // feed with a run of consecutive videos — applied to the UNION, same as
  // the primary-only cap the old code applied before ever seeing the pad.
  const diversified = diversifyByCreator(merged, MAX_VIDEOS_PER_CREATOR);

  return diversified.slice(0, limit);
}

type TrendFeedRow = {
  id: string;
  nicheId: string;
  platform: string;
  creatorHandle: string;
  caption: string | null;
  hook: string | null;
  format: string | null;
  thumbnailUrl: string | null;
  postUrl: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date;
  metrics: { viewCount: number; capturedAt: Date }[];
};

type PublicCreatorFeedRow = {
  id: string;
  caption: string | null;
  thumbnailUrl: string | null;
  postUrl: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date;
  creator: { platform: string; username: string; popularNicheId: string | null };
};

function toTrendFeedItem(v: TrendFeedRow, now: Date): TrendingFeedItem {
  const postedAt = normalisePostedAt(v.postedAt);
  const { velocity, trendScore: score } = scoreRow(v.viewCount, postedAt, now);
  return {
    id: v.id,
    nicheId: v.nicheId,
    platform: v.platform,
    creatorHandle: v.creatorHandle,
    caption: v.caption,
    hook: v.hook,
    format: v.format,
    thumbnailUrl: v.thumbnailUrl,
    postUrl: v.postUrl,
    viewCount: v.viewCount,
    likeCount: v.likeCount,
    commentCount: v.commentCount,
    postedAt,
    velocity,
    trendScore: score,
    direction: postedAt ? trendDirection(postedAt, v.metrics) : "steady",
    source: "TREND_VIDEO",
  };
}

function toPublicCreatorFeedItem(v: PublicCreatorFeedRow, now: Date): TrendingFeedItem {
  const postedAt = normalisePostedAt(v.postedAt);
  const { velocity, trendScore: score } = scoreRow(v.viewCount, postedAt, now);
  return {
    id: v.id,
    // Niche may be null for some popular creators; empty string is fine
    // for the UI, which doesn't render it directly.
    nicheId: v.creator.popularNicheId ?? "",
    platform: v.creator.platform,
    creatorHandle: v.creator.username,
    caption: v.caption,
    // PublicCreatorVideo has no enriched hook/format yet.
    hook: null,
    format: null,
    thumbnailUrl: v.thumbnailUrl,
    postUrl: v.postUrl,
    viewCount: v.viewCount,
    likeCount: v.likeCount,
    commentCount: v.commentCount,
    postedAt,
    velocity,
    trendScore: score,
    // No per-row metric timeseries for PublicCreatorVideo — neutral.
    direction: "steady",
    source: "PUBLIC_CREATOR",
  };
}

/**
 * One feed item by row id, for the `/inspiration?video=<id>` deep link
 * (lib/inspiration/deep-link.ts). Tries TrendVideo, then PublicCreatorVideo —
 * the two sources the feed (and the Discord drop) draw from. No popularity or
 * recency gate: a linked post must open even after it ages out of the grid.
 * Null when the id matches neither table (removed or bogus).
 */
export async function getTrendingFeedItemById(id: string): Promise<TrendingFeedItem | null> {
  const now = new Date();
  const trend = await prisma.trendVideo.findUnique({
    where: { id },
    include: {
      metrics: {
        orderBy: { capturedAt: "asc" },
        select: { viewCount: true, capturedAt: true },
      },
    },
  });
  if (trend) return toTrendFeedItem(trend, now);
  const pcv = await prisma.publicCreatorVideo.findUnique({
    where: { id },
    include: {
      creator: { select: { platform: true, username: true, popularNicheId: true } },
    },
  });
  return pcv ? toPublicCreatorFeedItem(pcv, now) : null;
}
