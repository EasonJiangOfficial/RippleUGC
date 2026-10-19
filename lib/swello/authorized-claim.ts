import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { buildFinalCaption } from "@/lib/posts/final-caption";
import { acquireCreditAccountLock, CREDIT_TX_OPTIONS } from "@/lib/credits/tx";
import { refundableCredits } from "@/lib/credits/refund";
import { creditSpendRefusal } from "@/lib/credits/kill-switch";
import { isCreditExempt } from "@/lib/credits/debit";
import { SCHEDULED_POST_REF_TYPE } from "@/lib/scheduling/hooks";
import { buildAuthorizedSwelloScheduleBody, NO_SWELLO_FUNDING, parseSwelloScheduleAuthorization, SWELLO_MEDIA_MIN_REMAINING_MS } from "./authorization";
import { buildSwelloScheduleSnapshotInTx, SwelloScheduleRefusal } from "./schedule-snapshot";
import { canonicalSwelloRequest, claimSwelloOperationInTx, SwelloJournalRefusal, type SwelloExpectedClaim } from "./operation-journal";
import { validateSwelloScheduleInput } from "./client";
import { swelloScheduleDispatchConfig } from "./config";
import { readConfirmationWarningCodes } from "./confirmation-warning-codes";
import { currentSwelloScheduleGroup, isDeadSwelloSchedule, isRefusedTrialReelSchedule } from "./errors";
import { facebookSkipRefundsInTx, swelloShareRefundsInTx } from "./billing-allocation";

const digest = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
const PROGRESS_STATES = new Set(["INTENT", "ATTEMPTING", "UNKNOWN", "RECEIPT_PENDING", "RECEIPT_CONFIRMED"]);
export class SwelloAuthorizedClaimRefusal extends Error {
  constructor(readonly reason: "DISABLED" | "INVALID_AUTHORIZATION" | "SOURCE_CHANGED" | "FUNDING_CHANGED" | "MEDIA_EXPIRED" | "LEAD_TIME" | "CANCELLATION_REQUESTED" | "BOOSTED_DEAL_UNCOVERED" | "BOOSTED_DEAL_UNPAID") {
    super(`Swello authorized claim refused: ${reason}`);
  }
}
const refuse = (reason: SwelloAuthorizedClaimRefusal["reason"]): never => { throw new SwelloAuthorizedClaimRefusal(reason); };

/** Revalidate the WHOLE paid group and current source under producer-compatible
 * locks, then grant at most one lease. No HTTP or refunds inside this service.
 * Legacy source/refund writers still need durable-transport barriers after a
 * claim commits; this check alone does not authorize enabling live producers. */
export async function claimAuthorizedSwelloSchedule(
  operationId: string, userId: string, clock: () => Date = () => new Date(), expected?: SwelloExpectedClaim,
) {
  if (!swelloScheduleDispatchConfig()) return refuse("DISABLED");
  if (!operationId || !userId) return refuse("INVALID_AUTHORIZATION");
  try {
    return await prisma.$transaction(async tx => {
      const validated = await validateSwelloScheduleClaimInTx(tx, operationId, userId, clock);
      if (!validated) return null;
      return claimSwelloOperationInTx(tx, validated.current.id, userId, validated.beforeLease, expected);
    }, { ...CREDIT_TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  } catch (error) {
    // ⛳ OWNER 2026-10-19: the deal's plan no longer covers Boosted posting.
    // Passed through as its own reason so the dispatcher settles and refunds
    // the never-sent post with the reason and the ways out, instead of holding
    // its credits as a stale intent until it fails on lead time.
    if (error instanceof SwelloScheduleRefusal && error.reason === "PLAN_INELIGIBLE") return refuse("BOOSTED_DEAL_UNCOVERED");
    if (error instanceof SwelloScheduleRefusal && error.reason === "BOOSTED_DEAL_UNPAID") return refuse("BOOSTED_DEAL_UNPAID");
    if (error instanceof SwelloScheduleRefusal || error instanceof SwelloJournalRefusal) return refuse("SOURCE_CHANGED");
    throw error;
  }
}

/** Shared locked proof only. Explicit confirmation opts into warning siblings;
 * generic claims keep their original state policy and lease primitive. */
export async function validateSwelloScheduleClaimInTx(tx: Prisma.TransactionClient, operationId: string, userId: string, clock: () => Date, allowWarnings = false) {
      const initial = await tx.swelloOperation.findUnique({ where: { id: operationId }, select: { scheduledPostId: true } });
      if (!initial) return null;
      // The source helper acquires User → Campaign → Post and all source locks.
      // Do not take an operation or credit lock before those parent locks.
      await buildSwelloScheduleSnapshotInTx(tx, { userId, scheduledPostId: initial.scheduledPostId }, clock());
      const post = await tx.scheduledPost.findUniqueOrThrow({ where: { id: initial.scheduledPostId }, select: { publishTransport: true } });
      if (post.publishTransport !== "SWELLO") return refuse("INVALID_AUTHORIZATION");
      await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE "scheduledPostId"=${initial.scheduledPostId} ORDER BY id FOR UPDATE`;
      const all = await tx.swelloOperation.findMany({ where: { scheduledPostId: initial.scheduledPostId }, orderBy: { id: "asc" } });
      const current = all.find(op => op.id === operationId);
      if (!current || current.action !== "SCHEDULE") return refuse("INVALID_AUTHORIZATION");
      // Only the newest revision may dispatch; older revisions must be dead.
      const { revision, group, tied } = currentSwelloScheduleGroup(all);
      if (current.revision !== revision || all.some(op => op.action === "SCHEDULE" && op.revision !== revision && !isDeadSwelloSchedule(op, all))) return refuse("INVALID_AUTHORIZATION");
      // Cancellation intents are permanent stop markers, including pristine
      // unsent ones. A cancelled target must never start another group sibling.
      if (tied.some(op => op.action === "CANCEL")) return refuse("CANCELLATION_REQUESTED");
      const stamp = parseSwelloScheduleAuthorization(current.authorizationSnapshot);
      if (!stamp || tied.length || group.length !== stamp.expectedOperationCount || group.some(op => !stamp.operationIds.includes(op.id))) return refuse("INVALID_AUTHORIZATION");
      const account = await tx.creditAccount.findUnique({ where: { userId } });
      // An exempt stamp binds no account. It binds the exemption, re-read here
      // with the debit's own predicate: a user demoted since authorization (or
      // a forged marker) must never dispatch an unfunded group.
      // A partly funded exempt stamp also binds the account that holds it.
      if (stamp.credit.exempt ? !(await isCreditExempt(userId, tx)) || (stamp.credit.accountId !== undefined && account?.id !== stamp.credit.accountId) : !account || account.id !== stamp.credit.accountId) return refuse("FUNDING_CHANGED");
      if (account) await acquireCreditAccountLock(tx, account.id);

      // A credit or source lock wait may cross a trial/edit deadline. Rebuild
      // after all waits rather than passing a stale pre-lock wall clock to gates.
      const now = clock();
      if (!Number.isFinite(now.getTime())) return refuse("INVALID_AUTHORIZATION");
      const source = await buildSwelloScheduleSnapshotInTx(tx, { userId, scheduledPostId: initial.scheduledPostId }, now);
      const campaign = await tx.campaign.findUniqueOrThrow({ where: { id: source.campaignId }, select: { defaultHashtags: true } });
      const fullSource = { ...source, caption: buildFinalCaption(source.description, source.hashtags, campaign.defaultHashtags) };
      if (digest(fullSource) !== stamp.sourceHash || stamp.source.userId !== userId || stamp.source.scheduledPostId !== initial.scheduledPostId || source.targets.length !== group.length) return refuse("SOURCE_CHANGED");
      if (new Set(group.map(op => op.accountMappingId)).size !== group.length) return refuse("INVALID_AUTHORIZATION");
      // D6: a refused trial reel fails only its own target. Its settled row
      // stays in the paid group (the source still names it) and never blocks
      // a sibling; it can never be claimed itself.
      const trialRefused = group.filter(op => op.id !== operationId && isRefusedTrialReelSchedule(op));
      for (const op of group) {
        const refusedTrial = trialRefused.includes(op);
        const target = source.targets.find(t => t.accountMappingId === op.accountMappingId);
        const warningSibling = allowWarnings && op.state === "CONFIRMATION_REQUIRED" && readConfirmationWarningCodes(op.confirmationWarningEvidence, op) && op.refusalCode === "NEEDS_CONFIRMATION" && op.remoteContentId === null && op.remotePostId === null && op.remoteScheduledFor === null && op.receiptObservedAt === null && op.receiptConfirmedAt === null;
        if (!target || target.remoteAccountId !== op.remoteAccountId || op.action !== "SCHEDULE" || op.revision !== stamp.revision || (!PROGRESS_STATES.has(op.state) && !warningSibling && !refusedTrial) || canonicalSwelloRequest(op.authorizationSnapshot) !== canonicalSwelloRequest(stamp) || stamp.operationHashes[op.id] !== op.requestHash || digest(op.requestBody) !== op.requestHash) return refuse("INVALID_AUTHORIZATION");
        if ((op.state === "INTENT" && (op.firstAttemptAt || op.attemptToken || op.leaseExpiresAt)) || (op.state !== "INTENT" && !refusedTrial && (!op.firstAttemptAt || !op.attemptToken))) return refuse("INVALID_AUTHORIZATION");
        try {
          const body = op.requestBody as Prisma.JsonObject;
          const wire = validateSwelloScheduleInput({ ...body, client_reference: op.clientReference });
          // Rebuild with the producer's exact field set, including target title.
          // Extra fields or body/hash corruption cannot inherit group authority.
          if (canonicalSwelloRequest(body) !== canonicalSwelloRequest(buildAuthorizedSwelloScheduleBody(fullSource, target, wire.video_url))) return refuse("INVALID_AUTHORIZATION");
        } catch { return refuse("INVALID_AUTHORIZATION"); }
      }
      const freshAccount = account && await tx.creditAccount.findUniqueOrThrow({ where: { id: account.id } });
      const funding = account ? await refundableCredits(tx, account.id, SCHEDULED_POST_REF_TYPE, source.scheduledPostId) : NO_SWELLO_FUNDING;
      // The parser validated the immutable allocation against this source;
      // preserve legacy charges instead of repricing at dispatch/retry time.
      // An exempt stamp requires 0, so its funding must still net 0 here.
      // K14: a Facebook unit Swello skipped came back at its receipt; it is the
      // one refund a live group may carry. Refunds only add, so matching
      // totals mean there is none to read. Any other refund is still drift.
      // D6: so is a refused trial reel's share (`swello:share:<op>`).
      const skipped = stamp.credit.refunded === funding.alreadyRefundedCredits ? 0 : [...(await facebookSkipRefundsInTx(tx, group.map(op => op.id))).values()].reduce((a, b) => a + b, 0) + await swelloShareRefundsInTx(tx, trialRefused.map(op => op.id));
      const required = stamp.credit.required - skipped;
      if (freshAccount?.status === "FROZEN" || (await creditSpendRefusal(tx)).refused || stamp.credit.charged !== funding.chargedCredits || stamp.credit.refunded + skipped !== funding.alreadyRefundedCredits || funding.chargedCredits - funding.alreadyRefundedCredits !== required) return refuse("FUNDING_CHANGED");
      const beforeLease = clock();
      if (!Number.isFinite(beforeLease.getTime())) return refuse("INVALID_AUTHORIZATION");
      const lead = Date.parse(source.scheduledAt) - beforeLease.getTime();
      if (lead < 2 * 3_600_000 || lead > 120 * 86_400_000) return refuse("LEAD_TIME");
      // An explicit confirmation re-signs the media at send time (B11), so an
      // aged signature is no reason to refuse it; a dispatch cannot re-sign.
      if (Date.parse(stamp.media.issuedAt) > beforeLease.getTime() || (!allowWarnings && Date.parse(stamp.media.expiresAt) - beforeLease.getTime() <= SWELLO_MEDIA_MIN_REMAINING_MS)) return refuse("MEDIA_EXPIRED");
      return { current, stamp, source, beforeLease };
}
