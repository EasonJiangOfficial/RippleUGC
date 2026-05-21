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

  // Build WHERE conditions. `embedding IS NOT NULL` keeps un-enriched rows out.
  const conditions: Prisma.Sql[] = [Prisma.sql`"embedding" IS NOT NULL`];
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
  }));

  scored.sort((a, b) => b.trendScore - a.trendScore);
  return scored.slice(0, limit);
}
