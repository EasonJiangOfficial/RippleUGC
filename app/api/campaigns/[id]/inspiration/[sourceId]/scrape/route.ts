/**
 * POST /api/campaigns/[id]/inspiration/[sourceId]/scrape — trigger scrape for one source
 */
import { NextRequest, NextResponse } from "next/server";
import { requireProUser } from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import { refreshPublicCreator } from "@/lib/scrape/refresh-public-creator";
import { isSameUtcDay } from "@/lib/date-utc";

type Params = { params: Promise<{ id: string; sourceId: string }> };

export async function POST(_req: NextRequest, { params }: Params) {
  // Inspiration scraping is a paid feature — gate on the EFFECTIVE plan so a
  // lapsed/undecided trial (stored plan="MAX") can't keep triggering scrapes.
  const { userId, error } = await requireProUser();
  if (error) return error;

  const { id, sourceId } = await params;

  // Verify campaign belongs to user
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

  // Rate limit: max 3 refreshes per day per campaign.
  // UTC-anchored day comparison so the reset boundary is consistent across
  // server timezones — `toDateString()` resolved in the runtime's local TZ
  // and could drift relative to the other refresh counters that already use
  // `isSameUtcDay`.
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

  const source = await prisma.inspirationSource.findFirst({
    where: { id: sourceId, campaignId: id },
    include: { publicCreator: true },
  });
  if (!source || !source.publicCreator) {
    return NextResponse.json({ error: "Source not found" }, { status: 404 });
  }

  // Check if this creator was scraped recently (within last 5 min) — use cached data
  const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000);
  if (
    source.publicCreator.lastScrapedAt &&
    source.publicCreator.lastScrapedAt > fiveMinAgo
  ) {
    // Return cached data without re-scraping
    const cached = await getSourceWithVideos(sourceId);
    return NextResponse.json({ source: cached, cached: true });
  }

  // Refresh the shared PublicCreator
  const result = await refreshPublicCreator(source.publicCreator.id);

  if (result.error) {
    return NextResponse.json(
      { error: `Scrape failed: ${result.error}` },
      { status: 500 }
    );
  }

  // Increment refresh count
  await prisma.campaign.update({
    where: { id },
    data: {
      viewsRefreshCount: refreshCount + 1,
      viewsRefreshDate: new Date(),
    },
  });

  const updated = await getSourceWithVideos(sourceId);
  return NextResponse.json({ source: updated });
}

/** Get source mapped to frontend shape */
async function getSourceWithVideos(sourceId: string) {
  const source = await prisma.inspirationSource.findUnique({
    where: { id: sourceId },
    include: {
      publicCreator: {
        include: { videos: { orderBy: { postedAt: "desc" } } },
      },
    },
  });

  if (!source?.publicCreator) return null;

  return {
    id: source.id,
    platform: source.publicCreator.platform,
    username: source.publicCreator.username,
    lastScrapedAt: source.publicCreator.lastScrapedAt,
    scrapeError: source.publicCreator.scrapeError,
    publicCreatorId: source.publicCreator.id,
    videos: source.publicCreator.videos.map((v) => ({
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
  };
}
