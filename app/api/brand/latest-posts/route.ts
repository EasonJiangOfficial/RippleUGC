/**
 * GET /api/brand/latest-posts
 *
 * Paginated LATEST POSTS for the brand analytics dashboard — the brand's
 * PlatformPosts newest-first (`postedAt` desc, `id` tiebreak), NOT de-duped
 * per UnifiedVideo (a video cross-posted to IG + TikTok is two rows by
 * design; the de-duped ranking lives at `/api/brand/top-videos`). Powers the
 * "Latest Posts" card's first page + its "View All" / "Show more" cursor.
 *
 * Query params:
 *   - `offset` : 0-based cursor into the newest-first list (default 0)
 *   - `limit`  : page size, clamped to [1, LATEST_POSTS_MAX_LIMIT] (default 10)
 *   - `campaignId` : optional — narrow to accounts on this campaign
 *
 * Brand scope (#244 leak guard): identical to the top-videos route — every
 * post is sourced ONLY from accounts on THIS brand's campaigns
 * (`connectedAccount.campaign.brandId === brand.brandId`), so a creator
 * shared with another brand never exposes that brand's posts here.
 *
 * Guarded by `requireBrandSession()` (owner OR team member). A COMMUNITY org
 * is rejected with 403 — it has its own dashboard at `/community/dashboard`.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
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
import type { LatestPostsPage } from "@/lib/community/dashboard-types";

/** The serialized paginated latest-posts response. */
export type BrandLatestPostsApiResponse = LatestPostsPage;

export async function GET(req: NextRequest) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  // Re-verify the org sub-type from the DB (the JWT `orgType` may be stale). A
  // COMMUNITY org has its own dashboard; reject it so this stays brand-only.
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

  // Parse + clamp pagination (missing/NaN → defaults; out-of-range → bounds).
  // A MISSING/empty `limit` must coerce to NaN (→ the default page size), not
  // through `Number(null) === 0` (→ clamped to 1).
  const params = req.nextUrl.searchParams;
  const campaignId = readCampaignIdParam(params);
  const rawOffset = Number(params.get("offset"));
  const offset =
    Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
  const rawLimit = Number(params.get("limit") || NaN);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(LATEST_POSTS_MAX_LIMIT, Math.max(1, Math.floor(rawLimit)))
    : LATEST_POSTS_DEFAULT_LIMIT;

  const memberIds = await getCommunityMemberIds(brand.brandId);

  if (memberIds.length === 0) {
    const empty: LatestPostsPage = { posts: [], nextOffset: null, total: 0 };
    return NextResponse.json(empty);
  }

  const page = await aggregateLatestPosts(
    memberIds,
    { offset, limit },
    // BRAND scope: pin every post to THIS brand's campaign accounts (#244).
    brand.brandId,
    withOptionalCampaignId(undefined, campaignId),
  );

  return NextResponse.json(page);
}
