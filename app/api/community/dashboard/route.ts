/**
 * GET /api/community/dashboard
 *
 * Community LEADER dashboard — the redesigned, design-forward payload powering
 * the 16 visuals. Aggregated across ALL member campaigns/brands (the "layer
 * above brands" model — group by member `userId`, never a single `campaignId`;
 * this is the BUG A fix). Views/videos source from `PlatformPost` (every synced
 * post across each member's CONNECTED ACCOUNTS), NOT just Ripple-posted
 * `ScheduledPost`.
 *
 * The response is the foundation {@link CommunityDashboardData} shape (hero KPIs
 * + the four grouped visual bundles: trends, creators, campaigns, content +
 * members table + leaderboard), PLUS the legacy flat keys
 * (`totalMembers`/`totalVideos`/`totalViews`/`timeSeries`) retained for
 * back-compat with the current page + the existing route tests. The flat
 * counts come from the ScheduledPost-keyed `aggregateMembers` rollup (Ripple
 * activity); the `hero` block reports the richer PlatformPost-backed totals.
 *
 * Guarded by `requireCommunityLeader()` — a brand-session user whose org
 * `orgType === "COMMUNITY"`. Earnings are read-only METRICS (no payout
 * processing) and NEVER reach the member-facing path. See
 * docs/plans/community-dashboard.md.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireCommunityLeader } from "@/lib/community/auth";
import type {
  CommunityMemberRowWithEarnings,
  CommunityLeaderboardEntry,
} from "@/lib/community/types";
import type {
  CommunityDashboardData,
  DashboardWindow,
} from "@/lib/community/dashboard-types";
import {
  getCommunityMemberIds,
  aggregateMembers,
  aggregateMemberEarnings,
  aggregateTimeSeries,
  rankLeaderboard,
  type CommunityTimeSeriesPoint,
} from "./aggregate";
import { aggregateTrends, aggregateHeroKpis } from "@/lib/community/dashboard/trends";
import { aggregateCreatorsHealth } from "@/lib/community/dashboard/creators-health";
import { aggregateCampaigns } from "@/lib/community/dashboard/campaigns";
import { aggregateContent } from "@/lib/community/dashboard/content";

/**
 * Trends/hero window. The hero deltas are fixed at 30d-vs-prior-30d internally;
 * `?window` only widens the trend series (30d default, 90d for the longer view).
 * Unknown values fall back to the 30d default.
 */
const windowSchema = z.enum(["30d", "90d"]).catch("30d");

/** Empty zeroed creator-health bundle for the no-members path. */
function emptyCreators(): CommunityDashboardData["creators"] {
  return {
    activity: { activeWindowDays: 30, active: 0, dormant: 0, total: 0 },
    engagement: [],
    momentum: [],
    avgViews: [],
  };
}

/** Empty zeroed campaigns bundle for the no-members path. */
function emptyCampaigns(): CommunityDashboardData["campaigns"] {
  return {
    performance: [],
    creatorsPerCampaign: [],
    brands: [],
    leaderboard: [],
  };
}

/**
 * Full serialized response: the foundation {@link CommunityDashboardData} plus
 * the legacy flat counts + `timeSeries` retained for the current page and the
 * existing route tests. `totalMembers`/`totalVideos`/`totalViews` mirror the
 * ScheduledPost-keyed member rollup (back-compat); the richer PlatformPost
 * totals live in `hero`.
 */
export interface CommunityDashboardApiResponse extends CommunityDashboardData {
  /** @deprecated use `hero.totalMembers` — retained for back-compat. */
  totalMembers: number;
  /** @deprecated use `hero.totalVideos` — retained for back-compat. */
  totalVideos: number;
  /** @deprecated use `hero.totalViews` — retained for back-compat. */
  totalViews: number;
  /** @deprecated views/videos-over-time; superseded by `trends`. */
  timeSeries: CommunityTimeSeriesPoint[];
}

export async function GET(req: NextRequest) {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  const window: DashboardWindow = windowSchema.parse(
    req.nextUrl.searchParams.get("window") ?? "30d",
  );

  const memberIds = await getCommunityMemberIds(leader.communityId);
  const communityName = leader.communityName ?? "Community";

  // Empty community → 200 with a fully zeroed-but-shaped payload. We still build
  // the trend series (zero-seeded days) + a zeroed hero so the client renders
  // empty states, not gaps. No post aggregation runs (the existing route test
  // asserts `scheduledPost.findMany` is never called for an empty community).
  if (memberIds.length === 0) {
    const [trends, hero, content] = await Promise.all([
      aggregateTrends([], window, leader.communityId),
      aggregateHeroKpis([], leader.communityId),
      aggregateContent([], []),
    ]);
    const empty: CommunityDashboardApiResponse = {
      communityName,
      window,
      hero,
      trends,
      creators: emptyCreators(),
      campaigns: emptyCampaigns(),
      content,
      members: [],
      leaderboard: [],
      // Legacy keys.
      totalMembers: 0,
      totalVideos: 0,
      totalViews: 0,
      timeSeries: await aggregateTimeSeries([]),
    };
    return NextResponse.json(empty);
  }

  // All-time member rollup (ScheduledPost-keyed) drives the members table, the
  // legacy flat totals, and the leaderboard ranking. Run every aggregation lane
  // in parallel — each owns its own queries so the lanes never collide.
  const [
    allTimeRows,
    earningsByMember,
    timeSeries,
    trends,
    hero,
    campaigns,
  ] = await Promise.all([
    aggregateMembers(memberIds, "all", leader.communityId),
    aggregateMemberEarnings(memberIds),
    aggregateTimeSeries(memberIds),
    aggregateTrends(memberIds, window, leader.communityId),
    aggregateHeroKpis(memberIds, leader.communityId),
    aggregateCampaigns(memberIds),
  ]);

  // Member identities (creatorId/name/image) seed the creator-health + content
  // label maps so every member renders even with zero content — derived from
  // the all-time rollup so no extra User query is needed.
  const identities = allTimeRows.map((r) => ({
    creatorId: r.creatorId,
    name: r.name,
    image: r.image,
  }));

  const [creators, content] = await Promise.all([
    aggregateCreatorsHealth(memberIds, identities),
    aggregateContent(
      memberIds,
      identities.map((m) => ({ creatorId: m.creatorId, name: m.name })),
    ),
  ]);

  const members: CommunityMemberRowWithEarnings[] = allTimeRows.map((row) => ({
    ...row,
    totalEarnings: earningsByMember.get(row.creatorId) ?? 0,
  }));

  // Reconcile the hero "Earnings" KPI with the members table: both must report
  // the SAME all-posts/current-campaign-rate total (aggregateMemberEarnings), so
  // the headline never disagrees with the column beneath it. (The hero earnings
  // DELTA stays a trailing-window momentum signal.)
  const communityEarningsTotal = [...earningsByMember.values()].reduce(
    (sum, v) => sum + v,
    0,
  );
  const heroReconciled = { ...hero, totalEarnings: communityEarningsTotal };

  // Legacy flat totals from the ScheduledPost rollup (back-compat with the page
  // + the existing route tests). The PlatformPost-backed totals live in `hero`.
  const totalVideos = allTimeRows.reduce((sum, r) => sum + r.videoCount, 0);
  const totalViews = allTimeRows.reduce((sum, r) => sum + r.totalViews, 0);

  const leaderboard: CommunityLeaderboardEntry[] = rankLeaderboard(allTimeRows);

  const response: CommunityDashboardApiResponse = {
    communityName,
    window,
    hero: heroReconciled,
    trends,
    creators,
    campaigns,
    content,
    members,
    leaderboard,
    // Legacy keys.
    totalMembers: memberIds.length,
    totalVideos,
    totalViews,
    timeSeries,
  };

  return NextResponse.json(response);
}
