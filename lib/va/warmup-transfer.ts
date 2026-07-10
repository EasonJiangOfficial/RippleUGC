/**
 * lib/va/warmup-transfer.ts — the SHARED "a creator's VA changed" warmup
 * reconciliation, run INSIDE the caller's transaction so it commits atomically
 * with the VaAssignment mutation that triggered it.
 *
 * Two mutations strand warmup work stamped with the OLD VA:
 *   - per-post `VaWarmupTask.vaUserId` is denormalized at mint (dispatch), so a
 *     bare VaAssignment change leaves the actionable tasks invisible to BOTH the
 *     old VA (no longer assigned → out of their runsheet scope) and the new VA
 *     (task still stamped with the old id) — a silent gap in the P0 warmup flow;
 *   - the daily human `WarmupTask` carries `@@unique([connectedAccountId, day])`,
 *     so a surviving old-VA row BLOCKS the daily generator from re-minting the
 *     same account/day for the new VA (`createMany skipDuplicates` skips it).
 *
 * This helper resolves BOTH in one pass, in two modes:
 *   - REASSIGN (`toVaUserId` set): move the creator's ACTIONABLE per-post tasks
 *     to the new VA (clearing the prior claim), and delete today/future unclaimed
 *     daily rows so the generator re-mints them for the new VA.
 *   - UNASSIGN (`toVaUserId` null/omitted): delete the actionable per-post tasks
 *     (no VA owns the creator anymore) and the same daily rows.
 *
 * ORG SCOPE (`scope` set): a creator can belong to MULTIPLE brands
 * (`BrandMembership @@unique([brandId, creatorId])`), and removing them from ONE
 * org must NOT touch the warmup work they still owe another brand where they
 * remain a member. When `scope` is passed, the teardown is restricted to work on
 * that ONE org's campaigns:
 *   - per-post via `ScheduledPost.campaignId ∈ scope.campaignIds`;
 *   - daily via `WarmupTask.connectedAccountId ∈ scope.connectedAccountIds`.
 * OMIT `scope` for a GLOBAL VA change (admin va-assignments) or a full de-org
 * move (org-move deletes the VaAssignment AND every non-target membership), where
 * ALL of the creator's pending warmup must be reconciled. The daily scope is keyed
 * by connectedAccountId rather than campaignId because the remove-creator caller
 * NULLS `ConnectedAccount.campaignId` in the same tx BEFORE this runs — the
 * account→campaign link is gone by call time, so the caller resolves the org's
 * account ids up-front and passes them here.
 *
 * NOT touched in ANY mode (accountability is preserved):
 *   - DONE per-post tasks (a completed warmup) and any window-past PENDING task
 *     (the sweep marks those MISSED and they stay with the ORIGINAL VA), and
 *   - CLAIMED/DONE daily rows (a VA already started that day's work).
 *
 * REMINDER JOBS: the per-post BullMQ reminder (lib/va/warmup-reminder.ts) resolves
 * the target VA from `VaAssignment` at FIRE time (loadReminderContext), so
 * updating/deleting the VaAssignment in the same tx automatically routes future
 * reminders to the new VA (or no-ops on unassign). No explicit queue swap is
 * needed here — deliberately keeping this helper free of BullMQ/worker imports so
 * every app route (admin va-assignments, admin org-move, remove-creator) can share
 * it without pulling the queue into their bundle.
 */
import type { Prisma } from "@prisma/client";
import { warmupDayIndex } from "@/lib/va/warmup-queue";

export interface VaWarmupTransferResult {
  /** Per-post VaWarmupTask rows moved to the new VA (reassign mode). */
  readonly perPostTransferred: number;
  /** Per-post VaWarmupTask rows deleted (unassign mode). */
  readonly perPostCancelled: number;
  /** Daily WarmupTask rows deleted (both modes). */
  readonly dailyCleared: number;
}

export async function transferOrCancelVaWarmup(
  tx: Prisma.TransactionClient,
  params: {
    /** The creator whose VA is changing. */
    creatorUserId: string;
    /** New VA to receive the work; omit/null to CANCEL (pure unassign). */
    toVaUserId?: string | null;
    /** Injectable clock (window + day-index comparisons). Default `new Date()`. */
    now?: Date;
    /**
     * Restrict the teardown to ONE org's warmup work (leaving other brands the
     * creator still belongs to untouched). Omit for a GLOBAL reconciliation.
     * `campaignIds` scopes the per-post rows (via ScheduledPost.campaignId);
     * `connectedAccountIds` scopes the daily rows (resolved by the caller BEFORE
     * it nulls ConnectedAccount.campaignId). Empty arrays match nothing.
     */
    scope?: {
      readonly campaignIds: readonly string[];
      readonly connectedAccountIds: readonly string[];
    };
  },
): Promise<VaWarmupTransferResult> {
  const now = params.now ?? new Date();
  const { creatorUserId, toVaUserId, scope } = params;

  // ACTIONABLE per-post tasks only: still PENDING AND the window not yet fully
  // closed. `windowEnd >= now` excludes rows the sweep will (or did) flip MISSED
  // — those terminal accountability rows stay with the original VA. When `scope`
  // is set, only this org's posts (ScheduledPost.campaignId ∈ campaignIds) are
  // reconciled, so a sibling brand's warmup for the same creator survives.
  const perPostWhere: Prisma.VaWarmupTaskWhereInput = {
    scheduledPost: {
      userId: creatorUserId,
      ...(scope ? { campaignId: { in: [...scope.campaignIds] } } : {}),
    },
    status: "PENDING",
    windowEnd: { gte: now },
  };

  let perPostTransferred = 0;
  let perPostCancelled = 0;
  if (toVaUserId) {
    // Reassign: hand the tasks to the new VA and clear the prior VA's claim so
    // the new VA sees a fresh, unclaimed runsheet row (claimed is derived from
    // claimedAt !== null — a stale claim would mislabel it).
    const res = await tx.vaWarmupTask.updateMany({
      where: perPostWhere,
      data: { vaUserId: toVaUserId, claimedAt: null },
    });
    perPostTransferred = res.count;
  } else {
    const res = await tx.vaWarmupTask.deleteMany({ where: perPostWhere });
    perPostCancelled = res.count;
  }

  // Daily human checklist: delete today/future UNCLAIMED rows for this creator's
  // accounts so the [connectedAccountId, day] unique no longer blocks re-mint. On
  // reassign the daily generator re-creates them for the new VA; on unassign they
  // simply stop existing. CLAIMED/DONE rows (a VA already started) are preserved.
  // When `scope` is set, only rows for THIS org's accounts are cleared — a sibling
  // brand's daily warmup for the same creator survives.
  const dayIndex = warmupDayIndex(now);
  const daily = await tx.warmupTask.deleteMany({
    where: {
      creatorUserId,
      day: { gte: dayIndex },
      status: "PENDING",
      claimedAt: null,
      ...(scope
        ? { connectedAccountId: { in: [...scope.connectedAccountIds] } }
        : {}),
    },
  });

  return {
    perPostTransferred,
    perPostCancelled,
    dailyCleared: daily.count,
  };
}
