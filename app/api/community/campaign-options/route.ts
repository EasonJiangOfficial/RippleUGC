/**
 * GET /api/community/campaign-options — distinct campaigns attached to live
 * member accounts in THIS community. Powers Top Videos / Latest Posts filters.
 */
import { NextResponse } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { prisma } from "@/lib/prisma";
import { getCommunityMemberIds } from "@/app/api/community/dashboard/aggregate";
import type { DashboardCampaignOption } from "@/lib/community/dashboard-types";

export async function GET() {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;

  const memberIds = await getCommunityMemberIds(communityId!);
  if (memberIds.length === 0) {
    return NextResponse.json([] as DashboardCampaignOption[]);
  }

  const accounts = await prisma.connectedAccount.findMany({
    where: {
      userId: { in: memberIds },
      disconnectedAt: null,
      campaignId: { not: null },
      // Archiving leaves accounts bound; an archived deal is not a filter option.
      campaign: { archivedAt: null },
    },
    select: { campaign: { select: { id: true, name: true } } },
  });

  const options = Array.from(
    new Map(
      accounts
        .filter((a) => a.campaign)
        .map((a) => [
          a.campaign!.id,
          { id: a.campaign!.id, name: a.campaign!.name },
        ]),
    ).values(),
  ).sort((a, b) => a.name.localeCompare(b.name));

  return NextResponse.json(options);
}
