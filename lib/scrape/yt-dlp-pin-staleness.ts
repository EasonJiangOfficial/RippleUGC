/**
 * Staleness assessment for the PINNED yt-dlp version (worker/scrape.ts).
 *
 * Context: yt-dlp is pinned to an exact release for reproducible builds
 * (owner decision 2026-07-11 — no self-update). The trade-off is that a
 * TikTok/Instagram web-API change silently kills extraction until someone
 * bumps the pin. This module is the early-warning half of that trade-off:
 * yt-dlp release tags ARE dates (`YYYY.MM.DD[.patch]`), so the pin's age is
 * computable OFFLINE — pure date math, no network call, safe for the worker
 * boot path. When the pin is older than the threshold, the worker logs a
 * WARN and files a deduped ops alert (see worker/scrape.ts) so the next
 * silent extractor break is flagged to ops instead of discovered by users.
 *
 * Pure + side-effect-free so it is unit-testable in isolation — importing
 * worker/scrape.ts would boot BullMQ workers and shell out to curl.
 */

/** Pin age (in days) after which the worker flags the pin for review. */
export const YT_DLP_PIN_STALE_AFTER_DAYS = 30;

/**
 * Parse a yt-dlp release tag (`YYYY.MM.DD`, optionally with a trailing
 * `.patch` segment like `2025.06.30.232323`) into its UTC release date.
 * Returns `null` for anything unparseable or calendar-invalid (a strict
 * round-trip check rejects e.g. `2026.13.40`).
 */
export function ytDlpPinReleaseDate(version: string): Date | null {
  const m = /^(\d{4})\.(\d{2})\.(\d{2})(?:\.\d+)?$/.exec(version.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

export interface YtDlpPinStaleness {
  /** Whole days between the pin's release date and `now` (never negative). */
  ageDays: number | null;
  /** True when the pin should be flagged (older than threshold, or unparseable). */
  stale: boolean;
}

/**
 * Assess whether the pinned yt-dlp version is stale at `now`.
 *
 * - Parseable pin: stale iff strictly older than `thresholdDays`.
 * - Unparseable pin: `{ ageDays: null, stale: true }` — a pin string that
 *   can't be dated deserves a flag, not silence (fail toward visibility,
 *   mirroring heartbeat-staleness's fail-open posture).
 */
export function assessYtDlpPinStaleness(
  version: string,
  now: Date,
  thresholdDays: number = YT_DLP_PIN_STALE_AFTER_DAYS,
): YtDlpPinStaleness {
  const released = ytDlpPinReleaseDate(version);
  if (!released) return { ageDays: null, stale: true };
  const ageMs = now.getTime() - released.getTime();
  const ageDays = Math.max(0, Math.floor(ageMs / (24 * 60 * 60 * 1000)));
  return { ageDays, stale: ageDays > thresholdDays };
}
