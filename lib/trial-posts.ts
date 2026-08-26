/**
 * lib/trial-posts.ts — "POSTS ACTUALLY POSTED", THE TRIAL'S ONLY METER.
 *
 * ═══ THE RULING ════════════════════════════════════════════════════════════
 * Owner, 2026-08-13, verbatim: *"honestly just dont even do credits for the
 * trial, just do 5 posts actually posted, doesnt matter if they use or dont use
 * editing, they post 5 with autowarmup or autoposting across all platfroms if
 * they want and then they get the decision screen"*.
 *
 * So the trial is metered by ONE quantity and this module defines it. Credits
 * are gone (`lib/credits/trial-grant.ts` deleted); the edit budget is separate
 * and enforced in units of edits (lib/editor/trial-subsidy.ts).
 *
 * ═══ "ACTUALLY POSTED" — THE THREE WORDS THAT DO THE WORK ══════════════════
 * A trial slot is spent when a video GENUINELY WENT OUT. Not when the creator
 * created a post, not when they scheduled one, and NOT when we tried to publish
 * and failed. Each exclusion is a real case that would otherwise charge a
 * creator for something they did not get:
 *
 *   PENDING_APPROVAL  drafted. Nothing left Ripple.       NOT COUNTED
 *   SCHEDULED         queued for later. May never run.    NOT COUNTED
 *   PUBLISHING        in flight, outcome unknown. Counting
 *                     it would burn a slot that FAILED
 *                     seconds later.                      NOT COUNTED
 *   FAILED            we tried and every target failed.
 *                     Charging a trial slot for OUR failure
 *                     is the single worst outcome here.   NOT COUNTED
 *   CANCELLED         withdrawn before it ran.            NOT COUNTED
 *   REJECTED          refused at review.                  NOT COUNTED
 *   PUBLISHED         every target live.                  COUNTED
 *   PARTIALLY_PUBLISHED  see below.                       COUNTED
 *
 * ═══ ⚠️ WHY `PARTIALLY_PUBLISHED` COUNTS ═══════════════════════════════════
 * It means at least one target went live and at least one did not — the video
 * IS on the internet, published to a real audience on a real platform. The
 * creator received the thing the trial promises. Not counting it would let an
 * account take five successful single-platform publishes for free and still
 * hold five untouched slots, purely because a sixth target 401'd.
 *
 * This is ALSO not a new opinion invented here — it is the definition Ripple
 * already uses everywhere money is at stake. `lib/pay-cycle-service.ts` selects
 * `status: { in: ["PUBLISHED", "PARTIALLY_PUBLISHED"] }` for exactly the same
 * question ("did this post go out?"). Diverging would mean the trial meter and
 * the pay cycle disagreed about what a delivered post is.
 *
 * The creator is NOT silently penalised for the partial: the failed targets are
 * separately retryable (`lib/posts/retry-publish.ts`), and a successful retry
 * flips the SAME row to PUBLISHED. It never becomes a second counted post,
 * which is the next section.
 *
 * ═══ ⚠️ WHY THIS IS A COUNT AND NOT A COUNTER ══════════════════════════════
 * `User.trialPostsUsed` used to hold this number, incremented by
 * `incrementPostUsage` (lib/plan.ts, DELETED). Deriving it instead fixes four
 * defects at once, and no schema change was needed to do it:
 *
 *   1. IT COUNTED CREATION, NOT PUBLICATION. Both call sites were post-CREATE
 *      routes, so a scheduled post that never published still burned a slot.
 *   2. A COUNTER MUST BE INCREMENTED EXACTLY ONCE, AND THE SETTLE PATH IS
 *      DELIBERATELY RE-ENTRANT. `runPublishOutcomeEffects` is documented "safe
 *      to call more than once" and genuinely runs again when a
 *      PARTIALLY_PUBLISHED post is repaired to PUBLISHED. An `increment: 1`
 *      there would double-count the same video. Counting rows cannot: the row
 *      is the same row.
 *   3. ONE VIDEO TO FOUR PLATFORMS IS ONE POST — structurally, not by
 *      convention. Fan-out lives in `ScheduledPostTarget`; this counts
 *      `ScheduledPost`. The old credit grant had to multiply by a platform
 *      count precisely because credits were charged per target. Nothing here
 *      can drift when a fifth platform is integrated.
 *   4. IT WAS WRONG IN PRODUCTION. In the production clone, 159 of 160 trial
 *      users sat at 0, and the single non-zero row read 2 against 124 genuinely
 *      published posts. The counter had already silently stopped tracking
 *      reality; nothing would have alerted on it.
 *
 * `User.trialPostsUsed` is now a TOMBSTONE — no reader, no writer. It is left
 * in the schema on purpose: dropping a column is a migration on a live table
 * for zero behavioural gain, and the historical values are evidence (see 4).
 *
 * WORKER BOUNDARY: Prisma only. No `next/*`, no next-auth, no credit module —
 * `lib/scheduling` and the Railway worker must both be able to import this.
 */
import type { PostStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { PrismaTx } from "@/lib/credits/tx";

/**
 * The `ScheduledPost.status` values that mean "this video went out".
 *
 * Deliberately the SAME set `lib/pay-cycle-service.ts` uses for the same
 * question — see the header. Typed as `PostStatus[]` so deleting or renaming a
 * status in `schema.prisma` is a compile error here rather than a silently
 * empty filter.
 */
/**
 * ⬅️ RE-EXPORTED, NOT RE-DECLARED (catch-up merge, 2026-08-26). Production
 * defines this set in lib/trial-gate.ts, beside `TRIAL_POSTS_SELECT` which
 * filters on it. Two copies of "what counts as posted" is exactly the drift
 * that a trial budget cannot survive, so there is one, and this is the alias
 * the ~dozen existing importers of this module keep using.
 */
import { TRIAL_COUNTED_POST_STATUSES } from "@/lib/trial-gate";

export { TRIAL_COUNTED_POST_STATUSES };

/**
 * When this account's trial STARTED, or `null` if nothing stamped a start.
 *
 * `User.creatorTrialGrantedAt` is written in the SAME update as `trialEndsAt`
 * by every deliberate grant — `scripts/migrate-pre-v2-users-to-trial.ts`, the
 * `decideCreatorTrialGrant` callers, and the anti-recycle burn in
 * `lib/connected-account/trial-fingerprint.ts` — so it is the only durable
 * "the trial begins here" marker on the row.
 *
 * ⚠️ IT IS THE ANCHOR PRECISELY BECAUSE `trialEndsAt` IS NOT. The old header
 * here rejected a window because the only derivable start was
 * `trialEndsAt - TRIAL_DURATION_MS`, which drags the Stripe SDK across the
 * worker boundary AND is MUTABLE (`lib/connected-account/trial-restore.ts`
 * rewrites `trialEndsAt`, which would have handed a used-up account a fresh
 * five on every operator restore). `creatorTrialGrantedAt` has neither problem:
 * it is a plain column on `User`, and `trial-restore.ts` deliberately never
 * writes it (pinned by its own test, "restore NEVER writes/resets
 * creatorTrialGrantedAt").
 */
async function trialWindowStart(
  userId: string,
  client: PrismaTx,
): Promise<Date | null> {
  const user = await client.user.findUnique({
    where: { id: userId },
    select: { creatorTrialGrantedAt: true },
  });
  return user?.creatorTrialGrantedAt ?? null;
}

/**
 * How many posts this creator has ACTUALLY POSTED **since their trial was
 * granted**.
 *
 * ═══ ⚠️ THIS WAS A LIFETIME COUNT, AND IT WAS A LAUNCH BLOCKER ═════════════
 * It counted every settled `ScheduledPost` the account had ever produced. At V2
 * cutover `scripts/migrate-pre-v2-users-to-trial.ts` grants every pre-V2 user a
 * fresh creator trial — so a creator who had been posting for a year logged in,
 * this meter read their year of history, `needsTrialDecision` fired on the
 * USAGE trigger instantly, and they were walled at `/pricing/decide` and told
 * the false line "you have used your 5". It hit the most loyal users hardest:
 * the more they had used Ripple, the more certainly they were locked out.
 *
 * The count is therefore scoped to `createdAt >= creatorTrialGrantedAt`.
 *
 * ═══ WHY `createdAt`, AND NOT ANY OTHER DATE ON THE ROW ════════════════════
 * `ScheduledPost` has no `publishedAt`. Of what it does have:
 *   · `updatedAt` is bumped by ANY write, so one touch on a legacy row after
 *     cutover would silently re-enter the window and burn a trial slot.
 *   · `scheduledAt` is user-settable and can be backdated at will.
 *   · `createdAt` is `@default(now())` and never rewritten — monotone and
 *     un-gameable, and a pre-migration row can never satisfy it.
 * The one slack case is a post created just BEFORE the grant that publishes
 * just after: it is free. That errs toward the creator at a cutover, which is
 * the only direction this bug may ever be wrong in again.
 *
 * ═══ ⚠️ THE NULL CASE: NO MARKER ⇒ COUNT THE WHOLE LIFETIME (UNCHANGED) ════
 * Decided from what the surrounding code already does, not invented here.
 * `creatorTrialGrantedAt` is null on exactly ONE population that also has a
 * trial: a FRESH SIGNUP. `app/api/auth/register/route.ts` and `lib/auth.ts`
 * both write `trialEndsAt` in the row-creation write and never touch the
 * marker. For such a row the account's entire history IS its trial window, so
 * lifetime and since-grant are the same number — null keeps today's behaviour
 * for the only cohort that has null, and changes nothing else. Every row that
 * acquires a trial LATER (and therefore may hold pre-trial history) stamps the
 * marker in the same write that sets `trialEndsAt`.
 *
 * The two alternatives are both worse, and both are real damage:
 *   · null ⇒ "no window, unlimited trial" would let every new signup post
 *     forever for free — it removes the budget from the exact cohort it exists
 *     for.
 *   · null ⇒ "exhausted" would wall every new signup on day 0 — the same
 *     lockout this fix exists to remove, moved to a different cohort.
 * A missing user row resolves the same way, for the same reason: falling back
 * to the pre-existing behaviour can never make the meter read HIGHER than it
 * did before this change, so this fix cannot itself lock anybody out.
 *
 * Still only consulted for accounts that are actually trialing — `isTrialFunded`
 * / `needsTrialDecision` gate on `trialEndsAt` first — so a long-lived paying
 * account's thousands of posts are counted by nobody.
 *
 * ⚠️ THERE IS NO TIME BOUND ANY MORE (owner ruling, 2026-08-15). This note used
 * to read "THE TIME BOUND IS UNTOUCHED — the trial ends on 5 posts OR expiry,
 * whichever comes first". It ends on the POSTS and nothing else, so this count
 * is no longer one of two triggers: it is THE trigger, for both
 * `needsTrialDecision` and `isTrialFunded`. `trialWindowStart` below still
 * narrows WHICH posts count, which is unrelated to when the trial ends.
 *
 * ponytail: the window is read with a second single-row lookup rather than
 * plumbed through every caller — same client, so a caller's transaction still
 * sees one snapshot. If the extra PK read ever matters, pass the date in.
 *
 * @param client pass the caller's transaction when one is open, so the count
 *   and whatever it gates see one snapshot.
 */
export async function countTrialPostsPublished(
  userId: string,
  client: PrismaTx = prisma,
): Promise<number> {
  const since = await trialWindowStart(userId, client);
  return client.scheduledPost.count({
    where: {
      userId,
      status: { in: [...TRIAL_COUNTED_POST_STATUSES] },
      // Spread, not `createdAt: undefined` — the null case must send NO filter.
      ...(since ? { createdAt: { gte: since } } : {}),
    },
  });
}
