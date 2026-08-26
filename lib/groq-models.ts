/**
 * lib/groq-models.ts — the Groq model strings this codebase depends on, plus
 * the two guards that make the NEXT retirement loud instead of silent.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * On 2026-08-20 help chat was hard-down in production and nobody knew. Groq
 * had retired `llama-3.3-70b-versatile`; every POST /api/help/chat got a
 * 404 `model_not_found` back, and the route turned that into a 502 reading
 * "Help chat is temporarily unavailable" with no alert. The failure was
 * PERMANENT (it can only be cleared by editing a model string and deploying)
 * but it was reported as transient, so it looked like a blip and stayed
 * broken.
 *
 * Two guards, both cheap:
 *
 *   1. `classifyGroqFailure` — REACTIVE. Separates a provider error that will
 *      never clear on its own (the model is gone, the key is rejected) from
 *      one that will (429, 5xx). Callers alert loudly + tell the user the
 *      truth on the first kind, and stay quiet on the second.
 *
 *   2. `findRetiredGroqModels` — PROACTIVE. Asks Groq which models this
 *      account is actually served and reports any of ours that are missing.
 *      Runs on a daily worker cron, NEVER on a request path, and FAILS OPEN:
 *      if it cannot get a trustworthy answer it returns null and the caller
 *      does nothing. A flaky list call must never manufacture an alert, and
 *      must never block anything.
 *
 * Whisper is included in the proactive check on purpose. `GROQ_WHISPER_MODEL`
 * is the same single point of failure as the chat model, and today it is only
 * covered once a real transcription has already failed.
 */
import { GROQ_WHISPER_MODEL } from "@/lib/groq-transcription";

/**
 * Chat model for the help bot (POST /api/help/chat).
 *
 * Chosen 2026-08-21 over `openai/gpt-oss-20b` and `qwen/qwen3.6-27b` after
 * running all three against the real HELP_SYSTEM_PROMPT and real support
 * questions. qwen streams its raw `<think>` reasoning into `delta.content`,
 * which this route forwards verbatim to the user, so it is disqualified.
 * 20b is ~200ms faster but wordier and less precise about page paths. 120b
 * answers in ~0.5-1.1 s end to end at max_tokens 500, streams normally, and
 * emits the trailing `include_usage` chunk the metering path needs.
 */
export const GROQ_CHAT_MODEL = "openai/gpt-oss-120b";

/** Every Groq model string a production code path depends on. */
export const REQUIRED_GROQ_MODELS: readonly string[] = [
  GROQ_CHAT_MODEL,
  GROQ_WHISPER_MODEL,
];

/** Groq's OpenAI-compatible model-list endpoint. */
export const GROQ_MODELS_URL = "https://api.groq.com/openai/v1/models";

/**
 * `permanent` — retrying, now or in an hour, produces the same failure. Only a
 * code or credential change fixes it, so it must alert and must NOT be
 * described to the user as temporary.
 * `transient` — throttling or a provider-side fault. Expected to clear.
 */
export type GroqFailureKind = "permanent" | "transient";

/**
 * Groq error `code` values that mean "this will never succeed as-is".
 * Observed live: a retired model returns 404 + `model_not_found`; a bad key
 * returns 401 + `invalid_api_key`.
 */
const PERMANENT_ERROR_CODES = new Set([
  "model_not_found",
  "model_decommissioned",
  "model_terminated",
  "invalid_api_key",
]);

/**
 * Classify a non-OK Groq HTTP response. Pure — no I/O, no throwing.
 *
 * Deliberately biased toward `transient`: an unrecognised failure is treated
 * as a blip, because crying "permanently broken" at a passing 5xx is the same
 * always-amber-channel failure in reverse. Only explicit signals promote.
 */
export function classifyGroqFailure(status: number, body: string): GroqFailureKind {
  // Throttling and provider-side faults always clear on their own.
  if (status === 429 || status >= 500) return "transient";
  // 401/403: the key is rejected. 404 on an endpoint that certainly exists:
  // the MODEL is what was not found.
  if (status === 401 || status === 403 || status === 404) return "permanent";
  let code: unknown;
  try {
    code = (JSON.parse(body) as { error?: { code?: unknown } } | null)?.error?.code;
  } catch {
    // Non-JSON body — no signal, fall through.
  }
  return typeof code === "string" && PERMANENT_ERROR_CODES.has(code)
    ? "permanent"
    : "transient";
}

/**
 * Which of `REQUIRED_GROQ_MODELS` this Groq account is no longer served.
 *
 * Returns `[]` when everything we depend on is present, and `null` when the
 * answer could not be established (no key, non-OK response, network error,
 * unrecognised payload shape). `null` means "unknown", never "all fine" and
 * never "all gone" — the caller must do nothing with it.
 */
export async function findRetiredGroqModels(): Promise<string[] | null> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) return null;
  try {
    const res = await fetch(GROQ_MODELS_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const payload = (await res.json()) as { data?: unknown };
    if (!Array.isArray(payload?.data)) return null;
    const served = new Set(
      payload.data
        .map((m) => (m as { id?: unknown })?.id)
        .filter((id): id is string => typeof id === "string"),
    );
    // An empty list is a surprise, not evidence that every model died.
    if (served.size === 0) return null;
    return REQUIRED_GROQ_MODELS.filter((m) => !served.has(m));
  } catch {
    return null;
  }
}
