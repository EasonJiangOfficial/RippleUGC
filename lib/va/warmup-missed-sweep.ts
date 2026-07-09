/**
 * lib/va/warmup-missed-sweep.ts — the worker sweep that makes a missed warmup
 * VISIBLE (ultra-workflow-v2.md §3). When a PRE/POST window closes with the
 * task still PENDING and UNCLAIMED — AND the underlying post can still publish
 * — flip it MISSED so the P0 "silent missed warmup" class becomes a surfaced
 * datapoint (runsheet + VA accountability). A task whose post was cancelled /
 * rejected / failed is NOT a miss and is excluded (see the relation filter).
 *
 * ONE atomic `updateMany` (no read-then-write) — the same atomic-guard style as
 * the claim/complete actions. GLOBAL (not VA-scoped): this is a system sweep,
 * not a user request. A CLAIMED-but-unfinished task (claimedAt set, status
 * PENDING) is deliberately LEFT PENDING — the VA picked it up, so it isn't a
 * silent miss; only untouched windows are marked MISSED.
 *
 * Rides the `@@index([status, windowEnd])` on VaWarmupTask.
 *
 * lib/-only: imported by the worker cron (worker/index.ts). NEVER imports app /
 * Next.js code.
 */
import { prisma } from "@/lib/prisma";
import { NON_PUBLISHABLE_WARMUP_POST_STATUSES } from "@/lib/va/warmup-shared";

export interface MissedSweepSummary {
  readonly missed: number;
}

/**
 * Mark every unacknowledged, window-closed warmup task MISSED.
 *
 * @param now the sweep instant (injectable for tests); default `new Date()`.
 */
export async function markMissedWarmupTasks(
  now: Date = new Date(),
): Promise<MissedSweepSummary> {
  const res = await prisma.vaWarmupTask.updateMany({
    where: {
      status: "PENDING",
      claimedAt: null,
      windowEnd: { lt: now },
      // Only tasks whose post can still publish are eligible to be MISSED.
      // A cancelled / rejected / failed post never goes live, so its warmup
      // window closing is NOT a silent miss — flipping it MISSED would inject
      // false negatives into the P0 accountability metric (ops-panel count +
      // runsheet). The VaWarmupTask rows are left PENDING on cancel (no
      // delete/cascade fires on a status change), so filter them out here at
      // the single sweep chokepoint. `scheduledPost` is a required to-one
      // relation, so a relation filter is a safe inner-join constraint. The
      // excluded-status list is the SHARED NON_PUBLISHABLE_WARMUP_POST_STATUSES
      // constant so the runsheet read (lib/va/runsheet.ts) filters on the exact
      // same set.
      scheduledPost: {
        status: { notIn: [...NON_PUBLISHABLE_WARMUP_POST_STATUSES] },
      },
    },
    data: { status: "MISSED" },
  });
  return { missed: res.count };
}
