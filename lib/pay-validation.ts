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

// ─── COMBINED_FLAT monotonic-rate guard ──────────────────────────────────────
//
// COMBINED_FLAT reprices EVERY view at the highest CROSSED tier's rate. If a
// higher-threshold tier carries a LOWER rate than the base rate (or a lower
// tier), crossing that threshold slashes total pay — a $1,500 cliff on a single
// extra view (base $5/1k cap 400k, tier $1/1k at 500k: 500,000 views → $2,000;
// 500,001 → $500). Marginal brackets (PER_VIDEO / COMBINED_BRACKETED) never
// invert like this, so this guard applies ONLY to COMBINED_FLAT. Enforced at
// the EDIT boundary on the RESULTING pay structure (payload merged over the
// current row), same pattern as violatesBonusExclusivity.

/** 400 message when a COMBINED_FLAT schedule has a downward rate step. */
export const FLAT_DECREASING_RATE_MESSAGE =
  "Combined — flat requires non-decreasing CPM rates: each tier's rate must be at least the base rate and every lower tier's rate. A lower rate at a higher threshold would cut total pay when a creator crosses it.";

function toRateNumber(
  rate: number | { toNumber(): number } | null | undefined,
): number {
  if (rate === null || rate === undefined) return 0;
  const n = typeof rate === "object" ? rate.toNumber() : rate;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * True when a COMBINED_FLAT schedule's rates are NOT non-decreasing by
 * threshold — i.e. the base rate, then each tier's rate in ascending-threshold
 * order, ever steps DOWN. The base rate is the floor of the whole schedule.
 * Only meaningful for COMBINED_FLAT; callers gate on the resulting mode.
 */
export function violatesFlatMonotonicRates(fields: {
  cpmRate: number | { toNumber(): number } | null | undefined;
  cpmTiers:
    | ReadonlyArray<{ views: number; ratePerUnit: number }>
    | ReadonlyArray<unknown>
    | null
    | undefined;
}): boolean {
  const tiers = Array.isArray(fields.cpmTiers)
    ? (fields.cpmTiers as ReadonlyArray<{ views: number; ratePerUnit: number }>)
    : [];
  if (tiers.length === 0) return false; // no tier to cross → no cliff

  const sorted = [...tiers].sort((a, b) => a.views - b.views);
  let prev = toRateNumber(fields.cpmRate); // base rate = floor of the schedule
  for (const tier of sorted) {
    const rate = toRateNumber(tier.ratePerUnit);
    if (rate < prev) return true; // a downward step → cliff
    prev = rate;
  }
  return false;
}
