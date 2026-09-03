/**
 * GET    /api/admin/inspiration — stats about public creators
 * POST   /api/admin/inspiration — trigger bulk refresh of all public creators
 * PUT    /api/admin/inspiration — add/upsert a public creator (by URL or handle+platform)
 * PATCH  /api/admin/inspiration — sync individual creator (enqueue rescrape)
 * DELETE /api/admin/inspiration — delete specific creator or clean up broken records
 *
 * DELETE's targeted-deletion branch also evicts any TranscriptCache row
 * sourced from the deleted creator's videos (invalidateCachedTranscriptsForSource)
 * — a cached transcript should not outlive the content it was produced from.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSiteSettings } from "@/lib/site-settings";
import { requireAdmin } from "@/lib/admin-auth";
import { scrapeQueue } from "@/lib/queue";
import {
  addCreatorSchema,
  addPublicCreator,
} from "@/lib/inspiration/popular-creators";
import { invalidateCachedTranscriptsForSource } from "@/lib/inspiration/transcript-lookup";
import { formatHandle } from "@/lib/platform-display";
import { hasLivePfmSourceAccount } from "@/lib/scrape/pfm-preferred";

// codex-review-P1-v3: the Railway scrape worker only handles Instagram + TikTok.
// For YOUTUBE rows we skip the enqueue and write an explanatory scrapeError so
// admins can still curate YouTube creators (niche/popular flags) without the
// worker accidentally calling scrapeTikTokInspiration() on the YouTube handle.
const YOUTUBE_SCRAPER_PENDING_MESSAGE =
  "YouTube scraping is not yet implemented at the worker level. The row is saved for niche/popular curation but no videos will be fetched until the worker adds a YouTube branch.";

// ─── GET — Stats ────────────────────────────────────────────────────────────

export async function GET(_req: NextRequest) {
  const { error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  const [totalCreators, totalVideos, recentlyScraped, withErrors] =
    await Promise.all([
      prisma.publicCreator.count(),
      prisma.publicCreatorVideo.count(),
      prisma.publicCreator.count({
        where: {
          lastScrapedAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
        },
      }),
      prisma.publicCreator.count({
        where: { scrapeError: { not: null } },
      }),
    ]);

  // Platform breakdown
  const [igCreators, ttCreators] = await Promise.all([
    prisma.publicCreator.count({ where: { platform: "INSTAGRAM" } }),
    prisma.publicCreator.count({ where: { platform: "TIKTOK" } }),
  ]);

  // How many unique campaigns are using inspiration
  const campaignsUsingInspiration = await prisma.campaignRefreshLink.findMany({
    select: { campaignId: true },
    distinct: ["campaignId"],
  });

  const creators = await prisma.publicCreator.findMany({
    orderBy: { lastScrapedAt: "desc" },
    take: 50,
    include: {
      _count: { select: { videos: true } },
      refreshTargets: {
        select: { _count: { select: { campaignLinks: true } } },
      },
    },
  });

  return NextResponse.json({
    stats: {
      totalCreators,
      totalVideos,
      recentlyScraped,
      withErrors,
      igCreators,
      ttCreators,
      campaignsUsingInspiration: campaignsUsingInspiration.length,
    },
    creators: creators.map((c) => ({
      id: c.id,
      platform: c.platform,
      username: c.username,
      lastScrapedAt: c.lastScrapedAt,
      scrapeError: c.scrapeError,
      videoCount: c._count.videos,
      usedByCampaigns: c.refreshTargets.reduce(
        (sum, rt) => sum + rt._count.campaignLinks,
        0,
      ),
    })),
  });
}

// ─── PUT — Add/upsert a public creator by URL or handle ────────────────────
//
// Accepts either:
//   { url: "https://www.instagram.com/babblershii/" }
//   { handle: "babblershii", platform: "INSTAGRAM" }
//   { handle: "@khaby.lame", platform: "TIKTOK", popularNicheId: "...", markPopular: true }
//
// Backwards-compatible: legacy callers that pass { platform, username } are
// rewritten into { platform, handle } and accepted.
//
// For IG/TikTok: enqueues an async scrape via scrapeQueue.
// For YouTube: saves the row but writes an explanatory scrapeError instead
// of enqueueing — the worker doesn't have a YouTube branch yet, and we don't
// want it to silently fall through to scrapeTikTokInspiration() on the
// YouTube handle (codex-review-P1-v3).
//
// If scrapeQueue.add() fails (e.g. Redis outage), we surface the error to
// the admin AND mark the row with a scrapeError so the next cron/bulk-refresh
// pass picks it up. The DB row is intentionally kept (idempotent retry).
export async function PUT(req: NextRequest) {
  const { error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  // Backwards-compat shim: old admin clients send { platform, username }.
  if (
    body &&
    typeof body === "object" &&
    !("url" in body) &&
    !("handle" in body) &&
    "username" in (body as Record<string, unknown>)
  ) {
    const b = body as Record<string, unknown>;
    body = {
      handle: b.username,
      platform: b.platform,
      popularNicheId: b.popularNicheId,
      popularRank: b.popularRank,
      markPopular: b.markPopular,
    };
  }

  const parsed = addCreatorSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  let result;
  try {
    result = await addPublicCreator(parsed.data);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to add creator";
    if (message === "Niche not found") {
      return NextResponse.json({ error: message }, { status: 404 });
    }
    return NextResponse.json({ error: message }, { status: 400 });
  }

  // YouTube short-circuit: don't enqueue a scrape (the per-account scraper is
  // not implemented for YouTube). The row is saved for niche/popular curation.
  // We intentionally do NOT write scrapeError here — that field renders as a
  // red error on the creator card, and a not-scraped-by-design YouTube row is
  // not an error. The informational `note` is returned in the API response for
  // admin context only.
  if (result.creator.platform === "YOUTUBE") {
    return NextResponse.json({
      creator: result.creator,
      alreadyExisted: result.alreadyExisted,
      queued: false,
      note: YOUTUBE_SCRAPER_PENDING_MESSAGE,
    });
  }

  // Enqueue an async scrape for IG/TikTok. The Railway worker picks it up.
  // Use a stable jobId per (creatorId, minute-bucket) so repeated clicks
  // within the same minute collapse into one job.
  const bucket = Math.floor(Date.now() / 60_000);
  try {
    await scrapeQueue.add(
      `admin-add-${result.creator.id}`,
      { creatorId: result.creator.id },
      { jobId: `admin-add-${result.creator.id}-${bucket}` },
    );
  } catch (queueErr) {
    // Queue failed (Redis down, etc.). Record the failure on the row so the
    // next bulk refresh / cron picks it up, and report 502 so the admin UI
    // surfaces the problem.
    const queueMsg =
      queueErr instanceof Error ? queueErr.message : String(queueErr);
    try {
      await prisma.publicCreator.update({
        where: { id: result.creator.id },
        data: { scrapeError: `Queue failure: ${queueMsg}` },
      });
    } catch {
      // Best-effort.
    }
    return NextResponse.json(
      {
        error: `Creator saved, but couldn't enqueue scrape: ${queueMsg}. Click "Scrape now" to retry.`,
        creator: { ...result.creator, scrapeError: `Queue failure: ${queueMsg}` },
        alreadyExisted: result.alreadyExisted,
        queued: false,
      },
      { status: 502 },
    );
  }

  return NextResponse.json({
    creator: result.creator,
    alreadyExisted: result.alreadyExisted,
    queued: true,
  });
}

// ─── PATCH — Sync individual creator (enqueue rescrape) ─────────────────────

export async function PATCH(req: NextRequest) {
  const { error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { creatorId } = (body ?? {}) as { creatorId?: string };

  if (!creatorId) {
    return NextResponse.json(
      { error: "creatorId is required" },
      { status: 400 }
    );
  }

  const creator = await prisma.publicCreator.findUnique({
    where: { id: creatorId },
    select: {
      id: true,
      platform: true,
      sourcedFromConnectedAccount: {
        select: { provider: true, disconnectedAt: true },
      },
    },
  });

  if (!creator) {
    return NextResponse.json(
      { error: "Creator not found" },
      { status: 404 }
    );
  }

  // YouTube rescrape short-circuit (same reason as PUT) — EXCEPT when the row
  // carries a live Post-for-Me source account, in which case the worker's
  // PFM-preferred branch refreshes it out of PlatformPost with no scrape.
  if (creator.platform === "YOUTUBE" && !hasLivePfmSourceAccount(creator)) {
    return NextResponse.json(
      { error: YOUTUBE_SCRAPER_PENDING_MESSAGE },
      { status: 501 },
    );
  }

  // Enqueue instead of running synchronously — avoids Vercel function timeout
  // for slow scrape backends. The Railway worker handles it in the background.
  const bucket = Math.floor(Date.now() / 60_000);
  try {
    await scrapeQueue.add(
      `admin-rescrape-${creatorId}`,
      { creatorId },
      { jobId: `admin-rescrape-${creatorId}-${bucket}` },
    );
  } catch (queueErr) {
    const queueMsg =
      queueErr instanceof Error ? queueErr.message : String(queueErr);
    return NextResponse.json(
      { error: `Couldn't enqueue rescrape: ${queueMsg}` },
      { status: 502 },
    );
  }

  return NextResponse.json({ queued: true, creatorId });
}

// ─── DELETE — Delete specific creator or clean up broken records ────────────

export async function DELETE(req: NextRequest) {
  const { error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  // Try to parse body for targeted deletion
  let creatorId: string | undefined;
  try {
    const body = await req.json();
    creatorId = body?.creatorId;
  } catch {
    // No body — fall through to cleanup mode
  }

  // ── Targeted deletion ──
  if (creatorId) {
    const creator = await prisma.publicCreator.findUnique({
      where: { id: creatorId },
      include: {
        refreshTargets: { select: { _count: { select: { campaignLinks: true } } } },
      },
    });

    if (!creator) {
      return NextResponse.json(
        { error: "Creator not found" },
        { status: 404 }
      );
    }

    const linkedCampaigns = creator.refreshTargets.reduce(
      (sum, rt) => sum + rt._count.campaignLinks,
      0,
    );

    // Ids FIRST — deleteMany doesn't return them, and the cross-table
    // TranscriptCache eviction below needs to know which rows are gone (a
    // cached transcript should not outlive the content it was produced
    // from/harvested from — see invalidateCachedTranscriptsForSource's doc).
    const videoIds = (
      await prisma.publicCreatorVideo.findMany({
        where: { creatorId },
        select: { id: true },
      })
    ).map((v) => v.id);

    // Delete all videos for this creator
    const deletedVideos = await prisma.publicCreatorVideo.deleteMany({
      where: { creatorId },
    });

    // Best-effort: evict any TranscriptCache row this creator's (now deleted)
    // videos produced or were harvested from. Never fails the deletion —
    // deleting the source content is the real intent here.
    const evictedTranscripts = await invalidateCachedTranscriptsForSource(
      "PUBLIC_CREATOR_VIDEO",
      videoIds,
    );

    // Delete the PublicCreator record
    await prisma.publicCreator.delete({
      where: { id: creatorId },
    });

    console.log(
      `[Admin] Deleted creator @${creator.username} (${creator.platform}): ${deletedVideos.count} videos, ${linkedCampaigns} campaign links removed, ${evictedTranscripts} cached transcript(s) evicted`
    );

    return NextResponse.json({
      message: `Deleted ${formatHandle(creator.username)} (${creator.platform})`,
      deletedVideos: deletedVideos.count,
      deletedSources: linkedCampaigns,
      evictedTranscripts,
    });
  }

  // ── Bulk cleanup of broken records (no creatorId provided) ──
  const brokenCreators = await prisma.publicCreator.findMany({
    where: {
      lastScrapedAt: null,
      videos: { none: {} },
    },
    include: {
      refreshTargets: { select: { _count: { select: { campaignLinks: true } } } },
    },
  });

  if (brokenCreators.length === 0) {
    return NextResponse.json({
      message: "No broken creator records found",
      deletedCount: 0,
    });
  }

  const creatorIds = brokenCreators.map((c) => c.id);
  const deletedSourcesCount = brokenCreators.reduce(
    (sum, c) =>
      sum + c.refreshTargets.reduce((s, rt) => s + rt._count.campaignLinks, 0),
    0,
  );

  // Delete the broken PublicCreator records (cascades refresh targets + links)
  const deletedCreators = await prisma.publicCreator.deleteMany({
    where: { id: { in: creatorIds } },
  });

  console.log(
    `[Admin Cleanup] Removed ${deletedCreators.count} broken creators and ${deletedSourcesCount} orphaned campaign links`
  );

  return NextResponse.json({
    message: `Cleaned up ${deletedCreators.count} broken creator records and ${deletedSourcesCount} orphaned UGC deal links`,
    deletedCreators: deletedCreators.count,
    deletedSources: deletedSourcesCount,
    details: brokenCreators.map((c) => ({
      id: c.id,
      platform: c.platform,
      username: c.username,
      linkedCampaigns: c.refreshTargets.reduce(
        (s, rt) => s + rt._count.campaignLinks,
        0,
      ),
    })),
  });
}

// ─── POST — Bulk Refresh ────────────────────────────────────────────────────

export async function POST(_req: NextRequest) {
  const { error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  const settings = await getSiteSettings();
  const maxCreators = settings.inspirationMaxScrapePerRun;

  // Pick the never-scraped-first, then oldest-scraped creators so each bulk
  // run cycles through. Skip YouTube creators — the worker can't scrape them
  // yet (codex-review-P1-v3).
  //
  // `ORDER BY "lastScrapedAt" ASC` in Postgres puts NULLs LAST, so the plain
  // `{ lastScrapedAt: "asc" }` shape sorted never-scraped creators BEHIND
  // every creator that had been scraped, including ones scraped seconds
  // earlier. Once the `take` window filled with already-scraped rows, a
  // never-scraped creator could never be reached by this endpoint — not
  // "slow to get to", structurally unreachable. Same defect class as the
  // worker rotation fixed in #1102 (worker/refresh-orchestrator-tick.ts) —
  // that PR fixed the cron rotation but missed this admin-triggered path.
  const creators = await prisma.publicCreator.findMany({
    where: { platform: { not: "YOUTUBE" } },
    orderBy: { lastScrapedAt: { sort: "asc", nulls: "first" } },
    take: maxCreators,
    select: { id: true, username: true },
  });

  if (creators.length === 0) {
    return NextResponse.json({
      message: "No creators to refresh",
      queued: 0,
    });
  }

  // Enqueue jobs into the BullMQ scrape queue. Each creator becomes one
  // `scrape-creator` job. The Railway scrape worker (concurrency: 3 in
  // worker/scrape.ts) processes them in the background — this endpoint
  // returns immediately so the request never hits the Vercel function
  // timeout.
  const ts = Date.now();
  await Promise.all(
    creators.map((creator) =>
      scrapeQueue.add(
        `admin-bulk-${creator.id}`,
        { creatorId: creator.id },
        { jobId: `admin-bulk-${creator.id}-${ts}` },
      ),
    ),
  );

  console.log(
    `[Admin] Queued ${creators.length} creator scrape jobs (max ${maxCreators})`,
  );

  return NextResponse.json({
    message: `Queued ${creators.length} creator(s) for refresh. They'll process in the background. Check back in a couple of minutes.`,
    queued: creators.length,
    creators: creators.map((c) => ({ id: c.id, username: c.username })),
  });
}
