/**
 * worker/edit-deadline-sweep.ts — the tick that bounds the editor hold.
 *
 * A post handed to an editor carries a job clock, and
 * `lib/posts/editor-hold.ts` correctly refuses to publish the creator's raw
 * clips while it does. Nothing ever timed that out, so an editor who never
 * pressed Start (or never delivered) held the post forever, silently.
 *
 * ⛔ WHAT THIS TICK DOES NOT DO. It changes no `creativePhase`, no `status`,
 * no `videoId` and no `editedVideoId`. It writes exactly two things: an
 * `EditorEscalation` row (a human-attention queue item) and
 * `ScheduledPost.editDeadlineMissedAt` (its own idempotency marker). It is NOT
 * a publish gate and it does not release one either — `lib/posts/editor-hold.ts`
 * stays the single authority on the hold (it reads the clocks, never the
 * deadline-missed marker this tick writes).
 * A creator whose editor blew the deadline still has every existing way out
 * ("Use this video", "Keep my original", pull the post back).
 *
 * ── WHY IT IS SAFE TO RUN ON A DECADE OF HISTORY ───────────────────────────
 * The deadline columns are nullable with NO default, so every pre-existing row
 * and every post that never met an editor has NULL in all three. The scan is
 * `WHERE col < now()`, which is UNKNOWN (i.e. excluded) for NULL. See
 * lib/editor/deadlines.ts for why the inverse form silently matches nothing.
 *
 * Worker-only (Railway). Never import this from the Next.js app.
 */
import { prisma } from "@/lib/prisma";
import { createNotification } from "@/lib/notification-service";
import {
  escalationDedupeKey,
  escalationNote,
  deadlineNotificationBody,
  overdueDeadlineWhere,
  overdueReason,
} from "@/lib/editor/deadlines";

export interface EditDeadlineSweepResult {
  scanned: number;
  /** Rows that got a NEW escalation on this tick. */
  escalated: number;
  /** Rows already escalated for this round (dedupeKey collision) — marker re-stamped. */
  alreadyEscalated: number;
}

/**
 * Bounded per tick so one backlog cannot monopolize the worker loop. An
 * overdue row that does not fit keeps its NULL marker and is picked up by the
 * next tick, oldest first.
 */
const MAX_PER_TICK = 200;

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: string }).code === "P2002"
  );
}

export async function runEditDeadlineSweep(
  now: Date = new Date(),
): Promise<EditDeadlineSweepResult> {
  const overdue = await prisma.scheduledPost.findMany({
    where: overdueDeadlineWhere(now),
    select: {
      id: true,
      userId: true,
      editClaimDueAt: true,
      editDeliveryDueAt: true,
      editRevisionCount: true,
      description: true,
      script: true,
      // Denormalized at write time onto the escalation, the
      // PostRevisionEvent.brandId convention. NULL routes the row to Ripple's
      // admin queue instead of an org inbox, which is right for a post with no
      // sponsoring org.
      campaign: { select: { brandId: true } },
    },
    orderBy: { createdAt: "asc" },
    take: MAX_PER_TICK,
  });

  let escalated = 0;
  let alreadyEscalated = 0;

  for (const post of overdue) {
    const reason = overdueReason(post, now);
    // Unreachable given the query above; a row that somehow arrives here with
    // no blown clock is skipped rather than escalated on a guess.
    if (!reason) continue;
    const dueAt =
      reason === "CLAIM_TIMEOUT" ? post.editClaimDueAt : post.editDeliveryDueAt;
    if (!dueAt) continue;

    const revisionNumber = post.editRevisionCount;
    // Guarded on the marker still being NULL so two concurrent ticks cannot
    // both count this row as newly escalated. Built as ARGS, not as a
    // PrismaPromise: the same promise object cannot be handed to $transaction
    // and then awaited again after that transaction rolled back.
    const markMissedArgs = {
      where: { id: post.id, editDeadlineMissedAt: null },
      data: { editDeadlineMissedAt: now },
    };

    let isNew = true;
    try {
      // The escalation and its marker commit together: a crash between them
      // would either re-escalate forever (no marker) or bury the timeout
      // silently (no row).
      await prisma.$transaction([
        prisma.editorEscalation.create({
          data: {
            scheduledPostId: post.id,
            brandId: post.campaign?.brandId ?? null,
            reason,
            status: "OPEN",
            revisionNumber,
            // NULL = raised by the sweep, not by a human. That distinction is
            // the whole reason the column is nullable.
            raisedByUserId: null,
            note: escalationNote(reason, dueAt),
            dedupeKey: escalationDedupeKey(reason, post.id, revisionNumber),
          },
        }),
        prisma.scheduledPost.updateMany(markMissedArgs),
      ]);
    } catch (err) {
      if (!isUniqueViolation(err)) {
        // One bad row never stops the tick — the rest of the backlog still
        // gets swept, and this row retries on the next one.
        console.error(`[edit-deadline-sweep] ${post.id} failed:`, err);
        continue;
      }
      // Already escalated for this exact round. The transaction rolled back,
      // so the marker is still NULL and the row would be re-read every tick
      // forever. Stamp it on its own.
      isNew = false;
      await prisma.scheduledPost.updateMany(markMissedArgs);
    }

    if (isNew) {
      escalated++;
      // Best-effort, and only for a NEW escalation. A notify failure must never
      // fail the sweep or re-open an escalation that was already written.
      void createNotification({
        userId: post.userId,
        type: "EDITOR_DEADLINE_MISSED",
        title: "Your editor missed a deadline",
        body: deadlineNotificationBody(
          reason,
          post.description?.trim() || post.script?.trim() || "",
        ),
        linkUrl: "/editing",
        dedupeKey: `edit-deadline:${post.id}:${revisionNumber}:${reason}`,
      }).catch((notifyErr) =>
        console.warn(
          `[edit-deadline-sweep] notify failed for ${post.id}:`,
          notifyErr,
        ),
      );
    } else {
      alreadyEscalated++;
    }
  }

  return { scanned: overdue.length, escalated, alreadyEscalated };
}
