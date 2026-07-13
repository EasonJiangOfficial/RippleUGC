/**
 * Enrich-error classifier (codex finding #9).
 *
 * The enrich worker pipeline can throw for two very different reasons:
 *
 *   - TRANSIENT: a 5xx upstream, a network timeout, a rate-limit refusal,
 *     a transient DB hiccup. Re-running the same input in 15 min is likely
 *     to succeed → leave `unEnrichable = false` so the next tick retries.
 *
 *   - TERMINAL: the input itself is broken — content-policy refusal, an
 *     unsupported media format, a permanently 4xx provider response, a
 *     deleted post that the scraper hasn't culled yet. Retrying forever
 *     burns ASR + OpenAI budget on a hopeless row → flip
 *     `unEnrichable = true` so the worker stops re-pulling it.
 *
 * Classification first consults a TYPED-error guard (#66) — abort/timeout
 * names, network errno codes, typed 5xx statuses, and undici-wrapped causes are
 * unambiguously transient and short-circuit to RETRYABLE regardless of message
 * text — then falls back to pattern-matching the error message (the providers
 * don't expose stable typed codes for content failures through our wrapper).
 * Default verdict is TRANSIENT — being conservative keeps a healthy row
 * from being permanently dead-lettered on an ambiguous failure.
 */

export type EnrichErrorVerdict =
  | { terminal: true; reason: string }
  | { terminal: false };

/** Pattern → reason. Order matters — first hit wins. */
const TERMINAL_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  // OpenAI content-policy refusals.
  { re: /content[_ -]?policy/i, reason: "content_policy_violation" },
  { re: /moderation/i, reason: "moderation_refused" },
  // Provider 4xx clients — explicit "400/401/403/404/422" markers.
  // 401/403 indicate auth or permission problems for this specific media
  // (e.g. private/geo-blocked); we treat as terminal so we don't keep
  // re-asking.
  { re: /\b40[0134]\b.*(bad request|invalid|unauthorized|forbidden|not found)/i, reason: "provider_4xx" },
  { re: /\b422\b/i, reason: "unprocessable_entity" },
  // Unsupported media formats — ASR and OpenAI providers both surface these.
  { re: /unsupported (media |file )?format/i, reason: "unsupported_format" },
  { re: /(invalid|corrupt)(ed)? (media|file|video|audio)/i, reason: "corrupt_media" },
  // Deleted / private posts surfaced after a 404 on the media URL.
  { re: /(media|post|video)( not| was)? (deleted|removed|private|unavailable)/i, reason: "media_unavailable" },
  // OpenAI quota exhausted — DIFFERENT from rate-limit; it means the org
  // ran out of budget, retrying will not help today.
  { re: /quota.*(exceeded|exhausted|insufficient)/i, reason: "quota_exhausted" },
  { re: /insufficient[_ ]quota/i, reason: "quota_exhausted" },
];

const TRANSIENT_PATTERNS: RegExp[] = [
  /\b5\d{2}\b/, // any 5xx
  /(timeout|timed out)/i,
  /(rate ?limit|too many requests|429)/i,
  /ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT/,
  /(socket|network) (error|hang ?up)/i,
];

/**
 * Node/undici network errno codes that are ALWAYS transient — a connection was
 * reset, refused, timed out, or DNS failed. None of these is ever a genuine
 * terminal ("dead") signal, which is a content/4xx condition, not a transport
 * failure.
 */
const TRANSIENT_ERRNO = new Set<string>([
  "ECONNRESET",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "EPIPE",
  "ECONNABORTED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENETDOWN",
  "EPROTO",
]);

/** Error `name`s that denote an aborted/timed-out request — always transient. */
const TRANSIENT_ERROR_NAMES = new Set<string>(["AbortError", "TimeoutError"]);

/** Coerce a possibly-string HTTP status field to a number, or null. */
function numericStatus(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && /^\d{3}$/.test(v.trim())) return Number(v.trim());
  return null;
}

/**
 * TYPED-error guard (#66). Decide whether an error is transient purely from its
 * OBJECT SHAPE (name / errno code / HTTP status / wrapped cause) — never from
 * its message text. This is the anti-strand safety net: the message-pattern
 * classification below checks TERMINAL patterns first, so a transient throw
 * whose message happens to contain a terminal substring (a 500 whose body reads
 * "video unavailable", a fetch failure to a ".../moderation" endpoint, an
 * AbortError mentioning "content_policy") would otherwise be collapsed to
 * terminal and permanently strand a recoverable row.
 *
 * Recognized transient TYPES:
 *   - `name` ∈ {AbortError, TimeoutError}         (fetch abort / undici timeout)
 *   - `code` a known network errno / undici UND_ERR_* code
 *   - a numeric `status`/`statusCode` in the 5xx server-error range
 *   - any of the above carried on a wrapped `cause` (undici's
 *     `TypeError: fetch failed` nests the real errno on `.cause`)
 *
 * DELIBERATELY NOT transient here: HTTP 429. OpenAI surfaces a genuinely
 * terminal `insufficient_quota` as HTTP 429, so 429 is left to the message
 * patterns (where a bare rate-limit is transient but "quota exhausted" is
 * terminal) rather than being force-classified transient by status alone.
 * 4xx statuses are likewise left to the message patterns (403/404/422 → dead).
 */
function isTypedTransientError(err: unknown, depth = 0): boolean {
  if (depth > 5 || err === null || typeof err !== "object") return false;
  const e = err as {
    name?: unknown;
    code?: unknown;
    status?: unknown;
    statusCode?: unknown;
    cause?: unknown;
  };

  if (typeof e.name === "string" && TRANSIENT_ERROR_NAMES.has(e.name)) {
    return true;
  }
  if (
    typeof e.code === "string" &&
    (TRANSIENT_ERRNO.has(e.code) || e.code.startsWith("UND_ERR_"))
  ) {
    return true;
  }
  const status = numericStatus(e.status) ?? numericStatus(e.statusCode);
  if (status !== null && status >= 500 && status <= 599) return true;

  // undici wraps the real transport error on `.cause`; recurse (bounded, and
  // never onto itself) so `TypeError: fetch failed` → `.cause = { code: ... }`
  // is still recognized.
  if (e.cause !== undefined && e.cause !== err) {
    return isTypedTransientError(e.cause, depth + 1);
  }
  return false;
}

/**
 * Inspect an error and decide whether to mark the source row as terminal
 * (`unEnrichable = true`) or leave it for the next retry tick.
 */
export function classifyEnrichError(err: unknown): EnrichErrorVerdict {
  // TYPED-error guard first (#66): a recognized transient error TYPE — abort /
  // timeout / network errno / typed 5xx / wrapped-cause — is RETRYABLE no matter
  // what its message says. Runs BEFORE the message patterns so a positive
  // transient TYPE signal wins over an incidental terminal-looking substring and
  // can never strand a row. Genuine terminals (content-policy, quota, 4xx,
  // unsupported media) carry no such type marker and fall through unchanged.
  if (isTypedTransientError(err)) return { terminal: false };

  const msg = err instanceof Error ? err.message : String(err);

  // Check terminal patterns first — these are the more specific signals.
  for (const { re, reason } of TERMINAL_PATTERNS) {
    if (re.test(msg)) return { terminal: true, reason };
  }

  // Explicit transient pattern → not terminal.
  for (const re of TRANSIENT_PATTERNS) {
    if (re.test(msg)) return { terminal: false };
  }

  // Default: TRANSIENT. Better to retry a healthy row than to
  // permanently dead-letter on an ambiguous error.
  return { terminal: false };
}
