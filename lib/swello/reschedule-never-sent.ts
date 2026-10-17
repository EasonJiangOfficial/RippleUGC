import { prisma } from "@/lib/prisma";
import { EFFECTIVE_PLAN_SELECT } from "@/lib/plan";
import { unpaidTrialOverAt, boostedBeyondTrialReason, BOOSTED_BEYOND_TRIAL_CODE } from "@/lib/trial-gate";
import { scheduleLeadTime, leadTimeRefusal, earliestScheduleMs, heldBoostedLeadRefusal } from "@/lib/scheduling/lead-time";
import { assertBoostedSlotInTx, BoostedSlotRefusal, checkBoostedSlot } from "./boosted-slot-guard";
import { getBoostedLimits } from "./capabilities";
import { submitReadySwelloPost, type SwelloReadyPostResult } from "./ready-post";
import { SWELLO_PENDING_TRANSPORT } from "./transport-selection";
import { postNeedsApproval } from "@/lib/approval/gate";

/**
 * "Reschedule" for a Boosted post that never reached Swello (SWELLO_PENDING,
 * zero SwelloOperations): FAILED, still SCHEDULED, or held for approval.
 *
 * Owner, 2026-10-16: Reschedule answered "This post is managed by its
 * publishing provider." The PATCH gate let a SWELLO_PENDING row take only a
 * cancel or planner-only edits (B5: "even when I try to schedule ahead"), while
 * the pending sweep FAILs a too-late row with a notice telling the creator to
 * pick a later time.
 *
 * ⚠️ THE MARKER NEVER LEAVES SWELLO_PENDING. Clearing it, even for the length
 * of a request, hands a premium row to legacy recovery and the per-target
 * Retry (PFM) the moment a later check refuses. So every rule the normal path
 * applies to a boosted time is checked here first (the 3-hour door, the trial,
 * the boosted slots), and the write is one CAS under the post's lock with zero
 * SwelloOperations, then Swello is submitted.
 *
 * ⛳ APPROVAL IS THE POSTING GATE, NOT THE SEND (spec §2.1, owner 2026-10-16:
 * "Even without approval, it should still schedule it with Swello"). A held
 * post stays held, and a FAILED post that needs approval (the creator's own
 * "Require approval before publishing", or a brand gate) is re-held exactly as
 * the normal FAILED reschedule re-holds it: PENDING_APPROVAL, targets
 * PENDING_APPROVAL. Either way it KEEPS SWELLO_PENDING and is submitted to
 * Swello now; approval later flips the row without sending anything new.
 * (It used to re-hold to a null transport and wait for approval to send,
 * which a long approval turned into a missed 3-hour window.)
 */
export type NeverSentRescheduleResult =
  | { status: "NOT_ELIGIBLE" }
  | { status: "REFUSED"; httpStatus: number; body: Record<string, unknown> }
  | { status: "RESCHEDULED"; held: boolean; submit: SwelloReadyPostResult | { status: "ERROR" } };

/** Statuses a never-sent selected post may be rescheduled from. */
const NEVER_SENT_STATUSES = ["SCHEDULED", "PENDING_APPROVAL", "FAILED"] as const;

const MAX_LEAD_MS = 120 * 24 * 60 * 60 * 1000;

export async function rescheduleNeverSentPending(input: {
  scheduledPostId: string;
  userId: string;
  scheduledAt: Date;
}): Promise<NeverSentRescheduleResult> {
  const { scheduledPostId: id, userId, scheduledAt } = input;
  const now = Date.now();

  // The owner's 3-hour door, exactly as PATCH spells it.
  const lead = scheduleLeadTime({ boosted: true });
  if (scheduledAt.getTime() - now < lead.ms) {
    return {
      status: "REFUSED",
      httpStatus: 400,
      body: { error: leadTimeRefusal(lead, now), code: "BOOSTED_MIN_LEAD_TIME", earliestAt: new Date(earliestScheduleMs(lead, now)).toISOString() },
    };
  }

  // Authorization refuses past 120 days; say so before saving, not after.
  if (scheduledAt.getTime() - now > MAX_LEAD_MS) {
    return { status: "REFUSED", httpStatus: 400, body: { error: "Boosted posts can be scheduled up to 120 days ahead.", code: "BOOSTED_MAX_LEAD_TIME" } };
  }

  const owner = await prisma.user.findUnique({ where: { id: userId }, select: { ...EFFECTIVE_PLAN_SELECT, adminRole: true } });
  if (owner && owner.adminRole !== "ADMIN" && unpaidTrialOverAt(owner, scheduledAt)) {
    return {
      status: "REFUSED",
      httpStatus: 403,
      body: { error: boostedBeyondTrialReason(), code: BOOSTED_BEYOND_TRIAL_CODE, upgradeRequired: true, trialEndsAt: owner.trialEndsAt?.toISOString() },
    };
  }

  const targets = await prisma.postTarget.findMany({ where: { scheduledPostId: id }, select: { connectedAccountId: true } });
  const slot = { connectedAccountIds: targets.map((t) => t.connectedAccountId), scheduledAt, excludePostId: id, limits: await getBoostedLimits() };
  const problem = await checkBoostedSlot(slot);
  if (problem) {
    const refusal = new BoostedSlotRefusal(problem);
    return { status: "REFUSED", httpStatus: refusal.status, body: refusal.body() };
  }

  let written: false | { held: boolean } | { refusal: NonNullable<ReturnType<typeof heldBoostedLeadRefusal>> };
  try {
    written = await prisma.$transaction(async (tx) => {
      // The route's lock order: User -> Campaign -> ScheduledPost.
      const row = await tx.scheduledPost.findUnique({ where: { id }, select: { campaignId: true } });
      if (!row) return false;
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
      if (row.campaignId) await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${row.campaignId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${id} FOR UPDATE`;
      if ((await tx.swelloOperation.count({ where: { scheduledPostId: id } })) > 0) return false;
      await assertBoostedSlotInTx(tx, slot);
      const gate = await tx.scheduledPost.findUnique({
        where: { id },
        select: { status: true, creatorRequireApproval: true, campaign: { select: { id: true, brandId: true, requireApproval: true, approvalMode: true, brand: { select: { orgType: true } } } } },
      });
      if (!gate || !(NEVER_SENT_STATUSES as readonly string[]).includes(gate.status)) return false;
      // Held stays held. FAILED re-derives the hold like the normal re-queue.
      // SCHEDULED stays scheduled (a reschedule never adds a hold by itself).
      const held = gate.status === "PENDING_APPROVAL" ||
        (gate.status === "FAILED" && postNeedsApproval(gate.campaign, { creatorRequireApproval: gate.creatorRequireApproval }));
      // A held post needs 4 hours (lead-time.ts): refused before the CAS, so
      // nothing is written, sent or charged.
      const refusal = held ? heldBoostedLeadRefusal(scheduledAt.getTime(), Date.now()) : null;
      if (refusal) return { refusal };
      const status = held ? "PENDING_APPROVAL" : "SCHEDULED";
      const cas = await tx.scheduledPost.updateMany({
        where: { id, userId, status: gate.status, premiumRail: true, publishTransport: SWELLO_PENDING_TRANSPORT, publishJobId: null, publishHandoff: null },
        data: { scheduledAt, status },
      });
      if (cas.count !== 1) return false;
      // Nothing was sent, so no target has a provider id. The snapshot needs
      // every target in its post's status (all held, or all scheduled).
      await tx.postTarget.updateMany({
        where: { scheduledPostId: id, status: { in: [...NEVER_SENT_STATUSES] }, providerPostId: null, platformPostId: null, publishedAt: null },
        data: { status },
      });
      return { held };
    });
  } catch (error) {
    if (error instanceof BoostedSlotRefusal) return { status: "REFUSED", httpStatus: error.status, body: error.body() };
    throw error;
  }
  if (!written) return { status: "NOT_ELIGIBLE" };
  if ("refusal" in written) return { status: "REFUSED", httpStatus: 400, body: written.refusal };

  // Held or not, it is scheduled with Swello now. A BLOCKED submit persists its
  // own reason and notice (ready-post.ts, B7); the sweep retries the row.
  let submit: SwelloReadyPostResult | { status: "ERROR" };
  try {
    submit = await submitReadySwelloPost({ userId, scheduledPostId: id });
  } catch {
    submit = { status: "ERROR" };
    // An unexpected failure is not a refusal: the sweep really does retry it.
    await prisma.postLog.create({ data: {
      scheduledPostId: id,
      level: "WARN",
      message: "Not sent to the posting partner yet. Ripple tries again in a few minutes.",
    } }).catch(() => undefined);
  }
  return { status: "RESCHEDULED", held: written.held, submit };
}
