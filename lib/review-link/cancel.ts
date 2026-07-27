/**
 * Cancel a link-sourced approval before it publishes — the undo half of the
 * 30-minute hold (`LINK_APPROVAL_PUBLISH_BUFFER_MS`).
 *
 * The hold is only meaningful if there is something to do DURING it. This is
 * that something: the brand can pull back a post an anonymous reviewer
 * approved, returning it to PENDING_APPROVAL so it can be reviewed properly.
 *
 * ORDER MATTERS, and it is DB-first. We claim the row back atomically BEFORE
 * touching Redis:
 *   1. compare-and-set SCHEDULED -> PENDING_APPROVAL on (id, status,
 *      publishJobId). If this matches 0 rows the post is no longer the one we
 *      read — already published, already cancelled, or re-approved — and we
 *      stop without touching the queue.
 *   2. only the CAS winner removes the BullMQ job.
 * Doing it the other way round (remove job, then update) would leave a window
 * where the job is gone but the row still says SCHEDULED — a post that never
 * publishes and never returns to the queue. Losing the race the DB-first way
 * is harmless: the worker's own guard no-ops on a row that is no longer
 * SCHEDULED with a matching publishJobId.
 *
 * IDEMPOTENT AND SAFE-IF-ALREADY-RAN by construction: the CAS is the guard for
 * both. A second cancel finds status PENDING_APPROVAL, matches 0 rows, and
 * reports ALREADY_CANCELLED. A cancel that arrives after the worker published
 * finds status PUBLISHING/PUBLISHED, matches 0 rows, and reports TOO_LATE —
 * it never tries to "un-publish" anything.
 */
import { prisma } from "@/lib/prisma";
import { postQueue } from "@/lib/queue";
import { REVIEW_DECIDED_VIA_PUBLIC_LINK } from "./constants";

export type CancelLinkApprovalResult =
  /** The post was pulled back to PENDING_APPROVAL and the job removed. */
  | { readonly ok: true; readonly outcome: "CANCELLED" }
  /** Nothing to cancel — already back in review (idempotent replay). */
  | { readonly ok: false; readonly outcome: "ALREADY_CANCELLED" }
  /** The worker already took it; publication cannot be undone. */
  | { readonly ok: false; readonly outcome: "TOO_LATE" }
  /** No such post, or its approval did not come from the public link. */
  | { readonly ok: false; readonly outcome: "NOT_LINK_APPROVED" };

/**
 * @param postId the post to pull back.
 * @returns a discriminated outcome; never throws for an expected race.
 */
export async function cancelLinkApproval(
  postId: string,
): Promise<CancelLinkApprovalResult> {
  const post = await prisma.scheduledPost.findUnique({
    where: { id: postId },
    select: {
      id: true,
      status: true,
      publishJobId: true,
      reviewDecidedVia: true,
    },
  });

  if (!post) return { ok: false, outcome: "NOT_LINK_APPROVED" };

  // Scope the undo to link-sourced approvals ONLY. An authenticated approval
  // has its own cancel/delete affordances and a known actor; this path exists
  // specifically to compensate for anonymity and must not become a second,
  // less-guarded way to unwind a normal brand decision.
  if (post.reviewDecidedVia !== REVIEW_DECIDED_VIA_PUBLIC_LINK) {
    return { ok: false, outcome: "NOT_LINK_APPROVED" };
  }

  if (post.status === "PENDING_APPROVAL") {
    return { ok: false, outcome: "ALREADY_CANCELLED" };
  }

  // Anything past SCHEDULED means the worker has it or it is already live.
  if (post.status !== "SCHEDULED" || post.publishJobId == null) {
    return { ok: false, outcome: "TOO_LATE" };
  }

  // (1) Atomic reclaim. Guarded on the EXACT publishJobId we read, so a
  // concurrent re-approve (which mints a NEW jobId) can never be clobbered by
  // this cancel.
  const claim = await prisma.scheduledPost.updateMany({
    where: {
      id: postId,
      status: "SCHEDULED",
      publishJobId: post.publishJobId,
    },
    data: {
      status: "PENDING_APPROVAL",
      publishJobId: null,
      // Clear the link-decision provenance: the decision has been undone, so
      // the post is genuinely pending again rather than "approved via link".
      reviewDecidedVia: null,
      reviewDecidedAt: null,
    },
  });

  if (claim.count === 0) {
    // Lost the race — re-read to report WHY rather than guessing.
    const fresh = await prisma.scheduledPost.findUnique({
      where: { id: postId },
      select: { status: true },
    });
    return fresh?.status === "PENDING_APPROVAL"
      ? { ok: false, outcome: "ALREADY_CANCELLED" }
      : { ok: false, outcome: "TOO_LATE" };
  }

  // (2) Winner only: drop the delayed job. Non-fatal — the row is already back
  // at PENDING_APPROVAL with publishJobId null, and the worker re-checks both
  // before publishing, so a job that survives a Redis blip is a no-op rather
  // than a rogue publish. `job.remove()` also throws for a job that has moved
  // to active; that is exactly the TOO_LATE case and the catch absorbs it.
  await prisma.postTarget.updateMany({
    where: { scheduledPostId: postId, status: "SCHEDULED" },
    data: { status: "PENDING_APPROVAL" },
  });

  try {
    const job = await postQueue.getJob(post.publishJobId);
    if (job) await job.remove();
  } catch (err) {
    console.warn(
      `[review-link] could not remove publish job for ${postId} (row already reclaimed):`,
      err,
    );
  }

  return { ok: true, outcome: "CANCELLED" };
}
