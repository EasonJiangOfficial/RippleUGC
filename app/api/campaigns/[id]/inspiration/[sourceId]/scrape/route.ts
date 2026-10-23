/**
 * POST /api/campaigns/[id]/inspiration/[sourceId]/scrape — trigger scrape for one source
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import { refreshPublicCreator } from "@/lib/scrape/refresh-public-creator";
import { isSameUtcDay } from "@/lib/date-utc";
import { getCampaignInspirationSourceByLinkId } from "@/lib/refresh/inspiration-read";
import { routeHandler } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string; sourceId: string }> };

async function postHandler(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSoftwareFeatureUser();
  if (error) return error;

  const { id, sourceId } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    select: {
      id: true,
      viewsRefreshCount: true,
      viewsRefreshDate: true,
    },
  });
  if (!campaign) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  const isToday =
    campaign.viewsRefreshDate !== null &&
    isSameUtcDay(campaign.viewsRefreshDate, new Date());
  const refreshCount = isToday ? campaign.viewsRefreshCount : 0;
  if (refreshCount >= 3) {
    return NextResponse.json(
      { error: "Maximum 3 scrapes per day per UGC deal. Try again tomorrow." },
      { status: 429 }
    );
  }

  const link = await prisma.campaignRefreshLink.findFirst({
    where: {
      id: sourceId,
      campaignId: id,
      target: { kind: "PUBLIC_CREATOR", publicCreatorId: { not: null } },
    },
    include: { target: { include: { publicCreator: true } } },
  });
  const publicCreator = link?.target.publicCreator;
  if (!publicCreator) {
    return NextResponse.json({ error: "Source not found" }, { status: 404 });
  }

  const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000);
  if (publicCreator.lastScrapedAt && publicCreator.lastScrapedAt > fiveMinAgo) {
    const cached = await getCampaignInspirationSourceByLinkId(sourceId, id);
    return NextResponse.json({ source: cached, cached: true });
  }

  // F8 fix (cost-control): this is the single-creator, human-initiated
  // "scrape this source" affordance — the one place explicitly allowed to
  // retry a handle already confirmed dead (lib/inspiration/handle-dead-
  // state.ts). Every bulk path (scrape-all, admin bulk, the scrapeQueue
  // worker) leaves refreshPublicCreator's default (blocked) alone. See
  // RefreshPublicCreatorOptions's doc comment for the full rationale.
  const result = await refreshPublicCreator(publicCreator.id, "interactive", {
    allowDeadHandleRetry: true,
  });

  if (result.error) {
    return NextResponse.json(
      { error: `Scrape failed: ${result.error}` },
      { status: 500 }
    );
  }

  await prisma.campaign.update({
    where: { id },
    data: {
      viewsRefreshCount: refreshCount + 1,
      viewsRefreshDate: new Date(),
    },
  });

  const updated = await getCampaignInspirationSourceByLinkId(sourceId, id);
  return NextResponse.json({ source: updated });
}

export const POST = routeHandler("campaigns/[id]/inspiration/[sourceId]/scrape POST", postHandler);
