import { prisma } from "@/lib/prisma";
import { EFFECTIVE_PLAN_SELECT } from "@/lib/plan";
import { unpaidTrialOverAt, boostedBeyondTrialReason, BOOSTED_BEYOND_TRIAL_CODE } from "@/lib/trial-gate";
import { scheduleLeadTime, leadTimeRefusal, earliestScheduleMs } from "@/lib/scheduling/lead-time";
import { assertBoostedSlotInTx, BoostedSlotRefusal, checkBoostedSlot } from "./boosted-slot-guard";
import { getBoostedLimits } from "./capabilities";
import { submitReadySwelloPost, type SwelloReadyPostResult } from "./ready-post";
import { SWELLO_PENDING_TRANSPORT } from "./transport-selection";
import { postNeedsApproval } from "@/lib/approval/gate";

/**
 * "Reschedule" for a FAILED or SCHEDULED Boosted post that never reached
 * Swello (SWELLO_PENDING, zero SwelloOperations).
 *
 * Owner, 2026-10-16: Reschedule answered "This post is managed by its
 * publishing provider." The PATCH gate lets a SWELLO_PENDING row take only a
 * cancel or planner-only edits, while the pending sweep FAILs a too-late row
 * with a notice telling the creator to pick a later time.
 *
 * ⚠️ THE MARKER NEVER LEAVES SWELLO_PENDING. Clearing it, even for the length
 * of a request, hands a FAILED premium row to legacy recovery and the
 * per-target Retry (PFM) the moment a later check refuses. So every rule the
 * normal path applies to a boosted time is checked here first (the 3-hour
 * door, the trial, the boosted slots), and the write is one CAS under the
 * post's lock with zero SwelloOperations, then Swello is submitted.
 *
 * ⛳ SCHEDULED (2026-10-16, "even when I try to schedule ahead it gives me
 * this problem"). An approved row whose submit came back BLOCKED stays
 * SCHEDULED + SWELLO_PENDING and got the same 409. It takes the same checks
 * and CAS, keeps its status (moving a scheduled post is not a re-queue, so it
 * is not re-held, exactly as the legacy PATCH), and is submitted again.
 *
 * ⛳ APPROVAL. A FAILED post that needs approval (the creator's own "Require approval
 * before publishing", or a brand gate) is re-held exactly as the normal FAILED
 * reschedule re-holds it: PENDING_APPROVAL, targets PENDING_APPROVAL, and the
 * ordinary held-boosted shape of a null transport (the approval release only
 * claims a null-transport row, then selects and submits Swello). That one CAS
 * runs after every check, so no FAILED row ever loses the marker.
 */
export type NeverSentRescheduleResult =
  | { status: "NOT_ELIGIBLE" }
  | { status: "REFUSED"; httpStatus: number; body: Record<string, unknown> }
  | { status: "HELD" }
  | { status: "RESCHEDULED"; submit: SwelloReadyPostResult | { status: "ERROR" } };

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

  let written: false | "SCHEDULED" | "HELD";
  try {
    written = await prisma.$transaction(async (tx) => {
      // The route's lock order: User -> Campaign -> ScheduledPost.
      const row = await tx.scheduledPost.findUnique({ where: { id }, select: { campaignId: true, status: true } });
      if (!row) return false;
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
      if (row.campaignId) await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${row.campaignId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${id} FOR UPDATE`;
      if ((await tx.swelloOperation.count({ where: { scheduledPostId: id } })) > 0) return false;
      await assertBoostedSlotInTx(tx, slot);
      const gate = await tx.scheduledPost.findUnique({
        where: { id },
        select: { creatorRequireApproval: true, campaign: { select: { id: true, brandId: true, requireApproval: true, approvalMode: true, brand: { select: { orgType: true } } } } },
      });
      if (!gate) return false;
      if (row.status !== "FAILED" && row.status !== "SCHEDULED") return false;
      const hold = row.status === "FAILED" && postNeedsApproval(gate.campaign, { creatorRequireApproval: gate.creatorRequireApproval });
      const cas = await tx.scheduledPost.updateMany({
        where: { id, userId, status: row.status, premiumRail: true, publishTransport: SWELLO_PENDING_TRANSPORT, publishJobId: null, publishHandoff: null },
        data: hold ? { scheduledAt, status: "PENDING_APPROVAL", publishTransport: null } : { scheduledAt, status: "SCHEDULED" },
      });
      if (cas.count !== 1) return false;
      // Nothing was sent, so no target has a provider id. The snapshot needs
      // every target SCHEDULED; a re-hold pins them PENDING_APPROVAL.
      await tx.postTarget.updateMany({
        where: { scheduledPostId: id, status: { in: hold ? ["SCHEDULED", "FAILED"] : ["FAILED"] }, providerPostId: null, platformPostId: null, publishedAt: null },
        data: { status: hold ? "PENDING_APPROVAL" : "SCHEDULED" },
      });
      return hold ? "HELD" : "SCHEDULED";
    });
  } catch (error) {
    if (error instanceof BoostedSlotRefusal) return { status: "REFUSED", httpStatus: error.status, body: error.body() };
    throw error;
  }
  if (!written) return { status: "NOT_ELIGIBLE" };
  // Held: the creator's (or brand's) Approve selects and submits Swello.
  if (written === "HELD") return { status: "HELD" };

  let submit: SwelloReadyPostResult | { status: "ERROR" };
  try {
    submit = await submitReadySwelloPost({ userId, scheduledPostId: id });
  } catch {
    submit = { status: "ERROR" };
  }
  if (submit.status === "BLOCKED" || submit.status === "ERROR") {
    // The pending sweep retries a never-authorized row every 2 minutes.
    await prisma.postLog.create({ data: {
      scheduledPostId: id,
      level: "WARN",
      message: `Not sent to the posting partner yet (${submit.status === "BLOCKED" ? submit.reason : "ERROR"}). Ripple retries it automatically.`,
    } }).catch(() => undefined);
  }
  return { status: "RESCHEDULED", submit };
}
