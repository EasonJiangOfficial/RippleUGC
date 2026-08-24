/**
 * Shared refusals for retiring a publish-time phantom that already has a
 * native-id twin.
 *
 * The repair script (scripts/reconcile-phantom-duplicate-posts.ts) and the
 * live Post-for-Me sync both delete the phantom and move its
 * `scheduledPostTargetId` onto the twin. A phantom at 0 views with ungated
 * base pay (or a manual override) pays real money, so neither path may
 * remove it silently.
 */

/** Pay fields the money guard reads. Names match the repair-script row. */
export interface PhantomPayFields {
  /** Base-pay rate snapshotted on the phantom, in dollars. */
  stuckPayPerVideo: number | null;
  /** Minimum views the phantom's base pay is gated on. 0 = ungated. */
  stuckBasePayMinViews: number;
  stuckManualOverride: number | null;
}

export type PhantomMergeSkipReason = "twin-already-linked" | "phantom-is-paying";

/**
 * What the phantom pays TODAY, in dollars, at its stored 0 views.
 *
 * A manual override is the truth for finances when set, and otherwise base
 * pay only clears when the view gate is at or below 0 — a phantom has no
 * views, so any positive gate means it pays nothing. CPM is deliberately not
 * counted: every CPM lane multiplies by views, and 0 views is $0 whatever the
 * rate.
 */
export function phantomPayoutDollars(pair: PhantomPayFields): number {
  if (pair.stuckManualOverride !== null) return pair.stuckManualOverride;
  if (pair.stuckBasePayMinViews > 0) return 0;
  return pair.stuckPayPerVideo ?? 0;
}

/**
 * Per-pair refusals shared by the live sync merge and the repair script.
 *
 * `twin-claimed-twice` is batch-only (two phantoms nominate the same twin)
 * and stays in the script.
 */
export function phantomMergeSkipReason(
  pair: PhantomPayFields & {
    twinTargetId: string | null;
    stuckTargetId: string | null;
  },
  options: { includePaying?: boolean } = {},
): PhantomMergeSkipReason | null {
  if (pair.twinTargetId !== null && pair.twinTargetId !== pair.stuckTargetId) {
    return "twin-already-linked";
  }
  if (phantomPayoutDollars(pair) > 0 && !options.includePaying) {
    return "phantom-is-paying";
  }
  return null;
}
