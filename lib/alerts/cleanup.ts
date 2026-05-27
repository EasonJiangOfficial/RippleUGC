/**
 * SystemAlert retention / TTL pruning.
 *
 * Codex HIGH #8: only RESOLVED rows are TTL-deleted. An UNRESOLVED row
 * (open alert) is never pruned — admin must see it. The previous policy
 * deleted open rows by lastSeenAt only, which could silently erase
 * still-actively-firing INFO/WARN/ERROR alerts.
 *
 * Policy:
 *   - INFO      — resolved > 30 days old → delete
 *   - WARN      — resolved > 30 days old → delete
 *   - ERROR     — resolved > 90 days old → delete
 *   - CRITICAL  — resolved > 180 days old → delete
 *
 * Soft total-row cap: if cleanup leaves > MAX_TOTAL_ROWS, trim oldest
 * RESOLVED rows by resolvedAt ascending, INFO/WARN only (never trim
 * CRITICAL or ERROR even when resolved — those are evidence).
 *
 * `runAlertCleanup` is called by a daily node-cron tick (added in the
 * follow-up alerts-wiring PR). Returns counts so the heartbeat log
 * captures what was pruned.
 */
import { prisma } from "@/lib/prisma";

const TTL_DAYS_BY_SEVERITY: Record<string, number> = {
  INFO: 30,
  WARN: 30,
  ERROR: 90,
  CRITICAL: 180,
};

const MAX_TOTAL_ROWS = 50_000;

export interface CleanupResult {
  deletedByTtl: number;
  deletedByCap: number;
  remaining: number;
}

export async function runAlertCleanup(now: Date = new Date()): Promise<CleanupResult> {
  let deletedByTtl = 0;

  // Per-severity TTL prune. ONLY resolved rows are deleted (codex HIGH #8).
  for (const [severity, days] of Object.entries(TTL_DAYS_BY_SEVERITY)) {
    const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const r = await prisma.systemAlert.deleteMany({
      where: {
        severity,
        resolvedAt: { not: null, lt: cutoff },
      },
    });
    deletedByTtl += r.count;
  }

  // Soft cap. Trim oldest RESOLVED INFO/WARN by resolvedAt asc until under
  // MAX_TOTAL_ROWS. CRITICAL and ERROR rows — even when resolved — are
  // evidence and never auto-deleted by the cap.
  let deletedByCap = 0;
  let remaining = await prisma.systemAlert.count();
  if (remaining > MAX_TOTAL_ROWS) {
    const overage = remaining - MAX_TOTAL_ROWS;
    const victims = await prisma.systemAlert.findMany({
      where: {
        severity: { in: ["INFO", "WARN"] },
        resolvedAt: { not: null },
      },
      orderBy: { resolvedAt: "asc" },
      take: overage,
      select: { id: true },
    });
    if (victims.length > 0) {
      const ids = victims.map((v) => v.id);
      const r = await prisma.systemAlert.deleteMany({ where: { id: { in: ids } } });
      deletedByCap = r.count;
      remaining -= deletedByCap;
    }
  }

  return { deletedByTtl, deletedByCap, remaining };
}
