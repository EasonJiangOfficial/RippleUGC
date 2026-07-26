/**
 * Creator-diversity round-robin — shared by the Inspiration page's "Trending
 * Now" feed (lib/inspiration/search.ts) and the planner's reference-video
 * picker (lib/inspiration/videos-list.ts).
 *
 * Lives in its own module rather than in search.ts because search.ts pulls in
 * the OpenAI embedding helper, which transitively imports the Redis-backed
 * capacity meters. videos-list.ts is on the picker's request path and must not
 * drag any of that into its module graph — this file therefore imports
 * NOTHING.
 */

/**
 * Max videos from a single creator in the trending feed, so one prolific
 * creator can't dominate it. Tunable.
 */
export const MAX_VIDEOS_PER_CREATOR = 4;

/**
 * Spread a score-sorted list across creators so no single creator owns a run
 * of consecutive slots ("too many videos in a row from the same creator").
 *
 * Round-robin by creator: bucket the (already score-sorted) items by creator,
 * cap each bucket at `maxPerCreator`, then emit one item per creator per round
 * in best-creator-first order. Because the input is pre-sorted, first-seen
 * creator order == descending best-score order, so the strongest video stays
 * first and each creator's best surfaces before any creator's seconds.
 *
 * ⚠️ `maxPerCreator` DROPS every item past the cap. That is correct for a
 * top-N feed but NOT for an exhaustively-paginated list, where dropping a row
 * means it is never reachable on any page. Callers that must emit every input
 * row exactly once (the picker's "All" tab) pass `items.length` — an
 * effectively uncapped cap that makes the result a pure PERMUTATION of the
 * input.
 *
 * Pure + exported for tests.
 */
export function diversifyByCreator<T extends { creatorHandle: string | null }>(
  items: T[],
  maxPerCreator: number,
): T[] {
  const buckets = new Map<string, T[]>();
  const order: string[] = []; // first-seen creator order = score order
  for (const item of items) {
    const key = (item.creatorHandle ?? "").toLowerCase();
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = [];
      buckets.set(key, bucket);
      order.push(key);
    }
    if (bucket.length < maxPerCreator) bucket.push(item);
  }

  const orderedBuckets = order.map((k) => buckets.get(k)!);
  const out: T[] = [];
  let round = 0;
  let added = true;
  while (added) {
    added = false;
    for (const bucket of orderedBuckets) {
      if (round < bucket.length) {
        out.push(bucket[round]);
        added = true;
      }
    }
    round += 1;
  }
  return out;
}
