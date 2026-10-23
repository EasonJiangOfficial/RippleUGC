/**
 * lib/posts/live-publication.ts — "IS THIS POST ALREADY OUT, OR ON ITS WAY OUT?"
 *
 * The ONE question every hard-delete door must ask before it destroys a
 * `ScheduledPost` (or a `Video`, which takes its posts with it —
 * `ScheduledPost.video` is `onDelete: Cascade`, prisma/schema.prisma).
 *
 * ⚠️ THIS IS NOT THE TRIAL METER, AND IT MUST NEVER BE MERGED INTO IT.
 * `TRIAL_COUNTED_POST_STATUSES` (lib/trial-gate.ts, re-exported by
 * lib/trial-posts.ts) answers "did this video GO OUT?" — it is shared with
 * lib/pay-cycle-service.ts, where money depends on it meaning exactly that, and
 * its header forbids adding `PUBLISHING` because an in-flight post that FAILS
 * seconds later must not burn a trial slot or a pay-cycle entry.
 *
 * A DELETE asks a different, wider question: not "has it settled?" but "could
 * destroying this row lose a publication that is happening right now?". The
 * answer must include `PUBLISHING`, because a post sits there for the WHOLE
 * fan-out — minutes to hours — while the worker uploads to each platform. Delete
 * during that window and the platform post still goes live, with no
 * ScheduledPost, no PostTarget and no PlatformPost left to record it: an
 * untracked publish, and (because the trial allowance is a live COUNT of rows,
 * lib/trial-posts.ts) a free one.
 *
 * `DELETE /api/posts/[id]` already spells this predicate out inline in its
 * locked cancel gate — parent in {PUBLISHING, PUBLISHED, PARTIALLY_PUBLISHED},
 * or ANY target in {PUBLISHING, PUBLISHED}. It lives here so the OTHER doors to
 * the same destructive write stop re-deriving it slightly differently; that
 * divergence is exactly what left `POST /api/tutorial/cleanup` open.
 *
 * WORKER BOUNDARY: types only. No `next/*`, no prisma client.
 */
import type { PostStatus } from "@prisma/client";

/**
 * Parent `ScheduledPost.status` values that mean "live, or mid-publish".
 *
 * `PUBLISHING` is in here and is the whole point — see the header.
 */
export const LIVE_PARENT_POST_STATUSES: readonly PostStatus[] = [
  "PUBLISHING",
  "PUBLISHED",
  "PARTIALLY_PUBLISHED",
];

/**
 * `PostTarget.status` values that mean "this platform already has it, or is
 * being handed it right now".
 *
 * Checked SEPARATELY from the parent because the parent's status is a LAGGING
 * SUMMARY: the retry-target path (app/api/posts/[id]/route.ts) flips a single
 * target to PUBLISHING while the parent still reads FAILED, and a repaired
 * partial can leave a PUBLISHED target under a non-settled parent.
 */
export const LIVE_POST_TARGET_STATUSES: readonly PostStatus[] = [
  "PUBLISHING",
  "PUBLISHED",
];

/**
 * `ScheduledPost.status` values that mean "the creator has already dismissed
 * this row". Everything NOT in here is a post the creator still holds — a
 * draft awaiting approval, a SCHEDULED post with a delayed BullMQ job, a
 * FAILED post that is still retryable.
 *
 * ⚠️ USED WITH `notIn`, ON PURPOSE — this list is the EXEMPTION, not the rule.
 * The question a `Video` delete has to ask is "would this destroy something the
 * creator still has?", and `ScheduledPost.video` is `onDelete: Cascade`, so the
 * answer decides whether rows disappear. Phrasing it as `notIn` makes a status
 * added to the enum LATER block the delete by default: fail-closed. An
 * allow-list of "live" statuses would have silently admitted it.
 *
 * `LIVE_PARENT_POST_STATUSES` is a strict subset of the complement of this set;
 * a door that only needs "is it out or going out" keeps using that narrower
 * one, and gets the better refusal message for it.
 */
export const DISMISSED_POST_STATUSES: readonly PostStatus[] = [
  "CANCELLED",
  "REJECTED",
];
