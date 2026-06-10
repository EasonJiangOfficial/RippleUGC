/**
 * GET /api/community/overview
 *
 * Range-filterable OVERVIEW metrics for the COMMUNITY dashboard hero band —
 * the MONEY-FREE port of `GET /api/brand/overview`:
 * { members, videos, views, audience } — videos/views/audience each with a
 * per-platform IG/TT/YT(/FB) split. NO payouts, NO pay cycles, NO `cycle`
 * range: pay constructs never cross to the community lens (hard rule).
 *
 * Query params:
 *   - `range` : "all" | "day" | "week" | "month" | "custom"
 *               (default "all"; unknown values fall back to "all")
 *   - `start` : ISO date — only read when range==="custom"
 *   - `end`   : ISO date — only read when range==="custom" (inclusive of its day)
 *
 * Windowing is on `postedAt` (UTC) via the SAME `resolveRangeWindow` the
 * brand overview uses. Trailing ranges also return current-vs-prior-window
 * deltas; all-time/custom return `deltas: null`.
 *
 * Community scope: posts/accounts across ALL member campaigns (member ids via
 * `BrandMembership(brandId = communityId)`, NO `campaign.brandId` pin — the
 * "layer above brands" model the rest of the community dashboard uses).
 *
 * Guarded by `requireCommunityLeader()` (COMMUNITY org owner or team member).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireCommunityLeader } from "@/lib/community/auth";
import { getCommunityMemberIds } from "@/app/api/community/dashboard/aggregate";
import { resolveRangeWindow } from "@/lib/community/dashboard/content";
import { aggregateOverviewCore } from "@/lib/brand/overview";
import type { CommunityOverviewData } from "@/lib/brand/overview-types";

/** Range preset; NO "cycle" (money construct). Unknown values → "all". */
const rangeSchema = z.enum(["all", "day", "week", "month", "custom"]).catch("all");

/** The serialized community overview response (money-free). */
export type CommunityOverviewApiResponse = CommunityOverviewData;

export async function GET(req: NextRequest) {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  const params = req.nextUrl.searchParams;
  const range = rangeSchema.parse(params.get("range") ?? "all");
  const start = params.get("start");
  const end = params.get("end");

  // Custom range MUST carry a well-formed, non-inverted window (same guard as
  // /api/brand/overview): a missing/non-ISO/NaN bound would silently degrade
  // to a one-sided or all-time scan, so 400 BEFORE aggregating. A same-day
  // pick (start === end) is valid — the resolver extends `end` to end-of-day.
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

  const window = resolveRangeWindow(range, { start, end });
  const memberIds = await getCommunityMemberIds(leader.communityId);

  // Community lens: NO scopeBrandId — every member account counts.
  const core = await aggregateOverviewCore({ memberIds, range, window });

  const response: CommunityOverviewApiResponse = {
    range,
    members: { total: memberIds.length },
    ...core,
  };
  return NextResponse.json(response);
}
