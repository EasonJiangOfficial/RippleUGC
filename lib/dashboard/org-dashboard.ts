/**
 * Shared org-scoped analytics dashboard payload builder.
 *
 * This is the PURE aggregation core behind BOTH the community-leader dashboard
 * (`app/api/community/dashboard/route.ts`) and the brand analytics dashboard
 * (`app/api/brand/dashboard/route.ts`). An "org" here is any `User` that owns
 * creators via `BrandMembership` — a COMMUNITY org (orgType COMMUNITY) OR a
 * BRAND org (orgType BRAND). Both models are identical at the data layer: a set
 * of member creators (`BrandMembership.brandId = org.id`) whose activity rolls
 * up across ALL their campaigns/brands, keyed by member `userId` (never a single
 * `campaignId` — the BUG A guard).
 *
 * It deliberately carries NO auth and NO orgType check — the route that calls it
 * owns authentication (a community route guards with `requireCommunityLeader`,
 * the brand route with `requireBrandSession`). Generalizing the data path while
 * keeping the auth in the routes is what lets a brand reuse the community
 * analytics verbatim.
 *
 * Money: the payload INCLUDES earnings (hero KPI, trends, campaigns, brands, and
 * the per-member `totalEarnings`). For a COMMUNITY org this is a read-only
 * coaching METRIC; for a BRAND org it is the brand's accrued spend on its
 * creators. Both compute identically via the existing `aggregate.ts` /
 * `lib/community/dashboard/*` helpers (current campaign rate × all synced posts,
 * de-duped per UnifiedVideo, override-first). This is the SAME basis the creator
 * dashboard uses, so the numbers reconcile end-to-end.
 *
 * The shape returned is the foundation {@link CommunityDashboardData} plus the
 * legacy flat keys (`totalMembers`/`totalVideos`/`totalViews`/`timeSeries`)
 * retained for back-compat with the existing pages + route tests.
 */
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
} from "@/app/api/community/dashboard/aggregate";
import {
  aggregateTrends,
  aggregateHeroKpis,
} from "@/lib/community/dashboard/trends";
import { aggregateCreatorsHealth } from "@/lib/community/dashboard/creators-health";
import { aggregateCampaigns } from "@/lib/community/dashboard/campaigns";
import { aggregateContent } from "@/lib/community/dashboard/content";

/**
 * Full serialized dashboard payload: the foundation {@link CommunityDashboardData}
 * plus the legacy flat counts + `timeSeries`. `totalMembers`/`totalVideos`/
 * `totalViews` mirror the per-member rollup (back-compat); the richer
 * PlatformPost-backed totals live in `hero`.
 */
export interface OrgDashboardPayload extends CommunityDashboardData {
  /** @deprecated use `hero.totalMembers` — retained for back-compat. */
  totalMembers: number;
  /** @deprecated use `hero.totalVideos` — retained for back-compat. */
  totalVideos: number;
  /** @deprecated use `hero.totalViews` — retained for back-compat. */
  totalViews: number;
  /** @deprecated views/videos-over-time; superseded by `trends`. */
  timeSeries: CommunityTimeSeriesPoint[];
}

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
 * Org scope for {@link buildOrgDashboard}.
 *
 * - `"community"` (default): the coaching lens — a member's activity rolls up
 *   across ALL their campaigns/brands (group by member `userId`, never gated on
 *   a single brand). This is the intentional community-leader behavior.
 * - `"brand"`: the analytics lens — every earnings/campaign/content/creator/
 *   trend query is ADDITIONALLY scoped to the brand's OWN campaigns
 *   (`Campaign.brandId === orgId`, posts via `connectedAccount.campaign.brandId`).
 *   A creator who belongs to two brands only ever exposes THIS brand's
 *   campaigns/posts/earnings to THIS brand — fixing the cross-brand data leak.
 */
export type OrgDashboardScope = "community" | "brand";

/** Options bag for {@link buildOrgDashboard}. */
export interface BuildOrgDashboardOptions {
  /** Defaults to `"community"` (existing behavior). */
  scope?: OrgDashboardScope;
}

/**
 * Build the full analytics dashboard payload for an org (community OR brand).
 *
 * @param orgId   the org `User` id — its members are `BrandMembership.brandId === orgId`.
 * @param orgName display name for the header (`hero`-independent).
 * @param window  trend-series window (30d default / 90d), widens the trend
 *                charts only; hero deltas stay fixed at 30d-vs-prior-30d.
 * @param options `{ scope }` — `"community"` (default) rolls up a member's
 *                activity across ALL their campaigns; `"brand"` scopes every
 *                campaign/post/account/earnings lane to `Campaign.brandId ===
 *                orgId` so a shared creator's other-brand data never leaks.
 *
 * Returns a fully zeroed-but-shaped payload (no post aggregation) when the org
 * has no members, so the client renders empty states rather than gaps.
 */
export async function buildOrgDashboard(
  orgId: string,
  orgName: string,
  window: DashboardWindow,
  options: BuildOrgDashboardOptions = {},
): Promise<OrgDashboardPayload> {
  const scope: OrgDashboardScope = options.scope ?? "community";
  // The brand-scope key threaded into every lane. `undefined` for community
  // leaves all queries unchanged (member activity across ALL their campaigns).
  const scopeBrandId = scope === "brand" ? orgId : undefined;

  const memberIds = await getCommunityMemberIds(orgId);

  // Empty org → 200 with a fully zeroed-but-shaped payload. We still build the
  // trend series (zero-seeded days) + a zeroed hero so the client renders empty
  // states, not gaps. No post aggregation runs (the community route test asserts
  // `scheduledPost.findMany` is never called for an empty org).
  if (memberIds.length === 0) {
    const [trends, hero, content] = await Promise.all([
      aggregateTrends([], window, orgId, scopeBrandId),
      aggregateHeroKpis([], orgId, scopeBrandId),
      aggregateContent([], [], 12, scopeBrandId),
    ]);
    return {
      communityName: orgName,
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
  }

  // All-time member rollup (PlatformPost-keyed) drives the members table, the
  // legacy flat totals, and the leaderboard ranking. Run every aggregation lane
  // in parallel — each owns its own queries so the lanes never collide.
  const [allTimeRows, earningsByMember, timeSeries, trends, hero, campaigns] =
    await Promise.all([
      aggregateMembers(memberIds, "all", orgId, scopeBrandId),
      aggregateMemberEarnings(memberIds, scopeBrandId),
      aggregateTimeSeries(memberIds, 90, scopeBrandId),
      aggregateTrends(memberIds, window, orgId, scopeBrandId),
      aggregateHeroKpis(memberIds, orgId, scopeBrandId),
      aggregateCampaigns(memberIds, scopeBrandId),
    ]);

  // Member identities seed the creator-health + content label maps so every
  // member renders even with zero content — derived from the all-time rollup so
  // no extra User query is needed.
  const identities = allTimeRows.map((r) => ({
    creatorId: r.creatorId,
    name: r.name,
    image: r.image,
  }));

  const [creators, content] = await Promise.all([
    aggregateCreatorsHealth(memberIds, identities, 30, scopeBrandId),
    aggregateContent(
      memberIds,
      identities.map((m) => ({ creatorId: m.creatorId, name: m.name })),
      12,
      scopeBrandId,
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
  const orgEarningsTotal = [...earningsByMember.values()].reduce(
    (sum, v) => sum + v,
    0,
  );
  const heroReconciled = { ...hero, totalEarnings: orgEarningsTotal };

  // Legacy flat totals from the all-time rollup (back-compat with the pages +
  // the route tests). The PlatformPost-backed totals also live in `hero`.
  const totalVideos = allTimeRows.reduce((sum, r) => sum + r.videoCount, 0);
  const totalViews = allTimeRows.reduce((sum, r) => sum + r.totalViews, 0);

  const leaderboard: CommunityLeaderboardEntry[] = rankLeaderboard(allTimeRows);

  return {
    communityName: orgName,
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
}
