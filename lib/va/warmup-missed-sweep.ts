/**
 * lib/va/warmup-missed-sweep.ts — the worker sweep that makes a missed warmup
 * VISIBLE (ultra-workflow-v2.md §3). When a PRE/POST window closes with the
 * task still PENDING and UNCLAIMED, flip it MISSED so the P0 "silent missed
 * warmup" class becomes a surfaced datapoint (runsheet + VA accountability).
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
    },
    data: { status: "MISSED" },
  });
  return { missed: res.count };
}
