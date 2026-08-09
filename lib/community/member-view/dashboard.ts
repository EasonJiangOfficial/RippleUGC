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
 * HOW NO PEER'S ANALYTICS CAN LEAK (owner, 2026-08-08 — "remove them being able
 * to see the other members analytics"):
 *  1. The creators-health band (per-member engagement / momentum / avg-views,
 *     each row NAMED) is not built at all — `aggregateCreatorsHealth` is no
 *     longer imported, so those queries never even run.
 *  2. The top-videos grid is dropped from the content band: every card carries
 *     `creatorId`/`creatorName` + that post's views. The surviving keys are
 *     copied EXPLICITLY (an allowlist, not a spread), so a future
 *     identity-bearing field on `ContentData` cannot flow through by accident.
 *  3. `MemberDashboardData` has no field for either — the same "nothing to fill"
 *     type-level boundary the money rule uses.
 * A member's OWN metrics are unaffected: they travel on
 * `MemberViewResponse.viewerStats`, built by the route from the ranked pass.
 *
 * HOW NO MONEY CAN LEAK (defense in depth):
 *  1. It calls ONLY money-free aggregators:
 *       - `aggregateMemberHeroKpis` / `aggregateMemberTrends` — money-free
 *         variants that select NO pay column and never run the pay calc.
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
import type {
  MemberContentData,
  MemberDashboardBands,
  MemberDashboardData,
  FullMemberDashboardData,
} from "@/lib/community/member-view/dashboard-types";
import {
  aggregateMemberTrends,
  aggregateMemberHeroKpis,
} from "@/lib/community/dashboard/trends";
import { aggregateContent } from "@/lib/community/dashboard/content";

/**
 * Default band filter: build EVERYTHING. Used when a caller passes no filter at
 * all, which is the "no block is hidden" case and also every existing caller.
 */
const ALL_BANDS: MemberDashboardBands = {
  hero: true,
  trends: true,
  content: true,
};

/** Member identity passed in so the content label map needs no re-query. */
export interface MemberDashboardIdentity {
  creatorId: string;
  name: string | null;
  image: string | null;
}

/**
 * Build the money-free, peer-free community dashboard bundle for the member view.
 *
 * @param communityId the community org id (drives the new-members series + the
 *                    membership-count hero KPI; ALSO the `BrandMembership.brandId`).
 * @param memberIds   every member's creatorId (resolved by the caller).
 * @param identities  member identities (name + image). Kept on the signature
 *                    because `aggregateContent` still labels its internal
 *                    top-videos pass with them — that pass's OUTPUT is dropped
 *                    below and never reaches a member.
 * @param window      trend-series window (30d default / 90d) — widens the trend
 *                    charts only; hero deltas stay fixed at 30d-vs-prior-30d.
 *
 * @param bands       WHICH bands to build (owner, 2026-08-08: per-block member
 *                    visibility). Omit it entirely and every band is built —
 *                    that overload returns `FullMemberDashboardData`, so a
 *                    caller who hides nothing never has to null-check. Pass a
 *                    filter and a `false` band's aggregation is SKIPPED and its
 *                    key is ABSENT from the returned bundle: withheld at the
 *                    server, not hidden in the browser.
 *
 * Returns a fully-shaped (zeroed where empty) bundle for every band it builds,
 * so the client renders empty states, not gaps. Runs ZERO money queries. Always
 * community-scoped (no `scopeBrandId`): the member view is the coaching lens
 * across all the member's content, never a single brand's slice.
 */
export function buildMemberDashboard(
  communityId: string,
  memberIds: readonly string[],
  identities: ReadonlyArray<MemberDashboardIdentity>,
  window: DashboardWindow,
): Promise<FullMemberDashboardData>;
export function buildMemberDashboard(
  communityId: string,
  memberIds: readonly string[],
  identities: ReadonlyArray<MemberDashboardIdentity>,
  window: DashboardWindow,
  bands: MemberDashboardBands,
): Promise<MemberDashboardData>;
export async function buildMemberDashboard(
  communityId: string,
  memberIds: readonly string[],
  identities: ReadonlyArray<MemberDashboardIdentity>,
  window: DashboardWindow,
  bands: MemberDashboardBands = ALL_BANDS,
): Promise<MemberDashboardData> {
  const ids = [...memberIds];

  // PER-BLOCK WITHHOLDING (owner, 2026-08-08: "allow managers to turn off or on
  // what blocks students see"). A band the org has hidden is not merely dropped
  // from the response — its aggregation NEVER RUNS. `undefined` here is what
  // makes the key absent from the serialized JSON, so the data never reaches
  // the browser rather than being hidden with CSS. See lib/org/member-blocks.ts.
  const [hero, trends, fullContent] = await Promise.all([
    bands.hero ? aggregateMemberHeroKpis(ids, communityId) : undefined,
    bands.trends ? aggregateMemberTrends(ids, window, communityId) : undefined,
    bands.content
      ? aggregateContent(
          ids,
          identities.map((m) => ({ creatorId: m.creatorId, name: m.name })),
          12,
        )
      : undefined,
  ]);

  // EXPLICIT allowlist, never a spread: `aggregateContent` also computes the
  // top-videos grid (each card names the member who posted it), which a member
  // may not see. Copying the identity-free keys one by one means a future
  // per-creator addition to `ContentData` has to be added HERE to reach a
  // member — it cannot ride along silently.
  const content: MemberContentData | undefined = fullContent
    ? {
        platformViews: fullContent.platformViews,
        platformVideos: fullContent.platformVideos,
        totalVideosDeduped: fullContent.totalVideosDeduped,
        viewDistribution: fullContent.viewDistribution,
      }
    : undefined;

  // Keys are OMITTED (not set to undefined) for a hidden band so the serialized
  // payload has no such property at all — `"hero" in payload.dashboard` is the
  // assertion the guard test makes, and it must be false.
  const bundle: MemberDashboardData = { window };
  if (hero) bundle.hero = hero;
  if (trends) bundle.trends = trends;
  if (content) bundle.content = content;
  return bundle;
}
