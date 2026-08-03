/**
 * Recompute a ScheduledPost's status from the targets it CURRENTLY has.
 *
 * ── WHY THIS LIVES IN lib/ AND NOT worker/index.ts (2026-08-02) ──
 *
 * This was a private function inside `worker/index.ts`, reachable only from the
 * stuck-PUBLISHING recovery cron. That made it unreachable from the one place
 * that most needs it: `DELETE /api/accounts/[id]`.
 *
 * Deleting a ConnectedAccount hard-deletes its PostTargets
 * (`prisma/schema.prisma` — `PostTarget.connectedAccount onDelete: Cascade`).
 * The delete transaction only handled the "this post has NO targets left"
 * case (delete the post); when SOME targets survived, `ScheduledPost.status`
 * and `creativePhase` were left describing a target set that no longer exists.
 *
 * Production 2026-08-02: 156 ScheduledPosts sit at PARTIALLY_PUBLISHED with
 * EVERY surviving target PUBLISHED — i.e. they should read PUBLISHED. Nothing
 * can repair them: the worker's recovery only settles targets FROM PUBLISHING,
 * `retryPublishTarget` only recomputes when a retry publishes a target, and
 * the row that would have driven either is gone. Through the UI, PATCH 409s
 * (PARTIALLY_PUBLISHED is not editable) and DELETE 409s on the live-parent
 * guard. They are permanently stranded.
 *
 * So the recompute has to run at the moment the targets disappear.
 *
 * ── WHAT THE MOVE DID **NOT** CHANGE (bug C8) ────────────────────────────
 *
 * The body below is the worker's: `derivePublishStatus` decides the status (the
 * SAME ladder the publish job uses — C8 was two copies of it disagreeing), the
 * same realtime payload is published, and `runPublishOutcomeEffects` still runs
 * at the end, because for a post whose last target was deferred to the
 * reconciliation cron THIS is the tick that settles it and therefore the tick
 * that owes the creator an email. Both are on by DEFAULT so the worker's plain
 * `recompute…(postId)` call behaves exactly as its inline copy did.
 *
 * Two options exist purely for the new transactional callers:
 *   - `db`: run inside the caller's `$transaction` so the recompute commits
 *     atomically with the cascade that caused it.
 *   - `emitEvent: false` / `runOutcomeEffects: false` + a returned outcome,
 *     so a transactional caller neither announces a status that may still roll
 *     back nor emails from inside an open transaction. Those callers emit the
 *     returned outcome after commit via {@link emitRecomputedPostStatus}.
 *
 * `runOutcomeEffects: false` is also the RIGHT answer for the cascade paths on
 * the merits: settling a months-old post because the user deleted an Instagram
 * account is a data repair, not a publish, and one account delete can settle
 * many posts — "your post published successfully" for each would be noise.
 *
 * No worker-specific dependencies: Prisma and the four lib helpers are all
 * plain libs (the worker imports lib; lib never imports worker).
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { creativePhaseForPublishOutcome } from "@/lib/planner/publish-creative-phase";
import { publishPostEvent } from "@/lib/redis-pubsub";
import { derivePublishStatus } from "@/lib/posts/publish-summary";
import { runPublishOutcomeEffects } from "@/lib/posts/publish-outcome-effects";
import type { CreativePhase } from "@/lib/planner/creative-phase";

/**
 * The slice of the Prisma client this needs. Structurally satisfied by both
 * `PrismaClient` and the `tx` handed to an interactive `$transaction`, so a
 * caller can run the recompute inside its own transaction.
 */
export type ScheduledPostStatusDb = Pick<
  Prisma.TransactionClient,
  "postTarget" | "scheduledPost"
>;

export type RecomputedPostStatus =
  | "PUBLISHED"
  | "PARTIALLY_PUBLISHED"
  | "FAILED"
  | "CANCELLED";

export interface RecomputeOutcome {
  scheduledPostId: string;
  status: RecomputedPostStatus;
  creativePhase?: CreativePhase;
}

export interface RecomputeOptions {
  /** Prisma client or transaction handle. Defaults to the shared client. */
  db?: ScheduledPostStatusDb;
  /**
   * Publish the realtime post event inline. Default `true` (the worker's
   * original behaviour). Transactional callers pass `false` and emit the
   * returned outcome after commit.
   */
  emitEvent?: boolean;
  /**
   * Run the creator-facing settlement effects (auto-link + email +
   * notification) via `runPublishOutcomeEffects`. Default `true` — bug C8's
   * second half, and the worker's behaviour.
   *
   * Transactional callers MUST pass `false`: that helper talks to the SHARED
   * prisma client, so from inside an open `$transaction` it would read rows the
   * transaction has not committed and could email about a settlement that then
   * rolls back.
   */
  runOutcomeEffects?: boolean;
}

/**
 * Settle `scheduledPostId` against its current PostTarget rows.
 *
 * Returns `null` — writing nothing — when the post is still in flight
 * (`derivePublishStatus` says PUBLISHING because some target is
 * PUBLISHING/SCHEDULED) or has no targets at all. The zero-target case is the
 * one deliberate departure from the worker's copy: `derivePublishStatus`'s
 * defensive fallback would call an empty tally FAILED, but a post with no
 * targets is either about to be deleted by the caller (the accounts-delete
 * path does exactly that, one branch up) or a shell the overdue sweep owns,
 * and stamping FAILED on it would be inventing an outcome from no evidence.
 * The worker cron cannot reach it — it only recomputes posts a sweep just
 * settled a target on.
 */
export async function recomputeScheduledPostStatusAfterRecovery(
  scheduledPostId: string,
  options: RecomputeOptions = {},
): Promise<RecomputeOutcome | null> {
  const db = options.db ?? prisma;
  const emitEvent = options.emitEvent ?? true;
  const runOutcomeEffects = options.runOutcomeEffects ?? true;

  // Shares `derivePublishStatus` with the worker's end-of-publish block so a
  // stuck-target recovery — or a cascade that removed a target outright —
  // moves the parent post out of PARTIALLY_PUBLISHED / FAILED / PUBLISHING
  // once every target has settled, using EXACTLY the same ladder (bug C8 was
  // the two copies disagreeing).
  const counts = await db.postTarget.groupBy({
    by: ["status"],
    where: { scheduledPostId },
    _count: { _all: true },
  });
  const countOf = (s: string): number =>
    counts.find((g) => g.status === s)?._count._all ?? 0;
  const total = counts.reduce((a, g) => a + g._count._all, 0);
  if (total === 0) return null; // nothing left to derive an outcome from
  const finalStatus = derivePublishStatus({
    total,
    published: countOf("PUBLISHED"),
    failed: countOf("FAILED"),
    cancelled: countOf("CANCELLED"),
    stillProcessing: countOf("PUBLISHING") + countOf("SCHEDULED"),
  });
  if (finalStatus === "PUBLISHING") return null; // still in flight elsewhere — leave it

  const creativePhase = creativePhaseForPublishOutcome(finalStatus);

  await db.scheduledPost.update({
    where: { id: scheduledPostId },
    data: {
      status: finalStatus,
      ...(creativePhase ? { creativePhase } : {}),
    },
  });

  const outcome: RecomputeOutcome = {
    scheduledPostId,
    status: finalStatus,
    ...(creativePhase ? { creativePhase } : {}),
  };

  if (emitEvent) emitRecomputedPostStatus(outcome);

  // Bug C8's second half: the publish job deliberately runs none of these while
  // a target is still in flight, so without this a post that finished
  // publishing via recovery got no success email and no notification — and,
  // worse, a post whose LAST target the sweep resolved to FAILED was never
  // reported failed at all. Idempotent (outbox messageKey +
  // Notification.dedupeKey) and never throws.
  if (runOutcomeEffects) {
    await runPublishOutcomeEffects(scheduledPostId, finalStatus);
  }

  return outcome;
}

/**
 * Publish the realtime event for a recompute that ran with
 * `emitEvent: false`. Call it AFTER the enclosing transaction commits.
 */
export function emitRecomputedPostStatus(outcome: RecomputeOutcome): void {
  publishPostEvent(outcome.scheduledPostId, {
    status: outcome.status,
    ...(outcome.creativePhase ? { creativePhase: outcome.creativePhase } : {}),
  });
}
