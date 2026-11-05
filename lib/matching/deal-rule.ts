/**
 * The ONE rule for which posts may share a UnifiedVideo, by deal.
 *
 * Two posts of one user may group unless their accounts are on two DIFFERENT
 * deals (non-null campaignIds). No deal (campaignId NULL) fits with any deal
 * and with no deal. For a whole group: the distinct non-null campaignIds of
 * all its members number at most 1.
 *
 * Why no deal is compatible with a deal:
 *   - The old concern (a liftoff YouTube video matched into a Phrasly group
 *     on a caption coincidence) is two DIFFERENT deals. Two deals in one
 *     group collapse to one video in every earnings surface, so one deal
 *     shows a video too few. That stays refused.
 *   - A no-deal copy never reaches pay: every pay engine loads only accounts
 *     that are on a deal (lib/pay-cycle-service.ts, app/api/finances,
 *     app/api/dashboard, community aggregate). Refusing it buys no money
 *     safety and splits one real video into duplicate tiles, which inflates
 *     video counts and view totals on every creator-wide surface.
 *
 * Every matcher, the merge, the mixed-deal repair and the manual group routes
 * use these helpers, so the rule cannot drift between them.
 */

/** The distinct deals (non-null campaignIds) among these accounts. */
export function dealsOf(campaignIds: Iterable<string | null>): Set<string> {
  const deals = new Set<string>();
  for (const id of campaignIds) if (id !== null) deals.add(id);
  return deals;
}

/** May these posts share one UnifiedVideo? Yes unless they span two deals. */
export function fitsOneDeal(campaignIds: Iterable<string | null>): boolean {
  return dealsOf(campaignIds).size <= 1;
}

/**
 * The deal a multi-deal set keeps: the one with the most posts; on a tie the
 * smaller campaignId. Deterministic, so every pass and every matcher agrees.
 * Returns undefined for an empty map.
 */
export function pickKeeperDeal(
  byDeal: ReadonlyMap<string, readonly unknown[]>,
): string | undefined {
  let best: string | undefined;
  let bestSize = -1;
  for (const [deal, members] of byDeal) {
    const size = members.length;
    if (size > bestSize || (size === bestSize && best !== undefined && deal < best)) {
      best = deal;
      bestSize = size;
    }
  }
  return best;
}
