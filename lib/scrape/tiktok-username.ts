/**
 * TikTok username validity guard.
 *
 * Production has junk TikTok `PublicCreator` rows that can never be scraped:
 *   - usernames containing spaces or other punctuation TikTok never allows
 *     (e.g. "Ryan Vee", "Maria :)") — these look like display names that
 *     leaked into the `username` column from an upstream resolution bug;
 *   - `ref:tiktok:<numeric>` placeholder rows — an id-resolution fallback
 *     that was never replaced with a real handle. See
 *     `lib/inspiration/placeholder-handle.ts` for the single definition of
 *     that prefix, shared with the popular-creators pipeline's own
 *     placeholder guard.
 *
 * Both shapes burn every scrape strategy attempt (yt-dlp, tiktok-api23,
 * profile-page, web-API) for a guaranteed failure. This module is the single
 * source of truth for "is this a real, attemptable TikTok username" so both
 * the scraper (skip before spending any strategy call) and the rescrape
 * backfill selector (skip before even queueing the creator) agree.
 *
 * Real TikTok usernames are 1–24 characters of letters, numbers,
 * underscores, and periods — no spaces, no other punctuation.
 */
import { isPlaceholderHandle } from "@/lib/inspiration/placeholder-handle";

/** TikTok's documented username length ceiling. */
const TIKTOK_USERNAME_MAX_LENGTH = 24;

/** Letters, numbers, underscores, periods — nothing else. */
const TIKTOK_USERNAME_PATTERN = /^[A-Za-z0-9_.]+$/;

/** scrapeError text written when a username fails validation. */
export const INVALID_TIKTOK_USERNAME_ERROR =
  "invalid TikTok username — needs correction";

/**
 * True when `username` (with any leading "@" already stripped by the
 * caller) could plausibly be a real TikTok handle. False for empty strings,
 * strings with spaces/disallowed punctuation, over-length strings, and
 * `ref:`-prefixed placeholder rows.
 */
export function isValidTikTokUsername(username: string): boolean {
  const trimmed = username.trim();
  if (!trimmed) return false;
  if (trimmed.length > TIKTOK_USERNAME_MAX_LENGTH) return false;
  if (isPlaceholderHandle(trimmed)) return false;
  return TIKTOK_USERNAME_PATTERN.test(trimmed);
}
