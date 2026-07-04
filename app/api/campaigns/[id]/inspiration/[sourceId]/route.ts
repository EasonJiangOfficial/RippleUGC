/**
 * DELETE /api/campaigns/[id]/inspiration/[sourceId] — remove an inspiration source
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { unlinkPublicCreatorFromCampaign } from "@/lib/refresh/targets";

type Params = { params: Promise<{ id: string; sourceId: string }> };

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id, sourceId } = await params;

  // Verify campaign belongs to user
  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    select: { id: true },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  // Verify source belongs to this campaign
  const source = await prisma.inspirationSource.findFirst({
    where: { id: sourceId, campaignId: id },
  });
  if (!source) {
    return NextResponse.json({ error: "Source not found" }, { status: 404 });
  }

  if (source.publicCreatorId) {
    await unlinkPublicCreatorFromCampaign(id, source.publicCreatorId);
  }

  // Cascade deletes associated videos
  await prisma.inspirationSource.delete({ where: { id: sourceId } });

  console.log(`[Inspiration DELETE] Removed source ${sourceId} from campaign ${id}`);
  return NextResponse.json({ success: true });
}
