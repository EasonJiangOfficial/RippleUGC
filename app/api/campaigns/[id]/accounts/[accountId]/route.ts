/**
 * DELETE /api/campaigns/[id]/accounts/[accountId]
 * Removes an account from a campaign (sets campaignId to null).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import {
  reconcileBrandInspiration,
  reconcileGroupInspiration,
} from "@/lib/brand-inspiration";

type Params = { params: Promise<{ id: string; accountId: string }> };

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id: campaignId, accountId } = await params;

  const account = await prisma.connectedAccount.findFirst({
    where: { id: accountId, userId: userId!, campaignId },
  });
  if (!account) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  await prisma.connectedAccount.update({
    where: { id: accountId },
    data: { campaignId: null },
  });

  // The account is no longer campaign-scoped — drop it from campaign-mates'
  // sync-managed "Same-Campaign Creators" rows now instead of waiting for the
  // daily reconcile cron. (Both helpers swallow their own errors; an account
  // that still has posts targeting the campaign keeps qualifying.)
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { brandId: true, masterCampaignId: true },
  });
  if (campaign?.brandId) {
    await reconcileBrandInspiration(campaign.brandId);
  } else if (campaign?.masterCampaignId) {
    await reconcileGroupInspiration(campaign.masterCampaignId);
  }

  return NextResponse.json({ success: true });
}
