/**
 * GET /api/community/creator-shares
 *
 * All-time, per-CREATOR rollups for the COMMUNITY dashboard's creator-share
 * donut band ("Top 10 Creators + Others") — the community port of
 * `GET /api/brand/creator-shares`: de-duped video counts + total views, raw
 * engagement (likes + comments), and RAW per-platform views. The client ranks
 * Top 10 + Others per metric and hides a platform's card when
 * `postsByPlatform` reads 0 for it.
 *
 * Query params mirror the Overview selector:
 *   - `range`: "all" | "day" | "week" | "month" | "custom"
 *   - `start`/`end`: required for a valid custom window.
 * No params stays all-time for back-compat.
 *
 * Community scope: every member account counts across ALL their campaigns
 * (NO `campaign.brandId` pin). The payload is MONEY-FREE by type
 * ({@link CreatorSharesData} carries no pay fields).
 *
 * Guarded by `requireCommunityLeader()` (COMMUNITY org owner or team member).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { prisma } from "@/lib/prisma";
import { getCommunityMemberIds } from "@/app/api/community/dashboard/aggregate";
import { aggregateCreatorShares } from "@/lib/community/dashboard/creator-shares";
import { resolveCommunityOverviewWindow } from "@/lib/brand/overview-window";
import type { CreatorSharesData } from "@/lib/community/dashboard-types";

/** The serialized creator-shares response (money-free). */
export type CommunityCreatorSharesApiResponse = CreatorSharesData;

export async function GET(req?: NextRequest) {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  const params = req?.nextUrl.searchParams;
  const resolved = resolveCommunityOverviewWindow({
    rangeParam: params?.get("range") ?? null,
    start: params?.get("start") ?? null,
    end: params?.get("end") ?? null,
  });
  if (!resolved.ok) {
    return NextResponse.json(
      { error: resolved.error },
      { status: resolved.status },
    );
  }

  const memberIds = await getCommunityMemberIds(leader.communityId);

  if (memberIds.length === 0) {
    const empty: CreatorSharesData = {
      creators: [],
      postsByPlatform: { INSTAGRAM: 0, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 },
    };
    return NextResponse.json(empty);
  }

  // Identity lookup for the legend labels (name only — the donut legend
  // doesn't render avatars or emails).
  const users = await prisma.user.findMany({
    where: { id: { in: memberIds } },
    select: { id: true, name: true },
  });
  const identities = users.map((u) => ({ creatorId: u.id, name: u.name }));

  // COMMUNITY scope: no scopeBrandId — all the members' posts count.
  const data = await aggregateCreatorShares(
    memberIds,
    identities,
    undefined,
    resolved.window,
  );

  return NextResponse.json(data);
}
