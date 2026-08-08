/**
 * CPM (cost per mille) + cost-per-download math for the brand analytics surface.
 *
 * Pure, dependency-free, CLIENT-SAFE: no prisma, no server barrel, no Decimal —
 * every input is an already-serialized plain number. Both the brand dashboard
 * hero CPM tile and the per-creator CPM on the shared roster
 * (components/org/OrgCreatorsRoster, behind `showEarnings`) import this so the
 * two numbers are computed identically and can never drift.
 *
 * Definitions (brand-confirmed):
 *  - CPM            = paid / views × 1000  — the brand's blended cost to reach
 *                     1,000 views. `null` when there are no views (avoids
 *                     divide-by-zero; the UI renders "—").
 *  - Cost/download  = paid / downloads     — the brand's cost per app/site
 *                     download for the period being viewed. `null` when no
 *                     downloads have been entered for the period (UI → "—").
 *
 * Both helpers coalesce nullish/NaN/negative inputs to safe values and never
 * return NaN or Infinity, so a caller can render the result directly.
 */

/** Coalesce a possibly-nullish/NaN value to a finite, non-negative number. */
function safeNonNeg(n: number | null | undefined): number {
  const v = Number(n ?? 0);
  if (!Number.isFinite(v) || v < 0) return 0;
  return v;
}

/**
 * CPM = paid / views × 1000.
 *
 * Returns `null` when `views <= 0` (no reach to amortize the spend over) so the
 * caller can render a "—" placeholder rather than a meaningless 0 or a
 * divide-by-zero Infinity. A brand that spent $0 on a creator with views is a
 * real $0.00 CPM (returns 0), distinct from the no-views null case.
 */
export function cpm(
  paid: number | null | undefined,
  views: number | null | undefined,
): number | null {
  const v = safeNonNeg(views);
  if (v <= 0) return null;
  const p = safeNonNeg(paid);
  return (p / v) * 1000;
}

/**
 * Cost per download = paid / downloads.
 *
 * Returns `null` when `downloads <= 0` (none entered for the period) so the UI
 * shows "add downloads" / "—" rather than a divide-by-zero. A $0 spend over a
 * positive download count is a real $0.00 (returns 0).
 */
export function costPerDownload(
  paid: number | null | undefined,
  downloads: number | null | undefined,
): number | null {
  const d = safeNonNeg(downloads);
  if (d <= 0) return null;
  const p = safeNonNeg(paid);
  return p / d;
}

/**
 * Format a CPM / cost-per-download value as USD with cents. `null` (no
 * views / no downloads) renders as the passed `emptyLabel` (default "—"). Kept
 * here so the hero tile, the leaderboard column, and the cost-per-download tile
 * all format money the same way (two decimals — these are small per-unit costs
 * where whole-dollar rounding would erase the signal).
 */
export function fmtCpm(value: number | null, emptyLabel = "-"): string {
  if (value === null) return emptyLabel;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}
