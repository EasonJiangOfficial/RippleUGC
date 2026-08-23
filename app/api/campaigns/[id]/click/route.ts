import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { resolveActingUserId } from "@/lib/community";
import {
  getSponsoredClickStats,
  isSponsoredCampaignCard,
  recordSponsoredCampaignClick,
} from "@/lib/campaigns/sponsored-click";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function loadCampaign(id: string) {
  return prisma.campaign.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      brandId: true,
      brand: { select: { orgType: true } },
    },
  });
}

async function postHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { actingUserId: userId, error } = await resolveActingUserId();
  if (error) return error;
  const { id } = await params;

  const campaign = await loadCampaign(id);
  if (!campaign || campaign.userId !== userId) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }
  if (!isSponsoredCampaignCard(campaign)) {
    return NextResponse.json(
      { error: "Not a sponsored UGC deal" },
      { status: 400 },
    );
  }

  await recordSponsoredCampaignClick(id, userId!);
  const stats = await getSponsoredClickStats(id, userId!);
  return NextResponse.json(stats);
}

export const POST = withJsonErrorBoundary("campaigns/[id]/click POST", postHandler);

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  const campaign = await loadCampaign(id);
  if (!campaign || campaign.userId !== userId) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }
  if (!isSponsoredCampaignCard(campaign)) {
    return NextResponse.json({ eligible: false, totalClicks: 0, yourClicks: 0 });
  }

  const stats = await getSponsoredClickStats(id, userId!);
  return NextResponse.json({ eligible: true, ...stats });
}
