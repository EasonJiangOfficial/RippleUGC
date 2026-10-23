/**
 * GET /api/admin/alerts/count
 *
 * Tiny endpoint for the sidebar admin badge. Returns the count of open
 * SystemAlert rows grouped by severity. Polled every 30 s by the sidebar.
 *
 * The badge surfaces a red dot when `critical > 0`. The UI may also show
 * a smaller indicator when `error > 0`.
 *
 * `persistentWarn` is the subset of the open WARNs that are NOT transient (see
 * lib/alerts/persistent-warn.ts): open >= 72 h, or >= 50 occurrences, and still
 * firing. It is reported separately so the badge can be AMBER for "something is
 * quietly dead" without being red for "on fire" — a badge that is always red is
 * a badge nobody reads, which is the failure this whole change is fixing.
 */
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { SYNTHETIC_PROBE_FINGERPRINT } from "@/lib/alerts/synthetic-health";
import { persistentWarnStateWhere } from "@/lib/alerts/persistent-warn";

export async function GET(): Promise<NextResponse> {
  const guard = await requireAdmin("page:system-health");
  if (guard.error) return guard.error;

  const now = new Date();
  const groups = await prisma.systemAlert.groupBy({
    by: ["severity"],
    // Exclude the synthetic alert-health self-test probe — a perpetually-open
    // INFO tick (context.synthetic === true) that would otherwise inflate the
    // sidebar badge's open counts forever without ever being a real incident.
    where: { resolvedAt: null, fingerprint: { not: SYNTHETIC_PROBE_FINGERPRINT } },
    _count: { _all: true },
  });

  // Escalated-WARN count, same synthetic-probe exclusion as above.
  const persistentWarn = await prisma.systemAlert.count({
    where: {
      ...persistentWarnStateWhere(now),
      fingerprint: { not: SYNTHETIC_PROBE_FINGERPRINT },
    },
  });

  const counts = {
    info: 0,
    warn: 0,
    error: 0,
    critical: 0,
    persistentWarn,
    total: 0,
  };
  for (const g of groups) {
    const sev = g.severity.toLowerCase();
    if (sev === "info" || sev === "warn" || sev === "error" || sev === "critical") {
      counts[sev] = g._count._all;
      counts.total += g._count._all;
    }
  }

  return NextResponse.json(counts);
}
