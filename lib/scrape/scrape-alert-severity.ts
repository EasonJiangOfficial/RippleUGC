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
export function classifyScrapeError(
  err: unknown,
): { code?: AlertCode; severity?: AlertSeverity } | undefined {
  const msg = err instanceof Error ? err.message : String(err);

  // Provider rate-limits are expected transient backpressure, not a bug.
  // (Preserves the previous inline behavior exactly — same regex, same code.)
  // Checked FIRST so a rate-limit envelope keeps the specific
  // SCRAPE_RATE_LIMITED code even if it also mentions "methods failed".
  if (/rate.?limit|429|too many requests/i.test(msg)) {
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
