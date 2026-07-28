/**
 * GET /api/brand/creators/[id]/latest-posts — per-creator LATEST POSTS for
 * the brand creator-detail page's "Latest posts" block.
 *
 * Owner ask: "when I go through to a creator, I should be able to see their
 * most recent posts as well as their top posts — right now it's just the
 * library of their top posts." This is the per-creator scope of the SHARED
 * `LatestPostsSection` component (dashboard unification #963) — same
 * component, data scope is the only difference (the standing parity rule).
 *
 * Query params (identical to /api/brand/latest-posts):
 *   - `offset` : 0-based cursor into the newest-first list (default 0)
 *   - `limit`  : page size, clamped to [1, LATEST_POSTS_MAX_LIMIT] (default 10)
 *
 * SCOPE: the SAME member-visibility lens the rest of this creator's detail
 * page uses (memberVisibleAccountWhere — this brand's campaign accounts PLUS
 * the member's personal-campaign accounts; orphan campaignId-null accounts
 * and another brand's campaign accounts excluded, #244). `memberIds` is
 * pinned to the ONE requested creator (never the whole roster) — this is a
 * per-creator feed, not the dashboard's brand-wide one.
 *
 * TENANCY: requireBrandSession (owner or team manager) + the creator must be
 * a CURRENT BrandMembership member of the caller's brand — 403 otherwise
 * (mirrors GET .../cadence, the closest sibling sub-route under
 * creators/[id]; the top-level GET .../route.ts uses 404 instead — divergent
 * precedent already exists between siblings in this family).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { memberVisibleAccountWhere } from "@/lib/brand/member-visibility";
import {
  aggregateLatestPosts,
  LATEST_POSTS_DEFAULT_LIMIT,
  LATEST_POSTS_MAX_LIMIT,
} from "@/lib/community/dashboard/latest-posts";
import {
  readCampaignIdParam,
  withOptionalCampaignId,
} from "@/lib/community/dashboard/campaign-filter";
import type { LatestPostsPage } from "@/lib/community/dashboard-types";

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { id: creatorId } = await params;

  // Creator must be a member of the caller's brand program.
  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId: brandId!, creatorId } },
    select: { id: true },
  });
  if (!membership) {
    return NextResponse.json(
      { error: "Creator is not a member of your brand" },
      { status: 403 },
    );
  }

  // Parse + clamp pagination — identical convention to /api/brand/latest-posts.
  const searchParams = req.nextUrl.searchParams;
  const campaignId = readCampaignIdParam(searchParams);
  const rawOffset = Number(searchParams.get("offset"));
  const offset =
    Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
  const rawLimit = Number(searchParams.get("limit") || NaN);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(LATEST_POSTS_MAX_LIMIT, Math.max(1, Math.floor(rawLimit)))
    : LATEST_POSTS_DEFAULT_LIMIT;

  // ONE creator (never the whole roster) + the SAME member-visibility account
  // scope the rest of this detail page uses. No scopeBrandId (that pins to
  // `campaign.brandId` ONLY, dropping personal-campaign accounts) —
  // accountWhere carries the member-visible OR clause instead.
  const page: LatestPostsPage = await aggregateLatestPosts(
    [creatorId],
    { offset, limit },
    undefined,
    withOptionalCampaignId(
      memberVisibleAccountWhere(creatorId, brandId!),
      campaignId,
    ),
  );

  return NextResponse.json(page);
}
