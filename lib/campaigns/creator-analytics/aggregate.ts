/**
 * CREATOR-FACING per-campaign ANALYTICS aggregation.
 *
 * Builds the community-member-view-style dashboard bundle for ONE
 * brand-sponsored campaign's cohort — hero KPIs, reach/cadence trends, roster
 * health, top content — by REUSING the existing money-free community
 * aggregators with a `scopeCampaignId`, never rebuilding the aggregation:
 *  - hero totals/deltas + trend series: the exported money-free helpers from
 *    `lib/community/dashboard/trends.ts` (`fetchMoneyFreePosts`,
 *    `buildViewsByPlatform`, `buildCadence`, the period rollups) so the numbers
 *    reconcile with the community/leader dashboards.
 *  - roster health: `aggregateCreatorsHealth` (already 100% money-free).
 *  - content: `aggregateContent` (already money-free) — with the
 *    `creatorEmail` key STRIPPED from every top-video row (not just nulled).
 *
 * MONEY (security-critical): the ONLY money computed here is the VIEWER's OWN
 * earnings on THIS campaign (`aggregateViewerCampaignEarnings`), and that read
 * is scoped to the viewer's accounts (`connectedAccount.userId === viewerId`).
 * No peer pay column is ever selected; every cohort-wide read goes through the
 * money-free helpers above, and the returned shapes carry no peer money field
 * BY DESIGN (see `./types.ts`).
 *
 * EMAILS: no email column is selected anywhere in this module — identities are
 * id + name + image, and `aggregateContent` is called WITHOUT emails, then the
 * `creatorEmail` key is dropped entirely.
 *
 * Scope: every cohort read passes the campaign id (`connectedAccount.campaignId
 * === campaignId`), so posts from the cohort's OTHER campaigns can never leak
 * in. Mirrors `lib/campaigns/creator-leaderboard/aggregate.ts`.
 */
import { prisma } from "@/lib/prisma";
import { toNum, type MaybeDecimal } from "@/lib/money";
import { resolveDisplayImage } from "@/lib/resolve-image";
import {
  calcDashboardEarningsWithOverrides,
  type CampaignConfig,
  type PlatformPostSlimWithOverride,
} from "@/lib/dashboard-earnings";
import {
  fetchMoneyFreePosts,
  fetchMoneyFreeSeriesPosts,
  buildViewsByPlatform,
  buildCadence,
  makeDelta,
  moneyFreeAllTimeTotals,
  moneyFreePeriodTotals,
  windowDays,
  startOfWindow,
  dayKeysInWindow,
  utcDaysAgo,
} from "@/lib/community/dashboard/trends";
import { aggregateCreatorsHealth } from "@/lib/community/dashboard/creators-health";
import { aggregateContent } from "@/lib/community/dashboard/content";
import type {
  ContentData,
  DashboardWindow,
} from "@/lib/community/dashboard-types";
import type { CampaignAnalyticsData } from "@/lib/campaigns/creator-analytics/types";

/** Identity (id + name + resolved image) for the health/content label maps. */
export interface CampaignAnalyticsIdentity {
  creatorId: string;
  name: string | null;
  image: string | null;
}

/**
 * Resolve the cohort's display identities (name + signed/proxied image) for
 * the roster-health and content label maps. Selects NO email — peers' emails
 * must never enter this path. Mirrors the identity resolution in
 * `aggregateCampaignCreatorLeaderboard`.
 *
 * Returns EXACTLY ONE identity per input id, in input order: an id with no
 * matching `User` row (e.g. a deleted user whose connected account is still
 * live on the campaign) gets a null-name/null-image FALLBACK identity instead
 * of being dropped. This keeps the roster consistent — `hero.totalCreators`
 * (derived from the id list) and the creators band (derived from THIS list via
 * `aggregateCreatorsHealth`, which uses `members.length` for its activity
 * totals) always count the same cohort. The UI already renders null names as
 * "Unknown Member".
 */
export async function getCampaignCreatorIdentities(
  creatorIds: readonly string[],
): Promise<CampaignAnalyticsIdentity[]> {
  if (creatorIds.length === 0) return [];
  const creators = await prisma.user.findMany({
    where: { id: { in: [...creatorIds] } },
    select: { id: true, name: true, image: true },
  });
  const resolvedImages = await Promise.all(
    creators.map((c) => resolveDisplayImage(c.image)),
  );
  const identityById = new Map<string, CampaignAnalyticsIdentity>(
    creators.map((c, i) => [
      c.id,
      { creatorId: c.id, name: c.name, image: resolvedImages[i] },
    ]),
  );
  return creatorIds.map(
    (id) => identityById.get(id) ?? { creatorId: id, name: null, image: null },
  );
}

/** Parse a JSON view-bonus config into a typed tier list (defensive). */
function parseViewBonuses(raw: unknown): { views: number; bonus: number }[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (t): t is { views: number; bonus: number } =>
        !!t &&
        typeof (t as { views?: unknown }).views === "number" &&
        typeof (t as { bonus?: unknown }).bonus === "number",
    )
    .map((t) => ({ views: t.views, bonus: t.bonus }));
}

/**
 * The VIEWER's OWN accrued earnings on THIS campaign — the single money read on
 * the analytics path, and it is scoped to the VIEWER:
 *  - the post scan filters `connectedAccount.userId === viewerId` AND
 *    `connectedAccount.campaignId === campaignId` (live accounts only), so no
 *    peer row — let alone a peer pay column — is ever fetched;
 *  - pay basis mirrors the dashboard/finances pages: the CURRENT campaign rate
 *    (base pay gated by min-views + view bonuses) applied per de-duped
 *    UnifiedVideo, OVERRIDE-FIRST when a post carries `manualEarningsOverride`,
 *    skipping `excludeFromEarnings` posts (`calcDashboardEarningsWithOverrides`).
 *
 * A campaign with no pay rate configured still honours per-post overrides
 * (config-miss posts pay $0, matching the dashboard).
 */
async function aggregateViewerCampaignEarnings(
  campaignId: string,
  viewerId: string,
): Promise<number> {
  const [campaign, posts] = await Promise.all([
    prisma.campaign.findUnique({
      where: { id: campaignId },
      select: {
        paymentPerVideo: true,
        basePayMinViews: true,
        viewBonuses: true,
        viewBonusMode: true,
        // Stack 2: HIGHEST|COMBINED cross-platform view aggregation.
        viewAggregationMode: true,
        connectedAccounts: {
          where: { userId: viewerId, disconnectedAt: null },
          select: { id: true },
        },
      },
    }),
    prisma.platformPost.findMany({
      where: {
        connectedAccount: {
          userId: viewerId,
          campaignId,
          disconnectedAt: null,
        },
        mediaType: { in: ["VIDEO", "REELS", "REEL"] },
        excludeFromEarnings: false,
      },
      select: {
        viewCount: true,
        connectedAccountId: true,
        manualEarningsOverride: true,
        unifiedVideoLink: { select: { unifiedVideoId: true } },
      },
    }),
  ]);

  if (!campaign || posts.length === 0) return 0;

  // accountId → THIS campaign's pay config (only when a rate is configured —
  // a config miss pays $0 base, but overrides still pay, like the dashboard).
  const accountToCampaign = new Map<string, CampaignConfig>();
  if (campaign.paymentPerVideo != null) {
    const config: CampaignConfig = {
      paymentPerVideo: toNum(campaign.paymentPerVideo),
      basePayMinViews: campaign.basePayMinViews,
      viewBonuses: parseViewBonuses(campaign.viewBonuses),
      viewBonusMode: (campaign.viewBonusMode as string) ?? "REPLACE",
      // Stack 2: cross-platform view aggregation (HIGHEST = today's max).
      viewAggregationMode: campaign.viewAggregationMode ?? null,
    };
    for (const acc of campaign.connectedAccounts ?? []) {
      accountToCampaign.set(acc.id, config);
    }
  }

  // Collapse Decimal overrides to plain numbers at the boundary.
  const slim: PlatformPostSlimWithOverride[] = posts.map((p) => ({
    viewCount: p.viewCount ?? 0,
    connectedAccountId: p.connectedAccountId,
    unifiedVideoLink: p.unifiedVideoLink,
    manualEarningsOverride:
      p.manualEarningsOverride == null
        ? null
        : toNum(p.manualEarningsOverride as MaybeDecimal),
  }));

  return calcDashboardEarningsWithOverrides(slim, accountToCampaign);
}

/**
 * Build the analytics bundle for ONE brand-sponsored campaign's cohort.
 *
 * @param campaignId the campaign whose slice we measure (scopes EVERY cohort read).
 * @param creatorIds the campaign's distinct participant ids (from
 *                   `getCampaignCreatorIds`) — each appears in the roster even
 *                   with zero content on this campaign.
 * @param identities cohort identities (from {@link getCampaignCreatorIdentities})
 *                   so the health/content label maps need no re-query. ONE per
 *                   creatorId (ids with no User row get a fallback identity),
 *                   so `hero.totalCreators` and the creators band agree.
 * @param viewerId   the creator viewing the analytics — drives the ONLY money
 *                   field (`hero.viewerEarnings`), never a peer's.
 * @param window     trend-series window (30d default / 90d) — widens the trend
 *                   charts only; hero deltas stay fixed at 30d-vs-prior-30d.
 *
 * Returns a fully-shaped (zeroed where empty) bundle so the client renders
 * empty states, not gaps — including for a SOLO cohort (self analytics render
 * at 1; the peer surfaces just contain only the viewer).
 */
export async function buildCampaignAnalytics(
  campaignId: string,
  creatorIds: readonly string[],
  identities: ReadonlyArray<CampaignAnalyticsIdentity>,
  viewerId: string,
  window: DashboardWindow,
): Promise<CampaignAnalyticsData> {
  const ids = [...creatorIds];
  const now = new Date();
  const start30 = utcDaysAgo(30);
  const start60 = utcDaysAgo(60);
  const trendStart = startOfWindow(windowDays(window));
  const dayKeys = dayKeysInWindow(trendStart);

  const [allPosts, recentPosts, windowPosts, viewerEarnings, creators, rawContent] =
    await Promise.all([
      // All-time money-free cohort posts (hero totals; includes null-postedAt
      // posts so the headline matches the leaderboard sum).
      fetchMoneyFreePosts(ids, undefined, campaignId),
      // Trailing 60d powers both the current and prior 30d hero deltas.
      fetchMoneyFreePosts(ids, start60, campaignId),
      // Windowed posts for the trend series (30d/90d).
      fetchMoneyFreeSeriesPosts(ids, trendStart, campaignId),
      // The single money read — VIEWER-scoped, THIS campaign only.
      aggregateViewerCampaignEarnings(campaignId, viewerId),
      aggregateCreatorsHealth(ids, identities, 30, undefined, campaignId),
      aggregateContent(
        ids,
        // NO email is passed — `TopVideo.creatorEmail` stays null…
        identities.map((m) => ({ creatorId: m.creatorId, name: m.name })),
        12,
        undefined,
        campaignId,
      ),
    ]);

  const allTime = moneyFreeAllTimeTotals(allPosts);
  const current = moneyFreePeriodTotals(recentPosts, start30, now);
  const previous = moneyFreePeriodTotals(recentPosts, start60, start30);

  // …and then the key is STRIPPED entirely: a peer's email must never even
  // exist as a field in this payload (tests deep-scan the response for it).
  const content: ContentData = {
    ...rawContent,
    topVideos: rawContent.topVideos.map(
      ({ creatorEmail: _stripped, ...video }) => video,
    ),
  };

  return {
    window,
    hero: {
      totalCreators: ids.length,
      totalVideos: allTime.videos,
      totalViews: allTime.views,
      viewerEarnings,
      deltas: {
        videos: makeDelta(current.videos, previous.videos),
        views: makeDelta(current.views, previous.views),
      },
    },
    trends: {
      window,
      viewsByPlatform: buildViewsByPlatform(windowPosts, dayKeys),
      cadence: buildCadence(windowPosts, dayKeys),
    },
    creators,
    content,
  };
}
