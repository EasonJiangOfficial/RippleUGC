/**
 * Cancelling a Boosted post's Swello group, and the money rule for any
 * sibling that never reached Swello.
 *
 * Exposed for the approval model (spec §2.3/§2.5, deadline sweep and denial):
 *
 *   cancelSwelloGroupAndRefund({ userId, scheduledPostId }, { fetch? })
 *     -> { status: "CANCELLED", refundedCredits }  every target cancelled, credits back
 *      | { status: "PENDING", results }            DELETE sent but not all proven yet
 *        (a later call finalizes stored proof, and re-sends only a DELETE whose
 *        answer never came; recoverSwelloCancellations makes that later call)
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
import { classifySwelloMutationError, currentSwelloScheduleGroup, hasSwelloScheduleReceipt, isDeadSwelloSchedule, isNotLiveSwelloSchedule, isParkedSwelloSchedule, isResendableSwelloCancel, isSettledSwelloEdit, isTiedToSwelloSchedule, SWELLO_CANCEL_REFUSED_PREFIX, SwelloError, swelloErrorCode } from "./errors";
import { SWELLO_EDIT_LOCK_MS } from "./edit-lock";
import { SWELLO_MAX_JITTER_MS } from "@/lib/scheduling/lead-time";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { swelloScheduleDispatchConfig, type SwelloConfig } from "./config";
import { EDIT_HOLD_REQUEST_SELECT, hasOpenPaidEditRequest, isOutAtEditor } from "@/lib/posts/editor-hold";
import { platformDisplayName } from "@/lib/platform-display";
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
/** refusalCode of a SCHEDULE a cancellation retired before it was ever sent. */
const CANCELLED_BEFORE_SEND = "CANCELLED_BEFORE_SEND";
const cancelBody = (op: Pick<SwelloOperation, "id" | "remoteContentId" | "remotePostId">, platform: string) => ({ scheduleOperationId: op.id, remoteContentId: op.remoteContentId, remotePostId: op.remotePostId, platform: platform.toLowerCase() });

/** "@handle on TikTok" per account mapping, for ledger memos and the
 * creator's notice. Never a Swello id. */
export async function swelloAccountLabels(db: Pick<Prisma.TransactionClient, "swelloAccountMapping">, accountMappingIds: string[]): Promise<Map<string, string>> {
  const labels = new Map<string, string>();
  // ponytail: one lookup per account (a group holds at most 10).
  for (const id of accountMappingIds) {
    const row = await db.swelloAccountMapping.findUnique({ where: { id }, select: { platform: true, connectedAccount: { select: { username: true } } } });
    const handle = row?.connectedAccount?.username?.trim().replace(/^@/, "");
    labels.set(id, !row ? "one account" : handle ? `@${handle} on ${platformDisplayName(row.platform)}` : `your ${platformDisplayName(row.platform)} account`);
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
  if (pristineOnly) {
    // Never attempted: no lease, no remote fact. A group this path already
    // retired (every sibling REFUSED before send, each with its NOT_LIVE row)
    // is the same group seen again by a duplicate cancel, never another one.
    const untouched = (op: SwelloOperation) => !op.firstAttemptAt && !op.attemptToken && !op.leaseExpiresAt && op.remoteContentId === null && op.remotePostId === null && op.remoteScheduledFor === null && op.remoteStatus === null && op.remoteUrl === null && op.remotePostedAt === null && op.remoteObservedAt === null && op.receiptObservedAt === null && op.receiptConfirmedAt === null;
    const unsent = group.every(op => untouched(op) && op.state === "INTENT" && op.refusalCode === null) && !tied.length;
    const retired = group.every(op => untouched(op) && op.state === "REFUSED" && op.refusalCode === CANCELLED_BEFORE_SEND) && tied.every(row => row.action === "CANCEL" && row.state === "CANCEL_CONFIRMED" && row.refusalCode === SWELLO_NOT_LIVE);
    if (!unsent && !retired) return refuse("INVALID_GROUP");
  }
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
  if (!pristineOnly && !confirmed.length && !group.some(op => isNotLiveSwelloSchedule(op) || isParkedSwelloSchedule(op) || cancelsOf(op).length)) return refuse("GROUP_NOT_CONFIRMED");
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
    if (!mapping || mapping.creatorMappingId !== identity.creatorMappingId || mapping.remoteAccountId !== op.remoteAccountId || mapping.platform !== source.platform || mapping.connectedAccountId !== source.connectedAccountId || mapping.creatorMapping.creatorUserId !== input.userId || mapping.creatorMapping.campaignId !== post.campaignId || mapping.connectedAccount?.userId !== input.userId || mapping.connectedAccount.platform !== source.platform || mapping.connectedAccount.provider !== "PARTNER" || mapping.connectedAccount.providerAccountId !== String(op.remoteAccountId)) return refuse("INVALID_GROUP");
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

/** One sibling with nothing at Swello, retired for good: REFUSED, so it can
 * never send, and a CANCEL_CONFIRMED NOT_LIVE row, the group's stop marker
 * and the proof every later path checks. No money moves here. */
async function retireSiblingInTx(tx: Prisma.TransactionClient, scheduledPostId: string, op: SwelloOperation, platform: string) {
  if (op.state !== "REFUSED") await tx.swelloOperation.update({ where: { id: op.id }, data: { state: "REFUSED", refusalCode: CANCELLED_BEFORE_SEND, version: { increment: 1 } } });
  const body = cancelBody(op, platform);
  await tx.swelloOperation.create({ data: { scheduledPostId, accountMappingId: op.accountMappingId, action: "CANCEL", revision: op.revision, requestBody: body, requestHash: hash(body), remoteAccountId: op.remoteAccountId, remoteContentId: null, remotePostId: null, clientReference: `ripple-cancel-${randomUUID()}`, idempotencyKey: randomUUID(), state: "CANCEL_CONFIRMED", refusalCode: SWELLO_NOT_LIVE, receiptConfirmedAt: new Date() } });
}

/** Retire every not-live sibling of the group locally: a CANCEL_CONFIRMED row
 * (NOT_LIVE), an unclaimed INTENT or unconfirmed warning made REFUSED so it
 * can never send, and its credit share refunded. `provenAbsent` adds parked
 * 429/503 siblings a feed read just proved Swello never wrote. `targetStatus`
 * CANCELLED for a cancel; null leaves targets to the caller (a reschedule
 * re-opens them). */
async function retireNotLiveInTx(tx: Prisma.TransactionClient, input: Scope, scope: GroupScope, targetStatus: "CANCELLED" | null, provenAbsent: readonly string[] = []) {
  const retiring = scope.group.filter(op => (isNotLiveSwelloSchedule(op) || provenAbsent.includes(op.id)) && !scope.cancelsOf(op).length);
  if (!retiring.length) return { retired: 0, refundedCredits: 0 };
  const labels = await swelloAccountLabels(tx, retiring.map(op => op.accountMappingId));
  const money = await refundSharesInTx(tx, input, scope.stamp, retiring.map(op => ({ operationId: op.id, credits: scope.targetRefunds[op.accountMappingId] ?? 0, memo: `Boosted post: ${labels.get(op.accountMappingId)} never reached the posting partner` })));
  if (money.blocked) return refuse("FUNDING_CHANGED");
  for (const op of retiring) {
    const source = scope.stamp.source.targets.find(target => target.accountMappingId === op.accountMappingId)!;
    await retireSiblingInTx(tx, input.scheduledPostId, op, source.platform);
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

/** One account's share of a Swello schedule, returned once under
 * `swello:share:<op>`: the key every share refund uses (Swello failed it, a
 * Snapchat post that never landed, an admin's Snapchat refund), so no two of
 * them can return it twice. Caller holds the post, target and operation locks.
 * null: the operation carries no readable stamp, so nothing is owed. */
export async function refundSwelloShareInTx(tx: Prisma.TransactionClient, op: Pick<SwelloOperation, "id" | "scheduledPostId" | "accountMappingId" | "authorizationSnapshot">, memo: (label: string) => string) {
  const stamp = parseSwelloScheduleAuthorization(op.authorizationSnapshot);
  const shares = stamp && readSwelloBillingAllocation(stamp.credit, stamp.source.targets);
  if (!stamp || !shares) return null;
  const label = (await swelloAccountLabels(tx, [op.accountMappingId])).get(op.accountMappingId)!;
  // A Facebook unit skipped at the receipt (K14) is already back: only the rest
  // of the share is owed, or the creator gets that unit twice.
  const skipped = Math.abs((await facebookSkipRefundsInTx(tx, [op.id])).get(op.id) ?? 0);
  const money = await refundSharesInTx(tx, { userId: stamp.source.userId, scheduledPostId: op.scheduledPostId }, stamp, [{ operationId: op.id, credits: Math.max(0, Math.round(((shares[op.accountMappingId] ?? 0) - skipped) * 100) / 100), memo: memo(label) }]);
  return { label, money, userId: stamp.source.userId };
}

/** Status sync (K4/K5): Swello failed or cancelled this schedule on its own,
 * so nothing went out on that account. Its share comes back once, under the
 * same `swello:share:<op>` key, inside the caller's transaction (which holds
 * the post, target and operation locks). Returns the credits returned now. */
export async function refundFailedSwelloShareInTx(tx: Prisma.TransactionClient, op: Pick<SwelloOperation, "id" | "scheduledPostId" | "accountMappingId" | "authorizationSnapshot">): Promise<number> {
  const share = await refundSwelloShareInTx(tx, op, label => `Boosted post: ${label} did not go out`);
  if (!share) return 0;
  const { label, money } = share;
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
 * Every path that adopts a receipt records the skip on the operation
 * (facebookSkip OWED) in the receipt's own transaction; any answer reached
 * here, under the locks, makes it SETTLED in this transaction. A throw rolls
 * both back, so refundOwedFacebookCrossposts retries it next tick. */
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
      if (!op || !hasSwelloScheduleReceipt(op) || op.remotePostId !== input.remotePostId) return null;
      const stamp = parseSwelloScheduleAuthorization(op.authorizationSnapshot);
      if (!stamp || stamp.source.userId !== input.userId || stamp.source.scheduledPostId !== scheduledPostId) return null;
      // The owner's own receipt: whatever follows is the answer, so stop asking.
      if (op.facebookSkip === "OWED") await tx.swelloOperation.update({ where: { id: op.id }, data: { facebookSkip: "SETTLED" } });
      if (!currentSwelloScheduleGroup(all).group.includes(op) || isDeadSwelloSchedule(op, all)) return null;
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

/** K14 retry, every receipt-reconciliation tick: each receipt still owed its
 * Facebook unit (a refund that threw, or a receipt reconciliation adopted)
 * goes through refundSkippedFacebookCrosspost once more. The ledger key makes
 * a repeat a no-op. One that fails again moves to the back of the page, so a
 * stuck row never starves the rest.
 * ponytail: unindexed scan of a nullable column; add an index if the table grows. */
export async function refundOwedFacebookCrossposts(limit = 10): Promise<{ checked: number; refunded: number }> {
  const owed = await prisma.swelloOperation.findMany({
    where: { action: "SCHEDULE", facebookSkip: "OWED", state: { in: ["RECEIPT_PENDING", "RECEIPT_CONFIRMED"] }, remotePostId: { not: null } },
    select: { id: true, remotePostId: true, scheduledPost: { select: { userId: true } } },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: limit,
  });
  let refunded = 0;
  for (const op of owed) {
    const credits = await refundSkippedFacebookCrosspost({ userId: op.scheduledPost.userId, operationId: op.id, remotePostId: op.remotePostId! });
    refunded += credits;
    if (!credits) await prisma.swelloOperation.updateMany({ where: { id: op.id, facebookSkip: "OWED" }, data: { updatedAt: new Date() } }).catch(() => undefined);
  }
  return { checked: owed.length, refunded };
}

/** Entire paid group never attempted HTTP. Preserve its immutable journal;
 * terminal post/targets block every authorized dispatcher under the same locks.
 * No configuration/key needed, no remote cancellation or legacy fallback. */
export async function cancelPristineSwelloPost(input: Scope) {
  return prisma.$transaction(async tx => {
    const scope = await scopeInTx(tx, input, true, true);
    if (input.heldOnly && scope.post.status !== "PENDING_APPROVAL") return { cancelled: false as const, cancelledCount: 0, duplicate: false, refundedCredits: 0 };
    // Retired by an earlier call: a deadline cancel keeps the post held
    // (PENDING_APPROVAL) with every target CANCELLED.
    const retired = scope.group.every(op => op.state === "REFUSED");
    const duplicate = retired || scope.post.status === "CANCELLED";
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
    // K13: the intents die with the post. Left INTENT, the group was neither
    // live nor dead: a new time was refused, intent recovery later "settled"
    // them with a false credits-changed warning, and a reschedule hit a 500.
    // Retired, the group is dead, so a new time sends a new revision. The one
    // pristine key above returned the whole stamp, so no share moves here.
    if (!retired) for (const op of scope.group) await retireSiblingInTx(tx, scope.post.id, op, scope.stamp.source.targets.find(target => target.accountMappingId === op.accountMappingId)!.platform);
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
    // A brand Deny marks the post and its unposted targets REJECTED while a
    // DELETE may still be unproven or in flight (K3, K15): that DELETE still
    // lands, its share returns, and the denial stays the post's status.
    const denied = target.status === "REJECTED";
    const label = (await swelloAccountLabels(tx, [op.accountMappingId])).get(op.accountMappingId)!;
    // The target went out before this DELETE's answer was settled: the post is
    // live, nothing comes back, and the row is settled so no tick retries it.
    // (Refusing TARGET_CHANGED here left it CANCEL_OBSERVED, retried forever.)
    if (target.status === "PUBLISHED" || target.publishedAt || target.platformPostId || target.providerPostId) {
      await tx.swelloOperation.update({ where: { id: op.id }, data: { state: "CANCEL_UNCHANGED", refusalCode: "ALREADY_PUBLISHED", version: { increment: 1 } } });
      await tx.postLog.create({ data: { scheduledPostId: input.scheduledPostId, level: "WARN", message: `Boosted posting: ${label} was already posted, so it could not be taken off. No credits come back for a post that went out.` } });
      return { operationId, status: "CANCEL_UNCHANGED" };
    }
    // Already off the schedule here (Swello failed or cancelled it, status
    // sync): the proven DELETE is confirmed by the same rules, its share comes
    // back only if that did not already return it, and the target keeps its status.
    const offSchedule = !OPEN.includes(target.status) && !denied;
    const funding = await lockedFunding(tx, input, scope.stamp);
    // Every confirmed cancellation of this group, remote or a NOT_LIVE
    // retirement, already returned its target's share.
    const completed = scope.tied.filter(row => row.action === "CANCEL" && row.state === "CANCEL_CONFIRMED");
    // A sibling's share may already be back with no confirmed cancel row: a
    // refusal (no NOT_LIVE row yet, e.g. it landed while this cancel was in
    // flight), a post Swello failed or cancelled itself (status sync), or a
    // Snapchat share returned on a schedule that is still live: settled as not
    // landed while its DELETE was locked, or an admin's limited-reach refund
    // (snapchat-not-landed.ts). Every share key counts, whatever the schedule's
    // state, or that refund reads as drift and the siblings' cancel is refused.
    const refusedKeys = scope.group.filter(schedule => !completed.some(row => isTiedToSwelloSchedule(row, schedule.id))).map(schedule => `swello:share:${schedule.id}`);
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
        // A completed cancel, or a share returned when Swello failed the post
        // (refundFailedSwelloShareInTx returns the share less this unit),
        // already holds the rest of its account's share.
        if (completed.some(row => row.accountMappingId === schedule.accountMappingId) || returnedAtRefusal.some(row => row.idempotencyKey === `swello:share:${schedule.id}`)) continue;
        const credits = skipped.get(schedule.id) ?? 0;
        completedRefunds += credits;
        if (schedule.accountMappingId === op.accountMappingId) targetRefund -= credits;
      }
    }
    // Its own share already came back when Swello failed or cancelled it.
    const schedule = scope.group.find(row => isTiedToSwelloSchedule(op, row.id));
    if (schedule && returnedAtRefusal.some(row => row.idempotencyKey === `swello:share:${schedule.id}`)) targetRefund = 0;
    if (funding.chargedCredits !== scope.stamp.credit.charged || funding.alreadyRefundedCredits !== scope.stamp.credit.refunded + completedRefunds || funding.refundableCredits < targetRefund) return refuse("FUNDING_CHANGED");
    // A target allocated 0 (an unfunded exempt stamp) has nothing to refund.
    if (targetRefund > 0) {
      // Provider cancellation is durably proven; temporary NULL is private to
      // this refund transaction. Never weaken the shared legacy refund guard.
      await tx.scheduledPost.update({ where: { id: input.scheduledPostId }, data: { publishTransport: null } });
      const refund = await refundCreditsInTx(tx, { userId: input.userId, refType: "SCHEDULED_POST", refId: input.scheduledPostId, credits: targetRefund, idempotencyKey: `swello:remote-cancel:${op.id}`, memo: `Boosted post: ${label} cancelled with the posting partner` });
      if (!refund.ok) return refuse("FUNDING_CHANGED");
    }
    if (offSchedule) await tx.postLog.create({ data: { scheduledPostId: input.scheduledPostId, level: "INFO", message: `Boosted posting: ${label} was already off the schedule, and its cancellation is now confirmed.${targetRefund > 0 ? ` ${targetRefund} credits returned.` : ""}` } });
    else if (!denied) await tx.postTarget.update({ where: { id: target.id }, data: { status: "CANCELLED" } });
    // A sibling refused while this cancel was in flight is retired here, as the
    // cancel would have retired it at its start; its share came back at its
    // refusal, so the share key refunds nothing twice.
    await retireNotLiveInTx(tx, input, scope, "CANCELLED");
    const remaining = await tx.postTarget.count({ where: { scheduledPostId: input.scheduledPostId, status: { not: "CANCELLED" } } });
    // A held take-off stays held, and a denial stays the post's status: a
    // later tick finishing a denied post's DELETE never relabels it CANCELLED.
    const keepStatus = (input.heldOnly && scope.post.status === "PENDING_APPROVAL") || scope.post.status === "REJECTED";
    await tx.scheduledPost.update({ where: { id: input.scheduledPostId }, data: { publishTransport: "SWELLO", ...(remaining === 0 && !keepStatus ? { status: "CANCELLED" } : {}) } });
    await tx.swelloOperation.update({ where: { id: op.id }, data: { state: "CANCEL_CONFIRMED", receiptConfirmedAt: new Date(), version: { increment: 1 } } });
    return { operationId, status: "CANCEL_CONFIRMED" };
  }, options);
}

/** Known-ID DELETE only. Every original sibling remains bound to the paid
 * group; only receipt-proven IDs get cancellation authority. Siblings with
 * nothing at Swello (refused, unclaimed, unconfirmed warning, or parked on
 * 429/503 and proven absent by a feed read) are retired locally in the same
 * transaction and their shares refunded.
 * A DELETE whose answer never came (timeout, 429/503, a crash mid-request) is
 * sent again by a later call once its lease or Retry-After ran out: unlike a
 * POST, a second DELETE cannot make a second post (Swello answers "unchanged"
 * for a post it already cancelled). A Retry-After never parks it past 5 minutes
 * before Swello's lock. A DELETE Swello refused outright (REFUSED:<code>), or
 * answered SWELLO_CANCEL_UNCLEAR_LIMIT times with no outcome we know (a 409,
 * rows that are not this post: REFUSED:UNCLEAR_ANSWER), is not re-sent by
 * itself; staff are alerted. A proven answer is only finalized. */
export async function cancelRemoteSwelloPost(input: Scope, dependencies: { fetch?: typeof fetch } = {}) {
  const config = swelloScheduleDispatchConfig();
  if (!config) return { status: "DISABLED" as const, results: [] };
  const stop = (absent: ReadonlyArray<{ id: string; version: number }> = []) => prisma.$transaction(async tx => {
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
    // Only at the version the feed read checked: a resend or receipt since wins.
    const proven = absent.filter(row => scope.group.some(op => op.id === row.id && op.version === row.version && isParkedSwelloSchedule(op))).map(row => row.id);
    await retireNotLiveInTx(tx, input, scope, "CANCELLED", proven);
    const remaining = await tx.postTarget.count({ where: { scheduledPostId: input.scheduledPostId, status: { not: "CANCELLED" } } });
    // A held take-off stays held, and a denial stays the post's status.
    if (remaining === 0 && !input.heldOnly && scope.post.status !== "REJECTED") await tx.scheduledPost.update({ where: { id: input.scheduledPostId }, data: { status: "CANCELLED" } });
    const parked = scope.group.filter(op => isParkedSwelloSchedule(op) && !proven.includes(op.id) && !scope.cancelsOf(op).length)
      .map(op => ({ ...op, accountMapping: { platform: scope.stamp.source.targets.find(target => target.accountMappingId === op.accountMappingId)!.platform } }));
    return { ids: scope.confirmed.map(op => op.id), parked };
  }, options);
  const first = await stop();
  if (first === null) return { status: "NOT_HELD" as const, results: [] };
  let { ids } = first;
  // K12: a sibling parked on 429/503 would otherwise hold its share until its
  // slot, then fail with lead-time copy. Its resend needs a feed check that
  // Swello holds nothing; returning its share needs the same proof.
  if (first.parked.length) {
    const checked = await checkParkedSiblings(config, first.parked, dependencies);
    if (checked.received || checked.absent.length) {
      const again = await stop(checked.absent);
      if (again === null) return { status: "NOT_HELD" as const, results: [] };
      ({ ids } = again);
    }
  }
  const results: Array<{ operationId: string; status: string }> = [];
  let stopped = false;
  for (const scheduleId of ids) {
    if (!swelloScheduleDispatchConfig()) { stopped = true; break; }
    const claimed = await prisma.$transaction(async tx => {
      const scope = await scopeInTx(tx, input, true);
      const schedule = scope.group.find(op => op.id === scheduleId)!;
      const existing = scope.cancelsOf(schedule)[0];
      if (!existing) return refuse("INVALID_GROUP");
      const now = Date.now();
      const unsent = existing.state === "INTENT" && !existing.firstAttemptAt && !existing.attemptToken && !existing.leaseExpiresAt && ["CANCELLATION_REQUESTED", "DISABLED_BEFORE_SEND"].includes(existing.refusalCode ?? "");
      // K2: no answer, or a busy one, or a crash while on the wire. Sent again
      // once its lease (or Retry-After) has run out; a live lease is another
      // caller's request still on the wire.
      const uncertain = isResendableSwelloCancel(existing, now);
      if (!unsent && !uncertain) return { op: existing, send: false, lastUseful: Infinity, unclear: 0 };
      const resumed = await tx.swelloOperation.update({ where: { id: existing.id }, data: { state: "CANCEL_ATTEMPTING", firstAttemptAt: existing.firstAttemptAt ?? new Date(now), attemptToken: randomUUID(), leaseExpiresAt: new Date(now + 30_000), refusalCode: null, version: { increment: 1 } } });
      return { op: resumed, send: true, lastUseful: lastUsefulCancelAt(schedule, scope.tied), unclear: unclearCancelAnswers(existing.refusalCode) };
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
      let retryAt: Date | null = null;
      let refused: string | null = null;
      // Swello answered, but not with a DELETE outcome we know (a 409, or rows
      // that are not this post). Re-sent a few times, never every tick (K2b).
      let unclear = false;
      try {
        const client = new SwelloClient({ ...sendConfig, timeoutMs: 10_000 }, dependencies);
        const response = await client.cancel(claimed.op.remoteContentId!);
        const rows = [...response.data.changed, ...response.data.unchanged];
        const expectedPlatform = (claimed.op.requestBody as Prisma.JsonObject).platform;
        // "unchanged ... cancelled" is a re-sent DELETE whose first one landed.
        if (rows.length === 1 && rows[0].id === claimed.op.remotePostId && rows[0].platform === expectedPlatform) proof = { kind: "swello-cancel-proof-v1", outcome: response.data.changed.length === 1 || rows[0].status === "cancelled" ? "CANCELLED" : "UNCHANGED", remoteContentId: claimed.op.remoteContentId!, remotePostId: claimed.op.remotePostId!, remoteStatus: rows[0].status };
        else unclear = true;
      } catch (error) {
        const verdict = classifySwelloMutationError(error);
        if (verdict.kind === "LOCKED") proof = { kind: "swello-cancel-proof-v1", outcome: "LOCKED", remoteContentId: claimed.op.remoteContentId!, remotePostId: claimed.op.remotePostId!, remoteStatus: null };
        // Documented 404 not_found: Swello holds no such content, so nothing of
        // it can post. Settled as cancelled, never re-sent on every tick.
        else if (error instanceof SwelloError && error.status === 404 && swelloErrorCode(error) === "not_found") proof = { kind: "swello-cancel-proof-v1", outcome: "CANCELLED", remoteContentId: claimed.op.remoteContentId!, remotePostId: claimed.op.remotePostId!, remoteStatus: "not_found" };
        // Busy: wait its Retry-After, but never past the last moment a DELETE
        // can still land before Swello's lock (K2), or the post goes out.
        else if (verdict.kind === "RETRYABLE") retryAt = new Date(Math.max(Date.now(), Math.min(Date.now() + verdict.retryAfterMs, claimed.lastUseful)));
        // Refused outright (400/401/403/404 with another code): the same DELETE
        // is refused again, so it is not re-sent every tick; a person is told.
        else if (verdict.kind === "REFUSED") refused = verdict.code;
        else if (error instanceof SwelloError && error.status === 409) unclear = true;
      }
      // The last unclear answer settles it: CANCEL_UNKNOWN that no tick re-sends
      // (the REFUSED: prefix), and a person checks it at the partner.
      // A timeout or busy answer in between keeps the count.
      const unclearCount = claimed.unclear + (unclear ? 1 : 0);
      const unresolved = unclear && unclearCount >= SWELLO_CANCEL_UNCLEAR_LIMIT;
      const code = refused ? `${SWELLO_CANCEL_REFUSED_PREFIX}${refused}` : unresolved ? `${SWELLO_CANCEL_REFUSED_PREFIX}UNCLEAR_ANSWER` : unclearCount ? `${UNCLEAR_PREFIX}${unclearCount}` : null;
      const written = await prisma.swelloOperation.updateMany({ where: { id: claimed.op.id, state: "CANCEL_ATTEMPTING", attemptToken: claimed.op.attemptToken }, data: { state: proof ? "CANCEL_OBSERVED" : "CANCEL_UNKNOWN", ...(proof ? { authorizationSnapshot: proof, receiptObservedAt: new Date() } : { ...(retryAt ? { leaseExpiresAt: retryAt } : {}), ...(code ? { refusalCode: code } : {}) }), version: { increment: 1 } } });
      // recordAlert never throws (lib/alerts/record.ts).
      if (refused && written.count === 1) await recordAlert({ severity: "ERROR", source: ALERT_SOURCES.SWELLO_CANCELLATION, code: ALERT_CODES.BOOSTED_CANCEL_REFUSED, message: "The posting partner refused to cancel a Boosted post, so it may still go out. Check it at the partner and cancel it by hand.", entityType: "ScheduledPost", entityId: input.scheduledPostId, context: { operationId: claimed.op.id, code: refused } });
      if (unresolved && written.count === 1) await recordAlert({ severity: "ERROR", source: ALERT_SOURCES.SWELLO_CANCELLATION, code: ALERT_CODES.BOOSTED_CANCEL_UNRESOLVED, message: `The posting partner answered a Boosted cancellation ${unclearCount} times with something that is not a cancellation outcome, so it is no longer re-sent and the post may still go out. Check it at the partner and cancel it by hand.`, entityType: "SwelloOperation", entityId: claimed.op.id, context: { scheduledPostId: input.scheduledPostId } });
    }
    results.push(await finalizeRemoteSwelloCancellation(input, claimed.op.id));
  }
  return { status: stopped ? "DISABLED" as const : "RESULTS" as const, results };
}

/** refusalCode prefix counting a CANCEL's unclear answers (K2b); the count
 * survives the claim, which clears refusalCode before each re-send. */
const UNCLEAR_PREFIX = "UNCLEAR:";
/** Unclear answers a DELETE gets before it stops being re-sent. */
export const SWELLO_CANCEL_UNCLEAR_LIMIT = 3;
const unclearCancelAnswers = (code: string | null) => code?.startsWith(UNCLEAR_PREFIX) ? Number(code.slice(UNCLEAR_PREFIX.length)) || 0 : 0;

/** The last moment a DELETE of this schedule can still land: 5 minutes before
 * Swello locks its known jittered time (2h before it; a confirmed Change Time's
 * time wins), or the requested time less the full jitter when none is known. */
function lastUsefulCancelAt(schedule: SwelloOperation, tied: readonly SwelloOperation[]): number {
  const edit = tied.filter(row => row.action === "PATCH" && row.state === "RECEIPT_CONFIRMED" && row.remoteScheduledFor && isTiedToSwelloSchedule(row, schedule.id)).sort((a, b) => b.revision - a.revision)[0];
  const body = schedule.requestBody as { scheduled_for?: unknown } | null;
  const known = edit?.remoteScheduledFor ?? schedule.remoteScheduledFor;
  const at = known ? known.getTime() : typeof body?.scheduled_for === "string" ? Date.parse(body.scheduled_for) - SWELLO_MAX_JITTER_MS : NaN;
  return Number.isFinite(at) ? at - SWELLO_EDIT_LOCK_MS - 5 * 60_000 : Infinity;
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

type ParkedSibling = Pick<SwelloOperation, "id" | "version" | "state" | "clientReference" | "firstAttemptAt" | "remoteAccountId" | "requestBody"> & { accountMapping: { platform: string } };

/** GET-only proof for siblings parked on 429/503, read the same way the
 * parked resend reads it (one since-bounded feed, documented fields): a match
 * becomes the sibling's receipt, so the DELETE takes it off; absence in a
 * complete feed is returned to be retired with its share; anything unclear,
 * or an unreadable feed, waits for the next cancel (recoverSwelloCancellations). */
async function checkParkedSiblings(config: SwelloConfig, parked: ParkedSibling[], dependencies: { fetch?: typeof fetch }) {
  // Lazy: unknown-schedule-reconciliation imports this module.
  const reconciliation = await import("./unknown-schedule-reconciliation");
  let feed;
  try {
    feed = await reconciliation.readSwelloScheduleFeed(new SwelloClient({ ...config, timeoutMs: 10_000 }, dependencies), { status: "all", since: reconciliation.swelloFeedSince(parked.map(op => op.firstAttemptAt), new Date()) });
  } catch { return { received: false, absent: [] }; }
  const absent: Array<{ id: string; version: number }> = [];
  let received = false;
  for (const op of parked) {
    const evidence = reconciliation.swelloScheduleEvidence(op, feed);
    if (evidence.verdict === "not_received") absent.push({ id: op.id, version: op.version });
    else if (evidence.verdict === "received" && await reconciliation.settleUncertainSwelloSchedule(op, evidence) === "received") received = true;
  }
  return { received, absent };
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
  const result = await cancelRemoteSwelloPost(input, dependencies);
  if (result.status === "NOT_HELD") return { status: "NOT_HELD" };
  const post = await prisma.scheduledPost.findUnique({ where: { id: input.scheduledPostId }, select: { status: true } });
  if (post?.status === "CANCELLED") return { status: "CANCELLED", refundedCredits: await cancelRefundedCredits(input.scheduledPostId) };
  return result.status === "DISABLED" && result.results.length === 0 ? { status: "DISABLED" } : { status: "PENDING", results: result.results };
}

/** What this revision's cancellation returned, over every call that worked on
 * it (a DELETE re-sent on a later tick included, K2): each remote cancel's
 * share, and each sibling the cancellation itself retired before it was sent.
 * A share returned at its refusal is not counted: its refusal notice said so. */
async function cancelRefundedCredits(scheduledPostId: string) {
  const { group, tied } = currentSwelloScheduleGroup(await prisma.swelloOperation.findMany({ where: { scheduledPostId }, orderBy: { id: "asc" } }));
  const keys = tied.filter(row => row.action === "CANCEL" && row.state === "CANCEL_CONFIRMED").flatMap(row => {
    if (row.refusalCode !== SWELLO_NOT_LIVE) return [`swello:remote-cancel:${row.id}`];
    const schedule = group.find(op => isTiedToSwelloSchedule(row, op.id));
    return schedule?.refusalCode === CANCELLED_BEFORE_SEND ? [`swello:share:${schedule.id}`] : [];
  });
  if (!keys.length) return 0;
  const rows = await prisma.creditLedgerEntry.findMany({ where: { idempotencyKey: { in: keys } }, select: { amountCredits: true } });
  return Math.round(rows.reduce((sum, row) => sum + Math.abs(row.amountCredits.toNumber()), 0) * 100) / 100;
}

/**
 * Finish what a cancel or a denial started but could not prove (K2/K3/K12):
 * a DELETE whose answer was lost or refused as busy is sent again; a sibling
 * whose POST was on the wire at the cancel, and whose receipt landed after, is
 * DELETEd too; a sibling parked on 429/503 or never sent is checked and
 * retired with its share. One cancelRemoteSwelloPost per post: the same locks,
 * keys and proofs as the request. Runs in the 2-minute pending sweep
 * (retry-pending-drive.ts). A held post (PENDING_APPROVAL) is the approval
 * deadline sweep's, which re-holds and announces it.
 * Fair: a visited post's CANCEL rows get statusCheckedAt = now and the oldest
 * go first, so one post that keeps failing never starves the rest.
 */
export async function recoverSwelloCancellations(options: { userId?: string; limit?: number; fetch?: typeof fetch } = {}) {
  // NOT_HELD only answers a heldOnly cancel, which this pass never asks for.
  const results: Array<{ postId: string; status: "RESULTS" | "DISABLED" | "NOT_HELD" | "ERROR" }> = [];
  if (!swelloScheduleDispatchConfig()) return results;
  const now = new Date();
  const limit = Math.min(25, Math.max(1, options.limit ?? 10));
  // Per SCHEDULE of the live revision, once a CANCEL exists on it: its own
  // cancel is unfinished, or it has none yet and is at Swello (late receipt),
  // unsent, awaiting confirmation, or parked.
  const rows = await prisma.$queryRaw<Array<{ id: string; userId: string }>>`
    SELECT p.id, p."userId" FROM "ScheduledPost" p
    WHERE p."publishTransport" = 'SWELLO' AND p."publishJobId" IS NULL AND p."publishHandoff" IS NULL AND p.status <> 'PENDING_APPROVAL'
      ${options.userId ? Prisma.sql`AND p."userId" = ${options.userId}` : Prisma.empty}
      AND EXISTS (
        SELECT 1 FROM "SwelloOperation" s
        WHERE s."scheduledPostId" = p.id AND s.action = 'SCHEDULE'
          AND s.revision = (SELECT max(m.revision) FROM "SwelloOperation" m WHERE m."scheduledPostId" = p.id AND m.action = 'SCHEDULE')
          AND EXISTS (SELECT 1 FROM "SwelloOperation" c WHERE c."scheduledPostId" = p.id AND c.action = 'CANCEL' AND c.revision = s.revision)
          AND CASE WHEN EXISTS (SELECT 1 FROM "SwelloOperation" c WHERE c."scheduledPostId" = p.id AND c.action = 'CANCEL' AND c.revision = s.revision AND c."accountMappingId" = s."accountMappingId")
            THEN EXISTS (SELECT 1 FROM "SwelloOperation" c WHERE c."scheduledPostId" = p.id AND c.action = 'CANCEL' AND c.revision = s.revision AND c."accountMappingId" = s."accountMappingId"
              AND (c.state IN ('INTENT', 'CANCEL_OBSERVED') OR (c.state IN ('CANCEL_UNKNOWN', 'CANCEL_ATTEMPTING') AND (c."leaseExpiresAt" IS NULL OR c."leaseExpiresAt" <= ${now})
                AND (c."refusalCode" IS NULL OR c."refusalCode" NOT LIKE ${`${SWELLO_CANCEL_REFUSED_PREFIX}%`}))))
            ELSE s.state IN ('RECEIPT_PENDING', 'RECEIPT_CONFIRMED', 'INTENT', 'CONFIRMATION_REQUIRED') OR (s.state = 'UNKNOWN' AND s."refusalCode" LIKE 'RETRY:%' AND s."remoteContentId" IS NULL)
          END
      )
    ORDER BY (SELECT min(c."statusCheckedAt") FROM "SwelloOperation" c WHERE c."scheduledPostId" = p.id AND c.action = 'CANCEL') ASC NULLS FIRST, p.id
    LIMIT ${limit}`;
  for (const row of rows) {
    try {
      results.push({ postId: row.id, status: (await cancelRemoteSwelloPost({ userId: row.userId, scheduledPostId: row.id }, { fetch: options.fetch })).status });
    } catch (error) {
      console.error("[swello.cancel_recovery] cancel not finished; a later tick retries", JSON.stringify({ postId: row.id, reason: error instanceof SwelloCancellationRefusal ? error.reason : error instanceof Error ? error.name : "unknown" }));
      results.push({ postId: row.id, status: "ERROR" });
    }
    await prisma.swelloOperation.updateMany({ where: { scheduledPostId: row.id, action: "CANCEL" }, data: { statusCheckedAt: new Date() } }).catch(() => undefined);
  }
  return results;
}
