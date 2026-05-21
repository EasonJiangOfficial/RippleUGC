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
 *   - `retrieveAskContext` — does the pgvector retrieval (runs in the API).
 *   - `buildAskSystemPrompt` / `buildAskUserPrompt` — build the RAG prompt the
 *     worker feeds to `claude -p`.
 *   - `formatVideoBlock` — renders one retrieved video as a numbered block.
 */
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

export interface AskCitation {
  index: number;
  trendVideoId: string;
  postUrl: string;
  platform: string;
  creatorHandle: string;
  hook: string | null;
  format: string | null;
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

/**
 * Retrieve the top-K most similar TrendVideos as grounding context for a
 * question. Runs in the (serverless) API route — semantic search needs only
 * the OpenAI embedding key, which is available there.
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

  const citations: AskCitation[] = videos.map((v, i) => ({
    index: i + 1,
    trendVideoId: v.id,
    postUrl: v.postUrl,
    platform: v.platform,
    creatorHandle: v.creatorHandle,
    hook: v.hook,
    format: v.format,
  }));

  const videoBlocks = videos.map((v, i) => formatVideoBlock(v, i + 1));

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
