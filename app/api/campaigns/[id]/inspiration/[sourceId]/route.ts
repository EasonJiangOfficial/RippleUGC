/**
 * DELETE /api/campaigns/[id]/inspiration/[sourceId] — remove an inspiration source
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { unlinkPublicCreatorFromCampaign } from "@/lib/refresh/targets";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string; sourceId: string }> };

async function deleteHandler(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id, sourceId } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    select: { id: true },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const link = await prisma.campaignRefreshLink.findFirst({
    where: {
      id: sourceId,
      campaignId: id,
      target: { kind: "PUBLIC_CREATOR", publicCreatorId: { not: null } },
    },
    select: { id: true, target: { select: { publicCreatorId: true } } },
  });
  if (!link) {
    return NextResponse.json({ error: "Source not found" }, { status: 404 });
  }

  if (link.target.publicCreatorId) {
    await unlinkPublicCreatorFromCampaign(id, link.target.publicCreatorId);
  }

  console.log(`[Inspiration DELETE] Removed source ${sourceId} from campaign ${id}`);
  return NextResponse.json({ success: true });
}

export const DELETE = withJsonErrorBoundary("campaigns/[id]/inspiration/[sourceId] DELETE", deleteHandler);
