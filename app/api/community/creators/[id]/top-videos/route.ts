/**
 * GET /api/community/creators/[id]/top-videos — the per-member Videos card
 * (`components/org/CreatorVideosCard.tsx`) on the community creator-detail
 * page: one row per VIDEO, its counts totalled over every platform it went
 * out on (contract D, `perCreator`).
 *
 * `?campaignId=` rides the query: a video belongs to every UGC deal with
 * a member copy, so the deal filter runs over whole videos, after grouping. The
 * account lens itself is never narrowed by it.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireCommunityLeader } from "@/lib/community/auth";
import { prisma } from "@/lib/prisma";
import { getCommunityMemberIds } from "@/app/api/community/dashboard/aggregate";
import {
  aggregateTopVideos,
  TOP_VIDEOS_DEFAULT_LIMIT,
  parseRangeBound,
  TOP_VIDEOS_MAX_LIMIT,
} from "@/lib/community/dashboard/content";
import { resolveCreatorTimeZone } from "@/lib/org/daily-target-calendar";
import { readCampaignIdParam } from "@/lib/community/dashboard/campaign-filter";
import { orgVisibleAccountWhere } from "@/lib/brand/member-visibility";
import type { TopVideosPage } from "@/lib/community/dashboard-types";

const rangeSchema = z.enum(["day", "week", "month", "all", "custom"]).catch("all");
const sortSchema = z
  .enum(["recent", "views", "likes", "comments", "shares", "saves"])
  .catch("views");

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;

  const { id: creatorId } = await params;
  const memberIds = await getCommunityMemberIds(communityId!);
  if (!memberIds.includes(creatorId)) {
    return NextResponse.json(
      { error: "Creator is not a member of your community" },
      { status: 403 },
    );
  }

  const searchParams = req.nextUrl.searchParams;
  const range = rangeSchema.parse(searchParams.get("range") ?? "all");
  const sort = sortSchema.parse(searchParams.get("sort") ?? "views");
  const start = searchParams.get("start");
  const end = searchParams.get("end");
  const campaignId = readCampaignIdParam(searchParams);

  if (range === "custom") {
    const startMs = parseRangeBound(start)?.getTime() ?? NaN;
    const endMs = parseRangeBound(end)?.getTime() ?? NaN;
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

  const rawOffset = Number(searchParams.get("offset"));
  const offset =
    Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
  const rawLimit = Number(searchParams.get("limit") || NaN);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(TOP_VIDEOS_MAX_LIMIT, Math.max(1, Math.floor(rawLimit)))
    : TOP_VIDEOS_DEFAULT_LIMIT;

  const user = await prisma.user.findUnique({
    where: { id: creatorId },
    select: { name: true },
  });

  const timeZone = await resolveCreatorTimeZone(creatorId);
  const page: TopVideosPage = await aggregateTopVideos(
    [creatorId],
    [{ creatorId, name: user?.name ?? null }],
    { range, start, end, offset, limit, sort, perCreator: true, campaignId, timeZone },
    undefined,
    orgVisibleAccountWhere(creatorId, {
      id: communityId!,
      orgType: "COMMUNITY",
    }),
  );

  // A community leader never needs a member's email on this surface: drop the
  // (null) key entirely rather than ship it.
  return NextResponse.json({
    ...page,
    videos: page.videos.map(({ creatorEmail: _email, ...v }) => v),
  });
}
