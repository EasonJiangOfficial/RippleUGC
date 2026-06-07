/**
 * GET /api/community/leaderboard?window=7d|30d|all
 *
 * Community members ranked by total video views, aggregated across ALL their
 * campaigns/brands (cross-campaign — contrast with the single-campaign brand
 * leaderboard at `app/api/brand/leaderboard/route.ts`). No `campaignId` param.
 *
 * Returns a bare `CommunityLeaderboardEntry[]` so the shared
 * `components/brand/Leaderboard.tsx` can consume it via its `apiPath` prop.
 * Money-free by type. Guarded by `requireCommunityLeader()`. An invalid
 * `window` value is a 400. See docs/plans/community-feature.md.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireCommunityLeader } from "@/lib/community/auth";
import {
  getCommunityMemberIds,
  aggregateMembers,
  rankLeaderboard,
} from "../dashboard/aggregate";

const windowSchema = z.enum(["7d", "30d", "all"]);

export async function GET(req: NextRequest) {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  const parsed = windowSchema.safeParse(
    req.nextUrl.searchParams.get("window") ?? "all",
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid window. Expected one of: 7d, 30d, all." },
      { status: 400 },
    );
  }

  const memberIds = await getCommunityMemberIds(leader.communityId);
  if (memberIds.length === 0) {
    return NextResponse.json([]);
  }

  const rows = await aggregateMembers(memberIds, parsed.data, leader.communityId);
  return NextResponse.json(rankLeaderboard(rows));
}
