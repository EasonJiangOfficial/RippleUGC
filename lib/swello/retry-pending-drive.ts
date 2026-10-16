import { prisma } from "@/lib/prisma";
import { submitReadySwelloPost, type SwelloReadyPostResult } from "./ready-post";
import { SWELLO_PENDING_TRANSPORT } from "./transport-selection";
import { createNotification } from "@/lib/notification-service";
import type { Prisma } from "@prisma/client";
import { BOOSTED_PIPELINE_MIN_LEAD_MS } from "@/lib/scheduling/lead-time";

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
  status: "SCHEDULED",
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
    select: { id: true, userId: true, scheduledAt: true },
    orderBy: [{ updatedAt: "asc" }, { scheduledAt: "asc" }],
    take: limit,
  });

  const results: PendingDriveRetryResult[] = [];
  for (const row of rows) {
    const failLeadTime = async () => {
      const failed = await prisma.scheduledPost.updateMany({
        where: { id: row.id, userId: row.userId, scheduledAt: row.scheduledAt, ...RETRYABLE_PENDING },
        data: { status: "FAILED" },
      });
      if (failed.count !== 1) return;
      await prisma.postLog.create({ data: {
        scheduledPostId: row.id,
        level: "WARN",
        message: "Boosted posting still needs at least 3 hours of lead time. Pick a later time to retry this post.",
      } }).catch(() => undefined);
      await createNotification({
        userId: row.userId,
        type: "POST_FAILED",
        title: "Choose a later time for your Boosted post",
        body: "Boosted posting needs at least 3 hours of lead time. Open the post and pick a later time to retry it.",
        linkUrl: `/posts/${row.id}`,
        // Per slot: a later time that also runs out must notify again.
        dedupeKey: `swello-drive-lead-time:${row.id}:${row.scheduledAt.getTime()}`,
      }).catch(() => undefined);
    };
    if (row.scheduledAt.getTime() - Date.now() < BOOSTED_PIPELINE_MIN_LEAD_MS) {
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
      } else if (result.status === "REFUSED") {
        // The dispatcher already FAILED the destination, logged and notified;
        // the row leaves SCHEDULED, so this sweep never picks it again.
      } else if (result.status === "BLOCKED" || result.status === "DISABLED") {
        // Rotate a still-retryable refusal behind the rest of the bounded batch.
        await prisma.scheduledPost.updateMany({
          where: { id: row.id, status: "SCHEDULED", publishTransport: SWELLO_PENDING_TRANSPORT },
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
        where: { id: row.id, status: "SCHEDULED", publishTransport: SWELLO_PENDING_TRANSPORT },
        data: { updatedAt: new Date() },
      }).catch(() => undefined);
      results.push({ postId: row.id, result: { status: "ERROR" } });
    }
  }
  return results;
}
