/**
 * READ-SIDE counterpart to the write guard in lib/metrics/metrics-update.ts.
 *
 * That module enforces the WRITE rule: `PlatformPost.viewCount` is only ever
 * written from a POSITIVE provider reading, so an absent / partial / zero
 * payload leaves the column alone. This module enforces the matching READ
 * rule: a row that never received such a reading must not be RENDERED as a
 * measured zero.
 *
 * WHY THE TWO STATES COLLAPSE. `viewCount` is `Int @default(0)` with no null
 * state, so "we have never had a reading" and "this genuinely has zero views"
 * are the same stored value. Because the write guard never writes a 0, the
 * converse holds and is the whole basis of this module:
 *
 *     viewCount === 0  =>  no provider reading has ever landed for this row.
 *
 * `viewsSyncedAt IS NULL` is the second half of the same signal and is what
 * the DB-side sweeps select on, but a display surface does not need it — the
 * stored 0 is already sufficient, so this stays a pure one-argument function
 * with nothing to plumb through.
 *
 * MEASURED, 2026-08-24, production: 2591 PlatformPost rows sit in that state
 * (Facebook 681, YouTube 748, TikTok 497, Instagram 665), and 1613 of them
 * belong to one of the 269 live campaigns that price on views. Rendering
 * those as "0 views" tells a brand a creator earned nothing on a video nobody
 * ever measured.
 *
 * SCOPE — PER-POST NUMBERS ONLY. Use this where a SINGLE post's view count is
 * shown. Do NOT use it on a sum, a leaderboard total, a chart series or any
 * other aggregate: a total across many posts is a real number even when some
 * members contributed nothing, and a dash there would hide data rather than
 * reveal its absence.
 *
 * Likes, comments, shares and saves keep their own local formatters. Their
 * write guard is the same, but a zero there is not a money input, so the
 * blank-out is deliberately not applied to them.
 */

/**
 * Rendered in place of a view count for a post that has never had a reading.
 * An em dash, the conventional "no value" glyph, chosen so it can never be
 * mistaken for the digit it replaces.
 */
export const NO_VIEW_READING = "—";

/**
 * Format ONE post's view count for display.
 *
 * Returns `NO_VIEW_READING` for anything that is not a positive count — 0, a
 * negative, NaN, or a null/undefined that slipped through a loose type. Every
 * one of those means the same thing at a display surface: no reading. Positive
 * counts format compactly ("1.2M", "9.4K", "412"), matching the local
 * formatters this replaces at the view-count call sites.
 */
export function formatViewCount(viewCount: number | null | undefined): string {
  if (typeof viewCount !== "number" || !Number.isFinite(viewCount) || viewCount <= 0) {
    return NO_VIEW_READING;
  }
  if (viewCount >= 1_000_000) return `${(viewCount / 1_000_000).toFixed(1)}M`;
  if (viewCount >= 1_000) return `${(viewCount / 1_000).toFixed(1)}K`;
  return String(viewCount);
}
