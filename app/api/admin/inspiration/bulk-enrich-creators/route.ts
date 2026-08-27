/**
 * Admin corpus tool — bulk-enrich every un-enriched PublicCreatorVideo from
 * popular creators by nudging the popular-creator enrichment worker.
 *
 * The worker (worker/popular-creator-enrich.ts) pulls un-enriched rows in
 * batches and runs them through the transcribe → hook → classify → embed
 * pipeline. We don't enqueue one job per video — we count what's pending,
 * trigger a batch-tick, and let the worker drain the queue at its own pace
 * (matches the existing trend-enrich queue pattern).
 *
 * POST /api/admin/inspiration/bulk-enrich-creators
 *   [?nicheId=<id>]  Optional niche scope — only enqueue popular creators
 *                    whose `popularNicheId` matches.
 *
 * Returns { queued: <number-of-pending-videos> }.
 *
 * Admin-only via requireAdmin("page:inspiration-content"). Rate-limited to 1 call/min per admin so an
 * accidental double-click doesn't enqueue duplicate batch ticks.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { popularCreatorEnrichQueue } from "@/lib/queue";
import { checkRateLimit } from "@/lib/rate-limit";

export async function POST(req: NextRequest) {
  const { userId, error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  const rl = await checkRateLimit(`admin-bulk-enrich-creators:${userId}`, {
    maxRequests: 1,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Wait a minute and try again." },
      { status: 429 },
    );
  }

  const nicheId = req.nextUrl.searchParams.get("nicheId")?.trim() || undefined;

  try {
    // Mirror the worker's filter exactly (post-mortem #2) — counting rows
    // with `enrichedAt: null` alone would inflate the "queued" number with
    // permanently-dead rows that the worker now skips via `unEnrichable: false`.
    const pending = await prisma.publicCreatorVideo.count({
      where: {
        enrichedAt: null,
        unEnrichable: false,
        creator: {
          isPopular: true,
          ...(nicheId ? { popularNicheId: nicheId } : {}),
        },
      },
    });

    if (pending === 0) {
      return NextResponse.json({ queued: 0 });
    }

    // Nudge the worker with a single batch-tick. The worker pulls
    // un-enriched rows in batches (DEFAULT_BATCH_SIZE per tick) and will
    // continue ticking on its own repeatable schedule.
    await popularCreatorEnrichQueue.add(
      "bulk-enrich-creators",
      { nicheId },
      { jobId: `bulk-enrich-creators:${userId}:${Date.now()}` },
    );

    return NextResponse.json({ queued: pending });
  } catch (err) {
    console.error("[admin bulk-enrich-creators] Failed:", err);
    const message =
      err instanceof Error ? err.message : "Failed to enqueue bulk enrich";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
