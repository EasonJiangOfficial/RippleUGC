/**
 * GET /api/brand/top-videos
 *
 * Focused, paginated, range-filtered TOP VIDEOS for the brand analytics dashboard
 * (visual 13, brand variant). The full `/api/brand/dashboard` payload bakes in the
 * first page of all-time top videos; THIS endpoint powers the brand's Top-Videos
 * controls — the Day / Week / Month / Custom range tabs and the "Show more"
 * pagination — WITHOUT re-aggregating the entire 16-visual dashboard on every tab
 * click or load-more.
 *
 * Query params:
 *   - `range`  : "day" | "week" | "month" | "all" | "custom"  (default "all")
 *   - `start`  : ISO date — only read when range==="custom"
 *   - `end`    : ISO date — only read when range==="custom" (inclusive of its day)
 *   - `offset` : 0-based cursor into the ranked, de-duped list (default 0)
 *   - `limit`  : page size, clamped to [1, TOP_VIDEOS_MAX_LIMIT] (default 12)
 *   - `sort`   : "views" | "recent" (default "views" — original behavior
 *                byte-identical). "recent" re-orders the SAME de-duped list by
 *                representative postedAt desc; the best-views representative
 *                still wins each UnifiedVideo group under either sort. Unknown
 *                values fall back to "views" (same resilience as `range`).
 *   - `campaignId` : optional — narrow to accounts currently attached to this
 *                campaign (ANDed onto the brand scope; foreign ids → empty).
 *
 * Brand scope (#244 leak guard): identical to the dashboard route — every post is
 * sourced ONLY from accounts on THIS brand's campaigns
 * (`connectedAccount.campaign.brandId === brand.brandId`), so a creator shared with
 * another brand never exposes that brand's videos here. De-duped per UnifiedVideo.
 *
 * Guarded by `requireBrandSession()` (owner OR team member). A COMMUNITY org is
 * rejected with 403 — it has its own dashboard at `/community/dashboard`.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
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
export type BrandTopVideosApiResponse = TopVideosPage;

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

  const params = req.nextUrl.searchParams;
  const range = rangeSchema.parse(params.get("range") ?? "all");
  const sort = sortSchema.parse(params.get("sort") ?? "views");
  const start = params.get("start");
  const end = params.get("end");
  const campaignId = readCampaignIdParam(params);

  // Custom range MUST carry a well-formed, non-inverted window. Without this
  // guard a missing/non-ISO/NaN bound silently degrades to a one-sided or no-op
  // filter, and an inverted range (start > end) reads as a broad/all-time
  // in-memory scan — so reject it with 400 BEFORE aggregating. A same-day pick
  // (start === end) is VALID: the resolver extends `end` to end-of-day, so it
  // is a real one-day window, not an empty one. (Non-custom ranges resolve
  // their window from `now` and are unaffected.)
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
  // through `Number(null) === 0` (→ clamped to 1) — the dashboard fetchers
  // omit `limit` and expect the documented default-12 pages.
  const rawOffset = Number(params.get("offset"));
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
  const rawLimit = Number(params.get("limit") || NaN);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(TOP_VIDEOS_MAX_LIMIT, Math.max(1, Math.floor(rawLimit)))
    : TOP_VIDEOS_DEFAULT_LIMIT;

  const memberIds = await getCommunityMemberIds(brand.brandId);

  if (memberIds.length === 0) {
    const empty: TopVideosPage = {
      videos: [],
      nextOffset: null,
      total: 0,
      range,
    };
    return NextResponse.json(empty);
  }

  // Light identity lookup for `creatorName` + `creatorEmail` (the brand
  // ranked-row layout shows the owning creator's email under the handle).
  const users = await prisma.user.findMany({
    where: { id: { in: memberIds } },
    select: { id: true, name: true, email: true },
  });
  const members = users.map((u) => ({
    creatorId: u.id,
    name: u.name,
    email: u.email,
  }));

  const page = await aggregateTopVideos(
    memberIds,
    members,
    { range, start, end, offset, limit, sort },
    // BRAND scope: pin every post to THIS brand's campaign accounts (#244).
    brand.brandId,
    withOptionalCampaignId(undefined, campaignId),
  );

  return NextResponse.json(page);
}
