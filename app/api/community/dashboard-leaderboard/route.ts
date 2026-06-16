/**
 * GET /api/community/dashboard-leaderboard?range=&start=&end=
 *
 * Windowed creator leaderboard for the community dashboard's Overview selector.
 * Leader-facing only: includes read-only earnings metrics, unlike the existing
 * money-free /api/community/leaderboard route. No params stays all-time.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { attachLeaderboardAccounts } from "@/lib/community/dashboard/leaderboard-accounts";
import { resolveCommunityOverviewWindow } from "@/lib/brand/overview-window";
import {
  aggregateMemberEarnings,
  aggregateMembers,
  getCommunityMemberIds,
  rankLeaderboard,
} from "@/app/api/community/dashboard/aggregate";
import type { CommunityLeaderboardEntry } from "@/lib/community/types";

export type CommunityDashboardLeaderboardApiResponse =
  CommunityLeaderboardEntry[];

export async function GET(req: NextRequest) {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  const params = req.nextUrl.searchParams;
  const resolved = resolveCommunityOverviewWindow({
    rangeParam: params.get("range"),
    start: params.get("start"),
    end: params.get("end"),
  });
  if (!resolved.ok) {
    return NextResponse.json(
      { error: resolved.error },
      { status: resolved.status },
    );
  }

  const memberIds = await getCommunityMemberIds(leader.communityId);
  if (memberIds.length === 0) return NextResponse.json([]);

  const [rows, earningsByMember] = await Promise.all([
    aggregateMembers(memberIds, resolved.window, leader.communityId),
    aggregateMemberEarnings(memberIds, undefined, resolved.window),
  ]);

  const ranked = rankLeaderboard(rows, earningsByMember);
  const response: CommunityDashboardLeaderboardApiResponse =
    await attachLeaderboardAccounts(ranked, { limit: ranked.length });

  return NextResponse.json(response);
}
