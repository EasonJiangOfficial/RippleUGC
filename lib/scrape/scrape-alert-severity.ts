/**
 * Alert-severity classifier for `scrape-creator` job failures.
 *
 * Extracted from worker/scrape.ts so the (pure) classification logic is unit
 * testable without importing the worker module — importing that module boots
 * the yt-dlp installer + BullMQ workers as a side effect.
 *
 * Used as the `mapError` for `withWorkerAlerts` in worker/scrape.ts.
 *
 * Rationale — the scrape worker's ERROR tier was flooded by EXPECTED,
 * high-volume failure modes that are not operational bugs:
 *   - IG/TikTok provider 429s (rate-limits) — transient backpressure, retried.
 *   - Every public-scrape strategy exhausted for a handle that is private,
 *     personal, or deleted — the normal TERMINAL outcome (e.g. TikTok's
 *     "Could not scrape @dani.lifts. All strategies failed." or IG's
 *     "User @x not found or profile is private").
 * Both are downgraded to WARN so they stop flooding the ERROR tier and the
 * ERROR-only SPIKE detector. UNEXPECTED failures (a missing RAPIDAPI_KEY, a
 * provider 5xx, a transient socket error) return `undefined` so the alert
 * wrapper keeps its ERROR default — a human should still look at those.
 *
 * Permanent-vs-transient classification DELEGATES to `isPermanentScrapeError`
 * (lib/inspiration/backfill-mediaurls.ts) — the single source of truth the
 * media-url backfill already uses to decide "post-deleted-or-private". Reusing
 * it keeps the two paths in lockstep (a signature added there is honored here
 * automatically) and covers the real scrape-creator terminal messages
 * (404 / not-found / private / deleted / "All strategies failed"). The extra
 * "all strategies/methods failed" checks below are a defensive belt in case a
 * scraper wraps its terminal envelope without the "Could not scrape @" prefix
 * that `isPermanentScrapeError` keys off.
 */
import {
  ALERT_CODES,
  type AlertCode,
  type AlertSeverity,
} from "@/lib/alerts/registry";
import { isPermanentScrapeError } from "@/lib/inspiration/backfill-mediaurls";

/**
 * Classify a scrape-creator job error into an alert code + severity override.
 *
 * Returning `undefined` lets `withWorkerAlerts` fall back to its configured
 * defaults (code SCRAPE_FAILED, severity ERROR) — reserved for UNEXPECTED
 * failures that warrant a human look.
 */
/**
 * Read an HTTP status off an error STRUCTURALLY.
 *
 * `lib/scrape/looter2.ts:looter2RequestError` attaches the real
 * `axios.response.status` to the Error object, and the typed subclasses
 * (Looter2RateLimitError / Looter2PaymentRequiredError) carry `statusCode`.
 * Reading the number beats pattern-matching the message for the reason this
 * module's whole 402 bug existed: message text contains OTHER numbers.
 */
function httpStatusOf(err: unknown): number | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const e = err as { status?: unknown; statusCode?: unknown };
  for (const v of [e.statusCode, e.status]) {
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return undefined;
}

/**
 * True when the message mentions HTTP `code` as a STANDALONE token rather than
 * as digits embedded in some longer number.
 *
 * This is the fix for a real, confirmed production mis-classification: the old
 * test was a bare `/429/` substring match, and the Instagram user id in
 *
 *   "Looter2 /user-feeds failed (id=34296334179, status=402): …"
 *
 * contains "429" at offset 88 (34_"429"_6334179). Every one of those HTTP-402
 * billing failures was therefore filed as SCRAPE_RATE_LIMITED. Requiring the
 * digits not to be flanked by other digits makes `id=34296334179` a non-match
 * while `status=429`, `(429)`, `HTTP 429` and `429:` all still match.
 *
 * Exported (verifier finding, scrape-402 follow-up) so other classifiers of
 * scrape/ingest errors can reuse this ONE hardened check instead of each
 * growing their own bare `/429/`-style substring test — worker/trend-ingest.ts
 * previously carried exactly that duplicated, unguarded pattern.
 */
export function mentionsHttpCode(msg: string, code: number): boolean {
  return new RegExp(`(?<![0-9])${code}(?![0-9])`).test(msg);
}

/**
 * Stricter variant used for 402. A standalone "429" in a scrape error is
 * overwhelmingly an HTTP status; a standalone "402" is rarer and the cost of a
 * false positive is higher (it would page the owner about a billing problem
 * that isn't). So the text fallback requires the number to appear in an
 * explicit status context — `status=402`, `status code 402`, `HTTP 402`,
 * `(402)`. The structural `status === 402` check is the primary signal; this
 * only rescues errors that were re-wrapped and lost their object shape.
 */
function mentionsHttpStatusInContext(msg: string, code: number): boolean {
  return new RegExp(
    `(?:status|http|code)\\W{0,12}(?<![0-9])${code}(?![0-9])|\\((?<![0-9])${code}(?![0-9])\\)`,
    "i",
  ).test(msg);
}

export function classifyScrapeError(
  err: unknown,
): { code?: AlertCode; severity?: AlertSeverity } | undefined {
  const msg = err instanceof Error ? err.message : String(err);
  const status = httpStatusOf(err);

  // HTTP 402 Payment Required — the metered provider's plan is exhausted or
  // unpaid. Checked FIRST and kept at ERROR: this is a billing condition that
  // needs the OWNER, and it must never be softened into the WARN "routine
  // throttling" bucket the way it was before (see mentionsHttpCode).
  //
  // It is emphatically NOT a permanent CREATOR failure either — the account is
  // fine, our plan is not. Task #46's bug was exactly that conflation.
  if (status === 402 || mentionsHttpStatusInContext(msg, 402)) {
    return {
      code: ALERT_CODES.SCRAPE_PROVIDER_PAYMENT_REQUIRED,
      severity: "ERROR",
    };
  }

  // Provider rate-limits are expected transient backpressure, not a bug.
  // Structural status first, message text only as a fallback for wrapped
  // errors that lost the object shape.
  if (
    status === 429 ||
    /rate.?limit|too many requests/i.test(msg) ||
    mentionsHttpCode(msg, 429)
  ) {
    return { code: ALERT_CODES.SCRAPE_RATE_LIMITED, severity: "WARN" };
  }

  // Expected TERMINAL account failure — private / personal / deleted / 404, or
  // every scrape strategy exhausted for a gone handle. Keep the SCRAPE_FAILED
  // code (no `code` override) but downgrade the severity to WARN.
  if (
    isPermanentScrapeError(err) ||
    /all strategies failed/i.test(msg) ||
    /all (?:instagram|tiktok) methods failed/i.test(msg)
  ) {
    return { severity: "WARN" };
  }

  // Unexpected failure — let the wrapper default to ERROR SCRAPE_FAILED.
  return undefined;
}
