/**
 * POST /api/campaigns/[id]/inspiration/scrape-all — refresh all sources in a campaign
 */
import { NextRequest, NextResponse } from "next/server";
import { requireProUser } from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import { refreshPublicCreator } from "@/lib/scrape/refresh-public-creator";
import { checkRateLimit } from "@/lib/rate-limit";
import { isSameUtcDay } from "@/lib/date-utc";

type Params = { params: Promise<{ id: string }> };

export async function POST(_req: NextRequest, { params }: Params) {
  // Inspiration scraping is a paid feature — gate on the EFFECTIVE plan so a
  // lapsed/undecided trial (stored plan="MAX") can't keep triggering scrapes.
  const { userId, error } = await requireProUser();
  if (error) return error;

  const rl = await checkRateLimit(`scrape-all:${userId}`, { maxRequests: 5, windowSec: 3600 });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many scrape requests. Try again later." }, { status: 429 });
  }

  const { id } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    select: {
      id: true,
      viewsRefreshCount: true,
      viewsRefreshDate: true,
    },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  // Rate limit — UTC-anchored day comparison (matches the single-source
  // scrape route and /api/dashboard). Local-TZ `toDateString()` made the
  // reset boundary depend on the runtime TZ, which drifted from the other
  // refresh counters that use UTC.
  const isToday =
    campaign.viewsRefreshDate !== null &&
    isSameUtcDay(campaign.viewsRefreshDate, new Date());
  const refreshCount = isToday ? campaign.viewsRefreshCount : 0;
  if (refreshCount >= 3) {
    return NextResponse.json(
      { error: "Maximum 3 scrapes per day per campaign. Try again tomorrow." },
      { status: 429 }
    );
  }

  const sources = await prisma.inspirationSource.findMany({
    where: { campaignId: id, publicCreatorId: { not: null } },
    include: { publicCreator: true },
  });

  if (sources.length === 0) {
    return NextResponse.json({ error: "No sources to scrape" }, { status: 400 });
  }

  // Deduplicate creators (same creator can appear in multiple sources theoretically)
  const creatorIds = [
    ...new Set(sources.map((s) => s.publicCreator!.id)),
  ];

  const results = [];
  for (const creatorId of creatorIds) {
    const result = await refreshPublicCreator(creatorId);
    results.push(result);
  }

  // Increment refresh count
  await prisma.campaign.update({
    where: { id },
    data: {
      viewsRefreshCount: refreshCount + 1,
      viewsRefreshDate: new Date(),
    },
  });

  // Return updated sources
  const updatedSources = await prisma.inspirationSource.findMany({
    where: { campaignId: id, publicCreatorId: { not: null } },
    include: {
      publicCreator: {
        include: { videos: { orderBy: { postedAt: "desc" } } },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  const mapped = updatedSources.map((s) => ({
    id: s.id,
    platform: s.publicCreator!.platform,
    username: s.publicCreator!.username,
    lastScrapedAt: s.publicCreator!.lastScrapedAt,
    scrapeError: s.publicCreator!.scrapeError,
    publicCreatorId: s.publicCreator!.id,
    videos: s.publicCreator!.videos.map((v) => ({
      id: v.id,
      platformVideoId: v.platformVideoId,
      caption: v.caption,
      thumbnailUrl: v.thumbnailUrl,
      postUrl: v.postUrl,
      viewCount: v.viewCount,
      likeCount: v.likeCount,
      commentCount: v.commentCount,
      postedAt: v.postedAt,
    })),
  }));

  console.log(`[Inspiration Scrape All] Campaign ${id}: ${results.length} creators refreshed`);
  return NextResponse.json({ sources: mapped, results });
}
