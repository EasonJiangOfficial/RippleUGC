/**
 * GET /api/admin/alerts/count
 *
 * Tiny endpoint for the sidebar admin badge. Returns the count of open
 * SystemAlert rows grouped by severity. Polled every 30 s by the sidebar.
 *
 * The badge surfaces a red dot when `critical > 0`. The UI may also show
 * a smaller indicator when `error > 0`.
 */
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { SYNTHETIC_PROBE_FINGERPRINT } from "@/lib/alerts/synthetic-health";

export async function GET(): Promise<NextResponse> {
  const guard = await requireAdmin();
  if (guard.error) return guard.error;

  const groups = await prisma.systemAlert.groupBy({
    by: ["severity"],
    // Exclude the synthetic alert-health self-test probe — a perpetually-open
    // INFO tick (context.synthetic === true) that would otherwise inflate the
    // sidebar badge's open counts forever without ever being a real incident.
    where: { resolvedAt: null, fingerprint: { not: SYNTHETIC_PROBE_FINGERPRINT } },
    _count: { _all: true },
  });

  const counts = {
    info: 0,
    warn: 0,
    error: 0,
    critical: 0,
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
