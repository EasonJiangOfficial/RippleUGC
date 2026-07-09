/**
 * lib/va/warmup-shared.ts — constants shared across the VA warmup read paths so
 * the "a post that will never go live has no live warmup work" rule is defined in
 * exactly ONE place and the sweep + the runsheet can never drift.
 */

/**
 * ScheduledPost.status values for which the post is DEAD — it will never
 * publish. A warmup task hanging off such a post is NOT actionable:
 *   - the missed-sweep (lib/va/warmup-missed-sweep.ts) must NOT flip it MISSED
 *     (that would inject a false negative into the P0 accountability metric), and
 *   - the runsheet read (lib/va/runsheet.ts) must NOT surface it as pending work
 *     for the VA.
 * A cancel/reject/fail leaves the VaWarmupTask rows PENDING (no cascade fires on
 * a status change), so BOTH read paths filter these statuses at the query.
 */
export const NON_PUBLISHABLE_WARMUP_POST_STATUSES = [
  "CANCELLED",
  "REJECTED",
  "FAILED",
] as const;
