/**
 * The ONE rule for which posts may share a UnifiedVideo: EXACT buckets.
 *
 * A bucket is one deal (the account's campaignId) or no deal (NULL). Two posts
 * of one user may group only when both accounts are in the SAME bucket: the
 * same deal, or both on no deal. A deal and no deal never group; two different
 * deals never group. A group's members all share one bucket.
 *
 * Why exact (v3, 2026-11-05). v2 let a no-deal post fit any deal, and the
 * independent verification found real pay risks in it:
 *   (a) a no-deal post bridged two DIFFERENT deal-A videos into one group, so
 *       deal A paid one video instead of two;
 *   (b) a creator SELF override is written to every member of a group
 *       (app/api/finances/post-payment/route.ts); on a no-deal copy it is
 *       paid a second time once that account is bound to another deal, and
 *       the repair must skip override groups;
 *   (c) phase-3 backfill put a deal-A post and a deal-B post into one no-deal
 *       group in a single pass.
 * With exact buckets a no-deal post only ever meets no-deal posts, which no
 * pay engine reads, so none of the three can happen. No deal + no deal still
 * groups: that is what a creator on no deal needs (Meer Niazi, 2026-11-04).
 *
 * Every matcher, the merge and the manual group routes use oneBucket; the
 * multi-deal repair (split-mixed-groups.ts) uses dealsOf / pickKeeperDeal.
 */

/** A deal's campaignId, or null for "no deal". */
export type Bucket = string | null;

/** Do these accounts all sit in ONE bucket (one deal, or all no deal)? */
export function oneBucket(campaignIds: Iterable<Bucket>): boolean {
  return new Set(campaignIds).size <= 1;
}

/** The distinct deals (non-null campaignIds) among these accounts. */
export function dealsOf(campaignIds: Iterable<Bucket>): Set<string> {
  const deals = new Set<string>();
  for (const id of campaignIds) if (id !== null) deals.add(id);
  return deals;
}

/**
 * The bucket a set of same-video legs keeps: the one with the most posts. On a
 * tie a deal outranks no deal (a deal's grouping is the one pay reads), then
 * the smaller campaignId wins. Deterministic, so every pass agrees. Returns
 * undefined for an empty map.
 */
export function pickKeeperBucket(
  byBucket: ReadonlyMap<Bucket, readonly unknown[]>,
): Bucket | undefined {
  let best: Bucket | undefined;
  let bestSize = -1;
  for (const [bucket, members] of byBucket) {
    const size = members.length;
    const winsTie =
      size === bestSize &&
      bucket !== null &&
      (best === null || (best !== undefined && bucket < best));
    if (size > bestSize || winsTie) {
      best = bucket;
      bestSize = size;
    }
  }
  return best;
}

/**
 * The deal a multi-deal group keeps (the repair): the one with the most posts;
 * on a tie the smaller campaignId. Returns undefined for an empty map.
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
