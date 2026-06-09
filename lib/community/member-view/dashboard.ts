/**
 * MONEY-FREE community dashboard builder for the CREATOR-FACING member view.
 *
 * Produces the rich dashboard visuals a creator sees about their community —
 * reach over time, posting cadence, member growth, roster health (active/
 * engagement/momentum/avg-views), and top content — WITHOUT ever computing or
 * serializing money. This is the privacy-safe twin of `buildOrgDashboard`
 * (`lib/dashboard/org-dashboard.ts`), which is leader-only because it carries
 * earnings (hero Earnings KPI, the earnings trend band, the per-campaign/brand
 * spend, and per-member `totalEarnings`).
 *
 * HOW NO MONEY CAN LEAK (defense in depth):
 *  1. It calls ONLY money-free aggregators:
 *       - `aggregateMemberHeroKpis` / `aggregateMemberTrends` — money-free
 *         variants that select NO pay column and never run the pay calc.
 *       - `aggregateCreatorsHealth` — already 100% money-free (no pay reads).
 *       - `aggregateContent` — already 100% money-free (views/likes/comments only).
 *  2. It NEVER calls `buildOrgDashboard`, `aggregateHeroKpis`/`aggregateTrends`
 *     (the leader variants that compute earnings), `aggregateMemberEarnings`,
 *     `aggregateCampaigns`, or `aggregateMembers` (whose row also leads to
 *     `totalEarnings`).
 *  3. The returned `MemberDashboardData` shape carries NO earnings field BY
 *     DESIGN — there is nothing to fill.
 *  4. The Campaigns band (visuals 9–12) is OMITTED ENTIRELY: every one of its
 *     visuals is earnings/spend-bearing, so there is no money-free counterpart.
 *
 * Scope: the member's PEERS in THIS community (members resolved by the caller
 * from `BrandMembership(brandId = communityId)` and passed in as `memberIds` +
 * `identities`), aggregated across ALL their synced content (community is a
 * layer above brands — never a single campaignId, and never a brand scope).
 *
 * See docs/plans/community-feature.md.
 */
import type { DashboardWindow } from "@/lib/community/dashboard-types";
import type { MemberDashboardData } from "@/lib/community/member-view/dashboard-types";
import {
  aggregateMemberTrends,
  aggregateMemberHeroKpis,
} from "@/lib/community/dashboard/trends";
import { aggregateCreatorsHealth } from "@/lib/community/dashboard/creators-health";
import { aggregateContent } from "@/lib/community/dashboard/content";

/** Member identity passed in so the health/content label maps need no re-query. */
export interface MemberDashboardIdentity {
  creatorId: string;
  name: string | null;
  image: string | null;
}

/**
 * Build the money-free community dashboard bundle for the member view.
 *
 * @param communityId the community org id (drives the new-members series + the
 *                    membership-count hero KPI; ALSO the `BrandMembership.brandId`).
 * @param memberIds   every member's creatorId (resolved by the caller).
 * @param identities  member identities (name + image) so every member renders in
 *                    the roster-health + content visuals even with zero content.
 * @param window      trend-series window (30d default / 90d) — widens the trend
 *                    charts only; hero deltas stay fixed at 30d-vs-prior-30d.
 *
 * Returns a fully-shaped (zeroed where empty) bundle so the client renders empty
 * states, not gaps. Runs ZERO money queries. Always community-scoped (no
 * `scopeBrandId`): the member view is the coaching lens across all the member's
 * content, never a single brand's slice.
 */
export async function buildMemberDashboard(
  communityId: string,
  memberIds: readonly string[],
  identities: ReadonlyArray<MemberDashboardIdentity>,
  window: DashboardWindow,
): Promise<MemberDashboardData> {
  const ids = [...memberIds];

  const [hero, trends, creators, content] = await Promise.all([
    aggregateMemberHeroKpis(ids, communityId),
    aggregateMemberTrends(ids, window, communityId),
    aggregateCreatorsHealth(ids, identities, 30),
    aggregateContent(
      ids,
      identities.map((m) => ({ creatorId: m.creatorId, name: m.name })),
      12,
    ),
  ]);

  return { window, hero, trends, creators, content };
}
