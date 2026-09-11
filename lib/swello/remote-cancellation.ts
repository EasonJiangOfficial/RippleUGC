import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { acquireCreditAccountLock, CREDIT_TX_OPTIONS } from "@/lib/credits/tx";
import { refundableCredits, refundCreditsInTx } from "@/lib/credits/refund";
import { isHalfCreditMultiple } from "@/lib/credits/rates";
import { parseSwelloScheduleAuthorization } from "./authorization";
import {
  canonicalSwelloRequest,
  openSwelloReplacementGrantInTx,
  prepareSwelloOperationInTx,
  SWELLO_REPLACE_ACTION,
  swelloExpiredLeaseState,
  SwelloJournalRefusal,
  swelloReplacementFingerprint,
} from "./operation-journal";
import {
  authorizeSwelloReplacement,
  buildSwelloPatchIntent,
  evaluateSwelloCancellationReadback,
  evaluateSwelloPatchReadback,
  evaluateSwelloRevisionOutcome,
  nextSwelloMutationRevision,
  SWELLO_REPLACEMENT_AUTHORIZATION_TTL_MS,
  SWELLO_REPLACEMENT_GRANT_AUTHORIZED,
  SWELLO_REPLACEMENT_GRANT_CONSUMED,
  SWELLO_TERMINAL_PATCH_STATES,
  SwelloMutationRefusal,
  swelloRemoteMutationClosed,
  type SwelloMutationVerdict,
  type SwelloPatchIntent,
} from "./post-mutation-policy";
import { SwelloClient } from "./client";
import { SwelloError } from "./errors";
import { swelloScheduleDispatchConfig } from "./config";
import { EDIT_HOLD_REQUEST_SELECT, hasOpenPaidEditRequest, isOutAtEditor } from "@/lib/posts/editor-hold";
import { buildFinalCaption } from "@/lib/posts/final-caption";

const hash = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
const proofSchema = z.object({ kind: z.literal("swello-cancel-proof-v1"), outcome: z.enum(["CANCELLED", "UNCHANGED", "LOCKED"]), remoteContentId: z.number().int().positive(), remotePostId: z.string().min(1), remoteStatus: z.string().nullable() }).strict();
type Proof = z.infer<typeof proofSchema>;
type Scope = { userId: string; scheduledPostId: string; emptyOnly?: boolean };
export class SwelloCancellationRefusal extends Error {
  constructor(readonly reason: "NOT_FOUND" | "NOT_SWELLO" | "GROUP_NOT_CONFIRMED" | "INVALID_GROUP" | "FUNDING_CHANGED" | "TARGET_CHANGED" | "MUTATION_PENDING" | "MUTATION_STALE" | "CANCELLATION_STARTED" | "HAS_FOOTAGE" | "EDITOR_ACTIVE" | "POST_PUBLISHED") { super(`Swello cancellation refused: ${reason}`); }
}
const refuse = (reason: SwelloCancellationRefusal["reason"]): never => { throw new SwelloCancellationRefusal(reason); };
const options = { ...CREDIT_TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };

/** A PATCH operation that has reached a verdict. Everything else is in flight.
 * Shared with the policy module so the protocol and its pure evaluator can never
 * disagree about what "finished" means. */
const TERMINAL_PATCH_STATES = SWELLO_TERMINAL_PATCH_STATES;

/**
 * ⛳ THE FENCE BETWEEN THE TWO PROTOCOLS, in one testable predicate.
 *
 * Cancellation (and replacement authorization) must not run while a mutation is
 * unresolved: its remote effect is unknown, so neither the refund arithmetic nor
 * a replacement's double-post gate can be trusted. Extracted from `scopeInTx` so
 * this rule is provable without a database.
 *
 * `allowPendingMutation` is passed ONLY by the mutation protocol re-scoping its
 * own in-flight operation. Before the protocol existed this predicate was
 * effectively "any non-SCHEDULE/CANCEL row blocks forever" — which would have
 * frozen a post's cancellation and its refund at the first caption fix.
 */
export function pendingSwelloMutationBlocks(
  operations: ReadonlyArray<{ action: string; state: string }>,
  allowPendingMutation = false,
): boolean {
  return operations.some(op => op.action !== "SCHEDULE" && op.action !== "CANCEL"
    // A REPLACE row is a decided grant, not work in flight — it records that a
    // replacement was authorized (and whether it was consumed). It has no remote
    // effect of its own, so it can never make a refund's arithmetic uncertain,
    // and blocking on it would freeze the very post it exists to replace.
    && op.action !== SWELLO_REPLACE_ACTION
    && !(op.action === "PATCH" && (allowPendingMutation || TERMINAL_PATCH_STATES.has(op.state))));
}
const PATCH_KIND = "ripple-swello-patch-v1";
const patchBodySchema = z.object({
  kind: z.literal(PATCH_KIND),
  scheduleOperationId: z.string().min(1),
  remoteContentId: z.number().int().positive(),
  remotePostId: z.string().min(1),
  platform: z.string().min(1),
  patch: z.object({ caption: z.string().optional(), scheduled_for: z.string().optional() }).strict(),
  previous: z.object({ caption: z.string(), scheduled_for: z.string() }).strict(),
  local: z.object({ description: z.string(), hashtags: z.string().nullable(), scheduledAt: z.string() }).strict(),
}).strict();
const patchProofSchema = z.object({
  kind: z.literal("swello-patch-proof-v1"),
  verdict: z.enum(["CONFIRMED", "CONTRADICTED", "INDETERMINATE"]),
  remoteContentId: z.number().int().positive(),
  remotePostId: z.string().min(1),
  remoteStatus: z.string().nullable(),
}).strict();

/** Cancellation checks identity, not current scheduling entitlement. Revoked,
 * inactive and unschedulable accounts must still be cancellable. */
async function scopeInTx(tx: Prisma.TransactionClient, input: Scope, beforeSend = false, pristineOnly = false, allowPendingMutation = false) {
  const initial = await tx.scheduledPost.findUnique({ where: { id: input.scheduledPostId }, select: { userId: true, campaignId: true } });
  if (!initial || initial.userId !== input.userId || !initial.campaignId) return refuse("NOT_FOUND");
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${input.userId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${initial.campaignId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${input.scheduledPostId} FOR UPDATE`;
  const post = await tx.scheduledPost.findUniqueOrThrow({ where: { id: input.scheduledPostId } });
  if (post.userId !== input.userId || post.campaignId !== initial.campaignId) return refuse("NOT_FOUND");
  if (post.publishTransport !== "SWELLO" || post.publishJobId || post.publishHandoff) return refuse("NOT_SWELLO");
  // ⛳ THE STATUS THIS FUNCTION NEVER READ. Every other identity, funding and
  // journal check passed for a post the publishing pipeline had ALREADY TAKEN,
  // so a PUBLISHED post could be PATCHed at the provider — rewriting the caption
  // of a live post — and could be "cancelled" and refunded after it had gone
  // out. One guard here covers every caller: the mutation protocol, both
  // cancellation paths and the replacement authorization all route through it.
  if (swelloRemoteMutationClosed(post.status)) return refuse("POST_PUBLISHED");
  const campaign = await tx.campaign.findUnique({ where: { id: initial.campaignId }, select: { userId: true } });
  if (campaign?.userId !== input.userId) return refuse("NOT_FOUND");
  if (beforeSend) {
    if (input.emptyOnly && (post.videoId || await tx.postEditAsset.count({ where: { scheduledPostId: post.id } }))) return refuse("HAS_FOOTAGE");
    await tx.$queryRaw`SELECT id FROM "EditRequest" WHERE "scheduledPostId"=${post.id} ORDER BY id FOR UPDATE`;
    const requests = await tx.editRequest.findMany({ where: { scheduledPostId: post.id }, select: EDIT_HOLD_REQUEST_SELECT });
    const editing = { ...post, plannedEditRequests: requests };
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
  // A mutation still IN FLIGHT blocks CANCELLATION exactly as before. Two things
  // change, and neither weakens that:
  //  · a mutation that has REACHED A TERMINAL VERDICT no longer blocks it —
  //    before the PATCH protocol existed, any non-SCHEDULE/CANCEL row refused
  //    here forever, so the first caption fix would have frozen the post's
  //    cancellation and its refund;
  //  · `allowPendingMutation` is passed ONLY by the mutation protocol itself,
  //    which must be able to re-scope its own in-flight operation. Cancellation
  //    and replacement callers never pass it, so an unresolved mutation still
  //    stops them.
  if (pendingSwelloMutationBlocks(all, allowPendingMutation)) return refuse("MUTATION_PENDING");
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
  const unitRefund = stamp.credit.required / group.length;
  if (all.some(op => op.action === "CANCEL" && !group.some(schedule => schedule.accountMappingId === op.accountMappingId))) return refuse("INVALID_GROUP");
  if (!isHalfCreditMultiple(unitRefund) || unitRefund <= 0 || stamp.credit.charged - stamp.credit.refunded !== stamp.credit.required) return refuse("INVALID_GROUP");
  return { post, group, confirmed, all, targets, stamp, unitRefund };
}

/** Entire paid group never attempted HTTP. Preserve its immutable journal;
 * terminal post/targets block every authorized dispatcher under the same locks.
 * No configuration/key needed, no remote cancellation or legacy fallback. */
export async function cancelPristineSwelloPost(input: Scope) {
  return prisma.$transaction(async tx => {
    const scope = await scopeInTx(tx, input, true, true);
    const duplicate = scope.post.status === "CANCELLED";
    if ((!duplicate && scope.post.status !== "SCHEDULED") || scope.targets.some(target => target.status !== (duplicate ? "CANCELLED" : "SCHEDULED") || target.publishedAt || target.providerPostId || target.platformPostId)) return refuse("TARGET_CHANGED");
    const account = await tx.creditAccount.findUnique({ where: { userId: input.userId } });
    if (!account || account.id !== scope.stamp.credit.accountId) return refuse("FUNDING_CHANGED");
    await acquireCreditAccountLock(tx, account.id);
    const funding = await refundableCredits(tx, account.id, "SCHEDULED_POST", input.scheduledPostId);
    const credits = scope.stamp.credit.required;
    if (funding.chargedCredits !== scope.stamp.credit.charged || funding.alreadyRefundedCredits !== scope.stamp.credit.refunded + (duplicate ? credits : 0) || (!duplicate && funding.refundableCredits !== credits)) return refuse("FUNDING_CHANGED");
    // NULL exists only inside this locked transaction for the existing refund
    // guard. Failure rolls it back; committed ownership remains SWELLO.
    if (!duplicate) await tx.scheduledPost.update({ where: { id: scope.post.id }, data: { publishTransport: null } });
    const refund = await refundCreditsInTx(tx, { userId: input.userId, refType: "SCHEDULED_POST", refId: scope.post.id, credits, idempotencyKey: `swello:pristine-cancel:${scope.post.id}`, memo: "Cancelled before any Swello attempt" });
    if (!refund.ok || !!refund.duplicate !== duplicate) return refuse("FUNDING_CHANGED");
    if (!duplicate) {
      await tx.postTarget.updateMany({ where: { scheduledPostId: scope.post.id }, data: { status: "CANCELLED" } });
      await tx.scheduledPost.update({ where: { id: scope.post.id }, data: { status: "CANCELLED", publishTransport: "SWELLO" } });
    }
    return { cancelled: true as const, cancelledCount: scope.targets.length, duplicate, refundedCredits: duplicate ? 0 : refund.refundedCredits };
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
    const account = await tx.creditAccount.findUnique({ where: { userId: input.userId } });
    if (!account || account.id !== scope.stamp.credit.accountId) return refuse("FUNDING_CHANGED");
    await acquireCreditAccountLock(tx, account.id);
    const funding = await refundableCredits(tx, account.id, "SCHEDULED_POST", input.scheduledPostId);
    const completed = scope.all.filter(row => row.action === "CANCEL" && row.state === "CANCEL_CONFIRMED");
    if (funding.chargedCredits !== scope.stamp.credit.charged || funding.alreadyRefundedCredits !== scope.stamp.credit.refunded + completed.length * scope.unitRefund || funding.refundableCredits < scope.unitRefund) return refuse("FUNDING_CHANGED");
    // Provider cancellation is durably proven; temporary NULL is private to
    // this refund transaction. Never weaken the shared legacy refund guard.
    await tx.scheduledPost.update({ where: { id: input.scheduledPostId }, data: { publishTransport: null } });
    const refund = await refundCreditsInTx(tx, { userId: input.userId, refType: "SCHEDULED_POST", refId: input.scheduledPostId, credits: scope.unitRefund, idempotencyKey: `swello:remote-cancel:${op.id}`, memo: "Confirmed Swello target cancellation" });
    if (!refund.ok) return refuse("FUNDING_CHANGED");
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
  const config = await swelloScheduleDispatchConfig();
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
    if (!(await swelloScheduleDispatchConfig())) { stopped = true; break; }
    const claimed = await prisma.$transaction(async tx => {
      const scope = await scopeInTx(tx, input, true);
      const schedule = scope.group.find(op => op.id === scheduleId)!;
      const existing = scope.all.find(op => op.action === "CANCEL" && op.accountMappingId === schedule.accountMappingId);
      if (existing) {
        if (existing.state === "INTENT" && !existing.firstAttemptAt && !existing.attemptToken && !existing.leaseExpiresAt && ["CANCELLATION_REQUESTED", "DISABLED_BEFORE_SEND"].includes(existing.refusalCode ?? "")) {
          const resumed = await tx.swelloOperation.update({ where: { id: existing.id }, data: { state: "CANCEL_ATTEMPTING", firstAttemptAt: new Date(), attemptToken: randomUUID(), leaseExpiresAt: new Date(Date.now() + 30_000), refusalCode: null, version: { increment: 1 } } });
          return { op: resumed, send: true };
        }
        // The SAME rule the clock-driven sweep applies (`LEASE_RULES`,
        // operation-journal.ts). One row, one expiry rule, one place.
        const dead = existing.leaseExpiresAt && existing.leaseExpiresAt.getTime() <= Date.now()
          ? swelloExpiredLeaseState(existing.action, existing.state) : null;
        if (dead) {
          const expired = await tx.swelloOperation.update({ where: { id: existing.id }, data: { state: dead, version: { increment: 1 } } });
          return { op: expired, send: false };
        }
        return { op: existing, send: false };
      }
      return refuse("INVALID_GROUP");
    }, options);
    if (claimed.send) {
      const sendConfig = await swelloScheduleDispatchConfig();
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

// ─────────────────────────────────────────────────────────────────────────────
// THE PATCH / REPLACEMENT PROTOCOL (owner ruling 3, 2026-09-10)
//
// A mutation is an OPERATION: its own journal row, its own immutable revision,
// its own immutable request identity. It is not a field write that happens to
// call a provider. Four rules hold this together, and every one of them exists
// because breaking it loses money or double-posts:
//
//  1. ONE REVISION AT A TIME. `prepareSwelloOperationInTx` refuses while any
//     operation for the scope is non-terminal, and the journal's unique
//     (post, mapping, action, revision) makes two racing edits serialize
//     instead of interleaving into a torn caption.
//  2. NEVER INFER SUCCESS. A 2xx moves the row to PATCH_OBSERVED, which is
//     evidence, not a verdict. Only a supported readback of the KNOWN remote
//     post id may move it to RECEIPT_CONFIRMED.
//  3. UNKNOWN IS A STATE, NOT AN ERROR. A failed or unconfirmable attempt stays
//     retryable with the SAME immutable key and the SAME request hash; the
//     local row does not move.
//  4. LOCAL STATE MOVES LAST, AND ONLY ALL AT ONCE. The post's caption/time is
//     rewritten only when EVERY sibling of that revision is confirmed.
// ─────────────────────────────────────────────────────────────────────────────

type MutationScope = Awaited<ReturnType<typeof scopeInTx>>;
type PatchBody = z.infer<typeof patchBodySchema>;

/** The remote state this mutation is a diff against: the paid stamp, with every
 * CONFIRMED earlier revision for THIS account replayed in revision order. A
 * sibling whose earlier revision was refused therefore keeps its own history. */
function confirmedRemoteState(scope: MutationScope, accountMappingId: string): { caption: string; scheduled_for: string } {
  let caption = scope.stamp.source.caption;
  let scheduled_for = scope.stamp.source.scheduledAt;
  const applied = scope.all
    .filter(row => row.action === "PATCH" && row.accountMappingId === accountMappingId && row.state === "RECEIPT_CONFIRMED")
    .sort((left, right) => left.revision - right.revision);
  for (const row of applied) {
    const body = patchBodySchema.parse(row.requestBody);
    if (body.patch.caption !== undefined) caption = body.patch.caption;
    if (body.patch.scheduled_for !== undefined) scheduled_for = body.patch.scheduled_for;
  }
  return { caption, scheduled_for };
}

/**
 * The group's shared mutation revision.
 *
 * ⚠️ AN UNRESOLVED REVISION IS RESUMED, NOT SUPERSEDED. If any operation of the
 * highest revision is still in flight or UNKNOWN, this returns THAT revision, so
 * a retry rebuilds the identical request body and `prepareSwelloOperationInTx`
 * hands back the SAME row — same immutable key, same request hash. Minting a new
 * revision on top of an unknown one would leave the unknown one free to land
 * afterwards and silently undo the newer edit.
 *
 * ⚠️ THE REVISION IS THE GROUP'S, NOT EACH ACCOUNT'S — AND THIS IS A FIX.
 * It used to take the highest revision PER ACCOUNT and refuse MUTATION_STALE
 * unless every account agreed. But `applySwelloPostMutation` deliberately mints
 * NO row for an account with nothing to change (the NO_CHANGE skip below): fix a
 * caption that only differs on one of two accounts and the accounts are left at
 * revisions 1 and 0 — a divergence this function then refused FOREVER, with no
 * path out. The post's whole mutation protocol was bricked by a successful edit.
 *
 * Per-account divergence is not a danger, because the DIFF is per account:
 * `confirmedRemoteState` replays only that account's CONFIRMED history, so an
 * account that sat out revision 3 still gets a correct diff at revision 4 — that
 * is exactly how a torn revision re-converges. What must not be built on is an
 * UNRESOLVED revision, and that is the check below, unchanged.
 */
function mutationRevision(scope: MutationScope, baseRevision?: number): number {
  if (!scope.confirmed.length) return refuse("GROUP_NOT_CONFIRMED");
  const patches = scope.all.filter(row => row.action === "PATCH");
  const latestRevision = patches.reduce((highest, row) => Math.max(highest, row.revision), 0);
  const unresolved = patches.some(row => row.revision === latestRevision && !TERMINAL_PATCH_STATES.has(row.state));
  if (unresolved) {
    if (baseRevision !== undefined && baseRevision !== latestRevision) return refuse("MUTATION_STALE");
    return latestRevision;
  }
  return nextSwelloMutationRevision({ latestRevision, baseRevision: baseRevision ?? latestRevision });
}

/** A revision that ended with its siblings disagreeing: the same post now carries
 * different captions/times on different accounts at the provider. Never `null`
 * silently — see `confirmSwelloPostMutation`. */
export type SwelloRevisionDivergence = { revision: number; confirmed: string[]; contradicted: string[] };
export type SwelloPostMutationOutcome = { operationId: string; state: string; verdict: SwelloMutationVerdict | null; divergence: SwelloRevisionDivergence | null };
export type SwelloPostMutationResult =
  | { status: "DISABLED" | "NO_CHANGE"; revision: null; results: [] }
  | { status: "RESULTS"; revision: number; results: SwelloPostMutationOutcome[] };

/**
 * Change the caption and/or time of a Swello-owned post through the provider's
 * documented PATCH, then CONFIRM by supported readback before anything local
 * moves. No configuration/key means no database work and no HTTP at all.
 *
 * ⚠️ This never falls back to cancel-and-recreate on its own. A degraded flow
 * that needs a replacement must go through `authorizeSwelloPostReplacement`,
 * which demands CONFIRMED cancellation of every sibling first.
 */
export async function applySwelloPostMutation(
  input: Scope & { next: { description?: string; hashtags?: string | null; scheduledAt?: string }; baseRevision?: number },
  dependencies: { fetch?: typeof fetch } = {},
): Promise<SwelloPostMutationResult> {
  const config = await swelloScheduleDispatchConfig();
  if (!config) return { status: "DISABLED", revision: null, results: [] };
  const prepared = await prisma.$transaction(async tx => {
    const scope = await scopeInTx(tx, input, true, false, true);
    // Cancellation is a one-way door for the group (see the stop-marker note on
    // cancelRemoteSwelloPost). Once it is open, nothing may edit the posts.
    if (scope.all.some(op => op.action === "CANCEL")) return refuse("CANCELLATION_STARTED");
    // A partially confirmed group has siblings whose remote state is unknown.
    // Patching only the confirmed ones would leave the same post carrying two
    // different captions across accounts, so the whole group must be settled.
    if (scope.confirmed.length !== scope.group.length) return refuse("GROUP_NOT_CONFIRMED");
    const revision = mutationRevision(scope, input.baseRevision);
    const campaign = await tx.campaign.findUnique({ where: { id: scope.post.campaignId! }, select: { defaultHashtags: true } });
    if (!campaign) return refuse("NOT_FOUND");
    const local = {
      description: input.next.description ?? scope.post.description,
      hashtags: input.next.hashtags !== undefined ? input.next.hashtags : scope.post.hashtags,
      scheduledAt: input.next.scheduledAt ?? scope.post.scheduledAt.toISOString(),
    };
    if (!Number.isFinite(Date.parse(local.scheduledAt))) return refuse("INVALID_GROUP");
    // The SAME caption chokepoint the paid authorization used
    // (lib/swello/authorization.ts:112). A mutation must never compose a caption
    // a different way from the schedule it is editing.
    const caption = buildFinalCaption(local.description, local.hashtags, campaign.defaultHashtags);
    const operationIds: string[] = [];
    for (const schedule of scope.confirmed) {
      const source = scope.stamp.source.targets.find(target => target.accountMappingId === schedule.accountMappingId)!;
      const previous = confirmedRemoteState(scope, schedule.accountMappingId);
      let patch: SwelloPatchIntent;
      try {
        patch = buildSwelloPatchIntent(previous, { caption, scheduled_for: local.scheduledAt });
      } catch (error) {
        // Nothing to change for THIS account is not a failure of the request.
        if (error instanceof SwelloMutationRefusal && error.reason === "NO_CHANGE") continue;
        throw error;
      }
      const body: PatchBody = {
        kind: PATCH_KIND, scheduleOperationId: schedule.id,
        remoteContentId: schedule.remoteContentId!, remotePostId: schedule.remotePostId!,
        platform: source.platform.toLowerCase(), patch, previous, local,
      };
      const operation = await prepareSwelloOperationInTx(tx, {
        userId: input.userId, scheduledPostId: input.scheduledPostId,
        accountMappingId: schedule.accountMappingId, action: "PATCH", revision,
        requestBody: body as unknown as Prisma.InputJsonObject,
      });
      operationIds.push(operation.id);
    }
    return { revision, operationIds };
  }, options);
  if (!prepared.operationIds.length) return { status: "NO_CHANGE", revision: null, results: [] };

  const results: SwelloPostMutationOutcome[] = [];
  for (const operationId of prepared.operationIds) {
    if (!(await swelloScheduleDispatchConfig())) break;
    const claimed = await prisma.$transaction(async tx => {
      await scopeInTx(tx, input, true, false, true);
      await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE id=${operationId} FOR UPDATE`;
      const current = await tx.swelloOperation.findUniqueOrThrow({ where: { id: operationId } });
      if (current.action !== "PATCH") return refuse("INVALID_GROUP");
      if (current.state === "INTENT" && !current.firstAttemptAt && !current.attemptToken && !current.leaseExpiresAt) {
        const leased = await tx.swelloOperation.update({ where: { id: current.id }, data: { state: "PATCH_ATTEMPTING", firstAttemptAt: new Date(), attemptToken: randomUUID(), leaseExpiresAt: new Date(Date.now() + 30_000), refusalCode: null, version: { increment: 1 } } });
        return { op: leased, send: true };
      }
      // A lease that ran out is UNKNOWN, never INTENT: a crash just before the
      // request is deliberately indistinguishable from one just after it. The
      // rule is the shared one (`LEASE_RULES`, operation-journal.ts), so the
      // sweep on a clock and this claim on a caller can never disagree.
      const dead = current.leaseExpiresAt && current.leaseExpiresAt.getTime() <= Date.now()
        ? swelloExpiredLeaseState(current.action, current.state) : null;
      if (dead) {
        const expired = await tx.swelloOperation.update({ where: { id: current.id }, data: { state: dead, version: { increment: 1 } } });
        return { op: expired, send: false };
      }
      // PATCH_UNKNOWN keeps the same immutable key and request hash. It is
      // resolved by readback below, never by a second blind PATCH from here.
      return { op: current, send: false };
    }, options);
    if (claimed.send) {
      const sendConfig = await swelloScheduleDispatchConfig();
      if (!sendConfig) {
        // Provably no HTTP ran: persist an explicitly unsent intent so the same
        // immutable key can be resumed, not an uncertain attempt.
        await prisma.swelloOperation.updateMany({ where: { id: claimed.op.id, state: "PATCH_ATTEMPTING", attemptToken: claimed.op.attemptToken }, data: { state: "INTENT", firstAttemptAt: null, attemptToken: null, leaseExpiresAt: null, refusalCode: "DISABLED_BEFORE_SEND", version: { increment: 1 } } });
        break;
      }
      const body = patchBodySchema.parse(claimed.op.requestBody);
      let state = "PATCH_UNKNOWN";
      let refusalCode: string | null = null;
      try {
        const client = new SwelloClient({ ...sendConfig, timeoutMs: 10_000 }, dependencies);
        await client.patch(body.remoteContentId, body.patch, claimed.op.idempotencyKey);
        // A 2xx is evidence that a request was accepted, NOT that the change
        // landed. Only readback promotes this row (contract correction,
        // docs/integrations/SWELLO-REMAINING-CUTOVER.md).
        state = "PATCH_OBSERVED";
      } catch (error) {
        // REFUSED is thrown BEFORE any fetch (client.ts:86 input validation,
        // client.ts:124-130 backoff), so no remote write can exist.
        if (error instanceof SwelloError && error.outcome === "REFUSED") { state = "INTENT"; refusalCode = "REFUSED_BEFORE_SEND"; }
      }
      await prisma.swelloOperation.updateMany({
        where: { id: claimed.op.id, state: "PATCH_ATTEMPTING", attemptToken: claimed.op.attemptToken },
        data: state === "INTENT"
          ? { state, firstAttemptAt: null, attemptToken: null, leaseExpiresAt: null, refusalCode, version: { increment: 1 } }
          : { state, ...(state === "PATCH_OBSERVED" ? { receiptObservedAt: new Date() } : {}), version: { increment: 1 } },
      });
    }
    results.push(await confirmSwelloPostMutation(input, operationId, dependencies));
  }
  return { status: "RESULTS", revision: prepared.revision, results };
}

/**
 * Resolve ONE mutation operation by supported readback of its known remote post
 * id. Idempotent and safe to re-run: it performs a GET, never a second PATCH.
 *
 * CONFIRMED promotes the row and — once every sibling of the revision agrees —
 * transitions local state. CONTRADICTED means the change provably did not land.
 * Anything else leaves the row UNKNOWN, which is a state, not a failure.
 */
export async function confirmSwelloPostMutation(
  input: Scope,
  operationId: string,
  dependencies: { fetch?: typeof fetch } = {},
): Promise<SwelloPostMutationOutcome> {
  const config = await swelloScheduleDispatchConfig();
  const operation = await prisma.swelloOperation.findUnique({ where: { id: operationId } });
  if (!operation || operation.action !== "PATCH" || operation.scheduledPostId !== input.scheduledPostId) return refuse("INVALID_GROUP");
  if (!config || TERMINAL_PATCH_STATES.has(operation.state) || operation.state === "INTENT") return { operationId, state: operation.state, verdict: null, divergence: null };
  const body = patchBodySchema.parse(operation.requestBody);
  let readback: Record<string, unknown> | null = null;
  try {
    const client = new SwelloClient({ ...config, timeoutMs: 10_000 }, dependencies);
    readback = await client.findPostById(body.remotePostId, { remoteAccountId: operation.remoteAccountId }) as unknown as Record<string, unknown> | null;
  } catch {
    // A failed read is not a failed mutation. Stay UNKNOWN and retryable.
    return { operationId, state: operation.state, verdict: null, divergence: null };
  }
  const verdict = evaluateSwelloPatchReadback({ remotePostId: body.remotePostId, intent: body.patch, previous: body.previous, readback });
  if (verdict === "INDETERMINATE") return { operationId, state: operation.state, verdict, divergence: null };
  const proof = patchProofSchema.parse({
    kind: "swello-patch-proof-v1", verdict,
    remoteContentId: body.remoteContentId, remotePostId: body.remotePostId,
    remoteStatus: typeof readback?.status === "string" ? readback.status : null,
  });
  return prisma.$transaction(async tx => {
    const scope = await scopeInTx(tx, input, true, false, true);
    await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE id=${operationId} FOR UPDATE`;
    const current = await tx.swelloOperation.findUniqueOrThrow({ where: { id: operationId } });
    if (current.version !== operation.version || current.requestHash !== operation.requestHash) return { operationId, state: current.state, verdict: null, divergence: null };
    if (TERMINAL_PATCH_STATES.has(current.state)) return { operationId, state: current.state, verdict: null, divergence: null };
    const settled = verdict === "CONTRADICTED" ? "REFUSED" : "RECEIPT_CONFIRMED";
    await tx.swelloOperation.update({
      where: { id: current.id },
      data: settled === "REFUSED"
        ? { state: settled, refusalCode: "MUTATION_NOT_APPLIED", authorizationSnapshot: proof, version: { increment: 1 } }
        : { state: settled, receiptConfirmedAt: new Date(), remoteStatus: proof.remoteStatus, remoteObservedAt: new Date(), authorizationSnapshot: proof, version: { increment: 1 } },
    });
    // Local state moves ONLY when the whole revision is confirmed: a post whose
    // caption changed on one account and not another must not display either
    // caption as if it were the truth on both.
    //
    // ⛳ AND THE OTHER HALF OF THAT SENTENCE, WHICH USED TO BE MISSING. When the
    // revision finishes with its siblings DISAGREEING — one confirmed, one
    // CONTRADICTED — the accounts are torn at the provider. The old code just
    // evaluated `siblings.every(...)` to `false` and returned, leaving no marker
    // on the journal and no signal anyone could ever see.
    //
    // ⚠️ THE CHECK RUNS ON BOTH VERDICTS, DELIBERATELY. The row that settles
    // LAST is as likely to be the contradicted one as the confirmed one, and a
    // divergence noticed only when the confirmation happens to come last is a
    // divergence missed half the time.
    //
    // The path out is the NEXT revision: `confirmedRemoteState` replays each
    // account's OWN confirmed history, so the following mutation sends the
    // account-specific diff that re-converges them.
    const revisionRows = [
      ...scope.all.filter(row => row.action === "PATCH" && row.revision === current.revision && row.id !== current.id)
        .map(row => ({ id: row.id, state: row.state })),
      { id: current.id, state: settled },
    ];
    const outcome = evaluateSwelloRevisionOutcome(revisionRows);
    if (outcome === "APPLIED") {
      const applied = await tx.scheduledPost.updateMany({
        where: { id: input.scheduledPostId, userId: input.userId, publishTransport: "SWELLO", status: "SCHEDULED" },
        data: { description: body.local.description, hashtags: body.local.hashtags, scheduledAt: new Date(body.local.scheduledAt) },
      });
      if (applied.count !== 1) return refuse("TARGET_CHANGED");
    }
    if (outcome === "DIVERGED") {
      const divergence: SwelloRevisionDivergence = {
        revision: current.revision,
        confirmed: revisionRows.filter(row => row.state === "RECEIPT_CONFIRMED").map(row => row.id).sort(),
        contradicted: revisionRows.filter(row => row.state !== "RECEIPT_CONFIRMED").map(row => row.id).sort(),
      };
      // Diagnostic, durable and idempotent: only rows that carry no refusal
      // evidence of their own are stamped, so a CONTRADICTED sibling keeps its
      // `MUTATION_NOT_APPLIED` and nothing is overwritten on a re-run.
      await tx.swelloOperation.updateMany({
        where: { scheduledPostId: input.scheduledPostId, action: "PATCH", revision: current.revision, state: "RECEIPT_CONFIRMED", refusalCode: null },
        data: { refusalCode: "REVISION_DIVERGED", version: { increment: 1 } },
      });
      return { operationId, state: settled, verdict, divergence };
    }
    return { operationId, state: settled, verdict, divergence: null };
  }, options);
}

export type SwelloReplacementAuthorization =
  | { status: "DISABLED" }
  | { status: "REFUSED"; reason: "NO_SIBLINGS" | "CANCELLATION_NOT_CONFIRMED" | "STATE_MOVED" | "ALREADY_AUTHORIZED"; unconfirmed: string[] }
  | { status: "AUTHORIZED"; confirmed: string[]; grant: { fingerprint: string; revision: number; expiresAt: Date; operationIds: string[] } };

/** A grant that can still authorize something: live, or already spent. An
 * EXPIRED grant is neither — it is a dead record, and a fresh authorization may
 * be minted over it at the next grant revision. */
function grantStillCounts(op: { state: string; leaseExpiresAt: Date | null }, now: Date): boolean {
  if (op.state === SWELLO_REPLACEMENT_GRANT_CONSUMED) return true;
  return op.state === SWELLO_REPLACEMENT_GRANT_AUTHORIZED && !!op.leaseExpiresAt && op.leaseExpiresAt.getTime() > now.getTime();
}

/**
 * ⛳ THE DOUBLE-POST GATE. A replacement (new video, new accounts — anything the
 * documented PATCH cannot express) may only be created after EVERY original
 * sibling's cancellation is CONFIRMED BY READBACK of its known remote post id.
 *
 * ⚠️ IT RE-READS THE PROVIDER; a local CANCEL_CONFIRMED row is necessary but not
 * sufficient. A DELETE 2xx, a missing post in the feed, or a read that failed
 * are all UNCONFIRMED here, and unconfirmed means NO replacement — because the
 * failure mode on the other side of this gate is the same video posted twice.
 *
 * This authorizes; it does not create. Minting the replacement post belongs to
 * the scheduling creation path, which owns the credit lineage.
 *
 * ⚠️ AND AUTHORIZING IS A WRITE, NOT A RETURN VALUE. This function used to open
 * a transaction only to snapshot the group, CLOSE it, perform N provider GETs
 * with NO LOCK HELD, and hand back `{status:'AUTHORIZED'}` — a value bound to
 * nothing, expiring never, recorded nowhere. Two concurrent callers therefore
 * both received one, each minted a replacement, and the creator's video went out
 * TWICE. Three things fix that, and all three are required:
 *
 *  1. BOUND. The readbacks are taken against a fingerprint of the exact journal
 *     rows they describe. Before anything is written, the fingerprint is
 *     recomputed under the post lock; if the state moved while the GETs ran, the
 *     evidence no longer describes this post and the authorization is REFUSED.
 *  2. SINGLE-USE AND DURABLE. The authorization is a journal row per sibling
 *     (`openSwelloReplacementGrantInTx`), so the database's unique
 *     `(post, mapping, action, revision)` — not luck — makes the SECOND
 *     concurrent authorization impossible, and a crash between authorizing and
 *     minting leaves a row rather than nothing. `prepareSwelloOperationInTx`
 *     CONSUMES it by compare-and-set, so one grant mints at most one schedule.
 *  3. EXPIRING. `SWELLO_REPLACEMENT_AUTHORIZATION_TTL_MS`. An expired grant is
 *     REFUSED at consume time, never silently honoured.
 */
export async function authorizeSwelloPostReplacement(
  input: Scope,
  dependencies: { fetch?: typeof fetch } = {},
): Promise<SwelloReplacementAuthorization> {
  const config = await swelloScheduleDispatchConfig();
  if (!config) return { status: "DISABLED" };
  const openedAt = new Date();
  const snapshot = await prisma.$transaction(async tx => {
    const scope = await scopeInTx(tx, input);
    const grants = scope.all.filter(op => op.action === SWELLO_REPLACE_ACTION);
    return {
      fingerprint: swelloReplacementFingerprint(scope.all),
      // A live or already-spent grant means someone else holds (or held) this
      // post's replacement authority. Never issue a second one beside it.
      blocked: grants.some(op => grantStillCounts(op, openedAt)),
      // Grants get their own revision line, so a grant that EXPIRED unused can
      // be superseded without colliding with its own dead row.
      grantRevision: grants.reduce((highest, op) => Math.max(highest, op.revision), 0) + 1,
      siblings: scope.group.map(op => ({ operationId: op.id, accountMappingId: op.accountMappingId, remotePostId: op.remotePostId, remoteAccountId: op.remoteAccountId })),
    };
  }, options);
  if (snapshot.blocked) return { status: "REFUSED", reason: "ALREADY_AUTHORIZED", unconfirmed: [] };
  const client = new SwelloClient({ ...config, timeoutMs: 10_000 }, dependencies);
  const siblings: Array<{ remotePostId: string; verdict: SwelloMutationVerdict }> = [];
  for (const op of snapshot.siblings) {
    // A sibling with no remote id was never observed at the provider. It is
    // UNRESOLVED, not cancelled, so it can never authorize a replacement.
    if (!op.remotePostId) return { status: "REFUSED", reason: "CANCELLATION_NOT_CONFIRMED", unconfirmed: [] };
    let verdict: SwelloMutationVerdict = "INDETERMINATE";
    try {
      const readback = await client.findPostById(op.remotePostId, { remoteAccountId: op.remoteAccountId }) as unknown as Record<string, unknown> | null;
      verdict = evaluateSwelloCancellationReadback({ remotePostId: op.remotePostId, readback });
    } catch {
      // A read that failed proves nothing about the post. INDETERMINATE.
    }
    siblings.push({ remotePostId: op.remotePostId, verdict });
  }
  const decision = authorizeSwelloReplacement(siblings);
  if (!decision.allowed) return { status: "REFUSED", reason: decision.reason, unconfirmed: decision.unconfirmed };
  const expiresAt = new Date(Date.now() + SWELLO_REPLACEMENT_AUTHORIZATION_TTL_MS);
  try {
    const operationIds = await prisma.$transaction(async tx => {
      const scope = await scopeInTx(tx, input);
      // The gate's whole point: what the GETs proved must still be true HERE,
      // under the lock, before a single grant row exists.
      if (swelloReplacementFingerprint(scope.all) !== snapshot.fingerprint) return null;
      if (scope.all.some(op => op.action === SWELLO_REPLACE_ACTION && grantStillCounts(op, new Date()))) return "ALREADY" as const;
      const ids: string[] = [];
      for (const sibling of snapshot.siblings) {
        const grant = await openSwelloReplacementGrantInTx(tx, {
          userId: input.userId, scheduledPostId: input.scheduledPostId,
          accountMappingId: sibling.accountMappingId, revision: snapshot.grantRevision,
          scheduleOperationId: sibling.operationId, fingerprint: snapshot.fingerprint,
          confirmed: decision.confirmed, expiresAt,
        });
        ids.push(grant.id);
      }
      return ids;
    }, options);
    if (operationIds === null) return { status: "REFUSED", reason: "STATE_MOVED", unconfirmed: [] };
    if (operationIds === "ALREADY") return { status: "REFUSED", reason: "ALREADY_AUTHORIZED", unconfirmed: [] };
    return { status: "AUTHORIZED", confirmed: decision.confirmed, grant: { fingerprint: snapshot.fingerprint, revision: snapshot.grantRevision, expiresAt, operationIds } };
  } catch (error) {
    // Losing the INSERT race is the gate working, not a fault. Everything else
    // is a real failure and must not be turned into a quiet refusal.
    if (error instanceof SwelloJournalRefusal && error.reason === "REPLACEMENT_IN_FLIGHT") return { status: "REFUSED", reason: "ALREADY_AUTHORIZED", unconfirmed: [] };
    throw error;
  }
}
