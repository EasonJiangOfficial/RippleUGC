/**
 * Admin corpus tool — enqueue a missing-mediaUrl backfill (post-mortem #2).
 *
 * Re-scrapes PublicCreatorVideo (or TrendVideo) rows whose `mediaUrl` is null
 * and `unEnrichable` is false, then either fixes the mediaUrl or marks the
 * row `unEnrichable = true` with an auditable reason. See
 * lib/inspiration/backfill-mediaurls.ts for the per-row decision matrix.
 *
 * The actual work happens on the Railway worker (worker/media-url-backfill.ts)
 * — this endpoint just enqueues a job and returns. Each job processes up to
 * `limit` rows with 2-second pacing, so a 50-row default tops out at ~100 s.
 *
 * POST /api/admin/inspiration/backfill-mediaurls
 *   ?limit=N           Cap on rows processed per job (default 50, max 200).
 *   ?platform=P        INSTAGRAM | TIKTOK — restrict to one platform.
 *   ?table=T           PublicCreatorVideo (default) | TrendVideo.
 *   ?dryRun=1          Log decisions but don't write — useful for previewing.
 *
 * Returns { queued: true, candidatePool: <number-of-null-mediaUrl-rows> }.
 *
 * Admin-only via requireAdmin("page:inspiration-content"). Rate-limited 1/minute per admin so an
 * accidental double-click doesn't pile up duplicate scrape pressure.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import {
  mediaUrlBackfillQueue,
  type MediaUrlBackfillJobData,
} from "@/lib/queue";
import { checkRateLimit } from "@/lib/rate-limit";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export async function POST(req: NextRequest) {
  const { userId, error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  const rl = await checkRateLimit(
    `admin-backfill-mediaurls:${userId}`,
    { maxRequests: 1, windowSec: 60 },
  );
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Wait a minute and try again." },
      { status: 429 },
    );
  }

  const params = req.nextUrl.searchParams;

  // ── Parse + validate flags ────────────────────────────────────────────
  let limit: number | undefined;
  const limitRaw = params.get("limit");
  if (limitRaw !== null) {
    const n = Number(limitRaw);
    if (!Number.isFinite(n) || n <= 0) {
      return NextResponse.json(
        { error: "limit must be a positive number" },
        { status: 400 },
      );
    }
    limit = Math.min(Math.floor(n), MAX_LIMIT);
  }

  const platformRaw = params.get("platform");
  let platform: "INSTAGRAM" | "TIKTOK" | undefined;
  if (platformRaw !== null) {
    if (platformRaw !== "INSTAGRAM" && platformRaw !== "TIKTOK") {
      return NextResponse.json(
        { error: "platform must be INSTAGRAM or TIKTOK" },
        { status: 400 },
      );
    }
    platform = platformRaw;
  }

  const tableRaw = params.get("table");
  let table: "PublicCreatorVideo" | "TrendVideo" | undefined;
  if (tableRaw !== null) {
    if (
      tableRaw !== "PublicCreatorVideo" &&
      tableRaw !== "TrendVideo"
    ) {
      return NextResponse.json(
        { error: "table must be PublicCreatorVideo or TrendVideo" },
        { status: 400 },
      );
    }
    table = tableRaw;
  }
  const targetTable = table ?? "PublicCreatorVideo";

  const dryRun = params.get("dryRun") === "1" || params.get("dryRun") === "true";

  try {
    // Surface the size of the candidate pool back to the admin UI so the
    // operator sees "yes, there's actually something to backfill" before
    // they commit to a job that takes minutes to run.
    const candidatePool =
      targetTable === "PublicCreatorVideo"
        ? await prisma.publicCreatorVideo.count({
            where: {
              mediaUrl: null,
              unEnrichable: false,
              ...(platform ? { creator: { platform } } : {}),
            },
          })
        : await prisma.trendVideo.count({
            where: {
              mediaUrl: null,
              unEnrichable: false,
              ...(platform ? { platform } : {}),
            },
          });

    const jobData: MediaUrlBackfillJobData = {
      ...(limit !== undefined ? { limit } : {}),
      ...(platform !== undefined ? { platform } : {}),
      ...(table !== undefined ? { table } : {}),
      ...(dryRun ? { dryRun: true } : {}),
    };

    await mediaUrlBackfillQueue.add(
      "admin-backfill",
      jobData,
      {
        jobId: `admin-backfill-mediaurls:${userId}:${Date.now()}`,
      },
    );

    return NextResponse.json({
      queued: true,
      candidatePool,
      limit: limit ?? DEFAULT_LIMIT,
      platform: platform ?? "all",
      table: targetTable,
      dryRun,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to enqueue backfill";
    console.error("[admin backfill-mediaurls] Failed:", err);
    return NextResponse.json(
      { error: `Couldn't enqueue backfill: ${message}` },
      { status: 502 },
    );
  }
}
