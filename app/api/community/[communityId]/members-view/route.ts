/**
 * GET /api/community/[communityId]/members-view
 *
 * CREATOR-FACING community leaderboard. `[communityId]` is the COMMUNITY org id
 * directly (a `User` with `orgType === "COMMUNITY"`). Returns the ranked
 * leaderboard of the viewer's PEERS — every member's views, de-duped video
 * count, avg views, posting cadence, engagement rate, follower count, the
 * platforms they post to, and their individual videos — with the viewer's own
 * row flagged (`isViewer`) and their rank surfaced.
 *
 * MEMBER-GUARDED (security-critical):
 *  - the caller is resolved from the SESSION (`requireSession().userId`) — we
 *    NEVER trust a client-passed identity.
 *  - the caller must be a current `BrandMembership(brandId=communityId,
 *    creatorId=sessionUserId)` member of THIS community, else 403. A creator
 *    cannot view a community they don't belong to even by guessing the id.
 *
 * Money is NEVER included — the member-view shapes carry no earnings field by
 * design and no Payment/Decimal/pay-snapshot is read on this path (the route
 * does not import the leader earnings aggregators). See
 * docs/plans/community-feature.md.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/gating";
import {
  getCommunityMemberIds,
  aggregateMemberLeaderboard,
} from "@/lib/community/member-view/aggregate";
import type { MemberViewResponse } from "@/lib/community/member-view/types";

interface RouteContext {
  params: Promise<{ communityId: string }>;
}

export async function GET(
  _req: Request,
  { params }: RouteContext,
): Promise<NextResponse> {
  // 1. Authenticate — caller identity comes from the SESSION, never the client.
  const { userId: sessionUserId, error } = await requireSession();
  if (error || !sessionUserId) {
    return error ?? NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // A community/brand leader "viewing as" a creator must see the member-view
  // that creator sees — GET reads act as the impersonated creator (mutations
  // are blocked by middleware). resolveActingUserId returns the validated
  // impersonated creator, else falls back to the session user.
  const acting = await resolveActingUserId(sessionUserId);
  const userId = acting.actingUserId ?? sessionUserId;

  const { communityId } = await params;

  // 2. The target must be a real COMMUNITY org (not an arbitrary user/brand id).
  const community = await prisma.user.findUnique({
    where: { id: communityId },
    select: { id: true, orgType: true, brandName: true, name: true },
  });

  if (!community || community.orgType !== COMMUNITY_ORG_TYPE) {
    return NextResponse.json({ error: "Community not found" }, { status: 404 });
  }

  // 3. MEMBER GUARD — verified server-side from the session userId. A non-member
  //    (or a stale/forged client identity) can never read another community's
  //    members. 403, not 404, so a member who mistypes still gets the right
  //    signal while a non-member is explicitly denied.
  const membership = await prisma.brandMembership.findUnique({
    where: {
      brandId_creatorId: { brandId: communityId, creatorId: userId },
    },
    select: { id: true },
  });

  if (!membership) {
    return NextResponse.json(
      { error: "You are not a member of this community" },
      { status: 403 },
    );
  }

  const communityName = community.brandName ?? community.name ?? "Community";
  const memberIds = await getCommunityMemberIds(communityId);

  // Defensive: caller is a member, so there is always ≥1 id — but stay safe.
  if (memberIds.length === 0) {
    const empty: MemberViewResponse = {
      communityName,
      totalMembers: 0,
      totalVideos: 0,
      totalViews: 0,
      viewerRank: null,
      leaderboard: [],
    };
    return NextResponse.json(empty);
  }

  const leaderboard = await aggregateMemberLeaderboard(memberIds, userId);

  const totalVideos = leaderboard.reduce((sum, r) => sum + r.videoCount, 0);
  const totalViews = leaderboard.reduce((sum, r) => sum + r.totalViews, 0);
  const viewerRank =
    leaderboard.find((r) => r.isViewer)?.rank ?? null;

  const response: MemberViewResponse = {
    communityName,
    totalMembers: memberIds.length,
    totalVideos,
    totalViews,
    viewerRank,
    leaderboard,
  };

  return NextResponse.json(response);
}
