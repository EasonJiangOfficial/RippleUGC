/**
 * Ask agent — layer 5 of the LightReel-style pipeline.
 *
 * RAG over the TrendVideo corpus: embed the question, retrieve the top-K most
 * similar enriched videos, and have Claude answer grounded ONLY in those
 * videos, citing each by [n]. Citations map back to real video ids + postUrls.
 *
 * The system prompt is static and marked as a prompt-cache breakpoint, so
 * repeat questions are billed at the cheap cached rate.
 */
import { searchTrendVideos, type TrendVideoSearchResult } from "./search";
import { callClaude, type ClaudeResult } from "./anthropic";

/** Top-K videos retrieved as grounding context. */
const RETRIEVAL_K = 8;

/** Static system prompt — the cache breakpoint for prompt caching. */
const SYSTEM_PROMPT = `You are the RippleUGC Inspiration research assistant — a UGC (user-generated content) marketing analyst.

You answer questions about short-form video trends using ONLY the retrieved videos provided in the user message. Each retrieved video is numbered [1], [2], etc. with its hook, caption, format, platform, and engagement stats.

Rules:
- Ground every claim in the retrieved videos. Cite them inline like [1] or [2][3].
- If the retrieved videos do not contain enough information to answer, say so plainly — do not invent trends, creators, or numbers.
- Be concise and practical: focus on hooks, formats, and what makes the videos work.
- Never fabricate a video, statistic, or URL. Only reference the numbered videos given.
- When asked for examples, point to specific numbered videos.`;

export interface AskCitation {
  index: number;
  trendVideoId: string;
  postUrl: string;
  platform: string;
  creatorHandle: string;
  hook: string | null;
  format: string | null;
}

export interface AskResult {
  answer: string;
  citations: AskCitation[];
  usage: ClaudeResult["usage"];
  /** True when retrieval returned nothing — the answer says so. */
  noResults: boolean;
}

/** Format one retrieved video as a numbered context block for the prompt. */
function formatVideoBlock(v: TrendVideoSearchResult, index: number): string {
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
 * Answer a research question with RAG over the TrendVideo corpus.
 *
 * @throws MissingOpenAIKeyError when embeddings are unavailable.
 * @throws Error when ANTHROPIC_API_KEY is missing or the Claude call fails.
 */
export async function askInspiration(
  question: string,
  filters: { nicheId?: string } = {},
): Promise<AskResult> {
  // 1. Retrieve grounding context via semantic search.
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

  // 2. No corpus hits — return a grounded "no data" answer without an LLM call.
  if (videos.length === 0) {
    return {
      answer:
        "I couldn't find any trending videos in the corpus that match your question yet. " +
        "The trend index may still be filling in for this niche — try again later or broaden your question.",
      citations: [],
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
      },
      noResults: true,
    };
  }

  // 3. Build the user message: retrieved context (cached) + the question.
  const contextBlock = videos
    .map((v, i) => formatVideoBlock(v, i + 1))
    .join("\n\n");

  const result = await callClaude({
    maxTokens: 1024,
    system: [
      // Static system prompt — cached across all questions.
      { type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } },
    ],
    messages: [
      {
        role: "user",
        content: [
          // Retrieved context as its own cacheable block — identical
          // retrievals (e.g. a follow-up) reuse the cache.
          {
            type: "text",
            text: `Retrieved videos:\n\n${contextBlock}`,
            cache_control: { type: "ephemeral" },
          },
          { type: "text", text: `Question: ${question}` },
        ],
      },
    ],
  });

  return {
    answer: result.text,
    citations,
    usage: result.usage,
    noResults: false,
  };
}
