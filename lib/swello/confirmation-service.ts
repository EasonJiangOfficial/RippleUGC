import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { CREDIT_TX_OPTIONS } from "@/lib/credits/tx";
import { validateSwelloScheduleClaimInTx } from "./authorized-claim";
import { confirmedFacebookNotLinked, facebookCrosspostSkipped, readConfirmationWarningCodes } from "./confirmation-warning-codes";
import { swelloScheduleDispatchConfig } from "./config";
import { sendSwelloConfirmation, type ConfirmationSendResult } from "./confirmation-sender";
import { refundSkippedFacebookCrosspost } from "./remote-cancellation";
import { NOT_RECEIVED, notifySwelloScheduleRefused, refuseSwelloScheduleInTx } from "./unknown-schedule-reconciliation";
import { TRIAL_REEL_REFUSAL_CODES } from "./errors";
import { swelloRefusalCopy } from "./refusal-copy";
import { swelloShareRefundsInTx } from "./billing-allocation";

export class SwelloConfirmationRefusal extends Error {
  constructor(readonly reason: "NOT_FOUND" | "DISABLED" | "STALE_CONFIRMATION") { super(`Swello confirmation refused: ${reason}`); }
}
export type ConfirmationInput = { userId: string; scheduledPostId: string; operationId: string; expectedVersion: number };
const scope = (input: ConfirmationInput) => ({ id: input.operationId, scheduledPostId: input.scheduledPostId, scheduledPost: { userId: input.userId } });
function displayState(attempt: { state: string; createdAt: Date }, now: Date) {
  return attempt.state === "RECEIPT_PENDING" ? "RECEIPT_PENDING" as const : attempt.state === "REFUSED" ? "REFUSED" as const : attempt.state === "ATTEMPTING" && +now - +attempt.createdAt < 30_000 ? "IN_PROGRESS" as const : "UNKNOWN" as const;
}
/** A refusal as the creator sees it: its reason code, and whether its share is
 * on the ledger (the copy claims "credits are back" only then). */
async function refused(operationId: string, code: string | null) {
  return { status: "REFUSED" as const, code, creditsBack: await swelloShareRefundsInTx(prisma, [operationId]) > 0 };
}
/** What a click (or a reload) shows: a refused attempt keeps its reason code. */
async function shown(attempt: { state: string; createdAt: Date; operationId: string; operation?: { refusalCode: string | null } | null }, now: Date) {
  const status = displayState(attempt, now);
  return status === "REFUSED" ? refused(attempt.operationId, attempt.operation?.refusalCode ?? null) : { status };
}
const WITH_CODE = { operation: { select: { refusalCode: true } } } as const;
async function existingOwned(input: ConfirmationInput) {
  return prisma.swelloConfirmationAttempt.findFirst({ where: { operationId: input.operationId, userId: input.userId, operation: scope(input) }, include: WITH_CODE });
}

/** Claim is the linearization point. One immutable record consumes consent even
 * if this process dies before HTTP. A header key is correlation, not a retry guarantee. */
export async function confirmSwelloWarnings(input: ConfirmationInput, dependencies: { fetch?: typeof fetch; now?: () => Date } = {}) {
  const clock = dependencies.now ?? (() => new Date());
  const existing = await existingOwned(input);
  if (existing) return shown(existing, clock());
  if (!await prisma.swelloOperation.findFirst({ where: scope(input), select: { id: true } })) throw new SwelloConfirmationRefusal("NOT_FOUND");
  if (!swelloScheduleDispatchConfig()) throw new SwelloConfirmationRefusal("DISABLED");
  let claim;
  try {
    claim = await prisma.$transaction(async tx => {
      const proof = await validateSwelloScheduleClaimInTx(tx, input.operationId, input.userId, clock, true);
      if (!proof || proof.current.scheduledPostId !== input.scheduledPostId) throw new SwelloConfirmationRefusal("NOT_FOUND");
      const prior = await tx.swelloConfirmationAttempt.findUnique({ where: { operationId: input.operationId }, include: WITH_CODE });
      if (prior) return { prior };
      const current = proof.current;
      if (current.version !== input.expectedVersion || !readConfirmationWarningCodes(current.confirmationWarningEvidence, current)) throw new SwelloConfirmationRefusal("STALE_CONFIRMATION");
      if (!swelloScheduleDispatchConfig()) throw new SwelloConfirmationRefusal("DISABLED");
      const token = randomUUID();
      const attempt = await tx.swelloConfirmationAttempt.create({ data: { operationId: current.id, userId: input.userId, originalVersion: current.version, requestHash: current.requestHash, warningEvidence: current.confirmationWarningEvidence as Prisma.InputJsonValue, attemptToken: token, idempotencyKey: randomUUID(), createdAt: clock() } });
      const updated = await tx.swelloOperation.updateMany({ where: { id: current.id, version: current.version, state: "CONFIRMATION_REQUIRED", attemptToken: current.attemptToken, requestHash: current.requestHash }, data: { state: "ATTEMPTING", attemptToken: token, leaseExpiresAt: new Date(+clock() + 30_000), version: { increment: 1 } } });
      if (updated.count !== 1) throw new SwelloConfirmationRefusal("STALE_CONFIRMATION");
      const platform = proof.source.targets.find(target => target.accountMappingId === current.accountMappingId)!.platform;
      return { attempt, operation: { ...current, state: "ATTEMPTING", attemptToken: token, version: current.version + 1 }, platform };
    }, { ...CREDIT_TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  } catch (error) {
    // Another committed click may have won while this request waited for locks.
    const prior = await existingOwned(input);
    if (prior) return shown(prior, clock());
    throw error;
  }
  if ("prior" in claim) return shown(claim.prior!, clock());
  const outcome = await sendSwelloConfirmation(claim.operation!, claim.platform!, claim.attempt!.idempotencyKey, dependencies);
  // K14: the receipt says Facebook was skipped, or says nothing after the
  // creator confirmed facebook_not_linked. The receipt write records the unit
  // as owed (facebookSkip), so a refund that fails here is retried next tick.
  const facebookSkipped = outcome.status === "RECEIPT_PENDING" && facebookCrosspostSkipped(outcome.facebookCrosspost, confirmedFacebookNotLinked(claim.attempt!.warningEvidence));
  if (outcome.status === "REFUSED") return await settleRefusedConfirmation(input, claim.attempt!.id, claim.attempt!.attemptToken, outcome.code, clock());
  const result = await recordConfirmationResult(input, claim.attempt!.id, claim.attempt!.attemptToken, outcome, clock(), facebookSkipped);
  if (result.status === "RECEIPT_PENDING" && outcome.status === "RECEIPT_PENDING" && facebookSkipped) {
    await refundSkippedFacebookCrosspost({ userId: input.userId, operationId: input.operationId, remotePostId: outcome.remotePostId });
  }
  return result;
}

/** The forced send was refused as a trial reel (D6): settle it as the
 * dispatcher does (operation REFUSED, target FAILED, its share back), under
 * the post, target and operation locks in that order. Only the attempt this
 * call owns, with nothing at Swello, may settle. */
async function settleRefusedConfirmation(input: ConfirmationInput, attemptId: string, token: string, code: string, now: Date) {
  const message = `Boosted posting: the posting partner refused this post for one account. ${swelloRefusalCopy(code)}`;
  const settled = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${input.scheduledPostId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "PostTarget" WHERE "scheduledPostId"=${input.scheduledPostId} ORDER BY id FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE "scheduledPostId"=${input.scheduledPostId} ORDER BY id FOR UPDATE`;
    const current = await tx.swelloOperation.findFirst({ where: scope(input) });
    const attempt = await tx.swelloConfirmationAttempt.findFirst({ where: { id: attemptId, operationId: input.operationId, userId: input.userId, attemptToken: token } });
    if (!current || !attempt || attempt.state !== "ATTEMPTING" || current.attemptToken !== token) return "RECORD" as const;
    // Receipt evidence means the post may be at Swello: that wins (recorded below).
    if (current.remoteContentId != null || current.remotePostId != null || current.remoteScheduledFor != null || current.receiptObservedAt != null) return "RECORD" as const;
    const done = () => tx.swelloConfirmationAttempt.update({ where: { id: attempt.id }, data: { state: "REFUSED", completedAt: now } });
    // N1: lease recovery may move the op to UNKNOWN (same token) while HTTP is
    // in flight; the refusal is still definite, so settle from either state.
    if (["ATTEMPTING", "UNKNOWN"].includes(current.state)) {
      await refuseSwelloScheduleInTx(tx, current, { refusalCode: code, level: "WARN", message });
      await done();
      return "SETTLED" as const;
    }
    // N1: reconciliation committed first. NOT_RECEIVED already failed the
    // target and returned its share; the trial reel code is the truer reason,
    // and only it lets the unsent siblings still go (isRefusedTrialReelSchedule).
    // F8: unless a sibling was already settled as stranded by that NOT_RECEIVED
    // in the meantime: then the group's story is "choose a new time", and a
    // trial reel code ("your other platforms still post") would contradict it.
    const stranded = current.state === "REFUSED" && current.refusalCode === NOT_RECEIVED && (await tx.swelloOperation.findMany({ where: { scheduledPostId: current.scheduledPostId, action: "SCHEDULE", revision: current.revision, state: "REFUSED", refusalCode: "SIBLING_REFUSED" }, select: { id: true } })).length > 0;
    if (current.state === "REFUSED" && current.refusalCode === NOT_RECEIVED && TRIAL_REEL_REFUSAL_CODES.includes(code) && !stranded) {
      await tx.swelloOperation.update({ where: { id: current.id }, data: { refusalCode: code, version: { increment: 1 } } });
      await tx.postLog.create({ data: { scheduledPostId: current.scheduledPostId, level: "WARN", message } });
      await done();
      return "SETTLED" as const;
    }
    // Any other terminal state stays as it is; the attempt is completed, never
    // left ATTEMPTING. It reports what the operation really is (F4): a refusal
    // under its own code, anything else (e.g. CANCELLED) as not confirmed.
    if (current.state === "REFUSED") {
      await done();
      return { terminal: current.refusalCode };
    }
    await tx.swelloConfirmationAttempt.update({ where: { id: attempt.id }, data: { state: "UNKNOWN", completedAt: now } });
    return "UNKNOWN" as const;
  }, CREDIT_TX_OPTIONS);
  // Never strand the attempt at ATTEMPTING: record it like any uncertain send.
  if (settled === "RECORD") return recordConfirmationResult(input, attemptId, token, { status: "UNKNOWN" }, now, false);
  if (settled === "UNKNOWN") return { status: "UNKNOWN" as const };
  if (typeof settled === "object") return refused(input.operationId, settled.terminal);
  await notifySwelloScheduleRefused({ userId: input.userId, scheduledPostId: input.scheduledPostId, operationId: input.operationId, code });
  return refused(input.operationId, code);
}

async function recordConfirmationResult(input: ConfirmationInput, attemptId: string, token: string, outcome: ConfirmationSendResult, now: Date, facebookSkipped: boolean) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE id=${input.operationId} FOR UPDATE`;
    const current = await tx.swelloOperation.findFirst({ where: scope(input) });
    const attempt = await tx.swelloConfirmationAttempt.findFirst({ where: { id: attemptId, operationId: input.operationId, userId: input.userId, attemptToken: token } });
    if (!current || !attempt || current.attemptToken !== token || current.requestHash !== attempt.requestHash) return { status: "UNKNOWN" as const };
    if (attempt.state !== "ATTEMPTING") return { status: displayState(attempt, now) };
    // Reconciliation may win while HTTP is in flight. Never replace even partial
    // acceptance evidence, including evidence retained on an UNKNOWN row.
    const hasReceipt = current.remotePostId != null || current.remoteContentId != null || current.remoteScheduledFor != null || current.receiptObservedAt != null;
    if (hasReceipt || ["RECEIPT_PENDING", "RECEIPT_CONFIRMED"].includes(current.state)) {
      // The same post reconciliation adopted: this reply's Facebook word still counts.
      if (facebookSkipped && outcome.status === "RECEIPT_PENDING" && current.remotePostId === outcome.remotePostId && !current.facebookSkip) await tx.swelloOperation.update({ where: { id: current.id }, data: { facebookSkip: "OWED" } });
      await tx.swelloConfirmationAttempt.update({ where: { id: attempt.id }, data: { state: "RECEIPT_PENDING", completedAt: now } });
      return { status: "RECEIPT_PENDING" as const };
    }
    if (!["ATTEMPTING", "UNKNOWN"].includes(current.state)) return { status: "UNKNOWN" as const };
    // A validated forced receipt carries the remote IDs: confirm from it, so
    // edit, cancel and status sync work at once (B4).
    const receipt = outcome.status === "RECEIPT_PENDING" ? { remoteContentId: outcome.remoteContentId, remotePostId: outcome.remotePostId, remoteScheduledFor: outcome.remoteScheduledFor, receiptObservedAt: now, receiptConfirmedAt: now, ...(facebookSkipped ? { facebookSkip: "OWED" } : {}) } : {};
    await tx.swelloOperation.update({ where: { id: current.id }, data: { state: outcome.status === "RECEIPT_PENDING" ? "RECEIPT_CONFIRMED" : outcome.status, ...receipt, version: { increment: 1 } } });
    await tx.swelloConfirmationAttempt.update({ where: { id: attempt.id }, data: { state: outcome.status, completedAt: now } });
    return { status: outcome.status };
  }, CREDIT_TX_OPTIONS);
}
