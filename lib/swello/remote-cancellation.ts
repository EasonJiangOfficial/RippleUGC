/**
 * Cancelling a Boosted post's Swello group, and the money rule for any
 * sibling that never reached Swello.
 *
 * Exposed for the approval model (spec §2.3/§2.5, deadline sweep and denial):
 *
 *   cancelSwelloGroupAndRefund({ userId, scheduledPostId }, { fetch? })
 *     -> { status: "CANCELLED", refundedCredits }  every target cancelled, credits back
 *      | { status: "PENDING", results }            DELETE sent but not all proven yet
 *        (a later call only finalizes stored proof; it never repeats a DELETE)
 *      | { status: "DISABLED" }                    dispatch is switched off
 *      | { status: "NOT_HELD" }                    heldOnly, and the post is no longer held
 *     `heldOnly` is the approval deadline's cancel: it starts only on a post still
 *     held, checked under the post lock in the transaction that writes the stop
 *     markers, and a held post it takes off STAYS held (PENDING_APPROVAL). The
 *     creator's DELETE or a denial decides any other end state.
 *     Throws SwelloCancellationRefusal (reason codes have copy in refusal-copy.ts).
 *     Never touches approval state: the caller decides the post status after.
 *
 *   refundUnpostedSwelloGroupInTx(tx, scheduledPostId) -> refunded credits
 *     For refusal settlements: every refused sibling of the live revision
 *     (nothing at Swello) gets its credit share back AT ITS REFUSAL, even while
 *     its siblings stay live (spec §2.6: credits pay for posts that go out).
 *     Never throws for funding drift.
 *
 *   retireDeadSwelloGroupInTx(tx, { userId, scheduledPostId }) -> { retired, refundedCredits }
 *     Refund half of refund-then-recharge: inside a reschedule transaction,
 *     retire a group with nothing live and return every share, so a NEW
 *     revision can be authorized (lib/swello/remote-edit.ts does this for B2;
 *     the approval model reuses it after a deadline cancel).
 *
 *   refundSkippedFacebookCrosspost({ userId, operationId, remotePostId }) -> refunded credits
 *     K14: a receipt shows the Facebook cross-post skipped, so its Facebook
 *     unit comes back once (`swello:facebook-skip:<op>`). A later cancel of
 *     that account returns only the rest of its share.
 *
 * Rescheduling a dead group (refused, or cancelled for no approval) goes
 * through editRemoteSwelloPost(scope, { scheduledAt }) in remote-edit.ts.
 *
 * Rules: a refused sibling is not live; it is retired locally with a
 * CANCEL_CONFIRMED row (refusalCode NOT_LIVE) and its share refunded under the
 * one key `swello:share:<operationId>`, whichever path gets there first (its
 * refusal, a later cancellation, or a reschedule's retirement). That key is
 * the never-twice guard; every path runs under the post row lock and the
 * credit-account lock, and the refund bound in lib/credits/refund.ts backs it.
 * Every per-account ledger row names its account ("@handle on TikTok").
 */
import { createHash, randomUUID } from "node:crypto";
import { Prisma, type SwelloOperation } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { acquireCreditAccountLock, CREDIT_TX_OPTIONS } from "@/lib/credits/tx";
import { refundableCredits, refundCreditsInTx } from "@/lib/credits/refund";
import { facebookSkipKey, facebookSkipRefundsInTx, facebookUnitCredits, readSwelloBillingAllocation } from "./billing-allocation";
import { NO_SWELLO_FUNDING, parseSwelloScheduleAuthorization } from "./authorization";
import { canonicalSwelloRequest } from "./operation-journal";
import { SwelloClient } from "./client";
import { classifySwelloMutationError, currentSwelloScheduleGroup, hasSwelloScheduleReceipt, isDeadSwelloSchedule, isNotLiveSwelloSchedule, isSettledSwelloEdit, isTiedToSwelloSchedule } from "./errors";
import { swelloScheduleDispatchConfig } from "./config";
import { EDIT_HOLD_REQUEST_SELECT, hasOpenPaidEditRequest, isOutAtEditor } from "@/lib/posts/editor-hold";
import { platformLabel } from "@/lib/community/platform-labels";
import { createNotification } from "@/lib/notification-service";

const hash = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
const proofSchema = z.object({ kind: z.literal("swello-cancel-proof-v1"), outcome: z.enum(["CANCELLED", "UNCHANGED", "LOCKED"]), remoteContentId: z.number().int().positive(), remotePostId: z.string().min(1), remoteStatus: z.string().nullable() }).strict();
type Proof = z.infer<typeof proofSchema>;
type Scope = { userId: string; scheduledPostId: string; emptyOnly?: boolean; heldOnly?: boolean };
type Stamp = NonNullable<ReturnType<typeof parseSwelloScheduleAuthorization>>;
export class SwelloCancellationRefusal extends Error {
  constructor(readonly reason: "NOT_FOUND" | "NOT_SWELLO" | "GROUP_NOT_CONFIRMED" | "INVALID_GROUP" | "FUNDING_CHANGED" | "TARGET_CHANGED" | "MUTATION_PENDING" | "HAS_FOOTAGE" | "EDITOR_ACTIVE") { super(`Swello cancellation refused: ${reason}`); }
}
const refuse = (reason: SwelloCancellationRefusal["reason"]): never => { throw new SwelloCancellationRefusal(reason); };
const options = { ...CREDIT_TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };
/** Unposted and cancellable: scheduled, or held for approval at Swello. */
const OPEN: string[] = ["SCHEDULED", "PENDING_APPROVAL"];
/** refusalCode of a CANCEL row that retired a sibling with nothing at Swello. */
export const SWELLO_NOT_LIVE = "NOT_LIVE";
const cancelBody = (op: Pick<SwelloOperation, "id" | "remoteContentId" | "remotePostId">, platform: string) => ({ scheduleOperationId: op.id, remoteContentId: op.remoteContentId, remotePostId: op.remotePostId, platform: platform.toLowerCase() });

/** "@handle on TikTok" per account mapping, for ledger memos and the
 * creator's notice. Never a Swello id. */
export async function swelloAccountLabels(db: Pick<Prisma.TransactionClient, "swelloAccountMapping">, accountMappingIds: string[]): Promise<Map<string, string>> {
  const labels = new Map<string, string>();
  // ponytail: one lookup per account (a group holds at most 10).
  for (const id of accountMappingIds) {
    const row = await db.swelloAccountMapping.findUnique({ where: { id }, select: { platform: true, connectedAccount: { select: { username: true } } } });
    const handle = row?.connectedAccount?.username?.trim().replace(/^@/, "");
    labels.set(id, !row ? "one account" : handle ? `@${handle} on ${platformLabel(row.platform)}` : `your ${platformLabel(row.platform)} account`);
  }
  return labels;
}

/** Cancellation checks identity, not current scheduling entitlement. Revoked,
 * inactive and unschedulable accounts must still be cancellable. Only the
 * newest SCHEDULE revision is the group; older revisions are dead history. */
async function scopeInTx(tx: Prisma.TransactionClient, input: Scope, beforeSend = false, pristineOnly = false) {
  const initial = await tx.scheduledPost.findUnique({ where: { id: input.scheduledPostId }, select: { userId: true, campaignId: true } });
  if (!initial || initial.userId !== input.userId || !initial.campaignId) return refuse("NOT_FOUND");
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${input.userId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${initial.campaignId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${input.scheduledPostId} FOR UPDATE`;
  const post = await tx.scheduledPost.findUniqueOrThrow({ where: { id: input.scheduledPostId } });
  if (post.userId !== input.userId || post.campaignId !== initial.campaignId) return refuse("NOT_FOUND");
  if (post.publishTransport !== "SWELLO" || post.publishJobId || post.publishHandoff) return refuse("NOT_SWELLO");
  const campaign = await tx.campaign.findUnique({ where: { id: initial.campaignId }, select: { userId: true } });
  if (campaign?.userId !== input.userId) return refuse("NOT_FOUND");
  if (beforeSend) {
    if (input.emptyOnly && (post.videoId || await tx.postEditAsset.count({ where: { scheduledPostId: post.id } }))) return refuse("HAS_FOOTAGE");
    await tx.$queryRaw`SELECT id FROM "EditRequest" WHERE "scheduledPostId"=${post.id} ORDER BY id FOR UPDATE`;
    const requests = await tx.editRequest.findMany({ where: { scheduledPostId: post.id }, select: EDIT_HOLD_REQUEST_SELECT });
    const batchEditRequest = post.batchEditRequestId
      ? await tx.editRequest.findUnique({ where: { id: post.batchEditRequestId }, select: EDIT_HOLD_REQUEST_SELECT })
      : null;
    const editing = { ...post, plannedEditRequests: requests, batchEditRequest };
    if (isOutAtEditor(editing) || hasOpenPaidEditRequest(editing)) return refuse("EDITOR_ACTIVE");
  }
  await tx.$queryRaw`SELECT id FROM "PostTarget" WHERE "scheduledPostId"=${post.id} ORDER BY id FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE "scheduledPostId"=${post.id} ORDER BY id FOR UPDATE`;
  const all = await tx.swelloOperation.findMany({ where: { scheduledPostId: post.id }, orderBy: { id: "asc" } });
  const { group, tied } = currentSwelloScheduleGroup(all);
  if (!group.length) return refuse("GROUP_NOT_CONFIRMED");
  if (pristineOnly && (tied.length || group.some(op => op.state !== "INTENT" || op.firstAttemptAt || op.attemptToken || op.leaseExpiresAt || op.remoteContentId !== null || op.remotePostId !== null || op.remoteScheduledFor !== null || op.remoteStatus !== null || op.remoteUrl !== null || op.remotePostedAt !== null || op.remoteObservedAt !== null || op.receiptObservedAt !== null || op.receiptConfirmedAt !== null || op.refusalCode !== null))) return refuse("INVALID_GROUP");
  for (const op of group) {
    const hasIds = Number.isInteger(op.remoteContentId) && op.remoteContentId! > 0 && !!op.remotePostId?.trim();
    const noIds = op.remoteContentId === null && op.remotePostId === null;
    if (!["INTENT", "ATTEMPTING", "UNKNOWN", "RECEIPT_PENDING", "RECEIPT_CONFIRMED", "CONFIRMATION_REQUIRED", "REFUSED"].includes(op.state) || (!hasIds && !noIds)) return refuse("INVALID_GROUP");
    // A refused sibling never holds remote IDs: Swello wrote nothing.
    if (op.state === "REFUSED" && !noIds) return refuse("INVALID_GROUP");
    // A proven no-write warning is a valid paid sibling, not cancellation or
    // retry authority. Recheck its evidence: the DB constrains only action/state.
    if (op.state === "CONFIRMATION_REQUIRED" && (!noIds || op.remoteScheduledFor !== null || op.receiptObservedAt !== null || op.receiptConfirmedAt !== null || op.refusalCode !== "NEEDS_CONFIRMATION")) return refuse("INVALID_GROUP");
    if (op.state === "INTENT" ? (op.firstAttemptAt || op.attemptToken || op.leaseExpiresAt || !noIds || op.receiptConfirmedAt) : (op.state !== "REFUSED" && (!op.firstAttemptAt || !op.attemptToken))) return refuse("INVALID_GROUP");
    if (["RECEIPT_PENDING", "RECEIPT_CONFIRMED"].includes(op.state) && !hasIds) return refuse("INVALID_GROUP");
    if (op.state === "RECEIPT_CONFIRMED" ? !op.receiptConfirmedAt : op.receiptConfirmedAt !== null) return refuse("INVALID_GROUP");
  }
  // A validated POST receipt with remote IDs is cancellable (B4).
  const confirmed = group.filter(hasSwelloScheduleReceipt);
  const cancelsOf = (op: SwelloOperation) => tied.filter(row => row.action === "CANCEL" && isTiedToSwelloSchedule(row, op.id));
  // Nothing to cancel or already cancelled: every sibling is still in flight.
  if (!pristineOnly && !confirmed.length && !group.some(op => isNotLiveSwelloSchedule(op) || cancelsOf(op).length)) return refuse("GROUP_NOT_CONFIRMED");
  // Only an edit on the wire (claimed, lease live) blocks a cancel. A DELETE
  // cancels the post whatever time it holds, so an edit whose outcome is
  // unknown, whose receipt is pending, or that was journalled but never sent
  // must not keep a post on the schedule: the approval-deadline sweep cancels
  // through here, and a stuck edit would let an unapproved post go out.
  const now = new Date();
  if (tied.some(op => op.action === "PATCH" && !isSettledSwelloEdit(op) && op.state === "ATTEMPTING" && op.leaseExpiresAt && op.leaseExpiresAt > now)) return refuse("MUTATION_PENDING");
  const stamp = parseSwelloScheduleAuthorization(group[0].authorizationSnapshot);
  const identified = group.filter(op => op.remoteContentId !== null);
  if (!stamp || stamp.source.userId !== input.userId || stamp.source.scheduledPostId !== post.id || stamp.source.campaignId !== post.campaignId || group.length !== stamp.expectedOperationCount || group.length !== stamp.operationIds.length || new Set(group.map(op => op.accountMappingId)).size !== group.length || new Set(identified.map(op => op.remoteContentId)).size !== identified.length) return refuse("INVALID_GROUP");
  const targets = await tx.postTarget.findMany({ where: { scheduledPostId: post.id } });
  if (!Array.isArray(stamp.source.targets) || targets.length !== group.length) return refuse("INVALID_GROUP");
  for (const op of group) {
    const source = stamp.source.targets.find(target => target.accountMappingId === op.accountMappingId);
    const target = targets.find(target => target.id === source?.targetId);
    if (!source || !target || op.revision !== stamp.revision || target.connectedAccountId !== source.connectedAccountId || source.remoteAccountId !== op.remoteAccountId || !stamp.operationIds.includes(op.id) || stamp.operationHashes[op.id] !== op.requestHash || hash(op.requestBody) !== op.requestHash || canonicalSwelloRequest(op.authorizationSnapshot) !== canonicalSwelloRequest(stamp)) return refuse("INVALID_GROUP");
    const identity = await tx.swelloAccountMapping.findUnique({ where: { id: op.accountMappingId }, select: { creatorMappingId: true } });
    if (!identity) return refuse("INVALID_GROUP");
    await tx.$queryRaw`SELECT id FROM "SwelloCreatorMapping" WHERE id=${identity.creatorMappingId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "ConnectedAccount" WHERE id=${source.connectedAccountId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "SwelloAccountMapping" WHERE id=${op.accountMappingId} FOR UPDATE`;
    const mapping = await tx.swelloAccountMapping.findUnique({ where: { id: op.accountMappingId }, include: { creatorMapping: true, connectedAccount: true } });
    if (!mapping || mapping.creatorMappingId !== identity.creatorMappingId || mapping.remoteAccountId !== op.remoteAccountId || mapping.platform !== source.platform || mapping.connectedAccountId !== source.connectedAccountId || mapping.creatorMapping.creatorUserId !== input.userId || mapping.creatorMapping.campaignId !== post.campaignId || mapping.connectedAccount?.userId !== input.userId || mapping.connectedAccount.campaignId !== post.campaignId || mapping.connectedAccount.platform !== source.platform || mapping.connectedAccount.provider !== "PARTNER" || mapping.connectedAccount.providerAccountId !== String(op.remoteAccountId)) return refuse("INVALID_GROUP");
    const cancels = cancelsOf(op);
    // A remote CANCEL needs the schedule's receipt; a local NOT_LIVE retirement
    // is final at once and only for a refused sibling.
    if (cancels.length > 1 || cancels.some(row => row.accountMappingId !== op.accountMappingId || row.revision !== op.revision || row.remoteAccountId !== op.remoteAccountId || row.remoteContentId !== op.remoteContentId || row.remotePostId !== op.remotePostId || row.requestHash !== hash(row.requestBody) || canonicalSwelloRequest(row.requestBody) !== canonicalSwelloRequest(cancelBody(op, source.platform)) ||
        (row.refusalCode === SWELLO_NOT_LIVE ? row.state !== "CANCEL_CONFIRMED" || op.state !== "REFUSED" : !hasSwelloScheduleReceipt(op)))) return refuse("INVALID_GROUP");
  }
  const targetRefunds = readSwelloBillingAllocation(stamp.credit, stamp.source.targets);
  // Every CANCEL row must act on a schedule for its own account.
  if (all.some(op => op.action === "CANCEL" && !all.some(schedule => schedule.action === "SCHEDULE" && schedule.accountMappingId === op.accountMappingId && isTiedToSwelloSchedule(op, schedule.id)))) return refuse("INVALID_GROUP");
  if (!targetRefunds || stamp.credit.charged - stamp.credit.refunded !== stamp.credit.required) return refuse("INVALID_GROUP");
  return { post, group, confirmed, all, tied, targets, stamp, targetRefunds, cancelsOf };
}
type GroupScope = Awaited<ReturnType<typeof scopeInTx>>;

/** This post's funding under the stamp's account, account-locked. A stamp
 * that binds an account (funded, or exempt but partly funded) needs that exact
 * account. The exemption is never rechecked here: a user demoted since
 * authorization must still cancel. */
async function lockedFunding(tx: Prisma.TransactionClient, input: Scope, stamp: Stamp) {
  const account = await tx.creditAccount.findUnique({ where: { userId: input.userId } });
  if (stamp.credit.accountId !== undefined && account?.id !== stamp.credit.accountId) return refuse("FUNDING_CHANGED");
  if (!account) return NO_SWELLO_FUNDING;
  await acquireCreditAccountLock(tx, account.id);
  return refundableCredits(tx, account.id, "SCHEDULED_POST", input.scheduledPostId);
}

/** Refund each named sibling's share once (`swello:share:<op>`), bounded by
 * what this post still holds. "blocked" = the ledger drifted from the stamp:
 * nothing is guessed or refunded then. Caller holds the post lock.
 * `refundedIds` are the operations refunded by THIS call. `key` replaces the
 * share key (the skipped Facebook unit, K14). */
async function refundSharesInTx(tx: Prisma.TransactionClient, input: Scope, stamp: Stamp, due: Array<{ operationId: string; credits: number; memo: string; key?: string }>): Promise<{ refunded: number; blocked: boolean; refundedIds: string[] }> {
  const owed = due.filter(row => row.credits > 0).map(row => ({ ...row, key: row.key ?? `swello:share:${row.operationId}` }));
  if (!owed.length) return { refunded: 0, blocked: false, refundedIds: [] };
  const account = await tx.creditAccount.findUnique({ where: { userId: input.userId } });
  if (!account || (stamp.credit.accountId !== undefined && account.id !== stamp.credit.accountId)) return { refunded: 0, blocked: true, refundedIds: [] };
  await acquireCreditAccountLock(tx, account.id);
  const funding = await refundableCredits(tx, account.id, "SCHEDULED_POST", input.scheduledPostId);
  if (funding.chargedCredits !== stamp.credit.charged) return { refunded: 0, blocked: true, refundedIds: [] };
  const fresh: typeof owed = [];
  for (const row of owed) if (!await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: row.key } })) fresh.push(row);
  if (fresh.reduce((sum, row) => sum + row.credits, 0) > funding.refundableCredits) return { refunded: 0, blocked: true, refundedIds: [] };
  if (!fresh.length) return { refunded: 0, blocked: false, refundedIds: [] };
  // NULL is private to this transaction, for the shared legacy refund guard.
  const { publishTransport } = await tx.scheduledPost.findUniqueOrThrow({ where: { id: input.scheduledPostId }, select: { publishTransport: true } });
  await tx.scheduledPost.update({ where: { id: input.scheduledPostId }, data: { publishTransport: null } });
  let refunded = 0;
  for (const row of fresh) {
    const refund = await refundCreditsInTx(tx, { userId: input.userId, refType: "SCHEDULED_POST", refId: input.scheduledPostId, credits: row.credits, idempotencyKey: row.key, memo: row.memo });
    if (!refund.ok) return refuse("FUNDING_CHANGED");
    refunded += refund.refundedCredits;
  }
  await tx.scheduledPost.update({ where: { id: input.scheduledPostId }, data: { publishTransport } });
  return { refunded, blocked: false, refundedIds: fresh.map(row => row.operationId) };
}

/** Retire every not-live sibling of the group locally: a CANCEL_CONFIRMED row
 * (NOT_LIVE), an unclaimed INTENT or unconfirmed warning made REFUSED so it
 * can never send, and its credit share refunded. `targetStatus` CANCELLED for a
 * cancel; null leaves targets to the caller (a reschedule re-opens them). */
async function retireNotLiveInTx(tx: Prisma.TransactionClient, input: Scope, scope: GroupScope, targetStatus: "CANCELLED" | null) {
  const retiring = scope.group.filter(op => isNotLiveSwelloSchedule(op) && !scope.cancelsOf(op).length);
  if (!retiring.length) return { retired: 0, refundedCredits: 0 };
  const labels = await swelloAccountLabels(tx, retiring.map(op => op.accountMappingId));
  const money = await refundSharesInTx(tx, input, scope.stamp, retiring.map(op => ({ operationId: op.id, credits: scope.targetRefunds[op.accountMappingId] ?? 0, memo: `Boosted post: ${labels.get(op.accountMappingId)} never reached the posting partner` })));
  if (money.blocked) return refuse("FUNDING_CHANGED");
  for (const op of retiring) {
    const source = scope.stamp.source.targets.find(target => target.accountMappingId === op.accountMappingId)!;
    if (op.state !== "REFUSED") await tx.swelloOperation.update({ where: { id: op.id }, data: { state: "REFUSED", refusalCode: "CANCELLED_BEFORE_SEND", version: { increment: 1 } } });
    const body = cancelBody(op, source.platform);
    await tx.swelloOperation.create({ data: { scheduledPostId: input.scheduledPostId, accountMappingId: op.accountMappingId, action: "CANCEL", revision: op.revision, requestBody: body, requestHash: hash(body), remoteAccountId: op.remoteAccountId, remoteContentId: null, remotePostId: null, clientReference: `ripple-cancel-${randomUUID()}`, idempotencyKey: randomUUID(), state: "CANCEL_CONFIRMED", refusalCode: SWELLO_NOT_LIVE, receiptConfirmedAt: new Date() } });
    if (targetStatus) await tx.postTarget.update({ where: { id: source.targetId }, data: { status: targetStatus } });
  }
  return { retired: retiring.length, refundedCredits: money.refunded };
}

/** Refund-then-recharge, first half (B2): a group with nothing live at Swello
 * is retired whole (NOT_LIVE rows, every share refunded) inside the caller's
 * reschedule transaction, so a new revision may be authorized and charged.
 * Targets are left to the caller. Refuses a group with anything live. */
export async function retireDeadSwelloGroupInTx(tx: Prisma.TransactionClient, input: { userId: string; scheduledPostId: string }) {
  const scope = await scopeInTx(tx, input);
  if (!scope.group.every(op => isDeadSwelloSchedule(op, scope.all))) return refuse("INVALID_GROUP");
  return retireNotLiveInTx(tx, input, scope, null);
}

/** See the file header. Called inside a refusal settlement transaction that
 * already holds the post, target and operation locks. A refused account's
 * share comes back at its refusal, whatever its siblings do; a later cancel
 * (retireNotLiveInTx) or reschedule (retireDeadSwelloGroupInTx) finds the
 * same `swello:share:<op>` key and refunds nothing again. */
export async function refundUnpostedSwelloGroupInTx(tx: Prisma.TransactionClient, scheduledPostId: string): Promise<number> {
  const all = await tx.swelloOperation.findMany({ where: { scheduledPostId }, orderBy: { id: "asc" } });
  const { group } = currentSwelloScheduleGroup(all);
  // Remote-cancelled siblings are refunded by their confirmed cancellation.
  const refused = group.filter(op => op.state === "REFUSED" && op.remoteContentId === null && op.remotePostId === null);
  if (!refused.length) return 0;
  const stamp = parseSwelloScheduleAuthorization(group[0].authorizationSnapshot);
  const shares = stamp && readSwelloBillingAllocation(stamp.credit, stamp.source.targets);
  if (!stamp || !shares) return 0;
  const labels = await swelloAccountLabels(tx, refused.map(op => op.accountMappingId));
  const money = await refundSharesInTx(tx, { userId: stamp.source.userId, scheduledPostId }, stamp, refused.map(op => ({ operationId: op.id, credits: shares[op.accountMappingId] ?? 0, memo: `Boosted post: ${labels.get(op.accountMappingId)} was not scheduled` })));
  if (money.blocked) await tx.postLog.create({ data: { scheduledPostId, level: "WARN", message: "Boosted posting: an account on this post was not scheduled, but this post's credits changed since it was scheduled, so they were not returned automatically. Message support in your private Discord channel to get them back." } });
  else if (money.refunded > 0) {
    const dead = group.every(op => isDeadSwelloSchedule(op, all));
    const names = refused.filter(op => money.refundedIds.includes(op.id)).map(op => labels.get(op.accountMappingId)!);
    await tx.postLog.create({ data: { scheduledPostId, level: "INFO", message: dead ? `Boosted posting: ${money.refunded} credits returned. Nothing was posted.` : `Boosted posting: ${money.refunded} credits returned for ${new Intl.ListFormat("en", { type: "conjunction" }).format(names)}, which ${names.length === 1 ? "was" : "were"} not scheduled.` } });
  }
  return money.refunded;
}

/** Status sync (K4/K5): Swello failed or cancelled this schedule on its own,
 * so nothing went out on that account. Its share comes back once, under the
 * same `swello:share:<op>` key, inside the caller's transaction (which holds
 * the post, target and operation locks). Returns the credits returned now. */
export async function refundFailedSwelloShareInTx(tx: Prisma.TransactionClient, op: Pick<SwelloOperation, "id" | "scheduledPostId" | "accountMappingId" | "authorizationSnapshot">): Promise<number> {
  const stamp = parseSwelloScheduleAuthorization(op.authorizationSnapshot);
  const shares = stamp && readSwelloBillingAllocation(stamp.credit, stamp.source.targets);
  if (!stamp || !shares) return 0;
  const label = (await swelloAccountLabels(tx, [op.accountMappingId])).get(op.accountMappingId)!;
  const money = await refundSharesInTx(tx, { userId: stamp.source.userId, scheduledPostId: op.scheduledPostId }, stamp, [{ operationId: op.id, credits: shares[op.accountMappingId] ?? 0, memo: `Boosted post: ${label} did not go out` }]);
  if (money.blocked) await tx.postLog.create({ data: { scheduledPostId: op.scheduledPostId, level: "WARN", message: `Boosted posting: ${label} did not go out, but this post's credits changed since it was scheduled, so they were not returned automatically. Message support in your private Discord channel to get them back.` } });
  else if (money.refunded > 0) await tx.postLog.create({ data: { scheduledPostId: op.scheduledPostId, level: "INFO", message: `Boosted posting: ${money.refunded} credits returned for ${label}, which did not go out.` } });
  return money.refunded;
}

/** K14. A receipt shows Swello skipped an Instagram target's Facebook
 * cross-post (`facebook_crosspost: false`, or a confirmed facebook_not_linked
 * warning): the Facebook unit charged at authorization comes back once
 * (facebookSkipKey), named on the ledger, with one PostLog and one notice.
 * Runs after the receipt commits, under the post, target, operation and credit
 * locks, and needs the receipt it names. A completed cancel already returned
 * the account's whole share, so then nothing is left. Never throws: the send
 * outcome stands whatever happens here.
 * ponytail: the evidence lives only in the HTTP reply, so a failed refund is
 * logged, not retried; keep the evidence on the operation if that ever matters. */
export async function refundSkippedFacebookCrosspost(input: { userId: string; operationId: string; remotePostId: string }): Promise<number> {
  try {
    const done = await prisma.$transaction(async tx => {
      const first = await tx.swelloOperation.findUnique({ where: { id: input.operationId }, select: { scheduledPostId: true } });
      if (!first) return null;
      const scheduledPostId = first.scheduledPostId;
      await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${scheduledPostId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "PostTarget" WHERE "scheduledPostId"=${scheduledPostId} ORDER BY id FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE "scheduledPostId"=${scheduledPostId} ORDER BY id FOR UPDATE`;
      const all = await tx.swelloOperation.findMany({ where: { scheduledPostId }, orderBy: { id: "asc" } });
      const op = all.find(row => row.id === input.operationId);
      if (!op || !currentSwelloScheduleGroup(all).group.includes(op) || !hasSwelloScheduleReceipt(op) || op.remotePostId !== input.remotePostId || isDeadSwelloSchedule(op, all)) return null;
      const stamp = parseSwelloScheduleAuthorization(op.authorizationSnapshot);
      if (!stamp || stamp.source.userId !== input.userId || stamp.source.scheduledPostId !== scheduledPostId) return null;
      const credits = facebookUnitCredits(stamp.credit, stamp.source.targets, op.accountMappingId);
      if (!credits) return null;
      const label = (await swelloAccountLabels(tx, [op.accountMappingId])).get(op.accountMappingId)!;
      const money = await refundSharesInTx(tx, { userId: input.userId, scheduledPostId }, stamp, [{ operationId: op.id, key: facebookSkipKey(op.id), credits, memo: `Boosted post: the Facebook cross-post for ${label} was skipped` }]);
      if (money.blocked) {
        await tx.postLog.create({ data: { scheduledPostId, level: "WARN", message: `Boosted posting: the posting partner skipped the Facebook cross-post for ${label}, but this post's credits changed since it was scheduled, so its Facebook credits were not returned automatically. Message support in your private Discord channel to get them back.` } });
        return null;
      }
      if (!money.refunded) return null;
      await tx.postLog.create({ data: { scheduledPostId, level: "INFO", message: `Boosted posting: the posting partner skipped the Facebook cross-post for ${label}, so its ${money.refunded} credits for Facebook were returned.` } });
      return { scheduledPostId, label, refunded: money.refunded };
    }, options);
    if (!done) return 0;
    await createNotification({ userId: input.userId, type: "CREDITS_REFUNDED", title: "Facebook was skipped on your Boosted post", body: `The posting partner skipped the Facebook cross-post for ${done.label}, so Facebook will not get this post. Your ${done.refunded} credits for Facebook were returned.`, linkUrl: `/posts/${done.scheduledPostId}`, dedupeKey: `swello-facebook-skip:${input.operationId}` }).catch(() => undefined);
    return done.refunded;
  } catch {
    console.warn(`[swello-facebook-skip] refund not applied op=${input.operationId}`);
    return 0;
  }
}

/** Entire paid group never attempted HTTP. Preserve its immutable journal;
 * terminal post/targets block every authorized dispatcher under the same locks.
 * No configuration/key needed, no remote cancellation or legacy fallback. */
export async function cancelPristineSwelloPost(input: Scope) {
  return prisma.$transaction(async tx => {
    const scope = await scopeInTx(tx, input, true, true);
    if (input.heldOnly && scope.post.status !== "PENDING_APPROVAL") return { cancelled: false as const, cancelledCount: 0, duplicate: false, refundedCredits: 0 };
    const duplicate = scope.post.status === "CANCELLED";
    if ((!duplicate && !OPEN.includes(scope.post.status)) || scope.targets.some(target => (duplicate ? target.status !== "CANCELLED" : !OPEN.includes(target.status)) || target.publishedAt || target.providerPostId || target.platformPostId)) return refuse("TARGET_CHANGED");
    const funding = await lockedFunding(tx, input, scope.stamp);
    const credits = scope.stamp.credit.required;
    if (funding.chargedCredits !== scope.stamp.credit.charged || funding.alreadyRefundedCredits !== scope.stamp.credit.refunded + (duplicate ? credits : 0) || (!duplicate && funding.refundableCredits !== credits)) return refuse("FUNDING_CHANGED");
    let refundedCredits = 0;
    // An unfunded exempt stamp holds nothing, so there is nothing to refund.
    // A partly funded one refunds exactly what it holds.
    if (credits > 0) {
      // NULL exists only inside this locked transaction for the existing refund
      // guard. Failure rolls it back; committed ownership remains SWELLO.
      if (!duplicate) await tx.scheduledPost.update({ where: { id: scope.post.id }, data: { publishTransport: null } });
      const refund = await refundCreditsInTx(tx, { userId: input.userId, refType: "SCHEDULED_POST", refId: scope.post.id, credits, idempotencyKey: `swello:pristine-cancel:${scope.post.id}`, memo: "Boosted post cancelled before it was sent to the posting partner" });
      if (!refund.ok || !!refund.duplicate !== duplicate) return refuse("FUNDING_CHANGED");
      if (!duplicate) refundedCredits = refund.refundedCredits;
    }
    if (!duplicate) {
      await tx.postTarget.updateMany({ where: { scheduledPostId: scope.post.id }, data: { status: "CANCELLED" } });
      await tx.scheduledPost.update({ where: { id: scope.post.id }, data: { publishTransport: "SWELLO", ...(input.heldOnly ? {} : { status: "CANCELLED" }) } });
    }
    return { cancelled: true as const, cancelledCount: scope.targets.length, duplicate, refundedCredits };
  }, options);
}

/** Proof-only recovery: tenant checked, no dispatch flag/key or provider call. */
export async function finalizeRemoteSwelloCancellation(input: Scope, operationId: string) {
  return prisma.$transaction(async tx => {
    const scope = await scopeInTx(tx, input);
    const op = scope.tied.find(row => row.id === operationId && row.action === "CANCEL");
    if (!op) return refuse("INVALID_GROUP");
    if (op.state !== "CANCEL_OBSERVED") return { operationId, status: op.state };
    const proof = proofSchema.parse(op.authorizationSnapshot);
    if (proof.remoteContentId !== op.remoteContentId || proof.remotePostId !== op.remotePostId) return refuse("INVALID_GROUP");
    if (proof.outcome !== "CANCELLED") {
      await tx.swelloOperation.update({ where: { id: op.id }, data: { state: `CANCEL_${proof.outcome}`, refusalCode: proof.remoteStatus, version: { increment: 1 } } });
      return { operationId, status: `CANCEL_${proof.outcome}` };
    }
    const source = scope.stamp.source.targets.find(target => target.accountMappingId === op.accountMappingId)!;
    const target = scope.targets.find(row => row.id === source.targetId)!;
    // A denial that landed while this DELETE was in flight already marked the
    // unposted target REJECTED: the proven cancel still returns its share (K15).
    const denied = target.status === "REJECTED";
    if ((!OPEN.includes(target.status) && !denied) || target.publishedAt || target.platformPostId || target.providerPostId) return refuse("TARGET_CHANGED");
    const funding = await lockedFunding(tx, input, scope.stamp);
    // Every confirmed cancellation of this group, remote or a NOT_LIVE
    // retirement, already returned its target's share.
    const completed = scope.tied.filter(row => row.action === "CANCEL" && row.state === "CANCEL_CONFIRMED");
    // A sibling's share may already be back with no confirmed cancel row: a
    // refusal (no NOT_LIVE row yet, e.g. it landed while this cancel was in
    // flight), or a post Swello failed or cancelled itself (status sync).
    const refusedKeys = scope.group.filter(schedule => isDeadSwelloSchedule(schedule, []) && !completed.some(row => isTiedToSwelloSchedule(row, schedule.id))).map(schedule => `swello:share:${schedule.id}`);
    const returnedAtRefusal = refusedKeys.length ? await tx.creditLedgerEntry.findMany({ where: { idempotencyKey: { in: refusedKeys } }, select: { idempotencyKey: true } }) : [];
    let targetRefund = scope.targetRefunds[op.accountMappingId];
    let completedRefunds = completed.reduce((total, row) => total + scope.targetRefunds[row.accountMappingId], 0) +
      returnedAtRefusal.reduce((total, row) => total + scope.targetRefunds[scope.group.find(schedule => `swello:share:${schedule.id}` === row.idempotencyKey)!.accountMappingId], 0);
    // K14: a Facebook unit skipped at its receipt is already back, so it is
    // counted as returned and taken off its own account's cancel refund. Refunds
    // only add, so totals that already match mean there is none to read.
    if (funding.alreadyRefundedCredits !== scope.stamp.credit.refunded + completedRefunds) {
      const skipped = await facebookSkipRefundsInTx(tx, scope.group.map(schedule => schedule.id));
      for (const schedule of scope.group) {
        // A completed cancel already returned the rest of its account's share.
        if (completed.some(row => row.accountMappingId === schedule.accountMappingId)) continue;
        const credits = skipped.get(schedule.id) ?? 0;
        completedRefunds += credits;
        if (schedule.accountMappingId === op.accountMappingId) targetRefund -= credits;
      }
    }
    if (funding.chargedCredits !== scope.stamp.credit.charged || funding.alreadyRefundedCredits !== scope.stamp.credit.refunded + completedRefunds || funding.refundableCredits < targetRefund) return refuse("FUNDING_CHANGED");
    // A target allocated 0 (an unfunded exempt stamp) has nothing to refund.
    if (targetRefund > 0) {
      // Provider cancellation is durably proven; temporary NULL is private to
      // this refund transaction. Never weaken the shared legacy refund guard.
      await tx.scheduledPost.update({ where: { id: input.scheduledPostId }, data: { publishTransport: null } });
      const label = (await swelloAccountLabels(tx, [op.accountMappingId])).get(op.accountMappingId);
      const refund = await refundCreditsInTx(tx, { userId: input.userId, refType: "SCHEDULED_POST", refId: input.scheduledPostId, credits: targetRefund, idempotencyKey: `swello:remote-cancel:${op.id}`, memo: `Boosted post: ${label} cancelled with the posting partner` });
      if (!refund.ok) return refuse("FUNDING_CHANGED");
    }
    if (!denied) await tx.postTarget.update({ where: { id: target.id }, data: { status: "CANCELLED" } });
    // A sibling refused while this cancel was in flight is retired here, as the
    // cancel would have retired it at its start; its share came back at its
    // refusal, so the share key refunds nothing twice.
    await retireNotLiveInTx(tx, input, scope, "CANCELLED");
    const remaining = await tx.postTarget.count({ where: { scheduledPostId: input.scheduledPostId, status: { not: "CANCELLED" } } });
    const keepHeld = input.heldOnly && scope.post.status === "PENDING_APPROVAL";
    await tx.scheduledPost.update({ where: { id: input.scheduledPostId }, data: { publishTransport: "SWELLO", ...(remaining === 0 && !keepHeld ? { status: "CANCELLED" } : {}) } });
    await tx.swelloOperation.update({ where: { id: op.id }, data: { state: "CANCEL_CONFIRMED", receiptConfirmedAt: new Date(), version: { increment: 1 } } });
    return { operationId, status: "CANCEL_CONFIRMED" };
  }, options);
}

/** Known-ID DELETE only. Every original sibling remains bound to the paid
 * group; only receipt-proven IDs get cancellation authority. Siblings with
 * nothing at Swello (refused, unclaimed, unconfirmed warning) are retired
 * locally in the same transaction and their shares refunded.
 * Retrying this coordinator only finalizes stored proof, never repeats DELETE. */
export async function cancelRemoteSwelloPost(input: Scope, dependencies: { fetch?: typeof fetch } = {}) {
  const config = swelloScheduleDispatchConfig();
  if (!config) return { status: "DISABLED" as const, results: [] };
  const ids = await prisma.$transaction(async tx => {
    const scope = await scopeInTx(tx, input, true);
    // Approved (or decided) since the deadline sweep read it: nothing is written.
    if (input.heldOnly && scope.post.status !== "PENDING_APPROVAL") return null;
    // The first committed CANCEL row is a durable group stop marker. Claims
    // taking the same Post lock afterwards may not schedule another sibling.
    // Already claimed requests may finish; their late receipts remain valid
    // and join this known-ID set on a later cancellation retry.
    for (const schedule of scope.confirmed) {
      if (scope.cancelsOf(schedule).length) continue;
      const source = scope.stamp.source.targets.find(target => target.accountMappingId === schedule.accountMappingId)!;
      const body = cancelBody(schedule, source.platform);
      await tx.swelloOperation.create({ data: { scheduledPostId: input.scheduledPostId, accountMappingId: schedule.accountMappingId, action: "CANCEL", revision: schedule.revision, requestBody: body, requestHash: hash(body), remoteAccountId: schedule.remoteAccountId, remoteContentId: schedule.remoteContentId, remotePostId: schedule.remotePostId, clientReference: `ripple-cancel-${randomUUID()}`, idempotencyKey: randomUUID(), state: "INTENT", refusalCode: "CANCELLATION_REQUESTED" } });
    }
    await retireNotLiveInTx(tx, input, scope, "CANCELLED");
    const remaining = await tx.postTarget.count({ where: { scheduledPostId: input.scheduledPostId, status: { not: "CANCELLED" } } });
    if (remaining === 0 && !input.heldOnly) await tx.scheduledPost.update({ where: { id: input.scheduledPostId }, data: { status: "CANCELLED" } });
    return scope.confirmed.map(op => op.id);
  }, options);
  if (ids === null) return { status: "NOT_HELD" as const, results: [] };
  const results: Array<{ operationId: string; status: string }> = [];
  let stopped = false;
  for (const scheduleId of ids) {
    if (!swelloScheduleDispatchConfig()) { stopped = true; break; }
    const claimed = await prisma.$transaction(async tx => {
      const scope = await scopeInTx(tx, input, true);
      const schedule = scope.group.find(op => op.id === scheduleId)!;
      const existing = scope.cancelsOf(schedule)[0];
      if (existing) {
        if (existing.state === "INTENT" && !existing.firstAttemptAt && !existing.attemptToken && !existing.leaseExpiresAt && ["CANCELLATION_REQUESTED", "DISABLED_BEFORE_SEND"].includes(existing.refusalCode ?? "")) {
          const resumed = await tx.swelloOperation.update({ where: { id: existing.id }, data: { state: "CANCEL_ATTEMPTING", firstAttemptAt: new Date(), attemptToken: randomUUID(), leaseExpiresAt: new Date(Date.now() + 30_000), refusalCode: null, version: { increment: 1 } } });
          return { op: resumed, send: true };
        }
        if (existing.state === "CANCEL_ATTEMPTING" && existing.leaseExpiresAt && existing.leaseExpiresAt.getTime() <= Date.now()) {
          const expired = await tx.swelloOperation.update({ where: { id: existing.id }, data: { state: "CANCEL_UNKNOWN", version: { increment: 1 } } });
          return { op: expired, send: false };
        }
        return { op: existing, send: false };
      }
      return refuse("INVALID_GROUP");
    }, options);
    if (claimed.send) {
      const sendConfig = swelloScheduleDispatchConfig();
      if (!sendConfig) {
        // No HTTP was invoked: persist an explicitly unsent intent, not an
        // uncertain attempt. Only this exact no-send marker may be resumed.
        await prisma.swelloOperation.updateMany({ where: { id: claimed.op.id, state: "CANCEL_ATTEMPTING", attemptToken: claimed.op.attemptToken }, data: { state: "INTENT", firstAttemptAt: null, attemptToken: null, leaseExpiresAt: null, refusalCode: "DISABLED_BEFORE_SEND", version: { increment: 1 } } });
        stopped = true; break;
      }
      let proof: Proof | null = null;
      try {
        const client = new SwelloClient({ ...sendConfig, timeoutMs: 10_000 }, dependencies);
        const response = await client.cancel(claimed.op.remoteContentId!);
        const rows = [...response.data.changed, ...response.data.unchanged];
        const expectedPlatform = (claimed.op.requestBody as Prisma.JsonObject).platform;
        if (rows.length === 1 && rows[0].id === claimed.op.remotePostId && rows[0].platform === expectedPlatform) proof = { kind: "swello-cancel-proof-v1", outcome: response.data.changed.length === 1 ? "CANCELLED" : "UNCHANGED", remoteContentId: claimed.op.remoteContentId!, remotePostId: claimed.op.remotePostId!, remoteStatus: rows[0].status };
      } catch (error) {
        if (classifySwelloMutationError(error).kind === "LOCKED") proof = { kind: "swello-cancel-proof-v1", outcome: "LOCKED", remoteContentId: claimed.op.remoteContentId!, remotePostId: claimed.op.remotePostId!, remoteStatus: null };
      }
      await prisma.swelloOperation.updateMany({ where: { id: claimed.op.id, state: "CANCEL_ATTEMPTING", attemptToken: claimed.op.attemptToken }, data: { state: proof ? "CANCEL_OBSERVED" : "CANCEL_UNKNOWN", ...(proof ? { authorizationSnapshot: proof, receiptObservedAt: new Date() } : {}), version: { increment: 1 } } });
    }
    results.push(await finalizeRemoteSwelloCancellation(input, claimed.op.id));
  }
  return { status: stopped ? "DISABLED" as const : "RESULTS" as const, results };
}

/** The creator's DELETE found every account of the live group already off
 * Swello (cancelled, or retired with nothing there): the post itself becomes
 * CANCELLED, whatever it was left as (held after its approval deadline, or
 * FAILED after a refused resend) (K17). Under the post and journal locks, so a
 * reschedule that re-opened it meanwhile wins. False when anything is live. */
export async function closeCancelledSwelloPost(input: Scope): Promise<boolean> {
  return prisma.$transaction(async tx => {
    const scope = await scopeInTx(tx, input);
    if (!scope.group.every(op => scope.cancelsOf(op).some(row => row.state === "CANCEL_CONFIRMED"))) return false;
    if (scope.post.status === "CANCELLED") return true;
    await tx.postTarget.updateMany({ where: { scheduledPostId: input.scheduledPostId, status: { not: "CANCELLED" }, publishedAt: null, providerPostId: null, platformPostId: null }, data: { status: "CANCELLED" } });
    await tx.scheduledPost.update({ where: { id: input.scheduledPostId }, data: { status: "CANCELLED" } });
    return true;
  }, options);
}

/** The approval model's cancel (deadline sweep, brand denial): see header. */
export async function cancelSwelloGroupAndRefund(input: { userId: string; scheduledPostId: string; heldOnly?: boolean }, dependencies: { fetch?: typeof fetch } = {}): Promise<
  | { status: "CANCELLED"; refundedCredits: number }
  | { status: "PENDING"; results: Array<{ operationId: string; status: string }> }
  | { status: "DISABLED" }
  | { status: "NOT_HELD" }> {
  const journal = await prisma.swelloOperation.findMany({ where: { scheduledPostId: input.scheduledPostId }, select: { action: true, state: true } });
  if (journal.length > 0 && journal.every(op => op.action === "SCHEDULE" && op.state === "INTENT")) {
    const pristine = await cancelPristineSwelloPost(input);
    return pristine.cancelled ? { status: "CANCELLED", refundedCredits: pristine.refundedCredits } : { status: "NOT_HELD" };
  }
  const before = await refundedSoFar(input);
  const result = await cancelRemoteSwelloPost(input, dependencies);
  if (result.status === "NOT_HELD") return { status: "NOT_HELD" };
  const post = await prisma.scheduledPost.findUnique({ where: { id: input.scheduledPostId }, select: { status: true } });
  if (post?.status === "CANCELLED") return { status: "CANCELLED", refundedCredits: (await refundedSoFar(input)) - before };
  return result.status === "DISABLED" && result.results.length === 0 ? { status: "DISABLED" } : { status: "PENDING", results: result.results };
}

async function refundedSoFar(input: { userId: string; scheduledPostId: string }) {
  const account = await prisma.creditAccount.findUnique({ where: { userId: input.userId }, select: { id: true } });
  return account ? (await refundableCredits(prisma, account.id, "SCHEDULED_POST", input.scheduledPostId)).alreadyRefundedCredits : 0;
}
