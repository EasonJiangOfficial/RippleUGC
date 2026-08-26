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
 * ⚠️ THE NARROW RULE. Both halves of the merge state the SAME constraints:
 * the repair script states them in `PAIR_SQL`, the live Post-for-Me sync
 * states them through `vettedPhantomMergeRefusal` below. Widening either
 * without the other DELETES real posts.
 *
 * PR #1517 shipped the live half against the promotion window (24 HOURS)
 * instead of this one and dropped four of the five row constraints.
 * Measured on production 2026-08-25: the 24h rule nominated 572 phantoms
 * for deletion against 270 under this rule — 302 rows (53%) that the vetted
 * script would never touch. A creator reusing one caption twice in a day is
 * ordinary UGC behaviour, and under the wide rule the second post was the
 * "duplicate".
 */

/**
 * How close in time the phantom and its twin must have been posted.
 *
 * 300 SECONDS, not a day. The pair exists because ONE publish produced two
 * rows seconds apart (the publish confirmation, then the account feed
 * 15–80s later). Anything further apart is two posts, not two rows for one
 * post.
 *
 * Both halves of the Post-for-Me sync now use this ONE window: the
 * non-destructive PROMOTION of a phantom onto a native id, and the
 * row-DELETING merge. Promotion ran on 24 hours until 2026-08-25 on the
 * reasoning that it deletes nothing — but it still hands one video another's
 * `scheduledPostTargetId` and publish-time pay snapshot, and production said
 * a 24h window risks 47% of its own candidates (see the promotion block in
 * lib/providers/post-for-me.ts for the measurement). Two windows for one
 * "is this the same video?" question is one too many.
 */
export const PHANTOM_MERGE_WINDOW_MS = 300_000;

/**
 * A phantom younger than this is left alone: a freshly published row that
 * the feed has not settled yet is not evidence of a split pair, and there is
 * no hurry — the next sync will merge it once it is genuinely stale.
 */
export const PHANTOM_MERGE_MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Only the two id spaces that actually strand: TikTok publish handles
 * (`v_pub_url~…` / `v_pub_file~…`) and bare Facebook Reel ids. Instagram and
 * YouTube publish under the same id the feed returns, so a same-caption
 * pair there is two real posts.
 */
export const PHANTOM_MERGE_PLATFORMS: readonly string[] = ["FACEBOOK", "TIKTOK"];

export type VettedMergeRefusal =
  | "outside-window"
  | "phantom-too-new"
  | "phantom-has-views"
  | "phantom-not-ripple-minted"
  | "twin-never-read"
  | "platform-not-eligible";

/**
 * The row-shape half of the rule — every `WHERE` clause `PAIR_SQL` applies,
 * as one pure function the live sync can call per pair.
 *
 * Returns the refusal, or null when the pair may be merged.
 */
export function vettedPhantomMergeRefusal(pair: {
  /** |phantom.postedAt − twin.postedAt| in ms. */
  timeDeltaMs: number;
  phantomPostedAt: Date | null;
  phantomViewCount: number;
  phantomViewsSyncedAt: Date | null;
  phantomScheduledPostTargetId: string | null;
  platform: string;
  twinViewCount: number;
  twinViewsSyncedAt: Date | null;
  now: Date;
}): VettedMergeRefusal | null {
  if (!PHANTOM_MERGE_PLATFORMS.includes(pair.platform)) {
    return "platform-not-eligible";
  }
  if (!(pair.timeDeltaMs <= PHANTOM_MERGE_WINDOW_MS)) return "outside-window";
  if (
    pair.phantomScheduledPostTargetId === null ||
    pair.phantomViewsSyncedAt !== null
  ) {
    return "phantom-not-ripple-minted";
  }
  // A phantom with views is not a phantom — something read real numbers onto
  // it, so deleting it destroys data the twin does not hold.
  if (pair.phantomViewCount !== 0) return "phantom-has-views";
  if (
    pair.phantomPostedAt === null ||
    pair.now.getTime() - pair.phantomPostedAt.getTime() <
      PHANTOM_MERGE_MIN_AGE_MS
  ) {
    return "phantom-too-new";
  }
  // The twin must be the row that actually carries this video's numbers.
  // An unread twin is not proof the phantom is redundant.
  if (pair.twinViewsSyncedAt === null || pair.twinViewCount <= 0) {
    return "twin-never-read";
  }
  return null;
}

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
