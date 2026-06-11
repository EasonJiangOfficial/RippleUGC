/**
 * Shared zod guards for pay-schedule inputs. Used by the THREE write paths
 * that accept money rates / view-threshold tables:
 *
 *   - PUT   /api/brand/creators/[id]/payment-override
 *   - PATCH /api/brand/campaign
 *   - PATCH /api/campaigns/[id]
 *
 * Two classes of garbage these reject at the boundary (adversarial review
 * findings 4 + 5, PR #280):
 *
 *   1. DUPLICATE views thresholds in cpmTiers / viewBonuses. The pay math
 *      sorts a table by threshold and picks ONE entry per bracket, so two
 *      entries at the same threshold pay ORDER-DEPENDENTLY — e.g. the CPM
 *      table [{500k, $1.5}, {500k, $3}] pays $1,750 on 1M views but $1,375
 *      reversed. Reject instead of silently picking a winner.
 *   2. Non-finite / absurd magnitudes. z.number().min(0) admits Infinity
 *      (JSON.parse("1e999") → Infinity) and 1e300, both of which blow up the
 *      Decimal(12,4) column write with a 500. Money rates cap at $1M; view
 *      thresholds at 1e9.
 */

/** Max money rate accepted on any pay field ($/video, $/unit, bonus $). */
export const MAX_PAY_RATE = 1_000_000;

/** Max views accepted on any threshold/unit/cap field. */
export const MAX_PAY_VIEWS = 1_000_000_000;

export const DUPLICATE_VIEWS_MESSAGE =
  "Duplicate views thresholds are not allowed";

/**
 * zod .refine() guard: every entry's views threshold must be unique within
 * the table. Works for both CpmTier[] and ViewBonus[] shapes.
 */
export function hasUniqueViewThresholds(
  rows: ReadonlyArray<{ views: number }>,
): boolean {
  return new Set(rows.map((r) => r.views)).size === rows.length;
}

// ─── Bonus-type exclusivity (view bonuses XOR CPM) ───────────────────────────
//
// A pay structure may have base pay plus AT MOST ONE of {view bonuses, CPM}
// going forward. Enforced at the EDIT boundary only (every route that writes
// pay structure): legacy rows that already carry both keep computing both —
// no math change, no data migration — but the next pay-structure save must
// choose one. Shared by:
//
//   - PATCH /api/brand/campaign
//   - PATCH /api/campaigns/[id]
//   - PUT   /api/brand/creators/[id]/payment-override (effective result)

/** 400 message returned when a payload would leave BOTH bonus types active. */
export const BONUS_EXCLUSIVITY_MESSAGE =
  "Choose either view bonuses or CPM pay, not both. One bonus type per campaign for now.";

/** True when a viewBonuses table has at least one tier (the lane is active). */
export function hasActiveViewBonuses(
  viewBonuses: ReadonlyArray<unknown> | null | undefined,
): boolean {
  return Array.isArray(viewBonuses) && viewBonuses.length > 0;
}

/**
 * True when the CPM lane is active: a positive flat rate OR at least one
 * tier. Mirrors lib/pay-cpm hasCpmComponent's "any paying component" idea,
 * shape-loose so it accepts plain numbers, Decimals or zod outputs.
 */
export function hasActiveCpm(fields: {
  cpmRate: number | { toNumber(): number } | null | undefined;
  cpmTiers: ReadonlyArray<unknown> | null | undefined;
}): boolean {
  const rate =
    typeof fields.cpmRate === "object" && fields.cpmRate !== null
      ? fields.cpmRate.toNumber()
      : (fields.cpmRate ?? null);
  if (rate !== null && Number.isFinite(rate) && rate > 0) return true;
  return Array.isArray(fields.cpmTiers) && fields.cpmTiers.length > 0;
}

/**
 * The exclusivity gate: given the pay-structure fields a save would RESULT
 * in (payload merged over the current row), is it invalid (both active)?
 */
export function violatesBonusExclusivity(fields: {
  viewBonuses: ReadonlyArray<unknown> | null | undefined;
  cpmRate: number | { toNumber(): number } | null | undefined;
  cpmTiers: ReadonlyArray<unknown> | null | undefined;
}): boolean {
  return hasActiveViewBonuses(fields.viewBonuses) && hasActiveCpm(fields);
}
