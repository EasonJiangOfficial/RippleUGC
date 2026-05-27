/**
 * Admin corpus tool — one-shot popular-creator daily sync.
 *
 * Enqueues a popular-creator-daily-sync job on the BullMQ queue that the
 * worker (worker/popular-creator-daily-sync.ts) consumes. Two modes:
 *
 *   POST /api/admin/inspiration/sync-popular-creators
 *     Triggers a sync over every popular creator (isPopular = true). The
 *     worker paces 2 seconds between creators to stay under platform
 *     rate-limits, so a ~44-creator run takes ~90 seconds.
 *
 *   POST /api/admin/inspiration/sync-popular-creators?creatorId=<id>
 *     Triggers a sync scoped to a single creator id. The creator must be
 *     flagged isPopular = true (the worker filters non-popular creators
 *     defensively; this endpoint validates up front for a cleaner 4xx).
 *
 * Returns `{ queued: true, scope: "all" | <creatorId> }` on success.
 *
 * Admin-only via requireAdmin(). Rate-limited 1/minute per admin so an
 * accidental double-click can't pile up two simultaneous tick jobs.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { popularCreatorDailySyncQueue } from "@/lib/queue";
import { checkRateLimit } from "@/lib/rate-limit";

export async function POST(req: NextRequest) {
  const { userId, error } = await requireAdmin();
  if (error) return error;

  const rl = await checkRateLimit(`admin-sync-popular-creators:${userId}`, {
    maxRequests: 1,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests — wait a minute and try again." },
      { status: 429 },
    );
  }

  const creatorId =
    req.nextUrl.searchParams.get("creatorId")?.trim() || undefined;

  // Validate scoped-id up front for a clean 404 — the worker would also
  // skip it via syncCreator's isPopular guard, but pushing a job we know
  // is a no-op is wasted queue churn.
  if (creatorId) {
    const creator = await prisma.publicCreator.findUnique({
      where: { id: creatorId },
      select: { id: true, isPopular: true },
    });
    if (!creator) {
      return NextResponse.json(
        { error: "Creator not found" },
        { status: 404 },
      );
    }
    if (!creator.isPopular) {
      return NextResponse.json(
        {
          error:
            "Creator is not flagged isPopular — toggle the popular flag first.",
        },
        { status: 400 },
      );
    }
  }

  try {
    await popularCreatorDailySyncQueue.add(
      "admin-sync",
      { creatorId },
      {
        jobId: `admin-sync-popular-creators:${userId}:${creatorId ?? "all"}:${Date.now()}`,
      },
    );
    return NextResponse.json({
      queued: true,
      scope: creatorId ?? "all",
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to enqueue sync";
    console.error("[admin sync-popular-creators] Failed:", err);
    return NextResponse.json(
      { error: `Couldn't enqueue sync: ${message}` },
      { status: 502 },
    );
  }
}
