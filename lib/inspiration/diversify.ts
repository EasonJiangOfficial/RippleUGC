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
 * Max videos from a single creator in ONE ASK-AGENT ANSWER
 * (lib/inspiration/ask.ts#retrieveVideosWithRelaxations).
 *
 * ─── The report ─────────────────────────────────────────────────────────────
 * Owner, 2026-08-24: *"why did it choose the same creator for all 7, it should
 * be different creators"*. All seven sources were `@alexstudymode`, at 177.5K,
 * 8.0K, 6.8K, 2.0K, 1.9K, 1.5K views — after the one genuinely strong result it
 * was scraping that creator's mid-tier videos instead of reaching for other
 * creators' better ones. The fallback-ladder work then reproduced it at 24 of
 * 25 from `@maxxingwjett`: the behaviour is unbounded, not a seven-video quirk.
 *
 * ─── Why 2, and why not {@link MAX_VIDEOS_PER_CREATOR} ──────────────────────
 * Different surface, different right answer. Four is tuned for the Inspiration
 * page's infinite-scroll trending feed, where a run of four inside a long page
 * reads as normal. An ask answer is a SHORT CITED SET — seven items, sometimes
 * three — and four of seven from one account is the reported bug barely
 * softened. Two is the smallest cap that still shows a format is REPEATABLE
 * rather than a single lucky video, and it forces at least four distinct
 * creators into a seven-video ask (⌈7/2⌉). Tunable.
 *
 * ⚠️ THE CAP IS A PREFERENCE, NOT A FILTER. When the corpus genuinely holds no
 * other creator, the ask still returns the count that was asked for, drawn past
 * the cap, and says the cap bound — see
 * ./ask-fallback.ts#AskFallbackReport.creatorCapBound. Returning two videos for
 * a seven-video ask would trade one bug for a worse one.
 */
export const MAX_ASK_VIDEOS_PER_CREATOR = 2;

/**
 * The bucket key for "same creator" — one home for the null/case handling, so
 * the feed's round-robin and the ask agent's cap cannot disagree about whether
 * `@Alex` and `@alex` are one creator.
 */
export function creatorKey(handle: string | null | undefined): string {
  return (handle ?? "").toLowerCase();
}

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
 * ⛔ NOT USED BY THE ASK AGENT, and that is deliberate — see
 * {@link MAX_ASK_VIDEOS_PER_CREATOR}. Three properties that are right for a
 * feed are wrong for a cited answer: it DROPS everything past the cap (an ask
 * must fill the count instead), it RE-INTERLEAVES round-robin (which would
 * shred the rung ordering the fallback ladder's "3 from here, then 4 from
 * there" breakdown is grouped from), and it is a whole-list post-pass (the ask
 * has to apply the cap INSIDE its climb, so a capped rung still counts as
 * short and the ladder keeps going). Same predicate, different shape: both
 * bucket on {@link creatorKey}.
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
    const key = creatorKey(item.creatorHandle);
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
