/**
 * GET /api/admin/alerts/aggregate
 *
 * Windowed aggregation surface for the System Health → Overview sub-view.
 * Returns two rollups over a time window (`window` = 24h | 7d | 30d):
 *   - bySource: occurrences per source ranked desc (the "Error AREAS" bar chart)
 *   - byType:   per-fingerprint rows (source · code · severity · windowed count
 *               · first/last seen) for the "Error TYPES" table.
 *
 * Occurrence counts come from `AlertRollup` (the Phase C hourly time-series) so
 * they are TRUE windowed counts — not the cumulative lifetime `occurrenceCount`
 * on SystemAlert. Severity / first-seen / last-seen / message are enriched from
 * the matching SystemAlert rows (AlertRollup carries no severity column).
 *
 * Empty windows (no rollup history yet) return empty arrays — the client shows
 * a "No data yet" state.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

const WINDOW_HOURS: Record<string, number> = { "24h": 24, "7d": 168, "30d": 720 };
const DEFAULT_WINDOW = "24h";

/** UTC hour bucket key "YYYY-MM-DD-HH" — matches lib/alerts/anomaly.hourBucketKey. */
function hourKey(d: Date): string {
  const iso = d.toISOString();
  return `${iso.slice(0, 10)}-${iso.slice(11, 13)}`;
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const guard = await requireAdmin("page:system-health");
  if (guard.error) return guard.error;

  const { searchParams } = new URL(req.url);
  const windowParam = (searchParams.get("window") ?? DEFAULT_WINDOW).trim();
  const hours = WINDOW_HOURS[windowParam] ?? WINDOW_HOURS[DEFAULT_WINDOW];
  const window = WINDOW_HOURS[windowParam] ? windowParam : DEFAULT_WINDOW;

  const now = new Date();
  const since = new Date(now.getTime() - hours * 3_600_000);
  const rollupWhere = { hourBucket: { gte: hourKey(since), lte: hourKey(now) } };

  const [bySourceRows, byFpRows] = await Promise.all([
    prisma.alertRollup.groupBy({
      by: ["source"],
      where: rollupWhere,
      _sum: { count: true },
    }),
    prisma.alertRollup.groupBy({
      by: ["fingerprint"],
      where: { ...rollupWhere, fingerprint: { not: null } },
      _sum: { count: true },
    }),
  ]);

  const bySource = bySourceRows
    .map((r) => ({ source: r.source, count: r._sum.count ?? 0 }))
    .sort((a, b) => b.count - a.count);

  const fingerprints = byFpRows
    .map((r) => r.fingerprint)
    .filter((f): f is string => Boolean(f));
  const countByFp = new Map<string, number>(
    byFpRows
      .filter((r) => r.fingerprint)
      .map((r) => [r.fingerprint as string, r._sum.count ?? 0]),
  );

  const alerts = fingerprints.length
    ? await prisma.systemAlert.findMany({
        where: { fingerprint: { in: fingerprints } },
        select: {
          fingerprint: true,
          source: true,
          code: true,
          severity: true,
          message: true,
          firstSeenAt: true,
          lastSeenAt: true,
          resolvedAt: true,
        },
      })
    : [];

  const byType = alerts
    .map((a) => ({
      fingerprint: a.fingerprint,
      source: a.source,
      code: a.code,
      severity: a.severity,
      message: a.message,
      count: countByFp.get(a.fingerprint) ?? 0,
      firstSeenAt: a.firstSeenAt,
      lastSeenAt: a.lastSeenAt,
      resolved: a.resolvedAt !== null,
    }))
    .sort((a, b) => b.count - a.count);

  return NextResponse.json({ window, since: since.toISOString(), bySource, byType });
}
