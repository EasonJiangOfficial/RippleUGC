/**
 * GET /api/community/latest-posts
 *
 * Paginated LATEST POSTS for the COMMUNITY dashboard — the community port of
 * `GET /api/brand/latest-posts`: members' PlatformPosts newest-first
 * (`postedAt` desc, `id` tiebreak), NOT de-duped per UnifiedVideo (a video
 * cross-posted to IG + TikTok is two rows by design; the de-duped ranking
 * lives at `/api/community/top-videos`). Powers the "Latest Posts" card's
 * first page + its "View All" / "Show more" cursor.
 *
 * Query params:
 *   - `offset` : 0-based cursor into the newest-first list (default 0)
 *   - `limit`  : page size, clamped to [1, LATEST_POSTS_MAX_LIMIT] (default 10)
 *
 * Community scope: every member account counts across ALL their campaigns (NO
 * `campaign.brandId` pin). Money-free by type ({@link LatestPostsPage}).
 *
 * Guarded by `requireCommunityLeader()` (COMMUNITY org owner or team member).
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
import type { LatestPostsPage } from "@/lib/community/dashboard-types";

/** The serialized paginated latest-posts response. */
export type CommunityLatestPostsApiResponse = LatestPostsPage;

export async function GET(req: NextRequest) {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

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

  const memberIds = await getCommunityMemberIds(leader.communityId);

  if (memberIds.length === 0) {
    const empty: LatestPostsPage = { posts: [], nextOffset: null, total: 0 };
    return NextResponse.json(empty);
  }

  // COMMUNITY scope: no scopeBrandId — all the members' posts count.
  const page = await aggregateLatestPosts(
    memberIds,
    { offset, limit },
    undefined,
    withOptionalCampaignId(undefined, campaignId),
  );

  return NextResponse.json(page);
}
