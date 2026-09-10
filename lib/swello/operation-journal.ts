import { createHash, randomUUID } from "node:crypto";
import { Prisma, type SwelloOperation } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isCreatorCapable } from "@/lib/creator/capability";

// No transport, credits, notifications, or legacy handoff imports. Callers must
// still enforce final-video/approval/plan/capability gates before any dispatch.
export const SWELLO_REPLAY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const LEASE_MS = 30_000;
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
  const pending = await tx.swelloOperation.findFirst({ where: { ...scope, state: { notIn: ["REFUSED", "RECEIPT_CONFIRMED"] } } });
  if (pending) return refuse("OPERATION_PENDING");
  // A fresh revision is not permission to create a second remote publication.
  // Replacement requires a future verified cancellation workflow. Until that
  // contract exists, a confirmed schedule permanently blocks another schedule.
  const accepted = await tx.swelloOperation.findFirst({ where: { ...scope, action: "SCHEDULE", state: "RECEIPT_CONFIRMED" } });
  if ((input.action === "SCHEDULE" && accepted) || (input.action !== "SCHEDULE" && !accepted)) return refuse("OPERATION_PENDING");
  return tx.swelloOperation.create({ data: { ...scope, action: input.action, revision: input.revision, requestHash, requestBody: JSON.parse(body), remoteAccountId: mapping.remoteAccountId, ...(input.action !== "SCHEDULE" && accepted ? { remoteContentId: accepted.remoteContentId, remotePostId: accepted.remotePostId } : {}), clientReference: `ripple-${randomUUID()}`, idempotencyKey: randomUUID() } });
}

/** A lease can be acquired only once. An expired lease becomes UNKNOWN, never
 * INTENT; a crash just before HTTP is intentionally indistinguishable from one
 * just after remote commit. Reconciliation, not an automatic POST, resolves it. */
export type SwelloExpectedClaim = { version: number; requestHash: string; action: "SCHEDULE" };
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
    return tx.swelloOperation.update({ where: { id: current.id }, data: { state: "ATTEMPTING", firstAttemptAt: now, attemptToken: randomUUID(), leaseExpiresAt: new Date(now.getTime() + LEASE_MS), version: { increment: 1 } } });
}

/** The closed vocabulary of evidence a REFUSED attempt may carry. These are
 * OUR OWN observations, never provider free text: a raw refusal message could
 * contain a caption, a signed media URL or a key. `REFUSED_BEFORE_SEND` is the
 * only one produced today and it means exactly what the mutation protocol means
 * by it (remote-cancellation.ts:467): the client threw before issuing the
 * request, so no remote write can exist. */
export const SWELLO_ATTEMPT_REFUSAL_CODES = ["REFUSED_BEFORE_SEND"] as const;
export type SwelloAttemptRefusalCode = typeof SWELLO_ATTEMPT_REFUSAL_CODES[number];

/** An observed 2xx is NOT confirmed. This intentionally stores only stable
 * identifiers; no raw provider envelope, signed media URL, or caption in errors.
 *
 * REFUSED is terminal and is the ONLY outcome a later refund decision may ever
 * read, so it is accepted only from a caller that can name its evidence and
 * only onto a row carrying no acceptance evidence at all. Recording it does not
 * refund anything here: the refund action is an unbuilt owner ruling. */
export async function recordSwelloAttempt(input: {
  operationId: string; attemptToken: string; outcome: "UNKNOWN" | "REFUSED" | "RECEIPT_PENDING" | "CONFIRMATION_REQUIRED";
  remoteContentId?: number; remotePostId?: string; remoteScheduledFor?: Date; refusalCode?: SwelloAttemptRefusalCode;
}, now = new Date()) {
  if (!["UNKNOWN", "REFUSED", "RECEIPT_PENDING", "CONFIRMATION_REQUIRED"].includes(input.outcome) || !Number.isFinite(now.getTime())) return refuse("INVALID_INPUT");
  if (["CONFIRMATION_REQUIRED", "REFUSED"].includes(input.outcome) && (input.remoteContentId !== undefined || input.remotePostId !== undefined)) return refuse("INVALID_INPUT");
  if (input.refusalCode !== undefined && (input.outcome !== "REFUSED" || !SWELLO_ATTEMPT_REFUSAL_CODES.includes(input.refusalCode))) return refuse("INVALID_INPUT");
  if (input.remoteScheduledFor !== undefined && (input.outcome !== "RECEIPT_PENDING" || !(input.remoteScheduledFor instanceof Date) || !Number.isFinite(input.remoteScheduledFor.getTime()))) return refuse("INVALID_INPUT");
  if (input.outcome === "RECEIPT_PENDING" && (!Number.isInteger(input.remoteContentId) || input.remoteContentId! < 1 || input.remoteContentId! > 2_147_483_647 || !input.remotePostId?.trim())) return refuse("INVALID_INPUT");
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE id=${input.operationId} FOR UPDATE`;
    const current = await tx.swelloOperation.findUniqueOrThrow({ where: { id: input.operationId } });
    if (!current.attemptToken || current.attemptToken !== input.attemptToken) return refuse("STALE_ATTEMPT");
    if (input.outcome === "CONFIRMATION_REQUIRED" && current.action !== "SCHEDULE") return refuse("INVALID_INPUT");
    if (["RECEIPT_CONFIRMED", "REFUSED", "CONFIRMATION_REQUIRED"].includes(current.state)) return current;
    if (current.state === "RECEIPT_PENDING" && input.outcome !== "RECEIPT_PENDING") return current;
    // A definitive no-write outcome may never land on a row that already holds
    // acceptance evidence: that would turn an accepted schedule into a refund.
    if (["CONFIRMATION_REQUIRED", "REFUSED"].includes(input.outcome) && (!current.firstAttemptAt || !["ATTEMPTING", "UNKNOWN"].includes(current.state) || current.remoteContentId !== null || current.remotePostId !== null || current.remoteScheduledFor !== null || current.receiptObservedAt !== null || current.receiptConfirmedAt !== null)) return refuse("RECEIPT_MISMATCH");
    if (input.outcome === "RECEIPT_PENDING" && current.remoteContentId !== null && (input.remoteContentId !== current.remoteContentId || input.remotePostId !== current.remotePostId)) return refuse("RECEIPT_MISMATCH");
    if (input.outcome === "RECEIPT_PENDING" && current.remoteScheduledFor && input.remoteScheduledFor && current.remoteScheduledFor.getTime() !== input.remoteScheduledFor.getTime()) return refuse("RECEIPT_MISMATCH");
    return tx.swelloOperation.update({ where: { id: current.id }, data: { state: input.outcome, ...(input.outcome === "CONFIRMATION_REQUIRED" ? { refusalCode: "NEEDS_CONFIRMATION" } : {}), ...(input.outcome === "REFUSED" && input.refusalCode ? { refusalCode: input.refusalCode } : {}), ...(input.outcome === "RECEIPT_PENDING" ? { remoteContentId: input.remoteContentId, remotePostId: input.remotePostId, receiptObservedAt: now, ...(input.remoteScheduledFor ? { remoteScheduledFor: input.remoteScheduledFor } : {}) } : {}), version: { increment: 1 } } });
  }, options);
}

/** The abandoned-lease sweep, applying the SAME rule as the claim path
 * (`claimSwelloOperationInTx` above) on a clock instead of on a claimer: an
 * ATTEMPTING row whose lease is gone becomes UNKNOWN. Nothing else ever runs for
 * an operation whose caller died between the lease and `recordSwelloAttempt`, so
 * without this the row sits in ATTEMPTING forever and no reconciler can see it.
 *
 * UNKNOWN is not a failure, a refusal or a refund: it only says the outcome was
 * never observed. It never re-POSTs, never touches money, and never clears
 * firstAttemptAt (which would mint a fresh attempt out of a lost one). */
export async function expireSwelloOperationLeases(now = new Date(), limit = 25) {
  if (!Number.isFinite(now.getTime()) || !Number.isInteger(limit) || limit < 1 || limit > 100) return refuse("INVALID_INPUT");
  const rows = await prisma.swelloOperation.findMany({
    where: { state: "ATTEMPTING", OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] },
    select: { id: true }, orderBy: { id: "asc" }, take: limit,
  });
  let expired = 0;
  for (const row of rows) {
    expired += await prisma.$transaction(async tx => {
      // Re-read under the row lock. Between the scan and this transaction the
      // live attempt may have finished, or a new lease may have been granted.
      await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE id=${row.id} FOR UPDATE`;
      const current = await tx.swelloOperation.findUnique({ where: { id: row.id } });
      if (!current || current.state !== "ATTEMPTING" || swelloRecoveryPolicy(current, now) === "IN_FLIGHT") return 0;
      await tx.swelloOperation.update({ where: { id: current.id }, data: { state: "UNKNOWN", version: { increment: 1 } } });
      return 1;
    }, options);
  }
  return { scanned: rows.length, expired };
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
