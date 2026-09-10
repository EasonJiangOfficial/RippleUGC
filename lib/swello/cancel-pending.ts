import { prisma } from "@/lib/prisma";
import { refundableCredits, refundCreditsInTx } from "@/lib/credits/refund";
import type { PrismaTx } from "@/lib/credits/tx";
import { hasOpenPaidEditRequest, isOutAtEditor, EDIT_HOLD_REQUEST_SELECT } from "@/lib/posts/editor-hold";
import { SWELLO_PENDING_TRANSPORT } from "./transport-selection";

export type CancelPendingBlockedReason =
  | "NOT_FOUND"
  | "NOT_PENDING"
  | "OPERATIONS_EXIST"
  | "EDITOR_ACTIVE"
  | "STATE_CHANGED"
  | "HAS_FOOTAGE";

export type CancelPendingSwelloResult =
  | { status: "CANCELLED"; duplicate: boolean; refundedCredits: number }
  | { status: "BLOCKED"; reason: CancelPendingBlockedReason };

/** The refType every scheduled-post charge and give-back is posted against.
 *  Restated here rather than imported: lib/scheduling/hooks.ts pulls in the
 *  whole scheduling graph, and this module is also read by a plain Node
 *  script. The value is pinned by a test against `SCHEDULED_POST_REF_TYPE`. */
export const SCHEDULED_POST_REFUND_REF_TYPE = "SCHEDULED_POST";

/**
 * ⛳ THE ONE PLACE THE CANCEL-REFUND IDEMPOTENCY KEY IS SPELLED.
 *
 * This used to be an inline template literal inside the transaction below. It
 * is now shared because the STRANDED-ROW SWEEP must be able to ask "did an
 * earlier, half-finished run already give this post its money back?" WITHOUT
 * writing anything — and a survey that re-derived the key by hand would be one
 * typo away from telling an operator a refund is owed that has already been
 * paid. One key, one spelling, both readers.
 *
 * ⚠️ IT IS A PURE FUNCTION OF THE POST ID, and it must stay one. That is what
 * makes cancellation idempotent across process crashes: the second run derives
 * the identical key, `refundCreditsInTx` guard 1 acks it, and no second REFUND
 * entry is posted.
 */
export function pendingSwelloCancelRefundKey(scheduledPostId: string): string {
  return `swello:pending-cancel:${scheduledPostId}`;
}

/** The `where` that defines "stranded on the pending marker". Shared by the
 *  sweep's count/age mode and its per-row survey so the two can never disagree
 *  about the population. */
export const STRANDED_SWELLO_PENDING_WHERE = { publishTransport: SWELLO_PENDING_TRANSPORT } as const;

/** Every field the cancellation decision reads, and nothing else. Both readers
 *  below project exactly this, so the survey's answer is the mutation's answer
 *  computed over the same inputs rather than a second implementation of the
 *  same rules. */
export interface PendingCancellationSnapshot {
  post: {
    id: string;
    userId: string;
    status: string;
    publishTransport: string | null;
    publishJobId: string | null;
    publishHandoff: string | null;
    videoId: string | null;
    editedVideoId?: string | null;
    creativePhase?: string | null;
    editClaimDueAt?: Date | null;
    editDeliveryDueAt?: Date | null;
  };
  editAssetCount: number;
  operationCount: number;
  targets: ReadonlyArray<{
    status: string;
    providerPostId: string | null;
    platformPostId: string | null;
    publishedAt: Date | null;
  }>;
  editRequests: ReadonlyArray<{ id?: string | null; status?: string | null }>;
}

export type PendingCancellationDecision =
  | { action: "CANCEL"; targetsToCancel: number }
  /** Already CANCELLED by an earlier run (or by the creator). Cancelling again
   *  is a no-op, and asking for the refund again is the idempotent replay. */
  | { action: "ALREADY_CANCELLED" }
  | { action: "BLOCKED"; reason: CancelPendingBlockedReason };

/**
 * ⛳ THE WHOLE RULING, AS A PURE FUNCTION.
 *
 * Extracted from the transaction below (2026-09-10) so the stranded-row sweep's
 * DRY RUN predicts what the apply will actually do instead of restating the
 * rules in a second place. The mutation feeds it a LOCKED read; the survey
 * feeds it an unlocked one. Same rules, same order, same answers — the only
 * difference is whether the rows are pinned while the question is asked, and
 * that difference is exactly the one the survey is allowed to have.
 *
 * ⚠️ THE ORDER OF THESE CHECKS IS BEHAVIOUR, NOT STYLE. `OPERATIONS_EXIST`
 * outranks the CANCELLED short-circuit, so a post that somehow reached the
 * provider is reported as untouchable rather than as "already done"; and the
 * footage check outranks both, so an `emptyOnly` caller is refused on a row
 * that gained an upload after its route read it.
 */
export function decidePendingSwelloCancellation(
  snapshot: PendingCancellationSnapshot,
  options: { userId: string; emptyOnly?: boolean },
): PendingCancellationDecision {
  const { post } = snapshot;
  if (post.userId !== options.userId) return { action: "BLOCKED", reason: "NOT_FOUND" };
  if (post.publishTransport !== SWELLO_PENDING_TRANSPORT || post.publishJobId || post.publishHandoff) {
    return { action: "BLOCKED", reason: "NOT_PENDING" };
  }
  // Attachment writers take the same parent lock the mutation holds. A route's
  // initial read cannot authorize an empty-only cancellation after a concurrent
  // upload, so the question is re-asked here.
  if (options.emptyOnly && (post.videoId || snapshot.editAssetCount > 0)) {
    return { action: "BLOCKED", reason: "HAS_FOOTAGE" };
  }
  if (snapshot.operationCount > 0) return { action: "BLOCKED", reason: "OPERATIONS_EXIST" };
  if (post.status === "CANCELLED") return { action: "ALREADY_CANCELLED" };
  if (post.status !== "SCHEDULED") return { action: "BLOCKED", reason: "STATE_CHANGED" };
  if (
    snapshot.targets.some(
      target =>
        target.status !== "SCHEDULED" || target.providerPostId || target.platformPostId || target.publishedAt,
    )
  ) {
    return { action: "BLOCKED", reason: "STATE_CHANGED" };
  }
  const editing = { ...post, plannedEditRequests: snapshot.editRequests };
  if (isOutAtEditor(editing) || hasOpenPaidEditRequest(editing)) {
    return { action: "BLOCKED", reason: "EDITOR_ACTIVE" };
  }
  return { action: "CANCEL", targetsToCancel: snapshot.targets.length };
}

/** Local-only cancellation of selected posts that never obtained a journal.
 * No provider call and no release to legacy transport, even while disabled. */
export async function cancelPendingSwelloPost(input: { userId: string; scheduledPostId: string; emptyOnly?: boolean }): Promise<CancelPendingSwelloResult> {
  return prisma.$transaction(async tx => {
    const initial = await tx.scheduledPost.findUnique({ where: { id: input.scheduledPostId }, select: { userId: true, campaignId: true } });
    if (!initial || initial.userId !== input.userId) return { status: "BLOCKED", reason: "NOT_FOUND" };
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${input.userId} FOR UPDATE`;
    if (initial.campaignId) await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${initial.campaignId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${input.scheduledPostId} FOR UPDATE`;
    const post = await tx.scheduledPost.findUnique({ where: { id: input.scheduledPostId } });
    if (!post || post.userId !== input.userId || post.campaignId !== initial.campaignId) return { status: "BLOCKED", reason: "STATE_CHANGED" };
    // The lock is held from here on, so every remaining read is of the pinned row.
    await tx.$queryRaw`SELECT id FROM "PostTarget" WHERE "scheduledPostId"=${post.id} ORDER BY id FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "EditRequest" WHERE "scheduledPostId"=${post.id} ORDER BY id FOR UPDATE`;
    const decision = decidePendingSwelloCancellation(
      {
        post,
        editAssetCount: input.emptyOnly && !post.videoId
          ? await tx.postEditAsset.count({ where: { scheduledPostId: post.id } })
          : 0,
        operationCount: await tx.swelloOperation.count({ where: { scheduledPostId: post.id } }),
        targets: await tx.postTarget.findMany({ where: { scheduledPostId: post.id }, select: { status: true, providerPostId: true, platformPostId: true, publishedAt: true } }),
        editRequests: await tx.editRequest.findMany({ where: { scheduledPostId: post.id }, select: EDIT_HOLD_REQUEST_SELECT }),
      },
      input,
    );
    if (decision.action === "BLOCKED") return { status: "BLOCKED", reason: decision.reason };
    if (decision.action === "ALREADY_CANCELLED") return { status: "CANCELLED", duplicate: true, refundedCredits: 0 };
    // The lock excludes authorization and the empty journal proves no remote
    // attempt. NULL is private to this transaction solely for the legacy refund
    // guard; rollback restores pending, commit keeps pending with CANCELLED.
    await tx.scheduledPost.update({ where: { id: post.id }, data: { status: "CANCELLED", publishTransport: null } });
    const refund = await refundCreditsInTx(tx, { userId: input.userId, refType: SCHEDULED_POST_REFUND_REF_TYPE, refId: post.id, idempotencyKey: pendingSwelloCancelRefundKey(post.id), memo: "Cancelled before Swello authorization" });
    await tx.postTarget.updateMany({ where: { scheduledPostId: post.id }, data: { status: "CANCELLED" } });
    await tx.scheduledPost.update({ where: { id: post.id }, data: { publishTransport: SWELLO_PENDING_TRANSPORT } });
    return { status: "CANCELLED", duplicate: false, refundedCredits: refund.ok ? refund.refundedCredits : 0 };
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// THE STRANDED-ROW SURVEY (read-only). Owner ruling 2026-09-10: stranded
// SWELLO_PENDING posts are CANCELLED AND REFUNDED. This half exists so the
// operator can read what that will do before it happens.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * What the refund half will do for one post, DERIVED FROM THE LEDGER.
 *
 * ⛔ NEVER COMPUTED FROM A PRICE. A stranded row's charge is not uniform:
 * `createScheduledPostRow` (lib/scheduling/create.ts) defers the creation debit
 * for a row that took the Swello transport under explicit account-default
 * consent, and charges one that did not. Some of these posts owe money back and
 * some owe nothing, and the only thing that knows which is the CreditLedger.
 * Inventing a refund from `PREMIUM_POST × platforms` would mint credits for the
 * rows that were never billed.
 */
export type StrandedRefundPreview =
  /** Guard 1 in `refundCreditsInTx`: the key is already claimed, so an apply
   *  replays it and posts nothing. This is what a resumed run sees. */
  | { kind: "ALREADY_REFUNDED"; credits: number; chargedCredits: number; alreadyRefundedCredits: number }
  /** Nothing was ever debited against this post — a deferred-charge row. */
  | { kind: "NEVER_CHARGED"; chargedCredits: 0; alreadyRefundedCredits: number }
  /** Charged, but the whole charge has already been given back by some OTHER
   *  path (an unplaceable refund, a support adjustment). Nothing left to owe. */
  | { kind: "FULLY_REFUNDED_ELSEWHERE"; chargedCredits: number; alreadyRefundedCredits: number }
  | { kind: "REFUND"; credits: number; chargedCredits: number; alreadyRefundedCredits: number };

export interface StrandedRowSurvey {
  postId: string;
  userId: string;
  scheduledAt: Date;
  createdAt: Date;
  status: string;
  targetCount: number;
  decision: PendingCancellationDecision;
  refund: StrandedRefundPreview;
  /** One sentence an operator (or a support person) can read. */
  why: string;
}

/**
 * Read one stranded post and say what the sweep would do to it. NO WRITES, and
 * no row locks: this is the surveying half, and it runs over the whole
 * population. It answers with the SAME `decidePendingSwelloCancellation` the
 * mutation uses, so a disagreement between this and the apply can only come
 * from a concurrent change between the two reads — which is why the apply
 * re-decides under its own lock and is allowed to report BLOCKED anyway.
 */
export async function surveyStrandedSwelloPost(
  db: PrismaTx,
  scheduledPostId: string,
): Promise<StrandedRowSurvey | null> {
  const post = await db.scheduledPost.findUnique({ where: { id: scheduledPostId } });
  if (!post) return null;
  const [operationCount, targets, editRequests, editAssetCount] = await Promise.all([
    db.swelloOperation.count({ where: { scheduledPostId: post.id } }),
    db.postTarget.findMany({ where: { scheduledPostId: post.id }, select: { status: true, providerPostId: true, platformPostId: true, publishedAt: true } }),
    db.editRequest.findMany({ where: { scheduledPostId: post.id }, select: EDIT_HOLD_REQUEST_SELECT }),
    db.postEditAsset.count({ where: { scheduledPostId: post.id } }),
  ]);
  const decision = decidePendingSwelloCancellation(
    { post, editAssetCount, operationCount, targets, editRequests },
    // ⛳ NOT `emptyOnly`. The owner ruling is "cancel and refund the stranded
    // rows", not "cancel the empty ones" — a row with footage is exactly the
    // creator who loses the most, and refusing it would leave them stranded
    // AND out of pocket. `emptyOnly` is the interactive route's concern.
    { userId: post.userId },
  );
  const refund = await previewStrandedRefund(db, post.userId, post.id);
  return {
    postId: post.id,
    userId: post.userId,
    scheduledAt: post.scheduledAt,
    createdAt: post.createdAt,
    status: post.status,
    targetCount: targets.length,
    decision,
    refund,
    why: explainStrandedRow(decision, refund),
  };
}

/** The refund half of the survey, read straight off the ledger in the same
 *  order `refundCreditsInTx` reads it: the idempotency key FIRST (guard 1),
 *  then the per-reference bound (guard 2). */
export async function previewStrandedRefund(
  db: PrismaTx,
  userId: string,
  scheduledPostId: string,
): Promise<StrandedRefundPreview> {
  const account = await db.creditAccount.findUnique({ where: { userId } });
  // No account ⇒ nothing was ever charged. This is the normal, correct answer
  // for a creator on a plan the credit system does not meter, and it is the
  // same conclusion `refundCreditsInTx` reaches.
  if (!account) return { kind: "NEVER_CHARGED", chargedCredits: 0, alreadyRefundedCredits: 0 };
  const bound = await refundableCredits(db, account.id, SCHEDULED_POST_REFUND_REF_TYPE, scheduledPostId);
  const existing = await db.creditLedgerEntry.findUnique({
    where: { idempotencyKey: pendingSwelloCancelRefundKey(scheduledPostId) },
  });
  if (existing && existing.creditAccountId === account.id) {
    return {
      kind: "ALREADY_REFUNDED",
      // `.toNumber()`: the column is `Decimal` (per-platform pricing, 2026-08-12).
      credits: existing.amountCredits.toNumber(),
      chargedCredits: bound.chargedCredits,
      alreadyRefundedCredits: bound.alreadyRefundedCredits,
    };
  }
  if (bound.chargedCredits === 0) {
    return { kind: "NEVER_CHARGED", chargedCredits: 0, alreadyRefundedCredits: bound.alreadyRefundedCredits };
  }
  if (bound.refundableCredits === 0) {
    return {
      kind: "FULLY_REFUNDED_ELSEWHERE",
      chargedCredits: bound.chargedCredits,
      alreadyRefundedCredits: bound.alreadyRefundedCredits,
    };
  }
  return {
    kind: "REFUND",
    credits: bound.refundableCredits,
    chargedCredits: bound.chargedCredits,
    alreadyRefundedCredits: bound.alreadyRefundedCredits,
  };
}

/**
 * The sentence a support person reads. Kept beside the two things it describes
 * so it cannot drift from either.
 *
 * ⚠️ THE MONEY CLAUSE IS A FUNCTION OF THE ACTION, NOT OF THE LEDGER ALONE.
 * The first draft phrased it from the refund preview by itself, and printed
 * "refund 1 credit(s) of the 1 charged" for a row under the report heading
 * "ALREADY CANCELLED ... NOT REFUNDED" — a support person reading that line
 * would have promised a creator a refund this tool never posts. What is OWED
 * and what WILL MOVE are two different facts and they are now written as two
 * different sentences.
 */
export function explainStrandedRow(
  decision: PendingCancellationDecision,
  refund: StrandedRefundPreview,
): string {
  const owed = refund.kind === "REFUND" ? refund.credits : 0;
  switch (decision.action) {
    case "CANCEL":
      return (
        `cancel the post and its ${decision.targetsToCancel} target(s); ` +
        (owed > 0
          ? `refund ${owed} credit(s) of the ${refund.chargedCredits} charged`
          : refund.kind === "ALREADY_REFUNDED"
            ? `no refund — ${refund.credits} credit(s) were already given back under this tool's own key`
            : refund.kind === "NEVER_CHARGED"
              ? "no refund — this post was never charged (the Swello transport deferred its creation debit)"
              : `no refund — all ${refund.chargedCredits} charged credit(s) were already refunded by another path`)
      );
    case "ALREADY_CANCELLED":
      return owed > 0
        ? `ALREADY CANCELLED by some other path, which did NOT give the money back — ` +
            `${owed} credit(s) of the ${refund.chargedCredits} charged are still outstanding, and ` +
            `THIS TOOL WILL NOT REFUND THEM (it cannot see why that path withheld them). Owner decision needed.`
        : refund.kind === "ALREADY_REFUNDED"
          ? `already cancelled AND refunded (${refund.credits} credit(s)) — nothing left to do`
          : "already cancelled, and nothing was owed — nothing left to do";
    case "BLOCKED":
      return (
        `NOT TOUCHED (${decision.reason}) — ${blockedExplanation(decision.reason)}. ` +
        `NO MONEY MOVES` +
        (owed > 0 ? `; ${owed} credit(s) stay charged` : "")
      );
  }
}

function blockedExplanation(reason: CancelPendingBlockedReason): string {
  switch (reason) {
    case "NOT_FOUND":
      return "the post does not belong to the creator it was read for";
    case "NOT_PENDING":
      return "it is no longer on the SWELLO_PENDING marker, or it has a publish job / hand-off";
    case "OPERATIONS_EXIST":
      return "a Swello operation exists for it, so it may have reached the provider — cancel it there first";
    case "EDITOR_ACTIVE":
      return "an editor is holding it (out at the editor, or an open paid edit request)";
    case "STATE_CHANGED":
      return "its status or one of its targets moved past SCHEDULED";
    case "HAS_FOOTAGE":
      return "footage was attached after the caller's read";
  }
}
