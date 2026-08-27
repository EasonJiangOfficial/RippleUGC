/**
 * Admin corpus tool — one-shot popular-creator daily sync.
 *
 * Enqueues a popular-creator-daily-sync job on the BullMQ queue that the
 * worker (worker/popular-creator-daily-sync.ts) consumes. Two modes:
 *
 *   POST /api/admin/inspiration/sync-popular-creators
 *     Triggers a sync over the worker's FULL non-scoped selection — every
 *     isPopular=true creator OR creator linked into an ACTIVE (non-archived,
 *     non-master) campaign as an inspiration source (see
 *     POPULAR_OR_LINKED_SELECTION_WHERE in lib/popular-creator-sync.ts; NOT
 *     just isPopular anymore, and deliberately plan-agnostic — see that
 *     constant's doc comment). The worker paces 2 seconds between creators
 *     to stay under platform rate-limits, so total run time scales with
 *     that combined population, not a fixed creator count.
 *
 *   POST /api/admin/inspiration/sync-popular-creators?creatorId=<id>
 *     Triggers a sync scoped to a single creator id. Unlike the non-scoped
 *     mode above, this path INTENTIONALLY stays isPopular-only — the creator
 *     must be flagged isPopular = true (the worker filters non-popular
 *     creators defensively; this endpoint validates up front for a cleaner
 *     4xx). Not widened to the campaign-linked criteria: an admin
 *     manually re-syncing one creator by id is expected to already know
 *     it's a popular creator, and this route's own validation message
 *     ("Toggle the popular flag first") would otherwise be misleading for a
 *     linked-but-not-popular creator.
 *
 * Returns `{ queued: true, scope: "all" | <creatorId> }` on success.
 *
 * Admin-only via requireAdmin("page:inspiration-content"). Rate-limited 1/minute per admin so an
 * accidental double-click can't pile up two simultaneous tick jobs.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { popularCreatorDailySyncQueue } from "@/lib/queue";
import { checkRateLimit } from "@/lib/rate-limit";

export async function POST(req: NextRequest) {
  const { userId, error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  const rl = await checkRateLimit(`admin-sync-popular-creators:${userId}`, {
    maxRequests: 1,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Wait a minute and try again." },
      { status: 429 },
    );
  }

  const creatorId =
    req.nextUrl.searchParams.get("creatorId")?.trim() || undefined;

  // Validate scoped-id up front for a clean 404 — the worker's own
  // findMany({ where: { id: scopedCreatorId, isPopular: true } }) would also
  // return nothing for a non-popular creator (see runDailySync), but pushing
  // a job we already know is a no-op is wasted queue churn.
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
            "Creator is not flagged isPopular. Toggle the popular flag first.",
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
        // Colon-free on purpose. BullMQ >= 5.58.7 rejects a custom jobId with
        // any colon count other than 0 or exactly 2, so this THREE-colon shape
        // threw on every call from the 5.34 → 5.81 bump onward — the admin
        // "sync popular creators" button has been dead since. Dashes carry the
        // same information with no validation surface. The four sibling admin
        // routes sit at exactly two colons and survive by luck, not design: a
        // fifth segment would break each of them the same way.
        jobId: `admin-sync-popular-creators-${userId}-${creatorId ?? "all"}-${Date.now()}`,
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
