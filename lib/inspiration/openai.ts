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
import { meterUsage } from "@/lib/usage/meter";
import { systemAttributionKey } from "@/lib/usage/attribution";

export const EMBEDDING_MODEL = "text-embedding-3-small";
export const EMBEDDING_DIMENSIONS = 1536;
const OPENAI_BASE = "https://api.openai.com/v1";
/**
 * Host of {@link OPENAI_BASE}, for error messages only — NEVER the key.
 *
 * A bare `OpenAI embeddings 401` reads as "the key is dead" and sends the
 * next person hunting a credential. On a machine pointed at an
 * OpenAI-compatible gateway (an AWS Bedrock Mantle proxy, say) whose model
 * list has no embedding model, the key is fine and the ENDPOINT is the
 * answer — so the message says which host refused.
 */
const OPENAI_HOST = new URL(OPENAI_BASE).host;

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

  // Captured BEFORE the provider call (cost-dashboard meter.ts contract) so a
  // request straddling a month boundary books to the month the work started.
  const occurredAt = new Date();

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
      new Error(
        `OpenAI embeddings ${res.status} at ${OPENAI_HOST}: ${detail.slice(0, 300)}`,
      ),
      { status: res.status },
    );
  }

  const json = (await res.json()) as {
    data?: Array<{ embedding?: number[] }>;
    usage?: { total_tokens?: number; prompt_tokens?: number };
  };
  const vector = json.data?.[0]?.embedding;
  if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `OpenAI embeddings returned an unexpected vector (len=${vector?.length ?? 0})`,
    );
  }
  // Capacity metering (Redis quota watcher) — approx token usage from the
  // (truncated) input length. Fire-and-forget, fail-open. Kept alongside the
  // cost-dashboard meter below — different systems, different consumers.
  meterOpenAiEmbedding(truncated.length);

  // Cost-dashboard metering — this is background enrichment (Inspiration
  // Creators corpus), not a single user's own action, so it's attributed
  // system:*, never an invented user (design doc contract). Prefer OpenAI's
  // real reported token count; fall back to the same ~4-chars/token estimate
  // used above, flagged estimatedQty so the UI never presents it as exact.
  const realTokens = json.usage?.total_tokens ?? json.usage?.prompt_tokens;
  const quantity = realTokens ?? Math.ceil(truncated.length / 4);
  await meterUsage({
    attributionKey: systemAttributionKey("inspiration-embeddings"),
    occurredAt,
    provider: "openai",
    operation: "embedding",
    model: EMBEDDING_MODEL,
    unit: "input_token",
    quantity,
    estimatedQty: realTokens === undefined,
  });

  return vector;
}
