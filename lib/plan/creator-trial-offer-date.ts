/** September 7, 2026 at midnight America/Los_Angeles (PDT, UTC-7). */
export const CREATOR_TRIAL_ROLLOUT_AT = new Date("2026-09-07T07:00:00.000Z");

/** New creators see Decide at rollout, or immediately if they join later.
 * Call only for a newly created User. Native trial clocks and credit grants
 * stay unchanged, and re-registration cannot reset any rollout decision.
 */
export function newCreatorTrialOfferData(now = new Date()): { creatorTrialOfferAt: Date } {
  return { creatorTrialOfferAt: new Date(Math.max(now.getTime(), CREATOR_TRIAL_ROLLOUT_AT.getTime())) };
}
