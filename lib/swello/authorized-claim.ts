import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { buildFinalCaption } from "@/lib/posts/final-caption";
import { acquireCreditAccountLock, CREDIT_TX_OPTIONS } from "@/lib/credits/tx";
import { refundableCredits } from "@/lib/credits/refund";
import { creditSpendRefusal } from "@/lib/credits/kill-switch";
import { PREMIUM_POST_CREDITS, SCHEDULED_POST_REF_TYPE } from "@/lib/scheduling/hooks";
import { parseSwelloScheduleAuthorization, SWELLO_MEDIA_MIN_REMAINING_MS } from "./authorization";
import { buildSwelloScheduleSnapshotInTx, SwelloScheduleRefusal } from "./schedule-snapshot";
import { canonicalSwelloRequest, claimSwelloOperationInTx, SwelloJournalRefusal, type SwelloExpectedClaim } from "./operation-journal";
import { validateSwelloScheduleInput } from "./client";
import { swelloScheduleDispatchConfig } from "./config";

const digest = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
const PROGRESS_STATES = new Set(["INTENT", "ATTEMPTING", "UNKNOWN", "RECEIPT_PENDING", "RECEIPT_CONFIRMED"]);
export class SwelloAuthorizedClaimRefusal extends Error {
  constructor(readonly reason: "DISABLED" | "INVALID_AUTHORIZATION" | "SOURCE_CHANGED" | "FUNDING_CHANGED" | "MEDIA_EXPIRED" | "LEAD_TIME" | "CANCELLATION_REQUESTED") {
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
      const initial = await tx.swelloOperation.findUnique({ where: { id: operationId }, select: { scheduledPostId: true } });
      if (!initial) return null;
      // The source helper acquires User → Campaign → Post and all source locks.
      // Do not take an operation or credit lock before those parent locks.
      await buildSwelloScheduleSnapshotInTx(tx, { userId, scheduledPostId: initial.scheduledPostId }, clock());
      const post = await tx.scheduledPost.findUniqueOrThrow({ where: { id: initial.scheduledPostId }, select: { publishTransport: true } });
      if (post.publishTransport !== "SWELLO") return refuse("INVALID_AUTHORIZATION");
      await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE "scheduledPostId"=${initial.scheduledPostId} ORDER BY id FOR UPDATE`;
      const group = await tx.swelloOperation.findMany({ where: { scheduledPostId: initial.scheduledPostId }, orderBy: { id: "asc" } });
      // Cancellation intents are permanent stop markers, including pristine
      // unsent ones. A cancelled target must never start another group sibling.
      if (group.some(op => op.action === "CANCEL")) return refuse("CANCELLATION_REQUESTED");
      const current = group.find(op => op.id === operationId);
      if (!current || current.action !== "SCHEDULE") return refuse("INVALID_AUTHORIZATION");
      const stamp = parseSwelloScheduleAuthorization(current.authorizationSnapshot);
      if (!stamp || group.length !== stamp.expectedOperationCount || group.some(op => !stamp.operationIds.includes(op.id))) return refuse("INVALID_AUTHORIZATION");
      const account = await tx.creditAccount.findUnique({ where: { userId } });
      if (!account || account.id !== stamp.credit.accountId) return refuse("FUNDING_CHANGED");
      await acquireCreditAccountLock(tx, account.id);

      // A credit or source lock wait may cross a trial/edit deadline. Rebuild
      // after all waits rather than passing a stale pre-lock wall clock to gates.
      const now = clock();
      if (!Number.isFinite(now.getTime())) return refuse("INVALID_AUTHORIZATION");
      const source = await buildSwelloScheduleSnapshotInTx(tx, { userId, scheduledPostId: initial.scheduledPostId }, now);
      const campaign = await tx.campaign.findUniqueOrThrow({ where: { id: source.campaignId }, select: { defaultHashtags: true } });
      const fullSource = { ...source, caption: buildFinalCaption(source.description, source.hashtags, campaign.defaultHashtags) };
      if (digest(fullSource) !== stamp.sourceHash || stamp.source.userId !== userId || stamp.source.scheduledPostId !== initial.scheduledPostId || source.targets.length !== group.length) return refuse("SOURCE_CHANGED");
      if (new Set(group.map(op => op.accountMappingId)).size !== group.length) return refuse("INVALID_AUTHORIZATION");
      for (const op of group) {
        const target = source.targets.find(t => t.accountMappingId === op.accountMappingId);
        if (!target || target.remoteAccountId !== op.remoteAccountId || op.action !== "SCHEDULE" || op.revision !== stamp.revision || !PROGRESS_STATES.has(op.state) || canonicalSwelloRequest(op.authorizationSnapshot) !== canonicalSwelloRequest(stamp) || stamp.operationHashes[op.id] !== op.requestHash || digest(op.requestBody) !== op.requestHash) return refuse("INVALID_AUTHORIZATION");
        if ((op.state === "INTENT" && (op.firstAttemptAt || op.attemptToken || op.leaseExpiresAt)) || (op.state !== "INTENT" && (!op.firstAttemptAt || !op.attemptToken))) return refuse("INVALID_AUTHORIZATION");
        try {
          const body = op.requestBody as Prisma.JsonObject;
          const wire = validateSwelloScheduleInput({ ...body, client_reference: op.clientReference });
          // This authorization version only produces these four Instagram
          // fields. Neither a newly added field nor a body/hash corruption may
          // acquire old authority by inheriting the same group stamp.
          if (canonicalSwelloRequest(body) !== canonicalSwelloRequest({ accounts: [target.remoteAccountId], caption: fullSource.caption, scheduled_for: source.scheduledAt, video_url: wire.video_url })) return refuse("INVALID_AUTHORIZATION");
        } catch { return refuse("INVALID_AUTHORIZATION"); }
      }
      const freshAccount = await tx.creditAccount.findUniqueOrThrow({ where: { id: account.id } });
      const funding = await refundableCredits(tx, account.id, SCHEDULED_POST_REF_TYPE, source.scheduledPostId);
      const required = PREMIUM_POST_CREDITS * source.targets.length;
      if (freshAccount.status === "FROZEN" || (await creditSpendRefusal(tx)).refused || stamp.credit.required !== required || stamp.credit.charged !== funding.chargedCredits || stamp.credit.refunded !== funding.alreadyRefundedCredits || funding.chargedCredits - funding.alreadyRefundedCredits !== required) return refuse("FUNDING_CHANGED");
      const beforeLease = clock();
      if (!Number.isFinite(beforeLease.getTime())) return refuse("INVALID_AUTHORIZATION");
      const lead = Date.parse(source.scheduledAt) - beforeLease.getTime();
      if (lead < 2 * 3_600_000 || lead > 120 * 86_400_000) return refuse("LEAD_TIME");
      if (Date.parse(stamp.media.issuedAt) > beforeLease.getTime() || Date.parse(stamp.media.expiresAt) - beforeLease.getTime() <= SWELLO_MEDIA_MIN_REMAINING_MS) return refuse("MEDIA_EXPIRED");
      // Non-INTENT current states enter the unchanged journal recovery policy:
      // expired ATTEMPTING becomes UNKNOWN, never a second send lease.
      return claimSwelloOperationInTx(tx, current.id, userId, beforeLease, expected);
    }, { ...CREDIT_TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  } catch (error) {
    if (error instanceof SwelloScheduleRefusal || error instanceof SwelloJournalRefusal) return refuse("SOURCE_CHANGED");
    throw error;
  }
}
