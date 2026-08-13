/**
 * GET /api/community/creators/[id]/latest-posts — per-member LATEST POSTS
 * for the community leader's creator-detail page "Latest posts" block.
 *
 * Community twin of GET /api/brand/creators/[id]/latest-posts. Reuses the
 * SHARED `LatestPostsSection` component (dashboard unification #963) — same
 * component, data scope is the only difference (the standing parity rule).
 *
 * Query params (identical to /api/community/latest-posts):
 *   - `offset` : 0-based cursor into the newest-first list (default 0)
 *   - `limit`  : page size, clamped to [1, LATEST_POSTS_MAX_LIMIT] (default 10)
 *
 * SCOPE: this ONE member's posts across ALL their live connected accounts (no
 * `campaign.brandId` pin — the community lens, from the SAME shared builder
 * GET /api/community/creators/[id] uses, so the feed can never disagree with
 * the stat strip above it). An account with no campaign is NOT an orphan; see
 * lib/brand/member-visibility.ts. Money-free by type (LatestPostsPage never
 * carries earnings).
 *
 * TENANCY: requireCommunityLeader (community org owner or team manager) +
 * the creator must be a CURRENT member of THIS leader's community
 * (getCommunityMemberIds) — 403 otherwise. Reuses the SAME authorization the
 * top-level GET /api/community/creators/[id] route applies (there it 404s;
 * here it 403s, mirroring the brand family's cadence-vs-root divergence).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { getCommunityMemberIds } from "@/app/api/community/dashboard/aggregate";
import {
  aggregateLatestPosts,
  LATEST_POSTS_DEFAULT_LIMIT,
  LATEST_POSTS_MAX_LIMIT,
} from "@/lib/community/dashboard/latest-posts";
import {
  readCampaignIdParam,
  withOptionalCampaignId,
} from "@/lib/community/dashboard/campaign-filter";
import { orgVisibleAccountWhere } from "@/lib/brand/member-visibility";
import type { LatestPostsPage } from "@/lib/community/dashboard-types";

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;

  const { id: creatorId } = await params;

  // MEMBER scope (IDOR guard): the requested creator MUST be in THIS
  // leader's community roster — a non-member, unknown id, or empty
  // community all 403.
  const memberIds = await getCommunityMemberIds(communityId!);
  if (!memberIds.includes(creatorId)) {
    return NextResponse.json(
      { error: "Creator is not a member of your community" },
      { status: 403 },
    );
  }

  // Parse + clamp pagination — identical convention to /api/community/latest-posts.
  const searchParams = req.nextUrl.searchParams;
  const campaignId = readCampaignIdParam(searchParams);
  const rawOffset = Number(searchParams.get("offset"));
  const offset =
    Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
  const rawLimit = Number(searchParams.get("limit") || NaN);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(LATEST_POSTS_MAX_LIMIT, Math.max(1, Math.floor(rawLimit)))
    : LATEST_POSTS_DEFAULT_LIMIT;

  // ONE member (never the whole roster) — no scopeBrandId (that pins to
  // `campaign.brandId`, which the community lens must not do). accountWhere
  // carries the SHARED community lens instead, mirroring how the brand twin
  // passes `memberVisibleAccountWhere`.
  const page: LatestPostsPage = await aggregateLatestPosts(
    [creatorId],
    { offset, limit },
    undefined,
    withOptionalCampaignId(
      orgVisibleAccountWhere(creatorId, {
        id: communityId!,
        orgType: "COMMUNITY",
      }),
      campaignId,
    ),
  );

  return NextResponse.json(page);
}
