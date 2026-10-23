/**
 * GET /api/admin/alerts/summary
 *
 * "What's on fire now" payload for the System Health → Overview banner + the
 * severity stat strip. Returns:
 *   - open severity counts (info / warn / error / critical) — open = unresolved
 *   - new24h / resolved24h — churn over the trailing 24h
 *   - anomalies: the open Phase C anomaly rows (source = internal/anomaly),
 *                sorted worst-first (OUTAGE → CRITICAL → SPIKE/INFLUX, newest
 *                first on ties) so the banner can headline the worst one
 *   - activeAnomalyCount / activeOutageCount
 *
 * Money-safety: anomaly rows carry only registry source/code + counts context
 * (no PII / earnings) — same guarantee as the AlertRollup they derive from.
 */
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { SYNTHETIC_PROBE_FINGERPRINT } from "@/lib/alerts/synthetic-health";

const DAY_MS = 24 * 3_600_000;

export async function GET(): Promise<NextResponse> {
  const guard = await requireAdmin("page:system-health");
  if (guard.error) return guard.error;

  const now = new Date();
  const dayAgo = new Date(now.getTime() - DAY_MS);

  const [severityGroups, new24h, resolved24h, anomalyRows] = await Promise.all([
    prisma.systemAlert.groupBy({
      by: ["severity"],
      // Exclude the synthetic alert-health self-test probe (a perpetually-open
      // INFO tick, context.synthetic === true) so the open severity strip
      // reflects only real incidents, not the pipeline-liveness heartbeat.
      where: { resolvedAt: null, fingerprint: { not: SYNTHETIC_PROBE_FINGERPRINT } },
      _count: { _all: true },
    }),
    prisma.systemAlert.count({ where: { firstSeenAt: { gte: dayAgo } } }),
    prisma.systemAlert.count({ where: { resolvedAt: { gte: dayAgo } } }),
    prisma.systemAlert.findMany({
      where: { source: ALERT_SOURCES.INTERNAL_ANOMALY, resolvedAt: null },
      select: {
        id: true,
        code: true,
        severity: true,
        message: true,
        entityType: true,
        entityId: true,
        context: true,
        firstSeenAt: true,
        lastSeenAt: true,
        occurrenceCount: true,
      },
    }),
  ]);

  const open = { info: 0, warn: 0, error: 0, critical: 0 };
  for (const g of severityGroups) {
    const s = g.severity.toLowerCase();
    if (s === "info" || s === "warn" || s === "error" || s === "critical") {
      open[s] = g._count._all;
    }
  }

  // Worst-first: OUTAGE (hard-down) > other CRITICAL > SPIKE/INFLUX (ERROR).
  // Tie-break on most-recent onset so the banner's "started Xm ago" is fresh.
  const rank = (a: (typeof anomalyRows)[number]): number =>
    a.code === ALERT_CODES.ANOMALY_OUTAGE ? 3 : a.severity === "CRITICAL" ? 2 : 1;
  const anomalies = [...anomalyRows].sort(
    (a, b) =>
      rank(b) - rank(a) ||
      new Date(b.firstSeenAt).getTime() - new Date(a.firstSeenAt).getTime(),
  );
  const activeOutageCount = anomalies.filter(
    (a) => a.code === ALERT_CODES.ANOMALY_OUTAGE,
  ).length;

  return NextResponse.json({
    open,
    new24h,
    resolved24h,
    openCritical: open.critical,
    openError: open.error,
    openWarn: open.warn,
    anomalies,
    activeAnomalyCount: anomalies.length,
    activeOutageCount,
  });
}
