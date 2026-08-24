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
 * are the same stored value, and no read surface can separate them:
 *
 *     viewCount === 0  =>  no reading, OR a real measured zero.
 *
 * An earlier version of this comment claimed the write guard never writes a 0,
 * so a stored 0 always meant "no reading". That is NOT true. The PFM CREATE
 * branch in lib/providers/post-for-me.ts writes `viewCount: metrics.viewCount`
 * verbatim — legitimate zeros included, as its own comment says. Rendering a
 * dash is still the safe direction, because a dash on a genuine zero costs far
 * less than "0 views" on a post nobody ever measured, but it rests on that
 * trade and not on the false converse.
 *
 * THE DB-SIDE RULE IS NARROWER THAN THE STAMP ALONE. `viewsSyncedAt IS NULL`
 * by itself is NOT "no reading ever landed". The column shipped 2026-07-11
 * (a09444ef5, PR #773) with no backfill, so every row last written before that
 * date reads NULL however good its data is, and no later sync repairs it: only
 * a fresh POSITIVE view write stamps, and the 30-day cutoff in
 * lib/scrape/incremental-sync.ts drops older known posts before the upsert.
 * Measured on production 2026-08-24, 9124 rows carry a NULL stamp and 6526 of
 * them hold a POSITIVE viewCount — the raw predicate over-counts by about 68%.
 * The correct rule is BOTH clauses together, named once as
 * `NO_VIEW_READING_WHERE` below; it returns 2598, matching the 2591 this module
 * was scoped around. Do not hand-write the stamp check at a call site.
 *
 * NOT EVERY USE OF `viewsSyncedAt` IS THIS QUESTION. "How fresh is the reading
 * we have" is a different question and must NOT be narrowed: the payments
 * roster watermark, its refresh-views response, and lib/scrape/pfm-preferred.ts
 * all ask that one and are correct as they stand.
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

/**
 * The ONE definition of "no provider view reading has ever landed for this
 * row", as a Prisma `where` fragment for DB-side selection.
 *
 * BOTH clauses are required — see the module docstring: the stamp alone
 * over-counts by ~68% because it predates its own backfill. Spread this into a
 * query rather than repeating the pair; this repo has shipped several defects
 * from the same rule written out by hand at each site.
 */
export const NO_VIEW_READING_WHERE = {
  viewsSyncedAt: null,
  viewCount: 0,
} as const;

/**
 * In-memory counterpart of `NO_VIEW_READING_WHERE`, for a row already loaded.
 * Same rule, same two clauses.
 */
export function hasNoViewReading(row: {
  viewsSyncedAt: Date | null;
  viewCount: number;
}): boolean {
  return row.viewsSyncedAt === null && row.viewCount === 0;
}
