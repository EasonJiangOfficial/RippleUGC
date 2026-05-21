/**
 * POST /api/campaigns/[id]/accounts
 * Body: { accountId: string }
 * Assigns an existing connected account to this campaign.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { triggerMatchIfCampaignCrossPlatform } from "@/lib/matching/trigger";

const schema = z.object({
  accountId: z.string().min(1),
});

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id: campaignId } = await params;

  // Verify campaign belongs to user
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId: userId! },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const body = await req.json();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { accountId } = parsed.data;

  // Verify account belongs to user
  const account = await prisma.connectedAccount.findFirst({
    where: { id: accountId, userId: userId! },
  });
  if (!account) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  // Enforce 1 account per platform per campaign
  const existingSamePlatform = await prisma.connectedAccount.findFirst({
    where: {
      campaignId,
      platform: account.platform,
      disconnectedAt: null,
      id: { not: accountId },
    },
    select: { username: true },
  });
  if (existingSamePlatform) {
    return NextResponse.json(
      { error: `This campaign already has a ${account.platform.toLowerCase()} account (@${existingSamePlatform.username}). Remove it first.` },
      { status: 409 }
    );
  }

  const updated = await prisma.connectedAccount.update({
    where: { id: accountId },
    data: { campaignId },
    select: { id: true, platform: true, username: true, campaignId: true },
  });

  // If this campaign now has both an IG and a TikTok account, kick off
  // cross-platform matching so the same video on both platforms groups.
  await triggerMatchIfCampaignCrossPlatform(userId!, campaignId);

  return NextResponse.json(updated);
}
