/**
 * GET /api/communities/[id]
 *
 * Member-facing community view. `[id]` is the COMMUNITY campaign id the member
 * clicked on /campaigns (a campaign whose brand has `orgType === COMMUNITY`).
 * We resolve the community org from `campaign.brandId`, authorize the caller as
 * a member (automatic — a BrandMembership to that community), then return:
 *
 *   - the community name + headline totals (members / videos / views)
 *   - the OTHER members (peers): each member's videos, total views, and the
 *     distinct brands they work with, aggregated across ALL their campaigns
 *   - a leaderboard ranked by total views with a 7d / 30d / all window toggle
 *
 * Money is NEVER included — the member-facing shapes carry no earnings field by
 * design and no Payment/Decimal is read on this path. See
 * docs/plans/community-feature.md.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resolveActingUserId } from "@/lib/community";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community";
import type {
  CommunityMemberFacingResponse,
  LeaderboardWindow,
} from "@/lib/community";
import {
  aggregateMembers,
  buildLeaderboard,
  getCommunityMemberIds,
} from "../aggregate";

const windowSchema = z
  .enum(["7d", "30d", "all"])
  .default("all")
  .catch("all");

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(
  req: NextRequest,
  { params }: RouteContext,
): Promise<NextResponse> {
  const { actingUserId: userId, scopeOrgId, impersonating, error } =
    await resolveActingUserId();
  if (error) return error;

  const { id: campaignId } = await params;

  const window: LeaderboardWindow = windowSchema.parse(
    req.nextUrl.searchParams.get("window") ?? undefined,
  );

  // Resolve the community org from the clicked campaign's brand. The campaign
  // must belong to a brand whose org is COMMUNITY, else this isn't a community.
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: {
      brandId: true,
      brand: { select: { id: true, orgType: true, brandName: true, name: true } },
    },
  });

  if (
    !campaign?.brandId ||
    !campaign.brand ||
    campaign.brand.orgType !== COMMUNITY_ORG_TYPE
  ) {
    return NextResponse.json({ error: "Community not found" }, { status: 404 });
  }

  const communityId = campaign.brandId;

  // Impersonation scope (TENANT-BOUND / auth seam): the acting id is the
  // impersonated member M, so a BrandMembership check alone would let a leader
  // "viewing as" M unlock ANY community M belongs to — including a community
  // owned by a DIFFERENT org. Authorize the community against the CLAIM ORG the
  // "View as" session is bound to (`scopeOrgId`), not M's memberships: the
  // community must be the very org the session controls. 404 (not 403) so a
  // foreign community M belongs to is indistinguishable from a missing one — the
  // impersonation guard must not become an existence oracle (P1-GATE2 F6);
  // matches the not-a-community 404 above. No-op off-impersonation → self-access
  // is byte-identical.
  if (impersonating && communityId !== scopeOrgId) {
    return NextResponse.json({ error: "Community not found" }, { status: 404 });
  }

  // Authorize: members only see communities they belong to (automatic access,
  // no consent — a BrandMembership to the community org is the membership).
  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId: communityId, creatorId: userId! } },
    select: { id: true },
  });

  if (!membership) {
    return NextResponse.json(
      { error: "You are not a member of this community" },
      { status: 403 },
    );
  }

  const memberIds = await getCommunityMemberIds(communityId);

  // No members (shouldn't happen — caller is one — but stay defensive).
  if (memberIds.length === 0) {
    const empty: CommunityMemberFacingResponse = {
      communityName:
        campaign.brand.brandName ?? campaign.brand.name ?? "Community",
      totalMembers: 0,
      totalVideos: 0,
      totalViews: 0,
      members: [],
      leaderboard: [],
    };
    return NextResponse.json(empty);
  }

  const seeds = await prisma.user.findMany({
    where: { id: { in: memberIds } },
    select: { id: true, name: true, image: true },
  });

  // All-time rollup powers the headline totals + the peer table; a windowed
  // rollup powers the leaderboard ranking.
  const [allTimeRows, windowRows] = await Promise.all([
    aggregateMembers(
      seeds.map((s) => ({ creatorId: s.id, name: s.name, image: s.image })),
      communityId,
      "all",
    ),
    window === "all"
      ? Promise.resolve(null)
      : aggregateMembers(
          seeds.map((s) => ({ creatorId: s.id, name: s.name, image: s.image })),
          communityId,
          window,
        ),
  ]);

  const leaderboard = buildLeaderboard(windowRows ?? allTimeRows);

  const totalVideos = allTimeRows.reduce((sum, r) => sum + r.videoCount, 0);
  const totalViews = allTimeRows.reduce((sum, r) => sum + r.totalViews, 0);

  // Peers = every member except the caller. Sorted by views, descending.
  const peers = allTimeRows
    .filter((r) => r.creatorId !== userId)
    .sort((a, b) => b.totalViews - a.totalViews);

  const response: CommunityMemberFacingResponse = {
    communityName:
      campaign.brand.brandName ?? campaign.brand.name ?? "Community",
    totalMembers: memberIds.length,
    totalVideos,
    totalViews,
    members: peers,
    leaderboard,
  };

  return NextResponse.json(response);
}
