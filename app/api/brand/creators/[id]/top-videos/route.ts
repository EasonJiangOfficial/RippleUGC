/**
 * GET /api/brand/creators/[id]/top-videos — the per-creator Videos card
 * (`components/org/CreatorVideosCard.tsx`) on the brand creator-detail page:
 * one row per VIDEO, its counts totalled over every platform it went out on
 * (contract D, `perCreator`).
 *
 * Query params match /api/brand/top-videos (range/start/end/offset/limit/sort
 * + optional campaignId). SCOPE: memberVisibleAccountWhere — the shared
 * DISPLAY lens (#244), which includes the member's UNATTACHED accounts: an
 * account with no campaign is a normal live connect, not an orphan.
 *
 * IRRELEVANT: passes `hideMarkedIrrelevant: true` (independent of
 * `scopeBrandId`, which stays `undefined` here) so a brand-marked-irrelevant
 * post never ranks in this list, without narrowing the account set the way
 * `scopeBrandId` would (that would drop the unattached/personal-campaign
 * accounts above and reintroduce the #1178 orphan-account bug).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { memberVisibleAccountWhere } from "@/lib/brand/member-visibility";
import {
  aggregateTopVideos,
  TOP_VIDEOS_DEFAULT_LIMIT,
  parseRangeBound,
  TOP_VIDEOS_MAX_LIMIT,
} from "@/lib/community/dashboard/content";
import { resolveCreatorTimeZone } from "@/lib/org/daily-target-calendar";
import { readCampaignIdParam } from "@/lib/community/dashboard/campaign-filter";
import type { TopVideosPage } from "@/lib/community/dashboard-types";

const rangeSchema = z.enum(["day", "week", "month", "all", "custom"]).catch("all");
const sortSchema = z
  .enum(["recent", "views", "likes", "comments", "shares", "saves"])
  .catch("views");

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { id: creatorId } = await params;
  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId: brandId!, creatorId } },
    select: {
      id: true,
      creator: { select: { name: true, email: true } },
    },
  });
  if (!membership) {
    return NextResponse.json(
      { error: "Creator is not a member of your brand" },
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

  const timeZone = await resolveCreatorTimeZone(creatorId);
  const page: TopVideosPage = await aggregateTopVideos(
    [creatorId],
    [
      {
        creatorId,
        name: membership.creator.name,
        email: membership.creator.email,
      },
    ],
    // `campaignId` keeps a video when any member copy is on that deal;
    // its figures still use the whole display lens.
    { range, start, end, offset, limit, sort, perCreator: true, campaignId, timeZone },
    // No scopeBrandId: keep the DISPLAY lens' unattached/personal-campaign
    // accounts (#244/#1178 — an account with no campaign is not an orphan).
    // hideMarkedIrrelevant opts into hiding brand-marked-irrelevant posts
    // WITHOUT narrowing the account set the way scopeBrandId would.
    undefined,
    memberVisibleAccountWhere(creatorId, brandId!),
    true,
  );

  return NextResponse.json(page);
}
