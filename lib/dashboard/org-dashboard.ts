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
import { prisma } from "@/lib/prisma";
import type {
  CommunityMemberRowWithEarnings,
  CommunityLeaderboardEntry,
} from "@/lib/community/types";
import type {
  CommunityDashboardData,
  DashboardWindow,
  BrandCampaignData,
  CampaignsData,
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
import {
  aggregateContent,
  TOP_VIDEOS_DEFAULT_LIMIT,
} from "@/lib/community/dashboard/content";
import { attachLeaderboardAccounts } from "@/lib/community/dashboard/leaderboard-accounts";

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

/**
 * Empty zeroed campaigns bundle for the no-members path. Always a concrete
 * `CampaignsData` (never `undefined`) — the caller decides whether to attach
 * it at all (BRAND only; see `buildOrgDashboard`'s empty-members branch).
 */
function emptyCampaigns(): CampaignsData {
  return {
    performance: [],
    creatorsPerCampaign: [],
    brands: [],
    leaderboard: [],
  };
}

/**
 * Resolve the brand's single campaign display name (the most recently created
 * campaign owned by `Campaign.brandId === brandId`). A brand owns ONE campaign in
 * the product model; if more than one row exists we surface the newest so the
 * brand-variant Campaigns band has a concrete title. Returns `null` when the
 * brand has no campaign yet (the UI then reads "Your campaign").
 */
async function resolveBrandCampaignName(
  brandId: string,
): Promise<string | null> {
  const campaign = await prisma.campaign.findFirst({
    where: { brandId },
    orderBy: { createdAt: "desc" },
    select: { name: true },
  });
  return campaign?.name ?? null;
}

/**
 * Build the brand-variant single-campaign rollup from the ALREADY-COMPUTED,
 * PlatformPost-backed member rows (the SAME source the hero KPIs + members table
 * read). This deliberately bypasses the ScheduledPost attribution lane
 * (`aggregateCampaigns`), which is empty for a brand whose creators sync content
 * rather than Ripple-schedule it — the root cause of the blank brand campaign
 * cards. Per-creator rows are sorted by views desc; only creators with ≥1 video
 * OR ≥1 view appear (a zero-activity creator isn't a campaign contributor).
 */
function buildBrandCampaign(
  campaignName: string | null,
  members: readonly CommunityMemberRowWithEarnings[],
): BrandCampaignData {
  const byCreator = members
    .filter((m) => m.videoCount > 0 || m.totalViews > 0)
    .map((m) => ({
      creatorId: m.creatorId,
      name: m.name,
      image: m.image,
      views: m.totalViews,
      videos: m.videoCount,
      earnings: m.totalEarnings,
    }))
    .sort((a, b) =>
      b.views !== a.views
        ? b.views - a.views
        : (a.name ?? "").localeCompare(b.name ?? ""),
    );

  return {
    campaignName,
    totalViews: byCreator.reduce((s, r) => s + r.views, 0),
    totalVideos: byCreator.reduce((s, r) => s + r.videos, 0),
    byCreator,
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
      aggregateContent([], [], TOP_VIDEOS_DEFAULT_LIMIT, scopeBrandId),
    ]);
    // BRAND variant on an empty brand: attach a zeroed single-campaign bundle so
    // the brand UI renders the campaign empty-state (not a community-shaped gap).
    // COMMUNITY: `campaigns` is omitted entirely — no aggregation ran, so
    // there is nothing to ship (see `OrgDashboardPayload["campaigns"]`).
    const campaignsEmpty =
      scope === "brand"
        ? {
            ...emptyCampaigns(),
            brandCampaign: buildBrandCampaign(
              await resolveBrandCampaignName(orgId),
              [],
            ),
          }
        : undefined;

    return {
      communityName: orgName,
      window,
      hero,
      trends,
      creators: emptyCreators(),
      campaigns: campaignsEmpty,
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
  const [
    allTimeRows,
    earningsByMember,
    timeSeries,
    trends,
    hero,
    campaigns,
    emailRows,
  ] = await Promise.all([
    aggregateMembers(memberIds, "all", orgId, scopeBrandId),
    aggregateMemberEarnings(memberIds, scopeBrandId),
    aggregateTimeSeries(memberIds, 90, scopeBrandId),
    aggregateTrends(memberIds, window, orgId, scopeBrandId),
    aggregateHeroKpis(memberIds, orgId, scopeBrandId),
    // BRAND ONLY: the per-campaign `ScheduledPost` attribution aggregation
    // (visuals 9–12). COMMUNITY never ran a real `campaigns` visual band in
    // the UI (owner 2026-07-17 dropped it — a community creator belongs to
    // MULTIPLE campaigns, so the per-campaign-name ranking doesn't fit the
    // community lens) yet this Prisma aggregation ran on EVERY community
    // dashboard load regardless, only for the client to discard the payload.
    // Skipping it here means community pays zero extra query cost.
    scope === "brand"
      ? aggregateCampaigns(memberIds, scopeBrandId)
      : Promise.resolve<CampaignsData | undefined>(undefined),
    // Member emails for the baked Top-Videos rows (`creatorEmail`) — this is a
    // LEADER/BRAND-facing payload (both already see member emails on their
    // creators pages), and passing them here keeps the baked first page
    // identical to the paginated /top-videos pages. The MEMBER-facing view
    // (lib/community/member-view) never passes emails, so peers can't see them.
    prisma.user.findMany({
      where: { id: { in: [...memberIds] } },
      select: { id: true, email: true },
    }),
  ]);

  const emailById = new Map(emailRows.map((u) => [u.id, u.email]));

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
      identities.map((m) => ({
        creatorId: m.creatorId,
        name: m.name,
        email: emailById.get(m.creatorId) ?? null,
      })),
      // ONE page of the Top-Videos card, NOT the legacy 12-row grid bake: the
      // card pages 5-at-a-time everywhere (TOP_VIDEOS_DEFAULT_LIMIT — owner:
      // "Why is the load limit different on the top post-component? All these
      // components should have the same behavior."). Baking more than a page
      // made the brand/community first paint show 12 rows while the creator
      // dashboard and every post-interaction page showed 5.
      TOP_VIDEOS_DEFAULT_LIMIT,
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

  // Views-ranked leaderboard over the FULL roster, with per-platform @handles
  // attached to EVERY row (the unified leaderboard's all-creators rows view
  // renders handles at any depth, and the card view's Most Videos re-sort can
  // surface any row into the top 5 — so the old top-10 decoration cap is
  // lifted here; the brand scope pins handles to this brand's campaign
  // accounts — #244). Email-free always. COMMUNITY scope only: the
  // leaderboard carries each member's read-only earnings (owner: "add back
  // how much money students made on the coach dashboard"). The BRAND
  // dashboard's leaderboard section deliberately stays money-free (its money
  // lives on the payments roster + members table), and the MEMBER-facing
  // leaderboard route never passes the map.
  const rankedLeaderboard = rankLeaderboard(
    allTimeRows,
    scope === "community" ? earningsByMember : undefined,
  );
  const leaderboard: CommunityLeaderboardEntry[] =
    await attachLeaderboardAccounts(rankedLeaderboard, {
      scopeBrandId,
      limit: rankedLeaderboard.length,
    });

  // BRAND variant: attach the single-campaign per-creator rollup from the
  // PlatformPost-backed `members` rows (NOT the empty ScheduledPost lane).
  // COMMUNITY: `campaigns` resolved to `undefined` above (the aggregation
  // never ran), so the payload omits the field entirely — the truthiness
  // check below only ever takes the brand branch.
  const campaignsForOrg = campaigns
    ? {
        ...campaigns,
        brandCampaign: buildBrandCampaign(
          await resolveBrandCampaignName(orgId),
          members,
        ),
      }
    : undefined;

  return {
    communityName: orgName,
    window,
    hero: heroReconciled,
    trends,
    creators,
    campaigns: campaignsForOrg,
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
