/**
 * The MRR tile's secondary line — how much of the platform MRR headline rests
 * on the PRE-V2 LEGACY plan price rather than on per-row billed amounts.
 *
 * ⚠️ ITS OWN MODULE ON PURPOSE. AdminStatsTab.tsx is a ~1000-line,
 * recharts-heavy client component whose full mount "tests everything except the
 * lines that matter" (the repo already says so in
 * components/inspiration/__tests__/creators-hub-consolidation.test.ts, which
 * falls back to source-grepping it). This is the one piece of that tile with
 * real branching, so it lives where it can be tested as a pure function.
 *
 * WHY THE TILE NEEDS IT AT ALL: the headline used to be a bare dollar figure
 * derived from V2 list prices that ARE NOT LIVE (owner, 2026-08-08). The
 * per-user table now badges every legacy row, but an admin reading only the
 * Stats tab had no way to see that the total is carried by a cohort default.
 */

export interface MrrLegacyNoteInput {
  /** Subscribers inside `mrr` priced at the legacy plan price. */
  mrrLegacySubscribers?: number;
  /** Dollars of `mrr` those subscribers contribute. */
  mrrLegacyAmount?: number;
}

/**
 * Returns undefined — i.e. NO second line at all — when there is nothing to
 * disclose. Two distinct cases collapse to that deliberately:
 *   · no legacy subscribers (the state this whole lane is waiting for), and
 *   · an older/cached API response that predates the fields, which must render
 *     the same bare figure it always did rather than a confident "0 legacy".
 */
export function mrrLegacyNote(revenue: MrrLegacyNoteInput): string | undefined {
  const count = revenue.mrrLegacySubscribers ?? 0;
  if (!Number.isFinite(count) || count <= 0) return undefined;
  const amount = revenue.mrrLegacyAmount ?? 0;
  return `Includes ${count} legacy ${count === 1 ? "subscriber" : "subscribers"} at $${amount}`;
}
