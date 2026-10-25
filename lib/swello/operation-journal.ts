import { createHash, randomUUID } from "node:crypto";
import { Prisma, type SwelloOperation } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isCreatorCapable } from "@/lib/creator/capability";
import { normalizeConfirmationWarningCodes } from "./confirmation-warning-codes";
import { swelloBodyCarriesSignedUrl } from "./media-url";
import { currentSwelloScheduleGroup, hasSwelloScheduleReceipt, isDeadSwelloSchedule, isTiedToSwelloSchedule, SWELLO_RETRY_PREFIX } from "./errors";

// No transport, credits, notifications, or legacy handoff imports. Callers must
// still enforce final-video/approval/plan/capability gates before any dispatch.
export const SWELLO_REPLAY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
/** A claim's lease: how long one attempt owns its operation (remote-edit.ts reads it back). */
export const SWELLO_LEASE_MS = 30_000;
const ACTIONS = ["SCHEDULE", "PATCH", "CANCEL"] as const;
export type SwelloOperationAction = typeof ACTIONS[number];
export class SwelloJournalRefusal extends Error {
  constructor(readonly reason: "INVALID_INPUT" | "SCOPE_CHANGED" | "PAYLOAD_CHANGED" | "OPERATION_PENDING" | "STALE_ATTEMPT" | "RECEIPT_MISMATCH") {
    super(`Swello journal refused: ${reason}`);
  }
}
const refuse = (reason: SwelloJournalRefusal["reason"]): never => { throw new SwelloJournalRefusal(reason); };

/** Stable JSON, retaining array order and rejecting lossy/non-JSON values. The
 * digest is internal integrity data, not an authentication or privacy boundary. */
export function canonicalSwelloRequest(value: unknown): string {
  const seen = new Set<object>();
  function encode(v: unknown): string {
    if (v === null || typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
    if (typeof v === "number" && Number.isFinite(v)) return JSON.stringify(v);
    if (typeof v !== "object" || v === null || seen.has(v)) return refuse("INVALID_INPUT");
    if (!Array.isArray(v) && Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null) return refuse("INVALID_INPUT");
    seen.add(v);
    let result: string;
    if (Array.isArray(v)) {
      if (Object.keys(v).length !== v.length) return refuse("INVALID_INPUT");
      result = `[${v.map(encode).join(",")}]`;
    } else result = `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${encode((v as Record<string, unknown>)[k])}`).join(",")}}`;
    seen.delete(v);
    return result;
  }
  const result = encode(value);
  if (Buffer.byteLength(result) > 64 * 1024) return refuse("INVALID_INPUT");
  return result;
}

export function swelloRecoveryPolicy(operation: Pick<SwelloOperation, "state" | "firstAttemptAt" | "leaseExpiresAt">, now: Date) {
  if (!Number.isFinite(now.getTime())) return refuse("INVALID_INPUT");
  if (operation.state === "INTENT") return "FIRST_ATTEMPT" as const;
  if (["RECEIPT_CONFIRMED", "REFUSED", "CONFIRMATION_REQUIRED"].includes(operation.state)) return "TERMINAL" as const;
  if (operation.state === "ATTEMPTING" && operation.leaseExpiresAt && operation.leaseExpiresAt > now) return "IN_FLIGHT" as const;
  // Even inside the replay window, this journal never authorizes a blind retry.
  // After expiry, exact-reference reconciliation/manual review is mandatory.
  if (!operation.firstAttemptAt || now.getTime() - operation.firstAttemptAt.getTime() >= SWELLO_REPLAY_WINDOW_MS) return "RECONCILE_EXPIRED" as const;
  return "RECONCILE" as const;
}

type Tx = Prisma.TransactionClient;
const options = { maxWait: 5_000, timeout: 10_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };
async function lockTarget(tx: Tx, postId: string, mappingId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`swello-operation:${postId}:${mappingId}`}, 0))`;
}
export async function lockSwelloOperationScopeInTx(tx: Tx, postId: string, mappingId: string, userId: string) {
  // Lock the actual ownership rows through commit; a mapping tombstone never
  // revives an account. These locks contain no HTTP or other external calls.
  const mapping = await tx.swelloAccountMapping.findUnique({ where: { id: mappingId }, include: { creatorMapping: true, connectedAccount: true } });
  if (!mapping) return refuse("SCOPE_CHANGED");
  // Parent rows before child rows, matching account import including its cursor write.
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${mapping.creatorMapping.campaignId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${postId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "SwelloCreatorMapping" WHERE id=${mapping.creatorMappingId} FOR UPDATE`;
  if (mapping.connectedAccountId) await tx.$queryRaw`SELECT id FROM "ConnectedAccount" WHERE id=${mapping.connectedAccountId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "SwelloAccountMapping" WHERE id=${mappingId} FOR UPDATE`;
  const current = await tx.swelloAccountMapping.findUnique({ where: { id: mappingId }, include: { creatorMapping: { include: { campaign: true, creator: true } }, connectedAccount: true } });
  const post = await tx.scheduledPost.findUnique({ where: { id: postId }, select: { userId: true, campaignId: true } });
  if (!current || !post || current.creatorMappingId !== mapping.creatorMappingId || current.connectedAccountId !== mapping.connectedAccountId || current.creatorMapping.campaignId !== mapping.creatorMapping.campaignId) return refuse("SCOPE_CHANGED");
  const owner = current.creatorMapping, account = current.connectedAccount;
  if (owner.revokedAt || owner.creatorUserId !== userId || post.userId !== userId || post.campaignId !== owner.campaignId || owner.campaign.userId !== userId || owner.campaign.archivedAt || owner.campaign.fulfilment !== "BOOSTED" || !isCreatorCapable(owner.creator) || !account || account.disconnectedAt || account.userId !== userId || account.campaignId !== owner.campaignId || account.provider !== "PARTNER" || account.accessToken !== "" || account.providerAccountId !== String(current.remoteAccountId) || account.platformUserId !== `partner:swello:${current.remoteAccountId}` || account.platform !== current.platform || !current.schedulable) return refuse("SCOPE_CHANGED");
  return current;
}

export type PrepareSwelloOperationInput = {
  userId: string; scheduledPostId: string; accountMappingId: string;
  action: SwelloOperationAction; revision: number; requestBody: Prisma.InputJsonObject;
};

export function prepareSwelloOperation(input: PrepareSwelloOperationInput) {
  return prisma.$transaction(tx => prepareSwelloOperationInTx(tx, input), options);
}

/** Caller owns the transaction; acquire User→Campaign→Post before child/credit locks. */
export async function prepareSwelloOperationInTx(tx: Tx, input: PrepareSwelloOperationInput) {
  if (!input.userId || !input.scheduledPostId || !input.accountMappingId || !ACTIONS.includes(input.action) || !Number.isSafeInteger(input.revision) || input.revision < 1 || input.revision > 2_147_483_647) return refuse("INVALID_INPUT");
  if (!input.requestBody || Array.isArray(input.requestBody) || typeof input.requestBody !== "object") return refuse("INVALID_INPUT");
  // A presigned URL is a bearer credential: no body that holds one is ever
  // journaled. Sends sign the stamped storage path afresh (media-url.ts).
  if (swelloBodyCarriesSignedUrl(input.requestBody)) return refuse("INVALID_INPUT");
  const body = canonicalSwelloRequest(input.requestBody);
  const requestHash = createHash("sha256").update(body).digest("hex");
  const mapping = await lockSwelloOperationScopeInTx(tx, input.scheduledPostId, input.accountMappingId, input.userId);
  await lockTarget(tx, input.scheduledPostId, input.accountMappingId);
  const scope = { scheduledPostId: input.scheduledPostId, accountMappingId: input.accountMappingId };
  const previous = await tx.swelloOperation.findUnique({ where: { scheduledPostId_accountMappingId_action_revision: { ...scope, action: input.action, revision: input.revision } } });
  if (previous) {
    if (previous.requestHash !== requestHash || previous.remoteAccountId !== mapping.remoteAccountId) return refuse("PAYLOAD_CHANGED");
    return previous;
  }
  const rows = await tx.swelloOperation.findMany({ where: scope, orderBy: { id: "asc" } });
  let accepted: SwelloOperation | undefined;
  if (input.action === "SCHEDULE") {
    // A fresh revision is not permission to create a second remote
    // publication: it may replace only DEAD schedules (refused with nothing at
    // Swello, or cancelled there with proof), never a live or uncertain one.
    // A cancel Swello answered locked or unchanged is settled (no money moves
    // on it); one still in flight or holding unfinalized proof blocks (K4).
    if (rows.some(op => op.action === "SCHEDULE" && (op.revision > input.revision || !isDeadSwelloSchedule(op, rows))) ||
        rows.some(op => (op.action === "PATCH" && !["REFUSED", "RECEIPT_CONFIRMED"].includes(op.state)) || (op.action === "CANCEL" && !["CANCEL_CONFIRMED", "CANCEL_LOCKED", "CANCEL_UNCHANGED"].includes(op.state)))) return refuse("OPERATION_PENDING");
  } else {
    // An edit acts on the newest schedule's receipt, once nothing else is
    // pending on it. A validated POST receipt with remote IDs is enough (B4).
    const { group } = currentSwelloScheduleGroup(rows);
    accepted = group.find(op => hasSwelloScheduleReceipt(op) && !isDeadSwelloSchedule(op, rows));
    if (!accepted || rows.some(op => isTiedToSwelloSchedule(op, accepted!.id) && !(op.action === "PATCH" && ["REFUSED", "RECEIPT_CONFIRMED"].includes(op.state)))) return refuse("OPERATION_PENDING");
  }
  return tx.swelloOperation.create({ data: { ...scope, action: input.action, revision: input.revision, requestHash, requestBody: JSON.parse(body), remoteAccountId: mapping.remoteAccountId, ...(accepted ? { remoteContentId: accepted.remoteContentId, remotePostId: accepted.remotePostId } : {}), clientReference: `ripple-${randomUUID()}`, idempotencyKey: randomUUID() } });
}

/** A lease can be acquired only once. An expired lease becomes UNKNOWN, never
 * INTENT; a crash just before HTTP is intentionally indistinguishable from one
 * just after remote commit. Reconciliation, not an automatic POST, resolves it. */
export type SwelloExpectedClaim = { version: number; requestHash: string; action: "SCHEDULE" | "PATCH" };
export async function claimSwelloOperation(operationId: string, userId: string, now = new Date(), expected?: SwelloExpectedClaim) {
  if (!Number.isFinite(now.getTime())) return refuse("INVALID_INPUT");
  return prisma.$transaction(tx => claimSwelloOperationInTx(tx, operationId, userId, now, expected), options);
}

/** Low-level lease primitive. Transport callers must establish current source,
 * funding and complete authorization in this SAME transaction before using it.
 * The standalone wrapper remains for journal recovery/tests, not dispatch authority. */
export async function claimSwelloOperationInTx(tx: Tx, operationId: string, userId: string, now = new Date(), expected?: SwelloExpectedClaim) {
  if (!Number.isFinite(now.getTime())) return refuse("INVALID_INPUT");

    const first = await tx.swelloOperation.findUniqueOrThrow({ where: { id: operationId } });
    const mapping = await lockSwelloOperationScopeInTx(tx, first.scheduledPostId, first.accountMappingId, userId);
    await lockTarget(tx, first.scheduledPostId, first.accountMappingId);
    const current = await tx.swelloOperation.findUniqueOrThrow({ where: { id: operationId } });
    if (expected && (current.version !== expected.version || current.requestHash !== expected.requestHash || current.action !== expected.action)) return null;
    if (mapping.remoteAccountId !== current.remoteAccountId) return refuse("SCOPE_CHANGED");
    const policy = swelloRecoveryPolicy(current, now);
    if (policy !== "FIRST_ATTEMPT") {
      if (current.state === "ATTEMPTING" && policy !== "IN_FLIGHT") await tx.swelloOperation.update({ where: { id: current.id }, data: { state: "UNKNOWN", version: { increment: 1 } } });
      return null;
    }
    return tx.swelloOperation.update({ where: { id: current.id }, data: { state: "ATTEMPTING", firstAttemptAt: now, attemptToken: randomUUID(), leaseExpiresAt: new Date(now.getTime() + SWELLO_LEASE_MS), version: { increment: 1 } } });
}

/** An observed 2xx is NOT confirmed. This intentionally stores only stable
 * identifiers; no raw provider envelope, signed media URL, or caption in errors. */
export async function recordSwelloAttempt(input: {
  operationId: string; attemptToken: string; outcome: "UNKNOWN" | "REFUSED" | "RECEIPT_PENDING" | "CONFIRMATION_REQUIRED";
  remoteContentId?: number; remotePostId?: string; remoteScheduledFor?: Date;
  warningCodes?: string[]; expectedRequestHash?: string; expectedVersion?: number;
  /** A documented 429/503: park the uncertain attempt until `notBefore`. */
  retry?: { code: "RATE_LIMITED" | "TEMPORARILY_UNAVAILABLE"; notBefore: Date };
  /** K14: the reply said the posting partner skipped the Facebook cross-post.
   * Recorded as owed (facebookSkip) with the attempt, so the refund survives a
   * crash and is retried once a receipt holds. */
  facebookSkipped?: boolean;
}, now = new Date()) {
  if (!["UNKNOWN", "REFUSED", "RECEIPT_PENDING", "CONFIRMATION_REQUIRED"].includes(input.outcome) || !Number.isFinite(now.getTime())) return refuse("INVALID_INPUT");
  if (input.retry && (input.outcome !== "UNKNOWN" || !(input.retry.notBefore instanceof Date) || !Number.isFinite(input.retry.notBefore.getTime()) || !["RATE_LIMITED", "TEMPORARILY_UNAVAILABLE"].includes(input.retry.code))) return refuse("INVALID_INPUT");
  if (input.outcome === "CONFIRMATION_REQUIRED" && (input.remoteContentId !== undefined || input.remotePostId !== undefined)) return refuse("INVALID_INPUT");
  if (input.facebookSkipped && !["RECEIPT_PENDING", "UNKNOWN"].includes(input.outcome)) return refuse("INVALID_INPUT");
  const codes = input.warningCodes === undefined ? null : normalizeConfirmationWarningCodes(input.warningCodes);
  const hasEvidence = input.warningCodes !== undefined || input.expectedRequestHash !== undefined || input.expectedVersion !== undefined;
  if (hasEvidence && (input.outcome !== "CONFIRMATION_REQUIRED" || !codes || !input.expectedRequestHash || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion! < 0)) return refuse("INVALID_INPUT");
  if (input.remoteScheduledFor !== undefined && (input.outcome !== "RECEIPT_PENDING" || !(input.remoteScheduledFor instanceof Date) || !Number.isFinite(input.remoteScheduledFor.getTime()))) return refuse("INVALID_INPUT");
  if (input.outcome === "RECEIPT_PENDING" && (!Number.isInteger(input.remoteContentId) || input.remoteContentId! < 1 || input.remoteContentId! > 2_147_483_647 || !input.remotePostId?.trim())) return refuse("INVALID_INPUT");
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE id=${input.operationId} FOR UPDATE`;
    const current = await tx.swelloOperation.findUniqueOrThrow({ where: { id: input.operationId } });
    if (!current.attemptToken || current.attemptToken !== input.attemptToken) return refuse("STALE_ATTEMPT");
    if (input.outcome === "CONFIRMATION_REQUIRED" && current.action !== "SCHEDULE") return refuse("INVALID_INPUT");
    if (["RECEIPT_CONFIRMED", "REFUSED", "CONFIRMATION_REQUIRED"].includes(current.state)) return current;
    if (current.state === "RECEIPT_PENDING" && input.outcome !== "RECEIPT_PENDING") return current;
    if (hasEvidence && (current.version !== input.expectedVersion || current.requestHash !== input.expectedRequestHash || createHash("sha256").update(canonicalSwelloRequest(current.requestBody)).digest("hex") !== current.requestHash)) return refuse("STALE_ATTEMPT");
    if (input.outcome === "CONFIRMATION_REQUIRED" && (!current.firstAttemptAt || !["ATTEMPTING", "UNKNOWN"].includes(current.state) || current.remoteContentId !== null || current.remotePostId !== null || current.remoteScheduledFor !== null || current.receiptObservedAt !== null || current.receiptConfirmedAt !== null)) return refuse("RECEIPT_MISMATCH");
    if (input.outcome === "RECEIPT_PENDING" && current.remoteContentId !== null && (input.remoteContentId !== current.remoteContentId || input.remotePostId !== current.remotePostId)) return refuse("RECEIPT_MISMATCH");
    if (input.outcome === "RECEIPT_PENDING" && current.remoteScheduledFor && input.remoteScheduledFor && current.remoteScheduledFor.getTime() !== input.remoteScheduledFor.getTime()) return refuse("RECEIPT_MISMATCH");
    const retry = input.retry && current.state === "ATTEMPTING" && current.remoteContentId === null && current.remotePostId === null ? input.retry : undefined;
    return tx.swelloOperation.update({ where: { id: current.id }, data: { state: input.outcome, ...(retry ? { refusalCode: `${SWELLO_RETRY_PREFIX}${retry.code}`, leaseExpiresAt: retry.notBefore } : {}), ...(input.outcome === "CONFIRMATION_REQUIRED" ? { refusalCode: "NEEDS_CONFIRMATION", ...(codes ? { confirmationWarningEvidence: { codes, requestHash: current.requestHash, attemptToken: current.attemptToken, version: current.version + 1 } } : {}) } : {}), ...(input.outcome === "RECEIPT_PENDING" ? { remoteContentId: input.remoteContentId, remotePostId: input.remotePostId, receiptObservedAt: now, ...(input.remoteScheduledFor ? { remoteScheduledFor: input.remoteScheduledFor } : {}) } : {}), ...(input.facebookSkipped && !current.facebookSkip ? { facebookSkip: "OWED" } : {}), version: { increment: 1 } } });
  }, options);
}

/** Internal proof from independently verified known remote IDs in GET. A receipt
 * confirms acceptance only, never posted status, Facebook earnings, or credits.
 * PATCH/CANCEL readback semantics remain unknown and cannot be confirmed here. */
export type SwelloScheduleReceiptProof = {
  operationId: string; clientReference: string; remoteAccountId: number;
  remoteContentId: number; remotePostId: string;
};
export function confirmSwelloScheduleReceipt(input: SwelloScheduleReceiptProof, now = new Date()) {
  return prisma.$transaction(tx => confirmSwelloScheduleReceiptInTx(tx, input, now), options);
}

export async function confirmSwelloScheduleReceiptInTx(tx: Tx, input: SwelloScheduleReceiptProof, now = new Date(), shouldContinue: () => boolean = () => true) {
  if (!Number.isFinite(now.getTime()) || !Number.isInteger(input.remoteContentId) || input.remoteContentId < 1 || input.remoteContentId > 2_147_483_647 || !input.remotePostId.trim()) return refuse("INVALID_INPUT");
  await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE id=${input.operationId} FOR UPDATE`;
  const current = await tx.swelloOperation.findUniqueOrThrow({ where: { id: input.operationId } });
  if (current.action !== "SCHEDULE" || !current.firstAttemptAt || ["REFUSED", "CONFIRMATION_REQUIRED"].includes(current.state) || input.clientReference !== current.clientReference || input.remoteAccountId !== current.remoteAccountId || (current.remoteContentId !== null && (current.remoteContentId !== input.remoteContentId || current.remotePostId !== input.remotePostId))) return refuse("RECEIPT_MISMATCH");
  if (current.state === "RECEIPT_CONFIRMED") return current;
  if (!shouldContinue()) return current;
  return tx.swelloOperation.update({ where: { id: current.id }, data: { state: "RECEIPT_CONFIRMED", remoteContentId: input.remoteContentId, remotePostId: input.remotePostId, receiptConfirmedAt: now, version: { increment: 1 } } });
}

/** The one documented exception to "an attempt never becomes INTENT again":
 * a 429/503 (Swello: not processed) whose Retry-After has passed AND whose
 * GET /v1/posts?status=scheduled&since check found no such post. Same body and
 * reference; the dispatcher's full locked claim still runs before any HTTP. */
export async function releaseSwelloRetryInTx(tx: Tx, operationId: string, expectedVersion: number, now = new Date()) {
  await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE id=${operationId} FOR UPDATE`;
  const current = await tx.swelloOperation.findUnique({ where: { id: operationId } });
  if (!current || current.action !== "SCHEDULE" || current.state !== "UNKNOWN" || current.version !== expectedVersion || !current.refusalCode?.startsWith(SWELLO_RETRY_PREFIX) ||
      current.remoteContentId !== null || current.remotePostId !== null || current.receiptObservedAt !== null || !current.leaseExpiresAt || current.leaseExpiresAt > now) return null;
  return tx.swelloOperation.update({ where: { id: current.id }, data: { state: "INTENT", firstAttemptAt: null, attemptToken: null, leaseExpiresAt: null, refusalCode: null, version: { increment: 1 } } });
}
