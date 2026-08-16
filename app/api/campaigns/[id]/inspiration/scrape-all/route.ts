/**
 * POST /api/campaigns/[id]/inspiration/scrape-all — refresh all sources in a campaign
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import { refreshPublicCreator } from "@/lib/scrape/refresh-public-creator";
import { checkRateLimit } from "@/lib/rate-limit";
import { isSameUtcDay } from "@/lib/date-utc";
import { listCampaignInspirationSources } from "@/lib/refresh/inspiration-read";
import { routeHandler } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string }> };

async function postHandler(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSoftwareFeatureUser();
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

  const links = await prisma.campaignRefreshLink.findMany({
    where: {
      campaignId: id,
      target: { kind: "PUBLIC_CREATOR", publicCreatorId: { not: null } },
    },
    include: { target: { include: { publicCreator: true } } },
  });

  if (links.length === 0) {
    return NextResponse.json({ error: "No sources to scrape" }, { status: 400 });
  }

  const creatorIds = [
    ...new Set(
      links
        .map((l) => l.target.publicCreator?.id)
        .filter((cid): cid is string => Boolean(cid)),
    ),
  ];

  const results = [];
  for (const creatorId of creatorIds) {
    const result = await refreshPublicCreator(creatorId);
    results.push(result);
  }

  await prisma.campaign.update({
    where: { id },
    data: {
      viewsRefreshCount: refreshCount + 1,
      viewsRefreshDate: new Date(),
    },
  });

  const mapped = await listCampaignInspirationSources(id);

  console.log(`[Inspiration Scrape All] Campaign ${id}: ${results.length} creators refreshed`);
  return NextResponse.json({ sources: mapped, results });
}

export const POST = routeHandler("campaigns/[id]/inspiration/scrape-all POST", postHandler);
