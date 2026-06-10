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
 * Classification is pattern-match-based against the error message because
 * the providers don't expose stable typed error codes through our wrapper.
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
 * Inspect an error and decide whether to mark the source row as terminal
 * (`unEnrichable = true`) or leave it for the next retry tick.
 */
export function classifyEnrichError(err: unknown): EnrichErrorVerdict {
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
