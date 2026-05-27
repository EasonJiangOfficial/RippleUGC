/**
 * SystemAlert retention / TTL pruning.
 *
 * Without a cleanup job the table grows unbounded — every recurring
 * scrape-rate-limit hits one row, but a flood of distinct codes
 * (a new failure mode per niche, per creator, per video) would fan out.
 *
 * Policy (codex-review-aligned):
 *   - INFO       — delete > 30 days old
 *   - WARN       — delete > 30 days old
 *   - ERROR      — delete > 90 days old
 *   - CRITICAL   — delete > 180 days old
 *
 * `runAlertCleanup` is called by a daily node-cron tick (see worker/index.ts
 * cron blocks). Returns counts so the heartbeat log captures what was pruned.
 *
 * Soft total-row cap: if cleanup leaves > MAX_TOTAL_ROWS, trim oldest
 * INFO/WARN by lastSeenAt asc until under the cap. CRITICAL rows are
 * never auto-pruned — admin must resolve them manually.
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

  // Per-severity TTL prune.
  for (const [severity, days] of Object.entries(TTL_DAYS_BY_SEVERITY)) {
    if (severity === "CRITICAL") {
      // CRITICAL rows are pruned only when resolved AND older than the
      // TTL window — never auto-delete an unresolved critical.
      const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
      const r = await prisma.systemAlert.deleteMany({
        where: {
          severity,
          resolvedAt: { not: null, lt: cutoff },
        },
      });
      deletedByTtl += r.count;
    } else {
      const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
      const r = await prisma.systemAlert.deleteMany({
        where: {
          severity,
          lastSeenAt: { lt: cutoff },
        },
      });
      deletedByTtl += r.count;
    }
  }

  // Total-row cap. Trim oldest INFO/WARN until under MAX_TOTAL_ROWS.
  let deletedByCap = 0;
  let remaining = await prisma.systemAlert.count();
  if (remaining > MAX_TOTAL_ROWS) {
    const overage = remaining - MAX_TOTAL_ROWS;
    const victims = await prisma.systemAlert.findMany({
      where: { severity: { in: ["INFO", "WARN"] } },
      orderBy: { lastSeenAt: "asc" },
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
