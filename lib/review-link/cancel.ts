import { isLegacyPublishTransport } from "@/lib/swello/publish-transport";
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
 *
 * ═══ ⛳ AND IT REFUNDS (MONEY, 2026-08-15) ═════════════════════════════════
 * Approving through the public link DEBITS the creator — `approveScheduledPost`
 * (lib/messaging/index.ts) routes the release through
 * `recordScheduledPostPublishable`, exactly like an authenticated approval.
 * Nothing on this path compensated for that, so the undo the 30-minute hold
 * exists to enable reversed the APPROVAL and silently kept the CHARGE: an
 * anonymous holder clicks approve, the creator pays, the brand pulls it back,
 * the post never publishes, and the money is gone. The party who spent it
 * cannot even be identified.
 *
 * THE REFUND IS PART OF THE SAME TRANSACTION AS THE RECLAIM, and that ordering
 * is the whole point. The two states this must never produce are:
 *   · reclaimed but NOT refunded — un-approved AND charged, the worst of both;
 *   · refunded but NOT reclaimed — free post, since the row would go on to
 *     publish on the job that is still in the queue.
 * A throw from either side unwinds both, and the caller is told
 * `REFUND_FAILED` rather than `CANCELLED` so nothing upstream reports an undo
 * that did not happen.
 *
 * ⛔ THE REFUNDABLE STATE IS EXACTLY THE STATE THE CAS RECLAIMS. Anything the
 * worker already took (`TOO_LATE`) is DELIVERED work, and giving credits back
 * for it would be a free premium post. That boundary needs no new check — the
 * CAS already is it, and the refund simply lives inside the winner's branch.
 */
import { prisma } from "@/lib/prisma";
import { postQueue } from "@/lib/queue";
import { createNotification } from "@/lib/notification-service";
import { refundCreditsInTx } from "@/lib/credits/refund";
import { CREDIT_TX_OPTIONS } from "@/lib/credits/tx";
import {
  premiumPostChargeState,
  SCHEDULED_POST_REF_TYPE,
} from "@/lib/scheduling/hooks";
import { REVIEW_DECIDED_VIA_PUBLIC_LINK } from "./constants";

export type CancelLinkApprovalResult =
  /** The post was pulled back to PENDING_APPROVAL and the job removed. */
  | { readonly ok: true; readonly outcome: "CANCELLED" }
  /** Nothing to cancel — already back in review (idempotent replay). */
  | { readonly ok: false; readonly outcome: "ALREADY_CANCELLED" }
  /** The worker already took it; publication cannot be undone. */
  | { readonly ok: false; readonly outcome: "TOO_LATE" }
  /** No such post, or its approval did not come from the public link. */
  | { readonly ok: false; readonly outcome: "NOT_LINK_APPROVED" }
  /** The reclaim was sound but the give-back was not, so NEITHER committed.
   *  The post is still SCHEDULED and still charged — consistent, and safe to
   *  retry. Deliberately `ok: false`: an undo that did not refund must never be
   *  reported as an undo that worked. */
  | { readonly ok: false; readonly outcome: "REFUND_FAILED" };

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
      // Whose credits the approval spent — the refund is posted against the
      // post's OWNER, never the caller (the brand route's caller is a
      // different user entirely).
      userId: true,
      status: true,
      publishTransport: true,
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

  if (!isLegacyPublishTransport(post)) return { ok: false, outcome: "TOO_LATE" };

  // Anything past SCHEDULED means the worker has it or it is already live.
  if (post.status !== "SCHEDULED" || post.publishJobId == null) {
    return { ok: false, outcome: "TOO_LATE" };
  }

  // (1) Atomic reclaim, AND the give-back, in ONE transaction — see the header.
  // The CAS is guarded on the EXACT publishJobId we read, so a concurrent
  // re-approve (which mints a NEW jobId) can never be clobbered by this cancel.
  let claim: {
    count: number;
    /** Credits actually handed back, 0 when there was nothing to give back. */
    refundedCredits: number;
    /** The charge CYCLE this undo belongs to — the notification's dedupe scope. */
    chargeKey: string | null;
  };
  try {
    claim = await prisma.$transaction(async (tx) => {
      let refundedCredits = 0;
      let chargeKey: string | null = null;
      const reclaimed = await tx.scheduledPost.updateMany({
        where: {
          id: postId,
          publishTransport: null,
          status: "SCHEDULED",
          publishJobId: post.publishJobId,
        },
        data: {
          status: "PENDING_APPROVAL",
          publishJobId: null,
          // Clear the link-decision provenance: the decision has been undone,
          // so the post is genuinely pending again rather than "approved via
          // link".
          reviewDecidedVia: null,
          reviewDecidedAt: null,
        },
      });

      // ⛳ ONLY THE CAS WINNER GIVES THE CREDITS BACK. A loser that refunded
      // anyway would double-refund with whoever won.
      if (reclaimed.count > 0) {
        // `premiumPostChargeState` answers "has this post NET paid" (Σ DEBIT −
        // Σ REFUND over the `(SCHEDULED_POST, postId)` reference) AND hands
        // back the key that charge went under — read in the SAME transaction as
        // the reclaim, so what was charged and what is given back are one
        // snapshot. `paid: false` covers both a free-rail post and a
        // trial-funded creator the credit system never meters; refunding either
        // would mint credits from nothing.
        const { paid, idempotencyKey } = await premiumPostChargeState(
          post.userId,
          postId,
          tx,
        );
        chargeKey = idempotencyKey;
        if (paid) {
          const given = await refundCreditsInTx(tx, {
            userId: post.userId,
            refType: SCHEDULED_POST_REF_TYPE,
            refId: postId,
            // The house convention, same shape as
            // `${key}:unplaceable-refund` (lib/scheduling/hooks.ts) and
            // `${key}:tutorial-cleanup-refund` (app/api/tutorial/cleanup):
            // distinct from the DEBIT's key (claimed on the ledger forever) but
            // still a PURE FUNCTION OF THE LEDGER. A retry collapses to one
            // refund, while a post that was charged → refunded → re-approved
            // gets a genuinely new key (`…@r<refunded>`) and so a genuinely new
            // give-back, instead of replay-acking the first one and leaving the
            // second cycle paid-for-nothing.
            idempotencyKey: `${idempotencyKey}:link-approval-undo-refund`,
            memo:
              "Refund: public-link approval undone before publish " +
              "(post returned to PENDING_APPROVAL)",
          });
          // What the creator is actually owed back, read from the ledger's own
          // answer rather than re-derived from the price — a duplicate replay
          // reports the FIRST give-back's amount, which is the true one.
          if (given.ok) refundedCredits = given.refundedCredits;
        }
      }

      return { count: reclaimed.count, refundedCredits, chargeKey };
    }, CREDIT_TX_OPTIONS);
  } catch (err) {
    // NEITHER half committed — the row is still SCHEDULED with its job, still
    // charged. Consistent and retryable, but NOT an undo, so it must not be
    // reported as one.
    console.error(
      `[review-link] undo of ${postId} rolled back: the approval could be ` +
        `reversed but the credits could not be refunded, so neither happened. ` +
        `The post is still SCHEDULED and still charged; retry the cancel.`,
      err,
    );
    return { ok: false, outcome: "REFUND_FAILED" };
  }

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
    where: { scheduledPostId: postId, status: "SCHEDULED", scheduledPost: { publishTransport: null } },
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

  // ═══ AND THE PERSON WHOSE MONEY MOVED IS TOLD ════════════════════════════
  // The refund above landed on the POST'S OWNER, who is not necessarily the
  // caller (the brand route's caller is a different user entirely) and who was
  // never told the money left in the first place — the approval that spent it
  // was made by an anonymous link holder. A give-back nobody is told about is
  // indistinguishable from no give-back at all.
  //
  // ONE `.catch()`-wrapped call AFTER the reclaim committed, exactly like
  // `refundLateEditRequest` → `notifyCreatorRequestCancelled`: a notification
  // failure must never be able to fail, or appear to fail, a refund.
  // `createNotification` writes the bell row AND sends the branded email in the
  // same call (`skipEmail` deliberately OFF).
  //
  // ⚠️ THE KEY CARRIES THE CHARGE CYCLE, NOT JUST THE POST. `cancel.ts` exists
  // precisely so a post can be re-approved and undone AGAIN, and each cycle is
  // a separate refund the creator must hear about. `chargeKey` is
  // `premiumPostChargeState`'s ledger-derived key, which gains a `@r<refunded>`
  // suffix on every completed charge→refund cycle, so it is exactly one key per
  // give-back while a plain retry still collapses to one message.
  if (claim.refundedCredits > 0) {
    createNotification({
      userId: post.userId,
      type: "CREDITS_REFUNDED",
      title: "Credits returned: an approval was undone",
      body:
        `${claim.refundedCredits} credit${claim.refundedCredits === 1 ? "" : "s"} went back to ` +
        `your balance. This post was approved through its public review link and then pulled ` +
        `back before it published, so the credits that approval spent have been returned.`,
      linkUrl: `/posts/${postId}`,
      dedupeKey: `review-link-undo-refund:${postId}:${claim.chargeKey ?? "unknown"}`,
    }).catch(() => undefined);
  }

  return { ok: true, outcome: "CANCELLED" };
}
