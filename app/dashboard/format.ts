/**
 * Creator-dashboard stat-tile number formatter.
 *
 * Lives apart from `page.tsx` so it can be unit-tested without mounting the
 * page, and apart from `animated-number.tsx` so it carries no "use client"
 * boundary. Same reason `components/leaderboard/format.ts` exists (PR #1559).
 */
import { formatCompactCount } from "@/lib/format-views";

/**
 * Compact format for the dashboard stat strip — but ONLY above 1K.
 *
 * TWO contracts in one function, and the split matters:
 *
 *   - Below 1,000 — INCLUDING every negative — the value renders through
 *     `toLocaleString()`, comma-grouped and exact. The "Net Followers" tile
 *     is signed and goes both ways, and a lost-followers month must keep
 *     reading "-1,200", not "-1.2K". Do not "tidy" this into a delegation:
 *     that is a display change nobody asked for.
 *   - At or above 1,000 the unit ladder, the carry rule and the `B` tier all
 *     come from `formatCompactCount` (lib/format-views.ts, PR #1556).
 *
 * The private ladder this replaced picked its unit off the RAW value and
 * rounded afterwards, so 999,950 printed "1000.0K" instead of "1.0M", and
 * anything past a billion piled up as "1500.0M". Third copy of that bug to
 * be retired; see the report on this PR for the ones still outstanding.
 *
 * The cutover is unchanged for every integer input: `formatCompactCount`
 * starts its K unit at 999.95, and 1,000 is the smallest integer at or above
 * it, so no whole number moves across the boundary.
 */
export function fmtCompact(n: number): string {
  if (n < 1_000) return n.toLocaleString();
  return formatCompactCount(n);
}
