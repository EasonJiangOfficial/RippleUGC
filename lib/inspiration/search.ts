/**
 * Semantic + structured search over the TrendVideo corpus — layer 4.
 *
 * `searchTrendVideos` embeds a query and runs a pgvector cosine-distance
 * search with optional niche / platform / recency filters. `getTrendingFeed`
 * is the velocity-ranked "Trending Now" feed (no embedding required).
 *
 * The vector column is Prisma `Unsupported`, so similarity search uses
 * `$queryRaw`. The query embedding is interpolated as a sanitised numeric
 * literal cast to `::vector` — every other filter is a bound parameter.
 */
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { embedText, EMBEDDING_DIMENSIONS, hasOpenAIKey } from "./openai";
import {
  trendScore,
  engagementVelocity,
  type TrendDirection,
  trendDirection,
} from "./trends";

export interface TrendVideoSearchResult {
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
  /** Cosine similarity in [0, 1] — higher is more relevant. */
  similarity: number;
}

export interface SearchFilters {
  nicheId?: string;
  platform?: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  /** Only videos posted within the last N days. */
  recencyDays?: number;
  limit?: number;
}

export class MissingOpenAIKeyError extends Error {
  constructor() {
    super("Semantic search requires OPENAI_API_KEY to be configured.");
    this.name = "MissingOpenAIKeyError";
  }
}

/** Format a JS number array as a pgvector literal: '[0.1,0.2,...]'. */
function toVectorLiteral(vec: number[]): string {
  return `[${vec.map((n) => Number(n)).join(",")}]`;
}

/**
 * Semantic search over enriched TrendVideos. Returns the top-K most similar
 * videos ordered by cosine similarity.
 *
 * @throws MissingOpenAIKeyError when no OpenAI key is configured.
 */
export async function searchTrendVideos(
  query: string,
  filters: SearchFilters = {},
): Promise<TrendVideoSearchResult[]> {
  if (!hasOpenAIKey()) throw new MissingOpenAIKeyError();

  const trimmed = query.trim();
  if (!trimmed) return [];

  const embedding = await embedText(trimmed);
  if (!embedding || embedding.length !== EMBEDDING_DIMENSIONS) {
    throw new Error("Failed to embed the search query.");
  }

  const limit = Math.min(Math.max(filters.limit ?? 20, 1), 50);
  const vectorLiteral = toVectorLiteral(embedding);

  // Build WHERE conditions. `embedding IS NOT NULL` keeps un-enriched rows
  // out; `thumbnailDeadAt IS NULL` excludes rows CONFIRMED permanently
  // unrecoverable (see lib/inspiration/thumbnail-dead-state.ts).
  const conditions: Prisma.Sql[] = [
    Prisma.sql`"embedding" IS NOT NULL`,
    Prisma.sql`"thumbnailDeadAt" IS NULL`,
  ];
  if (filters.nicheId) {
    conditions.push(Prisma.sql`"nicheId" = ${filters.nicheId}`);
  }
  if (filters.platform) {
    conditions.push(
      Prisma.sql`"platform" = ${filters.platform}::"Platform"`,
    );
  }
  if (filters.recencyDays && filters.recencyDays > 0) {
    const since = new Date(
      Date.now() - filters.recencyDays * 24 * 60 * 60 * 1000,
    );
    conditions.push(Prisma.sql`"postedAt" >= ${since}`);
  }
  const whereSql = Prisma.join(conditions, " AND ");

  // Cosine distance operator `<=>`; similarity = 1 - distance.
  const rows = await prisma.$queryRaw<
    Array<{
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
      distance: number;
    }>
  >(Prisma.sql`
    SELECT
      "id", "nicheId", "platform", "creatorHandle", "caption", "hook",
      "format", "thumbnailUrl", "postUrl", "viewCount", "likeCount",
      "commentCount", "postedAt",
      ("embedding" <=> ${vectorLiteral}::vector) AS "distance"
    FROM "TrendVideo"
    WHERE ${whereSql}
    ORDER BY "distance" ASC
    LIMIT ${limit}
  `);

  return rows.map((r) => ({
    id: r.id,
    nicheId: r.nicheId,
    platform: r.platform,
    creatorHandle: r.creatorHandle,
    caption: r.caption,
    hook: r.hook,
    format: r.format,
    thumbnailUrl: r.thumbnailUrl,
    postUrl: r.postUrl,
    viewCount: Number(r.viewCount),
    likeCount: Number(r.likeCount),
    commentCount: Number(r.commentCount),
    postedAt: r.postedAt,
    // Clamp — cosine distance is [0, 2]; for normalised embeddings it's [0, 1].
    similarity: Math.max(0, Math.min(1, 1 - Number(r.distance))),
  }));
}

// ─── Trending feed (velocity-ranked, no embedding) ──────────────────────────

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
  postedAt: Date;
  velocity: number;
  trendScore: number;
  direction: TrendDirection;
  /**
   * Which corpus this row came from. Lets the UI optionally render a "from
   * popular creators" sub-label when TrendVideo is empty.
   */
  source: TrendingFeedSource;
}

/**
 * The "Trending Now" feed — recent TrendVideos ranked by trendScore. Pulls a
 * wide candidate set posted within `recencyDays`, scores each, and returns the
 * top `limit`. Each item's direction comes from its metric timeseries.
 */
export async function getTrendingFeed(
  options: { nicheId?: string; recencyDays?: number; limit?: number } = {},
): Promise<TrendingFeedItem[]> {
  const recencyDays = options.recencyDays ?? 14;
  const limit = Math.min(Math.max(options.limit ?? 24, 1), 60);
  const since = new Date(Date.now() - recencyDays * 24 * 60 * 60 * 1000);
  const now = new Date();

  const videos = await prisma.trendVideo.findMany({
    where: {
      postedAt: { gte: since },
      ...(options.nicheId ? { nicheId: options.nicheId } : {}),
      // Exclude rows CONFIRMED permanently unrecoverable — see
      // lib/inspiration/thumbnail-dead-state.ts.
      thumbnailDeadAt: null,
    },
    // Cap the candidate pool — score in JS, then slice. 300 is plenty.
    orderBy: { postedAt: "desc" },
    take: 300,
    include: {
      metrics: {
        orderBy: { capturedAt: "asc" },
        select: { viewCount: true, capturedAt: true },
      },
    },
  });

  const scored: TrendingFeedItem[] = videos.map((v) => ({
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
    postedAt: v.postedAt,
    velocity: engagementVelocity(v.viewCount, v.postedAt, now),
    trendScore: trendScore(v.viewCount, v.postedAt, now),
    direction: trendDirection(v.postedAt, v.metrics),
    source: "TREND_VIDEO" as const,
  }));

  scored.sort((a, b) => b.trendScore - a.trendScore);

  // Spread videos across creators so one prolific creator can't flood the feed
  // with a run of consecutive videos. Round-robin interleave by creator
  // (buckets ranked by their best trendScore), capped per creator.
  const diversified = diversifyByCreator(scored, MAX_VIDEOS_PER_CREATOR);

  // ─── Fallback: pad with admin-curated PublicCreatorVideos ────────────────
  // The TrendVideo corpus is populated by the niche-ingestion worker. When it
  // is empty (or thin), we fall back to videos from admin-marked popular
  // creators so the Trending Now section is never blank. PRIMARY source stays
  // unchanged — fallback only fills the gap up to `limit`.
  if (diversified.length < limit) {
    const fallback = await getPopularCreatorFallback({
      nicheId: options.nicheId,
      since,
      now,
      // Avoid showing the same row twice if a TrendVideo and a
      // PublicCreatorVideo happen to share a postUrl.
      excludePostUrls: new Set(diversified.map((s) => s.postUrl)),
      limit: limit - diversified.length,
    });
    return [
      ...diversified,
      ...diversifyByCreator(fallback, MAX_VIDEOS_PER_CREATOR),
    ].slice(0, limit);
  }

  return diversified.slice(0, limit);
}

/**
 * Max videos from a single creator in the trending feed, so one prolific
 * creator can't dominate it. Tunable.
 */
export const MAX_VIDEOS_PER_CREATOR = 4;

/**
 * Spread a score-sorted list across creators so no single creator owns a run
 * of consecutive slots ("too many videos in a row from the same creator").
 *
 * Round-robin by creator: bucket the (already score-sorted) items by creator,
 * cap each bucket at `maxPerCreator`, then emit one item per creator per round
 * in best-creator-first order. Because the input is pre-sorted, first-seen
 * creator order == descending best-trendScore order, so the strongest video
 * stays first and each creator's best surfaces before any creator's seconds.
 * Pure + exported for tests.
 */
export function diversifyByCreator<T extends { creatorHandle: string | null }>(
  items: T[],
  maxPerCreator: number,
): T[] {
  const buckets = new Map<string, T[]>();
  const order: string[] = []; // first-seen creator order = score order
  for (const item of items) {
    const key = (item.creatorHandle ?? "").toLowerCase();
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = [];
      buckets.set(key, bucket);
      order.push(key);
    }
    if (bucket.length < maxPerCreator) bucket.push(item);
  }

  const orderedBuckets = order.map((k) => buckets.get(k)!);
  const out: T[] = [];
  let round = 0;
  let added = true;
  while (added) {
    added = false;
    for (const bucket of orderedBuckets) {
      if (round < bucket.length) {
        out.push(bucket[round]);
        added = true;
      }
    }
    round += 1;
  }
  return out;
}

/**
 * Pull recent videos from `PublicCreatorVideo` joined to `PublicCreator`s
 * marked `isPopular = true`. Scoped to `nicheId` (via `popularNicheId`) when
 * provided, otherwise pulls across all popular creators. Returns items shaped
 * identically to the primary feed so the UI can render them transparently.
 *
 * Ranked by `trendScore` (velocity × recency) just like the primary path —
 * keeps the "Trending Now" framing honest.
 */
async function getPopularCreatorFallback(args: {
  nicheId?: string;
  since: Date;
  now: Date;
  excludePostUrls: Set<string>;
  limit: number;
}): Promise<TrendingFeedItem[]> {
  if (args.limit <= 0) return [];

  const rows = await prisma.publicCreatorVideo.findMany({
    where: {
      postedAt: { gte: args.since },
      creator: {
        isPopular: true,
        ...(args.nicheId ? { popularNicheId: args.nicheId } : {}),
      },
      // Exclude rows CONFIRMED permanently unrecoverable — see
      // lib/inspiration/thumbnail-dead-state.ts.
      thumbnailDeadAt: null,
    },
    include: {
      creator: {
        select: {
          platform: true,
          username: true,
          popularNicheId: true,
        },
      },
    },
    orderBy: [{ viewCount: "desc" }, { postedAt: "desc" }],
    take: Math.min(args.limit * 5, 300),
  });

  const items: TrendingFeedItem[] = [];
  for (const r of rows) {
    if (args.excludePostUrls.has(r.postUrl)) continue;
    items.push({
      id: r.id,
      // Niche may be null for some popular creators; empty string is fine for
      // the UI which doesn't render it directly.
      nicheId: r.creator.popularNicheId ?? "",
      platform: r.creator.platform,
      creatorHandle: r.creator.username,
      caption: r.caption,
      // PublicCreatorVideo has no enriched hook/format yet.
      hook: null,
      format: null,
      thumbnailUrl: r.thumbnailUrl,
      postUrl: r.postUrl,
      viewCount: r.viewCount,
      likeCount: r.likeCount,
      commentCount: r.commentCount,
      postedAt: r.postedAt,
      velocity: engagementVelocity(r.viewCount, r.postedAt, args.now),
      trendScore: trendScore(r.viewCount, r.postedAt, args.now),
      // No per-row metric timeseries for PublicCreatorVideo — neutral.
      direction: "steady",
      source: "PUBLIC_CREATOR",
    });
  }

  items.sort((a, b) => b.trendScore - a.trendScore);
  return items.slice(0, args.limit);
}
