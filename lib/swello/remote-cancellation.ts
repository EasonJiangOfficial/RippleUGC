import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { acquireCreditAccountLock, CREDIT_TX_OPTIONS } from "@/lib/credits/tx";
import { refundableCredits, refundCreditsInTx } from "@/lib/credits/refund";
import { readSwelloBillingAllocation } from "./billing-allocation";
import { NO_SWELLO_FUNDING, parseSwelloScheduleAuthorization } from "./authorization";
import { canonicalSwelloRequest } from "./operation-journal";
import { SwelloClient } from "./client";
import { SwelloError } from "./errors";
import { swelloScheduleDispatchConfig } from "./config";
import { EDIT_HOLD_REQUEST_SELECT, hasOpenPaidEditRequest, isOutAtEditor } from "@/lib/posts/editor-hold";
import { isSettledSwelloEdit } from "./remote-edit";

const hash = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
const proofSchema = z.object({ kind: z.literal("swello-cancel-proof-v1"), outcome: z.enum(["CANCELLED", "UNCHANGED", "LOCKED"]), remoteContentId: z.number().int().positive(), remotePostId: z.string().min(1), remoteStatus: z.string().nullable() }).strict();
type Proof = z.infer<typeof proofSchema>;
type Scope = { userId: string; scheduledPostId: string; emptyOnly?: boolean };
export class SwelloCancellationRefusal extends Error {
  constructor(readonly reason: "NOT_FOUND" | "NOT_SWELLO" | "GROUP_NOT_CONFIRMED" | "INVALID_GROUP" | "FUNDING_CHANGED" | "TARGET_CHANGED" | "MUTATION_PENDING" | "HAS_FOOTAGE" | "EDITOR_ACTIVE") { super(`Swello cancellation refused: ${reason}`); }
}
const refuse = (reason: SwelloCancellationRefusal["reason"]): never => { throw new SwelloCancellationRefusal(reason); };
const options = { ...CREDIT_TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };

/** Cancellation checks identity, not current scheduling entitlement. Revoked,
 * inactive and unschedulable accounts must still be cancellable. */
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
  const group = all.filter(op => op.action === "SCHEDULE");
  if (!group.length) return refuse("GROUP_NOT_CONFIRMED");
  if (pristineOnly && (all.length !== group.length || group.some(op => op.state !== "INTENT" || op.firstAttemptAt || op.attemptToken || op.leaseExpiresAt || op.remoteContentId !== null || op.remotePostId !== null || op.remoteScheduledFor !== null || op.remoteStatus !== null || op.remoteUrl !== null || op.remotePostedAt !== null || op.remoteObservedAt !== null || op.receiptObservedAt !== null || op.receiptConfirmedAt !== null || op.refusalCode !== null))) return refuse("INVALID_GROUP");
  for (const op of group) {
    const hasIds = Number.isInteger(op.remoteContentId) && op.remoteContentId! > 0 && !!op.remotePostId?.trim();
    const noIds = op.remoteContentId === null && op.remotePostId === null;
    if (!["INTENT", "ATTEMPTING", "UNKNOWN", "RECEIPT_PENDING", "RECEIPT_CONFIRMED", "CONFIRMATION_REQUIRED"].includes(op.state) || (!hasIds && !noIds)) return refuse("INVALID_GROUP");
    // A proven no-write warning is a valid paid sibling, not cancellation or
    // retry authority. Recheck its evidence: the DB constrains only action/state.
    if (op.state === "CONFIRMATION_REQUIRED" && (!noIds || op.remoteScheduledFor !== null || op.receiptObservedAt !== null || op.receiptConfirmedAt !== null || op.refusalCode !== "NEEDS_CONFIRMATION")) return refuse("INVALID_GROUP");
    if (op.state === "INTENT" ? (op.firstAttemptAt || op.attemptToken || op.leaseExpiresAt || !noIds || op.receiptConfirmedAt) : (!op.firstAttemptAt || !op.attemptToken)) return refuse("INVALID_GROUP");
    if (["RECEIPT_PENDING", "RECEIPT_CONFIRMED"].includes(op.state) && !hasIds) return refuse("INVALID_GROUP");
    if (op.state === "RECEIPT_CONFIRMED" ? !op.receiptConfirmedAt : op.receiptConfirmedAt !== null) return refuse("INVALID_GROUP");
  }
  const confirmed = group.filter(op => op.state === "RECEIPT_CONFIRMED");
  if (!confirmed.length && !pristineOnly) return refuse("GROUP_NOT_CONFIRMED");
  if (all.some(op => op.action !== "SCHEDULE" && op.action !== "CANCEL" && !isSettledSwelloEdit(op))) return refuse("MUTATION_PENDING");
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
    const cancels = all.filter(row => row.action === "CANCEL" && row.accountMappingId === op.accountMappingId);
    if (cancels.length > 1 || cancels.some(row => op.state !== "RECEIPT_CONFIRMED" || row.revision !== 1 || row.remoteAccountId !== op.remoteAccountId || row.remoteContentId !== op.remoteContentId || row.remotePostId !== op.remotePostId || row.requestHash !== hash(row.requestBody) || canonicalSwelloRequest(row.requestBody) !== canonicalSwelloRequest({ scheduleOperationId: op.id, remoteContentId: op.remoteContentId, remotePostId: op.remotePostId, platform: source.platform.toLowerCase() }))) return refuse("INVALID_GROUP");
  }
  const targetRefunds = readSwelloBillingAllocation(stamp.credit, stamp.source.targets);
  if (all.some(op => op.action === "CANCEL" && !group.some(schedule => schedule.accountMappingId === op.accountMappingId))) return refuse("INVALID_GROUP");
  if (!targetRefunds || stamp.credit.charged - stamp.credit.refunded !== stamp.credit.required) return refuse("INVALID_GROUP");
  return { post, group, confirmed, all, targets, stamp, targetRefunds };
}

/** This post's funding under the stamp's account, account-locked. A stamp
 * that binds an account (funded, or exempt but partly funded) needs that exact
 * account. The exemption is never rechecked here: a user demoted since
 * authorization must still cancel. */
async function lockedFunding(tx: Prisma.TransactionClient, input: Scope, stamp: NonNullable<ReturnType<typeof parseSwelloScheduleAuthorization>>) {
  const account = await tx.creditAccount.findUnique({ where: { userId: input.userId } });
  if (stamp.credit.accountId !== undefined && account?.id !== stamp.credit.accountId) return refuse("FUNDING_CHANGED");
  if (!account) return NO_SWELLO_FUNDING;
  await acquireCreditAccountLock(tx, account.id);
  return refundableCredits(tx, account.id, "SCHEDULED_POST", input.scheduledPostId);
}

/** Entire paid group never attempted HTTP. Preserve its immutable journal;
 * terminal post/targets block every authorized dispatcher under the same locks.
 * No configuration/key needed, no remote cancellation or legacy fallback. */
export async function cancelPristineSwelloPost(input: Scope) {
  return prisma.$transaction(async tx => {
    const scope = await scopeInTx(tx, input, true, true);
    const duplicate = scope.post.status === "CANCELLED";
    if ((!duplicate && scope.post.status !== "SCHEDULED") || scope.targets.some(target => target.status !== (duplicate ? "CANCELLED" : "SCHEDULED") || target.publishedAt || target.providerPostId || target.platformPostId)) return refuse("TARGET_CHANGED");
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
      const refund = await refundCreditsInTx(tx, { userId: input.userId, refType: "SCHEDULED_POST", refId: scope.post.id, credits, idempotencyKey: `swello:pristine-cancel:${scope.post.id}`, memo: "Cancelled before any Swello attempt" });
      if (!refund.ok || !!refund.duplicate !== duplicate) return refuse("FUNDING_CHANGED");
      if (!duplicate) refundedCredits = refund.refundedCredits;
    }
    if (!duplicate) {
      await tx.postTarget.updateMany({ where: { scheduledPostId: scope.post.id }, data: { status: "CANCELLED" } });
      await tx.scheduledPost.update({ where: { id: scope.post.id }, data: { status: "CANCELLED", publishTransport: "SWELLO" } });
    }
    return { cancelled: true as const, cancelledCount: scope.targets.length, duplicate, refundedCredits };
  }, options);
}

/** Proof-only recovery: tenant checked, no dispatch flag/key or provider call. */
export async function finalizeRemoteSwelloCancellation(input: Scope, operationId: string) {
  return prisma.$transaction(async tx => {
    const scope = await scopeInTx(tx, input);
    const op = scope.all.find(row => row.id === operationId && row.action === "CANCEL");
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
    if (target.status !== "SCHEDULED" || target.publishedAt || target.platformPostId || target.providerPostId) return refuse("TARGET_CHANGED");
    const funding = await lockedFunding(tx, input, scope.stamp);
    const completed = scope.all.filter(row => row.action === "CANCEL" && row.state === "CANCEL_CONFIRMED");
    const targetRefund = scope.targetRefunds[op.accountMappingId];
    const completedRefunds = completed.reduce((total, row) => total + scope.targetRefunds[row.accountMappingId], 0);
    if (funding.chargedCredits !== scope.stamp.credit.charged || funding.alreadyRefundedCredits !== scope.stamp.credit.refunded + completedRefunds || funding.refundableCredits < targetRefund) return refuse("FUNDING_CHANGED");
    // A target allocated 0 (an unfunded exempt stamp) has nothing to refund.
    if (targetRefund > 0) {
      // Provider cancellation is durably proven; temporary NULL is private to
      // this refund transaction. Never weaken the shared legacy refund guard.
      await tx.scheduledPost.update({ where: { id: input.scheduledPostId }, data: { publishTransport: null } });
      const refund = await refundCreditsInTx(tx, { userId: input.userId, refType: "SCHEDULED_POST", refId: input.scheduledPostId, credits: targetRefund, idempotencyKey: `swello:remote-cancel:${op.id}`, memo: "Confirmed Swello target cancellation" });
      if (!refund.ok) return refuse("FUNDING_CHANGED");
    }
    await tx.postTarget.update({ where: { id: target.id }, data: { status: "CANCELLED" } });
    const remaining = await tx.postTarget.count({ where: { scheduledPostId: input.scheduledPostId, status: { not: "CANCELLED" } } });
    await tx.scheduledPost.update({ where: { id: input.scheduledPostId }, data: { publishTransport: "SWELLO", ...(remaining === 0 ? { status: "CANCELLED" } : {}) } });
    await tx.swelloOperation.update({ where: { id: op.id }, data: { state: "CANCEL_CONFIRMED", receiptConfirmedAt: new Date(), version: { increment: 1 } } });
    return { operationId, status: "CANCEL_CONFIRMED" };
  }, options);
}

/** Known-ID DELETE only. Every original sibling remains bound to the paid
 * group; only independently confirmed IDs get cancellation authority.
 * Retrying this coordinator only finalizes stored proof, never repeats DELETE. */
export async function cancelRemoteSwelloPost(input: Scope, dependencies: { fetch?: typeof fetch } = {}) {
  const config = swelloScheduleDispatchConfig();
  if (!config) return { status: "DISABLED" as const, results: [] };
  const ids = await prisma.$transaction(async tx => {
    const scope = await scopeInTx(tx, input, true);
    // The first committed CANCEL row is a durable group stop marker. Claims
    // taking the same Post lock afterwards may not schedule another sibling.
    // Already claimed requests may finish; their late receipts remain valid
    // and join this known-ID set on a later cancellation retry.
    for (const schedule of scope.confirmed) {
      if (scope.all.some(op => op.action === "CANCEL" && op.accountMappingId === schedule.accountMappingId)) continue;
      const source = scope.stamp.source.targets.find(target => target.accountMappingId === schedule.accountMappingId)!;
      const body = { scheduleOperationId: schedule.id, remoteContentId: schedule.remoteContentId!, remotePostId: schedule.remotePostId!, platform: source.platform.toLowerCase() };
      await tx.swelloOperation.create({ data: { scheduledPostId: input.scheduledPostId, accountMappingId: schedule.accountMappingId, action: "CANCEL", revision: 1, requestBody: body, requestHash: hash(body), remoteAccountId: schedule.remoteAccountId, remoteContentId: schedule.remoteContentId, remotePostId: schedule.remotePostId, clientReference: `ripple-cancel-${randomUUID()}`, idempotencyKey: randomUUID(), state: "INTENT", refusalCode: "CANCELLATION_REQUESTED" } });
    }
    return scope.confirmed.map(op => op.id);
  }, options);
  const results: Array<{ operationId: string; status: string }> = [];
  let stopped = false;
  for (const scheduleId of ids) {
    if (!swelloScheduleDispatchConfig()) { stopped = true; break; }
    const claimed = await prisma.$transaction(async tx => {
      const scope = await scopeInTx(tx, input, true);
      const schedule = scope.group.find(op => op.id === scheduleId)!;
      const existing = scope.all.find(op => op.action === "CANCEL" && op.accountMappingId === schedule.accountMappingId);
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
        if (error instanceof SwelloError && error.status === 423) {
          const envelope = error.response as { error?: { code?: unknown } } | undefined;
          if (envelope?.error?.code === "locked") proof = { kind: "swello-cancel-proof-v1", outcome: "LOCKED", remoteContentId: claimed.op.remoteContentId!, remotePostId: claimed.op.remotePostId!, remoteStatus: null };
        }
      }
      await prisma.swelloOperation.updateMany({ where: { id: claimed.op.id, state: "CANCEL_ATTEMPTING", attemptToken: claimed.op.attemptToken }, data: { state: proof ? "CANCEL_OBSERVED" : "CANCEL_UNKNOWN", ...(proof ? { authorizationSnapshot: proof, receiptObservedAt: new Date() } : {}), version: { increment: 1 } } });
    }
    results.push(await finalizeRemoteSwelloCancellation(input, claimed.op.id));
  }
  return { status: stopped ? "DISABLED" as const : "RESULTS" as const, results };
}
