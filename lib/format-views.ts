/**
 * READ-SIDE counterpart to the metric write guards: `PlatformPost.viewCount`
 * is only ever written from a usable POSITIVE reading (see
 * `buildPfmMetricsUpdate` in lib/providers/post-for-me.ts), so a stored 0 is
 * "never measured", not "measured as zero".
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
 * Compact count formatting — "1.2M", "9.4K", "412". The plain one, with NO
 * no-reading rule: a 0 renders as "0".
 *
 * USE THIS FOR LIKES, COMMENTS, SHARES AND SAVES, where a zero is a real
 * measured value. Use `formatViewCount` for views, where a zero cannot be
 * told apart from "never measured" and must render as an em dash. The two
 * must stay distinct: routing likes through `formatViewCount` would put a
 * dash on a legitimate zero-likes post.
 *
 * Four byte-identical private copies of this used to sit in
 * InspirationCard, UnifiedVideoCard, ManualMatchPanel and the finances video
 * page. `lib/portfolio/live-examples.ts` keeps its own `formatViewsDisplay`
 * on purpose — it strips a trailing ".0" ("1M", not "1.0M"), a different
 * display contract, not a fifth copy of this one.
 *
 * SUB-1K IS SETTLED — DO NOT "UNIFY" IT. Callers wrap this with five different
 * sub-1K branches (`String(n)`, `n.toLocaleString()`,
 * `Math.round(n).toLocaleString()`, …), which reads as an inconsistency and is
 * not one: below 1,000 none of them groups digits, so for a non-negative
 * INTEGER — the only thing those surfaces render — all five are byte-identical.
 * They separate only on fractions and on negatives at or beyond 1,000, and each
 * of those reaches exactly the surfaces that document a deliberate choice about
 * it. `__tests__/sub-1k-rendering.test.ts` pins both the agreement and the
 * disagreement; read it before changing any wrapper's sub-1K branch.
 */
const COMPACT_UNITS = [
  { div: 1_000_000_000, suffix: "B" },
  { div: 1_000_000, suffix: "M" },
  { div: 1_000, suffix: "K" },
] as const;

export function formatCompactCount(n: number): string {
  for (const { div, suffix } of COMPACT_UNITS) {
    // The threshold is the ROUNDING boundary, not the raw divisor. Picking the
    // unit off `n >= div` and rounding afterwards printed "1000.0K" for
    // 999,950 — `.toFixed(1)` rounds 999.95 up to a full thousand of the unit
    // below, which belongs one unit UP. `div * 0.99995` is the smallest value
    // that rounds to 1000.0 at one decimal place, so anything at or above it
    // is formatted in this unit and comes out as "1.0", never "1000.0".
    if (n >= div * 0.99995) return `${(n / div).toFixed(1)}${suffix}`;
  }
  return String(n);
}

/**
 * Format ONE post's view count for display.
 *
 * Returns `NO_VIEW_READING` for anything that is not a positive count — 0, a
 * negative, NaN, or a null/undefined that slipped through a loose type. Every
 * one of those means the same thing at a display surface: no reading. Positive
 * counts go through `formatCompactCount`.
 */
export function formatViewCount(viewCount: number | null | undefined): string {
  if (typeof viewCount !== "number" || !Number.isFinite(viewCount) || viewCount <= 0) {
    return NO_VIEW_READING;
  }
  return formatCompactCount(viewCount);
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
