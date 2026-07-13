/**
 * Media-fetch error detector.
 *
 * When Groq's transcription endpoint is handed a `url=` it fetches server-side,
 * an EXPIRED Instagram signed-CDN URL comes back as an HTTP error whose message
 * reads like `Transcription service error (403): … failed to retrieve media …`.
 * This is fundamentally different from a rate-limit, a quota exhaustion, a
 * transient 5xx, or a socket hang-up: only the media-fetch failure is fixable by
 * re-resolving the video's CURRENT CDN URL and retrying. The other classes must
 * NOT trigger a re-scrape — retrying the same URL later is the right move, and a
 * re-scrape would burn scrape-provider budget for nothing.
 *
 * `isMediaFetchError` is the single predicate the enrich / recovery paths use to
 * decide "was this a stale-URL failure worth a re-scrape?". It is deliberately
 * conservative: EXCLUSION signals (rate-limit / quota / timeout / 5xx / socket /
 * config) win over the media-fetch phrases, so an ambiguous message is treated
 * as NOT-a-media-fetch (→ no re-scrape, safe default).
 *
 * NOTE: the exact Groq body for an un-fetchable URL was matched against the
 * documented + observed "failed to retrieve media" / 403 shape. The canary
 * backfill run measures the real recovery rate, which is the empirical check on
 * this detector — see lib/inspiration/backfill-transcripts.ts.
 */

/**
 * Signals that mean "transient / quota / config — do NOT re-scrape". Checked
 * FIRST so they always win over the media-fetch phrases below. A 5xx from Groq
 * (or the CDN) is transient; a 429 is a rate-limit; quota is a spend cap; the
 * socket/timeout families are network blips — every one of them is retryable
 * against the SAME url on a later tick, so a re-scrape is the wrong response.
 */
const EXCLUSION_PATTERNS: RegExp[] = [
  /\b429\b/,
  /rate ?limit/i,
  /too many requests/i,
  /\bquota\b/i,
  /insufficient[_ ]?quota/i,
  /\b5\d{2}\b/, // any 5xx — transient upstream/server error
  /(timeout|timed ?out)/i,
  /ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE/,
  /socket hang ?up/i,
  /GROQ_API_KEY|not configured|missing (api )?key/i,
  // The "empty transcript" sentinel from requestGroqTranscription — the media
  // WAS fetched, there was simply no speech. Never a re-scrape trigger.
  /no transcript could be extracted/i,
];

/**
 * Phrases that positively identify a media-FETCH failure (the fetch of the
 * remote media never completed): the provider could not retrieve / fetch /
 * download / access the URL, or the URL/media itself is forbidden / unavailable.
 */
const MEDIA_FETCH_PATTERNS: RegExp[] = [
  /failed to (retrieve|fetch|download|get|access|load)\b/i,
  /could ?n'?t (be )?(retriev|fetch|download|access|reach|load)/i,
  /could not (be )?(retriev|fetch|download|access|reach|load)/i,
  /unable to (retriev|fetch|download|access|reach|load|process the url)/i,
  /url\b.{0,60}(could not|couldn'?t|can'?t|cannot|unable to) be (retriev|fetch|download|access|reach|load)/i,
  /(media|file|video|audio|url|content)\b.{0,40}(not found|unavailable|inaccessible|forbidden|expired|access denied)/i,
];

/** A 403 that is specifically about fetching the media / URL (not some other 403). */
const FORBIDDEN_FETCH_CONTEXT =
  /(forbidden|access denied|retriev|fetch|download|\bmedia\b|\burl\b|cdn|signature|expired)/i;

/**
 * True when `input` is a Groq (or CDN) error indicating the remote media URL
 * could not be fetched — i.e. a stale/expired signed URL that a re-scrape can
 * fix. False for rate-limits, quota, timeouts, 5xx, socket errors, config
 * errors, and empty-transcript (no-speech) results.
 *
 * Accepts an `Error`, a string, or any value (coerced) so callers can pass a
 * raw caught `unknown` without pre-narrowing.
 */
export function isMediaFetchError(input: unknown): boolean {
  const message =
    input instanceof Error ? input.message : typeof input === "string" ? input : String(input ?? "");
  if (!message) return false;

  // Exclusions win — a transient/quota/config signal is never a re-scrape.
  for (const re of EXCLUSION_PATTERNS) {
    if (re.test(message)) return false;
  }

  for (const re of MEDIA_FETCH_PATTERNS) {
    if (re.test(message)) return true;
  }

  // A 403 that mentions a fetch/media/url/forbidden context (the recon'd Groq
  // shape) — only reached when no exclusion fired above.
  if (/\b403\b/.test(message) && FORBIDDEN_FETCH_CONTEXT.test(message)) {
    return true;
  }

  return false;
}
