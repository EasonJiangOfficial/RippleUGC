/**
 * lib/community/opportunities/notifications.ts — bounded, deterministic,
 * POST-COMMIT in-app fan-out for the Community Opportunities board (plan §5,
 * D-C2 / F6 / F7). In-app ONLY (owner-locked, Q5) — NO email, NO Discord.
 *
 * TWO dispatch paths, both best-effort and both fired AFTER the owning write
 * transaction commits (a notification failure NEVER rolls back a create/decision):
 *
 *  1. {@link fanOutOpportunityOpen} — a NEW OPEN opportunity notifies every
 *     community member EXCEPT the poster. Gated on BOTH `alertsEnabled` AND
 *     `opportunitiesEnabled` (CR-1), re-read here. Recipients are fetched with
 *     the cap + deterministic order IN THE DB (`take: MAX_FANOUT + 1`,
 *     `orderBy creatorId asc`, poster excluded) — never `getCommunityMemberIds`
 *     + a post-fetch slice (F7). Chunked `createMany`, each chunk in its own
 *     try/catch so one failed batch never aborts the rest and never throws out.
 *     The permanent `opp-open:${opportunityId}:${creatorId}` dedupeKey +
 *     `skipDuplicates` make a close→reopen / re-approve NOT re-ping (intentional
 *     idempotency).
 *
 *  2. {@link notifyApplicationDecision} — an accept/decline/forced-decline
 *     notifies the applicant directly (always, 1:1 — NOT gated by alertsEnabled).
 *     The dedupeKey folds in `decisionVersion` so a 2nd ACCEPT after a reversal
 *     is a NEW notification, not a suppressed duplicate (F6). Skipped for a
 *     tombstoned (null) applicant.
 *
 * This is a SYNCHRONOUS bounded fan-out in the Next.js process — it does NOT
 * import worker code (repo CLAUDE.md).
 */
import { prisma } from "@/lib/prisma";
import { createInAppNotification } from "@/lib/notification-service";

export const MAX_FANOUT = 5000;
export const CHUNK = 1000;

const OPEN_TYPE = "COMMUNITY_OPPORTUNITY_OPEN";

export interface FanOutParams {
  communityId: string;
  posterId: string;
  opportunityId: string;
  opportunityTitle: string;
}

export interface FanOutResult {
  /** Notifications successfully written (excludes deduped + failed chunks). */
  delivered: number;
  /** Recipients selected (after the poster exclusion + cap). */
  recipients: number;
  /** True when the roster exceeded MAX_FANOUT and was truncated. */
  truncated: boolean;
  /** True when both org flags allowed the fan-out to run at all. */
  dispatched: boolean;
}

/**
 * Notify every member (except the poster) that an opportunity is now OPEN.
 * Best-effort; never throws. Call ONLY after the owning tx commits.
 */
export async function fanOutOpportunityOpen(
  params: FanOutParams,
): Promise<FanOutResult> {
  const { communityId, posterId, opportunityId, opportunityTitle } = params;

  // CR-1: both flags must be live. Re-read post-commit (this read is NOT under
  // the write lock — a settings toggle racing the fan-out could let one stale
  // ping through; best-effort, documented CONCERN).
  const org = await prisma.user.findUnique({
    where: { id: communityId },
    select: {
      alertsEnabled: true,
      opportunitiesEnabled: true,
      brandName: true,
    },
  });
  if (!org || !org.alertsEnabled || org.opportunitiesEnabled === false) {
    return { delivered: 0, recipients: 0, truncated: false, dispatched: false };
  }

  // F7: cap + deterministic order IN THE QUERY. `take: MAX_FANOUT + 1` so we can
  // DETECT (and warn on) an over-cap roster rather than silently truncate.
  const rows = await prisma.brandMembership.findMany({
    where: { brandId: communityId, creatorId: { not: posterId } },
    select: { creatorId: true },
    orderBy: { creatorId: "asc" },
    take: MAX_FANOUT + 1,
  });

  const truncated = rows.length > MAX_FANOUT;
  const recipientIds = (truncated ? rows.slice(0, MAX_FANOUT) : rows).map(
    (r) => r.creatorId,
  );
  if (truncated) {
    console.warn(
      `[opportunities] fan-out truncated: roster > ${MAX_FANOUT} for community=${communityId} opportunity=${opportunityId}`,
    );
  }

  const title = `New opportunity in ${org.brandName ?? "your community"}`;
  const linkUrl = `/community-view/${communityId}?tab=opportunities`;

  let delivered = 0;
  for (let i = 0; i < recipientIds.length; i += CHUNK) {
    const batch = recipientIds.slice(i, i + CHUNK);
    const chunkIndex = Math.floor(i / CHUNK);
    try {
      const res = await prisma.notification.createMany({
        data: batch.map((creatorId) => ({
          userId: creatorId,
          type: OPEN_TYPE,
          title,
          body: opportunityTitle,
          linkUrl,
          dedupeKey: `opp-open:${opportunityId}:${creatorId}`,
        })),
        skipDuplicates: true,
      });
      delivered += res.count;
    } catch (err) {
      // Per-chunk isolation: log + continue, NEVER throw out of fan-out.
      console.error(
        `[opportunities] fan-out chunk failed community=${communityId} opportunity=${opportunityId} chunkIndex=${chunkIndex}`,
        err,
      );
    }
  }

  return {
    delivered,
    recipients: recipientIds.length,
    truncated,
    dispatched: true,
  };
}

export interface DecisionNotifyParams {
  applicantId: string | null;
  communityId: string;
  opportunityTitle: string;
  status: "ACCEPTED" | "DECLINED";
  appId: string;
  decisionVersion: number;
}

/**
 * Notify an applicant of an accept/decline (or roster-forced decline). Always
 * sent for a live applicant (1:1, NOT alertsEnabled-gated). decisionVersion in
 * the dedupeKey makes each real transition a distinct notification. Best-effort;
 * never throws. Call ONLY after the owning tx commits.
 */
export async function notifyApplicationDecision(
  params: DecisionNotifyParams,
): Promise<void> {
  if (!params.applicantId) return; // tombstoned applicant → skip
  try {
    await createInAppNotification({
      userId: params.applicantId,
      type: `COMMUNITY_OPPORTUNITY_APPLICATION_${params.status}`,
      title:
        params.status === "ACCEPTED"
          ? "You were accepted"
          : "Application update",
      body: params.opportunityTitle,
      linkUrl: `/community-view/${params.communityId}?tab=opportunities`,
      dedupeKey: `app-decided:${params.appId}:${params.decisionVersion}`,
    });
  } catch (err) {
    console.error(
      `[opportunities] decision notify failed app=${params.appId} status=${params.status}`,
      err,
    );
  }
}
