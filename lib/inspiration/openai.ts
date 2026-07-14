/**
 * OpenAI helper for the Inspiration Creators v2 pipeline — embeddings only
 * (text-embedding-3-small, 1536-dim).
 *
 * Transcription lives in `lib/inspiration/transcribe.ts` (Groq ASR); this
 * file is now purely the embedding provider for semantic search + RAG
 * retrieval.
 *
 * Implemented with plain `fetch` against the REST API rather than adding the
 * `openai` SDK — keeps the dependency surface small (the project already does
 * this for other vendors).
 *
 * Every function fails gracefully when OPENAI_API_KEY is missing: callers in
 * the enrichment worker treat a null return as "skip this step".
 */

import { meterOpenAiEmbedding } from "@/lib/capacity/instrument";

export const EMBEDDING_MODEL = "text-embedding-3-small";
export const EMBEDDING_DIMENSIONS = 1536;
const OPENAI_BASE = "https://api.openai.com/v1";

/** True when an OpenAI key is configured. */
export function hasOpenAIKey(): boolean {
  return Boolean(process.env.OPENAI_API_KEY?.trim());
}

function apiKey(): string | null {
  return process.env.OPENAI_API_KEY?.trim() || null;
}

/**
 * Embed a single text string. Returns a 1536-float vector, or `null` when
 * no API key is configured or the input is empty.
 *
 * @throws on a non-2xx API response (caller decides whether to swallow).
 */
export async function embedText(text: string): Promise<number[] | null> {
  const key = apiKey();
  if (!key) return null;

  const input = text.trim();
  if (!input) return null;

  // OpenAI caps embedding input at ~8191 tokens. Truncate generously by
  // characters (~4 chars/token) to stay well under the limit.
  const truncated = input.slice(0, 30_000);

  const res = await fetch(`${OPENAI_BASE}/embeddings`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({ model: EMBEDDING_MODEL, input: truncated }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    // Attach the real HTTP status STRUCTURALLY (not just baked into the
    // message string) so lib/inspiration/enrich-error-classifier.ts's typed
    // guard can classify transient-vs-terminal from the object shape instead
    // of message-text pattern matching (#66 anti-strand hardening).
    throw Object.assign(
      new Error(`OpenAI embeddings ${res.status}: ${detail.slice(0, 300)}`),
      { status: res.status },
    );
  }

  const json = (await res.json()) as {
    data?: Array<{ embedding?: number[] }>;
  };
  const vector = json.data?.[0]?.embedding;
  if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `OpenAI embeddings returned an unexpected vector (len=${vector?.length ?? 0})`,
    );
  }
  // Capacity metering — approx token usage from the (truncated) input length.
  // Fire-and-forget, fail-open.
  meterOpenAiEmbedding(truncated.length);
  return vector;
}
