/**
 * Anthropic (Claude) helper for the Inspiration Creators v2 Ask agent.
 *
 * Plain `fetch` against the Messages API — no SDK dependency. Supports prompt
 * caching via `cache_control` breakpoints so the (large, static) system prompt
 * and retrieved-corpus context are billed at the cheap cached rate on repeat
 * questions.
 *
 * Fails gracefully: `hasAnthropicKey()` lets callers return a friendly error
 * instead of crashing when ANTHROPIC_API_KEY is absent.
 */

const ANTHROPIC_BASE = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";
/** Claude model for the Ask agent — fast + cheap, ample for grounded RAG. */
export const ASK_MODEL = "claude-haiku-4-5";

export function hasAnthropicKey(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY?.trim());
}

/** A text block, optionally a prompt-cache breakpoint. */
export interface ClaudeTextBlock {
  type: "text";
  text: string;
  cache_control?: { type: "ephemeral" };
}

export interface ClaudeMessage {
  role: "user" | "assistant";
  content: string | ClaudeTextBlock[];
}

export interface ClaudeCallOptions {
  /** System prompt blocks — mark the static ones with cache_control. */
  system: ClaudeTextBlock[];
  messages: ClaudeMessage[];
  maxTokens?: number;
}

export interface ClaudeResult {
  text: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheCreationTokens: number;
  };
}

/**
 * Call the Claude Messages API. Throws on a missing key or non-2xx response —
 * the Ask route catches and converts to a 503 / 500.
 */
export async function callClaude(opts: ClaudeCallOptions): Promise<ClaudeResult> {
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  if (!key) throw new Error("ANTHROPIC_API_KEY is not configured");

  const res = await fetch(ANTHROPIC_BASE, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": key,
      "anthropic-version": ANTHROPIC_VERSION,
    },
    body: JSON.stringify({
      model: ASK_MODEL,
      max_tokens: opts.maxTokens ?? 1024,
      system: opts.system,
      messages: opts.messages,
    }),
    signal: AbortSignal.timeout(60_000),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Anthropic ${res.status}: ${detail.slice(0, 300)}`);
  }

  const json = (await res.json()) as {
    content?: Array<{ type: string; text?: string }>;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
    };
  };

  const text = (json.content ?? [])
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text as string)
    .join("")
    .trim();

  return {
    text,
    usage: {
      inputTokens: json.usage?.input_tokens ?? 0,
      outputTokens: json.usage?.output_tokens ?? 0,
      cacheReadTokens: json.usage?.cache_read_input_tokens ?? 0,
      cacheCreationTokens: json.usage?.cache_creation_input_tokens ?? 0,
    },
  };
}
