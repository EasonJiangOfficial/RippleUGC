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
export const TRIAL_COUNTED_POST_STATUSES = [
  "PUBLISHED",
  "PARTIALLY_PUBLISHED",
] as const satisfies readonly PostStatus[];

/**
 * How many posts this creator has ACTUALLY POSTED.
 *
 * ⚠️ LIFETIME-PER-ACCOUNT, WITH NO TIME WINDOW — the same shape, and the same
 * reasoning, as the edit cap in lib/editor/trial-subsidy.ts. A window would
 * need a start, and the only derivable one is `trialEndsAt - TRIAL_DURATION_MS`
 * from `@/lib/stripe`, which drags the Stripe SDK across the worker boundary;
 * worse, `trialEndsAt` is MUTABLE (`lib/connected-account/trial-restore.ts`
 * rewrites it), so a window would hand a used-up account a fresh five every
 * time an operator restored it.
 *
 * Only ever consulted for accounts that are actually trialing — `isTrialFunded`
 * / `needsTrialDecision` gate on `trialEndsAt` first — so a long-lived paying
 * account's thousands of posts are counted by nobody.
 *
 * @param client pass the caller's transaction when one is open, so the count
 *   and whatever it gates see one snapshot.
 */
export async function countTrialPostsPublished(
  userId: string,
  client: PrismaTx = prisma,
): Promise<number> {
  return client.scheduledPost.count({
    where: {
      userId,
      status: { in: [...TRIAL_COUNTED_POST_STATUSES] },
    },
  });
}
