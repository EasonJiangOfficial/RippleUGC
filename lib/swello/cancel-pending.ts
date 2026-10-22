import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { hasOpenPaidEditRequest, isOutAtEditor, EDIT_HOLD_REQUEST_SELECT } from "@/lib/posts/editor-hold";
import { SWELLO_PENDING_TRANSPORT } from "./transport-selection";

export type CancelPendingSwelloResult =
  | { status: "CANCELLED"; duplicate: boolean; refundedCredits: number }
  | { status: "BLOCKED"; reason: "NOT_FOUND" | "NOT_PENDING" | "OPERATIONS_EXIST" | "EDITOR_ACTIVE" | "STATE_CHANGED" | "HAS_FOOTAGE" };

/** Statuses a never-sent selected post can be cancelled from: scheduled, held
 * for approval (it is scheduled with Swello while held), FAILED because it
 * never reached Swello in time (B6: "2099 format" could not be cancelled), or
 * REJECTED by a reviewer. */
const CANCELLABLE = new Set(["SCHEDULED", "PENDING_APPROVAL", "FAILED", "REJECTED"]);

/** Local-only close-out of a never-sent Boosted post. No provider call and no
 * release to legacy transport: the row keeps SWELLO_PENDING, so nothing can
 * ever send it to the creator's own accounts.
 *
 * ⛔ BOOSTED POSTING HAS ENDED (owner 2026-10-21). Two consequences here:
 *  · No refund (owner: "Editing only, no refund").
 *  · A Swello operation journal no longer blocks the close-out by itself.
 *    Swello is gone and no sweep reads the journal, so the row could
 *    otherwise never leave the planner. Closing it locally sends nothing.
 *  · EXCEPT a schedule Swello may still publish: a SCHEDULE or PATCH that
 *    is still in the future, not posted, not refused, with no confirmed
 *    CANCEL. There is no remote cancel any more, so a local CANCELLED would
 *    hide a post that still goes out. Same rule as runbook §1 query 7. */
const LIVE_SWELLO_SCHEDULE_WHERE = (scheduledPostId: string, now: Date) => ({
  scheduledPostId,
  action: { in: ["SCHEDULE", "PATCH"] },
  remoteScheduledFor: { gt: now },
  remotePostedAt: null,
  state: { notIn: ["REFUSED", "CANCEL_CONFIRMED"] },
}) satisfies Prisma.SwelloOperationWhereInput;
export async function cancelPendingSwelloPost(input: { userId: string; scheduledPostId: string; emptyOnly?: boolean }): Promise<CancelPendingSwelloResult> {
  return prisma.$transaction(async tx => {
    const initial = await tx.scheduledPost.findUnique({ where: { id: input.scheduledPostId }, select: { userId: true, campaignId: true } });
    if (!initial || initial.userId !== input.userId) return { status: "BLOCKED", reason: "NOT_FOUND" };
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${input.userId} FOR UPDATE`;
    if (initial.campaignId) await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${initial.campaignId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${input.scheduledPostId} FOR UPDATE`;
    const post = await tx.scheduledPost.findUnique({ where: { id: input.scheduledPostId } });
    if (!post || post.userId !== input.userId || post.campaignId !== initial.campaignId) return { status: "BLOCKED", reason: "STATE_CHANGED" };
    if (post.publishTransport !== SWELLO_PENDING_TRANSPORT || post.publishJobId || post.publishHandoff) return { status: "BLOCKED", reason: "NOT_PENDING" };
    // Attachment writers take this same parent lock. The route's initial read
    // cannot authorize an empty-only cancellation after a concurrent upload.
    if (input.emptyOnly && (post.videoId || await tx.postEditAsset.count({ where: { scheduledPostId: post.id } }) > 0)) {
      return { status: "BLOCKED", reason: "HAS_FOOTAGE" };
    }
    if (
      await tx.swelloOperation.count({ where: LIVE_SWELLO_SCHEDULE_WHERE(post.id, new Date()) }) &&
      !(await tx.swelloOperation.count({ where: { scheduledPostId: post.id, action: "CANCEL", state: "CANCEL_CONFIRMED" } }))
    ) return { status: "BLOCKED", reason: "OPERATIONS_EXIST" };
    if (post.status === "CANCELLED") return { status: "CANCELLED", duplicate: true, refundedCredits: 0 };
    if (!CANCELLABLE.has(post.status)) return { status: "BLOCKED", reason: "STATE_CHANGED" };
    await tx.$queryRaw`SELECT id FROM "PostTarget" WHERE "scheduledPostId"=${post.id} ORDER BY id FOR UPDATE`;
    const targets = await tx.postTarget.findMany({ where: { scheduledPostId: post.id }, select: { status: true, providerPostId: true, platformPostId: true, publishedAt: true } });
    if (targets.some(target => !CANCELLABLE.has(target.status) || target.providerPostId || target.platformPostId || target.publishedAt)) return { status: "BLOCKED", reason: "STATE_CHANGED" };
    await tx.$queryRaw`SELECT id FROM "EditRequest" WHERE "scheduledPostId"=${post.id} ORDER BY id FOR UPDATE`;
    const requests = await tx.editRequest.findMany({ where: { scheduledPostId: post.id }, select: EDIT_HOLD_REQUEST_SELECT });
    const batchEditRequest = post.batchEditRequestId
      ? await tx.editRequest.findUnique({ where: { id: post.batchEditRequestId }, select: EDIT_HOLD_REQUEST_SELECT })
      : null;
    const editing = { ...post, plannedEditRequests: requests, batchEditRequest };
    if (isOutAtEditor(editing) || hasOpenPaidEditRequest(editing)) return { status: "BLOCKED", reason: "EDITOR_ACTIVE" };
    await tx.scheduledPost.update({ where: { id: post.id }, data: { status: "CANCELLED" } });
    await tx.postTarget.updateMany({ where: { scheduledPostId: post.id }, data: { status: "CANCELLED" } });
    return { status: "CANCELLED", duplicate: false, refundedCredits: 0 };
  });
}
