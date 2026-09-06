/**
 * Admin one-shot trigger for the format-discovery worker.
 *
 * The daily repeatable job (worker/format-discover.ts) clusters enriched
 * videos and auto-publishes new TrendingFormats. This endpoint enqueues a
 * one-shot tick so an admin can run the same job on demand from the
 * Inspiration tab without waiting for the next 24h cycle.
 *
 * POST /api/admin/inspiration/discover-formats
 *
 * Returns { scheduled: true } on success — the worker logs candidates and
 * publish results to stdout, where the admin can audit them.
 *
 * Admin-only via requireAdmin("page:inspiration-content"). Rate-limited to 1 call/min so an accidental
 * double-click doesn't pile on enqueues.
 */
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { formatDiscoveryQueue } from "@/lib/queue";
import { adminFanOutRateLimit } from "@/lib/admin/fanout-rate-limit";

export async function POST() {
  const { userId, error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  const limited = await adminFanOutRateLimit("discover-formats", userId);
  if (limited) return limited;

  try {
    await formatDiscoveryQueue.add(
      "manual-discover",
      {},
      { jobId: `manual-discover:${userId}:${Date.now()}` },
    );
    return NextResponse.json({ scheduled: true });
  } catch (err) {
    console.error("[admin discover-formats] Failed:", err);
    const message =
      err instanceof Error ? err.message : "Failed to enqueue discovery";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
