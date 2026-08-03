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
 * So the recompute has to run at the moment the targets disappear. Extracted
 * here verbatim (same status ladder, same event payload) with two additions
 * the new callers need:
 *   - `db`: run inside the caller's `$transaction` so the recompute commits
 *     atomically with the cascade that caused it.
 *   - `emitEvent: false` + a returned outcome, so a transactional caller can
 *     publish the realtime event AFTER the transaction commits instead of
 *     announcing a status that may still roll back.
 *
 * No worker-specific dependencies: Prisma, `creativePhaseForPublishOutcome`
 * and `publishPostEvent` are all plain libs.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { creativePhaseForPublishOutcome } from "@/lib/planner/publish-creative-phase";
import { publishPostEvent } from "@/lib/redis-pubsub";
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
}

/**
 * Settle `scheduledPostId` against its current PostTarget rows.
 *
 * Returns `null` — writing nothing — when the post is still in flight
 * (any target PUBLISHING/SCHEDULED) or has no targets at all. The
 * zero-target case is new: the old worker copy would have written FAILED,
 * but a post with no targets is either about to be deleted by the caller
 * (the accounts-delete path) or a shell the overdue sweep owns, and
 * stamping FAILED on it would be inventing an outcome from no evidence.
 */
export async function recomputeScheduledPostStatusAfterRecovery(
  scheduledPostId: string,
  options: RecomputeOptions = {},
): Promise<RecomputeOutcome | null> {
  const db = options.db ?? prisma;
  const emitEvent = options.emitEvent ?? true;

  // Mirrors the worker's end-of-publish status logic so a stuck-target
  // recovery — or a cascade that removed a target outright — moves the parent
  // post out of PARTIALLY_PUBLISHED / FAILED once every target has settled.
  const counts = await db.postTarget.groupBy({
    by: ["status"],
    where: { scheduledPostId },
    _count: { _all: true },
  });
  const countOf = (s: string): number =>
    counts.find((g) => g.status === s)?._count._all ?? 0;
  const total = counts.reduce((a, g) => a + g._count._all, 0);
  if (total === 0) return null; // nothing left to derive an outcome from
  const published = countOf("PUBLISHED");
  const failed = countOf("FAILED");
  const cancelled = countOf("CANCELLED");
  const unresolved = countOf("PUBLISHING") + countOf("SCHEDULED");
  if (unresolved > 0) return null; // still in flight elsewhere — leave it

  const notLive = total - published;
  const finalStatus: RecomputedPostStatus =
    published > 0
      ? notLive > 0
        ? "PARTIALLY_PUBLISHED"
        : "PUBLISHED"
      : failed > 0
        ? "FAILED"
        : cancelled > 0
          ? "CANCELLED"
          : "FAILED";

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
