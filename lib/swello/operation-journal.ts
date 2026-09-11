import { createHash, randomUUID } from "node:crypto";
import { Prisma, type SwelloOperation } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isCreatorCapable } from "@/lib/creator/capability";
import { SwelloError } from "./errors";
import {
  evaluateSwelloReplacementGrant,
  SWELLO_REPLACEMENT_GRANT_AUTHORIZED,
  SWELLO_REPLACEMENT_GRANT_CONSUMED,
  SWELLO_REPLACEMENT_GRANT_EXPIRED,
} from "./post-mutation-policy";

// No transport, credits, notifications, or legacy handoff imports. Callers must
// still enforce final-video/approval/plan/capability gates before any dispatch.
export const SWELLO_REPLAY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const LEASE_MS = 30_000;
/** `REPLACE` is not a request to the provider: it is the durable, single-use
 * REPLACEMENT GRANT (see `openSwelloReplacementGrantInTx`). It lives in this
 * table so the journal's `@@unique([scheduledPostId, accountMappingId, action,
 * revision])` is the thing that makes two concurrent authorizations impossible —
 * a database constraint, not a hope about timing. */
const ACTIONS = ["SCHEDULE", "PATCH", "CANCEL", "REPLACE"] as const;
export const SWELLO_REPLACE_ACTION = "REPLACE";
export type SwelloOperationAction = typeof ACTIONS[number];
export class SwelloJournalRefusal extends Error {
  constructor(readonly reason: "INVALID_INPUT" | "SCOPE_CHANGED" | "PAYLOAD_CHANGED" | "OPERATION_PENDING" | "STALE_ATTEMPT" | "RECEIPT_MISMATCH" | "REPLACEMENT_NOT_AUTHORIZED" | "REPLACEMENT_EXPIRED" | "REPLACEMENT_CONSUMED" | "REPLACEMENT_STATE_MOVED" | "REPLACEMENT_IN_FLIGHT") {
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

// ─────────────────────────────────────────────────────────────────────────────
// ⛳ ONE EXPIRY RULE PER ROW, KEYED BY THE ROW'S OWN ACTION.
//
// There used to be TWO rules for the same row and they disagreed. The claim
// paths in the mutation protocol move a dead lease to `PATCH_UNKNOWN` /
// `CANCEL_UNKNOWN` (remote-cancellation.ts:248,438), while the clock-driven
// sweep below matched `state: "ATTEMPTING"` with NO action filter and wrote
// `UNKNOWN`. So a PATCH row could be resolved two different ways depending on
// who got there first, and — worse — the sweep's own liveness check went through
// `swelloRecoveryPolicy`, which only ever answers IN_FLIGHT for the literal
// state `ATTEMPTING`: a PATCH row with a LIVE lease would have been swept out
// from under the caller that was mid-request.
//
// This table is now the single rule, used by the sweep AND by the two claim
// paths. Adding an action means adding one row here, not a second policy.
// ─────────────────────────────────────────────────────────────────────────────
const LEASE_RULES: ReadonlyArray<{ action: SwelloOperationAction; attempting: string; expired: string }> = [
  { action: "SCHEDULE", attempting: "ATTEMPTING", expired: "UNKNOWN" },
  { action: "PATCH", attempting: "PATCH_ATTEMPTING", expired: "PATCH_UNKNOWN" },
  { action: "CANCEL", attempting: "CANCEL_ATTEMPTING", expired: "CANCEL_UNKNOWN" },
  // A replacement grant's `leaseExpiresAt` IS its authorization expiry. The
  // sweep only marks it; refusing an expired grant is `prepareSwelloOperationInTx`'s
  // job and does not depend on the sweep having run (a grant nobody swept is
  // still refused on its own expiry stamp).
  { action: "REPLACE", attempting: SWELLO_REPLACEMENT_GRANT_AUTHORIZED, expired: SWELLO_REPLACEMENT_GRANT_EXPIRED },
];

/** The state an abandoned row of THIS action and THIS state must become, or
 * `null` if the pair is not an expirable lease at all. Never `INTENT`: a crash
 * just before HTTP stays indistinguishable from one just after it. */
export function swelloExpiredLeaseState(action: string, state: string): string | null {
  const rule = LEASE_RULES.find(entry => entry.action === action);
  return rule && rule.attempting === state ? rule.expired : null;
}

/** True when the row is holding a lease that has NOT run out yet. A missing
 * expiry stamp is not liveness: an unbounded lease would pin the row forever. */
export function swelloLeaseIsLive(operation: { leaseExpiresAt: Date | null }, now: Date): boolean {
  return !!operation.leaseExpiresAt && Number.isFinite(operation.leaseExpiresAt.getTime()) && operation.leaseExpiresAt.getTime() > now.getTime();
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

// ─────────────────────────────────────────────────────────────────────────────
// ⛳ THE REPLACEMENT GRANT: WHAT THE AUTHORIZATION IS BOUND TO, AND HOW IT DIES
// ─────────────────────────────────────────────────────────────────────────────

/** The rows a replacement authorization is a statement ABOUT: the paid schedule
 * group and its cancellations. The grant rows themselves are excluded — a
 * fingerprint that included them could never be recomputed at consume time. */
export const SWELLO_FINGERPRINTED_ACTIONS: ReadonlyArray<string> = ["SCHEDULE", "CANCEL"];
export type SwelloFingerprintRow = Pick<SwelloOperation, "id" | "action" | "revision" | "state" | "version" | "remoteContentId" | "remotePostId">;

/**
 * ⛳ WHAT "THE EXACT STATE IT VERIFIED" MEANS, AS ONE STRING.
 *
 * `authorizeSwelloPostReplacement` proves one thing: every original sibling's
 * remote post reads back as cancelled. That proof is a statement about the
 * schedule rows (which remote post ids exist and in what state) and their cancel
 * rows. This digest is exactly those rows and nothing else, so:
 *
 *   · it changes if any of them moves — a re-attempt, a new receipt, a cancel
 *     row that flipped verdict, a sibling that gained a remote id — and a moved
 *     state means the readbacks no longer describe the post being replaced;
 *   · it does NOT change when the replacement mint legitimately adds new rows or
 *     flips the post's own status, so an honest minter is never refused for
 *     doing its own job.
 *
 * ⚠️ `version` is in the digest deliberately. Two rows can hold the same visible
 * state after a write-and-revert; the monotonic counter cannot.
 */
export function swelloReplacementFingerprint(rows: ReadonlyArray<SwelloFingerprintRow>): string {
  const relevant = rows
    .filter(row => SWELLO_FINGERPRINTED_ACTIONS.includes(row.action))
    .map(row => ({ id: row.id, action: row.action, revision: row.revision, state: row.state, version: row.version, remoteContentId: row.remoteContentId, remotePostId: row.remotePostId }))
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  if (!relevant.length) return refuse("INVALID_INPUT");
  if (new Set(relevant.map(row => row.id)).size !== relevant.length) return refuse("INVALID_INPUT");
  return createHash("sha256").update(canonicalSwelloRequest({ kind: "swello-replacement-fingerprint-v1", rows: relevant })).digest("hex");
}

/**
 * States in which an operation has REACHED A VERDICT and no longer blocks the
 * minting of the next one.
 *
 * ⚠️ This is a widening of exactly one case and it is not a weakening. The scan
 * used to be `notIn ["REFUSED","RECEIPT_CONFIRMED"]`, so a CANCEL row that had
 * reached its verdict (`CANCEL_${outcome}`, remote-cancellation.ts:190,210)
 * still read as in-flight forever — which would have made the replacement mint
 * below unreachable in every real case, since a replacement by definition
 * follows a completed cancellation. Everything genuinely unresolved —
 * `INTENT`, `ATTEMPTING`, `CANCEL_OBSERVED`, `CANCEL_UNKNOWN`, `PATCH_*`,
 * `RECEIPT_PENDING`, `UNKNOWN`, `CONFIRMATION_REQUIRED` — still blocks.
 */
export const SWELLO_TERMINAL_OPERATION_STATES: ReadonlyArray<string> = ["REFUSED", "RECEIPT_CONFIRMED", "CANCEL_CONFIRMED", "CANCEL_UNCHANGED", "CANCEL_LOCKED"];

const GRANT_KIND = "ripple-swello-replacement-grant-v1";
export type SwelloReplacementGrantBody = { kind: typeof GRANT_KIND; fingerprint: string; confirmed: string[]; scheduleOperationId: string };

/** Read the grant body back defensively. A row whose body is not a v1 grant is
 * not a grant, and a non-grant can never authorize anything. */
export function parseSwelloReplacementGrantBody(body: unknown): SwelloReplacementGrantBody | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  if (record.kind !== GRANT_KIND || typeof record.fingerprint !== "string" || !record.fingerprint.trim()) return null;
  if (typeof record.scheduleOperationId !== "string" || !record.scheduleOperationId.trim()) return null;
  if (!Array.isArray(record.confirmed) || record.confirmed.some(id => typeof id !== "string" || !id.trim())) return null;
  return { kind: GRANT_KIND, fingerprint: record.fingerprint, confirmed: record.confirmed as string[], scheduleOperationId: record.scheduleOperationId };
}

/**
 * ⛳ THE ONE WRITE THAT MAKES TWO CONCURRENT AUTHORIZATIONS IMPOSSIBLE.
 *
 * The caller has already proven, by provider readback, that every sibling's
 * cancellation is CONFIRMED. This turns that proof into a durable, single-use,
 * expiring grant — one row per sibling mapping, all in the caller's ONE
 * transaction. The journal's `@@unique([scheduledPostId, accountMappingId,
 * action, revision])` does the rest: the second concurrent authorization's
 * INSERT collides, its whole transaction rolls back, and it is refused. Neither
 * caller can proceed on the belief that it alone holds the authorization.
 *
 * ⚠️ Nothing here is a replacement. This authorizes; the SCHEDULE mint is still
 * `prepareSwelloOperationInTx`, which CONSUMES the grant under the same locks.
 */
export async function openSwelloReplacementGrantInTx(tx: Tx, input: {
  userId: string; scheduledPostId: string; accountMappingId: string; revision: number;
  scheduleOperationId: string; fingerprint: string; confirmed: string[]; expiresAt: Date;
}) {
  if (!input.fingerprint.trim() || !Number.isFinite(input.expiresAt.getTime()) || !input.confirmed.length) return refuse("INVALID_INPUT");
  if (!Number.isSafeInteger(input.revision) || input.revision < 1) return refuse("INVALID_INPUT");
  const mapping = await lockSwelloOperationScopeInTx(tx, input.scheduledPostId, input.accountMappingId, input.userId);
  await lockTarget(tx, input.scheduledPostId, input.accountMappingId);
  const scope = { scheduledPostId: input.scheduledPostId, accountMappingId: input.accountMappingId };
  const body: SwelloReplacementGrantBody = { kind: GRANT_KIND, fingerprint: input.fingerprint, confirmed: [...input.confirmed], scheduleOperationId: input.scheduleOperationId };
  const requestBody = canonicalSwelloRequest(body);
  try {
    return await tx.swelloOperation.create({
      data: {
        ...scope, action: SWELLO_REPLACE_ACTION, revision: input.revision,
        requestHash: createHash("sha256").update(requestBody).digest("hex"),
        requestBody: JSON.parse(requestBody), remoteAccountId: mapping.remoteAccountId,
        state: SWELLO_REPLACEMENT_GRANT_AUTHORIZED, leaseExpiresAt: input.expiresAt,
        clientReference: `ripple-replace-${randomUUID()}`, idempotencyKey: randomUUID(),
      },
    });
  } catch (error) {
    // A unique violation here IS the second authorization losing the race. It is
    // not a fault to report: it is the gate doing its only job.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return refuse("REPLACEMENT_IN_FLIGHT");
    throw error;
  }
}

/**
 * Consume the grant for ONE mapping, or refuse. Called only from
 * `prepareSwelloOperationInTx`, inside the transaction that mints the
 * replacement SCHEDULE row, with the scope and target locks already held.
 *
 * ⚠️ The compare-and-set is on `(id, state, version)`. A second minter that read
 * the same AUTHORIZED row updates zero rows and is refused — it never reaches
 * the `create` below it.
 */
async function consumeSwelloReplacementGrantInTx(tx: Tx, scope: { scheduledPostId: string; accountMappingId: string }, fingerprint: string, now: Date) {
  const grant = await tx.swelloOperation.findFirst({ where: { ...scope, action: SWELLO_REPLACE_ACTION }, orderBy: { revision: "desc" } });
  const body = grant ? parseSwelloReplacementGrantBody(grant.requestBody) : null;
  const verdict = evaluateSwelloReplacementGrant({
    grant: grant && body ? { state: grant.state, fingerprint: body.fingerprint, expiresAt: grant.leaseExpiresAt } : null,
    fingerprint, now,
  });
  if (!verdict.usable) {
    return refuse(verdict.reason === "EXPIRED" ? "REPLACEMENT_EXPIRED"
      : verdict.reason === "CONSUMED" ? "REPLACEMENT_CONSUMED"
      : verdict.reason === "STATE_MOVED" ? "REPLACEMENT_STATE_MOVED"
      : "REPLACEMENT_NOT_AUTHORIZED");
  }
  const consumed = await tx.swelloOperation.updateMany({
    where: { id: grant!.id, state: SWELLO_REPLACEMENT_GRANT_AUTHORIZED, version: grant!.version },
    data: { state: SWELLO_REPLACEMENT_GRANT_CONSUMED, receiptConfirmedAt: now, version: { increment: 1 } },
  });
  if (consumed.count !== 1) return refuse("REPLACEMENT_CONSUMED");
  return grant!;
}

export type PrepareSwelloOperationInput = {
  userId: string; scheduledPostId: string; accountMappingId: string;
  action: SwelloOperationAction; revision: number; requestBody: Prisma.InputJsonObject;
};

export function prepareSwelloOperation(input: PrepareSwelloOperationInput) {
  return prisma.$transaction(tx => prepareSwelloOperationInTx(tx, input), options);
}

/** Caller owns the transaction; acquire User→Campaign→Post before child/credit locks. */
export async function prepareSwelloOperationInTx(tx: Tx, input: PrepareSwelloOperationInput, now = new Date()) {
  if (!input.userId || !input.scheduledPostId || !input.accountMappingId || !ACTIONS.includes(input.action) || !Number.isSafeInteger(input.revision) || input.revision < 1 || input.revision > 2_147_483_647) return refuse("INVALID_INPUT");
  // A grant is opened by `openSwelloReplacementGrantInTx`, never here: this
  // function MINTS work, and a grant must be minted only from proven readbacks.
  if (input.action === SWELLO_REPLACE_ACTION || !Number.isFinite(now.getTime())) return refuse("INVALID_INPUT");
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
  // A replacement grant is a decision, not in-flight work: it must not read as
  // an operation still running. Its own single-use gate is below.
  const pending = await tx.swelloOperation.findFirst({ where: { ...scope, action: { not: SWELLO_REPLACE_ACTION }, state: { notIn: [...SWELLO_TERMINAL_OPERATION_STATES] } } });
  if (pending) return refuse("OPERATION_PENDING");
  const accepted = await tx.swelloOperation.findFirst({ where: { ...scope, action: "SCHEDULE", state: "RECEIPT_CONFIRMED" } });
  if (input.action !== "SCHEDULE" && !accepted) return refuse("OPERATION_PENDING");
  if (input.action === "SCHEDULE" && accepted) {
    // ⛳ THE DOUBLE-POST DOOR. A confirmed schedule used to block another
    // schedule FOREVER, with a comment promising "a future verified
    // cancellation workflow". This is that workflow, and it is the ONLY way
    // through: a live, unexpired, unconsumed grant whose fingerprint still
    // matches the journal, consumed by compare-and-set in THIS transaction.
    // Absent or unusable, the old permanent refusal is exactly what happens.
    if (input.revision <= accepted.revision) return refuse("REPLACEMENT_STATE_MOVED");
    const rows = await tx.swelloOperation.findMany({ where: { scheduledPostId: input.scheduledPostId }, orderBy: { id: "asc" } });
    await consumeSwelloReplacementGrantInTx(tx, scope, swelloReplacementFingerprint(rows), now);
  }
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

// ─────────────────────────────────────────────────────────────────────────────
// ⛳ ONE RULE FOR "THE CLIENT REFUSED BEFORE IT CALLED FETCH".
//
// There were TWO implementations of this single fact and they disagreed:
// `dispatcher.ts` narrowed it to `kind === "INVALID_INPUT"`, while
// `remote-cancellation.ts:515` took every `outcome === "REFUSED"` — so a
// BACKOFF refusal was a no-write fact for a PATCH and an uncertain UNKNOWN for
// a SCHEDULE. The fact itself is a property of the CLIENT, not of the caller:
// `SwelloError` carries `outcome: "REFUSED"` at exactly four throw sites
// (client.ts:86 payload validation, client.ts:124-130 backoff,
// client.ts:306/346/369 idempotency-key validation) and every one of them is
// reached BEFORE `fetch` is called, so no remote write can exist.
//
// What legitimately differs is not the fact but its PERMANENCE, and that is
// decided here too, once:
//   · PERMANENT — the client rejected the request's own immutable content, so
//     it will reject it identically forever. Terminal REFUSED is honest.
//   · TRANSIENT — a client-side backoff window. The same immutable body and key
//     may be sent later; recording a terminal refusal would throw away a paid
//     intent over a condition that clears on a clock.
// ─────────────────────────────────────────────────────────────────────────────
export function swelloPreSendRefusal(error: unknown): "PERMANENT" | "TRANSIENT" | null {
  if (!(error instanceof SwelloError) || error.outcome !== "REFUSED") return null;
  return error.kind === "INVALID_INPUT" ? "PERMANENT" : "TRANSIENT";
}

// ─────────────────────────────────────────────────────────────────────────────
// ⛳ ONE RULE FOR WHAT A REMOTE POST'S STATUS MEANS.
//
// The dispatcher already had this list inline (dispatcher.ts:124) to decide
// whether a 2xx schedule response was an acceptance. Both reconcilers, which
// mint the SAME terminal receipt from the SAME provider vocabulary, did not
// read `status` at all — so a row reading `failed` or `cancelled` minted
// RECEIPT_CONFIRMED. One vocabulary, one classifier, every caller.
//
// `posted` is acceptance a fortiori: a published post was necessarily accepted.
// It is deliberately NOT in the accepted-at-POST-time list, because a schedule
// response that claims a post is already published is not a receipt we
// understand.
// ─────────────────────────────────────────────────────────────────────────────
export const SWELLO_ACCEPTED_POST_STATUSES: ReadonlyArray<string> = ["scheduled", "queued", "assigned", "in progress"];
export const SWELLO_UNACCEPTED_POST_STATUSES: ReadonlyArray<string> = ["failed", "cancelled"];
export function swelloRemotePostAcceptance(status: unknown): "ACCEPTED" | "PUBLISHED" | "NOT_ACCEPTED" | "UNMODELLED" {
  if (typeof status !== "string") return "UNMODELLED";
  if (SWELLO_ACCEPTED_POST_STATUSES.includes(status)) return "ACCEPTED";
  if (status === "posted") return "PUBLISHED";
  if (SWELLO_UNACCEPTED_POST_STATUSES.includes(status)) return "NOT_ACCEPTED";
  return "UNMODELLED";
}

/** Which observation path minted a receipt. Diagnostic only, never an
 * authorization or a money decision — it exists so that "this receipt was never
 * seen live" is a POSITIVE fact an operator can query, instead of being
 * inferred from two null columns. */
export const SWELLO_RECEIPT_OBSERVATION_PATHS = ["RECEIPT_RECONCILED_KNOWN_ID", "RECEIPT_RECONCILED_REFERENCE"] as const;
export type SwelloReceiptObservationPath = typeof SWELLO_RECEIPT_OBSERVATION_PATHS[number];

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
  // ⛳ REFUSED MUST NAME ITS EVIDENCE, and now the code says so as well as the
  // comment above. REFUSED is terminal AND it is the one schedule outcome that
  // lets `prepareSwelloOperationInTx` mint a fresh SCHEDULE with no replacement
  // grant (a REFUSED row is neither `pending` nor `accepted` there) — i.e. it
  // authorizes a re-POST. That is correct ONLY because every member of
  // `SWELLO_ATTEMPT_REFUSAL_CODES` means the request provably never left this
  // process. An unnamed REFUSED would authorize the same re-POST while proving
  // nothing, so it is refused here rather than trusted.
  if (input.outcome === "REFUSED" && input.refusalCode === undefined) return refuse("INVALID_INPUT");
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

/** The abandoned-lease sweep, applying the SAME rule as the claim paths on a
 * clock instead of on a claimer: a row holding a lease that has run out leaves
 * the attempting state. Nothing else ever runs for an operation whose caller
 * died between the lease and `recordSwelloAttempt`, so without this the row sits
 * there forever and no reconciler can see it.
 *
 * ⚠️ THE RULE IS NOW THE ROW'S OWN, NOT ONE RULE FOR EVERY ROW (`LEASE_RULES`).
 * This scan used to match `state: "ATTEMPTING"` with NO action filter and write
 * `UNKNOWN` — a second, disagreeing copy of the mutation protocol's own expiry
 * (`PATCH_ATTEMPTING → PATCH_UNKNOWN`, `CANCEL_ATTEMPTING → CANCEL_UNKNOWN`),
 * which meant PATCH and CANCEL leases were never swept at all while a PATCH row
 * that ever reached `ATTEMPTING` would have been resolved into a state its own
 * protocol does not use. One row, one rule, one place.
 *
 * The expired state is never a failure, a refusal or a refund: it only says the
 * outcome was never observed. It never re-POSTs, never touches money, and never
 * clears firstAttemptAt (which would mint a fresh attempt out of a lost one). */
export async function expireSwelloOperationLeases(now = new Date(), limit = 25) {
  if (!Number.isFinite(now.getTime()) || !Number.isInteger(limit) || limit < 1 || limit > 100) return refuse("INVALID_INPUT");
  const rows = await prisma.swelloOperation.findMany({
    where: {
      OR: LEASE_RULES.map(rule => ({ action: rule.action, state: rule.attempting })),
      AND: [{ OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] }],
    },
    select: { id: true }, orderBy: { id: "asc" }, take: limit,
  });
  let expired = 0;
  for (const row of rows) {
    expired += await prisma.$transaction(async tx => {
      // Re-read under the row lock. Between the scan and this transaction the
      // live attempt may have finished, or a new lease may have been granted.
      await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE id=${row.id} FOR UPDATE`;
      const current = await tx.swelloOperation.findUnique({ where: { id: row.id } });
      if (!current) return 0;
      const state = swelloExpiredLeaseState(current.action, current.state);
      // A live lease is a caller mid-request. Sweeping it would resolve an
      // operation out from under the process that is still performing it.
      if (!state || swelloLeaseIsLive(current, now)) return 0;
      await tx.swelloOperation.update({ where: { id: current.id }, data: { state, version: { increment: 1 } } });
      return 1;
    }, options);
  }
  return { scanned: rows.length, expired };
}

/** Internal proof from independently verified known remote IDs in GET. A receipt
 * confirms acceptance only, never posted status, Facebook earnings, or credits.
 * PATCH/CANCEL readback semantics remain unknown and cannot be confirmed here.
 *
 * ⛳ WHAT A RECONCILER-MINTED RECEIPT DOES *NOT* CARRY, AND WHY THAT IS A RULE.
 * A receipt confirmed from the posts feed has neither `remoteScheduledFor` nor
 * `receiptObservedAt`, and both absences are now deliberate and documented:
 *  · `remoteScheduledFor` is the PROVIDER-CHOSEN (jittered) time and its only
 *    promised source is the schedule RESPONSE's own `scheduled_for`
 *    (types.ts:96-111). The all-status posts feed row does NOT promise that
 *    field at all (types.ts:41-67), so there is nothing honest to write; a
 *    requested time copied into that column would be an invented promise.
 *  · `receiptObservedAt` means "a live acceptance envelope was seen at POST
 *    time" (it is written only by `recordSwelloAttempt`). A reconciled receipt
 *    never saw one, so the column stays null and keeps its meaning.
 * Because absence is a weak signal to query on, the provenance is also recorded
 * POSITIVELY: `observationPath` stamps `syncReason` (diagnostic only) with the
 * path that minted the receipt. */
export type SwelloScheduleReceiptProof = {
  operationId: string; clientReference: string; remoteAccountId: number;
  remoteContentId: number; remotePostId: string; observationPath?: SwelloReceiptObservationPath;
};
export function confirmSwelloScheduleReceipt(input: SwelloScheduleReceiptProof, now = new Date()) {
  return prisma.$transaction(tx => confirmSwelloScheduleReceiptInTx(tx, input, now), options);
}

/** `shouldContinue` may be ASYNC (2026-09-11): the reconciler's abort check is
 * now the Swello kill switch (`SiteSettings.swelloEnabled`) rather than a
 * `process.env` read. It is a CACHED settings read (30 s TTL), so the await
 * here is a resolved promise on all but one call in thirty and does not turn
 * this transaction into a two-query one. */
export async function confirmSwelloScheduleReceiptInTx(tx: Tx, input: SwelloScheduleReceiptProof, now = new Date(), shouldContinue: () => boolean | Promise<boolean> = () => true) {
  if (!Number.isFinite(now.getTime()) || !Number.isInteger(input.remoteContentId) || input.remoteContentId < 1 || input.remoteContentId > 2_147_483_647 || !input.remotePostId.trim()) return refuse("INVALID_INPUT");
  if (input.observationPath !== undefined && !SWELLO_RECEIPT_OBSERVATION_PATHS.includes(input.observationPath)) return refuse("INVALID_INPUT");
  await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE id=${input.operationId} FOR UPDATE`;
  const current = await tx.swelloOperation.findUniqueOrThrow({ where: { id: input.operationId } });
  if (current.action !== "SCHEDULE" || !current.firstAttemptAt || ["REFUSED", "CONFIRMATION_REQUIRED"].includes(current.state) || input.clientReference !== current.clientReference || input.remoteAccountId !== current.remoteAccountId || (current.remoteContentId !== null && (current.remoteContentId !== input.remoteContentId || current.remotePostId !== input.remotePostId))) return refuse("RECEIPT_MISMATCH");
  if (current.state === "RECEIPT_CONFIRMED") return current;
  if (!(await shouldContinue())) return current;
  // Never `receiptObservedAt` and never `remoteScheduledFor` here: see the
  // proof type above. This write adds the confirmation and its provenance only.
  return tx.swelloOperation.update({ where: { id: current.id }, data: { state: "RECEIPT_CONFIRMED", remoteContentId: input.remoteContentId, remotePostId: input.remotePostId, receiptConfirmedAt: now, ...(input.observationPath ? { syncReason: input.observationPath } : {}), version: { increment: 1 } } });
}
