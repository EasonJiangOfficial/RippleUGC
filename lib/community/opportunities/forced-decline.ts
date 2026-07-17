/**
 * lib/community/opportunities/forced-decline.ts — the SHARED forced-decline of a
 * departing creator's open community applications, used by BOTH roster removal
 * (lib/remove-creator.ts) and account deletion (lib/user-delete.ts) so neither
 * duplicates the lock/decline logic ad hoc (plan §2.5, CJV-2/3, codex #2/#5).
 *
 * When a creator leaves an org (removed from the roster, OR their whole account
 * deleted) their PENDING/ACCEPTED applications must be force-declined so an
 * ACCEPTED row never lingers as a slot-consuming tombstone. This helper performs
 * lock-order STEP 3 (opportunity FOR UPDATE) + STEP 4 (the conditional decline).
 *
 * THE ONE LOCK ORDER — the CALLER owns the higher locks BEFORE calling:
 *   1. community `User` FOR SHARE (step 1) — always held by the caller.
 *   2. the departing creator's `BrandMembership` FOR UPDATE (step 2) — either
 *      already DELETED (roster removal's deleteMany took the lock) or locked FOR
 *      UPDATE by the caller (account deletion). Serializes vs the leader ACCEPT
 *      path, which now locks the applicant membership FOR UPDATE (J2-1).
 * This helper then:
 *   3. reads the creator's PENDING/ACCEPTED apps in the community and locks each
 *      DISTINCT affected opportunity FOR UPDATE, in deterministic (sorted id)
 *      order so the lock graph stays deadlock-free;
 *   4. RE-READS each bound app UNDER its opportunity lock and declines ONLY if it
 *      is still PENDING/ACCEPTED (J2-5): a leader decision that already moved the
 *      row DECLINED in the read→lock window is a no-op here — no redundant
 *      decisionVersion bump, no duplicate notify — and a concurrently-deleted row
 *      simply misses (no P2025, which is NOT retryable and would roll back the
 *      whole removal/deletion).
 *
 * Returns the descriptors of rows that ACTUALLY transitioned, for the caller's
 * post-commit notify. They are allocated PER CALL (never on a shared outer array)
 * so a rolled-back withOpportunityTxRetry attempt can never leak its descriptors
 * into the committed dispatch (J2-4) — the caller returns them FROM the
 * transaction and dispatches only the committed attempt's list.
 *
 * MONEY-FREE. Never opens a transaction, maps to HTTP, or dispatches — the caller
 * owns the tx and the post-commit notify.
 */
import type { OpportunityTx } from "@/lib/community/opportunities/lock-order";
import { lockOpportunityRow } from "@/lib/community/opportunities/lock-order";

export interface ForcedDeclineDescriptor {
  /** The application that transitioned PENDING/ACCEPTED → DECLINED. */
  appId: string;
  /** The parent opportunity's title (for the applicant notification copy). */
  opportunityTitle: string;
  /** The COMMITTED decisionVersion the decline wrote (the notify dedupe key). */
  newDecisionVersion: number;
}

/**
 * Force-decline every PENDING/ACCEPTED application `applicantId` holds in
 * `communityId`. See the module docstring for the lock contract. Returns the
 * per-call descriptor list of the rows that transitioned.
 */
export async function forceDeclineMemberApplications(
  tx: OpportunityTx,
  params: {
    communityId: string;
    applicantId: string;
    decidedByUserId: string | null;
    now?: Date;
  },
): Promise<ForcedDeclineDescriptor[]> {
  const { communityId, applicantId, decidedByUserId } = params;
  const now = params.now ?? new Date();

  const affectedApps = await tx.communityOpportunityApplication.findMany({
    where: {
      communityId,
      applicantId,
      status: { in: ["PENDING", "ACCEPTED"] },
    },
    select: {
      id: true,
      opportunityId: true,
      opportunity: { select: { title: true } },
    },
  });
  if (affectedApps.length === 0) return [];

  // Lock the DISTINCT affected opportunities FOR UPDATE, in sorted (deterministic)
  // id order so the lock graph stays deadlock-free against a concurrent accept.
  const affectedOpportunityIds = Array.from(
    new Set(affectedApps.map((a) => a.opportunityId)),
  ).sort();
  for (const opportunityId of affectedOpportunityIds) {
    await lockOpportunityRow(tx, opportunityId, communityId);
  }

  const declines: ForcedDeclineDescriptor[] = [];
  for (const a of affectedApps) {
    // RE-READ under the opportunity lock: transition ONLY a still-open row. All
    // app writes on this opportunity go through its FOR UPDATE lock (which we now
    // hold), so this read→update is atomic. A row a leader already declined in
    // the read→lock window reads DECLINED → skipped (no bump, no dup notify); a
    // concurrently-deleted row reads null → skipped (no P2025).
    const fresh = await tx.communityOpportunityApplication.findUnique({
      where: { id: a.id },
      select: { status: true },
    });
    if (!fresh || (fresh.status !== "PENDING" && fresh.status !== "ACCEPTED")) {
      continue;
    }
    const declined = await tx.communityOpportunityApplication.update({
      where: { id: a.id },
      data: {
        status: "DECLINED",
        decidedAt: now,
        decidedByUserId,
        decisionVersion: { increment: 1 },
      },
      select: { decisionVersion: true },
    });
    declines.push({
      appId: a.id,
      opportunityTitle: a.opportunity?.title ?? "",
      newDecisionVersion: declined.decisionVersion,
    });
  }
  return declines;
}
