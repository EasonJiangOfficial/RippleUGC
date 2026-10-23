/**
 * GET /api/admin/alerts/rates
 *
 * Hourly occurrence time-series for the System Health → Overview sub-view.
 * Reads `AlertRollup` (Phase C) across the requested window (`window` = 24h |
 * 7d | 30d) and returns:
 *   - hours:         the full, gap-filled UTC hour-bucket axis ("YYYY-MM-DD-HH")
 *   - series:        [{ hour, count }] total occurrences/hour (the rate AreaChart)
 *   - byFingerprint: fingerprint → number[] aligned to `hours` (table sparklines)
 *
 * The axis is generated (not derived from rows) so a quiet hour renders a real
 * zero rather than a gap. Empty windows return zero-filled series — the client
 * shows a "No data yet" state.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

const WINDOW_HOURS: Record<string, number> = { "24h": 24, "7d": 168, "30d": 720 };
const DEFAULT_WINDOW = "24h";
const HOUR_MS = 3_600_000;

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
  const since = new Date(now.getTime() - hours * HOUR_MS);

  // Build the contiguous hour-bucket axis (floored to the hour).
  const start = Math.floor(since.getTime() / HOUR_MS) * HOUR_MS;
  const axis: string[] = [];
  for (let t = start; t <= now.getTime(); t += HOUR_MS) {
    axis.push(hourKey(new Date(t)));
  }
  const idxByHour = new Map<string, number>(axis.map((h, i) => [h, i]));

  const rows = await prisma.alertRollup.findMany({
    where: { hourBucket: { gte: axis[0], lte: axis[axis.length - 1] } },
    select: { hourBucket: true, fingerprint: true, count: true },
    orderBy: { hourBucket: "asc" },
  });

  const totals = new Array<number>(axis.length).fill(0);
  const byFingerprint: Record<string, number[]> = {};
  for (const r of rows) {
    const i = idxByHour.get(r.hourBucket);
    if (i === undefined) continue;
    totals[i] += r.count;
    if (r.fingerprint) {
      const arr = (byFingerprint[r.fingerprint] ??= new Array<number>(axis.length).fill(0));
      arr[i] += r.count;
    }
  }

  const series = axis.map((hour, i) => ({ hour, count: totals[i] }));

  return NextResponse.json({ window, hours: axis, series, byFingerprint });
}
