/**
 * Poll-sweep for Sapient scans whose webhook never arrived. Finds pending
 * (QUEUED/RUNNING) scans and re-fetches each via settleScanById. Bounded per
 * run; never throws (per-scan failures are counted + logged). Run by the
 * worker cron — the webhook is the fast path, this is the backstop.
 */
import { prisma } from "@/lib/prisma";
import { settleScanById } from "./settle";

export interface SweepResult {
  scanned: number;
  settled: number;
  errors: number;
}

export async function runSapientPollSweep(limit = 50): Promise<SweepResult> {
  const pending = await prisma.sapientScan.findMany({
    where: { status: { in: ["QUEUED", "RUNNING"] }, scanId: { not: null } },
    orderBy: { createdAt: "asc" },
    take: limit,
    select: { scanId: true },
  });

  let settled = 0;
  let errors = 0;
  for (const row of pending) {
    if (!row.scanId) continue;
    try {
      const status = await settleScanById(row.scanId);
      if (status === "COMPLETE" || status === "FAILED") settled++;
    } catch (err) {
      errors++;
      console.error("[sapient sweep] settle failed:", err);
    }
  }
  return { scanned: pending.length, settled, errors };
}
