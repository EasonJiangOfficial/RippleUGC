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
import { requireCommunityLeader } from "@/lib/community/auth";
import { getCommunityMemberIds } from "@/app/api/community/dashboard/aggregate";
import { aggregateOverviewCore, aggregateCommunityPayouts } from "@/lib/brand/overview";
import { resolveCommunityOverviewWindow } from "@/lib/brand/overview-window";
import type { CommunityOverviewData } from "@/lib/brand/overview-types";

/** The serialized community overview response (money-free). */
export type CommunityOverviewApiResponse = CommunityOverviewData;

export async function GET(req: NextRequest) {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  const params = req.nextUrl.searchParams;
  const resolved = resolveCommunityOverviewWindow({
    rangeParam: params.get("range"),
    start: params.get("start"),
    end: params.get("end"),
  });
  if (!resolved.ok) {
    return NextResponse.json(
      { error: resolved.error },
      { status: resolved.status },
    );
  }

  const memberIds = await getCommunityMemberIds(leader.communityId);

  // Community lens: NO scopeBrandId — every member account counts. Payouts are
  // LEADER-ONLY (this route is requireCommunityLeader-gated) — total $ paid to
  // all members; never sent on the member-facing path.
  const [core, payouts] = await Promise.all([
    aggregateOverviewCore({
      memberIds,
      range: resolved.range,
      window: resolved.window,
    }),
    aggregateCommunityPayouts(memberIds, resolved.window),
  ]);

  const response: CommunityOverviewApiResponse = {
    range: resolved.range,
    members: { total: memberIds.length },
    payouts,
    ...core,
  };
  return NextResponse.json(response);
}
