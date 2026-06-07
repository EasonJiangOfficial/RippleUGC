/**
 * GET /api/community/dashboard
 *
 * Community LEADER dashboard metrics, aggregated across ALL member campaigns
 * (the "layer above brands" model — group by member userId, never a single
 * campaignId; this is the BUG A fix). Returns:
 *  - totals: members, videos, views (money-free counts)
 *  - members: per-creator rollup WITH read-only earnings metrics (leader only)
 *  - leaderboard: members ranked by total views (all-time, or `?window=`)
 *  - timeSeries: daily views/videos for the last 90 days (views-over-time chart)
 *
 * Guarded by `requireCommunityLeader()` — a brand-session user whose org
 * `orgType === "COMMUNITY"`. Earnings are read-only METRICS: no payout
 * processing, pay-cycles, or invoices ever surface here. See
 * docs/plans/community-feature.md.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireCommunityLeader } from "@/lib/community/auth";
import type {
  CommunityDashboardResponse,
  CommunityMemberRowWithEarnings,
} from "@/lib/community/types";
import {
  getCommunityMemberIds,
  aggregateMembers,
  aggregateMemberEarnings,
  aggregateTimeSeries,
  rankLeaderboard,
  type CommunityTimeSeriesPoint,
} from "./aggregate";

const windowSchema = z.enum(["7d", "30d", "all"]).catch("all");

export interface CommunityDashboardApiResponse
  extends CommunityDashboardResponse {
  timeSeries: CommunityTimeSeriesPoint[];
}

export async function GET(req: NextRequest) {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  const window = windowSchema.parse(
    req.nextUrl.searchParams.get("window") ?? "all",
  );

  const memberIds = await getCommunityMemberIds(leader.communityId);
  const communityName = leader.communityName ?? "Community";

  // Empty community → 200 with zeroed shape (mirror brand dashboard early return).
  if (memberIds.length === 0) {
    const empty: CommunityDashboardApiResponse = {
      communityName,
      totalMembers: 0,
      totalVideos: 0,
      totalViews: 0,
      members: [],
      leaderboard: [],
      timeSeries: await aggregateTimeSeries([]),
    };
    return NextResponse.json(empty);
  }

  // All-time rows drive the member table + totals; the leaderboard re-ranks on
  // the requested window so the toggle changes ranking without re-querying the
  // table. Earnings are layered on for the leader path only.
  const [allTimeRows, windowedRows, earningsByMember, timeSeries] =
    await Promise.all([
      aggregateMembers(memberIds, "all"),
      window === "all"
        ? Promise.resolve(null)
        : aggregateMembers(memberIds, window),
      aggregateMemberEarnings(memberIds),
      aggregateTimeSeries(memberIds),
    ]);

  const members: CommunityMemberRowWithEarnings[] = allTimeRows.map((row) => ({
    ...row,
    totalEarnings: earningsByMember.get(row.creatorId) ?? 0,
  }));

  const totalVideos = allTimeRows.reduce((sum, r) => sum + r.videoCount, 0);
  const totalViews = allTimeRows.reduce((sum, r) => sum + r.totalViews, 0);

  const leaderboard = rankLeaderboard(windowedRows ?? allTimeRows);

  const response: CommunityDashboardApiResponse = {
    communityName,
    totalMembers: memberIds.length,
    totalVideos,
    totalViews,
    members,
    leaderboard,
    timeSeries,
  };

  return NextResponse.json(response);
}
