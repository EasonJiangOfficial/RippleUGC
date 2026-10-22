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
 * ⛔ BOOSTED POSTING HAS ENDED (owner 2026-10-21). Three consequences here:
 *  · No refund (owner: "Editing only, no refund").
 *  · A Swello operation journal no longer blocks the close-out by itself.
 *    Swello is gone and no sweep reads the journal, so the row could
 *    otherwise never leave the planner. Closing it locally sends nothing.
 *  · EXCEPT a schedule Swello may still publish. There is no remote cancel
 *    any more, so a local CANCELLED would hide a post that still goes out.
 *    Same rule as the retirement migration's AT SWELLO and runbook §1 query 7:
 *    a SCHEDULE or PATCH, not posted, not refused, whose remote status is
 *    non-terminal (whatever remoteScheduledFor says, review F2), or that was
 *    never observed and is still in the future. A confirmed CANCEL clears only
 *    the schedule of its OWN account mapping made before it (review F4):
 *    operations are per account, so one account's cancel never hides another's. */
const LIVE_REMOTE_STATUSES = ["scheduled", "queued", "assigned", "in progress"];
const liveSwelloScheduleWhere = (scheduledPostId: string, now: Date) => ({
  scheduledPostId,
  action: { in: ["SCHEDULE", "PATCH"] },
  remotePostedAt: null,
  state: { notIn: ["REFUSED", "CANCEL_CONFIRMED"] },
  OR: [{ remoteStatus: { in: LIVE_REMOTE_STATUSES } }, { remoteStatus: null, remoteScheduledFor: { gt: now } }],
}) satisfies Prisma.SwelloOperationWhereInput;
async function hasLiveSwelloSchedule(tx: Prisma.TransactionClient, scheduledPostId: string): Promise<boolean> {
  const live = await tx.swelloOperation.findMany({ where: liveSwelloScheduleWhere(scheduledPostId, new Date()), select: { accountMappingId: true, createdAt: true } });
  if (!live.length) return false;
  const cancels = await tx.swelloOperation.findMany({ where: { scheduledPostId, action: "CANCEL", state: "CANCEL_CONFIRMED" }, select: { accountMappingId: true, createdAt: true } });
  return live.some(op => !cancels.some(c => c.accountMappingId === op.accountMappingId && c.createdAt >= op.createdAt));
}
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
    if (await hasLiveSwelloSchedule(tx, post.id)) return { status: "BLOCKED", reason: "OPERATIONS_EXIST" };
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
