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
import { Prisma } from "@prisma/client";

/** Pay fields the money guard reads. Names match the repair-script row. */
export interface PhantomPayFields {
  /** Base-pay rate snapshotted on the phantom, in dollars. */
  stuckPayPerVideo: number | null;
  /** Minimum views the phantom's base pay is gated on. 0 = ungated. */
  stuckBasePayMinViews: number;
  stuckManualOverride: number | null;
}

export type PhantomMergeSkipReason =
  | "twin-already-linked"
  | "phantom-is-paying"
  | "phantom-has-override";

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

/**
 * Thrown inside the merge transaction when the twin acquired a
 * `scheduledPostTargetId` between the pre-flight read and the write, to roll
 * the phantom's delete back.
 *
 * The read at candidate-collection time and the write inside the transaction
 * are two separate statements, and the THREE worker services run this sync
 * concurrently. If another process links the twin in that gap, the phantom's
 * delete has already freed its UNIQUE `scheduledPostTargetId`, so an
 * unconditional `update` on the twin overwrites the link the other process
 * just made — and because the value is free, NO unique violation is raised
 * and the P2002 catch never fires. The other target's link is lost with no
 * trace. Production 2026-08-25: 2,770 rows had their link written in the last
 * 7 days, so the gap is not theoretical.
 */
export const PHANTOM_MERGE_RACE_LOST = "phantom-merge-race-lost";

/**
 * Thrown inside the merge transaction when the PHANTOM is no longer the row
 * the pre-flight guards approved.
 *
 * `PHANTOM_MERGE_RACE_LOST` above guards the TWIN. Nothing guarded the
 * phantom itself: it was deleted by primary key alone, on state read outside
 * the transaction. The three worker services run this sync concurrently, so
 * in that gap another process can PROMOTE the phantom onto the native id
 * (it stops being a phantom and becomes the real row), RELINK it to a
 * different `scheduledPostTargetId`, or record real views onto it. Deleting
 * by id then destroys the new link, the new views, or the promoted row — and
 * writes the STALE target and stale pay snapshot onto the twin. The twin is
 * still unlinked, so `linked.count === 1`, no P2002 is raised, and neither
 * the race-lost path nor the error log fires. The loss is silent.
 *
 * The delete is therefore a compare-and-swap too: it re-asserts every field
 * the guards relied on (`platformPostId`, `scheduledPostTargetId`,
 * `viewCount = 0`, `viewsSyncedAt IS NULL`) inside the transaction, and
 * throws this when the row moved, rolling the whole merge back.
 */
export const PHANTOM_MERGE_PHANTOM_CHANGED = "phantom-merge-phantom-changed";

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
 * The publish-time pay basis a merged phantom hands to its twin.
 *
 * The merge deletes the phantom and moves its `scheduledPostTargetId` onto
 * the twin, so the twin BECOMES the row that represents a Ripple-published
 * video. Its own `*Snapshot` columns were stamped at FEED-CREATE time — the
 * campaign's rate whenever the account happened to sync, minutes to days
 * after the publish. A rate edit or a per-creator override change in between
 * silently repriced the video. The phantom carries the correct basis
 * (`trackPublishedPost` stamps it at publish) and is about to be deleted, so
 * the merge must carry it across.
 *
 * Only columns the phantom ACTUALLY holds are returned. A phantom minted
 * outside a campaign carries nulls, and nulling out a twin's real snapshot
 * would be worse than leaving it — so an absent value omits the key rather
 * than writing null. That also keeps the Json columns clear of Prisma's
 * `DbNull`/`JsonNull` distinction.
 *
 * `manualEarningsOverride` is deliberately NOT carried: it is a human's
 * per-row decision rather than a rate snapshot, `phantomMergeSkipReason`
 * already refuses any phantom whose override pays, and production carries
 * ZERO merge-eligible phantoms with an override set (measured 2026-08-25 over
 * all 273 eligible pairs).
 */
/**
 * The two Json columns among the snapshot set. A nullable Json column needs
 * an explicit Prisma null token rather than a bare `null`, and
 * `loadCampaignPaySnapshot` writes `Prisma.JsonNull` for "no bonuses / no
 * tiers", so that is the token the merge writes too.
 */
const JSON_SNAPSHOT_COLUMNS: ReadonlySet<string> = new Set([
  "viewBonusesSnapshot",
  "cpmTiersSnapshot",
]);

export function inheritedPaySnapshot(
  phantom: Record<string, unknown>,
): Record<string, unknown> {
  const COLUMNS = [
    "paymentPerVideoSnapshot",
    "basePayMinViewsSnapshot",
    "viewBonusesSnapshot",
    "viewBonusModeSnapshot",
    "cpmRateSnapshot",
    "cpmViewUnitSnapshot",
    "cpmCapViewsSnapshot",
    "cpmTiersSnapshot",
    "cpmModeSnapshot",
    "cpmMinViewsSnapshot",
    "tierEvaluationModeSnapshot",
  ] as const;
  const out: Record<string, unknown> = {};
  for (const column of COLUMNS) {
    const value = phantom[column];
    // `undefined` = this row shape does not carry the column at all (a
    // partially-selected object, or a fixture minted before the column
    // existed). Nothing to copy, so leave the twin's value alone.
    if (value === undefined) continue;
    // `null` is a VALUE, not an absence. `loadCampaignPaySnapshot` writes all
    // eleven columns on every campaign-linked mint, so a null on a
    // Ripple-minted phantom means "this pay component was OFF at publish
    // time" — and the merge only ever runs on a phantom that IS Ripple-minted
    // (`vettedPhantomMergeRefusal` returns `phantom-not-ripple-minted`
    // otherwise). Omitting it left the twin's LATER value standing: CPM
    // switched on between publish and first sync repriced the video at a rate
    // that did not exist when it was published, and the same for bonuses,
    // caps, tiers and the fixed-pay modes. Nulls are copied.
    //
    // Latent, not live: 0 of 295 merge-eligible pairs diverge this way on
    // production (measured 2026-08-26).
    out[column] =
      value === null && JSON_SNAPSHOT_COLUMNS.has(column)
        ? Prisma.JsonNull
        : value;
  }
  return out;
}

/**
 * Per-pair refusals shared by the live sync merge and the repair script.
 *
 * `twin-claimed-twice` is batch-only (two phantoms nominate the same twin)
 * and stays in the script.
 *
 * ⚠️ `twinTargetId` is read BEFORE the merge transaction opens, so this
 * refusal alone cannot make the merge safe — see `PHANTOM_MERGE_RACE_LOST`
 * and the conditional link write in lib/providers/post-for-me.ts.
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
  // ANY manual override refuses the merge, whatever it is worth.
  //
  // `phantom-is-paying` below only catches an override that PAYS. An explicit
  // `manualEarningsOverride = 0` is a human deciding this row pays NOTHING,
  // and it is worth $0, so it sailed through — the phantom was deleted, the
  // override went with it, and the twin fell back to CALCULATED earnings.
  // That pays money a human decided not to pay. `inheritedPaySnapshot`
  // deliberately does not carry the override across (it is a per-row human
  // decision, not a rate snapshot), so refusing is the only other option.
  //
  // `includePaying` does NOT relax this: that flag exists to let the repair
  // script remove DUPLICATE base pay, not to discard a human's decision.
  // Latent, not live — 0 of 295 merge-eligible pairs carry an override
  // (production, measured 2026-08-26), against 175 override rows overall.
  if (pair.stuckManualOverride !== null) return "phantom-has-override";
  if (phantomPayoutDollars(pair) > 0 && !options.includePaying) {
    return "phantom-is-paying";
  }
  return null;
}

/**
 * A PROVEN non-match between a feed item and a Ripple-published phantom.
 *
 * The merge and the promotion both decide "is this the same video?" from
 * caption equality plus a 300-second window — both creator-controllable. A
 * creator who manually publishes a second post with the same caption inside
 * the window can, once the 7-day age gate expires, have the phantom deleted
 * and its `scheduledPostTargetId` plus publish-time pay snapshot assigned to
 * that manual post. Caption and timing then decide which views receive
 * campaign pay.
 *
 * A causal identifier does exist on our side: `PostTarget.providerPostId` is
 * the Post-for-Me `social_post_id` recorded when WE published, and PFM's
 * PlatformPostDto carries `social_post_id` on the feed item the publish
 * produced. All 295 merge-eligible phantoms on production carry a
 * `providerPostId` (measured 2026-08-26).
 *
 * Used as a REFUSAL, never as a match: when both ids are present and they
 * disagree, the two rows provably came from different publishes and the pair
 * is rejected. When either side is absent (a post not published through
 * Ripple, or a PFM response that omits the field) the existing caption +
 * window heuristic is left exactly as it was, so this can only ever narrow
 * the rule — it cannot admit a pair the vetted rule refuses.
 *
 * ⚠️ NOT yet a full close of the class: it only bites when PFM populates
 * `social_post_id` on feed items. Whether it does could not be verified from
 * here (no live PFM key in the local environment). See the PR body.
 */
export function causalIdRefusesPair(
  feedSocialPostId: string | null | undefined,
  phantomProviderPostId: string | null | undefined,
): boolean {
  return (
    !!feedSocialPostId &&
    !!phantomProviderPostId &&
    feedSocialPostId !== phantomProviderPostId
  );
}
