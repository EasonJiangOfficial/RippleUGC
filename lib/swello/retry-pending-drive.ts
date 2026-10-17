import { prisma } from "@/lib/prisma";
import { isLastingSwelloBlock, isPostSettingsSwelloBlock, lastSwelloBlockReason, submitReadySwelloPost, type SwelloReadyPostResult } from "./ready-post";
import { SWELLO_PENDING_TRANSPORT } from "./transport-selection";
import { createNotification } from "@/lib/notification-service";
import type { Prisma } from "@prisma/client";
import { BOOSTED_PIPELINE_MIN_LEAD_MS } from "@/lib/scheduling/lead-time";
import { swelloRefusalCopy } from "./refusal-copy";
import { cancelHeldBoostedPastDeadline, easternLabel, swelloApprovalDeadline } from "./approval-deadline";
import { recoverSwelloCancellations } from "./remote-cancellation";

export interface PendingDriveRetryResult {
  postId: string;
  result: SwelloReadyPostResult | { status: "ERROR" };
}

/**
 * Which pending Boosted rows this sweep may retry: Drive-owned rows (credits
 * may have arrived), and ANY row that never reached authorization (no
 * SwelloOperation). Owner, 2026-10-16: *"nothing was sent to swello"*. A
 * save whose submit came back BLOCKED left a non-Drive post SCHEDULED and
 * SWELLO_PENDING with nothing retrying it and nothing telling anyone.
 */
const RETRYABLE_PENDING = {
  // A HELD Boosted post is scheduled with Swello too (spec §2.1): approval
  // only gates posting, so a held row that never reached Swello is retried.
  status: { in: ["SCHEDULED", "PENDING_APPROVAL"] },
  publishTransport: SWELLO_PENDING_TRANSPORT,
  publishJobId: null,
  publishHandoff: null,
  OR: [
    { video: { is: { driveFileId: { not: null } } } },
    { swelloOperations: { none: {} } },
  ],
} satisfies Prisma.ScheduledPostWhereInput;

/**
 * Re-attempt durable pending Boosted rows (see RETRYABLE_PENDING).
 * The authorizer owns locking, the stable per-post debit key, source/default
 * revalidation, and operation idempotency. No legacy job or provider identity
 * is invented here.
 */
export async function retryPendingDriveSwelloPosts(
  options: { userId?: string; limit?: number } = {},
): Promise<PendingDriveRetryResult[]> {
  const limit = Math.min(25, Math.max(1, options.limit ?? 10));
  const rows = await prisma.scheduledPost.findMany({
    where: {
      ...(options.userId ? { userId: options.userId } : {}),
      ...RETRYABLE_PENDING,
    },
    select: { id: true, userId: true, scheduledAt: true, status: true },
    orderBy: [{ updatedAt: "asc" }, { scheduledAt: "asc" }],
    take: limit,
  });

  const results: PendingDriveRetryResult[] = [];
  for (const row of rows) {
    /** Take a never-sent row off this sweep: FAILED, and so are its targets. */
    const failNeverSent = async () => {
      const failed = await prisma.scheduledPost.updateMany({
        where: { id: row.id, userId: row.userId, scheduledAt: row.scheduledAt, ...RETRYABLE_PENDING },
        data: { status: "FAILED" },
      });
      if (failed.count !== 1) return false;
      // Nothing was sent: no target has a provider id (B6 cancels from here).
      await prisma.postTarget.updateMany({
        where: { scheduledPostId: row.id, status: { in: ["SCHEDULED", "PENDING_APPROVAL"] }, providerPostId: null, platformPostId: null, publishedAt: null },
        data: { status: "FAILED" },
      }).catch(() => undefined);
      return true;
    };
    // A held post that never reached Swello is past its approval cutoff once
    // its time minus Swello's full jitter is under 3h away (owner 2026-10-17).
    // It can no longer be approved for this time, so sending it now would only
    // create a post the deadline sweep must cancel again, racing Swello's lock
    // (K8): it is not sent, and the creator picks a new time.
    const cutoff = row.status === "PENDING_APPROVAL" ? swelloApprovalDeadline(row, []) : null;
    const pastCutoff = !!cutoff && Date.now() >= cutoff.getTime();
    const failLeadTime = async () => {
      if (!(await failNeverSent())) return;
      // B7: say the REAL reason it never went out, when one was persisted.
      const blocked = pastCutoff ? null : await lastSwelloBlockReason(row.id).catch(() => null);
      const cause = blocked && blocked !== "LEAD_TIME" && isLastingSwelloBlock(blocked) ? blocked : null;
      const body = cause
        ? `It could not be scheduled with the posting partner in time. ${swelloRefusalCopy(cause)} Then pick a new time at least 3 hours ahead.`
        : pastCutoff
          ? `It can no longer be approved in time: approval was needed by ${easternLabel(cutoff!)}, so it was not sent to the posting partner. Pick a later time in the post to schedule it again.`
          : "Boosted posting needs at least 3 hours of lead time. Pick a later time in the post to schedule it again.";
      await prisma.postLog.create({ data: {
        scheduledPostId: row.id,
        level: "WARN",
        message: `Boosted posting: not sent, and now too close to its time. ${body}`,
      } }).catch(() => undefined);
      await createNotification({
        userId: row.userId,
        type: "POST_FAILED",
        title: cause ? "Your Boosted post was not sent" : "Choose a later time for your Boosted post",
        body,
        linkUrl: `/posts/${row.id}`,
        // Per slot: a later time that also runs out must notify again.
        dedupeKey: `swello-drive-lead-time:${row.id}:${row.scheduledAt.getTime()}`,
      }).catch(() => undefined);
    };
    if (row.scheduledAt.getTime() - Date.now() < BOOSTED_PIPELINE_MIN_LEAD_MS || pastCutoff) {
      try {
        await failLeadTime();
        results.push({ postId: row.id, result: { status: "BLOCKED", reason: "LEAD_TIME" } });
      } catch {
        results.push({ postId: row.id, result: { status: "ERROR" } });
      }
      continue;
    }
    try {
      const result = await submitReadySwelloPost({ userId: row.userId, scheduledPostId: row.id });
      if (result.status === "BLOCKED" && result.reason === "LEAD_TIME") {
        await failLeadTime();
      } else if (result.status === "BLOCKED" && isPostSettingsSwelloBlock(result.reason)) {
        // No retry can clear the post's own settings, so retrying every 2
        // minutes was a silent stall. The submit already logged the reason and
        // told the creator the fix, once per slot (recordSwelloBlock): stop here.
        await failNeverSent();
      } else if (result.status === "REFUSED") {
        // The dispatcher already FAILED the destination, logged and notified;
        // the row leaves SCHEDULED, so this sweep never picks it again.
      } else if (result.status === "BLOCKED" || result.status === "DISABLED") {
        // Rotate a still-retryable refusal behind the rest of the bounded batch.
        // The block itself was persisted and announced once by the submit.
        await prisma.scheduledPost.updateMany({
          where: { id: row.id, status: RETRYABLE_PENDING.status, publishTransport: SWELLO_PENDING_TRANSPORT },
          data: { updatedAt: new Date() },
        });
      }
      results.push({
        postId: row.id,
        result,
      });
    } catch {
      // One row must not prevent independently owned siblings from retrying.
      await prisma.scheduledPost.updateMany({
        where: { id: row.id, status: RETRYABLE_PENDING.status, publishTransport: SWELLO_PENDING_TRANSPORT },
        data: { updatedAt: new Date() },
      }).catch(() => undefined);
      results.push({ postId: row.id, result: { status: "ERROR" } });
    }
  }
  // Same 2-minute tick (spec §2.3): a held Boosted post at Swello that was not
  // approved by its deadline is cancelled there, refunded and announced.
  await cancelHeldBoostedPastDeadline({ ...(options.userId ? { userId: options.userId } : {}), limit }).catch((err) => {
    console.error("[swello.approval_deadline] sweep failed; next tick retries", err);
  });
  // Same tick: a cancel or denial whose DELETE never got its answer, or whose
  // sibling reached Swello after it, is finished here (K2/K3/K12).
  await recoverSwelloCancellations({ ...(options.userId ? { userId: options.userId } : {}), limit }).catch((err) => {
    console.error("[swello.cancel_recovery] sweep failed; next tick retries", err);
  });
  return results;
}
