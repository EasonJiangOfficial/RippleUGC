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
import { diversifyByCreator, MAX_VIDEOS_PER_CREATOR } from "./diversify";
import { popularCreatorExistsSql } from "./trending-creator-filter";
// Lives in ./ask-scripts.ts, not here, so that module keeps this one's
// OpenAI/Redis transitive graph out of its own — see the note there.
import { canonicalHandleList } from "./ask-scripts";

// Re-exported from their new home (lib/inspiration/diversify.ts) so existing
// importers — and the planner picker, which must NOT pull search.ts's OpenAI /
// Redis transitive deps into its module graph — both keep working.
export { diversifyByCreator, MAX_VIDEOS_PER_CREATOR };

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
  /**
   * Cosine similarity in [0, 1] — higher is more relevant.
   *
   * ⚠️ `searchTrendVideos` does NOT filter on this, by design: it is a top-K
   * nearest-neighbour query and it also backs admin/debug surfaces that want
   * whatever the corpus's nearest rows are. A RAG consumer that treats these
   * rows as facts about the question must apply its own floor — see
   * ./ask.ts#VIDEO_SEMANTIC_SIMILARITY_FLOOR, added after unfloored hits were
   * decorating unrelated Ask answers with plausible-looking citations. Do not
   * add a distance predicate to the WHERE clause here to "fix" that: the Ask
   * path deliberately KEEPS below-floor rows and labels the retrieval widened
   * rather than returning nothing.
   */
  similarity: number;
  /**
   * The ASR transcript, when the row has one — the SCRIPT of the video.
   *
   * Optional because the two fallback shapes that get converted into this type
   * (./ask.ts#fallbackToSearchResult) predate it, and because most callers
   * neither select it nor want it: it is long free text and every non-script
   * consumer renders `hook` + a 300-char caption instead. Only
   * ./ask.ts#formatVideoBlock reads it, and only for a script question.
   */
  transcript?: string | null;
}

export interface SearchFilters {
  nicheId?: string;
  /**
   * Multi-niche scope — `nicheId IN (...)`. Ignored when the single `nicheId`
   * is set (an explicitly chosen niche always wins).
   *
   * Added for the Ask fallback ladder (./ask-fallback.ts): a UGC deal has no
   * niche column of its own, so its niche scope is the DISTINCT set of niches
   * its attached creators sit in (./ask.ts#deriveCampaignNicheScope), which is
   * routinely more than one. Collapsing that set to its first element would
   * pick a niche arbitrarily and call it the deal's.
   */
  nicheIds?: readonly string[];
  /**
   * Niches to EXCLUDE — `nicheId NOT IN (...)`. The `cross-niche` rung of the
   * Ask fallback ladder, which is defined as popular videos from niches other
   * than the creator's: without the exclusion that rung would re-return the
   * niche rung's own rows and the "adapted from a different niche" label would
   * be false.
   */
  excludeNicheIds?: readonly string[];
  /**
   * A pre-computed query embedding, so a caller running the SAME query many
   * times pays for ONE embedding.
   *
   * The Ask fallback ladder probes up to {@link
   * import("./ask-fallback").ASK_MAX_LADDER_PROBES} scopes for one question;
   * re-embedding identical text per probe was the cost objection to having a
   * ladder at all (the `ponytail:` note on ./ask.ts#retrieveVideosWithRelaxations
   * predicted exactly this). Must be {@link EMBEDDING_DIMENSIONS} long; a
   * wrong-length array is ignored and the query is embedded normally rather
   * than silently searched against a malformed vector.
   */
  embedding?: readonly number[];
  platform?: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  /** Only videos posted within the last N days. */
  recencyDays?: number;
  /**
   * Absolute posted-at window, half-open `[postedAfter, postedBefore)` — the
   * resolved form of a time phrase in the question ("this week", "past 3
   * days"), parsed by ./ask-time.ts.
   *
   * Distinct from `recencyDays`, which is a rolling `now − N×24h` cutoff owned
   * by callers that want "fresh-ish" and nothing more. A calendar claim needs
   * BOTH edges: "last week" has an end, and expressing it as a rolling
   * duration would silently include this week too. Half-open so two adjacent
   * windows never both claim the same instant, matching the convention
   * ./ask-time.ts resolves and lib/community/weekly-goals.ts#weekStartUtc uses.
   *
   * Applied as a WHERE clause, never a post-filter — the same discipline as
   * `popularCreatorsOnly` below, and for the same reason: a video outside the
   * window must never reach a citation card or the RAG prompt. A time phrase
   * that only reached the prompt TEXT while the query stayed unfiltered IS the
   * defect this field was added to fix (owner report: "trending formats this
   * week" answered with a two-month-old format).
   */
  postedAfter?: Date;
  /** Exclusive upper bound of the posted-at window. See `postedAfter`. */
  postedBefore?: Date;
  /**
   * Require a non-blank `transcript`. Set for a SCRIPT question
   * (./ask-intent.ts#isScriptAsk) — a "give me the scripts" answer built from
   * rows that have no script is the hook-instead-of-script defect.
   *
   * Tested non-null AND non-blank: a row whose ASR produced only whitespace
   * has no script, and a null check alone cannot see that.
   *
   * Measured coverage 2026-08-22 against production: 59.7% of TrendVideo rows
   * all-time carry a transcript, 69.2% of the last 30 days, 75.8% of the last
   * 7. So this filter really can empty a scoped corpus — every caller must
   * handle that by widening and LABELLING, never by assuming it holds.
   */
  requireTranscript?: boolean;
  limit?: number;
  /**
   * Restrict results to videos whose `creatorHandle` resolves to a CURRENTLY
   * popular creator (owner ruling 2026-07-29 — the Ask agent was citing
   * @arrockba and @dailymochibreakdown, hashtag-discovered `TrendVideo` rows
   * belonging to nobody in the popular corpus, as "inspiration" for a Phrasly
   * question).
   *
   * This is a WHERE clause, not a post-filter, precisely so the excluded rows
   * are never returned, never rendered as a citation, and never enter the RAG
   * prompt — the model must not be handed an off-corpus row in the first
   * place. It reuses the exact predicate the Trending Now feed uses
   * (./trending-creator-filter.ts#popularCreatorExistsSql) rather than a
   * second copy that could drift.
   *
   * Off by default: `searchTrendVideos` also backs admin/debug surfaces that
   * legitimately search the whole corpus.
   */
  popularCreatorsOnly?: boolean;
  /**
   * Additionally require the matching popular creator to be attached to one of
   * these campaigns (`PublicCreator.popularCampaignId`). Only meaningful
   * together with `popularCreatorsOnly` — ignored without it, since the
   * campaign link lives on the creator row the popularity predicate joins to.
   * A SET rather than one id: see
   * ./ask-intent.ts#AskCampaignScope for why the attachment sits on the master
   * campaign and not the replica the asking creator owns.
   */
  popularCampaignIds?: readonly string[];
  /**
   * Rank by raw view count instead of cosine similarity. For a "what are the
   * most popular videos" ask, semantic closeness to the QUESTION TEXT is the
   * wrong ordering — our own `viewCount` column is the answer, and ordering by
   * it is what stops the agent from claiming popularity data "isn't readily
   * accessible" (owner report 2026-07-29). Retrieval still requires an
   * embedding so the corpus stays the enriched one.
   */
  orderBy?: "similarity" | "viewCount";
  /**
   * Restrict to videos by these EXACT creator handles — "get me @x's top 10".
   *
   * Exact, not fuzzy, on purpose. The only handle predicate this codebase had
   * before was `creator.username contains <token>` inside
   * ./ask.ts#popularCreatorVideoSearch, which is a keyword-recall heuristic:
   * it matches @x, @x_official and @notx alike, so a request scoped to ONE
   * creator could not be expressed at all.
   *
   * Handles are canonicalised on the way in (./creator-identity.ts —
   * `@LJ_Tradez` → `lj_tradez`) and compared against `LOWER("creatorHandle")`.
   * `TrendVideo.creatorHandle` carries no canonical-form guarantee — unlike
   * `PublicCreator.username`, whose schema comment pins it to
   * `lower(btrim(strip-@(raw)))` — so the fold has to happen in the query.
   *
   * An EMPTY array is ignored rather than matching nothing: "no handles asked
   * for" and "handles asked for, none valid" both mean the caller did not
   * narrow by creator, and a silent empty result set is the failure mode this
   * module's other filters are documented to avoid.
   */
  creatorHandles?: readonly string[];
  /**
   * Only rows that carry a non-empty ASR transcript.
   *
   * A corpus filter, not a projection: `TrendVideoSearchResult` deliberately
   * does NOT gain a transcript field, because it feeds `formatVideoBlock` and
   * every existing Ask citation path. Script TEXT has one door —
   * ./ask-scripts.ts. Roughly 59% of `TrendVideo` rows have a transcript
   * (measured 2026-08-16), so this is a real narrowing, not a no-op.
   */
  hasTranscript?: boolean;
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

  // A caller-supplied vector of the right length is used as-is; anything else
  // (absent, or the wrong length) falls through to a real embed call.
  const reused =
    filters.embedding && filters.embedding.length === EMBEDDING_DIMENSIONS
      ? [...filters.embedding]
      : null;
  const embedding = reused ?? (await embedText(trimmed));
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
  } else if (filters.nicheIds && filters.nicheIds.length > 0) {
    conditions.push(
      Prisma.sql`"nicheId" IN (${Prisma.join([...filters.nicheIds])})`,
    );
  }
  // The cross-niche rung — see SearchFilters#excludeNicheIds. `TrendVideo.nicheId`
  // is NOT NULL, so a plain NOT IN is safe here (no three-valued-logic hole).
  if (filters.excludeNicheIds && filters.excludeNicheIds.length > 0) {
    conditions.push(
      Prisma.sql`"nicheId" NOT IN (${Prisma.join([...filters.excludeNicheIds])})`,
    );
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
  // Absolute window — see SearchFilters#postedAfter. Half-open: `>=` start,
  // `<` end, so "this week" and "last week" can never both claim one row.
  if (filters.postedAfter) {
    conditions.push(Prisma.sql`"postedAt" >= ${filters.postedAfter}`);
  }
  if (filters.postedBefore) {
    conditions.push(Prisma.sql`"postedAt" < ${filters.postedBefore}`);
  }
  // Non-blank, not merely non-null — see SearchFilters#requireTranscript.
  if (filters.requireTranscript) {
    conditions.push(Prisma.sql`btrim("transcript") <> ''`);
  }
  // Popular-creator gate — see SearchFilters#popularCreatorsOnly. Must be a
  // WHERE condition (not a post-filter) so an off-corpus row never reaches the
  // caller, and therefore never reaches the RAG prompt.
  if (filters.popularCreatorsOnly) {
    conditions.push(
      popularCreatorExistsSql(`"TrendVideo"`, {
        campaignIds: filters.popularCampaignIds,
      }),
    );
  }
  // Exact creator scoping — see SearchFilters#creatorHandles. Both sides are
  // folded because the stored column is not guaranteed canonical.
  const handles = canonicalHandleList(filters.creatorHandles);
  if (handles.length > 0) {
    conditions.push(
      Prisma.sql`LOWER("creatorHandle") IN (${Prisma.join(handles)})`,
    );
  }
  // See SearchFilters#hasTranscript. `btrim(...) <> ''` because the enrich
  // worker can land an empty string where ASR produced no words, and a row
  // with an empty script is not a row with a script.
  if (filters.hasTranscript) {
    conditions.push(
      Prisma.sql`"transcript" IS NOT NULL AND btrim("transcript") <> ''`,
    );
  }
  const whereSql = Prisma.join(conditions, " AND ");
  const orderSql =
    filters.orderBy === "viewCount"
      ? Prisma.sql`"viewCount" DESC, "postedAt" DESC`
      : Prisma.sql`"distance" ASC`;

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
      transcript: string | null;
      distance: number;
    }>
  >(Prisma.sql`
    SELECT
      "id", "nicheId", "platform", "creatorHandle", "caption", "hook",
      "format", "thumbnailUrl", "postUrl", "viewCount", "likeCount",
      "commentCount", "postedAt", "transcript",
      ("embedding" <=> ${vectorLiteral}::vector) AS "distance"
    FROM "TrendVideo"
    WHERE ${whereSql}
    ORDER BY ${orderSql}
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
    transcript: r.transcript,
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
