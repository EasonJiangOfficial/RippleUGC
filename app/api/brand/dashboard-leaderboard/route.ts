/**
 * GET /api/brand/dashboard-leaderboard?range=&start=&end=&cycleId=
 *
 * Windowed creator leaderboard for the brand dashboard's Overview selector.
 * Brand-scoped and leader-facing: includes read-only accrued earnings for the
 * same window. No params stays all-time.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { attachLeaderboardAccounts } from "@/lib/community/dashboard/leaderboard-accounts";
import { resolveBrandOverviewWindow } from "@/lib/brand/overview-window";
import {
  aggregateMemberEarnings,
  aggregateMembers,
  getCommunityMemberIds,
  rankLeaderboard,
} from "@/app/api/community/dashboard/aggregate";
import type { CommunityLeaderboardEntry } from "@/lib/community/types";

export type BrandDashboardLeaderboardApiResponse = CommunityLeaderboardEntry[];

export async function GET(req: NextRequest) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  const org = await prisma.user.findUnique({
    where: { id: brand.brandId },
    select: { orgType: true },
  });
  if (org?.orgType === COMMUNITY_ORG_TYPE) {
    return NextResponse.json(
      { error: "Use the community dashboard" },
      { status: 403 },
    );
  }

  const params = req.nextUrl.searchParams;
  const resolved = await resolveBrandOverviewWindow({
    brandId: brand.brandId,
    rangeParam: params.get("range"),
    start: params.get("start"),
    end: params.get("end"),
    cycleId: params.get("cycleId"),
  });
  if (!resolved.ok) {
    return NextResponse.json(
      { error: resolved.error },
      { status: resolved.status },
    );
  }

  const memberIds = await getCommunityMemberIds(brand.brandId);
  if (memberIds.length === 0) return NextResponse.json([]);

  const [rows, earningsByMember] = await Promise.all([
    aggregateMembers(
      memberIds,
      resolved.window,
      brand.brandId,
      brand.brandId,
    ),
    aggregateMemberEarnings(memberIds, brand.brandId, resolved.window),
  ]);

  const ranked = rankLeaderboard(rows, earningsByMember);
  const response: BrandDashboardLeaderboardApiResponse =
    await attachLeaderboardAccounts(ranked, {
      scopeBrandId: brand.brandId,
      limit: ranked.length,
    });

  return NextResponse.json(response);
}
