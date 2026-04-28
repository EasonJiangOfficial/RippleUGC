/**
 * GET    /api/admin/inspiration — stats about public creators
 * POST   /api/admin/inspiration — trigger bulk refresh of all public creators
 * PUT    /api/admin/inspiration — add/upsert a public creator
 * PATCH  /api/admin/inspiration — sync individual creator
 * DELETE /api/admin/inspiration — delete specific creator or clean up broken records
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  refreshSinglePublicCreator,
} from "@/lib/scrape/refresh-public-creator";
import { getSiteSettings } from "@/lib/site-settings";
import { requireAdmin } from "@/lib/admin-auth";
import { scrapeQueue } from "@/lib/queue";

// ─── GET — Stats ────────────────────────────────────────────────────────────

export async function GET(_req: NextRequest) {
  const { error } = await requireAdmin();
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
  const campaignsUsingInspiration = await prisma.inspirationSource.findMany({
    select: { campaignId: true },
    distinct: ["campaignId"],
  });

  const creators = await prisma.publicCreator.findMany({
    orderBy: { lastScrapedAt: "desc" },
    take: 50,
    include: {
      _count: { select: { videos: true, inspirationSources: true } },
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
      usedByCampaigns: c._count.inspirationSources,
    })),
  });
}

// ─── PUT — Add/upsert a public creator ──────────────────────────────────────

export async function PUT(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  const body = await req.json();
  const { platform, username } = body as {
    platform?: string;
    username?: string;
  };

  if (!platform || !username) {
    return NextResponse.json(
      { error: "platform and username are required" },
      { status: 400 }
    );
  }

  if (platform !== "INSTAGRAM" && platform !== "TIKTOK") {
    return NextResponse.json(
      { error: "platform must be INSTAGRAM or TIKTOK" },
      { status: 400 }
    );
  }

  // Normalize: lowercase, trim, strip leading @
  const normalizedUsername = username.toLowerCase().trim().replace(/^@/, "");

  if (!normalizedUsername) {
    return NextResponse.json(
      { error: "username cannot be empty" },
      { status: 400 }
    );
  }

  // Upsert — create if new, clear errors if re-adding a previously failed creator
  const creator = await prisma.publicCreator.upsert({
    where: {
      platform_username: { platform, username: normalizedUsername },
    },
    create: { platform, username: normalizedUsername },
    update: { scrapeError: null },
  });

  // Trigger a single-creator refresh (scrape their videos)
  const refreshResult = await refreshSinglePublicCreator(creator.id);

  // Get the updated video count
  const videoCount = await prisma.publicCreatorVideo.count({
    where: { creatorId: creator.id },
  });

  return NextResponse.json({
    creator: {
      id: creator.id,
      platform: creator.platform,
      username: creator.username,
      lastScrapedAt: creator.lastScrapedAt,
      scrapeError: refreshResult.error ?? null,
      videoCount,
    },
    refreshResult,
  });
}

// ─── PATCH — Sync individual creator ────────────────────────────────────────

export async function PATCH(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  const body = await req.json();
  const { creatorId } = body as { creatorId?: string };

  if (!creatorId) {
    return NextResponse.json(
      { error: "creatorId is required" },
      { status: 400 }
    );
  }

  const creator = await prisma.publicCreator.findUnique({
    where: { id: creatorId },
  });

  if (!creator) {
    return NextResponse.json(
      { error: "Creator not found" },
      { status: 404 }
    );
  }

  const result = await refreshSinglePublicCreator(creatorId);

  return NextResponse.json({ result });
}

// ─── DELETE — Delete specific creator or clean up broken records ────────────

export async function DELETE(req: NextRequest) {
  const { error } = await requireAdmin();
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
      include: { _count: { select: { videos: true, inspirationSources: true } } },
    });

    if (!creator) {
      return NextResponse.json(
        { error: "Creator not found" },
        { status: 404 }
      );
    }

    // Delete InspirationSource links first (they reference PublicCreator)
    const deletedSources = await prisma.inspirationSource.deleteMany({
      where: { publicCreatorId: creatorId },
    });

    // Delete all videos for this creator
    const deletedVideos = await prisma.publicCreatorVideo.deleteMany({
      where: { creatorId },
    });

    // Delete the PublicCreator record
    await prisma.publicCreator.delete({
      where: { id: creatorId },
    });

    console.log(
      `[Admin] Deleted creator @${creator.username} (${creator.platform}): ${deletedVideos.count} videos, ${deletedSources.count} inspiration sources removed`
    );

    return NextResponse.json({
      message: `Deleted @${creator.username} (${creator.platform})`,
      deletedVideos: deletedVideos.count,
      deletedSources: deletedSources.count,
    });
  }

  // ── Bulk cleanup of broken records (no creatorId provided) ──
  const brokenCreators = await prisma.publicCreator.findMany({
    where: {
      lastScrapedAt: null,
      videos: { none: {} },
    },
    include: {
      _count: { select: { inspirationSources: true } },
    },
  });

  if (brokenCreators.length === 0) {
    return NextResponse.json({
      message: "No broken creator records found",
      deletedCount: 0,
    });
  }

  const creatorIds = brokenCreators.map((c) => c.id);

  // Delete InspirationSource links first (they reference PublicCreator)
  const deletedSources = await prisma.inspirationSource.deleteMany({
    where: { publicCreatorId: { in: creatorIds } },
  });

  // Delete the broken PublicCreator records
  const deletedCreators = await prisma.publicCreator.deleteMany({
    where: { id: { in: creatorIds } },
  });

  console.log(
    `[Admin Cleanup] Removed ${deletedCreators.count} broken creators and ${deletedSources.count} orphaned inspiration sources`
  );

  return NextResponse.json({
    message: `Cleaned up ${deletedCreators.count} broken creator records and ${deletedSources.count} orphaned inspiration sources`,
    deletedCreators: deletedCreators.count,
    deletedSources: deletedSources.count,
    details: brokenCreators.map((c) => ({
      id: c.id,
      platform: c.platform,
      username: c.username,
      linkedCampaigns: c._count.inspirationSources,
    })),
  });
}

// ─── POST — Bulk Refresh ────────────────────────────────────────────────────

export async function POST(_req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  const settings = await getSiteSettings();
  const maxCreators = settings.inspirationMaxScrapePerRun;

  // Pick the oldest-scraped creators first so each bulk run cycles through.
  const creators = await prisma.publicCreator.findMany({
    orderBy: { lastScrapedAt: "asc" },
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
    message: `Queued ${creators.length} creator(s) for refresh — they'll process in the background. Check back in a couple of minutes.`,
    queued: creators.length,
    creators: creators.map((c) => ({ id: c.id, username: c.username })),
  });
}
