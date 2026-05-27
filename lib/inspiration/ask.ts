/**
 * Ask agent — layer 5 of the LightReel-style pipeline.
 *
 * RAG over the TrendVideo corpus: embed the question, retrieve the top-K most
 * similar enriched videos, and have Claude answer grounded ONLY in those
 * videos, citing each by [n]. Citations map back to real video ids + postUrls.
 *
 * The Claude Code CLI (subscription auth) cannot run inside a Vercel
 * serverless function, so the LLM step is async — it happens in the Railway
 * worker (worker/inspiration-ask.ts). This module therefore exposes the pure,
 * serverless-safe pieces only:
 *   - `retrieveAskContext` — does the pgvector retrieval (runs in the API),
 *      with a plain-text fallback across PublicCreatorVideo +
 *      TrendingFormatExampleVideo when the corpus is empty.
 *   - `buildAskSystemPrompt` / `buildAskUserPrompt` — build the RAG prompt the
 *     worker feeds to `claude -p`.
 *   - `formatVideoBlock` — renders one retrieved video as a numbered block.
 */
import { prisma } from "@/lib/prisma";
import { searchTrendVideos, type TrendVideoSearchResult } from "./search";

/** Top-K videos retrieved as grounding context. */
export const RETRIEVAL_K = 8;

/** Static system prompt for the RAG agent. */
export const ASK_SYSTEM_PROMPT = `You are the RippleUGC Inspiration research assistant — a UGC (user-generated content) marketing analyst.

You answer questions about short-form video trends using ONLY the retrieved videos provided in the user message. Each retrieved video is numbered [1], [2], etc. with its hook, caption, format, platform, and engagement stats.

Rules:
- Ground every claim in the retrieved videos. Cite them inline like [1] or [2][3].
- If the retrieved videos do not contain enough information to answer, say so plainly — do not invent trends, creators, or numbers.
- Be concise and practical: focus on hooks, formats, and what makes the videos work.
- Never fabricate a video, statistic, or URL. Only reference the numbered videos given.
- When asked for examples, point to specific numbered videos.
- Reply with the answer text only — no preamble, no markdown headings.`;

/** Source corpus a citation came from — lets consumers tag UI accordingly. */
export type AskCitationSource =
  | "TREND_VIDEO"
  | "PUBLIC_CREATOR_VIDEO"
  | "TRENDING_FORMAT_EXAMPLE";

export interface AskCitation {
  index: number;
  /**
   * Source-specific row id (TrendVideo.id, PublicCreatorVideo.id, or
   * TrendingFormatExampleVideo.id). Kept under the original field name for
   * back-compat with the AskPanel UI that already keys off it.
   */
  trendVideoId: string;
  postUrl: string;
  platform: string;
  creatorHandle: string;
  hook: string | null;
  format: string | null;
  /**
   * Discriminator for which corpus this citation came from. Optional for
   * back-compat — older worker payloads without this field are treated as
   * TREND_VIDEO at the call sites that care.
   */
  source?: AskCitationSource;
}

/**
 * The retrieved grounding context for an Ask query — produced by the API
 * route, carried in the job payload, and consumed by the worker. Plain JSON so
 * it serialises cleanly through BullMQ.
 */
export interface AskRetrievalContext {
  /** Numbered citations — what the answer references and the UI renders. */
  citations: AskCitation[];
  /** Pre-rendered numbered video blocks for the RAG prompt. */
  videoBlocks: string[];
}

/** Format one retrieved video as a numbered context block for the prompt. */
export function formatVideoBlock(
  v: TrendVideoSearchResult,
  index: number,
): string {
  const stats = `${v.viewCount.toLocaleString()} views, ${v.likeCount.toLocaleString()} likes`;
  return [
    `[${index}] platform=${v.platform} creator=@${v.creatorHandle}`,
    `    format: ${v.format ?? "unknown"}`,
    `    hook: ${v.hook ?? "(none)"}`,
    `    caption: ${(v.caption ?? "(none)").slice(0, 300)}`,
    `    stats: ${stats}`,
  ].join("\n");
}

/** Shape returned by the fallback text-search paths. Mirrors the bits of
 * `TrendVideoSearchResult` that the prompt formatter needs. */
interface FallbackVideo {
  id: string;
  platform: string;
  creatorHandle: string;
  caption: string | null;
  hook: string | null;
  format: string | null;
  postUrl: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date;
  source: AskCitationSource;
}

/** Convert a `FallbackVideo` to the shape `formatVideoBlock` expects. */
function fallbackToSearchResult(v: FallbackVideo): TrendVideoSearchResult {
  return {
    id: v.id,
    nicheId: "",
    platform: v.platform,
    creatorHandle: v.creatorHandle,
    caption: v.caption,
    hook: v.hook,
    format: v.format,
    thumbnailUrl: null,
    postUrl: v.postUrl,
    viewCount: v.viewCount,
    likeCount: v.likeCount,
    commentCount: v.commentCount,
    postedAt: v.postedAt,
    // No similarity — fallback rows are text-ranked, not vector-ranked.
    similarity: 0,
  };
}

/**
 * Plain-text ILIKE search across `PublicCreatorVideo` (joined to popular
 * creators) and `TrendingFormatExampleVideo` (joined to published formats).
 * Used ONLY when pgvector retrieval finds nothing — gives the agent something
 * concrete to ground its answer in.
 */
/**
 * English stop-words skipped during fallback tokenization so a question
 * like "show me trending unboxing videos" matches on "unboxing" / "videos"
 * rather than every caption containing "me" or "trending".
 */
const FALLBACK_STOP_WORDS: ReadonlySet<string> = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "do", "for", "from",
  "has", "have", "how", "i", "if", "in", "is", "it", "its", "me", "my",
  "of", "on", "or", "show", "that", "the", "this", "to", "trending",
  "video", "videos", "viral", "was", "what", "where", "which", "why",
  "with", "you", "your",
]);

/** Tokenize a free-form question into keyword search terms. */
function tokenizeQuestion(question: string): string[] {
  const raw = question
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !FALLBACK_STOP_WORDS.has(t));
  // Dedupe + cap so a verbose user can't blow up the WHERE clause.
  return Array.from(new Set(raw)).slice(0, 8);
}

async function fallbackTextSearch(
  question: string,
  filters: { nicheId?: string },
  limit: number,
): Promise<FallbackVideo[]> {
  const q = question.trim();
  if (!q) return [];

  // Tokenize → OR ILIKE per token across caption / username / format name.
  // Falls back to "no keyword filter" when the question has no usable
  // tokens (e.g. "hi" or all-stop-words), so the agent still gets the
  // top trending content to reason from instead of an empty corpus.
  const tokens = tokenizeQuestion(q);
  const captionOr =
    tokens.length > 0
      ? tokens.map((t) => ({ caption: { contains: t, mode: "insensitive" as const } }))
      : [];
  const usernameOr =
    tokens.length > 0
      ? tokens.map((t) => ({
          creator: { username: { contains: t, mode: "insensitive" as const } },
        }))
      : [];
  const formatNameOr =
    tokens.length > 0
      ? tokens.map((t) => ({
          format: { name: { contains: t, mode: "insensitive" as const } },
        }))
      : [];

  const [publicVideos, exampleVideos] = await Promise.all([
    prisma.publicCreatorVideo.findMany({
      where: {
        ...(tokens.length > 0
          ? { OR: [...captionOr, ...usernameOr] }
          : {}),
        creator: {
          isPopular: true,
          ...(filters.nicheId ? { popularNicheId: filters.nicheId } : {}),
        },
      },
      include: {
        creator: { select: { platform: true, username: true } },
      },
      orderBy: [{ viewCount: "desc" }, { postedAt: "desc" }],
      take: limit,
    }),
    prisma.trendingFormatExampleVideo.findMany({
      where: {
        fetchStatus: "OK",
        ...(tokens.length > 0
          ? { OR: [...captionOr, ...formatNameOr] }
          : {}),
        format: {
          isPublished: true,
          ...(filters.nicheId
            ? { niches: { some: { nicheId: filters.nicheId } } }
            : {}),
        },
      },
      include: {
        format: { select: { name: true } },
      },
      orderBy: [{ viewCount: "desc" }, { sortOrder: "asc" }],
      take: limit,
    }),
  ]);

  const mapped: FallbackVideo[] = [
    ...publicVideos.map<FallbackVideo>((r) => ({
      id: r.id,
      platform: r.creator.platform,
      creatorHandle: r.creator.username,
      caption: r.caption,
      hook: null,
      format: null,
      postUrl: r.postUrl,
      viewCount: r.viewCount,
      likeCount: r.likeCount,
      commentCount: r.commentCount,
      postedAt: r.postedAt,
      source: "PUBLIC_CREATOR_VIDEO",
    })),
    ...exampleVideos.map<FallbackVideo>((r) => ({
      id: r.id,
      platform: r.platform,
      // Example videos are admin-curated and not tied to a creator handle.
      creatorHandle: "trending-format",
      caption: r.caption,
      hook: null,
      format: r.format.name,
      postUrl: r.postUrl,
      viewCount: r.viewCount,
      likeCount: r.likeCount,
      commentCount: r.commentCount,
      // `postedAt` is nullable on the example model — fall back to epoch so
      // missing dates sink to the bottom of the recency tiebreak.
      postedAt: r.postedAt ?? new Date(0),
      source: "TRENDING_FORMAT_EXAMPLE",
    })),
  ];

  // Rank by viewCount desc, then recency. Trim to limit.
  mapped.sort((a, b) => {
    if (b.viewCount !== a.viewCount) return b.viewCount - a.viewCount;
    return b.postedAt.getTime() - a.postedAt.getTime();
  });

  return mapped.slice(0, limit);
}

/**
 * Retrieve the top-K most similar TrendVideos as grounding context for a
 * question. Runs in the (serverless) API route — semantic search needs only
 * the OpenAI embedding key, which is available there.
 *
 * When `searchTrendVideos` returns nothing (e.g. the corpus is still empty),
 * this falls back to a plain ILIKE search across PublicCreatorVideo and
 * TrendingFormatExampleVideo. The agent then has SOMETHING concrete to ground
 * its answer in instead of `ASK_NO_RESULTS_ANSWER`.
 *
 * @throws MissingOpenAIKeyError when embeddings are unavailable.
 */
export async function retrieveAskContext(
  question: string,
  filters: { nicheId?: string } = {},
): Promise<AskRetrievalContext> {
  const videos = await searchTrendVideos(question, {
    nicheId: filters.nicheId,
    limit: RETRIEVAL_K,
  });

  if (videos.length > 0) {
    const citations: AskCitation[] = videos.map((v, i) => ({
      index: i + 1,
      trendVideoId: v.id,
      postUrl: v.postUrl,
      platform: v.platform,
      creatorHandle: v.creatorHandle,
      hook: v.hook,
      format: v.format,
      source: "TREND_VIDEO",
    }));
    const videoBlocks = videos.map((v, i) => formatVideoBlock(v, i + 1));
    return { citations, videoBlocks };
  }

  // Primary corpus empty — fall back to admin-curated rows. If both fallback
  // sources are ALSO empty, return empty context; the route handler treats
  // that as the "no data" case and serves ASK_NO_RESULTS_ANSWER.
  const fallback = await fallbackTextSearch(question, filters, RETRIEVAL_K);
  if (fallback.length === 0) return { citations: [], videoBlocks: [] };

  const citations: AskCitation[] = fallback.map((v, i) => ({
    index: i + 1,
    trendVideoId: v.id,
    postUrl: v.postUrl,
    platform: v.platform,
    creatorHandle: v.creatorHandle,
    hook: v.hook,
    format: v.format,
    source: v.source,
  }));
  const videoBlocks = fallback.map((v, i) =>
    formatVideoBlock(fallbackToSearchResult(v), i + 1),
  );
  return { citations, videoBlocks };
}

/** The static system prompt for the RAG agent. */
export function buildAskSystemPrompt(): string {
  return ASK_SYSTEM_PROMPT;
}

/**
 * Build the user prompt for the Claude CLI: the retrieved context followed by
 * the question. When there is no retrieved context, the worker should not call
 * the CLI at all — but this still produces a coherent prompt as a safeguard.
 */
export function buildAskUserPrompt(
  question: string,
  videoBlocks: string[],
): string {
  const context =
    videoBlocks.length > 0
      ? videoBlocks.join("\n\n")
      : "(no videos were retrieved for this question)";
  return `Retrieved videos:\n\n${context}\n\nQuestion: ${question}`;
}

/** The grounded "no corpus hits" answer — returned without invoking the CLI. */
export const ASK_NO_RESULTS_ANSWER =
  "I couldn't find any trending videos in the corpus that match your question yet. " +
  "The trend index may still be filling in for this niche — try again later or broaden your question.";
