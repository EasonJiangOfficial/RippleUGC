/**
 * The approval deadline for a HELD Boosted post that is already scheduled with
 * Swello (spec §2.3/§2.4, owner 2026-10-16).
 *
 * Owner: *"Even without approval, it should still schedule it with Swello, and
 * then, obviously, if it's not approved, don't post it. That should be the
 * gate."* So a held post goes to Swello at save time, and approval only flips
 * the Ripple row. If nobody approves it before Swello's lock window opens, the
 * post would go out unapproved, so it is cancelled at Swello first.
 *
 *   deadline = earliest jittered Swello time of the live group − 3h
 *              (owner 2026-10-17: "if permission is not giving until 3 hours
 *              before posting time then u can cancel swello". Swello locks 2h
 *              before its JITTERED time, so a full hour is left for the
 *              2-minute sweep to cancel)
 *
 * After the deadline:
 *   - the sweep below cancels the group at Swello (cancelSwelloGroupAndRefund),
 *     the credits come back, and the creator is told once. The post STAYS held
 *     (PENDING_APPROVAL) and off the schedule;
 *   - an approval is refused with BOOSTED_APPROVAL_TOO_LATE;
 *   - a reschedule (>= 3h ahead) re-schedules it with Swello as a new revision
 *     (editRemoteSwelloPost → retireDeadSwelloGroupInTx refund-then-recharge),
 *     and it stays held.
 *
 * Runs inside the existing 2-minute pending sweep (retry-pending-drive.ts).
 */
import type { SwelloOperation } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { createNotification } from "@/lib/notification-service";
import { cancelSwelloGroupAndRefund } from "./remote-cancellation";
import { APPROVAL_DEADLINE_LEAD_MS, SWELLO_MAX_JITTER_MS } from "@/lib/scheduling/lead-time";
import { currentSwelloScheduleGroup, isDeadSwelloSchedule, isParkedSwelloEdit, isResendableSwelloCancel, isTiedToSwelloSchedule, SWELLO_PARKED_EDIT_CODES } from "./errors";

// Both live in the Prisma-free lead-time module so the planner chip uses the same numbers.
export { APPROVAL_DEADLINE_LEAD_MS, SWELLO_MAX_JITTER_MS };
/** The sweep cancels only this long after the deadline. Every approval checks
 * the deadline inside a transaction that times out far sooner, so an approval
 * that passed its check always commits before the sweep re-reads the row. */
export const APPROVAL_DEADLINE_SWEEP_GRACE_MS = 60_000;
/** A Change Time journalled this long ago and never claimed was never sent:
 * its request died between the journal row and the claim (seconds apart). */
export const UNSENT_EDIT_GRACE_MS = 60_000;
export const BOOSTED_APPROVAL_TOO_LATE = "BOOSTED_APPROVAL_TOO_LATE";
export const BOOSTED_APPROVAL_TOO_LATE_COPY = "Approval came after the deadline, so this post was taken off the schedule. Pick a new time.";

export type ApprovalDeadlineOp = Pick<SwelloOperation, "id" | "action" | "state" | "revision" | "accountMappingId" | "remoteContentId" | "remotePostId" | "receiptObservedAt" | "receiptConfirmedAt" | "requestBody" | "remoteScheduledFor" | "refusalCode" | "leaseExpiresAt" | "remoteStatus">;
export const APPROVAL_DEADLINE_OP_SELECT = {
  id: true, action: true, state: true, revision: true, accountMappingId: true, remoteContentId: true, remotePostId: true,
  receiptObservedAt: true, receiptConfirmedAt: true, requestBody: true, remoteScheduledFor: true, refusalCode: true, leaseExpiresAt: true, remoteStatus: true,
} as const;

// Parked 429/503 edits live in ./errors so the views path can read them light.
export { SWELLO_PARKED_EDIT_CODES, isParkedSwelloEdit } from "./errors";
type EditFacts = { action: string; state: string; refusalCode?: string | null; leaseExpiresAt?: Date | null };
/** A PATCH Swello may still apply: not yet sent, in flight, unconfirmed, or parked. */
export function isPendingSwelloEdit(op: EditFacts): boolean {
  return op.action === "PATCH" && (["INTENT", "ATTEMPTING", "UNKNOWN", "RECEIPT_PENDING"].includes(op.state) || isParkedSwelloEdit(op));
}

/**
 * When a held Boosted post must be approved by. `null` means nothing of the
 * live revision is still at Swello (every schedule is dead: refused, or
 * cancelled for no approval), so there is nothing left to approve.
 * A post with no journal yet (never sent) uses its own time minus the jitter.
 *
 * It follows a Change Time: a confirmed edit carries Swello's new jittered
 * time. While the newest edit of an account may still land (pending or
 * parked), the earlier of its confirmed time and the new requested time minus
 * the full jitter counts, so a post moved EARLIER is cancelled in time for the
 * new time, and one moved LATER is never cancelled early once confirmed.
 */
export function swelloApprovalDeadline(post: { scheduledAt: Date }, ops: readonly ApprovalDeadlineOp[]): Date | null {
  const { group } = currentSwelloScheduleGroup(ops);
  if (!group.length) return new Date(post.scheduledAt.getTime() - SWELLO_MAX_JITTER_MS - APPROVAL_DEADLINE_LEAD_MS);
  const live = group.filter(op => !isDeadSwelloSchedule(op, ops));
  if (!live.length) return null;
  const times = live.map(op => {
    const edits = ops.filter(row => row.action === "PATCH" && isTiedToSwelloSchedule(row, op.id)).sort((a, b) => b.revision - a.revision);
    // A confirmed remote edit carries the actual (re-jittered) time.
    const known = edits.find(row => row.state === "RECEIPT_CONFIRMED" && row.remoteScheduledFor)?.remoteScheduledFor ?? op.remoteScheduledFor;
    const body = op.requestBody as { scheduled_for?: unknown } | null;
    const requested = typeof body?.scheduled_for === "string" ? Date.parse(body.scheduled_for) : NaN;
    const at = known ? known.getTime() : (Number.isFinite(requested) ? requested : post.scheduledAt.getTime()) - SWELLO_MAX_JITTER_MS;
    const newest = edits[0];
    const patch = newest && isPendingSwelloEdit(newest) ? ((newest.requestBody as { patch?: { scheduled_for?: unknown } } | null)?.patch) : undefined;
    const moving = typeof patch?.scheduled_for === "string" ? Date.parse(patch.scheduled_for) - SWELLO_MAX_JITTER_MS : NaN;
    // Swello answered this edit (2xx): it holds the new time now, even while
    // its ~5-minute cached readback still shows the old one (K10).
    if (Number.isFinite(moving) && newest?.state === "RECEIPT_PENDING") return moving;
    return Number.isFinite(moving) ? Math.min(at, moving) : at;
  });
  return new Date(Math.min(...times) - APPROVAL_DEADLINE_LEAD_MS);
}

/** True when an approval of this held post must be refused as too late. */
export function isApprovalTooLate(post: { scheduledAt: Date }, ops: readonly ApprovalDeadlineOp[], now: Date = new Date()): boolean {
  const deadline = swelloApprovalDeadline(post, ops);
  return deadline === null || now.getTime() >= deadline.getTime();
}

/** A cancellation of the live schedule started (the deadline sweep's, a
 * denial's, the creator's): its CANCEL rows are written under the post lock an
 * approval takes, so an approval that sees none can never race a DELETE already
 * on its way, whatever each server's clock says (K15). */
export function isSwelloCancelStarted(ops: readonly ApprovalDeadlineOp[]): boolean {
  return currentSwelloScheduleGroup(ops).tied.some(op => op.action === "CANCEL");
}

/** For the post detail GET: the deadline of a held Boosted post at Swello, or
 * null for every other post. `tooLate` = an approval would be refused now
 * (the deadline passed, or the post was already taken off the schedule), the
 * same rule the approve doors and the planner list use (isApprovalTooLate). */
export async function approvalDeadlineForPost(post: { id: string; status: string; premiumRail: boolean; publishTransport: string | null; scheduledAt: Date }, now: Date = new Date()): Promise<{ approvalDeadline: string | null; tooLate: boolean } | null> {
  if (post.status !== "PENDING_APPROVAL" || !post.premiumRail || (post.publishTransport !== "SWELLO" && post.publishTransport !== "SWELLO_PENDING")) return null;
  const ops = await prisma.swelloOperation.findMany({ where: { scheduledPostId: post.id }, select: APPROVAL_DEADLINE_OP_SELECT, orderBy: { id: "asc" } });
  const deadline = swelloApprovalDeadline(post, ops);
  return { approvalDeadline: deadline?.toISOString() ?? null, tooLate: isApprovalTooLate(post, ops, now) };
}

/**
 * The approval facts a held Boosted SAVE answers with, so the toast can say
 * plainly when the cutoff already passed (a post saved under 3h + Swello's
 * jitter ahead): it cannot be approved, and the sweep takes it off the
 * schedule within minutes. Empty for any post that is not held at Swello.
 */
export async function heldApprovalSaveFields(postId: string): Promise<{ approvalDeadline?: string | null; approvalTooLate?: boolean }> {
  const post = await prisma.scheduledPost.findUnique({ where: { id: postId }, select: { id: true, status: true, premiumRail: true, publishTransport: true, scheduledAt: true } });
  const approval = post ? await approvalDeadlineForPost(post) : null;
  return approval ? { approvalDeadline: approval.approvalDeadline, approvalTooLate: approval.tooLate } : {};
}

export const easternLabel = (date: Date) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date) + " ET";

export interface ApprovalDeadlineSweepResult {
  postId: string;
  status: "CANCELLED" | "PENDING" | "DISABLED" | "ERROR";
  refundedCredits?: number;
}

/** A DELETE outcome no later sweep can move: locked by Swello, or refused
 * because the post was already out. A DELETE with no clear answer is NOT one:
 * the cancel re-sends it once its lease or Retry-After runs out (K2), so it is
 * stuck only while that wait lasts, or when Swello refused it outright. */
const STUCK_CANCEL_STATES: readonly string[] = ["CANCEL_LOCKED", "CANCEL_UNCHANGED"];
/** The PostLog prefix of the take-off notice; written last, it marks the take-off announced. */
const DEADLINE_LOG = "Boosted posting: approval deadline passed.";
/** A row whose deadline cancel threw is tried again after this, not every tick (K1). */
export const APPROVAL_DEADLINE_RETRY_MS = 10 * 60_000;
/** A take-off whose notice failed is announced by a later tick for this long. */
const ANNOUNCE_WINDOW_MS = 24 * 60 * 60_000;
// ponytail: scans the 200 most urgent held rows and skips stuck ones in memory;
// add a "deadline settled" column if held Boosted posts at Swello ever outgrow that.
const SCAN_LIMIT = 200;
// ponytail: an in-process backoff (a worker restart retries at once); persist it
// if the sweep ever runs on more than one worker.
const retryAt = new Map<string, number>();

type SweepOp = ApprovalDeadlineOp & { createdAt: Date };
const readOps = (scheduledPostId: string): Promise<SweepOp[]> =>
  prisma.swelloOperation.findMany({ where: { scheduledPostId }, select: { ...APPROVAL_DEADLINE_OP_SELECT, createdAt: true }, orderBy: { id: "asc" } });

/** Every schedule of the live group still at Swello already has a DELETE
 * outcome no retry can move: nothing is left for the sweep (K1). */
function cancelIsStuck(ops: readonly ApprovalDeadlineOp[], now: number): boolean {
  const { group, tied } = currentSwelloScheduleGroup(ops);
  const live = group.filter(op => !isDeadSwelloSchedule(op, ops));
  return live.length > 0 && live.every(op => tied.some(row => row.action === "CANCEL" && isTiedToSwelloSchedule(row, op.id) &&
    (STUCK_CANCEL_STATES.includes(row.state) || (row.state === "CANCEL_UNKNOWN" && !isResendableSwelloCancel(row, now)))));
}

/** The live group was taken off after the last take-off notice (K16). */
function awaitsAnnouncement(ops: readonly SweepOp[], lastNoticeAt: Date | undefined): boolean {
  return currentSwelloScheduleGroup(ops).tied.some(op => op.action === "CANCEL" && op.state === "CANCEL_CONFIRMED" && (!lastNoticeAt || op.createdAt > lastNoticeAt));
}

/** Credits the take-off returned: the live group's cancellations, siblings it
 * retired unsent, or a pristine cancel. Never another revision's money, nor a
 * refused sibling's share (that was returned, and told, at its refusal). */
async function takeOffRefunds(userId: string, scheduledPostId: string, ops: readonly ApprovalDeadlineOp[]): Promise<number> {
  const { group, tied } = currentSwelloScheduleGroup(ops);
  const keys = [
    ...tied.filter(op => op.action === "CANCEL").map(op => `swello:remote-cancel:${op.id}`),
    ...group.filter(op => op.refusalCode === "CANCELLED_BEFORE_SEND").map(op => `swello:share:${op.id}`),
    `swello:pristine-cancel:${scheduledPostId}`,
  ];
  const rows = await prisma.creditLedgerEntry.findMany({ where: { userId, refType: "SCHEDULED_POST", refId: scheduledPostId, type: "REFUND", idempotencyKey: { in: keys } }, select: { amountCredits: true } });
  return Math.round(rows.reduce((total, row) => total + Math.abs(row.amountCredits.toNumber()), 0) * 100) / 100;
}

/** Tell the creator once that a held post was taken off at its deadline. Only a
 * post still held is told: a creator Cancel or a denial since decided it (K15).
 * The notice is deduped per revision, and the PostLog is written last, so a
 * failure of either is finished by a later tick, never twice (K16). */
async function announceTakeOff(row: { id: string; userId: string; scheduledAt: Date }, ops: readonly SweepOp[]): Promise<number | null> {
  const held = await prisma.scheduledPost.findFirst({ where: { id: row.id, status: "PENDING_APPROVAL", publishTransport: "SWELLO" }, select: { id: true } });
  if (!held) return null;
  const refundedCredits = await takeOffRefunds(row.userId, row.id, ops);
  // The deadline the group had before it was cancelled.
  const deadline = swelloApprovalDeadline(row, ops.filter(op => op.action !== "CANCEL"));
  const credits = refundedCredits > 0 ? ` Your ${refundedCredits} credits were returned.` : "";
  const body = `It was not approved ${deadline ? `by ${easternLabel(deadline)}` : "in time"}, so it was taken off the posting partner's schedule before it could go out unapproved.${credits} Pick a new time to schedule it again.`;
  const notified = await createNotification({
    userId: row.userId,
    type: "POST_FAILED",
    title: "Your Boosted post was not approved in time",
    body,
    linkUrl: `/posts/${row.id}`,
    dedupeKey: `swello-approval-deadline:${row.id}:${currentSwelloScheduleGroup(ops).revision}`,
  });
  if (!notified.ok) throw new Error("approval deadline notice not recorded");
  await prisma.postLog.create({ data: { scheduledPostId: row.id, level: "WARN", message: `${DEADLINE_LOG} ${body}` } });
  return refundedCredits;
}

/**
 * Cancel at Swello every held Boosted post whose approval deadline passed, and
 * tell the creator once. Bounded; a row that is stuck (a DELETE Swello locked,
 * lost or refused) or refusing never blocks its siblings (K1). Never touches an
 * approved post: the cancel itself re-checks the held status under the post
 * lock (heldOnly), and a post it takes off STAYS held (K15, K16).
 */
export async function cancelHeldBoostedPastDeadline(options: { userId?: string; limit?: number; now?: () => Date; fetch?: typeof fetch } = {}): Promise<ApprovalDeadlineSweepResult[]> {
  const clock = options.now ?? (() => new Date());
  const now = clock();
  const limit = Math.min(25, Math.max(1, options.limit ?? 10));
  const rows = await prisma.scheduledPost.findMany({
    where: {
      ...(options.userId ? { userId: options.userId } : {}),
      status: "PENDING_APPROVAL",
      premiumRail: true,
      publishTransport: "SWELLO",
      publishJobId: null,
      publishHandoff: null,
      OR: [
        {
          // Still on the schedule: a held target remains (a deadline cancel or
          // a refusal moves every target off PENDING_APPROVAL).
          targets: { some: { status: "PENDING_APPROVAL" } },
          OR: [
            // The latest scheduledAt whose earliest jittered time can be inside
            // the deadline; the exact deadline is computed per row below.
            { scheduledAt: { lte: new Date(now.getTime() + APPROVAL_DEADLINE_LEAD_MS + SWELLO_MAX_JITTER_MS) } },
            // A Change Time not confirmed yet keeps the OLD scheduledAt, and may
            // have moved the post earlier.
            { swelloOperations: { some: { action: "PATCH", OR: [{ state: { in: ["INTENT", "ATTEMPTING", "UNKNOWN", "RECEIPT_PENDING"] } }, { state: "REFUSED", refusalCode: { in: [...SWELLO_PARKED_EDIT_CODES] }, leaseExpiresAt: { not: null } }] } } },
          ],
        },
        // Taken off lately but maybe never announced (a failure after the cancel).
        { targets: { none: { status: "PENDING_APPROVAL" } }, swelloOperations: { some: { action: "CANCEL", state: "CANCEL_CONFIRMED", updatedAt: { gte: new Date(now.getTime() - ANNOUNCE_WINDOW_MS) } } } },
      ],
    },
    select: {
      id: true, userId: true, scheduledAt: true,
      swelloOperations: { select: { ...APPROVAL_DEADLINE_OP_SELECT, createdAt: true }, orderBy: { id: "asc" } },
      logs: { where: { message: { startsWith: DEADLINE_LOG } }, select: { createdAt: true }, orderBy: { createdAt: "desc" }, take: 1 },
    },
    orderBy: { scheduledAt: "asc" },
    take: SCAN_LIMIT,
  });
  const results: ApprovalDeadlineSweepResult[] = [];
  const due = (deadline: Date | null): deadline is Date => !!deadline && clock().getTime() >= deadline.getTime() + APPROVAL_DEADLINE_SWEEP_GRACE_MS;
  for (const row of rows) {
    if (results.length >= limit) break;
    if ((retryAt.get(row.id) ?? 0) > clock().getTime()) continue;
    let ops = row.swelloOperations;
    try {
      const deadline = swelloApprovalDeadline(row, ops);
      if (deadline !== null) {
        if (!due(deadline) || cancelIsStuck(ops, clock().getTime())) continue;
        // A change still in flight blocks the cancel (MUTATION_PENDING) and may
        // move the deadline either way: read it back first, and close one that
        // was never sent (a crash between its journal row and its claim). A
        // parked edit is already settled for the cancel; the resend pass
        // refuses to send it once the deadline passed.
        const inFlight = ops.filter(op => op.action === "PATCH" && ["INTENT", "ATTEMPTING", "UNKNOWN", "RECEIPT_PENDING"].includes(op.state));
        if (inFlight.length) {
          // Lazy: remote-edit.ts imports this module's deadline math.
          const { closeUnsentSwelloEdit, reconcileRemoteSwelloEdit } = await import("./remote-edit");
          const scope = { userId: row.userId, scheduledPostId: row.id };
          for (const op of inFlight) {
            await (op.state === "INTENT" ? closeUnsentSwelloEdit(scope, op.id, new Date(clock().getTime() - UNSENT_EDIT_GRACE_MS)) : reconcileRemoteSwelloEdit(scope, op.id, { fetch: options.fetch })).catch(() => undefined);
          }
          ops = await readOps(row.id);
          // Confirmed later: its deadline moved, nothing to cancel yet.
          if (!due(swelloApprovalDeadline(row, ops))) continue;
        }
        const cancelled = await cancelSwelloGroupAndRefund({ userId: row.userId, scheduledPostId: row.id, heldOnly: true }, { fetch: options.fetch });
        // Approved (or decided) since the read: never cancelled.
        if (cancelled.status === "NOT_HELD") continue;
        ops = await readOps(row.id);
        // Something of the live group may still be at Swello (a DELETE not
        // proven yet, or switched off): the next tick finishes it. A pristine
        // group (never sent) is off at once, with no CANCEL rows.
        // ponytail: a failed notice after a pristine take-off is not retried (no CANCEL row marks it).
        if (cancelled.status !== "CANCELLED" && swelloApprovalDeadline(row, ops) !== null) {
          results.push({ postId: row.id, status: cancelled.status === "DISABLED" ? "DISABLED" : "PENDING" });
          continue;
        }
      } else if (!awaitsAnnouncement(ops, row.logs[0]?.createdAt)) continue;
      // Off the schedule, still held: approval now says "too late", and a new
      // time re-schedules it with Swello and keeps it held.
      const refundedCredits = await announceTakeOff(row, ops);
      retryAt.delete(row.id);
      if (refundedCredits !== null) results.push({ postId: row.id, status: "CANCELLED", refundedCredits });
    } catch (error) {
      // A refusal (an edit or send still in flight) or a transient failure:
      // retried after a backoff; the deadline keeps an hour before Swello's lock.
      retryAt.set(row.id, clock().getTime() + APPROVAL_DEADLINE_RETRY_MS);
      console.error("[swello.approval_deadline] cancel failed; retried later", JSON.stringify({ postId: row.id, error: error instanceof Error ? error.name : "unknown" }));
      results.push({ postId: row.id, status: "ERROR" });
    }
  }
  return results;
}
