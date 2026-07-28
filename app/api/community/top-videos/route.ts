/**
 * GET /api/community/top-videos
 *
 * Focused, paginated, range-filtered TOP VIDEOS for the COMMUNITY dashboard —
 * the community port of `GET /api/brand/top-videos`. The full
 * `/api/community/dashboard` payload bakes in the first page of all-time top
 * videos; THIS endpoint powers the interactive Top-Videos card's controls —
 * the Day / Week / Month / Custom range tabs, the views/recent sort and the
 * "Show more" pagination — WITHOUT re-aggregating the 16-visual dashboard.
 *
 * Query params (identical to the brand route):
 *   - `range`  : "day" | "week" | "month" | "all" | "custom"  (default "all")
 *   - `start`  : ISO date — only read when range==="custom"
 *   - `end`    : ISO date — only read when range==="custom" (inclusive of its day)
 *   - `offset` : 0-based cursor into the ranked, de-duped list (default 0)
 *   - `limit`  : page size, clamped to [1, TOP_VIDEOS_MAX_LIMIT] (default 12)
 *   - `sort`   : "views" | "recent" (default "views")
 *   - `campaignId` : optional — narrow to accounts on this campaign
 *
 * Community scope: every member account counts across ALL their campaigns (NO
 * `campaign.brandId` pin). De-duped per UnifiedVideo. Money-free by type.
 * Member emails ride along on rows (`creatorEmail`) exactly like the baked
 * dashboard payload — this is a LEADER-facing surface (leaders already see
 * member emails on their creators pages); the MEMBER-facing view never calls
 * this route.
 *
 * Guarded by `requireCommunityLeader()` (COMMUNITY org owner or team member).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireCommunityLeader } from "@/lib/community/auth";
import { prisma } from "@/lib/prisma";
import { getCommunityMemberIds } from "@/app/api/community/dashboard/aggregate";
import {
  aggregateTopVideos,
  TOP_VIDEOS_DEFAULT_LIMIT,
  TOP_VIDEOS_MAX_LIMIT,
} from "@/lib/community/dashboard/content";
import type { TopVideosPage } from "@/lib/community/dashboard-types";
import {
  readCampaignIdParam,
  withOptionalCampaignId,
} from "@/lib/community/dashboard/campaign-filter";

/** Range preset; unknown values fall back to the all-time default. */
const rangeSchema = z
  .enum(["day", "week", "month", "all", "custom"])
  .catch("all");

/** Sort order; unknown values fall back to the views default (no 500). */
const sortSchema = z.enum(["views", "recent"]).catch("views");

/** The serialized paginated top-videos response. */
export type CommunityTopVideosApiResponse = TopVideosPage;

export async function GET(req: NextRequest) {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  const params = req.nextUrl.searchParams;
  const range = rangeSchema.parse(params.get("range") ?? "all");
  const sort = sortSchema.parse(params.get("sort") ?? "views");
  const start = params.get("start");
  const end = params.get("end");
  const campaignId = readCampaignIdParam(params);

  // Custom range MUST carry a well-formed, non-inverted window (same guard as
  // the brand route): reject with 400 BEFORE aggregating. A same-day pick
  // (start === end) is VALID — the resolver extends `end` to end-of-day.
  if (range === "custom") {
    const startMs = start ? Date.parse(start) : NaN;
    const endMs = end ? Date.parse(end) : NaN;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) {
      return NextResponse.json(
        {
          error:
            "Custom range requires valid start and end dates with start on or before end",
        },
        { status: 400 },
      );
    }
  }

  // Parse + clamp pagination (missing/NaN → defaults; out-of-range → bounds).
  // A MISSING/empty `limit` must coerce to NaN (→ the default page size), not
  // through `Number(null) === 0` (→ clamped to 1).
  const rawOffset = Number(params.get("offset"));
  const offset =
    Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
  const rawLimit = Number(params.get("limit") || NaN);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(TOP_VIDEOS_MAX_LIMIT, Math.max(1, Math.floor(rawLimit)))
    : TOP_VIDEOS_DEFAULT_LIMIT;

  const memberIds = await getCommunityMemberIds(leader.communityId);

  if (memberIds.length === 0) {
    const empty: TopVideosPage = {
      videos: [],
      nextOffset: null,
      total: 0,
      range,
    };
    return NextResponse.json(empty);
  }

  // Light identity lookup for `creatorName` + `creatorEmail` (the ranked-row
  // layout shows the owning member's email under the handle — leader-facing).
  const users = await prisma.user.findMany({
    where: { id: { in: memberIds } },
    select: { id: true, name: true, email: true },
  });
  const members = users.map((u) => ({
    creatorId: u.id,
    name: u.name,
    email: u.email,
  }));

  // COMMUNITY scope: no scopeBrandId — all the members' posts count.
  const page = await aggregateTopVideos(
    memberIds,
    members,
    {
      range,
      start,
      end,
      offset,
      limit,
      sort,
    },
    undefined,
    withOptionalCampaignId(undefined, campaignId),
  );

  return NextResponse.json(page);
}
